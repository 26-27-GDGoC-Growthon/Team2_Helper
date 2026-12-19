// OS별 포커스 앱 감지. macOS는 lsappinfo, Windows는 상주 PowerShell로 Win32를 호출한다.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { parseFrontAsn, parseLsappinfo, parseWindowsLine } from '../core/detect'
import type { ActiveApplication, ActivityDetector } from '../core/types'

const run = promisify(execFile)

// macOS: 권한이 필요 없는 내장 명령만 쓴다(창 제목·화면은 읽지 않는다)
class MacDetector implements ActivityDetector {
    async start(): Promise<void> {
    // macOS는 상주 프로세스가 없어서 할 일이 없다
  }
  async stop(): Promise<void> {
    // macOS는 정리할 자원이 없다
  }

  async getActiveApplication(): Promise<ActiveApplication | null> {
    try {
      const { stdout: front } = await run('lsappinfo', ['front'], { timeout: 3000 })
      const asn = parseFrontAsn(front)
      if (!asn) return null
      const { stdout } = await run(
        'lsappinfo',
        ['info', '-only', 'name', '-only', 'bundleid', '-only', 'pid', asn],
        { timeout: 3000 }
      )
      return parseLsappinfo(stdout, new Date().toISOString())
    } catch {
      return null
    }
  }
}

// Windows: 1초마다 앞 창의 pid·실행파일·설명을 한 줄로 내보내는 상주 스크립트
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class Fg {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder sb, ref uint size);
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
      string desc = "";
      try { desc = FileVersionInfo.GetVersionInfo(path).FileDescription; } catch (Exception) {}
      return pid + "\t" + System.IO.Path.GetFileName(path) + "\t" + (desc == null ? "" : desc.Replace("\t", " "));
    } finally { CloseHandle(h); }
  }
}
'@
while ($true) {
  [Console]::Out.WriteLine([Fg]::Query())
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1000
}
`

// 잠금 화면은 사용자의 활동이 아니다
const IGNORED_WINDOWS = new Set(['logonui.exe', 'lockapp.exe'])

class WindowsDetector implements ActivityDetector {
  private child: ChildProcessWithoutNullStreams | null = null
  private stopped = true
  private buffer = ''
  private last: { line: string; at: number } | null = null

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
    // 스크립트가 멈췄는데 옛 값을 계속 쓰지 않도록 5초 안에 받은 값만 믿는다
    if (!this.last || Date.now() - this.last.at > 5000) return null
    const app = parseWindowsLine(this.last.line, new Date(this.last.at).toISOString())
    return app && !IGNORED_WINDOWS.has(app.appId) ? app : null
  }

  private spawnChild(): void {
    const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true }
    )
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
    // 스크립트가 죽으면 잠시 뒤 다시 띄운다
    child.on('exit', () => {
      this.child = null
      if (!this.stopped) {
        setTimeout(() => {
          if (!this.stopped) this.spawnChild()
        }, 2000)
      }
    })
  }
}

export function createDetector(
  platform: NodeJS.Platform = process.platform
): ActivityDetector | null {
  if (platform === 'darwin') return new MacDetector()
  if (platform === 'win32') return new WindowsDetector()
  return null
}
