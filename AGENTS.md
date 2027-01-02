# SRVFApp 队员端

## 接手与验收

- 从使用者出发。说清谁、从哪里进入、做完看见什么、哪些事实不能变。沿用原任务和执行人。先查 `git status -sb`、`git worktree list` 与原任务结果。并行工作用独立工作树。有人在改同一页时先划分写入范围，合在一起再走一遍。
- 配对开发先看父目录 `AGENTS.md` 和 `_cross-repo/README.md` 中相关地图、交接和版本。独立检出从本仓[路由](src/app/router.tsx)、同域实现与测试开始。找不到配对版本就标明未核实，继续能独立完成的部分。历史检出只供追溯。
- 修错先复现，补能识别原错误的用例。确认预期有变化时保留原业务断言，补新行为及仍需兼容的旧状态。不能只改预期文字让测试通过。
- 页面改动先查[移动体验](docs/MOBILE_UX.md)和本仓同类页面，查[组件与验收](docs/DESIGN.md)。先复用 [src/ui](src/ui/index.ts) 和业务共用组件，运行移动体验页所列检查。说明当前任务和可见主操作，保留同角色同数据的窄屏对照。用正式组件从入口点到结果，按风险换身份、换场次、取消、重试、返回。核对写入次数和重新进入后的实际对象。模拟、真实接口、真机分开报告。原型只能验证流程。
- 交接给出可试入口、身份与数据来源、所测提交及未提交差异、检查结果和未验项。多仓保留配对版本，变更后复验受影响项。自测、独立复核、合入和上线分开说明。

## 本轮 FieldCraft 视觉移植授权

- 本任务以 PR #84 的 `49ec60a` 为唯一视觉来源，在最新 `main` 上逐段移植；严禁硬合旧分支。授权修改 `src/styles/tokens.css`、`src/styles/global.css`、`src/ui/*`、`src/app/AppLayout.tsx`，以及首页、活动列表、活动详情这三个核心样板和直接复用的展示组件。不得覆盖 `src/api/generated/`、`scripts/contract-digest/` 或新版业务保护逻辑。
- 补充授权仅限 `src/features/me/ProfilePage.tsx` 与 `src/features/me/AccountPage.tsx` 的移动交互容器：短设置用列表行进入底部抽屉，头像首行直接唤起系统选图，不再使用 PC 式虚线上传框。原接口、校验、上传与删除流程不变。
- 旧页可以按使用者的办事顺序重排信息、操作和反馈，也可把旧控件换成 `src/ui` 中更顺手的组件；业务入口、权限、状态、接口、操作键、写入次数与返回目标不能因此改变。先完成首页、活动列表、活动详情的样板截图并交协调者确认，再向其他页面扩展。
- 样板必须覆盖加载、空数据、错误重试、表单或筛选交互、详情返回定位、360px 窄屏及微信 iOS 安全区。交付说明写清旧页哪里绕、现在怎样改顺手。截图确认视觉，不代替功能测试、独立复核或真机验证。

## 分层快测梯子

- 文档跑 `git diff --check`，核对链接和实际命令。调试用 `pnpm test tests/regression/overlay-scroll.test.ts` 这样的单文件命令，按任务换测试。保留默认进程池。
- 提交前用锁定依赖跑 `pnpm check`，与 [CI](.github/workflows/check.yml) 相同。包含 `pnpm contract:check`、Lint、测试、类型检查和构建。测试中 React 报告的非法 HTML 嵌套会使该用例失败。不要屏蔽诊断。
- 跨仓在后端运行 `pnpm contract:report ../SRVFApp ../srvf-admin-web`。独立版通过仅覆盖该版。组合预览用实际参与的内容复核，记录来源和版本差异。禁止绕过钩子、检查和审批。

## 接口、会话和数据

- [启动与数据源](README.md)以 [package.json](package.json) 为准。`VITE_DATA_SOURCE=real` 构建锁定真实后端。真实环境与本地演示隔离。路由在 `src/app/router.tsx` 统一维护。feature 调用 app、ui、lib、auth、api，查询键按域管理。
- [生成客户端](src/api/generated/README.md)和[契约锁](scripts/contract-digest/lock.json)来自同版获准的后端产物。正式同步先合后端 main，再更新两端。禁止手改生成物或锁。新接口只能在明确标识的候选版验证。
- 字段和调用查 `src/api/generated/{app,auth}` 的 types、client。权限、状态、错误码与校验顺序核对同版后端源码。缺口交后端确认，禁止用演示记录代替契约。
- 按 [API 调用约定](docs/API.md)走 `api.app`、`api.auth`、`api.form`、`api.svg`。会话只走 `@/auth/session`，访问令牌只放内存，刷新令牌仅由会话模块管理。二维码交给 `QrCode` 渲染，不解析、存储或打印凭证。
- 写操作用 `useAppMutation`，成功刷新对应查询。`useOperationKey` 同意图重试沿用原键，意图改变才轮换。结果未知先查原记录，禁止自动补写。错误用 `errorMessage` 或业务映射，禁止直出原始错误。时间使用北京时间和 `@/lib/format`。
- 业务页、接口封装、测试按域组织。活动、场次、岗位、报名表和资格结构分文件。列表沿用 `useInfiniteList`、`flattenPages`，每页至多 200 条。可空标量按 `asText / asNumber / asBoolean / textOf` 读取。
- 改演示数据按 [Mock 规则](docs/MOCK.md)执行。共享组件、路由、会话、依赖和 Mock 公共文件仅在所需且明确授权的范围内改，回归其他入口。普通业务任务不得重写公共层。

## 已确认的边界

- 报名不设贡献分门槛。按活动和场次核对打卡事件、有效时段、服务端资格和许可。成果是否必填看本活动设置。结算送审只在收尾主线办理，收尾状态与入口保持一致。
- E4 保持关闭。演示一律用合成数据。不得记录真实资料、令牌、凭证码和密码。未单独获准不得实发、修改开关、操作生产库、合并、发版、部署或切流。
- 只在本仓授权范围工作，不在内置盘建替代项目。缓存和机器配置留在仓外，参考 [.npmrc.example](.npmrc.example)。未经用户明确要求，不初始化 Git、不提交、不推送、不改远端。不使用 `.cursorignore`。
