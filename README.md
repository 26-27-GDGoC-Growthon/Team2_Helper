# 공과사 Helper

공부 중 **지금 맨 앞에 있는 프로그램의 이름과 사용 시간**을 감지해 서버로 보내는 데스크톱 앱입니다.
**Electron 한 코드베이스로 macOS와 Windows를 모두** 지원합니다(명세 3.3·8장).

## 두 OS를 지원하는 방법 (선택한 방식)

| 방식 | 장점 | 단점 |
|---|---|---|
| 앱 2개 (Swift + C#) | OS 통합이 가장 좋음 | 로직·화면·테스트를 두 번 만들고 맞춰야 함 |
| **Electron 1개 (선택)** | 로직·화면·트레이·테스트가 하나. OS마다 다른 코드는 "활성 프로그램 읽기" 한 곳뿐 | 용량이 큼(약 160~270MB) |
| Tauri(Rust) | 작음 | Rust 도구·크로스 컴파일 필요, 명세(React UI + Electron)와 다름 |
| Go 단일 바이너리 | 가벼움 | 트레이·UI 생태계가 빈약 |

핵심 설계는 **OS와 무관한 코어(`src/core`)와 OS별 감지기(`src/main/detector.ts`)를 나누는 것**입니다.
OS별 코드는 명세 8.4의 공통 인터페이스(`ActivityDetector`) 뒤에 숨어 있고, 네이티브 모듈을 쓰지 않아 한 대의 맥에서 두 OS용 패키지를 모두 만들 수 있습니다.

| | macOS | Windows |
|---|---|---|
| 활성 프로그램 | 내장 `lsappinfo`(번들 ID·이름) | 상주 PowerShell → Win32 `GetForegroundWindow` → `GetWindowThreadProcessId` → `OpenProcess` → `QueryFullProcessImageName` |
| 필요한 권한 | 없음(창 제목을 읽지 않으므로 접근성·화면 기록 권한 불필요). 단 Chrome 사이트 읽기를 켜 두면 처음 한 번 "Chrome을 제어해도 되나요?"(자동화 권한)를 묻는다 | 없음 |
| 식별자 | 번들 ID(`com.microsoft.VSCode`) | 실행 파일 이름(`code.exe`) — 경로는 수집하지 않음 |
| 트레이 | 메뉴 막대(템플릿 아이콘), 창을 닫으면 Dock에서도 숨김 | 알림 영역 |
| 설치본 | `.dmg`, `.zip` (arm64·x64) | NSIS 설치기 `.exe`, `.zip` (x64) |

## 동작

1. 웹의 **기기 연결** 화면에서 연결 코드를 만들고 Helper에 입력 → 기기 토큰을 받아 OS 키체인/DPAPI로 암호화해 저장(`safeStorage`).
2. 3초마다 진행 중인 공부 세션을 확인합니다. **세션이 진행 중일 때만** 1초마다 활성 프로그램을 봅니다(휴식·종료·자리 비움(5분)·화면 잠금/절전 중에는 멈춤). 입력이 30초 이상 없는 "가만히 보는 중"에는 딴짓 후보 프로그램도 공부로 기록합니다(딴짓이 아닌 것은 그대로).
3. 같은 프로그램을 쓰는 동안을 구간으로 묶고(최대 15초 단위로 끊어 보내 웹이 거의 실시간으로 봄), **AI 판단**으로 분류해 로컬 큐(`queue.json`)에 쌓은 뒤 전송합니다.
   - 프로그램 이름(브라우저는 사이트 도메인)과 공부 유형만 서버(`POST /api/program-judgements`)를 거쳐 AI에 보내 공부/딴짓/애매함을 받습니다. 같은 이름은 한 번만 묻고 결과를 `cache.json`에 남깁니다. 처음 보는 이름은 답이 올 때까지(1~2초) 판단을 보류하고, 판단하지 못한 경우(AI 실패·동의 없음)는 공부로 기록합니다. "확인 필요" 같은 중간 상태는 없습니다.
   - **이름만으로 알 수 없는 사이트**(예: YouTube 같은 영상 플랫폼, 커뮤니티, 검색 — 특정 사이트로 한정하지 않습니다)는 AI가 "애매함"과 함께 제목이 없을 때 쓸 기본값(공부/딴짓)을 돌려줍니다. 가입할 때 제목 판단에 동의했다면 그 사이트를 보는 동안 Chrome 탭의 제목을 읽어 서버(`POST /api/content-judgements`)로 보내 공부 목표와 관련 있으면 공부, 아니면 딴짓으로 기록합니다. 입력 없이 가만히 재생해도 제목 판단이 우선입니다. 동의하지 않았거나 제목을 읽지 못하면 기본값으로 기록합니다. 애매하지 않은 사이트·일반 프로그램의 제목은 읽지도 보내지도 않으며(macOS는 읽는 즉시 판단, Windows는 스크립트가 내보낸 제목을 애매한 사이트가 아니면 바로 버림), 제목은 메모리에만 두고 저장·로그하지 않습니다.
   - 프로그램 이름 판단에 동의하지 않은 사용자는 이름을 보내지 않고 모두 공부로 기록합니다. Helper 자신 → 기록 안 함.
   - 같은 `eventId`는 서버가 중복 저장하지 않아, 오프라인 재전송이 안전합니다. 겹침·끝난 세션 오류는 버리고, 네트워크·서버 오류는 남겨 두었다가 다시 보냅니다.
4. 딴짓 후보 프로그램을 기준 시간(웹 설정) 넘게 쓰면 **시스템 알림**을 띄웁니다(알림 실행 주체는 Helper — 명세 11장). 알림과 함께 **Chrome으로 공과사 공부 화면을 열어 앞으로 가져옵니다**(Helper 창의 "딴짓이 감지되면 Chrome을 앞으로 가져오기", 기본 켜짐; macOS `open -a "Google Chrome"`, Windows `start chrome`, Chrome이 없으면 기본 브라우저). 알림을 누르면 그 공부 세션의 웹 화면(`<웹 주소>/study/session/<id>`)이 열립니다. Helper 창의 **알림 테스트** 버튼으로 이 컴퓨터에서 알림이 실제로 표시되는지 미리 확인할 수 있고, 시스템이 거부하면(예: macOS 알림 권한 없음) 이유와 해결 방법을 알려 줍니다.
5. 30초마다 하트비트. 서버가 토큰을 거부(401: 웹에서 기기 해제)하면 토큰을 지우고 "다시 연결" 화면을 보여 줍니다.
6. 창을 닫아도 트레이에서 계속 실행됩니다. 종료 시에는 마지막 구간을 끝내고 남은 기록을 보냅니다. 중복 실행은 막습니다(단일 인스턴스).

수집하는 것은 **프로그램 이름과 사용 시간**입니다(화면·키 입력은 읽지 않음, 창 제목은 아래 동의한 경우의 지정 사이트만). 예외로 **Chrome이 맨 앞일 때 주소창의 사이트 이름(도메인만, 예: github.com)**을 읽어 그 사이트를 하나의 프로그램처럼 구분합니다. 경로·검색어는 읽는 즉시 버려 저장·전송하지 않으며(페이지 제목은 위 3번의 동의한 경우만 읽음), Helper 창의 "Chrome에서 보는 사이트 이름으로 딴짓 구분하기"로 끌 수 있습니다(기본 켜짐). macOS는 AppleScript로, Windows는 UI Automation(PowerShell)으로 읽습니다(Windows 미확인).

## 개발

```bash
cd helper
npm install
node node_modules/electron/install.js   # npm이 설치 스크립트를 막는 환경에서 Electron 바이너리 받기
npm run dev        # 개발 실행 (백엔드 8080, 웹 5173이 떠 있어야 연결 테스트 가능)
npm test           # 코어 단위 테스트(30개)
HELPER_E2E_URL=http://localhost:8080 npx vitest run e2e   # 실제 백엔드와의 통합 테스트
HELPER_SMOKE=1 npx electron-vite preview                  # 활성 프로그램을 한 번 읽어 출력
```

구조: `src/core`(OS 무관: 추적·큐·API·엔진) · `src/main`(Electron: 감지기·트레이·저장소·IPC) · `src/preload`(제한된 IPC) · `src/renderer`(React 화면).
보안: `contextIsolation` 사용, `nodeIntegration` 끔, 렌더러 샌드박스, CSP, IPC 입력 검증, 외부 페이지를 이 창에 열지 않음.

## 설치 파일 만들기

```bash
npm run dist:mac        # dist/*.dmg(Applications로 끌어다 놓는 설치 이미지) + *.zip
npm run dist:win        # dist/*.exe(더블클릭하면 설치·실행되는 원클릭 설치기) + *.zip
# Apple Silicon 맥에서 윈도우 설치기(NSIS)를 만들려면 Rosetta가 필요하다: softwareupdate --install-rosetta --agree-to-license
```

- **서명하지 않았습니다.** macOS는 임시(ad-hoc) 서명이라 내려받은 앱은 "손상됨/확인되지 않은 개발자" 경고가 뜹니다(우클릭 → 열기). 배포하려면 Apple Developer ID 서명·공증과 Windows 코드 서명 인증서가 필요합니다.
- 제품명(`productName`)을 `…Helper`로 끝내면 electron-builder가 맥 실행 파일 이름을 잘라 앱이 시작 직후 죽습니다. 그래서 제품명은 `GonggwasaHelper`이고 화면에 보이는 이름만 "공과사 Helper"입니다.

## 서명·공증 배포 (경고 없이 설치되게)
서명 없이 배포하면 macOS는 "확인되지 않은 개발자", Windows는 SmartScreen 경고가 뜹니다. 서명하면 다운로드한 파일을 열기만 해도 바로 실행됩니다.
서명 없는 빌드(`npm run dist:release`)는 그대로 쓸 수 있고, 아래는 인증서가 준비됐을 때만 씁니다. **인증서·키·비밀번호는 파일이나 대화에 적지 말고 터미널의 환경 변수로만 넣으세요.**

### macOS
1. **Apple Developer Program** 가입(연 99달러, developer.apple.com/programs).
2. **Developer ID Application 인증서**를 만들어 키체인에 설치합니다(Xcode ▸ Settings ▸ Accounts ▸ Manage Certificates ▸ + ▸ Developer ID Application).
3. **공증 자격 증명** 중 하나를 준비합니다(권장은 1번).
   - App Store Connect API 키(.p8): `APPLE_API_KEY=/경로/AuthKey_XXXX.p8` `APPLE_API_KEY_ID=...` `APPLE_API_ISSUER=...`
   - 또는 Apple ID + 앱 전용 암호: `APPLE_ID=...` `APPLE_APP_SPECIFIC_PASSWORD=...` `APPLE_TEAM_ID=...`
4. 빌드: `export ...`로 위 값을 넣은 같은 터미널에서 `npm run dist:mac:signed`
   - 인증서나 공증 정보가 빠져 있으면 무엇이 필요한지 알려 주고 **빌드를 시작하지 않습니다.**
   - 인증서가 키체인에 여러 개면 `CSC_NAME="Developer ID Application: 이름 (TEAMID)"`로 고르세요.
5. 끝나면 검증 결과가 출력됩니다. `spctl`에 `accepted` / `source=Notarized Developer ID`가 보이면 성공입니다.
6. 만든 dmg를 서버 `downloads` 폴더에 올리는 방법은 기존과 같습니다(`dist/GonggwasaHelper-<버전>-mac-<arch>.dmg`).

- 하드닝 런타임에서 Chrome 주소를 읽으려면 앱에 `com.apple.security.automation.apple-events` 권한이 있어야 해서 `resources/entitlements.mac.plist`에 넣어 두었습니다(시험 빌드로 앱에 들어가는 것까지 확인).
- 고정된 개발자 서명을 쓰면 **"Chrome 제어 허용"이 업데이트해도 유지됩니다**(서명 없는 빌드는 버전마다 풀릴 수 있음). 서명 방식이 바뀌는 첫 설치 때만 `tccutil reset AppleEvents com.gonggwasa.helper` 후 다시 허용하세요.
- 서명·공증된 빌드가 나오면 웹의 다운로드 안내(`/download`)에서 "개발자 서명이 없어 경고가 나올 수 있어요" 문구를 지우세요.

### Windows
- 코드 서명 인증서를 구하면(종류·가격·가능 여부는 구매 전에 확인) `WIN_CSC_LINK`(.pfx 파일 경로 또는 base64)과 `WIN_CSC_KEY_PASSWORD`를 환경 변수로 넣고 `npm run dist:release`를 실행하면 electron-builder가 설치 파일을 자동으로 서명합니다.
- 새 인증서는 처음에는 SmartScreen 경고가 남을 수 있고 다운로드가 쌓이면 줄어듭니다. 이 부분은 이번에 시험하지 못했습니다(인증서 없음).

## 알려진 한계
- **딴짓 흐름과 알림 정책**: 같은 딴짓의 반복은 하나의 흐름으로 묶어 알립니다(연속 30초에 최초 알림 1회, 이후 5분마다 목표 재안내, 쿨타임 5분은 세션 전체, 공부가 끼면 흐름이 나뉨). 자세한 내용은 `docs/DISTRACTION_EPISODES.md`.
- **Chrome 앞으로 가져오기**: 이미 열린 공과사 탭이 있으면 새 탭을 열지 않고 재사용합니다. macOS는 AppleScript로 공과사 탭을 찾아 그 탭을 공부 화면으로 이동시키고 창을 앞으로 가져옵니다(처음 한 번 macOS가 "Chrome을 제어해도 되나요?"를 묻고, 거부하면 새 탭 방식으로 돌아갑니다). Windows는 Chrome이 창 안의 다른 탭을 밖에서 고를 수 없게 해서, **제목에 "공과사"가 든 Chrome 창(그 창의 현재 탭)**일 때만 재사용하고 창을 앞으로 가져오기만 합니다(Windows 미확인, OS의 포그라운드 제한으로 작업 표시줄 깜빡임에 그칠 수 있음). 재사용할 수 없어도 **알림 때문에 새 탭·창을 자동으로 열지 않고** 알림만 띄웁니다(새로 여는 것은 사용자가 알림을 눌렀을 때뿐, 그때도 열려 있는 공과사 탭이 있으면 그 탭을 앞으로 가져옴).
- **알림은 OS 설정에 달려 있습니다.** macOS는 알림 권한이 필요하고(개발 실행은 "Electron"으로 표시, 이 맥에서는 권한이 없어 테스트가 거부로 나옴), 집중 모드/방해 금지가 켜져 있으면 숨겨집니다. 알림 버튼은 없습니다.
- **Windows 감지기는 실제 Windows에서 실행해 보지 못했습니다.** 파서와 엔진은 테스트했고 Windows용 패키지도 만들었지만, PowerShell/Win32 호출 자체는 Windows에서 확인이 필요합니다(`HELPER_SMOKE=1`로 확인 가능).
- Windows 스토어(UWP) 앱은 `ApplicationFrameHost.exe`로 보일 수 있습니다.
- 트레이 메뉴에 휴식/공부 종료가 없습니다. 기기 토큰으로는 세션을 바꿀 수 없게 막혀 있기 때문입니다(docs/HELPER.md 3장).
- 프로그램 이름 매핑(`src/core/appNames.ts`)은 자주 쓰는 프로그램만 들어 있습니다. 나머지는 OS가 준 이름을 그대로 씁니다.
- 세션이 끝난 뒤 최대 3초 사이의 기록은 서버가 거절해 잃을 수 있습니다.
