import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Building2, KeyRound, MessageCircle, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import { api } from '@/api/client';
import { errorMessage, isApiError } from '@/api/errors';
import type { AccountAvatarDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useAppMutation } from '@/lib/query';
import { asText } from '@/lib/nullable';
import { fmtDateTime } from '@/lib/format';
import { APP_ACCESS_REASON, labelOf } from '@/lib/labels';
import { DEMO_SMS_CODE } from '@/mock/demo';
import { openWecom, setWecomAutoLoginAllowed, wecomAuthorizeBody } from '@/features/auth/wecom-flow';
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Field,
  FilePicker,
  Input,
  KeyValue,
  List,
  ListRow,
  Section,
  Segmented,
  Sheet,
  Skeleton,
  StatusBadge,
  toast,
  TopBar,
} from '@/ui';
import { meKeys, useMyAccount, useMyAvatar, useMyWechat, useMyWecom } from './api';

type StepUpAction = 'PHONE_BIND' | 'WECHAT_BIND' | 'WECOM_BIND';
type SheetKind = 'password' | 'phone' | 'wechat' | 'wecom';

/** 回调页带回的一次性 code / state（放在路由 state 里，不进地址栏）。 */
interface WecomBindPending {
  code: string;
  state: string;
}

const AVATAR_MAX_BYTES = 10 * 1024 * 1024;
const PHONE_SHAPE = /^1\d{10}$/;
const PASSWORD_SHAPE = /^(?=.*[a-zA-Z])(?=.*\d).+$/;

function useCooldown() {
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  return { cooldown, start: () => setCooldown(60) };
}

function useDemoHint(): string | undefined {
  const source = useSettings((state) => state.source);
  return source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : undefined;
}

/** 身份二次验证：密码或当前手机号短信，换来 5 分钟有效的 step-up proof。 */
function StepUpPanel({ action, onVerified }: { action: StepUpAction; onVerified: (token: string) => void }) {
  const hint = useDemoHint();
  const [factor, setFactor] = useState<'password' | 'sms'>('password');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const { cooldown, start } = useCooldown();

  const byPassword = useAppMutation({
    mutationFn: async () => (await api.auth.AuthControllerStepUpWithPassword({ action, password })).data,
    onSuccess: (data) => onVerified(data.stepUpToken),
  });
  const sendCode = useAppMutation({
    mutationFn: async () => (await api.auth.AuthControllerSendStepUpSmsCode({ action })).data,
    successMessage: '验证码已发送',
    onSuccess: start,
  });
  const bySms = useAppMutation({
    mutationFn: async () => (await api.auth.AuthControllerStepUpWithSms({ action, code: code.trim() })).data,
    onSuccess: (data) => onVerified(data.stepUpToken),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (factor === 'password') byPassword.mutate();
    else bySms.mutate();
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-ink-2">绑定与换绑属于敏感操作，先确认是本人。</p>
      <Segmented
        options={[
          { value: 'password', label: '用密码验证' },
          { value: 'sms', label: '用短信验证' },
        ]}
        value={factor}
        onChange={setFactor}
        ariaLabel="验证方式"
      />
      {factor === 'password' ? (
        <Field label="当前密码" htmlFor="step-up-password">
          <Input
            id="step-up-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            placeholder="登录用的密码"
          />
        </Field>
      ) : (
        <Field label="验证码" htmlFor="step-up-code" hint={hint ?? '验证码发到当前绑定的手机号。'}>
          <div className="flex gap-2">
            <Input
              id="step-up-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="6 位验证码"
            />
            <Button
              variant="secondary"
              className="shrink-0"
              disabled={sendCode.isPending || cooldown > 0}
              onClick={() => sendCode.mutate()}
            >
              {cooldown > 0 ? `${cooldown}s` : '获取验证码'}
            </Button>
          </div>
        </Field>
      )}
      <Button
        type="submit"
        block
        loading={byPassword.isPending || bySms.isPending}
        disabled={factor === 'password' ? !password : code.trim().length < 6}
      >
        验证身份
      </Button>
    </form>
  );
}

/** 换绑手机号：先 step-up，再对新号码发码并验证。关闭后重新打开会从头开始。 */
function PhoneBindSheet({ onClose, bound }: { onClose: () => void; bound: boolean }) {
  const actionLabel = bound ? '换绑手机号' : '绑定手机号';
  const queryClient = useQueryClient();
  const hint = useDemoHint();
  const [token, setToken] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const { cooldown, start } = useCooldown();

  const send = useAppMutation({
    mutationFn: async () => (await api.app.AppMeControllerSendMyPhoneCode({ phone: phone.trim() })).data,
    successMessage: '验证码已发送',
    onSuccess: () => {
      setCode('');
      start();
    },
  });
  const bind = useAppMutation({
    mutationFn: async () => {
      await api.app.AppMeControllerBindMyPhone({
        phone: phone.trim(),
        code: code.trim(),
        stepUpToken: token ?? '',
      });
      // 回读本人资料期间也保持提交按钮禁用，避免重复换绑。
      await queryClient.invalidateQueries({ queryKey: meKeys.account });
    },
    showErrorToast: false,
    onError: (error) => {
      if (isApiError(error) && error.code === 10008) {
        setToken(null);
        setCode('');
        toast.error('身份验证已失效，请重新验证身份。');
        return;
      }
      if (isApiError(error) && error.code === 24010) setCode('');
      toast.error(errorMessage(error));
    },
    successMessage: '手机号已更新',
    onSuccess: onClose,
  });

  return (
    <Sheet
      open
      onClose={onClose}
      title={actionLabel}
      description="手机号更新后，其他设备会退出登录，本机在下次续登时需要重新登录。"
    >
      {token ? (
        <div className="space-y-4">
          <Field label="新手机号" htmlFor="bind-phone">
            <Input
              id="bind-phone"
              disabled={send.isPending || bind.isPending}
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setCode('');
              }}
              autoComplete="tel"
              placeholder="11 位手机号"
            />
          </Field>
          <Field label="验证码" htmlFor="bind-phone-code" hint={hint}>
            <div className="flex gap-2">
              <Input
                id="bind-phone-code"
                disabled={send.isPending || bind.isPending}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="6 位验证码"
              />
              <Button
                variant="secondary"
                className="shrink-0"
                disabled={send.isPending || bind.isPending || cooldown > 0 || !PHONE_SHAPE.test(phone.trim())}
                onClick={() => send.mutate()}
              >
                {cooldown > 0 ? `${cooldown}s` : '获取验证码'}
              </Button>
            </div>
          </Field>
          <Button
            block
            loading={bind.isPending}
            disabled={send.isPending || !PHONE_SHAPE.test(phone.trim()) || code.trim().length !== 6}
            onClick={() => bind.mutate()}
          >
            {actionLabel}
          </Button>
        </div>
      ) : (
        <StepUpPanel action="PHONE_BIND" onVerified={setToken} />
      )}
    </Sheet>
  );
}

