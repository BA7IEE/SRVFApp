import type { ApiEnvelope, FetchRequest } from './generated/shared/types';
import { ApiError } from './errors';
import { authBridge } from './auth-bridge';
import { getSettings } from './settings';
import { ScanIdentityChangedError } from '@/auth/scan-generation';
import type { mockForm, mockJson, mockSvg } from '@/mock/engine';

/**
 * 传输层：UI 与生成客户端只看这一层。
 * - json：走生成客户端的 Fetcher 约定，返回 `{ code, message, data }`，失败抛 ApiError。
 * - form：multipart 上传（头像、报名附件、CSV 导入），返回同样信封。
 * - svg ：受保护二维码的 SVG 文本（成员凭证、场次签到/签退码）。
 * 数据源在每次调用时读取设置，所以 Mock ↔ 真实可以即时切换。
 */
export interface Transport {
  json<T>(request: FetchRequest): Promise<ApiEnvelope<T>>;
  form<T>(path: string, form: FormData): Promise<ApiEnvelope<T>>;
  svg(path: string): Promise<string>;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, unknown>): string {
  const url = new URL(`${baseUrl}${path}`, window.location.origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) url.searchParams.append(key, String(item));
      }
    } else {
      url.searchParams.append(key, String(value));
    }
  }
  return url.toString();
}

interface SendInit {
  accept: string;
  body?: BodyInit;
  contentType?: string;
}

// 这些端点的 401 是凭证本身的问题，刷新只会死循环。
const NO_REFRESH =
  /^\/api\/auth\/v1\/(login|login-sms|login-sms\/send-code|login-wechat|login-wecom|login-wecom\/authorize|password-reset|password-reset\/send-code|wechat-bind|wechat-bind\/send-code|wecom-bind|wecom-bind\/send-code|refresh|h5\/)/;

// 取消信号通过同步上下文传给传输层：生成客户端会同步调用 fetcher，
// 所以 fetcher 必须在第一个 await 之前读走信号。
let pendingSignal: AbortSignal | null = null;
let pendingIdentityCheck: (() => boolean) | undefined;

/** Bind the originating scan identity to the actual send, including a 401 replay. */
export function withRequestIdentity<T>(check: (() => boolean) | undefined, run: () => Promise<T>): Promise<T> {
  const previous = pendingIdentityCheck;
  pendingIdentityCheck = check;
  try {
    return run();
  } finally {
    pendingIdentityCheck = previous;
  }
}

/** 给一次请求绑定取消信号（TanStack Query 的 queryFn signal）。 */
export function withSignal<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  if (!signal) return run();
  const previous = pendingSignal;
  pendingSignal = signal;
  try {
    return run();
  } finally {
    pendingSignal = previous;
  }
}

