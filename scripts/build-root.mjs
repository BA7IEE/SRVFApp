// 正式 H5 构建使用调用方注入的浏览器参数。不要把地图服务端凭据交给 Vite。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const key = process.env.VITE_AMAP_WEB_KEY;
if (!key || !/^[A-Za-z0-9_-]{12,128}$/.test(key)) {
  throw new Error('请通过受控构建环境提供地图浏览器配置');
}
// 订阅模板是部署侧已有的公开输入，不能随入口切换丢失或自行补值。
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !name.startsWith('VITE_') || name === 'VITE_WECHAT_SUBSCRIBE_TEMPLATES',
));
const build = spawnSync('pnpm', ['build'], {
  stdio: 'inherit',
  env: {
    ...env,
    NODE_ENV: 'production',
    VITE_APP_BASE: '/',
    VITE_HASH_ROUTER: 'true',
    VITE_DATA_SOURCE: 'real',
    VITE_SESSION_MODE: 'h5',
    VITE_API_BASE_URL: '',
    VITE_AMAP_WEB_KEY: key,
    VITE_AMAP_SERVICE_HOST: '/_AMapService',
  },
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);

const manifest = JSON.parse(readFileSync('dist/manifest.webmanifest', 'utf8'));
if (manifest.scope !== '/' || manifest.start_url !== '/' || manifest.id !== '/h5/srvfapp/') {
  throw new Error('H5 根入口、作用域或安装身份与预期不符');
}
