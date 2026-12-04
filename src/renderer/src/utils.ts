import {
  Archive,
  File,
  FileAudio,
  FileCode,
  FileCog,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderSymlink,
  type LucideIcon
} from 'lucide-react'
import type { FileEntry } from '@shared/types'

export function formatSize(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const text = (i: number): string => {
    const v = bytes / 1024 ** i
    return v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)
  }
  let i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  // Nach dem Runden nie "1024 KB" anzeigen, sondern die nächste Einheit nehmen
  if (i < units.length - 1 && Number(text(i)) >= 1024) i++
  return `${text(i)} ${units[i]}`
}

export function formatSpeed(bps: number): string {
  return bps > 0 ? `${formatSize(bps)}/s` : ''
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${Math.ceil(seconds % 60)} s`
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export function formatDate(ms: number): string {
  return ms ? dateFmt.format(new Date(ms)) : ''
}

export function modeString(mode: number | undefined, isDir: boolean): string {
  if (mode === undefined) return ''
  const bits = 'rwxrwxrwx'
  let s = isDir ? 'd' : '-'
  for (let i = 0; i < 9; i++) s += mode & (1 << (8 - i)) ? bits[i] : '-'
  return s
}

export interface Crumb {
  name: string
  path: string
}

export function splitPath(path: string, sep: '/' | '\\'): Crumb[] {
  if (sep === '/') {
    const parts = path.split('/').filter(Boolean)
    const out: Crumb[] = [{ name: '/', path: '/' }]
    let acc = ''
    for (const p of parts) {
      acc += '/' + p
      out.push({ name: p, path: acc })
    }
    return out
  }
  // UNC-Pfade: \\server\freigabe\ordner
  if (path.startsWith('\\\\')) {
    const unc = path.slice(2).split('\\').filter(Boolean)
    const out: Crumb[] = []
    if (unc.length < 2) return out
    let acc = `\\\\${unc[0]}\\${unc[1]}`
    out.push({ name: acc, path: acc + '\\' })
    for (const p of unc.slice(2)) {
      acc += '\\' + p
      out.push({ name: p, path: acc })
    }
    return out
  }
  const parts = path.split('\\').filter(Boolean)
  const out: Crumb[] = []
  let acc = ''
  parts.forEach((p, i) => {
    acc = i === 0 ? p + '\\' : acc.endsWith('\\') ? acc + p : acc + '\\' + p
    out.push({ name: p, path: acc })
  })
  return out
}

export function joinPath(dir: string, name: string, sep: '/' | '\\'): string {
  return dir.endsWith(sep) ? dir + name : dir + sep + name
}

export function baseName(path: string): string {
  const p = path.replace(/[\\/]+$/, '')
  return p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1) || p
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

const IMG = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic'])
const ARC = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst'])
const CODE = new Set([
  'js',
  'ts',
  'tsx',
  'jsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'html',
  'css',
  'scss',
  'json',
  'yml',
  'yaml',
  'sql',
  'xml',
  'vue',
  'swift',
  'kt',
  'lua'
])
const CFG = new Set(['conf', 'cfg', 'ini', 'env', 'toml', 'service', 'lock'])
const TXT = new Set(['txt', 'md', 'log', 'csv', 'rtf', 'pdf', 'doc', 'docx'])
const SHEET = new Set(['xls', 'xlsx', 'ods'])
const AUD = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'])
const VID = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v'])

export function iconFor(name: string, isDir: boolean, isSymlink: boolean): { Icon: LucideIcon; cls: string } {
  if (isDir) return { Icon: isSymlink ? FolderSymlink : Folder, cls: 'ic-folder' }
  const e = extOf(name)
  if (IMG.has(e)) return { Icon: FileImage, cls: 'ic-image' }
  if (ARC.has(e)) return { Icon: Archive, cls: 'ic-archive' }
  if (CODE.has(e)) return { Icon: FileCode, cls: 'ic-code' }
  if (CFG.has(e) || name.startsWith('.')) return { Icon: FileCog, cls: 'ic-cfg' }
  if (SHEET.has(e)) return { Icon: FileSpreadsheet, cls: 'ic-sheet' }
  if (AUD.has(e)) return { Icon: FileAudio, cls: 'ic-media' }
  if (VID.has(e)) return { Icon: FileVideo, cls: 'ic-media' }
  if (TXT.has(e)) return { Icon: FileText, cls: 'ic-text' }
  return { Icon: File, cls: 'ic-file' }
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export type SortKey = 'name' | 'size' | 'mtime' | 'mode'

/** Sortiert Einträge: Ordner zuerst, dann nach Schlüssel; Gleichstand nach Name. */
export function sortEntries(list: FileEntry[], key: SortKey, dir: 1 | -1): FileEntry[] {
  return [...list].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    let c = 0
    if (key === 'name') c = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    else if (key === 'size') c = a.size - b.size
    else if (key === 'mtime') c = a.mtime - b.mtime
    else c = (a.mode ?? 0) - (b.mode ?? 0)
    return (c || a.name.localeCompare(b.name)) * dir
  })
}

/**
 * Wandelt eine Dateimaske (`*.log; backup-?`, mehrere durch `;` oder `,` getrennt) in einen
 * nicht zwischen Groß-/Kleinschreibung unterscheidenden regulären Ausdruck um. `null`, wenn die Maske leer ist.
 */
export function maskToRegExp(mask: string): RegExp | null {
  const parts = mask
    .split(/[;,]/)
    .map((m) => m.trim())
    .filter(Boolean)
    .map((m) =>
      m
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
    )
  if (!parts.length) return null
  return new RegExp(`^(?:${parts.join('|')})$`, 'i')
}

/** Liefert eine Funktion, die Dateinamen für Konfliktprüfungen vergleichbar macht (optional ohne Groß-/Kleinschreibung). */
export function nameKey(caseInsensitive: boolean): (name: string) => string {
  return caseInsensitive ? (name) => name.toLowerCase() : (name) => name
}
