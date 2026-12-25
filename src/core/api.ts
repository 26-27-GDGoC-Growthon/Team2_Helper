import type {
  ContentVerdict,
  ProgramJudgement,
  SiteReadStatus,
  EpisodeState,
  NotificationConfig,
  NotificationRecord,
  QueuedActivity,
  RemoteEpisode,
  SessionInfo,
} from './types'

/** 서버가 응답은 했지만 거절한 경우. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message)
  }
}

/** 서버에 닿지 못한 경우(오프라인·시간 초과). 나중에 다시 시도하면 된다. */
export class NetworkError extends Error {}

type FetchFn = typeof fetch

const TIMEOUT_MS = 10_000

async function request<T>(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit & { token?: string | null },
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (init.body) headers['Content-Type'] = 'application/json'
  if (init.token) headers.Authorization = `Bearer ${init.token}`
  let res: Response
  try {
    res = await fetchFn(url, {
      method: init.method,
      body: init.body,
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (e) {
    throw new NetworkError(e instanceof Error ? e.message : 'network error')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* 본문이 JSON이 아님 */
  }
  if (!res.ok) {
    const err = (json ?? {}) as { code?: string; message?: string }
    throw new ApiError(res.status, err.code ?? null, err.message ?? `HTTP ${res.status}`)
  }
  return json as T
}

export const normalizeBaseUrl = (url: string): string => url.trim().replace(/\/+$/, '')

/** 연결 코드로 기기를 등록한다(인증 없음). 토큰은 이 응답에서 한 번만 받는다. */
export function confirmPairing(
  baseUrl: string,
  body: {
    code: string
    deviceName: string
    platform: 'MACOS' | 'WINDOWS'
    helperVersion: string
  },
  fetchFn: FetchFn = fetch,
): Promise<{ deviceId: number; deviceToken: string }> {
  return request(fetchFn, `${normalizeBaseUrl(baseUrl)}/api/device-pairings/confirm`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** 웹 승인으로 연결하기: 요청을 만든다(인증 없음). pollToken은 이 Helper만 알고, confirmCode는 웹 승인 화면에도 보인다. */
export function createLinkRequest(
  baseUrl: string,
  body: { deviceName: string; platform: 'MACOS' | 'WINDOWS'; helperVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<{ requestId: string; pollToken: string; confirmCode: string; expiresAt: string }> {
  return request(fetchFn, `${normalizeBaseUrl(baseUrl)}/api/device-links`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export interface LinkPollResult {
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'EXPIRED'
  deviceId?: number
  deviceToken?: string
  nickname?: string | null
}

/** 웹에서 승인됐는지 확인한다. 승인되면 기기 토큰을 한 번만 받는다. */
export function pollLinkRequest(
  baseUrl: string,
  requestId: string,
  pollToken: string,
  fetchFn: FetchFn = fetch,
): Promise<LinkPollResult> {
  return request(
    fetchFn,
    `${normalizeBaseUrl(baseUrl)}/api/device-links/${encodeURIComponent(requestId)}/poll`,
    { method: 'POST', body: JSON.stringify({ pollToken }) },
  )
}

export interface HelperApi {
  /** siteRead: Chrome 사이트 읽기 상태(알 수 없으면 보내지 않는다). 웹이 권한 안내를 띄우는 데 쓴다. */
  heartbeat(version: string, siteRead?: SiteReadStatus): Promise<void>
  getActiveSession(): Promise<SessionInfo | null>
  /** 공과사 웹 화면이 지금 브라우저에서 보이고 있는가(웹이 알린 값). 없는 서버에서는 호출하지 않아도 된다. */
  getWebFocus?(): Promise<boolean>
  getNotificationConfig(): Promise<NotificationConfig>
  /** 프로그램 이름(site=true면 브라우저에서 읽은 사이트 이름)만 AI에 보내 공부/딴짓/애매함을 판단받는다(동의한 사용자만). 이름 외에는 보내지 않는다. */
  judgeProgram?(sessionId: number, name: string, site: boolean): Promise<ProgramJudgement>
  /** 애매한 경우에 한해 동의한 사용자의 지정 사이트 페이지 제목이 교육 콘텐츠인지 서버(AI)에 묻는다. 제목은 판단에만 쓰이고 저장되지 않는다. */
  judgeContent?(sessionId: number, site: string, title: string): Promise<ContentVerdict>
  /** 알림 이력(명세 16.10). 같은 eventId를 다시 보내면 중복 저장되지 않고, respondedAt이 있으면 응답 시각이 채워진다. */
  postNotification(sessionId: number, n: NotificationRecord): Promise<void>
  /** 서버가 저장한 활동의 id를 돌려준다(같은 eventId를 다시 보내도 같은 id). */
  postActivity(a: QueuedActivity): Promise<{ id: number }>
  /** 딴짓 흐름 상태를 서버에 저장한다(같은 key를 다시 보내면 갱신, 없으면 만든다). */
  putEpisode(sessionId: number, e: EpisodeState): Promise<void>
  /** 이 세션의 딴짓 흐름(Helper가 다시 켜졌을 때 상태를 복구하려고) */
  getEpisodes(sessionId: number): Promise<RemoteEpisode[]>
}

/** 기기 토큰으로 호출할 수 있는 API만 담는다(docs/HELPER.md 3장). */
export function createHelperApi(opts: {
  baseUrl: string
  deviceId: number
  getToken: () => string | null
  fetchFn?: FetchFn
}): HelperApi {
  const base = normalizeBaseUrl(opts.baseUrl)
  const f = opts.fetchFn ?? fetch
  const call = <T>(path: string, init: { method?: string; body?: string } = {}) =>
    request<T>(f, `${base}${path}`, { ...init, token: opts.getToken() })

  return {
    async heartbeat(version, siteRead) {
      await call(`/api/devices/${opts.deviceId}/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({ helperVersion: version, ...(siteRead ? { siteRead } : {}) }),
      })
    },
    async getActiveSession() {
      try {
        return await call<SessionInfo>('/api/study-sessions/active')
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null
        throw e
      }
    },
    async getWebFocus() {
      return (await call<{ focused: boolean }>('/api/web-focus')).focused
    },
    getNotificationConfig: () => call<NotificationConfig>('/api/settings/notifications'),
    judgeProgram: (sessionId, name, site) =>
      call<ProgramJudgement>('/api/program-judgements', {
        method: 'POST',
        body: JSON.stringify({ sessionId, name, site }),
      }),
    async judgeContent(sessionId, site, title) {
      const r = await call<{ verdict: ContentVerdict }>('/api/content-judgements', {
        method: 'POST',
        body: JSON.stringify({ sessionId, site, title }),
      })
      return r.verdict
    },
    async postNotification(sessionId, n) {
      await call(`/api/study-sessions/${sessionId}/notifications`, {
        method: 'POST',
        body: JSON.stringify(n),
      })
    },
    async postActivity(a) {
      return call<{ id: number }>(`/api/study-sessions/${a.sessionId}/activities`, {
        method: 'POST',
        body: JSON.stringify({
          eventId: a.eventId,
          appId: a.appId,
          appName: a.appName,
          startedAt: a.startedAt,
          endedAt: a.endedAt,
          classification: a.classification,
          ...(a.episodeKey ? { episodeKey: a.episodeKey } : {}),
        }),
      })
    },
    async putEpisode(sessionId, e) {
      await call(
        `/api/study-sessions/${sessionId}/distraction-episodes/by-key/${encodeURIComponent(e.key)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            status: e.status,
            firstAlertedAt: e.firstAlertedAt,
            lastAlertedAt: e.lastAlertedAt,
          }),
        },
      )
    },
    getEpisodes: (sessionId) =>
      call<RemoteEpisode[]>(`/api/study-sessions/${sessionId}/distraction-episodes`),
  }
}