/** 仅供演示数据源模拟绑定，不向真实用户索取小程序授权码。 */
function DemoWechatBindSheet({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const bind = useAppMutation({
    mutationFn: async () =>
      (await api.app.AppMeControllerBindMyWechat({ code: code.trim(), stepUpToken: token ?? '' })).data,
    successMessage: '微信已绑定',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.wechat });
      onClose();
    },
  });

  return (
    <Sheet
      open
      onClose={onClose}
      title="绑定微信"
      description="绑定后可用微信登录；换绑后其他设备会退出登录。"
    >
      {token ? (
        <div className="space-y-4">
          <Field
            label="微信授权码"
            htmlFor="bind-wechat-code"
            hint="演示环境任意填写即可。"
          >
            <Input
              id="bind-wechat-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              placeholder="微信授权 code"
            />
          </Field>
          <Button block loading={bind.isPending} disabled={!code.trim()} onClick={() => bind.mutate()}>
            绑定微信
          </Button>
        </div>
      ) : (
        <StepUpPanel action="WECHAT_BIND" onVerified={setToken} />
      )}
    </Sheet>
  );
}

/** 绑定 / 换绑企业微信：授权跳转回来后带着 code / state，再做 step-up 并提交。 */
function WecomBindSheet({
  pending,
  binding,
  maskedId,
  onClose,
  onReauthorize,
  onRetry,
}: {
  pending: WecomBindPending | null;
  binding: 'loading' | 'error' | 'bound' | 'unbound';
  maskedId: string | null;
  onClose: () => void;
  onReauthorize: () => void;
  onRetry: () => void;
}) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const submitted = useRef(false);

  const bind = useAppMutation({
    gcTime: 0,
    mutationFn: async (credentials: { code: string; state: string; stepUpToken: string }) => {
      if (!credentials.code || !credentials.state || !credentials.stepUpToken || submitted.current)
        throw new Error('请重新发起授权。');
      submitted.current = true;
      try {
        const result = (await api.app.AppMeControllerBindMyWecom(credentials)).data;
        const status = await api.app.AppMeControllerGetMyWecom();
        if (!status.data.bound) throw new Error('绑定结果暂无法确认，请在账号与安全中重新查看。');
        return result;
      } catch (error) {
        // One-time OAuth values may already have been consumed, even if the response was lost.
        setNeedsReview(true);
        throw error;
      }
    },
    successMessage: '企业微信已绑定',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.wecom });
      onClose();
      if (useSettings.getState().sessionMode === 'h5') {
        const { useSession } = await import('@/auth/session');
        await useSession.getState().logout();
        setWecomAutoLoginAllowed(true);
        window.location.assign(
          import.meta.env.BASE_URL + (import.meta.env.VITE_HASH_ROUTER === 'true' ? '#/login' : 'login'),
        );
      }
    },
  });

  return (
    <Sheet
      open
      onClose={onClose}
      title={binding === 'bound' ? (changing || pending ? '更换企业微信' : '企业微信已绑定') : '企业微信绑定'}
    >
      {binding === 'loading' ? (
        <p role="status" className="text-sm text-ink-2">
          正在读取绑定状态…
        </p>
      ) : binding === 'error' ? (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-ink-2">
            绑定状态读取失败，请重试。
          </p>
          <Button variant="secondary" block onClick={onRetry}>
            重新读取
          </Button>
        </div>
      ) : needsReview ? (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-ink-2">
            本次绑定结果尚未确认，请重新读取绑定状态。为避免重复操作，本次授权不能再次提交。
          </p>
          <p className="text-sm text-ink-2">
            最近读取：{binding === 'bound' ? '已绑定企业微信' : '未绑定企业微信'}。如需确认是否为预期账号，请用企业微信登录核对。
          </p>
          <Button variant="secondary" block onClick={onRetry}>重新读取绑定状态</Button>
          <Button variant="ghost" block onClick={onClose}>关闭</Button>
        </div>
      ) : pending ? (
        token ? (
          <div className="space-y-4">
            <p className="text-sm text-ink-2">企业微信授权已确认，提交后完成绑定。</p>
            <Button
              block
              loading={bind.isPending}
              onClick={() => {
                if (pending && token) {
                  bind.mutate(
                    { code: pending.code, state: pending.state, stepUpToken: token },
                    { onSettled: () => bind.reset() },
                  );
                }
              }}
            >
              确认绑定企业微信
            </Button>
          </div>
        ) : (
          <StepUpPanel action="WECOM_BIND" onVerified={setToken} />
        )
      ) : binding === 'bound' && !changing ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">
            当前账号已绑定企业微信{maskedId ? `（${maskedId}）` : ''}，可直接用企业微信登录。
          </p>
          <Button variant="secondary" block onClick={() => setChanging(true)}>
            更换企业微信
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">
            {binding === 'bound'
              ? '更换需要重新授权并验证身份，成功后其他设备会退出登录。'
              : '需要先在企业微信里完成授权，授权后会回到这个页面。'}
          </p>
          <Button block onClick={onReauthorize}>
            {binding === 'bound' ? '继续更换' : '发起企业微信授权'}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const change = useAppMutation({
    mutationFn: async () =>
      (await api.app.AppMeControllerChangeMyPassword({ oldPassword, newPassword })).data,
    successMessage: '密码已修改',
    onSuccess: onClose,
  });

  const mismatch = confirm.length > 0 && confirm !== newPassword;
  const invalid = newPassword.length > 0 && (newPassword.length < 8 || !PASSWORD_SHAPE.test(newPassword));
  const ready = oldPassword.length > 0 && newPassword.length > 0 && confirm === newPassword && !invalid;

  return (
    <Sheet
      open
      onClose={onClose}
      title="修改密码"
      description="修改后其他设备会退出登录；本机在下次续登时需要用新密码登录。"
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) change.mutate();
        }}
      >
        <Field label="当前密码" htmlFor="password-old">
          <Input
            id="password-old"
            type="password"
            value={oldPassword}
            onChange={(event) => setOldPassword(event.target.value)}
            autoComplete="current-password"
          />
        </Field>
        <Field
          label="新密码"
          htmlFor="password-new"
          hint="至少 8 位，且必须包含字母和数字。"
          error={invalid ? '新密码至少 8 位，且必须包含字母和数字' : undefined}
        >
          <Input
            id="password-new"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            invalid={invalid}
          />
        </Field>
        <Field
          label="确认新密码"
          htmlFor="password-confirm"
          error={mismatch ? '两次输入的密码不一致' : undefined}
        >
          <Input
            id="password-confirm"
            type="password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
            invalid={mismatch}
          />
        </Field>
        <Button type="submit" block loading={change.isPending} disabled={!ready}>
          修改密码
        </Button>
      </form>
    </Sheet>
  );
}

