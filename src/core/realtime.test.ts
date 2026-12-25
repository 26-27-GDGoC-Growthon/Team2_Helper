import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createEventFetcher,
  LongPollClient,
  type PollResult,
  type RealtimeEvent,
} from './realtime'

const evt = (id: string, type: string, version: number): RealtimeEvent => ({
  eventId: id,
  type,
  sessionId: 7,
  version,
})
const res = (version: number, events: RealtimeEvent[] = [], reset = false): PollResult => ({
  version,
  reset,
  events,
})

/** 요청을 직접 풀어 주는 가짜 서버: 요청마다 대기열에 쌓이고, 테스트가 응답하거나 실패시킨다. */
function setup() {
  const pending: {
    since: number | null
    signal: AbortSignal
    resolve(r: PollResult): void
    reject(e: Error): void
  }[] = []
  const events: RealtimeEvent[] = []
  const state = { connected: 0, online: [] as boolean[] }
  const client = new LongPollClient({
    fetchEvents: (since, signal) =>
      new Promise<PollResult>((resolve, reject) => {
        pending.push({ since, signal, resolve, reject })
      }),
    onConnected: () => state.connected++,
    onEvent: (e) => events.push(e),
    onStatus: (o) => state.online.push(o),
    maxBackoffMs: 8000,
    minIntervalMs: 300,
  })
  /** 마이크로태스크와 타이머를 비워 다음 요청이 대기열에 쌓이게 한다. */
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms)
  }
  return { client, pending, events, state, settle }
}

