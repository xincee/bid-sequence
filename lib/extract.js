// 招标文件核心要求提取（规则版，离线可用）
// 输出：fields（项目字段）、sections（要求分类条目）、changes（澄清变更）

const FIELD_DEFS = [
  { key: '项目名称', labels: ['招标项目名称', '采购项目名称', '项目名称', '工程名称', '标的名称'] },
  { key: '项目编号', labels: ['招标项目编号', '采购项目编号', '项目编号', '招标编号', '采购编号', '项目代码', '招标文件编号'] },
  { key: '标段', labels: ['标段（包）名称', '标段名称', '标段编号', '包号', '标段', '采购包'] },
  { key: '招标人', labels: ['招标人名称', '招标人', '采购人名称', '采购人', '建设单位', '业主单位'] },
  { key: '招标代理', labels: ['招标代理机构名称', '招标代理机构', '采购代理机构名称', '采购代理机构', '代理机构'] },
  { key: '项目地点', labels: ['建设地点', '项目地点', '实施地点', '服务地点', '交货地点'] },
  { key: '最高限价', labels: ['最高投标限价', '招标控制价', '最高限价', '控制价', '采购预算金额', '预算金额', '项目预算', '采购预算', '投资估算'] },
  { key: '投标保证金', labels: ['投标保证金的金额', '投标保证金金额', '投标保证金', '保证金金额', '保证金'] },
  { key: '工期', labels: ['计划工期', '工期要求', '工期', '服务期限', '服务期', '交货期', '供货期', '合同履行期限'] },
  { key: '质量标准', labels: ['质量要求', '质量标准'] },
  { key: '投标截止时间', labels: ['投标文件递交截止时间', '投标截止时间', '递交截止时间', '响应文件提交截止时间', '提交投标文件截止时间', '截止时间'] },
  { key: '开标时间', labels: ['开标时间', '开启时间', '开标日期'] },
  { key: '开标地点', labels: ['开标地点', '开启地点', '递交地点'] },
  { key: '资金来源', labels: ['资金来源'] },
  { key: '招标人联系人', labels: ['联 系 人', '联系人'] },
  { key: '招标人电话', labels: ['联系电话', '电 话', '电话'] },
];

const ALL_LABELS = FIELD_DEFS.flatMap(f => f.labels).sort((a, b) => b.length - a.length);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LABEL_SPLIT = new RegExp('\\s(?:' + ALL_LABELS.map(esc).join('|') + ')\\s*[:：]');

function normLines(text) {
  return text.split('\n').map(l => l.replace(/[ \t ]+/g, ' ').trim()).filter(Boolean);
}

function cleanValue(v) {
  v = v.replace(LABEL_SPLIT, m => '\u0000' + m).split('\u0000')[0];
  v = v.replace(/^[\s:：]+/, '').replace(/[；;。，,\s]+$/, '').replace(/\s*[（(](盖?章|盖单位章|公章)[)）]\s*$/, '').trim();
  if (v.length > 120) v = v.slice(0, 120) + '…';
  return v;
}

function isPlaceholderValue(v) {
  // 「最高投标限价：元。」「______元」这种只剩单位的空格也算没填（2026-11-26 审计：原先把「元」当成限价值）
  return !v || /^[_\-—\s.…]+$/.test(v) || /^[_\-—\s.…＿]*(元|万元|日历天|天|%|％)[。.]?$/.test(v) || /^(见|详见|按).{0,12}$/.test(v) && v.length < 6;
}

const isPointer = v => /^(见|详见|按|同)/.test(v) && /条款|附件|文件|章|节|规定|表/.test(v);

