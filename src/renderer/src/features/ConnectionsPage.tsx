import { Copy, FolderOpen, Key, Lock, Plug, Plus, Search, Server, ShieldCheck, Trash2, Zap } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import type { SiteInput, SiteProfile } from '@shared/types'
import { Spinner, Switch } from '../components/ui'
import { confirmDialog, useStore } from '../store'
import { errMsg } from '../utils'
import { msg } from '@shared/i18n'

const COLORS = ['#6d7cff', '#3b9cff', '#19c3a6', '#4cc16b', '#f5a524', '#ff6b6b', '#ff5c8a', '#a56bff']

type Draft = SiteInput & { id?: string }

const emptyDraft = (): Draft => ({
  name: '',
  host: '',
  port: 22,
  username: '',
  authType: 'password',
  secret: '',
  saveSecret: true,
  privateKeyPath: '',
  remotePath: '',
  localPath: '',
  folder: '',
  color: COLORS[Math.floor(Math.random() * COLORS.length)]
})

function toDraft(p: SiteProfile): Draft {
  return {
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    username: p.username,
    authType: p.authType,
    secret: '',
    saveSecret: !!p.hasSecret,
    privateKeyPath: p.privateKeyPath ?? '',
    remotePath: p.remotePath ?? '',
    localPath: p.localPath ?? '',
    folder: p.folder ?? '',
    color: p.color ?? COLORS[0],
    bookmarks: p.bookmarks
  }
}

