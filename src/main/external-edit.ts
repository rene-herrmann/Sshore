import { app, dialog, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs, readFileSync, statSync, unwatchFile, watchFile } from 'node:fs'
import { join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { ExternalEditInfo } from '@shared/types'
import { atomicWrite, waitClosed } from './atomic'
import { confirmRiskyOpen } from './open-guard'
import { isSafeName } from './paths'
import { emit } from './prompts'
import { sessions } from './sessions'

interface Edit {
  info: ExternalEditInfo
  dir: string
  lastMtime: number
  uploading: boolean
  again: boolean
  /** Es gibt lokale Änderungen, die noch nicht erfolgreich hochgeladen wurden. */
  unsynced: boolean
  remoteMtimeAtOpen: number
  /** Prüfsumme des Stands, der zuletzt auf dem Server liegt (oder dort geöffnet wurde). */
  syncedHash: string
}

const CONFLICT_MS = 2000

/** Prüfsumme des Inhalts: erkennt, ob eine Datei nur „angefasst“ oder wirklich geändert wurde. */
async function hashFile(path: string): Promise<string> {
  const h = createHash('sha1')
  await pipeline(createReadStream(path), h)
  return h.digest('hex')
}
const hashFileSync = (path: string): string => createHash('sha1').update(readFileSync(path)).digest('hex')

class ExternalEditor {
  private edits = new Map<string, Edit>()
  private hooked = new Set<string>()

  /**
   * true, wenn eine Bearbeitung Änderungen hat, die noch nicht auf dem Server sind. Dazu zählt auch eine Änderung, die die
   * Abfrage (alle 700 ms) noch nicht bemerkt hat: Die lokale Änderungszeit weicht dann vom letzten bekannten Stand ab.
   */
  hasUnsynced(): boolean {
    for (const e of this.edits.values()) if (this.isUnsynced(e)) return true
    return false
  }

  private isUnsynced(e: Edit): boolean {
    if (e.unsynced || e.uploading) return true
    try {
      // Nur bei abweichender Änderungszeit (eine noch unbemerkte Speicherung) den Inhalt prüfen; „angefasst“ ohne Änderung zählt nicht
      return statSync(e.info.localPath).mtimeMs !== e.lastMtime && hashFileSync(e.info.localPath) !== e.syncedHash
    } catch {
      return false
    }
  }

  list(): ExternalEditInfo[] {
    return [...this.edits.values()].map((e) => e.info)
  }

  async open(sessionId: string, remotePath: string): Promise<ExternalEditInfo> {
    const session = sessions.get(sessionId)
    const name = posix.basename(remotePath)
    if (!isSafeName(name)) throw new Error('Ungültiger Dateiname')
    if (!(await confirmRiskyOpen(name))) throw new Error('Abgebrochen')
    const id = randomUUID()
    const dir = join(app.getPath('temp'), 'sshore-edit', id)
    // 0700: Serverdateien sollen für andere Benutzer des Rechners nicht lesbar sein
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const localPath = join(dir, name)
    let rst: Awaited<ReturnType<typeof session.remote.stat>>
    let st: Awaited<ReturnType<typeof fs.stat>>
    let syncedHash: string
    try {
      rst = await session.remote.stat(remotePath)
      await pipeline(session.remote.sftp.createReadStream(remotePath), createWriteStream(localPath, { mode: 0o600 }))
      st = await fs.stat(localPath)
      syncedHash = await hashFile(localPath)
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw e
    }
    const edit: Edit = {
      info: { id, sessionId, remotePath, localPath, name },
      dir,
      lastMtime: st.mtimeMs,
      uploading: false,
      again: false,
      unsynced: false,
      remoteMtimeAtOpen: rst?.mtime ?? 0,
      syncedHash
    }
    this.edits.set(id, edit)
    if (!this.hooked.has(sessionId)) {
      this.hooked.add(sessionId)
      session.onClose.push(() => {
        this.hooked.delete(sessionId)
        for (const e of [...this.edits.values()]) if (e.info.sessionId === sessionId) void this.stop(e.info.id, { keepUnsynced: true })
      })
    }
    watchFile(localPath, { interval: 700 }, (cur) => {
      if (cur.mtimeMs !== edit.lastMtime) void this.onChanged(edit, cur.mtimeMs)
    })
    const err = await shell.openPath(localPath)
    if (err) {
      await this.stop(id)
      throw new Error(`Konnte Datei nicht öffnen: ${err}`)
    }
    emit('edit:changed')
    return edit.info
  }

  private async onChanged(edit: Edit, mtime: number): Promise<void> {
    if (edit.uploading) {
      edit.again = true
      return
    }
    edit.uploading = true
    edit.unsynced = true
    try {
      // kurz warten, bis der Editor fertig geschrieben hat
      await new Promise((r) => setTimeout(r, 400))
      const st = await fs.stat(edit.info.localPath)
      edit.lastMtime = st.mtimeMs || mtime
      const hash = await hashFile(edit.info.localPath)
      if (hash === edit.syncedHash) {
        edit.unsynced = false // nur die Änderungszeit hat sich geändert: nichts hochzuladen
        return
      }
      const session = sessions.get(edit.info.sessionId)
      const cur = await session.remote.stat(edit.info.remotePath)
      const conflict = !!cur && cur.mtime - edit.remoteMtimeAtOpen > CONFLICT_MS
      if (conflict && !(await this.confirmOverwrite(edit.info.name))) {
        // Lokale Änderung bleibt erhalten; beim nächsten Speichern wird erneut gefragt.
        emit('edit:uploaded', {
          id: edit.info.id,
          name: edit.info.name,
          ok: false,
          error: 'Upload übersprungen: Remote-Datei wurde zwischenzeitlich geändert'
        })
        return
      }
      // Atomar: bricht die Verbindung mitten im Upload ab, bleibt die Datei auf dem Server unverändert.
      await atomicWrite(session.remote.atomic, edit.info.remotePath, randomUUID(), async (dest) => {
        const ws = session.remote.sftp.createWriteStream(dest)
        await pipeline(createReadStream(edit.info.localPath), ws)
        await waitClosed(ws)
      })
      const after = await session.remote.stat(edit.info.remotePath)
      edit.remoteMtimeAtOpen = after?.mtime ?? edit.remoteMtimeAtOpen
      edit.syncedHash = hash
      edit.unsynced = false
      emit('edit:uploaded', { id: edit.info.id, name: edit.info.name, ok: true, conflict })
    } catch (e) {
      emit('edit:uploaded', { id: edit.info.id, name: edit.info.name, ok: false, error: (e as Error).message })
    } finally {
      edit.uploading = false
      if (edit.again) {
        edit.again = false
        const st = await fs.stat(edit.info.localPath).catch(() => null)
        if (st && st.mtimeMs !== edit.lastMtime) void this.onChanged(edit, st.mtimeMs)
      }
    }
  }

  private async confirmOverwrite(name: string): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Nicht hochladen', 'Remote-Datei überschreiben'],
      defaultId: 0,
      cancelId: 0,
      message: `„${name}“ wurde auf dem Server geändert, seit du sie geöffnet hast.`,
      detail: 'Wenn du jetzt hochlädst, gehen die Änderungen auf dem Server verloren.'
    })
    return response === 1
  }

  /**
   * Beendet das Beobachten und räumt die temporäre Datei auf.
   * Mit `keepUnsynced` bleibt die Datei erhalten, falls noch nicht hochgeladene Änderungen existieren (z. B. Verbindungsabbruch).
   */
  async stop(id: string, opts: { keepUnsynced?: boolean } = {}): Promise<void> {
    const e = this.edits.get(id)
    if (!e) return
    this.edits.delete(id)
    unwatchFile(e.info.localPath)
    if (opts.keepUnsynced && this.isUnsynced(e)) {
      emit('toast', {
        kind: 'warning',
        text: `Nicht hochgeladene Änderungen an „${e.info.name}“ wurden gesichert: ${e.info.localPath}`
      })
    } else {
      await fs.rm(e.dir, { recursive: true, force: true }).catch(() => undefined)
    }
    emit('edit:changed')
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.edits.keys()]) await this.stop(id, { keepUnsynced: true })
  }
}

export const externalEditor = new ExternalEditor()
