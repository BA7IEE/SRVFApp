import { useEffect, useMemo, useRef, useState } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type {
  AppManagedActivityDetailDto as Detail,
  AppMyActivityPublishReviewWithdrawalDto as Receipt,
  AppMyPendingActivityPublishReviewDto as Review,
  PageResult,
} from '@/api/generated/app/types';
import { withRequestIdentity } from '@/api/transport';
import { useSession } from '@/auth/session';
import { bj } from '@/lib/format';
import { useOnline } from '@/lib/hooks';
import { flattenPages, useAppMutation, useInfiniteList } from '@/lib/query';
import { manageKeys } from './api';
import { useManagementScope } from './managed-access';

type Issue = 'identity' | 'unavailable' | 'denied' | 'failed' | 'changed';
class ReadIssue extends Error {
  constructor(readonly kind: Issue) {
    super(kind);
  }
}
type Result =
  | { kind: 'unknown' | 'changed' | 'not-sent' | 'rejected'; item: Review; priorUnknown?: boolean }
  | { kind: 'received'; item: Review; beforeRead: number }
  | { kind: 'unavailable' | 'denied' | 'identity' };
type Viewer = ReturnType<typeof useManagementScope>;
export type OwnReviews = ReturnType<typeof useOwnReviews>;

function accessIssue(error: unknown) {
  if (!isApiError(error)) return;
  if (error.isForbidden || error.isUnauthorized) return 'denied';
  if ((error.isNotFound && error.code !== 20004) || error.status === 405 || error.status === 501)
    return 'unavailable';
}

export function reviewTitle(item: Review) {
  return item.title?.trim() || '未提供活动标题';
}

export function reviewLabel(item: Review) {
  return `${item.requestType === 'initial' ? '发布' : '变更'}申请 · 第 ${item.requestVersion} 版`;
}

export function submittedTime(item: Review) {
  return bj(item.submittedAt).format('YYYY-MM-DD HH:mm:ss');
}

function validItem(item: Review) {
  const identifier = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);
  return (
    item &&
    identifier(item.id) &&
    identifier(item.activityId) &&
    (item.requestType === 'initial' || item.requestType === 'change') &&
    Number.isSafeInteger(item.requestVersion) &&
    item.requestVersion > 0 &&
    typeof item.submittedAt === 'string' &&
    Number.isFinite(Date.parse(item.submittedAt)) &&
    (item.title === null || typeof item.title === 'string')
  );
}

function sameViewer(viewer: Viewer) {
  const { status, me } = useSession.getState();
  return (
    status === 'authenticated' &&
    authBridge.getIdentityVersion() === viewer.version &&
    !!me?.canUseApp &&
    me.userId === viewer.userId &&
    me.memberId === viewer.memberId
  );
}

type Session = ReturnType<typeof useSession.getState>;

// loadIdentity 在同一次读取中更新本人资料和能力。单独续期不会更新这两项。
// 这个判断只适用于 sameViewer 已核对的当前账号、队员和登录代次。
function identityVerified(previous: Session, next: Session) {
  return (
    previous === next ||
    (!!next.me &&
      next.me !== previous.me &&
      !!next.capabilities &&
      next.capabilities !== previous.capabilities)
  );
}

const listSize = 20;
const checkSize = 100;
async function readPage(
  page: number,
  pageSize: number,
  viewer: Viewer,
  signal?: AbortSignal,
): Promise<PageResult<Review>> {
  const check = () => {
    signal?.throwIfAborted();
    if (!sameViewer(viewer)) throw new IdentityChangedError();
  };
  check();
  const { data } = await api.app.AppMyActivityPublishReviewsControllerPending({ page, pageSize });
  check();
  if (
    !data ||
    data.page !== page ||
    data.pageSize !== pageSize ||
    !Number.isSafeInteger(data.total) ||
    data.total < 0 ||
    !Array.isArray(data.items) ||
    data.items.length !== Math.min(pageSize, Math.max(0, data.total - (page - 1) * pageSize)) ||
    !data.items.every(validItem)
  )
    throw new ReadIssue('failed');
  const items: Review[] = data.items;
  return { page, pageSize, total: data.total, items };
}

