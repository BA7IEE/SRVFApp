import { create } from 'zustand';
import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError } from '@/api/errors';
import { queryClient } from '@/api/query';
import { getSettings, useSettings, type SessionMode } from '@/api/settings';
import type { AppCapabilityResponseDto, AppMeResponseDto } from '@/api/generated/app/types';
import type { LoginResponseDto } from '@/api/generated/auth/types';
import { asText } from '@/lib/nullable';
import { clearWecomAuthAttempt, clearWecomScanReturn, setWecomAutoLoginAllowed } from '@/features/auth/wecom-flow';
import { onGenerationChanged, readGeneration, writeGeneration } from './generation';
import { advanceTokenScanGeneration, assertScanGeneration, readStoredTokenGeneration, tokenGenerationKey } from './scan-generation';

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
const LOCK_NAME = 'srvf:h5:session';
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
  bootRetryable: boolean;
  bootSyncBlocked: boolean;
  boot: () => Promise<void>;
  retryBoot: () => Promise<void>;
  reloadIdentity: () => Promise<void>;
  loginWithPassword: (username: string, password: string) => Promise<string | void>;
  loginWithSms: (phone: string, code: string) => Promise<string | void>;
  loginWithWechat: (code: string) => Promise<{ bindingRequired: boolean }>;
  loginWithWecom: (
    code: string,
    state: string,
    scanGeneration?: string,
    bindingOnly?: boolean,
  ) => Promise<{ returnPath: string; bindingRequired: boolean; bindingTicket: string | null; scanFragment?: string; completedScanGeneration?: string }>;
  /** 绑定成功后的会话：后端直接返回 Token 会话，前端接管并完成登录。 */
  adoptSession: (session: LoginResponseDto, expectedIdentityVersion?: number, scanGeneration?: string) => Promise<string | void>;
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

