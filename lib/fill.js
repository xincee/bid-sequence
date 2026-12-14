// Word/Excel 模板自动填充
// 支持：{{字段}}、（字段）/【字段】、「字段：______」横线、「字段：」后带下划线的空格、
//       表格中「字段」格右侧空格、「____年____月____日」日期。尽量保留原格式（只改文字，不动样式）。
const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');

// 模板里可能出现的写法 → 数据字段
const FILL_ALIASES = {
  '项目名称': ['项目名称', '招标项目名称', '采购项目名称', '工程名称', '工程项目名称', '建设项目名称', '项目名称及标段'],
  '项目编号': ['项目编号', '招标编号', '采购编号', '招标项目编号', '采购项目编号', '项目代码'],
  '标段': ['标段', '标段名称', '标段（包）', '包号', '包件'],
  '招标人': ['招标人', '招标人名称', '招标单位', '招标单位名称', '采购人', '采购人名称', '建设单位'],
  '标段编号': ['标段编号', '标段编码'],
  '招标代理': ['招标代理机构', '采购代理机构', '代理机构'],
  '项目地点': ['建设地点', '项目地点', '实施地点', '工程详细地址', '工程地址'],
  '工期': ['工期', '计划工期', '服务期', '服务期限', '交货期'],
  '质量标准': ['质量标准', '质量要求', '工程质量'],
  '最高限价': ['最高投标限价', '招标控制价', '最高限价', '预算金额'],
  '投标保证金': ['投标保证金', '保证金金额'],
  '开标时间': ['开标时间'],
  '投标截止时间': ['投标截止时间'],
  '投标人名称': ['投标人名称', '投标人', '供应商名称', '供应商', '投标单位', '投标单位名称', '单位名称', '公司名称', '企业名称', '投标人全称', '施工单位'],
  '统一社会信用代码': ['统一社会信用代码', '社会信用代码', '信用代码'],
  '法定代表人': ['法定代表人', '法定代表人姓名', '法人代表', '单位负责人'],
  '法定代表人身份证号': ['法定代表人身份证号', '法定代表人身份证号码'],
  '授权代表': ['授权委托人', '委托代理人', '被授权人', '授权代表', '委托代理人姓名', '投标代表'],
  '授权代表身份证号': ['委托代理人身份证号', '授权代表身份证号', '被授权人身份证号码', '委托代理人身份证号码'],
  '授权代表电话': ['委托代理人电话', '授权代表电话', '手机'],
  '地址': ['地址', '注册地址', '通讯地址', '单位地址', '联系地址', '详细地址'],
  '邮政编码': ['邮政编码', '邮编'],
  '电话': ['联系电话', '电话', '办公电话'],
  '传真': ['传真'],
  '电子邮箱': ['电子邮箱', '邮箱', 'E-mail', 'Email'],
  '开户银行': ['开户银行', '开户行', '基本账户开户银行'],
  '银行账号': ['银行账号', '账号', '基本账户账号'],
  '注册资本': ['注册资本', '注册资金'],
  '成立日期': ['成立日期', '成立时间'],
  '经营范围': ['经营范围'],
  '资质等级': ['资质等级', '资质证书等级'],
  '项目经理': ['项目经理', '项目负责人'],
  '投标报价': ['投标报价', '投标总价', '投标总报价'],
  '投标报价大写': ['投标报价大写', '投标总价大写', '大写金额'],
  '投标日期': ['投标日期', '日期'],
};

