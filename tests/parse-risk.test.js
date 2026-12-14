const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');

const W = require('../lib/workspace');
const P = require('../lib/parse');
const EX = require('../lib/extract');
const BX = require('../lib/biaoxun');
const DQ = require('../lib/disqualify');
const PC = require('../lib/pricecheck');
const PS = require('../lib/persons');
const AN = require('../lib/analyze');
const MO = require('../lib/monthly');
const OC = require('../lib/occupancy');
const AC = require('../lib/achievements');
const PRE = require('../lib/precheck');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bw-parse-risk-'));
}

// 构造合法极简 PDF 1.4（可指定内容流，用于验证 pdfText 坐标排序与 needsOcr）
function buildMinimalPdf(contentStreamText) {
  const objects = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  objects.push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n');
  const streamBytes = Buffer.byteLength(contentStreamText, 'latin1');
  objects.push(`4 0 obj\n<< /Length ${streamBytes} >>\nstream\n${contentStreamText}\nendstream\nendobj\n`);
  objects.push('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

// -------------------- 1. lib/workspace.js --------------------
test('workspace: parseCnDate & parseCnDateIso handle all date formats and objects', () => {
  assert.equal(W.parseCnDateIso('2026-11-15'), '2026-11-15');
  assert.equal(W.parseCnDateIso('2026/5/3'), '2026-05-03');
  assert.equal(W.parseCnDateIso('2026年3月9日 09时30分'), '2026-03-09');
  assert.equal(W.parseCnDateIso({ value: '2026年12月1日', iso: '' }), '2026-12-01');
  assert.equal(W.parseCnDateIso({ value: '旧值', iso: '2026-12-20 14:00' }), '2026-12-20');

  const d = W.parseCnDate('2026年11月15日下午2时30分');
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 10);
  assert.equal(d.getDate(), 15);
  assert.equal(d.getHours(), 14);
  assert.equal(d.getMinutes(), 30);

  const ts = new Date(2026, 6, 8, 10, 0, 0).getTime();
  assert.equal(W.parseCnDateIso(ts), '2026-07-08');
  assert.equal(W.parseCnDateIso(Math.floor(ts / 1000)), '2026-07-08');
  assert.equal(W.parseCnDateIso('20260708'), '2026-07-08');

  assert.equal(W.parseCnDate('2026-02-30'), null);
  assert.equal(W.parseCnDate(''), null);
  assert.equal(W.parseCnDate('待定'), null);
  assert.equal(W.parseCnDateIso('待定'), '');
});

test('workspace: toRelPath & resolveRelPath support portable relative and legacy absolute paths', () => {
  const base = path.resolve('f:\\项目\\标序\\test-workspace');
  const inside = path.join(base, '01 营业执照', 'license.pdf');
  const rel = W.toRelPath(base, inside);
  assert.equal(rel, '01 营业执照/license.pdf');
  assert.equal(W.toRelPath(base, rel), '01 营业执照/license.pdf');
  assert.equal(W.resolveRelPath(base, rel), inside);

  const legacyAbs = path.resolve('C:\\legacy\\old-data\\cert.pdf');
  assert.equal(W.resolveRelPath(base, legacyAbs), legacyAbs);
  const outside = path.resolve('D:\\external\\doc.pdf');
  assert.equal(W.toRelPath(base, outside), outside);
});

// -------------------- 2. lib/parse.js --------------------
test('parse: pdfText sorts by Y descending (with tolerance) then X ascending, and sets needsOcr on empty PDF', async () => {
  const dir = makeTempDir();
  try {
    // 故意乱序写入 PDF 流：先写底部行(y=500)，再写顶部右侧(y=700,x=220)，最后写顶部左侧(y=701.5,x=50)
    const scrambled = [
      'BT /F1 12 Tf 1 0 0 1 50 500 Tm (Row2_Bottom) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 220 700 Tm (Right) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 50 701.5 Tm (Left-) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 50 701.5 Tm (Left-) Tj ET',
    ].join('\n');
    const pdfPath = path.join(dir, 'scrambled.pdf');
    fs.writeFileSync(pdfPath, buildMinimalPdf(scrambled));

    const res = await P.extractText(pdfPath);
    assert.equal(res.needsOcr, false);
    const lines = res.text.split('\n').map(l => l.trim()).filter(Boolean);
    assert.equal(lines[0], 'Left- Right');
    assert.equal(lines[1], 'Row2_Bottom');

    const emptyPdf = path.join(dir, 'scan.pdf');
    fs.writeFileSync(emptyPdf, buildMinimalPdf(''));
    const scanRes = await P.extractText(emptyPdf);
    assert.equal(scanRes.needsOcr, true);
    assert.ok(scanRes.warn.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parse: extractText & readBidPrice handle xlsx workbooks and GBK txt fallback', async () => {
  const dir = makeTempDir();
  try {
    const xlsxPath = path.join(dir, 'bid-quote.xlsx');
    const wb = new ExcelJS.Workbook();
    const s1 = wb.addWorksheet('投标总价');
    s1.addRow(['工程名称', '某县市政道路改造工程']);
    s1.addRow(['标段名称', '一标段']);
    s1.addRow(['投标总价（小写）', { formula: 'SUM(1,2)', result: 1234567.89 }]);
    s1.addRow(['投标总价（大写）', { richText: [{ text: '壹佰贰拾叁万肆仟伍佰' }, { text: '陆拾柒元捌角玖分' }] }]);
    s1.addRow(['编制日期', new Date(Date.UTC(2026, 10, 15))]);

    const s2 = wb.addWorksheet('单位工程报价汇总表');
    s2.addRow(['序号', '工程名称', '金额（元）']);
    s2.addRow(['1', '道路工程', 800000]);
    s2.addRow(['1.1', '路基土石方', 300000]);
    s2.addRow(['2', '排水工程', 434567.89]);
    s2.addRow(['合计', '', 1234567.89]);
    await wb.xlsx.writeFile(xlsxPath);

    const ex = await P.extractText(xlsxPath);
    const bid = P.readBidPrice(ex.text);
    assert.equal(bid.投标报价, '1234567.89');
    assert.equal(bid.大写, '壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分');
    assert.equal(bid.工程名称, '某县市政道路改造工程');
    assert.equal(bid.标段, '一标段');
    assert.equal(bid.编制日期, '2026-11-15');
    assert.equal(bid.isPriceFile, true);
    assert.equal(bid.items.length, 2);
    assert.equal(bid.items[0].amount, '800000');
    assert.equal(bid.items[1].amount, '434567.89');

    // 伪装为 .xls 的 HTML 表格与重命名 xlsx 也应可解析
    const htmlXls = path.join(dir, 'quote.xls');
    fs.writeFileSync(htmlXls, '<table><tr><td>投标总价（小写）</td><td>500000</td></tr><tr><td>投标总价（大写）</td><td>伍拾万元整</td></tr></table>', 'utf8');
    const htmlEx = await P.extractText(htmlXls);
    const htmlBid = P.readBidPrice(htmlEx.text);
    assert.equal(htmlBid.投标报价, '500000');
    assert.equal(htmlBid.大写, '伍拾万元整');

    // GBK 编码 txt 回退解码（测试中文：「招标文件测试」GBK字节）
    // 测(B2 E2) 试(CA D4) 文(CE C4) 件(BC FE)
    const gbkPath = path.join(dir, 'gbk-note.txt');
    fs.writeFileSync(gbkPath, Buffer.from([0xB2, 0xE2, 0xCA, 0xD4, 0xCE, 0xC4, 0xBC, 0xFE]));
    const txtRes = await P.extractText(gbkPath);
    assert.equal(txtRes.text, '测试文件');
    assert.ok(!txtRes.text.includes('\uFFFD'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -------------------- 3. lib/extract.js --------------------
test('extract: applyClarifications updates plainClar sections and captures independent deadlines; mergeClarText propagates updates', () => {
  const baseText = [
    '项目名称：XX县道路工程',
    '投标截止时间：2026年11月10日9时30分',
    '开标时间：2026年11月10日9时30分',
    '投标有效期：60日历天',
    '一、投标人的资格要求',
    '1. 具备市政公用工程施工总承包三级资质。',
  ].join('\n');

  const base = EX.extractRequirements(baseText);
  const clarTexts = [{
    name: '澄清补遗1号.pdf',
    text: [
      '1. 投标截止时间修改为2026年11月18日9时00分；开标时间修改为2026年11月18日14时30分；投标保证金到账截止时间修改为2026年11月17日17时00分。',
      '2. 原资格要求中市政三级资质现修改为：须具备市政公用工程施工总承包二级及以上资质。',
      '3. ★投标人未按要求提供近6个月社保证明的，按废标处理。',
      '4. 投标有效期：90日历天。',
    ].join('\n'),
  }];

  const updated = EX.applyClarifications(base, clarTexts);
  assert.equal(updated.fields['投标截止时间'].iso, '2026-11-18 09:00');
  assert.equal(updated.fields['开标时间'].iso, '2026-11-18 14:30');
  assert.equal(updated.fields['保证金截止'].iso, '2026-11-17 17:00');
  assert.equal(updated.fields['投标截止时间'].clarified, true);
  assert.equal(updated.fields['开标时间'].clarified, true);
  assert.equal(updated.fields['保证金截止'].clarified, true);

  assert.ok(updated.sections['资格要求'].some(l => l.startsWith('【澄清变动】') && l.includes('市政公用工程施工总承包二级')));
  assert.ok(updated.sections['★实质性/否决条款'].some(l => l.startsWith('【澄清变动】') && l.includes('社保证明')));

  const merged = EX.mergeClarText(baseText, clarTexts);
  const extras = EX.extractExtras(merged);
  assert.equal(extras.fields['投标有效期'], '90日历天');
  const special = EX.extractSpecial(merged);
  assert.ok(special.some(s => s.label.includes('近6个月社保证明')));

  // 逗号分隔多项时间修改也应各自独立捕获
  const commaClar = EX.applyClarifications(base, [{
    name: '补遗2.txt',
    text: '投标截止时间修改为2026年12月01日9时00分，开标时间修改为2026年12月01日10时30分，保证金截止时间修改为2026年11月30日17时00分。',
  }]);
  assert.equal(commaClar.fields['投标截止时间'].iso, '2026-12-01 09:00');
  assert.equal(commaClar.fields['开标时间'].iso, '2026-12-01 10:30');
  assert.equal(commaClar.fields['保证金截止'].iso, '2026-11-30 17:00');
});

// -------------------- 4. lib/biaoxun.js --------------------
test('biaoxun: parses Chinese/string bid dates and normalizes amount/deposit without duplicate 万元', async () => {
  const dir = makeTempDir();
  try {
    const bxPath = path.join(dir, 'biaoxun.xlsx');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('市政');
    ws.addRow(['标记', '开标日期', '开标时间', '项目名称', '项目金额', '保证金', '资质', '备注']);
    ws.addRow(['告', '2026年11月25日', '9时30分', '遂川县某市政道路工程', '1250万元', '20万', '市政二级', '建造师、施工员社保']);
    ws.addRow(['', '2026/12/03', '14:00', '泰和县某排水管网工程', '500000元', 10, '市政三级', '']);
    await wb.xlsx.writeFile(bxPath);

    const items = await BX.parseBiaoxun(bxPath);
    assert.equal(items.length, 2);
    assert.equal(items[0].date, '2026-11-25');
    assert.equal(items[0].time, '09:30');
    assert.equal(items[0].amount, '1250');
    assert.equal(items[0].deposit, '20');
    assert.equal(items[0].amount + '万元', '1250万元');
    assert.equal(items[0].deposit + '万元', '20万元');

    assert.equal(items[1].date, '2026-12-03');
    assert.equal(items[1].amount, '50');
    assert.equal(items[1].deposit, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -------------------- 5. lib/disqualify.js & lib/pricecheck.js --------------------
test('disqualify & pricecheck: yuan() prioritizes currency units over 第1标段/2026年; checkDeposit & structured items', () => {
  assert.equal(DQ.yuan('第1标段最高投标限价：1200万元'), 12000000);
  assert.equal(DQ.yuan('2026年预算金额50.5万元'), 505000);
  assert.equal(DQ.yuan('1.5亿元'), 150000000);
  assert.equal(DQ.yuan('第2标段控制价 800000'), 800000);
  assert.equal(DQ.yuan('第1标段'), null);
  assert.equal(DQ.yuan('2026年'), null);

  // 现金保证金非基本户 -> 红；电子保函有效期不足投标有效期+30天 -> 红；合格电子保函 -> 绿
  const badCash = DQ.checkDeposit({
    fields: { 投标保证金: '20万元', 开标时间: '2026-12-20 09:00' },
    deposit: { method: '现金', fromBasicAccount: false, receiptNo: '' },
  });
  assert.equal(badCash.ok, false);
  assert.ok(badCash.checks.some(c => c.level === 'red' && c.text.includes('基本存款账户')));

  const shortGuarantee = DQ.checkDeposit({
    fields: { 投标保证金: '20万元', 开标时间: '2026-12-01 09:00', 投标有效期: '90日历天' },
    deposit: { method: '电子保函', lotBound: true, receiptNo: 'BG-001', guaranteeExpiry: '2027-03-10' },
  });
  assert.equal(shortGuarantee.ok, false);
  assert.ok(shortGuarantee.checks.some(c => c.level === 'red' && c.text.includes('投标有效期(90天)+30天')));

  const goodGuarantee = DQ.checkDeposit({
    fields: { 投标保证金: '20万元', 开标时间: '2026-12-01 09:00', 投标有效期: '90日历天' },
    deposit: { method: '电子保函', lotBound: true, receiptNo: 'BG-002', guaranteeExpiry: '2027-04-05' },
  });
  assert.equal(goodGuarantee.ok, true);
  assert.equal(goodGuarantee.red, 0);

  const dqRes = DQ.disqualifyCheck({
    fields: { 最高限价: '第1标段：100万元', 投标保证金: '2万元', 开标时间: '2026-12-01' },
    bid: { 投标报价: '950000' },
    deposit: { method: '电子保函', lotBound: false },
    sections: {},
  });
  assert.ok(dqRes.auto.some(a => a.level === 'green' && a.cat === '报价'));
  assert.ok(dqRes.auto.some(a => a.level === 'red' && a.cat === '保证金'));

  // priceCheck 使用修复后的 yuan()、支持千分位逗号、标签行及结构化 items
  const pc1 = PC.priceCheck({
    total: '950,000.00',
    upper: '玖拾伍万元整',
    capText: '第1标段最高限价：100万元',
    items: [{ name: '土建', amount: '600,000.00' }, { name: '安装', amount: 350000 }],
  });
  assert.ok(!pc1.some(x => x.level === 'red'));
  assert.ok(pc1.some(x => x.level === 'green' && x.text.includes('大小写一致')));
  assert.ok(pc1.some(x => x.level === 'green' && x.text.includes('分项合计')));
  assert.ok(pc1.some(x => x.level === 'green' && x.text.includes('未超最高限价')));

  const pc2 = PC.priceCheck({
    total: '950000',
    upper: '玖拾伍万元整',
    capText: '2026年控制价100万元',
    itemsText: '土建工程：600,000元\n安装工程：350,000元',
  });
  assert.ok(pc2.some(x => x.level === 'green' && x.text.includes('共 2 项')));
});

// -------------------- 6. lib/persons.js, lib/analyze.js, lib/monthly.js --------------------
test('persons, analyze, monthly: expiry sort, SS continuity/recency, 公积金 classification, DEFAULT_MONTHLY, same-day expiry & latestN', () => {
  // 1) 空 expiry 排最后，有效未来到期日排第一
  const pSort = {
    id: 'p1',
    name: '张三',
    certs: [
      { id: 'c1', type: '建造师注册证', expiry: '', files: ['old.pdf'], addedAt: 200 },
      { id: 'c2', type: '建造师注册证', expiry: '2028-06-01', files: ['new.pdf'], addedAt: 100 },
      { id: 'c3', type: '建造师注册证', expiry: '2027-01-01', files: ['mid.pdf'], addedAt: 150 },
    ],
  };
  const picked = PS.pick(pSort, '建造师注册证', 0);
  assert.equal(picked.certs[0].id, 'c2');

  // 2) 社保连续性与距开标日时效校验
  const pOk = {
    name: '李四',
    certs: [
      { type: '社保', month: '2026-09', files: ['09.pdf'] },
      { type: '社保', month: '2026-10', files: ['10.pdf'] },
      { type: '社保', month: '2026-11', files: ['11.pdf'] },
    ],
  };
  const ssOk = PS.checkPersonSocialSecurity(pOk, 3, '2026-12-15');
  assert.equal(ssOk.ok, true);
  assert.equal(ssOk.stale, false);
  assert.deepEqual(ssOk.gaps, []);

  // 2个月边界（2026-10 vs 2026-12 -> 2个月 不算过期；2026-09 vs 2026-12 -> 3个月 > 2 过期）
  const ssTwoMonths = PS.checkPersonSocialSecurity({ name: '王五', certs: [{ type: '社保', month: '2026-10', files: ['10.pdf'] }] }, 1, '2026-12-15');
  assert.equal(ssTwoMonths.stale, false);
  const ssStale = PS.checkPersonSocialSecurity({ name: '王五', certs: [{ type: '社保', month: '2026-09', files: ['09.pdf'] }] }, 1, '2026-12-15');
  assert.equal(ssStale.stale, true);
  assert.equal(ssStale.ok, false);

  // 断缴缺月检测
  const pGap = {
    name: '赵六',
    certs: [
      { type: '社保', month: '2026-06', files: ['06.pdf'] },
      { type: '社保', month: '2026-07', files: ['07.pdf'] },
      { type: '社保', month: '2026-08', files: ['08.pdf'] },
      { type: '社保', month: '2026-10', files: ['10.pdf'] },
      { type: '社保', month: '2026-11', files: ['11.pdf'] },
    ],
  };
  const ssGap = PS.checkPersonSocialSecurity(pGap, 6, '2026-12-15');
  assert.equal(ssGap.ok, false);
  assert.deepEqual(ssGap.gaps, ['2026-09']);

  // 3) 公积金在 persons 与 analyze 中的公司 vs 个人分类及 YYYY-MM 提取
  const req = PS.parseRequirements('项目经理须提供近6个月社保证明及住房公积金缴存证明；投标人须提供单位住房公积金缴存证明。');
  assert.ok(req.roles.find(r => r.role === '项目经理').needs.includes('公积金'));
  assert.ok(req.company.some(c => c.key === '公积金'));

  const monthlyList = MO.DEFAULT_MONTHLY;
  assert.ok(monthlyList.some(m => m.name.includes('公积金')));

  const compFund = AN.analyze('单位住房公积金缴存证明.pdf', 'XX建设有限公司单位住房公积金缴存情况\n缴存单位名称：XX建设有限公司\n缴存年月：202611\n出具日期：2026-11-20', {
    monthly: monthlyList,
    persons: [{ id: 'p1', name: '张三' }],
  });
  assert.equal(compFund.kind, 'monthly');
  assert.equal(compFund.type, '公积金');
  assert.equal(compFund.monthlyId, 'm-fund');
  assert.equal(compFund.month, '2026-11');

  const persFund = AN.analyze('张三公积金.pdf', '个人住房公积金缴存明细\n缴存人：张三\n缴存单位：XX建设有限公司\n费款所属期：2026-08至2026-10\n打印日期：2026年11月02日', {
    monthly: monthlyList,
    persons: [{ id: 'p1', name: '张三' }],
  });
  assert.equal(persFund.kind, 'person');
  assert.equal(persFund.type, '公积金');
  assert.equal(persFund.holder, '张三');
  assert.equal(persFund.month, '2026-10');

  assert.equal(AN.findMonth('缴费年月：202609'), '2026-09');
  assert.equal(AN.findMonth('所属月份：2026 年 8 月'), '2026-08');

  // 4) monthly: same-day expiry boundary + latestN
  const nowAfternoon = new Date(2026, 11, 14, 16, 30, 0);
  const sum = MO.expirySummary(
    [{ id: 'lib1', name: '安许证', category: '03 安全生产许可证', expiry: '2026-12-14' }],
    MO.DEFAULT_REMIND,
    nowAfternoon,
    [{ name: '测试标', status: '准备中', fields: { 开标时间: '2026-12-20 09:00' } }]
  );
  assert.equal(sum.beforeBid.length, 1);

  const histItem = {
    id: 'm-social',
    name: '社保缴纳证明',
    history: [
      { date: '2026-08-05', files: ['08.pdf'] },
      { date: '2026-09-05', files: ['09.pdf'] },
      { date: '2026-10-05', files: ['10.pdf'] },
      { date: '2026-11-05', files: ['11.pdf'] },
    ],
  };
  const top3 = MO.latestN(histItem, 3, new Date(2026, 11, 1));
  assert.equal(top3.length, 3);
  assert.deepEqual(top3.map(x => x.month), ['2026-11', '2026-10', '2026-09']);
});

// -------------------- 7. lib/occupancy.js --------------------
test('occupancy: keeps 已中标(在建) locked after bidDate, unlocks 已竣工/已完成/已放弃, detects same-machine/CA-lock risk', () => {
  const now = new Date(2026, 11, 14);
  const projects = [
    {
      id: 'proj-ongoing',
      name: '中标在建项目',
      status: '已中标(在建)',
      fields: { 开标时间: '2026-08-01 09:00' },
      persReq: { roles: [{ role: '项目经理', personId: 'pm1', on: true }] },
    },
    {
      id: 'proj-done',
      name: '已竣工项目',
      status: '已竣工',
      fields: { 开标时间: '2026-05-01 09:00' },
      persReq: { roles: [{ role: '项目经理', personId: 'pm1', on: true }] },
    },
    {
      id: 'proj-new',
      name: '新投标项目',
      status: '准备中',
      fields: { 项目名称: '新市政工程', 项目编号: 'ZB-2026-09', 标段: '一标段', 开标时间: '2026-12-25 09:00' },
      postbid: { caLockId: 'CA-LOCK-88' },
      persReq: { roles: [{ role: '项目经理', personId: 'pm1', on: true }] },
    },
    {
      id: 'proj-same-ca',
      name: '同日同锁项目',
      status: '已递交',
      fields: { 项目名称: '另一工程', 项目编号: 'ZB-2026-10', 标段: '一标段', 开标时间: '2026-12-25 14:00' },
      postbid: { caLockId: 'CA-LOCK-88' },
      persReq: { roles: [] },
    },
    {
      id: 'proj-same-lot',
      name: '同标段碰撞项目',
      status: '准备中',
      fields: { 项目名称: '新市政工程', 项目编号: 'ZB-2026-09', 标段: '第1标段', 开标时间: '2026-12-26 09:00' },
      postbid: { caLockId: 'CA-LOCK-99' },
      persReq: { roles: [] },
    },
  ];

  const occ = OC.occupancyOf('pm1', projects, now);
  assert.ok(occ.some(x => x.project === '中标在建项目'));
  assert.ok(!occ.some(x => x.project === '已竣工项目'));

  const conflicts = OC.conflictsFor('proj-new', projects, now);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].level, 'red');
  assert.equal(conflicts[0].ongoing, true);

  // 第1标段 vs 1标段 同编号碰撞检测；不同天用同一把CA锁不应报同日碰撞
  const projSameNo = { ...projects[4], fields: { ...projects[4].fields, 标段: '1标段' } };
  const projDiffDay = {
    id: 'proj-diff-day',
    name: '异日同锁项目',
    status: '准备中',
    fields: { 项目名称: '第三工程', 项目编号: 'ZB-2026-99', 开标时间: '2026-12-30 09:00' },
    postbid: { caLockId: 'CA-LOCK-88' },
  };
  const risks = OC.checkSameMachineRisk([projects[2], projects[3], projSameNo, projDiffDay], projects[2]);
  assert.ok(risks.some(r => r.type === 'same-ca-lock' && r.caLockId === 'CA-LOCK-88' && r.otherId === 'proj-same-ca'));
  assert.ok(!risks.some(r => r.otherId === 'proj-diff-day'));
  assert.ok(risks.some(r => r.type === 'same-lot' && r.level === 'red'));
});

// -------------------- 8. lib/achievements.js --------------------
test('achievements: matchAch rejects cross-industry mismatches and checks scale metrics', () => {
  const req = AC.parseAchReq([
    '投标人近3年完成过1项单项合同金额不少于500万元的市政道路工程类似业绩，且道路长度不少于2公里。',
  ]);
  const bid = new Date(2026, 11, 14);
  const list = [
    { id: 'a1', name: '某小学教学楼工程', category: '房建', amount: 800, doneDate: '2025-10-01', files: ['a1.pdf'] },
    { id: 'a2', name: '某大道市政道路改造', category: '市政', scope: '市政道路长度1.2公里', amount: 700, doneDate: '2025-09-01', files: ['a2.pdf'] },
    { id: 'a3', name: '未标注类别项目', category: '', amount: 700, doneDate: '2025-09-01', files: ['a3.pdf'] },
    { id: 'a4', name: '城区主干道市政道路工程', category: '市政', scope: '市政道路全长3.5公里', amount: 900, doneDate: '2025-08-01', files: ['a4.pdf'] },
  ];

  const m1 = AC.matchAch([list[0]], req, bid);
  assert.equal(m1.solid, 0);
  assert.equal(m1.enough, false);
  assert.equal(m1.excluded.length, 1);
  assert.ok(m1.excluded[0].why.includes('类别不符'));

  const m2 = AC.matchAch([list[1]], req, bid);
  assert.equal(m2.solid, 0);
  assert.equal(m2.excluded.length, 1);
  assert.ok(m2.excluded[0].why.includes('规模不符'));

  const m3 = AC.matchAch([list[2]], req, bid);
  assert.equal(m3.solid, 0);
  assert.ok(m3.matched[0].flags.length > 0);

  const m4 = AC.matchAch([list[3]], req, bid);
  assert.equal(m4.solid, 1);
  assert.equal(m4.enough, true);
});

// -------------------- 9. lib/precheck.js --------------------
test('precheck: integrates SS recency/gaps, deposit check, 已中标(在建) lock, and downgrades unselected expired library files', () => {
  const now = new Date(2026, 11, 14);
  const project = {
    id: 'p-cur',
    name: '当前投标项目',
    status: '准备中',
    fields: {
      项目名称: '当前市政项目',
      开标时间: '2026-12-28 09:00',
      投标保证金: '15万元',
      投标有效期: '90日历天',
    },
    deposit: { method: '现金', fromBasicAccount: false, receiptNo: '' },
    persReq: {
      roles: [{ role: '项目经理', personId: 'pm1', needs: ['建造师注册证', '社保'], months: 3, on: true }],
      company: [],
    },
    composeOrder: [
      { id: 'lib-selected-ok', selected: true },
      { id: 'lib-unselected-expired', selected: false },
    ],
    sections: { 资格要求: ['提供营业执照'] },
  };
  const env = {
    now,
    persons: [{
      id: 'pm1',
      name: '张三',
      certs: [
        { id: 'c1', type: '建造师注册证', expiry: '2028-01-01', files: ['jzs.pdf'] },
        { id: 's1', type: '社保', month: '2026-07', files: ['07.pdf'] },
        { id: 's2', type: '社保', month: '2026-09', files: ['09.pdf'] },
      ],
    }],
    monthly: MO.DEFAULT_MONTHLY,
    library: [
      { id: 'lib-selected-ok', name: '营业执照', category: '01 营业执照', expiry: '2029-01-01' },
      { id: 'lib-unselected-expired', name: '旧版ISO认证', category: '04 体系认证', expiry: '2025-01-01' },
      { id: 'lib-unused-expired', name: '无关历史荣誉', category: '11 荣誉与其他', expiry: '2025-05-01' },
    ],
    projects: [
      project,
      {
        id: 'p-ongoing',
        name: '在建锁定工程',
        status: '已中标(在建)',
        fields: { 开标时间: '2026-06-01 09:00' },
        persReq: { roles: [{ role: '项目经理', personId: 'pm1', on: true }] },
      },
    ],
  };

  const res = PRE.precheck(project, env);
  // 1) 人员社保断月 + 过期（2026-09 距 2026-12 超过2个月且缺 2026-08）
  assert.ok(res.items.some(i => i.group === '人员' && i.level === 'red' && i.text.includes('超过2个月')));
  assert.ok(res.items.some(i => i.group === '人员' && i.level === 'red' && i.text.includes('2026-08')));
  // 2) 保证金非基本户 -> 红
  assert.ok(res.items.some(i => i.group === '保证金' && i.level === 'red' && i.text.includes('基本存款账户')));
  // 3) 已中标(在建) 锁定 -> 红
  assert.ok(res.items.some(i => i.group === '占用' && i.level === 'red' && i.text.includes('已中标(在建)')));
  // 4) 未选用的过期资料库文件降级为橙色提示，不报红；若被本项目选用或要求且过期则仍报红
  const libExpiredItems = res.items.filter(i => i.group === '证照' && (i.text.includes('旧版ISO认证') || i.text.includes('无关历史荣誉')));
  assert.equal(libExpiredItems.length, 2);
  assert.ok(libExpiredItems.every(i => i.level === 'orange'));

  const resWithSelectedExpired = PRE.precheck(
    {
      ...project,
      composeOrder: [{ id: 'lib-selected-expired', selected: true }],
    },
    {
      ...env,
      library: [{ id: 'lib-selected-expired', name: '营业执照', category: '01 营业执照', expiry: '2025-01-01' }],
    }
  );
  assert.ok(resWithSelectedExpired.items.some(i => i.group === '证照' && i.level === 'red' && i.text.includes('营业执照')));
});
