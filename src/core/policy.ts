/**
 * 딴짓 흐름(Distraction Episode)과 알림 정책(edit.md 5·6장). 값은 한곳에서 관리한다.
 * 서버의 알림 설정(최초 알림·반복 간격)이 있으면 그 값을 우선하고, 없을 때만 이 기본값을 쓴다.
 */
export const DISTRACTION_NOTIFICATION_CONFIG = {
  /** 딴짓 후보가 연속으로 이 시간 이상 이어지면 최초 알림(명세 11번) */
  firstAlertSeconds: 30,
  /** 마지막 알림 이후 이 시간 동안은 공부 세션 전체에서 추가 알림을 하지 않는다 */
  notificationCooldownSeconds: 300,
  /** 같은 딴짓 흐름이 이어질 때의 재안내 간격 */
  repeatAlertSeconds: 300,
} as const
