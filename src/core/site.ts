/**
 * Chrome 주소창에서 읽은 값을 "사이트 이름(도메인)"만 남기고 줄인다.
 * 경로·검색어·쿼리·포트·계정 정보는 여기서 버려 저장·전송하지 않는다. 주소가 아니거나(검색어, chrome://, file: 등)
 * 우리 서비스·개발 서버 주소면 null(그냥 Chrome으로 본다).
 */
const KNOWN: Record<string, string> = {
  // 추천 분류 규칙(서버)에 이미 있는 이름과 맞춰, 같은 규칙이 그대로 적용되게 한다.
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'netflix.com': 'Netflix',
  'discord.com': 'Discord',
}

/** 주소창 값에서 호스트 이름만 뽑는다(경로·검색어·포트·계정 제거, www. 제거, 소문자). 주소가 아니면 null. */
function hostOf(raw: string | undefined | null): string | null {
  if (!raw) return null
  let s = raw.trim().toLowerCase()
  if (!s || /\s/.test(s)) return null // 검색어처럼 공백이 있으면 주소가 아니다
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(s)
  if (scheme) {
    if (scheme[1] !== 'http' && scheme[1] !== 'https') return null
    s = s.slice(scheme[0].length)
  } else if (/^[a-z][a-z0-9+.-]*:/.test(s) && !/^[^/?#]*:\d+(?:[/?#]|$)/.test(s)) {
    return null // about:, file:, data: 등
  }
  s = s.split(/[/?#]/, 1)[0]
  const at = s.lastIndexOf('@')
  if (at >= 0) s = s.slice(at + 1)
  s = s.replace(/:\d+$/, '').replace(/^www\./, '')
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(s) || s.length > 100) return null
  return s
}

const isIgnored = (host: string, ignoreHosts: string[]) =>
  ignoreHosts.some((h) => h && (host === h || host.endsWith(`.${h}`)))

/** 공과사 화면(설정된 웹·서버 주소, localhost 개발 주소 포함)을 보고 있는 주소인가. 이 시간은 기록하지 않는다. */
export function isOwnAddress(raw: string | undefined | null, ignoreHosts: string[] = []): boolean {
  const host = hostOf(raw)
  return !!host && isIgnored(host, ignoreHosts)
}

export function siteFromAddress(
  raw: string | undefined | null,
  ignoreHosts: string[] = [],
): string | null {
  const s = hostOf(raw)
  if (!s || !s.includes('.')) return null // localhost 같은 점 없는 이름은 사이트로 보지 않는다
  if (/^\d+(\.\d+){3}$/.test(s)) return null // IP 주소(내부 서버 등)는 사이트로 보지 않는다
  if (isIgnored(s, ignoreHosts)) return null
  return KNOWN[s] ?? s
}

/** 설정된 서버·웹 주소의 호스트 이름(사이트로 세지 않을 주소). */
export function hostsOf(...urls: string[]): string[] {
  const out: string[] = []
  for (const u of urls) {
    try {
      out.push(new URL(u).hostname.toLowerCase().replace(/^www\./, ''))
    } catch {
      /* 잘못된 주소는 무시 */
    }
  }
  return out
}

const MAX_TITLE = 150

/**
 * 브라우저 창 제목에서 판단에 필요한 페이지 제목만 남긴다(알림 개수·브라우저 이름·사이트 이름 제거, 제어 문자 제거, 길이 제한).
 * site는 그 페이지가 속한 사이트 이름(제목 끝에 붙는 " - 사이트" 꼬리를 떼는 데 쓴다).
 */
export function cleanTitle(raw: string | undefined | null, site?: string): string | null {
  if (!raw) return null
  let s = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ')
  s = s.replace(/^\(\d+\)\s*/, '') // "(3) 제목": 읽지 않은 알림 수
  s = s.replace(/\s+[-–—|]\s+(Google Chrome|Chrome)\s*$/i, '')
  if (site) {
    const esc = site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    s = s.replace(new RegExp(`\\s+[-–—|]\\s+${esc}\\s*$`, 'i'), '')
  }
  s = s.replace(/\s+/g, ' ').trim()
  if (!s || (site && s.toLowerCase() === site.toLowerCase())) return null // 제목 없이 사이트 이름뿐(첫 화면 등)
  return s.length > MAX_TITLE ? s.slice(0, MAX_TITLE) : s
}
