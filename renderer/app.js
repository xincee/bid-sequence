import * as pdfjs from '../node_modules/pdfjs-dist/build/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();

const api = window.api;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = p => String(p).split(/[\\/]/).pop();
// 工期天数：只认「N日历天/N天/N（日历天）」或纯数字，日期段（「2026年3月1日至…」）不算（与 lib/commitbook.js daysOf 一致，2026-11-26）
const daysOf = v => { const s = String(v || '').replace(/[\s,，]/g, ''); if (!s || /[年月]/.test(s)) return ''; const m = s.match(/(\d+)[（(]?(?:个)?(?:日历天|天|日)/) || (/^\d+$/.test(s) ? [0, s] : null); return m ? m[1] : ''; };
// 旧→新 能不能用：新值包含旧值的不换，但只是数字变了的（90→190）要换（与 lib/reuse.js pairUsable 一致，2026-11-26）
const pairUsable = (o, n) => { o = String(o ?? '').replace(/\s/g, ''); n = String(n ?? '').replace(/\s/g, ''); if (!o || !n || o === n) return false; if (!n.includes(o)) return true; const sk = x => x.replace(/\d[\d.,]*/g, '#'); return /\d/.test(o) && sk(o) === sk(n); };
const joinP = (a, b) => a.replace(/[\\/]+$/, '') + (a.includes('\\') ? '\\' : '/') + b;
const uiIcon = name => `<svg class="icon icon-inline" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const statusIcons = { red: 'error', orange: 'warning', green: 'check' };

let S = {};          // app state from main
let P = null;        // current project
let library = [];    // scanned library (used by library & s5)
let templates = [];
let _projSeq = 0;    // monotonic counter for async race safety
const isStaleProj = (seq, pid) => !P || _projSeq !== seq || (pid && P.id !== pid);

const fmtBytes = b => {
  if (!Number.isFinite(b) || b <= 0) return '';
  return b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
};
const todayStr = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };

// 统一文件操作按钮：预览 / 打开 / 定位目录
function fileActionsHtml(filePath, { showName = false } = {}) {
  if (!filePath) return '';
  const p = escH(filePath);
  return `<span class="file-row-actions">${showName ? `<span class="file-name mono" title="${p}">${escH(base(filePath))}</span>` : ''}<button type="button" class="sm" data-fpreview="${p}">预览</button><button type="button" class="sm" data-fopen="${p}">打开</button><button type="button" class="sm" data-fshow="${p}">定位目录</button></span>`;
}
function fileListHtml(files) {
  const arr = (files || []).filter(Boolean);
  if (!arr.length) return '<span class="tip">无文件</span>';
  return `<div class="file-attach-list">${arr.map(f => `<div class="file-attach-row">${fileActionsHtml(f, { showName: true })}</div>`).join('')}</div>`;
}
function wireFileActions(root = document) {
  root.querySelectorAll('[data-fpreview]').forEach(b => { b.onclick = e => { e.stopPropagation(); previewFile(b.dataset.fpreview); }; });
  root.querySelectorAll('[data-fopen]').forEach(b => { b.onclick = e => { e.stopPropagation(); api.call('shell:open', b.dataset.fopen); }; });
  root.querySelectorAll('[data-fshow]').forEach(b => { b.onclick = e => { e.stopPropagation(); api.call('shell:show', b.dataset.fshow); }; });
}

let _previewUrls = [];
function cleanupPreview() {
  for (const u of _previewUrls) try { URL.revokeObjectURL(u); } catch {}
  _previewUrls = [];
  const body = $('#previewBody');
  if (body) body.innerHTML = '';
}
async function previewFile(filePath) {
  if (!filePath) return;
  const dlg = $('#previewDlg');
  const body = $('#previewBody');
  cleanupPreview();
  $('#previewTitle').textContent = base(filePath);
  $('#btnPrevOpen').onclick = () => api.call('shell:open', filePath);
  $('#btnPrevShow').onclick = () => api.call('shell:show', filePath);
  $('#btnPrevClose').onclick = () => dlg.close();
  dlg.onclose = cleanupPreview;
  body.innerHTML = '<p class="progress">正在加载预览…</p>';
  if (!dlg.open) dlg.showModal();
  const ext = String(filePath).toLowerCase().split('.').pop();
  try {
    if (['doc', 'docx', 'wps', 'xls', 'xlsx', 'jxzf', 'jxcf', 'bidpkg'].includes(ext)) {
      body.innerHTML = `<div class="warn" style="width:100%">该格式（.${escH(ext)}）暂不支持弹窗内直接渲染，请点击右上角「用默认程序打开」查看完整排版，或「定位目录」。</div>`;
      return;
    }
    const raw = await api.call('file:read', filePath);
    const u8 = new Uint8Array(raw);
    if (['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp'].includes(ext)) {
      const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : 'image/jpeg';
      const url = URL.createObjectURL(new Blob([u8], { type: mime }));
      _previewUrls.push(url);
      body.innerHTML = `<img src="${url}" alt="${escH(base(filePath))}">`;
      return;
    }
    if (ext === 'pdf') {
      const doc = await pdfjs.getDocument({ data: u8 }).promise;
      body.innerHTML = `<p class="tip">共 ${doc.numPages} 页</p>`;
      const maxRender = Math.min(doc.numPages, 30);
      for (let i = 1; i <= maxRender; i++) {
        const page = await doc.getPage(i);
        const vp0 = page.getViewport({ scale: 1 });
        const scale = Math.min(1.6, 900 / Math.max(1, vp0.width));
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        body.appendChild(c);
      }
      if (doc.numPages > maxRender) body.insertAdjacentHTML('beforeend', `<p class="tip">仅预览前 ${maxRender} 页（共 ${doc.numPages} 页），完整阅读请点「用默认程序打开」。</p>`);
      await doc.destroy();
      return;
    }
    let text = new TextDecoder('utf-8', { fatal: false }).decode(u8);
    if (text.includes('\uFFFD')) { try { text = new TextDecoder('gbk').decode(u8); } catch {} }
    body.innerHTML = `<pre>${escH(text.slice(0, 80000))}</pre>`;
  } catch (e) {
    body.innerHTML = `<div class="err" style="width:100%">预览失败：${escH(e.message)}。可点击右上角「用默认程序打开」。</div>`;
  }
}

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms); }
async function run(btn, fn) {
  const b = typeof btn === 'string' ? $(btn) : btn;
  const old = b ? [...b.childNodes] : [];
  if (b) { b.disabled = true; b.textContent = '处理中…'; }
  try { return await fn(); }
  catch (e) { console.error(e); toast('出错了：' + e.message, 5000); }
  finally { if (b) { b.disabled = false; b.replaceChildren(...old); } }
}

// ---------------- 导航 ----------------
function go(page) {
  const projPage = $('#page-project');
  if (page !== 'project' && projPage && projPage.classList.contains('on')) {
    if ($('#s2') && $('#s2').classList.contains('on')) collectFieldForms();
    if ($('#s8') && $('#s8').classList.contains('on')) collectPostbidForm();
    if (P) autoSave();
  }
  $$('.nav-link').forEach(button => {
    const current = button.dataset.page === page;
    button.classList.toggle('on', current);
    if (current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $$('.page').forEach(p => p.classList.toggle('on', p.id === 'page-' + page));
  if (page !== 'project') {
    setS2ProjTag('');
    if ($('#s8')) $('#s8').dataset.projId = '';
  }
  if (page === 'home') { renderProjects(); loadExpiryBanner(); }
  if (page === 'library') loadLibrary();
  if (page === 'expiry') loadExpiry();
  if (page === 'persons') loadPersons();
  if (page === 'ach') loadAch();
  if (page === 'templates') loadTemplates();
  if (page === 'biaoxun') loadBx();
  if (page === 'project' && !P) newProject();
  if (page === 'project') drawSwitcher();
}
$$('.nav-link').forEach(button => button.onclick = () => go(button.dataset.page));
function step(id) {
  const projPage = $('#page-project');
  if (P && projPage && projPage.classList.contains('on')) {
    if ($('#s2') && $('#s2').classList.contains('on')) collectFieldForms();
    if ($('#s8') && $('#s8').classList.contains('on')) collectPostbidForm();
  }
  $$('.step-link').forEach(button => {
    const current = button.dataset.step === id;
    button.classList.toggle('on', current);
    if (current) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  $$('.step').forEach(s => s.classList.toggle('on', s.id === id));
  if (id !== 's2') setS2ProjTag('');
  if (id !== 's8' && $('#s8')) $('#s8').dataset.projId = '';
  if (id === 's2') renderFieldForms();
  if (id === 's3') renderFolderStep();
  if (id === 's4') { renderFillStep(); renderReuse(); loadDengji(P.lastReuseRoot); loadCommit(); renderGovTechStep(); }
  if (id === 's5') renderComposeStep();
  if (id === 's6') renderJxStep();
  if (id === 's7') { pcFill(); renderS7DepositStatus(); }
  if (id === 's8') renderPostbidStep();
  if (P) { P.lastStep = id; autoSave(); }
}
$$('.step-link').forEach(button => button.onclick = () => step(button.dataset.step));

// ---------------- 拖放工具 ----------------
function dropZone(el, onFiles, opts = {}) {
  el.addEventListener('dragover', e => { e.preventDefault(); if (opts.stopProp) e.stopPropagation(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => {
    e.preventDefault(); if (opts.stopProp) e.stopPropagation(); el.classList.remove('over');
    const files = [...e.dataTransfer.files].map(f => api.pathOf(f)).filter(Boolean);
    if (files.length) onFiles(files);
  });
}
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => e.preventDefault());
const DOC_FILTER = [{ name: '招标文件', extensions: ['jxzf', 'JXZF', 'jxcf', 'JXCF', 'pdf', 'docx', 'doc', 'txt', 'wps'] }];
const isClar = f => /\.jxcf$/i.test(f) || (!/\.jxzf$/i.test(f) && /澄清|答疑|补遗|更正|修改|变更|补充通知|延期/.test(base(f)));

// ---------------- 自动保存 / 切换项目 ----------------
let saving = false;
async function autoSave() {
  if (!P || saving) return;
  if (!P.id && !(P.tenderFiles.length || P.clarFiles.length)) return; // 空白新项目不保存
  saving = true;
  try {
    collectFieldForms();
    P.reuseSources = reuseSources.slice(); P.reuseRows = reuseRows.map(r => ({ ...r }));
    if (dengji && dengji.src) P.dengjiState = { src: dengji.src, docs: (dengji.docs || []).map(d => ({ rel: d.rel, dest: d.dest, on: d.on })), keep: (dengji.pages || []).map(p => p.keep) };
    await saveProject(true);
    const d = new Date(); $('#autoSaved').textContent = `已自动保存 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    drawSwitcher();
  } catch (e) { console.error(e); } finally { saving = false; }
}
setInterval(() => { if ($('#page-project').classList.contains('on')) autoSave(); }, 30000);
window.addEventListener('beforeunload', () => { try { autoSave(); } catch { /* ignore */ } });
function drawSwitcher() {
  const sel = $('#projSwitch'); if (!sel) return;
  sel.innerHTML = '<option value="">— 切换项目 —</option>' + S.projects.map(p => `<option value="${p.id}" ${P && P.id === p.id ? 'selected' : ''}>${escH((p.fields && p.fields['开标时间'] || '').slice(5, 10))} ${escH(p.name || '(未命名)')}</option>`).join('') + '<option value="__new">新建项目</option>';
}
$('#projSwitch').onchange = async () => {
  const v = $('#projSwitch').value; if (!v) return;
  await autoSave();
  if (v === '__new') { newProject(); drawSwitcher(); return; }
  openProject(v);
};

// ---------------- 工作台 ----------------
function deadlineOf(p) { const f = p.fields || {}; return f['投标截止时间'] || f['开标时间'] || ''; }
function countdown(t) {
  const d = new Date(String(t).replace(' ', 'T'));
  if (!t || isNaN(d)) return '<span class="badge">未知</span>';
  const ms = d - Date.now();
  if (ms < 0) return '<span class="badge">已截止</span>';
  const days = Math.floor(ms / 86400000), hrs = Math.floor(ms % 86400000 / 3600000);
  const cls = days < 1 ? 'red' : days <= 3 ? 'org' : 'grn';
  return `<span class="badge ${cls}">${days}天${hrs}小时</span>`;
}
function renderProjects() {
  const q = $('#search').value.trim(), st = $('#statusFilter').value;
  const list = S.projects.filter(p => (!st || p.status === st) && (!q || JSON.stringify([p.name, p.fields && p.fields['项目编号'], p.fields && p.fields['招标人']]).includes(q)))
    .sort((a, b) => (deadlineOf(a) || '9').localeCompare(deadlineOf(b) || '9'));
  $('#projTable tbody').innerHTML = list.map(p => `<tr>
    <td><input type="checkbox" data-projsel="${p.id}"></td><td><a class="link" data-open="${p.id}">${escH(p.name || '(未命名)')}</a><br><small class="tip">${escH((p.fields || {})['项目编号'] || '')}</small></td>
    <td>${escH((p.fields || {})['招标人'] || '')}</td><td>${escH(deadlineOf(p))}</td><td>${countdown(deadlineOf(p))}</td><td>${(p.fields || {})['保证金截止'] ? escH(String(p.fields['保证金截止']).slice(5, 16)) + '<br>' + countdown(String(p.fields['保证金截止']).slice(0, 16)) : ''}</td>
    <td><span class="badge ${p.status === '已递交' ? 'blue' : p.status === '已中标(在建)' ? 'org' : p.status === '已完成' ? 'grn' : ''}">${escH(p.status || '准备中')}</span></td>
    <td>${p.folder ? `<button class="sm" data-folder="${escH(p.folder)}">文件夹</button>` : ''}<button class="sm danger" data-del="${p.id}">删除</button></td></tr>`).join('');
  $('#projEmpty').hidden = list.length > 0;
  $('#projEmptyMessage').textContent = S.projects.length
    ? '没有符合筛选条件的项目。'
    : '还没有投标项目。可新建项目，或拖入招标文件自动建项。';
  $$('[data-open]').forEach(a => a.onclick = () => openProject(a.dataset.open));
  $$('[data-folder]').forEach(b => b.onclick = () => api.call('shell:open', b.dataset.folder));
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('从列表删除这个项目？（不会删除电脑上的文件夹和文件）')) return;
    await api.call('project:delete', b.dataset.del); S.projects = S.projects.filter(p => p.id !== b.dataset.del);
    if (P && P.id === b.dataset.del) P = null; renderProjects();
  });
  // 批量删除（只从列表删，电脑上的文件夹和文件不动）
  const projSel = () => $$('[data-projsel]').filter(c => c.checked).map(c => c.dataset.projsel);
  const projSync = () => { const n = projSel().length; $('#projBatch').style.display = n ? '' : 'none'; $('#projSelInfo').textContent = `已勾选 ${n} 个`; };
  $$('[data-projsel]').forEach(c => c.onchange = projSync);
  $('#projAll').checked = false; $('#projAll').onchange = () => { $$('[data-projsel]').forEach(c => { c.checked = $('#projAll').checked; }); projSync(); };
  $('#btnProjDelSel').onclick = async () => {
    const ids = projSel(); if (!ids.length) return;
    if (!confirm(`从列表删除勾选的 ${ids.length} 个项目？（不会删除电脑上的文件夹和文件）`)) return;
    for (const id of ids) await api.call('project:delete', id);
    S.projects = S.projects.filter(p => !ids.includes(p.id)); if (P && ids.includes(P.id)) P = null; renderProjects();
  };
  projSync();
}
$('#search').oninput = renderProjects; $('#statusFilter').onchange = renderProjects;
$('#btnNew').onclick = () => { newProject(); go('project'); };
$('#btnImportBidPkg').onclick = () => run('#btnImportBidPkg', async () => {
  const f = await api.call('dialog:files', { filters: [{ name: '标序交接包', extensions: ['bidpkg'] }] });
  if (!f || !f.length) return;
  const r = await api.call('bidpkg:import', { zipPath: f[0] });
  if (r && r.project) {
    const idx = S.projects.findIndex(x => x.id === r.project.id);
    if (idx >= 0) S.projects[idx] = r.project; else S.projects.unshift(r.project);
    renderProjects();
    toast(`已导入交接包（${r.fileCount || 0} 个文件）${r.extractedDir ? '：' + r.extractedDir : ''}`, 4500);
    openProject(r.project.id);
  }
});
dropZone($('#dropNew'), files => {
  newProject();
  P.tenderFiles = files.filter(f => !isClar(f)); P.clarFiles = files.filter(isClar);
  if (!P.tenderFiles.length) { P.tenderFiles = P.clarFiles; P.clarFiles = []; }
  go('project'); renderFileLists(); doExtract();
});

// ---------------- 项目 ----------------
function setS2ProjTag(val) {
  ['#s2', '#fieldForm', '#bidForm', '#customForm', '#depositForm'].forEach(sel => {
    const el = $(sel);
    if (el) el.dataset.projId = val;
  });
}
function resetProjectResultContainers() {
  setS2ProjTag('');
  if ($('#s8')) $('#s8').dataset.projId = '';
  ['#fieldForm', '#bidForm', '#customForm', '#depositForm', '#quoteMismatchWarn', '#depositLiveStatus',
    '#reqResult', '#warnBox', '#folderResult', '#renameResult', '#nmEvidence', '#nmPreview',
    '#cbResult', '#cbTable tbody', '#reuseList', '#reuseResult', '#dengjiDocs', '#dengjiPages', '#dengjiResult',
    '#tplPick', '#fillResult', '#smeOut', '#devOut', '#techMatrixOut',
    '#persReq', '#persSocialBox', '#persReport', '#composeList', '#composeResult',
    '#jxInfo', '#jxListPdfs', '#jxTable tbody', '#jxResult',
    '#s7DepositOut', '#precheckOut', '#disqOut', '#achOut', '#pcOut', '#priceOut', '#packOut',
    '#consistencyOut', '#darkBidOut', '#residueOut',
    '#s8OccOut', '#s8Countdown', '#s8SaveOut', '#s8PromoteOut', '#pbReceiptActions'].forEach(sel => {
    const el = $(sel);
    if (el) el.innerHTML = '';
  });
  ['#cbPm', '#dbSrcPath', '#dbKeywords', '#resKeywords', '#pcTotal', '#pcUpper', '#pcItems',
    '#pbCaLockId', '#pbAwardDate', '#pbFinalPrice', '#pbFinalUpper', '#pbWinAmount', '#pbReceiptPath', '#pbDepDue', '#pbProtestDue', '#pbNote'].forEach(sel => {
    const el = $(sel);
    if (el) el.value = '';
  });
  if ($('#pbResult')) $('#pbResult').value = '待开标';
  if ($('#pbDepStatus')) $('#pbDepStatus').value = '未退还';
  if ($('#pbProtestStatus')) $('#pbProtestStatus').value = '无异议';
  if ($('#resFileHint')) $('#resFileHint').textContent = '';
  if ($('#reuseTableWrap')) $('#reuseTableWrap').style.display = 'none';
  if ($('#cbFile')) $('#cbFile').textContent = '（未找到）';
  if ($('#cbDest')) $('#cbDest').textContent = '';
  if ($('#dengjiFile')) $('#dengjiFile').textContent = '（未找到）';
  if ($('#dengjiDest')) $('#dengjiDest').textContent = '';
  if ($('#jxDest')) $('#jxDest').textContent = '';
  _lastCheckedFiles = []; _resPickedFiles = [];
}
function newProject() {
  _projSeq++;
  P = { id: null, name: '', status: '准备中', tenderFiles: [], clarFiles: [], fields: {}, fieldsMeta: {}, sections: {}, changes: [], custom: {}, bid: { 投标报价: '', 投标日期: '' }, deposit: {}, postbid: {}, sme: {}, folder: '', composeOrder: null };
  $('#projTitle').textContent = '新建项目'; $('#projStatus').value = '准备中';
  resetProjectResultContainers();
  reuseSources = []; reuseRows = []; reuseAnalysis = null; dengji = null;
  renderFileLists(); updateJxTab(); step('s1'); drawSwitcher();
}
function openProject(id) {
  const found = S.projects.find(p => p.id === id);
  if (!found) return toast('找不到该项目');
  _projSeq++;
  P = JSON.parse(JSON.stringify(found));
  P.tenderFiles = Array.isArray(P.tenderFiles) ? P.tenderFiles : [];
  P.clarFiles = Array.isArray(P.clarFiles) ? P.clarFiles : [];
  P.fields = P.fields || {};
  P.fieldsMeta = P.fieldsMeta || {};
  P.sections = P.sections || {};
  P.changes = Array.isArray(P.changes) ? P.changes : [];
  P.custom = P.custom || {}; P.bid = P.bid || {}; P.deposit = P.deposit || {}; P.postbid = P.postbid || {}; P.sme = P.sme || {};
  $('#projTitle').textContent = P.name || '项目'; $('#projStatus').value = P.status || '准备中';
  resetProjectResultContainers();
  $('#folderResult').innerHTML = P.folder ? `<div class="ok">项目文件夹：${escH(P.folder)}</div>` : '';
  reuseSources = (P.reuseSources || []).slice(); reuseRows = (P.reuseRows || []).map(r => ({ ...r })); reuseAnalysis = null; dengji = null;
  renderFileLists(); renderReq(); updateJxTab(); go('project'); drawSwitcher();
  const last = P.lastStep || 's1'; P.lastStep = last; step(last);
}
function updateJxTab() { $('#tabS6').style.display = P && P.jx && P.jx.catalog && P.jx.catalog.length ? '' : 'none'; }
async function saveProject(silent) {
  if (!P) return null;
  const seq = _projSeq;
  const targetP = P;
  collectFieldForms();
  collectPostbidForm();
  targetP.name = (targetP.fields['项目名称'] || targetP.name || '未命名项目');
  targetP.status = $('#projStatus').value;
  const saved = await api.call('project:save', targetP);
  if (saved) {
    if (saved.id) targetP.id = saved.id;
    if (saved.createdAt) targetP.createdAt = saved.createdAt;
    if (saved.updatedAt) targetP.updatedAt = saved.updatedAt;
  }
  const snap = JSON.parse(JSON.stringify(targetP));
  const i = S.projects.findIndex(x => x.id === snap.id);
  if (i >= 0) S.projects[i] = snap; else S.projects.unshift(snap);
  if (_projSeq === seq && P === targetP) {
    const hadTag = $('#s2') && $('#s2').classList.contains('on') && $('#s2').dataset.projId;
    const hadS8Tag = $('#s8') && $('#s8').classList.contains('on') && $('#s8').dataset.projId;
    if (hadTag) setS2ProjTag(P.id || '__new__');
    if (hadS8Tag) $('#s8').dataset.projId = P.id || '__new__';
    $('#projTitle').textContent = P.name;
  }
  if (!silent) toast('已保存');
  return targetP;
}
async function ensureProjectSaved() {
  if (!P) throw new Error('先打开一个项目');
  await saveProject(true);
  return P;
}
$('#btnSaveProj').onclick = () => run('#btnSaveProj', () => saveProject());
$('#projStatus').onchange = () => P && P.id && saveProject(true);
$('#btnExportBidPkg').onclick = () => run('#btnExportBidPkg', async () => {
  await ensureProjectSaved();
  const outPath = await api.call('dialog:save', { defaultPath: (P.name || '项目') + '.bidpkg', filters: [{ name: '标序交接包', extensions: ['bidpkg'] }] });
  if (!outPath) return;
  const r = await api.call('bidpkg:export', { projectId: P.id, outPath });
  toast(`已导出交接包（${r.fileCount || 0} 个文件）`, 4000);
  api.call('shell:show', r.path || outPath);
});

function renderFileLists() {
  if (!P) return;
  const li = (arr, key) => (arr || []).map((f, i) => `<li><span title="${escH(f)}">${escH(base(f))}</span><button class="sm" data-rm="${key}:${i}">移除</button></li>`).join('');
  $('#tenderList').innerHTML = li(P.tenderFiles, 'tenderFiles');
  $('#clarList').innerHTML = li(P.clarFiles, 'clarFiles');
  $$('[data-rm]').forEach(b => b.onclick = () => { const [k, i] = b.dataset.rm.split(':'); (P[k] = P[k] || []).splice(+i, 1); renderFileLists(); });
}
const addFiles = (key, files) => { if (!P) return; P[key] = P[key] || []; for (const f of files || []) if (!P[key].includes(f)) P[key].push(f); renderFileLists(); };
dropZone($('#dropTender'), f => addFiles('tenderFiles', f));
dropZone($('#dropClar'), f => addFiles('clarFiles', f));
$('#pickTender').onclick = async () => addFiles('tenderFiles', await api.call('dialog:files', { filters: DOC_FILTER }));
$('#pickClar').onclick = async () => addFiles('clarFiles', await api.call('dialog:files', { filters: DOC_FILTER }));

