// 套用旧文件 / 模板套装：识别文件里的旧项目信息，生成「旧 → 新」对照，批量替换（保持文件名和格式）
const fs = require('fs');
const path = require('path');

const SKIP = n => /^~\$|^~WRL.*\.tmp$|\.tmp$|^\.|^Thumbs\.db$|^desktop\.ini$/i.test(n);

function sniff(file) {
  try {
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(8); fs.readSync(fd, b, 0, 8, 0); fs.closeSync(fd);
    if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return 'ole';
  } catch { /* ignore */ }
  return 'other';
}

// 展开拖入的文件/文件夹：文件夹内容按相对路径放（不含文件夹本身的名字）
function expandSources(sources) {
  const out = [];
  const walk = (dir, root) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (!/^_更新前备份$/.test(ent.name)) walk(full, root); }
      else out.push({ path: full, rel: path.relative(root, full) });
    }
  };
  for (const s of sources) {
    if (!fs.existsSync(s)) continue;
    if (fs.statSync(s).isDirectory()) walk(s, s);
    else if (!SKIP(path.basename(s))) out.push({ path: s, rel: path.basename(s) });
  }
  return out.map(f => {
    const ext = path.extname(f.path).toLowerCase();
    const kind = sniff(f.path);
    const isWord = ['.doc', '.docx', '.wps', '.docm'].includes(ext);
    const isExcel = ['.xlsx', '.xls'].includes(ext);
    return { ...f, ext, kind, editable: (isWord && (kind === 'zip' || kind === 'ole')) || (ext === '.xlsx' && kind === 'zip'), isExcel };
  });
}

