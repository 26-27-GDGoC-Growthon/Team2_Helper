import { ElectronAPI } from '@electron-toolkit/preload'
import type { ActiveApplication, DeviceInfo, PairResult } from '../core/types'

interface PreloadApi {
  getFocus(): Promise<ActiveApplication | null>
  onFocus(cb: (app: ActiveApplication | null) => void): () => void
  pair(code: string): Promise<PairResult>
  getDeviceInfo(): Promise<DeviceInfo>
  unpair(): Promise<void>
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: PreloadApi
  }
}