async function doExtract() {
  if (!P || !P.tenderFiles.length) return toast('请先放入招标文件');
  const seq = _projSeq, pid = P.id;
  await run('#btnExtract', async () => {
    $('#reqResult').innerHTML = '<p class="progress">正在读取和分析文件…（大PDF可能要十几秒）</p>';
    const r = await api.call('req:extract', { tenderFiles: P.tenderFiles, clarFiles: P.clarFiles });
    if (isStaleProj(seq, pid)) return;
    // 重新解析：上次从招标文件读出来、这次没读到、用户也没改过的字段要清掉，不能把上一份招标文件的值带到这一份（2026-11-26）
    for (const [k, m] of Object.entries(P.fieldsMeta || {})) if (!r.fields[k] && m && m.source !== 'AI解析' && P.fields[k] === (m.iso || m.value)) delete P.fields[k];
    P.fieldsMeta = r.fields; P.sections = r.sections; P.persReq = null; P.changes = r.changes || []; P.missing = r.missing;
    P.composeOrder = null; P.disq = { checked: {} }; P.cbEdits = {}; P.dengjiState = null; delete P._quoteWarn;
    P.jx = r.jx || null; P.jxPicks = null; P.extras = r.extras || null; P.sourceFiles = r.sourceFiles || []; P.commitBook = r.commitBook || null; P.naming = r.naming || null; P.bxMatch = r.bxMatch || null; P.nm = null;
    // 已有同名项目（比如从标讯建的）就合并进去，不重复建
    if (!P.id) {
      const nn = x => String(x || '').replace(/[\s（）()\-—]/g, '');
      const ex = S.projects.find(q => q.id && nn(q.fields && q.fields['项目名称']) && (nn(q.fields['项目名称']) === nn(P.fields['项目名称']) || (P.bxMatch && q.bxMatch && q.bxMatch.id === P.bxMatch.id)));
      if (ex) { P.id = ex.id; P.createdAt = ex.createdAt; if (!P.folder) P.folder = ex.folder; P.bid = { ...(ex.bid || {}), ...P.bid }; P.deposit = { ...(ex.deposit || {}), ...(P.deposit || {}) }; P.postbid = { ...(ex.postbid || {}), ...(P.postbid || {}) }; P.status = ex.status || P.status; toast('已合并到已有项目：' + (ex.name || ''), 4000); }
    }
    P._text = r.preview; P._clarText = r.clarText;
    // 字段值：已有手改的不覆盖空值
    for (const [k, v] of Object.entries(r.fields)) P.fields[k] = v.iso || v.value;
    if (!P.bid.投标日期 && P.fields['开标时间']) P.bid.投标日期 = P.fields['开标时间'].slice(0, 10);
    // 重置依赖旧解析结果的展示容器
    ['#persReport', '#persReq', '#persSocialBox', '#composeList', '#composeResult', '#cbResult', '#precheckOut', '#disqOut', '#achOut', '#pcOut', '#packOut', '#consistencyOut', '#quoteMismatchWarn'].forEach(sel => {
      const el = $(sel); if (el) el.innerHTML = '';
    });
    $('#warnBox').innerHTML = (r.warnings || []).map(w => `<div class="warn">${uiIcon('warning')}${escH(w)}</div>`).join('');
    renderReq(); updateJxTab();
    await saveProject(true);
    if (isStaleProj(seq, P && P.id)) return;
    toast(P.jx ? '解析完成：已读取新点招标文件，可到「新点投标文件」一键生成' : '解析完成，已保存为项目', 4000);
  });
}
$('#btnExtract').onclick = doExtract;
$('#btnAI').onclick = () => run('#btnAI', async () => {
  if (!P || !P._text) { toast('先点「开始解析」读取文件'); return; }
  const seq = _projSeq, pid = P.id;
  const r = await api.call('ai:extract', { text: P._text, clarText: P._clarText });
  if (isStaleProj(seq, pid)) return;
  for (const [k, v] of Object.entries(r.fields || {})) if (v) { P.fields[k] = v; P.fieldsMeta[k] = { ...(P.fieldsMeta[k] || {}), value: v, source: 'AI解析' }; }
  for (const [k, arr] of Object.entries(r.sections || {})) if (arr && arr.length) P.sections[k] = arr;
  if (r.changes && r.changes.length) P.changes = r.changes.map(t => ({ from: 'AI', text: t }));
  renderReq(); await saveProject(true); toast('AI 解析完成');
});
$('#btnExportReq').onclick = () => run('#btnExportReq', async () => {
  const dest = await api.call('dialog:save', { defaultPath: (P.name || '项目') + '-招标要求核对清单.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (!dest) return;
  await api.call('req:export', { project: { fields: P.fieldsMeta, sections: P.sections, changes: P.changes }, dest });
  toast('已导出'); api.call('shell:show', dest);
});

function renderReq() {
  if (!P.fieldsMeta || !Object.keys(P.fieldsMeta).length) { $('#reqResult').innerHTML = ''; return; }
  const F = P.fields; const M = P.fieldsMeta;
  const cut = (v, n = 34) => { v = String(v || ''); return v.length > n ? v.slice(0, n) + '…' : v; };
  const item = (label, key, alt) => {
    const v = F[key] || alt; if (!v) return '';
    const m = M[key] || {};
    const src = m.source && !/招标文件数据|要点提取|AI解析/.test(m.source) ? m.source : v;
    return `<div class="qi ${m.clarified ? 'clar' : ''}" title="${escH((m.clarified ? '澄清修改，原：' + (m.old || '无') + '\n' : '') + (m.source || v))}"><span>${escH(label)} <a class="src" data-src="${escH(src)}">原文</a></span><b>${escH(cut(v))}</b></div>`;
  };
  const quick = [
    item('项目', '项目名称'), item('标段编号', '标段编号', F['项目编号']), item('招标人', '招标人'),
    item('最高限价', '最高限价'), item('保证金', '投标保证金'), item('工期', '工期'), item('质量', '质量标准'),
    item('开标', '开标时间', F['投标截止时间']), item('保证金到账截止', '保证金截止'), item('评标办法', '评标办法'),
    item('延误赔偿', '延误赔偿'), item('赔偿限额', '赔偿限额'), item('履约担保', '履约担保'),
    item('提前竣工奖', '提前竣工奖'), item('优质工程奖', '优质工程奖'), item('投标有效期', '投标有效期'), item('项目负责人', '项目负责人答辩'),
  ].join('');
  const cm = (P.extras && P.extras.commitments) || [];
  const miss = (P.missing || []).filter(k => !F[k]);
  const ch = (P.changes || []);
  const secs = Object.entries(P.sections || {}).map(([k, arr]) => `<details class="req-sec card"><summary><b>${escH(k)}</b> <span class="badge">${arr.length}</span></summary>${arr.length ? `<ul>${arr.map(l => `<li class="${/★|否决|无效|废标/.test(l) ? 'kill' : ''}">${escH(l)} <a class="src" data-src="${escH(l.replace(/^【[^】]*】/, '').split('：')[0])}">原文</a></li>`).join('')}</ul>` : '<p class="tip">未识别到</p>'}</details>`).join('');
  const listPdfs = (P.jx && P.jx.listPdfs) || [];
  $('#reqResult').innerHTML = `<div class="card"><h3>要点速览 <small>（黄色=答疑改过；鼠标停留看原文）</small></h3><div class="quick">${quick}</div>
    ${(P.extras && P.extras.special || []).length ? `<h3 style="margin-top:14px">特殊要求（${P.extras.special.length}项）</h3><div class="chips">${P.extras.special.map(x => `<span class="chip warnchip" title="${escH(x.src)}">${escH(x.label)} <a class="src" data-src="${escH(x.src)}">原文</a></span>`).join('')}</div>` : ''}
    ${cm.length ? `<h3 style="margin-top:14px">要交的承诺（${cm.length}项）</h3><div class="chips">${cm.map(c => `<span class="chip">${escH(c)} <a class="src" data-src="${escH(c.replace(/（.*$/, '').replace(/^资审承诺书：.*/, '相关投标承诺'))}">原文</a></span>`).join('')}</div>` : ''}
    ${(P.commitBook || []).some(r => r.value) ? `<h3 style="margin-top:14px">投标承诺书（招标文件写了的；没写的不改你的原文）</h3><div class="quick">${P.commitBook.filter(r => [2, 3, 4, 5, 6, 7, 8, 9, 10].includes(r.no) && r.value).map(r => `<div class="qi" title="${escH(r.value)}"><span>${escH(r.label.replace(/达到自报质量等级（优良工程奖）的质量经济奖/, '优良工程奖').replace(/达不到自报质量等级的质量经济罚金/, '质量罚金').replace(/实行工程履约担保的/, '履约担保'))}</span><b>${escH(cut(r.value.replace(/\n/g, ' '), 30))}</b></div>`).join('')}</div>` : ''}
    ${ch.length ? `<h3 style="margin-top:14px">答疑改了什么（${ch.length}条）</h3><ul class="short">${ch.map(c => `<li title="${escH(c.text)}">${escH(cut(c.text, 60))} <a class="src" data-src="${escH(c.text)}">原文</a></li>`).join('')}</ul>` : ''}
    ${listPdfs.length ? `<h3 style="margin-top:14px">工程量清单（${listPdfs.length}份）</h3>${fileListHtml(listPdfs)}` : ''}
    ${P.bxMatch ? `<p class="tip">${uiIcon('inbox')}已匹配标讯：${escH(P.bxMatch.name)}（${escH(P.bxMatch.sheet)}，相似度${Math.min(100, P.bxMatch.score || 100)}%）· 人员要求：${escH(cut(P.bxMatch.req || '', 80))} · 社保：<b>${escH(P.bxMatch.insurance || '无')}</b></p>` : ''}
    ${miss.length ? `<p class="tip red">没找到：${miss.map(escH).join('、')}（到「项目信息」手动补）</p>` : ''}</div>
    <p class="tip">详细条款（默认折叠，点开看）：</p>${secs}`;
  wireFileActions($('#reqResult'));
  $$('#reqResult a.src').forEach(a => a.onclick = async e => {
    e.preventDefault(); e.stopPropagation();
    const files = (P.sourceFiles && P.sourceFiles.length) ? P.sourceFiles : [...P.tenderFiles, ...P.clarFiles];
    const r = await api.call('src:open', { files, snippet: a.dataset.src });
    if (!r.found) toast('没精确定位到，已打开原文件，请用 Ctrl+F 搜索', 4000);
  });
}

// ---- 项目信息（s2） ----
const PROJECT_KEYS = ['项目名称', '项目编号', '标段', '标段编号', '保证金截止', '评标办法', '延误赔偿', '赔偿限额', '履约担保', '投标有效期', '招标人', '招标代理', '项目地点', '最高限价', '投标保证金', '工期', '质量标准', '投标截止时间', '开标时间', '开标地点', '资金来源'];
function fInput(key, val, meta, prefix) {
  const m = meta || {};
  return `<div class="f ${m.clarified ? 'clar' : ''}"><label>${escH(key)}</label><input data-${prefix}="${escH(key)}" value="${escH(val ?? '')}" title="${escH(m.clarified ? '澄清修改，原：' + (m.old || '') : (m.source || ''))}"></div>`;
}
function normProjName(s) {
  return String(s || '')
    .replace(/[\s（）()【】\[\]“”"'、，,。.\-—_:：]/g, '')
    .replace(/(?:招标公告|招标文件|采购公告|施工招标|工程施工|施工|工程项目|工程|项目)$/g, '');
}
function isProjectNameMatch(quoteName, projName) {
  const a = normProjName(quoteName), b = normProjName(projName);
  if (!a || !b) return true;
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))) return true;
  const g = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = g(a), B = g(b); let inter = 0;
  for (const [k, v] of A) inter += Math.min(v, B.get(k) || 0);
  const dice = (2 * inter) / Math.max(1, (a.length - 1) + (b.length - 1));
  return dice >= 0.65;
}
function renderQuoteMismatchWarn() {
  const box = $('#quoteMismatchWarn');
  if (!box) return;
  if (!P || !P._quoteWarn) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="err" style="display:flex;align-items:center;justify-content:space-between;gap:10px"><span>${uiIcon('error')}${escH(P._quoteWarn)}</span><button type="button" class="sm" id="btnDismissQuoteWarn">已知晓</button></div>`;
  $('#btnDismissQuoteWarn').onclick = () => { if (P) delete P._quoteWarn; renderQuoteMismatchWarn(); };
}
function evalDepositPreview(project) {
  const dep = (project && project.deposit) || {};
  const bz = String((project && project.fields && project.fields['投标保证金']) || '').trim();
  const hasAny = Boolean(dep.method || dep.fromBasicAccount !== undefined || dep.receiptNo || dep.lotBound !== undefined || dep.guaranteeExpiry || dep.paidAt || dep.exempt);
  if (dep.exempt || dep.method === '免缴') return { level: 'green', text: '已选择免缴投标保证金（请核对是否须附免缴承诺函）' };
  if (!hasAny) return { level: 'orange', text: bz ? `招标文件保证金：${bz}（尚未填写缴纳方式/基本户/标段绑定核验）` : '尚未登记保证金或电子保函核验信息' };
  const msgs = [];
  let level = 'green';
  const bump = lv => { if (lv === 'red') level = 'red'; else if (lv === 'orange' && level !== 'red') level = 'orange'; };
  if (!dep.method) { bump('orange'); msgs.push('未选缴纳方式'); }
  if (dep.fromBasicAccount === false) { bump('red'); msgs.push('非企业基本存款账户转出（废标风险）'); }
  else if (dep.method === '现金' && dep.fromBasicAccount !== true) { bump('orange'); msgs.push('现金保证金未勾选基本户转出'); }
  if (!String(dep.receiptNo || '').trim() && dep.method) { bump('orange'); msgs.push('未填回单/保单号'); }
  if (dep.lotBound === false) { bump('red'); msgs.push('未绑定到对应标段（废标风险）'); }
  else if (dep.method === '电子保函' && dep.lotBound !== true) { bump('orange'); msgs.push('电子保函未勾选绑定标段'); }
  if (dep.method === '电子保函') {
    if (!dep.guaranteeExpiry) { bump('orange'); msgs.push('未填电子保函有效期'); }
    else {
      const bidRaw = String((project.fields && (project.fields['开标时间'] || project.fields['投标截止时间'])) || (project.bid && project.bid.投标日期) || '');
      const bm = bidRaw.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
      const em = String(dep.guaranteeExpiry).match(/^(\d{4})-(\d{2})-(\d{2})/);
      const valM = String(dep.bidValidityDays || (project.fields && project.fields['投标有效期']) || '').match(/(\d+)/);
      const valDays = valM ? parseInt(valM[1], 10) : 0;
      if (bm && em) {
        const bidD = new Date(+bm[1], +bm[2] - 1, +bm[3]);
        const expD = new Date(+em[1], +em[2] - 1, +em[3]);
        if (expD < bidD) { bump('red'); msgs.push(`保函有效期(${dep.guaranteeExpiry})早于开标日`); }
        else if (valDays > 0) {
          const reqD = new Date(bidD.getFullYear(), bidD.getMonth(), bidD.getDate() + valDays + 30);
          const reqIso = `${reqD.getFullYear()}-${String(reqD.getMonth() + 1).padStart(2, '0')}-${String(reqD.getDate()).padStart(2, '0')}`;
          if (expD < reqD) { bump('red'); msgs.push(`保函有效期(${dep.guaranteeExpiry})短于「投标有效期(${valDays}天)+30天」(${reqIso})`); }
          else msgs.push(`保函有效期满足投标有效期(${valDays}天)+30天`);
        }
      }
    }
  }
  if (!msgs.length) msgs.push('保证金/保函关键核验项已确认');
  return { level, text: msgs.join('；') };
}
function renderDepositLiveStatus() {
  const el = $('#depositLiveStatus');
  if (!el || !P) return;
  const st = evalDepositPreview(P);
  const cls = st.level === 'red' ? 'err' : st.level === 'orange' ? 'warn' : 'ok';
  el.innerHTML = `<div class="${cls}">${uiIcon(statusIcons[st.level] || 'warning')}${escH(st.text)}</div>`;
}
function renderFieldForms() {
  if (!P) return;
  const tag = P.id || '__new__';
  setS2ProjTag(tag);
  const keys = [...new Set([...PROJECT_KEYS, ...Object.keys(P.fields)])].filter(k => !['招标人联系人', '招标人电话'].includes(k) || P.fields[k]);
  $('#fieldForm').innerHTML = keys.map(k => fInput(k, P.fields[k], P.fieldsMeta[k], 'pf')).join('');
  $('#bidForm').innerHTML = fInput('投标报价', P.bid.投标报价, null, 'bid') + `<div class="f"><label>投标报价大写</label><input id="bidUpper" readonly placeholder="填报价后自动生成"></div>` + fInput('投标日期', P.bid.投标日期, null, 'bid') + fInput('项目经理', P.bid.项目经理 || '', null, 'bid');
  const up = async () => { const seq = _projSeq, pid = P && P.id; const v = $('[data-bid="投标报价"]').value; const txt = v ? await api.call('rmb:upper', v) : ''; if (!isStaleProj(seq, pid) && $('#bidUpper')) $('#bidUpper').value = txt; };
  $('[data-bid="投标报价"]').oninput = up; up();
  renderQuoteMismatchWarn();

  const dep = P.deposit || {};
  const boolVal = v => v === true ? 'true' : v === false ? 'false' : '';
  $('#depositForm').innerHTML = `
    <div class="f"><label>缴纳方式</label><select data-dep="method">
      <option value="" ${!dep.method ? 'selected' : ''}>（未填写）</option>
      <option value="现金" ${dep.method === '现金' ? 'selected' : ''}>现金 / 基本户转账</option>
      <option value="电子保函" ${dep.method === '电子保函' ? 'selected' : ''}>电子保函 / 担保保险</option>
      <option value="免缴" ${dep.method === '免缴' || dep.exempt ? 'selected' : ''}>免缴</option>
    </select></div>
    <div class="f"><label>基本户转出</label><select data-dep="fromBasicAccount">
      <option value="" ${boolVal(dep.fromBasicAccount) === '' ? 'selected' : ''}>（未核对）</option>
      <option value="true" ${boolVal(dep.fromBasicAccount) === 'true' ? 'selected' : ''}>已确认从企业基本户转出</option>
      <option value="false" ${boolVal(dep.fromBasicAccount) === 'false' ? 'selected' : ''}>非基本户转出（风险）</option>
    </select></div>
    <div class="f"><label>回单/保单号</label><input data-dep="receiptNo" value="${escH(dep.receiptNo || '')}" placeholder="银行回单流水号 / 电子保函保单号"></div>
    <div class="f"><label>绑定标段</label><select data-dep="lotBound">
      <option value="" ${boolVal(dep.lotBound) === '' ? 'selected' : ''}>（未核对）</option>
      <option value="true" ${boolVal(dep.lotBound) === 'true' ? 'selected' : ''}>已确认绑定本项目/标段</option>
      <option value="false" ${boolVal(dep.lotBound) === 'false' ? 'selected' : ''}>未绑定标段（风险）</option>
    </select></div>
    <div class="f"><label>保函有效期至</label><input type="date" data-dep="guaranteeExpiry" value="${escH(dep.guaranteeExpiry || '')}"></div>
    <div class="f"><label>缴纳/出函时间</label><input data-dep="paidAt" value="${escH(dep.paidAt || '')}" placeholder="YYYY-MM-DD HH:mm"></div>
    <div class="f"><label>投标有效期(天)</label><input type="number" min="0" data-dep="bidValidityDays" value="${escH(dep.bidValidityDays ?? '')}" placeholder="${escH(P.fields['投标有效期'] || '如 90')}"></div>`;
  $$('#depositForm [data-dep]').forEach(el => {
    const onDepChange = () => { collectFieldForms(); renderDepositLiveStatus(); };
    el.onchange = onDepChange;
    if (el.tagName === 'INPUT') el.oninput = onDepChange;
  });
  renderDepositLiveStatus();
  renderCustom('#customForm', P.custom, 'pc');
}
function renderCustom(sel, obj, prefix) {
  const rows = Object.entries(obj); if (!rows.length) rows.push(['', '']);
  $(sel).innerHTML = rows.map(([k, v]) => `<div class="custom-row"><input data-${prefix}k placeholder="字段名，如：安全生产许可证号" value="${escH(k)}"><input data-${prefix}v placeholder="内容" value="${escH(v)}"><button class="sm" data-rmrow>删除</button></div>`).join('');
  $$(sel + ' [data-rmrow]').forEach(b => b.onclick = () => b.parentElement.remove());
}
function readCustom(sel, prefix) {
  const out = {}; $$(sel + ' .custom-row').forEach(r => { const k = r.querySelector(`[data-${prefix}k]`).value.trim(); const v = r.querySelector(`[data-${prefix}v]`).value; if (k) out[k] = v; }); return out;
}
function collectFieldForms() {
  if (!P) return;
  const expectedId = P.id || '__new__';
  const s2 = $('#s2');
  const projPage = $('#page-project');
  if (!s2 || !projPage || !projPage.classList.contains('on') || !s2.classList.contains('on') || s2.dataset.projId !== expectedId) return;
  $$('[data-pf]').forEach(i => { P.fields[i.dataset.pf] = i.value.trim(); });
  $$('[data-bid]').forEach(i => { P.bid[i.dataset.bid] = i.value.trim(); });
  if ($('#depositForm') && $('#depositForm').children.length) {
    const dep = P.deposit || {};
    const val = k => { const el = $(`#depositForm [data-dep="${k}"]`); return el ? el.value : ''; };
    const parseTri = s => s === 'true' ? true : s === 'false' ? false : undefined;
    dep.method = val('method');
    dep.exempt = dep.method === '免缴' ? true : undefined;
    const fba = parseTri(val('fromBasicAccount'));
    if (fba === undefined) delete dep.fromBasicAccount; else dep.fromBasicAccount = fba;
    dep.receiptNo = val('receiptNo').trim();
    const lb = parseTri(val('lotBound'));
    if (lb === undefined) delete dep.lotBound; else dep.lotBound = lb;
    dep.guaranteeExpiry = val('guaranteeExpiry').trim();
    dep.paidAt = val('paidAt').trim();
    const bvd = val('bidValidityDays').trim();
    if (bvd) dep.bidValidityDays = Number(bvd) || bvd; else delete dep.bidValidityDays;
    P.deposit = dep;
  }
  if ($('#customForm').children.length) P.custom = readCustom('#customForm', 'pc');
}
$('#btnReadPrice').onclick = () => run('#btnReadPrice', async () => {
  if (!P) return toast('先打开一个项目');
  const seq = _projSeq, pid = P.id;
  const f = await api.call('dialog:files', { filters: [{ name: '报价文件', extensions: ['pdf', 'docx', 'doc', 'xlsx', 'xls'] }] });
  if (!f.length || isStaleProj(seq, pid)) return;
  const r = await api.call('bid:readPrice', f[0]);
  if (isStaleProj(seq, pid)) return;
  if (!r.投标报价) return toast('没在这个文件里找到「投标总价（小写）」');
  collectFieldForms(); P.bid.投标报价 = r.投标报价;
  if (r.工程名称 && P.fields['项目名称'] && !isProjectNameMatch(r.工程名称, P.fields['项目名称'])) {
    P._quoteWarn = `报价文件工程名称「${r.工程名称}」与本项目名称「${P.fields['项目名称']}」不一致，请核对是否选错报价文件！`;
  } else {
    delete P._quoteWarn;
  }
  renderFieldForms();
  toast('已读取投标总价：' + r.投标报价 + ' 元');
});
$('#btnAddCustom').onclick = () => { collectFieldForms(); P.custom = { ...readCustom('#customForm', 'pc'), ['']: '' }; const c = P.custom; delete c['']; renderCustom('#customForm', { ...c, ' ': '' }, 'pc'); $$('#customForm [data-pck]').pop().value = ''; };

async function fillValues() {
  collectFieldForms();
  const v = { ...S.company, ...S.customFields };
  for (const [k, x] of Object.entries(P.fields)) if (x) v[k] = x;
  for (const [k, x] of Object.entries(P.bid)) if (x) v[k] = x;
  for (const [k, x] of Object.entries(P.custom || {})) if (x) v[k] = x;
  if (v['投标报价']) v['投标报价大写'] = await api.call('rmb:upper', v['投标报价']);
  if (!v['投标日期']) { const d = new Date(); v['投标日期'] = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
  const dm = String(v['投标日期']).match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/);
  if (dm) { v['年'] = v['年'] || dm[1]; v['月'] = v['月'] || String(+dm[2]); v['日'] = v['日'] || String(+dm[3]); v['中文日期'] = `${dm[1]}年${+dm[2]}月${+dm[3]}日`; }
  return v;
}

