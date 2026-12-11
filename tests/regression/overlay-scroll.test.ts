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
