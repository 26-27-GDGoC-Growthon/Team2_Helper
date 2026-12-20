// 매초 관찰한 "지금 맨 앞 프로그램"을 같은 프로그램을 쓴 구간(세그먼트)으로 묶는다. 시간만 입력받아 OS와 무관하다.

export interface TrackedApp {
  appId: string
  appName: string
}

export interface Segment extends TrackedApp {
  startMs: number
  endMs: number
}

export interface TrackerOptions {
  /** 한 프로그램을 오래 써도 이 길이마다 끊어서 내보낸다 */
  maxSegmentMs: number
  /** 이보다 짧은 구간은 버린다 */
  minSegmentMs: number
  /** 관찰 간격이 이보다 벌어지면(절전 등) 마지막으로 본 시각에 구간을 끝낸다 */
  maxGapMs: number
}

export class SegmentTracker {
  private current: (TrackedApp & { startMs: number }) | null = null
  private lastSeenMs = 0

  constructor(private readonly opts: TrackerOptions) {}

  /** app이 null이면 활동 없음. 이번 관찰로 끝난 구간들을 돌려준다. */
  observe(app: TrackedApp | null, nowMs: number): Segment[] {
    const out: Segment[] = []

    // 현재 구간을 endMs에서 닫는다. 너무 짧으면 버린다
    const close = (endMs: number): void => {
      const c = this.current
      if (c && endMs - c.startMs >= this.opts.minSegmentMs) {
        out.push({ appId: c.appId, appName: c.appName, startMs: c.startMs, endMs })
      }
    }

    // 1) 관찰이 오래 끊겼으면 마지막으로 본 시각에서 끝낸다
    if (this.current && nowMs - this.lastSeenMs > this.opts.maxGapMs) {
      close(this.lastSeenMs)
      this.current = null
    }

    // 2) 프로그램이 바뀌었거나 활동이 없어졌으면 지금 시각에서 끝낸다
    if (this.current && app?.appId !== this.current.appId) {
      close(nowMs)
      this.current = null
    }

    // 3) 같은 프로그램을 너무 오래 썼으면 끊고 이어서 새 구간을 시작한다
    if (this.current && nowMs - this.current.startMs >= this.opts.maxSegmentMs) {
      close(nowMs)
      this.current = { appId: this.current.appId, appName: this.current.appName, startMs: nowMs }
    }

    // 4) 진행 중인 구간이 없고 활동이 있으면 새로 시작한다
    if (!this.current && app) {
      this.current = { appId: app.appId, appName: app.appName, startMs: nowMs }
    }

    this.lastSeenMs = nowMs
    return out
  }

  /** 진행 중인 구간을 끝낸다(세션 종료, Helper 종료). */
  flush(nowMs: number): Segment[] {
    return this.observe(null, nowMs)
  }

  get currentApp(): TrackedApp | null {
    return this.current ? { appId: this.current.appId, appName: this.current.appName } : null
  }
}