// ---- ③ 文件夹 ----
function namingFields() {
  const n = P.naming || {}; const nm = P.nm || {};
  const dt = P.fields['开标时间'] || P.fields['投标截止时间'] || '';
  const m = String(dt).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  return {
    date: nm.date ?? (m ? `${+m[2]}.${+m[3]}` : ''), county: nm.county ?? (n.county || ''), town: nm.town ?? (n.town || ''),
    type: nm.type ?? (n.type || ''), manager: (P.bid && P.bid.项目经理) || '', insurance: nm.insurance ?? (n.insurance || ''),
  };
}
const buildNm = f => [f.date, f.county, f.town, f.type, f.manager, f.insurance].map(x => String(x || '').trim()).join('').replace(/[\\/:*?"<>|]/g, '');
function renderNaming() {
  const f = namingFields();
  $('#nmDate').value = f.date; $('#nmCounty').value = f.county; $('#nmTown').value = f.town; $('#nmType').value = f.type; $('#nmManager').value = f.manager; $('#nmIns').value = f.insurance;
  const n = P.naming || {};
  $('#nmEvidence').textContent = n.people ? `招标文件要求 ${n.people} 个大员社保${n.labor ? '、劳动合同' : ''}${n.fund ? '、公积金' : ''}。依据：${(n.evidence || '').slice(0, 90)}…` : '';
  $('#nmPreview').textContent = buildNm(f);
}
['#nmDate', '#nmCounty', '#nmTown', '#nmType', '#nmIns'].forEach(id => $(id).oninput = () => {
  P.nm = { date: $('#nmDate').value, county: $('#nmCounty').value, town: $('#nmTown').value, type: $('#nmType').value, insurance: $('#nmIns').value };
  $('#nmPreview').textContent = buildNm({ ...P.nm, manager: $('#nmManager').value });
});
$('#nmManager').oninput = () => { P.bid.项目经理 = $('#nmManager').value.trim(); $('#nmPreview').textContent = buildNm({ ...namingFields(), manager: P.bid.项目经理 }); };
$('#btnRename').onclick = () => run('#btnRename', async () => {
  if (!P.folder) return toast('还没生成项目文件夹');
  const f = { ...namingFields(), manager: $('#nmManager').value.trim() };
  if (!f.manager && !confirm('项目负责人还没填，确定就这样改名吗？')) return;
  const old = P.folder;
  const dest = await api.call('folder:rename', { dir: old, newName: buildNm(f) });
  const fix = v => (typeof v === 'string' && v.startsWith(old)) ? dest + v.slice(old.length) : v;
  P.folder = dest; P.lastReuseRoot = fix(P.lastReuseRoot); P.jxOut = fix(P.jxOut);
  await saveProject(true);
  $('#renameResult').innerHTML = `<div class="ok">${uiIcon('check')}已改名：${escH(dest)}</div>`;
  $('#folderResult').innerHTML = `<div class="ok">项目文件夹：${escH(dest)}</div>`;
});
async function renderFolderStep() {
  collectFieldForms();
  renderNaming();
  { const nf = namingFields(); if (!$('#folderName').value || !P._nameTouched) $('#folderName').value = await api.call('folder:preview', { fields: { ...P.fields, 县: nf.county, 镇: nf.town, 类型: nf.type, 负责人: nf.manager, 社保: nf.insurance }, date: P.fields['开标时间'] || P.fields['投标截止时间'] }); }
  $('#folderRoot').textContent = S.settings.projectRoot;
  $('#folderSubs').innerHTML = S.settings.subfolders.map(s => `<span class="badge">${escH(s)}</span>`).join(' ');
}
$('#folderName').oninput = () => { P._nameTouched = true; };
$('#btnRefreshName').onclick = () => { P._nameTouched = false; $('#folderName').value = ''; renderFolderStep(); };
$('#btnMakeFolder').onclick = () => run('#btnMakeFolder', async () => {
  const name = $('#folderName').value.trim(); if (!name) return toast('请填写文件夹名称');
  const r = await api.call('folder:create', { project: P, name });
  P.folder = r.dir; await saveProject(true);
  $('#folderResult').innerHTML = `<div class="ok">${uiIcon('check')}已生成：${escH(r.dir)}<br>复制了 ${r.copied.length} 个招标/澄清文件，并生成《招标要求核对清单.xlsx》。</div>`;
  api.call('shell:open', r.dir);
});
$('#btnOpenFolder').onclick = () => P.folder ? api.call('shell:open', P.folder) : toast('还没生成文件夹');

// ---- ④ 模板填写 ----
async function loadTemplateList() { templates = await api.call('template:list'); return templates; }
async function renderFillStep() {
  await loadTemplateList();
  const sel = new Set(P.tplSelected || templates.filter(t => ['.docx', '.xlsx'].includes(t.ext)).map(t => t.path));
  $('#tplPick').innerHTML = templates.length ? templates.map(t => `<label><input type="checkbox" data-tpl="${escH(t.path)}" ${sel.has(t.path) ? 'checked' : ''} ${['.doc', '.xls'].includes(t.ext) ? 'disabled' : ''}> ${escH(t.rel)} ${['.doc', '.xls'].includes(t.ext) ? '<span class="red">（旧格式，请另存为 .docx/.xlsx）</span>' : ''}</label>`).join('') : '<p class="tip">模板库是空的：去「模板库」导入投标函、授权委托书等模板。</p>';
  $('#fillDest').textContent = P.folder ? joinP(P.folder, S.settings.filledSub || '04 商务标') : '（请先在「生成文件夹」生成项目文件夹；否则会让你选择输出位置）';
}
$('#btnTplAll').onclick = () => $$('[data-tpl]:not(:disabled)').forEach(c => c.checked = true);
$('#btnTplNone').onclick = () => $$('[data-tpl]').forEach(c => c.checked = false);
$('#btnTplReload').onclick = renderFillStep;
$('#btnTplImport2').onclick = async () => { const f = await api.call('dialog:files', { filters: [{ name: '模板', extensions: ['docx', 'xlsx'] }] }); if (f.length) { await api.call('template:import', f); renderFillStep(); } };
$('#btnFill').onclick = () => run('#btnFill', async () => {
  const chosen = $$('[data-tpl]:checked').map(c => c.dataset.tpl);
  if (!chosen.length) return toast('请勾选模板');
  P.tplSelected = chosen;
  let dest = P.folder ? joinP(P.folder, S.settings.filledSub) : await api.call('dialog:dir');
  if (!dest) return;
  const values = await fillValues();
  const res = await api.call('template:fill', { templates: chosen, values, destDir: dest });
  await saveProject(true);
  $('#fillResult').innerHTML = res.map(r => r.error ? `<div class="err">${uiIcon('error')}${escH(base(r.template))}：${escH(r.error)}</div>`
    : `<div class="${r.unfilled.length ? 'warn' : 'ok'}">${uiIcon('check')}${escH(base(r.dest))}：填了 ${Object.values(r.filled).reduce((a, b) => a + b, 0)} 处（${Object.entries(r.filled).map(([k, n]) => escH(k) + (n > 1 ? '×' + n : '')).join('、') || '无'}）${r.unfilled.length ? `<br>${uiIcon('warning')}没有数据、保留原样：${r.unfilled.map(x => '{{' + escH(x) + '}}').join('、')}` : ''} <a class="link" data-openf="${escH(r.dest)}">打开</a></div>`).join('')
    + `<p class="tip">输出位置：${escH(dest)}。请逐份打开检查一遍再盖章。</p>`;
  $$('[data-openf]').forEach(a => a.onclick = () => api.call('shell:open', a.dataset.openf));
});

// ---- ④-A 套用模板套装 / 旧文件 ----
let reuseSources = []; let reuseAnalysis = null; let reuseRows = [];
async function renderReuse() {
  const sets = await api.call('set:list');
  $('#setPick').innerHTML = '<option value="">（选择一套）</option>' + sets.map(x => `<option value="${escH(x.path)}">${escH(x.name)}（${x.count}个文件）</option>`).join('');
  if (P.lastSet && sets.some(x => x.path === P.lastSet)) $('#setPick').value = P.lastSet;
  drawReuseList();
  if (reuseRows.length && !reuseAnalysis) { reuseAnalysis = { files: [], candidates: [] }; drawReuseTable(await fillValues()); $('#reuseTableWrap').style.display = ''; }
  $('#reuseDest').textContent = P.folder || '（请先在「生成文件夹」生成项目文件夹；否则会让你选择输出位置）';
}
function drawReuseList() {
  $('#reuseList').innerHTML = reuseSources.map((f, i) => `<li><span title="${escH(f)}">${escH(base(f))}</span><button class="sm" data-rrm="${i}">移除</button></li>`).join('');
  $$('[data-rrm]').forEach(b => b.onclick = () => { reuseSources.splice(+b.dataset.rrm, 1); drawReuseList(); });
}
const addReuse = files => { for (const f of files) if (!reuseSources.includes(f)) reuseSources.push(f); drawReuseList(); };
dropZone($('#dropReuse'), addReuse);
$('#btnSetAdd').onclick = () => { const v = $('#setPick').value; if (!v) return toast('先选一套'); P.lastSet = v; addReuse([v]); };
$('#btnSetImport').onclick = () => run('#btnSetImport', async () => { const d = await api.call('set:import'); if (d) { toast('已存为套装：' + base(d)); renderReuse(); } });
$('#btnSetOpen').onclick = () => api.call('shell:open', S.settings.templateDir);
$('#btnReuseClear').onclick = () => { reuseSources = []; reuseAnalysis = null; drawReuseList(); $('#reuseTableWrap').style.display = 'none'; $('#reuseResult').innerHTML = ''; };
$('#btnReuseAnalyze').onclick = () => run('#btnReuseAnalyze', async () => {
  if (!reuseSources.length) return toast('先拖入文件或选择套装');
  const v = await fillValues();
  reuseAnalysis = await api.call('reuse:analyze', { sources: reuseSources });
  const newOf = { 招标人: v['招标人'] || '', 项目名称: v['项目名称'] || '', 投标报价: v['投标报价'] || '', 投标报价大写: v['投标报价大写'] || '', 日期: v['中文日期'] || '' };
  // 承诺书类固定条款：只换数字，保留原文写法（括号、单位、下划线格式）
  const numOf = x => { const m = String(x || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/); return m ? m[0] : ''; };
  const swapNum = (oldTxt, n) => n ? oldTxt.replace(/\d[\d,]*(?:\.\d+)?/, n) : '';
  const derive = c => {
    // 认出来的「招标人」如果就是本公司名称（抬头写给自己公司的情况），不替换
    if (c.key === '招标人' && v['投标人名称'] && c.old.replace(/\s/g, '') === String(v['投标人名称']).replace(/\s/g, '')) return '';
    if (c.key === '工期') return swapNum(c.old, daysOf(v['工期'])); // 日期段写法不取年份当天数（2026-11-26）
    // 延误赔偿只在招标文件写的是「N元/天」时换数字；「合同价款的0.5‰/天」「万分之一」这种比例写法换不进「5000元/日历天」，留空让用户填（2026-11-26）
    if (c.key === '延误赔偿') { const m = String(v['延误赔偿'] || '').replace(/[,，\s]/g, '').match(/^(\d+(?:\.\d+)?)元?[\/／](天|日历天|日)$/); return m ? swapNum(c.old, m[1]) : ''; }
    if (c.key === '最高限价') { const x = String(v['最高限价'] || '').replace(/[,，\s]/g, ''); const m = x.match(/(\d+(?:\.\d+)?)(万)?/); if (!m) return ''; const yuan = m[2] ? Math.round(parseFloat(m[1]) * 1e6) / 100 : parseFloat(m[1]); return yuan.toFixed(2); }
    if (c.key === '履约担保') { const m = String(v['履约担保'] || '').match(/(\d+(?:\.\d+)?)\s*[%％]/); return m ? swapNum(c.old, m[1]) : ''; }
    return newOf[c.key] || '';
  };
  reuseRows = reuseAnalysis.candidates.map(c => { const nv = derive(c); return { key: c.key, old: c.old, new: nv, files: c.files, on: pairUsable(c.old, nv) }; });
  drawReuseTable(v);
  $('#reuseTableWrap').style.display = '';
});
function drawReuseTable(v) {
  $('#reuseTable tbody').innerHTML = reuseRows.map((r, i) => `<tr><td><input type="checkbox" data-ron="${i}" ${r.on ? 'checked' : ''}></td><td>${escH(r.key)}</td>
    <td><input data-rold="${i}" value="${escH(r.old)}" style="width:100%"></td>
    <td><input data-rnew="${i}" value="${escH(r.new)}" style="width:100%" placeholder="${r.key === '投标报价' || r.key === '投标报价大写' ? '在「项目信息」填投标报价后自动带出' : (['工期', '延误赔偿', '履约担保', '最高限价'].includes(r.key) && !r.new ? '招标文件没读到可用的数字：不填=文件里仍是旧值，请核对' : '')}"></td>
    <td><small class="tip">${escH((r.files || []).join('、'))}</small></td></tr>`).join('') || '<tr><td colspan="5" class="tip">没有识别到旧项目信息，可以手动添加</td></tr>';
  $$('[data-ron]').forEach(c => c.onchange = () => { reuseRows[+c.dataset.ron].on = c.checked; });
  $$('[data-rold]').forEach(c => c.oninput = () => { reuseRows[+c.dataset.rold].old = c.value; });
  $$('[data-rnew]').forEach(c => c.oninput = () => { reuseRows[+c.dataset.rnew].new = c.value; reuseRows[+c.dataset.rnew].on = true; c.closest('tr').querySelector('[data-ron]').checked = true; });
  const ph = [...new Set(reuseAnalysis.files.flatMap(f => f.placeholders))];
  $('#reusePh').innerHTML = (ph.length ? '<p><b>占位符：</b>' + ph.map(n => { const val = v[n] ?? ({ 招标单位: v['招标人'], 工程项目名称: v['项目名称'], 工程名称: v['项目名称'] })[n]; return `<code>{{${escH(n)}}}</code> → ${val ? escH(val) : '<span class="red">没有数据（会保留原样）</span>'}`; }).join('　') + '</p>' : '') + noNameHtml();
  $$('[data-sug]').forEach(b => b.onclick = async () => { const [k, old] = JSON.parse(b.dataset.sug); if (reuseRows.some(r => r.key === k && r.old === old)) return; const nv = k === '招标人' ? (v['招标人'] || '') : (v['项目名称'] || ''); reuseRows.push({ key: k, old, new: nv, files: [], on: pairUsable(old, nv) }); drawReuseTable(v); });
}
// 信函类文件（承诺书等）没认出旧招标人/项目名称：明确告诉用户，列出疑似旧名称可点选加入（2026-12-01）
function noNameHtml() {
  const nn = ((reuseAnalysis && reuseAnalysis.files) || []).filter(f => f.noName);
  if (!nn.length) return '';
  const sug = [];
  for (const f of nn) for (const k of ['招标人', '项目名称']) for (const x of ((f.suspects || {})[k] || [])) if (!sug.some(s => s[0] === k && s[1] === x)) sug.push([k, x]);
  return `<div class="warn">${uiIcon('warning')}这几份承诺书/函没认出旧招标人和旧项目名称：${nn.map(f => escH(f.rel)).join('、')}。<br>如果是<b>空白文件</b>，点「一键修改并生成」会直接把招标人、项目名称、日期等填进横线/空格；如果是<b>填过的旧文件</b>，说明写法没收录，请把旧名称手动「添加一行」${sug.length ? '，或点下面疑似的旧名称加入：<br>' + sug.slice(0, 10).map(s => `<button class="sm" data-sug="${escH(JSON.stringify(s))}">${escH(s[0])}：${escH(s[1])}</button>`).join(' ') : ''}</div>`;
}
$('#btnReuseAddRow').onclick = async () => { reuseRows.push({ key: '自定义', old: '', new: '', files: [], on: true }); drawReuseTable(await fillValues()); };
$('#btnReuseApply').onclick = () => run('#btnReuseApply', async () => {
  const destRoot = P.folder || await api.call('dialog:dir');
  if (!destRoot) return;
  const values = await fillValues();
  const pairs = reuseRows.filter(r => r.on && r.old.trim() && r.new.trim()).map(r => ({ key: r.key, old: r.old, new: r.new }));
  $('#reuseResult').innerHTML = '<p class="progress">正在修改…（老 .doc 文件会调用 Word/WPS，可能要几十秒）</p>';
  const r = await api.call('reuse:apply', { sources: reuseSources, destRoot, pairs, values });
  P.lastReuseRoot = destRoot;
  // 记住刚改好的外层文件，等级要求默认用这些
  P.lastReuseOutputs = r.results.filter(x => !/[\\/]/.test(x.rel) && /\.(docx?|wps)$/i.test(x.rel) && !x.copied && !x.error).map(x => x.dest);
  await saveProject(true);
  const n = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
  $('#reuseResult').innerHTML = r.results.map(x => x.error ? `<div class="err">${uiIcon('error')}${escH(x.rel)}：${escH(x.error)}</div>`
    : x.copied ? `<div class="tip">· ${escH(x.rel)}（原样复制）</div>`
    : (x.leftover && x.leftover.length) || (x.unfilled && x.unfilled.length) || (x.missingNew && x.missingNew.length) ? `<div class="warn">${uiIcon('warning')}${escH(x.rel)}：改了 ${n(x.filled)} 处${x.leftover && x.leftover.length ? '，仍有旧内容：' + x.leftover.map(escH).join('、') : ''}${x.unfilled && x.unfilled.length ? '，未填占位：' + x.unfilled.map(u => '{{' + escH(u) + '}}').join('、') : ''}${x.missingNew && x.missingNew.length ? '，但文件里没有新的' + x.missingNew.join('、') + '——旧信息可能没认出来，请打开核对' : ''} <a class="link" data-openf="${escH(x.dest)}">打开</a></div>`
    : `<div class="ok">${uiIcon('check')}${escH(x.rel)}：${n(x.filled) ? '改了 ' + n(x.filled) + ' 处' : '无需修改'} <a class="link" data-openf="${escH(x.dest)}">打开</a></div>`).join('')
    + ((r.skipped || []).length ? `<div class="warn">${uiIcon('warning')}这几对没有替换（新值里包含旧值，换了会越套越长）：${r.skipped.map(p => escH(p.key + '「' + p.old + '」→「' + p.new + '」')).join('；')}。如确实要换，请把旧值改成更完整的一段再套用。</div>` : '')
    + `<p class="tip">输出位置：${escH(r.destRoot)}。请打开检查一遍。</p>`;
  $$('[data-openf]').forEach(a => a.onclick = () => api.call('shell:open', a.dataset.openf));
  await setupDengji(r);
  // 改好的文件里如果有投标承诺书（单独文件或商务标里的表格），承诺书卡片改用新文件
  if (!cb.src || !String(cb.src).startsWith(r.destRoot)) await loadCommit();
});

// 投标承诺书
let cb = { src: null, dest: null };
async function loadCommit(picked) {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  collectFieldForms();
  if ((!P.commitBook || !P.commitBook.length || P.commitBook[0].ver !== 2) && (P.tenderFiles.length || P.clarFiles.length)) {
    // 旧版本解析的项目没有承诺书数据（或是旧规则读的）：自动重新读取招标文件
    $('#cbTable tbody').innerHTML = '<tr><td colspan="4" class="progress">正在从招标文件读取投标承诺书数据…</td></tr>';
    try {
      const r = await api.call('req:extract', { tenderFiles: P.tenderFiles, clarFiles: P.clarFiles });
      if (isStaleProj(seq, pid)) return;
      P.commitBook = r.commitBook; P.extras = r.extras; P.sourceFiles = r.sourceFiles; if (!P.naming) P.naming = r.naming; if (!P.bxMatch) P.bxMatch = r.bxMatch;
      for (const [k, v] of Object.entries(r.fields)) if (!P.fields[k]) { P.fields[k] = v.iso || v.value; P.fieldsMeta[k] = v; }
      await saveProject(true);
      if (isStaleProj(seq, P && P.id)) return;
      renderReq();
    } catch (e) { if (!isStaleProj(seq, pid)) toast('读取失败：' + e.message, 5000); }
  }
  const pm = P.bid && P.bid.项目经理;
  const ext = (P.commitBook || []).map(r => ({ ...r }));
  for (const r of ext) if (r.no === 2 && P.fields['工期']) { const d = daysOf(P.fields['工期']); if (d) r.nums = { days: d }; }
  const root = P.lastReuseRoot || P.folder;
  const detectedSrc = picked || (root ? await api.call('commit:detect', { folder: root }) : null);
  if (isStaleProj(seq, P && P.id)) return;
  cb.src = detectedSrc;
  cb.dest = cb.src ? (root && !cb.src.startsWith(root) ? joinP(joinP(root, S.settings.filledSub || '04 商务标'), base(cb.src)) : cb.src) : null;
  $('#cbFile').textContent = cb.src || '（没找到投标承诺书：把文件拖到这个框里，或点「选择文件」，单独的投标承诺书.doc 或含承诺书表格的商务标.docx 都可以）';
  $('#cbDest').textContent = cb.dest || '';
  $('#cbPm').value = pm || '';
  cb.ext = ext;
  if (!cb.src) { cb.rows = []; $('#cbTable tbody').innerHTML = '<tr><td colspan="4" class="tip">先选择或拖入投标承诺书文件</td></tr>'; return; }
  const pvRows = await api.call('commit:preview', { src: cb.src, rows: ext, manager: pm || '' });
  if (isStaleProj(seq, P && P.id)) return;
  cb.rows = pvRows;
  for (const r of cb.rows) { const e = (P.cbEdits || {})[r.no]; if (e !== undefined) { r.value = e; r.changed = e.replace(/\s/g, '') !== String(r.orig).replace(/\s/g, ''); r.edited = true; } }
  drawCommit();
}
function drawCommit() {
  $('#cbTable tbody').innerHTML = cb.rows.map((r, i) => `<tr class="${r.changed ? '' : 'cb-same'}"><td>${r.no}</td><td>${escH(r.label)}</td>
    <td>${r.changed ? `<div class="cb-orig">原来：${escH(r.orig || '（空）')}</div>` : ''}<textarea data-cb="${i}" rows="${String(r.value).length > 60 || /\n/.test(r.value) ? 3 : 1}">${escH(r.value)}</textarea></td>
    <td>${r.changed ? '<span class="badge org">改</span>' : (r.stale ? '<span class="badge red" title="招标文件里没读到这一项，格子里沿用的是原文件（上一个项目）的数字，请打开原文核对">沿用旧数字，请核对</span>' : '<span class="badge">不改</span>')}${r.no >= 3 && r.no !== 7 && r.no !== 11 ? `<a class="src" data-cbsrc="${escH(r.label)}">原文</a>` : ''}</td></tr>`).join('');
  $$('[data-cb]').forEach(t => t.oninput = () => { const r = cb.rows[+t.dataset.cb]; r.value = t.value; r.edited = true; r.changed = t.value.replace(/\s/g, '') !== String(r.orig).replace(/\s/g, ''); P.cbEdits = P.cbEdits || {}; P.cbEdits[r.no] = t.value; });
  $$('[data-cbsrc]').forEach(a => a.onclick = async () => {
    const key = { '延误工期赔偿费金额': '工期延误赔偿费', '延误工期赔偿费限额': '赔偿费限额', '赶工措施费': '赶工措施费', '提前竣工奖': '实际施工工期提前', '实行工程履约担保的': '工程履约担保' }[a.dataset.cbsrc] || '达到优质';
    const r = await api.call('src:open', { files: P.sourceFiles || P.tenderFiles, snippet: key }); if (!r.found) toast('没精确定位到，已打开原文件');
  });
}
dropZone($('#cbCard'), files => { const f = files.find(x => /\.(docx?|wps)$/i.test(x)); if (f) loadCommit(f); else toast('请拖入投标承诺书 Word 文件'); });
dropZone($('#dengjiWrap'), async files => {
  const words = files.filter(x => /\.(docx?|wps)$/i.test(x)); if (!words.length) return toast('请拖入 Word 文件');
  const dj = words.find(x => /等级要求/.test(base(x)));
  if (dj) await loadDengji(null, dj);
  const others = words.filter(x => x !== dj);
  if (others.length) { if (!dengji) dengji = { docs: [], pages: [], texts: [] }; for (const x of others) dengji.docs.push({ rel: base(x), dest: x, on: true }); drawDengji(); }
});
$('#cbPm').oninput = async () => {
  P.bid.项目经理 = $('#cbPm').value.trim(); if (P.cbEdits) delete P.cbEdits[1];
  if (!cb.src || !cb.rows || !cb.rows.length) return;
  const pv = await api.call('commit:preview', { src: cb.src, rows: cb.ext, manager: P.bid.项目经理 });
  const r1 = cb.rows.find(r => r.no === 1); const n1 = pv.find(r => r.no === 1); if (r1 && n1) Object.assign(r1, n1); drawCommit();
};
$('#btnCbPick').onclick = async () => { const f = await api.call('dialog:files', { filters: [{ name: 'Word', extensions: ['doc', 'docx'] }] }); if (f.length) loadCommit(f[0]); };
$('#btnCbFill').onclick = () => run('#btnCbFill', async () => {
  if (!cb.src) return toast('先选择投标承诺书文件');
  const seq = _projSeq, pid = P && P.id;
  const rows = cb.rows.filter(r => r.changed && String(r.value || '').trim()).map(r => ({ no: r.no, label: r.label, value: r.value }));
  if (!rows.length) return toast('没有需要修改的格子（都和原文件一样）');
  const out = await api.call('commit:fill', { src: cb.src, dest: cb.dest, rows });
  if (isStaleProj(seq, pid)) return;
  await saveProject(true);
  const outFile = out.file || out.dest;
  let html = '';
  if (out.fallbackOnlyCommit) {
    html += `<div class="warn">${uiIcon('warning')}<b>已保留原 .doc 文件未覆盖：</b>${escH(out.warn || '本机未检测到 Word/WPS 或转换失败，软件已另行生成仅含投标承诺书的新文件，请合并或手动替换：')}<br><span class="mono">${escH(outFile)}</span> ${fileActionsHtml(outFile)}</div>`;
  } else if (out.note) {
    html += `<div class="warn">${uiIcon('warning')}${escH(out.note)}</div>`;
  }
  if (out.filled && !out.fallbackOnlyCommit) {
    html += `<div class="ok">${uiIcon('check')}改了 ${out.filled} 格（其他格子保持原样）：${escH(outFile)} ${fileActionsHtml(outFile)}</div>`;
  }
  $('#cbResult').innerHTML = html;
  wireFileActions($('#cbResult'));
});

// 等级要求
let dengji = null;
function looksLikeScreenshot(u8) {
  return new Promise(res => {
    const url = URL.createObjectURL(new Blob([u8]));
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas'); const w = 160; const h = Math.round(im.naturalHeight * w / im.naturalWidth);
      c.width = w; c.height = h; const ctx = c.getContext('2d'); ctx.drawImage(im, 0, 0, w, h);
      const top = ctx.getImageData(0, 0, w, Math.max(1, Math.round(h * 0.2))).data;
      let red = 0; for (let i = 0; i < top.length; i += 4) if (top[i] > 150 && top[i + 1] < 90 && top[i + 2] < 90) red++;
      URL.revokeObjectURL(url); res({ shot: red / (top.length / 4) > 0.04, url: URL.createObjectURL(new Blob([u8])) });
    };
    im.onerror = () => { URL.revokeObjectURL(url); res({ shot: true, url: '' }); };
    im.src = url;
  });
}
async function setupDengji(applyRes) { await loadDengji(applyRes && applyRes.destRoot); $('#dengjiWrap').scrollIntoView({ behavior: 'smooth' }); }
const djPrio = r => { const i = ['资审', '工伤', '农民工', '响应'].findIndex(k => r.includes(k)); return i < 0 ? 9 : i; };
async function loadDengji(folder, pickedFile) {
  folder = folder || P.lastReuseRoot || P.folder;
  let src = pickedFile || null; let docs = [];
  if (folder) { const d = await api.call('dengji:detect', { folder }); if (!src) src = d.dengji; docs = d.docs; }
  // 等级要求文件：输出文件夹 → 项目文件夹 → 拖进来的旧文件夹
  for (const f of [P.folder, ...(reuseSources || [])]) { if (src || !f) break; try { const d = await api.call('dengji:detect', { folder: f }); if (d && d.dengji) src = d.dengji; } catch { /* ignore */ } }
  // 承诺函：默认用上面「套用模板」刚改好的那些文件
  if (P.lastReuseOutputs && P.lastReuseOutputs.length) docs = P.lastReuseOutputs;
  const saved = !pickedFile && P.dengjiState && (!src || P.dengjiState.src === src) ? P.dengjiState : null;
  if (saved) src = saved.src;
  dengji = { src, dest: null, docs: saved && saved.docs && saved.docs.length ? saved.docs.map(d => ({ ...d })) : docs.map(f => ({ rel: base(f), dest: f, on: /承诺/.test(base(f)) })).sort((a, b) => (b.on - a.on) || djPrio(a.rel) - djPrio(b.rel)), pages: [], texts: [] };
  if (src) {
    // 生成位置：项目文件夹里的同名文件；选的是外部文件且有项目文件夹时，放到项目的整合资料目录下
    const outRoot = folder || P.folder;
    dengji.dest = outRoot && !src.startsWith(outRoot) ? joinP(joinP(outRoot, S.settings.composeSub || '03 资格证明'), base(src)) : src;
    $('#dengjiFile').textContent = src;
    try {
      const r = await api.call('docx:images', src);
      dengji.texts = r.texts;
      for (const u8 of r.images) { const h = await looksLikeScreenshot(u8); dengji.pages.push({ data: u8, keep: h.shot, url: h.url }); }
      // 前面的页全部保留，只去掉最后几页旧承诺函：默认页数 = 要放进去的承诺函个数（一份一页）
      const nOn = dengji.docs.filter(d => d.on).length;
      let cut;
      if (nOn > 0) cut = Math.max(0, dengji.pages.length - nOn);
      else { let last = -1; dengji.pages.forEach((p, i) => { if (p.keep) last = i; }); cut = last + 1; }
      dengji.pages.forEach((p, i) => { p.keep = i < cut; });
      if (saved && saved.keep && saved.keep.length === dengji.pages.length) dengji.pages.forEach((p, i) => { p.keep = saved.keep[i]; });
    } catch (e) { toast('等级要求读取失败：' + e.message + '（如果是老 .doc 格式，请用 Word/WPS 另存为 .docx 后再选）', 6000); }
  } else $('#dengjiFile').textContent = folder ? '（项目文件夹里没找到等级要求文件，请点「选择文件」）' : '（请先生成项目文件夹，或点「选择文件」）';
  $('#dengjiDest').textContent = dengji.dest || '';
  drawDengji();
}
$('#btnDjPick').onclick = () => run('#btnDjPick', async () => { const f = await api.call('dialog:files', { filters: [{ name: 'Word', extensions: ['doc', 'docx'] }] }); if (f.length) await loadDengji(null, f[0]); });
$('#btnDjReload').onclick = () => run('#btnDjReload', () => loadDengji());
$('#btnDjAddDoc').onclick = async () => { const f = await api.call('dialog:files', { filters: [{ name: 'Word', extensions: ['doc', 'docx'] }] }); if (!dengji) dengji = { docs: [], pages: [], texts: [] }; for (const x of f) dengji.docs.push({ rel: base(x), dest: x, on: true }); drawDengji(); };
function drawDengji() {
  $('#dengjiDocs').innerHTML = dengji.docs.map((d, i) => `<label><input type="checkbox" data-dj="${i}" ${d.on ? 'checked' : ''}> ${escH(d.rel)} <span class="tip">（点击上下箭头调整顺序）</span> <button class="sm" data-djup="${i}">↑</button></label>`).join('') || '<p class="tip">外面没有可用的承诺函文件</p>';
  $$('[data-dj]').forEach(c => c.onchange = () => { dengji.docs[+c.dataset.dj].on = c.checked; });
  $$('[data-djup]').forEach(b => b.onclick = e => { e.preventDefault(); const i = +b.dataset.djup; if (i > 0) { const [x] = dengji.docs.splice(i, 1); dengji.docs.splice(i - 1, 0, x); drawDengji(); } });
  $('#dengjiPages').innerHTML = (dengji.pages.length ? `<div style="width:100%" class="actions"><button class="sm" id="djKeepAll">全部保留</button><button class="sm" id="djDropAll">全部去掉</button><span class="tip">保留 ${dengji.pages.filter(p => p.keep).length} / 共 ${dengji.pages.length} 页（默认去掉最后几页 = 勾选的承诺函个数；不对就点该页下的「从这页起是承诺函」）· 按住 Shift 点两张可整段选</span></div>` : '')
    + dengji.pages.map((p, i) => `<div class="thumb ${p.keep ? 'keep' : 'drop'}" data-djp="${i}"><img src="${p.url}"><span><input type="checkbox" ${p.keep ? 'checked' : ''}> 第${i + 1}页 ${p.keep ? '保留' : '去掉'}</span><button class="sm" data-djcut="${i}">从这页起是承诺函</button></div>`).join('') || '<p class="tip">原文件里没有图片页</p>';
  let lastClick = dengji._last ?? null;
  $$('.thumb[data-djp]').forEach(el => el.onclick = e => {
    if (e.target.closest('[data-djcut]')) return;
    const i = +el.dataset.djp; const v = !dengji.pages[i].keep;
    if (e.shiftKey && lastClick !== null) { const [a, b] = [Math.min(lastClick, i), Math.max(lastClick, i)]; for (let k = a; k <= b; k++) dengji.pages[k].keep = v; }
    else dengji.pages[i].keep = v;
    dengji._last = i; drawDengji();
  });
  $$('[data-djcut]').forEach(b => b.onclick = e => { e.stopPropagation(); const i = +b.dataset.djcut; dengji.pages.forEach((p, k) => { p.keep = k < i; }); drawDengji(); });
  if ($('#djKeepAll')) { $('#djKeepAll').onclick = () => { dengji.pages.forEach(p => { p.keep = true; }); drawDengji(); }; $('#djDropAll').onclick = () => { dengji.pages.forEach(p => { p.keep = false; }); drawDengji(); }; }
}
$('#btnDengji').onclick = () => run('#btnDengji', async () => {
  if (!dengji || !dengji.src) return toast('先选择等级要求文件');
  const docs = dengji.docs.filter(d => d.on);
  $('#dengjiResult').innerHTML = '<p class="progress">正在把承诺函转成截图…</p>';
  const conv = docs.length ? await api.call('doc:toPdf', { files: docs.map(d => d.dest) }) : { results: [] };
  const newImgs = []; const notes = [];
  for (const r of conv.results) {
    if (r.error) { notes.push({ icon: "error", text: `${base(r.src)}：${r.error}` }); continue; }
    if (r.method === 'builtin') notes.push({ icon: "warning", text: `${base(r.src)}：本机没检测到 Word/WPS，用内置排版生成截图，版式可能和原文件略有差异` });
    newImgs.push(...await fileToImages(r.pdf));
  }
  const images = [...dengji.pages.filter(p => p.keep).map(p => p.data), ...newImgs];
  const out = await api.call('dengji:build', { dest: dengji.dest, texts: dengji.texts || [], images, src: dengji.src, keep: dengji.pages.map(p => p.keep), newImages: newImgs });
  if (out.note) notes.push({ icon: "warning", text: out.note });
  $('#dengjiResult').innerHTML = notes.map(n => `<div class="warn">${uiIcon(n.icon)}${escH(n.text)}</div>`).join('') + `<div class="ok">${uiIcon('check')}已生成 ${escH(out.dest)}（${out.inPlace ? '在原文件上修改，原排版不变；' : ''}保留 ${dengji.pages.filter(p => p.keep).length} 张图 + 新承诺函 ${newImgs.length} 页） <a class="link" id="openDj">打开</a></div>`;
  $('#openDj').onclick = () => api.call('shell:open', out.dest);
});

// ---- ④-B 政采与技术标辅助 ----
const SME_INDUSTRIES = [
  '建筑业', '工业', '农、林、牧、渔业', '批发业', '零售业', '交通运输业', '仓储业', '邮政业',
  '住宿业', '餐饮业', '信息传输业', '软件和信息技术服务业', '房地产开发经营', '物业管理',
  '租赁和商务服务业', '其他未列明行业',
];
function readSmeParams() {
  const numOrUndef = sel => { const v = $(sel) ? $(sel).value.trim() : ''; return v === '' ? undefined : Number(v); };
  return {
    industry: $('#smeIndustry').value,
    kind: $('#smeKind').value,
    employees: numOrUndef('#smeEmployees'),
    revenueWan: numOrUndef('#smeRevenue'),
    assetsWan: numOrUndef('#smeAssets'),
    controlledByLarge: $('#smeControlled').checked,
  };
}
function renderGovTechStep() {
  if (!P) return;
  if (!$('#smeIndustry').options.length) {
    $('#smeIndustry').innerHTML = SME_INDUSTRIES.map(x => `<option value="${escH(x)}">${escH(x)}</option>`).join('');
  }
  let savedDefaults = {};
  try { savedDefaults = JSON.parse(localStorage.getItem('bw_sme_defaults') || '{}'); } catch {}
  const sme = (P.sme && Object.keys(P.sme).length) ? P.sme : savedDefaults;
  $('#smeIndustry').value = SME_INDUSTRIES.includes(sme.industry) ? sme.industry : '建筑业';
  $('#smeKind').value = ['工程', '服务', '货物'].includes(sme.kind) ? sme.kind : ($('#smeIndustry').value === '建筑业' ? '工程' : '服务');
  $('#smeEmployees').value = sme.employees ?? '';
  $('#smeRevenue').value = sme.revenueWan ?? '';
  $('#smeAssets').value = sme.assetsWan ?? '';
  $('#smeControlled').checked = !!sme.controlledByLarge;
}
function saveSmeParamsToState() {
  const params = readSmeParams();
  if (P) P.sme = params;
  try { localStorage.setItem('bw_sme_defaults', JSON.stringify(params)); } catch {}
  return params;
}
$('#btnSmeEval').onclick = () => run('#btnSmeEval', async () => {
  const seq = _projSeq, pid = P && P.id;
  const params = saveSmeParamsToState();
  const r = await api.call('gov:smeEval', params);
  if (isStaleProj(seq, pid)) return;
  const cls = r.eligible ? 'ok' : (r.tier === '未知' ? 'warn' : 'err');
  $('#smeOut').innerHTML = `<div class="${cls}"><b>划型结果：${escH(r.tier)}${r.eligible ? '（符合中小企业声明资格）' : '（不符合声明条件）'}</b><br>${escH(r.summary || '')}<br><small>${escH(r.reason || '')}</small></div>`;
});
$('#btnSmeDocx').onclick = () => run('#btnSmeDocx', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  const params = saveSmeParamsToState();
  let outPath = P.folder ? joinP(joinP(P.folder, S.settings.filledSub || '04 商务标'), '中小企业声明函.docx')
    : await api.call('dialog:save', { defaultPath: (P.name || '项目') + '-中小企业声明函.docx', filters: [{ name: 'Word', extensions: ['docx'] }] });
  if (!outPath || isStaleProj(seq, pid)) return;
  const r = await api.call('gov:smeDocx', { params, company: S.company, project: P, projectId: P.id, outPath });
  if (isStaleProj(seq, pid)) return;
  const file = r.path || r.outPath || outPath;
  $('#smeOut').innerHTML = `<div class="ok">${uiIcon('check')}已生成《中小企业声明函》：<span class="mono">${escH(file)}</span> ${fileActionsHtml(file)}</div>`;
  wireFileActions($('#smeOut'));
});
$('#btnDevTable').onclick = () => run('#btnDevTable', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  let outPath = P.folder ? joinP(joinP(P.folder, S.settings.filledSub || '04 商务标'), (P.name || '项目') + '-点对点响应偏离表.docx')
    : await api.call('dialog:save', { defaultPath: (P.name || '项目') + '-点对点响应偏离表.docx', filters: [{ name: 'Word', extensions: ['docx'] }] });
  if (!outPath || isStaleProj(seq, pid)) return;
  const r = await api.call('gov:deviationTable', { projectId: P.id, outPath });
  if (isStaleProj(seq, pid)) return;
  const file = r.path || r.outPath || outPath;
  const cnt = r.count ?? r.totalClauses ?? 0;
  const star = r.starCount ?? r.substantialCount ?? 0;
  $('#devOut').innerHTML = `<div class="ok">${uiIcon('check')}已导出《点对点响应偏离表》（共 ${cnt} 条条款，含 ${star} 条 ★/▲ 实质性条款）：<span class="mono">${escH(file)}</span> ${fileActionsHtml(file)}</div>`;
  wireFileActions($('#devOut'));
});
function renderTechMatrixTable(r) {
  const items = r.items || [];
  if (!items.length) {
    $('#techMatrixOut').innerHTML = '<div class="warn">暂未在招标文件中解析到评分项，请先在「招标文件解析」解析招标文件后再试。</div>';
    return;
  }
  const matched = items.filter(i => i.coverage === 'matched' || (i.matchedSnippets && i.matchedSnippets.length)).length;
  const missing = items.length - matched;
  const scoreSum = items.reduce((s, i) => s + (Number.isFinite(i.score) ? i.score : 0), 0);
  const badge = cov => cov === 'matched' ? '<span class="badge grn">已匹配</span>' : cov === 'partial' ? '<span class="badge org">部分匹配</span>' : '<span class="badge red">待补充</span>';
  $('#techMatrixOut').innerHTML = `<div class="ok" style="margin-bottom:8px">识别评分项 ${items.length} 项（合计 ${Math.round(scoreSum * 100) / 100} 分）· 已匹配素材 ${matched} 项 · 待补充 ${missing} 项</div>
    <div class="table-scroll"><table class="grid"><thead><tr><th>章节</th><th>分值</th><th>评审标准</th><th>匹配技术方案片段</th><th>状态</th></tr></thead><tbody>${items.map(it =>
      `<tr><td><b>${escH(it.chapter || it.title)}</b></td><td>${it.score !== null && it.score !== undefined ? escH(it.score) + '分' : '—'}</td><td>${escH(it.criteria || '')}</td><td>${(it.matchedSnippets || []).length ? it.matchedSnippets.map(m => `<span class="badge blue">${escH(m.title)}</span>`).join(' ') : '<span class="tip">无匹配片段</span>'}</td><td>${badge(it.coverage)}</td></tr>`
    ).join('')}</tbody></table></div>`;
}
$('#btnTechPreview').onclick = () => run('#btnTechPreview', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  const r = await api.call('tech:outlineMatrix', { projectId: P.id });
  if (isStaleProj(seq, pid)) return;
  renderTechMatrixTable(r);
});
$('#btnTechDocx').onclick = () => run('#btnTechDocx', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  let outPath = P.folder ? joinP(joinP(P.folder, '05 技术标'), (P.name || '项目') + '-技术标大纲与评分矩阵.docx')
    : await api.call('dialog:save', { defaultPath: (P.name || '项目') + '-技术标大纲与评分矩阵.docx', filters: [{ name: 'Word', extensions: ['docx'] }] });
  if (!outPath || isStaleProj(seq, pid)) return;
  const r = await api.call('tech:outlineMatrix', { projectId: P.id, outPath });
  if (isStaleProj(seq, pid)) return;
  renderTechMatrixTable(r);
  const file = r.path || outPath;
  $('#techMatrixOut').insertAdjacentHTML('afterbegin', `<div class="ok">${uiIcon('check')}已导出《技术标大纲与评分矩阵》：<span class="mono">${escH(file)}</span> ${fileActionsHtml(file)}</div>`);
  wireFileActions($('#techMatrixOut'));
});
$('#btnGoSnippets').onclick = () => { go('templates'); switchTplTab('snippets'); };

