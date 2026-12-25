import { describe, expect, it } from 'vitest'
import { ChromeGapFiller } from './chromeGap'
import type { Segment } from './tracker'

const seg = (appId: string, startS: number, endS: number): Segment => ({
  appId,
  appName: appId.replace('site:', '').replace('com.apple.', '').replace('com.google.', ''),
  startMs: startS * 1000,
  endMs: endS * 1000,
})
const CH = 'com.google.Chrome'
const names = (l: Segment[]) => l.map((s) => `${s.appName}@${s.startMs / 1000}-${s.endMs / 1000}`)

describe('ChromeGapFiller', () => {
  it('YouTube 사이에 낀 짧은 Chrome은 YouTube로 덮어쓴다', () => {
    const f = new ChromeGapFiller()
    const out = [
      ...f.push([seg('site:YouTube', 0, 20)]),
      ...f.push([seg(CH, 20, 24)]), // 새 탭을 만드는 동안
      ...f.push([seg('site:YouTube', 24, 40)]),
      ...f.flush(),
    ]
    expect(names(out)).toEqual(['YouTube@0-20', 'YouTube@20-24', 'YouTube@24-40'])
  })

  it('새 탭에서 YouTube로 가면 앞의 짧은 Chrome도 YouTube(뒤 구간)로 바꾼다', () => {
    const f = new ChromeGapFiller()
    const out = [...f.push([seg('com.apple.Terminal', 0, 10)]), ...f.push([seg(CH, 10, 14)]), ...f.push([seg('site:YouTube', 14, 30)]), ...f.flush()]
    expect(names(out)).toEqual(['Terminal@0-10', 'YouTube@10-14', 'YouTube@14-30'])
  })

  it('이웃한 사이트가 없으면 Chrome 그대로 둔다(10초 넘게 새 탭에 머문 것도 그대로)', () => {
    const f = new ChromeGapFiller()
    const out = [...f.push([seg('com.apple.Terminal', 0, 10)]), ...f.push([seg(CH, 10, 14)]), ...f.push([seg('com.apple.Terminal', 14, 30)]), ...f.push([seg(CH, 30, 45)]), ...f.flush()]
    expect(names(out)).toEqual(['Terminal@0-10', 'Chrome@10-14', 'Terminal@14-30', 'Chrome@30-45'])
  })

  it('세션이 끝나 flush할 때 앞 사이트에 이어진 Chrome은 앞 사이트로, 아니면 Chrome으로 내보낸다', () => {
    const a = new ChromeGapFiller()
    expect(names([...a.push([seg('site:YouTube', 0, 20)]), ...a.push([seg(CH, 20, 23)]), ...a.flush()])).toEqual(['YouTube@0-20', 'YouTube@20-23'])
    const b = new ChromeGapFiller()
    expect(names([...b.push([seg(CH, 20, 23)]), ...b.flush()])).toEqual(['Chrome@20-23'])
  })

  it('구간 사이가 2초 넘게 벌어지면(자리 비움 등) 이어진 활동으로 보지 않는다', () => {
    const f = new ChromeGapFiller()
    const out = [...f.push([seg('site:YouTube', 0, 20)]), ...f.push([seg(CH, 60, 64)]), ...f.push([seg('site:YouTube', 64, 80)]), ...f.flush()]
    expect(names(out)).toEqual(['YouTube@0-20', 'YouTube@60-64', 'YouTube@64-80']) // 뒤 사이트와는 이어져 있어 덮어쓴다
    const g = new ChromeGapFiller()
    expect(names([...g.push([seg('site:YouTube', 0, 20)]), ...g.push([seg(CH, 60, 64)]), ...g.flush()])).toEqual(['YouTube@0-20', 'Chrome@60-64'])
  })

  it('덮어쓰면 이웃 사이트의 판단 표시(label·quiet)도 따라간다', () => {
    const f = new ChromeGapFiller()
    const site = { ...seg('site:YouTube', 24, 40), label: 'DISTRACTION' as const, quiet: true }
    const out = [...f.push([seg(CH, 20, 24)]), ...f.push([site]), ...f.flush()]
    expect(out[0]).toMatchObject({ appId: 'site:YouTube', label: 'DISTRACTION', quiet: true, startMs: 20_000, endMs: 24_000 })
  })
})
