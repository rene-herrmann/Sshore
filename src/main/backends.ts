import { shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import * as nodePath from 'node:path'
import { posix } from 'node:path'
import type { Attributes, SFTPWrapper } from 'ssh2'
import type { DirListing, FileEntry, TextFile } from '@shared/types'
import { type AtomicFs, atomicWrite, siblingPath } from './atomic'
import { expandTilde, isSafeRemoteName } from './paths'
import { msg } from '@shared/i18n'

export const MAX_TEXT_BYTES = 5 * 1024 * 1024

/** Error code if moving to the trash is not possible (the caller may offer permanent deletion). */
export const TRASH_UNAVAILABLE = 'TRASH_UNAVAILABLE'

export interface PathStat {
  size: number
  mtime: number
  isDir: boolean
  mode?: number
}

/** Common interface for the local file system and SFTP. */
export interface FsBackend {
  readonly sep: '/' | '\\'
  list(path: string): Promise<DirListing>
  stat(path: string): Promise<PathStat | null>
  mkdir(path: string): Promise<void>
  mkdirp(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string, isDir: boolean, permanent?: boolean): Promise<void>
  chmod(path: string, mode: number, recursive: boolean): Promise<void>
  readText(path: string): Promise<TextFile>
  writeText(path: string, content: string, expectedMtime?: number): Promise<TextFile>
  join(...parts: string[]): string
  dirname(path: string): string
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * Decodes file content strictly as UTF-8. Other encodings (e.g. Latin-1) would irreversibly turn into
 * replacement characters on save, so the content is rejected ('NOT_UTF8').
 */
export function decodeText(buf: Buffer): string {
  if (looksBinary(buf)) throw new Error('BINARY')
  try {
    return utf8.decode(buf)
  } catch {
    throw new Error('NOT_UTF8')
  }
}

/** true if both paths point to the same file (same inode), e.g. "foo" and "Foo" on a case-insensitive file system. */
export async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    // BigInt: file IDs on Windows (NTFS) have 64 bits and would be lost as a number
    const [x, y] = await Promise.all([fs.lstat(a, { bigint: true }), fs.lstat(b, { bigint: true })])
    return x.dev === y.dev && x.ino === y.ino && x.ino !== 0n
  } catch {
    return false
  }
}

/** Folders also need the execute bit for every read permission that is set (like `chmod -R X`). */
export function dirModeFor(mode: number): number {
  return mode | ((mode & 0o444) >> 2)
}

// ---------------------------------------------------------------------------------------------
// Local
// ---------------------------------------------------------------------------------------------
export class LocalFs implements FsBackend {
  readonly sep = nodePath.sep as '/' | '\\'

  join(...parts: string[]): string {
    return nodePath.join(...parts)
  }

  dirname(path: string): string {
    return nodePath.dirname(path)
  }

  async list(path: string): Promise<DirListing> {
    // Relative paths start at the home directory (as on the server), not at the process working directory
    const dir = nodePath.resolve(homedir(), expandTilde(path, homedir(), nodePath.sep as '/' | '\\'))
    const names = await fs.readdir(dir)
    const entries: FileEntry[] = []
    const chunk = 64
    for (let i = 0; i < names.length; i += chunk) {
      const part = await Promise.all(
        names.slice(i, i + chunk).map(async (name): Promise<FileEntry | null> => {
          const full = nodePath.join(dir, name)
          try {
            const l = await fs.lstat(full)
            let st: Stats = l
            if (l.isSymbolicLink()) {
              try {
                st = await fs.stat(full)
              } catch {
                /* broken symlink */
              }
            }
            return {
              name,
              path: full,
              isDir: st.isDirectory(),
              isSymlink: l.isSymbolicLink(),
              size: st.isDirectory() ? 0 : st.size,
              mtime: st.mtimeMs,
              mode: process.platform === 'win32' ? undefined : st.mode & 0o7777
            }
          } catch {
            return null
          }
        })
      )
      for (const e of part) if (e) entries.push(e)
    }
    const parent = nodePath.dirname(dir)
    return { path: dir, parent: parent === dir ? null : parent, sep: this.sep, entries }
  }

  async stat(path: string): Promise<PathStat | null> {
    try {
      const s = await fs.stat(path)
      return { size: s.size, mtime: s.mtimeMs, isDir: s.isDirectory(), mode: s.mode & 0o7777 }
    } catch {
      return null
    }
  }

  async mkdir(path: string): Promise<void> {
    await fs.mkdir(path)
  }

