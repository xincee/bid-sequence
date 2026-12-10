// 投标前自检（v1.7.2）：把「该交的东西齐不齐、过没过期」一次核完，红=会出问题 / 橙=建议处理 / 绿=没问题。
// 纯函数：输入项目 + 人员 + 月更 + 资料库条目，不读写文件。
const PS = require('./persons');
const MO = require('./monthly');

const dayDiff = (a, b) => Math.round((a - b) / 86400000);
const fmtDays = n => (n < 0 ? `已过去${-n}天` : n === 0 ? '就是今天' : `还有${n}天`);

function bidDateOf(fields) {
  for (const k of ['开标时间', '投标截止时间']) {
    const f = fields && fields[k]; const raw = typeof f === 'string' ? f : (f && (f.iso || f.value)) || '';
    const m = String(raw).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  }
  return null;
}

// project: { fields, persReq:{roles,company}, composeOrder }
// env: { persons, monthly:[月更条目], library:[资料库条目(不含人员/月更虚拟条目)], now }
function precheck(project, env) {
  const now = env.now || new Date(); const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const items = []; const add = (level, group, text) => items.push({ level, group, text });
  const bid = bidDateOf(project.fields);
  const ref = bid || today;

  // 1 时间
  if (!bid) add('orange', '时间', '没读到开标/投标截止时间，下面的“到期”都按今天算；请在「② 项目信息」里补上');
  else {
    const d = dayDiff(bid, today);
    add(d < 0 ? 'red' : d <= 3 ? 'orange' : 'green', '时间', `开标日 ${MO.ymd(bid)}，${fmtDays(d)}`);
  }

  // 2 岗位人员证件
  const R = project.persReq;
  if (!R) add('orange', '人员', '还没读取本项目的岗位/月更要求：到「⑤ 资料整合」点“重新读取”后再自检');
  else {
    const roles = (R.roles || []).filter(r => r.on !== false && (r.needs || []).length);
    if (!roles.length) add('orange', '人员', '没有勾选任何岗位的证件要求（招标文件没写，或还没读取）');
    for (const r of roles) {
      const p = (env.persons || []).find(x => x.id === r.personId);
      if (!p) { add('red', '人员', `${r.role}：还没有指派人员`); continue; }
      const a = PS.applyRole(p, r.role, r.needs, +r.months || 0);
      a.missing.forEach(m => add('red', '人员', `${r.role} ${m}`));
      let ok = 0;
      for (const id of a.ids) {
        const c = p.certs.find(x => `person:${p.id}:${x.id}` === id); const e = c && MO.parseYmd(c.expiry);
        const nm = `${r.role} ${p.name}「${c.label || c.type}${c.month ? '（' + c.month + '）' : ''}」`;
        if (e && e < ref) add('red', '人员', `${nm} 有效期至 ${c.expiry}，${bid ? '开标日前' : '今天'}已过期`);
        else if (e && dayDiff(e, ref) <= 30) add('orange', '人员', `${nm} 有效期至 ${c.expiry}，开标后30天内到期`);
        else ok++;
      }
      if (ok && !a.missing.length) add('green', '人员', `${r.role} ${p.name}：${ok}份证件齐全、在有效期内`);
    }
  }

  // 2b 同期多项目占用
  if (R && env.projects) {
    const OC = require('./occupancy'); const names = Object.fromEntries((env.persons || []).map(p => [p.id, p.name]));
    for (const c of OC.conflictsFor(project.id, env.projects, now)) {
      const who = `${names[c.personId] || '该人员'}（本项目${c.role}）`;
      add(c.level, '占用', c.sameDay ? `${who} 与「${c.other}」（${c.otherRole}）同一天开标（${c.otherBid}）` : `${who} 同时还在「${c.other}」（${c.otherRole}）在投${c.otherBid ? '，开标 ' + c.otherBid : ''}`);
    }
  }

  // 3 公司月更文件（招标文件要求的）
  if (R) for (const c of (R.company || []).filter(x => x.on !== false)) {
    const m = (env.monthly || []).find(x => x.id === c.monthlyId);
    if (!m) { add('red', '公司', `「${c.key}」：月更清单里没有对应项，到「到期与月更」新增并上传`); continue; }
    const l = MO.latest(m, 0, now);
    if (!l) { add('red', '公司', `「${m.name}」：还没上传过`); continue; }
    const win = (+c.months || 0) * 31;
    if (win && l.ageDays > win) add('red', '公司', `「${m.name}」最新一份是 ${l.date}，超过招标文件要求的近${c.months}个月，请重新查询/开具`);
    else if (l.ageDays > 25 && !win) add('orange', '公司', `「${m.name}」最新一份是 ${l.date}（${l.ageDays}天前），月更项建议投标前重新查一次`);
    else add('green', '公司', `「${m.name}」最新一份 ${l.date}`);
  }

  // 4 资料库里带有效期的公司证照
  const lib = (env.library || []).filter(i => i.expiry && !i.virtual);
  let libOk = 0;
  for (const i of lib) {
    const e = MO.parseYmd(i.expiry); if (!e) continue;
    if (e < ref) add('red', '证照', `「${i.name}」有效期至 ${i.expiry}，${bid ? '开标日前' : '今天'}已过期`);
    else if (dayDiff(e, ref) <= 30) add('orange', '证照', `「${i.name}」有效期至 ${i.expiry}，开标后30天内到期`);
    else libOk++;
  }
  if (libOk) add('green', '证照', `资料库里 ${libOk} 份带有效期的证照都在有效期内`);

  // 5 资格证明文件清单
  const sel = (project.composeOrder || []).filter(o => o.selected);
  if (!sel.length) add('orange', '资格证明', '「⑤ 资料整合」里还没勾选要交的资格证明文件');
  else add('green', '资格证明', `已勾选 ${sel.length} 份资格证明文件`);

  // 5b 业绩
  if (project.sections) {
    const AC = require('./achievements');
    const lines = [...(project.sections['资格要求'] || []), ...(project.sections['业绩/人员/证书要求'] || []), ...(project.sections['评分办法'] || []), ...(project.sections['★实质性/否决条款'] || [])];
    const req = AC.parseAchReq(lines);
    if (req) {
      const m = AC.matchAch(env.achievements || [], req, bid);
      const cond = [req.years ? `近${req.years}年` : '', req.minAmount ? `单项不少于${req.minAmount / 1e4}万元` : '', `${req.count}项`].filter(Boolean).join('、');
      if (m.solid >= req.count) add('green', '业绩', `招标文件要求业绩（${cond}），业绩库里有 ${m.solid} 项符合，够用`);
      else add('red', '业绩', `招标文件要求业绩（${cond}），业绩库里只有 ${m.solid} 项符合，还差 ${req.count - m.solid} 项`);
      m.matched.filter(x => x.flags.length).forEach(x => add('orange', '业绩', `「${x.name}」：${x.flags.join('；')}`));
    }
  }

  // 5c 报价复核
  if (project.bid) {
    const pc = project.priceCheck || {}; const f = project.fields && project.fields['最高限价'];
    const res = require('./pricecheck').priceCheck({ total: project.bid.投标报价, upper: pc.upper, capText: typeof f === 'string' ? f : (f && f.value) || '', itemsText: pc.items });
    for (const r of res) if (r.level === 'red' && !/超过最高限价/.test(r.text)) add('red', '报价', r.text);
    if (!pc.upper && !pc.items) add('orange', '报价', '还没做报价复核（大小写/分项合计），到下面「报价复核」填写后核对');
    else if (!res.some(r => r.level === 'red')) add('green', '报价', '报价复核无硬伤');
  }

  // 6 废标风险（报价超限价等自动核 + 否决条款未逐条确认）
  if (project.sections || project.bid) {
    const D = require('./disqualify').disqualifyCheck(project);
    for (const a of D.auto) if (a.level === 'red') add('red', '废标风险', a.text);
    if (D.items.length) add(D.pending ? 'orange' : 'green', '废标风险', D.pending ? `招标文件里 ${D.items.length} 条否决/实质性条款，还有 ${D.pending} 条没逐条确认（在下面「废标风险检查」里勾）` : `${D.items.length} 条否决/实质性条款已逐条确认`);
  }

  const count = l => items.filter(i => i.level === l).length;
  return { bidDate: bid ? MO.ymd(bid) : '', items, red: count('red'), orange: count('orange'), green: count('green') };
}

module.exports = { precheck, bidDateOf };
