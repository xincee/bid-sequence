// 报价复核（v1.7.6）：大小写一致、分项合计=总价、不超最高限价、明显过低提醒。纯函数。
const { yuan } = require('./disqualify');
const D = { 零: 0, 〇: 0, 壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const U = { 拾: 10, 十: 10, 佰: 100, 百: 100, 仟: 1000, 千: 1000 };

// 人民币大写 → 数字（读不出返回 null）
function upperToNum(s) {
  s = String(s || '').replace(/[\s人民币：:]/g, ''); if (!s) return null;
  const m = s.match(/^(.*?)(?:元|圆)(.*)$/); const head = m ? m[1] : s; const tail = m ? m[2] : '';
  const sect = t => { let n = 0, cur = 0; for (const c of t) { if (c in D) cur = D[c]; else if (c in U) { n += (cur || (U[c] === 10 ? 1 : 0)) * U[c]; cur = 0; } else if (c !== '整' && c !== '正') return NaN; } return n + cur; };
  let total = 0, rest = head;
  const yi = rest.indexOf('亿'); if (yi >= 0) { total += sect(rest.slice(0, yi)) * 1e8; rest = rest.slice(yi + 1); }
  const wi = rest.indexOf('万'); if (wi >= 0) { total += sect(rest.slice(0, wi)) * 1e4; rest = rest.slice(wi + 1); }
  total += sect(rest);
  const jm = tail.match(/([零壹贰叁肆伍陆柒捌玖〇])角/); const fm = tail.match(/([零壹贰叁肆伍陆柒捌玖〇])分/);
  if (jm) total += D[jm[1]] / 10; if (fm) total += D[fm[1]] / 100;
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : null;
}

const toNum = s => {
  if (typeof s === 'number') return Number.isFinite(s) ? s : null;
  const raw = String(s || '').trim();
  if (!raw) return null;
  if (/亿元|万元|万|元/.test(raw)) return yuan(raw);
  const cleaned = raw.replace(/[,，\s￥¥]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const v = parseFloat(cleaned);
  return Number.isFinite(v) ? v : null;
};

const money = n => n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function parseItems(items, itemsText) {
  const out = [];
  if (Array.isArray(items) && items.length) {
    for (const el of items) {
      if (typeof el === 'number' || typeof el === 'string') {
        const n = toNum(el);
        if (n !== null) out.push(n);
      } else if (el && typeof el === 'object') {
        const rawAmt = el.amount ?? el.price ?? el.total ?? el.value ?? el.合价 ?? el.金额;
        const n = toNum(rawAmt);
        if (n !== null) out.push(n);
      }
    }
    return out;
  }
  const text = String(itemsText || '').trim();
  if (!text) return out;
  const SKIP = /^(?:合计|小计|总计|投标总价|总价)$/;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.includes('\t')) {
      const cols = line.split('\t').map(c => c.trim()).filter(Boolean);
      if (cols.some(c => SKIP.test(c))) continue;
      for (let i = cols.length - 1; i >= 0; i--) {
        if (i === 0 && cols.length > 1 && /^\d+\.?$/.test(cols[i])) continue;
        const n = toNum(cols[i]);
        if (n !== null) { out.push(n); break; }
      }
      continue;
    }
    if (/[:：]/.test(line)) {
      const idx = line.lastIndexOf('：') >= 0 ? line.lastIndexOf('：') : line.lastIndexOf(':');
      const label = line.slice(0, idx).trim();
      if (SKIP.test(label)) continue;
      const valStr = line.slice(idx + 1).trim();
      const n = toNum(valStr) ?? yuan(valStr);
      if (n !== null) out.push(n);
      continue;
    }
    const parts = line.split(/[，;；\s]+|,(?!\d{3}(?:[.,\s]|$))/).map(s => s.trim()).filter(Boolean);
    for (const p of parts) {
      const n = toNum(p);
      if (n !== null) out.push(n);
    }
  }
  return out;
}

// in: { total:'小写总价', upper:'大写', capText:'最高限价原文', itemsText:'分项金额，每行/逗号分隔', items:[...] }
function priceCheck({ total, upper, capText, itemsText, items: structuredItems }) {
  const out = []; const add = (level, text) => out.push({ level, text });
  const t = toNum(total);
  if (t === null) { add('red', '没有填投标总价（小写）'); return out; }
  if (/\.\d{3,}/.test(String(total))) add('orange', `总价 ${total} 小数位超过2位，报价一般精确到分`);
  if (upper && String(upper).trim()) {
    const u = upperToNum(upper);
    if (u === null) add('orange', `大写「${upper}」软件读不出，请人工核对`);
    else if (Math.abs(u - t) < 0.005) add('green', `大小写一致：${money(t)} 元`);
    else add('red', `大小写不一致：小写 ${money(t)} 元，大写读出来是 ${money(u)} 元（大小写不一致通常按废标或以大写为准，务必改一致）`);
  } else add('orange', '没填大写金额，无法核对大小写（可从报价文件读取）');
  const items = parseItems(structuredItems, itemsText);
  if (items.length) {
    const sum = Math.round(items.reduce((a, b) => a + b, 0) * 100) / 100; const d = Math.round((sum - t) * 100) / 100;
    if (Math.abs(d) < 0.005) add('green', `分项合计 ${money(sum)} 元 = 总价（共 ${items.length} 项）`);
    else add(Math.abs(d) <= 1 ? 'orange' : 'red', `分项合计 ${money(sum)} 元，与总价差 ${money(d)} 元${Math.abs(d) <= 1 ? '（可能是四舍五入尾差，请确认招标文件允许）' : '（总价与分项不符，常见废标原因）'}`);
  } else add('orange', '没填分项金额，无法核对「分项合计=总价」（把清单里各分部/各项合价粘到下面框里）');
  const cap = yuan(capText);
  if (cap) {
    if (t > cap) add('red', `总价 ${money(t)} 元超过最高限价 ${money(cap)} 元，超限价一般按废标处理`);
    else if (t < cap * 0.7) add('orange', `总价只有最高限价的 ${(t / cap * 100).toFixed(1)}%，明显偏低，评标可能要求说明是否低于成本`);
    else add('green', `总价 ${money(t)} 元未超最高限价 ${money(cap)} 元（占 ${(t / cap * 100).toFixed(1)}%）`);
  } else add('orange', '没读到最高限价，无法核对是否超限');
  return out;
}

module.exports = { priceCheck, upperToNum, yuan, parseItems };
