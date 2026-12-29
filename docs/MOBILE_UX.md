# 队员端移动体验 · 任务和页面

从[设计说明](DESIGN.md)查组件、字号、颜色和基础间距。本页给交互决策和验收样例。只看本次任务涉及的小节。数字是 SRVF 的界面约定或测试样例，外部系统只作参考。

## 开工时说清楚

用一句话写下身份、入口、对象、当前状态、预期下一步及结果。比如「正在值勤的负责人从管理列表找今天的活动，进第二场核对人员，切场不会带上上一场的勾选」。列出不能变化的业务事实，例如服务端许可、状态、通知对象、写入次数。只调整排版时沿用原来的流程和权限。对新页面先找同类实现，再决定要不要抽组件。

## 公共组件怎么选

同一交互优先从[公共组件出口](../src/ui/index.ts)复用，颜色、字号、间距按[语义变量](../src/styles/tokens.css)和[基础样式](../src/styles/global.css)。业务规则留在所属模块。复用已有交互时先看组件的默认值，再决定是否覆盖样式。同域多处共用的小组件先放在业务模块，跨域复用时一并核对其他使用场景。

| 要做的事 | 优先使用 | 接手时特别留意 |
| --- | --- | --- |
| 进入下一级、查看记录 | [List、ListRow](../src/ui/ListRow.tsx) 或普通链接 | 同行的勾选、编辑和跳转分开。小图标也留足触控范围 |
| 立即办理、提交或重试 | [Button、ButtonLink、IconButton](../src/ui/Button.tsx) | 默认按钮是主操作。次要动作明确选 secondary 或 ghost。block 控制宽度，lg 用于确需突出的动作。sm 和 md 都保留触控高度 |
| 页面层级、视图、条件 | [PageHeader、TopBar](../src/ui/Nav.tsx)、[Segmented、Tabs](../src/ui/Segmented.tsx)、[Chip](../src/ui/Badge.tsx) | 一级入口和二级返回分开。筛选保留当前值，返回恢复来源。短状态组优先让所有选项直接可达 |
| 输入、校验与选择 | [Field、Input、Select、Checkbox、Radio](../src/ui/Field.tsx) | 保留标签、必填和单位。失败保留输入。日期、时间、人数等须核对跨日、边界和空值 |
| 简短操作、确认后写入 | [Sheet、Modal、ConfirmDialog](../src/ui/Overlay.tsx) | 标明目标、作用范围与后果。取消不写入，等待中不重复提交，未知结果先核对 |
| 读状态、读结果 | [反馈组件](../src/ui/Feedback.tsx)、[状态徽标](../src/ui/Badge.tsx) | 区分未读完、无记录、无权和失败。用文字说明状态，重要失败和下一步保留在当前页 |

## 在新检出里验证

在队员端仓库根目录运行，普通检查不依赖 Orca、个人目录或聊天记录。

```sh
pnpm test tests/regression/mobile-ux.test.ts tests/components/mobile-controls.test.tsx
pnpm test tests/components/member-journey.test.tsx
pnpm check
```

[结构检查](../tests/regression/mobile-ux.test.ts)覆盖开发入口与示例链接、直接嵌套的点击控件、同组无条件并列的多个整行主按钮、空的图标名称。[公共组件测试](../tests/components/mobile-controls.test.tsx)核对默认按钮类型与宽度、等待防连点、行内操作、禁用项、分段选择和危险确认。检查随常规测试执行。动态插槽、业务权限、实际像素和界面主次仍要看渲染结果。尤其注意条件分支和加载状态。

交付前在 360 与 390 宽度用同一角色从入口点到结果，补看 360×640 深色大字。记录哪里能点、操作前后变化、返回与失败恢复。触及共享实现时提及受影响的其他业务入口。根据业务选择补测项，不为满足数字机械拆分页面。

## 常用决策

