import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ remote: {} as Record<string, unknown>, concurrency: 2 }))
vi.mock('electron', () => ({ app: {}, BrowserWindow: { getAllWindows: () => [] }, safeStorage: {}, shell: {} }))
vi.mock('../../src/main/prompts', () => ({ emit: vi.fn(), ask: vi.fn(), answer: vi.fn(), cancelAllPrompts: vi.fn() }))
vi.mock('../../src/main/store', () => ({ store: { getSettings: () => ({ concurrency: h.concurrency }) } }))
vi.mock('../../src/main/sessions', () => ({ sessions: { get: () => ({ remote: h.remote }) } }))

import { transfers } from '../../src/main/transfer'

/** In-memory SFTP counterpart. */
function fakeRemote(opts: { failDownload?: boolean; delayMs?: number; mode?: number; denyTemp?: boolean } = {}) {
  const files = new Map<string, string>()
  const removed: string[] = []
  const active = { now: 0, max: 0 }
  const track = (): void => {
    active.now++
    active.max = Math.max(active.max, active.now)
  }
  const modes = new Map<string, number>()
  const replace = async (from: string, to: string): Promise<void> => {
    files.set(to, files.get(from) ?? '')
    if (modes.has(from)) modes.set(to, modes.get(from) as number)
    files.delete(from)
  }
  const remove = async (p: string): Promise<void> => {
    removed.push(p)
    files.delete(p)
  }
  const remote = {
    files,
    modes,
    removed,
    active,
    sftp: {
      createReadStream: (path: string) => {
        track()
        const done = (): void => void active.now--
        const r = new Readable({
          read() {
            setTimeout(() => {
              if (opts.failDownload) {
                this.push('PART')
                this.destroy(new Error('Connection interrupted'))
              } else {
                this.push(files.get(path) ?? 'NEW')
                this.push(null)
              }
            }, opts.delayMs ?? 0)
          }
        })
        r.on('close', done)
        return r
      },
      createWriteStream: (path: string) => {
        let data = ''
        return new Writable({
          write(chunk, _e, cb) {
            data += chunk
            files.set(path, data)
            cb()
          }
        })
      }
    },
    dirname: (p: string) => posix.dirname(p),
    join: (...p: string[]) => posix.join(...p),
    mkdirp: async () => undefined,
    utimes: async () => undefined,
    replace,
    remove,
    atomic: {
      resolve: async (p: string) => ({ target: p, mode: opts.mode }),
      create: async (p: string) => {
        if (opts.denyTemp) throw new Error('Permission denied')
        files.set(p, '')
      },
      chmod: async (p: string, mode: number) => void modes.set(p, mode),
      replace,
      remove
    }
  }
  return remote
}

async function settle(timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (transfers.hasPending()) {
    if (Date.now() - start > timeoutMs) throw new Error('Transfers do not finish')
    await new Promise((r) => setTimeout(r, 20))
  }
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sshore-tr-'))
  h.concurrency = 2
})
afterEach(async () => {
  await settle()
  transfers.clearFinished()
  rmSync(dir, { recursive: true, force: true })
})

describe('settle per connection', () => {
  it('cancels only the given connection and then rejects new jobs for it', async () => {
    h.remote = fakeRemote({ delayMs: 50 })
    const job = (n: string) => ({ localPath: join(dir, n), remotePath: `/r/${n}`, size: 3, mtime: Date.now() })
    transfers.enqueueFiles('a', 'download', [job('a.txt')])
    transfers.enqueueFiles('b', 'download', [job('b.txt')])
    await transfers.settle(3000, 'a')
    const byName = (n: string) => transfers.list().find((i) => i.name === n)
    expect(byName('a.txt')?.status).toBe('cancelled')
    expect(byName('b.txt')?.status).not.toBe('cancelled')

    transfers.enqueueFiles('a', 'download', [job('new.txt')]) // connection is being closed: enqueue nothing
    expect(byName('new.txt')).toBeUndefined()
    await expect(transfers.enqueue('a', 'download', ['/r/x'], dir)).rejects.toThrow(/being closed/)

    transfers.release('a')
    transfers.enqueueFiles('a', 'download', [job('after.txt')])
    expect(byName('after.txt')).toBeDefined()
  })
})

