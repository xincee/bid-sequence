const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { extractText } = require('./lib/parse');
const { extractRequirements, applyClarifications, extractExtras, extractSpecial, FIELD_DEFS } = require('./lib/extract');
const { fillTemplate, rmbUpper, resolveField, narrowDiff, DATE_KEEP } = require('./lib/fill');
const REUSE = require('./lib/reuse');
const CB = require('./lib/commitbook');
const NAMING = require('./lib/naming');
const BX = require('./lib/biaoxun');
const DJ = require('./lib/dengji');
const { composeDocx, composeImagePages, extractDocxImages } = require('./lib/compose');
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
const { readBidPrice } = require('./lib/parse');

const appIcon = path.join(__dirname, 'assets', 'logo.ico');

let win; let store; let data;
if (process.env.BW_USERDATA) app.setPath('userData', process.env.BW_USERDATA);
if (process.env.BW_DOCS) app.setPath('documents', process.env.BW_DOCS);

// 备份文件名用本机时间（不用 UTC，免得差 8 小时）
const localStamp = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('');
function defaults() {
  const base = path.join(app.getPath('documents'), '招投标工作台');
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
    biaoxun: { file: '', importedAt: '', items: [] },
    categories: W.DEFAULT_CATEGORIES,
  };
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

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1100, minHeight: 700,
    title: '标序 · BidSequence',
    icon: appIcon,
    backgroundColor: '#f4f6fa',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  Menu.setApplicationMenu(null);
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
            await new Promise(r => setTimeout(r, 1200));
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
}

function remindDeadlines() {
  if (!Notification.isSupported()) return;
  const days = data.settings.remindDays || 3;
  const now = Date.now();
  for (const p of data.projects) {
    if (p.status === '已完成' || p.status === '已放弃') continue;
    for (const [label, key] of [['保证金到账截止', '保证金截止'], ['投标截止', '投标截止时间']]) {
      const t = String((p.fields && (p.fields[key] || (key === '投标截止时间' ? p.fields['开标时间'] : ''))) || '').slice(0, 16);
      const d = new Date(t.replace(' ', 'T'));
      if (isNaN(d)) continue;
      const left = (d - now) / 86400000;
      if (left >= 0 && left <= days) new Notification({ icon: appIcon, title: label + '提醒', body: `${p.name}\n${label}：${t}（还剩 ${left < 1 ? Math.round(left * 24) + ' 小时' : Math.ceil(left) + ' 天'}）` }).show();
    }
  }
}

// 启动时汇总提醒：证件到期 + 本月待更新文件（一条通知，细节在「到期与月更」页）
function remindExpiry() {
  try {
    if (!Notification.isSupported()) return;
    const sum = expiryData();
    const c = sum.counts, due = sum.monthly.filter(m => m.status === 'due').length;
    const parts = [];
    if (c.expired) parts.push(`${c.expired} 份已过期`);
    if (c.d30) parts.push(`${c.d30} 份30天内到期`);
    if (due) parts.push(`${due} 项月更文件待更新`);
    if (parts.length) new Notification({ icon: appIcon, title: '证件与资料提醒', body: parts.join('，') + '\n打开「到期与月更」查看' }).show();
  } catch (e) { console.error('remindExpiry', e); }
}

app.whenReady().then(() => {
  store = new W.Store(path.join(app.getPath('userData'), 'workbench-data.json'));
  data = store.load(defaults());
  if (data.settings.nameFormat === '{月日}{项目名称}') data.settings.nameFormat = '{月日}{县}{镇}{类型}{负责人}{社保}';
  try { ensureDirs(); } catch (e) { console.error(e); }
  store.save();
  createWindow();
  setTimeout(remindDeadlines, 4000);
  setTimeout(remindExpiry, 7000);
});
app.on('window-all-closed', () => app.quit());

const save = () => store.save();
function friendlyErr(err) {
  const msg = err && (err.message || String(err)) || '未知错误';
  if (/EBUSY|EPERM|EACCES|resource busy|locked/i.test(msg)) {
    const f = (msg.match(/'([^']+)'(?!.*')/) || msg.match(/'([^']+)'/) || [])[1];
    return `文件正在被 Word/WPS 或其他程序打开${f ? '：' + path.basename(f) : ''}，请先关闭它再点一次`;
  }
  if (/ENOSPC/.test(msg)) return '磁盘空间不足';
  if (/ENOENT/.test(msg)) { const f = (msg.match(/'([^']+)'/) || [])[1]; return `找不到文件${f ? '：' + f : ''}（可能被移动或删除了）`; }
  return msg;
}
const h = (name, fn) => ipcMain.handle(name, async (e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (err) { console.error(name, err); return { ok: false, error: friendlyErr(err) }; }
});

