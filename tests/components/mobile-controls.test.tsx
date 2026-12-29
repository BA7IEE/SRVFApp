import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi, afterEach, expect, it } from 'vitest';
import { Button, ButtonLink, IconButton, ListRow, Segmented, ConfirmDialog } from '@/ui';

afterEach(cleanup);

it.each(['sm', 'md', 'lg'] as const)('按钮 %s 默认不铺满、不误提交，等待时阻止连点', (size) => {
  const action = vi.fn();
  const view = (busy: boolean) => (
    <Button size={size} loading={busy} onClick={action}>
      保存说明
    </Button>
  );
  const { rerender } = render(view(false));
  const save = screen.getByRole('button', { name: '保存说明' });
  expect(save).toHaveAttribute('type', 'button');
  expect(save).not.toHaveClass('w-full');
  expect(save).toHaveClass(size === 'lg' ? 'min-h-12' : 'min-h-11');
  fireEvent.click(save);
  rerender(view(true));
  expect(save).toHaveAttribute('aria-busy', 'true');
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(action).toHaveBeenCalledTimes(1);
});

it('列表跳转与行内操作并列，禁用行没有可点击的链接', () => {
  const retry = vi.fn();
  render(
    <MemoryRouter>
      <ListRow title="活动资料" to="/activities/42" />
      <IconButton label="重读活动资料" size="sm" onClick={retry}>
        <span aria-hidden>↻</span>
      </IconButton>
      <ListRow title="审核记录" disabled to="/records" />
      <ButtonLink variant="ghost" to="/more">
        查看详情
      </ButtonLink>
    </MemoryRouter>,
  );
  const link = screen.getByRole('link', { name: '活动资料' });
  expect(link).toHaveAttribute('href', '/activities/42');
  expect(within(link).queryByRole('button')).toBeNull();
  expect(screen.queryByRole('link', { name: '审核记录' })).toBeNull();
  expect(screen.getByRole('link', { name: '查看详情' })).not.toHaveClass('w-full');
  const button = screen.getByRole('button', { name: '重读活动资料' });
  expect(button).toHaveClass('size-11');
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledTimes(1);
});

it('分段选择对读屏说明当前值，禁用选项不能切换', () => {
  const change = vi.fn();
  render(
    <Segmented
      options={[
        { label: '全部', value: 'all' },
        { label: '我的', value: 'mine' },
        { label: '已归档', value: 'archived', disabled: true },
      ]}
      value="all"
      ariaLabel="活动类型"
      onChange={change}
    />,
  );
  const group = within(screen.getByRole('radiogroup', { name: '活动类型' }));
  expect(group.getByRole('radio', { name: '全部' })).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(group.getByRole('radio', { name: '已归档' }));
  fireEvent.click(group.getByRole('radio', { name: '我的' }));
  expect(change.mock.calls).toEqual([['mine']]);
});

it('危险操作取消不写入，确认后等待状态只能核对，不能再次提交', () => {
  const confirm = vi.fn(),
    cancel = vi.fn(),
    check = vi.fn();
  const view = (busy: boolean) => (
    <ConfirmDialog
      open
      danger
      title="撤销本场签到码？"
      description="原码将立即失效"
      cancelLabel="保留签到码"
      confirmLabel="撤销签到码"
      loading={busy}
      onConfirm={confirm}
      onCancel={cancel}
      onStopWaiting={check}
    />
  );
  const { rerender } = render(view(false));
  const panel = within(screen.getByRole('dialog', { name: '撤销本场签到码？' }));
  fireEvent.click(panel.getByRole('button', { name: '保留签到码' }));
  expect(confirm).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
  const ok = panel.getByRole('button', { name: '撤销签到码' });
  expect(ok).toHaveClass('bg-danger-tint');
  fireEvent.click(ok);
  rerender(view(true));
  fireEvent.click(ok);
  expect(ok).toBeDisabled();
  fireEvent.click(panel.getByRole('button', { name: /停止等待/ }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
});
