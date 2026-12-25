import { describe, expect, it } from 'vitest'
import { confirmPairing, createHelperApi } from './api'
import { HelperEngine } from './engine'
import { ActivityQueue } from './queue'
import type { ActiveApplication } from './types'

// 실제 백엔드가 떠 있을 때만 실행: HELPER_E2E_URL=http://localhost:8080 npx vitest run e2e
const BASE = process.env.HELPER_E2E_URL
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function json(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

describe.skipIf(!BASE)('Helper ↔ 실제 백엔드', () => {
  it('연결 코드로 등록하고, 세션 중 활동을 분류해 서버에 기록한다', async () => {
    const email = `helper-${Date.now()}@t.com`
    const signup = await json('POST', '/api/auth/signup', {
      email,
      password: 'password123!',
      nickname: 'h',
    })
    const user = signup.body.accessToken as string

    // 1) 기기 연결: 웹에서 코드 발급 → Helper가 코드로 등록
    const pairing = await json('POST', '/api/device-pairings', undefined, user)
    const paired = await confirmPairing(BASE!, {
      code: pairing.body.code,
      deviceName: 'E2E Mac',
      platform: 'MACOS',
      helperVersion: '0.1.0',
    })
    expect(paired.deviceToken).toMatch(/^gdv_/)

    // 2) 웹에서 공부 시작
    const session = await json(
      'POST',
      '/api/study-sessions',
      { goal: 'e2e', studyType: 'PROGRAMMING' },
      user,
    )
    const sessionId = session.body.id as number

    // 3) Helper 엔진: 가짜 감지기가 VS Code → Steam 순서로 사용한 것처럼 알려 준다
    let current: ActiveApplication | null = null
    const store = { text: null as string | null }
    const notices: string[] = []
    let revoked = 0
    const engine = new HelperEngine(
      {
        api: createHelperApi({
          baseUrl: BASE!,
          deviceId: paired.deviceId,
          getToken: () => paired.deviceToken,
        }),
        detector: {
          getActiveApplication: async () => current,
          start: async () => undefined,
          stop: async () => undefined,
        },
        queue: new ActivityQueue({
          read: () => store.text,
          write: (t) => void (store.text = t),
        }),
        now: () => Date.now(),
        idleSeconds: () => 0,
        notify: (t, b) => void notices.push(`${t}|${b}`),
        newId: () => crypto.randomUUID(),
        onRevoked: () => void revoked++,
      },
      { version: '0.1.0', maxSegmentMs: 3000, selfAppIds: [] },
    )
    await engine.syncConfig()
    await engine.syncSession()
    await engine.heartbeat()
    expect(engine.getState().session?.id).toBe(sessionId)

    const hb = await json('GET', '/api/devices', undefined, user)
    expect(hb.body[0].status).toBe('CONNECTED')

    current = {
      appId: 'com.microsoft.VSCode',
      appName: 'Code',
      observedAt: '',
    }
    for (let i = 0; i < 5; i++) {
      await sleep(1000)
      await engine.tick()
    }
    current = {
      appId: 'com.valvesoftware.steam',
      appName: 'steam_osx',
      observedAt: '',
    }
    for (let i = 0; i < 5; i++) {
      await sleep(1000)
      await engine.tick()
    }
    // 4) 웹에서 공부 종료 → Helper가 마지막 구간을 마무리
    await engine.stop()
    await engine.flush()
    expect(store.text && JSON.parse(store.text)).toEqual([]) // 큐는 모두 비워짐

    const acts = (await json('GET', `/api/study-sessions/${sessionId}/activities`, undefined, user))
      .body as Array<Record<string, unknown>>
    const byApp = (name: string) => acts.filter((a) => a.appName === name)
    expect(byApp('VS Code').length).toBeGreaterThanOrEqual(1)
    expect(byApp('VS Code').every((a) => a.autoClassification === 'STUDY_ESTIMATED')).toBe(true)
    expect(byApp('Steam').length).toBeGreaterThanOrEqual(1)
    expect(byApp('Steam').every((a) => a.autoClassification === 'DISTRACTION_CANDIDATE')).toBe(true)
    // 서버가 인증된 기기 id로 기록한다
    expect(acts.every((a) => a.deviceId === String(paired.deviceId))).toBe(true)
    // 구간이 겹치지 않고 서버가 모두 받아들였다
    const total = acts.reduce((s, a) => s + (a.durationSeconds as number), 0)
    expect(total).toBeGreaterThanOrEqual(7)
    expect(notices).toHaveLength(0) // 30초 미만이라 알림 없음

    // 5) 웹에서 기기를 해제하면 Helper는 401을 받아 연결 해제를 알린다
    const devices = await json('GET', '/api/devices', undefined, user)
    expect(
      (await json('DELETE', `/api/devices/${devices.body[0].id}`, undefined, user)).status,
    ).toBe(204)
    await engine.heartbeat()
    expect(revoked).toBe(1)
  }, 60_000)
})
