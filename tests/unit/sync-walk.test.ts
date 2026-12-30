import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {}, shell: {}, BrowserWindow: { getAllWindows: () => [] } }))

import { resolveLocalDir, resolveRemoteDir, walkLocal, walkRemote } from '../../src/main/sync'

const canTestPermissions = process.platform !== 'win32' && process.getuid?.() !== 0
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sshore-walk-'))
})
afterEach(() => {
  // Reset permissions, otherwise the directory cannot be removed
  try {
    chmodSync(join(dir, 'locked'), 0o755)
  } catch {
    /* does not exist */
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('walkLocal', () => {
  it('reads nested folders with relative paths', async () => {
    mkdirSync(join(dir, 'a/b'), { recursive: true })
    writeFileSync(join(dir, 'a/b/f.txt'), 'abc')
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['a', 'a/b', 'a/b/f.txt'])
    expect(m.get('a/b/f.txt')).toMatchObject({ isDir: false, size: 3 })
  })

  it('skips Sshore helper files but not similarly named files', async () => {
    writeFileSync(join(dir, '.sshore-1a2b3c4d.part'), 'x')
    writeFileSync(join(dir, '.sshore-1a2b3c4d.bak'), 'x')
    writeFileSync(join(dir, '.sshore-note.txt'), 'x')
    writeFileSync(join(dir, 'real.part'), 'x')
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['.sshore-note.txt', 'real.part'])
  })

  // Regression: an unreadable subfolder used to be skipped silently,
  // so "delete extraneous" would have deleted the corresponding files on the server.
  it.skipIf(!canTestPermissions)('aborts if a subfolder is not readable', async () => {
    mkdirSync(join(dir, 'locked'))
    writeFileSync(join(dir, 'locked', 'important.txt'), 'x')
    chmodSync(join(dir, 'locked'), 0o000)
    await expect(walkLocal(dir)).rejects.toThrow(/EACCES/)
  })
})

describe('resolveRemoteDir', () => {
  const rfs = { realpath: async () => '/home/ben' }
  it('expands ~ to the home directory', async () => {
    expect(await resolveRemoteDir(rfs, '~')).toBe('/home/ben')
    expect(await resolveRemoteDir(rfs, '~/www')).toBe('/home/ben/www')
    expect(await resolveRemoteDir(rfs, '  ~/www ')).toBe('/home/ben/www')
  })
  it('leaves absolute paths unchanged', async () => {
    expect(await resolveRemoteDir(rfs, '/srv/a')).toBe('/srv/a')
  })
  it('resolves relative paths against the home directory (like the file list)', async () => {
    expect(await resolveRemoteDir(rfs, 'www')).toBe('/home/ben/www')
    expect(await resolveRemoteDir(rfs, '.')).toBe('/home/ben')
  })
})

describe('resolveLocalDir', () => {
  it('expands ~ and leaves other paths unchanged', () => {
    // `resolve` makes the expectation platform-independent (on Windows a drive letter is added)
    const home = resolve('/Users/ben')
    expect(resolveLocalDir('~', home)).toBe(home)
    expect(resolveLocalDir(' ~/Projects ', home)).toBe(join(home, 'Projects'))
    expect(resolveLocalDir('/srv/a', home)).toBe(resolve('/srv/a'))
    expect(resolveLocalDir('Projects', home)).toBe(join(home, 'Projects'))
  })
})

describe('Symlinks in the tree', () => {
  it.skipIf(process.platform === 'win32')('locally: links to files count as files, links to folders and broken ones do not', async () => {
    mkdirSync(join(dir, 'folder'))
    writeFileSync(join(dir, 'real.txt'), 'abc')
    symlinkSync(join(dir, 'real.txt'), join(dir, 'link.txt'))
    symlinkSync(join(dir, 'folder'), join(dir, 'dirlink'))
    symlinkSync(join(dir, 'missing'), join(dir, 'broken'))
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['folder', 'link.txt', 'real.txt'])
    expect(m.get('link.txt')).toMatchObject({ isDir: false, size: 3 })
  })

  it('remote: same rules as locally', async () => {
    const entry = (name: string, isDir: boolean, isSymlink: boolean) => ({
      name,
      path: `/r/${name}`,
      isDir,
      isSymlink,
      size: 5,
      mtime: 0
    })
    const targets: Record<string, { isDir: boolean } | null> = {
      '/r/filelink': { isDir: false },
      '/r/dirlink': { isDir: true },
      '/r/broken': null
    }
    const rfs = {
      list: async () => ({
        path: '/r',
        parent: '/',
        sep: '/' as const,
        entries: [entry('file', false, false), entry('filelink', false, true), entry('dirlink', true, true), entry('broken', false, true)]
      }),
      stat: async (p: string) => targets[p] as never
    }
    const m = await walkRemote(rfs, '/r')
    expect([...m.keys()].sort()).toEqual(['file', 'filelink'])
  })
})
