// 文件放进来自动分析（2026-12-10 v1.7.1）：从文件名 + 正文/OCR 文字里认出 证件类型/持证人/编号/有效期/月份/查询日期。
// 认不准的地方一律留空并写进 notes，由人在确认框里改，不乱填。
const path = require('path');

const PERSON_TYPES = [
  ['身份证', /居民身份证|公民身份号码|身份证/],
  ['建造师注册证', /建造师/],
  ['安全B证', /安全生产考核|安全生产管理人员|三类人员|[ＢB]证/],
  ['职称', /职称|专业技术(?:资格|职务)|工程师(?:证|资格)/],
  ['学历', /毕业证|学位证|学历|毕业证书/],
  ['公积金', /住房公积金|公积金/],
  ['社保', /社会保险|社保|参保|养老保险/],
  ['劳动合同', /劳动合同/],
];
// 公司级查询/证明（对应「每月更新文件」清单）
const MONTHLY_KEYS = [
  ['信用中国', /信用中国|信用信息报告|公共信用/],
  ['失信', /失信被执行人|执行信息公开/],
  ['重大税收违法', /重大税收违法/],
  ['政府采购', /政府采购网|政府采购严重违法/],
  ['裁判文书', /裁判文书/],
  ['行贿', /行贿犯罪/],
  ['纳税', /纳税证明|完税证明|税收完税/],
];
const pad = n => String(n).padStart(2, '0');
const normDigits = s => String(s || '').replace(/(?<=\d)[\]lI|](?=\d|月)/g, '1').replace(/(?<=年)[\]lI|](?=月)/g, '1');
const ymd = (y, m, d) => (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31) ? `${y}-${pad(m)}-${pad(d)}` : '';

