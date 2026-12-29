import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sheet, ConfirmDialog } from '@/ui/Overlay';

afterEach(() => { cleanup(); document.body.style.overflow = ''; });

describe('ordinary stacked confirmation completion', () => {
  it('restores the original overflow after both dialogs close together', () => {
    function NormalFlow() {
      const [sheet, setSheet] = useState(true);
      const [confirm, setConfirm] = useState(false);
      return React.createElement(React.Fragment, null,
        React.createElement(Sheet, { open: sheet, onClose: () => setSheet(false), title: '撤销现场码', children:
          React.createElement('button', { onClick: () => setConfirm(true) }, '下一步确认') }),
        React.createElement(ConfirmDialog, { open: confirm, onCancel: () => setConfirm(false), title: '确认撤销', confirmLabel: '确定撤销', onConfirm: () => {
          setConfirm(false);
          setSheet(false);
        } }),
      );
    }
    document.body.style.overflow = 'auto';
    render(React.createElement(NormalFlow));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: '下一步确认' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '确定撤销' }));
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(document.body.style.overflow).toBe('auto');
  });
});

it('closes only the top confirmation on Escape and keeps the reason sheet intact', () => {
  function KeyboardFlow() {
    const [sheet, setSheet] = useState(true);
    const [confirm, setConfirm] = useState(false);
    const [reason, setReason] = useState('');
    return React.createElement(React.Fragment, null,
      React.createElement(Sheet, {
        open: sheet,
        onClose: () => setSheet(false),
        title: '作废二维码',
        children: [
          React.createElement('input', {
            key: 'reason',
            'aria-label': '作废原因',
            value: reason,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => setReason(event.target.value),
          }),
          React.createElement('button', { key: 'next', onClick: () => setConfirm(true) }, '下一步确认'),
        ],
      }),
      React.createElement(ConfirmDialog, {
        open: confirm,
        title: '确认作废二维码',
        confirmLabel: '确认作废',
        onConfirm: () => undefined,
        onCancel: () => setConfirm(false),
      }),
    );
  }

  document.body.style.overflow = 'auto';
  render(React.createElement(React.StrictMode, null, React.createElement(KeyboardFlow)));
  fireEvent.change(screen.getByRole('textbox', { name: '作废原因' }), { target: { value: '合成复验' } });
  fireEvent.click(screen.getByRole('button', { name: '下一步确认' }));

  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '确认作废二维码' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '作废二维码' })).toBeTruthy();
  expect((screen.getByRole('textbox', { name: '作废原因' }) as HTMLInputElement).value).toBe('合成复验');
  expect(document.body.style.overflow).toBe('hidden');

  fireEvent.keyDown(window, { key: 'Escape', repeat: true });
  expect(screen.getByRole('dialog', { name: '作废二维码' })).toBeTruthy();

  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '作废二维码' })).toBeNull();
  expect(document.body.style.overflow).toBe('auto');
});

it('确认前取消不提交，等待中再点不重复提交，停止等待只触发核对', () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const onStopWaiting = vi.fn();
  const dialog = (loading: boolean) => React.createElement(ConfirmDialog, {
    open: true,
    title: '撤销这张现场码？',
    confirmLabel: '确认撤销',
    cancelLabel: '返回检查',
    onConfirm,
    onCancel,
    onStopWaiting,
    loading,
  });
  const { rerender } = render(dialog(false));
  fireEvent.click(screen.getByRole('button', { name: '返回检查' }));
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: '确认撤销' }));
  rerender(dialog(true));
  const busy = screen.getByRole('button', { name: '确认撤销' });
  expect(busy).toBeDisabled();
  expect(busy).toHaveAttribute('aria-busy', 'true');
  fireEvent.click(busy);
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  expect(onStopWaiting).toHaveBeenCalledTimes(1);
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onCancel).toHaveBeenCalledTimes(1);
});
