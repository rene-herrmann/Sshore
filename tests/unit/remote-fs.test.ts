import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))

import { RemoteFs } from '../../src/main/backends'

type Cb = (err?: Error | null, res?: unknown) => void

/** Kleines SFTP-Fake mit Dateien im Speicher; `failRename` lässt gezielt ein rename scheitern. */
function fakeSftp(opts: { posixRename?: 'ok' | 'unsupported' | 'denied'; failRename?: (from: string, to: string) => boolean } = {}) {
  const files = new Map<string, string>()
  const links = new Set<string>()
  const calls: string[] = []
  const sftp = {
    stat: (p: string, cb: Cb) => (files.has(p) ? cb(null, { mode: 0o100644, size: 1, mtime: 0 }) : cb(new Error('No such file'))),
    rename: (from: string, to: string, cb: Cb) => {
      calls.push(`rename ${from} -> ${to}`)
      if (opts.failRename?.(from, to)) return cb(new Error('Verbindung unterbrochen'))
      if (files.has(to)) return cb(new Error('Failure')) // SFTP-rename überschreibt nicht
      files.set(to, files.get(from) ?? '')
      files.delete(from)
      cb(null)
    },
    unlink: (p: string, cb: Cb) => {
      calls.push(`unlink ${p}`)
      files.delete(p)
      cb(null)
    },
    ext_openssh_rename: undefined as unknown,
    lstat: (p: string, cb: Cb) => {
      calls.push(`lstat ${p}`)
      if (links.has(p)) return cb(null, { mode: 0o120777, size: 0, mtime: 0 })
      cb(null, { mode: files.has(p) ? 0o100644 : 0o040755, size: 0, mtime: 0 })
    },
    readdir: (p: string, cb: Cb) => {
      calls.push(`readdir ${p}`)
      cb(null, [])
    },
    rmdir: (p: string, cb: Cb) => {
      calls.push(`rmdir ${p}`)
      cb(null)
    },
    chown: (p: string, uid: number, gid: number, cb: Cb) => {
      calls.push(`chown ${p} ${uid}:${gid}`)
      cb(null)
    }
  }
  if (opts.posixRename) {
    sftp.ext_openssh_rename = (from: string, to: string, cb: Cb) => {
      if (opts.posixRename === 'unsupported') throw new Error('Server does not support this extended request')
      if (opts.posixRename === 'denied') return cb(new Error('Permission denied'))
      calls.push(`posix-rename ${from} -> ${to}`)
      files.set(to, files.get(from) ?? '')
      files.delete(from)
      cb(null)
    }
  }
  return { sftp, files, links, calls }
}

describe('RemoteFs.replace', () => {
  beforeEach(() => vi.clearAllMocks())

  it('nutzt posix-rename, wenn der Server es kann', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'ok' })
    files.set('/d/alt', 'ALT')
    files.set('/d/tmp', 'NEU')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/alt')
    expect(files.get('/d/alt')).toBe('NEU')
    expect(calls).toEqual(['posix-rename /d/tmp -> /d/alt'])
  })

  it('legt das Original ohne posix-rename erst zur Seite und löscht es nach dem Austausch', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'unsupported' })
    files.set('/d/alt', 'ALT')
    files.set('/d/tmp', 'NEU')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/alt')
    expect(files.get('/d/alt')).toBe('NEU')
    expect([...files.keys()].sort()).toEqual(['/d/alt']) // kein Backup übrig
    expect(calls[0]).toMatch(/^rename \/d\/alt -> \/d\/\.sshore-.{8}\.bak$/)
  })

  // Regression: früher wurde das Ziel gelöscht und danach umbenannt – scheiterte das, waren beide Fassungen weg.
  it('stellt das Original wieder her, wenn der Austausch ohne posix-rename scheitert', async () => {
    const { sftp, files } = fakeSftp({ failRename: (from) => from === '/d/tmp' })
    files.set('/d/alt', 'ALT')
    files.set('/d/tmp', 'NEU')
    await expect(new RemoteFs(sftp as never).replace('/d/tmp', '/d/alt')).rejects.toThrow('unterbrochen')
    expect(files.get('/d/alt')).toBe('ALT')
    expect(files.get('/d/tmp')).toBe('NEU') // die neue Fassung bleibt für den Aufrufer erhalten
  })

  it('verschiebt ohne vorhandenes Ziel einfach', async () => {
    const { sftp, files, calls } = fakeSftp()
    files.set('/d/tmp', 'NEU')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/neu')
    expect(files.get('/d/neu')).toBe('NEU')
    expect(calls).toEqual(['rename /d/tmp -> /d/neu'])
  })

  // Regression: jeder Fehler von posix-rename führte zum Fallback mit unlink – auch echte Fehler wie "Permission denied".
  it('umgeht echte Fehler von posix-rename nicht', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'denied' })
    files.set('/d/alt', 'ALT')
    files.set('/d/tmp', 'NEU')
    await expect(new RemoteFs(sftp as never).replace('/d/tmp', '/d/alt')).rejects.toThrow('Permission denied')
    expect(files.get('/d/alt')).toBe('ALT')
    expect(calls).toEqual([])
  })
})

