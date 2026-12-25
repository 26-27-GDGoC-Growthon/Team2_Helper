import { describe, expect, it } from 'vitest'
import { ApiError, NetworkError, type HelperApi } from './api'
import { HelperEngine } from './engine'
import { ActivityQueue } from './queue'
import type {
  ActiveApplication,
  EpisodeState,
  RemoteEpisode,
  NotificationConfig,
  QueuedActivity,
  ProgramJudgement,
  SessionInfo,
} from './types'

/**
 * 가짜 AI의 이름 판단. 키는 "사이트|앱" 구분 + 소문자·공백 제거한 이름. 없는 이름은 공부로 답한다.
 * 사이트 youtube·reddit.com은 이름만으로 알 수 없어 애매함(제목이 없으면 딴짓)이다.
 */
const VERDICTS: Record<string, ProgramJudgement> = {
  'app|vscode': { verdict: 'STUDY' },
  'app|chrome': { verdict: 'STUDY' },
  'app|steam': { verdict: 'DISTRACTION' },
  'site|youtube': { verdict: 'AMBIGUOUS', fallback: 'DISTRACTION' },
  'site|reddit.com': { verdict: 'AMBIGUOUS', fallback: 'DISTRACTION' },
  'site|notion.so': { verdict: 'AMBIGUOUS', fallback: 'STUDY' },
}
const SESSION: SessionInfo = {
  id: 7,
  goal: 'g',
  studyType: 'PROGRAMMING',
  status: 'RUNNING',
}
const app = (appId: string, appName: string): ActiveApplication => ({
  appId,
  appName,
  observedAt: '',
})

function setup(
  over: { notification?: NotificationConfig; selfAppIds?: string[]; glanceMs?: number } = {},
) {
  const w = {
    now: Date.parse('2026-01-01T00:00:00Z'),
    idle: 0,
    webFocused: false,
    active: null as ActiveApplication | null,
    session: SESSION as SessionInfo | null,
    posted: [] as QueuedActivity[],
    failWith: null as Error | null,
    notification: over.notification ?? {
      enabled: true,
      firstAlertSeconds: 30,
      repeatAlertSeconds: 300,
      programCheckConsent: true, // 프로그램 이름 AI 판단에 동의한 사용자
    },
    revoked: 0,
    /** 서버(AI)로 보낸 프로그램 이름 */
    judgedNames: [] as string[],
    heartbeats: [] as (string | undefined)[],
    siteRead: null as 'OK' | 'DENIED' | 'ERROR' | null,
    /** 가짜 AI의 판단을 바꿔 끼운다 */
    verdicts: { ...VERDICTS } as Record<string, ProgramJudgement>,
    notices: [] as {
      sessionId: number
      eventId: string
      notificationType: string
      occurredAt: string
      respondedAt?: string
    }[],
    episodes: [] as { sessionId: number; state: EpisodeState }[],
    remoteEpisodes: [] as RemoteEpisode[],
    putFail: null as Error | null,
    notifications: [] as string[],
    notifySessions: [] as (number | undefined)[],
    stored: '' as string,
    judged: [] as { site: string; title: string }[],
    verdict: 'EDUCATIONAL' as 'EDUCATIONAL' | 'NOT_EDUCATIONAL' | 'UNKNOWN',
    n: 0,
  }
  const api: HelperApi = {
    heartbeat: async (_v, siteRead) => void w.heartbeats.push(siteRead),
    getActiveSession: async () => w.session,
    getNotificationConfig: async () => w.notification,
    postActivity: async (a) => {
      if (w.failWith) throw w.failWith
      w.posted.push(a)
      return { id: 100 + w.posted.length }
    },
    judgeProgram: async (_id, name, site) => {
      w.judgedNames.push(name)
      return w.verdicts[`${site ? 'site' : 'app'}|${name.toLowerCase().replace(/\s+/g, '')}`] ?? { verdict: 'STUDY' }
    },
    getWebFocus: async () => w.webFocused,
    judgeContent: async (_id, site, title) => {
      w.judged.push({ site, title })
      return w.verdict
    },
    postNotification: async (sessionId, n) => {
      w.notices.push({ sessionId, ...n })
    },
    putEpisode: async (sessionId, state) => {
      if (w.putFail) throw w.putFail
      w.episodes.push({ sessionId, state })
    },
    getEpisodes: async () => w.remoteEpisodes,
  }
  const queue = new ActivityQueue({
    read: () => w.stored || null,
    write: (t) => void (w.stored = t),
  })
  const engine = new HelperEngine(
    {
      api,
      queue,
      detector: {
        getActiveApplication: async () => w.active,
        siteReadStatus: () => w.siteRead,
        start: async () => undefined,
        stop: async () => undefined,
      },
      now: () => w.now,
      idleSeconds: () => w.idle,
      notify: (title, body, sessionId) => {
        w.notifications.push(`${title}|${body}`)
        w.notifySessions.push(sessionId)
      },
      // 재시작 뒤처럼 흔한 프로그램의 판단이 디스크 캐시에 이미 있는 상태로 시작한다(처음 보는 이름은 AI 답이 올 때까지 한 박자 늦는다).
      cache: {
        load: () => ({
          notification: w.notification,
          verdicts: Object.fromEntries(
            Object.entries(VERDICTS).map(([k, v]) => [
              `PROGRAMMING|${k}`,
              v.verdict === 'AMBIGUOUS' ? `AMBIGUOUS:${v.fallback ?? 'STUDY'}` : v.verdict,
            ]),
          ),
        }),
        save: () => undefined,
      },
      newId: () => `e${++w.n}`,
      onRevoked: () => void w.revoked++,
    },
    { selfAppIds: over.selfAppIds ?? [], glanceMs: over.glanceMs ?? 0 },
  )
  const advance = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      w.now += 1000
      await engine.tick()
    }
  }
  return { w, engine, queue, advance }
}

