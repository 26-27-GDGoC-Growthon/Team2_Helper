import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'

export default defineConfig({
  // 빌드할 때 HELPER_DEFAULT_SERVER_URL / HELPER_DEFAULT_WEB_URL을 주면 설치본의 기본 서버·웹 주소가 된다(사용자는 앱에서 바꿀 수 있다).
  main: {
    define: {
      __DEFAULT_SERVER_URL__: JSON.stringify(
        process.env.HELPER_DEFAULT_SERVER_URL ?? 'http://localhost:8080',
      ),
      __DEFAULT_WEB_URL__: JSON.stringify(
        process.env.HELPER_DEFAULT_WEB_URL ?? 'http://localhost:5173',
      ),
    },
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts') } } },
  },
  preload: { build: { rollupOptions: { input: { index: resolve('src/preload/index.ts') } } } },
  renderer: {
    root: 'src/renderer',
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html') } } },
    plugins: [react()],
  },
})
