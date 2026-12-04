import { describe, expect, it } from 'vitest'
import { hostKey, normalizeSite } from '../../src/shared/profile'
import { sanitizeSettings } from '../../src/shared/settings'
import { DEFAULT_SETTINGS } from '../../src/shared/types'

describe('sanitizeSettings', () => {
  it('liefert Defaults für ungültige Eingaben', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings('x')).toEqual(DEFAULT_SETTINGS)
  })
  it('begrenzt Zahlen und verwirft ungültige Werte', () => {
    const s = sanitizeSettings({ concurrency: 99, editorFontSize: 3, theme: 'neon', accent: 'rot', showHidden: 'ja', unknown: 1 })
    expect(s.concurrency).toBe(8)
    expect(s.editorFontSize).toBe(10)
    expect(s.theme).toBe(DEFAULT_SETTINGS.theme)
    expect(s.accent).toBe(DEFAULT_SETTINGS.accent)
    expect(s.showHidden).toBe(DEFAULT_SETTINGS.showHidden)
    expect(s).not.toHaveProperty('unknown')
  })
  it('behält gültige Werte', () => {
    expect(sanitizeSettings({ theme: 'dark', accent: '#112233', concurrency: 5, confirmDelete: false })).toMatchObject({
      theme: 'dark',
      accent: '#112233',
      concurrency: 5,
      confirmDelete: false
    })
  })
  it('fällt auf die übergebene Basis zurück', () => {
    expect(sanitizeSettings({ concurrency: 'x' }, { ...DEFAULT_SETTINGS, concurrency: 6 }).concurrency).toBe(6)
  })
})

describe('normalizeSite', () => {
  const ok = { name: '', host: ' example.com ', port: 22, username: 'u', authType: 'password' as const }
  it('bereinigt Eingaben und vergibt einen Namen', () => {
    expect(normalizeSite(ok)).toMatchObject({ host: 'example.com', username: 'u', port: 22, name: 'u@example.com' })
  })
  it('verwirft unbekannte Felder', () => {
    expect(normalizeSite({ ...ok, secret: 'geheim', evil: 1 })).not.toHaveProperty('secret')
    expect(normalizeSite({ ...ok, evil: 1 })).not.toHaveProperty('evil')
  })
  it('lehnt ungültige Angaben ab', () => {
    expect(() => normalizeSite({ ...ok, host: ' ' })).toThrow('Host')
    expect(() => normalizeSite({ ...ok, username: '' })).toThrow('Benutzername')
    expect(() => normalizeSite({ ...ok, port: 0 })).toThrow('Port')
    expect(() => normalizeSite({ ...ok, port: 70000 })).toThrow('Port')
    expect(() => normalizeSite({ ...ok, port: 2.5 })).toThrow('Port')
    expect(() => normalizeSite({ ...ok, authType: 'telepathie' })).toThrow('Authentifizierung')
    expect(() => normalizeSite({ ...ok, authType: 'key' })).toThrow('Schlüssel')
  })
  it('akzeptiert nur gültige Farben', () => {
    expect(normalizeSite({ ...ok, color: '#aabbcc' }).color).toBe('#aabbcc')
    expect(normalizeSite({ ...ok, color: 'url(javascript:1)' }).color).toBeUndefined()
  })
})

describe('hostKey', () => {
  it('ignoriert Groß-/Kleinschreibung und Leerraum', () => {
    expect(hostKey(' Example.COM ', 22)).toBe('example.com:22')
  })
})
