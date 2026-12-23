import { bj } from '@/lib/format';
import { rebuildLedger } from '../domain/ledger';
import type { MockCertificate, MockContent, MockDb, MockInsurance, MockNotification } from '../types';

/**
 * 队员端「时长与贡献明细 / 证明 / 证书保险 / 通知内容」的演示数据：证书、自购保险、通知、内容。
 *
 * 账本分录与时长证明不手写：末尾调用 rebuildLedger(db)，由结算与时长域的数据推导。
 * 人员与活动来自 seed/base.ts，这里只引用他们的 id。
 */

/** 相对今天的北京日 YYYY-MM-DD。 */
const day = (offset: number) => bj().add(offset, 'day').format('YYYY-MM-DD');
/** 相对现在的 ISO 时间。 */
const ago = (hours: number) => bj().subtract(hours, 'hour').second(0).millisecond(0).toDate().toISOString();
/** 相对今天的北京日 UTC 午夜（后端 date-only 的归一形式）。 */
const dateOnly = (offset: number) => `${day(offset)}T00:00:00.000Z`;

/** 演示封面：内联 SVG，不依赖外部图片。 */
function cover(variant: 'ridge' | 'wave' | 'grid'): string {
  const shapes: Record<typeof variant, string> = {
    ridge:
      '<path d="M0 470 190 300 330 410 520 220 700 400 880 260 1200 480V630H0Z" fill="#c9d2dc"/><path d="M0 540 240 380 430 500 640 340 860 520 1200 390V630H0Z" fill="#aebbc9"/><path d="M0 600 300 500 560 590 820 480 1200 600V630H0Z" fill="#8fa0b3"/>',
    wave: '<path d="M0 360c160-60 320-60 480 0s320 60 480 0 160-30 240-20V630H0Z" fill="#c9d2dc"/><path d="M0 450c160-50 320-50 480 0s320 50 480 0 160-25 240-15V630H0Z" fill="#aebbc9"/><path d="M0 540c160-40 320-40 480 0s320 40 480 0 160-20 240-10V630H0Z" fill="#8fa0b3"/>',
    grid: '<path d="M0 0h1200v630H0Z" fill="#dfe5ec"/><path d="M0 210h1200M0 420h1200M300 0v630M600 0v630M900 0v630" stroke="#c9d2dc" stroke-width="2"/><rect x="300" y="210" width="300" height="210" fill="#aebbc9"/><rect x="900" y="420" width="300" height="210" fill="#8fa0b3"/><rect x="600" y="0" width="300" height="210" fill="#c9d2dc"/>',
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" preserveAspectRatio="xMidYMid slice"><rect width="1200" height="630" fill="#e9edf2"/>${shapes[variant]}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function certificate(
  input: Omit<MockCertificate, 'certLevelCode' | 'certNumber' | 'expiredAt' | 'verifyNote' | 'verifiedAt'> &
    Partial<
      Pick<MockCertificate, 'certLevelCode' | 'certNumber' | 'expiredAt' | 'verifyNote' | 'verifiedAt'>
    >,
): MockCertificate {
  return {
    certLevelCode: null,
    certNumber: null,
    expiredAt: null,
    verifyNote: null,
    verifiedAt: null,
    ...input,
  };
}

function insurance(
  input: Omit<MockInsurance, 'coverageStart' | 'reviewedAt' | 'deletedAt'> &
    Partial<Pick<MockInsurance, 'coverageStart' | 'reviewedAt'>>,
): MockInsurance {
  return { coverageStart: null, reviewedAt: null, deletedAt: null, ...input };
}

function notification(
  input: Omit<MockNotification, 'targetMemberId' | 'visibleOrganizationIds'> &
    Partial<Pick<MockNotification, 'targetMemberId' | 'visibleOrganizationIds'>>,
): MockNotification {
  return { targetMemberId: null, ...input };
}

function content(
  input: Omit<MockContent, 'summary' | 'coverImageUrl' | 'attachments'> &
    Partial<Pick<MockContent, 'summary' | 'coverImageUrl' | 'attachments'>>,
): MockContent {
  return { summary: null, coverImageUrl: null, attachments: [], ...input };
}

export function seedLedger(db: MockDb): void {
  // ───────── 证书 ─────────
  db.certificates.push(
    certificate({
      id: 'cert-01',
      memberId: 'm-01',
      standardId: 'std-first-aid',
      standardName: '救护员证',
      certCategoryCode: 'first_aid',
      issuingOrg: '深圳市红十字会',
      certNumber: 'SZ-FA-2023-0417',
      issuedAt: dateOnly(-900),
      expiredAt: dateOnly(210),
      certStatusCode: 'verified',
      isInternal: false,
      verifiedAt: ago(24 * 890),
      createdAt: ago(24 * 895),
    }),
    certificate({
      id: 'cert-02',
      memberId: 'm-01',
      standardId: 'std-bsafe',
      standardName: 'BSAFE 绳索救援技术',
      certCategoryCode: 'bsafe',
      issuingOrg: '深圳公益救援队',
      certNumber: 'BSAFE-2024-118',
      issuedAt: dateOnly(-540),
      expiredAt: dateOnly(18),
      certStatusCode: 'verified',
      isInternal: true,
      verifiedAt: ago(24 * 535),
      createdAt: ago(24 * 536),
    }),
    certificate({
      id: 'cert-03',
      memberId: 'm-01',
      standardId: 'std-outdoor',
      standardName: '户外指导员',
      certCategoryCode: 'outdoor',
      certLevelCode: '中级',
      issuingOrg: '中国登山协会',
      certNumber: 'CMA-OL-2021-0932',
      issuedAt: dateOnly(-1500),
      expiredAt: dateOnly(-40),
      certStatusCode: 'expired',
      isInternal: false,
      verifiedAt: ago(24 * 1490),
      createdAt: ago(24 * 1495),
    }),
    certificate({
      id: 'cert-04',
      memberId: 'm-01',
      standardId: 'std-comm',
      standardName: '无线电通信操作证',
      certCategoryCode: 'comm',
      issuingOrg: '深圳市无线电管理局',
      certNumber: 'RDO-2026-0071',
      issuedAt: dateOnly(-10),
      expiredAt: dateOnly(720),
      certStatusCode: 'pending',
      isInternal: false,
      createdAt: ago(24 * 9),
    }),
    certificate({
      id: 'cert-05',
      memberId: 'm-02',
      standardId: 'std-first-aid',
      standardName: '救护员证',
      certCategoryCode: 'first_aid',
      issuingOrg: '深圳市红十字会',
      certNumber: 'SZ-FA-2026-1183',
      issuedAt: dateOnly(-20),
      expiredAt: dateOnly(710),
      certStatusCode: 'pending',
      isInternal: false,
      createdAt: ago(24 * 19),
    }),
    certificate({
      id: 'cert-06',
      memberId: 'm-02',
      standardId: 'std-outdoor',
      standardName: '户外救援技术',
      certCategoryCode: 'outdoor',
      certLevelCode: '初级',
      issuingOrg: '深圳公益救援队',
      certNumber: 'SRVF-OL-2024-052',
      issuedAt: dateOnly(-500),
      expiredAt: dateOnly(45),
      certStatusCode: 'verified',
      isInternal: true,
      verifiedAt: ago(24 * 495),
      createdAt: ago(24 * 496),
    }),
    certificate({
      id: 'cert-07',
      memberId: 'm-03',
      standardId: 'std-first-aid',
      standardName: '救护员证',
      certCategoryCode: 'first_aid',
      issuingOrg: '深圳市红十字会',
      certNumber: 'SZ-FA-2026-0902',
      issuedAt: dateOnly(-60),
      expiredAt: dateOnly(670),
      certStatusCode: 'rejected',
      isInternal: false,
      verifyNote: '证书照片模糊，无法辨认编号，请重新提交',
      verifiedAt: ago(24 * 55),
      createdAt: ago(24 * 58),
    }),
    certificate({
      id: 'cert-08',
      memberId: 'm-03',
      standardId: 'std-first-aid-basic',
      standardName: '急救员培训结业证',
      certCategoryCode: 'first_aid',
      issuingOrg: '深圳公益救援队',
      certNumber: 'SRVF-FA-2026-301',
      issuedAt: dateOnly(-45),
      certStatusCode: 'pending',
      isInternal: true,
      createdAt: ago(24 * 44),
    }),
  );

  // ───────── 自购保险 ─────────
  // 与 domain/qualification.ts 的 hasValidInsurance 自洽：
  // 陈岚、林海有覆盖全年（覆盖所有要求保险的活动）的已审核保单；
  // 周沫只有待审核与已过期保单，等于没有有效保险。
  db.insurances.push(
    insurance({
      id: 'ins-01',
      memberId: 'm-01',
      insurerName: '中国人寿保险股份有限公司',
      policyNumber: 'CL-2026-0088123',
      coverageStart: day(-200),
      coverageEnd: day(300),
      createdAt: ago(24 * 201),
      reviewStatusCode: 'verified',
      version: 1,
      reviewedAt: ago(24 * 200),
    }),
    insurance({
      id: 'ins-02',
      memberId: 'm-02',
      insurerName: '中国平安财产保险股份有限公司',
      policyNumber: 'PA-2026-3310445',
      coverageStart: day(-363),
      coverageEnd: day(300),
      createdAt: ago(24 * 364),
      reviewStatusCode: 'verified',
      version: 1,
      reviewedAt: ago(24 * 363),
    }),
    insurance({
      id: 'ins-03',
      memberId: 'm-03',
      insurerName: '众安在线财产保险股份有限公司',
      policyNumber: 'ZA-2026-7721098',
      coverageStart: day(-3),
      coverageEnd: day(362),
      createdAt: ago(24 * 2),
      reviewStatusCode: 'pending',
      version: 0,
    }),
    insurance({
      id: 'ins-04',
      memberId: 'm-03',
      insurerName: '泰康在线财产保险股份有限公司',
      policyNumber: 'TK-2025-551902',
      coverageStart: day(-395),
      coverageEnd: day(-30),
      createdAt: ago(24 * 396),
      reviewStatusCode: 'verified',
      version: 1,
      reviewedAt: ago(24 * 395),
    }),
  );

  // ───────── 通知 ─────────
  db.notifications.push(
    notification({
      id: 'ntf-001',
      title: '台风黄色预警：全员保持备勤状态',
      body: '深圳市气象台发布台风黄色预警，预计未来 24 小时有大风与强降雨。\n\n各专业队负责人请确认队员联络畅通，装备清点完毕；接到集结指令后 30 分钟内到队部报到。\n\n备勤期间请勿前往山区、滩涂等危险区域。',
      notificationTypeCode: 'emergency',
      visibilityCode: 'member',
      pinned: true,
      publishedAt: ago(5),
      createdAt: ago(5),
    }),
    notification({
      id: 'ntf-002',
      title: '梧桐山夜巡备勤今晚集结签到',
      body: '今晚的夜巡备勤按计划进行，集结地点为梧桐山北门广场东侧旗杆下。\n\n请自备头灯、饮用水与保暖层，集合点提供装备检查。签到二维码将在现场展示。',
      notificationTypeCode: 'activity-reminder',
      visibilityCode: 'member',
      pinned: false,
      publishedAt: ago(9),
      createdAt: ago(9),
    }),
    notification({
      id: 'ntf-003',
      title: '赛事保障报名审核：4 份报名待处理',
      body: '2026 深圳马拉松赛事保障收到 4 份新报名，请在报名截止前完成审核。\n\n报名表含保险单照片，请在审核时核对保险是否覆盖活动当日。',
      notificationTypeCode: 'registration-result',
      visibilityCode: 'member',
      pinned: false,
      publishedAt: ago(20),
      createdAt: ago(20),
      targetMemberId: 'm-01',
    }),
    notification({
      id: 'ntf-004',
      title: '山地救援技术交流（邀请制）邀请待确认',
      body: '你收到一场邀请制活动的邀请：山地救援技术交流（邀请制）。\n\n邀请将在活动开始前失效，请在「我的报名」中接受或拒绝。',
      notificationTypeCode: 'activity-reminder',
      visibilityCode: 'member',
      pinned: false,
      publishedAt: ago(27),
      createdAt: ago(27),
      targetMemberId: 'm-02',
    }),
    notification({
      id: 'ntf-005',
      title: '保险已过期提醒',
      body: '你登记的自购保险（泰康在线财产保险股份有限公司，TK-2025-551902）已过期。\n\n需要参加要求保险的活动时，请在「我的保险」中补充新的保单；保单需经审核通过后才生效。',
      notificationTypeCode: 'expiry-reminder',
      visibilityCode: 'member',
      pinned: false,
      publishedAt: ago(30),
      createdAt: ago(30),
      targetMemberId: 'm-03',
    }),
    notification({
      id: 'ntf-006',
      title: '城市搜救队季度训练考勤结果已出',
      body: '城市搜救队季度训练的考勤结果已发布，可在「我的活动」中查看。\n\n如对结果有异议，请在活动详情页提交反馈。',
      notificationTypeCode: 'attendance-result',
      visibilityCode: 'formal_member',
      pinned: false,
      publishedAt: ago(46),
      createdAt: ago(46),
    }),
    notification({
      id: 'ntf-007',
      title: '12 月水域救援演练已发布',
      body: '12 月水域救援演练已发布报名，地点为大鹏湾训练水域。\n\n活动要求有效保险，报名前请先确认自己的保险覆盖活动日期。',
      notificationTypeCode: 'activity-published',
      visibilityCode: 'formal_member',
      pinned: false,
      publishedAt: ago(70),
      createdAt: ago(70),
    }),
    notification({
      id: 'ntf-008',
      title: '培训部：2027 年度训练计划征集',
      body: '培训部正在征集 2027 年度训练计划，请各专业队于本月底前提交科目建议与师资需求。',
      notificationTypeCode: 'general',
      visibilityCode: 'department',
      visibleOrganizationIds: ['org-training'],
      pinned: false,
      publishedAt: ago(96),
      createdAt: ago(96),
    }),
    notification({
      id: 'ntf-009',
      title: '2027 年新队员招募启动',
      body: '2027 年新队员招募已经开始，欢迎符合条件的志愿者报名。\n\n报名条件与流程见「内容」中的招募公告。',
      notificationTypeCode: 'recruitment',
      visibilityCode: 'member',
      pinned: false,
      publishedAt: ago(120),
      createdAt: ago(120),
    }),
    notification({
      id: 'ntf-010',
      title: '管理层通知：年度预算评审安排',
      body: '年度预算评审将于下周三下午在队部二楼会议室进行，请各队负责人准备年度经费使用情况说明。',
      notificationTypeCode: 'general',
      visibilityCode: 'management',
      pinned: false,
      publishedAt: ago(140),
      createdAt: ago(140),
    }),
  );
  db.notificationReads['u-01'] = ['ntf-002', 'ntf-007', 'ntf-009'];
  db.notificationReads['u-02'] = ['ntf-006', 'ntf-009'];
  db.notificationReads['u-03'] = ['ntf-009'];

  // ───────── 内容 ─────────
  db.contents.push(
    content({
      id: 'cnt-001',
      title: '2026 年度志愿服务时长公示',
      summary: '2026 年度志愿服务时长统计结果公示，公示期 7 天。',
      body: '现将 2026 年度队员志愿服务时长统计结果予以公示，公示期为 7 天。\n\n年度志愿服务时长按已入账的账本分录汇总，分类时长以「志愿服务」类别为准。培训、组织与不计分类别单独列出，不计入服务时长。\n\n公示期间如有异议，请向所属专业队负责人提出，并附活动名称与日期。逾期未提出的，视为无异议。',
      contentTypeCode: 'publicity',
      visibilityCode: 'public',
      tags: ['公示', '年度', '时长'],
      coverImageUrl: cover('ridge'),
      pinned: true,
      viewCount: 412,
      publishedAt: ago(48),
      createdAt: ago(48),
    }),
    content({
      id: 'cnt-002',
      title: '11 月份志愿服务时长公示',
      summary: '11 月份各专业队志愿服务时长汇总。',
      body: '11 月份志愿服务时长已汇总完成，现予以公示。\n\n本月计入服务时长的活动共 9 场，其中梧桐山轮值与福田 u 站值守占比较高。分类时长结算已完成，队员可在「账本」中查看本人分录。\n\n如有异议，请在公示期内向所属专业队负责人提出。',
      contentTypeCode: 'publicity',
      visibilityCode: 'member',
      tags: ['公示', '时长'],
      pinned: false,
      viewCount: 268,
      publishedAt: ago(72),
      createdAt: ago(72),
    }),
    content({
      id: 'cnt-003',
      title: '山地救援队 11 月工作简报',
      summary: '11 月山地救援队行动、训练与轮值情况汇总。',
      body: '11 月山地救援队共出动行动 2 次、训练 3 次、轮值 4 次。\n\n行动方面，11 月 8 日梧桐山轮值期间协助 1 名扭伤游客下山；11 月 21 日参与一次夜间搜救，次日清晨结束。\n\n训练方面，本月完成绳索系统与担架转运两个科目的集中训练，参训率 86%。\n\n下月计划：12 月中旬开展山地夜间搜索专项训练，请队员留意报名通知。',
      contentTypeCode: 'briefing',
      visibilityCode: 'formal_member',
      tags: ['简报', '山地'],
      coverImageUrl: cover('wave'),
      attachments: [
        {
          id: 'att-003-1',
          kind: 'image',
          mime: 'image/svg+xml',
          originalName: '11月行动路线示意图.svg',
          size: 184_320,
          url: cover('grid'),
        },
        {
          id: 'att-003-2',
          kind: 'file',
          mime: 'application/pdf',
          originalName: '11月山地救援队工作简报.pdf',
          size: 1_204_331,
          url: null,
        },
      ],
      pinned: false,
      viewCount: 153,
      publishedAt: ago(110),
      createdAt: ago(110),
    }),
    content({
      id: 'cnt-004',
      title: '绳索救援技术笔记：双锚点的受力分析',
      summary: '双锚点系统中两股绳的受力分配与现场判断要点。',
      body: '双锚点系统常用于需要冗余保护的场合。两股绳的受力并不总是均分，夹角越大，各自受力越接近单锚承重。\n\n现场判断时，先确认两个锚点是否独立：独立锚点能提供真正的冗余，同一枚膨胀螺栓上的两根绳不算独立。\n\n加载前做一次预拉检查，确认无滑动、无异响；加载后由主操作手复核一次。',
      contentTypeCode: 'post',
      visibilityCode: 'member',
      tags: ['技术', '绳索'],
      coverImageUrl: cover('grid'),
      pinned: false,
      viewCount: 96,
      publishedAt: ago(160),
      createdAt: ago(160),
    }),
    content({
      id: 'cnt-005',
      title: '培训部：2027 年度训练计划征集',
      summary: '请各专业队提交 2027 年度训练科目建议与师资需求。',
      body: '培训部正在编制 2027 年度训练计划，现向各专业队征集科目建议。\n\n请结合本队实际需求，列出希望开设的科目、预计参训人数与所需师资，于本月底前提交。\n\n培训部将根据征集情况统筹安排场地与师资，并在下月公布年度计划。',
      contentTypeCode: 'announcement',
      visibilityCode: 'department',
      visibleOrganizationIds: ['org-training'],
      tags: ['培训', '计划'],
      pinned: false,
      viewCount: 41,
      publishedAt: ago(96),
      createdAt: ago(96),
    }),
    content({
      id: 'cnt-006',
      title: '2026 年第三季度救援行动复盘',
      summary: '第三季度 6 次救援行动的响应时间与处置过程复盘。',
      body: '第三季度共出动救援行动 6 次，平均响应时间 42 分钟，较上季度缩短 9 分钟。\n\n复盘发现的问题集中在三处：夜间照明不足、通讯中继覆盖有盲区、伤员信息交接不够规范。\n\n改进措施已列入第四季度训练计划：补充照明装备、在盲区增设中继、对信息员开展交接规范培训。',
      contentTypeCode: 'briefing',
      visibilityCode: 'formal_member',
      tags: ['复盘', '行动'],
      pinned: false,
      viewCount: 187,
      publishedAt: ago(240),
      createdAt: ago(240),
    }),
    content({
      id: 'cnt-007',
      title: '2027 年新队员招募公告',
      summary: '2027 年新队员招募条件、流程与时间安排。',
      body: '深圳公益救援队 2027 年新队员招募现已启动。\n\n报名条件：年满 18 周岁、身体健康、认同队伍章程，能够参加不少于 80% 的训练与轮值。\n\n流程：线上报名 → 资格初审 → 面试 → 基础培训 → 考核 → 入队。基础培训为期 3 个月，考核通过后成为正式队员。\n\n报名截止日期见报名页说明。',
      contentTypeCode: 'announcement',
      visibilityCode: 'public',
      tags: ['招募', '公告'],
      coverImageUrl: cover('wave'),
      pinned: false,
      viewCount: 1_204,
      publishedAt: ago(120),
      createdAt: ago(120),
    }),
    content({
      id: 'cnt-008',
      title: '管理层：年度预算评审材料',
      summary: '年度预算评审材料清单与提交要求。',
      body: '请各队按清单准备年度预算评审材料，包括年度经费使用情况、下一年度预算申请与主要采购说明。',
      contentTypeCode: 'announcement',
      visibilityCode: 'management',
      tags: ['预算'],
      pinned: false,
      viewCount: 12,
      publishedAt: ago(140),
      createdAt: ago(140),
    }),
  );

  // 账本与时长证明由结算、时长数据推导，不手写。
  rebuildLedger(db);
}
