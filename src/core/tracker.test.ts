import { describe, expect, it } from 'vitest'
import { SegmentTracker } from './tracker'

const opts = { maxSegmentMs: 15_000, minSegmentMs: 1000, maxGapMs: 10_000 }
const A = { appId: 'app.a', appName: 'A' }
const B = { appId: 'app.b', appName: 'B' }

describe('SegmentTracker', () => {
  it('앱이 바뀌면 이전 구간을 끝내고 새 구간을 시작한다', () => {
    const t = new SegmentTracker(opts)
    expect(t.observe(A, 0)).toEqual([])
    expect(t.observe(A, 3000)).toEqual([])
    expect(t.observe(B, 5000)).toEqual([{ ...A, startMs: 0, endMs: 5000 }])
    expect(t.flush(9000)).toEqual([{ ...B, startMs: 5000, endMs: 9000 }])
  })

  it('같은 앱을 오래 쓰면 15초마다 끊고 이어서 시작한다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    for (let s = 1; s < 15; s++) expect(t.observe(A, s * 1000)).toEqual([])
    expect(t.observe(A, 15_000)).toEqual([{ ...A, startMs: 0, endMs: 15_000 }])
    expect(t.flush(20_000)).toEqual([{ ...A, startMs: 15_000, endMs: 20_000 }])
  })

  it('1초 미만으로 스친 앱은 버린다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    expect(t.observe(B, 500)).toEqual([])
    expect(t.flush(900)).toEqual([])
  })

  it('null이 들어오면 구간을 끝내고, 돌아오면 새로 시작한다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    expect(t.observe(null, 4000)).toEqual([{ ...A, startMs: 0, endMs: 4000 }])
    expect(t.currentApp).toBeNull()
    t.observe(A, 6000)
    expect(t.flush(9000)).toEqual([{ ...A, startMs: 6000, endMs: 9000 }])
  })

  it('관찰이 오래 끊기면(절전) 마지막으로 본 시각에서 끝낸다', () => {
    const t = new SegmentTracker(opts)
    t.observe(A, 0)
    t.observe(A, 2000)
    expect(t.observe(A, 3_600_000)).toEqual([{ ...A, startMs: 0, endMs: 2000 }])
    expect(t.flush(3_605_000)).toEqual([{ ...A, startMs: 3_600_000, endMs: 3_605_000 }])
  })
})
