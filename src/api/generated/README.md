# 生成的 API 客户端（请勿手改）

本目录是后端 `BA7IEE/srvf-nest-api` 生成的 TypeScript 客户端的**原样拷贝**，
只含类型与调用签名，不含 baseURL、令牌或任何鉴权逻辑。

| 文件 | 来源（后端已核对的提交） |
|---|---|
| `shared/types.ts` | `docs/handoff/clients/shared/types.ts` |
| `app/types.ts` `app/client.ts` | `docs/handoff/clients/app/` |
| `auth/types.ts` `auth/client.ts` | `docs/handoff/clients/auth/` |

- 契约版本见生成文件头部的 `contractVersion`，精确来源提交和各文件校验值见[契约锁](../../../scripts/contract-digest/lock.json)。
- 刷新时使用同一份已核准的后端生成产物及对应的契约锁和检查器。运行 `pnpm contract:check` 核对本仓生成文件。
- 传输层（baseURL、Bearer、刷新、Mock 切换）在 `src/api/transport.ts`，鉴权在 `src/auth/session.ts`
