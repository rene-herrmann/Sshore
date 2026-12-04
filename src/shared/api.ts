import type {
  AppSettings,
  DirListing,
  ExternalEditInfo,
  FsTarget,
  SessionInfo,
  SiteInput,
  SiteProfile,
  SyncAction,
  SyncOptions,
  TextFile,
  TransferDirection,
  TransferItem
} from './types'
import type { SshoreEvents } from './events'

export type { SshoreEvents } from './events'

export interface SshoreApi {
  platform: string
  profiles: {
    list(): Promise<SiteProfile[]>
    save(input: SiteInput): Promise<SiteProfile>
    delete(id: string): Promise<void>
    duplicate(id: string): Promise<SiteProfile | undefined>
    setBookmarks(id: string, bookmarks: string[]): Promise<void>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  session: {
    connect(input: SiteInput): Promise<SessionInfo>
    reconnect(id: string): Promise<SessionInfo>
    disconnect(id: string): Promise<void>
  }
  fs: {
    list(target: FsTarget, path: string): Promise<DirListing>
    mkdir(target: FsTarget, path: string): Promise<void>
    rename(target: FsTarget, from: string, to: string): Promise<void>
    /** Lokal: Papierkorb; schlägt das fehl, wird mit `TRASH_UNAVAILABLE` abgelehnt – dann mit `permanent` erneut aufrufen. */
    remove(target: FsTarget, path: string, isDir: boolean, permanent?: boolean): Promise<void>
    chmod(target: FsTarget, path: string, mode: number, recursive: boolean): Promise<void>
    readText(target: FsTarget, path: string): Promise<TextFile>
    /** Legt eine leere Datei an; lehnt ab, wenn der Name schon vergeben ist (auch bei anderer Groß-/Kleinschreibung). */
    createFile(target: FsTarget, path: string): Promise<void>
    writeText(target: FsTarget, path: string, content: string, expectedMtime?: number): Promise<TextFile>
    drives(): Promise<string[]>
    openLocal(path: string): Promise<void>
    revealLocal(path: string): Promise<void>
    pickKeyFile(): Promise<string | undefined>
    pickFolder(): Promise<string | undefined>
  }
  transfer: {
    enqueue(sessionId: string, direction: TransferDirection, sources: string[], destDir: string): Promise<void>
    list(): Promise<TransferItem[]>
    cancel(id: string): Promise<void>
    /** Betrifft nur die Übertragungen der angegebenen Verbindung. */
    cancelAll(sessionId: string): Promise<void>
    retry(id: string): Promise<void>
    clearFinished(sessionId: string): Promise<void>
  }
  sync: {
    compare(opts: SyncOptions): Promise<SyncAction[]>
    execute(opts: SyncOptions, actions: SyncAction[]): Promise<{ errors: string[] }>
  }
  edit: {
    open(sessionId: string, remotePath: string): Promise<ExternalEditInfo>
    stop(id: string): Promise<void>
    list(): Promise<ExternalEditInfo[]>
  }
  term: {
    open(sessionId: string, cols: number, rows: number): Promise<string>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    close(id: string): void
  }
  app: {
    setTheme(theme: AppSettings['theme'], dark: boolean): void
    /** Meldet die Anzahl ungespeicherter Editor-Tabs (für die Rückfrage beim Beenden). */
    setDirty(count: number): void
    pathForFile(file: File): string
  }
  answer(requestId: string, value: unknown): void
  on<K extends keyof SshoreEvents>(channel: K, cb: (...args: SshoreEvents[K]) => void): () => void
}
