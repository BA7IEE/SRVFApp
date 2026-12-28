# SRVFApp · Agent 约定

做业务或修 Bug 前，先查配对根的 `AGENTS.md` 和 `_cross-repo/README.md`，按需读五份地图中的相关章节、模块规则和技能。独立启动时从任务记录找三仓父目录及 `_cross-repo/SRVF 当前工程交接.md`，核对提交和回执。缺资料时标明未核项，不假定自动加载。

本地可切换 Mock 和真实后端。`VITE_DATA_SOURCE=real` 构建锁定真实数据源。

## 分层快测梯子

1. 核对契约时运行 `pnpm contract:check`，检查仓内生成客户端与契约锁是否一致。
2. 调试单个功能时运行 `pnpm test <单文件>`，例如 `pnpm test tests/components/team-join-disabled.test.tsx`。
3. 提交前运行 `pnpm check`，依次完成契约校验、Lint、全量测试和构建（含类型检查）。

## 已拍板现状

- 活动报名不设贡献分门槛。E4 保持关闭。开发测试默认不实发，变更开关或实发须另获明确授权。
- 旧考勤与 `SRVFMobileWeb` 已退役。协作规则以 `AGENTS.md` 为准，不使用 `.cursorignore`。
- 后端先合入 `main`，两端再同步同版契约并按上方步骤校验。

## 0. 上位规则（不可覆盖）

- 遵守适用的上级 `AGENTS.md`。只在本仓内工作，不在内置盘建替代项目。机器级缓存和配置留在仓外，pnpm store 宜与项目同卷，参考 [`.npmrc.example`](.npmrc.example)。
- 未经用户明确要求，不 `git init`、不 commit、不 push、不改 remote。合并、发布、部署、切流及操作生产数据库须经维护者明确授权。
- README / AGENTS / 日志 / 种子数据里不写真实 token、密码、密钥、真实人员资料；演示数据一律虚构。
- 以当前候选的后端契约与源码为准。历史参考检出只供只读追溯，不修改或运行。
- [生成客户端](src/api/generated/README.md)和[契约锁](scripts/contract-digest/lock.json)须来自同一份已核准的后端契约产物。两者均禁止手改，来源提交和校验值以契约锁为准。

## 1. 本地开发

启动与数据源配置见 [README](README.md)，命令的实际行为以 [package.json](package.json) 为准。完整检查见[验证](#验证)。

## 2. 接口与实现依据

1. `src/api/generated/app/types.ts`、`src/api/generated/auth/types.ts`：DTO 字段、请求体、查询参数。以同版后端生成结果为准。
2. `src/api/generated/app/client.ts`、`src/api/generated/auth/client.ts`：方法名（`ControllerAction` 命名）与调用签名。
3. 与契约锁和候选版本匹配的后端源码：状态机、过滤/排序规则、错误码、幂等与校验顺序。入口：`../srvf-nest-api/src/modules/**`，错误码在 `../srvf-nest-api/src/common/exceptions/biz-code.constant.ts`。
4. `src/mock/types.ts` 是演示库的**内部记录**形状，不是 DTO；handler 负责投影成 DTO。

前端与 Mock 都按目标契约实现。字段、结构、权限、状态及流转变化须经后端确认并同步。依据不足时记录缺口，不猜测。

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

- handler 文件只导出路由数组：`export const xRoutes: RouteDef[]`、`export const xRawRoutes: RawRouteDef[]`（multipart / SVG）。`src/mock/routes.ts` 已经合并全部 handler，普通业务任务不得改 `routes.ts`、`engine.ts`、`kit.ts` 或 `seed/index.ts`。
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

改动涉及页面、交互、文案、样式或组件时，按范围查阅[设计说明](docs/DESIGN.md)。全局和各业务域沿用同一套组件与设计规则。按实际身份、阶段和入口验证操作后果、失败恢复、权限、触屏与键盘可达性，注明未测项。流程原型只用于核对业务步骤和异常分支。视觉验收使用正式组件实现的可操作页面，原型通过不代表界面获批。

## 7. 路由与入口

现行路径及页面对应关系以[路由定义](src/app/router.tsx)为准。

活动结束后，管理详情页置顶「活动收尾」五步卡片，与收尾页共用同一套引导。送审只在收尾主线办理。
日常入口为「报名与审核」「现场签到」「活动设置」。默认收起的「其他工具（非必填）」包含活动成果、时长更正、分类时长明细、访客与邀请和分配，按现有权限显示。分类时长明细只读。「非必填」是当前分组文案，不能用它判断活动成果是否必填。按本活动的成果要求和服务端许可核对，未配置、无需填报和要求填报分别处理。

## 8. 改动边界

- 业务页、接口封装、Mock handler、种子和测试按域组织。活动本身与场次、岗位、报名表、资格等结构策略仍分文件。
- 共享组件、路由、会话和依赖只在任务确有需要且授权涵盖时改动。Mock 默认按第 5 节隔离。只有维护者明确授权修改指定公共文件时，才可按批准范围例外处理，并验证受影响的业务域。涉及已有并行改动时与实际所有者协调，保留无关工作。
- 页面按实际流程处理加载、空、错误和成功四种状态。凭证和权限按本文件的 API 规则处理。不得将令牌、凭证码或密码写入日志、URL 或 `localStorage`。刷新令牌仅由 `src/auth/session.ts` 管理。

## 验证

Vitest 5.1.2 暂用默认进程池。单跑 `pnpm test tests/components/onsite-credential-feedback.test.tsx --pool=vmThreads` 可复现 `Vite module runner has been closed`，全量测试有时不报错。

用锁定依赖跑 `pnpm check`，与 [CI](.github/workflows/check.yml) 一致。按影响补功能、浏览器或视觉复验，注明环境。禁绕过提交钩子或 CI，失败须修复或如实报告。
