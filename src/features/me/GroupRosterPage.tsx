import { type ReactNode, useState } from 'react';
import { RefreshCw, Users } from 'lucide-react';
import { isApiError } from '@/api/errors';
import type { AppGroupRosterOptionDto } from '@/api/generated/app/types';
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
import { useGroupMembers, useRosterChoices } from './roster-api';

// 名称一样时按服务端的稳定顺序区分当前可见选项，查询仍用组织 ID。
function label(group: AppGroupRosterOptionDto, groups: AppGroupRosterOptionDto[]) {
  const name = group.departmentName + ' · ' + group.groupName;
  const same = groups.filter(
    (option) => option.departmentName === group.departmentName && option.groupName === group.groupName,
  );
  return same.length > 1
    ? name + '（' + (same.findIndex((option) => option.groupId === group.groupId) + 1) + '）'
    : name;
}

function Members({
  group,
  children,
  checkedAt,
  refresh,
}: {
  group: AppGroupRosterOptionDto;
  children: ReactNode;
  checkedAt: number;
  refresh: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const roster = useGroupMembers(group.groupId, checkedAt, keyword);
  const rows = flattenPages(roster.data?.pages);
  const total = roster.data?.pages[0]?.total;
  // 翻页失败时也不能展示上一次有权时拿到的成员或总数。
  if (roster.isError) {
    const denied = isApiError(roster.error) && (roster.error.isForbidden || roster.error.isUnauthorized);
    return (
      <ErrorState
        title={denied ? '当前小组已不可查看' : '名册读取失败'}
        description={denied ? '请重新核对任职和在组关系。' : undefined}
        error={denied ? undefined : roster.error}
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
          const text = draft.trim();
          if (keyword === text) void roster.refetch();
          else setKeyword(text);
        }}
      >
        <Input
          type="search"
          className="min-w-0 flex-1"
          aria-label="搜索组内队员"
          placeholder="姓名或完整队员编号"
          autoComplete="off"
          maxLength={64}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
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
              {keyword ? '搜索结果' : '在组成员'} · {total} 人
            </span>
            {keyword && (
              <button
                type="button"
                className="font-medium text-brand"
                onClick={() => {
                  setDraft('');
                  setKeyword('');
                }}
              >
                查看全组
              </button>
            )}
          </div>
          {rows.length === 0 ? (
            <Card>
              <EmptyState
                title={keyword ? '没有匹配的成员' : '本组暂无有效成员'}
                description={keyword ? '请尝试姓名或完整编号。' : undefined}
              />
            </Card>
          ) : (
            <>
              <List>
                {rows.map((row) => (
                  <div key={row.memberNo} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="wrap-anywhere font-medium text-ink">{row.realName}</span>
                        <span className="wrap-anywhere text-sm text-ink-2 tabular">{row.memberNo}</span>
                      </div>
                      <p className="wrap-anywhere text-sm text-ink-2">
                        {row.departmentName ?? '暂无主属部门'}
                      </p>
                    </div>
                    <div className="max-w-[44%] wrap-anywhere text-right text-sm text-ink-2">
                      {row.gradeLabel ?? '暂无等级'}
                    </div>
                  </div>
                ))}
              </List>
              <LoadMore
                loading={roster.isFetchingNextPage}
                hasMore={roster.hasNextPage}
                onClick={() => void roster.fetchNextPage()}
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
  const { groups, pending, error, checkedAt, refresh } = useRosterChoices('page');
  const group = groups.find((option) => option.groupId === selected) ?? groups[0];
  return (
    <>
      <TopBar
        title="本组名册"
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
          <ErrorState title="暂时无法核对小组" error={error} onRetry={refresh} />
        ) : !group ? (
          <EmptyState
            icon={<Users size={22} />}
            title="暂无可查看的小组"
            description="请确认你仍在组内，且组长或副组长任职有效。"
          />
        ) : (
          <Members key={group.groupId} group={group} checkedAt={checkedAt} refresh={refresh}>
            {groups.length > 1 ? (
              <Select
                aria-label="切换小组"
                value={group.groupId}
                onChange={(event) => setSelected(event.target.value)}
              >
                {groups.map((option) => (
                  <option key={option.groupId} value={option.groupId}>
                    {label(option, groups)}
                  </option>
                ))}
              </Select>
            ) : (
              <h2 className="wrap-anywhere text-md font-semibold text-ink">
                {group.departmentName} · {group.groupName}
              </h2>
            )}
          </Members>
        )}
      </div>
    </>
  );
}
