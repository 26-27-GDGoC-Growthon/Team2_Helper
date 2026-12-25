import { app, safeStorage } from 'electron'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TextStore } from '../core/queue'

/** 임시 파일에 쓴 뒤 이름을 바꿔서, 쓰는 도중 꺼져도 파일이 깨지지 않게 한다. */
export function fileStore(name: string, mode = 0o600): TextStore {
  const dir = app.getPath('userData')
  const path = join(dir, name)
  return {
    read: () => (existsSync(path) ? readFileSync(path, 'utf8') : null),
    write(text) {
      mkdirSync(dir, { recursive: true })
      const tmp = `${path}.tmp`
      writeFileSync(tmp, text, { mode })
      renameSync(tmp, path)
      try {
        chmodSync(path, mode)
      } catch {
        /* Windows 등에서는 무시 */
      }
    },
  }
}

export interface StoredConfig {
  serverUrl: string
  webUrl: string
  /** 딴짓이 감지되면 Chrome으로 공과사 공부 화면을 열어 앞으로 가져온다 */
  focusBrowser: boolean
  /** Chrome 주소창의 도메인만 읽어 사이트 단위로 딴짓을 구분한다(경로·검색어는 읽지도 저장하지도 않는다) */
  readChromeSite: boolean
  deviceId: number | null
  deviceName: string
  /** OS 키체인/DPAPI로 암호화한 기기 토큰(base64). 암호화를 쓸 수 없으면 비어 있다. */
  tokenEnc: string | null
  /** 암호화를 쓸 수 없을 때만(권한 0600 파일) 저장하는 평문 토큰 */
  tokenPlain: string | null
}

/** 예전 설치본이 저장해 둔 웹 주소 → 지금 주소 */
const MOVED_WEB_URLS: Record<string, string> = {
  'https://gonggwasa-test.vercel.app': 'https://gonggwasa.vercel.app',
}

const DEFAULTS: StoredConfig = {
  serverUrl: __DEFAULT_SERVER_URL__,
  webUrl: __DEFAULT_WEB_URL__,
  focusBrowser: true,
  readChromeSite: true,
  deviceId: null,
  deviceName: '',
  tokenEnc: null,
  tokenPlain: null,
}

/**
 * 기기 토큰을 OS 암호화(Electron safeStorage)로 보관할지. macOS에서는 서명되지 않은 앱이 키체인을 쓰면 설치·업데이트 뒤 첫 실행마다
 * "키체인 항목 사용 허용? 암호 입력 · 항상 허용/허용/거부" 창이 떠서 쓰지 않는다. 대신 권한 0600 파일(`tokenPlain`)에 보관한다
 * (이 토큰은 하트비트·활동 기록 전송만 되는 기기 전용이고 웹에서 해제할 수 있다). Windows(DPAPI)는 묻지 않으므로 그대로 쓴다.
 */
const USE_OS_ENCRYPTION = process.platform !== 'darwin'

export class ConfigStore {
  private readonly store = fileStore('config.json')
  private cfg: StoredConfig

  constructor() {
    this.cfg = { ...DEFAULTS }
    try {
      const raw = this.store.read()
      if (raw)
        this.cfg = {
          ...DEFAULTS,
          ...(JSON.parse(raw) as Partial<StoredConfig>),
        }
    } catch {
      /* 깨진 설정은 기본값으로 */
    }
    const moved = MOVED_WEB_URLS[this.cfg.webUrl.replace(/\/+$/, '')]
    if (moved) this.cfg = { ...this.cfg, webUrl: moved }
  }

  get(): StoredConfig {
    return this.cfg
  }

  update(patch: Partial<StoredConfig>): void {
    this.cfg = { ...this.cfg, ...patch }
    this.store.write(JSON.stringify(this.cfg, null, 2))
  }

  getToken(): string | null {
    const { tokenEnc, tokenPlain } = this.cfg
    if (tokenEnc && USE_OS_ENCRYPTION && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(tokenEnc, 'base64'))
      } catch {
        return null
      }
    }
    return tokenPlain
  }

  setToken(token: string | null): void {
    if (!token) return this.update({ tokenEnc: null, tokenPlain: null })
    if (USE_OS_ENCRYPTION && safeStorage.isEncryptionAvailable()) {
      this.update({
        tokenEnc: safeStorage.encryptString(token).toString('base64'),
        tokenPlain: null,
      })
    } else {
      this.update({ tokenEnc: null, tokenPlain: token })
    }
  }
}
