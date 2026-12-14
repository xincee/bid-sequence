// 投标承诺书：从招标文件专用条款提取 11 项，填进「投标承诺书」表格的「内容」列（只改这一列，其他不动）
// 填写原则（2026-11-22）：招标文件写了的一定要填；没写的才保留原文（如「响应招标文件规定」）；
// 2026-11-26 老板定：以他的商务标为模板，模板字一个不删，只往划线处填——招标文件有数填数；写「/」填「响应招标文件规定」；空白没勾保持原文。履约担保保留模板三行，只改勾选和划线处。
// 改的时候只换变了的那几个字，其余文字和格式（下划线、字体）一个不动。
const fs = require('fs');
const PizZip = require('pizzip');

const ROWS = [
  { no: 1, label: '项目负责人' },
  { no: 2, label: '工期' },
  { no: 3, label: '延误工期赔偿费金额' },
  { no: 4, label: '延误工期赔偿费限额' },
  { no: 5, label: '赶工措施费' },
  { no: 6, label: '提前竣工奖' },
  { no: 7, label: '自报质量等级' },
  { no: 8, label: '达到自报质量等级（优良工程奖）的质量经济奖' },
  { no: 9, label: '达不到自报质量等级的质量经济罚金' },
  { no: 10, label: '实行工程履约担保的' },
  { no: 11, label: '招标人要求的其他承诺' },
];
const norm = s => String(s || '').replace(/[\s　]/g, '').replace(/\(/g, '（').replace(/\)/g, '）');
// 工期天数：只认「N日历天 / N天 / N日 / N（日历天）」或纯数字；写成日期段（「2026年3月1日至6月30日」）或「/」的不算
// （2026-11-26 审计：原先取第一个数字，会把年份 2026 当成天数填进承诺书第 2 项）
const daysOf = v => { const s = String(v || '').replace(/[\s,，]/g, ''); if (!s || /[年月]/.test(s)) return null; const m = s.match(/(\d+)[（(]?(?:个)?(?:日历天|天|日)/) || (/^\d+$/.test(s) ? [0, s] : null); return m ? m[1] : null; };
// 招标文件把该项写成「/」「无」「不适用」：不算写了内容（第 7 项自报质量等级不能把「/」填进去，2026-11-26）
const isNA = v => /^[\s\/／\-—_＿、.…]*$|^(无|不适用|不要求|不限|不设|见招标文件|详见招标文件)$/.test(String(v || '').trim());

// ---------- 读招标文件 ----------
const CNN = '零〇一二两三四五六七八九十百千';
const RT3 = new RegExp(`(万分之|千分之|百分之)[${CNN}\\d.]+|[\\d.]+\\s*[‰％%]|[\\d.,]+\\s*元(?=\\s*[/／])`);
const pctOf = s => { const m = String(s || '').match(/(\d+(?:\.\d+)?)\s*[％%]/); return m ? m[1] : null; };
// 选项里是否真的写了内容：去掉固定字眼、单位、斜杠后还有东西
const FIXED = /赔偿(金额|费限额|费)?|限额|奖励(金额|限额)?|赶工措施费|合同(价格|金额|价款)的?|按建筑面积|日历天|平方米|㎡|[为是：:／/\s元％%‰的，,。；;（）()_＿]/g;
const written = t => String(t || '').replace(FIXED, '').length > 0;
const hasNum = t => new RegExp(`\\d|分之[${CNN}]`).test(String(t || ''));
// 招标文件把该项写成「/」：选项里去掉固定字眼/单位后没有内容，且带斜杠（如「□赔偿金额/元/日历天」「□赶工措施费/」）
const isSlash = t => /[/／]/.test(String(t || '')) && !written(t);
const slashOnly = opts => !!(opts && opts.length && opts.some(o => isSlash(o.text)) && !opts.some(o => written(o.text)));
const RESP = '响应招标文件规定';
// 各项在专用条款里的标题（用来判断选项块到哪结束）
const LABEL_ANY = /赔偿费|赶工措施费|工期提前|提前于合同|工期的奖励|优质|优良|罚金|预付款|履约担保|工程款/;
const isHeading = l => /^\d+(\.\d+)+(\s|$)/.test(l);

function prepLines(text) {
  const raw = String(text || '').split('\n').map(l => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean)
    .map(l => l.replace(/^[■☒✓✔√]\s*/, '☑').replace(/^☐\s*/, '□'));
  const lines = [];
  for (const l of raw) {
    if (/^\d{1,3}$/.test(l)) continue; // 页码
    const prev = lines[lines.length - 1];
    const cont = prev && !/^(☑|□|第)/.test(l) && !isHeading(l) && prev.length < 400 && !/[。]$/.test(prev);
    if (cont && /^☑/.test(prev)) lines[lines.length - 1] = prev + l; // 折行合并，让「☑……」成为完整一句
    else if (cont && /^□/.test(prev) && !/[/／％%元天；;）)]$/.test(prev) && !LABEL_ANY.test(l)) lines[lines.length - 1] = prev + l;
    else lines.push(l);
  }
  return lines;
}

