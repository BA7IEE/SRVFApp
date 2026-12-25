import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type {
  AppGroupRosterMemberDto,
  AppGroupRosterOptionDto,
  AppSupervisedRosterMemberDto,
  AppSupervisedRosterOptionDto,
} from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { withSignal } from '@/api/transport';
import { useMe } from '@/auth/session';
import { useInfiniteList } from '@/lib/query';

export interface RosterChoice {
  kind: 'group' | 'supervised';
  id: string;
  key: string;
  label: string;
}

function rosterChoices(groups: AppGroupRosterOptionDto[], supervised: AppSupervisedRosterOptionDto[]) {
  const choices: RosterChoice[] = [
    ...groups.map(({ groupId, departmentName, groupName }) => ({
      kind: 'group' as const,
      id: groupId,
      key: 'group:' + groupId,
      label: (supervised.length ? '本组 · ' : '') + departmentName + ' · ' + groupName,
    })),
    ...supervised.map(({ organizationId, organizationName, includeDescendants }) => ({
      kind: 'supervised' as const,
      id: organizationId,
      key: 'supervised:' + organizationId,
      label: '分管 · ' + organizationName + (includeDescendants ? '（含下级）' : '（仅本级）'),
    })),
  ];
  // 只用稳定序号区分显示名，不从名称或序号反推授权范围。
  return choices.map((item) => {
    const same = choices.filter((choice) => choice.label === item.label);
    if (same.length < 2) return item;
    return { ...item, label: item.label + '（' + (same.indexOf(item) + 1) + '）' };
  });
}

async function loadChoices() {
  const [groups, supervised] = await Promise.all([
    api.app.AppGroupRosterControllerOptions(),
    api.app.AppSupervisedRosterControllerOptions().catch((error: unknown) => {
      // 175 版没有分管与电话接口，保留原有小组名册。鉴权和网络错误不得伪装成空名单。
      if (isApiError(error) && error.isNotFound) return null;
      throw error;
    }),
  ]);
  const hasSupervised = !!supervised?.data.length;
  return {
    choices: rosterChoices(groups.data, supervised?.data ?? []),
    title: hasSupervised
      ? groups.data.length
        ? '队员名册'
        : '分管名册'
      : groups.data.length
        ? '本组名册'
        : '队员名册',
    contactEnabled: supervised !== null,
  };
}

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
    queryKey: ['me', 'group-rosters', me?.userId, me?.memberId, me?.role, surface, visit],
    enabled: enabled && visible,
    queryFn: ({ signal }) => withSignal(signal, loadChoices),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const pending = enabled && (!visible || result.isPending || result.isFetching);
  const data = enabled && !pending && result.isSuccess ? result.data : null;
  return {
    pending,
    choices: data?.choices ?? [],
    title: data?.title ?? '队员名册',
    contactEnabled: data?.contactEnabled ?? false,
    error: result.error,
    checkedAt: [me?.userId, me?.memberId, me?.role, visit, result.dataUpdatedAt].join(':'),
    refresh: () => setVisit((value) => value + 1),
  };
}

export function useRosterMembers(choice: RosterChoice, checkedAt: string, keyword: string) {
  const me = useMe();
  return useInfiniteList<AppGroupRosterMemberDto | AppSupervisedRosterMemberDto>(
    ['me', 'group-roster-members', checkedAt, choice.key, keyword],
    async (page) => {
      const query = { page, pageSize: 10, ...(keyword ? { keyword } : {}) };
      return choice.kind === 'group'
        ? (await api.app.AppGroupRosterControllerList(choice.id, query)).data
        : (await api.app.AppSupervisedRosterControllerList(choice.id, query)).data;
    },
    !!me?.canUseApp && !!choice.id,
    { gcTime: 0 },
  );
}

// 单次读取直接交给当前页面，不放入查询、变更或持久化缓存。
export async function readRosterContact(choice: RosterChoice, memberNo: string, signal: AbortSignal) {
  const response = await withSignal(signal, () =>
    choice.kind === 'group'
      ? api.app.AppGroupRosterControllerContact(choice.id, { memberNo })
      : api.app.AppSupervisedRosterControllerContact(choice.id, { memberNo }),
  );
  return response.data.mobile;
}
