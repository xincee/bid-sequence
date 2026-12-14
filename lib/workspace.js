// 数据存储、资料库扫描与匹配、项目文件夹生成、要求清单导出
const fs = require('fs');
const path = require('path');

const DEFAULT_CATEGORIES = [
  { name: '01 营业执照', keys: ['营业执照', '法人资格', '独立法人', '企业法人'] },
  { name: '02 资质证书', keys: ['资质', '资质证书', '施工总承包', '专业承包'] },
  { name: '03 安全生产许可证', keys: ['安全生产许可证'] },
  { name: '04 体系认证', keys: ['ISO', '质量管理体系', '环境管理体系', '职业健康', '认证证书'] },
  { name: '05 信用查询截图', keys: ['信用中国', '失信', '重大税收违法', '严重违法失信', '中国政府采购网', '裁判文书', '行贿'] },
  { name: '06 财务报表', keys: ['财务', '审计报告', '财务报表', '资产负债'] },
  { name: '07 纳税与社保', keys: ['纳税', '税收', '社保', '社会保险', '社会保障'] },
  { name: '08 业绩', keys: ['业绩', '类似项目', '中标通知书', '合同协议', '竣工验收'] },
  { name: '09 人员证书', keys: ['项目经理', '项目负责人', '建造师', '安全生产考核', '安全员', '技术负责人', '职称', '注册', '三类人员', '人员'] },
  { name: '10 法人与授权', keys: ['法定代表人', '授权委托', '身份证'] },
  { name: '11 荣誉与其他', keys: ['荣誉', '奖项', '获奖', '专利', '软件著作权'] },
];

const MATERIAL_EXT = ['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp', '.pdf', '.docx'];

class Store {
  constructor(file) { this.file = file; this.data = null; }
  load(defaults) {
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    this.data = deepMerge(defaults, this.data);
    return this.data;
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

function deepMerge(def, cur) {
  if (Array.isArray(def)) return Array.isArray(cur) ? cur : def;
  if (def && typeof def === 'object') {
    const out = { ...def };
    for (const k of Object.keys(cur || {})) out[k] = (k in def) ? deepMerge(def[k], cur[k]) : cur[k];
    return out;
  }
  return cur === undefined ? def : cur;
}

function ensureLibrary(dir, categories) {
  fs.mkdirSync(dir, { recursive: true });
  for (const c of categories) fs.mkdirSync(path.join(dir, c.name), { recursive: true });
  const readme = path.join(dir, '使用说明.txt');
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(readme, [
      '资料库使用说明',
      '1. 把资料直接放进对应类别文件夹（图片 / PDF / Word .docx）。',
      '2. 一份资料有多页图片时，可在类别下新建一个子文件夹，把这几页放进去，会当成一份资料、按文件名顺序排列。',
      '3. 文件名尽量写清楚，例如「二级建造师-张三-有效期至2027-05-31.pdf」，软件会根据文件名匹配招标要求并识别有效期。',
      '4. 也可以在软件「资料库」页面给每份资料填写有效期和关键词。',
    ].join('\r\n'), 'utf8');
  }
}

function listFilesSorted(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => !d.name.startsWith('.') && !d.name.startsWith('~$'))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
}

function scanLibrary(dir, categories, meta = {}) {
  const items = [];
  const cats = listFilesSorted(dir).filter(d => d.isDirectory()).map(d => d.name);
  for (const cat of cats) {
    const cdir = path.join(dir, cat);
    for (const ent of listFilesSorted(cdir)) {
      const full = path.join(cdir, ent.name);
      let files = [];
      if (ent.isDirectory()) {
        files = listFilesSorted(full).filter(d => d.isFile() && MATERIAL_EXT.includes(path.extname(d.name).toLowerCase())).map(d => path.join(full, d.name));
        if (!files.length) continue;
      } else if (MATERIAL_EXT.includes(path.extname(ent.name).toLowerCase())) {
        files = [full];
      } else continue;
      const rel = path.relative(dir, full).split(path.sep).join('/');
      const m = meta[rel] || {};
      const name = (ent.isDirectory() ? ent.name : ent.name.replace(/\.[^.]+$/, '')).replace(/[-_\s（(]*(有效期至|有效期|到期)\s*[:：]?\s*20\d{2}[年.\-/]\d{1,2}[月.\-/]\d{1,2}日?[)）]?/, '').trim() || ent.name;
      const expiry = m.expiry || expiryFromName(ent.name);
      items.push({ id: rel, category: cat, name, files, expiry, tags: m.tags || '', status: expiryStatus(expiry) });
    }
  }
  return items;
}

