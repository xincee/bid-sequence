// 导出投标包（v1.8.0）：支持 legacy qual 模式（仅 composeOrder）和 full 模式（composeOrder + 各定稿子目录）
const fs = require('fs');
const path = require('path');

const safe = s => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60) || '未命名';

const FULL_CATEGORIES = [
  '03 资格证明',
  '04 商务标',
  '05 技术标',
  '06 报价文件',
  '09 新点投标文件',
];

const SKIP_FILE = n => /^~\$|^~WRL.*\.tmp$|\.tmp$|^\.|^Thumbs\.db$|^desktop\.ini$/i.test(n);
const SKIP_DIR = n => /^_更新前备份$|^\./.test(n);

// order: composeOrder（含 selected/title/id）；byId: id → 资料库条目{files}
function planPack(order, byId) {
  const sel = (order || []).filter(o => o.selected);
  const width = Math.max(2, String(sel.length).length);
  const plan = []; const missing = [];
  sel.forEach((o, i) => {
    const no = String(i + 1).padStart(width, '0');
    const it = byId[o.id]; const files = it ? (it.files || []).filter(Boolean) : [];
    const title = safe(o.title || (it && it.name));
    if (!files.length) { missing.push(`${no} ${title}：找不到文件（可能已被移动或删除）`); plan.push({ no, title, files: [], single: true }); return; }
    if (files.length === 1) plan.push({ no, title, single: true, files: [{ src: files[0], dest: `${no}-${title}${path.extname(files[0])}` }] });
    else plan.push({ no, title, single: false, files: files.map((f, k) => ({ src: f, dest: path.join(`${no}-${title}`, `${String(k + 1).padStart(2, '0')}-${safe(path.basename(f, path.extname(f)))}${path.extname(f)}`) })) });
  });
  return { plan, missing, count: plan.reduce((n, p) => n + p.files.length, 0) };
}

function indexText(projectName, plan, missing, when) {
  const lines = [`${projectName} 投标包目录`, `整理时间：${when}`, ''];
  for (const p of plan) lines.push(`${p.no}  ${p.title}  （${p.files.length} 个文件）`);
  if (missing.length) lines.push('', '【缺失】', ...missing);
  return lines.join('\r\n');
}

function collectFolderFiles(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const walk = cur => {
    const entries = fs.readdirSync(cur, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIR(ent.name)) walk(path.join(cur, ent.name));
      } else if (ent.isFile() && !SKIP_FILE(ent.name)) {
        const full = path.join(cur, ent.name);
        const st = fs.statSync(full);
        out.push({
          path: full,
          rel: path.relative(dir, full).split(path.sep).join('/'),
          name: ent.name,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      }
    }
  };
  walk(dir);
  return out;
}