/** 找到条款标题（re）后面的勾选项。标题可能在目录/通用条款里出现多次：取第一个后面真有 ☑/□ 选项的 */
function optionsFor(lines, re, span = 14) {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!re.test(l) || /见招标|见招$|招标文件专用/.test(l) || /^[☑□]/.test(l)) continue;
    if (/^\d{1,2}\s+\S/.test(l)) continue; // 投标承诺书表格本身的行（「5 赶工措施费 合同价格的 ％」）
    const opts = [];
    const push = s => { for (const m of s.matchAll(/([☑□])([^☑□]*)/g)) opts.push({ on: m[1] === '☑', text: m[2].trim() }); };
    const k = l.search(/[☑□]/); if (k > 0) push(l.slice(k));
    for (let j = i + 1; j < Math.min(lines.length, i + span); j++) {
      const x = lines[j];
      if (isHeading(x)) break;
      const kx = x.search(/[☑□]/);
      if (kx >= 0) { push(x.slice(kx)); continue; } // 选项也可能跟在折行的标题后面（「奖励 □按建筑面积…」）
      if (opts.length && LABEL_ANY.test(x)) break; // 下一项的标题
    }
    if (opts.length) return opts;
  }
  return null;
}
// 优先取打了勾且写了内容的；没打勾但填了具体数字的也算招标文件写了
const pickOpt = (opts, f) => {
  const c = (opts || []).filter(o => f(o.text));
  return c.find(o => o.on && written(o.text)) || c.find(o => !o.on && hasNum(o.text) && written(o.text)) || null;
};
const clean = t => String(t || '').replace(/\s+/g, '').replace(/^[:：]/, '');
// PDF 折行留下的空格：两边都是汉字/中文标点时去掉，其余空格原样保留
const tidyPdf = t => String(t || '').replace(/[ \t\u00a0]{2,}/g, ' ').replace(/([\u4e00-\u9fa5，。；：、（）“”‘’《》,;:()【】])[ \t\u00a0]+(?=[\u4e00-\u9fa5，。；：、（）“”‘’《》,;:()【】])/g, '$1').trim();
/** 整个选项块原样取出：每项从 ☑/□ 开始，折行和补充说明（如「(保函格式样本见…)」）接在上一项后面，到下一条款标题为止 */
function blockOptions(lines, re, span = 30) {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!re.test(l) || /见招标|见招$|招标文件专用/.test(l) || /^[☑□]/.test(l)) continue;
    if (/^\d{1,2}\s+\S/.test(l)) continue;
    const opts = [];
    const push = s => { for (const m of s.matchAll(/([☑□])([^☑□]*)/g)) opts.push({ on: m[1] === '☑', text: m[2].trim() }); };
    const k = l.search(/[☑□]/); if (k > 0) push(l.slice(k));
    for (let j = i + 1; j < Math.min(lines.length, i + span); j++) {
      const x = lines[j];
      if (isHeading(x) || (opts.length && /赔偿费|赶工措施费|工程预付款/.test(x))) break;
      if (/招标格式文本/.test(x)) continue;
      const kx = x.search(/[☑□]/);
      if (kx === 0) { push(x); continue; }
      if (!opts.length) continue;
      if (kx > 0) { opts[opts.length - 1].text += x.slice(0, kx); push(x.slice(kx)); continue; }
      opts[opts.length - 1].text += x;
    }
    if (opts.length) return opts;
  }
  return null;
}

