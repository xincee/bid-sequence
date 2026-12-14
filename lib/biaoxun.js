// 标讯表导入（如「11月15日江西标讯.xlsx」：房建市政/公路/水利/农业农村/小额/EPC 多个工作表）
const ExcelJS = require('exceljs');
const { parseCnDateIso } = require('./workspace');

const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const ROLE_RE = /施工员|质量员|安全员|专职安全生产管理(人)?员|材料员|资料员|标准员|机械员|劳务员/g;

// 从「备注/人员要求」算社保标签：建造师+技术负责人+几大员；10人=全；+劳动合同「劳」；+公积金「金」
function insuranceLabel(req) {
  const t = String(req || '').replace(/\s/g, '').replace(/[（(][^（）()]*[)）]/g, '');
  if (!/社保|社会保险|五险|四险/.test(t)) return { label: '', people: 0 };
  const allParts = t.split(/[、；;。，,]/);
  const parts = allParts.filter(p => /社保|社会保险|五险|四险/.test(p));
  const extra = allParts.filter(p => !/社保|社会保险|五险|四险/.test(p) && /劳动合同|公积金/.test(p) && !/造价/.test(p));
  let builder = false, tech = false, dayuan = 0; const roles = new Set(); let labor = false, fund = false;
  for (const p of parts) {
    if (/造价师|造价工程师/.test(p) && !/建造师|项目经理|项目负责人|技术负责人|大员|施工员|质量员|安全员/.test(p)) continue;
    const q = p.replace(/造价(工程)?师/g, '');
    if (/建造师|项目经理|项目负责人/.test(q)) builder = true;
    if (/技术负责人/.test(q)) tech = true;
    const m = q.match(/([一二两三四五六七八九十\d])大员/);
    if (m) dayuan = Math.max(dayuan, CN_NUM[m[1]] || +m[1] || 0);
    for (const r of q.match(ROLE_RE) || []) roles.add(r.replace(/专职安全生产管理(人)?员/, '安全员'));
    if (/劳动合同/.test(q)) labor = true;
    if (/公积金|五险一金/.test(q)) fund = true;
  }
  for (const p of extra) { if (/劳动合同/.test(p)) labor = true; if (/公积金/.test(p)) fund = true; }
  // 建造师+技术负责人每个项目都要，不计数；数字=要几大员社保，八大员=全
  const people = Math.max(dayuan, roles.size);
  if (!people && !builder && !tech) return { label: '', people: 0 };
  return { label: (people >= 8 ? '全' : people ? String(people) : '') + '社' + (labor ? '劳' : '') + (fund ? '金' : ''), people, labor, fund };
}

function typeOf(qual, sheet, name) {
  const q = String(qual || '');
  if (/装饰|装修/.test(q) || /装饰|装修/.test(name)) return '装修';
  if (/市政/.test(q)) return '市政';
  if (/建筑|房建/.test(q)) return '房建';
  if (/水利/.test(q) || /水利/.test(sheet)) return '水利';
  if (/公路/.test(q) || /公路/.test(sheet)) return '公路';
  if (/环保|环境/.test(q)) return '环保';
  if (/园林|绿化/.test(name)) return '园林';
  return q.replace(/[一二三四五六七八九十级甲乙丙]+$/, '').slice(0, 4);
}

function placeOf(name, area) {
  const s = String(name || '');
  const c = s.match(/([^\s市省县区镇乡\d（）()]{1,3}?)(县|区)/) || String(area || '').match(/([^\s省]{2,3}?)(县|区|市)/);
  const t = s.match(/(?:县|区|市)([^\s市县区\d（）()]{1,3}?)(镇|乡|街道)/);
  return { county: c ? c[1] : '', town: t ? t[1] : '' };
}

