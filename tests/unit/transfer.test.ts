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

/** In-Memory-Gegenstelle für SFTP. */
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
                this.push('TEIL')
                this.destroy(new Error('Verbindung unterbrochen'))
              } else {
                this.push(files.get(path) ?? 'NEU')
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
    if (Date.now() - start > timeoutMs) throw new Error('Transfers werden nicht fertig')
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

describe('settle je Verbindung', () => {
  it('bricht nur die genannte Verbindung ab und weist danach neue Aufträge für sie ab', async () => {
    h.remote = fakeRemote({ delayMs: 50 })
    const job = (n: string) => ({ localPath: join(dir, n), remotePath: `/r/${n}`, size: 3, mtime: Date.now() })
    transfers.enqueueFiles('a', 'download', [job('a.txt')])
    transfers.enqueueFiles('b', 'download', [job('b.txt')])
    await transfers.settle(3000, 'a')
    const byName = (n: string) => transfers.list().find((i) => i.name === n)
    expect(byName('a.txt')?.status).toBe('cancelled')
    expect(byName('b.txt')?.status).not.toBe('cancelled')

    transfers.enqueueFiles('a', 'download', [job('neu.txt')]) // Verbindung wird getrennt: nichts mehr einreihen
    expect(byName('neu.txt')).toBeUndefined()
    await expect(transfers.enqueue('a', 'download', ['/r/x'], dir)).rejects.toThrow(/getrennt/)

    transfers.release('a')
    transfers.enqueueFiles('a', 'download', [job('danach.txt')])
    expect(byName('danach.txt')).toBeDefined()
  })
})

describe('Download', () => {
  it('ersetzt eine vorhandene Datei erst nach vollständiger Übertragung', async () => {
    h.remote = fakeRemote()
    const local = join(dir, 'x.txt')
    writeFileSync(local, 'ORIGINAL')
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/x.txt', size: 3, mtime: Date.now() }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect(readFileSync(local, 'utf8')).toBe('NEU')
    expect(readdirSync(dir)).toEqual(['x.txt']) // keine .part-Reste
  })

  // Regression: früher wurde die Zieldatei sofort gekürzt und bei einem Fehler ganz gelöscht.
  it('lässt das Original unangetastet, wenn die Übertragung scheitert', async () => {
    h.remote = fakeRemote({ failDownload: true })
    const local = join(dir, 'x.txt')
    writeFileSync(local, 'ORIGINAL')
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/x.txt', size: 3, mtime: Date.now() }])
    await settle()
    const item = transfers.list()[0]
    expect(item.status).toBe('error')
    expect(item.error).toContain('unterbrochen')
    expect(readFileSync(local, 'utf8')).toBe('ORIGINAL')
    expect(readdirSync(dir)).toEqual(['x.txt'])
  })
})

describe('Rechte und Symlinks', () => {
  const posixOnly = process.platform !== 'win32'

  it.skipIf(!posixOnly)('behält beim Ersetzen die Rechte der vorhandenen lokalen Datei', async () => {
    h.remote = fakeRemote()
    const local = join(dir, 'run.sh')
    writeFileSync(local, '#!/bin/sh\n')
    chmodSync(local, 0o755)
    transfers.enqueueFiles('s', 'download', [{ localPath: local, remotePath: '/r/run.sh', size: 3, mtime: Date.now() }])
    await settle()
    expect(readFileSync(local, 'utf8')).toBe('NEU')
    expect(statSync(local).mode & 0o777).toBe(0o755)
  })

  it.skipIf(!posixOnly)('schreibt bei einem lokalen Symlink in das eigentliche Ziel und behält den Link', async () => {
    h.remote = fakeRemote()
    const real = join(dir, 'real.txt')
    const link = join(dir, 'link.txt')
    writeFileSync(real, 'ALT')
    symlinkSync(real, link)
    transfers.enqueueFiles('s', 'download', [{ localPath: link, remotePath: '/r/x', size: 3, mtime: Date.now() }])
    await settle()
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('NEU')
  })

  it('übernimmt beim Upload die Rechte der vorhandenen Remote-Datei', async () => {
    const remote = fakeRemote({ mode: 0o755 })
    h.remote = remote
    remote.files.set('/r/deploy.sh', 'ALT')
    const local = join(dir, 'deploy.sh')
    writeFileSync(local, 'NEU')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/deploy.sh', size: 3, mtime: Date.now() }])
    await settle()
    expect(remote.files.get('/r/deploy.sh')).toBe('NEU')
    expect(remote.modes.get('/r/deploy.sh')).toBe(0o755)
  })

  it('lädt direkt hoch, wenn im Remote-Ordner keine Datei angelegt werden darf', async () => {
    const remote = fakeRemote({ denyTemp: true })
    h.remote = remote
    remote.files.set('/r/index.php', 'ALT')
    const local = join(dir, 'index.php')
    writeFileSync(local, 'NEU')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/index.php', size: 3, mtime: 0 }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect(remote.files.get('/r/index.php')).toBe('NEU')
  })
})

describe('settle', () => {
  it('bricht alles ab und wartet, bis die temporären Dateien aufgeräumt sind', async () => {
    h.remote = fakeRemote({ delayMs: 200 })
    h.concurrency = 1
    const jobs = [0, 1, 2].map((i) => ({ localPath: join(dir, `s${i}`), remotePath: `/r/s${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('s', 'download', jobs)
    await new Promise((r) => setTimeout(r, 30)) // erster Eintrag läuft
    await transfers.settle(2000)
    expect(transfers.list().every((t) => t.status === 'cancelled')).toBe(true)
    expect(readdirSync(dir)).toEqual([]) // keine .part-Reste
  })
})

describe('Upload', () => {
  it('schreibt zuerst in eine temporäre Datei und ersetzt dann das Ziel', async () => {
    const remote = fakeRemote()
    h.remote = remote
    remote.files.set('/r/up.txt', 'ALT')
    const local = join(dir, 'up.txt')
    writeFileSync(local, 'NEUER INHALT')
    transfers.enqueueFiles('s', 'upload', [{ localPath: local, remotePath: '/r/up.txt', size: 12, mtime: Date.now() }])
    await settle()
    expect(transfers.list()[0].status).toBe('done')
    expect([...remote.files.keys()]).toEqual(['/r/up.txt'])
    expect(remote.files.get('/r/up.txt')).toBe('NEUER INHALT')
  })

  it('räumt die temporäre Datei auf und lässt das Ziel unberührt, wenn die Quelle fehlt', async () => {
    const remote = fakeRemote()
    h.remote = remote
    remote.files.set('/r/up.txt', 'ALT')
    transfers.enqueueFiles('s', 'upload', [{ localPath: join(dir, 'gibt-es-nicht'), remotePath: '/r/up.txt', size: 1, mtime: 0 }])
    await settle()
    expect(transfers.list()[0].status).toBe('error')
    expect(remote.files.get('/r/up.txt')).toBe('ALT')
    expect(remote.removed.some((p) => p.endsWith('.part'))).toBe(true)
  })
})

describe('Warteschlange', () => {
  it('begrenzt die Parallelität pro Verbindung', async () => {
    const remote = fakeRemote({ delayMs: 30 })
    h.remote = remote
    h.concurrency = 2
    const jobs = Array.from({ length: 6 }, (_, i) => ({ localPath: join(dir, `f${i}`), remotePath: `/r/f${i}`, size: 3, mtime: 0 }))
    transfers.enqueueFiles('s', 'download', jobs)
    await settle()
    expect(transfers.list().every((t) => t.status === 'done')).toBe(true)
    expect(remote.active.max).toBe(2)
  })

  it('startet je Verbindung unabhängig (zwei Verbindungen = bis zu doppelt so viele)', async () => {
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

  it('bricht mit Verbindungsangabe nur deren Übertragungen ab und räumt nur deren Liste auf', async () => {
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

  it('bricht wartende Einträge ab und wiederholt sie auf Wunsch', async () => {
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
    expect(readFileSync(join(dir, 'c1'), 'utf8')).toBe('NEU')
  })

  it('setzt beim Wiederholen die Zähler zurück (keine negative Geschwindigkeit)', async () => {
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
