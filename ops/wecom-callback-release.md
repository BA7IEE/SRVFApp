# H5 根入口、企微回调与程序回退

适用于队员端独立域名。以下是交付模板和隔离验收要求。生产操作需要另行授权。保留 Hash 路由、登录、会话、绑定和扫码验证规则。短信、微信、企微服务及 E4 的配置都不随入口改变。

## 管理后台企微登录

后台用独立的 `client=srvf-admin` 标记。仅 `https://app.srvf.team/auth/wecom/callback` 会把这一类请求转到固定的 `https://admin.srvf.team/`。一次性 code 和 state 只放在片段中，后台在路由初始化前清理并调用同源登录接口。重复、错误、取消和无效地址不得交付有效凭据。原 `client=srvf-app` 以及缺省入口的登录、绑定、考勤返回规则不变。

网关保留免访问日志、不缓存和不发送来源的回调保护。先发布兼容 API 与回调桥，再启用后台入口。回退时先撤回新后台界面，保留兼容桥消化已发起的登录。用新旧队员端和后台分别验证成功、取消、重复返回以及存储不可用，禁止在证据中收录完整回调地址。

## 制品

使用已核准的干净提交、锁文件、Node 22 和 pnpm 10.14.0。先运行 `pnpm check`，再构建正式候选，通用检查会重建 `dist`。构建系统提供既有地图浏览器配置 `VITE_AMAP_WEB_KEY`，如已配置公开微信订阅模板 `VITE_WECHAT_SUBSCRIBE_TEMPLATES` 则原样传入，未配置时保持为空。不要写入仓库、命令历史或回执。服务端凭据不能进入 Vite。

```sh
pnpm build:root
python3 -B ops/test-root-release.py
python3 -B ops/test-wecom-callback-gateway.py
```

脚本锁定 `VITE_APP_BASE=/`、`VITE_HASH_ROUTER=true`、`VITE_DATA_SOURCE=real`、`VITE_SESSION_MODE=h5`、空的 `VITE_API_BASE_URL` 和 `VITE_AMAP_SERVICE_HOST=/_AMapService`。检查入口脚本、图标、地图代理和预缓存，禁止源码映射、私有凭据、后台或归档文件进入手机端目录。

用 Python 3.10+ 和本机 Nginx 执行隔离检查。下面的 Bash 示例只操作离线制品。先把 `dist` 和已封存的旧包、历史资源、原桥与配置按示例放入专用暂存区，逐一对照原发布清单的可信摘要。历史目录只含旧目录下仍要保留的 `assets/` 散列文件，排除已由旧包提供的文件。`STAGE` 使用新目录，`controls` 和清单由首次封存生成。

```bash
: "${STAGE:?需要独立的本地暂存区}"
common=(--root "$STAGE/app-root" --old "$STAGE/h5/srvfapp"
  --history "$STAGE/previous/h5/srvfapp"
  --old-bridge "$STAGE/original/wecom-callback.html"
  --old-callback-config "$STAGE/original/wecom-callback.nginx.conf"
  --controls "$STAGE/controls" --manifest "$STAGE/compatibility.json"
  --origin https://app.srvf.team)
python3 -B ops/root_release.py "${common[@]}"
```

记录输出的 SHA-256，连同 Git 提交、文件树、构建输入版本、静态包和配套包摘要一起独立封存。禁止从待核目录重算基准来放行。清单覆盖旧包、根包、历史散列、原配置和两套入口。回退桥及缺桥提示由同一模板生成，直接返回旧目录，避免根 SW 仍在线时拦截回跳。原发布桥和配置仅供比对，不能把含原始参数的旧兜底规则重新装回去。

## 网关接线

公网层保持现有域名、验证文件、证书和受校验的内部代理链路。检查静态站点和回调均能到达内层，移除拦截根入口的旧 302。外层不改写相对 Location，不缓存跳转或动态请求。回调两层都停用访问日志和携参错误日志，不在监控中采集完整 URL、片段、来源头或请求体。

内层只调整手机端 server。在同一配置锁下替换原静态规则，合入 `h5-static.nginx.conf`、一种入口和对应的回调片段，保留现有 MIME 类型、响应安全头及 HTTPS 保护。检查 `add_header` 继承，避免丢失现有安全头或重复 Cache-Control。不得叠加重名的 location。保留 `/api/`、`/_AMapService/`、验证文件、证书挑战与其他精确保留路径，地图上游继续剥离 Cookie、Authorization 和 Referer。后台和独立 API 站点保持隔离。

| 容器内只读挂载 | 内容 |
| --- | --- |
| `/srv/app-root` | 独立新版 H5 根包，不能指向共享父目录 |
| `/srv/h5/srvfapp` | 现役旧包，保留原 SW、脚本和资源 |
| `/srv/previous/h5/srvfapp` | 按清单保留的更早散列资产，只在旧 assets 未命中时读取 |
| `/srv/app-ops` | 已封存的 controls，不作为站点根目录 |
| `/www/sites/app.srvf.team/index/srvfapp-wecom-bridge.html` | 当前模式的独立回调桥，只允许内部读取 |

