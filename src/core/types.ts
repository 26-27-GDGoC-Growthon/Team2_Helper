// OS마다 다른 "맨 앞 프로그램" 감지 결과를 같은 모양으로 맞춘 타입과 감지기 인터페이스, 렌더러와 공유하는 연결 상태 타입.

export interface ActiveApplication {
  /** macOS는 번들 ID, Windows는 실행 파일 이름(경로는 수집하지 않는다) */
  appId: string
  /** 화면에 보여 줄 이름 */
  appName: string
  pid?: number
  observedAt: string
}

export interface ActivityDetector {
  getActiveApplication(): Promise<ActiveApplication | null>
  start(): Promise<void>
  stop(): Promise<void>
}

export type PairResult = { ok: true } | { ok: false; error: string }

/** 렌더러에는 토큰 대신 "연결됐는지"만 알려 준다 */
export interface DeviceInfo {
  paired: boolean
  deviceName: string | null
}
