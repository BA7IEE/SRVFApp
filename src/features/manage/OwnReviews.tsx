import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { ChevronRight, FileCheck2, RefreshCw } from 'lucide-react';
import type { AppMyPendingActivityPublishReviewDto as Review } from '@/api/generated/app/types';
import { Button, ButtonLink, EmptyState, IconButton, List, Modal, SkeletonList, TopBar } from '@/ui';
import { EffectiveConfirmation, rememberGesture, suppressRepeat } from './EffectiveConfirmation';
import {
  reviewLabel,
  reviewTitle,
  sameSnapshot,
  submittedTime,
  useOwnReviews,
  type OwnReviews,
} from './own-reviews';

export const ownReviewsPath = '/me?tab=activity-reviews';
export const ownReviewsHint = '仅显示还在审核的发布和变更申请';

const problems = {
  identity: '暂时无法核实当前身份，请重新读取',
  denied: '当前身份无权查看这些申请',
  unavailable: '当前服务暂不支持按申请查找和撤回',
  changed: '申请清单有变化，请重新读取',
  failed: '暂时读不到送审申请',
};

function focus(element?: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: 'nearest' });
}

function rowTitle(section: HTMLElement | null, index: number) {
  return section?.querySelectorAll<HTMLElement>('article h2')[index];
}

function showRow(section: HTMLElement | null, index: number) {
  const title = rowTitle(section, index);
  if (!title) return;
  title.focus({ preventScroll: true });
  // 滚动整行，给固定的上下栏都留出空间，超长标题从头开始读。
  title.closest('article')?.scrollIntoView?.({ block: 'start' });
}

function ReviewIdentity({ item }: { item: Review }) {
  return (
    <>
      <p className="mt-1 text-sm font-medium text-navy">{reviewLabel(item)}</p>
      <p className="mt-0.5 text-sm tabular text-ink-2">
        提交 <time dateTime={item.submittedAt}>{submittedTime(item)}</time>
      </p>
    </>
  );
}

function inspect(event: ReactMouseEvent<HTMLButtonElement>, model: OwnReviews, item: Review) {
  event.currentTarget.focus({ preventScroll: true });
  rememberGesture(event);
  model.show(item);
}

type Contact = { clientX: number; clientY: number };

