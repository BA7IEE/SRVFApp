import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type DataSource = 'mock' | 'real';
export type SessionMode = 'h5' | 'token';
export type ThemePref = 'system' | 'light' | 'dark';

const envSource = import.meta.env.VITE_DATA_SOURCE === 'real' ? 'real' : 'mock';
const envSession = import.meta.env.VITE_SESSION_MODE === 'token' ? 'token' : 'h5';
// The acceptance/production build must not silently switch to demo data or a custom API.
export const lockRuntimeSettings = import.meta.env.VITE_DATA_SOURCE === 'real';
/** 即使使用演示数据打包，也不向正式构建开放调试入口。 */
export const showDataSourceSettings = import.meta.env.DEV && !lockRuntimeSettings;

interface SettingsState {
  /** 数据源：内置演示数据或真实后端。 */
  source: DataSource;
  /** 真实模式会话方式。h5 = 同源 HTTPS Cookie；token = Bearer + refresh（可跨域）。 */
  sessionMode: SessionMode;
  /** 真实模式 API 根地址；空串表示与页面同源。 */
  baseUrl: string;
  /** 演示数据模拟的网络延迟（毫秒），0 为无延迟。 */
  mockLatency: number;
  theme: ThemePref;
  setSource: (source: DataSource) => void;
  setSessionMode: (mode: SessionMode) => void;
  setBaseUrl: (baseUrl: string) => void;
  setMockLatency: (ms: number) => void;
  setTheme: (theme: ThemePref) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      source: envSource,
      sessionMode: envSession,
      baseUrl: import.meta.env.VITE_API_BASE_URL ?? '',
      mockLatency: 160,
      theme: 'system',
      setSource: (source) => { if (!lockRuntimeSettings) set({ source }); },
      setSessionMode: (sessionMode) => { if (!lockRuntimeSettings) set({ sessionMode }); },
      setBaseUrl: (baseUrl) => { if (!lockRuntimeSettings) set({ baseUrl: baseUrl.trim().replace(/\/+$/, '') }); },
      setMockLatency: (mockLatency) => set({ mockLatency: Math.max(0, Math.min(2000, mockLatency)) }),
      setTheme: (theme) => {
        try {
          localStorage.setItem('srvf.theme', theme);
        } catch {
          /* 无痕模式等场景忽略 */
        }
        set({ theme });
      },
    }),
    {
      name: 'srvfapp.settings',
      version: 1,
      merge: (persisted, current) => {
        const merged = { ...current, ...(persisted as Partial<SettingsState>) };
        return lockRuntimeSettings
          ? { ...merged, source: 'real', sessionMode: envSession, baseUrl: import.meta.env.VITE_API_BASE_URL ?? '' }
          : merged;
      },
    },
  ),
);

/** 非 React 环境读取当前设置（传输层、Mock 用）。 */
export function getSettings() {
  return useSettings.getState();
}

export const THEME_KEY = 'srvf.theme';

export function resolveDark(theme: ThemePref): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}
