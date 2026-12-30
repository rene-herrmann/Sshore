import { describe, expect, it } from 'vitest'
import { expandTilde, isRiskyToOpen, isSafeName, isSafeRemoteName } from '../../src/main/paths'

describe('isSafeName', () => {
  it('accepts ordinary names', () => {
    for (const n of ['a.txt', '.bashrc', 'folder with spaces', 'ümlaut', '...']) expect(isSafeName(n, 'linux')).toBe(true)
  })

  it('rejects traversal and path separators (names from a malicious server)', () => {
    for (const n of ['', '.', '..', '../x', '../../etc/passwd', 'a/b', '/abs', 'x\0y']) expect(isSafeName(n, 'linux')).toBe(false)
  })

  it('treats backslash and colon as unsafe on Windows only', () => {
    expect(isSafeName('a\\b', 'linux')).toBe(true)
    expect(isSafeName('a\\b', 'win32')).toBe(false)
    expect(isSafeName('C:evil', 'win32')).toBe(false)
  })
})

describe('isRiskyToOpen', () => {
  it('recognizes executable file types regardless of letter case', () => {
    for (const n of [
      'setup.EXE',
      'run.command',
      'x.app',
      'deploy.sh',
      'a.b.jar',
      'x.Desktop',
      'p.URL',
      'a.webloc',
      'b.inetloc',
      'i.reg',
      'u.hta',
      'v.vbe',
      'w.pif',
      'c.cpl',
      'x.ps1xml',
      'm.xlsm',
      'm.docm',
      'a.chm',
      'l.jnlp',
      's.msc',
      'x.wsh',
      'x.vb',
      'a.appref-ms',
      's.scpt',
      'a.applescript',
      'x.pyw',
      'x.msp',
      'x.library-ms'
    ])
      expect(isRiskyToOpen(n)).toBe(true)
  })
  it('allows documents', () => {
    for (const n of ['notes.txt', 'photo.png', 'Makefile', 'archive.tar.gz']) expect(isRiskyToOpen(n)).toBe(false)
  })
})

describe('expandTilde', () => {
  it('replaces only a leading ~', () => {
    expect(expandTilde('~', '/home/u')).toBe('/home/u')
    expect(expandTilde('~/www', '/home/u')).toBe('/home/u/www')
    expect(expandTilde('/srv/~x', '/home/u')).toBe('/srv/~x')
    expect(expandTilde('~user', '/home/u')).toBe('~user')
  })
  it('avoids duplicate separators', () => {
    expect(expandTilde('~/x', '/', '/')).toBe('/x')
    expect(expandTilde('~\\x', 'C:\\Users\\u', '\\')).toBe('C:\\Users\\u\\x')
  })
})

describe('isSafeRemoteName', () => {
  it('allows names that are valid on the server even if they could not be written on Windows', () => {
    expect(isSafeRemoteName('app-12:00.log')).toBe(true)
    expect(isSafeRemoteName('a\\b')).toBe(true)
    expect(isSafeName('app-12:00.log', 'win32')).toBe(false)
  })
  it('rejects path components', () => {
    for (const n of ['', '.', '..', 'a/b', 'a\0b']) expect(isSafeRemoteName(n)).toBe(false)
  })
})

describe('Windows peculiarities', () => {
  it('rejects trailing dots/spaces and device names on Windows', () => {
    for (const n of ['x.exe.', 'x.exe ', '...', 'CON', 'nul.txt', 'Com1', 'LPT9.log']) expect(isSafeName(n, 'win32')).toBe(false)
    for (const n of ['console.log', 'x.exe', 'com10', 'a.b']) expect(isSafeName(n, 'win32')).toBe(true)
    for (const n of ['x.exe.', 'CON', '...']) expect(isSafeName(n, 'linux')).toBe(true)
  })
  it('recognizes executable files even with trailing dots and spaces', () => {
    for (const n of ['invoice.exe.', 'invoice.exe ', 'a.sh. .']) expect(isRiskyToOpen(n)).toBe(true)
    expect(isRiskyToOpen('notes.txt.')).toBe(false)
  })
})
