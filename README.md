# SRVF 队员端

涉及手机界面时，先查[移动体验与组件选择](docs/MOBILE_UX.md)、[设计说明](docs/DESIGN.md)和[仓库协作约定](AGENTS.md)。公共组件在 [src/ui](src/ui/index.ts)。在本仓执行 `pnpm test tests/regression/mobile-ux.test.ts tests/components/mobile-controls.test.tsx` 可快速核对基础交互，提交前执行 `pnpm check`。

> [首发版本和验收范围](https://github.com/BA7IEE/srvf-nest-api/blob/main/docs/stage1/PROGRESS.md)保留当时的提交、联测结果和延期项。当前任务的三仓版本、地图和回执见[协作入口](AGENTS.md)。联测使用独立合成库，不沿用旧测试二维码。

深圳公益救援队数字化平台 · 队员移动端（H5 / PWA）。React 19 + Vite 8 + Tailwind CSS 4 + TanStack Query 5。

- 接入后端 App 与 Auth API。方法签名见 [App 生成客户端](src/api/generated/app/client.ts)和 [Auth 生成客户端](src/api/generated/auth/client.ts)。
- 含活动收尾、分类时长明细、时长更正、时长与贡献明细与时长证明。
- 内置 Mock 后端（浏览器内运行、localStorage 持久化），演示构建允许切换；真实数据构建锁定数据源、会话方式与 API 地址。

## 活动收尾

活动结束后，负责人从管理详情页顶部开始。考勤齐全、无需人工认定且具备既有时长与结算权限的常规活动，在手机上点五次即可完成。

1. 核对签到和签退，点「确认考勤无误，封场并生成结算」。系统生成草稿、认定时段并准备分类时长和贡献分。
2. 逐人查看结果，点「提交审核」。
3. 对照人数、总时长和贡献分合计，点「确认提交审核」。另两人分别初审和终审，页面自动更新。
4. 入账后点「关账」。如有检查未通过，按对应提示处理。
5. 点「完结活动（开放队员评价）」。提前终止的活动关账即完成，无需完结。

审核退回时，本次原因会显示在收尾卡片内。按需解锁考勤或逐人核对。分类时长明细只读，可在「其他工具（非必填）」查看。

## 快速开始

```bash
pnpm install --frozen-lockfile
pnpm dev        # http://127.0.0.1:5173，默认使用内置演示数据
```

演示账号（口令统一为 `demo-only`，登录页可一键点选）：

| 账号 | 身份 | 用途 |
| --- | --- | --- |
| `chenlan` | 陈岚 · 活动负责人 · 5 级正式队员 | 管理活动、考勤、结算 |
| `linhai` | 林海 · 3 级正式队员 · 协办 | 报名、签到、查看时长与贡献明细 |
| `zhoumo` | 周沫 · 志愿者（非正式队员） | 只看得到受邀活动 |
| `admin` | 系统管理员 · 无队员身份 | 验证队员端准入拦截 |

## 切换到真实 API

本地演示可在登录页或设置中切换。开发时可用 `pnpm dev:real` 读取仓内 `.env.real`。以 `VITE_DATA_SOURCE=real` 构建时，数据源、会话方式和 API 地址由构建配置锁定，浏览器保存的旧偏好不能覆盖它们。

会话选择以[设置实现](src/api/settings.ts)为准。仓内示例及本地 real 配置显式选择 token；未指定 token 时使用 h5 同源 HTTPS 会话。两种模式的凭据与企微绑定流程见[接口说明](docs/API.md)，网关接线见[企微回调手册](ops/wecom-callback-release.md)。

## 正式 H5 根入口

根路径候选以 `https://app.srvf.team/` 为入口，保留 Hash 路由。用已核准的地图浏览器配置运行 `pnpm build:root`。新旧静态目录、企微回调、扫码地址、Service Worker 和回退制品必须成套校验，详见[根路径发布与回退手册](ops/wecom-callback-release.md)。本地开发和通用构建命令保持原用法。

## 检查与预览

`pnpm check` 依次执行契约校验、ESLint、测试和构建（含一次类型检查），与 [GitHub CI](.github/workflows/check.yml)使用同一入口。运行 `pnpm build` 后，可用 `pnpm preview` 在本机 4173 端口预览生产构建。其他命令见 [package.json](package.json)。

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
- [docs/previews/mobile-fieldcraft-main/](docs/previews/mobile-fieldcraft-main/README.md)：FieldCraft 核心样板高清截图、交互优化与验证范围
- [docs/previews/me-fieldcraft-0103/](docs/previews/me-fieldcraft-0103/README.md)：我的域第二批（个人资料、账号、签到二维码、名册、入队、我的活动）高清截图与交互说明
- [docs/API.md](docs/API.md)：API 层、鉴权、错误、幂等和端点入口
- [docs/MOCK.md](docs/MOCK.md)：Mock 架构、种子、跨域契约、如何加接口

## 说明

- 仓库地址：<https://github.com/BA7IEE/SRVFApp>（公开）。
- 需要指定 pnpm store 时，按 [`.npmrc.example`](.npmrc.example) 配置本机 `.npmrc`，不要提交。
- 接口语义以 [契约锁](scripts/contract-digest/lock.json) 对应的后端源码为准。三仓并排检出时，在 `../srvf-nest-api/` 核对实现。
- PWA 只预缓存应用外壳与静态资源；接口响应永不进 Cache Storage（队员资料与结算数据不应留在共享设备上）。
