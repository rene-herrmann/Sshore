import { dialog } from 'electron'
import { isRiskyToOpen } from './paths'
import { msg } from '@shared/i18n'

/**
 * Asks before opening a file with the default app if that can execute code (.exe, .sh, .app …).
 * `true` = may be opened.
 */
export async function confirmRiskyOpen(name: string): Promise<boolean> {
  if (!isRiskyToOpen(name)) return true
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    buttons: [msg().cancel, msg().openAnyway],
    defaultId: 0,
    cancelId: 0,
    message: msg().executableTitle(name),
    detail: msg().executableDetail
  })
  return response === 1
}
