import type { AppMyCertificateDto } from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { fail, pageOf, qStr, requireMember, route, type RouteDef } from '../kit';
import type { MockCertificate } from '../types';

const CERT_STATUSES = ['pending', 'verified', 'expired', 'rejected'] as const;

function toDto(certificate: MockCertificate): AppMyCertificateDto {
  return {
    id: certificate.id,
    standardId: certificate.standardId,
    standardName: certificate.standardName,
    certCategoryCode: certificate.certCategoryCode,
    certLevelCode: certificate.certLevelCode,
    issuingOrg: certificate.issuingOrg,
    certNumber: toNullable(certificate.certNumber),
    issuedAt: certificate.issuedAt,
    expiredAt: toNullable(certificate.expiredAt),
    certStatusCode: certificate.certStatusCode,
    isInternal: certificate.isInternal,
    verifyNote: toNullable(certificate.verifyNote),
    verifiedAt: toNullable(certificate.verifiedAt),
    createdAt: certificate.createdAt,
  };
}

/** 我的证书：只读本人全部状态，按创建时间倒序；状态与类别过滤由后端完成。 */
export const certificateRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/my/certificates', (ctx) => {
    const member = requireMember(ctx);
    const certStatusCode = qStr(ctx.query, 'certStatusCode');
    const certCategoryCode = qStr(ctx.query, 'certCategoryCode');
    if (certStatusCode && !(CERT_STATUSES as readonly string[]).includes(certStatusCode)) {
      throw fail.badRequest('证书状态无效');
    }
    const items = ctx.db.certificates
      .filter((certificate) => certificate.memberId === member.id)
      .filter((certificate) => !certStatusCode || certificate.certStatusCode === certStatusCode)
      .filter((certificate) => !certCategoryCode || certificate.certCategoryCode === certCategoryCode)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .map(toDto);
    return pageOf(items, ctx.query);
  }),
];
