import { describe, expect, it } from 'vitest'
import { canonicalAppName, ruleKey } from './appNames'
import { parseFrontAsn, parseLsappinfo, parseWindowsLine } from './detect'
import { ActivityQueue } from './queue'
import { SegmentTracker } from './tracker'
import type { QueuedActivity } from './types'

const opts = { maxSegmentMs: 15_000, minSegmentMs: 1000, maxGapMs: 10_000 }
const A = { appId: 'a', appName: 'A' }
const B = { appId: 'b', appName: 'B' }

describe('SegmentTracker', () => {
  it('프로그램이 바뀌면 이전 구간을 끝내고 새로 시작한다', () => {
    const t = new SegmentTracker(opts)
    expect(t.observe(A, 0)).toEqual([])
    expect(t.observe(A, 3000)).toEqual([])
    expect(t.observe(B, 5000)).toEqual([{ ...A, startMs: 0, endMs: 5000 }])
    expect(t.flush(9000)).toEqual([{ ...B, startMs: 5000, endMs: 9000 }])
  })

  it('오래 쓰면 maxSegment마다 끊고 이어서 새 구간을 시작한다(구간은 서로 겹치지 않는다)', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    for (let s = 1; s < 15; s++) expect(t.observe(A, s * 1000)).toEqual([])
    expect(t.observe(A, 15_000)).toEqual([{ ...A, startMs: 0, endMs: 15_000 }])
    expect(t.flush(20_000)).toEqual([{ ...A, startMs: 15_000, endMs: 20_000 }])
  })

  it('1초 미만으로 스친 창은 버린다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    expect(t.observe(B, 500)).toEqual([])
    expect(t.flush(900)).toEqual([])
  })

  it('활동이 없으면(null) 구간을 끝내고, 돌아오면 새로 시작한다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    expect(t.observe(null, 4000)).toEqual([{ ...A, startMs: 0, endMs: 4000 }])
    expect(t.currentApp).toBeNull()
    t.observe(A, 6000)
    expect(t.flush(9000)).toEqual([{ ...A, startMs: 6000, endMs: 9000 }])
  })

  it('절전처럼 관찰이 오래 끊기면 마지막으로 본 시각에서 끝낸다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    t.observe(A, 2000)
    // 1시간 뒤 깨어남: 그 사이를 A를 쓴 것으로 잡지 않는다
    expect(t.observe(A, 3_600_000)).toEqual([{ ...A, startMs: 0, endMs: 2000 }])
    expect(t.flush(3_605_000)).toEqual([{ ...A, startMs: 3_600_000, endMs: 3_605_000 }])
  })
})

describe('ruleKey', () => {
  it('이름은 대소문자·공백을 무시한다', () => {
    expect(ruleKey(' VS  Code ')).toBe('vscode')
    expect(ruleKey('vscode')).toBe(ruleKey('VS Code'))
  })
})

describe('canonicalAppName', () => {
  it('플랫폼 식별자를 규칙의 표시 이름으로 맞춘다(한국어 OS의 현지화 이름 포함)', () => {
    expect(canonicalAppName('com.apple.Terminal', '터미널')).toBe('Terminal')
    expect(canonicalAppName('com.microsoft.VSCode', 'Code')).toBe('VS Code')
    expect(canonicalAppName('code.exe', 'Visual Studio Code')).toBe('VS Code')
    expect(canonicalAppName('com.google.Chrome', 'Google Chrome')).toBe('Chrome')
  })
  it('모르는 프로그램은 OS가 준 이름을 쓰고 .exe는 뗀다', () => {
    expect(canonicalAppName('com.foo.bar', 'Foo')).toBe('Foo')
    expect(canonicalAppName('mygame.exe', 'mygame.exe')).toBe('mygame')
  })
})

describe('detector 출력 파서', () => {
  it('macOS lsappinfo', () => {
    const front = 'ASN:0x0-0x176e76d:\n'
    expect(parseFrontAsn(front)).toBe('ASN:0x0-0x176e76d:')
    const info = `"터미널" ASN:0x0-0x176e76d: (in front) \n    bundleID="com.apple.Terminal"\n    bundle path=[ NULL ] \n    pid = 51678 !cgsConnection !signalled type=[ NULL ]  flavor=[ NULL ]  Version=[ NULL ]  Arch=!!none \n`
    expect(parseLsappinfo(info, 't')).toEqual({
      appId: 'com.apple.Terminal',
      appName: '터미널',
      pid: 51678,
      observedAt: 't',
    })
    expect(parseFrontAsn('')).toBeNull()
    expect(parseLsappinfo('', 't')).toBeNull()
  })
  it('Windows 상주 PowerShell 한 줄', () => {
    expect(parseWindowsLine('4242\tCode.exe\tVisual Studio Code\r\n', 't')).toEqual({
      appId: 'code.exe',
      appName: 'Visual Studio Code',
      pid: 4242,
      observedAt: 't',
    })
    expect(parseWindowsLine('7\tfoo.exe\t', 't')?.appName).toBe('foo.exe')
    expect(parseWindowsLine('', 't')).toBeNull()
  })
})

describe('ActivityQueue', () => {
  const item = (id: string): QueuedActivity => ({
    eventId: id,
    sessionId: 1,
    appId: 'a',
    appName: 'A',
    startedAt: 's',
    endedAt: 'e',
    classification: 'UNKNOWN',
  })
  const memory = (initial: string | null = null) => {
    const s = {
      text: initial,
      read: () => s.text,
      write: (t: string) => void (s.text = t),
    }
    return s
  }
  it('디스크에 저장되어 다시 열어도 남는다', () => {
    const store = memory()
    const q = new ActivityQueue(store)
    q.add(item('1'))
    q.add(item('2'))
    expect(new ActivityQueue(store).peek(10).map((x) => x.eventId)).toEqual(['1', '2'])
    q.remove('1')
    expect(new ActivityQueue(store).size).toBe(1)
  })
  it('깨진 파일은 버리고 새로 시작한다', () => {
    expect(new ActivityQueue(memory('{not json')).size).toBe(0)
    expect(new ActivityQueue(memory('[{"x":1}]')).size).toBe(0)
  })
})
