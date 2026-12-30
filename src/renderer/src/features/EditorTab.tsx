import { AlertTriangle, Download, ExternalLink, Save, WrapText } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Spinner } from '../components/ui'
import { chooseDialog, useStore } from '../store'
import { startTransfer } from './transferActions'
import { errMsg, formatSize } from '../utils'
import { msg } from '@shared/i18n'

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

const errorTitles = (): Record<string, string> => ({
  BINARY: msg().binaryFile,
  TOO_LARGE: msg().fileTooLarge,
  NOT_UTF8: msg().encodingUnsupported
})
const errorTexts = (): Record<string, string> => ({
  BINARY: msg().binaryFileText,
  TOO_LARGE: msg().fileTooLargeText,
  NOT_UTF8: msg().encodingUnsupportedText
})

export function EditorTab({ sessionId, tabId, target, path, name, visible, dark }: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const modelRef = useRef<Model | null>(null)
  const monRef = useRef<Mon | null>(null)
  const savedVersion = useRef(0)
  /** Immediate lock against parallel saving (the `saving` state only takes effect after the next render). */
  const savingRef = useRef(false)
  /** Last reported state: the store is only notified on a change, not on every keystroke. */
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

  // Load + create editor
  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is only created per file; theme, font and wrapping are updated in separate effects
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

  // Theme / font / wrapping
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` triggers applying once the editor is loaded (refs are only set then)
  useEffect(() => {
    monRef.current?.monaco.editor.setTheme(dark ? 'sshore-dark' : 'sshore-light')
  }, [dark, state])
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` triggers applying once the editor is loaded
  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize: settings.editorFontSize, wordWrap: wrap ? 'on' : 'off' })
  }, [settings.editorFontSize, wrap, state])
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` triggers focusing once the editor is loaded
  useEffect(() => {
    if (visible) editorRef.current?.focus()
  }, [visible, state])

  const save = async (): Promise<void> => {
    const model = modelRef.current
    if (!model || savingRef.current) return
    // State at the time of saving: input during the upload must not count as saved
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
          title: msg().changedExternally,
          message: msg().changedSinceOpen(name),
          choices: [
            { label: msg().cancel, value: 'cancel', variant: 'ghost' },
            { label: msg().overwrite, value: 'overwrite', variant: 'danger' }
          ]
        })
        if (choice !== 'overwrite') return
        res = await window.api.fs.writeText(target, path, value)
      }
      mtime.current = res.mtime
      setSize(res.size)
      // If the tab was closed in the meantime, the model is disposed (any access would throw)
      if (modelRef.current === model) {
        savedVersion.current = version
        const stillDirty = model.getAlternativeVersionId() !== version
        reportedDirty.current = stillDirty
        setDirty(stillDirty)
        patchTab(sessionId, tabId, { dirty: stillDirty })
      }
      toast('success', msg().saved(name))
      if (target !== 'local') bump(sessionId)
    } catch (e) {
      toast('error', msg().saveFailed(errMsg(e)))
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
          <span>{msg().loadingFile(name)}</span>
        </div>
      )}
      {state === 'error' && error && (
        <div className="center-msg">
          <AlertTriangle size={28} className="warn-ic" />
          <h3>{errorTitles()[error.code] ?? msg().fileOpenFailed}</h3>
          <p>{errorTexts()[error.code] ?? error.message}</p>
          <div className="row gap">
            {target !== 'local' && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void window.api.edit
                      .open(target, path)
                      .then(() => toast('info', msg().openedExternallyAuto))
                      .catch((e) => errMsg(e) !== msg().cancelled && toast('error', errMsg(e)))
                  }
                >
                  <ExternalLink size={14} /> {msg().openExternally}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const s = useStore.getState().sessions[sessionId]
                    if (!s) return
                    // with overwrite confirmation as in the file list
                    await startTransfer(sessionId, 'remote', [{ name, path }], s.localPath)
                  }}
                >
                  <Download size={14} /> {msg().download}
                </button>
              </>
            )}
            {target === 'local' && (
              <button
                type="button"
                className="btn"
                onClick={() => void window.api.fs.openLocal(path).catch((e) => toast('error', errMsg(e)))}
              >
                <ExternalLink size={14} /> {msg().openDefaultApp}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="editor-host" ref={host} style={{ display: state === 'ready' ? 'block' : 'none' }} />
      {state === 'ready' && (
        <div className="editor-status">
          <span className="path-label" title={path}>
            {target === 'local' ? msg().local : msg().remote} · {path}
          </span>
          <div className="grow" />
          <span>{msg().cursorPosition(pos.line, pos.col)}</span>
          <span>{lang}</span>
          <span>UTF-8</span>
          <span>{formatSize(size)}</span>
          <button type="button" className={`icon-btn tiny ${wrap ? 'on' : ''}`} title={msg().wordWrap} onClick={() => setWrap((w) => !w)}>
            <WrapText size={14} />
          </button>
          <button type="button" className="btn sm primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? <Spinner size={13} /> : <Save size={13} />}
            {msg().save}
          </button>
        </div>
      )}
    </div>
  )
}
