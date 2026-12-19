/**
 * 后端统一信封：成功 `{ code: 0, message: 'ok', data }`；
 * 业务失败是 HTTP 4xx + `{ code, message }`（没有 data）。
 * 传输层把两种失败都归一成 ApiError，UI 只处理这一种错误。
 */
export class ApiError extends Error {
  readonly code: number;
  readonly status: number;
  readonly method: string;
  readonly path: string;
  readonly data: unknown;

  constructor(init: {
    code: number;
    status: number;
    message: string;
    method?: string;
    path?: string;
    data?: unknown;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.code = init.code;
    this.status = init.status;
    this.method = init.method ?? '';
    this.path = init.path ?? '';
    this.data = init.data;
  }

  /** 网络层失败（未收到响应）。写操作结果未知，不要自动重试。 */
  get isNetwork(): boolean {
    return this.status === 0;
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
  get isForbidden(): boolean {
    return this.status === 403;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
  get isConflict(): boolean {
    return this.status === 409;
  }
  get isRateLimited(): boolean {
    return this.status === 429;
  }
  /** 可原样重试：网络抖动、限流、数据占用（40901）、5xx */
  get isRetryable(): boolean {
    return this.isNetwork || this.status === 429 || this.status >= 500 || this.code === 40901;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

const FRIENDLY: Record<number, string> = {
  10004: '账号或密码不正确',
  10007: '登录状态已失效，请重新登录',
  40100: '登录状态已失效，请重新登录',
  30100: '没有权限执行此操作',
  42900: '操作太频繁，请稍后再试',
  40901: '数据正被其他操作占用，请稍后重试',
};

/** 后端 40300 是通用「无权限访问」（队员端准入、角色不符）；只有 H5 会话端点用它表示页面来源不被接受。 */
const H5_ORIGIN_PATH = /^\/api\/auth\/v1\/h5\//;

/** 面向用户的错误文案：优先用服务端中文 message，网络错误与已知错误码给固定说法。 */
export function errorMessage(error: unknown): string {
  if (isApiError(error)) {
    if (isResultUnknown(error)) return '操作结果暂时无法确认，请先核对业务状态。';
    if (error.isNetwork) return '网络连接失败，请检查网络后重试';
    if (error.code === 40300 && H5_ORIGIN_PATH.test(error.path)) {
      // 网关直接拒绝也会由传输层换算出 40300，不能据此断言同源校验失败。
      const body = error.data;
      if (!body || typeof body !== 'object' || !('code' in body) || body.code !== 40300) {
        return '访问被拒绝，请核对当前网络和访问入口后重试。';
      }
      return '当前页面来源不被服务端接受，请从原入口重新打开（需同源 HTTPS）。';
    }
    return FRIENDLY[error.code] ?? error.message ?? `请求失败（${error.status}）`;
  }
  if (error instanceof Error && error.message) return error.message;
  return '发生未知错误';
}

/** 写操作失败且未收到回执：结果未知，提示用户核对状态而不是重试。 */
export function isResultUnknown(error: unknown): boolean {
  return isApiError(error) && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(error.method) &&
    (error.isNetwork || (error.code === -2 && error.status >= 200 && error.status < 300));
}
