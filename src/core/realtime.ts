/**
 * 서버 실시간 알림(롱 폴링, 명세 18장). `GET /api/realtime/events?since=<버전>`을 기기 토큰으로 계속 불러서 세션·규칙·설정 변경을 바로 받는다.
 * 서버는 새 이벤트가 생길 때까지 요청을 붙들고 있다가(최대 약 20초), 생기면 바로 답한다. 받으면 곧바로 다음 요청을 보낸다.
 * 이벤트는 "바뀌었으니 다시 조회하라"는 알림이다. 처음 연결할 때와 서버가 이벤트를 놓쳤을 수 있다고 알릴 때(reset)는 onConnected로
 * 알려서 현재 상태를 REST로 다시 조회하게 한다. 연결이 있다고 해서 서버 상태와 같다고 가정하지 않으므로 주기 조회는 안전망으로 둔다.
 * 웹의 `utils/longPollClient.ts`와 같은 로직이다(두 프로젝트가 코드를 공유하지 않아 사본을 둔다. 고칠 때는 둘 다 고칠 것).
 */
export interface RealtimeEvent {
  eventId: string
  type: string
  sessionId: number | null
  version: number
}

export interface PollResult {
  /** 서버가 지금까지 발행한 마지막 버전. 다음 요청의 since로 보낸다. */
  version: number
  /** 이벤트를 놓쳤을 수 있으니 REST로 현재 상태를 다시 조회하라는 뜻(처음 연결, 서버 재시작 등) */
  reset: boolean
  events: RealtimeEvent[]
}

export interface LongPollOptions {
  /** since가 null이면 처음 연결이다. */
  fetchEvents(since: number | null, signal: AbortSignal): Promise<PollResult>
  /** 처음 연결되었거나 이벤트를 놓쳤을 수 있을 때(재연결 포함) */
  onConnected(): void
  onEvent(e: RealtimeEvent): void
  onStatus?(online: boolean): void
  maxBackoffMs?: number
  /** 빈 응답이 이보다 빨리 오면 이만큼 쉬었다가 다시 요청한다(잘못된 응답으로 요청이 폭주하지 않게). */
  minIntervalMs?: number
}

export class LongPollClient {
  private stopped = true
  private online = false
  private ctrl: AbortController | null = null
  private wake: (() => void) | null = null
  private run = 0
  private readonly o: LongPollOptions

  constructor(o: LongPollOptions) {
    this.o = o
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    void this.loop(++this.run)
  }

  stop(): void {
    this.stopped = true
    this.run++
    this.ctrl?.abort()
    this.wake?.()
    this.setOnline(false)
  }

  private setOnline(v: boolean): void {
    if (this.online === v) return
    this.online = v
    this.o.onStatus?.(v)
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms)
      this.wake = () => {
        clearTimeout(t)
        resolve()
      }
    })
  }

  private async loop(id: number): Promise<void> {
    let since: number | null = null
    let lastVersion = 0
    let seen: string[] = []
    let failures = 0
    const alive = () => !this.stopped && id === this.run
    while (alive()) {
      const ctrl = new AbortController()
      this.ctrl = ctrl
      const startedAt = Date.now()
      let res: PollResult
      try {
        res = await this.o.fetchEvents(since, ctrl.signal)
      } catch {
        if (!alive()) return
        this.setOnline(false)
        // 연결이 끊기면 점점 길게 쉬었다가 다시 시도한다. since는 그대로 두어서, 서버가 보관한 범위 안이면 놓친 이벤트도 받는다.
        await this.sleep(Math.min(1000 * 2 ** failures, this.o.maxBackoffMs ?? 30_000))
        failures++
        continue
      }
      if (!alive()) return
      failures = 0
      this.setOnline(true)
      if (res.reset || since === null) {
        since = res.version
        lastVersion = res.version // 이 시점 이전의 이벤트는 오래된 것으로 본다
        seen = []
        this.o.onConnected()
      } else {
        since = res.version
        for (const e of res.events) {
          // 이미 처리한 이벤트이거나 더 최신 상태를 이미 본 뒤에 도착한 오래된 이벤트는 버린다.
          if (seen.includes(e.eventId) || e.version <= lastVersion) continue
          lastVersion = e.version
          seen.push(e.eventId)
          if (seen.length > 200) seen.shift()
          this.o.onEvent(e)
        }
        if (res.events.length === 0) {
          const wait = (this.o.minIntervalMs ?? 300) - (Date.now() - startedAt)
          if (wait > 0) await this.sleep(wait)
        }
      }
    }
  }
}

/** 서버가 최대 약 20초 붙들어 두므로, 그보다 넉넉한 시간 제한을 둔다. */
const REQUEST_TIMEOUT_MS = 35_000

/** 기기 토큰으로 실시간 알림을 한 번 기다린다(LongPollClient의 fetchEvents). */
export function createEventFetcher(opts: {
  baseUrl: string
  getToken: () => string | null
  fetchFn?: typeof fetch
}): LongPollOptions['fetchEvents'] {
  const base = opts.baseUrl.trim().replace(/\/+$/, '')
  const f = opts.fetchFn ?? fetch
  return async (since, signal) => {
    const token = opts.getToken()
    if (!token) throw new Error('no device token')
    // 멈추라는 신호(signal)나 시간 제한 중 먼저 오는 쪽으로 요청을 끊는다.
    const ctrl = new AbortController()
    const abort = () => ctrl.abort()
    signal.addEventListener('abort', abort)
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS)
    try {
      const res = await f(`${base}/api/realtime/events${since === null ? '' : `?since=${since}`}`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as PollResult
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
}
