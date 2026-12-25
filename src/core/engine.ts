import { ApiError, NetworkError, type HelperApi } from './api'
import { canonicalAppName, ruleKey } from './appNames'
import { DISTRACTION_NOTIFICATION_CONFIG } from './policy'
import { ChromeGapFiller } from './chromeGap'
import type { ActivityQueue } from './queue'
import { SegmentTracker, type Segment } from './tracker'
import type {
  ActivityDetector,
  NotificationRecord,
  EpisodeState,
  Category,
  Classification,
  ContentVerdict,
  EngineState,
  NotificationConfig,
  ProgramJudgement,
  SessionInfo,
} from './types'

export type { EngineState } from './types'

export interface ConfigCache {
  notification: NotificationConfig
  /** 프로그램 이름 판단 결과(키: 공부 유형|이름). 재시작해도 같은 이름을 다시 묻지 않는다. */
  verdicts?: Record<string, string>
}

/**
 * 보관하는 이름 판단: 공부 / 딴짓 / 애매함(제목 판단이 없을 때 쓸 기본값 포함). 애매함은 "AMBIGUOUS:STUDY"처럼 기본값을 붙여 적는다.
 */
type Stored = 'STUDY' | 'DISTRACTION' | 'AMBIGUOUS:STUDY' | 'AMBIGUOUS:DISTRACTION'
const STORED: readonly string[] = ['STUDY', 'DISTRACTION', 'AMBIGUOUS:STUDY', 'AMBIGUOUS:DISTRACTION']

export interface EnginePorts {
  api: HelperApi
  detector: ActivityDetector
  queue: ActivityQueue
  /** 현재 시각(ms). 테스트에서 가짜 시계로 바꿔 끼운다. */
  now(): number
  /** 사용자가 마지막으로 입력한 뒤 지난 초(시스템 유휴 시간) */
  idleSeconds(): number
  /** 시스템 알림. sessionId는 알림을 눌렀을 때 열 공부 화면을 고르는 데 쓴다. */
  notify(title: string, body: string, sessionId?: number): void
  newId(): string
  /** 토큰이 폐기되어(401) 더 이상 서버와 통신할 수 없을 때 */
  onRevoked(): void
  /** 마지막으로 받은 알림 설정과 프로그램 판단 결과를 디스크에 보관/복원(오프라인에서도 분류와 알림을 유지) */
  cache?: { load(): ConfigCache | null; save(v: ConfigCache): void }
  log?(msg: string): void
}

export interface EngineOptions {
  version: string
  /** 이 시간(초) 입력이 없으면 자리 비움으로 보고 기록하지 않는다 */
  idleThresholdSeconds: number
  /** 이 시간(초) 입력이 없어도 창은 보고 있는 것으로 본다. 이때 딴짓 후보 프로그램은 공부로 친다(가만히 읽거나 보는 중) */
  quietSeconds: number
  /** 다른 프로그램이 이 시간(ms) 이상 이어져야 그 프로그램으로 바뀐 것으로 본다. 그보다 짧게 스친 것(창 전환)은 앞 프로그램에 합친다 */
  glanceMs: number
  maxSegmentMs: number
  minSegmentMs: number
  /** 이 ID로 시작하는 활성 프로그램은 Helper 자신이므로 기록하지 않는다 */
  selfAppIds: string[]
}

/** 웹 화면을 볼 수 있는 브라우저(번들 ID는 소문자로, Windows는 실행 파일 이름) */
const BROWSERS = new Set([
  'com.google.chrome',
  'com.google.chrome.canary',
  'chrome.exe',
  'com.apple.safari',
  'com.microsoft.edgemac',
  'msedge.exe',
  'org.mozilla.firefox',
  'firefox.exe',
  'com.brave.browser',
  'brave.exe',
])
const isBrowser = (appId: string) => BROWSERS.has(appId.toLowerCase())

/**
 * 실시간 알림이 연결돼 있을 때 세션·설정을 다시 조회하는 안전망 간격(ms). 끊겨 있으면 각각 3초·10초마다 조회한다.
 * 세션은 짧게 두어, 롱 폴링 이벤트가 유실돼도 공부 시작·종료가 몇 초 안에 반영돼 딴짓 감지가 빠뜨리는 구간이 생기지 않게 한다.
 */
const SAFETY_SESSION_MS = 5_000
const SAFETY_CONFIG_MS = 60_000

export const DEFAULT_OPTIONS: EngineOptions = {
  version: '0.1.0',
  idleThresholdSeconds: 300,
  quietSeconds: 30,
  glanceMs: 5000,
  maxSegmentMs: 15_000,
  minSegmentMs: 1_000,
  selfAppIds: [],
}

const DEFAULT_NOTIFICATION: NotificationConfig = {
  enabled: true,
  firstAlertSeconds: DISTRACTION_NOTIFICATION_CONFIG.firstAlertSeconds,
  repeatAlertSeconds: DISTRACTION_NOTIFICATION_CONFIG.repeatAlertSeconds,
}

