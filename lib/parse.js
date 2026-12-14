// 文档文本提取：docx / doc / pdf / xlsx / xls / txt
const fs = require('fs');
const path = require('path');

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const PDF_LINE_Y_TOL = 3;

async function pdfText(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, disableFontFace: true, isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const rawItems = tc.items || [];
    const hasCoords = rawItems.some(it => Array.isArray(it.transform) && it.transform.length >= 6);
    const lines = [];
    if (hasCoords) {
      const pts = rawItems
        .filter(it => it && typeof it.str === 'string' && it.str.length > 0)
        .map((it, idx) => ({
          str: it.str,
          x: it.transform ? it.transform[4] : 0,
          y: it.transform ? it.transform[5] : 0,
          w: typeof it.width === 'number' ? it.width : 0,
          idx,
        }));
      pts.sort((a, b) => (b.y - a.y) || (a.x - b.x) || (a.idx - b.idx));
      const clusters = [];
      for (const pt of pts) {
        const last = clusters[clusters.length - 1];
        if (last && Math.abs(pt.y - last.y) <= PDF_LINE_Y_TOL) last.items.push(pt);
        else clusters.push({ y: pt.y, items: [pt] });
      }
      const seen = new Map();
      for (const cl of clusters) {
        cl.items.sort((a, b) => (a.x - b.x) || (a.idx - b.idx));
        let line = '';
        let prev = null;
        for (const it of cl.items) {
          // 有些PDF（计价软件导出）同一文字叠印两次模拟加粗（位置相同或偏移<1.5pt），去重
          if (it.str.trim()) {
            const list = seen.get(it.str) || [];
            if (list.some(p => Math.abs(p[0] - it.x) < 1.5 && Math.abs(p[1] - it.y) < 1.5)) continue;
            list.push([it.x, it.y]);
            seen.set(it.str, list);
          }
          if (prev && prev.w > 0 && it.x - (prev.x + prev.w) > 3 && !/\s$/.test(line) && !/^\s/.test(it.str)) {
            line += ' ';
          }
          line += it.str;
          prev = it;
        }
        if (line) lines.push(line);
      }
    } else {
      let lastY = null; let line = ''; const seen = new Map();
      for (const it of rawItems) {
        if (it.str && it.str.trim() && it.transform) {
          const x = it.transform[4], y = it.transform[5];
          const list = seen.get(it.str) || [];
          if (list.some(p => Math.abs(p[0] - x) < 1.5 && Math.abs(p[1] - y) < 1.5)) { if (it.hasEOL) { lines.push(line); line = ''; lastY = null; } continue; }
          list.push([x, y]); seen.set(it.str, list);
        }
        const y = it.transform ? Math.round(it.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
        line += it.str || '';
        if (it.hasEOL) { lines.push(line); line = ''; lastY = null; continue; }
        lastY = y;
      }
      if (line) lines.push(line);
    }
    pages.push(lines.join('\n'));
  }
  await doc.destroy();
  const text = pages.join('\n');
  const meaningful = text.replace(/\s/g, '').length;
  const needsOcr = meaningful < 50 * Math.max(1, doc.numPages || 1) * 0.2;
  return { text, pages: doc.numPages, pageTexts: pages, needsOcr };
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

function unwrapExcelVal(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  }
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map(r => r.text || '').join('');
    if (v.result !== undefined) return unwrapExcelVal(v.result);
    if (v.text !== undefined) return unwrapExcelVal(v.text);
    if (v.error !== undefined) return '';
    return '';
  }
  return String(v);
}

function decodeTextBuffer(buf) {
  if (!buf || !buf.length) return '';
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) { swapped[i - 2] = buf[i + 1]; swapped[i - 1] = buf[i]; }
    return swapped.toString('utf16le');
  }
  let utf8 = buf.toString('utf8');
  if (utf8.charCodeAt(0) === 0xFEFF) utf8 = utf8.slice(1);
  if (utf8.includes('\uFFFD')) {
    try {
      const gbk = new TextDecoder('gb18030').decode(buf);
      const uBad = (utf8.match(/\uFFFD/g) || []).length;
      const gBad = (gbk.match(/\uFFFD/g) || []).length;
      if (gBad < uBad) return gbk;
    } catch { /* ignore */ }
  }
  return utf8;
}

function parseHtmlOrXmlTableText(raw) {
  const clean = raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const decodeEnt = s => s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const rows = [];
  const rowRe = /<(?:tr|Row|ss:Row)\b[^>]*>([\s\S]*?)<\/(?:tr|Row|ss:Row)>/gi;
  let rm;
  while ((rm = rowRe.exec(clean)) !== null) {
    const cells = [];
    const cellRe = /<(?:td|th|Cell|ss:Cell)\b[^>]*>([\s\S]*?)<\/(?:td|th|Cell|ss:Cell)>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) cells.push(decodeEnt(cm[1]));
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (cells.some(Boolean)) rows.push(cells.join('\t'));
  }
  return rows.join('\n');
}

