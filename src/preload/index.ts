// 렌더러에 포커스 조회·구독과 기기 연결 함수만 노출한다. 토큰은 메인 프로세스 밖으로 나오지 않는다.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { ActiveApplication, DeviceInfo, PairResult } from '../core/types'

const api = {
  getFocus: (): Promise<ActiveApplication | null> => ipcRenderer.invoke('focus:get'),
  onFocus(cb: (app: ActiveApplication | null) => void): () => void {
    const handler = (_e: IpcRendererEvent, app: ActiveApplication | null): void => cb(app)
    ipcRenderer.on('focus:changed', handler)
    return () => ipcRenderer.removeListener('focus:changed', handler)
  },
  pair: (code: string): Promise<PairResult> => ipcRenderer.invoke('device:pair', code),
  getDeviceInfo: (): Promise<DeviceInfo> => ipcRenderer.invoke('device:info'),
  unpair: (): Promise<void> => ipcRenderer.invoke('device:unpair')
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (contextIsolation이 꺼진 경우를 위한 스캐폴드 기본 분기)
  window.electron = electronAPI
  // @ts-ignore
  window.api = api
}
