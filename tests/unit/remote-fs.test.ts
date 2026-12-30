import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))

import { RemoteFs } from '../../src/main/backends'

type Cb = (err?: Error | null, res?: unknown) => void

/** Small SFTP fake with files in memory; `failRename` makes a specific rename fail. */
function fakeSftp(opts: { posixRename?: 'ok' | 'unsupported' | 'denied'; failRename?: (from: string, to: string) => boolean } = {}) {
  const files = new Map<string, string>()
  const links = new Set<string>()
  const calls: string[] = []
  const sftp = {
    stat: (p: string, cb: Cb) => (files.has(p) ? cb(null, { mode: 0o100644, size: 1, mtime: 0 }) : cb(new Error('No such file'))),
    rename: (from: string, to: string, cb: Cb) => {
      calls.push(`rename ${from} -> ${to}`)
      if (opts.failRename?.(from, to)) return cb(new Error('Connection interrupted'))
      if (files.has(to)) return cb(new Error('Failure')) // SFTP rename does not overwrite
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

  it('uses posix-rename if the server supports it', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'ok' })
    files.set('/d/target', 'OLD')
    files.set('/d/tmp', 'NEW')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/target')
    expect(files.get('/d/target')).toBe('NEW')
    expect(calls).toEqual(['posix-rename /d/tmp -> /d/target'])
  })

  it('without posix-rename moves the original aside first and deletes it after the swap', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'unsupported' })
    files.set('/d/target', 'OLD')
    files.set('/d/tmp', 'NEW')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/target')
    expect(files.get('/d/target')).toBe('NEW')
    expect([...files.keys()].sort()).toEqual(['/d/target']) // no backup left over
    expect(calls[0]).toMatch(/^rename \/d\/target -> \/d\/\.sshore-.{8}\.bak$/)
  })

  // Regression: the target used to be deleted and then renamed – if that failed, both versions were gone.
  it('restores the original if the swap fails without posix-rename', async () => {
    const { sftp, files } = fakeSftp({ failRename: (from) => from === '/d/tmp' })
    files.set('/d/target', 'OLD')
    files.set('/d/tmp', 'NEW')
    await expect(new RemoteFs(sftp as never).replace('/d/tmp', '/d/target')).rejects.toThrow('interrupted')
    expect(files.get('/d/target')).toBe('OLD')
    expect(files.get('/d/tmp')).toBe('NEW') // the new version is preserved for the caller
  })

  it('simply moves if there is no existing target', async () => {
    const { sftp, files, calls } = fakeSftp()
    files.set('/d/tmp', 'NEW')
    await new RemoteFs(sftp as never).replace('/d/tmp', '/d/new')
    expect(files.get('/d/new')).toBe('NEW')
    expect(calls).toEqual(['rename /d/tmp -> /d/new'])
  })

  // Regression: every posix-rename error led to the unlink fallback – including real errors such as "Permission denied".
  it('does not bypass real posix-rename errors', async () => {
    const { sftp, files, calls } = fakeSftp({ posixRename: 'denied' })
    files.set('/d/target', 'OLD')
    files.set('/d/tmp', 'NEW')
    await expect(new RemoteFs(sftp as never).replace('/d/tmp', '/d/target')).rejects.toThrow('Permission denied')
    expect(files.get('/d/target')).toBe('OLD')
    expect(calls).toEqual([])
  })
})

describe('RemoteFs.atomic.chown', () => {
  it('takes over the group if the owner may not be set', async () => {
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
  // Regression: a symlink to a folder was treated as a folder – its target would have been emptied
  it('only removes a symlink to a folder without traversing the target', async () => {
    const { sftp, files, links, calls } = fakeSftp()
    files.set('/d/current', '')
    links.add('/d/current')
    await new RemoteFs(sftp as never).remove('/d/current', true)
    expect(calls).toEqual(['lstat /d/current', 'unlink /d/current'])
    expect(files.has('/d/current')).toBe(false)
  })

  it('traverses real folders and removes them afterwards', async () => {
    const { sftp, calls } = fakeSftp()
    await new RemoteFs(sftp as never).remove('/d/folder', true)
    expect(calls).toEqual(['lstat /d/folder', 'readdir /d/folder', 'rmdir /d/folder'])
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

  it('shows names with : and \\, which are valid on the server', async () => {
    const { sftp } = listSftp({ '/d': [f('app-12:00.log'), f('a\\b'), f('..'), f('x')] })
    const l = await new RemoteFs(sftp as never).list('/d')
    expect(l.entries.map((e) => e.name)).toEqual(['app-12:00.log', 'a\\b', 'x'])
  })

  it('resolves relative paths against the home directory', async () => {
    const { sftp, read } = listSftp({ '/home/ben/www': [f('index.html')] })
    const l = await new RemoteFs(sftp as never).list('www')
    expect(read).toEqual(['/home/ben/www'])
    expect(l.path).toBe('/home/ben/www')
    expect(l.parent).toBe('/home/ben')
  })

  it('shows the permissions of the target for symlinks (chmod follows the link)', async () => {
    const link = { filename: 'current', attrs: { mode: 0o120777, size: 9, mtime: 0 } }
    const { sftp } = listSftp({ '/d': [link] }, { '/d/current': { mode: 0o040750, size: 4096, mtime: 5 } })
    const [e] = (await new RemoteFs(sftp as never).list('/d')).entries
    expect(e).toMatchObject({ isSymlink: true, isDir: true, mode: 0o750 })
  })
})
