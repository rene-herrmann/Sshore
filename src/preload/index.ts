import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { SshoreApi } from '@shared/api'
import { EVENT_CHANNELS } from '@shared/events'

function cleanError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e)
  return new Error(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
}

const inv =
  (channel: string) =>
  async (...args: unknown[]) => {
    try {
      return await ipcRenderer.invoke(channel, ...args)
    } catch (e) {
      throw cleanError(e)
    }
  }
const send =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.send(channel, ...args)

const api: SshoreApi = {
  platform: process.platform,
  profiles: {
    list: inv('profiles:list'),
    save: inv('profiles:save'),
    delete: inv('profiles:delete'),
    duplicate: inv('profiles:duplicate'),
    setBookmarks: inv('profiles:setBookmarks')
  },
  settings: { get: inv('settings:get'), set: inv('settings:set') },
  session: {
    connect: inv('session:connect'),
    reconnect: inv('session:reconnect'),
    disconnect: inv('session:disconnect')
  },
  fs: {
    list: inv('fs:list'),
    mkdir: inv('fs:mkdir'),
    rename: inv('fs:rename'),
    remove: inv('fs:remove'),
    chmod: inv('fs:chmod'),
    readText: inv('fs:readText'),
    createFile: inv('fs:createFile'),
    writeText: inv('fs:writeText'),
    drives: inv('fs:drives'),
    openLocal: inv('fs:openLocal'),
    revealLocal: inv('fs:revealLocal'),
    pickKeyFile: inv('fs:pickKeyFile'),
    pickFolder: inv('fs:pickFolder')
  },
  transfer: {
    enqueue: inv('transfer:enqueue'),
    list: inv('transfer:list'),
    cancel: inv('transfer:cancel'),
    cancelAll: inv('transfer:cancelAll'),
    retry: inv('transfer:retry'),
    clearFinished: inv('transfer:clearFinished')
  },
  sync: { compare: inv('sync:compare'), execute: inv('sync:execute') },
  edit: { open: inv('edit:open'), stop: inv('edit:stop'), list: inv('edit:list') },
  term: {
    open: inv('term:open'),
    write: send('term:write'),
    resize: send('term:resize'),
    close: send('term:close')
  },
  app: {
    setTheme: send('app:setTheme'),
    setDirty: send('app:setDirty'),
    pathForFile: (file: File) => webUtils.getPathForFile(file)
  },
  answer: (requestId, value) => ipcRenderer.send('prompt:answer', requestId, value),
  on: (channel, cb) => {
    // nur bekannte Kanäle durchreichen
    if (!EVENT_CHANNELS.includes(channel)) return () => undefined
    const listener = (_e: unknown, ...args: unknown[]): void => (cb as (...a: unknown[]) => void)(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
