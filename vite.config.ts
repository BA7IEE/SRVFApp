import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// 数据源默认值：mock（内置演示数据，开箱即用）｜real（真实后端）。
// 运行时仍可在「我的 → 设置」里切换；这里只是首次打开时的默认值。
//   pnpm dev          → mock
//   pnpm dev:real     → real，/api 代理到 VITE_API_PROXY_TARGET
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const proxyTarget = env.VITE_API_PROXY_TARGET;
  const base = env.VITE_APP_BASE || '/';
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base)) {
    throw new Error('VITE_APP_BASE 必须是以 / 开头和结尾的站内路径');
  }

  const rootHash = base === '/' && env.VITE_HASH_ROUTER === 'true';
  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['favicon.svg', 'logo.svg', 'apple-touch-icon.png'],
        manifest: {
          name: 'SRVF 队员端',
          short_name: 'SRVF',
          description: '深圳公益救援队数字化平台 · 队员移动端',
          lang: 'zh-CN',
          // 旧版未声明 id，安装时由 start_url 推导。保留安装身份，只迁移启动地址。
          ...(rootHash ? { id: '/h5/srvfapp/' } : {}),
          start_url: base,
          scope: base,
          display: 'standalone',
          orientation: 'portrait',
          theme_color: '#19478A',
          background_color: '#F3F4F6',
          categories: ['productivity', 'utilities'],
          icons: [
            { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
            { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
            {
              src: `${base}icons/maskable-512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // 只预缓存应用外壳与静态资源。接口响应永不进 Cache Storage：
          // 队员资料与结算数据不应留在共享设备上。
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          globIgnores: ['**/static/vditor-*/**'],
          navigateFallback: `${base}index.html`,
          // 根路径的 HashRouter 只接管入口，企微回调、历史链接和地图请求必须到网关。
          ...(rootHash
            ? { navigateFallbackAllowlist: [/^\/(?:index\.html)?(?:\?.*)?$/] }
            : {}),
          navigateFallbackDenylist: [/^\/api\//],
          // Workbox 按缓存名是否包含 scope 清理。根作用域会误中子应用。
          // 同一版本缓存中的过期条目仍由 precache 的 activate 正常更新。
          cleanupOutdatedCaches: !rootHash,
          clientsClaim: true,
          skipWaiting: true,
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        },
        devOptions: { enabled: false },
      }),
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: {
      port: 5173,
      proxy: proxyTarget ? { '/api': { target: proxyTarget, changeOrigin: true, secure: false } } : undefined,
    },
    preview: { port: 4173 },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
  };
});
