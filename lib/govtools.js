// 政采与技术标辅助工具（v1.8.0）：
// 1. 工信部联企业〔2011〕300号 16个行业中小企业划型判定与《中小企业声明函》生成
// 2. 招标要求/★▲实质性条款点对点偏离表（.docx）生成
// 3. 评分办法/新点评审标准 -> 技术标大纲与本地素材库评分响应矩阵（.docx）生成
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, VerticalAlign, HeadingLevel, ShadingType,
} = require('docx');

// 工信部联企业〔2011〕300号《中小企业划型标准规定》16个标准行业
// 单位：employees（人），revenueWan（万元），assetsWan（万元）
// 规则：「以上」含本数，「以下」不含本数；
// 多指标行业：至少一项低于 max 上限即属于中小微型；达到 medium 全部下限为中型；达到 small 全部下限为小型；其余为微型。
const INDUSTRIES = [
  {
    id: 'agriculture',
    name: '农、林、牧、渔业',
    aliases: ['农林牧渔', '农、林、牧、渔', '农业', '林业', '牧业', '渔业'],
    metrics: ['revenueWan'],
    thresholds: { max: { revenueWan: 20000 }, medium: { revenueWan: 500 }, small: { revenueWan: 50 } },
    defaultKind: '货物',
    note: '营业收入20000万元以下为中小微型（500万元及以上中型，50万元及以上小型，50万元以下微型）',
  },
  {
    id: 'industry',
    name: '工业',
    aliases: ['采矿业', '制造业', '电力、热力、燃气及水生产和供应业', '生产制造', '货物制造'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 1000, revenueWan: 40000 }, medium: { employees: 300, revenueWan: 2000 }, small: { employees: 20, revenueWan: 300 } },
    defaultKind: '货物',
    note: '从业人员1000人以下或营业收入40000万元以下为中小微型（300人且2000万以上中型；20人且300万以上小型）',
  },
  {
    id: 'construction',
    name: '建筑业',
    aliases: ['施工', '建筑施工', '工程施工', '市政工程', '房建', '装修装饰'],
    metrics: ['revenueWan', 'assetsWan'],
    thresholds: { max: { revenueWan: 80000, assetsWan: 80000 }, medium: { revenueWan: 6000, assetsWan: 5000 }, small: { revenueWan: 300, assetsWan: 300 } },
    defaultKind: '工程',
    note: '营业收入80000万元以下或资产总额80000万元以下为中小微型（营收6000万且资产5000万以上中型；营收300万且资产300万以上小型）',
  },
  {
    id: 'wholesale',
    name: '批发业',
    aliases: ['批发'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 200, revenueWan: 40000 }, medium: { employees: 20, revenueWan: 5000 }, small: { employees: 5, revenueWan: 1000 } },
    defaultKind: '货物',
    note: '从业人员200人以下或营业收入40000万元以下为中小微型（20人且5000万以上中型；5人且1000万以上小型）',
  },
  {
    id: 'retail',
    name: '零售业',
    aliases: ['零售'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 300, revenueWan: 20000 }, medium: { employees: 50, revenueWan: 500 }, small: { employees: 10, revenueWan: 100 } },
    defaultKind: '货物',
    note: '从业人员300人以下或营业收入20000万元以下为中小微型（50人且500万以上中型；10人且100万以上小型）',
  },
  {
    id: 'transport',
    name: '交通运输业',
    aliases: ['交通运输', '物流运输', '道路运输', '水路运输', '航空运输'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 1000, revenueWan: 30000 }, medium: { employees: 300, revenueWan: 3000 }, small: { employees: 20, revenueWan: 200 } },
    defaultKind: '服务',
    note: '不含铁路运输业；从业人员1000人以下或营收30000万元以下为中小微型（300人且3000万以上中型；20人且200万以上小型）',
  },
  {
    id: 'warehousing',
    name: '仓储业',
    aliases: ['仓储', '物流仓储'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 200, revenueWan: 30000 }, medium: { employees: 100, revenueWan: 1000 }, small: { employees: 20, revenueWan: 100 } },
    defaultKind: '服务',
    note: '从业人员200人以下或营业收入30000万元以下为中小微型（100人且1000万以上中型；20人且100万以上小型）',
  },
  {
    id: 'postal',
    name: '邮政业',
    aliases: ['邮政', '快递'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 1000, revenueWan: 30000 }, medium: { employees: 300, revenueWan: 2000 }, small: { employees: 20, revenueWan: 100 } },
    defaultKind: '服务',
    note: '从业人员1000人以下或营业收入30000万元以下为中小微型（300人且2000万以上中型；20人且100万以上小型）',
  },
  {
    id: 'accommodation',
    name: '住宿业',
    aliases: ['住宿', '酒店', '宾馆'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 300, revenueWan: 10000 }, medium: { employees: 100, revenueWan: 2000 }, small: { employees: 10, revenueWan: 100 } },
    defaultKind: '服务',
    note: '从业人员300人以下或营业收入10000万元以下为中小微型（100人且2000万以上中型；10人且100万以上小型）',
  },
  {
    id: 'catering',
    name: '餐饮业',
    aliases: ['餐饮', '食堂', '配餐'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 300, revenueWan: 10000 }, medium: { employees: 100, revenueWan: 2000 }, small: { employees: 10, revenueWan: 100 } },
    defaultKind: '服务',
    note: '从业人员300人以下或营业收入10000万元以下为中小微型（100人且2000万以上中型；10人且100万以上小型）',
  },
  {
    id: 'telecom',
    name: '信息传输业',
    aliases: ['信息传输', '电信、互联网和相关服务', '电信', '互联网'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 2000, revenueWan: 100000 }, medium: { employees: 100, revenueWan: 1000 }, small: { employees: 10, revenueWan: 100 } },
    defaultKind: '服务',
    note: '从业人员2000人以下或营业收入100000万元以下为中小微型（100人且1000万以上中型；10人且100万以上小型）',
  },
  {
    id: 'software',
    name: '软件和信息技术服务业',
    aliases: ['软件', '信息技术', '软件开发', '系统集成', '信息系统', 'IT服务'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 300, revenueWan: 10000 }, medium: { employees: 100, revenueWan: 1000 }, small: { employees: 10, revenueWan: 50 } },
    defaultKind: '服务',
    note: '从业人员300人以下或营业收入10000万元以下为中小微型（100人且1000万以上中型；10人且50万以上小型）',
  },
  {
    id: 'realestate',
    name: '房地产开发经营',
    aliases: ['房地产', '房产开发'],
    metrics: ['revenueWan', 'assetsWan'],
    thresholds: { max: { revenueWan: 200000, assetsWan: 10000 }, medium: { revenueWan: 1000, assetsWan: 5000 }, small: { revenueWan: 100, assetsWan: 2000 } },
    defaultKind: '服务',
    note: '营业收入200000万元以下或资产总额10000万元以下为中小微型（营收1000万且资产5000万以上中型；营收100万且资产2000万以上小型）',
  },
  {
    id: 'property',
    name: '物业管理',
    aliases: ['物业', '物业服务'],
    metrics: ['employees', 'revenueWan'],
    thresholds: { max: { employees: 1000, revenueWan: 5000 }, medium: { employees: 300, revenueWan: 1000 }, small: { employees: 100, revenueWan: 500 } },
    defaultKind: '服务',
    note: '从业人员1000人以下或营业收入5000万元以下为中小微型（300人且1000万以上中型；100人且500万以上小型）',
  },
  {
    id: 'leasing',
    name: '租赁和商务服务业',
    aliases: ['租赁', '商务服务', '咨询', '招标代理', '会计', '法律服务', '广告'],
    metrics: ['employees', 'assetsWan'],
    thresholds: { max: { employees: 300, assetsWan: 120000 }, medium: { employees: 100, assetsWan: 8000 }, small: { employees: 10, assetsWan: 100 } },
    defaultKind: '服务',
    note: '从业人员300人以下或资产总额120000万元以下为中小微型（100人且8000万以上中型；10人且100万以上小型）',
  },
  {
    id: 'other',
    name: '其他未列明行业',
    aliases: ['其他', '未列明', '科学研究和技术服务业', '水利、环境和公共设施管理业', '居民服务', '修理', '文化、体育和娱乐业', '勘察设计', '监理'],
    metrics: ['employees'],
    thresholds: { max: { employees: 300 }, medium: { employees: 100 }, small: { employees: 10 } },
    defaultKind: '服务',
    note: '从业人员300人以下为中小微型（100人及以上中型，10人及以上小型，10人以下微型）',
  },
];

