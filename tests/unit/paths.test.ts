import { describe, expect, it } from 'vitest'
import { expandTilde, isRiskyToOpen, isSafeName, isSafeRemoteName } from '../../src/main/paths'

describe('isSafeName', () => {
  it('akzeptiert gewöhnliche Namen', () => {
    for (const n of ['a.txt', '.bashrc', 'Ordner mit Leerzeichen', 'ümlaut', '...']) expect(isSafeName(n, 'linux')).toBe(true)
  })

  it('lehnt Traversal und Pfadtrenner ab (Namen eines bösartigen Servers)', () => {
    for (const n of ['', '.', '..', '../x', '../../etc/passwd', 'a/b', '/abs', 'x\0y']) expect(isSafeName(n, 'linux')).toBe(false)
  })

  it('behandelt Backslash und Doppelpunkt nur unter Windows als unsicher', () => {
    expect(isSafeName('a\\b', 'linux')).toBe(true)
    expect(isSafeName('a\\b', 'win32')).toBe(false)
    expect(isSafeName('C:evil', 'win32')).toBe(false)
  })
})

describe('isRiskyToOpen', () => {
  it('erkennt ausführbare Dateitypen unabhängig von der Schreibweise', () => {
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
  it('lässt Dokumente zu', () => {
    for (const n of ['notes.txt', 'photo.png', 'Makefile', 'archive.tar.gz']) expect(isRiskyToOpen(n)).toBe(false)
  })
})

describe('expandTilde', () => {
  it('ersetzt nur ein führendes ~', () => {
    expect(expandTilde('~', '/home/u')).toBe('/home/u')
    expect(expandTilde('~/www', '/home/u')).toBe('/home/u/www')
    expect(expandTilde('/srv/~x', '/home/u')).toBe('/srv/~x')
    expect(expandTilde('~user', '/home/u')).toBe('~user')
  })
  it('vermeidet doppelte Trenner', () => {
    expect(expandTilde('~/x', '/', '/')).toBe('/x')
    expect(expandTilde('~\\x', 'C:\\Users\\u', '\\')).toBe('C:\\Users\\u\\x')
  })
})

describe('isSafeRemoteName', () => {
  it('lässt Namen zu, die auf dem Server gültig sind, auch wenn sie unter Windows nicht schreibbar wären', () => {
    expect(isSafeRemoteName('app-12:00.log')).toBe(true)
    expect(isSafeRemoteName('a\\b')).toBe(true)
    expect(isSafeName('app-12:00.log', 'win32')).toBe(false)
  })
  it('lehnt Pfadbestandteile ab', () => {
    for (const n of ['', '.', '..', 'a/b', 'a\0b']) expect(isSafeRemoteName(n)).toBe(false)
  })
})

describe('Windows-Eigenheiten', () => {
  it('lehnt abschließende Punkte/Leerzeichen und Gerätenamen unter Windows ab', () => {
    for (const n of ['x.exe.', 'x.exe ', '...', 'CON', 'nul.txt', 'Com1', 'LPT9.log']) expect(isSafeName(n, 'win32')).toBe(false)
    for (const n of ['console.log', 'x.exe', 'com10', 'a.b']) expect(isSafeName(n, 'win32')).toBe(true)
    for (const n of ['x.exe.', 'CON', '...']) expect(isSafeName(n, 'linux')).toBe(true)
  })
  it('erkennt ausführbare Dateien auch mit abschließenden Punkten und Leerzeichen', () => {
    for (const n of ['rechnung.exe.', 'rechnung.exe ', 'a.sh. .']) expect(isRiskyToOpen(n)).toBe(true)
    expect(isRiskyToOpen('notizen.txt.')).toBe(false)
  })
})
