import type {
  AccountAvatarDto,
  AppCapabilityResponseDto,
  AppMeAccountDto,
  AppMePhoneDto,
  AppMeResponseDto,
  AppMeWechatDto,
  AppMeWecomDto,
  AppSelfProfileDto,
  UserResponseDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  hash,
  isFormalMember,
  isManager,
  memberLabel,
  rawRoute,
  requireUser,
  route,
  fail,
  type RawRouteDef,
  type RouteContext,
  type RouteDef,
} from '../kit';
import type { MockUser } from '../types';
import { DEMO_SMS_CODE } from './auth';

/** 昵称上限（后端 UpdateAppSelfProfileDto 的 MaxLength）。 */
const NICKNAME_MAX = 50;
/** 新密码：8–128 位且必须含字母和数字（后端 ChangeMyPasswordDto）。 */
const PASSWORD_MAX = 128;
const PASSWORD_SHAPE = /^(?=.*[a-zA-Z])(?=.*\d).+$/;
/** 头像原图上限 10 MiB（后端 multipart limits）。 */
const AVATAR_MAX_BYTES = 10 * 1024 * 1024;
const PHONE_SHAPE = /^1\d{10}$/;
const SMS_CODE_SHAPE = /^\d{6}$/;

function accessReason(ctx: RouteContext, user: MockUser): AppMeResponseDto['appAccessReason'] {
  if (!user.memberId) return 'MEMBER_NOT_LINKED';
  if (!ctx.member) return 'MEMBER_DELETED';
  if (ctx.member.status !== 'ACTIVE') return 'MEMBER_INACTIVE';
  return null;
}

function canUseApp(ctx: RouteContext, user: MockUser): boolean {
  return accessReason(ctx, user) === null;
}

function mask(value: string | null): string | null {
  if (!value) return null;
  if (value.length <= 4) return `${value.slice(0, 1)}***`;
  return `${value.slice(0, 3)}****${value.slice(-2)}`;
}

function toUserResponse(ctx: RouteContext, user: MockUser): UserResponseDto {
  const member = ctx.db.members.find((candidate) => candidate.id === user.memberId);
  return {
    id: user.id,
    username: user.username,
    email: toNullable(user.email),
    nickname: toNullable(user.nickname),
    avatarKey: toNullable(user.avatarUrl ? 'avatar' : null),
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    lastLoginAt: toNullable(user.lastLoginAt),
    updatedAt: user.lastLoginAt ?? user.createdAt,
    memberId: toNullable(user.memberId),
    member: member
      ? {
          memberNo: member.memberNo,
          realName: member.realName,
          nickname: toNullable(member.nickname),
          label: memberLabel(ctx.db, member),
        }
      : undefined,
  };
}

/** 校验 action 绑定的 step-up proof。后端只验签、不消费，5 分钟内可复用（改错验证码后可直接重试）。 */
function verifyStepUp(ctx: RouteContext, token: unknown, action: string): void {
  const user = requireUser(ctx);
  const record = typeof token === 'string' ? ctx.db.auth.stepUpTokens[token] : undefined;
  if (
    !record ||
    record.userId !== user.id ||
    record.action !== action ||
    Date.parse(record.expiresAt) < ctx.now.getTime()
  ) {
    throw fail.unauthorized('step-up proof 无效或已过期', 10008);
  }
}

function revokeRefresh(ctx: RouteContext, userId: string): void {
  for (const token of Object.values(ctx.db.auth.refreshTokens)) {
    if (token.userId === userId) token.revoked = true;
  }
}