const METRIC_LABELS = {
  employees: { label: '从业人员', unit: '人' },
  revenueWan: { label: '营业收入', unit: '万元' },
  assetsWan: { label: '资产总额', unit: '万元' },
};

function findIndustry(input) {
  const q = String(input || '').trim();
  if (!q) return null;
  const norm = s => s.replace(/[、，,\s()（）]/g, '');
  const nq = norm(q);
  return INDUSTRIES.find(ind => ind.id === q || ind.name === q || norm(ind.name) === nq)
    || INDUSTRIES.find(ind => ind.aliases.some(a => norm(a) === nq || nq.includes(norm(a)) || norm(a).includes(nq)));
}

/**
 * 判定中小企业规模等级（工信部联企业〔2011〕300号）及政采资格
 * @param {{ industry: string, employees?: number, revenueWan?: number, assetsWan?: number, controlledByLarge?: boolean }} params
 * @returns {{ tier: string, eligible: boolean, reason: string, summary: string, industryName?: string }}
 */
function evaluateSme({ industry, employees, revenueWan, assetsWan, controlledByLarge = false } = {}) {
  const ind = findIndustry(industry);
  if (!ind) {
    return {
      tier: '未知',
      eligible: false,
      reason: `未识别行业「${industry || ''}」，请从工信部 16 个标准行业中选择`,
      summary: '行业未知，无法判定中小企业划型',
    };
  }

  const rawVals = {
    employees: employees === '' || employees === null || employees === undefined ? NaN : Number(employees),
    revenueWan: revenueWan === '' || revenueWan === null || revenueWan === undefined ? NaN : Number(revenueWan),
    assetsWan: assetsWan === '' || assetsWan === null || assetsWan === undefined ? NaN : Number(assetsWan),
  };

  const missingMetrics = ind.metrics.filter(m => !Number.isFinite(rawVals[m]) || rawVals[m] < 0);
  if (missingMetrics.length) {
    const names = missingMetrics.map(m => `${METRIC_LABELS[m].label}(${METRIC_LABELS[m].unit})`).join('、');
    return {
      tier: '未知',
      eligible: false,
      industryName: ind.name,
      reason: `「${ind.name}」划型需要提供有效的：${names}`,
      summary: `缺少${names}，无法判定划型`,
    };
  }

  const { max, medium, small } = ind.thresholds;
  const underCeiling = ind.metrics.some(m => rawVals[m] < max[m]);
  let tier;
  if (!underCeiling) {
    tier = '大型';
  } else if (ind.metrics.every(m => rawVals[m] >= medium[m])) {
    tier = '中型';
  } else if (ind.metrics.every(m => rawVals[m] >= small[m])) {
    tier = '小型';
  } else {
    tier = '微型';
  }

  const metricDetail = ind.metrics
    .map(m => `${METRIC_LABELS[m].label} ${rawVals[m]} ${METRIC_LABELS[m].unit}`)
    .join('，');

  if (tier === '大型') {
    return {
      tier,
      eligible: false,
      industryName: ind.name,
      reason: `${ind.name}（${metricDetail}）均达到或超过中小微上限，判定为大型企业。${ind.note}`,
      summary: `属于大型企业，不符合中小企业扶持资格`,
    };
  }

  if (controlledByLarge) {
    return {
      tier,
      eligible: false,
      industryName: ind.name,
      reason: `按${ind.name}标准（${metricDetail}）自身规模为${tier}企业，但存在大企业分支机构/控股股东为大企业/与大企业负责人为同一人的情形，按财库〔2020〕46号文不得享受中小企业政策优惠（严禁出具虚假声明）`,
      summary: `自身规模为${tier}企业，但受大型企业控制/关联，不具备申报资格`,
    };
  }

  return {
    tier,
    eligible: true,
    industryName: ind.name,
    reason: `按${ind.name}标准（${metricDetail}）判定为${tier}企业，且不属于大企业分支机构或控股情形。${ind.note}`,
    summary: `属于${tier}企业（${ind.name}），符合政府采购中小企业声明条件`,
  };
}

