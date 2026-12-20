import { describe, expect, it } from 'vitest'
import { parseFrontAsn, parseLsappinfo, parseWindowsLine } from './detect'

describe('macOS lsappinfo 파서', () => {
  it('front 출력에서 ASN만 뽑는다', () => {
    expect(parseFrontAsn('ASN:0x0-0x1234:\n')).toBe('ASN:0x0-0x1234:')
    expect(parseFrontAsn('')).toBeNull()
  })

  it('info 출력에서 이름·번들 ID·pid를 뽑는다', () => {
    const info = `"메모" ASN:0x0-0x1234: (in front) \n    bundleID="com.apple.Notes"\n    pid = 4321 !cgsConnection \n`
    expect(parseLsappinfo(info, 't')).toEqual({
      appId: 'com.apple.Notes',
      appName: '메모',
      pid: 4321,
      observedAt: 't'
    })
    expect(parseLsappinfo('', 't')).toBeNull()
  })
})

describe('Windows PowerShell 한 줄 파서', () => {
  it('pid, 실행 파일, 설명을 뽑고 appId는 소문자로 맞춘다', () => {
    expect(parseWindowsLine('100\tChrome.exe\tGoogle Chrome\r\n', 't')).toEqual({
      appId: 'chrome.exe',
      appName: 'Google Chrome',
      pid: 100,
      observedAt: 't'
    })
  })

  it('설명이 없으면 실행 파일 이름을 쓰고, 빈 줄은 null이다', () => {
    expect(parseWindowsLine('7\tfoo.exe\t', 't')?.appName).toBe('foo.exe')
    expect(parseWindowsLine('', 't')).toBeNull()
  })
})
