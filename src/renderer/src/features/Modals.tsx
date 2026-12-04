import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  FolderPlus,
  FolderSync,
  Monitor,
  Moon,
  Settings as SettingsIcon,
  Shield,
  Sun,
  Trash2
} from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import type { SyncAction, SyncDirection, SyncOptions } from '@shared/types'
import { Modal, Spinner, Switch } from '../components/ui'
import { confirmDialog, useStore } from '../store'
import { errMsg, formatSize } from '../utils'

// ---------------------------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------------------------
export const ACCENTS = ['#6d7cff', '#3b9cff', '#19c3a6', '#4cc16b', '#f5a524', '#ff6b6b', '#ff5c8a', '#a56bff']

export function SettingsModal(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const close = (): void => useStore.getState().setModal(null)
  return (
    <Modal
      title="Einstellungen"
      icon={SettingsIcon}
      onClose={close}
      width={500}
      footer={
        <button type="button" className="btn primary" onClick={close}>
          Fertig
        </button>
      }
    >
      <div className="settings">
        <div className="set-row">
          <div>
            <div className="set-title">Erscheinungsbild</div>
            <div className="set-sub">Hell, dunkel oder dem System folgen</div>
          </div>
          <div className="segmented compact">
            {(
              [
                ['system', 'System', Monitor],
                ['light', 'Hell', Sun],
                ['dark', 'Dunkel', Moon]
              ] as const
            ).map(([v, l, I]) => (
              <button type="button" key={v} className={settings.theme === v ? 'on' : ''} onClick={() => void update({ theme: v })}>
                <I size={14} /> {l}
              </button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">Akzentfarbe</div>
          </div>
          <div className="swatches">
            {ACCENTS.map((c) => (
              <button
                type="button"
                key={c}
                className={`swatch ${settings.accent === c ? 'on' : ''}`}
                style={{ background: c }}
                onClick={() => void update({ accent: c })}
                aria-label={c}
              />
            ))}
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">Parallele Übertragungen</div>
            <div className="set-sub">Gleichzeitige Dateien pro Verbindung</div>
          </div>
          <div className="stepper">
            <button type="button" className="icon-btn" onClick={() => void update({ concurrency: Math.max(1, settings.concurrency - 1) })}>
              −
            </button>
            <span>{settings.concurrency}</span>
            <button type="button" className="icon-btn" onClick={() => void update({ concurrency: Math.min(8, settings.concurrency + 1) })}>
              +
            </button>
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">Editor-Schriftgröße</div>
          </div>
          <div className="stepper">
            <button
              type="button"
              className="icon-btn"
              onClick={() => void update({ editorFontSize: Math.max(10, settings.editorFontSize - 1) })}
            >
              −
            </button>
            <span>{settings.editorFontSize}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void update({ editorFontSize: Math.min(24, settings.editorFontSize + 1) })}
            >
              +
            </button>
          </div>
        </div>
        <Switch
          label="Versteckte Dateien standardmäßig anzeigen"
          checked={settings.showHidden}
          onChange={(v) => void update({ showHidden: v })}
        />
        <Switch label="Vor dem Löschen nachfragen" checked={settings.confirmDelete} onChange={(v) => void update({ confirmDelete: v })} />
        <p className="set-foot">
          Sshore {__APP_VERSION__} · Passwörter werden ausschließlich verschlüsselt im System-Schlüsselbund abgelegt.
        </p>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------------------------------------
// Rechte (chmod)
// ---------------------------------------------------------------------------------------------
export function ChmodModal({
  sessionId,
  entries
}: {
  sessionId: string
  entries: { name: string; path: string; isDir: boolean; mode?: number }[]
}): React.JSX.Element {
  const uid = useId()
  // Sonderbits (setuid/setgid/sticky) bleiben erhalten
  const [mode, setMode] = useState((entries[0]?.mode ?? 0o644) & 0o7777)
  // Text im Oktalfeld während der Eingabe (null = aus den Rechten abgeleitet); sonst ließe sich das Feld nicht leeren
  const [octalText, setOctalText] = useState<string | null>(null)
  const [recursive, setRecursive] = useState(false)
  const [busy, setBusy] = useState(false)
  const { toast, bump, setModal } = useStore.getState()
  const hasDir = entries.some((e) => e.isDir)
  const close = (): void => setModal(null)

  const bit = (b: number): boolean => (mode & b) !== 0
  const toggle = (b: number): void => {
    setOctalText(null)
    setMode((m) => m ^ b)
  }
  const rows: [string, number][] = [
    ['Besitzer', 0o100],
    ['Gruppe', 0o010],
    ['Andere', 0o001]
  ]

  const apply = async (): Promise<void> => {
    setBusy(true)
    try {
      for (const e of entries) await window.api.fs.chmod(sessionId, e.path, mode, recursive && e.isDir)
      toast('success', 'Rechte geändert')
      bump(sessionId)
      close()
    } catch (e) {
      toast('error', errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Rechte ändern"
      icon={Shield}
      onClose={close}
      width={420}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close}>
            Abbrechen
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} Anwenden
          </button>
        </>
      }
    >
      <p className="dialog-text">{entries.length === 1 ? entries[0].name : `${entries.length} Einträge`}</p>
      <div className="perm-grid">
        <div className="perm-row head">
          <span />
          <span className="ph">Lesen</span>
          <span className="ph">Schreiben</span>
          <span className="ph">Ausführen</span>
        </div>
        {rows.map(([label, x]) => (
          <div key={label} className="perm-row">
            <span className="pl">{label}</span>
            {[4, 2, 1].map((p) => (
              <input key={p} type="checkbox" checked={bit(x * p)} onChange={() => toggle(x * p)} />
            ))}
          </div>
        ))}
      </div>
      <div className="field" style={{ marginTop: 14 }}>
        <label htmlFor={`${uid}-octal`}>Oktal</label>
        <input
          id={`${uid}-octal`}
          className="input mono"
          style={{ width: 90 }}
          maxLength={4}
          value={octalText ?? mode.toString(8).padStart(3, '0')}
          onChange={(e) => {
            const v = e.target.value
            if (!/^[0-7]{0,4}$/.test(v)) return
            setOctalText(v)
            if (v) setMode(parseInt(v, 8))
          }}
          onBlur={() => setOctalText(null)}
        />
      </div>
      {entries.length > 1 && <p className="dialog-text muted">Die Rechte werden für alle ausgewählten Einträge gesetzt.</p>}
      {hasDir && <Switch label="Rekursiv auf Unterordner anwenden" checked={recursive} onChange={setRecursive} />}
      {hasDir && recursive && (
        <p className="dialog-text muted">
          Ordner erhalten zusätzlich das Ausführen-Recht, wo Lesen erlaubt ist. Symbolische Links werden übersprungen.
        </p>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------------------------------------
// Synchronisation
// ---------------------------------------------------------------------------------------------
const typeMeta: Record<SyncAction['type'], { label: string; Icon: typeof Trash2; cls: string }> = {
  upload: { label: 'Hochladen', Icon: ArrowUpFromLine, cls: 'ok' },
  download: { label: 'Herunterladen', Icon: ArrowDownToLine, cls: 'ok' },
  mkdirLocal: { label: 'Ordner (lokal)', Icon: FolderPlus, cls: 'muted' },
  mkdirRemote: { label: 'Ordner (Server)', Icon: FolderPlus, cls: 'muted' },
  deleteLocal: { label: 'Lokal löschen', Icon: Trash2, cls: 'err' },
  deleteRemote: { label: 'Auf Server löschen', Icon: Trash2, cls: 'err' },
  conflict: { label: 'Konflikt', Icon: AlertTriangle, cls: 'caution' }
}

export function SyncModal({ sessionId }: { sessionId: string }): React.JSX.Element {
  const uid = useId()
  const session = useStore((s) => s.sessions[sessionId])
  const { toast, setModal, bump } = useStore.getState()
  const [localDir, setLocalDir] = useState(session?.localPath ?? '')
  const [remoteDir, setRemoteDir] = useState(session?.remotePath ?? '')
  const [direction, setDirection] = useState<SyncDirection>('toRemote')
  const [del, setDel] = useState(false)
  const [actions, setActions] = useState<SyncAction[] | null>(null)
  /** Die Optionen, mit denen `actions` berechnet wurden: Ausgeführt wird genau das, was angezeigt wird. */
  const [compared, setCompared] = useState<SyncOptions | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'compare' | 'run' | null>(null)
  const [error, setError] = useState('')
  const close = (): void => setModal(null)
  const opts: SyncOptions = { sessionId, localDir, remoteDir, direction, deleteExtraneous: del }
  const latestOpts = useRef(opts)
  latestOpts.current = opts
  const sameOpts = (a: SyncOptions, b: SyncOptions): boolean =>
    a.localDir === b.localDir && a.remoteDir === b.remoteDir && a.direction === b.direction && a.deleteExtraneous === b.deleteExtraneous
  // Konflikte sind nur ein Hinweis und nicht auswählbar
  const selectable = (actions ?? []).filter((a) => a.type !== 'conflict')

  const counts = useMemo(() => {
    const c: Partial<Record<SyncAction['type'], number>> = {}
    for (const a of actions ?? []) if (selected.has(a.id)) c[a.type] = (c[a.type] ?? 0) + 1
    return c
  }, [actions, selected])
  const bytes = (actions ?? [])
    .filter((a) => selected.has(a.id) && (a.type === 'upload' || a.type === 'download'))
    .reduce((n, a) => n + a.size, 0)

  const compare = async (): Promise<void> => {
    const used = opts
    setBusy('compare')
    setError('')
    setActions(null)
    setCompared(null)
    try {
      const a = await window.api.sync.compare(used)
      // Wurde währenddessen etwas geändert, gilt das Ergebnis nicht mehr für das, was im Dialog steht
      if (!sameOpts(used, latestOpts.current)) return
      setActions(a)
      setCompared(used)
      // Konflikte werden nicht automatisch aufgelöst, sie sind nur ein Hinweis
      setSelected(new Set(a.filter((x) => x.type !== 'conflict').map((x) => x.id)))
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  const run = async (): Promise<void> => {
    if (!actions || !compared) return
    const deletes = (counts.deleteLocal ?? 0) + (counts.deleteRemote ?? 0)
    if (deletes > 0) {
      const where = [
        counts.deleteRemote ? `${counts.deleteRemote} auf dem Server (endgültig)` : '',
        counts.deleteLocal ? `${counts.deleteLocal} lokal (Papierkorb)` : ''
      ]
        .filter(Boolean)
        .join(' und ')
      const ok = await confirmDialog('Löschen bestätigen', `Die Synchronisation löscht ${where}. Fortfahren?`, 'Synchronisieren', true)
      if (!ok) return
    }
    setBusy('run')
    try {
      const { errors } = await window.api.sync.execute(
        compared,
        actions.filter((a) => selected.has(a.id))
      )
      if (errors.length) toast('error', `${errors.length} Fehler: ${errors[0]}`)
      else toast('info', 'Synchronisation gestartet')
      bump(sessionId)
      close()
    } catch (e) {
      setError(errMsg(e))
      setBusy(null)
    }
  }

  return (
    <Modal
      title="Ordner synchronisieren"
      icon={FolderSync}
      onClose={close}
      width={720}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close}>
            Abbrechen
          </button>
          <button type="button" className="btn" disabled={!!busy || !localDir || !remoteDir} onClick={() => void compare()}>
            {busy === 'compare' ? <Spinner /> : null} Vergleichen
          </button>
          <button type="button" className="btn primary" disabled={!!busy || !actions || selected.size === 0} onClick={() => void run()}>
            {busy === 'run' ? <Spinner /> : null} Synchronisieren ({selected.size})
          </button>
        </>
      }
    >
      <div className="sync-paths">
        <div className="field">
          <label htmlFor={`${uid}-local`}>Lokaler Ordner</label>
          <input
            id={`${uid}-local`}
            className="input"
            value={localDir}
            onChange={(e) => {
              setLocalDir(e.target.value)
              setActions(null)
              setCompared(null)
            }}
            spellCheck={false}
          />
        </div>
        <ArrowLeftRight size={16} className="faint sync-arrow" />
        <div className="field">
          <label htmlFor={`${uid}-remote`}>Ordner auf dem Server</label>
          <input
            id={`${uid}-remote`}
            className="input"
            value={remoteDir}
            onChange={(e) => {
              setRemoteDir(e.target.value)
              setActions(null)
              setCompared(null)
            }}
            spellCheck={false}
          />
        </div>
      </div>
      <div className="segmented" style={{ margin: '14px 0 4px' }}>
        {(
          [
            ['toRemote', 'Lokal → Server', ArrowUpFromLine],
            ['toLocal', 'Server → Lokal', ArrowDownToLine],
            ['both', 'Beidseitig (Neueres gewinnt)', ArrowLeftRight]
          ] as const
        ).map(([v, l, I]) => (
          <button
            type="button"
            key={v}
            className={direction === v ? 'on' : ''}
            onClick={() => {
              setDirection(v)
              setActions(null)
              setCompared(null)
            }}
          >
            <I size={14} /> {l}
          </button>
        ))}
      </div>
      {direction !== 'both' && (
        <Switch
          label={
            direction === 'toRemote'
              ? 'Dateien auf dem Server löschen, die lokal nicht existieren'
              : 'Lokale Dateien löschen, die auf dem Server nicht existieren'
          }
          checked={del}
          onChange={(v) => {
            setDel(v)
            setActions(null)
            setCompared(null)
          }}
        />
      )}
      {error && <div className="form-error">{error}</div>}
      {actions && (
        <div className="sync-result">
          {actions.length === 0 ? (
            <div className="sync-empty">Beide Ordner sind identisch – nichts zu tun.</div>
          ) : (
            <>
              <div className="sync-summary">
                {(Object.keys(counts) as SyncAction['type'][]).map((t) => (
                  <span key={t} className={`chip ${typeMeta[t].cls}`}>
                    {counts[t]} × {typeMeta[t].label}
                  </span>
                ))}
                {bytes > 0 && <span className="chip">{formatSize(bytes)}</span>}
                <div className="grow" />
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={!selectable.length}
                  onClick={() =>
                    setSelected(selectable.every((a) => selected.has(a.id)) ? new Set() : new Set(selectable.map((a) => a.id)))
                  }
                >
                  {selectable.length > 0 && selectable.every((a) => selected.has(a.id)) ? 'Keine' : 'Alle'} auswählen
                </button>
              </div>
              <div className="sync-list">
                {actions.map((a) => {
                  const m = typeMeta[a.type]
                  return (
                    <label key={a.id} className={`sync-row ${selected.has(a.id) ? '' : 'off'}`}>
                      <input
                        type="checkbox"
                        checked={selected.has(a.id)}
                        disabled={a.type === 'conflict'}
                        onChange={() =>
                          setSelected((s) => {
                            const n = new Set(s)
                            if (n.has(a.id)) n.delete(a.id)
                            else n.add(a.id)
                            return n
                          })
                        }
                      />
                      <m.Icon size={14} className={m.cls} />
                      <span className="sync-rel" title={a.rel}>
                        {a.rel}
                      </span>
                      <span className="muted sync-reason">{a.reason}</span>
                      <span className="muted sync-size">{a.isDir ? '' : formatSize(a.size)}</span>
                    </label>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