/** text：招标文件正文；info：{工期, 质量标准, 项目负责人} */
function extractCommitBook(text, info = {}) {
  const lines = prepLines(text);
  const v = {}; const nums = {}; const partial = {};
  // 3 / 4 延误赔偿
  const yw = optionsFor(lines, /工期延误赔偿费|延误工期赔偿费|工期延误的赔偿/);
  const amt = pickOpt(yw, t => /赔偿(金额|费)/.test(t) && !/限额/.test(t));
  v[3] = null;
  if (amt) {
    const t = clean(amt.text);
    const m = t.match(RT3); const y = t.match(/(\d[\d,.]*)元[/／]日/);
    v[3] = t.replace(/^.*?赔偿(金额|费)/, ''); // 招标文件写「为合同金额的万分之一」就带「为」，写「5000元/日历天」就只填数字
    if (!/元[/／]日历天/.test(v[3]) && !/元[/／]/.test(v[3])) v[3] += '元/日历天';
    if (m) nums[3] = { rate: m[0].replace(/\s/g, '') };
    else if (y) nums[3] = { rate: y[1] + '元' };
    else nums[3] = { text: 1 };
  } else if (slashOnly((yw || []).filter(o => /赔偿(金额|费)/.test(o.text) && !/限额/.test(o.text)))) { v[3] = RESP; nums[3] = { slash: 1 }; }
  const lp = pickOpt(yw, t => /限额/.test(t) && pctOf(t));
  const ly = pickOpt(yw, t => /限额/.test(t) && /\d[\d,.]*\s*元/.test(t) && !/[％%]/.test(t));
  const p4 = lp ? pctOf(lp.text) : null;
  const y4 = ly ? (clean(ly.text).match(/(\d[\d,.]*)元/) || [])[1] : null;
  const lim = (yw || []).filter(o => /限额/.test(o.text));
  const sPct = !p4 && lim.some(o => /[％%]/.test(o.text) && isSlash(o.text));
  const sYuan = !y4 && lim.some(o => /元/.test(o.text) && !/[％%]/.test(o.text) && isSlash(o.text));
  if (p4 || y4) nums[4] = { pct: p4, yuan: y4, slashPct: sPct, slashYuan: sYuan };
  if (p4 && y4) v[4] = `1、合同价格的${p4}％\n2、${y4}元`;
  else if (p4) { v[4] = `1、合同价格的${p4}％` + (sYuan ? `\n2、${RESP}` : ''); partial[4] = sYuan ? 0 : 1; }
  else if (y4) { v[4] = (sPct ? `1、${RESP}\n` : '') + `2、${y4}元`; partial[4] = sPct ? 0 : 2; }
  else if (sPct || sYuan) { v[4] = RESP; nums[4] = { slash: 1 }; }
  else v[4] = null;
  // 5 赶工措施费
  const gg = pickOpt(optionsFor(lines, /赶工措施费/), () => true);
  v[5] = null;
  if (gg) {
    const p = pctOf(gg.text);
    if (p) { nums[5] = { pct: p }; v[5] = `合同价格的${p}％`; } else { nums[5] = { text: 1 }; v[5] = clean(gg.text).replace(/^赶工措施费(为)?/, ''); }
  } else if (slashOnly(optionsFor(lines, /赶工措施费/))) { nums[5] = { slash: 1 }; v[5] = RESP; }
  // 6 提前竣工奖 / 8 优良奖 / 9 罚金：合同价格的 X％；没有百分比但写了别的（元/日历天、按建筑面积）就照原文填
  const pctOrText = (no, re, textFilter) => {
    const opts = optionsFor(lines, re);
    const po = pickOpt(opts, t => /合同价格|合同价款|合同金额/.test(t) && pctOf(t)) || pickOpt(opts, t => pctOf(t));
    if (po) { nums[no] = { pct: pctOf(po.text) }; return `合同价格的${pctOf(po.text)}％`; }
    const others = (opts || []).filter(o => textFilter(o.text)).filter(o => (o.on && written(o.text)) || (!o.on && hasNum(o.text) && written(o.text)));
    if (others.length) { nums[no] = { text: 1 }; return others.map(o => clean(o.text)).join('；'); }
    if (slashOnly(opts)) { nums[no] = { slash: 1 }; return RESP; }
    return null;
  };
  v[6] = pctOrText(6, /实际施工工期提前|提前于合同工期的奖励|提前竣工(奖|的奖励)/, t => /元/.test(t));
  v[8] = pctOrText(8, /(?<!未)达到优质|(?<!未)达到优良|优良[)）]?工程的\s*奖励/, t => /元/.test(t));
  v[9] = pctOrText(9, /未达到优良等级的罚金|未达到优质|达不到.{0,6}罚金/, t => /元/.test(t));
  // 7 自报质量等级
  v[7] = info.质量标准 || null;
  // 10 履约担保：照招标文件 8.3.2 原样复制——打勾的打勾、没勾的保持□，原句照抄（2026-11-22 定）
  const blk = (blockOptions(lines, /工程履约担保|^[\d.\s]*履约担保/) || [])
    // 招标文件笔误「接到中标通知书后天 7 内提交」→「后 7 天内提交」；小号百分号统一成 %
    .map(o => ({ ...o, text: String(o.text).replace(/(中标通知书后)\s*天\s*(\d+)\s*内/g, '$1 $2 天内').replace(/﹪/g, '%') }));
  const ticked = blk.filter(o => o.on && written(o.text));
  v[10] = ticked.length ? blk.map(o => (o.on ? '☑' : '□') + tidyPdf(o.text)).join('\n') : null;
  if (v[10]) {
    const all = ticked.map(o => o.text).join('\n').replace(/[ \t]/g, '');
    const pm = all.match(/合同价款(?:的)?(\d+(?:\.\d+)?)[%％]/) || all.match(/(\d+(?:\.\d+)?)[%％]/);
    const dm = all.match(/中标通知书后(\d+)(?:个)?(?:日历)?天/);
    const optOf = o => { const t = String(o.text).replace(/[ \t]/g, ''); const p = t.match(/合同价款(?:的)?(\d+(?:\.\d+)?)[%％]/) || t.match(/(\d+(?:\.\d+)?)[%％]/); const d = t.match(/中标通知书后(\d+)(?:个)?(?:日历)?天/);
      const kind = /其他要求/.test(t) ? 'other' : /履约保证金担保/.test(t) ? 'deposit' : /工程建设合同担保|合同担保/.test(t) ? 'contract' : 'x';
      return { on: !!o.on, kind, pct: p ? p[1] : null, days: d ? d[1] : null, text: tidyPdf(o.text), rest: kind === 'other' ? tidyPdf(String(o.text).replace(/^[^：:]*其他要求\s*[：:]?\s*/, '')) : '' }; };
    nums[10] = { pct: pm ? pm[1] : null, days: dm ? dm[1] : null, copy: 1, opts: blk.map(optOf) };
  }
  // 1 项目负责人（界面里自己填）/ 2 工期 / 11 其他承诺（不动）
  v[1] = info.项目负责人 ? '姓名：' + info.项目负责人 : null;
  const days = daysOf(info.工期);
  v[2] = days ? days + '（日历天）' : null;
  if (days) nums[2] = { days };
  v[11] = null;
  const tidy = x => String(x).replace(/ {5,}/g, '    ').replace(/([\u4e00-\u9fa5，。；：、）])\s+(?=[\u4e00-\u9fa5（，。；：])/g, '$1');
  return ROWS.map(r => ({ ...r, ver: 2, value: v[r.no] === null || v[r.no] === undefined ? null : tidy(v[r.no]), partial: partial[r.no] || 0, nums: nums[r.no] || null }));
}

