import type { EngineState } from './core/types'

/** 메인 프로세스가 화면(Renderer)에 보여 주는 값. 토큰 같은 비밀은 절대 포함하지 않는다. */
export interface ViewState {
  paired: boolean
  /** 웹에서 연결이 해제되어 토큰을 버린 직후 */
  revoked: boolean
  serverUrl: string
  webUrl: string
  deviceName: string
  platform: 'MACOS' | 'WINDOWS' | 'UNSUPPORTED'
  version: string
  autoLaunch: boolean
  /** 딴짓이 감지되면 Chrome을 앞으로 가져오기 */
  focusBrowser: boolean
  /** Chrome 사이트(도메인) 이름으로 구분하기 */
  readChromeSite: boolean
  /** Chrome 사이트 읽기 상태: DENIED면 macOS 자동화 권한이 거부돼 YouTube 같은 사이트를 구분하지 못한다. 아직 모르면 null */
  chromeAccess: 'OK' | 'DENIED' | null
  /** 개발 실행(패키징 전)에서는 로그인 시 자동 시작을 켤 수 없다 */
  canAutoLaunch: boolean
  engine: EngineState | null
  /** "웹에서 연결하기"가 진행 중이면 그 상태(비밀 값은 넣지 않는다) */
  link: LinkState | null
  /** 연결 코드 인자로 자동 연결하려다 실패한 이유(설치 명령으로 연결할 때) */
  connectError: string | null
}

export interface LinkState {
  /** 웹 승인 화면에도 보이는 4글자 확인 코드 */
  confirmCode: string
  expiresAt: string
  status: 'WAITING' | 'DENIED' | 'EXPIRED' | 'ERROR'
  error?: string
}

export interface ConnectRequest {
  serverUrl: string
  webUrl: string
  code: string
  deviceName: string
}

export interface LinkStartRequest {
  serverUrl: string
  webUrl: string
  deviceName: string
}

export type ConnectResult = { ok: true } | { ok: false; error: string }

/** 알림 테스트 결과. shown=시스템이 표시했다고 알림, failed=시스템이 거부, unknown=확인할 수 없음(표시 여부는 직접 확인) */
export type NotifyTestResult =
  | { status: 'shown' }
  | { status: 'unknown' }
  | { status: 'unsupported' }
  | { status: 'failed'; detail: string }

export interface HelperBridge {
  getState(): Promise<ViewState>
  onState(cb: (s: ViewState) => void): () => void
  connect(req: ConnectRequest): Promise<ConnectResult>
  /** 웹 승인으로 연결을 시작한다(브라우저가 열리고, 승인되면 자동으로 연결된다). */
  linkStart(req: LinkStartRequest): Promise<ConnectResult>
  linkCancel(): Promise<void>
  /** 승인 화면을 브라우저에서 다시 연다. */
  linkReopen(): Promise<void>
  disconnect(): Promise<void>
  setAutoLaunch(on: boolean): Promise<void>
  setFocusBrowser(on: boolean): Promise<void>
  setReadChromeSite(on: boolean): Promise<void>
  /** macOS 시스템 설정의 "자동화" 화면을 연다(Chrome 제어 권한을 켜는 곳). */
  openAutomationSettings(): Promise<void>
  /** 웹을 연다. path는 '/download'(연결 코드 만드는 곳)만 허용하고, 그 밖은 첫 화면. */
  openWeb(path?: string): Promise<void>
  testNotification(): Promise<NotifyTestResult>
  quit(): Promise<void>
}
