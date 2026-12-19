// 트레이 아이콘과 메뉴를 만든다. 창 열기/종료 동작은 호출하는 쪽에서 넘겨 받는다.
import { app, Menu, nativeImage, Tray } from 'electron'
import { join } from 'path'

interface TrayHandlers {
  onOpen: () => void
  onQuit: () => void
}

let tray: Tray | null = null

export function createTray({ onOpen, onQuit }: TrayHandlers): Tray {
  // 개발 중에는 프로젝트의 resources, 패키징 후에는 resourcesPath 쪽을 본다
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(__dirname, '../../resources')

  // macOS는 메뉴 막대 색에 맞춰 바뀌는 템플릿 이미지, Windows는 일반 아이콘
  const isMac = process.platform === 'darwin'
  const img = nativeImage.createFromPath(join(dir, isMac ? 'trayTemplate.png' : 'tray.png'))
  if (isMac) img.setTemplateImage(true)

  tray = new Tray(img)
  tray.setToolTip('공과사 Helper')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '창 열기', click: onOpen },
      { type: 'separator' },
      { label: 'Helper 종료', click: onQuit }
    ])
  )
  // Windows는 아이콘 클릭만으로 창을 연다
  if (!isMac) tray.on('click', onOpen)
  return tray
}
