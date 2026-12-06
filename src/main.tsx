import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/global.css';
import { App } from './app/App';

// Service Worker：壳资源预缓存，API 不缓存（见 vite.config.ts）。
// 直接注册构建产物 sw.js：workbox 已配置 skipWaiting + clientsClaim，新版本在下次打开时自动生效。
// 不用 virtual:pwa-register，是为了不引入 workbox-window 这个额外依赖。
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* 注册失败不影响使用：退化为普通网页 */
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
