import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { act } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OverlayBackGuard, ConfirmDialog, Modal, Sheet } from '@/ui/Overlay';

afterEach(cleanup);

it.each([false, true])('提交中遮罩和退出键不会把请求当作已取消，允许主动核对=%s', (allowStop) => {
  const cancel = vi.fn();
  const submit = vi.fn();
  const stop = vi.fn();
  const view = (pending: boolean) => (
    <ConfirmDialog
      open
      title="取消这条报名？"
      confirmLabel="取消报名"
      cancelLabel="保留报名"
      loading={pending}
      onConfirm={submit}
      onCancel={cancel}
      onStopWaiting={allowStop ? stop : undefined}
    />
  );
  const { rerender } = render(view(false));
  fireEvent.click(screen.getByRole('button', { name: '取消报名' }));
  rerender(view(true));
  const panel = screen.getByRole('dialog');
  fireEvent.click(panel.previousElementSibling!);
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: '取消报名' }));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
  if (allowStop) {
    fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
    expect(stop).toHaveBeenCalledTimes(1);
  }
  rerender(view(false));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(cancel).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(cancel).toHaveBeenCalledTimes(2);
});

it('叠加确认框结束后先回到表单中的原按钮，关闭表单回到原入口', () => {
  function Flow() {
    const [sheet, setSheet] = useState(false);
    const [confirm, setConfirm] = useState(false);
    return (
      <>
        <button onClick={() => setSheet(true)}>编辑本场</button>
        <Sheet open={sheet} onClose={() => setSheet(false)} title="调整本场">
          <input aria-label="原因" />
          <button onClick={() => setConfirm(true)}>检查变更</button>
        </Sheet>
        <ConfirmDialog
          open={confirm}
          title="确认调整"
          confirmLabel="提交"
          onCancel={() => setConfirm(false)}
          onConfirm={() => setConfirm(false)}
        />
      </>
    );
  }
  render(
    <StrictMode>
      <Flow />
    </StrictMode>,
  );
  const entry = screen.getByRole('button', { name: '编辑本场' });
  entry.focus();
  fireEvent.click(entry);
  const sheet = screen.getByRole('dialog', { name: '调整本场' });
  expect(sheet).toHaveFocus();
  const next = within(sheet).getByRole('button', { name: '检查变更' });
  next.focus();
  fireEvent.click(next);
  expect(screen.getByRole('dialog', { name: '确认调整' })).toHaveFocus();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(next).toHaveFocus();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(entry).toHaveFocus();
});

it('弹层内保留显式焦点，Tab 不落到背景操作和禁用项', () => {
  render(
    <Modal open onClose={() => undefined} title={<span>调整原因</span>}>
      <button disabled>暂不可用</button>
      <button autoFocus>上一步</button>
      <button>下一步</button>
    </Modal>,
  );
  const first = screen.getByRole('button', { name: '上一步' });
  const last = screen.getByRole('button', { name: '下一步' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: 'Tab' });
  expect(first).toHaveFocus();
  expect(screen.getByRole('dialog')).toHaveAccessibleName('调整原因');
});

it('浏览器后退逐层退出，焦点和输入保留，等待回执期间不会离开或重复写入', async () => {
  const submit = vi.fn();
  function Flow() {
    const [sheet, show] = useState(false);
    const [confirm, ask] = useState(false);
    const [busy, wait] = useState(false);
    return <>
      <OverlayBackGuard />
      <button onClick={() => show(true)}>进入编辑</button>
      <Sheet open={sheet} title="修改" onClose={() => show(false)}>
        <input aria-label="理由" />
        <button onClick={() => ask(true)}>确认修改</button>
      </Sheet>
      <ConfirmDialog open={confirm} title="核对" loading={busy} confirmLabel="保存"
        onConfirm={() => { submit(); wait(true); }} onCancel={() => ask(false)}
        onStopWaiting={() => { wait(false); ask(false); }} />
    </>;
  }
  const router = createMemoryRouter([
    { path: '/', element: <p>列表</p> },
    { path: '/edit', element: <Flow /> },
  ], { initialEntries: ['/', '/edit'] });
  render(<StrictMode><RouterProvider router={router} /></StrictMode>);
  const back = async () => { await act(async () => { await router.navigate(-1); }); };
  const entry = screen.getByText('进入编辑');
  entry.focus();
  fireEvent.click(entry);
  fireEvent.change(screen.getByLabelText('理由'), { target: { value: '保留文字' } });
  const next = screen.getByText('确认修改');
  next.focus();
  fireEvent.click(next);
  await back();
  expect(next).toHaveFocus();
  expect(screen.getByLabelText('理由')).toHaveValue('保留文字');
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(next);
  fireEvent.click(screen.getByText('保存'));
  await back();
  expect(screen.getByText('核对')).toBeVisible();
  expect(submit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('停止等待并核对状态'));
  await back();
  expect(entry).toHaveFocus();
  await back();
  expect(screen.getByText('列表')).toBeVisible();
  router.dispose();
});
