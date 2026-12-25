import { describe, expect, it } from 'vitest'
import { ChromeSiteReader } from './chromeSite'

const CHROME = 'com.google.Chrome'

function setup() {
  const w = { t: 1_000_000, urls: [] as (string | Error)[], calls: 0 }
  const reader = new ChromeSiteReader({
    fetchUrl: async () => {
      w.calls++
      const next = w.urls.shift()
      if (next instanceof Error) throw next
      return next ?? ''
    },
    enabled: () => true,
    ignoreHosts: () => ['gonggwasa.vercel.app'],
    now: () => w.t,
  })
  return { w, reader }
}

describe('ChromeSiteReader', () => {
  it('YouTube 주소를 사이트 이름으로 읽고, 새 탭·빈 페이지는 사이트 없음으로 본다', async () => {
    const { w, reader } = setup()
    w.urls.push('chrome://newtab/')
    expect(await reader.read(CHROME)).toEqual({})
    w.t += 1000
    w.urls.push('https://www.youtube.com/shorts/vYnFs4xJMFM')
    expect(await reader.read(CHROME)).toEqual({ site: 'YouTube' }) // 새 탭에서 YouTube로 이동하면 바로 인식
    expect(reader.siteReadStatus()).toBe('OK')
  })

  it('일시적인 실패는 30초 멈추지 않는다: 직전 사이트를 잠깐 쓰고 1.5초 뒤 다시 읽는다', async () => {
    const { w, reader } = setup()
    w.urls.push('https://www.youtube.com/watch?v=abc')
    expect(await reader.read(CHROME)).toEqual({ site: 'YouTube' })
    w.t += 1000
    w.urls.push(new Error('execution error: Can\'t get active tab of front window. (-1719)')) // 새 탭을 만드는 순간
    expect(await reader.read(CHROME)).toEqual({ site: 'YouTube' }) // 잠깐의 실패가 "Chrome"으로 기록되지 않는다
    const calls = w.calls
    w.t += 500
    expect(await reader.read(CHROME)).toEqual({ site: 'YouTube' })
    expect(w.calls).toBe(calls) // 1.5초 안에는 다시 묻지 않는다
    w.t += 1100 // 실패 뒤 1.5초가 지났다
    w.urls.push('https://github.com/')
    expect(await reader.read(CHROME)).toEqual({ site: 'github.com' }) // 다른 사이트로 옮겼으면 바로 따라간다
    expect(w.calls).toBe(calls + 1)
  })

  it('실패가 5초 넘게 이어지면 오래된 사이트를 쓰지 않는다(사이트 없음)', async () => {
    const { w, reader } = setup()
    w.urls.push('https://www.youtube.com/')
    await reader.read(CHROME)
    for (let i = 0; i < 4; i++) {
      w.t += 1800
      w.urls.push(new Error('timeout'))
      await reader.read(CHROME)
    }
    expect(await reader.read(CHROME)).toBeUndefined() // 마지막 성공이 5초보다 오래됐다
  })

  it('권한이 거부되면(-1743) DENIED로 알리고 30초 동안 다시 묻지 않는다', async () => {
    const { w, reader } = setup()
    w.urls.push(Object.assign(new Error('failed'), { stderr: 'execution error: Not authorized to send Apple events to Google Chrome. (-1743)' }))
    expect(await reader.read(CHROME)).toBeUndefined()
    expect(reader.siteReadStatus()).toBe('DENIED')
    const calls = w.calls
    w.t += 20_000
    await reader.read(CHROME)
    expect(w.calls).toBe(calls) // 허용 창이 계속 뜨지 않게
    w.t += 11_000
    w.urls.push('https://www.youtube.com/')
    expect(await reader.read(CHROME)).toEqual({ site: 'YouTube' }) // 허용하면 다시 읽고
    expect(reader.siteReadStatus()).toBe('OK') // 상태도 정상으로 돌아온다
  })

  it('공과사 화면은 own으로 표시하고, Chrome이 아니면 묻지 않는다', async () => {
    const { w, reader } = setup()
    w.urls.push('https://gonggwasa.vercel.app/study/session/3')
    expect(await reader.read(CHROME)).toEqual({ own: true })
    const calls = w.calls
    expect(await reader.read('com.apple.Terminal')).toBeUndefined()
    expect(w.calls).toBe(calls)
  })
})
