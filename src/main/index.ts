import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  ApiError,
  confirmPairing,
  createHelperApi,
  createLinkRequest,
  pollLinkRequest,
  NetworkError,
  normalizeBaseUrl,
} from '../core/api'
import { createEventFetcher, LongPollClient } from '../core/realtime'
import { HelperEngine } from '../core/engine'
import { ActivityQueue } from '../core/queue'
import {
  type ActivityDetector,
  type EngineState,
} from '../core/types'
import type {
  ConnectRequest,
  ConnectResult,
  LinkStartRequest,
  LinkState,
  ViewState,
} from '../shared'
import { activateCommand, reuseCommand, wasReused } from '../core/browser'
import { hostsOf } from '../core/site'
import { createDetector, type SiteOptions } from './detector'
import { showNotification } from './notify'
import { ConfigStore, fileStore } from './store'

const VERSION = app.getVersion()
const APP_ID = 'com.gonggwasa.helper'
// 개발 중에는 Electron 자체가, 설치본에서는 이 앱이 활성 프로그램으로 잡히므로 기록에서 뺀다.
const SELF_APP_IDS = [APP_ID, 'com.github.electron', 'electron.exe', 'gonggwasa-helper.exe']

const platform: ViewState['platform'] =
  process.platform === 'darwin' ? 'MACOS' : process.platform === 'win32' ? 'WINDOWS' : 'UNSUPPORTED'

let win: BrowserWindow | null = null
/** 알림이 마지막으로 나간 시각(ms). 알림이 앱을 "활성화"해도 Helper 창을 열지 않으려고 쓴다. */
let popupLastSeenAt = 0
let tray: Tray | null = null
let config: ConfigStore
let engine: HelperEngine | null = null
let realtime: LongPollClient | null = null
let engineState: EngineState | null = null
let revoked = false
/** 웹 승인 연결 진행 상태. pollToken은 이 프로세스 안에만 두고 화면에는 보내지 않는다. */
let linkSession: {
  requestId: string
  pollToken: string
  serverUrl: string
  webUrl: string
  deviceName: string
  timer: ReturnType<typeof setInterval>
  state: LinkState
} | null = null
let connectError: string | null = null
let quitting = false

