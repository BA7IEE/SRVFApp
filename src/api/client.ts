import { createAppClient } from './generated/app/client';
import { createAuthClient } from './generated/auth/client';
import type { Fetcher } from './generated/shared/types';
import { transport } from './transport';

/**
 * 后端生成的类型与调用签名（contractVersion 0.72.0）——字段真相在这里，不手抄。
 * 方法名沿用生成器的 `ControllerAction` 命名；业务侧请在各 feature 的 api.ts 里包一层语义化 hook。
 */
const fetcher: Fetcher = (request) => transport().json(request);

export const app = createAppClient(fetcher);
export const auth = createAuthClient(fetcher);

/** multipart 上传，返回统一信封。 */
export const form = <T>(path: string, data: FormData) => transport().form<T>(path, data);

/** 受保护二维码 SVG 文本。 */
export const svg = (path: string) => transport().svg(path);

export const api = { app, auth, form, svg };

export type * from './generated/app/types';
export type * from './generated/auth/types';
export type { ApiEnvelope, PageResult, FetchRequest, Fetcher } from './generated/shared/types';
