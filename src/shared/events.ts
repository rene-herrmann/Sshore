import type { HostKeyPrompt, PasswordPrompt, TransferItem } from './types'

export interface EditUploadResult {
  id: string
  name: string
  ok: boolean
  conflict?: boolean
  error?: string
}

/** Ereignisse vom Main-Prozess an den Renderer: Kanalname → Argumente. */
export interface SshoreEvents {
  'session:closed': [{ id: string; reason: string }]
  'transfer:update': [TransferItem[]]
  'transfer:reset': [TransferItem[]]
  'transfer:idle': [string[]]
  toast: [{ kind: 'info' | 'success' | 'error' | 'warning'; text: string }]
  'edit:changed': []
  'edit:uploaded': [EditUploadResult]
  'prompt:hostkey': [HostKeyPrompt]
  'prompt:password': [PasswordPrompt]
  /** Eine offene Abfrage (Host-Key/Passwort) ist hinfällig, z. B. weil die Verbindung inzwischen gescheitert ist. */
  'prompt:cancel': [string]
  'term:data': [string, Uint8Array]
  'term:closed': [string]
}

/** Erlaubte Kanäle (der Preload leitet nur diese an den Renderer weiter). */
export const EVENT_CHANNELS: ReadonlyArray<keyof SshoreEvents> = [
  'session:closed',
  'transfer:update',
  'transfer:reset',
  'transfer:idle',
  'toast',
  'edit:changed',
  'edit:uploaded',
  'prompt:hostkey',
  'prompt:password',
  'prompt:cancel',
  'term:data',
  'term:closed'
]
