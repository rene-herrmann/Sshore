import { describe, expect, it } from 'vitest'
import { hostKey, normalizeSite } from '../../src/shared/profile'
import { sanitizeSettings } from '../../src/shared/settings'
import { DEFAULT_SETTINGS } from '../../src/shared/types'

describe('sanitizeSettings', () => {
  it('returns defaults for invalid input', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings('x')).toEqual(DEFAULT_SETTINGS)
  })
  it('clamps numbers and drops invalid values', () => {
    const s = sanitizeSettings({ concurrency: 99, editorFontSize: 3, theme: 'neon', accent: 'red', showHidden: 'yes', unknown: 1 })
    expect(s.concurrency).toBe(8)
    expect(s.editorFontSize).toBe(10)
    expect(s.theme).toBe(DEFAULT_SETTINGS.theme)
    expect(s.accent).toBe(DEFAULT_SETTINGS.accent)
    expect(s.showHidden).toBe(DEFAULT_SETTINGS.showHidden)
    expect(s).not.toHaveProperty('unknown')
  })
  it('keeps valid values', () => {
    expect(sanitizeSettings({ theme: 'dark', accent: '#112233', concurrency: 5, confirmDelete: false })).toMatchObject({
      theme: 'dark',
      accent: '#112233',
      concurrency: 5,
      confirmDelete: false
    })
  })
  it('falls back to the given base', () => {
    expect(sanitizeSettings({ concurrency: 'x' }, { ...DEFAULT_SETTINGS, concurrency: 6 }).concurrency).toBe(6)
  })
})

describe('normalizeSite', () => {
  const ok = { name: '', host: ' example.com ', port: 22, username: 'u', authType: 'password' as const }
  it('cleans input and assigns a name', () => {
    expect(normalizeSite(ok)).toMatchObject({ host: 'example.com', username: 'u', port: 22, name: 'u@example.com' })
  })
  it('drops unknown fields', () => {
    expect(normalizeSite({ ...ok, secret: 'secret', evil: 1 })).not.toHaveProperty('secret')
    expect(normalizeSite({ ...ok, evil: 1 })).not.toHaveProperty('evil')
  })
  it('rejects invalid values', () => {
    expect(() => normalizeSite({ ...ok, host: ' ' })).toThrow('Host')
    expect(() => normalizeSite({ ...ok, username: '' })).toThrow('Username')
    expect(() => normalizeSite({ ...ok, port: 0 })).toThrow('port')
    expect(() => normalizeSite({ ...ok, port: 70000 })).toThrow('port')
    expect(() => normalizeSite({ ...ok, port: 2.5 })).toThrow('port')
    expect(() => normalizeSite({ ...ok, authType: 'telepathy' })).toThrow('authentication')
    expect(() => normalizeSite({ ...ok, authType: 'key' })).toThrow('key')
  })
  it('accepts only valid colors', () => {
    expect(normalizeSite({ ...ok, color: '#aabbcc' }).color).toBe('#aabbcc')
    expect(normalizeSite({ ...ok, color: 'url(javascript:1)' }).color).toBeUndefined()
  })
})

describe('hostKey', () => {
  it('ignores letter case and whitespace', () => {
    expect(hostKey(' Example.COM ', 22)).toBe('example.com:22')
  })
})
