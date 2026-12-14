const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { extractText, readBidPrice } = require('./lib/parse');
const { extractRequirements, applyClarifications, extractExtras, extractSpecial, mergeClarText, FIELD_DEFS } = require('./lib/extract');
const { fillTemplate, rmbUpper, resolveField, narrowDiff, DATE_KEEP } = require('./lib/fill');
const REUSE = require('./lib/reuse');
const CB = require('./lib/commitbook');
const NAMING = require('./lib/naming');
const BX = require('./lib/biaoxun');
const DJ = require('./lib/dengji');
const { composeDocx, composeImagePages } = require('./lib/compose');
const W = require('./lib/workspace');
const MO = require('./lib/monthly');
const PS = require('./lib/persons');
const PRE = require('./lib/precheck');
const OCC = require('./lib/occupancy');
const DQ = require('./lib/disqualify');
const ACH = require('./lib/achievements');
const PC = require('./lib/pricecheck');
const PACK = require('./lib/pack');
const AN = require('./lib/analyze');
const JX = require('./lib/jx');
const OFFICE = require('./lib/office');
const COMPLIANCE = require('./lib/compliance');
const GOV = require('./lib/govtools');
const BIDPKG = require('./lib/bidpkg');

const appIcon = path.join(__dirname, 'assets', 'logo.ico');
const OCR_MAX_PAGES = 15;

// 备份文件名用本机时间（不用 UTC，免得差 8 小时）
const localStamp = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('');

