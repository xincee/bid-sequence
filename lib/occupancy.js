// 同期多项目占用提示（v1.7.2）：同一个人被多个「在投项目」指派时提醒。
// 在投 = 状态不是「已完成/已放弃」，且开标日（读不到则不限）没过去。
// 规则：项目经理/技术负责人——同一天开标=红(必冲突)，不同天但同时在投=橙；其他岗位——同一天开标=橙，其余不提示。
const { bidDateOf } = require('./precheck');
const MO = require('./monthly');
const KEY_ROLES = ['项目经理', '技术负责人'];
const DONE = ['已完成', '已放弃'];

function activeAssignments(projects, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const out = [];
  for (const p of projects || []) {
    if (DONE.includes(p.status)) continue;
    const bid = bidDateOf(p.fields);
    if (bid && bid < today) continue;
    for (const r of (p.persReq && p.persReq.roles) || []) {
      if (r.on === false || !r.personId) continue;
      out.push({ projectId: p.id, project: p.name || '未命名项目', status: p.status || '准备中', bid, role: r.role, personId: r.personId });
    }
  }
  return out;
}

const level = (a, b) => {
  const same = a.bid && b.bid && +a.bid === +b.bid;
  const key = KEY_ROLES.includes(a.role) || KEY_ROLES.includes(b.role);
  if (same) return key ? 'red' : 'orange';
  return key ? 'orange' : '';
};

// 某个项目里每个人和其他在投项目的冲突
function conflictsFor(projectId, projects, now = new Date()) {
  const all = activeAssignments(projects, now);
  const mine = all.filter(a => a.projectId === projectId);
  const res = [];
  for (const a of mine) for (const b of all) {
    if (b.projectId === projectId || b.personId !== a.personId) continue;
    const lv = level(a, b); if (!lv) continue;
    res.push({ personId: a.personId, role: a.role, level: lv, other: b.project, otherRole: b.role, otherBid: b.bid ? MO.ymd(b.bid) : '', sameDay: !!(a.bid && b.bid && +a.bid === +b.bid) });
  }
  return res;
}

// 某人当前占用：用于人员库展示
function occupancyOf(personId, projects, now = new Date()) {
  return activeAssignments(projects, now).filter(a => a.personId === personId).map(a => ({ project: a.project, role: a.role, bidDate: a.bid ? MO.ymd(a.bid) : '', status: a.status }));
}

module.exports = { activeAssignments, conflictsFor, occupancyOf, KEY_ROLES };
