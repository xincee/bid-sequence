// 废标风险检查（v1.7.4）：把招标文件里的否决/实质性条款分类成「逐条确认清单」，能自动核的先核（报价不超限价、保证金金额等）。
// 说明：软件读的是解析出来的条款句子，不是替你读懂整份招标文件；每条都带原文，最终由人逐条勾确认。
const CATS = [
  ['签字盖章', /盖(单位)?章|公章|签字|签名|签章|法定代表人|授权委托|电子签/],
  ['保证金', /保证金/],
  ['报价', /限价|控制价|报价|低于成本|漏项|大小写|算术|总价/],
  ['有效期', /投标有效期|有效期/],
  ['资格与人员', /资质|业绩|项目经理|人员|证书|注册|资格|社保|安全生产许可/],
  ['工期与质量', /工期|质量|承诺|响应/],
  ['文件与递交', /密封|装订|页码|份数|正本|副本|递交|逾期|加密|格式|目录|解密|CA/],
];
const catOf = s => (CATS.find(([, re]) => re.test(s)) || ['其他'])[0];

// 金额文本 → 元（支持 万元/元/亿元；读不出返回 null）
function yuan(s) {
  const m = String(s || '').replace(/[,，\s]/g, '').match(/(\d+(?:\.\d+)?)(亿元|万元|万|元)?/);
  if (!m) return null;
  const n = parseFloat(m[1]); const u = m[2] || '元';
  return u.startsWith('亿') ? n * 1e8 : u.startsWith('万') ? n * 1e4 : n;
}

const norm = s => String(s || '').replace(/^[★▲\s·•\d.、)）(（-]+/, '').replace(/\s+/g, ' ').trim();
const key = s => norm(s).replace(/[，,。；;：:\s]/g, '').slice(0, 36);
const hash = s => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };

// project: { fields, bid:{投标报价}, sections, disq:{checked:{id:true}} }
function disqualifyCheck(project) {
  const sec = project.sections || {};
  const lines = [...(sec['★实质性/否决条款'] || []), ...(sec['递交与密封要求'] || [])];
  const seen = new Set(); const items = [];
  for (const raw of lines) {
    const text = norm(raw); if (text.length < 6) continue;
    const k = key(raw); if (seen.has(k)) continue; seen.add(k);
    items.push({ id: 'd' + hash(k), cat: catOf(text), text, auto: null });
  }
  const f = k => { const v = project.fields && project.fields[k]; return typeof v === 'string' ? v : (v && v.value) || ''; };
  const auto = [];
  // 自动核：报价 vs 最高限价
  const cap = yuan(f('最高限价')); const bidv = yuan(project.bid && project.bid.投标报价);
  if (cap && !bidv) auto.push({ level: 'orange', cat: '报价', text: `招标文件有最高限价 ${f('最高限价')}，但本项目还没填投标报价（在「② 项目信息」填）` });
  else if (cap && bidv) auto.push(bidv > cap ? { level: 'red', cat: '报价', text: `投标报价 ${project.bid.投标报价} 超过最高限价 ${f('最高限价')}，超限价一般按废标处理` }
    : { level: 'green', cat: '报价', text: `投标报价 ${project.bid.投标报价} 未超最高限价 ${f('最高限价')}` });
  else if (!cap) auto.push({ level: 'orange', cat: '报价', text: '没读到最高限价（或招标文件没写），无法自动核对报价是否超限' });
  const bz = f('投标保证金');
  auto.push(bz && /\d/.test(bz) ? { level: 'orange', cat: '保证金', text: `投标保证金 ${bz}：软件无法核对是否已缴/到账，请对照缴纳回单确认` }
    : { level: 'orange', cat: '保证金', text: '没读到投标保证金金额，请对照招标文件确认是否需要缴纳' });
  const checked = (project.disq && project.disq.checked) || {};
  for (const it of items) it.checked = !!checked[it.id];
  const pending = items.filter(i => !i.checked).length;
  return { auto, items, pending, red: auto.filter(a => a.level === 'red').length };
}

module.exports = { disqualifyCheck, catOf, yuan };