// 撤回弹窗消失时，原确认键下面可能刚变成草稿编辑或重查。只认原触点的连续按压。
// 换位置、滚动、改用键盘、离开本页都立即结束。时间上限仅用于回收没有后续动作的监听。
function protectResult(point: Contact) {
  const controller = new AbortController();
  const { signal } = controller;
  const end = () => controller.abort();
  const cleanup = window.setTimeout(end, 1000);
  signal.addEventListener('abort', () => window.clearTimeout(cleanup), { once: true });
  const options = { capture: true, signal };
  const near = (p: Contact) =>
    Math.abs(p.clientX - point.clientX) <= 6 && Math.abs(p.clientY - point.clientY) <= 6;
  const mouse = (event: MouseEvent) => {
    if (!event.detail || !near(event)) return end();
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener(
    'touchend',
    (event) => {
      if (event.touches.length || event.changedTouches.length !== 1 || !near(event.changedTouches[0]))
        return end();
      if (event.cancelable) event.preventDefault();
    },
    { ...options, passive: false },
  );
  document.addEventListener('mousedown', mouse, options);
  document.addEventListener('click', mouse, options);
  document.addEventListener(
    'pointermove',
    (event) => {
      if (!near(event)) end();
    },
    options,
  );
  for (const name of ['touchmove', 'wheel', 'keydown', 'visibilitychange'])
    document.addEventListener(name, end, options);
  window.addEventListener('blur', end, { signal });
  return end;
}

/** 查看入口靠右。确认放左侧，避开列表与详情的入口，取消靠右。 */
export function ReviewConfirmation({
  model,
  fallback,
}: {
  model: OwnReviews;
  fallback: () => HTMLElement | null | undefined;
}) {
  const { selected, busy, ready, eligible, issue, online, comparison } = model;
  const opened = useRef<{ item: Review; result: OwnReviews['result'] } | null>(null);
  const contact = useRef<Contact | null>(null);
  useEffect(() => {
    if (selected || busy || !model.result || !contact.current) return;
    const point = contact.current;
    contact.current = null;
    return protectResult(point);
  }, [selected, busy, model.result]);
  useEffect(() => {
    if (selected) {
      if (opened.current?.item !== selected) opened.current = { item: selected, result: model.result };
      return;
    }
    const previous = opened.current;
    opened.current = null;
    if (!previous || busy || previous.result !== model.result) return;
    // 关闭时弹层会尝试回到原按钮。原行可能已消失、禁用或被换成另一份申请。
    const unchanged =
      ready && model.items.some((row) => sameSnapshot(row, previous.item) && model.canChoose(row));
    if (!unchanged || document.activeElement === document.body) focus(fallback());
    else document.activeElement?.closest('article')?.scrollIntoView?.({ block: 'nearest' });
  });
  if (!selected || blocksFeedback(issue)) return null;
  const last = model.result;
  const previous =
    last && 'item' in last && last.kind !== 'received' && sameSnapshot(last.item, selected)
      ? last
      : undefined;
  return (
    <div
      onMouseDownCapture={(event) => {
        // 遮罩为不可 Tab 的按钮，不让它抢走弹窗关闭后的焦点。
        if (event.target instanceof HTMLButtonElement && event.target.tabIndex === -1) event.preventDefault();
      }}
      onClickCapture={(event) => {
        contact.current = event.detail ? { clientX: event.clientX, clientY: event.clientY } : null;
        // 关闭遮罩的连续点击也不能激活身后的行。
        if (event.target instanceof HTMLButtonElement && event.target.tabIndex === -1)
          rememberGesture(event, { action: event.target });
      }}
    >
      <Modal
        open
        title="撤回申请"
        onClose={busy ? undefined : model.close}
        footer={
          <>
            {!comparison && (
              <EffectiveConfirmation disabled={!ready || !eligible} onConfirm={() => void model.withdraw()}>
                {busy ? '正在核对…' : '确认撤回'}
              </EffectiveConfirmation>
            )}
            <EffectiveConfirmation variant="secondary" disabled={busy} onConfirm={model.close}>
              取消
            </EffectiveConfirmation>
          </>
        }
      >
        <h3 className="text-lg leading-snug font-semibold text-balance wrap-anywhere text-ink">
          {reviewTitle(selected)}
        </h3>
        <ReviewIdentity item={selected} />
        {previous &&
          (previous.kind === 'unknown' || previous.priorUnknown || previous.kind === 'rejected') && (
            <p className="mt-3 text-sm text-pretty text-warn-ink">
              {previous.kind === 'unknown' || previous.priorUnknown ? '上次撤回结果仍未确认。' : ''}
              {previous.kind !== 'unknown' && withdrawalMessage(previous.kind) + '。'}
            </p>
          )}
        <p className="mt-4 text-base text-pretty text-ink">
          {selected.requestType === 'initial'
            ? '撤回后，活动不会发布。如果你仍是发起人，可回到「我的草稿」修改后重新送审。'
            : '只撤回本次变更申请，已发布的活动保持原样。'}
        </p>
        {comparison && (
          <div className="mt-3 text-sm text-pretty text-ink-2">
            <p role="status">
              {comparison.kind === 'ambiguous'
                ? '有申请的标题、类型、版本和提交时间完全相同，无法区分。请先向审核人核实。'
                : comparison.kind === 'failed'
                  ? '暂时无法核对其他申请，请取消后重新查看。'
                  : comparison.kind === 'changed'
                    ? '申请清单有变化，请取消后刷新。'
                    : comparison.kind === 'more'
                      ? `已核对 ${comparison.count} / ${comparison.total} 份。继续核对，避免撤错同名申请。`
                      : '正在核对是否有相同的申请…'}
            </p>
            {comparison.kind === 'more' && (
              <Button
                variant="secondary"
                className="mt-2 ml-auto flex! w-fit"
                onKeyDown={suppressRepeat}
                disabled={!ready}
                onClick={(event) => {
                  rememberGesture(event, { reading: true });
                  event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
                  model.continueCheck();
                }}
              >
                继续核对
              </Button>
            )}
          </div>
        )}
        {!comparison && (!ready || !eligible) && (
          <p role="status" className="mt-3 text-sm text-warn-ink">
            {busy
              ? '正在核对撤回结果，请稍候。'
              : !online
                ? '网络已断开，联网后请重新核对。'
                : model.query.isFetching
                  ? '正在核对申请。'
                  : '这份申请有变化，请取消后重新核对。'}
          </p>
        )}
      </Modal>
    </div>
  );
}

function withdrawalMessage(kind: 'unknown' | 'changed' | 'not-sent' | 'rejected') {
  switch (kind) {
    case 'changed':
      return '申请状态已变化，请重新核对';
    case 'not-sent':
      return '本次撤回未发送';
    case 'rejected':
      return '这次撤回请求被拒绝';
    case 'unknown':
      return '未能确认撤回结果';
  }
}

function blocksFeedback(issue: OwnReviews['issue']) {
  return issue === 'identity' || issue === 'denied' || issue === 'unavailable';
}

/** 原管理详情只在本人清单和当前申请相符时提供撤回，不从负责人身份或草稿归属推断。 */
export function ReviewEntry({ model, disabled }: { model: OwnReviews; disabled: boolean }) {
  const { match, issue, more, query, items } = model;
  if (model.result && blocksFeedback(issue)) return null;
  if (!match) {
    if (!issue && query.isPending && model.online)
      return <span className="text-sm text-ink-2">正在核对本人申请…</span>;
    if (!issue && !more && !items.length && model.online) return null;
    return (
      <div className="text-right">
        {model.otherReceipt && <p className="text-sm text-warn-ink">已收到撤回回执，清单仍显示审核中。</p>}
        {issue && <p className="text-sm text-ink-2">{problems[issue]}</p>}
        <ButtonLink to={ownReviewsPath} variant="ghost" className="px-1! text-navy!">
          我送审的活动
        </ButtonLink>
      </div>
    );
  }
  return (
    <Button
      variant="secondary"
      className="ml-auto max-w-[49%]"
      onKeyDown={suppressRepeat}
      onClick={(event) => inspect(event, model, match)}
      disabled={disabled || !model.ready}
    >
      {match.requestType === 'initial' ? '撤回申请' : '撤回变更申请'}
    </Button>
  );
}

export function ReviewFeedback({
  model,
  locate,
}: {
  model: OwnReviews;
  locate?: (item: Review, from: HTMLDivElement) => void;
}) {
  const { result, online, query, issue, items, more, checked, pending, conflict } = model;
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) focus(message.current);
  }, [result]);
  if (!result) return null;
  if (issue && blocksFeedback(issue)) {
    if (locate) return null; // 清单本身有可重读的错误提示。
    return (
      <div ref={message} role="alert" tabIndex={-1} className="scroll-my-20 px-1 text-sm">
        <p>{problems[issue]}</p>
        <ButtonLink to={ownReviewsPath} variant="ghost" className="px-1! text-navy!">
          我送审的活动
        </ButtonLink>
      </div>
    );
  }
  if (!('item' in result)) return null;
  const { item } = result;
  const { confirmed, contradicted } = model;
  const received = result.kind === 'received';
  const find = checked && !conflict && !contradicted && (pending ? !!locate && items.length > 3 : more);
  return (
    <div className="flex scroll-my-20 flex-col rounded-control bg-surface px-3.5 py-3 text-sm">
      <div tabIndex={-1} ref={message} role="status" className="scroll-my-20 text-pretty">
        <p className={confirmed ? 'font-semibold text-ok-ink' : 'font-semibold text-warn-ink'}>
          {confirmed
            ? '已撤回'
            : received && !contradicted
              ? '已收到撤回回执'
              : received
                ? '未能确认撤回结果'
                : withdrawalMessage(result.kind)}
        </p>
        <p className="mt-1 font-medium wrap-anywhere text-ink">{reviewTitle(item)}</p>
        <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-ink-2">
          <span>{reviewLabel(item)}</span>
          <time className="tabular whitespace-nowrap" dateTime={item.submittedAt}>
            {submittedTime(item)}
          </time>
        </p>
        {!received && result.priorUnknown && result.kind !== 'unknown' && (
          <p className="mt-1 text-ink-2">上次撤回结果仍未确认。</p>
        )}
        {confirmed && item.requestType === 'change' && (
          <p className="mt-1 text-ink-2">已发布的活动保持不变。</p>
        )}
        {!confirmed && !(locate && issue) && (
          <p className="mt-1 text-ink-2">
            {!online
              ? '网络已断开。联网后请核对最新申请。'
              : query.isFetching
                ? '正在读取最新申请…'
                : contradicted
                  ? '已收到撤回回执，清单仍显示审核中。请重新核对。'
                  : !checked || conflict
                    ? received
                      ? '暂时读不到最新清单，请稍后核对。'
                      : '暂时无法核对最新状态。'
                    : pending
                      ? '这份申请目前仍在审核中。需要撤回时，请重新查看这一版。'
                      : more
                        ? '已加载的申请中没找到这一版，请继续加载。'
                        : '这版已不在审核中，需要时请向审核人核实。'}
          </p>
        )}
      </div>
      {!confirmed && (!issue || !locate) && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-2 ml-auto"
          disabled={!online || query.isFetching}
          onKeyDown={suppressRepeat}
          onClick={(event) => {
            rememberGesture(event, { reading: true });
            if (find && locate && message.current) {
              locate(item, message.current);
            } else {
              focus(message.current);
              if (find) void query.fetchNextPage();
              else void model.refresh();
            }
          }}
        >
          {find ? (pending ? '定位这份申请' : '继续加载') : '重新核对'}
        </Button>
      )}
    </div>
  );
}

