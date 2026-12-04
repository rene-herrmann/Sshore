import { DEFAULT_SETTINGS, type AppSettings } from './types'

const THEMES: ReadonlyArray<AppSettings['theme']> = ['dark', 'light', 'system']

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === 'number' ? Math.round(v) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/**
 * Bereinigt (möglicherweise manipulierte oder veraltete) Einstellungen:
 * unbekannte Felder fallen weg, ungültige Werte werden durch den bisherigen Wert bzw. den Default ersetzt.
 */
export function sanitizeSettings(input: unknown, base: AppSettings = DEFAULT_SETTINGS): AppSettings {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  return {
    theme: THEMES.includes(raw.theme as AppSettings['theme']) ? (raw.theme as AppSettings['theme']) : base.theme,
    accent: typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent) ? raw.accent : base.accent,
    concurrency: clampInt(raw.concurrency, 1, 8, base.concurrency),
    showHidden: typeof raw.showHidden === 'boolean' ? raw.showHidden : base.showHidden,
    editorFontSize: clampInt(raw.editorFontSize, 10, 24, base.editorFontSize),
    confirmDelete: typeof raw.confirmDelete === 'boolean' ? raw.confirmDelete : base.confirmDelete
  }
}
