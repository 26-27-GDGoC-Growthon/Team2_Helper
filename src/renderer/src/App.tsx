import { useEffect, useState } from 'react'
import type { ActiveApplication } from '../../core/types'
import Pairing, { type PairResult } from './pages/Pairing'

// 연결 후 화면. 지금은 포커스 감지 확인용 표시만 있다.
function Home(): React.JSX.Element {
  const [focus, setFocus] = useState<ActiveApplication | null>(null)

  useEffect(() => {
    void window.api.getFocus().then(setFocus)
    return window.api.onFocus(setFocus)
  }, [])

  return (
    <>
      <p>창을 닫아도 트레이에서 계속 실행돼요.</p>
      {/* 디버깅용: 지금 맨 앞 프로그램 */}
      <p>현재 포커스: {focus ? `${focus.appName} (${focus.appId})` : '없음'}</p>
    </>
  )
}

function App(): React.JSX.Element {
  // Step 6에서 메인 프로세스의 토큰 유무로 바꾼다
  const [paired, setPaired] = useState(false)

  // 임시: 서버 연결이 없어서 항상 실패로 돌려준다
  async function handlePair(code: string): Promise<PairResult> {
    void code
    return { ok: false, error: '서버 연결은 아직 준비되지 않았어요.' }
  }

  return (
    <main style={{ padding: 24 }}>
      <h1>공과사 Helper</h1>
      {paired ? <Home /> : <Pairing onSubmit={handlePair} />}
      {/* 임시: 화면 전환 확인용. Step 6에서 지운다 */}
      <button onClick={() => setPaired((v) => !v)}>화면 전환(임시)</button>
    </main>
  )
}

export default App
