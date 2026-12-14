// 项目交接包（.bidpkg）导入导出（v1.8.0）：
// 导出 manifest.json + 脱敏/相对路径化的 project.json + 项目目录文件（跳过缓存/_更新前备份/~$锁文件）
// 导入时严格校验路径防 Zip-Slip 穿越，并将项目路径重映射至解压后的新目录
const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');

const SKIP_DIRS = new Set(['_更新前备份', 'node_modules', '.git', '.cache', '_cache', 'jx-cache', '__pycache__']);
const SKIP_FILE_RE = /^~\$|^~WRL.*\.tmp$|\.tmp$|\.bak$|^\.|^Thumbs\.db$|^desktop\.ini$/i;
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50MB 单文件上限，跳过超大缓存

function sanitizeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100);
}

function isSameOrInside(baseResolved, targetResolved) {
  const b = process.platform === 'win32' ? baseResolved.toLowerCase() : baseResolved;
  const t = process.platform === 'win32' ? targetResolved.toLowerCase() : targetResolved;
  return t === b || t.startsWith(b + path.sep);
}

function relativizeValue(val, projDirResolved) {
  if (typeof val !== 'string' || !val.trim()) return val;
  const trimmed = val.trim();
  if (projDirResolved && path.isAbsolute(trimmed)) {
    const res = path.resolve(trimmed);
    if (isSameOrInside(projDirResolved, res)) {
      const rel = path.relative(projDirResolved, res).split(path.sep).join('/');
      return rel || '.';
    }
    return path.basename(trimmed);
  }
  if (path.isAbsolute(trimmed)) return path.basename(trimmed);
  return trimmed.replace(/\\/g, '/');
}

function sanitizeProjectForExport(project, projDirResolved) {
  const clone = JSON.parse(JSON.stringify(project || {}));
  clone.dir = '.';
  clone.folder = '.';

  const mapList = arr => Array.isArray(arr) ? arr.map(x => relativizeValue(x, projDirResolved)).filter(Boolean) : arr;
  if (clone.tenderFiles) clone.tenderFiles = mapList(clone.tenderFiles);
  if (clone.clarFiles) clone.clarFiles = mapList(clone.clarFiles);
  if (clone.sourceFiles) clone.sourceFiles = mapList(clone.sourceFiles);

  if (clone.jx && typeof clone.jx === 'object') {
    if (Array.isArray(clone.jx.attachments)) clone.jx.attachments = mapList(clone.jx.attachments);
    if (Array.isArray(clone.jx.catalog)) {
      clone.jx.catalog = clone.jx.catalog.map(n => (n && n.tpl ? { ...n, tpl: relativizeValue(n.tpl, projDirResolved) } : n));
    }
    if (Array.isArray(clone.jx.packages)) {
      clone.jx.packages = clone.jx.packages.map(pk => ({
        ...pk,
        source: pk.source ? relativizeValue(pk.source, projDirResolved) : pk.source,
        dir: pk.dir ? relativizeValue(pk.dir, projDirResolved) : pk.dir,
        files: Array.isArray(pk.files) ? mapList(pk.files) : pk.files,
      }));
    }
  }

  return clone;
}

function walkProjectFiles(projDir, outZipResolved, maxFileBytes) {
  const files = [];
  const skipped = [];
  if (!projDir || !fs.existsSync(projDir)) return { files, skipped };

  const walk = cur => {
    const ents = fs.readdirSync(cur, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    for (const ent of ents) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(projDir, full).split(path.sep).join('/');
      if (ent.isDirectory()) {
        if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name) || /cache/i.test(ent.name)) {
          skipped.push({ rel, reason: 'excluded_dir' });
          continue;
        }
        walk(full);
      } else if (ent.isFile()) {
        if (outZipResolved && path.resolve(full) === outZipResolved) continue;
        if (SKIP_FILE_RE.test(ent.name)) {
          skipped.push({ rel, reason: 'temp_or_lock' });
          continue;
        }
        const st = fs.statSync(full);
        if (maxFileBytes > 0 && st.size > maxFileBytes) {
          skipped.push({ rel, reason: 'exceeds_max_bytes', size: st.size });
          continue;
        }
        files.push({ path: full, rel, size: st.size });
      }
    }
  };
  walk(projDir);
  return { files, skipped };
}