describe('Download', () => {
  it('replaces an existing file only after a complete transfer', async () => {
    h.remote = fakeRemote()
    const local = join(dir, 'x.txt')
    writeFileSync(local, 'ORIGINAL')
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/x.txt', size: 3, mtime: Date.now() }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect(readFileSync(local, 'utf8')).toBe('NEW')
    expect(readdirSync(dir)).toEqual(['x.txt']) // no .part leftovers
  })

  // Regression: the target file used to be truncated immediately and deleted entirely on error.
  it('leaves the original untouched if the transfer fails', async () => {
    h.remote = fakeRemote({ failDownload: true })
    const local = join(dir, 'x.txt')
    writeFileSync(local, 'ORIGINAL')
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/x.txt', size: 3, mtime: Date.now() }])
    await settle()
    const item = transfers.list()[0]
    expect(item.status).toBe('error')
    expect(item.error).toContain('interrupted')
    expect(readFileSync(local, 'utf8')).toBe('ORIGINAL')
    expect(readdirSync(dir)).toEqual(['x.txt'])
  })
})

describe('Permissions and symlinks', () => {
  const posixOnly = process.platform !== 'win32'

  it.skipIf(!posixOnly)('keeps the permissions of the existing local file when replacing it', async () => {
    h.remote = fakeRemote()
    const local = join(dir, 'run.sh')
    writeFileSync(local, '#!/bin/sh\n')
    chmodSync(local, 0o755)
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/run.sh', size: 3, mtime: Date.now() }])
    await settle()
    expect(readFileSync(local, 'utf8')).toBe('NEW')
    expect(statSync(local).mode & 0o777).toBe(0o755)
  })

  it.skipIf(!posixOnly)('writes to the actual target of a local symlink and keeps the link', async () => {
    h.remote = fakeRemote()
    const real = join(dir, 'real.txt')
    const link = join(dir, 'link.txt')
    writeFileSync(real, 'OLD')
    symlinkSync(real, link)
    transfers.enqueueFiles('s', 'download', [{ localPath: link, remotePath: '/r/x', size: 3, mtime: Date.now() }])
    await settle()
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('NEW')
  })

  it('takes over the permissions of the existing remote file on upload', async () => {
    const remote = fakeRemote({ mode: 0o755 })
    h.remote = remote
    remote.files.set('/r/deploy.sh', 'OLD')
    const local = join(dir, 'deploy.sh')
    writeFileSync(local, 'NEW')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/deploy.sh', size: 3, mtime: Date.now() }])
    await settle()
    expect(remote.files.get('/r/deploy.sh')).toBe('NEW')
    expect(remote.modes.get('/r/deploy.sh')).toBe(0o755)
  })

  it('uploads directly if no file may be created in the remote folder', async () => {
    const remote = fakeRemote({ denyTemp: true })
    h.remote = remote
    remote.files.set('/r/index.php', 'OLD')
    const local = join(dir, 'index.php')
    writeFileSync(local, 'NEW')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/index.php', size: 3, mtime: 0 }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect(remote.files.get('/r/index.php')).toBe('NEW')
  })
})