// ---------- 以原文件为准，算出新内容：没读到的项返回原文；读到的只替换数字部分 ----------
const FR = /(合同价格的)\s*([^％%\n]*?)\s*([％%])/;
// 「合同价格的 __ ％」只换划线处；没有这个壳子就用 fallback
function fillFR(line, v, fallback) {
  const m = line.match(FR);
  if (m) return m[2].trim() === v ? line : line.replace(FR, `$1${v}$3`);
  return line.replace(/^(\s*[12][、.．])?.*$/, (all, pre) => (pre || '') + fallback);
}
// 「2、__元」只换划线处
function fillYuan(line, v) {
  const m = line.match(/^(\s*2[、.．])?(.*?)(元)\s*$/);
  if (m) return m[2].trim() === v ? line : `${m[1] || ''}${v}${m[3]}`;
  return line.replace(/^(\s*2[、.．])?.*$/, (all, pre) => (pre || '') + v + '元');
}
// 第10项：保留模板三行；按招标文件打勾；勾中行换「合同价款__%」「__天内」的数；没勾的行划线处填「响应招标文件规定」；「其他要求」只在招标文件勾了时填
function patchGuarantee(o, opts) {
  const kindOf = l => /其他要求/.test(l) ? 'other' : /履约保证金担保/.test(l) ? 'deposit' : /工程建设合同担保|合同担保/.test(l) ? 'contract' : 'x';
  const lines = o.split(/\r?\n/); let changed = 0;
  const out = lines.map(l => {
    const k = kindOf(l); if (k === 'x') return l;
    const op = opts.find(x => x.kind === k) || { on: false, pct: null, days: null, rest: '' };
    let t = l.replace(/^[☑□■☐]\s*/, ''); const box = op.on ? '☑' : '□';
    if (k === 'other') { const rv = op.on && op.rest ? op.rest : RESP; t = t.replace(/(其他要求\s*[：:]?)\s*(.*)$/, (m, a, b) => b.trim() === rv ? m : a + rv); } // 没勾且没字 → 响应招标文件规定（2026-11-26 老板定）
    else {
      const pv = op.on ? op.pct : RESP, dv = op.on ? op.days : RESP;
      if (pv) t = t.replace(/(合同价款\s*(?:的)?\s*)([^%％;；\n]*?)(\s*[%％])/, (m, a, b, c) => b.trim() === pv ? m : a + pv + c);
      if (dv) t = t.replace(/(中标通知书后\s*)([^天\n]*?)(\s*(?:个)?(?:日历)?天\s*内)/, (m, a, b, c) => b.trim() === dv ? m : a + dv + c);
    }
    const nl = box + t; if (nl !== l) changed++; return nl;
  });
  if (!lines.some(l => kindOf(l) !== 'x')) return null;
  return changed ? out.join('\n') : o;
}
function patchRow(no, orig, row, manager) {
  const o = String(orig ?? '');
  const n = (row && row.nums) || null;
  const val = (row && row.value) || '';
  if (no === 1) return manager ? (/姓名[:：]/.test(o) ? o.replace(/(姓名[:：]\s*).*$/, '$1' + manager) : '姓名：' + manager) : o;
  if (no === 11) return o || val;
  if (no === 7) return String(val || '').trim() && !isNA(val) ? val : o; // 自报质量等级：招标文件写了质量要求就照填（2026-11-25），没写或写「/」「无」才保留原文（2026-11-26）
  if (!n) return o; // 招标文件没写：原文不动
  // 招标文件写「/」：模板壳子不动，只把划线处填成「响应招标文件规定」（2026-11-26 老板定：以他的商务标为准，不删原文）
  if (n.slash) {
    if (o.includes(RESP) && !/\d/.test(o.replace(/^\s*[12][、.．]/gm, ''))) return o; // 划线处已是「响应招标文件规定」
    if (no === 3) {
      if (/[\d.,]+\s*元\s*[/／]/.test(o)) return o.replace(/[\d.,]+(?=\s*元\s*[/／])/, RESP);
      if (/(万分之|千分之|百分之)/.test(o)) return o.replace(new RegExp(`(万分之|千分之|百分之)[${CNN}\\d.]+`), RESP);
      if (/[\d.]+\s*[‰％%]/.test(o)) return o.replace(/[\d.]+(?=\s*[‰％%])/, RESP);
      if (/^\s*元/.test(o)) return RESP + o.trim();
      return RESP + '元/日历天';
    }
    if (no === 4) {
      const ls = o.split(/\r?\n/);
      if (ls.length >= 2) return ls.map(l => /^\s*1[、.．]/.test(l) ? fillFR(l, RESP, '合同价格的' + RESP + '％') : /^\s*2[、.．]/.test(l) ? fillYuan(l, RESP) : l).join('\n');
      return `1、合同价格的${RESP}％\n2、${RESP}元`;
    }
    if ([5, 6, 8, 9].includes(no)) return fillFR(o, RESP, '合同价格的' + RESP + '％');
    return o;
  }
  if (!o.trim()) return val;
  if (no === 2) {
    if (!n.days) return o;
    if (/^\s*\d+/.test(o)) return o.replace(/^\s*\d+/, n.days);
    if (/[（(]/.test(o)) return o.replace(/^[^（(]*/, n.days);
    return val;
  }
  if (no === 3) {
    if (n.rate) {
      const m = o.match(RT3);
      if (m && /元$/.test(m[0]) === /元$/.test(n.rate)) return o.replace(RT3, n.rate);
    }
    return val;
  }
  if (no === 4) {
    const lines = o.split(/\r?\n/); let hit1 = !n.pct && !n.slashPct, hit2 = !n.yuan && !n.slashYuan;
    const out = lines.map(l => {
      if (n.pct && /^\s*1[、.．]/.test(l)) { hit1 = true; return FR.test(l) ? l.replace(FR, `$1${n.pct}$3`) : l.replace(/^(\s*1[、.．]).*$/, `$1合同价格的${n.pct}％`); }
      if (n.yuan && /^\s*2[、.．]/.test(l)) { hit2 = true; return /元\s*$/.test(l) ? l.replace(/^(\s*2[、.．])(.*?)(元)\s*$/, `$1${n.yuan}$3`) : l.replace(/^(\s*2[、.．]).*$/, `$1${n.yuan}元`); }
      if (n.slashPct && /^\s*1[、.．]/.test(l)) { hit1 = true; return fillFR(l, RESP, '合同价格的' + RESP + '％'); } // 招标文件该小项写「/」：只填划线处
      if (n.slashYuan && /^\s*2[、.．]/.test(l)) { hit2 = true; return fillYuan(l, RESP); }
      return l;
    });
    if (hit1 && hit2) return out.join('\n');
    if (lines.length === 1 && n.pct && !n.yuan && !n.slashYuan && FR.test(o)) return o.replace(FR, `$1${n.pct}$3`);
    return val;
  }
  if ([5, 6, 8, 9].includes(no)) {
    if (n.pct && FR.test(o)) return o.replace(FR, `$1${n.pct}$3`);
    return val;
  }
  if (no === 10) {
    if (n.opts && /[☑□]/.test(o)) { const t = patchGuarantee(o, n.opts); if (t !== null) return t; } // 保留模板三行，只改勾选与划线处（2026-11-26）
    if (n.copy) return val; // 模板没有勾选结构：照招标文件原样复制
    let t = o, hit = false;
    if (n.pct) t = t.replace(/(合同价款\s*(?:的)?\s*)(\d+(?:\.\d+)?)(\s*[%％])/g, (m, a, b, c) => { hit = true; return a + n.pct + c; });
    if (n.days) t = t.replace(/(中标通知书后\s*)(\d+)(\s*(?:个)?(?:日历)?天)/g, (m, a, b, c) => { hit = true; return a + n.days + c; });
    if (hit) return t;
    if (n.pct && FR.test(o) && !/[☑□]/.test(o)) return o.replace(FR, `$1${n.pct}$3`); // 模板写法「合同价格的 ％」
    return val;
  }
  return o;
}

// ---------- 只改变动的字：数字整体比、其他逐字比，算出最少的改动段 ----------
const tok = s => String(s).match(/\d+(?:[.,]\d+)*|[A-Za-z]+|[\s\S]/gu) || [];
function diffHunks(a, b) {
  const A = tok(a), B = tok(b); const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const off = [0]; for (const t of A) off.push(off[off.length - 1] + t.length);
  const hunks = []; let i = 0, j = 0, cur = null;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { if (cur) { hunks.push(cur); cur = null; } i++; j++; continue; }
    if (!cur) cur = { s: off[i], e: off[i], text: '' };
    if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { cur.text += B[j]; j++; } else { i++; cur.e = off[i]; }
  }
  if (cur) hunks.push(cur);
  return hunks;
}
/**
 * 原文 orig → 新内容 val 的改动指令：
 *  { ops:[{find,left,right,repl}] } 在格子里找到 find（含前后不变的字，保证唯一），只把中间 [left, len-right) 换成 repl；
 *  替换上去的字沿用被替换那几个字原来的格式。按顺序从后往前执行。
 *  { full, clearU } 实在没法逐段改（原文为空、换行结构变了）时整格重写；clearU=去掉整格下划线，避免出现整格横线。
 */
function cellOps(orig, val) {
  const O = String(orig ?? '').replace(/\r\n?/g, '\n'), V = String(val ?? '').replace(/\r\n?/g, '\n');
  if (!O.trim()) return { full: V, clearU: false };
  // 行数一样就逐行比（改动不会跨行），否则整格比
  const ol = O.split('\n'), vl = V.split('\n');
  let hs = [];
  if (ol.length === vl.length) { let base = 0; ol.forEach((l, i) => { for (const h of diffHunks(l, vl[i])) hs.push({ s: h.s + base, e: h.e + base, text: h.text }); base += l.length + 1; }); }
  else hs = diffHunks(O, V);
  // Word 查找最多 255 字：一大段连续不同的旧字拆成每段≤150字（新字跟第一段，其余段只删）
  const MAXF = 150;
  hs = hs.flatMap(h => { if (h.e - h.s <= MAXF) return [h]; const out = []; for (let s = h.s; s < h.e; s += MAXF) out.push({ s, e: Math.min(h.e, s + MAXF), text: s === h.s ? h.text : '' }); return out; });
  const ops = [];
  for (let k = 0; k < hs.length; k++) {
    const h = hs[k];
    if (O.slice(h.s, h.e).includes('\n')) return { full: V, clearU: true };
    const lo = Math.max(k ? hs[k - 1].e : 0, O.lastIndexOf('\n', h.s - 1) + 1);
    let hiB = k < hs.length - 1 ? hs[k + 1].s : O.length; const nl = O.indexOf('\n', h.e); if (nl >= 0 && nl < hiB) hiB = nl;
    let L = h.s, R = h.e;
    const ok = () => R > L && O.indexOf(O.slice(L, R)) === L;
    while (!ok() && (L > lo || R < hiB) && R - L < 200) { if (L > lo) L--; else R++; if (!ok() && R < hiB && R - L < 200) R++; }
    let nth = 0;
    if (!ok()) { nth = R > L ? nthOf(O, O.slice(L, R), L) : -1; if (nth < 0) return { full: V, clearU: true }; } // 前后文在格子里重复出现：记下是第几处
    ops.push({ find: O.slice(L, R), left: h.s - L, right: R - h.e, repl: h.text, old: O.slice(h.s, h.e), nth });
  }
  return { ops };
}
// 第 nth 处（不重叠地从前往后数，和 Word 连续查找一致）
function findNth(t, f, nth = 0) { let k = 0, n = 0; while ((k = t.indexOf(f, k)) >= 0) { if (n === nth) return k; n++; k += f.length; } return -1; }
function nthOf(t, f, pos) { let k = 0, n = 0; while ((k = t.indexOf(f, k)) >= 0) { if (k === pos) return n; if (k > pos) return -1; n++; k += f.length; } return -1; }
// 本地模拟执行（测试用 & docx 校验用）
function applyOps(orig, co) {
  if (co.full !== undefined) return co.full;
  let t = String(orig).replace(/\r\n?/g, '\n');
  for (const op of co.ops.slice().reverse()) { const k = findNth(t, op.find, op.nth || 0); if (k < 0) return null; t = t.slice(0, k + op.left) + op.repl + t.slice(k + op.find.length - op.right); }
  return t;
}

// ---------- docx 填写：表格里序号/「项目」列对上的行，在「内容」列里逐段改字 ----------
const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnesc = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const cellText = tc => (tc.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g) || []).map(t => /^<w:(br|cr)/.test(t) ? '\n' : xmlUnesc(t.replace(/<[^>]+>/g, ''))).join('');
const cellLines = tc => (tc.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || []).map(cellText).join('\n');

