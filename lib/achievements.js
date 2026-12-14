// 业绩库（v1.7.5）：过往中标/完工项目入库；按招标文件对业绩的要求（年限/金额/数量/类别/规模）自动筛出可用业绩。
const MO = require('./monthly');
const { yuan } = require('./disqualify');
const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = s => (/^\d+$/.test(s) ? +s : CN[s] || 0);

const CAT_GROUPS = [
  { key: '房建', re: /房建|房屋建筑|建筑工程|土建|住宅|教学楼|办公楼|厂房|医院|学校|综合楼|钢结构|安置房|宿舍|场馆/ },
  { key: '装饰装修', re: /装饰|装修|幕墙|室内改造|精装修/ },
  { key: '市政', re: /市政|城市道路|市政道路|排水|排污|污水|雨水|给水管网|管网|雨污分流|综合管廊|城市桥梁|市政公用|路灯|照明/ },
  { key: '公路', re: /公路|高速公路|省道|县道|乡道|村道|路基|路面|交通工程|桥梁|隧道/ },
  { key: '水利', re: /水利|水电|河道|堤防|水库|灌区|泵站|防洪|排涝|农田水利|高标准农田|水土保持/ },
  { key: '园林绿化', re: /园林|绿化|景观|苗木|生态修复|公园绿化/ },
  { key: '电力机电', re: /电力|变电|输电|配电|供电|机电安装|弱电|智能化|消防|暖通|空调|电梯|光伏/ },
  { key: '环保', re: /环保|环境治理|垃圾处理|污水处理厂|大气|土壤修复|生态环保/ },
  { key: '信息化', re: /信息化|软件|系统集成|智慧|大数据|平台|运维/ },
  { key: '勘察设计监理', re: /勘察|设计|监理|咨询|造价/ },
];

function catsOf(text) {
  const s = String(text || '');
  if (!s.trim()) return [];
  const hits = CAT_GROUPS.filter(g => g.re.test(s)).map(g => g.key);
  if (!hits.length && /道路/.test(s)) return ['市政', '公路'];
  return hits;
}

const SCALE_UNITS = [
  { metric: '面积', kw: /建筑面积|占地面积|总面积|面积/, unitRe: /^(万平方米|万㎡|平方米|㎡|m²|m2)$/i, scale: u => (/^万/.test(u) ? 1e4 : 1) },
  { metric: '长度', kw: /全长|长度|道路长度|管线长度|里程|跨度|单跨|高度|桥梁/, unitRe: /^(公里|千米|km|米|m|毫米|mm)$/i, scale: u => (/^(?:公里|千米|km)$/i.test(u) ? 1000 : /^(?:毫米|mm)$/i.test(u) ? 0.001 : 1) },
  { metric: '管径', kw: /管径|口径/, unitRe: /^(毫米|mm|厘米|cm)$/i, scale: u => (/^(?:厘米|cm)$/i.test(u) ? 10 : 1) },
  { metric: '处理/库容', kw: /日处理|处理规模|库容|蓄水量/, unitRe: /^(万吨|吨|t|万立方米|立方米|m³|m3)$/i, scale: u => (/^万/.test(u) ? 1e4 : 1) },
  { metric: '装机/功率', kw: /装机容量|容量|功率/, unitRe: /^(兆瓦|MW|千瓦|kW)$/i, scale: u => (/^(?:兆瓦|MW)$/i.test(u) ? 1000 : 1) },
  { metric: '层数', kw: /层数|地上|地下/, unitRe: /^层$/, scale: () => 1 },
];

