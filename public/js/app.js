/* 智讯云播 Zhixun LiveCloud — 前端业务系统 */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (v, n) => { const s = String(v == null ? '' : v); return s.length > n ? s.slice(0, n) + '…' : s; };

let DB = {}, USER = null, TOKEN = '', CURRENT = 'dashboard', SEARCH = '', CTX = null;
let LIST_PAGE = {}, LIST_SORT = {};   // 列表分页/排序状态（按模块）
const PAGE_SIZE = 15;
let MUST_CHANGE = false;      // 初始口令未修改：为 true 时只允许改密
const isPlatform = () => !!(CTX && CTX.isPlatform);
const myRole = () => (CTX && CTX.user ? CTX.user.role : '');
const canAdmin = () => ['平台超管','超级管理员','企业管理员'].includes(myRole());

let INFLIGHT = 0;
function loadbar(delta) {
  INFLIGHT = Math.max(0, INFLIGHT + delta);
  const el = document.getElementById('loadbar'); if (!el) return;
  if (INFLIGHT > 0) { el.className = 'on'; }
  else { el.className = 'done'; setTimeout(() => { if (!INFLIGHT) el.className = ''; }, 300); }
}
async function api(url, method, data) {
  loadbar(1);
  try {
    const r = await fetch(url, {
      method: method || 'GET',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
      body: data ? JSON.stringify(data) : undefined
    });
    const j = await r.json().catch(() => ({ code: 500, msg: '返回格式错误' }));
    if (j.code === 401 && TOKEN) { TOKEN = ''; localStorage.removeItem('og_token'); renderLogin(); throw new Error(j.msg || '登录已失效'); }
    // 4031 = 初始口令未改：后端只放行改密接口，前端直接切到强制改密页
    if (j.code === 4031) { MUST_CHANGE = true; renderForceChange(); throw new Error(j.msg || '请先修改初始密码'); }
    if (j.code && j.code !== 200) throw new Error(j.msg || '请求失败');
    return j.data !== undefined ? j.data : j;
  } finally { loadbar(-1); }
}
async function reload() {
  const y = window.scrollY;
  DB = await api('/api/bootstrap'); CTX = DB.__ctx || null; if (CTX && CTX.user) USER = Object.assign({}, USER, CTX.user);
  render(); window.scrollTo(0, y);
}
function toast(msg) {
  const old = $('.toast'); if (old) old.remove();
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg;
  document.body.appendChild(d); setTimeout(() => d.remove(), 2600);
}
/* 英文枚举 → 中文（播报类型等内部值不直出界面） */
const ENUM_CN = {
  script: '话术', fragment: '碎片音频', remix: '碎音频二创', clock: '整点报时', insert: '冷场插话',
  welcome: '进场欢迎', follow: '关注答谢', thumb: '点赞答谢', gift: '礼物答谢', reply: '评论承接',
  chat: '观众提问', forced: '优先插播', manual: '手动插播', host: '主播', aux: '助播',
  local: '本地生成', ai: 'AI 生成', ok: '正常', warn: '提醒', danger: '风险',
};
const cnEnum = (v) => ENUM_CN[String(v || '')] || String(v || '');
/* ISO 时间 → 本地可读（不直出 2026-12-02T01:04:25.222Z） */
function fmtTime(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s.slice(0, 16).replace('T', ' ');
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
/* 状态徽章：按枚举显式上色，未知文案才走关键词兜底 */
const STATUS_CLS = {
  '直播中': 'danger', '已结束': '', '未开播': '', '已暂停': 'warn', '暂停': 'warn',
  '训练中': 'warn', '训练完成': 'ok', '演示就绪': 'ok', '训练失败': 'danger',
  '已激活': 'ok', '未激活': 'warn', '已停用': 'danger', '停用': 'danger',
  '已使用': '', '未使用': 'ok', '可用': 'ok', '启用': 'ok', '已发布': 'ok', '完成': 'ok', '成功': 'ok',
  '进行中': 'warn', '执行中': 'warn', '待发布': 'warn', '未开始': 'warn', '跟进中': 'warn', '分析中': 'warn',
  '失败': 'danger', '未收录': 'danger', '已收录': 'ok', '高意向': 'ok', '新线索': 'ok',
};
function badge(v) {
  const s = cnEnum(v);
  let cls = STATUS_CLS[s];
  if (cls === undefined) {
    cls = /完成|成功|已收录|已激活|可用|启用|已发布|高意向|新线索/.test(s) ? 'ok'
      : /进行中|执行中|待发布|未开始|训练中|跟进中|分析中/.test(s) ? 'warn'
      : /失败|未收录|未激活|停用|暂停/.test(s) ? 'danger' : '';
  }
  return '<span class="badge ' + cls + '">' + esc(s) + '</span>';
}

/* ---------------- 模块定义 ---------------- */
const F = (k, l, t, o, full, dyn) => ({ k, l, t: t || 'text', o: o || [], full: !!full, dyn: dyn || '' });
/* 动态下拉：把集合记录变成选项（值=ID，显示=名称），不再让用户手填 ID */
function resolveDyn(fields) {
  return (fields || []).map(f => {
    if (!f.dyn) return f;
    const rows = DB[f.dyn] || [];
    const labelOf = (r) => r.name || r.product || r.title || r.id;
    const opts = [{ v: '', l: '不关联' }].concat(rows.map(r => ({ v: r.id, l: labelOf(r) + (r.scene ? ' · ' + r.scene : '') })));
    return Object.assign({}, f, { t: 'select', o: opts });
  });
}
const MODULES = [
  { id: 'dashboard', name: '首页与数据中心', group: '总览', desc: '直播位、时长余额、本场播报与最近任务', custom: 'dashboard' },

  { id: 'console', name: '播控台', group: 'AI直播', desc: '开播、暂停、下一句、整点报时与冷场插话', custom: 'console' },
  { id: 'hub', name: '云播控', group: 'AI直播', desc: 'WebSocket 指令流、播放器接入、五类互动语与段末等待对齐', custom: 'hub' },

  { id: 'tasks', name: '开播任务', group: 'AI直播', coll: 'liveTasks', noGenericAdd: true, desc: '一个任务 = 直播位 + 话术 + 音色 + 播控参数',
    cols: [F('name','任务名'),F('platform','平台'),F('mode','模式'),F('language','语言'),F('status','状态')],
    fields: [F('name','任务名'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站']),F('liveUrl','直播间地址'),F('roomId','房间号'),F('mode','模式','select',['全自动','仅提词']),F('language','语言','select',['中文','英文','日语','韩语','俄语','法语','德语']),F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),F('status','状态','select',['未开播','直播中','已暂停','已结束']),F('scriptId','关联话术（选填）','select',[],false,'scripts')],
    actions: [
      { label:'新建开播任务', action:'saveLiveTask', fields:[
        F('name','任务名'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站']),
        F('liveUrl','直播间地址（可留空，先建后填）'),F('roomId','房间号'),
        F('mode','模式','select',['全自动','仅提词']),
        F('language','语言','select',['中文','英文','日语','韩语','俄语','法语','德语']),
        F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),
        F('audioMode','播报模式','select',['半自由模式','关闭模式','全自由模式','全拟人模式','碎片化音频模式','碎音频二创模式','助播模式','唠星人模式']),
        F('bulletSource','弹幕来源','select',[{v:'sim',l:'模拟弹幕（默认）'},{v:'douyin',l:'抖音真实弹幕（私有协议，风险自负）'}]),
        F('streamText','话术文案（按【小标题】自动分段）','textarea',[],true)
      ] },
      { label:'从话术库建任务', action:'saveLiveTask', fields:[F('name','任务名'),F('scriptId','选择话术','select',[],false,'scripts'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站'])] }
    ],
    rowActions: [
      { label:'开播', action:'startLiveTask', params:{ id:'id' }, when: r => r.status !== '直播中' && r.status !== '已暂停' },
      { label:'关播', action:'stopLiveTask', params:{ id:'id' }, danger: true, when: r => r.status === '直播中' || r.status === '已暂停' },
    ] },

  { id: 'live', name: '直播位', group: 'AI直播', coll: 'liveSeats', desc: '直播位管理、续费激活、算力与直播时长',
    cols: [F('name','直播位'),F('phone','绑定手机'),F('status','状态'),F('expiry','有效期'),F('hours','时长(小时)'),F('remark','备注')],
    fields: [F('name','直播位名称'),F('phone','绑定手机'),F('status','状态','select',['已激活','未激活','已停用']),F('expiry','有效期','date'),F('hours','直播时长','number'),F('remark','备注','text',[],true)],
    actions: [{ label:'充值 / 兑换', action:'recharge', fields:[F('type','类型','select',['算力','点数','余额','直播时长']),F('amount','数量','number'),F('reason','事由','text',[],true)] }],
    rowActions: [{ label:'激活', action:'activateSeat', params:{ id:'id' } }] },

  { id: 'scripts', name: '智能话术', group: 'AI直播', coll: 'scripts', desc: '结构化话术（多版本·分段）、合规自检与人工改写',
    cols: [F('scene','场景'),F('product','产品/主题'),F('content','话术内容'),F('createdAt','生成时间')],
    fields: [F('scene','场景','select',['带货直播','团购直播','普通直播','私域引流','改写文案']),F('product','产品/主题'),F('content','话术内容','textarea',[],true)],
    actions: [
      { label:'结构化话术（多版本·分段）', action:'generateScriptPro', primary: true, fields:[
        F('scene','直播类型','select',['带货直播','团购直播','普通直播','私域引流']),
        F('platform','平台','select',['抖音','视频号','快手','小红书']),
        F('product','产品 / 主题'),F('selling','核心卖点'),F('price','价格 / 福利（可留空）'),
        F('count','生成版本数（1-5）','number'),F('group','群名（私域场景用）'),F('industry','行业（选填）')
      ] },
      { label:'话术合规自检', action:'auditScriptText', fields:[
        F('text','粘贴话术（留空则用下面所选话术）','textarea',[],true),F('id','已有话术（选填）','select',[],false,'scripts'),
        F('ignoreSoft','是否忽略「限时/名额」类提示','select',['否','是'])
      ] },
      { label:'载入私域引流样板', action:'privateAiTemplate', more: true, fields:[F('product','主题'),F('group','群名'),F('industry','行业（选填）')] },
      { label:'AI 生成话术', action:'generateScript', fields:[F('scene','直播类型','select',['带货直播','团购直播','普通直播']),F('product','产品 / 主题'),F('prompt','补充要求','textarea',[],true)] },
      { label:'AI 改写文案', action:'rewriteScript', more: true, fields:[F('product','产品 / 主题'),F('content','原话术','textarea',[],true)] },
      { label:'直播参数设置（按平台）', action:'saveLiveConfig', more: true, fields:[
        F('platform','直播平台','select',['抖音普通直播','抖音电商','抖音团购','视频号','淘宝直播','拼多多达人','拼多多商家','京东直播','小红书','快手普通直播','快手小店','快手团购','B站直播'],true),
        F('textReplyEnabled','公屏文字回复','select',['是','否']),
        F('voiceReplyEnabled','语音回复','select',['是','否']),
        F('autoChatEnabled','自动发言','select',['是','否']),
        F('productPopupEnabled','商品自动弹窗','select',['是','否']),
        F('interactionEnabled','互动采集','select',['是','否']),
        F('welcomeEnabled','进场欢迎','select',['是','否']),
        F('language','直播语言','select',['中文','英文','日语','韩语']),
        F('simulation','仿真程度','select',['标准','自然','高拟真']),
        F('basic','基础设置（选填）'),F('advanced','高级设置（选填）')
      ] },
      { label:'查看平台能力表', action:'platformCaps', more: true, fields:[] }
    ] },

  { id: 'voice', name: '音色库', group: 'AI直播', coll: 'voiceClones', desc: '系统内置音色与克隆音色，主播 / 助播轮换',
    cols: [F('name','音色名称'),F('role','用途'),F('gender','性别'),F('dialect','语言/方言'),F('engine','来源'),F('status','状态')],
    fields: [F('name','音色名称'),F('role','用途','select',['主播','助播','通用']),F('gender','性别','select',['男声','女声']),F('language','语言','select',['中文','英文','法语','德语','日语','韩语','俄语']),F('dialect','方言','select',['普通话','广东','山东','上海','闽南','江西','四川','湖南','湖北','河南','天津','山西','甘肃','贵州','云南']),F('engine','来源','select',['系统内置','声音克隆']),F('scope','可见范围','select',['私密','公开']),F('duration','样本时长'),F('status','状态','select',['训练中','训练完成'])],
    actions: [
      { label:'训练新声音（6–15 秒样本）', action:'trainVoice', fields:[F('name','声音名称'),F('role','用途','select',['主播','助播','通用']),F('gender','性别','select',['男声','女声']),F('language','语言','select',['中文','英文','法语','德语','日语','韩语','俄语']),F('dialect','方言','select',['普通话','四川','广东','上海']),F('duration','样本时长（如 8秒）')] },
      { label:'购买声音槽位', action:'purchaseVoiceSlot', fields:[F('slots','购买数量','number')] }
    ] },

  { id: 'liveChat', name: '弹幕互动记录', group: 'AI直播', coll: 'liveChats', desc: '弹幕七层过滤、合规拦截与人工确认式回复建议',
    cols: [F('room','直播间'),F('user','用户'),F('direction','方向'),F('content','内容'),F('createdAt','时间')],
    fields: [F('room','直播间'),F('user','用户'),F('direction','方向','select',['收到','发送','自动回复']),F('content','内容','textarea',[],true)],
    actions: [
      { label:'发送互动消息', action:'sendLiveChat', fields:[F('room','直播间'),F('user','用户'),F('content','内容','textarea',[],true),F('direction','方向','select',['发送','收到']),F('platform','平台（影响能力）','select',['抖音','拼多多达人','视频号','快手','小红书']),F('merge','窗口内合并','select',['是','否']),F('mergeWindowMs','合并窗口(毫秒)','number')] },
      { label:'弹幕合规检测', action:'filterBarrage', fields:[F('content','弹幕内容（一行一条）','textarea',[],true),F('room','直播间（选填）')] },
      { label:'模拟弹幕连发', action:'simulateBarrageBurst', fields:[F('room','直播间'),F('content','弹幕内容（一行一条）','textarea',[],true),F('platform','平台','select',['抖音','拼多多达人','视频号','快手','小红书']),F('mergeWindowMs','合并窗口(毫秒)','number'),F('mergeMaxItems','窗口内最多合并条数','number')] },
      { label:'回复建议', action:'suggestReply', fields:[F('kind','类型','select',['观众提问','进场欢迎','关注感谢','点赞感谢','礼物感谢','评论承接']),F('nickname','观众昵称'),F('question','观众问题','textarea',[],true),F('group','群名/粉丝团'),F('product','产品'),F('price','价格')] }
    ] },

  { id: 'autoReply', name: '弹幕关键词规则', group: 'AI直播', desc: '优先级、匹配方式、正则与同规则最小间隔', custom: 'reply' },

  { id: 'cards', name: '卡密兑换', group: 'AI直播', coll: 'cardKeys', desc: '直播时长 / 合成字数卡密，兑换即入账',
    cols: [F('code','卡密'),F('product','产品'),F('quota','面额'),F('unit','单位'),F('status','状态'),F('batch','批次'),F('usedAt','使用时间')],
    fields: [F('code','卡密'),F('product','产品','select',['直播时长','合成字数']),F('quota','面额','number'),F('unit','单位','select',['小时','字']),F('status','状态','select',['未使用','已使用']),F('batch','批次')],
    actions: [
      { label:'批量生成卡密', action:'generateCardKeys', fields:[F('count','生成数量（1-200）','number'),F('product','产品','select',['直播时长','合成字数']),F('quota','每张面额','number'),F('batch','批次名（选填）')] },
      { label:'兑换卡密', action:'redeemCard', fields:[F('code','卡密','text',[],true)] }
    ] },

  { id: 'seatCards', name: '直播位卡', group: 'AI直播', coll: 'seatCards', desc: '位卡充值、上级派发、兑换与使用记录',
    cols: [F('code','卡号'),F('source','来源'),F('quota','额度(小时)'),F('status','状态'),F('createdAt','创建时间')],
    fields: [F('code','卡号'),F('source','来源','select',['上级派发','充值购买']),F('quota','额度','number'),F('status','状态','select',['未使用','已使用'])],
    actions: [{ label:'发卡（派发给下级）', action:'issueSeatCard', fields:[F('quota','额度(小时)','number'),F('source','来源','select',['上级派发','充值购买'])] }],
    rowActions: [{ label:'兑换', action:'redeemSeatCard', params:{ id:'id' } }] },

  { id: 'finance', name: '时长与算力账单', group: 'AI直播', coll: 'ledgers', desc: '直播时长、算力、点数与余额收支明细',
    cols: [F('type','类型'),F('direction','方向'),F('amount','数量'),F('reason','事由'),F('createdAt','时间')],
    fields: [F('type','类型','select',['直播时长','算力','点数','余额']),F('direction','方向','select',['收入','支出']),F('amount','数量','number'),F('reason','事由')],
    actions: [{ label:'充值 / 调整', action:'recharge', fields:[F('type','类型','select',['直播时长','算力','点数','余额']),F('amount','数量','number'),F('reason','事由','text',[],true)] }] },

  { id: 'synthetic', name: '合成音频明细', group: 'AI直播', coll: 'syntheticLedgers', desc: '话术字数、合成时长与音频任务明细',
    cols: [F('title','标题'),F('script','话术场景'),F('chars','字数'),F('duration','时长'),F('status','状态'),F('createdAt','时间')],
    fields: [F('title','标题'),F('script','话术场景'),F('chars','字数','number'),F('duration','时长'),F('status','状态','select',['合成完成','合成中','失败'])],
    actions: [{ label:'生成合成任务（扣合成字数）', action:'generateSyntheticAudio', fields:[F('title','标题'),F('script','话术场景','select',['带货直播','团购直播','普通直播']),F('content','话术内容','textarea',[],true),F('voice','音色')] }] },

  { id: 'douyin', name: '平台授权', group: 'AI直播', desc: '抖音开放平台 OAuth 授权、令牌管理与账号落库', custom: 'douyin' },

  { id: 'system', name: '系统与管理', group: '系统', desc: '品牌配置、数据导入导出与服务状态', custom: 'system' },
  { id: 'billing', name: '对账报表', group: '系统', desc: '按场次/按天/按任务核对直播时长与卡密核销，可导出 CSV', custom: 'billing' },
  { id: 'security', name: '安全与上线检查', group: '系统', desc: '改密、证书体检、字段加密、备份与反代开关一屏看清', custom: 'security' },
  { id: 'users', name: '用户与角色', group: '系统', desc: '新建用户、重置密码、启用停用与角色分配', custom: 'users' },
  { id: 'versions', name: '客户端版本', group: '系统', coll: 'versions', desc: '版本号、强制更新提示与发布说明',
    cols: [F('platform','平台'),F('version','版本号'),F('force','强制更新'),F('note','说明'),F('createdAt','时间')],
    fields: [F('platform','平台'),F('version','版本号'),F('force','强制更新','select',['是','否']),F('note','说明','textarea',[],true)] },
  { id: 'agreements', name: '协议与政策', group: '系统', coll: 'agreements', desc: '用户协议与隐私政策内容维护',
    cols: [F('type','类型'),F('content','内容'),F('updatedAt','更新时间')],
    fields: [F('type','类型','select',['用户协议','隐私政策']),F('content','内容','textarea',[],true)] },

  { id: 'tenants', name: '租户管理', group: '平台', desc: '开通企业、试用期、套餐与进入查看', custom: 'tenants', platformOnly: true },
  { id: 'audit', name: '审计日志', group: '平台', desc: '谁在什么时候做了什么操作', custom: 'audit', platformOnly: true },
];
const GROUPS = ['总览', 'AI直播', '系统', '平台'];
const byId = (id) => MODULES.find(m => m.id === id);
/** 平台超管只看平台模块；企业用户看不到平台模块 */
const visibleModules = () => MODULES.filter(m => (isPlatform() ? !!m.platformOnly : !m.platformOnly));

/* ---------------- 登录 ---------------- */
/* 品牌标识：声波条 + 品牌渐变圆角方（侧边栏与登录页共用） */
const LOGO_SVG = '<svg width="100%" height="100%" viewBox="0 0 34 34" aria-hidden="true"><defs><linearGradient id="lgGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3457d5"/><stop offset="1" stop-color="#7b46d8"/></linearGradient></defs><rect width="34" height="34" rx="9" fill="url(#lgGrad)"/><path d="M10 13.5v7M14.5 10v14M19 14.5v5M23.5 12v10" stroke="#fff" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg>';
/* 空状态插画：播报屏 + 声波（弱化色，不抢内容） */
const EMPTY_SVG = '<svg width="72" height="52" viewBox="0 0 72 52" aria-hidden="true"><rect x="4" y="4" width="64" height="44" rx="8" fill="none" stroke="#b9c6e4" stroke-width="2"/><path d="M28 21v10M34 17v18M40 22v8M46 19v14" stroke="#8fa5dd" stroke-width="3" stroke-linecap="round"/></svg>';

function renderLogin() {
  $('#appRoot').style.display = 'none';
  let tab = 'login';
  const draw = () => {
    $('#loginRoot').innerHTML = '<div class="login-page"><div class="login-shell">' +
      '<div class="login-brand">' +
        '<div class="brand-mark">' + LOGO_SVG + '</div>' +
        '<h2>智讯云播</h2><p class="brand-slogan">一人控多场 · AI 直播语音中控</p>' +
        '<ul class="brand-points"><li>8 种播报模式，话术自动轮播</li><li>声音克隆，用自己的声音开播</li><li>话术合规自检，开播前先过审</li></ul>' +
      '</div>' +
      '<div class="login-card">' +
      '<div class="login-tabs"><button data-tab="login" class="' + (tab === 'login' ? 'on' : '') + '">登录</button>' +
      '<button data-tab="reg" class="' + (tab === 'reg' ? 'on' : '') + '">免费开通</button></div>' +
      (tab === 'login'
        ? '<div class="field"><label>账号</label><input id="lu" autocomplete="username" placeholder="请输入登录账号"></div>' +
          '<div class="field"><label>密码</label><input id="lp" type="password" autocomplete="current-password" placeholder="请输入密码"></div>' +
          '<button class="btn primary" id="loginBtn">登 录</button>'
        : '<div class="field"><label>企业名称 <i>*</i></label><input id="rc" placeholder="请输入企业名称"></div>' +
          '<div class="field"><label>联系人</label><input id="rn" placeholder="您的称呼"></div>' +
          '<div class="field"><label>手机号</label><input id="rp" placeholder="选填，便于平台联系"></div>' +
          '<div class="field"><label>登录账号 <i>*</i></label><input id="ru" placeholder="4-20 位字母、数字或下划线"></div>' +
          '<div class="field"><label>密码 <i>*</i></label><input id="rw" type="password" placeholder="至少 10 位，含大小写字母/数字/符号中至少三类"></div>' +
          '<button class="btn primary" id="regBtn">开通试用（14 天）</button>') +
      '<div class="tip">' + (tab === 'login' ? '忘记密码请联系企业管理员或平台客服。' : '开通即得 1000 算力，14 天内可试用全部功能。') + '</div>' +
      '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--line);text-align:center">' +
        '<a href="/app.html" style="font-size:13px;font-weight:600;color:var(--brand)">📱 进入移动端 APP (H5) 预览台 →</a>' +
      '</div>' +
      '</div></div></div>';
    document.querySelectorAll('.login-tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; draw(); });
    const submitOnEnter = (btnId) => {
      document.querySelectorAll('.login-card input').forEach(inp => inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = $(btnId); if (b) b.click(); } });
    };
    if (tab === 'login') { submitOnEnter('#loginBtn'); $('#loginBtn').onclick = async () => {
      try {
        const d = await api('/api/login', 'POST', { username: $('#lu').value.trim(), password: $('#lp').value });
        await enter(d);
      } catch (e) { toast(e.message); }
    }; }
    else { submitOnEnter('#regBtn'); $('#regBtn').onclick = async () => {
      try {
        const d = await api('/api/register', 'POST', {
          companyName: $('#rc').value.trim(), contactName: $('#rn').value.trim(),
          phone: $('#rp').value.trim(), username: $('#ru').value.trim(), password: $('#rw').value
        });
        toast('开通成功，欢迎使用');
        await enter(d);
      } catch (e) { toast(e.message); }
    }; }
  };
  draw();
}

/** 登录/注册成功后的统一进入流程 */
async function enter(d) {
  TOKEN = d.token;
  localStorage.setItem('og_token', TOKEN);
  localStorage.removeItem('og_orig');
  MUST_CHANGE = !!d.mustChangePassword;
  await reload();
  if (MUST_CHANGE || (CTX && CTX.user && CTX.user.pwdMustChange)) {
    $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
    renderForceChange();
    return;
  }
  const target = (location.hash || '').replace(/^#\/?/, '');
  CURRENT = (target && byId(target)) ? target : (isPlatform() ? 'tenants' : 'dashboard');
  if (location.hash !== '#/' + CURRENT) location.hash = '/' + CURRENT;
  render();
  $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
}

/* ---------------- 强制改密 ---------------- */
/**
 * 初始口令（123456 / 平台下发）登录后必须先改。
 * 后端同样拦着（4031），这里只是把界面切过去，避免用户看到一堆 403 提示。
 */
function renderForceChange() {
  const admin = ['平台超管', '超级管理员', '企业管理员'].includes(myRole());
  const min = admin ? 12 : 10;
  $('#nav').innerHTML = '';
  $('#crumb').innerHTML = '安全 / <b>设置新密码</b>';
  $('#content').innerHTML =
    '<div class="page-head"><h1>请设置新密码</h1><p>你正在使用初始口令登录。为了账号安全，修改后才能进入系统。</p></div>' +
    '<div class="panel box" style="max-width:620px">' +
    '<div class="field"><label>原密码</label><input id="fcOld" type="password" autocomplete="current-password" placeholder="初始口令"></div>' +
    '<div class="field"><label>新密码</label><input id="fcNew" type="password" autocomplete="new-password" placeholder="至少 ' + min + ' 位，含大小写/数字/符号中的三类"></div>' +
    '<div class="field"><label>再输一次</label><input id="fcNew2" type="password" autocomplete="new-password"></div>' +
    '<div id="fcHint" class="tip">' + rulesText(min) + '</div>' +
    '<div style="margin-top:16px;display:flex;gap:10px"><button class="btn primary" id="fcSubmit">设置并进入系统</button>' +
    '<button id="fcLogout">退出登录</button></div>' +
    '<div class="tip">管理员账号要求 ' + min + ' 位以上；不能是常见弱口令，也不能包含账号名。</div></div>';
  $('#avatar').textContent = USER ? (USER.name || USER.username || '管').slice(0, 1) : '管';
  $('#noticeDot').style.display = 'none';
  $('#fcSubmit').onclick = async () => {
    const oldP = $('#fcOld').value, p1 = $('#fcNew').value, p2 = $('#fcNew2').value;
    if (p1 !== p2) return toast('两次输入的新密码不一致');
    try {
      await fetch('/api/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
        body: JSON.stringify({ oldPassword: oldP, newPassword: p1 })
      }).then(async r => {
        const j = await r.json();
        if (j.code !== 200) throw new Error(j.msg || '修改失败');
        return j;
      });
      MUST_CHANGE = false;
      toast('密码已更新');
      await reload();
      CURRENT = isPlatform() ? 'tenants' : 'dashboard';
      if (location.hash !== '#/' + CURRENT) location.hash = '/' + CURRENT;
      render();
    } catch (e) { toast(e.message); }
  };
  $('#fcLogout').onclick = doLogout;
}
function rulesText(min) {
  return '至少 ' + min + ' 位；包含大写字母、小写字母、数字、符号中的至少三类；不能是连续键（qwer/1234）、重复片段（aaaa）、常见弱口令，也不能包含账号名。';
}

/* ---------------- 布局与路由 ---------------- */
function renderNav() {
  const list = visibleModules();
  $('#nav').innerHTML = GROUPS.map(g => {
    const items = list.filter(m => m.group === g);
    if (!items.length) return '';
    return '<div class="nav-group"><div class="nav-title">' + esc(g) + '</div>' + items.map(m =>
      '<div class="nav-item ' + (m.id === CURRENT ? 'active' : '') + '" data-id="' + m.id + '" tabindex="0" role="button" aria-current="' + (m.id === CURRENT ? 'page' : 'false') + '"><span class="dot"></span>' + esc(m.name) + '</div>'
    ).join('') + '</div>';
  }).join('');
  document.querySelectorAll('.nav-item').forEach(el => {
    el.onclick = () => navigate(el.dataset.id);
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(el.dataset.id); } };
  });
}
function navigate(id) { CURRENT = id; SEARCH = ''; LIST_PAGE[id] = 1; if (location.hash !== '#/' + id) location.hash = '/' + id; renderNav(); render(); window.scrollTo(0, 0); }
function render() {
  const m = byId(CURRENT) || visibleModules()[0] || MODULES[0];
  renderNav();
  const tn = CTX && CTX.tenant ? CTX.tenant.name : '';
  const role = myRole();
  $('#crumb').innerHTML = (tn ? '<span class="tenant-badge">' + esc(tn) + '</span>' : '') +
    esc(m.group) + ' / <b>' + esc(m.name) + '</b>' + (role ? '<span class="role-chip">' + esc(role) + '</span>' : '');
  $('#avatar').textContent = USER ? (USER.name || USER.username || '管').slice(0, 1) : '管';
  const unread = (DB.notices || []).filter(n => !n.read).length;
  $('#noticeDot').style.display = unread ? 'block' : 'none';
  const c = $('#content');
  const banner = (CTX && CTX.user && CTX.user.impersonate)
    ? '<div class="impersonate-bar">正在以平台管理员身份查看该租户数据，此操作会记入审计日志。' +
      '<button id="exitImpersonate">退出并返回平台</button></div>' : '';
  const trial = (CTX && CTX.tenant && CTX.tenant.plan === '试用' && CTX.tenant.daysLeft !== null && CTX.tenant.daysLeft <= 7)
    ? '<div class="trial-bar">试用期还剩 ' + CTX.tenant.daysLeft + ' 天，到期后服务将暂停。如需继续使用请联系平台开通正式套餐。</div>' : '';
  if (m.custom === 'dashboard') c.innerHTML = banner + trial + dashboardHTML();
  else if (m.custom === 'console') c.innerHTML = banner + trial + consoleHTML();
  else if (m.custom === 'hub') c.innerHTML = banner + trial + hubHTML();
  else if (m.custom === 'system') c.innerHTML = banner + systemHTML();
  else if (m.custom === 'douyin') c.innerHTML = banner + douyinHTML();
  else if (m.custom === 'reply') c.innerHTML = banner + replyHTML();
  else if (m.custom === 'users') c.innerHTML = banner + usersHTML();
  else if (m.custom === 'tenants') c.innerHTML = banner + tenantsHTML();
  else if (m.custom === 'audit') c.innerHTML = banner + auditHTML();
  else if (m.custom === 'billing') c.innerHTML = banner + billingHTML();
  else if (m.custom === 'security') c.innerHTML = banner + securityHTML();
  else c.innerHTML = banner + trial + listHTML(m);
  bindPage(m);
  const ei = $('#exitImpersonate'); if (ei) ei.onclick = exitImpersonate;
}
$('#noticeBtn').onclick = showNotices;
/* 深色/浅色主题切换（持久化，index.html 头部脚本负责首屏应用） */
(function initTheme() {
  const btn = $('#themeBtn'); if (!btn) return;
  const sync = () => { btn.textContent = document.documentElement.dataset.theme === 'dark' ? '浅色' : '深色'; };
  sync();
  btn.onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('og_theme', next); } catch (e) {}
    sync();
  };
})();

async function doLogout() {
  if (!(await confirmDlg('确认退出登录？', '退出', false))) return;
  try { await api('/api/logout', 'POST', {}); } catch (e) { }
  localStorage.removeItem('og_token');
  localStorage.removeItem('og_orig');
  TOKEN = ''; CTX = null; USER = null; DB = {};
  renderLogin();
  toast('已退出登录');
}
$('#logoutBtn').onclick = doLogout;

/* ---------------- 仪表盘 ---------------- */
/* 开播准备向导：四步按真实数据自动打勾，全完成或手动关闭后不再出现 */
function setupSteps() {
  const s = DB.settings || {};
  const ttsOk = !!s.ttsProvider && (s.ttsProvider === 'custom' ? !!s.ttsBaseUrl : s.ttsApiKey === '******');
  return [
    { done: ttsOk, label: '配置语音合成', hint: (CTX && CTX.platformTts) ? '已可直接用平台语音合成（按字数扣费）；配自有服务商可免字数费' : '配好后音质完整，还能克隆自己的声音', go: 'system', btn: '去配置' },
    { done: (DB.scripts || []).length > 0, label: '准备第一份话术', hint: 'AI 生成或粘贴现成稿子', go: 'scripts', btn: '去准备' },
    { done: (DB.liveTasks || []).length > 0, label: '建开播任务', hint: '话术 + 音色 + 播报模式，一分钟建好', go: 'tasks', btn: '去创建' },
    { done: (DB.liveSessions || []).length > 0 || (DB.livePlayLogs || []).length > 0, label: '完成首次开播', hint: '到播控台点开播，听听效果', go: 'console', btn: '去开播' },
  ];
}
function setupChecklistHTML() {
  let hidden = false;
  try { hidden = localStorage.getItem('og_setup_hide') === '1'; } catch (e) {}
  if (hidden) return '';
  const steps = setupSteps();
  const doneCount = steps.filter(x => x.done).length;
  if (doneCount === steps.length) return '';
  const rows = steps.map((x, i) =>
    '<div class="setup-step' + (x.done ? ' done' : '') + '">' +
      '<span class="setup-mark">' + (x.done ? '✓' : (i + 1)) + '</span>' +
      '<span class="setup-text"><b>' + esc(x.label) + '</b><small>' + esc(x.hint) + '</small></span>' +
      (x.done ? '<span class="setup-ok">已完成</span>' : '<button class="btn mini primary" data-go="' + x.go + '">' + esc(x.btn) + '</button>') +
    '</div>').join('');
  return '<div class="panel box setup-card"><div class="setup-head"><h3>开播准备</h3>' +
    '<span class="setup-prog">已完成 ' + doneCount + '/' + steps.length + '</span>' +
    '<span class="setup-bar"><i style="width:' + Math.round(doneCount / steps.length * 100) + '%"></i></span>' +
    '<button class="setup-hide" id="setupHide" title="不再提示">不再提示</button></div>' + rows + '</div>';
}
function dashboardHTML() {
  const n = (k) => (DB[k] || []).length;
  const bal = (t) => (DB.ledgers || []).filter(x => x.type === t)
    .reduce((s, x) => s + (x.direction === '收入' ? 1 : -1) * Number(x.amount || 0), 0);
  const tasks = DB.liveTasks || [];
  const live = tasks.filter(t => t.status === '直播中');
  const hoursBal = bal('直播时长'), powerBal = bal('算力');
  const today = new Date().toISOString().slice(0, 10);
  const todayPlays = (DB.livePlayLogs || []).filter(x => String(x.createdAt || '').slice(0, 10) === today).length;
  const todayHours = (DB.liveSessions || []).filter(x => String(x.endedAt || x.createdAt || '').slice(0, 10) === today)
    .reduce((s, x) => s + Number(x.hours || 0), 0);
  const cards = [
    ['直播位', n('liveSeats'), '可用的开播席位'],
    ['直播中', live.length, '正在跑的任务'],
    ['时长余额', hoursBal.toFixed(1), '小时'],
    ['算力余额', powerBal, '写稿 / 合成可用'],
    ['合成字数', bal('合成字数'), '字（平台合成扣费）'],
    ['今日播报', todayPlays, '条（话术/报时/插话）'],
    ['今日时长', todayHours.toFixed(1), '小时（已结算场次）']
  ];
  const liveStrip = live.length
    ? '<div class="live-strip"><span class="live-dot"></span><b>正在直播 ' + live.length + ' 场</b>' +
      live.map(t => '<span class="live-task">' + esc(t.name) + (t.progress && t.progress.startedAt ? ' · 已播 ' + Math.max(1, Math.round((Date.now() - t.progress.startedAt) / 60000)) + ' 分钟' : '') + '</span>').join('') +
      '<span style="flex:1"></span><button class="btn primary mini" data-go="console">进入播控台</button></div>'
    : '';
  const lowBal = (hoursBal < 1 || powerBal < 50)
    ? '<div class="lowbal-bar">⚠️ ' + (hoursBal < 1 ? '直播时长余额不足 1 小时' : '') + (hoursBal < 1 && powerBal < 50 ? '，' : '') + (powerBal < 50 ? '算力余额不足 50' : '') +
      '，开播前先充值避免中断。<span style="flex:1"></span><button class="btn mini" data-go="cards">去兑换卡密</button></div>'
    : '';
  const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000); days.push(d.toISOString().slice(0, 10)); }
  const series = days.map(d => (DB.livePlayLogs || []).filter(x => String(x.createdAt || '').slice(0, 10) === d).length);
  const hoursSeries = days.map(d => (DB.liveSessions || []).filter(x => String(x.endedAt || x.createdAt || '').slice(0, 10) === d)
    .reduce((s, x) => s + Number(x.hours || 0), 0));
  const max = Math.max(1, ...series), maxH = Math.max(0.1, ...hoursSeries);
  const bars = days.map((d, i) =>
    '<div class="bar-group" title="' + d + '：' + series[i] + ' 条 · ' + hoursSeries[i].toFixed(1) + ' 小时">' +
      '<div class="bar" style="height:' + Math.max(6, series[i] / max * 120) + 'px">' + (series[i] > 0 ? '<b>' + series[i] + '</b>' : '') + '</div>' +
      '<div class="bar hours" style="height:' + Math.max(6, hoursSeries[i] / maxH * 120) + 'px"></div>' +
      '<span>' + d.slice(5) + '</span></div>').join('');
  const recent = (DB.livePlayLogs || []).slice(0, 6).map(x =>
    '<tr><td>' + esc(cut(x.task || '', 18)) + '</td><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 50)) + '</td></tr>').join('');
  return '<div class="page-head"><h1>直播语音中控</h1><p>' + esc((DB.settings || {}).slogan || '一人控多场：话术、音色、报时、插话都在这里') + '</p></div>' +
    setupChecklistHTML() + liveStrip + lowBal +
    '<div class="stats">' + cards.map(c => '<div class="stat"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[2] + '</small></div>').join('') + '</div>' +
    '<div class="grid2"><div class="panel box"><h3>近 7 天播报量与直播时长</h3><div class="bars">' + bars + '</div>' +
    '<div class="chart-legend"><span><i class="lg-plays"></i>播报条数</span><span><i class="lg-hours"></i>直播时长（小时）</span></div></div>' +
    '<div class="panel box"><h3>快捷入口</h3><div class="quick">' +
    ['console', 'tasks', 'scripts', 'voice', 'cards', 'finance'].map(id => '<button data-go="' + id + '">' + esc(byId(id).name) + '</button>').join('') +
    '</div><h3 style="margin-top:24px">最近播报</h3><div class="table-wrap"><table><thead><tr><th>任务</th><th>类型</th><th>内容</th></tr></thead><tbody>' +
    (recent || '<tr><td colspan="3" class="empty">还没有播报记录，先去「播控台」开一场</td></tr>') + '</tbody></table></div></div></div>';
}
function bindDashboard() {
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => navigate(b.dataset.go));
  const hide = $('#setupHide');
  if (hide) hide.onclick = () => { try { localStorage.setItem('og_setup_hide', '1'); } catch (e) {} render(); };
}