/** 방금 서버로 보낸 흐름 상태 중 가장 최근 흐름의 키 */
function lastKey(s: ReturnType<typeof setup>): string {
  return s.w.episodes.at(-1)!.state.key
}

/** 서버로 보낸 활동 중 프로그램의 합계 시간(초) */
function secondsOf(s: ReturnType<typeof setup>, name: string): number {
  return s.w.posted
    .filter((a) => a.appName === name)
    .reduce((t, a) => t + (Date.parse(a.endedAt) - Date.parse(a.startedAt)) / 1000, 0)
}

const ready = async (s: ReturnType<typeof setup>) => {
  await s.engine.syncConfig()
  await s.engine.syncSession()
}

describe('HelperEngine', () => {
  it('YouTube 사이에 낀 짧은 Chrome(새 탭을 만드는 순간)은 YouTube로 기록한다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = { ...app('com.google.Chrome', 'Chrome'), site: 'YouTube' }
    await s.advance(12)
    s.w.active = app('com.google.Chrome', 'Chrome') // 새 탭: 아직 사이트가 아님
    await s.advance(4)
    s.w.active = { ...app('com.google.Chrome', 'Chrome'), site: 'YouTube' }
    await s.advance(12)
    s.w.session = { ...SESSION, status: 'COMPLETED' }
    await s.engine.syncSession()
    await s.engine.tick()
    expect(secondsOf(s, 'Chrome')).toBe(0)
    expect(secondsOf(s, 'YouTube')).toBeGreaterThanOrEqual(26)
  })

  it('진행 중인 세션이 없으면 아무것도 기록하지 않는다', async () => {
    const s = setup()
    s.w.session = null
    await ready(s)
    s.w.active = app('code.exe', 'Code')
    await s.advance(20)
    expect(s.queue.size).toBe(0)
    expect(s.engine.getState().tracking).toBe('no-session')
  })

  it('세션 중 활성 프로그램을 구간으로 묶어 분류하고 서버로 보낸다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(5)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(4)
    await s.engine.flush()
    expect(s.w.posted).toHaveLength(1)
    expect(s.w.posted[0]).toMatchObject({
      sessionId: 7,
      appName: 'VS Code',
      appId: 'code.exe',
      classification: 'STUDY_ESTIMATED',
    })
    // 마지막 구간(Steam)은 세션이 끝날 때 마무리된다
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    expect(s.w.posted.map((p) => p.classification)).toEqual([
      'STUDY_ESTIMATED',
      'DISTRACTION_CANDIDATE',
    ])
    expect(s.queue.size).toBe(0)
  })

  it('Chrome은 사이트 이름(도메인)을 하나의 프로그램처럼 기록하고, 읽지 못하면 그냥 Chrome으로 기록한다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'github.com' }
    await s.advance(5)
    s.w.active = app('chrome.exe', 'Google Chrome') // 주소를 못 읽음(새 탭·권한 없음·설정 끔)
    await s.advance(5)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.posted.map((p) => [p.appId, p.appName])).toEqual([
      ['site:github.com', 'github.com'],
      ['chrome.exe', 'Chrome'],
    ])
    // 서버로 가는 값에는 도메인만 있다(경로·검색어 없음)
    expect(JSON.stringify(s.w.posted)).not.toMatch(/[/?]/)
  })

  const CONSENT = {
    enabled: true,
    firstAlertSeconds: 30,
    repeatAlertSeconds: 300,
    programCheckConsent: true,
    contentCheckConsent: true,
  }

  it('AI 판단: 처음 보는 프로그램은 이름만 한 번 보내고, 답이 오면 그 분류로 기록한다', async () => {
    const s = setup()
    s.w.verdicts['app|notepad'] = { verdict: 'DISTRACTION' }
    await ready(s)
    s.w.active = app('notepad.exe', 'Notepad')
    await s.advance(8)
    s.w.active = app('code.exe', 'Visual Studio Code') // 구간을 닫는다
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judgedNames).toEqual(['Notepad']) // 이름만, 한 번만
    const kinds = s.w.posted.filter((p) => p.appName === 'Notepad').map((p) => p.classification)
    expect(kinds.at(-1)).toBe('DISTRACTION_CANDIDATE')
    expect(JSON.stringify(s.w.posted)).not.toContain('goal')
  })

  it('AI 판단: 프로그램 이름 판단에 동의하지 않으면 이름을 보내지 않고 모두 공부로 기록하며 알리지 않는다', async () => {
    const s = setup({ notification: { enabled: true, firstAlertSeconds: 30, repeatAlertSeconds: 300 } })
    await ready(s)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(60)
    s.w.active = app('notepad.exe', 'Notepad')
    await s.advance(5)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judgedNames).toEqual([])
    expect(s.w.posted.every((p) => p.classification === 'STUDY_ESTIMATED')).toBe(true)
    expect(s.w.notifications).toHaveLength(0)
  })

  it('AI 판단: 판단하지 못하면(UNKNOWN) 공부로 두고 60초 뒤에 다시 묻는다', async () => {
    const s = setup()
    s.w.verdicts['app|notepad'] = { verdict: 'UNKNOWN' }
    await ready(s)
    s.w.active = app('notepad.exe', 'Notepad')
    await s.advance(30)
    expect(s.w.judgedNames).toEqual(['Notepad'])
    await s.advance(40)
    expect(s.w.judgedNames).toEqual(['Notepad', 'Notepad'])
  })

  it('제목 판단: 제목 동의가 없으면 애매한 YouTube의 제목을 읽어도 보내지 않고 딴짓으로 기록한다', async () => {
    const s = setup() // 이름 판단 동의만 있다
    await ready(s)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '스프링 강의' }
    await s.advance(6)
    s.w.active = app('code.exe', 'Visual Studio Code') // 구간을 닫는다
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judged).toEqual([])
    expect(s.w.posted.map((p) => p.classification)).toEqual(['DISTRACTION_CANDIDATE'])
  })

  it('제목 판단: 동의했고 AI가 교육 콘텐츠로 판단하면 그 구간부터 공부로 기록한다(같은 제목은 한 번만 묻는다)', async () => {
    const s = setup({ notification: CONSENT })
    await ready(s)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '스프링 강의' }
    await s.advance(10)
    s.w.active = app('code.exe', 'Visual Studio Code') // 구간을 닫는다
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judged).toEqual([{ site: 'YouTube', title: '스프링 강의' }])
    const kinds = s.w.posted.map((p) => p.classification)
    expect(kinds[0]).toBe('DISTRACTION_CANDIDATE') // 제목 답이 오기 전에는 YouTube를 딴짓으로 본다
    expect(kinds[kinds.length - 1]).toBe('STUDY_ESTIMATED') // 답이 온 뒤
    // 서버로 가는 활동에는 제목이 없다
    expect(JSON.stringify(s.w.posted)).not.toContain('스프링')
  })

  it('제목 판단: 교육 콘텐츠가 아니라는 판단이면 딴짓으로 기록하고, 애매하지 않거나 지정 사이트가 아니면 제목을 보내지 않는다', async () => {
    const s = setup({ notification: CONSENT })
    await ready(s)
    s.w.verdict = 'NOT_EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '먹방' }
    await s.advance(8)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'github.com', title: '비공개 저장소' }
    await s.advance(4)
    s.w.active = { ...app('steam.exe', 'Steam'), title: '게임 제목' } // 이름만으로 딴짓이 분명하면 제목은 필요 없다
    await s.advance(4)
    s.w.active = app('code.exe', 'Visual Studio Code') // 구간을 닫는다
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judged).toEqual([{ site: 'YouTube', title: '먹방' }])
    const yt = s.w.posted.filter((p) => p.appName === 'YouTube').map((p) => p.classification)
    expect(yt.at(-1)).toBe('DISTRACTION_CANDIDATE')
  })

  it('제목 판단: YouTube에 한정되지 않는다 — 이름만으로 알 수 없는 어떤 사이트든 제목으로 판단하고, 애매하지 않은 사이트의 제목은 보내지 않는다', async () => {
    const s = setup({ notification: CONSENT })
    await ready(s)
    s.w.verdict = 'EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'reddit.com', title: 'Spring Boot 트랜잭션 질문' }
    await s.advance(8)
    s.w.verdict = 'NOT_EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'notion.so', title: '주말 여행 계획' }
    await s.advance(8)
    // 이름만으로 공부가 분명한 사이트(처음 보는 사이트)는 제목을 보내지 않는다
    s.w.verdicts['site|github.com'] = { verdict: 'STUDY' }
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'github.com', title: '비공개 저장소' }
    await s.advance(8)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(2)
    await s.engine.flush()
    expect(s.w.judged).toEqual([
      { site: 'reddit.com', title: 'Spring Boot 트랜잭션 질문' },
      { site: 'notion.so', title: '주말 여행 계획' },
    ])
    expect(s.engine.wantsTitle('github.com')).toBe(false)
    expect(s.engine.wantsTitle('reddit.com')).toBe(true)
    const by = (n: string) => s.w.posted.filter((p) => p.appName === n).map((p) => p.classification)
    expect(by('reddit.com').at(-1)).toBe('STUDY_ESTIMATED') // 관련 있는 글은 공부
    expect(by('notion.so').at(-1)).toBe('DISTRACTION_CANDIDATE') // 공부 도구여도 내용이 여행 계획이면 딴짓
  })

  it('제목 판단: 제목 동의가 없으면 애매한 사이트는 서버가 알려 준 기본값으로 기록한다(제목은 읽지도 보내지도 않는다)', async () => {
    const s = setup() // 이름 판단 동의만 있다
    await ready(s)
    expect(s.engine.wantsTitle('reddit.com')).toBe(false)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'notion.so', title: '아무 제목' }
    await s.advance(6)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'reddit.com', title: '아무 제목' }
    await s.advance(6)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(2)
    await s.engine.flush()
    const by = (n: string) => s.w.posted.filter((p) => p.appName === n).map((p) => p.classification)
    expect(by('notion.so')[0]).toBe('STUDY_ESTIMATED') // 기본값 공부
    expect(by('reddit.com')[0]).toBe('DISTRACTION_CANDIDATE') // 기본값 딴짓
    expect(s.w.judged).toEqual([])
  })

  it('제목 판단: 영상을 가만히 보고 있어도(입력 없음) 제목을 보고 AI가 딴짓이라 한 것은 딴짓으로 기록하고, 교육 영상은 공부로 기록한다', async () => {
    const s = setup({ notification: CONSENT })
    await ready(s)
    s.w.idle = 60 // 입력 없이 영상만 재생 중
    s.w.verdict = 'NOT_EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '먹방 모음' }
    await s.advance(10)
    s.w.verdict = 'EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '스프링 강의 3강' }
    await s.advance(10)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(2)
    await s.engine.flush()
    const kinds = s.w.posted.filter((p) => p.appName === 'YouTube').map((p) => p.classification)
    expect(kinds).toContain('DISTRACTION_CANDIDATE') // 가만히 봐도 먹방은 딴짓
    expect(kinds.at(-1)).toBe('STUDY_ESTIMATED') // 강의는 공부
  })

  it('기본값(추정) 딴짓: 제목 판단이 없어 기본값으로 딴짓이 된 사이트는 알림 기준을 2배로 늦추고 "(추정)"을 붙인다', async () => {
    const s = setup() // 제목 판단 동의 없음: YouTube는 기본값(딴짓)
    await ready(s)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube' }
    await s.advance(45)
    expect(s.w.notifications).toHaveLength(0) // 30초가 지나도 아직 알리지 않는다(기준 2배 = 60초)
    await s.advance(20)
    expect(s.w.notifications).toHaveLength(1)
    expect(s.w.notifications[0]).toContain('(추정)')
  })

  it('제목을 실제로 보고 딴짓이라 판단한 것은 추정이 아니므로 기준 시간(30초)에 바로 알리고 "(추정)"이 없다', async () => {
    const s = setup({ notification: CONSENT })
    await ready(s)
    s.w.verdict = 'NOT_EDUCATIONAL'
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), site: 'YouTube', title: '먹방 모음' }
    await s.advance(36)
    expect(s.w.notifications).toHaveLength(1)
    expect(s.w.notifications[0]).not.toContain('(추정)')
  })

  it('이름만으로 딴짓이 분명한 프로그램(Steam)은 추정이 아니다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(32)
    expect(s.w.notifications).toHaveLength(1)
    expect(s.w.notifications[0]).not.toContain('(추정)')
  })

  it('Chrome 사이트 읽기 상태를 하트비트로 서버에 알린다(권한이 거부되면 DENIED, 모르면 보내지 않는다)', async () => {
    const s = setup()
    await s.engine.heartbeat()
    expect(s.w.heartbeats.at(-1)).toBeUndefined() // 아직 시도한 적이 없다
    s.w.siteRead = 'DENIED'
    await s.engine.heartbeat()
    expect(s.w.heartbeats.at(-1)).toBe('DENIED')
    s.w.siteRead = 'OK' // 사용자가 권한을 켜서 다시 읽게 됨
    await s.engine.heartbeat()
    expect(s.w.heartbeats.at(-1)).toBe('OK')
  })

  it('입력 없이 가만히 창을 보고 있으면 이름만으로 본 딴짓 후보도 공부로 기록하고, 딴짓이 아닌 것은 그대로 둔다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('steam.exe', 'Steam') // 딴짓 후보
    s.w.idle = 0
    await s.advance(4) // 입력하며 사용: 딴짓
    s.w.idle = 40 // 입력 없이 가만히
    await s.advance(4)
    s.w.active = app('code.exe', 'Visual Studio Code') // 공부 프로그램은 가만히 있어도 그대로 공부
    await s.advance(4)
    s.w.idle = 0
    s.w.active = app('chrome.exe', 'Google Chrome') // 공부로 판단된 프로그램은 그대로 공부
    await s.advance(4)
    s.w.idle = 40
    await s.advance(3)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    expect(s.w.posted.map((p) => `${p.appName}:${p.classification}`)).toEqual([
      'Steam:DISTRACTION_CANDIDATE',
      'Steam:STUDY_ESTIMATED',
      'VS Code:STUDY_ESTIMATED',
      'Chrome:STUDY_ESTIMATED',
      'Chrome:STUDY_ESTIMATED',
    ])
  })

  it('몇 초 스친 창 전환은 앞 프로그램에 합치고, 5초 이상 이어진 전환만 바뀐 것으로 기록한다', async () => {
    const s = setup({ glanceMs: 5000 })
    await ready(s)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(10)
    s.w.active = app('chrome.exe', 'Google Chrome') // 3초만 스침
    await s.advance(3)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(6)
    s.w.active = app('steam.exe', 'Steam') // 8초 이어짐: 바뀐 것
    await s.advance(8)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    // VS Code가 끊기지 않고 이어지고(스친 Chrome은 기록하지 않음), 그다음 Steam만 남는다
    expect(s.w.posted.map((p) => p.appName)).toEqual(['VS Code', 'VS Code', 'Steam'])
    expect(s.w.posted.some((p) => p.appName === 'Chrome')).toBe(false)
  })

  it('5초 이상 이어진 전환은 확정이 늦어도 실제로 바뀐 시각부터 기록해 시간이 밀리지 않는다', async () => {
    const s = setup({ glanceMs: 5000 })
    await ready(s)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(10)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(1)
    const steamFirstSeen = new Date(s.w.now).toISOString() // Steam을 처음 본 시각
    await s.advance(9)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    const steam = s.w.posted.filter((p) => p.appName === 'Steam')
    const code = s.w.posted.filter((p) => p.appName === 'VS Code')
    expect(steam[0].startedAt).toBe(steamFirstSeen) // 5초 뒤가 아니라 처음 본 시각
    expect(code[code.length - 1].endedAt).toBe(steamFirstSeen) // 앞 구간은 그 시각에 끝나고 빈틈이 없다
  })

  it('Chrome에서 공과사 화면을 보는 시간은 기록하지 않는다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(5)
    s.w.active = { ...app('chrome.exe', 'Google Chrome'), ownSite: true } // 공과사 탭
    await s.advance(6)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(5)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    expect(s.w.posted.some((p) => p.appName === 'Chrome')).toBe(false)
    expect(s.w.posted.map((p) => p.appName)).toEqual(['VS Code', 'VS Code'])
  })

  it('웹이 \"공과사 화면을 보는 중\"이라고 알리면, 브라우저가 맨 앞이어도 그 시간은 Chrome으로 기록하지 않는다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(5)
    s.w.active = app('chrome.exe', 'Google Chrome') // 주소는 못 읽는 상태
    s.w.webFocused = true // 웹이 알림: 공과사 탭을 보는 중
    await s.advance(8)
    s.w.webFocused = false // 다른 사이트로 이동
    await s.advance(8)
    s.w.active = app('code.exe', 'Visual Studio Code')
    await s.advance(3)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    const chrome = s.w.posted.filter((p) => p.appName === 'Chrome')
    // 공과사를 본 8초는 빠지고, 그 뒤 다른 사이트를 본 구간만 Chrome으로 남는다
    const chromeSeconds = chrome.reduce(
      (sum, p) => sum + (Date.parse(p.endedAt) - Date.parse(p.startedAt)) / 1000,
      0,
    )
    expect(chromeSeconds).toBeGreaterThan(5)
    expect(chromeSeconds).toBeLessThan(10)
  })

  it('구간은 서로 겹치지 않고 이어진다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Code')
    await s.advance(40)
    s.w.session = null
    await s.engine.syncSession()
    await s.engine.flush()
    const segs = s.w.posted
    expect(segs.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < segs.length; i++)
      expect(Date.parse(segs[i].startedAt)).toBe(Date.parse(segs[i - 1].endedAt))
  })

  it('예외 프로그램과 Helper 자신은 기록하지 않는다', async () => {
    const s = setup({ selfAppIds: ['com.gonggwasa.helper'] })
    await ready(s)
    s.w.active = app('spotify.exe', 'Spotify')
    await s.advance(6)
    s.w.active = app('com.gonggwasa.helper', '공과사 Helper')
    await s.advance(6)
    s.w.active = null
    await s.advance(2)
    expect(s.queue.size).toBe(0)
  })

  it('자리를 비우면(유휴) 기록하지 않는다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Code')
    await s.advance(4)
    s.w.idle = 600
    await s.advance(30)
    expect(s.engine.getState().tracking).toBe('idle')
    expect(s.queue.size + s.w.posted.length).toBe(1) // 유휴 직전까지의 구간 하나뿐
    expect(s.engine.getState().current).toBeNull()
  })

  it('휴식 중에는 기록하지 않는다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Code')
    await s.advance(3)
    s.w.session = { ...SESSION, status: 'PAUSED' }
    await s.engine.syncSession()
    await s.advance(30)
    await s.engine.flush()
    expect(s.engine.getState().tracking).toBe('paused')
    expect(s.w.posted).toHaveLength(1)
    expect(
      Date.parse(s.w.posted[0].endedAt) - Date.parse(s.w.posted[0].startedAt),
    ).toBeLessThanOrEqual(4000)
  })

  it('오프라인이면 큐에 남겨 두었다가 복구되면 다시 보낸다(같은 eventId)', async () => {
    const s = setup()
    await ready(s)
    s.w.failWith = new NetworkError('down')
    s.w.active = app('code.exe', 'Code')
    await s.advance(20)
    await s.engine.flush()
    expect(s.engine.getState().connection).toBe('offline')
    const queued = s.queue.size
    expect(queued).toBeGreaterThan(0)
    s.w.failWith = null
    await s.engine.flush()
    expect(s.queue.size).toBe(0)
    expect(s.w.posted).toHaveLength(queued)
    expect(new Set(s.w.posted.map((p) => p.eventId)).size).toBe(queued)
    expect(s.engine.getState().connection).toBe('online')
  })

  it('앱을 껐다 켜도 못 보낸 기록이 남아 있다', async () => {
    const s = setup()
    await ready(s)
    s.w.failWith = new NetworkError('down')
    s.w.active = app('code.exe', 'Code')
    await s.advance(20)
    const reopened = new ActivityQueue({
      read: () => s.w.stored || null,
      write: () => undefined,
    })
    expect(reopened.size).toBe(s.queue.size)
    expect(reopened.size).toBeGreaterThan(0)
  })

  it('다시 보내도 소용없는 기록(겹침·끝난 세션)은 버린다', async () => {
    const s = setup()
    await ready(s)
    s.w.failWith = new ApiError(422, 'ACTIVITY_OVERLAP', 'overlap')
    s.w.active = app('code.exe', 'Code')
    await s.advance(20)
    await s.engine.flush()
    expect(s.queue.size).toBe(0)
    expect(s.w.posted).toHaveLength(0)
  })

  it('토큰이 폐기되면(401) 한 번만 알리고 더 보내지 않는다', async () => {
    const s = setup()
    await ready(s)
    s.w.failWith = new ApiError(401, 'UNAUTHORIZED', 'no')
    s.w.active = app('code.exe', 'Code')
    await s.advance(20)
    await s.engine.flush()
    await s.engine.flush()
    expect(s.w.revoked).toBe(1)
    expect(s.queue.size).toBeGreaterThan(0)
  })

  it('딴짓 후보를 기준 시간 넘게 쓰면 알리고, 반복 간격이 지나야 다시 알린다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(29)
    expect(s.w.notifications).toHaveLength(0)
    await s.advance(2)
    expect(s.w.notifications).toHaveLength(1)
    expect(s.w.notifications[0]).toContain('Steam')
    // 알림을 누르면 이 세션의 웹 화면을 열 수 있도록 세션 id를 함께 넘긴다
    expect(s.w.notifySessions[0]).toBe(7)
    await s.advance(200)
    expect(s.w.notifications).toHaveLength(1)
    await s.advance(100)
    expect(s.w.notifications).toHaveLength(2)
  })

  it('다른 프로그램으로 바꾸면 딴짓 시간이 처음부터 다시 센다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(25)
    s.w.active = app('code.exe', 'Code')
    await s.advance(5)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(25)
    expect(s.w.notifications).toHaveLength(0)
  })

  it('알림이 꺼져 있거나 딴짓이 아니면 알리지 않는다', async () => {
    const off = setup({
      notification: {
        enabled: false,
        firstAlertSeconds: 30,
        repeatAlertSeconds: 300,
      },
    })
    await ready(off)
    off.w.active = app('steam.exe', 'Steam')
    await off.advance(120)
    expect(off.w.notifications).toHaveLength(0)

    const study = setup()
    await ready(study)
    study.w.active = app('chrome.exe', 'Chrome')
    await study.advance(120)
    expect(study.w.notifications).toHaveLength(0)
  })

  it('시스템이 잠기면 구간을 끝내고 기록을 멈춘다', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('code.exe', 'Code')
    await s.advance(5)
    s.engine.setSystemInactive(true)
    await s.advance(30)
    expect(s.engine.getState().tracking).toBe('inactive')
    expect(s.queue.size + s.w.posted.length).toBe(1)
    s.engine.setSystemInactive(false)
    await s.advance(5)
    expect(s.engine.getState().tracking).toBe('tracking')
  })

  it('종료(stop)하면 마지막 구간까지 보내고 큐를 비운다(전송이 진행 중이어도)', async () => {
    const s = setup()
    await ready(s)
    s.w.active = app('steam.exe', 'Steam')
    await s.advance(20) // 15초 구간이 이미 한 번 끊겨 전송이 진행 중일 수 있다
    await s.engine.stop()
    expect(s.queue.size).toBe(0)
    expect(s.w.posted.length).toBeGreaterThanOrEqual(2)
    expect(s.w.posted.at(-1)!.endedAt).toBe(new Date(s.w.now).toISOString())
  })

  describe('딴짓 흐름(Distraction Episode)과 알림 정책', () => {
    const VS = () => app('code.exe', 'Code')
    const GAME = () => app('steam.exe', 'Steam')
    const SNS = () => app('kakao.exe', 'Discord')
    /** 서버로 보낸 활동 중 딴짓 후보의 흐름 키(중복 제거) */
    const keysOf = (s: ReturnType<typeof setup>) => [
      ...new Set(s.w.posted.filter((a) => a.episodeKey).map((a) => a.episodeKey)),
    ]
    const lastState = (s: ReturnType<typeof setup>, key: string) =>
      s.w.episodes.filter((e) => e.state.key === key).at(-1)!.state
    it('시나리오 1: 짧은 딴짓 사이에 공부가 끼면 흐름이 나뉜다(알림·이유 질문 없음)', async () => {
      const s = setup()
      await ready(s)
      s.w.active = VS()
      await s.advance(5)
      s.w.active = GAME()
      await s.advance(10)
      s.w.active = VS()
      await s.advance(20)
      s.w.active = GAME()
      await s.advance(15)
      s.w.active = VS()
      await s.advance(3)
      await s.engine.flush()
      const games = s.w.posted.filter((a) => a.appName === 'Steam')
      expect(games).toHaveLength(2) // 개별 활동 기록은 그대로 2개
      expect(keysOf(s)).toHaveLength(2) // 사이에 공부(20초)가 끼었으므로 두 흐름
      expect(s.w.notifications).toHaveLength(0)
    })

    it('딴짓 뒤 공과사 타이머 화면을 보면 그 흐름은 끝나고, 이후 딴짓은 새 흐름·새 연속 시간으로 센다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = VS()
      await s.advance(5)
      s.w.active = GAME()
      await s.advance(20) // 알림 기준(30초) 전
      s.w.active = { ...app('chrome.exe', 'Google Chrome'), ownSite: true } // 게임을 끄고 공과사 타이머 화면을 봄
      await s.advance(20)
      s.w.active = GAME()
      await s.advance(15) // 이어 붙었다면 20+15=35초라 여기서 알림이 울린다
      s.w.active = VS()
      await s.advance(3)
      await s.engine.flush()
      expect(keysOf(s)).toHaveLength(2)
      expect(s.w.notifications).toHaveLength(0)
    })

    it('공과사 화면을 잠깐(10초 미만) 스쳐도 흐름은 이어진다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(20)
      s.w.active = { ...app('chrome.exe', 'Google Chrome'), ownSite: true }
      await s.advance(5)
      s.w.active = GAME()
      await s.advance(15)
      s.w.active = VS()
      await s.advance(3)
      await s.engine.flush()
      expect(keysOf(s)).toHaveLength(1)
    })

    it('시나리오 2: 45초 딴짓이면 30초에 최초 알림 1회와 이유 질문 1회', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(29)
      expect(s.w.notifications).toHaveLength(0)
      await s.advance(2)
      expect(s.w.notifications).toHaveLength(1)
      await s.advance(14)
      expect(s.w.notifications).toHaveLength(1)
      const key = lastKey(s)
      expect(lastState(s, key).firstAlertedAt).toBeTruthy()
    })

    it('시나리오 3: 공부가 끼면 흐름이 나뉘지만 알림은 쿨타임이 세션 전체에 적용된다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(60)
      expect(s.w.notifications).toHaveLength(1)
      s.w.active = VS()
      await s.advance(40)
      s.w.active = GAME()
      await s.advance(60)
      s.w.active = VS()
      await s.advance(2)
      await s.engine.flush()
      expect(s.w.notifications).toHaveLength(1) // 쿨타임(5분) 안이므로 추가 알림 없음
      expect(keysOf(s)).toHaveLength(2) // 공부(40초)를 사이에 두고 두 흐름
      // 개별 활동은 15초 단위로 모두 남고, 합계는 딴짓 후보 시간(120초)과 같다(사이의 공부 시간은 제외)
      expect(secondsOf(s, 'Steam')).toBe(120)
    })

    it('시나리오 4: 딴짓 프로그램 간 전환은 하나의 흐름이지만, 알림 기준 시간은 프로그램이 열린 순간부터 센다(합치지 않는다)', async () => {
      const s = setup()
      s.w.verdicts['app|discord'] = { verdict: 'DISTRACTION' }
      await ready(s)
      s.w.active = GAME()
      await s.advance(20)
      s.w.active = SNS()
      await s.advance(20)
      expect(s.w.notifications).toHaveLength(0) // 합치면 40초지만 각 프로그램은 30초 미만
      await s.advance(13) // Discord는 처음 보는 이름이라 AI 답을 기다린 1초 뒤부터 센다
      expect(s.w.notifications).toHaveLength(1) // Discord를 연 지 30초가 된 시점
      const shown = /^.*\|Discord (\d+)초째/.exec(s.w.notifications.at(-1) ?? '')
      expect(shown).toBeTruthy()
      expect(Number(shown?.[1])).toBeGreaterThanOrEqual(30)
      s.w.active = app('epic.exe', 'Steam')
      await s.advance(10)
      s.w.active = VS()
      await s.advance(2)
      await s.engine.flush()
      expect(keysOf(s)).toHaveLength(1) // 흐름은 그대로 하나
    })

    it('알림 기준 시간은 프로그램이 처음 열린 순간부터다(5초 미만 스침 뒤에도 앞 프로그램 시간을 이어 센다)', async () => {
      const s = setup({ glanceMs: 5000 })
      await ready(s)
      s.w.active = GAME()
      await s.advance(20)
      s.w.active = VS() // 3초만 스침 → 전환으로 보지 않는다
      await s.advance(3)
      s.w.active = GAME()
      await s.advance(8) // Steam을 처음 연 지 31초
      expect(s.w.notifications).toHaveLength(1)
    })

    it('시나리오 5: 안정적인 공부 복귀(120초) 뒤 딴짓은 새 흐름이며 쿨타임 안이면 알림을 보류한다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(60)
      expect(s.w.notifications).toHaveLength(1)
      s.w.active = VS()
      await s.advance(125)
      s.w.active = GAME()
      await s.advance(60) // 직전 알림 후 5분 안
      s.w.active = VS()
      await s.advance(2)
      await s.engine.flush()
      expect(keysOf(s)).toHaveLength(2)
      expect(s.w.notifications).toHaveLength(1)
      const [first] = keysOf(s)
      expect(lastState(s, first as string).status).toBe('COMPLETED')
    })

    it('시나리오 5b: 쿨타임이 끝났을 때 아직 딴짓 중이면 그때 알린다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(40)
      s.w.active = VS()
      await s.advance(125)
      s.w.active = GAME()
      await s.advance(120)
      expect(s.w.notifications).toHaveLength(1)
      await s.advance(60) // 첫 알림 후 5분이 지난 뒤
      expect(s.w.notifications).toHaveLength(2)
    })

    it('시나리오 6: 12분 연속 딴짓은 30초·5분30초·10분30초에 알리고 이유 질문은 처음 한 번뿐이다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(12 * 60)
      expect(s.w.notifications).toHaveLength(3)
      // 재안내에는 목표와 이번 흐름의 딴짓 후보 시간이 담긴다
      expect(s.w.notifications[1]).toContain('목표')
    })

    it('공부가 끼면 딴짓 흐름이 나뉜다: 게임 40초 → 공부 10초 → 게임 40초는 두 흐름', async () => {
      const split = setup()
      await ready(split)
      split.w.active = GAME()
      await split.advance(40)
      split.w.active = VS()
      await split.advance(10)
      split.w.active = GAME()
      await split.advance(40)
      split.w.active = VS()
      await split.advance(2)
      await split.engine.flush()
      expect(keysOf(split)).toHaveLength(2)
    })

    it('시나리오 11: 공부를 끝내면 흐름도 끝나고 알림이 멈춘다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(40)
      s.w.session = { ...SESSION, status: 'COMPLETED' }
      await s.engine.syncSession()
      await s.advance(120)
      await s.engine.flush()
      expect(lastState(s, lastKey(s)).status).toBe('COMPLETED')
      expect(s.w.notifications).toHaveLength(1)
    })

    it('휴식을 시작하면 흐름이 끝나고, 휴식 뒤 딴짓은 새 흐름이지만 세션 쿨타임은 유지된다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(40)
      s.w.session = { ...SESSION, status: 'PAUSED' }
      await s.engine.syncSession()
      await s.advance(5)
      expect(lastState(s, lastKey(s)).status).toBe('COMPLETED')
      s.w.session = { ...SESSION, status: 'RUNNING' }
      await s.engine.syncSession()
      await s.advance(60)
      await s.engine.flush()
      expect(keysOf(s)).toHaveLength(2)
      expect(s.w.notifications).toHaveLength(1) // 쿨타임(마지막 알림 후 5분) 유지
    })

    it('알림을 꺼도 기록과 흐름 관리는 계속한다', async () => {
      const s = setup({
        notification: {
          enabled: false,
          firstAlertSeconds: 30,
          repeatAlertSeconds: 300,
          programCheckConsent: true,
        },
      })
      await ready(s)
      s.w.active = GAME()
      await s.advance(120)
      s.w.active = VS()
      await s.advance(2)
      await s.engine.flush()
      expect(s.w.notifications).toHaveLength(0)
      expect(keysOf(s)).toHaveLength(1)
    })

    it('시스템 잠금·절전 시간은 딴짓 시간에도 복귀 시간에도 넣지 않는다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = GAME()
      await s.advance(20)
      s.engine.setSystemInactive(true)
      await s.advance(300)
      s.engine.setSystemInactive(false)
      await s.advance(5)
      await s.engine.flush()
      expect(s.w.notifications).toHaveLength(0) // 연속 딴짓 25초뿐(잠금 시간은 제외)
      const total = s.w.posted
        .filter((a) => a.appName === 'Steam')
        .reduce((t, a) => t + (Date.parse(a.endedAt) - Date.parse(a.startedAt)) / 1000, 0)
      expect(total).toBeLessThan(40)
    })

    it('시나리오 12: 네트워크가 끊겨도 흐름 상태를 유지하고 복구되면 한 번만 보낸다', async () => {
      const s = setup()
      await ready(s)
      s.w.putFail = new NetworkError()
      s.w.failWith = new NetworkError()
      s.w.active = GAME()
      await s.advance(40)
      expect(s.w.notifications).toHaveLength(1)
      s.w.active = VS()
      await s.advance(10)
      s.w.active = GAME()
      await s.advance(10)
      s.w.putFail = null
      s.w.failWith = null
      await s.engine.flush()
      const keys = keysOf(s)
      expect(keys).toHaveLength(1)
      expect(s.w.posted.map((a) => a.eventId)).toEqual([
        ...new Set(s.w.posted.map((a) => a.eventId)),
      ])
      expect(lastState(s, keys[0] as string).firstAlertedAt).toBeTruthy()
    })

    it('Helper를 다시 켜면 서버의 흐름·마지막 알림 시각을 복구해 쿨타임을 유지한다', async () => {
      const s = setup()
      const alerted = new Date(s.w.now - 60_000).toISOString()
      s.w.remoteEpisodes = [
        {
          id: 1,
          key: 'k1',
          status: 'RECOVERY_PENDING',
          firstAlertedAt: alerted,
          lastAlertedAt: alerted,
          startedAt: alerted,
          lastDistractionEndedAt: alerted,
          totalDistractionCandidateSeconds: 90,
        },
      ]
      await ready(s)
      s.w.active = GAME()
      await s.advance(120)
      expect(s.w.notifications).toHaveLength(0) // 직전 알림 후 5분 안 → 쿨타임 유지
      await s.advance(200)
      expect(s.w.notifications.length).toBeGreaterThan(0)
    })
  })

  describe('알림 이력', () => {
    it('알림이 나갈 때마다 알림 이력을 남긴다', async () => {
      const s = setup()
      await ready(s)
      s.w.active = app('steam.exe', 'Steam')
      await s.advance(31)
      await Promise.resolve()
      expect(s.w.notices).toHaveLength(1)
      expect(s.w.notices[0]).toMatchObject({ sessionId: 7, notificationType: 'FIRST' })
      await s.advance(300)
      expect(
        s.w.notices.filter((n) => n.notificationType === 'REPEAT').length,
      ).toBeGreaterThanOrEqual(1)
    })
  })
})
