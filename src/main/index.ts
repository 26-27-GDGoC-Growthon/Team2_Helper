// 앱 진입점. 창·트레이·단일 인스턴스, 포커스 앱 감지, 기기 연결(IPC)을 관리한다.
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { hostname } from 'node:os'
import { join } from 'path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { ApiError, NetworkError, confirmPairing } from '../core/api'
import type { ActiveApplication, ActivityDetector, DeviceInfo, PairResult } from '../core/types'
import { createDetector } from './detector'
import { ConfigStore } from './store'
import { createTray } from './tray'

let mainWindow: BrowserWindow | null = null
let quitting = false
let store: ConfigStore

let detector: ActivityDetector | null = null
let focusTimer: ReturnType<typeof setInterval> | null = null
let lastFocus: ActiveApplication | null = null

// 연결 코드 형식: 8~12자의 영문·숫자·하이픈
const CODE_PATTERN = /^[A-Z0-9-]{8,12}$/

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 440,
    height: 680,
    show: false,
    title: '공과사 Helper',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.setMenuBarVisibility(false)
  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // 창을 닫아도 앱은 트레이에서 계속 돈다. 종료는 트레이 메뉴 또는 Cmd+Q
  mainWindow.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    mainWindow?.hide()
    if (process.platform === 'darwin') app.dock?.hide()
  })

  // 외부 링크는 앱 안이 아니라 기본 브라우저로 연다
  mainWindow.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// 트레이·Dock·두 번째 실행에서 창을 다시 보여 준다
function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  if (process.platform === 'darwin') void app.dock?.show()
  mainWindow?.show()
  mainWindow?.focus()
}

// 1초마다 맨 앞 프로그램을 읽고, 바뀌었을 때만 렌더러에 알린다
async function startFocusWatch(): Promise<void> {
  const d = createDetector()
  if (!d) return
  detector = d
  await d.start()

  let busy = false
  focusTimer = setInterval(() => {
    if (busy) return
    busy = true
    void d
      .getActiveApplication()
      .then((cur) => {
        if (cur?.appId === lastFocus?.appId) return
        lastFocus = cur
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('focus:changed', cur)
        }
      })
      .finally(() => {
        busy = false
      })
  }, 1000)
}

// 서버·저장소 오류를 사용자에게 보여 줄 문장으로 바꾼다
function pairErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'PAIRING_CODE_INVALID') return '연결 코드가 올바르지 않거나 만료됐어요.'
    if (e.code === 'DEVICE_LIMIT_REACHED') return '연결할 수 있는 기기 수를 넘었어요. 웹에서 기기를 정리해 주세요.'
    if (e.status === 429) return '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.'
    return `연결하지 못했어요. (${e.status})`
  }
  if (e instanceof NetworkError) return '서버에 연결할 수 없어요. 서버 주소와 네트워크를 확인해 주세요.'
  if (e instanceof Error && e.message === 'ENCRYPTION_UNAVAILABLE') {
    return '이 기기에서는 토큰을 안전하게 저장할 수 없어요.'
  }
  return '알 수 없는 오류가 났어요.'
}

// 렌더러가 부르는 기기 연결 관련 IPC
function registerDeviceIpc(): void {
  ipcMain.handle('device:info', (): DeviceInfo => {
    const cfg = store.get()
    return { paired: store.hasToken(), deviceName: cfg.deviceName || null }
  })

  ipcMain.handle('device:pair', async (_e, code: unknown): Promise<PairResult> => {
    const normalized = typeof code === 'string' ? code.replace(/\s/g, '').toUpperCase() : ''
    if (!CODE_PATTERN.test(normalized)) return { ok: false, error: '연결 코드 형식이 올바르지 않아요.' }

    const deviceName = hostname()
    try {
      const res = await confirmPairing(store.get().serverUrl, {
        code: normalized,
        deviceName,
        platform: process.platform === 'win32' ? 'WINDOWS' : 'MACOS',
        helperVersion: app.getVersion()
      })
      store.setToken(res.deviceToken)
      store.update({ deviceId: res.deviceId, deviceName })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: pairErrorMessage(e) }
    }
  })

  ipcMain.handle('device:unpair', () => {
    store.clearDevice()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // 두 번째 실행이 들어오면 새 창 대신 기존 창을 보여 준다
  app.on('second-instance', () => showWindow())

  app.whenReady().then(() => {
    electronApp.setAppUserModelId('com.gonggwasa.helper')

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    store = new ConfigStore()

    // 렌더러가 창이 뜨자마자 부를 수 있게 창보다 먼저 등록
    ipcMain.handle('focus:get', () => lastFocus)
    registerDeviceIpc()

    createWindow()
    createTray({ onOpen: showWindow, onQuit: () => app.quit() })
    void startFocusWatch()
  })

  // 창이 모두 닫혀도 종료하지 않는다 (트레이에서 계속 실행)
  app.on('window-all-closed', () => undefined)

  // macOS Dock 클릭 시 창 복구
  app.on('activate', () => showWindow())

  app.on('before-quit', () => {
    quitting = true
    if (focusTimer) clearInterval(focusTimer)
    void detector?.stop()
  })
}
