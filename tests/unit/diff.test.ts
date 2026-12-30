import { describe, expect, it } from 'vitest'
import { diffTrees, isSafeRel, TOLERANCE_MS, type TreeNode } from '../../src/main/diff'

const file = (size: number, mtime = 1_000_000): TreeNode => ({ isDir: false, size, mtime })
const dir = (): TreeNode => ({ isDir: true, size: 0, mtime: 0 })
const tree = (o: Record<string, TreeNode>): Map<string, TreeNode> => new Map(Object.entries(o))
const summary = (a: ReturnType<typeof diffTrees>): string[] => a.map((x) => `${x.type}:${x.rel}`).sort()

describe('diffTrees', () => {
  it('identical trees yield no actions', () => {
    const t = { 'a.txt': file(1), d: dir(), 'd/b.txt': file(2) }
    expect(diffTrees(tree(t), tree(t), { direction: 'toRemote', deleteExtraneous: true })).toEqual([])
  })

  it('toRemote: uploads new and changed files, creates folders', () => {
    const local = tree({ 'new.txt': file(1), 'changed.txt': file(5), sub: dir(), 'sub/x.txt': file(1) })
    const remote = tree({ 'changed.txt': file(4) })
    const a = diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: false })
    expect(summary(a)).toEqual(['mkdirRemote:sub', 'upload:changed.txt', 'upload:new.txt', 'upload:sub/x.txt'])
  })

  it('toRemote: deletes only with deleteExtraneous, contents of deleted folders are not listed individually', () => {
    const local = tree({})
    const remote = tree({ old: dir(), 'old/a.txt': file(1), 'old/b.txt': file(1), 'x.txt': file(1) })
    expect(diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: false })).toEqual([])
    expect(summary(diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: true }))).toEqual([
      'deleteRemote:old',
      'deleteRemote:x.txt'
    ])
  })

  it('toLocal: mirrors the direction', () => {
    const local = tree({ 'only-local.txt': file(1) })
    const remote = tree({ 'only-remote.txt': file(1), r: dir() })
    expect(summary(diffTrees(local, remote, { direction: 'toLocal', deleteExtraneous: true }))).toEqual([
      'deleteLocal:only-local.txt',
      'download:only-remote.txt',
      'mkdirLocal:r'
    ])
  })

  it('respects the time tolerance', () => {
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

  it('both: the newer one wins, nothing is ever deleted', () => {
    const local = tree({ lnew: file(1, 9_000_000), rnew: file(1, 1_000_000), onlylocal: file(1) })
    const remote = tree({ lnew: file(1, 1_000_000), rnew: file(1, 9_000_000), onlyremote: file(1) })
    expect(summary(diffTrees(local, remote, { direction: 'both', deleteExtraneous: true }))).toEqual([
      'download:onlyremote',
      'download:rnew',
      'upload:lnew',
      'upload:onlylocal'
    ])
  })

  it('both: same time but different size is reported as a conflict instead of being hidden', () => {
    const local = tree({ a: file(10, 5_000_000), b: file(10, 5_000_000) })
    const remote = tree({ a: file(12, 5_001_000), b: file(10, 5_000_500) })
    const a = diffTrees(local, remote, { direction: 'both', deleteExtraneous: false })
    expect(summary(a)).toEqual(['conflict:a'])
    expect(a[0].reason).toMatch(/size/)
  })

  it('reports type conflicts (file vs. folder) and skips their content', () => {
    const local = tree({ x: file(1), d: dir(), 'd/a.txt': file(1) })
    const remote = tree({ x: dir(), 'x/inner.txt': file(1), d: file(2) })
    const a = diffTrees(local, remote, { direction: 'toRemote', deleteExtraneous: true })
    expect(summary(a)).toEqual(['conflict:d', 'conflict:x'])
    expect(a.find((x) => x.rel === 'x')?.reason).toMatch(/file.*folder/)
  })
})

describe('isSafeRel', () => {
  it('accepts relative paths inside the base folder', () => {
    expect(isSafeRel('a.txt')).toBe(true)
    expect(isSafeRel('a/b/c.txt')).toBe(true)
  })
  it('rejects attempts to escape', () => {
    for (const r of ['', '/etc/passwd', '../x', 'a/../../x', 'a//b', './a', 'a\\b', 'a/.']) expect(isSafeRel(r)).toBe(false)
  })
})
