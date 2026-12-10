// 标书整理：项目文件夹命名「11.16遂川枚江市政李淑芳全社」
// = 开标月.日 + 县 + 镇 + 类型 + 项目负责人 + 社保要求（全社/N社，+劳 劳动合同，+金 公积金）
const ROLES = [['施工员'], ['质量员'], ['专职安全生产管理人员', '专职安全生产管理员', '专职安全管理员', '安全员'], ['材料员'], ['资料员'], ['标准员'], ['机械员'], ['劳务员']];
const PEOPLE = /八大员|施工现场管理人员|管理人员|拟派人员|项目管理人员|关键岗位人员|所有人员|全部人员/;

function paragraphs(text) {
  const raw = text.split('\n').map(l => l.trim()).filter(l => l && !/^\d{1,3}$/.test(l));
  const out = [];
  for (const l of raw) {
    const prev = out[out.length - 1];
    if (prev && !/[。；;]$/.test(prev) && !/^([（(]?\d+[)）.、]|[①-⑳]|\d+\.\d+)/.test(l) && prev.length < 260) out[out.length - 1] = prev + l;
    else out.push(l);
  }
  return out;
}

function detectNaming(text, fields = {}) {
  const ps = paragraphs(text);
  // 社保人数：要求社保证明的段落里列了几个八大员 + 项目负责人 + 技术负责人
  let best = 0; let bestPara = '';
  for (const p of ps) {
    if (!/社保|社会保险/.test(p) || /不要求提供社保|无需提供社保/.test(p)) continue;
    const roles = ROLES.filter(names => names.some(n => p.includes(n))).length;
    if (roles > best) { best = roles; bestPara = p; }
  }
  const people = best; // 只数八大员（建造师+技术负责人每个项目都要，不计数）
  const labor = ps.some(p => /劳动合同/.test(p) && PEOPLE.test(p) && !/若|如.{0,10}不一致/.test(p.replace(/以签订劳动合同时间为准|签订(劳动)?合同时间为准/g, '')) && /劳动合同/.test(p.replace(/以签订劳动合同时间为准|签订(劳动)?合同时间为准/g, '')));
  const fund = ps.some(p => /公积金/.test(p) && (PEOPLE.test(p) || /社保/.test(p)) && !/授权|核查|调取/.test(p));
  const anyIns = ps.some(p => /社保|社会保险/.test(p) && /建造师|技术负责人|项目负责人/.test(p));
  const ins = (people || anyIns) ? (people >= 8 ? '全' : people ? String(people) : '') + '社' + (labor ? '劳' : '') + (fund ? '金' : '') : '';
  // 县 / 镇
  const src = String(fields.项目名称 || '') + ' ' + String(fields.招标人 || '');
  const cm = src.match(/([^\s市省县区镇乡\d（）()]{1,3}?)(县|区)(?![\u4e00-\u9fa5]{0,2}(委|政府|局))/) || src.match(/([^\s省\d（）()]{2,3}?)市/);
  const tm = src.match(/(?:县|区|市)([^\s市县区\d（）()]{1,3}?)(镇|乡|街道)/);
  // 类型
  let type = '';
  const tl = text.split('\n').find(l => /工程类型/.test(l) && /☑/.test(l)) || '';
  const ck = (tl.match(/☑\s*([一-龥]+)/) || [])[1] || '';
  const nm = String(fields.项目名称 || '');
  const byName = /装修|装饰/.test(nm) ? '装修' : /园林|绿化/.test(nm) ? '园林' : /水利/.test(nm) ? '水利' : '';
  if (byName && !/市政|房屋/.test(ck)) type = byName;
  else if (/市政/.test(ck)) type = '市政'; else if (/房屋|房建/.test(ck)) type = '房建'; else if (ck) type = ck.replace(/工程$/, '').slice(0, 4);
  if (!type) { const n = String(fields.项目名称 || ''); type = /装修|装饰/.test(n) ? '装修' : /道路|管网|市政|污水|排水/.test(n) ? '市政' : /园林|绿化/.test(n) ? '园林' : /水利/.test(n) ? '水利' : ''; }
  return { county: cm ? cm[1] : '', town: tm ? tm[1] : '', type, insurance: ins, people, labor, fund, evidence: bestPara.slice(0, 200) };
}

function buildName({ date, county, town, type, manager, insurance }) {
  return [date, county, town, type, manager, insurance].map(x => String(x || '').trim()).join('').replace(/[\\/:*?"<>|]/g, '');
}

module.exports = { detectNaming, buildName };