/**
 * 导出项目交接包 (.bidpkg)
 * @param {object} project
 * @param {string} outZipPath
 * @param {object} opts
 */
function exportBidPkg(project, outZipPath, opts = {}) {
  if (!project || typeof project !== 'object') throw new Error('无效的 project 对象');
  if (!outZipPath) throw new Error('缺少输出文件路径 outZipPath');

  const projDirRaw = project.dir || project.folder || opts.projectDir || '';
  const projDirResolved = projDirRaw ? path.resolve(projDirRaw) : '';
  const outZipResolved = path.resolve(outZipPath);
  const maxFileBytes = opts.maxFileBytes !== undefined ? opts.maxFileBytes : DEFAULT_MAX_FILE_BYTES;

  const { files, skipped } = walkProjectFiles(projDirResolved, outZipResolved, maxFileBytes);
  const sanitizedProject = sanitizeProjectForExport(project, projDirResolved);

  const pf = project.fields || {};
  const pfName = typeof pf['项目名称'] === 'string' ? pf['项目名称'] : (pf['项目名称'] && pf['项目名称'].value);
  const projectName = project.name || pfName || (projDirResolved ? path.basename(projDirResolved) : '未命名项目');
  const originalDirName = sanitizeName(opts.dirName || (projDirResolved ? path.basename(projDirResolved) : projectName)) || 'bid-project';

  const manifest = {
    format: 'bidpkg',
    version: 1,
    exportedAt: new Date().toISOString(),
    projectName,
    originalDirName,
    fileCount: files.length,
    files: files.map(f => f.rel),
    skipped,
  };

  const zip = new PizZip();
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('project.json', JSON.stringify(sanitizedProject, null, 2));
  for (const f of files) {
    zip.file('files/' + f.rel, fs.readFileSync(f.path));
  }

  fs.mkdirSync(path.dirname(outZipResolved), { recursive: true });
  fs.writeFileSync(outZipResolved, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));

  return {
    outZipPath: outZipResolved,
    fileCount: files.length,
    manifest,
  };
}

function assertSafeArchivePath(rawName) {
  const s = String(rawName || '');
  if (!s || s.includes('\0')) throw new Error(`检测到非法压缩包条目路径: ${rawName}`);
  const norm = s.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    throw new Error(`检测到绝对路径（Zip-Slip 风险）: ${rawName}`);
  }
  const segs = norm.split('/');
  if (segs.some(seg => seg === '..')) {
    throw new Error(`检测到路径穿越（Zip-Slip ".." 风险）: ${rawName}`);
  }
  return norm;
}

function remapPathSafe(val, rootResolved) {
  if (typeof val !== 'string' || !val.trim()) return val;
  const norm = val.trim().replace(/\\/g, '/');
  if (norm === '.') return rootResolved;
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
    return '';
  }
  const cleanRel = norm.replace(/^\.\//, '');
  const resolved = path.resolve(rootResolved, cleanRel);
  return isSameOrInside(rootResolved, resolved) ? resolved : '';
}

