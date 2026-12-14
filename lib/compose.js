// 资料整合：把资料库里选中的资料按顺序排成一份 Word（标题+目录+每页A4居中缩放）
const fs = require('fs');
const PizZip = require('pizzip');
const {
  Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, AlignmentType,
  TableOfContents, PageBreak, Footer, PageNumber, StyleLevel,
} = require('docx');

const FALLBACK_SIZE = { w: 800, h: 600 };

function imageSize(buf) {
  const b = Buffer.isBuffer(buf) ? buf : (buf && buf.byteLength !== undefined ? Buffer.from(buf) : null);
  if (!b || !b.length) return null;
  // PNG
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    if (b.length >= 24) {
      const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
      if (w > 0 && h > 0) return { w, h, type: 'png' };
    }
    return { ...FALLBACK_SIZE, type: 'png', fallback: true };
  }
  // JPEG
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      while (i < b.length && b[i] === 0xff) i++;
      if (i >= b.length) break;
      const marker = b[i];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i++; continue;
      }
      if (i + 2 >= b.length) break;
      const len = b.readUInt16BE(i + 1);
      if (len < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (i + 7 < b.length) {
          const h = b.readUInt16BE(i + 4), w = b.readUInt16BE(i + 6);
          if (w > 0 && h > 0) return { w, h, type: 'jpg' };
        }
        break;
      }
      i += 1 + len;
    }
    return { ...FALLBACK_SIZE, type: 'jpg', fallback: true };
  }
  // GIF (GIF87a / GIF89a)
  if (b.length >= 6) {
    const head6 = b.subarray(0, 6).toString('ascii');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') {
      if (b.length >= 10) {
        const w = b.readUInt16LE(6), h = b.readUInt16LE(8);
        if (w > 0 && h > 0) return { w, h, type: 'gif' };
      }
      return { ...FALLBACK_SIZE, type: 'gif', fallback: true };
    }
  }
  // BMP (BM)
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) {
    if (b.length >= 22) {
      const dib = b.readUInt32LE(14);
      let w = 0, h = 0;
      if (dib === 12) {
        w = b.readUInt16LE(18);
        h = b.readUInt16LE(20);
      } else if (b.length >= 26) {
        w = Math.abs(b.readInt32LE(18));
        h = Math.abs(b.readInt32LE(22));
      }
      if (w > 0 && h > 0) return { w, h, type: 'bmp' };
    }
    return { ...FALLBACK_SIZE, type: 'bmp', fallback: true };
  }
  // WebP (RIFF....WEBP)
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') {
    if (b.length >= 16) {
      const chunk = b.subarray(12, 16).toString('ascii');
      let w = 0, h = 0;
      if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
        w = b.readUInt16LE(26) & 0x3fff;
        h = b.readUInt16LE(28) & 0x3fff;
      } else if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
        const bits = b.readUInt32LE(21);
        w = (bits & 0x3fff) + 1;
        h = ((bits >> 14) & 0x3fff) + 1;
      } else if (chunk === 'VP8X' && b.length >= 30) {
        w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
        h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
      }
      if (w > 0 && h > 0) return { w, h, type: 'webp' };
    }
    return { ...FALLBACK_SIZE, type: 'webp', fallback: true };
  }
  return null;
}

// 1x1 valid PNG (for WebP placeholder replacement inside docx zip)
const DUMMY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function makeImageRun(buf, sz, box, webpJobs) {
  if (sz.type !== 'webp') return new ImageRun({ type: sz.type, data: buf, transformation: box });
  const tag = `bw_webp_${webpJobs.length}`;
  webpJobs.push({ tag, buf: Buffer.from(buf) });
  return new ImageRun({
    type: 'png',
    data: Buffer.from(DUMMY_PNG_BASE64, 'base64'),
    transformation: box,
    altText: { title: tag, description: tag, name: tag },
  });
}

