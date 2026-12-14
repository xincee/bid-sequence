// 人员库 + 按招标文件要求带入人员证件/公司月更文件（2026-12-10 深化第2/3期）
// 原则：库里「有什么」与项目「要什么」分开；要什么只看该项目招标文件，没写的不带入。
const path = require('path');
const { expiryStatus, parseCnDate, parseCnDateIso } = require('./workspace');

const CERT_TYPES = ['身份证', '学历', '职称', '建造师注册证', '安全B证', '社保', '公积金', '劳动合同', '其他'];
const MONTHLY_TYPES = ['社保', '公积金']; // 按月提供的证明（要「近N个月」）
const TYPE_RE = [
  ['身份证', /身份证/],
  ['学历', /学历|毕业证/],
  ['职称', /职称/],
  ['建造师注册证', /建造师|注册证/],
  ['安全B证', /安全生产考核|安全[ＢB]|[ＢB]证|三类人员|安全考核/],
  ['社保', /社保|社会保险|社会保障|养老保险/],
  ['公积金', /住房公积金|公积金/],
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

function normMonthStr(s) {
  const m = String(s || '').match(/(20\d{2})\s*[年.\-/]?\s*(\d{1,2})(?!\d)/);
  if (!m) return '';
  const mo = parseInt(m[2], 10);
  return (mo >= 1 && mo <= 12) ? `${m[1]}-${String(mo).padStart(2, '0')}` : '';
}

function ymToIdx(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  return m ? (+m[1]) * 12 + (+m[2] - 1) : null;
}

function idxToYm(idx) {
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}

function extractCertMonths(c) {
  const out = [];
  if (Array.isArray(c.months)) {
    for (const x of c.months) { const nm = normMonthStr(x); if (nm) out.push(nm); }
  }
  const sources = [c.month, c.label].filter(Boolean).map(String);
  for (const src of sources) {
    const rm = src.match(/(20\d{2})\s*[年.\-/]?\s*(\d{1,2})\s*月?\s*[至到~\-—]+\s*(20\d{2})\s*[年.\-/]?\s*(\d{1,2})/);
    if (rm) {
      const sIdx = (+rm[1]) * 12 + (+rm[2] - 1);
      const eIdx = (+rm[3]) * 12 + (+rm[4] - 1);
      if (eIdx >= sIdx && eIdx - sIdx <= 60) {
        for (let k = sIdx; k <= eIdx; k++) out.push(idxToYm(k));
        continue;
      }
    }
    const nm = normMonthStr(src);
    if (nm) out.push(nm);
  }
  if (!out.length && c.issued) {
    const nm = normMonthStr(c.issued);
    if (nm) out.push(nm);
  }
  return [...new Set(out)];
}

// 为某岗位的一项要求，挑出这个人的证件。非月更按有效未来到期日优先（空有效期排最后）；社保/公积金取最近 months 个月
function pick(person, type, months) {
  const cs = (person.certs || []).filter(c => c.type === type && (c.files || []).length);
  if (!MONTHLY_TYPES.includes(type)) {
    cs.sort((a, b) => {
      const ea = parseCnDateIso(a.expiry);
      const eb = parseCnDateIso(b.expiry);
      const ha = ea ? 1 : 0;
      const hb = eb ? 1 : 0;
      if (hb !== ha) return hb - ha;
      if (ea && eb && eb !== ea) return eb.localeCompare(ea);
      return (b.addedAt || 0) - (a.addedAt || 0);
    });
    return { certs: cs.slice(0, 1), missing: cs.length ? 0 : 1 };
  }
  cs.sort((a, b) => {
    const ma = normMonthStr(a.month) || normMonthStr(a.issued);
    const mb = normMonthStr(b.month) || normMonthStr(b.issued);
    return mb.localeCompare(ma) || (b.addedAt || 0) - (a.addedAt || 0);
  });
  const n = months || 1;
  return { certs: cs.slice(0, n), missing: Math.max(0, n - cs.length) };
}

// 校验个人社保/公积金连续性与距开标日时效（>2个月前算过期，断月标出缺哪个月）
function checkPersonSocialSecurity(person, reqMonths = 1, bidDate = null, type = '社保') {
  const who = (person && person.name) || '该人员';
  const need = Math.max(1, +reqMonths || 0);
  const bidDt = parseCnDate(bidDate) || new Date();
  const bidIdx = bidDt.getFullYear() * 12 + bidDt.getMonth();
  const bidMonth = idxToYm(bidIdx);
  const certs = ((person && person.certs) || []).filter(c => c.type === type && (!Array.isArray(c.files) || c.files.length > 0));

  if (!certs.length) {
    return {
      ok: false, stale: false, monthsDiff: null, gaps: [], missingCount: need,
      months: [], latestMonth: '', bidMonth, consecutiveMonths: 0, level: 'red',
      issues: [{ level: 'red', text: `${who}缺少${type}证明` }],
    };
  }

  const idxSet = new Set();
  for (const c of certs) {
    for (const ym of extractCertMonths(c)) {
      const idx = ymToIdx(ym);
      if (idx !== null) idxSet.add(idx);
    }
  }
  const indices = [...idxSet].sort((a, b) => a - b);
  const months = indices.map(idxToYm);

  if (!indices.length) {
    return {
      ok: false, stale: false, monthsDiff: null, gaps: [], missingCount: 0,
      months: [], latestMonth: '', bidMonth, consecutiveMonths: 0, level: 'orange',
      issues: [{ level: 'orange', text: `${who}的${type}证明未填写所属月份（YYYY-MM），无法核对连续性与时效` }],
    };
  }

  const latestIdx = indices[indices.length - 1];
  const latestMonth = idxToYm(latestIdx);
  const monthsDiff = bidIdx - latestIdx;
  const stale = monthsDiff > 2;

  let consecutiveMonths = 0;
  for (let k = latestIdx; idxSet.has(k); k--) consecutiveMonths++;

  const windowStart = latestIdx - need + 1;
  const checkStart = Math.max(windowStart, indices[0]);
  const gaps = [];
  for (let k = checkStart; k <= latestIdx; k++) {
    if (!idxSet.has(k)) gaps.push(idxToYm(k));
  }
  let presentInWindow = 0;
  for (let k = windowStart; k <= latestIdx; k++) {
    if (idxSet.has(k)) presentInWindow++;
  }
  const missingCount = Math.max(0, need - presentInWindow);

  const issues = [];
  if (stale) {
    issues.push({
      level: 'red',
      text: `${who}${type}最新月份为 ${latestMonth}，距开标月份（${bidMonth}）超过2个月（相差${monthsDiff}个月），已过期需更新`,
    });
  }
  if (gaps.length) {
    issues.push({
      level: 'red',
      text: `${who}近${need}个月${type}存在断缴/缺月（缺少：${gaps.join('、')}）`,
    });
  } else if (consecutiveMonths < need) {
    issues.push({
      level: 'red',
      text: `${who}${type}仅连续 ${consecutiveMonths} 个月，不足要求的近${need}个月（缺 ${need - consecutiveMonths} 个月）`,
    });
  }

  const ok = issues.length === 0;
  const level = issues.some(i => i.level === 'red') ? 'red' : issues.length ? 'orange' : 'green';
  return {
    ok, stale, monthsDiff, gaps, missingCount, months, latestMonth, bidMonth,
    consecutiveMonths, level, issues,
  };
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

module.exports = { CERT_TYPES, MONTHLY_TYPES, ROLES, COMPANY_KEYS, typeOfText, parseRequirements, virtualItems, pick, applyRole, certDir, monthsIn, checkPersonSocialSecurity };
