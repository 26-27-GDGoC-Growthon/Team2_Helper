import { describe, expect, it, vi } from 'vitest'
import { ApiError, NetworkError, confirmPairing } from './api'

const body = { code: 'ABCD-2345', deviceName: 'mac', platform: 'MACOS', helperVersion: '1.0.0' } as const

const json = (status: number, data: unknown): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

describe('confirmPairing', () => {
   it('성공하면 deviceId와 deviceToken을 돌려주고, 주소 끝 슬래시는 정리한다', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      json(200, { deviceId: 7, deviceToken: 'tok' })
    )
    const res = await confirmPairing('http://x:8080/', body, fetchFn as unknown as typeof fetch)
    expect(res).toEqual({ deviceId: 7, deviceToken: 'tok' })
    expect(fetchFn.mock.calls[0][0]).toBe('http://x:8080/api/device-pairings/confirm')
  })

  it('서버가 거절하면 ApiError에 상태와 코드를 담는다', async () => {
    const fetchFn = vi.fn(async () => json(400, { code: 'PAIRING_CODE_INVALID', message: '잘못된 코드' }))
    const err = await confirmPairing('http://x', body, fetchFn as unknown as typeof fetch).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 400, code: 'PAIRING_CODE_INVALID' })
  })

  it('서버에 닿지 못하면 NetworkError를 던진다', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(
      confirmPairing('http://x', body, fetchFn as unknown as typeof fetch)
    ).rejects.toBeInstanceOf(NetworkError)
  })
})