function findField(lines, def) {
  const cands = [];
  for (const label of def.labels) {
    const L = esc(label).replace(/ /g, '\\s*');
    const reColon = new RegExp('(?:^|[\\s、.．）)\\d])' + L + '\\s*(?:的金额|金额)?\\s*(?:修改为|变更为|调整为|更正为|改为|为)?\\s*[:：]\\s*(.*)$');
    const reNum = new RegExp('^\\d+(?:\\.\\d+)+\\s*' + L + '(?:\\s+(.*))?$');
    for (let i = 0; i < lines.length; i++) {
      let m = lines[i].match(reColon) || (lines[i].startsWith(label) ? lines[i].slice(label.length).match(/^\s*(?:的金额|金额)?\s*(?:修改为|变更为|调整为|更正为|改为|为)?\s*[:：]\s*(.*)$/) : null);
      if (!m) m = lines[i].match(reNum);
      if (!m) continue;
      let v = cleanValue(m[1] || '');
      if (!v && lines[i + 1] && lines[i + 1].length < 80 && !/^\d+(\.\d+)+/.test(lines[i + 1])) v = cleanValue(lines[i + 1].replace(/^[^:：]{1,12}[:：]\s*/, ''));
      if (/。/.test(v) && v.split('。')[0].trim()) v = v.split('。')[0].trim();
      if (isPlaceholderValue(v)) continue;
      cands.push({ value: v, line: lines[i] });
      if (!isPointer(v)) return cands[cands.length - 1];
      if (cands.length > 12) break;
    }
  }
  return cands[0] || null;
}

// 日期解析：2026年11月12日9时30分 / 2026-11-12 09:30 / 2026.11.12
function parseDate(s) {
  if (!s) return null;
  const t = s.replace(/\s/g, '');
  let m = t.match(/(20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?(?:[^\d]{0,6}?(\d{1,2})\s*[:：时点](?:\s*(\d{1,2}))?)?/);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  let hour = h ? parseInt(h, 10) : 9;
  if (h && /下午|晚上/.test(t) && hour < 12) hour += 12;
  const dt = new Date(+y, +mo - 1, +d, hour, mi ? parseInt(mi, 10) : 0);
  if (isNaN(dt)) return null;
  return dt;
}

function fmtDate(dt) {
  if (!dt) return '';
  const p = n => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

const HEADING = /^(第[一二三四五六七八九十百]+[章节部分篇]|[一二三四五六七八九十]+[、.．]|\d+[、．]|\(\s*[一二三四五六七八九十]+\s*\)|（[一二三四五六七八九十]+）)/;

function sectionAfter(lines, headRe, maxLines = 40) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!headRe.test(lines[i]) || lines[i].length > 40) continue;
    // 跳过目录行（带页码的）
    if (/[.…·]{3,}\s*\d+$/.test(lines[i])) continue;
    const startHeading = (lines[i].match(HEADING) || [''])[0];
    for (let j = i + 1; j < lines.length && out.length < maxLines; j++) {
      const l = lines[j];
      if (j > i + 1 && HEADING.test(l) && l.length < 40 && sameLevel(startHeading, l)) break;
      if (/^第[一二三四五六七八九十百]+章/.test(l)) break;
      out.push(l);
    }
    if (out.length >= 3) return out;
    out.length = 0;
  }
  return out;
}

function sameLevel(a, line) {
  const b = (line.match(HEADING) || [''])[0];
  const kind = h => /^第/.test(h) ? 1 : /^[一二三四五六七八九十]+[、.．]/.test(h) ? 2 : /^[(（]/.test(h) ? 3 : /^\d/.test(h) ? 4 : 0;
  return kind(a) !== 0 && kind(a) >= kind(b) && kind(b) !== 0;
}

// PDF 折行合并：长行且不以标点结尾、下一行不是新条目 → 拼成一句
function mergeWrapped(lines) {
  const out = [];
  const startsNew = l => HEADING.test(l) || /^(\d+(\.\d+)*|[（(]\d+[)）]|[①-⑳]|[★▲☑□■●•·-])/.test(l);
  for (const l of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.length >= 22 && !/[。；;：:！？!?）)」”]$/.test(prev) && !startsNew(l) && prev.length < 600) out[out.length - 1] = prev + l;
    else out.push(l);
  }
  return out;
}

function uniq(arr) {
  const seen = new Set(); const out = [];
  for (const x of arr) { const k = x.replace(/\s/g, ''); if (k && !seen.has(k)) { seen.add(k); out.push(x); } }
  return out;
}

function grepLines(lines, re, max = 80, filter) {
  const out = [];
  for (const l of lines) {
    if (re.test(l) && (!filter || filter(l))) { out.push(l.length > 300 ? l.slice(0, 300) + '…' : l); if (out.length >= max) break; }
  }
  return uniq(out);
}