describe('settle', () => {
  it('cancels everything and waits until the temporary files are cleaned up', async () => {
    h.remote = fakeRemote({ delayMs: 200 })
    h.concurrency = 1
    const jobs = [0, 1, 2].map((i) => ({ localPath: join(dir, `s${i}`), remotePath: `/r/s${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('s', 'download', jobs)
    await new Promise((r) => setTimeout(r, 30)) // first entry is running
    await transfers.settle(2000)
    expect(transfers.list().every((t) => t.status === 'cancelled')).toBe(true)
    expect(readdirSync(dir)).toEqual([]) // no .part leftovers
  })
})

describe('Upload', () => {
  it('writes to a temporary file first and then replaces the target', async () => {
    const remote = fakeRemote()
    h.remote = remote
    remote.files.set('/r/up.txt', 'OLD')
    const local = join(dir, 'up.txt')
    writeFileSync(local, 'NEW CONTENT')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/up.txt', size: 12, mtime: Date.now() }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect([...remote.files.keys()]).toEqual(['/r/up.txt'])
    expect(remote.files.get('/r/up.txt')).toBe('NEW CONTENT')
  })

  it('cleans up the temporary file and leaves the target untouched if the source is missing', async () => {
    const remote = fakeRemote()
    h.remote = remote
    remote.files.set('/r/up.txt', 'OLD')
    transfers.enqueueFiles('s', 'upload', [{ localPath: join(dir, 'does-not-exist'), remotePath: '/r/up.txt', size: 1, mtime: 0 }])
    await settle()
    expect(transfers.list()[0].status).toBe('error')
    expect(remote.files.get('/r/up.txt')).toBe('OLD')
    expect(remote.removed.some((p) => p.endsWith('.part'))).toBe(true)
  })
})

describe('Queue', () => {
  it('limits concurrency per connection', async () => {
    const remote = fakeRemote({ delayMs: 30 })
    h.remote = remote
    h.concurrency = 2
    const jobs = Array.from({ length: 6 }, (_, i) => ({ localPath: join(dir, `f${i}`), remotePath: `/r/f${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('s', 'download', jobs)
    await settle()
    expect(transfers.list().every((t) => t.status === 'done')).toBe(true)
    expect(remote.active.max).toBe(2)
  })

  it('starts per connection independently (two connections = up to twice as many)', async () => {
    const remote = fakeRemote({ delayMs: 30 })
    h.remote = remote
    h.concurrency = 1
    const mk = (p: string) =>
      Array.from({ length: 3 }, (_, i) => ({ localPath: join(dir, `${p}${i}`), remotePath: `/r/${p}${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('a', 'download', mk('a'))
    transfers.enqueueFiles('b', 'download', mk('b'))
    await settle()
    expect(remote.active.max).toBe(2)
  })

  it('with a connection given, cancels only its transfers and clears only its list', async () => {
    h.remote = fakeRemote({ delayMs: 40 })
    h.concurrency = 1
    const mk = (p: string) => [0, 1].map((i) => ({ localPath: join(dir, `${p}${i}`), remotePath: `/r/${p}${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('a', 'download', mk('a'))
    transfers.enqueueFiles('b', 'download', mk('b'))
    transfers.cancelAll('a')
    await settle()
    const status = (sid: string): string[] =>
      transfers
        .list()
        .filter((t) => t.sessionId === sid)
        .map((t) => t.status)
    expect(status('b')).toEqual(['done', 'done'])
    expect(status('a')).toContain('cancelled')
    transfers.clearFinished('a')
    expect(transfers.list().map((t) => t.sessionId)).toEqual(['b', 'b'])
  })

  it('cancels waiting entries and retries them on request', async () => {
    h.remote = fakeRemote({ delayMs: 40 })
    h.concurrency = 1
    const jobs = [0, 1].map((i) => ({ localPath: join(dir, `c${i}`), remotePath: `/r/c${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('s', 'download', jobs)
    const second = transfers.list()[1]
    transfers.cancel(second.id)
    await settle()
    expect(transfers.list()[1].status).toBe('cancelled')
    expect(existsSync(join(dir, 'c1'))).toBe(false)
    transfers.retry(second.id)
    await settle()
    expect(transfers.list()[1].status).toBe('done')
    expect(readFileSync(join(dir, 'c1'), 'utf8')).toBe('NEW')
  })

  it('resets the counters on retry (no negative speed)', async () => {
    h.remote = fakeRemote({ failDownload: true })
    transfers.enqueueFiles('s', 'download', [{ localPath: join(dir, 'r'), remotePath: '/r/r', size: 10, mtime: 0 }])
    await settle()
    const id = transfers.list()[0].id
    expect(transfers.list()[0].status).toBe('error')
    transfers.retry(id)
    expect(transfers.list()[0]).toMatchObject({ transferred: 0, speed: 0, status: expect.stringMatching(/queued|active/) })
    await settle()
  })
})