async function excelText(file) {
  const ext = path.extname(file).toLowerCase();
  const buf = fs.readFileSync(file);
  const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B;
  if (ext === '.xls' && !isZip) {
    const head = decodeTextBuffer(buf.slice(0, 4096));
    if (/<(?:html|table|tr|td|!doctype|Workbook|ss:Workbook|Worksheet)\b/i.test(head)) {
      return { text: parseHtmlOrXmlTableText(decodeTextBuffer(buf)) };
    }
    throw new Error('暂不支持旧版二进制 .xls 格式，请用 Excel/WPS 另存为 .xlsx');
  }
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf);
  } catch {
    const PizZip = require('pizzip');
    const zip = new PizZip(buf);
    for (const n of Object.keys(zip.files)) {
      if (/^xl\/(drawings|media)\//.test(n)) { zip.remove(n); continue; }
      if (n === '[Content_Types].xml') zip.file(n, zip.file(n).asText().replace(/<Override\b[^>]*PartName="\/xl\/drawings\/[^"]*"[^>]*\/>/g, ''));
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(n)) zip.file(n, zip.file(n).asText().replace(/<(drawing|legacyDrawing|legacyDrawingHF|picture)\b[^>]*\/>/g, ''));
      if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(n)) zip.file(n, zip.file(n).asText().replace(/<Relationship\b[^>]*Type="[^"]*\/(drawing|vmlDrawing|image)"[^>]*\/>/g, ''));
    }
    await wb.xlsx.load(zip.generate({ type: 'nodebuffer' }));
  }
  const sheetBlocks = [];
  wb.eachSheet(ws => {
    const lines = [`【工作表：${ws.name}】`];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const maxC = Math.max(row.cellCount || 0, ws.columnCount || 0);
      if (!maxC) continue;
      const cells = [];
      for (let c = 1; c <= maxC; c++) {
        cells.push(unwrapExcelVal(row.getCell(c).value).replace(/[\r\n]+/g, ' ').trim());
      }
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) lines.push(cells.join('\t'));
    }
    if (lines.length > 1) sheetBlocks.push(lines.join('\n'));
  });
  return { text: sheetBlocks.join('\n') };
}

async function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  let r;
  if (ext === '.pdf') r = await pdfText(file);
  else if (ext === '.docx' || ext === '.docm') r = await docxText(file);
  else if (ext === '.doc' || ext === '.wps') r = await docText(file);
  else if (ext === '.xlsx' || ext === '.xls') r = await excelText(file);
  else if (ext === '.txt' || ext === '.md') r = { text: decodeTextBuffer(fs.readFileSync(file)) };
  else throw new Error('暂不支持的文件类型：' + ext + '（支持 PDF / Word / Excel / TXT）');
  const text = (r.text || '').replace(/\r/g, '').replace(/　/g, ' ');
  const warn = [];
  const meaningful = text.replace(/\s/g, '').length;
  const needsOcr = ext === '.pdf' && (Boolean(r.needsOcr) || meaningful < 50 * Math.max(1, r.pages || 1) * 0.2);
  if (needsOcr) {
    warn.push('这个PDF几乎读不出文字，可能是扫描件。请向代理要Word/可复制版，或先用WPS/Adobe做OCR后再放进来。');
  }
  return { file, name: path.basename(file), text, warn, pageTexts: r.pageTexts || null, needsOcr };
}

