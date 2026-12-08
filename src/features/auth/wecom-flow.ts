import { authBridge } from '@/api/auth-bridge';
import { getSettings } from '@/api/settings';
import { matchesTokenScanGeneration, readTokenScanGeneration } from '@/auth/scan-generation';

type WecomIntent = 'login' | 'bind' | 'bind-self';
type WecomReturn = { intent: WecomIntent; code: string; state: string; returnTo: string; scanGeneration?: string };

const intentKey = 'srvf.app.wecom.intent';
const autoLoginKey = 'srvf.app.wecom.skip-auto-login';
const scanReturnKey = 'srvf.app.wecom.scan-return';
let pending: WecomReturn | undefined;
let scanReturn: { fragment: string; expiresAt: number; identityVersion?: number; tokenGeneration?: string } | undefined;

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

/** The pre-auth QR is held only by this document, never by the router or storage. */
export function rememberWecomScanReturn(value: string): void {
  clearWecomScanReturn();
  const path = safeWecomPath(value);
  const match = /^\/attendance\/scan(#v2\.[A-Za-z0-9_-]{8,64}\.([0-9a-z]{1,10})\.[A-Za-z0-9_-]{22})$/.exec(path);
  if (!match) return;
  const expiresAt = Math.min(Number.parseInt(match[2], 36) * 1000, Date.now() + 15 * 60_000);
  if (expiresAt <= Date.now()) return;
  const entry = { fragment: match[1], expiresAt };
  scanReturn = entry;
  setTimeout(() => { if (scanReturn === entry) scanReturn = undefined; }, expiresAt - Date.now());
}

function purgeLegacyScanReturn(): void {
  try { sessionStorage.removeItem(scanReturnKey); } catch { /* storage unavailable */ }
}

export function clearWecomScanReturn(): void {
  scanReturn = undefined;
  purgeLegacyScanReturn();
}

export function wecomAuthorizeBody(value: string): {
  callbackClient: 'srvf-app';
  returnPath: string;
  scanFragment?: string;
} {
  const returnPath = wecomServerReturnPath(value);
  const body = { callbackClient: 'srvf-app', returnPath } as const;
  const entry = scanReturn;
  return returnPath === '/attendance/scan' && entry && entry.identityVersion === undefined && entry.expiresAt > Date.now()
    ? { ...body, scanFragment: entry.fragment }
    : body;
}

/** Arm the return for the identity that just completed login; never navigate with the fragment. */
export function resumeWecomScan(value: string, generation?: string): string {
  const path = safeWecomPath(value);
  if (wecomServerReturnPath(path) !== '/attendance/scan') {
    clearWecomScanReturn();
    return path;
  }
  if (scanReturn && scanReturn.identityVersion === undefined) {
    try {
      scanReturn.tokenGeneration = generation?.startsWith('token:') ? generation : readTokenScanGeneration();
      scanReturn.identityVersion = authBridge.getIdentityVersion();
    } catch {
      clearWecomScanReturn();
    }
  }
  return '/attendance/scan';
}

export function takeWecomScanFragment(): { fragment: string; tokenGeneration?: string } | undefined {
  const entry = scanReturn;
  clearWecomScanReturn();
  return entry && entry.identityVersion === authBridge.getIdentityVersion() && entry.expiresAt > Date.now()
    && matchesTokenScanGeneration(entry.tokenGeneration)
    ? { fragment: entry.fragment, tokenGeneration: entry.tokenGeneration }
    : undefined;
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

export function openWecom(authorizeUrl: string, intent: WecomIntent, returnTo = '/', scanGeneration?: string): void {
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
  const safeReturn = safeWecomPath(returnTo);
  const storedReturn = wecomServerReturnPath(safeReturn) === '/attendance/scan' ? '/attendance/scan' : safeReturn;
  sessionStorage.setItem(intentKey, JSON.stringify({ intent, state, returnTo: storedReturn, scanGeneration }));
  clearWecomScanReturn();
  location.assign(url.href);
}

// Capture before the router starts so one-time authorization values never enter its history state.
export function captureWecomReturn(): void {
  purgeLegacyScanReturn();
  const url = new URL(location.href);
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const legacy = url.hash.startsWith('#/wecom-return?');
  const hashCallback = url.hash.startsWith('#/auth/wecom/callback?');
  if (!legacy && !hashCallback && url.pathname !== base + '/auth/wecom/callback') return;
  pending = undefined;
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
    clearWecomScanReturn();
    if (!raw || codes.length !== 1 || states.length !== 1) return;
    const intent = JSON.parse(raw) as { intent?: unknown; state?: unknown; returnTo?: unknown; scanGeneration?: unknown };
    const code = codes[0];
    const state = states[0];
    if (
      (intent.intent !== 'login' && intent.intent !== 'bind' && intent.intent !== 'bind-self') ||
      !code || code.length > 512 || !state || intent.state !== state
    ) return;
    const safeReturn = safeWecomPath(intent.returnTo);
    pending = {
      intent: intent.intent, code, state,
      returnTo: wecomServerReturnPath(safeReturn) === '/attendance/scan' ? '/attendance/scan' : safeReturn,
      scanGeneration: typeof intent.scanGeneration === 'string' ? intent.scanGeneration : undefined,
    };
  } catch {
    // Missing browser state requires a new authorization attempt.
  }
}

export function takeWecomReturn(): WecomReturn | undefined {
  const result = pending;
  pending = undefined;
  return result;
}