| 范围 | 默认做法 | 如何判断 |
| --- | --- | --- |
| 01 目标与身份 | 根据这次任务和当前身份安排顺序。先让人认出对象，再显示能做的事 | 让队员说出在办谁的事、下一步、点击后果。普通队员、负责人、协办看到各自可办内容 |
| 02 信息归属 | 一个目的有清晰归属。全局入口放一级导航，单个活动的操作随活动，改字段就近提供 | 从消息或分享直达后能识别对象，退出有去处。入口重复要有独立使用理由 |
| 03 布局与密度 | 阅读顺序为对象、判断信息、当前行动、补充详情。左右 16，组内用现有间距阶梯，优先拿掉空行、空卡和重复说明 | 在 360 宽看首个真实对象及下一步；首屏没有行动时说明原因。不可把关键资料折叠来凑首屏 |
| 04 中文与数字 | 正文 15、主要标题 16–18、次要文字 13。读数就近带单位，统计和按钮标题分工。重要姓名与活动名允许换行 | 测长队名、跨日时间、三位人数。未读取、未知、无权、零分别处理 |
| 05 颜色与状态 | 用既有语义色、状态文字和形状。红色分配给风险或破坏性操作。正文对比度以 4.5:1 为目标，大字和关键控件图形至少 3:1 | 浅色、深色、弱光下都能辨认选中、不可用、错误。小号灰字另测对比度 |
| 06 图标 | 沿用图标库。返回、搜索等熟悉动作可独立用图标，业务动作配中文；重复装饰对读屏隐藏 | 只有图标的按钮有可读名称。图标 16–20，触控热区单独校验 |
| 07 按钮 | 当前任务最多突出一个不同的主动作，允许零个。去下页用 ListRow / 链接；刷新、编辑用 ghost；同等选择用 secondary；危险动作隔开并确认 | 放大字体时文案仍完整，点击区至少 44×44 CSS px。block、lg 需能说明为什么占整行。sm 与 md 目前都保留触控高度 |
| 08 导航与筛选 | 标签切换同一对象下的视图；条件变化尽量原地更新。隐藏筛选显示当前值。返回恢复来源、条件和滚动位置 | 系统返回、页内返回与弹层关闭逐一验证。没有上游时用明确的业务返回目标 |
| 09 列表与卡片 | 卡片划分对象，列表组织同类记录，键值对列属性。统计与快捷入口共用一行时可换行。整行跳转与行内操作是并列触控区 | 不能嵌套可点击元素。勾选、展开、跳转分开。状态对应同一行的人，不按标签位置猜对象 |
| 10 表单与输入 | 标签常驻，提示词只补例子。必填、单位、精度、时间范围事前可见。原处解释错误并保留输入 | 校验后能定位首个错误，键盘弹起仍能滚到末项。离开有未保存输入的页面给出选择 |
| 11 弹层与确认 | 简短选项用 Sheet，长流程单独页面。必要确认写清对象、范围、差异、后果，按钮用具体动词 | 取消不写入。返回先关顶层，焦点回触发点。避免确认上再叠确认 |
| 12 反馈与恢复 | 读取有占位。写入期间阻止重复提交，成功后回到对象并展示实际结果。重要错误留在原处 | 断网、重试、结果未知分开测。结果未知先读回，不自动重复写入。批量按成功、失败、未知逐项呈现 |
| 13 状态覆盖 | 加载、没有记录、无匹配、无权、服务故障和成功分别表达。没权限时不推断可以做的动作 | 失败可重试；无匹配可清除筛选；过期请求不能覆盖新活动。角色切换不露出前一身份数据 |
| 14 动效与焦点 | 沿用轻量进入和状态切换。保持内容位置稳定，尊重减少动态效果设置 | 加载结束后当前操作不被挤走；键盘焦点可见，反馈可由读屏识别 |
| 15 文案 | 用队员熟悉的动宾短语。展示“编辑说明”“处理待审报名”，说明搜索范围。错误告诉用户可采取的下一步 | 读一遍能区分查看和写入、审批和发布、打卡和补录。界面不显示内部字段、调试码或虚假成功 |
| 16 设备适配 | 360 和 390 常规宽度，360×640 加 125% 字号与深色为样例。底栏、系统安全区、软键盘、长文案风险按需补测 | 最后一行、错误和提交动作可达。浏览器模拟无法验证 iOS 手势、企微键盘和定位授权，涉及项另做真机验证 |
| 17 救援现场 | 户外单手先识别活动、场次和对象。不同签到签退时段分开；完全相同可合写。提前结束时只依当前有效信息 | 换搜索词保留勾选和隐藏数，换场次清空旧选择。未签到不等于缺席。紧急、高风险操作避免与日常动作相邻 |
| 18 验收 | 同数据、同角色、同状态、同宽度留存改前改后。查看完整任务链，记录实际分支、页面变动和未验项 | 自动检查拦结构和行为问题，版面主次与易懂程度单独复核。组合版合在一起再跑一次 |

