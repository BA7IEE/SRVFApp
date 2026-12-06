# SRVF 队员端

深圳公益救援队数字化平台 · 队员移动端（H5 / PWA）。React 19 + Vite 8 + Tailwind CSS 4 + TanStack Query 5。

- 全量覆盖后端 `srvf-nest-api` 的 App 接口：`/api/app/v1/*`（197 个方法）与 `/api/auth/v1/*`（26 个方法），契约版本 0.72.0。
- 含活动结算、分类时长结算、时长更正、我的参与账本与时长证明。
- 内置 Mock 后端（浏览器内运行、localStorage 持久化），可在登录页或「我的 → 设置」一键切换到真实 API。

## 快速开始

```bash
pnpm install
pnpm dev        # http://127.0.0.1:5173，默认使用内置演示数据
```

演示账号（口令统一为 `demo-only`，登录页可一键点选）：

| 账号 | 身份 | 用途 |
| --- | --- | --- |
| `chenlan` | 陈岚 · 活动负责人 · 5 级正式队员 | 管理活动、考勤、结算 |
| `linhai` | 林海 · 3 级正式队员 · 协办 | 报名、签到、账本 |
| `zhoumo` | 周沫 · 志愿者（非正式队员） | 只看得到受邀活动 |
| `admin` | 系统管理员 · 无队员身份 | 验证队员端准入拦截 |

## 切换到真实 API

三种方式（优先级从高到低）：

1. 运行时：登录页底部「数据源」→「真实 API」；或「我的 → 设置 → 数据源」。会话方式（token / h5）与 API 根地址在同一处。
2. 启动参数：`pnpm dev:real`（读取 `.env.real`：`VITE_DATA_SOURCE=real`、token 会话、`/api` 代理到 `http://127.0.0.1:3000`）。
3. 环境变量：复制 `.env.example` 为 `.env`，改 `VITE_DATA_SOURCE=real`。

会话方式：

- `token`（默认）：Bearer access（仅内存）+ refresh token（localStorage `srvf.auth.token`），可跨域，密码 / 短信 / 企微登录齐全。
- `h5`：同源 HTTPS Cookie 会话。后端该能力仍是 Draft，要求页面与 API 同源且 HTTPS。

## 脚本

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 开发服务器（Mock） |
| `pnpm dev:real` | 开发服务器（真实后端代理） |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint` | ESLint |
| `pnpm test` | Vitest（Mock 引擎与各域 handler 测试） |
| `pnpm build` | 类型检查 + 生产构建（含 PWA Service Worker） |
| `pnpm preview` | 预览生产构建（http://127.0.0.1:4173） |
| `pnpm check` | typecheck + lint + test + build |
| `pnpm format` | Prettier |

## 目录

```
src/api        传输层、数据源设置、错误、QueryClient、生成客户端（generated/ 请勿手改）
src/auth       会话：登录、刷新（单飞 + Web Lock）、登出
src/lib        格式化、字典、nullable 读取、列表 / 写操作 hooks
src/ui         设计系统
src/app        路由表与外壳
src/features   业务页面（home / activities / ledger / me / manage / manage-people / settlement / outcomes）
src/mock       内置演示后端（engine / kit / domain / handlers / seed）
tests/mock     Mock 行为测试
```

## 文档

- [AGENTS.md](AGENTS.md)：仓库内 agent 与协作者的硬性约定（先读这个）
- [docs/DESIGN.md](docs/DESIGN.md)：视觉方向、token、组件与图表规则
- [docs/API.md](docs/API.md)：API 层、鉴权、错误、幂等、端点清单
- [docs/MOCK.md](docs/MOCK.md)：Mock 架构、种子、跨域契约、如何加接口

## 说明

- 仓库地址：<https://github.com/BA7IEE/SRVFApp>（公开）。
- `.npmrc` 把 pnpm store 指向 `/Volumes/WorkSSD/Development/Stores/pnpm`（本机配置，不提交；模板见 `.npmrc.example`）。
- 后端参考副本（只读，维护者本机）：`/Volumes/WorkSSD/Development/Scratch/srvf-nest-api-reference-20261206/`，接口语义以 `srvf-nest-api` 源码为准。
- PWA 只预缓存应用外壳与静态资源；接口响应永不进 Cache Storage（队员资料与结算数据不应留在共享设备上）。
