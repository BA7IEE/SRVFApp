/** 临时扫码凭证仅留在当前 JS 会话，不写 URL、路由状态或持久存储。 */
export type DirectScan = { activityId: string; sessionId: string; actionCode: 'check_in' | 'check_out'; token: string; userId: string; identityVersion: number; tokenGeneration?: string };
let pending: DirectScan | undefined;

export function setDirectScan(value: DirectScan): void {
  pending = value;
  setTimeout(() => { if (pending === value) pending = undefined; }, 60_000);
}
export function peekDirectScan(activityId: string): DirectScan | undefined {
  return pending?.activityId === activityId ? pending : undefined;
}
export function consumeDirectScan(value: DirectScan): boolean {
  if (pending !== value) return false;
  pending = undefined;
  return true;
}
export function clearDirectScan(): void { pending = undefined; }

/** 按当前实际部署路径重建签发 URL；服务端会再次验证域名、签名和有效期。 */
export function shortScanUrl(hash: string, origin = window.location.origin): string | null {
  if (!/^#v2\.[A-Za-z0-9_-]{8,64}\.[0-9a-z]{1,10}\.[A-Za-z0-9_-]{22}$/.test(hash)) return null;
  const base = new URL(import.meta.env.BASE_URL, origin).href;
  return `${base}${import.meta.env.VITE_HASH_ROUTER === 'true' ? '#/' : ''}attendance/scan${hash}`;
}

/** 页内相机和选图不经过网关。仅转换本站两个已知入口，原样保留签名片段。 */
export function normalizeScannedLink(text: string, origin = window.location.origin): string {
  if (import.meta.env.BASE_URL !== '/' || import.meta.env.VITE_HASH_ROUTER !== 'true') return text;
  for (const base of ['/', '/h5/srvfapp/']) {
    const prefix = origin + base + '#/attendance/scan';
    if (!text.startsWith(prefix)) continue;
    const fragment = text.slice(prefix.length).replace(/^%(?:25)?23/, '#');
    return shortScanUrl(fragment, origin) ?? text;
  }
  return text;
}
