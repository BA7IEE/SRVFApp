import type { RawRouteDef, RouteDef } from './kit';
import { activityRoutes } from './handlers/activities';
import { authRoutes } from './handlers/auth';
import { batchJobRoutes } from './handlers/batch-jobs';
import { certificateRoutes } from './handlers/certificates';
import { contentRoutes } from './handlers/contents';
import { insuranceRoutes } from './handlers/insurances';
import { ledgerRoutes } from './handlers/ledger';
import { managedPeopleRoutes, managedPeopleRawRoutes } from './handlers/managed-people';
import { managedSetupRoutes } from './handlers/managed-setup';
import { managedRawRoutes, managedRoutes } from './handlers/managed';
import { meRawRoutes, meRoutes } from './handlers/me';
import { notificationRoutes } from './handlers/notifications';
import { onsiteRawRoutes, onsiteRoutes } from './handlers/onsite';
import { outcomeRoutes } from './handlers/outcomes';
import { punchRawRoutes, punchRoutes } from './handlers/punches';
import { registrationRawRoutes, registrationRoutes } from './handlers/registrations';
import { settlementRoutes } from './handlers/settlement';
import { teamJoinRoutes } from './handlers/team-join';
import { timeCorrectionRoutes } from './handlers/time-corrections';
import { timeSettlementRoutes } from './handlers/time-settlement';

/**
 * Mock 路由总表。新增接口时把路由加到对应 handler 模块，不要在这里逐条写。
 * 匹配规则：静态段优先于参数段并支持回溯，所以顺序不影响正确性。
 */
export const routes: RouteDef[] = [
  ...authRoutes,
  ...meRoutes,
  ...activityRoutes,
  ...registrationRoutes,
  ...punchRoutes,
  ...ledgerRoutes,
  ...certificateRoutes,
  ...insuranceRoutes,
  ...notificationRoutes,
  ...contentRoutes,
  ...teamJoinRoutes,
  ...managedRoutes,
  ...managedSetupRoutes,
  ...managedPeopleRoutes,
  ...onsiteRoutes,
  ...settlementRoutes,
  ...timeSettlementRoutes,
  ...timeCorrectionRoutes,
  ...outcomeRoutes,
  ...batchJobRoutes,
];

/** multipart / SVG 路由（不走 JSON 信封）。 */
export const rawRoutes: RawRouteDef[] = [
  ...meRawRoutes,
  ...registrationRawRoutes,
  ...punchRawRoutes,
  ...managedRawRoutes,
  ...managedPeopleRawRoutes,
  ...onsiteRawRoutes,
];
