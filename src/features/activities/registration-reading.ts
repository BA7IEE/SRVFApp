import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { authBridge } from '@/api/auth-bridge';

type Position = { key: string; id: string };

// 只记本次登录最近打开的记录。刷新、换人和外部深链仍由已校验的状态参数返回。
function positionKey() {
  return ['registration-position', authBridge.getIdentityVersion()];
}

export function useRegistrationPosition() {
  const client = useQueryClient();
  const { key } = useLocation();
  const cacheKey = positionKey();
  const saved = client.getQueryData<Position>(cacheKey);
  return {
    key,
    selected: saved?.key === key ? saved.id : undefined,
    remember: (id: string) => client.setQueryData<Position>(cacheKey, { key, id }),
  };
}

export function useRegistrationReturn(id: string) {
  const client = useQueryClient();
  const { state } = useLocation();
  const navigate = useNavigate();
  if (!state?.registrationListKey) return;
  const saved = client.getQueryData<Position>(positionKey());
  if (saved?.key === state.registrationListKey && saved?.id === id) return () => navigate(-1);
}

// 等路由完成回顶及本轮读取后再定位。等待中用户已经操作就不抢焦点。
export function useRegistrationFocus(waiting: boolean, initial?: string | number) {
  const target = useRef(initial);
  useEffect(() => {
    const cancel = () => { target.current = undefined; };
    const events = ['pointerdown', 'touchstart', 'wheel', 'keydown'];
    events.forEach((event) => window.addEventListener(event, cancel, true));
    return () => events.forEach((event) => window.removeEventListener(event, cancel, true));
  }, []);
  useEffect(() => {
    if (waiting || target.current === undefined) return;
    const frame = requestAnimationFrame(() => {
      if (target.current === undefined) return;
      const node = document.querySelector<HTMLElement>('[data-registration-error] button')
        ?? (typeof target.current === 'number'
          ? document.querySelector<HTMLElement>(`[data-registration-index="${target.current}"]`)
          : document.getElementById(target.current))
        ?? document.querySelector<HTMLElement>('[data-registration-filters] [aria-pressed="true"]');
      target.current = undefined;
      node?.focus({ preventScroll: true });
      node?.scrollIntoView?.({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  });
  return (destination: string | number) => { target.current = destination; };
}
