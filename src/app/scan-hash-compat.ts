/** 仅修复扫码引用中的编码分隔符；不解码其他路由或引用内容。 */
export function normalizeEncodedScanHash(hash: string): string | null {
  const match = /^#\/attendance\/scan(?:%23|%2523)(v2\.[A-Za-z0-9_-]{8,64}\.[0-9a-z]{1,10}\.[A-Za-z0-9_-]{22})$/.exec(hash);
  return match ? `#/attendance/scan#${match[1]}` : null;
}

/** 在 HashRouter 读取地址前原位修复，避免凭证进入额外的历史记录。 */
export function restoreEncodedScanHash(base: string): void {
  // 直接打开预缓存的根 index.html 时也使用同一入口，保留业务片段。
  const rootIndex = base === '/' && window.location.pathname === '/index.html';
  if (!rootIndex && window.location.pathname !== base) return;
  const hash = normalizeEncodedScanHash(window.location.hash);
  if (!rootIndex && !hash) return;
  try {
    const search = rootIndex ? '' : window.location.search;
    window.history.replaceState(window.history.state, '', base + search + (hash ?? window.location.hash));
  } catch {
    // 浏览器不允许修改地址时保留原页面，不打印或外传引用。
  }
}
