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

const MAX_ENTRIES = 200_000
const TOO_MANY = 'Zu viele Einträge für die Synchronisation'

/**
 * Liest einen lokalen Ordnerbaum. Fehler (z. B. fehlende Leserechte) brechen den Vergleich ab:
 * Ein unvollständiger Baum würde sonst als "Datei fehlt lokal" interpretiert und könnte zu Löschungen auf dem Server führen.
 * Nur Einträge, die während des Einlesens verschwinden (ENOENT), werden ignoriert.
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
      // Wie beim Hochladen: Links auf Dateien zählen als Datei (sonst gälte ihre Serverkopie als überflüssig).
      // Links auf Ordner bleiben draußen (keine Zyklen), ebenso defekte Links.
      try {
        st = await fs.stat(join(dir, name))
      } catch {
        continue
      }
      if (st.isDirectory()) continue
    }
    out.set(r, { isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs })
    if (out.size > MAX_ENTRIES) throw new Error(TOO_MANY)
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
      // Wie lokal: Links auf Dateien zählen als Datei; Links auf Ordner und defekte Links bleiben draußen
      const target = await rfs.stat(e.path)
      if (!target || target.isDir) continue
    }
    const r = rel ? `${rel}/${e.name}` : e.name
    out.set(r, { isDir: e.isDir, size: e.size, mtime: e.mtime })
    if (out.size > MAX_ENTRIES) throw new Error(TOO_MANY)
    if (e.isDir) await walkRemote(rfs, root, r, out)
  }
  return out
}

/**
 * Löst `~` im Serverordner einmal zu einem absoluten Pfad auf. SFTP kennt keine Tilde: Mit dem Wortlaut würde der Vergleich
 * (der über `list` erweitert) den richtigen Ordner lesen, die Ausführung aber einen Ordner namens `~` anlegen.
 */
export async function resolveRemoteDir(rfs: Pick<RemoteFs, 'realpath'>, dir: string): Promise<string> {
  const d = dir.trim()
  if (d.startsWith('/')) return d
  return resolveFromHome(d, await rfs.realpath('.'))
}

/** Löst `~` und relative Pfade (ab Home) im lokalen Ordner auf, damit Vergleich und Ausführung denselben Pfad verwenden (wie die Dateiliste). */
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

  // Relative Pfade stammen aus dem Renderer: nichts außerhalb der Basisordner anfassen.
  const valid = actions.filter((a) => {
    if (isSafeRel(a.rel) && a.rel.split('/').every((p) => isSafeName(p))) return true
    errors.push(`${a.rel}: ungültiger Pfad`)
    return false
  })

  // Typkonflikte (Datei gegen Ordner) werden nie automatisch aufgelöst
  for (const a of valid.filter((x) => x.type === 'conflict')) errors.push(`${a.rel}: ${a.reason} – übersprungen`)

  // 1. Ordner anlegen (flach nach tief)
  for (const a of valid.filter((x) => x.type === 'mkdirLocal' || x.type === 'mkdirRemote').sort((x, y) => depth(x.rel) - depth(y.rel))) {
    try {
      if (a.type === 'mkdirLocal') await localFs.mkdirp(lp(a.rel))
      else await rfs.mkdirp(rp(a.rel))
    } catch (e) {
      errors.push(`${a.rel}: ${(e as Error).message}`)
    }
  }

  // 2. Löschungen (tief nach flach)
  for (const a of valid.filter((x) => x.type === 'deleteLocal' || x.type === 'deleteRemote').sort((x, y) => depth(y.rel) - depth(x.rel))) {
    try {
      if (a.type === 'deleteLocal') await localFs.remove(lp(a.rel), a.isDir)
      else await rfs.remove(rp(a.rel), a.isDir)
    } catch (e) {
      const msg = (e as Error).message
      // Der Sync löscht lokal nie endgültig: ohne Papierkorb bleibt die Datei liegen
      errors.push(`${a.rel}: ${msg.startsWith(TRASH_UNAVAILABLE) ? 'Papierkorb nicht verfügbar – nicht gelöscht' : msg}`)
    }
  }

  // 3. Übertragungen in die Queue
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