/** 딴짓 흐름(Distraction Episode): 짧은 공부 복귀를 사이에 둔 딴짓 후보들을 하나로 묶는 논리 단위. 개별 활동 기록은 그대로 둔다. */
interface Episode {
  key: string
  status: 'ACTIVE' | 'RECOVERY_PENDING'
  startedMs: number
  lastDistractionEndMs: number
  /** 실제 딴짓 후보로 관찰한 누적 시간(ms). 사이의 공부 시간은 넣지 않는다. */
  distractionMs: number
  firstAlertedMs: number | null
  lastAlertedMs: number | null
  /** 마지막으로 낸 알림(이유를 고르면 응답 시각을 남기려고) */
  lastNotice: NotificationRecord | null
}
const MAX_FLUSH_PER_CALL = 100

const fmtDuration = (ms: number): string => {
  const sec = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(sec / 60)
  return m > 0 ? `${m}분 ${sec % 60}초` : `${sec}초`
}

/**
 * Helper의 두뇌. 진행 중인 공부 세션이 있을 때만 활성 프로그램을 지켜보고, 구간으로 묶어 분류한 뒤 큐에 쌓고 서버로 보낸다.
 * OS·Electron에 의존하지 않고 모든 외부 접점을 포트로 받는다.
 */
export class HelperEngine {
  private readonly tracker: SegmentTracker
  private readonly opts: EngineOptions
  /** 프로그램 이름 AI 판단 결과와 진행 중인 요청(이름만 AI로 간다). 키: 공부 유형|이름 */
  private verdicts = new Map<string, Stored>()
  private verdictPending = new Set<string>()
  private verdictRetryAt = new Map<string, number>()
  private notification: NotificationConfig = DEFAULT_NOTIFICATION
  private session: SessionInfo | null = null
  private connection: EngineState['connection'] = 'online'
  private systemInactive = false
  private tracking: EngineState['tracking'] = 'no-session'
  private currentCategory: Category | null = null // 지금 보는 프로그램의 판단(없으면 null)
  /** 지금 "쓰고 있다"고 확정한 프로그램과, 바뀌는 중인 후보(아직 glanceMs를 못 채운 것) */
  private stable: { appId: string; appName: string } | null = null
  private candidate: { appId: string; appName: string; since: number } | null = null
  private sentTotal = 0
  private lastSyncAt: string | null = null
  private lastError: string | null = null
  private episode: Episode | null = null
  /** 지금 이어지는 연속 딴짓 후보 시작 시각(공부로 바뀌면 끊긴다). 프로그램을 바꿔도 이어진다. */
  private streakStartMs: number | null = null
  /** 지금 연속 시간을 세고 있는 딴짓 프로그램. 프로그램이 바뀌면 그 프로그램이 열린 순간부터 다시 센다. */
  private streakAppId: string | null = null
  /** 공부 세션 전체에 적용되는 마지막 알림 시각(쿨타임 기준) */
  private lastAlertMs: number | null = null
  private lastTickMs: number | null = null
  /** 서버로 아직 보내지 못한 딴짓 흐름 상태(오프라인이어도 유지했다가 다시 보낸다) */
  private pendingEpisodes = new Map<string, { sessionId: number; state: EpisodeState }>()
  private inflight: Promise<void> | null = null
  private revoked = false
  private timers: ReturnType<typeof setInterval>[] = []
  private realtimeOnline = false
  private lastSessionSyncMs = 0
  private lastConfigSyncMs = 0
  private listeners = new Set<(s: EngineState) => void>()

  constructor(
    private readonly ports: EnginePorts,
    options: Partial<EngineOptions> = {},
  ) {
    this.opts = { ...DEFAULT_OPTIONS, ...options }
    this.tracker = new SegmentTracker({
      maxSegmentMs: this.opts.maxSegmentMs,
      minSegmentMs: this.opts.minSegmentMs,
      maxGapMs: 10_000,
    })
    const cached = ports.cache?.load()
    if (cached) {
      this.notification = cached.notification
      for (const [k, v] of Object.entries(cached.verdicts ?? {}))
        if (STORED.includes(v)) this.verdicts.set(k, v as Stored)
    }
  }

  // ---- 생명주기 ----

  async start(): Promise<void> {
    await this.ports.detector.start()
    await this.syncConfig()
    await this.syncSession()
    await this.heartbeat()
    const every = (ms: number, fn: () => Promise<void>) =>
      this.timers.push(
        setInterval(() => void fn().catch((e) => this.ports.log?.(`engine: ${String(e)}`)), ms),
      )
    every(1000, () => this.tick())
    // 실시간 알림(롱 폴링)이 연결돼 있으면 서버가 바뀐 것을 바로 알려 주므로, 주기 조회는 드물게 하는 안전망으로만 쓴다.
    every(3000, () => this.syncSessionIfDue())
    every(5000, () => this.flush())
    every(30_000, () => this.heartbeat())
    every(10_000, () => this.syncConfigIfDue())
  }

  async stop(): Promise<void> {
    this.timers.forEach(clearInterval)
    this.timers = []
    this.closeSegments(this.ports.now())
    await this.ports.detector.stop()
    await this.flush().catch(() => undefined)
  }

