// 合规与暗标防废标检查（v1.8.0）：OOXML全文本扫描（含页眉/页脚/脚注/批注）、关键词留痕排查、暗标脱敏清洗、跨文档一致性校验
const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');
const { rmbUpper } = require('./fill');
const { upperToNum } = require('./pricecheck');
const { detectOld } = require('./reuse');

const OOXML_TEXT_PART_RE = /^word\/(document\d*|header\d*|footer\d*|footnotes|endnotes|comments\d*)\.xml$/i;

function xmlUnesc(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlPlainText(xml) {
  return xmlUnesc(
    String(xml || '')
      .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/g, '')
      .replace(/<w:binData\b[\s\S]*?<\/w:binData>/g, '')
      .replace(/<w:br\b[^>]*\/>|<w:cr(?:\s[^>]*)?\/>|<\/w:p>|<\/w:tr>/g, '\n')
      .replace(/<w:tab(?:\s[^>]*)?\/>|<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 提取 docx 全部 OOXML 文本部件（document, header*, footer*, footnotes, endnotes, comments）
 * @param {string|Buffer} filePath
 * @returns {{ text: string, parts: Record<string, string> }}
 */
function scanDocxFullText(filePath) {
  const buf = Buffer.isBuffer(filePath) ? filePath : fs.readFileSync(filePath);
  const zip = new PizZip(buf);
  const partOrder = name => {
    if (/^word\/document\d*\.xml$/i.test(name)) return '0_' + name;
    if (/^word\/header\d*\.xml$/i.test(name)) return '1_' + name;
    if (/^word\/footer\d*\.xml$/i.test(name)) return '2_' + name;
    if (/^word\/footnotes\.xml$/i.test(name)) return '3_' + name;
    if (/^word\/endnotes\.xml$/i.test(name)) return '4_' + name;
    return '5_' + name;
  };
  const names = Object.keys(zip.files)
    .filter(n => !zip.files[n].dir && OOXML_TEXT_PART_RE.test(n))
    .sort((a, b) => partOrder(a).localeCompare(partOrder(b), 'en', { numeric: true }));
  const parts = {};
  const chunks = [];
  for (const n of names) {
    const t = extractXmlPlainText(zip.file(n).asText());
    parts[n] = t;
    if (t) chunks.push(t);
  }
  return { text: chunks.join('\n'), parts };
}

function readTextSmart(filePath) {
  const buf = fs.readFileSync(filePath);
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8.replace(/^\ufeff/, '');
  try {
    return new TextDecoder('gbk').decode(buf).replace(/^\ufeff/, '');
  } catch {
    return utf8.replace(/^\ufeff/, '');
  }
}

function isDocxFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.docx' || ext === '.docm') return true;
  try {
    const fd = fs.openSync(filePath, 'r');
    const b = Buffer.alloc(4);
    fs.readSync(fd, b, 0, 4, 0);
    fs.closeSync(fd);
    return b[0] === 0x50 && b[1] === 0x4b && ext !== '.xlsx';
  } catch {
    return false;
  }
}

function makeSnippet(text, idx, len) {
  const start = Math.max(0, idx - 20);
  const end = Math.min(text.length, idx + len + 20);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return prefix + text.slice(start, end).replace(/[\r\n\t]+/g, ' ') + suffix;
}

/**
 * 扫描多个 .docx/.txt 文件中的禁用/残留关键词
 * @param {string[]} filePaths
 * @param {string[]} keywords
 * @returns {Array<{ file: string, hits: Array<{ part: string, keyword: string, snippet: string }> }>}
 */
function scanFilesForKeywords(filePaths, keywords) {
  const kws = [...new Set((keywords || []).map(k => String(k || '').trim()).filter(Boolean))];
  if (!kws.length) return [];
  const results = [];
  for (const filePath of filePaths || []) {
    if (!filePath || !fs.existsSync(filePath)) continue;
    let st;
    try { st = fs.statSync(filePath); } catch { continue; }
    if (!st.isFile()) continue;

    let partMap = {};
    try {
      if (isDocxFile(filePath)) {
        partMap = scanDocxFullText(filePath).parts;
      } else {
        partMap = { text: readTextSmart(filePath) };
      }
    } catch {
      continue;
    }

    const hits = [];
    for (const [part, rawText] of Object.entries(partMap)) {
      if (!rawText) continue;
      const lowerText = rawText.toLowerCase();
      for (const kw of kws) {
        const hasAscii = /[A-Za-z]/.test(kw);
        const hay = hasAscii ? lowerText : rawText;
        const needle = hasAscii ? kw.toLowerCase() : kw;
        let idx = 0;
        let guard = 0;
        while ((idx = hay.indexOf(needle, idx)) >= 0 && guard < 20) {
          guard++;
          hits.push({
            part,
            keyword: kw,
            snippet: makeSnippet(rawText, idx, kw.length),
          });
          idx += needle.length;
        }
      }
    }
    if (hits.length) results.push({ file: filePath, hits });
  }
  return results;
}

function clearMetadataTags(xml, partName, tags, removedMeta, removeTags = []) {
  let out = xml;
  for (const tag of tags) {
    const escTag = tag.replace(/:/g, '\\:');
    const re = new RegExp(`(<${escTag}(?:\\s[^>]*)?>)([\\s\\S]*?)(<\\/${escTag}>)`, 'g');
    out = out.replace(re, (all, open, val, close) => {
      const cleanVal = xmlUnesc(val).trim();
      if (cleanVal) removedMeta.push({ part: partName, field: tag, value: cleanVal });
      return `${open}${close}`;
    });
  }
  for (const tag of removeTags) {
    const escTag = tag.replace(/:/g, '\\:');
    const re = new RegExp(`<${escTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escTag}>|<${escTag}(?:\\s[^>]*)?\\/>`, 'g');
    out = out.replace(re, (all, val) => {
      const cleanVal = xmlUnesc(val || '').trim();
      if (cleanVal) removedMeta.push({ part: partName, field: tag, value: cleanVal });
      return '';
    });
  }
  return out;
}

/**
 * 暗标文档脱敏清洗：清除 core.xml/app.xml 元数据，可选移除批注与页眉页脚文本，原地写入前自动备份
 */
function cleanDarkBidDocx(srcPath, destPath, opts = {}) {
  const { stripHeaders = true, stripComments = true, keywords = [] } = opts;
  if (!srcPath || !fs.existsSync(srcPath)) throw new Error('找不到源文件：' + srcPath);
  if (!destPath) throw new Error('缺少目标文件路径 destPath');

  const resolvedSrc = path.resolve(srcPath);
  const resolvedDest = path.resolve(destPath);
  let backupPath = null;
  if (resolvedSrc === resolvedDest) {
    const bdir = path.join(path.dirname(resolvedDest), '_更新前备份');
    fs.mkdirSync(bdir, { recursive: true });
    const ext = path.extname(resolvedDest);
    const base = path.basename(resolvedDest, ext);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let candidate = path.join(bdir, `${base}-${stamp}${ext}`);
    let k = 2;
    while (fs.existsSync(candidate)) candidate = path.join(bdir, `${base}-${stamp}(${k++})${ext}`);
    fs.copyFileSync(resolvedSrc, candidate);
    backupPath = candidate;
  }

  const zip = new PizZip(fs.readFileSync(resolvedSrc));
  const removedMeta = [];
  const strippedParts = [];

  // 1) docProps/core.xml
  if (zip.file('docProps/core.xml')) {
    const before = zip.file('docProps/core.xml').asText();
    const after = clearMetadataTags(
      before,
      'docProps/core.xml',
      ['dc:creator', 'cp:lastModifiedBy', 'dc:title', 'dc:subject', 'dc:description', 'cp:keywords', 'cp:category', 'cp:contentStatus', 'cp:revision'],
      removedMeta,
      ['dcterms:created', 'dcterms:modified']
    );
    if (after !== before) {
      zip.file('docProps/core.xml', after);
      strippedParts.push('docProps/core.xml');
    }
  }

  // 2) docProps/app.xml
  if (zip.file('docProps/app.xml')) {
    const before = zip.file('docProps/app.xml').asText();
    const after = clearMetadataTags(
      before,
      'docProps/app.xml',
      ['Company', 'Manager', 'Template', 'HyperlinkBase', 'Application', 'AppVersion'],
      removedMeta
    );
    if (after !== before) {
      zip.file('docProps/app.xml', after);
      strippedParts.push('docProps/app.xml');
    }
  }

  // 3) docProps/custom.xml
  if (zip.file('docProps/custom.xml')) {
    const before = zip.file('docProps/custom.xml').asText();
    if (/<property\b/i.test(before)) {
      const after = before.replace(/<Properties\b[^>]*>[\s\S]*<\/Properties>/, m => {
        const open = m.match(/<Properties\b[^>]*>/)[0];
        return `${open}</Properties>`;
      });
      removedMeta.push({ part: 'docProps/custom.xml', field: 'customProperties', value: '(cleared)' });
      zip.file('docProps/custom.xml', after);
      strippedParts.push('docProps/custom.xml');
    }
  }

  // 4) stripComments
  if (stripComments) {
    const commentParts = Object.keys(zip.files).filter(n => !zip.files[n].dir && /^word\/comments.*\.xml$/i.test(n));
    for (const cp of commentParts) {
      zip.remove(cp);
      strippedParts.push(cp);
    }
    const commentRels = Object.keys(zip.files).filter(n => !zip.files[n].dir && /^word\/_rels\/comments.*\.rels$/i.test(n));
    for (const cr of commentRels) zip.remove(cr);

    for (const n of Object.keys(zip.files)) {
      if (zip.files[n].dir) continue;
      if (/^word\/(document\d*|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(n)) {
        const before = zip.file(n).asText();
        const after = before
          .replace(/<w:commentRangeStart\b[^>]*\/>/g, '')
          .replace(/<w:commentRangeStart\b[^>]*>[\s\S]*?<\/w:commentRangeStart>/g, '')
          .replace(/<w:commentRangeEnd\b[^>]*\/>/g, '')
          .replace(/<w:commentRangeEnd\b[^>]*>[\s\S]*?<\/w:commentRangeEnd>/g, '')
          .replace(/<w:r\b[^>]*>(?:\s*<w:rPr>[\s\S]*?<\/w:rPr>)?\s*<w:commentReference\b[^>]*\/>\s*<\/w:r>/g, '')
          .replace(/<w:commentReference\b[^>]*\/>/g, '');
        if (after !== before) zip.file(n, after);
      } else if (/^word\/_rels\/.*\.rels$/i.test(n)) {
        const before = zip.file(n).asText();
        const after = before.replace(/<Relationship\b[^>]*Type="[^"]*comments[^"]*"[^>]*\/?>/gi, '');
        if (after !== before) zip.file(n, after);
      }
    }
    if (zip.file('[Content_Types].xml')) {
      const before = zip.file('[Content_Types].xml').asText();
      const after = before.replace(/<Override\b[^>]*PartName="\/word\/comments[^"]*"[^>]*\/?>/gi, '');
      if (after !== before) zip.file('[Content_Types].xml', after);
    }
  }

  // 5) stripHeaders (headers & footers)
  if (stripHeaders) {
    const hfParts = Object.keys(zip.files)
      .filter(n => !zip.files[n].dir && /^word\/(header|footer)\d*\.xml$/i.test(n))
      .sort();
    for (const part of hfParts) {
      const before = zip.file(part).asText();
      const plain = extractXmlPlainText(before);
      const hasMedia = /<w:drawing|<w:pict|<v:shape|<w:t\b/i.test(before);
      if (plain || hasMedia) {
        const after = before
          .replace(/(<w:hdr\b[^>]*>)[\s\S]*(<\/w:hdr>)/, '$1<w:p/>$2')
          .replace(/(<w:ftr\b[^>]*>)[\s\S]*(<\/w:ftr>)/, '$1<w:p/>$2');
        if (after !== before) {
          zip.file(part, after);
          strippedParts.push(part);
        }
      }
    }
  }

  fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
  fs.writeFileSync(resolvedDest, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));

  const scan = scanFilesForKeywords([resolvedDest], keywords);
  const remainingHits = scan.length ? scan[0].hits : [];

  return {
    destPath: resolvedDest,
    removedMeta,
    strippedParts,
    remainingHits,
    ...(backupPath ? { backupPath } : {}),
  };
}

// ---- 跨文档一致性检查 ----
const NORM_STR = s => String(s || '')
  .replace(/[\s　]/g, '')
  .replace(/[（]/g, '(')
  .replace(/[）]/g, ')')
  .replace(/[：]/g, ':');

function fieldVal(f) {
  if (!f) return '';
  if (typeof f === 'string') return f.trim();
  return String(f.value || f.iso || '').trim();
}

function parsePriceNumber(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).replace(/[,，\s¥￥]/g, '');
  const m = s.match(/(\d+(?:\.\d+)?)(万元|万|元)?/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2] && m[2].startsWith('万') ? Math.round(n * 1e6) / 100 : Math.round(n * 100) / 100;
}

function parseDurationDays(raw) {
  const s = String(raw || '').replace(/[\s,，]/g, '');
  const m = s.match(/(\d+)[（(]?(?:个)?(?:日历天|天|日)/) || (/^\d+$/.test(s) ? [0, s] : null);
  return m ? parseInt(m[1], 10) : null;
}

function extractDocKeyFields(text) {
  const res = { 项目名称: [], 项目编号: [], 投标报价: [], 投标报价大写: [], 工期: [], 项目经理: [] };
  const addUniq = (k, v) => {
    const val = String(v || '').trim();
    if (val && !res[k].some(x => NORM_STR(x) === NORM_STR(val))) res[k].push(val);
  };
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    let m;
    // 项目名称
    if ((m = line.match(/(?:招标项目名称|采购项目名称|工程项目名称|项目名称|工程名称)\s*[:：\t]\s*([^\n\t]{3,80})/))) {
      const v = m[1].replace(/\s*(?:项目编号|招标编号|标段|投标人|招标人).*$/, '').replace(/[；;。，,\s]+$/, '').trim();
      if (v && !/^[_\sXx×]+$|^[\(（]?(?:项目|工程)?名称[\)）]?$/.test(v)) addUniq('项目名称', v);
    }
    const letMatch = line.match(/(?:参加了?|参与了?)\s*(?:贵单位|贵方|你单位|你方)?(?:建设)?的?\s*([^\s_，,。；;：:]{4,60}?(?:项目|工程|改造|建设|采购|服务))(?=\s*(?:工程)?(?:施工)?(?:的)?(?:招\s*)?投\s*标)/);
    if (letMatch && !/本项目|本工程|该项目|该工程/.test(letMatch[1])) addUniq('项目名称', letMatch[1]);

    // 项目编号
    const reNo = /(?:招标项目编号|采购项目编号|项目编号|招标编号|采购编号)\s*[:：\t]\s*([A-Za-z0-9\-_/.]{3,50})/g;
    while ((m = reNo.exec(line))) {
      if (!/^[Xx]+$/.test(m[1])) addUniq('项目编号', m[1]);
    }

    // 投标报价（小写）
    const rePrice = /(?:投标总?报价|投标总价|报价金额|(?:人民币)?[（(]\s*小\s*写\s*[)）])\s*(?:[（(]?[小大]?写[)）]?|[（(]?元[)）]?)?\s*[:：\t]?\s*[¥￥]?\s*(\d[\d,]*(?:\.\d+)?)\s*(万元|元)?/g;
    while ((m = rePrice.exec(line))) {
      if (m[0].includes('大写')) continue;
      addUniq('投标报价', m[1].replace(/,/g, '') + (m[2] || ''));
    }

    // 投标报价大写
    const reUp = /(?:投标报价大写|投标总价大写|大写金额|[（(]\s*大\s*写\s*[)）])\s*[:：\t]?\s*(?:人民币)?\s*([零壹贰叁肆伍陆柒捌玖拾佰仟万亿元角分整圆]{3,})/g;
    while ((m = reUp.exec(line))) {
      addUniq('投标报价大写', m[1]);
    }

    // 工期
    const reDur = /(?:计划工期|工期要求|工期|服务期|交货期)\s*[:：\t]\s*(\d{1,5}\s*(?:[（(]?(?:个)?(?:日历天|天|日)[)）]?|个月|年))/g;
    while ((m = reDur.exec(line))) addUniq('工期', m[1].replace(/\s+/g, ''));

    // 项目经理
    const rePm = /(?:项目经理|项目负责人|拟派项目经理)\s*(?:[（(][^（）()\n]{1,12}[)）])?\s*[:：\t]\s*(?:姓名\s*[:：]\s*)?([\u4e00-\u9fa5]{2,4})(?=$|[\s，,。；;（(])/;
    if ((m = line.match(rePm))) {
      if (!/^(?:姓名|本人|必须|应当|不得|简历|证书|资质|注册|满足|响应|规定|要求)$/.test(m[1])) {
        addUniq('项目经理', m[1]);
      }
    }
  }
  return res;
}

function collectDefaultProjectFiles(project) {
  const dir = project && (project.folder || project.dir);
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  const skipTop = new Set(['01 招标文件', '02 澄清答疑', '_更新前备份']);
  const walk = (cur, isTop) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || ent.name.startsWith('~$')) continue;
      if (ent.isDirectory()) {
        if (ent.name === '_更新前备份' || (isTop && skipTop.has(ent.name))) continue;
        walk(path.join(cur, ent.name), false);
      } else if (/\.(docx|txt)$/i.test(ent.name)) {
        out.push(path.join(cur, ent.name));
      }
    }
  };
  walk(dir, true);
  return out;
}