function getFieldStr(project, key) {
  const f = project && project.fields && project.fields[key];
  if (!f) return '';
  return typeof f === 'string' ? f.trim() : String(f.value || f.iso || '').trim();
}

function formatCnDate(dStr) {
  const s = String(dStr || '').trim();
  const m = s.match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
  const d = new Date();
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 生成《中小企业声明函》.docx
 */
async function generateSmeDocx({ params = {}, company = {}, project = {}, outPath }) {
  if (!outPath) throw new Error('缺少输出文件路径 outPath');
  const evaluation = evaluateSme(params);
  const ind = findIndustry(params.industry);
  const kind = params.kind || (ind && ind.defaultKind) || '服务';
  const buyer = params.buyer || getFieldStr(project, '招标人') || '（采购人名称）';
  const projectName = params.projectName || getFieldStr(project, '项目名称') || (project && project.name) || '（项目名称）';
  const targetName = params.targetName || getFieldStr(project, '标段') || projectName;
  const companyName = params.companyName || (company && company.投标人名称) || '（企业名称）';
  const industryLabel = evaluation.industryName || params.industry || '（采购文件中明确的所属行业）';
  const employees = params.employees !== undefined && params.employees !== '' ? String(params.employees) : '____';
  const revenueWan = params.revenueWan !== undefined && params.revenueWan !== '' ? String(params.revenueWan) : '____';
  const assetsWan = params.assetsWan !== undefined && params.assetsWan !== '' ? String(params.assetsWan) : '____';
  const tierLabel = params.tier || (evaluation.tier !== '未知' ? `${evaluation.tier}企业` : '（中型企业、小型企业、微型企业）');
  const signDate = formatCnDate(params.date || (project && project.bid && project.bid.投标日期));

  let titleSuffix = '（工程、服务）';
  let roleDesc = kind === '工程'
    ? '工程的施工单位全部为符合政策要求的中小企业'
    : '服务全部由符合政策要求的中小企业承接';
  let makerWord = kind === '工程' ? '承建' : '承接';
  if (kind === '货物') {
    titleSuffix = '（货物）';
    roleDesc = '提供的货物全部由符合政策要求的中小企业制造';
    makerWord = '制造';
  }

  const p = (text, opts = {}) => new Paragraph({
    alignment: opts.center ? AlignmentType.CENTER : (opts.right ? AlignmentType.RIGHT : AlignmentType.LEFT),
    spacing: { before: opts.before ?? 80, after: opts.after ?? 120, line: 360 },
    indent: opts.indent ? { firstLine: 480 } : undefined,
    children: [new TextRun({ text, font: '仿宋', size: opts.size || 24, bold: !!opts.bold })],
  });

  const doc = new Document({
    sections: [{
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1588, right: 1588 } },
      },
      children: [
        p(`中小企业声明函${titleSuffix}`, { center: true, bold: true, size: 32, before: 120, after: 300 }),
        p(`本公司（联合体）郑重声明，根据《政府采购促进中小企业发展管理办法》（财库〔2020〕46号）的规定，本公司（联合体）参加 ${buyer} 的 ${projectName} 采购活动，${roleDesc}。相关企业（含联合体中的中小企业、签订分包意向协议的中小企业）的具体情况如下：`, { indent: true }),
        p(`1. ${targetName}，属于 ${industryLabel}；${makerWord}企业为 ${companyName}，从业人员 ${employees} 人，营业收入为 ${revenueWan} 万元，资产总额为 ${assetsWan} 万元，属于 ${tierLabel}；`, { indent: true }),
        p('……', { indent: true }),
        p('以上企业，不属于大企业的分支机构，不存在控股股东为大企业的情形，也不存在与大企业的负责人为同一人的情形。', { indent: true }),
        p('本企业对上述声明内容的真实性负责。如有虚假，将依法承担相应责任。', { indent: true, after: 360 }),
        p(`企业名称（盖章）：${companyName}`, { right: true, before: 240 }),
        p(`日 期：${signDate}`, { right: true }),
      ],
    }],
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, await Packer.toBuffer(doc));

  return {
    outPath,
    evaluation,
    tier: evaluation.tier,
    eligible: evaluation.eligible,
    warning: evaluation.eligible ? undefined : evaluation.reason,
  };
}

