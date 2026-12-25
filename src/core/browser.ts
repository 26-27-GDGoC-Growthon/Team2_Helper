/**
 * Chrome을 지정해서 주소를 여는 명령. Chrome으로 열면 OS가 Chrome 창을 앞으로 가져온다.
 * 사용자가 쓰는 브라우저 창을 직접 제어하는 확장 프로그램이 아니라, 주소를 열어 달라고 요청하는 방식이다.
 */
export interface LaunchCommand {
  file: string
  args: string[]
}

// cmd.exe의 start로 넘길 때 의미가 생기는 문자(& ^ | < > " % 공백)가 없는 http(s) 주소만 허용한다.
const SAFE_URL = /^https?:\/\/[A-Za-z0-9._~:/?#[\]@!$'()*+,;=-]+$/

export function isSafeUrl(url: string): boolean {
  return SAFE_URL.test(url)
}

// ---- 이미 열려 있는 공과사 탭/창 재사용 ----

/**
 * macOS: Chrome의 모든 창·탭에서 웹 주소(argv 1)로 시작하는 탭을 찾아 그 탭을 활성화하고 창을 앞으로 가져온다.
 * 이미 그 공부 화면(argv 2)이 아니면 그 주소로 이동시킨다. 찾으면 "reused", 없으면 "none".
 * 주소는 스크립트 문자열에 끼워 넣지 않고 인자(argv)로 넘겨 스크립트 주입을 막는다.
 */
export const MAC_REUSE_SCRIPT = `on run argv
  set baseUrl to item 1 of argv
  set targetUrl to item 2 of argv
  tell application "Google Chrome"
    if not running then return "none"
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if (URL of t) starts with baseUrl then
          if targetUrl is not "" and (URL of t) is not targetUrl then set URL of t to targetUrl
          set active tab index of w to i
          set index of w to 1
          activate
          return "reused"
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run`

/**
 * Windows: 제목에 "공과사"가 든 Chrome 창(그 창에서 지금 보이는 탭의 제목)을 찾아 앞으로 가져온다.
 * Chrome은 창 안의 다른 탭을 밖에서 고를 수 없어서, 공과사가 그 창의 현재 탭일 때만 재사용된다.
 */
export const WINDOWS_REUSE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName Microsoft.VisualBasic
$p = Get-Process chrome | Where-Object { $_.MainWindowTitle -like '*공과사*' } | Select-Object -First 1
if ($p) {
  [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id)
  Write-Output 'reused'
} else { Write-Output 'none' }
`

/** 이미 열려 있는 공과사 탭/창을 앞으로 가져오는 명령. 찾으면 stdout이 "reused". */
export function reuseCommand(
  platform: string,
  baseUrl: string,
  targetUrl: string,
): LaunchCommand | null {
  // targetUrl이 빈 문자열이면 그 탭을 옮기지 않고 앞으로만 가져온다.
  if (!isSafeUrl(baseUrl) || (targetUrl !== '' && !isSafeUrl(targetUrl))) return null
  if (platform === 'darwin') {
    return { file: 'osascript', args: ['-e', MAC_REUSE_SCRIPT, baseUrl, targetUrl] }
  }
  if (platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_REUSE_SCRIPT, 'utf16le').toString('base64')
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded,
      ],
    }
  }
  return null
}

export const wasReused = (stdout: string): boolean => stdout.trim() === 'reused'

/**
 * 열려 있는 공과사 탭을 찾지 못했을 때, 새 탭·창은 열지 않고 Chrome 창만 앞으로 가져온다.
 * macOS: `open -a`는 실행 중인 Chrome을 활성화한다(창이 이미 있으면 새 창을 만들지 않는다).
 * Windows: Chrome 창 중 하나를 앞으로 가져온다(OS의 포그라운드 제한으로 작업 표시줄 깜빡임에 그칠 수 있다).
 */
export const WINDOWS_ACTIVATE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName Microsoft.VisualBasic
$p = Get-Process chrome | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) { [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) }
`

export function activateCommand(platform: string): LaunchCommand | null {
  if (platform === 'darwin') return { file: 'open', args: ['-a', 'Google Chrome'] }
  if (platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_ACTIVATE_SCRIPT, 'utf16le').toString('base64')
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded,
      ],
    }
  }
  return null
}