function patchCellXml(tc, co) {
  // 把格子里所有 <w:t> 拆出来，段落之间算一个换行
  const parts = []; const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g; let m, last = 0;
  while ((m = re.exec(tc))) { parts.push({ raw: tc.slice(last, m.index) }); parts.push(m[1] !== undefined ? { t: xmlUnesc(m[1]) } : m[0] === '</w:p>' ? { p: true, raw: m[0] } : { br: true, raw: m[0] }); last = re.lastIndex; }
  parts.push({ raw: tc.slice(last) });
  // 去掉最后一个段落结束符对应的换行
  const lastP = parts.map((x, i) => (x.p ? i : -1)).filter(i => i >= 0).pop();
  const map = []; let flat = '';
  parts.forEach((x, pi) => { if (x.t !== undefined) for (let c = 0; c < x.t.length; c++) { map.push({ pi, c }); flat += x.t[c]; } else if (x.br || (x.p && pi !== lastP)) { map.push(null); flat += '\n'; } });
  for (const op of co.ops.slice().reverse()) {
    const k = findNth(flat, op.find, op.nth || 0); if (k < 0) return null;
    const s = k + op.left, e = k + op.find.length - op.right;
    // 改到哪个文字段：被替换的第一个字所在的段；纯插入时跟在前一个字后面
    let host = s < e ? map[s] : (s > 0 ? map[s - 1] : map[0]);
    if (!host) return null;
    const insAt = s < e ? host.c : (s > 0 ? host.c + 1 : 0);
    // 从后往前删掉 [s,e) 里的字
    for (let q = e - 1; q >= s; q--) { const mm = map[q]; if (!mm) return null; const x = parts[mm.pi]; x.t = x.t.slice(0, mm.c) + '\u0000' + x.t.slice(mm.c + 1); }
    const hp = parts[host.pi]; hp.t = hp.t.slice(0, insAt) + '\u0001' + op.repl.replace(/\n/g, '\u0002') + '\u0001' + hp.t.slice(insAt);
    // 重新建立 flat/map
    for (const x of parts) if (x.t !== undefined) x.t = x.t.replace(/\u0000/g, '').replace(/\u0001/g, '');
    map.length = 0; flat = '';
    parts.forEach((x, pi) => { if (x.t !== undefined) for (let c = 0; c < x.t.length; c++) { map.push({ pi, c }); flat += x.t[c] === '\u0002' ? '\n' : x.t[c]; } else if (x.br || (x.p && pi !== lastP)) { map.push(null); flat += '\n'; } });
  }
  return parts.map(x => x.t !== undefined ? `<w:t xml:space="preserve">${xmlEsc(x.t).replace(/\u0002/g, '</w:t><w:br/><w:t xml:space="preserve">')}</w:t>` : (x.raw || '')).join('');
}
function rewriteCellXml(c, value, clearU) {
  const tcPr = (c.match(/<w:tcPr>[\s\S]*?<\/w:tcPr>/) || [''])[0];
  const pPr = (c.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
  let rPr = ((c.match(/<w:r[\s>][\s\S]*?<\/w:r>/) || [''])[0].match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
  if (clearU) rPr = rPr.replace(/<w:u(?:\s[^>]*)?\/>/g, '');
  const paras = String(value).split('\n').map(line => `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r></w:p>`).join('');
  return `<w:tc>${tcPr}${paras}</w:tc>`;
}
/** rows：[{no,label,value}]；origs：{no: 原文}（没有就从 docx 本身读） */
function fillCommitDocx(src, dest, rows, origs = {}) {
  const zip = new PizZip(fs.readFileSync(src));
  const name = Object.keys(zip.files).find(n => /^word\/document\d*\.xml$/.test(n));
  let xml = zip.file(name).asText();
  const want = rows.filter(r => r.value !== undefined && r.value !== null);
  const done = []; const rewritten = [];
  xml = xml.replace(/<w:tr[\s>][\s\S]*?<\/w:tr>/g, tr => {
    const cells = tr.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || [];
    if (cells.length < 3) return tr;
    const no = norm(cellText(cells[0])); const lab = norm(cellText(cells[1]));
    const r = want.find(x => String(x.no) === no && lab.startsWith(norm(x.label).slice(0, 2))) || want.find(x => lab && norm(x.label) === lab);
    if (!r || done.includes(r.no)) return tr;
    const c = cells[2];
    const cur = cellLines(c);
    const co = cellOps(cur, r.value);
    let nc = null;
    if (co.ops) { nc = patchCellXml(c, co); if (nc && cellLines(nc) !== String(r.value).replace(/\r\n?/g, '\n')) nc = null; }
    if (!nc) { nc = rewriteCellXml(c, r.value, co.ops ? true : co.clearU); rewritten.push(r.no); }
    done.push(r.no);
    void origs;
    return tr.replace(c, () => nc);
  });
  zip.file(name, xml);
  fs.writeFileSync(dest, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return { filled: done.length, rows: done, rewritten, miss: want.map(r => r.no).filter(no => !done.includes(no)) };
}

// 没有 Word/WPS 时：按原表格样式重建一份（docx 内容，文件名保持原样）
async function buildCommitDocx(dest, rows, notes) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, VerticalAlign } = require('docx');
  const cell = (text, w, center) => new TableCell({ width: { size: w, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER,
    children: String(text).split('\n').map(l => new Paragraph({ alignment: center ? AlignmentType.CENTER : AlignmentType.LEFT, children: [new TextRun({ text: l, size: 24, font: '宋体' })] })) });
  const head = new TableRow({ children: [cell('序号', 8, true), cell('项        目', 32, true), cell('内     容', 60, true)] });
  const body = rows.map(r => new TableRow({ children: [cell(r.no, 8, true), cell(r.label, 32, true), cell(r.value ?? '', 60)] }));
  const doc = new Document({ sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1588, right: 1588 } } }, children: [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 300 }, children: [new TextRun({ text: '投 标 承 诺 书', bold: true, size: 36, font: '宋体' })] }),
    new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [head, ...body] }),
    ...(notes || []).map(n => new Paragraph({ spacing: { before: 60 }, children: [new TextRun({ text: n, size: 21, font: '宋体' })] })),
  ] }] });
  fs.writeFileSync(dest, await Packer.toBuffer(doc));
}