// ---- ⑤ 资料整合排版 ----
function reqTextForMatch() {
  const s = P.sections || {};
  return [...(s['资格要求'] || []), ...(s['评分办法'] || []), ...(s['评审标准（招标文件数据）'] || []), ...(s['业绩/人员/证书要求'] || []), ...(s['投标文件组成'] || []), ...(s['★实质性/否决条款'] || [])].join('\n');
}
async function renderComposeStep(forceMatch) {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  const scanned = await api.call('lib:scanAll', { project: P });
  if (isStaleProj(seq, pid)) return;
  library = scanned;
  renderPersReq();
  if (!library.length) { $('#composeList').innerHTML = '<p class="tip">资料库还是空的：去「资料库」放入营业执照、资质、业绩、人员证书等资料。</p>'; return; }
  let order = P.composeOrder;
  const known = new Set((order || []).map(o => o.id));
  if (!order || forceMatch) {
    const m = await api.call('lib:match', { items: library, reqText: reqTextForMatch() });
    if (isStaleProj(seq, pid)) return;
    const mm = Object.fromEntries(m.map(x => [x.id, x]));
    order = library.map(it => ({ id: it.id, title: it.name, selected: it.virtual ? false : mm[it.id].selected, reasons: it.virtual ? [] : mm[it.id].reasons }));
  } else {
    order = order.filter(o => library.some(it => it.id === o.id));
    for (const it of library) if (!known.has(it.id)) order.push({ id: it.id, title: it.name, selected: false, reasons: [] });
  }
  P.composeOrder = order;
  drawComposeList();
}
function drawComposeList() {
  const byId = Object.fromEntries(library.map(i => [i.id, i]));
  $('#composeList').innerHTML = P.composeOrder.map((o, i) => {
    const it = byId[o.id]; if (!it) return '';
    const st = it.status === 'expired' ? '<span class="badge red">已过期 ' + escH(it.expiry) + '</span>' : it.status === 'soon' ? '<span class="badge org">将过期 ' + escH(it.expiry) + '</span>' : '';
    return `<li draggable="true" data-i="${i}" class="${o.selected ? '' : 'off'}"><input type="checkbox" data-sel="${i}" ${o.selected ? 'checked' : ''}>
      <span class="badge">${escH(it.category.replace(/^\d+\s*/, ''))}</span><input type="text" data-title="${i}" value="${escH(o.title)}">
      <small>${it.files.length}个文件</small>${st}<span class="why">${escH((o.reasons || []).join('；'))}</span></li>`;
  }).join('');
  $$('[data-sel]').forEach(c => c.onchange = () => { P.composeOrder[+c.dataset.sel].selected = c.checked; c.parentElement.classList.toggle('off', !c.checked); });
  $$('[data-title]').forEach(c => c.oninput = () => { P.composeOrder[+c.dataset.title].title = c.value; });
  let dragI = null;
  $$('#composeList li').forEach(li => {
    li.ondragstart = () => { dragI = +li.dataset.i; li.classList.add('dragging'); };
    li.ondragend = () => li.classList.remove('dragging');
    li.ondragover = e => e.preventDefault();
    li.ondrop = e => { e.preventDefault(); e.stopPropagation(); const to = +li.dataset.i; if (dragI === null || dragI === to) return; const [x] = P.composeOrder.splice(dragI, 1); P.composeOrder.splice(to, 0, x); dragI = null; drawComposeList(); };
  });
}
$('#btnMatch').onclick = () => renderComposeStep(true);
$('#btnSelAll').onclick = () => { P.composeOrder.forEach(o => o.selected = true); drawComposeList(); };
$('#btnSelNone').onclick = () => { P.composeOrder.forEach(o => o.selected = false); drawComposeList(); };

// 文件 → 图片（PDF 每页渲染；其它图片统一转 JPEG/PNG）
async function fileToImages(path, onProgress, maxPages) {
  const ext = path.toLowerCase().split('.').pop();
  const bytes = await api.call('file:read', path);
  if (ext === 'pdf') {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
    const out = [];
    for (let i = 1; i <= Math.min(doc.numPages, maxPages || 1e9); i++) {
      onProgress && onProgress(`${base(path)} 第${i}/${doc.numPages}页`);
      const page = await doc.getPage(i);
      const vp0 = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, 1800 / Math.max(vp0.width, vp0.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      out.push(await canvasBytes(c, 'image/jpeg', 0.88));
    }
    await doc.destroy();
    return out;
  }
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png') return [new Uint8Array(bytes)];
  // bmp/gif/webp → png
  const blob = new Blob([bytes]); const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('图片无法读取：' + base(path))); im.src = url; });
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0);
    return [await canvasBytes(c, 'image/jpeg', 0.9)];
  } finally { URL.revokeObjectURL(url); }
}
const canvasBytes = (c, type, q) => new Promise(res => c.toBlob(async b => res(new Uint8Array(await b.arrayBuffer())), type, q));