/* ---------------- 播控台 ---------------- */
let LIVE_ID = '';

/* ---------------- 云播控：WS 指令流实时面板 ---------------- */
const HUB_STATUS_CN = {
  idle: '未接入', connecting: '连接中', live: '直播中', reconnecting: '重连中',
  failed: '链路异常', paused: '已暂停', ended: '已结束'
};
const hubStatusCls = s => s === 'live' ? 'ok-t'
  : (s === 'reconnecting' || s === 'connecting' || s === 'paused') ? 'warn-t'
    : s === 'failed' ? 'fail-t' : '';

function hubHTML() {
  const tasks = DB.liveTasks || [];
  const opts = tasks.map(t => '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>').join('');
  return '<div class="page-head"><h1>云播控</h1><p>服务端决定「播什么」，播放器只负责出声。这里看实时指令流与链路状态</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="hRefresh">刷新</button>' +
    '<select id="hTask" style="min-width:250px">' + (opts || '<option value="">还没有开播任务</option>') + '</select>' +
    '<button id="hPlayer">打开播放器</button><button id="hBullet">模拟一条弹幕</button>' +
    '<button id="hPush">手动插播</button></div>' +
    '<div id="hubBody"><div class="panel box"><p class="muted">加载中…</p></div></div>';
}

function bindHub() {
  const rf = $('#hRefresh'); if (rf) rf.onclick = loadHub;
  const sel = $('#hTask'); if (sel) sel.onchange = loadHub;
  const pl = $('#hPlayer');
  if (pl) pl.onclick = () => {
    const id = sel && sel.value;
    if (!id) return toast('先建一个开播任务');
    window.open('/player.html?taskId=' + encodeURIComponent(id), '_blank', 'noopener');
  };
  const bl = $('#hBullet');
  if (bl) bl.onclick = () => {
    const id = sel && sel.value;
    if (!id) return toast('先选一个任务');
    openForm('模拟直播间事件', [
      F('kind', '事件类型', 'select', ['welcome', 'follow', 'thumb', 'reply', 'clock']),
      F('nickname', '昵称'), F('content', '弹幕内容'), F('genMs', '生成耗时(ms)', 'number')
    ], { kind: 'reply', nickname: '小美', content: '这个多少钱？', genMs: 0 }, async v => {
      try {
        const r = await api('/api/live/bullet', 'POST', Object.assign({ taskId: id }, v));
        toast((r && r.reason) || '已上报'); loadHub();
      } catch (e) { toast(e.message); }
    });
  };
  const ps = $('#hPush');
  if (ps) ps.onclick = () => {
    const id = sel && sel.value;
    if (!id) return toast('先选一个任务');
    openForm('手动插播', [F('text', '播报内容', 'textarea', [], true)], {}, async v => {
      try { await api('/api/live/hub', 'POST', { taskId: id, op: 'push', text: v.text }); toast('已插播'); loadHub(); }
      catch (e) { toast(e.message); }
    });
  };
  loadHub();
}