| 选项 | 根路径模式 root | 程序回退 rollback |
| --- | --- | --- |
| 入口 | `root-entry.nginx.conf` | `rollback-entry.nginx.conf` |
| 回调 | `wecom-callback.nginx.conf` 和 `wecom-callback.html` | `rollback-wecom-callback.nginx.conf` 和 `rollback-wecom-callback.html` |
| API 的 `ATTENDANCE_QR_LANDING_URL` | `https://app.srvf.team/#/attendance/scan` | `https://app.srvf.team/h5/srvfapp/#/attendance/scan` |
| 活跃 SW | `/sw.js` | `/h5/srvfapp/sw.js` |
| 由 `retire-scope.js` 应答 | `/h5/srvfapp/sw.js` | `/sw.js` |

**发布校验和自启校验使用相同的受保护输入。** 更新既有启动清单的只读挂载、入口预期、落地地址与制品摘要。每次从实际生效的启动参数取得方向、扫码地址和挂载文件，使用独立保存的清单摘要。预检可指向即将装入的配置文件，自启时必须核对实际被 include 的公共静态规则、入口和回调配置及实际桥页，不能仅传模板目录里的副本。

```bash
python3 -B ops/root_release.py "${common[@]}" \
  --mode "$MODE" --sha256 "$SEALED_SHA256" --landing "$ATTENDANCE_QR_LANDING_URL" \
  --active-static "$STATIC_INCLUDE" --active-gateway "$ENTRY_INCLUDE" --active-callback "$CALLBACK_INCLUDE" \
  --active-bridge "$BRIDGE_FILE"
```

此脚本只核对文件和传入参数。SW 校验针对锁定版本的 Workbox 输出格式，升级依赖时需重新验证生成规则。另须检查挂载确实只读、实际 include 关系、双层 `nginx -t`、运行版本和逐层 HTTP 响应。任一失败均停止切换。现有生产启动器、宿主机路径、代理、证书和配置锁不会由脚本自动修改。

## 切换与回退顺序

1. 确认发布范围、数据库兼容性、服务状态和备份恢复结果。停发新码，确认无有效在途码、扫码写入或未完成授权。保留旧制品和待回退的新版资产。现有窗口的维护和停写要求继续适用。
2. 在入口尚未开放时，核准同一方向的 API 程序和扫码落地地址，再装入匹配的 H5、桥、退役脚本和网关配置，更新自启校验。入口与后端地址不可分批对外开放。签名、时限、域名和场次校验不变。
3. 按下表内验再开放。发现白屏、资产缺失、回调泄露、误签或持续不可用时，先隔离流量、停止发码和排空，复核新增数据能否由旧程序处理。恢复原 API 及落地地址，选择 rollback 入口与配套桥，恢复旧 SW、旧清单和启动校验，保留根路径资源，重新内验。保留现库和新增数据。
4. 两个版本的页面可能暂时共存。旧页或新页若仍按另一地址重建请求，API 会拒绝。先保存表单，待联网完成更新后关闭重开，再扫当前场次的新码。不能重放未确认的写入或放宽后端校验。确认无旧版客户端依赖后再另行评估资源清理。

## 必测行为

| 项目 | 核对内容 |
| --- | --- |
| 入口和深链 | 根模式 GET `/` 直接 200。旧目录有无尾斜杠、旧 index.html 和 Workbox 兼容的 index 别名用同源相对 302，保留浏览器 Hash 业务片段，丢弃多余查询。回退反向跳转。两种模式 `/`、`/h5/srvfapp/` 的 HEAD 都应直接验证实际入口，缺包应报 503。登录、刷新、退出和再次登录应回到正确页面 |
| 缓存 | 新清单 start_url 与 scope 为 `/`，id 沿用旧安装身份。入口、跳转、SW、清单和 Workbox 不存储。散列 JS/CSS 可长期缓存。新旧页懒加载、历史文件按清单逐个核对。缺失脚本返回 404，不能返回首页。根 SW 离线导航仅限入口，不能覆盖旧路径、回调、接口、地图和验证文件 |
| 存量用户 | 首次可能仍由旧 SW 服务。验证旧安装入口、更新后直接打开根域名、断网重开和恢复联网、多标签页未提交表单、回退后根页面继续加载资源。不得强刷、清站点缓存或注销无关 SW |
| 扫码 | 原始、一次和二次编码分隔符，新旧链接及相册识别，未登录后返回，场次、签到及签退。无效、过期、重复、错场和混用不得多记。只允许同源限定路径转换，签名片段原样交给 API |
| 企微 | 固定同源 `/auth/wecom/callback`。有客户端标记仅转交单个合法形状的 code 和 state，缺标记须匹配原页签意图。应用与 API 继续核验身份和状态。验证跨版本授权、本人绑定、取消、错配、无上下文、存储不可用、缺桥、后退和重进。桥页 no-store、no-referrer，日志及历史不保留回调票据。若历史不可写，桥页先以无参地址替换当前页。持续禁用 History API 时只显示静态重试提示，不自动重放授权 |
| 后续集成 | 组合版本重新构建、核约、核对数据库迁移和回退兼容性，重新演练。另行验证 iOS、Android 真机、桌面安装、微信聊天记录与扫一扫、企微实际授权、摄像头及定位。隔离验收使用合成数据和模拟服务，不发真实消息 |