  async mkdirp(path: string): Promise<void> {
    await fs.mkdir(path, { recursive: true })
  }

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(from, to)
  }

  /** Default: trash. Never deletes permanently without `permanent`. */
  async remove(path: string, _isDir: boolean, permanent = false): Promise<void> {
    if (permanent) {
      await fs.rm(path, { recursive: true, force: false })
      return
    }
    try {
      await shell.trashItem(path)
    } catch (e) {
      throw new Error(`${TRASH_UNAVAILABLE}: ${(e as Error).message}`)
    }
  }

  async chmod(path: string, mode: number, recursive: boolean): Promise<void> {
    if (!recursive || !(await fs.stat(path)).isDirectory()) {
      await fs.chmod(path, mode)
      return
    }
    await this.chmodTree(await fs.realpath(path), mode)
  }

  /** Symlinks are skipped (no cycles, no changes outside the tree). */
  private async chmodTree(path: string, mode: number): Promise<void> {
    const l = await fs.lstat(path)
    if (l.isSymbolicLink()) return
    if (!l.isDirectory()) {
      await fs.chmod(path, mode)
      return
    }
    await fs.chmod(path, dirModeFor(mode))
    for (const n of await fs.readdir(path)) await this.chmodTree(nodePath.join(path, n), mode)
  }

  async readText(path: string): Promise<TextFile> {
    const st = await fs.stat(path)
    if (st.size > MAX_TEXT_BYTES) throw new Error('TOO_LARGE')
    const buf = await fs.readFile(path)
    return { content: decodeText(buf), size: st.size, mtime: st.mtimeMs }
  }

  async writeText(path: string, content: string, expectedMtime?: number): Promise<TextFile> {
    if (expectedMtime !== undefined) {
      const cur = await this.stat(path)
      if (cur && Math.abs(cur.mtime - expectedMtime) > 1) throw new Error('CONFLICT')
    }
    // Atomic (see atomic.ts): on abort the original stays unchanged, permissions and symlinks are kept.
    await atomicWrite(this.atomic, path, randomUUID(), (dest) => fs.writeFile(dest, content, 'utf8'))
    const st = await fs.stat(path)
    return { content, size: st.size, mtime: st.mtimeMs }
  }

  /** Building blocks for atomic writes on the local file system. */
  readonly atomic: AtomicFs = {
    resolve: async (path) => {
      const target = await fs.realpath(path).catch(() => path)
      const st = await fs.stat(target).catch(() => undefined)
      return {
        target,
        mode: st ? st.mode & 0o7777 : undefined,
        owner: st && process.platform !== 'win32' ? { uid: st.uid, gid: st.gid } : undefined
      }
    },
    create: async (path, mode) => {
      const handle = await fs.open(path, 'w', mode)
      await handle.close()
    },
    chmod: (path, mode) => fs.chmod(path, mode),
    chown: async (path, uid, gid) => {
      try {
        await fs.chown(path, uid, gid)
      } catch {
        // a foreign owner cannot be set without root – at least take over the group (where allowed)
        await fs.chown(path, -1, gid).catch(() => undefined)
      }
    },
    replace: (from, to) => fs.rename(from, to),
    remove: (path) => fs.rm(path, { force: true })
  }

  /** Windows: drive letters */
  async drives(): Promise<string[]> {
    if (process.platform !== 'win32') return ['/']
    const out: string[] = []
    for (let c = 65; c <= 90; c++) {
      const d = `${String.fromCharCode(c)}:\\`
      try {
        await fs.access(d)
        out.push(d)
      } catch {
        /* not present */
      }
    }
    return out
  }
}

// ---------------------------------------------------------------------------------------------
// Remote (SFTP)
// ---------------------------------------------------------------------------------------------
const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000

type Cb<T> = (err: Error | null | undefined, res?: T) => void
function call<T>(fn: (cb: Cb<T>) => unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fn((err, res) => (err ? reject(err) : resolve(res as T)))
  })
}

/** Turns a non-absolute server path (empty, `.`, `~`, `~/x`, `x/y`) into an absolute one. */
export function resolveFromHome(path: string, home: string): string {
  const p = path.trim()
  if (p === '' || p === '.') return home
  if (p === '~' || p.startsWith('~/')) return posix.normalize(expandTilde(p, home))
  return posix.normalize(posix.join(home, p))
}

export class RemoteFs implements FsBackend {
  readonly sep = '/' as const

  constructor(public sftp: SFTPWrapper) {}

  join(...parts: string[]): string {
    return posix.join(...parts)
  }

  dirname(path: string): string {
    return posix.dirname(path)
  }

  realpath(path: string): Promise<string> {
    return call<string>((cb) => this.sftp.realpath(path, cb))
  }

