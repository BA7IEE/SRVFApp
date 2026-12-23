# API 层说明

> [首发版本和验收范围](https://github.com/BA7IEE/srvf-nest-api/blob/srv1/stage1-local-validation/docs/stage1/PROGRESS.md)列出实际验证的客户端和 API。相机扫码、企业微信回跳和当前账号都应留在同一套环境。演示数据与原手测结果分别记录。

场次考勤从[场次扫码页](../src/features/activities/ScanPunchPage.tsx)或[直接扫码入口](../src/features/activities/DirectScanPage.tsx)进入。本人资料和能力由[会话模块](../src/auth/session.ts)读取，现场管理权限由服务端按活动和场次判定。企微回跳与绑定分支见[回调页面](../src/features/auth/WecomCallbackPage.tsx)。

前端只通过生成客户端调用后端，不自己拼 `fetch`。数据源（Mock / 真实）在传输层按设置切换，业务代码无感知。

## 组成

| 文件 | 职责 |
| --- | --- |
| `src/api/generated/{app,auth}/{client,types}.ts` | 后端生成器产出的调用签名与 DTO，版本与来源见[生成客户端说明](../src/api/generated/README.md)。 |
| `src/api/client.ts` | `api.app` / `api.auth` / `api.form` / `api.svg` 四个入口 |
| `src/api/transport.ts` | 真实 / Mock 传输、鉴权头、401 刷新重放、网络错误归一化 |
| `src/api/settings.ts` | 数据源、会话方式、API 根地址、演示延迟、主题（zustand persist：`srvf.settings`） |
| `src/api/errors.ts` | `ApiError`、`errorMessage`、`isResultUnknown` |
| `src/api/query.ts` | `QueryClient` 默认策略、跨 feature 查询键 `qk` |
| `src/api/auth-bridge.ts` | 传输层与会话层之间的桥：access token 只在内存 |

## 统一信封与错误

- 成功：`{ code: 0, message: 'ok', data }`。
- 业务失败：HTTP 4xx + `{ code, message }`（没有 `data`）。
- 两种失败在传输层都归一成 `ApiError`（`code / status / method / path / message`），UI 只处理这一种。

常用错误码（完整表在 `src/lib/labels.ts` 与后端 `biz-code.constant.ts`）：

| code | 含义 |
| --- | --- |
| 10004 / 10007 / 40100 | 账号或密码不正确 / 刷新凭证失效 / access 失效 |
| 30100 / 40300 | 无权限（RBAC）/ 无权限访问（队员端准入、角色不符；H5 会话端点另表示页面来源不被接受） |
| 40901 / 42900 | 数据被占用可重试 / 操作太频繁 |
| 20001 | 活动不存在 |
| 20120 / 20121 / 20123 / 20125 / 20126 | 不可报名：非公开 / 已取消 / 截止已过 / 已结束 / 未发布 |
| 21003 / 21030 / 21034 / 21035 / 21036 / 21038 / 21040 | operationKey 冲突 / 已有有效报名 / 性别不符 / 志愿无效 / 表单版本不符 / 旧入口不可用 / 资格不满足 |
| 22076 / 22084–22096 | 打卡：关联报名无效 / 签到码无效、已撤销、动作不符、版本不符、eventKey 冲突、凭证未生效或不在时间窗、定位必需、定位超范围、重复签到、无可签退、不足 30 分钟、提前离场需原因、事件已作废 |
| 26030 / 13001 | 保险不满足 / 上传会话无效 |

`ApiError.isRetryable` 只对网络失败、限流、5xx、40901 为真；写操作遇到网络失败时结果是未知的（`isResultUnknown`），界面应提示核对状态而不是自动重试。

## 鉴权与会话

- 会话状态在 `src/auth/session.ts`（zustand）：`booting / anonymous / authenticated`，以及 `me`、`capabilities`。
- access token 只在内存（`authBridge`）。token 模式下 refresh token 存在 localStorage `srvf.auth.token`；**access 与续登凭证不写 URL、不写日志**。
- 刷新是单飞的，并且跨标签页用 Web Lock（`srvf.auth`）互斥；标签页之间用 BroadcastChannel 同步登录 / 登出。
- 传输层只在 `401 + code 40100` 时刷新一次并重放；登录、刷新、绑定、找回密码等端点的 401 不触发刷新。
- 切换数据源或会话方式会重置会话。
- 绑定接口（`wechat-bind` / `wecom-bind`）成功时返回的就是一次完整的 Token 登录（`LoginResponseDto`），前端用 `adoptSession` 接管并直接进入应用；企微登录遇到 `bindingRequired` 时，token 模式将票据带到绑定页；h5 模式提示先登录队员账号，再到「账号与安全」完成绑定。

两种会话方式：

| 方式 | 凭据 | 适用 |
| --- | --- | --- |
| `token`（显式配置） | `Authorization: Bearer`；企微授权、登录交换与本人绑定的指定请求允许同源 Cookie，具体路径见 [传输实现](../src/api/transport.ts) | 不依赖 Cookie 的 Bearer 流程可跨域（须满足 API 的 CORS 配置）；企微浏览器授权、登录交换和本人绑定链路仍要求页面与 API 同源 HTTPS |
| `h5` | 业务请求使用 Bearer；H5 会话接口允许同源 Cookie | 页面与 API 使用同源 HTTPS；续登凭证由 Cookie 承载，access token 保存在内存 |

## 调用约定

- 列表：`useInfiniteList(queryKey, fetchPage, enabled)` + `flattenPages`；`pageSize ≤ 200`。
- 写操作：`useAppMutation`（失败自动 toast）→ 成功后 `invalidateQueries`。
- 幂等：带 `operationKey` 的命令用 `useOperationKey()`——一次意图一个键，重试沿用同一键（服务端重放首次结果）；意图变了必须 `rotate()`，否则后端返回 21003。
- 可空标量：生成类型把部分 nullable 标量兜底成 `Record<string, unknown> | null`，运行时是 string / number / boolean。读用 `asText / asNumber / asBoolean / textOf`，写 Mock 用 `toNullable`。
- multipart：`api.form(path, formData)`。
- 受保护二维码：`api.svg(path)` 返回 SVG 文本，交给 `<QrCode svg>`；不解析、不持久化凭证码内容。
- 取消：`withSignal(signal, run)` 把 TanStack Query 的 `signal` 传给传输层。

## 端点入口

方法、路径和签名见 [App 生成客户端](../src/api/generated/app/client.ts) 和
[Auth 生成客户端](../src/api/generated/auth/client.ts)。调用时分别使用 `api.app` 和 `api.auth`。

## 已知契约缺口（需要后端补齐）

以下缺口来自对后端源码与生成契约的逐项核对。App 端已按现有契约实现到能做的边界，缺口处给出明确说明而不是猜测。

| 缺口 | 影响 | App 端的处理 |
| --- | --- | --- |
| 没有「活动附件」上传端点（报名附件有 `uploadSessionId`，活动附件没有） | 封面、相册只能展示与清空；成果确认要求每项指标附证据，首次确认与补证据无法从 App 完成 | 成果确认沿用已有成果版本里的证据附件；没有可用证据时禁用确认并说明原因 |
| 指标计算规则绑定 ID（`bindingIds`）未在 App 契约中暴露 | 无法从 App 发起系统指标候选计算 | 候选计算只在 Mock 里实现，App 端不提供入口 |
| 候选值 ID 未在 `AppActivityMetricCandidateValueDto` 中暴露 | 确认 / 更正的系统值需要 `sourceValueId`，App 端拿不到 | App 端只用人工取值；系统值留给管理端 |
| `AppActivityMetricSelectionResponseDto.metricSetPointer` 生成成非空类型，后端在未配置 / 无需填报时实际返回 `null` | 类型与运行时不一致 | 读取时按可空处理（`pointerOfSelection`） |
| 活动的「完结」是管理端动作，App 契约里没有 | 活动评价、成果确认都要求活动已完结或终止 | 界面在活动未完结时说明「完结后才能确认」 |
| 管理端报名详情不含表单答案、志愿、资格结果与来源 | 报名展开看不到这些内容 | 只展示契约里有的字段 |
| 没有分配批次列表；邀请与访客只给成员 ID，不给姓名 | 分配历史无法回看；人员显示为 ID | 人员显示回退为 ID |
| 没有草稿活动的发起人候选接口；`canDirectPublish` 恒为 false | 新建活动时不能选其他发起人；直接发布入口不会出现 | 按契约默认值处理 |
| `PageResultDto.items` 生成成 `unknown[][]` | 列表需要类型断言 | 各 feature 的 `api.ts` 里断言 |
