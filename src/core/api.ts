// 백엔드 REST 호출. fetch 래퍼(타임아웃, 오류 구분)와 페어링 확정 요청이 있다.

/** 서버가 응답은 했지만 거절한 경우 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string
  ) {
    super(message)
  }
}

/** 서버에 닿지 못한 경우(오프라인, 시간 초과). 나중에 다시 시도하면 된다 */
export class NetworkError extends Error {}

type FetchFn = typeof fetch

const TIMEOUT_MS = 10_000

export const normalizeBaseUrl = (url: string): string => url.trim().replace(/\/+$/, '')

async function request<T>(
  fetchFn: FetchFn,
  url: string,
  init: { method: string; body?: string; token?: string | null }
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
      signal: AbortSignal.timeout(TIMEOUT_MS)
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
    // 본문이 JSON이 아니면 상태 코드만 쓴다
  }

  if (!res.ok) {
    const err = (json ?? {}) as { code?: string; message?: string }
    throw new ApiError(res.status, err.code ?? null, err.message ?? `HTTP ${res.status}`)
  }
  return json as T
}

export interface PairingRequest {
  code: string
  deviceName: string
  platform: 'MACOS' | 'WINDOWS'
  helperVersion: string
}

/** 연결 코드로 기기를 등록한다(인증 없음). 토큰은 이 응답에서 한 번만 받는다 */
export function confirmPairing(
  baseUrl: string,
  body: PairingRequest,
  fetchFn: FetchFn = fetch
): Promise<{ deviceId: number; deviceToken: string }> {
  return request(fetchFn, `${normalizeBaseUrl(baseUrl)}/api/device-pairings/confirm`, {
    method: 'POST',
    body: JSON.stringify(body)
  })
}