  lstatRaw(path: string): Promise<Attributes> {
    return call<Attributes>((cb) => this.sftp.lstat(path, cb))
  }

  statRaw(path: string): Promise<Attributes> {
    return call<Attributes>((cb) => this.sftp.stat(path, cb))
  }

  async list(path: string): Promise<DirListing> {
    // Anything not absolute is relative to the home directory: breadcrumbs and "folder up" need an absolute path
    const home = path.startsWith('/') ? '' : await this.realpath('.')
    const dir = home ? resolveFromHome(path, home) : posix.normalize(path)
    const raw = await call<{ filename: string; attrs: Attributes }[]>((cb) => this.sftp.readdir(dir, cb))
    const entries: FileEntry[] = []
    const links: FileEntry[] = []
    for (const r of raw) {
      // Names from an (untrusted) server must not contain path separators (the caller checks local paths).
      if (!isSafeRemoteName(r.filename)) continue
      const mode = r.attrs.mode ?? 0
      const isLink = (mode & S_IFMT) === S_IFLNK
      const e: FileEntry = {
        name: r.filename,
        path: posix.join(dir, r.filename),
        isDir: (mode & S_IFMT) === S_IFDIR,
        isSymlink: isLink,
        size: r.attrs.size ?? 0,
        mtime: (r.attrs.mtime ?? 0) * 1000,
        mode: mode & 0o7777
      }
      entries.push(e)
      if (isLink) links.push(e)
    }
    // Resolve symlinks so that folder links appear as folders
    const chunk = 16
    for (let i = 0; i < links.length; i += chunk) {
      await Promise.all(
        links.slice(i, i + chunk).map(async (e) => {
          try {
            const a = await this.statRaw(e.path)
            e.isDir = ((a.mode ?? 0) & S_IFMT) === S_IFDIR
            // Permissions of the target: chmod follows the link, so the dialog must show its permissions (the link itself always has 0777)
            e.mode = (a.mode ?? 0) & 0o7777
            e.size = e.isDir ? 0 : (a.size ?? 0)
            e.mtime = (a.mtime ?? 0) * 1000
          } catch {
            /* broken link */
          }
        })
      )
    }
    return { path: dir, parent: dir === '/' ? null : posix.dirname(dir), sep: '/', entries }
  }

  async stat(path: string): Promise<PathStat | null> {
    try {
      const a = await this.statRaw(path)
      return {
        size: a.size ?? 0,
        mtime: (a.mtime ?? 0) * 1000,
        isDir: ((a.mode ?? 0) & S_IFMT) === S_IFDIR,
        mode: (a.mode ?? 0) & 0o7777
      }
    } catch {
      return null
    }
  }

  mkdir(path: string): Promise<void> {
    return call<void>((cb) => this.sftp.mkdir(path, cb))
  }

  async mkdirp(path: string): Promise<void> {
    const st = await this.stat(path)
    if (st) {
      if (!st.isDir) throw new Error(msg().notAFolder(path))
      return
    }
    const parent = posix.dirname(path)
    if (parent !== path) await this.mkdirp(parent)
    try {
      await this.mkdir(path)
    } catch (e) {
      // Race: created in the meantime
      if (!(await this.stat(path))?.isDir) throw e
    }
  }

  async rename(from: string, to: string): Promise<void> {
    await call<void>((cb) => this.sftp.rename(from, to, cb))
  }

  async remove(path: string, isDir: boolean): Promise<void> {
    // A symlink to a folder is only removed: its target must not be traversed
    if (isDir && (((await this.lstatRaw(path)).mode ?? 0) & S_IFMT) === S_IFLNK) isDir = false
    if (!isDir) {
      await call<void>((cb) => this.sftp.unlink(path, cb))
      return
    }
    const raw = await call<{ filename: string; attrs: Attributes }[]>((cb) => this.sftp.readdir(path, cb))
    for (const r of raw) {
      if (!isSafeRemoteName(r.filename)) continue
      const mode = r.attrs.mode ?? 0
      await this.remove(posix.join(path, r.filename), (mode & S_IFMT) === S_IFDIR)
    }
    await call<void>((cb) => this.sftp.rmdir(path, cb))
  }

  async chmod(path: string, mode: number, recursive: boolean): Promise<void> {
    if (!recursive || !(await this.stat(path))?.isDir) {
      await call<void>((cb) => this.sftp.chmod(path, mode, cb))
      return
    }
    await this.chmodTree(await this.realpath(path), mode)
  }

