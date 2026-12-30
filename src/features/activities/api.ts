import { useSession } from '@/auth/session';
import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { isResultUnknown } from '@/api/errors';
import { authBridge } from '@/api/auth-bridge';
import { useInfiniteList } from '@/lib/query';
import type {
  AppActivityPunchDto,
  AppActivityRegistrationCommandDto,
  AppMyActivityListItemDto,
  AppRegistrationUploadAttachmentDto,
  DeclineAppMyActivityInvitationDto,
  UpsertActivityFeedbackDto,
} from '@/api/generated/app/types';
import { withRequestIdentity, withSignal } from '@/api/transport';
import { useAppMutation } from '@/lib/query';

/**
 * 活动域的查询键与列表 hook。
 * 详情、报名、签到等 hook 由本域实现者继续往这里加；键统一以 ['activities', ...] 开头。
 */
export const activityKeys = {
  all: ['activities'] as const,
  available: () => ['activities', 'available'] as const,
  directory: (params: { q?: string; type?: string; date?: string }) => ['activities', 'directory', params] as const,
  mine: (status?: string) => ['activities', 'mine', status ?? 'all'] as const,
  detail: (activityId: string) => ['activities', 'detail', activityId] as const,
  terminatedCheckout: (activityId: string, identityVersion: number) => ['terminated-checkout', activityId, identityVersion] as const,
  positions: (activityId: string) => ['activities', 'positions', activityId] as const,
  insurance: (activityId: string) => ['activities', 'insurance', activityId] as const,
  feedback: (activityId: string) => ['activities', 'feedback', activityId] as const,
  punchState: (activityId: string, sessionId: string) => ['activities', 'punch-state', activityId, sessionId] as const,
  myRegistrations: (statusCode?: string) => ['activities', 'my-registrations', statusCode ?? 'all'] as const,
  myRegistration: (registrationId: string) => ['activities', 'my-registration', registrationId] as const,
  /** 我在某活动上的那一行（/my/activities 每活动一行，按活动查）。 */
  myActivity: (activityId: string) => ['activities', 'my-activity', activityId] as const,
  credential: () => ['activities', 'credential'] as const,
};

const PAGE_SIZE = 20;

