import { beforeEach, expect, it } from 'vitest';
import type { AppMyPendingActivityPublishReviewDto as Pending, PageResult } from '@/api/generated/app/types';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

const MINE = '/api/app/v1/my/activity-publish-reviews';
const MANAGED = '/api/app/v1/my/managed-activities';
const post = (path: string, body: Record<string, unknown>) => dispatch({ method: 'POST', path, body });
const login = (username: string) => post('/api/auth/v1/login', { username, password: DEMO_PASSWORD });
const withdraw = (id: string, activityId: string) => post(`${MINE}/${id}/withdraw`, { activityId });
const activity = (id: string) => getDb().activities.find((a) => a.id === id)!;

async function pending(query: Record<string, unknown> = {}) {
  const { data } = await dispatch({ method: 'GET', path: MINE + '/pending', query });
  return data as PageResult<Pending>;
}

beforeEach(async () => {
  resetDb();
  await login('chenlan');
});

it('本人清单按提交快照显示，退出管理不影响查自己的变更，接手人不能代撤', async () => {
  const id = 'act-01-night';
  activity('act-01').id = id;
  const db = getDb();
  for (const row of [...db.sessions, ...db.positions, ...db.collaborators]) {
    if (row.activityId === 'act-01') row.activityId = id;
  }
  const original = activity(id).title;
  const title = '梧桐山夜巡备勤（调整）';
  await post(`${MANAGED}/${id}/change-reviews`, {
    operationKey: 'own-change-before-transfer',
    confirmation: true,
    activityPatch: { title },
  });
  const review = activity(id).publishReview!;
  expect(original).not.toBe(title);
  expect(activity(id).title).toBe(original);
  await post(`${MANAGED}/${id}/transfer-owner`, {
    newOwnerMemberId: 'm-02',
    retainPreviousOwnerAsCollaborator: false,
    reason: '合成轮值',
  });
  await expect(dispatch({ method: 'GET', path: MANAGED + '/' + id })).rejects.toMatchObject({ status: 403 });
  const item = { id: review.requestId, activityId: id, requestType: 'change', requestVersion: 1 };
  expect((await pending()).items[0]).toEqual({ ...item, submittedAt: review.submittedAt, title });
  await login('linhai');
  expect((await pending()).items).toEqual([]);
  await expect(withdraw(review.requestId, id)).rejects.toMatchObject({ code: 20004 });
  expect(review.status).toBe('pending');
  await login('chenlan');
  await expect(withdraw(review.requestId, id)).resolves.toEqual({ data: { ...item, status: 'withdrawn' } });
  expect(activity(id)).toMatchObject({ title: original, statusCode: 'published', ownerMemberId: 'm-02' });
  expect(review.status).toBe('withdrawn');
  await expect(withdraw(review.requestId, id)).rejects.toMatchObject({ status: 409, code: 20033 });
  expect((await pending()).items.some((row) => row.activityId === id)).toBe(false);
});

it('同场第一版已退回并重提，按第一版确认不得撤到第二版', async () => {
  const draft = activity('act-08-uav');
  const [first] = (await pending()).items;
  expect(first).toMatchObject({ title: draft.title, requestVersion: 1, activityId: draft.id });
  draft.publishReview!.status = 'returned';
  draft.title = '周末绳索训练';
  await post(`${MANAGED}/${draft.id}/publish-reviews`, { confirmation: true, operationKey: 'own-round-two' });
  const [second] = (await pending()).items;
  expect(second).toMatchObject({ title: draft.title, requestVersion: 2, activityId: draft.id });
  expect(second.id).not.toBe(first.id);
  await expect(withdraw(first.id, first.activityId)).rejects.toMatchObject({ status: 409, code: 20033 });
  await expect(withdraw(second.id, 'wrong-activity')).rejects.toMatchObject({ status: 404, code: 20004 });
  expect((await pending()).items).toEqual([second]);
  await expect(withdraw(second.id, second.activityId)).resolves.toEqual({
    data: {
      id: second.id,
      activityId: draft.id,
      requestVersion: 2,
      requestType: 'initial',
      status: 'withdrawn',
    },
  });
  expect(draft).toMatchObject({
    statusCode: 'draft',
    closureStatus: 'draft',
    previousPublishReviews: [{ requestId: first.id, status: 'returned' }],
  });
  expect((await pending()).total).toBe(0);
});