function extractRequirements(text) {
  let lines = normLines(text);
  const fields = {};
  for (const def of FIELD_DEFS) {
    const r = findField(lines, def);
    if (r) fields[def.key] = { value: r.value, source: r.line };
  }
  // 最高限价：专用条款里常留空（「最高投标限价：元。」），真正数字写在补充条款（「本工程招标控制价为 1121.203945万元」）
  if (!fields['最高限价'] || !/\d/.test(fields['最高限价'].value)) {
    const re = /(最高投标限价|招标控制价|最高限价|控制价)(?:总价)?\s*(?:为|是)?\s*[:：]?\s*(?:人民币)?\s*[¥￥]?\s*(\d[\d,，]*(?:\.\d+)?)\s*(万元|元)/;
    for (const l of lines) { const m = l.match(re); if (m && !/(以上|以下|含）|含\))/.test(l.slice(m.index + m[0].length, m.index + m[0].length + 6))) { fields['最高限价'] = { value: m[2].replace(/[,，]/g, '') + ' ' + m[3], source: l }; break; } }
  }
  // 时间统一格式化
  for (const k of ['投标截止时间', '开标时间']) {
    if (fields[k]) {
      const dt = parseDate(fields[k].value);
      if (dt) fields[k].iso = fmtDate(dt);
    }
  }
  // 开标时间缺失时：通常与截止时间相同
  if (!fields['开标时间'] && fields['投标截止时间']) {
    fields['开标时间'] = { ...fields['投标截止时间'], inferred: true };
  }
  if (!fields['投标截止时间'] || !fields['投标截止时间'].iso) {
    const l = lines.find(x => /(截止|开标).{0,20}20\d{2}\s*年/.test(x));
    if (l) { const dt = parseDate(l); if (dt) fields['投标截止时间'] = { value: fmtDate(dt), iso: fmtDate(dt), source: l }; }
  }

  const notTOC = l => !/[.…·]{4,}\s*\d+$/.test(l);
  const fieldLines = lines;
  void fieldLines;
  lines = mergeWrapped(lines);
  const sections = {
    '资格要求': uniq(sectionAfter(lines, /(投标人|供应商|申请人|投标申请人)的?资格(要求|条件)|资格要求|合格投标人|资格审查条件/)),
    '★实质性/否决条款': grepLines(lines, /[★▲]|否决(其)?投标|投标(无效|将被否决)|按无效(投标|响应)处理|废标|不予受理|拒收|实质性(要求|响应|条款)/, 120, notTOC),
    '评分办法': uniq(sectionAfter(lines, /评分(标准|办法|细则|因素)|评标(办法|标准)|综合评分/, 80).filter(l => /分/.test(l))),
    '投标文件组成': uniq(sectionAfter(lines, /投标文件(的)?(组成|构成|内容)|响应文件(的)?(组成|构成)/, 40)),
    '递交与密封要求': grepLines(lines, /正本|副本|密封|封套|盖章|签字|签章|电子投标|CA锁|CA证书|加密|上传|U盘|递交方式/, 40, notTOC),
    '业绩/人员/证书要求': grepLines(lines, /业绩|项目经理|项目负责人|建造师|安全生产考核|社保|资质证书|ISO|信用中国|失信|行贿|财务报表|审计报告|纳税/, 60, notTOC),
  };
  const missing = FIELD_DEFS.map(f => f.key).filter(k => !fields[k] && !['招标人联系人', '招标人电话', '资金来源', '标段', '项目地点', '招标代理', '质量标准'].includes(k));
  return { fields, sections, missing, lineCount: lines.length };
}