function extractScales(text) {
  const s = String(text || '');
  if (!s.trim()) return [];
  const out = [];
  const re = /(?:(建筑面积|占地面积|总面积|面积|全长|道路长度|管线长度|长度|里程|跨度|单跨|高度|管径|口径|日处理|处理规模|库容|装机容量|功率|规模)[^，。；,\n]{0,14}?)?(?:不少于|不低于|不小于|达到|超过|大于|≥|>=|约)?\s*(\d+(?:\.\d+)?)\s*(万平方米|万㎡|平方米|㎡|m²|m2|公里|千米|km|米|m|毫米|mm|厘米|cm|万吨|吨|t|万立方米|立方米|m³|m3|兆瓦|MW|千瓦|kW|层)(?![A-Za-z0-9])/gi;
  for (const m of s.matchAll(re)) {
    const label = m[1] || '';
    const val = parseFloat(m[2]);
    const unit = m[3];
    if (!Number.isFinite(val)) continue;
    const def = SCALE_UNITS.find(u => u.unitRe.test(unit) && (!label || label === '规模' || u.kw.test(label)))
      || SCALE_UNITS.find(u => u.unitRe.test(unit));
    if (!def) continue;
    // 单个「米」避免误把“项目/玉米”等匹配掉，已由 (?![A-Za-z0-9]) 和中文语境限制，若无label且单位是单字符m/t则跳过防误判
    if (!label && /^(?:m|t)$/i.test(unit)) continue;
    out.push({ metric: def.metric, val, unit, normVal: val * def.scale(unit), raw: `${m[2]}${unit}` });
  }
  const dn = s.match(/DN\s*(\d+)/i);
  if (dn) out.push({ metric: '管径', val: +dn[1], unit: 'mm', normVal: +dn[1], raw: `DN${dn[1]}` });
  return out;
}

function customKeywords(kindText) {
  return String(kindText || '')
    .split(/[\s、，,。；;（）()【】\[\]/]+/)
    .map(t => t.replace(/类似|同类|工程|项目|业绩|施工|采购|服务|相关|要求|具有|完成|不少于|不低于|及以上|以上|以下/g, '').trim())
    .filter(t => t.length >= 2 && !/^\d+(?:\.\d+)?(?:万|亿|元|年|项|个|㎡|米)?$/.test(t));
}

// 从招标文件里「业绩」相关句子读出：近几年 / 起始日期 / 单项金额下限 / 需要几项 / 类别 / 规模
function parseAchReq(sentences) {
  const ss = (sentences || []).map(x => String(x).trim()).filter(x => /业绩/.test(x));
  if (!ss.length) return null;
  const req = { years: 0, since: '', minAmount: 0, count: 0, kind: '', scales: [], evidence: ss.slice(0, 3) };
  for (const s of ss) {
    let m = s.match(/近\s*([一二两三四五六七八九十]|\d{1,2})\s*年/); if (m && !req.years) req.years = num(m[1]);
    m = s.match(/(20\d{2})\s*年\s*(\d{1,2})?\s*月?\s*(\d{1,2})?\s*日?\s*(?:以来|起|至今|之后)/);
    if (m && !req.since) req.since = `${m[1]}-${String(m[2] || 1).padStart(2, '0')}-${String(m[3] || 1).padStart(2, '0')}`;
    m = s.match(/(?:不少于|不低于|不小于|达到|超过|≥|大于)\s*(\d+(?:[.,]\d+)?\s*(?:亿元|万元|万|元))/);
    if (m) { const v = yuan(m[1]); if (v && v > req.minAmount) req.minAmount = v; }
    m = s.match(/(\d+|[一二两三四五六七八九十])\s*(?:项|个|份|宗)\s*(?:及以上)?(?:类似|同类|以上)?(?:工程|项目)?业绩/) || s.match(/业绩[^。；]{0,10}?(?:不少于|至少)\s*(\d+|[一二两三四五六七八九十])\s*(?:项|个|份|宗)/);
    if (m) req.count = Math.max(req.count, num(m[1]));
    if (!req.kind) {
      const mAfter = s.match(/(?:类似|同类)(?:项目|工程)?[^，。；,]{0,24}/);
      const mBefore = s.match(/([^\s，。；,]{2,20}?)(?:类似|同类)(?:工程|项目)?业绩/) || s.match(/具有[^，。；,]{0,12}?([^\s，。；,]{2,16}(?:工程|项目))[^\s，。；,]{0,6}业绩/);
      if (mAfter && catsOf(mAfter[0]).length) req.kind = mAfter[0];
      else if (mBefore && catsOf(mBefore[1]).length) req.kind = mBefore[1];
      else if (mAfter) req.kind = mAfter[0];
    }
    const sc = extractScales(s);
    if (sc.length) req.scales.push(...sc);
  }
  if (!req.count) req.count = 1;
  return req;
}