async function collectComposeImages(chosen, byId, onProgress) {
  const imgs = [];
  for (const o of chosen) {
    const it = byId[o.id];
    const wordFiles = [];
    for (const f of it.files) {
      if (/\.(docx?|wps)$/i.test(f)) wordFiles.push(f);
      else {
        onProgress && onProgress(`正在处理：${o.title}（${base(f)}）`);
        imgs.push(...await fileToImages(f, m => onProgress && onProgress(`正在转换：${m}`)));
      }
    }
    if (wordFiles.length) {
      onProgress && onProgress(`正在把 Word 资料转为 PDF 页面：${o.title}`);
      const conv = await api.call('doc:toPdf', { files: wordFiles });
      for (const cr of conv.results || []) {
        if (cr.error || !cr.pdf) throw new Error(`${base(cr.src)} 转换失败：${cr.error || '未知错误'}`);
        imgs.push(...await fileToImages(cr.pdf, m => onProgress && onProgress(`正在渲染：${m}`)));
      }
    }
  }
  return imgs;
}
async function generateComposePdf(chosen, byId, title, maxSizeMB) {
  const dest = P.folder ? joinP(joinP(P.folder, S.settings.composeSub || '03 资格证明'), title + '.pdf')
    : await api.call('dialog:save', { defaultPath: title + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (!dest) return null;
  const imgs = await collectComposeImages(chosen, byId, m => { $('#composeResult').innerHTML = `<p class="progress">${escH(m)}</p>`; });
  if (!imgs.length) throw new Error('所选资料没有可生成 PDF 的页面');
  $('#composeResult').innerHTML = `<p class="progress">正在生成压线 PDF${maxSizeMB ? `（目标 ≤ ${maxSizeMB}MB）` : ''}…</p>`;
  return await api.call('pdf:fromImagesInfo', imgs, dest, maxSizeMB > 0 ? { maxSizeMB } : {});
}
$('#btnCompose').onclick = () => run('#btnCompose', async () => {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  const byId = Object.fromEntries(library.map(i => [i.id, i]));
  const chosen = (P.composeOrder || []).filter(o => o.selected && byId[o.id]);
  if (!chosen.length) return toast('请勾选要放进去的资料');
  const expired = chosen.filter(o => byId[o.id].status === 'expired');
  if (expired.length && !confirm('以下资料已过期，仍要放进去吗？\n' + expired.map(o => o.title).join('\n'))) return;
  const sections = []; const cn = '一二三四五六七八九十';
  const num = i => i < 10 ? cn[i] : i < 20 ? '十' + (i === 10 ? '' : cn[i - 10]) : String(i + 1);
  for (let i = 0; i < chosen.length; i++) {
    const o = chosen[i]; const it = byId[o.id];
    const sec = { title: `${num(i)}、${o.title}`, images: [], docxFiles: [] };
    for (const f of it.files) {
      $('#composeResult').innerHTML = `<p class="progress">正在处理：${escH(o.title)}…</p>`;
      if (/\.docx$/i.test(f)) sec.docxFiles.push(f);
      else sec.images.push(...await fileToImages(f, m => { $('#composeResult').innerHTML = `<p class="progress">正在转换：${escH(m)}</p>`; }));
    }
    sections.push(sec);
  }
  if (isStaleProj(seq, pid)) return;
  const title = $('#composeTitle').value.trim() || '资格证明文件';
  let dest;
  if (P.folder) dest = joinP(joinP(P.folder, S.settings.composeSub || '03 资格证明'), title + '.docx');
  else dest = await api.call('dialog:save', { defaultPath: title + '.docx', filters: [{ name: 'Word', extensions: ['docx'] }] });
  if (!dest || isStaleProj(seq, pid)) { if ($('#composeResult')) $('#composeResult').innerHTML = ''; return; }
  $('#composeResult').innerHTML = '<p class="progress">正在生成 Word…</p>';
  const r = await api.call('compose:build', { dest, docTitle: title, projectName: P.fields['项目名称'] || '', sections, withToc: $('#composeToc').checked });
  if (isStaleProj(seq, pid)) return;
  let pdfRes = null;
  if ($('#composeAlsoPdf') && $('#composeAlsoPdf').checked) {
    const maxMb = Number($('#composePdfMaxMb').value) || 0;
    pdfRes = await generateComposePdf(chosen, byId, title, maxMb);
    if (isStaleProj(seq, pid)) return;
  }
  await saveProject(true);
  if (isStaleProj(seq, pid)) return;
  const pdfPath = pdfRes && (pdfRes.path || pdfRes.dest);
  $('#composeResult').innerHTML = `<div class="ok">${uiIcon('check')}已生成 Word：${escH(r.dest)}（${r.sections} 项资料） ${fileActionsHtml(r.dest)}<br>打开时如果提示「是否更新域」，选「是」即可生成目录页码。${r.wordParts ? '<br>其中 Word 资料是整份嵌入的：用 Microsoft Word 打开最稳；WPS 若显示不全，把该资料另存为 PDF 再放进资料库。' : ''}</div>`
    + (pdfRes ? `<div class="ok">${uiIcon('check')}已同步生成 PDF：${escH(pdfPath)}（${pdfRes.pages}页${pdfRes.sizeBytes ? '，' + fmtBytes(pdfRes.sizeBytes) : ''}${pdfRes.compressed ? '，已按体积上限压缩' : ''}） ${fileActionsHtml(pdfPath)}</div>` : '');
  wireFileActions($('#composeResult'));
});
$('#btnComposePdf').onclick = () => run('#btnComposePdf', async () => {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  const byId = Object.fromEntries(library.map(i => [i.id, i]));
  const chosen = (P.composeOrder || []).filter(o => o.selected && byId[o.id]);
  if (!chosen.length) return toast('请勾选要放进去的资料');
  const title = $('#composeTitle').value.trim() || '资格证明文件';
  const maxMb = Number($('#composePdfMaxMb').value) || 0;
  const pr = await generateComposePdf(chosen, byId, title, maxMb);
  if (!pr || isStaleProj(seq, pid)) return;
  const pdfPath = pr.path || pr.dest;
  $('#composeResult').innerHTML = `<div class="ok">${uiIcon('check')}已生成压线 PDF：${escH(pdfPath)}（${pr.pages}页${pr.sizeBytes ? '，' + fmtBytes(pr.sizeBytes) : ''}${pr.compressed ? '，已按体积上限压缩' : ''}） ${fileActionsHtml(pdfPath)}</div>`;
  wireFileActions($('#composeResult'));
});

// ---- ⑥ 新点投标文件 ----
const NODE_RULES = [
  [/营业执照/, { cats: ['营业执照'] }],
  [/安全生产许可/, { cats: ['安全生产许可证'] }],
  [/资质|等级要求/, { cats: ['资质证书'] }],
  [/技术负责人/, { cats: ['人员证书'], keys: ['技术负责人', '职称', '工程师'] }],
  [/项目负责人|项目经理|建造师/, { cats: ['人员证书'], keys: ['建造师', '项目负责人', '项目经理', '安全考核', 'B证'] }],
  [/现场管理人员|施工员|质量员|安全员/, { cats: ['人员证书'], keys: ['施工员', '质量员', '安全员', '资料员', '材料员', '机械员', '标准员', '劳务员', 'C证', '安全生产管理'] }],
  [/类似工程|业绩/, { cats: ['业绩'] }],
  [/信用/, { cats: ['信用查询'] }],
  [/法定代表人|委托代理人|身份证/, { cats: ['法人与授权'] }],
  [/保证金/, { keys: ['保证金', '保函'] }],
  [/体系|ISO/, { cats: ['体系认证'] }],
  [/财务/, { cats: ['财务报表'] }],
  [/社保|纳税/, { cats: ['纳税与社保'] }],
];
function matchPersMonthlyForJxNode(nodeName, allLib) {
  const picked = new Set();
  const pr = P && P.persReq;
  if (!pr) return picked;
  const nm = String(nodeName || '');
  const roles = (pr.roles || []).filter(r => r.on !== false && r.personId);
  const roleMatches = role => {
    if (/技术负责人|总工/.test(nm)) return /技术负责人/.test(role);
    if (/项目负责人|项目经理|建造师/.test(nm)) return /项目经理|项目负责人/.test(role);
    if (/现场管理人员|施工员|质量员|安全员|资料员|材料员|五大员|八大员/.test(nm)) return /施工员|质量员|安全员|资料员|材料员|造价员|测量员|试验员/.test(role);
    if (/人员|拟派/.test(nm)) return true;
    return nm.includes(role);
  };
  for (const r of roles) {
    if (!roleMatches(r.role)) continue;
    const certs = allLib.filter(it => it.virtual && it.personId === r.personId && (!r.needs || !r.needs.length || r.needs.includes(it.type)));
    const nonMonthly = certs.filter(c => !['社保', '公积金'].includes(c.type));
    const seenTypes = new Set();
    for (const c of nonMonthly) {
      if (!seenTypes.has(c.type)) { seenTypes.add(c.type); picked.add(c.id); }
    }
    for (const mt of ['社保', '公积金']) {
      if (r.needs && r.needs.length && !r.needs.includes(mt)) continue;
      const mCerts = certs.filter(c => c.type === mt).sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')));
      for (const c of mCerts.slice(0, Math.max(1, +r.months || 1))) picked.add(c.id);
    }
  }
  const comp = (pr.company || []).filter(c => c.on !== false && c.monthlyId);
  if (/信用|失信|纳税|社保|公积金|财务/.test(nm)) {
    for (const c of comp) {
      const mItem = allLib.find(it => it.id === 'monthly:' + c.monthlyId);
      if (mItem && (nm.includes(c.key) || (/信用/.test(nm) && /信用|失信|违法|裁判|行贿|政府采购/.test(c.key)) || (/社保|纳税/.test(nm) && /社保|纳税|公积金/.test(c.key)))) {
        picked.add(mItem.id);
      }
    }
  }
  return picked;
}
function autoPick(nodeName, allLib) {
  const list = allLib || [];
  const picked = matchPersMonthlyForJxNode(nodeName, list);
  const rule = NODE_RULES.find(([re]) => re.test(nodeName));
  if (rule) {
    const { cats = [], keys = [] } = rule[1];
    for (const it of list) {
      if (it.virtual && it.personId && P && P.persReq && (P.persReq.roles || []).some(r => r.personId)) continue;
      const inCat = cats.some(c => (it.category || '').includes(c));
      const hay = it.name + ' ' + (it.tags || '');
      const keyHit = keys.some(k => hay.includes(k));
      if ((cats.length && keys.length && inCat && keyHit) || (cats.length && !keys.length && inCat) || (!cats.length && keyHit)) {
        picked.add(it.id);
      }
    }
  }
  return [...picked];
}
async function renderJxStep(forceResync = false) {
  if (!P || !P.jx) return;
  const seq = _projSeq, pid = P.id;
  const allLib = await api.call('lib:scanAll', { project: P });
  if (isStaleProj(seq, pid)) return;
  const pk = (P.jx.packages || []).map(p => `${p.kind}：${p.meta.标段编号}（${p.meta.生成时间}）`).join('；');
  $('#jxInfo').textContent = pk;
  if (!P.jxPicks || forceResync) {
    P.jxPicks = {};
    for (const n of P.jx.catalog.filter(n => n.kind === 'scan')) P.jxPicks[n.no] = autoPick(n.name, allLib);
  }
  const listPdfs = P.jx.listPdfs || [];
  $('#jxListPdfs').innerHTML = listPdfs.length ? `<div class="warn" style="margin-bottom:10px"><b>工程量清单（${listPdfs.length}份）：</b>${fileListHtml(listPdfs)}</div>` : '';
  wireFileActions($('#jxListPdfs'));
  const kindTxt = { template: '<span class="badge blue">模板·自动填</span>', scan: '<span class="badge org">扫描件</span>', tool: '<span class="badge">工具内生成</span>' };
  const cats = [...new Set(allLib.map(i => i.category))];
  const rows = P.jx.catalog.map(n => {
    if (n.kind === 'group') return `<tr class="jx-group"><td>${escH(n.no)}</td><td colspan="3">${escH(n.name)}</td></tr>`;
    let src = '';
    if (n.kind === 'template') src = `招标文件自带模板（${escH(n.tplExt)}）${n.needSign ? ' · 需签章' : ''}`;
    else if (n.kind === 'tool') src = '<span class="tip">在新点投标工具 / 计价软件中生成</span>';
    else {
      const sel = new Set(P.jxPicks[n.no] || []);
      const names = allLib.filter(i => sel.has(i.id)).map(i => escH(i.name) + (i.status === 'expired' ? '<span class="red">（已过期）</span>' : ''));
      src = `<details class="jx-pick"><summary>${sel.size ? '已选 ' + sel.size + ' 份：' + names.join('、') : '<span class="red">未选资料（点开选择）</span>'}</summary><div class="opts">${cats.map(c => `<div class="cat">${escH(c)}</div>` + allLib.filter(i => i.category === c).map(i => `<label><input type="checkbox" data-jxpick="${escH(n.no)}" value="${escH(i.id)}" ${sel.has(i.id) ? 'checked' : ''}>${escH(i.name)}</label>`).join('')).join('') || '资料库是空的'}</div></details>`;
    }
    return `<tr><td>${escH(n.no)}</td><td>${escH(n.name)}</td><td>${kindTxt[n.kind] || ''}</td><td>${src}</td></tr>`;
  });
  const att = (P.jx.attachments || []).map(a => `<tr><td>附件</td><td>${escH(base(a))}</td><td>${/\.pdf$/i.test(a) ? '<span class="badge">PDF</span>' : '<span class="badge blue">模板·自动填</span>'}</td><td>${/\.pdf$/i.test(a) ? '原样放出，需打印签字盖章后扫描' : '招标文件附件，自动填写'}</td></tr>`);
  $('#jxTable tbody').innerHTML = rows.join('') + (att.length ? `<tr class="jx-group"><td></td><td colspan="3">招标文件附件（承诺函/保函/授权书等）</td></tr>` + att.join('') : '');
  $$('[data-jxpick]').forEach(c => c.onchange = () => {
    const no = c.dataset.jxpick; const set = new Set(P.jxPicks[no] || []);
    c.checked ? set.add(c.value) : set.delete(c.value); P.jxPicks[no] = [...set];
  });
  $$('.jx-pick').forEach(d => d.ontoggle = () => { if (!d.open) renderJxStep(); });
  $('#jxDest').textContent = P.folder ? joinP(P.folder, S.settings.jxSub || '09 新点投标文件') : '（请先在「生成文件夹」生成项目文件夹；否则会让你选择输出位置）';
}
$('#btnJxSync').onclick = () => run('#btnJxSync', async () => { await renderJxStep(true); toast('已按人员与月更要求同步扫描件匹配'); });
$('#btnJxBuild').onclick = () => run('#btnJxBuild', async () => {
  if (!P || !P.jx) return;
  const seq = _projSeq, pid = P.id;
  const outDir = P.folder ? joinP(P.folder, S.settings.jxSub || '09 新点投标文件') : await api.call('dialog:dir');
  if (!outDir || isStaleProj(seq, pid)) return;
  const allLib = await api.call('lib:scanAll', { project: P });
  if (isStaleProj(seq, pid)) return;
  const values = await fillValues();
  if (isStaleProj(seq, pid)) return;
  $('#jxResult').innerHTML = '<p class="progress">正在生成模板类文件…（首次调用 Word/WPS 可能要几十秒）</p>';
  const r = await api.call('jx:build', { project: P, values, outDir, exportPdf: $('#jxPdf').checked, useLibraryTemplates: $('#jxUseLib').checked });
  if (isStaleProj(seq, pid)) return;
  const scanRes = [];
  const byId = Object.fromEntries(allLib.map(i => [i.id, i]));
  const maxSizeMB = Number($('#jxPdfMaxMb').value) || 0;
  for (const n of P.jx.catalog.filter(n => n.kind === 'scan')) {
    const ids = (((P.jxPicks || {})[n.no]) || []).filter(id => byId[id]);
    if (!ids.length) { scanRes.push({ title: `${n.no} ${n.name}`, empty: true }); continue; }
    const imgs = []; const skipped = []; const wordFiles = [];
    for (const id of ids) for (const f of byId[id].files) {
      if (/\.(docx?|wps)$/i.test(f)) wordFiles.push(f);
      else {
        $('#jxResult').innerHTML = `<p class="progress">正在生成扫描件：${escH(n.no + ' ' + n.name)} — ${escH(base(f))}</p>`;
        imgs.push(...await fileToImages(f));
      }
    }
    if (wordFiles.length) {
      $('#jxResult').innerHTML = `<p class="progress">正在转换 Word 资料为扫描件页：${escH(n.no + ' ' + n.name)}…</p>`;
      const conv = await api.call('doc:toPdf', { files: wordFiles });
      for (const cr of conv.results || []) {
        if (cr.error || !cr.pdf) skipped.push(`${base(cr.src)}（${cr.error || '转换失败'}）`);
        else imgs.push(...await fileToImages(cr.pdf));
      }
    }
    if (isStaleProj(seq, pid)) return;
    if (!imgs.length) { scanRes.push({ title: `${n.no} ${n.name}`, error: '没有可生成 PDF 的文件' + (skipped.length ? '：' + skipped.join('、') : '') }); continue; }
    const name = `${n.no} ${n.name}`.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').slice(0, 80);
    const outPdf = joinP(outDir, name + '.pdf');
    const pr = await api.call('pdf:fromImagesInfo', imgs, outPdf, maxSizeMB > 0 ? { maxSizeMB } : {});
    if (isStaleProj(seq, pid)) return;
    scanRes.push({ title: `${n.no} ${n.name}`, dest: pr.path || outPdf, pages: pr.pages, sizeBytes: pr.sizeBytes, compressed: pr.compressed, skipped });
  }
  P.jxOut = outDir; await saveProject(true);
  if (isStaleProj(seq, pid)) return;
  const line = x => x.error ? `<div class="err">${uiIcon('error')}${escH(x.title)}：${escH(x.error)}</div>`
    : x.empty ? `<div class="warn">${uiIcon('warning')}${escH(x.title)}：没选资料，未生成</div>`
    : x.note ? `<div class="warn">${uiIcon('warning')}${escH(x.title)}：${escH(x.note)} ${fileActionsHtml(x.dest)}</div>`
    : `<div class="ok">${uiIcon('check')}${escH(x.title)}${x.pages ? `（${x.pages}页PDF${x.sizeBytes ? ' · ' + fmtBytes(x.sizeBytes) : ''}${x.compressed ? ' · 已压线压缩' : ''}）` : ''}${x.filled ? `：填了 ${Object.values(x.filled).reduce((a, b) => a + b, 0)} 处` : ''}${x.from && x.from.startsWith('模板库') ? ' · 用了' + escH(x.from) : ''}${x.pdf ? ' · 已导出PDF' : ''} ${fileActionsHtml(x.dest)}</div>`;
  $('#jxResult').innerHTML = (r.officeError === 'NO_OFFICE' ? '<div class="warn">本机没检测到 Word / WPS：.doc 格式的模板无法自动填写，已原样放出。装了 Word 或 WPS 后再点一次即可自动填。</div>' : '')
    + r.results.map(line).join('') + scanRes.map(line).join('')
    + `<p class="tip">输出位置：${escH(outDir)}。请逐份检查后再在新点投标工具中导入、签章。</p>`;
  wireFileActions($('#jxResult'));
});
$('#btnJxOpen').onclick = () => (P.jxOut || P.folder) ? api.call('shell:open', P.jxOut || P.folder) : toast('还没生成');

// ---------------- 标讯导入 ----------------
let BXD = { items: [] }; const bxSel = new Set(); let bxShowAll = false;
// 导入时间按本机时间显示（存的是 UTC，直接截字符串会差 8 小时）
const localTime = iso => { const d = new Date(iso); if (!iso || isNaN(d)) return ''; const z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
async function loadBx() {
  BXD = await api.call('bx:get');
  bxShowAll = false;
  $('#bxInfo').textContent = BXD.items.length ? `当前标讯：${BXD.name || ''}（导入于 ${localTime(BXD.importedAt)}，共 ${BXD.items.length} 个项目，标红 ${BXD.items.filter(i => i.marked).length} 个）` : '还没导入标讯表';
  const sheets = [...new Set(BXD.items.map(i => i.sheet))];
  $('#bxSheet').innerHTML = '<option value="">全部表</option>' + sheets.map(x => `<option>${escH(x)}</option>`).join('');
  bxSel.clear(); BXD.items.filter(i => i.marked).forEach(i => bxSel.add(i.id));
  drawBx();
}
const bxName = it => { const md = it.date ? it.date.split('-').map(Number) : null; return [md ? `${md[1]}.${md[2]}` : '', it.county, it.town, it.type, '', it.insurance].join(''); };
function drawBx() {
  const q = $('#bxSearch').value.trim(), sh = $('#bxSheet').value, sec = $('#bxSec').value, red = $('#bxOnlyRed').checked;
  const list = BXD.items.filter(i => (!red || i.marked) && (!sh || i.sheet === sh) && (!sec || i.section === sec) && (!q || (i.name + i.area + i.city + i.qual).includes(q)));
  const shown = bxShowAll ? list : list.slice(0, 400);
  $('#bxTruncWarn').innerHTML = list.length > 400
    ? (!bxShowAll
      ? `<div class="warn">${uiIcon('warning')}当前筛选结果共 <b>${list.length}</b> 条，为防表格卡顿仅显示前 400 条。<button type="button" class="sm" id="btnBxToggleAll">显示全部 ${list.length} 条</button></div>`
      : `<div class="tip">正在显示全部 ${list.length} 条 <button type="button" class="sm" id="btnBxToggleAll">收起至前 400 条</button></div>`)
    : '';
  if ($('#btnBxToggleAll')) $('#btnBxToggleAll').onclick = () => { bxShowAll = !bxShowAll; drawBx(); };
  $('#bxTable tbody').innerHTML = shown.map(i => `<tr class="${i.marked ? 'bx-red' : ''}"><td><input type="checkbox" data-bx="${escH(i.id)}" ${bxSel.has(i.id) ? 'checked' : ''}></td>
    <td>${escH(i.date.slice(5))} ${escH(i.time)}</td><td>${escH(i.area || i.city)}</td><td title="${escH(i.req)}">${escH(i.name)}${i.status ? ` <span class="badge">${escH(i.status)}</span>` : ''}</td>
    <td>${escH(i.amount)}</td><td>${escH(i.qual)}</td><td>${escH(i.deposit)}</td><td>${escH(i.defense)}</td><td title="${escH(i.req)}"><b>${escH(i.insurance)}</b></td><td class="mono">${escH(bxName(i))}</td>
    <td>${Object.entries(i.links).filter(([, u]) => u).map(([k, u]) => `<a class="src" data-url="${escH(u)}">${k}</a>`).join('')}</td></tr>`).join('') || '<tr><td colspan="11" class="tip">没有符合条件的项目' + (red ? '（表里没有标红的行？可以取消「只看标红的」）' : '') + '</td></tr>';
  $$('[data-bx]').forEach(c => c.onchange = () => { c.checked ? bxSel.add(c.dataset.bx) : bxSel.delete(c.dataset.bx); $('#bxSelInfo').textContent = `已勾选 ${bxSel.size} 个`; });
  $$('[data-url]').forEach(a => a.onclick = () => api.call('shell:url', a.dataset.url));
  $('#bxSelInfo').textContent = `已勾选 ${bxSel.size} 个`;
}
['#bxSearch', '#bxSheet', '#bxSec', '#bxOnlyRed'].forEach(id => { $(id).oninput = drawBx; $(id).onchange = drawBx; });
$('#bxAll').onchange = () => { $$('[data-bx]').forEach(c => { c.checked = $('#bxAll').checked; c.checked ? bxSel.add(c.dataset.bx) : bxSel.delete(c.dataset.bx); }); $('#bxSelInfo').textContent = `已勾选 ${bxSel.size} 个`; };
const importBx = f => run('#btnBxPick', async () => { const r = await api.call('bx:import', { file: f }); toast(`已导入 ${r.items.length} 个项目，标红 ${r.items.filter(i => i.marked).length} 个`); await loadBx(); });
dropZone($('#dropBx'), files => { const f = files.find(x => /\.xlsx$/i.test(x)); if (f) importBx(f); else toast('请拖入 .xlsx 标讯表'); });
$('#btnBxClear').onclick = () => run('#btnBxClear', async () => {
  if (!BXD.items.length) return toast('还没导入标讯表');
  if (!confirm(`清空当前导入的标讯（${BXD.name || ''}，共 ${BXD.items.length} 个项目）？\n\n已经用标讯建好的项目和文件夹不受影响；电脑上的标讯 xlsx 文件也不会删。`)) return;
  await api.call('bx:clear'); $('#bxResult').innerHTML = ''; toast('已清空标讯'); await loadBx();
});
$('#btnBxPick').onclick = async () => { const f = await api.call('dialog:files', { filters: [{ name: '标讯表', extensions: ['xlsx'] }] }); if (f.length) importBx(f[0]); };
$('#btnBxCreate').onclick = () => run('#btnBxCreate', async () => {
  const items = BXD.items.filter(i => bxSel.has(i.id));
  if (!items.length) return toast('先勾选项目');
  const exist = new Set(S.projects.map(p => p.bxMatch && p.bxMatch.id).filter(Boolean));
  const todo = items.filter(i => !exist.has(i.id));
  if (!todo.length) return toast('勾选的项目都已经建过了');
  const r = await api.call('bx:create', { items: todo });
  S.projects = r.projects;
  $('#bxResult').innerHTML = `<div class="ok">${uiIcon('check')}建好 ${r.created.length} 个项目文件夹：<br>${r.created.map(c => escH(c.dir)).join('<br>')}<br>之后把各项目下载的 JXZF 拖到首页，会自动对上这个项目继续做。</div>`;
});

// ---------------- 资料库 ----------------
async function loadLibrary() {
  library = await api.call('lib:scan');
  const cats = S.categories.map(c => c.name);
  const extra = [...new Set(library.map(i => i.category))].filter(c => !cats.includes(c));
  const all = [...cats, ...extra];
  const exp = library.filter(i => i.status === 'expired').length, soon = library.filter(i => i.status === 'soon').length;
  $('#libStats').innerHTML = `<p>共 ${library.length} 份资料${exp ? `，<span class="red">${exp} 份已过期</span>` : ''}${soon ? `，<span class="orange">${soon} 份60天内过期</span>` : ''}</p>`;
  $('#libList').innerHTML = all.map(cat => {
    const items = library.filter(i => i.category === cat);
    return `<div class="card lib-cat" data-cat="${escH(cat)}"><h3>${escH(cat)} <small>${items.length} 份 · 可拖入文件${items.length ? ` · <label class="chk"><input type="checkbox" style="width:auto" data-libcatall="${escH(cat)}"> 全选本类</label>` : ''}</small></h3>
    ${items.map(it => `<div class="lib-item"><input type="checkbox" style="width:auto" data-libsel="${escH(it.id)}" data-libname="${escH(it.name)}"><span class="nm">${escH(it.name)} <small class="tip">${it.files.length > 1 ? it.files.length + '个文件' : base(it.files[0])}</small></span>
      ${it.status === 'expired' ? '<span class="badge red">已过期</span>' : it.status === 'soon' ? '<span class="badge org">将过期</span>' : it.status === 'ok' ? '<span class="badge grn">有效</span>' : ''}
      <label class="tip">有效期</label><input type="date" data-exp="${escH(it.id)}" value="${escH(it.expiry)}">
      <input placeholder="关键词(选填)" data-tags="${escH(it.id)}" value="${escH(it.tags)}">
      ${it.files.length === 1 ? fileActionsHtml(it.files[0]) : ''}<button class="sm danger" data-libdel="${escH(it.id)}" data-libname="${escH(it.name)}">删除</button>
      ${it.files.length > 1 ? `<div class="lib-item-files">${fileListHtml(it.files)}</div>` : ''}</div>`).join('') || '<p class="tip">（空）</p>'}</div>`;
  }).join('');
  wireFileActions($('#libList'));
  $$('[data-exp]').forEach(i => i.onchange = async () => { await api.call('lib:meta', { id: i.dataset.exp, meta: { expiry: i.value } }); loadLibrary(); });
  $$('[data-tags]').forEach(i => i.onchange = () => api.call('lib:meta', { id: i.dataset.tags, meta: { tags: i.value } }));
  $$('[data-libdel]').forEach(b => b.onclick = async () => {
    if (!confirm(`删除资料「${b.dataset.libname}」？\n\n会移到回收站，需要时可以从回收站还原。`)) return;
    try { await api.call('file:trash', { libIds: [b.dataset.libdel] }); toast('已删除（在回收站里）'); } catch (e) { toast('删除失败：' + e.message, 5000); }
    loadLibrary();
  });
  $$('[data-libcatall]').forEach(c => c.onchange = () => c.closest('.lib-cat').querySelectorAll('[data-libsel]').forEach(x => { x.checked = c.checked; }));
  $$('.lib-cat').forEach(el => dropZone(el, async files => { await api.call('lib:import', { files, category: el.dataset.cat }); toast('已放入「' + el.dataset.cat + '」'); loadLibrary(); }, { stopProp: true }));
}
$('#btnLibDelSel').onclick = async () => {
  const sel = $$('[data-libsel]').filter(c => c.checked);
  if (!sel.length) return toast('先勾选要删除的资料');
  if (!confirm(`删除勾选的 ${sel.length} 份资料？\n${sel.slice(0, 12).map(c => '· ' + c.dataset.libname).join('\n')}${sel.length > 12 ? '\n……' : ''}\n\n会移到回收站，需要时可以从回收站还原。`)) return;
  try { const r = await api.call('file:trash', { libIds: sel.map(c => c.dataset.libsel) }); toast(`已删除 ${r.length} 份（在回收站里）`); } catch (e) { toast('删除失败：' + e.message, 5000); }
  loadLibrary();
};
$('#btnLibOpen').onclick = () => api.call('shell:open', S.settings.libraryDir);
$('#btnLibReload').onclick = loadLibrary;

// ---------------- 人员库 + 按招标文件要求带入（2026-12-10 深化第2/3期） ----------------
let PERS = [], PERS_META = { types: [], roles: [] }, perSel = null;
async function loadPersons() {
  const r = await api.call('person:list'); PERS = r.persons; PERS_META = r;
  if (!PERS.find(p => p.id === perSel)) perSel = PERS[0] ? PERS[0].id : null;
  drawPersons();
}
async function drawPersonOcc() {
  const p = PERS.find(x => x.id === perSel); const el = $('#perOcc'); if (!p || !el) return;
  const r = await api.call('person:occupancy', { personId: p.id });
  el.innerHTML = r.list.length ? `<span class="badge org">占用中</span> ` + r.list.map(o => `${escH(o.project)}（${escH(o.role)}${o.bidDate ? '，开标 ' + escH(o.bidDate) : ''}）`).join('；') : '当前没有被在投项目占用';
}
function drawPersons() {
  $('#perList').innerHTML = PERS.length ? PERS.map(p => {
    const exp = (p.certs || []).filter(c => c.expiry && Math.floor((new Date(c.expiry + 'T23:59:59') - Date.now()) / 86400000) < 90).length;
    return `<div class="lib-item" style="cursor:pointer;${p.id === perSel ? 'background:#eef2f9;' : ''}" data-persel="${escH(p.id)}"><span class="nm"><b>${escH(p.name)}</b> <small class="tip">${escH(p.role || '未填岗位')} · ${(p.certs || []).length}件</small></span>${exp ? '<span class="badge org">到期提醒</span>' : ''}</div>`;
  }).join('') : '<p class="tip">还没有人员。点右上「新增人员」。</p>';
  $$('[data-persel]').forEach(d => d.onclick = () => { perSel = d.dataset.persel; drawPersons(); });
  const p = PERS.find(x => x.id === perSel);
  if (!p) { $('#perDetail').innerHTML = ''; return; }
  const rows = (p.certs || []).map(c => {
    const days = c.expiry ? Math.floor((new Date(c.expiry + 'T23:59:59') - Date.now()) / 86400000) : null;
    const st = days === null ? '' : days < 0 ? `<span class="badge red">已过期</span>` : days <= 90 ? `<span class="badge org">${days}天</span>` : '<span class="badge grn">有效</span>';
    return `<tr><td>${escH(c.type)}${c.label ? `<br><small class="tip">${escH(c.label)}</small>` : ''}</td><td>${escH(c.no) || '—'}</td><td>${escH(c.month) || '—'}</td><td>${escH(c.expiry) || '—'} ${st}</td><td>${fileListHtml(c.files)}</td>
      <td><button class="sm" data-cedit="${escH(c.id)}">编辑</button><button class="sm danger" data-cdel="${escH(c.id)}">删除</button></td></tr>`;
  }).join('');
  $('#perDetail').innerHTML = `<div class="card"><h3>${escH(p.name)}</h3><div id="perOcc" class="tip"></div>
    <div class="form">
      <div class="f"><label>姓名</label><input id="pfName" value="${escH(p.name)}"></div>
      <div class="f"><label>岗位</label><input id="pfRole" list="roleList" value="${escH(p.role)}"><datalist id="roleList">${PERS_META.roles.map(r => `<option value="${r}">`).join('')}</datalist></div>
      <div class="f"><label>手机</label><input id="pfPhone" value="${escH(p.phone)}"></div>
      <div class="f"><label>备注</label><input id="pfNote" value="${escH(p.note)}"></div>
    </div>
    <div class="actions"><button class="primary" id="btnPfSave">保存</button><button class="danger" id="btnPfDel">删除这个人（证件文件移到回收站）</button></div></div>
    <div class="card"><h3>证件</h3>
    <table class="grid"><thead><tr><th>类型</th><th>编号</th><th>月份</th><th>有效期</th><th>附件</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="tip">还没有证件</td></tr>'}</tbody></table>
    <div class="actions"><button class="primary" id="btnCertAdd">${uiIcon('add')}添加证件</button><button id="btnClaim">从资料库认领（文件名含「${escH(p.name)}」的）</button></div></div>`;
  wireFileActions($('#perDetail'));
  $('#btnPfSave').onclick = async () => { try { PERS = await api.call('person:save', { id: p.id, name: $('#pfName').value, role: $('#pfRole').value, phone: $('#pfPhone').value, note: $('#pfNote').value }); drawPersons(); toast('已保存'); } catch (e) { toast(e.message, 4000); } };
  $('#btnPfDel').onclick = async () => { if (!confirm(`删除「${p.name}」及其全部证件记录？\n证件文件会移到回收站（从资料库认领来的文件不动）。`)) return; PERS = await api.call('person:delete', p.id); perSel = null; await loadPersons(); };
  $('#btnCertAdd').onclick = () => addCert(p);
  $$('[data-cdel]').forEach(b => b.onclick = async () => { if (!confirm('删除这条证件？文件会移到回收站。')) return; await api.call('person:delCert', { personId: p.id, certId: b.dataset.cdel }); loadPersons(); });
  $$('[data-cedit]').forEach(b => b.onclick = async () => {
    const c = p.certs.find(x => x.id === b.dataset.cedit);
    const r = await askForm('编辑证件', certFields(c)); if (!r) return;
    await api.call('person:editCert', { personId: p.id, certId: c.id, cert: r }); loadPersons();
  });
  $('#btnClaim').onclick = async () => {
    const cands = await api.call('person:claim', { personId: p.id });
    if (!cands.length) return toast(`资料库「09 人员证书」「10 法人与授权」里没有文件名含「${p.name}」的资料`, 4000);
    if (!confirm(`找到 ${cands.length} 份：\n${cands.map(c => `· ${c.name}（${c.type}${c.expiry ? '，有效期至' + c.expiry : ''}）`).join('\n')}\n\n认领到「${p.name}」名下？（原文件不动；认领后在资料库里不再重复显示）`)) return;
    const r = await api.call('person:claim', { personId: p.id, ids: cands.map(c => c.id) }); toast(`已认领 ${r.n} 份`); loadPersons();
  };
  drawPersonOcc();
}
const certFields = c => [
  { key: 'type', label: '证件类型', type: 'select', options: PERS_META.types.map(t => [t, t]), value: c.type || '身份证' },
  { key: 'label', label: '名称补充（可空，如：二级建造师·市政）', value: c.label || '' },
  { key: 'no', label: '证书编号（可空）', value: c.no || '' },
  { key: 'expiry', label: '有效期至（没有期限的留空）', type: 'date', value: c.expiry || '' },
  { key: 'month', label: '所属月份（社保/公积金填，如 2026-10）', type: 'month', value: c.month || '' },
];
async function addCert(p) {
  const files = await api.call('dialog:files', { filters: [{ name: '证件', extensions: ['png', 'jpg', 'jpeg', 'pdf', 'docx'] }] });
  if (!files || !files.length) return;
  const r = await askForm(`添加证件：${p.name}`, certFields({}), `已选 ${files.length} 个文件（多页证件一起选，算一份）`); if (!r) return;
  await api.call('person:addCert', { personId: p.id, cert: r, files }); toast('已添加'); loadPersons();
}
$('#btnPerAdd').onclick = async () => {
  const r = await askForm('新增人员', [{ key: 'name', label: '姓名', value: '' }, { key: 'role', label: '岗位（项目经理/技术负责人/安全员…）', value: '' }, { key: 'phone', label: '手机（可空）', value: '' }]);
  if (!r || !r.name.trim()) return;
  try { PERS = await api.call('person:save', r); perSel = (PERS.find(x => x.name === r.name.trim()) || {}).id; await loadPersons(); } catch (e) { toast(e.message, 4000); }
};

// 项目「证明文件」里：按招标文件要求带入
async function renderPersReq() {
  if (!P) return;
  const pl = await api.call('person:list'); PERS = pl.persons; PERS_META = pl;
  const ex = await api.call('expiry:summary'); window.__monthlyList = ex.monthly;
  if (!P.persReq) await readPersReq();
  drawPersReq();
}
async function readPersReq() {
  const r = await api.call('persons:parseReq', { text: reqTextForMatch() });
  P.persReq = { roles: r.roles.map(x => ({ ...x, on: true })), company: r.company.map(x => ({ ...x, on: !!x.monthlyId })) };
  autoSave();
}
function drawPersReq() {
  if (!P) return;
  const R = P.persReq || { roles: [], company: [] };
  const ML = window.__monthlyList || [];
  const roleHtml = R.roles.map((r, i) => {
    const opts = [...PERS].sort((a, b) => (b.role === r.role) - (a.role === r.role));
    return `<div class="persrow" data-role-idx="${i}" style="padding:6px 0;border-bottom:1px solid #eef"><label class="chk"><input type="checkbox" data-prOn="${i}" ${r.on ? 'checked' : ''}> <b>${escH(r.role)}</b></label>
      人员 <select data-prPerson="${i}"><option value="">（未指派）</option>${opts.map(p => `<option value="${p.id}" ${p.id === r.personId ? 'selected' : ''}>${escH(p.name)}${p.role ? '（' + escH(p.role) + '）' : ''}</option>`).join('')}</select>
      要交：${PERS_META.types.filter(t => t !== '其他').map(t => `<label class="chk"><input type="checkbox" data-prNeed="${i}" value="${t}" ${r.needs.includes(t) ? 'checked' : ''}> ${t}</label>`).join(' ')}
      社保/公积金近 <input type="number" min="0" max="36" style="width:50px" data-prMonths="${i}" value="${r.months || ''}"> 个月
      <button class="sm" data-prDel="${i}">去掉</button>${(r.evidence || []).length ? `<br><small class="tip">依据：${escH(r.evidence[0])}</small>` : ''}</div>`;
  }).join('');
  const compHtml = R.company.map((c, i) => `<div class="persrow" style="padding:6px 0;border-bottom:1px solid #eef"><label class="chk"><input type="checkbox" data-pcOn="${i}" ${c.on ? 'checked' : ''}> 公司：<b>${escH(c.key)}</b></label>
      对应月更文件 <select data-pcMon="${i}"><option value="">（清单里没有）</option>${ML.map(m => `<option value="${m.id}" ${m.id === c.monthlyId ? 'selected' : ''}>${escH(m.name)}</option>`).join('')}</select>
      近 <input type="number" min="0" max="36" style="width:50px" data-pcMonths="${i}" value="${c.months || ''}"> 个月内${(c.evidence || []).length ? `<br><small class="tip">依据：${escH(c.evidence[0])}</small>` : ''}</div>`).join('');
  $('#persReq').innerHTML = (roleHtml || compHtml) ? roleHtml + compHtml : '<p class="tip">招标文件里没读到对具体岗位/月更文件的要求。需要的话点「加一个岗位」手动加。</p>';
  refreshPersWarnings(false);
  const upd = async () => { await autoSave(); await refreshPersWarnings(true); };
  $$('[data-prOn]').forEach(e => e.onchange = () => { R.roles[+e.dataset.pron].on = e.checked; upd(); });
  $$('[data-prPerson]').forEach(e => e.onchange = () => { R.roles[+e.dataset.prperson].personId = e.value; upd(); });
  $$('[data-prNeed]').forEach(e => e.onchange = () => { const r = R.roles[+e.dataset.prneed]; r.needs = e.checked ? [...new Set([...r.needs, e.value])] : r.needs.filter(t => t !== e.value); upd(); });
  $$('[data-prMonths]').forEach(e => e.onchange = () => { R.roles[+e.dataset.prmonths].months = +e.value || 0; upd(); });
  $$('[data-prDel]').forEach(e => e.onclick = () => { R.roles.splice(+e.dataset.prdel, 1); autoSave(); drawPersReq(); });
  $$('[data-pcOn]').forEach(e => e.onchange = () => { R.company[+e.dataset.pcon].on = e.checked; autoSave(); });
  $$('[data-pcMon]').forEach(e => e.onchange = () => { R.company[+e.dataset.pcmon].monthlyId = e.value; autoSave(); });
  $$('[data-pcMonths]').forEach(e => e.onchange = () => { R.company[+e.dataset.pcmonths].months = +e.value || 0; autoSave(); });
}
async function refreshPersWarnings(saveIfNeeded = true) {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  const R = P.persReq || { roles: [], company: [] };
  $$('#persReq .pers-dyn-warn').forEach(el => el.remove());
  if ($('#persSocialBox')) $('#persSocialBox').innerHTML = '';
  if (!R.roles.length) return;
  if (!P.id && saveIfNeeded && R.roles.some(r => r.personId)) {
    await saveProject(true);
    if (isStaleProj(seq, pid)) return;
  }
  if (!P.id) return;
  try {
    const [occ, soc] = await Promise.all([
      api.call('person:occupancy', { personId: '', projectId: P.id }),
      api.call('person:socialCheck', { projectId: P.id }).catch(() => ({ issues: [] })),
    ]);
    if (isStaleProj(seq, P && P.id)) return;
    $$('#persReq .pers-dyn-warn').forEach(el => el.remove());
    for (const c of (occ && occ.conflicts) || []) {
      const i = R.roles.findIndex(x => x.personId === c.personId && x.role === c.role);
      const row = i >= 0 && $(`#persReq .persrow[data-role-idx="${i}"]`);
      if (!row) continue;
      const nm = (PERS.find(x => x.id === c.personId) || {}).name || '该人员';
      const msg = c.ongoing
        ? `${nm} 在「${c.other}」（${c.otherRole}）处于「${c.otherStatus || '已中标(在建)'}」锁定状态，不可重复担任`
        : (c.sameDay ? `${nm} 与「${c.other}」同一天开标（${c.otherBid}）` : `${nm} 同时还在「${c.other}」在投${c.otherBid ? '，开标 ' + c.otherBid : ''}`);
      row.insertAdjacentHTML('beforeend', `<small class="pers-dyn-warn" style="color:${c.level === 'red' ? '#c0392b' : '#d68910'}">${uiIcon(statusIcons[c.level] || 'warning')}${escH(msg)}</small>`);
    }
    const extraSocial = [];
    for (const iss of (soc && soc.issues) || []) {
      const idx = R.roles.findIndex(r => {
        if (iss.personId && r.personId === iss.personId && (!iss.role || r.role === iss.role)) return true;
        const p = PERS.find(x => x.id === r.personId);
        return p && iss.text && iss.text.includes(p.name);
      });
      const row = idx >= 0 && $(`#persReq .persrow[data-role-idx="${idx}"]`);
      if (row) {
        row.insertAdjacentHTML('beforeend', `<small class="pers-dyn-warn" style="color:${iss.level === 'red' ? '#c0392b' : '#d68910'}">${uiIcon(statusIcons[iss.level] || 'warning')}${escH(iss.text)}</small>`);
      } else {
        extraSocial.push(iss);
      }
    }
    if (extraSocial.length && $('#persSocialBox')) {
      $('#persSocialBox').innerHTML = extraSocial.map(iss => `<div class="${iss.level === 'red' ? 'err' : 'warn'}">${uiIcon(statusIcons[iss.level] || 'warning')}${escH(iss.text)}</div>`).join('');
    }
  } catch { /* ignore */ }
}
$('#btnPersRead').onclick = async () => { if (P.persReq && !confirm('重新读取会覆盖你在上面改过的内容，继续吗？')) return; await readPersReq(); drawPersReq(); };
$('#btnPersAddRole').onclick = async () => {
  const roles = ['项目经理', '技术负责人', '施工员', '安全员', '质量员', '资料员', '造价员', '材料员', '测量员', '试验员'];
  const r = await askForm('加一个岗位', [{ key: 'role', label: '岗位', type: 'select', options: roles.map(x => [x, x]), value: '项目经理' }]); if (!r) return;
  P.persReq = P.persReq || { roles: [], company: [] };
  if (P.persReq.roles.some(x => x.role === r.role)) return toast('已经有这个岗位了');
  const ps = PERS.filter(p => p.role === r.role);
  P.persReq.roles.push({ role: r.role, needs: [], months: 0, evidence: [], personId: ps.length === 1 ? ps[0].id : '', on: true }); autoSave(); drawPersReq();
};
$('#btnPersApply').onclick = () => run('#btnPersApply', async () => {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  const R = P.persReq || { roles: [], company: [] };
  const roles = R.roles.filter(r => r.on && r.needs.length);
  const company = R.company.filter(c => c.on);
  if (!roles.length && !company.length) return toast('上面没有要带入的内容（先勾选岗位/文件，并勾上要交的证件）');
  const bidRaw = String(P.fields['开标时间'] || P.fields['投标截止时间'] || '');
  const bm = bidRaw.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  const res = await api.call('persons:apply', { roles, company, bidDate: bm ? `${bm[1]}-${bm[2].padStart(2, '0')}-${bm[3].padStart(2, '0')}` : '' });
  if (isStaleProj(seq, pid)) return;
  const scanned = await api.call('lib:scanAll', { project: P });
  if (isStaleProj(seq, pid)) return;
  library = scanned;
  const prev = P.composeOrder || library.map(it => ({ id: it.id, title: it.name, selected: false, reasons: [] }));
  const byId = Object.fromEntries(library.map(i => [i.id, i]));
  const keep = prev.filter(o => byId[o.id] && !byId[o.id].virtual);
  for (const it of library) if (!it.virtual && !keep.some(o => o.id === it.id)) keep.push({ id: it.id, title: it.name, selected: false, reasons: [] });
  const added = res.ids.filter(id => byId[id]).map(id => ({ id, title: res.titles[id] || byId[id].name, selected: true, reasons: ['按招标文件要求带入'] }));
  P.composeOrder = [...keep, ...added];
  drawComposeList(); autoSave();
  $('#persReport').innerHTML = `<div class="ok">已勾选 ${added.length} 份（人员证件 / 月更文件），放在下面清单最后；没被要求的人员证件不会带入。</div>`
    + (res.missing.length ? `<div class="warn red"><b>缺：</b><ul>${res.missing.map(m => `<li>${escH(m)}</li>`).join('')}</ul></div>` : '')
    + (res.warn.length ? `<div class="warn orange"><b>注意：</b><ul>${res.warn.map(m => `<li>${escH(m)}</li>`).join('')}</ul></div>` : '');
});

// ---------------- 投标前自检（v1.7.2） ----------------
function renderS7DepositStatus() {
  const el = $('#s7DepositOut');
  if (!el || !P) return;
  const st = evalDepositPreview(P);
  const dep = P.deposit || {};
  const cls = st.level === 'red' ? 'err' : st.level === 'orange' ? 'warn' : 'ok';
  const details = [
    dep.method ? `方式：${dep.method}` : '',
    dep.receiptNo ? `回执/保单号：${dep.receiptNo}` : '',
    dep.guaranteeExpiry ? `保函有效期至：${dep.guaranteeExpiry}` : '',
  ].filter(Boolean).join(' · ');
  el.innerHTML = `<div class="${cls}" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap"><span>${uiIcon(statusIcons[st.level] || 'warning')}<b>保证金 / 电子保函：</b>${escH(st.text)}${details ? ` <small>（${escH(details)}）</small>` : ''}</span><button type="button" class="sm" id="btnS7GoDep">去「项目信息」修改</button></div>`;
  $('#btnS7GoDep').onclick = () => step('s2');
}
$('#btnPrecheck').onclick = () => run('#btnPrecheck', async () => {
  if (!P) return toast('先打开一个项目');
  const seq = _projSeq, pid = P.id;
  collectFieldForms();
  renderS7DepositStatus();
  const r = await api.call('project:precheck', { id: P.id, fields: P.fields || {}, persReq: P.persReq || null, composeOrder: P.composeOrder || [], sections: P.sections || {}, bid: P.bid || {}, deposit: P.deposit || {}, postbid: P.postbid || {}, disq: P.disq || {}, priceCheck: P.priceCheck || {} });
  if (isStaleProj(seq, pid)) return;
  const color = { red: '#c0392b', orange: '#d68910', green: '#1e8449' };
  const groups = [...new Set(r.items.map(i => i.group))];
  const head = r.red ? `<div class="warn red"><b>有 ${r.red} 项会出问题</b>${r.orange ? `，另有 ${r.orange} 项建议处理` : ''}。处理完再点一次“开始自检”。</div>`
    : r.orange ? `<div class="warn orange"><b>没有硬伤，有 ${r.orange} 项建议处理。</b></div>` : '<div class="ok"><b>全部通过。</b></div>';
  $('#precheckOut').innerHTML = head + groups.map(g => `<h4 style="margin:12px 0 4px">${escH(g)}</h4><ul style="margin:0;padding-left:18px">${
    r.items.filter(i => i.group === g).sort((a, b) => ['red', 'orange', 'green'].indexOf(a.level) - ['red', 'orange', 'green'].indexOf(b.level))
      .map(i => `<li style="color:${color[i.level]}">${uiIcon(statusIcons[i.level] || 'warning')}${escH(i.text)}</li>`).join('')}</ul>`).join('');
});

// ---------------- 导出投标包（v1.8.0） ----------------
$('#btnPack').onclick = () => run('#btnPack', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  const mode = ($('#packMode') && $('#packMode').value) || 'full';
  if (mode === 'qual' && !(P.composeOrder || []).some(o => o.selected)) return toast('「资料整合排版」里还没勾选要交的文件', 4000);
  try {
    const r = await api.call('project:exportPack', { projectId: P.id, mode });
    if (isStaleProj(seq, pid)) return;
    const warns = [].concat(r.warnings || [], r.missing || []);
    const fileLines = (r.files || []).slice(0, 30).map(f => `<li>${escH(typeof f === 'string' ? f : (f.rel || f.dest || f.name || JSON.stringify(f)))}</li>`).join('');
    $('#packOut').innerHTML = `<div class="ok">${uiIcon('check')}已导出${mode === 'full' ? '完整投标包' : '资格证明包'}（${r.count || 0} 个文件）到：<span class="mono">${escH(r.dir)}</span> <button type="button" class="sm" id="btnPackOpen">打开文件夹</button></div>`
      + (warns.length ? `<div class="warn"><b>提醒/缺失：</b><ul>${warns.map(w => `<li>${escH(typeof w === 'string' ? w : (w.category ? `${w.category}：${w.reason}` : JSON.stringify(w)))}</li>`).join('')}</ul></div>` : '')
      + (fileLines ? `<details style="margin-top:6px"><summary class="tip" style="cursor:pointer">查看已打包文件（${(r.files || []).length}项）</summary><ul class="short">${fileLines}${(r.files || []).length > 30 ? '<li>…</li>' : ''}</ul></details>` : '');
    $('#btnPackOpen').onclick = () => api.call('shell:open', r.dir);
  } catch (e) { toast(e.message, 5000); }
});

// ---------------- 暗标去痕 & 跨文档一致性体检 ----------------
let _lastCheckedFiles = [];
let _resPickedFiles = [];
const parseKwInput = val => String(val || '').split(/[\n,，、;；]+/).map(s => s.trim()).filter(Boolean);

$('#btnConsistency').onclick = () => run('#btnConsistency', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  const r = await api.call('compliance:checkConsistency', { projectId: P.id });
  if (isStaleProj(seq, pid)) return;
  _lastCheckedFiles = r.checkedFiles || [];
  const issues = r.issues || [
    ...(r.mismatches || []).map(m => ({ level: m.severity || 'red', field: m.field, expected: m.expected, found: m.detail || m.found, file: m.file })),
    ...(r.residue || []).map(x => ({ level: 'orange', field: '旧项目/禁用词残留', expected: '无残留', found: `${x.keyword || ''}：${x.snippet || x.reason || ''}`, file: x.file })),
  ];
  if (!(_lastCheckedFiles.length)) {
    $('#consistencyOut').innerHTML = '<div class="warn">项目文件夹下暂未扫描到可检查的 .docx / .txt 文档（请先生成文件夹并放入/生成标书文档）。</div>';
    return;
  }
  if (!issues.length) {
    $('#consistencyOut').innerHTML = `<div class="ok">${uiIcon('check')}已核查 ${_lastCheckedFiles.length} 份文档，关键字段（项目名称、编号、报价、大写、工期、项目经理）均一致，未发现旧项目残留。</div>`;
    return;
  }
  const color = { red: '#c0392b', orange: '#d68910', green: '#1e8449' };
  $('#consistencyOut').innerHTML = `<div class="warn">已核查 ${_lastCheckedFiles.length} 份文档，发现 <b>${issues.length}</b> 项问题：</div>`
    + `<table class="grid"><thead><tr><th>级别</th><th>字段</th><th>预期值</th><th>文档中发现</th><th>所在文件</th></tr></thead><tbody>${issues.map(it =>
      `<tr><td><span class="badge ${it.level === 'red' ? 'red' : it.level === 'orange' ? 'org' : 'grn'}">${escH(it.level || 'warn')}</span></td><td>${escH(it.field || '')}</td><td>${escH(it.expected || '—')}</td><td style="color:${color[it.level] || '#c0392b'}">${escH(it.found || '')}</td><td>${it.file ? fileActionsHtml(it.file, { showName: true }) : '—'}</td></tr>`
    ).join('')}</tbody></table>`;
  wireFileActions($('#consistencyOut'));
});

$('#btnDbPick').onclick = async () => {
  const f = await api.call('dialog:files', { filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
  if (f && f.length) $('#dbSrcPath').value = f[0];
};
$('#btnDbFillKws').onclick = () => {
  const kws = [S.company && S.company.投标人名称, S.company && S.company.法定代表人, S.company && S.company.授权代表, P && P.bid && P.bid.项目经理, ...(reuseRows || []).map(r => r.old)].filter(Boolean);
  $('#dbKeywords').value = [...new Set(kws)].join('，');
};
$('#btnCleanDarkBid').onclick = () => run('#btnCleanDarkBid', async () => {
  const seq = _projSeq, pid = P && P.id;
  const srcPath = $('#dbSrcPath').value.trim();
  if (!srcPath) return toast('请先选择需要清洗的暗标 .docx 文件');
  const overwrite = $('#dbOverwrite').checked;
  let destPath = srcPath;
  if (!overwrite) {
    destPath = await api.call('dialog:save', { defaultPath: srcPath.replace(/(\.[^.]+)$/, '_暗标已清洗$1'), filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
    if (!destPath || isStaleProj(seq, pid)) return;
  }
  const r = await api.call('compliance:cleanDarkBid', {
    srcPath, destPath,
    stripHeaders: $('#dbStripHeaders').checked,
    stripComments: $('#dbStripComments').checked,
    keywords: parseKwInput($('#dbKeywords').value),
  });
  if (isStaleProj(seq, pid)) return;
  const hits = r.remainingHits || [];
  $('#darkBidOut').innerHTML = `<div class="${hits.length ? 'warn' : 'ok'}">${uiIcon(hits.length ? 'warning' : 'check')}清洗完成：<span class="mono">${escH(r.destPath)}</span> ${fileActionsHtml(r.destPath)}<br>已清理元数据 ${(r.removedMeta || []).length} 项、处理部件 ${(r.strippedParts || []).length} 个。${hits.length ? ` <b class="red">仍命中 ${hits.length} 处敏感词，请手动处理！</b>` : ' 未残留所填敏感词。'}</div>`
    + (hits.length ? `<ul class="short">${hits.map(h => `<li class="red">[${escH(h.part)}] <b>${escH(h.keyword)}</b>：${escH(h.snippet)}</li>`).join('')}</ul>` : '');
  wireFileActions($('#darkBidOut'));
});

$('#btnResFillKws').onclick = () => {
  const kws = (reuseRows || []).map(r => r.old).filter(Boolean);
  if (!kws.length) return toast('暂未在「模板套用」中记录旧替换词，可手动输入');
  $('#resKeywords').value = [...new Set(kws)].join('，');
};
$('#btnResPickFiles').onclick = async () => {
  const f = await api.call('dialog:files', { filters: [{ name: '文档', extensions: ['docx', 'txt'] }] });
  if (!f || !f.length) return;
  _resPickedFiles = f;
  $('#resFileHint').textContent = `已选 ${f.length} 个文件`;
  await runResidueScan(_resPickedFiles);
};
async function runResidueScan(files) {
  const keywords = parseKwInput($('#resKeywords').value);
  if (!keywords.length) return toast('请先输入要排查的关键词（如旧项目名称、旧招标人）');
  const r = await api.call('compliance:scanResidue', { files, keywords });
  const hitFiles = (r.files || []).filter(x => (x.hits || []).length);
  if (!hitFiles.length) {
    $('#residueOut').innerHTML = `<div class="ok">${uiIcon('check')}已扫描 ${files.length} 份文件，未发现指定关键词残留。</div>`;
    return;
  }
  $('#residueOut').innerHTML = hitFiles.map(x => `<div class="err">${uiIcon('error')}<b>${escH(base(x.file))}</b> 命中 ${x.hits.length} 处 ${fileActionsHtml(x.file)}<ul class="short">${x.hits.map(h => `<li>[${escH(h.part)}] <b>${escH(h.keyword)}</b>：${escH(h.snippet)}</li>`).join('')}</ul></div>`).join('');
  wireFileActions($('#residueOut'));
}
$('#btnResScanProj').onclick = () => run('#btnResScanProj', async () => {
  await ensureProjectSaved();
  let files = _lastCheckedFiles.slice();
  if (!files.length) {
    const cr = await api.call('compliance:checkConsistency', { projectId: P.id });
    _lastCheckedFiles = cr.checkedFiles || [];
    files = _lastCheckedFiles.slice();
  }
  if (!files.length && _resPickedFiles.length) files = _resPickedFiles.slice();
  if (!files.length) return toast('项目文件夹里暂未找到可扫描的 .docx / .txt 文档，请先生成文件或点「选择文件扫描」');
  $('#resFileHint').textContent = `项目文档 ${files.length} 份`;
  await runResidueScan(files);
});

// ---------------- 报价复核（v1.7.6） ----------------
function pcFill() { if (!P) return; const pc = P.priceCheck || {}; $('#pcTotal').value = (P.bid && P.bid.投标报价) || ''; $('#pcUpper').value = pc.upper || ''; $('#pcItems').value = pc.items || ''; }
$('#btnPcRead').onclick = () => run('#btnPcRead', async () => {
  if (!P) return toast('先打开一个项目');
  const f = await api.call('dialog:files', { filters: [{ name: '报价文件', extensions: ['pdf', 'docx', 'doc'] }] }); if (!f.length) return;
  const r = await api.call('bid:readPrice', f[0]);
  if (!r.投标报价 && !r.大写) return toast('没在这个文件里找到投标总价（小写/大写）');
  if (r.投标报价) $('#pcTotal').value = r.投标报价; if (r.大写) $('#pcUpper').value = r.大写;
  toast('已读取：' + (r.投标报价 ? '小写 ' + r.投标报价 : '') + (r.大写 ? ' 大写 ' + r.大写 : ''), 4000);
});
$('#btnPcRun').onclick = () => run('#btnPcRun', async () => {
  if (!P) return toast('先打开一个项目');
  P.priceCheck = { upper: $('#pcUpper').value.trim(), items: $('#pcItems').value };
  const tot = $('#pcTotal').value.trim(); if (tot && P.bid && tot !== P.bid.投标报价) { P.bid.投标报价 = tot; }
  autoSave();
  const f = P.fields && P.fields['最高限价']; const capText = typeof f === 'string' ? f : (f && f.value) || '';
  const res = await api.call('price:check', { total: tot, upper: P.priceCheck.upper, capText, itemsText: P.priceCheck.items });
  const color = { red: '#c0392b', orange: '#d68910', green: '#1e8449' };
  $('#pcOut').innerHTML = `<ul style="margin:8px 0 0;padding-left:18px">${res.map(r => `<li style="color:${color[r.level]}">${uiIcon(statusIcons[r.level] || 'warning')}${escH(r.text)}</li>`).join('')}</ul>`;
});

// ---------------- 业绩库（v1.7.5） ----------------
let ACHS = [];
const ACH_FIELDS = a => [
  { key: 'name', label: '项目名称', value: a.name || '' }, { key: 'owner', label: '业主/发包人', value: a.owner || '' },
  { key: 'amount', label: '合同金额（万元）', type: 'number', value: a.amount || '' }, { key: 'category', label: '类型（如 市政道路/房建/水利…）', value: a.category || '' },
  { key: 'signDate', label: '合同签订日期', type: 'date', value: a.signDate || '' }, { key: 'doneDate', label: '竣工/验收日期', type: 'date', value: a.doneDate || '' },
  { key: 'note', label: '备注', value: a.note || '' }];
async function loadAch() {
  ACHS = await api.call('ach:list');
  $('#achList').innerHTML = ACHS.length ? `<table class="grid"><thead><tr><th>项目</th><th>业主</th><th>金额(万元)</th><th>合同日期</th><th>竣工日期</th><th>文件</th><th></th></tr></thead><tbody>${ACHS.map(a =>
    `<tr><td><b>${escH(a.name)}</b>${a.category ? `<br><small class="tip">${escH(a.category)}</small>` : ''}</td><td>${escH(a.owner) || '—'}</td><td>${a.amount || '—'}</td><td>${escH(a.signDate) || '—'}</td><td>${escH(a.doneDate) || '—'}</td><td>${fileListHtml(a.files)}</td>
      <td><button class="sm" data-aedit="${escH(a.id)}">编辑</button><button class="sm" data-afile="${escH(a.id)}">加文件</button><button class="sm danger" data-adel="${escH(a.id)}">删除</button></td></tr>`).join('')}</tbody></table>`
    : '<p class="tip">还没有业绩。点右上「新增业绩」。</p>';
  wireFileActions($('#achList'));
  $$('[data-aedit]').forEach(b => b.onclick = async () => { const a = ACHS.find(x => x.id === b.dataset.aedit); const r = await askForm('编辑业绩', ACH_FIELDS(a)); if (!r) return; try { await api.call('ach:save', { ach: { ...r, id: a.id } }); loadAch(); } catch (e) { toast(e.message, 4000); } });
  $$('[data-afile]').forEach(b => b.onclick = async () => { const f = await api.call('dialog:files', { filters: [{ name: '合同/验收证明', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'doc'] }] }); if (!f.length) return; const a = ACHS.find(x => x.id === b.dataset.afile); await api.call('ach:save', { ach: a, files: f }); loadAch(); });
  $$('[data-adel]').forEach(b => b.onclick = async () => { const a = ACHS.find(x => x.id === b.dataset.adel); if (!confirm(`删除业绩「${a.name}」？它的文件会移到回收站。`)) return; await api.call('ach:delete', a.id); loadAch(); });
}
$('#btnAchAdd').onclick = async () => {
  const r = await askForm('新增业绩', ACH_FIELDS({})); if (!r || !r.name.trim()) return;
  const f = confirm('现在选合同/验收证明文件吗？（可以以后再加）') ? await api.call('dialog:files', { filters: [{ name: '合同/验收证明', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'doc'] }] }) : [];
  try { await api.call('ach:save', { ach: r, files: f }); loadAch(); } catch (e) { toast(e.message, 4000); }
};
$('#btnAchMatch').onclick = () => run('#btnAchMatch', async () => {
  if (!P) return toast('先打开一个项目');
  const r = await api.call('ach:match', { sections: P.sections || {}, fields: P.fields || {} });
  if (!r.req) { $('#achOut').innerHTML = '<p class="tip">招标文件解析结果里没读到对业绩的要求（可能没做「招标文件解析」或招标文件没写）。仍可去「业绩库」自己挑。</p>'; return; }
  const q = r.req; const cond = [q.years ? `近${q.years}年` : '', q.since ? `${q.since} 以来` : '', q.minAmount ? `单项不少于 ${q.minAmount / 1e4} 万元` : '', `${q.count} 项`, q.kind].filter(Boolean).join('，');
  $('#achOut').innerHTML = `<div class="${r.solid >= r.need ? 'ok' : 'warn red'}"><b>要求：${escH(cond)}</b>；业绩库里符合 ${r.solid} 项${r.solid >= r.need ? '，够用。' : `，还差 ${r.need - r.solid} 项。`}</div><p class="tip">依据：${escH(q.evidence[0])}</p>`
    + (r.matched.length ? `<h4 style="margin:8px 0 4px">可用业绩</h4><ul style="margin:0;padding-left:18px">${r.matched.map(m => `<li>${escH(m.name)}（${m.amount || '—'}万元，${escH(m.doneDate || m.signDate || '无日期')}）${m.flags.length ? `<small style="color:#d68910"> ${uiIcon('warning')}${escH(m.flags.join('；'))}</small>` : ''}</li>`).join('')}</ul>` : '')
    + (r.excluded.length ? `<h4 style="margin:8px 0 4px">不符合的</h4><ul style="margin:0;padding-left:18px;color:#888">${r.excluded.map(m => `<li>${escH(m.name)}：${escH(m.why)}</li>`).join('')}</ul>` : '');
});

// ---------------- 废标风险检查（v1.7.4） ----------------
async function drawDisq() {
  if (!P) return toast('先打开一个项目');
  const seq = _projSeq, pid = P.id;
  collectFieldForms();
  const r = await api.call('project:disqualify', { fields: P.fields || {}, bid: P.bid || {}, deposit: P.deposit || {}, sections: P.sections || {}, disq: P.disq || {} });
  if (isStaleProj(seq, pid)) return;
  const color = { red: '#c0392b', orange: '#d68910', green: '#1e8449' };
  const cats = [...new Set(r.items.map(i => i.cat))];
  $('#disqOut').innerHTML = `<h4 style="margin:8px 0 4px">自动核对</h4><ul style="margin:0;padding-left:18px">${r.auto.map(a => `<li style="color:${color[a.level]}">${uiIcon(statusIcons[a.level] || 'warning')}${escH(a.text)}</li>`).join('')}</ul>`
    + (r.items.length ? `<h4 style="margin:12px 0 4px">否决/实质性条款（共 ${r.items.length} 条，还有 <span id="disqPend">${r.pending}</span> 条没确认）</h4>` + cats.map(c => `<div style="margin:6px 0 2px"><b>${escH(c)}</b></div>` + r.items.filter(i => i.cat === c).map(i =>
      `<label class="chk" style="display:block;padding:3px 0"><input type="checkbox" data-dq="${escH(i.id)}" ${i.checked ? 'checked' : ''}> ${escH(i.text)}</label>`).join('')).join('')
      : '<p class="tip">没读到否决条款：可能还没做「招标文件解析」，或招标文件里没有明确的否决条款写法。请对照招标文件原文自查。</p>');
  $$('[data-dq]').forEach(e => e.onchange = () => {
    P.disq = P.disq || { checked: {} }; P.disq.checked = P.disq.checked || {};
    if (e.checked) P.disq.checked[e.dataset.dq] = true; else delete P.disq.checked[e.dataset.dq];
    $('#disqPend').textContent = $$('[data-dq]').filter(x => !x.checked).length; autoSave();
  });
}
$('#btnDisq').onclick = () => run('#btnDisq', drawDisq);

// ---------------- 文件放进来自动分析（v1.7.1） ----------------
const INTAKE_EXT = /\.(png|jpe?g|bmp|webp|gif|pdf|docx?)$/i;
async function smartIntake(files) {
  files = files.filter(f => INTAKE_EXT.test(f));
  if (!files.length) return toast('这些文件暂不支持自动分析（支持 图片 / PDF / Word）', 4000);
  const prog = document.createElement('dialog'); prog.className = 'askdlg'; prog.innerHTML = '<h3>正在自动分析…</h3><p class="tip" id="intakeProg"></p><p class="tip">第一次分析要加载文字识别组件，稍等几秒；扫描件/照片每张约 2~10 秒。</p>';
  document.body.appendChild(prog); prog.showModal();
  const rows = [];
  try {
    for (let i = 0; i < files.length; i++) {
      $('#intakeProg').textContent = `（${i + 1}/${files.length}）${base(files[i])}`;
      let r;
      try {
        r = await api.call('analyze:file', { file: files[i] });
        if (r.needImages) { const imgs = await fileToImages(files[i], null, 2); r = await api.call('analyze:buffers', { file: files[i], buffers: imgs }); }
      } catch (e) { console.error(e); r = { file: files[i], kind: 'unknown', type: '', notes: ['分析失败：' + e.message] }; }
      rows.push(r);
    }
  } finally { prog.close(); prog.remove(); }
  const pl = await api.call('person:list'); PERS = pl.persons; PERS_META = pl;
  const ex = await api.call('expiry:summary'); const ML = ex.monthly;
  await intakeReview(rows, ML);
}
function intakeReview(rows, ML) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog'); dlg.className = 'askdlg intake'; dlg.style.maxWidth = '96vw';
    const cats = S.categories.map(c => c.name);
    const trs = rows.map((r, i) => {
      const k = r.kind === 'unknown' ? 'library' : r.kind;
      const typeOpts = PERS_META.types.map(t => `<option ${t === (r.type || '身份证') ? 'selected' : ''}>${t}</option>`).join('');
      return `<tr data-i="${i}" class="k-${k}"><td style="max-width:200px;word-break:break-all"><b>${escH(base(r.file))}</b>${(r.notes || []).map(n => `<br><small class="${/没|请|失败/.test(n) ? 'red' : 'tip'}">${escH(n)}</small>`).join('')}</td>
        <td><select data-f="kind"><option value="person" ${k === 'person' ? 'selected' : ''}>人员证件</option><option value="monthly" ${k === 'monthly' ? 'selected' : ''}>月更文件</option><option value="library" ${k === 'library' ? 'selected' : ''}>公司资料库</option><option value="skip">跳过</option></select></td>
        <td class="f-person"><select data-f="personId"><option value="">（选择人员）</option>${PERS.map(p => `<option value="${p.id}" ${p.id === r.personId ? 'selected' : ''}>${escH(p.name)}</option>`).join('')}<option value="__new" ${!r.personId && r.holder ? 'selected' : ''}>新建人员</option></select><input data-f="newName" placeholder="新人员姓名" value="${escH(!r.personId ? r.holder : '')}" style="width:90px"></td>
        <td class="f-person"><select data-f="type">${typeOpts}</select></td>
        <td class="f-person"><input data-f="no" value="${escH(r.no)}" placeholder="编号" style="width:130px"></td>
        <td class="f-person f-library"><input type="date" data-f="expiry" value="${escH(r.expiry)}" title="有效期至"></td>
        <td class="f-person"><input type="month" data-f="month" value="${escH(r.month)}" title="社保/公积金所属月份"></td>
        <td class="f-monthly"><select data-f="monthlyId"><option value="">（选择项目）</option>${ML.map(m => `<option value="${m.id}" ${m.id === r.monthlyId ? 'selected' : ''}>${escH(m.name)}</option>`).join('')}</select> <input type="date" data-f="date" value="${escH(r.date)}" title="查询/出具日期"></td>
        <td class="f-library"><select data-f="category"><option value="">（选择类别）</option>${cats.map(c => `<option ${c === r.category ? 'selected' : ''}>${escH(c)}</option>`).join('')}</select></td></tr>`;
    }).join('');
    dlg.innerHTML = `<h3>自动分析结果：请核对后入库</h3><p class="tip">软件从文件内容里认出了下面这些信息，识别不准或缺的地方请直接改；改好点「确认入库」。选「跳过」的不会入库。</p>
      <div id="intakeErr" role="alert"></div>
      <div style="max-height:62vh;overflow:auto"><table class="grid"><thead><tr><th>文件</th><th>归到</th><th colspan="5">详细（随归属变化）</th></tr></thead><tbody>${trs}</tbody></table></div>
      <div class="actions"><button class="primary" id="intakeOk">确认入库</button><button id="intakeCancel">取消</button></div>`;
    document.body.appendChild(dlg);
    const errBox = dlg.querySelector('#intakeErr');
    const showDlgErr = msg => { errBox.innerHTML = msg ? `<div class="err">${uiIcon('error')}${escH(msg)}</div>` : ''; };
    const sync = tr => { const k = tr.querySelector('[data-f=kind]').value; tr.className = 'k-' + k; };
    $$('.intake tr[data-i] [data-f=kind]').forEach(s => s.onchange = () => sync(s.closest('tr')));
    const css = document.createElement('style'); css.textContent = '.intake tr .f-person,.intake tr .f-monthly,.intake tr .f-library{display:none}.intake tr.k-person .f-person,.intake tr.k-monthly .f-monthly,.intake tr.k-library .f-library{display:table-cell}.intake td{vertical-align:top}'; dlg.appendChild(css);
    const done = v => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('#intakeCancel').onclick = () => done(false);
    dlg.querySelector('#intakeOk').onclick = async () => {
      showDlgErr('');
      const out = []; let bad = 0;
      dlg.querySelectorAll('tr[data-i]').forEach(tr => {
        const g = f => { const e = tr.querySelector(`[data-f=${f}]`); return e ? e.value : ''; };
        const kind = g('kind'); if (kind === 'skip') return;
        const row = { file: rows[+tr.dataset.i].file, kind, personId: g('personId') === '__new' ? '' : g('personId'), newName: g('newName'), type: g('type'), no: g('no'), expiry: g('expiry'), month: g('month'), monthlyId: g('monthlyId'), date: g('date'), category: g('category') };
        if (kind === 'person' && !row.personId && !row.newName.trim()) bad++;
        if (kind === 'monthly' && !row.monthlyId) bad++;
        if (kind === 'library' && !row.category) bad++;
        out.push(row);
      });
      if (bad) return showDlgErr(`还有 ${bad} 行没选完整（人员/项目/类别），请补上或选「跳过」`);
      if (!out.length) return done(false);
      try { const c = await api.call('analyze:commit', { rows: out }); toast(`已入库：人员证件 ${c.person}、月更文件 ${c.monthly}、公司资料 ${c.library}${c.skipped ? '，跳过 ' + c.skipped : ''}`, 5000); } catch (e) { showDlgErr('入库失败：' + e.message); return; }
      done(true); refreshAfterIntake();
    };
    dlg.showModal();
  });
}
function refreshAfterIntake() {
  if ($('#page-persons').classList.contains('on')) loadPersons();
  if ($('#page-expiry').classList.contains('on')) loadExpiry();
  if ($('#page-library').classList.contains('on')) loadLibrary();
  loadExpiryBanner();
}
async function pickIntake() { const f = await api.call('dialog:files', { filters: [{ name: '证件/证明', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'pdf', 'docx', 'doc'] }] }); if (f && f.length) smartIntake(f); }
$$('[data-intake]').forEach(b => b.onclick = pickIntake);
dropZone($('#page-persons'), smartIntake); dropZone($('#page-expiry'), smartIntake); dropZone($('#page-library'), smartIntake);