function AccountHeader() {
  const [editingAvatar, setEditingAvatar] = useState(false);
  const queryClient = useQueryClient();
  const me = useMyAccount();
  const avatar = useMyAvatar();
  const [confirmClear, setConfirmClear] = useState(false);
  const name = me.data?.username ?? '';

  const upload = useAppMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set('file', file);
      return (await api.form<AccountAvatarDto>('/api/app/v1/me/avatar', form)).data;
    },
    successMessage: '头像已更新',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.avatar });
    },
  });

  const clear = useAppMutation({
    mutationFn: async () => {
      await api.app.AppMeControllerClearMyAvatar();
    },
    successMessage: '头像已删除',
    onSuccess: async () => {
      setConfirmClear(false);
      await queryClient.invalidateQueries({ queryKey: meKeys.avatar });
    },
  });

  const pick = (file: File) => {
    if (!file.type.startsWith('image/')) {
      toast.error('请选择图片文件', '头像只接受图片格式');
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      toast.error('图片太大', '头像原图不能超过 10 MB');
      return;
    }
    upload.mutate(file);
  };

  return (
    <Card>
      <div className="flex items-center gap-3">
        {avatar.isPending ? (
          <Skeleton className="size-14 shrink-0 rounded-full" />
        ) : (
          <Avatar src={avatar.data?.accessUrl ?? null} name={name} size="lg" />
        )}
        <div className="min-w-0 flex-1">
          <p className="wrap-anywhere text-md font-semibold text-ink">
            <span className="sr-only">用户名</span>{name}
          </p>
          {me.data && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="sr-only">账号状态</span>
              <StatusBadge tone={me.data.status === 'ACTIVE' ? 'ok' : 'neutral'}>
                {me.data.status === 'ACTIVE' ? '正常' : '已停用'}
              </StatusBadge>
              {!me.data.canUseApp && (
                <StatusBadge tone="warn">{labelOf(APP_ACCESS_REASON, me.data.appAccessReason)}</StatusBadge>
              )}
            </div>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 px-1 text-navy"
          aria-expanded={editingAvatar}
          aria-controls="account-avatar-options"
          disabled={upload.isPending || clear.isPending}
          onClick={() => setEditingAvatar(!editingAvatar)}
        >
          {editingAvatar ? '收起头像操作' : '管理头像'}
        </Button>
      </div>
      <div id="account-avatar-options" hidden={!editingAvatar}>
        {editingAvatar && (
          <div className="mt-3 space-y-2 border-t border-hairline pt-3">
            <p className="text-sm text-ink-2">头像用于活动名单与签到二维码，上传后会去掉拍摄位置等信息。</p>
            <div className="flex flex-wrap items-center gap-2">
              <FilePicker
                accept="image/*"
                label="更换头像"
                hint="图片，10 MB 以内"
                disabled={upload.isPending || clear.isPending}
                onPick={pick}
                className="min-w-0 flex-1"
              />
              {avatar.data?.accessUrl && (
                <Button
                  variant="ghost"
                  icon={<Trash2 size={16} />}
                  disabled={upload.isPending || clear.isPending}
                  onClick={() => setConfirmClear(true)}
                >
                  删除
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmClear}
        title="删除头像"
        description="删除后签到二维码与名单里会显示姓名首字。"
        confirmLabel="删除头像"
        danger
        loading={clear.isPending}
        onConfirm={() => clear.mutate()}
        onCancel={() => setConfirmClear(false)}
      />
    </Card>
  );
}

export default function AccountPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const demo = useSettings((state) => state.source) === 'mock';
  const account = useMyAccount();
  const phone = account.data?.phoneMasked;
  const maskedPhone = phone && /^(?:1\d{2}\*{4}\d{4}|\*{3})$/.test(phone) ? phone : undefined;
  const wechat = useMyWechat();
  const wecom = useMyWecom();
  const [wecomPending, setWecomPending] = useState<WecomBindPending | null>(
    () => (location.state as { wecomBind?: WecomBindPending } | null)?.wecomBind ?? null,
  );
  const [sheet, setSheet] = useState<SheetKind | null>(() => (wecomPending ? 'wecom' : null));

  // 回调页把 code / state 放进路由 state：取走后清掉，刷新不会重复提交。
  useEffect(() => {
    if (location.state === null) return;
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  const authorizeWecom = useAppMutation({
    mutationFn: async () =>
      (await api.auth.AuthControllerAuthorizeWecomBindSelf(wecomAuthorizeBody('/me/account'))).data,
    onSuccess: (data) => {
      openWecom(data.authorizeUrl, 'bind-self', '/me/account');
    },
  });

  const wechatMeta = wechat.isPending ? (
    <Skeleton className="h-4 w-16" />
  ) : wechat.isError ? (
    '读取失败'
  ) : wechat.data.bound ? (
    (asText(wechat.data.openidMasked) ?? '已绑定')
  ) : (
    '未绑定'
  );
  const wecomMeta = wecom.isPending ? (
    <Skeleton className="h-4 w-16" />
  ) : wecom.isError ? (
    '读取失败'
  ) : wecom.data.bound ? (
    '已绑定'
  ) : (
    '未绑定'
  );

  return (
    <div>
      <TopBar title="账号与安全" back="/me" />

      {account.isPending ? (
        <div className="space-y-3 px-4 pt-4" aria-hidden>
          <Skeleton className="h-44 rounded-card" />
          <Skeleton className="h-24 rounded-card" />
          <Skeleton className="h-48 rounded-card" />
        </div>
      ) : account.isError ? (
        <ErrorState title="读不到账号信息" error={account.error} onRetry={() => void account.refetch()} />
      ) : (
        <div className="space-y-5 pt-4 pb-8">
          <Section>
            <AccountHeader />
          </Section>

          <Section title="登录与绑定">
            <List>
              <ListRow
                title="登录密码"
                subtitle="修改后其他设备会退出登录"
                leading={<KeyRound size={18} className="text-ink-2" />}
                onClick={() => setSheet('password')}
              />
              <ListRow
                title="手机号"
                subtitle={
                  phone === null
                    ? '绑定后可用于登录和找回密码'
                    : maskedPhone ?? '暂时无法确认绑定状态'
                }
                leading={<Smartphone size={18} className="text-ink-2" />}
                meta={
                  phone === null
                    ? '未绑定'
                    : maskedPhone && (account.data.phoneVerified ? '已验证' : '未验证')
                }
                onClick={() => setSheet('phone')}
              />
              <ListRow
                title="微信"
                subtitle={
                  demo ? (
                    '绑定后可用微信登录'
                  ) : (
                    <span className="block whitespace-normal">
                      网页版暂不支持绑定或换绑，可使用手机号或企业微信登录。
                    </span>
                  )
                }
                leading={<MessageCircle size={18} className="text-ink-2" />}
                meta={wechatMeta}
                onClick={demo ? () => setSheet('wechat') : undefined}
              />
              <ListRow
                title="企业微信"
                subtitle={
                  wecom.isPending || wecom.isError
                    ? '企业微信登录'
                    : wecom.data.bound
                      ? '可用企业微信登录'
                      : '绑定后可用企业微信登录'
                }
                leading={<Building2 size={18} className="text-ink-2" />}
                meta={wecomMeta}
                onClick={() => {
                  setWecomPending(null);
                  setSheet('wecom');
                }}
              />
              <ListRow
                title="核验管理员协助换号"
                subtitle="已申请协助换号？由本人验证新号码"
                leading={<ShieldCheck size={18} className="text-ink-2" />}
                onClick={() => navigate('/phone-change', { state: { fromAccount: true } })}
              />
            </List>
          </Section>

          <Section title="账号资料">
            <Card>
              <KeyValue
                items={[
                  { label: '邮箱', value: asText(account.data.email) || '—' },
                  {
                    label: '最近登录',
                    value: <span className="tabular">{fmtDateTime(asText(account.data.lastLoginAt))}</span>,
                  },
                  { label: '关联队员', value: asText(account.data.linkedMemberId) ? '已关联' : '未关联' },
                  {
                    label: '队员端',
                    value: account.data.canUseApp ? <StatusBadge tone="ok">可用</StatusBadge> : '不可用',
                  },
                ]}
              />
            </Card>
          </Section>
        </div>
      )}

      {sheet === 'password' && <PasswordSheet onClose={() => setSheet(null)} />}
      {sheet === 'phone' && account.data && (
        <PhoneBindSheet bound={phone !== null} onClose={() => setSheet(null)} />
      )}
      {sheet === 'wechat' && demo && <DemoWechatBindSheet onClose={() => setSheet(null)} />}
      {sheet === 'wecom' && (
        <WecomBindSheet
          pending={wecomPending}
          binding={
            wecom.isPending ? 'loading' : wecom.isError ? 'error' : wecom.data.bound ? 'bound' : 'unbound'
          }
          maskedId={asText(wecom.data?.wecomUserIdMasked)}
          onClose={() => {
            setSheet(null);
            setWecomPending(null);
          }}
          onReauthorize={() => authorizeWecom.mutate()}
          onRetry={() => void wecom.refetch()}
        />
      )}
    </div>
  );
}
