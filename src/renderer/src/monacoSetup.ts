import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker?worker'
import CssWorker from 'monaco-editor/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker'

;(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string): Worker {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

monaco.editor.defineTheme('sshore-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#13151c',
    'editor.lineHighlightBackground': '#1a1d27',
    'editorLineNumber.foreground': '#4a5163',
    'editorGutter.background': '#13151c',
    'editor.selectionBackground': '#3b4170aa'
  }
})
monaco.editor.defineTheme('sshore-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editor.lineHighlightBackground': '#f4f5fa',
    'editorLineNumber.foreground': '#a0a6b6'
  }
})

export function languageFor(fileName: string): string {
  const lower = fileName.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot) : ''
  for (const l of monaco.languages.getLanguages()) {
    if (l.filenames?.some((f) => f.toLowerCase() === lower)) return l.id
  }
  for (const l of monaco.languages.getLanguages()) {
    if (ext && l.extensions?.some((e) => e.toLowerCase() === ext)) return l.id
  }
  if (/^\.(env|bashrc|zshrc|profile)/.test(lower)) return 'shell'
  return 'plaintext'
}

export { monaco }
