import type {
  ContentAttachmentDto,
  ContentReadDetailDto,
  ContentReadListItemDto,
} from '@/api/generated/shared/types';
import { toNullable } from '@/lib/nullable';
import {
  fail,
  isFormalMember,
  pageOf,
  qList,
  qStr,
  requireMember,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import type { MockContent, MockMember } from '../types';

/**
 * 会员内容读取面（公告 / 公示 / 简报 / 推文）。
 *
 * 可见性 5 档：public / member / formal_member / department（任职部门）/ management（管理层）；
 * 详情命中不可见档与不存在统一 29001，防枚举。列表排序：置顶 → 发布时间 → 创建时间，均倒序。
 * 通知模块的同一套判定在 handlers/notifications.ts；两处刻意不共享代码，保持 handler 只导出路由。
 */

function isManagement(ctx: RouteContext): boolean {
  return ctx.user?.role === 'SUPER_ADMIN' || ctx.user?.role === 'ADMIN';
}

function canSee(ctx: RouteContext, member: MockMember, row: MockContent): boolean {
  switch (row.visibilityCode) {
    case 'public':
    case 'member':
      return true;
    case 'formal_member':
      return isFormalMember(member);
    case 'department':
      return (row.visibleOrganizationIds ?? []).some((id) => member.organizationIds.includes(id));
    case 'management':
      return isManagement(ctx);
    default:
      // 未知可见档：看不到不该看的。
      return false;
  }
}

function toListItem(row: MockContent): ContentReadListItemDto {
  return {
    id: row.id,
    title: row.title,
    summary: toNullable(row.summary),
    contentTypeCode: row.contentTypeCode,
    tags: row.tags,
    coverImageUrl: row.coverImageUrl,
    pinned: row.pinned,
    viewCount: row.viewCount,
    publishedAt: toNullable(row.publishedAt),
    createdAt: row.createdAt,
  };
}

function toAttachment(attachment: MockContent['attachments'][number]): ContentAttachmentDto {
  return {
    id: attachment.id,
    kind: attachment.kind,
    mime: attachment.mime,
    originalName: attachment.originalName,
    size: attachment.size,
    url: attachment.url,
  };
}

export const contentRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/contents', (ctx) => {
    const member = requireMember(ctx);
    const contentTypeCode = qStr(ctx.query, 'contentTypeCode');
    const keyword = qStr(ctx.query, 'keyword')?.toLowerCase();
    const tags = qList(ctx.query, 'tags');
    const items = ctx.db.contents
      .filter((row) => canSee(ctx, member, row))
      .filter((row) => !contentTypeCode || row.contentTypeCode === contentTypeCode)
      .filter(
        (row) =>
          !keyword || row.title.toLowerCase().includes(keyword) || row.body.toLowerCase().includes(keyword),
      )
      .filter((row) => tags.length === 0 || tags.some((tag) => row.tags.includes(tag)))
      .sort(
        (left, right) =>
          Number(right.pinned) - Number(left.pinned) ||
          Date.parse(right.publishedAt) - Date.parse(left.publishedAt) ||
          Date.parse(right.createdAt) - Date.parse(left.createdAt),
      )
      .map(toListItem);
    return pageOf(items, ctx.query);
  }),

  route('GET', '/api/app/v1/contents/:id', (ctx): ContentReadDetailDto => {
    const member = requireMember(ctx);
    const row = ctx.db.contents.find((candidate) => candidate.id === ctx.params.id);
    if (!row || !canSee(ctx, member, row)) throw fail.notFound('内容不存在', 29001);

    // 阅读量只在可见级通过后自增；正文里的 attachment:<id> 占位只改写成本文的图片附件。
    row.viewCount += 1;
    ctx.save();
    const images = new Map(
      row.attachments
        .filter((attachment) => attachment.kind === 'image')
        .map((attachment) => [attachment.id, attachment.url]),
    );
    return {
      id: row.id,
      title: row.title,
      summary: toNullable(row.summary),
      body: row.body.replace(
        /attachment:([a-z0-9]+)/giu,
        (placeholder, id: string) => images.get(id) ?? placeholder,
      ),
      contentTypeCode: row.contentTypeCode,
      visibilityCode: row.visibilityCode,
      tags: row.tags,
      coverImageUrl: row.coverImageUrl,
      attachments: row.attachments.map(toAttachment),
      pinned: row.pinned,
      viewCount: row.viewCount,
      publishedAt: toNullable(row.publishedAt),
      createdAt: row.createdAt,
    };
  }),
];
