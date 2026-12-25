import { Notification } from 'electron'
import type { NotifyTestResult } from '../shared'

// 클릭 전에 가비지 컬렉션되면 알림이 사라지거나 클릭이 먹히지 않을 수 있어 닫힐 때까지 붙잡아 둔다.
const alive = new Set<Notification>()

/**
 * 시스템 알림(macOS 알림 센터, Windows 토스트)을 띄운다. 눌렀을 때 할 일은 onClick.
 * 표시되었는지(show), 시스템이 거부했는지(failed)를 기다렸다가 알려 준다. 3초 안에 알 수 없으면 unknown.
 */
export function showNotification(opts: {
  title: string
  body: string
  onClick?: () => void
}): Promise<NotifyTestResult> {
  if (!Notification.isSupported()) return Promise.resolve({ status: 'unsupported' })
  return new Promise((resolve) => {
    const n = new Notification({ title: opts.title, body: opts.body })
    alive.add(n)
    let done = false
    const finish = (r: NotifyTestResult) => {
      if (done) return
      done = true
      resolve(r)
    }
    n.on('show', () => finish({ status: 'shown' }))
    n.on('failed', (_e, error) => finish({ status: 'failed', detail: String(error) }))
    n.on('click', () => opts.onClick?.())
    n.on('close', () => alive.delete(n))
    // 오래 남아 있는 알림 참조는 정리한다.
    setTimeout(() => alive.delete(n), 10 * 60_000)
    setTimeout(() => finish({ status: 'unknown' }), 3000)
    n.show()
  })
}