// ---- 点对点偏离表生成 ----
function extractDeviationClauses(project = {}, overrides = {}) {
  const sec = project.sections || {};
  const priorityOrder = [
    '★实质性/否决条款',
    '资格要求',
    '技术要求',
    '商务要求',
    '业绩/人员/证书要求',
    '递交与密封要求',
    '要交的承诺',
    '投标文件组成',
  ];
  const orderedKeys = [
    ...priorityOrder.filter(k => Array.isArray(sec[k])),
    ...Object.keys(sec).filter(k => !priorityOrder.includes(k) && k !== '评分办法' && Array.isArray(sec[k])),
  ];

  const seen = new Set();
  const clauses = [];
  let seq = 1;

  const pushClause = (rawLine, sourceCat, forceSubstantial = false) => {
    const raw = String(rawLine || '').trim();
    if (raw.length < 4) return;
    const normKey = raw.replace(/[\s★▲，,。；;：:]/g, '').slice(0, 60);
    if (!normKey || seen.has(normKey)) return;
    seen.add(normKey);

    const hasStar = /★/.test(raw);
    const hasTri = /▲/.test(raw);
    const isVetoes = sourceCat === '★实质性/否决条款' || forceSubstantial || /否决|废标|无效|不予受理|拒收|实质性/.test(raw);
    const mark = hasStar ? '★ 实质性' : hasTri ? '▲ 重要' : (isVetoes ? '★ 实质性' : '一般条款');

    // 提取条款号
    let body = raw.replace(/^[★▲\s]+/, '').trim();
    let clauseNo = '';
    const numMatch = body.match(/^(第[一二三四五六七八九十\d]+条|\d+(?:\.\d+)+|[（(]\d+[)）]|\d+[、.．]|\[?\d+\]?)(?:\s+|(?=[★▲\u4e00-\u9fa5]))/);
    if (numMatch) {
      clauseNo = numMatch[1];
      body = body.slice(numMatch[0].length).replace(/^[★▲\s]+/, '').trim() || raw;
    } else {
      clauseNo = String(seq);
    }
    seq++;

    const ov = overrides[clauseNo] || (project.deviations && project.deviations[clauseNo]) || {};
    clauses.push({
      clauseNo,
      category: sourceCat,
      requirement: body,
      raw,
      mark,
      substantial: hasStar || hasTri || isVetoes,
      response: ov.response || '完全响应',
      note: ov.note || '无偏离',
    });
  };

  for (const cat of orderedKeys) {
    for (const line of sec[cat] || []) {
      pushClause(line, cat, cat === '★实质性/否决条款');
    }
  }
  // 补充新点评审标准中的必过条款/★▲条款
  for (const rev of (project.jx && project.jx.reviews) || []) {
    if (rev.mustPass || /[★▲]/.test((rev.name || '') + (rev.std || ''))) {
      const txt = [rev.name, rev.std].filter(Boolean).join('：');
      pushClause(txt, '新点评审标准', !!rev.mustPass);
    }
  }

  return clauses;
}

