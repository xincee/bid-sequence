// 每月更新文件清单 + 到期看板的纯函数（2026-12-10 深化第1期）
// 注意：信用查询类截图必须由人在官网实际查询后截取，这里只做提醒/归档/取用最新版，不生成、不改动截图。
const fs = require('fs');
const path = require('path');
const { parseCnDateIso } = require('./workspace');

const DEFAULT_MONTHLY = [
  { id: 'm-creditchina', name: '信用中国查询截图', period: 'month', url: 'https://www.creditchina.gov.cn/', lastDate: '', note: '' },
  { id: 'm-shixin', name: '失信被执行人查询（中国执行信息公开网）', period: 'month', url: 'https://zxgk.court.gov.cn/shixin/', lastDate: '', note: '' },
  { id: 'm-tax', name: '重大税收违法失信主体查询', period: 'month', url: '', lastDate: '', note: '' },
  { id: 'm-ccgp', name: '政府采购严重违法失信行为记录（中国政府采购网）', period: 'month', url: 'http://www.ccgp.gov.cn/', lastDate: '', note: '' },
  { id: 'm-wenshu', name: '裁判文书查询', period: 'month', url: 'https://wenshu.court.gov.cn/', lastDate: '', note: '' },
  { id: 'm-bribe', name: '行贿犯罪档案查询告知函', period: 'month', url: '', lastDate: '', note: '' },
  { id: 'm-taxpaid', name: '纳税证明', period: 'month', url: '', lastDate: '', note: '' },
  { id: 'm-social', name: '社保缴纳证明', period: 'month', url: '', lastDate: '', note: '' },
  { id: 'm-fund', name: '住房公积金缴存证明', period: 'month', url: '', lastDate: '', note: '' },
];
const DEFAULT_REMIND = { personDays: 90, companyDays: 60, monthlyDay: 1 };
const PERIOD_MONTHS = { month: 1, quarter: 3, year: 12 };
const PERIOD_NAME = { month: '每月', quarter: '每季度', year: '每年' };
const PERSON_CATS = /^(09|10)\b/; // 「09 人员证书」「10 法人与授权」算人员类，其余算公司类

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };

// 下一次该更新的日期：上次更新所在周期之后的下一个周期，当月 monthlyDay 号
function nextDue(item, remind = DEFAULT_REMIND) {
  const last = parseYmd(item.lastDate);
  if (!last) return null;
  const step = PERIOD_MONTHS[item.period] || 1;
  const day = Math.min(Math.max(+remind.monthlyDay || 1, 1), 28);
  return new Date(last.getFullYear(), last.getMonth() + step, day);
}

// status: never 还没上传过 / due 已到期该更新 / soon 7天内到期 / ok
function monthlyStatus(item, now = new Date(), remind = DEFAULT_REMIND) {
  const due = nextDue(item, remind);
  if (!due) return { status: 'never', due: '', days: null };
  const days = Math.ceil((due - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  return { status: days <= 0 ? 'due' : days <= 7 ? 'soon' : 'ok', due: ymd(due), days };
}

// 把新文件归档到 <资料库>/月更文件/<名称>/<YYYY-MM>/，同名不覆盖（追加(2)）
function archiveDir(libraryDir, item, date) {
  const safe = String(item.name).replace(/[\\/:*?"<>|\r\n\t]/g, ' ').trim();
  return path.join(libraryDir, '月更文件', safe, date.slice(0, 7));
}

function archiveFiles(libraryDir, item, files, date, copyInto) {
  const dir = archiveDir(libraryDir, item, date);
  return copyInto(files, dir);
}

// 取该项最近 N 份（用于“近N个月”打包）
function latestN(item, n = 1, nowOrOpts = new Date()) {
  const isDate = nowOrOpts instanceof Date;
  const now = isDate ? nowOrOpts : ((nowOrOpts && nowOrOpts.now) || new Date());
  const uniqueMonths = !isDate && Boolean(nowOrOpts && nowOrOpts.uniqueMonths);
  const count = Math.max(0, +n || 0);
  if (!count) return [];
  const hist = ((item && item.history) || [])
    .map(h => ({ h, d: parseYmd(h.date) }))
    .filter(x => x.h && x.h.files && x.h.files.length && x.d);
  hist.sort((a, b) => ymd(b.d).localeCompare(ymd(a.d)));
  const out = [];
  const seenMonths = new Set();
  for (const { h, d } of hist) {
    const iso = ymd(d);
    const month = iso.slice(0, 7);
    if (uniqueMonths && seenMonths.has(month)) continue;
    seenMonths.add(month);
    const ageDays = Math.floor((now - d) / 86400000);
    out.push({ date: h.date, month, files: h.files, ageDays });
    if (out.length >= count) break;
  }
  return out;
}

// 取该项最新一份：历史里日期最大的，并判断是否在窗口天数内（windowDays 为 0/空 = 不限）
function latest(item, windowDays, now = new Date()) {
  const list = latestN(item, 1, now);
  if (!list.length) return null;
  const h = list[0];
  return { date: h.date, files: h.files, ageDays: h.ageDays, withinWindow: !windowDays || h.ageDays <= windowDays };
}

function daysLeft(expiry, now = new Date()) {
  const d = parseYmd(expiry);
  if (!d) return null;
  return Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59) - now) / 86400000);
}

// 到期看板：人员类提前 personDays、公司类提前 companyDays；已过期 / 30 / 60 / 90 四档
function expirySummary(libItems, remind = DEFAULT_REMIND, now = new Date(), projects = []) {
  const rows = [];
  for (const it of libItems) {
    if (!it.expiry) continue;
    const days = daysLeft(it.expiry, now);
    if (days === null) continue;
    const person = PERSON_CATS.test(it.category || '');
    const lim = person ? (remind.personDays || 90) : (remind.companyDays || 60);
    if (days > lim) continue;
    const level = days < 0 ? 'expired' : days <= 30 ? 'd30' : days <= 60 ? 'd60' : 'd90';
    rows.push({ id: it.id, name: it.name, category: it.category, kind: person ? '人员' : '公司', expiry: it.expiry, days, level, file: (it.files || [])[0] || '' });
  }
  rows.sort((a, b) => a.days - b.days);
  const counts = { expired: 0, d30: 0, d60: 0, d90: 0 };
  rows.forEach(r => counts[r.level]++);
  // 在某个在投项目开标日之前就会过期的资料（以 YYYY-MM-DD 日期比较，避免当天零点与当前毫秒比较漏掉当天到期）
  const beforeBid = [];
  const todayStr = ymd(now);
  for (const p of projects) {
    if (['已完成', '已竣工', '已放弃'].includes(p.status)) continue;
    const f = p.fields || {};
    const bidIso = parseCnDateIso(f['开标时间'] || f['投标截止时间']);
    const bid = parseYmd(bidIso);
    if (!bid || bidIso < todayStr) continue;
    for (const it of libItems) {
      const e = parseYmd(it.expiry);
      if (!e) continue;
      const expStr = ymd(e);
      if (expStr >= todayStr && expStr < bidIso) beforeBid.push({ project: p.name, id: it.id, name: it.name, expiry: it.expiry, bid: bidIso });
    }
  }
  return { rows, counts, beforeBid };
}

module.exports = { DEFAULT_MONTHLY, DEFAULT_REMIND, PERIOD_NAME, nextDue, monthlyStatus, archiveDir, archiveFiles, latest, latestN, daysLeft, expirySummary, ymd, parseYmd };