describe('LongPollClient', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('처음에는 since 없이 요청하고, 응답을 받으면 연결로 보고 상태 재조회를 요청한 뒤 그 버전으로 다시 요청한다', async () => {
    const { client, pending, state, settle } = setup()
    client.start()
    await settle()
    expect(pending).toHaveLength(1)
    expect(pending[0].since).toBeNull()
    pending[0].resolve(res(5, [], true))
    await settle()
    expect(state.connected).toBe(1)
    expect(state.online).toEqual([true])
    expect(pending).toHaveLength(2)
    expect(pending[1].since).toBe(5) // 기다리는 요청(서버가 붙들고 있는 요청)
  })

  it('이벤트를 전달하고 다음 요청은 응답의 버전부터 이어 간다', async () => {
    const { client, pending, events, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    pending[1].resolve(res(8, [evt('a', 'SESSION_STARTED', 6), evt('b', 'SESSION_COMPLETED', 8)]))
    await settle()
    expect(events.map((e) => e.type)).toEqual(['SESSION_STARTED', 'SESSION_COMPLETED'])
    expect(pending[2].since).toBe(8)
  })

  it('중복과 오래된(더 낮은 버전) 이벤트는 버린다', async () => {
    const { client, pending, events, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    pending[1].resolve(
      res(9, [
        evt('a', 'SESSION_STARTED', 6),
        evt('a', 'SESSION_STARTED', 6), // 중복
        evt('old', 'SESSION_PAUSED', 4), // 연결 시점보다 오래됨
        evt('b', 'SESSION_COMPLETED', 8),
        evt('late', 'SESSION_RESUMED', 7), // 더 최신 상태를 본 뒤에 나온 이전 이벤트
      ]),
    )
    await settle()
    expect(events.map((e) => e.type)).toEqual(['SESSION_STARTED', 'SESSION_COMPLETED'])
  })

  it('서버가 reset을 알리면(이벤트 유실·서버 재시작) 다시 상태 재조회를 요청하고 새 버전을 기준으로 삼는다', async () => {
    const { client, pending, events, state, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(50, [], true))
    await settle()
    pending[1].resolve(res(3, [], true)) // 서버가 다시 시작해 버전이 처음으로 돌아감
    await settle()
    expect(state.connected).toBe(2)
    expect(pending[2].since).toBe(3)
    pending[2].resolve(res(4, [evt('x', 'SESSION_STARTED', 4)]))
    await settle()
    expect(events).toHaveLength(1) // 새 기준(3)보다 새 이벤트라서 받는다
  })

  it('이벤트 없이 시간 제한으로 빈 응답이 오면 같은 버전으로 다시 요청한다(너무 빠르면 잠깐 쉰다)', async () => {
    const { client, pending, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    pending[1].resolve(res(5)) // 즉시 온 빈 응답
    await settle(100)
    expect(pending).toHaveLength(2) // 폭주하지 않게 쉬는 중
    await settle(200)
    expect(pending).toHaveLength(3)
    expect(pending[2].since).toBe(5)
  })

  it('실패하면 지수 백오프로 다시 시도하고, 같은 버전에서 이어 가며, 성공하면 백오프가 처음으로 돌아간다', async () => {
    const { client, pending, state, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    pending[1].reject(new Error('network'))
    await settle()
    expect(state.online).toEqual([true, false])
    await settle(999)
    expect(pending).toHaveLength(2)
    await settle(1) // 1초 뒤
    expect(pending).toHaveLength(3)
    expect(pending[2].since).toBe(5) // 보관 범위 안이면 놓친 이벤트도 받도록 같은 버전에서 이어 감
    pending[2].reject(new Error('network')) // 2초
    await settle(1999)
    expect(pending).toHaveLength(3)
    await settle(1)
    expect(pending).toHaveLength(4)
    pending[3].resolve(res(6, [evt('a', 'SESSION_STARTED', 6)])) // 성공
    await settle()
    expect(state.online).toEqual([true, false, true])
    pending[4].reject(new Error('network'))
    await settle(1000) // 다시 처음 간격(1초)
    expect(pending).toHaveLength(6)
  })

  it('stop하면 진행 중인 요청을 끊고 다시 요청하지 않는다', async () => {
    const { client, pending, state, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    client.stop()
    expect(pending[1].signal.aborted).toBe(true)
    expect(state.online).toEqual([true, false])
    pending[1].reject(new Error('aborted'))
    await settle(60_000)
    expect(pending).toHaveLength(2)
  })

  it('stop한 뒤 늦게 도착한 응답은 무시한다', async () => {
    const { client, pending, events, state, settle } = setup()
    client.start()
    await settle()
    pending[0].resolve(res(5, [], true))
    await settle()
    client.stop()
    pending[1].resolve(res(9, [evt('late', 'SESSION_STARTED', 9)]))
    await settle(1000)
    expect(events).toHaveLength(0)
    expect(state.connected).toBe(1)
  })
})

describe('createEventFetcher', () => {
  const okJson = (body: unknown) =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response

  it('기기 토큰과 since를 담아 요청한다', async () => {
    const fetchFn = vi.fn().mockResolvedValue(okJson({ version: 3, reset: false, events: [] }))
    const get = createEventFetcher({
      baseUrl: 'http://localhost:8080/',
      getToken: () => 'gdv_abc',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    const ctrl = new AbortController()
    expect(await get(null, ctrl.signal)).toEqual({ version: 3, reset: false, events: [] })
    await get(12, ctrl.signal)
    expect(fetchFn.mock.calls[0][0]).toBe('http://localhost:8080/api/realtime/events')
    expect(fetchFn.mock.calls[1][0]).toBe('http://localhost:8080/api/realtime/events?since=12')
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe('Bearer gdv_abc')
  })

  it('토큰이 없거나 서버가 거절하면 실패시킨다(호출한 쪽이 백오프로 다시 시도)', async () => {
    const ctrl = new AbortController()
    const noToken = createEventFetcher({ baseUrl: 'http://x', getToken: () => null })
    await expect(noToken(null, ctrl.signal)).rejects.toThrow()
    const denied = createEventFetcher({
      baseUrl: 'http://x',
      getToken: () => 'gdv_abc',
      fetchFn: (async () => ({ ok: false, status: 401 })) as unknown as typeof fetch,
    })
    await expect(denied(null, ctrl.signal)).rejects.toThrow('HTTP 401')
  })

  it('멈추라는 신호가 오면 진행 중인 요청을 끊는다', async () => {
    let seen: AbortSignal | undefined
    const get = createEventFetcher({
      baseUrl: 'http://x',
      getToken: () => 'gdv_abc',
      fetchFn: ((_url: string, init: RequestInit) => {
        seen = init.signal as AbortSignal
        return new Promise(() => undefined)
      }) as unknown as typeof fetch,
    })
    const ctrl = new AbortController()
    void get(1, ctrl.signal)
    await Promise.resolve()
    expect(seen?.aborted).toBe(false)
    ctrl.abort()
    expect(seen?.aborted).toBe(true)
  })
})
