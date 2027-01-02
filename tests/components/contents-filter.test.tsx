import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ContentsPage from '@/features/me/ContentsPage';

const state = vi.hoisted(() => ({
  calls: [] as unknown[],
  items: [] as unknown[],
  total: 0,
}));

vi.mock('@/features/me/feed-api', () => ({
  useContents: (params: unknown) => {
    state.calls.push(params);
    return {
      data: { pages: [{ items: state.items, total: state.total }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    };
  },
}));

afterEach(() => {
  cleanup();
  state.calls = [];
  state.items = [];
  state.total = 0;
});

const article = {
  id: 'content-1',
  title: '2027 年新队员招募公告',
  summary: '招募条件、流程与时间安排。',
  contentTypeCode: 'announcement',
  tags: ['招募', '公告'],
  coverImageUrl: null,
  pinned: true,
  viewCount: 120,
  publishedAt: '2026-12-01T00:00:00Z',
  createdAt: '2026-12-01T00:00:00Z',
};

it('顶部类型分段直接切换查询，列表行保留置顶、摘要、阅读量与标签', () => {
  state.items = [article];
  state.total = 1;
  render(
    <MemoryRouter>
      <ContentsPage />
    </MemoryRouter>,
  );

  for (const name of ['全部', '公告', '公示', '简报', '推文']) {
    expect(screen.getByRole('radio', { name })).toBeVisible();
  }
  expect(screen.getByRole('link', { name: /2027 年新队员招募公告/ })).toHaveAttribute(
    'href',
    '/contents/content-1',
  );
  expect(screen.getByText('招募条件、流程与时间安排。')).toBeVisible();
  expect(screen.getByText('置顶')).toBeVisible();
  expect(screen.getByText('阅读 120')).toBeVisible();
  expect(screen.getByText('#招募')).toBeVisible();

  fireEvent.click(screen.getByRole('radio', { name: '公告' }));
  expect(state.calls.at(-1)).toEqual({ contentTypeCode: 'announcement' });
  fireEvent.click(screen.getByRole('radio', { name: '全部' }));
  expect(state.calls.at(-1)).toEqual({});
});

it('搜索框只有一个清除入口，清空后立即恢复全部查询', async () => {
  state.items = [article];
  state.total = 1;
  render(
    <MemoryRouter>
      <ContentsPage />
    </MemoryRouter>,
  );
  const input = screen.getByLabelText('搜索内容');
  fireEvent.change(input, { target: { value: '招募' } });
  await waitFor(() => expect(state.calls.at(-1)).toEqual({ keyword: '招募' }), { timeout: 1500 });
  fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
  expect(input).toHaveValue('');
  expect(state.calls.at(-1)).toEqual({});
});

it('筛选后没有内容时解释原因，并可直接清除类型与关键词', () => {
  render(
    <MemoryRouter>
      <ContentsPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('radio', { name: '公示' }));
  expect(screen.getByText('没有符合条件的内容')).toBeVisible();
  expect(state.calls.at(-1)).toEqual({ contentTypeCode: 'publicity' });
  fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
  expect(screen.getByRole('radio', { name: '全部' })).toHaveAttribute('aria-checked', 'true');
  expect(state.calls.at(-1)).toEqual({});
});
