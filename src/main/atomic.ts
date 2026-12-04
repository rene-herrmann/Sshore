/**
 * Atomares Schreiben über eine temporäre Nachbardatei (ohne Electron-Abhängigkeiten, daher testbar).
 *
 * Ablauf: Datei neben dem Ziel anlegen, schreiben, Besitzer und Rechte der alten Datei übernehmen, dann das Ziel ersetzen.
 * Bricht etwas ab, bleibt das Original unverändert. Symlinks werden aufgelöst, damit der Link erhalten bleibt
 * und die eigentliche Datei ersetzt wird.
 *
 * Nicht übernommen werden ACLs, erweiterte Attribute und Hardlinks: die neue Datei ist ein neuer Eintrag im Ordner.
 */

/** Minimale Schnittstelle, die sowohl das lokale Dateisystem als auch SFTP bereitstellen. */
export interface AtomicFs {
  /** Löst Symlinks auf und liefert Rechte und Besitzer der vorhandenen Datei (fehlen, wenn es sie noch nicht gibt). */
  resolve(path: string): Promise<{ target: string; mode?: number; owner?: { uid: number; gid: number } }>
  /**
   * Legt die (leere) temporäre Datei an; scheitert mit "Permission denied", wenn der Ordner nicht beschreibbar ist.
   * Mit `mode` entsteht sie gleich mit diesen Rechten, damit der Inhalt nie kurz breiter lesbar ist als das Original.
   */
  create(path: string, mode?: number): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  /** Übernimmt den Besitzer, soweit erlaubt (nicht übernehmbare Teile werden still ausgelassen). Optional. */
  chown?(path: string, uid: number, gid: number): Promise<void>
  /** Ersetzt `to` durch `from`. */
  replace(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
}

/**
 * Pfad einer versteckten Hilfsdatei im selben Ordner wie `path` (z. B. `/ordner/.sshore-1a2b3c4d.part`).
 * Der Name ist kurz und unabhängig vom Zielnamen, damit auch Dateien mit sehr langen Namen schreibbar bleiben.
 */
export function siblingPath(path: string, id: string, ext: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return `${path.slice(0, cut + 1)}.sshore-${id.slice(0, 8)}.${ext}`
}

/** Name der temporären Zieldatei: Übertragungen landen erst nach Abschluss unter dem echten Namen. */
export function partPath(path: string, id: string): string {
  return siblingPath(path, id, 'part')
}

/** Erkennt Hilfsdateien von `siblingPath` (z. B. nach einem Absturz liegen gebliebene), damit Vergleiche sie übergehen. */
export function isHelperName(name: string): boolean {
  return /^\.sshore-[^/\\]{1,8}\.(part|bak)$/.test(name)
}

/** Erkennt "Zugriff verweigert" bei lokalen (EACCES/EPERM) und SFTP-Fehlern (Meldung des Servers). */
export function isPermissionDenied(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null
  if (err?.code === 'EACCES' || err?.code === 'EPERM') return true
  return typeof err?.message === 'string' && /permission denied/i.test(err.message)
}

/**
 * Schreibt über `write(dest)` atomar in `path`.
 * `finish(dest)` läuft vor dem Austausch (z. B. Änderungsdatum setzen).
 *
 * Darf im Ordner keine Datei angelegt werden (Datei beschreibbar, Ordner nicht), wird wie früher direkt in die
 * vorhandene Datei geschrieben. Das Ergebnis sagt, welcher Weg genommen wurde.
 */
export async function atomicWrite(
  afs: AtomicFs,
  path: string,
  id: string,
  write: (dest: string) => Promise<void>,
  finish?: (dest: string) => Promise<void>
): Promise<'atomic' | 'direct'> {
  const { target, mode, owner } = await afs.resolve(path)
  const tmp = partPath(target, id)

  let canCreateTemp = true
  try {
    // Während des Schreibens muss der Besitzer lesen und schreiben können, auch wenn das Original schreibgeschützt ist
    await afs.create(tmp, mode === undefined ? undefined : mode | 0o600)
  } catch (e) {
    if (!isPermissionDenied(e)) throw e
    canCreateTemp = false
  }

  if (canCreateTemp) {
    try {
      await write(tmp)
      // erst Besitzer, dann Rechte: ein chown kann setuid/setgid-Bits wieder löschen
      if (owner) await afs.chown?.(tmp, owner.uid, owner.gid)
      if (mode !== undefined) await afs.chmod(tmp, mode)
      await finish?.(tmp)
      await afs.replace(tmp, target)
      return 'atomic'
    } catch (e) {
      await afs.remove(tmp).catch(() => undefined)
      throw e
    }
  }

  await write(target)
  await finish?.(target)
  return 'direct'
}

/** Wartet, bis ein Schreib-Stream sein Ziel wirklich geschlossen hat (nötig vor Rechte-Änderung und Austausch). */
export function waitClosed(stream: NodeJS.WritableStream & { closed?: boolean; destroyed?: boolean }): Promise<void> {
  if (stream.closed || stream.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    stream.once('close', () => resolve())
    // Sicherheitsnetz: manche Streams melden 'close' nicht
    setTimeout(resolve, 2000).unref()
  })
}
