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
  // Rechte zurücksetzen, sonst lässt sich das Verzeichnis nicht entfernen
  try {
    chmodSync(join(dir, 'gesperrt'), 0o755)
  } catch {
    /* existiert nicht */
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('walkLocal', () => {
  it('liest verschachtelte Ordner mit relativen Pfaden', async () => {
    mkdirSync(join(dir, 'a/b'), { recursive: true })
    writeFileSync(join(dir, 'a/b/f.txt'), 'abc')
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['a', 'a/b', 'a/b/f.txt'])
    expect(m.get('a/b/f.txt')).toMatchObject({ isDir: false, size: 3 })
  })

  it('übergeht Hilfsdateien von Sshore, aber keine ähnlich benannten Dateien', async () => {
    writeFileSync(join(dir, '.sshore-1a2b3c4d.part'), 'x')
    writeFileSync(join(dir, '.sshore-1a2b3c4d.bak'), 'x')
    writeFileSync(join(dir, '.sshore-notiz.txt'), 'x')
    writeFileSync(join(dir, 'echt.part'), 'x')
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['.sshore-notiz.txt', 'echt.part'])
  })

  // Regression: ein nicht lesbarer Unterordner wurde früher still übersprungen,
  // wodurch "Überflüssiges löschen" die entsprechenden Dateien auf dem Server gelöscht hätte.
  it.skipIf(!canTestPermissions)('bricht ab, wenn ein Unterordner nicht lesbar ist', async () => {
    mkdirSync(join(dir, 'gesperrt'))
    writeFileSync(join(dir, 'gesperrt', 'wichtig.txt'), 'x')
    chmodSync(join(dir, 'gesperrt'), 0o000)
    await expect(walkLocal(dir)).rejects.toThrow(/EACCES/)
  })
})

describe('resolveRemoteDir', () => {
  const rfs = { realpath: async () => '/home/ben' }
  it('erweitert ~ zum Home-Verzeichnis', async () => {
    expect(await resolveRemoteDir(rfs, '~')).toBe('/home/ben')
    expect(await resolveRemoteDir(rfs, '~/www')).toBe('/home/ben/www')
    expect(await resolveRemoteDir(rfs, '  ~/www ')).toBe('/home/ben/www')
  })
  it('lässt absolute Pfade unverändert', async () => {
    expect(await resolveRemoteDir(rfs, '/srv/a')).toBe('/srv/a')
  })
  it('löst relative Pfade gegen das Home-Verzeichnis auf (wie die Dateiliste)', async () => {
    expect(await resolveRemoteDir(rfs, 'www')).toBe('/home/ben/www')
    expect(await resolveRemoteDir(rfs, '.')).toBe('/home/ben')
  })
})

describe('resolveLocalDir', () => {
  it('erweitert ~ und lässt andere Pfade unverändert', () => {
    // `resolve` macht die Erwartung plattformunabhängig (unter Windows kommt ein Laufwerksbuchstabe hinzu)
    const home = resolve('/Users/ben')
    expect(resolveLocalDir('~', home)).toBe(home)
    expect(resolveLocalDir(' ~/Projekte ', home)).toBe(join(home, 'Projekte'))
    expect(resolveLocalDir('/srv/a', home)).toBe(resolve('/srv/a'))
    expect(resolveLocalDir('Projekte', home)).toBe(join(home, 'Projekte'))
  })
})

describe('Symlinks im Baum', () => {
  it.skipIf(process.platform === 'win32')('lokal: Links auf Dateien zählen als Datei, Links auf Ordner und defekte nicht', async () => {
    mkdirSync(join(dir, 'ordner'))
    writeFileSync(join(dir, 'echt.txt'), 'abc')
    symlinkSync(join(dir, 'echt.txt'), join(dir, 'link.txt'))
    symlinkSync(join(dir, 'ordner'), join(dir, 'ordnerlink'))
    symlinkSync(join(dir, 'gibtsnicht'), join(dir, 'kaputt'))
    const m = await walkLocal(dir)
    expect([...m.keys()].sort()).toEqual(['echt.txt', 'link.txt', 'ordner'])
    expect(m.get('link.txt')).toMatchObject({ isDir: false, size: 3 })
  })

  it('remote: gleiche Regeln wie lokal', async () => {
    const entry = (name: string, isDir: boolean, isSymlink: boolean) => ({
      name,
      path: `/r/${name}`,
      isDir,
      isSymlink,
      size: 5,
      mtime: 0
    })
    const targets: Record<string, { isDir: boolean } | null> = {
      '/r/dateilink': { isDir: false },
      '/r/ordnerlink': { isDir: true },
      '/r/kaputt': null
    }
    const rfs = {
      list: async () => ({
        path: '/r',
        parent: '/',
        sep: '/' as const,
        entries: [
          entry('datei', false, false),
          entry('dateilink', false, true),
          entry('ordnerlink', true, true),
          entry('kaputt', false, true)
        ]
      }),
      stat: async (p: string) => targets[p] as never
    }
    const m = await walkRemote(rfs, '/r')
    expect([...m.keys()].sort()).toEqual(['datei', 'dateilink'])
  })
})
