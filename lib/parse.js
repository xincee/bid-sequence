// 文档文本提取：docx / doc / pdf / txt
const fs = require('fs');
const path = require('path');

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

async function pdfText(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, disableFontFace: true, isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let lastY = null; let line = ''; const lines = []; const seen = new Map();
    for (const it of tc.items) {
      // 有些PDF（计价软件导出）同一文字叠印两次模拟加粗（位置相同或偏移<1.5pt），去重
      if (it.str && it.str.trim() && it.transform) {
        const x = it.transform[4], y = it.transform[5];
        const list = seen.get(it.str) || [];
        if (list.some(p => Math.abs(p[0] - x) < 1.5 && Math.abs(p[1] - y) < 1.5)) { if (it.hasEOL) { lines.push(line); line = ''; lastY = null; } continue; }
        list.push([x, y]); seen.set(it.str, list);
      }
      const y = it.transform ? Math.round(it.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
      line += it.str;
      if (it.hasEOL) { lines.push(line); line = ''; lastY = null; continue; }
      lastY = y;
    }
    if (line) lines.push(line);
    pages.push(lines.join('\n'));
  }
  await doc.destroy();
  return { text: pages.join('\n'), pages: doc.numPages, pageTexts: pages };
}

async function docxText(file) {
  const mammoth = require('mammoth');
  const r = await mammoth.extractRawText({ path: file });
  return { text: r.value };
}

async function docText(file) {
  const WordExtractor = require('word-extractor');
  const ex = new WordExtractor();
  const d = await ex.extract(file);
  return { text: d.getBody() };
}

async function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  let r;
  if (ext === '.pdf') r = await pdfText(file);
  else if (ext === '.docx' || ext === '.docm') r = await docxText(file);
  else if (ext === '.doc' || ext === '.wps') r = await docText(file);
  else if (ext === '.txt' || ext === '.md') r = { text: fs.readFileSync(file, 'utf8') };
  else throw new Error('暂不支持的文件类型：' + ext + '（支持 PDF / Word / TXT）');
  const text = (r.text || '').replace(/\r/g, '').replace(/　/g, ' ');
  const warn = [];
  const meaningful = text.replace(/\s/g, '').length;
  if (ext === '.pdf' && meaningful < 50 * Math.max(1, r.pages || 1) * 0.2) {
    warn.push('这个PDF几乎读不出文字，可能是扫描件。请向代理要Word/可复制版，或先用WPS/Adobe做OCR后再放进来。');
  }
  return { file, name: path.basename(file), text, warn, pageTexts: r.pageTexts || null };
}

// 报价文件（计价软件导出的投标总价/清单计价表）读取
function readBidPrice(text) {
  const t = text.replace(/[ \t]+/g, ' ');
  const out = {};
  const m = t.match(/投标(?:总价|总报价|报价)\s*[（(]?\s*小写\s*[)）]?\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)/) || t.match(/投标(?:总价|总报价)\s*[:：]\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)\s*元?/);
  if (m) out.投标报价 = m[1].replace(/,/g, '');
  const up = t.match(/投标(?:总价|总报价|报价)\s*[（(]?\s*大写\s*[)）]?\s*[:：]?\s*([零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分整正]{2,40})/); if (up) out.大写 = up[1];
  const g = t.match(/工程名称\s*[:：]\s*([^\n]+?)(?=\s+标段|\s*$|\n)/m); if (g) out.工程名称 = g[1].trim();
  const b = t.match(/标段(?:名称)?\s*[:：]\s*([^\n]+?)(?=\s+第\s*\d+\s*页|\s*$|\n)/m); if (b) out.标段 = b[1].trim();
  const d = t.match(/编制(?:时间|日期)\s*[:：]\s*(20\d{2}[-年./]\d{1,2}[-月./]\d{1,2})/); if (d) out.编制日期 = d[1];
  out.isPriceFile = !!m && /清单计价表|投标总价|单位工程|费用汇总/.test(t);
  return out;
}

module.exports = { extractText, readBidPrice };