async function loadHub() {
  const box = $('#hubBody'); if (!box) return;
  let proto, sess;
  try {
    const ab = await Promise.all([api('/api/live/protocol'), api('/api/live/sessions')]);
    proto = ab[0]; sess = ab[1];
  } catch (e) { box.innerHTML = '<div class="panel box"><p class="muted">加载失败：' + esc(e.message) + '</p></div>'; return; }
  const st = proto.hub || {}, P = proto.protocol || {}, I = proto.interaction || {}, T = proto.tts || {};
  const kindRows = Object.keys(I.kindNames || {}).map(k =>
    '<tr><td>' + esc(I.kindNames[k]) + '</td><td><code>' + esc(k) + '</code></td><td>' +
    ((I.defaults && I.defaults.minIntervalMs && I.defaults.minIntervalMs[k]) || 0) + ' ms</td><td>' +
    ((I.defaults && I.defaults.maxPerMinute && I.defaults.maxPerMinute[k]) || 0) + ' 次/分</td></tr>').join('');
  const rows = (sess.sessions || []).map(s =>
    '<tr><td><b>' + esc(s.name) + '</b><div class="muted" style="font-size:11px">' + esc(s.taskId) + '</div></td>' +
    '<td class="' + hubStatusCls(s.status) + '">' + esc(HUB_STATUS_CN[s.status] || s.status) + '</td>' +
    '<td>' + s.players + '</td><td>' + esc(s.mode) + '</td><td>#' + s.seq + ' / ' + s.lastPlayedSeq + '</td>' +
    '<td>' + s.stats.played + '</td><td>' + s.stats.bullets + '</td><td>' + s.stats.errors + '</td>' +
    '<td>' + esc(s.current ? cut(s.current.text, 36) : '—') + '</td>' +
    '<td><button data-hubact="player" data-id="' + esc(s.taskId) + '">播放器</button> ' +
    '<button data-hubact="pause" data-id="' + esc(s.taskId) + '">暂停</button> ' +
    '<button data-hubact="resume" data-id="' + esc(s.taskId) + '">恢复</button> ' +
    '<button data-hubact="close" data-id="' + esc(s.taskId) + '">关播</button></td></tr>').join('');
  box.innerHTML =
    '<div class="grid2"><div class="panel box"><h3>链路总览</h3>' +
      '<div class="kv"><span>在线会话</span><b>' + st.sessions + '</b></div>' +
      '<div class="kv"><span>接入播放器</span><b>' + st.players + '</b></div>' +
      '<div class="kv"><span>已下发 / 已播完</span><b>' + st.pushed + ' / ' + st.played + '</b></div>' +
      '<div class="kv"><span>弹幕 / 错误</span><b>' + st.bullets + ' / ' + st.errors + '</b></div>' +
      '<div class="tip" style="margin-top:10px">WS 地址：<code>' + esc(P.wsPath || '/ws/live') + '</code> · 服务端指令 ' +
        Object.keys(P.serverToClient || {}).length + ' 类 / 播放器指令 ' + Object.keys(P.clientToServer || {}).length +
        ' 类 · 心跳 ' + ((P.timing && P.timing.HEARTBEAT_MS) || 20000) + ' ms</div>' +
    '</div><div class="panel box"><h3>音频与互动能力</h3>' +
      '<div class="kv"><span>TTS</span><b>' + (T.configured ? '已配置 · ' + esc(T.provider || '') : '未配置（纯文本降级）') + '</b></div>' +
      '<div class="kv"><span>出声方式</span><b>' + (T.configured ? '服务端合成音频' : '浏览器本地语音朗读') + '</b></div>' +
      '<div class="kv"><span>占位符</span><b>' + esc((I.placeholders || []).join(' ')) + '</b></div>' +
      '<div class="tip" style="margin-top:10px">' + esc(T.hint || '填 ttsProvider + ttsApiKey 后，播报会从文字稿变成真实音频。') + '</div>' +
      '<div class="quick" style="margin-top:12px"><button id="hProto">查看完整协议</button></div>' +
    '</div></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>五类互动语与节流</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>类型</th><th>kind</th><th>最小间隔</th><th>每分钟上限</th></tr></thead><tbody>' + kindRows + '</tbody></table></div></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>实时会话</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>任务</th><th>状态</th><th>播放器</th><th>模式</th><th>seq</th><th>已播</th><th>弹幕</th><th>错误</th><th>当前播报</th><th>操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="10" class="empty">还没有播放器接入。到「播控台」点「打开云播放器」，或直接访问 /player.html?taskId=…</td></tr>') +
      '</tbody></table></div></div>';

  document.querySelectorAll('[data-hubact]').forEach(b => b.onclick = async () => {
    const op = b.dataset.hubact, id = b.dataset.id;
    if (op === 'player') { window.open('/player.html?taskId=' + encodeURIComponent(id), '_blank', 'noopener'); return; }
    try { const r = await api('/api/live/hub', 'POST', { taskId: id, op: op }); toast((r && r.reason) || '已执行'); loadHub(); }
    catch (e) { toast(e.message); }
  });
  const pb = $('#hProto');
  if (pb) pb.onclick = () => openModal('WS 指令流协议',
    '<div class="tip">连接后第一帧发 <code>ready</code>（token + taskId）。服务端是唯一大脑，播放器只上报进度与事件。</div>' +
    '<pre style="white-space:pre-wrap;font-size:12px;background:#f7f9fd;padding:12px;border-radius:8px">' + esc(JSON.stringify(P, null, 2)) + '</pre>',
    [{ label: '关闭', cls: 'primary', run: closeModal }]);
}

