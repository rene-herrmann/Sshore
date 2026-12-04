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
  it('liest UTF-8 inkl. Sonderzeichen und behält ein BOM', () => {
    expect(decodeText(Buffer.from('Grüße 👋'))).toBe('Grüße 👋')
    expect(decodeText(Buffer.from('﻿x'))).toBe('﻿x')
  })
  it('erkennt Binärdateien', () => {
    expect(looksBinary(Buffer.from([1, 2, 0, 3]))).toBe(true)
    expect(() => decodeText(Buffer.from([1, 2, 0, 3]))).toThrow('BINARY')
  })
  it('lehnt Nicht-UTF-8 ab, statt es zu beschädigen', () => {
    expect(() => decodeText(Buffer.from('Gr\xfc\xdfe', 'latin1'))).toThrow('NOT_UTF8')
  })
})

describe('dirModeFor', () => {
  it('ergänzt das Ausführen-Bit, wo gelesen werden darf', () => {
    expect(dirModeFor(0o644)).toBe(0o755)
    expect(dirModeFor(0o600)).toBe(0o700)
    expect(dirModeFor(0o000)).toBe(0o000)
  })
})

describe('LocalFs.remove', () => {
  it('verschiebt in den Papierkorb', async () => {
    electron.trashItem.mockResolvedValue(undefined)
    writeFileSync(join(dir, 'a.txt'), 'x')
    await fs.remove(join(dir, 'a.txt'), false)
    expect(electron.trashItem).toHaveBeenCalledOnce()
  })

  it('löscht NICHT still dauerhaft, wenn der Papierkorb fehlt', async () => {
    electron.trashItem.mockRejectedValue(new Error('kein Papierkorb'))
    const f = join(dir, 'wichtig.txt')
    writeFileSync(f, 'x')
    await expect(fs.remove(f, false)).rejects.toThrow(TRASH_UNAVAILABLE)
    expect(existsSync(f)).toBe(true)
  })

  it('löscht dauerhaft nur auf ausdrücklichen Wunsch', async () => {
    const d = join(dir, 'ordner')
    mkdirSync(join(d, 'sub'), { recursive: true })
    writeFileSync(join(d, 'sub', 'f'), 'x')
    await fs.remove(d, true, true)
    expect(existsSync(d)).toBe(false)
    expect(electron.trashItem).not.toHaveBeenCalled()
  })
})

describe('LocalFs.chmod', () => {
  it.skipIf(!posix)('rekursiv: Ordner bleiben betretbar, Symlinks werden übersprungen', async () => {
    const root = join(dir, 'root')
    const outside = join(dir, 'outside.txt')
    writeFileSync(outside, 'x')
    chmodSync(outside, 0o600)
    mkdirSync(join(root, 'sub'), { recursive: true })
    writeFileSync(join(root, 'a.txt'), 'x')
    writeFileSync(join(root, 'sub', 'b.txt'), 'x')
    symlinkSync(outside, join(root, 'link'))
    symlinkSync(root, join(root, 'sub', 'loop')) // Zyklus

    await fs.chmod(root, 0o640, true)

    expect(statSync(join(root, 'a.txt')).mode & 0o777).toBe(0o640)
    expect(statSync(join(root, 'sub', 'b.txt')).mode & 0o777).toBe(0o640)
    expect(statSync(join(root, 'sub')).mode & 0o777).toBe(0o750)
    expect(statSync(outside).mode & 0o777).toBe(0o600) // Ziel des Symlinks unberührt
  })

  it.skipIf(!posix)('nicht rekursiv: setzt exakt den Modus', async () => {
    const f = join(dir, 'f')
    writeFileSync(f, 'x')
    await fs.chmod(f, 0o600, false)
    expect(statSync(f).mode & 0o777).toBe(0o600)
  })
})

describe('LocalFs.list', () => {
  it('löst ~ auf', async () => {
    expect((await fs.list('~')).path).toBe(homedir())
  })
  it('liefert Einträge mit Typ und Größe', async () => {
    mkdirSync(join(dir, 'd'))
    writeFileSync(join(dir, 'f.txt'), 'abc')
    const l = await fs.list(dir)
    const byName = Object.fromEntries(l.entries.map((e) => [e.name, e]))
    expect(byName['d'].isDir).toBe(true)
    expect(byName['f.txt']).toMatchObject({ isDir: false, size: 3 })
  })
})