const dateOf = a => MO.parseYmd(a.doneDate) || MO.parseYmd(a.signDate);

// 返回 { matched:[{...a, flags:[]}], excluded:[{...a, why}], need, enough, solid }
function matchAch(list, req, bid) {
  const ref = bid || new Date();
  let from = null;
  if (req && req.years) { from = new Date(ref); from.setFullYear(from.getFullYear() - req.years); }
  if (req && req.since) { const d = MO.parseYmd(req.since); if (d && (!from || d > from)) from = d; }

  const reqKind = req && req.kind ? String(req.kind) : '';
  const reqEv = (req && req.evidence ? req.evidence.join(' ') : '');
  const reqTypeSrc = catsOf(reqKind).length ? reqKind : (reqKind || reqEv);
  const reqCats = catsOf(reqTypeSrc);
  const reqKws = (!reqCats.length && reqKind) ? customKeywords(reqKind) : [];
  const reqScales = [
    ...(Array.isArray(req && req.scales) ? req.scales : []),
    ...extractScales([reqKind, req && req.scale, ...(req && req.evidence ? req.evidence : [])].filter(Boolean).join(' ')),
  ];

  const matched = [], excluded = [];
  for (const a of list || []) {
    const flags = []; let why = '';
    const d = dateOf(a); const amt = (+a.amount || 0) * 1e4;
    if (req && from) { if (!d) flags.push('没填合同/竣工日期，无法核对年限'); else if (d < from) why = `日期 ${MO.ymd(d)} 早于要求的起点 ${MO.ymd(from)}`; }
    if (!why && req && req.minAmount) { if (!amt) flags.push('没填金额，无法核对金额'); else if (amt < req.minAmount) why = `金额 ${a.amount} 万元低于要求的 ${req.minAmount / 1e4} 万元`; }

    // 类别/类型核对
    if (!why && (reqCats.length || reqKws.length)) {
      const achText = [a.category, a.name, a.scope, a.scale, a.note].filter(Boolean).join(' ');
      const achCats = catsOf(achText);
      if (reqCats.length) {
        if (!achCats.length) flags.push(`未标注业绩类别/工程范围，无法核对是否符合「${reqKind || reqCats.join('/')}」`);
        else if (!reqCats.some(c => achCats.includes(c))) why = `类别不符：要求「${reqKind || reqCats.join('/')}」，该业绩为「${achCats.join('/')}」`;
      } else if (reqKws.length) {
        const hitKw = reqKws.some(kw => achText.includes(kw));
        if (!hitKw) {
          if (a.category || a.scope) why = `类别不符：要求「${reqKind}」，该业绩为「${a.category || a.scope}」`;
          else flags.push(`未标注与「${reqKind}」相关的工程范围，无法核对类型`);
        }
      }
    }

    // 规模指标核对（如 建筑面积、长度、管径 等）
    if (!why && reqScales.length) {
      const achScaleText = [a.scale, a.scope, a.name, a.note].filter(Boolean).join(' ');
      const achScales = extractScales(achScaleText);
      for (const rs of reqScales) {
        const sameMetric = achScales.filter(as => as.metric === rs.metric);
        if (!sameMetric.length) {
          flags.push(`未填${rs.metric}规模指标（要求不少于${rs.raw}），无法核对规模`);
        } else if (Math.max(...sameMetric.map(m => m.normVal)) < rs.normVal) {
          why = `规模不符：${rs.metric}低于要求的 ${rs.raw}`;
          break;
        }
      }
    }

    if (!why && !(a.files || []).length) flags.push('没有挂合同/验收证明文件');
    (why ? excluded.push({ ...a, why }) : matched.push({ ...a, flags }));
  }
  matched.sort((x, y) => (+y.amount || 0) - (+x.amount || 0));
  const need = req ? req.count : 0;
  const solid = matched.filter(m => !m.flags.some(f => /无法核对|不符/.test(f))).length;
  return { matched, excluded, need, enough: solid >= need, solid };
}

module.exports = { parseAchReq, matchAch, extractScales, catsOf };
