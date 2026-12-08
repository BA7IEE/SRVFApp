# SRVFApp · Agent 约定

SRVF 队员端 H5/PWA（React + Vite）。内置 Mock，可在运行时切换到真实后端 `srvf-nest-api`。
本文件是本仓库内所有 agent 与协作者的硬性约定：先读它，再读代码。

## 0. 上位规则（不可覆盖）

- `/Volumes/WorkSSD/AGENTS.md` 是存储安全底线：只在本仓库内工作；不在内置盘建替代项目；不把机器级缓存或配置放进项目；pnpm store 用 `/Volumes/WorkSSD/Development/Stores/pnpm`（`.npmrc` 已配）。
- 未经用户明确要求：不 `git init`、不 commit、不 push、不改 remote。
- README / AGENTS / 日志 / 种子数据里不写真实 token、密码、密钥、真实人员资料；演示数据一律虚构。
- 后端参考副本（**只读，禁止修改或运行**）：`/Volumes/WorkSSD/Development/Scratch/srvf-nest-api-reference-20261206/repo/`。该副本用于还原当时行为；现行接口须对照目标 API main 或指定验收提交，仓内生成契约用于校验调用签名。
- `src/api/generated/**` 由后端生成器产出（contractVersion 0.72.0），**请勿手改**。

## 1. 命令

```bash
pnpm dev          # 本地开发（默认 Mock）
pnpm dev:real     # 指向真实后端（.env.real）
pnpm typecheck    # tsc --noEmit
pnpm lint         # eslint
pnpm test         # vitest run
pnpm build        # tsc --noEmit && vite build
pnpm check        # 以上全部
pnpm format       # prettier --write
```

## 2. 真相来源（按优先级）

1. `src/api/generated/app/types.ts`、`auth/types.ts`：DTO 字段、请求体、查询参数。**字段真相在这里，不手抄、不凭记忆。**
2. `src/api/generated/app/client.ts`、`auth/client.ts`：方法名（`ControllerAction` 命名）与调用签名。
3. 与目标版本匹配的后端源码（使用历史副本前核对提交）：状态机、过滤/排序规则、错误码、幂等与校验顺序。入口：`repo/src/modules/**`，错误码在 `repo/src/common/exceptions/biz-code.constant.ts`。
4. `src/mock/types.ts` 是演示库的**内部记录**形状，不是 DTO；handler 负责投影成 DTO。

## 3. 分层与依赖方向

