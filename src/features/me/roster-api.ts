import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { AppGroupRosterMemberDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { withSignal } from '@/api/transport';
import { useMe } from '@/auth/session';
import { useInfiniteList } from '@/lib/query';

/** 按当前会话查询任职选项。离开页面即撤下名单，返回前台必须重新核对。 */
export function useRosterChoices(surface: 'entry' | 'page') {
  const me = useMe();
  const source = useSettings((settings) => settings.source);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [visit, setVisit] = useState(0);
  const enabled = source === 'real' && !!me?.canUseApp;
  useEffect(() => {
    if (!enabled) return;
    const hide = () => setVisible(false);
    const resume = () => {
      if (document.hidden) return;
      setVisit((value) => value + 1);
      setVisible(true);
    };
    const changed = () => (document.hidden ? hide() : resume());
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('pagehide', hide);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('pagehide', hide);
    };
  }, [enabled]);
  const result = useQuery({
    queryKey: ['me', 'group-rosters', me?.userId, me?.memberId, surface, visit],
    enabled: enabled && visible,
    queryFn: async ({ signal }) =>
      (await withSignal(signal, () => api.app.AppGroupRosterControllerOptions())).data,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const pending = enabled && (!visible || result.isPending || result.isFetching);
  return {
    pending,
    groups: enabled && !pending && result.isSuccess ? result.data : [],
    error: result.error,
    checkedAt: result.dataUpdatedAt,
    refresh: () => setVisit((value) => value + 1),
  };
}

export function useGroupMembers(groupId: string, checkedAt: number, keyword: string) {
  const me = useMe();
  return useInfiniteList<AppGroupRosterMemberDto>(
    ['me', 'group-roster-members', me?.userId, me?.memberId, groupId, checkedAt, keyword],
    async (page) =>
      (
        await api.app.AppGroupRosterControllerList(groupId, {
          page,
          pageSize: 10,
          ...(keyword ? { keyword } : {}),
        })
      ).data,
    !!me?.canUseApp && !!groupId,
    { gcTime: 0 },
  );
}