function storeTokenLogin(value: StoredRefresh): string | undefined {
  tokenIdentityGeneration = getSettings().source === 'real' ? advanceTokenScanGeneration() : undefined;
  writeStoredRefresh(value);
  return tokenIdentityGeneration;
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
let sessionSource = getSettings().source;
let refreshInFlight: Promise<boolean> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let booted = false;
let identityGeneration: string | undefined;
let tokenIdentityGeneration: string | undefined;
let refreshForbidden = false;
let localH5RefreshRejection = false;
let pendingIdentityRecovery: { accessToken: string; loginAt: string | null; expiresAt: number | null } | null = null;
function assertIdentityVersion(expected: number): void {
  if (authBridge.getIdentityVersion() !== expected) throw new IdentityChangedError();
}

function usesSharedGeneration(): boolean {
  return getSettings().source === 'real' && sessionKind === 'h5';
}

async function markGeneration(state: 'active' | 'closed'): Promise<string | undefined> {
  if (state === 'closed') authBridge.invalidateIdentity();
  if (!usesSharedGeneration()) return;
  const marker = state + ':' + crypto.randomUUID();
  await writeGeneration(marker);
  identityGeneration = state === 'active' ? marker : undefined;
  return marker;
}

export const useSession = create<SessionState>()(() => ({
  status: 'booting',
  me: null,
  capabilities: null,
  expiresAt: null,
  loginAt: null,
  bootError: null,
  bootRetryable: false,
  bootSyncBlocked: false,
  boot: async () => undefined,
  retryBoot: async () => undefined,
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

class StartupSyncTimeout extends Error {
  constructor() {
    super('登录同步等待超时。请关闭其他队员端页面，再点“恢复登录”。如果仍然卡住，请完全退出浏览器后重新打开。');
  }
}

async function withLock<T>(run: () => Promise<T>, limitStartupWait = false): Promise<T> {
  const locks = typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined;
  if (!locks && getSettings().source === 'real') throw new Error('当前浏览器无法同步登录状态，请更新浏览器后重试。');
  if (!locks) return run();
  if (!limitStartupWait) return await locks.request(LOCK_NAME, { mode: 'exclusive' }, run);

  // 只限制启动时的排队。拿到锁就停表，不能因续登响应慢而重复发送。
  const controller = new AbortController();
  const expired = new StartupSyncTimeout();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(expired);
      controller.abort();
    }, 8_000);
  });
  try {
    const pending = locks.request(LOCK_NAME, { mode: 'exclusive', signal: controller.signal }, async () => {
      clearTimeout(timer);
      // 部分浏览器可能忽略取消信号，此时过期的排队任务也不能补发。
      if (controller.signal.aborted) throw expired;
      return run();
    });
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────── 本地登录态 ─────────────────────────

function clearTimer(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

function clearAccessOnly(): void {
  authBridge.invalidateIdentity();
  clearTimer();
  authBridge.setAccess(null);
}

function clearLocal(): void {
  pendingIdentityRecovery = null;
  clearAccessOnly();
  if (sessionSource !== 'real' || ownsStoredToken()) {
    if (readStoredRefresh()) advanceTokenScanGeneration();
    writeStoredRefresh(null);
  }
  tokenIdentityGeneration = undefined;
}

function usesSharedToken(): boolean {
  return getSettings().source === 'real' && sessionKind === 'token';
}

function ownsStoredToken(): boolean {
  try {
    return tokenIdentityGeneration === readStoredTokenGeneration();
  } catch {
    return false;
  }
}

function assertTokenGeneration(): void {
  if (!usesSharedToken() || !tokenIdentityGeneration || tokenIdentityGeneration === 'token:unavailable' ||
      ownsStoredToken()) return;
  tokenIdentityGeneration = undefined;
  refreshForbidden = true;
  pendingIdentityRecovery = null;
  clearAccessOnly();
  toAnonymous();
  throw new IdentityChangedError();
}

function toAnonymous(bootError: string | null = null, bootRetryable = false, bootSyncBlocked = false): void {
  useSession.setState({
    status: 'anonymous',
    me: null,
    capabilities: null,
    expiresAt: null,
    loginAt: null,
    bootError,
    bootRetryable,
    bootSyncBlocked,
  });
  queryClient.clear();
}

function adoptAccess(token: string, expiresIn: unknown): void {
  refreshForbidden = false;
  localH5RefreshRejection = false;
  pendingIdentityRecovery = null;
  authBridge.setAccess(token);
  const seconds = parseDuration(expiresIn);
  const expiresAt = Date.now() + seconds * 1000;
  useSession.setState({ expiresAt });
  clearTimer();
  // 提前一分钟续登；太短的令牌至少留 5 秒。
  const delay = Math.max(5_000, (seconds - 60) * 1000);
  refreshTimer = setTimeout(() => {
    // 续登凭证可能已经轮换；未知结果不能自动重试旧凭证。
    void refreshSession().catch(() => undefined);
  }, delay);
}

function isKnownRefreshThrottle(error: unknown): boolean {
  return isApiError(error) && error.status === 429 && error.code === 42900 &&
    typeof error.data === 'object' && error.data !== null &&
    'code' in error.data && error.data.code === 42900;
}

async function doRefresh(version: number): Promise<boolean> {
  assertIdentityVersion(version);
  if (refreshForbidden) return false;
  let attempted = false;
  try {
    if (sessionKind === 'h5') {
      if (usesSharedGeneration()) {
        const marker = await readGeneration();
        assertIdentityVersion(version);
        if (marker.startsWith('closed:') || (identityGeneration && marker !== identityGeneration)) {
          clearLocal();
          toAnonymous();
          return false;
        }
        identityGeneration = marker;
      }
      attempted = true;
      const { data } = await api.auth.AuthControllerRefreshH5();
      assertIdentityVersion(version);
      if (!data || data.tokenType !== 'Bearer' || typeof data.accessToken !== 'string' || !data.accessToken)
        throw new Error('无法保持登录状态，请重新登录。');
      adoptAccess(data.accessToken, data.expiresIn);
      if (usesSharedGeneration() && !identityGeneration) {
        await markGeneration('active');
        assertIdentityVersion(version);
      }
    } else {
      // Read the shared marker only after obtaining the same lock used by login.
      if (usesSharedToken() && !tokenIdentityGeneration) tokenIdentityGeneration = readStoredTokenGeneration();
      assertTokenGeneration();
      const stored = readStoredRefresh();
      if (!stored) return false;
      attempted = true;
      const { data } = await api.auth.AuthControllerRefresh({ refreshToken: stored.refreshToken });
      assertIdentityVersion(version);
      assertTokenGeneration();
      writeStoredRefresh({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
      adoptAccess(data.accessToken, data.expiresIn);
    }
    return true;
  } catch (error) {
    if (authBridge.getIdentityVersion() !== version || error instanceof IdentityChangedError) throw new IdentityChangedError();
    // The backend throttle rejects before the refresh handler; it cannot have rotated the cookie.
    // Only trust the explicit business response, not an arbitrary gateway 429 body.
    if (isKnownRefreshThrottle(error)) throw error;
    if (sessionKind === 'h5' && isApiError(error) && error.status === 401 && error.code === 10007 &&
        typeof error.data === 'object' && error.data !== null && 'code' in error.data && error.data.code === 10007) {
      // 10007 同时覆盖缺 Cookie、过期、撤销和重放，不能推断其他标签的会话状态。
      // 不重放本标签的旧凭证，也不关闭共享代次或广播退出；成功的新登录会重置此标志。
      refreshForbidden = true;
      localH5RefreshRejection = true;
      pendingIdentityRecovery = null;
      identityGeneration = undefined;
      clearAccessOnly();
      toAnonymous();
      return false;
    }
    if (attempted) {
      // 响应丢失或格式异常时，不知道服务端是否已经轮换；同步关闭旧版和新版的会话代次。
      refreshForbidden = true;
      const closing = markGeneration('closed');
      const closingVersion = authBridge.getIdentityVersion();
      let superseded: boolean;
      try {
        await closing;
      } finally {
        superseded = authBridge.getIdentityVersion() !== closingVersion;
        if (!superseded) {
          clearLocal();
          setWecomAutoLoginAllowed(false);
          toAnonymous('登录状态无法确认，请重新登录。');
          broadcast({ type: 'logout' });
        }
      }
      if (superseded) throw new IdentityChangedError();
    }
    if (isApiError(error) && error.status === 401) {
      // 10007：续登凭证失效，服务端已清 Cookie / 撤销 family。
      clearLocal();
      toAnonymous();
      broadcast({ type: 'logout' });
      return false;
    }
    if (attempted) throw new Error('登录状态无法确认，请重新登录。', { cause: error });
    throw error;
  }
}

/** 单飞 + 跨标签串行的续登。成功返回 true；凭证失效返回 false（已清登录态）；网络错误抛出。 */
export function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    const version = authBridge.getIdentityVersion();
    const startingH5 = usesSharedGeneration() && useSession.getState().status === 'booting';
    refreshInFlight = withLock(() => doRefresh(version), startingH5).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function loadIdentity(loginAt: string | null): Promise<void> {
  const token = authBridge.getAccess();
  const version = authBridge.getIdentityVersion();
  const ensureCurrent = () => {
    if (!token || token !== authBridge.getAccess() || version !== authBridge.getIdentityVersion())
      throw new IdentityChangedError();
  };
  const [me, capabilities] = await Promise.all([
    api.app.AppMeControllerGetMe(),
    api.app.AppMeControllerGetMeCapabilities(),
  ]);
  ensureCurrent();
  await authBridge.validateIdentity();
  ensureCurrent();
  useSession.setState({
    status: 'authenticated',
    me: me.data,
    capabilities: capabilities.data,
    loginAt,
    bootError: null,
    bootRetryable: false,
    bootSyncBlocked: false,
  });
}

function canRetryIdentity(error: unknown): boolean {
  return isApiError(error) && (error.isNetwork || error.status === 429 || error.status >= 500);
}

function deferIdentityRecovery(error: unknown, loginAt: string | null, expectedToken: string | null, expectedVersion: number): boolean {
  const accessToken = authBridge.getAccess();
  if (!accessToken || accessToken !== expectedToken || authBridge.getIdentityVersion() !== expectedVersion || !canRetryIdentity(error)) return false;
  const expiresAt = pendingIdentityRecovery?.accessToken === accessToken
    ? pendingIdentityRecovery.expiresAt : useSession.getState().expiresAt;
  clearTimer();
  pendingIdentityRecovery = { accessToken, loginAt, expiresAt };
  toAnonymous('账号信息暂时读取失败，请稍后恢复登录。', true);
  return true;
}

async function completeLogin(): Promise<void> {
  const loginAt = new Date().toISOString();
  const token = authBridge.getAccess();
  const version = authBridge.getIdentityVersion();
  try {
    await loadIdentity(loginAt);
  } catch (error) {
    if (error instanceof IdentityChangedError || token !== authBridge.getAccess() || version !== authBridge.getIdentityVersion()) throw error;
    if (!deferIdentityRecovery(error, loginAt, token, version)) {
      clearLocal();
      toAnonymous();
    }
    throw error;
  }
  if (token !== authBridge.getAccess() || version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
  broadcast({ type: 'login' });
  setWecomAutoLoginAllowed(true);
}

// ───────────────────────── 对外动作 ─────────────────────────

useSession.setState({
  boot: async () => {
    if (booted) return;
    booted = true;
    useSession.setState({ status: 'booting', bootError: null, bootRetryable: false, bootSyncBlocked: false });
    sessionKind = getSettings().sessionMode;
    let refreshSucceeded = false;
    let token: string | null = null;
    let version = authBridge.getIdentityVersion();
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
      refreshSucceeded = true;
      token = authBridge.getAccess();
      version = authBridge.getIdentityVersion();
      await loadIdentity(null);
    } catch (error) {
      // A successful refresh has already rotated the credential. Retry only the read-only
      // identity requests; never replay that refresh or a one-time login authorization.
      if (error instanceof IdentityChangedError || (refreshSucceeded &&
          (token !== authBridge.getAccess() || version !== authBridge.getIdentityVersion()))) return;
      if (refreshSucceeded && deferIdentityRecovery(error, null, token, version)) return;
      if (error instanceof StartupSyncTimeout) {
        if (version !== authBridge.getIdentityVersion()) return;
        clearAccessOnly();
        toAnonymous(errorMessage(error), true, true);
        return;
      }
      const retryable = isKnownRefreshThrottle(error);
      if (retryable) clearAccessOnly();
      else clearLocal();
      toAnonymous(errorMessage(error), retryable);
    }
  },

  retryBoot: async () => {
    if (!useSession.getState().bootRetryable) return;
    const pending = pendingIdentityRecovery;
    if (pending) {
      if (authBridge.getAccess() !== pending.accessToken) {
        pendingIdentityRecovery = null;
        return;
      }
      useSession.setState({ status: 'booting', bootError: null, bootRetryable: false, bootSyncBlocked: false });
      const version = authBridge.getIdentityVersion();
      try {
        await authBridge.validateIdentity();
        await loadIdentity(pending.loginAt);
        if (pendingIdentityRecovery !== pending || authBridge.getAccess() !== pending.accessToken || version !== authBridge.getIdentityVersion()) return;
        if (pending.expiresAt !== null) adoptAccess(pending.accessToken, Math.max(0, (pending.expiresAt - Date.now()) / 1000));
        else pendingIdentityRecovery = null;
        if (pending.loginAt) {
          broadcast({ type: 'login' });
          setWecomAutoLoginAllowed(true);
        }
      } catch (error) {
        if (error instanceof IdentityChangedError || authBridge.getAccess() !== pending.accessToken || version !== authBridge.getIdentityVersion()) return;
        if (!deferIdentityRecovery(error, pending.loginAt, pending.accessToken, version)) {
          clearLocal();
          toAnonymous(errorMessage(error));
        }
      }
      return;
    }
    booted = false;
    await useSession.getState().boot();
  },

  reloadIdentity: async () => {
    if (useSession.getState().status !== 'authenticated') return;
    await loadIdentity(useSession.getState().loginAt);
  },

  loginWithPassword: async (username, password) => {
    authBridge.invalidateIdentity();
    let version = authBridge.getIdentityVersion();
    const tokenGeneration = await withLock(async () => {
      assertIdentityVersion(version);
      sessionKind = getSettings().sessionMode;
      if (sessionKind === 'h5') {
        const closing = markGeneration('closed');
        version = authBridge.getIdentityVersion();
        await closing;
        assertIdentityVersion(version);
        const { data } = await api.auth.AuthControllerLoginH5({ username, password });
        assertIdentityVersion(version);
        adoptAccess(data.accessToken, data.expiresIn);
        await markGeneration('active');
        assertIdentityVersion(version);
      } else {
        const { data } = await api.auth.AuthControllerLogin({ username, password });
        assertIdentityVersion(version);
        const marker = storeTokenLogin({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
        adoptAccess(data.accessToken, data.expiresIn);
        return marker;
      }
    });
    assertIdentityVersion(version);
    await completeLogin();
    return tokenGeneration;
  },

  loginWithSms: async (phone, code) => {
    authBridge.invalidateIdentity();
    let version = authBridge.getIdentityVersion();
    sessionKind = getSettings().sessionMode;
    const tokenGeneration = await withLock(async () => {
      assertIdentityVersion(version);
      if (sessionKind === 'h5') {
        const closing = markGeneration('closed');
        version = authBridge.getIdentityVersion();
        await closing;
        assertIdentityVersion(version);
        const { data } = await api.auth.AuthControllerLoginH5BySms({ phone, code });
        assertIdentityVersion(version);
        adoptAccess(data.accessToken, data.expiresIn);
        await markGeneration('active');
        assertIdentityVersion(version);
      } else {
        const { data } = await api.auth.AuthControllerLoginBySms({ phone, code });
        assertIdentityVersion(version);
        const marker = storeTokenLogin({ refreshToken: data.refreshToken, refreshExpiresAt: data.refreshExpiresAt });
        adoptAccess(data.accessToken, data.expiresIn);
        return marker;
      }
    });
    assertIdentityVersion(version);
    await completeLogin();
    return tokenGeneration;
  },

  loginWithWechat: async (code) => {
    authBridge.invalidateIdentity();
    let version = authBridge.getIdentityVersion();
    const { data } = await withLock(async () => {
      assertIdentityVersion(version);
      sessionKind = 'token';
      const response = await api.auth.AuthControllerLoginByWechat({ code });
      assertIdentityVersion(version);
      const { bindingRequired, session } = response.data;
      if (!session) {
        clearLocal();
        version = authBridge.getIdentityVersion();
        toAnonymous();
        if (!bindingRequired) throw new Error('微信登录未完成，请重试。');
        return response;
      }
      storeTokenLogin({
        refreshToken: session.refreshToken,
        refreshExpiresAt: session.refreshExpiresAt,
      });
      adoptAccess(session.accessToken, session.expiresIn);
      return response;
    });
    assertIdentityVersion(version);
    if (!data.bindingRequired) await completeLogin();
    return { bindingRequired: data.bindingRequired };
  },

  loginWithWecom: async (code, state, scanGeneration, bindingOnly) => {
    authBridge.invalidateIdentity();
    let version = authBridge.getIdentityVersion();
    let resultingGeneration = scanGeneration;
    const { data } = await withLock(async () => {
      assertIdentityVersion(version);
      sessionKind = getSettings().sessionMode;
      if (scanGeneration !== undefined) {
        await assertScanGeneration(scanGeneration);
        assertIdentityVersion(version);
      }
      if (sessionKind === 'h5') {
        const closing = markGeneration('closed');
        version = authBridge.getIdentityVersion();
        const closedGeneration = await closing;
        assertIdentityVersion(version);
        const response = await api.auth.AuthControllerLoginH5ByWecom({ code, state });
        assertIdentityVersion(version);
        if (scanGeneration !== undefined) resultingGeneration = closedGeneration;
        if (response.data.bindingRequired) return response;
        if (!response.data.session) throw new Error('企业微信登录未完成，请重试。');
        adoptAccess(response.data.session.accessToken, response.data.session.expiresIn);
        await markGeneration('active');
        if (scanGeneration !== undefined) resultingGeneration = identityGeneration;
        assertIdentityVersion(version);
        return response;
      }
      const response = await api.auth.AuthControllerLoginByWecom({ code, state });
      assertIdentityVersion(version);
      if (bindingOnly || response.data.bindingRequired || !response.data.session) return response;
      const marker = storeTokenLogin({
        refreshToken: response.data.session.refreshToken,
        refreshExpiresAt: response.data.session.refreshExpiresAt,
      });
      adoptAccess(response.data.session.accessToken, response.data.session.expiresIn);
      if (scanGeneration !== undefined) resultingGeneration = marker;
      return response;
    });
    assertIdentityVersion(version);
    if (!bindingOnly && !data.bindingRequired) await completeLogin();
    if (resultingGeneration !== undefined) await assertScanGeneration(resultingGeneration);
    assertIdentityVersion(version);
    return {
      returnPath: data.returnPath || '/',
      scanFragment: data.scanFragment,
      ...(resultingGeneration !== undefined && { completedScanGeneration: resultingGeneration }),
      bindingRequired: data.bindingRequired,
      bindingTicket: 'bindingTicket' in data ? asText(data.bindingTicket) : null,
    };
  },

  adoptSession: async (session, expectedIdentityVersion, scanGeneration) => {
    if (expectedIdentityVersion !== undefined && authBridge.getIdentityVersion() !== expectedIdentityVersion) throw new IdentityChangedError();
    const sharedAtStart = usesSharedGeneration();
    const generationAtStart = sharedAtStart ? await readGeneration() : undefined;
    if (expectedIdentityVersion !== undefined && authBridge.getIdentityVersion() !== expectedIdentityVersion) throw new IdentityChangedError();
    authBridge.invalidateIdentity();
    const adoptionVersion = authBridge.getIdentityVersion();
    // 绑定接口返回的就是一次完整的 Token 登录：换掉此前的「待绑定」会话。
    const adoptedGeneration = await withLock(async () => {
      if (sharedAtStart && await readGeneration() !== generationAtStart) throw new IdentityChangedError();
      if (scanGeneration !== undefined) await assertScanGeneration(scanGeneration);
      if (authBridge.getIdentityVersion() !== adoptionVersion) throw new IdentityChangedError();
      sessionKind = 'token';
      const marker = storeTokenLogin({ refreshToken: session.refreshToken, refreshExpiresAt: session.refreshExpiresAt });
      adoptAccess(session.accessToken, session.expiresIn);
      return marker;
    });
    if (authBridge.getIdentityVersion() !== adoptionVersion) throw new IdentityChangedError();
    await completeLogin();
    if (scanGeneration !== undefined) await assertScanGeneration(adoptedGeneration);
    assertIdentityVersion(adoptionVersion);
    return adoptedGeneration;
  },

  logout: async () => {
    clearWecomAuthAttempt();
    setWecomAutoLoginAllowed(false);
    authBridge.invalidateIdentity();
    let version = authBridge.getIdentityVersion();
    const kind = sessionKind;
    try {
      await withLock(async () => {
        assertIdentityVersion(version);
        if (kind === 'h5') {
          const marker = usesSharedGeneration() ? await readGeneration() : identityGeneration;
          assertIdentityVersion(version);
          if (identityGeneration && marker !== identityGeneration) return;
          const closing = markGeneration('closed');
          version = authBridge.getIdentityVersion();
          await closing;
          assertIdentityVersion(version);
          await api.auth.AuthControllerLogoutH5();
        } else {
          assertTokenGeneration();
          if (usesSharedToken() && refreshForbidden) throw new IdentityChangedError();
          const stored = readStoredRefresh();
          if (stored) await api.auth.AuthControllerLogout({ refreshToken: stored.refreshToken });
        }
      });
      return true;
    } catch {
      // 网络错误或 5xx 不代表服务端已退出；本地已退出。
      return false;
    } finally {
      if (authBridge.getIdentityVersion() === version) {
        clearLocal();
        identityGeneration = undefined;
        toAnonymous();
        broadcast({ type: 'logout' });
      }
    }
  },

  logoutAll: async () => {
    clearWecomAuthAttempt();
    if (sessionKind !== 'token') {
      const confirmed = await useSession.getState().logout();
      if (!confirmed) throw new Error('已退出本机，暂时无法确认其他设备的登录状态。');
      return 0;
    }
    authBridge.invalidateIdentity();
    const version = authBridge.getIdentityVersion();
    const { data } = await withLock(() => {
      assertIdentityVersion(version);
      assertTokenGeneration();
      return api.auth.AuthControllerLogoutAll();
    });
    if (authBridge.getIdentityVersion() === version) {
      clearLocal();
      toAnonymous();
      broadcast({ type: 'logout' });
    }
    return data.revokedCount;
  },

  reset: () => {
    clearWecomAuthAttempt();
    localH5RefreshRejection = false;
    clearLocal();
    identityGeneration = undefined;
    sessionKind = getSettings().sessionMode;
    sessionSource = getSettings().source;
    toAnonymous();
  },
});

// 传输层回调：access 失效时续登；续登也失败时回到登录页。
// Identity recovery is deliberately read-only: a 401 here requires a new login, not a
// second refresh that could rotate a credential while the recovery outcome is changing.
authBridge.setRefreshHandler(() => pendingIdentityRecovery ? Promise.resolve(false) : refreshSession());
authBridge.setUnauthorizedHandler(() => {
  // A known H5 refresh rejection has already cleared this tab. Concurrent callers may
  // each arrive here; keep this local until a new login adopts a fresh access token.
  if (localH5RefreshRejection) {
    pendingIdentityRecovery = null;
    clearAccessOnly();
    toAnonymous();
    return;
  }
  clearLocal();
  toAnonymous();
  broadcast({ type: 'logout' });
});

// 数据源或会话方式变了：旧登录态作废。
useSettings.subscribe((state, previous) => {
  if (state.source !== previous.source || state.sessionMode !== previous.sessionMode || state.baseUrl !== previous.baseUrl) {
    useSession.getState().reset();
  }
});

authBridge.setIdentityGuard(async () => {
  assertTokenGeneration();
  if (!usesSharedGeneration() || !identityGeneration || !authBridge.getAccess()) return;
  const expectedMarker = identityGeneration;
  const expectedVersion = authBridge.getIdentityVersion();
  const expectedToken = authBridge.getAccess();
  const marker = await readGeneration();
  if (expectedMarker !== identityGeneration || expectedVersion !== authBridge.getIdentityVersion() || expectedToken !== authBridge.getAccess())
    throw new IdentityChangedError();
  if (marker !== expectedMarker) {
    clearLocal();
    identityGeneration = undefined;
    toAnonymous();
    throw new IdentityChangedError();
  }
});
onGenerationChanged(() => {
  void authBridge.validateIdentity().catch(() => undefined);
});

window.addEventListener('storage', (event) => {
  if (event.key === tokenGenerationKey || event.key === null) {
    try { assertTokenGeneration(); } catch { /* A different session now owns the stored credential. */ }
  }
});

// 跨标签：已有身份的 Token 页独立退出，匿名页按现有流程恢复。
if (typeof BroadcastChannel !== 'undefined') {
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<AuthMessage>) => {
      const message = event.data;
      if (usesSharedToken() && (message?.type === 'logout' || tokenIdentityGeneration)) {
        void authBridge.validateIdentity().catch(() => undefined);
        return;
      }
      if (message?.type === 'logout') {
        clearWecomAuthAttempt();
        clearLocal();
        toAnonymous();
      } else if (message?.type === 'login' && useSession.getState().status !== 'authenticated') {
        clearWecomScanReturn();
        if (localH5RefreshRejection) {
          // 另一标签已建立新的会话，可在共享锁下尝试读取新的凭证。
          localH5RefreshRejection = false;
          refreshForbidden = false;
        }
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
