import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { parseFrontAsn, parseLsappinfo, parseWindowsLine } from '../core/detect'
import { cleanTitle } from '../core/site'
import { ChromeSiteReader } from './chromeSite'
import type { ActiveApplication, ActivityDetector, SiteReadStatus } from '../core/types'

const run = promisify(execFile)

/** Chrome 사이트 읽기 설정: 켜져 있는지, 사이트로 세지 않을 호스트(우리 서비스 주소). 설정이 바뀌어도 바로 따라가도록 매번 물어본다. */
export interface SiteOptions {
  enabled: () => boolean
  ignoreHosts: () => string[]
  /** 사용자가 제목 판단에 동의했는가(Windows 스크립트가 창 제목을 내보낼지의 기준). */
  readTitles?: () => boolean
  /** 지금 이 사이트의 페이지 제목을 읽어도 되는가: AI가 이름만으로는 알 수 없는 사이트라고 한 경우에만 true. 특정 사이트로 한정하지 않는다. */
  wantTitle?: (site: string) => boolean
}
const NO_SITES: SiteOptions = { enabled: () => false, ignoreHosts: () => [] }

/**
 * macOS: 내장 `lsappinfo`로 맨 앞 프로그램의 이름·번들 ID를 읽는다.
 * 접근성·화면 기록 권한이 필요 없고(창 제목은 읽지 않는다) 네이티브 모듈도 필요 없다.
 */
export class MacDetector implements ActivityDetector {
  /** Chrome의 현재 사이트 읽기: 일시적 실패에 오래 멈추지 않는다(chromeSite.ts). */
  private readonly reader: ChromeSiteReader
  siteReadStatus(): SiteReadStatus | null {
    return this.reader.siteReadStatus()
  }
  constructor(private readonly sites: SiteOptions = NO_SITES) {
    this.reader = new ChromeSiteReader({
      enabled: () => this.sites.enabled(),
      ignoreHosts: () => this.sites.ignoreHosts(),
      fetchUrl: async (bundleId) => {
        const { stdout } = await run(
          'osascript',
          [
            '-e',
            `tell application id "${bundleId}" to if (count of windows) > 0 then get URL of active tab of front window`,
          ],
          { timeout: 2000 },
        )
        return stdout
      },
    })
  }
  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  private titleCache: { at: number; key: string; value: string | undefined } | null = null

  /**
   * 동의한 경우에만, 그리고 AI가 이 사이트를 이름만으로는 알 수 없다고 한 경우에만 그 탭의 제목을 읽는다. 다른 사이트의 제목은 읽지 않는다.
   * 제목은 이 함수 밖에서 판단 요청에만 쓰이고 저장·로그되지 않는다.
   */
  private async readTitle(bundleId: string, site: string): Promise<string | undefined> {
    if (!this.sites.readTitles?.() || !this.sites.wantTitle?.(site)) return undefined
    const now = Date.now()
    const key = `${bundleId}|${site}`
    if (this.titleCache && this.titleCache.key === key && now - this.titleCache.at < 1500)
      return this.titleCache.value
    try {
      const { stdout } = await run(
        'osascript',
        [
          '-e',
          `tell application id "${bundleId}" to if (count of windows) > 0 then get title of active tab of front window`,
        ],
        { timeout: 2000 },
      )
      const value = cleanTitle(stdout, site) ?? undefined
      this.titleCache = { at: now, key, value }
      return value
    } catch {
      return undefined
    }
  }

  async getActiveApplication(): Promise<ActiveApplication | null> {
    try {
      const { stdout: front } = await run('lsappinfo', ['front'], {
        timeout: 3000,
      })
      const asn = parseFrontAsn(front)
      if (!asn) return null
      const { stdout } = await run(
        'lsappinfo',
        ['info', '-only', 'name', '-only', 'bundleid', '-only', 'pid', asn],
        {
          timeout: 3000,
        },
      )
      const app = parseLsappinfo(stdout, new Date().toISOString())
      if (!app) return app
      const r = await this.reader.read(app.appId)
      if (!r) return app
      const title = r.site ? await this.readTitle(app.appId, r.site) : undefined
      return {
        ...app,
        ...(r.site && { site: r.site }),
        ...(title ? { title } : {}),
        ...(r.own ? { ownSite: true } : {}),
      }
    } catch {
      return null
    }
  }
}

