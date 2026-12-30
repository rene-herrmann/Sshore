import { chooseDialog, useStore } from '../store'
import { errMsg, nameKey } from '../utils'
import { msg } from '@shared/i18n'

export interface Transferable {
  name: string
  path: string
}

/**
 * Starts an upload (fromSide = 'local') or download (fromSide = 'remote').
 * Checks for name conflicts in the target folder first.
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
    // macOS and Windows are not case-sensitive locally
    const key = nameKey(destTarget === 'local' && window.api.platform !== 'linux')
    const existing = new Set((await window.api.fs.list(destTarget, destDir)).entries.map((e) => key(e.name)))
    const conflicts = entries.filter((e) => existing.has(key(e.name)))
    if (conflicts.length) {
      const names =
        conflicts
          .slice(0, 4)
          .map((c) => `“${c.name}”`)
          .join(', ') + (conflicts.length > 4 ? msg().andMore(conflicts.length - 4) : '')
      const choice = await chooseDialog({
        title: msg().alreadyExistTitle,
        message: msg().alreadyExist(names, conflicts.length),
        choices: [
          { label: msg().cancel, value: 'cancel', variant: 'ghost' },
          { label: msg().skip, value: 'skip' },
          { label: msg().overwrite, value: 'overwrite', variant: 'primary' }
        ]
      })
      if (!choice || choice === 'cancel') return
      if (choice === 'skip') list = entries.filter((e) => !existing.has(key(e.name)))
    }
  } catch {
    /* target folder not readable – the error shows up during the transfer */
  }
  if (!list.length) return
  try {
    await window.api.transfer.enqueue(
      sessionId,
      fromSide === 'local' ? 'upload' : 'download',
      list.map((e) => e.path),
      destDir
    )
    toast('info', msg().preparingTransfer(list.length))
  } catch (e) {
    toast('error', errMsg(e))
  }
}
