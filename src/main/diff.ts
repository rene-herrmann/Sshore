import { randomUUID } from 'node:crypto'
import type { SyncAction, SyncOptions } from '@shared/types'

export interface TreeNode {
  isDir: boolean
  size: number
  mtime: number
}

/** Zeitstempel-Toleranz in ms (SFTP liefert nur Sekunden, Dateisysteme runden unterschiedlich). */
export const TOLERANCE_MS = 2000

type DiffOptions = Pick<SyncOptions, 'direction' | 'deleteExtraneous'>

/**
 * Vergleicht einen lokalen und einen entfernten Baum (Schlüssel: relativer Pfad mit '/')
 * und liefert die nötigen Aktionen, um das Ziel dem Quellordner anzugleichen.
 */
export function diffTrees(local: Map<string, TreeNode>, remote: Map<string, TreeNode>, opts: DiffOptions): SyncAction[] {
  const actions: SyncAction[] = []
  const add = (type: SyncAction['type'], rel: string, n: TreeNode, reason: string): void => {
    actions.push({ id: randomUUID(), type, rel, isDir: n.isDir, size: n.size, mtime: n.mtime, reason })
  }
  const deletedDirs: string[] = []
  const underDeleted = (rel: string): boolean => deletedDirs.some((d) => rel.startsWith(d + '/'))
  // Pfade, die auf einer Seite Datei und auf der anderen Ordner sind: Inhalte darunter ergeben keine sinnvollen Aktionen
  const conflicts: string[] = []
  const underConflict = (rel: string): boolean => conflicts.some((c) => rel.startsWith(c + '/'))

  const rels = [...new Set([...local.keys(), ...remote.keys()])].sort()
  for (const rel of rels) {
    const l = local.get(rel)
    const r = remote.get(rel)
    if (underConflict(rel)) continue
    if (l && r) {
      if (l.isDir !== r.isDir) {
        add('conflict', rel, l, l.isDir ? 'lokal Ordner, auf dem Server Datei' : 'lokal Datei, auf dem Server Ordner')
        conflicts.push(rel)
        continue
      }
      if (l.isDir) continue
      const diffSize = l.size !== r.size
      const lNewer = l.mtime - r.mtime > TOLERANCE_MS
      const rNewer = r.mtime - l.mtime > TOLERANCE_MS
      if (opts.direction === 'toRemote' && (diffSize || lNewer)) add('upload', rel, l, lNewer ? 'lokal neuer' : 'Größe anders')
      else if (opts.direction === 'toLocal' && (diffSize || rNewer)) add('download', rel, r, rNewer ? 'remote neuer' : 'Größe anders')
      else if (opts.direction === 'both') {
        if (lNewer) add('upload', rel, l, 'lokal neuer')
        else if (rNewer) add('download', rel, r, 'remote neuer')
        // Gleiche Zeit, aber anderer Inhalt: Es lässt sich nicht sagen, was neuer ist – nur melden, nie raten
        else if (diffSize) add('conflict', rel, l, 'Größe verschieden, gleiche Änderungszeit')
      }
    } else if (l) {
      if (opts.direction === 'toLocal') {
        if (opts.deleteExtraneous && !underDeleted(rel)) {
          add('deleteLocal', rel, l, 'existiert nicht remote')
          if (l.isDir) deletedDirs.push(rel)
        }
      } else if (l.isDir) add('mkdirRemote', rel, l, 'neuer Ordner')
      else add('upload', rel, l, 'neu')
    } else if (r) {
      if (opts.direction === 'toRemote') {
        if (opts.deleteExtraneous && !underDeleted(rel)) {
          add('deleteRemote', rel, r, 'existiert nicht lokal')
          if (r.isDir) deletedDirs.push(rel)
        }
      } else if (r.isDir) add('mkdirLocal', rel, r, 'neuer Ordner')
      else add('download', rel, r, 'neu')
    }
  }
  return actions
}

/** Ein relativer Sync-Pfad darf den Basisordner nie verlassen. */
export function isSafeRel(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}
