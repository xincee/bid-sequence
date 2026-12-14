const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const PizZip = require('pizzip');
const ExcelJS = require('exceljs');
const { Document, Packer, Paragraph, TextRun } = require('docx');

const OFFICE = require('../lib/office');
const FILL = require('../lib/fill');
const REUSE = require('../lib/reuse');
const CB = require('../lib/commitbook');
const DJ = require('../lib/dengji');
const COMPOSE = require('../lib/compose');
const PACK = require('../lib/pack');
const COMPLIANCE = require('../lib/compliance');
const GOV = require('../lib/govtools');
const BIDPKG = require('../lib/bidpkg');

function makeTempDir(prefix = 'bx-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRawDocx({ documentXml, headerXml, footerXml, footnotesXml, endnotesXml, commentsXml, coreXml, appXml, relsXml, contentTypesXml }) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', contentTypesXml || `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  ${headerXml ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}
  ${footerXml ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}
  ${footnotesXml ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ''}
  ${endnotesXml ? '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>' : ''}
  ${commentsXml ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ''}
  ${coreXml ? '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' : ''}
  ${appXml ? '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' : ''}
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  ${coreXml ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' : ''}
  ${appXml ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' : ''}
</Relationships>`);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', relsXml || `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${headerXml ? '<Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : ''}
  ${footerXml ? '<Relationship Id="rIdFtr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ''}
  ${commentsXml ? '<Relationship Id="rIdCmt1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' : ''}
</Relationships>`);
  if (headerXml) zip.file('word/header1.xml', headerXml);
  if (footerXml) zip.file('word/footer1.xml', footerXml);
  if (footnotesXml) zip.file('word/footnotes.xml', footnotesXml);
  if (endnotesXml) zip.file('word/endnotes.xml', endnotesXml);
  if (commentsXml) zip.file('word/comments.xml', commentsXml);
  if (coreXml) zip.file('docProps/core.xml', coreXml);
  if (appXml) zip.file('docProps/app.xml', appXml);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function makePngBuffer(w, h) {
  // Minimal valid 1x1 PNG with custom IHDR width/height bytes (for imageSize header testing)
  const b = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const copy = Buffer.from(b);
  copy.writeUInt32BE(w, 16);
  copy.writeUInt32BE(h, 20);
  return copy;
}

function makeJpegHeader(w, h) {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

function makeGifBuffer(w, h) {
  const b = Buffer.alloc(16, 0);
  b.write('GIF89a', 0, 'ascii');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

function makeBmpBuffer(w, h, topDown = false) {
  const b = Buffer.alloc(54, 0);
  b.write('BM', 0, 'ascii');
  b.writeUInt32LE(54, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  b.writeInt32LE(w, 18);
  b.writeInt32LE(topDown ? -h : h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  return b;
}

function makeWebpVP8X(w, h) {
  const b = Buffer.alloc(30, 0);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii');
  b.writeUInt32LE(10, 16);
  const wm1 = w - 1;
  const hm1 = h - 1;
  b[24] = wm1 & 0xff;
  b[25] = (wm1 >> 8) & 0xff;
  b[26] = (wm1 >> 16) & 0xff;
  b[27] = hm1 & 0xff;
  b[28] = (hm1 >> 8) & 0xff;
  b[29] = (hm1 >> 16) & 0xff;
  return b;
}

function makeWebpVP8L(w, h) {
  const b = Buffer.alloc(25, 0);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(17, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8L', 12, 'ascii');
  b.writeUInt32LE(5, 16);
  b[20] = 0x2f;
  const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  b.writeUInt32LE(bits >>> 0, 21);
  return b;
}

function makeWebpVP8(w, h) {
  const b = Buffer.alloc(30, 0);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8 ', 12, 'ascii');
  b.writeUInt32LE(10, 16);
  b[23] = 0x9d; b[24] = 0x01; b[25] = 0x2a;
  b.writeUInt16LE(w, 26);
  b.writeUInt16LE(h, 28);
  return b;
}

// ---------------- 1. lib/office.js ----------------
test('office.js: TTL retry cache does not permanently lock out NO_OFFICE', async () => {
  OFFICE.resetOfficeCache();
  let fakeNow = 1_000_000;
  let spawnCalls = 0;
  let nextResponse = { ok: false, error: 'NO_OFFICE' };

  const fakeSpawn = (cmd, args) => {
    spawnCalls++;
    const jobFile = args[args.length - 1];
    const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    fs.writeFileSync(job.out, JSON.stringify(nextResponse), 'utf8');
    const ev = new EventEmitter();
    ev.pid = 43210;
    ev.stderr = new EventEmitter();
    ev.kill = () => {};
    process.nextTick(() => ev.emit('close', 0));
    return ev;
  };

  const r1 = await OFFICE.convert([{ src: 'a.doc', dst: 'a.docx', fmt: 'docx' }], 5000, {
    _spawn: fakeSpawn,
    _now: () => fakeNow,
    ttlMs: 60000,
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'NO_OFFICE');
  assert.equal(spawnCalls, 1);
  assert.equal(OFFICE.isOfficeUnavailable(fakeNow), true);

  // Within TTL -> cached
  fakeNow += 30000;
  const r2 = await OFFICE.convert([{ src: 'a.doc', dst: 'a.docx', fmt: 'docx' }], 5000, {
    _spawn: fakeSpawn,
    _now: () => fakeNow,
  });
  assert.equal(r2.cached, true);
  assert.equal(spawnCalls, 1);

  // After TTL expires -> retries and succeeds
  fakeNow += 35000;
  nextResponse = { ok: true, app: 'Word.Application', results: [{ src: 'a.doc', dst: 'a.docx', ok: true }] };
  const r3 = await OFFICE.convert([{ src: 'a.doc', dst: 'a.docx', fmt: 'docx' }], 5000, {
    _spawn: fakeSpawn,
    _now: () => fakeNow,
  });
  assert.equal(r3.ok, true);
  assert.equal(spawnCalls, 2);
  assert.equal(OFFICE.isOfficeUnavailable(fakeNow), false);
  OFFICE.resetOfficeCache();
});

test('office.js: timeout terminates spawned process tree via taskkill /T /F without touching unrelated Word', async () => {
  OFFICE.resetOfficeCache();
  const taskkillCalls = [];
  let killedProc = false;

  const hangingSpawn = (cmd, args) => {
    const jobFile = args[args.length - 1];
    const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    if (job.comPidFile) fs.writeFileSync(job.comPidFile, '98765\n', 'ascii');
    const ev = new EventEmitter();
    ev.pid = 55555;
    ev.stderr = new EventEmitter();
    ev.kill = () => {
      killedProc = true;
      process.nextTick(() => ev.emit('close', 1));
    };
    return ev;
  };

  const fakeExecFile = (cmd, args, opts, cb) => {
    taskkillCalls.push({ cmd, args });
    if (cb) cb(null, '', '');
  };

  const res = await OFFICE.convert([{ src: 'hang.doc', dst: 'hang.docx', fmt: 'docx' }], 30, {
    _spawn: hangingSpawn,
    _execFile: fakeExecFile,
    _killGraceMs: 20,
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'TIMEOUT');
  assert.equal(killedProc, true);
  assert.equal(OFFICE.isOfficeUnavailable(), false, 'timeout must not cache NO_OFFICE');
  if (process.platform === 'win32') {
    assert.ok(taskkillCalls.some(c => c.cmd === 'taskkill' && c.args.includes('/T') && c.args.includes('/F') && c.args.includes('55555')));
    assert.ok(taskkillCalls.some(c => c.cmd === 'taskkill' && c.args.includes('98765')));
    assert.ok(!taskkillCalls.some(c => c.args.includes('/IM')), 'must never kill by /IM image name');
  }
});

test('office.js: chunkReplacePairs splits strings > 150 chars for fmt:replace', async () => {
  OFFICE.resetOfficeCache();
  const longFind = '某市某区某镇农村公路改造及配套基础设施建设一期工程施工招标项目'.repeat(6); // > 180 chars
  const longRepl = '新中标候选示范区乡村振兴道路提升改造及智慧照明工程施工总承包项目'.repeat(6);
  assert.ok(longFind.length > 150);
  assert.ok(longRepl.length > 150);

  let capturedJob = null;
  const fakeSpawn = (cmd, args) => {
    const jobFile = args[args.length - 1];
    capturedJob = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    fs.writeFileSync(capturedJob.out, JSON.stringify({ ok: true, app: 'Word.Application', results: [{ src: 'x.doc', ok: true, replaced: 1 }] }), 'utf8');
    const ev = new EventEmitter();
    ev.pid = 11111;
    ev.stderr = new EventEmitter();
    ev.kill = () => {};
    process.nextTick(() => ev.emit('close', 0));
    return ev;
  };

  const r = await OFFICE.convert([{ src: 'x.doc', fmt: 'replace', pairs: [{ k: longFind, v: longRepl }] }], 5000, { _spawn: fakeSpawn });
  assert.equal(r.ok, true);
  const pair = capturedJob.tasks[0].pairs[0];
  assert.ok(pair.kChunks.length >= 2);
  assert.ok(pair.vChunks.length >= 2);
  assert.ok(pair.kChunks.every(c => c.length <= 150));
  assert.ok(pair.vChunks.every(c => c.length <= 150));
  assert.equal(pair.kChunks.join(''), longFind);
  assert.equal(pair.vChunks.join(''), longRepl);
});

// ---------------- 2. lib/fill.js & lib/commitbook.js & lib/reuse.js ----------------
test('fill.js & commitbook.js: <w:tc> tags with XML attributes are matched and filled', async () => {
  const tmp = makeTempDir();
  try {
    // Test fill.js fillTables with <w:tc w:id="...">
    const fillSrc = path.join(tmp, 'fill_attr.docx');
    const fillDest = path.join(tmp, 'fill_attr_out.docx');
    fs.writeFileSync(fillSrc, makeRawDocx({
      documentXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tr w:rsidR="001">
        <w:tc w:id="c1"><w:p><w:r><w:t>项目名称</w:t></w:r></w:p></w:tc>
        <w:tc w:id="c2"><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc xml:space="preserve"><w:p><w:r><w:t>项目经理</w:t></w:r></w:p></w:tc>
        <w:tc w:rsidR="002"><w:p><w:r><w:t>请填写</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
    }));
    const fr = await FILL.fillTemplate(fillSrc, fillDest, { 项目名称: '庐山大道改造工程', 项目经理: '王建国' });
    assert.equal(fr.filled['项目名称'], 1);
    assert.equal(fr.filled['项目经理'], 1);
    const scannedFill = COMPLIANCE.scanDocxFullText(fillDest).text;
    assert.ok(scannedFill.includes('庐山大道改造工程'));
    assert.ok(scannedFill.includes('王建国'));

    // Test commitbook.js readDocxOrig & fillCommitDocx with <w:tc w:id="...">
    const cbSrc = path.join(tmp, 'commit_attr.docx');
    const cbDest = path.join(tmp, 'commit_attr_out.docx');
    fs.writeFileSync(cbSrc, makeRawDocx({
      documentXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tr w:rsidR="00A">
        <w:tc w:id="a1"><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc>
        <w:tc w:id="a2"><w:p><w:r><w:t>项目负责人</w:t></w:r></w:p></w:tc>
        <w:tc w:id="a3"><w:p><w:r><w:t>姓名：李四</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr w:rsidR="00B">
        <w:tc w:id="b1"><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc>
        <w:tc w:id="b2"><w:p><w:r><w:t>工期</w:t></w:r></w:p></w:tc>
        <w:tc w:id="b3"><w:p><w:r><w:t>90（日历天）</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
    }));
    const orig = CB.readDocxOrig(cbSrc);
    assert.equal(orig[1], '姓名：李四');
    assert.equal(orig[2], '90（日历天）');

    const cbRes = CB.fillCommitDocx(cbSrc, cbDest, [
      { no: 1, label: '项目负责人', value: '姓名：王五' },
      { no: 2, label: '工期', value: '120（日历天）' },
    ]);
    assert.equal(cbRes.filled, 2);
    const updatedOrig = CB.readDocxOrig(cbDest);
    assert.equal(updatedOrig[1], '姓名：王五');
    assert.equal(updatedOrig[2], '120（日历天）');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fill.js & reuse.js: fillXlsx handles richText cells preserving run styles & cross-run placeholders', async () => {
  const tmp = makeTempDir();
  try {
    const src = path.join(tmp, 'tpl.xlsx');
    const dest = path.join(tmp, 'out.xlsx');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    // Split placeholder across runs with bold font on middle run
    ws.getCell('A1').value = {
      richText: [
        { text: '项目：', font: { size: 11 } },
        { text: '{{', font: { size: 11 } },
        { text: '项目名称', font: { bold: true, color: { argb: 'FFFF0000' } } },
        { text: '}}', font: { size: 11 } },
      ],
    };
    // Single-run richText with old->new pair replacement
    ws.getCell('A2').value = {
      richText: [
        { text: '旧公司名称有限公司报价单', font: { italic: true, size: 12 } },
      ],
    };
    // RichText label cell -> fills right cell B3
    ws.getCell('A3').value = {
      richText: [
        { text: '项目经理：', font: { bold: true } },
      ],
    };
    ws.getCell('B3').value = null;
    await wb.xlsx.writeFile(src);

    // reuse.analyze should also extract richText from xlsx
    const analyzed = await REUSE.analyze([src]);
    assert.ok(analyzed.files[0].placeholders.includes('项目名称'));

    const res = await FILL.fillTemplate(src, dest, { 项目名称: '赣州智慧水务一期工程', 项目经理: '张敏' }, {
      pairs: [{ key: '投标人名称', old: '旧公司名称有限公司', new: '江西标序建设有限公司' }],
    });
    assert.equal(res.filled['项目名称'], 1);
    assert.equal(res.filled['项目经理'], 1);

    const wbOut = new ExcelJS.Workbook();
    await wbOut.xlsx.readFile(dest);
    const wsOut = wbOut.getWorksheet('Sheet1');
    const a1 = wsOut.getCell('A1').value;
    assert.ok(Array.isArray(a1.richText), 'A1 should remain richText');
    assert.equal(a1.richText.map(r => r.text).join(''), '项目：赣州智慧水务一期工程');
    const boldRun = a1.richText.find(r => r.text.includes('赣州智慧水务一期工程'));
    assert.equal(boldRun.font.bold, true);

    const a2 = wsOut.getCell('A2').value;
    assert.ok(Array.isArray(a2.richText));
    assert.equal(a2.richText.map(r => r.text).join(''), '江西标序建设有限公司报价单');
    assert.equal(a2.richText[0].font.italic, true);

    assert.equal(wsOut.getCell('B3').value, '张敏');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 3. lib/compose.js & lib/dengji.js ----------------
test('compose.js: imageSize parses PNG/JPEG/GIF/BMP/WebP and returns fallback dimensions for truncated headers', async () => {
  assert.deepEqual(COMPOSE.imageSize(makePngBuffer(320, 240)), { w: 320, h: 240, type: 'png' });
  assert.deepEqual(COMPOSE.imageSize(makeJpegHeader(640, 480)), { w: 640, h: 480, type: 'jpg' });
  assert.deepEqual(COMPOSE.imageSize(makeGifBuffer(120, 90)), { w: 120, h: 90, type: 'gif' });
  assert.deepEqual(COMPOSE.imageSize(makeBmpBuffer(200, 150, false)), { w: 200, h: 150, type: 'bmp' });
  assert.deepEqual(COMPOSE.imageSize(makeBmpBuffer(200, 150, true)), { w: 200, h: 150, type: 'bmp' });
  assert.deepEqual(COMPOSE.imageSize(makeWebpVP8X(1024, 768)), { w: 1024, h: 768, type: 'webp' });
  assert.deepEqual(COMPOSE.imageSize(makeWebpVP8L(500, 400)), { w: 500, h: 400, type: 'webp' });
  assert.deepEqual(COMPOSE.imageSize(makeWebpVP8(800, 600)), { w: 800, h: 600, type: 'webp' });

  // Truncated JPEG / WebP -> safe fallback instead of null
  const truncJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const fbJpg = COMPOSE.imageSize(truncJpg);
  assert.equal(fbJpg.type, 'jpg');
  assert.equal(fbJpg.w, 800);
  assert.equal(fbJpg.h, 600);
  assert.equal(fbJpg.fallback, true);

  const truncWebp = Buffer.from('RIFF\x10\x00\x00\x00WEBP', 'ascii');
  const fbWebp = COMPOSE.imageSize(truncWebp);
  assert.equal(fbWebp.type, 'webp');
  assert.equal(fbWebp.fallback, true);

  // composeDocx embeds PNG + GIF + BMP + WebP cleanly
  const tmp = makeTempDir();
  try {
    const outDocx = path.join(tmp, 'composed.docx');
    const cr = await COMPOSE.composeDocx(outDocx, {
      docTitle: '资格证明文件',
      projectName: '测试项目',
      sections: [{
        title: '多格式图片测试',
        level: 1,
        images: [makePngBuffer(100, 100), makeGifBuffer(100, 100), makeBmpBuffer(100, 100), makeWebpVP8X(100, 100)],
      }],
    });
    assert.equal(cr.sections, 1);
    const extracted = COMPOSE.extractDocxImages(outDocx);
    assert.equal(extracted.images.length, 4);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dengji.js: handles 0-image docx by appending image paragraphs and returning explicit warning', async () => {
  const tmp = makeTempDir();
  try {
    const emptyDocx = path.join(tmp, 'no_img.docx');
    const outDocx = path.join(tmp, 'no_img_out.docx');
    const doc = new Document({
      sections: [{ children: [new Paragraph({ children: [new TextRun('等级要求查询网址：https://example.com')] })] }],
    });
    fs.writeFileSync(emptyDocx, await Packer.toBuffer(doc));

    const r = DJ.editInPlace(emptyDocx, outDocx, [], [makePngBuffer(400, 300), makeWebpVP8X(500, 350)]);
    assert.equal(r.added, 2);
    assert.equal(r.appended, true);
    assert.ok(r.warning && r.warning.length > 0, 'should return explicit warning when original has 0 images');

    const readBack = DJ.readImages(outDocx);
    assert.equal(readBack.images.length, 2);
    assert.ok(readBack.texts.some(t => t.includes('等级要求查询网址')));

    // Replace existing image in place with GIF and BMP, and test composeImagePages with WebP
    const imgDocx = path.join(tmp, 'with_img.docx');
    await COMPOSE.composeImagePages(imgDocx, {
      headTexts: ['信用等级页面'],
      images: [makePngBuffer(300, 200), makeWebpVP8L(240, 180)],
    });
    const replacedDocx = path.join(tmp, 'with_img_replaced.docx');
    const r2 = DJ.editInPlace(imgDocx, replacedDocx, [false, true], [makeGifBuffer(300, 150), makeBmpBuffer(320, 240)]);
    assert.equal(r2.kept, 1);
    assert.equal(r2.removed, 1);
    assert.equal(r2.added, 2);
    assert.equal(r2.inPlace, true);
    const rb2 = DJ.readImages(replacedDocx);
    assert.equal(rb2.images.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 4. lib/pack.js ----------------
test('pack.js: exportPack supports qual mode and full mode with BOM 目录清单.txt and missing/stale detection', () => {
  const tmp = makeTempDir();
  try {
    const projDir = path.join(tmp, 'proj');
    const qualFile = path.join(tmp, 'lib_license.pdf');
    fs.writeFileSync(qualFile, 'PDF-LICENSE');

    // Create project subfolders
    for (const sub of ['02 澄清答疑', '03 资格证明', '04 商务标', '05 技术标', '06 报价文件', '09 新点投标文件']) {
      fs.mkdirSync(path.join(projDir, sub), { recursive: true });
    }
    const swFile = path.join(projDir, '04 商务标', '商务标正本.docx');
    const techFile = path.join(projDir, '05 技术标', '施工组织设计.docx');
    fs.writeFileSync(swFile, 'SW-DOC');
    fs.writeFileSync(techFile, 'TECH-DOC');
    // Ignored backup & lock files
    fs.mkdirSync(path.join(projDir, '04 商务标', '_更新前备份'), { recursive: true });
    fs.writeFileSync(path.join(projDir, '04 商务标', '_更新前备份', 'old.docx'), 'OLD');
    fs.writeFileSync(path.join(projDir, '04 商务标', '~$商务标正本.docx'), 'LOCK');

    // Make 04 商务标 older than clarification file in 02 澄清答疑
    const oldTime = new Date(Date.now() - 5 * 86400000);
    const clarTime = new Date(Date.now() - 1 * 86400000);
    fs.utimesSync(swFile, oldTime, oldTime);
    const clarFile = path.join(projDir, '02 澄清答疑', '第一次答疑澄清.pdf');
    fs.writeFileSync(clarFile, 'CLAR');
    fs.utimesSync(clarFile, clarTime, clarTime);

    const composeOrder = [{ id: 'lic1', title: '营业执照', selected: true }];
    const byId = { lic1: { id: 'lic1', name: '营业执照', files: [qualFile] } };
    const outParent = path.join(tmp, 'out');
    fs.mkdirSync(outParent, { recursive: true });

    // Legacy qual mode
    const qRes = PACK.exportPack({ name: '测试工程', composeOrder, byId, destParent: outParent, mode: 'qual' });
    assert.equal(qRes.mode, 'qual');
    assert.equal(qRes.count, 1);
    assert.ok(fs.existsSync(path.join(qRes.dir, '01-营业执照.pdf')));
    const qBom = fs.readFileSync(qRes.indexFile);
    assert.deepEqual([...qBom.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    // Full mode (default)
    const fRes = PACK.exportPack(
      { name: '测试工程', folder: projDir, composeOrder },
      outParent,
      { byId }
    );
    assert.equal(fRes.mode, 'full');
    assert.equal(fRes.count, 3); // 1 qual + 1 商务标 + 1 技术标
    assert.ok(fRes.sections.some(s => s.folder === '01-资格证明清单'));
    assert.ok(fRes.sections.some(s => s.folder === '02-商务标'));
    assert.ok(fRes.sections.some(s => s.folder === '03-技术标'));
    // Ensure backup & temp files were NOT copied
    const packedAll = [];
    const walkPacked = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walkPacked(p);
        else packedAll.push(e.name);
      }
    };
    walkPacked(fRes.dir);
    assert.ok(!packedAll.some(n => n.startsWith('~$') || n === 'old.docx'));

    // Missing & stale reporting
    assert.ok(fRes.missingCategories.includes('06 报价文件'));
    assert.ok(fRes.missingCategories.includes('09 新点投标文件'));
    assert.ok(!fRes.missingCategories.includes('03 资格证明'), 'covered by composeOrder');
    assert.ok(fRes.staleCategories.some(s => s.category === '04 商务标' && /澄清/.test(s.reason)));

    const fBom = fs.readFileSync(fRes.indexFile);
    assert.deepEqual([...fBom.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const idxStr = fBom.toString('utf8');
    assert.ok(idxStr.includes('06 报价文件'));
    assert.ok(idxStr.includes('04 商务标'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 5. lib/compliance.js ----------------
test('compliance.js: scanDocxFullText, scanFilesForKeywords, cleanDarkBidDocx, and checkCrossDocConsistency', async () => {
  const tmp = makeTempDir();
  try {
    const dirtyDoc = path.join(tmp, 'dark_bid.docx');
    const cleanOut = path.join(tmp, 'dark_bid_clean.docx');
    const txtNote = path.join(tmp, 'note.txt');

    fs.writeFileSync(dirtyDoc, makeRawDocx({
      documentXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>技术方案正文：本项目采用绿色施工工艺。</w:t></w:r></w:p>
    <w:p><w:commentRangeStart w:id="0"/><w:r><w:t>施工组织部署及进度安排</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:p>
    <w:p><w:r><w:t>正文残留：旧项目名称A工程。</w:t></w:r></w:p>
  </w:body>
</w:document>`,
      headerXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>江西九坊建设有限公司 页眉机密</w:t></w:r></w:p></w:hdr>`,
      footerXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>编制人：张三 页脚</w:t></w:r></w:p></w:ftr>`,
      footnotesXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>脚注说明参考</w:t></w:r></w:p></w:footnote></w:footnotes>`,
      endnotesXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:endnote w:id="1"><w:p><w:r><w:t>尾注条款</w:t></w:r></w:p></w:endnote></w:endnotes>`,
      commentsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="张三"><w:p><w:r><w:t>内部批注：联系九坊建设</w:t></w:r></w:p></w:comment></w:comments>`,
      coreXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>暗标技术文件</dc:title>
  <dc:creator>张三</dc:creator>
  <cp:lastModifiedBy>李四</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">2026-10-01T08:00:00Z</dcterms:created>
</cp:coreProperties>`,
      appXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Microsoft Office Word</Application>
  <Company>江西九坊建设有限公司</Company>
  <Manager>王总经理</Manager>
</Properties>`,
    }));
    fs.writeFileSync(txtNote, '备注文件：江西九坊建设有限公司', 'utf8');

    // 1) scanDocxFullText catches headers/footers/footnotes/endnotes
    const full = COMPLIANCE.scanDocxFullText(dirtyDoc);
    assert.ok(full.parts['word/header1.xml'].includes('江西九坊建设有限公司'));
    assert.ok(full.parts['word/footer1.xml'].includes('张三'));
    assert.ok(full.parts['word/footnotes.xml'].includes('脚注说明参考'));
    assert.ok(full.parts['word/endnotes.xml'].includes('尾注条款'));

    // 2) scanFilesForKeywords
    const hits = COMPLIANCE.scanFilesForKeywords([dirtyDoc, txtNote], ['江西九坊建设有限公司', '张三', '旧项目名称A工程']);
    assert.equal(hits.length, 2);
    assert.ok(hits[0].hits.some(h => h.part === 'word/header1.xml' && h.keyword === '江西九坊建设有限公司'));
    assert.ok(hits[0].hits.some(h => h.part === 'word/footer1.xml' && h.keyword === '张三'));

    // 3) cleanDarkBidDocx
    const cleaned = COMPLIANCE.cleanDarkBidDocx(dirtyDoc, cleanOut, {
      stripHeaders: true,
      stripComments: true,
      keywords: ['江西九坊建设有限公司', '张三', '旧项目名称A工程'],
    });
    assert.ok(cleaned.removedMeta.some(m => m.field === 'dc:creator' && m.value === '张三'));
    assert.ok(cleaned.removedMeta.some(m => m.field === 'Company' && m.value === '江西九坊建设有限公司'));
    assert.ok(cleaned.strippedParts.includes('word/header1.xml'));
    assert.ok(cleaned.strippedParts.includes('word/footer1.xml'));
    assert.ok(cleaned.strippedParts.includes('word/comments.xml'));
    // Header/footer keyword should be gone, body keyword should remain in remainingHits
    assert.ok(!cleaned.remainingHits.some(h => h.keyword === '江西九坊建设有限公司'));
    assert.ok(cleaned.remainingHits.some(h => h.keyword === '旧项目名称A工程' && h.part === 'word/document.xml'));

    // 4) In-place cleaning creates backup under _更新前备份
    const inPlaceRes = COMPLIANCE.cleanDarkBidDocx(dirtyDoc, dirtyDoc, { stripHeaders: true, stripComments: true });
    assert.ok(inPlaceRes.backupPath && fs.existsSync(inPlaceRes.backupPath));
    assert.ok(inPlaceRes.backupPath.includes('_更新前备份'));

    // 4b) stripHeaders: false & stripComments: false preserve header/footer/comment text while stripping metadata
    const keepHdrOut = path.join(tmp, 'keep_hdr.docx');
    const keepRes = COMPLIANCE.cleanDarkBidDocx(inPlaceRes.backupPath, keepHdrOut, {
      stripHeaders: false,
      stripComments: false,
      keywords: ['江西九坊建设有限公司'],
    });
    assert.ok(keepRes.removedMeta.length > 0);
    assert.ok(!keepRes.strippedParts.includes('word/header1.xml'));
    assert.ok(keepRes.remainingHits.some(h => h.part === 'word/header1.xml'));

    // 5) checkCrossDocConsistency (explicit list + auto-walking project folder)
    const docA = path.join(tmp, 'a.docx');
    const docB = path.join(tmp, 'b.txt');
    const project = {
      name: '遂川县农村饮水安全巩固工程',
      fields: {
        项目名称: { value: '遂川县农村饮水安全巩固工程' },
        项目编号: { value: 'SC-2026-001' },
        工期: { value: '90日历天' },
        项目经理: { value: '陈明' },
      },
      bid: {
        投标报价: '123456.78',
        投标报价大写: '壹拾贰万叁仟肆佰伍拾陆元柒角捌分',
      },
    };
    const mkDoc = async (dest, lines) => {
      const d = new Document({ sections: [{ children: lines.map(t => new Paragraph({ children: [new TextRun(t)] })) }] });
      fs.writeFileSync(dest, await Packer.toBuffer(d));
    };
    await mkDoc(docA, [
      '项目名称：遂川县农村饮水安全巩固工程',
      '项目编号：SC-2026-001',
      '投标报价：123456.78元',
      '投标报价大写：壹拾贰万叁仟肆佰伍拾陆元柒角捌分',
      '工期：90日历天',
      '项目经理：陈明',
    ]);
    fs.writeFileSync(docB, '项目名称：遂川县农村饮水安全巩固工程\n项目编号：SC-2026-001\n工期：90日历天\n', 'utf8');

    const okCheck = COMPLIANCE.checkCrossDocConsistency(project, [docA, docB]);
    assert.equal(okCheck.ok, true);
    assert.equal(okCheck.mismatches.length, 0);

    // Introduce mismatches + old project residue
    await mkDoc(docA, [
      '项目名称：万安县老旧小区改造工程',
      '项目编号：WA-2025-999',
      '投标报价：999999.00元',
      '投标报价大写：壹拾贰万叁仟肆佰伍拾陆元柒角捌分',
      '工期：60日历天',
      '项目经理：赵六',
    ]);
    const badCheck = COMPLIANCE.checkCrossDocConsistency(project, [docA, docB]);
    assert.equal(badCheck.ok, false);
    const badFields = new Set(badCheck.mismatches.map(m => m.field));
    assert.ok(badFields.has('项目名称'));
    assert.ok(badFields.has('项目编号'));
    assert.ok(badFields.has('投标报价'));
    assert.ok(badFields.has('工期'));
    assert.ok(badFields.has('项目经理'));

    // Auto-walk folder mode (skipping 01 招标文件, 02 澄清答疑, _更新前备份, ~$ locks)
    const pDir = path.join(tmp, 'auto_proj');
    fs.mkdirSync(path.join(pDir, '01 招标文件'), { recursive: true });
    fs.mkdirSync(path.join(pDir, '04 商务标', '_更新前备份'), { recursive: true });
    fs.writeFileSync(path.join(pDir, '01 招标文件', 'raw.txt'), '项目编号：WRONG-TENDER-NO\n', 'utf8');
    fs.writeFileSync(path.join(pDir, '04 商务标', '_更新前备份', 'old.txt'), '项目编号：OLD-BAK-NO\n', 'utf8');
    fs.writeFileSync(path.join(pDir, '04 商务标', '~$lock.txt'), '项目编号：LOCK-NO\n', 'utf8');
    fs.writeFileSync(path.join(pDir, '04 商务标', 'bid.txt'), '项目名称：遂川县农村饮水安全巩固工程\n项目编号：SC-2026-001\n', 'utf8');
    const autoCheck = COMPLIANCE.checkCrossDocConsistency({ ...project, folder: pDir });
    assert.equal(autoCheck.ok, true);
    assert.equal(autoCheck.checkedFiles.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 6. lib/govtools.js ----------------
test('govtools.js: MIIT 16 industries SME evaluation and 生成中小企业声明函/偏离表/技术标矩阵', async () => {
  assert.equal(GOV.INDUSTRIES.length, 16);

  // 工业: >=1000人且>=40000万 -> 大型; 300人且2000万 -> 中型; 1200人但营收1000万 -> 小型(营收<40000在中小微范围)
  assert.equal(GOV.evaluateSme({ industry: '工业', employees: 1000, revenueWan: 40000 }).tier, '大型');
  assert.equal(GOV.evaluateSme({ industry: '工业', employees: 300, revenueWan: 2000 }).tier, '中型');
  assert.equal(GOV.evaluateSme({ industry: '工业', employees: 1200, revenueWan: 1000 }).tier, '小型');
  assert.equal(GOV.evaluateSme({ industry: '工业', employees: 50, revenueWan: 200 }).tier, '微型');

  // 建筑业: 营收+资产
  assert.equal(GOV.evaluateSme({ industry: '建筑业', revenueWan: 80000, assetsWan: 80000 }).tier, '大型');
  assert.equal(GOV.evaluateSme({ industry: '建筑业', revenueWan: 6000, assetsWan: 5000 }).tier, '中型');
  assert.equal(GOV.evaluateSme({ industry: '建筑业', revenueWan: 500, assetsWan: 400 }).tier, '小型');
  assert.equal(GOV.evaluateSme({ industry: '建筑业', revenueWan: 200, assetsWan: 500 }).tier, '微型');

  // 软件和信息技术服务业
  assert.equal(GOV.evaluateSme({ industry: '软件和信息技术服务业', employees: 50, revenueWan: 800 }).tier, '小型');
  assert.equal(GOV.evaluateSme({ industry: '软件和信息技术服务业', employees: 50, revenueWan: 40 }).tier, '微型');

  // 物业管理 / 农林牧渔 / 其他未列明行业
  assert.equal(GOV.evaluateSme({ industry: '物业管理', employees: 300, revenueWan: 1000 }).tier, '中型');
  assert.equal(GOV.evaluateSme({ industry: '农、林、牧、渔业', revenueWan: 49 }).tier, '微型');
  assert.equal(GOV.evaluateSme({ industry: '其他未列明行业', employees: 99 }).tier, '小型');

  // 大型企业控股禁止享受政采优惠
  const ctrl = GOV.evaluateSme({ industry: '软件和信息技术服务业', employees: 30, revenueWan: 200, controlledByLarge: true });
  assert.equal(ctrl.tier, '小型');
  assert.equal(ctrl.eligible, false);

  // Validate all 16 industries evaluate cleanly across medium/small/micro/large
  for (const ind of GOV.INDUSTRIES) {
    const medInput = { industry: ind.name };
    const largeInput = { industry: ind.name };
    const microInput = { industry: ind.name };
    for (const m of ind.metrics) {
      medInput[m] = ind.thresholds.medium[m];
      largeInput[m] = ind.thresholds.max[m];
      microInput[m] = Math.max(0, ind.thresholds.small[m] - 1);
    }
    assert.equal(GOV.evaluateSme(medInput).tier, '中型', `${ind.name} medium`);
    assert.equal(GOV.evaluateSme(largeInput).tier, '大型', `${ind.name} large`);
    assert.equal(GOV.evaluateSme(microInput).tier, '微型', `${ind.name} micro`);
  }

  const tmp = makeTempDir();
  try {
    // 1) 中小企业声明函 .docx
    const smePath = path.join(tmp, '中小企业声明函.docx');
    const smeRes = await GOV.generateSmeDocx({
      params: { industry: '建筑业', revenueWan: 1200, assetsWan: 800 },
      company: { 投标人名称: '江西示例建筑有限公司' },
      project: { fields: { 招标人: '遂川县住建局', 项目名称: '城镇老旧管网改造工程' }, bid: { 投标日期: '2026-12-14' } },
      outPath: smePath,
    });
    assert.equal(smeRes.tier, '小型');
    assert.equal(smeRes.eligible, true);
    const smeText = COMPLIANCE.scanDocxFullText(smePath).text;
    assert.ok(smeText.includes('中小企业声明函'));
    assert.ok(smeText.includes('江西示例建筑有限公司'));
    assert.ok(smeText.includes('小型企业'));

    // 2) 点对点偏离表 .docx
    const devPath = path.join(tmp, '偏离表.docx');
    const project = {
      name: '智慧园区弱电工程',
      fields: { 项目名称: '智慧园区弱电工程', 项目编号: 'ZH-2026-08' },
      sections: {
        '★实质性/否决条款': ['1.1 ★投标保证金须从企业基本账户转出，否则按废标处理。', '2.3 ▲核心交换机背板带宽不低于48Tbps。'],
        '技术要求': ['3.1 系统需支持7×24小时不间断运行与双机热备。'],
        '评分办法': [
          '1. 总体技术方案与架构设计（15分）',
          '2. 施工进度保障与工期控制措施（10分）',
          '3. 售后服务与应急响应预案（8分）',
        ],
      },
    };
    const devRes = await GOV.generateDeviationDocx({ project, outPath: devPath });
    assert.equal(devRes.totalClauses, 3);
    assert.equal(devRes.substantialCount, 2);
    const devText = COMPLIANCE.scanDocxFullText(devPath).text;
    assert.ok(devText.includes('条款号'));
    assert.ok(devText.includes('偏离说明'));
    assert.ok(devText.includes('核心交换机背板带宽'));

    // 3) 技术标大纲与评分响应矩阵
    const snippets = [
      { id: 's1', title: '智慧园区总体技术方案模板', tags: ['总体技术方案', '架构设计'], category: '技术方案', content: '采用微服务与高可用双活架构设计……' },
      { id: 's2', title: '工期进度保障措施', tags: ['施工进度', '工期控制'], category: '进度管理', content: '倒排工期计划，实行周例会与关键节点里程碑考核……' },
    ];
    const matrixPath = path.join(tmp, '技术标矩阵.docx');
    const mRes = await GOV.generateTechMatrixDocx({ project, snippets, outPath: matrixPath });
    assert.equal(mRes.matrix.totalItems, 3);
    assert.equal(mRes.matrix.totalScore, 33);
    assert.equal(mRes.matrix.matchedCount, 2);
    assert.equal(mRes.matrix.missingCount, 1);
    const matText = COMPLIANCE.scanDocxFullText(matrixPath).text;
    assert.ok(matText.includes('技术标大纲与评分响应矩阵'));
    assert.ok(matText.includes('智慧园区总体技术方案模板'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------- 7. lib/bidpkg.js ----------------
test('bidpkg.js: exportBidPkg & importBidPkg preserve files/relative paths and block Zip-Slip traversal', () => {
  const tmp = makeTempDir();
  try {
    const projDir = path.join(tmp, 'source_proj');
    fs.mkdirSync(path.join(projDir, '01 招标文件'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '04 商务标', '_更新前备份'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'jx-cache'), { recursive: true });

    const tenderPdf = path.join(projDir, '01 招标文件', 'zb.pdf');
    const bidDoc = path.join(projDir, '04 商务标', '商务标.docx');
    fs.writeFileSync(tenderPdf, 'PDF-DATA');
    fs.writeFileSync(bidDoc, 'DOCX-DATA');
    fs.writeFileSync(path.join(projDir, '04 商务标', '_更新前备份', 'bak.docx'), 'SKIP-BAK');
    fs.writeFileSync(path.join(projDir, '04 商务标', '~$商务标.docx'), 'SKIP-LOCK');
    fs.writeFileSync(path.join(projDir, 'jx-cache', 'big.bin'), 'SKIP-CACHE');

    const pkgPath = path.join(tmp, 'handover.bidpkg');
    const proj = {
      id: 'p1',
      name: '示例交接项目',
      dir: projDir,
      folder: projDir,
      tenderFiles: [tenderPdf],
      sourceFiles: [tenderPdf],
      fields: { 项目名称: { value: '示例交接项目' } },
    };

    const exp = BIDPKG.exportBidPkg(proj, pkgPath);
    assert.equal(exp.fileCount, 2);
    assert.ok(fs.existsSync(pkgPath));

    // Verify sanitized project.json inside zip uses relative paths (no C:\ or F:\ local leak)
    const rawZip = new PizZip(fs.readFileSync(pkgPath));
    const savedProj = JSON.parse(rawZip.file('project.json').asText());
    assert.equal(savedProj.dir, '.');
    assert.equal(savedProj.tenderFiles[0], '01 招标文件/zb.pdf');
    assert.ok(!rawZip.file('files/04 商务标/_更新前备份/bak.docx'));
    assert.ok(!rawZip.file('files/04 商务标/~$商务标.docx'));
    assert.ok(!rawZip.file('files/jx-cache/big.bin'));

    // Import into another folder
    const targetParent = path.join(tmp, 'imported_root');
    const imp = BIDPKG.importBidPkg(pkgPath, targetParent);
    assert.equal(imp.fileCount, 2);
    assert.equal(imp.project.dir, imp.extractedDir);
    assert.equal(imp.project.tenderFiles[0], path.join(imp.extractedDir, '01 招标文件', 'zb.pdf'));
    assert.equal(fs.readFileSync(imp.project.tenderFiles[0], 'utf8'), 'PDF-DATA');
    assert.equal(fs.readFileSync(path.join(imp.extractedDir, '04 商务标', '商务标.docx'), 'utf8'), 'DOCX-DATA');

    // Zip-Slip path traversal defense test
    const evilZipPath = path.join(tmp, 'evil.bidpkg');
    const evilZip = new PizZip();
    evilZip.file('manifest.json', JSON.stringify({ format: 'bidpkg', originalDirName: 'safe_proj' }));
    evilZip.file('project.json', JSON.stringify({ name: 'evil' }));
    evilZip.file('files/../../evil_outside.txt', 'PWNED');
    fs.writeFileSync(evilZipPath, evilZip.generate({ type: 'nodebuffer' }));

    const safeTarget = path.join(tmp, 'safe_extract');
    fs.mkdirSync(safeTarget, { recursive: true });
    assert.throws(() => BIDPKG.importBidPkg(evilZipPath, safeTarget), /Zip-Slip|穿越|不安全|非法/);
    assert.equal(fs.existsSync(path.join(tmp, 'evil_outside.txt')), false);
    assert.equal(fs.existsSync(path.join(safeTarget, 'evil_outside.txt')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
