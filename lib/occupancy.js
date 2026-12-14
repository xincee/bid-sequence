// 同期多项目占用提示（v1.7.2）：同一个人被多个「在投/在建项目」指派时提醒，并核对同机/同标段/同CA锁碰撞风险。
// 在投 = 状态不是「已完成/已竣工/已放弃」，且开标日没过去；「已中标(在建)」即使开标日已过仍持续锁定至「已完成/已竣工/已放弃」。
// 规则：在建项目关键岗位=红(在建锁证)；项目经理/技术负责人——同一天开标=红(必冲突)，不同天但同时在投=橙；其他岗位——同一天开标=橙，其余不提示。
const MO = require('./monthly');
const { parseCnDate, parseCnDateIso } = require('./workspace');

const KEY_ROLES = ['项目经理', '技术负责人'];
const DONE = ['已完成', '已竣工', '已放弃'];
const isOngoing = status => /^已中标\s*[（(]?\s*在建\s*[)）]?$/.test(String(status || '').trim());

function bidDateOf(fields) {
  for (const k of ['开标时间', '投标截止时间']) {
    const d = parseCnDate(fields && fields[k]);
    if (d) return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  return null;
}

function fieldStr(project, k) {
  const v = project && project.fields && project.fields[k];
  return typeof v === 'string' ? v : (v && (v.iso || v.value)) || '';
}

function activeAssignments(projects, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const out = [];
  for (const p of projects || []) {
    if (DONE.includes(p.status)) continue;
    const ongoing = isOngoing(p.status);
    const bid = bidDateOf(p.fields);
    if (!ongoing && bid && bid < today) continue;
    for (const r of (p.persReq && p.persReq.roles) || []) {
      if (r.on === false || !r.personId) continue;
      out.push({
        projectId: p.id,
        project: p.name || '未命名项目',
        status: p.status || '准备中',
        ongoing,
        bid,
        role: r.role,
        personId: r.personId,
      });
    }
  }
  return out;
}

const level = (a, b) => {
  const key = KEY_ROLES.includes(a.role) || KEY_ROLES.includes(b.role);
  if (a.ongoing || b.ongoing) return key ? 'red' : 'orange';
  const same = a.bid && b.bid && +a.bid === +b.bid;
  if (same) return key ? 'red' : 'orange';
  return key ? 'orange' : '';
};

// 某个项目里每个人和其他在投/在建项目的冲突
function conflictsFor(projectId, projects, now = new Date()) {
  const all = activeAssignments(projects, now);
  const mine = all.filter(a => a.projectId === projectId);
  const res = [];
  for (const a of mine) for (const b of all) {
    if (b.projectId === projectId || b.personId !== a.personId) continue;
    const lv = level(a, b); if (!lv) continue;
    res.push({
      personId: a.personId,
      role: a.role,
      level: lv,
      other: b.project,
      otherRole: b.role,
      otherStatus: b.status,
      ongoing: b.ongoing,
      otherBid: b.bid ? MO.ymd(b.bid) : '',
      sameDay: !!(a.bid && b.bid && +a.bid === +b.bid),
    });
  }
  return res;
}

// 某人当前占用：用于人员库展示
function occupancyOf(personId, projects, now = new Date()) {
  return activeAssignments(projects, now).filter(a => a.personId === personId).map(a => ({ project: a.project, role: a.role, bidDate: a.bid ? MO.ymd(a.bid) : '', status: a.status }));
}

const normToken = s => String(s || '').replace(/[\s（）()【】\[\]_\-—·,，。]/g, '').toLowerCase();
const CN_LOT = { 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' };
const normLot = s => normToken(s).replace(/^第/, '').replace(/^([一二三四五六七八九十])(?=[标包]|$)/, (_, c) => CN_LOT[c] || c);

function bidDayOfProject(p) {
  const d = bidDateOf(p && p.fields) || parseCnDate(p && p.bid && p.bid.投标日期);
  return d ? MO.ymd(d) : parseCnDateIso(fieldStr(p, '开标时间') || fieldStr(p, '投标截止时间'));
}

// 检查多项目同日使用同一CA锁或同标段/同项目撞车风险（防硬件特征码/MAC/串标雷区）
function checkSameMachineRisk(projects, currentProject) {
  const active = (projects || []).filter(p => p && !DONE.includes(p.status));
  const pairs = [];
  if (currentProject) {
    if (DONE.includes(currentProject.status)) return [];
    for (const other of active) {
      if (currentProject.id && other.id && currentProject.id === other.id) continue;
      if (other === currentProject) continue;
      pairs.push([currentProject, other]);
    }
  } else {
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) pairs.push([active[i], active[j]]);
    }
  }

  const risks = [];
  for (const [a, b] of pairs) {
    const dayA = bidDayOfProject(a);
    const dayB = bidDayOfProject(b);
    const noA = normToken(fieldStr(a, '项目编号') || fieldStr(a, '标段编号'));
    const noB = normToken(fieldStr(b, '项目编号') || fieldStr(b, '标段编号'));
    const lotA = normLot(fieldStr(a, '标段'));
    const lotB = normLot(fieldStr(b, '标段'));
    const nameA = normToken(fieldStr(a, '项目名称') || a.name);
    const nameB = normToken(fieldStr(b, '项目名称') || b.name);
    const bxA = a.bxMatch && a.bxMatch.id;
    const bxB = b.bxMatch && b.bxMatch.id;

    const sameLot = Boolean(
      (bxA && bxB && bxA === bxB)
      || (noA && noB && noA === noB && lotA === lotB)
      || (nameA && nameB && nameA === nameB && lotA === lotB)
    );
    const caA = String((a.postbid && a.postbid.caLockId) || a.caLockId || '').trim();
    const caB = String((b.postbid && b.postbid.caLockId) || b.caLockId || '').trim();
    const sameCaSameDay = Boolean(caA && caB && caA === caB && dayA && dayB && dayA === dayB);

    if (sameLot) {
      const lotLabel = [fieldStr(a, '项目编号') || fieldStr(a, '项目名称') || a.name, fieldStr(a, '标段')].filter(Boolean).join('·');
      risks.push({
        level: 'red',
        type: 'same-lot',
        projectId: a.id || '',
        project: a.name || '',
        otherId: b.id || '',
        other: b.name || '',
        bidDate: dayA || dayB || '',
        text: `与「${b.name || '另一项目'}」属于同一招标项目/标段（${lotLabel}），严禁关联主体或同机重复投标`,
      });
    }
    if (sameCaSameDay) {
      risks.push({
        level: sameLot ? 'red' : 'orange',
        type: 'same-ca-lock',
        projectId: a.id || '',
        project: a.name || '',
        otherId: b.id || '',
        other: b.name || '',
        bidDate: dayA,
        caLockId: caA,
        text: `与「${b.name || '另一项目'}」同日开标（${dayA}）且共用同一CA锁（${caA}），注意避免同机硬件特征码/MAC/IP撞车及锁占用冲突`,
      });
    }
  }
  return risks;
}

module.exports = { activeAssignments, conflictsFor, occupancyOf, checkSameMachineRisk, KEY_ROLES, DONE, isOngoing };
