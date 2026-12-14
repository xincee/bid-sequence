const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PizZip = require('pizzip');
const ExcelJS = require('exceljs');
const { Document, Packer, Paragraph, TextRun } = require('docx');

const {
  createMainRuntime,
  detectImageFormat,
  formatWanField,
  addWorkdays,
  splitTextIntoPriorityChunks,
} = require('../main');
const CB = require('../lib/commitbook');
const COMPLIANCE = require('../lib/compliance');

function makeTempDir(prefix = 'bw-main-ipc-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeElectron({ failPrint = false } = {}) {
  const notifications = [];
  const destroyedWindows = [];
  const registeredChannels = new Map();

  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this._destroyed = false;
      this._title = '';
      this._loaded = '';
      this.webContents = {
        loadFile: async f => { this._loaded = f; },
        executeJavaScript: async () => [],
        printToPDF: async () => {
          if (failPrint) throw new Error('MOCK_PRINT_ERROR');
          return Buffer.from('%PDF-1.4\n%MOCK\n%%EOF');
        },
        on: () => {},
        once: () => {},
        toggleDevTools: () => {},
      };
    }
    setMenu() {}
    setTitle(t) { this._title = t; }
    show() {}
    focus() {}
    async loadFile(f) { this._loaded = f; }
    async loadURL(u) { this._loaded = u; }
    isDestroyed() { return this._destroyed; }
    destroy() { this._destroyed = true; destroyedWindows.push(this); }
  }

  class FakeNotification {
    constructor(opts) { this.opts = opts; }
    show() { notifications.push(this.opts); }
    static isSupported() { return true; }
  }

  return {
    notifications,
    destroyedWindows,
    registeredChannels,
    electronApi: {
      app: {
        getPath: k => path.join(os.tmpdir(), 'bw-' + k),
        getVersion: () => '1.8.0-test',
        quit: () => {},
      },
      BrowserWindow: FakeBrowserWindow,
      ipcMain: {
        handle: (ch, fn) => registeredChannels.set(ch, fn),
      },
      dialog: {
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
        showSaveDialog: async () => ({ canceled: true }),
      },
      shell: {
        openPath: async p => p,
        showItemInFolder: p => p,
        openExternal: async () => {},
        trashItem: async p => { fs.rmSync(p, { recursive: true, force: true }); },
      },
      Notification: FakeNotification,
      Menu: { setApplicationMenu: () => {} },
    },
  };
}

