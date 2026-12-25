import { useEffect, useState, type FormEvent } from 'react'
import type { NotifyTestResult, ViewState } from '../shared'

const TRACKING: Record<string, string> = {
  tracking: '활동을 감지하고 있어요',
  'no-session': '진행 중인 공부가 없어요. 웹에서 공부를 시작하면 자동으로 감지해요.',
  paused: '휴식 중이라 감지를 멈췄어요',
  idle: '자리를 비운 것 같아 감지를 멈췄어요',
  inactive: '화면 잠금/절전 중이라 감지를 멈췄어요',
}
const CATEGORY: Record<string, string> = {
  STUDY: '공부',
  DISTRACTION: '딴짓 후보',
}
const STUDY_TYPE: Record<string, string> = {
  PROGRAMMING: '프로그래밍',
  ONLINE_LECTURE: '온라인 강의',
  DOCUMENT_WRITING: '문서 작성 및 과제',
  EXAM_PREPARATION: '시험 공부',
  READING: '종이책 공부',
  CUSTOM: '직접 설정',
}

const fmtTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '아직 없음'

export default function App() {
  return <Main />
}

function Main() {
  const [state, setState] = useState<ViewState | null>(null)

  useEffect(() => {
    void window.helper.getState().then(setState)
    return window.helper.onState(setState)
  }, [])

  if (!state) return <main className="page" />
  return (
    <main className="page">
      <header className="top">
        <span className="logo">공</span>
        <div>
          <h1>공과사 Helper</h1>
          <p className="sub">
            {state.platform === 'MACOS'
              ? 'macOS'
              : state.platform === 'WINDOWS'
                ? 'Windows'
                : '지원하지 않는 OS'}{' '}
            · v{state.version}
          </p>
        </div>
      </header>
      {state.paired ? <Connected state={state} /> : <Pairing state={state} />}
    </main>
  )
}

