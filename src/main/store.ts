import { app, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { type AppSettings, DEFAULT_SETTINGS, type SiteInput, type SiteProfile } from '@shared/types'
import { hostKey, normalizeSite } from '@shared/profile'
import { sanitizeSettings } from '@shared/settings'

interface StoredProfile extends Omit<SiteProfile, 'hasSecret'> {
  /** base64 des über safeStorage verschlüsselten Geheimnisses */
  secret?: string
}

interface StoreData {
  profiles: StoredProfile[]
  knownHosts: Record<string, string>
  settings: AppSettings
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

class Store {
  private data: StoreData = { profiles: [], knownHosts: {}, settings: { ...DEFAULT_SETTINGS } }
  private file = ''
  private timer: NodeJS.Timeout | null = null
  /** Serialisiert Schreibzugriffe, damit sich parallele flush()-Aufrufe nicht überlappen. */
  private writing: Promise<void> = Promise.resolve()
  /** false, wenn die vorhandene Datei weder lesbar noch gesichert werden konnte: dann wird sie nicht überschrieben. */
  private persist = true
  private loadWarning: string | undefined

  /** Hinweis auf ein Problem beim Laden (einmalig abholbar, damit die Oberfläche es anzeigen kann). */
  takeLoadWarning(): string | undefined {
    const w = this.loadWarning
    this.loadWarning = undefined
    return w
  }

  async load(): Promise<void> {
    this.file = join(app.getPath('userData'), 'sshore-data.json')
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') await this.setAside('nicht lesbar')
      return // erste Ausführung (oder nicht lesbar): mit Defaults starten
    }
    try {
      const raw: unknown = JSON.parse(text)
      if (!isRecord(raw)) throw new Error('unerwartetes Format')
      this.data = {
        profiles: Array.isArray(raw.profiles)
          ? (raw.profiles.filter((p) => isRecord(p) && typeof p.id === 'string') as unknown as StoredProfile[])
          : [],
        knownHosts: isRecord(raw.knownHosts) ? (raw.knownHosts as Record<string, string>) : {},
        settings: sanitizeSettings(raw.settings)
      }
    } catch {
      // Defekte Datei nicht stillschweigend überschreiben: beiseite legen, damit Profile gerettet werden können.
      await this.setAside('defekt')
    }
  }

  /**
   * Die vorhandene Datei lässt sich nicht verwenden (defekt oder nicht lesbar). Sie wird beiseite geschoben, bevor das
   * nächste Speichern sie ersetzt; Kopieren ginge bei fehlenden Leserechten nicht. Gelingt auch das Verschieben nicht,
   * bleibt sie unangetastet und es wird in dieser Sitzung nichts gespeichert.
   */
  private async setAside(reason: 'defekt' | 'nicht lesbar'): Promise<void> {
    const backup = `${this.file}.${reason === 'defekt' ? 'corrupt' : 'unreadable'}-${Date.now()}`
    const moved = await fs.rename(this.file, backup).then(
      () => true,
      () => false
    )
    if (moved) {
      this.loadWarning = `Der Datenspeicher war ${reason} und wurde nach ${backup} verschoben. Profile und Einstellungen beginnen neu.`
    } else {
      this.persist = false
      this.loadWarning = `Der Datenspeicher ist ${reason}. Änderungen an Profilen und Einstellungen werden in dieser Sitzung nicht gespeichert.`
    }
    console.error(`[sshore] ${this.loadWarning}`)
  }

  private scheduleSave(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.flush().catch((e) => console.error('[sshore] Speichern fehlgeschlagen:', e))
    }, 150)
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.file || !this.persist) return Promise.resolve()
    const json = JSON.stringify(this.data, null, 2)
    const run = async (): Promise<void> => {
      const tmp = this.file + '.tmp'
      await fs.mkdir(dirname(this.file), { recursive: true })
      await fs.writeFile(tmp, json, { mode: 0o600 })
      await fs.rename(tmp, this.file)
    }
    this.writing = this.writing.then(run, run)
    return this.writing
  }

  // ---------- Profile ----------
  private strip(p: StoredProfile): SiteProfile {
    const { secret, ...rest } = p
    return { ...rest, hasSecret: !!secret }
  }

  listProfiles(): SiteProfile[] {
    return this.data.profiles.map((p) => this.strip(p))
  }

  getProfile(id: string): StoredProfile | undefined {
    return this.data.profiles.find((p) => p.id === id)
  }

  /** Sicheres Speichern ist nur mit einem echten Schlüsselbund möglich (nicht mit dem Klartext-Fallback unter Linux). */
  canEncrypt(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (process.platform === 'linux') return safeStorage.getSelectedStorageBackend() !== 'basic_text'
    return true
  }

  decryptSecret(p: StoredProfile | undefined): string | undefined {
    if (!p?.secret) return undefined
    try {
      return safeStorage.decryptString(Buffer.from(p.secret, 'base64'))
    } catch {
      return undefined
    }
  }

  saveProfile(input: SiteInput): SiteProfile {
    const site = normalizeSite(input)
    const existing = input.id ? this.getProfile(input.id) : undefined
    // Ändert sich das Ziel (Host/Port/Benutzer), gilt das gespeicherte Geheimnis nicht mehr.
    const sameTarget = !!existing && existing.host === site.host && existing.port === site.port && existing.username === site.username
    let secret = sameTarget ? existing?.secret : undefined

    if (input.saveSecret === false) {
      secret = undefined
    } else if (input.secret && input.saveSecret) {
      if (!this.canEncrypt()) {
        throw new Error(
          'Sicheres Speichern ist auf diesem System nicht verfügbar (kein Schlüsselbund gefunden). Das Passwort wird nicht gespeichert.'
        )
      }
      secret = safeStorage.encryptString(input.secret).toString('base64')
    }

    const bookmarks = Array.isArray(input.bookmarks) ? input.bookmarks.filter((b): b is string => typeof b === 'string') : undefined
    const profile: StoredProfile = {
      ...site,
      id: existing?.id ?? randomUUID(),
      bookmarks: bookmarks ?? existing?.bookmarks ?? [],
      secret
    }
    if (existing) this.data.profiles[this.data.profiles.indexOf(existing)] = profile
    else this.data.profiles.push(profile)
    this.scheduleSave()
    return this.strip(profile)
  }

  deleteProfile(id: string): void {
    this.data.profiles = this.data.profiles.filter((p) => p.id !== id)
    this.scheduleSave()
  }

  duplicateProfile(id: string): SiteProfile | undefined {
    const p = this.getProfile(id)
    if (!p) return undefined
    const copy: StoredProfile = { ...p, id: randomUUID(), name: `${p.name} (Kopie)`, bookmarks: [...p.bookmarks] }
    this.data.profiles.push(copy)
    this.scheduleSave()
    return this.strip(copy)
  }

  setBookmarks(id: string, bookmarks: string[]): void {
    const p = this.getProfile(id)
    if (!p) return
    p.bookmarks = bookmarks.filter((b) => typeof b === 'string')
    this.scheduleSave()
  }

  // ---------- Known Hosts ----------
  getKnownHost(host: string, port: number): string | undefined {
    return this.data.knownHosts[hostKey(host, port)]
  }

  setKnownHost(host: string, port: number, fingerprint: string): void {
    this.data.knownHosts[hostKey(host, port)] = fingerprint
    this.scheduleSave()
  }

  // ---------- Settings ----------
  getSettings(): AppSettings {
    return this.data.settings
  }

  setSettings(patch: Partial<AppSettings>): AppSettings {
    this.data.settings = sanitizeSettings({ ...this.data.settings, ...(isRecord(patch) ? patch : {}) }, this.data.settings)
    this.scheduleSave()
    return this.data.settings
  }
}

export const store = new Store()