const CLAR_SECTION_MATCHERS = [
  ['资格要求', /资格|营业执照|资质|安全生产许可|信用|联合体|独立法人/],
  ['★实质性/否决条款', /[★▲]|否决(其)?投标|投标(无效|将被否决)|按无效(投标|响应)处理|废标|不予受理|拒收|实质性(要求|响应|条款)/],
  ['评分办法', /评分|评标办法|评标标准|分值|得分|加分|扣分|综合评分/],
  ['投标文件组成', /投标文件.{0,8}(?:组成|构成|内容|目录)|响应文件.{0,8}(?:组成|构成|内容)/],
  ['递交与密封要求', /正本|副本|密封|封套|盖章|签字|签章|电子投标|CA锁|CA证书|加密|上传|U盘|递交(?:方式|地点|要求)/],
  ['业绩/人员/证书要求', /业绩|项目经理|项目负责人|建造师|技术负责人|安全员|施工员|质量员|社保|公积金|证书|职称/],
];

function appendSectionClar(sections, secName, lineText) {
  const clean = String(lineText || '').replace(/^【澄清变动】\s*/, '').trim();
  if (!clean) return;
  const list = sections[secName] = sections[secName] || [];
  const normKey = clean.replace(/\s/g, '');
  if (list.some(x => String(x).replace(/^【澄清变动】\s*/, '').replace(/\s/g, '') === normKey)) return;
  list.push('【澄清变动】' + (clean.length > 300 ? clean.slice(0, 300) + '…' : clean));
}

function mergeClarText(baseText, clarTexts) {
  const base = String(baseText || '');
  const rawList = Array.isArray(clarTexts) ? clarTexts : (clarTexts ? [clarTexts] : []);
  const items = rawList
    .map((c, idx) => (typeof c === 'string' ? { name: `澄清${idx + 1}`, text: c } : c))
    .filter(c => c && c.text && String(c.text).trim());
  if (!items.length) return base;
  const clarPart = items.slice().reverse().map(c => `【澄清变动：${c.name || '澄清文件'}】\n${String(c.text).trim()}`).join('\n\n');
  return base.trim() ? `${clarPart}\n\n【原招标文件】\n${base}` : clarPart;
}

