# 生成的 API 客户端（请勿手改）

本目录是后端 `BA7IEE/srvf-nest-api` 生成的 TypeScript 客户端的**原样拷贝**，
只含类型与调用签名，不含 baseURL、令牌或任何鉴权逻辑。

| 文件 | 来源（后端仓库 `main`） |
|---|---|
| `shared/types.ts` | `docs/handoff/clients/shared/types.ts` |
| `app/types.ts` `app/client.ts` | `docs/handoff/clients/app/` |
| `auth/types.ts` `auth/client.ts` | `docs/handoff/clients/auth/` |

- contractVersion：`0.72.0`（后端 `main` @ `2d29d3df`，2026-12-05）
- 后端生成命令：`pnpm docs:feclient`；契约变化时后端 CI 会校验产物是否与 `openapi.json` 一致
- 刷新方式：从后端 `docs/handoff/clients/` 重新拷贝这三个 surface 的 `types.ts` / `client.ts`，覆盖本目录
- 传输层（baseURL、Bearer、刷新、Mock 切换）在 `src/api/transport.ts`，鉴权在 `src/auth/session.ts`
