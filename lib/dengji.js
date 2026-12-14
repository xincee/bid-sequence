// 等级要求：在原文件上直接改——删掉指定的图片（旧承诺函页），新截图按原图片的格式/大小接在后面
// 原来的页面、版式、页边距、文字、其它图片全部不动
const fs = require('fs');
const PizZip = require('pizzip');
const { imageSize } = require('./compose');

const RUN_RE = /<w:r[\s>](?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g;
const REF_RE = /(?:r:embed|r:id)="([^"]+)"/g;

function loadParts(zip) {
  const docName = Object.keys(zip.files).find(n => /^word\/document\d*\.xml$/.test(n));
  if (!docName) throw new Error('不是可读取的 Word(docx) 文件');
  const relsName = docName.replace('word/', 'word/_rels/') + '.rels';
  const rels = zip.file(relsName) ? zip.file(relsName).asText() : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const relMap = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1]; const t = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && t) relMap[id] = t;
  }
  return { docName, relsName, rels, relMap, xml: zip.file(docName).asText() };
}

// 按文档顺序列出每一处图片（以 run 为单位）
function listImageRuns(xml, relMap) {
  const out = [];
  for (const m of xml.matchAll(RUN_RE)) {
    const run = m[0];
    if (!/<w:pict[\s>]|<w:drawing[\s>]|<w:object[\s>]/.test(run)) continue;
    const ids = [...run.matchAll(REF_RE)].map(x => x[1]).filter(id => relMap[id] && /media\//.test(relMap[id]));
    for (const id of ids) out.push({ start: m.index, end: m.index + run.length, rid: id, target: 'word/' + relMap[id].replace(/^\/?(?:\.\.\/)*(?:word\/)?/, ''), run });
  }
  return out;
}

function readImages(file) {
  const zip = new PizZip(fs.readFileSync(file));
  const { xml, relMap } = loadParts(zip);
  const imgs = listImageRuns(xml, relMap);
  const texts = [];
  for (const p of xml.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || []) {
    const t = p.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
    if (t) texts.push(t);
  }
  return { texts, images: imgs.map(i => { const f = zip.file(i.target); return f ? Buffer.from(f.asUint8Array()) : Buffer.alloc(0); }) };
}

const IMAGE_MIME_MAP = {
  png: ['png', 'image/png'],
  jpg: ['jpeg', 'image/jpeg'],
  jpeg: ['jpeg', 'image/jpeg'],
  gif: ['gif', 'image/gif'],
  bmp: ['bmp', 'image/bmp'],
  webp: ['webp', 'image/webp'],
};

function buildImageParagraph(rid, sz, docPrId, name) {
  // Fit within A4 printable area (~415pt x 600pt, 1pt = 12700 EMU)
  const MAXW = 415 * 12700;
  const MAXH = 600 * 12700;
  const r = Math.min(MAXW / sz.w, MAXH / sz.h);
  const cx = Math.max(1, Math.round(sz.w * r));
  const cy = Math.max(1, Math.round(sz.h * r));
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${name}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function editInPlace(src, dest, keep, newImages) {
  const zip = new PizZip(fs.readFileSync(src));
  const parts = loadParts(zip);
  let { xml, rels } = parts;
  const imgs = listImageRuns(xml, parts.relMap);
  const keepArr = Array.isArray(keep) ? keep : [];
  const listNew = Array.isArray(newImages) ? newImages : [];
  const warnings = [];
  // 模板：第一张被删掉的图（旧承诺函页的格式），没有就用最后一张保留的
  const firstDropIdx = imgs.findIndex((_, i) => keepArr[i] === false);
  const tmpl = imgs[firstDropIdx >= 0 ? firstDropIdx : imgs.length - 1];
  // 插入位置：第一张被删的图原来的位置；没有删的就接在最后一张图后面；原文件0图则插在 sectPr 或 </w:body> 前
  // 先计算要删的 run（同一 run 里所有图都删才删 run）
  const runs = new Map();
  imgs.forEach((im, i) => { const r = runs.get(im.start) || { start: im.start, end: im.end, all: [], drop: [] }; r.all.push(i); if (keepArr[i] === false) r.drop.push(i); runs.set(im.start, r); });
  const dropRuns = [...runs.values()].filter(r => r.drop.length && r.drop.length === r.all.length);
  let insertAt = firstDropIdx >= 0 ? imgs[firstDropIdx].start : (imgs.length ? imgs[imgs.length - 1].end : xml.lastIndexOf('<w:sectPr'));
  if (insertAt < 0) insertAt = xml.lastIndexOf('</w:body>');
  if (insertAt < 0) throw new Error('Word 文档结构异常，找不到正文插入位置');
  if (imgs.length === 0) {
    warnings.push(listNew.length ? '原文档中未检测到已有图片，已将新图片作为新段落追加至正文末尾' : '原文档中未检测到已有图片');
    if (!/\bxmlns:r=/.test(xml)) {
      xml = xml.replace(/<w:document\b/, '<w:document xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
      // Recalculate insertAt after modifying <w:document> opening tag
      insertAt = xml.lastIndexOf('<w:sectPr');
      if (insertAt < 0) insertAt = xml.lastIndexOf('</w:body>');
    }
  }
  // 新图片 run / paragraph
  let ct = zip.file('[Content_Types].xml').asText();
  const ensureDefault = (ext, type) => { if (!new RegExp(`Extension="${ext}"`, 'i').test(ct)) ct = ct.replace(/<Types\b[^>]*>/, m => `${m}<Default Extension="${ext}" ContentType="${type}"/>`); };
  let newRuns = '';
  let added = 0;
  const stamp = Date.now() % 100000;
  listNew.forEach((buf, k) => {
    const sz = imageSize(buf);
    if (!sz) {
      warnings.push(`第 ${k + 1} 张图片格式无法识别，已跳过`);
      return;
    }
    const [ext, mime] = IMAGE_MIME_MAP[sz.type] || ['png', 'image/png'];
    ensureDefault(ext, mime);
    const rid = `rIdBw${stamp}${k}`;
    const target = `media/bw_${stamp}_${k}.${ext}`;
    zip.file('word/' + target, buf);
    rels = rels.replace('</Relationships>', `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/></Relationships>`);
    if (!tmpl) {
      newRuns += buildImageParagraph(rid, sz, 90000 + k, `Picture ${k + 1}`);
      added++;
      return;
    }
    let run = tmpl.run;
    run = run.replace(new RegExp(`((?:r:embed|r:id)=")${tmpl.rid}(")`, 'g'), `$1${rid}$2`);
    // VML：保持宽度，按图片比例算高度
    run = run.replace(/style="([^"]*)"/g, (all, st) => {
      const w = st.match(/width:\s*([\d.]+)pt/); if (!w || !/height:/.test(st)) return all;
      const h = (parseFloat(w[1]) * sz.h / sz.w).toFixed(2);
      return `style="${st.replace(/height:\s*[\d.]+pt/, `height:${h}pt`)}"`;
    });
    run = run.replace(/(<v:shape\b[^>]*\bid=")([^"]+)(")/g, `$1_x0000_bw${stamp}${k}$3`).replace(/\bo:spid="[^"]*"/g, `o:spid="_x0000_bw${stamp}${k}"`);
    // DrawingML：保持宽度 cx，按比例算 cy
    const cxm = run.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
    if (cxm) {
      const cy = Math.round(+cxm[1] * sz.h / sz.w);
      run = run.replace(/(<wp:extent\s+cx="\d+"\s+cy=")\d+(")/, `$1${cy}$2`).replace(/(<a:ext\s+cx="\d+"\s+cy=")\d+(")/, `$1${cy}$2`);
      run = run.replace(/(<wp:docPr\b[^>]*\bid=")\d+(")/, `$1${90000 + k}$2`);
    }
    // 去掉模板 run 里的文字，只留图片
    run = run.replace(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g, '');
    newRuns += run;
    added++;
  });
  // 先插入新内容，再从后往前删
  const edits = dropRuns.map(r => ({ start: r.start, end: r.end, text: '' }));
  edits.push({ start: insertAt, end: insertAt, text: newRuns, insert: true });
  edits.sort((a, b) => b.start - a.start || (a.insert ? 1 : -1));
  for (const e of edits) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end);
  zip.file(parts.docName, xml);
  zip.file(parts.relsName, rels);
  zip.file('[Content_Types].xml', ct);
  fs.writeFileSync(dest, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const keptCount = imgs.filter((_, i) => keepArr[i] !== false).length;
  return {
    dest,
    kept: keptCount,
    removed: imgs.length - keptCount,
    added,
    inPlace: imgs.length > 0,
    appended: imgs.length === 0 && added > 0,
    warning: warnings.length ? warnings.join('；') : undefined,
    warnings,
  };
}

module.exports = { readImages, editInPlace, listImageRuns };
