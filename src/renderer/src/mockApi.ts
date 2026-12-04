import type { SshoreApi } from '@shared/api'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type DirListing,
  type FileEntry,
  type SessionInfo,
  type SiteInput,
  type SiteProfile,
  type TransferItem
} from '@shared/types'

/**
 * Demo-Backend für den Betrieb im reinen Browser (ohne Electron).
 * Simuliert Dateisysteme, Sessions und Transfers im Speicher.
 */
interface Node {
  isDir: boolean
  size: number
  mtime: number
  mode: number
  content?: string
}

function tree(base: string, entries: Record<string, string | null>): Map<string, Node> {
  const m = new Map<string, Node>()
  const now = Date.now()
  m.set('/', { isDir: true, size: 0, mtime: now, mode: 0o755 })
  const ensureDirs = (p: string): void => {
    const parts = p.split('/').filter(Boolean)
    let acc = ''
    for (const part of parts) {
      acc += '/' + part
      if (!m.has(acc)) m.set(acc, { isDir: true, size: 0, mtime: now - Math.random() * 9e8, mode: 0o755 })
    }
  }
  ensureDirs(base)
  for (const [p, content] of Object.entries(entries)) {
    const full = base + '/' + p
    if (content === null) ensureDirs(full)
    else {
      ensureDirs(full.slice(0, full.lastIndexOf('/')))
      m.set(full, {
        isDir: false,
        size: content.length || Math.floor(Math.random() * 4e6),
        mtime: now - Math.random() * 9e8,
        mode: 0o644,
        content
      })
    }
  }
  return m
}

const fsMap: Record<string, Map<string, Node>> = {
  local: tree('/Users/demo', {
    Documents: null,
    'Documents/Angebot.pdf': '',
    'Documents/notizen.md': '# Notizen\n\n- Server migrieren\n- Backups prüfen\n',
    Downloads: null,
    'Downloads/release-1.4.2.tar.gz': '',
    Desktop: null,
    Projects: null,
    'Projects/site/index.html': '<!doctype html>\n<html>\n  <body>\n    <h1>Hallo Welt</h1>\n  </body>\n</html>\n',
    'Projects/site/style.css': 'body {\n  font-family: system-ui;\n  margin: 0;\n}\n',
    'Projects/site/app.js': "console.log('Hallo')\n",
    '.zshrc': 'export PATH="$HOME/bin:$PATH"\n'
  }),
  remote: tree('/home/demo', {
    www: null,
    'www/index.html': '<!doctype html>\n<title>Demo</title>\n<h1>It works!</h1>\n',
    'www/app.js': "const http = require('http')\nhttp.createServer((req, res) => res.end('ok')).listen(8080)\n",
    'www/uploads': null,
    'www/uploads/photo.png': '',
    backups: null,
    'backups/db-2026-11-30.sql.gz': '',
    'backups/db-2026-12-01.sql.gz': '',
    logs: null,
    'logs/nginx-access.log': '127.0.0.1 - - [01/Dec/2026:12:00:00] "GET / HTTP/1.1" 200 612\n',
    '.config': null,
    '.bashrc': '# ~/.bashrc\nalias ll="ls -la"\n',
    'deploy.sh': '#!/bin/bash\nset -e\ngit pull\nnpm ci\npm2 restart all\n',
    'README.md': '# Demo-Server\n\nDeployment per `deploy.sh`.\n'
  })
}
type Listener = (...a: unknown[]) => void
const listeners = new Map<string, Set<Listener>>()
const emit = (ch: string, ...a: unknown[]): void => {
  for (const cb of listeners.get(ch) ?? []) cb(...a)
}

let profiles: SiteProfile[] = [
  {
    id: 'p1',
    name: 'Produktion Webserver',
    host: 'web01.example.com',
    port: 22,
    username: 'deploy',
    authType: 'key',
    privateKeyPath: '~/.ssh/id_ed25519',
    color: '#6d7cff',
    folder: 'Produktion',
    bookmarks: ['/home/demo/www', '/home/demo/logs'],
    hasSecret: false
  },
  {
    id: 'p2',
    name: 'Staging',
    host: 'staging.example.com',
    port: 2222,
    username: 'ubuntu',
    authType: 'password',
    color: '#19c3a6',
    folder: 'Produktion',
    bookmarks: [],
    hasSecret: true
  },
  {
    id: 'p3',
    name: 'Raspberry Pi',
    host: '192.168.1.42',
    port: 22,
    username: 'pi',
    authType: 'password',
    color: '#ff5c8a',
    bookmarks: [],
    hasSecret: true
  }
]
let settings: AppSettings = { ...DEFAULT_SETTINGS }
let transfers: TransferItem[] = []

