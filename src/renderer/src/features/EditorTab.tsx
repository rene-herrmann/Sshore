import { AlertTriangle, Download, ExternalLink, Save, WrapText } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '../components/ui'
import { chooseDialog, useStore } from '../store'
import { startTransfer } from './transferActions'
import { errMsg, formatSize } from '../utils'

type Mon = typeof import('../monacoSetup')
type Editor = import('monaco-editor').editor.IStandaloneCodeEditor
type Model = import('monaco-editor').editor.ITextModel

interface Props {
  sessionId: string
  tabId: string
  target: string
  path: string
  name: string
  visible: boolean
  dark: boolean
}

const ERROR_TITLES: Record<string, string> = {
  BINARY: 'Binärdatei',
  TOO_LARGE: 'Datei zu groß für den Editor',
  NOT_UTF8: 'Kodierung nicht unterstützt'
}
const ERROR_TEXTS: Record<string, string> = {
  BINARY: 'Diese Datei enthält keinen lesbaren Text.',
  TOO_LARGE: 'Der Editor öffnet Dateien bis 5 MB.',
  NOT_UTF8: 'Die Datei ist nicht UTF-8-kodiert. Der Editor würde sie beim Speichern beschädigen – bitte extern öffnen.'
}

export function EditorTab({ sessionId, tabId, target, path, name, visible, dark }: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const modelRef = useRef<Model | null>(null)
  const monRef = useRef<Mon | null>(null)
  const savedVersion = useRef(0)
  /** Sofort wirksame Sperre gegen paralleles Speichern (der State `saving` wirkt erst nach dem nächsten Rendern). */
  const savingRef = useRef(false)
  /** Zuletzt gemeldeter Zustand: der Store wird nur bei einer Änderung benachrichtigt, nicht bei jedem Tastendruck. */
  const reportedDirty = useRef(false)
  const mtime = useRef<number | undefined>(undefined)
  const saveRef = useRef<() => void>(() => undefined)
  const settings = useStore((s) => s.settings)
  const { patchTab, toast, bump } = useStore.getState()

  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pos, setPos] = useState({ line: 1, col: 1 })
  const [lang, setLang] = useState('plaintext')
  const [wrap, setWrap] = useState(false)
  const [size, setSize] = useState(0)

  // Laden + Editor erzeugen
  // biome-ignore lint/correctness/useExhaustiveDependencies: Editor wird nur pro Datei erzeugt; Theme, Schrift und Umbruch werden in eigenen Effekten nachgeführt
  useEffect(() => {
    let disposed = false
    ;(async () => {
      try {
        const [file, mon] = await Promise.all([window.api.fs.readText(target, path), import('../monacoSetup')])
        if (disposed || !host.current) return
        monRef.current = mon
        mtime.current = file.mtime
        setSize(file.size)
        const language = mon.languageFor(name)
        setLang(language)
        const model = mon.monaco.editor.createModel(file.content, language)
        modelRef.current = model
        savedVersion.current = model.getAlternativeVersionId()
        reportedDirty.current = false
        setDirty(false)
        const editor = mon.monaco.editor.create(host.current, {
          model,
          theme: dark ? 'sshore-dark' : 'sshore-light',
          automaticLayout: true,
          fontSize: settings.editorFontSize,
          fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace",
          minimap: { enabled: true, scale: 1 },
          scrollBeyondLastLine: false,
          smoothScrolling: true,
          renderWhitespace: 'selection',
          padding: { top: 12, bottom: 12 },
          cursorBlinking: 'smooth',
          roundedSelection: true
        })
        editorRef.current = editor
        editor.addCommand(mon.monaco.KeyMod.CtrlCmd | mon.monaco.KeyCode.KeyS, () => saveRef.current())
        editor.onDidChangeCursorPosition((e) => setPos({ line: e.position.lineNumber, col: e.position.column }))
        editor.onDidChangeModelContent(() => {
          const isDirty = model.getAlternativeVersionId() !== savedVersion.current
          if (isDirty === reportedDirty.current) return
          reportedDirty.current = isDirty
          setDirty(isDirty)
          patchTab(sessionId, tabId, { dirty: isDirty })
        })
        setState('ready')
      } catch (e) {
        if (disposed) return
        const m = errMsg(e)
        setError({ code: m === 'BINARY' || m === 'TOO_LARGE' || m === 'NOT_UTF8' ? m : 'ERR', message: m })
        setState('error')
      }
    })()
    return () => {
      disposed = true
      editorRef.current?.dispose()
      modelRef.current?.dispose()
      editorRef.current = null
      modelRef.current = null
    }
  }, [target, path])

  // Theme / Schrift / Umbruch
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` löst die Anwendung aus, sobald der Editor geladen ist (Refs sind erst dann gesetzt)
  useEffect(() => {
    monRef.current?.monaco.editor.setTheme(dark ? 'sshore-dark' : 'sshore-light')
  }, [dark, state])
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` löst die Anwendung aus, sobald der Editor geladen ist
  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize: settings.editorFontSize, wordWrap: wrap ? 'on' : 'off' })
  }, [settings.editorFontSize, wrap, state])
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` löst den Fokus aus, sobald der Editor geladen ist
  useEffect(() => {
    if (visible) editorRef.current?.focus()
  }, [visible, state])

  const save = async (): Promise<void> => {
    const model = modelRef.current
    if (!model || savingRef.current) return
    // Stand zum Zeitpunkt des Speicherns: Eingaben während des Uploads dürfen nicht als gespeichert gelten
    const value = model.getValue()
    const version = model.getAlternativeVersionId()
    savingRef.current = true
    setSaving(true)
    try {
      let res: Awaited<ReturnType<typeof window.api.fs.writeText>>
      try {
        res = await window.api.fs.writeText(target, path, value, mtime.current)
      } catch (e) {
        if (errMsg(e) !== 'CONFLICT') throw e
        const choice = await chooseDialog({
          title: 'Datei wurde extern geändert',
          message: `„${name}“ wurde seit dem Öffnen verändert. Überschreiben?`,
          choices: [
            { label: 'Abbrechen', value: 'cancel', variant: 'ghost' },
            { label: 'Überschreiben', value: 'overwrite', variant: 'danger' }
          ]
        })
        if (choice !== 'overwrite') return
        res = await window.api.fs.writeText(target, path, value)
      }
      mtime.current = res.mtime
      setSize(res.size)
      // Wurde der Tab währenddessen geschlossen, ist das Modell freigegeben (jeder Zugriff würde werfen)
      if (modelRef.current === model) {
        savedVersion.current = version
        const stillDirty = model.getAlternativeVersionId() !== version
        reportedDirty.current = stillDirty
        setDirty(stillDirty)
        patchTab(sessionId, tabId, { dirty: stillDirty })
      }
      toast('success', `„${name}“ gespeichert`)
      if (target !== 'local') bump(sessionId)
    } catch (e) {
      toast('error', `Speichern fehlgeschlagen: ${errMsg(e)}`)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  saveRef.current = () => void save()

  return (
    <div className="editor-tab">
      {state === 'loading' && (
        <div className="center-msg">
          <Spinner size={22} />
          <span>Lade {name} …</span>
        </div>
      )}
      {state === 'error' && error && (
        <div className="center-msg">
          <AlertTriangle size={28} className="warn-ic" />
          <h3>{ERROR_TITLES[error.code] ?? 'Datei konnte nicht geöffnet werden'}</h3>
          <p>{ERROR_TEXTS[error.code] ?? error.message}</p>
          <div className="row gap">
            {target !== 'local' && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void window.api.edit
                      .open(target, path)
                      .then(() => toast('info', 'Datei extern geöffnet – Änderungen werden automatisch hochgeladen'))
                      .catch((e) => errMsg(e) !== 'Abgebrochen' && toast('error', errMsg(e)))
                  }
                >
                  <ExternalLink size={14} /> Extern öffnen
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const s = useStore.getState().sessions[sessionId]
                    if (!s) return
                    // mit Überschreib-Rückfrage wie in der Dateiliste
                    await startTransfer(sessionId, 'remote', [{ name, path }], s.localPath)
                  }}
                >
                  <Download size={14} /> Herunterladen
                </button>
              </>
            )}
            {target === 'local' && (
              <button
                type="button"
                className="btn"
                onClick={() => void window.api.fs.openLocal(path).catch((e) => toast('error', errMsg(e)))}
              >
                <ExternalLink size={14} /> Mit Standard-App öffnen
              </button>
            )}
          </div>
        </div>
      )}
      <div className="editor-host" ref={host} style={{ display: state === 'ready' ? 'block' : 'none' }} />
      {state === 'ready' && (
        <div className="editor-status">
          <span className="path-label" title={path}>
            {target === 'local' ? 'Lokal' : 'Remote'} · {path}
          </span>
          <div className="grow" />
          <span>
            Zeile {pos.line}, Spalte {pos.col}
          </span>
          <span>{lang}</span>
          <span>UTF-8</span>
          <span>{formatSize(size)}</span>
          <button type="button" className={`icon-btn tiny ${wrap ? 'on' : ''}`} title="Zeilenumbruch" onClick={() => setWrap((w) => !w)}>
            <WrapText size={14} />
          </button>
          <button type="button" className="btn sm primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? <Spinner size={13} /> : <Save size={13} />}
            Speichern
          </button>
        </div>
      )}
    </div>
  )
}