const isHttpUrl = (v: string): boolean => {
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

function viewState(): ViewState {
  const c = config.get()
  return {
    paired: !!c.deviceId && !!config.getToken(),
    revoked,
    serverUrl: c.serverUrl,
    webUrl: c.webUrl,
    deviceName: c.deviceName || hostname(),
    platform,
    version: VERSION,
    focusBrowser: c.focusBrowser,
    readChromeSite: c.readChromeSite,
    chromeAccess: (() => {
      const st = detectorRef?.siteReadStatus?.() ?? null
      return st === 'DENIED' ? 'DENIED' : st === 'OK' ? 'OK' : null
    })(),
    autoLaunch: app.isPackaged && app.getLoginItemSettings().openAtLogin,
    canAutoLaunch: app.isPackaged,
    engine: engineState,
    link: linkSession ? linkSession.state : null,
    connectError,
  }
}

function pushState(): void {
  const s = viewState()
  if (win && !win.isDestroyed()) win.webContents.send('helper:state', s)
  refreshTray(s)
}

// macOS: Chromium이 키체인("GonggwasaHelper Safe Storage")에 접근하면서 첫 실행마다 암호 입력·허용 창이 뜨지 않게, 가짜(mock) 키체인을 쓴다.
// 이 앱은 쿠키·로그인 정보를 저장하지 않고 기기 토큰은 별도 파일에 보관하므로 보안에 영향이 없다.
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')

// ---- 엔진 ----

/** Chrome 사이트 읽기: 설정이 켜져 있는지와, 사이트로 세지 않을 우리 서비스 주소(서버·웹) */
function siteOptions(): SiteOptions {
  return {
    enabled: () => config.get().readChromeSite,
    // 제목 판단에 사전 동의한 경우에만, 그리고 AI가 이름만으로는 알 수 없다고 한 사이트에서만 페이지 제목을 읽는다(가입 때 받은 동의).
    readTitles: () => engine?.contentCheckConsent === true,
    wantTitle: (site) => engine?.wantsTitle(site) === true,
    ignoreHosts: () => hostsOf(config.get().serverUrl, config.get().webUrl),
  }
}

let detectorRef: ActivityDetector | null = null

function startEngine(): void {
  const c = config.get()
  const detector = createDetector(process.platform, siteOptions())
  if (!detector || !c.deviceId) return
  detectorRef = detector
  const queue = new ActivityQueue(fileStore('queue.json'))
  const cacheStore = fileStore('cache.json')
  const e = new HelperEngine(
    {
      api: createHelperApi({
        baseUrl: c.serverUrl,
        deviceId: c.deviceId,
        getToken: () => config.getToken(),
      }),
      detector,
      queue,
      now: () => Date.now(),
      idleSeconds: () => powerMonitor.getSystemIdleTime(),
      // 알림을 누르면 그 공부 세션의 웹 화면을 연다.
      notify: (title, body, sessionId) => {
        popupLastSeenAt = Date.now() // 알림이 앱을 활성화해도 Helper 창을 열지 않는다
        hideMainWindowIfBackground() // 가려져 있던 본창이 알림에 딸려 올라오지 않게
        const path = sessionId ? `/study/session/${sessionId}` : ''
        void showNotification({ title, body, onClick: () => void focusOrOpenWeb(path) })
        if (config.get().focusBrowser) void bringBrowserToFront(path)
      },
      newId: randomUUID,
      onRevoked: () => void handleRevoked(),
      cache: {
        load() {
          try {
            const raw = cacheStore.read()
            return raw ? JSON.parse(raw) : null
          } catch {
            return null
          }
        },
        save: (v) => cacheStore.write(JSON.stringify(v)),
      },
      log: (m) => console.log(`[helper] ${m}`),
    },
    { version: VERSION, selfAppIds: SELF_APP_IDS },
  )
  e.onChange((s) => {
    engineState = s
    pushState()
  })
  engine = e
  engineState = e.getState()
  void e.start().then(pushState)

  // 실시간 알림(명세 18장, 롱 폴링): 웹에서 세션을 시작·종료하거나 알림 설정을 바꾸면 바로 반영한다.
  // 처음 연결될 때와 이벤트를 놓쳤을 수 있을 때마다 현재 세션과 설정을 REST로 다시 조회한다. 연결돼 있는 동안 엔진의 주기 조회는 드문 안전망이 된다.
  realtime = new LongPollClient({
    fetchEvents: createEventFetcher({ baseUrl: c.serverUrl, getToken: () => config.getToken() }),
    onConnected: () =>
      void Promise.all([e.syncSession(), e.syncConfig()]).then(() => detectorRef?.applySettings?.()),
    onEvent: (ev) => {
      if (ev.type.startsWith('SESSION_')) void e.syncSession()
      else if (
        ev.type === 'CLASSIFICATION_RULE_UPDATED' ||
        ev.type === 'NOTIFICATION_SETTINGS_UPDATED'
      )
        // 설정(동의 포함)이 바뀌면 감지기가 제목을 읽는 범위도 바로 맞춘다.
        void e.syncConfig().then(() => detectorRef?.applySettings?.())
    },
    onStatus: (online) => e.setRealtimeOnline(online),
  })
  realtime.start()
}

async function stopEngine(): Promise<void> {
  realtime?.stop()
  realtime = null
  const e = engine
  engine = null
  engineState = null
  await e?.stop()
}

/** 서버가 토큰을 거부했다(웹에서 기기를 해제함). 토큰을 버리고 다시 연결하도록 안내한다. */
async function handleRevoked(): Promise<void> {
  revoked = true
  config.setToken(null)
  config.update({ deviceId: null })
  await stopEngine()
  pushState()
  if (win && !win.isDestroyed()) win.show()
}

// ---- 창·트레이 ----

function createWindow(): void {
  win = new BrowserWindow({
    width: 440,
    height: 680,
    show: false,
    title: '공과사 Helper',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.setMenuBarVisibility(false)
  // 원격 페이지를 이 창에 열지 않는다.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show()
  })
  // 창이 파괴되면 참조를 비운다(파괴된 창을 다시 쓰면 "Object has been destroyed" 오류가 난다).
  win.on('closed', () => {
    win = null
  })
  // 창을 닫아도 Helper는 백그라운드(트레이)에서 계속 동작한다. 종료는 트레이 메뉴의 "Helper 종료".
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      if (win && !win.isDestroyed()) win.hide()
      if (process.platform === 'darwin') app.dock?.hide()
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/**
 * Chrome 등 다른 창 뒤에 가려져 있는(보이지만 포커스는 없는) Helper 본창은 숨긴다.
 * 알림을 누르면 macOS가 Helper 앱 전체를 활성화해서 뒤에 있던 본창이 같이 앞으로 올라오기 때문이다.
 * 사용자가 보고 있는(포커스 있는) 본창은 그대로 둔다. 트레이의 "Helper 열기"로 다시 열 수 있다.
 */
function hideMainWindowIfBackground(): void {
  if (win && !win.isDestroyed() && win.isVisible() && !win.isFocused() && !win.isMinimized()) {
    win.hide()
  }
}

function showWindow(): void {
  // 종료 중에는 창을 다시 만들지 않는다(종료를 기다리는 동안 두 번째 실행·Dock 클릭이 와도 안전하게 무시).
  if (quitting) return
  if (process.platform === 'darwin') void app.dock?.show()
  if (!win || win.isDestroyed()) createWindow()
  else {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

/**
 * 딴짓이 감지되면 공과사 공부 화면이 든 Chrome을 앞으로 가져온다.
 * 1) 이미 열린 공과사 탭/창이 있으면 그것을 앞으로 가져온다(macOS는 그 탭을 공부 화면으로 이동까지).
 * 2) 없으면 새 탭·창을 열지 않고 알림만 띄운다(새로 여는 것은 사용자가 알림을 눌렀을 때뿐).
 */
/** 알림을 눌렀을 때: 이미 열려 있는 공과사 탭이 있으면 그 탭을 앞으로 가져오고, 없을 때만 새로 연다. */
async function focusOrOpenWeb(path: string): Promise<void> {
  const base = config.get().webUrl.replace(/\/+$/, '')
  const reuse = reuseCommand(process.platform, base, base + path)
  if (reuse && (await runCommand(reuse, 8000).then(wasReused, () => false))) return
  openWeb(path)
}

async function bringBrowserToFront(path: string): Promise<void> {
  const base = config.get().webUrl.replace(/\/+$/, '')
  // 열려 있는 공과사 탭이 있으면 그 탭을 앞으로(path가 있으면 그 공부 화면으로). 없으면 새 탭·창은 열지 않고 Chrome만 앞으로 가져온다.
  const reuse = reuseCommand(process.platform, base, path ? base + path : '')
  if (reuse && (await runCommand(reuse, 8000).then(wasReused, () => false))) return
  const activate = activateCommand(process.platform)
  if (activate) await runCommand(activate, 8000).catch(() => undefined)
}

/** 명령을 실행하고 stdout을 돌려준다. 실패하거나 시간이 지나면 reject. */
function runCommand(cmd: { file: string; args: string[] }, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd.file, cmd.args, { windowsHide: true, timeout }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    )
  })
}

/** 설정된 웹 주소(+경로)를 기본 브라우저로 연다. http/https만 연다. */
function openWeb(path = ''): void {
  const url = config.get().webUrl.replace(/\/+$/, '') + path
  if (isHttpUrl(url)) void shell.openExternal(url)
}

const SESSION_TEXT: Record<EngineState['tracking'], string> = {
  tracking: '활동 감지 중',
  'no-session': '진행 중인 공부 없음',
  paused: '휴식 중',
  idle: '자리 비움',
  inactive: '화면 잠금/절전',
}

function refreshTray(s: ViewState): void {
  if (!tray) return
  const e = s.engine
  const status = !s.paired
    ? '연결 안 됨'
    : e?.connection === 'offline'
      ? '서버에 연결할 수 없어요'
      : '연결됨'
  const items: MenuItemConstructorOptions[] = [
    { label: `공과사 Helper ${s.version}`, enabled: false },
    { label: `연결 상태: ${status}`, enabled: false },
  ]
  if (s.paired) {
    items.push({
      label: `공부: ${e ? SESSION_TEXT[e.tracking] : '-'}`,
      enabled: false,
    })
    if (e?.session) items.push({ label: `목표: ${e.session.goal}`, enabled: false })
  }
  items.push(
    { type: 'separator' },
    { label: '공과사 웹 열기', click: () => openWeb() },
    { label: 'Helper 열기', click: showWindow },
    { type: 'separator' },
    { label: 'Helper 종료', click: () => app.quit() },
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
  tray.setToolTip(`공과사 Helper · ${status}`)
}

function createTray(): void {
  // 설치본에서는 electron-builder가 resources 폴더를 앱 리소스 폴더로 복사해 둔다.
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(__dirname, '../../resources')
  // macOS는 메뉴 막대에서 밝기에 맞춰 색이 바뀌는 템플릿 이미지, Windows는 일반 아이콘
  const file = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'
  const img = nativeImage.createFromPath(join(dir, file))
  if (process.platform === 'darwin') img.setTemplateImage(true)
  tray = new Tray(img)
  tray.on('click', () => {
    if (process.platform === 'win32') showWindow()
  })
  refreshTray(viewState())
}

// ---- IPC ----

/** 연결 코드로 기기를 등록한다(화면의 코드 입력·설치 명령의 --pair-code 인자가 함께 쓴다). */
async function doConnect(req: ConnectRequest): Promise<ConnectResult> {
  // Renderer에서 온 값은 신뢰하지 않고 형식을 검증한다.
  if (platform === 'UNSUPPORTED')
    return {
      ok: false,
      error: '이 운영체제는 지원하지 않아요. (macOS, Windows만 지원)',
    }
  if (typeof req?.serverUrl !== 'string' || !isHttpUrl(req.serverUrl))
    return {
      ok: false,
      error: '서버 주소가 올바르지 않아요. (예: http://localhost:8080)',
    }
  if (typeof req.webUrl !== 'string' || !isHttpUrl(req.webUrl))
    return {
      ok: false,
      error: '웹 주소가 올바르지 않아요. (예: http://localhost:5173)',
    }
  const code = typeof req.code === 'string' ? req.code.trim() : ''
  if (!/^[A-Za-z0-9\s-]{8,12}$/.test(code))
    return { ok: false, error: '연결 코드는 ABCD-2345 형식이에요.' }
  const deviceName =
    (typeof req.deviceName === 'string' ? req.deviceName.trim() : '').slice(0, 100) || hostname()
  try {
    const res = await confirmPairing(req.serverUrl, {
      code,
      deviceName,
      platform,
      helperVersion: VERSION,
    })
    await stopEngine()
    config.update({
      serverUrl: normalizeBaseUrl(req.serverUrl),
      webUrl: normalizeBaseUrl(req.webUrl),
      deviceId: res.deviceId,
      deviceName,
    })
    config.setToken(res.deviceToken)
    revoked = false
    startEngine()
    pushState()
    return { ok: true }
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.code === 'PAIRING_CODE_INVALID')
        return {
          ok: false,
          error: '코드가 올바르지 않거나 만료됐어요. 웹에서 새 코드를 만들어 주세요.',
        }
      if (e.status === 429)
        return {
          ok: false,
          error: '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.',
        }
      if (e.code === 'DEVICE_LIMIT_REACHED')
        return {
          ok: false,
          error: '연결할 수 있는 기기 수(10대)를 넘었어요. 웹에서 안 쓰는 기기를 해제해 주세요.',
        }
      return { ok: false, error: e.message }
    }
    if (e instanceof NetworkError)
      return {
        ok: false,
        error: '서버에 연결할 수 없어요. 서버 주소를 확인해 주세요.',
      }
    return { ok: false, error: '연결하지 못했어요.' }
  }
}

