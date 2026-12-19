import { useEffect, useState } from 'react'
import type { ActiveApplication } from '../../core/types'

function App(): React.JSX.Element {
  const [focus, setFocus] = useState<ActiveApplication | null>(null)

  useEffect(() => {
    void window.api.getFocus().then(setFocus)
    return window.api.onFocus(setFocus)
  }, [])

  return (
    <main style={{ padding: 24 }}>
      <h1>공과사 Helper</h1>
      <p>창을 닫아도 트레이에서 계속 실행돼요.</p>
      {/* 디버깅용: 지금 맨 앞 프로그램 */}
      <p>현재 포커스: {focus ? `${focus.appName} (${focus.appId})` : '없음'}</p>
    </main>
  )
}

export default App
