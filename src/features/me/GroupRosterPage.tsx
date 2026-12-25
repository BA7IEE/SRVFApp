import { type ReactNode, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw, Users } from 'lucide-react';
import { isApiError } from '@/api/errors';
import { flattenPages } from '@/lib/query';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  List,
  LoadMore,
  Select,
  SkeletonList,
  TopBar,
} from '@/ui';
import { type RosterChoice, useRosterMembers, useRosterChoices } from './roster-api';
import { useRosterContact } from './useRosterContact';

function Members({
  choice,
  children,
  checkedAt,
  refresh,
  contactEnabled,
}: {
  choice: RosterChoice;
  children: ReactNode;
  checkedAt: string;
  refresh: () => void;
  contactEnabled: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const roster = useRosterMembers(choice, checkedAt, keyword);
  const { contact, denied, open, close } = useRosterContact(choice);
  // 两页之间名册可能发生变化，重复队员只保留一行查看入口。
  const rows = Array.from(
    new Map(flattenPages(roster.data?.pages).map((row) => [row.memberNo, row])).values(),
  );
  const total = roster.data?.pages[0]?.total;
  const supervised = choice.kind === 'supervised';

  // 查询失效、后台重新加载、下一页到达时，旧名单的电话和未完成请求一并撤下。
  useLayoutEffect(() => close, [close, roster.fetchStatus, roster.dataUpdatedAt]);

  if (denied) {
    return (
      <ErrorState
        title="暂时无法查看该队员的电话"
        description="请重新加载名册，核对当前登录身份和查看权限。"
        onRetry={refresh}
      />
    );
  }
  // 翻页失败时也不能展示上一次有权时拿到的成员或总数。
  if (roster.isError) {
    const forbidden = isApiError(roster.error) && (roster.error.isForbidden || roster.error.isUnauthorized);
    const title = supervised ? '当前分管名册已不可查看' : '当前小组已不可查看';
    return (
      <ErrorState
        title={forbidden ? title : '名册读取失败'}
        description={forbidden ? '请重新核对当前任职或分管范围。' : undefined}
        error={forbidden ? undefined : roster.error}
        onRetry={refresh}
      />
    );
  }
  return (
    <>
      {children}
      <form
        className="flex gap-2"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          close();
          const text = draft.trim();
          if (keyword === text) void roster.refetch();
          else setKeyword(text);
        }}
      >
        <Input
          type="search"
          className="min-w-0 flex-1"
          aria-label="搜索名册队员"
          placeholder="姓名或完整队员编号"
          autoComplete="off"
          maxLength={64}
          value={draft}
          onChange={(event) => {
            close();
            setDraft(event.target.value);
          }}
        />
        <Button type="submit" size="sm">
          查询
        </Button>
      </form>
      {roster.isPending || (roster.isFetching && !roster.isFetchingNextPage) ? (
        <SkeletonList rows={4} />
      ) : (
        <>
          <div className="flex min-h-6 items-center justify-between text-sm text-ink-2" aria-live="polite">
            <span>
              {keyword ? '搜索结果' : supervised ? '分管成员' : '在组成员'} · {total} 人
            </span>
            {keyword && (
              <button
                type="button"
                className="min-h-11 font-medium text-navy"
                onClick={() => {
                  close();
                  setDraft('');
                  setKeyword('');
                }}
              >
                查看全部
              </button>
            )}
          </div>
          {rows.length === 0 ? (
            <Card>
              <EmptyState
                title={keyword ? '没有匹配的成员' : supervised ? '分管范围暂无有效成员' : '本组暂无有效成员'}
                description={keyword ? '请尝试姓名或完整编号。' : undefined}
              />
            </Card>
          ) : (
            <>
              {contactEnabled && <p className="text-sm text-ink-2">查看电话会留记录，号码最多显示 30 秒。</p>}
              <List>
                {rows.map((row) => {
                  const current = contact?.memberNo === row.memberNo ? contact : null;
                  return (
                    <div key={row.memberNo} className="px-4 py-3.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="wrap-anywhere font-medium text-ink">{row.realName}</span>
                            <span className="wrap-anywhere text-sm text-ink-2 tabular">{row.memberNo}</span>
                          </div>
                          <p className="wrap-anywhere text-sm text-ink-2">
                            {row.departmentName ?? '暂无主属部门'}
                            {supervised && row.groupName && ' · ' + row.groupName}
                          </p>
                          <p className="wrap-anywhere text-sm text-ink-2">{row.gradeLabel ?? '暂无等级'}</p>
                        </div>
                        {contactEnabled && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="shrink-0"
                            aria-expanded={current?.phase === 'ready'}
                            loading={current?.phase === 'pending'}
                            disabled={roster.isFetching}
                            onClick={() => (current?.phase === 'ready' ? close() : void open(row.memberNo))}
                          >
                            {current?.phase === 'ready'
                              ? '收起电话'
                              : current?.phase === 'pending'
                                ? '核对中'
                                : '查看电话'}
                          </Button>
                        )}
                      </div>
                      {current?.phase === 'ready' && (
                        <p className="mt-2 wrap-anywhere rounded-control bg-surface-2 px-3 py-2 text-ink">
                          {current.mobile ? (
                            <>
                              <span className="mr-2 text-sm text-ink-2">联系电话</span>
                              <span className="text-md font-medium tabular">{current.mobile}</span>
                            </>
                          ) : (
                            '未登记联系电话'
                          )}
                        </p>
                      )}
                      {current?.phase === 'failed' && (
                        <p className="mt-2 text-sm text-danger-ink" role="alert">
                          {current.message}
                        </p>
                      )}
                    </div>
                  );
                })}
              </List>
              <LoadMore
                loading={roster.isFetchingNextPage}
                hasMore={roster.hasNextPage}
                onClick={() => {
                  close();
                  void roster.fetchNextPage();
                }}
              />
            </>
          )}
        </>
      )}
    </>
  );
}

export default function GroupRosterPage() {
  const [selected, setSelected] = useState('');
  const location = useLocation();
  const { choices, title, contactEnabled, pending, error, checkedAt, refresh } = useRosterChoices('page');
  const choice = choices.find((option) => option.key === selected) ?? choices[0];
  return (
    <>
      <TopBar
        title={title}
        back="/me"
        actions={
          <IconButton label="刷新名册" onClick={refresh}>
            <RefreshCw size={18} />
          </IconButton>
        }
      />
      <div className="space-y-3 px-4 py-4">
        {pending ? (
          <SkeletonList rows={4} />
        ) : error ? (
          <ErrorState title="暂时无法核对名册范围" error={error} onRetry={refresh} />
        ) : !choice ? (
          <EmptyState
            icon={<Users size={22} />}
            title="暂无可查看的名册"
            description="请确认小组任职、在组关系或分管范围仍然有效。"
          />
        ) : (
          <Members
            key={[location.key, checkedAt, choice.key].join(':')}
            choice={choice}
            checkedAt={checkedAt}
            refresh={refresh}
            contactEnabled={contactEnabled}
          >
            {choices.length > 1 ? (
              <Select
                aria-label={
                  choices.some((option) => option.kind === 'supervised') ? '切换名册范围' : '切换小组'
                }
                value={choice.key}
                onChange={(event) => setSelected(event.target.value)}
              >
                {choices.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : (
              <h2 className="wrap-anywhere text-md font-semibold text-ink">{choice.label}</h2>
            )}
          </Members>
        )}
      </div>
    </>
  );
}