// ---- 웹 승인으로 연결하기 ----

const LINK_POLL_MS = 2000

function stopLink(): void {
  if (linkSession) clearInterval(linkSession.timer)
  linkSession = null
}

function linkWebUrl(webUrl: string, requestId: string): string {
  return `${normalizeBaseUrl(webUrl)}/connect-helper?r=${encodeURIComponent(requestId)}`
}

/** 웹 승인 화면을 기본 브라우저로 연다. */
function openLinkPage(): void {
  if (!linkSession) return
  const url = linkWebUrl(linkSession.webUrl, linkSession.requestId)
  if (isHttpUrl(url)) void shell.openExternal(url)
}

async function startLink(req: LinkStartRequest): Promise<ConnectResult> {
  if (platform === 'UNSUPPORTED')
    return { ok: false, error: '이 운영체제는 지원하지 않아요. (macOS, Windows만 지원)' }
  if (typeof req?.serverUrl !== 'string' || !isHttpUrl(req.serverUrl))
    return { ok: false, error: '서버 주소가 올바르지 않아요. (예: http://localhost:8080)' }
  if (typeof req.webUrl !== 'string' || !isHttpUrl(req.webUrl))
    return { ok: false, error: '웹 주소가 올바르지 않아요. (예: http://localhost:5173)' }
  const deviceName =
    (typeof req.deviceName === 'string' ? req.deviceName.trim() : '').slice(0, 100) || hostname()
  const serverUrl = normalizeBaseUrl(req.serverUrl)
  const webUrl = normalizeBaseUrl(req.webUrl)
  try {
    const r = await createLinkRequest(serverUrl, { deviceName, platform, helperVersion: VERSION })
    // 서버가 준 값이 주소에 들어가므로 형식을 확인한다.
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(r.requestId))
      return { ok: false, error: '서버 응답이 올바르지 않아요.' }
    stopLink()
    connectError = null
    const timer = setInterval(() => void pollLink(), LINK_POLL_MS)
    linkSession = {
      requestId: r.requestId,
      pollToken: r.pollToken,
      serverUrl,
      webUrl,
      deviceName,
      timer,
      state: { confirmCode: r.confirmCode, expiresAt: r.expiresAt, status: 'WAITING' },
    }
    openLinkPage()
    pushState()
    return { ok: true }
  } catch (e) {
    if (e instanceof ApiError && e.status === 429)
      return { ok: false, error: '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.' }
    if (e instanceof NetworkError)
      return { ok: false, error: '서버에 연결할 수 없어요. 서버 주소를 확인해 주세요.' }
    return { ok: false, error: e instanceof ApiError ? e.message : '연결을 시작하지 못했어요.' }
  }
}