// Win32 API(GetForegroundWindow → GetWindowThreadProcessId → OpenProcess → QueryFullProcessImageName)를
// PowerShell의 Add-Type으로 호출하는 상주 스크립트. 1초마다 `pid<TAB>실행파일<TAB>파일설명` 한 줄을 내보낸다.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class GongFg {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder text, ref uint size);
  public static IntPtr Hwnd() { return GetForegroundWindow(); }
  public static string Title(IntPtr w) {
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(w, sb, 512);
    return sb.ToString().Replace("\t", " ").Replace("\r", " ").Replace("\n", " ");
  }
  public static string Query() {
    IntPtr w = GetForegroundWindow();
    if (w == IntPtr.Zero) return "";
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    if (pid == 0) return "";
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      StringBuilder sb = new StringBuilder(1024);
      uint size = 1024;
      if (!QueryFullProcessImageName(h, 0, sb, ref size)) return "";
      string path = sb.ToString();
      string exe = System.IO.Path.GetFileName(path);
      string desc = "";
      try { desc = FileVersionInfo.GetVersionInfo(path).FileDescription; } catch (Exception) {}
      return pid + "\t" + exe + "\t" + (desc == null ? "" : desc.Replace("\t", " "));
    } finally { CloseHandle(h); }
  }
}
'@
# Chrome 주소창의 도메인만 읽는다(경로·검색어는 이 스크립트 안에서 버린다). GONG_READ_SITE=1일 때만 동작한다.
$readSite = $env:GONG_READ_SITE -eq '1'
if ($readSite) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
}
# 제목 판단에 동의한 경우에만(GONG_READ_TITLE=1) Chrome의 창 제목을 함께 내보낸다. 어느 사이트의 제목을 쓸지는 Node 쪽이 정한다(애매하다고 판단된 사이트만).
$readTitle = $env:GONG_READ_TITLE -eq '1'
function Get-ChromeSite($hwnd) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $edit = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if (-not $edit) { return '' }
    $v = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
    if ($v -match '^(?:https?://)?([^/?#\s:@]+)') { return $matches[1] }
    return ''
  } catch { return '' }
}
while ($true) {
  $line = [GongFg]::Query()
  if ($readSite -and $line) {
    $parts = $line -split [char]9
    if ($parts.Length -ge 2 -and $parts[1] -ieq 'chrome.exe') {
      $hwnd = [GongFg]::Hwnd()
      $hostName = Get-ChromeSite $hwnd
      $line = $line + [char]9 + $hostName
      if ($readTitle) { $line = $line + [char]9 + [GongFg]::Title($hwnd) }
    }
  }
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1000
}
`

/** 잠금 화면 같은 시스템 창은 사용자의 활동이 아니다. */
const IGNORED_WINDOWS = new Set(['logonui.exe', 'lockapp.exe'])

/**
 * Windows: 상주 PowerShell(내장, 설치 불필요)이 Win32 API를 1초마다 호출한다. 호출 한 번마다 프로세스를 띄우지 않아 가볍고,
 * 네이티브 모듈을 컴파일할 필요가 없다. 프로세스가 죽으면 다시 띄운다.
 */
export class WindowsDetector implements ActivityDetector {
  private child: ChildProcessWithoutNullStreams | null = null
  private last: { line: string; at: number } | null = null
  private stopped = true
  private buffer = ''

  constructor(private readonly sites: SiteOptions = NO_SITES) {}

  /** Chrome 사이트 읽기 설정이 바뀌면 스크립트를 다시 띄워 반영한다. */
  private lastEnabled = false
  private lastReadTitle = false
  private readTitle(): boolean {
    return this.sites.enabled() && this.sites.readTitles?.() === true
  }
  applySettings(): void {
    const on = this.sites.enabled()
    if (on === this.lastEnabled && this.readTitle() === this.lastReadTitle) return
    this.child?.kill() // 종료되면 새 설정으로 다시 뜬다
  }

  async start(): Promise<void> {
    this.stopped = false
    this.spawnChild()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.child?.kill()
    this.child = null
  }

  async getActiveApplication(): Promise<ActiveApplication | null> {
    // 최근 5초 안에 받은 값만 믿는다(스크립트가 멈췄는데 예전 값을 계속 쓰지 않도록).
    if (!this.last || Date.now() - this.last.at > 5000) return null
    const app = parseWindowsLine(
      this.last.line,
      new Date(this.last.at).toISOString(),
      this.sites.ignoreHosts(),
    )
    if (!app || IGNORED_WINDOWS.has(app.appId)) return null
    // 제목은 AI가 애매하다고 한 사이트에서만 쓴다(그 밖의 제목은 여기서 바로 버린다).
    if (app.title && !(app.site && this.sites.wantTitle?.(app.site))) {
      const { title: _dropped, ...rest } = app
      return rest
    }
    return app
  }

  private spawnChild(): void {
    const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        env: {
          ...process.env,
          GONG_READ_SITE: this.sites.enabled() ? '1' : '0',
          GONG_READ_TITLE: this.readTitle() ? '1' : '0',
        },
      },
    )
    this.lastEnabled = this.sites.enabled()
    this.lastReadTitle = this.readTitle()
    this.child = child
    this.buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let i: number
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        this.last = { line: this.buffer.slice(0, i), at: Date.now() }
        this.buffer = this.buffer.slice(i + 1)
      }
    })
    child.on('error', () => undefined)
    child.on('exit', () => {
      this.child = null
      if (!this.stopped) setTimeout(() => !this.stopped && this.spawnChild(), 2000)
    })
  }
}

export function createDetector(
  platform: NodeJS.Platform = process.platform,
  sites: SiteOptions = NO_SITES,
): ActivityDetector | null {
  if (platform === 'darwin') return new MacDetector(sites)
  if (platform === 'win32') return new WindowsDetector(sites)
  return null
}