/** 报名开放的活动按本人可见范围返回，实际报名另行核对资格。 */
export function useAvailableActivities(enabled = true) {
  const query = useInfiniteList(
    activityKeys.available(),
    (page) => api.app.AppActivitiesControllerListAvailable({ page, pageSize: PAGE_SIZE }).then((response) => response.data),
    enabled,
  );
  const { data, refetch, dataUpdatedAt } = query;
  // 跨过截止时重新取所有已加载页。时间仅用来触发刷新，成员范围和总数仍由服务端决定。
  useEffect(() => {
    if (!enabled || !data) return;
    let next = Infinity;
    for (const page of data.pages) {
      for (const row of page.items) {
        for (const value of [row.endAt, row.registrationDeadline]) {
          if (typeof value !== 'string') continue;
          const at = Date.parse(value);
          if (at >= dataUpdatedAt) next = Math.min(next, at);
        }
      }
    }
    if (!Number.isFinite(next)) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = next + 1 - Date.now();
      if (delay <= 0) void refetch({ cancelRefetch: false });
      else timer = setTimeout(schedule, Math.min(delay, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [enabled, data, dataUpdatedAt, refetch]);
  return query;
}

/** 内部活动目录：q 匹配标题，type 为精确的活动子类型 code，date 为 UTC 自然日。 */
export function useDirectoryActivities(params: { q?: string; type?: string; date?: string }, enabled = true) {
  return useInfiniteList(
    activityKeys.directory(params),
    (page) => api.app.AppActivitiesControllerListDirectory({ page, pageSize: PAGE_SIZE, ...params }).then((response) => response.data),
    enabled,
  );
}

/** 我的活动：每活动一行，带本人报名状态。 */
export function useMyActivities(registrationStatusCode?: string, enabled = true) {
  return useInfiniteList(
    activityKeys.mine(registrationStatusCode),
    (page) =>
      api.app.AppMyRegistrationsControllerListMyActivities({ page, pageSize: PAGE_SIZE, registrationStatusCode }).then((response) => response.data),
    enabled,
  );
}

// ───────────────────────── 详情 ─────────────────────────

/** 活动详情（队员视角；未发布 / 已结束 / 不可见统一 404）。 */
export function useActivityDetail(activityId: string | undefined) {
  return useQuery({
    queryKey: activityKeys.detail(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppActivitiesControllerFindOne(activityId ?? '')).then((r) => r.data),
    enabled: !!activityId,
    refetchOnMount: 'always',
  });
}

/** 重开附件会话之前重读本人及活动，不复用进入页面时的资格快照。 */
export async function readRegistrationActivity(activityId: string) {
  const { me, reloadIdentity } = useSession.getState();
  const version = authBridge.getIdentityVersion();
  const stillMe = () => {
    const current = useSession.getState();
    return current.status === 'authenticated' && version === authBridge.getIdentityVersion() &&
      !!me?.memberId && current.me?.memberId === me.memberId && current.me.userId === me.userId;
  };
  await reloadIdentity();
  if (!stillMe()) return null;
  const { data } = await api.app.AppActivitiesControllerFindOne(activityId);
  return stillMe() && data.id === activityId ? data : null;
}

/** 仅在公开详情不存在时查询本人仍有开放服务段的终止活动。 */
export function useTerminatedCheckout(activityId: string | undefined, enabled: boolean, view: 'entry' | 'scan' = 'entry') {
  const identityVersion = authBridge.getIdentityVersion();
  const key = activityKeys.terminatedCheckout(activityId ?? '', identityVersion);
  return useQuery({
    // 详情页通常先挂载，公开详情返回 404 后才启用查询，此时必须复核在场资格。
    // 扫码页独立保留当次上下文，避免签退后的活动刷新冲掉成功回执。
    queryKey: view === 'scan' ? [...key, 'scan'] : key,
    gcTime: 0,
    staleTime: view === 'scan' ? Infinity : 0,
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppTerminatedCheckoutControllerContext(activityId ?? '')).then((r) => {
        if (authBridge.getIdentityVersion() !== identityVersion) throw new Error('登录状态已变化');
        return r.data;
      }),
    enabled: !!activityId && enabled,
    retry: false,
    refetchOnMount: 'always',
  });
}

/** 公开报名岗位：含余量与本人是否可报。 */
export function useActivityPositions(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: activityKeys.positions(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppActivitiesControllerListPositions(activityId ?? '')).then(
        (r) => r.data,
      ),
    enabled: enabled && !!activityId,
  });
}

/** 报名保险资格：活动要求保险时，本人是否有覆盖活动日期的有效保险。 */
export function useRegistrationInsurance(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: activityKeys.insurance(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppActivitiesControllerRegistrationInsurance(activityId ?? '')).then(
        (r) => r.data,
      ),
    enabled: enabled && !!activityId,
  });
}

// ───────────────────────── 我的报名 ─────────────────────────

const LOOKUP_PAGE_SIZE = 100;
const LOOKUP_MAX_PAGES = 10;

/** 逐页找「我的活动」里指定活动的那一行；找不到返回 null。 */
async function findMyActivity(activityId: string): Promise<AppMyActivityListItemDto | null> {
  for (let page = 1; page <= LOOKUP_MAX_PAGES; page += 1) {
    const result = (
      await api.app.AppMyRegistrationsControllerListMyActivities({ page, pageSize: LOOKUP_PAGE_SIZE })
    ).data;
    // 生成器把分页信封的 items 标成了 unknown[][]，与具体 DTO 数组取交后按 DTO 读。
    const items: AppMyActivityListItemDto[] = result.items;
    const hit = items.find((item) => item.activityId === activityId);
    if (hit) return hit;
    if (page * result.pageSize >= result.total) return null;
  }
  return null;
}