```
src/api        传输、设置、错误、QueryClient、生成客户端（不含业务）
src/auth       会话（zustand）：boot / login / refresh / logout
src/lib        纯函数与 hooks（format、labels、nullable、query、hooks、operation-key）
src/ui         设计系统（只增不改）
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
- 种子：每个域只写自己的 seed 文件、只写自己负责的集合；不要改 `seed/base.ts`。
- 共享文件（`types.ts`、`domain/*`）原则只读。确实需要新增字段时：重新读文件 → 只做**最小追加式 Edit** → 在最终汇报里说明；绝不整文件重写。

### 跨域契约

- `src/mock/domain/ledger.ts` 是「我的参与账本 + 时长证明」的唯一推导入口。结算入账、时长提交、更正提交后调用 `rebuildLedger(db)`；账本域只读 `db.ledger / db.timeProof`，并用 `inFlightTotals(db, memberId)`、`proofSetHash(db, memberId, from, to)`。**不要手写账本行。**
- 账本分录类型是后端四值闭集：`service_credit / contribution_credit / service_reversal / contribution_reversal`。
- `src/mock/domain/segments.ts` 的 `buildSegments(db, activityId, sessionId?)` 是服务时段的唯一推导；`domain/punch.ts` 的 `recordPunch` 是打卡事件的唯一写入入口；`domain/qualification.ts` 是资格与保险判定。
- `src/mock/domain/projection.ts` 是活动/报名 DTO 的投影函数；管理端需要新投影时写在 handler 所在域内，不要改它。

## 6. 设计规则（现场手册 / Field Instrument）

视觉方向的完整说明见 `docs/DESIGN.md`（若不存在，以本节为准）。页面结构范例：`src/features/home/HomePage.tsx`、`src/features/activities/ActivitiesPage.tsx`。

- **只用语义 token**：`bg-page bg-surface bg-surface-2 bg-surface-3 text-ink text-ink-2 text-ink-3 border-hairline border-hairline-strong text-brand bg-brand-tint text-navy bg-navy-tint text-ok bg-ok-tint text-warn bg-warn-tint text-info bg-info-tint text-danger bg-danger-tint`（都带 `-ink` 文字变体）。**不写裸 hex**（二维码白底除外），不引入新颜色，深色模式靠 token 自动切换。
- **一套中文系统无衬线走到底**，不换字体、不加装饰字体。大数字靠字重与比例；`.tabular` 只用在需要纵向对齐的数字列。
- **盾标蓝是唯一的行动色**（`#19478A`）：一屏只有一个主按钮（`variant="primary"`）；次要动作用 `secondary`；破坏性动作用 `danger` 并配 `ConfirmDialog`。队服红（`#C4001B`）只用于警示、紧急与「进行中」，不当行动色。
- **状态 = 形状 + 颜色 + 文字**：用 `<StatusBadge>` + `labelOf / toneOf`（`@/lib/labels`），绝不仅靠颜色。金色只用于身份/等级徽标。
- 发丝线描边、圆角用 token（`rounded-control / rounded-card / rounded-sheet`）；不用厚重阴影、不用装饰性渐变、不用 emoji 当图标（用 `lucide-react`，尺寸 16–20）。
- **一屏一个主角数字**（`<HeroFigure>`）；列表用 `List / ListRow`；键值用 `KeyValue`；指标用 `Stat / Meter`。
- 图表只用 `SegmentedBar / ColumnChart`（`@/ui/Data`）：分类色用 `--series-1/2/3/other`（志愿服务 / 培训 / 组织 / 其他），颜色跟着实体走；细柱、柱宽 ≤ 24px、数据端 4px 圆角、2px 间隙、发丝网格；有图例，悬停/聚焦有提示，并提供表格视图切换。
- 移动优先（360–430px）：触控目标 ≥ 44px；一级页底部有 60px 标签栏（`AppLayout` 已留出内边距）；二级页用 `TopBar`（带返回）。
- 动效克制：只在页面主体首次出现时用一次 `animate-rise`；不做逐卡片悬停动画；`prefers-reduced-motion` 已全局处理。
- 文案：平实中文、主动语态；按钮写清楚会发生什么（「提交报名」而不是「确定」），同一动作在流程里名称一致；空状态是行动邀请；错误说明下一步怎么做；不用感叹号、不道歉、不堆装饰性英文。
- 可访问性：输入有 `label`，图标按钮有 `aria-label`，能用 `button / a` 就不用 `div`。

## 7. 路由表（`src/app/router.tsx`，唯一处）

| 路径 | 页面文件 |
| --- | --- |
| `/` | `features/home/HomePage` |
| `/activities` | `features/activities/ActivitiesPage` |
| `/activities/:activityId` | `activities/ActivityDetailPage` |
| `/activities/:activityId/register` | `activities/RegisterPage` |
| `/activities/:activityId/scan` | `activities/ScanPunchPage` |
| `/my/activities` | `activities/MyActivitiesPage` |
| `/my/activities/:activityId/feedback` | `activities/FeedbackPage` |
| `/my/registrations` | `activities/MyRegistrationsPage` |
| `/my/registrations/:registrationId` | `activities/MyRegistrationDetailPage` |
| `/my/credential` | `activities/MemberCredentialPage` |
| `/ledger` | `features/ledger/LedgerPage` |
| `/ledger/proof` | `ledger/TimeProofPage` |
| `/my/certificates` | `ledger/CertificatesPage` |
| `/my/insurances` | `ledger/InsurancesPage` |
| `/notifications`、`/notifications/:notificationId` | `features/me/NotificationsPage`、`NotificationDetailPage` |
| `/contents`、`/contents/:contentId` | `me/ContentsPage`、`ContentDetailPage` |
| `/me`、`/me/profile`、`/me/account`、`/me/settings`、`/me/team-join` | `me/MePage`、`ProfilePage`、`AccountPage`、`SettingsPage`、`TeamJoinPage` |
| `/manage` | `features/manage/ManageHomePage` |
| `/manage/activities/new` | `manage/CreateActivityPage` |
| `/manage/activities/:activityId` | `manage/ManagedActivityPage` |
| `/manage/activities/:activityId/setup` | `manage/ActivitySetupPage` |
| `/manage/activities/:activityId/registrations` | `manage-people/ManagedRegistrationsPage` |
| `/manage/activities/:activityId/guests` | `manage-people/GuestsPage` |
| `/manage/activities/:activityId/allocation` | `manage-people/AllocationPage` |
| `/manage/activities/:activityId/onsite` | `manage-people/OnsitePage` |
| `/manage/activities/:activityId/settlement` | `features/settlement/SettlementPage` |
| `/manage/activities/:activityId/time-settlement` | `settlement/TimeSettlementPage` |
| `/manage/activities/:activityId/time-corrections` | `settlement/TimeCorrectionsPage` |
| `/manage/activities/:activityId/outcomes` | `features/outcomes/OutcomesPage` |
| `/manage/jobs`、`/manage/jobs/:jobId` | `outcomes/BatchJobsPage`、`BatchJobDetailPage` |
| `/login`、`/forgot-password`、`/auth/wecom/callback`、`/auth/bind` | `features/auth/*` |

管理活动详情页到各子页的入口文案固定为：活动设置 / 报名与审核 / 访客与邀请 / 分配 / 现场作业 / 活动结算 / 分类时长结算 / 时长更正 / 成果。

## 8. 文件归属

| 区域 | 页面 | Mock handler | Seed | 测试 |
| --- | --- | --- | --- | --- |
| A 队员端·活动 | `features/activities/**`（除下列基础文件） | `activities.ts` `registrations.ts` `punches.ts`（已实现，只补不改语义） | — | `tests/mock/activities*.test.ts` |
| B 队员端·账本与内容 | `features/ledger/**`、`features/me/Notifications*`、`Contents*` | `ledger.ts` `certificates.ts` `insurances.ts` `notifications.ts` `contents.ts` | `ledger.ts` | `tests/mock/ledger.test.ts` |
| C 队员端·我的与鉴权 | `features/me/{MePage,ProfilePage,AccountPage,SettingsPage,TeamJoinPage}`、`features/auth/{ResetPasswordPage,WecomCallbackPage,BindPage}` | `team-join.ts`；`me.ts` 只修 bug | `people.ts` | `tests/mock/me.test.ts` |
| D1 管理端·活动总览 | `features/manage/{ManageHomePage,CreateActivityPage,ManagedActivityPage}`、`features/manage/api.ts` | `managed.ts` | `managed.ts` | `tests/mock/managed.test.ts` |
| D2 管理端·活动设置 | `features/manage/ActivitySetupPage`、`features/manage/setup-api.ts` | `managed-setup.ts` | `managed-setup.ts` | `tests/mock/managed-setup.test.ts` |
| E1 管理端·人员与分配 | `features/manage-people/{ManagedRegistrationsPage,GuestsPage,AllocationPage}` | `managed-people.ts` | `managed-people.ts` | `tests/mock/managed-people.test.ts` |
| E2 管理端·现场作业 | `features/manage-people/OnsitePage` | `onsite.ts` | `onsite.ts` | `tests/mock/onsite.test.ts` |
| F 结算与时长 | `features/settlement/**` | `settlement.ts` `time-settlement.ts` `time-corrections.ts` | `settlement.ts` `time.ts` | `tests/mock/settlement.test.ts` |
| G 成果与批任务 | `features/outcomes/**` | `outcomes.ts` `batch-jobs.ts` | `outcomes.ts` `jobs.ts` | `tests/mock/outcomes.test.ts` |
| 基础（负责人） | `home`、`activities/{ActivitiesPage,api.ts 列表部分,components/ActivityCard}`、`app`、`ui`、`lib`、`auth`、`api`、`mock/{engine,kit,routes,types,domain}`、`seed/{index,base}.ts` | | | `tests/mock/engine.test.ts` |

D1 写「活动本身」（列表、创建、更新、删除、克隆、生命周期、封面与相册、责任关系、控制面、收尾工作台）；D2 写「结构与策略」（场次、岗位、报名表单、资格规则、时长/贡献策略选择、模板解析）。两者 handler 与 seed 分文件，互不改动对方文件。

## 9. 验证

```bash
pnpm exec tsc --noEmit 2>&1 | grep -E "src/(features|mock)/<你的路径>"   # 只修自己的报错
pnpm exec eslint <你的路径>
pnpm exec vitest run tests/mock/<你的测试>.test.ts
pnpm exec prettier --write <你的路径>
```

全项目 `tsc` 会看到其他 agent 正在写的文件的报错——那不是你的问题，不要去改别人的文件。功能 agent 不启动 dev server、不跑 `pnpm build`、不使用浏览器工具（浏览器实测与视觉验收由负责人统一做）。

## 10. 不要做的事

- 不改生成客户端；不改 `src/ui`（缺组件就在自己的 feature 目录里用同样的 token 写）；不改路由表（需要新路由就在最终汇报里提出）。
- 不引入新依赖（需要时提出，由负责人统一加）。
- 不为了「看起来完成」而留 TODO 占位页：每个页面都要能走通真实流程（加载 / 空 / 错 / 成功四态）。
- 不把 access token、refresh token、凭证码、密码写进日志、URL、localStorage（refresh token 的唯一存储由 `auth/session.ts` 管理）。