function buildLabelIndex(values) {
  const list = [];
  for (const [key, aliases] of Object.entries(FILL_ALIASES)) {
    const v = values[key];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    for (const a of aliases) list.push({ label: a, key, value: String(v) });
  }
  // 自定义字段：名字本身就是标签
  for (const [k, v] of Object.entries(values)) {
    if (FILL_ALIASES[k] || v === undefined || v === null || String(v).trim() === '') continue;
    list.push({ label: k, key: k, value: String(v) });
  }
  return list.sort((a, b) => b.label.length - a.label.length);
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xmlUnesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const xmlEsc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DATE_RE = /\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/;
// 这些日期是证照/企业信息，不是落款日期，换日期时不能动（「成立时间：2017年06月29日」曾被改成投标日期，2026-11-25）
// 用法：取日期前面 10 个字测试
const DATE_KEEP = /(成立|注册|组建|发证|签发|核准|颁发|出生|有效期|经营期限|营业期限|开工|竣工|简历)[^。；;\r\n]{0,6}$/;

// 旧 → 新：只换真正变了的那段（数字整体换，不拆半个数），前后相同的字原样保留，
// 这样「45（日历天）」→「30（日历天）」只改「45」，「（日历天）」不会跟着带上下划线（2026-11-25）
function narrowDiff(a, b) {
  a = String(a); b = String(b);
  const max = Math.min(a.length, b.length);
  let p = 0; while (p < max && a[p] === b[p]) p++;
  let s = 0; while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const num = c => /[\d.,，]/.test(c || '');
  while (p > 0 && num(a[p - 1]) && (num(a[p]) || num(b[p]))) p--;
  while (s > 0 && num(a[a.length - s]) && (num(a[a.length - s - 1]) || num(b[b.length - s - 1]))) s--;
  if (p + s >= a.length) { if (s > 0) s--; else if (p > 0) p--; } // 旧文字里没有可换的字（纯插入）：带上一个相邻字
  return { left: p, right: s, mid: b.slice(p, b.length - s) };
}
function cnDate(s) {
  const m = String(s || '').match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return null;
  return { y: m[1], m: String(+m[2]), d: String(+m[3]) };
}

// ---- 段落内文字节点映射 ----
const P_RE = /<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?<\/w:p>/g;
const R_RE = /<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g;
const T_RE = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;

function segmentsOf(pxml) {
  const segs = []; let m;
  R_RE.lastIndex = 0;
  while ((m = R_RE.exec(pxml))) {
    const run = m[0]; const runStart = m.index;
    const rPr = (run.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
    const ul = /<w:u\s+w:val="(?!none)[^"]*"/.test(rPr);
    let t; T_RE.lastIndex = 0;
    while ((t = T_RE.exec(run))) {
      const openLen = t[0].indexOf('>') + 1;
      const s = runStart + t.index + openLen;
      segs.push({ s, e: s + t[1].length, text: xmlUnesc(t[1]), ul, rPr });
    }
  }
  return segs;
}

function fillParagraph(pxml, labels, values, stats, opts = {}) {
  const segs = segmentsOf(pxml);
  if (!segs.length) return pxml;
  let joined = ''; const owner = []; // 每个字符属于哪个段
  segs.forEach((sg, i) => { for (let k = 0; k < sg.text.length; k++) owner.push(i); joined += sg.text; });
  const ops = []; // {start,end,text,key}
  const taken = new Array(joined.length).fill(false);
  const addOp = (start, end, text, key, claimS = start, claimE = end) => {
    for (let i = claimS; i < claimE; i++) if (taken[i]) return;
    for (let i = claimS; i < claimE; i++) taken[i] = true;
    ops.push({ start, end, text, key });
  };
  let m;
  // 0) 旧 → 新 替换（套用旧文件）
  for (const pr of opts.pairs || []) {
    if (!pr.old || pr.new === undefined || pr.new === null) continue;
    const re = new RegExp(esc(String(pr.old).trim()).replace(/(\\s|\s)+/g, '\\s*'), 'g');
    while ((m = re.exec(joined))) {
      if (!m[0]) { re.lastIndex++; continue; }
      const key = '替换:' + (pr.key || pr.old.slice(0, 10)); const nv = String(pr.new);
      // 日期整段换（下面会把「年月日」的下划线去掉）；其他只换变了的字，整段仍占住，避免短的旧值在里面再被换
      if (pr.key === '日期' || DATE_RE.test(nv)) { if (!DATE_KEEP.test(joined.slice(Math.max(0, m.index - 10), m.index))) addOp(m.index, m.index + m[0].length, nv, key); continue; }
      const d = narrowDiff(m[0], nv);
      addOp(m.index + d.left, m.index + m[0].length - d.right, d.mid, key, m.index, m.index + m[0].length);
    }
  }
  // 1) {{字段}}
  const reCurly = /\{\{\s*([^{}]+?)\s*\}\}/g;
  while ((m = reCurly.exec(joined))) {
    const name = m[1];
    const hit = values[name] !== undefined && String(values[name]).trim() !== '' ? { key: name, value: String(values[name]) } : labels.find(l => l.label === name);
    if (hit) addOp(m.index, m.index + m[0].length, hit.value, hit.key);
    else stats.unfilled.add(name);
  }
  // 套用旧文件时也填空白（opts.blankKeys：只填这几项的横线/空格/（字段），2026-12-01 空白承诺书）
  if (opts.placeholdersOnly && !opts.blankKeys) return applyOps();
  const allow = k => !opts.blankKeys || opts.blankKeys.includes(k);
  // 套用旧文件时「（招标单位）」前面已经写了名称（「江西省于都中学(招标单位 )：」）就不是空白，不能再填一遍；
  // 只有前面是横线/空格、或段首才算空白（2026-12-01 回归发现）
  // 但「参加（招标单位）（工程项目名称）的答辩」前面是普通字，仍是空白：只有前面紧挨着像已填好的名称时才跳过
  const isBlankSlot = (mm, key) => {
    if (!opts.blankKeys || /^(_{2,}|[ \u00a0\u3000]{2,})/.test(mm[0])) return true;
    const tail = joined.slice(0, mm.index).replace(/\s+$/, '');
    if (!tail) return true;
    if (/\}\}$/.test(tail)) return false; // 「{{招标单位}}（招标单位）：」前面已有占位符，会被填上
    if (key === '法定代表人') return !/本人[\u4e00-\u9fa5]{2,4}$/.test(tail);
    // 只有前面是「致」「参加」「系」「鉴于」「对」、标点或另一个（字段）时才是待填空白；
    // 「项目建设单位(招标人)对履约保函…」这种括号是解释说明，不能填（2026-12-01 回归发现）
    return /(致|参加了?|参与了?|你方|贵方|贵单位|你单位|建设的|系|鉴于|对|在|就|关于|为|[:：，,。；;、“"（(）)\t])$/.test(tail);
  };
  const trimSuffix = (val, after) => {
    for (let k = Math.min(4, val.length - 1); k >= 1; k--) {
      const suf = val.slice(-k);
      if (!/\d/.test(suf) && after.startsWith(suf)) return val.slice(0, -k);
    }
    return val;
  };
  const spaced = lab => lab.split('').map(esc).join('\\s*'); // 「投  标  人」这类字间空格
  const SEAL = /^[（(]\s*(盖|签|加盖|单位章|章|公章|印章)/;
  // 2) （字段）【字段】[字段]：连同前面的空白一起替换
  for (const l of labels) {
    const re = new RegExp('(?:_{2,}|[ \\u00a0]{2,})?[（(【\\[]\\s*' + esc(l.label) + '\\s*[)）】\\]]', 'g');
    while ((m = re.exec(joined))) { if (!isBlankSlot(m, l.key)) continue; addOp(m.index, m.index + m[0].length, trimSuffix(l.value, joined.slice(m.index + m[0].length)), l.key); }
  }
  // 3) 字段：______ / 字段：  (下划线空格) / 字段：     （盖章）
  for (const l of labels) {
    const re = new RegExp('(^|[^\\u4e00-\\u9fa5A-Za-z])' + spaced(l.label) + '\\s*[:：]?(\\s*_{2,}[\\s_]*|\\s{2,})', 'g');
    while ((m = re.exec(joined))) {
      const blankStart = m.index + m[0].length - m[2].length;
      const blankEnd = blankStart + m[2].length;
      const blank = m[2];
      const after = joined.slice(blankEnd);
      // 「日期：____年____月____日」是日期空格，交给下面第4步按年/月/日分别填，这里不填
      if (/^\s*年[\s_]*月[\s_]*日/.test(after)) continue;
      const val = trimSuffix(l.value, after);
      // 套用旧文件：空白后面紧跟着已经写好的文字（「投标单位：  江西九坊建设有限公司  （章）」带下划线），不是空白（2026-12-01）
      if (opts.blankKeys && after.trim() !== '' && !SEAL.test(after) && !/^[一-龥]{1,8}\s*[:：]/.test(after) && !/^[\s_]*$/.test(after.slice(0, 2))) continue;
      if (/_/.test(blank)) {
        addOp(blankStart, blankEnd, ' ' + val + ' ', l.key);
      } else {
        // 纯空格：必须是带下划线的空格，或后面紧跟（盖章/签字），或段尾，或后面紧跟下一个「xx：」
        const ulAll = [...Array(blankEnd - blankStart).keys()].every(k => segs[owner[blankStart + k]].ul);
        const hasColon = /[:：]/.test(joined.slice(m.index, blankStart));
        if (ulAll || (hasColon && (SEAL.test(after) || after.trim() === '' || /^[一-龥]{1,8}\s*[:：]/.test(after)))) {
          addOp(blankStart, blankEnd, ulAll ? ' ' + val + ' ' : val + ' ', l.key);
        }
      }
    }
  }
  // 3a) 「字段：XX」「字段：×××」占位
  for (const l of labels) {
    const re = new RegExp('(^|[^\\u4e00-\\u9fa5A-Za-z])' + spaced(l.label) + '\\s*[:：]\\s*(XX+|xx+|×{2,}|\\*{3,}|○{2,})', 'g');
    while ((m = re.exec(joined))) addOp(m.index + m[0].length - m[2].length, m.index + m[0].length, l.value, l.key);
  }
  if (values['项目名称']) {
    const re = /(参与|参加)(XX+|xx+|×{2,})(?=项目|工程)/g;
    while ((m = re.exec(joined))) addOp(m.index + m[1].length, m.index + m[0].length, trimSuffix(String(values['项目名称']), joined.slice(m.index + m[0].length)), '项目名称');
  }
  // 3b) 空白后面紧跟固定说法：「        工程的招标信息」→项目名称；「系        的法定代表人」→投标人名称
  const ctx = [
    // 「投 标」字间可能有空格（赣州承诺书「工程施工投 标」，2026-12-01）
    { re: /(_{3,}|[  　]{3,})(?=工\s*程\s*(施\s*工)?\s*(的)?\s*(招\s*标|投\s*标|项\s*目))/g, key: '项目名称' },
    // 「参加贵单位（建设的）_____投标/招标」：空白后直接是投标、招标
    { re: /(?<=(?:参加|参与)了?\s*(?:贵单位|贵方|你单位|你方)(?:建设)?的?\s*)(_{3,}|[  　]{3,})(?=(?:项\s*目)?\s*(?:的)?\s*(?:招\s*标|投\s*标))/g, key: '项目名称' },
    { re: /(_{3,}|[  　]{3,})(?=的法定代表人)/g, key: '投标人名称' },
    // 「本人____（姓名）系____（投标人名称）的法定代表人」
    { re: /(?:_{2,}|[  　]{2,})?[（(]\s*姓\s*名\s*[)）](?=\s*系)/g, key: '法定代表人' },
  ];
  for (const c of ctx) {
    const v = values[c.key]; if (!v || !allow(c.key)) continue;
    while ((m = c.re.exec(joined))) { if (c.key === '法定代表人' && !isBlankSlot(m, c.key)) continue; addOp(m.index, m.index + m[0].length, trimSuffix(String(v), joined.slice(m.index + m[0].length)), c.key); }
  }
  // 4) ____年___月___日 / 落款「年   月   日」
  const dt = allow('投标日期') ? cnDate(values['投标日期']) : null;
  if (dt && !/期限|有效期|自.{0,20}至/.test(joined)) {
    const reD = /(_{2,}|\s{3,})?\s*年\s*(_{1,}|\s{2,})\s*月\s*(_{1,}|\s{2,})\s*日/g;
    const xd = /^\s*[XxＸ]年[XxＸ]月[XxＸ]日\s*$/.exec(joined);
    if (xd) addOp(0, joined.length, `${dt.y}年${dt.m}月${dt.d}日`, '投标日期');
    const onlyDate = /^[\s_]*年[\s_]*月[\s_]*日[\s_]*$/.test(joined.replace(/^(日\s*期|签署日期|时间)\s*[:：]/, ''));
    while ((m = reD.exec(joined))) {
      if (m[1] === undefined && !onlyDate) continue;
      const isBlank = /_/.test(m[0]) || onlyDate || [...Array(m[0].length).keys()].every(k => segs[owner[m.index + k]].ul || !/\s/.test(joined[m.index + k]));
      if (isBlank) addOp(m.index, m.index + m[0].length, `${dt.y}年${dt.m}月${dt.d}日`, '投标日期');
    }
  }
  return applyOps();

  function applyOps() {
  if (!ops.length) return pxml;
    // 计算每段新文字
    const newText = segs.map(s => s.text.split(''));
    ops.sort((a, b) => b.start - a.start);
    for (const op of ops) {
      const first = owner[op.start];
      for (let i = op.start; i < op.end; i++) {
        const si = owner[i]; const local = i - segs.slice(0, si).reduce((n, s) => n + s.text.length, 0);
        newText[si][local] = (i === op.start) ? op.text : '';
      }
      stats.filled[op.key] = (stats.filled[op.key] || 0) + 1;
      void first;
    }
    // 日期：只给数字加下划线 —— 新日期落在带下划线的段里时，把「年/月/日」拆成不带下划线的小段
    const dateSeg = new Set(ops.filter(op => DATE_RE.test(op.text)).map(op => owner[op.start]));
    let out = pxml;
    for (let i = segs.length - 1; i >= 0; i--) {
      const txt = newText[i].join('');
      if (txt === segs[i].text) continue;
      let body = xmlEsc(txt);
      if (dateSeg.has(i) && segs[i].ul && /[年月日]/.test(txt)) {
        const rPr = segs[i].rPr || '';
        const plain = rPr.replace(/<w:u\b[^>]*\/>/g, '').replace(/<w:u\b[^>]*>[\s\S]*?<\/w:u>/g, '');
        body = txt.split(/([年月日])/).map(part => /^[年月日]$/.test(part)
          ? `</w:t></w:r><w:r>${plain}<w:t xml:space="preserve">${part}</w:t></w:r><w:r>${rPr}<w:t xml:space="preserve">`
          : xmlEsc(part)).join('');
      }
      out = out.slice(0, segs[i].s) + body + out.slice(segs[i].e);
    }
    // 确保保留空格
    out = out.replace(/<w:t>/g, '<w:t xml:space="preserve">');
    return out;
  }
}

// ---- 表格：「标签」格 → 右侧空格 ----
const TR_RE = /<w:tr(?:\s[^>]*)?>(?:(?!<w:tr[\s>])[\s\S])*?<\/w:tr>/g;
const TC_RE = /<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g;
function cellText(tc) { let s = ''; let m; T_RE.lastIndex = 0; while ((m = T_RE.exec(tc))) s += xmlUnesc(m[1]); return s; }

function fillTables(xml, labels, stats) {
  return xml.replace(TR_RE, tr => {
    const cells = []; let m; TC_RE.lastIndex = 0;
    while ((m = TC_RE.exec(tr))) cells.push({ xml: m[0], idx: m.index });
    if (cells.length < 2) return tr;
    const repl = new Map();
    for (let i = 0; i < cells.length - 1; i++) {
      const lab = cellText(cells[i].xml).replace(/[\s:：*★]/g, '');
      if (!lab) continue;
      const hit = labels.find(l => l.label.replace(/\s/g, '') === lab);
      if (!hit) continue;
      const next = cells[i + 1];
      const nt = cellText(next.xml).trim();
      const hint = /^(请?填写|请?填)[一-龥]{0,10}$/.test(nt); // 「填写建设地点」这种提示字当空格（2026-12-01）
      if ((nt !== '' && !hint) || repl.has(i + 1)) continue;
      if (hint) next.xml = next.xml.replace(/(<w:t(?:\s[^>]*)?>)[^<]*(<\/w:t>)/g, '$1$2');
      const rPr = (cells[i].xml.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0].replace(/<w:b\/>|<w:bCs\/>/g, '');
      const run = `<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(hit.value)}</w:t></w:r>`;
      const pos = next.xml.lastIndexOf('</w:p>');
      let nx;
      if (pos >= 0) nx = next.xml.slice(0, pos) + run + next.xml.slice(pos);
      else if (/<w:p\/>/.test(next.xml)) nx = next.xml.replace(/<w:p\/>/, '<w:p>' + run + '</w:p>');
      else continue;
      repl.set(i + 1, nx);
      stats.filled[hit.key] = (stats.filled[hit.key] || 0) + 1;
    }
    if (!repl.size) return tr;
    let out = tr;
    for (const i of [...repl.keys()].sort((a, b) => b - a)) {
      out = out.slice(0, cells[i].idx) + repl.get(i) + out.slice(cells[i].idx + cells[i].xml.length);
    }
    return out;
  });
}

function fillDocx(src, dest, values, opts = {}) {
  const zip = new PizZip(fs.readFileSync(src));
  // 套用旧文件时：法定代表人只填「本人（姓名）系」，不往「法定代表人：____（签字）」这类签字处填名字（2026-12-01）
  const labels = buildLabelIndex(values).filter(l => !opts.blankKeys || (opts.blankKeys.includes(l.key) && l.key !== '法定代表人'));
  const stats = { filled: {}, unfilled: new Set() };
  const parts = Object.keys(zip.files).filter(n => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));
  for (const name of parts) {
    let xml = zip.file(name).asText();
    if (!opts.placeholdersOnly || opts.blankKeys) xml = fillTables(xml, labels, stats);
    xml = xml.replace(P_RE, p => fillParagraph(p, labels, values, stats, opts));
    zip.file(name, xml);
  }
  fs.writeFileSync(dest, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return { filled: stats.filled, unfilled: [...stats.unfilled] };
}

function cellPlainText(val) {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && Array.isArray(val.richText)) return val.richText.map(r => (r && r.text) || '').join('');
  if (val === null || val === undefined) return '';
  return String(val);
}

function applyXlsxTextOps(joined, labels, values, stats, opts) {
  const ops = [];
  const taken = new Array(joined.length).fill(false);
  const addOp = (start, end, text, key) => {
    for (let i = start; i < end; i++) if (taken[i]) return;
    for (let i = start; i < end; i++) taken[i] = true;
    ops.push({ start, end, text, key });
  };
  for (const pr of opts.pairs || []) {
    if (!pr.old || pr.new == null) continue;
    const oldStr = String(pr.old);
    const newStr = String(pr.new);
    let idx = 0;
    while ((idx = joined.indexOf(oldStr, idx)) >= 0) {
      addOp(idx, idx + oldStr.length, newStr, '替换:' + (pr.key || ''));
      idx += oldStr.length;
    }
  }
  const reCurly = /\{\{\s*([^{}]+?)\s*\}\}/g;
  let m;
  while ((m = reCurly.exec(joined))) {
    const name = m[1];
    const hit = labels.find(l => l.label === name) || (values[name] !== undefined && String(values[name]).trim() !== '' ? { key: name, value: String(values[name]) } : null);
    if (hit) addOp(m.index, m.index + m[0].length, String(hit.value), hit.key);
    else stats.unfilled.add(name);
  }
  return ops;
}

function fillRichTextRuns(runs, labels, values, stats, opts) {
  const texts = runs.map(r => String((r && r.text) ?? ''));
  const joined = texts.join('');
  const ops = applyXlsxTextOps(joined, labels, values, stats, opts);
  if (!ops.length) return { changed: false, richText: runs, plainText: joined };
  const owner = [];
  const runStarts = [];
  let offset = 0;
  texts.forEach((t, ri) => {
    runStarts.push(offset);
    for (let k = 0; k < t.length; k++) owner.push(ri);
    offset += t.length;
  });
  const grid = texts.map(t => t.split(''));
  for (const op of ops) {
    const hostIdx = (joined.slice(op.start, op.start + 2) === '{{' && op.end - op.start > 4)
      ? Math.min(op.start + 2, op.end - 1)
      : op.start;
    const hostRun = owner[hostIdx];
    const hostLocal = hostIdx - runStarts[hostRun];
    for (let i = op.start; i < op.end; i++) {
      const ri = owner[i];
      grid[ri][i - runStarts[ri]] = '';
    }
    grid[hostRun][hostLocal] = op.text;
    stats.filled[op.key] = (stats.filled[op.key] || 0) + 1;
  }
  const rebuilt = runs.map((r, ri) => ({ ...r, text: grid[ri].join('') })).filter(r => r.text.length > 0);
  const finalRuns = rebuilt.length ? rebuilt : [{ ...runs[0], text: '' }];
  return { changed: true, richText: finalRuns, plainText: finalRuns.map(r => r.text).join('') };
}

async function fillXlsx(src, dest, values, opts = {}) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(src);
  const labels = buildLabelIndex(values);
  const stats = { filled: {}, unfilled: new Set() };
  wb.eachSheet(ws => {
    ws.eachRow({ includeEmpty: false }, row => {
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const val = cell.value;
        let plain = null;
        if (typeof val === 'string') {
          const ops = applyXlsxTextOps(val, labels, values, stats, opts);
          if (ops.length) {
            ops.sort((a, b) => b.start - a.start);
            let s = val;
            for (const op of ops) {
              s = s.slice(0, op.start) + op.text + s.slice(op.end);
              stats.filled[op.key] = (stats.filled[op.key] || 0) + 1;
            }
            cell.value = s;
            plain = s;
          } else {
            plain = val;
          }
        } else if (val && typeof val === 'object' && Array.isArray(val.richText)) {
          const r = fillRichTextRuns(val.richText, labels, values, stats, opts);
          if (r.changed) cell.value = { ...val, richText: r.richText };
          plain = r.plainText;
        }
        if (plain !== null && !opts.placeholdersOnly) {
          // 标签格 → 右侧空格
          const lab = plain.replace(/[\s:：*★]/g, '');
          const hit = labels.find(l => l.label.replace(/\s/g, '') === lab);
          if (hit) {
            const nxt = row.getCell(col + 1);
            const nxtPlain = cellPlainText(nxt.value).trim();
            if (nxt.value === null || nxt.value === undefined || nxtPlain === '') {
              if (nxt.value && typeof nxt.value === 'object' && Array.isArray(nxt.value.richText) && nxt.value.richText.length) {
                nxt.value = { ...nxt.value, richText: [{ ...nxt.value.richText[0], text: hit.value }] };
              } else {
                nxt.value = hit.value;
              }
              stats.filled[hit.key] = (stats.filled[hit.key] || 0) + 1;
            }
          }
        }
      });
    });
  });
  await wb.xlsx.writeFile(dest);
  return { filled: stats.filled, unfilled: [...stats.unfilled] };
}

