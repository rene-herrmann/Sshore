import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ trashItem: vi.fn() }))
vi.mock('electron', () => ({ shell: { trashItem: electron.trashItem } }))

import { decodeText, dirModeFor, isSameFile, LocalFs, looksBinary, TRASH_UNAVAILABLE } from '../../src/main/backends'

const posix = process.platform !== 'win32'
let dir: string
const fs = new LocalFs()

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sshore-unit-'))
  electron.trashItem.mockReset()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('decodeText', () => {
  it('reads UTF-8 including special characters and keeps a BOM', () => {
    expect(decodeText(Buffer.from('Grüße 👋'))).toBe('Grüße 👋')
    expect(decodeText(Buffer.from('﻿x'))).toBe('﻿x')
  })
  it('recognizes binary files', () => {
    expect(looksBinary(Buffer.from([1, 2, 0, 3]))).toBe(true)
    expect(() => decodeText(Buffer.from([1, 2, 0, 3]))).toThrow('BINARY')
  })
  it('rejects non-UTF-8 instead of damaging it', () => {
    expect(() => decodeText(Buffer.from('Gr\xfc\xdfe', 'latin1'))).toThrow('NOT_UTF8')
  })
})

describe('dirModeFor', () => {
  it('adds the execute bit where reading is allowed', () => {
    expect(dirModeFor(0o644)).toBe(0o755)
    expect(dirModeFor(0o600)).toBe(0o700)
    expect(dirModeFor(0o000)).toBe(0o000)
  })
})

describe('LocalFs.remove', () => {
  it('moves to the trash', async () => {
    electron.trashItem.mockResolvedValue(undefined)
    writeFileSync(join(dir, 'a.txt'), 'x')
    await fs.remove(join(dir, 'a.txt'), false)
    expect(electron.trashItem).toHaveBeenCalledOnce()
  })

  it('does NOT delete permanently without notice if there is no trash', async () => {
    electron.trashItem.mockRejectedValue(new Error('no trash'))
    const f = join(dir, 'important.txt')
    writeFileSync(f, 'x')
    await expect(fs.remove(f, false)).rejects.toThrow(TRASH_UNAVAILABLE)
    expect(existsSync(f)).toBe(true)
  })

  it('deletes permanently only on explicit request', async () => {
    const d = join(dir, 'folder')
    mkdirSync(join(d, 'sub'), { recursive: true })
    writeFileSync(join(d, 'sub', 'f'), 'x')
    await fs.remove(d, true, true)
    expect(existsSync(d)).toBe(false)
    expect(electron.trashItem).not.toHaveBeenCalled()
  })
})

describe('LocalFs.chmod', () => {
  it.skipIf(!posix)('recursive: folders stay accessible, symlinks are skipped', async () => {
    const root = join(dir, 'root')
    const outside = join(dir, 'outside.txt')
    writeFileSync(outside, 'x')
    chmodSync(outside, 0o600)
    mkdirSync(join(root, 'sub'), { recursive: true })
    writeFileSync(join(root, 'a.txt'), 'x')
    writeFileSync(join(root, 'sub', 'b.txt'), 'x')
    symlinkSync(outside, join(root, 'link'))
    symlinkSync(root, join(root, 'sub', 'loop')) // cycle

    await fs.chmod(root, 0o640, true)

    expect(statSync(join(root, 'a.txt')).mode & 0o777).toBe(0o640)
    expect(statSync(join(root, 'sub', 'b.txt')).mode & 0o777).toBe(0o640)
    expect(statSync(join(root, 'sub')).mode & 0o777).toBe(0o750)
    expect(statSync(outside).mode & 0o777).toBe(0o600) // symlink target untouched
  })

  it.skipIf(!posix)('not recursive: sets exactly the mode', async () => {
    const f = join(dir, 'f')
    writeFileSync(f, 'x')
    await fs.chmod(f, 0o600, false)
    expect(statSync(f).mode & 0o777).toBe(0o600)
  })
})

