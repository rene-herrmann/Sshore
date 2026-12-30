import { app, dialog, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs, readFileSync, statSync, unwatchFile, watchFile } from 'node:fs'
import { join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ExternalEditInfo } from '@shared/types'
import { atomicWrite, waitClosed } from './atomic'
import { confirmRiskyOpen } from './open-guard'
import { isSafeName } from './paths'
import { emit } from './prompts'
import { sessions } from './sessions'
import { msg } from '@shared/i18n'
import { localizeError } from '@shared/errors'

interface Edit {
  info: ExternalEditInfo
  dir: string
  lastMtime: number
  uploading: boolean
  again: boolean
  /** There are local changes that have not been uploaded successfully yet. */
  unsynced: boolean
  remoteMtimeAtOpen: number
  /** Checksum of the state last stored on the server (or opened there). */
  syncedHash: string
}

const CONFLICT_MS = 2000

/** Content checksum: detects whether a file was merely "touched" or really changed. */
async function hashFile(path: string): Promise<string> {
  const h = createHash('sha1')
  await pipeline(createReadStream(path), h)
  return h.digest('hex')
}
const hashFileSync = (path: string): string => createHash('sha1').update(readFileSync(path)).digest('hex')

class ExternalEditor {
  private edits = new Map<string, Edit>()
  private hooked = new Set<string>()

  /**
   * true if an edit has changes that are not on the server yet. This includes a change that the
   * poll (every 700 ms) has not noticed yet: the local modification time then differs from the last known state.
   */
  hasUnsynced(): boolean {
    for (const e of this.edits.values()) if (this.isUnsynced(e)) return true
    return false
  }

  private isUnsynced(e: Edit): boolean {
    if (e.unsynced || e.uploading) return true
    try {
      // Only check the content if the modification time differs (a save not noticed yet); "touched" without change does not count
      return statSync(e.info.localPath).mtimeMs !== e.lastMtime && hashFileSync(e.info.localPath) !== e.syncedHash
    } catch {
      return false
    }
  }

  list(): ExternalEditInfo[] {
    return [...this.edits.values()].map((e) => e.info)
  }

  async open(sessionId: string, remotePath: string): Promise<ExternalEditInfo> {
    const session = sessions.get(sessionId)
    const name = posix.basename(remotePath)
    if (!isSafeName(name)) throw new Error(msg().invalidFileName)
    if (!(await confirmRiskyOpen(name))) throw new Error(msg().cancelled)
    const id = randomUUID()
    const dir = join(app.getPath('temp'), 'sshore-edit', id)
    // 0700: server files must not be readable by other users of the machine
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const localPath = join(dir, name)
    let rst: Awaited<ReturnType<typeof session.remote.stat>>
    let st: Awaited<ReturnType<typeof fs.stat>>
    let syncedHash: string
    try {
      rst = await session.remote.stat(remotePath)
      await pipeline(session.remote.sftp.createReadStream(remotePath), createWriteStream(localPath, { mode: 0o600 }))
      st = await fs.stat(localPath)
      syncedHash = await hashFile(localPath)
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw e
    }
    const edit: Edit = {
      info: { id, sessionId, remotePath, localPath, name },
      dir,
      lastMtime: st.mtimeMs,
      uploading: false,
      again: false,
      unsynced: false,
      remoteMtimeAtOpen: rst?.mtime ?? 0,
      syncedHash
    }
    this.edits.set(id, edit)
    if (!this.hooked.has(sessionId)) {
      this.hooked.add(sessionId)
      session.onClose.push(() => {
        this.hooked.delete(sessionId)
        for (const e of [...this.edits.values()]) if (e.info.sessionId === sessionId) void this.stop(e.info.id, { keepUnsynced: true })
      })
    }
    watchFile(localPath, { interval: 700 }, (cur) => {
      if (cur.mtimeMs !== edit.lastMtime) void this.onChanged(edit, cur.mtimeMs)
    })
    const err = await shell.openPath(localPath)
    if (err) {
      await this.stop(id)
      throw new Error(msg().openFailed(err))
    }
    emit('edit:changed')
    return edit.info
  }

  private async onChanged(edit: Edit, mtime: number): Promise<void> {
    if (edit.uploading) {
      edit.again = true
      return
    }
    edit.uploading = true
    edit.unsynced = true
    try {
      // wait briefly until the editor has finished writing
      await new Promise((r) => setTimeout(r, 400))
      const st = await fs.stat(edit.info.localPath)
      edit.lastMtime = st.mtimeMs || mtime
      const hash = await hashFile(edit.info.localPath)
      if (hash === edit.syncedHash) {
        edit.unsynced = false // only the modification time changed: nothing to upload
        return
      }
      const session = sessions.get(edit.info.sessionId)
      const cur = await session.remote.stat(edit.info.remotePath)
      const conflict = !!cur && cur.mtime - edit.remoteMtimeAtOpen > CONFLICT_MS
      if (conflict && !(await this.confirmOverwrite(edit.info.name))) {
        // The local change is kept; on the next save the user is asked again.
        emit('edit:uploaded', {
          id: edit.info.id,
          name: edit.info.name,
          ok: false,
          error: msg().uploadSkippedChanged
        })
        return
      }
      // Atomic: if the connection drops mid-upload, the file on the server stays unchanged.
      await atomicWrite(session.remote.atomic, edit.info.remotePath, randomUUID(), async (dest) => {
        const ws = session.remote.sftp.createWriteStream(dest)
        await pipeline(createReadStream(edit.info.localPath), ws)
        await waitClosed(ws)
      })
      const after = await session.remote.stat(edit.info.remotePath)
      edit.remoteMtimeAtOpen = after?.mtime ?? edit.remoteMtimeAtOpen
      edit.syncedHash = hash
      edit.unsynced = false
      emit('edit:uploaded', { id: edit.info.id, name: edit.info.name, ok: true, conflict })
    } catch (e) {
      emit('edit:uploaded', { id: edit.info.id, name: edit.info.name, ok: false, error: localizeError((e as Error).message) })
    } finally {
      edit.uploading = false
      if (edit.again) {
        edit.again = false
        const st = await fs.stat(edit.info.localPath).catch(() => null)
        if (st && st.mtimeMs !== edit.lastMtime) void this.onChanged(edit, st.mtimeMs)
      }
    }
  }

  private async confirmOverwrite(name: string): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: [msg().dontUpload, msg().overwriteRemote],
      defaultId: 0,
      cancelId: 0,
      message: msg().changedOnServer(name),
      detail: msg().changedOnServerDetail
    })
    return response === 1
  }

  /**
   * Stops watching and cleans up the temporary file.
   * With `keepUnsynced` the file is kept if there are changes not uploaded yet (e.g. connection loss).
   */
  async stop(id: string, opts: { keepUnsynced?: boolean } = {}): Promise<void> {
    const e = this.edits.get(id)
    if (!e) return
    this.edits.delete(id)
    unwatchFile(e.info.localPath)
    if (opts.keepUnsynced && this.isUnsynced(e)) {
      emit('toast', {
        kind: 'warning',
        text: msg().unsyncedKept(e.info.name, e.info.localPath)
      })
    } else {
      await fs.rm(e.dir, { recursive: true, force: true }).catch(() => undefined)
    }
    emit('edit:changed')
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.edits.keys()]) await this.stop(id, { keepUnsynced: true })
  }
}

export const externalEditor = new ExternalEditor()
