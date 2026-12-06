import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import { Button, Card, Spinner, TopBar } from '@/ui';
import { clearDirectScan, setDirectScan, shortScanUrl } from './direct-scan';
import { activityKeys } from './api';

export default function DirectScanPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [token] = useState(() => shortScanUrl(location.hash));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // 清除地址栏中的短码，避免后续页面和浏览器历史继续携带。
    navigate('/attendance/scan', { replace: true });
    const userId = useSession.getState().me?.userId;
    const identityVersion = authBridge.getIdentityVersion();
    clearDirectScan();
    if (!token || !userId) { queueMicrotask(() => setError('二维码无效，请重新扫码。')); return; }
    let active = true;
    void api.app.AppAttendanceQrReferenceControllerResolve({ qrToken: token }).then(({ data }) => {
      if (!active) return;
      if (authBridge.getIdentityVersion() !== identityVersion || useSession.getState().me?.userId !== userId) { setError('登录状态已变化，请重新扫码。'); return; }
      if (!/^[A-Za-z0-9_-]+$/.test(data.activityId) || !/^[A-Za-z0-9_-]+$/.test(data.sessionId) || !['check_in', 'check_out'].includes(data.actionCode)) {
        setError('二维码信息无效，请重新扫码。');
        return;
      }
      // 刚扫到的码必须对应新读回的本人状态，不能使用先前页面的缓存。
      queryClient.removeQueries({ queryKey: activityKeys.punchState(data.activityId, data.sessionId), exact: true });
      setDirectScan({ ...data, token, userId, identityVersion });
      navigate(`/activities/${data.activityId}/scan`, { replace: true });
    }, () => { if (active) setError('二维码无效、已过期或当前账号无法使用，请联系现场负责人。'); });
    return () => { active = false; };
  }, [navigate, queryClient, token]);

  return <div><TopBar title="扫码考勤" back={() => navigate('/activities', { replace: true })} /><div className="px-4 pt-6"><Card>{error ? <><p role="alert">{error}</p><Button className="mt-4" onClick={() => navigate('/activities', { replace: true })}>返回活动</Button></> : <p role="status"><Spinner size={16} /> 正在确认场次…</p>}</Card></div></div>;
}
