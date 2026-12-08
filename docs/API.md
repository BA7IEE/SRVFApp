# API 层说明

场次考勤从[场次扫码页](../src/features/activities/ScanPunchPage.tsx)或[直接扫码入口](../src/features/activities/DirectScanPage.tsx)进入。本人资料和能力由[会话模块](../src/auth/session.ts)读取，现场管理权限由服务端按活动和场次判定。企微回跳与绑定分支见[回调页面](../src/features/auth/WecomCallbackPage.tsx)。

前端只通过生成客户端调用后端，不自己拼 `fetch`。数据源（Mock / 真实）在传输层按设置切换，业务代码无感知。

## 组成

| 文件 | 职责 |
| --- | --- |
| `src/api/generated/{app,auth}/{client,types}.ts` | 后端生成器产出的调用签名与 DTO（contractVersion 0.72.0）。**请勿手改。** |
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

- 会话状态在 `src/auth/session`（zustand）：`booting / anonymous / authenticated`，以及 `me`、`capabilities`。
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

## 端点清单

下表由 `src/api/generated` 生成（方法名即 `api.app.<方法名>` / `api.auth.<方法名>`）。`${…}` 是路径参数。

### App（`/api/app/v1`）

| 方法名 | HTTP | 路径 | 说明 |
| --- | --- | --- | --- |
| `AppActivitiesControllerListDirectory` | GET | `/api/app/v1/activities` |  |
| `AppActivitiesControllerListAvailable` | GET | `/api/app/v1/activities/available` |  |
| `AppActivitiesControllerListPositions` | GET | `/api/app/v1/activities/{activityId}/positions` |  |
| `AppRegistrationUploadSessionsControllerCreate` | POST | `/api/app/v1/activities/{activityId}/registration-upload-sessions` |  |
| `AppRegistrationUploadSessionsControllerUpload` | POST | `/api/app/v1/activities/{activityId}/registration-upload-sessions/{sessionId}/files` |  |
| `AppActivityRegistrationsControllerSubmit` | POST | `/api/app/v1/activities/{activityId}/registrations` |  |
| `AppActivityPunchesControllerState` | GET | `/api/app/v1/activities/{activityId}/sessions/{sessionId}/my-punch-state` |  |
| `AppActivityPunchesControllerCheckIn` | POST | `/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-in` |  |
| `AppActivityPunchesControllerCheckOut` | POST | `/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-out` |  |
| `AppActivitiesControllerFindOne` | GET | `/api/app/v1/activities/{id}` |  |
| `AppActivitiesControllerRegistrationInsurance` | GET | `/api/app/v1/activities/{id}/registration-insurance` |  |
| `ContentAppControllerList` | GET | `/api/app/v1/contents` |  |
| `ContentAppControllerDetail` | GET | `/api/app/v1/contents/{id}` |  |
| `AppMeControllerGetMe` | GET | `/api/app/v1/me` |  |
| `AppMeControllerGetMeAccount` | GET | `/api/app/v1/me/account` |  |
| `AppMeControllerGetMyAvatar` | GET | `/api/app/v1/me/avatar` |  |
| `AppMeControllerUploadMyAvatar` | POST | `/api/app/v1/me/avatar` |  |
| `AppMeControllerClearMyAvatar` | DELETE | `/api/app/v1/me/avatar` |  |
| `AppMeControllerGetMeCapabilities` | GET | `/api/app/v1/me/capabilities` |  |
| `AppMeInsurancesControllerList` | GET | `/api/app/v1/me/insurances` |  |
| `AppMeInsurancesControllerCreate` | POST | `/api/app/v1/me/insurances` |  |
| `AppMeInsurancesControllerUpdate` | PATCH | `/api/app/v1/me/insurances/{id}` |  |
| `AppMeInsurancesControllerSoftDelete` | DELETE | `/api/app/v1/me/insurances/{id}` |  |
| `AppMeControllerChangeMyPassword` | PUT | `/api/app/v1/me/password` |  |
| `AppMeControllerBindMyPhone` | PUT | `/api/app/v1/me/phone` |  |
| `AppMeControllerSendMyPhoneCode` | POST | `/api/app/v1/me/phone/send-code` |  |
| `AppMeControllerGetMyProfile` | GET | `/api/app/v1/me/profile` |  |
| `AppMeControllerUpdateMyProfile` | PATCH | `/api/app/v1/me/profile` |  |
| `TeamJoinApplicationsAppControllerSubmit` | POST | `/api/app/v1/me/team-join/applications` |  |
| `TeamJoinApplicationsAppControllerCurrent` | GET | `/api/app/v1/me/team-join/applications/current` |  |
| `TeamJoinApplicationsAppControllerUpdateTargets` | PATCH | `/api/app/v1/me/team-join/applications/{id}/targets` |  |
| `AppMeControllerGetMyWechat` | GET | `/api/app/v1/me/wechat` |  |
| `AppMeControllerBindMyWechat` | PUT | `/api/app/v1/me/wechat` |  |
| `AppMeControllerGetMyWecom` | GET | `/api/app/v1/me/wecom` |  |
| `AppMeControllerBindMyWecom` | PUT | `/api/app/v1/me/wecom` |  |
| `AppMyRegistrationsControllerListMyActivities` | GET | `/api/app/v1/my/activities` |  |
| `AppActivityFeedbacksControllerGetMine` | GET | `/api/app/v1/my/activities/{activityId}/feedback` |  |
| `AppActivityFeedbacksControllerUpsertMine` | PUT | `/api/app/v1/my/activities/{activityId}/feedback` |  |
| `AppMyActivityBatchJobsControllerList` | GET | `/api/app/v1/my/activity-batch-jobs` |  |
| `AppMyActivityBatchJobsControllerDetail` | GET | `/api/app/v1/my/activity-batch-jobs/{jobId}` |  |
| `AppMyActivityBatchJobsControllerCancel` | POST | `/api/app/v1/my/activity-batch-jobs/{jobId}/cancel` |  |
| `AppMyActivityBatchJobsControllerListItems` | GET | `/api/app/v1/my/activity-batch-jobs/{jobId}/items` |  |
| `AppMyActivityBatchJobsControllerRetryFailed` | POST | `/api/app/v1/my/activity-batch-jobs/{jobId}/retry-failed` |  |
| `AppMyActivityInvitationsControllerAccept` | POST | `/api/app/v1/my/activity-invitations/{invitationId}/accept` |  |
| `AppMyActivityInvitationsControllerDecline` | POST | `/api/app/v1/my/activity-invitations/{invitationId}/decline` |  |
| `AppMyAttendanceMemberCredentialControllerRender` | POST | `/api/app/v1/my/attendance-member-credential/render` |  |
| `AppMyCertificatesControllerListMyCertificates` | GET | `/api/app/v1/my/certificates` |  |
| `AppManagedActivitiesControllerList` | GET | `/api/app/v1/my/managed-activities` |  |
| `AppManagedActivitiesControllerCreate` | POST | `/api/app/v1/my/managed-activities` |  |
| `AppManagedActivityContributionPolicySelectionControllerOptions` | GET | `/api/app/v1/my/managed-activities/contribution-policy-options` |  |
| `AppManagedActivityControlPlaneControllerStatus` | GET | `/api/app/v1/my/managed-activities/control-plane/status` |  |
| `AppManagedActivityCreationControllerEmergency` | POST | `/api/app/v1/my/managed-activities/emergency` |  |
| `AppManagedActivityCreationControllerQuick` | POST | `/api/app/v1/my/managed-activities/from-template` |  |
| `AppManagedActivityMetricsControllerMetricSetOptions` | GET | `/api/app/v1/my/managed-activities/metric-set-options` |  |
| `AppManagedActivitiesControllerOrganizationOptions` | GET | `/api/app/v1/my/managed-activities/organization-options` |  |
| `AppManagedActivitiesControllerQueryOutcomeReports` | POST | `/api/app/v1/my/managed-activities/outcome-reports/query` |  |
| `AppManagedActivityCreationControllerProfessional` | POST | `/api/app/v1/my/managed-activities/professional` |  |
| `AppManagedActivityMetricsControllerTemplateVersionOptions` | GET | `/api/app/v1/my/managed-activities/template-version-options` |  |
| `AppManagedActivityTimePolicySelectionControllerOptions` | GET | `/api/app/v1/my/managed-activities/time-policy-options` |  |
| `AppManagedActivitiesControllerDetail` | GET | `/api/app/v1/my/managed-activities/{activityId}` |  |
| `AppManagedActivitiesControllerUpdate` | PATCH | `/api/app/v1/my/managed-activities/{activityId}` |  |
| `AppManagedActivitiesControllerSoftDelete` | DELETE | `/api/app/v1/my/managed-activities/{activityId}` |  |
| `AppManagedActivityAllocationBatchesControllerPrepare` | POST | `/api/app/v1/my/managed-activities/{activityId}/allocation-batches` |  |
| `AppManagedActivityAllocationBatchesControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}` |  |
| `AppManagedActivityAllocationBatchesControllerCommit` | POST | `/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/commit` |  |
| `AppManagedActivityAllocationBatchesControllerVoid` | POST | `/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/void` |  |
| `AppManagedActivitiesControllerArchive` | POST | `/api/app/v1/my/managed-activities/{activityId}/archive` |  |
| `AppManagedActivitiesControllerCancel` | POST | `/api/app/v1/my/managed-activities/{activityId}/cancel` |  |
| `AppManagedActivitiesControllerCreateChangeReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/change-reviews` |  |
| `AppManagedActivityAttendancesControllerListCheckIns` | GET | `/api/app/v1/my/managed-activities/{activityId}/check-ins` |  |
| `AppManagedActivitiesControllerClone` | POST | `/api/app/v1/my/managed-activities/{activityId}/clone` |  |
| `AppManagedActivityResponsibilitiesControllerCollaboratorOptions` | GET | `/api/app/v1/my/managed-activities/{activityId}/collaborator-options` |  |
| `AppManagedActivityResponsibilitiesControllerAddCollaborator` | POST | `/api/app/v1/my/managed-activities/{activityId}/collaborators` |  |
| `AppManagedActivityResponsibilitiesControllerEndCollaborator` | DELETE | `/api/app/v1/my/managed-activities/{activityId}/collaborators/{assignmentId}` |  |
| `AppManagedActivityContributionPolicySelectionControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/contribution-policy-selection` |  |
| `AppManagedActivityContributionPolicySelectionControllerPatch` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/contribution-policy-selection` |  |
| `AppManagedActivitiesControllerSetCover` | PUT | `/api/app/v1/my/managed-activities/{activityId}/cover` |  |
| `AppManagedActivitiesControllerDirectPublish` | POST | `/api/app/v1/my/managed-activities/{activityId}/direct-publish` |  |
| `AppManagedActivitiesControllerGetEndingWorkbench` | GET | `/api/app/v1/my/managed-activities/{activityId}/ending-workbench` |  |
| `AppManagedActivitiesControllerEvidenceSeal` | POST | `/api/app/v1/my/managed-activities/{activityId}/evidence-seals` |  |
| `AppManagedActivitiesControllerSetGallery` | PUT | `/api/app/v1/my/managed-activities/{activityId}/gallery` |  |
| `AppManagedActivityGuestsControllerListInvitations` | GET | `/api/app/v1/my/managed-activities/{activityId}/invitations` |  |
| `AppManagedActivityGuestsControllerCreateInvitation` | POST | `/api/app/v1/my/managed-activities/{activityId}/invitations` |  |
| `AppManagedActivityGuestsControllerRevokeInvitation` | POST | `/api/app/v1/my/managed-activities/{activityId}/invitations/{invitationId}/revoke` |  |
| `AppManagedActivityMetricCandidatesControllerCalculate` | POST | `/api/app/v1/my/managed-activities/{activityId}/metric-candidates` |  |
| `AppManagedActivityMetricCandidatesControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/metric-candidates/{candidateId}` |  |
| `AppManagedActivityMetricsControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/metric-selection` |  |
| `AppManagedActivityMetricsControllerSelect` | PUT | `/api/app/v1/my/managed-activities/{activityId}/metric-selection` |  |
| `AppManagedActivityOnsiteParticipationsControllerCreate` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite-participations` |  |
| `AppManagedActivityOnsiteOperationsControllerGetBulkPunchJob` | GET | `/api/app/v1/my/managed-activities/{activityId}/onsite/bulk-punch-jobs/{jobId}` |  |
| `AppManagedActivityOnsiteOperationsControllerGetImportPreview` | GET | `/api/app/v1/my/managed-activities/{activityId}/onsite/import-previews/{previewId}` |  |
| `AppManagedActivityOnsiteOperationsControllerExecuteImportPreview` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/import-previews/{previewId}/execute` |  |
| `AppManagedActivityOnsiteOperationsControllerRevokeOfflinePackage` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/revoke` |  |
| `AppManagedActivityOnsiteOperationsControllerUploadOfflineEvent` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/upload` |  |
| `AppManagedActivityOnsiteOperationsControllerListOfflineReviewItems` | GET | `/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items` |  |
| `AppManagedActivityOnsiteOperationsControllerApproveOfflineReviewItem` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items/{reviewItemId}/approve` |  |
| `AppManagedActivityOnsiteOperationsControllerRejectOfflineReviewItem` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items/{reviewItemId}/reject` |  |
| `AppManagedActivityOnsitePunchesControllerReplaceEvent` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/punch-events/{eventId}/replace` |  |
| `AppManagedActivityOnsitePunchesControllerVoidEvent` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/punch-events/{eventId}/void` |  |
| `AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/bulk-punch-jobs` |  |
| `AppManagedActivityOnsitePunchesControllerEarlyClose` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/early-departure-close` |  |
| `AppManagedActivityOnsiteOperationsControllerCreateImportPreview` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/import-previews` |  |
| `AppManagedActivityOnsiteOperationsControllerIssueOfflinePackage` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/offline-packages` |  |
| `AppManagedActivityOnsiteOperationsControllerProxyPunch` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/proxy-punch` |  |
| `AppManagedActivityOnsiteOperationsControllerStaffScan` | POST | `/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/staff-scan` |  |
| `AppManagedActivityOutcomeFinalizationsControllerConfirm` | POST | `/api/app/v1/my/managed-activities/{activityId}/outcome-confirmations` |  |
| `AppManagedActivityOutcomeFinalizationsControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/outcome-confirmed` |  |
| `AppManagedActivityOutcomeFinalizationsControllerPrepare` | POST | `/api/app/v1/my/managed-activities/{activityId}/outcome-corrections` |  |
| `AppManagedActivityOutcomeFinalizationsControllerCancel` | POST | `/api/app/v1/my/managed-activities/{activityId}/outcome-corrections/{outcomeRevisionId}/cancel` |  |
| `AppManagedActivitiesControllerGetOutcomeReport` | GET | `/api/app/v1/my/managed-activities/{activityId}/outcome-report` |  |
| `AppManagedActivityOutcomesControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/outcomes` |  |
| `AppManagedActivityOutcomesControllerRecord` | POST | `/api/app/v1/my/managed-activities/{activityId}/outcomes` |  |
| `AppManagedActivityOutcomesControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/outcomes/{outcomeRevisionId}` |  |
| `AppManagedActivityPositionsControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/positions` |  |
| `AppManagedActivityPositionsControllerCreate` | POST | `/api/app/v1/my/managed-activities/{activityId}/positions` |  |
| `AppManagedActivityPositionsControllerUpdate` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/positions/{activityPositionId}` |  |
| `AppManagedActivityPositionsControllerSoftDelete` | DELETE | `/api/app/v1/my/managed-activities/{activityId}/positions/{activityPositionId}` |  |
| `AppManagedActivitiesControllerCreatePublishReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/publish-reviews` |  |
| `AppManagedActivityAttendanceQrControllerRender` | POST | `/api/app/v1/my/managed-activities/{activityId}/qr-credentials/{credentialId}/render` |  |
| `AppManagedActivityAttendanceQrControllerRevoke` | POST | `/api/app/v1/my/managed-activities/{activityId}/qr-credentials/{credentialId}/revoke` |  |
| `AppManagedActivitiesControllerGetQualificationRules` | GET | `/api/app/v1/my/managed-activities/{activityId}/qualification-rules` |  |
| `AppManagedActivitiesControllerPutQualificationRules` | PUT | `/api/app/v1/my/managed-activities/{activityId}/qualification-rules` |  |
| `AppManagedActivitiesControllerGetRegistrationForm` | GET | `/api/app/v1/my/managed-activities/{activityId}/registration-form` |  |
| `AppManagedActivitiesControllerPutRegistrationForm` | PUT | `/api/app/v1/my/managed-activities/{activityId}/registration-form` |  |
| `AppManagedActivityRegistrationsControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/registrations` |  |
| `AppManagedActivityRegistrationsControllerBulkApprove` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/registrations/bulk-approve` |  |
| `AppManagedActivityRegistrationsControllerBulkReject` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/registrations/bulk-reject` |  |
| `AppManagedActivityRegistrationsControllerApprove` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/approve` |  |
| `AppManagedActivityRegistrationsControllerCancel` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/cancel` |  |
| `AppManagedActivityRegistrationsControllerReject` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/reject` |  |
| `AppManagedActivityRegistrationsControllerReopen` | POST | `/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/reopen` |  |
| `AppManagedActivityResponsibilitiesControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/responsibilities` |  |
| `AppManagedActivitiesControllerWithdrawReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/reviews/withdraw` |  |
| `AppManagedActivitiesControllerListSessions` | GET | `/api/app/v1/my/managed-activities/{activityId}/sessions` |  |
| `AppManagedActivitiesControllerCreateSession` | POST | `/api/app/v1/my/managed-activities/{activityId}/sessions` |  |
| `AppManagedActivitiesControllerUpdateSession` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}` |  |
| `AppManagedActivitiesControllerDeleteSession` | DELETE | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}` |  |
| `AppManagedActivitiesControllerListSessionPositions` | GET | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions` |  |
| `AppManagedActivitiesControllerCreateSessionPosition` | POST | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions` |  |
| `AppManagedActivitiesControllerUpdateSessionPosition` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions/{positionId}` |  |
| `AppManagedActivitiesControllerDeleteSessionPosition` | DELETE | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions/{positionId}` |  |
| `AppManagedActivityAttendanceQrControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/qr-credentials` |  |
| `AppManagedActivityAttendanceQrControllerIssue` | POST | `/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/qr-credentials/{action}/issue` |  |
| `AppManagedActivitiesControllerSettlementWorkbench` | GET | `/api/app/v1/my/managed-activities/{activityId}/settlement` |  |
| `AppManagedActivitiesControllerCloseSettlement` | POST | `/api/app/v1/my/managed-activities/{activityId}/settlement/close` |  |
| `AppManagedActivitiesControllerGenerateSettlement` | POST | `/api/app/v1/my/managed-activities/{activityId}/settlement/generate` |  |
| `AppManagedActivitiesControllerSettlementItems` | GET | `/api/app/v1/my/managed-activities/{activityId}/settlement/items` |  |
| `AppManagedActivitiesControllerUpdateSettlementDraftItem` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/settlement/items/{identityId}` |  |
| `AppManagedActivitiesControllerSubmitSettlement` | POST | `/api/app/v1/my/managed-activities/{activityId}/settlement/submit` |  |
| `AppManagedActivitiesControllerSettlementVersionDetail` | GET | `/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}` |  |
| `AppManagedActivitiesControllerResubmitSettlement` | POST | `/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}/resubmit` |  |
| `AppManagedActivitiesControllerSubmitChangeReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/submit-change-review` |  |
| `AppManagedActivitiesControllerSubmitPublishReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/submit-publish-review` |  |
| `AppManagedActivitiesControllerTemplateResolution` | GET | `/api/app/v1/my/managed-activities/{activityId}/template-resolution` |  |
| `AppManagedActivitiesControllerTerminate` | POST | `/api/app/v1/my/managed-activities/{activityId}/terminate` |  |
| `AppManagedActivityTimeCorrectionControllerList` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-corrections` |  |
| `AppManagedActivityTimeCorrectionControllerSubmit` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections` |  |
| `AppManagedActivityTimeCorrectionControllerDetail` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}` |  |
| `AppManagedActivityTimeCorrectionControllerCommit` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit` |  |
| `AppManagedActivityTimeCorrectionJobsControllerEnqueue` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs` |  |
| `AppManagedActivityTimeCorrectionJobsControllerDetail` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs/{jobId}` |  |
| `AppManagedActivityTimeCorrectionJobsControllerRetry` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs/{jobId}/retry` |  |
| `AppManagedActivityTimeCorrectionControllerPrepare` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/prepare` |  |
| `AppManagedActivityTimeCorrectionControllerResubmit` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/resubmit` |  |
| `AppManagedActivityTimeCorrectionControllerReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/review` |  |
| `AppManagedActivityTimePolicySelectionControllerGet` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-policy-selection` |  |
| `AppManagedActivityTimePolicySelectionControllerPatch` | PATCH | `/api/app/v1/my/managed-activities/{activityId}/time-policy-selection` |  |
| `AppManagedActivityTimeSettlementControllerWorkbench` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement` |  |
| `AppManagedActivityTimeSettlementControllerAllocate` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/allocations` |  |
| `AppManagedActivityTimeSettlementControllerAllocation` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/allocations/{allocationRevisionId}` |  |
| `AppManagedActivityTimeSettlementControllerPrepare` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/prepare` |  |
| `AppManagedActivityTimeSettlementControllerBuckets` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/buckets` |  |
| `AppManagedActivityTimeSettlementControllerLedger` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/ledger` |  |
| `AppManagedActivityTimeSettlementControllerShadow` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/shadow` |  |
| `AppManagedActivityTimeSettlementControllerBucketSources` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/sources` |  |
| `AppManagedActivityTimeSettlementControllerSources` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/sources` |  |
| `AppManagedActivityTimeSettlementControllerSubmit` | POST | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/submit` |  |
| `AppManagedActivityTimeSettlementControllerCorrectionLedger` | GET | `/api/app/v1/my/managed-activities/{activityId}/time-settlement/versions/{settlementVersionId}/correction-ledger` |  |
| `AppManagedActivityResponsibilitiesControllerTransferInitiator` | POST | `/api/app/v1/my/managed-activities/{activityId}/transfer-initiator` |  |
| `AppManagedActivityResponsibilitiesControllerTransferOwner` | POST | `/api/app/v1/my/managed-activities/{activityId}/transfer-owner` |  |
| `AppManagedActivitiesControllerUnarchive` | POST | `/api/app/v1/my/managed-activities/{activityId}/unarchive` |  |
| `AppManagedActivityGuestsControllerListVisitors` | GET | `/api/app/v1/my/managed-activities/{activityId}/visitors` |  |
| `AppManagedActivityGuestsControllerCreateVisitor` | POST | `/api/app/v1/my/managed-activities/{activityId}/visitors` |  |
| `AppManagedActivitiesControllerWithdrawPublishReview` | POST | `/api/app/v1/my/managed-activities/{activityId}/withdraw-publish-review` |  |
| `AppMyParticipationLedgerControllerList` | GET | `/api/app/v1/my/participation-ledger` |  |
| `AppMyParticipationSummaryControllerParticipationSummary` | GET | `/api/app/v1/my/participation-summary` |  |
| `AppMyParticipationLedgerControllerProof` | GET | `/api/app/v1/my/participation-time-proof` |  |
| `AppMyRegistrationsControllerListMy` | GET | `/api/app/v1/my/registrations` |  |
| `AppMyRegistrationsControllerCreateMy` | POST | `/api/app/v1/my/registrations` |  |
| `AppMyRegistrationsControllerFindMy` | GET | `/api/app/v1/my/registrations/{id}` |  |
| `AppMyRegistrationsControllerCancelMy` | PATCH | `/api/app/v1/my/registrations/{id}/cancel` |  |
| `NotificationAppControllerList` | GET | `/api/app/v1/notifications` |  |
| `NotificationAppControllerAckSubscriptions` | POST | `/api/app/v1/notifications/subscriptions/ack` |  |
| `NotificationAppControllerSubscriptionStatus` | GET | `/api/app/v1/notifications/subscriptions/status` |  |
| `NotificationAppControllerUnreadCount` | GET | `/api/app/v1/notifications/unread-count` |  |
| `NotificationAppControllerDetail` | GET | `/api/app/v1/notifications/{id}` |  |
| `NotificationAppControllerMarkRead` | POST | `/api/app/v1/notifications/{id}/read` |  |

