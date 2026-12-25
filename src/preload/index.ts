import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectRequest, HelperBridge, LinkStartRequest, ViewState } from '../shared'

// Renderer에는 아래 제한된 함수만 노출한다(Node·Electron 객체는 넘기지 않는다).
const bridge: HelperBridge = {
  getState: () => ipcRenderer.invoke('helper:get-state'),
  onState(cb) {
    const handler = (_e: unknown, s: ViewState) => cb(s)
    ipcRenderer.on('helper:state', handler)
    return () => ipcRenderer.removeListener('helper:state', handler)
  },
  connect: (req: ConnectRequest) => ipcRenderer.invoke('helper:connect', req),
  linkStart: (req: LinkStartRequest) => ipcRenderer.invoke('helper:link-start', req),
  linkCancel: () => ipcRenderer.invoke('helper:link-cancel'),
  linkReopen: () => ipcRenderer.invoke('helper:link-reopen'),
  disconnect: () => ipcRenderer.invoke('helper:disconnect'),
  setAutoLaunch: (on: boolean) => ipcRenderer.invoke('helper:set-auto-launch', on),
  openWeb: (path?: string) => ipcRenderer.invoke('helper:open-web', path),
  setFocusBrowser: (on: boolean) => ipcRenderer.invoke('helper:set-focus-browser', on),
  setReadChromeSite: (on: boolean) => ipcRenderer.invoke('helper:set-read-chrome-site', on),
  openAutomationSettings: () => ipcRenderer.invoke('helper:open-automation-settings'),
  testNotification: () => ipcRenderer.invoke('helper:test-notification'),
  quit: () => ipcRenderer.invoke('helper:quit'),
}

contextBridge.exposeInMainWorld('helper', bridge)