## 按页面复用

| 页面 | 可照着实现的结构 | 要保留的分支 |
| --- | --- | --- |
| [活动管理列表](../src/features/manage/ManageHomePage.tsx) | 标题与创建入口、搜索、[筛选](../src/features/manage/FilterBar.tsx)、记录。卡内有标题和阶段，时间、职责、场次服从阅读顺序，计数靠近任务 | 读取失败可恢复；没有资格不推断任务。今天进行中的现场任务按[当前职责](../src/features/manage/management-task.ts)排序 |
| [管理详情](../src/features/manage/ManagedActivityPage.tsx) | 概览只说一次时间与地点，首要任务用列表行。编辑说明放在资料旁，低频设置与变更可展开 | 草稿、进行中、结束、已归档分别看。候选发布方案另验，不能凭范例改变当前分支的送审判断 |
| [报名审核](../src/features/manage-people/ManagedRegistrationsPage.tsx) | 查找范围与筛选固定在同一区域。姓名对齐，行首勾选，行内查看，批量结果按对象显示 | 点开一人不影响选择；已取消和可选状态分开；数量异常或请求失败不能假装成功 |
| [现场签到](../src/features/manage-people/OnsitePage.tsx) | 当前场次、有效时段、定位要求、工作分区、名单。刷新弱化，主提交跟随选中范围 | 现场与[结束后核对](../src/features/manage-people/PostEndCheckout.tsx)分开。断网、换场次、提前结束与补录权限分别校验 |
| [账号与安全](../src/features/me/AccountPage.tsx) | 账号、状态和头像同组，上传与删除按需展开。登录方式和绑定状态排在账号资料前 | 更换手机号与管理员协助换号分开。真实网页和演示身份能力不同。未知状态不能显示成未绑定 |
| [收尾与核对](../src/features/settlement/SettlementPage.tsx) | 进度用短标签，说明保留完整阶段与下一步。长页滚动让出名单空间。[切换场次](../src/features/settlement/AttendancePreparation.tsx)后显示完整时间 | 同名场次保留时段以区分。送审版、核定值和入账结果明确区分，数值和单位相邻 |
| [时长与贡献分更正](../src/features/settlement/TimeCorrectionsPage.tsx) | 同级更正方式用列表。空的后台任务区收起，保留申请进度。结算短表单用[底部操作](../src/features/settlement/SettlementActions.tsx)，左取消右提交，间隔 12 | 未入账提示原因。明细未读全时保留操作语义并禁用，失败可重试。用 [101 人跨三页](../tests/regression/time-correction-pagination.test.ts) 核对首尾、重复与遗漏。取消不写入，提交中不能重复点击 |

## 队员操作与共用组件