async function send(request: FetchRequest, init: SendInit, signal?: AbortSignal, checkIdentity?: () => boolean): Promise<Response> {
  const { baseUrl, sessionMode } = getSettings();
  const identityVersion = authBridge.getIdentityVersion();
  await authBridge.validateIdentity();
  if (checkIdentity && !checkIdentity()) throw new ScanIdentityChangedError();
  if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
  const headers = new Headers({ Accept: init.accept });
  const token = authBridge.getAccess();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.contentType) headers.set('Content-Type', init.contentType);
  // 企微授权和回调依靠同源 Cookie 关联发起浏览器，本人绑定提交也需要相同凭证。
  const cookieAction =
    (sessionMode === 'h5' && /^\/api\/auth\/v1\/h5\//.test(request.path)) ||
    /^\/api\/auth\/v1\/(?:login-wecom(?:\/authorize)?|wecom-bind\/authorize)$/.test(request.path) ||
    (request.path === '/api/app/v1/me/wecom' && request.method === 'PUT');
  try {
    const response = await fetch(buildUrl(baseUrl, request.path, request.query), {
      method: request.method,
      headers,
      body: init.body,
      credentials: cookieAction ? 'same-origin' : 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    if (token && token !== authBridge.getAccess())
      throw new ApiError({ code: 40100, status: 401, message: '登录身份已变化，请重新进入' });
    await authBridge.validateIdentity();
    return response;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    if (error instanceof ApiError) throw error;
    throw new ApiError({
      code: -1,
      status: 0,
      message: '网络连接失败',
      method: request.method,
      path: request.path,
    });
  }
}

interface ReadBody {
  status: number;
  ok: boolean;
  body: { code?: number; message?: string; data?: unknown } | null;
}

async function readBody(response: Response): Promise<ReadBody> {
  const text = await response.text();
  let body: ReadBody['body'];
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

function toEnvelope<T>(read: ReadBody, request: FetchRequest): ApiEnvelope<T> {
  const base = { method: request.method, path: request.path, data: read.body };
  if (!read.ok) {
    throw new ApiError({
      ...base,
      code: read.body?.code ?? read.status * 100,
      status: read.status,
      message: read.body?.message ?? `请求失败（HTTP ${read.status}）`,
    });
  }
  if (!read.body || typeof read.body.code !== 'number') {
    throw new ApiError({ ...base, code: -2, status: read.status, message: '服务返回的数据格式不符合约定' });
  }
  if (read.body.code !== 0) {
    throw new ApiError({
      ...base,
      code: read.body.code,
      status: read.status,
      message: read.body.message ?? '操作失败',
    });
  }
  return read.body as ApiEnvelope<T>;
}

async function sendJson<T>(
  request: FetchRequest,
  init: SendInit,
  signal?: AbortSignal,
  checkIdentity?: () => boolean,
): Promise<ApiEnvelope<T>> {
  const identityVersion = authBridge.getIdentityVersion();
  let read = await readBody(await send(request, init, signal, checkIdentity));
  if (read.status === 401 && read.body?.code === 40100 && !NO_REFRESH.test(request.path)) {
    // access 失效：刷新一次后重放；刷新失败由会话层清理并回到登录页。
    await authBridge.validateIdentity();
    if (checkIdentity && !checkIdentity()) throw new ScanIdentityChangedError();
    if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
    if (await authBridge.refresh()) {
      await authBridge.validateIdentity();
      if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
      read = await readBody(await send(request, init, signal, checkIdentity));
    } else {
      if (checkIdentity && !checkIdentity()) throw new ScanIdentityChangedError();
      if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
      authBridge.notifyUnauthorized();
    }
  }
  return toEnvelope<T>(read, request);
}

const realTransport: Transport = {
  json<T>(request: FetchRequest): Promise<ApiEnvelope<T>> {
    const signal = pendingSignal ?? undefined;
    const hasBody = request.body !== undefined;
    return sendJson<T>(
      request,
      {
        accept: 'application/json',
        body: hasBody ? JSON.stringify(request.body) : undefined,
        contentType: hasBody ? 'application/json' : undefined,
      },
      signal,
      pendingIdentityCheck,
    );
  },

  form<T>(path: string, form: FormData): Promise<ApiEnvelope<T>> {
    const signal = pendingSignal ?? undefined;
    return sendJson<T>({ method: 'POST', path }, { accept: 'application/json', body: form }, signal);
  },

  async svg(path: string): Promise<string> {
    const request: FetchRequest = { method: 'POST', path };
    const init: SendInit = { accept: 'image/svg+xml' };
    const identityVersion = authBridge.getIdentityVersion();
    let response = await send(request, init, pendingSignal ?? undefined);
    if (response.status === 401) {
      const first = await readBody(response);
      await authBridge.validateIdentity();
      if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
      if (first.body?.code === 40100 && (await authBridge.refresh())) {
        await authBridge.validateIdentity();
        if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
        response = await send(request, init, pendingSignal ?? undefined);
      } else {
        if (identityVersion !== authBridge.getIdentityVersion()) throw new Error('登录状态已变更，请重新操作。');
        authBridge.notifyUnauthorized();
      }
    }
    if (!response.ok) {
      const read = await readBody(response);
      throw new ApiError({
        code: read.body?.code ?? read.status * 100,
        status: read.status,
        message: read.body?.message ?? `二维码获取失败（HTTP ${read.status}）`,
        method: request.method,
        path,
      });
    }
    const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.startsWith('image/svg+xml')) {
      throw new ApiError({
        code: -2,
        status: response.status,
        message: '二维码图像响应无效',
        method: 'POST',
        path,
      });
    }
    return response.text();
  },
};

/**
 * Mock 引擎按需加载：真实后端模式下不会下载演示数据（构建时单独成 chunk）。
 */
type MockEngine = {
  mockJson: typeof mockJson;
  mockForm: typeof mockForm;
  mockSvg: typeof mockSvg;
};
let mockEngine: Promise<MockEngine> | null = null;
const loadMock = (): Promise<MockEngine> => (mockEngine ??= import('@/mock/engine'));

const mockTransport: Transport = {
  json: async <T>(request: FetchRequest) => (await loadMock()).mockJson(request) as Promise<ApiEnvelope<T>>,
  form: async <T>(path: string, form: FormData) =>
    (await loadMock()).mockForm(path, form) as Promise<ApiEnvelope<T>>,
  svg: async (path: string) => (await loadMock()).mockSvg(path),
};

export function transport(): Transport {
  return getSettings().source === 'mock' ? mockTransport : realTransport;
}

/** Download a file through the authenticated API without handing a storage URL to the browser. */
export async function downloadBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  const request: FetchRequest = { method: 'GET', path };
  const init = { accept: 'application/octet-stream' };
  const identityVersion = authBridge.getIdentityVersion();
  const assertIdentity = () => {
    if (identityVersion !== authBridge.getIdentityVersion())
      throw new Error('登录状态已变更，请重新操作。');
  };
  let response = await send(request, init, signal);
  if (response.status === 401) {
    const read = await readBody(response);
    assertIdentity();
    if (read.body?.code !== 40100) {
      toEnvelope(read, request);
      throw new Error('下载失败。');
    }
    const refreshed = await authBridge.refresh();
    assertIdentity();
    if (!refreshed) {
      authBridge.notifyUnauthorized();
      throw new Error('请重新登录。');
    }
    response = await send(request, init, signal);
  }
  if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
    throw new Error('下载失败，请稍后重试。');
  }
  const blob = await response.blob();
  await authBridge.validateIdentity();
  assertIdentity();
  return blob;
}
