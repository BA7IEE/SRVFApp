import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ContentReadListItemDto } from '@/api/generated/shared/types';
import type { NotificationReadListItemDto } from '@/api/generated/app/types';
import { api } from '@/api/client';
import { useAppMutation, useInfiniteList } from '@/lib/query';

/**
 * 通知与内容的查询键和 hooks。键以 ['notifications', ...] / ['contents', ...] 开头；
 * 未读数沿用共享键 qk.unreadCount（外壳的角标也在读）。
 */
export const feedKeys = {
  notifications: () => ['notifications', 'list'] as const,
  notification: (id: string) => ['notifications', 'detail', id] as const,
  subscriptions: (templateIds: string) => ['notifications', 'subscriptions', templateIds] as const,
  contents: (params: ContentQuery) => ['contents', 'list', params] as const,
  content: (id: string) => ['contents', 'detail', id] as const,
};

const FEED_PAGE_SIZE = 20;

export function useNotifications() {
  return useInfiniteList<NotificationReadListItemDto>(feedKeys.notifications(), (page) =>
    api.app
      .NotificationAppControllerList({ page, pageSize: FEED_PAGE_SIZE })
      .then((response) => response.data),
  );
}

export function useNotificationDetail(id: string) {
  return useQuery({
    queryKey: feedKeys.notification(id),
    // 关联活动可能已取消或不再可见。返回详情时按当前身份重新取入口。
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => (await api.app.NotificationAppControllerDetail(id)).data,
    enabled: id !== '',
  });
}

/** 标记已读（幂等）。成功后刷新通知列表、详情与未读角标。 */
export function useMarkNotificationRead() {
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: (id: string) =>
      api.app.NotificationAppControllerMarkRead(id).then((response) => response.data),
    showErrorToast: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
}

export interface ContentQuery {
  contentTypeCode?: string;
  keyword?: string;
  tags?: string[];
}

export function useContents(params: ContentQuery) {
  return useInfiniteList<ContentReadListItemDto>(feedKeys.contents(params), (page) =>
    api.app
      .ContentAppControllerList({ page, pageSize: FEED_PAGE_SIZE, ...params })
      .then((response) => response.data),
  );
}

export function useContentDetail(id: string) {
  return useQuery({
    queryKey: feedKeys.content(id),
    queryFn: async () => (await api.app.ContentAppControllerDetail(id)).data,
    enabled: id !== '',
  });
}

// ───────────────────────── 微信订阅提醒 ─────────────────────────

export interface WechatTemplate {
  templateId: string;
  label: string;
}

/**
 * 微信订阅模板由部署方配置：环境变量 VITE_WECHAT_SUBSCRIBE_TEMPLATES，逗号分隔，
 * 每项是 `模板ID` 或 `模板ID:名称`。后端没有面向队员的模板列表接口，所以未配置时不提供订阅入口
 * （站内通知不受影响），绝不凭模板 ID 猜测。
 */
export function wechatTemplates(): WechatTemplate[] {
  const raw =
    (import.meta.env as unknown as Record<string, string | undefined>).VITE_WECHAT_SUBSCRIBE_TEMPLATES ?? '';
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [templateId, ...label] = entry.split(':');
      return { templateId: templateId.trim(), label: label.join(':').trim() || templateId.trim() };
    })
    .filter((template) => template.templateId !== '');
}

export function useSubscriptionStatus(templateIds: string[]) {
  const key = templateIds.join(',');
  return useQuery({
    queryKey: feedKeys.subscriptions(key),
    queryFn: async () =>
      (await api.app.NotificationAppControllerSubscriptionStatus({ templateIds: key })).data,
    enabled: templateIds.length > 0,
  });
}

/** 只在用户真正授权之后上报：每次授权每个模板 +1，后端封顶。 */
export function useAckSubscriptions() {
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: (templateIds: string[]) =>
      api.app.NotificationAppControllerAckSubscriptions({ templateIds }).then((response) => response.data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'subscriptions'] });
    },
  });
}

interface WechatSubscribeOptions {
  tmplIds: string[];
  success: (result: Record<string, string>) => void;
  fail: (reason: unknown) => void;
}

interface WechatBridge {
  requestSubscribeMessage?: (options: WechatSubscribeOptions) => void;
}

/** 当前环境是否提供微信订阅授权（微信内置环境才有）。 */
export function canRequestWechatSubscribe(): boolean {
  const bridge = (globalThis as { wx?: WechatBridge }).wx;
  return typeof bridge?.requestSubscribeMessage === 'function';
}

/** 发起订阅授权，返回用户接受的模板 ID。 */
export function requestWechatSubscribe(templateIds: string[]): Promise<string[]> {
  const bridge = (globalThis as { wx?: WechatBridge }).wx;
  const request = bridge?.requestSubscribeMessage;
  if (typeof request !== 'function') return Promise.reject(new Error('当前环境不支持微信订阅授权'));
  return new Promise((resolve, reject) => {
    request.call(bridge, {
      tmplIds: templateIds,
      success: (result) => resolve(templateIds.filter((id) => result[id] === 'accept')),
      fail: reject,
    });
  });
}
