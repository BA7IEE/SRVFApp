import { getSettings } from '@/api/settings';

type WecomIntent = 'login' | 'bind' | 'bind-self';
type WecomReturn = { intent: WecomIntent; code: string; state: string; returnTo: string };

const intentKey = 'srvf.app.wecom.intent';
const autoLoginKey = 'srvf.app.wecom.skip-auto-login';
const scanReturnKey = 'srvf.app.wecom.scan-return';
let pending: WecomReturn | undefined;

export function safeWecomPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return '/';
  try {
    const base = 'https://srvf.invalid';
    const url = new URL(value, base);
    return url.origin === base ? url.pathname + url.search + url.hash : '/';
  } catch {
    return '/';
  }
}

/** 短码只保存在当前标签，绝不放入服务端 OAuth returnPath。 */
export function rememberWecomScanReturn(value: string): void {
  const path = safeWecomPath(value);
  const match = /^\/attendance\/scan#v2\.[A-Za-z0-9_-]{8,64}\.([0-9a-z]{1,10})\.[A-Za-z0-9_-]{22}$/.exec(path);
  if (!match) { clearWecomScanReturn(); return; }
  const expiry = Number.parseInt(match[1], 36) * 1000;
  if (!Number.isSafeInteger(expiry) || expiry <= Date.now()) { clearWecomScanReturn(); return; }
  try {
    sessionStorage.setItem(scanReturnKey, JSON.stringify({ path, expiresAt: Math.min(expiry, Date.now() + 15 * 60_000) }));
  } catch {
    // 无存储能力时仍允许手动重新扫码。
  }
}

export function readWecomScanReturn(): string | undefined {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(scanReturnKey) ?? 'null');
    if (!value || typeof value !== 'object') return undefined;
    const item = value as { path?: unknown; expiresAt?: unknown };
    if (typeof item.expiresAt !== 'number' || item.expiresAt <= Date.now() || typeof item.path !== 'string' ||
        !/^\/attendance\/scan#v2\.[A-Za-z0-9_-]{8,64}\.[0-9a-z]{1,10}\.[A-Za-z0-9_-]{22}$/.test(item.path)) {
      sessionStorage.removeItem(scanReturnKey);
      return undefined;
    }
    return safeWecomPath(item.path);
  } catch {
    return undefined;
  }
}

export function clearWecomScanReturn(): void {
  try { sessionStorage.removeItem(scanReturnKey); } catch { /* storage unavailable */ }
}

/** 临用时重新核对短码有效期，不复用页面渲染时的结果。 */
export function liveWecomReturn(value: unknown): string {
  const path = safeWecomPath(value);
  return wecomServerReturnPath(path) === '/attendance/scan'
    ? readWecomScanReturn() ?? '/attendance/scan'
    : path;
}

/** 退出时丢弃尚未完成的扫码回跳和企微授权上下文。 */
export function clearWecomAuthAttempt(): void {
  pending = undefined;
  clearWecomScanReturn();
  try { sessionStorage.removeItem(intentKey); } catch { /* storage unavailable */ }
}

/** 片段可能含短时扫码引用，只用不带片段的站内地址请求服务端。 */
export function wecomServerReturnPath(value: string): string {
  return safeWecomPath(value).split('#', 1)[0];
}

export function claimWecomAutoLogin(): boolean {
  if (!/\bwxwork\b/i.test(navigator.userAgent) || getSettings().source !== 'real') return false;
  try {
    if (sessionStorage.getItem(autoLoginKey)) return false;
    sessionStorage.setItem(autoLoginKey, '1');
    return true;
  } catch {
    return false;
  }
}

export function setWecomAutoLoginAllowed(allowed: boolean): void {
  if (!/\bwxwork\b/i.test(navigator.userAgent)) return;
  try {
    if (allowed) sessionStorage.removeItem(autoLoginKey);
    else sessionStorage.setItem(autoLoginKey, '1');
  } catch {
    // If storage is unavailable the user can sign in manually.
  }
}

export function openWecom(authorizeUrl: string, intent: WecomIntent, returnTo = '/'): void {
  const url = new URL(authorizeUrl);
  const state = url.searchParams.get('state');
  const mock = getSettings().source === 'mock';
  const validTarget = mock
    ? url.origin === location.origin &&
      (url.pathname.endsWith('/auth/wecom/callback') || url.hash.startsWith('#/auth/wecom/callback?'))
    : url.origin === 'https://open.weixin.qq.com' && url.pathname === '/connect/oauth2/authorize';
  if (
    !validTarget || url.username || url.password || !state ||
    (mock ? state.length > 128 : !/^[a-f0-9]{64}$/.test(state))
  ) throw new Error('企业微信授权链接无效，请重试。');
  rememberWecomScanReturn(returnTo);
  const safeReturn = safeWecomPath(returnTo);
  const storedReturn = safeReturn.startsWith('/attendance/scan#v2.') ? '/attendance/scan' : safeReturn;
  sessionStorage.setItem(intentKey, JSON.stringify({ intent, state, returnTo: storedReturn }));
  location.assign(url.href);
}

// Capture before the router starts so one-time authorization values never enter its history state.
export function captureWecomReturn(): void {
  const url = new URL(location.href);
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const legacy = url.hash.startsWith('#/wecom-return?');
  const hashCallback = url.hash.startsWith('#/auth/wecom/callback?');
  if (!legacy && !hashCallback && url.pathname !== base + '/auth/wecom/callback') return;
  const params = legacy
    ? new URLSearchParams(url.hash.slice('#/wecom-return?'.length))
    : hashCallback
      ? new URLSearchParams(url.hash.slice('#/auth/wecom/callback?'.length))
      : url.searchParams;
  const codes = params.getAll('code');
  const states = params.getAll('state');
  const route = import.meta.env.VITE_HASH_ROUTER === 'true'
    ? base + '/#/auth/wecom/callback'
    : base + '/auth/wecom/callback';
  history.replaceState(history.state, '', route);
  try {
    const raw = sessionStorage.getItem(intentKey);
    sessionStorage.removeItem(intentKey);
    if (!raw || codes.length !== 1 || states.length !== 1) return;
    const intent = JSON.parse(raw) as { intent?: unknown; state?: unknown; returnTo?: unknown };
    const code = codes[0];
    const state = states[0];
    if (
      (intent.intent !== 'login' && intent.intent !== 'bind' && intent.intent !== 'bind-self') ||
      !code || code.length > 512 || !state || intent.state !== state
    ) return;
    const safeReturn = safeWecomPath(intent.returnTo);
    pending = { intent: intent.intent, code, state, returnTo: safeReturn === '/attendance/scan' ? readWecomScanReturn() ?? safeReturn : safeReturn };
  } catch {
    // Missing browser state requires a new authorization attempt.
  }
}

export function takeWecomReturn(): WecomReturn | undefined {
  const result = pending;
  pending = undefined;
  return result;
}
