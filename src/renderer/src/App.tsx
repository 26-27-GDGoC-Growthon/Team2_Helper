import { useCallback, useEffect, useState } from 'react'
import type { ActiveApplication, DeviceInfo, PairResult } from '../../core/types'
import Pairing from './pages/Pairing'

// 연결 후 화면. 지금은 연결된 기기 이름과 포커스 감지 확인용 표시만 있다.
function Home({ deviceName, onUnpair }: { deviceName: string | null; onUnpair: () => void }): React.JSX.Element {
  const [focus, setFocus] = useState<ActiveApplication | null>(null)

  useEffect(() => {
    void window.api.getFocus().then(setFocus)
    return window.api.onFocus(setFocus)
  }, [])

  return (
    <>
      <p>연결됨: {deviceName ?? '이름 없는 기기'}</p>
      <p>창을 닫아도 트레이에서 계속 실행돼요.</p>
      {/* 디버깅용: 지금 맨 앞 프로그램 */}
      <p>현재 포커스: {focus ? `${focus.appName} (${focus.appId})` : '없음'}</p>
      <button onClick={onUnpair}>연결 해제</button>
    </>
  )
}

function App(): React.JSX.Element {
  const [info, setInfo] = useState<DeviceInfo | null>(null)

  const refresh = useCallback(async () => {
    setInfo(await window.api.getDeviceInfo())
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function handlePair(code: string): Promise<PairResult> {
    const res = await window.api.pair(code)
    if (res.ok) await refresh()
    return res
  }

  async function handleUnpair(): Promise<void> {
    await window.api.unpair()
    await refresh()
  }

  return (
    <main style={{ padding: 24 }}>
      <h1>공과사 Helper</h1>
      {info === null ? null : info.paired ? (
        <Home deviceName={info.deviceName} onUnpair={() => void handleUnpair()} />
      ) : (
        <Pairing onSubmit={handlePair} />
      )}
    </main>
  )
}

export default App