// 澄清/补遗：覆盖字段 + 更新对应条款分类 + 列出变更条目
function applyClarifications(base, clarTexts) {
  const result = JSON.parse(JSON.stringify(base || {}));
  result.fields = result.fields || {};
  result.sections = result.sections || {};
  result.changes = [];
  const rawList = Array.isArray(clarTexts) ? clarTexts : (clarTexts ? [clarTexts] : []);
  const list = rawList.map((c, idx) => (typeof c === 'string' ? { name: `澄清${idx + 1}`, text: c } : c)).filter(c => c && c.text);
  const explicitTimeUpdated = new Set();

  for (const c of list) {
    const lines = mergeWrapped(normLines(c.text));
    const isNote = /说明|补充|澄清|答疑|补遗|更正/.test(c.name || '');
    const ex = extractRequirements(c.text);
    for (const [k, v] of Object.entries(ex.fields)) {
      if (v.inferred) continue;
      // 只认明确出现“修改/变更/延期/调整”或时间类字段
      const changed = /修改|变更|更正|调整|延期|推迟|延长|改为/.test(v.source) || ['投标截止时间', '开标时间', '开标地点', '最高限价', '投标保证金', '工期'].includes(k);
      if (!changed) continue;
      const old = result.fields[k] ? (result.fields[k].iso || result.fields[k].value) : '';
      const nv = v.iso || v.value;
      if (old.replace(/\s/g, '') === nv.replace(/\s/g, '')) continue;
      result.fields[k] = { ...v, clarified: true, from: c.name, old };
    }
    // 普通澄清也同步更新/追加到对应 sections，标记【澄清变动】
    for (const [secName, arr] of Object.entries(ex.sections || {})) {
      for (const line of arr) appendSectionClar(result.sections, secName, line);
    }
    // 句式：“原……现修改为……” / “……变更为……”
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const isChangeSentence = /(修改|变更|更正|调整|改)为|延期至|推迟至|延长至|顺延至|现为|原为|原招标文件|删除|增加|重新上传|以本处为准/.test(l) || (isNote && /^\d+[、.．]/.test(l));
      if (isChangeSentence && l.length > 6) {
        result.changes.push({ from: c.name, text: l.length > 400 ? l.slice(0, 400) + '…' : l });
        for (const [secName, re] of CLAR_SECTION_MATCHERS) {
          if (re.test(l)) appendSectionClar(result.sections, secName, l);
        }
      }
    }
    // 澄清里的所有截止/开标/保证金时间修改（逐句逐子句独立解析，不再只抓第一行）
    const TIME_VERB = /(?:延期至|推迟至|延长至|顺延至|修改为|变更为|调整为|更正为|改为|现为|调整到|延期到|推迟到|至)/g;
    const DATE_PAT = /(20\d{2}\s*[年\-\/.]\s*\d{1,2}\s*[月\-\/.]\s*\d{1,2}\s*日?(?:\s*(?:上午|下午|晚上)?\s*\d{1,2}\s*[:：时点]\s*\d{0,2}\s*分?)?)/g;
    for (const timeLine of lines) {
      const majorClauses = timeLine.split(/[；;。]/).map(s => s.trim()).filter(Boolean);
      for (const mc of majorClauses) {
        const subClauses = mc.split(/[,，]\s*(?=(?:原)?(?:投标(?:文件)?(?:递交)?截止|递交截止|响应文件(?:提交)?截止|开标|开启|(?:投标)?保证金))/).map(s => s.trim()).filter(Boolean);
        for (const clause of subClauses) {
          if (!/(?:截止|开标|开启|保证金)/.test(clause)) continue;
          if (!/(?:修改|变更|更正|调整|延期|推迟|延长|顺延|改为|现为)/.test(clause)) continue;
          const km = [...clause.matchAll(TIME_VERB)];
          let pick = null;
          if (km.length) {
            const tail = clause.slice(km[km.length - 1].index);
            const dm = tail.match(DATE_PAT);
            if (dm && dm.length) pick = dm[0];
          }
          if (!pick) {
            const all = [...clause.matchAll(DATE_PAT)].map(m => m[1]);
            if (all.length) pick = all[all.length - 1];
          }
          const dt = parseDate(pick);
          if (!dt) continue;
          const iso = fmtDate(dt);
          const hasDeposit = /保证金/.test(clause) && /截止|到账/.test(clause);
          const hasBid = /(?:投标(?:文件)?(?:递交)?|响应文件(?:提交)?|递交)截止|投标截止时间/.test(clause) || (!hasDeposit && /截止时间/.test(clause) && !/报名|提疑|质疑|异议|下载/.test(clause));
          const hasOpen = /开标时间|开标日期|开启时间/.test(clause) || (/开标/.test(clause) && !hasDeposit && !/开标地点|开标室|开标方式/.test(clause));
          const targets = [];
          if (hasDeposit) targets.push('保证金截止');
          if (hasBid) targets.push('投标截止时间');
          if (hasOpen) targets.push('开标时间');
          for (const k of targets) {
            const origBase = base && base.fields && base.fields[k];
            const old = origBase ? (origBase.iso || origBase.value || '') : (result.fields[k] ? (result.fields[k].iso || result.fields[k].value || '') : '');
            result.fields[k] = { value: iso, iso, source: clause, clarified: true, from: c.name, old };
            explicitTimeUpdated.add(k);
          }
        }
      }
    }
  }
  if (result.fields['开标时间'] && result.fields['开标时间'].inferred && result.fields['投标截止时间'] && result.fields['投标截止时间'].clarified && !explicitTimeUpdated.has('开标时间')) {
    result.fields['开标时间'] = { ...result.fields['投标截止时间'], inferred: true };
  }
  result.changes = result.changes.filter((x, i, a) => a.findIndex(y => y.text === x.text) === i).slice(0, 100);
  return result;
}