// 各页是不同时间读取的。总数变化、重复或矛盾的记录需重新读取，不能拼成一份可操作的列表。
function checkPages(pages?: PageResult<Review>[]) {
  const items = flattenPages(pages);
  const total = pages?.[0]?.total ?? 0;
  const changed =
    pages?.some((p) => p.total !== total) || new Set(items.map((r) => r.id)).size !== items.length;
  const labels = new Map<string, number>();
  // 仅比较屏幕上能分辨的信息。原题、申请号和确认快照均不改写。
  const label = (r: Review) => {
    const title = reviewTitle(r)
      .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim();
    return JSON.stringify([title || '未提供活动标题', reviewLabel(r), submittedTime(r)]);
  };
  for (const row of items) labels.set(label(row), (labels.get(label(row)) ?? 0) + 1);
  const ambiguous = new Set(items.filter((r) => labels.get(label(r)) !== 1).map((r) => r.id));
  return { items, total, changed, ambiguous, more: items.length < total };
}

type RequestRef = Pick<Review, 'id' | 'activityId' | 'requestType' | 'requestVersion'>;

function sameReview(item: RequestRef, other: Receipt | Review) {
  return (
    other &&
    item.id === other.id &&
    item.activityId === other.activityId &&
    item.requestType === other.requestType &&
    item.requestVersion === other.requestVersion
  );
}

export function sameSnapshot(item: Review, other: Review) {
  return sameReview(item, other) && item.submittedAt === other.submittedAt && item.title === other.title;
}

function actionable(item: Review, detail?: Detail) {
  if (!detail) return true;
  const { activity, publishReview: review } = detail;
  return (
    activity.id === item.activityId &&
    review?.status === 'pending' &&
    review.latestRequestId === item.id &&
    review.requestType === item.requestType &&
    (item.requestType === 'initial' ? activity.statusCode === 'draft' : activity.statusCode === 'published')
  );
}