function expiryFromName(name) {
  const m = name.match(/(?:有效期至|有效期|至|到期)\s*[:：]?\s*(20\d{2})[年.\-/](\d{1,2})[月.\-/](\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

function expiryStatus(expiry) {
  if (!expiry) return 'none';
  const d = new Date(expiry + 'T23:59:59');
  if (isNaN(d)) return 'none';
  const days = Math.floor((d - Date.now()) / 86400000);
  if (days < 0) return 'expired';
  if (days <= 60) return 'soon';
  return 'ok';
}

// 根据招标要求文本匹配资料
function matchLibrary(items, reqText, categories) {
  const text = (reqText || '').replace(/\s/g, '');
  const catKeys = Object.fromEntries(categories.map(c => [c.name, c.keys]));
  const res = [];
  for (const it of items) {
    const reasons = [];
    const keys = catKeys[it.category] || [];
    for (const k of keys) if (text.includes(k.replace(/\s/g, ''))) { reasons.push('要求提到「' + k + '」'); break; }
    const tokens = (it.name + ' ' + (it.tags || '')).split(/[\s\-_、，,（）()【】\[\]]+/).filter(t => t.length >= 2 && !/^\d+$/.test(t) && !/有效期|副本|正本|扫描件|复印件/.test(t));
    for (const t of tokens) if (text.includes(t)) { reasons.push('资料名「' + t + '」出现在要求中'); break; }
    res.push({ id: it.id, selected: reasons.length > 0, reasons });
  }
  return res;
}

// ---- 项目文件夹 ----
function sanitizeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
}

function shortProjectName(name) {
  return String(name || '')
    .replace(/[（(]\s*(项目|招标|采购)?编号[^)）]*[)）]/g, '')
    .replace(/(招标公告|招标文件|采购公告|竞争性(谈判|磋商)文件|询价文件|公开招标)$/g, '')
    .trim();
}

function parseCnDate(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : new Date(val.getTime());
  if (typeof val === 'object') {
    for (const k of ['iso', 'value', 'text']) {
      if (val[k] !== undefined && val[k] !== null && val[k] !== '') {
        const d = parseCnDate(val[k]);
        if (d) return d;
      }
    }
    if (Array.isArray(val.richText)) return parseCnDate(val.richText.map(r => r.text).join(''));
    return null;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    if (Math.abs(val) >= 1e11) {
      const d = new Date(val);
      return isNaN(d.getTime()) ? null : d;
    }
    if (val >= 1e9 && val < 1e11) {
      const d = new Date(val * 1000);
      return isNaN(d.getTime()) ? null : d;
    }
    if (Number.isInteger(val) && val >= 19000101 && val <= 20991231) return parseCnDate(String(val));
    return null;
  }
  const s = String(val).trim();
  if (!s) return null;
  if (/^\d{13}$/.test(s)) {
    const d = new Date(Number(s));
    return isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{10}$/.test(s)) {
    const d = new Date(Number(s) * 1000);
    return isNaN(d.getTime()) ? null : d;
  }
  if (/^(19|20)\d{6}$/.test(s)) {
    const y = +s.slice(0, 4), mo = +s.slice(4, 6), day = +s.slice(6, 8);
    const dt = new Date(y, mo - 1, day);
    return (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === day) ? dt : null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  const m = s.match(/(?<!\d)(19\d{2}|20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?(?:[\sT,，]*(上午|下午|晚上)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?(?:\s*[:：分]\s*(\d{1,2}))?分?)?/);
  if (!m) return null;
  const y = parseInt(m[1], 10), mo = parseInt(m[2], 10), day = parseInt(m[3], 10);
  let h = m[5] ? parseInt(m[5], 10) : 0;
  const mi = m[6] ? parseInt(m[6], 10) : 0;
  const sec = m[7] ? parseInt(m[7], 10) : 0;
  if (m[4] && /下午|晚上/.test(m[4]) && h < 12) h += 12;
  if (mo < 1 || mo > 12 || day < 1 || day > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) return null;
  const dt = new Date(y, mo - 1, day, h, mi, sec);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== day) return null;
  return dt;
}

function parseCnDateIso(val) {
  const d = parseCnDate(val);
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toRelPath(baseDir, absPath) {
  if (!absPath) return '';
  const raw = String(absPath);
  if (!baseDir) return raw;
  if (!path.isAbsolute(raw)) return raw.replace(/\\/g, '/');
  const base = path.resolve(baseDir);
  const target = path.resolve(raw);
  const rel = path.relative(base, target);
  if (!rel) return '.';
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return raw;
  return rel.split(path.sep).join('/');
}

function resolveRelPath(baseDir, p) {
  if (!p) return '';
  const raw = String(p);
  if (path.isAbsolute(raw)) return path.normalize(raw);
  if (!baseDir) return path.normalize(raw);
  return path.resolve(baseDir, raw);
}

function folderName(format, fields, dateStr) {
  const d = dateStr ? (parseCnDate(dateStr) || new Date(String(dateStr).replace(' ', 'T'))) : new Date();
  const ok = !isNaN(d);
  const M = ok ? d.getMonth() + 1 : '';
  const D = ok ? d.getDate() : '';
  const map = {
    '月': M, '日': D, '月日': ok ? `${M}.${D}` : '', '年': ok ? d.getFullYear() : '',
    'MM': ok ? String(M).padStart(2, '0') : '', 'DD': ok ? String(D).padStart(2, '0') : '',
    '项目名称': shortProjectName(fields['项目名称']), '项目编号': fields['项目编号'] || '', '招标人': fields['招标人'] || '', '标段': fields['标段'] || '',
    '县': fields['县'] || '', '镇': fields['镇'] || '', '类型': fields['类型'] || '', '负责人': fields['负责人'] || fields['项目经理'] || '', '社保': fields['社保'] || '',
  };
  const out = format.replace(/\{([^}]+)\}/g, (all, k) => (k in map ? map[k] : (fields[k] || '')));
  return sanitizeName(out);
}

function createProjectFolder(root, name, subfolders) {
  let dir = path.join(root, name);
  if (fs.existsSync(dir)) {
    let i = 2;
    while (fs.existsSync(`${dir}(${i})`)) i++;
    dir = `${dir}(${i})`;
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const s of subfolders) if (s.trim()) fs.mkdirSync(path.join(dir, sanitizeName(s)), { recursive: true });
  return dir;
}

function copyInto(files, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const out = [];
  for (const f of files) {
    let dest = path.join(destDir, path.basename(f));
    if (path.resolve(dest) === path.resolve(f)) { out.push(dest); continue; }
    if (fs.existsSync(dest)) {
      const ext = path.extname(dest); const base = dest.slice(0, -ext.length || undefined);
      let i = 2; while (fs.existsSync(`${base}(${i})${ext}`)) i++;
      dest = `${base}(${i})${ext}`;
    }
    fs.copyFileSync(f, dest); out.push(dest);
  }
  return out;
}

// 从 Word/文本里读出多个标的名（一行一个）
function namesFromText(text) {
  return text.split('\n').map(l => l.replace(/^[\s\d一二三四五六七八九十、.．)）(（]+/, '').trim())
    .filter(l => l.length >= 4 && l.length <= 100 && !/^(序号|项目名称|标的名称|名称)$/.test(l));
}

// ---- 要求清单导出 Excel ----
async function exportRequirements(dest, project) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('项目信息');
  ws.columns = [{ header: '项目', width: 18 }, { header: '内容', width: 70 }, { header: '来源/备注', width: 50 }];
  for (const [k, v] of Object.entries(project.fields || {})) {
    const row = ws.addRow([k, v.iso || v.value, v.clarified ? `澄清变更（${v.from}），原：${v.old || '无'}` : (v.source || '')]);
    if (v.clarified) row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }; });
  }
  const ws2 = wb.addWorksheet('要求核对清单');
  ws2.columns = [{ header: '类别', width: 18 }, { header: '要求原文', width: 90 }, { header: '是否满足', width: 12 }, { header: '对应资料/负责人', width: 30 }];
  for (const [cat, lines] of Object.entries(project.sections || {})) {
    for (const l of lines) {
      const row = ws2.addRow([cat, l, '', '']);
      row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
      if (/★|否决|无效/.test(l)) row.getCell(2).font = { color: { argb: 'FFC00000' }, bold: true };
    }
  }
  if (project.changes && project.changes.length) {
    const ws3 = wb.addWorksheet('澄清变更');
    ws3.columns = [{ header: '来源文件', width: 30 }, { header: '变更内容', width: 100 }];
    for (const c of project.changes) { const r = ws3.addRow([c.from, c.text]); r.getCell(2).alignment = { wrapText: true }; }
  }
  [ws, ws2].forEach(s => { s.getRow(1).font = { bold: true }; s.views = [{ state: 'frozen', ySplit: 1 }]; });
  await wb.xlsx.writeFile(dest);
  return dest;
}

module.exports = {
  Store, DEFAULT_CATEGORIES, ensureLibrary, scanLibrary, matchLibrary, expiryStatus,
  folderName, createProjectFolder, copyInto, namesFromText, exportRequirements, sanitizeName, shortProjectName,
  parseCnDate, parseCnDateIso, toRelPath, resolveRelPath,
};