const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/'
const dirname = (p: string): string => norm(p.slice(0, p.lastIndexOf('/')) || '/')
const delay = <T>(v: T, ms = 120): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms))
const fsOf = (target: string): Map<string, Node> => (target === 'local' ? fsMap.local : fsMap.remote)

function list(target: string, path: string): DirListing {
  const m = fsOf(target)
  const dir = norm(path || (target === 'local' ? '/Users/demo' : '/home/demo'))
  const node = m.get(dir)
  if (!node?.isDir) throw new Error(`Pfad nicht gefunden: ${dir}`)
  const entries: FileEntry[] = []
  for (const [p, n] of m) {
    if (p !== dir && dirname(p) === dir) {
      entries.push({
        name: p.slice(p.lastIndexOf('/') + 1),
        path: p,
        isDir: n.isDir,
        isSymlink: false,
        size: n.size,
        mtime: n.mtime,
        mode: n.mode
      })
    }
  }
  return { path: dir, parent: dir === '/' ? null : dirname(dir), sep: '/', entries }
}

function simulateTransfer(sessionId: string, direction: 'upload' | 'download', sources: string[], destDir: string): void {
  const src = fsOf(direction === 'upload' ? 'local' : 'remote')
  const dst = fsOf(direction === 'upload' ? 'remote' : 'local')
  const files: { name: string; from: string; to: string; size: number }[] = []
  const walk = (from: string, to: string): void => {
    const n = src.get(from)
    if (!n) return
    if (n.isDir) {
      dst.set(to, { ...n })
      for (const [p] of src) if (dirname(p) === from) walk(p, to + '/' + p.slice(p.lastIndexOf('/') + 1))
    } else files.push({ name: from.slice(from.lastIndexOf('/') + 1), from, to, size: Math.max(n.size, 600_000) })
  }
  for (const s of sources) walk(s, norm(destDir) + '/' + s.slice(s.lastIndexOf('/') + 1))
  const items: TransferItem[] = files.map((f, i) => ({
    id: `${Date.now()}-${i}-${Math.random()}`,
    sessionId,
    direction,
    name: f.name,
    localPath: direction === 'upload' ? f.from : f.to,
    remotePath: direction === 'upload' ? f.to : f.from,
    size: f.size,
    transferred: 0,
    status: 'queued',
    speed: 0,
    addedAt: Date.now()
  }))
  transfers = [...transfers, ...items]
  emit('transfer:update', items)
  let idx = 0
  const timer = setInterval(() => {
    const cur = items[idx]
    if (!cur) {
      clearInterval(timer)
      emit('transfer:idle', [sessionId])
      return
    }
    cur.status = 'active'
    cur.speed = 3_200_000 + Math.random() * 1_500_000
    cur.transferred = Math.min(cur.size, cur.transferred + cur.speed / 4)
    if (cur.transferred >= cur.size) {
      cur.status = 'done'
      cur.speed = 0
      cur.finishedAt = Date.now()
      const f = files[idx]
      const n = src.get(f.from)
      if (n) dst.set(f.to, { ...n, mtime: Date.now() })
      idx++
    }
    emit('transfer:update', [{ ...cur }])
  }, 250)
}

