/* 智讯云播 Zhixun LiveCloud — 前端业务系统 */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (v, n) => { const s = String(v == null ? '' : v); return s.length > n ? s.slice(0, n) + '…' : s; };

let DB = {}, USER = null, TOKEN = '', CURRENT = 'dashboard', SEARCH = '', CTX = null, BRAND = null;
let MUST_CHANGE = false;      // 初始口令未修改：为 true 时只允许改密
const isPlatform = () => !!(CTX && CTX.isPlatform);
const myRole = () => (CTX && CTX.user ? CTX.user.role : '');
const canAdmin = () => ['平台超管','超级管理员','企业管理员'].includes(myRole());
function applyBrandTheme(b) {
  BRAND = b || BRAND;
  if (!BRAND) return;
  if (BRAND.primaryColor && /^#[0-9a-fA-F]{3,8}$/.test(BRAND.primaryColor)) {
    document.documentElement.style.setProperty('--brand', BRAND.primaryColor);
  }
  if (BRAND.name) {
    document.title = BRAND.name + ' · AI 直播语音中控';
    const logoB = document.querySelector('.sidebar .logo b');
    const logoS = document.querySelector('.sidebar .logo span');
    if (logoB) logoB.textContent = BRAND.name;
    if (logoS) logoS.textContent = BRAND.slogan || 'AI 直播语音中控';
  }
}
async function loadPublicBrand() {
  try {
    const qs = new URLSearchParams(location.search);
    const code = qs.get('brand') || '';
    const r = await fetch('/api/brand' + (code ? ('?brand=' + encodeURIComponent(code)) : ''));
    const j = await r.json().catch(() => null);
    if (j && j.code === 200 && j.data) applyBrandTheme(j.data);
  } catch (e) { /* ignore */ }
}

async function api(url, method, data) {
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
}
async function reload() { DB = await api('/api/bootstrap'); CTX = DB.__ctx || null; if (CTX && CTX.user) USER = Object.assign({}, USER, CTX.user); if (CTX && CTX.brand) applyBrandTheme(CTX.brand); render(); }
function toast(msg) {
  const old = $('.toast'); if (old) old.remove();
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg;
  document.body.appendChild(d); setTimeout(() => d.remove(), 2600);
}
function badge(v) {
  const s = String(v || '');
  const cls = /完成|成功|已收录|已激活|可用|启用|已发布|高意向|新线索/.test(s) ? 'ok'
    : /进行中|执行中|待发布|未开始|训练中|跟进中|分析中/.test(s) ? 'warn'
    : /失败|未收录|未激活|停用|暂停/.test(s) ? 'danger' : '';
  return '<span class="badge ' + cls + '">' + esc(s) + '</span>';
}