it.each(['账号改绑', '队员换号', '缺提交身份', '非本人草稿', '草稿已归档', '直接发布', '已删除'])(
  '%s时按号查不到也不能操作，不得补全或改写历史',
  async (reason) => {
    const draft = activity('act-08-uav');
    const [first] = (await pending()).items;
    const db = getDb();
    if (reason === '账号改绑') db.users.find((user) => user.id === 'u-01')!.memberId = 'm-02';
    if (reason === '队员换号') {
      db.users.find((user) => user.id === 'u-01')!.memberId = null;
      db.users.find((user) => user.id === 'u-02')!.memberId = 'm-01';
      await login('linhai');
    }
    if (reason === '缺提交身份') delete draft.publishReview!.submittedByMemberId;
    if (reason === '非本人草稿') draft.initiatorMemberId = 'm-02';
    if (reason === '草稿已归档') draft.statusCode = 'archived';
    if (reason === '直接发布') draft.publishReview!.directPublish = true;
    if (reason === '已删除') draft.deletedAt = new Date().toISOString();
    const previous = structuredClone(draft.publishReview);
    expect((await pending()).items).toEqual([]);
    await expect(withdraw(first.id, first.activityId)).rejects.toMatchObject({ status: 404, code: 20004 });
    expect(draft.publishReview).toEqual(previous);
  },
);

it('有效队员按本人查，标题缺失返回空值，首尾页数量正确，不接受多余筛选或无活动号', async () => {
  const draft = activity('act-08-uav');
  const original = draft.publishReview!;
  const db = getDb();
  for (let index = 0; index < 20; index++) {
    const copy = structuredClone(draft);
    copy.id = 'training-' + index;
    copy.publishReview = {
      ...original,
      requestId: 'application-' + index,
      submittedAt: new Date().toISOString(),
    };
    db.activities.push(copy);
  }
  const first = await pending();
  expect(first).toMatchObject({ page: 1, pageSize: 20, total: 21 });
  expect(first.items).toHaveLength(20);
  const last = await pending({ page: '2', pageSize: '20' });
  expect(last.items).toHaveLength(1);
  expect(last.items[0].id).toBe(original.requestId);
  expect(new Set([...first.items, ...last.items].map((r) => r.id)).size).toBe(21);
  expect(await pending({ page: 3 })).toEqual({ total: 21, page: 3, pageSize: 20, items: [] });
  expect(Reflect.deleteProperty(original, 'submittedTitle')).toBe(true);
  expect((await pending({ page: 2 })).items[0].title).toBeNull();
  for (const query of [{ page: 0 }, { pageSize: 101 }, { keyword: '训练' }])
    await expect(pending(query)).rejects.toMatchObject({ status: 400 });
  const path = MINE + '/' + original.requestId + '/withdraw';
  for (const body of [{}, { activityId: '' }, { activityId: draft.id, confirmation: true }])
    await expect(post(path, body)).rejects.toMatchObject({ status: 400 });
  db.members.find((m) => m.id === 'm-01')!.status = 'INACTIVE';
  await expect(pending()).rejects.toMatchObject({ status: 403 });
  await expect(withdraw(original.requestId, draft.id)).rejects.toMatchObject({ status: 403 });
  expect(original.status).toBe('pending');
});

it.each([7, 8, 25, 64, 65])('撤回双号分别校验 %i 位，只处理合法的匹配原单', async (size) => {
  const draft = activity('act-08-uav');
  const review = draft.publishReview!;
  for (const key of ['activity', 'review']) {
    draft.id = 'a'.repeat(key === 'activity' ? size : 25);
    review.requestId = 'b'.repeat(key === 'review' ? size : 25);
    review.status = 'pending';
    const result = withdraw(review.requestId, draft.id);
    if (size < 8 || size > 64) {
      await expect(result).rejects.toMatchObject({ status: 400 });
      expect(review.status).toBe('pending');
    } else {
      await expect(result).resolves.toMatchObject({
        data: { id: review.requestId, activityId: draft.id, status: 'withdrawn' },
      });
      expect(review.status).toBe('withdrawn');
    }
  }
});
