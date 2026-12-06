import type {
  H5SessionResponseDto,
  H5WecomLoginResponseDto,
  LoginResponseDto,
  SendPasswordResetCodeResponseDto,
  StepUpResponseDto,
  WecomAuthorizeResponseDto,
  WecomLoginResponseDto,
} from '@/api/generated/auth/types';
import { DEMO_PASSWORD, DEMO_SMS_CODE } from '../demo';
import { fail, hash, mockToken, requireUser, route, type RouteContext, type RouteDef } from '../kit';

/** 演示验证码（定义在 demo.ts，页面也直接从那里取）。 */
export { DEMO_SMS_CODE };

const ACCESS_TTL = '15m';
const ACCESS_TTL_MS = 15 * 60_000;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;

function accessToken(userId: string, now: Date): string {
  return mockToken({
    sub: userId,
    typ: 'access',
    iat: Math.floor(now.getTime() / 1000),
    exp: Math.floor((now.getTime() + ACCESS_TTL_MS) / 1000),
  });
}

/** 令牌模式：签发 access + refresh（family 绝对到期，rotation always）。 */
function issueSession(ctx: RouteContext, userId: string, familyId = ctx.id('fam'), expiresAt?: string): LoginResponseDto {
  const refreshToken = `rt-${hash(userId, familyId, ctx.now.getTime(), Math.random())}`;
  const absoluteExpiry = expiresAt ?? new Date(ctx.now.getTime() + REFRESH_TTL_MS).toISOString();
  ctx.db.auth.refreshTokens[refreshToken] = { userId, familyId, expiresAt: absoluteExpiry, revoked: false };
  ctx.db.session = { userId, loginAt: ctx.now.toISOString() };
  const user = ctx.db.users.find((candidate) => candidate.id === userId);
  if (user) user.lastLoginAt = ctx.now.toISOString();
  return {
    accessToken: accessToken(userId, ctx.now),
    tokenType: 'Bearer',
    expiresIn: ACCESS_TTL,
    refreshToken,
    refreshExpiresAt: absoluteExpiry,
  };
}

/** H5 同源会话：只回短期 access，续登凭证在 Cookie（演示里等同 db.session）。 */
function issueH5Session(ctx: RouteContext, userId: string): H5SessionResponseDto {
  ctx.db.session = { userId, loginAt: ctx.now.toISOString() };
  const user = ctx.db.users.find((candidate) => candidate.id === userId);
  if (user) user.lastLoginAt = ctx.now.toISOString();
  return { accessToken: accessToken(userId, ctx.now), tokenType: 'Bearer', expiresIn: ACCESS_TTL };
}

function loginByPassword(ctx: RouteContext): string {
  const username = String(ctx.body.username ?? '').trim();
  const password = String(ctx.body.password ?? '');
  const user = ctx.db.users.find((candidate) => candidate.username === username);
  // 不存在 / 密码错 / 禁用：同一响应（防枚举）。
  if (!user || user.status !== 'ACTIVE' || password !== user.password) throw fail.loginFailed();
  return user.id;
}

function loginByPhone(ctx: RouteContext): string {
  const phone = String(ctx.body.phone ?? '').trim();
  const code = String(ctx.body.code ?? '').trim();
  if (code !== DEMO_SMS_CODE) throw fail.loginFailed('验证码不正确或已过期');
  const user = ctx.db.users.find((candidate) => candidate.phone === phone && candidate.status === 'ACTIVE');
  if (!user) throw fail.loginFailed('验证码不正确或已过期');
  return user.id;
}

function issueStepUp(ctx: RouteContext, action: string): StepUpResponseDto {
  const user = requireUser(ctx);
  const token = `su-${hash(user.id, action, ctx.now.getTime(), Math.random())}`;
  const expiresAt = new Date(ctx.now.getTime() + 5 * 60_000).toISOString();
  ctx.db.auth.stepUpTokens[token] = { userId: user.id, action, expiresAt };
  return { stepUpToken: token, expiresAt };
}

function revokeAll(ctx: RouteContext, userId: string): number {
  let count = 0;
  for (const token of Object.values(ctx.db.auth.refreshTokens)) {
    if (token.userId === userId && !token.revoked) {
      token.revoked = true;
      count += 1;
    }
  }
  return count;
}

function wecomState(ctx: RouteContext): string {
  const state = ctx.id('wc');
  ctx.db.auth.bindingTickets[state] = { userId: null, expiresAt: new Date(ctx.now.getTime() + 5 * 60_000).toISOString() };
  return state;
}

function mockWecomCallback(code: string, state: string, returnPath: string): string {
  const query = `code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}&returnPath=${encodeURIComponent(returnPath)}`;
  const root = `${window.location.origin}${import.meta.env.BASE_URL}`;
  return import.meta.env.VITE_HASH_ROUTER === 'true'
    ? `${root}?state=${encodeURIComponent(state)}#/auth/wecom/callback?${query}`
    : `${root}auth/wecom/callback?${query}`;
}