/** 我在某活动上的报名摘要（状态 + 报名 id）；没报过名返回 null。 */
export function useMyActivity(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: activityKeys.myActivity(activityId ?? ''),
    queryFn: ({ signal }) => withSignal(signal, () => findMyActivity(activityId ?? '')),
    enabled: enabled && !!activityId,
    refetchOnMount: 'always',
  });
}

/** 我的报名列表（可按状态过滤）。 */
export function useMyRegistrations(statusCode?: string, enabled = true) {
  return useInfiniteList(
    activityKeys.myRegistrations(statusCode),
    (page) =>
      api.app
        .AppMyRegistrationsControllerListMy({ page, pageSize: PAGE_SIZE, statusCode })
        .then((response) => response.data),
    enabled,
  );
}

/** 我的报名详情。 */
export function useMyRegistration(registrationId: string | undefined) {
  return useQuery({
    queryKey: activityKeys.myRegistration(registrationId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppMyRegistrationsControllerFindMy(registrationId ?? '')).then(
        (r) => r.data,
      ),
    enabled: !!registrationId,
    refetchOnMount: 'always',
  });
}

/** 活动域的写操作成功后统一失效：详情、名额、我的报名、我的活动、打卡状态。 */
function useActivityInvalidation() {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: activityKeys.all }), [queryClient]);
}

/** 取消本人报名。离线时不排队，避免恢复网络后跨过开始时刻自动提交。 */
export function useCancelMyRegistration() {
  const invalidate = useActivityInvalidation();
  return useAppMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: ({ registrationId, cancelReason }: { registrationId: string; cancelReason?: string }) =>
      api.app
        .AppMyRegistrationsControllerCancelMy(registrationId, { cancelReason })
        .then((response) => response.data),
    successMessage: '报名已取消',
    onSuccess: () => invalidate(),
  });
}

// ───────────────────────── 报名主链 ─────────────────────────

/** 提交报名（canonical 主链，带 operationKey）。 */
export function useSubmitRegistration(activityId: string, { showErrorToast = true } = {}) {
  const invalidate = useActivityInvalidation();
  return useAppMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: (body: AppActivityRegistrationCommandDto) =>
      api.app.AppActivityRegistrationsControllerSubmit(activityId, body).then((response) => response.data),
    successMessage: '报名已提交',
    showErrorToast,
    onSuccess: () => invalidate(),
    onError: (error) => {
      if (isResultUnknown(error)) void invalidate();
    },
  });
}

/** 创建一次性报名附件上传会话；token 仅本次返回，只留在内存里。 */
export function useCreateUploadSession(activityId: string) {
  return useAppMutation({
    networkMode: 'always',
    retry: false,
    showErrorToast: false, // 附件题内展示错误，重选时随字段清除。
    mutationFn: () =>
      api.app.AppRegistrationUploadSessionsControllerCreate(activityId).then((response) => response.data),
  });
}

/** 经后端中转上传一个附件（multipart）。 */
export function useUploadRegistrationFile(activityId: string) {
  return useAppMutation({
    networkMode: 'always',
    retry: false,
    showErrorToast: false, // 附件题内展示错误，重选时随字段清除。
    mutationFn: async ({ sessionId, token, file }: { sessionId: string; token: string; file: File }) => {
      const form = new FormData();
      form.set('token', token);
      form.set('file', file);
      const path = `/api/app/v1/activities/${encodeURIComponent(activityId)}/registration-upload-sessions/${encodeURIComponent(sessionId)}/files`;
      return (await api.form<AppRegistrationUploadAttachmentDto>(path, form)).data;
    },
  });
}

// ───────────────────────── 邀请 ─────────────────────────

/** 接受邀请并提交报名。 */
export function useAcceptInvitation({ showErrorToast = true } = {}) {
  const invalidate = useActivityInvalidation();
  return useAppMutation({
    networkMode: 'always',
    retry: false,
    showErrorToast,
    mutationFn: ({ invitationId, body }: { invitationId: string; body: AppActivityRegistrationCommandDto }) =>
      api.app.AppMyActivityInvitationsControllerAccept(invitationId, body).then((response) => response.data),
    successMessage: '已接受邀请',
    onSuccess: () => invalidate(),
    onError: (error) => {
      if (isResultUnknown(error)) void invalidate();
    },
  });
}