// docx 纯文字：段落、软回车(w:br)都当换行，避免「标题+招标单位」连成一句
function docxPlainText(file) {
  const PizZip = require('pizzip');
  const zip = new PizZip(fs.readFileSync(file));
  const names = Object.keys(zip.files).filter(n => /^word\/(document\d*|header\d*|footer\d*)\.xml$/.test(n));
  return names.map(n => zip.file(n).asText()
    .replace(/<w:br\b[^>]*\/>|<w:cr\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t')
    .replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')).join('\n');
}

const ORG = '(?:合作社|经济合作社|经济联合社|联合社|村委会|村民委员会|居民委员会|管委会|管理委员会|指挥部|协会|商会|厂|公司|有限公司|人民政府|政府|局|中心|公司|中学|小学|学校|学院|大学|医院|委员会|管理处|办事处|集团|研究院|院|所|站|社区|村民委员会|分局|大队|支队|总队|中队|办公室|馆|组织|垦殖场|林场|农场|养殖场|项目部|基地|园区|管理区)';
// 2026-11-25 按标讯表 178 个真实招标人补：执法大队、村集体经济组织、垦殖场、「龙南市水利局（…项目部）」这种带括号后缀的
const ORG_END = ORG + '(?:[（(][^（()）]{2,30}[)）])?';
// 抬头里的地名（有地名、下一段又是信的正文，才把不认识结尾的名称当招标人）
const PLACE = /[省市县区镇乡村]|街道/;
const NOT_ZBR = /投标单位|投标人|法定代表人|委托|联系人|地址|开户|单位名称|供应商|潜在|^各|说明|承诺|声明|如下|事项|内容|备注|附件|注意|情况|要求|意见|证明|特此|此致|填写|编制|项目名称|工程名称|日期|时间/;
const clean = s => String(s || '').replace(/^[\s:：,，、“”"'‘’]+|[\s:：,，、。；;“”"'‘’]+$/g, '').trim();

// 从一段纯文本里找旧项目信息
function detectOld(text) {
  const found = { 招标人: [], 项目名称: [], 投标报价: [], 投标报价大写: [], 最高限价: [], 日期: [], 工期: [], 延误赔偿: [], 履约担保: [] };
  const add = (k, v, explicit) => {
    v = clean(v);
    if (k === '项目名称') v = clean(v.replace(/^(已收到的|收到的|你单位发布的?|贵单位发布的?|(?:贵单位|你单位)(?:建设)?的?|你方|贵方)/, ''));
    // 空白承诺书里的「（项目名称）」「（项目名称及标段）」是填写提示，不是旧名称（2026-12-01）
    if (k === '项目名称' && /^[（(]?[^（()）]{0,6}名\s*称[^（()）]{0,6}[)）]?$/.test(v)) return;
    if (k === '项目名称' && /_{2,}|[（(][^（()）]{0,6}名\s*称|同一标段|同一招标项目|未划分标段/.test(v)) return; // 横线空白、填写提示、法规原文
    // 标题和单位名连在一起时，只取标题后面的部分（标题不能被替换掉）
    v = clean(v.replace(/^.*(承诺书|承诺函|声明书|证明书|申请书|投标书|报价书|委托书|保函|说明书|确认函|告知书|承诺)\s*/, m => (k === '项目名称' && !/书|函|承诺/.test(m)) ? m : ''));
    if (!v || v.length < 2 || v.length > 80 || /\{\{|\}\}/.test(v)) return;
    if (k === '招标人' && (!/^[^（()）]+(?:[（(][^（()）]+[)）])?$/.test(v) || /\s{2,}|^无\s|[，,。；;]/.test(v) || NOT_ZBR.test(v) || (!explicit && !new RegExp(ORG_END + '$').test(v)))) return;
    if (k === '项目名称' && /[（(][^)）]*$|\s{3,}/.test(v)) return;
    found[k].push(v);
  };
  const paras = text.split(/\n+/).map(s => s.replace(/　/g, ' ').trim()).filter(Boolean);
  let m;
  for (let pi = 0; pi < paras.length; pi++) {
    const p = paras[pi]; const next = paras[pi + 1] || '';
    // 招标人：「xxx（招标单位）：」「xxx(招标单位名称):」「致：xxx」「xxx人民政府：」（抬头）
    if ((m = p.match(/^(?:致\s*[:：]?\s*)?(.{3,50}?)\s*[（(]\s*招\s*标\s*(?:单\s*位|人)\s*(?:名\s*称)?\s*[)）]\s*[:：]?/))) add('招标人', m[1].replace(/^致\s*[:：]?/, ''), true);
    else if ((m = p.match(/^致\s*[:：]\s*([^\s:：，,。；;]{3,50}?)\s*[:：]?(?:\s{2,}|\s*$)/))) add('招标人', m[1], new RegExp(ORG_END + '$').test(m[1]) || PLACE.test(m[1]));
    else if ((m = p.match(new RegExp('^(.{2,40}?' + ORG_END + ')\\s*[:：]')))) add('招标人', m[1]);
    else if ((m = p.match(/^([^\s:：，,。；;]{4,40})\s*[:：]\s*$/)) && PLACE.test(m[1]) && /^(根据|我方|我公司|我单位|本公司|本单位|本人|贵单位|贵方|我们|按照|依据|兹|现|经)/.test(next)) add('招标人', m[1], true);
    // 「招标人名称：」「招标单位名称：」也认（2026-12-01 彭泽承诺书）
    const reInline = /(?:招标单位|招标人|采购人|建设单位)(?:\s*名\s*称)?\s*[:：]\s*([^\s:：，,。；;]{3,60})/g;
    while ((m = reInline.exec(p))) { const whole = new RegExp(ORG_END + '$').test(m[1]); const w = whole ? [0, m[1]] : m[1].match(new RegExp('^(.{2,58}' + ORG + ')')); if (w) add('招标人', w[1]); }
    // 项目名称
    const reProj = [
      /(?:参加了|参加|参与了|参与|承接|关于|就)\s*(.{6,70}?)\s*[（(]\s*(?:项目|工程)\s*名\s*称\s*[)）]/g,
      /(?:^|[，,。；;\s])(?:在)\s*(.{6,70}?)\s*[（(]\s*(?:项目|工程)\s*名\s*称\s*[)）]/g,
      /已收到的\s*(.{6,70}?)\s*(?:工程)?(?:施工)?招标文件/g,
      /根据\s*(.{6,70}?)\s*(?:工程)?(?:施工)?的?招标文件(?:要求|的要求)?/g,
      /(?:投标项目|工程名称|项目名称|招标项目|标段名称)\s*[:：]\s*([^:：]{6,70}?)\s*(?=$|\s{2,}|投标单位|招标单位|标段|项目编号)/g,
      /贵单位发布的?\s*(.{6,70}?)\s*(?:工程)?的?招标信息/g,
      /全权参与\s*(.{6,70}?)\s*(?:工程)?施工投标/g,
      /施工、竣工和保修\s*(.{6,70}?)\s*工程/g,
      // 「我单位参加贵单位XXX工程投标活动」「自愿参加贵单位建设的XXX工程施工投 标」（2026-12-01：没有「（项目名称）」标注；名称须以项目/工程等结尾）
      /(?:参加了|参加|参与了|参与)\s*(?:贵单位|贵方|你单位|你方)?(?:建设)?的?\s*([^\s_，,。；;：:、（(][^，,。；;：:、]{4,78}?(?:项目|工程|改造|建设|整治|修缮|采购|服务)(?:[（(](?![^（()）]*名\s*称)[^（()）]{1,40}[)）])?)\s*(?:工程)?(?:施工)?(?:的)?(?:招\s*)?投\s*标/g,
    ];
    for (const re of reProj) { re.lastIndex = 0; while ((m = re.exec(p))) { const v = clean(m[1]); if (/项目|工程|建设|改造|维修|修缮|整治|采购|服务/.test(v) && !/招标文件|本项目|本工程|该工程|该项目/.test(v)) add('项目名称', v); } }
    // 报价
    if ((m = p.match(/[（(]\s*小\s*写\s*[)）]\s*[:：]?\s*[¥￥]?\s*([\d,，]+(?:\.\d+)?)\s*元?/))) add('投标报价', m[1].replace(/[,，]/g, '') === m[1] ? m[1] : m[1]);
    if ((m = p.match(/[（(]\s*大\s*写\s*[)）]\s*[:：]?\s*(?:人民币)?\s*([零壹贰叁肆伍陆柒捌玖拾佰仟万亿元角分整圆]{3,})/))) add('投标报价大写', m[1]);
    // 落款日期：段尾的日期、或「日期/投递日期：」后的日期
    const reDate = /(20\d{2}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日)/g;
    const dates = [...p.matchAll(reDate)];
    for (const d of dates) {
      if (require('./fill').DATE_KEEP.test(p.slice(Math.max(0, d.index - 10), d.index))) continue; // 成立时间/发证日期等不是落款日期
      const after = p.slice(d.index + d[0].length).trim();
      const before = p.slice(Math.max(0, d.index - 8), d.index);
      if (after === '' || /^[)）\s]*$/.test(after) || /日期|时间|签署|投递|编制/.test(before) || /盖章|签字|签名|\(章\)|（章）/.test(p)) add('日期', d[1]);
    }
  }
  // 承诺书类固定条款：工期、延误赔偿金额、履约保证金比例（旧值取原文写法，替换时只换数字）
  const uniq = (k, v) => { v = v.replace(/\s+/g, ''); if (v && !found[k].includes(v)) found[k].push(v); };
  let mm;
  const reQi = /工期[^\n\d]{0,10}?\s*(\d{1,4}\s*(?:[（(]\s*日历天\s*[)）]|日历天))/g;
  while ((mm = reQi.exec(text))) uniq('工期', mm[1]);
  const rePei = /赔偿费?(?:金额)?[^\n\d]{0,10}?\s*(\d[\d,.]*\s*元\s*\/\s*日历天)/g;
  while ((mm = rePei.exec(text))) uniq('延误赔偿', mm[1]);
  // 最高投标限价（商务标汇总表「最高投标限价：2059525.92元」）：只取数字
  const reXj = /(?:最高投标限价|招标控制价|最高限价)\s*(?:为)?\s*[:：]?\s*[¥￥]?\s*(\d[\d,]*(?:\.\d+)?)\s*(?=元)/g;
  while ((mm = reXj.exec(text))) uniq('最高限价', mm[1]);
  const reLy = /履约保证金额?为\s*(合同价款\s*\d+(?:\.\d+)?\s*[%％])/g;
  while ((mm = reLy.exec(text))) uniq('履约担保', mm[1]);
  return found;
}

// 「旧 → 新」这一对能不能用：新值里包含旧值的（「上饶市住建局」→「上饶市住建局（项目部）」）不换，避免反复套用越换越长；
// 但只是数字变了、其余字一样的（「90（日历天）」→「190（日历天）」、「500元/日历天」→「1500元/日历天」）必须换
// （2026-11-26 审计：原先这种整对被悄悄丢掉，界面也不提示）
function pairUsable(o, n) {
  o = String(o ?? '').replace(/\s/g, ''); n = String(n ?? '').replace(/\s/g, '');
  if (!o || !n || o === n) return false;
  if (!n.includes(o)) return true;
  const sk = x => x.replace(/\d[\d.,]*/g, '#');
  return /\d/.test(o) && sk(o) === sk(n);
}

function placeholdersIn(text) {
  return [...new Set([...String(text).matchAll(/\{\{\s*([^{}]{1,30}?)\s*\}\}/g)].map(m => m[1]))];
}

// 信函类文件（承诺书/声明/函…，抬头写给招标人）：这种文件里应该有招标人或项目名称（2026-12-01）
const isLetter = t => /承诺|声明|函|委托书|投标书|申请书/.test(t) && /贵单位|贵方|招标人|招标单位|采购人|建设单位|致\s*[:：]/.test(t);
// 写法没收录时，列出「疑似旧名称」让用户点选：以单位结尾的名称、以项目/工程结尾且带地名或年份的名称
function suspectsIn(text) {
  const out = { 招标人: new Map(), 项目名称: new Map() };
  const inc = (k, v) => { v = clean(v); if (v.length >= 4 && v.length <= 80) out[k].set(v, (out[k].get(v) || 0) + 1); };
  const flat = String(text || '').replace(/[ \t\u00a0\u3000]+/g, '');
  let m;
  const reOrg = new RegExp('([\\u4e00-\\u9fa5（）()]{2,40}?' + ORG_END + ')', 'g');
  for (const line of flat.split(/\n+/).slice(0, 400)) {
    if (/投标人|投标单位|我公司|我单位|本公司|法定代表人|签字|盖章|公章/.test(line) && !/贵单位|致|招标/.test(line)) continue;
    while ((m = reOrg.exec(line))) if (PLACE.test(m[1]) && !NOT_ZBR.test(m[1]) && !/^(中华人民共和国|住房和城乡建设|全国|本地区)/.test(m[1])) inc('招标人', m[1].replace(/^(敬启者|尊敬的|致|贵单位|招标人|招标单位|采购人|建设单位|名称)+/, ''));
  }
  const reProj = /([\u4e00-\u9fa5\d（）()]{6,70}?(?:项目|工程)(?:[（(][^（）()\n]{2,30}[)）])?)/g;
  while ((m = reProj.exec(flat))) {
    let v = m[1], prev;
    do { prev = v; v = v.replace(/^.*?(?:参加了?|参与了?|贵单位(?:建设)?的?|你单位|承接|关于|就|在)(?=[\u4e00-\u9fa5\d])/, '').replace(/^(?:我单位|我公司|本公司|本单位|我方|本投标人|投标人)/, ''); } while (v !== prev && v.length > 6);
    if ((/20\d{2}年/.test(v) || PLACE.test(v)) && !/本项目|本工程|该项目|该工程|在建工程|类似工程|房屋建筑|市政基础|招标|招投标|政府采购|中华人民共和国|其它|其他|不得|任何|所有|以上|区域内/.test(v)) inc('项目名称', v);
  }
  const top = mp => [...mp.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 5).map(x => x[0]);
  return { 招标人: top(out.招标人), 项目名称: top(out.项目名称) };
}

async function analyze(sources, known = {}) {
  const files = expandSources(sources);
  const cand = {}; // key|old -> {key, old, files:Set}
  for (const f of files) {
    if (!f.editable) continue;
    try {
      let text = '';
      if (f.kind === 'zip' && f.ext !== '.xlsx') {
        text = docxPlainText(f.path);
      } else if (f.kind === 'ole') {
        const WE = require('word-extractor'); const d = await new WE().extract(f.path); text = d.getBody();
      } else if (f.ext === '.xlsx') {
        const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(f.path);
        const parts = []; wb.eachSheet(ws => ws.eachRow(r => r.eachCell(c => { if (typeof c.value === 'string') parts.push(c.value); else if (c.value && Array.isArray(c.value.richText)) parts.push(c.value.richText.map(rt => (rt && rt.text) || '').join('')); })));
        text = parts.join('\n');
      }
      f.placeholders = placeholdersIn(text || '');
      const found = detectOld(text || '');
      // 已知名称（工具里做过的项目、标讯表）在文件里原样出现：不靠写法也认出来（2026-12-01）
      const flat = String(text || '').replace(/\s/g, '');
      for (const k of ['招标人', '项目名称']) for (const n of (known[k] || [])) {
        const nn = String(n || '').replace(/\s/g, '');
        if (nn.length >= 4 && flat.includes(nn) && !found[k].some(x => x.replace(/\s/g, '') === nn)) found[k].push(String(n).trim());
      }
      f.found = found;
      f.letter = isLetter(text || '');
      if (f.letter && !found.招标人.length && !found.项目名称.length) { f.noName = true; f.suspects = suspectsIn(text || ''); }
      for (const [k, arr] of Object.entries(found)) for (const v of arr) {
        const id = k + '|' + v;
        (cand[id] = cand[id] || { key: k, old: v, files: new Set(), count: 0 }).files.add(f.rel);
        cand[id].count++;
      }
    } catch (e) { f.error = e.message; }
  }
  // 去掉被更长候选包含、且只出现在同样文件里的短候选（如「遂川县汤湖镇」被「遂川县汤湖镇人民政府」包含）
  const list = Object.values(cand).map(c => ({ ...c, files: [...c.files] }));
  const kept = list.filter(c => !list.some(o => o !== c && o.key === c.key && o.old.length > c.old.length && o.old.includes(c.old) && c.files.every(f => o.files.includes(f)) && c.count <= o.count));
  kept.sort((a, b) => ['招标人', '项目名称', '投标报价', '投标报价大写', '最高限价', '日期', '工期', '延误赔偿', '履约担保'].indexOf(a.key) - ['招标人', '项目名称', '投标报价', '投标报价大写', '最高限价', '日期', '工期', '延误赔偿', '履约担保'].indexOf(b.key) || b.count - a.count);
  return { files: files.map(f => ({ rel: f.rel, path: f.path, kind: f.kind, ext: f.ext, editable: f.editable, placeholders: f.placeholders || [], error: f.error, letter: !!f.letter, noName: !!f.noName, suspects: f.suspects || null })), candidates: kept };
}

module.exports = { docxPlainText, analyze, expandSources, detectOld, placeholdersIn, pairUsable, isLetter, suspectsIn };