  /** Symlinks are skipped (no cycles, no changes outside the tree). */
  private async chmodTree(path: string, mode: number): Promise<void> {
    const l = await this.lstatRaw(path)
    const type = (l.mode ?? 0) & S_IFMT
    if (type === S_IFLNK) return
    if (type !== S_IFDIR) {
      await call<void>((cb) => this.sftp.chmod(path, mode, cb))
      return
    }
    await call<void>((cb) => this.sftp.chmod(path, dirModeFor(mode), cb))
    const raw = await call<{ filename: string }[]>((cb) => this.sftp.readdir(path, cb))
    for (const r of raw) {
      if (!isSafeRemoteName(r.filename)) continue
      await this.chmodTree(posix.join(path, r.filename), mode)
    }
  }

  /**
   * Replaces `to` with `from`. With the OpenSSH extension `posix-rename` this happens atomically.
   * Without it, the target is first moved aside (SFTP `rename` does not overwrite) and restored on error:
   * This way the original is never lost at any step.
   */
  async replace(from: string, to: string): Promise<void> {
    const sftp = this.sftp as unknown as { ext_openssh_rename?: (a: string, b: string, cb: Cb<void>) => unknown }
    const posixRename = sftp.ext_openssh_rename
    if (posixRename) {
      try {
        await call<void>((cb) => posixRename.call(sftp, from, to, cb))
        return
      } catch (e) {
        // Only "server does not support the extension" falls back to the classic way; real errors (permissions, missing file) do not
        if (!/does not support/i.test((e as Error).message)) throw e
      }
    }
    if (!(await this.stat(to))) {
      await this.rename(from, to)
      return
    }
    const backup = siblingPath(to, randomUUID(), 'bak')
    await this.rename(to, backup)
    try {
      await this.rename(from, to)
    } catch (e) {
      await this.rename(backup, to).catch(() => undefined) // if that fails too, the original is preserved as `backup`
      throw e
    }
    await call<void>((cb) => this.sftp.unlink(backup, cb)).catch(() => undefined)
  }

  utimes(path: string, atimeSec: number, mtimeSec: number): Promise<void> {
    return call<void>((cb) => this.sftp.utimes(path, atimeSec, mtimeSec, cb))
  }

  async readText(path: string): Promise<TextFile> {
    const st = await this.statRaw(path)
    if ((st.size ?? 0) > MAX_TEXT_BYTES) throw new Error('TOO_LARGE')
    const buf = await call<Buffer>((cb) => this.sftp.readFile(path, cb))
    return { content: decodeText(buf), size: buf.length, mtime: (st.mtime ?? 0) * 1000 }
  }

  async writeText(path: string, content: string, expectedMtime?: number): Promise<TextFile> {
    if (expectedMtime !== undefined) {
      const cur = await this.stat(path)
      if (cur && Math.abs(cur.mtime - expectedMtime) > 1) throw new Error('CONFLICT')
    }
    // Atomic (see atomic.ts): on abort the original stays unchanged, permissions and symlinks are kept.
    await atomicWrite(this.atomic, path, randomUUID(), (dest) =>
      call<void>((cb) => this.sftp.writeFile(dest, Buffer.from(content, 'utf8'), cb))
    )
    const st = await this.statRaw(path)
    return { content, size: st.size ?? 0, mtime: (st.mtime ?? 0) * 1000 }
  }

  /** Building blocks for atomic writes via SFTP. */
  readonly atomic: AtomicFs = {
    resolve: async (path) => {
      const target = await this.realpath(path).catch(() => path)
      const a = await this.statRaw(target).catch(() => undefined)
      return {
        target,
        mode: a ? (a.mode ?? 0) & 0o7777 : undefined,
        owner: a && a.uid !== undefined && a.gid !== undefined ? { uid: a.uid, gid: a.gid } : undefined
      }
    },
    create: async (path, mode) => {
      const handle = await call<Buffer>((cb) => (mode === undefined ? this.sftp.open(path, 'w', cb) : this.sftp.open(path, 'w', mode, cb)))
      await call<void>((cb) => this.sftp.close(handle, cb))
    },
    chmod: (path, mode) => call<void>((cb) => this.sftp.chmod(path, mode, cb)),
    chown: async (path, uid, gid) => {
      try {
        await call<void>((cb) => this.sftp.chown(path, uid, gid, cb))
      } catch {
        // a foreign owner cannot be set without root – at least take over the group (where allowed)
        const own = await this.statRaw(path).catch(() => undefined)
        if (own?.uid !== undefined) await call<void>((cb) => this.sftp.chown(path, own.uid, gid, cb)).catch(() => undefined)
      }
    },
    replace: (from, to) => this.replace(from, to),
    remove: (path) => this.remove(path, false)
  }
}

export const localFs = new LocalFs()