/** 谢绝邀请。 */
export function useDeclineInvitation() {
  const invalidate = useActivityInvalidation();
  return useAppMutation({
    mutationFn: ({ invitationId, body }: { invitationId: string; body: DeclineAppMyActivityInvitationDto }) =>
      api.app.AppMyActivityInvitationsControllerDecline(invitationId, body).then((response) => response.data),
    successMessage: '已谢绝邀请',
    onSuccess: () => invalidate(),
  });
}

// ───────────────────────── 反馈 ─────────────────────────

/** 本人活动评价与提交窗口。 */
export function useActivityFeedback(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: activityKeys.feedback(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppActivityFeedbacksControllerGetMine(activityId ?? '')).then(
        (r) => r.data,
      ),
    enabled: enabled && !!activityId,
    // 完结和资格由服务端判定，不为尚未完结自动重试。
    retry: false,
  });
}

/** 创建或更新本人评价。 */
export function useUpsertFeedback(activityId: string) {
  const queryClient = useQueryClient();
  const invalidate = useActivityInvalidation();
  return useAppMutation({
    mutationFn: (body: UpsertActivityFeedbackDto) =>
      api.app.AppActivityFeedbacksControllerUpsertMine(activityId, body).then((response) => response.data),
    successMessage: '评价已保存',
    onSuccess: (data) => {
      queryClient.setQueryData(activityKeys.feedback(activityId), data);
      void invalidate();
    },
  });
}

// ───────────────────────── 签到 ─────────────────────────

/** 本人在某场次的打卡状态；没有参与身份时后端返回 22076。 */
export function usePunchState(activityId: string, sessionId: string, enabled = true) {
  return useQuery({
    queryKey: activityKeys.punchState(activityId, sessionId),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppActivityPunchesControllerState(activityId, sessionId)).then(
        (r) => r.data,
      ),
    enabled: enabled && !!activityId && !!sessionId,
    retry: false,
  });
}

/** 本人签到 / 签退。 */
type PunchCommand = AppActivityPunchDto & { checkIdentity?: () => boolean };

export function usePunch(activityId: string, sessionId: string) {
  const invalidate = useActivityInvalidation();
  const checkIn = useAppMutation({
    showErrorToast: false,
    mutationFn: ({ checkIdentity, ...body }: PunchCommand) =>
      withRequestIdentity(checkIdentity, () =>
        api.app.AppActivityPunchesControllerCheckIn(activityId, sessionId, body).then((response) => response.data),
      ),
    onSuccess: () => invalidate(),
  });
  const checkOut = useAppMutation({
    showErrorToast: false,
    mutationFn: ({ checkIdentity, ...body }: PunchCommand) =>
      withRequestIdentity(checkIdentity, () =>
        api.app.AppActivityPunchesControllerCheckOut(activityId, sessionId, body).then((response) => response.data),
      ),
    onSuccess: () => invalidate(),
  });
  return { checkIn, checkOut };
}

// ───────────────────────── 成员凭证 ─────────────────────────

export const MEMBER_CREDENTIAL_PATH = '/api/app/v1/my/attendance-member-credential/render';

/** 凭证自动轮换的间隔（毫秒）：早于后端的有效期，保证屏幕上始终是有效码。 */
export const MEMBER_CREDENTIAL_REFRESH_MS = 45_000;

/**
 * 本人成员凭证的 SVG。只在内存里保留（gcTime 0），不解析、不落盘、不打印。
 */
export function useMemberCredential(enabled = true) {
  return useQuery({
    queryKey: activityKeys.credential(),
    queryFn: () => api.svg(MEMBER_CREDENTIAL_PATH),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: MEMBER_CREDENTIAL_REFRESH_MS,
    refetchIntervalInBackground: false,
    // 切回页面时立即换新码，避免展示过期的凭证。
    refetchOnWindowFocus: true,
  });
}
