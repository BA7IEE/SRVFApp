# Mock 说明

> 此页描述本地演示行为。真实模式的考勤、能力和企微会话见[接口说明](API.md)。

## 它是什么

一套跑在浏览器里的演示后端。同一份生成客户端调用进来，传输层按设置选择 `mockJson / mockForm / mockSvg`，引擎路由到 handler，handler 读写内存里的 `MockDb`，返回与真实后端相同的信封与错误。目标是：前端代码一行不改就能切到真实 API，所以 Mock 的语义（过滤、排序、状态机、错误码、校验顺序）尽量贴着后端源码实现，而不是随便返回假数据。

## 运行方式

- 持久化：localStorage `srvf.mock.db`。记录形状版本（`DB_VERSION`）变化或播种超过 12 小时，会自动重新播种，保证「进行中活动」「待办」始终新鲜。
- 延迟：设置里的「演示网络延迟」（默认 160ms）模拟网络；测试里用 `dispatch()`，同步、无延迟。
- 重置：设置页「重置演示数据」调用 `resetDb()`。
- 切换：传输层每次调用都读 `getSettings().source`，所以 Mock ↔ 真实可以即时切换（会重置会话）。

## 结构

```
src/mock
├── engine.ts      路由匹配（静态段优先 + 回溯）、持久化、错误归一化为 ApiError
├── kit.ts         RouteContext、route/rawRoute、fail.*、requireUser/requireMember、
│                  qStr/qNum/qList/pageOf/sortBy、find*、isManager/canManage*、
│                  hash/mockToken/decodeTokenPayload、withOperationKey、assertConfirmed
├── routes.ts      合并全部 handler 的路由表（不要在这里逐条写）
├── types.ts       演示库的内部记录形状（不是 DTO）
├── domain/        跨 handler 的推导：projection（活动与报名 DTO）、punch（打卡写入与地理校验）、
│                  segments（服务时段）、qualification（资格与保险）、ledger（账本与时长证明）
├── handlers/      每个域一个文件，导出 xRoutes / xRawRoutes
└── seed/          播种：base → managed → managed-setup → managed-people → onsite
                   → settlement → time → outcomes → people → jobs → ledger
```

## 约定

普通业务改动只调整所在域的 handler、种子和测试。handler 只导出路由数组，不依赖 API 运行时。`engine.ts`、`kit.ts`、`routes.ts`、`seed/index.ts` 和 `domain/projection.ts` 保持只读。管理端需要的新投影放在对应 handler 域。仅在维护者明确授权指定共享文件时做最小修改并回归受影响域，`types.ts` 与 `domain/*` 需要加字段时按需追加，禁止整文件重写。

- `route('GET', '/api/app/v1/...', (ctx) => data)`：模式写完整路径，`:name` 是路径参数；返回值就是信封里的 `data`；失败 `throw fail.xxx()`。
- raw 路由处理 multipart 与 SVG，返回 `{ data }` 或 `{ svg }`。
- 权限：队员端点 `requireMember(ctx)`；管理端点按 `isManager / canManageRegistrations / canManageAttendance` 判定，不满足 `fail.forbidden()`。
- 错误码与后端一致（`biz-code.constant.ts`），不自造。
- 写操作直接改 `ctx.db`，引擎在非 GET 之后持久化；ID 用 `ctx.id('prefix')`。
- 幂等命令用 `withOperationKey(ctx, scope, key, intent, run)`：同键同意图重放首次结果，同键异意图返回 21003。需要二次确认的命令用 `assertConfirmed(ctx.body)`。
- 投影与 generated DTO 对齐：必填字段不能是 `null`；可空标量用 `toNullable`。
- 每个域只写自己的 seed 文件、只写自己负责的集合。

## 跨域契约

队员看到的页面标题是「时长与贡献明细」，底部导航为「时长」，列表为「明细记录」。下文的「账本」指 Mock 内部的 `ledger` 数据模型。

- 正式时长以本人接口的有效认定为准。模拟账本不直接写分录，不能用基础小计代替更正后的时长。
- **账本与时长证明**（`domain/ledger.ts`）：账本不是独立的事实，而是由「已入账的结算版本」和「已提交的更正账本」推导。结算入账、时长提交、更正提交之后调用 `rebuildLedger(db)`；账本域只读 `db.ledger / db.timeProof`，并用 `inFlightTotals(db, memberId)`、`proofSetHash(db, memberId, from, to)`。分录类型是后端四值闭集：`service_credit / contribution_credit / service_reversal / contribution_reversal`。
- **打卡**（`domain/punch.ts`）：`recordPunch` 是打卡事件的唯一写入入口；`buildSegments`（`domain/segments.ts`）是服务时段的唯一推导。成员自助、工作人员扫码、代签、批量、离线上传都走它们。
- **资格与保险**（`domain/qualification.ts`）：报名校验与管理端审核共用。

## 演示数据

账号（口令统一 `demo-only`）：

| 账号 | 队员 | 等级 | 说明 |
| --- | --- | --- | --- |
| `chenlan` | 陈岚 | 5 级（正式） | 多个活动的负责人 / 发起人 |
| `linhai` | 林海 | 3 级（正式） | 协办 |
| `zhoumo` | 周沫 | 无（志愿者） | 非正式队员：可报名列表为空，只看得到受邀活动 |
| `admin` | 无 | — | 无队员身份：进不了队员端 |

活动（`seed/base.ts`）：`act-01` 梧桐山夜巡备勤（进行中）、`act-02` 深圳马拉松赛事保障、`act-03` 山地救援技术交流（邀请制）、`act-04` 城市搜救队季度训练（已结束，待考勤初审）、`act-05` 福田 u 站周末值守（已结束，待考勤终审）、`act-06` 梧桐山轮值 11 月（已关闭并入账）、`act-07` 12 月水域救援演练（草稿）、`act-08-uav` 无人机小组轮值（草稿，待发布审核）、`act-09` 对外急救培训（草稿）、`act-10` 台风天备勤（已取消）、`act-11` 赛事保障（提前结束 / 已终止）、`act-12` 旧草稿（已归档）、`act-13` 山地队体能训练、`act-14` 城市搜救队月度例会。日期都相对「今天」生成。

## 加一个接口

1. 在对应域的 handler 文件里加一条 `route(...)`；返回 DTO 形状的 `data`。
2. 需要演示数据就写进该域的 seed 文件（只写自己的集合）。
3. 错误码与校验顺序查后端源码。
4. 在 `tests/mock/<域>.test.ts` 里加用例：`beforeEach(resetDb)`，用 `dispatch({ method, path, body, query })` 调用。

## 测试

`tests/mock/*.test.ts`（Vitest + jsdom）。`tests/mock/engine.test.ts` 覆盖鉴权、活动可见性、报名校验链与打卡。