function consoleHTML() {
  const tasks = DB.liveTasks || [];
  if (tasks.length && !tasks.some(t => t.id === LIVE_ID)) LIVE_ID = tasks[0].id;
  const opts = tasks.map(t => '<option value="' + esc(t.id) + '"' + (t.id === LIVE_ID ? ' selected' : '') + '>' + esc(t.name) + '（' + esc(t.status) + '）</option>').join('');
  return '<div class="page-head"><h1>播控台</h1><p>开播、暂停、下一句、整点报时与冷场插话，都在这一屏</p></div>' +
    '<div class="toolbar"><select id="cTask" style="min-width:260px">' + (opts || '<option value="">还没有开播任务</option>') + '</select>' +
    '<button class="btn primary" id="cStart">开播</button><button class="btn" id="cPause">暂停</button><button class="btn" id="cResume">恢复</button>' +
    '<button class="btn" id="cNext">下一句</button><button class="btn" id="cSkip">跳过</button><button class="btn danger" id="cStop">关播</button>' +
    '<span style="flex:1"></span>' +
    '<button class="btn ghost" id="cNew">新建任务</button><button class="btn ghost" id="cPlayer">打开云播放器</button></div>' +
    '<div id="consoleBody"><div class="panel box"><p class="muted">选择任务后加载播控状态</p></div></div>';
}

function bindConsole() {
  const sel = $('#cTask');
  if (sel) sel.onchange = () => { LIVE_ID = sel.value; loadConsole(); };
  const act = (id, action, extra, confirmText) => {
    const b = $(id); if (!b) return;
    b.onclick = async () => {
      if (!LIVE_ID) return toast('先建一个开播任务');
      if (confirmText && !(await confirmDlg(confirmText, '关播'))) return;
      try {
        const d = await api('/api/action/' + action, 'POST', Object.assign({ id: LIVE_ID }, extra || {}));
        toast((d && d.msg) || '已执行');
        await reload();
        loadConsole();
      } catch (e) { toast(e.message); }
    };
  };
  act('#cStart', 'startLiveTask');
  act('#cPause', 'pauseLiveTask');
  act('#cResume', 'resumeLiveTask');
  act('#cStop', 'stopLiveTask', null, '确认关播？本场播报将立即停止，场次时长会结算入账。');
  act('#cNext', 'gotoSegment', { mode: 'next' });
  act('#cSkip', 'gotoSegment', { mode: 'skip' });
  const nb = $('#cNew'); if (nb) nb.onclick = newTaskForm;
  const pl = $('#cPlayer');
  if (pl) pl.onclick = () => {
    if (!LIVE_ID) return toast('先建一个开播任务');
    window.open('/player.html?taskId=' + encodeURIComponent(LIVE_ID), '_blank', 'noopener');
  };
  loadConsole();
}

