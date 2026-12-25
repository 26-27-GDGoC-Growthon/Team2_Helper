import { describe, expect, it } from 'vitest'
import {
  activateCommand,
  isSafeUrl,
  MAC_REUSE_SCRIPT,
  reuseCommand,
  wasReused,
} from './browser'

describe('isSafeUrl', () => {
  it('명령에 끼어들 수 있는 문자가 든 주소는 거부한다', () => {
    for (const bad of [
      'http://x.com/a&calc',
      'http://x.com/a|calc',
      'http://x.com/a^b',
      'http://x.com/%PATH%',
      'http://x.com/a b',
      'http://x.com/"quoted"',
      'javascript:alert(1)',
      'file:///etc/passwd',
      '',
    ]) {
      expect(isSafeUrl(bad)).toBe(false)
    }
    expect(isSafeUrl('https://gonggwasa.example.com:8443/study/session/3?x=1#top')).toBe(true)
  })
})

describe('이미 열린 탭 재사용', () => {
  const base = 'http://localhost:5173'
  const url = `${base}/study/session/7`
  it('macOS: 주소는 스크립트에 끼워 넣지 않고 인자로 넘긴다', () => {
    const c = reuseCommand('darwin', base, url)!
    expect(c.file).toBe('osascript')
    expect(c.args).toEqual(['-e', MAC_REUSE_SCRIPT, base, url])
    expect(MAC_REUSE_SCRIPT).not.toContain('localhost')
    expect(MAC_REUSE_SCRIPT).toContain('item 1 of argv')
  })
  it('Windows: 인코딩된 PowerShell 스크립트를 쓰고 주소를 넣지 않는다', () => {
    const c = reuseCommand('win32', base, url)!
    expect(c.file).toBe('powershell.exe')
    expect(c.args).toContain('-EncodedCommand')
    const script = Buffer.from(c.args.at(-1)!, 'base64').toString('utf16le')
    expect(script).toContain('공과사')
    expect(script).not.toContain('localhost')
  })
  it('안전하지 않은 주소·지원하지 않는 OS는 null', () => {
    expect(reuseCommand('darwin', base, 'http://x.com/a&b')).toBeNull()
    expect(reuseCommand('win32', 'javascript:alert(1)', url)).toBeNull()
    expect(reuseCommand('linux', base, url)).toBeNull()
  })
  it('탭을 못 찾으면 새 탭 없이 Chrome만 앞으로 가져오는 명령을 쓴다', () => {
    expect(activateCommand('darwin')).toEqual({ file: 'open', args: ['-a', 'Google Chrome'] })
    const w = activateCommand('win32')!
    expect(w.file).toBe('powershell.exe')
    expect(Buffer.from(w.args.at(-1)!, 'base64').toString('utf16le')).not.toMatch(/https?:/)
    expect(activateCommand('linux')).toBeNull()
  })
  it('대상 주소가 비어 있으면(알림 테스트) 탭을 옮기지 않고 앞으로만 가져온다', () => {
    const c = reuseCommand('darwin', base, '')!
    expect(c.args.at(-1)).toBe('')
    expect(c.args.at(-2)).toBe(base)
    expect(c.args[1]).toContain('targetUrl is not ""')
  })
  it('재사용 결과는 reused만 성공이고, 재사용 실패 시 새 탭은 첫 알림에서만 연다', () => {
    expect(wasReused('reused\n')).toBe(true)
    expect(wasReused('none\n')).toBe(false)
    expect(wasReused('')).toBe(false)
  })
})
