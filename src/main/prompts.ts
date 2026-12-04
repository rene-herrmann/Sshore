import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { SshoreEvents } from '@shared/events'

/**
 * Fragt den Renderer (Dialog) und wartet auf die Antwort.
 * Wird für Host-Key-Bestätigung und Passwort-/Passphrase-Eingaben verwendet.
 */
const pending = new Map<string, (answer: unknown) => void>()

export function ask<T>(
  channel: 'prompt:hostkey' | 'prompt:password',
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T | undefined> {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win || signal?.aborted) return Promise.resolve(undefined)
  const requestId = randomUUID()
  return new Promise<T | undefined>((resolve) => {
    const done = (a: unknown): void => {
      signal?.removeEventListener('abort', onAbort)
      resolve(a as T | undefined)
    }
    // Wird die Anfrage hinfällig (Verbindung gescheitert), verschwindet auch der Dialog
    const onAbort = (): void => {
      if (!pending.delete(requestId)) return
      emit('prompt:cancel', requestId)
      done(undefined)
    }
    pending.set(requestId, done)
    signal?.addEventListener('abort', onAbort, { once: true })
    win.webContents.send(channel, { ...payload, requestId })
  })
}

export function answer(requestId: string, value: unknown): void {
  const cb = pending.get(requestId)
  if (cb) {
    pending.delete(requestId)
    cb(value)
  }
}

/** Beantwortet alle offenen Fragen mit "abgebrochen" (z. B. wenn das Fenster neu lädt oder geschlossen wird). */
export function cancelAllPrompts(): void {
  for (const [id, cb] of [...pending]) {
    pending.delete(id)
    cb(undefined)
  }
}

/** Sendet ein Ereignis an alle Fenster. */
export function emit<K extends keyof SshoreEvents>(channel: K, ...args: SshoreEvents[K]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}