// ---------------- 到期与月更（2026-12-10 深化第1期） ----------------
// 简易表单弹窗（Electron 里没有 prompt()）；返回 {字段:值} 或 null（取消）；deleteBtn 点了返回 {__delete:true}
function askForm(title, fields, hint = '', opts = {}) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog'); dlg.className = 'askdlg';
    dlg.innerHTML = `<form method="dialog"><h3>${escH(title)}</h3>${hint ? `<p class="tip">${escH(hint)}</p>` : ''}${fields.map(f => `<label class="tip">${escH(f.label)}</label>${f.type === 'select'
      ? `<select name="${f.key}">${f.options.map(([v, t]) => `<option value="${v}" ${v === f.value ? 'selected' : ''}>${t}</option>`).join('')}</select>`
      : f.type === 'textarea'
        ? `<textarea name="${f.key}" rows="${f.rows || 5}" placeholder="${escH(f.placeholder || '')}">${escH(f.value)}</textarea>`
        : `<input name="${f.key}" type="${f.type || 'text'}" value="${escH(f.value)}" placeholder="${escH(f.placeholder || '')}">`}`).join('')}
      <div class="actions"><button class="primary" value="ok">确定</button><button value="cancel">取消</button>${opts.deleteBtn ? `<button class="danger" value="del">${escH(opts.deleteBtn)}</button>` : ''}</div></form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue; let out = null;
      if (v === 'ok') { out = {}; fields.forEach(f => { out[f.key] = dlg.querySelector(`[name="${f.key}"]`).value; }); }
      else if (v === 'del') out = { __delete: true };
      dlg.remove(); resolve(out);
    });
    dlg.showModal();
  });
}
const LV_TXT = { expired: '已过期', d30: '30天内', d60: '60天内', d90: '90天内' };
const LV_CLS = { expired: 'red', d30: 'red', d60: 'org', d90: 'blue' };
const PERIOD_TXT = { month: '每月', quarter: '每季度', year: '每年' };
let expData = null;
async function loadExpiryBanner() {
  try {
    const d = await api.call('expiry:summary');
    const c = d.counts, due = d.monthly.filter(m => m.status === 'due').length;
    const parts = [];
    if (c.expired) parts.push(`<b class="red">${c.expired} 份已过期</b>`);
    if (c.d30) parts.push(`<b class="red">${c.d30} 份30天内到期</b>`);
    if (c.d60 + c.d90) parts.push(`${c.d60 + c.d90} 份即将到期`);
    if (due) parts.push(`<b class="orange">${due} 项月更文件待更新</b>`);
    if (d.beforeBid.length) parts.push(`<b class="red">${d.beforeBid.length} 处在开标日前到期</b>`);
    $('#expiryBanner').innerHTML = parts.length ? `<div class="card" style="padding:8px 14px;cursor:pointer" id="expBannerCard">${uiIcon('clock')}${parts.join('，')} <small class="tip">点这里查看</small></div>` : '';
    const c2 = $('#expBannerCard'); if (c2) c2.onclick = () => go('expiry');
  } catch (e) { console.error(e); }
}
async function loadExpiry() {
  expData = await api.call('expiry:summary');
  drawExpiry();
}
function drawExpiry() {
  const d = expData, c = d.counts;
  $('#remPerson').value = d.remind.personDays; $('#remCompany').value = d.remind.companyDays; $('#remDay').value = d.remind.monthlyDay;
  $('#expSummary').innerHTML = `<p>${['expired', 'd30', 'd60', 'd90'].map(k => `<span class="badge ${LV_CLS[k]}">${LV_TXT[k]} ${c[k]}</span>`).join(' ')}</p>`;
  $('#expList').innerHTML = d.rows.length ? `<table class="grid"><thead><tr><th>类型</th><th>资料</th><th>类别</th><th>有效期至</th><th>剩余</th><th>附件</th></tr></thead><tbody>${d.rows.map(r => {
    const files = (r.files && r.files.length) ? r.files : (r.file ? [r.file] : []);
    return `<tr><td>${r.kind}</td><td>${escH(r.name)}</td><td>${escH(r.category)}</td><td>${escH(r.expiry)}</td><td><span class="badge ${LV_CLS[r.level]}">${r.days < 0 ? '已过期 ' + (-r.days) + ' 天' : r.days + ' 天'}</span></td><td>${files.length ? fileListHtml(files) : '—'}</td></tr>`;
  }).join('')}</tbody></table>` : '<p class="tip">没有在提醒范围内的证件/资料。</p>';
  $('#expBeforeBid').innerHTML = d.beforeBid.length ? `<h4 class="red">在投项目开标日前就会过期</h4><ul>${d.beforeBid.map(b => `<li>${escH(b.project)}（开标 ${escH(b.bid)}）：${escH(b.name)} 有效期至 ${escH(b.expiry)}</li>`).join('')}</ul>` : '';
  const SM = { never: ['未上传', 'blue'], due: ['待更新', 'red'], soon: ['即将到期', 'org'], ok: ['正常', 'grn'] };
  $('#monthlyList').innerHTML = `<table class="grid"><thead><tr><th>名称</th><th>周期</th><th>上次更新</th><th>下次到期</th><th>状态</th><th>最新文件 / 操作</th></tr></thead><tbody>${d.monthly.map(m => {
    const s = SM[m.status];
    const latestFiles = (m.latest && m.latest.files) || [];
    return `<tr><td>${escH(m.name)}${m.note ? `<br><small class="tip">${escH(m.note)}</small>` : ''}</td><td>${PERIOD_TXT[m.period]}</td><td>${escH(m.lastDate) || '—'}</td><td>${escH(m.due) || '—'}</td><td><span class="badge ${s[1]}">${s[0]}</span></td>
    <td>${latestFiles.length ? fileListHtml(latestFiles) : ''}<div class="actions" style="margin:4px 0 0">${m.url ? `<button class="sm" data-moweb="${escH(m.url)}">打开官网</button>` : ''}<button class="sm primary" data-moup="${escH(m.id)}">上传新版</button><button class="sm" data-moedit="${escH(m.id)}">编辑</button></div></td></tr>`;
  }).join('')}</tbody></table>`;
  wireFileActions($('#page-expiry'));
  $$('[data-moweb]').forEach(b => b.onclick = () => api.call('shell:url', b.dataset.moweb));
  $$('[data-moup]').forEach(b => b.onclick = async () => {
    const item = expData.monthly.find(m => m.id === b.dataset.moup);
    const files = await api.call('dialog:files', { filters: [{ name: '截图/证明', extensions: ['png', 'jpg', 'jpeg', 'pdf', 'docx'] }] });
    if (!files || !files.length) return;
    const r = await askForm(`上传新版：${item.name}`, [{ key: 'date', label: '这份文件的查询/出具日期', type: 'date', value: todayStr() }], `已选 ${files.length} 个文件`);
    if (!r || !r.date) return;
    expData = await api.call('monthly:upload', { id: item.id, files, date: r.date }); drawExpiry(); loadExpiryBanner(); toast('已归档到 资料库/月更文件/' + item.name + '/' + r.date.slice(0, 7));
  });
  $$('[data-moedit]').forEach(b => b.onclick = async () => {
    const item = expData.monthly.find(m => m.id === b.dataset.moedit);
    const r = await askForm('编辑：' + item.name, [
      { key: 'name', label: '名称', value: item.name },
      { key: 'period', label: '更新周期', type: 'select', options: [['month', '每月'], ['quarter', '每季度'], ['year', '每年']], value: item.period },
      { key: 'url', label: '官网地址（可空）', value: item.url || '' },
      { key: 'note', label: '备注（可空）', value: item.note || '' },
    ], '', { deleteBtn: '删除这一项' });
    if (!r) return;
    const items = expData.monthly.map(({ id, name, period, url, lastDate, note, history }) => ({ id, name, period, url, lastDate, note, history }));
    const it = items.find(x => x.id === item.id);
    if (r.__delete) { if (!confirm('删除「' + item.name + '」这一项？（已归档的文件不会删）')) return; items.splice(items.indexOf(it), 1); }
    else Object.assign(it, { name: r.name, period: r.period, url: r.url, note: r.note });
    expData = await api.call('monthly:save', { items }); drawExpiry(); loadExpiryBanner();
  });
}
$('#btnMonthlyAdd').onclick = async () => {
  const r = await askForm('新增月更文件', [
    { key: 'name', label: '名称（如：企业信用报告）', value: '' },
    { key: 'period', label: '更新周期', type: 'select', options: [['month', '每月'], ['quarter', '每季度'], ['year', '每年']], value: 'month' },
    { key: 'url', label: '官网地址（可空）', value: '' },
  ]);
  if (!r || !r.name.trim()) return;
  const items = expData.monthly.map(({ id, name, period, url, lastDate, note, history }) => ({ id, name, period, url, lastDate, note, history }));
  items.push({ name: r.name.trim(), period: r.period, url: r.url, lastDate: '', note: '' });
  expData = await api.call('monthly:save', { items }); drawExpiry();
};
$('#btnRemSave').onclick = async () => {
  expData = await api.call('monthly:save', { remind: { personDays: +$('#remPerson').value || 90, companyDays: +$('#remCompany').value || 60, monthlyDay: +$('#remDay').value || 1 } });
  drawExpiry(); loadExpiryBanner(); toast('已保存');
};
$('#btnExpReload').onclick = loadExpiry;
$('#btnExpExport').onclick = async () => {
  const dest = await api.call('dialog:save', { defaultPath: '证件到期与月更清单.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (dest) { await api.call('expiry:export', { dest }); toast('已导出'); api.call('shell:show', dest); }
};

// ---------------- 模板库 + 技术方案片段库 ----------------
function switchTplTab(tab) {
  $$('[data-tpltab]').forEach(b => {
    const on = b.dataset.tpltab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#tplTabFiles').hidden = tab !== 'files';
  $('#tplTabSnippets').hidden = tab !== 'snippets';
  $('#tplFileToolbar').style.display = tab === 'files' ? '' : 'none';
  if (tab === 'snippets') loadSnippets();
}
$$('[data-tpltab]').forEach(b => b.onclick = () => switchTplTab(b.dataset.tpltab));

let SNIPPETS = [];
async function loadSnippets() {
  SNIPPETS = await api.call('snippets:list');
  S.techSnippets = SNIPPETS;
  const cats = [...new Set(SNIPPETS.map(s => s.category).filter(Boolean))];
  const curCat = $('#snipCatFilter').value;
  $('#snipCatFilter').innerHTML = '<option value="">全部类别</option>' + cats.map(c => `<option value="${escH(c)}" ${c === curCat ? 'selected' : ''}>${escH(c)}</option>`).join('');
  drawSnippets();
}
function drawSnippets() {
  const q = ($('#snipSearch').value || '').trim().toLowerCase();
  const cat = $('#snipCatFilter').value;
  const list = SNIPPETS.filter(s => {
    if (cat && s.category !== cat) return false;
    if (!q) return true;
    const tags = Array.isArray(s.tags) ? s.tags.join(' ') : String(s.tags || '');
    return `${s.title || ''} ${s.category || ''} ${tags} ${s.content || ''}`.toLowerCase().includes(q);
  });
  $('#snipList').innerHTML = list.length ? list.map(s => {
    const tags = Array.isArray(s.tags) ? s.tags : String(s.tags || '').split(/[,，\s]+/).filter(Boolean);
    return `<div class="snip-card">
      <div class="snip-card-head">
        <div><b>${escH(s.title)}</b> ${s.category ? `<span class="badge blue">${escH(s.category)}</span>` : ''} ${tags.map(t => `<span class="badge">${escH(t)}</span>`).join(' ')}</div>
        <div><button type="button" class="sm" data-sedit="${escH(s.id)}">编辑</button><button type="button" class="sm danger" data-sdel="${escH(s.id)}">删除</button></div>
      </div>
      <div class="snip-content">${escH(s.content || '')}</div>
    </div>`;
  }).join('') : '<p class="tip">还没有技术方案片段。点右上「新增技术方案片段」建立施工组织、质量安全、售后保障等常用素材。</p>';
  $$('[data-sedit]').forEach(b => b.onclick = () => editSnippet(SNIPPETS.find(x => x.id === b.dataset.sedit)));
  $$('[data-sdel]').forEach(b => b.onclick = async () => {
    const s = SNIPPETS.find(x => x.id === b.dataset.sdel);
    if (!s || !confirm(`删除片段「${s.title}」？`)) return;
    SNIPPETS = await api.call('snippets:del', s.id);
    S.techSnippets = SNIPPETS;
    drawSnippets();
  });
}
async function editSnippet(snip = {}) {
  const tagsStr = Array.isArray(snip.tags) ? snip.tags.join('，') : (snip.tags || '');
  const r = await askForm(snip.id ? '编辑技术方案片段' : '新增技术方案片段', [
    { key: 'title', label: '片段标题（如：施工进度保证措施）', value: snip.title || '' },
    { key: 'category', label: '分类（如：施工组织 / 质量控制 / 安全文明 / 售后服务）', value: snip.category || '' },
    { key: 'tags', label: '匹配关键词标签（逗号分隔，如：工期，进度，节点控制）', value: tagsStr },
    { key: 'content', label: '正文内容', type: 'textarea', rows: 8, value: snip.content || '' },
  ]);
  if (!r || !r.title.trim()) return;
  const tags = r.tags.split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean);
  SNIPPETS = await api.call('snippets:save', { id: snip.id, title: r.title.trim(), category: r.category.trim(), tags, content: r.content });
  S.techSnippets = SNIPPETS;
  await loadSnippets();
  toast('已保存技术方案片段');
}
$('#btnSnipAdd').onclick = () => editSnippet({});
$('#snipSearch').oninput = drawSnippets;
$('#snipCatFilter').onchange = drawSnippets;

async function loadTemplates() {
  await loadTemplateList();
  const sets = await api.call('set:list');
  $('#tplTable tbody').innerHTML = sets.map(x => `<tr class="tpl-set"><td><input type="checkbox" data-tplsel="${escH(x.path)}" data-tplname="套装「${escH(x.name)}」（整套）"></td><td>${uiIcon('folder')}套装：<b>${escH(x.name)}</b></td><td>${x.count} 个文件</td><td><button class="sm" data-show="${escH(x.path)}">打开</button><button class="sm danger" data-tpldel="${escH(x.path)}" data-tplname="套装「${escH(x.name)}」（整套 ${x.count} 个文件）">删除整套</button></td></tr>`).join('')
    + templates.map(t => `<tr><td><input type="checkbox" data-tplsel="${escH(t.path)}" data-tplname="${escH(t.rel)}"></td><td>${escH(t.rel)}</td><td>${t.ext === '.doc' || t.ext === '.xls' ? '<span class="red">旧格式，需另存为' + (t.ext === '.doc' ? '.docx' : '.xlsx') + '</span>' : escH(t.ext.slice(1))}</td><td><button class="sm" data-show="${escH(t.path)}">打开</button><button class="sm danger" data-tpldel="${escH(t.path)}" data-tplname="模板「${escH(t.rel)}」">删除</button></td></tr>`).join('') || '<tr><td colspan="4" class="tip">暂无模板</td></tr>';
  $$('#tplTable [data-show]').forEach(b => b.onclick = () => api.call('shell:open', b.dataset.show));
  $$('#tplTable [data-tpldel]').forEach(b => b.onclick = async () => {
    if (!confirm(`删除${b.dataset.tplname}？\n\n会移到回收站，需要时可以从回收站还原。`)) return;
    try { await api.call('file:trash', { paths: [b.dataset.tpldel] }); toast('已删除（在回收站里）'); } catch (e) { toast('删除失败：' + e.message, 5000); }
    loadTemplates();
  });
  const names = ['项目名称', '项目编号', '标段', '招标人', '招标代理', '项目地点', '最高限价', '投标保证金', '工期', '质量标准', '开标时间', '投标报价', '投标报价大写', '投标日期', '项目经理', ...Object.keys(S.company), ...Object.keys(S.customFields)];
  $('#fieldNames').innerHTML = [...new Set(names)].map(n => `<code title="点击复制">{{${escH(n)}}}</code>`).join('');
  $$('#fieldNames code').forEach(c => c.onclick = () => { navigator.clipboard.writeText(c.textContent); toast('已复制 ' + c.textContent); });
}
const importTpl = async files => { const ok = files.filter(f => /\.(docx|xlsx|doc|xls)$/i.test(f)); if (!ok.length) return toast('只支持 Word/Excel 模板'); await api.call('template:import', ok); toast('已导入 ' + ok.length + ' 个模板'); loadTemplates(); };
dropZone($('#dropTpl'), importTpl);
$('#btnTplImport').onclick = async () => importTpl(await api.call('dialog:files', { filters: [{ name: '模板', extensions: ['docx', 'xlsx', 'doc', 'xls'] }] }));
$('#tplAll').onchange = () => $$('[data-tplsel]').forEach(c => { c.checked = $('#tplAll').checked; });
$('#btnTplDelSel').onclick = async () => {
  const sel = $$('[data-tplsel]').filter(c => c.checked);
  if (!sel.length) return toast('先勾选要删除的模板');
  if (!confirm(`删除勾选的 ${sel.length} 项？\n${sel.slice(0, 12).map(c => '· ' + c.dataset.tplname).join('\n')}${sel.length > 12 ? '\n……' : ''}\n\n会移到回收站，需要时可以从回收站还原。`)) return;
  try { const r = await api.call('file:trash', { paths: sel.map(c => c.dataset.tplsel) }); toast(`已删除 ${r.length} 项（在回收站里）`); } catch (e) { toast('删除失败：' + e.message, 5000); }
  $('#tplAll').checked = false; loadTemplates();
};
$('#btnTplOpen').onclick = () => api.call('shell:open', S.settings.templateDir);
$('#btnTplReload2').onclick = loadTemplates;

// ---------------- 公司信息 ----------------
function renderCompany() {
  $('#companyForm').innerHTML = Object.entries(S.company).map(([k, v]) => `<div class="f"><label>${escH(k)}</label><input data-co="${escH(k)}" value="${escH(v)}"></div>`).join('');
  renderCustom('#globalCustomForm', S.customFields, 'gc');
}
$('#btnSaveCompany').onclick = () => run('#btnSaveCompany', async () => {
  $$('[data-co]').forEach(i => S.company[i.dataset.co] = i.value.trim());
  S.customFields = readCustom('#globalCustomForm', 'gc');
  await api.call('company:save', S.company); await api.call('custom:save', S.customFields); toast('公司信息已保存');
});
$('#btnAddGlobalCustom').onclick = () => { const c = readCustom('#globalCustomForm', 'gc'); renderCustom('#globalCustomForm', { ...c, ' ': '' }, 'gc'); $$('#globalCustomForm [data-gck]').pop().value = ''; };

// ---------------- 批量建文件夹 ----------------
async function batchPreview() {
  const names = $('#batchNames').value.split('\n').map(s => s.trim()).filter(Boolean);
  const date = $('#batchDate').value;
  const prev = await Promise.all(names.slice(0, 8).map(n => api.call('folder:preview', { fields: { 项目名称: n }, date })));
  $('#batchPreview').innerHTML = prev.map(escH).join('<br>') + (names.length > 8 ? `<br>…共 ${names.length} 个` : '');
}
$('#batchNames').oninput = batchPreview; $('#batchDate').onchange = batchPreview;
$('#btnNamesFile').onclick = () => run('#btnNamesFile', async () => {
  const f = await api.call('dialog:files', { filters: [{ name: 'Word/TXT', extensions: ['docx', 'doc', 'txt'] }] });
  if (!f.length) return;
  const names = await api.call('names:fromFile', f[0]);
  $('#batchNames').value = names.join('\n'); batchPreview();
});
$('#btnBatch').onclick = () => run('#btnBatch', async () => {
  const names = $('#batchNames').value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!names.length) return toast('请先输入标的名称');
  const dirs = await api.call('folder:batch', { names, date: $('#batchDate').value });
  $('#batchResult').innerHTML = `<div class="ok">${uiIcon('check')}生成 ${dirs.length} 个文件夹：<br>${dirs.map(escH).join('<br>')}</div>`;
  api.call('shell:open', S.settings.projectRoot);
});

// ---------------- 设置 ----------------
function renderSettings() {
  const s = S.settings;
  $('#setProjectRoot').value = s.projectRoot; $('#setTemplateDir').value = s.templateDir; $('#setLibraryDir').value = s.libraryDir;
  $('#setNameFormat').value = s.nameFormat; $('#setSubfolders').value = s.subfolders.join('\n');
  $('#setTenderSub').value = s.tenderSub; $('#setClarSub').value = s.clarSub; $('#setFilledSub').value = s.filledSub; $('#setComposeSub').value = s.composeSub;
  $('#setRemind').value = s.remindDays;
  $('#setAiOn').checked = !!s.ai.enabled; $('#setAiUrl').value = s.ai.baseUrl; $('#setAiModel').value = s.ai.model; $('#setAiKey').value = s.ai.apiKey;
}
$$('[data-pick]').forEach(b => b.onclick = async () => { const d = await api.call('dialog:dir'); if (d) $('#' + b.dataset.pick).value = d; });
$('#btnSaveSettings').onclick = () => run('#btnSaveSettings', async () => {
  S.settings = await api.call('settings:save', {
    projectRoot: $('#setProjectRoot').value.trim(), templateDir: $('#setTemplateDir').value.trim(), libraryDir: $('#setLibraryDir').value.trim(),
    nameFormat: $('#setNameFormat').value.trim() || '{月日}{项目名称}', subfolders: $('#setSubfolders').value.split('\n').map(s => s.trim()).filter(Boolean),
    tenderSub: $('#setTenderSub').value.trim(), clarSub: $('#setClarSub').value.trim(), filledSub: $('#setFilledSub').value.trim(), composeSub: $('#setComposeSub').value.trim(),
    remindDays: +$('#setRemind').value || 3,
    ai: { enabled: $('#setAiOn').checked, baseUrl: $('#setAiUrl').value.trim(), model: $('#setAiModel').value.trim(), apiKey: $('#setAiKey').value.trim() },
  });
  toast('设置已保存');
});

$('#btnOfficeTest').onclick = () => run('#btnOfficeTest', async () => {
  $('#officeTestRes').textContent = '检测中…';
  const r = await api.call('office:test');
  const ok = r.ok && r.results && r.results[0] && r.results[0].ok;
  $('#officeTestRes').innerHTML = ok ? `<span style="color:var(--grn)">${uiIcon('check')}可以使用（${escH(r.app)}）</span>`
    : r.error === 'NO_OFFICE' ? '<span class="red">没检测到 Word / WPS，.doc 模板会原样放出、需手动填写</span>'
    : `<span class="red">转换失败：${escH(r.error || (r.results && r.results[0] && r.results[0].error) || '未知')}</span>`;
});

// ---------------- 开标与标后跟踪（s8） ----------------
function addWorkdays(dateStr, workdays) {
  const m = String(dateStr || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return '';
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  let left = Math.max(0, +workdays || 0);
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function countdownBadge(dueStr, label) {
  if (!dueStr) return `<span class="badge">${escH(label)}：未设置截止日</span>`;
  const m = String(dueStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const due = new Date(+m[1], +m[2] - 1, +m[3]);
  const t = new Date();
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const days = Math.round((due - today) / 86400000);
  if (days < 0) return `<span class="badge red">${escH(label)}：已超期 ${-days} 天</span>`;
  if (days === 0) return `<span class="badge red">${escH(label)}：就是今天到期</span>`;
  if (days <= 2) return `<span class="badge org">${escH(label)}：还剩 ${days} 天</span>`;
  return `<span class="badge grn">${escH(label)}：还剩 ${days} 天</span>`;
}
function renderPostbidCountdowns() {
  const el = $('#s8Countdown');
  if (!el || !P) return;
  const depSt = $('#pbDepStatus').value;
  const depDue = $('#pbDepDue').value;
  const proSt = $('#pbProtestStatus').value;
  const proDue = $('#pbProtestDue').value;
  const depHtml = (depSt === '已退还' || depSt === '免缴/无需退还')
    ? `<span class="badge grn">保证金：${escH(depSt)}</span>`
    : countdownBadge(depDue, '保证金退还(5工作日)');
  const proHtml = (proSt === '已过质疑期' || proSt === '不适用')
    ? `<span class="badge grn">政采质疑：${escH(proSt)}</span>`
    : countdownBadge(proDue, '政采质疑期(7工作日)');
  el.innerHTML = depHtml + ' ' + proHtml;
}
function collectPostbidForm() {
  if (!P) return;
  const expectedId = P.id || '__new__';
  const s8 = $('#s8');
  const projPage = $('#page-project');
  if (!s8 || !projPage || !projPage.classList.contains('on') || !s8.classList.contains('on') || s8.dataset.projId !== expectedId) return;
  const pb = P.postbid || {};
  pb.caLockId = $('#pbCaLockId').value.trim();
  pb.result = $('#pbResult').value;
  pb.awardDate = $('#pbAwardDate').value;
  pb.finalPrice = $('#pbFinalPrice').value.trim();
  pb.winAmount = $('#pbWinAmount').value.trim();
  pb.receiptFile = $('#pbReceiptPath').value.trim();
  pb.depositRefundStatus = $('#pbDepStatus').value;
  pb.depositRefundDue = $('#pbDepDue').value;
  pb.protestStatus = $('#pbProtestStatus').value;
  pb.protestDue = $('#pbProtestDue').value;
  pb.note = $('#pbNote').value;
  P.postbid = pb;
}
async function checkS8OccupancyWarnings(saveFirst = false) {
  if (!P) return;
  const seq = _projSeq, pid = P.id;
  if (saveFirst) { await saveProject(true); if (isStaleProj(seq, pid)) return; }
  if (!P.id) { $('#s8OccOut').innerHTML = '<p class="tip">保存项目后自动核验多项目人员占用与同机/CA锁碰撞风险。</p>'; return; }
  try {
    const r = await api.call('occupancy:warnings', { projectId: P.id });
    if (isStaleProj(seq, P && P.id)) return;
    const pc = r.personConflicts || [];
    const sm = r.sameMachineWarnings || [];
    if (!pc.length && !sm.length) {
      $('#s8OccOut').innerHTML = `<div class="ok">${uiIcon('check')}未发现同机/同标段/同CA锁碰撞或人员占用冲突。</div>`;
      return;
    }
    const items = [
      ...sm.map(w => `<div class="${w.level === 'red' ? 'err' : 'warn'}">${uiIcon(statusIcons[w.level] || 'warning')}${escH(w.text)}</div>`),
      ...pc.map(c => {
        const nm = (PERS.find(x => x.id === c.personId) || {}).name || c.personName || '拟派人员';
        const txt = c.text || `${nm}（${c.role}）与「${c.other}」（${c.otherRole}）存在占用冲突${c.otherBid ? '（开标 ' + c.otherBid + '）' : ''}`;
        return `<div class="${c.level === 'red' ? 'err' : 'warn'}">${uiIcon(statusIcons[c.level] || 'warning')}${escH(txt)}</div>`;
      }),
    ];
    $('#s8OccOut').innerHTML = items.join('');
  } catch (e) { $('#s8OccOut').innerHTML = `<div class="warn">${escH(e.message)}</div>`; }
}
async function renderPostbidStep() {
  if (!P) return;
  if ($('#s8')) $('#s8').dataset.projId = P.id || '__new__';
  const pb = P.postbid || {};
  const bidIso = String((P.fields && (P.fields['开标时间'] || P.fields['投标截止时间'])) || (P.bid && P.bid.投标日期) || '').slice(0, 10);
  $('#pbCaLockId').value = pb.caLockId || '';
  $('#pbResult').value = pb.result || '待开标';
  $('#pbAwardDate').value = pb.awardDate || (/^\d{4}-\d{2}-\d{2}$/.test(bidIso) ? bidIso : '');
  $('#pbFinalPrice').value = pb.finalPrice || (P.bid && P.bid.投标报价) || '';
  $('#pbWinAmount').value = pb.winAmount || '';
  $('#pbReceiptPath').value = pb.receiptFile || '';
  $('#pbReceiptActions').innerHTML = pb.receiptFile ? fileActionsHtml(pb.receiptFile) : '';
  wireFileActions($('#pbReceiptActions'));
  $('#pbDepStatus').value = pb.depositRefundStatus || '未退还';
  $('#pbDepDue').value = pb.depositRefundDue || '';
  $('#pbProtestStatus').value = pb.protestStatus || '无异议';
  $('#pbProtestDue').value = pb.protestDue || '';
  $('#pbNote').value = pb.note || '';
  const upFinal = async () => {
    const seq = _projSeq, pid = P && P.id;
    const v = $('#pbFinalPrice').value.trim();
    const u = v ? await api.call('rmb:upper', v) : '';
    if (!isStaleProj(seq, pid) && $('#pbFinalUpper')) $('#pbFinalUpper').value = u;
  };
  $('#pbFinalPrice').oninput = upFinal; upFinal();
  renderPostbidCountdowns();
  checkS8OccupancyWarnings(false);
}
$('#pbCaLockId').onchange = () => { collectPostbidForm(); checkS8OccupancyWarnings(true); };
['#pbDepStatus', '#pbDepDue', '#pbProtestStatus', '#pbProtestDue'].forEach(sel => $(sel).onchange = () => { collectPostbidForm(); renderPostbidCountdowns(); autoSave(); });
$('#btnCalcDepDue').onclick = () => {
  const baseDate = $('#pbAwardDate').value || String((P && P.fields && P.fields['开标时间']) || '').slice(0, 10) || todayStr();
  const due = addWorkdays(baseDate, 5);
  if (due) { $('#pbDepDue').value = due; collectPostbidForm(); renderPostbidCountdowns(); autoSave(); }
};
$('#btnCalcProtestDue').onclick = () => {
  const baseDate = $('#pbAwardDate').value || String((P && P.fields && P.fields['开标时间']) || '').slice(0, 10) || todayStr();
  const due = addWorkdays(baseDate, 7);
  if (due) { $('#pbProtestDue').value = due; collectPostbidForm(); renderPostbidCountdowns(); autoSave(); }
};
$('#btnPbReceipt').onclick = async () => {
  const f = await api.call('dialog:files', { filters: [{ name: '投标回执', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx'] }] });
  if (!f || !f.length) return;
  $('#pbReceiptPath').value = f[0];
  $('#pbReceiptActions').innerHTML = fileActionsHtml(f[0]);
  wireFileActions($('#pbReceiptActions'));
  collectPostbidForm(); autoSave();
};
$('#btnCheckOccWarn').onclick = () => run('#btnCheckOccWarn', () => checkS8OccupancyWarnings(true));
$('#btnSavePostbid').onclick = () => run('#btnSavePostbid', async () => {
  await ensureProjectSaved();
  renderPostbidCountdowns();
  $('#s8SaveOut').innerHTML = `<div class="ok">${uiIcon('check')}标后跟踪信息已保存</div>`;
  await checkS8OccupancyWarnings(false);
});
$('#btnPromoteAch').onclick = () => run('#btnPromoteAch', async () => {
  await ensureProjectSaved();
  const seq = _projSeq, pid = P.id;
  const r = await api.call('postbid:promoteToAch', { projectId: P.id });
  if (isStaleProj(seq, pid)) return;
  if (r.project) {
    P.status = r.project.status;
    P.postbid = r.project.postbid || P.postbid;
    if (r.project.updatedAt) P.updatedAt = r.project.updatedAt;
    const idx = S.projects.findIndex(x => x.id === P.id);
    if (idx >= 0) S.projects[idx] = JSON.parse(JSON.stringify(P));
    $('#projStatus').value = P.status || '已中标(在建)';
  }
  const a = r.achievement || {};
  $('#s8PromoteOut').innerHTML = `<div class="ok">${uiIcon('check')}已将「${escH(a.name || P.name)}」写入业绩库（金额 ${escH(a.amount || '—')} 万元），并锁定本项目状态为「${escH(P.status)}」以持续锁定拟派项目经理！ <button type="button" class="sm" id="btnGoAchFromS8">查看业绩库</button></div>`;
  $('#btnGoAchFromS8').onclick = () => go('ach');
});

// ---------------- 启动与待办提醒 ----------------
function showRemindersDlg(rem) {
  const deadlines = rem.deadlines || [];
  const postbid = rem.postbid || [];
  const exp = rem.expiry || {};
  const c = exp.counts || {};
  const dueMonthly = (exp.monthly || []).filter(m => m.status === 'due');
  const hasExpiry = (c.expired || 0) + (c.d30 || 0) + ((exp.beforeBid || []).length) + dueMonthly.length > 0;
  if (!deadlines.length && !postbid.length && !hasExpiry) return;
  const parts = [];
  if (deadlines.length) {
    parts.push(`<div class="remind-sec"><h4>近期截止项目（${rem.remindDays || 3}天内）</h4>${deadlines.map(d =>
      `<div class="remind-row"><div class="meta"><b>${escH(d.name)}</b><br><small class="tip">${escH(d.label)}：${escH(d.time)}（<span class="red">还剩 ${d.hoursLeft < 24 ? Math.max(0, Math.round(d.hoursLeft)) + ' 小时' : Math.ceil(d.hoursLeft / 24) + ' 天'}</span>）</small></div><button type="button" class="sm primary" data-rem-proj="${escH(d.projectId)}" data-rem-step="s2">打开项目</button></div>`
    ).join('')}</div>`);
  }
  if (postbid.length) {
    parts.push(`<div class="remind-sec"><h4>标后待办提醒（退保 / 质疑期）</h4>${postbid.map(b =>
      `<div class="remind-row"><div class="meta"><b>${escH(b.name)}</b><br><small class="tip">${escH(b.label)}：${escH(b.dueDate)}（<span class="${b.daysLeft <= 1 ? 'red' : 'orange'}">${b.daysLeft < 0 ? '已超期 ' + (-b.daysLeft) + ' 天' : b.daysLeft === 0 ? '今日到期' : '还剩 ' + b.daysLeft + ' 天'}</span>）</small></div><button type="button" class="sm primary" data-rem-proj="${escH(b.projectId)}" data-rem-step="s8">查看标后</button></div>`
    ).join('')}</div>`);
  }
  if (hasExpiry) {
    const msgs = [];
    if (c.expired) msgs.push(`<b class="red">${c.expired} 份已过期</b>`);
    if (c.d30) msgs.push(`<b class="red">${c.d30} 份30天内到期</b>`);
    if (dueMonthly.length) msgs.push(`<b class="orange">${dueMonthly.length} 项月更待更新</b>`);
    if ((exp.beforeBid || []).length) msgs.push(`<b class="red">${exp.beforeBid.length} 处在开标日前到期</b>`);
    parts.push(`<div class="remind-sec"><h4>证照与月更提醒</h4><div class="remind-row"><div class="meta">${msgs.join('，')}</div><button type="button" class="sm primary" id="btnRemGoExp">查看到期与月更</button></div></div>`);
  }
  const dlg = $('#remindDlg');
  $('#remindBody').innerHTML = parts.join('');
  $$('[data-rem-proj]').forEach(b => b.onclick = () => {
    dlg.close();
    openProject(b.dataset.remProj);
    step(b.dataset.remStep || 's1');
  });
  if ($('#btnRemGoExp')) $('#btnRemGoExp').onclick = () => { dlg.close(); go('expiry'); };
  $('#btnRemindClose').onclick = () => dlg.close();
  $('#btnRemindOk').onclick = () => dlg.close();
  $('#btnRemindSnooze').onclick = () => {
    try { localStorage.setItem('bw_remind_snooze_date', todayStr()); } catch {}
    dlg.close();
  };
  if (!dlg.open) dlg.showModal();
}

(async () => {
  S = await api.call('app:init');
  $('#ver').textContent = 'v' + S.version;
  renderProjects(); renderCompany(); renderSettings(); loadExpiryBanner();
  const d = new Date(); $('#batchDate').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  setInterval(() => { if ($('#page-home').classList.contains('on')) renderProjects(); }, 60000);
  try {
    const snoozed = localStorage.getItem('bw_remind_snooze_date') === todayStr();
    if (!snoozed) {
      const rem = await api.call('app:reminders');
      if (rem) showRemindersDlg(rem);
    }
  } catch (e) { console.warn('app:reminders skipped', e); }
})();

// 自动化测试入口（不影响正常使用）
window.__bw = { smartIntake, loadCommit, loadDengji, get dengji() { return dengji; }, addReuse, get reuseRows() { return reuseRows; }, get P() { return P; }, addFiles, doExtract, step, go, fillValues, renderJxStep, previewFile, showRemindersDlg };
