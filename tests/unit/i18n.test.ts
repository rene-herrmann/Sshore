import { afterEach, describe, expect, it } from 'vitest'
import { msg, resolveLanguage, setLanguage } from '../../src/shared/i18n'
import { sanitizeSettings } from '../../src/shared/settings'

afterEach(() => setLanguage('en'))

describe('resolveLanguage', () => {
  it('follows the system locale and falls back to English', () => {
    expect(resolveLanguage('system', 'de-AT')).toBe('de')
    expect(resolveLanguage('system', 'fr-FR')).toBe('en')
    expect(resolveLanguage('system', '')).toBe('en')
  })
  it('lets an explicit preference win over the locale', () => {
    expect(resolveLanguage('en', 'de-DE')).toBe('en')
    expect(resolveLanguage('de', 'en-US')).toBe('de')
  })
})

describe('msg', () => {
  it('returns the messages of the active language', () => {
    expect(msg().cancel).toBe('Cancel')
    setLanguage('de')
    expect(msg().cancel).toBe('Abbrechen')
  })
})

describe('language setting', () => {
  it('keeps known values and drops unknown ones', () => {
    expect(sanitizeSettings({ language: 'de' }).language).toBe('de')
    expect(sanitizeSettings({ language: 'xx' }).language).toBe('system')
  })
})
