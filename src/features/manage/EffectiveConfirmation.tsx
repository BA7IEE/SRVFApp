import { useRef, type KeyboardEvent, type MouseEvent as ButtonClick, type ReactNode, type TouchEvent } from 'react';
import { authBridge } from '@/api/auth-bridge';
import { Button } from '@/ui';

// 手机浏览器可能将键外的触摸吸附到邻近按钮。说明区覆盖上一阶段的整行，
// 再预留半个触控高度。发布与变更都不在同一落点切换读取和写入。
export function EffectiveNote({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1 flex min-h-16 items-center justify-center text-center text-sm text-pretty text-ink-2">
      {children}
    </p>
  );
}

export function suppressRepeat(e: KeyboardEvent<HTMLButtonElement>) {
  if ((e.key === 'Enter' || e.key === ' ') && (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229))
    e.preventDefault();
}

function inside(e: TouchEvent<HTMLButtonElement>) {
  const touch = e.changedTouches[0];
  const box = e.currentTarget.getBoundingClientRect();
  return touch && touch.clientX >= box.left && touch.clientX < box.right &&
    touch.clientY >= box.top && touch.clientY < box.bottom;
}

function returnToReview(button: HTMLButtonElement) {
  button.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
}

export function EffectiveConfirmation({
  children, disabled, onConfirm, variant,
}: {
  children: ReactNode;
  disabled?: boolean;
  variant?: 'secondary';
  onConfirm: () => void;
}) {
  // 使用触摸的原始位置，不能只看浏览器调整过的 click 落点。
  // 键盘与辅助技术可以直接激活，鼠标和下一次正常触摸不受上次手势影响。
  const outside = useRef(false);
  return (
    <Button
      className="flex-1"
      variant={variant}
      disabled={disabled}
      onKeyDown={suppressRepeat}
      onPointerDown={() => { outside.current = false; }}
      onTouchStart={(e) => {
        outside.current = e.touches.length !== 1 || !inside(e);
        if (outside.current) returnToReview(e.currentTarget);
      }}
      onTouchEnd={(e) => {
        outside.current ||= !inside(e);
        if (outside.current) returnToReview(e.currentTarget);
      }}
      onTouchCancel={(e) => {
        outside.current = true;
        returnToReview(e.currentTarget);
      }}
      onMouseDown={(e) => {
        // 浏览器把键外触摸合成为键内鼠标事件。在 click 之前阻止默认聚焦，
        // 否则下一次回车或空格会激活这个未被选中的按钮。
        if (outside.current) e.preventDefault();
      }}
      onClick={(e) => {
        if (e.detail && outside.current) {
          returnToReview(e.currentTarget);
          return;
        }
        rememberGesture(e);
        onConfirm();
      }}
    >
      {children}
    </Button>
  );
}

// 快速完成后弹层可能已卸载，原触点正下方却是添加协办或签到。只拦同一串点击。
// 按钮始终能立即使用，计时仅用于回收跨过弹层卸载的短期监听。
export function rememberGesture(
  event: ButtonClick<HTMLElement>,
  { action = event.currentTarget, reading = false }: { action?: HTMLElement; reading?: boolean } = {},
) {
  if (!event.detail) return;
  const rect = action.getBoundingClientRect();
  const { clientX, clientY } = event;
  const version = authBridge.getIdentityVersion();
  const controller = new AbortController();
  const end = () => controller.abort();
  const cleanup = window.setTimeout(end, 350);
  controller.signal.addEventListener('abort', () => window.clearTimeout(cleanup), { once: true });
  const near = (x: number, y: number) => Math.abs(x - clientX) <= 6 && Math.abs(y - clientY) <= 6;
  const stopRepeat = (next: MouseEvent) => {
    // 部分驱动跨元素时将双击拆为两次单击，因此也检查是否还在原触点。
    const samePoint = near(next.clientX, next.clientY);
    if (
      version !== authBridge.getIdentityVersion() || !next.detail || (next.detail === 1 && !samePoint) ||
      ((!reading || !samePoint) && next.target instanceof Node && action.contains(next.target)) ||
      next.clientX < rect.left || next.clientX >= rect.right || next.clientY < rect.top || next.clientY >= rect.bottom
    ) {
      end();
      return;
    }
    next.preventDefault();
    next.stopPropagation();
  };
  const options = { capture: true, signal: controller.signal };
  if (reading) {
    // 读取后列表移位，原触点可能被浏览器吸附到底栏，或让禁用的刷新键挤走焦点。
    // 在合成鼠标事件前核对真实触点。滑动、换位置和按键不属于这次连按。
    document.addEventListener('touchend', (e) => {
      const touch = e.changedTouches[0];
      if (version !== authBridge.getIdentityVersion() || !touch || e.touches.length ||
        e.changedTouches.length !== 1 || !near(touch.clientX, touch.clientY)) {
        end();
        return;
      }
      if (e.cancelable) e.preventDefault();
    }, { ...options, passive: false });
  }
  document.addEventListener('mousedown', stopRepeat, options);
  document.addEventListener('click', stopRepeat, options);
  document.addEventListener('keydown', end, options);
  document.addEventListener('wheel', end, options);
  document.addEventListener('touchmove', end, options);
  document.addEventListener('visibilitychange', end, options);
  window.addEventListener('blur', end, { signal: controller.signal });
  window.addEventListener('hashchange', end, options);
  window.addEventListener('popstate', end, options);
}