// ---- 要点速览：赔偿、担保、有效期、答辩、承诺清单（短句） ----
function shortPct(s) { return String(s || '').replace(/\s+/g, '').replace(/％/g, '%').replace(/[；;。，,]+$/, ''); }
function checkedNear(lines, i, n) {
  const out = [];
  for (let j = i; j < Math.min(lines.length, i + n); j++) {
    if (!/^☑/.test(lines[j])) continue;
    // PDF 里重复的半句（「赔偿费限额为合同价格的赔偿费限额为合同价格的」）只留一份；数字掉到下一行（「2%」）时接回来
    let s = lines[j].replace(/^☑\s*/, '').replace(/^(.{4,}?)\1/, '$1');
    const nx = String(lines[j + 1] || '').trim();
    if (!/\d/.test(s) && /^\d+(?:\.\d+)?\s*[%％‰]?\s*元?$/.test(nx)) s += nx;
    out.push(s);
  }
  return out;
}
function extractExtras(text) {
  const lines = normLines(text);
  const f = {}; const src = {};
  // 工期延误赔偿（专用条款里的勾选项）
  for (let i = 0; i < lines.length; i++) {
    if (!/工期延误赔偿费|延误工期赔偿费|工期延误的赔偿/.test(lines[i]) || /金额\s*元\/日历天\s*$|限额\s*$/.test(lines[i])) continue;
    const ck = checkedNear(lines, i + 1, 8);
    for (const c of ck) {
      if (/限额/.test(c) && !f['赔偿限额']) src['赔偿限额'] = c, f['赔偿限额'] = shortPct(c.replace(/^.*?限额(为)?/, '')).replace(/\/元$/, '') || shortPct(c);
      else if (/赔偿(金额|费)/.test(c) && !f['延误赔偿']) src['延误赔偿'] = c, f['延误赔偿'] = shortPct(c.replace(/^.*?赔偿(金额|费)(为)?/, '')).replace(/元\/日历天/, '/天');
    }
    if (f['赔偿限额'] || f['延误赔偿']) break;
    if (/^\d+(\.\d+)+\s*(工期延误赔偿费|工期延误的赔偿)\s*$/.test(lines[i])) {
      const opts = lines.slice(i + 1, i + 5).filter(l => /^□.*赔偿/.test(l));
      if (opts.length) {
        // 「□赔偿金额/元/日历天」是招标文件写了「/」（不设此项），和没勾选的空白要分开说（2026-11-26）
        const body = l => l.replace(/元\s*[\/／]\s*日历天/g, '元');
        const amt = opts.filter(l => !/限额/.test(l)); const use = amt.length ? amt : opts; // 只看「赔偿金额」这一行（限额另算）
        const slash = use.some(l => /[\/／]/.test(body(l))) && !use.some(l => /\d/.test(body(l)));
        f['延误赔偿'] = slash ? '不设（招标文件写“/”）' : '未约定（未勾选）'; src['延误赔偿'] = opts[0]; break;
      }
    }
  }
  // 提前竣工奖 / 优质工程奖（只在有勾选时）
  for (let i = 0; i < lines.length; i++) {
    if (/实际施工工期提前|提前竣工/.test(lines[i]) && !f['提前竣工奖']) { const ck = checkedNear(lines, i, 6).filter(c => !/\/\s*(元|％|%)?$/.test(c)); if (ck.length) f['提前竣工奖'] = shortPct(ck.join('；')); }
    if (/达到优质|优良\)?工程的?\s*奖励/.test(lines[i]) && !f['优质工程奖']) { const ck = checkedNear(lines, i, 6).filter(c => !/\/\s*(元|％|%)?/.test(c)); if (ck.length) f['优质工程奖'] = shortPct(ck.join('；')); }
  }
  // 履约担保
  // 打勾的优先；兜底只认没有□（非选项）且带数字的句子——原先会把没勾选的「□…履约保证金额为合同价款 %」读成「合同价款%」，或在招标人勾了「其他要求」时读到没勾的那一行的数字（2026-11-26）
  const ly = lines.find(l => /^☑.*履约保证金额?为/.test(l)) || lines.find(l => !/^□/.test(l) && /履约保证金额?为[^/／；;。]{0,12}\d/.test(l));
  if (ly) { const m = ly.match(/履约保证金额?为\s*([^；;。，,]{2,30})/); if (m) { f['履约担保'] = shortPct(m[1]); src['履约担保'] = ly; } }
  // 投标有效期
  for (let i = 0; i < lines.length; i++) {
    if (/投标有效期/.test(lines[i]) && !/见|撤销|内/.test(lines[i].replace(/^.*投标有效期/, ''))) {
      const v = (lines[i].replace(/^.*投标有效期\s*[:：]?/, '') || lines[i + 1] || '').trim();
      const m = v.match(/^(\d+\s*(日历天|天|日))/); if (m) { f['投标有效期'] = m[1].replace(/\s/g, ''); break; }
    }
  }
  // 保证金到账截止时间（相对截止时间的写法也算出来，截止时间由调用方给）
  {
    const flat = mergeWrapped(lines);
    // 「到账时间：2026 年 11 月25 目 17：30 分前」这种紧跟具体日期的优先（PDF 里「日」偶尔印成「目」）
    const DT = /(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日目]\s*(\d{1,2})?\s*[时:：点]?\s*(\d{1,2})?/;
    const near = x => { const k = x.search(/到账(截止)?时间/); return k >= 0 && DT.test(x.slice(k, k + 24)); };
    const l = flat.find(x => near(x) && /保证金|到账时间\s*[:：为]/.test(x)) || flat.find(x => /到账(截止)?时间\s*[:：为]/.test(x) && /保证金|到账/.test(x)) || flat.find(x => /保证金.{0,20}到账时间.{0,6}(为|须|应)/.test(x) && /截止时间前|前\s*\d|\d{4}\s*年/.test(x));
    if (l) {
      // 只看「到账时间」这一句（到句号/分号为止），后面「注：从2026年5月9日起暂停使用某银行账户」之类的日期不算
      const seg = l.slice(l.search(/到账(截止)?时间/)).slice(0, 80).split(/[。；;]|注\s*[:：]/)[0];
      const abs = seg.match(DT);
      const rel = seg.match(/截止时间前\s*([一二两三四五六七\d]+)\s*(?:个)?(?:天|日|工作日)\s*(?:的)?\s*(\d{1,2})\s*[时:：点]\s*(\d{1,2})?/);
      const same = /截止时间前到账|截止时间之前到账|同投标截止时间/.test(seg);
      if (abs) f['保证金截止'] = { abs: `${abs[1]}-${String(abs[2]).padStart(2, '0')}-${String(abs[3]).padStart(2, '0')} ${String(abs[4] || '17').padStart(2, '0')}:${String(abs[5] || '00').padStart(2, '0')}` };
      else if (rel) { const cn = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7 }; f['保证金截止'] = { relDays: cn[rel[1]] || +rel[1], hour: +rel[2], min: +(rel[3] || 0), workday: /工作日/.test(seg) }; }
      else if (same) f['保证金截止'] = { same: true };
      if (f['保证金截止']) src['保证金截止'] = seg.replace(/\s+/g, '');
    }
  }
  // 项目负责人答辩
  for (let i = 0; i < lines.length; i++) if (/是否组织项目负责人答辩/.test(lines[i])) {
    const ck = checkedNear(lines, i, 4); if (ck.length) f['项目负责人答辩'] = /^是/.test(ck[0]) ? '要答辩' : '不答辩'; break;
  }
  // 承诺清单
  const set = new Map();
  const addC = (name, note) => {
    name = name.replace(/^吉安市落实\s*[“"]?吉薪即付[”"]?\s*/, '').replace(/^《|》$/g, '').replace(/\s/g, '').trim();
    if (name.length < 3 || name.length > 40) return;
    const key = name.replace(/[和及+、]/g, '');
    if (![...set.keys()].some(k => k.includes(key) || key.includes(k))) set.set(key, name + (note ? '（' + note + '）' : ''));
  };
  const flat = mergeWrapped(lines).join('\n');
  for (const m of flat.matchAll(/《([^《》]{2,50}?(?:承诺函|承诺书|承诺))》/g)) addC(m[1]);
  if (/响应性承诺/.test(flat)) addC('响应性承诺');
  if (/免缴投标保证金承诺函/.test(flat)) addC('免缴投标保证金承诺函', '免缴时');
  // 「相关投标承诺」①②③④
  const ri = flat.indexOf('相关投标承诺');
  if (ri >= 0) {
    const seg = flat.slice(ri, ri + 900);
    const items = [];
    if (/限制在本地区投标/.test(seg)) items.push('未被限制投标');
    if (/重大工程质量问题/.test(seg)) items.push('36个月无重大质量问题');
    if (/严重失信|失信被执行人/.test(seg)) items.push('未失信');
    if (/破产|责令停业/.test(seg)) items.push('未停业破产');
    if (items.length) set.set('资审承诺', '资审承诺书：' + items.join('/'));
  }
  if (/投标承诺书/.test(flat)) addC('投标承诺书');
  if (/材料（设备）报价承诺书|材料\(设备\)报价承诺书/.test(flat)) addC('材料（设备）报价承诺书', '材料低于下限时');
  if (/建造师.{0,6}锁定承诺/.test(flat)) addC('建造师无其他项目锁定承诺函');
  return { fields: f, sources: src, commitments: [...set.values()] };
}

