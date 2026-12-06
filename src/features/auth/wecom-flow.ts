import { getSettings } from '@/api/settings';

type WecomIntent = 'login' | 'bind' | 'bind-self';
type WecomReturn = { intent: WecomIntent; code: string; state: string; returnTo: string };

const intentKey = 'srvf.app.wecom.intent';
const autoLoginKey = 'srvf.app.wecom.skip-auto-login';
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
  sessionStorage.setItem(intentKey, JSON.stringify({ intent, state, returnTo: safeWecomPath(returnTo) }));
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
    pending = { intent: intent.intent, code, state, returnTo: safeWecomPath(intent.returnTo) };
  } catch {
    // Missing browser state requires a new authorization attempt.
  }
}

export function takeWecomReturn(): WecomReturn | undefined {
  const result = pending;
  pending = undefined;
  return result;
}