export function OwnReviewList({ back }: { back?: true | string }) {
  const model = useOwnReviews();
  const { items, ready, online, issue, count, query, ambiguous, more } = model;
  const heading = useRef<HTMLDivElement>(null);
  const problem = useRef<HTMLDivElement>(null);
  const nextPage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) focus(heading.current);
  }, []);
  useEffect(() => {
    if (issue && !model.selected) focus(problem.current);
  }, [issue, model.selected]);
  const section = useRef<HTMLDivElement>(null);
  const afterRead = useRef<{ anchor: HTMLElement; scroll: number; index: number; item?: Review } | null>(
    null,
  );
  const loading = !query.isFetchedAfterMount && !issue;
  const moreRows = (anchor: HTMLElement, item?: Review) => {
    if (query.isFetching || !ready) return;
    anchor.focus({ preventScroll: true });
    afterRead.current = { anchor, scroll: window.scrollY, index: items.length, item };
    void query.fetchNextPage();
  };
  const locate = (item: Review, from: HTMLDivElement) => {
    const index = items.findIndex((row) => sameSnapshot(row, item));
    if (index >= 0) showRow(section.current, index);
    else if (more) moreRows(from, item);
  };
  const reload = (event: ReactMouseEvent<HTMLButtonElement>, append = false) => {
    if (query.isFetching) return;
    rememberGesture(event, { reading: true });
    const last = append && rowTitle(section.current, items.length - 1);
    if (last) moreRows(last);
    else {
      focus(heading.current);
      void model.refresh();
    }
  };
  useEffect(() => {
    const request = afterRead.current;
    if (query.isFetching || !request) return;
    afterRead.current = null;
    // 用户已经离开原位置时，迟到的分页不替他重新定位。
    const { anchor, scroll, item, index } = request;
    if (document.hidden || document.activeElement !== anchor || Math.abs(window.scrollY - scroll) > 1) return;
    if (model.pageFailed) focus(nextPage.current);
    else if (!item) showRow(section.current, index);
    else {
      const found = items.findIndex((row) => sameSnapshot(row, item));
      if (found >= 0) showRow(section.current, found);
      else focus(anchor);
    }
  }, [query.isFetching, items, model.pageFailed]);
  const refresh = (
    <IconButton
      label="刷新申请"
      disabled={!online || query.isFetching || model.busy}
      onKeyDown={suppressRepeat}
      onClick={(event) => reload(event)}
    >
      <RefreshCw size={18} strokeWidth={1.8} aria-hidden />
    </IconButton>
  );
  return (
    <>
      {back && <TopBar title="我送审的活动" back={back} actions={refresh} />}
      <div ref={section} className="space-y-3 px-4 pb-4">
        <div
          className="flex min-h-12 scroll-my-20 items-center justify-between gap-1"
          ref={heading}
          tabIndex={-1}
        >
          <p className="text-sm text-pretty text-ink-2">{ownReviewsHint}</p>
          {!back && refresh}
        </div>
        <ReviewFeedback model={model} locate={locate} />
        {!online && (!model.result || model.confirmed) && (
          <p role="status" className="text-sm text-warn-ink">
            网络已断开。联网后请核对最新申请。
          </p>
        )}
        {issue ? (
          <div ref={problem} tabIndex={-1} role="alert" className="scroll-my-20">
            <EmptyState
              title={issue === 'identity' && model.busy ? '正在核对本人身份和申请…' : problems[issue]}
              description={
                issue === 'identity' && model.result
                  ? model.result.kind === 'not-sent'
                    ? '本次撤回未发送。'
                    : '撤回结果仍需核对。'
                  : issue === 'denied'
                    ? '请返回并核对当前登录身份。'
                    : issue === 'unavailable'
                      ? '请先返回，待服务更新后再试。'
                      : undefined
              }
              action={
                <Button
                  variant="secondary"
                  onKeyDown={suppressRepeat}
                  disabled={!online || query.isFetching || model.busy}
                  onClick={(event) => reload(event)}
                >
                  重新读取
                </Button>
              }
            />
          </div>
        ) : loading ? (
          online && <SkeletonList rows={3} />
        ) : !items.length ? (
          <EmptyState
            icon={<FileCheck2 size={24} strokeWidth={1.8} aria-hidden />}
            title="没有审核中的申请"
            description={model.result ? undefined : '发布和变更送审后，可以在这里查看。'}
          />
        ) : (
          <>
            {model.otherReceipt && (
              <p className="text-sm text-warn-ink" role="status">
                已收到撤回回执，清单仍显示审核中。请刷新核对标有「回执待核」的申请。
              </p>
            )}
            {ambiguous.size > 0 && (
              <p className="text-sm text-warn-ink" role="alert">
                有些申请显示的信息相同，无法区分。请先向审核人核实，暂不能在这里撤回这些申请。
              </p>
            )}
            <List className="border-0">
              {items.map((item) => (
                <article
                  key={item.id}
                  aria-label={reviewTitle(item)}
                  className="flex scroll-mt-[calc(var(--safe-top)+4rem)] scroll-mb-[calc(var(--tabbar-height)+var(--safe-bottom)+1rem)] items-center gap-2 py-3.5 pr-2 pl-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <h2
                      tabIndex={-1}
                      className="scroll-my-20 text-md leading-snug font-semibold text-pretty wrap-anywhere text-ink"
                    >
                      {reviewTitle(item)}
                    </h2>
                    <ReviewIdentity item={item} />
                  </div>
                  {model.canChoose(item) ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="shrink-0 gap-0.5! px-1.5! text-navy!"
                      aria-label={`查看 ${reviewTitle(item)} ${reviewLabel(item)} ${submittedTime(item)}`}
                      disabled={!ready}
                      onKeyDown={suppressRepeat}
                      onClick={(event) => inspect(event, model, item)}
                      iconRight={<ChevronRight size={16} strokeWidth={1.8} aria-hidden />}
                    >
                      查看
                    </Button>
                  ) : (
                    <span className="max-w-16 text-sm text-ink-2">
                      {model.hasReceipt(item) ? '回执待核' : '无法区分'}
                    </span>
                  )}
                </article>
              ))}
            </List>
            {model.pageFailed && (
              <p
                ref={nextPage}
                tabIndex={-1}
                className="scroll-mt-20 scroll-mb-[calc(var(--tabbar-height)+var(--safe-bottom)+5rem)] text-center text-sm text-warn-ink"
                role="alert"
              >
                后面的申请暂时读不到，已保留前面的申请。
              </p>
            )}
            {more && (
              <Button
                block
                variant="secondary"
                loading={query.isFetchingNextPage}
                disabled={!ready}
                onKeyDown={suppressRepeat}
                onClick={(event) => reload(event, true)}
              >
                {model.pageFailed ? '重试加载' : '加载更多'}（{items.length}/{count}）
              </Button>
            )}
          </>
        )}
        <ReviewConfirmation model={model} fallback={() => problem.current ?? heading.current} />
      </div>
    </>
  );
}
