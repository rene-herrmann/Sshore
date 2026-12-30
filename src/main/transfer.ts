import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import { basename } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { TransferDirection, TransferItem } from '@shared/types'
import { atomicWrite, partPath, waitClosed } from './atomic'
import { localFs } from './backends'
import { isSafeName } from './paths'
import { emit } from './prompts'
import { sessions } from './sessions'
import { store } from './store'
import { msg } from '@shared/i18n'
import { localizeError } from '@shared/errors'

interface Internal extends TransferItem {
  mtime: number
  lastBytes: number
}

export interface FileJob {
  localPath: string
  remotePath: string
  size: number
  /** ms */
  mtime: number
}

export { partPath }

const TICK_MS = 250

class TransferQueue {
  private items = new Map<string, Internal>()
  private order: string[] = []
  private controllers = new Map<string, AbortController>()
  private dirty = new Set<string>()
  private touchedSessions = new Set<string>()
  /** Waiting entries per session (FIFO). Cancelled ones are skipped when taken. */
  private queues = new Map<string, string[]>()
  private activeIds = new Set<string>()
  private activeBySession = new Map<string, number>()
  /** Connections currently being disconnected: new transfers for them are rejected. */
  private closing = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private lastTick = Date.now()

  list(): TransferItem[] {
    return this.order.flatMap((id) => {
      const i = this.items.get(id)
      return i ? [this.pub(i)] : []
    })
  }

  /** true while transfers are running or queued. */
  hasPending(): boolean {
    for (const i of this.items.values()) if (i.status === 'queued' || i.status === 'active') return true
    return false
  }

  private pub(i: Internal): TransferItem {
    const { mtime: _m, lastBytes: _l, ...rest } = i
    return rest
  }

  // ---------- Enqueueing ----------
  async enqueue(sessionId: string, direction: TransferDirection, sources: string[], destDir: string): Promise<void> {
    if (this.closing.has(sessionId)) throw new Error(msg().disconnecting)
    const session = sessions.get(sessionId)
    const jobs: FileJob[] = []
    const failed: string[] = []
    // One unreadable entry must not block the rest: errors are collected per entry and reported
    for (const src of sources) {
      try {
        if (direction === 'download') {
          const name = src.split('/').filter(Boolean).pop() ?? 'download'
          if (!isSafeName(name)) throw new Error(msg().nameNotAllowed)
          const dest = localFs.join(destDir, name)
          await this.expandDownload(sessionId, src, dest, jobs, failed, true)
        } else {
          const dest = session.remote.join(destDir, basename(src))
          await this.expandUpload(sessionId, src, dest, jobs, failed, true)
        }
      } catch (e) {
        failed.push(`${src}: ${localizeError((e as Error).message)}`)
      }
    }
    if (failed.length) {
      const text = failed.length === 1 ? msg().prepareFailed(failed[0]) : msg().prepareFailedMany(failed.length, failed[0])
      emit('toast', { kind: 'error', text })
    }
    this.enqueueFiles(sessionId, direction, jobs)
  }

  enqueueFiles(sessionId: string, direction: TransferDirection, jobs: FileJob[]): void {
    if (this.closing.has(sessionId)) return // start nothing while disconnecting (also after preparing a job)
    for (const j of jobs) {
      const item: Internal = {
        id: randomUUID(),
        sessionId,
        direction,
        name: basename(direction === 'upload' ? j.localPath : j.remotePath),
        localPath: j.localPath,
        remotePath: j.remotePath,
        size: j.size,
        transferred: 0,
        status: 'queued',
        speed: 0,
        addedAt: Date.now(),
        mtime: j.mtime,
        lastBytes: 0
      }
      this.items.set(item.id, item)
      this.order.push(item.id)
      this.dirty.add(item.id)
      this.queueFor(sessionId).push(item.id)
    }
    this.touchedSessions.add(sessionId)
    this.ensureTimer()
    this.pump()
  }

  private queueFor(sessionId: string): string[] {
    let q = this.queues.get(sessionId)
    if (!q) {
      q = []
      this.queues.set(sessionId, q)
    }
    return q
  }