/** 两处清单与原活动详情共用本人查询。只把选中时的原申请交给写接口，拒绝按活动找新单。 */
export function useOwnReviews(enabled = true, detail?: Detail) {
  const viewer = useManagementScope();
  const online = useOnline();
  const client = useQueryClient();
  const key = useMemo(() => ['my', 'activity-publish-reviews', viewer.key], [viewer.key]);
  const allowed = enabled && !!viewer.userId && !!viewer.memberId;
  // 跨入口只记本次登录中收到完整回执的申请号。清单、回执和标题不写入本机存储。
  const receiptKey = useMemo(() => ['my', 'withdrawn-review-ids', viewer.key], [viewer.key]);
  const { data: receivedIds } = useQuery<string[]>({
    queryKey: receiptKey,
    queryFn: skipToken,
    initialData: [],
  });
  const hasReceipt = (item: Review) => !!receivedIds?.includes(item.id);
  const [selected, select] = useState<Review>();
  const [result, setResult] = useState<Result>();
  const sending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = () => mounted.current && sameViewer(viewer);
  // 续期只更新会话快照，不能据此认定仍绑定同一队员。用原会话接口核实后才接受新清单。
  const verified = useRef<Session | undefined>(useSession.getState());
  const [checkingIdentity, setCheckingIdentity] = useState(false);
  const forget = () => {
    client.removeQueries({ queryKey: receiptKey, exact: true });
    if (current()) {
      select(undefined);
      // 只留下不含申请内容的错误原因。再次被拒绝时，保留当前错误提示及其焦点。
      setResult((last) => (last && 'item' in last ? undefined : last));
    }
    const cache = client.getQueryCache().find({ queryKey: key, exact: true });
    if (cache?.state.data) cache.setState({ data: undefined, status: 'pending' });
  };

  async function loadPage(page: number, size: number, signal?: AbortSignal) {
    try {
      const data = await readPage(page, size, viewer, signal);
      if (verified.current !== useSession.getState()) {
        await useSession.getState().reloadIdentity();
        signal?.throwIfAborted();
        if (!sameViewer(viewer)) throw new IdentityChangedError();
      }
      verified.current = useSession.getState();
      if (current()) setCheckingIdentity(false);
      return data;
    } catch (error) {
      if (signal?.aborted || error instanceof IdentityChangedError) throw error;
      const kind = accessIssue(error);
      if (kind) forget();
      else if (verified.current !== useSession.getState()) {
        if (current()) select(undefined);
        throw new ReadIssue('identity');
      }
      throw new ReadIssue(kind ?? 'failed');
    }
  }

  const query = useInfiniteList(key, (page, signal) => loadPage(page, listSize, signal), allowed, {
    gcTime: 0,
  });

  const { refetch, isFetchedAfterMount, isFetching, isSuccess } = query;
  useEffect(() => {
    if (allowed && online && !isFetchedAfterMount && isSuccess && !isFetching) void refetch();
  }, [allowed, online, isFetchedAfterMount, isSuccess, isFetching, refetch]);
  // 撤回后详情可能先恢复草稿，仍要能核对本人已经收到的回执。
  const trackReceipt = !!detail && !!result && 'item' in result;
  useEffect(() => {
    if (!allowed && !trackReceipt) return;
    // 只在重新在线或回到本页时读。丢回执时保留本页的待核提示，绝不重放撤回。
    const refresh = () => {
      if (!document.hidden && navigator.onLine && !sending.current) void refetch({ cancelRefetch: false });
    };
    const pause = () => {
      if (!sending.current) select(undefined);
      void client.cancelQueries({ queryKey: key, exact: true });
    };
    // 另一条读取可能刚完成续期。旧会话启动的资料读取会被会话层舍弃，
    // 因此在本人清单上重读一次，核实队员与仍在审核的原申请，绝不自动续写。
    const unsubscribe = useSession.subscribe((next, previous) => {
      if (!sameViewer(viewer)) {
        client.removeQueries({ queryKey: receiptKey, exact: true });
        return;
      }
      if (identityVerified(previous, next)) verified.current = next;
      else if (next.status === 'authenticated' && next.me === previous.me) refresh();
    });
    window.addEventListener('online', refresh);
    window.addEventListener('offline', pause);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      unsubscribe();
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', pause);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [allowed, trackReceipt, refetch, client, key, receiptKey, viewer]);

  const pages = useMemo(() => checkPages(query.data?.pages), [query.data]);
  const failed = query.error instanceof ReadIssue ? query.error.kind : undefined;
  const pageFailed = query.isFetchNextPageError && failed === 'failed';
  const issue =
    !viewer.memberId || !viewer.userId
      ? 'denied'
      : result && !('item' in result)
        ? result.kind
        : checkingIdentity && failed !== 'denied' && failed !== 'unavailable'
          ? 'identity'
          : ((pageFailed ? undefined : failed) ?? (pages.changed ? 'changed' : undefined));
  const visible = allowed && isFetchedAfterMount && !issue;
  const items = visible ? pages.items : [];
  const canChoose = (row: Review) =>
    actionable(row, detail) && !hasReceipt(row) && !pages.ambiguous.has(row.id);
  const match = detail && items.find((row) => canChoose(row));
  const selectedHere = selected && items.some((row) => sameSnapshot(row, selected) && canChoose(row));

  // 正式分页按创建时间排序，显示的是提交时间。不能凭页尾时刻排除另一页的同名申请。
  // 首次只读 20 条，选定一份后才按上限核对一批，后续每批均由本人决定是否继续。
  const target = selectedHere && pages.more ? selected : undefined;
  const verification = useInfiniteList(
    ['my', 'activity-review-check', viewer.key, target?.id, target && query.dataUpdatedAt],
    async (page, signal) => {
      try {
        return await loadPage(page, checkSize, signal);
      } catch (error) {
        if (current() && !signal?.aborted && error instanceof ReadIssue) {
          const { kind } = error;
          if (kind === 'denied' || kind === 'unavailable' || kind === 'identity') setResult({ kind });
        }
        throw error;
      }
    },
    !!target && online,
    { gcTime: 0 },
  );
  const comparison = useMemo(() => {
    if (!target) return;
    const compared = checkPages(verification.data?.pages);
    const count = compared.items.length;
    const total = pages.total;
    if (verification.isFetching || verification.isPending) return { kind: 'reading', count, total } as const;
    if (verification.isError) return { kind: 'failed', count, total } as const;
    if (
      compared.changed ||
      compared.total !== total ||
      pages.items.slice(0, count).some((item, index) => !sameSnapshot(item, compared.items[index]))
    ) {
      return { kind: 'changed', count, total } as const;
    }
    if (compared.ambiguous.has(target.id)) return { kind: 'ambiguous', count, total } as const;
    if (compared.more) return { kind: 'more', count, total } as const;
  }, [
    target,
    pages,
    verification.data,
    verification.isFetching,
    verification.isPending,
    verification.isError,
  ]);
  const eligible = !!selectedHere && !comparison;

  const original = result && 'item' in result ? result.item : undefined;
  const latest = original && pages.items.find((row) => row.id === original.id);
  const revision = () => client.getQueryState(key)?.dataUpdateCount ?? 0;
  // 断网取消的读取会退回写前的缓存，不能把它算作服务端再次列出原单。
  const checked =
    !issue &&
    !!query.data &&
    isFetchedAfterMount &&
    (result?.kind !== 'received' || revision() > result.beforeRead);
  const pending = !!latest && !!original && sameSnapshot(latest, original) && actionable(latest, detail);
  const confirmed = result?.kind === 'received' && checked && !latest && !pages.more;
  const contradicted = result?.kind === 'received' && checked && !!latest;
  // 只暂停与原单冲突的同一草稿。若已明确换成新单，以详情的新版本及既有权限为准。
  const checkingDraft =
    !!original &&
    original.requestType === 'initial' &&
    detail?.activity.id === original.activityId &&
    detail.activity.statusCode === 'draft' &&
    detail.publishReview?.status !== 'pending' &&
    (!detail.publishReview?.latestRequestId || detail.publishReview.latestRequestId === original.id) &&
    (!checked || !!latest || pages.more);
  const otherReceipt = items.some(
    (row) => row.id !== original?.id && hasReceipt(row) && actionable(row, detail),
  );

  const write = useAppMutation({
    networkMode: 'always',
    showErrorToast: false,
    retry: false,
    gcTime: 0,
    mutationFn: async (item: RequestRef) => {
      if (!current()) throw new IdentityChangedError();
      if (!navigator.onLine || verified.current !== useSession.getState()) return 'not-sent' as const;
      // 40100 也可能来自业务事务。发送期间若发生单独续期，后来的资料重读也不能恢复这次确认。
      // 前台普通刷新会同时更新本人资料与能力，不丢弃同次登录、同一队员已确认的回执。
      let valid = true;
      let started = false;
      const stop = useSession.subscribe((next, previous) => {
        if (!sameViewer(viewer) || !identityVerified(previous, next)) valid = false;
      });
      try {
        const { data } = await withRequestIdentity(
          () => {
            if (!valid || !current()) return false;
            started = true;
            return true;
          },
          () =>
            api.app.AppMyActivityPublishReviewsControllerWithdraw(item.id, { activityId: item.activityId }),
        );
        return !!data && sameReview(item, data) && data.status === 'withdrawn';
      } catch (error) {
        if (!valid && !started) return 'not-sent' as const;
        throw error;
      } finally {
        stop();
      }
    },
  });
  const [checking, setChecking] = useState(false);
  const busy = write.isPending || checking;
  const ready = online && visible && !isFetching && !busy;

  // 撤回后页边界会移动。只重查第一页，由本人选择是否继续加载，不在后台逐页搜索。
  function resetPages() {
    client.setQueryData<typeof query.data>(key, (previous) =>
      previous && previous.pages.length > 1
        ? { pages: previous.pages.slice(0, 1), pageParams: previous.pageParams.slice(0, 1) }
        : undefined,
    );
  }

  async function withdraw() {
    const item = selected;
    if (!item || !ready || !eligible || sending.current || !current() || !navigator.onLine) return;
    if (client.getQueryData<string[]>(receiptKey)?.includes(item.id)) return;
    sending.current = true;
    setChecking(true);
    // 只说明本页同一申请的上一次未知结果，不把这次拒绝追溯到前一次操作。
    const priorUnknown =
      !!result &&
      'item' in result &&
      result.kind !== 'received' &&
      sameSnapshot(result.item, item) &&
      (result.kind === 'unknown' || result.priorUnknown);
    let next: Result = { kind: 'unknown', item, priorUnknown };
    let matched = false;
    try {
      try {
        const { id, activityId, requestType, requestVersion } = item;
        const outcome = await write.mutateAsync({ id, activityId, requestType, requestVersion });
        if (outcome === 'not-sent') next = { kind: 'not-sent', item, priorUnknown };
        else matched = outcome;
      } catch (error) {
        const block = accessIssue(error);
        if (isApiError(error) && (error.isUnauthorized || (error.status === 200 && error.code === 40100))) {
          next = { kind: 'rejected', item, priorUnknown };
        } else if (block) next = { kind: block };
        else if (isApiError(error) && (error.code === 20033 || error.code === 20004))
          next = { kind: 'changed', item, priorUnknown };
      }
      if (!current()) return;
      // 即使是“成功”响应也要核对版本与当前清单。清单里没有原申请本身不能证明已撤回。
      if (next.kind === 'denied' || next.kind === 'unavailable') {
        forget();
        // 只对仍有效的身份核实读取资格，不因另一次读取成功而自动恢复原选择。
        if (next.kind === 'denied' && navigator.onLine) {
          await refetch();
          if (!current()) return;
          forget();
        }
      } else {
        if (matched) {
          client.setQueryData<string[]>(receiptKey, (ids = []) => [...ids, item.id]);
        }
        await client.cancelQueries({ queryKey: key, exact: true });
        if (!current()) return;
        // 写入被拒不能推出没有查单权。原清单先隐藏，用原会话同时核实本人和清单。
        if (next.kind === 'rejected' || (next.kind === 'changed' && priorUnknown)) {
          verified.current = undefined;
          setCheckingIdentity(true);
          select(undefined);
        }
        resetPages();
        if (matched) next = { kind: 'received', item, beforeRead: revision() };
        if (navigator.onLine) {
          const fresh = await refetch();
          if (!current()) return;
          if (fresh.error instanceof ReadIssue && fresh.error.kind === 'denied') next = { kind: 'denied' };
        }
      }
      if (!current()) return;
      setResult(next);
      if (next.kind === 'not-sent') return;
      void client.invalidateQueries({ queryKey: manageKeys.list() });
      void client.invalidateQueries({ queryKey: [...manageKeys.detail(item.activityId), viewer.key] });
    } finally {
      sending.current = false;
      if (current()) {
        setChecking(false);
        select(undefined);
      }
    }
  }

  return {
    query,
    items,
    ready,
    issue,
    busy,
    online,
    result,
    pending,
    checked,
    confirmed,
    contradicted,
    checkingDraft,
    otherReceipt,
    hasReceipt,
    comparison,
    continueCheck: () => {
      if (comparison?.kind === 'more' && ready && current() && !verification.isFetching)
        void verification.fetchNextPage({ cancelRefetch: false });
    },
    conflict: !!latest && !pending,
    selected,
    eligible,
    match,
    pageFailed,
    count: pages.total,
    ambiguous: pages.ambiguous,
    more: pages.more,
    canChoose,
    show: (item: Review) => {
      if (ready && current() && canChoose(item)) select({ ...item });
    },
    close: () => {
      if (!sending.current) select(undefined);
    },
    refresh: () => {
      if (result && !('item' in result)) setResult(undefined);
      return refetch();
    },
    withdraw,
  };
}
