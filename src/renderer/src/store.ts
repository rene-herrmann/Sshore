import { create } from 'zustand'
import {
  type AppSettings,
  DEFAULT_SETTINGS,
  type FileEntry,
  type HostKeyPrompt,
  type PasswordPrompt,
  type SessionInfo,
  type SiteInput,
  type SiteProfile,
  type TransferItem
} from '@shared/types'
import { errMsg } from './utils'
import { msg, resolveLanguage, setLanguage } from '@shared/i18n'

export type Tab =
  | { id: string; kind: 'files'; title: string }
  | { id: string; kind: 'terminal'; title: string }
  | { id: string; kind: 'editor'; title: string; target: string; path: string; dirty: boolean }

export interface SessionUI {
  info: SessionInfo
  status: 'connected' | 'lost' | 'reconnecting'
  lostReason?: string
  tabs: Tab[]
  activeTab: string
  localPath: string
  remotePath: string
  /** incremented to make panes reload */
  refresh: number
}

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error' | 'warning'
  text: string
}

export type AskDialog =
  | {
      kind: 'prompt'
      title: string
      label?: string
      initial?: string
      placeholder?: string
      confirmText?: string
      selectBase?: boolean
      resolve: (v: string | null) => void
    }
  | {
      kind: 'choose'
      title: string
      message: string
      choices: { label: string; value: string; variant?: 'primary' | 'danger' | 'ghost' }[]
      resolve: (v: string | null) => void
    }

export type Modal = { kind: 'settings' } | { kind: 'sync'; sessionId: string } | { kind: 'chmod'; sessionId: string; entries: FileEntry[] }

export type MainPrompt = ({ type: 'hostkey' } & HostKeyPrompt) | ({ type: 'password' } & PasswordPrompt)

interface State {
  ready: boolean
  profiles: SiteProfile[]
  settings: AppSettings
  sessions: Record<string, SessionUI>
  sessionOrder: string[]
  active: string
  transfers: Record<string, TransferItem>
  transferOrder: string[]
  toasts: Toast[]
  /** Waiting dialogs; the first one is shown. */
  askQueue: AskDialog[]
  modal: Modal | null
  mainPrompts: MainPrompt[]

  init(): Promise<void>
  connect(input: SiteInput): Promise<SessionInfo>
  /** Asks about unsaved editor tabs and then disconnects. */
  requestCloseSession(id: string): Promise<void>
  closeSession(id: string): Promise<void>
  reconnect(id: string): Promise<void>
  setActive(id: string): void
  openTab(sid: string, tab: Tab): void
  closeTab(sid: string, tabId: string): void
  setActiveTab(sid: string, tabId: string): void
  patchTab(sid: string, tabId: string, patch: Partial<Tab>): void
  setPath(sid: string, side: 'local' | 'remote', path: string): void
  bump(sid: string): void
  toast(kind: Toast['kind'], text: string): void
  dismissToast(id: number): void
  refreshProfiles(): Promise<void>
  saveProfile(input: SiteInput): Promise<SiteProfile>
  deleteProfile(id: string): Promise<void>
  updateSettings(patch: Partial<AppSettings>): Promise<void>
  setModal(m: Modal | null): void
  answerPrompt(requestId: string, value: unknown): void
}

let toastSeq = 1
let tabSeq = 1
let initialized = false
/** Time of the last completion per connection: the completion toast only counts what finished since then. */
const idleAt = new Map<string, number>()
export const newTabId = (): string => `t${tabSeq++}`

const countDirty = (sessions: Record<string, SessionUI>): number =>
  Object.values(sessions).reduce((n, s) => n + s.tabs.filter((t) => t.kind === 'editor' && t.dirty).length, 0)