function injectWebpImages(zipBuf, webpJobs) {
  if (!webpJobs || !webpJobs.length) return zipBuf;
  const zip = new PizZip(zipBuf);
  let docXml = zip.file('word/document.xml').asText();
  let rels = zip.file('word/_rels/document.xml.rels').asText();
  let ct = zip.file('[Content_Types].xml').asText();
  const relMap = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1];
    const target = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && target) relMap[id] = target;
  }
  for (const job of webpJobs) {
    const markerIdx = docXml.indexOf(`descr="${job.tag}"`);
    if (markerIdx < 0) continue;
    const after = docXml.slice(markerIdx, markerIdx + 2000);
    const rMatch = after.match(/r:embed="([^"]+)"/);
    if (!rMatch) continue;
    const rid = rMatch[1];
    const oldTarget = relMap[rid];
    if (!oldTarget) continue;
    const oldZipPath = 'word/' + oldTarget.replace(/^\/?(?:\.\.\/)*(?:word\/)?/, '');
    const newTarget = oldTarget.replace(/\.[^.]+$/, '') + `_${job.tag}.webp`;
    const newZipPath = 'word/' + newTarget.replace(/^\/?(?:\.\.\/)*(?:word\/)?/, '');
    zip.remove(oldZipPath);
    zip.file(newZipPath, job.buf);
    rels = rels.replace(new RegExp(`(<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget=")${oldTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(")`), `$1${newTarget}$2`);
  }
  if (!/Extension="webp"/i.test(ct)) {
    ct = ct.replace(/<Types\b[^>]*>/, '$&<Default Extension="webp" ContentType="image/webp"/>');
  }
  zip.file('word/document.xml', docXml);
  zip.file('word/_rels/document.xml.rels', rels);
  zip.file('[Content_Types].xml', ct);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// A4 页面 21x29.7cm，页边距 2cm → 可用 17 x 25.7cm；docx 库按 96dpi 像素计
const MAX_W = Math.round(17 / 2.54 * 96);   // ≈642
const MAX_H = Math.round(23.2 / 2.54 * 96); // 留出标题/页脚 ≈877

function fit(w, h, maxH = MAX_H) {
  const r = Math.min(MAX_W / w, maxH / h, 1.5);
  return { width: Math.round(w * r), height: Math.round(h * r) };
}

/**
 * sections: [{ title, level(1|2), images:[Buffer], docxFiles:[path], note }]
 */
async function composeDocx(dest, { docTitle, projectName, sections, withToc = true }) {
  const children = [];
  const altChunks = [];
  const webpJobs = [];
  children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 2400, after: 600 }, children: [new TextRun({ text: projectName || '', size: 32, bold: true })] }));
  children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 1200 }, children: [new TextRun({ text: docTitle || '资格证明文件', size: 52, bold: true })] }));
  if (withToc) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 300 }, children: [new TextRun({ text: '目  录', size: 36, bold: true })] }));
    children.push(new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-2' }));
  }
  sections.forEach((sec, si) => {
    const heading = new Paragraph({
      heading: sec.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1,
      pageBreakBefore: true,
      spacing: { after: 200 },
      children: [new TextRun({ text: sec.title })],
    });
    children.push(heading);
    if (sec.note) children.push(new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: sec.note, size: 21, color: '555555' })] }));
    (sec.images || []).forEach((buf, ii) => {
      const sz = imageSize(buf);
      if (!sz) return;
      const box = fit(sz.w, sz.h, ii === 0 ? MAX_H - 60 : MAX_H + 40);
      children.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        pageBreakBefore: ii > 0,
        children: [makeImageRun(buf, sz, box, webpJobs)],
      }));
    });
    (sec.docxFiles || []).forEach(f => {
      const n = altChunks.length + 1;
      altChunks.push({ n, file: f });
      children.push(new Paragraph({ children: [new TextRun({ text: `@@ALTCHUNK_${n}@@` })] }));
    });
    void si;
  });

  const doc = new Document({
    features: { updateFields: true },
    styles: {
      default: { document: { run: { font: '宋体', size: 24 } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: '黑体', size: 32, bold: true }, paragraph: { alignment: AlignmentType.CENTER, spacing: { after: 240 } } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: '黑体', size: 28, bold: true }, paragraph: { spacing: { after: 160 } } },
      ],
    },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['第 ', PageNumber.CURRENT, ' 页'] })] })] }) },
      children,
    }],
  });
  let buf = await Packer.toBuffer(doc);
  if (webpJobs.length) buf = injectWebpImages(buf, webpJobs);
  if (altChunks.length) buf = injectAltChunks(buf, altChunks);
  fs.writeFileSync(dest, buf);
  return { sections: sections.length, wordParts: altChunks.length };
}

