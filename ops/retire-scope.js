// 只在退役入口原有的 sw.js 响应。不要更新其他应用或清理同源缓存。
const scope = self.registration.scope;
const origin = self.location.origin;
if (![origin + '/', origin + '/h5/srvfapp/'].includes(scope) || self.location.href !== scope + 'sw.js') {
  throw new Error('退役脚本的路径或作用域不匹配');
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      // 已打开的页面交给网络，不导航或刷新正在填写的表单。
      await self.clients.claim();
    } finally {
      await self.registration.unregister();
    }
  })());
});