describe('LocalFs.readText / writeText', () => {
  it('erkennt Konflikte über den erwarteten mtime', async () => {
    const f = join(dir, 't.txt')
    writeFileSync(f, 'eins')
    const t = await fs.readText(f)
    await fs.writeText(f, 'zwei', t.mtime) // unverändert: ok
    expect(readFileSync(f, 'utf8')).toBe('zwei')
    await expect(fs.writeText(f, 'drei', t.mtime - 10_000)).rejects.toThrow('CONFLICT')
  })
  it('schreibt atomar: keine .part-Reste, Rechte der Originaldatei bleiben erhalten', async () => {
    const f = join(dir, 'mode.txt')
    writeFileSync(f, 'alt')
    if (posix) chmodSync(f, 0o640)
    await fs.writeText(f, 'neu')
    expect(readFileSync(f, 'utf8')).toBe('neu')
    if (posix) expect(statSync(f).mode & 0o777).toBe(0o640)
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
  })
  it('legt fehlende Dateien an und lässt bei einem Fehler das Original unberührt', async () => {
    const f = join(dir, 'neu.txt')
    await fs.writeText(f, 'inhalt')
    expect(readFileSync(f, 'utf8')).toBe('inhalt')
    await expect(fs.writeText(join(dir, 'fehlt', 'x.txt'), 'y')).rejects.toThrow()
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
  })
  it.skipIf(!posix)('behält einen Symlink bei und schreibt in das eigentliche Ziel', async () => {
    const real = join(dir, 'real.txt')
    const link = join(dir, 'link.txt')
    writeFileSync(real, 'alt')
    symlinkSync(real, link)
    await fs.writeText(link, 'neu')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('neu')
  })
  it.skipIf(!posix || process.getuid?.() === 0)(
    'schreibt direkt, wenn im Ordner keine Datei angelegt werden darf (Datei beschreibbar)',
    async () => {
      const sub = join(dir, 'ro')
      mkdirSync(sub)
      const f = join(sub, 'index.html')
      writeFileSync(f, 'alt')
      chmodSync(sub, 0o555)
      try {
        await fs.writeText(f, 'neu')
        expect(readFileSync(f, 'utf8')).toBe('neu')
      } finally {
        chmodSync(sub, 0o755)
      }
      expect(readdirSync(sub)).toEqual(['index.html'])
    }
  )
  // Regression: der Temp-Name hing den Zielnamen an – Dateien mit Namen nahe am Limit (255 Byte) ließen sich nicht mehr schreiben.
  it('schreibt auch Dateien mit sehr langen Namen', async () => {
    const f = join(dir, `${'x'.repeat(250)}.txt`)
    writeFileSync(f, 'alt')
    await fs.writeText(f, 'neu')
    expect(readFileSync(f, 'utf8')).toBe('neu')
  })
  it.skipIf(!posix)('legt die temporäre Datei gleich mit den Rechten des Originals an', async () => {
    const tmp = join(dir, '.sshore-test.part')
    await fs.atomic.create(tmp, 0o600)
    expect(statSync(tmp).mode & 0o777).toBe(0o600)
  })
  it('lehnt Nicht-UTF-8-Dateien ab', async () => {
    const f = join(dir, 'latin1.txt')
    writeFileSync(f, Buffer.from('Gr\xfc\xdfe', 'latin1'))
    await expect(fs.readText(f)).rejects.toThrow('NOT_UTF8')
  })
})

describe('isSameFile', () => {
  it('erkennt dieselbe Datei und unterscheidet verschiedene', async () => {
    const a = join(dir, 'a.txt')
    const b = join(dir, 'b.txt')
    writeFileSync(a, '1')
    writeFileSync(b, '1')
    expect(await isSameFile(a, a)).toBe(true)
    expect(await isSameFile(a, b)).toBe(false)
    expect(await isSameFile(a, join(dir, 'gibt-es-nicht'))).toBe(false)
  })
  it.skipIf(!posix)('hält einen Hardlink für dieselbe Datei', async () => {
    const a = join(dir, 'a.txt')
    writeFileSync(a, '1')
    linkSync(a, join(dir, 'a2.txt'))
    expect(await isSameFile(a, join(dir, 'a2.txt'))).toBe(true)
  })
})
