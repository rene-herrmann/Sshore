import { describe, expect, it } from 'vitest'
import { type AtomicFs, atomicWrite, isHelperName, isPermissionDenied, partPath, siblingPath } from '../../src/main/atomic'

/** In-memory file system that records the calls. */
function fakeFs(opts: { mode?: number; target?: string; denyCreate?: Error; owner?: { uid: number; gid: number } } = {}) {
  const files = new Map<string, string>([['/d/f.txt', 'OLD']])
  const calls: string[] = []
  const afs: AtomicFs = {
    resolve: async (p) => ({ target: opts.target ?? p, mode: opts.mode, owner: opts.owner }),
    create: async (p, mode) => {
      calls.push(`create ${p} ${mode === undefined ? '-' : mode.toString(8)}`)
      if (opts.denyCreate) throw opts.denyCreate
      files.set(p, '')
    },
    chmod: async (p, m) => void calls.push(`chmod ${p} ${m.toString(8)}`),
    chown: async (p, uid, gid) => void calls.push(`chown ${p} ${uid}:${gid}`),
    replace: async (from, to) => {
      calls.push(`replace ${from} -> ${to}`)
      files.set(to, files.get(from) ?? '')
      files.delete(from)
    },
    remove: async (p) => {
      calls.push(`remove ${p}`)
      files.delete(p)
    }
  }
  return { files, calls, afs }
}

describe('isHelperName', () => {
  it('recognizes exactly the names produced by siblingPath', () => {
    expect(isHelperName(partPath('/d/f.txt', 'abcdef123456').split('/').pop() as string)).toBe(true)
    expect(isHelperName(siblingPath('/d/f.txt', 'abcdef123456', 'bak').split('/').pop() as string)).toBe(true)
    expect(isHelperName('.sshore-note.txt')).toBe(false)
    expect(isHelperName('f.part')).toBe(false)
  })
})

describe('siblingPath / partPath', () => {
  it('creates a short, hidden file in the same folder', () => {
    expect(siblingPath('/a/b/file.txt', 'abcdef123456', 'part')).toBe('/a/b/.sshore-abcdef12.part')
    expect(siblingPath('C:\\Users\\x\\file.txt', 'abcdef123456', 'bak')).toBe('C:\\Users\\x\\.sshore-abcdef12.bak')
    expect(siblingPath('file.txt', 'abcdef123456', 'part')).toBe('.sshore-abcdef12.part')
  })
  it('is independent of the length of the target name', () => {
    const long = `/d/${'x'.repeat(250)}.txt`
    expect(partPath(long, 'id').length).toBeLessThan(40)
  })
})

describe('isPermissionDenied', () => {
  it('recognizes local and SFTP errors', () => {
    expect(isPermissionDenied(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(true)
    expect(isPermissionDenied(Object.assign(new Error('x'), { code: 'EPERM' }))).toBe(true)
    expect(isPermissionDenied(new Error('Permission denied'))).toBe(true)
    expect(isPermissionDenied(new Error('No such file'))).toBe(false)
    expect(isPermissionDenied(undefined)).toBe(false)
  })
})

describe('atomicWrite', () => {
  it('writes to the temporary file, takes over the permissions and then replaces the target', async () => {
    const { files, calls, afs } = fakeFs({ mode: 0o755 })
    const tmp = partPath('/d/f.txt', 'abcdef123456')
    const how = await atomicWrite(
      afs,
      '/d/f.txt',
      'abcdef123456',
      async (dest) => void files.set(dest, 'NEW'),
      async (dest) => void calls.push(`finish ${dest}`)
    )
    expect(how).toBe('atomic')
    expect(files.get('/d/f.txt')).toBe('NEW')
    expect([...files.keys()]).toEqual(['/d/f.txt']) // no .part leftovers
    expect(calls).toEqual([`create ${tmp} 755`, `chmod ${tmp} 755`, `finish ${tmp}`, `replace ${tmp} -> /d/f.txt`])
  })

  // Regression: the temp file was created with default permissions and was more readable than the original until the chmod.
  it('creates the temporary file with the (not wider) permissions of the original right away', async () => {
    const { calls, afs } = fakeFs({ mode: 0o600 })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    expect(calls[0]).toMatch(/^create .* 600$/)
  })

  it('keeps the temp file writable for the owner even if the original is read-only', async () => {
    const { calls, afs } = fakeFs({ mode: 0o444 })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    expect(calls[0]).toMatch(/^create .* 644$/) // 444 | 600
    expect(calls.some((c) => c.startsWith('chmod') && c.endsWith(' 444'))).toBe(true) // 444 again in the end
  })

  it('takes over owner and group before the permissions', async () => {
    const { calls, afs } = fakeFs({ mode: 0o664, owner: { uid: 33, gid: 1001 } })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    const chown = calls.findIndex((c) => c.startsWith('chown'))
    const chmod = calls.findIndex((c) => c.startsWith('chmod'))
    expect(calls[chown]).toMatch(/ 33:1001$/)
    expect(chown).toBeGreaterThan(-1)
    expect(chown).toBeLessThan(chmod)
  })

  it('sets no permissions if the file does not exist yet', async () => {
    const { files, calls, afs } = fakeFs()
    await atomicWrite(afs, '/d/f.txt', 'id', async (dest) => void files.set(dest, 'NEW'))
    expect(calls.some((c) => c.startsWith('chmod'))).toBe(false)
  })

  it('works on the resolved target (symlink)', async () => {
    const { files, afs } = fakeFs({ target: '/real/f.txt' })
    files.set('/real/f.txt', 'OLD')
    await atomicWrite(afs, '/d/link.txt', 'id', async (dest) => void files.set(dest, 'NEW'))
    expect(files.get('/real/f.txt')).toBe('NEW')
    expect(files.get('/d/link.txt')).toBeUndefined()
  })

  it('cleans up and leaves the original untouched if writing fails', async () => {
    const { files, calls, afs } = fakeFs()
    await expect(
      atomicWrite(afs, '/d/f.txt', 'id', async (dest) => {
        files.set(dest, 'PART')
        throw new Error('Connection interrupted')
      })
    ).rejects.toThrow('interrupted')
    expect(files.get('/d/f.txt')).toBe('OLD')
    expect([...files.keys()]).toEqual(['/d/f.txt'])
    expect(calls.some((c) => c.startsWith('remove') && c.endsWith('.part'))).toBe(true)
  })

  it('writes directly if no file may be created in the folder', async () => {
    const { files, calls, afs } = fakeFs({ denyCreate: new Error('Permission denied') })
    const how = await atomicWrite(
      afs,
      '/d/f.txt',
      'id',
      async (dest) => void files.set(dest, 'NEW'),
      async (dest) => void calls.push(`finish ${dest}`)
    )
    expect(how).toBe('direct')
    expect(files.get('/d/f.txt')).toBe('NEW')
    expect(calls).toContain('finish /d/f.txt')
    expect(calls.some((c) => c.startsWith('replace'))).toBe(false)
  })

  it('passes on other creation errors instead of writing directly', async () => {
    const { files, afs } = fakeFs({ denyCreate: Object.assign(new Error('No space left'), { code: 'ENOSPC' }) })
    await expect(atomicWrite(afs, '/d/f.txt', 'id', async (dest) => void files.set(dest, 'NEW'))).rejects.toThrow('space')
    expect(files.get('/d/f.txt')).toBe('OLD')
  })
})
