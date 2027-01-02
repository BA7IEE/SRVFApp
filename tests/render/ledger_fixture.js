async scenario => {
  const {getSettings} = await import('/src/api/settings.ts');
  if (location.origin !== 'http://127.0.0.1:8848' || getSettings().source !== 'mock' || window.ledger64)
    throw Error('需要全新的本机演示上下文');
  const {app} = await import('/src/api/client.ts');
  const {useSession} = await import('/src/auth/session.ts');
  const {ApiError} = await import('/src/api/errors.ts');
  const owner = () => useSession.getState().me?.memberId;
  if (owner() !== 'm-02') throw Error('演示身份不符');
  const original = app.AppMyParticipationLedgerControllerList.bind(app);
  // 独立上下文内补充一个已入账状态样本。活动、场次、参加人、原核算结果和登录态不改。
  const {getDb} = await import('/src/mock/engine.ts');
  const {publishTimeLedger} = await import('/src/mock/handlers/settlement.ts');
  const db = getDb();
  const service = 'act-05', session = 's-05a', identity = 'pi-r-05-002-s-05a';
  const batch = 'pb-ledger64-05', date = '2026-12-24';
  const key = [batch, identity, date, 'service_credit'].join(':');
  const activity = db.activities.find(a => a.id === service);
  const state = db.settlement[service];
  const version = state.versions.find(v => v.id === 'sv-05-2');
  const revision = db.timeSettlement[service].revisions.find(r => r.timeRevisionId === 'tr-05-2');
  const own = db.participations.find(r => r.id === identity && r.memberId === owner() &&
    r.activityId === service && r.sessionId === session && r.statusCode === 'active');
  const item = state.items[version.id].find(i => i.memberId === owner() && i.identityId === identity && i.sessionId === session);
  if (!own || item?.decisionCode !== 'determined' || !(item.recognizedServiceHours > 0) ||
      state.run.statusCode !== 'pending_final_review' || version.statusCode !== 'submitted' ||
      version.submittedByUserId !== 'u-01' || version.firstReviewedByUserId !== 'u-02' ||
      version.finalReviewedByUserId || version.postingBatchId || revision?.settlementVersionId !== version.id ||
      revision.postingBatchId || activity.statusCode !== 'published') throw Error('原演示结算样本不符');
  async function visible(id, sid, title, name) {
    const result = await app.AppActivitiesControllerFindOne(id);
    const slot = result.data.sessions.find(s => s.id === sid);
    if (owner() !== 'm-02' || result.code !== 0 || result.data.id !== id ||
        result.data.title !== title || slot?.name !== name) throw Error('活动或场次不可见');
    return {activityTitle:result.data.title, sessionName:slot.name};
  }
  await visible('act-01','s-01a','梧桐山夜巡备勤','集结签到');
  const names = await visible(service,session,'福田 u 站周末值守','u 站值守');
  const exact = {activityId:service, entryKey:key, page:1, pageSize:20};
  const empty = await original(exact);
  if (empty.code !== 0 || empty.data.total !== 0 || empty.data.items.length) throw Error('补记前已有相同键');
  // 以真实服务日为中心排布虚拟背景行，不把扫码活动当作已入账的服务。
  const offset = n => n < 150 ? n - 150 : n < 160 ? 1 : n <= 180 ? 2 : n < 200 ? 3 : n === 200 ? 4 : 5;
  const row = (n, shift = offset(n)) => ({
    entryKey: '记录-' + n, activityId: 'sample-64', sessionId: 'sample-slot',
    activityTitle: '记录-' + n, sessionName: '分页样本', participationIdentityId: 'synthetic-' + n,
    ledgerDate: new Date(Date.parse(date) + shift * 86400000).toISOString().slice(0,10),
    entryTypeCode: 'service_credit', serviceHoursDelta: 1, recognizedPointsDelta: 0,
    creditedPointsDelta: 0, cappedOutPointsDelta: 0, attendanceSegments: []
  });
  function audit() {
    if (rows.some((r,i) => i && (rows[i-1].ledgerDate > r.ledgerDate ||
        (rows[i-1].ledgerDate === r.ledgerDate && rows[i-1].entryKey.localeCompare(r.entryKey) >= 0))) ||
        new Set(rows.map(r => r.entryKey)).size !== rows.length ||
        rows[149].entryKey !== key || rows[150].entryKey !== '记录-150') throw Error('分页顺序或唯一性不符');
  }
  const rows = Array.from({length:201}, (_, i) => row(i + 1));
  const staleTailRow = { ...rows[200] };
  const calls = [];
  let release, releaseTail = null, added = false, failed = false, twice = false;
  let added203 = false, page2Calls = 0, page3Calls = 0, inflight = 0;
  function addRecord203() {
    if (added203 || !added || rows.length !== 202 || owner() !== 'm-02' ||
        getSettings().source !== 'mock' || getDb() !== db) throw Error('二次补记时机或上下文不符');
    added203 = true;
    rows.splice(160, 0, row(203, 1));
    audit();
  }
  window.ledger64 = {
    calls, detailRequests: [], premature: [], details: [], key, names, otherExcluded: false,
    get inflight() { return inflight; },
    expectedKeys() {
      return [...rows].sort((left, right) =>
        right.ledgerDate.localeCompare(left.ledgerDate) ||
        left.activityId.localeCompare(right.activityId) ||
        left.entryTypeCode.localeCompare(right.entryTypeCode) ||
        left.entryKey.localeCompare(right.entryKey)
      ).map(r => r.activityId === service ? key : r.entryKey);
    },
    async add() {
      if (added || calls.map(c => c.page).join() !== '1,3') throw Error('补记时机不符');
      added = true;
      if (owner() !== 'm-02' || getSettings().source !== 'mock' || getDb() !== db) throw Error('上下文变化');
      // 仅演示种子快照，和原 seedClosed 一样标注独立的模拟终审人，不发审核请求。
      Object.assign(version,{statusCode:'posted',postingBatchId:batch,finalReviewedByUserId:'u-09'});
      Object.assign(state.run,{statusCode:'posted',currentPostedVersion:version.version});
      const mirror = db.timeSettlement[service].run;
      if (mirror.settlementRunId !== state.run.id) throw Error('时长与结算不属于同一批');
      mirror.statusCode = state.run.statusCode;
      publishTimeLedger(db,activity,version);
      if (revision.postingBatchId !== batch || !revision.manifestId) throw Error('时长批次不一致');
      // 原本人列表会调用 rebuildLedger。只选本人活动和场次内唯一的这笔服务分录。
      const result = await original({activityId:service,page:1,pageSize:100});
      const matches = result.data.items.filter(r => r.entryKey === key && r.activityId === service &&
        r.sessionId === session && r.participationIdentityId === identity && r.ledgerDate === date &&
        r.entryTypeCode === 'service_credit' && r.serviceHoursDelta === item.recognizedServiceHours);
      if (owner() !== 'm-02' || result.code !== 0 || matches.length !== 1) throw Error('本人补记未生成');
      rows.splice(149,0,{...matches[0],...names});
      audit();
    },
    add203() { addRecord203(); },
    release() { if (!release) throw Error('无迟回请求'); release(); release = null; },
    releaseTail() { if (!releaseTail) throw Error('无挂起尾页请求'); releaseTail(); releaseTail = null; },
  };
  // 观察每次渲染完成后的声明，防止重读期间曾误报全部又被最终正确画面掩盖。
  new MutationObserver(() => {
    if (location.pathname !== '/ledger' || !document.body.textContent.includes('已显示全部已入账的明细记录')) return;
    const expected = owner() === 'm-03' ? ['记录-333'] : rows.map(r => r.entryKey);
    const labels = [...document.querySelectorAll('button')].map(b => b.textContent.includes(names.activityTitle) ? key : b.textContent.match(/记录-\d+/)?.[0]).filter(Boolean);
    const seen = new Set(labels);
    if (labels.length !== expected.length || expected.some(k => !seen.has(k))) {
      if (window.ledger64.premature.length < 5)
        window.ledger64.premature.push({pages:calls.map(c => c.page),size:seen.size,expected:expected.length});
    }
  }).observe(document.body,{childList:true,subtree:true,characterData:true});
  app.AppMyParticipationLedgerControllerList = async query => {
    inflight += 1;
    try {
      const id = owner();
      if (!['m-02','m-03'].includes(id) || getSettings().source !== 'mock') throw Error('非演示队员');
      const {page,pageSize,entryKey,activityId} = query;
      if (activityId || entryKey) {
        const result = await original(query);
        const items = result.data.items;
        window.ledger64.detailRequests.push({
          owner: id, activityId: activityId ?? null, entryKey: entryKey ?? null,
          page: query.page ?? null, pageSize: query.pageSize ?? null,
          code: result.code, total: result.data.total, items: items.length
        });
        if (id === 'm-02') {
          const entry = items[0];
          if (owner() !== id || activityId !== service || entryKey !== key ||
              result.code !== 0 || items.length !== 1 || entry.entryKey !== key ||
              entry.activityId !== service || entry.sessionId !== session || entry.participationIdentityId !== identity ||
              entry.ledgerDate !== date || entry.serviceHoursDelta !== item.recognizedServiceHours)
            throw Error('详情与本人补记不符');
          window.ledger64.details.push(entry.entryKey);
        }
        return result;
      }
      if (id === 'm-03') {
        const denied = await original(exact);
        if (owner() !== id || denied.code !== 0 || denied.data.total !== 0 || denied.data.items.length)
          throw Error('其他队员不应读到本笔记录');
        window.ledger64.otherExcluded = true;
      }
      const validShape = pageSize === 100 && [1,2,3].includes(page);
      const source = id === 'm-02' ? rows : [{ ...row(333), entryKey: key, activityId: service }];
      const items = validShape ? source.slice((page-1)*pageSize,page*pageSize) : [];
      const data = {page,pageSize,total:source.length,items};
      const event = {page,total:data.total,keys:items.map(r => r.entryKey),state:'pending'};
      calls.push(event);
      if (!validShape) {
        event.state = 'invalid-request';
        throw Error('请求越界');
      }
      if (calls.length > 16) {
        event.state = 'over-limit';
        throw Error('请求越界');
      }
      if (page === 2) page2Calls += 1;
      if (page === 3) page3Calls += 1;
      // 先走原演示接口的本人校验，永不替换失败响应。只改变分页数据和送达时机。
      const response = await original(query);
      if (response.code !== 0 || id !== owner()) throw Error('读取身份变化');
      if (scenario === 'middle' && page === 2 && page2Calls === 2) {
        event.state = 'middle-failed';
        throw new ApiError({status:0,code:-1,message:'演示断网'});
      }
      if (scenario === 'tail-late' && page === 3 && page3Calls === 2) {
        event.state = 'held-tail';
        await new Promise(resolve => { releaseTail = resolve; });
        event.state = 'stale-late-returned';
        event.total = 201;
        event.keys = [staleTailRow.entryKey];
        return {...response,data:{page:3,pageSize:100,total:201,items:[staleTailRow]}};
      }
      if (scenario === 'offline' && page === 2 && !failed) {
        failed = true;
        event.state = 'offline';
        throw new ApiError({status:0,code:-1,message:'演示断网'});
      }
      if (scenario === 'switch' && page === 2) {
        event.state = 'held';
        await new Promise(resolve => { release = resolve; });
      }
      if (scenario === 'again' && page === 1 && added && !twice) {
        twice = true;
        addRecord203();
      }
      event.state = 'returned';
      return {...response,data};
    } finally {
      inflight -= 1;
    }
  };
}