/**
 * 跨文档关键字段一致性与旧项目残留校验
 * 校验项目名称、项目编号、投标报价/大写、工期、项目经理
 */
function checkCrossDocConsistency(project = {}, projectFiles) {
  const files = (Array.isArray(projectFiles) && projectFiles.length ? projectFiles : collectDefaultProjectFiles(project))
    .filter(f => f && fs.existsSync(f) && /\.(docx|txt)$/i.test(f));

  const fields = project.fields || {};
  const bid = project.bid || {};
  const expected = {
    项目名称: fieldVal(fields['项目名称']) || String(project.name || '').trim(),
    项目编号: fieldVal(fields['项目编号']),
    投标报价: fieldVal(bid['投标报价']) || fieldVal(fields['投标报价']),
    投标报价大写: fieldVal(bid['投标报价大写']) || fieldVal(fields['投标报价大写']),
    工期: fieldVal(fields['工期']),
    项目经理: fieldVal(fields['项目经理']) || fieldVal(fields['负责人']) || fieldVal(fields['项目负责人']),
  };
  const expNum = parsePriceNumber(expected.投标报价);
  if (!expected.投标报价大写 && expNum !== null) {
    expected.投标报价大写 = rmbUpper(expNum);
  }
  const expDays = parseDurationDays(expected.工期);

  const extractedByFile = {};
  const mismatches = [];
  const residue = [];
  const seenValuesByField = { 项目名称: [], 项目编号: [], 投标报价: [], 投标报价大写: [], 工期: [], 项目经理: [] };

  const residueKws = [...new Set([].concat(project.oldKeywords || [], project.residueKeywords || []).map(s => String(s || '').trim()).filter(Boolean))];
  if (residueKws.length) {
    for (const hitFile of scanFilesForKeywords(files, residueKws)) {
      for (const h of hitFile.hits) {
        residue.push({ ...h, file: hitFile.file, reason: '命中疑似旧项目/禁用关键词' });
      }
    }
  }

  for (const file of files) {
    let text = '';
    try {
      text = isDocxFile(file) ? scanDocxFullText(file).text : readTextSmart(file);
    } catch {
      continue;
    }
    const ex = extractDocKeyFields(text);
    extractedByFile[file] = ex;

    for (const k of Object.keys(seenValuesByField)) {
      for (const v of ex[k]) seenValuesByField[k].push({ file, value: v });
    }

    // 1) 项目名称比对
    if (expected.项目名称) {
      const expN = NORM_STR(expected.项目名称);
      for (const found of ex.项目名称) {
        const fN = NORM_STR(found);
        if (fN !== expN && !fN.includes(expN) && !expN.includes(fN)) {
          mismatches.push({
            field: '项目名称',
            expected: expected.项目名称,
            found,
            file,
            severity: 'red',
            detail: `文档中的项目名称「${found}」与当前项目「${expected.项目名称}」不一致`,
          });
        }
      }
    }

    // 2) 项目编号比对
    if (expected.项目编号) {
      const expC = expected.项目编号.replace(/\s+/g, '').toUpperCase();
      for (const found of ex.项目编号) {
        if (found.replace(/\s+/g, '').toUpperCase() !== expC) {
          mismatches.push({
            field: '项目编号',
            expected: expected.项目编号,
            found,
            file,
            severity: 'red',
            detail: `文档中的项目编号「${found}」与当前项目「${expected.项目编号}」不一致`,
          });
        }
      }
    }

    // 3) 投标报价（小写）比对
    for (const found of ex.投标报价) {
      const fn = parsePriceNumber(found);
      if (expNum !== null && fn !== null && Math.abs(fn - expNum) >= 0.01) {
        mismatches.push({
          field: '投标报价',
          expected: expected.投标报价,
          found,
          file,
          severity: 'red',
          detail: `文档中的投标报价「${found}」与项目报价「${expected.投标报价}」不一致`,
        });
      }
    }

    // 4) 投标报价大写比对 + 同文件大小写一致性
    for (const found of ex.投标报价大写) {
      const fu = upperToNum(found);
      if (expNum !== null && fu !== null && Math.abs(fu - expNum) >= 0.01) {
        mismatches.push({
          field: '投标报价大写',
          expected: expected.投标报价大写,
          found,
          file,
          severity: 'red',
          detail: `文档中的大写报价「${found}」与小写报价金额不一致`,
        });
      } else if (expected.投标报价大写 && NORM_STR(found) !== NORM_STR(expected.投标报价大写) && fu === null) {
        mismatches.push({
          field: '投标报价大写',
          expected: expected.投标报价大写,
          found,
          file,
          severity: 'orange',
          detail: `文档中的大写报价「${found}」与预期「${expected.投标报价大写}」不一致`,
        });
      }
      if (ex.投标报价.length && fu !== null) {
        const localNum = parsePriceNumber(ex.投标报价[0]);
        if (localNum !== null && Math.abs(localNum - fu) >= 0.01) {
          mismatches.push({
            field: '投标报价大写',
            expected: ex.投标报价[0],
            found,
            file,
            severity: 'red',
            detail: `同一文件内小写报价「${ex.投标报价[0]}」与大写「${found}」不一致`,
          });
        }
      }
    }

    // 5) 工期比对
    if (expected.工期) {
      for (const found of ex.工期) {
        const fd = parseDurationDays(found);
        if (expDays !== null && fd !== null) {
          if (fd !== expDays) {
            mismatches.push({
              field: '工期',
              expected: expected.工期,
              found,
              file,
              severity: 'red',
              detail: `文档中的工期「${found}」与项目工期「${expected.工期}」不一致`,
            });
          }
        } else if (NORM_STR(found) !== NORM_STR(expected.工期)) {
          mismatches.push({
            field: '工期',
            expected: expected.工期,
            found,
            file,
            severity: 'red',
            detail: `文档中的工期「${found}」与项目工期「${expected.工期}」不一致`,
          });
        }
      }
    }

    // 6) 项目经理比对
    if (expected.项目经理) {
      for (const found of ex.项目经理) {
        if (found !== expected.项目经理.trim()) {
          mismatches.push({
            field: '项目经理',
            expected: expected.项目经理,
            found,
            file,
            severity: 'red',
            detail: `文档中的项目经理「${found}」与当前项目「${expected.项目经理}」不一致`,
          });
        }
      }
    }

    // 7) 借助 detectOld 检测疑似旧项目名称残留
    if (expected.项目名称) {
      const oldFound = detectOld(text);
      const expN = NORM_STR(expected.项目名称);
      for (const pName of oldFound.项目名称 || []) {
        const pN = NORM_STR(pName);
        if (pN && pN !== expN && !pN.includes(expN) && !expN.includes(pN)) {
          residue.push({
            file,
            part: 'document',
            keyword: pName,
            snippet: pName,
            reason: `疑似残留其他项目名称「${pName}」`,
          });
        }
      }
    }
  }

  // 8) 当项目未预设某些字段时，仍核查多文件之间是否互相矛盾
  for (const field of ['项目名称', '项目编号', '投标报价', '工期', '项目经理']) {
    if (expected[field]) continue;
    const entries = seenValuesByField[field];
    if (entries.length < 2) continue;
    const base = entries[0];
    for (let i = 1; i < entries.length; i++) {
      const cur = entries[i];
      let diff = false;
      if (field === '投标报价') {
        const a = parsePriceNumber(base.value), b = parsePriceNumber(cur.value);
        diff = a !== null && b !== null ? Math.abs(a - b) >= 0.01 : NORM_STR(base.value) !== NORM_STR(cur.value);
      } else if (field === '工期') {
        const a = parseDurationDays(base.value), b = parseDurationDays(cur.value);
        diff = a !== null && b !== null ? a !== b : NORM_STR(base.value) !== NORM_STR(cur.value);
      } else {
        diff = NORM_STR(base.value) !== NORM_STR(cur.value);
      }
      if (diff) {
        mismatches.push({
          field,
          expected: base.value,
          found: cur.value,
          file: cur.file,
          severity: 'red',
          detail: `${path.basename(base.file)} 中的${field}「${base.value}」与 ${path.basename(cur.file)} 中的「${cur.value}」不一致`,
        });
      }
    }
  }

  const ok = mismatches.length === 0 && residue.length === 0;
  const summary = ok
    ? `已核查 ${files.length} 份文件，关键字段（项目名称/编号/报价/工期/项目经理）均一致`
    : `发现 ${mismatches.length} 处字段不一致、${residue.length} 处疑似旧项目残留`;

  return {
    ok,
    checkedFiles: files,
    expected,
    extractedByFile,
    mismatches,
    residue,
    summary,
  };
}

module.exports = {
  scanDocxFullText,
  scanFilesForKeywords,
  cleanDarkBidDocx,
  checkCrossDocConsistency,
  extractXmlPlainText,
  extractDocKeyFields,
};