export function installMockApi(): void {
  const api: SshoreApi = {
    platform: 'darwin',
    profiles: {
      list: () => delay([...profiles], 30),
      save: async (i: SiteInput) => {
        const p: SiteProfile = {
          ...i,
          id: i.id ?? `p${Date.now()}`,
          bookmarks: i.bookmarks ?? [],
          hasSecret: !!i.secret || profiles.find((x) => x.id === i.id)?.hasSecret
        } as SiteProfile
        profiles = profiles.some((x) => x.id === p.id) ? profiles.map((x) => (x.id === p.id ? p : x)) : [...profiles, p]
        return p
      },
      delete: async (id) => {
        profiles = profiles.filter((p) => p.id !== id)
      },
      duplicate: async (id) => {
        const p = profiles.find((x) => x.id === id)
        if (!p) return undefined
        const c = { ...p, id: `p${Date.now()}`, name: p.name + ' (Kopie)' }
        profiles = [...profiles, c]
        return c
      },
      setBookmarks: async (id, b) => {
        profiles = profiles.map((p) => (p.id === id ? { ...p, bookmarks: b } : p))
      }
    },
    settings: {
      get: async () => settings,
      set: async (patch) => (settings = { ...settings, ...patch })
    },
    session: {
      connect: async (i): Promise<SessionInfo> => {
        await delay(null, 700)
        if (i.host.includes('fail')) throw new Error('connect ECONNREFUSED 10.0.0.1:22')
        return {
          id: `s${Date.now()}`,
          profileId: i.id,
          name: i.name || `${i.username}@${i.host}`,
          host: i.host,
          username: i.username,
          color: i.color,
          homePath: '/home/demo',
          startRemotePath: i.remotePath || '/home/demo',
          startLocalPath: i.localPath || '/Users/demo'
        }
      },
      reconnect: async (id) => ({
        id,
        name: 'Demo',
        host: 'demo',
        username: 'demo',
        homePath: '/home/demo',
        startRemotePath: '/home/demo',
        startLocalPath: '/Users/demo'
      }),
      disconnect: async () => undefined
    },
    fs: {
      list: (t, p) => delay(list(t, p)),
      mkdir: async (t, p) => void fsOf(t).set(norm(p), { isDir: true, size: 0, mtime: Date.now(), mode: 0o755 }),
      rename: async (t, a, b) => {
        const m = fsOf(t)
        for (const [p, n] of [...m]) {
          if (p === a || p.startsWith(a + '/')) {
            m.delete(p)
            m.set(b + p.slice(a.length), n)
          }
        }
      },
      remove: async (t, p) => {
        const m = fsOf(t)
        for (const k of [...m.keys()]) if (k === p || k.startsWith(p + '/')) m.delete(k)
      },
      chmod: async (t, p, mode) => {
        const n = fsOf(t).get(p)
        if (n) n.mode = mode
      },
      readText: async (t, p) => {
        const n = fsOf(t).get(p)
        if (!n || n.content === undefined) throw new Error('BINARY')
        return delay({ content: n.content, size: n.content.length, mtime: n.mtime }, 200)
      },
      createFile: async (t, p) => {
        const m = fsOf(t)
        if (m.has(p)) throw new Error('Ein Eintrag mit diesem Namen existiert bereits')
        m.set(p, { isDir: false, size: 0, mtime: Date.now(), mode: 0o644, content: '' })
      },
      writeText: async (t, p, content) => {
        const m = fsOf(t)
        const n: Node = { isDir: false, size: content.length, mtime: Date.now(), mode: 0o644, content }
        m.set(p, n)
        return { content, size: n.size, mtime: n.mtime }
      },
      drives: async () => ['/'],
      openLocal: async () => undefined,
      revealLocal: async () => undefined,
      pickKeyFile: async () => '/Users/demo/.ssh/id_ed25519',
      pickFolder: async () => '/Users/demo/Projects'
    },
    transfer: {
      enqueue: async (sid, dir, sources, dest) => simulateTransfer(sid, dir, sources, dest),
      list: async () => transfers,
      cancel: async () => undefined,
      cancelAll: async () => undefined,
      retry: async () => undefined,
      clearFinished: async (sid) => {
        transfers = transfers.filter((t) => t.status === 'active' || t.status === 'queued' || t.sessionId !== sid)
        emit('transfer:reset', transfers)
      }
    },
    sync: {
      compare: async () => {
        await delay(null, 400)
        return [
          { id: 'a1', type: 'upload', rel: 'index.html', isDir: false, size: 1824, mtime: Date.now(), reason: 'lokal neuer' },
          { id: 'a2', type: 'upload', rel: 'assets/logo.svg', isDir: false, size: 5120, mtime: Date.now(), reason: 'neu' },
          { id: 'a3', type: 'mkdirRemote', rel: 'assets', isDir: true, size: 0, mtime: Date.now(), reason: 'neuer Ordner' },
          {
            id: 'a4',
            type: 'deleteRemote',
            rel: 'old/legacy.js',
            isDir: false,
            size: 920,
            mtime: Date.now(),
            reason: 'existiert nicht lokal'
          }
        ]
      },
      execute: async () => ({ errors: [] })
    },
    edit: {
      open: async () => {
        throw new Error('Nur in der Desktop-App verfügbar')
      },
      stop: async () => undefined,
      list: async () => []
    },
    term: {
      open: async () => {
        throw new Error('Terminal nur in der Desktop-App verfügbar')
      },
      write: () => undefined,
      resize: () => undefined,
      close: () => undefined
    },
    app: { setTheme: () => undefined, setDirty: () => undefined, pathForFile: () => '' },
    answer: () => undefined,
    on: (ch, cb) => {
      let set = listeners.get(ch)
      if (!set) {
        set = new Set()
        listeners.set(ch, set)
      }
      const l = cb as Listener
      set.add(l)
      return () => {
        listeners.get(ch)?.delete(l)
      }
    }
  }
  window.api = api
}
