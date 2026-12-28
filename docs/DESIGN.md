# 设计说明 · 现场手册 / Field Instrument

## 立场

队员在备勤点、集合点、车上打开这个应用：光线不定、可能戴着手套、单手操作、几十秒内要完成「我在哪、下一场是什么、现在能不能签到」。所以界面是一本现场手册加一台可靠的仪器：信息密度克制，层级靠对比而不是装饰，常规主操作使用统一的品牌色。

视觉上刻意避开三种常见套路：暖米色衬线 + 陶土色、纯黑底 + 单一荧光色、报纸式零圆角密集栏。这里的选择是：冷灰纸面、盾标蓝、队服红、细线、适度圆角。

## 颜色

只用语义 token，定义在 `src/styles/tokens.css`，通过 `data-theme` 切换深浅。页面常用 `bg-page bg-surface bg-surface-2 bg-surface-3 text-ink text-ink-2 text-ink-3 border-hairline border-hairline-strong text-brand bg-brand-tint text-navy bg-navy-tint text-ok bg-ok-tint text-warn bg-warn-tint text-info bg-info-tint text-danger bg-danger-tint`（都带 `-ink` 文字变体）。**不写裸 hex**（二维码白底除外），不引入新颜色。

| token | 浅色 | 深色 | 用途 |
| --- | --- | --- | --- |
| `--page` | `#f3f4f6` | `#0a111f` | 页面底 |
| `--surface` | `#ffffff` | `#111a2c` | 卡片、列表、弹层 |
| `--surface-2` / `--surface-3` | `#f7f8fa` / `#eef0f4` | `#16213a` / `#1c2945` | 次级面、占位 |
| `--ink` / `--ink-2` / `--ink-3` | `#0a1426` / `#5e6a80` / `#8a94a6` | `#e8edf5` / `#9aa7bd` / `#6c7a93` | 正文 / 次要 / 弱化 |
| `--hairline` / `--hairline-strong` | `#e3e7ed` / `#cfd5df` | `#22304a` / `#30405f` | 发丝线 |
| `--brand` 盾标蓝 | `#19478a` | `#3568b8` | 常规主按钮、选中状态与操作进度 |
| `--navy` 盾标蓝（文字角色） | `#19478a` | `#7aa5e6` | 链接、文字按钮、聚焦描边；与行动色同源，不另造第二种蓝 |
| `--gold` | `#c9a24a` | `#d9b45a` | 仅身份与等级徽标 |
| `--ok` / `--warn` / `--info` | `#2e8b57` / `#b26a00` / `#4f6279` | `#4cb37a` / `#e0a445` / `#93a3ba` | 状态（各带 `-tint` 底与 `-ink` 文字）；信息态用中性石板灰蓝，不与行动蓝混淆 |
| `--danger` 队服红 | `#c4001b` | `#ff6b7e` | 警示、紧急、「进行中」与破坏性操作 |

规则：

- 当前任务区最多突出一个主操作（`variant="primary"`）。现场签到突出本人的签到方式，收尾突出当前可办的一步，只读时可以没有主按钮。长表首尾可重复同一操作，范围、校验和结果一致。次要动作用描边按钮 `secondary`，破坏性动作用 `danger` 并配 `ConfirmDialog`。
- 队服红用于警示、紧急状态和破坏性操作。常规主操作用蓝色。
- 状态色只表示状态，不拿来当分类色。状态 = 形状 + 颜色 + 文字（用 `<StatusBadge>` + `labelOf / toneOf`，组件自带形状），不只靠颜色。
- 金色只用于身份 / 等级，不用于强调数据。
- 图表分类色固定：`--series-1` 志愿服务、`--series-2` 培训、`--series-3` 组织、`--series-other` 不计分 / 其他。颜色跟着实体走，不跟着排名走。

## 字体

一套中文系统无衬线走到底，不引入第二套字体：

```
-apple-system, BlinkMacSystemFont, 'PingFang SC', 'HarmonyOS Sans SC', 'MiSans', 'Noto Sans SC', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif
```

字号阶梯（15px 正文，12px 起步）：`text-xs` 12 · `text-sm` 13 · `text-base` 15 · `text-md` 16 · `text-lg` 18 · `text-xl` 22 · `text-2xl` 28 · `text-3xl` 36 · `text-hero` 52。

- 需要突出单个读数时，主角数字 ≥ 48px，同一套字体，靠字重（600）与比例建立层级；不用等宽或压缩体。
- `.tabular` 只用在需要纵向对齐的数字列（表格、明细记录），大数字用比例数字。
- 不用全大写标签、不用装饰性英文、不在一句话里只强调一个词。

## 布局

移动优先（360–430px），页面左右 16px。结构可参考[首页](../src/features/home/HomePage.tsx)和[活动列表](../src/features/activities/ActivitiesPage.tsx)。

```
┌ TopBar  ← 标题                  动作 ┐   二级页：带返回
│                                         │
│  HeroFigure  52px                       │   按需突出一个读数
│  标签 · 副标题                           │
│                                         │
│  Stat     Stat     Stat                 │   次级指标
│                                         │
├ Section 标题                    全部 → ┤
│  ListRow                                │   列表：发丝线分隔，不卡片套卡片
│  ListRow                                │
│                                         │
└ TabBar（首页 / 活动 / 时长 / 管理 / 我的） ┘   一级页：60px + 安全区
```