function findExpiry(t) {
  let m = t.match(/(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})日?\s*[-—–至到]+\s*(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})/); // 身份证「2015.01.01-2035.01.01」
  if (m && /身份证|有效期限/.test(t)) return ymd(m[4], m[5], m[6]);
  m = t.match(/(?:有效期(?:至|限|止)?|注册有效期|有效至|截止日期|到期日期?)[:：]?\s*(?:\d{4}[.\-/年]\d{1,2}[.\-/月]\d{1,2}日?\s*[至到-]\s*)?(20\d{2})[.\-/年](\d{1,2})[.\-/月](\d{1,2})/);
  if (m) return ymd(m[1], m[2], m[3]);
  m = t.match(/至\s*(20\d{2})[.\-/年](\d{1,2})[.\-/月](\d{1,2})日?(?:止|有效)/);
  return m ? ymd(m[1], m[2], m[3]) : '';
}
function findMonth(t) {
  const m = t.match(/(?:缴费月份|费款所属期|所属月份|缴费年月|参保月份|缴纳月份|所属期)[:：]?\s*(20\d{2})[年.\-/](\d{1,2})/) || t.match(/(20\d{2})年(\d{1,2})月(?:份)?(?:的)?(?:社保|社会保险|公积金|缴)/);
  return m ? `${m[1]}-${pad(m[2])}` : '';
}
function findDate(t) {
  const m = t.match(/(?:查询(?:日期|时间)|打印(?:日期|时间)|出具(?:日期|时间)|开具日期|生成时间|截图时间)[:：]?\s*(20\d{2})[年.\-/](\d{1,2})[月.\-/](\d{1,2})/);
  if (m) return ymd(m[1], m[2], m[3]);
  const all = [...t.matchAll(/(20\d{2})[年.\-/](\d{1,2})[月.\-/](\d{1,2})/g)].map(x => ymd(x[1], x[2], x[3])).filter(Boolean).sort();
  return all.length ? all[all.length - 1] : '';
}
function findNo(t, type) {
  if (type === '身份证') { const m = t.match(/\d{17}[\dXx]/); return m ? m[0] : ''; }
  const m = t.match(/(?:证书编号|注册编号|资格证号|证号|编号|证书号)[:：]?\s*([A-Za-z0-9一-龥\-]{6,30})/);
  return m ? m[1] : '';
}
function findHolder(t, name, known) {
  const hit = [...known].sort((a, b) => b.length - a.length).find(n => t.includes(n) || name.includes(n));
  if (hit) return { holder: hit, known: true };
  const m = t.match(/(?:姓名|持证人|参保人员|被查询人|被保险人)[:：]?\s*([一-龥·]{2,4})/) || name.match(/^([一-龥]{2,3})[-_—\s、（(]/) || name.match(/[-_—\s、](?:[一-龥]{2,8}[-_—\s、])?([一-龥]{2,3})(?=[-_—\s.（(]|$)/);
  const h = m ? m[1].replace(/性别.*|民族.*/, '') : '';
  return { holder: /^[一-龥·]{2,4}$/.test(h) ? h : '', known: false };
}

// opts: { persons:[{id,name,role}], monthly:[{id,name}], categories:[{name,keys}], mtime:'YYYY-MM-DD', source:'text'|'ocr'|'name' }
function analyze(fileName, rawText, opts = {}) {
  const name = path.basename(fileName).replace(/\.[^.]+$/, '');
  const text = normDigits(String(rawText || '').replace(/　/g, ' '));
  const t = text.replace(/[ \t]+/g, '');
  const s = name + '\n' + t;
  const notes = []; const out = { file: fileName, kind: 'unknown', type: '', holder: '', personId: '', newPerson: false, no: '', expiry: '', month: '', date: '', monthlyId: '', category: '', source: opts.source || 'name', notes };
  if (opts.source === 'name') notes.push('只用了文件名判断（没读到文件里的文字）');
  if (opts.source === 'ocr' && t.length < 20) notes.push('文字识别几乎没读出内容，请核对');
  // 先判断公司级查询截图
  const mk = MONTHLY_KEYS.find(([, re]) => re.test(s));
  const companySocial = /(单位|企业|公司)(?:社保|社会保险|参保)|参保单位/.test(t) && !/参保人员|被保险人|姓名/.test(t);
  const pt = PERSON_TYPES.find(([, re]) => re.test(s));
  const { holder, known } = findHolder(t, name, (opts.persons || []).map(p => p.name));
  if (mk && !(pt && holder && !/信用中国|失信|税收违法|政府采购|裁判文书|行贿|纳税/.test(name))) {
    out.kind = 'monthly'; out.type = mk[0];
    const m = (opts.monthly || []).find(x => x.name.includes(mk[0]));
    out.monthlyId = m ? m.id : ''; if (!m) notes.push(`月更清单里没有「${mk[0]}」对应项`);
    out.date = findDate(t) || findDate(name) || opts.mtime || ''; if (!findDate(t) && !findDate(name)) notes.push('没读到查询日期，先用文件修改日期，请核对'); else if (opts.source === 'ocr') notes.push('日期来自文字识别，请核对');
    return out;
  }
  if (pt && !(pt[0] === '社保' && companySocial)) {
    out.kind = 'person'; out.type = pt[0];
    out.holder = holder; const p = (opts.persons || []).find(x => x.name === holder);
    if (p) out.personId = p.id; else if (holder) { out.newPerson = true; notes.push(`库里没有「${holder}」，将新建人员`); } else notes.push('没认出持证人姓名，请选择/填写');
    out.no = findNo(t, pt[0]);
    out.expiry = (pt[0] === '社保' || pt[0] === '公积金') ? '' : (findExpiry(t) || findExpiry(name));
    if (pt[0] === '社保' || pt[0] === '公积金') { out.month = findMonth(t) || (name.match(/(20\d{2})[-年.](\d{1,2})/) ? name.match(/(20\d{2})[-年.](\d{1,2})/).slice(1).map((x, i) => i ? pad(x) : x).join('-') : ''); if (!out.month) notes.push('没读到所属月份，请填'); }
    else if (!out.expiry && pt[0] !== '学历' && pt[0] !== '身份证') notes.push('没读到有效期，请核对');
    if (opts.source === 'ocr' && (out.expiry || out.month || out.no)) notes.push('日期/编号来自文字识别，请对着原图核对一遍');
    return out;
  }
  if (companySocial || /社保|社会保险/.test(s)) { // 单位社保缴纳证明 → 月更清单
    out.kind = 'monthly'; out.type = '社保'; const m = (opts.monthly || []).find(x => x.name.includes('社保')); out.monthlyId = m ? m.id : '';
    out.date = findDate(t) || findDate(name) || opts.mtime || ''; return out;
  }
  // 其余：公司资料（营业执照、资质、证书…）→ 资料库类别
  const cat = (opts.categories || []).find(c => c.keys.some(k => s.includes(k)));
  out.kind = 'library'; out.category = cat ? cat.name : ''; out.expiry = findExpiry(t) || findExpiry(name);
  if (!cat) notes.push('没认出是哪一类资料，请选择类别');
  return out;
}

module.exports = { analyze, findExpiry, findMonth, findDate, findNo, normDigits };
