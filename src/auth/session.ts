import { create } from 'zustand';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage, isApiError } from '@/api/errors';
import { queryClient } from '@/api/query';
import { getSettings, useSettings, type SessionMode } from '@/api/settings';
import type { AppCapabilityResponseDto, AppMeResponseDto } from '@/api/generated/app/types';
import type { LoginResponseDto } from '@/api/generated/auth/types';
import { asText } from '@/lib/nullable';

/**
 * 会话层：登录、续登、退出，以及「我是谁 / 我能做什么」。
 *
 * - access token 只放内存（authBridge）；H5 会话的续登凭证在 HttpOnly Cookie 里，前端碰不到。
 * - Token 会话（JSON 登录客户端）的 refresh token 存 localStorage，仅在 sessionMode = token 时使用。
 * - 同一浏览器的登录 / 续登 / 退出用同一个 Web Lock 跨标签串行，避免并发轮换互相踢下线。
 * - access 失效（401 + 40100）由传输层回调 refresh()；refresh 失效（10007）在这里清登录态。
 */

export type SessionStatus = 'booting' | 'anonymous' | 'authenticated';

const TOKEN_STORE_KEY = 'srvf.auth.token';
const LOCK_NAME = 'srvf.auth';
const CHANNEL_NAME = 'srvf.auth';

interface StoredRefresh {
  refreshToken: string;
  refreshExpiresAt: string;
}

interface SessionState {
  status: SessionStatus;
  me: AppMeResponseDto | null;
  capabilities: AppCapabilityResponseDto | null;
  /** access 到期时间（epoch ms），仅用于安排提前续登。 */
  expiresAt: number | null;
  /** 本次登录时间；续登恢复的会话为 null。 */
  loginAt: string | null;
  /** 启动时遇到的网络错误（可选提示）。 */
  bootError: string | null;
  boot: () => Promise<void>;
  reloadIdentity: () => Promise<void>;
  loginWithPassword: (username: string, password: string) => Promise<void>;
  loginWithSms: (phone: string, code: string) => Promise<void>;
  loginWithWechat: (code: string) => Promise<{ bindingRequired: boolean }>;
  loginWithWecom: (
    code: string,
    state: string,
  ) => Promise<{ returnPath: string; bindingRequired: boolean; bindingTicket: string | null }>;
  /** 绑定成功后的会话：后端直接返回 Token 会话，前端接管并完成登录。 */
  adoptSession: (session: LoginResponseDto) => Promise<void>;
  /** 退出当前设备。返回服务端是否确认退出（网络失败时本地已退出）。 */
  logout: () => Promise<boolean>;
  /** 退出全部设备（仅 Token 会话；H5 会话退化为退出当前续登 family）。 */
  logoutAll: () => Promise<number>;
  /** 本地清登录态，不调用服务端（切换数据源 / 会话方式时使用）。 */
  reset: () => void;
}

function readStoredRefresh(): StoredRefresh | null {
  try {
    const raw = localStorage.getItem(TOKEN_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRefresh>;
    return typeof parsed.refreshToken === 'string'
      ? { refreshToken: parsed.refreshToken, refreshExpiresAt: parsed.refreshExpiresAt ?? '' }
      : null;
  } catch {
    return null;
  }
}

function writeStoredRefresh(value: StoredRefresh | null): void {
  try {
    if (value) localStorage.setItem(TOKEN_STORE_KEY, JSON.stringify(value));
    else localStorage.removeItem(TOKEN_STORE_KEY);
  } catch {
    /* 存储不可用：Token 会话在刷新时自然失效 */
  }
}

/** 后端时长串（"15m" / "900s" / "1h"）→ 秒。 */
export function parseDuration(text: unknown, fallbackSeconds = 900): number {
  if (typeof text === 'number' && Number.isFinite(text)) return text;
  if (typeof text !== 'string') return fallbackSeconds;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(text.trim());
  if (!match) return fallbackSeconds;
  const factor = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 }[(match[2] ?? 's').toLowerCase()] ?? 1;
  return Number(match[1]) * factor;
}

let sessionKind: SessionMode = getSettings().sessionMode;
let refreshInFlight: Promise<boolean> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let booted = false;

export const useSession = create<SessionState>()(() => ({
  status: 'booting',
  me: null,
  capabilities: null,
  expiresAt: null,
  loginAt: null,
  bootError: null,
  boot: async () => undefined,
  reloadIdentity: async () => undefined,
  loginWithPassword: async () => undefined,
  loginWithSms: async () => undefined,
  loginWithWechat: async () => ({ bindingRequired: false }),
  loginWithWecom: async () => ({ returnPath: '/', bindingRequired: false, bindingTicket: null }),
  adoptSession: async () => undefined,
  logout: async () => false,
  logoutAll: async () => 0,
  reset: () => undefined,
}));