export function ConnectionsPage(): React.JSX.Element {
  const uid = useId()
  const profiles = useStore((s) => s.profiles)
  const connect = useStore((s) => s.connect)
  const saveProfile = useStore((s) => s.saveProfile)
  const deleteProfile = useStore((s) => s.deleteProfile)
  const toast = useStore((s) => s.toast)

  const [selected, setSelected] = useState<string | 'new'>('new')
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  // The port is held as text so the field may be empty while typing
  const [portStr, setPortStr] = useState('22')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const selectedProfile = profiles.find((p) => p.id === selected)

  useEffect(() => {
    let d = emptyDraft()
    if (selected !== 'new') {
      const p = useStore.getState().profiles.find((x) => x.id === selected)
      if (p) d = toDraft(p)
    }
    setDraft(d)
    setPortStr(String(d.port))
    setError('')
  }, [selected])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = profiles.filter((p) => !q || `${p.name} ${p.host} ${p.username} ${p.folder ?? ''}`.toLowerCase().includes(q))
    const map = new Map<string, SiteProfile[]>()
    for (const p of list) {
      const k = p.folder?.trim() || ''
      map.set(k, [...(map.get(k) ?? []), p])
    }
    return [...map.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
  }, [profiles, query])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]): void => setDraft((d) => ({ ...d, [k]: v }))
  const port = Number(portStr)
  const portOk = Number.isInteger(port) && port >= 1 && port <= 65535
  const valid = !!(draft.host.trim() && draft.username.trim() && portOk && (draft.authType !== 'key' || draft.privateKeyPath?.trim()))

  const buildInput = (): SiteInput => ({
    ...draft,
    port,
    name: draft.name.trim() || `${draft.username}@${draft.host}`,
    secret: draft.secret || undefined
  })

  const doConnect = async (input: SiteInput = buildInput()): Promise<void> => {
    if (busy) return // e.g. double click: do not open a second connection in parallel
    setBusy(true)
    setError('')
    try {
      await connect(input)
    } catch (e) {
      const m = errMsg(e)
      if (m !== msg().cancelled) setError(m)
    } finally {
      setBusy(false)
    }
  }

  const doSave = async (): Promise<SiteProfile | undefined> => {
    try {
      // Bookmarks belong to the profile and are maintained in the file view – the (possibly outdated) draft does not overwrite them.
      const { bookmarks: _stale, ...input } = buildInput()
      const p = await saveProfile({ ...input, saveSecret: draft.authType === 'agent' ? false : draft.saveSecret })
      setSelected(p.id)
      toast('success', msg().saved(p.name))
      return p
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const pickKey = async (): Promise<void> => {
    const p = await window.api.fs.pickKeyFile()
    if (p) set('privateKeyPath', p)
  }
  const pickLocal = async (): Promise<void> => {
    const p = await window.api.fs.pickFolder()
    if (p) set('localPath', p)
  }

  const remove = async (p: SiteProfile): Promise<void> => {
    if (!(await confirmDialog(msg().deleteConnection, msg().reallyDelete(p.name), msg().delete, true))) return
    await deleteProfile(p.id)
    if (selected === p.id) setSelected('new')
  }

  return (
    <div className="conn-page">
      <aside className="conn-side">
        <div className="side-head">
          <div className="search">
            <Search size={14} />
            <input placeholder={msg().searchConnections} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button type="button" className="icon-btn accent" title={msg().newConnection} onClick={() => setSelected('new')}>
            <Plus size={16} />
          </button>
        </div>
        <div className="site-list">
          {profiles.length === 0 && (
            <div className="empty-hint">
              <Server size={28} />
              <p>{msg().noConnections}</p>
            </div>
          )}
          {groups.map(([folder, items]) => (
            <div key={folder || '_'}>
              {folder && <div className="group-label">{folder}</div>}
              {items.map((p) => (
                // biome-ignore lint/a11y/useSemanticElements: the entry contains block elements and a context layout that a <button> does not render reliably
                <div
                  key={p.id}
                  className={`site ${selected === p.id ? 'sel' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected === p.id}
                  onClick={() => setSelected(p.id)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter') void doConnect({ ...toDraft(p), secret: undefined, bookmarks: p.bookmarks })
                    else if (e.key === ' ') {
                      e.preventDefault()
                      setSelected(p.id)
                    }
                  }}
                  onDoubleClick={() => void doConnect({ ...toDraft(p), secret: undefined, bookmarks: p.bookmarks })}
                >
                  <span className="dot big" style={{ background: p.color ?? COLORS[0] }}>
                    {p.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="site-meta">
                    <div className="site-name">{p.name}</div>
                    <div className="site-sub">
                      {p.username}@{p.host}
                      {p.port !== 22 ? `:${p.port}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn hover-only"
                    title={msg().connect}
                    onClick={(e) => {
                      e.stopPropagation()
                      void doConnect({ ...toDraft(p), secret: undefined, bookmarks: p.bookmarks })
                    }}
                  >
                    <Plug size={14} />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </aside>

      <main className="conn-main">
        <div className="conn-card">
          <div className="conn-hero">
            <div className="hero-ic">{selected === 'new' ? <Zap size={22} /> : <Server size={22} />}</div>
            <div className="grow">
              <h1>{selected === 'new' ? msg().newConnection : draft.name || msg().connection}</h1>
              <p>{selected === 'new' ? msg().newConnectionHint : msg().editProfileHint}</p>
            </div>
            {selectedProfile && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  title={msg().duplicate}
                  onClick={async () => {
                    const c = await window.api.profiles.duplicate(selectedProfile.id)
                    await useStore.getState().refreshProfiles()
                    if (c) setSelected(c.id)
                  }}
                >
                  <Copy size={16} />
                </button>
                <button type="button" className="icon-btn danger" title={msg().delete} onClick={() => void remove(selectedProfile)}>
                  <Trash2 size={16} />
                </button>
              </>
            )}
          </div>

          <form
            className="form-grid"
            onSubmit={(e) => {
              e.preventDefault()
              if (valid && !busy) void doConnect()
            }}
          >
            <div className="field span2">
              <label htmlFor={`${uid}-f1`}>{msg().displayName}</label>
              <input
                id={`${uid}-f1`}
                className="input"
                placeholder={msg().displayNamePlaceholder}
                value={draft.name}
                onChange={(e) => set('name', e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor={`${uid}-f2`}>Host</label>
              <input
                id={`${uid}-f2`}
                className="input"
                placeholder="server.example.com"
                value={draft.host}
                onChange={(e) => set('host', e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: when creating a new profile, the host should be typeable right away
                autoFocus={selected === 'new'}
                spellCheck={false}
              />
            </div>
            <div className="field">
              <label htmlFor={`${uid}-f3`}>Port</label>
              <input
                id={`${uid}-f3`}
                className="input"
                inputMode="numeric"
                value={portStr}
                aria-invalid={!portOk}
                onChange={(e) => setPortStr(e.target.value.replace(/\D/g, '').slice(0, 5))}
                onBlur={() => !portStr && setPortStr('22')}
              />
            </div>

            <div className="field span2">
              <label htmlFor={`${uid}-f4`}>{msg().username}</label>
              <input
                id={`${uid}-f4`}
                className="input"
                placeholder="root"
                value={draft.username}
                onChange={(e) => set('username', e.target.value)}
                spellCheck={false}
                autoCapitalize="off"
              />
            </div>

            <div className="field span2">
              <div className="field-label" id={`${uid}-auth`}>
                {msg().authentication}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would change the layout of the segment/color picker */}
              <div className="segmented" role="group" aria-labelledby={`${uid}-auth`}>
                {(
                  [
                    ['password', msg().password, Lock],
                    ['key', msg().sshKey, Key],
                    ['agent', 'SSH-Agent', ShieldCheck]
                  ] as const
                ).map(([v, label, I]) => (
                  <button type="button" key={v} className={draft.authType === v ? 'on' : ''} onClick={() => set('authType', v)}>
                    <I size={14} />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {draft.authType === 'key' && (
              <div className="field span2">
                <label htmlFor={`${uid}-f5`}>{msg().privateKey}</label>
                <div className="input-group">
                  <input
                    id={`${uid}-f5`}
                    className="input"
                    placeholder="~/.ssh/id_ed25519"
                    value={draft.privateKeyPath}
                    onChange={(e) => set('privateKeyPath', e.target.value)}
                    spellCheck={false}
                  />
                  <button type="button" className="btn" onClick={() => void pickKey()}>
                    <FolderOpen size={14} /> {msg().choose}
                  </button>
                </div>
              </div>
            )}

            {draft.authType !== 'agent' && (
              <div className="field span2">
                <label htmlFor={`${uid}-f6`}>{draft.authType === 'key' ? msg().passphraseOptional : msg().password}</label>
                <input
                  id={`${uid}-f6`}
                  className="input"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    selectedProfile?.hasSecret
                      ? msg().secretSavedPlaceholder
                      : draft.authType === 'key'
                        ? msg().keyUnprotectedPlaceholder
                        : msg().askWhenConnecting
                  }
                  value={draft.secret}
                  onChange={(e) => set('secret', e.target.value)}
                />
                <div className="field-extra">
                  <Switch checked={!!draft.saveSecret} onChange={(v) => set('saveSecret', v)} label={msg().storeInKeychain} />
                </div>
              </div>
            )}

            <div className="field">
              <label htmlFor={`${uid}-f7`}>{msg().startFolderServer}</label>
              <input
                id={`${uid}-f7`}
                className="input"
                placeholder="/var/www"
                value={draft.remotePath}
                onChange={(e) => set('remotePath', e.target.value)}
                spellCheck={false}
              />
            </div>
            <div className="field">
              <label htmlFor={`${uid}-f8`}>{msg().startFolderLocal}</label>
              <div className="input-group">
                <input
                  id={`${uid}-f8`}
                  className="input"
                  placeholder={msg().defaultHome}
                  value={draft.localPath}
                  onChange={(e) => set('localPath', e.target.value)}
                  spellCheck={false}
                />
                <button type="button" className="btn icon" onClick={() => void pickLocal()} title={msg().chooseFolder}>
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>

            <div className="field">
              <label htmlFor={`${uid}-f9`}>{msg().group}</label>
              <input
                id={`${uid}-f9`}
                className="input"
                placeholder="optional"
                value={draft.folder}
                onChange={(e) => set('folder', e.target.value)}
              />
            </div>
            <div className="field">
              <div className="field-label" id={`${uid}-color`}>
                {msg().color}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would change the layout of the segment/color picker */}
              <div className="swatches" role="group" aria-labelledby={`${uid}-color`}>
                {COLORS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    className={`swatch ${draft.color === c ? 'on' : ''}`}
                    style={{ background: c }}
                    onClick={() => set('color', c)}
                    aria-label={c}
                  />
                ))}
              </div>
            </div>

            {error && <div className="form-error span2">{error}</div>}

            <div className="form-actions span2">
              <button type="button" className="btn" disabled={!valid || busy} onClick={() => void doSave()}>
                {msg().save}
              </button>
              <div className="grow" />
              {selectedProfile && (
                <button
                  type="button"
                  className="btn"
                  disabled={!valid || busy}
                  onClick={async () => {
                    const p = await doSave()
                    if (p) void doConnect({ ...buildInput(), id: p.id })
                  }}
                >
                  {msg().saveAndConnect}
                </button>
              )}
              <button type="submit" className="btn primary lg" disabled={!valid || busy}>
                {busy ? <Spinner /> : <Plug size={16} />}
                {busy ? msg().connecting : msg().connect}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  )
}