describe('RemoteFs.atomic.chown', () => {
  it('übernimmt die Gruppe, wenn der Besitzer nicht gesetzt werden darf', async () => {
    const tries: string[] = []
    const sftp = {
      chown: (_p: string, uid: number, gid: number, cb: Cb) => {
        tries.push(`${uid}:${gid}`)
        cb(uid === 33 ? new Error('Operation not permitted') : null)
      },
      stat: (_p: string, cb: Cb) => cb(null, { mode: 0o100644, uid: 1000, gid: 1000, size: 0, mtime: 0 })
    }
    await new RemoteFs(sftp as never).atomic.chown?.('/d/tmp', 33, 1001)
    expect(tries).toEqual(['33:1001', '1000:1001'])
  })
})

describe('RemoteFs.remove', () => {
  // Regression: ein Symlink auf einen Ordner wurde als Ordner behandelt – sein Ziel wäre leer geräumt worden
  it('entfernt einen Symlink auf einen Ordner nur, ohne das Ziel zu durchlaufen', async () => {
    const { sftp, files, links, calls } = fakeSftp()
    files.set('/d/current', '')
    links.add('/d/current')
    await new RemoteFs(sftp as never).remove('/d/current', true)
    expect(calls).toEqual(['lstat /d/current', 'unlink /d/current'])
    expect(files.has('/d/current')).toBe(false)
  })

  it('durchläuft echte Ordner und entfernt sie danach', async () => {
    const { sftp, calls } = fakeSftp()
    await new RemoteFs(sftp as never).remove('/d/ordner', true)
    expect(calls).toEqual(['lstat /d/ordner', 'readdir /d/ordner', 'rmdir /d/ordner'])
  })
})

describe('RemoteFs.list', () => {
  function listSftp(
    readdirs: Record<string, { filename: string; attrs: { mode: number; size: number; mtime: number } }[]>,
    stats: Record<string, { mode: number; size: number; mtime: number }> = {}
  ) {
    const read: string[] = []
    return {
      read,
      sftp: {
        realpath: (_p: string, cb: Cb) => cb(null, '/home/ben'),
        readdir: (p: string, cb: Cb) => {
          read.push(p)
          cb(null, readdirs[p] ?? [])
        },
        stat: (p: string, cb: Cb) => (stats[p] ? cb(null, stats[p]) : cb(new Error('No such file')))
      }
    }
  }
  const f = (filename: string) => ({ filename, attrs: { mode: 0o100644, size: 1, mtime: 0 } })

  it('zeigt Namen mit : und \\, die auf dem Server gültig sind', async () => {
    const { sftp } = listSftp({ '/d': [f('app-12:00.log'), f('a\\b'), f('..'), f('x')] })
    const l = await new RemoteFs(sftp as never).list('/d')
    expect(l.entries.map((e) => e.name)).toEqual(['app-12:00.log', 'a\\b', 'x'])
  })

  it('löst relative Pfade gegen das Home-Verzeichnis auf', async () => {
    const { sftp, read } = listSftp({ '/home/ben/www': [f('index.html')] })
    const l = await new RemoteFs(sftp as never).list('www')
    expect(read).toEqual(['/home/ben/www'])
    expect(l.path).toBe('/home/ben/www')
    expect(l.parent).toBe('/home/ben')
  })

  it('zeigt bei Symlinks die Rechte des Ziels (chmod folgt dem Link)', async () => {
    const link = { filename: 'current', attrs: { mode: 0o120777, size: 9, mtime: 0 } }
    const { sftp } = listSftp({ '/d': [link] }, { '/d/current': { mode: 0o040750, size: 4096, mtime: 5 } })
    const [e] = (await new RemoteFs(sftp as never).list('/d')).entries
    expect(e).toMatchObject({ isSymlink: true, isDir: true, mode: 0o750 })
  })
})
