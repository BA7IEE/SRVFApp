import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { isApiError } from '@/api/errors';
import { withRequestIdentity } from '@/api/transport';
import { matchesTokenScanGeneration, ScanIdentityChangedError } from '@/auth/scan-generation';
import { takeWecomScanFragment } from '@/features/auth/wecom-flow';
import { useSession } from '@/auth/session';
import { Button, Card, Spinner, TopBar } from '@/ui';
import { clearDirectScan, setDirectScan, shortScanUrl } from './direct-scan';
import { activityKeys } from './api';

const signInAgain = '请重新登录，再扫描现场二维码。';
const identityChanged = '登录状态已变化，请确认当前账号后重新扫码。';
const resolveUnavailable = '暂时无法确认场次，请稍后重新扫码。';

function resolveErrorMessage(error: unknown): string {
  if (!isApiError(error)) return resolveUnavailable;
  if (error.isNetwork) return '网络连接失败，请检查网络后重新扫码。';
  if (error.isUnauthorized) return signInAgain;
  if (error.isRateLimited) return '扫码请求过于频繁，请稍等片刻后重新扫码。';
  if (error.status === 404 && error.code === 22084) {
    // 解析契约不区分过期、撤销及资格不足；不要透传服务端详情。
    return '无法使用此场次码，请核对报名账号，并扫描现场负责人展示的最新二维码。';
  }
  return resolveUnavailable;
}

export default function DirectScanPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [initialHash] = useState(location.hash);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // 清除地址栏中的短码，避免后续页面和浏览器历史继续携带。
    navigate('/attendance/scan', { replace: true });
    const userId = useSession.getState().me?.userId;
    const identityVersion = authBridge.getIdentityVersion();
    clearDirectScan();
    let active = true;
    const cancel = () => {
      active = false;
    };
    queueMicrotask(() => {
      if (!active) return;
      const resumed = takeWecomScanFragment();
      const hash = initialHash || resumed?.fragment;
      const tokenGeneration = initialHash ? undefined : resumed?.tokenGeneration;
      const token = hash ? shortScanUrl(hash) : null;
      if (!token || !userId) {
        const message = !hash
          ? '未收到二维码，请扫描现场负责人展示的二维码。'
          : !token
            ? '二维码格式无效，请重新扫描现场二维码。'
            : signInAgain;
        setError(message);
        return;
      }
      const sameIdentity = () =>
        matchesTokenScanGeneration(tokenGeneration) &&
        authBridge.getIdentityVersion() === identityVersion && useSession.getState().me?.userId === userId;
      if (!sameIdentity()) {
        setError(identityChanged);
        return;
      }
      void withRequestIdentity(sameIdentity,
        () => api.app.AppAttendanceQrReferenceControllerResolve({ qrToken: token })).then(
        ({ data }) => {
          if (!active) return;
          if (!sameIdentity()) {
            setError(identityChanged);
            return;
          }
          if (
            typeof data?.activityId !== 'string' ||
            !/^[A-Za-z0-9_-]+$/.test(data.activityId) ||
            typeof data.sessionId !== 'string' ||
            !/^[A-Za-z0-9_-]+$/.test(data.sessionId) ||
            !['check_in', 'check_out'].includes(data.actionCode)
          ) {
            setError(resolveUnavailable);
            return;
          }
          // 刚扫到的码必须对应新读回的本人状态，不能使用先前页面的缓存。
          queryClient.removeQueries({
            queryKey: activityKeys.punchState(data.activityId, data.sessionId),
            exact: true,
          });
          setDirectScan({ ...data, token, userId, identityVersion, tokenGeneration });
          navigate(`/activities/${data.activityId}/scan`, { replace: true });
        },
        (failure: unknown) => {
          if (active) setError(sameIdentity() && !(failure instanceof ScanIdentityChangedError) ? resolveErrorMessage(failure) : identityChanged);
        },
      );
    });
    return cancel;
  }, [navigate, queryClient, initialHash]);

  return (
    <div className="animate-rise">
      <TopBar title="扫码考勤" back={() => navigate('/activities', { replace: true })} />
      <div className="px-4 pt-6">
        <Card className="p-5">
          {error ? (
            <div className="space-y-4">
              <p role="alert" className="text-base leading-relaxed text-ink">
                {error}
              </p>
              <Button block onClick={() => navigate('/activities', { replace: true })}>
                返回活动
              </Button>
            </div>
          ) : (
            <p role="status" className="flex items-center justify-center gap-2.5 py-6 text-sm font-medium text-ink-2">
              <Spinner size={18} className="text-brand" />
              <span>正在确认场次…</span>
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
