import { describe, expect, it } from 'vitest'
import { isPasswordPrompt } from '../../src/main/auth-prompts'

describe('isPasswordPrompt', () => {
  it('recognizes common password prompts', () => {
    for (const p of ['Password:', "rene@host's password: ", 'Password for rene: ', 'Enter your PASSWORD'])
      expect(isPasswordPrompt(p, false)).toBe(true)
  })

  it('skips one-time codes and second factors', () => {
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

  it('skips prompts with visible input', () => {
    expect(isPasswordPrompt('Password:', true)).toBe(false)
  })
})
