import { describe, expect, it } from 'vitest'
import { hostsOf, isOwnAddress, siteFromAddress } from './site'

describe('siteFromAddress', () => {
  it('도메인만 남긴다', () => {
    expect(siteFromAddress('https://www.github.com/user/repo?tab=x#a')).toBe('github.com')
    expect(siteFromAddress('stackoverflow.com/questions/1/foo')).toBe('stackoverflow.com')
    expect(siteFromAddress('https://user:pw@docs.python.org:8443/3/')).toBe('docs.python.org')
  })
  it('유명 사이트는 서버 추천 규칙의 이름으로 맞춘다', () => {
    expect(siteFromAddress('https://www.youtube.com/watch?v=abc')).toBe('YouTube')
    expect(siteFromAddress('youtu.be/abc')).toBe('YouTube')
  })
  it('주소가 아니면 null', () => {
    expect(siteFromAddress('how to learn spring')).toBeNull()
    expect(siteFromAddress('chrome://newtab')).toBeNull()
    expect(siteFromAddress('file:///Users/a/b.pdf')).toBeNull()
    expect(siteFromAddress('about:blank')).toBeNull()
    expect(siteFromAddress('localhost:5173/x')).toBeNull()
    expect(siteFromAddress('http://127.0.0.1:8080/')).toBeNull()
    expect(siteFromAddress('')).toBeNull()
    expect(siteFromAddress(undefined)).toBeNull()
  })
  it('우리 서비스 주소는 사이트로 세지 않는다', () => {
    const ignore = hostsOf('http://134.185.103.190:3000', 'https://gonggwasa.vercel.app')
    expect(siteFromAddress('https://gonggwasa.vercel.app/study/session/3', ignore)).toBeNull()
    expect(siteFromAddress('https://other.vercel.app/', ignore)).toBe('other.vercel.app')
  })
  it('공과사 화면(웹·서버·localhost 주소)을 보는 중인지 알아본다', () => {
    const ignore = hostsOf(
      'http://134.185.103.190:3000',
      'https://gonggwasa.vercel.app',
      'http://localhost:5173',
    )
    expect(isOwnAddress('https://gonggwasa.vercel.app/study/session/3', ignore)).toBe(true)
    expect(isOwnAddress('localhost:5173/dashboard', ignore)).toBe(true)
    expect(isOwnAddress('http://134.185.103.190:3000/install', ignore)).toBe(true)
    expect(isOwnAddress('https://github.com/a', ignore)).toBe(false)
    expect(isOwnAddress('검색 중인 문장', ignore)).toBe(false)
  })
})

describe('cleanTitle', () => {
  it('브라우저·사이트 이름과 알림 수를 떼고 길이를 제한한다', async () => {
    const { cleanTitle } = await import('./site')
    expect(cleanTitle('(3) 스프링 강의 1강 - YouTube - Google Chrome', 'YouTube')).toBe('스프링 강의 1강')
    expect(cleanTitle('Spring 질문 : r/java | reddit.com - Google Chrome', 'reddit.com')).toBe('Spring 질문 : r/java')
    expect(cleanTitle('a\tb\nc')).toBe('a b c')
    expect(cleanTitle('x'.repeat(300))?.length).toBe(150)
    expect(cleanTitle('YouTube - Google Chrome', 'YouTube')).toBeNull()
    expect(cleanTitle('')).toBeNull()
    expect(cleanTitle(undefined)).toBeNull()
  })
})