  private async expandDownload(sid: string, remote: string, local: string, out: FileJob[], failed: string[], top: boolean): Promise<void> {
    const rfs = sessions.get(sid).remote
    const st = await rfs.stat(remote)
    if (!st) throw new Error(msg().notFound(remote))
    if (st.isDir) {
      await localFs.mkdirp(local)
      const listing = await rfs.list(remote)
      for (const e of listing.entries) {
        if (!top && e.isSymlink && e.isDir) continue // avoid cycles
        // The server may deliver names that cannot be a file locally (e.g. on Windows): do not write, report
        if (!isSafeName(e.name)) {
          failed.push(`${e.path}: ${msg().nameNotAllowed}`)
          continue
        }
        try {
          await this.expandDownload(sid, e.path, localFs.join(local, e.name), out, failed, false)
        } catch (err) {
          // Broken links are normal and skipped; everything else (e.g. missing read permission) is reported
          if (!e.isSymlink) failed.push(`${e.path}: ${localizeError((err as Error).message)}`)
        }
      }
    } else {
      out.push({ localPath: local, remotePath: remote, size: st.size, mtime: st.mtime })
    }
  }

  private async expandUpload(sid: string, local: string, remote: string, out: FileJob[], failed: string[], top: boolean): Promise<void> {
    const rfs = sessions.get(sid).remote
    const st = await fs.lstat(local)
    const real = st.isSymbolicLink() ? await fs.stat(local).catch(() => null) : st
    if (!real) {
      if (top) throw new Error(msg().brokenLink)
      return // broken link inside a folder: skip, like the file list
    }
    if (real.isDirectory()) {
      if (st.isSymbolicLink() && !top) return
      await rfs.mkdirp(remote)
      for (const name of await fs.readdir(local)) {
        try {
          await this.expandUpload(sid, localFs.join(local, name), rfs.join(remote, name), out, failed, false)
        } catch (err) {
          failed.push(`${localFs.join(local, name)}: ${localizeError((err as Error).message)}`)
        }
      }
    } else {
      out.push({ localPath: local, remotePath: remote, size: real.size, mtime: real.mtimeMs })
    }
  }

  // ---------- Control ----------
  cancel(id: string): void {
    const item = this.items.get(id)
    if (!item) return
    if (item.status === 'queued') {
      item.status = 'cancelled'
      item.finishedAt = Date.now()
      this.dirty.add(id)
    } else if (item.status === 'active') {
      this.controllers.get(id)?.abort()
    }
  }

  /** Cancels all transfers, limited to one connection if `sessionId` is given. */
  cancelAll(sessionId?: string): void {
    for (const id of this.order) if (sessionId === undefined || this.items.get(id)?.sessionId === sessionId) this.cancel(id)
  }

  retry(id: string): void {
    const item = this.items.get(id)
    if (!item || (item.status !== 'error' && item.status !== 'cancelled') || this.closing.has(item.sessionId)) return
    item.status = 'queued'
    item.error = undefined
    item.transferred = 0
    item.lastBytes = 0
    item.speed = 0
    item.finishedAt = undefined
    this.dirty.add(id)
    this.touchedSessions.add(item.sessionId)
    this.queueFor(item.sessionId).push(id)
    this.ensureTimer()
    this.pump()
  }

  /** Removes finished entries, limited to one connection if `sessionId` is given. */
  clearFinished(sessionId?: string): void {
    const keep: string[] = []
    for (const id of this.order) {
      const item = this.items.get(id)
      const s = item?.status
      if (s === 'queued' || s === 'active' || (sessionId !== undefined && item?.sessionId !== sessionId)) keep.push(id)
      else this.items.delete(id)
    }
    this.order = keep
    emit('transfer:reset', this.list())
  }

  // ---------- Execution ----------
  /** Starts waiting transfers. Concurrency applies per connection. */
  private pump(): void {
    const max = Math.max(1, store.getSettings().concurrency)
    for (const [sid, q] of this.queues) {
      while (q.length) {
        const item = this.items.get(q[0])
        if (item?.status !== 'queued') {
          q.shift() // cancelled, removed or already started
          continue
        }
        if ((this.activeBySession.get(sid) ?? 0) >= max) break
        q.shift()
        this.start(item)
      }
      if (!q.length) this.queues.delete(sid)
    }
  }

  private start(item: Internal): void {
    item.status = 'active'
    this.dirty.add(item.id)
    this.activeIds.add(item.id)
    this.activeBySession.set(item.sessionId, (this.activeBySession.get(item.sessionId) ?? 0) + 1)
    void this.run(item).finally(() => {
      this.activeIds.delete(item.id)
      const n = (this.activeBySession.get(item.sessionId) ?? 1) - 1
      if (n > 0) this.activeBySession.set(item.sessionId, n)
      else this.activeBySession.delete(item.sessionId)
      this.pump()
    })
  }