let polling = false
async function pollLink(): Promise<void> {
  const l = linkSession
  if (!l || polling) return
  polling = true
  try {
    if (Date.parse(l.state.expiresAt) < Date.now()) {
      l.state = { ...l.state, status: 'EXPIRED' }
      clearInterval(l.timer)
      pushState()
      return
    }
    const r = await pollLinkRequest(l.serverUrl, l.requestId, l.pollToken)
    if (linkSession !== l) return // 그 사이 취소됐다
    if (r.status === 'APPROVED' && r.deviceId && r.deviceToken) {
      stopLink()
      await stopEngine()
      config.update({
        serverUrl: l.serverUrl,
        webUrl: l.webUrl,
        deviceId: r.deviceId,
        deviceName: l.deviceName,
      })
      config.setToken(r.deviceToken)
      revoked = false
      connectError = null
      startEngine()
      pushState()
    } else if (r.status === 'DENIED' || r.status === 'EXPIRED') {
      clearInterval(l.timer)
      l.state = { ...l.state, status: r.status }
      pushState()
    }
  } catch (e) {
    // 네트워크가 잠깐 끊긴 것은 다음 확인에서 다시 시도한다. 서버가 거절하면 멈춘다.
    if (e instanceof ApiError && e.status !== 429 && e.status < 500 && linkSession === l) {
      clearInterval(l.timer)
      l.state = { ...l.state, status: 'ERROR', error: e.message }
      pushState()
    }
  } finally {
    polling = false
  }
}