function makeTableCell(text, widthPct, { bold = false, center = false, shade = null, color = null, size = 20 } = {}) {
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    verticalAlign: VerticalAlign.CENTER,
    shading: shade ? { type: ShadingType.CLEAR, fill: shade } : undefined,
    children: String(text ?? '').split('\n').map(line => new Paragraph({
      alignment: center ? AlignmentType.CENTER : AlignmentType.LEFT,
      spacing: { before: 40, after: 40 },
      children: [new TextRun({ text: line, font: '宋体', size, bold, color })],
    })),
  });
}

/**
 * 生成技术/商务/实质性条款点对点响应偏离表 .docx
 */
async function generateDeviationDocx({ project = {}, outPath, overrides = {} }) {
  if (!outPath) throw new Error('缺少输出文件路径 outPath');
  const clauses = extractDeviationClauses(project, overrides);
  const projectName = getFieldStr(project, '项目名称') || (project && project.name) || '投标项目';
  const projectNo = getFieldStr(project, '项目编号');

  const headerRow = new TableRow({
    tableHeader: true,
    children: [
      makeTableCell('条款号', 10, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('招标要求', 42, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('实质性标记', 14, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('投标响应', 17, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('偏离说明', 17, { bold: true, center: true, shade: 'D9E2F3' }),
    ],
  });

  const dataRows = clauses.length
    ? clauses.map(c => new TableRow({
      children: [
        makeTableCell(c.clauseNo, 10, { center: true, shade: c.substantial ? 'FFF5F5' : null }),
        makeTableCell(c.requirement, 42, { shade: c.substantial ? 'FFF5F5' : null }),
        makeTableCell(c.mark, 14, { center: true, bold: c.substantial, color: c.substantial ? 'C00000' : '333333', shade: c.substantial ? 'FFF5F5' : null }),
        makeTableCell(c.response, 17, { center: true, shade: c.substantial ? 'FFF5F5' : null }),
        makeTableCell(c.note, 17, { center: true, shade: c.substantial ? 'FFF5F5' : null }),
      ],
    }))
    : [new TableRow({
      children: [
        makeTableCell('1', 10, { center: true }),
        makeTableCell('全面响应招标文件全部技术与商务要求', 42),
        makeTableCell('一般条款', 14, { center: true }),
        makeTableCell('完全响应', 17, { center: true }),
        makeTableCell('无偏离', 17, { center: true }),
      ],
    })];

  const doc = new Document({
    sections: [{
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } },
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 160 },
          children: [new TextRun({ text: `${projectName} 招标条款点对点响应偏离表`, font: '黑体', size: 32, bold: true })],
        }),
        ...(projectNo ? [new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
          children: [new TextRun({ text: `项目编号：${projectNo}`, font: '宋体', size: 22 })],
        })] : []),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...dataRows],
        }),
      ],
    }],
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, await Packer.toBuffer(doc));

  const substantialCount = clauses.filter(c => c.substantial).length;
  return {
    outPath,
    totalClauses: clauses.length,
    substantialCount,
    clauses,
  };
}

