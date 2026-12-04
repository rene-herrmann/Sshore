/**
 * Erkennt, ob eine Keyboard-Interactive-Abfrage nach dem Kontopasswort fragt ("Password:", "user@host's password:").
 * Einmalcodes und Zweitfaktoren ("Passcode:", "One-time password (OATH):", "Verification code:") sind keine Passwortabfragen:
 * Das gespeicherte Passwort dort einzusetzen wäre ein sicher fehlschlagender Versuch (und kann Sperren auslösen).
 */
export function isPasswordPrompt(prompt: string, echo?: boolean): boolean {
  if (echo) return false // sichtbare Eingabe: kein Passwort
  if (!/\bpassword\b/i.test(prompt)) return false
  return !/one[- ]?time|\botp\b|\bcode\b|passcode|token|verification|2fa|duo|\bpin\b/i.test(prompt)
}
