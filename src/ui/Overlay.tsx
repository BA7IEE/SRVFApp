import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button, IconButton } from './Button';

const openOverlays = new Set<() => void>();
let previousBodyOverflow = '';

function handleEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return;
  const closeTop = Array.from(openOverlays).at(-1);
  if (!closeTop) return;

  event.preventDefault();
  closeTop();
}

function useOverlay(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const close = () => closeRef.current();
    if (openOverlays.size === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleEscape);
    }
    openOverlays.add(close);

    return () => {
      openOverlays.delete(close);
      if (openOverlays.size === 0) {
        window.removeEventListener('keydown', handleEscape);
        document.body.style.overflow = previousBodyOverflow;
      }
    };
  }, [open]);
}

/** 底部抽屉：表单、筛选、补充说明。 */
export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <button type="button" aria-label="关闭" onClick={onClose} className="absolute inset-0 bg-black/45 animate-[fade-in_160ms_ease-out]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={cn(
          'relative mx-auto flex max-h-[88dvh] w-full max-w-[560px] flex-col rounded-t-sheet bg-surface shadow-sheet animate-[sheet-in_240ms_cubic-bezier(0.2,0.8,0.2,1)]',
          className,
        )}
      >
        <div aria-hidden className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-hairline-strong" />
        <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-2 pb-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-ink">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-ink-2">{description}</p>}
          </div>
          <IconButton label="关闭" onClick={onClose}>
            <X size={20} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
        {footer && <div className="shrink-0 border-t border-hairline px-4 py-3 pb-[calc(0.75rem+var(--safe-bottom))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** 居中对话框：确认、简短表单。 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="关闭" onClick={onClose} className="absolute inset-0 bg-black/45 animate-[fade-in_160ms_ease-out]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={cn('relative max-h-[calc(100dvh-2rem)] w-full max-w-[400px] overflow-y-auto overscroll-contain rounded-card bg-surface p-5 shadow-pop animate-[fade-in_180ms_ease-out]', className)}
      >
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {description && <div className="mt-1.5 text-sm text-ink-2">{description}</div>}
        {children && <div className="mt-4">{children}</div>}
        {footer && <div className="mt-5 flex gap-2 [&>button]:flex-1">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** 不可逆或影响他人的操作必须二次确认，并写明会发生什么。 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
  onStopWaiting,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onStopWaiting?: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" block onClick={loading && onStopWaiting ? onStopWaiting : onCancel} disabled={loading && !onStopWaiting}>
            {loading && onStopWaiting ? '停止等待并核对状态' : cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} block onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