async function loadConsole() {
  const box = $('#consoleBody');
  if (!box) return;
  if (!LIVE_ID) { box.innerHTML = '<div class="panel box"><p class="muted">还没有开播任务，点「新建任务」建一个。</p></div>'; return; }
  let d;
  try { d = await api('/api/action/taskState', 'POST', { id: LIVE_ID }); }
  catch (e) { box.innerHTML = '<div class="panel box"><p class="muted">加载失败：' + esc(e.message) + '</p></div>'; return; }
  const v = d.view, t = d.item || {};
  /* 按状态设防：与当前状态无关的按钮禁用，避免误触 */
  const gate = (id, on) => { const b = $(id); if (b) b.disabled = !on; };
  const live = v.status === '直播中', paused = v.status === '已暂停';
  gate('#cStart', !live && !paused);
  gate('#cPause', live);
  gate('#cResume', paused);
  gate('#cNext', live);
  gate('#cSkip', live);
  gate('#cStop', live || paused);
  const segs = (v.segments || []).map(s =>
    '<div class="seg' + (s.index === v.cursor ? ' seg-on' : '') + '" data-seg="' + s.index + '">' +
      '<b>' + (s.index + 1) + '. ' + esc(s.name) + '</b>' +
      '<span>' + s.durSec + 's · ' + s.chars + ' 字' + (s.loop ? ' · 循环' : '') + '</span></div>').join('');
  const voiceName = (id) => { const x = (DB.voiceClones || []).find(y => y.id === id); return x ? x.name : (id || '未指定'); };
  const logs = (d.logs || []).map(x => '<tr><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 60)) + '</td><td>' + esc(String(x.createdAt || '').slice(11, 19)) + '</td></tr>').join('');
  const tt = t.tellTime || {};
  box.innerHTML =
    '<div class="grid2"><div class="panel box"><h3>' + (live ? '正在播' : paused ? '已暂停' : '未开播') + '</h3>' +
      '<div class="live-now"><div class="live-badge ' + (live ? 'on' : '') + '">' + esc(v.status) + '</div>' +
      '<div class="live-seg-name">' + esc(v.segName || '—') + '</div></div>' +
      (live || paused
        ? '<div class="bar-track"><i style="width:' + v.segProgress + '%"></i></div>' +
          '<div class="muted" style="margin-top:8px">本段还剩 ' + v.remainSec + ' 秒 · 已播 ' + Math.floor(v.elapsedSec / 60) + ' 分 ' + (v.elapsedSec % 60) + ' 秒 / 全长 ' + Math.floor(v.totalSec / 60) + ' 分</div>'
        : '<div class="muted" style="margin-top:8px">' + (v.status === '已结束' ? '本场已结束' : '尚未开播') + ' · 全长 ' + Math.floor(v.totalSec / 60) + ' 分 · 点上方「开播」开始</div>') +
      '<div class="result" style="margin-top:12px">' + esc(v.segText || '（没有内容）') + '</div>' +
      '<div class="muted" style="margin-top:12px">当前音色：' + esc(v.voice.role) + ' · ' + esc(voiceName(v.voice.voiceId)) + (v.voice.nextSwitchInMs && t.voice && t.voice.partners && t.voice.partners.length ? '（' + Math.ceil(v.voice.nextSwitchInMs / 60000) + ' 分钟后轮换）' : '') + '</div>' +
    '</div>' +
    '<div class="panel box"><h3>播控参数</h3>' +
      '<div class="kv"><span>下次报时</span><b>' + esc(v.nextTellText || '已关闭') + '</b></div>' +
      '<div class="kv"><span>报时方式</span><b>' + esc(tt.style || '完整') + (Number(tt.intervalMinutes) ? ' · 每 ' + tt.intervalMinutes + ' 分钟' : '') + '</b></div>' +
      '<div class="kv"><span>免打扰</span><b>' + esc((tt.quietStart || '23:00') + ' – ' + (tt.quietEnd || '08:00')) + '</b></div>' +
      '<div class="kv"><span>冷场插话</span><b>' + (t.insert && t.insert.enabled ? '开启 · ' + (t.insert.idleSeconds || 90) + ' 秒无互动触发' : '关闭') + '</b></div>' +
      '<div class="kv"><span>平台</span><b>' + esc(t.platform || '') + ' · ' + esc(t.language || '') + (t.dialect && t.dialect !== '普通话' ? ' / ' + esc(t.dialect) : '') + '</b></div>' +
      '<div class="quick" style="margin-top:12px"><button id="cPreview">预览一条报时</button><button id="cEdit">改播控参数</button></div>' +
    '</div></div>' +
    '<div class="grid2" style="margin-top:16px"><div class="panel box"><h3>话术分段（点一下直接切）</h3><div class="segs">' + (segs || '<p class="muted">没有分段</p>') + '</div></div>' +
    '<div class="panel box"><h3>本场播报</h3><div class="table-wrap"><table><thead><tr><th>类型</th><th>内容</th><th>时间</th></tr></thead><tbody>' +
    (logs || '<tr><td colspan="3" class="empty">还没有播报</td></tr>') + '</tbody></table></div></div></div>';

  document.querySelectorAll('[data-seg]').forEach(el => el.onclick = async () => {
    try {
      const r = await api('/api/action/gotoSegment', 'POST', { id: LIVE_ID, mode: 'index', index: Number(el.dataset.seg) });
      toast(r.msg || '已切换'); await reload(); loadConsole();
    } catch (e) { toast(e.message); }
  });
  const pv = $('#cPreview');
  if (pv) pv.onclick = async () => {
    try {
      const r = await api('/api/action/previewTellTime', 'POST', { style: tt.style || '完整', intervalMinutes: tt.intervalMinutes || 0, template: tt.template || '', quietStart: tt.quietStart, quietEnd: tt.quietEnd, withOnline: tt.withOnline === false ? '否' : '是', online: 128 });
      openModal('报时预览', '<div class="tip">此刻生成：</div><div class="result">' + esc(r.content) + '</div><div class="tip" style="margin-top:10px">下次：' + esc(r.nextText) + '</div>', [{ label: '关闭', cls: 'primary', run: closeModal }]);
    } catch (e) { toast(e.message); }
  };
  const ed = $('#cEdit');
  if (ed) ed.onclick = () => openForm('改播控参数', [
    F('platform', '平台', 'select', ['抖音', '快手', '视频号', '淘宝直播', '拼多多', '京东', '小红书', '美团', 'B站']),
    F('language', '语言', 'select', ['中文', '英文', '日语', '韩语', '俄语', '法语', '德语']),
    F('dialect', '方言', 'select', ['普通话', '广东', '四川', '河南', '湖南', '湖北', '江西', '山东', '山西', '陕西', '甘肃', '贵州', '云南', '宁夏', '天津', '闽南', '上海']),
    F('mode', '模式', 'select', ['全自动', '仅提词']),
    F('audioMode', '播报模式', 'select', ['半自由模式', '关闭模式', '全自由模式', '全拟人模式', '碎片化音频模式', '碎音频二创模式', '助播模式', '唠星人模式']),
    F('bulletSource', '弹幕来源', 'select', [{ v: 'sim', l: '模拟弹幕（默认）' }, { v: 'douyin', l: '抖音真实弹幕（私有协议，风险自负）' }]),
    F('liveUrl', '直播间地址'), F('roomId', '房间号'),
    F('tellTime', '报时（JSON，可留空）', 'text')
  ], { platform: t.platform, language: t.language, dialect: t.dialect, mode: t.mode, audioMode: (t.audio && t.audio.mode) || '半自由模式', bulletSource: t.bulletSource || 'sim', liveUrl: t.liveUrl, roomId: t.roomId }, async (val) => {
    val.audio = { mode: val.audioMode }; delete val.audioMode;
    await api('/api/action/saveLiveTask', 'POST', Object.assign({ id: LIVE_ID }, val));
    toast('已保存'); await reload(); loadConsole();
  });
}

function newTaskForm() {
  openForm('新建开播任务', [
    F('name', '任务名'),
    F('platform', '平台', 'select', ['抖音', '快手', '视频号', '淘宝直播', '拼多多', '京东', '小红书', '美团', 'B站']),
    F('liveUrl', '直播间地址（可留空）'), F('roomId', '房间号'),
    F('language', '语言', 'select', ['中文', '英文', '日语', '韩语', '俄语', '法语', '德语']),
    F('dialect', '方言', 'select', ['普通话', '广东', '四川', '河南', '湖南', '湖北', '江西', '山东', '山西', '陕西', '甘肃', '贵州', '云南', '宁夏', '天津', '闽南', '上海']),
    F('audioMode', '播报模式', 'select', ['半自由模式', '关闭模式', '全自由模式', '全拟人模式', '碎片化音频模式', '碎音频二创模式', '助播模式', '唠星人模式']),
    F('bulletSource', '弹幕来源', 'select', [{ v: 'sim', l: '模拟弹幕（默认）' }, { v: 'douyin', l: '抖音真实弹幕（私有协议，风险自负）' }]),
    F('streamText', '话术文案（用【小标题】分段，没有小标题就按句号切）', 'textarea', [], true)
  ], { platform: '抖音', language: '中文', dialect: '普通话', audioMode: '半自由模式', bulletSource: 'sim' }, async (v) => {
    v.audio = { mode: v.audioMode }; delete v.audioMode;
    const d = await api('/api/action/saveLiveTask', 'POST', v);
    LIVE_ID = d.item.id;
    toast('已创建，共 ' + d.segments + ' 段 / ' + Math.round(d.totalSec / 60) + ' 分钟');
    await reload(); loadConsole();
  });
}

/* ---------------- 抖音授权适配器 ---------------- */
function douyinHTML() {
  const rows = (DB.socialAccounts || []).map(a =>
    '<tr><td>' + esc(a.nickname) + '</td><td><span class="cell" title="' + esc(a.openId) + '">' + esc(cut(a.openId, 26)) + '</span></td>' +
    '<td>' + badge(a.status) + '</td><td>' + esc(a.source || '') + '</td><td>' + esc(a.scope || '') + '</td>' +
    '<td>' + esc(String(a.expiresAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
    '<td><button class="btn mini" data-refresh="' + a.id + '">刷新令牌</button> <button class="btn mini danger" data-dydel="' + a.id + '">删除</button></td></tr>'
  ).join('');
  return '<div class="page-head"><h1>抖音授权账号</h1><p>抖音开放平台 OAuth 2.0 授权登录 · 令牌自动落库 · 供获客与私信模块调用</p></div>' +
    '<div class="grid2">' +
    '<div class="panel box"><h3>应用凭证配置</h3><div class="form-grid">' +
    '<div class="field"><label>Client Key</label><input id="dyKey" placeholder="tt10abc****"></div>' +
    '<div class="field"><label>Client Secret</label><input id="dySecret" type="password" placeholder="应用密钥（仅保存在本地）"></div>' +
    '<div class="field full"><label>回调地址 Redirect URI</label><input id="dyUri" placeholder="' + location.origin + '/api/douyin/callback"></div>' +
    '<div class="field full"><label>授权 Scope（多个用逗号分隔）</label><input id="dyScope" value="user_info"></div>' +
    '</div><label style="display:flex;gap:8px;align-items:center;margin-top:14px"><input type="checkbox" id="dyMock"> 演示模式（不调用抖音服务器，用于本地测试完整流程）</label>' +
    '<div style="margin-top:14px"><button class="btn primary" id="dySaveCfg">保存配置</button></div>' +
    '<div class="tip">在「抖音开放平台控制台 → 我的应用 → 网站应用 → 应用信息」获取 ClientKey / ClientSecret；回调地址必须与平台登记的地址一致，且不支持携带自定义 query 参数。</div></div>' +
    '<div class="panel box"><h3>授权登录</h3><div id="dyStatus" class="tip">正在读取配置…</div>' +
    '<div class="quick" style="margin-top:14px"><button id="dyAuth" class="btn primary">发起授权登录</button>' +
    '<button id="dyDemo">添加演示账号</button><button id="dyReloadCfg">刷新状态</button></div>' +
    '<div class="tip">授权在弹窗中完成，回调后令牌与用户昵称会自动写入下方账号表。access_token 过期后可点击「刷新令牌」续期。</div></div></div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><table><thead><tr><th>账号昵称</th><th>Open ID</th><th>状态</th><th>来源</th><th>授权范围</th><th>令牌到期</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="7" class="empty">暂无授权账号，点击「发起授权登录」或「添加演示账号」</td></tr>') + '</tbody></table></div>';
}
function bindDouyin() {
  api('/api/douyin/config').then(c => {
    const k = $('#dyKey'), s = $('#dySecret'), u = $('#dyUri'), sc = $('#dyScope'), m = $('#dyMock');
    if (!k || !s || !u || !sc || !m) return;
    k.value = c.douyinClientKey || ''; s.value = c.douyinClientSecret || ''; u.value = c.douyinRedirectUri || '';
    sc.value = c.douyinScope || 'user_info'; m.checked = !!c.douyinMock;
    $('#dyStatus').innerHTML = c.configured
      ? '当前配置：<b>已就绪</b><br>Client Key：' + esc(c.douyinClientKey) + '<br>回调地址：' + esc(c.douyinRedirectUri) + (c.douyinMock ? '<br><span class="badge warn">演示模式已开启</span>' : '')
      : '当前配置：<b style="color:#d94b4b">未就绪</b><br>请先填写 Client Key 与回调地址，或开启演示模式后添加演示账号。';
  }).catch(e => toast(e.message));

  $('#dySaveCfg').onclick = async () => {
    try {
      await api('/api/douyin/config', 'POST', {
        douyinClientKey: $('#dyKey').value.trim(), douyinClientSecret: $('#dySecret').value.trim(),
        douyinRedirectUri: $('#dyUri').value.trim(), douyinScope: $('#dyScope').value.trim() || 'user_info',
        douyinMock: $('#dyMock').checked
      });
      toast('配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  $('#dyReloadCfg').onclick = async () => { await reload(); };
  $('#dyAuth').onclick = async () => {
    try {
      const d = await api('/api/douyin/auth-url');
      const w = window.open(d.url, 'douyinAuth', 'width=760,height=720');
      if (!w) openModal('授权链接', '<div class="tip">浏览器拦截了弹窗，请复制下方链接在新窗口打开完成授权。</div><div class="result">' + esc(d.url) + '</div>', [{ label:'关闭', cls:'primary', run: closeModal }]);
    } catch (e) { toast(e.message); }
  };
  $('#dyDemo').onclick = async () => { try { await api('/api/douyin/demo', 'POST', {}); toast('演示账号已添加'); await reload(); } catch(e){ toast(e.message); } };
  document.querySelectorAll('[data-refresh]').forEach(b => b.onclick = async () => {
    try { await api('/api/douyin/refresh', 'POST', { id: b.dataset.refresh }); toast('令牌已刷新'); await reload(); } catch(e){ toast(e.message); }
  });
  document.querySelectorAll('[data-dydel]').forEach(b => b.onclick = async () => {
    if (!(await confirmDlg('确认删除该授权账号？', '删除'))) return;
    await api('/api/socialAccounts/' + b.dataset.dydel, 'DELETE'); toast('已删除'); await reload();
  });
}

/* ---------------- 工具站 ---------------- */
function replyHTML() {
  const ruleRow = (r) => '<tr><td>' + esc(r.type) + '</td><td>' + esc(r.keyword) + '</td><td>' + esc(r.matchType || '包含') +
    '</td><td>' + esc(r.priority == null ? 0 : r.priority) + '</td><td>' + esc(r.minIntervalSeconds == null ? 0 : r.minIntervalSeconds) +
    '</td><td>' + esc(cut(r.reply, 50)) + '</td><td>' + badge(r.enabled) +
    '</td><td><button class="btn mini" data-edit-rule="' + r.id + '">编辑</button> <button class="btn mini" data-toggle-rule="' + r.id + '">' +
    (r.enabled === '启用' ? '停用' : '启用') + '</button> <button class="btn mini danger" data-del-rule="' + r.id + '">删除</button></td></tr>';
  const rules = (DB.autoReplies || []).map(ruleRow).join('');
  const greets = (DB.greetings || []).map(g => '<tr><td>' + esc(g.name) + '</td><td>' + esc(cut(g.content, 60)) + '</td><td>' + esc(g.start) + '–' + esc(g.end) + '</td><td>' + badge(g.enabled) + '</td></tr>').join('');
  return '<div class="page-head"><h1>弹幕关键词规则</h1><p>命中优先级（数字越大越优先）、匹配方式（含正则）、同规则最小间隔；命中的回复只做建议，不代发</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="addRule">新增回复规则</button><button id="auditRules">规则自检</button><button id="addGreet">新增问候语</button></div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>规则类型</th><th>触发词</th><th>匹配方式</th><th>优先级</th><th>最小间隔(秒)</th><th>回复内容</th><th>状态</th><th>操作</th></tr></thead><tbody>' + (rules || '<tr><td colspan="8" class="empty">暂无规则</td></tr>') + '</tbody></table></div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><table><thead><tr><th>名称</th><th>问候内容</th><th>生效时段</th><th>状态</th></tr></thead><tbody>' + (greets || '<tr><td colspan="4" class="empty">暂无问候语</td></tr>') + '</tbody></table></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>规则测试（走真实过滤链路）</h3><div class="field"><label>输入一条弹幕</label><input id="replyTestInput" placeholder="例如：这个多少钱？"></div><div style="margin-top:12px"><button class="btn primary" id="replyTest">测试回复</button></div></div>';
}
const RULE_FIELDS = () => [
  F('type','规则类型','select',['关键词回复','正则回复']),
  F('keyword','触发关键词 / 正则'),
  F('matchType','匹配方式','select',['包含','精确','前缀','正则']),
  F('priority','优先级（数字越大越优先）','number'),
  F('minIntervalSeconds','同规则最小间隔（秒，0=不限）','number'),
  F('reply','回复内容','textarea',[],true),
  F('enabled','状态','select',['启用','停用'])
];
function bindReply() {
  $('#addRule').onclick = () => openForm('新增回复规则', RULE_FIELDS(), {}, async v => { await api('/api/autoReplies', 'POST', v); toast('已新增'); await reload(); });
  $('#addGreet').onclick = () => openForm('新增问候语', [F('name','名称'),F('content','内容','textarea',[],true),F('start','开始时间','text'),F('end','结束时间','text'),F('enabled','状态','select',['启用','停用'])], {}, async v => { await api('/api/greetings', 'POST', v); toast('已新增'); await reload(); });
  const audit = $('#auditRules');
  if (audit) audit.onclick = async () => {
    try {
      const d = await api('/api/action/auditKeywordRules', 'POST', {});
      openModal('关键词规则自检', '<div class="result" style="white-space:pre-wrap">' + esc(d.content) + '</div>', [{ label:'关闭', cls:'primary', run: closeModal }]);
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-edit-rule]').forEach(b => b.onclick = () => {
    const r = (DB.autoReplies || []).find(x => x.id === b.dataset.editRule);
    if (!r) return;
    openForm('编辑规则', RULE_FIELDS(), r, async v => { await api('/api/autoReplies/' + r.id, 'PUT', v); toast('已保存'); await reload(); });
  });
  document.querySelectorAll('[data-toggle-rule]').forEach(b => b.onclick = async () => { const r = (DB.autoReplies||[]).find(x=>x.id===b.dataset.toggleRule); await api('/api/autoReplies/' + r.id, 'PUT', { enabled: r.enabled === '启用' ? '停用' : '启用' }); await reload(); });
  document.querySelectorAll('[data-del-rule]').forEach(b => b.onclick = async () => { if (!(await confirmDlg('确认删除该规则？', '删除'))) return; await api('/api/autoReplies/' + b.dataset.delRule, 'DELETE'); toast('已删除'); await reload(); });
  $('#replyTest').onclick = async () => {
    try {
      const d = await api('/api/action/testAutoReply', 'POST', { content: $('#replyTestInput').value });
      const notice = d.notice ? '<div class="tip" style="margin-bottom:8px">' + esc(d.notice) + '</div>' : '';
      const body = d.voiceScript ? '<div class="result">' + esc(d.voiceScript) + '</div>' : '<div class="result">' + esc(d.reply) + '</div>';
      openModal('自动回复结果', '<div class="tip">命中：' + esc(d.rule) + '</div>' + notice + body, [{ label:'关闭', cls:'primary', run:closeModal }]);
    }
    catch (e) { toast(e.message); }
  };
}
function usersHTML() {
  const rows = (DB.users || []).map(u => '<tr><td>' + esc(u.username) + '</td><td>' + esc(u.name) + '</td><td>' + esc(u.role) + '</td><td>' + badge(u.status) + '</td>' +
    '<td><button class="btn mini" data-toggle-user="' + u.id + '">' + (u.status === '启用' ? '停用' : '启用') + '</button> <button class="btn mini" data-pwd-user="' + u.id + '">重置密码</button></td></tr>').join('');
  return '<div class="page-head"><h1>用户与角色</h1><p>新建用户、角色分配、启用停用与密码重置</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="addUser">新建用户</button><button id="changePwd">修改我的密码</button></div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}
function bindUsers() {
  $('#addUser').onclick = () => openForm('新建用户', [F('username','账号'),F('password','初始密码'),F('name','姓名'),F('role','角色','select',['超级管理员','运营管理员','普通用户','仅查看'])], {}, async v => { await api('/api/action/createUser', 'POST', v); toast('用户已创建'); await reload(); });
  $('#changePwd').onclick = () => openForm('修改密码', [F('oldPassword','原密码'),F('newPassword','新密码')], {}, async v => { await api('/api/action/changeOwnPassword', 'POST', v); toast('密码已修改，其它设备已退出登录'); });
  document.querySelectorAll('[data-toggle-user]').forEach(b => b.onclick = async () => { await api('/api/action/toggleUser', 'POST', { id: b.dataset.toggleUser }); await reload(); });
  document.querySelectorAll('[data-pwd-user]').forEach(b => b.onclick = () => openForm('重置密码', [F('password','新密码')], {}, async v => { await api('/api/action/resetUserPassword', 'POST', Object.assign({ id: b.dataset.pwdUser }, v)); toast('密码已重置'); }));
}

/* ---------------- 对账报表 ---------------- */
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
let BILL = null, BILL_FROM = daysAgo(29), BILL_TO = today();

function billingHTML() {
  const st = BILL;
  const rangeBar = '<div class="toolbar"><span class="muted">账期</span>' +
    '<input id="bFrom" type="date" value="' + esc(BILL_FROM) + '">' +
    '<span class="muted">至</span><input id="bTo" type="date" value="' + esc(BILL_TO) + '">' +
    '<button class="btn primary" id="bQuery">查询</button>' +
    '<button id="bExport">导出 CSV</button>' +
    '<span class="muted">最近 7 天</span><button data-range="7">7 天</button><span class="muted">30 天</span><button data-range="30">30 天</button></div>';

  if (!st) return '<div class="page-head"><h1>对账报表</h1><p>按场次 / 按天 / 按任务核对直播时长、卡密核销与异常场次</p></div>' + rangeBar +
    '<div class="panel box"><p class="muted">正在读取…</p></div>';

  const s = st.summary;
  const cards = [
    ['场次', s.sessions, '已结算 ' + s.settledSessions + (s.runningSessions ? '，进行中 ' + s.runningSessions : '')],
    ['总时长', s.hours + ' h', s.minutes + ' 分钟'],
    ['平均', s.avgMinutes + ' 分/场', '涉及任务 ' + s.tasks + ' 个'],
    ['未核销卡密', st.cards.unusedAll + ' 张', (st.cards.unusedQuotaAll || 0) + ' 面额']
  ];
  const dayRows = st.byDay.map(d => '<tr><td>' + esc(d.key) + '</td><td>' + d.sessions + '</td><td>' + d.minutes + '</td><td>' + d.hours + '</td></tr>').join('');
  const taskRows = st.byTask.slice(0, 12).map(d => '<tr><td>' + esc(d.key) + '</td><td>' + d.sessions + '</td><td>' + d.minutes + '</td><td>' + d.hours + '</td></tr>').join('');
  const ledRows = st.ledger.map(l => '<tr><td>' + esc(l.type) + '</td><td>' + l.count + '</td><td>' + l.income + '</td><td>' + l.expense + '</td><td><b>' + l.net + '</b></td></tr>').join('');
  const sessRows = st.sessions.slice().reverse().slice(0, 50).map(r => '<tr><td>' + esc(r.date) + '</td><td>' + esc(cut(r.task, 18)) + '</td><td>' + esc(r.platform) +
    '</td><td>' + esc(String(r.startedAt).slice(11, 16)) + '–' + esc(r.endedAt ? String(r.endedAt).slice(11, 16) : '进行中') +
    '</td><td>' + (r.minutes == null ? '—' : r.minutes) + '</td><td>' + (r.hours == null ? '—' : r.hours) + '</td><td>' + badge(r.status) + '</td></tr>').join('');
  const anom = st.anomalies.length
    ? '<div class="panel box"><h3>异常 ' + st.anomalies.length + ' 项</h3><ul class="anom">' +
      st.anomalies.slice(0, 12).map(a => '<li class="lv-' + esc(a.level) + '">' + esc(a.date) + ' · ' + esc(a.task) + '：' + esc(a.msg) + '</li>').join('') + '</ul></div>'
    : '<div class="panel box"><h3>异常检查</h3><p class="muted">没有发现 0 分钟场、超长场次或已删除任务残留的记录。</p></div>';

  return '<div class="page-head"><h1>对账报表</h1><p>口径：一场 = 一次开播到关播，暂停不计时；不足 1 分钟按 1 分钟折算</p></div>' + rangeBar +
    '<div class="stats">' + cards.map(c => '<div class="stat"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[2] + '</small></div>').join('') + '</div>' +
    '<div class="grid2">' +
    '<div class="panel table-wrap"><h3>按日</h3><table><thead><tr><th>日期</th><th>场次</th><th>分钟</th><th>小时</th></tr></thead><tbody>' +
    (dayRows || '<tr><td colspan="4" class="empty">账期内没有场次</td></tr>') + '</tbody></table></div>' +
    '<div class="panel table-wrap"><h3>按任务（前 12）</h3><table><thead><tr><th>任务</th><th>场次</th><th>分钟</th><th>小时</th></tr></thead><tbody>' +
    (taskRows || '<tr><td colspan="4" class="empty">暂无数据</td></tr>') + '</tbody></table></div></div>' +
    '<div class="grid2" style="margin-top:16px">' +
    '<div class="panel table-wrap"><h3>流水汇总</h3><table><thead><tr><th>类型</th><th>笔数</th><th>收入</th><th>支出</th><th>净额</th></tr></thead><tbody>' +
    (ledRows || '<tr><td colspan="5" class="empty">账期内没有流水</td></tr>') + '</tbody></table></div>' +
    anom + '</div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3>场次明细（最近 50 场）</h3><table><thead><tr><th>日期</th><th>任务</th><th>平台</th><th>时段</th><th>分钟</th><th>小时</th><th>状态</th></tr></thead><tbody>' +
    (sessRows || '<tr><td colspan="7" class="empty">账期内没有场次记录</td></tr>') + '</tbody></table></div>';
}

async function loadBilling() {
  BILL = await api('/api/billing/statement?from=' + encodeURIComponent(BILL_FROM) + '&to=' + encodeURIComponent(BILL_TO));
  render();
}
function bindBilling() {
  const q = $('#bQuery');
  if (!q) return;
  q.onclick = async () => {
    BILL_FROM = $('#bFrom').value || BILL_FROM;
    BILL_TO = $('#bTo').value || BILL_TO;
    try { await loadBilling(); } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-range]').forEach(b => b.onclick = async () => {
    const n = Number(b.dataset.range);
    BILL_FROM = daysAgo(n - 1); BILL_TO = today();
    try { await loadBilling(); } catch (e) { toast(e.message); }
  });
  $('#bExport').onclick = () => {
    // 用 a 标签带 token 不方便，这里直接用 fetch 拿 blob 再触发下载
    fetch('/api/billing/export.csv?from=' + encodeURIComponent(BILL_FROM) + '&to=' + encodeURIComponent(BILL_TO), {
      headers: { 'Authorization': 'Bearer ' + TOKEN }
    }).then(async r => {
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.msg || '导出失败'); }
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '对账单_' + BILL_FROM + '_' + BILL_TO + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('已导出 CSV');
    }).catch(e => toast(e.message));
  };
  if (!BILL) loadBilling().catch(e => toast(e.message));
}

/* ---------------- 安全与上线检查 ---------------- */
let OPS = null;

function securityHTML() {
  const o = OPS;
  const me = (CTX && CTX.user) || {};
  const admin = ['平台超管', '超级管理员', '企业管理员'].includes(myRole());
  const min = admin ? 12 : 10;

  const pwdPanel = '<div class="panel box"><h3>修改我的密码</h3>' +
    '<div class="tip">当前账号：' + esc(me.username || '') +
    (me.pwdAgeDays == null ? '（还没设置过自己的密码）' : '（距上次修改 ' + me.pwdAgeDays + ' 天）') + '</div>' +
    '<div class="field"><label>原密码</label><input id="spOld" type="password" autocomplete="current-password"></div>' +
    '<div class="field"><label>新密码</label><input id="spNew" type="password" autocomplete="new-password" placeholder="至少 ' + min + ' 位，三类字符"></div>' +
    '<div class="field"><label>再输一次</label><input id="spNew2" type="password" autocomplete="new-password"></div>' +
    '<div style="margin-top:14px"><button class="btn primary" id="spSubmit">保存新密码</button></div>' +
    '<div class="tip">' + rulesText(min) + ' 修改成功后其它设备会被强制退出登录。</div></div>';

  if (!o) {
    return '<div class="page-head"><h1>安全与上线检查</h1><p>证书、字段加密、初始口令、自动备份、反代校验</p></div>' +
      '<div class="grid2">' + pwdPanel + '<div class="panel box"><p class="muted">正在体检…</p></div></div>';
  }

  const icon = { ok: '✓', warn: '⚠', fail: '✗' };
  const items = o.items.map(it => '<tr><td class="' + (it.level === 'ok' ? 'ok-t' : it.level === 'warn' ? 'warn-t' : 'fail-t') + '">' +
    (icon[it.level] || '·') + ' ' + esc(it.title) + '</td><td>' + esc(it.detail) +
    (it.fix ? '<div class="muted" style="font-size:12px;margin-top:4px">处理：' + esc(it.fix) + '</div>' : '') + '</td></tr>').join('');

  const certBox = '<div class="panel table-wrap"><h3>证书体检</h3><table><tbody>' +
    '<tr><td>状态</td><td>' + esc(o.cert.brief) + '</td></tr>' +
    '<tr><td>主体 CN</td><td>' + esc(o.cert.cn || '—') + '</td></tr>' +
    '<tr><td>剩余天数</td><td>' + (o.cert.daysLeft == null ? '—' : o.cert.daysLeft + ' 天') + '</td></tr>' +
    '<tr><td>覆盖域名</td><td>' + esc((o.cert.san && o.cert.san.dns || []).join(', ') || '—') + '</td></tr>' +
    '<tr><td>是否自签</td><td>' + (o.cert.selfSigned ? '<span class="badge danger">自签</span>' : '<span class="badge ok">公有 CA</span>') + '</td></tr>' +
    '</tbody></table><div class="tip">正式对外必须换成 CA 签发的证书。续期可加到计划任务：node scripts/check-cert.js --renew（剩余 30 天内自动续）。</div></div>';

  const pend = (o.accountsNeedingChange || []).length
    ? '<div class="panel table-wrap"><h3>仍在用初始口令的账号</h3><table><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>最近登录</th></tr></thead><tbody>' +
      o.accountsNeedingChange.map(a => '<tr><td>' + esc(a.username) + '</td><td>' + esc(a.name) + '</td><td>' + esc(a.role) + '</td><td>' + esc(a.lastLoginAt || '从未') + '</td></tr>').join('') +
      '</tbody></table><div class="tip">这些账号登录后会被强制要求修改密码，未修改前只能访问改密接口。</div></div>'
    : '';

  return '<div class="page-head"><h1>安全与上线检查</h1><p>上线前把这张表全部变绿，才算能对外交付</p></div>' +
    '<div class="panel table-wrap"><h3>体检结果（' + (o.overall === 'ok' ? '全部通过' : (o.failCount ? o.failCount + ' 项未通过' : '有需关注项')) + '）</h3>' +
    '<table><tbody>' + items + '</tbody></table></div>' +
    '<div class="grid2" style="margin-top:16px">' + pwdPanel + certBox + '</div>' +
    '<div style="margin-top:16px">' + pend + '</div>' +
    '<div class="panel box" style="margin-top:16px"><h3>会话与登录策略</h3><div class="tip">' +
    '闲置 ' + o.sessionPolicy.idleDays + ' 天自动失效；签发满 ' + o.sessionPolicy.maxDays + ' 天强制重新登录（防止令牌被长期复用）。' +
    '同一 IP 5 分钟内失败 ' + o.sessionPolicy.accountFailLimit + ' 次触发限流；同一账号连续失败会锁定 ' + o.sessionPolicy.accountLockMinutes + ' 分钟。</div>' +
    '<div style="margin-top:12px"><button id="spRefresh">重新体检</button></div></div>';
}

async function loadOps() {
  OPS = await api('/api/ops/status');
  render();
}
function bindSecurity() {
  const sub = $('#spSubmit');
  if (sub) sub.onclick = async () => {
    const p1 = $('#spNew').value, p2 = $('#spNew2').value;
    if (p1 !== p2) return toast('两次输入的新密码不一致');
    try {
      const d = await api('/api/change-password', 'POST', { oldPassword: $('#spOld').value, newPassword: p1 });
      toast(d.msg || '密码已更新');
      $('#spOld').value = ''; $('#spNew').value = ''; $('#spNew2').value = '';
      await reload();
      loadOps().catch(() => { });
    } catch (e) { toast(e.message); }
  };
  const rf = $('#spRefresh');
  if (rf) rf.onclick = () => loadOps().catch(e => toast(e.message));
  if (!OPS) loadOps().catch(e => toast(e.message));
}

/* ---------------- 系统管理 ---------------- */
function systemHTML() {
  const s = DB.settings || {};
  return '<div class="page-head"><h1>系统与管理</h1><p>品牌配置、数据管理与服务状态</p></div><div class="grid2">' +
    '<div class="panel box"><h3>基础配置</h3><div class="form-grid">' +
    '<div class="field"><label>平台名称</label><input id="sName" value="' + esc(s.platformName||'') + '"></div>' +
    '<div class="field"><label>宣传语</label><input id="sSlogan" value="' + esc(s.slogan||'') + '"></div>' +
    '<div class="field"><label>绑定域名</label><input id="sDomain" value="' + esc(s.domain||'') + '"></div>' +
    '<div class="field"><label>联系电话</label><input id="sPhone" value="' + esc(s.contact||'') + '"></div>' +
    '<div class="field"><label>所属行业</label><input id="sIndustry" value="' + esc(s.industry||'') + '"></div>' +
    '<div class="field"><label>服务到期</label><input id="sExpire" type="date" value="' + esc(String(s.serviceExpire||'').slice(0,10)) + '"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveSettings">保存配置</button></div></div>' +
    '<div class="panel box"><h3>数据管理</h3><div class="quick">' +
    '<button id="btnExport">导出全部数据</button><button id="btnImport">导入数据</button><button id="btnReset">重置演示数据</button>' +
    '</div><div class="tip">数据保存在服务端 SQLite（data/omnigrowth.db），按租户隔离。建议定期导出备份。导入会覆盖本企业全部业务数据，不会影响其他企业。</div>' +
    '<h3 style="margin-top:20px">服务状态</h3><div class="tip">版本 2.4.3 · 多租户直播语音版（共 22 个模块 / 44 个有效动作 / 1 条 WS 指令流）。已接云播控与浏览器播放器；GEO 与矩阵发布线已下线；上线前的证书、口令、字段加密状态请到「安全与上线检查」查看。</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>语音合成与音色复刻（TTS）</h3>' +
    '<div class="tip" style="margin-bottom:12px">填好服务商与 Key 后：播报会从「文字稿」变成真实音频，音色克隆也会从演示模式切换为真实复刻。同一个 Key 同时用于合成与复刻。</div>' +
    '<div class="form-grid">' +
    '<div class="field"><label>服务商</label><select id="ttsProvider">' +
      [['','未配置（纯文本降级）'],['aliyun','阿里 DashScope · CosyVoice'],['volc','火山引擎 · 语音合成'],['openai','OpenAI 兼容接口'],['custom','自建 TTS 服务']]
        .map(function(o){ return '<option value="'+o[0]+'"'+((s.ttsProvider||'')===o[0]?' selected':'')+'>'+o[1]+'</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>模型</label><input id="ttsModel" value="' + esc(s.ttsModel || '') + '" placeholder="cosyvoice-v2 / tts-1"></div>' +
    '<div class="field"><label>火山 AppID（volc 专用）</label><input id="ttsAppId" value="' + esc(s.ttsAppId || '') + '" placeholder="火山应用 ID，不是模型名"></div>' +
    '<div class="field"><label>火山 Cluster（volc 专用）</label><input id="ttsCluster" value="' + esc(s.ttsCluster || '') + '" placeholder="volcano_tts"></div>' +
    '<div class="field"><label>接口地址（可选）</label><input id="ttsBaseUrl" value="' + esc(s.ttsBaseUrl || '') + '" placeholder="留空用官方默认"></div>' +
    '<div class="field"><label>API Key</label><input id="ttsApiKey" type="password" value="' + esc(s.ttsApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '<div class="field"><label>默认音色</label><input id="ttsVoice" value="' + esc(s.ttsVoice || '') + '" placeholder="longxiaochun / alloy"></div>' +
    '<div class="field"><label>复刻目标模型</label><input id="voiceCloneTargetModel" value="' + esc(s.voiceCloneTargetModel || 'cosyvoice-v2') + '" placeholder="cosyvoice-v2"></div>' +
    '<div class="field"><label>火山复刻槽位 ID（可选）</label><input id="voiceCloneSpeakerId" value="' + esc(s.voiceCloneSpeakerId || '') + '" placeholder="预付费 S_xxx；留空走后付费自定义代号"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveTts">保存语音配置</button><button class="btn" id="testTts" style="margin-left:8px">测试合成</button></div>' +
    '<div class="tip" id="ttsStatus">当前：' + (s.ttsProvider ? ('已选择 ' + esc(s.ttsProvider) + '（自有账户合成，不扣合成字数），保存后生效') : ((CTX && CTX.platformTts) ? '未配置自有服务商 —— 将使用平台语音合成，按合成字数扣费（复播缓存不扣费）' : '未配置 —— 播控与话术照常可用，但不会出声（浏览器朗读兜底）')) + '</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>AI 引擎</h3>' +
    '<div class="form-grid">' +
    '<div class="field"><label>引擎模式</label><select id="aiProvider"><option value="local"' + ((s.aiProvider || 'local') === 'local' ? ' selected' : '') + '>本地模板引擎（免费，效果稳定）</option><option value="openai"' + (s.aiProvider === 'openai' ? ' selected' : '') + '>真实大模型（OpenAI 兼容接口）</option></select></div>' +
    '<div class="field"><label>接口地址</label><input id="aiBaseUrl" value="' + esc(s.aiBaseUrl || '') + '" placeholder="https://api.openai.com/v1"></div>' +
    '<div class="field"><label>模型名</label><input id="aiModel" value="' + esc(s.aiModel || '') + '" placeholder="gpt-4o-mini / deepseek-chat"></div>' +
    '<div class="field"><label>API Key</label><input id="aiApiKey" type="password" value="' + esc(s.aiApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveAI">保存 AI 配置</button><button class="btn" id="testAI" style="margin-left:8px">测试连接</button></div>' +
    '<div class="tip" id="aiStatus">当前：' + ((CTX && CTX.aiConfigured) ? '已接入真实大模型，生成失败会自动回落本地引擎' : '本地模板引擎（未配置密钥）') + '。接线后话术、文案、画像、舆情、爆文复刻都会走真实模型，并按算力扣费。</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>真实弹幕采集（抖音）</h3>' +
    '<div class="tip" style="margin-bottom:12px">任务里把「弹幕来源」选成「抖音真实弹幕」并填直播间地址，开播时自动采集真实弹幕并回复。⚠️ 走抖音私有协议（与小魔推同路数），平台改协议会失效，账号有风控/封禁风险，默认关闭、只读不发。</div>' +
    '<div class="form-grid">' +
    '<div class="field"><label>采集内核</label><select id="bulletKernel">' +
      [['browser', '浏览器内核（Chrome 旁观，最稳）'], ['lightweight', '轻量内核（纯代码直连，需签名）']]
        .map(function (o) { return '<option value="' + o[0] + '"' + (((s.bulletKernel || 'browser')) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>Chrome 路径（浏览器内核，可选）</label><input id="chromePath" value="' + esc(s.chromePath || '') + '" placeholder="留空自动探测 /usr/bin/chromium 等"></div>' +
    '<div class="field"><label>签名服务地址（轻量内核，可选）</label><input id="signServiceUrl" value="' + esc(s.signServiceUrl || '') + '" placeholder="POST {roomId,userUniqueId} → {signature}"></div>' +
    '<div class="field"><label>sign.js 路径（轻量内核，可选）</label><input id="signJsPath" value="' + esc(s.signJsPath || '') + '" placeholder="服务器上的 sign.js 文件路径"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveBulletCfg">保存弹幕采集配置</button></div>' +
    '<div class="tip">浏览器内核需要服务器装有 Chrome/Chromium；轻量内核需要签名服务或 sign.js 才能连上，抖音改签名时会失效。</div></div>' +
    '</div>';
}
function bindSystem() {
  $('#saveSettings').onclick = async () => {
    await api('/api/saveSettings','POST',{ platformName:$('#sName').value, slogan:$('#sSlogan').value, domain:$('#sDomain').value, contact:$('#sPhone').value, industry:$('#sIndustry').value, serviceExpire:$('#sExpire').value });
    toast('配置已保存'); await reload();
  };
  $('#btnExport').onclick = async () => {
    const d = await api('/api/action/exportAll','POST',{});
    const blob = new Blob([JSON.stringify(d.data, null, 2)], { type:'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '智讯云播数据备份.json'; a.click();
    toast('已导出备份');
  };
  $('#btnImport').onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json';
    inp.onchange = () => { const f = inp.files[0]; if (!f) return; const r = new FileReader(); r.onload = async () => { try { await api('/api/action/importAll','POST',{ data: JSON.parse(r.result) }); toast('导入成功'); await reload(); } catch(e){ toast(e.message); } }; r.readAsText(f); };
    inp.click();
  };
  $('#btnReset').onclick = async () => { if (!(await confirmDlg('确认重置为演示数据？当前企业数据将被覆盖。', '重置'))) return; await api('/api/action/resetDemo','POST',{}); toast('已重置'); await reload(); };

  const saveTts = $('#saveTts');
  if (saveTts) saveTts.onclick = async () => {
    try {
      await api('/api/saveSettings','POST',{
        ttsProvider: $('#ttsProvider').value,
        ttsModel: $('#ttsModel').value.trim(),
        ttsAppId: ($('#ttsAppId') ? $('#ttsAppId').value.trim() : ''),
        ttsCluster: ($('#ttsCluster') ? $('#ttsCluster').value.trim() : ''),
        ttsBaseUrl: $('#ttsBaseUrl').value.trim(),
        ttsApiKey: $('#ttsApiKey').value,
        ttsVoice: $('#ttsVoice').value.trim(),
        voiceCloneTargetModel: $('#voiceCloneTargetModel').value.trim() || 'cosyvoice-v2',
        voiceCloneSpeakerId: ($('#voiceCloneSpeakerId') ? $('#voiceCloneSpeakerId').value.trim() : '')
      });
      toast('语音配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  const testTts = $('#testTts');
  if (testTts) testTts.onclick = async () => {
    testTts.disabled = true; testTts.textContent = '合成中…';
    try {
      const r = await api('/api/action/previewVoice','POST',{ id: '', text: '这是一段语音合成测试，听到这句话说明配置已生效。' });
      $('#ttsStatus').textContent = r.mode === 'audio' ? ('✅ 合成成功：' + (r.provider || 'TTS') + ' · ' + r.url) : ('⚠ ' + (r.reason || '未生成音频'));
      if (r.mode === 'audio' && r.url) new Audio(r.url).play().catch(function(){});
    } catch (e) { $('#ttsStatus').textContent = '测试失败：' + e.message; }
    testTts.disabled = false; testTts.textContent = '测试合成';
  };
  const saveBulletCfg = $('#saveBulletCfg');
  if (saveBulletCfg) saveBulletCfg.onclick = async () => {
    try {
      await api('/api/saveSettings', 'POST', {
        bulletKernel: $('#bulletKernel').value,
        chromePath: $('#chromePath').value.trim(),
        signServiceUrl: $('#signServiceUrl').value.trim(),
        signJsPath: $('#signJsPath').value.trim(),
      });
      toast('弹幕采集配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  const saveAI = $('#saveAI');
  if (saveAI) saveAI.onclick = async () => {
    try {
      await api('/api/ai/config','POST',{
        aiProvider: $('#aiProvider').value, aiBaseUrl: $('#aiBaseUrl').value.trim(),
        aiModel: $('#aiModel').value.trim(), aiApiKey: $('#aiApiKey').value
      });
      toast('AI 配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  const testAI = $('#testAI');
  if (testAI) testAI.onclick = async () => {
    testAI.disabled = true; testAI.textContent = '测试中…';
    try {
      const r = await api('/api/ai/test','POST',{});
      $('#aiStatus').textContent = (r.ok ? '✅ ' : '⚠ ') + r.message + (r.ms ? '（' + r.ms + 'ms）' : '');
    } catch (e) { $('#aiStatus').textContent = '测试失败：' + e.message; }
    testAI.disabled = false; testAI.textContent = '测试连接';
  };
}

/* ---------------- 通知 ---------------- */
function showNotices() {
  const list = (DB.notices||[]).map(n => '<div style="padding:10px 0;border-bottom:1px solid var(--line)"><b>' + esc(n.title) + '</b><div class="muted">' + esc(n.content) + '</div></div>').join('') || '<div class="empty">暂无通知</div>';
  openModal('消息通知', '<div>' + list + '</div>', [{ label:'全部已读', cls:'primary', run: async () => { await api('/api/action/readAllNotices','POST',{}); closeModal(); await reload(); toast('已全部标记已读'); } }, { label:'关闭', run: closeModal }]);
}

/* ---------------- 通用列表 ---------------- */
function listHTML(m) {
  const rows = DB[m.coll] || [];
  const kw = SEARCH.toLowerCase();
  let filtered = kw ? rows.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : rows.slice();
  const sort = LIST_SORT[m.id];
  if (sort) {
    filtered.sort((a, b) => {
      const x = a[sort.k], y = b[sort.k];
      const c = (typeof x === 'number' && typeof y === 'number') ? x - y : String(x == null ? '' : x).localeCompare(String(y == null ? '' : y), 'zh');
      return sort.dir === 'desc' ? -c : c;
    });
  }
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  let page = Math.min(LIST_PAGE[m.id] || 1, pages);
  LIST_PAGE[m.id] = page;
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const acts = (m.actions||[]).map((a,i) => a.more ? '' : '<button class="btn' + (a.primary || (m.noGenericAdd && i === 0) ? ' primary' : '') + '" data-act="' + i + '">' + esc(a.label) + '</button>').join('') +
    ((m.actions||[]).some(a => a.more)
      ? '<span class="more-wrap"><button class="btn" id="moreBtn" aria-haspopup="menu">更多 ▾</button><span class="more-menu" id="moreMenu" role="menu">' +
        (m.actions||[]).map((a,i) => a.more ? '<button class="btn ghost" data-act="' + i + '" role="menuitem">' + esc(a.label) + '</button>' : '').join('') + '</span></span>'
      : '');
  const cols = m.cols.map(c => {
    const arrow = sort && sort.k === c.k ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : '';
    return '<th class="sortable" data-sort="' + esc(c.k) + '" title="点击排序">' + esc(c.l) + arrow + '</th>';
  }).join('');
  const body = pageRows.map(r => {
    const cells = m.cols.map(c => {
      const v = r[c.k]; const s = String(v == null ? '' : v);
      const isStatus = /状态|意向|类型|方向|平台/.test(c.l);
      const isTime = /时间|日期/.test(c.l) || /^\d{4}-\d{2}-\d{2}T/.test(s);
      return '<td>' + (isStatus ? badge(s) : '<span class="cell" title="' + esc(s) + '">' + esc(isTime ? fmtTime(s) : cut(s, 90)) + '</span>') + '</td>';
    }).join('');
    const rowActs = '<button class="btn mini" data-edit="' + r.id + '">编辑</button> <button class="btn mini danger" data-del="' + r.id + '">删除</button> ' +
      (m.rowActions||[]).map((a,i) => '<button class="btn mini ' + (a.danger ? 'danger' : 'primary') + '" data-rowact="' + i + '" data-id="' + r.id + '"' + (a.when && !a.when(r) ? ' disabled' : '') + '>' + esc(a.label) + '</button>').join('');
    return '<tr>' + cells + '<td>' + rowActs + '</td></tr>';
  }).join('');
  const pager = pages > 1
    ? '<div class="pager"><span>共 ' + total + ' 条 · 第 ' + page + '/' + pages + ' 页</span>' +
      '<button class="btn mini" data-page="prev"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<button class="btn mini" data-page="next"' + (page >= pages ? ' disabled' : '') + '>下一页</button></div>'
    : (total > 0 ? '<div class="pager"><span>共 ' + total + ' 条</span></div>' : '');
  return '<div class="page-head"><h1>' + esc(m.name) + '</h1><p>' + esc(m.desc) + '</p></div>' +
    '<div class="toolbar"><input class="search" id="listSearch" placeholder="搜索…" value="' + esc(SEARCH) + '">' +
    acts + (m.noGenericAdd ? '' : '<button class="btn primary" id="btnAdd">新增</button>') + '</div>' +
    '<div class="panel table-wrap"><table><thead><tr>' + cols + '<th>操作</th></tr></thead><tbody>' +
    (body || '<tr><td colspan="' + (m.cols.length+1) + '" class="empty">' + (kw ? '没有匹配「' + esc(SEARCH) + '」的记录' : EMPTY_SVG + '<br>暂无数据<br><button class="btn primary mini" id="emptyCta" style="margin-top:10px">' + esc(m.noGenericAdd && m.actions && m.actions[0] ? m.actions[0].label : '新增') + '</button>') + '</td></tr>') + '</tbody></table></div>' + pager;
}

function bindPage(m) {
  if (m.custom === 'dashboard') return bindDashboard();
  if (m.custom === 'console') return bindConsole();
  if (m.custom === 'hub') return bindHub();
  if (m.custom === 'system') return bindSystem();
  if (m.custom === 'douyin') return bindDouyin();
  if (m.custom === 'reply') return bindReply();
  if (m.custom === 'users') return bindUsers();
  if (m.custom === 'tenants') return bindTenants();
  if (m.custom === 'audit') return bindAudit();
  if (m.custom === 'billing') return bindBilling();
  if (m.custom === 'security') return bindSecurity();
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; LIST_PAGE[m.id] = 1; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos,pos); } };
  document.querySelectorAll('[data-sort]').forEach(th => th.onclick = () => {
    const k = th.dataset.sort; const cur = LIST_SORT[m.id];
    LIST_SORT[m.id] = (cur && cur.k === k && cur.dir === 'asc') ? { k, dir: 'desc' } : { k, dir: 'asc' };
    LIST_PAGE[m.id] = 1; render();
  });
  document.querySelectorAll('[data-page]').forEach(b => b.onclick = () => {
    LIST_PAGE[m.id] = Math.max(1, (LIST_PAGE[m.id] || 1) + (b.dataset.page === 'next' ? 1 : -1));
    render();
  });
  const add = $('#btnAdd'); if (add) add.onclick = () => openForm('新增 · ' + m.name, m.fields, {}, async v => { await api('/api/' + m.coll, 'POST', v); toast('已新增'); await reload(); });
  const ec = $('#emptyCta'); if (ec) ec.onclick = () => { if (m.noGenericAdd && m.actions && m.actions[0]) openAction(m, m.actions[0]); else if (add) add.click(); };
  document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
    const item = (DB[m.coll]||[]).find(x => x.id === b.dataset.edit);
    openForm('编辑 · ' + m.name, m.fields, item, async v => { await api('/api/' + m.coll + '/' + item.id, 'PUT', v); toast('已保存'); await reload(); });
  });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!(await confirmDlg('确认删除这条记录？删除后不可恢复。', '删除'))) return;
    await api('/api/' + m.coll + '/' + b.dataset.del, 'DELETE'); toast('已删除'); await reload();
  });
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { const mm = $('#moreMenu'); if (mm) mm.classList.remove('on'); openAction(m, m.actions[Number(b.dataset.act)]); });
  const moreBtn = $('#moreBtn');
  if (moreBtn) {
    moreBtn.onclick = (e) => { e.stopPropagation(); const mm = $('#moreMenu'); if (mm) mm.classList.toggle('on'); };
    document.onclick = (e) => { const mm = $('#moreMenu'); if (mm && !e.target.closest('.more-wrap')) mm.classList.remove('on'); };
  }
  document.querySelectorAll('[data-rowact]').forEach(b => b.onclick = async () => {
    const a = m.rowActions[Number(b.dataset.rowact)]; const payload = {};
    const row = (DB[m.coll] || []).find(x => x.id === b.dataset.id) || {};
    Object.keys(a.params).forEach(k => {
      const v = a.params[k];
      payload[k] = v === 'id' ? b.dataset.id : (typeof v === 'string' && v.startsWith('$') ? row[v.slice(1)] : v);
    });
    try { const d = await api('/api/action/' + a.action, 'POST', payload); toast((d && (d.msg || d.message)) || '已执行'); await reload(); } catch(e) { toast(e.message); }
  });
}

/* ---------------- 弹窗 ---------------- */
function openModal(title, body, buttons) {
  const mask = document.createElement('div'); mask.className = 'modal-mask'; mask.id = 'modalMask';
  mask.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"><div class="modal-head"><h3>' + esc(title) + '</h3><button class="close" id="mClose" aria-label="关闭">×</button></div>' +
    '<div class="modal-body">' + body + '</div><div class="modal-foot" id="mFoot"></div></div>';
  document.body.appendChild(mask);
  $('#mClose').onclick = closeModal;
  mask.onclick = e => { if (e.target === mask) closeModal(); };
  mask.onkeydown = e => { if (e.key === 'Escape') closeModal(); };
  const first = mask.querySelector('input,select,textarea'); if (first) setTimeout(() => first.focus(), 30);
  (buttons||[]).forEach(b => { const el = document.createElement('button'); el.className = 'btn ' + (b.cls||''); el.textContent = b.label; el.onclick = b.run; $('#mFoot').appendChild(el); });
  return mask;
}
function closeModal() { const m = $('#modalMask'); if (m) m.remove(); }
/* 自定义确认框（替代原生 confirm，与界面风格一致） */
function confirmDlg(text, okLabel, danger) {
  return new Promise(resolve => {
    const mask = openModal('请确认', '<p style="margin:0;line-height:1.7">' + esc(text) + '</p>', [
      { label: '取消', run: () => { closeModal(); resolve(false); } },
      { label: okLabel || '确认', cls: danger === false ? 'primary' : 'primary danger-solid', run: () => { closeModal(); resolve(true); } },
    ]);
    const c = $('#mClose'); if (c) c.onclick = () => { closeModal(); resolve(false); };
    mask.onclick = e => { if (e.target === mask) { closeModal(); resolve(false); } };
  });
}
function fieldHTML(f, val) {
  const v = val == null ? '' : val;
  const id = 'f_' + f.k;
  let input;
  if (f.t === 'textarea') input = '<textarea id="' + id + '">' + esc(v) + '</textarea>';
  else if (f.t === 'select') input = '<select id="' + id + '">' + f.o.map(o => {
    const ov = (o && typeof o === 'object') ? o.v : o;
    const ol = (o && typeof o === 'object') ? o.l : o;
    return '<option value="' + esc(ov) + '" ' + (String(v)===String(ov)?'selected':'') + '>' + esc(ol) + '</option>';
  }).join('') + '</select>';
  else input = '<input id="' + id + '" type="' + (f.t === 'number' ? 'number' : f.t === 'date' ? 'date' : f.t === 'password' ? 'password' : 'text') + '" value="' + esc(v) + '">';
  return '<div class="field ' + (f.full ? 'full' : '') + '"><label>' + esc(f.l) + '</label>' + input + '</div>';
}
function openForm(title, fields, values, onSubmit) {
  fields = resolveDyn(fields);
  const body = '<div class="form-grid">' + fields.map(f => fieldHTML(f, values ? values[f.k] : '')).join('') + '</div>';
  openModal(title, body, [
    { label:'取消', run: closeModal },
    { label:'保存', cls:'primary', run: async () => {
      const v = {}; fields.forEach(f => { const el = $('#f_' + f.k); v[f.k] = f.t === 'number' ? Number(el.value||0) : el.value.trim(); });
      try { await onSubmit(v); closeModal(); } catch(e) { toast(e.message); }
    } }
  ]);
}
function openAction(m, a) {
  a = Object.assign({}, a, { fields: resolveDyn(a.fields) });
  const body = a.fields.length ? '<div class="form-grid">' + a.fields.map(f => fieldHTML(f, '')).join('') + '</div>' : '<div class="tip">确认执行该操作？</div>';
  openModal(a.label, body, [
    { label:'取消', run: closeModal },
    { label:'开始执行', cls:'primary', run: async () => {
      const v = {}; if (a.params) Object.assign(v, a.params);
      a.fields.forEach(f => { const el = $('#f_' + f.k); if (!el) return; v[f.k] = f.t === 'number' ? Number(el.value||0) : el.value.trim(); });
      if (v.audioMode) { v.audio = { mode: v.audioMode }; delete v.audioMode; }
      if (fHas(v,'platforms')) v.platforms = String(v.platforms||'').split(/[,，]/).map(x=>x.trim()).filter(Boolean);
      try {
        const d = a.kind === 'create' ? await api('/api/' + a.coll, 'POST', v) : await api('/api/action/' + a.action, 'POST', v);
        if (d && d.csv) { const blob = new Blob(['\ufeff' + d.csv], { type:'text/csv;charset=utf-8' }); const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = d.filename || '导出.csv'; link.click(); }
        const text = d && d.content ? d.content : (d && d.csv ? '已导出 ' + d.count + ' 条问答（CSV 文件已下载）' : JSON.stringify(d, null, 2));
        const notice = d && d.notice ? '<div class="tip" style="margin-bottom:10px;white-space:pre-wrap">' + esc(d.notice) + '</div>' : '';
        closeModal(); await reload();
        openModal('执行结果', notice + '<div class="result">' + esc(text) + '</div>', [{ label:'关闭', cls:'primary', run: closeModal }]);
        toast('执行完成');
      } catch(e) { toast(e.message); }
    } }
  ]);
}
function fHas(o,k){ return Object.prototype.hasOwnProperty.call(o,k); }

/* ---------------- 平台控制台：租户管理 ---------------- */
function tenantsHTML() {
  const s = DB.settings || {};
  const pt = DB.__ctx && DB.__ctx.platformTts;
  return '<div class="page-head"><h1>租户管理</h1><p>开通企业、管理套餐与试用期，必要时进入查看</p></div>' +
    '<div class="panel box" style="margin-bottom:16px"><h3>平台语音合成（统一充）</h3>' +
    '<div class="tip" style="margin-bottom:12px">平台统一采购的 TTS：未自配服务商的商家自动走这里合成，按「合成字数」扣费（缓存复播不扣费）；商家自配后走自有账户，不扣字数。</div>' +
    '<div class="form-grid">' +
    '<div class="field"><label>服务商</label><select id="pttsProvider">' +
      [['', '未配置（不启用统一充）'], ['aliyun', '阿里 DashScope · CosyVoice'], ['volc', '火山引擎 · 语音合成'], ['openai', 'OpenAI 兼容接口'], ['custom', '自建 TTS 服务']]
        .map(function (o) { return '<option value="' + o[0] + '"' + ((s.ttsProvider || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>模型</label><input id="pttsModel" value="' + esc(s.ttsModel || '') + '" placeholder="cosyvoice-v3.5-flash"></div>' +
    '<div class="field"><label>火山 AppID（volc 专用）</label><input id="pttsAppId" value="' + esc(s.ttsAppId || '') + '" placeholder="火山应用 ID"></div>' +
    '<div class="field"><label>火山 Cluster（volc 专用）</label><input id="pttsCluster" value="' + esc(s.ttsCluster || '') + '" placeholder="volcano_tts"></div>' +
    '<div class="field"><label>接口地址（可选）</label><input id="pttsBaseUrl" value="' + esc(s.ttsBaseUrl || '') + '" placeholder="留空用官方默认"></div>' +
    '<div class="field"><label>API Key</label><input id="pttsApiKey" type="password" value="' + esc(s.ttsApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '<div class="field"><label>默认音色</label><input id="pttsVoice" value="' + esc(s.ttsVoice || '') + '" placeholder="longxiaochun / alloy"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="savePlatformTts">保存平台语音配置</button></div>' +
    '<div class="tip">当前：' + (pt ? '平台语音合成已启用（' + esc(s.ttsProvider || '') + '），未自配商家走平台合成扣字数' : '未启用 —— 商家只能自配服务商或浏览器朗读兜底') + '</div></div>' +
    '<div id="tenantsBody"><div class="empty">加载中…</div></div>';
}
function bindTenants() {
  const b = $('#savePlatformTts');
  if (b) b.onclick = async () => {
    try {
      await api('/api/saveSettings', 'POST', {
        ttsProvider: $('#pttsProvider').value,
        ttsModel: $('#pttsModel').value.trim(),
        ttsAppId: $('#pttsAppId').value.trim(),
        ttsCluster: $('#pttsCluster').value.trim(),
        ttsBaseUrl: $('#pttsBaseUrl').value.trim(),
        ttsApiKey: $('#pttsApiKey').value,
        ttsVoice: $('#pttsVoice').value.trim(),
      });
      toast('平台语音配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  loadTenants();
}

async function loadTenants() {
  try {
    const d = await api('/api/platform/overview');
    PLATFORM = d;
    $('#tenantsBody').innerHTML = tenantsBodyHTML(d);
    $('#btnNewTenant').onclick = openTenantForm;
    document.querySelectorAll('[data-enter]').forEach(b => b.onclick = () => enterTenant(b.dataset.enter, b.dataset.name));
    document.querySelectorAll('[data-toggle]').forEach(b => b.onclick = async () => {
      const status = b.dataset.status === '正常' ? '停用' : '正常';
      if (status === '停用' && !(await confirmDlg('停用后该企业所有账号将无法登录，确认停用？', '停用'))) return;
      await api('/api/platform/tenants/' + b.dataset.toggle, 'PATCH', { status });
      toast('已' + status); await loadTenants();
    });
    document.querySelectorAll('[data-renew]').forEach(b => b.onclick = () => openForm('续期 · ' + (b.dataset.name || ''), [F('days', '延长天数（30 = 一个月）', 'number')], { days: 30 }, async (v) => {
      const days = Number(v.days || 0);
      if (!days || days <= 0) throw new Error('请输入大于 0 的天数');
      const t = (PLATFORM.tenants || []).find(x => x.id === b.dataset.renew) || {};
      const base = t.trialEndsAt ? new Date(t.trialEndsAt) : new Date();
      const from = base.getTime() > Date.now() ? base : new Date();
      const end = new Date(from.getTime() + days * 86400000).toISOString();
      await api('/api/platform/tenants/' + b.dataset.renew, 'PATCH', { plan: '标准', status: '正常', trialEndsAt: end });
      toast('已续期 ' + days + ' 天'); await loadTenants();
    }));
    document.querySelectorAll('[data-pwd]').forEach(b => b.onclick = () => openForm('重置管理员密码 · ' + b.dataset.name,
      [F('password', '新密码（至少 6 位）', 'password', [], true)], {}, async v => {
        if (!v.password || v.password.length < 6) throw new Error('密码至少 6 位');
        const r = await api('/api/platform/tenants/' + b.dataset.pwd + '/reset-admin', 'POST', { password: v.password });
        toast(r.msg || '已重置'); await loadTenants();
      }));
    document.querySelectorAll('[data-del-tenant]').forEach(b => b.onclick = async () => {
      if (!(await confirmDlg('删除后该企业所有数据将不可恢复，确认删除「' + b.dataset.name + '」？', '删除'))) return;
      await api('/api/platform/tenants/' + b.dataset.delTenant, 'DELETE');
      toast('已删除'); await loadTenants();
    });
  } catch (e) { $('#tenantsBody').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

function tenantsBodyHTML(d) {
  const s = d.stats || {};
  const rows = (d.tenants || []).map(t => {
    const days = t.trialEndsAt ? Math.ceil((new Date(t.trialEndsAt) - Date.now()) / 86400000) : null;
    const expire = t.trialEndsAt ? String(t.trialEndsAt).slice(0, 10) + (days !== null ? '（' + (days > 0 ? '剩 ' + days + ' 天' : '已过期') + '）' : '') : '长期';
    const last = t.usage && t.usage.lastActiveAt ? String(t.usage.lastActiveAt).slice(0, 10) : '未登录';
    return '<tr>' +
      '<td><b>' + esc(t.name) + '</b><div class="muted mono">' + esc(t.id) + '</div></td>' +
      '<td>' + badge(t.plan) + '</td>' +
      '<td>' + (t.status === '正常' ? '<span class="badge ok">正常</span>' : '<span class="badge danger">停用</span>') + '</td>' +
      '<td>' + esc(expire) + '</td>' +
      '<td>' + (t.usage ? t.usage.docs : 0) + '</td>' +
      '<td>' + (t.usage ? t.usage.users : 0) + '</td>' +
      '<td>' + esc(last) + '</td>' +
      '<td class="ops">' + (t.id === 'platform'
        ? '<span class="muted">平台自身，不可停用</span>'
        : '<button data-enter="' + t.id + '" data-name="' + esc(t.name) + '">进入</button>' +
          '<button data-renew="' + t.id + '">续期</button>' +
          '<button data-pwd="' + t.id + '" data-name="' + esc(t.name) + '">重置密码</button>' +
          '<button data-toggle="' + t.id + '" data-status="' + t.status + '">' + (t.status === '正常' ? '停用' : '启用') + '</button>' +
          '<button class="danger" data-del-tenant="' + t.id + '" data-name="' + esc(t.name) + '">删除</button>') +
      '</td></tr>';
  }).join('');
  return '<div class="stats">' +
    '<div class="stat"><span>租户总数</span><b>' + (s.tenants || 0) + '</b><small>正常 ' + (s.activeTenants || 0) + ' 个</small></div>' +
    '<div class="stat"><span>账号总数</span><b>' + (s.users || 0) + '</b><small>在线会话 ' + (s.sessions || 0) + '</small></div>' +
    '<div class="stat"><span>数据记录</span><b>' + (s.docs || 0) + '</b><small>数据库 ' + Math.round((s.dbSize || 0) / 1024) + ' KB</small></div>' +
    '</div>' +
    '<div class="toolbar"><button class="btn primary" id="btnNewTenant">+ 开通新企业</button></div>' +
    '<div class="table-wrap"><table><thead><tr><th>企业</th><th>套餐</th><th>状态</th><th>到期</th><th>记录</th><th>账号</th><th>最近登录</th><th class="ops">操作</th></tr></thead>' +
    '<tbody>' + (rows || '<tr><td colspan="8" class="empty">还没有租户</td></tr>') + '</tbody></table></div>';
}

function openTenantForm() {
  openForm('开通新企业', [
    F('name', '企业名称', 'text', [], true),
    F('adminName', '管理员姓名'),
    F('adminUsername', '管理员账号'),
    F('adminPassword', '初始密码', 'password'),
    F('plan', '套餐', 'select', ['试用', '标准', '专业']),
    F('days', '试用天数', 'number'),
    F('demo', '初始数据', 'select', ['空数据（正式使用）', '带演示数据（用于演示）'])
  ], { plan: '试用', days: 14, demo: '空数据（正式使用）' }, async v => {
    if (!v.name || v.name.length < 2) throw new Error('请填写企业名称');
    if (!/^[a-zA-Z0-9_]{4,20}$/.test(v.adminUsername || '')) throw new Error('账号需为 4-20 位字母、数字或下划线');
    if (!v.adminPassword || v.adminPassword.length < 6) throw new Error('初始密码至少 6 位');
    const r = await api('/api/platform/tenants', 'POST', {
      name: v.name.trim(), adminName: v.adminName, adminUsername: v.adminUsername.trim(),
      adminPassword: v.adminPassword, plan: v.plan || '试用', demo: String(v.demo).indexOf('演示') === 0
    });
    await loadTenants();
    setTimeout(() => openModal('企业已开通', '<div class="result">企业：' + esc(r.name) + '\n登录地址：' + location.origin + '\n管理员账号：' + esc(v.adminUsername) + '\n初始密码：' + esc(v.adminPassword) + '\n\n请把以上信息交给客户，并提醒首次登录后立即修改密码。</div>',
      [{ label: '知道了', cls: 'primary', run: closeModal }]), 300);
  });
}

/** 平台超管进入某租户（保留原 token，可随时退出） */
async function enterTenant(id, name) {
  try {
    const r = await api('/api/platform/tenants/' + id + '/enter', 'POST', {});
    localStorage.setItem('og_orig', TOKEN);
    TOKEN = r.token;
    localStorage.setItem('og_token', TOKEN);
    await reload();
    CURRENT = 'dashboard';
    location.hash = '/dashboard';
    render();
    toast('已进入：' + name);
  } catch (e) { toast(e.message); }
}
async function exitImpersonate() {
  const orig = localStorage.getItem('og_orig');
  if (!orig) { renderLogin(); return; }
  TOKEN = orig;
  localStorage.setItem('og_token', TOKEN);
  localStorage.removeItem('og_orig');
  await reload();
  CURRENT = 'tenants';
  location.hash = '/tenants';
  render();
  toast('已返回平台控制台');
}

/* ---------------- 平台控制台：审计日志 ---------------- */
function auditHTML() {
  return '<div class="page-head"><h1>审计日志</h1><p>记录谁在什么时候做了什么操作</p></div>' +
    '<div id="auditBody"><div class="empty">加载中…</div></div>';
}
function bindAudit() { loadAudit(); }
async function loadAudit() {
  try {
    const list = await api('/api/audit?limit=300');
    const rows = (list || []).map(a => '<tr>' +
      '<td class="mono">' + esc(String(a.at).replace('T', ' ').slice(0, 19)) + '</td>' +
      '<td>' + esc(a.username || '-') + '</td>' +
      '<td>' + esc(a.role || '-') + '</td>' +
      '<td>' + esc(a.module || '-') + '</td>' +
      '<td><b>' + esc(a.action || '-') + '</b></td>' +
      '<td class="mono">' + esc(cut(a.target || '', 40)) + '</td>' +
      '<td class="muted">' + esc(cut(a.detail || '', 60)) + '</td>' +
      '<td class="mono">' + esc(cut(a.ip || '-', 18)) + '</td>' +
      '</tr>').join('');
    $('#auditBody').innerHTML = '<div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>角色</th><th>模块</th><th>操作</th><th>对象</th><th>详情</th><th>IP</th></tr></thead>' +
      '<tbody>' + (rows || '<tr><td colspan="8" class="empty">暂无记录</td></tr>') + '</tbody></table></div>' +
      '<div class="tip">日志按时间倒序，最多显示最近 300 条。平台超管可看到全部租户，企业管理员只能看到本企业。</div>';
  } catch (e) { $('#auditBody').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}
let PLATFORM = { tenants: [] };

/* ---------------- 启动 ---------------- */
window.addEventListener('message', async function (e) {
  if (!e.data || e.data.type !== 'douyin-auth-done') return;
  toast(e.data.ok ? (e.data.message || '抖音授权成功') : ('授权失败：' + (e.data.message || '')));
  await reload();
  if (e.data.ok) navigate('douyin');
});

window.addEventListener('hashchange', () => {
  const t = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  if (t && byId(t) && t !== CURRENT) { CURRENT = t; SEARCH = ''; render(); }
});

(async function init() {
  const saved = localStorage.getItem('og_token');
  if (!saved) return renderLogin();
  TOKEN = saved;
  try {
    const me = await api('/api/me');
    CTX = me; USER = me.user;
    await reload();
    const target = (location.hash || '').replace(/^#\/?/, '');
    CURRENT = (target && byId(target)) ? target : (isPlatform() ? 'tenants' : 'dashboard');
    render();
    $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
  } catch (e) {
    localStorage.removeItem('og_token');
    TOKEN = ''; CTX = null; USER = null;
    renderLogin();
  }
})();

/* 头像菜单：退出登录 */
document.addEventListener('click', async (ev) => {
  if (!ev.target || ev.target.id !== 'avatar') return;
  if (!TOKEN) return;
  if (ev.shiftKey) { // Shift + 点击直接退出，避免误触
    try { await api('/api/logout', 'POST', {}); } catch (e) {}
    localStorage.removeItem('og_token'); localStorage.removeItem('og_orig');
    TOKEN = ''; CTX = null; USER = null; DB = {};
    renderLogin();
    toast('已退出登录');
  } else {
    toast('当前账号：' + (CTX && CTX.user ? CTX.user.username + ' · ' + CTX.user.role : '') + '（Shift+点击头像可退出）');
  }
});
