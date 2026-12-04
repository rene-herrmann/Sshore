import { dialog, type BrowserWindow } from 'electron'
import { transfers } from './transfer'

let dirtyEditors = 0
let confirmed = false

/** Weitere Gründe für eine Rückfrage, von anderen Modulen angemeldet (z. B. nicht hochgeladene externe Bearbeitungen). */
const checks: Array<() => string | undefined> = []
export function addQuitCheck(check: () => string | undefined): void {
  checks.push(check)
}

/** Vom Renderer gemeldet: Anzahl der Editor-Tabs mit ungespeicherten Änderungen. */
export function setDirtyCount(n: unknown): void {
  dirtyEditors = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
}

/** Die Oberfläche ist weg (Fenster geschlossen oder neu geladen): ihr gemeldeter Zähler gilt nicht mehr. */
export function resetDirtyCount(): void {
  dirtyEditors = 0
}

/**
 * `app`: die Anwendung wird beendet. `window`: nur das Fenster schließt (macOS: die App läuft weiter, ihre Verbindungen
 * enden aber mit dem Fenster). `reload`: die Oberfläche lädt neu, Verbindungen und Übertragungen enden ebenfalls.
 */
export type QuitScope = 'app' | 'window' | 'reload'

const TEXTS: Record<QuitScope, { message: string; confirm: string }> = {
  app: { message: 'Sshore wirklich beenden?', confirm: 'Trotzdem beenden' },
  window: { message: 'Fenster wirklich schließen?', confirm: 'Trotzdem schließen' },
  reload: { message: 'Oberfläche wirklich neu laden?', confirm: 'Trotzdem neu laden' }
}

/**
 * Fragt nach, wenn beim Schließen/Beenden Daten verloren gehen würden
 * (ungespeicherte Editor-Änderungen, beim Beenden auch laufende Übertragungen). `true` = darf beendet werden.
 */
export function confirmQuit(win?: BrowserWindow | null, scope: QuitScope = 'app'): boolean {
  if (confirmed) return true
  const reasons: string[] = []
  if (dirtyEditors > 0) reasons.push(`${dirtyEditors} Datei(en) im Editor haben ungespeicherte Änderungen.`)
  // Auch beim Schließen des Fensters: ohne Oberfläche gibt es keinen Zugriff mehr auf Verbindungen und Übertragungen, sie werden beendet
  if (transfers.hasPending()) reasons.push('Es laufen oder warten noch Übertragungen; unvollständige Dateien werden verworfen.')
  for (const check of checks) {
    const reason = check()
    if (reason) reasons.push(reason)
  }
  if (!reasons.length) return true
  if (scope === 'reload') reasons.push('Beim Neuladen werden alle Verbindungen getrennt.')
  const options = {
    type: 'warning' as const,
    buttons: ['Abbrechen', TEXTS[scope].confirm],
    defaultId: 0,
    cancelId: 0,
    message: TEXTS[scope].message,
    detail: reasons.join('\n')
  }
  const response = win && !win.isDestroyed() ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)
  if (response !== 1) return false
  // Nur eine bestätigte Beendigung der App gilt für die folgenden Schritte (Fenster schließen, before-quit);
  // ein bestätigtes Schließen des Fensters darf spätere Rückfragen nicht abschalten.
  if (scope === 'app') confirmed = true
  return true
}