// ───────────────────────── 跨标签同步 ─────────────────────────

type AuthMessage = { type: 'login' } | { type: 'logout' };

let channel: BroadcastChannel | null = null;

function broadcast(message: AuthMessage): void {
  try {
    channel?.postMessage(message);
  } catch {
    /* 不支持或已关闭 */
  }
}

async function withLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined;
  // Web Locks 的 request 会把回调返回的 Promise 再包一层，这里 await 摊平。
  return locks ? await locks.request(LOCK_NAME, { mode: 'exclusive' }, run) : run();
}

// ───────────────────────── 本地登录态 ─────────────────────────

function clearTimer(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

function clearLocal(): void {
  clearTimer();
  authBridge.setAccess(null);
  writeStoredRefresh(null);
}

function toAnonymous(bootError: string | null = null): void {
  useSession.setState({
    status: 'anonymous',
    me: null,
    capabilities: null,
    expiresAt: null,
    loginAt: null,
    bootError,
  });
  queryClient.clear();
}

function adoptAccess(token: string, expiresIn: unknown): void {
  authBridge.setAccess(token);
  const seconds = parseDuration(expiresIn);
  const expiresAt = Date.now() + seconds * 1000;
  useSession.setState({ expiresAt });
  clearTimer();
  // 提前一分钟续登；太短的令牌至少留 5 秒。
  const delay = Math.max(5_000, (seconds - 60) * 1000);
  refreshTimer = setTimeout(() => {
    void refreshSession().catch(() => {
      // 网络抖动：稍后重试，不清登录态。
      refreshTimer = setTimeout(() => void refreshSession().catch(() => undefined), 30_000);
    });
  }, delay);
}

async function doRefresh(): Promise<boolean> {
  try {
    if (sessionKind === 'h5') {
      const { data } = await api.auth.AuthControllerRefreshH5();
      adoptAccess(data.accessToken, data.expiresIn);
    } else {
      const stored = readStoredRefresh();
      if (!stored) return false;
      const { data } = await api.auth.AuthControllerRefresh({ refreshToken: stored.refreshToken });
      writeStoredRefresh({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
      adoptAccess(data.accessToken, data.expiresIn);
    }
    return true;
  } catch (error) {
    if (isApiError(error) && error.status === 401) {
      // 10007：续登凭证失效，服务端已清 Cookie / 撤销 family。
      clearLocal();
      toAnonymous();
      broadcast({ type: 'logout' });
      return false;
    }
    throw error;
  }
}

/** 单飞 + 跨标签串行的续登。成功返回 true；凭证失效返回 false（已清登录态）；网络错误抛出。 */
export function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = withLock(doRefresh).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function loadIdentity(loginAt: string | null): Promise<void> {
  const [me, capabilities] = await Promise.all([
    api.app.AppMeControllerGetMe(),
    api.app.AppMeControllerGetMeCapabilities(),
  ]);
  useSession.setState({
    status: 'authenticated',
    me: me.data,
    capabilities: capabilities.data,
    loginAt,
    bootError: null,
  });
}

async function completeLogin(): Promise<void> {
  try {
    await loadIdentity(new Date().toISOString());
  } catch (error) {
    clearLocal();
    toAnonymous();
    throw error;
  }
  broadcast({ type: 'login' });
}

// ───────────────────────── 对外动作 ─────────────────────────

useSession.setState({
  boot: async () => {
    if (booted) return;
    booted = true;
    useSession.setState({ status: 'booting', bootError: null });
    sessionKind = getSettings().sessionMode;
    try {
      if (sessionKind === 'token' && !readStoredRefresh()) {
        toAnonymous();
        return;
      }
      const ok = await refreshSession();
      if (!ok) {
        toAnonymous();
        return;
      }
      await loadIdentity(null);
    } catch (error) {
      clearLocal();
      toAnonymous(errorMessage(error));
    }
  },

  reloadIdentity: async () => {
    if (useSession.getState().status !== 'authenticated') return;
    await loadIdentity(useSession.getState().loginAt);
  },

  loginWithPassword: async (username, password) => {
    await withLock(async () => {
      sessionKind = getSettings().sessionMode;
      if (sessionKind === 'h5') {
        const { data } = await api.auth.AuthControllerLoginH5({ username, password });
        adoptAccess(data.accessToken, data.expiresIn);
      } else {
        const { data } = await api.auth.AuthControllerLogin({ username, password });
        writeStoredRefresh({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
        adoptAccess(data.accessToken, data.expiresIn);
      }
    });
    await completeLogin();
  },

  loginWithSms: async (phone, code) => {
    // 短信登录只有 JSON 客户端链；H5 会话模式下登录页不提供此入口。
    await withLock(async () => {
      sessionKind = 'token';
      const { data } = await api.auth.AuthControllerLoginBySms({ phone, code });
      writeStoredRefresh({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
      adoptAccess(data.accessToken, data.expiresIn);
    });
    await completeLogin();
  },

  loginWithWechat: async (code) => {
    const { data } = await withLock(async () => {
      sessionKind = 'token';
      const response = await api.auth.AuthControllerLoginByWechat({ code });
      writeStoredRefresh({
        refreshToken: response.data.session.refreshToken,
        refreshExpiresAt: response.data.session.refreshExpiresAt,
      });
      adoptAccess(response.data.session.accessToken, response.data.session.expiresIn);
      return response;
    });
    if (!data.bindingRequired) await completeLogin();
    return { bindingRequired: data.bindingRequired };
  },

  loginWithWecom: async (code, state) => {
    const { data } = await withLock(async () => {
      sessionKind = getSettings().sessionMode;
      if (sessionKind === 'h5') {
        const response = await api.auth.AuthControllerLoginH5ByWecom({ code, state });
        adoptAccess(response.data.session.accessToken, response.data.session.expiresIn);
        return response;
      }
      const response = await api.auth.AuthControllerLoginByWecom({ code, state });
      writeStoredRefresh({
        refreshToken: response.data.session.refreshToken,
        refreshExpiresAt: response.data.session.refreshExpiresAt,
      });
      adoptAccess(response.data.session.accessToken, response.data.session.expiresIn);
      return response;
    });
    if (!data.bindingRequired) await completeLogin();
    return {
      returnPath: data.returnPath || '/',
      bindingRequired: data.bindingRequired,
      bindingTicket: 'bindingTicket' in data ? asText(data.bindingTicket) : null,
    };
  },

  adoptSession: async (session) => {
    // 绑定接口返回的就是一次完整的 Token 登录：换掉此前的「待绑定」会话。
    await withLock(async () => {
      sessionKind = 'token';
      writeStoredRefresh({ refreshToken: session.refreshToken, refreshExpiresAt: session.refreshExpiresAt });
      adoptAccess(session.accessToken, session.expiresIn);
    });
    await completeLogin();
  },

  logout: async () => {
    const kind = sessionKind;
    const stored = kind === 'token' ? readStoredRefresh() : null;
    clearLocal();
    toAnonymous();
    broadcast({ type: 'logout' });
    try {
      if (kind === 'h5') await api.auth.AuthControllerLogoutH5();
      else if (stored) await api.auth.AuthControllerLogout({ refreshToken: stored.refreshToken });
      return true;
    } catch {
      // 网络错误或 5xx 不代表服务端已退出；本地已退出。
      return false;
    }
  },

  logoutAll: async () => {
    if (sessionKind !== 'token') {
      await useSession.getState().logout();
      return 0;
    }
    const { data } = await api.auth.AuthControllerLogoutAll();
    clearLocal();
    toAnonymous();
    broadcast({ type: 'logout' });
    return data.revokedCount;
  },

  reset: () => {
    clearLocal();
    sessionKind = getSettings().sessionMode;
    toAnonymous();
  },
});

// 传输层回调：access 失效时续登；续登也失败时回到登录页。
authBridge.setRefreshHandler(() => refreshSession());
authBridge.setUnauthorizedHandler(() => {
  clearLocal();
  toAnonymous();
  broadcast({ type: 'logout' });
});

// 数据源或会话方式变了：旧登录态作废。
useSettings.subscribe((state, previous) => {
  if (state.source !== previous.source || state.sessionMode !== previous.sessionMode) {
    useSession.getState().reset();
  }
});

// 跨标签：别处登录 → 本标签尝试恢复；别处退出 → 本标签同步退出。
if (typeof BroadcastChannel !== 'undefined') {
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<AuthMessage>) => {
      const message = event.data;
      if (message?.type === 'logout') {
        clearLocal();
        toAnonymous();
      } else if (message?.type === 'login' && useSession.getState().status !== 'authenticated') {
        booted = false;
        void useSession.getState().boot();
      }
    };
  } catch {
    channel = null;
  }
}

// ───────────────────────── 选择器 ─────────────────────────

export const useMe = () => useSession((state) => state.me);
export const useCapabilities = () => useSession((state) => state.capabilities);
export const useSessionStatus = () => useSession((state) => state.status);
/** 账号已登录但不能使用队员端（未关联队员 / 队员停用等）。 */
export const useAppAccessDenied = () => {
  const me = useMe();
  return !!me && !me.canUseApp;
};
export const isH5Session = () => sessionKind === 'h5';
