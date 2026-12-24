import { useState } from 'react';
import { Button, Field, Input, Select } from '@/ui';
import type { useMemberOptions } from './api';

export type MemberOptions = ReturnType<typeof useMemberOptions>;
const VISIBLE_COUNT = 100;

function normalize(term: string) {
  return term.normalize('NFKC').toLowerCase().trim();
}

/** 只搜索按需读到的姓名、昵称和编号。无论已查多少页，下拉框都只渲染一页。 */
export function MemberPicker({
  id,
  label,
  members,
  value,
  onChange,
  optional = false,
}: {
  id: string;
  label: string;
  members: MemberOptions;
  value: string;
  onChange: (id: string) => void;
  optional?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const term = normalize(search);
  const matches = term
    ? members.data.filter((member) => normalize(member.label).includes(term))
    : members.data;
  // 从重名确认返回、名单刷新换页时，选择器必须仍显示将要提交的人。
  const selectedIndex = value ? matches.findIndex((member) => member.id === value) : -1;
  const start = selectedIndex >= 0
    ? Math.floor(selectedIndex / VISIBLE_COUNT) * VISIBLE_COUNT
    : offset < matches.length ? offset : 0;
  const visible = matches.slice(start, start + VISIBLE_COUNT);
  const end = start + visible.length;
  const failed = members.isError && !members.isFetchNextPageError;
  const more = members.hasNextPage;
  const moveTo = (index: number) => {
    setOffset(index);
    if (value) onChange('');
  };

  return (
    <Field
      label={label}
      htmlFor={id}
      required={!optional}
      hint={optional ? '可不填' : '可选本活动已录取的队员和承办组织成员'}
    >
      <div className="space-y-2">
        <Input
          id={id + '-query'}
          type="search"
          aria-label="搜索队员姓名或编号"
          placeholder="输入姓名或队员编号"
          autoComplete="off"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            moveTo(0);
          }}
        />
        <Select
          id={id}
          value={value}
          disabled={failed || members.isFetchingNextPage || (!visible.length && !value)}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{optional ? '不指定' : '选择队员'}</option>
          {value && selectedIndex < 0 && (
            <option value={value} disabled>
              {members.data.find((member) => member.id === value)?.label ?? '上次选择已失效，请重新选择'}
            </option>
          )}
          {visible.map((member) => (
            <option key={member.id} value={member.id}>
              {member.label}
            </option>
          ))}
        </Select>
        <p role="status" className="text-sm text-ink-2">
          {members.isPending ? (
            '正在加载队员…'
          ) : failed ? (
            '暂时读不到队员名单'
          ) : (
            <>
              {more && `已查 ${members.data.length} / ${members.total} 人。`}
              {!matches.length
                ? more
                  ? '已查名单中没找到，还可继续查找。'
                  : term
                    ? '没有匹配的队员'
                    : '暂无可选队员'
                : matches.length > VISIBLE_COUNT
                  ? `显示第 ${start + 1}–${end} 人，共匹配 ${matches.length} 人`
                  : term && `找到 ${matches.length} 人`}
              {members.isFetchNextPageError && '下一页没加载出来，请重试。'}
            </>
          )}
        </p>
        {failed ? (
          <Button size="sm" variant="secondary" onClick={() => void members.refetch()}>
            重试加载队员
          </Button>
        ) : (
          (more || matches.length > VISIBLE_COUNT) && (
            <div className="flex flex-wrap gap-2">
              {start > 0 && (
                <Button size="sm" variant="secondary" onClick={() => moveTo(start - VISIBLE_COUNT)}>
                  上一页
                </Button>
              )}
              {end < matches.length ? (
                <Button size="sm" variant="secondary" onClick={() => moveTo(end)}>
                  下一页
                </Button>
              ) : (
                more && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={members.isFetchingNextPage}
                    disabled={members.isFetching}
                    onClick={() => {
                      if (visible.length === VISIBLE_COUNT) moveTo(end);
                      void members.fetchNextPage({ cancelRefetch: false });
                    }}
                  >
                    {members.isFetchNextPageError ? '重试加载下一页' : term ? '继续查找' : '加载下一页'}
                  </Button>
                )
              )}
            </div>
          )
        )}
      </div>
    </Field>
  );
}
