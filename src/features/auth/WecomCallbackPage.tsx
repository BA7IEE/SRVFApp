import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/api/client';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession, useSessionStatus } from '@/auth/session';
import { asText } from '@/lib/nullable';
import { WECOM_INTENT_BIND, WECOM_INTENT_BIND_SELF, WECOM_INTENT_KEY } from '@/features/me/api';
import { Button, ButtonLink, Card, Spinner, toast } from '@/ui';

/** 只接受站内相对路径，避免授权参数把用户带到外部站点。 */
function safePath(value: string | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  return value;
}

/** 读一次就删：意图只在这次授权里有效。 */
function takeIntent(): string | null {
  try {
    const value = sessionStorage.getItem(WECOM_INTENT_KEY);
    sessionStorage.removeItem(WECOM_INTENT_KEY);
    return value;
  } catch {
    return null;
  }
}

function markIntent(intent: string | null): void {
  if (!intent) return;
  try {
    sessionStorage.setItem(WECOM_INTENT_KEY, intent);
  } catch {
    /* 存储不可用：回调页会按登录处理 */
  }
}

export default function WecomCallbackPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const sessionMode = useSettings((state) => state.sessionMode);
  const loginWithWecom = useSession((state) => state.loginWithWecom);
  const authenticated = useSessionStatus() === 'authenticated';
  const started = useRef(false);
  const intentRef = useRef<string | null>(null);
  const code = params.get('code') ?? '';
  const state = params.get('state') ?? '';
  const missing = !code || !state;
  const [phase, setPhase] = useState<'working' | 'failed'>(missing ? 'failed' : 'working');
  const [reason, setReason] = useState<string | null>(
    missing ? '回调地址里缺少授权参数，请重新发起授权。' : null,
  );

  useEffect(() => {
    // 授权 code / state 是一次性的：StrictMode 下 effect 会跑两次，必须只消费一次。
    if (started.current) return;
    started.current = true;
    const intent = takeIntent();
    intentRef.current = intent;
    // 授权参数不留在地址栏（不进历史、不被复制分享）。
    navigate(location.pathname, { replace: true });
    if (missing) return;

    const fail = (message: string) => {
      setPhase('failed');
      setReason(message);
    };

    if (intent === WECOM_INTENT_BIND_SELF) {
      // 本人换绑：code / state 交给「账号与安全」页，由它做身份验证后提交，这里不消费。
      navigate('/me/account', { replace: true, state: { wecomBind: { code, state } } });
      return;
    }

    if (intent === WECOM_INTENT_BIND) {
      // 登录时发现身份未绑定：这次授权要拿绑定票据，所以直接读登录接口的响应。
      if (sessionMode === 'h5') {
        fail('H5 Cookie 会话下无法完成企业微信绑定，请到设置里改用 Token 会话后再试。');
        return;
      }
      void api.auth.AuthControllerLoginByWecom({ code, state }).then(
        ({ data }) => {
          if (data.bindingRequired) {
            navigate('/auth/bind', {
              replace: true,
              state: { mode: 'wecom', bindingTicket: asText(data.bindingTicket) },
            });
            return;
          }
          toast.info('这个企业微信身份已经绑定账号', '请直接登录');
          navigate('/login', { replace: true });
        },
        (error: unknown) => fail(errorMessage(error)),
      );
      return;
    }

    void loginWithWecom(code, state).then(
      ({ returnPath, bindingRequired, bindingTicket }) => {
        if (bindingRequired) {
          // 登录时发现身份未绑定：这次授权已经换到绑定票据，直接带去绑定页。
          navigate('/auth/bind', {
            replace: true,
            state: { mode: 'wecom', bindingTicket, returnPath: safePath(returnPath) },
          });
          return;
        }
        navigate(safePath(returnPath), { replace: true });
      },
      (error: unknown) => fail(errorMessage(error)),
    );
  }, [code, state, missing, location.pathname, navigate, loginWithWecom, sessionMode]);

  const retry = () => {
    const intent = intentRef.current;
    const authorize =
      intent === WECOM_INTENT_BIND_SELF
        ? api.auth.AuthControllerAuthorizeWecomBindSelf({ returnPath: '/me/account' })
        : api.auth.AuthControllerAuthorizeWecomLogin({ returnPath: '/' });
    void authorize.then(
      ({ data }) => {
        markIntent(intent);
        window.location.assign(data.authorizeUrl);
      },
      (error: unknown) => setReason(errorMessage(error)),
    );
  };

  if (phase === 'working') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Spinner size={22} className="text-ink-3" />
        <p className="text-sm text-ink-2">正在完成企业微信授权…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col justify-center px-4">
      <Card>
        <h1 className="text-md font-semibold text-ink">企业微信授权没有完成</h1>
        <p role="alert" className="mt-1.5 text-sm text-ink-2">
          {reason ?? '请重新发起一次授权。'}
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <Button block onClick={retry}>
            重新发起授权
          </Button>
          <ButtonLink to={authenticated ? '/me/account' : '/login'} variant="secondary" block>
            {authenticated ? '返回账号与安全' : '返回登录页'}
          </ButtonLink>
        </div>
      </Card>
    </div>
  );
}
