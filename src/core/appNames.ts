/**
 * 운영체제가 알려 주는 프로그램 정보를 표시 이름으로 맞춘다.
 * 활동 기록과 AI 판단에 쓰는 이름은 "VS Code", "Chrome"처럼 하나로 모여야 하는데, OS는 "Code", "Google Chrome",
 * 한국어 OS에서는 "터미널"처럼 제각각으로 알려 주기 때문이다. 목록에 없으면 OS가 준 이름을 그대로 쓴다.
 */
const BY_ID: Record<string, string> = {
  // macOS 번들 ID
  'com.microsoft.vscode': 'VS Code',
  'com.microsoft.vscodeinsiders': 'VS Code',
  'com.visualstudio.code.oss': 'VS Code',
  'com.google.chrome': 'Chrome',
  'com.google.chrome.canary': 'Chrome',
  'com.apple.terminal': 'Terminal',
  'com.googlecode.iterm2': 'Terminal',
  'com.jetbrains.intellij': 'IntelliJ IDEA',
  'com.jetbrains.intellij.ce': 'IntelliJ IDEA',
  'com.valvesoftware.steam.helper': 'Steam',
  'com.valvesoftware.steam': 'Steam',
  'com.hnc.hwp': '한글',
  'com.hancom.office.hwp12.mac.general': '한글',
  'com.microsoft.word': 'Microsoft Word',
  'com.kakao.kakaotalkmac': '카카오톡',
  'com.discordapp.discord': 'Discord',
  'notion.id': 'Notion',
  'us.zoom.xos': 'Zoom',
  'com.apple.preview': 'PDF Reader',
  'com.amazon.kindle': 'Kindle',
  'net.ankiweb.dtop': 'Anki',
  // Windows 실행 파일(소문자)
  'code.exe': 'VS Code',
  'chrome.exe': 'Chrome',
  'idea64.exe': 'IntelliJ IDEA',
  'idea.exe': 'IntelliJ IDEA',
  'windowsterminal.exe': 'Terminal',
  'cmd.exe': 'Terminal',
  'powershell.exe': 'Terminal',
  'pwsh.exe': 'Terminal',
  'steam.exe': 'Steam',
  'steamwebhelper.exe': 'Steam',
  'hwp.exe': '한글',
  'winword.exe': 'Microsoft Word',
  'kakaotalk.exe': '카카오톡',
  'discord.exe': 'Discord',
  'notion.exe': 'Notion',
  'zoom.exe': 'Zoom',
  'anki.exe': 'Anki',
  'acrord32.exe': 'PDF Reader',
  'acrobat.exe': 'PDF Reader',
}

export function canonicalAppName(appId: string, rawName: string): string {
  const mapped = BY_ID[appId.trim().toLowerCase()]
  if (mapped) return mapped
  const name = rawName.trim()
  // "Foo.exe" 같은 확장자는 표시 이름에서 뺀다.
  return name.replace(/\.exe$/i, '') || appId
}

/** 이름 비교용 키: 소문자로 바꾸고 공백을 없앤다(대소문자·공백 무시). */
export const ruleKey = (name: string): string => name.toLowerCase().replace(/\s+/g, '')
