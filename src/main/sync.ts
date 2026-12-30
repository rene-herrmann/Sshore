import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, resolve, sep } from 'node:path'
import type { SyncAction, SyncOptions } from '@shared/types'
import { isHelperName } from './atomic'
import { localFs, type RemoteFs, resolveFromHome, TRASH_UNAVAILABLE } from './backends'
import { diffTrees, isSafeRel, type TreeNode } from './diff'
import { expandTilde, isSafeName } from './paths'
import { sessions } from './sessions'
import { type FileJob, transfers } from './transfer'
import { msg } from '@shared/i18n'
import { localizeError } from '@shared/errors'

const MAX_ENTRIES = 200_000

/**
 * Reads a local folder tree. Errors (e.g. missing read permission) abort the comparison:
 * an incomplete tree would otherwise read as "file missing locally" and could lead to deletions on the server.
 * Only entries that disappear while reading (ENOENT) are ignored.
 */
export async function walkLocal(root: string, rel = '', out = new Map<string, TreeNode>()): Promise<Map<string, TreeNode>> {
  const dir = rel ? join(root, ...rel.split('/')) : root
  for (const name of await fs.readdir(dir)) {
    if (isHelperName(name)) continue
    const r = rel ? `${rel}/${name}` : name
    let l: Awaited<ReturnType<typeof fs.lstat>>
    try {
      l = await fs.lstat(join(dir, name))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw e
    }
    let st = l
    if (l.isSymbolicLink()) {
      // As when uploading: links to files count as files (otherwise their server copy would count as extraneous).
      // Links to folders stay out (no cycles), and so do broken links.
      try {
        st = await fs.stat(join(dir, name))
      } catch {
        continue
      }
      if (st.isDirectory()) continue
    }
    out.set(r, { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
    if (out.size > MAX_ENTRIES) throw new Error(msg().tooManyEntries)
    if (st.isDirectory()) await walkLocal(root, r, out)
  }
  return out
}

export async function walkRemote(
  rfs: Pick<RemoteFs, 'list' | 'stat'>,
  root: string,
  rel = '',
  out = new Map<string, TreeNode>()
): Promise<Map<string, TreeNode>> {
  const dir = rel ? posix.join(root, rel) : root
  const listing = await rfs.list(dir)
  for (const e of listing.entries) {
    if (isHelperName(e.name)) continue
    if (e.isSymlink) {
      // As locally: links to files count as files; links to folders and broken links stay out
      const target = await rfs.stat(e.path)
      if (!target || target.isDir) continue
    }
    const r = rel ? `${rel}/${e.name}` : e.name
    out.set(r, { isDir: e.isDir, size: e.size, mtime: e.mtime })
    if (out.size > MAX_ENTRIES) throw new Error(msg().tooManyEntries)
    if (e.isDir) await walkRemote(rfs, root, r, out)
  }
  return out
}

/**
 * Resolves `~` in the server folder to an absolute path once. SFTP has no tilde: taken literally, the comparison
 * (which expands via `list`) would read the right folder, but the execution would create a folder named `~`.
 */
export async function resolveRemoteDir(rfs: Pick<RemoteFs, 'realpath'>, dir: string): Promise<string> {
  const d = dir.trim()
  if (d.startsWith('/')) return d
  return resolveFromHome(d, await rfs.realpath('.'))
}

/** Resolves `~` and relative paths (from home) in the local folder so comparison and execution use the same path (like the file list). */
export function resolveLocalDir(dir: string, home: string = homedir()): string {
  return resolve(home, expandTilde(dir.trim(), home, sep as '/' | '\\'))
}

export async function compare(opts: SyncOptions): Promise<SyncAction[]> {
  const session = sessions.get(opts.sessionId)
  const remoteDir = await resolveRemoteDir(session.remote, opts.remoteDir)
  const [local, remote] = await Promise.all([walkLocal(resolveLocalDir(opts.localDir)), walkRemote(session.remote, remoteDir)])
  return diffTrees(local, remote, opts)
}

const depth = (rel: string): number => rel.split('/').length

export async function execute(opts: SyncOptions, actions: SyncAction[]): Promise<{ errors: string[] }> {
  const session = sessions.get(opts.sessionId)
  const rfs = session.remote
  const errors: string[] = []
  const localDir = resolveLocalDir(opts.localDir)
  const lp = (rel: string): string => join(localDir, ...rel.split('/'))
  const remoteDir = await resolveRemoteDir(rfs, opts.remoteDir)
  const rp = (rel: string): string => posix.join(remoteDir, rel)

  // Relative paths come from the renderer: do not touch anything outside the base folders.
  const valid = actions.filter((a) => {
    if (isSafeRel(a.rel) && a.rel.split('/').every((p) => isSafeName(p))) return true
    errors.push(msg().invalidPath(a.rel))
    return false
  })

  // Type conflicts (file vs. folder) are never resolved automatically
  for (const a of valid.filter((x) => x.type === 'conflict')) errors.push(msg().skipped(a.rel, a.reason))

  // 1. Create folders (shallow to deep)
  for (const a of valid.filter((x) => x.type === 'mkdirLocal' || x.type === 'mkdirRemote').sort((x, y) => depth(x.rel) - depth(y.rel))) {
    try {
      if (a.type === 'mkdirLocal') await localFs.mkdirp(lp(a.rel))
      else await rfs.mkdirp(rp(a.rel))
    } catch (e) {
      errors.push(`${a.rel}: ${localizeError((e as Error).message)}`)
    }
  }

  // 2. Deletions (deep to shallow)
  for (const a of valid.filter((x) => x.type === 'deleteLocal' || x.type === 'deleteRemote').sort((x, y) => depth(y.rel) - depth(x.rel))) {
    try {
      if (a.type === 'deleteLocal') await localFs.remove(lp(a.rel), a.isDir)
      else await rfs.remove(rp(a.rel), a.isDir)
    } catch (e) {
      const reason = (e as Error).message
      // Sync never deletes permanently on the local side: without a trash the file stays
      errors.push(`${a.rel}: ${reason.startsWith(TRASH_UNAVAILABLE) ? msg().trashUnavailableNotDeleted : localizeError(reason)}`)
    }
  }

  // 3. Queue the transfers
  const up: FileJob[] = []
  const down: FileJob[] = []
  for (const a of valid) {
    const job: FileJob = { localPath: lp(a.rel), remotePath: rp(a.rel), size: a.size, mtime: a.mtime }
    if (a.type === 'upload') up.push(job)
    else if (a.type === 'download') down.push(job)
  }
  if (up.length) transfers.enqueueFiles(opts.sessionId, 'upload', up)
  if (down.length) transfers.enqueueFiles(opts.sessionId, 'download', down)
  return { errors }
}
