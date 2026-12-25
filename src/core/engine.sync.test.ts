import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelperApi } from './api'
import { HelperEngine } from './engine'
import { ActivityQueue } from './queue'

/** 실시간 알림이 연결돼 있으면 세션·설정 주기 조회가 안전망 간격으로 줄어드는지 확인한다(가짜 타이머로 실제 타이머를 돌린다). */
function setup() {
  const calls = { session: 0, rules: 0 }
  const api: HelperApi = {
    heartbeat: async () => undefined,
    getActiveSession: async () => {
      calls.session++
      return null
    },
    getNotificationConfig: async () => {
      calls.rules++
      return { enabled: true, firstAlertSeconds: 30, repeatAlertSeconds: 300 }
    },
    postActivity: async () => ({ id: 1 }),
    getWebFocus: async () => false,
    postNotification: async () => undefined,
    putEpisode: async () => undefined,
    getEpisodes: async () => [],
  }
  let stored = ''
  const engine = new HelperEngine(
    {
      api,
      queue: new ActivityQueue({ read: () => stored || null, write: (t) => void (stored = t) }),
      detector: { getActiveApplication: async () => null, start: async () => undefined, stop: async () => undefined },
      now: () => Date.now(),
      idleSeconds: () => 0,
      notify: () => undefined,
      newId: () => 'id',
      onRevoked: () => undefined,
    },
    { selfAppIds: [], glanceMs: 0 },
  )
  return { engine, calls }
}

describe('HelperEngine 주기 조회(실시간 알림 연결 여부)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('실시간 알림이 없으면 세션은 3초, 설정은 10초마다 조회한다', async () => {
    const { engine, calls } = setup()
    await engine.start()
    const s0 = calls.session
    const r0 = calls.rules
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls.session - s0).toBe(10) // 30초 / 3초
    expect(calls.rules - r0).toBe(3) // 30초 / 10초
    await engine.stop()
  })

  it('실시간 알림이 연결돼 있으면 세션은 5초, 설정은 60초 간격의 안전망으로만 조회한다', async () => {
    const { engine, calls } = setup()
    await engine.start()
    engine.setRealtimeOnline(true)
    const s0 = calls.session
    const r0 = calls.rules
    await vi.advanceTimersByTimeAsync(60_000)
    // 세션은 5초 안전망으로 좁혀, 롱 폴링 이벤트를 놓치더라도 공부 시작·종료가 몇 초 안에 반영된다.
    // 틱이 3초마다라 실제 간격은 6초 안팎이므로 60초 동안 8~12회 조회된다.
    expect(calls.session - s0).toBeLessThanOrEqual(12)
    expect(calls.session - s0).toBeGreaterThanOrEqual(8)
    expect(calls.rules - r0).toBeLessThanOrEqual(1) // 60초마다
    await engine.stop()
  })

  it('연결이 끊기면 곧바로 원래 간격(3초·10초)으로 돌아온다', async () => {
    const { engine, calls } = setup()
    await engine.start()
    engine.setRealtimeOnline(true)
    await vi.advanceTimersByTimeAsync(5_000)
    engine.setRealtimeOnline(false)
    const s0 = calls.session
    const r0 = calls.rules
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls.session - s0).toBe(10)
    expect(calls.rules - r0).toBe(3)
    await engine.stop()
  })

  it('실시간 알림이 와서 직접 조회하면 안전망 시계도 거기서부터 다시 센다', async () => {
    const { engine, calls } = setup()
    await engine.start()
    engine.setRealtimeOnline(true)
    await vi.advanceTimersByTimeAsync(10_000)
    await engine.syncSession() // 이벤트로 직접 조회
    const s0 = calls.session
    await vi.advanceTimersByTimeAsync(3_000) // 직접 조회로부터 3초: 아직 안전망 간격(5초) 전
    expect(calls.session - s0).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000) // 8초 지남: 3초마다 확인하므로 6~9초 사이에 한 번 조회한다
    expect(calls.session - s0).toBe(1)
    await engine.stop()
  })
})
