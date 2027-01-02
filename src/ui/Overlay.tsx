import { useBlocker } from 'react-router-dom';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button, IconButton } from './Button';

type Overlay = {
  panel: HTMLDivElement;
  previous: HTMLElement | null;
  close: () => void;
};

const openOverlays = new Set<Overlay>();
let previousBodyOverflow = '';
const topOverlay = () => Array.from(openOverlays).at(-1);

// 浏览器在应用内回退时只退出当前顶层。等待中的确认框没有 close 回调，
// 仍由原操作读回结果。主动跳转、登录重定向不拦截，也不追加历史项。
export function OverlayBackGuard() {
  const requested = useRef<Overlay | undefined>(undefined);
  const blocker = useBlocker(({ historyAction }) => {
    if (historyAction !== 'POP') return false;
    requested.current = topOverlay();
    return !!requested.current;
  });
  useLayoutEffect(() => {
    if (blocker.state !== 'blocked') return;
    const layer = requested.current;
    requested.current = undefined;
    blocker.reset();
    if (layer && layer === topOverlay()) layer.close();
  }, [blocker]);
  return null;
}

function onOverlayKey(event: KeyboardEvent): void {
  const top = topOverlay();
  if (!top || event.defaultPrevented) return;
  if (event.key === 'Escape' && !event.repeat && !event.isComposing) {
    event.preventDefault();
    top.close();
    return;
  }
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
  const { panel } = top;
  const stops = Array.from(
    panel.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
    ),
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled, input[type="hidden"]') &&
      !el.closest('[hidden], [inert], [aria-hidden="true"]') &&
      (el.checkVisibility?.({ visibilityProperty: true }) ?? true),
  );
  const first = stops[0] ?? panel;
  const last = stops.at(-1) ?? panel;
  const current = document.activeElement;
  if (
    !stops.length ||
    current === panel ||
    !panel.contains(current) ||
    current === (event.shiftKey ? first : last)
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

function useOverlay(open: boolean, onClose: (() => void) | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const active = document.activeElement;
    const layer: Overlay = {
      panel,
      previous: active instanceof HTMLElement && !panel.contains(active) ? active : null,
      close: () => closeRef.current?.(),
    };
    if (openOverlays.size === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', onOverlayKey);
    }
    openOverlays.add(layer);
    // 默认读出弹层标题，不主动唤起软键盘。保留表单显式设置的焦点。
    if (!panel.contains(active)) panel.focus({ preventScroll: true });

    return () => {
      const wasTop = topOverlay() === layer;
      openOverlays.delete(layer);
      for (const child of openOverlays) {
        if (child.previous && panel.contains(child.previous)) child.previous = layer.previous;
      }
      if (openOverlays.size === 0) {
        window.removeEventListener('keydown', onOverlayKey);
        document.body.style.overflow = previousBodyOverflow;
      }
      if (!wasTop) return;
      const parent = topOverlay()?.panel;
      const previous = layer.previous;
      const target = previous?.isConnected && (!parent || parent.contains(previous)) ? previous : parent;
      if (panel.contains(document.activeElement) || document.activeElement === document.body) {
        target?.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return { ref, titleId };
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
  const { ref, titleId } = useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <button
        type="button"
        aria-label="关闭"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-ink/45 backdrop-blur-[2px] animate-[fade-in_160ms_ease-out]"
      />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          'relative mx-auto flex max-h-[88dvh] w-full max-w-[560px] flex-col rounded-t-sheet border-t border-hairline bg-surface shadow-sheet animate-[sheet-in_240ms_cubic-bezier(0.22,1,0.36,1)]',
          className,
        )}
      >
        <div aria-hidden className="mx-auto mt-2.5 h-1.5 w-11 shrink-0 rounded-full bg-hairline-strong" />
        <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-2.5 pb-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold tracking-tight text-ink">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-sm text-ink-2">{description}</p>}
          </div>
          <IconButton label="关闭" size="sm" onClick={onClose} className="-mr-1.5">
            <X size={20} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5">{children}</div>
        {footer && (
          <div className="shrink-0 border-t border-hairline bg-surface/95 px-4 py-3 pb-[calc(0.75rem+var(--safe-bottom))]">
            {footer}
          </div>
        )}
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
  onClose: (() => void) | undefined;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const { ref, titleId } = useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="关闭"
        tabIndex={-1}
        disabled={!onClose}
        onClick={onClose}
        className="absolute inset-0 bg-ink/45 backdrop-blur-[2px] animate-[fade-in_160ms_ease-out]"
      />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          'relative max-h-[calc(100dvh-2rem)] w-full max-w-[400px] overflow-y-auto overscroll-contain rounded-[22px] border border-hairline bg-surface p-5 shadow-pop animate-[modal-in_200ms_cubic-bezier(0.22,1,0.36,1)]',
          className,
        )}
      >
        <h2 id={titleId} className="text-lg font-semibold tracking-tight text-ink">
          {title}
        </h2>
        {description && <div className="mt-1.5 text-sm leading-relaxed text-ink-2">{description}</div>}
        {children && <div className="mt-4">{children}</div>}
        {footer && (
          <div className="mt-5 flex gap-2.5 [&>button]:flex-1 [&>button]:px-2 [&>button]:text-balance">
            {footer}
          </div>
        )}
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
      onClose={loading ? undefined : onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button
            variant="secondary"
            block
            onClick={loading && onStopWaiting ? onStopWaiting : onCancel}
            disabled={loading && !onStopWaiting}
          >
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
