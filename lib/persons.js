// 人员库 + 按招标文件要求带入人员证件/公司月更文件（2026-12-10 深化第2/3期）
// 原则：库里「有什么」与项目「要什么」分开；要什么只看该项目招标文件，没写的不带入。
const path = require('path');
const { expiryStatus } = require('./workspace');

const CERT_TYPES = ['身份证', '学历', '职称', '建造师注册证', '安全B证', '社保', '公积金', '劳动合同', '其他'];
const MONTHLY_TYPES = ['社保', '公积金']; // 按月提供的证明（要「近N个月」）
const TYPE_RE = [
  ['身份证', /身份证/],
  ['学历', /学历|毕业证/],
  ['职称', /职称/],
  ['建造师注册证', /建造师|注册证/],
  ['安全B证', /安全生产考核|安全[ＢB]|[ＢB]证|三类人员|安全考核/],
  ['社保', /社保|社会保险|社会保障|养老保险/],
  ['公积金', /公积金/],
  ['劳动合同', /劳动合同/],
];
const ROLES = [
  ['项目经理', /项目经理|项目负责人|项目总负责人/],
  ['技术负责人', /技术负责人|总工程师|技术总工/],
  ['施工员', /施工员/],
  ['安全员', /安全员|专职安全生产管理人员|安全生产管理人员/],
  ['质量员', /质量员|质检员/],
  ['资料员', /资料员/],
  ['造价员', /造价员|预算员|造价工程师/],
  ['材料员', /材料员/],
  ['测量员', /测量员/],
  ['试验员', /试验员/],
];
// 公司级、按月更新的资料关键词（对应「每月更新文件」清单里的名称）
const COMPANY_KEYS = ['信用中国', '失信', '重大税收违法', '政府采购', '裁判文书', '行贿', '纳税', '社保', '公积金'];
const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };

const typeOfText = s => (TYPE_RE.find(([, re]) => re.test(s)) || ['其他'])[0];
const typesIn = s => TYPE_RE.filter(([, re]) => re.test(s)).map(([t]) => t);
const rolesIn = s => ROLES.filter(([, re]) => re.test(s)).map(([r]) => r);

function monthsIn(s) {
  if (/近半年|最近半年|半年内/.test(s)) return 6;
  if (/近一年|最近一年|一年内/.test(s)) return 12;
  const m = s.match(/(?:近|最近|前|连续|提供)\s*([一二两三四五六七八九十]{1,2}|\d{1,2})\s*个?\s*月/);
  if (!m) return 0;
  const n = /^\d+$/.test(m[1]) ? +m[1] : CN[m[1]];
  return n > 0 && n <= 36 ? n : 0;
}

// 从招标文件要求文本里读出：每个岗位要交什么；公司级要交哪些月更文件。读不准的由人在界面里改。
function parseRequirements(text) {
  const sents = String(text || '').split(/[\n。；;]/).map(x => x.trim()).filter(Boolean);
  const roles = new Map();   // role -> {needs:Set, months, evidence[]}
  const company = new Map(); // key -> {months, evidence}
  let prevRoles = [];
  for (const s of sents) {
    const rs = rolesIn(s); const ts = typesIn(s); const mon = monthsIn(s);
    if (rs.length && ts.length) {
      for (const r of rs) {
        const o = roles.get(r) || { needs: new Set(), months: 0, evidence: [] };
        ts.forEach(t => o.needs.add(t));
        if (mon && ts.some(t => MONTHLY_TYPES.includes(t))) o.months = Math.max(o.months, mon);
        o.evidence.push(s.slice(0, 120)); roles.set(r, o);
      }
      prevRoles = rs; continue;
    }
    if (!rs.length && ts.length && prevRoles.length && s.length <= 60 && !/投标人|企业|公司|单位/.test(s)) {
      // 上一句点了岗位、这句是补充的证件（「…项目经理须提供：身份证、学历」换行后接「社保证明」）
      for (const r of prevRoles) { const o = roles.get(r); if (o) { ts.forEach(t => o.needs.add(t)); if (mon) o.months = Math.max(o.months, mon); o.evidence.push(s.slice(0, 120)); } }
      continue;
    }
    prevRoles = rs.length ? rs : [];
    if (!rs.length && /投标人|企业|公司|单位|供应商|提供|提交|附/.test(s)) {
      for (const k of COMPANY_KEYS) if (s.includes(k)) {
        const o = company.get(k) || { months: 0, evidence: [] };
        if (mon) o.months = Math.max(o.months, mon);
        o.evidence.push(s.slice(0, 120)); company.set(k, o);
      }
    }
  }
  return {
    roles: [...roles].map(([role, o]) => ({ role, needs: CERT_TYPES.filter(t => o.needs.has(t)), months: o.months, evidence: o.evidence.slice(0, 3) })),
    company: [...company].map(([key, o]) => ({ key, months: o.months, evidence: o.evidence.slice(0, 2) })),
  };
}

// 人员证件 → 和资料库条目同形状的「虚拟条目」，这样证明文件拼装/到期看板不用改
function virtualItems(persons) {
  const out = [];
  for (const p of persons || []) for (const c of p.certs || []) {
    if (!(c.files || []).length) continue;
    const label = (c.label || c.type) + (c.month ? `（${c.month}）` : '');
    out.push({ id: `person:${p.id}:${c.id}`, category: '09 人员证书', name: `${p.name} ${label}`, files: c.files, expiry: c.expiry || '', tags: '',
      status: expiryStatus(c.expiry || ''), virtual: true, personId: p.id, certId: c.id, type: c.type, month: c.month || '', role: p.role || '' });
  }
  return out;
}

// 为某岗位的一项要求，挑出这个人的证件。社保/公积金取最近 months 个月（没写月份的按添加先后）
function pick(person, type, months) {
  const cs = (person.certs || []).filter(c => c.type === type && (c.files || []).length);
  if (!MONTHLY_TYPES.includes(type)) {
    cs.sort((a, b) => String(b.expiry || '9999').localeCompare(String(a.expiry || '9999')));
    return { certs: cs.slice(0, 1), missing: cs.length ? 0 : 1 };
  }
  cs.sort((a, b) => String(b.month || b.issued || '').localeCompare(String(a.month || a.issued || '')) || (b.addedAt || 0) - (a.addedAt || 0));
  const n = months || 1;
  return { certs: cs.slice(0, n), missing: Math.max(0, n - cs.length) };
}

// 把岗位要求应用到某人：返回 {ids:[虚拟条目id], titles:{id:标题}, missing:[文字]}
function applyRole(person, role, needs, months) {
  const ids = []; const titles = {}; const missing = [];
  for (const t of needs) {
    const { certs, missing: miss } = pick(person, t, months);
    for (const c of certs) { const id = `person:${person.id}:${c.id}`; ids.push(id); titles[id] = `${role} ${person.name}—${c.label || c.type}${c.month ? `（${c.month}）` : ''}`; }
    if (miss) missing.push(`${person.name}缺：${t}${MONTHLY_TYPES.includes(t) && months ? `（近${months}个月，少 ${miss} 个月）` : ''}`);
  }
  return { ids, titles, missing };
}

const safeName = s => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').trim() || '未命名';
function certDir(root, person, type) { return path.join(root, safeName(person.name), safeName(type)); }

module.exports = { CERT_TYPES, MONTHLY_TYPES, ROLES, COMPANY_KEYS, typeOfText, parseRequirements, virtualItems, pick, applyRole, certDir, monthsIn };