  /** 시스템이 잠기거나 절전 중이면 true: 그동안은 기록하지 않는다. */
  setSystemInactive(inactive: boolean): void {
    this.systemInactive = inactive
    if (inactive) this.closeSegments(this.ports.now())
  }

  onChange(cb: (s: EngineState) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  getState(): EngineState {
    const app = this.tracker.currentApp
    return {
      connection: this.connection,
      session: this.session,
      current: app ? { appName: app.appName, category: this.currentCategory } : null,
      tracking: this.tracking,
      queued: this.ports.queue.size,
      sentTotal: this.sentTotal,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
    }
  }

  // ---- 주기 작업 ----

  /** 1초마다: 활성 프로그램을 보고 구간을 갱신한다. */
  async tick(): Promise<void> {
    const now = this.ports.now()
    const s = this.session
    if (!s || s.status === 'COMPLETED') return this.stopTracking(now, 'no-session')
    if (s.status === 'PAUSED') return this.stopTracking(now, 'paused')
    if (this.systemInactive) return this.stopTracking(now, 'inactive')
    if (this.ports.idleSeconds() >= this.opts.idleThresholdSeconds)
      return this.stopTracking(now, 'idle')

    const detected = await this.ports.detector.getActiveApplication()
    // 브라우저가 맨 앞일 때는 공과사 웹 화면이 보이는 중인지도 서버(웹이 알린 값)로 확인한다. 주소를 읽을 수 없어도 동작한다.
    const ownSite =
      !!detected &&
      (detected.ownSite === true || (isBrowser(detected.appId) && (await this.webFocused(now))))
    const isSelf =
      !!detected &&
      (ownSite || // Chrome에서 공과사 화면을 보는 시간은 기록하지 않는다
        this.opts.selfAppIds.some((id) =>
          detected.appId.toLowerCase().startsWith(id.toLowerCase()),
        ))
    let app: { appId: string; appName: string } | null =
      detected && !isSelf
        ? detected.site
          ? // Chrome은 주소창의 사이트 이름(도메인)을 하나의 "프로그램"처럼 본다: 같은 규칙·질문·통계 흐름을 그대로 쓴다.
            { appId: `site:${detected.site}`, appName: detected.site }
          : {
              appId: detected.appId,
              appName: canonicalAppName(detected.appId, detected.appName),
            }
        : null
    this.tracking = 'tracking'
    const settled = this.settle(app, now)
    app = settled.app
    // 가만히(입력 없이 창만 보는 중) 있는 시간은 구간을 따로 나눠 기록한다.
    const quiet = this.ports.idleSeconds() >= this.opts.quietSeconds
    // 이름만으로 판단하기 애매한 사이트(예: 영상·커뮤니티)는, 제목 판단에 동의했다면 보고 있는 페이지의 제목으로 한 번 더 판단한다.
    const label = app && detected ? this.titleLabel(detected, app, s) : undefined
    const tracked = app
      ? { ...app, ...(quiet ? { quiet: true } : {}), ...(label ? { label } : {}) }
      : app
    this.record(this.tracker.observe(tracked, now, settled.at), s)
    this.updateAlert(tracked, s, now, ownSite, settled.at)
    this.emit()
  }

  /** 사용자가 프로그램 이름 AI 판단에 동의했는가. 동의하지 않으면 이름을 보내지 않고 분류하지 않는다(공부로 본다). */
  get programCheckConsent(): boolean {
    return this.notification.programCheckConsent === true
  }

  /** 애매한 경우의 페이지 제목 판단에 동의했는가(감지기가 페이지 제목을 읽어도 되는지의 기준). 이름 판단 동의가 먼저 필요하다. */
  get contentCheckConsent(): boolean {
    return this.programCheckConsent && this.notification.contentCheckConsent === true
  }

  /** 키: 공부 유형 | 사이트/프로그램 | 이름. 같은 이름이라도 사이트와 일반 프로그램은 따로 판단한다. */
  private programKey(name: string, session: SessionInfo, site: boolean): string {
    return `${session.studyType}|${site ? 'site' : 'app'}|${ruleKey(name)}`
  }

  private persistVerdicts(): void {
    this.ports.cache?.save({
      notification: this.notification,
      verdicts: Object.fromEntries(this.verdicts),
    })
  }

  /**
   * 프로그램 이름에 대한 AI 판단(1단계). 같은 이름·공부 유형은 한 번만 묻고 결과를 디스크에도 남긴다. AI로 가는 것은 이름뿐이다.
   * 서버 응답은 기다리지 않는다: 답이 올 때까지는 undefined이고, 답이 오면 다음 관찰부터 반영한다.
   */
  private verdictOf(name: string, session: SessionInfo, site: boolean): Stored | undefined {
    if (!this.programCheckConsent) return undefined
    const key = this.programKey(name, session, site)
    const hit = this.verdicts.get(key)
    if (hit) return hit
    const judge = this.ports.api.judgeProgram
    if (!judge) return undefined
    if (this.verdictPending.has(key) || this.ports.now() < (this.verdictRetryAt.get(key) ?? 0))
      return undefined
    this.verdictPending.add(key)
    void judge
      .call(this.ports.api, session.id, name, site)
      .then((r: ProgramJudgement) => {
        const stored: Stored | null =
          r.verdict === 'STUDY' || r.verdict === 'DISTRACTION'
            ? r.verdict
            : r.verdict === 'AMBIGUOUS'
              ? `AMBIGUOUS:${r.fallback === 'DISTRACTION' ? 'DISTRACTION' : 'STUDY'}`
              : null
        if (!stored) this.verdictRetryAt.set(key, this.ports.now() + 60_000)
        else {
          this.verdicts.set(key, stored)
          this.persistVerdicts()
        }
      })
      .catch((e) => {
        this.verdictRetryAt.set(key, this.ports.now() + 60_000)
        // 동의를 철회했다면(403) 설정을 바로 다시 받아 이름 전송을 멈춘다.
        if (e instanceof ApiError && e.status === 403) void this.syncConfig()
      })
      .finally(() => this.verdictPending.delete(key))
    return undefined
  }

  /** 이 프로그램의 AI 답을 기다리는 중인가(요청을 보냈고 아직 답이 없다). */
  private isPending(a: { appId: string; appName: string }, session: SessionInfo): boolean {
    return (
      this.programCheckConsent &&
      this.verdictPending.has(this.programKey(a.appName, session, a.appId.startsWith('site:')))
    )
  }

  /**
   * 프로그램 하나의 분류: 항상 공부 아니면 딴짓이다("확인 필요"는 없다).
   * 페이지 제목 판단(label)이 있으면 그것이 우선이다. 이름 판단이 딴짓이면 딴짓이고, 애매함이면 제목 판단이 없는 한 서버가 알려 준 기본값을 쓴다.
   * 판단 전(답을 기다리는 1~2초)·동의하지 않음·AI 실패는 공부로 둔다: 판단하지 못한 활동으로 잘못 알리지 않기 위해서다.
   */
  private categoryOf(
    a: { appId: string; appName: string },
    session: SessionInfo,
    label?: 'STUDY' | 'DISTRACTION',
  ): Category {
    if (label) return label
    const v = this.verdictOf(a.appName, session, a.appId.startsWith('site:'))
    return v === 'DISTRACTION' || v === 'AMBIGUOUS:DISTRACTION' ? 'DISTRACTION' : 'STUDY'
  }

  /**
   * 딴짓이 "추정"인가: 이름 판단이 애매함이고 제목 판단이 없어서 서버가 알려 준 기본값(딴짓)을 쓴 경우.
   * 제목을 실제로 보고 내린 판단과 달리 틀릴 수 있으므로, 알림은 기준 시간을 2배로 늦추고 "추정"을 붙인다.
   */
  private isEstimated(
    a: { appId: string; appName: string },
    session: SessionInfo,
    label?: 'STUDY' | 'DISTRACTION',
  ): boolean {
    if (label) return false
    return this.verdictOf(a.appName, session, a.appId.startsWith('site:')) === 'AMBIGUOUS:DISTRACTION'
  }

  /** 감지기가 지금 이 사이트의 페이지 제목을 읽어도 되는가: 제목 판단에 동의했고, AI가 이 사이트를 "이름만으로는 알 수 없음"이라고 한 경우만. */
  wantsTitle(site: string): boolean {
    const s = this.session
    if (!s || !this.contentCheckConsent) return false
    return this.verdicts.get(this.programKey(site, s, true))?.startsWith('AMBIGUOUS') === true
  }

  /** 페이지 제목 판단 결과 캐시와 진행 중인 요청. 키는 세션·제목이다(제목은 메모리에만 두고 저장·로그하지 않는다). */
  private titleVerdicts = new Map<string, ContentVerdict>()
  private titlePending = new Set<string>()
  private titleRetryAt = new Map<string, number>()

  /**
   * 이름 판단이 "애매함"인 사이트(특정 사이트로 한정하지 않는다)에서, 제목 판단에 동의했다면 페이지 제목으로 공부/딴짓을 가린다(2단계).
   * 서버 응답은 기다리지 않는다: 답이 올 때까지는 이름 판단의 기본값대로 보고, 답이 오면 다음 관찰부터 반영한다.
   */
  private titleLabel(
    d: { site?: string; title?: string },
    app: { appId: string; appName: string },
    session: SessionInfo,
  ): 'STUDY' | 'DISTRACTION' | undefined {
    if (!this.contentCheckConsent || !d.site || !d.title || !app.appId.startsWith('site:'))
      return undefined
    const judge = this.ports.api.judgeContent
    if (!judge || !this.wantsTitle(d.site)) return undefined
    const now = this.ports.now()
    const key = `${session.id}|${d.site}|${d.title}`
    const hit = this.titleVerdicts.get(key)
    if (hit) return hit === 'EDUCATIONAL' ? 'STUDY' : hit === 'NOT_EDUCATIONAL' ? 'DISTRACTION' : undefined
    if (this.titlePending.has(key) || now < (this.titleRetryAt.get(key) ?? 0)) return undefined
    this.titlePending.add(key)
    const site = d.site
    const title = d.title
    void judge
      .call(this.ports.api, session.id, site, title)
      .then((verdict) => {
        if (verdict === 'UNKNOWN') this.titleRetryAt.set(key, this.ports.now() + 60_000)
        else {
          if (this.titleVerdicts.size >= 500) this.titleVerdicts.clear()
          this.titleVerdicts.set(key, verdict)
        }
      })
      .catch((e) => {
        this.titleRetryAt.set(key, this.ports.now() + 60_000)
        if (e instanceof ApiError && e.status === 403) void this.syncConfig()
      })
      .finally(() => this.titlePending.delete(key))
    return undefined
  }

  private webFocusAt = 0
  private webFocus = false
  /** 웹이 알린 "공과사 화면 보는 중" 값을 1초에 한 번만 읽는다. 읽지 못하면 아니라고 본다. */
  private async webFocused(now: number): Promise<boolean> {
    const get = this.ports.api.getWebFocus
    if (!get) return false
    if (now - this.webFocusAt < 1000) return this.webFocus
    this.webFocusAt = now
    try {
      this.webFocus = await get.call(this.ports.api)
    } catch {
      this.webFocus = false
    }
    return this.webFocus
  }

  /** 실시간 알림이 연결돼 있는지. 연결돼 있으면 세션·설정 주기 조회를 안전망 간격으로 줄인다. */
  setRealtimeOnline(online: boolean): void {
    this.realtimeOnline = online
  }

  private async syncSessionIfDue(): Promise<void> {
    if (this.realtimeOnline && this.ports.now() - this.lastSessionSyncMs < SAFETY_SESSION_MS) return
    await this.syncSession()
  }

  private async syncConfigIfDue(): Promise<void> {
    if (this.realtimeOnline && this.ports.now() - this.lastConfigSyncMs < SAFETY_CONFIG_MS) return
    await this.syncConfig()
  }

  async syncSession(): Promise<void> {
    this.lastSessionSyncMs = this.ports.now()
    try {
      const next = await this.ports.api.getActiveSession()
      this.markOnline()
      const prev = this.session
      if (prev && (!next || next.id !== prev.id || next.status !== 'RUNNING')) {
        this.closeSegments(this.ports.now())
      }
      this.session = next
      // 세션이 바뀌었으면(마지막 구간을 이전 세션 규칙으로 분류한 뒤) 세션 규칙과 딴짓 흐름 상태를 비우고 새 세션의 것을 받아 온다.
      if (next?.id !== prev?.id) {
        this.completeEpisode()
        this.lastAlertMs = null
        this.resetStreak()
      }
      if (next && next.id !== prev?.id) {
        await this.syncConfig()
        await this.restoreEpisodes(next.id)
      }
    } catch (e) {
      this.handleError(e)
    }
    this.emit()
  }

  async syncConfig(): Promise<void> {
    this.lastConfigSyncMs = this.ports.now()
    try {
      const notification = await this.ports.api.getNotificationConfig()
      this.notification = notification
      if (!this.programCheckConsent) this.verdicts.clear() // 동의를 철회하면 보관한 판단 결과도 지운다
      if (!this.contentCheckConsent) {
        this.titleVerdicts.clear() // 제목 판단 동의를 철회하면 메모리에 둔 판단(제목 포함 키)도 지운다
        this.titleRetryAt.clear()
      }
      this.persistVerdicts()
      this.markOnline()
    } catch (e) {
      this.handleError(e) // 실패하면 마지막으로 받은 값을 그대로 쓴다
    }
  }

  async heartbeat(): Promise<void> {
    try {
      await this.ports.api.heartbeat(this.opts.version, this.ports.detector.siteReadStatus?.() ?? undefined)
      this.markOnline()
    } catch (e) {
      this.handleError(e)
    }
    this.emit()
  }

  /**
   * 큐에 쌓인 기록을 순서대로 서버로 보낸다. 같은 eventId는 서버가 중복 저장하지 않으므로 다시 보내도 안전하다.
   * 이미 전송 중이면 그것이 끝나길 기다린 뒤 이어서 보낸다(종료할 때 마지막 기록이 남지 않도록 호출자는 항상 끝까지 기다린다).
   */
  async flush(): Promise<void> {
    if (this.revoked) return
    while (this.inflight) await this.inflight
    this.inflight = this.sendQueued()
      .then(() => this.flushEpisodes())
      .finally(() => {
        this.inflight = null
        this.emit()
      })
    await this.inflight
  }

  private async sendQueued(): Promise<void> {
    for (const item of this.ports.queue.peek(MAX_FLUSH_PER_CALL)) {
      try {
        const saved = await this.ports.api.postActivity(item)
        void saved
        this.ports.queue.remove(item.eventId)
        this.sentTotal++
        this.lastSyncAt = new Date(this.ports.now()).toISOString()
        this.markOnline()
      } catch (e) {
        if (
          e instanceof ApiError &&
          e.status >= 400 &&
          e.status < 500 &&
          e.status !== 401 &&
          e.status !== 429
        ) {
          // 끝난 세션·없는 세션·겹치는 구간처럼 다시 보내도 소용없는 기록은 버린다.
          this.ports.log?.(`drop ${item.eventId}: ${e.status} ${e.code ?? ''}`)
          this.ports.queue.remove(item.eventId)
          continue
        }
        this.handleError(e)
        return // 401·네트워크·서버 오류: 나중에 다시
      }
    }
  }

  // ---- 내부 ----

  /**
   * 창 전환을 몇 초 단위로 잘게 기록하지 않도록, 다른 프로그램이 glanceMs 이상 이어질 때만 바뀐 것으로 확정한다.
   * 그보다 짧게 스친 것은 앞 프로그램에 합쳐진다(0초짜리 기록 수십 개가 생겨 하나하나 입력하게 되는 것을 막는다).
   */
  private settle(
    app: { appId: string; appName: string } | null,
    now: number,
  ): { app: { appId: string; appName: string } | null; at: number } {
    if (!app) {
      this.stable = null
      this.candidate = null
      return { app: null, at: now }
    }
    if (!this.stable || this.opts.glanceMs <= 0 || app.appId === this.stable.appId) {
      this.stable = app
      this.candidate = null
      return { app, at: now }
    }
    if (this.candidate?.appId !== app.appId) this.candidate = { ...app, since: now }
    if (now - this.candidate.since >= this.opts.glanceMs) {
      // 5초 이상 이어졌으니 바뀐 것으로 확정한다. 바뀐 시각은 처음 본 때(since)로 되돌려 기록한다.
      const at = this.candidate.since
      this.stable = app
      this.candidate = null
      return { app, at }
    }
    return { app: this.stable, at: now }
  }

  private stopTracking(now: number, why: EngineState['tracking']): void {
    this.stable = null
    this.candidate = null
    this.closeSegments(now)
    this.tracking = why
    this.currentCategory = null
    this.resetStreak()
    this.lastTickMs = null
    // 세션이 없거나 끝났거나 휴식이면 딴짓 흐름을 끝낸다. 잠금·절전·자리 비움은 관찰하지 않은 시간이므로
    // 흐름을 끝내지도 딴짓 시간에 넣지도 않는다.
    if (why === 'no-session' || why === 'paused') this.completeEpisode()
    this.emit()
  }

  private closeSegments(now: number): void {
    const s = this.session
    if (!s) return
    this.record(this.tracker.flush(now), s)
    this.record(this.gapFiller.flush(), s) // 붙들어 둔 짧은 Chrome 구간도 내보낸다
  }

  /** 사이트 사이에 낀 짧은 "Chrome" 구간을 이웃 사이트로 덮어쓰는 필터(기록 직전에 거친다). */
  private gapFiller = new ChromeGapFiller()
  private gapSessionId: number | null = null
  private gapSession: SessionInfo | null = null

  private record(segments: Segment[], session: SessionInfo): void {
    // 세션이 바뀌었으면 이전 세션에 붙들려 있던 구간은 그 세션으로 먼저 내보낸다.
    if (this.gapSession && this.gapSessionId !== session.id) {
      const prev = this.gapSession
      this.gapSession = null
      this.recordNow(this.gapFiller.flush(), prev)
    }
    this.gapSessionId = session.id
    this.gapSession = session
    this.recordNow(this.gapFiller.push(segments), session)
  }

  private recordNow(segments: Segment[], session: SessionInfo): void {
    for (const seg of segments) {
      // AI 판단(프로그램 이름, 애매하면 페이지 제목)으로 분류한다.
      const category = this.categoryOf(seg, session, seg.label)
      let classification: Classification =
        category === 'STUDY' ? 'STUDY_ESTIMATED' : 'DISTRACTION_CANDIDATE'
      // 입력 없이 가만히 창을 보고 있었다면(읽기 등) 이름으로만 딴짓이라 본 것은 공부로 본다. 제목까지 보고 AI가 딴짓이라 한 것(label)은 그대로 둔다.
      if (seg.quiet && !seg.label && classification === 'DISTRACTION_CANDIDATE')
        classification = 'STUDY_ESTIMATED'
      // 딴짓 후보는 현재 딴짓 흐름에 연결한다(개별 활동 기록 자체는 바꾸지 않는다).
      const episodeKey =
        classification === 'DISTRACTION_CANDIDATE' && this.episode ? this.episode.key : undefined
      this.ports.queue.add({
        ...(episodeKey ? { episodeKey } : {}),
        eventId: this.ports.newId(),
        sessionId: session.id,
        appId: seg.appId,
        appName: seg.appName,
        startedAt: new Date(seg.startMs).toISOString(),
        endedAt: new Date(seg.endMs).toISOString(),
        classification,
      })
    }
    if (segments.length) void this.flush().catch(() => undefined)
  }

  /**
   * 딴짓 흐름 관리와 알림 판단(edit.md 5·6장). 활동 기록과는 별개로 1초마다 호출된다.
   * - 딴짓 후보: 흐름을 열거나 이어 간다. 프로그램을 바꿔도 연속 시간과 흐름은 유지한다.
   * - 공부가 끼어들면 그 흐름은 끝내고, 이후의 딴짓은 새 흐름으로 시작한다.
   * - 알림은 연속 30초 후 최초 1회, 이후 5분마다 재안내. 쿨타임은 세션 전체에 적용한다.
   */
  private updateAlert(
    app: { appId: string; appName: string; quiet?: boolean; label?: 'STUDY' | 'DISTRACTION' } | null,
    session: SessionInfo,
    now: number,
    ownSite = false,
    appSinceMs: number = now,
  ): void {
    let category = app ? this.categoryOf(app, session, app.label) : null
    // 처음 보는 프로그램의 AI 답을 기다리는 1~2초는 판단을 보류한다: 공부로 잘못 치고 딴짓 흐름을 끊지 않기 위해서다.
    if (app && !app.label && this.isPending(app, session)) {
      this.currentCategory = null
      this.lastTickMs = now
      return
    }
    if (app?.quiet && !app.label && category === 'DISTRACTION') category = 'STUDY' // 가만히 보는 중이면 공부(딴짓 흐름·알림에 넣지 않는다)
    this.currentCategory = category
    const dt = this.lastTickMs === null ? 0 : Math.min(now - this.lastTickMs, 5000)
    this.lastTickMs = now
    // 공과사 화면(타이머)을 보고 있다 = 공부 화면으로 돌아왔다. 기록에는 남기지 않지만 딴짓 흐름은 끝낸다.
    if (!app) {
      this.noteOwnSite(ownSite, now)
      return
    }
    this.ownSiteSinceMs = null
    if (category === 'DISTRACTION') {
      const ep = this.episode ?? this.openEpisode(now)
      if (ep.status !== 'ACTIVE') {
        ep.status = 'ACTIVE'
        this.syncEpisode(ep)
      }
      ep.distractionMs += dt
      ep.lastDistractionEndMs = now
      // 알림 기준 시간은 "이 프로그램이 열린 순간"부터 센다(다른 프로그램을 쓴 시간을 합치지 않는다).
      if (this.streakAppId !== app.appId) {
        this.streakAppId = app.appId
        this.streakStartMs = appSinceMs
      }
      this.maybeAlert(ep, app, session, now, this.isEstimated(app, session, app.label))
      return
    }

    this.resetStreak()
    // 공부가 끼어들면 딴짓 흐름을 나눈다: 지금까지의 딴짓은 한 흐름으로 끝내고, 이후 딴짓은 새 흐름으로 시작한다.
    // (알림 쿨타임은 세션 전체에 적용되므로 흐름이 나뉘어도 알림이 잦아지지 않는다.)
    this.completeEpisode()
  }

  /** 공과사 화면을 이만큼(ms) 이어서 봐야 딴짓에서 돌아온 것으로 본다(알림이 브라우저를 앞으로 가져온 순간·잠깐 스침은 제외). */
  private static readonly OWN_SITE_RETURN_MS = 10_000
  private ownSiteSinceMs: number | null = null

  /**
   * 활성 프로그램이 없는 틱. 공과사 화면을 보는 중이면 일정 시간 뒤 진행 중인 딴짓 흐름을 끝낸다.
   * 그 밖의 경우(이 Helper 창, 알 수 없는 프로그램)는 상태를 바꾸지 않는다.
   */
  private noteOwnSite(ownSite: boolean, now: number): void {
    if (!ownSite) {
      this.ownSiteSinceMs = null
      return
    }
    this.ownSiteSinceMs ??= now
    const ep = this.episode
    if (!ep) return
    if (now - this.ownSiteSinceMs < HelperEngine.OWN_SITE_RETURN_MS) return
    this.resetStreak()
    this.completeEpisode()
  }

  private resetStreak(): void {
    this.streakStartMs = null
    this.streakAppId = null
  }

  private maybeAlert(
    ep: Episode,
    app: { appId: string; appName: string },
    session: SessionInfo,
    now: number,
    estimated = false,
  ): void {
    const n = this.notification
    if (!n.enabled) return // 알림이 꺼져 있어도 기록과 흐름 관리는 계속한다
    const cooldownMs =
      Math.max(n.repeatAlertSeconds, DISTRACTION_NOTIFICATION_CONFIG.notificationCooldownSeconds) *
      1000
    // 쿨타임은 이 공부 세션 전체에 적용한다(새 흐름이 생겨도 직전 알림 후 5분 전에는 알리지 않는다).
    if (this.lastAlertMs !== null && now - this.lastAlertMs < cooldownMs) return
    const streakSec = Math.floor((now - (this.streakStartMs ?? now)) / 1000)
    const first = ep.firstAlertedMs === null
    if (first) {
      // 기본값에서 나온 딴짓(추정)은 확실한 딴짓보다 늦게(2배) 알린다.
      if (streakSec < n.firstAlertSeconds * (estimated ? 2 : 1)) return
    } else if (now - (ep.lastAlertedMs ?? 0) < n.repeatAlertSeconds * 1000) {
      return
    }
    this.lastAlertMs = now
    ep.lastAlertedMs = now
    const notice: NotificationRecord = {
      eventId: this.ports.newId(),
      notificationType: first ? 'FIRST' : 'REPEAT',
      occurredAt: new Date(now).toISOString(),
    }
    ep.lastNotice = notice
    void this.ports.api
      .postNotification(session.id, notice)
      .catch((e) => this.ports.log?.(`notification log: ${String(e)}`))
    if (first) {
      ep.firstAlertedMs = now
      this.syncEpisode(ep)
      this.ports.notify(
        '공부와 다른 활동이 감지되었어요',
        `${app.appName} ${streakSec}초째 사용 중이에요${estimated ? '(추정)' : ''}. 오늘의 목표: ${session.goal}`,
        session.id,
      )
      return
    }
    this.syncEpisode(ep)
    // 재안내: 목표와 이번 딴짓 흐름의 딴짓 후보 시간만 알린다.
    this.ports.notify(
      '잠시 공부 목표를 다시 확인해 볼까요?',
      `오늘의 목표: ${session.goal} · 이번 딴짓 흐름에서 다른 활동을 한 시간 ${fmtDuration(ep.distractionMs)}`,
      session.id,
    )
  }

  private openEpisode(now: number): Episode {
    const ep: Episode = {
      key: this.ports.newId(),
      status: 'ACTIVE',
      startedMs: now,
      lastDistractionEndMs: now,
      distractionMs: 0,
      firstAlertedMs: null,
      lastAlertedMs: null,
      lastNotice: null,
    }
    this.episode = ep
    this.syncEpisode(ep)
    return ep
  }

  /** 딴짓 흐름을 끝낸다. 종료 시각은 마지막 딴짓 활동이 끝난 시각이다(복귀를 확인한 시각이 아니다). */
  private completeEpisode(): void {
    const ep = this.episode
    if (!ep) return
    this.syncEpisode(ep, 'COMPLETED')
    this.episode = null
    void this.flushEpisodes().catch(() => undefined)
  }

  private toState(ep: Episode, status: EpisodeState['status'] = ep.status): EpisodeState {
    const iso = (ms: number | null) => (ms === null ? undefined : new Date(ms).toISOString())
    return {
      key: ep.key,
      status,
      firstAlertedAt: iso(ep.firstAlertedMs),
      lastAlertedAt: iso(ep.lastAlertedMs),
    }
  }

  /** 딴짓 흐름 상태를 서버로 보낼 목록에 올린다(같은 흐름은 최신 상태 하나만 남는다). */
  private syncEpisode(ep: Episode, status?: EpisodeState['status']): void {
    const session = this.session
    if (!session) return
    this.pendingEpisodes.set(ep.key, { sessionId: session.id, state: this.toState(ep, status) })
  }

  private async flushEpisodes(): Promise<void> {
    for (const [key, item] of [...this.pendingEpisodes]) {
      try {
        await this.ports.api.putEpisode(item.sessionId, item.state)
        if (this.pendingEpisodes.get(key) === item) this.pendingEpisodes.delete(key)
        this.markOnline()
      } catch (e) {
        if (
          e instanceof ApiError &&
          e.status >= 400 &&
          e.status < 500 &&
          e.status !== 401 &&
          e.status !== 429
        ) {
          this.pendingEpisodes.delete(key) // 끝난 세션처럼 다시 보내도 소용없는 상태는 버린다
          continue
        }
        this.handleError(e)
        return
      }
    }
  }

  /** Helper가 다시 켜졌을 때 서버에 남은 딴짓 흐름·마지막 알림 시각을 복구한다. 관찰하지 못한 시간은 더하지 않는다. */
  private async restoreEpisodes(sessionId: number): Promise<void> {
    try {
      const list = await this.ports.api.getEpisodes(sessionId)
      const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)
      for (const r of list) {
        const alerted = ms(r.lastAlertedAt)
        if (alerted !== null && (this.lastAlertMs === null || alerted > this.lastAlertMs)) {
          this.lastAlertMs = alerted
        }
      }
      const open = list.filter((r) => r.status !== 'COMPLETED').at(-1)
      if (open && !this.episode) {
        const now = this.ports.now()
        this.episode = {
          key: open.key,
          status: 'RECOVERY_PENDING', // 꺼져 있던 동안은 관찰하지 않았으므로 확인 대기로 시작한다
          startedMs: ms(open.startedAt) ?? now,
          lastDistractionEndMs: ms(open.lastDistractionEndedAt) ?? now,
          distractionMs: open.totalDistractionCandidateSeconds * 1000,
          firstAlertedMs: ms(open.firstAlertedAt),
          lastAlertedMs: ms(open.lastAlertedAt),
          lastNotice: null,
        }
      }
    } catch (e) {
      this.handleError(e)
    }
  }

  private markOnline(): void {
    this.connection = 'online'
    this.lastError = null
  }

  private handleError(e: unknown): void {
    if (e instanceof ApiError && e.status === 401) {
      if (!this.revoked) {
        this.revoked = true
        this.ports.onRevoked()
      }
      return
    }
    this.connection = 'offline'
    this.lastError =
      e instanceof NetworkError
        ? '서버에 연결할 수 없어요'
        : e instanceof Error
          ? e.message
          : String(e)
  }

  private emit(): void {
    const s = this.getState()
    this.listeners.forEach((cb) => cb(s))
  }
}