/* ---------------- 模块定义 ---------------- */
const F = (k, l, t, o, full) => ({ k, l, t: t || 'text', o: o || [], full: !!full });
const MODULES = [
  { id: 'dashboard', name: '首页与数据中心', group: '总览', desc: '直播位、时长余额、本场播报与最近任务', custom: 'dashboard' },

  { id: 'console', name: '播控台', group: 'AI直播', desc: '开播、暂停、下一句、整点报时与冷场插话', custom: 'console' },
  { id: 'hub', name: '云播控', group: 'AI直播', desc: 'WebSocket 指令流、播放器接入、五类互动语与段末等待对齐', custom: 'hub' },

  { id: 'tasks', name: '开播任务', group: 'AI直播', coll: 'liveTasks', desc: '一个任务 = 直播位 + 话术 + 音色 + 播控参数',
    cols: [F('name','任务名'),F('platform','平台'),F('mode','模式'),F('language','语言'),F('status','状态')],
    fields: [F('name','任务名'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站']),F('liveUrl','直播间地址'),F('roomId','房间号'),F('mode','模式','select',['全自动','仅提词']),F('language','语言','select',['中文','英语','日语','韩语','泰语','越南语','马来语','印尼语','西班牙语','俄语','法语','德语']),F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),F('status','状态','select',['未开播','直播中','已暂停','已结束']),F('scriptId','关联话术 ID（选填）'),F('customerPrompt','AI 人设/发挥指令（选填）','textarea',[],true)],
    actions: [
      { label:'新建开播任务', action:'saveLiveTask', fields:[
        F('name','任务名'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站']),
        F('liveUrl','直播间地址（可留空，先建后填）'),F('roomId','房间号'),
        F('mode','模式','select',['全自动','仅提词']),
        F('language','语言','select',['中文','英语','日语','韩语','泰语','越南语','马来语','印尼语','西班牙语','俄语','法语','德语']),
        F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),
        F('customerPrompt','AI 人设/发挥指令（选填）','textarea',[],true),
        F('streamText','话术文案（按【小标题】自动分段）','textarea',[],true)
      ] },
      { label:'从话术库建任务', action:'saveLiveTask', fields:[F('name','任务名'),F('scriptId','话术 ID（在「智能话术」里复制）'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站'])] }
    ],
    rowActions: [{ label:'开播', action:'startLiveTask', params:{ id:'id' } },{ label:'关播', action:'stopLiveTask', params:{ id:'id' } }] },

  { id: 'live', name: '直播位', group: 'AI直播', coll: 'liveSeats', desc: '直播位管理、续费激活、卡密绑位与直播时长',
    cols: [F('name','直播位'),F('phone','绑定手机'),F('status','状态'),F('expiry','有效期'),F('hours','时长(小时)'),F('remark','备注')],
    fields: [F('name','直播位名称'),F('phone','绑定手机'),F('status','状态','select',['已激活','未激活','已停用']),F('expiry','有效期','date'),F('hours','直播时长','number'),F('remark','备注','text',[],true)],
    actions: [{ label:'在线购买套餐', customFn:'openPackageCheckout' }],
    rowActions: [{ label:'激活', action:'activateSeat', params:{ id:'id' } }] },

  { id: 'scripts', name: '智能话术', group: 'AI直播', coll: 'scripts', desc: '结构化话术（多版本·分段）、合规自检与人工改写',
    cols: [F('scene','场景'),F('product','产品/主题'),F('content','话术内容'),F('createdAt','生成时间')],
    fields: [F('scene','场景','select',['带货直播','团购直播','普通直播','私域引流','改写文案']),F('product','产品/主题'),F('content','话术内容','textarea',[],true)],
    actions: [
      { label:'结构化话术（多版本·分段）', action:'generateScriptPro', fields:[
        F('scene','直播类型','select',['带货直播','团购直播','普通直播','私域引流']),
        F('platform','平台','select',['抖音','视频号','快手','小红书']),
        F('product','产品 / 主题'),F('selling','核心卖点'),F('price','价格 / 福利（可留空）'),
        F('count','生成版本数（1-5）','number'),F('group','群名（私域场景用）'),F('industry','行业（选填）')
      ] },
      { label:'话术合规自检', action:'auditScriptText', fields:[
        F('text','粘贴话术（留空则用下面 ID）','textarea',[],true),F('id','已有话术 ID（选填）'),
        F('ignoreSoft','是否忽略「限时/名额」类提示','select',['否','是'])
      ] },
      { label:'载入私域引流样板', action:'privateAiTemplate', fields:[F('product','主题'),F('group','群名'),F('industry','行业（选填）')] },
      { label:'AI 生成话术', action:'generateScript', fields:[F('scene','直播类型','select',['带货直播','团购直播','普通直播']),F('product','产品 / 主题'),F('prompt','补充要求','textarea',[],true)] },
      { label:'AI 改写文案', action:'rewriteScript', fields:[F('product','产品 / 主题'),F('content','原话术','textarea',[],true)] },
      { label:'直播参数设置（按平台）', action:'saveLiveConfig', fields:[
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
      { label:'查看平台能力表', action:'platformCaps', fields:[] }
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
      { label:'兑换卡密', action:'redeemCard', fields:[F('code','卡密','text',[],true),F('seatId','绑定直播位名称或ID（选填）')] }
    ] },

  { id: 'seatCards', name: '直播位卡', group: 'AI直播', coll: 'seatCards', desc: '位卡充值、上级派发、兑换与使用记录',
    cols: [F('code','卡号'),F('source','来源'),F('quota','额度(小时)'),F('status','状态'),F('createdAt','创建时间')],
    fields: [F('code','卡号'),F('source','来源','select',['上级派发','充值购买']),F('quota','额度','number'),F('status','状态','select',['未使用','已使用'])],
    actions: [{ label:'发卡（派发给下级）', action:'issueSeatCard', fields:[F('quota','额度(小时)','number'),F('source','来源','select',['上级派发','充值购买'])] }],
    rowActions: [{ label:'兑换', action:'redeemSeatCard', params:{ id:'id' } }] },

  { id: 'finance', name: '时长与算力账单', group: 'AI直播', coll: 'ledgers', desc: '直播时长、算力、点数与余额收支明细，支持在线购包与卡密兑换',
    cols: [F('type','类型'),F('direction','方向'),F('amount','数量'),F('reason','事由'),F('createdAt','时间')],
    fields: [F('type','类型','select',['直播时长','算力','点数','余额']),F('direction','方向','select',['收入','支出']),F('amount','数量','number'),F('reason','事由')],
    actions: [{ label:'在线购买套餐', customFn:'openPackageCheckout' }] },

  { id: 'synthetic', name: '合成音频明细', group: 'AI直播', coll: 'syntheticLedgers', desc: '话术字数、合成时长与音频任务明细',
    cols: [F('title','标题'),F('script','话术场景'),F('chars','字数'),F('duration','时长'),F('status','状态'),F('createdAt','时间')],
    fields: [F('title','标题'),F('script','话术场景'),F('chars','字数','number'),F('duration','时长'),F('status','状态','select',['合成完成','合成中','失败'])],
    actions: [{ label:'生成合成任务（扣合成字数）', action:'generateSyntheticAudio', fields:[F('title','标题'),F('script','话术场景','select',['带货直播','团购直播','普通直播']),F('content','话术内容','textarea',[],true),F('voice','音色')] }] },

  { id: 'douyin', name: '平台授权', group: 'AI直播', desc: '抖音开放平台 OAuth 授权、令牌管理与账号落库', custom: 'douyin' },
  { id: 'clients', name: '客户端与虚拟声卡', group: 'AI直播', desc: 'Android / iOS 原生壳打包配置与 Windows VB-CABLE 虚拟声卡接声指引', custom: 'clients' },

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
  { id: 'oem', name: 'OEM 品牌与支付', group: '平台', desc: '白标多品牌域名/配额/客户端配置与商业化支付通道设置', custom: 'oem', platformOnly: true },
  { id: 'audit', name: '审计日志', group: '平台', desc: '谁在什么时候做了什么操作', custom: 'audit', platformOnly: true },
];
const GROUPS = ['总览', 'AI直播', '系统', '平台'];
const byId = (id) => MODULES.find(m => m.id === id);
/** 平台超管只看平台模块；企业用户看不到平台模块 */
const visibleModules = () => MODULES.filter(m => (isPlatform() ? !!m.platformOnly : !m.platformOnly));

/* ---------------- 登录 ---------------- */
function renderLogin() {
  $('#appRoot').style.display = 'none';
  let tab = 'login';
  const draw = () => {
    const bName = (BRAND && BRAND.name) || '智讯云播';
    const bSlogan = (BRAND && BRAND.slogan) || '智讯网络科技 · 直播语音中控';
    const tr = (BRAND && BRAND.trial) || { days: 3, liveHours: 2, ttsChars: 20000 };
    const brandCode = (BRAND && BRAND.code) || new URLSearchParams(location.search).get('brand') || '';
    $('#loginRoot').innerHTML = '<div class="login-page"><div class="login-card">' +
      '<h1>' + esc(bName) + '</h1><p>' + esc(bSlogan) + '</p>' +
      '<div class="login-tabs"><button data-tab="login" class="' + (tab === 'login' ? 'on' : '') + '">登录</button>' +
      '<button data-tab="reg" class="' + (tab === 'reg' ? 'on' : '') + '">免费开通</button></div>' +
      (tab === 'login'
        ? '<div class="field"><label>账号</label><input id="lu" autocomplete="username" placeholder="请输入登录账号"></div>' +
          '<div class="field"><label>密码</label><input id="lp" type="password" autocomplete="current-password" placeholder="请输入密码"></div>' +
          '<button class="btn primary" id="loginBtn">登 录</button>'
        : '<div class="field"><label>企业名称 <i>*</i></label><input id="rc" placeholder="如：成都云帆科技有限公司"></div>' +
          '<div class="field"><label>联系人</label><input id="rn" placeholder="您的称呼"></div>' +
          '<div class="field"><label>手机号</label><input id="rp" placeholder="选填，便于平台联系"></div>' +
          '<div class="field"><label>登录账号 <i>*</i></label><input id="ru" placeholder="4-20 位字母、数字或下划线"></div>' +
          '<div class="field"><label>密码 <i>*</i></label><input id="rw" type="password" placeholder="10 位以上（含大小写与数字）"></div>' +
          '<button class="btn primary" id="regBtn">开通试用（' + (tr.days || 3) + ' 天）</button>') +
      '<div class="tip">' + (tab === 'login' ? ('忘记密码请联系企业管理员' + (BRAND && BRAND.supportContact ? (' · 客服 ' + esc(BRAND.supportContact)) : '或平台客服。')) : ('开通即送 ' + (tr.liveHours || 2) + ' 小时直播时长 + ' + (tr.ttsChars || 20000) + ' 合成字符，' + (tr.days || 3) + ' 天免费体验。')) + '</div>' +
      '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--line);text-align:center">' +
        '<a href="/app.html' + (brandCode ? ('?brand=' + encodeURIComponent(brandCode)) : '') + '" style="font-size:13px;font-weight:600;color:var(--brand)">📱 进入移动端 APP (H5) 预览台 →</a>' +
      '</div>' +
      '</div></div>';
    document.querySelectorAll('.login-tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; draw(); });
    if (tab === 'login') $('#loginBtn').onclick = async () => {
      try {
        const d = await api('/api/login', 'POST', { username: $('#lu').value.trim(), password: $('#lp').value });
        await enter(d);
      } catch (e) { toast(e.message); }
    };
    else $('#regBtn').onclick = async () => {
      try {
        const d = await api('/api/register', 'POST', {
          companyName: $('#rc').value.trim(), contactName: $('#rn').value.trim(),
          phone: $('#rp').value.trim(), username: $('#ru').value.trim(), password: $('#rw').value,
          brandCode
        });
        toast('开通成功，欢迎使用');
        await enter(d);
      } catch (e) { toast(e.message); }
    };
  };
  draw();
  if (!BRAND) loadPublicBrand().then(() => { if (!TOKEN) draw(); });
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
      '<div class="nav-item ' + (m.id === CURRENT ? 'active' : '') + '" data-id="' + m.id + '"><span class="dot"></span>' + esc(m.name) + '</div>'
    ).join('') + '</div>';
  }).join('');
  document.querySelectorAll('.nav-item').forEach(el => el.onclick = () => navigate(el.dataset.id));
}
function navigate(id) { CURRENT = id; SEARCH = ''; if (location.hash !== '#/' + id) location.hash = '/' + id; renderNav(); render(); }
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
    ? '<div class="trial-bar">试用期还剩 ' + Math.max(0, CTX.tenant.daysLeft) + ' 天，购买正式套餐或兑换卡密可立即延长。' +
      ' <button class="btn mini primary" id="trialBuyBtn" style="margin-left:8px">立即购买套餐</button></div>' : '';
  if (m.custom === 'dashboard') c.innerHTML = banner + trial + dashboardHTML();
  else if (m.custom === 'console') c.innerHTML = banner + trial + consoleHTML();
  else if (m.custom === 'hub') c.innerHTML = banner + trial + hubHTML();
  else if (m.custom === 'clients') c.innerHTML = banner + trial + clientsHTML();
  else if (m.custom === 'system') c.innerHTML = banner + systemHTML();
  else if (m.custom === 'douyin') c.innerHTML = banner + douyinHTML();
  else if (m.custom === 'reply') c.innerHTML = banner + replyHTML();
  else if (m.custom === 'users') c.innerHTML = banner + usersHTML();
  else if (m.custom === 'tenants') c.innerHTML = banner + tenantsHTML();
  else if (m.custom === 'oem') c.innerHTML = banner + oemHTML();
  else if (m.custom === 'audit') c.innerHTML = banner + auditHTML();
  else if (m.custom === 'billing') c.innerHTML = banner + billingHTML();
  else if (m.custom === 'security') c.innerHTML = banner + securityHTML();
  else c.innerHTML = banner + trial + listHTML(m);
  bindPage(m);
  const ei = $('#exitImpersonate'); if (ei) ei.onclick = exitImpersonate;
  const tb = $('#trialBuyBtn'); if (tb) tb.onclick = openPackageCheckout;
}
$('#noticeBtn').onclick = showNotices;

async function doLogout() {
  if (!confirm('确认退出登录？')) return;
  try { await api('/api/logout', 'POST', {}); } catch (e) { }
  localStorage.removeItem('og_token');
  localStorage.removeItem('og_orig');
  TOKEN = ''; CTX = null; USER = null; DB = {};
  renderLogin();
  toast('已退出登录');
}
$('#logoutBtn').onclick = doLogout;

/* ---------------- 仪表盘 ---------------- */
function dashboardHTML() {
  const n = (k) => (DB[k] || []).length;
  const bal = (t) => (DB.ledgers || []).filter(x => x.type === t)
    .reduce((s, x) => s + (x.direction === '收入' ? 1 : -1) * Number(x.amount || 0), 0);
  const tasks = DB.liveTasks || [];
  const live = tasks.filter(t => t.status === '直播中');
  const cards = [
    ['直播位', n('liveSeats'), '可用的开播席位'],
    ['直播中', live.length, '正在跑的任务'],
    ['直播时长', bal('直播时长').toFixed(1), '小时（余额）'],
    ['音色库', n('voiceClones'), '主播 / 助播'],
    ['话术', n('scripts'), '可复用的稿子'],
    ['播报记录', n('livePlayLogs'), '话术 / 报时 / 插话']
  ];
  const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000); days.push(d.toISOString().slice(0, 10)); }
  const series = days.map(d => (DB.livePlayLogs || []).filter(x => String(x.createdAt || '').slice(0, 10) === d).length);
  const max = Math.max(1, ...series);
  const bars = days.map((d, i) => '<div class="bar" style="height:' + Math.max(6, series[i] / max * 120) + 'px" title="' + d + '：' + series[i] + ' 条"><span>' + d.slice(5) + '</span></div>').join('');
  const recent = (DB.livePlayLogs || []).slice(0, 6).map(x =>
    '<tr><td>' + esc(cut(x.task || '', 18)) + '</td><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 50)) + '</td></tr>').join('');
  return '<div class="page-head"><h1>直播语音中控</h1><p>' + esc((DB.settings || {}).slogan || '一人控多场：话术、音色、报时、插话都在这里') + '</p></div>' +
    '<div class="stats">' + cards.map(c => '<div class="stat"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[2] + '</small></div>').join('') + '</div>' +
    '<div class="grid2"><div class="panel box"><h3>近 7 天播报量</h3><div class="bars">' + bars + '</div></div>' +
    '<div class="panel box"><h3>快捷入口</h3><div class="quick">' +
    ['console', 'tasks', 'scripts', 'voice', 'cards', 'finance'].map(id => '<button data-go="' + id + '">' + esc(byId(id).name) + '</button>').join('') +
    '</div><h3 style="margin-top:24px">最近播报</h3><div class="table-wrap"><table><thead><tr><th>任务</th><th>类型</th><th>内容</th></tr></thead><tbody>' +
    (recent || '<tr><td colspan="3" class="empty">还没有播报记录，先去「播控台」开一场</td></tr>') + '</tbody></table></div></div></div>';
}
function bindDashboard() {
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => navigate(b.dataset.go));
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
  return '<div class="page-head"><h1>云播控</h1><p>服务端决定「播什么」，播放器只负责出声。这里看实时指令流与多平台弹幕直连状态</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="hRefresh">刷新</button>' +
    '<select id="hTask" style="min-width:250px">' + (opts || '<option value="">还没有开播任务</option>') + '</select>' +
    '<button id="hPlayer">打开播放器</button><button id="hBarrage">弹幕直连采集</button><button id="hBullet">模拟一条弹幕</button>' +
    '<button id="hPush">手动插播</button><button id="hSignCfg">网关签名配置</button></div>' +
    '<div id="hubBody"><div class="panel box"><p class="muted">加载中…</p></div></div>';
}

function openBarrageConnectModal(taskId) {
  if (!taskId) return toast('先建一个开播任务');
  openModal('多平台实时弹幕直连采集（13 平台支持）',
    '<div class="tip">支持直接粘贴抖音/B站/快手/视频号/淘宝/拼多多/京东/小红书手机分享口令或直播间链接。B站支持服务端原生 WSS 直连，抖音可配 SignWSS 网关或使用浏览器弹幕伴侣脚本。</div>' +
    '<div class="f"><label>分享口令 / 直播间链接 / 房间号</label><input id="bcUrl" placeholder="例如：https://live.bilibili.com/21452505 或 抖音分享口令"></div>' +
    '<div class="f"><label>采集模式</label><select id="bcMode"><option value="auto">自动识别（推荐）</option><option value="native-ws">B站原生二进制 WSS</option><option value="sign-wss">抖音 SignWSS 协议直连</option><option value="companion">13 平台浏览器伴侣脚本 / 本地桥接</option></select></div>' +
    '<div id="bcResult" class="tip" style="display:none;margin-top:10px"></div>',
    [
      { label: '解析链接', run: async () => {
        try {
          const r = await api('/api/barrage/parse-url', 'POST', { url: $('#bcUrl').value.trim() });
          const box = $('#bcResult'); box.style.display = 'block';
          box.innerHTML = '已识别：<b>' + esc(r.platformName) + '</b> · 房间号 <code>' + esc(r.roomId) + '</code> · 推荐模式 <code>' + esc(r.recommendedMode) + '</code>';
        } catch (e) { toast(e.message); }
      }},
      { label: '启动直连 / 生成伴侣脚本', cls: 'primary', run: async () => {
        try {
          const r = await api('/api/barrage/start', 'POST', {
            taskId, shareUrl: $('#bcUrl').value.trim(), mode: $('#bcMode').value
          });
          const box = $('#bcResult'); box.style.display = 'block';
          box.innerHTML = '<div>状态：<b>' + esc(r.status) + '</b>（模式 <code>' + esc(r.mode) + '</code>' + (r.lastError ? ' · ' + esc(r.lastError) : '') + '）</div>' +
            '<div style="margin-top:8px"><a class="btn primary" href="' + esc(r.companionUrl) + '" target="_blank" rel="noopener">下载 Tampermonkey 伴侣脚本</a></div>' +
            '<div style="margin-top:8px;font-size:11px">本地桥接命令：<code>' + esc(r.cliCommand || '') + '</code></div>';
          toast('已启动弹幕采集通道');
          loadHub();
        } catch (e) { toast(e.message); }
      }},
      { label: '关闭', run: closeModal }
    ]);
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
  const bg = $('#hBarrage');
  if (bg) bg.onclick = () => openBarrageConnectModal(sel && sel.value);
  const sc = $('#hSignCfg');
  if (sc) sc.onclick = async () => {
    let cur = {};
    try { const cat = await api('/api/barrage/catalog'); cur = (cat && cat.config) || {}; } catch (e) {}
    openForm('抖音 SignWSS 签名网关配置', [
      F('barrageSignApiUrl', 'SignWSS 签名接口地址'),
      F('barrageSignApiKey', '签名接口密钥（留空或******不改）', 'password'),
      F('barrageAutoReply', '弹幕采集后自动 AI 语音回复', 'select', ['true', 'false'])
    ], {
      barrageSignApiUrl: cur.barrageSignApiUrl || '',
      barrageSignApiKey: cur.barrageSignApiKey || '',
      barrageAutoReply: cur.barrageAutoReply === false ? 'false' : 'true'
    }, async v => {
      try {
        await api('/api/barrage/config', 'POST', {
          barrageSignApiUrl: v.barrageSignApiUrl,
          barrageSignApiKey: v.barrageSignApiKey,
          barrageAutoReply: v.barrageAutoReply !== 'false'
        });
        toast('弹幕签名配置已保存');
        loadHub();
      } catch (e) { toast(e.message); }
    });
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
  let proto, sess, bStatus, bCat;
  const selId = ($('#hTask') && $('#hTask').value) || '';
  try {
    const ab = await Promise.all([
      api('/api/live/protocol'),
      api('/api/live/sessions'),
      api('/api/barrage/status?taskId=' + encodeURIComponent(selId)).catch(() => ({ collectors: [] })),
      api('/api/barrage/catalog').catch(() => ({ platforms: [], config: {} }))
    ]);
    proto = ab[0]; sess = ab[1]; bStatus = ab[2] || {}; bCat = ab[3] || {};
  } catch (e) { box.innerHTML = '<div class="panel box"><p class="muted">加载失败：' + esc(e.message) + '</p></div>'; return; }
  const st = proto.hub || {}, P = proto.protocol || {}, I = proto.interaction || {}, T = proto.tts || {};
  const kindRows = Object.keys(I.kindNames || {}).map(k =>
    '<tr><td>' + esc(I.kindNames[k]) + '</td><td><code>' + esc(k) + '</code></td><td>' +
    ((I.defaults && I.defaults.minIntervalMs && I.defaults.minIntervalMs[k]) || 0) + ' ms</td><td>' +
    ((I.defaults && I.defaults.maxPerMinute && I.defaults.maxPerMinute[k]) || 0) + ' 次/分</td></tr>').join('');
  const collectors = bStatus.collectors || [];
  const barrageRows = collectors.map(c =>
    '<tr><td><b>' + esc(c.platformName || c.platform) + '</b><div class="muted" style="font-size:11px">房间 ' + esc(c.roomId || '伴侣采集') + '</div></td>' +
    '<td><code>' + esc(c.mode) + '</code></td>' +
    '<td>' + badge(c.status) + (c.lastError ? '<div class="fail-t" style="font-size:11px">' + esc(cut(c.lastError, 40)) + '</div>' : '') + '</td>' +
    '<td>' + (c.stats ? c.stats.total : 0) + '（问答 ' + (c.stats ? c.stats.reply : 0) + ' · 礼物 ' + (c.stats ? c.stats.gift : 0) + '）</td>' +
    '<td><button data-bstop="' + esc(c.taskId) + '">停止采集</button></td></tr>').join('');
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
      '<div class="kv"><span>TTS</span><b>' + (T.configured ? '已配置 · ' + esc(T.provider || '') + (T.model ? ' (' + esc(T.model) + ')' : '') : '未配置（纯文本降级）') + '</b></div>' +
      '<div class="kv"><span>AI 实时改写 / 翻译</span><b>' + (proto.aiConfigured ? '已接入 · 实时改写 + 10 语种翻译' : '本地模板兜底（未配 AI Key）') + '</b></div>' +
      '<div class="kv"><span>智能缓存 / 计费字符</span><b>命中 ' + (st.ttsCacheHits || 0) + ' 次 · 计费 ' + (st.ttsBillableChars || 0) + ' 字符 · AI改写 ' + (st.aiRewrites || 0) + ' 次</b></div>' +
      '<div class="kv"><span>碎音频处理</span><b>' + (proto.hasFfmpeg ? '已检出 ffmpeg（全格式转码）' : '零依赖 WAV + 浏览器自动转码') + '</b></div>' +
      '<div class="kv"><span>占位符</span><b>' + esc((I.placeholders || []).join(' ')) + '</b></div>' +
      '<div class="tip" style="margin-top:10px">' + esc(T.hint || '填 ttsProvider + ttsApiKey 后，播报会从文字稿变成真实音频。') + '</div>' +
      '<div class="quick" style="margin-top:12px"><button id="hProto">查看完整协议</button></div>' +
    '</div></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>多平台实时弹幕直连采集（已支持 ' + ((bCat.platforms || []).length || 13) + ' 个直播平台）</h3>' +
      '<div class="tip">SignWSS 网关：<b>' + ((bCat.config && bCat.config.signConfigured) ? '已配置' : '未配置（可用 B站原生直连 或 13平台浏览器伴侣脚本）') + '</b>' +
      (bStatus.companionUrl ? ' · <a href="' + esc(bStatus.companionUrl) + '" target="_blank" rel="noopener">下载当前任务 Tampermonkey 伴侣脚本</a>' : '') + '</div>' +
      '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>平台 / 房间</th><th>采集模式</th><th>通道状态</th><th>已采弹幕</th><th>操作</th></tr></thead><tbody>' +
      (barrageRows || '<tr><td colspan="5" class="empty">还没有启动弹幕直连，点击顶部「弹幕直连采集」粘贴直播间链接即可开始</td></tr>') +
      '</tbody></table></div></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>五类互动语与节流</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>类型</th><th>kind</th><th>最小间隔</th><th>每分钟上限</th></tr></thead><tbody>' + kindRows + '</tbody></table></div></div>' +
    '<div class="panel box" style="margin-top:16px"><h3>实时会话</h3>' +
      '<div class="table-wrap"><table><thead><tr><th>任务</th><th>状态</th><th>播放器</th><th>模式</th><th>seq</th><th>已播</th><th>弹幕</th><th>错误</th><th>当前播报</th><th>操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="10" class="empty">还没有播放器接入。到「播控台」点「打开云播放器」，或直接访问 /player.html?taskId=…</td></tr>') +
      '</tbody></table></div></div>';

  document.querySelectorAll('[data-bstop]').forEach(b => b.onclick = async () => {
    try { await api('/api/barrage/stop', 'POST', { taskId: b.dataset.bstop }); toast('已停止弹幕采集'); loadHub(); }
    catch (e) { toast(e.message); }
  });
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
    '<button class="btn primary" id="cStart">开播</button><button id="cPause">暂停</button><button id="cResume">恢复</button>' +
    '<button id="cNext">下一句</button><button id="cSkip">跳过</button><button class="btn danger" id="cStop">关播</button>' +
    '<button id="cNew">新建任务</button><button id="cPlayer">打开云播放器</button></div>' +
    '<div id="consoleBody"><div class="panel box"><p class="muted">选择任务后加载播控状态</p></div></div>';
}

function bindConsole() {
  const sel = $('#cTask');
  if (sel) sel.onchange = () => { LIVE_ID = sel.value; loadConsole(); };
  const act = (id, action, extra) => {
    const b = $(id); if (!b) return;
    b.onclick = async () => {
      if (!LIVE_ID) return toast('先建一个开播任务');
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
  act('#cStop', 'stopLiveTask');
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
  const segs = (v.segments || []).map(s =>
    '<div class="seg' + (s.index === v.cursor ? ' seg-on' : '') + '" data-seg="' + s.index + '">' +
      '<b>' + (s.index + 1) + '. ' + esc(s.name) + '</b>' +
      '<span>' + s.durSec + 's · ' + s.chars + ' 字' + (s.loop ? ' · 循环' : '') + '</span></div>').join('');
  const voiceName = (id) => { const x = (DB.voiceClones || []).find(y => y.id === id); return x ? x.name : (id || '未指定'); };
  const logs = (d.logs || []).map(x => '<tr><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 60)) + '</td><td>' + esc(String(x.createdAt || '').slice(11, 19)) + '</td></tr>').join('');
  const tt = t.tellTime || {};
  box.innerHTML =
    '<div class="grid2"><div class="panel box"><h3>正在播</h3>' +
      '<div class="live-now"><div class="live-badge ' + (v.status === '直播中' ? 'on' : '') + '">' + esc(v.status) + '</div>' +
      '<div class="live-seg-name">' + esc(v.segName || '—') + '</div></div>' +
      '<div class="bar-track"><i style="width:' + v.segProgress + '%"></i></div>' +
      '<div class="muted" style="margin-top:8px">本段还剩 ' + v.remainSec + ' 秒 · 已播 ' + Math.floor(v.elapsedSec / 60) + ' 分 ' + (v.elapsedSec % 60) + ' 秒 / 全长 ' + Math.floor(v.totalSec / 60) + ' 分</div>' +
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
    F('liveUrl', '直播间地址'), F('roomId', '房间号'),
    F('tellTime', '报时（JSON，可留空）', 'text')
  ], { platform: t.platform, language: t.language, dialect: t.dialect, mode: t.mode, liveUrl: t.liveUrl, roomId: t.roomId }, async (val) => {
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
    F('streamText', '话术文案（用【小标题】分段，没有小标题就按句号切）', 'textarea', [], true)
  ], { platform: '抖音', language: '中文', dialect: '普通话' }, async (v) => {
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
    '<div class="field full"><label>回调地址 Redirect URI</label><input id="dyUri" placeholder="http://127.0.0.1:8787/api/douyin/callback"></div>' +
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
    if (!confirm('确认删除该授权账号？')) return;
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
  document.querySelectorAll('[data-del-rule]').forEach(b => b.onclick = async () => { if (!confirm('确认删除该规则？')) return; await api('/api/autoReplies/' + b.dataset.delRule, 'DELETE'); toast('已删除'); await reload(); });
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
    '<h3 style="margin-top:20px">服务状态</h3><div class="tip">版本 2.3.0 · 多租户直播语音版（共 22 个模块 / 40 个有效动作 / 1 条 WS 指令流）。已接云播控与浏览器播放器；GEO 与矩阵发布线已下线；上线前的证书、口令、字段加密状态请到「安全与上线检查」查看。</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>语音合成与音色复刻（TTS）</h3>' +
    '<div class="tip" style="margin-bottom:12px">填好服务商与 Key 后：播报会从「文字稿」变成真实音频，音色克隆也会从演示模式切换为真实复刻。同一个 Key 同时用于合成与复刻。</div>' +
    '<div class="form-grid">' +
    '<div class="field"><label>服务商</label><select id="ttsProvider">' +
      [['','未配置（纯文本降级）'],['aliyun','阿里 DashScope · CosyVoice'],['volc','火山引擎 · 语音合成'],['openai','OpenAI 兼容接口'],['custom','自建 TTS 服务']]
        .map(function(o){ return '<option value="'+o[0]+'"'+((s.ttsProvider||'')===o[0]?' selected':'')+'>'+o[1]+'</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>模型 / AppID</label><input id="ttsModel" value="' + esc(s.ttsModel || '') + '" placeholder="cosyvoice-v3.5-flash / volc appid"></div>' +
    '<div class="field"><label>接口地址（可选）</label><input id="ttsBaseUrl" value="' + esc(s.ttsBaseUrl || '') + '" placeholder="留空用官方默认"></div>' +
    '<div class="field"><label>API Key</label><input id="ttsApiKey" type="password" value="' + esc(s.ttsApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '<div class="field"><label>默认音色</label><input id="ttsVoice" value="' + esc(s.ttsVoice || '') + '" placeholder="longxiaochun / alloy"></div>' +
    '<div class="field"><label>复刻目标模型</label><input id="voiceCloneTargetModel" value="' + esc(s.voiceCloneTargetModel || 'cosyvoice-v3.5-flash') + '" placeholder="cosyvoice-v3.5-flash"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveTts">保存语音配置</button><button class="btn" id="testTts" style="margin-left:8px">测试合成</button></div>' +
    '<div class="tip" id="ttsStatus">当前：' + (s.ttsProvider ? ('已选择 ' + esc(s.ttsProvider) + '，保存后生效') : '未配置 —— 播控与话术照常可用，但不会出声（浏览器朗读兜底）') + '</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>AI 引擎</h3>' +
    '<div class="form-grid">' +
    '<div class="field"><label>引擎模式</label><select id="aiProvider"><option value="local"' + ((s.aiProvider || 'local') === 'local' ? ' selected' : '') + '>本地模板引擎（免费，效果稳定）</option><option value="openai"' + (s.aiProvider === 'openai' ? ' selected' : '') + '>真实大模型（OpenAI 兼容接口）</option></select></div>' +
    '<div class="field"><label>接口地址</label><input id="aiBaseUrl" value="' + esc(s.aiBaseUrl || '') + '" placeholder="https://api.openai.com/v1"></div>' +
    '<div class="field"><label>模型名</label><input id="aiModel" value="' + esc(s.aiModel || '') + '" placeholder="gpt-4o-mini / deepseek-chat"></div>' +
    '<div class="field"><label>API Key</label><input id="aiApiKey" type="password" value="' + esc(s.aiApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveAI">保存 AI 配置</button><button class="btn" id="testAI" style="margin-left:8px">测试连接</button></div>' +
    '<div class="tip" id="aiStatus">当前：' + ((CTX && CTX.aiConfigured) ? '已接入真实大模型，生成失败会自动回落本地引擎' : '本地模板引擎（未配置密钥）') + '。接线后话术、文案、画像、舆情、爆文复刻都会走真实模型，并按算力扣费。</div></div>' +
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
  $('#btnReset').onclick = async () => { if (!confirm('确认重置为演示数据？当前企业数据将被覆盖。')) return; await api('/api/action/resetDemo','POST',{}); toast('已重置'); await reload(); };

  const saveTts = $('#saveTts');
  if (saveTts) saveTts.onclick = async () => {
    try {
      await api('/api/saveSettings','POST',{
        ttsProvider: $('#ttsProvider').value,
        ttsModel: $('#ttsModel').value.trim(),
        ttsBaseUrl: $('#ttsBaseUrl').value.trim(),
        ttsApiKey: $('#ttsApiKey').value,
        ttsVoice: $('#ttsVoice').value.trim(),
        voiceCloneTargetModel: $('#voiceCloneTargetModel').value.trim() || 'cosyvoice-v3.5-flash'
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
  const filtered = kw ? rows.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : rows;
  const acts = (m.actions||[]).map((a,i) => '<button class="btn" data-act="' + i + '">' + esc(a.label) + '</button>').join('');
  const cols = m.cols.map(c => '<th>' + esc(c.l) + '</th>').join('');
  const body = filtered.map(r => {
    const cells = m.cols.map(c => {
      const v = r[c.k]; const s = String(v == null ? '' : v);
      const isStatus = /状态|意向|类型|方向|平台/.test(c.l);
      return '<td>' + (isStatus ? badge(s) : '<span class="cell" title="' + esc(s) + '">' + esc(cut(s, 90)) + '</span>') + '</td>';
    }).join('');
    const rowActs = '<button class="btn mini" data-edit="' + r.id + '">编辑</button> <button class="btn mini danger" data-del="' + r.id + '">删除</button> ' +
      (m.rowActions||[]).map((a,i) => '<button class="btn mini primary" data-rowact="' + i + '" data-id="' + r.id + '">' + esc(a.label) + '</button>').join('');
    return '<tr>' + cells + '<td>' + rowActs + '</td></tr>';
  }).join('');
  return '<div class="page-head"><h1>' + esc(m.name) + '</h1><p>' + esc(m.desc) + '</p></div>' +
    '<div class="toolbar"><input class="search" id="listSearch" placeholder="搜索…" value="' + esc(SEARCH) + '">' +
    acts + '<button class="btn primary" id="btnAdd">新增</button></div>' +
    '<div class="panel table-wrap"><table><thead><tr>' + cols + '<th>操作</th></tr></thead><tbody>' +
    (body || '<tr><td colspan="' + (m.cols.length+1) + '" class="empty">暂无数据，点击右上角「新增」开始</td></tr>') + '</tbody></table></div>';
}

function bindPage(m) {
  if (m.custom === 'dashboard') return bindDashboard();
  if (m.custom === 'console') return bindConsole();
  if (m.custom === 'hub') return bindHub();
  if (m.custom === 'clients') return bindClients();
  if (m.custom === 'system') return bindSystem();
  if (m.custom === 'douyin') return bindDouyin();
  if (m.custom === 'reply') return bindReply();
  if (m.custom === 'users') return bindUsers();
  if (m.custom === 'tenants') return bindTenants();
  if (m.custom === 'oem') return bindOem();
  if (m.custom === 'audit') return bindAudit();
  if (m.custom === 'billing') return bindBilling();
  if (m.custom === 'security') return bindSecurity();
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos,pos); } };
  const add = $('#btnAdd'); if (add) add.onclick = () => openForm('新增 · ' + m.name, m.fields, {}, async v => { await api('/api/' + m.coll, 'POST', v); toast('已新增'); await reload(); });
  document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
    const item = (DB[m.coll]||[]).find(x => x.id === b.dataset.edit);
    openForm('编辑 · ' + m.name, m.fields, item, async v => { await api('/api/' + m.coll + '/' + item.id, 'PUT', v); toast('已保存'); await reload(); });
  });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除这条记录？')) return;
    await api('/api/' + m.coll + '/' + b.dataset.del, 'DELETE'); toast('已删除'); await reload();
  });
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    const act = m.actions[Number(b.dataset.act)];
    if (act && act.customFn === 'openPackageCheckout') return openPackageCheckout();
    openAction(m, act);
  });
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
  mask.innerHTML = '<div class="modal"><div class="modal-head"><h3>' + esc(title) + '</h3><button class="close" id="mClose">×</button></div>' +
    '<div class="modal-body">' + body + '</div><div class="modal-foot" id="mFoot"></div></div>';
  document.body.appendChild(mask);
  $('#mClose').onclick = closeModal;
  mask.onclick = e => { if (e.target === mask) closeModal(); };
  (buttons||[]).forEach(b => { const el = document.createElement('button'); el.className = 'btn ' + (b.cls||''); el.textContent = b.label; el.onclick = b.run; $('#mFoot').appendChild(el); });
  return mask;
}
function closeModal() { const m = $('#modalMask'); if (m) m.remove(); }
function fieldHTML(f, val) {
  const v = val == null ? '' : val;
  const id = 'f_' + f.k;
  let input;
  if (f.t === 'textarea') input = '<textarea id="' + id + '">' + esc(v) + '</textarea>';
  else if (f.t === 'select') input = '<select id="' + id + '">' + f.o.map(o => '<option ' + (String(v)===String(o)?'selected':'') + '>' + esc(o) + '</option>').join('') + '</select>';
  else input = '<input id="' + id + '" type="' + (f.t === 'number' ? 'number' : f.t === 'date' ? 'date' : f.t === 'password' ? 'password' : 'text') + '" value="' + esc(v) + '">';
  return '<div class="field ' + (f.full ? 'full' : '') + '"><label>' + esc(f.l) + '</label>' + input + '</div>';
}
function openForm(title, fields, values, onSubmit) {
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
  const body = a.fields.length ? '<div class="form-grid">' + a.fields.map(f => fieldHTML(f, '')).join('') + '</div>' : '<div class="tip">确认执行该操作？</div>';
  openModal(a.label, body, [
    { label:'取消', run: closeModal },
    { label:'开始执行', cls:'primary', run: async () => {
      const v = {}; if (a.params) Object.assign(v, a.params);
      a.fields.forEach(f => { const el = $('#f_' + f.k); if (!el) return; v[f.k] = f.t === 'number' ? Number(el.value||0) : el.value.trim(); });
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

/* ---------------- 商业化套餐购买弹窗 ---------------- */
async function openPackageCheckout() {
  try {
    const d = await api('/api/pay/packages');
    const pkgs = d.packages || [];
    const pay = d.pay || {};
    const orders = d.orders || [];
    const cards = pkgs.map((p, idx) =>
      '<div class="panel box" style="padding:14px;border:1px solid var(--line);display:flex;flex-direction:column;gap:6px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center"><b>' + esc(p.name) + '</b>' + (p.tag ? '<span class="badge ok">' + esc(p.tag) + '</span>' : '') + '</div>' +
      '<div style="font-size:22px;font-weight:700;color:var(--brand)">¥' + esc(p.priceYuan) + '</div>' +
      '<div class="muted" style="font-size:12px">' + esc(p.desc || '') + '</div>' +
      '<div style="font-size:12px">时长 <b>' + (p.liveHours || 0) + 'h</b> · 字数 <b>' + (p.ttsChars || 0) + '</b> · 有效期 <b>' + (p.days || 0) + '天</b></div>' +
      '<button class="btn primary mini" data-buy-pkg="' + esc(p.id) + '" style="margin-top:4px">立即下单</button>' +
      '</div>'
    ).join('');
    const ordRows = orders.slice(0, 6).map(o =>
      '<tr><td class="mono">' + esc(o.orderNo) + '</td><td>' + esc(o.title) + '</td><td>¥' + esc(o.amountYuan) + '</td><td>' + badge(o.status === 'paid' ? '已完成' : '待支付') + '</td>' +
      '<td>' + (o.status !== 'paid' && pay.mockAllowed ? '<button class="btn mini primary" data-mock-pay="' + esc(o.orderNo) + '">模拟付款</button>' : esc(String(o.paidAt || '').slice(0, 16).replace('T', ' '))) + '</td></tr>'
    ).join('');
    const html = '<div class="tip" style="margin-bottom:12px">当前支付通道：<b>' + esc(pay.configured ? pay.provider : '演示沙箱 (mock)') + '</b>' +
      (pay.configured ? '（下单后等待支付回调自动核销）' : '（平台暂未配真实支付密钥，可使用下方演示付款验证闭环）') + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">' + cards + '</div>' +
      '<h4 style="margin:16px 0 8px">最近订单</h4>' +
      '<div class="table-wrap"><table><thead><tr><th>订单号</th><th>套餐</th><th>金额</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (ordRows || '<tr><td colspan="5" class="empty">暂无订单</td></tr>') + '</tbody></table></div>';
    openModal('购买直播套餐 · ' + esc((d.brand && d.brand.name) || '智讯云播'), html, [{ label: '关闭', run: closeModal }]);
    document.querySelectorAll('[data-buy-pkg]').forEach(btn => btn.onclick = async () => {
      try {
        const res = await api('/api/pay/orders', 'POST', { packageId: btn.dataset.buyPkg });
        const ord = res.order;
        if (res.pay && res.pay.mockAllowed) {
          if (confirm(`订单已生成（${ord.orderNo}，¥${ord.amountYuan}）。\n当前为演示沙箱通道，是否立即模拟付款成功并实时入账？`)) {
            await api('/api/pay/mock/confirm', 'POST', { orderNo: ord.orderNo });
            toast('支付成功，额度与套餐有效期已实时入账');
            closeModal();
            await reload();
            return;
          }
        }
        toast('订单已创建：' + ord.orderNo);
        closeModal();
        openPackageCheckout();
      } catch (e) { toast(e.message); }
    });
    document.querySelectorAll('[data-mock-pay]').forEach(btn => btn.onclick = async () => {
      try {
        await api('/api/pay/mock/confirm', 'POST', { orderNo: btn.dataset.mockPay });
        toast('模拟支付核销成功');
        closeModal();
        await reload();
      } catch (e) { toast(e.message); }
    });
  } catch (e) { toast(e.message); }
}

/* ---------------- 客户端打包与虚拟声卡 ---------------- */
function clientsHTML() {
  return '<div class="page-head"><h1>客户端打包与虚拟声卡</h1><p>三端开播壳预置配置下载 + Windows VB-CABLE 零成本虚拟麦克风路由向导</p></div>' +
    '<div id="clientsBody"><div class="empty">加载中…</div></div>';
}
function bindClients() { loadClients(); }
async function loadClients() {
  try {
    const code = (BRAND && BRAND.code) || '';
    const d = await api('/api/client/downloads' + (code ? ('?brand=' + encodeURIComponent(code)) : ''));
    const cards = (d.clients || []).map(c => {
      const btnHtml = [];
      if (c.downloadUrl) btnHtml.push('<a class="btn primary mini" href="' + esc(c.downloadUrl) + '" target="_blank" rel="noopener">下载安装包</a>');
      if (c.configUrl) btnHtml.push('<a class="btn mini" href="' + esc(c.configUrl) + (code ? ('?brand=' + encodeURIComponent(code)) : '') + '" target="_blank" rel="noopener">下载预置配置文件</a>');
      if (c.helperScriptUrl) btnHtml.push('<a class="btn primary mini" href="' + esc(c.helperScriptUrl) + (code ? ('?brand=' + encodeURIComponent(code)) : '') + '" target="_blank" rel="noopener">下载一键检测脚本 (.ps1)</a>');
      if (c.vbCableOfficialUrl) btnHtml.push('<a class="btn mini" href="' + esc(c.vbCableOfficialUrl) + '" target="_blank" rel="noopener">VB-CABLE 官方下载</a>');
      return '<div class="panel box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center"><h3>' + esc(c.name) + '</h3>' + badge(c.status === 'ready' ? '可用' : '待构建') + '</div>' +
        '<ul style="padding-left:18px;margin:8px 0;font-size:13px">' + (c.features || []).map(f => '<li>' + esc(f) + '</li>').join('') + '</ul>' +
        (c.buildCmd ? '<div class="tip mono" style="margin:6px 0">' + esc(c.buildCmd) + '</div>' : '') +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' + btnHtml.join('') + '</div></div>';
    }).join('');
    const guides = (d.routingGuides || []).map(g =>
      '<div class="panel box"><h3>' + esc(g.scene) + '</h3><ol style="padding-left:18px;margin:8px 0">' +
      (g.steps || []).map(s => '<li style="margin:6px 0">' + esc(s) + '</li>').join('') + '</ol></div>'
    ).join('');
    $('#clientsBody').innerHTML =
      '<div class="tip" style="margin-bottom:14px">当前品牌：<b>' + esc(d.brandName) + '</b> · 云端播控入口：<code>' + esc(d.h5Url) + '</code> · 浏览器播放器：<code>' + esc(d.playerUrl) + '</code>（亦可在服务端运行 <code>node scripts/package-client.js --base-url=' + esc(d.baseUrl) + '</code> 批量导出打包包）。</div>' +
      '<div class="grid2" style="margin-bottom:16px">' + cards + '</div>' +
      '<div class="grid2">' + guides + '</div>';
  } catch (e) { $('#clientsBody').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

/* ---------------- 平台控制台：OEM 品牌与支付配置 ---------------- */
function oemHTML() {
  return '<div class="page-head"><h1>OEM 白标品牌与商业支付</h1><p>配置多品牌贴牌域名、试用配额、客户端下载源及支付宝 RSA2 / Webhook 支付回调验签</p></div>' +
    '<div id="oemBody"><div class="empty">加载中…</div></div>';
}
function bindOem() { loadOem(); }
async function loadOem() {
  try {
    const [bRes, pRes] = await Promise.all([api('/api/platform/brands'), api('/api/pay/config')]);
    const list = (bRes.items && bRes.items.length) ? bRes.items : [bRes.defaultBrand];
    const isCustom = !!(bRes.items && bRes.items.length);
    const rows = list.map(b => {
      const tr = b.trial || {};
      return '<tr>' +
        '<td><b>' + esc(b.name) + '</b><div class="muted mono">' + esc(b.code) + (b.domain ? (' · ' + esc(b.domain)) : '') + '</div></td>' +
        '<td><span style="display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:middle;background:' + esc(b.primaryColor || '#2f6bff') + '"></span> <span class="mono">' + esc(b.primaryColor || '#2f6bff') + '</span></td>' +
        '<td>' + (tr.days || 3) + '天 / ' + (tr.liveHours || 2) + 'h / ' + (tr.ttsChars || 20000) + '字</td>' +
        '<td>' + badge(b.status || '启用') + '</td>' +
        '<td class="ops"><a class="btn mini" href="/?brand=' + encodeURIComponent(b.code) + '" target="_blank">预览入口</a>' +
        (isCustom ? '<button data-edit-brand="' + esc(b.id) + '">编辑</button><button class="danger" data-del-brand="' + esc(b.id) + '" data-name="' + esc(b.name) + '">删除</button>' : '<span class="muted">内置默认</span>') +
        '</td></tr>';
    }).join('');
    $('#oemBody').innerHTML =
      '<div class="toolbar"><button class="btn primary" id="btnNewBrand">+ 新增 OEM 白标品牌</button></div>' +
      '<div class="panel table-wrap" style="margin-bottom:18px"><table><thead><tr><th>品牌 / 域名</th><th>主题色</th><th>新用户试用配额</th><th>状态</th><th class="ops">操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="panel box"><h3>商业化支付通道配置（平台统一收单）</h3>' +
      '<div class="form-grid">' +
      '<div class="field"><label>支付通道</label><select id="payProvider">' +
        '<option value="mock"' + (pRes.payProvider === 'mock' ? ' selected' : '') + '>演示沙箱 (mock)</option>' +
        '<option value="webhook"' + (pRes.payProvider === 'webhook' ? ' selected' : '') + '>聚合 / 微信 HMAC Webhook</option>' +
        '<option value="alipay"' + (pRes.payProvider === 'alipay' ? ' selected' : '') + '>支付宝当面付 / 电脑网站 (RSA2)</option>' +
      '</select></div>' +
      '<div class="field"><label>应用 AppId / 商户号</label><input id="payAppId" value="' + esc(pRes.payAppId || '') + '"></div>' +
      '<div class="field"><label>回调通知地址 (Notify URL)</label><input id="payNotifyUrl" value="' + esc(pRes.payNotifyUrl || '') + '" placeholder="留空自动使用当前域名 /api/pay/callback"></div>' +
      '<div class="field"><label>允许沙箱演示核销</label><select id="payMockEnabled"><option value="1"' + (pRes.payMockEnabled !== false ? ' selected' : '') + '>允许（测试阶段）</option><option value="0"' + (pRes.payMockEnabled === false ? ' selected' : '') + '>禁止（生产强校验）</option></select></div>' +
      '<div class="field full"><label>Webhook HMAC Secret（留空或保持 ****** 不修改）</label><input id="payWebhookSecret" type="password" value="' + esc(pRes.payWebhookSecret || '') + '"></div>' +
      '<div class="field full"><label>支付宝公钥 (RSA2 Public Key PEM/Base64)</label><textarea id="payPublicKey" rows="3">' + esc(pRes.payPublicKey || '') + '</textarea></div>' +
      '<div class="field full"><label>商户应用私钥（留空或保持 ****** 不修改）</label><input id="payPrivateKey" type="password" value="' + esc(pRes.payPrivateKey || '') + '"></div>' +
      '</div><div style="margin-top:14px"><button class="btn primary" id="savePayCfg">保存支付配置</button></div>' +
      '<div class="tip">异步回调地址：<code>POST /api/pay/callback</code>（强制校验 RSA2 或 X-Pay-Signature HMAC-SHA256 签名与订单金额一致，幂等入账）。</div></div>';

    $('#btnNewBrand').onclick = () => openBrandModal(null);
    document.querySelectorAll('[data-edit-brand]').forEach(btn => btn.onclick = () => {
      const hit = (bRes.items || []).find(x => x.id === btn.dataset.editBrand);
      if (hit) openBrandModal(hit);
    });
    document.querySelectorAll('[data-del-brand]').forEach(btn => btn.onclick = async () => {
      if (!confirm('确认删除 OEM 品牌「' + btn.dataset.name + '」？')) return;
      await api('/api/platform/brands/' + encodeURIComponent(btn.dataset.delBrand), 'DELETE');
      toast('已删除'); await loadOem();
    });
    $('#savePayCfg').onclick = async () => {
      try {
        await api('/api/pay/config', 'POST', {
          payProvider: $('#payProvider').value,
          payAppId: $('#payAppId').value.trim(),
          payNotifyUrl: $('#payNotifyUrl').value.trim(),
          payMockEnabled: $('#payMockEnabled').value === '1',
          payWebhookSecret: $('#payWebhookSecret').value,
          payPublicKey: $('#payPublicKey').value.trim(),
          payPrivateKey: $('#payPrivateKey').value,
        });
        toast('支付配置已保存（密钥已加密存储）');
        await loadOem();
      } catch (e) { toast(e.message); }
    };
  } catch (e) { $('#oemBody').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

function openBrandModal(existing) {
  const b = existing || {};
  const tr = b.trial || {};
  const dl = b.downloadLinks || {};
  openForm(existing ? ('编辑 OEM 品牌 · ' + b.name) : '新增 OEM 品牌', [
    F('code', '品牌编码（URL 参数 ?brand=xxx）'),
    F('name', '品牌名称'),
    F('slogan', '副标题 / Slogan', 'text', [], true),
    F('domain', '独立绑定域名（如 live.oem.com）'),
    F('primaryColor', '主色调 Hex（如 #2f6bff）'),
    F('supportContact', '客服联系方式'),
    F('trialDays', '新用户试用天数', 'number'),
    F('trialHours', '新用户赠送直播时长(小时)', 'number'),
    F('trialChars', '新用户赠送合成字数', 'number'),
    F('androidApkUrl', 'Android APK 下载链接（选填）', 'text', [], true),
    F('iosTestflightUrl', 'iOS TestFlight 链接（选填）', 'text', [], true),
    F('windowsClientUrl', 'Windows 套件下载链接（选填）', 'text', [], true),
  ], {
    code: b.code || '', name: b.name || '', slogan: b.slogan || '',
    domain: b.domain || '', primaryColor: b.primaryColor || '#2f6bff',
    supportContact: b.supportContact || '',
    trialDays: tr.days != null ? tr.days : 3,
    trialHours: tr.liveHours != null ? tr.liveHours : 2,
    trialChars: tr.ttsChars != null ? tr.ttsChars : 20000,
    androidApkUrl: dl.androidApkUrl || '',
    iosTestflightUrl: dl.iosTestflightUrl || '',
    windowsClientUrl: dl.windowsClientUrl || '',
  }, async v => {
    const payload = {
      code: v.code, name: v.name, slogan: v.slogan, domain: v.domain,
      primaryColor: v.primaryColor, supportContact: v.supportContact,
      trial: { days: v.trialDays, liveHours: v.trialHours, ttsChars: v.trialChars, compute: 500, points: 100 },
      downloadLinks: { androidApkUrl: v.androidApkUrl, iosTestflightUrl: v.iosTestflightUrl, windowsClientUrl: v.windowsClientUrl },
    };
    if (existing) await api('/api/platform/brands/' + encodeURIComponent(existing.id), 'PATCH', payload);
    else await api('/api/platform/brands', 'POST', payload);
    toast(existing ? 'OEM 品牌已更新' : 'OEM 品牌已创建');
    await loadOem();
  });
}

/* ---------------- 平台控制台：租户管理 ---------------- */
function tenantsHTML() {
  return '<div class="page-head"><h1>租户管理</h1><p>开通企业、绑定 OEM 品牌、管理套餐与试用期</p></div>' +
    '<div id="tenantsBody"><div class="empty">加载中…</div></div>';
}
function bindTenants() { loadTenants(); }

async function loadTenants() {
  try {
    const d = await api('/api/platform/overview');
    PLATFORM = d;
    $('#tenantsBody').innerHTML = tenantsBodyHTML(d);
    $('#btnNewTenant').onclick = openTenantForm;
    document.querySelectorAll('[data-enter]').forEach(b => b.onclick = () => enterTenant(b.dataset.enter, b.dataset.name));
    document.querySelectorAll('[data-toggle]').forEach(b => b.onclick = async () => {
      const status = b.dataset.status === '正常' ? '停用' : '正常';
      if (status === '停用' && !confirm('停用后该企业所有账号将无法登录，确认？')) return;
      await api('/api/platform/tenants/' + b.dataset.toggle, 'PATCH', { status });
      toast('已' + status); await loadTenants();
    });
    document.querySelectorAll('[data-renew]').forEach(b => b.onclick = async () => {
      const days = Number(prompt('延长多少天？（输入 30 表示续期一个月）', '30') || 0);
      if (!days) return;
      const t = (PLATFORM.tenants || []).find(x => x.id === b.dataset.renew) || {};
      const base = t.trialEndsAt ? new Date(t.trialEndsAt) : new Date();
      const from = base.getTime() > Date.now() ? base : new Date();
      const end = new Date(from.getTime() + days * 86400000).toISOString();
      await api('/api/platform/tenants/' + b.dataset.renew, 'PATCH', { plan: '标准', status: '正常', trialEndsAt: end });
      toast('已续期 ' + days + ' 天'); await loadTenants();
    });
    document.querySelectorAll('[data-pwd]').forEach(b => b.onclick = () => openForm('重置管理员密码 · ' + b.dataset.name,
      [F('password', '新密码（至少 12 位）', 'password', [], true)], {}, async v => {
        if (!v.password || v.password.length < 12) throw new Error('管理员密码至少 12 位');
        const r = await api('/api/platform/tenants/' + b.dataset.pwd + '/reset-admin', 'POST', { password: v.password });
        toast(r.msg || '已重置'); await loadTenants();
      }));
    document.querySelectorAll('[data-del-tenant]').forEach(b => b.onclick = async () => {
      if (!confirm('删除后该企业所有数据将不可恢复，确认删除「' + b.dataset.name + '」？')) return;
      await api('/api/platform/tenants/' + b.dataset.delTenant, 'DELETE');
      toast('已删除'); await loadTenants();
    });
  } catch (e) { $('#tenantsBody').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

function tenantsBodyHTML(d) {
  const s = d.stats || {};
  const brands = d.brands || [];
  const brandName = (bid) => { const h = brands.find(x => x.id === bid || x.code === bid); return h ? h.name : '默认品牌'; };
  const rows = (d.tenants || []).map(t => {
    const days = t.trialEndsAt ? Math.ceil((new Date(t.trialEndsAt) - Date.now()) / 86400000) : null;
    const expire = t.trialEndsAt ? String(t.trialEndsAt).slice(0, 10) + (days !== null ? '（' + (days > 0 ? '剩 ' + days + ' 天' : '已过期') + '）' : '') : '长期';
    const last = t.usage && t.usage.lastActiveAt ? String(t.usage.lastActiveAt).slice(0, 10) : '未登录';
    return '<tr>' +
      '<td><b>' + esc(t.name) + '</b><div class="muted mono">' + esc(t.id) + (t.brandId ? (' · ' + esc(brandName(t.brandId))) : '') + '</div></td>' +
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
  const brandOpts = [''].concat((PLATFORM.brands || []).map(b => b.code)).filter((x, i, a) => a.indexOf(x) === i);
  openForm('开通新企业', [
    F('name', '企业名称', 'text', [], true),
    F('adminName', '管理员姓名'),
    F('adminUsername', '管理员账号'),
    F('adminPassword', '初始密码', 'password'),
    F('plan', '套餐', 'select', ['试用', '标准', '专业']),
    F('days', '有效天数', 'number'),
    F('brandCode', '绑定 OEM 品牌编码', 'select', brandOpts),
    F('demo', '初始数据', 'select', ['空数据（正式使用）', '带演示数据（用于演示）'])
  ], { plan: '试用', days: 3, brandCode: '', demo: '空数据（正式使用）' }, async v => {
    if (!v.name || v.name.length < 2) throw new Error('请填写企业名称');
    if (!/^[a-zA-Z0-9_]{4,20}$/.test(v.adminUsername || '')) throw new Error('账号需为 4-20 位字母、数字或下划线');
    if (!v.adminPassword || v.adminPassword.length < 10) throw new Error('初始密码至少 10 位（含大小写与数字）');
    const hitBrand = (PLATFORM.brands || []).find(b => b.code === v.brandCode);
    const r = await api('/api/platform/tenants', 'POST', {
      name: v.name.trim(), adminName: v.adminName, adminUsername: v.adminUsername.trim(),
      adminPassword: v.adminPassword, plan: v.plan || '试用',
      days: Number(v.days) || 3, brandId: hitBrand ? hitBrand.id : '',
      demo: String(v.demo).indexOf('演示') === 0
    });
    await loadTenants();
    setTimeout(() => openModal('企业已开通', '<div class="result">企业：' + esc(r.name) + '\n登录地址：' + location.origin + (v.brandCode ? ('?brand=' + v.brandCode) : '') + '\n管理员账号：' + esc(v.adminUsername) + '\n初始密码：' + esc(v.adminPassword) + '\n\n请把以上信息交给客户，并提醒首次登录后立即修改密码。</div>',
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
