// 설정과 기기 토큰을 userData의 config.json에 저장한다. 토큰은 OS 암호화(safeStorage)로 감싸서 넣는다.
import { app, safeStorage } from 'electron'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface TextStore {
  read(): string | null
  write(text: string): void
}

/** 임시 파일에 쓴 뒤 이름을 바꿔서, 쓰는 도중 꺼져도 파일이 깨지지 않게 한다 */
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
        // Windows 등 권한 변경이 안 되는 환경은 무시
      }
    }
  }
}

export interface StoredConfig {
  serverUrl: string
  deviceId: number | null
  deviceName: string
  /** safeStorage로 암호화한 기기 토큰(base64) */
  tokenEnc: string | null
}

const DEFAULTS: StoredConfig = {
  serverUrl: import.meta.env.MAIN_VITE_SERVER_URL ?? 'http://localhost:8080',
  deviceId: null,
  deviceName: '',
  tokenEnc: null
}

export class ConfigStore {
  private readonly file = fileStore('config.json')
  private cfg: StoredConfig = { ...DEFAULTS }

  constructor() {
    try {
      const raw = this.file.read()
      if (raw) this.cfg = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<StoredConfig>) }
    } catch {
      // 깨진 설정은 기본값으로 시작한다
    }
  }

  get(): StoredConfig {
    return this.cfg
  }

  update(patch: Partial<StoredConfig>): void {
    this.cfg = { ...this.cfg, ...patch }
    this.file.write(JSON.stringify(this.cfg, null, 2))
  }

  hasToken(): boolean {
    return this.cfg.tokenEnc !== null
  }

  getToken(): string | null {
    if (!this.cfg.tokenEnc || !safeStorage.isEncryptionAvailable()) return null
    try {
      return safeStorage.decryptString(Buffer.from(this.cfg.tokenEnc, 'base64'))
    } catch {
      return null
    }
  }

  /** 암호화를 쓸 수 없으면 평문으로 내려가지 않고 오류를 던진다 */
  setToken(token: string): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('ENCRYPTION_UNAVAILABLE')
    this.update({ tokenEnc: safeStorage.encryptString(token).toString('base64') })
  }

  /** 연결 해제: 토큰과 기기 정보를 지운다 */
  clearDevice(): void {
    this.update({ tokenEnc: null, deviceId: null, deviceName: '' })
  }
}