function parseMoneyStr(numStr, unitStr, scaleWan) {
  const n = parseFloat(String(numStr || '').replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  let val = n;
  const u = unitStr || '';
  if (u.startsWith('亿')) val = n * 1e8;
  else if (u.startsWith('万') || (!u && scaleWan)) val = n * 1e4;
  return String(Math.round(val * 100) / 100);
}

function extractSubItems(rawText) {
  const lines = String(rawText || '').split('\n');
  let header = null;
  const candidates = [];
  const SKIP_ROW = /^(?:合计|小计|总计|总价|投标总价|投标总报价|投标报价|小写|大写|备注|说明|注[:：]|工程名称|标段|编制日期)/;
  const SKIP_LINE = /投标(?:总价|总报价|报价)\s*[（(]?\s*(?:小写|大写)|最高(?:投标)?限价|招标控制价/;
  const MONETARY = /^[¥￥]?\s*(-?\d[\d,]*(?:\.\d+)?)\s*(亿元|万元|万|元)?$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^【工作表：/.test(line)) { header = null; continue; }
    const cols = line.split('\t').map(c => c.trim());
    if (cols.length >= 2) {
      const hasNameHdr = cols.some(c => /名称|项目|分部|单位工程|费用/.test(c));
      const amtIdx = cols.findIndex(c => /金额|合价|报价|总价/.test(c) && !/单价|综合单价|序|编号|费率|税率|比例/.test(c));
      if (hasNameHdr && amtIdx >= 0) {
        const idxCol = cols.findIndex(c => /^序号?$|^编号$/.test(c));
        const nameCol = cols.findIndex((c, i) => i !== idxCol && i !== amtIdx && /名称|项目|内容|分部|单位工程|费用/.test(c));
        header = { idxCol, nameCol: nameCol >= 0 ? nameCol : (idxCol === 0 ? 1 : 0), amtCol: amtIdx, isWan: /万元/.test(cols[amtIdx]) };
        continue;
      }
      if (SKIP_LINE.test(line)) continue;
      if (header) {
        const idxVal = header.idxCol >= 0 ? (cols[header.idxCol] || '') : '';
        const nameVal = cols[header.nameCol] || cols.find((c, i) => i !== header.amtCol && c && !/^\d+$/.test(c)) || '';
        const amtRaw = cols[header.amtCol] || '';
        if (!nameVal || cols.some((c, i) => i !== header.amtCol && SKIP_ROW.test(c))) continue;
        const mm = amtRaw.match(MONETARY);
        if (mm) {
          const amt = parseMoneyStr(mm[1], mm[2], header.isWan);
          if (amt !== null) candidates.push({ idx: idxVal, name: nameVal, amount: amt });
        }
        continue;
      }
      // 无显式表头时的 tab 行：前有名称/序号、最后一列为金额（排除单行键值如「工程名称\tXX工程」「投标总价\t1000」）
      const first = cols[0];
      if (!SKIP_ROW.test(first) && !/^(?:工程名称|标段|编制|项目编号|招标人|投标总价|投标报价|总报价)/.test(first)) {
        const last = cols[cols.length - 1];
        const mm = last.match(MONETARY);
        const nameCol = cols.slice(0, -1).find(c => c && !/^\d+(?:\.\d+)?$/.test(c));
        if (mm && nameCol && !SKIP_ROW.test(nameCol)) {
          const amt = parseMoneyStr(mm[1], mm[2], false);
          if (amt !== null) candidates.push({ idx: /^\d+(?:\.\d+)*\.?$/.test(first) ? first.replace(/\.$/, '') : '', name: nameCol, amount: amt });
        }
      }
    }
  }
  const hasTop = candidates.some(c => /^\d+$/.test(c.idx));
  const filtered = hasTop ? candidates.filter(c => !/^\d+\.\d+/.test(c.idx)) : candidates;
  return filtered.map(({ name, amount }) => ({ name, amount }));
}

// 报价文件（计价软件导出的投标总价/清单计价表/Excel汇总表）读取
function readBidPrice(text) {
  const raw = typeof text === 'string' ? text : (text && typeof text.text === 'string' ? text.text : '');
  const t = raw.replace(/[ \t]+/g, ' ');
  const out = {};
  const m = t.match(/投标(?:总价|总报价|报价)\s*(?:[（(]\s*(?:小写|万元|万|元)\s*[)）])*\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)\s*(亿元|万元|万|元)?/)
    || t.match(/投标(?:总价|总报价)\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)\s*(亿元|万元|万|元)?/);
  if (m) {
    const labelWan = /投标(?:总价|总报价|报价)\s*[（(][^）)]*万元/.test(m[0]);
    out.投标报价 = parseMoneyStr(m[1], m[2], labelWan) || m[1].replace(/,/g, '');
  }
  const up = t.match(/投标(?:总价|总报价|报价)\s*[（(]?\s*大写\s*[)）]?\s*[:：]?\s*([零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分整正]{2,45})/)
    || t.match(/(?:金额)?大写\s*[:：]?\s*([零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿元圆角分整正]{2,45})/);
  if (up) out.大写 = up[1];
  const g = t.match(/工程名称\s*[:：]?\s*([^\n]+?)(?=\s+标段|\s*$|\n)/m);
  if (g) out.工程名称 = g[1].trim();
  const b = t.match(/标段(?:名称)?\s*[:：]?\s*([^\n]+?)(?=\s+第\s*\d+\s*页|\s*$|\n)/m);
  if (b) out.标段 = b[1].trim();
  const d = t.match(/编制(?:时间|日期)\s*[:：]?\s*(20\d{2}[-年./]\d{1,2}[-月./]\d{1,2})/);
  if (d) out.编制日期 = d[1];
  const items = extractSubItems(raw);
  if (items.length) {
    out.items = items;
    out.itemsText = items.map(x => x.amount).join('\n');
  } else {
    out.items = [];
    out.itemsText = '';
  }
  out.isPriceFile = !!out.投标报价 && (/清单计价表|投标总价|单位工程|费用汇总|报价汇总|工程量清单|投标报价/.test(t) || items.length > 0);
  return out;
}

module.exports = { extractText, readBidPrice, pdfText, decodeTextBuffer };