const IMG_SIGNATURES = [
  { ext: '.png', mime: 'image/png', match: b => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: '.jpg', mime: 'image/jpeg', match: b => b.length >= 2 && b[0] === 0xff && b[1] === 0xd8 },
  { ext: '.gif', mime: 'image/gif', match: b => b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii')) },
  { ext: '.bmp', mime: 'image/bmp', match: b => b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d },
  { ext: '.webp', mime: 'image/webp', match: b => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

function detectImageFormat(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const hit = IMG_SIGNATURES.find(s => s.match(b));
  return hit ? { ext: hit.ext, mime: hit.mime } : { ext: '.png', mime: 'image/png' };
}

function formatWanField(val) {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (!s) return '';
  if (/亿元|万元|万|元/.test(s)) return s;
  if (/^\d+(?:\.\d+)?$/.test(s)) return s + '万元';
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([（(].*)$/);
  if (m) return `${m[1]}万元${m[2]}`;
  return s;
}

function addWorkdays(startDate, workdays) {
  const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 17, 0, 0);
  let left = Math.max(0, Number(workdays) || 0);
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const day = d.getDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

function fmtDateTimeStr(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function isSubPath(root, target) {
  if (!root || !target) return false;
  const r = path.resolve(root);
  const t = path.resolve(target);
  const cmpR = process.platform === 'win32' ? r.toLowerCase() : r;
  const cmpT = process.platform === 'win32' ? t.toLowerCase() : t;
  if (cmpT === cmpR) return true;
  const sep = cmpR.endsWith(path.sep) ? '' : path.sep;
  return cmpT.startsWith(cmpR + sep);
}

function fieldStr(project, key) {
  const f = project && project.fields && project.fields[key];
  if (!f) return '';
  return typeof f === 'string' ? f.trim() : String(f.iso || f.value || '').trim();
}

function splitTextIntoPriorityChunks(text, maxChunkLen = 48000, maxChunks = 4) {
  const raw = String(text || '');
  if (raw.length <= 60000) return [raw];

  const overlap = 800;
  const rawChunks = [];
  let start = 0;
  while (start < raw.length) {
    let end = Math.min(raw.length, start + maxChunkLen);
    if (end < raw.length) {
      const nl = raw.lastIndexOf('\n', end);
      if (nl > start + Math.floor(maxChunkLen * 0.6)) end = nl + 1;
    }
    rawChunks.push({ index: rawChunks.length, text: raw.slice(start, end) });
    if (end >= raw.length) break;
    start = Math.max(start + 1, end - overlap);
  }

  if (rawChunks.length <= maxChunks) return rawChunks.map(c => c.text);

  const HIGH_RE = /投标人须知|前附表|评标办法|评分标准|资格审查|废标|否决|实质性|★|▲/g;
  const MED_RE = /投标保证金|最高限价|控制价|投标文件组成|业绩|项目经理|工期|质量|专用条款|答疑|澄清/g;
  const scoreChunk = txt => ((txt.match(HIGH_RE) || []).length * 5) + ((txt.match(MED_RE) || []).length * 2);

  const first = rawChunks[0];
  const rest = rawChunks.slice(1)
    .map(c => ({ ...c, score: scoreChunk(c.text) }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .slice(0, Math.max(0, maxChunks - 1))
    .sort((a, b) => a.index - b.index);

  return [first, ...rest].map(c => c.text);
}

function mergeAiExtractions(results) {
  const merged = { fields: {}, sections: {}, changes: [] };
  const seenSec = {};
  const seenChanges = new Set();
  for (const r of results || []) {
    if (!r || typeof r !== 'object') continue;
    for (const [k, v] of Object.entries(r.fields || {})) {
      const val = String(v ?? '').trim();
      if (val && !merged.fields[k]) merged.fields[k] = val;
    }
    for (const [k, arr] of Object.entries(r.sections || {})) {
      if (!Array.isArray(arr)) continue;
      merged.sections[k] = merged.sections[k] || [];
      seenSec[k] = seenSec[k] || new Set();
      for (const item of arr) {
        const s = String(item ?? '').trim();
        const norm = s.replace(/\s+/g, '');
        if (s && !seenSec[k].has(norm)) {
          seenSec[k].add(norm);
          merged.sections[k].push(s);
        }
      }
    }
    for (const ch of r.changes || []) {
      const s = String(ch ?? '').trim();
      const norm = s.replace(/\s+/g, '');
      if (s && !seenChanges.has(norm)) {
        seenChanges.add(norm);
        merged.changes.push(s);
      }
    }
  }
  return merged;
}

function friendlyErr(err) {
  const msg = (err && (err.message || String(err))) || '未知错误';
  if (/EBUSY|EPERM|EACCES|resource busy|locked/i.test(msg)) {
    const f = (msg.match(/'([^']+)'(?!.*')/) || msg.match(/'([^']+)'/) || [])[1];
    return `文件正在被 Word/WPS 或其他程序打开${f ? '：' + path.basename(f) : ''}，请先关闭它再点一次`;
  }
  if (/ENOSPC/.test(msg)) return '磁盘空间不足';
  if (/ENOENT/.test(msg)) {
    const f = (msg.match(/'([^']+)'/) || [])[1];
    return `找不到文件${f ? '：' + f : ''}（可能被移动或删除了）`;
  }
  return msg;
}

function walkFiles(dir, exts, out = [], base = dir) {
  if (!dir || !fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('~$') || ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, exts, out, base);
    else if (exts.includes(path.extname(ent.name).toLowerCase())) out.push({ path: full, rel: path.relative(base, full), ext: path.extname(ent.name).toLowerCase() });
  }
  return out;
}

function createMainRuntime(deps = {}) {
  const electronApi = deps.electronApi || {};
  const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu, nativeImage } = electronApi;
  const officeApi = deps.officeApi || OFFICE;
  const fetchFn = deps.fetchFn || global.fetch;
  const nowFn = deps.nowFn || (() => new Date());

  const getUserDataDir = () => deps.userDataDir || (app && typeof app.getPath === 'function' ? app.getPath('userData') : path.join(os.tmpdir(), 'bw-userdata'));
  const getDocsDir = () => deps.documentsDir || (app && typeof app.getPath === 'function' ? app.getPath('documents') : path.join(os.tmpdir(), 'bw-docs'));
  const getAppVersion = () => deps.version || (app && typeof app.getVersion === 'function' ? app.getVersion() : require('./package.json').version);

  let win = null;
  let viewer = null;
  let store = null;
  let data = null;
  let ocrWorker = null;
  let deadlineTimer = null;
  let expiryTimer = null;
  let hourlyTimer = null;
  const pageCache = new Map();
  const sentNotifKeys = new Set();
  const approvedDirs = new Set();
  const approvedFiles = new Set();
  const extraAllowedRoots = new Set(deps.extraAllowedRoots || []);
  const handlers = new Map();

  function defaults() {
    const base = path.join(getDocsDir(), '招投标工作台');
    return {
      settings: {
        projectRoot: path.join(base, '项目'),
        templateDir: path.join(base, '模板库'),
        libraryDir: path.join(base, '资料库'),
        nameFormat: '{月日}{县}{镇}{类型}{负责人}{社保}',
        subfolders: ['01 招标文件', '02 澄清答疑', '03 资格证明', '04 商务标', '05 技术标', '06 报价文件', '07 盖章扫描件', '08 最终递交', '09 新点投标文件'],
        tenderSub: '01 招标文件', clarSub: '02 澄清答疑', filledSub: '04 商务标', composeSub: '03 资格证明', jxSub: '09 新点投标文件',
        remindDays: 3,
        ai: { enabled: false, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' },
      },
      company: {
        投标人名称: '', 统一社会信用代码: '', 法定代表人: '', 法定代表人身份证号: '', 授权代表: '', 授权代表身份证号: '', 授权代表电话: '',
        地址: '', 邮政编码: '', 电话: '', 传真: '', 电子邮箱: '', 开户银行: '', 银行账号: '', 注册资本: '', 成立日期: '', 资质等级: '', 项目经理: '',
      },
      customFields: {},
      projects: [],
      libraryMeta: {},
      monthly: { items: MO.DEFAULT_MONTHLY, remind: MO.DEFAULT_REMIND },
      persons: [],
      achievements: [],
      techSnippets: [],
      biaoxun: { file: '', importedAt: '', items: [] },
      categories: W.DEFAULT_CATEGORIES,
    };
  }

  const workspaceBase = () => path.dirname(path.resolve((data && data.settings && data.settings.libraryDir) || path.join(getDocsDir(), '招投标工作台', '资料库')));
  const personsRoot = () => path.join(workspaceBase(), '人员库');
  const achRoot = () => path.join(workspaceBase(), '业绩库');
  const toRel = p => W.toRelPath(workspaceBase(), p);
  const toAbs = p => W.resolveRelPath(workspaceBase(), p);

  function relativizePortableData(d) {
    if (!d) return;
    const baseDir = workspaceBase();
    for (const p of d.persons || []) {
      for (const c of p.certs || []) {
        if (Array.isArray(c.files)) c.files = c.files.map(f => W.toRelPath(baseDir, f)).filter(Boolean);
      }
    }
    for (const a of d.achievements || []) {
      if (Array.isArray(a.files)) a.files = a.files.map(f => W.toRelPath(baseDir, f)).filter(Boolean);
    }
    for (const m of (d.monthly && d.monthly.items) || []) {
      for (const h of m.history || []) {
        if (Array.isArray(h.files)) h.files = h.files.map(f => W.toRelPath(baseDir, f)).filter(Boolean);
      }
    }
  }

  const resolvePerson = p => (p ? {
    ...p,
    certs: (p.certs || []).map(c => ({
      ...c,
      files: (c.files || []).map(toAbs).filter(Boolean),
    })),
  } : p);
  const resolvedPersons = () => ((data && data.persons) || []).map(resolvePerson);

  const resolveAch = a => (a ? {
    ...a,
    files: (a.files || []).map(toAbs).filter(Boolean),
  } : a);
  const resolvedAchievements = () => ((data && data.achievements) || []).map(resolveAch);

  const resolveMonthlyItem = m => (m ? {
    ...m,
    history: (m.history || []).map(h => ({
      ...h,
      files: (h.files || []).map(toAbs).filter(Boolean),
    })),
  } : m);
  const resolvedMonthlyItems = () => ((data && data.monthly && data.monthly.items) || []).map(resolveMonthlyItem);

  function approvePath(p, isDir = false) {
    if (!p || typeof p !== 'string') return;
    const res = path.resolve(p);
    if (isDir) approvedDirs.add(res);
    else approvedFiles.add(res);
  }

  function getAllowedRoots() {
    const roots = [];
    const addRoot = r => {
      if (!r || typeof r !== 'string') return;
      const res = path.resolve(r);
      if (path.dirname(res) !== res) roots.push(res);
    };
    addRoot(getUserDataDir());
    if (data && data.settings) {
      addRoot(data.settings.projectRoot);
      addRoot(data.settings.templateDir);
      addRoot(data.settings.libraryDir);
    }
    addRoot(personsRoot());
    addRoot(achRoot());
    addRoot(workspaceBase());
    for (const p of (data && data.projects) || []) {
      addRoot(p.folder);
      addRoot(p.dir);
      addRoot(p.lastReuseRoot);
      addRoot(p.jxOut);
      if (p.jx && Array.isArray(p.jx.packages)) {
        for (const pk of p.jx.packages) addRoot(pk && pk.dir);
      }
    }
    for (const d of approvedDirs) addRoot(d);
    for (const r of extraAllowedRoots) addRoot(r);
    return [...new Set(roots)];
  }

  function getAllowedExactFiles() {
    const files = new Set(approvedFiles);
    for (const p of (data && data.projects) || []) {
      const djDocs = (p.dengjiState && Array.isArray(p.dengjiState.docs)) ? p.dengjiState.docs.map(d => d && d.dest) : [];
      const jxPkgFiles = (p.jx && Array.isArray(p.jx.packages)) ? p.jx.packages.flatMap(pk => [pk && pk.source, ...((pk && pk.files) || [])]) : [];
      const pbFiles = p.postbid ? [p.postbid.receiptFile, ...(p.postbid.awardFiles || []), ...(p.postbid.receiptFiles || [])] : [];
      for (const f of [
        ...(p.tenderFiles || []),
        ...(p.clarFiles || []),
        ...(p.sourceFiles || []),
        ...(p.reuseSources || []),
        ...(p.lastReuseOutputs || []),
        ...((p.jx && p.jx.attachments) || []),
        ...((p.jx && p.jx.listPdfs) || []),
        p.dengjiState && p.dengjiState.src,
        ...djDocs,
        ...jxPkgFiles,
        ...pbFiles,
      ]) {
        if (f && typeof f === 'string') files.add(path.resolve(f));
      }
    }
    for (const p of resolvedPersons()) {
      for (const c of p.certs || []) for (const f of c.files || []) files.add(path.resolve(f));
    }
    for (const a of resolvedAchievements()) {
      for (const f of a.files || []) files.add(path.resolve(f));
    }
    for (const m of resolvedMonthlyItems()) {
      for (const h of m.history || []) for (const f of h.files || []) files.add(path.resolve(f));
    }
    return files;
  }

  function assertAllowedPath(rawPath) {
    if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
      throw new Error('非法文件路径');
    }
    if (!path.isAbsolute(rawPath)) {
      throw new Error('拒绝访问非绝对路径：' + rawPath);
    }
    const resolved = path.resolve(rawPath);
    const roots = getAllowedRoots();
    const exactFiles = getAllowedExactFiles();
    const cmp = s => (process.platform === 'win32' ? s.toLowerCase() : s);

    const directOk = roots.some(r => isSubPath(r, resolved)) || [...exactFiles].some(f => cmp(f) === cmp(resolved));
    if (!directOk) {
      throw new Error('无权访问该路径（不在允许的工作区或项目目录内）：' + rawPath);
    }

    if (fs.existsSync(resolved)) {
      const realTarget = fs.realpathSync(resolved);
      const realRoots = roots.map(r => (fs.existsSync(r) ? fs.realpathSync(r) : r));
      const realExact = [...exactFiles].map(f => (fs.existsSync(f) ? fs.realpathSync(f) : f));
      const realOk = realRoots.some(r => isSubPath(r, realTarget)) || realExact.some(f => cmp(f) === cmp(realTarget));
      if (!realOk) {
        throw new Error('无权访问符号链接指向的外部路径：' + rawPath);
      }
    }
    return resolved;
  }

  function ensureDirs() {
    const s = data.settings;
    for (const d of [s.projectRoot, s.templateDir]) fs.mkdirSync(d, { recursive: true });
    W.ensureLibrary(s.libraryDir, data.categories);
    const tr = path.join(s.templateDir, '模板说明.txt');
    if (!fs.existsSync(tr)) {
      fs.writeFileSync(tr, [
        '模板库使用说明',
        '把投标函、授权委托书、承诺函等 Word(.docx) / Excel(.xlsx) 模板放到这里（可以建子文件夹分类）。',
        '自动填写方式（任选，可混用）：',
        '1. 占位符：在需要填的位置写 {{项目名称}}、{{投标人名称}}、{{投标报价大写}} 等，字段名见软件「项目信息」页。',
        '2. 常见写法自动识别：「致：（招标人名称）」「项目名称：________」「投标人：          （盖单位章）」',
        '   表格里「投标人名称 | 空格」、「____年____月____日」都会自动填。',
        '3. .doc/.xls 旧格式请先用 Word/WPS 另存为 .docx/.xlsx。',
      ].join('\r\n'), 'utf8');
    }
  }

  const save = () => {
    relativizePortableData(data);
    store.save();
  };

  function boot() {
    store = new W.Store(path.join(getUserDataDir(), 'workbench-data.json'));
    data = store.load(defaults());
    if (data.settings.nameFormat === '{月日}{项目名称}') data.settings.nameFormat = '{月日}{县}{镇}{类型}{负责人}{社保}';
    if (!Array.isArray(data.techSnippets)) data.techSnippets = [];
    if (!data._v18MonthlyFund) {
      data.monthly = data.monthly || { items: [], remind: MO.DEFAULT_REMIND };
      data.monthly.items = data.monthly.items || [];
      const fundDef = MO.DEFAULT_MONTHLY.find(x => x.id === 'm-fund');
      if (fundDef && !data.monthly.items.some(x => x.id === 'm-fund' || (x.name && x.name.includes('公积金')))) {
        data.monthly.items.push({ ...fundDef });
      }
      data._v18MonthlyFund = true;
    }
    try { ensureDirs(); } catch (e) { console.error(e); }
    save();
    return data;
  }

  const claimedLibIds = () => new Set(((data && data.persons) || []).flatMap(p => (p.certs || []).map(c => c.libId).filter(Boolean)));

  function getMonthlyReqMonthsMap(projectOrOpts) {
    const map = {};
    if (!projectOrOpts) return map;
    if (projectOrOpts.monthsByMonthlyId) Object.assign(map, projectOrOpts.monthsByMonthlyId);
    const proj = projectOrOpts.project || projectOrOpts;
    for (const c of (proj && proj.persReq && proj.persReq.company) || []) {
      if (c && c.on !== false && c.monthlyId && +c.months > 1) {
        map[c.monthlyId] = Math.max(map[c.monthlyId] || 0, +c.months);
      }
    }
    return map;
  }

  function libItemsAll(withMonthly, projectOrOpts = null) {
    const claimed = claimedLibIds();
    const items = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta).filter(i => !claimed.has(i.id));
    items.push(...PS.virtualItems(resolvedPersons()));
    if (withMonthly) {
      const monthsMap = getMonthlyReqMonthsMap(projectOrOpts);
      for (const m of resolvedMonthlyItems()) {
        const reqN = Math.max(1, +monthsMap[m.id] || 1);
        const list = MO.latestN(m, reqN, { uniqueMonths: true, now: nowFn() });
        if (!list.length) continue;
        const l = list[0];
        const files = [];
        const seenF = new Set();
        for (const entry of list) {
          for (const f of entry.files || []) {
            if (f && !seenF.has(f)) { seenF.add(f); files.push(f); }
          }
        }
        const rangeLabel = list.length > 1
          ? `${m.name}（近${list.length}个月：${list[list.length - 1].month}~${l.month}）`
          : `${m.name}（${l.date}）`;
        items.push({
          id: 'monthly:' + m.id,
          category: '05 信用查询截图',
          name: rangeLabel,
          files,
          expiry: '',
          tags: '',
          status: 'none',
          virtual: true,
          monthlyId: m.id,
          date: l.date,
          monthsCount: list.length,
        });
      }
    }
    return items;
  }

  function expiryData(now = nowFn()) {
    const lib = libItemsAll(false);
    const remind = { ...MO.DEFAULT_REMIND, ...(data.monthly.remind || {}) };
    const sum = MO.expirySummary(lib, remind, now, data.projects);
    const monthly = resolvedMonthlyItems().map(it => ({
      ...it,
      ...MO.monthlyStatus(it, now, remind),
      latest: MO.latest(it, 0, now),
    }));
    return { ...sum, monthly, remind };
  }

  function computeReminders(now = nowFn()) {
    const remindDays = Math.max(1, Number((data.settings && data.settings.remindDays) || 3));
    const nowMs = now.getTime();
    const todayDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const deadlines = [];
    const postbid = [];

    for (const p of data.projects || []) {
      const pName = p.name || fieldStr(p, '项目名称') || '未命名项目';

      if (!['已完成', '已竣工', '已放弃', '已中标(在建)'].includes(p.status)) {
        for (const [label, key] of [['保证金到账截止', '保证金截止'], ['投标截止', '投标截止时间']]) {
          const raw = (p.fields && (p.fields[key] || (key === '投标截止时间' ? p.fields['开标时间'] : ''))) || '';
          const d = W.parseCnDate(raw);
          if (!d) continue;
          const msLeft = d.getTime() - nowMs;
          const leftDays = msLeft / 86400000;
          if (msLeft >= 0 && leftDays <= remindDays) {
            deadlines.push({
              projectId: p.id,
              name: pName,
              label,
              time: fmtDateTimeStr(d),
              hoursLeft: Math.max(0, Math.round((msLeft / 3600000) * 10) / 10),
            });
          }
        }
      }

      if (p.status !== '已放弃') {
        const pb = (p.postbid && typeof p.postbid === 'object') ? p.postbid : {};
        const dep = (p.deposit && typeof p.deposit === 'object') ? p.deposit : {};
        const bidResult = String(pb.result || pb.bidResult || pb.outcome || '').trim();
        const hasOutcome = Boolean(bidResult && bidResult !== '待开标');
        const openRaw = pb.noticeDate || pb.resultDate || pb.awardDate || pb.publicityDate || pb.openDate
          || ((['已递交', '已中标(在建)'].includes(p.status) || hasOutcome)
            ? (fieldStr(p, '开标时间') || fieldStr(p, '投标截止时间') || (p.bid && p.bid.投标日期))
            : '');
        const baseDate = W.parseCnDate(openRaw);

        // 1) 保证金退还（5个工作日）
        const refundDone = Boolean(
          pb.refundDone || pb.depositRefunded
          || pb.refundStatus === '已退还'
          || pb.depositRefundStatus === '已退还'
          || pb.depositRefundStatus === '免缴/无需退还'
          || dep.exempt || dep.method === '免缴'
        );
        if (!refundDone) {
          let refundDue = (pb.depositRefundDue || pb.refundDueDate) ? W.parseCnDate(pb.depositRefundDue || pb.refundDueDate) : null;
          if (!refundDue && (pb.refundStartDate || baseDate)) {
            const sDt = pb.refundStartDate ? W.parseCnDate(pb.refundStartDate) : baseDate;
            if (sDt) {
              const sDay = new Date(sDt.getFullYear(), sDt.getMonth(), sDt.getDate());
              if (sDay <= todayDay) refundDue = addWorkdays(sDay, 5);
            }
          }
          if (refundDue) {
            const dueDay = new Date(refundDue.getFullYear(), refundDue.getMonth(), refundDue.getDate());
            const daysLeft = Math.round((dueDay.getTime() - todayDay.getTime()) / 86400000);
            if (daysLeft <= Math.max(remindDays, 7) && daysLeft >= -60) {
              postbid.push({
                projectId: p.id,
                name: pName,
                label: '保证金退还（5个工作日）',
                dueDate: MO.ymd(dueDay),
                daysLeft,
              });
            }
          }
        }

        // 2) 政采质疑期（7个工作日）
        const protestDone = Boolean(pb.protestDone || ['无需质疑', '已提交', '已处理', '已放弃', '已过质疑期', '不适用'].includes(pb.protestStatus));
        const isWon = bidResult === '已中标' || p.status === '已中标(在建)' || p.status === '已完成';
        if (!protestDone && (!isWon || pb.protestStartDate || pb.protestDue || pb.protestDueDate)) {
          let protestDue = (pb.protestDue || pb.protestDueDate) ? W.parseCnDate(pb.protestDue || pb.protestDueDate) : null;
          const activeProtest = ['公示核查中', '拟提出质疑'].includes(pb.protestStatus);
          const hasPostbidNotice = Boolean(pb.protestStartDate || pb.noticeDate || pb.resultDate || pb.publicityDate || hasOutcome || activeProtest);
          if (!protestDue && hasPostbidNotice) {
            const sDt = W.parseCnDate(pb.protestStartDate || pb.noticeDate || pb.resultDate || pb.awardDate || pb.publicityDate || openRaw);
            if (sDt) {
              const sDay = new Date(sDt.getFullYear(), sDt.getMonth(), sDt.getDate());
              if (sDay <= todayDay) protestDue = addWorkdays(sDay, 7);
            }
          }
          if (protestDue) {
            const dueDay = new Date(protestDue.getFullYear(), protestDue.getMonth(), protestDue.getDate());
            const daysLeft = Math.round((dueDay.getTime() - todayDay.getTime()) / 86400000);
            if (daysLeft <= Math.max(remindDays, 9) && daysLeft >= -30) {
              postbid.push({
                projectId: p.id,
                name: pName,
                label: '政采质疑期（7个工作日）',
                dueDate: MO.ymd(dueDay),
                daysLeft,
              });
            }
          }
        }
      }
    }

    return { remindDays, deadlines, expiry: expiryData(now), postbid };
  }

  function remindDeadlines(now = nowFn()) {
    if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) return;
    const { remindDays, deadlines, postbid } = computeReminders(now);
    const dayKey = MO.ymd(now);
    for (const d of deadlines) {
      const nk = `${dayKey}|dl|${d.projectId}|${d.label}|${d.time}`;
      if (sentNotifKeys.has(nk)) continue;
      sentNotifKeys.add(nk);
      const leftTxt = d.hoursLeft < 24 ? `${Math.round(d.hoursLeft)} 小时` : `${Math.ceil(d.hoursLeft / 24)} 天`;
      new Notification({ icon: appIcon, title: d.label + '提醒', body: `${d.name}\n${d.label}：${d.time}（还剩 ${leftTxt}）` }).show();
    }
    for (const pb of postbid) {
      if (pb.daysLeft > remindDays) continue;
      const nk = `${dayKey}|pb|${pb.projectId}|${pb.label}|${pb.dueDate}`;
      if (sentNotifKeys.has(nk)) continue;
      sentNotifKeys.add(nk);
      const leftTxt = pb.daysLeft < 0 ? `已逾期 ${-pb.daysLeft} 天` : (pb.daysLeft === 0 ? '今天到期' : `还剩 ${pb.daysLeft} 天`);
      new Notification({ icon: appIcon, title: pb.label + '提醒', body: `${pb.name}\n截止日期：${pb.dueDate}（${leftTxt}）` }).show();
    }
  }

  function remindExpiry(now = nowFn()) {
    try {
      if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) return;
      const sum = expiryData(now);
      const c = sum.counts;
      const due = sum.monthly.filter(m => m.status === 'due').length;
      const parts = [];
      if (c.expired) parts.push(`${c.expired} 份已过期`);
      if (c.d30) parts.push(`${c.d30} 份30天内到期`);
      if (due) parts.push(`${due} 项月更文件待更新`);
      if (parts.length) new Notification({ icon: appIcon, title: '证件与资料提醒', body: parts.join('，') + '\n打开「到期与月更」查看' }).show();
    } catch (e) {
      console.error('remindExpiry', e);
    }
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1360, height: 860, minWidth: 1100, minHeight: 700,
      title: '标序 · BidSequence',
      icon: appIcon,
      backgroundColor: '#f4f6fa',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    if (Menu) Menu.setApplicationMenu(null);
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    if (process.env.BW_SMOKE) {
      win.webContents.on('console-message', (e, level, msg) => console.log('[renderer]', msg));
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        try {
          const code = fs.readFileSync(process.env.BW_SMOKE, 'utf8');
          const r = await win.webContents.executeJavaScript(code);
          console.log('SMOKE RESULT', JSON.stringify(r));
          if (process.env.BW_SHOTS) {
            for (const [pg, st] of (process.env.BW_SHOT_PAGES ? process.env.BW_SHOT_PAGES.split(',').map(x => [x, '']) : [['project', 's1']])) {
              await win.webContents.executeJavaScript(`window.__bw.go('${pg}');${st ? `window.__bw.step('${st}')` : ''}`);
              await new Promise(r2 => setTimeout(r2, 1200));
              const img = await win.webContents.capturePage();
              fs.writeFileSync(path.join(process.env.BW_SHOTS, `${pg}-${st || ''}.png`), img.toPNG());
            }
          }
        } catch (e) { console.log('SMOKE ERROR', e.message); }
        app.quit();
      }, 1500));
    }
    win.webContents.on('before-input-event', (e, input) => {
      if (input.key === 'F12') win.webContents.toggleDevTools();
    });
    return win;
  }

  // ---------- OCR 与 PDF/HTML 渲染 ----------
  async function getOcr() {
    if (!ocrWorker) {
      const T = require('tesseract.js');
      const nm = path.join(__dirname, 'node_modules');
      const cache = path.join(getUserDataDir(), 'ocr-cache');
      fs.mkdirSync(cache, { recursive: true });
      const td = path.join(cache, 'chi_sim.traineddata');
      if (!fs.existsSync(td) || fs.statSync(td).size < 1e6) {
        fs.writeFileSync(td, zlib.gunzipSync(fs.readFileSync(path.join(nm, '@tesseract.js-data', 'chi_sim', '4.0.0_best_int', 'chi_sim.traineddata.gz'))));
      }
      ocrWorker = await T.createWorker('chi_sim', 1, { corePath: path.join(nm, 'tesseract.js-core'), cachePath: cache });
    }
    return ocrWorker;
  }

  async function ocrBuffer(buf) {
    if (deps.ocrBufferFn) return deps.ocrBufferFn(buf);
    let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (nativeImage) {
      let img = nativeImage.createFromBuffer(b);
      if (!img.isEmpty()) {
        const sz = img.getSize();
        if (sz.width > 2400) img = img.resize({ width: 2400 });
        b = img.toPNG();
      }
    }
    const w = await getOcr();
    const r = await w.recognize(b);
    return (r && r.data && r.data.text) || '';
  }

  async function renderPdfPagesToImages(pdfPath, { maxPages = 1e9, maxDim = 1800 } = {}) {
    if (deps.pdfToImagesFn) return deps.pdfToImagesFn(pdfPath, { maxPages, maxDim });
    if (!BrowserWindow) throw new Error('当前环境不支持 PDF 页面渲染');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-pdfimg-'));
    const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true, webSecurity: false } });
    try {
      const localPdf = path.join(tmp, 'doc.pdf');
      fs.copyFileSync(pdfPath, localPdf);
      const pdfjsUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.mjs')).href;
      const workerUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.mjs')).href;
      const cmapUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'cmaps') + path.sep).href;
      const fontUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep).href;
      const html = `<!doctype html><meta charset="utf-8"><canvas id="c"></canvas>
<script type="module">
import * as pdfjs from ${JSON.stringify(pdfjsUrl)};
pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(workerUrl)};
window.__renderPages = async (maxPages, maxDim) => {
  const doc = await pdfjs.getDocument({
    url: './doc.pdf',
    cMapUrl: ${JSON.stringify(cmapUrl)},
    cMapPacked: true,
    standardFontDataUrl: ${JSON.stringify(fontUrl)},
    useSystemFonts: true,
    isEvalSupported: false,
  }).promise;
  const totalPages = doc.numPages;
  const limit = Math.min(totalPages, maxPages || totalPages);
  const images = [];
  for (let i = 1; i <= limit; i++) {
    const page = await doc.getPage(i);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(2.2, (maxDim || 1800) / Math.max(vp0.width, vp0.height));
    const vp = page.getViewport({ scale });
    const c = document.getElementById('c');
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    images.push(c.toDataURL('image/png'));
  }
  await doc.destroy();
  return { totalPages, images };
};
</script>`;
      const hp = path.join(tmp, 'render.html');
      fs.writeFileSync(hp, html, 'utf8');
      await w.loadFile(hp);
      const res = await w.webContents.executeJavaScript(`window.__renderPages(${JSON.stringify(maxPages)}, ${JSON.stringify(maxDim)})`);
      const images = (res.images || []).map(du => Buffer.from(du.split(',')[1], 'base64'));
      return { totalPages: res.totalPages || images.length, truncated: (res.totalPages || 0) > images.length, images };
    } finally {
      try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function ocrPdfFile(pdfPath, { maxPages = OCR_MAX_PAGES } = {}) {
    if (deps.ocrPdfFn) return deps.ocrPdfFn(pdfPath, { maxPages });
    let rendered;
    try {
      rendered = await renderPdfPagesToImages(pdfPath, { maxPages, maxDim: 1800 });
    } catch (e) {
      return { text: '', pageTexts: [], totalPages: 0, processedPages: 0, truncated: false, skippedReason: e.message };
    }
    const pageTexts = [];
    for (const img of rendered.images || []) {
      pageTexts.push(await ocrBuffer(img));
    }
    return {
      text: pageTexts.join('\n'),
      pageTexts,
      totalPages: rendered.totalPages || pageTexts.length,
      processedPages: pageTexts.length,
      truncated: Boolean(rendered.truncated),
    };
  }

  async function htmlToPdf(html, dest) {
    if (deps.renderHtmlToPdfFn) return deps.renderHtmlToPdfFn(html, dest);
    if (!BrowserWindow) throw new Error('当前环境不支持内置 HTML 转 PDF');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-h-'));
    const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    try {
      const hp = path.join(tmp, 'i.html');
      fs.writeFileSync(hp, html, 'utf8');
      await w.loadFile(hp);
      await w.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.complete?1:new Promise(r=>{i.onload=i.onerror=r})))');
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', margins: { marginType: 'custom', top: 1, bottom: 1, left: 1.25, right: 1.25 }, printBackground: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, pdf);
    } finally {
      try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function docToPdfInternal(files) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-pdfout-'));
    approvePath(tmp, true);
    const tasks = (files || []).map((f, i) => ({ src: f, dst: path.join(tmp, `${i}.pdf`), fmt: 'pdf' }));
    const r = await officeApi.convert(tasks);
    const ok = new Set((r.results || []).filter(x => x.ok).map(x => path.resolve(x.dst)));
    const out = [];
    for (const t of tasks) {
      if (ok.has(path.resolve(t.dst)) && fs.existsSync(t.dst)) {
        approvePath(t.dst);
        out.push({ src: t.src, pdf: t.dst, method: r.app || 'office' });
        continue;
      }
      try {
        const mammoth = require('mammoth');
        const html = (await mammoth.convertToHtml({ path: t.src })).value;
        await htmlToPdf(
          `<!doctype html><meta charset="utf-8"><style>body{font-family:"SimSun","宋体",serif;font-size:15pt;line-height:1.75}h1,h2,p:first-child{text-align:center;font-weight:bold;font-size:20pt;text-indent:0}p{margin:0 0 .3em;text-indent:2em}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:4px}img{max-width:100%;height:auto}</style>${html}`,
          t.dst
        );
        approvePath(t.dst);
        out.push({ src: t.src, pdf: t.dst, method: 'builtin' });
      } catch (e) {
        out.push({ src: t.src, error: e.message });
      }
    }
    return { results: out, officeError: r.ok ? null : r.error };
  }

  function normalizeImageBuffer(u) {
    if (Buffer.isBuffer(u)) return u;
    if (u instanceof Uint8Array || Array.isArray(u)) return Buffer.from(u);
    if (typeof u === 'string') {
      if (u.startsWith('data:')) {
        const idx = u.indexOf('base64,');
        if (idx >= 0) return Buffer.from(u.slice(idx + 7), 'base64');
      }
      if (fs.existsSync(u)) return fs.readFileSync(u);
    }
    return Buffer.from(u || []);
  }

  async function reencodeImagesToJpeg(bufs, maxDim, quality) {
    if (deps.compressImagesFn) return deps.compressImagesFn(bufs, { maxDim, quality });
    const out = [];
    const needCanvasIdx = [];
    for (let i = 0; i < bufs.length; i++) {
      const b = bufs[i];
      if (nativeImage) {
        let img = nativeImage.createFromBuffer(b);
        if (!img.isEmpty()) {
          const sz = img.getSize();
          if (maxDim && Math.max(sz.width, sz.height) > maxDim) {
            img = sz.width >= sz.height ? img.resize({ width: maxDim }) : img.resize({ height: maxDim });
          }
          out[i] = img.toJPEG(quality);
          continue;
        }
      }
      out[i] = b;
      needCanvasIdx.push(i);
    }

    if (needCanvasIdx.length && BrowserWindow) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-imgc-'));
      const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
      try {
        const names = needCanvasIdx.map(idx => {
          const fmt = detectImageFormat(bufs[idx]);
          const n = `c${idx}${fmt.ext}`;
          fs.writeFileSync(path.join(tmp, n), bufs[idx]);
          return { idx, name: n };
        });
        const html = `<!doctype html><meta charset="utf-8">
<script>
window.__reencode = async (items, maxDim, q) => {
  const res = [];
  for (const it of items) {
    const im = new Image();
    await new Promise((ok, bad) => { im.onload = ok; im.onerror = bad; im.src = it.name; });
    const scale = maxDim && Math.max(im.naturalWidth, im.naturalHeight) > maxDim
      ? maxDim / Math.max(im.naturalWidth, im.naturalHeight)
      : 1;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.naturalWidth * scale));
    c.height = Math.max(1, Math.round(im.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(im, 0, 0, c.width, c.height);
    res.push({ idx: it.idx, dataUrl: c.toDataURL('image/jpeg', q / 100) });
  }
  return res;
};
</script>`;
        const hp = path.join(tmp, 'c.html');
        fs.writeFileSync(hp, html, 'utf8');
        await w.loadFile(hp);
        const converted = await w.webContents.executeJavaScript(`window.__reencode(${JSON.stringify(names)}, ${JSON.stringify(maxDim)}, ${JSON.stringify(quality)})`);
        for (const c of converted) out[c.idx] = Buffer.from(c.dataUrl.split(',')[1], 'base64');
      } catch {
        // 保留原 buffer
      } finally {
        try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    return out;
  }

  async function renderImagesToPdfBuffer(bufs) {
    if (deps.renderImagesToPdfFn) return deps.renderImagesToPdfFn(bufs);
    if (!BrowserWindow) throw new Error('当前环境不支持图片生成 PDF');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-pdf-'));
    const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    try {
      const names = bufs.map((buf, i) => {
        const { ext } = detectImageFormat(buf);
        const n = `p${i}${ext}`;
        fs.writeFileSync(path.join(tmp, n), buf);
        return n;
      });
      const html = `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:0}html,body{margin:0;padding:0}
.p{width:210mm;height:296.5mm;display:flex;align-items:center;justify-content:center;page-break-after:always;overflow:hidden}
.p:last-child{page-break-after:auto}img{max-width:198mm;max-height:284mm;object-fit:contain}</style>
${names.map(n => `<div class="p"><img src="${n}"></div>`).join('')}`;
      const hp = path.join(tmp, 'index.html');
      fs.writeFileSync(hp, html);
      await w.loadFile(hp);
      await w.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.complete?1:new Promise(r=>{i.onload=i.onerror=r})))');
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', margins: { marginType: 'none' }, printBackground: true, preferCSSPageSize: true });
      return Buffer.from(pdf);
    } finally {
      try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function fromImagesInfoInternal(images, outPath, opts = {}) {
    if (!outPath) throw new Error('缺少输出 PDF 路径 outPath');
    const bufs = (images || []).map(normalizeImageBuffer).filter(b => b.length > 0);
    if (!bufs.length) throw new Error('没有可转换的图片');

    const maxSizeMB = opts && Number(opts.maxSizeMB);
    const targetBytes = Number.isFinite(maxSizeMB) && maxSizeMB > 0 ? Math.floor(maxSizeMB * 1024 * 1024) : 0;

    let bestPdf = await renderImagesToPdfBuffer(bufs);
    let compressed = false;

    if (targetBytes > 0 && bestPdf.length > targetBytes) {
      compressed = true;
      const presets = [
        { maxDim: 2000, quality: 78 },
        { maxDim: 1600, quality: 65 },
        { maxDim: 1200, quality: 52 },
        { maxDim: 960, quality: 40 },
        { maxDim: 760, quality: 28 },
        { maxDim: 600, quality: 20 },
      ];
      const ratio = bestPdf.length / targetBytes;
      let startIdx = ratio > 4 ? 2 : ratio > 2 ? 1 : 0;
      for (let i = startIdx; i < presets.length; i++) {
        const { maxDim, quality } = presets[i];
        const nextBufs = await reencodeImagesToJpeg(bufs, maxDim, quality);
        const candidate = await renderImagesToPdfBuffer(nextBufs);
        if (candidate.length < bestPdf.length) bestPdf = candidate;
        if (candidate.length <= targetBytes) break;
      }
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, bestPdf);
    approvePath(outPath);
    return {
      path: outPath,
      sizeBytes: bestPdf.length,
      compressed,
      pages: bufs.length,
    };
  }

  // ---------- IPC 注册 Helper ----------
  const h = (name, fn) => {
    handlers.set(name, fn);
    if (ipcMain && typeof ipcMain.handle === 'function') {
      ipcMain.handle(name, async (e, ...args) => {
        try { return { ok: true, data: await fn(...args) }; }
        catch (err) { console.error(name, err); return { ok: false, error: friendlyErr(err) }; }
      });
    }
  };

  // ---------- 基础 ----------
  h('app:init', () => ({
    biaoxunCount: ((data.biaoxun || {}).items || []).length,
    settings: data.settings,
    company: data.company,
    customFields: data.customFields,
    projects: data.projects,
    categories: data.categories,
    techSnippets: data.techSnippets || [],
    fieldKeys: FIELD_DEFS.map(f => f.key),
    version: getAppVersion(),
  }));
  h('app:reminders', () => computeReminders(nowFn()));
  h('settings:save', s => { data.settings = { ...data.settings, ...s }; ensureDirs(); save(); return data.settings; });
  h('company:save', c => { data.company = c; save(); return true; });
  h('custom:save', c => { data.customFields = c; save(); return true; });

  h('dialog:files', async opts => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: opts && opts.filters });
    if (r.canceled) return [];
    for (const fp of r.filePaths || []) approvePath(fp);
    return r.filePaths;
  });
  h('dialog:dir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    approvePath(r.filePaths[0], true);
    return r.filePaths[0];
  });
  h('dialog:save', async opts => {
    const r = await dialog.showSaveDialog(win, opts);
    if (r.canceled || !r.filePath) return null;
    approvePath(r.filePath);
    return r.filePath;
  });
  h('shell:open', p => shell.openPath(assertAllowedPath(p)));
  h('shell:show', p => shell.showItemInFolder(assertAllowedPath(p)));
  h('file:read', p => fs.readFileSync(assertAllowedPath(p)));
  h('rmb:upper', n => rmbUpper(n));

  // ---------- 招标文件解析 ----------
  const jxCache = () => path.join(getUserDataDir(), 'jx-cache');
  async function textOf(files, warnings) {
    const out = [];
    for (const f of files) {
      const t = await extractText(f);
      if (t.needsOcr && /\.pdf$/i.test(f)) {
        try {
          const ocrRes = await ocrPdfFile(f, { maxPages: OCR_MAX_PAGES });
          if (ocrRes && ocrRes.text && ocrRes.text.replace(/\s/g, '').length > t.text.replace(/\s/g, '').length) {
            t.text = ocrRes.text;
            t.pageTexts = ocrRes.pageTexts || [ocrRes.text];
            t.ocrApplied = true;
            t.warn = [];
            if (ocrRes.truncated) {
              t.warn.push(`扫描件共 ${ocrRes.totalPages} 页，已自动离线 OCR 识别前 ${ocrRes.processedPages} 页（其余页面未识别，请核对原文）`);
            } else {
              t.warn.push(`扫描件已自动离线 OCR 识别全部 ${ocrRes.processedPages} 页（可能存在少量识别误差，请核对关键信息）`);
            }
          } else if (ocrRes && ocrRes.skippedReason) {
            t.warn = [`这个PDF几乎读不出文字，自动 OCR 跳过（${ocrRes.skippedReason}）。请使用可复制版PDF或手动OCR后再导入。`];
          }
        } catch (err) {
          t.warn = [`这个PDF几乎读不出文字，自动 OCR 失败（${err.message}）。请使用可复制版PDF或手动OCR后再导入。`];
        }
      }
      out.push(t);
      warnings.push(...(t.warn || []).map(w => t.name + '：' + w));
    }
    return out;
  }

  const bxNorm = s => String(s || '').replace(/[\s（）()【】\[\]“”"'、，,。.\-—_:：]/g, '').replace(/重点|二次|第[一二三四五六七八九十\d]+次|招标公告|施工招标|施工/g, '');
  function bigramDice(a, b) {
    const g = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const A = g(a), B = g(b); let inter = 0; for (const [k, v] of A) inter += Math.min(v, B.get(k) || 0);
    return (2 * inter) / Math.max(1, (a.length - 1) + (b.length - 1));
  }
  function matchBiaoxun(name) {
    const items = (data.biaoxun && data.biaoxun.items) || [];
    const n = bxNorm(name); if (!n || !items.length) return null;
    let best = null, score = 0;
    for (const it of items) {
      const m = bxNorm(it.name); if (!m) continue;
      let sc = m === n ? 1 : (m.includes(n) || n.includes(m)) ? 0.92 * Math.min(m.length, n.length) / Math.max(m.length, n.length) + 0.08 : bigramDice(m, n);
      if (it.marked) sc += 0.03;
      if (sc > score) { score = sc; best = it; }
    }
    return score >= 0.6 ? { ...best, score: Math.round(score * 100) } : null;
  }

  h('req:extract', async ({ tenderFiles, clarFiles }) => {
    const warnings = [];
    const all = [...(tenderFiles || []), ...(clarFiles || [])];
    const jxs = all.filter(JX.isJx).map(f => JX.unpackJx(f, jxCache()));
    const jxzf = jxs.filter(j => j.kind === '招标').sort((a, b) => a.meta.生成时间.localeCompare(b.meta.生成时间));
    const jxcf = jxs.filter(j => j.kind === '答疑').sort((a, b) => a.meta.生成时间.localeCompare(b.meta.生成时间));
    const plainTender = (tenderFiles || []).filter(f => !JX.isJx(f));
    const plainClar = (clarFiles || []).filter(f => !JX.isJx(f));

    let baseTexts = await textOf([...jxzf.flatMap(j => j.mainPdfs), ...plainTender], warnings);
    let usedCfAsBase = false;
    if (!baseTexts.length && jxcf.length) { baseTexts = await textOf(jxcf[jxcf.length - 1].mainPdfs, warnings); usedCfAsBase = true; }
    const fullText = baseTexts.map(t => t.text).join('\n');
    let res = extractRequirements(fullText);

    const clars = [];
    let latestCfMainText = '';
    for (const j of jxcf) {
      if (!usedCfAsBase && j.mainPdfs.length) {
        const t = (await textOf(j.mainPdfs, warnings)).map(x => x.text).join('\n');
        latestCfMainText = t;
        const nr = extractRequirements(t);
        for (const [k, v] of Object.entries(nr.fields)) {
          if (v.inferred) continue;
          const old = res.fields[k];
          const ov = old ? (old.iso || old.value) : ''; const nv = v.iso || v.value;
          if (ov.replace(/\s/g, '') !== nv.replace(/\s/g, '')) res.fields[k] = { ...v, clarified: true, from: j.sourceName, old: ov };
        }
        for (const [k, arr] of Object.entries(nr.sections)) if (arr.length) res.sections[k] = arr;
      }
      clars.push(...await textOf(j.notePdfs, warnings));
    }
    clars.push(...await textOf(plainClar, warnings));
    res = applyClarifications(res, clars);

    const latest = jxcf[jxcf.length - 1] || jxzf[jxzf.length - 1];
    if (latest && latest.proj) {
      const pj = latest.proj; const src = '招标文件数据（' + latest.sourceName + '）';
      const set = (k, v) => { if (v && (!res.fields[k] || !res.fields[k].clarified)) res.fields[k] = { ...(res.fields[k] || {}), value: v, source: src }; };
      set('项目名称', pj.XiangMuMC || latest.meta.标段名称);
      if (pj.BiaoDuanMC && pj.BiaoDuanMC !== pj.XiangMuMC) set('标段', pj.BiaoDuanMC);
      set('标段编号', pj.BiaoDuanBM || latest.meta.标段编号);
      set('招标人', pj.JianSheDW);
      set('招标代理', pj.ZhaoBiaoDL);
      if (latest.pbbfName) set('评标办法', latest.pbbfName);
      const rv = latest.reviews.map(r => `【${JX.PS_TYPE[r.type] || '评审'}】${r.name}：${r.std || '—'}`);
      res.sections = {
        '评审标准（招标文件数据）': rv,
        ...res.sections,
        '★实质性/否决条款': [...latest.fbtk.map(x => '★否决：' + x), ...(res.sections['★实质性/否决条款'] || [])],
        '投标文件组成': latest.catalog.filter(n => n.kind !== 'group' || /^\d+$/.test(n.no)).map(n => `${n.no} ${n.name}${n.needSign ? '（需签章）' : ''}`),
      };
      res.missing = (res.missing || []).filter(k => !res.fields[k]);
    }

    // 要点速览：以最新正文 + 全部答疑说明/纯文件澄清合并（澄清文本置前优先）
    const baseExText = (!usedCfAsBase && latestCfMainText) ? latestCfMainText : fullText;
    const exText = mergeClarText(baseExText, clars);
    const ex = extractExtras(exText);
    if (latest) {
      for (const a of latest.attachments || []) {
        const n = path.basename(a).replace(/\.[^.]+$/, '');
        if (/承诺/.test(n) && !/公平竞争审查|招标人|第一责任人/.test(n) && !ex.commitments.some(c => c.replace(/[^\u4e00-\u9fa5]/g, '').includes(n.replace(/^吉安市落实吉薪即付|^招标文件/, '').replace(/[^\u4e00-\u9fa5]/g, '').slice(0, 6)))) {
          ex.commitments.push(n + '（附件）');
        }
      }
    }
    if (ex.fields['保证金截止']) {
      const d = ex.fields['保证金截止']; delete ex.fields['保证金截止'];
      if (!res.fields['保证金截止'] || !res.fields['保证金截止'].clarified) {
        const dl = res.fields['投标截止时间'] || res.fields['开标时间'];
        const dlStr = dl && (dl.iso || dl.value);
        let val = '';
        if (d.abs) val = d.abs;
        else if (dlStr && /\d{4}-\d{2}-\d{2}/.test(dlStr)) {
          const t = new Date(dlStr.replace(' ', 'T'));
          if (d.same) val = dlStr + '（同投标截止）';
          else {
            let n = d.relDays;
            while (n > 0) { t.setDate(t.getDate() - 1); if (!d.workday || (t.getDay() !== 0 && t.getDay() !== 6)) n--; }
            val = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(d.hour).padStart(2, '0')}:${String(d.min).padStart(2, '0')}`;
          }
        }
        if (val) res.fields['保证金截止'] = { value: val, iso: val.slice(0, 16), source: (ex.sources && ex.sources['保证金截止']) || '' };
      }
    }
    for (const [k, v] of Object.entries(ex.fields)) {
      if (!res.fields[k]) res.fields[k] = { value: v, source: (ex.sources && ex.sources[k]) || v };
    }
    ex.special = extractSpecial(exText);
    res.extras = ex;
    res.naming = NAMING.detectNaming(exText, { 项目名称: res.fields['项目名称'] && res.fields['项目名称'].value, 招标人: res.fields['招标人'] && res.fields['招标人'].value });

    const pn = res.fields['项目名称'] && res.fields['项目名称'].value;
    const bx = matchBiaoxun(pn);
    if (bx) {
      res.bxMatch = bx;
      res.naming = { ...res.naming, insurance: bx.insurance || res.naming.insurance, type: bx.type || res.naming.type, county: res.naming.county || bx.county, town: res.naming.town || bx.town, fromBiaoxun: true };
      if (!res.fields['开标时间'] && bx.date) res.fields['开标时间'] = { value: `${bx.date} ${bx.time || '09:00'}`, iso: `${bx.date} ${bx.time || '09:00'}`, source: '标讯表' };
    }
    res.commitBook = CB.extractCommitBook(exText, { 工期: res.fields['工期'] && res.fields['工期'].value, 质量标准: res.fields['质量标准'] && res.fields['质量标准'].value });
    res.sourceFiles = [...jxcf.slice().reverse().flatMap(j => [...j.mainPdfs, ...j.notePdfs]), ...jxzf.slice().reverse().flatMap(j => j.mainPdfs), ...plainTender, ...plainClar];
    if (ex.commitments.length) res.sections = { '要交的承诺': ex.commitments, ...res.sections };
    const latestListPdfs = latest && latest.listPdfs && latest.listPdfs.length
      ? latest.listPdfs
      : ((jxzf.slice().reverse().find(j => j.listPdfs && j.listPdfs.length) || {}).listPdfs || []);
    res.jx = jxs.length ? {
      packages: jxs.map(j => ({ kind: j.kind, source: j.source, sourceName: j.sourceName, dir: j.dir, meta: j.meta, files: j.files })),
      catalog: latest ? latest.catalog : [],
      attachments: latest ? (latest.attachments || []) : [],
      listPdfs: latestListPdfs,
      reviews: latest ? (latest.reviews || []) : [],
    } : null;
    res.warnings = warnings;
    res.textLength = fullText.length;
    res.clarText = clars.map(c => c.text).join('\n').slice(0, 50000);
    res.preview = fullText.slice(0, 250000);
    return res;
  });

  // 可选：AI 深度提取（超 60k 字符时分段优先提取并合并结果）
  h('ai:extract', async ({ text, clarText }) => {
    const ai = data.settings.ai || {};
    if (!ai.enabled || !ai.apiKey) throw new Error('未启用AI：请在「设置」里填写接口地址和密钥');
    const url = ai.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const chunks = splitTextIntoPriorityChunks(text || '', 48000, 4);
    const clarPart = (clarText || '').slice(0, 20000);

    const callChunk = async (chunkText, idx, total) => {
      const prompt = `你是资深招投标专员。阅读下面的招标文件${total > 1 ? `（第 ${idx + 1}/${total} 分段）` : ''}（及澄清文件，澄清内容优先于原文），输出JSON，不要输出其它文字：
{"fields":{"项目名称":"","项目编号":"","标段":"","招标人":"","招标代理":"","项目地点":"","最高限价":"","投标保证金":"","工期":"","质量标准":"","投标截止时间":"YYYY-MM-DD HH:mm","开标时间":"YYYY-MM-DD HH:mm","开标地点":""},
"sections":{"资格要求":[],"★实质性/否决条款":[],"评分办法":[],"投标文件组成":[],"递交与密封要求":[],"业绩/人员/证书要求":[]},
"changes":["澄清文件改了什么，一条一句"]}
每条要求尽量引用原文、简洁；找不到填空字符串。
【招标文件】
${chunkText}
【澄清文件】
${idx === 0 ? clarPart : clarPart.slice(0, 4000)}`;
      const resp = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ai.apiKey },
        body: JSON.stringify({ model: ai.model, temperature: 0.1, messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' } }),
        signal: AbortSignal.timeout(180000),
      });
      if (!resp.ok) throw new Error('AI接口返回 ' + resp.status + '：' + (await resp.text()).slice(0, 200));
      const j = await resp.json();
      const content = j.choices[0].message.content.replace(/^```(json)?|```$/g, '').trim();
      return JSON.parse(content);
    };

    if (chunks.length === 1) return callChunk(chunks[0], 0, 1);
    const partials = [];
    for (let i = 0; i < chunks.length; i++) {
      partials.push(await callChunk(chunks[i], i, chunks.length));
    }
    return mergeAiExtractions(partials);
  });

  // ---------- 项目 ----------
  h('project:save', p => {
    if (!p.id) { p.id = Date.now().toString(36); p.createdAt = new Date().toISOString(); }
    p.updatedAt = new Date().toISOString();
    if (p.folder) approvePath(p.folder, true);
    if (p.dir) approvePath(p.dir, true);
    const i = data.projects.findIndex(x => x.id === p.id);
    if (i >= 0) data.projects[i] = p; else data.projects.unshift(p);
    save();
    return p;
  });
  h('project:delete', id => { data.projects = data.projects.filter(p => p.id !== id); save(); return true; });

  // ---------- 文件夹 ----------
  h('folder:preview', ({ fields, date }) => W.folderName(data.settings.nameFormat, fields || {}, date));
  h('folder:create', async ({ project, name }) => {
    const s = data.settings;
    const dir = W.createProjectFolder(s.projectRoot, W.sanitizeName(name), s.subfolders);
    approvePath(dir, true);
    const copied = [];
    if (project.tenderFiles && project.tenderFiles.length) copied.push(...W.copyInto(project.tenderFiles, path.join(dir, W.sanitizeName(s.tenderSub || ''))));
    if (project.clarFiles && project.clarFiles.length) copied.push(...W.copyInto(project.clarFiles, path.join(dir, W.sanitizeName(s.clarSub || ''))));
    if (project.jx && project.jx.packages) {
      for (const pk of project.jx.packages) {
        const sub = pk.kind === '答疑' ? s.clarSub : s.tenderSub;
        const dest = path.join(dir, W.sanitizeName(sub || ''), W.sanitizeName(pk.sourceName.replace(/\.[^.]+$/, '')) + '（解包）');
        copied.push(...W.copyInto(pk.files.filter(f => !/PBZB\.xml|PBBF\.json|\.jxztbs$/i.test(f)), dest));
      }
    }
    if (project.fieldsMeta || project.sections) {
      await W.exportRequirements(path.join(dir, '招标要求核对清单.xlsx'), { fields: project.fieldsMeta || {}, sections: project.sections || {}, changes: project.changes || [] });
    }
    return { dir, copied };
  });
  h('folder:batch', ({ names, date }) => {
    const s = data.settings; const out = [];
    for (const n of names) {
      const name = W.folderName(s.nameFormat, { 项目名称: n }, date);
      const dir = W.createProjectFolder(s.projectRoot, name, s.subfolders);
      approvePath(dir, true);
      out.push(dir);
    }
    return out;
  });
  h('bid:readPrice', async f => { const t = await extractText(f); return readBidPrice(t.text); });

  // ---------- 新点目录：逐节点生成文件 ----------
  const nodeKey = s => String(s || '').replace(/\.[^.]+$/, '').replace(/^[\d.\s、_-]+/, '').replace(/[（(].*?[)）]/g, '').replace(/\s/g, '');
  h('jx:build', async ({ project, values, outDir, exportPdf, useLibraryTemplates, scanAll, buildScans, scanPicks, maxSizeMB }) => {
    fs.mkdirSync(outDir, { recursive: true });
    approvePath(outDir, true);
    const jx = (project && project.jx) || {};
    const userTpls = useLibraryTemplates === false ? [] : walkFiles(data.settings.templateDir, ['.docx', '.doc', '.html', '.htm']);
    const findUserTpl = name => { const k = nodeKey(name); return k ? userTpls.find(t => nodeKey(path.basename(t.path)) === k) : null; };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-jx-'));
    const jobs = [];
    for (const n of (jx.catalog || []).filter(n => n.kind === 'template')) {
      const u = findUserTpl(n.name);
      jobs.push({ title: `${n.no} ${W.sanitizeName(n.name)}`, src: u ? u.path : n.tpl, from: u ? '模板库：' + u.rel : '招标文件自带模板', node: n.no });
    }
    for (const a of jx.attachments || []) {
      jobs.push({ title: '附件-' + W.sanitizeName(path.basename(a).replace(/\.[^.]+$/, '')), src: a, from: '招标附件', attach: true });
    }
    const conv = [];
    for (const j of jobs) {
      const ext = path.extname(j.src).toLowerCase();
      j.ext = ext;
      if (['.doc', '.html', '.htm'].includes(ext)) { j.conv = path.join(tmp, `${conv.length}.docx`); conv.push({ src: j.src, dst: j.conv, fmt: 'docx' }); }
    }
    let convRes = { ok: true, results: [] };
    if (conv.length) convRes = await officeApi.convert(conv);
    const convOk = new Set((convRes.results || []).filter(r => r.ok).map(r => r.dst));
    const results = [];
    for (const j of jobs) {
      try {
        if (j.ext === '.pdf') {
          const d = path.join(outDir, j.title + '.pdf');
          fs.copyFileSync(j.src, d);
          results.push({ ...j, dest: d, note: 'PDF原件，需打印签字盖章后扫描' });
          continue;
        }
        let src = j.src;
        if (j.conv) {
          if (!convOk.has(j.conv)) {
            const origExt = j.ext || path.extname(j.src) || '.doc';
            const d = path.join(outDir, j.title + origExt);
            fs.copyFileSync(j.src, d);
            results.push({
              ...j,
              dest: d,
              note: convRes.error === 'NO_OFFICE' || convRes.error === 'NOT_WINDOWS'
                ? '本机没检测到 Word/WPS，未自动填写，已原样放出，请手动填写'
                : '自动转换失败，已原样放出，请手动填写',
            });
            continue;
          }
          src = j.conv;
        }
        if (path.extname(src).toLowerCase() !== '.docx') {
          const d = path.join(outDir, j.title + path.extname(src));
          fs.copyFileSync(src, d);
          results.push({ ...j, dest: d });
          continue;
        }
        const d = path.join(outDir, j.title + '.docx');
        const r = await fillTemplate(src, d, values);
        results.push({ ...j, dest: d, filled: r.filled, unfilled: r.unfilled });
      } catch (e) {
        results.push({ ...j, error: e.message });
      }
    }
    if (exportPdf) {
      const docs = results.filter(r => r.dest && /\.docx$/i.test(r.dest));
      const pr = await officeApi.convert(docs.map(r => ({ src: r.dest, dst: r.dest.replace(/\.docx$/i, '.pdf'), fmt: 'pdf' })));
      const okSet = new Set((pr.results || []).filter(x => x.ok).map(x => x.dst));
      for (const r of docs) r.pdf = okSet.has(r.dest.replace(/\.docx$/i, '.pdf')) ? r.dest.replace(/\.docx$/i, '.pdf') : null;
      if (!pr.ok) results.pdfError = pr.error;
    }

    const scanResults = [];
    if (scanAll || buildScans || scanPicks) {
      const allItems = libItemsAll(true, project);
      const byId = Object.fromEntries(allItems.map(i => [i.id, i]));
      const picks = scanPicks || (project && project.jxPicks) || {};
      const scanNodes = (jx.catalog || []).filter(n => n.kind === 'scan');
      for (const n of scanNodes) {
        const title = `${n.no} ${W.sanitizeName(n.name)}`;
        const ids = (picks[n.no] || []).filter(id => byId[id]);
        if (!ids.length) {
          scanResults.push({ title, empty: true, kind: 'scan' });
          continue;
        }
        const imgs = [];
        const notes = [];
        try {
          for (const id of ids) {
            for (const f of (byId[id].files || [])) {
              if (!f || !fs.existsSync(f)) { notes.push(`缺少文件：${path.basename(f || id)}`); continue; }
              const ext = path.extname(f).toLowerCase();
              if (['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp'].includes(ext)) {
                imgs.push(fs.readFileSync(f));
              } else if (['.docx', '.doc', '.wps'].includes(ext)) {
                const convPdf = await docToPdfInternal([f]);
                const first = convPdf.results && convPdf.results[0];
                if (!first || first.error || !first.pdf) {
                  notes.push(`${path.basename(f)} 转换PDF失败：${(first && first.error) || '未知错误'}`);
                  continue;
                }
                try {
                  const rendered = await renderPdfPagesToImages(first.pdf);
                  imgs.push(...rendered.images);
                } finally {
                  try { fs.rmSync(path.dirname(first.pdf), { recursive: true, force: true }); } catch { /* ignore */ }
                }
              } else if (ext === '.pdf') {
                const rendered = await renderPdfPagesToImages(f);
                imgs.push(...rendered.images);
              } else {
                notes.push(`不支持的扫描件格式：${path.basename(f)}`);
              }
            }
          }
          if (!imgs.length) {
            scanResults.push({ title, kind: 'scan', error: notes.join('；') || '没有可用的图片或文档页' });
          } else {
            const pdfDest = path.join(outDir, title + '.pdf');
            const info = await fromImagesInfoInternal(imgs, pdfDest, { maxSizeMB });
            scanResults.push({
              title,
              kind: 'scan',
              dest: info.path,
              pages: info.pages,
              sizeBytes: info.sizeBytes,
              compressed: info.compressed,
              note: notes.length ? notes.join('；') : undefined,
            });
          }
        } catch (e) {
          scanResults.push({ title, kind: 'scan', error: e.message });
        }
      }
    }

    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    const formattedTemplates = results.map(r => ({
      title: r.title, from: r.from, dest: r.dest, pdf: r.pdf, note: r.note, error: r.error, filled: r.filled, unfilled: r.unfilled,
    }));
    return {
      results: [...formattedTemplates, ...scanResults],
      scanResults,
      office: convRes.app || null,
      officeError: convRes.ok ? null : convRes.error,
    };
  });

  // 图片 → PDF（扫描件节点）：支持 PNG/JPG/GIF/BMP/WebP + 自适应压缩到 maxSizeMB
  h('pdf:fromImages', async ({ dest, images, maxSizeMB }) => {
    const res = await fromImagesInfoInternal(images, dest, { maxSizeMB });
    return { dest: res.path, path: res.path, pages: res.pages, sizeBytes: res.sizeBytes, compressed: res.compressed };
  });

  h('pdf:fromImagesInfo', async (arg1, arg2, arg3) => {
    if (Array.isArray(arg1)) {
      return fromImagesInfoInternal(arg1, arg2, arg3 || {});
    }
    if (arg1 && typeof arg1 === 'object') {
      const images = arg1.images || [];
      const outPath = arg1.outPath || arg1.dest || arg2;
      const opts = arg1.opts || arg1;
      return fromImagesInfoInternal(images, outPath, opts);
    }
    throw new Error('缺少图片列表 images');
  });

  h('office:test', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-ot-'));
    const src = path.join(tmp, 't.html'); fs.writeFileSync(src, '<html><body><p>测试</p></body></html>', 'utf8');
    const r = await officeApi.convert([{ src, dst: path.join(tmp, 't.docx'), fmt: 'docx' }], 120000);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    return r;
  });

  // ---------- 模板套装 / 套用旧文件 ----------
  h('set:list', () => {
    const dir = data.settings.templateDir;
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => ({ name: d.name, path: path.join(dir, d.name), count: REUSE.expandSources([path.join(dir, d.name)]).length }))
      .filter(x => x.count > 0);
  });
  h('set:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择一套模板文件夹（例如上一个项目的文件夹）', properties: ['openDirectory'] });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    let dest = path.join(data.settings.templateDir, path.basename(src));
    let i = 2; while (fs.existsSync(dest)) dest = path.join(data.settings.templateDir, path.basename(src) + `(${i++})`);
    for (const f of REUSE.expandSources([src])) { const d = path.join(dest, f.rel); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(f.path, d); }
    approvePath(dest, true);
    return dest;
  });

  function knownNames() {
    const 招标人 = new Set(), 项目名称 = new Set();
    const d = data || {};
    for (const p of d.projects || []) { const f = p.fields || {}; if (f['招标人']) 招标人.add(String(f['招标人'])); if (f['项目名称']) 项目名称.add(String(f['项目名称'])); }
    for (const it of ((d.biaoxun || {}).items || [])) if (it.name) 项目名称.add(String(it.name));
    return { 招标人: [...招标人], 项目名称: [...项目名称] };
  }
  h('reuse:analyze', ({ sources }) => REUSE.analyze(sources, knownNames()));

  const REUSE_BLANK_KEYS = ['招标人', '项目名称', '项目编号', '标段', '标段编号', '投标人名称', '法定代表人', '项目地点', '投标日期'];
  h('reuse:apply', async ({ sources, destRoot, pairs, values, includeSub }) => {
    approvePath(destRoot, true);
    const files = REUSE.expandSources(sources);
    const usePairs = (pairs || []).filter(p => p.old && p.new !== undefined && p.new !== null && String(p.new) !== '' && REUSE.pairUsable(p.old, p.new))
      .sort((a, b) => b.old.length - a.old.length);
    const skipped = (pairs || []).filter(p => p.old && String(p.new ?? '') !== '' && !usePairs.includes(p)).map(p => ({ key: p.key, old: p.old, new: p.new }));
    const results = []; const oleJobs = [];
    for (const f of files) {
      const dest = path.join(destRoot, f.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        if (path.resolve(dest) !== path.resolve(f.path)) fs.copyFileSync(f.path, dest);
        if (!f.editable || (!includeSub && /[\\/]/.test(f.rel))) { results.push({ rel: f.rel, dest, copied: true }); continue; }
        if (f.kind === 'zip') {
          const r = await fillTemplate(dest, dest, values, { placeholdersOnly: true, pairs: usePairs, forceDocx: f.ext !== '.xlsx', blankKeys: f.ext !== '.xlsx' ? REUSE_BLANK_KEYS : undefined });
          results.push({ rel: f.rel, dest, filled: r.filled, unfilled: r.unfilled });
        } else if (f.kind === 'ole') {
          let text = '';
          try { const WE = require('word-extractor'); text = (await new WE().extract(dest)).getBody(); } catch { /* ignore */ }
          const ph = REUSE.placeholdersIn(text);
          const jobPairs = [
            ...usePairs.filter(p => text.replace(/\s/g, '').includes(p.old.replace(/\s/g, ''))).map(p => {
              const d = p.key === '日期' || /\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(String(p.new)) ? null : narrowDiff(p.old, String(p.new));
              if (!d) return { k: p.old, v: String(p.new), skip: DATE_KEEP.source };
              return d.left || d.right ? { k: p.old, v: String(p.new), l: d.left, r: d.right, m: d.mid } : { k: p.old, v: String(p.new) };
            }),
            ...ph.map(n => ({ k: '{{' + n + '}}', v: resolveField(n, values) })).filter(p => p.v !== null),
          ];
          const unfilled = ph.filter(n => resolveField(n, values) === null);
          if (!jobPairs.length) { results.push({ rel: f.rel, dest, filled: {}, unfilled }); continue; }
          const item = { rel: f.rel, dest, ole: true, pending: jobPairs.length, unfilled };
          results.push(item); oleJobs.push({ item, task: { src: dest, fmt: 'replace', pairs: jobPairs } });
        }
      } catch (e) { results.push({ rel: f.rel, dest, error: friendlyErr(e) }); }
    }
    let officeError = null;
    if (oleJobs.length) {
      const r = await officeApi.convert(oleJobs.map(j => j.task));
      if (!r.ok) officeError = r.error;
      const byDst = Object.fromEntries((r.results || []).map(x => [path.resolve(x.src), x]));
      for (const j of oleJobs) {
        const x = byDst[path.resolve(j.task.src)];
        if (x && x.ok) { j.item.filled = { 'Word/WPS替换': x.replaced || 0 }; }
        else j.item.error = r.ok ? ('Word/WPS 替换失败：' + ((x && x.error) || '未知')) : (r.error === 'NO_OFFICE' || r.error === 'NOT_WINDOWS' ? '老 .doc 文件需要本机 Word/WPS 才能修改，已原样复制，请手动修改' : '调用 Word/WPS 失败：' + r.error);
        delete j.item.pending;
      }
    }

    // 复查：使用 COMPLIANCE.scanDocxFullText 检查全部 OOXML 部件（含页眉/页脚/批注/脚注）
    const olds = usePairs.map(p => p.old.replace(/\s/g, ''));
    const nk = x => String(x || '').replace(/\s/g, '');
    for (const r of results) {
      if (!r.dest || r.copied || r.error) continue;
      try {
        let t = '';
        const kind = REUSE.expandSources([r.dest])[0];
        if (kind && kind.kind === 'zip' && kind.ext !== '.xlsx') {
          t = COMPLIANCE.scanDocxFullText(r.dest).text;
        } else if (kind && kind.kind === 'ole') {
          t = (await new (require('word-extractor'))().extract(r.dest)).getBody();
        } else if (kind && kind.ext === '.xlsx') {
          t = (await extractText(r.dest)).text;
        }
        const flat = t.replace(/\s/g, '');
        r.leftover = olds.filter(o => flat.includes(o));
        const ph = REUSE.placeholdersIn(t); if (ph.length) r.unfilled = ph;
        if (REUSE.isLetter(t)) {
          const miss = [];
          if (values && nk(values['招标人']) && /招标人|招标单位|采购人|建设单位|贵单位|致\s*[:：]/.test(t) && !flat.includes(nk(values['招标人']))) miss.push('招标人');
          if (values && nk(values['项目名称']) && /参加|参与|投标|中标/.test(t) && !flat.includes(nk(values['项目名称']))) miss.push('项目名称');
          if (miss.length) r.missingNew = miss;
        }
      } catch { /* ignore */ }
    }
    return { results, officeError, destRoot, skipped };
  });

  // ---------- 暗标去痕 & 合规检查 ----------
  h('compliance:cleanDarkBid', ({ srcPath, destPath, stripHeaders, stripComments, keywords }) => {
    const out = COMPLIANCE.cleanDarkBidDocx(srcPath, destPath || srcPath, { stripHeaders, stripComments, keywords });
    approvePath(out.destPath);
    return {
      destPath: out.destPath,
      removedMeta: out.removedMeta,
      strippedParts: out.strippedParts,
      remainingHits: out.remainingHits,
      ...(out.backupPath ? { backupPath: out.backupPath } : {}),
    };
  });

  h('compliance:scanResidue', ({ files, keywords }) => {
    const expanded = [];
    for (const f of files || []) {
      if (!f || !fs.existsSync(f)) continue;
      if (fs.statSync(f).isDirectory()) {
        for (const ent of REUSE.expandSources([f])) {
          if (/\.(docx|docm|txt|md)$/i.test(ent.path)) expanded.push(ent.path);
        }
      } else {
        expanded.push(f);
      }
    }
    const hits = COMPLIANCE.scanFilesForKeywords(expanded, keywords);
    return { files: hits };
  });

  h('compliance:checkConsistency', ({ projectId, project, files, keywords }) => {
    const baseProj = project || (projectId ? data.projects.find(p => p.id === projectId) : null);
    if (!baseProj) throw new Error('找不到要核对的项目');
    const proj = Array.isArray(keywords) && keywords.length
      ? { ...baseProj, residueKeywords: [...(baseProj.residueKeywords || []), ...keywords] }
      : baseProj;
    const res = COMPLIANCE.checkCrossDocConsistency(proj, files);
    const issues = [
      ...(res.mismatches || []).map(m => ({
        level: m.severity || 'red',
        field: m.field,
        expected: m.expected || '',
        found: m.found || '',
        file: m.file || '',
        detail: m.detail || '',
      })),
      ...(res.residue || []).map(r => ({
        level: 'orange',
        field: '残留关键词',
        expected: '',
        found: r.keyword || r.snippet || '',
        file: r.file || '',
        detail: r.reason || '',
      })),
    ];
    return {
      ok: res.ok,
      summary: res.summary,
      issues,
      checkedFiles: res.checkedFiles || [],
      mismatches: res.mismatches || [],
      residue: res.residue || [],
    };
  });

  // ---------- 政采与技术标辅助 & 片段库 ----------
  h('gov:smeEval', params => GOV.evaluateSme(params || {}));

  h('gov:smeDocx', async ({ params, company, project, projectId, outPath } = {}) => {
    const proj = project || (projectId ? data.projects.find(p => p.id === projectId) : null) || {};
    const comp = company || data.company || {};
    let dest = outPath;
    if (!dest) {
      const pDir = proj.folder || proj.dir;
      if (!pDir) throw new Error('缺少输出文件路径 outPath');
      dest = path.join(pDir, data.settings.filledSub || '04 商务标', '中小企业声明函.docx');
    }
    const r = await GOV.generateSmeDocx({ params: params || {}, company: comp, project: proj, outPath: dest });
    approvePath(r.outPath);
    return { path: r.outPath, ...r };
  });

  h('gov:deviationTable', async ({ projectId, project, outPath, overrides } = {}) => {
    const proj = project || (projectId ? data.projects.find(p => p.id === projectId) : null) || {};
    let dest = outPath;
    if (!dest) {
      const pDir = proj.folder || proj.dir;
      if (!pDir) throw new Error('缺少输出文件路径 outPath');
      dest = path.join(pDir, data.settings.filledSub || '04 商务标', '招标条款点对点响应偏离表.docx');
    }
    const r = await GOV.generateDeviationDocx({ project: proj, outPath: dest, overrides: overrides || {} });
    approvePath(r.outPath);
    return {
      path: r.outPath,
      count: r.totalClauses,
      starCount: r.substantialCount,
      clauses: r.clauses,
    };
  });

  h('tech:outlineMatrix', async ({ projectId, project, outPath, snippets } = {}) => {
    const proj = project || (projectId ? data.projects.find(p => p.id === projectId) : null) || {};
    const snipList = Array.isArray(snippets) ? snippets : (data.techSnippets || []);
    if (!outPath) {
      const matrix = GOV.buildTechOutlineMatrix(proj, snipList);
      return {
        items: matrix.items,
        projectName: matrix.projectName,
        totalItems: matrix.totalItems,
        totalScore: matrix.totalScore,
        matchedCount: matrix.matchedCount,
        missingCount: matrix.missingCount,
      };
    }
    const r = await GOV.generateTechMatrixDocx({ project: proj, snippets: snipList, outPath });
    approvePath(r.outPath);
    return {
      path: r.outPath,
      items: r.matrix.items,
      projectName: r.matrix.projectName,
      totalItems: r.matrix.totalItems,
      totalScore: r.matrix.totalScore,
      matchedCount: r.matrix.matchedCount,
      missingCount: r.matrix.missingCount,
    };
  });

  const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  h('snippets:list', () => data.techSnippets || []);
  h('snippets:save', item => {
    if (!item || typeof item !== 'object') throw new Error('无效的片段数据');
    const title = String(item.title || '').trim();
    if (!title) throw new Error('片段标题不能为空');
    data.techSnippets = data.techSnippets || [];
    const tags = Array.isArray(item.tags)
      ? item.tags.map(t => String(t || '').trim()).filter(Boolean)
      : String(item.tags || '').split(/[,，、\s]+/).map(t => t.trim()).filter(Boolean);
    let cur = item.id ? data.techSnippets.find(s => s.id === item.id) : null;
    if (!cur) {
      cur = { id: uid('sn'), createdAt: new Date().toISOString() };
      data.techSnippets.unshift(cur);
    }
    Object.assign(cur, {
      title,
      category: String(item.category || '').trim(),
      tags,
      content: String(item.content || ''),
      updatedAt: new Date().toISOString(),
    });
    save();
    return data.techSnippets;
  });
  h('snippets:del', arg => {
    const id = typeof arg === 'string' ? arg : (arg && arg.id);
    if (!id) throw new Error('缺少片段 ID');
    data.techSnippets = (data.techSnippets || []).filter(s => s.id !== id);
    save();
    return data.techSnippets;
  });

  // ---------- 交接包 (.bidpkg) ----------
  h('bidpkg:export', ({ projectId, project, outPath, opts } = {}) => {
    const proj = project || (projectId ? data.projects.find(p => p.id === projectId) : null);
    if (!proj) throw new Error('找不到要导出的项目');
    if (!outPath) throw new Error('缺少导出文件路径 outPath');
    const r = BIDPKG.exportBidPkg(proj, outPath, opts || {});
    approvePath(r.outZipPath);
    return { path: r.outZipPath, fileCount: r.fileCount, manifest: r.manifest };
  });

  h('bidpkg:import', ({ zipPath, targetParentDir, folderName, overwrite } = {}) => {
    if (!zipPath) throw new Error('缺少交接包文件路径 zipPath');
    const parentDir = targetParentDir || data.settings.projectRoot;
    const r = BIDPKG.importBidPkg(zipPath, parentDir, { folderName, overwrite });
    const proj = { ...r.project };
    if (!proj.id) proj.id = uid('p');
    proj.updatedAt = new Date().toISOString();
    approvePath(r.extractedDir, true);
    const idx = data.projects.findIndex(x => x.id === proj.id);
    if (idx >= 0) data.projects[idx] = { ...data.projects[idx], ...proj };
    else data.projects.unshift(proj);
    save();
    return { project: proj, extractedDir: r.extractedDir, fileCount: r.fileCount, manifest: r.manifest };
  });

  // ---------- 标后转业绩 ----------
  h('postbid:promoteToAch', ({ projectId } = {}) => {
    const proj = (data.projects || []).find(p => p.id === projectId);
    if (!proj) throw new Error('找不到项目');
    const pb = (proj.postbid && typeof proj.postbid === 'object') ? proj.postbid : {};
    const name = fieldStr(proj, '项目名称') || proj.name || '未命名项目';
    const owner = fieldStr(proj, '招标人');
    let amountWan = 0;
    if (pb.winAmount !== undefined && pb.winAmount !== '' && Number.isFinite(Number(pb.winAmount)) && Number(pb.winAmount) > 0) {
      amountWan = Number(pb.winAmount);
    } else {
      const rawPrice = pb.finalPrice || pb.finalBid || pb.secondBid || (proj.bid && proj.bid.投标报价) || '';
      const yuanVal = DQ.yuan(rawPrice);
      amountWan = yuanVal ? Math.round((yuanVal / 1e4) * 10000) / 10000 : 0;
    }
    const signDate = W.parseCnDateIso(pb.awardDate || pb.signDate || pb.noticeDate || (proj.bid && proj.bid.投标日期) || fieldStr(proj, '开标时间')) || MO.ymd(nowFn());
    const doneDate = W.parseCnDateIso(pb.doneDate) || '';
    const category = (proj.naming && proj.naming.type) || fieldStr(proj, '类型') || '';
    const manager = (proj.bid && proj.bid.项目经理) || fieldStr(proj, '项目经理') || '';

    data.achievements = data.achievements || [];
    let cur = data.achievements.find(a => a.projectId === proj.id) || (pb.promotedAchId && data.achievements.find(a => a.id === pb.promotedAchId));
    if (!cur) {
      cur = { id: uid('a'), projectId: proj.id, files: [], addedAt: Date.now() };
      data.achievements.unshift(cur);
    }
    const existingFiles = (cur.files || []).map(toAbs).filter(Boolean);
    const srcFiles = [pb.receiptFile, ...(pb.awardFiles || []), ...(pb.receiptFiles || [])].filter(f => f && fs.existsSync(f));
    let copied = [];
    if (srcFiles.length) {
      copied = W.copyInto(srcFiles, path.join(achRoot(), W.sanitizeName(name).slice(0, 60)));
    }
    const mergedFiles = [...new Set([...existingFiles, ...copied])].map(toRel);

    Object.assign(cur, {
      name,
      owner,
      amount: amountWan || cur.amount || 0,
      signDate,
      doneDate: doneDate || cur.doneDate || '',
      category,
      scale: pb.scale || cur.scale || '',
      note: cur.note || (manager ? `中标项目转入（项目经理：${manager}）` : '中标项目转入'),
      files: mergedFiles,
    });

    if (!['已完成', '已竣工'].includes(proj.status)) {
      proj.status = '已中标(在建)';
    }
    proj.postbid = { ...pb, promotedAchId: cur.id, result: pb.result || '已中标', bidResult: pb.bidResult || pb.result || '已中标' };
    proj.updatedAt = new Date().toISOString();
    save();
    return { achievement: resolveAch(cur), project: proj };
  });

  // ---------- 等级要求：承诺函截图 ----------
  h('docx:images', file => { const r = DJ.readImages(file); return { texts: r.texts, images: r.images.map(b => new Uint8Array(b)) }; });
  h('doc:toPdf', ({ files }) => docToPdfInternal(files));
  h('dengji:detect', ({ folder }) => {
    if (!folder || !fs.existsSync(folder)) return { dengji: null, docs: [] };
    const all = REUSE.expandSources([folder]);
    const dj = all.find(f => /等级要求/.test(path.basename(f.rel)) && /\.(docx?|wps)$/i.test(f.rel));
    const docs = all.filter(f => !/[\\/]/.test(f.rel) && /\.(docx?|wps)$/i.test(f.rel) && f.kind !== 'other').map(f => f.path);
    return { dengji: dj ? dj.path : null, docs };
  });
  h('dengji:build', async ({ dest, texts, images, src, keep, newImages }) => {
    if (fs.existsSync(dest)) {
      const bdir = path.join(path.dirname(dest), '_更新前备份'); fs.mkdirSync(bdir, { recursive: true });
      const stamp = localStamp();
      fs.copyFileSync(dest, path.join(bdir, path.basename(dest).replace(/(\.[^.]+)$/, `-${stamp}$1`)));
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (src && keep && REUSE.expandSources([src])[0]?.kind === 'zip') {
      const srcCopy = path.join(os.tmpdir(), 'bw-dj-src-' + Date.now() + '.docx');
      try {
        fs.copyFileSync(src, srcCopy);
        const r = DJ.editInPlace(srcCopy, dest, keep, (newImages || []).map(u => Buffer.from(u)));
        approvePath(dest);
        return { ...r, pages: r.kept + r.added };
      } finally {
        try { fs.unlinkSync(srcCopy); } catch { /* ignore */ }
      }
    }
    const out = await composeImagePages(dest, { headTexts: texts, images: images.map(u => Buffer.from(u)) });
    approvePath(dest);
    return { ...out, note: '原等级要求不是 docx 格式，已重新生成（排版可能和原文件不同）' };
  });

  // ---------- 原文定位 ----------
  const normT = t => String(t || '').replace(/[\s　☑□]/g, '');
  h('src:open', async ({ files, snippet }) => {
    const sn = normT(snippet).replace(/…$/, '');
    const pdfs = (files || []).filter(f => /\.pdf$/i.test(f) && fs.existsSync(f));
    let hit = null;
    outer: for (const len of [40, 24, 14, 8]) {
      const key = sn.slice(0, len); if (key.length < 4) continue;
      for (const f of pdfs) {
        if (!pageCache.has(f)) { const t = await extractText(f); pageCache.set(f, (t.pageTexts || [t.text]).map(normT)); }
        const pages = pageCache.get(f);
        const idx = pages.map((p, i) => (p.includes(key) ? i : -1)).filter(i => i >= 0);
        const good = idx.find(i => !/目录|\.{6,}|…{3,}/.test(pages[i].slice(0, 200))) ?? idx[0];
        if (good !== undefined) { hit = { file: f, page: good + 1 }; break outer; }
      }
    }
    const target = hit || (pdfs[0] ? { file: pdfs[0], page: 1 } : null);
    if (!target) {
      const any = (files || []).find(f => fs.existsSync(f));
      if (any && shell) shell.openPath(any);
      return { found: false };
    }
    if (BrowserWindow) {
      if (!viewer || viewer.isDestroyed()) {
        viewer = new BrowserWindow({ width: 1000, height: 920, title: '原文', icon: appIcon, webPreferences: { plugins: true } });
        viewer.setMenu(null);
      }
      await viewer.loadURL(pathToFileURL(target.file).href + '#page=' + target.page);
      viewer.setTitle(`原文：${path.basename(target.file)} 第${target.page}页`);
      viewer.show(); viewer.focus();
    }
    return { found: !!hit, file: target.file, page: target.page };
  });

  // ---------- 投标承诺书 ----------
  h('commit:detect', async ({ folder }) => {
    if (!folder || !fs.existsSync(folder)) return null;
    const words = REUSE.expandSources([folder]).filter(x => /\.(docx?|wps)$/i.test(x.rel) && x.kind !== 'other' && !/_更新前备份|[\\/]~\$|^~\$/.test(x.rel));
    const f = words.find(x => /投标承诺书/.test(path.basename(x.rel)));
    if (f) return f.path;
    const order = words.slice().sort((a, b) => (/商务/.test(path.basename(b.rel)) ? 1 : 0) - (/商务/.test(path.basename(a.rel)) ? 1 : 0));
    for (const x of order) {
      try {
        const o = await readCommitOrig(x.path);
        if (o[3] !== undefined && o[4] !== undefined && Object.keys(o).length >= 6) return x.path;
      } catch { /* skip */ }
    }
    return null;
  });

  async function readCommitOrig(src) {
    try { if (REUSE.expandSources([src])[0]?.kind === 'zip') return CB.readDocxOrig(src); } catch { /* fallback */ }
    try { return CB.parseCommitOrig((await new (require('word-extractor'))().extract(src)).getBody({ filterUnicode: false })); } catch { return {}; }
  }

  h('commit:preview', async ({ src, rows, manager }) => {
    const orig = await readCommitOrig(src);
    return CB.ROWS.map(R => {
      const row = (rows || []).find(r => r.no === R.no) || null;
      const o = orig[R.no] ?? '';
      const nv = CB.patchRow(R.no, o, row, manager);
      const changed = nv.replace(/\s/g, '') !== String(o).replace(/\s/g, '');
      const found = !!(row && (row.nums || (R.no === 1 && manager) || (R.no === 7 && changed)));
      return { no: R.no, label: R.label, orig: o, value: nv, changed, found, stale: !found && !changed && /\d/.test(String(o)) };
    });
  });

  h('commit:fill', async ({ src, dest, rows }) => {
    if (!src) throw new Error('未指定投标承诺书源文件');
    const targetDest = dest || src;
    const orig = await readCommitOrig(src);
    const use = (rows || []).filter(r => r.value !== null && r.value !== undefined && String(r.value).trim() !== '' && !/^姓名：\s*$/.test(r.value) && (orig[r.no] === undefined || String(orig[r.no]).replace(/\s/g, '') !== String(r.value).replace(/\s/g, '')));
    if (!use.length) return { dest: src, method: 'none', filled: 0, note: '招标文件里读到的内容和原文件一致，没有需要修改的格子' };

    const srcKind = REUSE.expandSources([src])[0]?.kind;
    const label = no => '第' + no + '项';
    const backupIfExists = p => {
      if (fs.existsSync(p)) {
        const bdir = path.join(path.dirname(p), '_更新前备份');
        fs.mkdirSync(bdir, { recursive: true });
        fs.copyFileSync(p, path.join(bdir, path.basename(p).replace(/(\.[^.]+)$/, `-${localStamp()}$1`)));
      }
    };

    if (srcKind === 'zip') {
      backupIfExists(targetDest);
      fs.mkdirSync(path.dirname(targetDest), { recursive: true });
      if (path.resolve(src) !== path.resolve(targetDest)) fs.copyFileSync(src, targetDest);
      const r = CB.fillCommitDocx(targetDest, targetDest, use);
      approvePath(targetDest);
      const notes = [];
      if (r.miss.length) notes.push(`${r.miss.map(label).join('、')}在表格里没找到对应的行，没改`);
      if (r.rewritten.length) notes.push(`${r.rewritten.map(label).join('、')}没法逐字替换，已整格重写（去掉了下划线），请打开看一下`);
      return { dest: targetDest, method: 'docx', filled: r.filled, note: notes.join('；') };
    }

    const nk = s => String(s).replace(/\s/g, '');
    const fesc = s => String(s).replace(/\^/g, '^^');
    const cells = use.map(x => {
      const known = orig[x.no] !== undefined;
      const co = CB.cellOps(known ? orig[x.no] : '', x.value);
      return {
        no: x.no, k: nk(x.label), k2: nk(x.label).slice(0, 2),
        ops: known && co.ops ? co.ops.map(o => ({ find: fesc(o.find), left: o.left, right: o.right, nth: o.nth || 0, repl: o.repl.replace(/\n/g, '\r') })) : null,
        full: String(x.value).replace(/\r?\n/g, '\r'), clearU: !known || !!co.ops || !!co.clearU,
      };
    });

    const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cb-'));
    const tmpDoc = path.join(tmpWorkDir, path.basename(src));
    let r;
    try {
      fs.copyFileSync(src, tmpDoc);
      r = await officeApi.convert([{ src: tmpDoc, fmt: 'cellpatch', cells }]);
      const x = r.results && r.results[0];
      if (r.ok && x && x.ok) {
        backupIfExists(targetDest);
        fs.mkdirSync(path.dirname(targetDest), { recursive: true });
        fs.copyFileSync(tmpDoc, targetDest);
        approvePath(targetDest);
        const fb = [].concat(x.fallback || []), miss = [].concat(x.miss || []);
        const notes = [];
        if (miss.length) notes.push(`${miss.map(label).join('、')}在表格里没找到对应的行，没改`);
        if (fb.length) notes.push(`${fb.map(label).join('、')}没法逐字替换，已整格重写（去掉了下划线），请打开看一下`);
        return { dest: targetDest, method: r.app, filled: x.replaced, note: notes.join('；') };
      }
    } finally {
      try { fs.rmSync(tmpWorkDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }

    // Office/COM 失败：绝不覆盖 .doc，改为写入 <basename>_仅承诺书.docx
    const parsed = path.parse(targetDest);
    const newPath = path.join(parsed.dir, `${parsed.name}_仅承诺书.docx`);
    backupIfExists(newPath);
    fs.mkdirSync(path.dirname(newPath), { recursive: true });
    let notes = [];
    try {
      const t = (await new (require('word-extractor'))().extract(src)).getBody();
      notes = t.split('\n').filter(l => /^\s*(注|\d+\.)/.test(l) && /填写|承诺|要求/.test(l)).map(l => l.trim());
    } catch { /* ignore */ }
    const all = CB.ROWS.map(rr => ({ ...rr, value: (use.find(u => u.no === rr.no) || {}).value ?? orig[rr.no] ?? '' }));
    await CB.buildCommitDocx(newPath, all, notes);
    approvePath(newPath);
    const warn = r && r.ok
      ? `Word/WPS 没能修改原 .doc 文件，已保护原文件未覆盖，另存为：${path.basename(newPath)}`
      : `本机未检测到可用 Word/WPS，已保护原 .doc 文件未覆盖，另存为：${path.basename(newPath)}（排版与原文件略有差异）`;
    return {
      fallbackOnlyCommit: true,
      file: newPath,
      warn,
      dest: newPath,
      method: 'rebuilt',
      filled: use.length,
      note: warn,
    };
  });

  h('folder:rename', ({ dir, newName }) => {
    const name = W.sanitizeName(newName);
    if (!name) throw new Error('名称为空');
    const dest = path.join(path.dirname(dir), name);
    if (path.resolve(dest) === path.resolve(dir)) return dest;
    if (fs.existsSync(dest)) throw new Error('已经有同名文件夹：' + name);
    try { fs.renameSync(dir, dest); } catch (e) {
      if (/EBUSY|EPERM|EACCES/.test(e.code || e.message)) throw new Error('文件夹里有文件正在打开（Word/WPS/资源管理器），请关闭后再点一次');
      throw e;
    }
    approvePath(dest, true);
    return dest;
  });

  // ---------- 标讯表 ----------
  h('bx:import', async ({ file }) => {
    const items = await BX.parseBiaoxun(file);
    data.biaoxun = { file, name: path.basename(file), importedAt: new Date().toISOString(), items };
    save();
    return data.biaoxun;
  });
  h('bx:get', () => data.biaoxun || { items: [] });
  h('bx:clear', () => { data.biaoxun = { file: '', name: '', importedAt: '', items: [] }; save(); return true; });
  h('bx:match', ({ name }) => matchBiaoxun(name));
  h('shell:url', url => { if (/^https?:\/\//.test(url) && shell) shell.openExternal(url); return true; });
  h('bx:create', async ({ items }) => {
    const s = data.settings; const out = [];
    for (const it of items) {
      const md = it.date ? it.date.split('-').map(Number) : null;
      const name = NAMING.buildName({ date: md ? `${md[1]}.${md[2]}` : '', county: it.county, town: it.town, type: it.type, manager: '', insurance: it.insurance }) || W.sanitizeName(it.name);
      const dir = W.createProjectFolder(s.projectRoot, name, s.subfolders);
      approvePath(dir, true);
      const p = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(), name: it.name, status: '准备中',
        tenderFiles: [], clarFiles: [], fieldsMeta: {}, sections: {}, changes: [], custom: {}, bid: { 投标报价: '', 投标日期: it.date || '' }, folder: dir,
        fields: {
          项目名称: it.name,
          开标时间: it.date ? `${it.date} ${it.time || '09:00'}` : '',
          投标截止时间: it.date ? `${it.date} ${it.time || '09:00'}` : '',
          最高限价: formatWanField(it.amount),
          投标保证金: formatWanField(it.deposit),
          工期: it.days ? (String(it.days).match(/日|天/) ? String(it.days) : it.days + '日历天') : '',
          资质要求: it.qual,
          人员要求: it.req,
          评标办法: it.method,
          项目负责人答辩: it.defense,
        },
        naming: { county: it.county, town: it.town, type: it.type, insurance: it.insurance, people: it.people, fromBiaoxun: true },
        bxMatch: it,
      };
      data.projects.unshift(p); out.push({ name: it.name, dir });
    }
    save();
    return { created: out, projects: data.projects };
  });

  h('names:fromFile', async f => W.namesFromText((await extractText(f)).text));
  h('req:export', async ({ project, dest }) => { approvePath(dest); return W.exportRequirements(dest, project); });

  // ---------- 模板 ----------
  h('template:list', () => walkFiles(data.settings.templateDir, ['.docx', '.xlsx', '.doc', '.xls']).sort((a, b) => a.rel.localeCompare(b.rel, 'zh-CN', { numeric: true })));
  h('template:import', files => W.copyInto(files, data.settings.templateDir));
  h('template:fill', async ({ templates, values, destDir }) => {
    fs.mkdirSync(destDir, { recursive: true });
    approvePath(destDir, true);
    const results = [];
    for (const t of templates) {
      const dest = path.join(destDir, path.basename(t));
      try { const r = await fillTemplate(t, dest, values); results.push({ template: t, dest, ...r }); }
      catch (e) { results.push({ template: t, error: e.message }); }
    }
    return results;
  });

  // ---------- 资料库 ----------
  h('lib:scan', () => { const cl = claimedLibIds(); return W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta).filter(i => !cl.has(i.id)); });
  h('lib:meta', ({ id, meta }) => { data.libraryMeta[id] = { ...(data.libraryMeta[id] || {}), ...meta }; save(); return true; });
  h('lib:match', ({ items, reqText }) => W.matchLibrary(items, reqText, data.categories));
  h('lib:import', ({ files, category }) => W.copyInto(files, path.join(data.settings.libraryDir, category)));
  h('file:trash', async ({ paths, libIds }) => {
    const roots = [data.settings.templateDir, data.settings.libraryDir].filter(Boolean).map(r => path.resolve(r));
    const list = [...(paths || []), ...(libIds || []).map(id => path.join(data.settings.libraryDir, ...String(id).split('/')))];
    const done = [];
    for (const p of list) {
      const full = path.resolve(p);
      if (!roots.some(r => isSubPath(r, full) && full !== r)) throw new Error('只能删除模板库、资料库里面的文件');
      if (!fs.existsSync(full)) continue;
      if (shell && typeof shell.trashItem === 'function') await shell.trashItem(full);
      else fs.rmSync(full, { recursive: true, force: true });
      done.push(full);
    }
    for (const id of libIds || []) delete data.libraryMeta[id];
    if ((libIds || []).length) save();
    return done;
  });

  // ---------- 人员库 ----------
  async function trashIfIn(root, files) {
    for (const f of files || []) {
      const abs = toAbs(f);
      if (isSubPath(root, abs) && fs.existsSync(abs)) {
        if (shell && typeof shell.trashItem === 'function') await shell.trashItem(path.resolve(abs));
        else fs.rmSync(path.resolve(abs), { recursive: true, force: true });
      }
    }
  }
  h('person:list', () => ({ persons: resolvedPersons(), types: PS.CERT_TYPES, roles: PS.ROLES.map(r => r[0]) }));
  h('person:save', p => {
    const name = String(p.name || '').trim(); if (!name) throw new Error('姓名不能为空');
    if ((data.persons || []).some(x => x.name === name && x.id !== p.id)) throw new Error('已经有一位叫「' + name + '」的人员了（同名请在姓名后加区分，如 张三(工程部)）');
    let cur = (data.persons || []).find(x => x.id === p.id);
    if (!cur) { cur = { id: uid('p'), certs: [] }; data.persons.push(cur); }
    Object.assign(cur, { name, role: String(p.role || '').trim(), phone: String(p.phone || '').trim(), note: String(p.note || '').trim() });
    save();
    return resolvedPersons();
  });
  h('person:delete', async id => {
    const p = data.persons.find(x => x.id === id); if (!p) return resolvedPersons();
    for (const c of p.certs || []) if (!c.libId) await trashIfIn(personsRoot(), c.files);
    data.persons = data.persons.filter(x => x.id !== id);
    save();
    return resolvedPersons();
  });
  function addCertTo(p, cert, files) {
    if (!files || !files.length) throw new Error('请选择证件文件');
    const type = PS.CERT_TYPES.includes(cert.type) ? cert.type : '其他';
    const out = W.copyInto(files, PS.certDir(personsRoot(), p, type)).map(toRel);
    p.certs.push({
      id: uid('c'), type, label: String(cert.label || '').trim(), no: String(cert.no || '').trim(),
      issued: cert.issued || '', expiry: cert.expiry || '', month: cert.month || '', files: out, addedAt: Date.now(),
    });
    return p;
  }
  h('person:addCert', ({ personId, cert, files }) => {
    const p = data.persons.find(x => x.id === personId); if (!p) throw new Error('找不到人员');
    addCertTo(p, cert, files);
    save();
    return resolvePerson(p);
  });
  h('person:editCert', ({ personId, certId, cert }) => {
    const p = data.persons.find(x => x.id === personId); const c = p && p.certs.find(x => x.id === certId); if (!c) throw new Error('找不到证件');
    Object.assign(c, { label: String(cert.label || '').trim(), no: String(cert.no || '').trim(), expiry: cert.expiry || '', month: cert.month || '' });
    if (PS.CERT_TYPES.includes(cert.type)) c.type = cert.type;
    save();
    return resolvePerson(p);
  });
  h('person:delCert', async ({ personId, certId }) => {
    const p = data.persons.find(x => x.id === personId); const c = p && p.certs.find(x => x.id === certId); if (!c) return resolvePerson(p);
    if (!c.libId) await trashIfIn(personsRoot(), c.files);
    p.certs = p.certs.filter(x => x.id !== certId);
    save();
    return resolvePerson(p);
  });
  h('person:claim', ({ personId, ids }) => {
    const p = data.persons.find(x => x.id === personId); if (!p) throw new Error('找不到人员');
    const claimed = claimedLibIds();
    const cands = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta).filter(i => /^(09|10)\b/.test(i.category) && !claimed.has(i.id) && i.name.includes(p.name));
    if (!ids) return cands.map(i => ({ id: i.id, name: i.name, expiry: i.expiry, type: PS.typeOfText(i.name), files: i.files.length }));
    let n = 0;
    for (const i of cands) {
      if (ids.includes(i.id)) {
        p.certs.push({
          id: uid('c'), type: PS.typeOfText(i.name), label: '', no: '', issued: '', expiry: i.expiry || '',
          month: (i.name.match(/(20\d{2})[-年.](\d{1,2})月?/) || []).slice(1, 3).join('-').replace(/-(\d)$/, '-0$1') || '',
          files: (i.files || []).map(toRel), libId: i.id, addedAt: Date.now(),
        });
        n++;
      }
    }
    save();
    return { n, person: resolvePerson(p) };
  });

  h('lib:scanAll', arg => {
    let proj = null;
    if (arg && arg.projectId) proj = (data.projects || []).find(p => p.id === arg.projectId);
    else if (arg && (arg.project || arg.monthsByMonthlyId)) proj = arg;
    return libItemsAll(true, proj);
  });

  h('persons:parseReq', ({ text }) => {
    const r = PS.parseRequirements(text);
    const mon = data.monthly.items || [];
    const company = r.company.map(c => { const m = mon.find(x => x.name.includes(c.key)); return { key: c.key, months: c.months, evidence: c.evidence, monthlyId: m ? m.id : '', monthlyName: m ? m.name : '' }; });
    const roles = r.roles.map(x => { const ps = (data.persons || []).filter(p => p.role === x.role); return { ...x, personId: ps.length === 1 ? ps[0].id : '' }; });
    return { roles, company };
  });

  h('persons:apply', ({ roles, company, bidDate }) => {
    const ids = []; const titles = {}; const missing = []; const warn = [];
    const bid = W.parseCnDate(bidDate) || MO.parseYmd(bidDate) || nowFn();
    const persons = resolvedPersons();
    const monthly = resolvedMonthlyItems();
    for (const r of roles || []) {
      const p = persons.find(x => x.id === r.personId);
      if (!p) { missing.push(`${r.role}：还没有指派人员`); continue; }
      const a = PS.applyRole(p, r.role, r.needs || [], +r.months || 0);
      ids.push(...a.ids); Object.assign(titles, a.titles); missing.push(...a.missing.map(m => `${r.role} ${m}`));
      for (const id of a.ids) {
        const c = p.certs.find(x => `person:${p.id}:${x.id}` === id);
        const e = c && MO.parseYmd(c.expiry);
        if (e && e < bid) warn.push(`${p.name} 的「${c.label || c.type}」有效期至 ${c.expiry}，开标日（${MO.ymd(bid)}）前已过期`);
      }
    }
    for (const c of company || []) {
      const m = monthly.find(x => x.id === c.monthlyId);
      if (!m) { missing.push(`公司「${c.key}」：月更清单里没有对应项，请先在「到期与月更」新增并上传`); continue; }
      const reqN = Math.max(1, +c.months || 1);
      const list = MO.latestN(m, reqN, { uniqueMonths: true }, nowFn());
      if (!list.length) { missing.push(`公司「${m.name}」：还没上传过`); continue; }
      const l = list[0];
      ids.push('monthly:' + m.id);
      titles['monthly:' + m.id] = list.length > 1
        ? `${m.name}（近${list.length}个月：${list[list.length - 1].month}~${l.month}）`
        : `${m.name}（${l.date}）`;
      if (reqN > 1 && list.length < reqN) {
        warn.push(`「${m.name}」要求近${reqN}个月，目前仅归档了 ${list.length} 个月，请补齐`);
      }
      const win = (+c.months || 0) * 31;
      if (win && l.ageDays > win) warn.push(`「${m.name}」最新一份是 ${l.date}，超过招标文件要求的近${c.months}个月，请先更新`);
    }
    return { ids, titles, missing, warn };
  });

  h('person:occupancy', ({ personId, projectId }) => ({
    list: OCC.occupancyOf(personId, data.projects, nowFn()),
    conflicts: projectId ? OCC.conflictsFor(projectId, data.projects, nowFn()) : [],
  }));

  h('person:socialCheck', ({ projectId, project, personId, months, bidDate, type } = {}) => {
    const persons = resolvedPersons();
    if (projectId || project) {
      const proj = project || (data.projects || []).find(p => p.id === projectId);
      if (!proj) throw new Error('找不到项目');
      const bid = bidDate || fieldStr(proj, '开标时间') || fieldStr(proj, '投标截止时间') || (proj.bid && proj.bid.投标日期) || nowFn();
      const issues = [];
      for (const r of ((proj.persReq && proj.persReq.roles) || []).filter(x => x.on !== false)) {
        const needs = r.needs || [];
        const checkTypes = PS.MONTHLY_TYPES.filter(mt => needs.includes(mt) || (mt === '社保' && +r.months > 0 && !needs.length));
        if (!checkTypes.length) continue;
        const p = persons.find(x => x.id === r.personId);
        if (!p) {
          for (const mt of checkTypes) issues.push({ level: 'red', role: r.role, type: mt, text: `${r.role}：未指派人员，无法核对${mt}` });
          continue;
        }
        for (const mt of checkTypes) {
          const res = PS.checkPersonSocialSecurity(p, Math.max(1, +r.months || 1), bid, mt);
          for (const iss of res.issues || []) {
            issues.push({
              level: iss.level, role: r.role, personId: p.id, personName: p.name, type: mt,
              text: `${r.role} ${iss.text}`, stale: res.stale, gaps: res.gaps, latestMonth: res.latestMonth, bidMonth: res.bidMonth,
            });
          }
        }
      }
      return { issues };
    }
    if (personId) {
      const p = persons.find(x => x.id === personId);
      if (!p) throw new Error('找不到人员');
      const res = PS.checkPersonSocialSecurity(p, Math.max(1, +months || 1), bidDate || nowFn(), type || '社保');
      return { ...res, issues: res.issues || [] };
    }
    throw new Error('缺少 projectId 或 personId');
  });

  h('occupancy:warnings', ({ projectId, project } = {}) => {
    const curProj = project || (projectId ? (data.projects || []).find(p => p.id === projectId) : null);
    if (!curProj && projectId) throw new Error('找不到项目');
    const pid = curProj ? curProj.id : projectId;
    const projects = curProj && !(data.projects || []).some(p => p.id === pid) ? [curProj, ...(data.projects || [])] : (data.projects || []);
    const pNames = Object.fromEntries((data.persons || []).map(p => [p.id, p.name]));
    const personConflicts = pid
      ? OCC.conflictsFor(pid, projects, nowFn()).map(c => ({ ...c, personName: pNames[c.personId] || '' }))
      : [];
    const sameMachineWarnings = OCC.checkSameMachineRisk(projects, curProj || null);
    return { personConflicts, sameMachineWarnings };
  });

  h('project:disqualify', p => DQ.disqualifyCheck(p));
  h('price:check', a => PC.priceCheck(a));

  // ---------- 业绩库 ----------
  h('ach:list', () => resolvedAchievements());
  h('ach:save', ({ ach, files }) => {
    const name = String(ach.name || '').trim(); if (!name) throw new Error('项目名称不能为空');
    data.achievements = data.achievements || [];
    let cur = ach.id && data.achievements.find(x => x.id === ach.id);
    if (!cur) { cur = { id: uid('a'), files: [], addedAt: Date.now() }; data.achievements.unshift(cur); }
    Object.assign(cur, {
      name, owner: String(ach.owner || '').trim(), amount: +ach.amount || 0,
      signDate: ach.signDate || '', doneDate: ach.doneDate || '',
      category: String(ach.category || '').trim(),
      ...(ach.scale !== undefined ? { scale: String(ach.scale || '').trim() } : {}),
      ...(ach.scope !== undefined ? { scope: String(ach.scope || '').trim() } : {}),
      note: String(ach.note || '').trim(),
    });
    const baseFiles = Array.isArray(ach.files) ? ach.files.map(toRel).filter(Boolean) : (cur.files || []).map(toRel).filter(Boolean);
    if (files && files.length) {
      const copied = W.copyInto(files, path.join(achRoot(), W.sanitizeName(name).slice(0, 60))).map(toRel);
      cur.files = [...new Set([...baseFiles, ...copied])];
    } else {
      cur.files = baseFiles;
    }
    save();
    return resolvedAchievements();
  });
  h('ach:delete', async id => {
    const a = (data.achievements || []).find(x => x.id === id); if (!a) return resolvedAchievements();
    await trashIfIn(achRoot(), a.files);
    data.achievements = data.achievements.filter(x => x.id !== id);
    save();
    return resolvedAchievements();
  });
  h('ach:match', ({ sections, fields }) => {
    const lines = [...(sections['资格要求'] || []), ...(sections['业绩/人员/证书要求'] || []), ...(sections['评分办法'] || []), ...(sections['★实质性/否决条款'] || [])];
    const req = ACH.parseAchReq(lines);
    const bid = PRE.bidDateOf(fields);
    return { req, ...ACH.matchAch(resolvedAchievements(), req, bid) };
  });

  // ---------- 导出投标包（支持 full/qual 模式 + monthly.latestN + projectId） ----------
  h('project:exportPack', async arg => {
    let opts;
    if (typeof arg === 'string') {
      opts = { projectId: arg };
    } else {
      opts = arg || {};
    }
    const proj = opts.project || (opts.projectId ? (data.projects || []).find(p => p.id === opts.projectId) : null) || {};
    const projectName = opts.name || proj.name || fieldStr(proj, '项目名称') || '项目';
    const composeOrder = opts.composeOrder !== undefined ? opts.composeOrder : (proj.composeOrder || []);
    const projectDir = opts.projectDir || opts.folder || proj.folder || proj.dir || '';
    const mode = opts.mode || (opts.projectId || projectDir ? 'full' : 'qual');

    let destParent = opts.destParent;
    if (!destParent && !opts.destDir) {
      destParent = projectDir ? path.join(projectDir, '08 最终递交') : data.settings.projectRoot;
    }

    const byId = Object.fromEntries(libItemsAll(true, proj).map(i => [i.id, i]));
    const res = PACK.exportPack({
      project: proj,
      name: projectName,
      composeOrder,
      byId,
      projectDir,
      destParent,
      destDir: opts.destDir,
      mode,
      clarSub: data.settings.clarSub || '02 澄清答疑',
      now: nowFn(),
    });
    approvePath(res.dir, true);

    const files = [];
    const collectFiles = dir => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) collectFiles(full);
        else files.push(path.relative(res.dir, full).split(path.sep).join('/'));
      }
    };
    if (fs.existsSync(res.dir)) collectFiles(res.dir);
    files.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));

    const warnings = [
      ...(res.missing || []),
      ...(res.missingCategories || []).map(c => `缺失类别：${c}`),
      ...(res.staleCategories || []).map(s => `${s.category}：${s.reason}`),
    ];

    return { ...res, files, warnings };
  });

  // ---------- 投标前自检 ----------
  h('project:precheck', ({ id, fields, persReq, composeOrder, sections, bid, disq, priceCheck, deposit, postbid }) => {
    const library = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta);
    const saved = id ? (data.projects || []).find(p => p.id === id) : null;
    return PRE.precheck(
      {
        id, fields, persReq, composeOrder, sections, bid, disq, priceCheck,
        deposit: deposit !== undefined ? deposit : (saved && saved.deposit),
        postbid: postbid !== undefined ? postbid : (saved && saved.postbid),
      },
      {
        achievements: resolvedAchievements(),
        projects: data.projects,
        persons: resolvedPersons(),
        monthly: resolvedMonthlyItems(),
        library,
        categories: data.categories,
        now: nowFn(),
      }
    );
  });

  // ---------- 文件放进来自动分析 ----------
  function analyzeWith(file, text, source) {
    let mtime = ''; try { mtime = MO.ymd(fs.statSync(file).mtime); } catch {}
    return AN.analyze(file, text, {
      source, mtime,
      persons: (data.persons || []).map(p => ({ id: p.id, name: p.name, role: p.role })),
      monthly: (data.monthly.items || []).map(m => ({ id: m.id, name: m.name })),
      categories: data.categories,
    });
  }
  const IMG_EXT = ['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif'];
  h('analyze:file', async ({ file }) => {
    const ext = path.extname(file).toLowerCase();
    if (IMG_EXT.includes(ext)) return analyzeWith(file, await ocrBuffer(fs.readFileSync(file)), 'ocr');
    if (['.pdf', '.docx', '.doc'].includes(ext)) {
      let t = ''; try { t = (await extractText(file)).text; } catch (e) { console.error('analyze text', e.message); }
      if (t.replace(/\s/g, '').length >= 30) return analyzeWith(file, t, 'text');
      if (ext === '.pdf') {
        try {
          const ocrRes = await ocrPdfFile(file, { maxPages: 2 });
          if (ocrRes && ocrRes.text && ocrRes.text.replace(/\s/g, '').length > 0) {
            return analyzeWith(file, ocrRes.text, 'ocr');
          }
        } catch { /* fall through to needImages */ }
        return { file, needImages: true };
      }
    }
    return analyzeWith(file, '', 'name');
  });
  h('analyze:buffers', async ({ file, buffers }) => {
    let text = ''; for (const b of buffers.slice(0, 2)) text += '\n' + await ocrBuffer(Buffer.from(b));
    return analyzeWith(file, text, 'ocr');
  });
  h('analyze:commit', ({ rows }) => {
    const cnt = { person: 0, monthly: 0, library: 0, skipped: 0 };
    for (const r of rows) {
      if (r.kind === 'person') {
        let p = (data.persons || []).find(x => x.id === r.personId);
        if (!p) {
          const name = String(r.newName || '').trim(); if (!name) { cnt.skipped++; continue; }
          p = (data.persons || []).find(x => x.name === name);
          if (!p) { p = { id: uid('p'), name, role: '', phone: '', note: '', certs: [] }; data.persons.push(p); }
        }
        addCertTo(p, { type: r.type, no: r.no, expiry: r.expiry, month: r.month }, [r.file]); cnt.person++;
      } else if (r.kind === 'monthly' && r.monthlyId) { monthlyUploadTo(r.monthlyId, [r.file], r.date); cnt.monthly++; }
      else if (r.kind === 'library' && r.category) {
        const dest = W.copyInto([r.file], path.join(data.settings.libraryDir, r.category))[0];
        if (r.expiry) { const id = r.category + '/' + path.basename(dest); data.libraryMeta[id] = { ...(data.libraryMeta[id] || {}), expiry: r.expiry }; }
        cnt.library++;
      } else cnt.skipped++;
    }
    save(); return cnt;
  });

  // ---------- 到期看板 + 每月更新文件 ----------
  h('expiry:summary', () => expiryData(nowFn()));
  h('monthly:save', ({ items, remind }) => {
    if (items) {
      data.monthly.items = items.map(i => ({
        id: i.id || 'm-' + Date.now() + Math.random().toString(36).slice(2, 5),
        name: String(i.name || '').trim(),
        period: MO.PERIOD_NAME[i.period] ? i.period : 'month',
        url: /^https?:\/\//.test(i.url || '') ? i.url : '',
        lastDate: i.lastDate || '',
        note: i.note || '',
        history: (i.history || []).map(hItem => ({
          ...hItem,
          files: (hItem.files || []).map(toRel).filter(Boolean),
        })),
      })).filter(i => i.name);
    }
    if (remind) data.monthly.remind = { ...MO.DEFAULT_REMIND, ...remind };
    save();
    return expiryData(nowFn());
  });
  function monthlyUploadTo(id, files, date) {
    const it = (data.monthly.items || []).find(i => i.id === id);
    if (!it) throw new Error('找不到这一项');
    if (!files || !files.length) throw new Error('没有选择文件');
    const d = MO.parseYmd(date) ? date : MO.ymd(nowFn());
    const out = MO.archiveFiles(data.settings.libraryDir, it, files, d, W.copyInto).map(toRel);
    it.history = [...(it.history || []), { date: d, files: out }];
    if (!it.lastDate || d >= it.lastDate) it.lastDate = d;
  }
  h('monthly:upload', ({ id, files, date }) => { monthlyUploadTo(id, files, date); save(); return expiryData(nowFn()); });
  h('expiry:export', async ({ dest }) => {
    const ExcelJS = require('exceljs');
    const sum = expiryData(nowFn());
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('证件到期');
    ws.columns = [{ header: '类型', width: 8 }, { header: '资料', width: 44 }, { header: '类别', width: 18 }, { header: '有效期至', width: 14 }, { header: '剩余天数', width: 10 }, { header: '状态', width: 10 }];
    const LV = { expired: '已过期', d30: '30天内', d60: '60天内', d90: '90天内' };
    for (const r of sum.rows) { const row = ws.addRow([r.kind, r.name, r.category, r.expiry, r.days, LV[r.level]]); if (r.level === 'expired') row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } }; }); }
    const w2 = wb.addWorksheet('每月更新文件');
    w2.columns = [{ header: '名称', width: 46 }, { header: '周期', width: 8 }, { header: '上次更新', width: 14 }, { header: '下次到期', width: 14 }, { header: '状态', width: 12 }];
    const SM = { never: '未上传', due: '待更新', soon: '即将到期', ok: '正常' };
    for (const m of sum.monthly) w2.addRow([m.name, MO.PERIOD_NAME[m.period], m.lastDate, m.due, SM[m.status]]);
    [ws, w2].forEach(x => { x.getRow(1).font = { bold: true }; x.views = [{ state: 'frozen', ySplit: 1 }]; });
    approvePath(dest);
    await wb.xlsx.writeFile(dest);
    return dest;
  });

  h('compose:build', async ({ dest, docTitle, projectName, sections, withToc }) => {
    const secs = sections.map(s => ({ ...s, images: (s.images || []).map(u => Buffer.from(u)) }));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const r = await composeDocx(dest, { docTitle, projectName, sections: secs, withToc });
    approvePath(dest);
    return { dest, ...r };
  });

  function startTimers() {
    deadlineTimer = setTimeout(() => remindDeadlines(), 4000);
    expiryTimer = setTimeout(() => remindExpiry(), 7000);
    hourlyTimer = setInterval(() => {
      try { remindDeadlines(); } catch (e) { console.error('hourly remind', e); }
    }, 3600 * 1000);
    if (deadlineTimer.unref) deadlineTimer.unref();
    if (expiryTimer.unref) expiryTimer.unref();
    if (hourlyTimer.unref) hourlyTimer.unref();
  }

  function dispose() {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (expiryTimer) clearTimeout(expiryTimer);
    if (hourlyTimer) clearInterval(hourlyTimer);
    deadlineTimer = expiryTimer = hourlyTimer = null;
    if (ocrWorker) ocrWorker.terminate().catch(() => {});
  }

  return {
    boot,
    save,
    ensureDirs,
    createWindow,
    startTimers,
    dispose,
    computeReminders,
    remindDeadlines,
    remindExpiry,
    expiryData,
    assertAllowedPath,
    approvePath,
    handlers,
    get data() { return data; },
    get store() { return store; },
    invoke: (ch, ...args) => {
      const fn = handlers.get(ch);
      if (!fn) throw new Error('未知 IPC 通道：' + ch);
      return fn(...args);
    },
    handleRaw: async (ch, ...args) => {
      const fn = handlers.get(ch);
      if (!fn) return { ok: false, error: '未知 IPC 通道：' + ch };
      try { return { ok: true, data: await fn(...args) }; }
      catch (err) { return { ok: false, error: friendlyErr(err) }; }
    },
  };
}

if (process.versions && process.versions.electron && !global.__BW_SKIP_AUTO_BOOT) {
  const electron = require('electron');
  const { app } = electron;
  if (process.env.BW_USERDATA) app.setPath('userData', process.env.BW_USERDATA);
  if (process.env.BW_DOCS) app.setPath('documents', process.env.BW_DOCS);

  const runtime = createMainRuntime({ electronApi: electron });
  app.whenReady().then(() => {
    runtime.boot();
    runtime.createWindow();
    runtime.startTimers();
  });
  app.on('window-all-closed', () => {
    runtime.dispose();
    app.quit();
  });
  app.on('before-quit', () => {
    runtime.dispose();
  });
}

module.exports = {
  createMainRuntime,
  detectImageFormat,
  formatWanField,
  addWorkdays,
  splitTextIntoPriorityChunks,
  mergeAiExtractions,
  isSubPath,
  friendlyErr,
};