// ---- 技术标大纲与评分响应矩阵 ----
function tokenizeForMatch(text) {
  const s = String(text || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, ' ').trim();
  const tokens = new Set();
  for (const part of s.split(/\s+/)) {
    if (!part) continue;
    if (/^[A-Za-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.add(part.toLowerCase());
      continue;
    }
    if (part.length >= 2 && part.length <= 6) tokens.add(part);
    for (let i = 0; i < part.length - 1; i++) {
      tokens.add(part.slice(i, i + 2));
    }
  }
  return tokens;
}

function scoreSnippetMatch(itemText, snippet) {
  const itemTokens = tokenizeForMatch(itemText);
  if (!itemTokens.size) return 0;
  const tagText = Array.isArray(snippet.tags) ? snippet.tags.join(' ') : String(snippet.tags || '');
  const titleSet = tokenizeForMatch(`${snippet.title || ''} ${tagText} ${snippet.category || ''}`);
  const bodySet = tokenizeForMatch(snippet.content || '');
  let score = 0;
  for (const t of itemTokens) {
    if (titleSet.has(t)) score += 3;
    else if (bodySet.has(t)) score += 1;
  }
  // 完整标题/标签精确子串加权
  const flatItem = String(itemText || '').replace(/\s+/g, '');
  if (snippet.title && flatItem.includes(String(snippet.title).replace(/\s+/g, ''))) score += 8;
  for (const tg of Array.isArray(snippet.tags) ? snippet.tags : []) {
    const nt = String(tg || '').trim();
    if (nt.length >= 2 && flatItem.includes(nt)) score += 6;
  }
  return score;
}

function parseScoringLine(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line) return null;
  const scoreMatches = [...line.matchAll(/(\d+(?:\.\d+)?)\s*分/g)];
  let score = null;
  if (scoreMatches.length) {
    // 取最后一个明确分值或最大合理单项分
    const vals = scoreMatches.map(m => parseFloat(m[1])).filter(n => Number.isFinite(n) && n <= 100);
    if (vals.length) score = vals[vals.length - 1];
  }
  let title = line
    .replace(/^(?:\d+(?:\.\d+)*|[（(]\d+[)）]|[一二三四五六七八九十]+[、.．]|\d+[、.．])\s*/, '')
    .replace(/[（(][^（）()]*\d+(?:\.\d+)?\s*分[^（）()]*[)）]\s*$/, '')
    .split(/[：:。；;]/)[0]
    .trim();
  if (!title || title.length < 2) title = line.slice(0, 40);
  return { title, score, criteria: line };
}

