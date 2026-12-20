import { useCallback, useEffect, useRef, useState } from 'react';

/** 防抖：搜索框等。 */
export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** 每隔 interval 刷新一次的「现在」（倒计时、相对时间）。 */
export function useNow(interval = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export function useCopyToClipboard(resetAfter = 1800): { copied: boolean; copy: (text: string) => Promise<boolean> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => (timer.current ? clearTimeout(timer.current) : undefined), []);
  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), resetAfter);
        return true;
      } catch {
        return false;
      }
    },
    [resetAfter],
  );
  return { copied, copy };
}

export interface GeoPosition {
  longitude: number;
  latitude: number;
  accuracy: number;
}

export type GeoState = 'idle' | 'locating' | 'ready' | 'denied' | 'unavailable';

export function getPositionOnce(timeout = 10_000): Promise<GeoPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('当前设备不支持定位'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          longitude: position.coords.longitude,
          latitude: position.coords.latitude,
          accuracy: position.coords.accuracy,
        }),
      (error) => reject(error),
      { enableHighAccuracy: true, timeout, maximumAge: 0 },
    );
  });
}

/** 定位 hook：失败时给出明确状态，由调用方决定是否提供「演示定位」兜底。 */
export function useGeolocation(): { state: GeoState; position: GeoPosition | null; error: string | null; request: () => void } {
  const [state, setState] = useState<GeoState>('idle');
  const [position, setPosition] = useState<GeoPosition | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestId = useRef(0);
  const request = useCallback(() => {
    const id = ++requestId.current;
    setPosition(null);
    setState('locating');
    setError(null);
    getPositionOnce().then(
      (value) => {
        if (id !== requestId.current) return;
        setPosition(value);
        setState('ready');
      },
      (reason: unknown) => {
        if (id !== requestId.current) return;
        const code = typeof reason === 'object' && reason && 'code' in reason ? Number((reason as { code: unknown }).code) : 0;
        if (code === 1) {
          setState('denied');
          setError('定位权限被拒绝，请在浏览器设置中允许定位');
        } else if (code === 2 || code === 3) {
          setState('unavailable');
          setError(code === 3 ? '定位超时，请重试' : '暂时无法获取位置');
        } else {
          setState('unavailable');
          setError(reason instanceof Error ? reason.message : '定位失败');
        }
      },
    );
  }, []);

  return { state, position, error, request };
}
