import { useCallback, useState } from 'react';

/**
 * operationKey：写命令的幂等键。
 * - 一次「意图」一个键：重试沿用同一个键（服务端据此重放首次结果）。
 * - 意图变了（表单内容改了、重新发起）必须换键，否则后端返回 21003。
 */
export function createOperationKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useOperationKey(): { key: string; rotate: () => string } {
  const [key, setKey] = useState(createOperationKey);
  const rotate = useCallback(() => {
    const next = createOperationKey();
    setKey(next);
    return next;
  }, []);
  return { key, rotate };
}
