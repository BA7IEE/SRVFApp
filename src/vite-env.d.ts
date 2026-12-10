/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /** 默认数据源：mock（内置演示数据）｜real（真实后端）。运行时可在设置里切换。 */
  readonly VITE_DATA_SOURCE?: 'mock' | 'real';
  /** 真实模式默认会话方式：h5（同源 HTTPS Cookie）｜token（Bearer + refresh）。 */
  readonly VITE_SESSION_MODE?: 'h5' | 'token';
  /** 真实模式 API 根地址；留空表示同源。 */
  readonly VITE_API_BASE_URL?: string;
  /** 高德 Web JS Key，与站点域名绑定。安全密钥由同源代理管理。 */
  readonly VITE_AMAP_WEB_KEY?: string;
  readonly VITE_AMAP_SERVICE_HOST?: string;
  /** 仅开发代理使用。 */
  readonly VITE_API_PROXY_TARGET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
