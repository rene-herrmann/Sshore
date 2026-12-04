import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  BookmarkPlus,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  ExternalLink,
  FilePlus,
  FolderOpen,
  FolderPlus,
  FolderSync,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Star,
  Trash2,
  Upload,
  X,
  CornerLeftUp
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DirListing, FileEntry } from '@shared/types'
import { ContextMenu, type MenuItem, Spinner } from '../components/ui'
import { confirmDialog, newTabId, promptDialog, useStore } from '../store'
import {
  baseName,
  errMsg,
  formatDate,
  formatSize,
  iconFor,
  joinPath,
  maskToRegExp,
  modeString,
  nameKey,
  sortEntries,
  splitPath,
  type SortKey
} from '../utils'
import { startTransfer } from './transferActions'

const ROW_H = 34
/** Bereiche einer Zeile, an denen man sie ziehen kann; alles andere startet ein Auswahlrechteck. */
const NAME_HIT = '.fname, .tag, .cell.name > svg'

interface Props {
  sessionId: string
  side: 'local' | 'remote'
}

interface DragPayload {
  sessionId: string
  side: 'local' | 'remote'
  entries: { name: string; path: string }[]
}

export function FilePane({ sessionId, side }: Props): React.JSX.Element {
  const target = side === 'local' ? 'local' : sessionId
  const session = useStore((s) => s.sessions[sessionId])
  const settings = useStore((s) => s.settings)
  const profile = useStore((s) => s.profiles.find((p) => p.id === session?.info.profileId))
  const { setPath, openTab, toast, setModal } = useStore.getState()
  const refreshTick = session?.refresh ?? 0

  const [listing, setListing] = useState<DirListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [cursor, setCursor] = useState(-1)
  const anchor = useRef(-1)
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 })
  const [showHidden, setShowHidden] = useState(settings.showHidden)
  const [history, setHistory] = useState<{ stack: string[]; index: number }>({ stack: [], index: -1 })
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const [dropHover, setDropHover] = useState<string | null>(null)
  const [drives, setDrives] = useState<string[]>([])
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(400)
  const scroller = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const loadSeq = useRef(0)
  /** Letzter gescheiterter Ladeversuch: "Erneut versuchen" gilt diesem Ziel, nicht dem zuvor angezeigten Ordner. */
  const failedLoad = useRef<{ path: string; opts: { push?: boolean; keepSelection?: boolean } } | null>(null)
  const pendingSelect = useRef<string | null>(null)
  const pathbar = useRef<HTMLDivElement>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  /** Räumt Maus-Listener eines laufenden Auswahlrechtecks auf (z. B. wenn die Ansicht währenddessen verschwindet). */
  const marqueeCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => marqueeCleanup.current?.(), [])

  const currentPath = listing?.path ?? ''
  const sep = listing?.sep ?? (side === 'remote' ? '/' : window.api.platform === 'win32' ? '\\' : '/')

  // ---------- Laden ----------
  const load = useCallback(
    async (path: string, opts: { push?: boolean; keepSelection?: boolean } = {}): Promise<boolean> => {
      const seq = ++loadSeq.current
      setLoading(true)
      try {
        const l = await window.api.fs.list(target, path)
        if (seq !== loadSeq.current) return false
        failedLoad.current = null
        setListing(l)
        setError('')
        setPath(sessionId, side, l.path)
        if (!opts.keepSelection) {
          setSelected(new Set())
          setCursor(-1)
          anchor.current = -1
          if (scroller.current) scroller.current.scrollTop = 0
        } else {
          const present = new Set(l.entries.map((e) => e.path))
          setSelected((sel) => new Set([...sel].filter((p) => present.has(p))))
        }
        if (opts.push) {
          setHistory((h) => {
            const stack = [...h.stack.slice(0, h.index + 1), l.path]
            return { stack, index: stack.length - 1 }
          })
        }
        return true
      } catch (e) {
        if (seq !== loadSeq.current) return false
        failedLoad.current = { path, opts }
        setError(errMsg(e))
        return false
      } finally {
        if (seq === loadSeq.current) setLoading(false)
      }
    },
    [target, sessionId, side, setPath]
  )

  // Erstes Laden
  // biome-ignore lint/correctness/useExhaustiveDependencies: Nur beim Einblenden laden; später steuern Navigation und Aktualisierung das Laden
  useEffect(() => {
    const start = side === 'local' ? session?.localPath : session?.remotePath
    void load(start ?? '', { push: true })
    if (side === 'local' && window.api.platform === 'win32') void window.api.fs.drives().then(setDrives)
  }, [])

  // Neu laden nach Transfers/Edits
  const firstRefresh = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Neu laden nur, wenn sich der Refresh-Zähler ändert (nach Übertragungen/Edits)
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false
      return
    }
    if (currentPath) void load(currentPath, { keepSelection: true })
  }, [refreshTick])

  const go = (path: string): Promise<boolean> => load(path, { push: true })
  const refresh = (): void => {
    const failed = failedLoad.current
    void (failed ? load(failed.path, failed.opts) : load(currentPath, { keepSelection: true }))
  }

  // Der Verlaufsindex rückt erst nach erfolgreichem Laden weiter, damit er zur Anzeige passt
  const goBack = (): void => {
    if (history.index <= 0) return
    const i = history.index - 1
    void load(history.stack[i]).then((ok) => ok && setHistory((h) => ({ ...h, index: i })))
  }
  const goForward = (): void => {
    if (history.index >= history.stack.length - 1) return
    const i = history.index + 1
    void load(history.stack[i]).then((ok) => ok && setHistory((h) => ({ ...h, index: i })))
  }
  const goUp = (): void => {
    if (listing?.parent) {
      const from = currentPath
      pendingSelect.current = from
      void go(listing.parent)
    }
  }

  // Ende des Pfads sichtbar halten
  // biome-ignore lint/correctness/useExhaustiveDependencies: Pfad und Bearbeitungsmodus sind Auslöser, werden aber im Effekt nicht gelesen
  useEffect(() => {
    if (pathbar.current) pathbar.current.scrollLeft = pathbar.current.scrollWidth
  }, [currentPath, editingPath])

  // ---------- Daten aufbereiten ----------
  const entries = useMemo(() => {
    if (!listing) return []
    const q = filter.trim().toLowerCase()
    const list = listing.entries.filter((e) => (showHidden || !e.name.startsWith('.')) && (!q || e.name.toLowerCase().includes(q)))
    return sortEntries(list, sort.key, sort.dir)
  }, [listing, filter, showHidden, sort])

  // Nach "Ordner hoch" den Herkunftsordner markieren
  // biome-ignore lint/correctness/useExhaustiveDependencies: Auswahl nach "Ordner hoch" nur setzen, wenn eine neue Liste vorliegt
  useEffect(() => {
    const p = pendingSelect.current
    if (!p || !listing) return
    pendingSelect.current = null
    const idx = entries.findIndex((e) => e.path === p)
    if (idx >= 0) {
      setSelected(new Set([p]))
      setCursor(idx)
      anchor.current = idx
      scrollIntoView(idx)
    }
  }, [listing, entries])

  const hasUp = !!listing?.parent
  const rowCount = entries.length + (hasUp ? 1 : 0)
  const offset = hasUp ? 1 : 0

  const selectedEntries = useMemo(() => entries.filter((e) => selected.has(e.path)), [entries, selected])
  const selectedSize = selectedEntries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0)

  // ---------- Viewport ----------
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  const scrollIntoView = (rowIdx: number): void => {
    const el = scroller.current
    if (!el) return
    const top = rowIdx * ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight
  }

  // ---------- Aktionen ----------
  const openEntry = (e: FileEntry): void => {
    if (e.isDir) {
      void go(e.path)
    } else {
      openTab(sessionId, { id: newTabId(), kind: 'editor', title: e.name, target, path: e.path, dirty: false })
    }
  }

  const doTransfer = (list: FileEntry[] = selectedEntries, dest?: string): void => {
    const s = useStore.getState().sessions[sessionId]
    if (!s) return
    const destDir = dest ?? (side === 'local' ? s.remotePath : s.localPath)
    void startTransfer(sessionId, side, list, destDir)
  }

  const doDelete = async (list: FileEntry[] = selectedEntries): Promise<void> => {
    if (!list.length) return
    if (settings.confirmDelete) {
      const what = list.length === 1 ? `„${list[0].name}“` : `${list.length} Einträge`
      const ok = await confirmDialog(
        'Löschen',
        side === 'local'
          ? `${what} in den Papierkorb verschieben?`
          : `${what} endgültig vom Server löschen? Das kann nicht rückgängig gemacht werden.`,
        side === 'local' ? 'In den Papierkorb' : 'Löschen',
        true
      )
      if (!ok) return
    }
    let deleted = 0
    for (const e of list) {
      const isDir = e.isDir && !e.isSymlink
      try {
        await window.api.fs.remove(target, e.path, isDir)
        deleted++
      } catch (err) {
        // Lokal nie still dauerhaft löschen: erst nachfragen, wenn es keinen Papierkorb gibt
        if (side === 'local' && errMsg(err).startsWith('TRASH_UNAVAILABLE')) {
          const ok = await confirmDialog(
            'Papierkorb nicht verfügbar',
            `„${e.name}“ kann nicht in den Papierkorb verschoben werden. Endgültig löschen? Das kann nicht rückgängig gemacht werden.`,
            'Endgültig löschen',
            true
          )
          if (!ok) continue
          try {
            await window.api.fs.remove(target, e.path, isDir, true)
            deleted++
          } catch (err2) {
            toast('error', `${e.name}: ${errMsg(err2)}`)
          }
          continue
        }
        toast('error', `${e.name}: ${errMsg(err)}`)
      }
    }
    if (deleted === list.length) toast('success', list.length === 1 ? `„${list[0].name}“ gelöscht` : `${list.length} Einträge gelöscht`)
    refresh()
  }

  const doRename = async (e: FileEntry | undefined = selectedEntries[0]): Promise<void> => {
    if (!e) return
    const name = await promptDialog({
      title: 'Umbenennen',
      label: 'Neuer Name',
      initial: e.name,
      confirmText: 'Umbenennen',
      selectBase: !e.isDir
    })
    if (!name || name === e.name) return
    if (/[\\/]/.test(name) || name === '.' || name === '..') return toast('error', 'Ungültiger Name')
    try {
      const dest = joinPath(currentPath, name, sep)
      await window.api.fs.rename(target, e.path, dest)
      pendingSelect.current = dest
      refresh()
    } catch (err) {
      toast('error', errMsg(err))
    }
  }

  const doMkdir = async (): Promise<void> => {
    const name = await promptDialog({ title: 'Neuer Ordner', label: 'Ordnername', confirmText: 'Erstellen' })
    if (!name) return
    if (/[\\/]/.test(name) || name === '.' || name === '..') return toast('error', 'Ungültiger Name')
    try {
      const p = joinPath(currentPath, name, sep)
      await window.api.fs.mkdir(target, p)
      pendingSelect.current = p
      refresh()
    } catch (err) {
      toast('error', errMsg(err))
    }
  }

  const doNewFile = async (): Promise<void> => {
    const name = await promptDialog({ title: 'Neue Datei', label: 'Dateiname', confirmText: 'Erstellen' })
    if (!name) return
    if (/[\\/]/.test(name) || name === '.' || name === '..') return toast('error', 'Ungültiger Name')
    // macOS und Windows unterscheiden lokal nicht zwischen Groß- und Kleinschreibung; der Main-Prozess prüft zusätzlich
    const key = nameKey(target === 'local' && window.api.platform !== 'linux')
    if (listing?.entries.some((e) => key(e.name) === key(name))) return toast('error', 'Ein Eintrag mit diesem Namen existiert bereits')
    try {
      const p = joinPath(currentPath, name, sep)
      await window.api.fs.createFile(target, p)
      pendingSelect.current = p
      refresh()
      openTab(sessionId, { id: newTabId(), kind: 'editor', title: name, target, path: p, dirty: false })
    } catch (err) {
      toast('error', errMsg(err))
    }
  }

  const copyPath = (p: string): void => {
    navigator.clipboard.writeText(p).then(
      () => toast('info', 'Pfad kopiert'),
      () => toast('error', 'Der Pfad konnte nicht in die Zwischenablage kopiert werden')
    )
  }

  const editExternal = async (e: FileEntry): Promise<void> => {
    try {
      if (side === 'local') await window.api.fs.openLocal(e.path)
      else {
        await window.api.edit.open(sessionId, e.path)
        toast('info', `„${e.name}“ geöffnet – Änderungen werden beim Speichern automatisch hochgeladen`)
      }
    } catch (err) {
      toast('error', errMsg(err))
    }
  }

  // Lesezeichen (nur Remote, nur gespeicherte Profile)
  const bookmarks = profile?.bookmarks ?? []
  const isBookmarked = bookmarks.includes(currentPath)
  const saveBookmarks = async (list: string[]): Promise<void> => {
    if (!profile) return
    await window.api.profiles.setBookmarks(profile.id, list)
    await useStore.getState().refreshProfiles()
  }
  const bookmarkMenu = (ev: React.MouseEvent): void => {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect()
    const items: MenuItem[] = [
      {
        label: isBookmarked ? 'Lesezeichen entfernen' : 'Aktuellen Ordner merken',
        icon: isBookmarked ? Star : BookmarkPlus,
        disabled: !profile,
        onClick: () => void saveBookmarks(isBookmarked ? bookmarks.filter((b) => b !== currentPath) : [...bookmarks, currentPath])
      },
      { separator: true },
      ...(bookmarks.length
        ? bookmarks.map((b) => ({ label: b, icon: Bookmark, onClick: () => void go(b) }))
        : [{ label: profile ? 'Keine Lesezeichen' : 'Nur für gespeicherte Verbindungen', disabled: true }])
    ]
    setMenu({ x: r.left, y: r.bottom + 4, items })
  }

  // ---------- Kontextmenü ----------
  const onContext = (ev: React.MouseEvent, e?: FileEntry): void => {
    ev.preventDefault()
    let sel = selectedEntries
    if (e && !selected.has(e.path)) {
      sel = [e]
      setSelected(new Set([e.path]))
      setCursor(entries.indexOf(e))
    }
    const one = sel.length === 1 ? sel[0] : undefined
    const items: MenuItem[] = []
    if (e) {
      if (one) {
        items.push({
          label: one.isDir ? 'Öffnen' : 'Im Editor öffnen',
          icon: one.isDir ? FolderOpen : Edit3,
          hint: 'Enter',
          onClick: () => openEntry(one)
        })
        if (!one.isDir)
          items.push({
            label: side === 'local' ? 'Mit Standard-App öffnen' : 'Extern bearbeiten (Auto-Upload)',
            icon: ExternalLink,
            onClick: () => void editExternal(one)
          })
      }
      items.push({
        label:
          side === 'local'
            ? `Hochladen${sel.length > 1 ? ` (${sel.length})` : ''}`
            : `Herunterladen${sel.length > 1 ? ` (${sel.length})` : ''}`,
        icon: side === 'local' ? Upload : Download,
        hint: 'F5',
        onClick: () => doTransfer(sel)
      })
      items.push({ separator: true })
      items.push({ label: 'Umbenennen', icon: Pencil, hint: 'F2', disabled: !one, onClick: () => void doRename(one) })
      items.push({ label: 'Löschen', icon: Trash2, danger: true, hint: 'Entf', onClick: () => void doDelete(sel) })
      if (side === 'remote')
        items.push({ label: 'Rechte ändern …', icon: Shield, onClick: () => setModal({ kind: 'chmod', sessionId, entries: sel }) })
      items.push({ separator: true })
      if (one) items.push({ label: 'Pfad kopieren', icon: Copy, onClick: () => copyPath(one.path) })
      if (one && side === 'local')
        items.push({
          label: window.api.platform === 'darwin' ? 'Im Finder zeigen' : 'Im Explorer zeigen',
          icon: FolderOpen,
          onClick: () => void window.api.fs.revealLocal(one.path)
        })
      items.push({ separator: true })
    }
    items.push({ label: 'Neuer Ordner', icon: FolderPlus, hint: 'F7', onClick: () => void doMkdir() })
    items.push({ label: 'Neue Datei', icon: FilePlus, onClick: () => void doNewFile() })
    if (!e) {
      const m = window.api.platform === 'darwin' ? '⌘' : 'Strg+'
      items.push({ separator: true })
      items.push({ label: 'Alles auswählen', hint: `${m}A`, disabled: !entries.length, onClick: selectAll })
      items.push({ label: 'Auswahl umkehren', hint: `${m}I`, disabled: !entries.length, onClick: invertSelection })
      items.push({ label: 'Nach Muster auswählen …', hint: '+', disabled: !entries.length, onClick: () => void selectByMask(true) })
      items.push({ label: 'Auswahl aufheben', hint: 'Esc', disabled: !selected.size, onClick: () => setSelected(new Set()) })
      items.push({ separator: true })
    }
    items.push({ label: 'Aktualisieren', icon: RefreshCw, hint: window.api.platform === 'darwin' ? '⌘R' : 'Ctrl+R', onClick: refresh })
    setMenu({ x: ev.clientX, y: ev.clientY, items })
  }

  // ---------- Auswahl & Tastatur ----------
  const selectIndex = (idx: number, mode: 'single' | 'toggle' | 'range', additive = false): void => {
    const e = entries[idx]
    if (!e) return
    if (mode === 'single') {
      setSelected(new Set([e.path]))
      anchor.current = idx
    } else if (mode === 'toggle') {
      setSelected((s) => {
        const n = new Set(s)
        if (n.has(e.path)) n.delete(e.path)
        else n.add(e.path)
        return n
      })
      anchor.current = idx
    } else {
      const a = anchor.current < 0 ? idx : anchor.current
      const [lo, hi] = a < idx ? [a, idx] : [idx, a]
      const paths = entries.slice(lo, hi + 1).map((x) => x.path)
      setSelected((s) => new Set(additive ? [...s, ...paths] : paths))
    }
    setCursor(idx)
    scrollIntoView(idx + offset)
  }

  /** Cursor bewegen, ohne die Auswahl zu verändern (Strg/Alt + Pfeil). */
  const moveCursor = (idx: number): void => {
    const i = Math.max(0, Math.min(entries.length - 1, idx))
    setCursor(i)
    scrollIntoView(i + offset)
  }

  const selectAll = (): void => {
    setSelected(new Set(entries.map((e) => e.path)))
    if (entries.length) anchor.current = 0
  }

  const invertSelection = (): void => setSelected(new Set(entries.filter((e) => !selected.has(e.path)).map((e) => e.path)))

  const selectByMask = async (add: boolean): Promise<void> => {
    const mask = await promptDialog({
      title: add ? 'Nach Muster auswählen' : 'Nach Muster abwählen',
      label: 'Muster, mehrere mit ; trennen (z. B. *.log; backup-*)',
      initial: '*',
      confirmText: add ? 'Auswählen' : 'Abwählen'
    })
    if (!mask) return
    const re = maskToRegExp(mask)
    if (!re) return
    const hits = entries.filter((e) => re.test(e.name)).map((e) => e.path)
    setSelected((s) => {
      const n = new Set(s)
      for (const p of hits) {
        if (add) n.add(p)
        else n.delete(p)
      }
      return n
    })
    toast('info', `${hits.length} ${hits.length === 1 ? 'Eintrag' : 'Einträge'} ${add ? 'ausgewählt' : 'abgewählt'}`)
  }

  /** Auswahlrechteck: Maus in leeren Bereich/Nebenspalten drücken und ziehen. */
  const onRowsMouseDown = (ev: React.MouseEvent<HTMLDivElement>): void => {
    const el = scroller.current
    if (ev.button !== 0 || !el || error) return
    const target = ev.target as HTMLElement
    if (target.closest(NAME_HIT)) return
    const box = el.getBoundingClientRect()
    if (ev.clientX - box.left >= el.clientWidth || ev.clientY - box.top >= el.clientHeight) return // Scrollbalken
    ev.preventDefault()
    root.current?.focus()

    const onRow = !!target.closest('.row-item')
    const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey
    const base = additive ? new Set(selected) : new Set<string>()
    const sx = ev.clientX
    const sy = ev.clientY
    const startX = sx - box.left + el.scrollLeft
    const startY = sy - box.top + el.scrollTop
    let cx = sx
    let cy = sy
    let active = false
    let raf = 0

    const apply = (): void => {
      const b = el.getBoundingClientRect()
      const x = Math.max(0, Math.min(cx - b.left, el.clientWidth)) + el.scrollLeft
      const y = Math.max(0, Math.min(cy - b.top, el.clientHeight)) + el.scrollTop
      setMarquee({ x: Math.min(startX, x), y: Math.min(startY, y), w: Math.abs(x - startX), h: Math.abs(y - startY) })
      const first = Math.max(offset, Math.floor(Math.min(startY, y) / ROW_H))
      const last = Math.min(rowCount - 1, Math.floor(Math.max(startY, y) / ROW_H))
      const next = new Set(base)
      for (let r = first; r <= last; r++) {
        const e = entries[r - offset]
        if (e) next.add(e.path)
      }
      setSelected(next)
      if (last >= first) {
        anchor.current = first - offset
        setCursor(last - offset)
      }
    }

    const tick = (): void => {
      const b = el.getBoundingClientRect()
      const edge = 28
      if (cy < b.top + edge) el.scrollTop -= Math.min(24, (b.top + edge - cy) / 2 + 2)
      else if (cy > b.bottom - edge) el.scrollTop += Math.min(24, (cy - (b.bottom - edge)) / 2 + 2)
      apply()
      raf = requestAnimationFrame(tick)
    }
    const move = (e: MouseEvent): void => {
      cx = e.clientX
      cy = e.clientY
      if (!active && Math.hypot(cx - sx, cy - sy) > 4) {
        active = true
        raf = requestAnimationFrame(tick)
      }
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      cancelAnimationFrame(raf)
      marqueeCleanup.current = null
      setMarquee(null)
      // Klick auf leere Fläche hebt die Auswahl auf (Klick auf eine Zeile regelt deren onClick)
      if (!active && !additive && !onRow) setSelected(new Set())
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    marqueeCleanup.current = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      cancelAnimationFrame(raf)
    }
  }

  const onKeyDown = (ev: React.KeyboardEvent): void => {
    const tag = (ev.target as HTMLElement).tagName
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
    // Enter/Leertaste auf einer fokussierten Schaltfläche löst die Schaltfläche aus, nicht die Zeilenaktion
    if (tag === 'BUTTON' && (ev.key === 'Enter' || ev.key === ' ')) return
    const mod = ev.metaKey || ev.ctrlKey
    switch (ev.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        ev.preventDefault()
        const next = Math.max(
          0,
          Math.min(
            entries.length - 1,
            (cursor < 0 ? (ev.key === 'ArrowDown' ? -1 : entries.length) : cursor) + (ev.key === 'ArrowDown' ? 1 : -1)
          )
        )
        if (ev.ctrlKey || ev.altKey) moveCursor(next)
        else selectIndex(next, ev.shiftKey ? 'range' : 'single')
        break
      }
      case 'PageDown':
      case 'PageUp': {
        ev.preventDefault()
        const step = Math.max(1, Math.floor(viewH / ROW_H) - 1) * (ev.key === 'PageDown' ? 1 : -1)
        const next = Math.max(0, Math.min(entries.length - 1, Math.max(cursor, 0) + step))
        selectIndex(next, ev.shiftKey ? 'range' : 'single')
        break
      }
      case 'Home':
      case 'End':
        ev.preventDefault()
        selectIndex(ev.key === 'Home' ? 0 : entries.length - 1, ev.shiftKey ? 'range' : 'single')
        break
      case ' ':
        // Leertaste: Eintrag unter dem Cursor an-/abwählen
        ev.preventDefault()
        if (entries.length) selectIndex(Math.max(0, cursor), 'toggle')
        break
      case 'Insert':
        // wie WinSCP: an-/abwählen und eine Zeile weiter
        ev.preventDefault()
        if (entries.length) {
          const i = Math.max(0, cursor)
          selectIndex(i, 'toggle')
          moveCursor(i + 1)
        }
        break
      case 'Enter':
        if (selectedEntries.length === 1) openEntry(selectedEntries[0])
        break
      case 'Backspace':
        ev.preventDefault()
        goUp()
        break
      case 'ArrowLeft':
        if (ev.altKey || ev.metaKey) goBack()
        break
      case 'ArrowRight':
        if (ev.altKey || ev.metaKey) goForward()
        break
      case 'F2':
        void doRename()
        break
      case 'F5':
        ev.preventDefault()
        doTransfer()
        break
      case 'F7':
        void doMkdir()
        break
      case 'F8':
      case 'Delete':
        void doDelete()
        break
      case 'Escape':
        setSelected(new Set())
        setFilter('')
        break
      default:
        if (mod && ev.key.toLowerCase() === 'a') {
          ev.preventDefault()
          selectAll()
        } else if (mod && ev.key.toLowerCase() === 'i') {
          ev.preventDefault()
          invertSelection()
        } else if (!mod && ev.key === '*') {
          ev.preventDefault()
          invertSelection()
        } else if (!mod && (ev.key === '+' || ev.key === '-')) {
          ev.preventDefault() // sonst landet das Zeichen im autofokussierten Dialogfeld
          void selectByMask(ev.key === '+')
        } else if (mod && ev.key.toLowerCase() === 'r') {
          ev.preventDefault()
          refresh()
        } else if (mod && ev.key.toLowerCase() === 'l') {
          ev.preventDefault()
          setEditingPath(currentPath)
        }
    }
  }

  // ---------- Drag & Drop ----------
  const onDragStart = (ev: React.DragEvent, e: FileEntry): void => {
    let list = selectedEntries
    if (!selected.has(e.path)) {
      list = [e]
      setSelected(new Set([e.path]))
    }
    const payload: DragPayload = { sessionId, side, entries: list.map((x) => ({ name: x.name, path: x.path })) }
    ev.dataTransfer.setData('application/x-sshore', JSON.stringify(payload))
    // Während des Ziehens sind die Daten nicht lesbar, nur die Typen: Herkunft darüber kenntlich machen
    ev.dataTransfer.setData(`application/x-sshore-session-${sessionId}`, '1')
    ev.dataTransfer.setData(`application/x-sshore-side-${side}`, '1')
    ev.dataTransfer.effectAllowed = 'copy'
  }

  const acceptsDrop = (ev: React.DragEvent): boolean => {
    const types = ev.dataTransfer.types
    // Interne Drags nur aus dem anderen Pane derselben Verbindung (onDrop verwirft alles andere)
    if (types.includes('application/x-sshore'))
      return types.includes(`application/x-sshore-session-${sessionId}`) && !types.includes(`application/x-sshore-side-${side}`)
    return side === 'remote' && types.includes('Files')
  }

  const onDrop = (ev: React.DragEvent, destDir: string): void => {
    ev.preventDefault()
    setDropHover(null)
    const raw = ev.dataTransfer.getData('application/x-sshore')
    if (raw) {
      let p: DragPayload | null = null
      try {
        p = JSON.parse(raw) as DragPayload
      } catch {
        /* fremde oder beschädigte Drag-Daten ignorieren */
      }
      if (p && p.sessionId === sessionId && p.side !== side && Array.isArray(p.entries))
        void startTransfer(sessionId, p.side, p.entries, destDir)
      return
    }
    if (side === 'remote' && ev.dataTransfer.files.length) {
      const paths = [...ev.dataTransfer.files].map((f) => window.api.app.pathForFile(f)).filter(Boolean)
      void startTransfer(
        sessionId,
        'local',
        paths.map((p) => ({ name: baseName(p), path: p })),
        destDir
      )
    }
  }

  // ---------- Rendering ----------
  const crumbs = splitPath(currentPath, sep)
  const toggleSort = (key: SortKey): void => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: 1 }))
  const sortMark = (k: SortKey): React.JSX.Element =>
    sort.key === k ? sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} /> : <ArrowUpDown size={11} className="faint" />

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 6)
  const end = Math.min(rowCount, Math.ceil((scrollTop + viewH) / ROW_H) + 6)
  const visible: number[] = []
  for (let i = start; i < end; i++) visible.push(i)

  const showMode = side === 'remote'
  const title = side === 'local' ? 'Lokal' : (session?.info.name ?? 'Remote')

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Container für Tastaturnavigation, Drag & Drop und Kontextmenü der Dateiliste
    <div
      ref={root}
      className={`pane ${side} ${dropHover === '__pane' ? 'drop' : ''}`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: der Bereich muss fokussierbar sein, damit die Tastaturbedienung (Pfeile, F2, Entf …) funktioniert
      tabIndex={0}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (acceptsDrop(e)) {
          e.preventDefault()
          setDropHover('__pane')
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropHover(null)
      }}
      onDrop={(e) => onDrop(e, currentPath)}
    >
      <div className="pane-nav">
        <span className={`pane-badge ${side}`}>{title}</span>
        <button type="button" className="icon-btn" onClick={goBack} disabled={history.index <= 0} title="Zurück">
          <ArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={goForward}
          disabled={history.index >= history.stack.length - 1}
          title="Vorwärts"
        >
          <ArrowRight size={15} />
        </button>
        <button type="button" className="icon-btn" onClick={goUp} disabled={!listing?.parent} title="Ordner hoch (Rücktaste)">
          <ArrowUp size={15} />
        </button>
        {drives.length > 0 && (
          <select
            className="drive-select"
            value={drives.find((d) => currentPath.toUpperCase().startsWith(d.toUpperCase())) ?? ''}
            onChange={(e) => void go(e.target.value)}
          >
            {drives.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
        {editingPath !== null ? (
          <form
            className="pathbar editing"
            onSubmit={async (e) => {
              e.preventDefault()
              const p = editingPath
              setEditingPath(null)
              if (p.trim() && p !== currentPath && !(await go(p.trim()))) toast('error', 'Pfad nicht erreichbar')
            }}
          >
            <input
              // biome-ignore lint/a11y/noAutofocus: Inline-Bearbeitung des Pfads – das Feld soll sofort Eingaben annehmen
              autoFocus
              className="path-input"
              value={editingPath}
              spellCheck={false}
              onChange={(e) => setEditingPath(e.target.value)}
              onBlur={() => setEditingPath(null)}
              onKeyDown={(e) => e.key === 'Escape' && setEditingPath(null)}
            />
          </form>
        ) : (
          // biome-ignore lint/a11y/noStaticElementInteractions: Klick auf freie Fläche der Pfadleiste ist eine Mausabkürzung – per Tastatur öffnet Strg/⌘+L die Bearbeitung, die Teilpfade sind Buttons
          // biome-ignore lint/a11y/useKeyWithClickEvents: siehe oben
          <div
            ref={pathbar}
            className="pathbar"
            onClick={(e) => e.target === e.currentTarget && setEditingPath(currentPath)}
            title="Klicken zum Bearbeiten"
          >
            {crumbs.map((c, i) => (
              <span key={c.path} className="crumb-wrap">
                {i > 0 && <ChevronRight size={12} className="faint" />}
                <button type="button" className={`crumb ${i === crumbs.length - 1 ? 'last' : ''}`} onClick={() => void go(c.path)}>
                  {c.name}
                </button>
              </span>
            ))}
          </div>
        )}
        {loading && <Spinner size={14} />}
      </div>

      <div className="pane-tools">
        <button type="button" className="icon-btn" title="Aktualisieren (Strg/⌘+R)" onClick={refresh}>
          <RefreshCw size={15} />
        </button>
        <button type="button" className="icon-btn" title="Neuer Ordner (F7)" onClick={() => void doMkdir()}>
          <FolderPlus size={15} />
        </button>
        <button type="button" className="icon-btn" title="Neue Datei" onClick={() => void doNewFile()}>
          <FilePlus size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Umbenennen (F2)"
          disabled={selectedEntries.length !== 1}
          onClick={() => void doRename()}
        >
          <Pencil size={15} />
        </button>
        <button
          type="button"
          className="icon-btn danger"
          title="Löschen (Entf)"
          disabled={!selectedEntries.length}
          onClick={() => void doDelete()}
        >
          <Trash2 size={15} />
        </button>
        <span className="tool-sep" />
        <button type="button" className="btn sm accent-soft" disabled={!selectedEntries.length} onClick={() => doTransfer()} title="F5">
          {side === 'local' ? (
            <>
              <Upload size={14} /> Hochladen
            </>
          ) : (
            <>
              <Download size={14} /> Herunterladen
            </>
          )}
        </button>
        <div className="grow" />
        <div className="filter">
          <Search size={13} />
          <input placeholder="Filtern" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {filter && (
            <button type="button" className="icon-btn tiny" onClick={() => setFilter('')}>
              <X size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          className={`icon-btn ${showHidden ? 'on' : ''}`}
          title={showHidden ? 'Versteckte Dateien ausblenden' : 'Versteckte Dateien anzeigen'}
          onClick={() => setShowHidden((v) => !v)}
        >
          {showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
        {side === 'remote' && (
          <>
            <button type="button" className={`icon-btn ${isBookmarked ? 'on' : ''}`} title="Lesezeichen" onClick={bookmarkMenu}>
              <Bookmark size={15} fill={isBookmarked ? 'currentColor' : 'none'} />
            </button>
            <button type="button" className="icon-btn" title="Ordner synchronisieren" onClick={() => setModal({ kind: 'sync', sessionId })}>
              <FolderSync size={15} />
            </button>
          </>
        )}
      </div>

      <div className={`table-head ${showMode ? 'with-mode' : ''}`}>
        <button type="button" onClick={() => toggleSort('name')}>
          Name {sortMark('name')}
        </button>
        <button type="button" className="r" onClick={() => toggleSort('size')}>
          Größe {sortMark('size')}
        </button>
        <button type="button" onClick={() => toggleSort('mtime')}>
          Geändert {sortMark('mtime')}
        </button>
        {showMode && (
          <button type="button" onClick={() => toggleSort('mode')}>
            Rechte {sortMark('mode')}
          </button>
        )}
      </div>

      <div
        className="rows"
        role="listbox"
        aria-multiselectable="true"
        aria-label={title}
        ref={scroller}
        onMouseDown={onRowsMouseDown}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onContextMenu={(e) =>
          e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('rows-inner') ? onContext(e) : undefined
        }
      >
        {error ? (
          <div className="pane-error">
            <p>{error}</p>
            <div className="row gap">
              <button type="button" className="btn sm" onClick={refresh}>
                Erneut versuchen
              </button>
              {listing?.parent && (
                <button type="button" className="btn sm" onClick={goUp}>
                  Ordner hoch
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="rows-inner" style={{ height: rowCount * ROW_H }}>
            {visible.map((ri) => {
              const style = { top: ri * ROW_H, height: ROW_H }
              if (hasUp && ri === 0) {
                return (
                  // biome-ignore lint/a11y/noStaticElementInteractions: Drop-Ziel; per Tastatur erreichbar über Backspace/Alt+Pfeil hoch im Pane
                  <div
                    key="__up"
                    className={`row-item up ${showMode ? 'with-mode' : ''} ${dropHover === '__up' ? 'drop-target' : ''}`}
                    style={style}
                    onDoubleClick={goUp}
                    onDragOver={(e) => {
                      if (acceptsDrop(e)) {
                        e.preventDefault()
                        e.stopPropagation()
                        setDropHover('__up')
                      }
                    }}
                    onDragLeave={() => setDropHover(null)}
                    onDrop={(e) => {
                      e.stopPropagation()
                      if (listing?.parent) onDrop(e, listing.parent)
                    }}
                  >
                    <div className="cell name">
                      <CornerLeftUp size={16} className="ic-folder" />
                      <span>..</span>
                    </div>
                  </div>
                )
              }
              const idx = ri - offset
              const e = entries[idx]
              if (!e) return null
              const { Icon, cls } = iconFor(e.name, e.isDir, e.isSymlink)
              const sel = selected.has(e.path)
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: Auswahl und Öffnen per Tastatur laufen über den Handler des Panes (Pfeile, Enter, Leertaste)
                <div
                  key={e.path}
                  role="option"
                  aria-selected={sel}
                  tabIndex={-1}
                  className={`row-item ${showMode ? 'with-mode' : ''} ${sel ? 'sel' : ''} ${cursor === idx ? 'cur' : ''} ${dropHover === e.path ? 'drop-target' : ''}`}
                  style={style}
                  // draggable nur, wenn auf Icon/Name gedrückt wird; sonst startet ein Auswahlrechteck
                  onMouseDown={(ev) => {
                    ;(ev.currentTarget as HTMLElement).draggable = !!(ev.target as HTMLElement).closest(NAME_HIT)
                  }}
                  onDragStart={(ev) => onDragStart(ev, e)}
                  onClick={(ev) =>
                    selectIndex(
                      idx,
                      ev.shiftKey ? 'range' : ev.metaKey || ev.ctrlKey ? 'toggle' : 'single',
                      ev.shiftKey && (ev.metaKey || ev.ctrlKey)
                    )
                  }
                  onDoubleClick={() => openEntry(e)}
                  onContextMenu={(ev) => {
                    ev.stopPropagation()
                    onContext(ev, e)
                  }}
                  onDragOver={(ev) => {
                    if (e.isDir && acceptsDrop(ev)) {
                      ev.preventDefault()
                      ev.stopPropagation()
                      setDropHover(e.path)
                    }
                  }}
                  onDragLeave={() => setDropHover((h) => (h === e.path ? null : h))}
                  onDrop={(ev) => {
                    if (e.isDir) {
                      ev.stopPropagation()
                      onDrop(ev, e.path)
                    }
                  }}
                >
                  <div className="cell name">
                    <Icon size={16} className={cls} />
                    <span className="fname">{e.name}</span>
                    {e.isSymlink && <span className="tag">Link</span>}
                  </div>
                  <div className="cell r muted">{e.isDir ? '' : formatSize(e.size)}</div>
                  <div className="cell muted">{formatDate(e.mtime)}</div>
                  {showMode && <div className="cell mono muted">{modeString(e.mode, e.isDir)}</div>}
                </div>
              )
            })}
            {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
            {!loading && !error && entries.length === 0 && (
              <div className="empty-folder">{filter ? 'Keine Treffer' : 'Dieser Ordner ist leer'}</div>
            )}
          </div>
        )}
      </div>

      <div className="pane-status">
        <span>
          {entries.length} {entries.length === 1 ? 'Eintrag' : 'Einträge'}
        </span>
        {selectedEntries.length > 0 && (
          <span className="accent-text">
            {selectedEntries.length} ausgewählt{selectedSize ? ` · ${formatSize(selectedSize)}` : ''}
          </span>
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
