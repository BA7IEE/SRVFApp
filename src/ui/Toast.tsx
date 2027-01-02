import { useEffect } from 'react';
import { create } from 'zustand';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { cn } from '@/lib/cn';

export type ToastTone = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  description?: string;
}

interface ToastState {
  items: ToastItem[];
  push: (tone: ToastTone, message: string, description?: string) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;

const useToastStore = create<ToastState>()((set) => ({
  items: [],
  push: (tone, message, description) => {
    const id = nextId++;
    set((state) => ({ items: [...state.items.slice(-2), { id, tone, message, description }] }));
  },
  dismiss: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
}));

/** 操作反馈：成功说「发生了什么」，失败说「怎么修」。 */
export const toast = {
  success: (message: string, description?: string) =>
    useToastStore.getState().push('success', message, description),
  error: (message: string, description?: string) =>
    useToastStore.getState().push('error', message, description),
  info: (message: string, description?: string) =>
    useToastStore.getState().push('info', message, description),
};

function ToastCard({ item }: { item: ToastItem }) {
  const dismiss = useToastStore((state) => state.dismiss);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(item.id), item.tone === 'error' ? 6000 : 3200);
    return () => clearTimeout(timer);
  }, [item.id, item.tone, dismiss]);

  const Icon = item.tone === 'success' ? CheckCircle2 : item.tone === 'error' ? AlertCircle : Info;
  const iconTone =
    item.tone === 'success'
      ? 'text-on-ink-ok'
      : item.tone === 'error'
        ? 'text-on-ink-danger'
        : 'text-on-ink-info';

  return (
    <button
      type="button"
      onClick={() => dismiss(item.id)}
      className="pointer-events-auto flex w-full items-start gap-2.5 rounded-[16px] bg-ink/95 px-4 py-3 text-left text-surface shadow-pop backdrop-blur-md animate-[modal-in_180ms_cubic-bezier(0.22,1,0.36,1)]"
    >
      <Icon size={18} className={cn('mt-0.5 shrink-0', iconTone)} />
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{item.message}</span>
        {item.description && <span className="mt-0.5 block text-xs text-surface/75">{item.description}</span>}
      </span>
    </button>
  );
}

export function ToastViewport() {
  const items = useToastStore((state) => state.items);
  if (items.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+12px)] z-[60] mx-auto flex w-full max-w-[560px] flex-col gap-2 px-4"
    >
      {items.map((item) => (
        <ToastCard key={item.id} item={item} />
      ))}
    </div>
  );
}