function resolveWecom(ctx: RouteContext): { userId: string | null; ticket: string } {
  const state = String(ctx.body.state ?? '');
  const ticket = ctx.db.auth.bindingTickets[state];
  if (!ticket || Date.parse(ticket.expiresAt) < ctx.now.getTime()) throw fail.badRequest('授权状态无效或已过期');
  delete ctx.db.auth.bindingTickets[state];
  const user = ctx.db.users.find((candidate) => candidate.wecomUserId);
  return { userId: user?.id ?? null, ticket: state };
}

export const authRoutes: RouteDef[] = [
  route('POST', '/api/auth/v1/login', (ctx) => issueSession(ctx, loginByPassword(ctx))),
  route('POST', '/api/auth/v1/login-sms/send-code', (): SendPasswordResetCodeResponseDto => ({ expiresInSeconds: 300 })),
  route('POST', '/api/auth/v1/login-sms', (ctx) => issueSession(ctx, loginByPhone(ctx))),
  route('POST', '/api/auth/v1/h5/login-sms', (ctx) => issueH5Session(ctx, loginByPhone(ctx))),

  route('POST', '/api/auth/v1/refresh', (ctx) => {
    const presented = String(ctx.body.refreshToken ?? '');
    const record = ctx.db.auth.refreshTokens[presented];
    if (!record || record.revoked || Date.parse(record.expiresAt) < ctx.now.getTime()) throw fail.refreshInvalid();
    // rotation always：旧 token 立即失效，新 token 沿用同一 family 的绝对到期时间。
    record.revoked = true;
    return issueSession(ctx, record.userId, record.familyId, record.expiresAt);
  }),

  route('POST', '/api/auth/v1/logout', (ctx) => {
    const presented = String(ctx.body.refreshToken ?? '');
    const record = ctx.db.auth.refreshTokens[presented];
    if (record) {
      for (const token of Object.values(ctx.db.auth.refreshTokens)) {
        if (token.familyId === record.familyId) token.revoked = true;
      }
    }
    ctx.db.session = { userId: null, loginAt: null };
    return null;
  }),

  route('POST', '/api/auth/v1/logout-all', (ctx) => {
    const user = requireUser(ctx);
    const revokedCount = revokeAll(ctx, user.id);
    ctx.db.session = { userId: null, loginAt: null };
    return { revokedCount };
  }),

  // ── H5 同源 HTTPS 会话 ──
  route('POST', '/api/auth/v1/h5/login', (ctx) => issueH5Session(ctx, loginByPassword(ctx))),
  route('POST', '/api/auth/v1/h5/refresh', (ctx) => {
    if (!ctx.db.session.userId) throw fail.refreshInvalid();
    return issueH5Session(ctx, ctx.db.session.userId);
  }),
  route('POST', '/api/auth/v1/h5/logout', (ctx) => {
    ctx.db.session = { userId: null, loginAt: null };
    return null;
  }),
  route('POST', '/api/auth/v1/h5/login-wecom', (ctx): H5WecomLoginResponseDto => {
    const { userId } = resolveWecom(ctx);
    if (!userId) throw fail.badRequest('演示环境没有未绑定的企业微信身份');
    return { bindingRequired: false, session: issueH5Session(ctx, userId), returnPath: '/' };
  }),

  // ── 企业微信 OAuth ──
  route('POST', '/api/auth/v1/login-wecom/authorize', (ctx): WecomAuthorizeResponseDto => {
    const state = wecomState(ctx);
    const returnPath = typeof ctx.body.returnPath === 'string' ? ctx.body.returnPath : '/';
    const authorizeUrl = mockWecomCallback('mock-wecom-code', state, returnPath);
    return { authorizeUrl, expiresAt: new Date(ctx.now.getTime() + 5 * 60_000).toISOString() };
  }),
  route('POST', '/api/auth/v1/login-wecom', (ctx): WecomLoginResponseDto => {
    const { userId, ticket } = resolveWecom(ctx);
    if (!userId) {
      return {
        bindingRequired: true,
        bindingTicket: toRecord(ticket),
        session: { accessToken: '', tokenType: 'Bearer', expiresIn: ACCESS_TTL, refreshToken: '', refreshExpiresAt: '' },
        returnPath: '/',
      };
    }
    return { bindingRequired: false, bindingTicket: null, session: issueSession(ctx, userId), returnPath: '/' };
  }),
  route('POST', '/api/auth/v1/wecom-bind/send-code', (): SendPasswordResetCodeResponseDto => ({ expiresInSeconds: 300 })),
  route('POST', '/api/auth/v1/wecom-bind', (ctx) => {
    const ticket = String(ctx.body.bindingTicket ?? '');
    const phone = String(ctx.body.phone ?? '').trim();
    if (String(ctx.body.smsCode ?? '') !== DEMO_SMS_CODE) throw fail.badRequest('验证码不正确或已过期', 24010);
    const user = ctx.db.users.find((candidate) => candidate.phone === phone);
    if (!user) throw fail.badRequest('手机号或验证码不正确', 24010);
    user.wecomUserId = `wm_${user.username}`;
    user.wecomBoundAt = ctx.now.toISOString();
    delete ctx.db.auth.bindingTickets[ticket];
    return issueSession(ctx, user.id);
  }),
  route('POST', '/api/auth/v1/wecom-bind/authorize', (ctx): WecomAuthorizeResponseDto => {
    requireUser(ctx);
    const state = wecomState(ctx);
    return {
      authorizeUrl: mockWecomCallback('mock-wecom-bind', state, '/me/security'),
      expiresAt: new Date(ctx.now.getTime() + 5 * 60_000).toISOString(),
    };
  }),

  // ── 微信（小程序 code 登录在 H5 无法发起，仅保留绑定链） ──
  route('POST', '/api/auth/v1/wechat-bind/send-code', (): SendPasswordResetCodeResponseDto => ({ expiresInSeconds: 300 })),
  route('POST', '/api/auth/v1/wechat-bind', (ctx) => {
    const phone = String(ctx.body.phone ?? '').trim();
    if (String(ctx.body.smsCode ?? '') !== DEMO_SMS_CODE) throw fail.badRequest('验证码不正确或已过期', 24010);
    const user = ctx.db.users.find((candidate) => candidate.phone === phone);
    if (!user) throw fail.badRequest('手机号或验证码不正确', 24010);
    user.wechatOpenid = `wx_${user.username}`;
    return issueSession(ctx, user.id);
  }),

  // ── 找回密码 ──
  route('POST', '/api/auth/v1/password-reset/send-code', (ctx): SendPasswordResetCodeResponseDto => {
    const phone = String(ctx.body.phone ?? '').trim();
    ctx.db.auth.resetCodes[phone] = { code: DEMO_SMS_CODE, expiresAt: new Date(ctx.now.getTime() + 5 * 60_000).toISOString() };
    return { expiresInSeconds: 300 };
  }),
  route('POST', '/api/auth/v1/password-reset', (ctx) => {
    const phone = String(ctx.body.phone ?? '').trim();
    const code = String(ctx.body.code ?? '');
    const newPassword = String(ctx.body.newPassword ?? '');
    if (code !== DEMO_SMS_CODE) throw fail.badRequest('验证码不正确或已过期', 24010);
    if (newPassword.length < 8) throw fail.badRequest('新密码长度不能少于 8 位');
    const user = ctx.db.users.find((candidate) => candidate.phone === phone);
    if (user) revokeAll(ctx, user.id);
    delete ctx.db.auth.resetCodes[phone];
    // 演示环境不真正改口令：统一口令保持 demo-only，避免把自己锁在演示数据外。
    return null;
  }),

  // ── step-up（身份换绑前的二次验证，5 分钟有效，绑定 user + action） ──
  route('POST', '/api/auth/v1/step-up/password', (ctx) => {
    const user = requireUser(ctx);
    if (String(ctx.body.password ?? '') !== user.password) throw fail.unauthorized('身份校验失败', 10008);
    return issueStepUp(ctx, String(ctx.body.action ?? ''));
  }),
  route('POST', '/api/auth/v1/step-up/sms/send-code', (ctx): SendPasswordResetCodeResponseDto => {
    const user = requireUser(ctx);
    if (!user.phone) throw fail.unauthorized('当前账号没有可用的手机号因子', 10009);
    return { expiresInSeconds: 300 };
  }),
  route('POST', '/api/auth/v1/step-up/sms', (ctx) => {
    const user = requireUser(ctx);
    if (!user.phone) throw fail.unauthorized('当前账号没有可用的手机号因子', 10009);
    if (String(ctx.body.code ?? '') !== DEMO_SMS_CODE) throw fail.unauthorized('身份校验失败', 10008);
    return issueStepUp(ctx, String(ctx.body.action ?? ''));
  }),
  route('POST', '/api/auth/v1/step-up/wechat', (ctx) => {
    const user = requireUser(ctx);
    if (!user.wechatOpenid) throw fail.unauthorized('当前账号没有可用的微信因子', 10009);
    return issueStepUp(ctx, String(ctx.body.action ?? ''));
  }),
];

function toRecord(value: string): Record<string, unknown> {
  return value as unknown as Record<string, unknown>;
}

export { DEMO_PASSWORD };