const cellVal = c => {
  const v = c && c.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') { if (v.richText) return v.richText.map(r => r.text).join(''); if (v.text !== undefined) return typeof v.text === 'object' && v.text.richText ? v.text.richText.map(r => r.text).join('') : v.text; if (v.result !== undefined) return v.result; }
  return v;
};
const isRedArgb = a => { if (!a || typeof a !== 'string') return false; const h = a.slice(-6); const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16); return r >= 190 && g <= 90 && b <= 90; };
function isRed(c) {
  if (!c) return false;
  const v = c.value;
  if (v && typeof v === 'object' && v.richText) { const red = v.richText.filter(x => x.font && x.font.color && isRedArgb(x.font.color.argb)).map(x => x.text).join(''); const all = v.richText.map(x => x.text).join(''); return red.replace(/\s/g, '').length >= all.replace(/\s/g, '').length * 0.5 && red.trim() !== ''; }
  return !!(c.font && c.font.color && isRedArgb(c.font.color.argb));
}
const linkOf = c => { const v = c && c.value; if (c && c.hyperlink) return c.hyperlink; if (v && typeof v === 'object' && v.hyperlink) return v.hyperlink; return ''; };
const fmtDate = d => d instanceof Date ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}` : String(d || '');
const fmtTime = v => {
  if (v instanceof Date) return `${String(v.getUTCHours()).padStart(2, '0')}:${String(v.getUTCMinutes()).padStart(2, '0')}`;
  if (typeof v === 'number') { const m = Math.round(v * 24 * 60); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
  const s = String(v || '').trim();
  const m = s.match(/(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/);
  if (m && !/20\d{2}/.test(s)) return `${String(m[1]).padStart(2, '0')}:${String(m[2] || '00').padStart(2, '0')}`;
  return s;
};
function normWan(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  const s = String(v).trim();
  if (!s) return '';
  const m = s.match(/^(?:约|人民币)?\s*[¥￥]?\s*(\d[\d,]*(?:\.\d+)?)\s*(亿元|万元|万|元)?\s*$/);
  if (m) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (!Number.isFinite(n)) return s;
    const u = m[2] || '';
    if (u === '亿元') return String(Math.round(n * 1e4 * 1e6) / 1e6);
    if (u === '元') return String(Math.round((n / 1e4) * 1e6) / 1e6);
    return m[1].replace(/,/g, '');
  }
  return s.replace(/\s*(?:万元|万)(?=\s*$|\s*[（(])/g, '').trim();
}

async function parseBiaoxun(file) {
  const wb = new ExcelJS.Workbook();
  // 去掉图片/批注绘图等无关部分（部分文件里这些部分会让读取出错）
  const PizZip = require('pizzip');
  const zip = new PizZip(require('fs').readFileSync(file));
  for (const n of Object.keys(zip.files)) {
    if (/^xl\/(drawings|media)\//.test(n)) { zip.remove(n); continue; }
    if (n === '[Content_Types].xml') zip.file(n, zip.file(n).asText().replace(/<Override\b[^>]*PartName="\/xl\/drawings\/[^"]*"[^>]*\/>/g, ''));
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(n)) zip.file(n, zip.file(n).asText().replace(/<(drawing|legacyDrawing|legacyDrawingHF|picture)\b[^>]*\/>/g, ''));
    if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(n)) zip.file(n, zip.file(n).asText().replace(/<Relationship\b[^>]*Type="[^"]*\/(drawing|vmlDrawing|image)"[^>]*\/>/g, ''));
  }
  await wb.xlsx.load(zip.generate({ type: 'nodebuffer' }));
  const items = [];
  wb.eachSheet(ws => {
    // 找表头行（含「项目名称」）
    let hr = 0;
    for (let r = 1; r <= Math.min(6, ws.rowCount); r++) {
      const vals = []; ws.getRow(r).eachCell({ includeEmpty: true }, c => vals.push(String(cellVal(c))));
      if (vals.some(v => v.trim() === '项目名称')) { hr = r; break; }
    }
    if (!hr) return;
    const col = {};
    ws.getRow(hr).eachCell({ includeEmpty: false }, (c, i) => {
      const h = String(cellVal(c)).replace(/\s/g, '');
      const key = /^开标日期/.test(h) ? 'date' : /^开标时间/.test(h) ? 'time' : /报名截止/.test(h) ? 'signup' : /项目所属/.test(h) ? 'city' : /开标地区/.test(h) ? 'area'
        : h === '项目名称' ? 'name' : /开标办法|评标办法/.test(h) ? 'method' : /项目金额|控制价|金额/.test(h) ? 'amount' : /资质/.test(h) ? 'qual' : /保证金/.test(h) ? 'deposit'
        : /基本户/.test(h) ? 'basic' : /答辩|陈述/.test(h) ? 'defense' : /^备注|人员/.test(h) ? 'req' : /业绩/.test(h) ? 'perf' : /支付/.test(h) ? 'pay' : h === '工期' ? 'days'
        : /答疑次数/.test(h) ? 'qa' : /文件包/.test(h) ? 'pkg' : /招标文件/.test(h) ? 'doc' : /清单/.test(h) ? 'list' : /答疑文件/.test(h) ? 'qadoc' : null;
      if (key && !col[key]) col[key] = i;
    });
    if (!col.name) return;
    let section = '';
    for (let r = hr + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const first = cellVal(row.getCell(1));
      const name = String(cellVal(row.getCell(col.name)) || '').trim();
      if (typeof first === 'string' && /今日新增|今日变动|所有项目/.test(first) && !name) { section = first.trim(); continue; }
      if (!name) continue;
      const g = k => col[k] ? cellVal(row.getCell(col[k])) : '';
      const L = k => col[k] ? linkOf(row.getCell(col[k])) : '';
      const status = typeof first === 'string' ? first.trim() : '';
      const req = String(g('req') || '');
      const ins = insuranceLabel(req);
      const qual = String(g('qual') || '');
      const pl = placeOf(name, g('area') || g('city'));
      const rawDate = g('date');
      const date = rawDate instanceof Date ? fmtDate(rawDate) : parseCnDateIso(rawDate);
      const rawSignup = g('signup');
      const signup = rawSignup instanceof Date ? fmtDate(rawSignup) : (parseCnDateIso(rawSignup) || String(rawSignup || ''));
      items.push({
        id: ws.name + '#' + r, sheet: ws.name, section, status: status === '告' ? '公告' : status === '流标' ? '流标' : '',
        date, time: fmtTime(g('time')), signup, city: String(g('city') || ''), area: String(g('area') || ''),
        name, method: String(g('method') || ''), amount: normWan(g('amount')), qual, deposit: normWan(g('deposit')), basic: String(g('basic') || ''),
        defense: String(g('defense') || ''), req, perf: String(g('perf') || ''), days: g('days'),
        links: { 包: L('pkg'), 招: L('doc'), 清: L('list'), 答: L('qadoc'), 告: status === '告' ? linkOf(row.getCell(1)) : '' },
        marked: isRed(row.getCell(col.name)),
        county: pl.county, town: pl.town, type: typeOf(qual, ws.name, name), insurance: ins.label, people: ins.people,
      });
    }
  });
  // 同名项目（新增/变动/汇总里重复出现）只留第一条
  const seen = new Set();
  return items.filter(it => { const k = it.sheet + '|' + it.name + '|' + it.date; if (seen.has(k)) return false; seen.add(k); return true; });
}

module.exports = { parseBiaoxun, insuranceLabel, normWan };
