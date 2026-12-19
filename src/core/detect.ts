// OS 명령의 출력 문자열을 ActiveApplication으로 바꾸는 순수 함수. 명령은 실행하지 않아 테스트하기 쉽다.
import type { ActiveApplication } from './types'

// `lsappinfo front` 출력에서 ASN 토큰(예: ASN:0x0-0x176e76d:)만 뽑는다
export function parseFrontAsn(out: string): string | null {
  return /ASN:[0-9a-fx-]+:/i.exec(out)?.[0] ?? null
}

// `lsappinfo info -only name -only bundleid -only pid <asn>` 출력 파싱
export function parseLsappinfo(out: string, observedAt: string): ActiveApplication | null {
  const name = /^\s*"([^"]+)"\s+ASN:/m.exec(out)?.[1]
  const bundleId = /bundleID="([^"]+)"/.exec(out)?.[1]
  const pid = /\bpid\s*=\s*(\d+)/.exec(out)?.[1]
  const appId = bundleId ?? name
  if (!appId) return null
  return { appId, appName: name ?? appId, pid: pid ? Number(pid) : undefined, observedAt }
}

// Windows 상주 PowerShell이 내보내는 한 줄: `pid<TAB>실행파일<TAB>파일 설명`. 창이 없으면 빈 줄
export function parseWindowsLine(line: string, observedAt: string): ActiveApplication | null {
  const [pid, exe, desc] = line.replace(/\r?\n$/, '').split('\t')
  if (!exe) return null
  return {
    appId: exe.toLowerCase(),
    appName: desc?.trim() || exe,
    pid: pid ? Number(pid) : undefined,
    observedAt
  }
}
