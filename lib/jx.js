// 江西电子招标文件（新点）.JXZF 招标文件 / .JXCF 答疑澄清文件 解包与结构化读取
// 外层：XML（<ZBFile>/<DYFile>），正文在 *FileContent 节点里，是 Base64 编码的 ZIP；
// ZIP 内：招标文件正文.pdf / 答疑文件正文.pdf / 工程量清单.pdf / 各附件 / PBZB.xml（结构化：项目信息、投标文件目录与模板、评审标准）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PizZip = require('pizzip');

const JX_EXT = ['.jxzf', '.jxcf'];
const isJx = f => JX_EXT.includes(path.extname(f).toLowerCase());

const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#xD;|&#13;/g, '').replace(/&#xA;|&#10;/g, '\n').replace(/&amp;/g, '&');
function attrs(tagText) {
  const o = {}; const re = /([\w:]+)="([^"]*)"/g; let m;
  while ((m = re.exec(tagText))) o[m[1]] = unesc(m[2]);
  return o;
}
function tagValue(xml, tag) {
  const m = xml.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>'));
  return m ? unesc(m[1].trim()) : '';
}
function allTags(xml, tag) {
  const out = []; const re = new RegExp('<' + tag + '\\s([^>]*?)/?>', 'g'); let m;
  while ((m = re.exec(xml))) out.push(attrs(m[1]));
  return out;
}
const safe = s => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function decodeName(bytes) {
  // 新点打包的文件名是 GBK
  try { return new TextDecoder('gbk').decode(bytes); } catch { return Buffer.from(bytes).toString('latin1'); }
}

function sniffExt(buf) {
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return '.doc';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return '.docx';
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return '.pdf';
  const head = buf.slice(0, 400).toString('utf8');
  if (/<html|<!DOCTYPE|<body|<table|<p[\s>]/i.test(head)) return '.html';
  return '.bin';
}

// DisplayType：-1 分组；22 工具内表单/封面；23 扫描件分组；24 扫描件上传节点；25 Word模板；3 已标价清单
function nodeKind(disp, hasTpl) {
  if (disp === '-1' || disp === '23') return 'group';
  if (disp === '24') return 'scan';
  if (hasTpl) return 'template';
  return 'tool';
}

function parsePBZB(xml) {
  const proj = attrs((xml.match(/<XiangMuInfo\s([^>]*)>/) || ['', ''])[1]);
  const zbinfo = {};
  for (const a of allTags(xml, 'ZBInfoMx')) if (a.BookMarkName) zbinfo[a.BookMarkName] = a.MarkValue || '';
  const pbbf = allTags(xml, 'PBBFSet')[0] || {};
  // 评审标准：按 CBPS 分组
  const reviews = [];
  const cbpsRe = /<CBPS\s([^>]*)>([\s\S]*?)<\/CBPS>/g; let m;
  while ((m = cbpsRe.exec(xml))) {
    const t = attrs(m[1]).PSType;
    for (const it of allTags(m[2], 'CBPSMX')) if (it.PSYS) reviews.push({ type: t, name: it.PSYS.trim(), std: (it.PSBZ || '').trim(), mustPass: it.IsMustPass === '1' });
  }
  const fbtk = allTags(xml, 'FBTKMX').map(a => (a.FBNR || '').trim()).filter(x => x && x !== '其他');
  const catalog = allTags(xml, 'TBFileMx').map(a => ({
    no: a.FileCatalog, name: (a.FileName || '').trim(), disp: a.DisplayType, needSign: a.IsNeedQianZhang === '1',
    b64: (a.FileBase64 || '').trim(),
  }));
  const zbFiles = allTags(xml, 'ZBFile').map(a => ({ name: a.FileName, file: a.TenderName, lx: a.FileLx }));
  return { proj, zbinfo, pbbf, reviews, fbtk, catalog, zbFiles };
}

/**
 * 解包到 cacheRoot/<hash>/，返回结构化信息。重复调用同一文件直接复用。
 */