/** 설치 명령이 넘긴 연결 코드(--pair-code=ABCD-2345)로 바로 연결한다. */
function pairCodeFromArgv(argv: string[]): string | null {
  const a = argv.find((x) => x.startsWith('--pair-code='))
  const code = a?.slice('--pair-code='.length).trim() ?? ''
  return /^[A-Za-z0-9-]{8,12}$/.test(code) ? code : null
}

async function connectFromArgv(argv: string[]): Promise<void> {
  const code = pairCodeFromArgv(argv)
  if (!code) return
  const c = config.get()
  const res = await doConnect({ serverUrl: c.serverUrl, webUrl: c.webUrl, code, deviceName: '' })
  connectError = res.ok ? null : res.error
  pushState()
  if (!res.ok) showWindow() // 실패했을 때만 창을 열어 이유를 보여 준다
}

function registerIpc(): void {
  ipcMain.handle('helper:get-state', () => viewState())

  ipcMain.handle('helper:connect', (_e, req: ConnectRequest) => {
    stopLink()
    return doConnect(req)
  })
  ipcMain.handle('helper:link-start', (_e, req: LinkStartRequest) => startLink(req))
  ipcMain.handle('helper:link-cancel', () => {
    stopLink()
    pushState()
  })
  ipcMain.handle('helper:link-reopen', () => openLinkPage())

  // 이 기기에서 연결을 끊는다. 서버의 기기 목록에서는 웹 설정에서 해제해야 한다(기기 토큰으로는 해제할 수 없다).
  ipcMain.handle('helper:disconnect', async () => {
    await stopEngine()
    config.setToken(null)
    config.update({ deviceId: null })
    new ActivityQueue(fileStore('queue.json')).clear()
    revoked = false
    pushState()
  })

  ipcMain.handle('helper:set-auto-launch', (_e, on: unknown) => {
    if (app.isPackaged && typeof on === 'boolean') app.setLoginItemSettings({ openAtLogin: on })
    pushState()
  })
  // macOS "자동화" 설정 화면(Chrome 제어 허용)을 연다. 고정된 시스템 설정 주소만 열고 렌더러가 준 값은 쓰지 않는다.
  ipcMain.handle('helper:open-automation-settings', () => {
    if (process.platform === 'darwin')
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation')
  })
  ipcMain.handle('helper:open-web', (_e, path: unknown) => openWeb(path === '/download' ? path : ''))
  ipcMain.handle('helper:set-focus-browser', (_e, on: unknown) => {
    if (typeof on === 'boolean') config.update({ focusBrowser: on })
    pushState()
  })
  ipcMain.handle('helper:set-read-chrome-site', (_e, on: unknown) => {
    if (typeof on === 'boolean') config.update({ readChromeSite: on })
    ;(detectorRef as { applySettings?: () => void } | null)?.applySettings?.()
    pushState()
  })
  ipcMain.handle('helper:test-notification', () => {
    // 테스트도 실제 딴짓 감지와 같이 동작한다(켜 두었다면 Chrome이 앞으로 나온다).
    if (config.get().focusBrowser) void bringBrowserToFront('')
    return showNotification({
      title: '공과사 Helper 알림 테스트',
      body: '이 알림이 보이면 딴짓 알림도 이렇게 표시돼요. 눌러 보면 공과사 웹이 열려요.',
      onClick: () => openWeb(),
    })
  })
  ipcMain.handle('helper:quit', () => app.quit())
}

