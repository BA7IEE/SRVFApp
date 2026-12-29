import { useEffect } from 'react';
import { resolveDark, useSettings } from '@/api/settings';

/** 把主题偏好落到 <html data-theme>，并同步系统栏颜色。 */
export function ThemeSync() {
  const theme = useSettings((state) => state.theme);

  useEffect(() => {
    const apply = () => {
      const dark = resolveDark(theme);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0a101d' : '#f2f5f9');
    };
    apply();
    if (theme !== 'system') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [theme]);

  return null;
}