describe('LocalFs.list', () => {
  it('resolves ~', async () => {
    expect((await fs.list('~')).path).toBe(homedir())
  })
  it('returns entries with type and size', async () => {
    mkdirSync(join(dir, 'd'))
    writeFileSync(join(dir, 'f.txt'), 'abc')
    const l = await fs.list(dir)
    const byName = Object.fromEntries(l.entries.map((e) => [e.name, e]))
    expect(byName['d'].isDir).toBe(true)
    expect(byName['f.txt']).toMatchObject({ isDir: false, size: 3 })
  })
})

describe('LocalFs.readText / writeText', () => {
  it('detects conflicts via the expected mtime', async () => {
    const f = join(dir, 't.txt')
    writeFileSync(f, 'one')
    const t = await fs.readText(f)
    await fs.writeText(f, 'two', t.mtime) // unchanged: ok
    expect(readFileSync(f, 'utf8')).toBe('two')
    await expect(fs.writeText(f, 'three', t.mtime - 10_000)).rejects.toThrow('CONFLICT')
  })
  it('writes atomically: no .part leftovers, permissions of the original file are kept', async () => {
    const f = join(dir, 'mode.txt')
    writeFileSync(f, 'old')
    if (posix) chmodSync(f, 0o640)
    await fs.writeText(f, 'new')
    expect(readFileSync(f, 'utf8')).toBe('new')
    if (posix) expect(statSync(f).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
  })
  it('creates missing files and leaves the original untouched on error', async () => {
    const f = join(dir, 'new.txt')
    await fs.writeText(f, 'content')
    expect(readFileSync(f, 'utf8')).toBe('content')
    await expect(fs.writeText(join(dir, 'absent', 'x.txt'), 'y')).rejects.toThrow()
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
  })
  it.skipIf(!posix)('keeps a symlink and writes to the actual target', async () => {
    const real = join(dir, 'real.txt')
    const link = join(dir, 'link.txt')
    writeFileSync(real, 'old')
    symlinkSync(real, link)
    await fs.writeText(link, 'new')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('new')
  })
  it.skipIf(!posix || process.getuid?.() === 0)('writes directly if no file may be created in the folder (file writable)', async () => {
    const sub = join(dir, 'ro')
    mkdirSync(sub)
    const f = join(sub, 'index.html')
    writeFileSync(f, 'old')
    chmodSync(sub, 0o555)
    try {
      await fs.writeText(f, 'new')
      expect(readFileSync(f, 'utf8')).toBe('new')
    } finally {
      chmodSync(sub, 0o755)
    }
    expect(readdirSync(sub)).toEqual(['index.html'])
  })
  // Regression: the temp name appended the target name – files with names close to the limit (255 bytes) could no longer be written.
  it('also writes files with very long names', async () => {
    const f = join(dir, `${'x'.repeat(250)}.txt`)
    writeFileSync(f, 'old')
    await fs.writeText(f, 'new')
    expect(readFileSync(f, 'utf8')).toBe('new')
  })
  it.skipIf(!posix)('creates the temporary file with the permissions of the original right away', async () => {
    const tmp = join(dir, '.sshore-test.part')
    await fs.atomic.create(tmp, 0o600)
    expect(statSync(tmp).mode & 0o777).toBe(0o600)
  })
  it('rejects non-UTF-8 files', async () => {
    const f = join(dir, 'latin1.txt')
    writeFileSync(f, Buffer.from('Gr\xfc\xdfe', 'latin1'))
    await expect(fs.readText(f)).rejects.toThrow('NOT_UTF8')
  })
})

describe('isSameFile', () => {
  it('recognizes the same file and distinguishes different ones', async () => {
    const a = join(dir, 'a.txt')
    const b = join(dir, 'b.txt')
    writeFileSync(a, '1')
    writeFileSync(b, '1')
    expect(await isSameFile(a, a)).toBe(true)
    expect(await isSameFile(a, b)).toBe(false)
    expect(await isSameFile(a, join(dir, 'does-not-exist'))).toBe(false)
  })
  it.skipIf(!posix)('treats a hard link as the same file', async () => {
    const a = join(dir, 'a.txt')
    writeFileSync(a, '1')
    linkSync(a, join(dir, 'a2.txt'))
    expect(await isSameFile(a, join(dir, 'a2.txt'))).toBe(true)
  })
})