  private async run(item: Internal): Promise<void> {
    const ac = new AbortController()
    this.controllers.set(item.id, ac)
    /** Counts transferred bytes; every write attempt (atomic or direct) starts at 0. */
    const counter = (): Transform => {
      item.transferred = 0
      item.lastBytes = 0
      return new Transform({
        transform: (chunk: Buffer, _enc, cb) => {
          item.transferred += chunk.length
          this.dirty.add(item.id)
          cb(null, chunk)
        }
      })
    }
    try {
      const rfs = sessions.get(item.sessionId).remote
      // Replace the target only after a complete transfer (atomic.ts): permissions and symlinks of the old file are kept,
      // on error or abort the original stays unchanged.
      if (item.direction === 'download') {
        await localFs.mkdirp(localFs.dirname(item.localPath))
        const t = new Date(item.mtime)
        await atomicWrite(
          localFs.atomic,
          item.localPath,
          item.id,
          async (dest) => {
            const ws = createWriteStream(dest)
            await pipeline(rfs.sftp.createReadStream(item.remotePath), counter(), ws, { signal: ac.signal })
            await waitClosed(ws)
          },
          (dest) => fs.utimes(dest, t, t).catch(() => undefined)
        )
      } else {
        await rfs.mkdirp(rfs.dirname(item.remotePath))
        const sec = Math.floor(item.mtime / 1000)
        await atomicWrite(
          rfs.atomic,
          item.remotePath,
          item.id,
          async (dest) => {
            const ws = rfs.sftp.createWriteStream(dest)
            await pipeline(createReadStream(item.localPath), counter(), ws, { signal: ac.signal })
            await waitClosed(ws)
          },
          (dest) => rfs.utimes(dest, sec, sec).catch(() => undefined)
        )
      }
      item.status = 'done'
      item.transferred = item.size || item.transferred
    } catch (e) {
      const err = e as NodeJS.ErrnoException
      if (ac.signal.aborted || err.name === 'AbortError') {
        item.status = 'cancelled'
      } else {
        item.status = 'error'
        item.error = localizeError(err.message || String(err))
      }
    } finally {
      this.controllers.delete(item.id)
      item.speed = 0
      item.finishedAt = Date.now()
      this.dirty.add(item.id)
    }
  }

  /**
   * Cancels everything (with `sessionId` only that connection) and waits at most `timeoutMs` until active transfers
   * have cleaned up their temporary files. This must happen before disconnecting, while the connection is still up.
   */
  async settle(timeoutMs: number, sessionId?: string): Promise<void> {
    if (sessionId !== undefined) this.closing.add(sessionId)
    this.cancelAll(sessionId)
    const busy = (): boolean => (sessionId === undefined ? this.activeIds.size > 0 : (this.activeBySession.get(sessionId) ?? 0) > 0)
    const start = Date.now()
    while (busy() && Date.now() - start < timeoutMs) await new Promise((r) => setTimeout(r, 25))
  }

  /** The connection is closed: it no longer needs to be tracked as "closing". */
  release(sessionId: string): void {
    this.closing.delete(sessionId)
  }

  // ---------- Progress to the renderer ----------
  private ensureTimer(): void {
    if (this.timer) return
    this.lastTick = Date.now()
    this.timer = setInterval(() => this.tick(), TICK_MS)
  }

  private tick(): void {
    const now = Date.now()
    const dt = Math.max(0.05, (now - this.lastTick) / 1000)
    this.lastTick = now
    for (const id of this.activeIds) {
      const i = this.items.get(id)
      if (!i) continue
      const inst = Math.max(0, (i.transferred - i.lastBytes) / dt)
      i.speed = i.speed ? i.speed * 0.6 + inst * 0.4 : inst
      i.lastBytes = i.transferred
      this.dirty.add(id)
    }
    if (this.dirty.size) {
      const changed = [...this.dirty].map((id) => this.items.get(id)).filter((i): i is Internal => !!i)
      this.dirty.clear()
      emit(
        'transfer:update',
        changed.map((i) => this.pub(i))
      )
    }
    this.pump() // removes cancelled entries from the queues
    if (this.activeIds.size === 0 && this.queues.size === 0) {
      if (this.touchedSessions.size) {
        emit('transfer:idle', [...this.touchedSessions])
        this.touchedSessions.clear()
      }
      if (this.timer) clearInterval(this.timer)
      this.timer = null
    }
  }
}

export const transfers = new TransferQueue()
