/**
 * 传输层与鉴权之间的桥：access token 只放内存，刷新逻辑由会话层注入。
 * 这样 transport 不依赖 session store，session store 也不依赖具体 transport。
 */
export class IdentityChangedError extends Error {
  constructor(message = '登录状态已变化，请重新进入。') {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshHandler: (() => Promise<boolean>) | null = null;
let unauthorizedHandler: (() => void) | null = null;
let identityGuard: (() => Promise<void>) | null = null;
let identityVersion = 0;

export const authBridge = {
  getAccess(): string | null {
    return accessToken;
  },
  setAccess(token: string | null): void {
    accessToken = token;
  },
  invalidateIdentity(): void {
    identityVersion += 1;
  },
  getIdentityVersion(): number {
    return identityVersion;
  },
  setRefreshHandler(fn: (() => Promise<boolean>) | null): void {
    refreshHandler = fn;
  },
  /** 刷新成功返回 true；失败时已由会话层清理登录态。 */
  refresh(): Promise<boolean> {
    return refreshHandler ? refreshHandler() : Promise.resolve(false);
  },
  setUnauthorizedHandler(fn: (() => void) | null): void {
    unauthorizedHandler = fn;
  },
  setIdentityGuard(fn: (() => Promise<void>) | null): void {
    identityGuard = fn;
  },
  validateIdentity(): Promise<void> {
    return identityGuard ? identityGuard() : Promise.resolve();
  },
  /** 刷新也失败：通知会话层回到登录页。 */
  notifyUnauthorized(): void {
    unauthorizedHandler?.();
  },
};
