import { describe, expect, it } from 'vitest'
import type { FileEntry } from '../../src/shared/types'
import {
  baseName,
  extOf,
  formatEta,
  formatSize,
  joinPath,
  maskToRegExp,
  modeString,
  nameKey,
  sortEntries,
  splitPath
} from '../../src/renderer/src/utils'

const entry = (name: string, o: Partial<FileEntry> = {}): FileEntry => ({
  name,
  path: '/' + name,
  isDir: false,
  isSymlink: false,
  size: 0,
  mtime: 0,
  ...o
})

describe('Formatierung', () => {
  it('formatSize', () => {
    expect(formatSize(0)).toBe('0 B')
    expect(formatSize(-5)).toBe('0 B')
    expect(formatSize(1023)).toBe('1023 B')
    expect(formatSize(1536)).toBe('1.5 KB')
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatSize(250 * 1024 ** 3)).toBe('250 GB')
    // Knapp unter der Einheitsgrenze nie "1024 KB"
    expect(formatSize(1_048_300)).toBe('1.0 MB')
    expect(formatSize(1024 * 1023 + 600)).toBe('1.0 MB')
    expect(formatSize(1024 * 1023)).toBe('1023 KB')
  })
  it('formatEta', () => {
    expect(formatEta(0)).toBe('')
    expect(formatEta(Infinity)).toBe('')
    expect(formatEta(42)).toBe('42 s')
    expect(formatEta(125)).toBe('2 min 5 s')
    expect(formatEta(7200)).toBe('2 h 0 min')
  })
  it('modeString', () => {
    expect(modeString(0o755, true)).toBe('drwxr-xr-x')
    expect(modeString(0o640, false)).toBe('-rw-r-----')
    expect(modeString(undefined, false)).toBe('')
  })
})

describe('Pfade', () => {
  it('splitPath (Unix)', () => {
    expect(splitPath('/var/www', '/')).toEqual([
      { name: '/', path: '/' },
      { name: 'var', path: '/var' },
      { name: 'www', path: '/var/www' }
    ])
  })
  it('splitPath (Windows)', () => {
    expect(splitPath('C:\\Users\\me', '\\')).toEqual([
      { name: 'C:', path: 'C:\\' },
      { name: 'Users', path: 'C:\\Users' },
      { name: 'me', path: 'C:\\Users\\me' }
    ])
  })
  it('splitPath (UNC)', () => {
    expect(splitPath('\\\\srv\\share\\dir', '\\')).toEqual([
      { name: '\\\\srv\\share', path: '\\\\srv\\share\\' },
      { name: 'dir', path: '\\\\srv\\share\\dir' }
    ])
  })
  it('joinPath / baseName / extOf', () => {
    expect(joinPath('/a', 'b', '/')).toBe('/a/b')
    expect(joinPath('/', 'b', '/')).toBe('/b')
    expect(baseName('/a/b/')).toBe('b')
    expect(baseName('C:\\x\\y.txt')).toBe('y.txt')
    expect(extOf('archive.TAR.GZ')).toBe('gz')
    expect(extOf('.bashrc')).toBe('')
  })
})

describe('sortEntries', () => {
  const list = [entry('b.txt', { size: 5 }), entry('a.txt', { size: 9 }), entry('z', { isDir: true }), entry('file10'), entry('file2')]
  it('Ordner stehen immer vorn, Namen natürlich sortiert', () => {
    expect(sortEntries(list, 'name', 1).map((e) => e.name)).toEqual(['z', 'a.txt', 'b.txt', 'file2', 'file10'])
    expect(sortEntries(list, 'name', -1).map((e) => e.name)[0]).toBe('z')
  })
  it('nach Größe absteigend', () => {
    expect(sortEntries(list, 'size', -1).map((e) => e.name)).toEqual(['z', 'a.txt', 'b.txt', 'file2', 'file10'])
  })
  it('verändert die Eingabe nicht', () => {
    const copy = [...list]
    sortEntries(list, 'size', 1)
    expect(list).toEqual(copy)
  })
})

describe('maskToRegExp', () => {
  it('unterstützt * und ? sowie mehrere Muster', () => {
    const re = maskToRegExp('*.log; backup-?')!
    expect(re.test('server.log')).toBe(true)
    expect(re.test('SERVER.LOG')).toBe(true)
    expect(re.test('backup-1')).toBe(true)
    expect(re.test('backup-12')).toBe(false)
    expect(re.test('server.txt')).toBe(false)
  })
  it('behandelt Regex-Sonderzeichen wörtlich', () => {
    const re = maskToRegExp('a.b(1)+[x]')!
    expect(re.test('a.b(1)+[x]')).toBe(true)
    expect(re.test('aXb(1)+[x]')).toBe(false)
  })
  it('liefert null bei leerer Maske', () => {
    expect(maskToRegExp('  ; ,')).toBeNull()
  })
})

describe('nameKey', () => {
  it('vergleicht je nach Einstellung mit oder ohne Groß-/Kleinschreibung', () => {
    expect(nameKey(true)('README.md')).toBe(nameKey(true)('readme.MD'))
    expect(nameKey(false)('README.md')).not.toBe(nameKey(false)('readme.md'))
  })
})
