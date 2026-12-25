import { isOwnAddress, siteFromAddress } from '../core/site'
import type { SiteReadStatus } from '../core/types'

export interface ChromeSiteValue {
  site?: string
  own?: boolean
}

export interface ChromeSiteReaderOptions {
  /** Chrome에게 맨 앞 창의 현재 탭 주소를 묻는다(주소 전체를 돌려주고, 이 클래스 밖으로는 도메인만 나간다). 실패하면 던진다. */
  fetchUrl: (bundleId: string) => Promise<string>
  enabled: () => boolean
  ignoreHosts: () => string[]
  now?: () => number
}

/** 같은 값을 이 시간(ms) 안에는 다시 묻지 않는다(1초에 한 번 보는 관찰이 Chrome을 괴롭히지 않게). */
const CACHE_MS = 800
/** 권한이 거부된 경우 다시 시도하는 간격(허용 창이 계속 뜨지 않게 천천히). */
const DENIED_RETRY_MS = 30_000
/** 그 밖의 일시적인 실패(탭을 막 만드는 중, Chrome이 바쁨 등) 뒤 다시 시도하는 간격. */
const TRANSIENT_RETRY_MS = 1_500
/** 일시적으로 읽지 못할 때, 이 시간(ms) 안에 읽은 마지막 사이트는 그대로 쓴다(잠깐의 실패가 "Chrome"으로 기록되지 않게). */
const STALE_MS = 5_000

/**
 * macOS Chrome의 현재 사이트(도메인)를 읽는다. 일시적인 실패에 오래 멈추지 않는 것이 핵심이다:
 * 새 탭을 만들거나 페이지를 불러오는 순간 AppleScript가 잠깐 실패해도 곧 다시 읽고, 그사이는 직전에 읽은 사이트를 쓴다.
 * (예전에는 한 번 실패하면 30초 동안 읽지 않아서, 그동안 YouTube로 이동해도 계속 "Chrome"으로 기록됐다.)
 */
export class ChromeSiteReader {
  private cache: { at: number; value: ChromeSiteValue } | null = null
  private lastGood: { at: number; value: ChromeSiteValue } | null = null
  private blockedUntil = 0
  private status: SiteReadStatus | null = null

  constructor(private readonly o: ChromeSiteReaderOptions) {}

  /** 마지막으로 알게 된 읽기 상태(아직 시도하지 못했으면 null). */
  siteReadStatus(): SiteReadStatus | null {
    return this.status
  }

  private now(): number {
    return (this.o.now ?? Date.now)()
  }

  private stale(now: number): ChromeSiteValue | undefined {
    return this.lastGood && now - this.lastGood.at <= STALE_MS ? this.lastGood.value : undefined
  }

  async read(bundleId: string): Promise<ChromeSiteValue | undefined> {
    if (!this.o.enabled() || !/^com\.google\.chrome(\.canary)?$/i.test(bundleId)) return undefined
    const now = this.now()
    if (this.cache && now - this.cache.at < CACHE_MS) return this.cache.value
    if (now < this.blockedUntil) return this.stale(now)
    try {
      const stdout = await this.o.fetchUrl(bundleId)
      const ignore = this.o.ignoreHosts()
      const own = isOwnAddress(stdout, ignore)
      const name = own ? undefined : (siteFromAddress(stdout, ignore) ?? undefined)
      const value: ChromeSiteValue = { ...(name ? { site: name } : {}), ...(own ? { own: true } : {}) }
      this.cache = { at: now, value }
      this.lastGood = { at: now, value }
      this.status = 'OK'
      return value
    } catch (e) {
      const err = e as { stderr?: string; message?: string }
      // macOS가 "Chrome을 제어해도 되나요?"를 거부한 경우(-1743)만 권한 문제로 보고 천천히 다시 시도한다.
      if (/-1743|not authorized to send apple events/i.test(`${err.stderr ?? ''} ${err.message ?? ''}`)) {
        this.status = 'DENIED'
        this.blockedUntil = now + DENIED_RETRY_MS
        return undefined
      }
      // 시간 초과·탭이 아직 준비되지 않음·Chrome이 막 종료됨 등은 일시적이라 금방 다시 읽고, 그동안은 직전 사이트를 쓴다.
      this.blockedUntil = now + TRANSIENT_RETRY_MS
      return this.stale(now)
    }
  }
}