function unpackJx(file, cacheRoot) {
  const raw = fs.readFileSync(file);
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  const ext = path.extname(file).toLowerCase();
  const kind = ext === '.jxcf' ? '答疑' : '招标';
  const dir = path.join(cacheRoot, hash);
  const infoFile = path.join(dir, '_info.json');
  if (fs.existsSync(infoFile)) {
    try { const info = JSON.parse(fs.readFileSync(infoFile, 'utf8')); if (info.version === 2) return info; } catch { /* 重新解包 */ }
  }
  const xml = raw.toString('utf8');
  if (!/<(ZB|DY)File[\s>]/.test(xml.slice(0, 500)) && !/FileContent>/.test(xml.slice(0, 5000))) {
    throw new Error(path.basename(file) + ' 不是可识别的新点招标/答疑文件');
  }
  const cm = xml.match(/<(\w*FileContent)>([\s\S]*?)<\/\1>/);
  if (!cm) throw new Error(path.basename(file) + ' 里没有找到文件内容（可能是加密版本，请从新点投标工具导出PDF后再放入）');
  const zipBuf = Buffer.from(cm[2].replace(/\s/g, ''), 'base64');
  if (zipBuf[0] !== 0x50 || zipBuf[1] !== 0x4b) throw new Error(path.basename(file) + ' 内容已加密，暂时无法直接读取；请用新点投标工具打开后导出招标文件正文PDF再放入');
  const meta = {
    标段编号: tagValue(xml, 'BiaoDuanNo'), 标段名称: tagValue(xml, 'BiaoDuanName'), 生成时间: tagValue(xml, 'CreateData'),
    软件: tagValue(xml, 'SoftName') + ' ' + tagValue(xml, 'SoftVersion'), 格式版本: tagValue(xml, 'Version'),
  };
  fs.mkdirSync(dir, { recursive: true });
  const zip = new PizZip(zipBuf, { decodeFileName: decodeName });
  const files = [];
  let pbzb = null;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const base = path.basename(name.replace(/\\/g, '/'));
    if (!base || base.includes('..')) continue;
    const buf = Buffer.from(entry.asUint8Array());
    const dest = path.join(dir, safe(base) || 'file');
    fs.writeFileSync(dest, buf);
    files.push(dest);
    if (/^PBZB\.xml$/i.test(base)) pbzb = buf.toString('utf8');
  }
  const info = { version: 2, kind, source: file, sourceName: path.basename(file), dir, meta, files, hash };
  if (pbzb) {
    const p = parsePBZB(pbzb);
    // 写出目录自带模板
    const tdir = path.join(dir, '_节点模板'); fs.mkdirSync(tdir, { recursive: true });
    info.catalog = p.catalog.map(n => {
      let tpl = null;
      if (n.b64) {
        const buf = Buffer.from(n.b64, 'base64');
        const e = sniffExt(buf);
        if (e !== '.bin' && buf.length > 20) { tpl = path.join(tdir, `${n.no} ${safe(n.name)}${e}`); fs.writeFileSync(tpl, buf); }
      }
      return { no: n.no, name: n.name, disp: n.disp, needSign: n.needSign, tpl, tplExt: tpl ? path.extname(tpl) : '', kind: nodeKind(n.disp, !!tpl) };
    });
    info.proj = p.proj; info.zbinfo = p.zbinfo; info.pbbfName = p.pbbf.PBBFName || ''; info.reviews = p.reviews; info.fbtk = p.fbtk;
    info.zbFiles = p.zbFiles;
    const byName = n => files.find(f => path.basename(f) === safe(n));
    info.mainPdfs = p.zbFiles.filter(z => z.lx === '1' && /正文/.test(z.name) && /\.pdf$/i.test(z.file)).map(z => byName(z.file)).filter(Boolean);
    info.notePdfs = p.zbFiles.filter(z => z.lx === '1' && /说明|补充|澄清/.test(z.name) && !/正文/.test(z.name) && /\.pdf$/i.test(z.file)).map(z => byName(z.file)).filter(Boolean);
    info.attachments = p.zbFiles.filter(z => z.lx === '3').map(z => byName(z.file)).filter(Boolean);
    info.listPdfs = p.zbFiles.filter(z => /工程量清单/.test(z.name)).map(z => byName(z.file)).filter(Boolean);
  } else {
    info.catalog = []; info.reviews = []; info.fbtk = []; info.attachments = [];
    info.mainPdfs = files.filter(f => /正文.*\.pdf$/i.test(f));
    info.notePdfs = files.filter(f => /(说明|补充|澄清).*\.pdf$/i.test(f) && !/正文/.test(f));
  }
  if (!info.mainPdfs.length) info.mainPdfs = files.filter(f => /\.pdf$/i.test(f) && !/工程量清单/.test(f)).slice(0, 1);
  fs.writeFileSync(infoFile, JSON.stringify(info, null, 1));
  return info;
}

const PS_TYPE = { '4': '形式评审', '5': '资格评审', '6': '响应性评审', '7': '商务/清标评审', '15': '定标前核查' };

module.exports = { isJx, unpackJx, PS_TYPE, JX_EXT };
