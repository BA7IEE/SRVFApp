# SRVFApp · Agent 约定

做业务功能或修 Bug 前，先查父目录的[跨仓活地图](../_cross-repo/README.md)。

SRVF 队员端 H5/PWA（React + Vite）。本地开发可在 Mock 和真实后端 `srvf-nest-api` 之间切换。以 `VITE_DATA_SOURCE=real` 构建时锁定真实数据源。
本文件适用于本仓的改动。首发范围及版本见[首发版本和验收范围](https://github.com/BA7IEE/srvf-nest-api/blob/main/docs/stage1/PROGRESS.md)。按任务范围查阅对应源码和文档。

## 分层快测梯子

1. 核对契约时运行 `pnpm contract:check`，检查仓内生成客户端与契约锁是否一致。
2. 调试单个功能时运行 `pnpm test <单文件>`，例如 `pnpm test tests/components/team-join-disabled.test.tsx`。
3. 提交前运行 `pnpm check`，依次完成契约校验、Lint、全量测试和构建（含类型检查）。

## 已拍板现状

- 三仓首发已上线。活动报名不设贡献分门槛。E4 保持关闭；短信与企微已在生产开启可用。
- 旧考勤与 `SRVFMobileWeb` 已退役。协作规则以 `AGENTS.md` 为准，不使用 `.cursorignore`。
- 后端契约变更合入 `main` 后，手机端再同步契约摘要和生成客户端，运行 `pnpm contract:check`。

## 0. 上位规则（不可覆盖）

- 遵守工作盘根目录的 `AGENTS.md`。只在本仓内工作，不在内置盘建替代项目。机器级缓存和配置留在仓外，pnpm store 宜与项目同卷，参考 [`.npmrc.example`](.npmrc.example)。
- 未经用户明确要求，不 `git init`、不 commit、不 push、不改 remote。合并、发布、部署、切流及操作生产数据库须经维护者明确授权。
- README / AGENTS / 日志 / 种子数据里不写真实 token、密码、密钥、真实人员资料；演示数据一律虚构。
- 以当前候选的后端契约与源码为准。历史参考检出只供只读追溯，不修改或运行。
- [生成客户端](src/api/generated/README.md)和[契约锁](scripts/contract-digest/lock.json)须来自同一份已核准的后端契约产物。两者均禁止手改，来源提交和校验值以契约锁为准。

## 1. 本地开发

启动与数据源配置见 [README](README.md)，命令的实际行为以 [package.json](package.json) 为准。完整检查见[验证](#验证)。

## 2. 真相来源（按优先级）

1. `src/api/generated/app/types.ts`、`src/api/generated/auth/types.ts`：DTO 字段、请求体、查询参数。**字段真相在这里，不手抄、不凭记忆。**
2. `src/api/generated/app/client.ts`、`src/api/generated/auth/client.ts`：方法名（`ControllerAction` 命名）与调用签名。
3. 与契约锁和候选版本匹配的后端源码：状态机、过滤/排序规则、错误码、幂等与校验顺序。入口：`../srvf-nest-api/src/modules/**`，错误码在 `../srvf-nest-api/src/common/exceptions/biz-code.constant.ts`。
4. `src/mock/types.ts` 是演示库的**内部记录**形状，不是 DTO；handler 负责投影成 DTO。

前端和 Mock 依照目标版本的契约与后端行为实现。新增或调整后端字段、数据结构（schema）、权限（RBAC）、状态及流转须在后端确认并同步契约。缺少依据时标明缺口，避免自行推断实现。

## 3. 分层与依赖方向

```
src/api        传输、设置、错误、QueryClient、生成客户端（不含业务）
src/auth       会话（zustand）：boot / login / refresh / logout
src/lib        纯函数与 hooks（format、labels、nullable、query、hooks、operation-key）
src/ui         共享设计系统
src/app        路由表与外壳（唯一路由表在 app/router.tsx）
src/features   业务页面，按域分目录
src/mock       内置演示后端：engine / kit / domain / handlers / seed
```

依赖方向：`features → app / ui / lib / auth / api`；`mock → lib`（与 generated 类型）；`mock` 不依赖 `api` 的运行时。

## 4. API 调用规则

- 统一用 `api.app.<ControllerAction>(...)` / `api.auth.<...>(...)`，返回信封 `{ code, message, data }`，取 `.data`。不要自己拼 `fetch`。
- **可空标量**：生成类型把部分 nullable 标量兜底成 `Record<string, unknown> | null`，运行时其实是 string/number/boolean。读用 `asText / asNumber / asBoolean / textOf`（`@/lib/nullable`），写 Mock 用 `toNullable`。
- 列表：`useInfiniteList(queryKey, fetchPage, enabled)` + `flattenPages`；`pageSize ≤ 200`。
- 写操作：`useAppMutation`（失败自动 toast）→ 成功后 `queryClient.invalidateQueries` 对应键。
- 查询键：feature 自己的键定义在各自 `api.ts`，前缀按域（`['activities', …]`、`['manage', …]`、`['settlement', …]`…）。
- **幂等键**：带 `operationKey` 的命令用 `useOperationKey()`——一次意图一个键，重试沿用同一键；意图变了必须 `rotate()`。不要换键自动补偿未确认的结果。
- 错误：只用 `ApiError`（`isApiError`、`errorMessage`）。服务端中文 message 直接展示；网络失败且是写操作时（`isResultUnknown`）提示用户核对状态，不要自动重试。
- 鉴权：会话只走 `@/auth/session`（`useSession / useMe / useCapabilities / useSessionStatus`）。access token 只在内存，**不写 Web Storage、URL、日志**。
- 受保护二维码：`api.svg(path)` 返回 SVG 文本，交给 `<QrCode svg={...} />`；**不解析、不持久化、不打印**凭证码内容。
- multipart：`api.form(path, formData)`。
- 时间：业务日期一律北京时间口径，用 `@/lib/format`（`bj / fmtDateTime / fmtRange / fmtRelative / beijingDay / toDateTimeLocal / fromDateTimeLocal …`）。

## 5. Mock 规则

- handler 文件只导出路由数组：`export const xRoutes: RouteDef[]`、`export const xRawRoutes: RawRouteDef[]`（multipart / SVG）。`src/mock/routes.ts` 已经合并全部 handler，**不要改 routes.ts / engine.ts / kit.ts / seed/index.ts**。
- `route('GET', '/api/app/v1/...', (ctx) => data)`：模式写完整路径，`:name` 是路径参数；返回值就是信封里的 `data`；失败 `throw fail.xxx()`。
- 权限：队员端点 `requireMember(ctx)`；管理端点必须按职责判定——`isManager / canManageRegistrations / canManageAttendance`（`kit.ts`），不满足 `throw fail.forbidden()`。
- 错误码必须与后端一致（查 `biz-code.constant.ts`），不要自造。
- 状态以 `ctx.db` 为准；写操作直接改 db，engine 在非 GET 后持久化。ID 用 `ctx.id('prefix')`。
- 幂等命令用 `withOperationKey(ctx, scope, key, intent, run)`；需要二次确认的命令用 `assertConfirmed(ctx.body)`。
- 投影必须与 generated DTO 对齐：必填字段不能是 `null`；可空标量用 `toNullable`。
- 种子按业务域分文件，只写该域的集合。共享的 `seed/base.ts` 保持原有职责。
- 共享文件（`types.ts`、`domain/*`）原则只读。授权范围内确需新增字段时，仅做必要的追加，说明影响范围。禁止整文件重写。

### 仅限本地演示数据的跨域契约

- `src/mock/domain/ledger.ts` 推导演示账本和证明。真实页面依赖本人接口，正式时长读取有效认定汇总，不能把基础分录小计当作更正后的时长。结算入账、时长提交、更正提交后调用 `rebuildLedger(db)`；账本域只读 `db.ledger / db.timeProof`，并用 `inFlightTotals(db, memberId)`、`proofSetHash(db, memberId, from, to)`。**不要手写账本行。**
- 账本分录类型是后端四值闭集：`service_credit / contribution_credit / service_reversal / contribution_reversal`。
- `src/mock/domain/segments.ts` 的 `buildSegments(db, activityId, sessionId?)` 是服务时段的唯一推导；`domain/punch.ts` 的 `recordPunch` 是打卡事件的唯一写入入口；`domain/qualification.ts` 是资格与保险判定。
- `src/mock/domain/projection.ts` 是活动/报名 DTO 的投影函数；管理端需要新投影时写在 handler 所在域内，不要改它。

## 6. 界面与交互

改动涉及页面、交互、文案、样式或组件时，按范围查阅[设计说明](docs/DESIGN.md)。全局和各业务域沿用同一套组件与设计规则。

## 7. 路由与入口

现行路径及页面对应关系以[路由定义](src/app/router.tsx)为准。

活动结束后，管理详情页置顶「活动收尾」五步卡片，与收尾页共用同一套引导。送审只在收尾主线办理。
日常入口为「报名与审核」「现场签到」「活动设置」。默认收起的「其他工具（非必填）」包含活动成果、时长更正、分类时长明细、访客与邀请和分配，按现有权限显示。分类时长明细只读。

## 8. 改动边界

- 业务页、接口封装、Mock handler、种子和测试按域组织。活动本身与场次、岗位、报名表、资格等结构策略仍分文件。
- 共享组件、路由、会话、Mock 公共逻辑和依赖只在任务确有需要且授权涵盖时改动。涉及已有并行改动时与实际所有者协调，保留无关工作。
- 页面按实际流程处理加载、空、错误和成功四种状态。凭证和权限按本文件的 API 规则处理。不得将令牌、凭证码或密码写入日志、URL 或 `localStorage`。刷新令牌仅由 `src/auth/session.ts` 管理。

## 验证

Vitest 5.1.2 暂用默认进程池。单跑 `pnpm test tests/components/onsite-credential-feedback.test.tsx --pool=vmThreads` 可复现 `Vite module runner has been closed`，全量测试有时不报错。

用锁定依赖运行 `pnpm check` 作为完整本地检查，入口与 [GitHub Actions](.github/workflows/check.yml) 一致。按改动范围补对应的功能、浏览器或视觉复验，并注明实际验证的环境。禁止跳过仓库启用的提交钩子或绕过 CI 门禁。检查失败时修复或如实报告。
