// 导出投标包（v1.7.7）：把「资格证明文件」清单里勾选的文件，按清单顺序编号命名，整理成一个文件夹 + 目录清单。纯规划函数，复制在 main.js 里做。
const path = require('path');
const safe = s => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60) || '未命名';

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

module.exports = { planPack, indexText, safe };
