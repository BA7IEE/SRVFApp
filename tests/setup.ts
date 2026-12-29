import '@testing-library/jest-dom/vitest';
import { beforeEach, vi } from 'vitest';

// React 只警告时，组件断言仍可能全绿。保留原始诊断，且只拦截无效 HTML 嵌套。
beforeEach(() => {
  const report = console.error.bind(console);
  let invalidNesting = false;
  const errors = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && /^In HTML, .* cannot be a (?:child|descendant) of /.test(args[0])) {
      invalidNesting = true;
    }
    report(...args);
  });
  return () => {
    errors.mockRestore();
    if (invalidNesting) throw new Error('React 报告了无效的 HTML 嵌套。检查上方组件栈和加载中的页面。');
  };
});
