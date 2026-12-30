/**
 * Detects whether a keyboard-interactive prompt asks for the account password ("Password:", "user@host's password:").
 * One-time codes and second factors ("Passcode:", "One-time password (OATH):", "Verification code:") are not password prompts:
 * Filling in the stored password there would be an attempt that is sure to fail (and can trigger lockouts).
 */
export function isPasswordPrompt(prompt: string, echo?: boolean): boolean {
  if (echo) return false // visible input: not a password
  if (!/\bpassword\b/i.test(prompt)) return false
  return !/one[- ]?time|\botp\b|\bcode\b|passcode|token|verification|2fa|duo|\bpin\b/i.test(prompt)
}
