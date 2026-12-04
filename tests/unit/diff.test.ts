import { describe, expect, it } from 'vitest'
import { diffTrees, isSafeRel, TOLERANCE_MS, type TreeNode } from '../../src/main/diff'

const file = (size: number, mtime = 1_000_000): TreeNode => ({ isDir: false, size, mtime })
const dir = (): TreeNode => ({ isDir: true, size: 0, mtime: 0 })
const tree = (o: Record<string, TreeNode>): Map<string, TreeNode> => new Map(Object.entries(o))
const summary = (a: ReturnType<typeof diffTrees>): string[] => a.map((x) => `${x.type}:${x.rel}`).sort()

describe('diffTrees', () => {
  it('identische Bäume ergeben keine Aktionen', () => {
    const t = { 'a.txt': file(1), d: dir(), 'd/b.txt': file(2) }
    expect(diffTrees(tree(t), tree(t), { direction: 'toRemote', deleteExtraneous: true })).toEqual([])
  })

  it('toRemote: lädt neue und geänderte Dateien hoch, legt Ordner an', () => {
    const local = tree({ 'neu.txt': file(1), 'geaendert.txt': file(5), sub: dir(), 'sub/x.txt': file(1) })
    const remote = tree({ 'geaendert.txt': file(4) })
    const a = diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: false })
    expect(summary(a)).toEqual(['mkdirRemote:sub', 'upload:geaendert.txt', 'upload:neu.txt', 'upload:sub/x.txt'])
  })

  it('toRemote: Löschen nur mit deleteExtraneous, Inhalte gelöschter Ordner werden nicht einzeln aufgeführt', () => {
    const local = tree({})
    const remote = tree({ alt: dir(), 'alt/a.txt': file(1), 'alt/b.txt': file(1), 'x.txt': file(1) })
    expect(diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: false })).toEqual([])
    expect(summary(diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: true }))).toEqual([
      'deleteRemote:alt',
      'deleteRemote:x.txt'
    ])
  })

  it('toLocal: spiegelt die Richtung', () => {
    const local = tree({ 'nur-lokal.txt': file(1) })
    const remote = tree({ 'nur-remote.txt': file(1), r: dir() })
    expect(summary(diffTrees(local, remote, { direction: 'toLocal', deleteExtraneous: true }))).toEqual([
      'deleteLocal:nur-lokal.txt',
      'download:nur-remote.txt',
      'mkdirLocal:r'
    ])
  })

  it('beachtet die Zeit-Toleranz', () => {
    const base = 5_000_000
    const same = diffTrees(tree({ f: file(1, base + TOLERANCE_MS) }), tree({ f: file(1, base) }), {
      direction: 'toRemote',
      deleteExtraneous: false
    })
    expect(same).toEqual([])
    const newer = diffTrees(tree({ f: file(1, base + TOLERANCE_MS + 1) }), tree({ f: file(1, base) }), {
      direction: 'toRemote',
      deleteExtraneous: false
    })
    expect(summary(newer)).toEqual(['upload:f'])
  })

  it('both: das Neuere gewinnt, es wird nie gelöscht', () => {
    const local = tree({ lnew: file(1, 9_000_000), rnew: file(1, 1_000_000), nurlokal: file(1) })
    const remote = tree({ lnew: file(1, 1_000_000), rnew: file(1, 9_000_000), nurremote: file(1) })
    expect(summary(diffTrees(local, remote, { direction: 'both', deleteExtraneous: true }))).toEqual([
      'download:nurremote',
      'download:rnew',
      'upload:lnew',
      'upload:nurlokal'
    ])
  })

  it('both: gleiche Zeit, aber andere Größe wird als Konflikt gemeldet statt verschwiegen', () => {
    const local = tree({ a: file(10, 5_000_000), b: file(10, 5_000_000) })
    const remote = tree({ a: file(12, 5_001_000), b: file(10, 5_000_500) })
    const a = diffTrees(local, remote, { direction: 'both', deleteExtraneous: false })
    expect(summary(a)).toEqual(['conflict:a'])
    expect(a[0].reason).toMatch(/Größe/)
  })

  it('meldet Typkonflikte (Datei vs. Ordner) und übergeht deren Inhalt', () => {
    const local = tree({ x: file(1), d: dir(), 'd/a.txt': file(1) })
    const remote = tree({ x: dir(), 'x/inner.txt': file(1), d: file(2) })
    const a = diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: true })
    expect(summary(a)).toEqual(['conflict:d', 'conflict:x'])
    expect(a.find((x) => x.rel === 'x')?.reason).toMatch(/Datei.*Ordner/)
  })
})

describe('isSafeRel', () => {
  it('akzeptiert relative Pfade innerhalb des Basisordners', () => {
    expect(isSafeRel('a.txt')).toBe(true)
    expect(isSafeRel('a/b/c.txt')).toBe(true)
  })
  it('lehnt Ausbruchsversuche ab', () => {
    for (const r of ['', '/etc/passwd', '../x', 'a/../../x', 'a//b', './a', 'a\\b', 'a/.']) expect(isSafeRel(r)).toBe(false)
  })
})