function remapProjectPaths(project, rootResolved) {
  const out = JSON.parse(JSON.stringify(project || {}));
  out.dir = rootResolved;
  out.folder = rootResolved;

  const mapList = arr => Array.isArray(arr) ? arr.map(x => remapPathSafe(x, rootResolved)).filter(Boolean) : arr;
  if (out.tenderFiles) out.tenderFiles = mapList(out.tenderFiles);
  if (out.clarFiles) out.clarFiles = mapList(out.clarFiles);
  if (out.sourceFiles) out.sourceFiles = mapList(out.sourceFiles);

  if (out.jx && typeof out.jx === 'object') {
    if (Array.isArray(out.jx.attachments)) out.jx.attachments = mapList(out.jx.attachments);
    if (Array.isArray(out.jx.catalog)) {
      out.jx.catalog = out.jx.catalog.map(n => (n && n.tpl ? { ...n, tpl: remapPathSafe(n.tpl, rootResolved) } : n));
    }
    if (Array.isArray(out.jx.packages)) {
      out.jx.packages = out.jx.packages.map(pk => ({
        ...pk,
        source: pk.source ? remapPathSafe(pk.source, rootResolved) : pk.source,
        dir: pk.dir ? remapPathSafe(pk.dir, rootResolved) : pk.dir,
        files: Array.isArray(pk.files) ? mapList(pk.files) : pk.files,
      }));
    }
  }
  return out;
}

/**
 * 安全导入项目交接包 (.bidpkg)
 * @param {string} zipPath
 * @param {string} targetParentDir
 * @param {object} opts
 */
function importBidPkg(zipPath, targetParentDir, opts = {}) {
  if (!zipPath || !fs.existsSync(zipPath)) throw new Error('找不到交接包文件：' + zipPath);
  if (!targetParentDir) throw new Error('缺少解压目标父目录 targetParentDir');

  const zip = new PizZip(fs.readFileSync(zipPath));

  // 1) 原子性前置安全校验：任何条目包含 ".." 或绝对路径，立即拒绝整个压缩包
  const safeFiles = [];
  for (const [rawName, entry] of Object.entries(zip.files)) {
    const norm = assertSafeArchivePath(rawName);
    if (entry.dir) continue;
    if (norm.startsWith('files/')) {
      const rel = norm.slice('files/'.length);
      if (!rel || rel.endsWith('/')) continue;
      const segs = rel.split('/');
      if (segs.some(seg => !seg || seg === '.' || seg === '..')) {
        throw new Error(`检测到不安全的交接包文件路径: ${rawName}`);
      }
      safeFiles.push({ rel, entry });
    }
  }

  const manifestEntry = zip.file('manifest.json');
  const projectEntry = zip.file('project.json');
  if (!projectEntry) throw new Error('交接包缺少 project.json，无法导入');

  const manifest = manifestEntry ? JSON.parse(manifestEntry.asText()) : {};
  const rawProject = JSON.parse(projectEntry.asText());

  const baseName = sanitizeName(
    opts.folderName ||
    manifest.originalDirName ||
    rawProject.name ||
    path.basename(zipPath, path.extname(zipPath))
  ) || 'imported-project';

  fs.mkdirSync(targetParentDir, { recursive: true });
  let extractedDir = path.join(targetParentDir, baseName);
  if (!opts.overwrite) {
    let idx = 2;
    while (fs.existsSync(extractedDir)) extractedDir = path.join(targetParentDir, `${baseName}(${idx++})`);
  }
  const rootResolved = path.resolve(extractedDir);

  // 再次验证所有目标绝对路径严格位于 rootResolved 之下
  for (const item of safeFiles) {
    const dest = path.resolve(rootResolved, item.rel);
    if (!isSameOrInside(rootResolved, dest) || dest === rootResolved) {
      throw new Error(`检测到 Zip-Slip 路径越界: ${item.rel}`);
    }
    item.dest = dest;
  }

  fs.mkdirSync(rootResolved, { recursive: true });
  let fileCount = 0;
  for (const item of safeFiles) {
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    fs.writeFileSync(item.dest, Buffer.from(item.entry.asUint8Array()));
    fileCount++;
  }

  const project = remapProjectPaths(rawProject, rootResolved);

  return {
    project,
    extractedDir: rootResolved,
    fileCount,
    manifest,
  };
}

module.exports = {
  exportBidPkg,
  importBidPkg,
  sanitizeProjectForExport,
  remapProjectPaths,
  assertSafeArchivePath,
};
