// 웹에서 발급받은 연결 코드를 입력하는 화면. 서버 호출은 부모가 넘겨 주는 onSubmit이 맡는다.
import { useState, type FormEvent } from 'react'
import styles from './Pairing.module.css'

export type PairResult = { ok: true } | { ok: false; error: string }

interface Props {
  onSubmit: (code: string) => Promise<PairResult>
}

// 8~12자의 영문·숫자·하이픈 (예: ABCD-2345)
const CODE_PATTERN = /^[A-Z0-9-]{8,12}$/

function Pairing({ onSubmit }: Props): React.JSX.Element {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const valid = CODE_PATTERN.test(code)

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    const res = await onSubmit(code)
    setBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <form className={styles.form} onSubmit={(e) => void handleSubmit(e)}>
      <h2 className={styles.title}>기기 연결</h2>
      <p className={styles.desc}>웹의 설정 화면에서 발급받은 연결 코드를 입력해 주세요.</p>

      <input
        className={styles.input}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\s/g, '').toUpperCase())}
        placeholder="ABCD-2345"
        maxLength={12}
        autoComplete="off"
        spellCheck={false}
        aria-label="연결 코드"
      />

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <button className={styles.button} disabled={!valid || busy}>
        {busy ? '연결하는 중…' : '연결하기'}
      </button>

      <p className={styles.note}>
        프로그램 이름과 사용 시간만 수집해요. 창 제목과 화면은 수집하지 않아요.
      </p>
    </form>
  )
}

export default Pairing