/**
 * 解析评分办法 / jx 评审标准，生成技术标大纲并匹配本地素材片段库
 * @param {object} project
 * @param {Array<{ id: string, title: string, tags?: string[], category?: string, content: string }>} snippets
 */
function buildTechOutlineMatrix(project = {}, snippets = []) {
  const projectName = getFieldStr(project, '项目名称') || (project && project.name) || '投标项目';
  const rawItems = [];
  const seenTitle = new Set();

  const pushRaw = (title, score, criteria, source) => {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return;
    const key = cleanTitle.replace(/\s+/g, '');
    if (seenTitle.has(key)) return;
    seenTitle.add(key);
    rawItems.push({ title: cleanTitle, score, criteria: String(criteria || cleanTitle).trim(), source });
  };

  // 1) 从 project.sections['评分办法'] 提取
  for (const line of (project.sections && project.sections['评分办法']) || []) {
    const parsed = parseScoringLine(line);
    if (parsed) pushRaw(parsed.title, parsed.score, parsed.criteria, '评分办法');
  }

  // 2) 从 project.jx.reviews / project.reviews 提取技术/商务评分项
  const reviews = (project.jx && project.jx.reviews) || project.reviews || [];
  for (const rev of reviews) {
    const combined = `${rev.name || ''} ${rev.std || ''}`;
    if (!rev.mustPass || /分|技术|施工|方案|组织|进度|质量|安全|售后|服务/.test(combined)) {
      const parsed = parseScoringLine(combined);
      pushRaw(rev.name || (parsed && parsed.title), parsed ? parsed.score : null, rev.std || rev.name, '新点评审标准');
    }
  }

  const snipList = Array.isArray(snippets) ? snippets : [];
  let totalScore = 0;
  let matchedCount = 0;

  const items = rawItems.map((it, idx) => {
    if (Number.isFinite(it.score)) totalScore += it.score;
    const query = `${it.title} ${it.criteria}`;
    const ranked = snipList
      .map(sn => ({ sn, matchScore: scoreSnippetMatch(query, sn) }))
      .filter(x => x.matchScore >= 3)
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 3);

    const matchedSnippets = ranked.map(r => ({
      id: r.sn.id,
      title: r.sn.title,
      category: r.sn.category || '',
      score: r.matchScore,
      excerpt: String(r.sn.content || '').slice(0, 120),
      content: String(r.sn.content || ''),
    }));
    const best = ranked[0] ? ranked[0].matchScore : 0;
    const coverage = best >= 6 ? 'matched' : (best >= 3 ? 'partial' : 'missing');
    if (matchedSnippets.length) matchedCount++;

    return {
      index: idx + 1,
      chapter: `第${idx + 1}章 ${it.title}`,
      title: it.title,
      score: it.score,
      criteria: it.criteria,
      source: it.source,
      coverage,
      matchedSnippets,
      suggestedContent: matchedSnippets.length
        ? matchedSnippets.map(m => `【素材：${m.title}】\n${m.content}`).join('\n\n')
        : '【待补充编制】请结合本项评分标准与项目实际补充技术方案内容。',
    };
  });

  return {
    projectName,
    totalItems: items.length,
    totalScore: Math.round(totalScore * 100) / 100,
    matchedCount,
    missingCount: items.length - matchedCount,
    items,
  };
}