| 入口 | 具体做法 | 回归场景 |
| --- | --- | --- |
| [首页](../src/features/home/HomePage.tsx) | 先列当前或下一场。时间地点使用[活动摘要](../src/features/activities/components/ActivityFacts.tsx)，常用入口放在一行，累计时长在后 | 没有活动、时间跨年、地点超长、活动进行中。扫码和查看详情不能互相触发 |
| [找活动](../src/features/activities/ActivitiesPage.tsx) | 一个搜索框只保留一个清除入口。显示当前筛选，空结果可清除。活动及报名记录共用[报名状态筛选](../src/features/activities/components/RegistrationStatusFilter.tsx)，六个状态含全部，用两行展示 | 360 宽、125% 字号下直接找到未通过和已取消。每项触控区至少 44 × 44 CSS 像素。详情返回保留可识别的状态 |
| [报名](../src/features/activities/RegisterPage.tsx) | 先说明哪场、何时、何地与截止时间。资格不足说明原因。提交时防连点，结果页保留明确状态。取消报名需确认 | 先返回找活动，检查关键词未丢失。再完成报名并选择保留，检查列表。新报名直达和未知来源要有安全的兜底路径 |
| [时长](../src/features/ledger/LedgerPage.tsx)与[我的](../src/features/me/MePage.tsx) | 姓名与队员编号可辨认，身份码可找到。认定、审核中及不同类别分开，分类中可能含不计入服务的时长 | 图表保留有效图例，表格可看零值。避免把所有分类直接相加当作认定服务时长 |

用[队员流程测试](../tests/components/member-journey.test.tsx)验证主流程。涉及负责人和协办时，另外检查同一入口对普通队员不显示，读取职责失败或切换活动时不沿用旧权限。

## 复核时怎么做

1. 取正式组件实现的页面，按上表选路径。让未参与实现的人在没听过解释的情况下完成一次，记录找错入口、误点、犹豫和结果是否能被确认。失败给出复现步骤和对应画面。
2. 组件与行为跑仓库检查。Mac 配对项目可使用父目录的 Orca 本机检查入口。独立检出不依赖本机外部脚本。没有相关自动场景时用等价实操，交付明确标出未覆盖的范围。
3. 代码合并前复核真实组合结果，尤其留意多出的整行操作、重复时间与地点、两个入口指向同一动作、滚动位置丢失。按首次复现的问题补一条能失败的测试。

## 设计依据

- [Apple 按钮](https://developer.apple.com/design/human-interface-guidelines/buttons)、[Material 3 按钮](https://m3.material.io/components/buttons/guidelines)、[WeUI 按钮](https://weui.io/#button_default)和 [SAP 动作归属](https://www.sap.com/design-system/fiori-design-web/v1-148/foundations/best-practices/global-patterns/action-placement)用于判断动作角色与放置位置。
- [Material 3 密度](https://m3.material.io/foundations/layout/grids-spacing/density)、[Fluent 布局](https://fluent2.microsoft.design/layout)、[华为设计原则](https://developer.huawei.com/consumer/cn/doc/design-guides/ux-guidelines-general-0000001760708152/)、[WeUI 列表](https://weui.io/#list)和 [SAP 列表到详情](https://www.sap.com/design-system/fiori-design-android/v26-1/layouts/list-detail/list-report-and-object-details)用于安排对象和信息层级。
- [Material 3 导航](https://m3.material.io/components/navigation-bar/guidelines)、[筛选](https://www.sap.com/design-system/fiori-design-ios/v26-4/patterns/sort-and-filter/filter-form)、[对话框](https://m3.material.io/components/dialogs/guidelines)、[移动表单](https://mobile.ant.design/zh/components/form/)和 [WAI 表单反馈](https://www.w3.org/WAI/tutorials/forms/notifications/)用于输入、返回和错误恢复。
- [WCAG 触控目标增强项](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)、[文字对比](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)、[控件对比](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)、[焦点可见](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)和 [Fluent 无障碍](https://fluent2.microsoft.design/accessibility)用于验收。44 CSS px 是项目触控约定，不等同于所有平台的统一门槛。
