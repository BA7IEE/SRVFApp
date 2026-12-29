import type { ReactElement } from 'react';
import { Button } from '@/ui';

/** 底部表单仅放取消和一个提交动作。让出空间给中文操作名和上方输入区。 */
export function SettlementActions({
  onCancel,
  busy,
  children,
}: {
  onCancel: () => void;
  busy: boolean;
  children: ReactElement;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
      <Button variant="ghost" onClick={onCancel} disabled={busy}>
        取消
      </Button>
      {children}
    </div>
  );
}
