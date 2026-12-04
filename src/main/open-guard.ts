import { dialog } from 'electron'
import { isRiskyToOpen } from './paths'

/**
 * Fragt nach, bevor eine Datei mit der Standard-App geöffnet wird, die dabei Code ausführen kann (.exe, .sh, .app …).
 * `true` = darf geöffnet werden.
 */
export async function confirmRiskyOpen(name: string): Promise<boolean> {
  if (!isRiskyToOpen(name)) return true
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Abbrechen', 'Trotzdem öffnen'],
    defaultId: 0,
    cancelId: 0,
    message: `„${name}“ ist ein ausführbarer Dateityp.`,
    detail: 'Das Öffnen mit der Standard-App kann Code auf deinem Computer ausführen. Öffne nur Dateien aus Quellen, denen du vertraust.'
  })
  return response === 1
}
