export type Category = 'STUDY' | 'DISTRACTION'
export type Classification = 'STUDY_ESTIMATED' | 'DISTRACTION_CANDIDATE' | 'UNKNOWN' | 'BREAK'
export type StudyType =
  'PROGRAMMING' | 'ONLINE_LECTURE' | 'DOCUMENT_WRITING' | 'EXAM_PREPARATION' | 'READING' | 'CUSTOM'

/** 운영체제별 감지 결과를 같은 모양으로 맞춘 것(명세 8.4). */
export interface ActiveApplication {
  /** 프로그램 식별자: macOS는 번들 ID, Windows는 실행 파일 이름(경로는 수집하지 않는다) */
  appId: string
  /** 규칙과 화면에 쓰는 표시 이름 */
  appName: string
  pid?: number
  /** Chrome일 때 주소창의 사이트 이름(도메인만, 예: github.com). 읽지 못했거나 꺼 두었으면 없다 */
  site?: string
  /**
   * 페이지 제목. 사용자가 제목 판단에 동의했고 AI가 그 사이트를 "이름만으로는 알 수 없음(애매함)"이라고 한 경우에만 읽어 판단에 쓴다.
   * 특정 사이트로 한정하지 않는다. 판단 요청에만 쓰고 저장·로그에 남기지 않는다.
   */
  title?: string
  /** Chrome이 공과사 화면(우리 서비스 주소)을 보고 있는 중 — 이 시간은 기록하지 않는다 */
  ownSite?: boolean
  observedAt: string
}

/** Helper가 Chrome에서 사이트 주소를 읽을 수 있는지. DENIED는 macOS 자동화 권한이 거부된 경우. */
export type SiteReadStatus = 'OK' | 'DENIED' | 'ERROR'

export interface ActivityDetector {
  /** 마지막으로 알게 된 사이트 읽기 상태(아직 모르면 null). 지원하지 않는 OS는 없다. */
  siteReadStatus?(): SiteReadStatus | null
  /** 설정(사이트 읽기·교육 콘텐츠 판단 동의)이 바뀐 것을 알린다. */
  applySettings?(): void
  getActiveApplication(): Promise<ActiveApplication | null>
  start(): Promise<void>
  stop(): Promise<void>
}

export type NotificationType = 'FIRST' | 'REPEAT'

export interface NotificationRecord {
  eventId: string
  notificationType: NotificationType
  occurredAt: string
  respondedAt?: string
}

export interface SessionInfo {
  id: number
  goal: string
  studyType: StudyType
  status: 'RUNNING' | 'PAUSED' | 'COMPLETED'
}

export interface NotificationConfig {
  enabled: boolean
  firstAlertSeconds: number
  repeatAlertSeconds: number
  /** 프로그램 이름 AI 판단 사전 동의(서버 설정). 꺼져 있으면 이름을 보내지 않고 분류하지 않는다(공부로 본다). */
  programCheckConsent?: boolean
  /** 애매한 경우의 페이지 제목 AI 판단 사전 동의. 꺼져 있으면 페이지 제목을 읽지도 보내지도 않는다. */
  contentCheckConsent?: boolean
}

/** 프로그램 이름만 보고 한 AI 판단. AMBIGUOUS는 이름만으로 알 수 없는 사이트(예: 영상·커뮤니티·검색), UNKNOWN은 판단하지 못한 경우. */
export type ProgramVerdict = 'STUDY' | 'DISTRACTION' | 'AMBIGUOUS' | 'UNKNOWN'

/** 이름 판단 결과. AMBIGUOUS이면 fallback은 제목을 판단할 수 없을 때(동의하지 않음·제목을 못 읽음) 대신 쓸 값이다. */
export interface ProgramJudgement {
  verdict: ProgramVerdict
  fallback?: 'STUDY' | 'DISTRACTION'
}

/** 애매한 경우에 페이지 제목을 보고 한 AI 판단. */
export type ContentVerdict = 'EDUCATIONAL' | 'NOT_EDUCATIONAL' | 'UNKNOWN'

/** 딴짓 흐름 상태(edit.md 5.7). */
export type EpisodeStatus = 'ACTIVE' | 'RECOVERY_PENDING' | 'COMPLETED'

/** 서버와 동기화하는 딴짓 흐름 상태(시간·횟수는 서버가 연결된 활동에서 계산한다). */
export interface EpisodeState {
  key: string
  status: EpisodeStatus
  firstAlertedAt?: string
  lastAlertedAt?: string
}

/** 서버가 저장한 딴짓 흐름(Helper 재실행 때 복구에 쓴다). */
export interface RemoteEpisode extends EpisodeState {
  id: number
  startedAt: string | null
  lastDistractionEndedAt: string | null
  totalDistractionCandidateSeconds: number
}

export interface QueuedActivity {
  /** 이 딴짓 후보가 속한 딴짓 흐름의 키(딴짓 후보에만 붙는다) */
  episodeKey?: string
  /** 서버가 중복 저장을 막는 멱등 키 */
  eventId: string
  sessionId: number
  appId: string
  appName: string
  startedAt: string
  endedAt: string
  classification: Classification
}

export type Connection = 'online' | 'offline'
export type Tracking = 'tracking' | 'no-session' | 'paused' | 'idle' | 'inactive'

/** 엔진의 현재 상태(화면·트레이에 보여 주는 값). */
export interface EngineState {
  connection: Connection
  session: SessionInfo | null
  current: { appName: string; category: Category | null } | null
  tracking: Tracking
  queued: number
  sentTotal: number
  lastSyncAt: string | null
  lastError: string | null
}
