// 앱 진입점. 창·트레이·단일 인스턴스를 관리하고 포커스 앱 감지를 시작한다.
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { createTray } from './tray'
import { createDetector } from './detector'
import type { ActiveApplication, ActivityDetector } from '../core/types'

let mainWindow: BrowserWindow | null = null
let quitting = false

let detector: ActivityDetector | null = null
let focusTimer: ReturnType<typeof setInterval> | null = null
let lastFocus: ActiveApplication | null = null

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

    // 렌더러가 처음 열릴 때 현재 포커스를 물어볼 수 있게 창보다 먼저 등록
    ipcMain.handle('focus:get', () => lastFocus)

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
