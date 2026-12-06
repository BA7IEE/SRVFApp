import { describe, expect, it, vi } from 'vitest';
import { createHashRouter } from 'react-router-dom';
import { normalizeEncodedScanHash, restoreEncodedScanHash } from '@/app/scan-hash-compat';

const marker = 'v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);

describe('扫码落地兼容', () => {
  it('只把完整有效的编码分隔符还原为 HashRouter 的内部片段', () => {
    const input = `#/attendance/scan%23${marker}`;
    expect(normalizeEncodedScanHash(input)).toBe(`#/attendance/scan#${marker}`);
    window.history.replaceState({ fixture: 1 }, '', `/h5/srvfapp/${normalizeEncodedScanHash(input)}`);
    const router = createHashRouter([{ path: '/attendance/scan', id: 'scan' }, { path: '*', id: 'notfound' }]);
    expect(router.state.matches.at(-1)?.route.id).toBe('scan');
    expect(router.state.location.hash).toBe(`#${marker}`);
    router.dispose();
  });
  it('启动前原位还原，保留历史状态和查询，其他路径不修改', () => {
    window.history.replaceState({ key: 'original' }, '', `/h5/srvfapp/?source=test#/attendance/scan%23${marker}`);
    const oldLength = window.history.length;
    restoreEncodedScanHash('/h5/srvfapp/');
    expect(window.location.hash).toBe(`#/attendance/scan#${marker}`);
    expect(window.location.search).toBe('?source=test');
    expect(window.history.state).toEqual({ key: 'original' });
    expect(window.history.length).toBe(oldLength);
    window.history.replaceState(null, '', `/other/#/attendance/scan%23${marker}`);
    restoreEncodedScanHash('/h5/srvfapp/');
    expect(window.location.hash).toBe(`#/attendance/scan%23${marker}`);
  });
  it.each([
    '#/attendance/scan%23v2.short.abc.bad',
    `#/attendance/scan#${marker}`,
    `#/other%23${marker}`,
    `#/attendance/scan%2523${marker}`,
    `#/attendance/scan%23${marker}?x=1`,
    `#/attendance/scan%23${marker}%23extra`,
  ])('不处理非精确格式 %s', (hash) => {
    expect(normalizeEncodedScanHash(hash)).toBeNull();
  });
  it('不输出扫码引用', () => {
    const log = vi.spyOn(console, 'log');
    normalizeEncodedScanHash(`#/attendance/scan%23${marker}`);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
