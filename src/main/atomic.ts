/**
 * Atomic writes via a temporary sibling file (no Electron dependencies, hence testable).
 *
 * Steps: create a file next to the target, write it, copy owner and permissions of the old file, then replace the target.
 * If anything fails, the original stays unchanged. Symlinks are resolved so that the link is kept
 * and the actual file is replaced.
 *
 * Not carried over are ACLs, extended attributes and hard links: the new file is a new directory entry.
 */

/** Minimal interface that both the local file system and SFTP provide. */
export interface AtomicFs {
  /** Resolves symlinks and returns permissions and owner of the existing file (absent if it does not exist yet). */
  resolve(path: string): Promise<{ target: string; mode?: number; owner?: { uid: number; gid: number } }>
  /**
   * Creates the (empty) temporary file; fails with "Permission denied" if the folder is not writable.
   * With `mode` it is created with these permissions, so the content is never briefly more readable than the original.
   */
  create(path: string, mode?: number): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  /** Takes over the owner where allowed (parts that cannot be taken over are silently skipped). Optional. */
  chown?(path: string, uid: number, gid: number): Promise<void>
  /** Replaces `to` with `from`. */
  replace(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
}

/**
 * Path of a hidden helper file in the same folder as `path` (e.g. `/folder/.sshore-1a2b3c4d.part`).
 * The name is short and independent of the target name, so files with very long names remain writable.
 */
export function siblingPath(path: string, id: string, ext: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return `${path.slice(0, cut + 1)}.sshore-${id.slice(0, 8)}.${ext}`
}

/** Name of the temporary target file: transfers only appear under the real name once complete. */
export function partPath(path: string, id: string): string {
  return siblingPath(path, id, 'part')
}

/** Recognizes helper files of `siblingPath` (e.g. left behind after a crash), so that comparisons skip them. */
export function isHelperName(name: string): boolean {
  return /^\.sshore-[^/\\]{1,8}\.(part|bak)$/.test(name)
}

/** Recognizes "access denied" for local (EACCES/EPERM) and SFTP errors (server message). */
export function isPermissionDenied(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null
  if (err?.code === 'EACCES' || err?.code === 'EPERM') return true
  return typeof err?.message === 'string' && /permission denied/i.test(err.message)
}

/**
 * Writes atomically to `path` via `write(dest)`.
 * `finish(dest)` runs before the swap (e.g. to set the modification time).
 *
 * If no file may be created in the folder (file writable, folder not), the existing file is written
 * to directly. The result says which way was taken.
 */
export async function atomicWrite(
  afs: AtomicFs,
  path: string,
  id: string,
  write: (dest: string) => Promise<void>,
  finish?: (dest: string) => Promise<void>
): Promise<'atomic' | 'direct'> {
  const { target, mode, owner } = await afs.resolve(path)
  const tmp = partPath(target, id)

  let canCreateTemp = true
  try {
    // While writing, the owner must be able to read and write, even if the original is read-only
    await afs.create(tmp, mode === undefined ? undefined : mode | 0o600)
  } catch (e) {
    if (!isPermissionDenied(e)) throw e
    canCreateTemp = false
  }

  if (canCreateTemp) {
    try {
      await write(tmp)
      // owner first, then permissions: a chown can clear setuid/setgid bits again
      if (owner) await afs.chown?.(tmp, owner.uid, owner.gid)
      if (mode !== undefined) await afs.chmod(tmp, mode)
      await finish?.(tmp)
      await afs.replace(tmp, target)
      return 'atomic'
    } catch (e) {
      await afs.remove(tmp).catch(() => undefined)
      throw e
    }
  }

  await write(target)
  await finish?.(target)
  return 'direct'
}

/** Waits until a write stream has really closed its target (needed before changing permissions and swapping). */
export function waitClosed(stream: NodeJS.WritableStream & { closed?: boolean; destroyed?: boolean }): Promise<void> {
  if (stream.closed || stream.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    stream.once('close', () => resolve())
    // Safety net: some streams do not emit 'close'
    setTimeout(resolve, 2000).unref()
  })
}