async function fillTemplate(src, dest, values, opts = {}) {
  const ext = path.extname(src).toLowerCase();
  if (ext === '.docx' || opts.forceDocx) return fillDocx(src, dest, values, opts);
  if (ext === '.xlsx') return fillXlsx(src, dest, values, opts);
  if (ext === '.doc' || ext === '.xls' || ext === '.wps') {
    throw new Error('旧格式 ' + ext + ' 不能直接填写，请用 Word/WPS「另存为」.docx/.xlsx 后再放进模板库');
  }
  throw new Error('模板只支持 .docx / .xlsx');
}

// 数字金额 → 人民币大写
function rmbUpper(n) {
  n = Number(String(n).replace(/[,，\s元]/g, ''));
  if (!isFinite(n) || n < 0) return '';
  const digit = '零壹贰叁肆伍陆柒捌玖', unit = ['', '拾', '佰', '仟'], big = ['', '万', '亿', '万亿'];
  let [intPart, dec = ''] = n.toFixed(2).split('.');
  let s = ''; let zero = false;
  const groups = []; while (intPart.length) { groups.unshift(intPart.slice(-4)); intPart = intPart.slice(0, -4); }
  groups.forEach((g, gi) => {
    let gs = ''; let gz = false;
    for (let i = 0; i < g.length; i++) {
      const d = +g[i]; const u = unit[g.length - 1 - i];
      if (d === 0) gz = true; else { if (gz || (zero && !gs)) gs += '零'; gs += digit[d] + u; gz = false; }
    }
    if (gs) { s += gs + big[groups.length - 1 - gi]; zero = false; } else zero = true;
    if (+g % 1000 < 100 && +g !== 0 && gi < groups.length - 1) zero = true;
  });
  if (!s) s = '零';
  s += '元';
  const j = +dec[0], f = +dec[1];
  if (!j && !f) return s + '整';
  if (j) s += digit[j] + '角'; else if (f) s += '零';
  if (f) s += digit[f] + '分';
  return s;
}

// 占位符名 → 值（与模板填写同一套别名规则）
function resolveField(name, values) {
  if (values[name] !== undefined && String(values[name]).trim() !== '') return String(values[name]);
  const hit = buildLabelIndex(values).find(l => l.label === name);
  return hit ? hit.value : null;
}

module.exports = { fillTemplate, rmbUpper, FILL_ALIASES, resolveField, narrowDiff, DATE_KEEP };
