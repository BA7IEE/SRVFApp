import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it.each([undefined, '', 'fixture-a:演练,fixture-b'])('构建锁定根入口并原样沿用订阅配置 %s', value => {
  const dir = mkdtempSync(join(tmpdir(), 'srvf-entry-'));
  try {
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist/manifest.webmanifest'), JSON.stringify({
      start_url: '/', scope: '/', id: '/h5/srvfapp/',
    }));
    // 只观察构建进程收到的合成输入，不运行真实构建，也不读取机器已有的配置。
    writeFileSync(join(dir, 'pnpm'), `#!/bin/sh
test "$1" = build || exit 1
env | grep '^VITE_'
`, { mode: 0o700 });
    const result = execFileSync(process.execPath, [resolve('scripts/build-root.mjs')], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: dir + ':/usr/bin:/bin',
        VITE_AMAP_WEB_KEY: 'only-a-fixture',
        VITE_DATA_SOURCE: 'mock',
        VITE_API_BASE_URL: 'https://elsewhere.example.test',
        VITE_EXTRA: 'drop',
        VITE_WECHAT_SUBSCRIBE_TEMPLATES: value,
      },
    });
    const expected = [
      'VITE_AMAP_WEB_KEY=only-a-fixture', 'VITE_AMAP_SERVICE_HOST=/_AMapService',
      'VITE_DATA_SOURCE=real', 'VITE_API_BASE_URL=', 'VITE_APP_BASE=/',
      'VITE_HASH_ROUTER=true', 'VITE_SESSION_MODE=h5',
    ];
    if (value !== undefined) expected.push('VITE_WECHAT_SUBSCRIBE_TEMPLATES=' + value);
    expect(result.trim().split('\n').sort()).toEqual(expected.sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
