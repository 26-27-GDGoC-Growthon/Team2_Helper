import { cleanTitle, isOwnAddress, siteFromAddress } from './site'
import type { ActiveApplication } from './types'

/** macOS `lsappinfo front`: "ASN:0x0-0x176e76d:" */
export function parseFrontAsn(out: string): string | null {
  return /ASN:[0-9a-fx-]+:/i.exec(out)?.[0] ?? null
}

/**
 * macOS `lsappinfo info -only name -only bundleid -only pid <asn>`
 *   "터미널" ASN:0x0-0x176e76d: (in front)
 *       bundleID="com.apple.Terminal"
 *       pid = 51678 !cgsConnection ...
 */
export function parseLsappinfo(out: string, observedAt: string): ActiveApplication | null {
  const name = /^\s*"([^"]+)"\s+ASN:/m.exec(out)?.[1]
  const bundleId = /bundleID="([^"]+)"/.exec(out)?.[1]
  const pid = /\bpid\s*=\s*(\d+)/.exec(out)?.[1]
  if (!name && !bundleId) return null
  return {
    appId: bundleId ?? name!,
    appName: name ?? bundleId!,
    pid: pid ? Number(pid) : undefined,
    observedAt,
  }
}

/**
 * Windows 상주 PowerShell이 한 줄씩 내보내는 값: `pid<TAB>실행파일 이름<TAB>파일 설명`
 * (경로 전체는 사용자 이름이 들어 있을 수 있어 가져오지 않는다.) 포그라운드 창이 없으면 빈 줄.
 */
export function parseWindowsLine(
  line: string,
  observedAt: string,
  ignoreHosts: string[] = [],
): ActiveApplication | null {
  const [pid, exe, desc, address, rawTitle] = line.replace(/\r?\n$/, '').split('\t')
  if (!exe) return null
  const own = isOwnAddress(address, ignoreHosts)
  const site = own ? undefined : (siteFromAddress(address, ignoreHosts) ?? undefined)
  const title = site ? cleanTitle(rawTitle, site) : null // 창 제목은 스크립트가 동의한 경우에만 내보낸다
  return {
    ...(site ? { site } : {}),
    ...(title ? { title } : {}),
    ...(own ? { ownSite: true } : {}),
    appId: exe.toLowerCase(),
    appName: desc?.trim() || exe,
    pid: pid ? Number(pid) : undefined,
    observedAt,
  }
}
