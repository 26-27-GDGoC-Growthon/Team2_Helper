import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'helper-store-'))
vi.mock('electron', () => ({ app: { getPath: () => dir }, safeStorage: {} }))
vi.stubGlobal('__DEFAULT_SERVER_URL__', 'http://localhost:8080')
vi.stubGlobal('__DEFAULT_WEB_URL__', 'http://localhost:5173')

async function load(webUrl: string): Promise<string> {
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ webUrl }))
  const { ConfigStore } = await import('./store')
  return new ConfigStore().get().webUrl
}

describe('ConfigStore', () => {
  it('예전 웹 주소로 저장된 설정은 새 주소로 바꾼다', async () => {
    expect(await load('https://gonggwasa-test.vercel.app/')).toBe('https://gonggwasa.vercel.app')
  })

  it('사용자가 직접 바꾼 주소는 그대로 둔다', async () => {
    expect(await load('http://localhost:3000')).toBe('http://localhost:3000')
  })
})
