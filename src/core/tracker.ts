export interface TrackedApp {
  appId: string
  appName: string
  /** 입력 없이 창만 보고 있는 중(가만히). 같은 프로그램이라도 이 값이 바뀌면 구간을 나눈다 */
  quiet?: boolean
  /** 페이지 제목 AI 판단 결과(애매한 사이트에서만). 같은 프로그램이라도 이 값이 바뀌면 구간을 나눈다 */
  label?: 'STUDY' | 'DISTRACTION'
}

export interface Segment extends TrackedApp {
  startMs: number
  endMs: number
}

export interface TrackerOptions {
  /** 한 프로그램을 오래 써도 이 길이마다 끊어서 내보낸다(서버·웹이 진행 중인 활동을 거의 실시간으로 보도록) */
  maxSegmentMs: number
  /** 이보다 짧은 구간은 버린다(잠깐 스친 창) */
  minSegmentMs: number
  /** 관찰 사이가 이보다 벌어지면(절전·멈춤) 마지막으로 본 시각에서 구간을 끝낸다 */
  maxGapMs: number
}

/**
 * 주기적으로 관찰한 "지금 활성 프로그램"을 활동 구간으로 묶는다. 시간만 입력으로 받는 순수 상태 기계라 OS와 무관하다.
 */
export class SegmentTracker {
  private current: (TrackedApp & { startMs: number }) | null = null
  private lastSeenMs = 0

  constructor(private readonly opts: TrackerOptions) {}

  /** app이 null이면 활동 없음(자리 비움·잠금·지켜보지 않는 중). 끝난 구간들을 돌려준다. */
  /**
   * switchAtMs: 프로그램이 바뀐 시각(기본은 지금). 잠깐 스침을 걸러 내느라 확정이 늦어진 경우, 실제로 바뀐 시각으로 앞 구간을 끝내고 새 구간을 시작해 시간이 밀리지 않게 한다.
   */
  observe(app: TrackedApp | null, nowMs: number, switchAtMs: number = nowMs): Segment[] {
    const out: Segment[] = []
    let switchEnd: number | null = null // 프로그램이 바뀐 시각(앞 구간을 끝낸 시각)
    const emit = (endMs: number) => {
      const c = this.current
      if (c && endMs - c.startMs >= this.opts.minSegmentMs) {
        out.push({
          appId: c.appId,
          appName: c.appName,
          ...(c.quiet ? { quiet: true } : {}),
          ...(c.label ? { label: c.label } : {}),
          startMs: c.startMs,
          endMs,
        })
      }
    }

    if (this.current && nowMs - this.lastSeenMs > this.opts.maxGapMs) {
      emit(this.lastSeenMs)
      this.current = null
    }
    if (
      this.current &&
      (!app ||
        app.appId !== this.current.appId ||
        !!app.quiet !== !!this.current.quiet ||
        app.label !== this.current.label)
    ) {
      switchEnd = app ? Math.max(this.current.startMs, switchAtMs) : null
      emit(switchEnd ?? nowMs)
      this.current = null
    }
    if (this.current && nowMs - this.current.startMs >= this.opts.maxSegmentMs) {
      emit(nowMs)
      this.current = {
        appId: this.current.appId,
        appName: this.current.appName,
        ...(this.current.quiet ? { quiet: true } : {}),
        ...(this.current.label ? { label: this.current.label } : {}),
        startMs: nowMs,
      }
    }
    if (!this.current && app) {
      this.current = {
        appId: app.appId,
        appName: app.appName,
        ...(app.quiet ? { quiet: true } : {}),
        ...(app.label ? { label: app.label } : {}),
        // 방금 앞 구간을 바뀐 시각에서 끝냈다면 새 구간도 그 시각부터 이어 붙인다(빈틈·겹침 없이).
        startMs: switchEnd !== null && switchEnd <= nowMs ? switchEnd : nowMs,
      }
    }

    this.lastSeenMs = nowMs
    return out
  }

  /** 지금까지의 구간을 끝낸다(세션 종료·휴식·Helper 종료). */
  flush(nowMs: number): Segment[] {
    return this.observe(null, nowMs)
  }

  get currentApp(): TrackedApp | null {
    return this.current ? { appId: this.current.appId, appName: this.current.appName } : null
  }
}
