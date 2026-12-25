import type { Segment } from './tracker'

/** 이보다 짧은 "그냥 Chrome" 구간은 이웃한 사이트 구간으로 덮어쓴다(ms). 새 탭을 열고 주소를 치는 동안 등. */
const SHORT_MS = 10_000
/** 이웃으로 보는 최대 간격(ms). 구간 사이가 이보다 벌어지면 이어진 활동으로 보지 않는다. */
const ADJACENT_MS = 2_000

const isBareChrome = (s: Segment): boolean => /^com\.google\.chrome(\.canary)?$/i.test(s.appId)
const isSite = (s: Segment): boolean => s.appId.startsWith('site:')

/** 짧은 Chrome 구간을 이웃 사이트의 이름·판단으로 바꿔 새 구간을 만든다(시간은 그대로). */
function adopt(chrome: Segment, site: Segment): Segment {
  return {
    appId: site.appId,
    appName: site.appName,
    ...(site.quiet ? { quiet: true } : {}),
    ...(site.label ? { label: site.label } : {}),
    startMs: chrome.startMs,
    endMs: chrome.endMs,
  }
}

/**
 * 끝난 구간을 기록하기 전에 거치는 필터. 사이트 사이에 낀 짧은 "Chrome" 구간(새 탭을 만드는 순간, 주소 입력 중 등)을
 * 뒤에 이어지는 사이트(없으면 바로 앞 사이트)로 덮어써서 `YouTube → Chrome → YouTube`로 끊기지 않게 한다.
 * 짧은 Chrome 구간 하나를 다음 구간이 나올 때까지 붙들고 있으므로, 세션이 끝나거나 멈출 때는 flush()로 내보내야 한다.
 */
export class ChromeGapFiller {
  private held: Segment | null = null
  private lastSite: Segment | null = null

  push(segments: Segment[]): Segment[] {
    const out: Segment[] = []
    for (const s of segments) {
      if (this.held) {
        const h = this.held
        this.held = null
        out.push(this.resolve(h, s))
      }
      if (isBareChrome(s) && s.endMs - s.startMs <= SHORT_MS) {
        this.held = s
      } else {
        out.push(s)
        this.lastSite = isSite(s) ? s : null
      }
    }
    return out
  }

  /** 붙들고 있던 구간을 내보낸다(뒤에 이을 구간이 없으니 앞 사이트에만 붙일 수 있다). */
  flush(): Segment[] {
    const h = this.held
    this.held = null
    if (!h) return []
    const out = this.resolve(h, null)
    this.lastSite = null
    return [out]
  }

  private resolve(h: Segment, next: Segment | null): Segment {
    if (next && isSite(next) && next.startMs - h.endMs <= ADJACENT_MS) return adopt(h, next)
    const prev = this.lastSite
    if (prev && h.startMs - prev.endMs <= ADJACENT_MS) {
      const merged = adopt(h, prev)
      this.lastSite = { ...prev, endMs: merged.endMs }
      return merged
    }
    this.lastSite = null
    return h
  }
}
