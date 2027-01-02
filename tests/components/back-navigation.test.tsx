import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { TopBar } from '@/ui';
import { insuranceReturnPath } from '@/features/ledger/insurance-navigation';
import { activityListReturnPath } from '@/features/activities/navigation';
import { contentListReturnPath } from '@/features/me/content-navigation';

afterEach(cleanup);

describe('页面返回', () => {
  it('通知卡片直接打开详情后可返回通知列表，再返回我的', async () => {
    window.history.replaceState(null, '', '/#/notifications/notice-1');
    const router = createHashRouter([
      { path: '/notifications/:id', element: <TopBar title="通知详情" back="/notifications" /> },
      { path: '/notifications', element: <TopBar title="通知列表" back="/me" /> },
      { path: '/me', element: <h1>我的</h1> },
    ]);
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '通知列表' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '我的' });
    router.dispose();
  });

  it('保险可返回发起它的活动或带邀请的报名页面，未知来源回我的', () => {
    expect(insuranceReturnPath({ returnTo: '/activities/a-1' })).toBe('/activities/a-1');
    expect(insuranceReturnPath({ returnTo: '/activities/a-1/register?invitation=abc-123' })).toBe(
      '/activities/a-1/register?invitation=abc-123',
    );
    expect(insuranceReturnPath({ returnTo: 'https://example.com' })).toBe('/me');
    expect(insuranceReturnPath({ returnTo: '//example.com/activities/a' })).toBe('/me');
    expect(insuranceReturnPath({ returnTo: '/activities/a/register?next=https://example.com' })).toBe('/me');
    expect(insuranceReturnPath(null)).toBe('/me');
  });

  it('内容详情的返回保留类型和关键词，只接受内容列表地址', () => {
    expect(
      contentListReturnPath({ contentListReturnTo: '/contents?type=announcement&q=%E6%8B%9B%E5%8B%9F' }),
    ).toBe('/contents?type=announcement&q=%E6%8B%9B%E5%8B%9F');
    expect(contentListReturnPath({ contentListReturnTo: '/contents/other' })).toBe('/contents');
    expect(contentListReturnPath({ contentListReturnTo: '//example.com/contents' })).toBe('/contents');
    expect(contentListReturnPath({ contentListReturnTo: '/contents#frag' })).toBe('/contents');
    expect(contentListReturnPath(null)).toBe('/contents');
  });

  it('活动筛选返回只接受活动列表地址', () => {
    expect(activityListReturnPath({ activityListReturnTo: '/activities?tab=mine&q=x' })).toBe(
      '/activities?tab=mine&q=x',
    );
    expect(activityListReturnPath({ activityListReturnTo: '//example.com' })).toBe('/activities');
    expect(activityListReturnPath({ activityListReturnTo: '/notifications/no-1' })).toBe(
      '/notifications/no-1',
    );
    expect(activityListReturnPath({ activityListReturnTo: '/notifications/../login' })).toBe('/activities');
    expect(activityListReturnPath({ activityListReturnTo: '/activities/x' })).toBe('/activities');
  });
});