function formatYmd(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function stripLeadingNum(cat) {
  return String(cat || '').replace(/^\d+[\s._\-、]*/, '').trim() || cat;
}

function fullIndexText(projectName, sections, missing, missingCategories, staleCategories, when) {
  const lines = [
    `${projectName} 完整投标包目录`,
    `整理时间：${when}`,
    `打包模式：full（完整投标包）`,
    '',
  ];
  for (const sec of sections) {
    lines.push(`${sec.prefix}  ${sec.title}  （${sec.fileCount} 个文件）`);
    for (const item of sec.items) lines.push(`    - ${item}`);
  }
  if (missing.length) lines.push('', '【缺失文件】', ...missing);
  if (missingCategories.length) lines.push('', '【缺失类别（未找到定稿文件）】', ...missingCategories.map(c => `- ${c}`));
  if (staleCategories.length) {
    lines.push('', '【疑似过期 / 需核对更新】', ...staleCategories.map(s => `- ${s.category}：${s.reason}`));
  }
  return lines.join('\r\n');
}

/**
 * 导出投标包
 * 支持两种调用签名：
 * 1) exportPack({ project, name, composeOrder, byId, projectDir, destParent, mode, ... })
 * 2) exportPack(project, destParent, opts)
 */
function exportPack(arg1, arg2, arg3) {
  let opts;
  if (typeof arg2 === 'string') {
    opts = { ...(arg3 || {}), project: arg1 || {}, destParent: arg2 };
  } else {
    opts = arg1 || {};
  }
  const project = opts.project || {};
  const pf = project.fields || {};
  const pfName = typeof pf['项目名称'] === 'string' ? pf['项目名称'] : (pf['项目名称'] && pf['项目名称'].value);
  const projectName = opts.name || project.name || pfName || '项目';
  const composeOrder = opts.composeOrder !== undefined ? opts.composeOrder : (project.composeOrder || []);
  const byId = opts.byId || {};
  const projectDir = opts.projectDir || opts.folder || project.folder || project.dir || '';
  const mode = opts.mode || 'full';
  const now = opts.now ? new Date(opts.now) : new Date();
  const when = formatYmd(now);

  let destDir = opts.destDir;
  if (!destDir) {
    if (!opts.destParent) throw new Error('缺少导出目标目录 destParent');
    const base = path.join(opts.destParent, safe(projectName) + '-投标包');
    let d = base, k = 2;
    while (fs.existsSync(d)) d = `${base}(${k++})`;
    destDir = d;
  }

  const { plan, missing, count: qualCount } = planPack(composeOrder, byId);

  if (mode === 'qual') {
    if (!plan.length) throw new Error('「⑤ 资料整合」里还没有勾选要交的文件');
    fs.mkdirSync(destDir, { recursive: true });
    let copied = 0;
    for (const p of plan) {
      for (const f of p.files) {
        if (!fs.existsSync(f.src)) continue;
        const to = path.join(destDir, f.dest);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(f.src, to);
        copied++;
      }
    }
    const indexFile = path.join(destDir, '目录清单.txt');
    fs.writeFileSync(indexFile, '\ufeff' + indexText(projectName, plan, missing, when), 'utf8');
    return {
      dir: destDir,
      mode: 'qual',
      count: copied || countOrZero(qualCount),
      missing,
      missingCategories: [],
      staleCategories: [],
      indexFile,
    };
  }

  // mode === 'full'
  const categories = opts.subfolders || FULL_CATEGORIES;
  const staleDays = opts.staleDays !== undefined ? opts.staleDays : 30;

  // 检测最新澄清文件时间，用于判断定稿是否早于澄清
  let latestClarMtimeMs = 0;
  if (projectDir && fs.existsSync(projectDir)) {
    const clarDir = path.join(projectDir, opts.clarSub || '02 澄清答疑');
    for (const cf of collectFolderFiles(clarDir)) {
      if (cf.mtimeMs > latestClarMtimeMs) latestClarMtimeMs = cf.mtimeMs;
    }
  }
  for (const cf of project.clarFiles || []) {
    if (cf && fs.existsSync(cf)) {
      const m = fs.statSync(cf).mtimeMs;
      if (m > latestClarMtimeMs) latestClarMtimeMs = m;
    }
  }

  const catDetails = [];
  const missingCategories = [];
  const staleCategories = [];

  for (const cat of categories) {
    const cdir = projectDir ? path.join(projectDir, cat) : '';
    const files = collectFolderFiles(cdir);
    if (!files.length) {
      // 03 资格证明 若已在 composeOrder 中有文件则不计入缺失；否则计入 missingCategories
      if (cat === '03 资格证明' && qualCount > 0) {
        catDetails.push({ name: cat, dir: cdir, files: [], fileCount: 0, status: 'covered_by_qual' });
      } else {
        missingCategories.push(cat);
        catDetails.push({ name: cat, dir: cdir, files: [], fileCount: 0, status: 'missing' });
      }
      continue;
    }
    const newestMtimeMs = Math.max(...files.map(f => f.mtimeMs));
    let staleReason = null;
    if (latestClarMtimeMs > 0 && newestMtimeMs < latestClarMtimeMs) {
      staleReason = '修改时间早于最新澄清答疑文件，可能未按澄清更新';
    } else if (staleDays > 0 && (now.getTime() - newestMtimeMs) > staleDays * 86400000) {
      staleReason = `超过 ${staleDays} 天未更新`;
    }
    if (staleReason) {
      staleCategories.push({ category: cat, reason: staleReason, newestAt: formatYmd(newestMtimeMs) });
    }
    catDetails.push({
      name: cat,
      dir: cdir,
      files,
      fileCount: files.length,
      status: staleReason ? 'stale' : 'ok',
      staleReason,
    });
  }

  const totalAvailable = qualCount + catDetails.reduce((n, c) => n + c.fileCount, 0);
  if (totalAvailable === 0 && !opts.allowEmpty) {
    throw new Error('没有找到任何可打包的投标文件（请勾选资料整合清单或在项目子目录放入定稿文件）');
  }

  fs.mkdirSync(destDir, { recursive: true });
  const sections = [];
  let secNo = 1;
  let totalCopied = 0;

  // 1) composeOrder（资格证明清单）
  if (plan.length) {
    const prefix = String(secNo++).padStart(2, '0');
    const secFolder = `${prefix}-资格证明清单`;
    const items = [];
    let secCount = 0;
    for (const p of plan) {
      for (const f of p.files) {
        if (!fs.existsSync(f.src)) continue;
        const to = path.join(destDir, secFolder, f.dest);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(f.src, to);
        secCount++;
        totalCopied++;
      }
      items.push(`${p.no}-${p.title}（${p.files.length}个文件）`);
    }
    sections.push({ prefix, title: '资格证明清单', folder: secFolder, fileCount: secCount, items });
  }

  // 2) 各项目子目录定稿文件
  for (const cat of catDetails) {
    if (!cat.files.length) continue;
    const prefix = String(secNo++).padStart(2, '0');
    const label = safe(stripLeadingNum(cat.name));
    const secFolder = `${prefix}-${label}`;
    const width = Math.max(2, String(cat.files.length).length);
    const items = [];
    cat.files.forEach((f, idx) => {
      const fNo = String(idx + 1).padStart(width, '0');
      const ext = path.extname(f.name);
      const base = safe(path.basename(f.name, ext));
      const relDir = path.dirname(f.rel);
      const outName = `${fNo}-${base}${ext}`;
      const relOut = relDir && relDir !== '.' ? path.join(relDir, outName) : outName;
      const to = path.join(destDir, secFolder, relOut);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(f.path, to);
      totalCopied++;
      items.push(relOut.split(path.sep).join('/'));
    });
    sections.push({ prefix, title: cat.name, folder: secFolder, fileCount: cat.files.length, items });
  }

  const indexFile = path.join(destDir, '目录清单.txt');
  fs.writeFileSync(indexFile, '\ufeff' + fullIndexText(projectName, sections, missing, missingCategories, staleCategories, when), 'utf8');

  return {
    dir: destDir,
    mode: 'full',
    count: totalCopied,
    qualCount,
    sections,
    missing,
    missingCategories,
    staleCategories,
    categories: catDetails.map(c => ({ name: c.name, fileCount: c.fileCount, status: c.status, staleReason: c.staleReason || null })),
    indexFile,
  };
}

function countOrZero(n) { return Number.isFinite(n) ? n : 0; }

module.exports = { planPack, indexText, safe, exportPack, collectFolderFiles, FULL_CATEGORIES };