// 特殊要求：短标签列表（房产税、流水、个税、公积金…）
const SPECIAL = [
  { label: '办公场所房产税完税证明', re: /房产税/ },
  { label: '办公场所证明（房产证/租赁合同）', re: /(经营|办公)场所.{0,40}(不动产权|房产证|租赁合同)|(不动产权|房产证).{0,20}(租赁合同)/ },
  { label: '工资流水', re: /工资(银行)?流水|代发工资/, months: true },
  { label: '个税纳税记录', re: /个人所得税纳税记录|个税(纳税)?记录|个税工资证明|个人所得税/, months: true },
  { label: '公积金', re: /公积金/, extra: t => /补缴.{0,6}不予?认可/.test(t) ? '补缴不认可' : '' },
  { label: '社保证明', re: /社保证明|社会保险.{0,6}证明|缴纳社保/, months: true },
  { label: '劳动合同', re: /劳动合同/, not: /若|如.{0,10}不一致|委托代理人|授权委托|身份证、劳动合同/ },
  { label: '住建云登记/截图', re: /江西住建云/ },
  { label: '信用中国信用报告', re: /信用信息报告|公共信用信息报告/, extra: t => (t.match(/(开标|截止)[^。]{0,12}前\s*(\d+)\s*日内/) || [])[2] ? `开标前${t.match(/(开标|截止)[^。]{0,12}前\s*(\d+)\s*日内/)[2]}日内` : '' },
  { label: '项目负责人答辩', re: /☑\s*是[，,]?\s*项目负责人答辩|组织拟派项目负责人答辩|需现场答辩/ },
  { label: '造价师签字盖章', re: /造价工程师.{0,20}(签字|执业专用章|执业印章)/ },
  { label: '类似工程业绩', re: /具有.{0,30}类似工程业绩|类似工程业绩要求\s*[:：]|完成过.{0,30}(类似|业绩)/, not: /不要求|☑\s*无|可要求投标人|要求\s*[:：]\s*(无|\/)?\s*$/ },
  { label: '不接受联合体', re: /不接受联合体|☑\s*不接受/ },
  { label: '近36个月无重大质量问题承诺', re: /36\s*个月内.{0,30}重大工程质量问题/ },
  { label: '安全生产考核证（B/C证）', re: /安全生产考核合格证书|[BC]\s*类安全生产考核/ },
  { label: '财务报表/审计报告', re: /财务报表|审计报告|财务状况表/ },
];
function extractSpecial(text) {
  const flat = mergeWrapped(normLines(text));
  const out = [];
  for (const sp of SPECIAL) {
    const cands = flat.filter(l => sp.re.test(l) && !(sp.not && sp.not.test(l)));
    if (!cands.length) continue;
    const line = (sp.months && cands.find(l => /近\s*\d+\s*个月|连续\s*(?:近\s*)?\d+\s*个月/.test(l))) || cands[0];
    let label = sp.label;
    if (sp.months) { const m = line.match(/近\s*(\d+)\s*个月|连续\s*(?:近\s*)?(\d+)\s*个月/); if (m) label = `近${m[1] || m[2]}个月` + label.replace(/^近\d+个月/, ''); }
    if (sp.extra) { const e = sp.extra(line); if (e) label += `（${e}）`; }
    out.push({ label, src: line.slice(0, 120) });
  }
  return out;
}

module.exports = { extractSpecial, extractExtras, extractRequirements, applyClarifications, mergeClarText, parseDate, fmtDate, FIELD_DEFS };
