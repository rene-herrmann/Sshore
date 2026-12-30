import { randomUUID } from 'node:crypto'
import type { SyncAction, SyncOptions } from '@shared/types'
import { msg } from '@shared/i18n'

export interface TreeNode {
  isDir: boolean
  size: number
  mtime: number
}

/** Timestamp tolerance in ms (SFTP only provides seconds, file systems round differently). */
export const TOLERANCE_MS = 2000

type DiffOptions = Pick<SyncOptions, 'direction' | 'deleteExtraneous'>

/**
 * Compares a local and a remote tree (key: relative path with '/')
 * and returns the actions needed to make the target match the source folder.
 */
export function diffTrees(local: Map<string, TreeNode>, remote: Map<string, TreeNode>, opts: DiffOptions): SyncAction[] {
  const actions: SyncAction[] = []
  const add = (type: SyncAction['type'], rel: string, n: TreeNode, reason: string): void => {
    actions.push({ id: randomUUID(), type, rel, isDir: n.isDir, size: n.size, mtime: n.mtime, reason })
  }
  const deletedDirs: string[] = []
  const underDeleted = (rel: string): boolean => deletedDirs.some((d) => rel.startsWith(d + '/'))
  // Paths that are a file on one side and a folder on the other: content below them yields no meaningful actions
  const conflicts: string[] = []
  const underConflict = (rel: string): boolean => conflicts.some((c) => rel.startsWith(c + '/'))

  const rels = [...new Set([...local.keys(), ...remote.keys()])].sort()
  for (const rel of rels) {
    const l = local.get(rel)
    const r = remote.get(rel)
    if (underConflict(rel)) continue
    if (l && r) {
      if (l.isDir !== r.isDir) {
        add('conflict', rel, l, l.isDir ? msg().reasonFolderVsFile : msg().reasonFileVsFolder)
        conflicts.push(rel)
        continue
      }
      if (l.isDir) continue
      const diffSize = l.size !== r.size
      const lNewer = l.mtime - r.mtime > TOLERANCE_MS
      const rNewer = r.mtime - l.mtime > TOLERANCE_MS
      if (opts.direction === 'toRemote' && (diffSize || lNewer))
        add('upload', rel, l, lNewer ? msg().reasonLocalNewer : msg().reasonSizeDiffers)
      else if (opts.direction === 'toLocal' && (diffSize || rNewer))
        add('download', rel, r, rNewer ? msg().reasonRemoteNewer : msg().reasonSizeDiffers)
      else if (opts.direction === 'both') {
        if (lNewer) add('upload', rel, l, msg().reasonLocalNewer)
        else if (rNewer) add('download', rel, r, msg().reasonRemoteNewer)
        // Same time but different content: cannot tell which is newer – only report, never guess
        else if (diffSize) add('conflict', rel, l, msg().reasonSameTime)
      }
    } else if (l) {
      if (opts.direction === 'toLocal') {
        if (opts.deleteExtraneous && !underDeleted(rel)) {
          add('deleteLocal', rel, l, msg().reasonNotRemote)
          if (l.isDir) deletedDirs.push(rel)
        }
      } else if (l.isDir) add('mkdirRemote', rel, l, msg().reasonNewFolder)
      else add('upload', rel, l, msg().reasonNew)
    } else if (r) {
      if (opts.direction === 'toRemote') {
        if (opts.deleteExtraneous && !underDeleted(rel)) {
          add('deleteRemote', rel, r, msg().reasonNotLocal)
          if (r.isDir) deletedDirs.push(rel)
        }
      } else if (r.isDir) add('mkdirLocal', rel, r, msg().reasonNewFolder)
      else add('download', rel, r, msg().reasonNew)
    }
  }
  return actions
}

/** A relative sync path must never leave the base folder. */
export function isSafeRel(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}