// ---------- 基础 ----------
h('app:init', () => ({ biaoxunCount: ((data.biaoxun || {}).items || []).length, settings: data.settings, company: data.company, customFields: data.customFields, projects: data.projects, categories: data.categories, fieldKeys: FIELD_DEFS.map(f => f.key), version: app.getVersion() }));
h('settings:save', s => { data.settings = { ...data.settings, ...s }; ensureDirs(); save(); return data.settings; });
h('company:save', c => { data.company = c; save(); return true; });
h('custom:save', c => { data.customFields = c; save(); return true; });
h('dialog:files', async opts => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: opts && opts.filters });
  return r.canceled ? [] : r.filePaths;
});
h('dialog:dir', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
h('dialog:save', async opts => { const r = await dialog.showSaveDialog(win, opts); return r.canceled ? null : r.filePath; });
h('shell:open', p => shell.openPath(p));
h('shell:show', p => shell.showItemInFolder(p));
h('file:read', p => fs.readFileSync(p));
h('rmb:upper', n => rmbUpper(n));

// ---------- 招标文件解析 ----------
const jxCache = () => path.join(app.getPath('userData'), 'jx-cache');
async function textOf(files, warnings) {
  const out = [];
  for (const f of files) { const t = await extractText(f); out.push(t); warnings.push(...t.warn.map(w => t.name + '：' + w)); }
  return out;
}
h('req:extract', async ({ tenderFiles, clarFiles }) => {
  const warnings = [];
  const all = [...(tenderFiles || []), ...(clarFiles || [])];
  const jxs = all.filter(JX.isJx).map(f => JX.unpackJx(f, jxCache()));
  const jxzf = jxs.filter(j => j.kind === '招标').sort((a, b) => a.meta.生成时间.localeCompare(b.meta.生成时间));
  const jxcf = jxs.filter(j => j.kind === '答疑').sort((a, b) => a.meta.生成时间.localeCompare(b.meta.生成时间));
  const plainTender = (tenderFiles || []).filter(f => !JX.isJx(f));
  const plainClar = (clarFiles || []).filter(f => !JX.isJx(f));
  // 基础正文：招标文件（JXZF 正文PDF / 普通文件）；没有招标文件时用答疑正文
  let baseTexts = await textOf([...jxzf.flatMap(j => j.mainPdfs), ...plainTender], warnings);
  let usedCfAsBase = false;
  if (!baseTexts.length && jxcf.length) { baseTexts = await textOf(jxcf[jxcf.length - 1].mainPdfs, warnings); usedCfAsBase = true; }
  const fullText = baseTexts.map(t => t.text).join('\n');
  let res = extractRequirements(fullText);
  // 答疑：答疑正文（重发的完整招标文件）里与原文不同的字段算变更；答疑说明逐条列出
  const clars = [];
  for (const j of jxcf) {
    if (!usedCfAsBase && j.mainPdfs.length) {
      const t = (await textOf(j.mainPdfs, warnings)).map(x => x.text).join('\n');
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
  const before = res.fields;
  res = applyClarifications(res, clars);
  void before;
  // 结构化信息（新点 PBZB）：以最新的包为准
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
  // 要点速览：以最新的正文为准（有答疑正文用答疑正文）
  let exText = fullText;
  for (const j of jxcf) if (j.mainPdfs.length && !usedCfAsBase) exText = (await textOf(j.mainPdfs, [])).map(x => x.text).join('\n');
  const ex = extractExtras(exText);
  if (latest) for (const a of latest.attachments || []) { const n = path.basename(a).replace(/\.[^.]+$/, ''); if (/承诺/.test(n) && !/公平竞争审查|招标人|第一责任人/.test(n) && !ex.commitments.some(c => c.replace(/[^\u4e00-\u9fa5]/g, '').includes(n.replace(/^吉安市落实吉薪即付|^招标文件/, '').replace(/[^\u4e00-\u9fa5]/g, '').slice(0, 6)))) ex.commitments.push(n + '（附件）'); }
  // 保证金到账截止：相对写法按（澄清后的）投标截止时间算出具体时间
  if (ex.fields['保证金截止']) {
    const d = ex.fields['保证金截止']; delete ex.fields['保证金截止'];
    const dl = res.fields['投标截止时间'] || res.fields['开标时间'];
    const dlStr = dl && (dl.iso || dl.value);
    let val = '';
    if (d.abs) val = d.abs;
    else if (dlStr && /\d{4}-\d{2}-\d{2}/.test(dlStr)) {
      const t = new Date(dlStr.replace(' ', 'T'));
      if (d.same) val = dlStr + '（同投标截止）';
      else {
        let n = d.relDays; while (n > 0) { t.setDate(t.getDate() - 1); if (!d.workday || (t.getDay() !== 0 && t.getDay() !== 6)) n--; }
        val = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(d.hour).padStart(2, '0')}:${String(d.min).padStart(2, '0')}`;
      }
    }
    if (val) res.fields['保证金截止'] = { value: val, iso: val.slice(0, 16), source: (ex.sources && ex.sources['保证金截止']) || '' };
  }
  for (const [k, v] of Object.entries(ex.fields)) if (!res.fields[k]) res.fields[k] = { value: v, source: (ex.sources && ex.sources[k]) || v };
  ex.special = extractSpecial(exText);
  res.extras = ex;
  res.naming = NAMING.detectNaming(exText, { 项目名称: res.fields['项目名称'] && res.fields['项目名称'].value, 招标人: res.fields['招标人'] && res.fields['招标人'].value });
  // 对应标讯表：用标讯里的人员要求/类型/开标日期来命名
  const pn = res.fields['项目名称'] && res.fields['项目名称'].value;
  const bx = matchBiaoxun(pn);
  if (bx) {
    res.bxMatch = bx;
    res.naming = { ...res.naming, insurance: bx.insurance || res.naming.insurance, type: bx.type || res.naming.type, county: res.naming.county || bx.county, town: res.naming.town || bx.town, fromBiaoxun: true };
    if (!res.fields['开标时间'] && bx.date) res.fields['开标时间'] = { value: `${bx.date} ${bx.time || '09:00'}`, iso: `${bx.date} ${bx.time || '09:00'}`, source: '标讯表' };
  }
  res.commitBook = CB.extractCommitBook(exText, { 工期: res.fields['工期'] && res.fields['工期'].value, 质量标准: res.fields['质量标准'] && res.fields['质量标准'].value });
  // 原文定位用的文件（新的在前）
  res.sourceFiles = [...jxcf.slice().reverse().flatMap(j => [...j.mainPdfs, ...j.notePdfs]), ...jxzf.slice().reverse().flatMap(j => j.mainPdfs), ...plainTender, ...plainClar];
  if (ex.commitments.length) res.sections = { '要交的承诺': ex.commitments, ...res.sections };
  res.jx = jxs.length ? {
    packages: jxs.map(j => ({ kind: j.kind, source: j.source, sourceName: j.sourceName, dir: j.dir, meta: j.meta, files: j.files })),
    catalog: latest ? latest.catalog : [],
    attachments: latest ? (latest.attachments || []) : [],
  } : null;
  res.warnings = warnings;
  res.textLength = fullText.length;
  res.clarText = clars.map(c => c.text).join('\n').slice(0, 30000);
  res.preview = fullText.slice(0, 200000);
  return res;
});

// 可选：AI 深度提取（用户自己配置的 OpenAI 兼容接口，如 DeepSeek/通义/Kimi）
h('ai:extract', async ({ text, clarText }) => {
  const ai = data.settings.ai || {};
  if (!ai.enabled || !ai.apiKey) throw new Error('未启用AI：请在「设置」里填写接口地址和密钥');
  const prompt = `你是资深招投标专员。阅读下面的招标文件（及澄清文件，澄清内容优先于原文），输出JSON，不要输出其它文字：
{"fields":{"项目名称":"","项目编号":"","标段":"","招标人":"","招标代理":"","项目地点":"","最高限价":"","投标保证金":"","工期":"","质量标准":"","投标截止时间":"YYYY-MM-DD HH:mm","开标时间":"YYYY-MM-DD HH:mm","开标地点":""},
"sections":{"资格要求":[],"★实质性/否决条款":[],"评分办法":[],"投标文件组成":[],"递交与密封要求":[],"业绩/人员/证书要求":[]},
"changes":["澄清文件改了什么，一条一句"]}
每条要求尽量引用原文、简洁；找不到填空字符串。
【招标文件】
${text.slice(0, 60000)}
【澄清文件】
${(clarText || '').slice(0, 15000)}`;
  const url = ai.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ai.apiKey },
    body: JSON.stringify({ model: ai.model, temperature: 0.1, messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' } }),
    signal: AbortSignal.timeout(180000),
  });
  if (!resp.ok) throw new Error('AI接口返回 ' + resp.status + '：' + (await resp.text()).slice(0, 200));
  const j = await resp.json();
  const content = j.choices[0].message.content.replace(/^```(json)?|```$/g, '').trim();
  return JSON.parse(content);
});

// ---------- 项目 ----------
h('project:save', p => {
  if (!p.id) { p.id = Date.now().toString(36); p.createdAt = new Date().toISOString(); }
  p.updatedAt = new Date().toISOString();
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
    out.push(W.createProjectFolder(s.projectRoot, name, s.subfolders));
  }
  return out;
});
// 报价文件：读投标总价
h('bid:readPrice', async f => { const t = await extractText(f); return readBidPrice(t.text); });

// ---------- 新点目录：逐节点生成文件 ----------
const nodeKey = s => String(s || '').replace(/\.[^.]+$/, '').replace(/^[\d.\s、_-]+/, '').replace(/[（(].*?[)）]/g, '').replace(/\s/g, '');
h('jx:build', async ({ project, values, outDir, exportPdf, useLibraryTemplates }) => {
  fs.mkdirSync(outDir, { recursive: true });
  const jx = project.jx || {};
  const userTpls = useLibraryTemplates === false ? [] : walk(data.settings.templateDir, ['.docx', '.doc', '.html', '.htm']);
  const findUserTpl = name => { const k = nodeKey(name); return k ? userTpls.find(t => nodeKey(path.basename(t.path)) === k) : null; };
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bw-jx-'));
  const jobs = [];
  for (const n of (jx.catalog || []).filter(n => n.kind === 'template')) {
    const u = findUserTpl(n.name);
    jobs.push({ title: `${n.no} ${W.sanitizeName(n.name)}`, src: u ? u.path : n.tpl, from: u ? '模板库：' + u.rel : '招标文件自带模板', node: n.no });
  }
  for (const a of jx.attachments || []) jobs.push({ title: '附件-' + W.sanitizeName(path.basename(a).replace(/\.[^.]+$/, '')), src: a, from: '招标附件', attach: true });
  // 需要转换的（.doc/.html）先一次性交给 Word/WPS 转 docx
  const conv = [];
  for (const j of jobs) {
    const ext = path.extname(j.src).toLowerCase();
    j.ext = ext;
    if (['.doc', '.html', '.htm'].includes(ext)) { j.conv = path.join(tmp, `${conv.length}.docx`); conv.push({ src: j.src, dst: j.conv, fmt: 'docx' }); }
  }
  let convRes = { ok: true, results: [] };
  if (conv.length) convRes = await OFFICE.convert(conv);
  const convOk = new Set((convRes.results || []).filter(r => r.ok).map(r => r.dst));
  const results = [];
  for (const j of jobs) {
    try {
      if (j.ext === '.pdf') { const d = path.join(outDir, j.title + '.pdf'); fs.copyFileSync(j.src, d); results.push({ ...j, dest: d, note: 'PDF原件，需打印签字盖章后扫描' }); continue; }
      let src = j.src;
      if (j.conv) {
        if (!convOk.has(j.conv)) {
          const d = path.join(outDir, j.title + (j.ext === '.doc' ? '.doc' : '.doc'));
          fs.copyFileSync(j.src, d);
          results.push({ ...j, dest: d, note: convRes.error === 'NO_OFFICE' || convRes.error === 'NOT_WINDOWS' ? '本机没检测到 Word/WPS，未自动填写，已原样放出，请手动填写' : '自动转换失败，已原样放出，请手动填写' });
          continue;
        }
        src = j.conv;
      }
      if (path.extname(src).toLowerCase() !== '.docx') { const d = path.join(outDir, j.title + path.extname(src)); fs.copyFileSync(src, d); results.push({ ...j, dest: d }); continue; }
      const d = path.join(outDir, j.title + '.docx');
      const r = await fillTemplate(src, d, values);
      results.push({ ...j, dest: d, filled: r.filled, unfilled: r.unfilled });
    } catch (e) { results.push({ ...j, error: e.message }); }
  }
  if (exportPdf) {
    const docs = results.filter(r => r.dest && /\.docx$/i.test(r.dest));
    const pr = await OFFICE.convert(docs.map(r => ({ src: r.dest, dst: r.dest.replace(/\.docx$/i, '.pdf'), fmt: 'pdf' })));
    const okSet = new Set((pr.results || []).filter(x => x.ok).map(x => x.dst));
    for (const r of docs) r.pdf = okSet.has(r.dest.replace(/\.docx$/i, '.pdf')) ? r.dest.replace(/\.docx$/i, '.pdf') : null;
    if (!pr.ok) results.pdfError = pr.error;
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  return { results: results.map(r => ({ title: r.title, from: r.from, dest: r.dest, pdf: r.pdf, note: r.note, error: r.error, filled: r.filled, unfilled: r.unfilled })), office: convRes.app || null, officeError: convRes.ok ? null : convRes.error };
});

// 图片 → PDF（扫描件节点）：用隐藏窗口打印，A4 每页一张、居中等比缩放
h('pdf:fromImages', async ({ dest, images }) => {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bw-pdf-'));
  try {
    const names = images.map((u, i) => {
      const buf = Buffer.from(u);
      const ext = buf[0] === 0x89 ? '.png' : '.jpg';
      const n = `p${i}${ext}`; fs.writeFileSync(path.join(tmp, n), buf); return n;
    });
    const html = `<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:0}html,body{margin:0;padding:0}
.p{width:210mm;height:296.5mm;display:flex;align-items:center;justify-content:center;page-break-after:always;overflow:hidden}
.p:last-child{page-break-after:auto}img{max-width:198mm;max-height:284mm;object-fit:contain}</style>
${names.map(n => `<div class="p"><img src="${n}"></div>`).join('')}`;
    const hp = path.join(tmp, 'index.html'); fs.writeFileSync(hp, html);
    const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await w.loadFile(hp);
    await w.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.complete?1:new Promise(r=>{i.onload=i.onerror=r})))');
    const pdf = await w.webContents.printToPDF({ pageSize: 'A4', margins: { marginType: 'none' }, printBackground: true, preferCSSPageSize: true });
    w.destroy();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, pdf);
    return { dest, pages: names.length };
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
});

h('office:test', async () => {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bw-ot-'));
  const src = path.join(tmp, 't.html'); fs.writeFileSync(src, '<html><body><p>测试</p></body></html>', 'utf8');
  const r = await OFFICE.convert([{ src, dst: path.join(tmp, 't.docx'), fmt: 'docx' }], 120000);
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
  return dest;
});
// 已知名称：工具里做过的项目（招标人、项目名称）+ 标讯表项目名称，旧文件里原样出现就认出来（2026-12-01）
function knownNames() {
  const 招标人 = new Set(), 项目名称 = new Set();
  const d = data || {};
  for (const p of d.projects || []) { const f = p.fields || {}; if (f['招标人']) 招标人.add(String(f['招标人'])); if (f['项目名称']) 项目名称.add(String(f['项目名称'])); }
  for (const it of ((d.biaoxun || {}).items || [])) if (it.name) 项目名称.add(String(it.name));
  return { 招标人: [...招标人], 项目名称: [...项目名称] };
}
h('reuse:analyze', ({ sources }) => REUSE.analyze(sources, knownNames()));
// 套用时顺带填的空白：只填这几项（空白承诺书的「（招标单位）：」「参加贵单位____工程投标」「年 月 日」等，2026-12-01）
const REUSE_BLANK_KEYS = ['招标人', '项目名称', '项目编号', '标段', '标段编号', '投标人名称', '法定代表人', '项目地点', '投标日期'];
h('reuse:apply', async ({ sources, destRoot, pairs, values, includeSub }) => {
  const files = REUSE.expandSources(sources);
  const usePairs = (pairs || []).filter(p => p.old && p.new !== undefined && p.new !== null && String(p.new) !== '' && REUSE.pairUsable(p.old, p.new))
    .sort((a, b) => b.old.length - a.old.length);
  // 勾了但不能用的（新值里包含旧值）：告诉用户，不能悄悄丢掉（2026-11-26）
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
        // 老 .doc：交给 Word/WPS 在原文件里查找替换（保持 .doc 格式）
        let text = '';
        try { const WE = require('word-extractor'); text = (await new WE().extract(dest)).getBody(); } catch { /* ignore */ }
        const ph = REUSE.placeholdersIn(text);
        const jobPairs = [
          // l/r/m：Word/WPS 找到整段旧文字后只换中间变了的字（前后不动，下划线不会扩散）；日期仍整段换
          ...usePairs.filter(p => text.replace(/\s/g, '').includes(p.old.replace(/\s/g, ''))).map(p => {
            const d = p.key === '日期' || /\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(String(p.new)) ? null : narrowDiff(p.old, String(p.new));
            if (!d) return { k: p.old, v: String(p.new), skip: DATE_KEEP.source }; // 日期：前面是「成立时间」等的不换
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
    const r = await OFFICE.convert(oleJobs.map(j => j.task));
    if (!r.ok) officeError = r.error;
    const byDst = Object.fromEntries((r.results || []).map(x => [path.resolve(x.src), x]));
    for (const j of oleJobs) {
      const x = byDst[path.resolve(j.task.src)];
      if (x && x.ok) { j.item.filled = { 'Word/WPS替换': x.replaced || 0 }; }
      else j.item.error = r.ok ? ('Word/WPS 替换失败：' + ((x && x.error) || '未知')) : (r.error === 'NO_OFFICE' || r.error === 'NOT_WINDOWS' ? '老 .doc 文件需要本机 Word/WPS 才能修改，已原样复制，请手动修改' : '调用 Word/WPS 失败：' + r.error);
      delete j.item.pending;
    }
  }
  // 复查：输出文件里还残留旧内容吗
  const olds = usePairs.map(p => p.old.replace(/\s/g, ''));
  const nk = x => String(x || '').replace(/\s/g, '');
  for (const r of results) {
    if (!r.dest || r.copied || r.error) continue;
    try {
      let t = '';
      const kind = REUSE.expandSources([r.dest])[0];
      if (kind && kind.kind === 'zip' && kind.ext !== '.xlsx') t = (await require('mammoth').extractRawText({ path: r.dest })).value;
      else if (kind && kind.kind === 'ole') t = (await new (require('word-extractor'))().extract(r.dest)).getBody();
      const flat = t.replace(/\s/g, '');
      r.leftover = olds.filter(o => flat.includes(o));
      const ph = REUSE.placeholdersIn(t); if (ph.length) r.unfilled = ph;
      // 信函类文件改完后应该出现新的招标人/项目名称；没有就提醒核对，不说「无需修改」（2026-12-01）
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

// ---------- 等级要求：承诺函截图 ----------
h('docx:images', file => { const r = DJ.readImages(file); return { texts: r.texts, images: r.images.map(b => new Uint8Array(b)) }; });
async function htmlToPdf(html, dest) {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bw-h-'));
  const hp = path.join(tmp, 'i.html'); fs.writeFileSync(hp, html, 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await w.loadFile(hp);
  const pdf = await w.webContents.printToPDF({ pageSize: 'A4', margins: { marginType: 'custom', top: 1, bottom: 1, left: 1.25, right: 1.25 }, printBackground: true });
  w.destroy(); fs.writeFileSync(dest, pdf);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}
h('doc:toPdf', async ({ files }) => {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bw-pdfout-'));
  const tasks = files.map((f, i) => ({ src: f, dst: path.join(tmp, `${i}.pdf`), fmt: 'pdf' }));
  const r = await OFFICE.convert(tasks);
  const ok = new Set((r.results || []).filter(x => x.ok).map(x => path.resolve(x.dst)));
  const out = [];
  for (const t of tasks) {
    if (ok.has(path.resolve(t.dst)) && fs.existsSync(t.dst)) { out.push({ src: t.src, pdf: t.dst, method: r.app || 'office' }); continue; }
    // 没有 Word/WPS：用内置排版近似生成（版式可能和原文件略有差异）
    try {
      const mammoth = require('mammoth');
      const html = (await mammoth.convertToHtml({ path: t.src })).value;
      await htmlToPdf(`<!doctype html><meta charset="utf-8"><style>body{font-family:"SimSun","宋体",serif;font-size:15pt;line-height:1.75}h1,h2,p:first-child{text-align:center;font-weight:bold;font-size:20pt;text-indent:0}p{margin:0 0 .3em;text-indent:2em}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:4px}img{display:none}</style>${html}`, t.dst);
      out.push({ src: t.src, pdf: t.dst, method: 'builtin' });
    } catch (e) { out.push({ src: t.src, error: e.message }); }
  }
  return { results: out, officeError: r.ok ? null : r.error };
});
h('dengji:detect', ({ folder }) => {
  if (!folder || !fs.existsSync(folder)) return { dengji: null, docs: [] };
  const all = REUSE.expandSources([folder]);
  const dj = all.find(f => /等级要求/.test(path.basename(f.rel)) && /\.(docx?|wps)$/i.test(f.rel));
  const docs = all.filter(f => !/[\\/]/.test(f.rel) && /\.(docx?|wps)$/i.test(f.rel) && f.kind !== 'other').map(f => f.path);
  return { dengji: dj ? dj.path : null, docs };
});
h('dengji:build', async ({ dest, texts, images, src, keep, newImages }) => {
  if (fs.existsSync(dest)) { // 覆盖前备份一份
    const bdir = path.join(path.dirname(dest), '_更新前备份'); fs.mkdirSync(bdir, { recursive: true });
    const stamp = localStamp();
    fs.copyFileSync(dest, path.join(bdir, path.basename(dest).replace(/(\.[^.]+)$/, `-${stamp}$1`)));
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // 优先在原文件上直接改（保留原排版）；原文件不是 docx 格式时才重新生成
  if (src && keep && REUSE.expandSources([src])[0].kind === 'zip') {
    const srcCopy = path.join(require('os').tmpdir(), 'bw-dj-src-' + Date.now() + '.docx');
    fs.copyFileSync(path.resolve(src) === path.resolve(dest) && fs.existsSync(path.join(path.dirname(dest), '_更新前备份')) ? src : src, srcCopy);
    const r = DJ.editInPlace(srcCopy, dest, keep, (newImages || []).map(u => Buffer.from(u)));
    try { fs.unlinkSync(srcCopy); } catch { /* ignore */ }
    return { ...r, pages: r.kept + r.added };
  }
  const out = await composeImagePages(dest, { headTexts: texts, images: images.map(u => Buffer.from(u)) });
  return { ...out, note: '原等级要求不是 docx 格式，已重新生成（排版可能和原文件不同）' };
});

// ---------- 原文定位：打开PDF并跳到对应页 ----------
const pageCache = new Map();
const normT = t => String(t || '').replace(/[\s　☑□]/g, '');
let viewer = null;
h('src:open', async ({ files, snippet }) => {
  const sn = normT(snippet).replace(/…$/, '');
  const pdfs = (files || []).filter(f => /\.pdf$/i.test(f) && fs.existsSync(f));
  let hit = null;
  outer: for (const len of [40, 24, 14, 8]) {
    const key = sn.slice(0, len); if (key.length < 4) continue;
    for (const f of pdfs) {
      if (!pageCache.has(f)) { const t = await extractText(f); pageCache.set(f, (t.pageTexts || [t.text]).map(normT)); }
      const pages = pageCache.get(f);
      // 跳过目录页：优先取最后一个以外的「正文」命中——取第一个非目录命中
      const idx = pages.map((p, i) => (p.includes(key) ? i : -1)).filter(i => i >= 0);
      const good = idx.find(i => !/目录|\.{6,}|…{3,}/.test(pages[i].slice(0, 200))) ?? idx[0];
      if (good !== undefined) { hit = { file: f, page: good + 1 }; break outer; }
    }
  }
  const target = hit || (pdfs[0] ? { file: pdfs[0], page: 1 } : null);
  if (!target) {
    const any = (files || []).find(f => fs.existsSync(f)); if (any) shell.openPath(any);
    return { found: false };
  }
  if (!viewer || viewer.isDestroyed()) {
    viewer = new BrowserWindow({ width: 1000, height: 920, title: '原文', icon: appIcon, webPreferences: { plugins: true } });
    viewer.setMenu(null);
  }
  await viewer.loadURL(pathToFileURL(target.file).href + '#page=' + target.page);
  viewer.setTitle(`原文：${path.basename(target.file)} 第${target.page}页`);
  viewer.show(); viewer.focus();
  return { found: !!hit, file: target.file, page: target.page };
});

// ---------- 投标承诺书 ----------
h('commit:detect', async ({ folder }) => {
  if (!folder || !fs.existsSync(folder)) return null;
  const words = REUSE.expandSources([folder]).filter(x => /\.(docx?|wps)$/i.test(x.rel) && x.kind !== 'other' && !/_更新前备份|[\\/]~\$|^~\$/.test(x.rel));
  const f = words.find(x => /投标承诺书/.test(path.basename(x.rel)));
  if (f) return f.path;
  // 投标承诺书常放在「商务标」「投标文件」等大文件里：按内容找带承诺书表格（第3、4项延误赔偿）的 Word，商务标优先
  const order = words.slice().sort((a, b) => (/商务/.test(path.basename(b.rel)) ? 1 : 0) - (/商务/.test(path.basename(a.rel)) ? 1 : 0));
  for (const x of order) {
    try {
      const o = await readCommitOrig(x.path);
      if (o[3] !== undefined && o[4] !== undefined && Object.keys(o).length >= 6) return x.path;
    } catch { /* 读不了的跳过 */ }
  }
  return null;
});
async function readCommitOrig(src) {
  try { if (REUSE.expandSources([src])[0].kind === 'zip') return CB.readDocxOrig(src); } catch { /* 不是 docx，往下用 word-extractor */ }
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
    // 招标文件没读到这一项、而原文件里是上个项目的具体数字：沿用了旧数字，界面要提醒核对（2026-11-26）
    return { no: R.no, label: R.label, orig: o, value: nv, changed, found, stale: !found && !changed && /\d/.test(String(o)) };
  });
});
h('commit:fill', async ({ src, dest, rows }) => {
  // 原文件每格的原文：只把变了的字换掉，其余文字和格式（下划线等）不动
  const orig = await readCommitOrig(src);
  const use = rows.filter(r => r.value !== null && r.value !== undefined && String(r.value).trim() !== '' && !/^姓名：\s*$/.test(r.value) && (orig[r.no] === undefined || String(orig[r.no]).replace(/\s/g, '') !== String(r.value).replace(/\s/g, '')));
  if (!use.length) return { dest: src, method: 'none', filled: 0, note: '招标文件里读到的内容和原文件一致，没有需要修改的格子' };
  if (fs.existsSync(dest)) { const bdir = path.join(path.dirname(dest), '_更新前备份'); fs.mkdirSync(bdir, { recursive: true }); fs.copyFileSync(dest, path.join(bdir, path.basename(dest).replace(/(\.[^.]+)$/, `-${localStamp()}$1`))); }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
  const kind = REUSE.expandSources([dest])[0].kind;
  const label = no => '第' + no + '项';
  if (kind === 'zip') {
    const r = CB.fillCommitDocx(dest, dest, use);
    const notes = [];
    if (r.miss.length) notes.push(`${r.miss.map(label).join('、')}在表格里没找到对应的行，没改`);
    if (r.rewritten.length) notes.push(`${r.rewritten.map(label).join('、')}没法逐字替换，已整格重写（去掉了下划线），请打开看一下`);
    return { dest, method: 'docx', filled: r.filled, note: notes.join('；') };
  }
  const nk = s => String(s).replace(/\s/g, '');
  const fesc = s => String(s).replace(/\^/g, '^^');
  const cells = use.map(x => {
    const known = orig[x.no] !== undefined;
    const co = CB.cellOps(known ? orig[x.no] : '', x.value);
    return { no: x.no, k: nk(x.label), k2: nk(x.label).slice(0, 2),
      ops: known && co.ops ? co.ops.map(o => ({ find: fesc(o.find), left: o.left, right: o.right, nth: o.nth || 0, repl: o.repl.replace(/\n/g, '\r') })) : null,
      full: String(x.value).replace(/\r?\n/g, '\r'), clearU: !known || !!co.ops || !!co.clearU };
  });
  const r = await OFFICE.convert([{ src: dest, fmt: 'cellpatch', cells }]);
  const x = r.results && r.results[0];
  if (r.ok && x && x.ok) {
    const fb = [].concat(x.fallback || []), miss = [].concat(x.miss || []);
    const notes = [];
    if (miss.length) notes.push(`${miss.map(label).join('、')}在表格里没找到对应的行，没改`);
    if (fb.length) notes.push(`${fb.map(label).join('、')}没法逐字替换，已整格重写（去掉了下划线），请打开看一下`);
    return { dest, method: r.app, filled: x.replaced, note: notes.join('；') };
  }
  // 没有 Word/WPS 或失败：按原样式重建（docx 内容，文件名不变）
  let notes = [];
  try {
    const t = (await new (require('word-extractor'))().extract(src)).getBody();
    notes = t.split('\n').filter(l => /^\s*(注|\d+\.)/.test(l) && /填写|承诺|要求/.test(l)).map(l => l.trim());
  } catch { /* ignore */ }
  const all = CB.ROWS.map(rr => ({ ...rr, value: (use.find(u => u.no === rr.no) || {}).value ?? orig[rr.no] ?? '' }));
  await CB.buildCommitDocx(dest, all, notes);
  return { dest, method: 'rebuilt', filled: use.length, note: r.ok ? 'Word/WPS 没能改原文件，已按原表格样式重建' : '本机没检测到 Word/WPS，已按原表格样式重建（内容齐全，排版和原文件略有差异）' };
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
  return dest;
});

// ---------- 标讯表 ----------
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
h('bx:import', async ({ file }) => {
  const items = await BX.parseBiaoxun(file);
  data.biaoxun = { file, name: path.basename(file), importedAt: new Date().toISOString(), items };
  save();
  return data.biaoxun;
});
h('bx:get', () => data.biaoxun || { items: [] });
// 清空导入的标讯表（只清软件里的标讯数据；已经用标讯建好的项目、文件夹和电脑上的标讯 xlsx 都不动）
h('bx:clear', () => { data.biaoxun = { file: '', name: '', importedAt: '', items: [] }; save(); return true; });
h('bx:match', ({ name }) => matchBiaoxun(name));
h('shell:url', url => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return true; });
h('bx:create', async ({ items }) => {
  const s = data.settings; const out = [];
  for (const it of items) {
    const md = it.date ? it.date.split('-').map(Number) : null;
    const name = NAMING.buildName({ date: md ? `${md[1]}.${md[2]}` : '', county: it.county, town: it.town, type: it.type, manager: '', insurance: it.insurance }) || W.sanitizeName(it.name);
    const dir = W.createProjectFolder(s.projectRoot, name, s.subfolders);
    const p = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(), name: it.name, status: '准备中',
      tenderFiles: [], clarFiles: [], fieldsMeta: {}, sections: {}, changes: [], custom: {}, bid: { 投标报价: '', 投标日期: it.date || '' }, folder: dir,
      fields: { 项目名称: it.name, 开标时间: it.date ? `${it.date} ${it.time || '09:00'}` : '', 投标截止时间: it.date ? `${it.date} ${it.time || '09:00'}` : '', 最高限价: it.amount ? it.amount + '万元' : '', 投标保证金: it.deposit ? it.deposit + '万元' : '', 工期: it.days ? it.days + '日历天' : '', 资质要求: it.qual, 人员要求: it.req, 评标办法: it.method, 项目负责人答辩: it.defense },
      naming: { county: it.county, town: it.town, type: it.type, insurance: it.insurance, people: it.people, fromBiaoxun: true },
      bxMatch: it,
    };
    data.projects.unshift(p); out.push({ name: it.name, dir });
  }
  save();
  return { created: out, projects: data.projects };
});

h('names:fromFile', async f => W.namesFromText((await extractText(f)).text));
h('req:export', async ({ project, dest }) => W.exportRequirements(dest, project));

// ---------- 模板 ----------
function walk(dir, exts, out = [], base = dir) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('~$') || ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, exts, out, base);
    else if (exts.includes(path.extname(ent.name).toLowerCase())) out.push({ path: full, rel: path.relative(base, full), ext: path.extname(ent.name).toLowerCase() });
  }
  return out;
}
h('template:list', () => walk(data.settings.templateDir, ['.docx', '.xlsx', '.doc', '.xls']).sort((a, b) => a.rel.localeCompare(b.rel, 'zh-CN', { numeric: true })));
h('template:import', files => W.copyInto(files, data.settings.templateDir));
h('template:fill', async ({ templates, values, destDir }) => {
  fs.mkdirSync(destDir, { recursive: true });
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
// 删除模板 / 模板套装 / 资料：移到回收站（可以从回收站还原）；只允许删模板库、资料库文件夹里面的东西（2026-11-25）
h('file:trash', async ({ paths, libIds }) => {
  const roots = [data.settings.templateDir, data.settings.libraryDir].filter(Boolean).map(r => path.resolve(r));
  const list = [...(paths || []), ...(libIds || []).map(id => path.join(data.settings.libraryDir, ...String(id).split('/')))];
  const done = [];
  for (const p of list) {
    const full = path.resolve(p);
    if (!roots.some(r => full.startsWith(r + path.sep))) throw new Error('只能删除模板库、资料库里面的文件');
    if (!fs.existsSync(full)) continue;
    await shell.trashItem(full); done.push(full);
  }
  for (const id of libIds || []) delete data.libraryMeta[id];
  if ((libIds || []).length) save();
  return done;
});
// ---------- 人员库 ----------
const personsRoot = () => path.join(path.dirname(data.settings.libraryDir), '人员库');
const claimedLibIds = () => new Set((data.persons || []).flatMap(p => (p.certs || []).map(c => c.libId).filter(Boolean)));
// 资料库条目（去掉已认领到人员的）+ 人员证件虚拟条目；withMonthly=true 时再加上每月更新文件的最新一份（拼证明文件用）
function libItemsAll(withMonthly) {
  const claimed = claimedLibIds();
  const items = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta).filter(i => !claimed.has(i.id));
  items.push(...PS.virtualItems(data.persons));
  if (withMonthly) for (const m of data.monthly.items || []) {
    const l = MO.latest(m, 0); if (!l) continue;
    items.push({ id: 'monthly:' + m.id, category: '05 信用查询截图', name: `${m.name}（${l.date}）`, files: l.files, expiry: '', tags: '', status: 'none', virtual: true, monthlyId: m.id, date: l.date });
  }
  return items;
}
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const inRoot = (root, p) => { const r = path.resolve(root), f = path.resolve(p); return f === r || f.startsWith(r + path.sep); };
async function trashIfIn(root, files) { for (const f of files || []) if (inRoot(root, f) && fs.existsSync(f)) await shell.trashItem(path.resolve(f)); }
h('person:list', () => ({ persons: data.persons || [], types: PS.CERT_TYPES, roles: PS.ROLES.map(r => r[0]) }));
h('person:save', p => {
  const name = String(p.name || '').trim(); if (!name) throw new Error('姓名不能为空');
  if ((data.persons || []).some(x => x.name === name && x.id !== p.id)) throw new Error('已经有一位叫「' + name + '」的人员了（同名请在姓名后加区分，如 张三(工程部)）');
  let cur = (data.persons || []).find(x => x.id === p.id);
  if (!cur) { cur = { id: uid('p'), certs: [] }; data.persons.push(cur); }
  Object.assign(cur, { name, role: String(p.role || '').trim(), phone: String(p.phone || '').trim(), note: String(p.note || '').trim() });
  save(); return data.persons;
});
h('person:delete', async id => {
  const p = data.persons.find(x => x.id === id); if (!p) return data.persons;
  for (const c of p.certs || []) if (!c.libId) await trashIfIn(personsRoot(), c.files);
  data.persons = data.persons.filter(x => x.id !== id); save(); return data.persons;
});
function addCertTo(p, cert, files) {
  if (!files || !files.length) throw new Error('请选择证件文件');
  const type = PS.CERT_TYPES.includes(cert.type) ? cert.type : '其他';
  const out = W.copyInto(files, PS.certDir(personsRoot(), p, type));
  p.certs.push({ id: uid('c'), type, label: String(cert.label || '').trim(), no: String(cert.no || '').trim(), issued: cert.issued || '', expiry: cert.expiry || '', month: cert.month || '', files: out, addedAt: Date.now() });
  return p;
}
h('person:addCert', ({ personId, cert, files }) => {
  const p = data.persons.find(x => x.id === personId); if (!p) throw new Error('找不到人员');
  addCertTo(p, cert, files); save(); return p;
});
h('person:editCert', ({ personId, certId, cert }) => {
  const p = data.persons.find(x => x.id === personId); const c = p && p.certs.find(x => x.id === certId); if (!c) throw new Error('找不到证件');
  Object.assign(c, { label: String(cert.label || '').trim(), no: String(cert.no || '').trim(), expiry: cert.expiry || '', month: cert.month || '' });
  if (PS.CERT_TYPES.includes(cert.type)) c.type = cert.type;
  save(); return p;
});
h('person:delCert', async ({ personId, certId }) => {
  const p = data.persons.find(x => x.id === personId); const c = p && p.certs.find(x => x.id === certId); if (!c) return p;
  if (!c.libId) await trashIfIn(personsRoot(), c.files);
  p.certs = p.certs.filter(x => x.id !== certId); save(); return p;
});
// 从资料库认领：文件名里含该人姓名的资料（只在「09 人员证书」「10 法人与授权」里找），原文件不动，认领后只在人员库里出现
h('person:claim', ({ personId, ids }) => {
  const p = data.persons.find(x => x.id === personId); if (!p) throw new Error('找不到人员');
  const claimed = claimedLibIds();
  const cands = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta).filter(i => /^(09|10)\b/.test(i.category) && !claimed.has(i.id) && i.name.includes(p.name));
  if (!ids) return cands.map(i => ({ id: i.id, name: i.name, expiry: i.expiry, type: PS.typeOfText(i.name), files: i.files.length }));
  let n = 0;
  for (const i of cands) if (ids.includes(i.id)) { p.certs.push({ id: uid('c'), type: PS.typeOfText(i.name), label: '', no: '', issued: '', expiry: i.expiry || '', month: (i.name.match(/(20\d{2})[-年.](\d{1,2})月?/) || []).slice(1, 3).join('-').replace(/-(\d)$/, '-0$1') || '', files: i.files, libId: i.id, addedAt: Date.now() }); n++; }
  save(); return { n, person: p };
});
h('lib:scanAll', () => libItemsAll(true));
// 读招标文件要求 → 每个岗位要交什么 + 公司级月更文件；再按岗位名猜一个人员
h('persons:parseReq', ({ text }) => {
  const r = PS.parseRequirements(text);
  const mon = data.monthly.items || [];
  const company = r.company.map(c => { const m = mon.find(x => x.name.includes(c.key)); return { key: c.key, months: c.months, evidence: c.evidence, monthlyId: m ? m.id : '', monthlyName: m ? m.name : '' }; });
  const roles = r.roles.map(x => { const ps = (data.persons || []).filter(p => p.role === x.role); return { ...x, personId: ps.length === 1 ? ps[0].id : '' }; });
  return { roles, company };
});
// 应用：返回要勾选的条目 id、自动标题、缺失/过期/超时间窗提示
h('persons:apply', ({ roles, company, bidDate }) => {
  const ids = []; const titles = {}; const missing = []; const warn = [];
  const bid = MO.parseYmd(bidDate) || new Date();
  for (const r of roles || []) {
    const p = (data.persons || []).find(x => x.id === r.personId);
    if (!p) { missing.push(`${r.role}：还没有指派人员`); continue; }
    const a = PS.applyRole(p, r.role, r.needs || [], +r.months || 0);
    ids.push(...a.ids); Object.assign(titles, a.titles); missing.push(...a.missing.map(m => `${r.role} ${m}`));
    for (const id of a.ids) { const c = p.certs.find(x => `person:${p.id}:${x.id}` === id); const e = c && MO.parseYmd(c.expiry); if (e && e < bid) warn.push(`${p.name} 的「${c.label || c.type}」有效期至 ${c.expiry}，开标日（${MO.ymd(bid)}）前已过期`); }
  }
  for (const c of company || []) {
    const m = (data.monthly.items || []).find(x => x.id === c.monthlyId);
    if (!m) { missing.push(`公司「${c.key}」：月更清单里没有对应项，请先在「到期与月更」新增并上传`); continue; }
    const l = MO.latest(m, 0);
    if (!l) { missing.push(`公司「${m.name}」：还没上传过`); continue; }
    ids.push('monthly:' + m.id); titles['monthly:' + m.id] = `${m.name}（${l.date}）`;
    const win = (+c.months || 0) * 31;
    if (win && l.ageDays > win) warn.push(`「${m.name}」最新一份是 ${l.date}，超过招标文件要求的近${c.months}个月，请先更新`);
  }
  return { ids, titles, missing, warn };
});
// 某人当前被哪些在投项目占用（人员库展示）；某项目里的人员冲突（⑤页指派时提示）
h('person:occupancy', ({ personId, projectId }) => ({ list: OCC.occupancyOf(personId, data.projects), conflicts: projectId ? OCC.conflictsFor(projectId, data.projects) : [] }));
h('project:disqualify', p => DQ.disqualifyCheck(p));
h('price:check', a => PC.priceCheck(a));
// ---------- 业绩库（v1.7.5） ----------
const achRoot = () => path.join(path.dirname(data.settings.libraryDir), '业绩库');
h('ach:list', () => data.achievements || []);
h('ach:save', ({ ach, files }) => {
  const name = String(ach.name || '').trim(); if (!name) throw new Error('项目名称不能为空');
  data.achievements = data.achievements || [];
  let cur = ach.id && data.achievements.find(x => x.id === ach.id);
  if (!cur) { cur = { id: uid('a'), files: [], addedAt: Date.now() }; data.achievements.unshift(cur); }
  Object.assign(cur, { name, owner: String(ach.owner || '').trim(), amount: +ach.amount || 0, signDate: ach.signDate || '', doneDate: ach.doneDate || '', category: String(ach.category || '').trim(), note: String(ach.note || '').trim() });
  if (files && files.length) cur.files = [...(cur.files || []), ...W.copyInto(files, path.join(achRoot(), W.sanitizeName(name).slice(0, 60)))];
  save(); return data.achievements;
});
h('ach:delete', async id => {
  const a = (data.achievements || []).find(x => x.id === id); if (!a) return data.achievements || [];
  await trashIfIn(achRoot(), a.files); data.achievements = data.achievements.filter(x => x.id !== id); save(); return data.achievements;
});
// 按招标文件对业绩的要求筛选
h('ach:match', ({ sections, fields }) => {
  const lines = [...(sections['资格要求'] || []), ...(sections['业绩/人员/证书要求'] || []), ...(sections['评分办法'] || []), ...(sections['★实质性/否决条款'] || [])];
  const req = ACH.parseAchReq(lines);
  const bid = PRE.bidDateOf(fields);
  return { req, ...ACH.matchAch(data.achievements || [], req, bid) };
});
// 导出投标包（v1.7.7）：按「⑤ 资料整合」里勾选的顺序，编号复制到一个新文件夹，并生成目录清单（只复制，不动原文件）
h('project:exportPack', async ({ name, composeOrder, destParent }) => {
  const byId = Object.fromEntries(libItemsAll(true).map(i => [i.id, i]));
  const { plan, missing, count } = PACK.planPack(composeOrder, byId);
  if (!plan.length) throw new Error('「⑤ 资料整合」里还没有勾选要交的文件');
  const dir = path.join(destParent, PACK.safe(name || '项目') + '-投标包');
  let d = dir, k = 2; while (fs.existsSync(d)) d = `${dir}(${k++})`;
  fs.mkdirSync(d, { recursive: true });
  for (const p of plan) for (const f of p.files) { const to = path.join(d, f.dest); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(f.src, to); }
  fs.writeFileSync(path.join(d, '目录清单.txt'), '\ufeff' + PACK.indexText(name || '项目', plan, missing, MO.ymd(new Date())));
  return { dir: d, count, missing };
});
// 投标前自检（v1.7.2）：核对岗位证件/月更文件/证照有效期/资格证明勾选
h('project:precheck', ({ id, fields, persReq, composeOrder, sections, bid, disq, priceCheck }) => {
  const library = W.scanLibrary(data.settings.libraryDir, data.categories, data.libraryMeta);
  return PRE.precheck({ id, fields, persReq, composeOrder, sections, bid, disq, priceCheck }, { achievements: data.achievements || [], projects: data.projects, persons: data.persons || [], monthly: data.monthly.items || [], library, now: new Date() });
});
// ---------- 文件放进来自动分析（OCR + 文字识别） ----------
let ocrWorker = null;
async function getOcr() {
  if (!ocrWorker) {
    const T = require('tesseract.js'); const nm = path.join(__dirname, 'node_modules');
    // Electron 里 tesseract.js 会把语言包当网络地址去 fetch；这里先把本地语言包解压进缓存目录，让它直接读缓存
    const cache = path.join(app.getPath('userData'), 'ocr-cache'); fs.mkdirSync(cache, { recursive: true });
    const td = path.join(cache, 'chi_sim.traineddata');
    if (!fs.existsSync(td) || fs.statSync(td).size < 1e6) fs.writeFileSync(td, require('zlib').gunzipSync(fs.readFileSync(path.join(nm, '@tesseract.js-data', 'chi_sim', '4.0.0_best_int', 'chi_sim.traineddata.gz'))));
    ocrWorker = await T.createWorker('chi_sim', 1, { corePath: path.join(nm, 'tesseract.js-core'), cachePath: cache });
  }
  return ocrWorker;
}
app.on('before-quit', () => { if (ocrWorker) ocrWorker.terminate().catch(() => {}); });
const IMG_EXT = ['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif'];
async function ocrBuffer(buf) {
  const { nativeImage } = require('electron');
  let img = nativeImage.createFromBuffer(buf);
  if (!img.isEmpty()) { const sz = img.getSize(); if (sz.width > 2400) img = img.resize({ width: 2400 }); buf = img.toPNG(); }
  const w = await getOcr(); const r = await w.recognize(buf); return r.data.text || '';
}
function analyzeWith(file, text, source) {
  let mtime = ''; try { mtime = MO.ymd(fs.statSync(file).mtime); } catch {}
  return AN.analyze(file, text, { source, mtime, persons: (data.persons || []).map(p => ({ id: p.id, name: p.name, role: p.role })), monthly: (data.monthly.items || []).map(m => ({ id: m.id, name: m.name })), categories: data.categories });
}
h('analyze:file', async ({ file }) => {
  const ext = path.extname(file).toLowerCase();
  if (IMG_EXT.includes(ext)) return analyzeWith(file, await ocrBuffer(fs.readFileSync(file)), 'ocr');
  if (['.pdf', '.docx', '.doc'].includes(ext)) {
    let t = ''; try { t = (await extractText(file)).text; } catch (e) { console.error('analyze text', e.message); }
    if (t.replace(/\s/g, '').length >= 30) return analyzeWith(file, t, 'text');
    if (ext === '.pdf') return { file, needImages: true };
  }
  return analyzeWith(file, '', 'name');
});
h('analyze:buffers', async ({ file, buffers }) => {
  let text = ''; for (const b of buffers.slice(0, 2)) text += '\n' + await ocrBuffer(Buffer.from(b));
  return analyzeWith(file, text, 'ocr');
});
// 确认入库：rows 来自界面（人工核对/修改过的分析结果）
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
function expiryData() {
  const lib = libItemsAll(false);
  const remind = { ...MO.DEFAULT_REMIND, ...(data.monthly.remind || {}) };
  const sum = MO.expirySummary(lib, remind, new Date(), data.projects);
  const monthly = (data.monthly.items || []).map(it => ({ ...it, ...MO.monthlyStatus(it, new Date(), remind), latest: MO.latest(it, 0) }));
  return { ...sum, monthly, remind };
}
h('expiry:summary', () => expiryData());
h('monthly:save', ({ items, remind }) => {
  if (items) data.monthly.items = items.map(i => ({ id: i.id || 'm-' + Date.now() + Math.random().toString(36).slice(2, 5), name: String(i.name || '').trim(), period: MO.PERIOD_NAME[i.period] ? i.period : 'month', url: /^https?:\/\//.test(i.url || '') ? i.url : '', lastDate: i.lastDate || '', note: i.note || '', history: i.history || [] })).filter(i => i.name);
  if (remind) data.monthly.remind = { ...MO.DEFAULT_REMIND, ...remind };
  save(); return expiryData();
});
// 上传新版：文件复制进 资料库/月更文件/<名称>/<YYYY-MM>/，旧版保留；date 为你查询/出具的日期（默认今天）
function monthlyUploadTo(id, files, date) {
  const it = (data.monthly.items || []).find(i => i.id === id);
  if (!it) throw new Error('找不到这一项');
  if (!files || !files.length) throw new Error('没有选择文件');
  const d = MO.parseYmd(date) ? date : MO.ymd(new Date());
  const out = MO.archiveFiles(data.settings.libraryDir, it, files, d, W.copyInto);
  it.history = [...(it.history || []), { date: d, files: out }];
  if (!it.lastDate || d >= it.lastDate) it.lastDate = d;
}
h('monthly:upload', ({ id, files, date }) => { monthlyUploadTo(id, files, date); save(); return expiryData(); });
h('expiry:export', async ({ dest }) => {
  const ExcelJS = require('exceljs');
  const sum = expiryData();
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
  await wb.xlsx.writeFile(dest); return dest;
});
h('compose:build', async ({ dest, docTitle, projectName, sections, withToc }) => {
  const secs = sections.map(s => ({ ...s, images: (s.images || []).map(u => Buffer.from(u)) }));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await composeDocx(dest, { docTitle, projectName, sections: secs, withToc });
  return { dest, ...r };
});