- 分组用 `Section`（标题 + 右侧动作）；列表用 `List / ListRow`；键值用 `KeyValue`。
- 少量选择或简短查看用底部抽屉 `Sheet`，短改动可原地完成。创建、多步填写、连续逐人核对用独立页面，保留场次、筛选和返回位置。返回先退出顶层，有未保存输入时提示确认放弃。破坏性操作用 `ConfirmDialog`，说明对象和后果，允许取消。
- 触控目标至少 44 × 44 CSS 像素，勾选可连同标签计算。查看和勾选分开，整行可点时只通向一处。一级页底部的 60px 标签栏由 `AppLayout` 留出内边距，二级页用带返回的 `TopBar`。
- 发丝线描边、圆角用 token（`rounded-control / rounded-card / rounded-sheet`）。不用厚重阴影或装饰性渐变。图标用 `lucide-react`，尺寸 16–20，避免用 emoji 当图标。
- 总览以一个读数为主时用 `<HeroFigure>`。核对名单时并列已选、筛选隐藏和待处理人数，时长核对分开实际与认定，写入回执分开成功、失败和结果未知。未认定或读不到的数据不写成零。多项指标用 `Stat / Meter`，表单无需凑大数字。

## 按任务核对

从真实入口走一遍主要流程，用模拟数据验收。保留现有主题和组件，按当下任务安排信息与操作。不要移植演示页的布局、样式、样例名单或模拟回执。

- 从邀请进入，登录后回到原活动并重新核权。无权时说明去向，不展示受限内容。发起、负责和考勤协办分开判断，不能从入口推导权限。
- 新建时分别说明发布审核、报名审核、资格和场次名额。提交前说明报名后会直接录取、进入候补，还是等待审核。结果取决于剩余名额时说明可能变化，以实际回执为准。既有活动按原规则解释。
- 按钮文案对应下一步操作。需要选岗位或补信息时写明步骤，直接提交时说清后果。筛选若需确认才生效，取消时保留原条件。
- 现场说清场次、地点和谁扫谁。代签先查已签状态，再核对姓名、编号、时间和后果。到场与离开分开核实，截止时间不充当到离证据。草稿不计出勤。
- 批量登记时统一值只补空白，保留个人修改。预览不写入，确认前可移除。筛选隐藏行也要校验，错误定位到人和字段并保留输入。重要错误持续显示。防止重复提交，部分失败只续办明确未写入项，结果未知先查原操作。
- 认定时按正式规则校验输入、失焦和送审，错误项不混入有效合计，列出错误数并能回到首个错误。锁定、更正和两审沿用现有权限、依据与留痕要求。送审、审核和入账分别看回执。
- 活动明确要求填报成果时，确认正式成果前填齐必填统计项目，每个已填项目都附本活动证据。明确无需填报时不催填，未配置时提示有权人员核对设置。查看、编辑、更正和确认各查许可，不从工具分组推导送审条件。

## 组件（`src/ui`）

| 组件 | 用途 |
| --- | --- |
| `Button` `ButtonLink` `IconButton` | 行动；`primary / secondary / ghost / danger / dark` |
| `Card` `CardHeader` `Section` | 容器与分组 |
| `StatusBadge` `Tag` `Chip` `Dot` | 状态、标签、筛选 |
| `Segmented` `Tabs` | 视图切换 |
| `Sheet` `Modal` `ConfirmDialog` | 弹层 |
| `Field` `Input` `Textarea` `Select` `Checkbox` `Radio` `Switch` `FilePicker` | 表单 |
| `List` `ListRow` | 列表行 |
| `TopBar` `PageHeader` `TabBar` | 导航 |
| `HeroFigure` `Stat` `KeyValue` `Meter` `SegmentedBar` `ColumnChart` | 数据展示 |
| `EmptyState` `ErrorState` `PageState` `Skeleton` `SkeletonList` `Spinner` `LoadMore` | 状态 |
| `Avatar` `QrCode` `QrScanner` `toast` | 身份、二维码、提示 |

## 图表

图表是「读数」，不是装饰：

- 先选形式：单值用主角数字或 `Stat`。构成和时间序列只用 `@/ui/Data` 的 `SegmentedBar / ColumnChart`，不画双轴图。
- 细而高的柱，柱宽 ≤ 24px，数据端 4px 圆角、基线端平直；分段之间留 2px 表面色间隙。
- 网格与轴用发丝线、实线、退到背景里；文字用文字 token，不用系列色。
- 提供图例、悬停与聚焦提示和表格视图切换。
- 强调形式：突出的一列用系列色，其余用灰。

## 动效

只在页面主体首次出现时用一次 `animate-rise`（约 200ms）。不做逐卡片悬停动画、不做装饰性循环动画。`prefers-reduced-motion` 下全部关闭（全局 CSS 处理）。

## 文案

- 平实中文、主动语态。按钮写清楚会发生什么：「提交报名」而不是「确定」；同一动作在流程里名称一致。
- 空状态是行动邀请（「还没有报名，去看看可报名的活动」），错误说明下一步怎么做。
- 不用感叹号，不道歉，不堆砌术语或装饰性英文；后端返回的中文 message 直接展示。

## 深色模式

跟随系统 / 浅色 / 深色三选一（`srvf.theme`）。首屏前由 `index.html` 内联脚本落定主题，避免白屏闪烁。深色不是自动反色：表面、线条、系列色都有各自选定的色阶，并针对深色表面重新校验过对比度与色觉区分度。

## 可访问性

- 输入有 `label`，图标按钮有 `aria-label`；能用 `button / a` 就不用 `div`。
- 键盘焦点可见（全局 `:focus-visible`）。桌面对照表按阅读顺序走 Tab，支持回车逐行录入时，出错留在原格，改对再到同列下一人。用实际按键核对焦点与结果。短屏、大字检查最后一行、关闭按钮和报错不被遮挡。
- 状态与分类还应配文字或图形说明。
