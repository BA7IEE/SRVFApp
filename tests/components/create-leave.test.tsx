import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import { CreateLeaveGuard } from '@/features/manage/CreateLeaveGuard';

afterEach(cleanup);

function open(busy: boolean, dirty: boolean) {
  const router = createMemoryRouter([
    { path: '/', element: <p>活动列表</p> },
    { path: '/new', element: <><CreateLeaveGuard dirty={dirty} busy={busy} saved={{ current: false }} /><input aria-label="标题" /></> },
  ], { initialEntries: ['/', '/new'] });
  render(<RouterProvider router={router} />);
  return router;
}

it('浏览器后退时保留未保存输入，明确放弃后才返回', async () => {
  const router = open(false, true);
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '未保存' } });
  await act(() => router.navigate(-1));
  fireEvent.click(await screen.findByText('继续编辑'));
  expect(screen.getByLabelText('标题')).toHaveValue('未保存');
  await act(() => router.navigate(-1));
  fireEvent.click(await screen.findByText('放弃修改'));
  expect(await screen.findByText('活动列表')).toBeVisible();
});
it('保存中不离开，空白表单正常退出', async () => {
  const saving = open(true, true);
  await act(() => saving.navigate(-1));
  await waitFor(() => expect(saving.state.location.pathname).toBe('/new'));
  expect(screen.queryByText('放弃修改')).toBeNull();
  cleanup();
  const empty = open(false, false);
  await act(() => empty.navigate(-1));
  expect(await screen.findByText('活动列表')).toBeVisible();
});
