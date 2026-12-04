import { describe, expect, it } from 'vitest'
import { type AtomicFs, atomicWrite, isHelperName, isPermissionDenied, partPath, siblingPath } from '../../src/main/atomic'

/** In-Memory-Dateisystem mit Protokoll der Aufrufe. */
function fakeFs(opts: { mode?: number; target?: string; denyCreate?: Error; owner?: { uid: number; gid: number } } = {}) {
  const files = new Map<string, string>([['/d/f.txt', 'ALT']])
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
  it('erkennt genau die Namen, die siblingPath erzeugt', () => {
    expect(isHelperName(partPath('/d/f.txt', 'abcdef123456').split('/').pop() as string)).toBe(true)
    expect(isHelperName(siblingPath('/d/f.txt', 'abcdef123456', 'bak').split('/').pop() as string)).toBe(true)
    expect(isHelperName('.sshore-notiz.txt')).toBe(false)
    expect(isHelperName('f.part')).toBe(false)
  })
})

describe('siblingPath / partPath', () => {
  it('legt eine kurze, versteckte Datei im selben Ordner an', () => {
    expect(siblingPath('/a/b/datei.txt', 'abcdef123456', 'part')).toBe('/a/b/.sshore-abcdef12.part')
    expect(siblingPath('C:\\Users\\x\\datei.txt', 'abcdef123456', 'bak')).toBe('C:\\Users\\x\\.sshore-abcdef12.bak')
    expect(siblingPath('datei.txt', 'abcdef123456', 'part')).toBe('.sshore-abcdef12.part')
  })
  it('ist unabhängig von der Länge des Zielnamens', () => {
    const long = `/d/${'x'.repeat(250)}.txt`
    expect(partPath(long, 'id').length).toBeLessThan(40)
  })
})

describe('isPermissionDenied', () => {
  it('erkennt lokale und SFTP-Fehler', () => {
    expect(isPermissionDenied(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(true)
    expect(isPermissionDenied(Object.assign(new Error('x'), { code: 'EPERM' }))).toBe(true)
    expect(isPermissionDenied(new Error('Permission denied'))).toBe(true)
    expect(isPermissionDenied(new Error('No such file'))).toBe(false)
    expect(isPermissionDenied(undefined)).toBe(false)
  })
})

describe('atomicWrite', () => {
  it('schreibt in die temporäre Datei, übernimmt die Rechte und ersetzt dann das Ziel', async () => {
    const { files, calls, afs } = fakeFs({ mode: 0o755 })
    const tmp = partPath('/d/f.txt', 'abcdef123456')
    const how = await atomicWrite(
      afs,
      '/d/f.txt',
      'abcdef123456',
      async (dest) => void files.set(dest, 'NEU'),
      async (dest) => void calls.push(`finish ${dest}`)
    )
    expect(how).toBe('atomic')
    expect(files.get('/d/f.txt')).toBe('NEU')
    expect([...files.keys()]).toEqual(['/d/f.txt']) // keine .part-Reste
    expect(calls).toEqual([`create ${tmp} 755`, `chmod ${tmp} 755`, `finish ${tmp}`, `replace ${tmp} -> /d/f.txt`])
  })

  // Regression: die Temp-Datei entstand mit Standardrechten und war bis zum chmod breiter lesbar als das Original.
  it('legt die temporäre Datei gleich mit den (nicht weiteren) Rechten des Originals an', async () => {
    const { calls, afs } = fakeFs({ mode: 0o600 })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    expect(calls[0]).toMatch(/^create .* 600$/)
  })

  it('hält die Temp-Datei für den Besitzer beschreibbar, auch wenn das Original schreibgeschützt ist', async () => {
    const { calls, afs } = fakeFs({ mode: 0o444 })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    expect(calls[0]).toMatch(/^create .* 644$/) // 444 | 600
    expect(calls.some((c) => c.startsWith('chmod') && c.endsWith(' 444'))).toBe(true) // endgültig wieder 444
  })

  it('übernimmt Besitzer und Gruppe vor den Rechten', async () => {
    const { calls, afs } = fakeFs({ mode: 0o664, owner: { uid: 33, gid: 1001 } })
    await atomicWrite(afs, '/d/f.txt', 'id', async () => undefined)
    const chown = calls.findIndex((c) => c.startsWith('chown'))
    const chmod = calls.findIndex((c) => c.startsWith('chmod'))
    expect(calls[chown]).toMatch(/ 33:1001$/)
    expect(chown).toBeGreaterThan(-1)
    expect(chown).toBeLessThan(chmod)
  })

  it('setzt keine Rechte, wenn es die Datei noch nicht gibt', async () => {
    const { files, calls, afs } = fakeFs()
    await atomicWrite(afs, '/d/f.txt', 'id', async (dest) => void files.set(dest, 'NEU'))
    expect(calls.some((c) => c.startsWith('chmod'))).toBe(false)
  })

  it('arbeitet auf dem aufgelösten Ziel (Symlink)', async () => {
    const { files, afs } = fakeFs({ target: '/real/f.txt' })
    files.set('/real/f.txt', 'ALT')
    await atomicWrite(afs, '/d/link.txt', 'id', async (dest) => void files.set(dest, 'NEU'))
    expect(files.get('/real/f.txt')).toBe('NEU')
    expect(files.get('/d/link.txt')).toBeUndefined()
  })

  it('räumt auf und lässt das Original unberührt, wenn das Schreiben scheitert', async () => {
    const { files, calls, afs } = fakeFs()
    await expect(
      atomicWrite(afs, '/d/f.txt', 'id', async (dest) => {
        files.set(dest, 'TEIL')
        throw new Error('Verbindung unterbrochen')
      })
    ).rejects.toThrow('unterbrochen')
    expect(files.get('/d/f.txt')).toBe('ALT')
    expect([...files.keys()]).toEqual(['/d/f.txt'])
    expect(calls.some((c) => c.startsWith('remove') && c.endsWith('.part'))).toBe(true)
  })

  it('schreibt direkt, wenn im Ordner keine Datei angelegt werden darf', async () => {
    const { files, calls, afs } = fakeFs({ denyCreate: new Error('Permission denied') })
    const how = await atomicWrite(
      afs,
      '/d/f.txt',
      'id',
      async (dest) => void files.set(dest, 'NEU'),
      async (dest) => void calls.push(`finish ${dest}`)
    )
    expect(how).toBe('direct')
    expect(files.get('/d/f.txt')).toBe('NEU')
    expect(calls).toContain('finish /d/f.txt')
    expect(calls.some((c) => c.startsWith('replace'))).toBe(false)
  })

  it('reicht andere Fehler beim Anlegen weiter, statt direkt zu schreiben', async () => {
    const { files, afs } = fakeFs({ denyCreate: Object.assign(new Error('Kein Speicherplatz'), { code: 'ENOSPC' }) })
    await expect(atomicWrite(afs, '/d/f.txt', 'id', async (dest) => void files.set(dest, 'NEU'))).rejects.toThrow('Speicherplatz')
    expect(files.get('/d/f.txt')).toBe('ALT')
  })
})
