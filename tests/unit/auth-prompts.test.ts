import { describe, expect, it } from 'vitest'
import { isPasswordPrompt } from '../../src/main/auth-prompts'

describe('isPasswordPrompt', () => {
  it('erkennt übliche Passwortabfragen', () => {
    for (const p of ['Password:', "rene@host's password: ", 'Password for rene: ', 'Enter your PASSWORD'])
      expect(isPasswordPrompt(p, false)).toBe(true)
  })

  it('lässt Einmalcodes und Zweitfaktoren aus', () => {
    for (const p of [
      'Passcode:',
      'Passcode or option (1-3): ',
      'One-time password (OATH) for rene: ',
      'Verification code: ',
      'Token:',
      'Duo password'
    ])
      expect(isPasswordPrompt(p, false)).toBe(false)
  })

  it('lässt Abfragen mit sichtbarer Eingabe aus', () => {
    expect(isPasswordPrompt('Password:', true)).toBe(false)
  })
})