// ---- 시작 ----

if (process.env.HELPER_SMOKE) {
  // 확인용: 활성 프로그램을 한 번 읽어 출력하고 끝낸다(`HELPER_SMOKE=1 npx electron-vite preview`).
  void app.whenReady().then(async () => {
    const d = createDetector(process.platform, siteOptions())
    await d?.start()
    await new Promise((r) => setTimeout(r, 2500))
    console.log(
      'SMOKE',
      JSON.stringify({
        platform: process.platform,
        app: await d?.getActiveApplication(),
      }),
    )
    await d?.stop()
    app.exit(0)
  })
} else if (!app.requestSingleInstanceLock()) {
  // 이미 실행 중이면 새로 띄우지 않고 기존 창을 보여 준다.
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    if (pairCodeFromArgv(argv)) void connectFromArgv(argv)
    else showWindow()
  })
  // 예기치 못한 오류가 나도 "A JavaScript error occurred in the main process" 대화상자로 사용자를 멈추지 않고 기록만 남긴다.
  process.on('uncaughtException', (e) => console.error('[helper] uncaught exception', e))
  process.on('unhandledRejection', (e) => console.error('[helper] unhandled rejection', e))
  app.setAppUserModelId(APP_ID)

  void app.whenReady().then(() => {
    config = new ConfigStore()
    registerIpc()
    createTray()
    createWindow()

    // 잠금·절전 동안은 기록하지 않는다(명세 8.12).
    const inactive = (v: boolean) => () => engine?.setSystemInactive(v)
    powerMonitor.on('suspend', inactive(true))
    powerMonitor.on('lock-screen', inactive(true))
    powerMonitor.on('resume', inactive(false))
    powerMonitor.on('unlock-screen', inactive(false))

    if (pairCodeFromArgv(process.argv)) void connectFromArgv(process.argv)
    else if (viewState().paired) startEngine()
  })

  // 모든 창을 닫아도 종료하지 않는다(트레이에서 계속 실행).
  app.on('window-all-closed', () => undefined)
  // Dock 아이콘을 눌렀을 때만 창을 연다. 알림이 방금 나간 직후의 활성화는
  // 사용자가 Helper를 연 것이 아니므로 무시한다.
  app.on('activate', (_e, hasVisibleWindows) => {
    if (hasVisibleWindows) return
    if (Date.now() - popupLastSeenAt < 8000) return
    showWindow()
  })

  // 종료 전에 마지막 구간을 끝내고 남은 기록을 보낸다.
  app.on('before-quit', (e) => {
    quitting = true
    if (engine) {
      e.preventDefault()
      void stopEngine().finally(() => app.quit())
    }
  })
}
