// 废标风险检查（v1.7.4）：把招标文件里的否决/实质性条款分类成「逐条确认清单」，能自动核的先核（报价不超限价、保证金核验等）。
// 说明：软件读的是解析出来的条款句子，不是替你读懂整份招标文件；每条都带原文，最终由人逐条勾确认。
const { parseCnDate, parseCnDateIso } = require('./workspace');

const CATS = [
  ['签字盖章', /盖(单位)?章|公章|签字|签名|签章|法定代表人|授权委托|电子签/],
  ['保证金', /保证金/],
  ['报价', /限价|控制价|报价|低于成本|漏项|大小写|算术|总价/],
  ['有效期', /投标有效期|有效期/],
  ['资格与人员', /资质|业绩|项目经理|人员|证书|注册|资格|社保|安全生产许可/],
  ['工期与质量', /工期|质量|承诺|响应/],
  ['文件与递交', /密封|装订|页码|份数|正本|副本|递交|逾期|加密|格式|目录|解密|CA/],
];
const catOf = s => (CATS.find(([, re]) => re.test(s)) || ['其他'])[0];

// 金额文本 → 元（带单位的数字优先于“第1标段/2026年”等无货币单位前缀数字；读不出返回 null）
function yuan(s) {
  const clean = String(s || '').replace(/[,，\s]/g, '');
  if (!clean) return null;
  const withUnit = clean.match(/(\d+(?:\.\d+)?)(亿元|万元|万|元)/);
  if (withUnit) {
    const n = parseFloat(withUnit[1]);
    if (!Number.isFinite(n)) return null;
    const u = withUnit[2];
    return u.startsWith('亿') ? n * 1e8 : u.startsWith('万') ? n * 1e4 : n;
  }
  const NON_MONEY_PREFIX = /第$/;
  const NON_MONEY_SUFFIX = /^(?:年|月|日|号|标段|标|包|项|期|次|天|日历天|工作日|时|分|秒|%|％|‰|㎡|平方米|米|公里|千米|km|吨|kg|套|台|个|人|家)/i;
  for (const m of clean.matchAll(/\d+(?:\.\d+)?/g)) {
    const before = clean.slice(0, m.index);
    const after = clean.slice(m.index + m[0].length);
    if (NON_MONEY_PREFIX.test(before)) continue;
    if (NON_MONEY_SUFFIX.test(after)) continue;
    const n = parseFloat(m[0]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

const norm = s => String(s || '').replace(/^[★▲\s·•\d.、)）(（-]+/, '').replace(/\s+/g, ' ').trim();
const key = s => norm(s).replace(/[，,。；;：:\s]/g, '').slice(0, 36);
const hash = s => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };

function fieldStr(project, k) {
  const v = project && project.fields && project.fields[k];
  return typeof v === 'string' ? v : (v && (v.iso || v.value)) || '';
}

function validityDaysOf(project) {
  const dep = (project && project.deposit) || {};
  const raw = dep.bidValidityDays ?? project?.bidValidityDays ?? fieldStr(project, '投标有效期') ?? (project?.extras?.fields?.['投标有效期'] || '');
  const m = String(raw || '').match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

// 结构化保证金核验：基本户转出、现金/电子保函方式、回单号、标段绑定、保函有效期 vs 投标有效期+30天
function checkDeposit(project) {
  const bz = fieldStr(project, '投标保证金');
  const dep = (project && project.deposit && typeof project.deposit === 'object') ? project.deposit : {};
  const checks = [];
  const add = (level, text) => checks.push({ level, cat: '保证金', text });

  const hasStructured = Boolean(
    dep.method || dep.fromBasicAccount !== undefined || dep.receiptNo ||
    dep.lotBound !== undefined || dep.guaranteeExpiry || dep.paidAt || dep.exempt !== undefined
  );
  const isExempt = dep.exempt === true || dep.method === '免缴'
    || (/^(?:免缴|免交|不收取|无需缴纳|无|0(?:\.0+)?\s*(?:万元|万|元)?)$/.test(bz.trim()) && !hasStructured);

  if (isExempt) {
    add('green', '投标保证金免缴（注意核对是否须附《免缴投标保证金承诺函》）');
  } else if (!hasStructured) {
    add('orange', bz && /\d/.test(bz)
      ? `投标保证金 ${bz}：尚未登记缴纳方式（现金/电子保函）、基本户转出、回单/保函绑定及有效期等核对信息`
      : '没读到投标保证金金额，请对照招标文件确认是否需要缴纳及缴纳方式');
  } else {
    const method = String(dep.method || '').trim();
    const isCash = /现金|转账|汇款|网银/.test(method);
    const isGuarantee = /保函|担保|保险/.test(method);
    if (!method) add('orange', '未明确投标保证金缴纳方式（现金 或 电子保函）');

    if (dep.fromBasicAccount === false) {
      add('red', '投标保证金未从企业法人基本存款账户转出，按废标处理');
    } else if (isCash && dep.fromBasicAccount === true) {
      add('green', '现金保证金已确认从企业法人基本存款账户转出');
    } else if (isCash) {
      add('orange', '现金保证金尚未确认是否从企业基本存款账户转出，请核对付款账户');
    }

    const receipt = String(dep.receiptNo || '').trim();
    if (receipt) {
      add('green', `已登记${isGuarantee ? '电子保函' : '保证金缴纳'}回执/凭证号：${receipt}`);
    } else if (isCash || isGuarantee) {
      add('orange', isGuarantee ? '电子保函尚未登记保函编号/凭证号' : '现金保证金尚未登记银行转账回单号');
    }

    if (dep.lotBound === false) {
      add('red', '保证金/电子保函未绑定到当前项目标段，开标无法核验将导致废标');
    } else if (dep.lotBound === true) {
      add('green', '已确认绑定至对应项目标段');
    } else if (isGuarantee) {
      add('orange', '电子保函尚未确认是否已成功绑定对应标段');
    }

    if (dep.guaranteeExpiry) {
      const expDate = parseCnDate(dep.guaranteeExpiry);
      const expIso = parseCnDateIso(dep.guaranteeExpiry);
      const bidDate = parseCnDate(fieldStr(project, '开标时间') || fieldStr(project, '投标截止时间') || (project?.bid?.投标日期));
      const validityDays = validityDaysOf(project);
      if (!expDate) {
        add('orange', `电子保函有效期「${dep.guaranteeExpiry}」格式无法识别，请使用 YYYY-MM-DD`);
      } else if (bidDate) {
        const bidDay = new Date(bidDate.getFullYear(), bidDate.getMonth(), bidDate.getDate());
        const expDay = new Date(expDate.getFullYear(), expDate.getMonth(), expDate.getDate());
        if (expDay < bidDay) {
          add('red', `电子保函有效期至 ${expIso}，早于开标日期 ${parseCnDateIso(bidDay)}，保函无效`);
        } else if (validityDays > 0) {
          const reqDate = new Date(bidDay.getFullYear(), bidDay.getMonth(), bidDay.getDate() + validityDays + 30);
          const reqIso = parseCnDateIso(reqDate);
          if (expDay < reqDate) {
            add('red', `电子保函有效期至 ${expIso}，短于「投标有效期(${validityDays}天)+30天」要求的 ${reqIso}，存在废标风险`);
          } else {
            add('green', `电子保函有效期至 ${expIso}，满足「投标有效期(${validityDays}天)+30天」（不早于 ${reqIso}）`);
          }
        } else {
          const diffDays = Math.round((expDay - bidDay) / 86400000);
          if (diffDays < 30) add('red', `电子保函有效期至 ${expIso}，距开标日仅 ${diffDays} 天，不足30天余量`);
          else add('orange', `电子保函有效期至 ${expIso}，未读到投标有效期天数，请核对是否超出投标有效期30天`);
        }
      } else {
        add('orange', `已填电子保函有效期至 ${expIso}，但未读到开标日期，无法核对「投标有效期+30天」`);
      }
    } else if (isGuarantee) {
      add('orange', '电子保函未填写有效期，请确认不少于「投标有效期+30天」');
    }

    if (dep.paidAt && fieldStr(project, '保证金截止')) {
      const paidDt = parseCnDate(dep.paidAt);
      const dlDt = parseCnDate(fieldStr(project, '保证金截止'));
      if (paidDt && dlDt && paidDt > dlDt) {
        add('red', `保证金缴纳时间（${dep.paidAt}）晚于保证金到账截止时间（${fieldStr(project, '保证金截止')}），逾期无效`);
      }
    }
  }

  const red = checks.filter(c => c.level === 'red').length;
  const orange = checks.filter(c => c.level === 'orange').length;
  const green = checks.filter(c => c.level === 'green').length;
  return { ok: red === 0, checks, red, orange, green, summary: checks.map(c => c.text).join('；') };
}

// project: { fields, bid:{投标报价}, deposit:{...}, sections, disq:{checked:{id:true}} }
function disqualifyCheck(project) {
  const sec = project.sections || {};
  const lines = [...(sec['★实质性/否决条款'] || []), ...(sec['递交与密封要求'] || [])];
  const seen = new Set(); const items = [];
  for (const raw of lines) {
    const text = norm(raw); if (text.length < 6) continue;
    const k = key(raw); if (seen.has(k)) continue; seen.add(k);
    items.push({ id: 'd' + hash(k), cat: catOf(text), text, auto: null });
  }
  const f = k => fieldStr(project, k);
  const auto = [];
  // 自动核：报价 vs 最高限价
  const cap = yuan(f('最高限价')); const bidv = yuan(project.bid && project.bid.投标报价);
  if (cap && !bidv) auto.push({ level: 'orange', cat: '报价', text: `招标文件有最高限价 ${f('最高限价')}，但本项目还没填投标报价（在「② 项目信息」填）` });
  else if (cap && bidv) auto.push(bidv > cap ? { level: 'red', cat: '报价', text: `投标报价 ${project.bid.投标报价} 超过最高限价 ${f('最高限价')}，超限价一般按废标处理` }
    : { level: 'green', cat: '报价', text: `投标报价 ${project.bid.投标报价} 未超最高限价 ${f('最高限价')}` });
  else if (!cap) auto.push({ level: 'orange', cat: '报价', text: '没读到最高限价（或招标文件没写），无法自动核对报价是否超限' });

  const depRes = checkDeposit(project);
  auto.push(...depRes.checks);

  const checked = (project.disq && project.disq.checked) || {};
  for (const it of items) it.checked = !!checked[it.id];
  const pending = items.filter(i => !i.checked).length;
  return { auto, items, pending, red: auto.filter(a => a.level === 'red').length, deposit: depRes };
}

module.exports = { disqualifyCheck, checkDeposit, catOf, yuan };
