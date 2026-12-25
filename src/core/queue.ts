import type { QueuedActivity } from './types'

/** 파일 같은 저장소를 가린 포트. 쓰기는 호출하는 쪽이 원자적으로 처리한다. */
export interface TextStore {
  read(): string | null
  write(text: string): void
}

const MAX_ITEMS = 5000

/** 서버로 보내기 전 활동 기록을 디스크에 먼저 쌓아 두는 큐(명세 8.10~8.11). 앱을 껐다 켜도 남는다. */
export class ActivityQueue {
  private items: QueuedActivity[] = []

  constructor(private readonly store: TextStore) {
    try {
      const raw = store.read()
      const parsed: unknown = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) this.items = parsed.filter(isQueued)
    } catch {
      this.items = [] // 깨진 파일은 버리고 새로 시작한다
    }
  }

  add(item: QueuedActivity): void {
    this.items.push(item)
    if (this.items.length > MAX_ITEMS) this.items.splice(0, this.items.length - MAX_ITEMS)
    this.save()
  }

  /** 큐에 있는 기록을 고친다(예: 딴짓 이유를 붙인다). 없으면 무시. */
  update(eventId: string, patch: Partial<QueuedActivity>): void {
    const i = this.items.findIndex((x) => x.eventId === eventId)
    if (i >= 0) {
      this.items[i] = { ...this.items[i], ...patch }
      this.save()
    }
  }

  all(): QueuedActivity[] {
    return [...this.items]
  }

  peek(n: number): QueuedActivity[] {
    return this.items.slice(0, n)
  }

  remove(eventId: string): void {
    const i = this.items.findIndex((x) => x.eventId === eventId)
    if (i >= 0) {
      this.items.splice(i, 1)
      this.save()
    }
  }

  clear(): void {
    this.items = []
    this.save()
  }

  get size(): number {
    return this.items.length
  }

  private save(): void {
    this.store.write(JSON.stringify(this.items))
  }
}

function isQueued(x: unknown): x is QueuedActivity {
  const o = x as Partial<QueuedActivity> | null
  return (
    !!o &&
    typeof o.eventId === 'string' &&
    typeof o.sessionId === 'number' &&
    typeof o.appId === 'string' &&
    typeof o.appName === 'string' &&
    typeof o.startedAt === 'string' &&
    typeof o.endedAt === 'string' &&
    typeof o.classification === 'string'
  )
}
