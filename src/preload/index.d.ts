import { ElectronAPI } from '@electron-toolkit/preload'
import type { ActiveApplication } from '../core/types'

interface PreloadApi {
  getFocus(): Promise<ActiveApplication | null>
  onFocus(cb: (app: ActiveApplication | null) => void): () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: PreloadApi
  }
}