function Pairing({ state }: { state: ViewState }) {
  const [code, setCode] = useState('')
  const [serverUrl, setServerUrl] = useState(state.serverUrl)
  const [webUrl, setWebUrl] = useState(state.webUrl)
  const [deviceName, setDeviceName] = useState(state.deviceName)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const res = await window.helper.connect({
      serverUrl,
      webUrl,
      code,
      deviceName,
    })
    setBusy(false)
    if (!res.ok) setError(res.error)
  }

  async function startLink() {
    setLinkBusy(true)
    setError(null)
    const res = await window.helper.linkStart({ serverUrl, webUrl, deviceName })
    setLinkBusy(false)
    if (!res.ok) setError(res.error)
  }

  const link = state.link
  return (
    <div className="stack">
      {state.revoked && (
        <p className="notice" role="alert">
          웹에서 이 기기의 연결이 해제되었어요. 다시 연결해 주세요.
        </p>
      )}
      {state.connectError && (
        <p className="error" role="alert">
          {state.connectError}
        </p>
      )}
      <section>
        <h2>기기 연결</h2>
      </section>

      {link && link.status === 'WAITING' ? (
        <section className="linkBox" aria-live="polite">
          <div className="linkTitle">브라우저에서 연결을 승인해 주세요</div>
          <div className="linkCode" aria-label="확인 코드">
            {link.confirmCode}
          </div>
          <div className="linkHint">웹 화면에 같은 코드가 보이면 &apos;연결&apos;을 누르세요</div>
          <div className="actions">
            <button type="button" onClick={() => void window.helper.linkReopen()}>
              브라우저 다시 열기
            </button>
            <button type="button" onClick={() => void window.helper.linkCancel()}>
              취소
            </button>
          </div>
        </section>
      ) : (
        <>
          {link && (
            <p className="error" role="alert">
              {link.status === 'DENIED'
                ? '웹에서 연결을 거절했어요.'
                : link.status === 'EXPIRED'
                  ? '승인 시간이 지났어요. 다시 시도해 주세요.'
                  : (link.error ?? '연결하지 못했어요. 다시 시도해 주세요.')}
            </p>
          )}
          <button
            type="button"
            className="primary big"
            disabled={linkBusy || state.platform === 'UNSUPPORTED'}
            onClick={() => void startLink()}
          >
            {linkBusy ? '여는 중…' : '웹에서 연결하기'}
          </button>
        </>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <details>
        <summary>연결 코드로 연결하기</summary>
        <form onSubmit={(e) => void submit(e)} className="stack codeForm">
          <label className="field">
            <span>연결 코드</span>
            <input
              className="code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="ABCD-2345"
              maxLength={12}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            onClick={() => void window.helper.openWeb('/download')}
          >
            웹에서 연결 코드 만들기
          </button>
          <button
            className="primary"
            disabled={busy || code.trim().length < 8 || state.platform === 'UNSUPPORTED'}
          >
            {busy ? '연결하는 중…' : '코드로 연결하기'}
          </button>
        </form>
      </details>
      <details>
        <summary>기기 이름·서버 주소 설정</summary>
        <label className="field">
          <span>이 기기 이름</span>
          <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={100} />
        </label>
        <label className="field">
          <span>서버(API) 주소</span>
          <input
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>웹 주소</span>
          <input value={webUrl} onChange={(e) => setWebUrl(e.target.value)} spellCheck={false} />
        </label>
      </details>
      <p className="muted small">
        프로그램 이름과 사용 시간만 수집해요. 창 제목, 화면, 입력 내용은 수집하지 않아요.
      </p>
    </div>
  )
}

function Connected({ state }: { state: ViewState }) {
  const e = state.engine
  const offline = e?.connection === 'offline'
  const session = e?.session ?? null
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <span className={`dot ${offline ? 'off' : 'on'}`} />
          <b>{offline ? '서버에 연결할 수 없어요' : '연결됨'}</b>
        </div>
        <p className="muted small">
          {state.deviceName} · {state.serverUrl}
        </p>
        {offline && e?.lastError && (
          <p className="muted small">
            {e.lastError} · 기록은 이 컴퓨터에 보관했다가 복구되면 보내요.
          </p>
        )}
      </section>

      {state.chromeAccess === 'DENIED' && (
        <section className="card warn" role="alert">
          <h2>Chrome 사이트를 읽지 못하고 있어요</h2>
          <p className="small">
            macOS가 Helper의 Chrome 제어를 막고 있어요. 이대로면 YouTube 같은 사이트를 구분하지 못하고
            Chrome 전체를 "공부"로 기록해요.
          </p>
          <ol className="small steps">
            <li>아래 버튼으로 <b>자동화</b> 설정을 열어요.</li>
            <li>
              <b>GonggwasaHelper</b> 아래의 <b>Google Chrome</b>을 켜요.
            </li>
            <li>Chrome을 앞으로 가져오면 잠시 뒤 자동으로 다시 읽어요.</li>
          </ol>
          <button className="primary" onClick={() => void window.helper.openAutomationSettings()}>
            자동화 설정 열기
          </button>
        </section>
      )}

      <section className="card">
        <h2>공부</h2>
        {session ? (
          <>
            <p className="goal">{session.goal}</p>
            <p className="muted small">
              {STUDY_TYPE[session.studyType] ?? session.studyType} ·{' '}
              {session.status === 'PAUSED' ? '휴식 중' : '진행 중'}
            </p>
          </>
        ) : (
          <p className="muted">진행 중인 공부가 없어요.</p>
        )}
        <p className="muted small">{e ? TRACKING[e.tracking] : ''}</p>
        {e?.current && (
          <div className="current">
            <span>지금 사용 중</span>
            <b>{e.current.appName}</b>
            {e.current.category && (
              <span className={`tag ${e.current.category}`}>{CATEGORY[e.current.category]}</span>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <h2>동기화</h2>
        <dl className="kv">
          <dt>보낸 기록</dt>
          <dd>{e?.sentTotal ?? 0}개</dd>
          <dt>전송 대기</dt>
          <dd>{e?.queued ?? 0}개</dd>
          <dt>마지막 전송</dt>
          <dd>{fmtTime(e?.lastSyncAt ?? null)}</dd>
        </dl>
      </section>

      <label className="check">
        <input
          type="checkbox"
          checked={state.autoLaunch}
          disabled={!state.canAutoLaunch}
          onChange={(ev) => void window.helper.setAutoLaunch(ev.target.checked)}
        />
        로그인할 때 자동으로 시작
        {!state.canAutoLaunch && <span className="muted small"> (설치한 앱에서만 가능해요)</span>}
      </label>

      <NotificationTest state={state} />

      <div className="actions">
        <button className="primary" onClick={() => void window.helper.openWeb()}>
          공과사 웹 열기
        </button>
        <button
          onClick={() => {
            if (
              window.confirm(
                '이 컴퓨터에서 연결을 끊을까요?\n서버의 기기 목록에서도 지우려면 웹 설정에서 기기를 해제해 주세요.',
              )
            )
              void window.helper.disconnect()
          }}
        >
          연결 해제
        </button>
        <button onClick={() => void window.helper.quit()}>Helper 종료</button>
      </div>
      <p className="muted small">
        창을 닫아도 Helper는 백그라운드에서 계속 동작해요. 완전히 끄려면 "Helper 종료"를 누르세요.
      </p>
    </div>
  )
}

const HINT: Record<ViewState['platform'], string> = {
  MACOS:
    '알림이 안 보이면: 시스템 설정 › 알림에서 이 앱을 허용하고, 집중 모드(방해 금지)가 꺼져 있는지 확인하세요.',
  WINDOWS:
    '알림이 안 보이면: 설정 › 시스템 › 알림에서 이 앱을 허용하고, 집중 지원(방해 금지)이 꺼져 있는지 확인하세요.',
  UNSUPPORTED: '',
}

/** 딴짓 알림이 실제로 이 컴퓨터에 표시되는지 미리 확인한다. */
function NotificationTest({ state }: { state: ViewState }) {
  const platform = state.platform
  const [result, setResult] = useState<NotifyTestResult | null>(null)
  const [busy, setBusy] = useState(false)

  async function run() {
    setBusy(true)
    setResult(null)
    setResult(await window.helper.testNotification())
    setBusy(false)
  }

  const text = !result
    ? null
    : result.status === 'shown'
      ? '알림을 보냈어요. 화면에 보였다면 딴짓 알림도 잘 표시돼요. 알림을 누르면 공과사 웹이 열려요.'
      : result.status === 'unknown'
        ? '알림을 보냈지만 표시됐는지 확인할 수 없어요. 화면에 보였는지 직접 확인해 주세요.'
        : result.status === 'unsupported'
          ? '이 컴퓨터는 시스템 알림을 지원하지 않아요.'
          : result.detail.includes('UNErrorDomain')
            ? '이 앱의 알림 권한이 꺼져 있어요. 시스템 설정 › 알림에서 이 앱의 알림을 허용해 주세요. (개발 중에는 "Electron"으로 표시돼요)'
            : `시스템이 알림을 거부했어요. (${result.detail})`

  return (
    <section className="card">
      <h2>딴짓 알림</h2>
      <p className="muted small">
        공부 중 딴짓 후보 프로그램을 기준 시간 넘게 쓰면 이렇게 알려 줘요. 기준 시간은 웹 설정에서
        바꿀 수 있어요.
      </p>
      <label className="check" style={{ marginTop: 12 }}>
        <input
          type="checkbox"
          checked={state.focusBrowser}
          onChange={(e) => void window.helper.setFocusBrowser(e.target.checked)}
        />
        딴짓이 감지되면 Chrome을 앞으로 가져오기
      </label>
      <p className="muted small">
        알림과 함께 이미 열려 있는 공과사 탭을 앞으로 가져와요. 새 탭이나 새 창은 열지 않아요.
      </p>
      <label className="check" style={{ marginTop: 12 }}>
        <input
          type="checkbox"
          checked={state.readChromeSite}
          onChange={(e) => void window.helper.setReadChromeSite(e.target.checked)}
        />
        Chrome에서 보는 사이트 이름으로 딴짓 구분하기
      </label>
      <p className="muted small">
        Chrome 주소창에서 사이트 이름(예: github.com)만 읽어요. 경로·검색어·제목은 읽지도 저장하지도
        않아요. 끄면 Chrome은 이전처럼 프로그램 이름으로만 구분해요.
      </p>
      <div className="actions" style={{ marginTop: 12 }}>
        <button disabled={busy} onClick={() => void run()}>
          {busy ? '보내는 중…' : '알림 테스트'}
        </button>
      </div>
      <div aria-live="polite">
        {text && (
          <p
            className={result?.status === 'failed' ? 'error' : 'muted small'}
            style={{ marginTop: 12 }}
          >
            {text}
          </p>
        )}
        {result && result.status !== 'unsupported' && (
          <p className="muted small">{HINT[platform]}</p>
        )}
      </div>
    </section>
  )
}
