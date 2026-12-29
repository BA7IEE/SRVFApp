import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ActivityLink } from '@/features/activities/ActivityLink';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it.each(['department', 'invitation'] as const)('限制范围不提供复制入口 %s', (visibility) => {
  const title = document.title;
  const view = render(<MemoryRouter><ActivityLink activityId="abc" visibility={visibility} /></MemoryRouter>);
  expect(screen.queryByRole('button')).toBeNull();
  expect(document.title).toBe('活动详情 · SRVF 队员端');
  view.unmount();
  expect(document.title).toBe(title);
});
it('剪贴板拒绝时保留不含授权参数的可手动复制入口', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<MemoryRouter initialEntries={['/activities/abc?code=secret#fragment']}>
    <ActivityLink activityId="abc" visibility="internal" />
  </MemoryRouter>);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  const url = location.origin + '/activities/abc';
  expect(await screen.findByLabelText('活动链接')).toHaveValue(url);
  expect(writeText).toHaveBeenCalledWith(url);
});