function makeMinimalPdf(contentStreamText = '') {
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(contentStreamText, 'latin1')} >>\nstream\n${contentStreamText}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) { offsets.push(Buffer.byteLength(pdf, 'latin1')); pdf += o; }
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function makeRawDocx({ documentXml, headerXml, footerXml, commentsXml, coreXml, appXml }) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  ${headerXml ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}
  ${footerXml ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}
  ${commentsXml ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ''}
  ${coreXml ? '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' : ''}
  ${appXml ? '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' : ''}
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  ${coreXml ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' : ''}
  ${appXml ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/package/2006/relationships/extended-properties" Target="docProps/app.xml"/>' : ''}
</Relationships>`);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${headerXml ? '<Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : ''}
  ${footerXml ? '<Relationship Id="rIdFtr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ''}
  ${commentsXml ? '<Relationship Id="rIdCmt1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' : ''}
</Relationships>`);
  if (headerXml) zip.file('word/header1.xml', headerXml);
  if (footerXml) zip.file('word/footer1.xml', footerXml);
  if (commentsXml) zip.file('word/comments.xml', commentsXml);
  if (coreXml) zip.file('docProps/core.xml', coreXml);
  if (appXml) zip.file('docProps/app.xml', appXml);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function makeFakeJxzf(destPath) {
  const pbzb = `<?xml version="1.0" encoding="utf-8"?>
<PBZB>
  <XiangMuInfo XiangMuMC="测试新点工程" BiaoDuanMC="一标段" BiaoDuanBM="BD-001" JianSheDW="某县住建局" ZhaoBiaoDL="某代理公司" />
  <PBBFSet PBBFName="综合评估法" />
  <CBPS PSType="5"><CBPSMX PSYS="施工方案" PSBZ="总体技术方案合理（15分）" IsMustPass="0" /></CBPS>
  <FBTKMX FBNR="★未按规定密封或签章的否决投标" />
  <TBFileMx FileCatalog="01" FileName="投标函" DisplayType="25" IsNeedQianZhang="1" FileBase64="${Buffer.from('<html><body><p>项目名称：{{项目名称}}</p></body></html>').toString('base64')}" />
  <TBFileMx FileCatalog="02" FileName="营业执照扫描件" DisplayType="24" IsNeedQianZhang="0" FileBase64="" />
  <ZBFile FileName="招标文件正文.pdf" TenderName="main.pdf" FileLx="1" />
  <ZBFile FileName="工程量清单.pdf" TenderName="boq.pdf" FileLx="2" />
</PBZB>`;
  const innerZip = new PizZip();
  innerZip.file('PBZB.xml', pbzb);
  innerZip.file('main.pdf', makeMinimalPdf('BT /F1 12 Tf 1 0 0 1 50 700 Tm (Test Tender) Tj ET'));
  innerZip.file('boq.pdf', makeMinimalPdf('BT /F1 12 Tf 1 0 0 1 50 700 Tm (BOQ) Tj ET'));
  const b64 = innerZip.generate({ type: 'nodebuffer' }).toString('base64');
  const outer = `<?xml version="1.0" encoding="utf-8"?>
<ZBFile>
  <BiaoDuanNo>BD-001</BiaoDuanNo>
  <BiaoDuanName>测试新点工程</BiaoDuanName>
  <CreateData>2026-12-01 10:00:00</CreateData>
  <SoftName>新点</SoftName>
  <SoftVersion>1.0</SoftVersion>
  <Version>2.0</Version>
  <ZBFileContent>${b64}</ZBFileContent>
</ZBFile>`;
  fs.writeFileSync(destPath, outer, 'utf8');
}

// ---------------- 1. app:init, defaults, snippets CRUD, security whitelist ----------------
test('app:init includes techSnippets, snippets CRUD persists, and shell/file IPC enforces security whitelist', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
  });
  try {
    rt.boot();
    const init = await rt.invoke('app:init');
    assert.deepEqual(init.techSnippets, []);
    assert.ok(Array.isArray(init.fieldKeys));
    assert.ok(rt.data.monthly.items.some(m => m.id === 'm-fund'));

    // Snippets CRUD
    let list = await rt.invoke('snippets:save', { title: '绿色施工措施', category: '技术方案', tags: '绿色施工, 环保', content: '洒水降尘与噪音控制方案。' });
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].tags, ['绿色施工', '环保']);
    const sid = list[0].id;
    list = await rt.invoke('snippets:save', { id: sid, title: '绿色施工与扬尘治理', category: '技术方案', tags: ['绿色施工'], content: '更新正文。' });
    assert.equal(list.length, 1);
    assert.equal(list[0].title, '绿色施工与扬尘治理');
    assert.deepEqual(await rt.invoke('snippets:list'), list);
    assert.deepEqual(await rt.invoke('snippets:del', sid), []);

    // Security whitelist: allowed vs blocked
    const allowedFile = path.join(rt.data.settings.libraryDir, '01 营业执照', 'ok.txt');
    fs.writeFileSync(allowedFile, 'OK-LICENSE', 'utf8');
    assert.equal((await rt.invoke('file:read', allowedFile)).toString('utf8'), 'OK-LICENSE');
    assert.equal(await rt.invoke('shell:open', allowedFile), allowedFile);
    assert.equal(await rt.invoke('shell:show', allowedFile), allowedFile);

    const outsideSecret = path.join(tmp, 'outside-secret.txt');
    fs.writeFileSync(outsideSecret, 'TOP-SECRET', 'utf8');
    const rOutside = await rt.handleRaw('file:read', outsideSecret);
    assert.equal(rOutside.ok, false);
    assert.match(rOutside.error, /无权访问/);

    const rTraversal = await rt.handleRaw('shell:open', path.join(rt.data.settings.libraryDir, '..', '..', 'outside-secret.txt'));
    assert.equal(rTraversal.ok, false);
    assert.match(rTraversal.error, /无权访问/);

    const rRel = await rt.handleRaw('shell:show', '../package.json');
    assert.equal(rRel.ok, false);
    assert.match(rRel.error, /非绝对路径/);

    // Postbid receiptFile / awardFiles / receiptFiles attached to a saved project remain accessible after restart
    const extReceipt = path.join(tmp, 'ext-receipt.pdf');
    const extAward = path.join(tmp, 'ext-award.pdf');
    fs.writeFileSync(extReceipt, 'EXT-RECEIPT', 'utf8');
    fs.writeFileSync(extAward, 'EXT-AWARD', 'utf8');
    await rt.invoke('project:save', {
      id: 'p-rec',
      name: '带外置回执项目',
      postbid: { receiptFile: extReceipt, awardFiles: [extAward] },
    });
    const rtRestart = createMainRuntime({
      electronApi: fake.electronApi,
      userDataDir: path.join(tmp, 'userData'),
      documentsDir: path.join(tmp, 'docs'),
    });
    rtRestart.boot();
    try {
      assert.equal((await rtRestart.invoke('file:read', extReceipt)).toString('utf8'), 'EXT-RECEIPT');
      assert.equal(await rtRestart.invoke('shell:open', extAward), extAward);
      assert.equal((await rtRestart.handleRaw('file:read', outsideSecret)).ok, false);
    } finally {
      rtRestart.dispose();
    }
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 2. Portable relative paths + monthly.latestN in scanAll/pack ----------------
test('portable relative paths store W.toRelPath on disk, resolve on read, and support monthly.latestN in scanAll/exportPack', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
    nowFn: () => new Date(2026, 11, 14, 10, 0, 0),
  });
  try {
    rt.boot();
    const srcDir = path.join(tmp, 'imports');
    fs.mkdirSync(srcDir, { recursive: true });
    const idCard = path.join(srcDir, 'id.png');
    const contractPdf = path.join(srcDir, 'contract.pdf');
    const tax09 = path.join(srcDir, 'tax09.pdf');
    const tax10 = path.join(srcDir, 'tax10.pdf');
    const tax11 = path.join(srcDir, 'tax11.pdf');
    fs.writeFileSync(idCard, 'PNG');
    fs.writeFileSync(contractPdf, 'PDF-CONTRACT');
    fs.writeFileSync(tax09, 'TAX-09');
    fs.writeFileSync(tax10, 'TAX-10');
    fs.writeFileSync(tax11, 'TAX-11');

    // Add person & cert
    const persons = await rt.invoke('person:save', { name: '张三', role: '项目经理' });
    const pid = persons[0].id;
    const pUpdated = await rt.invoke('person:addCert', { personId: pid, cert: { type: '身份证', expiry: '2030-01-01' }, files: [idCard] });
    assert.ok(path.isAbsolute(pUpdated.certs[0].files[0]));
    assert.ok(fs.existsSync(pUpdated.certs[0].files[0]));

    // Add achievement
    const achs = await rt.invoke('ach:save', { ach: { name: 'XX大道工程', amount: 600, doneDate: '2025-10-01' }, files: [contractPdf] });
    assert.ok(path.isAbsolute(achs[0].files[0]));

    // Upload 3 monthly tax files
    await rt.invoke('monthly:upload', { id: 'm-taxpaid', files: [tax09], date: '2026-09-10' });
    await rt.invoke('monthly:upload', { id: 'm-taxpaid', files: [tax10], date: '2026-10-10' });
    await rt.invoke('monthly:upload', { id: 'm-taxpaid', files: [tax11], date: '2026-11-10' });

    // Inspect raw workbench-data.json on disk -> MUST contain portable relative paths!
    const rawJson = JSON.parse(fs.readFileSync(path.join(tmp, 'userData', 'workbench-data.json'), 'utf8'));
    const rawCertPath = rawJson.persons[0].certs[0].files[0];
    const rawAchPath = rawJson.achievements[0].files[0];
    const rawMonPath = rawJson.monthly.items.find(m => m.id === 'm-taxpaid').history[0].files[0];
    assert.equal(path.isAbsolute(rawCertPath), false, `expected relative path, got ${rawCertPath}`);
    assert.equal(path.isAbsolute(rawAchPath), false, `expected relative path, got ${rawAchPath}`);
    assert.equal(path.isAbsolute(rawMonPath), false, `expected relative path, got ${rawMonPath}`);

    // Legacy absolute paths still work cleanly on read
    rawJson.persons[0].certs.push({ id: 'legacy', type: '学历', files: [path.join(srcDir, 'diploma.pdf')] });
    const pList = await rt.invoke('person:list');
    assert.ok(path.isAbsolute(pList.persons[0].certs[0].files[0]));

    // Project with 近3个月纳税证明
    const projDir = path.join(rt.data.settings.projectRoot, '测试打包项目');
    fs.mkdirSync(path.join(projDir, '04 商务标'), { recursive: true });
    fs.writeFileSync(path.join(projDir, '04 商务标', '商务标.docx'), 'SW');
    const savedProj = await rt.invoke('project:save', {
      name: '测试打包项目',
      folder: projDir,
      fields: { 项目名称: '测试打包项目' },
      persReq: { roles: [], company: [{ key: '纳税', months: 3, monthlyId: 'm-taxpaid', on: true }] },
      composeOrder: [{ id: 'monthly:m-taxpaid', title: '纳税证明', selected: true }],
    });

    // scanAll with projectId returns 3 months of files
    const scanned = await rt.invoke('lib:scanAll', { projectId: savedProj.id });
    const taxItem = scanned.find(i => i.id === 'monthly:m-taxpaid');
    assert.equal(taxItem.files.length, 3);

    // project:exportPack accepts string projectId (defaults mode='full') and packs all 3 monthly files
    const packRes = await rt.invoke('project:exportPack', savedProj.id);
    assert.equal(packRes.mode, 'full');
    assert.equal(packRes.count, 4); // 3 monthly files + 1 商务标.docx
    assert.ok(packRes.files.some(f => f.includes('tax09.pdf')));
    assert.ok(packRes.files.some(f => f.includes('tax10.pdf')));
    assert.ok(packRes.files.some(f => f.includes('tax11.pdf')));
    assert.ok(packRes.warnings.some(w => w.includes('05 技术标')));

    // mode: 'qual' also works
    const qualRes = await rt.invoke('project:exportPack', { projectId: savedProj.id, mode: 'qual' });
    assert.equal(qualRes.mode, 'qual');
    assert.equal(qualRes.count, 3);
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 3. commit:fill fallback on .doc never overwrites .doc ----------------
test('commit:fill on .doc when Office fails preserves .doc untouched and writes _仅承诺书.docx', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    officeApi: { convert: async () => ({ ok: false, error: 'NO_OFFICE' }) },
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
  });
  try {
    rt.boot();
    const docPath = path.join(rt.data.settings.projectRoot, '某工程商务标.doc');
    fs.mkdirSync(path.dirname(docPath), { recursive: true });
    // Minimal OLE magic header + dummy payload
    const origBytes = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('ORIGINAL-DOC-CONTENT')]);
    fs.writeFileSync(docPath, origBytes);

    const res = await rt.invoke('commit:fill', {
      src: docPath,
      dest: docPath,
      rows: [
        { no: 1, label: '项目负责人', value: '姓名：李四' },
        { no: 2, label: '工期', value: '120（日历天）' },
      ],
    });

    assert.equal(res.fallbackOnlyCommit, true);
    const expectedNew = path.join(rt.data.settings.projectRoot, '某工程商务标_仅承诺书.docx');
    assert.equal(res.file, expectedNew);
    assert.equal(res.dest, expectedNew);
    assert.ok(res.warn && res.warn.includes('仅承诺书'));
    assert.equal(res.filled, 2);

    // Original .doc file is 100% preserved
    assert.deepEqual(fs.readFileSync(docPath), origBytes);
    // New .docx file is valid OOXML readable by commitbook
    assert.ok(fs.existsSync(expectedNew));
    const parsed = CB.readDocxOrig(expectedNew);
    assert.equal(parsed[1], '姓名：李四');
    assert.equal(parsed[2], '120（日历天）');
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 4. jx:build ext preservation + scanAll + .docx + pdf:fromImagesInfo ----------------
test('jx:build preserves .html ext on Office failure, builds scanAll with .docx and maxSizeMB compression', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();

  // Mock PDF renderer that produces size proportional to image buffer lengths
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    officeApi: { convert: async () => ({ ok: false, error: 'NO_OFFICE' }) },
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
    renderHtmlToPdfFn: async (html, dest) => {
      assert.ok(!html.includes('img{display:none}'), 'fallback HTML must not hide images');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, makeMinimalPdf('BT /F1 12 Tf 1 0 0 1 50 700 Tm (DocxPage) Tj ET'));
    },
    pdfToImagesFn: async () => ({
      totalPages: 1,
      truncated: false,
      images: [Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60000, 0x41)])],
    }),
    renderImagesToPdfFn: async bufs => {
      const payload = Buffer.concat(bufs);
      return Buffer.concat([Buffer.from('%PDF-1.4\n'), payload, Buffer.from('\n%%EOF')]);
    },
    compressImagesFn: async (bufs, { quality }) => bufs.map(b => Buffer.alloc(Math.max(200, Math.floor(b.length * (quality / 100))), 0x77)),
  });
  try {
    rt.boot();
    const jxzf = path.join(tmp, 'sample.jxzf');
    makeFakeJxzf(jxzf);
    const reqRes = await rt.invoke('req:extract', { tenderFiles: [jxzf], clarFiles: [] });
    assert.ok(Array.isArray(reqRes.jx.listPdfs));
    assert.equal(reqRes.jx.listPdfs.length, 1);

    // Put a .docx file into library for scan node
    const docxScan = path.join(tmp, 'lic.docx');
    const doc = new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('营业执照副本说明')] })] }] });
    fs.writeFileSync(docxScan, await Packer.toBuffer(doc));
    await rt.invoke('lib:import', { files: [docxScan], category: '01 营业执照' });

    const outDir = path.join(rt.data.settings.projectRoot, 'jx-out');
    const buildRes = await rt.invoke('jx:build', {
      project: { jx: reqRes.jx, jxPicks: { '02': ['01 营业执照/lic.docx'] } },
      values: { 项目名称: '测试新点工程' },
      outDir,
      scanAll: true,
      maxSizeMB: 0.03, // ~30KB cap triggers adaptive compression on 60KB buffer
    });

    // HTML template preserved as .html (NOT .doc!)
    const tplRes = buildRes.results.find(r => r.title.startsWith('01 '));
    assert.ok(tplRes.dest.endsWith('.html'), `expected .html, got ${tplRes.dest}`);
    assert.ok(fs.existsSync(tplRes.dest));

    // Scan node produced compressed PDF from .docx
    const scanOut = buildRes.scanResults.find(r => r.title.startsWith('02 '));
    assert.ok(fs.existsSync(scanOut.dest));
    assert.equal(scanOut.compressed, true);
    assert.ok(scanOut.sizeBytes <= 0.03 * 1024 * 1024);

    // detectImageFormat handles all 5 formats
    assert.equal(detectImageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47])).ext, '.png');
    assert.equal(detectImageFormat(Buffer.from([0xff, 0xd8, 0xff])).ext, '.jpg');
    assert.equal(detectImageFormat(Buffer.from('GIF89a1234')).ext, '.gif');
    assert.equal(detectImageFormat(Buffer.from('BM1234')).ext, '.bmp');
    assert.equal(detectImageFormat(Buffer.from('RIFF1234WEBP')).ext, '.webp');

    // pdf:fromImages backwards compatible + pdf:fromImagesInfo positional args
    const p1 = path.join(tmp, 'compat.pdf');
    const rCompat = await rt.invoke('pdf:fromImages', { dest: p1, images: [Buffer.from([0xff, 0xd8, 0xff])] });
    assert.equal(rCompat.dest, p1);
    assert.equal(rCompat.pages, 1);

    const p2 = path.join(tmp, 'info.pdf');
    const rInfo = await rt.invoke('pdf:fromImagesInfo', [Buffer.from('RIFF0000WEBP'), Buffer.from('GIF89a')], p2, { maxSizeMB: 10 });
    assert.equal(rInfo.path, p2);
    assert.equal(rInfo.pages, 2);
    assert.equal(rInfo.compressed, false);
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 5. BrowserWindow try/finally cleanup & req:extract OCR + mergeClarText + ai:extract chunking ----------------
test('BrowserWindow destroys in finally on error; req:extract merges clar + runs capped OCR; ai:extract chunks >60k docs', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron({ failPrint: true });
  let aiCalls = 0;
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
    ocrPdfFn: async (pdfPath, { maxPages }) => {
      assert.equal(maxPages, 15);
      return {
        text: '项目名称：OCR扫描市政工程\n投标截止时间：2026年12月20日09时30分\n投标有效期：60日历天\n',
        pageTexts: ['项目名称：OCR扫描市政工程'],
        totalPages: 22,
        processedPages: 15,
        truncated: true,
      };
    },
    fetchFn: async (url, init) => {
      aiCalls++;
      const body = JSON.parse(init.body);
      const prompt = body.messages[0].content;
      const fields = prompt.includes('EARLY_NAME') ? { 项目名称: '分块提取项目' } : {};
      const sections = prompt.includes('LATE_SCORE') ? { 评分办法: ['施工组织设计（30分）'] } : {};
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ fields, sections, changes: aiCalls === 1 ? ['时间延期'] : [] }) } }],
        }),
      };
    },
  });
  try {
    rt.boot();

    // BrowserWindow destroyed even when printToPDF throws
    await assert.rejects(
      rt.invoke('pdf:fromImagesInfo', [Buffer.from([0x89, 0x50, 0x4e, 0x47])], path.join(tmp, 'fail.pdf')),
      /MOCK_PRINT_ERROR/
    );
    assert.ok(fake.destroyedWindows.length >= 1);
    assert.ok(fake.destroyedWindows.every(w => w.isDestroyed()));

    // Scanned PDF triggers OCR (15-page cap warning) + plainClar merges into exText
    const scanPdf = path.join(tmp, 'scanned.pdf');
    fs.writeFileSync(scanPdf, makeMinimalPdf(''));
    const clarTxt = path.join(tmp, 'clar.txt');
    fs.writeFileSync(clarTxt, '澄清说明：投标有效期：90日历天。\n★须提供近6个月社保证明。\n', 'utf8');

    const res = await rt.invoke('req:extract', { tenderFiles: [scanPdf], clarFiles: [clarTxt] });
    assert.equal(res.fields['项目名称'].value, 'OCR扫描市政工程');
    assert.equal(res.extras.fields['投标有效期'], '90日历天');
    assert.ok(res.extras.special.some(s => s.label.includes('近6个月社保证明')));
    assert.ok(res.warnings.some(w => w.includes('22 页') && w.includes('15 页')));

    // ai:extract chunks >60k docs and merges early + late findings
    await rt.invoke('settings:save', { ai: { enabled: true, baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: 'sk-test' } });
    const bigText = 'EARLY_NAME 项目名称：分块提取项目\n' + 'A'.repeat(70000) + '\nLATE_SCORE 评分标准：施工组织设计（30分）\n';
    assert.ok(splitTextIntoPriorityChunks(bigText).length >= 2);
    const aiRes = await rt.invoke('ai:extract', { text: bigText, clarText: '时间延期' });
    assert.ok(aiCalls >= 2);
    assert.equal(aiRes.fields['项目名称'], '分块提取项目');
    assert.ok(aiRes.sections['评分办法'].includes('施工组织设计（30分）'));
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 6. bx:create no double 万元 + reuse:apply full OOXML residue check ----------------
test('bx:create avoids double 万元 and reuse:apply checks headers/footers via scanDocxFullText', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
  });
  try {
    rt.boot();
    assert.equal(formatWanField(1250), '1250万元');
    assert.equal(formatWanField('20万元(含税)'), '20万元(含税)');
    assert.equal(formatWanField('免缴'), '免缴');

    const bxPath = path.join(tmp, 'bx.xlsx');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('市政');
    ws.addRow(['标记', '开标日期', '开标时间', '项目名称', '项目金额', '保证金', '资质', '备注']);
    ws.addRow(['告', '2026年12月20日', '09:30', '安福县排水项目', '800万元', '15万元(基本户)', '市政二级', '']);
    await wb.xlsx.writeFile(bxPath);
    const imported = await rt.invoke('bx:import', { file: bxPath });
    const created = await rt.invoke('bx:create', { items: imported.items });
    assert.equal(created.projects[0].fields['最高限价'], '800万元');
    assert.equal(created.projects[0].fields['投标保证金'], '15万元(基本户)');

    // reuse:apply detects header/footer/comment residue via scanDocxFullText
    const cmtDoc = path.join(tmp, 'with_header_and_comment.docx');
    fs.writeFileSync(cmtDoc, makeRawDocx({
      documentXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>正文：旧项目</w:t></w:r></w:p></w:body></w:document>',
      headerXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{页眉未填占位}}</w:t></w:r></w:p><w:p><w:r><w:t>页眉：</w:t></w:r><w:r><w:t>旧</w:t></w:r></w:p><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:hdr>',
      commentsXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0"><w:p><w:r><w:t>批注残留：旧项目</w:t></w:r></w:p></w:comment></w:comments>',
    }));
    const cmtRes = await rt.invoke('reuse:apply', {
      sources: [cmtDoc],
      destRoot: path.join(rt.data.settings.projectRoot, 'reuse-cmt'),
      pairs: [{ key: '项目名称', old: '旧项目', new: '新项目' }],
      values: { 项目名称: '新项目' },
    });
    assert.ok(cmtRes.results[0].leftover.includes('旧项目'), 'scanDocxFullText catches header/comment residue');
    assert.ok(cmtRes.results[0].unfilled.includes('页眉未填占位'), 'scanDocxFullText catches header placeholders');
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 7. Reminders (deadlines + 5/7 workdays postbid) + Compliance + Gov + Bidpkg + Postbid + Social + Occupancy ----------------
test('app:reminders, compliance, govtools, bidpkg, postbid:promoteToAch, person:socialCheck, occupancy:warnings', async () => {
  const tmp = makeTempDir();
  const fake = makeFakeElectron();
  // Monday 2026-12-14 09:00
  const fixedNow = new Date(2026, 11, 14, 9, 0, 0);
  const rt = createMainRuntime({
    electronApi: fake.electronApi,
    userDataDir: path.join(tmp, 'userData'),
    documentsDir: path.join(tmp, 'docs'),
    nowFn: () => new Date(fixedNow.getTime()),
  });
  try {
    rt.boot();
    await rt.invoke('company:save', { 投标人名称: '江西示例建设有限公司' });

    // 5 workdays from Friday 2026-12-11 -> Friday 2026-12-18 (4 days left from Mon 12-14)
    assert.equal(addWorkdays(new Date(2026, 11, 11), 5).getDate(), 18);
    // 7 workdays from Friday 2026-12-11 -> Tuesday 2026-12-22 (8 days left from Mon 12-14)
    assert.equal(addWorkdays(new Date(2026, 11, 11), 7).getDate(), 22);

    const persons = await rt.invoke('person:save', { name: '陈工', role: '项目经理' });
    const pmId = persons[0].id;
    const ssFile = path.join(tmp, 'ss.pdf');
    fs.writeFileSync(ssFile, 'SS');
    await rt.invoke('person:addCert', { personId: pmId, cert: { type: '社保', month: '2026-09' }, files: [ssFile] });

    const pDir1 = path.join(rt.data.settings.projectRoot, 'ProjOne');
    fs.mkdirSync(path.join(pDir1, '04 商务标'), { recursive: true });
    const darkDoc = path.join(pDir1, '04 商务标', '技术暗标.docx');
    fs.writeFileSync(darkDoc, makeRawDocx({
      documentXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>项目名称：错误工程名称\n投标报价：500000元</w:t></w:r></w:p></w:body></w:document>',
      headerXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>江西示例建设有限公司</w:t></w:r></w:p></w:hdr>',
      commentsXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0"><w:p><w:r><w:t>批注：旧项目</w:t></w:r></w:p></w:comment></w:comments>',
      coreXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>张工</dc:creator></cp:coreProperties>',
    }));

    const p1 = await rt.invoke('project:save', {
      id: 'p1',
      name: '示例市政道路工程',
      status: '准备中',
      folder: pDir1,
      fields: {
        项目名称: '示例市政道路工程',
        项目编号: 'XM-001',
        招标人: '吉安市住建局',
        投标截止时间: '2026年12月15日下午2时30分',
        开标时间: '2026年12月15日下午2时30分',
      },
      bid: { 投标报价: '1000000', 项目经理: '陈工' },
      persReq: { roles: [{ role: '项目经理', personId: pmId, needs: ['社保'], months: 3, on: true }], company: [] },
      sections: {
        '★实质性/否决条款': ['1. ★必须从基本户转出保证金。'],
        '评分办法': ['1. 绿色施工与扬尘治理方案（12分）'],
      },
      postbid: { caLockId: 'CA-88' },
    });

    const p2 = await rt.invoke('project:save', {
      id: 'p2',
      name: '标后跟踪项目',
      status: '已递交',
      fields: { 项目名称: '标后跟踪项目', 项目编号: 'XM-002', 开标时间: '2026-12-15 09:00' },
      postbid: {
        caLockId: 'CA-88',
        result: '未中标',
        awardDate: '2026-12-11',
        depositRefundStatus: '未退还',
        protestStatus: '公示核查中',
      },
      persReq: { roles: [{ role: '项目经理', personId: pmId, needs: [], months: 0, on: true }], company: [] },
    });

    // app:reminders
    const rem = await rt.invoke('app:reminders');
    assert.equal(rem.remindDays, 3);
    assert.ok(rem.deadlines.some(d => d.projectId === 'p1' && d.label === '投标截止' && d.hoursLeft > 28 && d.hoursLeft < 31));
    assert.ok(rem.postbid.some(b => b.projectId === 'p2' && b.label.includes('保证金退还') && b.dueDate === '2026-12-18'));
    assert.ok(rem.postbid.some(b => b.projectId === 'p2' && b.label.includes('政采质疑') && b.dueDate === '2026-12-22'));

    rt.remindDeadlines();
    assert.ok(fake.notifications.length >= 1);

    // Compliance IPCs
    const cons = await rt.invoke('compliance:checkConsistency', { projectId: p1.id });
    assert.equal(cons.checkedFiles.length, 1);
    assert.ok(cons.issues.some(i => i.field === '项目名称' && i.level === 'red'));

    const resScan = await rt.invoke('compliance:scanResidue', { files: [darkDoc], keywords: ['江西示例建设有限公司'] });
    assert.equal(resScan.files.length, 1);

    const cleanOut = path.join(tmp, 'clean.docx');
    const cleanRes = await rt.invoke('compliance:cleanDarkBid', {
      srcPath: darkDoc, destPath: cleanOut, stripHeaders: true, stripComments: true, keywords: ['江西示例建设有限公司', '错误工程名称'],
    });
    assert.equal(cleanRes.destPath, cleanOut);
    assert.ok(cleanRes.removedMeta.some(m => m.value === '张工'));
    assert.ok(cleanRes.strippedParts.includes('word/header1.xml'));
    assert.ok(!cleanRes.remainingHits.some(h => h.keyword === '江西示例建设有限公司'));

    // Govtools & Tech Matrix
    const smeEval = await rt.invoke('gov:smeEval', { industry: '建筑业', revenueWan: 1200, assetsWan: 800 });
    assert.equal(smeEval.tier, '小型');
    assert.equal(smeEval.eligible, true);

    const smeOut = path.join(tmp, 'sme.docx');
    const smeDoc = await rt.invoke('gov:smeDocx', { params: { industry: '建筑业', revenueWan: 1200, assetsWan: 800 }, projectId: p1.id, outPath: smeOut });
    assert.equal(smeDoc.path, smeOut);
    assert.ok(COMPLIANCE.scanDocxFullText(smeOut).text.includes('江西示例建设有限公司'));

    const devOut = path.join(tmp, 'dev.docx');
    const devRes = await rt.invoke('gov:deviationTable', { projectId: p1.id, outPath: devOut });
    assert.equal(devRes.path, devOut);
    assert.equal(devRes.count, 1);
    assert.equal(devRes.starCount, 1);

    await rt.invoke('snippets:save', { title: '绿色施工与扬尘治理方案', tags: ['绿色施工', '扬尘治理'], content: '具体措施内容' });
    const previewMat = await rt.invoke('tech:outlineMatrix', { projectId: p1.id });
    assert.equal(previewMat.path, undefined);
    assert.equal(previewMat.items.length, 1);
    assert.equal(previewMat.items[0].matchedSnippets.length, 1);

    const matOut = path.join(tmp, 'matrix.docx');
    const writtenMat = await rt.invoke('tech:outlineMatrix', { projectId: p1.id, outPath: matOut });
    assert.equal(writtenMat.path, matOut);
    assert.ok(fs.existsSync(matOut));

    // person:socialCheck & occupancy:warnings
    const ssCheck = await rt.invoke('person:socialCheck', { projectId: p1.id });
    assert.ok(ssCheck.issues.some(i => i.level === 'red' && i.text.includes('超过2个月')));

    const occWarn = await rt.invoke('occupancy:warnings', { projectId: p1.id });
    assert.ok(occWarn.personConflicts.some(c => c.other === '标后跟踪项目' && c.level === 'red'));
    assert.ok(occWarn.sameMachineWarnings.some(w => w.type === 'same-ca-lock' && w.caLockId === 'CA-88'));

    // bidpkg:export & bidpkg:import
    const pkgPath = path.join(tmp, 'p1.bidpkg');
    const expPkg = await rt.invoke('bidpkg:export', { projectId: p1.id, outPath: pkgPath });
    assert.equal(expPkg.path, pkgPath);
    assert.equal(expPkg.fileCount, 1);
    const impPkg = await rt.invoke('bidpkg:import', { zipPath: pkgPath });
    assert.ok(fs.existsSync(impPkg.extractedDir));
    assert.equal(impPkg.fileCount, 1);
    assert.equal(impPkg.project.id, p1.id);

    // postbid:promoteToAch (with winAmount in 万元 + receiptFile)
    const receipt = path.join(tmp, 'receipt.pdf');
    fs.writeFileSync(receipt, 'RECEIPT');
    await rt.invoke('project:save', {
      ...p2,
      postbid: { ...p2.postbid, result: '已中标', winAmount: '280.5', receiptFile: receipt },
    });
    const promoted = await rt.invoke('postbid:promoteToAch', { projectId: p2.id });
    assert.equal(promoted.project.status, '已中标(在建)');
    assert.equal(promoted.achievement.amount, 280.5);
    assert.equal(promoted.achievement.files.length, 1);
    assert.ok(fs.existsSync(promoted.achievement.files[0]));
  } finally {
    rt.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
