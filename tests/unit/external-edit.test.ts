import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ tmp: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => h.tmp },
  dialog: { showMessageBox: vi.fn() },
  shell: { openPath: async () => '' }
}))
vi.mock('../../src/main/prompts', () => ({ emit: vi.fn() }))
vi.mock('../../src/main/open-guard', () => ({ confirmRiskyOpen: async () => true }))
vi.mock('../../src/main/sessions', () => ({
  sessions: {
    get: () => ({
      onClose: [],
      remote: {
        stat: async () => ({ mtime: 1000 }),
        sftp: { createReadStream: () => Readable.from(['Inhalt']) }
      }
    })
  }
}))

import { externalEditor } from '../../src/main/external-edit'

beforeEach(() => {
  h.tmp = mkdtempSync(join(tmpdir(), 'sshore-ee-'))
})
afterEach(async () => {
  await externalEditor.stopAll()
  rmSync(h.tmp, { recursive: true, force: true })
})

describe('ExternalEditor.hasUnsynced', () => {
  it('meldet eine gespeicherte, noch nicht bemerkte Änderung, nicht aber ein bloßes Anfassen', async () => {
    const info = await externalEditor.open('s', '/r/a.txt')
    expect(externalEditor.hasUnsynced()).toBe(false)

    const later = new Date(Date.now() + 60_000)
    utimesSync(info.localPath, later, later) // nur die Änderungszeit ändert sich
    expect(externalEditor.hasUnsynced()).toBe(false)

    writeFileSync(info.localPath, 'Geändert')
    utimesSync(info.localPath, new Date(Date.now() + 120_000), new Date(Date.now() + 120_000))
    expect(externalEditor.hasUnsynced()).toBe(true)
  })

  it('behält beim Beenden die Datei mit einer unbemerkten Änderung, räumt sonst auf', async () => {
    const clean = await externalEditor.open('s', '/r/clean.txt')
    const dirty = await externalEditor.open('s', '/r/dirty.txt')
    writeFileSync(dirty.localPath, 'Geändert')
    utimesSync(dirty.localPath, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000))

    await externalEditor.stopAll()

    expect(existsSync(clean.localPath)).toBe(false)
    expect(readFileSync(dirty.localPath, 'utf8')).toBe('Geändert')
  })
})