export const useStore = create<State>((set, get) => ({
  ready: false,
  profiles: [],
  settings: DEFAULT_SETTINGS,
  sessions: {},
  sessionOrder: [],
  active: 'home',
  transfers: {},
  transferOrder: [],
  toasts: [],
  askQueue: [],
  modal: null,
  mainPrompts: [],

  async init() {
    // Only once: a second call (StrictMode, hot reload) would duplicate listeners and toasts
    if (initialized) return
    initialized = true
    const startedAt = Date.now()
    const api = window.api
    const [profiles, settings, transfers] = await Promise.all([api.profiles.list(), api.settings.get(), api.transfer.list()])
    setLanguage(resolveLanguage(settings.language, navigator.language))
    set({
      profiles,
      settings,
      ready: true,
      transfers: Object.fromEntries(transfers.map((t) => [t.id, t])),
      transferOrder: transfers.map((t) => t.id)
    })

    api.on('session:closed', ({ id, reason }: { id: string; reason: string }) => {
      const s = get().sessions[id]
      if (!s) return
      set((st) => ({ sessions: { ...st.sessions, [id]: { ...s, status: 'lost', lostReason: reason } } }))
    })
    api.on('transfer:update', (items: TransferItem[]) => {
      set((st) => {
        const transfers = { ...st.transfers }
        let order = st.transferOrder
        for (const it of items) {
          if (!transfers[it.id]) {
            if (order === st.transferOrder) order = [...order]
            order.push(it.id)
          }
          transfers[it.id] = it
        }
        return { transfers, transferOrder: order }
      })
    })
    api.on('transfer:reset', (items: TransferItem[]) => {
      set({ transfers: Object.fromEntries(items.map((t) => [t.id, t])), transferOrder: items.map((t) => t.id) })
    })
    api.on('transfer:idle', (sids: string[]) => {
      for (const sid of sids) get().bump(sid)
      const all = Object.values(get().transfers)
      let failed = 0
      let done = 0
      for (const sid of sids) {
        const since = idleAt.get(sid) ?? startedAt
        for (const t of all) {
          if (t.sessionId !== sid || !t.finishedAt || t.finishedAt <= since) continue
          if (t.status === 'error') failed++
          else if (t.status === 'done') done++
        }
        idleAt.set(sid, Date.now())
      }
      if (failed) get().toast('error', msg().transfersFailed(failed))
      else if (done) get().toast('success', msg().filesTransferred(done))
    })
    api.on('toast', (t: { kind: Toast['kind']; text: string }) => get().toast(t.kind, t.text))
    api.on('edit:uploaded', (r: { name: string; ok: boolean; error?: string; conflict?: boolean }) => {
      if (!r.ok) get().toast('error', msg().uploadFailed(r.name, r.error ?? ''))
      else if (r.conflict) get().toast('warning', msg().uploadedOverwrote(r.name))
      else get().toast('success', msg().uploadedAuto(r.name))
      for (const sid of get().sessionOrder) get().bump(sid)
    })
    api.on('prompt:hostkey', (p: HostKeyPrompt) => set((st) => ({ mainPrompts: [...st.mainPrompts, { type: 'hostkey', ...p }] })))
    api.on('prompt:cancel', (requestId: string) => set((st) => ({ mainPrompts: st.mainPrompts.filter((p) => p.requestId !== requestId) })))
    api.on('prompt:password', (p: PasswordPrompt) => set((st) => ({ mainPrompts: [...st.mainPrompts, { type: 'password', ...p }] })))

    // Report the number of unsaved editors to the main process (confirmation when quitting)
    let reported = 0
    useStore.subscribe((st, prev) => {
      if (st.sessions === prev.sessions) return
      const n = countDirty(st.sessions)
      if (n !== reported) {
        reported = n
        api.app.setDirty(n)
      }
    })
  },

  async connect(input) {
    const info = await window.api.session.connect(input)
    const filesTab: Tab = { id: newTabId(), kind: 'files', title: msg().files }
    set((st) => ({
      sessions: {
        ...st.sessions,
        [info.id]: {
          info,
          status: 'connected',
          tabs: [filesTab],
          activeTab: filesTab.id,
          localPath: info.startLocalPath,
          remotePath: info.startRemotePath,
          refresh: 0
        }
      },
      sessionOrder: [...st.sessionOrder, info.id],
      active: info.id
    }))
    return info
  },

  async requestCloseSession(id) {
    const s = get().sessions[id]
    if (!s) return
    const dirty = s.tabs.filter((t) => t.kind === 'editor' && t.dirty).length
    if (dirty > 0) {
      const ok = await confirmDialog(msg().unsavedChanges, msg().unsavedDisconnect(dirty), msg().disconnect, true)
      if (!ok) return
    }
    await get().closeSession(id)
  },

  async closeSession(id) {
    // The tab disappears immediately; disconnecting waits in the background for cancelled transfers to be cleaned up
    set((st) => {
      const { [id]: _gone, ...rest } = st.sessions
      const order = st.sessionOrder.filter((x) => x !== id)
      return { sessions: rest, sessionOrder: order, active: st.active === id ? (order[order.length - 1] ?? 'home') : st.active }
    })
    await window.api.session.disconnect(id).catch(() => undefined)
  },

  async reconnect(id) {
    const s = get().sessions[id]
    if (!s) return
    set((st) => ({ sessions: { ...st.sessions, [id]: { ...s, status: 'reconnecting' } } }))
    try {
      const info = await window.api.session.reconnect(id)
      // The tab may have been closed in the meantime – then do not recreate anything
      if (!get().sessions[id]) return
      set((st) => {
        const cur = st.sessions[id]
        if (!cur) return st
        return {
          sessions: { ...st.sessions, [id]: { ...cur, info, status: 'connected', lostReason: undefined, refresh: cur.refresh + 1 } }
        }
      })
      get().toast('success', msg().reconnected(info.name))
    } catch (e) {
      if (!get().sessions[id]) return
      set((st) => {
        const cur = st.sessions[id]
        if (!cur) return st
        return { sessions: { ...st.sessions, [id]: { ...cur, status: 'lost', lostReason: errMsg(e) } } }
      })
      get().toast('error', msg().connectFailed(errMsg(e)))
    }
  },

  setActive: (id) => set({ active: id }),

  openTab(sid, tab) {
    set((st) => {
      const s = st.sessions[sid]
      if (!s) return st
      // do not open the same file twice
      if (tab.kind === 'editor') {
        const ex = s.tabs.find((t) => t.kind === 'editor' && t.target === tab.target && t.path === tab.path)
        if (ex) return { sessions: { ...st.sessions, [sid]: { ...s, activeTab: ex.id } } }
      }
      return { sessions: { ...st.sessions, [sid]: { ...s, tabs: [...s.tabs, tab], activeTab: tab.id } } }
    })
  },

  closeTab(sid, tabId) {
    set((st) => {
      const s = st.sessions[sid]
      if (!s) return st
      const idx = s.tabs.findIndex((t) => t.id === tabId)
      const tabs = s.tabs.filter((t) => t.id !== tabId)
      const activeTab = s.activeTab === tabId ? (tabs[Math.max(0, idx - 1)]?.id ?? '') : s.activeTab
      return { sessions: { ...st.sessions, [sid]: { ...s, tabs, activeTab } } }
    })
  },

  setActiveTab(sid, tabId) {
    set((st) => {
      const s = st.sessions[sid]
      return s ? { sessions: { ...st.sessions, [sid]: { ...s, activeTab: tabId } } } : st
    })
  },

  patchTab(sid, tabId, patch) {
    set((st) => {
      const s = st.sessions[sid]
      if (!s) return st
      return { sessions: { ...st.sessions, [sid]: { ...s, tabs: s.tabs.map((t) => (t.id === tabId ? ({ ...t, ...patch } as Tab) : t)) } } }
    })
  },

  setPath(sid, side, path) {
    set((st) => {
      const s = st.sessions[sid]
      if (!s) return st
      return { sessions: { ...st.sessions, [sid]: { ...s, [side === 'local' ? 'localPath' : 'remotePath']: path } } }
    })
  },

  bump(sid) {
    set((st) => {
      const s = st.sessions[sid]
      return s ? { sessions: { ...st.sessions, [sid]: { ...s, refresh: s.refresh + 1 } } } : st
    })
  },

  toast(kind, text) {
    const id = toastSeq++
    set((st) => ({ toasts: [...st.toasts.slice(-3), { id, kind, text }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000)
  },

  dismissToast: (id) => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })),

  async refreshProfiles() {
    set({ profiles: await window.api.profiles.list() })
  },

  async saveProfile(input) {
    const p = await window.api.profiles.save(input)
    await get().refreshProfiles()
    return p
  },

  async deleteProfile(id) {
    await window.api.profiles.delete(id)
    await get().refreshProfiles()
  },

  async updateSettings(patch) {
    const settings = await window.api.settings.set(patch)
    setLanguage(resolveLanguage(settings.language, navigator.language))
    set({ settings })
  },

  setModal: (modal) => set({ modal }),

  answerPrompt(requestId, value) {
    window.api.answer(requestId, value)
    set((st) => ({ mainPrompts: st.mainPrompts.filter((p) => p.requestId !== requestId) }))
  }
}))

// ---------- Dialog helpers (promise-based) ----------
function pushAsk(d: AskDialog): void {
  useStore.setState((st) => ({ askQueue: [...st.askQueue, d] }))
}

/** Closes the dialog currently shown; a waiting one follows. */
export function closeAsk(): void {
  useStore.setState((st) => ({ askQueue: st.askQueue.slice(1) }))
}

export function promptDialog(opts: Omit<Extract<AskDialog, { kind: 'prompt' }>, 'kind' | 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => pushAsk({ kind: 'prompt', ...opts, resolve }))
}

export function chooseDialog(opts: Omit<Extract<AskDialog, { kind: 'choose' }>, 'kind' | 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => pushAsk({ kind: 'choose', ...opts, resolve }))
}

export async function confirmDialog(title: string, message: string, confirmText = 'OK', danger = false): Promise<boolean> {
  const r = await chooseDialog({
    title,
    message,
    choices: [
      { label: msg().cancel, value: 'cancel', variant: 'ghost' },
      { label: confirmText, value: 'ok', variant: danger ? 'danger' : 'primary' }
    ]
  })
  return r === 'ok'
}
