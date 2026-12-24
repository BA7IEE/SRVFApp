import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/global.css';
import { App } from './app/App';

// Service Worker：壳资源预缓存，API 不缓存（见 vite.config.ts）。
// 直接注册构建产物 sw.js：workbox 已配置 skipWaiting + clientsClaim，新版本在下次打开时自动生效。
// 不用 virtual:pwa-register，是为了不引入 workbox-window 这个额外依赖。
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const workers = navigator.serviceWorker;
    void workers.register(`${import.meta.env.BASE_URL}sw.js`).then(async () => {
      // 直接打开新入口的用户也要收到旧作用域的退役脚本。不能更新其他应用的注册。
      if (import.meta.env.BASE_URL !== '/' || import.meta.env.VITE_HASH_ROUTER !== 'true') return;
      const legacy = new URL('/h5/srvfapp/', location.origin).href;
      const previous = await workers.getRegistration(legacy);
      if (previous?.scope === legacy && previous.active?.scriptURL === legacy + 'sw.js') {
        await previous.update();
      }
    }).catch(() => {
      /* 注册失败不影响使用：退化为普通网页 */
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
