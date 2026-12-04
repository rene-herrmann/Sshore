import { chooseDialog, useStore } from '../store'
import { errMsg, nameKey } from '../utils'

export interface Transferable {
  name: string
  path: string
}

/**
 * Startet einen Upload (fromSide = 'local') oder Download (fromSide = 'remote').
 * Prüft vorher auf Namenskonflikte im Zielordner.
 */
export async function startTransfer(
  sessionId: string,
  fromSide: 'local' | 'remote',
  entries: Transferable[],
  destDir: string
): Promise<void> {
  if (!entries.length) return
  const { toast } = useStore.getState()
  const destTarget = fromSide === 'local' ? sessionId : 'local'
  let list = entries
  try {
    // macOS und Windows unterscheiden lokal nicht zwischen Groß- und Kleinschreibung
    const key = nameKey(destTarget === 'local' && window.api.platform !== 'linux')
    const existing = new Set((await window.api.fs.list(destTarget, destDir)).entries.map((e) => key(e.name)))
    const conflicts = entries.filter((e) => existing.has(key(e.name)))
    if (conflicts.length) {
      const names =
        conflicts
          .slice(0, 4)
          .map((c) => `„${c.name}“`)
          .join(', ') + (conflicts.length > 4 ? ` und ${conflicts.length - 4} weitere` : '')
      const choice = await chooseDialog({
        title: 'Einträge existieren bereits',
        message: `${names} ${conflicts.length === 1 ? 'existiert' : 'existieren'} im Zielordner. Ordner werden zusammengeführt, Dateien ersetzt.`,
        choices: [
          { label: 'Abbrechen', value: 'cancel', variant: 'ghost' },
          { label: 'Überspringen', value: 'skip' },
          { label: 'Überschreiben', value: 'overwrite', variant: 'primary' }
        ]
      })
      if (!choice || choice === 'cancel') return
      if (choice === 'skip') list = entries.filter((e) => !existing.has(key(e.name)))
    }
  } catch {
    /* Zielordner nicht lesbar – Fehler zeigt sich beim Übertragen */
  }
  if (!list.length) return
  try {
    await window.api.transfer.enqueue(
      sessionId,
      fromSide === 'local' ? 'upload' : 'download',
      list.map((e) => e.path),
      destDir
    )
    toast('info', `${list.length} ${list.length === 1 ? 'Eintrag' : 'Einträge'} werden zur Übertragung vorbereitet`)
  } catch (e) {
    toast('error', errMsg(e))
  }
}
