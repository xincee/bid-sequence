// 业绩库（v1.7.5）：过往中标/完工项目入库；按招标文件对业绩的要求（年限/金额/数量）自动筛出可用业绩。
const MO = require('./monthly');
const { yuan } = require('./disqualify');
const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = s => (/^\d+$/.test(s) ? +s : CN[s] || 0);

// 从招标文件里「业绩」相关句子读出：近几年 / 起始日期 / 单项金额下限 / 需要几项
function parseAchReq(sentences) {
  const ss = (sentences || []).map(x => String(x).trim()).filter(x => /业绩/.test(x));
  if (!ss.length) return null;
  const req = { years: 0, since: '', minAmount: 0, count: 0, kind: '', evidence: ss.slice(0, 3) };
  for (const s of ss) {
    let m = s.match(/近\s*([一二两三四五六七八九十]|\d{1,2})\s*年/); if (m && !req.years) req.years = num(m[1]);
    m = s.match(/(20\d{2})\s*年\s*(\d{1,2})?\s*月?\s*(\d{1,2})?\s*日?\s*(?:以来|起|至今|之后)/);
    if (m && !req.since) req.since = `${m[1]}-${String(m[2] || 1).padStart(2, '0')}-${String(m[3] || 1).padStart(2, '0')}`;
    m = s.match(/(?:不少于|不低于|不小于|达到|超过|≥|大于)\s*(\d+(?:[.,]\d+)?\s*(?:亿元|万元|万|元))/);
    if (m) { const v = yuan(m[1]); if (v && v > req.minAmount) req.minAmount = v; }
    m = s.match(/(\d+|[一二两三四五六七八九十])\s*(?:项|个|份|宗)\s*(?:及以上)?(?:类似|同类|以上)?(?:工程|项目)?业绩/) || s.match(/业绩[^。；]{0,10}?(?:不少于|至少)\s*(\d+|[一二两三四五六七八九十])\s*(?:项|个|份|宗)/);
    if (m) req.count = Math.max(req.count, num(m[1]));
    m = s.match(/(?:类似|同类)(?:项目|工程)?[^，。；,]{0,24}/); if (m && !req.kind) req.kind = m[0];
  }
  if (!req.count) req.count = 1;
  return req;
}

const dateOf = a => MO.parseYmd(a.doneDate) || MO.parseYmd(a.signDate);

// 返回 { matched:[{...a, flags:[]}], excluded:[{...a, why}], need, enough }
function matchAch(list, req, bid) {
  const ref = bid || new Date();
  let from = null;
  if (req && req.years) { from = new Date(ref); from.setFullYear(from.getFullYear() - req.years); }
  if (req && req.since) { const d = MO.parseYmd(req.since); if (d && (!from || d > from)) from = d; }
  const matched = [], excluded = [];
  for (const a of list || []) {
    const flags = []; let why = '';
    const d = dateOf(a); const amt = (+a.amount || 0) * 1e4;
    if (req && from) { if (!d) flags.push('没填合同/竣工日期，无法核对年限'); else if (d < from) why = `日期 ${MO.ymd(d)} 早于要求的起点 ${MO.ymd(from)}`; }
    if (!why && req && req.minAmount) { if (!amt) flags.push('没填金额，无法核对金额'); else if (amt < req.minAmount) why = `金额 ${a.amount} 万元低于要求的 ${req.minAmount / 1e4} 万元`; }
    if (!why && !(a.files || []).length) flags.push('没有挂合同/验收证明文件');
    (why ? excluded.push({ ...a, why }) : matched.push({ ...a, flags }));
  }
  matched.sort((x, y) => (+y.amount || 0) - (+x.amount || 0));
  const need = req ? req.count : 0;
  const solid = matched.filter(m => !m.flags.some(f => /无法核对/.test(f))).length;
  return { matched, excluded, need, enough: solid >= need, solid };
}

module.exports = { parseAchReq, matchAch };