// Word 资料以 altChunk 方式整份嵌入（Word 打开时原样展开，保留原排版）
function injectAltChunks(buf, chunks) {
  const zip = new PizZip(buf);
  let docXml = zip.file('word/document.xml').asText();
  let rels = zip.file('word/_rels/document.xml.rels').asText();
  let ct = zip.file('[Content_Types].xml').asText();
  for (const c of chunks) {
    const part = `afchunk${c.n}.docx`;
    zip.file('word/' + part, fs.readFileSync(c.file));
    const rid = `rIdAlt${c.n}`;
    rels = rels.replace('</Relationships>', `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="${part}"/></Relationships>`);
    const re = new RegExp(`<w:p>(?:(?!<w:p>)[\\s\\S])*?@@ALTCHUNK_${c.n}@@[\\s\\S]*?</w:p>`);
    docXml = docXml.replace(re, `<w:altChunk r:id="${rid}"/>`);
  }
  if (!/Extension="docx"/.test(ct)) {
    ct = ct.replace('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">', '$&<Default Extension="docx" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>');
  }
  zip.file('word/document.xml', docXml);
  zip.file('word/_rels/document.xml.rels', rels);
  zip.file('[Content_Types].xml', ct);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// 等级要求这类「图片页」文档：开头保留原文字（如查询网址），之后每页一张图，版式同 Word 默认（A4、上下2.54/左右3.17cm）
async function composeImagePages(dest, { headTexts = [], images = [] }) {
  const children = [];
  const webpJobs = [];
  for (const t of headTexts) if (String(t).trim()) children.push(new Paragraph({ children: [new TextRun({ text: String(t) })] }));
  const MAXW = Math.round(415 / 72 * 96), MAXH = Math.round(600 / 72 * 96);
  let pages = 0;
  images.forEach((buf, i) => {
    const sz = imageSize(buf); if (!sz) return;
    const r = Math.min(MAXW / sz.w, MAXH / sz.h);
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, pageBreakBefore: i > 0 || children.length > 0 && false, children: [makeImageRun(buf, sz, { width: Math.round(sz.w * r), height: Math.round(sz.h * r) }, webpJobs)] }));
    pages++;
  });
  const doc = new Document({
    styles: { default: { document: { run: { font: '宋体', size: 21 } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1800, right: 1800 } } }, children }],
  });
  let outBuf = await Packer.toBuffer(doc);
  if (webpJobs.length) outBuf = injectWebpImages(outBuf, webpJobs);
  fs.writeFileSync(dest, outBuf);
  return { dest, pages };
}

// 读取 docx 里的文字段落和图片（按出现顺序）
function extractDocxImages(file) {
  const zip = new PizZip(fs.readFileSync(file));
  const docName = Object.keys(zip.files).find(n => /^word\/document\d*\.xml$/.test(n));
  if (!docName) throw new Error('不是可读取的 Word 文件');
  const xml = zip.file(docName).asText();
  const relsName = docName.replace('word/', 'word/_rels/') + '.rels';
  const rels = zip.file(relsName) ? zip.file(relsName).asText() : '';
  const relMap = {}; let m;
  const reR = /<Relationship\s[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*?\/?>/g;
  while ((m = reR.exec(rels))) relMap[m[1]] = m[2];
  const reR2 = /<Relationship\s[^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"[^>]*?\/?>/g;
  while ((m = reR2.exec(rels))) relMap[m[2]] = m[1];
  const texts = []; const images = []; const seen = new Set();
  const paras = xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || [];
  for (const p of paras) {
    const ids = [...p.matchAll(/(?:r:embed|r:id)="([^"]+)"/g)].map(x => x[1]).filter(id => relMap[id] && /media\//.test(relMap[id]));
    let t = p.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
    if (t) texts.push(t);
    if (ids.length) {
      for (const id of ids) {
        const target = 'word/' + relMap[id].replace(/^\/?(?:\.\.\/)*(?:word\/)?/, '');
        if (seen.has(target + images.length)) continue;
        const f = zip.file(target); if (f) images.push(Buffer.from(f.asUint8Array()));
      }
    }
  }
  return { texts, images };
}

module.exports = { composeDocx, imageSize, composeImagePages, extractDocxImages };