function toAvatar(ctx: RouteContext, user: MockUser): AccountAvatarDto {
  return {
    attachmentId: user.avatarUrl ? `att-${user.id}` : '',
    accessUrl: user.avatarUrl,
    expiresAt: user.avatarUrl ? new Date(ctx.now.getTime() + 10 * 60_000).toISOString() : null,
  };
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export const meRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/me', (ctx): AppMeResponseDto => {
    const user = requireUser(ctx);
    const member = ctx.member;
    return {
      userId: user.id,
      username: user.username,
      email: user.email ?? null,
      nickname: user.nickname ?? null,
      role: user.role,
      status: user.status,
      memberId: user.memberId ?? null,
      memberNo: member?.memberNo ?? null,
      realName: member?.realName ?? null,
      memberLabel: member ? memberLabel(ctx.db, member) : null,
      gradeCode: member?.gradeCode ?? null,
      memberStatus: member ? (member.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE') : null,
      canUseApp: canUseApp(ctx, user),
      appAccessReason: accessReason(ctx, user),
    };
  }),

  route('GET', '/api/app/v1/me/account', (ctx): AppMeAccountDto => {
    const user = requireUser(ctx);
    return {
      userId: user.id,
      username: user.username,
      email: toNullable(user.email),
      status: user.status,
      lastLoginAt: toNullable(user.lastLoginAt),
      linkedMemberId: toNullable(user.memberId),
      phoneMasked: user.phone
        ? PHONE_SHAPE.test(user.phone) ? user.phone.slice(0, 3) + '****' + user.phone.slice(-4) : '***'
        : null,
      phoneVerified: Boolean(user.phone && user.phoneVerifiedAt),
      canUseApp: canUseApp(ctx, user),
      appAccessReason: accessReason(ctx, user),
    };
  }),

  route('GET', '/api/app/v1/me/capabilities', (ctx): AppCapabilityResponseDto => {
    const user = requireUser(ctx);
    const usable = canUseApp(ctx, user);
    const formal = usable && isFormalMember(ctx.member);
    const member = ctx.member;
    return {
      account: {
        canUseApp: usable,
        reason: accessReason(ctx, user),
        canEditProfile: usable,
        canChangePassword: true,
      },
      activities: {
        canViewAvailableActivities: usable,
        canRegisterActivity: usable,
        canCancelOwnRegistration: usable,
        canInitiateActivity: formal,
        canDirectPublishOwnActivity: false,
      },
      attendance: { canViewOwnAttendance: usable },
      certificates: { canViewOwnCertificates: usable },
      tasks: { canViewTasks: usable },
      managed: {
        canViewManagedActivities:
          usable &&
          (formal ||
            (!!member &&
              ctx.db.activities.some(
                (activity) => !activity.deletedAt && isManager(ctx.db, activity, member.id),
              ))),
        canManageManagedRegistrations: formal,
        canSubmitManagedAttendance: formal,
        canReviewActivityPublication: false,
        canFirstReviewAttendance: false,
        canFinalReviewAttendance: false,
      },
    };
  }),

  route('GET', '/api/app/v1/me/profile', (ctx): AppSelfProfileDto => {
    const user = requireUser(ctx);
    // 后端 canUseApp=false 一律 BizCode.FORBIDDEN = 40300。
    if (!ctx.member || !canUseApp(ctx, user)) throw fail.forbidden('当前账号无法使用队员端', 40300);
    const member = ctx.member;
    return {
      userId: user.id,
      memberId: member.id,
      username: user.username,
      nickname: toNullable(user.nickname),
      memberNo: member.memberNo,
      realName: member.realName,
      memberLabel: memberLabel(ctx.db, member),
      memberStatus: member.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      hasMemberProfile: member.hasMemberProfile ?? (member.birthDate != null || member.gender != null),
    };
  }),

  route('PATCH', '/api/app/v1/me/profile', (ctx): AppSelfProfileDto => {
    const user = requireUser(ctx);
    // 后端 canUseApp=false 一律 BizCode.FORBIDDEN = 40300。
    if (!ctx.member || !canUseApp(ctx, user)) throw fail.forbidden('当前账号无法使用队员端', 40300);
    const nickname = ctx.body.nickname;
    // 空 body → 40000；白名单只有 nickname。
    if (nickname === undefined) throw fail.badRequest('没有需要更新的字段');
    if (typeof nickname !== 'string' || nickname.length > NICKNAME_MAX)
      throw fail.badRequest(`昵称不能超过 ${NICKNAME_MAX} 个字符`);
    user.nickname = nickname;
    const member = ctx.member;
    return {
      userId: user.id,
      memberId: member.id,
      username: user.username,
      nickname: toNullable(user.nickname),
      memberNo: member.memberNo,
      realName: member.realName,
      memberLabel: memberLabel(ctx.db, member),
      memberStatus: member.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      hasMemberProfile: member.hasMemberProfile ?? (member.birthDate != null || member.gender != null),
    };
  }),

  route('GET', '/api/app/v1/me/avatar', (ctx): AccountAvatarDto => toAvatar(ctx, requireUser(ctx))),

  route('DELETE', '/api/app/v1/me/avatar', (ctx) => {
    const user = requireUser(ctx);
    user.avatarUrl = null;
    return null;
  }),

  route('PUT', '/api/app/v1/me/password', (ctx): UserResponseDto => {
    const user = requireUser(ctx);
    const oldPassword = String(ctx.body.oldPassword ?? '');
    const newPassword = String(ctx.body.newPassword ?? '');
    // DTO 形状校验最先（40000），然后才是当前密码（10005）与新旧相同（10006）。
    if (newPassword.length < 8 || newPassword.length > PASSWORD_MAX || !PASSWORD_SHAPE.test(newPassword)) {
      throw fail.badRequest('新密码至少 8 位，且必须包含字母和数字');
    }
    if (oldPassword !== user.password) throw fail.unauthorized('当前密码不正确', 10005);
    if (newPassword === oldPassword) throw fail.badRequest('新密码不能与当前密码相同', 10006);
    // 演示环境不真正改口令；真实后端会撤销全部 refresh。
    revokeRefresh(ctx, user.id);
    return toUserResponse(ctx, user);
  }),

  route('POST', '/api/app/v1/me/phone/send-code', (ctx) => {
    requireUser(ctx);
    const phone = String(ctx.body.phone ?? '').trim();
    if (!PHONE_SHAPE.test(phone)) throw fail.badRequest('请输入有效的手机号');
    // 含本人已绑同号：占用预检不区分是谁。
    if (ctx.db.users.some((candidate) => candidate.phone === phone))
      throw fail.conflict('该手机号已被绑定', 24002);
    return { expiresInSeconds: 300 };
  }),

  route('PUT', '/api/app/v1/me/phone', (ctx): AppMePhoneDto => {
    const user = requireUser(ctx);
    const phone = String(ctx.body.phone ?? '').trim();
    const code = String(ctx.body.code ?? '');
    if (!PHONE_SHAPE.test(phone)) throw fail.badRequest('请输入有效的手机号');
    if (!SMS_CODE_SHAPE.test(code)) throw fail.badRequest('验证码必须是 6 位数字');
    verifyStepUp(ctx, ctx.body.stepUpToken, 'PHONE_BIND');
    // 同目标 no-op：不验码、不撤销 refresh。
    if (user.phone === phone)
      return { phone: toNullable(user.phone), phoneVerifiedAt: toNullable(user.phoneVerifiedAt) };
    if (ctx.db.users.some((candidate) => candidate.phone === phone))
      throw fail.conflict('该手机号已被绑定', 24002);
    if (code !== DEMO_SMS_CODE) throw fail.badRequest('验证码错误或已失效', 24010);
    user.phone = phone;
    user.phoneVerifiedAt = ctx.now.toISOString();
    revokeRefresh(ctx, user.id);
    return { phone: toNullable(user.phone), phoneVerifiedAt: toNullable(user.phoneVerifiedAt) };
  }),

  route('GET', '/api/app/v1/me/wechat', (ctx): AppMeWechatDto => {
    const user = requireUser(ctx);
    return { bound: !!user.wechatOpenid, openidMasked: toNullable(mask(user.wechatOpenid)) };
  }),

  route('PUT', '/api/app/v1/me/wechat', (ctx): AppMeWechatDto => {
    const user = requireUser(ctx);
    const code = String(ctx.body.code ?? '');
    if (!code) throw fail.badRequest('缺少微信授权 code');
    verifyStepUp(ctx, ctx.body.stepUpToken, 'WECHAT_BIND');
    user.wechatOpenid = `wx_${hash(user.id, code).slice(0, 12)}`;
    revokeRefresh(ctx, user.id);
    return { bound: true, openidMasked: toNullable(mask(user.wechatOpenid)) };
  }),

  route('GET', '/api/app/v1/me/wecom', (ctx): AppMeWecomDto => {
    const user = requireUser(ctx);
    return {
      bound: !!user.wecomUserId,
      wecomUserIdMasked: toNullable(mask(user.wecomUserId)),
      boundAt: toNullable(user.wecomBoundAt),
    };
  }),

  route('PUT', '/api/app/v1/me/wecom', (ctx): AppMeWecomDto => {
    const user = requireUser(ctx);
    const code = String(ctx.body.code ?? '');
    const state = String(ctx.body.state ?? '');
    if (!code) throw fail.badRequest('缺少企业微信授权 code');
    if (!state) throw fail.badRequest('缺少企业微信授权 state');
    verifyStepUp(ctx, ctx.body.stepUpToken, 'WECOM_BIND');
    // state 必须是 wecom-bind/authorize 签发的一次性票据（演示里票据不记归属用户，只校验存在与有效期）。
    const ticket = ctx.db.auth.bindingTickets[state];
    if (!ticket || Date.parse(ticket.expiresAt) < ctx.now.getTime()) {
      throw fail.badRequest('企业微信登录凭证无效或已过期，请重新发起登录', 36010);
    }
    delete ctx.db.auth.bindingTickets[state];
    user.wecomUserId = `wm_${hash(user.id, code).slice(0, 12)}`;
    user.wecomBoundAt = ctx.now.toISOString();
    revokeRefresh(ctx, user.id);
    return {
      bound: true,
      wecomUserIdMasked: toNullable(mask(user.wecomUserId)),
      boundAt: toNullable(user.wecomBoundAt),
    };
  }),
];

export const meRawRoutes: RawRouteDef[] = [
  rawRoute('POST', '/api/app/v1/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const file = ctx.formData?.get('file');
    if (!(file instanceof File)) throw fail.badRequest('请选择头像图片');
    if (!file.type.startsWith('image/')) throw fail.badRequest('附件 MIME 类型不在白名单', 13012);
    if (file.size > AVATAR_MAX_BYTES) throw fail.badRequest('附件大小超过上限', 13013);
    user.avatarUrl = await fileToDataUrl(file);
    return { data: toAvatar(ctx, user) };
  }),
];
