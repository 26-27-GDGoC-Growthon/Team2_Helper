#!/usr/bin/env bash
# macOS 서명 + 공증 빌드. 인증서와 공증 키가 갖춰졌을 때만 실행하고, 빠진 것이 있으면 무엇이 필요한지 알려 준 뒤 빌드하지 않는다.
# 비밀번호·키는 파일에 적지 않고 이 셸의 환경 변수로만 넣는다(README "서명·공증 배포" 참고).
set -euo pipefail
cd "$(dirname "$0")/.."

missing=()

# 1) Developer ID Application 인증서: CSC_NAME으로 이름을 주거나, 키체인에 하나만 있으면 자동으로 찾는다.
IDENTITY="${CSC_NAME:-}"
if [ -z "$IDENTITY" ]; then
  found=$(security find-identity -v -p codesigning 2>/dev/null | grep "Developer ID Application" | sed -E 's/.*"(.*)".*/\1/' | sort -u || true)
  count=$(printf '%s\n' "$found" | grep -c . || true)
  if [ "$count" = "1" ]; then IDENTITY="$found"
  elif [ "$count" = "0" ]; then missing+=("Developer ID Application 인증서(키체인에 없음). Apple Developer 사이트에서 발급해 키체인에 설치하세요")
  else missing+=("Developer ID Application 인증서가 여러 개예요. CSC_NAME=\"Developer ID Application: 이름 (TEAMID)\" 로 지정하세요")
  fi
fi

# 2) 공증 자격 증명(셋 중 하나): API 키 / Apple ID + 앱 암호 + 팀 ID / 키체인 프로필
if   [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; then mode="API 키"
elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then mode="Apple ID + 앱 암호"
elif [ -n "${APPLE_KEYCHAIN:-}" ] && [ -n "${APPLE_KEYCHAIN_PROFILE:-}" ]; then mode="키체인 프로필"
else missing+=("공증 자격 증명: APPLE_API_KEY(.p8 경로)+APPLE_API_KEY_ID+APPLE_API_ISSUER, 또는 APPLE_ID+APPLE_APP_SPECIFIC_PASSWORD+APPLE_TEAM_ID")
fi

if [ "${#missing[@]}" -gt 0 ]; then
  echo "서명·공증 빌드를 시작할 수 없어요. 아래가 필요해요:" >&2
  for m in "${missing[@]}"; do echo "  - $m" >&2; done
  echo "서명 없이 빌드하려면 'npm run dist:release'를 쓰세요(경고가 뜨는 배포용)." >&2
  exit 1
fi

echo "서명: $IDENTITY"
echo "공증: $mode"

export HELPER_DEFAULT_SERVER_URL="${HELPER_DEFAULT_SERVER_URL:-http://134.185.103.190:3000}"
export HELPER_DEFAULT_WEB_URL="${HELPER_DEFAULT_WEB_URL:-https://gonggwasa.vercel.app}"
npm run build

# 설정 파일의 ad-hoc 서명(identity '-')을 Developer ID로 덮어쓰고, 하드닝 런타임 + 권한 + 공증을 켠다.
npx electron-builder --mac dmg --arm64 --x64 \
  -c.mac.identity="${IDENTITY#Developer ID Application: }" \
  -c.mac.hardenedRuntime=true \
  -c.mac.gatekeeperAssess=false \
  -c.mac.entitlements=resources/entitlements.mac.plist \
  -c.mac.entitlementsInherit=resources/entitlements.mac.plist \
  -c.mac.notarize=true

echo
echo "검증(arm64 앱):"
APP="dist/mac-arm64/GonggwasaHelper.app"
codesign --verify --deep --strict --verbose=2 "$APP" 2>&1 | tail -2
spctl -a -vvv -t exec "$APP" 2>&1 | head -3
xcrun stapler validate "$APP" 2>&1 | tail -1
