import React, { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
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
