import type { HelperBridge } from '../shared'

declare global {
  interface Window {
    helper: HelperBridge
  }
}
export {}