### Auth（`/api/auth/v1`）

| 方法名 | HTTP | 路径 | 说明 |
| --- | --- | --- | --- |
| `DelegatedTokenControllerIssue` | POST | `/api/auth/v1/delegated-token` |  |
| `AuthControllerLoginH5` | POST | `/api/auth/v1/h5/login` |  |
| `AuthControllerLoginH5ByWecom` | POST | `/api/auth/v1/h5/login-wecom` |  |
| `AuthControllerLogoutH5` | POST | `/api/auth/v1/h5/logout` |  |
| `AuthControllerRefreshH5` | POST | `/api/auth/v1/h5/refresh` |  |
| `AuthControllerLogin` | POST | `/api/auth/v1/login` |  |
| `AuthControllerLoginBySms` | POST | `/api/auth/v1/login-sms` |  |
| `AuthControllerSendLoginSmsCode` | POST | `/api/auth/v1/login-sms/send-code` |  |
| `AuthControllerLoginByWechat` | POST | `/api/auth/v1/login-wechat` |  |
| `AuthControllerLoginByWecom` | POST | `/api/auth/v1/login-wecom` |  |
| `AuthControllerAuthorizeWecomLogin` | POST | `/api/auth/v1/login-wecom/authorize` |  |
| `AuthControllerLogout` | POST | `/api/auth/v1/logout` |  |
| `AuthControllerLogoutAll` | POST | `/api/auth/v1/logout-all` |  |
| `AuthControllerResetPasswordBySms` | POST | `/api/auth/v1/password-reset` |  |
| `AuthControllerSendPasswordResetCode` | POST | `/api/auth/v1/password-reset/send-code` |  |
| `AuthControllerRefresh` | POST | `/api/auth/v1/refresh` |  |
| `ServiceTokenControllerIssue` | POST | `/api/auth/v1/service-token` |  |
| `AuthControllerStepUpWithPassword` | POST | `/api/auth/v1/step-up/password` |  |
| `AuthControllerStepUpWithSms` | POST | `/api/auth/v1/step-up/sms` |  |
| `AuthControllerSendStepUpSmsCode` | POST | `/api/auth/v1/step-up/sms/send-code` |  |
| `AuthControllerStepUpWithWechat` | POST | `/api/auth/v1/step-up/wechat` |  |
| `AuthControllerBindWechat` | POST | `/api/auth/v1/wechat-bind` |  |
| `AuthControllerSendWechatBindCode` | POST | `/api/auth/v1/wechat-bind/send-code` |  |
| `AuthControllerBindWecom` | POST | `/api/auth/v1/wecom-bind` |  |
| `AuthControllerAuthorizeWecomBindSelf` | POST | `/api/auth/v1/wecom-bind/authorize` |  |
| `AuthControllerSendWecomBindCode` | POST | `/api/auth/v1/wecom-bind/send-code` |  |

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