/**
 * 导出技术标大纲与评分响应矩阵 .docx
 */
async function generateTechMatrixDocx({ project = {}, snippets = [], outPath }) {
  if (!outPath) throw new Error('缺少输出文件路径 outPath');
  const matrix = buildTechOutlineMatrix(project, snippets);

  const headerRow = new TableRow({
    tableHeader: true,
    children: [
      makeTableCell('序号', 8, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('评分点 / 大纲章节', 26, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('分值', 8, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('评审标准', 28, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('匹配素材片段', 18, { bold: true, center: true, shade: 'D9E2F3' }),
      makeTableCell('覆盖状态', 12, { bold: true, center: true, shade: 'D9E2F3' }),
    ],
  });

  const rows = matrix.items.length
    ? matrix.items.map(it => {
      const statusLabel = it.coverage === 'matched' ? '已匹配' : (it.coverage === 'partial' ? '部分匹配' : '待补充');
      const statusColor = it.coverage === 'missing' ? 'C00000' : (it.coverage === 'partial' ? 'B45F06' : '274E13');
      const snipText = it.matchedSnippets.length ? it.matchedSnippets.map(s => s.title).join('\n') : '（无匹配片段）';
      return new TableRow({
        children: [
          makeTableCell(String(it.index), 8, { center: true }),
          makeTableCell(it.chapter, 26, { bold: true }),
          makeTableCell(it.score !== null ? `${it.score}分` : '-', 8, { center: true }),
          makeTableCell(it.criteria, 28),
          makeTableCell(snipText, 18),
          makeTableCell(statusLabel, 12, { center: true, bold: true, color: statusColor }),
        ],
      });
    })
    : [new TableRow({
      children: [
        makeTableCell('1', 8, { center: true }),
        makeTableCell('第1章 技术方案总述', 26),
        makeTableCell('-', 8, { center: true }),
        makeTableCell('暂未从招标文件解析出评分明细，可手动补充评分项', 28),
        makeTableCell('（无）', 18),
        makeTableCell('待补充', 12, { center: true }),
      ],
    })];

  const detailParagraphs = [];
  for (const it of matrix.items) {
    detailParagraphs.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 240, after: 100 },
      children: [new TextRun({ text: `${it.chapter}${it.score !== null ? `（${it.score}分）` : ''}`, font: '黑体', size: 28, bold: true })],
    }));
    detailParagraphs.push(new Paragraph({
      spacing: { after: 80 },
      children: [new TextRun({ text: `评审要点：${it.criteria}`, font: '宋体', size: 21, color: '555555' })],
    }));
    for (const para of it.suggestedContent.split(/\n+/)) {
      detailParagraphs.push(new Paragraph({
        spacing: { after: 80, line: 320 },
        children: [new TextRun({ text: para, font: '宋体', size: 22 })],
      }));
    }
  }

  const doc = new Document({
    sections: [{
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } },
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 140 },
          children: [new TextRun({ text: `${matrix.projectName} 技术标大纲与评分响应矩阵`, font: '黑体', size: 32, bold: true })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
          children: [new TextRun({
            text: `评分项数：${matrix.totalItems} 项 | 识别总分：${matrix.totalScore} 分 | 已匹配素材：${matrix.matchedCount} 项 | 待补充：${matrix.missingCount} 项`,
            font: '宋体',
            size: 21,
            color: '444444',
          })],
        }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...rows],
        }),
        ...detailParagraphs,
      ],
    }],
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, await Packer.toBuffer(doc));

  return { outPath, matrix };
}

module.exports = {
  INDUSTRIES,
  evaluateSme,
  generateSmeDocx,
  extractDeviationClauses,
  generateDeviationDocx,
  buildTechOutlineMatrix,
  generateTechMatrixDocx,
  findIndustry,
};