// 是不是承诺书表格的那一行：序号 + 项目名前两个字对得上（和填写时找行的规则一样）。
// 商务标里还有「投标总报价构成」等也带序号 1、2、3 的表，不能当成承诺书读。
function isCommitRow(no, label) {
  const R = ROWS.find(r => r.no === no); const lab = norm(label);
  if (!R) return false;
  return !lab || lab.startsWith(norm(R.label).slice(0, 2)) || lab === norm(R.label);
}

/** 从 word-extractor 读出的正文里拆出表格每行「内容」列原文：{序号: 原文} */
function parseCommitOrig(body) {
  const orig = {};
  for (const m of String(body || '').matchAll(/(?:^|\n)(\d{1,2})\t([^\t]*)\t([^\t]*?)\t(?=\n|$)/g)) if (orig[+m[1]] === undefined && isCommitRow(+m[1], m[2])) orig[+m[1]] = m[3].replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  return orig;
}

/** .docx 直接读 XML（word-extractor 读 docx 偶尔会把汉字拆坏成乱码）：{序号: 内容列原文} */
function readDocxOrig(file) {
  const zip = new PizZip(fs.readFileSync(file));
  const name = Object.keys(zip.files).find(n => /^word\/document\d*\.xml$/.test(n));
  const orig = {};
  for (const tr of zip.file(name).asText().match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || []) {
    const cells = tr.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || [];
    if (cells.length < 3) continue;
    const no = norm(cellText(cells[0]));
    if (/^\d{1,2}$/.test(no) && orig[+no] === undefined && isCommitRow(+no, cellText(cells[1]))) orig[+no] = cellLines(cells[2]);
  }
  return orig;
}

module.exports = { patchGuarantee, fillFR, daysOf, isNA, readDocxOrig, patchRow, extractCommitBook, fillCommitDocx, buildCommitDocx, cellOps, applyOps, diffHunks, parseCommitOrig, ROWS };
