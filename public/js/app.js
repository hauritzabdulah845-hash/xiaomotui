/* 智讯云播 Zhixun LiveCloud — 前端业务系统 */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cut = (v, n) => { const s = String(v == null ? '' : v); return s.length > n ? s.slice(0, n) + '…' : s; };

let DB = {}, USER = null, TOKEN = '', CURRENT = 'dashboard', SEARCH = '', CTX = null, BRAND = null, LIST_FILTERS = {};

/* ---- 表面层升级辅助（2026-12-05）：步骤条 / 直播类型人话说明 / 声音槽位 ---- */
const LIVE_TYPE_DESC = {
  '带货': '卖商品走小黄车/橱窗，话术围绕价格机制与下单转化。',
  '团购': '卖到店券/套餐，话术围绕核销规则、门店地址与营业时间。',
  '普通': '不带货，聊天互动/知识分享，话术围绕留人互动。',
};
function stepBarHTML(steps, activeIdx) {
  return '<div class="step-bar">' + steps.map((s, i) =>
    '<div class="step-item ' + (i < activeIdx ? 'done' : (i === activeIdx ? 'active' : '')) + '">' +
    '<span class="step-dot">' + (i < activeIdx ? '✓' : (i + 1)) + '</span>' +
    '<span class="step-label">' + esc(s) + '</span></div>').join('') + '</div>';
}
function voiceSlotInfoPC() {
  const fromCtx = CTX && CTX.voiceSlots;
  if (fromCtx && Number.isFinite(Number(fromCtx.total))) return fromCtx;
  const purchased = Number(((DB || {}).settings || {}).voiceSlots || 0);
  const used = (DB.voiceClones || []).filter((v) => v.engine !== '系统内置').length;
  return { planVoices: 0, purchased, total: purchased, used, remain: Math.max(0, purchased - used), pricePerSlot: 50 };
}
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
    // slogan 在 .logo-text 内的 span 里；不要选到 .logo-mark（图标），否则 textContent 会把 LOGO 图冲掉
    const logoS = document.querySelector('.sidebar .logo-text > span');
    const logoImg = document.querySelector('.sidebar .logo-img');
    if (logoB) logoB.textContent = BRAND.name;
    if (logoS) logoS.textContent = BRAND.slogan || 'AI 直播语音中控';
    if (logoImg && BRAND.logoUrl) logoImg.src = BRAND.logoUrl;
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

async function api(url, method, data, opts) {
  const verb = method || 'GET';
  const timeoutMs = opts && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : (verb === 'GET' ? 30000 : 120000);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl && timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let j;
  try {
    const r = await fetch(url, {
      method: verb,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN },
      body: data ? JSON.stringify(data) : undefined,
      signal: ctrl ? ctrl.signal : undefined
    });
    j = await r.json().catch(() => ({ code: 500, msg: '返回格式错误' }));
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒无响应），请检查网络或稍后重试');
    }
    throw new Error('网络请求失败，请检查连接后重试');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (j.code === 401 && TOKEN) { TOKEN = ''; localStorage.removeItem('og_token'); renderLogin(); throw new Error(j.msg || '登录已失效'); }
  // 4031 = 初始口令未改：后端只放行改密接口，前端直接切到强制改密页。
  // 必须先把 appRoot 显示出来再渲染，否则改密页画在隐藏容器里，商家只看到 toast 停在登录页（审查 P0-9）。
  if (j.code === 4031) { MUST_CHANGE = true; $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = ''; renderForceChange(); throw new Error(j.msg || '请先修改初始密码'); }
  if (j.code && j.code !== 200) { maybeQuotaGuide(j.msg); throw new Error(j.msg || '请求失败'); }
  return j.data !== undefined ? j.data : j;
}
/** 兑换卡密弹窗：过期自救与日常兑换共用，兑换成功后刷新（有效期/余额即时生效） */
function openRedeemModal() {
  openModal('输入兑换码',
    '<div class="tip" style="margin-bottom:10px">输入平台发放的卡密或套餐码，权益自动到账；账号已到期的，兑换后有效期恢复、可以重新开播。没有兑换码请联系平台客服开通。</div>' +
    '<div class="field"><label>兑换码</label><input id="redeemCodeInput" type="text" placeholder="如 XM-XXXX-XXXX" autocomplete="off"></div>',
    [
      { label: '取消', run: closeModal },
      { label: '联系开通 / 查看套餐', run: () => { closeModal(); openPackageCheckout(); } },
      { label: '立即兑换', cls: 'primary', run: async () => {
        const code = ($('#redeemCodeInput') && $('#redeemCodeInput').value || '').trim();
        if (!code) return toast('请先输入兑换码');
        try {
          const r = await api('/api/action/redeemCard', 'POST', { code });
          closeModal();
          toast(((r && r.content) || '兑换成功').replace(/\n/g, ' · '));
          await reload();
        } catch (e) { toast(e.message); }
      } },
    ]);
  const inp = $('#redeemCodeInput'); if (inp) inp.focus();
}
/** 额度不足/到期统一引导：弹窗直达兑换卡密与联系开通（到期开播被拦时也走这里，不只 toast） */
const QUOTA_ERR_RE = /余额不足|余额为 0|额度不足|额度已用完|已到期|开播已暂停/;
function maybeQuotaGuide(msg) {
  if (!QUOTA_ERR_RE.test(String(msg || ''))) return;
  const expired = /到期|开播已暂停/.test(String(msg || ''));
  openModal(expired ? '账号已到期，开播已暂停' : '额度不足',
    '<div class="tip">' + esc(msg) + '</div><div style="margin-top:10px;font-size:13px">' +
    (expired ? '你可以继续登录查看数据。兑换卡密或联系平台开通后即可恢复开播，不用重新注册。' : '兑换卡密或联系平台开通后即可继续使用。') + '</div>', [
    { label: '稍后再说', run: closeModal },
    { label: '联系开通 / 查看套餐', run: () => { closeModal(); openPackageCheckout(); } },
    { label: '输入兑换码', cls: 'primary', run: () => { closeModal(); openRedeemModal(); } },
  ]);
}
async function reload() { DB = await api('/api/bootstrap'); CTX = DB.__ctx || null; if (CTX && CTX.user) USER = Object.assign({}, USER, CTX.user); if (CTX && CTX.brand) applyBrandTheme(CTX.brand); render(); }
function toast(msg) {
  const old = $('.toast'); if (old) old.remove();
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg;
  document.body.appendChild(d); setTimeout(() => d.remove(), 2600);
}

/* 密码框眼睛按钮：只切换当前输入内容的显示/隐藏；已保存密码是哈希，无法查看明文。 */
function enhancePasswordFields(root) {
  const scope = root && root.querySelectorAll ? root : document;
  const inputs = [];
  if (scope.matches && scope.matches('input[type="password"]')) inputs.push(scope);
  scope.querySelectorAll('input[type="password"]').forEach((el) => inputs.push(el));
  inputs.forEach((input) => {
    if (!input.parentNode || input.dataset.passwordEye === '1') return;
    input.dataset.passwordEye = '1';
    const wrap = document.createElement('span');
    wrap.className = 'password-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'password-eye';
    btn.textContent = '显示';
    btn.setAttribute('aria-label', '显示密码');
    btn.setAttribute('aria-pressed', 'false');
    btn.onclick = () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? '隐藏' : '显示';
      btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      input.focus();
    };
    wrap.appendChild(btn);
  });
}
if (typeof MutationObserver !== 'undefined') {
  const passwordEyeObserver = new MutationObserver((records) => {
    records.forEach((record) => record.addedNodes.forEach((node) => {
      if (node && node.nodeType === 1) enhancePasswordFields(node);
    }));
  });
  passwordEyeObserver.observe(document.documentElement, { childList: true, subtree: true });
}
document.addEventListener('DOMContentLoaded', () => enhancePasswordFields(document));

function openChangePasswordModal() {
  openForm('修改当前账号密码', [
    F('oldPassword', '原密码', 'password', [], true),
    F('newPassword', '新密码', 'password', [], true),
    F('confirmPassword', '再输一次', 'password', [], true),
  ], {}, async (v) => {
    if (v.newPassword !== v.confirmPassword) throw new Error('两次输入的新密码不一致');
    const d = await api('/api/change-password', 'POST', {
      oldPassword: v.oldPassword,
      newPassword: v.newPassword,
    });
    MUST_CHANGE = false;
    toast((d && d.msg) || '密码已修改，其它设备已退出登录');
    await reload();
  });
}
function badge(v) {
  const s = String(v || '');
  const cls = /完成|成功|已收录|已激活|可用|启用|已发布|高意向|新线索/.test(s) ? 'ok'
    : /进行中|执行中|待发布|未开始|训练中|跟进中|分析中/.test(s) ? 'warn'
    : /失败|未收录|未激活|停用|暂停/.test(s) ? 'danger' : '';
  return '<span class="badge ' + cls + '">' + esc(s) + '</span>';
}
/** 弹幕采集状态 → 人话（waiting = 待连接，未真正连通，不得显示为已监听） */
function colStatusText(s) {
  return {
    waiting: '待连接（请打开伴侣/扩展）', listening: '待连接（请打开伴侣/扩展）',
    connecting: '连接中', running: '已连接·采集中', reconnecting: '重连中',
    error: '连接失败', stopped: '已停止'
  }[String(s || '')] || String(s || '');
}

/* ---------------- 模块定义 ---------------- */
const F = (k, l, t, o, full) => ({ k, l, t: t || 'text', o: o || [], full: !!full });
const MODULES = [
  { id: 'dashboard', name: '极速开播向导', group: '总览', desc: '三步极速开播、开播前自检、场次模板与核心数据总览', custom: 'dashboard' },
  { id: 'matrix', name: '多房间矩阵大盘', group: '总览', desc: '多直播间并发监播、断线预警、批量控场与统一切品/垫音', custom: 'matrix' },

  { id: 'console', name: '云播控台', group: 'AI直播', desc: '一体式提词播控、弹幕采集（抖音填链接待实测/B站贴链接/快手电脑伴侣）、麦克风电平避让', custom: 'console' },

  { id: 'tasks', name: '开播任务与策略', group: 'AI直播', coll: 'liveTasks', custom: 'tasks', desc: '8大播控模式、主助播轮换、碎音频池、多品队列、分时段话术与定时自动开播关播',
    cols: [F('name','任务名'),F('platform','平台'),F('mode','模式'),F('language','语言'),F('status','状态')],
    fields: [F('name','任务名'),F('platform','平台','select',['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站'])],
    actions: [] },

  { id: 'products', name: '商品素材库', group: 'AI直播', coll: 'products', custom: 'products', desc: '管理主推商品价格、卖点、规格与库存，一键生成深度话术并作为 AI 切品与弹幕问答事实依据' },

  { id: 'fragments', name: '碎音频切片库', group: 'AI直播', coll: 'audioFragments', custom: 'fragments', desc: '长录音静音切片（4–45s）、在线试听与一键二创混音，防止平台判重封禁' },

  { id: 'sessions', name: '场次复盘与复播', group: 'AI直播', coll: 'liveSessions', custom: 'sessions', desc: '按场次聚合口播条数、弹幕命中率与未收录提问，支持一键克隆复播' },

  { id: 'live', name: '直播位', group: 'AI直播', coll: 'liveSeats', desc: '直播位是并发席位；直播时长是公共池余额，看顶部余额条，不在单个直播位上扣',
    cols: [F('name','直播位'),F('phone','绑定手机'),F('status','状态'),F('expiry','席位有效期'),F('remark','备注')],
    fields: [F('name','直播位名称'),F('phone','绑定手机'),F('status','状态','select',['已激活','未激活','已停用']),F('expiry','席位有效期','date'),F('remark','备注','text',[],true)],
    actions: [
      { label:'算力直购永久直播位', customFn:'openPurchaseLiveSeatModal' },
      { label:'联系开通 / 套餐', customFn:'openPackageCheckout' }
    ],
    rowActions: [{ label:'激活', action:'activateSeat', params:{ id:'id' } }] },

  { id: 'scripts', name: '智能话术', group: 'AI直播', coll: 'scripts', custom: 'scripts', desc: '10大行业深度话术生成、积木句库插入、防重泛化(`|||`)、合规洗白与逐段TTS试听',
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

  { id: 'voice', name: '音色库与试听', group: 'AI直播', coll: 'voiceClones', desc: '5秒声音复刻、实时声波试听卡片与主播/助播轮换', custom: 'voice',
    cols: [F('name','音色名称'),F('role','用途'),F('gender','性别'),F('dialect','语言/方言'),F('engine','来源'),F('status','状态')],
    fields: [F('name','音色名称'),F('role','用途','select',['主播','助播','通用']),F('gender','性别','select',['男声','女声']),F('language','语言','select',['中文','英文','法语','德语','日语','韩语','俄语','泰语','越南语','马来语','西班牙语']),F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),F('engine','来源','select',['系统内置','声音克隆']),F('scope','可见范围','select',['私密','公开']),F('duration','样本时长'),F('status','状态','select',['训练中','训练完成'])],
    actions: [
      { label:'训练新声音（6–15 秒样本）', action:'trainVoice', fields:[F('name','声音名称'),F('role','用途','select',['主播','助播','通用']),F('gender','性别','select',['男声','女声']),F('language','语言','select',['中文','英文','法语','德语','日语','韩语','俄语','泰语','越南语','马来语','西班牙语']),F('dialect','方言','select',['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海']),F('duration','样本时长（如 8秒）')] },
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

  { id: 'finance', name: '时长与算力账单', group: 'AI直播', coll: 'ledgers', desc: '直播时长、合成字数、算力收支明细；开通/续费请联系平台或输入兑换码（不能在线付款）',
    cols: [F('type','类型'),F('bizType','变更类型'),F('direction','方向'),F('amount','数量'),F('reason','事由'),F('createdAt','时间')],
    filters: [{ k: 'bizType', label: '变更类型', options: ['全部','充值','兑换','赠送','退款','管理员调整','转入转出','购买服务','音频生成','文本生成','声音克隆','克隆训练','套餐购买','服务续费','手动扣除','自动扣除','其他'] }],
    fields: [F('type','类型','select',['直播时长','算力','点数','余额']),F('direction','方向','select',['收入','支出']),F('amount','数量','number'),F('reason','事由')],
    actions: [{ label:'联系开通 / 套餐', customFn:'openPackageCheckout' }, { label:'对账报表', customFn:'goBilling' }] },

  { id: 'synthetic', name: '合成音频工坊', group: 'AI直播', coll: 'syntheticLedgers', custom: 'synthetic', desc: '调用真实云端 TTS 引擎合成并下载 MP3/WAV 口播成品，实时扣减合成字数额度',
    cols: [F('title','标题'),F('script','话术场景'),F('chars','字数'),F('duration','时长'),F('status','状态'),F('createdAt','时间')],
    fields: [F('title','标题'),F('script','话术场景','select',['带货直播','团购直播','普通直播']),F('chars','字数','number'),F('duration','时长'),F('status','状态','select',['合成完成','合成中','无音频','合成失败'])],
    actions: [] },

  { id: 'douyin', name: '平台授权', group: 'AI直播', desc: '抖音开放平台 OAuth 授权、令牌管理与账号落库', custom: 'douyin' },
  { id: 'clients', name: '客户端与虚拟声卡', group: 'AI直播', desc: 'Android / iOS 原生壳打包配置与 Windows VB-CABLE 虚拟声卡接声指引', custom: 'clients' },

  { id: 'system', name: '系统与管理', group: '系统', desc: '品牌配置、数据导入导出与服务状态', custom: 'system' },
  { id: 'billing', name: '对账报表', group: '系统', navHidden: true, desc: '按场次/按天/按任务核对直播时长与卡密核销，可导出 CSV（入口在「时长与算力账单」页）', custom: 'billing' },
  { id: 'security', name: '安全与上线检查', group: '系统', desc: '改密、证书体检、字段加密、备份与反代开关一屏看清', custom: 'security' },
  { id: 'realname', name: '企业实名认证', group: '系统', desc: '提交企业资料并查看审核状态（证件号加密存储、脱敏展示）', custom: 'realname' },
  { id: 'users', name: '用户与角色', group: '系统', desc: '新建用户、重置密码、启用停用与角色分配', custom: 'users' },
  { id: 'versions', name: '客户端版本', group: '系统', coll: 'versions', desc: '版本号、强制更新提示与发布说明',
    cols: [F('platform','平台'),F('version','版本号'),F('force','强制更新'),F('note','说明'),F('createdAt','时间')],
    fields: [F('platform','平台'),F('version','版本号'),F('force','强制更新','select',['是','否']),F('note','说明','textarea',[],true)] },
  { id: 'agreements', name: '协议与政策', group: '系统', coll: 'agreements', desc: '用户协议与隐私政策内容维护',
    cols: [F('type','类型'),F('content','内容'),F('updatedAt','更新时间')],
    fields: [F('type','类型','select',['用户协议','隐私政策']),F('content','内容','textarea',[],true)] },

  { id: 'pdash', name: '平台总览', group: '平台', desc: '全站营收、开播、TTS 消耗与到期预警一屏看清', custom: 'pdash', platformOnly: true },
  { id: 'tenants', name: '租户管理', group: '平台', desc: '开通企业、试用期、套餐、调额度与进入查看', custom: 'tenants', platformOnly: true },
  { id: 'porders', name: '全站订单', group: '平台', desc: '跨租户订单流水、收款核对与线下核销', custom: 'porders', platformOnly: true },
  { id: 'pbilling', name: '全站账单', group: '平台', desc: '按租户/按天汇总场次、时长与流水，可导出', custom: 'pbilling', platformOnly: true },
  { id: 'announce', name: '公告群发', group: '平台', desc: '向全体/试用/付费/指定租户发布站内公告', custom: 'announce', platformOnly: true },
  { id: 'oem', name: 'OEM 品牌与支付', group: '平台', desc: '白标多品牌域名/配额/客户端配置与商业化支付通道设置', custom: 'oem', platformOnly: true },
  { id: 'audit', name: '审计日志', group: '平台', desc: '谁在什么时候做了什么操作，支持筛选与导出', custom: 'audit', platformOnly: true },
  { id: 'padmins', name: '平台管理员', group: '平台', desc: '子管理员与权限点：运营/客服/运维分权', custom: 'padmins', platformOnly: true },
  { id: 'psessions', name: '在线会话', group: '平台', desc: '跨租户查看在线账号与 IP，可疑会话可踢下线', custom: 'psessions', platformOnly: true },
  { id: 'pops', name: '系统运维', group: '平台', desc: '备份/校验、证书体检、存储占用与维护开关', custom: 'pops', platformOnly: true },
  { id: 'analytics', name: '数据分析', group: '平台', desc: '按月留存、试用转化率与流失预警，可直接触达', custom: 'analytics', platformOnly: true },
];
const GROUPS = ['总览', 'AI直播', '系统', '平台'];
const byId = (id) => MODULES.find(m => m.id === id);
/** 平台超管只看平台模块；企业用户看不到平台模块 */
/**
 * 平台账号只看平台模块；企业用户看不到平台模块。
 * 平台子管理员再按权限点过滤（前端只是隐藏菜单，服务端逐接口鉴权）。
 */
const visibleModules = () => MODULES.filter(m => {
  if (isPlatform()) {
    if (!m.platformOnly) return false;
    try {
      if (typeof PD_MODULE_PERM !== 'undefined' && PD_MODULE_PERM[m.id] && typeof pdCan === 'function') {
        return pdCan(PD_MODULE_PERM[m.id]);
      }
    } catch (e) { /* platform.js 尚未加载完时按「可见」处理，渲染后会被导航校验纠正 */ }
    return true;
  }
  return !m.platformOnly;
});

/* ---------------- 登录 ---------------- */
function renderLogin() {
  $('#appRoot').style.display = 'none';
  let tab = 'login';
  const draw = () => {
    const bName = (BRAND && BRAND.name) || '智讯云播';
    const bSlogan = (BRAND && BRAND.slogan) || '智讯网络科技 · 直播语音中控';
    const tr = (BRAND && BRAND.trial) || { days: 14, liveHours: 2, ttsChars: 30000 };
    const brandCode = (BRAND && BRAND.code) || new URLSearchParams(location.search).get('brand') || '';
    /*
     * 平台开关「允许自助注册试用」默认关（人工模式，账号由平台开通）。
     * 以前写 `!(BRAND && BRAND.allowSelfRegister === false)`，只要品牌还没加载
     * （BRAND=null）或品牌快照里没有该字段，就当成「允许」→ 入口忽隐忽现。
     * 现在只认明确 true，维护中也隐藏。
     */
    const regOpen = !!(BRAND && BRAND.allowSelfRegister === true && BRAND.maintenance !== true);
    if (!regOpen && tab === 'reg') tab = 'login';
    // 平台运维开关：维护模式与公告条直接展示在登录页，客户第一时间知道
    const maintBar = (BRAND && BRAND.maintenance)
      ? '<div class="trial-bar" style="margin-bottom:12px;background:#fffbeb;border-color:#fde68a;color:#92400e">🛠 系统维护中' +
        (BRAND.maintenanceNote ? ('：' + esc(BRAND.maintenanceNote)) : '') + '</div>' : '';
    const noticeBar = (BRAND && BRAND.notice)
      ? '<div class="tip" style="margin-bottom:10px">📢 ' + esc(BRAND.notice) + '</div>' : '';
    $('#loginRoot').innerHTML = '<div class="login-page"><div class="login-card">' +
      '<img class="login-logo" src="' + esc((BRAND && BRAND.logoUrl) || '/img/logo.png') + '" alt="">' +
      '<h1>' + esc(bName) + '</h1><p>' + esc(bSlogan) + '</p>' + maintBar + noticeBar +
      '<div class="login-tabs"><button data-tab="login" class="' + (tab === 'login' ? 'on' : '') + '">登录</button>' +
      (regOpen ? '<button data-tab="reg" class="' + (tab === 'reg' ? 'on' : '') + '">免费开通</button>' : '') + '</div>' +
      (tab === 'login'
        ? '<div class="field"><label>账号</label><input id="lu" autocomplete="username" placeholder="请输入登录账号"></div>' +
          '<div class="field"><label>密码</label><input id="lp" type="password" autocomplete="current-password" placeholder="请输入密码"></div>' +
          '<button class="btn primary" id="loginBtn">登 录</button>'
        : '<div class="field"><label>企业名称 <i>*</i></label><input id="rc" placeholder="如：示例科技有限公司"></div>' +
          '<div class="field"><label>联系人</label><input id="rn" placeholder="您的称呼"></div>' +
          '<div class="field"><label>手机号</label><input id="rp" placeholder="选填，便于平台联系"></div>' +
          '<div class="field"><label>登录账号 <i>*</i></label><input id="ru" placeholder="4-20 位字母、数字或下划线"></div>' +
          '<div class="field"><label>密码 <i>*</i></label><input id="rw" type="password" placeholder="至少 6 位，可用数字"></div>' +
          '<button class="btn primary" id="regBtn">开通试用（' + (tr.days || 14) + ' 天）</button>') +
      '<div class="tip">' + (tab === 'login'
        ? ('忘记密码请联系企业管理员或平台客服重置' + ((BRAND && BRAND.supportContact) ? ('（客服 ' + esc(BRAND.supportContact) + '）') : '。')
          + (regOpen ? '' : '<br><b>还没有账号？</b>当前为人工开通：请联系为你开通的平台客服获取账号与初始密码，开通后用发放的账号登录。'))
        : ('开通即送 ' + (tr.liveHours || 2) + ' 小时直播时长 + ' + (tr.ttsChars || 30000) + ' 合成字符，' + (tr.days || 14) + ' 天免费体验。')) + '</div>' +
      '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--line);text-align:center">' +
        '<a href="/app.html' + (brandCode ? ('?brand=' + encodeURIComponent(brandCode)) : '') + '" style="font-size:13px;font-weight:600;color:var(--brand)">📱 进入移动端 APP (H5) 预览台 →</a>' +
      '</div>' +
      '</div></div>';
    document.querySelectorAll('.login-tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; draw(); });
    const bindEnter = (sel, fn) => {
      sel.forEach(id => { const el = $(id); if (el) el.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); fn(); } }; });
    };
    if (tab === 'login') {
      const doLogin = async () => {
        try {
          const d = await api('/api/login', 'POST', { username: $('#lu').value.trim(), password: $('#lp').value });
          await enter(d);
        } catch (e) { toast(e.message); }
      };
      $('#loginBtn').onclick = doLogin;
      bindEnter(['#lu', '#lp'], doLogin);
    } else {
      const doReg = async () => {
        try {
          const d = await api('/api/register', 'POST', {
            companyName: $('#rc').value.trim(), contactName: $('#rn').value.trim(),
            phone: $('#rp').value.trim(), username: $('#ru').value.trim(), password: $('#rw').value,
            brandCode
          });
          toast('开通成功，已赠送新手试用礼包');
          await enter(d);
        } catch (e) { toast(e.message); }
      };
      $('#regBtn').onclick = doReg;
      bindEnter(['#rc', '#rn', '#rp', '#ru', '#rw'], doReg);
    }
  };
  draw();
  if (!BRAND) loadPublicBrand().then(() => { if (!TOKEN) draw(); });
}

/** 登录/注册成功后的统一进入流程 */
async function enter(d) {
  TOKEN = d.token;
  if (d && d.brand) applyBrandTheme(d.brand);
  localStorage.setItem('og_token', TOKEN);
  localStorage.removeItem('og_orig');
  MUST_CHANGE = !!d.mustChangePassword;
  // 首登强制改密必须先于 reload（审查 P0-9）：未改密时 bootstrap 被后端 4031 拦，
  // 先 reload 会抛错停在登录页、改密页画进隐藏的 appRoot，商家无路可走。
  if (MUST_CHANGE) {
    $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
    renderForceChange();
    return;
  }
  await reload();
  if (CTX && CTX.user && CTX.user.pwdMustChange) {
    $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
    renderForceChange();
    return;
  }
  const rawTarget = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  const target = rawTarget === 'hub' ? 'console' : rawTarget;
  CURRENT = (target && byId(target)) ? target : (isPlatform() ? (typeof pdFirstAllowed === 'function' ? pdFirstAllowed() : 'pdash') : 'dashboard');
  if (location.hash !== '#/' + CURRENT) location.hash = '/' + CURRENT;
  render();
  $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
  if (d && (d.expired || (d.tenant && d.tenant.expired))) {
    toast('账号已到期：可登录查看，兑换卡密或联系开通后恢复开播');
  }
}

/* ---------------- 强制改密 ---------------- */
/**
 * 初始口令（123456 / 平台下发）登录后必须先改。
 * 后端同样拦着（4031），这里只是把界面切过去，避免用户看到一堆 403 提示。
 */
function renderForceChange() {
  const admin = ['平台超管', '超级管理员'].includes(myRole());
  const min = admin ? 12 : 6;
  $('#nav').innerHTML = '';
  $('#crumb').innerHTML = '安全 / <b>设置新密码</b>';
  $('#content').innerHTML =
    '<div class="page-head"><h1>请设置新密码</h1><p>你正在使用初始口令登录。为了账号安全，修改后才能进入系统。</p></div>' +
    '<div class="panel box" style="max-width:620px">' +
    '<div class="field"><label>原密码</label><input id="fcOld" type="password" autocomplete="current-password" placeholder="初始口令"></div>' +
    '<div class="field"><label>新密码</label><input id="fcNew" type="password" autocomplete="new-password" placeholder="至少 ' + min + ' 位' + (admin ? '，含大小写/数字/符号中的三类' : '，可用数字') + '"></div>' +
    '<div class="field"><label>再输一次</label><input id="fcNew2" type="password" autocomplete="new-password"></div>' +
    '<div id="fcHint" class="tip">' + rulesText(min, admin) + '</div>' +
    '<div style="margin-top:16px;display:flex;gap:10px"><button class="btn primary" id="fcSubmit">设置并进入系统</button>' +
    '<button id="fcLogout">退出登录</button></div>' +
    '<div class="tip">' + (admin ? '平台管理员账号要求 12 位以上且含三类字符' : '至少 6 位，可用数字') + '；不能是常见弱口令，也不能包含账号名。</div></div>';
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
      CURRENT = isPlatform() ? (typeof pdFirstAllowed === 'function' ? pdFirstAllowed() : 'pdash') : 'dashboard';
      if (location.hash !== '#/' + CURRENT) location.hash = '/' + CURRENT;
      render();
    } catch (e) { toast(e.message); }
  };
  $('#fcLogout').onclick = doLogout;
}
function rulesText(min, strict) {
  return '至少 ' + min + ' 位' + (strict ? '；包含大写字母、小写字母、数字、符号中的至少三类' : '，可用数字') + '；不能是连续键（qwer/1234）、重复片段（aaaa）、常见弱口令，也不能包含账号名。';
}

/* ---------------- 布局与路由 ---------------- */
function renderNav() {
  const list = visibleModules().filter(m => !m.navHidden);
  $('#nav').innerHTML = GROUPS.map(g => {
    const items = list.filter(m => m.group === g);
    if (!items.length) return '';
    return '<div class="nav-group"><div class="nav-title">' + esc(g) + '</div>' + items.map(m =>
      '<div class="nav-item ' + (m.id === CURRENT ? 'active' : '') + '" data-id="' + m.id + '"><span class="dot"></span>' + esc(m.name) + '</div>'
    ).join('') + '</div>';
  }).join('');
  document.querySelectorAll('.nav-item').forEach(el => el.onclick = () => navigate(el.dataset.id));
}
function navigate(id) {
  const target = id === 'hub' ? 'console' : id;
  CURRENT = target; SEARCH = '';
  if (location.hash !== '#/' + target) location.hash = '/' + target;
  renderNav(); render();
}

/** PR3 统一余额条：PC 与 H5 同口径（时长/字数/算力/到期日）+ 统一联系开通/兑换入口。
 *  点数/余额无消费路径，不进余额条。数据取服务端 __ctx.balances，不再用本地流水重算。 */
function expiryLabelPC() {
  const t = (CTX && CTX.tenant) || {};
  const raw = String(t.expireAt || t.trialEndsAt || '').slice(0, 10);
  if (t.expired) return '已到期' + (raw ? '（' + raw + '）' : '');
  if (!raw) return '长期有效';
  return raw + (t.daysLeft != null ? '（剩 ' + Math.max(0, t.daysLeft) + ' 天）' : '');
}
function balanceBarHTML() {
  if (!CTX || CTX.isPlatform || !CTX.tenant) return '';
  const bal = CTX.balances || {};
  const item = (label, val) => '<span style="white-space:nowrap">' + label + ' <b>' + val + '</b></span>';
  return '<div class="trial-bar" style="display:flex;gap:18px;flex-wrap:wrap;align-items:center" aria-label="余额条">' +
    item('直播时长', Number(bal['直播时长'] || 0).toFixed(1) + 'h') +
    item('合成字数', Number(bal['合成字数'] || 0) + ' 字') +
    item('算力', Number(bal['算力'] || 0)) +
    item('到期日', esc(expiryLabelPC())) +
    '<span class="muted" style="font-size:12px">算力用于买音色槽位（50/个）、新增直播位（500/个）等</span>' +
    '<button class="btn mini primary" id="balanceRechargeBtn" style="margin-left:auto">联系开通 / 输入兑换码</button></div>';
}

function render() {
  if (CURRENT === 'hub') CURRENT = 'console';
  const m = byId(CURRENT) || visibleModules()[0] || MODULES[0];
  renderNav();
  const tn = CTX && CTX.tenant ? CTX.tenant.name : '';
  const role = myRole();
  $('#crumb').innerHTML = (tn ? '<span class="tenant-badge">' + esc(tn) + '</span>' : '') +
    esc(m.group) + ' / <b>' + esc(m.name) + '</b>' + (role ? '<span class="role-chip">' + esc(role) + '</span>' : '');
  $('#avatar').textContent = USER ? (USER.name || USER.username || '管').slice(0, 1) : '管';
  const unread = (DB.notices || []).filter(n => !n.read).length + annUnread().length;
  $('#noticeDot').style.display = unread ? 'block' : 'none';
  const c = $('#content');
  const banner = (CTX && CTX.user && CTX.user.impersonate)
    ? '<div class="impersonate-bar">正在以平台管理员身份查看该租户数据，此操作会记入审计日志。' +
      '<button id="exitImpersonate">退出并返回平台</button></div>' : '';
  const tenantExpired = !!(CTX && CTX.tenant && CTX.tenant.expired);
  const trial = tenantExpired
    ? '<div class="trial-bar" style="background:#fef2f2;border-color:#fecaca;color:#b91c1c"><b>账号已到期，开播已暂停。</b>' +
      '你可以继续登录查看数据；兑换卡密或联系平台开通后即可恢复开播，不用重新注册。' +
      ' <button class="btn mini primary" id="expiredRedeemBtn" style="margin-left:8px">输入兑换码</button>' +
      ' <button class="btn mini" id="trialBuyBtn" style="margin-left:6px">联系开通 / 查看套餐</button></div>'
    : (CTX && CTX.tenant && CTX.tenant.plan === '试用' && CTX.tenant.daysLeft !== null && CTX.tenant.daysLeft <= 7)
      ? '<div class="trial-bar">试用期还剩 ' + Math.max(0, CTX.tenant.daysLeft) + ' 天，联系开通正式套餐或兑换卡密可延长；到期后仍可登录兑换，不会锁门外。' +
        ' <button class="btn mini primary" id="trialBuyBtn" style="margin-left:8px">联系开通 / 查看套餐</button></div>' : '';
  const balBar = balanceBarHTML();
  if (m.custom === 'dashboard') c.innerHTML = banner + trial + balBar + dashboardHTML();
  else if (m.custom === 'matrix') c.innerHTML = banner + trial + balBar + matrixHTML();
  else if (m.custom === 'console') c.innerHTML = banner + trial + balBar + consoleHTML();
  else if (m.custom === 'tasks') c.innerHTML = banner + trial + balBar + tasksHTML();
  else if (m.custom === 'products') c.innerHTML = banner + trial + balBar + productsHTML();
  else if (m.custom === 'fragments') c.innerHTML = banner + trial + balBar + fragmentsHTML();
  else if (m.custom === 'sessions') c.innerHTML = banner + trial + balBar + sessionsHTML();
  else if (m.custom === 'synthetic') c.innerHTML = banner + trial + balBar + syntheticHTML();
  else if (m.custom === 'scripts') c.innerHTML = banner + trial + balBar + scriptsHTML();
  else if (m.custom === 'voice') c.innerHTML = banner + trial + balBar + voiceHTML();
  else if (m.custom === 'clients') c.innerHTML = banner + trial + balBar + clientsHTML();
  else if (m.custom === 'system') c.innerHTML = banner + systemHTML();
  else if (m.custom === 'douyin') c.innerHTML = banner + douyinHTML();
  else if (m.custom === 'reply') c.innerHTML = banner + replyHTML();
  else if (m.custom === 'users') c.innerHTML = banner + usersHTML();
  else if (m.custom === 'pdash') c.innerHTML = banner + platformDashHTML();
  else if (m.custom === 'porders') c.innerHTML = banner + platformOrdersHTML();
  else if (m.custom === 'pbilling') c.innerHTML = banner + platformBillingHTML();
  else if (m.custom === 'announce') c.innerHTML = banner + platformAnnHTML();
  else if (m.custom === 'padmins') c.innerHTML = banner + platformAdminsHTML();
  else if (m.custom === 'psessions') c.innerHTML = banner + platformSessionsHTML();
  else if (m.custom === 'pops') c.innerHTML = banner + platformOpsHTML();
  else if (m.custom === 'analytics') c.innerHTML = banner + platformAnalyticsHTML();
  else if (m.custom === 'tenants') c.innerHTML = banner + tenantsHTML();
  else if (m.custom === 'oem') c.innerHTML = banner + oemHTML();
  else if (m.custom === 'audit') c.innerHTML = banner + auditHTML();
  else if (m.custom === 'billing') c.innerHTML = banner + billingHTML();
  else if (m.custom === 'security') c.innerHTML = banner + securityHTML();
  else if (m.custom === 'realname') c.innerHTML = banner + realnameHTML();
  else c.innerHTML = banner + trial + balBar + listHTML(m);
  bindPage(m);
  const ei = $('#exitImpersonate'); if (ei) ei.onclick = exitImpersonate;
  const tb = $('#trialBuyBtn'); if (tb) tb.onclick = openPackageCheckout;
  const er = $('#expiredRedeemBtn'); if (er) er.onclick = openRedeemModal;
  const brb = $('#balanceRechargeBtn'); if (brb) brb.onclick = openPackageCheckout;
}
$('#noticeBtn').onclick = showNotices;

async function doLogout() {
  if (!confirm('确认退出登录？')) return;
  try { await api('/api/logout', 'POST', {}); } catch (e) { }
  localStorage.removeItem('og_token');
  localStorage.removeItem('og_orig');
  TOKEN = ''; CTX = null; USER = null; DB = {};
  BRAND = null;                    // 丢掉登录态品牌快照，按公开接口重新取（含最新开关）
  renderLogin();
  loadPublicBrand().then(() => { if (!TOKEN) renderLogin(); });
  toast('已退出登录');
}
$('#logoutBtn').onclick = doLogout;
if ($('#changePasswordBtn')) $('#changePasswordBtn').onclick = openChangePasswordModal;

/* ---------------- 全局音频试听 / 5秒复刻 / 实时 VU 电平表 ---------------- */
let ACTIVE_AUDIO = null;
let ACTIVE_WAVE_ID = '';
let PC_DUCK_CTRL = null;
let PC_DUCK_META = { enabled: false, ducked: false, db: -96, pct: 0, thresholdDb: -34, duckVolume: 0.08 };
let VOICE_PREVIEW_TEXT = '欢迎来到直播间，新来的朋友点个关注！今天主推这款高性价比好物，下单立享直播间专属优惠！';
let VOICE_VIEW_MODE = 'cards';
let VOICE_FILTER = { language: '全部', dialect: '全部', style: '全部', source: 'all' };
const VOICE_LANGS = ['中文','英文','法语','德语','日语','韩语','俄语','泰语','越南语','马来语','西班牙语'];
const VOICE_DIALECTS = ['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海'];
const VOICE_STYLES = ['带货女声','带货男声','普通话女声','普通话男声','方言音色','多语种','特色音色'];

function stopVoiceAuditionUI() {
  if (ACTIVE_AUDIO) { try { ACTIVE_AUDIO.pause(); ACTIVE_AUDIO.src = ''; } catch (e) {} ACTIVE_AUDIO = null; }
  if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) {} }
  ACTIVE_WAVE_ID = '';
  document.querySelectorAll('.wave-bars.playing').forEach(el => el.classList.remove('playing'));
}

async function playVoiceAudition(voiceId, text, waveSelector) {
  stopVoiceAuditionUI();
  const sampleText = String(text || VOICE_PREVIEW_TEXT).trim() || VOICE_PREVIEW_TEXT;
  const waveEl = waveSelector ? document.querySelector(waveSelector) : null;
  if (waveEl) waveEl.classList.add('playing');
  ACTIVE_WAVE_ID = voiceId || 'default';
  try {
    const r = await api('/api/action/previewVoice', 'POST', { id: voiceId || '', text: sampleText });
    if (r && r.mode === 'audio' && r.url) {
      const a = new Audio(r.url);
      ACTIVE_AUDIO = a;
      if (PC_DUCK_CTRL) PC_DUCK_CTRL.attachAudio(a);
      a.onended = () => { if (waveEl) waveEl.classList.remove('playing'); ACTIVE_AUDIO = null; };
      a.onerror = () => { if (waveEl) waveEl.classList.remove('playing'); toast('音频播放失败，请检查签名或网络'); };
      await a.play();
      toast('▶ 正在试听 · ' + (r.cached ? '命中缓存省字符' : ('计费 ' + (r.billableChars || 0) + ' 字符')));
      return r;
    }
    if (r && r.mapped === false) {
      if (waveEl) waveEl.classList.remove('playing');
      toast(r.reason || '该音色暂不可试听');
    } else if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(sampleText);
      u.lang = 'zh-CN';
      u.onend = () => { if (waveEl) waveEl.classList.remove('playing'); };
      u.onerror = () => { if (waveEl) waveEl.classList.remove('playing'); };
      window.speechSynthesis.speak(u);
      toast('已用本地语音播放（参考朗读）');
    } else {
      if (waveEl) waveEl.classList.remove('playing');
      toast((r && r.reason) || '试听暂时不可用，请稍后再试');
    }
    return r;
  } catch (e) {
    if (waveEl) waveEl.classList.remove('playing');
    toast(e.message);
    return null;
  }
}

async function playVoiceSample(sampleFile, waveSelector) {
  stopVoiceAuditionUI();
  const waveEl = waveSelector ? document.querySelector(waveSelector) : null;
  if (waveEl) waveEl.classList.add('playing');
  try {
    const res = await fetch('/api/voice/sample/' + encodeURIComponent(sampleFile), {
      headers: { Authorization: 'Bearer ' + TOKEN }
    });
    if (!res.ok) throw new Error('样本文件读取失败（' + res.status + '）');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    ACTIVE_AUDIO = a;
    a.onended = () => { if (waveEl) waveEl.classList.remove('playing'); URL.revokeObjectURL(url); ACTIVE_AUDIO = null; };
    a.onerror = () => { if (waveEl) waveEl.classList.remove('playing'); URL.revokeObjectURL(url); toast('原声样本播放失败'); };
    await a.play();
    toast('▶ 正在播放上传/录制的原始声音样本');
  } catch (e) {
    if (waveEl) waveEl.classList.remove('playing');
    toast(e.message);
  }
}

function renderVuBoxHtml(prefix) {
  const segs = Array.from({ length: 18 }, (_, i) => '<div class="vu-seg" data-vu="' + prefix + '" data-idx="' + i + '"></div>').join('');
  const threshPct = Math.max(0, Math.min(100, Math.round(((PC_DUCK_META.thresholdDb + 60) / 54) * 100)));
  return '<div class="vu-box">' +
    '<div class="vu-head">' +
      '<b id="' + prefix + 'DuckState">' + (PC_DUCK_META.enabled ? (PC_DUCK_META.ducked ? '🎙️ 检测到真人说话 · AI 已压低' : '🎙️ 麦克风实时监听中') : '🎙️ 麦克风实时电平 & 真人避让') + '</b>' +
      '<span class="mono muted" id="' + prefix + 'DuckDb">' + (PC_DUCK_META.enabled ? (PC_DUCK_META.db + ' dB') : '未开启') + '</span>' +
    '</div>' +
    '<div class="vu-meter" id="' + prefix + 'VuMeter">' + segs +
      '<div class="vu-thresh-line" id="' + prefix + 'ThreshLine" style="left:' + threshPct + '%"></div>' +
    '</div>' +
    '<div class="vu-controls">' +
      '<button class="btn mini ' + (PC_DUCK_META.enabled ? 'danger' : 'primary') + '" id="' + prefix + 'DuckToggle">' + (PC_DUCK_META.enabled ? '关闭监听' : '开启麦克风监听') + '</button>' +
      '<label>阈值 <input type="range" id="' + prefix + 'DuckThresh" min="-55" max="-15" value="' + PC_DUCK_META.thresholdDb + '" style="width:92px;vertical-align:middle"> <span id="' + prefix + 'DuckThreshVal">' + PC_DUCK_META.thresholdDb + ' dB</span></label>' +
      '<select id="' + prefix + 'DuckVol" style="font-size:12px;padding:3px 6px">' +
        '<option value="0.08"' + (PC_DUCK_META.duckVolume === 0.08 ? ' selected' : '') + '>压低到 8%</option>' +
        '<option value="0"' + (PC_DUCK_META.duckVolume === 0 ? ' selected' : '') + '>说话时静音</option>' +
        '<option value="0.2"' + (PC_DUCK_META.duckVolume === 0.2 ? ' selected' : '') + '>压低到 20%</option>' +
      '</select>' +
    '</div>' +
    '<div class="tip" style="margin-top:8px;line-height:1.6">开启真人避让需允许本 APP 使用麦克风，用于检测真人说话并压低 AI 语音；无需配置 TTS。若未弹出授权窗口，请到手机系统设置中开启麦克风权限后重试。</div></div>';
}

function paintVuMeter(prefix, pct, db, ducked, enabled, thresholdDb) {
  const segs = document.querySelectorAll('[data-vu="' + prefix + '"]');
  const lit = enabled ? Math.round((pct / 100) * segs.length) : 0;
  segs.forEach((el, idx) => {
    el.className = 'vu-seg' + (idx < lit ? (idx >= 15 ? ' hot' : (idx >= 11 ? ' warn' : ' on')) : '');
  });
  const stEl = document.getElementById(prefix + 'DuckState');
  if (stEl) stEl.textContent = enabled ? (ducked ? '🎙️ 检测到真人说话 · AI 已自动压低' : '🎙️ 麦克风监听中（说话即自动避让）') : '🎙️ 麦克风实时电平 & 真人避让';
  const dbEl = document.getElementById(prefix + 'DuckDb');
  if (dbEl) dbEl.textContent = enabled ? (db + ' dB') : '未开启';
  const line = document.getElementById(prefix + 'ThreshLine');
  if (line && thresholdDb != null) {
    line.style.left = Math.max(0, Math.min(100, Math.round(((thresholdDb + 60) / 54) * 100))) + '%';
  }
}

function bindVuMeter(prefix) {
  if (window.LiveDucking && !PC_DUCK_CTRL) {
    PC_DUCK_CTRL = window.LiveDucking.createController({
      audioEl: ACTIVE_AUDIO,
      thresholdDb: PC_DUCK_META.thresholdDb,
      duckVolume: PC_DUCK_META.duckVolume,
      onLevel: (lv) => {
        PC_DUCK_META.db = lv.db; PC_DUCK_META.pct = lv.pct; PC_DUCK_META.ducked = lv.ducked;
        paintVuMeter(prefix, lv.pct, lv.db, lv.ducked, lv.active, lv.thresholdDb);
      },
      onState: (st) => {
        PC_DUCK_META.enabled = st.enabled; PC_DUCK_META.ducked = st.ducked;
        const btn = document.getElementById(prefix + 'DuckToggle');
        if (btn) {
          btn.textContent = st.enabled ? '关闭监听' : '开启麦克风监听';
          btn.className = 'btn mini ' + (st.enabled ? 'danger' : 'primary');
        }
        paintVuMeter(prefix, PC_DUCK_META.pct, st.db, st.ducked, st.enabled, st.thresholdDb);
      }
    });
  }
  const tBtn = document.getElementById(prefix + 'DuckToggle');
  if (tBtn && PC_DUCK_CTRL) tBtn.onclick = async () => {
    try {
      if (PC_DUCK_CTRL.isEnabled()) PC_DUCK_CTRL.stop();
      else { await PC_DUCK_CTRL.start(); toast('麦克风实时监听已开启'); }
    } catch (e) {
      const micErr = {
        NotAllowedError: '麦克风权限被拒绝。请在浏览器地址栏左侧的站点权限中允许「麦克风」后重试',
        NotFoundError: '未检测到可用麦克风，请检查设备连接',
        OverconstrainedError: '未检测到可用麦克风，请检查设备连接',
        NotReadableError: '麦克风被其他应用占用，请关闭占用后重试',
        SecurityError: '当前页面不允许访问麦克风',
      }[e && e.name] || ('无法访问麦克风：' + ((e && e.message) || '未知错误'));
      toast(micErr);
    }
  };
  const th = document.getElementById(prefix + 'DuckThresh');
  if (th) th.oninput = () => {
    const val = Number(th.value);
    PC_DUCK_META.thresholdDb = val;
    if (PC_DUCK_CTRL) PC_DUCK_CTRL.setThresholdDb(val);
    const vEl = document.getElementById(prefix + 'DuckThreshVal');
    if (vEl) vEl.textContent = val + ' dB';
    paintVuMeter(prefix, PC_DUCK_META.pct, PC_DUCK_META.db, PC_DUCK_META.ducked, PC_DUCK_META.enabled, val);
  };
  const dv = document.getElementById(prefix + 'DuckVol');
  if (dv) dv.onchange = () => {
    const v = Number(dv.value);
    PC_DUCK_META.duckVolume = v;
    if (PC_DUCK_CTRL) PC_DUCK_CTRL.setDuckVolume(v);
  };
}

function openQuickVoiceRecorder(onCreated) {
  let recTimer = null;
  let mediaRec = null;
  let mediaStream = null;
  let audioCtx = null;
  let lvlTimer = null;
  let chunks = [];
  let recordedSample = null;
  let startMs = 0;

  const stopTracks = () => {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (lvlTimer) { clearInterval(lvlTimer); lvlTimer = null; }
    if (mediaRec && mediaRec.state === 'recording') { try { mediaRec.stop(); } catch (e) {} }
    if (mediaStream) { try { mediaStream.getTracks().forEach(t => t.stop()); } catch (e) {} mediaStream = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
  };

  const segs = Array.from({ length: 18 }, (_, i) => '<div class="vu-seg" data-vu="recModal" data-idx="' + i + '"></div>').join('');
  openModal('🎙️ 5–15 秒快速声音复刻',
    '<div class="tip">支持直接点击录制（建议 6–12 秒清晰朗读）或选择本地 MP3/WAV/M4A 音频自动转 16kHz WAV 提交复刻。</div>' +
    '<div class="form-grid" style="margin-top:10px">' +
      '<div class="field"><label>音色名称</label><input id="rvName" placeholder="如：金牌女主播小悦" value="专属克隆音色"></div>' +
      '<div class="field"><label>角色</label><select id="rvRole"><option>主播</option><option>助播</option><option>通用</option></select></div>' +
      '<div class="field"><label>性别</label><select id="rvGender"><option>女声</option><option>男声</option></select></div>' +
      '<div class="field"><label>语言 / 方言</label><select id="rvDialect"><option>普通话</option><option>广东</option><option>四川</option><option>上海</option><option>湖南</option><option>河南</option><option>闽南</option><option>英语</option></select></div>' +
    '</div>' +
    '<div class="vu-box" style="margin-top:14px">' +
      '<div class="vu-head"><b id="recStatusText">准备就绪 · 点击下方开始录音或选择文件</b><span class="mono" id="recClock">0.0s / 15s</span></div>' +
      '<div class="vu-meter">' + segs + '</div>' +
      '<div class="tip" style="margin:8px 0 0;font-size:12px">建议朗读：「欢迎大家来到直播间，新来的朋友点点关注，今天全场好物直降到底！」</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button class="btn primary" id="rvStartRec" type="button">🎙️ 开始录音</button>' +
        '<button class="btn" id="rvStopRec" type="button" disabled>⏹ 停止录音</button>' +
        '<button class="btn" id="rvPickFile" type="button">📁 选择本地音频自动转码</button>' +
        '<input type="file" id="rvFile" accept="audio/*" style="display:none">' +
      '</div>' +
    '</div>',
    [
      { label: '取消', run: () => { stopTracks(); closeModal(); } },
      { label: '提交云端复刻', cls: 'primary', run: async () => {
        const name = ($('#rvName').value || '').trim();
        if (!name) return toast('请填写音色名称');
        const dial = $('#rvDialect').value;
        const lang = dial === '英语' ? '英语' : '中文';
        const payload = {
          name, role: $('#rvRole').value, gender: $('#rvGender').value,
          language: lang, dialect: dial === '英语' ? '普通话' : dial,
          duration: recordedSample ? (Math.max(5, Math.round(recordedSample.durationSec)) + '秒') : '8秒',
          sampleSeconds: recordedSample ? recordedSample.durationSec : 8,
          sampleDataUrl: recordedSample ? ('data:audio/wav;base64,' + recordedSample.base64) : '',
          sampleExt: 'wav'
        };
        try {
          const r = await api('/api/action/trainVoice', 'POST', payload);
          stopTracks();
          closeModal();
          toast(r.mode === 'real' ? '已提交云端音色复刻，稍后自动训练完成' : '音色已创建（可直接试听与开播）');
          await reload();
          if (typeof onCreated === 'function' && r.item) onCreated(r.item);
        } catch (e) { toast(e.message); }
      } }
    ]);

  const oldClose = $('#mClose');
  if (oldClose) oldClose.onclick = () => { stopTracks(); closeModal(); };

  $('#rvStartRec').onclick = async () => {
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        const src = audioCtx.createMediaStreamSource(mediaStream);
        const an = audioCtx.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        const arr = new Uint8Array(an.fftSize);
        lvlTimer = setInterval(() => {
          an.getByteTimeDomainData(arr);
          let sum = 0; for (let i = 0; i < arr.length; i++) { const v = (arr[i] - 128) / 128; sum += v * v; }
          const db = Math.max(-96, Math.round(20 * Math.log10(Math.max(1e-6, Math.sqrt(sum / arr.length)))));
          const pct = Math.max(0, Math.min(100, Math.round(((db + 60) / 54) * 100)));
          paintVuMeter('recModal', pct, db, false, true);
        }, 65);
      }
      chunks = [];
      mediaRec = new MediaRecorder(mediaStream);
      mediaRec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
      mediaRec.onstop = async () => {
        const blob = new Blob(chunks, { type: mediaRec.mimeType || 'audio/webm' });
        const dur = Math.max(1, Math.round((Date.now() - startMs) / 100) / 10);
        $('#recStatusText').textContent = '正在转码 16kHz WAV…';
        try {
          const conv = window.LiveAudioTools
            ? await window.LiveAudioTools.fileToWavBase64(new File([blob], 'record.webm'), 16000)
            : { base64: '', durationSec: dur };
          recordedSample = { base64: conv.base64, durationSec: conv.durationSec || dur };
          $('#recStatusText').textContent = '✅ 录音完成（' + recordedSample.durationSec + 's WAV），请点「提交云端复刻」';
        } catch (err) { $('#recStatusText').textContent = '转码失败：' + err.message; }
      };
      startMs = Date.now();
      mediaRec.start();
      $('#rvStartRec').disabled = true;
      $('#rvStopRec').disabled = false;
      $('#recStatusText').textContent = '🔴 正在录音，请清晰朗读…';
      recTimer = setInterval(() => {
        const sec = (Date.now() - startMs) / 1000;
        if ($('#recClock')) $('#recClock').textContent = sec.toFixed(1) + 's / 15s';
        if (sec >= 15) $('#rvStopRec').click();
      }, 100);
    } catch (e) {
      const micErr = {
        NotAllowedError: '麦克风权限被拒绝。请在浏览器地址栏左侧的站点权限中允许「麦克风」后重试，或改用「选择音频文件」',
        NotFoundError: '未检测到可用麦克风，请检查设备连接，或改用「选择音频文件」',
        OverconstrainedError: '未检测到可用麦克风，请检查设备连接，或改用「选择音频文件」',
        NotReadableError: '麦克风被其他应用占用，请关闭占用后重试，或改用「选择音频文件」',
        SecurityError: '当前页面不允许访问麦克风，请改用「选择音频文件」',
      }[e && e.name] || ('无法访问麦克风：' + ((e && e.message) || '未知错误') + '。可改用「选择音频文件」');
      toast(micErr);
    }
  };

  $('#rvStopRec').onclick = () => {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (lvlTimer) { clearInterval(lvlTimer); lvlTimer = null; }
    if (mediaRec && mediaRec.state === 'recording') mediaRec.stop();
    if (mediaStream) { try { mediaStream.getTracks().forEach(t => t.stop()); } catch (e) {} mediaStream = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    $('#rvStartRec').disabled = false;
    $('#rvStopRec').disabled = true;
    paintVuMeter('recModal', 0, -96, false, false);
  };

  $('#rvPickFile').onclick = () => $('#rvFile').click();
  $('#rvFile').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    $('#recStatusText').textContent = '正在转码 ' + f.name + ' …';
    try {
      const conv = window.LiveAudioTools ? await window.LiveAudioTools.fileToWavBase64(f, 16000) : null;
      if (!conv || !conv.base64) throw new Error('浏览器转码工具未就绪');
      recordedSample = conv;
      $('#recStatusText').textContent = '✅ 已转码 WAV（' + conv.durationSec + 's），可点「提交云端复刻」';
      $('#recClock').textContent = conv.durationSec + 's';
    } catch (err) { toast('音频解析失败：' + err.message); }
  };
}

/* ---------------- 音色试听卡片库 ---------------- */
function voiceCardHTML(v, idx, selectedId, compact) {
  const isSel = selectedId && v.id === selectedId;
  const waveId = (compact ? 'wizWave_' : 'vcWave_') + idx;
  const modeLabel = v.mode === 'real' ? '真实复刻' : (v.engine === '声音克隆' ? '克隆音色' : '系统内置');
  const mapped = v.providerVoices ? Object.keys(v.providerVoices).some(k => String(v.providerVoices[k] || '').trim()) : true;
  const waves = Array.from({ length: 14 }, () => '<i></i>').join('');
  return '<div class="voice-card' + (isSel ? ' selected' : '') + '" data-vcard="' + esc(v.id) + '">' +
    '<div class="voice-card-top">' +
      '<div class="voice-avatar">' + esc((v.name || '音').slice(0, 1)) + '</div>' +
      '<div style="min-width:0;flex:1">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
          '<b style="font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(v.name) + '</b>' +
          badge(v.status || '训练完成') +
        '</div>' +
        '<div class="voice-tags" style="margin-top:4px">' +
          '<span class="voice-tag">' + esc(v.role || '主播') + '</span>' +
          '<span class="voice-tag">' + esc(v.gender || '女声') + '</span>' +
          '<span class="voice-tag">' + esc(v.language || '中文') + '·' + esc(v.dialect || '普通话') + '</span>' +
          (v.style ? '<span class="voice-tag">' + esc(v.style) + '</span>' : '') +
          '<span class="voice-tag">' + esc(modeLabel) + '</span>' +
          (v.engine === '系统内置' && v.providerVoices ? '<span class="voice-tag" style="' + (mapped ? 'color:#16a34a' : 'color:#d97706') + '">' + (mapped ? '已映射' : '暂不可试听') + '</span>' : '') +
          (v.engine !== '系统内置' && Number(v.trainCount) > 0 ? '<span class="voice-tag">再训练 ' + Number(v.trainCount) + '/15</span>' : '') +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="wave-row">' +
      '<div class="wave-bars' + (ACTIVE_WAVE_ID === v.id ? ' playing' : '') + '" id="' + waveId + '">' + waves + '</div>' +
      '<button class="btn mini primary" data-vaud="' + esc(v.id) + '" data-wave="#' + waveId + '" type="button">▶ 试听</button>' +
      (v.sampleFile ? '<button class="btn mini" data-vsample="' + esc(v.sampleFile) + '" data-wave="#' + waveId + '" type="button">原声</button>' : '') +
    '</div>' +
    (v.failReason ? '<div class="fail-t" style="font-size:11.5px">失败原因：' + esc(v.failReason) + '</div>' : '') +
    (compact
      ? '<div class="voice-card-ops"><button class="btn mini ' + (isSel ? 'primary' : '') + '" data-wselvoice="' + esc(v.id) + '" type="button">' + (isSel ? '✓ 已选为主播音色' : '选定此音色') + '</button></div>'
      : '<div class="voice-card-ops">' +
          (v.status === '训练中' ? '<button class="btn mini" data-vquery="' + esc(v.id) + '">查训练进度</button>' : '') +
          (v.engine !== '系统内置' ? '<button class="btn mini" data-vretrain="' + esc(v.id) + '">再训练（' + (Number(v.trainCount) || 0) + '/15）</button>' : '') +
          '<button class="btn mini" data-vedit="' + esc(v.id) + '">编辑</button>' +
          '<button class="btn mini danger" data-vdel="' + esc(v.id) + '">删除</button>' +
        '</div>') +
  '</div>';
}

function voiceHTML() {
  const list = DB.voiceClones || [];
  const kw = SEARCH.toLowerCase();
  const f = VOICE_FILTER;
  const filtered = list.filter(r => {
    if (kw && !JSON.stringify(r).toLowerCase().includes(kw)) return false;
    if (f.language !== '全部' && (r.language || '中文') !== f.language) return false;
    if (f.dialect !== '全部' && (r.dialect || '普通话') !== f.dialect) return false;
    if (f.style !== '全部' && (r.style || '') !== f.style) return false;
    if (f.source === 'builtin' && r.engine !== '系统内置') return false;
    if (f.source === 'clone' && r.engine === '系统内置') return false;
    return true;
  });
  const sel = (id, opts, val) => '<select id="' + id + '" style="padding:7px 9px;border:1px solid var(--line);border-radius:8px">' + opts.map(o => '<option value="' + esc(o.v) + '"' + (String(val) === String(o.v) ? ' selected' : '') + '>' + esc(o.l) + '</option>').join('') + '</select>';
  const filterBar = '<div class="panel box" style="margin-bottom:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
    '<span class="muted">筛选：</span>' +
    sel('vfLang', [{ v: '全部', l: '全部语种' }, ...VOICE_LANGS.map(x => ({ v: x, l: x }))], f.language) +
    sel('vfDialect', [{ v: '全部', l: '全部方言' }, ...VOICE_DIALECTS.map(x => ({ v: x, l: x }))], f.dialect) +
    sel('vfStyle', [{ v: '全部', l: '全部风格' }, ...VOICE_STYLES.map(x => ({ v: x, l: x }))], f.style) +
    sel('vfSource', [{ v: 'all', l: '全部来源' }, { v: 'builtin', l: '系统音色' }, { v: 'clone', l: '我的克隆' }], f.source) +
    '<span class="muted">共 ' + filtered.length + ' / ' + list.length + ' 个音色</span>' +
    '<span class="muted" style="font-size:12px">标「暂不可试听」的系统音色在当前通道下暂不可用</span>' +
  '</div>';
  const body = VOICE_VIEW_MODE === 'table'
    ? '<div class="panel table-wrap"><table><thead><tr><th>音色名称</th><th>用途</th><th>性别</th><th>语言/方言</th><th>来源</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (filtered.map(r => '<tr><td><b>' + esc(r.name) + '</b></td><td>' + esc(r.role) + '</td><td>' + esc(r.gender) + '</td><td>' + esc((r.language || '') + ' / ' + (r.dialect || '')) + '</td><td>' + esc(r.engine) + '</td><td>' + badge(r.status) + '</td><td><button class="btn mini primary" data-vaud="' + esc(r.id) + '">▶ 试听</button> <button class="btn mini" data-vedit="' + esc(r.id) + '">编辑</button> <button class="btn mini danger" data-vdel="' + esc(r.id) + '">删除</button></td></tr>').join('') || '<tr><td colspan="7" class="empty">暂无音色</td></tr>') +
      '</tbody></table></div>'
    : '<div class="voice-grid">' + (filtered.map((v, i) => voiceCardHTML(v, i, '', false)).join('') || '<div class="panel box empty" style="grid-column:1/-1">暂无音色，点击「录制 5–15 秒声音复刻」立即打造专属主播声线</div>') + '</div>';

  const slot = voiceSlotInfoPC();
  const slotStrip = '<div class="slot-strip">' +
    '<div class="slot-box"><span>声音槽位总数</span><b>' + (Number(slot.total) || 0) + '</b></div>' +
    '<div class="slot-box"><span>已用（克隆音色）</span><b>' + (Number(slot.used) || 0) + '</b></div>' +
    '<div class="slot-box hot"><span>剩余可用</span><b>' + (Number(slot.remain) || 0) + '</b></div>' +
    '<div class="slot-box" style="text-align:left"><span>构成</span><div style="font-size:12.5px;color:var(--sub);margin-top:4px;line-height:1.6">套餐含 ' + (Number(slot.planVoices) || 0) + ' 个 + 已购 ' + (Number(slot.purchased) || 0) + ' 个<br>系统内置音色不占槽位 · 单价 ' + (Number(slot.pricePerSlot) || 50) + ' 算力/个</div></div>' +
  '</div>';

  return '<div class="page-head"><h1>音色库与实时试听</h1><p>系统预置 60 个音色（带货/普通话/方言/多语种）+ 5 秒录音复刻自己的声音，克隆音色可再训练（≤15 次）</p></div>' +
    '<div class="toolbar">' +
      '<input class="search" id="listSearch" placeholder="搜索音色名、方言、角色…" value="' + esc(SEARCH) + '">' +
      '<button class="btn primary" id="vcRecordBtn">🎙️ 录制 5–15 秒复刻</button>' +
      '<button class="btn" id="vcTestLinkBtn">⚡ 试听默认合成链路</button>' +
      '<button class="btn" id="vcBuySlots">购买声音槽位</button>' +
      '<button class="btn" id="vcToggleView">' + (VOICE_VIEW_MODE === 'cards' ? '切换表格视图' : '切换试听卡片') + '</button>' +
    '</div>' +
    slotStrip +
    filterBar +
    '<div class="panel box" style="margin-bottom:16px">' +
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
        '<span class="muted" style="white-space:nowrap">试听台词：</span>' +
        '<input id="vcPreviewLine" style="flex:1;min-width:260px;padding:8px 11px;border:1px solid var(--line);border-radius:8px" value="' + esc(VOICE_PREVIEW_TEXT) + '">' +
        '<button class="btn mini" id="vcStopPlay">⏹ 停止试听</button>' +
      '</div>' +
    '</div>' +
    body;
}

function bindVoice() {
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos, pos); } };
  const bindFilter = (id, key) => { const el = $(id); if (el) el.onchange = () => { VOICE_FILTER[key] = el.value; render(); }; };
  bindFilter('#vfLang', 'language'); bindFilter('#vfDialect', 'dialect'); bindFilter('#vfStyle', 'style'); bindFilter('#vfSource', 'source');
  const pl = $('#vcPreviewLine');
  if (pl) pl.onchange = () => { VOICE_PREVIEW_TEXT = pl.value; };
  if ($('#vcStopPlay')) $('#vcStopPlay').onclick = stopVoiceAuditionUI;
  if ($('#vcRecordBtn')) $('#vcRecordBtn').onclick = () => openQuickVoiceRecorder();
  if ($('#vcTestLinkBtn')) $('#vcTestLinkBtn').onclick = () => playVoiceAudition('', $('#vcPreviewLine') ? $('#vcPreviewLine').value : VOICE_PREVIEW_TEXT, '');
  if ($('#vcBuySlots')) $('#vcBuySlots').onclick = () => openAction(byId('voice'), byId('voice').actions[1]);
  if ($('#vcToggleView')) $('#vcToggleView').onclick = () => { VOICE_VIEW_MODE = VOICE_VIEW_MODE === 'cards' ? 'table' : 'cards'; render(); };

  document.querySelectorAll('[data-vaud]').forEach(b => b.onclick = () => {
    const txt = ($('#vcPreviewLine') && $('#vcPreviewLine').value) || VOICE_PREVIEW_TEXT;
    playVoiceAudition(b.dataset.vaud, txt, b.dataset.wave || '');
  });
  document.querySelectorAll('[data-vsample]').forEach(b => b.onclick = () => playVoiceSample(b.dataset.vsample, b.dataset.wave || ''));
  document.querySelectorAll('[data-vquery]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/action/queryVoice', 'POST', { id: b.dataset.vquery }); toast('当前状态：' + ((r && r.item && r.item.status) || '已更新')); await reload(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-vretrain]').forEach(b => b.onclick = () => openRetrainModal(b.dataset.vretrain));
  document.querySelectorAll('[data-vedit]').forEach(b => b.onclick = () => {
    const item = (DB.voiceClones || []).find(x => x.id === b.dataset.vedit);
    if (!item) return;
    openForm('编辑音色', byId('voice').fields, item, async v => { await api('/api/voiceClones/' + item.id, 'PUT', v); toast('已保存'); await reload(); });
  });
  document.querySelectorAll('[data-vdel]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除该音色？')) return;
    try { await api('/api/action/deleteVoice', 'POST', { id: b.dataset.vdel }); toast('已删除'); await reload(); }
    catch (e) { toast(e.message); }
  });
}

/* ---------------- 首页 · 三步极速开播向导 + 数据总览 ---------------- */

/** 声音再训练弹窗：追加一段样本重新训练（≤15 次，计数服务端落库） */
function openRetrainModal(voiceId) {
  const item = (DB.voiceClones || []).find(x => x.id === voiceId);
  if (!item) return;
  const body = '<div class="tip" style="margin-bottom:10px">给「' + esc(item.name) + '」追加一段更清晰的样本重新训练（已用 ' + (Number(item.trainCount) || 0) + '/15 次）。建议 5–30 秒、安静环境、与原样本同一人声。</div>' +
    '<div class="field full"><label>训练样本音频</label><input type="file" id="rtFile" accept="audio/*"></div>' +
    '<div class="field full"><label>样本时长（秒，可选）</label><input type="number" id="rtSecs" min="1" max="120" placeholder="如 12"></div>';
  openModal('声音再训练 · ' + item.name, body, [
    { label: '取消', run: closeModal },
    { label: '提交再训练', cls: 'primary', run: async () => {
      const f = $('#rtFile') && $('#rtFile').files && $('#rtFile').files[0];
      if (!f) { toast('请先选择样本音频文件'); return; }
      const dataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(f); });
      const ext = (f.name.split('.').pop() || 'wav').toLowerCase();
      try {
        const r = await api('/api/action/retrainVoice', 'POST', { id: voiceId, sampleDataUrl: dataUrl, sampleExt: ext, sampleSeconds: Number($('#rtSecs') && $('#rtSecs').value) || 0 });
        toast((r && r.notice) || '再训练已提交');
        closeModal(); await reload();
      } catch (e) { toast(e.message); }
    } },
  ]);
}
let WIZ = {
  step: 1,
  voiceId: '',
  productId: '',
  productName: '',
  sellingPoints: '',
  rules: '',
  afterSales: '',
  price: '',
  liveType: '带货',
  priceMechanism: '',
  cartLink: '',
  groupBuy: { couponNote: '', storeAddress: '', businessHours: '' },
  industry: '通用电商',
  style: 'passion',
  scene: '带货直播',
  platform: '抖音',
  audioMode: 5,
  language: '中文',
  dialect: '普通话',
  streamText: '',
  riskNotice: '',
  shareUrl: '',
  parsedRoom: null,
  seatId: ''
};
let WIZ_JUST_LAUNCHED = false;
const SCRIPT_INDUSTRIES = ['通用电商','餐饮美食','美业丽人','服饰穿搭','食品生鲜','3C数码家电','酒旅景区','家居日百','教育培训','汽车车品'];
const SCRIPT_STYLES = [
  ['passion','激情促单型'],['expert','专业干货拆解'],['chatty','闺蜜/朋友种草'],['store','门店实景/产地直发']
];

function buildQuickStarterScript(prodName, selling, price) {
  // 示范稿：没填的项用「须替换」占位，不替商家编商品、卖点、价格和承诺。
  const nm = prodName || '（须替换：你的商品名）';
  const sell = selling || '（须替换：核实过的真实卖点）';
  const pr = price || '（须替换：真实售价，以商品页为准）';
  return '【示例·开场（须替换）】欢迎来到直播间，今天给大家介绍' + nm + '，这里换成你自己的开场白。\n' +
    '【示例·卖点（须替换）】这款的特点是' + sell + '，价格是' + pr + '，规格和售后以商品页说明为准。\n' +
    '【示例·互动（须替换）】有尺码或规格问题可以在公屏留言，这里换成你自己的答疑和下单说明，不要写没核实过的承诺。';
}

function dashboardHTML() {
  const n = (k) => (DB[k] || []).length;
  const bal = (t) => Number((CTX && CTX.balances && CTX.balances[t]) || 0); // 与余额条/H5 同口径，取服务端余额
  const voices = DB.voiceClones || [];
  const prods = DB.products || [];
  const seats = DB.liveSeats || [];
  const tasks = DB.liveTasks || [];
  const live = tasks.filter(t => t.status === '直播中');
  if (!WIZ.voiceId && voices.length) WIZ.voiceId = voices[0].id;
  if (!WIZ.seatId && seats.length) WIZ.seatId = seats[0].id;
  // 小魔推式：向导继承当前任务的商品/平台/场景（仅在用户尚未手动选择时生效）
  const _wizTask = (DB.liveTasks || []).find(t => t.id === LIVE_ID);
  if (_wizTask) {
    const _wpId = _wizTask.activeProductId || _wizTask.productId;
    if (!WIZ.productId && _wpId && prods.some(p => p.id === _wpId)) WIZ.productId = _wpId;
    if (!WIZ.platformChosen && _wizTask.platform) WIZ.platform = _wizTask.platform;
    if (!WIZ.sceneChosen && _wizTask.liveType) {
      const _st = { '带货': '带货直播', '团购': '团购直播', '普通': '普通直播' }[_wizTask.liveType];
      if (_st) WIZ.scene = _st;
    }
  }
  if (!WIZ.productId && prods.length) {
    WIZ.productId = prods[0].id;
    if (!WIZ.productName) WIZ.productName = prods[0].name || '';
    if (!WIZ.sellingPoints && prods[0].sellingPoints) WIZ.sellingPoints = prods[0].sellingPoints.join('，');
    if (!WIZ.price && prods[0].price != null) WIZ.price = String(prods[0].price) + (prods[0].unit ? ('元/' + prods[0].unit) : '元');
  }

  const selVoice = voices.find(v => v.id === WIZ.voiceId);
  const stepTabs = [
    { num: 1, title: '① 选定 / 5秒复刻音色', sub: selVoice ? ('已选：' + selVoice.name) : '录 5–15 秒或选默认音色', done: !!selVoice },
    { num: 2, title: '② 选商品生成分段话术', sub: WIZ.streamText ? ('已备好 ' + WIZ.streamText.length + ' 字分段话术') : '选商品与 8 种播报模式', done: !!WIZ.streamText.trim() },
    { num: 3, title: '③ 接弹幕直连一键开播', sub: WIZ.parsedRoom ? (WIZ.parsedRoom.platformName + ' · ' + WIZ.parsedRoom.roomId) : '选机位或贴链接直接开播', done: live.length > 0 }
  ].map(s => '<div class="wiz-step' + (WIZ.step === s.num ? ' active' : (s.done ? ' done' : '')) + '" data-wstep="' + s.num + '">' +
    '<div class="wiz-num">' + (s.done && WIZ.step !== s.num ? '✓' : s.num) + '</div>' +
    '<div class="wiz-step-meta"><b>' + esc(s.title) + '</b><small>' + esc(s.sub) + '</small></div></div>').join('');

  let stepBody = '';
  if (WIZ.step === 1) {
    const previewList = voices.slice(0, 4);
    stepBody =
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px">' +
        '<div><b>选择本次直播的主播音色</b> <span class="muted">直接点「试听」体验声音；未配云端 TTS Key 时自动用浏览器语音免费试听</span></div>' +
        '<div style="display:flex;gap:8px"><button class="btn primary mini" id="wizRecVoice" type="button">🎙️ 录制 5–15 秒声音复刻</button><button class="btn mini" data-go="voice" type="button">进入完整音色库</button></div>' +
      '</div>' +
      '<div class="voice-grid">' + (previewList.map((v, i) => voiceCardHTML(v, i, WIZ.voiceId, true)).join('') || '<div class="empty">暂无音色，点右上角「录制 5–15 秒声音复刻」立即新建</div>') + '</div>';
  } else if (WIZ.step === 2) {
    const prodOpts = '<option value="">— 手动填写商品卖点 —</option>' + prods.map(p => '<option value="' + esc(p.id) + '"' + (WIZ.productId === p.id ? ' selected' : '') + '>' + esc(p.name) + '（¥' + esc(p.price) + '）</option>').join('');
    const modeOpts = [
      [5,'5 · 全拟人模式（推荐：自然停顿+自动答弹幕）'],
      [1,'1 · 半自由模式（按话术逐段播+弹幕插话）'],
      [0,'0 · 全自由模式（AI 自由讲解商品与答疑）'],
      [4,'4 · 碎片化音频（AI 与上传主辅实录混播）'],
      [3,'3 · 助播模式（真人主讲，AI 仅欢迎/报时/答疑）'],
      [2,'2 · 关闭模式（严格按原稿朗读，不改写）'],
      [6,'6 · 唠星人模式（不播商品稿，纯公屏高频互动）'],
      [7,'7 · 碎音频二创（历史音频切片随机去重重组）']
    ].map(m => '<option value="' + m[0] + '"' + (Number(WIZ.audioMode) === m[0] ? ' selected' : '') + '>' + esc(m[1]) + '</option>').join('');
    const curProd = prods.find(p => p.id === WIZ.productId);
    const indOpts = SCRIPT_INDUSTRIES.map(x => '<option' + (WIZ.industry===x?' selected':'') + '>' + esc(x) + '</option>').join('');
    const styleOpts = SCRIPT_STYLES.map(x => '<option value="' + x[0] + '"' + (WIZ.style===x[0]?' selected':'') + '>' + esc(x[1]) + '</option>').join('');
    const gb = WIZ.groupBuy || { couponNote: '', storeAddress: '', businessHours: '' };
    const typeFields = WIZ.liveType === '团购'
      ? '<div class="field"><label>券核销说明</label><input id="wGbCoupon" value="' + esc(gb.couponNote || '') + '" placeholder="如：下单后凭核销码到店使用，过期未用可退"></div>' +
        '<div class="field"><label>门店地址</label><input id="wGbAddr" value="' + esc(gb.storeAddress || '') + '" placeholder="如：成都市春熙路 88 号 2 楼"></div>' +
        '<div class="field"><label>营业时间</label><input id="wGbHours" value="' + esc(gb.businessHours || '') + '" placeholder="如：每天 10:00–22:00"></div>'
      : (WIZ.liveType === '普通'
        ? '<div class="field full"><div class="tip">普通直播不带商品字段：话术将按主题聊天/互动问答生成，不出现价格与购物车引导。</div></div>'
        : '<div class="field"><label>价格机制</label><input id="wPriceMech" value="' + esc(WIZ.priceMechanism || '') + '" placeholder="如：买一送一 / 第二件半价 / 满99减20"></div>' +
          '<div class="field"><label>小黄车链接</label><input id="wCartLink" value="' + esc(WIZ.cartLink || '') + '" placeholder="粘贴商品链接（选填）"></div>');
    stepBody =
      '<div class="form-grid">' +
        '<div class="field"><label>直播类型</label><select id="wLiveType">' + ['带货','团购','普通'].map(t => '<option' + (WIZ.liveType===t?' selected':'') + '>' + t + '</option>').join('') + '</select><div class="tip" style="margin-top:6px">' + esc(LIVE_TYPE_DESC[WIZ.liveType] || '') + '</div></div>' +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>关联商品素材（可选）</label><select id="wProdId">' + prodOpts + '</select></div>' : '<div class="field"><label>直播主题</label><input id="wProdName" value="' + esc(WIZ.productName || '') + '" placeholder="如：新手防晒避坑分享"></div>') +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>主推商品名 / 直播主题</label><input id="wProdName" value="' + esc(WIZ.productName || (curProd ? curProd.name : '')) + '" placeholder="填你自己的商品名（示例商品须替换）"></div>' : '') +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>核心卖点（用逗号分隔）</label><input id="wSell" value="' + esc(WIZ.sellingPoints || (curProd && curProd.sellingPoints ? curProd.sellingPoints.join('，') : '')) + '" placeholder="填核实过的真实卖点，不要照抄示例"></div>' : '') +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>直播间到手价</label><input id="wPrice" value="' + esc(WIZ.price || (curProd ? (curProd.price + '元') : '')) + '" placeholder="填你的真实售价"></div>' : '') +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>核销规则</label><input id="wRules" value="' + esc(WIZ.rules || (curProd ? curProd.rules : '') || '') + '" placeholder="如：下单后生成核销码，30 天内有效"></div>' : '') +
        (WIZ.liveType !== '普通' ? '<div class="field"><label>售后信息</label><input id="wAfter" value="' + esc(WIZ.afterSales || (curProd ? curProd.afterSales : '') || '') + '" placeholder="如：七天无理由，过期自动退"></div>' : '') +
        typeFields +
      '</div>' +
      '<details style="margin-top:10px"><summary style="cursor:pointer;font-size:13px;color:#5b6b82">高级选项（行业 / 口吻 / 场景 / 播报模式 / 语种 / 方言，都有默认值，可不展开）</summary>' +
      '<div class="form-grid" style="margin-top:10px">' +
        '<div class="field"><label>所属行业（10大行业深度模板）</label><select id="wIndustry">' + indOpts + '</select></div>' +
        '<div class="field"><label>主播口吻风格</label><select id="wStyle">' + styleOpts + '</select></div>' +
        '<div class="field"><label>直播场景</label><select id="wScene"><option' + (WIZ.scene==='带货直播'?' selected':'') + '>带货直播</option><option' + (WIZ.scene==='团购直播'?' selected':'') + '>团购直播</option><option' + (WIZ.scene==='普通直播'?' selected':'') + '>普通直播</option><option' + (WIZ.scene==='私域引流'?' selected':'') + '>私域引流</option></select></div>' +
        '<div class="field"><label>8 种播报模式</label><select id="wMode">' + modeOpts + '</select></div>' +
        '<div class="field"><label>播报语种</label><select id="wLang">' + ['中文','英语','日语','韩语','泰语','越南语','马来语','印尼语','西班牙语'].map(l => '<option' + (WIZ.language===l?' selected':'') + '>' + l + '</option>').join('') + '</select></div>' +
        '<div class="field"><label>方言音色</label><select id="wDial">' + ['普通话','广东','四川','河南','湖南','湖北','上海','闽南','山东'].map(d => '<option' + (WIZ.dialect===d?' selected':'') + '>' + d + '</option>').join('') + '</select></div>' +
      '</div></details>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px">' +
        '<button class="btn primary" id="wGenScript" type="button">✨ 一键生成分段话术（AI/行业引擎）</button>' +
        '<button class="btn" id="wFixCompliance" type="button">🛡️ 合规一键洗白</button>' +
        '<button class="btn" id="wSampleScript" type="button">快速填入 3 段示范稿</button>' +
        '<span class="muted">支持 <code>|||</code> 在段内分隔多个防重变体，轮播时自动随机抽播不重样</span>' +
      '</div>' +
      (WIZ.riskNotice ? '<div class="tip" style="margin-top:8px">' + esc(WIZ.riskNotice) + '</div>' : '') +
      '<div class="field full" style="margin-top:12px"><label>口播话术预览与微调（【小标题】自动分段，含「循环/卖点」段将循环播报）</label>' +
      '<textarea id="wScriptText" style="min-height:140px" placeholder="点击上方「一键生成分段话术」或直接粘贴文案…">' + esc(WIZ.streamText) + '</textarea></div>';
  } else {
    const seatOpts = seats.map(s => '<option value="' + esc(s.id) + '"' + (WIZ.seatId === s.id ? ' selected' : '') + '>' + esc(s.name) + '（' + esc(s.status) + (s.permanent ? ' · 永久激活' : '') + '）</option>').join('');
    const modeLabel = { 5: '全拟人模式', 1: '半自由模式', 0: '全自由模式', 4: '碎片化音频', 3: '助播模式', 2: '关闭模式', 6: '唠星人模式', 7: '碎音频二创' }[WIZ.audioMode] || '全拟人模式';
    const segCount = (WIZ.streamText.match(/【[^】]+】/g) || []).length || (WIZ.streamText.trim() ? 1 : 3);
    stepBody =
      '<div class="panel box" style="background:#f8faff;margin-bottom:14px">' +
        '<div style="font-size:12px;color:var(--sub);margin-bottom:6px">开播配置确认清单：</div>' +
        '<div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px">' +
          '<span>🎙️ 主播音色：<b>' + esc(selVoice ? selVoice.name : '默认音色') + '</b></span>' +
          '<span>🎛️ 模式/语种：<b>' + esc(modeLabel) + ' · ' + esc(WIZ.language) + '/' + esc(WIZ.dialect) + '</b></span>' +
          '<span>📝 口播分段：<b>约 ' + segCount + ' 段</b></span>' +
        '</div>' +
      '</div>' +
      '<div class="form-grid">' +
        '<div class="field"><label>开播直播位</label><select id="wSeatId">' + (seatOpts || '<option value="">自动使用试用额度</option>') + '</select></div>' +
        '<div class="field"><label>目标平台</label><select id="wPlat">' + ['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','B站'].map(p => '<option' + (WIZ.platform===p?' selected':'') + '>' + p + '</option>').join('') + '</select></div>' +
        '<div class="field full"><label>直播间链接 / 分享口令（选填，不填也可先开播出声试跑）</label>' +
          '<div style="display:flex;gap:8px"><input id="wShareUrl" style="flex:1" placeholder="例如：https://live.bilibili.com/21452505 或 抖音/快手直播链接" value="' + esc(WIZ.shareUrl) + '">' +
          '<button class="btn" id="wParseUrl" type="button">解析房间</button></div>' +
          (WIZ.parsedRoom ? '<div class="tip ok-t" style="margin-top:6px">✅ 已识别：' + esc(WIZ.parsedRoom.platformName) + ' · 房间号 ' + esc(WIZ.parsedRoom.roomId) + '（推荐模式：' + esc(WIZ.parsedRoom.recommendedMode) + '）</div>' : '') +
        '</div>' +
      '</div>' +
      '<div class="tip">点击下方「🚀 创建任务并立即开播」后，将自动跳转「一体式云播控大屏」，再点一下「🎧 打开独立云播放器」即可听到语音播报。</div>';
  }

  const wizardHtml =
    '<div class="wizard-shell">' +
      '<div class="wizard-head">' +
        '<div><h2>⚡ 三步极速开播向导</h2><span class="muted">备好音色 · 话术生成（未配大模型为本地模板）· 弹幕：抖音填链接待实测 / B站贴链接 / 快手电脑伴侣</span></div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-go="console">直接进云播控大屏 (' + live.length + ' 场直播中)</button></div>' +
      '</div>' +
      '<div class="wizard-steps">' + stepTabs + '</div>' +
      '<div class="wiz-body">' + stepBody +
        '<div class="wiz-foot">' +
          '<div>' + (WIZ.step > 1 ? '<button class="btn" id="wPrev" type="button">← 上一步</button>' : '<span class="muted">支持 PC 一键播控 + 手机 H5 遥控 + VB-CABLE 虚拟声卡</span>') + '</div>' +
          '<div style="display:flex;gap:8px">' +
            (WIZ.step < 3
              ? '<button class="btn primary" id="wNext" type="button">下一步 →</button>'
              : '<button class="btn primary" id="wLaunch" type="button">🚀 创建任务并立即开播</button>') +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';

  const cards = [
    ['直播位', n('liveSeats'), '可用的开播席位'],
    ['直播中', live.length, '正在跑的任务'],
    ['直播时长', bal('直播时长').toFixed(1), '小时（余额）'],
    ['合成字数', bal('合成字数'), '字（余额）'],
    ['算力', bal('算力'), '买槽位/直播位'],
    ['音色库', voices.length, '主播 / 助播'],
    ['话术库', n('scripts'), '可复用的稿子'],
    ['播报记录', n('livePlayLogs'), '话术 / 报时 / 插话']
  ];
  const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000); days.push(d.toISOString().slice(0, 10)); }
  const series = days.map(d => (DB.livePlayLogs || []).filter(x => String(x.createdAt || '').slice(0, 10) === d).length);
  const max = Math.max(1, ...series);
  const bars = days.map((d, i) => '<div class="bar" style="height:' + Math.max(6, series[i] / max * 120) + 'px" title="' + d + '：' + series[i] + ' 条"><span>' + d.slice(5) + '</span></div>').join('');
  const recent = (DB.livePlayLogs || []).slice(0, 6).map(x =>
    '<tr><td>' + esc(cut(x.task || '', 18)) + '</td><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 50)) + '</td></tr>').join('');

  const tpls = DB.sessionTemplates || [];
  const tplRows = tpls.map(tp =>
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;margin-bottom:8px">' +
      '<div><b>' + esc(tp.name) + '</b><div class="muted" style="font-size:11px">' + esc(tp.platform || '抖音') + ' · 多品 ' + ((tp.productQueue || []).length || 1) + ' 款 · ' + ((tp.timeSlots || []).length ? (tp.timeSlots.length + '个时段') : '全天') + '</div></div>' +
      '<div style="display:flex;gap:6px"><button class="btn mini primary" data-tplapply="' + esc(tp.id) + '" type="button">🚀 一键套用开播</button><button class="btn mini danger" data-tpldel="' + esc(tp.id) + '" type="button">删</button></div>' +
    '</div>').join('') || '<div class="empty" style="padding:14px">暂无场次模板（可在云播控台点击「存为场次模板」一键沉淀整套配置）</div>';

  return '<div class="page-head"><h1>极速开播工作台</h1><p>' + esc((DB.settings || {}).slogan || '一人控多场：音色复刻、话术生成、实时弹幕与云端播控全闭环') + '</p></div>' +
    wizardHtml +
    '<div class="stats">' + cards.map(c => '<div class="stat"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[2] + '</small></div>').join('') + '</div>' +
    '<div class="grid2" style="margin-bottom:16px">' +
      '<div class="panel box"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">📋 今日开播前 8 项自检</h3><span class="badge" id="pfBadge">读取中…</span></div><div id="preflightBox"><div class="muted">加载中…</div></div></div>' +
      '<div class="panel box"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3 style="margin:0">🗂️ 场次配置模板库</h3><button class="btn mini" data-go="tasks" type="button">管理任务</button></div>' + tplRows + '</div>' +
    '</div>' +
    '<div class="grid2"><div class="panel box"><h3>近 7 天播报量</h3><div class="bars">' + bars + '</div></div>' +
    '<div class="panel box"><h3>快捷入口</h3><div class="quick">' +
    ['matrix', 'console', 'voice', 'scripts', 'tasks', 'clients'].map(id => '<button data-go="' + id + '">' + esc(byId(id).name) + '</button>').join('') +
    '</div><h3 style="margin-top:24px">最近播报</h3><div class="table-wrap"><table><thead><tr><th>任务</th><th>类型</th><th>内容</th></tr></thead><tbody>' +
    (recent || '<tr><td colspan="3" class="empty">还没有播报记录，完成上方 3 步即可一键开播</td></tr>') + '</tbody></table></div></div></div>';
}

function bindDashboard() {
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => navigate(b.dataset.go));
  document.querySelectorAll('[data-wstep]').forEach(b => b.onclick = () => {
    saveWizStepInputs();
    WIZ.step = Number(b.dataset.wstep);
    render();
  });
  function saveWizStepInputs() {
    if ($('#wLiveType')) {
      WIZ.liveType = $('#wLiveType').value;
      const sceneByType = { '带货': '带货直播', '团购': '团购直播', '普通': '普通直播' };
      if (sceneByType[WIZ.liveType] && WIZ.scene !== '私域引流') WIZ.scene = sceneByType[WIZ.liveType];
    }
    if ($('#wPriceMech')) WIZ.priceMechanism = $('#wPriceMech').value.trim();
    if ($('#wCartLink')) WIZ.cartLink = $('#wCartLink').value.trim();
    if ($('#wGbCoupon') || $('#wGbAddr') || $('#wGbHours')) {
      WIZ.groupBuy = {
        couponNote: $('#wGbCoupon') ? $('#wGbCoupon').value.trim() : '',
        storeAddress: $('#wGbAddr') ? $('#wGbAddr').value.trim() : '',
        businessHours: $('#wGbHours') ? $('#wGbHours').value.trim() : '',
      };
    }
    if ($('#wProdId')) WIZ.productId = $('#wProdId').value;
    if ($('#wProdName')) WIZ.productName = $('#wProdName').value.trim();
    if ($('#wSell')) WIZ.sellingPoints = $('#wSell').value.trim();
    if ($('#wPrice')) WIZ.price = $('#wPrice').value.trim();
    if ($('#wRules')) WIZ.rules = $('#wRules').value.trim();
    if ($('#wAfter')) WIZ.afterSales = $('#wAfter').value.trim();
    if ($('#wIndustry')) WIZ.industry = $('#wIndustry').value;
    if ($('#wStyle')) WIZ.style = $('#wStyle').value;
    if ($('#wScene')) WIZ.scene = $('#wScene').value;
    if ($('#wMode')) WIZ.audioMode = Number($('#wMode').value);
    if ($('#wLang')) WIZ.language = $('#wLang').value;
    if ($('#wDial')) WIZ.dialect = $('#wDial').value;
    if ($('#wScriptText')) WIZ.streamText = $('#wScriptText').value;
    if ($('#wSeatId')) WIZ.seatId = $('#wSeatId').value;
    if ($('#wPlat')) WIZ.platform = $('#wPlat').value;
    if ($('#wShareUrl')) WIZ.shareUrl = $('#wShareUrl').value.trim();
  }

  if ($('#wPrev')) $('#wPrev').onclick = () => { saveWizStepInputs(); WIZ.step = Math.max(1, WIZ.step - 1); render(); };
  if ($('#wLiveType')) $('#wLiveType').onchange = () => { saveWizStepInputs(); render(); };
  if ($('#wNext')) $('#wNext').onclick = () => {
    saveWizStepInputs();
    if (WIZ.step === 2 && !WIZ.streamText.trim()) {
      WIZ.streamText = buildQuickStarterScript(WIZ.productName, WIZ.sellingPoints, WIZ.price);
    }
    WIZ.step = Math.min(3, WIZ.step + 1);
    render();
  };
  if ($('#wizRecVoice')) $('#wizRecVoice').onclick = () => openQuickVoiceRecorder((item) => { WIZ.voiceId = item.id; render(); });

  document.querySelectorAll('[data-vaud]').forEach(b => b.onclick = () => playVoiceAudition(b.dataset.vaud, VOICE_PREVIEW_TEXT, b.dataset.wave || ''));
  document.querySelectorAll('[data-vsample]').forEach(b => b.onclick = () => playVoiceSample(b.dataset.vsample, b.dataset.wave || ''));
  document.querySelectorAll('[data-wselvoice]').forEach(b => b.onclick = () => { WIZ.voiceId = b.dataset.wselvoice; toast('已选定主播音色'); render(); });

  if ($('#wPlat')) $('#wPlat').onchange = () => { WIZ.platformChosen = true; saveWizStepInputs(); };
  if ($('#wScene')) $('#wScene').onchange = () => { WIZ.sceneChosen = true; saveWizStepInputs(); };
  if ($('#wProdId')) $('#wProdId').onchange = () => {
    WIZ.productId = $('#wProdId').value;
    const hit = (DB.products || []).find(x => x.id === WIZ.productId);
    if (hit) {
      WIZ.productName = hit.name;
      WIZ.sellingPoints = (hit.sellingPoints || []).join('，');
      WIZ.rules = hit.rules || '';
      WIZ.afterSales = hit.afterSales || '';
      WIZ.price = String(hit.price || '');
    } else {
      WIZ.rules = '';
      WIZ.afterSales = '';
    }
    render();
  };
  if ($('#wSampleScript')) $('#wSampleScript').onclick = () => {
    saveWizStepInputs();
    WIZ.streamText = buildQuickStarterScript(WIZ.productName, WIZ.sellingPoints, WIZ.price);
    render();
  };
  if ($('#wFixCompliance')) $('#wFixCompliance').onclick = async () => {
    saveWizStepInputs();
    if (!WIZ.streamText.trim()) return toast('先输入或生成话术内容');
    try {
      const r = await api('/api/action/fixScriptCompliance', 'POST', { text: WIZ.streamText });
      WIZ.streamText = r.text || WIZ.streamText;
      WIZ.riskNotice = r.notice || '';
      toast(r.fixedCount > 0 ? ('已生成 ' + r.fixedCount + ' 处风险词修改建议，请人工核对') : '未检出需替换的风险词');
      render();
    } catch (e) { toast(e.message); }
  };
  if ($('#wGenScript')) $('#wGenScript').onclick = async () => {
    saveWizStepInputs();
    const btn = $('#wGenScript'); btn.disabled = true; btn.textContent = '生成中…';
    try {
      const r = await api('/api/action/generateScriptPro', 'POST', {
        taskId: LIVE_ID || '',
        scene: WIZ.scene, platform: WIZ.platform,
        industry: WIZ.industry, style: WIZ.style,
        productId: WIZ.productId || '',
        product: WIZ.productName || '直播主推商品',
        selling: WIZ.sellingPoints,
        rules: WIZ.rules || '',
        afterSales: WIZ.afterSales || '',
        price: WIZ.price,
      });
      const v0 = r.versions && r.versions[0];
      if (v0 && Array.isArray(v0.paras) && v0.paras.length) {
        WIZ.streamText = v0.paras.map((p, i) => '【' + String(p.name || ('第' + (i + 1) + '段')).slice(0, 14) + '】' + p.text).join('\n');
      } else {
        WIZ.streamText = r.content || '';
      }
      WIZ.riskNotice = r.notice || '';
      toast(r.source === 'ai' ? '✨ 大模型已生成深度分段话术' : '📚 已按行业模板生成深度分段话术');
      await reload();
      WIZ.step = 2;
      render();
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '✨ 一键生成分段话术（含合规自检）'; }
  };

  if ($('#wParseUrl')) $('#wParseUrl').onclick = async () => {
    saveWizStepInputs();
    if (!WIZ.shareUrl) return toast('请先粘贴直播间链接或分享口令');
    try {
      const r = await api('/api/barrage/parse-url', 'POST', { url: WIZ.shareUrl, platform: WIZ.platform });
      WIZ.parsedRoom = r;
      if (r.platformName) toast('识别成功：' + r.platformName + ' / 房间 ' + r.roomId);
      render();
    } catch (e) { toast(e.message); }
  };

  if ($('#wLaunch')) $('#wLaunch').onclick = async () => {
    saveWizStepInputs();
    if (!WIZ.streamText.trim()) {
      WIZ.streamText = buildQuickStarterScript(WIZ.productName, WIZ.sellingPoints, WIZ.price);
    }
    const btn = $('#wLaunch'); btn.disabled = true; btn.textContent = '正在开播…';
    try {
      const taskName = (WIZ.productName || '智能直播间') + ' · ' + new Date().toTimeString().slice(0, 5);
      const saved = await api('/api/action/saveLiveTask', 'POST', {
        name: taskName,
        platform: WIZ.platform,
        liveType: WIZ.liveType || '带货',
        priceMechanism: WIZ.priceMechanism || '',
        cartLink: WIZ.cartLink || '',
        groupBuy: WIZ.groupBuy || {},
        seatId: WIZ.seatId || '',
        productId: WIZ.liveType === '普通' ? '' : (WIZ.productId || ''),
        liveUrl: WIZ.shareUrl || '',
        roomId: (WIZ.parsedRoom && WIZ.parsedRoom.roomId) || '',
        language: WIZ.language,
        dialect: WIZ.dialect,
        voice: { anchor: WIZ.voiceId || '', partners: [] },
        audio: { mode: Number(WIZ.audioMode) },
        streamText: WIZ.streamText,
      });
      const tid = saved.item.id;
      await api('/api/action/startLiveTask', 'POST', { id: tid });
      if (WIZ.shareUrl) {
        try {
          const col = await api('/api/barrage/start', 'POST', { taskId: tid, shareUrl: WIZ.shareUrl, mode: 'auto' });
          if (col && col.status === 'error') toast('⚠️ 弹幕采集启动失败：' + (col.lastError || '连接异常') + '（直播已开始，可在播控台重试）');
          else if (col && (col.status === 'waiting' || col.status === 'listening')) toast('📡 弹幕待连接：请在播控台打开伴侣脚本/扩展，收到弹幕后自动变为已连接');
        } catch (e) {
          toast('⚠️ 弹幕采集启动失败：' + e.message + '（直播已开始，可在播控台重试接弹幕）');
        }
      }
      LIVE_ID = tid;
      WIZ_JUST_LAUNCHED = true;
      toast('🎉 开播成功！已进入一体式云播控台');
      await reload();
      navigate('console');
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
      btn.textContent = '🚀 创建任务并立即开播';
    }
  };

  // 加载 8 项每日开播前自检卡片 + 场次模板操作
  (async () => {
    const pfBox = $('#preflightBox');
    if (!pfBox) return;
    try {
      const pf = await api('/api/action/getPreflight', 'POST', {});
      const paintPf = (items, doneCount, totalCount) => {
        if ($('#pfBadge')) $('#pfBadge').textContent = doneCount + ' / ' + totalCount + ' 完成';
        pfBox.innerHTML = items.map(it =>
          '<label style="display:flex;align-items:center;gap:8px;padding:6px 4px;border-bottom:1px solid var(--line);font-size:12.5px;cursor:pointer">' +
            '<input type="checkbox" class="pfChk" data-pfid="' + esc(it.id) + '"' + (it.done ? ' checked' : '') + '> ' +
            '<span style="' + (it.done ? 'text-decoration:line-through;color:var(--sub)' : '') + '">' + esc(it.title) + '</span>' +
          '</label>'
        ).join('');
        pfBox.querySelectorAll('.pfChk').forEach(chk => chk.onchange = async () => {
          const checks = {};
          pfBox.querySelectorAll('.pfChk').forEach(c => { checks[c.dataset.pfid] = !!c.checked; });
          const next = pf.items.map(x => Object.assign({}, x, { done: !!checks[x.id] }));
          const saved = await api('/api/action/savePreflight', 'POST', { day: pf.day, checks });
          paintPf(next, saved.doneCount || 0, pf.totalCount);
        });
      };
      paintPf(pf.items || [], pf.doneCount || 0, pf.totalCount || 8);
    } catch (e) { pfBox.innerHTML = '<div class="muted">自检加载失败</div>'; }
  })();

  document.querySelectorAll('[data-tplapply]').forEach(b => b.onclick = async () => {
    try {
      const r = await api('/api/action/applySessionTemplate', 'POST', { templateId: b.dataset.tplapply, autoStart: true });
      if (r && r.item) LIVE_ID = r.item.id;
      toast(r.msg || '已套用模板并开播');
      await reload();
      navigate('console');
    } catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-tpldel]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除该场次模板？')) return;
    await api('/api/action/deleteSessionTemplate', 'POST', { id: b.dataset.tpldel });
    toast('模板已删除'); await reload();
  });
}

/* ---------------- 多直播间矩阵并发监播大盘 ---------------- */
function matrixHTML() {
  return '<div class="page-head"><h1>多直播间矩阵监播大盘</h1><p>同时监看多个「直播位 / 场次」的连接状态、主推商品、弹幕与异常告警，支持一键跨房间控场</p></div>' +
    '<div class="toolbar">' +
      '<button class="btn primary" id="mxRefresh">🔄 刷新实时态势</button>' +
      '<button class="btn" id="mxPauseAll">⏸ 全部暂停</button>' +
      '<button class="btn" id="mxResumeAll">▶ 全部恢复</button>' +
      '<button class="btn" id="mxFxAll">🔔 全场同步发上链接提示音</button>' +
      '<button class="btn" id="mxBatchProd">🛍️ 统一批量切品</button>' +
      '<button class="btn" id="mxSchedTick">⏱ 执行定时排班扫描</button>' +
    '</div>' +
    '<div id="mxSummary" class="stats"></div>' +
    '<div id="mxGrid" class="grid2"><div class="panel box"><div class="muted">加载多房间状态中…</div></div></div>';
}

function bindMatrix() {
  async function loadMatrix() {
    try {
      const d = await api('/api/action/matrixOverview', 'POST', {});
      const sum = $('#mxSummary');
      if (sum) sum.innerHTML = [
        ['总任务数', d.total || 0, '当前企业全部场次'],
        ['直播中房间', d.liveCount || 0, '正在运行场次'],
        ['在线播放器', d.onlinePlayers || 0, 'WS 已接入数'],
        ['断线告警', d.warnCount || 0, d.warnCount ? '有场次无在线播放器' : '链路健康'],
      ].map(c => '<div class="stat"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[2] + '</small></div>').join('');
      const grid = $('#mxGrid');
      if (!grid) return;
      const cards = (d.tasks || []).map(t =>
        '<div class="panel box" style="border-left:4px solid ' + (t.disconnectedWarn ? '#ef4444' : (t.status === '直播中' ? '#10b981' : '#cbd5e1')) + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">' +
            '<div><b>' + esc(t.name) + '</b> <span class="badge">' + esc(t.platform) + '</span></div>' +
            '<div>' + badge(t.status) + (t.disconnectedWarn ? ' <span class="badge" style="background:#fee2e2;color:#b91c1c">⚠ 无播放器连接</span>' : '') + '</div>' +
          '</div>' +
          '<div style="font-size:12.5px;color:var(--sub);display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px">' +
            '<span>🛍️ 商品：<b>' + esc(t.activeProductName) + '</b></span>' +
            '<span>🎧 播放器：<b>' + t.players + '</b></span>' +
            '<span>💬 弹幕/回：<b>' + (t.stats.bullets || 0) + '/' + (t.stats.replies || 0) + '</b></span>' +
            (t.pendingCount ? '<span style="color:#d97706">⏸ 待确认回复 <b>' + t.pendingCount + '</b></span>' : '') +
          '</div>' +
          '<div class="muted" style="font-size:12px;margin-bottom:10px">当前段落：' + esc(t.currentSegment || '未开播') + '（' + (t.currentIndex + 1) + '/' + Math.max(1, t.segmentCount) + ' · 已播 ' + t.elapsedMinutes + ' 分钟）</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            '<button class="btn mini primary" data-mxgo="' + esc(t.id) + '">进入中控</button>' +
            (t.status === '直播中'
              ? '<button class="btn mini" data-mxcmd="pause" data-id="' + esc(t.id) + '">暂停</button><button class="btn mini" data-mxfx="' + esc(t.id) + '">🔔 叮咚</button>'
              : (t.status === '已暂停'
                ? '<button class="btn mini" data-mxcmd="resume" data-id="' + esc(t.id) + '">恢复</button>'
                : '<button class="btn mini" data-mxstart="' + esc(t.id) + '">开播</button>')) +
            '<button class="btn mini" data-mxnextp="' + esc(t.id) + '">切下一品</button>' +
          '</div>' +
        '</div>'
      ).join('') || '<div class="panel box"><div class="empty">暂无直播任务，先在「极速开播向导」创建一个吧</div></div>';
      grid.innerHTML = cards;
      grid.querySelectorAll('[data-mxgo]').forEach(b => b.onclick = () => { LIVE_ID = b.dataset.mxgo; navigate('console'); });
      grid.querySelectorAll('[data-mxcmd]').forEach(b => b.onclick = async () => {
        await api('/api/action/matrixBatchControl', 'POST', { command: b.dataset.mxcmd, taskIds: [b.dataset.id] });
        toast('指令已执行'); loadMatrix();
      });
      grid.querySelectorAll('[data-mxfx]').forEach(b => b.onclick = async () => {
        const r = await api('/api/action/triggerSoundFx', 'POST', { taskId: b.dataset.mxfx, fxId: 'ding', label: '上链接叮咚' });
        toast(r.ok ? '已下发音效' : (r.reason || '无在线播放器'));
      });
      grid.querySelectorAll('[data-mxstart]').forEach(b => b.onclick = async () => {
        await api('/api/action/startLiveTask', 'POST', { id: b.dataset.mxstart });
        toast('已开播'); await reload(); loadMatrix();
      });
      grid.querySelectorAll('[data-mxnextp]').forEach(b => b.onclick = async () => {
        const r = await api('/api/action/switchTaskProduct', 'POST', { id: b.dataset.mxnextp });
        toast(r.msg || '已切品'); loadMatrix();
      });
    } catch (e) { toast(e.message); }
  }
  if ($('#mxRefresh')) $('#mxRefresh').onclick = loadMatrix;
  if ($('#mxPauseAll')) $('#mxPauseAll').onclick = async () => {
    const r = await api('/api/action/matrixBatchControl', 'POST', { command: 'pause' });
    toast('已暂停 ' + (r.affected || 0) + ' 个直播间'); loadMatrix();
  };
  if ($('#mxResumeAll')) $('#mxResumeAll').onclick = async () => {
    const r = await api('/api/action/matrixBatchControl', 'POST', { command: 'resume' });
    toast('已恢复 ' + (r.affected || 0) + ' 个直播间'); loadMatrix();
  };
  if ($('#mxFxAll')) $('#mxFxAll').onclick = async () => {
    const r = await api('/api/action/matrixBatchControl', 'POST', { command: 'soundfx', fxId: 'ding', label: '全场叮咚' });
    toast('已向 ' + (r.affected || 0) + ' 个在线直播间发送提示音');
  };
  if ($('#mxBatchProd')) $('#mxBatchProd').onclick = () => {
    const prods = DB.products || [];
    if (!prods.length) return toast('先建至少一个商品素材');
    openForm('统一批量切品（所有直播中房间）', [F('productId', '切换为以下商品', 'select', prods.map(p => p.id))], {}, async v => {
      const r = await api('/api/action/matrixBatchControl', 'POST', { command: 'switchProduct', productId: v.productId, includeAll: true });
      toast('已切换 ' + (r.affected || 0) + ' 个房间的主推商品'); loadMatrix();
    });
  };
  if ($('#mxSchedTick')) $('#mxSchedTick').onclick = async () => {
    const r = await api('/api/action/runScheduleTick', 'POST', {});
    toast('排班扫描完成，触发 ' + (r.count || 0) + ' 项动作'); await reload(); loadMatrix();
  };
  loadMatrix();
}

/* ---------------- 一体式云播控大屏（合并播控台 + 云播控 + 弹幕直连 + 麦克风电平） ---------------- */
let LIVE_ID = '';

const HUB_STATUS_CN = {
  idle: '未接入', connecting: '连接中', live: '直播中', reconnecting: '重连中',
  failed: '链路异常', paused: '已暂停', ended: '已结束'
};
const hubStatusCls = s => s === 'live' ? 'ok-t'
  : (s === 'reconnecting' || s === 'connecting' || s === 'paused') ? 'warn-t'
    : s === 'failed' ? 'fail-t' : '';

function consoleHTML() {
  const tasks = DB.liveTasks || [];
  if (tasks.length && !tasks.some(t => t.id === LIVE_ID)) LIVE_ID = tasks[0].id;
  const opts = tasks.map(t => '<option value="' + esc(t.id) + '"' + (t.id === LIVE_ID ? ' selected' : '') + '>' + esc(t.name) + '（' + esc(t.status) + '）</option>').join('');
  return '<div class="page-head"><h1>一体式云播控大屏</h1><p>左看提词与声线、中看弹幕采集与插播（抖音填链接待实测 / B站贴链接 / 快手电脑伴侣）、右看麦克风电平</p></div>' +
    '<div class="toolbar">' +
      '<select id="cTask" style="min-width:240px">' + (opts || '<option value="">还没有开播任务</option>') + '</select>' +
      '<button class="btn primary" id="cStart">▶ 开播</button>' +
      '<button class="btn" id="cPause">⏸ 暂停</button>' +
      '<button class="btn" id="cResume">▶ 恢复</button>' +
      '<button class="btn" id="cNext">⏭ 下一句</button>' +
      '<button class="btn" id="cSkip">跳过</button>' +
      '<button class="btn danger" id="cStop">⏹ 关播</button>' +
      '<button class="btn" id="cNew">+ 新建任务</button>' +
      '<button class="btn primary" id="cPlayer">🎧 打开独立云播放器</button>' +
      '<button class="btn" id="cRefresh">🔄 刷新</button>' +
    '</div>' +
    '<div id="consoleBody"><div class="panel box"><p class="muted">加载中…</p></div></div>';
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
  if ($('#cRefresh')) $('#cRefresh').onclick = loadConsole;
  if ($('#cNew')) $('#cNew').onclick = newTaskForm;
  if ($('#cPlayer')) $('#cPlayer').onclick = () => {
    if (!LIVE_ID) return toast('先建一个开播任务');
    window.open('/player.html?taskId=' + encodeURIComponent(LIVE_ID), '_blank', 'noopener');
  };
  loadConsole();
}

async function loadConsole() {
  const box = $('#consoleBody');
  if (!box) return;
  if (!LIVE_ID) {
    box.innerHTML = '<div class="panel box" style="text-align:center;padding:34px 20px">' +
      '<h3>还没有开播任务</h3>' +
      '<p class="muted" style="margin:6px 0 16px">新手只需 30 秒：选音色 → 一键生成商品话术 → 直接开播。</p>' +
      '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">' +
        '<button class="btn primary" id="cGoWiz">⚡ 打开三步极速开播向导</button>' +
        '<button class="btn" id="cEmptyNew">+ 手动新建任务</button>' +
      '</div></div>';
    if ($('#cGoWiz')) $('#cGoWiz').onclick = () => navigate('dashboard');
    if ($('#cEmptyNew')) $('#cEmptyNew').onclick = newTaskForm;
    return;
  }

  let d, proto, sess, bStatus, bCat;
  try {
    const res = await Promise.all([
      api('/api/action/taskState', 'POST', { id: LIVE_ID }),
      api('/api/live/protocol').catch(() => ({})),
      api('/api/live/sessions').catch(() => ({ sessions: [] })),
      api('/api/barrage/status?taskId=' + encodeURIComponent(LIVE_ID)).catch(() => ({ collectors: [] })),
      api('/api/barrage/catalog').catch(() => ({ platforms: [], config: {} }))
    ]);
    d = res[0]; proto = res[1] || {}; sess = res[2] || {}; bStatus = res[3] || {}; bCat = res[4] || {};
  } catch (e) {
    box.innerHTML = '<div class="panel box"><p class="muted">加载失败：' + esc(e.message) + '</p></div>';
    return;
  }

  const v = d.view, t = d.item || {};
  const st = proto.hub || {}, P = proto.protocol || {}, T = proto.tts || {};
  const tt = t.tellTime || {};
  const voiceName = (id) => { const x = (DB.voiceClones || []).find(y => y.id === id); return x ? x.name : (id || '未指定'); };
  const segs = (v.segments || []).map(s =>
    '<div class="seg' + (s.index === v.cursor ? ' seg-on' : '') + '" data-seg="' + s.index + '">' +
      '<b>' + (s.index + 1) + '. ' + esc(s.name) + '</b>' +
      '<span>' + s.durSec + 's · ' + s.chars + ' 字' + (s.loop ? ' · 循环' : '') + '</span></div>').join('');
  const logs = (d.logs || []).slice(0, 12).map(x =>
    '<tr><td>' + badge(x.type) + '</td><td>' + esc(cut(x.text, 44)) + '</td><td class="mono">' + esc(String(x.createdAt || '').slice(11, 19)) + '</td></tr>').join('');

  const collectors = bStatus.collectors || [];
  const activeCol = bStatus.active || collectors[0] || null;
  const sessRows = (sess.sessions || []).map(s =>
    '<tr><td><b>' + esc(cut(s.name, 14)) + '</b><div class="muted" style="font-size:11px">' + s.players + ' 播放器 · #' + s.seq + '</div></td>' +
    '<td class="' + hubStatusCls(s.status) + '">' + esc(HUB_STATUS_CN[s.status] || s.status) + '</td>' +
    '<td>' + s.stats.played + ' / ' + s.stats.bullets + '</td>' +
    '<td><button class="btn mini" data-hubact="pause" data-id="' + esc(s.taskId) + '">暂停</button> ' +
    '<button class="btn mini" data-hubact="resume" data-id="' + esc(s.taskId) + '">恢复</button></td></tr>').join('');

  const launchGuideHtml = WIZ_JUST_LAUNCHED
    ? '<div class="panel box" id="wizGuideBanner" style="margin-bottom:16px;background:linear-gradient(90deg,#ecfdf5,#eef3ff);border:1px solid #86efac;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">' +
        '<div><b>🎉 直播已启动！下一步只需两步：</b>' +
        '<span class="muted"> ① 点右侧「立即打开独立云播放器」出声（可用 VB-CABLE 虚拟声卡或外放收音）；② 如需抓抖音/快手等公屏弹幕，点中栏「Chrome 扩展包」拖进浏览器即可。</span></div>' +
        '<div style="display:flex;gap:8px;flex-shrink:0">' +
          '<button class="btn primary mini" id="cGuidePlayer">🎧 立即打开云播放器出声</button>' +
          '<button class="btn mini" id="cGuideClose">知道了</button>' +
        '</div>' +
      '</div>'
    : '';

  box.innerHTML =
    launchGuideHtml +
    '<div class="cockpit-grid">' +
      /* 左栏：提词高对比播放器 + 话术段落 + 播控参数 */
      '<div>' +
        '<div class="teleprompter-card">' +
          '<h3><span>🎙️ 正在口播 · ' + esc(v.segName || '准备就绪') + '</span>' +
          '<span class="tp-live-pill' + (v.status === '直播中' ? ' on' : '') + '"><i></i>' + esc(v.status) + '</span></h3>' +
          '<div class="bar-track" style="background:rgba(255,255,255,.14)"><i style="width:' + v.segProgress + '%"></i></div>' +
          '<div class="tp-line">' + esc(v.segText || '（当前段没有文本内容）') + '</div>' +
          '<div class="tp-meta">' +
            '<span>剩余 ' + v.remainSec + 's · 已播 ' + Math.floor(v.elapsedSec / 60) + '分' + (v.elapsedSec % 60) + '秒</span>' +
            '<span>音色：' + esc(v.voice.role) + ' · ' + esc(voiceName(v.voice.voiceId)) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="panel box" style="margin-top:16px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
            '<h3 style="margin:0">话术分段（点击即切）</h3>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn mini" id="cSaveTpl">💾 存为场次模板</button><button class="btn mini" id="cPreview">报时预览</button><button class="btn mini" id="cEdit">高级播控配置</button></div>' +
          '</div>' +
          '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 10px;background:#f5f8ff;border:1px solid var(--line);border-radius:8px;margin-bottom:10px">' +
            '<span class="muted" style="font-size:12px">🛍️ 当前讲解商品：</span>' +
            '<b>' + esc(v.activeProductName || '未关联商品') + '</b>' +
            ((DB.products || []).length
              ? '<select id="cProdSel" style="margin-left:auto;padding:4px 8px;font-size:12px">' +
                  (DB.products || []).filter(px => px.status !== '下架').map(px => '<option value="' + esc(px.id) + '"' + (px.id === v.activeProductId ? ' selected' : '') + '>' + esc(px.name) + '（¥' + esc(px.price) + '）</option>').join('') +
                '</select>' +
                '<button class="btn mini primary" id="cSwitchProd">切换讲解</button>' +
                '<button class="btn mini" id="cNextProd">下一品</button>'
              : '<button class="btn mini" id="cGoProds" style="margin-left:auto">+ 去建商品</button>') +
          '</div>' +
          '<div class="segs">' + (segs || '<p class="muted">没有分段</p>') + '</div>' +
          '<div class="tip" style="margin-top:10px">平台：<b>' + esc(t.platform || '') + '</b> · ' + esc(t.language || '中文') + (t.dialect && t.dialect !== '普通话' ? '/' + esc(t.dialect) : '') + ' · 下次报时：' + esc(v.nextTellText || '关闭') + '</div>' +
        '</div>' +
      '</div>' +

      /* 中栏：弹幕采集 + 紧急插播 + 播报流水 */
      '<div>' +
        '<div class="panel box">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px">' +
            '<h3 style="margin:0">📡 弹幕采集（按平台）</h3>' +
            '<button class="btn mini" id="cSignCfg">SignWSS 网关</button>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<input id="cBarUrl" style="flex:1;min-width:160px;padding:7px 10px;border:1px solid var(--line);border-radius:8px" placeholder="粘贴抖音/B站/快手/视频号链接或口令" value="' + esc((activeCol && activeCol.shareUrl) || t.liveUrl || '') + '">' +
            '<button class="btn primary mini" id="cBarStart">开始采集</button>' +
            (activeCol && activeCol.status !== 'stopped' ? '<button class="btn danger mini" id="cBarStop">停止</button>' : '') +
          '</div>' +
          '<div class="tip" style="margin-top:8px">' +
            (activeCol
              ? ('通道：<b>' + esc(activeCol.platformName || activeCol.platform) + '</b> (' + esc(activeCol.mode) + ') · ' + badge(colStatusText(activeCol.status)) +
                  (activeCol.status === 'waiting' ? ' <span class="warn-t">（尚未收到弹幕事件，打开伴侣脚本/扩展后自动变为已连接）</span>' : '') +
                  (activeCol.status === 'error' && activeCol.lastError ? ' <span class="warn-t">（' + esc(activeCol.lastError) + '）</span>' : '') +
                  (activeCol.status === 'reconnecting' ? (' <span class="warn-t">（第 ' + (activeCol.reconnectCount || 1) + ' 次自动重连中）</span>') : '') +
                  ' · 已采 <b>' + ((activeCol.stats && activeCol.stats.total) || 0) + '</b> 条（问答 ' + ((activeCol.stats && activeCol.stats.reply) || 0) + ' / 礼物 ' + ((activeCol.stats && activeCol.stats.gift) || 0) + '）')
              : '未开始采集。抖音填链接采集（待真机实测）、B站贴链接、快手用电脑伴侣；以已采条数为准，未采到不算接通。SignWSS：' + ((bCat.config && bCat.config.signConfigured) ? '已配' : '未配')) +
            (bStatus.extensionZipUrl ? ' · <a href="' + esc(bStatus.extensionZipUrl) + '" target="_blank" rel="noopener"><b>📦 Chrome 扩展包(推荐/免CSP)</b></a>' : '') +
            (bStatus.companionUrl ? ' · <a href="' + esc(bStatus.companionUrl) + '" target="_blank" rel="noopener">油猴脚本</a>' : '') +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
            '<button class="btn mini" id="cSimBullet">模拟弹幕互动</button>' +
            '<button class="btn mini" id="cBatchSuggest">📋 批量粘贴弹幕队列</button>' +
            '<button class="btn mini" id="cGuardsBtn">🛡️ 四维屏蔽/主播回避</button>' +
            '<button class="btn mini" id="cUnmatchedBtn">💡 公屏未收录词</button>' +
            '<button class="btn mini" id="cBarMore">更多采集模式 / CLI</button>' +
          '</div>' +
        '</div>' +

        (() => {
          const curHub = (sess.sessions || []).find(s => s.taskId === LIVE_ID);
          const pending = (curHub && curHub.pendingReplies) || [];
          const rows = pending.map(pr =>
            '<div style="padding:8px;border:1px solid var(--line);border-radius:8px;margin-bottom:8px;background:#fffbf0">' +
              '<div style="font-size:12px"><b>' + esc(pr.nickname) + '</b> 问：' + esc(pr.content) + '</div>' +
              '<div style="font-size:12.5px;margin:4px 0;color:#1e3a8a">建议回复：' + esc(pr.text || pr.reply) + '</div>' +
              '<div style="display:flex;gap:6px">' +
                '<button class="btn mini primary" data-prapprove="' + esc(pr.id) + '">✅ 直接插播</button>' +
                '<button class="btn mini" data-prrewrite="' + esc(pr.id) + '" data-prtext="' + esc(pr.text || pr.reply) + '">✏️ 改写插播</button>' +
                '<button class="btn mini" data-prskip="' + esc(pr.id) + '">⏭️ 忽略</button>' +
              '</div>' +
            '</div>'
          ).join('');
          return '<div class="panel box" style="margin-top:16px">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
              '<h3 style="margin:0">⏸️ 半自动弹幕人工接管池' + (pending.length ? ' (' + pending.length + ')' : '') + '</h3>' +
              '<label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer"><input type="checkbox" id="cSemiToggle"' + (t.semiAutoReply ? ' checked' : '') + '> <b>开启半自动拦截</b></label>' +
            '</div>' +
            (rows || '<div class="tip">开启「半自动拦截」后，观众问答会先落在此处，由主播/助播点一下再插播；关闭则直接自动回复。</div>') +
          '</div>';
        })() +

        '<div class="panel box" style="margin-top:16px">' +
          '<h3>📢 紧急手动插播 & 远程音效垫音板</h3>' +
          '<div style="display:flex;gap:8px">' +
            '<input id="cPushInput" style="flex:1;padding:8px 10px;border:1px solid var(--line);border-radius:8px" placeholder="输入插播内容，如：1号链接库存补了20单！">' +
            '<button class="btn primary" id="cPushSend">立即插播</button>' +
          '</div>' +
          '<label style="display:inline-flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:var(--sub)"><input type="checkbox" id="cPushTrans"> 按当前任务语种自动翻译后插播</label>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
            '<button class="btn mini" data-rfx="ding">🔔 叮咚上链接</button>' +
            '<button class="btn mini" data-rfx="countdown">⏱️ 3-2-1 倒计时</button>' +
            '<button class="btn mini" data-rfx="applause">👏 掌声欢呼</button>' +
            '<button class="btn mini" data-rfx="rush">🔥 抢购铃</button>' +
            '<button class="btn mini" data-rfx="bell">📢 敲黑板</button>' +
          '</div>' +
        '</div>' +

        '<div class="panel box" style="margin-top:16px">' +
          '<h3>本场播报实时流水</h3>' +
          '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>类型</th><th>内容</th><th>时间</th></tr></thead><tbody>' +
          (logs || '<tr><td colspan="3" class="empty">还没有播报记录</td></tr>') + '</tbody></table></div>' +
        '</div>' +
      '</div>' +

      /* 右栏：麦克风实时电平 + 在线 WS 播放器链路 */
      '<div>' +
        '<div class="panel box">' +
          '<h3 style="margin-bottom:10px">声学安全监看（真人避让）</h3>' +
          renderVuBoxHtml('cockpit') +
          '<div class="tip" style="margin-top:8px">打开麦克风监听即可看到实时绿色电平跳动；超过黄线阈值时自动压低云端/本地 AI 声音。</div>' +
        '</div>' +

        '<div class="panel box" style="margin-top:16px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
            '<h3 style="margin:0">WS 云播控链路 & 能力</h3>' +
            '<button class="btn mini" id="hProto">协议明细</button>' +
          '</div>' +
          '<div class="kv"><span>在线会话 / 播放器</span><b>' + (st.sessions || 0) + ' / ' + (st.players || 0) + '</b></div>' +
          '<div class="kv"><span>已下发 / 已播完</span><b>' + (st.pushed || 0) + ' / ' + (st.played || 0) + '</b></div>' +
          '<div class="kv"><span>TTS 音频引擎</span><b>' + (T.configured ? esc(T.provider || '已配置') : '文本播报') + '</b></div>' +
          '<div class="kv"><span>智能缓存 / 计费字符</span><b>命中 ' + (st.ttsCacheHits || 0) + ' · ' + (st.ttsBillableChars || 0) + ' 字符</b></div>' +
          '<div class="kv"><span>AI 实时改写 / 翻译</span><b>' + (proto.aiConfigured ? '已接入（' + (st.aiRewrites || 0) + '次）' : '本地模板兜底') + '</b></div>' +
          '<div class="table-wrap" style="margin-top:12px"><table style="min-width:0"><thead><tr><th>会话</th><th>状态</th><th>已播/弹幕</th><th>控播</th></tr></thead><tbody>' +
          (sessRows || '<tr><td colspan="4" class="empty">点击顶部「打开独立云播放器」接入 WS 流</td></tr>') +
          '</tbody></table></div>' +
        '</div>' +
      '</div>' +
    '</div>';

  bindVuMeter('cockpit');
  if ($('#cGuidePlayer')) $('#cGuidePlayer').onclick = () => window.open('/player.html?taskId=' + encodeURIComponent(LIVE_ID), '_blank', 'noopener');
  if ($('#cGuideClose')) $('#cGuideClose').onclick = () => { WIZ_JUST_LAUNCHED = false; const g = $('#wizGuideBanner'); if (g) g.remove(); };

  document.querySelectorAll('[data-seg]').forEach(el => el.onclick = async () => {
    try {
      const r = await api('/api/action/gotoSegment', 'POST', { id: LIVE_ID, mode: 'index', index: Number(el.dataset.seg) });
      toast(r.msg || '已切换'); await reload(); loadConsole();
    } catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-hubact]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/live/hub', 'POST', { taskId: b.dataset.id, op: b.dataset.hubact }); toast((r && r.reason) || '已执行'); loadConsole(); }
    catch (e) { toast(e.message); }
  });

  if ($('#cBarStart')) $('#cBarStart').onclick = async () => {
    const shareUrl = ($('#cBarUrl') && $('#cBarUrl').value.trim()) || '';
    if (!shareUrl) return toast('请先粘贴直播间链接或分享口令，空链接不能开始采集');
    try {
      const r = await api('/api/barrage/start', 'POST', { taskId: LIVE_ID, shareUrl, mode: 'auto' });
      toast(r.connected ? ('弹幕已连接：' + (r.platformName || r.platform)) : '已提交采集，尚未确认连通：请看已采条数，未采到不算接通');
      loadConsole();
    } catch (e) { toast(e.message); }
  };
  if ($('#cBarStop')) $('#cBarStop').onclick = async () => {
    try { await api('/api/barrage/stop', 'POST', { taskId: LIVE_ID }); toast('已停止弹幕采集'); loadConsole(); }
    catch (e) { toast(e.message); }
  };
  if ($('#cBarMore')) $('#cBarMore').onclick = () => openBarrageConnectModal(LIVE_ID);
  if ($('#cGuardsBtn')) $('#cGuardsBtn').onclick = () => openBarrageGuardsModal();
  if ($('#cUnmatchedBtn')) $('#cUnmatchedBtn').onclick = () => openUnmatchedBulletsModal();
  if ($('#cSignCfg')) $('#cSignCfg').onclick = async () => {
    let cur = {};
    try { const cat = await api('/api/barrage/catalog'); cur = (cat && cat.config) || {}; } catch (e) {}
    openForm('抖音 SignWSS / B站采集凭证配置', [
      F('barrageSignApiUrl', '抖音 SignWSS 接口地址（支持 POST 或含 {roomId} 的 GET 模板）'),
      F('barrageSignApiKey', 'SignWSS 密钥（留空或******不改）', 'password'),
      F('barrageBiliCookie', 'B站 Cookie（选填，含 SESSDATA 可防止观众昵称打码）', 'password'),
      F('barrageAutoReply', '弹幕采集后自动 AI 语音回复', 'select', ['true', 'false'])
    ], {
      barrageSignApiUrl: cur.barrageSignApiUrl || '',
      barrageSignApiKey: cur.barrageSignApiKey || '',
      barrageBiliCookie: cur.barrageBiliCookie || '',
      barrageAutoReply: cur.barrageAutoReply === false ? 'false' : 'true'
    }, async v => {
      await api('/api/barrage/config', 'POST', {
        barrageSignApiUrl: v.barrageSignApiUrl,
        barrageSignApiKey: v.barrageSignApiKey,
        barrageBiliCookie: v.barrageBiliCookie,
        barrageAutoReply: v.barrageAutoReply !== 'false'
      });
      toast('弹幕采集凭证已保存');
      loadConsole();
    });
  };
  if ($('#cSimBullet')) $('#cSimBullet').onclick = () => openForm('模拟直播间事件', [
    F('kind', '事件类型', 'select', ['welcome', 'follow', 'thumb', 'reply', 'clock']),
    F('nickname', '昵称'), F('content', '弹幕内容'), F('genMs', '生成耗时(ms)', 'number')
  ], { kind: 'reply', nickname: '小美', content: '这个多少钱？', genMs: 0 }, async v => {
    const r = await api('/api/live/bullet', 'POST', Object.assign({ taskId: LIVE_ID }, v));
    toast((r && r.reason) || '已上报'); loadConsole();
  });
  if ($('#cPushSend')) $('#cPushSend').onclick = async () => {
    const text = ($('#cPushInput') && $('#cPushInput').value.trim()) || '';
    if (!text) return toast('请输入插播内容');
    try {
      await api('/api/live/hub', 'POST', { taskId: LIVE_ID, op: 'push', text, translate: !!($('#cPushTrans') && $('#cPushTrans').checked) });
      $('#cPushInput').value = '';
      toast('已加入最高优先级插播队列');
      loadConsole();
    } catch (e) { toast(e.message); }
  };

  if ($('#hProto')) $('#hProto').onclick = () => openModal('WS 指令流协议',
    '<div class="tip">连接后第一帧发 <code>ready</code>（token + taskId）。服务端是唯一大脑，播放器只上报进度与事件。</div>' +
    '<pre style="white-space:pre-wrap;font-size:12px;background:#f7f9fd;padding:12px;border-radius:8px">' + esc(JSON.stringify(P, null, 2)) + '</pre>',
    [{ label: '关闭', cls: 'primary', run: closeModal }]);

  const pv = $('#cPreview');
  if (pv) pv.onclick = async () => {
    try {
      const r = await api('/api/action/previewTellTime', 'POST', { style: tt.style || '完整', intervalMinutes: tt.intervalMinutes || 0, template: tt.template || '', quietStart: tt.quietStart, quietEnd: tt.quietEnd, withOnline: tt.withOnline === false ? '否' : '是', online: 128 });
      openModal('报时预览', '<div class="tip">此刻生成：</div><div class="result">' + esc(r.content) + '</div><div class="tip" style="margin-top:10px">下次：' + esc(r.nextText) + '</div>', [{ label: '关闭', cls: 'primary', run: closeModal }]);
    } catch (e) { toast(e.message); }
  };
  const ed = $('#cEdit');
  if (ed) ed.onclick = () => openFullTaskModal(t);
  if ($('#cSwitchProd')) $('#cSwitchProd').onclick = async () => {
    const pid = ($('#cProdSel') && $('#cProdSel').value) || '';
    if (!pid) return toast('先选择商品');
    try {
      const r = await api('/api/action/switchTaskProduct', 'POST', { id: LIVE_ID, productId: pid });
      toast(r.msg || '已切换主推商品'); await reload(); loadConsole();
    } catch (e) { toast(e.message); }
  };
  if ($('#cNextProd')) $('#cNextProd').onclick = async () => {
    try {
      const r = await api('/api/action/switchTaskProduct', 'POST', { id: LIVE_ID });
      toast(r.msg || '已切到下一品'); await reload(); loadConsole();
    } catch (e) { toast(e.message); }
  };
  if ($('#cGoProds')) $('#cGoProds').onclick = () => navigate('products');
  if ($('#cSaveTpl')) $('#cSaveTpl').onclick = async () => {
    const nm = prompt('给这套场次配置模板起个名字：', (t.name || '直播') + '·模板');
    if (!nm) return;
    try {
      await api('/api/action/saveSessionTemplate', 'POST', { taskId: LIVE_ID, name: nm });
      toast('已保存为场次模板，可在工作台一键复用');
      await reload();
    } catch (e) { toast(e.message); }
  };
  if ($('#cSemiToggle')) $('#cSemiToggle').onchange = async () => {
    try {
      await api('/api/action/saveTaskAdvanced', 'POST', { id: LIVE_ID, semiAutoReply: !!$('#cSemiToggle').checked });
      toast($('#cSemiToggle').checked ? '已开启半自动弹幕人工接管' : '已切回全自动回复');
      await reload(); loadConsole();
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-prapprove]').forEach(b => b.onclick = async () => {
    try { await api('/api/action/resolvePendingReply', 'POST', { taskId: LIVE_ID, replyId: b.dataset.prapprove, decision: 'approve' }); toast('已插入最高优先级口播队列'); loadConsole(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-prrewrite]').forEach(b => b.onclick = async () => {
    const edited = prompt('修改回复内容后立即插播：', b.dataset.prtext || '');
    if (!edited) return;
    try { await api('/api/action/resolvePendingReply', 'POST', { taskId: LIVE_ID, replyId: b.dataset.prrewrite, decision: 'rewrite', overrideText: edited }); toast('已改写并插播'); loadConsole(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-prskip]').forEach(b => b.onclick = async () => {
    try { await api('/api/action/resolvePendingReply', 'POST', { taskId: LIVE_ID, replyId: b.dataset.prskip, decision: 'skip' }); toast('已忽略'); loadConsole(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-rfx]').forEach(b => b.onclick = async () => {
    const fx = b.dataset.rfx;
    if (window.LiveAudioTools && window.LiveAudioTools.playSoundEffect) window.LiveAudioTools.playSoundEffect(fx, 0.7);
    try {
      const r = await api('/api/action/triggerSoundFx', 'POST', { taskId: LIVE_ID, fxId: fx, label: b.textContent.trim() });
      toast(r.ok ? '本地试响并同步至在线云播放器' : '已在本地试响（当前无在线云播放器连接）');
    } catch (e) { /* 本地已发声 */ }
  });
  if ($('#cBatchSuggest')) $('#cBatchSuggest').onclick = () => {
    openModal('批量粘贴弹幕生成回复建议队列',
      '<div class="field full"><label>公屏弹幕（一行一条，支持 "昵称: 内容"）</label>' +
      '<textarea id="batchSugInput" style="width:100%;min-height:120px">小美: 这款怎么卖\n阿强: 什么时候发货\n莉莉: 质量有保障吗</textarea></div>',
      [
        { label: '取消', run: closeModal },
        { label: '生成建议队列', cls: 'primary', run: async () => {
          const text = ($('#batchSugInput') && $('#batchSugInput').value.trim()) || '';
          if (!text) return toast('请粘贴至少一条弹幕');
          try {
            const r = await api('/api/action/barrageBatchSuggest', 'POST', { taskId: LIVE_ID, text });
            closeModal();
            const html = (r.items || []).map(it =>
              '<div style="padding:8px;border-bottom:1px solid var(--line)"><b>' + esc(it.nickname || '观众') + '</b>：' + esc(it.text || '') +
              '<div style="color:' + (it.blocked ? '#b91c1c' : '#1e40af') + ';margin-top:4px">' + esc(it.blocked ? ('[已拦截] ' + (it.reason || '风控过滤')) : (it.reply || '—')) + '</div></div>'
            ).join('') || '<div class="empty">无结果</div>';
            openModal('批量弹幕建议（当前主推：' + esc(r.product || '默认') + '）', '<div style="max-height:360px;overflow:auto">' + html + '</div>', [{ label: '关闭', cls: 'primary', run: closeModal }]);
          } catch (e) { toast(e.message); }
        } }
      ]
    );
  };
}

function openBarrageConnectModal(taskId) {
  if (!taskId) return toast('先建一个开播任务');
  openModal('接弹幕（按平台如实接入）',
    '<div class="tip"><b>抖音</b>：填直播间链接采集，新版待真机实测，以已采条数为准；<b>B站</b>：贴直播间链接采集；<b>快手</b>：需电脑伴侣模式。其它平台需浏览器伴侣/扩展。未采到弹幕前不算接通。</div>' +
    '<div class="field"><label>分享口令 / 直播间链接 / 房间号</label><input id="bcUrl" placeholder="例如：https://live.bilibili.com/21452505 或 抖音分享口令"></div>' +
    '<div class="field" style="margin-top:10px"><label>采集模式</label><select id="bcMode"><option value="auto">自动识别（推荐）</option><option value="native-ws">B站贴链接采集</option><option value="sign-wss">抖音填链接采集（待真机实测）</option><option value="companion">快手/其它：电脑伴侣脚本</option></select></div>' +
    '<div id="bcResult" class="tip" style="display:none;margin-top:10px"></div>',
    [
      { label: '解析链接', run: async () => {
        if (!$('#bcUrl').value.trim()) return toast('请先粘贴直播间链接或分享口令，空链接不能解析');
        try {
          const r = await api('/api/barrage/parse-url', 'POST', { url: $('#bcUrl').value.trim() });
          const box = $('#bcResult'); box.style.display = 'block';
          box.innerHTML = '已识别：<b>' + esc(r.platformName) + '</b> · 房间号 <code>' + esc(r.roomId) + '</code> · 推荐模式 <code>' + esc(r.recommendedMode) + '</code>';
        } catch (e) { toast(e.message); }
      }},
      { label: '开始采集 / 生成伴侣脚本', cls: 'primary', run: async () => {
        if (!$('#bcUrl').value.trim()) return toast('请先粘贴直播间链接或分享口令，空链接不能开始采集');
        try {
          const r = await api('/api/barrage/start', 'POST', {
            taskId, shareUrl: $('#bcUrl').value.trim(), mode: $('#bcMode').value
          });
          const box = $('#bcResult'); box.style.display = 'block';
          box.innerHTML = '<div>状态：<b>' + esc(r.status) + '</b>（模式 <code>' + esc(r.mode) + '</code>' + (r.lastError ? ' · ' + esc(r.lastError) : '') + '）</div>' +
            (r.notice ? '<div style="margin-top:6px;color:#b45309">' + esc(r.notice) + '</div>' : '') +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' +
              (r.extensionZipUrl ? '<a class="btn primary" href="' + esc(r.extensionZipUrl) + '" target="_blank" rel="noopener">📦 下载 Chrome/Edge 扩展包 (免油猴/防CSP)</a>' : '') +
              '<a class="btn" href="' + esc(r.companionUrl) + '" target="_blank" rel="noopener">下载 Tampermonkey 脚本 (v2.0 智能选区)</a>' +
            '</div>' +
            '<div style="margin-top:8px;font-size:11px">安装扩展包：解压后打开 <code>chrome://extensions</code> → 开启开发者模式 → 加载已解压的扩展程序。若改版未识别可点右上角胶囊「🎯 选区」。<br>本地桥接命令：<code>' + esc(r.cliCommand || '') + '</code></div>';
          toast(r.connected ? '弹幕已连接' : '已提交采集，尚未确认连通：请看状态与已采条数，未采到不算接通');
          loadConsole();
        } catch (e) { toast(e.message); }
      }},
      { label: '关闭', run: closeModal }
    ]);
}

function newTaskForm() {
  openFullTaskModal(null);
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
    if (!confirm('确认删除该授权账号？')) return;
    await api('/api/socialAccounts/' + b.dataset.dydel, 'DELETE'); toast('已删除'); await reload();
  });
}

/* ---------------- 智能话术深度工作台 ---------------- */
let SCRIPT_SEL_ID = '';
let SCRIPT_VOICE_ID = '';
let SCRIPT_SNIPPET_CACHE = null;

function parseScriptSegmentsClient(text) {
  let s = String(text || '').replace(/\r/g, '').trim();
  if (!s) return [];
  if (s.includes('──────────')) s = s.split(/\n*─{4,}\n*/)[0].trim();
  s = s.replace(/^【版本\s*\d+[^】]*】\s*\n?/gm, '').replace(/\n?（可换：[^）\n]+）/g, '').trim();
  const heads = [...s.matchAll(/【([^】]{1,24})】/g)];
  if (heads.length >= 2) {
    return heads.map((m, i) => {
      const from = m.index + m[0].length;
      const to = i + 1 < heads.length ? heads[i + 1].index : s.length;
      const name = m[1].replace(/^第\s*\d+\s*段\s*[·|]\s*/, '').trim() || ('第' + (i + 1) + '段');
      const body = s.slice(from, to).replace(/^\s*\d+(?:-\d+)?分(?:钟)?\s*(?:\n|$)/, '').trim();
      const alts = body.split(/\s*\|\|\|\s*/).map(x => x.trim()).filter(Boolean);
      return { name, body, alts, text: alts[0] || body };
    }).filter(x => x.text);
  }
  return s.split(/\n+/).map((line, i) => {
    const alts = line.split(/\s*\|\|\|\s*/).map(x => x.trim()).filter(Boolean);
    return { name: '第' + (i + 1) + '段', body: line, alts, text: alts[0] || line };
  }).filter(x => x.text);
}

function scriptsHTML() {
  const list = DB.scripts || [];
  const kw = SEARCH.toLowerCase();
  const filtered = kw ? list.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : list;
  if (!SCRIPT_SEL_ID || !list.some(x => x.id === SCRIPT_SEL_ID)) {
    SCRIPT_SEL_ID = (filtered[0] && filtered[0].id) || (list[0] && list[0].id) || '';
  }
  const cur = list.find(x => x.id === SCRIPT_SEL_ID) || null;
  const voices = DB.voiceClones || [];
  if (!SCRIPT_VOICE_ID && voices.length) SCRIPT_VOICE_ID = voices[0].id;
  const vOpts = voices.map(v => '<option value="' + esc(v.id) + '"' + (SCRIPT_VOICE_ID === v.id ? ' selected' : '') + '>' + esc(v.name) + '（' + esc(v.dialect || '普通话') + '）</option>').join('');

  const riskTag = (lv) => lv === 'hard'
    ? '<span class="badge warn">含红线词</span>'
    : (lv === 'soft' ? '<span class="badge">含施压词</span>' : '<span class="badge ok">合规</span>');

  const cards = filtered.map(r => {
    const segs = parseScriptSegmentsClient(r.content);
    const active = cur && cur.id === r.id;
    return '<div class="panel box" data-scpick="' + esc(r.id) + '" style="cursor:pointer;margin-bottom:10px;border:' + (active ? '2px solid var(--primary)' : '1px solid var(--line)') + ';background:' + (active ? '#f5f8ff' : '#fff') + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
        '<b>' + esc(r.product || r.scene || '未命名话术') + '</b>' +
        '<div style="display:flex;gap:4px;flex-shrink:0">' + badge(r.scene || '话术') + riskTag(r.riskLevel) + '</div>' +
      '</div>' +
      '<div class="muted" style="font-size:12px;margin-top:4px">' +
        esc(r.industry ? r.industry + ' · ' : '') +
        (r.source === 'ai' ? '✨ AI大模型直出' : '📚 模板/手工') +
        ' · ' + String(r.content || '').length + ' 字 · ' + segs.length + ' 段' +
      '</div>' +
      '<div class="muted" style="font-size:12px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(cut(String(r.content || '').replace(/\n+/g, ' '), 65)) + '</div>' +
    '</div>';
  }).join('');

  const defaultSnippets = [
    { group: '开场留人', items: ['{欢迎新进来的家人们|刚刷到直播间的朋友先停两秒}，今天把核心细节一次讲透，不绕弯子。'] },
    { group: '逼单促单', items: ['今天直播间专属到手价只要{价格}，刚需的朋友直接看下方链接，支持七天无理由！'] },
    { group: '防重变量词', items: ['{家人们|宝宝们|朋友们}', '{点个关注|亮个灯牌}', '{下方小黄车|左下角1号链接}'] }
  ];
  const snipGroups = (SCRIPT_SNIPPET_CACHE && SCRIPT_SNIPPET_CACHE.snippets) || defaultSnippets;
  const snipBar = snipGroups.map(g =>
    '<div style="margin-bottom:6px"><span class="muted" style="font-size:11px;margin-right:6px">' + esc(g.group) + '：</span>' +
    (g.items || []).map(it => '<button class="btn mini" type="button" data-snip="' + esc(it) + '" style="margin:2px 4px 2px 0;font-size:11px">+ ' + esc(cut(it, 26)) + '</button>').join('') +
    '</div>'
  ).join('');

  const segs = cur ? parseScriptSegmentsClient(cur.content) : [];
  const segListHtml = segs.map((sg, idx) => {
    const sec = Math.max(8, Math.round(sg.text.replace(/\s+/g, '').length / 4));
    const altPill = sg.alts.length > 1 ? ' <span class="badge ok">🎲 ' + sg.alts.length + '组防重变体轮播</span>' : '';
    return '<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:8px;background:#fafcff">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">' +
        '<div><b>' + (idx + 1) + '. ' + esc(sg.name) + '</b> <span class="muted" style="font-size:12px">约 ' + sec + ' 秒 · ' + sg.text.length + ' 字</span>' + altPill + '</div>' +
        '<div style="display:flex;gap:6px">' +
          '<button class="btn mini" type="button" data-seggen="' + idx + '">🔄 本段泛化3变体</button>' +
          '<button class="btn mini primary" type="button" data-segplay="' + idx + '">▶ 试听本段</button>' +
        '</div>' +
      '</div>' +
      '<div style="font-size:13px;margin-top:6px;line-height:1.55;white-space:pre-wrap">' + esc(sg.body) + '</div>' +
    '</div>';
  }).join('');

  return '<div class="page-head"><h1>智能话术与防重工坊</h1><p>10大行业模板 + 大模型直出 + 积木句库插入 + 同义泛化防重(`|||`) + 合规洗白 + 逐段 TTS 试听</p></div>' +
    '<div class="toolbar">' +
      '<input class="search" id="listSearch" placeholder="搜索话术/商品/行业…" value="' + esc(SEARCH) + '">' +
      '<button class="btn primary" id="scDeepGen">✨ AI/行业深度生稿</button>' +
      '<button class="btn primary" id="scVarWiz">🧩 变量改写向导</button>' +
      '<button class="btn" id="scPrivateTpl">载入私域样板</button>' +
      '<button class="btn" id="scRewrite">AI 改写口播</button>' +
      '<button class="btn" id="scPlatCaps">平台能力表</button>' +
      '<button class="btn" id="scNewBlank">+ 新增空白话术</button>' +
    '</div>' +
    '<div id="industryPackBar"></div>' +
    '<div style="display:grid;grid-template-columns:360px 1fr;gap:16px;align-items:start">' +
      '<div>' +
        (cards || '<div class="panel box empty">暂无话术，点击「✨ AI/行业深度生稿」一键生成</div>') +
      '</div>' +
      '<div class="panel box">' +
        (cur
          ? '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">' +
              '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
                '<select id="scEditScene" style="padding:6px 8px">' + ['带货直播','团购直播','普通直播','私域引流','改写文案'].map(o => '<option' + (cur.scene===o?' selected':'') + '>' + o + '</option>').join('') + '</select>' +
                '<input id="scEditProd" value="' + esc(cur.product || '') + '" placeholder="商品/主题" style="padding:6px 10px;min-width:180px">' +
              '</div>' +
              '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
                '<button class="btn mini primary" id="scSaveBtn">💾 保存修改</button>' +
                '<button class="btn mini" id="scSaveCopyBtn">另存新版本</button>' +
                '<button class="btn mini" id="scToTaskBtn">🚀 一键建开播任务</button>' +
                '<button class="btn mini" id="scToWizBtn">⚡ 填入开播向导</button>' +
                '<button class="btn mini danger" id="scDelBtn">删除</button>' +
              '</div>' +
            '</div>' +
            '<div style="background:#f8faff;border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px">' +
              '<div style="font-size:12px;font-weight:600;margin-bottom:6px">🧱 万能积木句 & 防重变量（点击插入当前编辑框）：</div>' +
              snipBar +
            '</div>' +
            '<textarea id="scEditor" style="width:100%;min-height:220px;line-height:1.65;font-size:13.5px">' + esc(cur.content || '') + '</textarea>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px">' +
              '<button class="btn mini" id="scAuditBtn">🛡️ 合规自检</button>' +
              '<button class="btn mini primary" id="scFixBtn">✨ 一键自动洗白违禁词</button>' +
              '<button class="btn mini" id="scVarBtn">🧩 变量化改写</button>' +
              '<button class="btn mini" id="scGenVarBtn">🔄 全文防重泛化</button>' +
              '<button class="btn mini" id="scCopyBtn">📋 复制纯文本</button>' +
              '<span style="margin-left:auto;display:flex;gap:6px;align-items:center">' +
                '<span class="muted" style="font-size:12px">试听音色：</span>' +
                '<select id="scVoiceSel" style="padding:4px 8px;font-size:12px">' + (vOpts || '<option value="">默认音色</option>') + '</select>' +
              '</span>' +
            '</div>' +
            '<div style="margin-top:16px">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b>🎙️ 逐段拆解与单段 TTS 试听（共 ' + segs.length + ' 段）</b><span class="muted" style="font-size:12px">同段内用 <code>|||</code> 分隔即可在轮播时随机抽播不同说法</span></div>' +
              (segListHtml || '<div class="empty">输入【段落名】正文即可自动分段</div>') +
            '</div>'
          : '<div class="empty">请在左侧选择或新建一条话术</div>') +
      '</div>' +
    '</div>';
}

function openDeepScriptGenModal() {
  const prods = DB.products || [];
  const prodOpts = '<option value="">— 手动输入商品/主题 —</option>' + prods.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + '（¥' + esc(p.price) + '）</option>').join('');
  const indOpts = SCRIPT_INDUSTRIES.map(x => '<option>' + esc(x) + '</option>').join('');
  const stOpts = SCRIPT_STYLES.map(x => '<option value="' + x[0] + '">' + esc(x[1]) + '</option>').join('');
  openModal('✨ AI / 10大行业深度话术生成',
    stepBarHTML(['选场景类型', '填商品信息', 'AI 生成', '审核存库'], 1) +
    '<div class="form-grid">' +
      '<div class="field"><label>关联商品（自动带入卖点与价格）</label><select id="dgProdId">' + prodOpts + '</select></div>' +
      '<div class="field"><label>产品 / 主题</label><input id="dgProd" placeholder="如：冰丝防晒衣 / 3人川味火锅套餐"></div>' +
      '<div class="field"><label>所属行业</label><select id="dgInd">' + indOpts + '</select></div>' +
      '<div class="field"><label>主播口吻风格</label><select id="dgStyle">' + stOpts + '</select></div>' +
      '<div class="field"><label>直播场景</label><select id="dgScene"><option>带货直播</option><option>团购直播</option><option>普通直播</option><option>私域引流</option></select></div>' +
      '<div class="field"><label>目标平台</label><select id="dgPlat"><option>抖音</option><option>视频号</option><option>快手</option><option>小红书</option><option>美团</option></select></div>' +
      '<div class="field"><label>价格 / 福利</label><input id="dgPrice" placeholder="如：79元到手2件 / 原价298团购99"></div>' +
      '<div class="field"><label>生成版本数（1-3）</label><input id="dgCount" type="number" value="3"></div>' +
      '<div class="field full"><label>核心卖点 / 套餐内容</label><input id="dgSell" placeholder="如：UPF50+全波段防晒、凉感透气、支持7天无理由"></div>' +
      '<div class="field full"><label>商家特别要求（选填，配置大模型后自动遵循）</label><input id="dgPrompt" placeholder="如：重点强调周末不加价，引导点击下方团购袋"></div>' +
      '<div class="field full"><label>商品图片（按图生成用，最多 6 张）</label><input type="file" id="dgImgs" accept="image/*" multiple><div id="dgImgPrev" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div></div>' +
    '</div>' +
    '<div class="tip" style="margin-top:8px">若已在「系统与管理」配置大模型 API Key，将自动直出多版本主播逐字稿；未配置则自动走对应行业深度模板引擎。点「📷 按图生成」时模型会看图出稿（不支持视觉的通道会自动降级为文字生成并提示）。</div>',
    [
      { label: '取消', run: closeModal },
      { label: '📷 按图生成', run: async () => {
        const files = ($('#dgImgs') && $('#dgImgs').files) ? [...$('#dgImgs').files].slice(0, 6) : [];
        if (!files.length) { toast('请先选择商品图片（最多 6 张）'); return; }
        const sceneVal = $('#dgScene') ? $('#dgScene').value : '带货直播';
        const prodVal = $('#dgProd') ? $('#dgProd').value.trim() : '';
        try {
          const images = [];
          for (const f of files) images.push(await fileToImageDataUrl(f));
          const r = await api('/api/action/generateScriptFromImages', 'POST', {
            images,
            productId: $('#dgProdId').value,
            product: prodVal,
            scene: sceneVal,
            selling: $('#dgSell').value.trim(),
            price: $('#dgPrice').value.trim(),
            industry: $('#dgInd').value,
            style: $('#dgStyle').value,
          });
          closeModal();
          openScriptReviewModal('📷 按图生成结果（审核后存入话术库）', r.content || '', r.notice || '', {
            scene: sceneVal,
            product: prodVal,
            source: r.source || 'local',
          });
        } catch (e) { toast(e.message); }
      } },
      { label: '立即生成', cls: 'primary', run: async () => {
        try {
          const r = await api('/api/action/generateScriptPro', 'POST', {
            taskId: LIVE_ID || '',
            productId: $('#dgProdId').value,
            product: $('#dgProd').value.trim(),
            industry: $('#dgInd').value,
            style: $('#dgStyle').value,
            scene: $('#dgScene').value,
            platform: $('#dgPlat').value,
            price: $('#dgPrice').value.trim(),
            selling: $('#dgSell').value.trim(),
            customerPrompt: $('#dgPrompt').value.trim(),
            count: Number($('#dgCount').value) || 3,
          });
          if (r && r.item && r.item.id) SCRIPT_SEL_ID = r.item.id;
          closeModal();
          toast(r.source === 'ai' ? '✨ 大模型生成完成' : '📚 行业模板生成完成');
          await reload();
        } catch (e) { toast(e.message); }
      } }
    ]);
  if ($('#dgProdId')) $('#dgProdId').onchange = () => {
    const p = (DB.products || []).find(x => x.id === $('#dgProdId').value);
    if (p) {
      $('#dgProd').value = p.name || '';
      $('#dgPrice').value = p.price != null ? (p.price + '元' + (p.unit ? '/' + p.unit : '')) : '';
      $('#dgSell').value = Array.isArray(p.sellingPoints) ? p.sellingPoints.join('；') : '';
    }
  };
  if ($('#dgImgs')) $('#dgImgs').onchange = () => {
    const box = $('#dgImgPrev');
    if (!box) return;
    box.innerHTML = [...$('#dgImgs').files].slice(0, 6).map(f => '<img src="' + URL.createObjectURL(f) + '" style="width:52px;height:52px;object-fit:cover;border-radius:8px;border:1px solid var(--line)">').join('');
  };
}

/** 图片文件 → 压缩后的 JPEG data URL（最长边 1024，避免请求体过大） */
async function fileToImageDataUrl(file) {
  const raw = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = raw; });
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    if (scale >= 1 && String(raw).length < 900000) return raw;
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } catch (e) { return raw; }
}

/** 生成结果审核弹窗：可编辑 → 存入话术库 / 复制（按图生成、变量改写共用） */
function openScriptReviewModal(title, content, notice, meta) {
  const m = meta || {};
  openModal(title,
    (notice ? '<div class="tip" style="margin-bottom:8px">' + esc(notice) + '</div>' : '') +
    '<div class="field full"><label>话术内容（可直接修改）</label><textarea id="rvContent" style="min-height:240px;line-height:1.6">' + esc(content || '') + '</textarea></div>',
    [
      { label: '关闭', run: closeModal },
      { label: '📋 复制', run: () => { navigator.clipboard && navigator.clipboard.writeText($('#rvContent').value).catch(() => {}); toast('已复制'); } },
      { label: '💾 存入话术库', cls: 'primary', run: async () => {
        try {
          const item = await api('/api/scripts', 'POST', {
            scene: m.scene || '带货直播',
            product: m.product || '',
            content: $('#rvContent').value,
            source: m.source || 'local',
          });
          if (item && item.id) SCRIPT_SEL_ID = item.id;
          closeModal(); toast('已存入话术库'); await reload();
        } catch (e) { toast(e.message); }
      } },
    ]);
}

/** 变量改写向导：原文 → 变量化改写 → 效果预览（随机抽 3 次）→ 复制/存入话术库 */
function openVariableWizard() {
  const curText = ($('#scEditor') && $('#scEditor').value.trim()) || '';
  const prods = DB.products || [];
  const prodOpts = '<option value="">— 不绑定商品 —</option>' + prods.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + '（¥' + esc(p.price) + '）</option>').join('');
  openModal('🧩 话术变量改写向导',
    stepBarHTML(['贴原文', '变量化改写', '预览效果', '存入话术库'], 0) +
    '<div class="effect-demo">' +
      '<div class="effect-demo-title">效果展示（取自系统内置《私域经营打法》真实话术）</div>' +
      '<div class="effect-demo-row"><span class="effect-demo-tag src">原话术</span>刚刚刷进直播间的朋友，先别急着划走，花两分钟听句大实话。这套打法的核心只有八个字：不出门、不开口、可复制。</div>' +
      '<div class="effect-demo-row"><span class="effect-demo-tag dst">变量版</span><code>{刚刚刷进|刚点进}</code>直播间的朋友，<code>{先别急着划走|先停两秒}</code>，花两分钟听句大实话。这套打法的核心<code>{只有|就}</code>八个字：不出门、不开口、可复制。</div>' +
      '<div style="font-size:12px;color:var(--sub);margin-top:6px">播报时每组变量随机抽一个说法，同一段话每轮都不完全一样，防重复、防判重。</div>' +
    '</div>' +
    '<div class="tip" style="margin-bottom:8px">把原文改写成带 <code>{选项1|选项2|选项3}</code> 分支变量与 <code>{产品}</code>/<code>{价格}</code> 占位符的版本：播报时每组分支随机抽一个说法，配合 <code>|||</code> 整段轮播，双重防重。走现有模型通道计费（3 算力），无通道时本地规则改写并标注来源。</div>' +
    '<div class="form-grid">' +
      '<div class="field"><label>关联商品（自动替换 {产品}/{价格}）</label><select id="vwProdId">' + prodOpts + '</select></div>' +
      '<div class="field"><label>商品/主题名（未绑定商品时手填）</label><input id="vwProd" placeholder="如：冰丝防晒衣"></div>' +
      '<div class="field full"><label>① 原文话术</label><textarea id="vwSrc" style="min-height:110px">' + esc(curText) + '</textarea></div>' +
      '<div class="field full"><label>② 变量化改写结果（可编辑）</label><textarea id="vwOut" style="min-height:110px" placeholder="点下方「开始变量化改写」生成"></textarea></div>' +
      '<div class="field full"><label>③ 效果预览（随机抽 3 次的样子）</label><div id="vwExamples" class="result" style="white-space:pre-wrap;min-height:60px">—</div></div>' +
    '</div>',
    [
      { label: '关闭', run: closeModal },
      { label: '📋 复制结果', run: () => { const v = $('#vwOut').value; if (!v) return toast('先生成改写结果'); navigator.clipboard && navigator.clipboard.writeText(v).catch(() => {}); toast('已复制'); } },
      { label: '💾 存入话术库', run: async () => {
        const v = $('#vwOut').value.trim();
        if (!v) return toast('先生成改写结果');
        try {
          const item = await api('/api/scripts', 'POST', { scene: '改写文案', product: $('#vwProd').value.trim(), content: v, source: window.__vwSource || 'local' });
          if (item && item.id) SCRIPT_SEL_ID = item.id;
          closeModal(); toast('已存入话术库'); await reload();
        } catch (e) { toast(e.message); }
      } },
      { label: '▶ 开始变量化改写', cls: 'primary', run: async () => {
        const src = $('#vwSrc').value.trim();
        if (!src) return toast('请先填写原文话术');
        try {
          const r = await api('/api/action/variableRewrite', 'POST', { text: src, productId: $('#vwProdId').value, product: $('#vwProd').value.trim() });
          $('#vwOut').value = r.content || '';
          window.__vwSource = r.source || 'local';
          $('#vwExamples').textContent = (r.examples || []).map((e, i) => '示例' + (i + 1) + '：' + e).join('\n\n') || '—';
          toast(r.notice || '改写完成');
        } catch (e) { toast(e.message); }
      } },
    ]);
}

/** 重点行业包区块：内置行业模板 + 问答规则 + 自检增项，一键启用（重复启用不重复生成） */
function renderIndustryPackBar() {
  const bar = $('#industryPackBar');
  if (!bar) return;
  const packs = (SCRIPT_SNIPPET_CACHE && SCRIPT_SNIPPET_CACHE.industryPacks) || [];
  if (!packs.length) { bar.innerHTML = ''; return; }
  const scripts = DB.scripts || [];
  const rules = DB.autoReplies || [];
  bar.innerHTML = '<div class="panel box" style="margin-bottom:16px;border:1px solid #d7e3ff;background:linear-gradient(180deg,#f5f8ff,#fff)">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px">' +
      '<b style="font-size:15px">重点行业包</b>' +
      '<span class="muted" style="font-size:12px">内置行业模板 · 一键启用话术 + 弹幕问答 + 开播自检增项</span>' +
    '</div>' +
    packs.map(pk => {
      const scriptItem = scripts.find(s => s.source === 'industry-pack' && s.industry === pk.industry);
      const qaEnabled = rules.filter(r => r.pack === pk.industry).length;
      const enabled = qaEnabled > 0;
      const skel = (pk.skeleton || []).map((n, i) => '<span class="badge" style="margin:0 4px 4px 0">' + (i + 1) + '. ' + esc(n) + '</span>').join('');
      const stats = '话术 ' + (pk.blockCount || 0) + ' 段 · 问答规则 ' + (pk.qaCount || 0) + ' 条 · 自检增项 ' + ((pk.preflight || []).length) + ' 条 · 直播类型：' + esc(pk.liveType || '普通');
      const statusLine = enabled
        ? '<span class="badge ok">已启用</span> <span class="muted" style="font-size:12px">话术已在话术库 · 问答规则已启用 ' + qaEnabled + ' 条 · 开播自检已含行业增项</span>'
        : '<span class="badge">未启用</span> <span class="muted" style="font-size:12px">启用后自动生成话术记录并开启问答规则，重复启用不会重复生成</span>';
      const actions = enabled
        ? '<button class="btn primary" data-pack-view-script="' + esc(scriptItem ? scriptItem.id : '') + '">查看生成的话术</button>' +
          '<button class="btn" data-pack-view-rules="1">查看问答规则</button>'
        : '<button class="btn primary" data-pack-apply="' + esc(pk.industry) + '">一键启用行业包</button>';
      return '<div style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:#fff;margin-top:10px">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px">' +
          '<div style="min-width:280px;flex:1">' +
            '<div style="font-size:14px;font-weight:600">' + esc(pk.label || pk.industry) + '</div>' +
            '<div class="muted" style="font-size:12px;margin-top:4px;line-height:1.6">' + esc(pk.hint || '') + '</div>' +
            '<div style="font-size:12px;margin-top:6px">' + esc(stats) + '</div>' +
            '<div style="margin-top:8px">' + statusLine + '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' + actions + '</div>' +
        '</div>' +
        (skel ? '<div style="margin-top:10px">' + skel + '</div>' : '') +
        ((pk.preflight || []).length ? '<div class="muted" style="font-size:12px;margin-top:8px;line-height:1.7">自检增项：' + pk.preflight.map(x => esc(x)).join('；') + '</div>' : '') +
        (pk.complianceNote ? '<div class="muted" style="font-size:12px;margin-top:6px;line-height:1.7">' + esc(pk.complianceNote) + '</div>' : '') +
      '</div>';
    }).join('') +
  '</div>';
  bar.querySelectorAll('[data-pack-apply]').forEach(btn => btn.onclick = async () => {
    btn.disabled = true; btn.textContent = '启用中…';
    try {
      const r = await api('/api/action/applyIndustryPack', 'POST', { industry: btn.dataset.packApply });
      if (r && r.item && r.item.id) SCRIPT_SEL_ID = r.item.id;
      openModal('行业包已启用', '<div class="result" style="white-space:pre-wrap;line-height:1.7">' + esc(r.notice || '已启用') + '</div>', [
        { label: '查看问答规则', run: () => { closeModal(); navigate('autoReply'); } },
        { label: '查看生成的话术', cls: 'primary', run: async () => { closeModal(); await reload(); const ed = $('#scEditor'); if (ed) ed.scrollIntoView({ behavior: 'smooth', block: 'center' }); } },
      ]);
      toast('行业包已启用：话术 ' + (r.blocks || 0) + ' 段，问答新增 ' + (r.qaAdded || 0) + ' 条');
      await reload();
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '一键启用行业包'; }
  });
  bar.querySelectorAll('[data-pack-view-script]').forEach(btn => btn.onclick = () => {
    if (btn.dataset.packViewScript) SCRIPT_SEL_ID = btn.dataset.packViewScript;
    render();
    const ed = $('#scEditor'); if (ed) ed.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  bar.querySelectorAll('[data-pack-view-rules]').forEach(btn => btn.onclick = () => navigate('autoReply'));
}

function bindScripts() {
  if (!SCRIPT_SNIPPET_CACHE) {
    api('/api/action/scriptAssets', 'POST', {}).then(d => {
      SCRIPT_SNIPPET_CACHE = d;
      renderIndustryPackBar();
    }).catch(() => {});
  } else {
    renderIndustryPackBar();
  }
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos, pos); } };
  if ($('#scDeepGen')) $('#scDeepGen').onclick = openDeepScriptGenModal;
  if ($('#scVarWiz')) $('#scVarWiz').onclick = openVariableWizard;
  if ($('#scVarBtn')) $('#scVarBtn').onclick = openVariableWizard;
  if ($('#scNewBlank')) $('#scNewBlank').onclick = () => openForm('新增空白话术', [F('scene','场景','select',['带货直播','团购直播','普通直播','私域引流']),F('product','产品/主题'),F('content','话术内容','textarea',[],true)], {}, async v => {
    const item = await api('/api/scripts', 'POST', v);
    if (item && item.id) SCRIPT_SEL_ID = item.id;
    toast('已新增话术'); await reload();
  });
  if ($('#scPrivateTpl')) $('#scPrivateTpl').onclick = () => openAction(byId('scripts'), byId('scripts').actions.find(a => a.action === 'privateAiTemplate'));
  if ($('#scRewrite')) $('#scRewrite').onclick = () => openAction(byId('scripts'), byId('scripts').actions.find(a => a.action === 'rewriteScript'));
  if ($('#scPlatCaps')) $('#scPlatCaps').onclick = () => openAction(byId('scripts'), byId('scripts').actions.find(a => a.action === 'platformCaps'));

  document.querySelectorAll('[data-scpick]').forEach(el => el.onclick = () => {
    SCRIPT_SEL_ID = el.dataset.scpick;
    render();
  });
  document.querySelectorAll('[data-snip]').forEach(btn => btn.onclick = () => {
    const ed = $('#scEditor');
    if (!ed) return;
    const snip = btn.dataset.snip;
    const start = ed.selectionStart || ed.value.length;
    const end = ed.selectionEnd || start;
    ed.value = ed.value.slice(0, start) + snip + ed.value.slice(end);
    ed.focus();
    toast('已插入积木语句');
  });

  if ($('#scVoiceSel')) $('#scVoiceSel').onchange = () => { SCRIPT_VOICE_ID = $('#scVoiceSel').value; };
  if ($('#scSaveBtn')) $('#scSaveBtn').onclick = async () => {
    try {
      await api('/api/scripts/' + SCRIPT_SEL_ID, 'PUT', {
        scene: $('#scEditScene').value,
        product: $('#scEditProd').value.trim(),
        content: $('#scEditor').value,
      });
      toast('已保存修改'); await reload();
    } catch (e) { toast(e.message); }
  };
  if ($('#scDelBtn')) $('#scDelBtn').onclick = async () => {
    if (!confirm('确认删除该条话术？')) return;
    await api('/api/scripts/' + SCRIPT_SEL_ID, 'DELETE');
    SCRIPT_SEL_ID = '';
    toast('已删除'); await reload();
  };
  if ($('#scAuditBtn')) $('#scAuditBtn').onclick = async () => {
    try {
      const r = await api('/api/action/auditScriptText', 'POST', { text: $('#scEditor').value });
      openModal('🛡️ 话术合规自检结果', '<div class="result" style="white-space:pre-wrap">' + esc(r.content) + '</div>', [{ label: '关闭', cls: 'primary', run: closeModal }]);
    } catch (e) { toast(e.message); }
  };
  if ($('#scSaveCopyBtn')) $('#scSaveCopyBtn').onclick = async () => {
    try {
      const r = await api('/api/scripts', 'POST', {
        scene: $('#scEditScene').value, product: $('#scEditProd').value.trim(),
        content: $('#scEditor').value, origin: '人工复核后另存',
      });
      if (r && r.id) SCRIPT_SEL_ID = r.id;
      toast('已另存为新话术，原稿保留'); await reload();
    } catch (e) { toast(e.message); }
  };
  if ($('#scFixBtn')) $('#scFixBtn').onclick = async () => {
    try {
      const original = $('#scEditor').value;
      const r = await api('/api/action/fixScriptCompliance', 'POST', { text: original, save: false });
      openModal('风险词修改建议 · 请人工核对',
        '<div class="tip">' + esc(r.notice || '') + ' · 此操作不会自动保存或覆盖原稿。</div>' +
        '<div class="field full"><label>建议稿预览</label><textarea id="scProposal" style="min-height:180px">' + esc(r.text || original) + '</textarea></div>' +
        '<div class="tip">剩余硬红线 ' + Number(r.afterAudit && r.afterAudit.hardCount || 0) + ' 处。仅为词库检查，非平台审核结论。</div>',
        [
          { label: '保留原稿', run: closeModal },
          { label: '填入编辑框（不保存）', cls: 'primary', run: () => {
            $('#scEditor').value = $('#scProposal').value;
            closeModal();
            toast('建议稿已填入编辑框；请核对后另存新版本');
          } },
        ]);
    } catch (e) { toast(e.message); }
  };
  if ($('#scGenVarBtn')) $('#scGenVarBtn').onclick = async () => {
    const raw = ($('#scEditor') && $('#scEditor').value.trim()) || '';
    if (!raw) return toast('先输入话术内容');
    try {
      const r = await api('/api/action/generalizeScript', 'POST', { text: raw.slice(0, 600), count: 3 });
      openModal('🔄 防重泛化变体结果（可复制 ||| 轮播池）',
        '<div class="tip">' + esc(r.notice) + '</div>' +
        '<div class="field full" style="margin-top:8px"><label>轮播拼接格式（||| 分隔）</label><textarea id="genPoolBox" style="min-height:140px">' + esc(r.pooledText || '') + '</textarea></div>',
        [
          { label: '关闭', run: closeModal },
          { label: '复制变体池', cls: 'primary', run: () => {
            navigator.clipboard && navigator.clipboard.writeText($('#genPoolBox').value).catch(() => {});
            toast('已复制 ||| 防重变体池');
            closeModal();
          } }
        ]);
    } catch (e) { toast(e.message); }
  };
  if ($('#scCopyBtn')) $('#scCopyBtn').onclick = () => {
    const txt = ($('#scEditor') && $('#scEditor').value) || '';
    navigator.clipboard && navigator.clipboard.writeText(txt).catch(() => {});
    toast('已复制话术全文');
  };
  if ($('#scToWizBtn')) $('#scToWizBtn').onclick = () => {
    const cur = (DB.scripts || []).find(x => x.id === SCRIPT_SEL_ID);
    const segs = parseScriptSegmentsClient($('#scEditor') ? $('#scEditor').value : (cur && cur.content));
    WIZ.streamText = segs.map(s => '【' + s.name + '】' + s.body).join('\n');
    if (cur && cur.product) WIZ.productName = cur.product;
    WIZ.step = 2;
    navigate('dashboard');
    toast('已填入开播向导第 2 步，可直接下一步开播');
  };
  if ($('#scToTaskBtn')) $('#scToTaskBtn').onclick = async () => {
    const cur = (DB.scripts || []).find(x => x.id === SCRIPT_SEL_ID);
    const segs = parseScriptSegmentsClient($('#scEditor') ? $('#scEditor').value : (cur && cur.content));
    try {
      const r = await api('/api/action/saveLiveTask', 'POST', {
        name: ((cur && cur.product) || '话术开播任务') + ' · 直播',
        platform: '抖音',
        streamText: segs.map(s => '【' + s.name + '】' + s.body).join('\n'),
        mode: '全拟人',
      });
      if (r && r.item && r.item.id) LIVE_ID = r.item.id;
      toast('已创建开播任务并进入云播控大屏');
      navigate('console');
    } catch (e) { toast(e.message); }
  };

  document.querySelectorAll('[data-segplay]').forEach(btn => btn.onclick = () => {
    const segs = parseScriptSegmentsClient($('#scEditor') ? $('#scEditor').value : '');
    const seg = segs[Number(btn.dataset.segplay)];
    if (seg) playVoiceAudition(SCRIPT_VOICE_ID, seg.text, '');
  });
  document.querySelectorAll('[data-seggen]').forEach(btn => btn.onclick = async () => {
    const idx = Number(btn.dataset.seggen);
    const segs = parseScriptSegmentsClient($('#scEditor') ? $('#scEditor').value : '');
    const seg = segs[idx];
    if (!seg) return;
    btn.disabled = true; btn.textContent = '泛化中…';
    try {
      const r = await api('/api/action/generalizeScript', 'POST', { text: seg.text, count: 3 });
      if (r && r.pooledText) {
        segs[idx].body = r.pooledText;
        const nextContent = segs.map(x => '【' + x.name + '】' + x.body).join('\n');
        $('#scEditor').value = nextContent;
        await api('/api/scripts/' + SCRIPT_SEL_ID, 'PUT', { content: nextContent });
        toast('已将该段扩展为 ' + (r.count || 3) + ' 组防重变体池（|||）');
        await reload();
      }
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '🔄 本段泛化3变体'; }
  });
}

async function openBarrageGuardsModal() {
  let g = { hostNicknames: [], blockedUsers: [], blockedQuestionWords: [], blockedReplyWords: [] };
  try { g = await api('/api/action/getBarrageGuards', 'POST', {}); } catch (e) {}
  openModal('🛡️ 四维弹幕屏蔽与主播回避配置',
    '<div class="tip">对齐一线直播中控四维过滤：同时支持逗号、换行或分号分隔多个词条。</div>' +
    '<div class="form-grid" style="margin-top:10px">' +
      '<div class="field full"><label>1. 主播/运营账号昵称回避（避免自己发公屏引流被 AI 重复回复）</label><textarea id="bgHost">' + esc((g.hostNicknames || []).join('\n')) + '</textarea></div>' +
      '<div class="field full"><label>2. 屏蔽观众昵称黑名单（命中直接忽略该用户所有弹幕）</label><textarea id="bgUser">' + esc((g.blockedUsers || []).join('\n')) + '</textarea></div>' +
      '<div class="field full"><label>3. 问题关键词屏蔽（观众提问含这些词不触发回答）</label><textarea id="bgQ">' + esc((g.blockedQuestionWords || []).join('\n')) + '</textarea></div>' +
      '<div class="field full"><label>4. 回复关键词屏蔽（AI/自动回复含这些词时拦截不播）</label><textarea id="bgR">' + esc((g.blockedReplyWords || []).join('\n')) + '</textarea></div>' +
    '</div>',
    [
      { label: '取消', run: closeModal },
      { label: '保存规则', cls: 'primary', run: async () => {
        try {
          await api('/api/action/saveBarrageGuards', 'POST', {
            hostNicknames: $('#bgHost').value,
            blockedUsers: $('#bgUser').value,
            blockedQuestionWords: $('#bgQ').value,
            blockedReplyWords: $('#bgR').value,
          });
          toast('四维屏蔽规则已保存并实时生效');
          closeModal();
        } catch (e) { toast(e.message); }
      } }
    ]);
}

async function openUnmatchedBulletsModal() {
  let d = { list: [] };
  try { d = await api('/api/action/unmatchedBullets', 'POST', {}); } catch (e) {}
  const list = d.list || [];
  const rows = list.map(x =>
    '<tr>' +
      '<td><b>' + esc(x.text) + '</b><div class="muted" style="font-size:11px">最近提问：' + esc(x.lastUser || '观众') + '</div></td>' +
      '<td><span class="badge">' + (Number(x.hits) || 1) + ' 次</span></td>' +
      '<td>' + (x.adopted ? '<span class="badge ok">已收录</span>' : '<button class="btn mini primary" data-adoptid="' + esc(x.id) + '" data-adopttext="' + esc(x.text) + '">+ 收录规则</button>') + '</td>' +
    '</tr>'
  ).join('');
  openModal('💡 公屏高频未收录提问词库',
    '<div class="tip">直播过程中观众打在公屏、但尚未命中任何关键词规则的问题会自动沉淀于此，可直接一键收录进自动回复。</div>' +
    '<div class="table-wrap" style="margin-top:10px;max-height:360px;overflow:auto"><table style="min-width:0"><thead><tr><th>未命中提问</th><th>出现频次</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="3" class="empty">暂无未命中弹幕记录（直播或模拟弹幕测试后将自动采集）</td></tr>') +
    '</tbody></table></div>',
    [{ label: '关闭', cls: 'primary', run: closeModal }]);
  document.querySelectorAll('[data-adoptid]').forEach(b => b.onclick = () => {
    const id = b.dataset.adoptid;
    const kw = b.dataset.adopttext;
    closeModal();
    openForm('收录为自动回复规则', [
      F('keyword', '触发关键词'),
      F('reply', '标准回复内容', 'textarea', [], true),
      F('matchType', '匹配方式', 'select', ['包含', '精确', '正则']),
      F('minIntervalSeconds', '同规则冷却(秒)', 'number')
    ], { keyword: kw, reply: '关于「' + kw + '」，请点开下方商品详情查看或稍等主播为您详细说明~', matchType: '包含', minIntervalSeconds: 5 }, async v => {
      await api('/api/action/adoptUnmatchedBullet', 'POST', Object.assign({ id }, v));
      toast('已收录并启用自动回复规则');
      await reload();
    });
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
  return '<div class="page-head"><h1>弹幕关键词规则</h1><p>命中优先级（数字越大越优先）、匹配方式（含正则）、同规则最小间隔；支持四维屏蔽与公屏未收录词一键采集</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="addRule">新增回复规则</button><button id="auditRules">规则自检</button><button id="addGreet">新增问候语</button><button class="btn" id="rGuardsBtn">🛡️ 四维屏蔽规则</button><button class="btn" id="rUnmatchedBtn">💡 公屏未收录词库</button></div>' +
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
  if ($('#rGuardsBtn')) $('#rGuardsBtn').onclick = () => openBarrageGuardsModal();
  if ($('#rUnmatchedBtn')) $('#rUnmatchedBtn').onclick = () => openUnmatchedBulletsModal();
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
  $('#addUser').onclick = () => openForm('新建用户', [F('username','账号'),F('password','初始密码','password'),F('name','姓名'),F('role','角色','select',['超级管理员','运营管理员','普通用户','仅查看'])], {}, async v => { await api('/api/action/createUser', 'POST', v); toast('用户已创建'); await reload(); });
  $('#changePwd').onclick = openChangePasswordModal;
  document.querySelectorAll('[data-toggle-user]').forEach(b => b.onclick = async () => { await api('/api/action/toggleUser', 'POST', { id: b.dataset.toggleUser }); await reload(); });
  document.querySelectorAll('[data-pwd-user]').forEach(b => b.onclick = () => openForm('重置密码', [F('password','新密码','password')], {}, async v => { await api('/api/action/resetUserPassword', 'POST', Object.assign({ id: b.dataset.pwdUser }, v)); toast('密码已重置'); }));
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
  const admin = ['平台超管', '超级管理员'].includes(myRole());
  const min = admin ? 12 : 6;

  const pwdPanel = '<div class="panel box"><h3>修改我的密码</h3>' +
    '<div class="tip">当前账号：' + esc(me.username || '') +
    (me.pwdAgeDays == null ? '（还没设置过自己的密码）' : '（距上次修改 ' + me.pwdAgeDays + ' 天）') + '</div>' +
    '<div class="field"><label>原密码</label><input id="spOld" type="password" autocomplete="current-password"></div>' +
    '<div class="field"><label>新密码</label><input id="spNew" type="password" autocomplete="new-password" placeholder="至少 ' + min + ' 位' + (admin ? '，三类字符' : '，可用数字') + '"></div>' +
    '<div class="field"><label>再输一次</label><input id="spNew2" type="password" autocomplete="new-password"></div>' +
    '<div style="margin-top:14px"><button class="btn primary" id="spSubmit">保存新密码</button></div>' +
    '<div class="tip">' + rulesText(min, admin) + ' 修改成功后其它设备会被强制退出登录。</div></div>';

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
  const ttsLocked = !!(CTX && CTX.ttsTenantKeyLocked);
  const dis = ttsLocked ? ' disabled' : '';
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
    '<button id="btnExport">导出全部数据</button><button id="btnImport">导入数据</button>' + (isPlatform() ? '<button id="btnReset">重置演示数据（平台超管）</button>' : '') +
    '</div><div class="tip">数据保存在服务端 SQLite（data/omnigrowth.db），按租户隔离。建议定期导出备份。导入会覆盖本企业全部业务数据，不会影响其他企业。</div>' +
    '<h3 style="margin-top:20px">服务状态</h3><div class="tip">版本 2.3.0 · 多租户直播语音版（共 22 个模块 / 40 个有效动作 / 1 条 WS 指令流）。已接云播控与浏览器播放器；GEO 与矩阵发布线已下线；上线前的证书、口令、字段加密状态请到「安全与上线检查」查看。</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>语音合成与音色复刻（TTS）</h3>' +
    (ttsLocked ? '<div class="tip" style="margin-bottom:12px">平台统一提供，已锁定：语音合成由平台统一提供并按合成字数扣算力分，本企业自配 Key 已停用（已保存的配置保留，平台开放后自动恢复）。</div>' : '<div class="tip" style="margin-bottom:12px">填好服务商与 Key 后：播报会从「文字稿」变成真实音频，音色克隆也会切换为真实复刻。同一个 Key 同时用于合成与复刻。</div>') +
    '<div class="form-grid">' +
    '<div class="field"><label>服务商</label><select id="ttsProvider"' + dis + '>' +
      [['','未配置（纯文本降级）'],['aliyun','阿里 DashScope · CosyVoice'],['volc','火山引擎 · 语音合成'],['openai','OpenAI 兼容接口'],['custom','自建 TTS 服务']]
        .map(function(o){ return '<option value="'+o[0]+'"'+((s.ttsProvider||'')===o[0]?' selected':'')+'>'+o[1]+'</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>系统音色合成模型 / AppID</label><input id="ttsModel" value="' + esc(s.ttsModel || '') + '" placeholder="cosyvoice-v3-flash / volc appid"' + dis + '></div>' +
    '<div class="field"><label>接口地址（可选）</label><input id="ttsBaseUrl" value="' + esc(s.ttsBaseUrl || '') + '" placeholder="留空用官方默认"' + dis + '></div>' +
    '<div class="field"><label>API Key</label><input id="ttsApiKey" type="password" value="' + esc(s.ttsApiKey ? '******' : '') + '" placeholder="留空则不修改"' + dis + '></div>' +
    '<div class="field"><label>默认音色</label><input id="ttsVoice" value="' + esc(s.ttsVoice || '') + '" placeholder="longxiaochun_v3 / alloy"' + dis + '></div>' +
    '<div class="field"><label>复刻目标模型（克隆合成同模型）</label><input id="voiceCloneTargetModel" value="' + esc(s.voiceCloneTargetModel || 'cosyvoice-v3.5-flash') + '" placeholder="cosyvoice-v3.5-flash（克隆走便宜模型）"' + dis + '></div>' +
    '</div><div style="margin-top:16px"><button class="btn primary" id="saveTts"' + dis + '>保存语音配置</button><button class="btn" id="testTts" style="margin-left:8px">测试合成</button></div>' +
    '<div class="tip" id="ttsStatus">当前生效来源：' + (ttsLocked ? '平台统一提供（已锁定，按合成字数扣算力分）' : (CTX && CTX.ttsSourceMode === 'tenant') ? '本企业自有配置' : (CTX && CTX.ttsSourceMode === 'platform') ? '平台托管算力池（本企业未填 Key 时自动兜底，按合成字数扣费）' : '未配置 —— 播控与话术照常可用') + '。接口地址留空用官方默认；火山填域名也会自动补全 /api/v1/tts。</div></div>' +
    '<div class="panel box" style="grid-column:1/-1"><h3>AI 引擎</h3>' +
    '<div class="form-grid">' +
    '<div class="field"><label>引擎模式</label><select id="aiProvider"><option value="local"' + ((s.aiProvider || 'local') === 'local' ? ' selected' : '') + '>本地模板引擎（免费，效果稳定）</option><option value="openai"' + (s.aiProvider === 'openai' ? ' selected' : '') + '>真实大模型（OpenAI 兼容接口）</option></select></div>' +
    '<div class="field"><label>接口地址</label><input id="aiBaseUrl" value="' + esc(s.aiBaseUrl || '') + '" placeholder="https://api.openai.com/v1"></div>' +
    '<div class="field"><label>模型名</label><input id="aiModel" value="' + esc(s.aiModel || '') + '" placeholder="gpt-4o-mini / deepseek-chat"></div>' +
    '<div class="field"><label>API Key</label><input id="aiApiKey" type="password" value="' + esc(s.aiApiKey ? '******' : '') + '" placeholder="留空则不修改"></div>' +
    '<div class="field"><label>平台托管共享算力池（租户未填 Key 时兜底）</label><select id="allowPlatformKeyPool"><option value="1"' + (s.allowPlatformKeyPool !== false ? ' selected' : '') + '>开启（推荐 · 开箱即用）</option><option value="0"' + (s.allowPlatformKeyPool === false ? ' selected' : '') + '>关闭（仅用本企业独立密钥）</option></select></div>' +
    '</div><div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" id="saveAI">保存 AI 配置</button><button class="btn" id="probeAI">零消耗链路探测</button><button class="btn" id="testAI">真实对话测试</button></div>' +
    '<div class="tip" id="aiStatus">当前：' + ((CTX && CTX.aiConfigured) ? '已接入真实大模型' : '本地模板引擎（未配置密钥）') +
    ((CTX && CTX.hostedAiAvailable) ? ' · 平台托管算力池可用' : '') +
    ((CTX && CTX.hostedTtsAvailable) ? ' · 平台托管语音池可用' : '') +
    '。点「零消耗链路探测」可不花 Token 确认余额/连通性/五档状态。</div></div>' +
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
  const btnReset = $('#btnReset');
  if (btnReset) btnReset.onclick = async () => {
    if (!confirm('确认重置为演示数据？当前企业数据将被覆盖。')) return;
    if (!confirm('再次确认：重置将覆盖当前企业全部业务数据且不可恢复，确定继续？')) return;
    await api('/api/action/resetDemo','POST',{}); toast('已重置'); await reload();
  };

  const saveTts = $('#saveTts');
  const ttsProvSel = $('#ttsProvider');
  if (ttsProvSel) {
    const TTS_EXAMPLES = {
      aliyun: { url: '留空用官方默认（dashscope.aliyuncs.com）', model: 'cosyvoice-v3-flash', voice: 'longxiaochun_v3' },
      volc: { url: '留空用官方默认；填域名会自动补全 /api/v1/tts', model: '火山 AppID（控制台应用 ID）', voice: 'BV001_streaming' },
      openai: { url: 'https://api.openai.com/v1（填到 /v1 即可）', model: 'tts-1', voice: 'alloy' },
      custom: { url: '自建服务完整地址，如 https://tts.example.com/synth', model: '（按自建服务约定）', voice: '（按自建服务约定）' },
      '': { url: '留空用官方默认', model: 'cosyvoice-v3-flash / volc appid', voice: 'longxiaochun_v3 / alloy' }
    };
    const applyTtsExamples = () => {
      const ex = TTS_EXAMPLES[ttsProvSel.value] || TTS_EXAMPLES[''];
      const u = $('#ttsBaseUrl'), m = $('#ttsModel'), v = $('#ttsVoice');
      if (u) u.placeholder = ex.url;
      if (m) m.placeholder = ex.model;
      if (v) v.placeholder = ex.voice;
    };
    ttsProvSel.onchange = applyTtsExamples;
    applyTtsExamples();
  }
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
      await api('/api/saveSettings', 'POST', { allowPlatformKeyPool: $('#allowPlatformKeyPool') ? ($('#allowPlatformKeyPool').value !== '0') : true });
      await api('/api/ai/config','POST',{
        aiProvider: $('#aiProvider').value, aiBaseUrl: $('#aiBaseUrl').value.trim(),
        aiModel: $('#aiModel').value.trim(), aiApiKey: $('#aiApiKey').value
      });
      toast('AI 配置已保存'); await reload();
    } catch (e) { toast(e.message); }
  };
  const probeAI = $('#probeAI');
  if (probeAI) probeAI.onclick = async () => {
    probeAI.disabled = true; probeAI.textContent = '探测中…';
    try {
      const r = await api('/api/ai/probe', 'POST', {});
      const stateCn = {
        ready: '🟢 已连通就绪', configured_unverified: '🟡 已填密钥但未核验',
        quota_exhausted: '🟠 密钥有效但额度不足', unreachable: '🔴 网关不可达或鉴权失败',
        unconfigured: '⚪ 未配置密钥（走本地兜底）'
      }[r.state] || r.state;
      $('#aiStatus').textContent = stateCn + '（来源：' + (r.sourceMode || 'local') + '）· ' + (r.message || '') + (r.ms ? ' · ' + r.ms + 'ms' : '');
    } catch (e) { $('#aiStatus').textContent = '探测失败：' + e.message; }
    probeAI.disabled = false; probeAI.textContent = '零消耗链路探测';
  };
  const testAI = $('#testAI');
  if (testAI) testAI.onclick = async () => {
    testAI.disabled = true; testAI.textContent = '测试中…';
    try {
      const r = await api('/api/ai/test','POST',{});
      $('#aiStatus').textContent = (r.ok ? '✅ ' : '⚠ ') + r.message + (r.ms ? '（' + r.ms + 'ms）' : '');
    } catch (e) { $('#aiStatus').textContent = '测试失败：' + e.message; }
    testAI.disabled = false; testAI.textContent = '真实对话测试';
  };
}

/* ---------------- 通知 ---------------- */
/* 平台公告的「已读」记在本地：公告是全局表，一个租户看到的内容与全员无关，
   没必要为每条公告给每个用户落一份已读记录（几千租户 × 几百公告会撑爆库）。 */
const ANN_READ_KEY = 'og_ann_read';
function annReadIds() {
  try { return JSON.parse(localStorage.getItem(ANN_READ_KEY) || '[]') || []; } catch (e) { return []; }
}
function annMarkRead(ids) {
  try {
    const merged = Array.from(new Set(annReadIds().concat(ids || []))).slice(-300);
    localStorage.setItem(ANN_READ_KEY, JSON.stringify(merged));
  } catch (e) { /* 隐私模式下 localStorage 可能不可用，忽略 */ }
}
function annUnread() {
  const read = annReadIds();
  return (DB.announcements || []).filter(a => !read.includes(a.id));
}
function showNotices() {
  const anns = (DB.announcements || []);
  const annHTML = anns.map(a => '<div style="padding:10px 0;border-bottom:1px solid var(--line)">' +
    '<span class="badge ' + (a.level === '紧急' ? 'danger' : (a.level === '重要' ? 'warn' : '')) + '">' + esc(a.level || '公告') + '</span> ' +
    '<b style="margin-left:6px">' + esc(a.title) + '</b>' +
    '<div class="muted" style="white-space:pre-wrap;margin-top:4px">' + esc(a.content) + '</div>' +
    '<div class="muted" style="font-size:11px;margin-top:4px">平台公告 · ' + esc(String(a.createdAt || '').replace('T', ' ').slice(0, 16)) + '</div></div>').join('');
  const list = (DB.notices||[]).map(n => '<div style="padding:10px 0;border-bottom:1px solid var(--line)"><b>' + esc(n.title) + '</b><div class="muted">' + esc(n.content) + '</div></div>').join('');
  const body = '<div>' + (annHTML ? '<h3 style="margin-top:0">平台公告</h3>' + annHTML : '') +
    (list ? '<h3 style="margin-top:16px">系统通知</h3>' + list : '') +
    (!annHTML && !list ? '<div class="empty">暂无通知</div>' : '') + '</div>';
  annMarkRead(anns.map(a => a.id));
  openModal('消息通知', body, [{ label:'全部已读', cls:'primary', run: async () => { await api('/api/action/readAllNotices','POST',{}); closeModal(); await reload(); toast('已全部标记已读'); } }, { label:'关闭', run: closeModal }]);
}

/* ---------------- PC 端：商品素材库 / 碎音频切片库 / 8模式开播任务与策略 / 合成音频工坊 / 场次复盘 ---------------- */
const PC_AUDIO_MODES = [
  ['0', '全自动 · 纯话术循环', '按预设分段顺序轮播，适合单人标准带货。'],
  ['1', '半自动 · 手动/智能插话', '优先人工插播，其余自动接管轮播。'],
  ['2', '人机互动 · 真人+AI接管', '检测到真人发言立即避让，停顿自动补位。'],
  ['3', '碎片化音频 · 静音切段防判重', '从主碎音频池随机抽段播放，有效规避录播判定。'],
  ['4', '双音频 · 主辅碎音频交替', '主音频池与辅助碎音频池按比例穿插。'],
  ['5', '全自由 · AI话术+碎音频混播', 'AI 实时改写防重与碎音频切片按比例随机融合。'],
  ['6', '半自由 · 实时AI改写提纯', '每句口播微调措辞，保持商品参数100%忠于素材。'],
  ['7', '碎音频二创 · 变速重组', '自动对碎音频微调语速与重组顺序生成防重流。'],
];

function productsHTML() {
  const list = DB.products || [];
  const kw = SEARCH.toLowerCase();
  const filtered = kw ? list.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : list;
  const rows = filtered.map(p => {
    const pts = Array.isArray(p.sellingPoints) ? p.sellingPoints.join('；') : '';
    return '<tr>' +
      '<td><b>' + esc(p.name) + '</b><div class="muted" style="font-size:11px">' + esc(p.category || '通用') + ' · 库存 ' + (p.stock || 0) + esc(p.unit || '件') + '</div></td>' +
      '<td><b>¥' + esc(p.price) + '</b>' + (p.originPrice > p.price ? ' <span class="muted" style="text-decoration:line-through;font-size:11px">¥' + esc(p.originPrice) + '</span>' : '') + '</td>' +
      '<td><span class="cell" title="' + esc(pts) + '">' + esc(cut(pts || '—', 52)) + '</span></td>' +
      '<td><span class="cell" title="' + esc(p.params || '') + '">' + esc(cut(p.params || '—', 36)) + '</span></td>' +
      '<td>' + badge(p.status || '在售') + '</td>' +
      '<td style="white-space:nowrap">' +
        '<button class="btn mini primary" data-pgen="' + esc(p.id) + '">✨ 生话术</button> ' +
        '<button class="btn mini" data-ptask="' + esc(p.id) + '">🚀 设为主推任务</button> ' +
        '<button class="btn mini" data-pedit="' + esc(p.id) + '">编辑</button> ' +
        '<button class="btn mini danger" data-pdel="' + esc(p.id) + '">删除</button>' +
      '</td></tr>';
  }).join('');
  return '<div class="page-head"><h1>商品素材库</h1><p>维护商品价格、核心卖点与参数规格；AI 改写、多品切品与弹幕问答将严格依据这里的内容回答</p></div>' +
    '<div class="toolbar">' +
      '<input class="search" id="listSearch" placeholder="搜索商品名、卖点、规格…" value="' + esc(SEARCH) + '">' +
      '<button class="btn primary" id="btnNewProd">+ 新增商品素材</button>' +
      '<button class="btn" id="btnParseProd">🔗 链接 / 口令抓卖点</button>' +
    '</div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>商品 / 分类 / 库存</th><th>直播价 / 原价</th><th>核心卖点</th><th>规格参数</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="6" class="empty">暂无商品素材，点击「+ 新增商品素材」创建</td></tr>') +
    '</tbody></table></div>';
}

function openProductModal(existing) {
  const p = existing || {};
  const isEdit = !!(existing && existing.id);
  const pts = Array.isArray(p.sellingPoints) ? p.sellingPoints.join('\n') : (p.sellingPoints || '');
  openModal(isEdit ? ('编辑商品 · ' + p.name) : '新增商品素材',
    '<div class="form-grid">' +
      '<div class="field"><label>商品名称 <i>*</i></label><input id="mpName" value="' + esc(p.name || '') + '" placeholder="如：冰丝UPF50+防晒衣"></div>' +
      '<div class="field"><label>分类 / 类目</label><input id="mpCat" value="' + esc(p.category || '通用') + '"></div>' +
      '<div class="field"><label>直播间价 (元)</label><input id="mpPrice" type="number" step="0.01" value="' + esc(p.price != null ? p.price : '') + '"></div>' +
      '<div class="field"><label>日常原价 (元)</label><input id="mpOrig" type="number" step="0.01" value="' + esc(p.originPrice != null ? p.originPrice : '') + '"></div>' +
      '<div class="field"><label>库存数量</label><input id="mpStock" type="number" value="' + esc(p.stock != null ? p.stock : 100) + '"></div>' +
      '<div class="field"><label>单位</label><input id="mpUnit" value="' + esc(p.unit || '件') + '"></div>' +
      '<div class="field"><label>上架状态</label><select id="mpStat">' + ['在售', '预售', '下架'].map(s => '<option' + ((p.status || '在售') === s ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></div>' +
      '<div class="field full"><label>核心卖点（每行一条或逗号分隔）</label><textarea id="mpPts" style="min-height:80px" placeholder="原纱防晒水洗不掉&#10;凉感冰丝透气不闷&#10;7天无理由包运费">' + esc(pts) + '</textarea></div>' +
      '<div class="field full"><label>规格参数（尺码/材质/适用人群等）</label><textarea id="mpParams" style="min-height:66px">' + esc(p.params || '') + '</textarea></div>' +
      '<div class="field full"><label>核销规则（团购/本地场景必填）</label><textarea id="mpRules" style="min-height:54px" placeholder="如：下单后生成核销码，30 天内有效">' + esc(p.rules || '') + '</textarea></div>' +
      '<div class="field full"><label>售后信息</label><textarea id="mpAfter" style="min-height:54px" placeholder="如：七天无理由，过期自动退">' + esc(p.afterSales || '') + '</textarea></div>' +
      '<div class="field full"><label>备注 / 售后与物流说明（用于 AI 弹幕答疑）</label><textarea id="mpNotes" style="min-height:60px">' + esc(p.notes || '') + '</textarea></div>' +
    '</div>',
    [
      { label: '取消', run: closeModal },
      { label: '保存商品', cls: 'primary', run: async () => {
        const name = ($('#mpName').value || '').trim();
        if (!name) return toast('请填写商品名称');
        try {
          await api('/api/action/saveProduct', 'POST', {
            ...(isEdit ? { id: existing.id } : {}),
            name,
            category: $('#mpCat').value.trim() || '通用',
            price: Number($('#mpPrice').value) || 0,
            originPrice: Number($('#mpOrig').value) || 0,
            stock: Number($('#mpStock').value) || 0,
            unit: $('#mpUnit').value.trim() || '件',
            status: $('#mpStat').value,
            sellingPoints: $('#mpPts').value,
            params: $('#mpParams').value.trim(),
            rules: $('#mpRules').value.trim(),
            afterSales: $('#mpAfter').value.trim(),
            notes: $('#mpNotes').value.trim(),
          });
          toast(existing ? '商品已更新' : '商品已入库');
          closeModal(); await reload();
        } catch (e) { toast(e.message); }
      } }
    ]
  );
}

function bindProducts() {
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos, pos); } };
  if ($('#btnNewProd')) $('#btnNewProd').onclick = () => openProductModal(null);
  if ($('#btnParseProd')) $('#btnParseProd').onclick = () => {
    openModal('粘贴电商商品链接或口令（自动抓取名称、价格与卖点）',
      '<div class="field full"><label>商品口令 / 团购链接 / 详情文案</label>' +
      '<textarea id="parseProdRaw" style="width:100%;min-height:110px" placeholder="粘贴抖音口令、淘宝/美团链接文本或商品卖点…"></textarea></div>',
      [
        { label: '取消', run: closeModal },
        { label: '✨ 提取并预览', cls: 'primary', run: async () => {
          const raw = ($('#parseProdRaw') && $('#parseProdRaw').value.trim()) || '';
          if (!raw) return toast('请粘贴商品链接或口令');
          try {
            const r = await api('/api/action/parseProductLink', 'POST', { raw });
            closeModal();
            openProductModal(r.product || {});
            toast(r.aiUsed ? 'AI 智能提取商品卖点成功，请核对后保存' : '已提取商品信息，请核对后保存');
          } catch (e) { toast(e.message); }
        } }
      ]
    );
  };
  document.querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => {
    const p = (DB.products || []).find(x => x.id === b.dataset.pedit);
    if (p) openProductModal(p);
  });
  document.querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除该商品素材？')) return;
    await api('/api/products/' + encodeURIComponent(b.dataset.pdel), 'DELETE');
    toast('已删除'); await reload();
  });
  document.querySelectorAll('[data-pgen]').forEach(b => b.onclick = async () => {
    const p = (DB.products || []).find(x => x.id === b.dataset.pgen);
    if (!p) return;
    b.disabled = true; b.textContent = '生成中…';
    try {
      const r = await api('/api/action/generateScriptPro', 'POST', {
        taskId: LIVE_ID || '',
        productId: p.id, product: p.name, scene: '带货直播', industry: '通用电商', count: 2,
      });
      if (r && r.item) SCRIPT_SEL_ID = r.item.id;
      toast('✨ 已生成带货话术并入库');
      await reload();
      navigate('scripts');
    } catch (e) { toast(e.message); b.disabled = false; b.textContent = '✨ 生话术'; }
  });
  document.querySelectorAll('[data-ptask]').forEach(b => b.onclick = () => {
    const p = (DB.products || []).find(x => x.id === b.dataset.ptask);
    if (!p) return;
    openFullTaskModal({ name: p.name + ' · 直播', productId: p.id, productQueue: [p.id] });
  });
}

let PC_FRAG_LIST = null;
function fragmentsHTML() {
  const pools = PC_FRAG_LIST || DB.audioFragments || [];
  const roleMap = { host: '主碎音频', aux: '辅助碎音频', remix: '二创混音' };
  const cards = pools.map(pl => {
    const firstSlice = (pl.slices || [])[0];
    return '<div class="panel box" style="display:flex;flex-direction:column;gap:8px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">' +
        '<b>' + esc(pl.name || '未命名碎音频池') + '</b>' +
        '<span class="badge ok">' + esc(roleMap[pl.role] || '碎音频') + '</span>' +
      '</div>' +
      '<div class="muted" style="font-size:12px">源文件：' + esc(pl.sourceName || '—') + ' · 共 <b>' + (Number(pl.count) || (pl.slices || []).length) + '</b> 段 · 总长 <b>' + Math.round(Number(pl.totalSec) || 0) + 's</b></div>' +
      (firstSlice && firstSlice.url
        ? '<div><div class="muted" style="font-size:11px;margin-bottom:4px">首片试听（' + esc(firstSlice.name || '片段1') + ' · ' + Number(firstSlice.durSec || 0).toFixed(1) + 's）：</div><audio controls preload="none" src="' + esc(firstSlice.url) + '" style="width:100%;height:34px"></audio></div>'
        : '<div class="muted" style="font-size:11px">切片文件就绪，刷新即可试听</div>') +
      '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:auto">' +
        '<button class="btn mini primary" data-fremix="' + esc(pl.id) + '">✨ 一键二创混音</button>' +
        '<button class="btn mini danger" data-fdel="' + esc(pl.id) + '">删除</button>' +
      '</div>' +
    '</div>';
  }).join('');

  return '<div class="page-head"><h1>碎音频切片与二创库</h1><p>上传任意长录音自动按静音断点切为 4–45s 碎片，绑定任务后支持碎片化防判重与双轨二创混音</p></div>' +
    '<div class="panel box" style="margin-bottom:16px">' +
      '<h3>上传长录音并智能切片</h3>' +
      '<div class="form-grid">' +
        '<div class="field"><label>音频池名称</label><input id="pcFragName" placeholder="如：王牌主播晚场干声"></div>' +
        '<div class="field"><label>用途角色</label><select id="pcFragRole"><option value="host">主碎音频（AI 主播间隙插播）</option><option value="aux">辅助碎音频（双轨交替防重）</option></select></div>' +
        '<div class="field"><label>目标每片时长 (秒)</label><input id="pcFragSec" type="number" min="4" max="45" value="12"></div>' +
        '<div class="field" style="display:flex;align-items:flex-end"><button class="btn primary" id="pcFragPickBtn" type="button">📁 选择音频自动转码切片</button><input type="file" id="pcFragFile" accept="audio/*" style="display:none"></div>' +
      '</div>' +
      '<div class="tip" id="pcFragStatus" style="margin-top:8px">支持 MP3/WAV/M4A/WEBM，浏览器端自动转为 16kHz 单声道 WAV 后由服务端静音切片。</div>' +
    '</div>' +
    '<div class="voice-grid">' +
      (cards || '<div class="panel box empty" style="grid-column:1/-1">暂无碎音频池，上传一段录音即可自动生成碎片池</div>') +
    '</div>';
}

function bindFragments() {
  api('/api/live/fragments').then(d => {
    const items = (d && d.items) || [];
    const hadUrls = PC_FRAG_LIST && PC_FRAG_LIST.length === items.length;
    PC_FRAG_LIST = items;
    if (!hadUrls && items.length && CURRENT === 'fragments') render();
  }).catch(() => {});

  if ($('#pcFragPickBtn')) $('#pcFragPickBtn').onclick = () => $('#pcFragFile').click();
  if ($('#pcFragFile')) $('#pcFragFile').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const btn = $('#pcFragPickBtn');
    const st = $('#pcFragStatus');
    btn.disabled = true; btn.textContent = '转码切片中…';
    if (st) st.textContent = '正在解码音频并智能识别静音停顿断点…';
    try {
      const wav = window.LiveAudioTools
        ? await window.LiveAudioTools.fileToWavBase64(f, 16000)
        : await new Promise((resolve, reject) => {
            const rd = new FileReader();
            rd.onload = () => resolve({ base64: String(rd.result || '').split(',')[1] || '', filename: f.name });
            rd.onerror = () => reject(new Error('文件读取失败'));
            rd.readAsDataURL(f);
          });
      const r = await api('/api/live/fragments/upload', 'POST', {
        name: ($('#pcFragName').value || '').trim() || f.name.replace(/\.[^.]+$/, ''),
        role: $('#pcFragRole').value,
        chunkSec: Number($('#pcFragSec').value) || 12,
        filename: wav.filename || f.name,
        dataBase64: wav.base64,
      });
      toast('切片完成：共 ' + (r && r.item ? r.item.count : 0) + ' 段');
      PC_FRAG_LIST = null;
      await reload();
    } catch (err) {
      toast('切片失败：' + (err.message || err));
      if (st) st.textContent = '失败：' + (err.message || err);
      btn.disabled = false; btn.textContent = '📁 选择音频自动转码切片';
    }
  };
  document.querySelectorAll('[data-fremix]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = '混音中…';
    try {
      const r = await api('/api/live/fragments/remix', 'POST', { poolId: b.dataset.fremix });
      toast('二创混音完成（' + (r && r.item ? r.item.count : 0) + ' 段）');
      PC_FRAG_LIST = null;
      await reload();
    } catch (e) { toast(e.message); b.disabled = false; b.textContent = '✨ 一键二创混音'; }
  });
  document.querySelectorAll('[data-fdel]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除该碎音频池？')) return;
    await api('/api/live/fragments/delete', 'POST', { id: b.dataset.fdel });
    PC_FRAG_LIST = null;
    toast('已删除'); await reload();
  });
}

function tasksHTML() {
  const list = DB.liveTasks || [];
  const kw = SEARCH.toLowerCase();
  const filtered = kw ? list.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : list;
  const prodName = (id) => {
    const p = (DB.products || []).find(x => x.id === id);
    return p ? p.name : '';
  };
  const modeLabel = (m) => {
    const hit = PC_AUDIO_MODES.find(x => x[0] === String(m || '0'));
    return hit ? hit[1] : ('模式 ' + (m || '0'));
  };
  const rows = filtered.map(t => {
    const a = t.audio || {};
    const q = Array.isArray(t.productQueue) ? t.productQueue.length : 0;
    const slots = Array.isArray(t.timeSlots) ? t.timeSlots.length : 0;
    const sched = (t.schedule && t.schedule.enabled) ? ('定时 ' + (t.schedule.dailyStart || t.schedule.onceStartAt || '开启')) : '手动';
    const actProd = prodName(t.activeProductId || t.productId) || '未指定';
    return '<tr>' +
      '<td><b>' + esc(t.name) + '</b> <span class="badge">' + esc(t.liveType || '带货') + (t.liveType ? '' : '（默认）') + '</span><div class="muted" style="font-size:11px">' + esc(modeLabel(a.mode)) + (slots ? (' · ' + slots + '时段策略') : '') + '</div></td>' +
      '<td>' + badge(t.platform || '抖音') + '<div class="muted" style="font-size:11px">' + esc((t.language || '中文') + '/' + (t.dialect || '普通话')) + '</div></td>' +
      '<td>' + esc(actProd) + (q > 1 ? ' <span class="badge">队列 ' + q + ' 品</span>' : '') + '</td>' +
      '<td><span class="badge">' + esc(sched) + '</span></td>' +
      '<td>' + badge(t.status || '未开播') + '</td>' +
      '<td style="white-space:nowrap">' +
        (t.status === '直播中'
          ? '<button class="btn mini danger" data-tstop="' + esc(t.id) + '">⏹ 关播</button> '
          : '<button class="btn mini primary" data-tstart="' + esc(t.id) + '">▶ 开播</button> ') +
        '<button class="btn mini" data-tconsole="' + esc(t.id) + '">播控台</button> ' +
        '<button class="btn mini" data-tedit="' + esc(t.id) + '">全功能编辑</button> ' +
        '<button class="btn mini danger" data-tdel="' + esc(t.id) + '">删除</button>' +
      '</td></tr>';
  }).join('');

  return '<div class="page-head"><h1>开播任务与策略中心</h1><p>完整支持 8 大播控模式、主助播轮换、碎音频池绑定、多音字测试、多品队列切品、分时段策略与定时自动开播/关播</p></div>' +
    '<div class="toolbar">' +
      '<input class="search" id="listSearch" placeholder="搜索任务名、平台、商品…" value="' + esc(SEARCH) + '">' +
      '<button class="btn primary" id="btnTaskNew">+ 新建全功能开播任务</button>' +
    '</div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>任务 / 播控模式</th><th>平台 / 语种</th><th>主推商品 / 多品队列</th><th>自动排班</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="6" class="empty">暂无开播任务，点击「+ 新建全功能开播任务」创建</td></tr>') +
    '</tbody></table></div>';
}

function openFullTaskModal(existing) {
  const t = existing || {};
  const isEdit = !!(existing && existing.id);
  const a = t.audio || {};
  const vc = t.voice || {};
  const tt = t.tellTime || {};
  const ins = t.insert || {};
  const sch = t.schedule || {};
  const voices = DB.voiceClones || [];
  const prods = (DB.products || []).filter(x => x.status !== '下架');
  const scripts = DB.scripts || [];
  const frags = DB.audioFragments || [];
  const partnersSet = new Set(Array.isArray(vc.partners) ? vc.partners : []);
  const queueSet = new Set(Array.isArray(t.productQueue) ? t.productQueue : (t.productId ? [t.productId] : []));
  const curMode = String(a.mode != null ? a.mode : '5');
  const streamText = Array.isArray(t.stream) && t.stream.length
    ? t.stream.map(s => (s.name ? '【' + s.name + '】' : '') + (s.text || '')).join('\n')
    : '';
  const slotsJson = Array.isArray(t.timeSlots) && t.timeSlots.length ? JSON.stringify(t.timeSlots, null, 2) : '';

  const modeRadios = PC_AUDIO_MODES.map(m =>
    '<label style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--line);border-radius:8px;cursor:pointer;background:' + (curMode === m[0] ? '#eef4ff' : '#fff') + '">' +
      '<input type="radio" name="ftMode" value="' + m[0] + '"' + (curMode === m[0] ? ' checked' : '') + ' style="margin-top:3px">' +
      '<div><b style="font-size:12.5px">' + esc(m[1]) + '</b><div class="muted" style="font-size:11px">' + esc(m[2]) + '</div></div>' +
    '</label>'
  ).join('');

  const partnerBoxes = voices.map(v =>
    '<label style="display:inline-flex;align-items:center;gap:4px;margin:2px 8px 2px 0;font-size:12px">' +
      '<input type="checkbox" class="ftPartnerChk" value="' + esc(v.id) + '"' + (partnersSet.has(v.id) ? ' checked' : '') + '> ' + esc(v.name) + '（' + esc(v.role || '通用') + '）' +
    '</label>'
  ).join('') || '<span class="muted">暂无音色</span>';

  const queueBoxes = prods.map(p =>
    '<label style="display:inline-flex;align-items:center;gap:4px;margin:2px 8px 2px 0;font-size:12px">' +
      '<input type="checkbox" class="ftQueueChk" value="' + esc(p.id) + '"' + (queueSet.has(p.id) ? ' checked' : '') + '> ' + esc(p.name) + '（¥' + esc(p.price) + '）' +
    '</label>'
  ).join('') || '<span class="muted">暂无商品，可先去「商品素材库」建品</span>';

  openModal(isEdit ? ('全功能编辑 · ' + t.name) : '新建全功能开播任务',
    '<div class="form-grid">' +
      '<div class="field"><label>任务名称</label><input id="ftName" value="' + esc(t.name || '') + '" placeholder="如：晚场防晒专场"></div>' +
      '<div class="field"><label>平台</label><select id="ftPlat">' + ['抖音','快手','视频号','淘宝直播','拼多多','京东','小红书','美团','B站'].map(o => '<option' + ((t.platform || '抖音') === o ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>直播类型</label><select id="ftLiveType">' + ['带货','团购','普通'].map(o => '<option' + ((t.liveType || '带货') === o ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></div>' +
      '<div class="field" id="ftMechWrap"><label>价格机制</label><input id="ftPriceMech" value="' + esc(t.priceMechanism || '') + '" placeholder="如：买一送一 / 第二件半价"></div>' +
      '<div class="field" id="ftCartWrap"><label>小黄车链接</label><input id="ftCartLink" value="' + esc(t.cartLink || '') + '" placeholder="粘贴商品链接（选填）"></div>' +
      '<div class="field" id="ftGbCouponWrap"><label>券核销说明</label><input id="ftGbCoupon" value="' + esc((t.groupBuy && t.groupBuy.couponNote) || '') + '" placeholder="如：下单后凭核销码到店使用"></div>' +
      '<div class="field" id="ftGbAddrWrap"><label>门店地址</label><input id="ftGbAddr" value="' + esc((t.groupBuy && t.groupBuy.storeAddress) || '') + '" placeholder="如：成都市春熙路 88 号 2 楼"></div>' +
      '<div class="field" id="ftGbHoursWrap"><label>营业时间</label><input id="ftGbHours" value="' + esc((t.groupBuy && t.groupBuy.businessHours) || '') + '" placeholder="如：每天 10:00–22:00"></div>' +
      '<div class="field"><label>直播间地址（选填）</label><input id="ftUrl" value="' + esc(t.liveUrl || '') + '"></div>' +
      '<div class="field"><label>房间号（选填）</label><input id="ftRoom" value="' + esc(t.roomId || '') + '"></div>' +
      '<div class="field"><label>语言</label><select id="ftLang">' + ['中文','英语','日语','韩语','泰语','越南语','马来语','印尼语','西班牙语','俄语','法语','德语'].map(o => '<option' + ((t.language || '中文') === o ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>方言</label><select id="ftDial">' + ['普通话','广东','四川','河南','湖南','湖北','江西','山东','山西','陕西','甘肃','贵州','云南','宁夏','天津','闽南','上海'].map(o => '<option' + ((t.dialect || '普通话') === o ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></div>' +
      '<div class="field full"><label>1. 音频播放模式（0–7 全部引擎模式）</label><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">' + modeRadios + '</div></div>' +
      '<div class="field"><label>主播音色</label><select id="ftAnchor"><option value="">默认系统音色</option>' + voices.map(v => '<option value="' + esc(v.id) + '"' + (vc.anchor === v.id ? ' selected' : '') + '>' + esc(v.name) + '（' + esc(v.dialect || '普通话') + '）</option>').join('') + '</select></div>' +
      '<div class="field"><label>助播轮换间隔 (分钟)</label><input id="ftRotMin" type="number" min="1" value="' + esc(vc.rotateMinutes || 15) + '"></div>' +
      '<div class="field full"><label>助播轮换音色池（可多选，循环段自动按时轮换）</label><div>' + partnerBoxes + '</div></div>' +
      '<div class="field"><label>主碎音频池</label><select id="ftHostPool"><option value="">— 未绑定 —</option>' + frags.map(f => '<option value="' + esc(f.id) + '"' + (a.hostPoolId === f.id ? ' selected' : '') + '>' + esc(f.name) + '（' + (f.count || 0) + '片）</option>').join('') + '</select></div>' +
      '<div class="field"><label>辅助 / 二创音频池</label><select id="ftAuxPool"><option value="">— 未绑定 —</option>' + frags.map(f => '<option value="' + esc(f.id) + '"' + ((a.auxPoolId === f.id || a.remixPoolId === f.id) ? ' selected' : '') + '>' + esc(f.name) + '（' + (f.count || 0) + '片）</option>').join('') + '</select></div>' +
      '<div class="field"><label>主音频占比 (%)</label><input id="ftRatio" type="number" min="10" max="100" value="' + esc(a.hostRatio || 30) + '"></div>' +
      '<div class="field"><label>主机停顿 / 辅助间隔 (秒)</label><div style="display:flex;gap:6px"><input id="ftHostGap" type="number" value="' + esc(a.hostGapSec != null ? a.hostGapSec : 3) + '" title="主机句间停顿"><input id="ftAuxGap" type="number" value="' + esc(a.auxGapSec != null ? a.auxGapSec : 12) + '" title="辅助音频插播间隔"></div></div>' +
      '<div class="field" id="ftProdWrap"><label>主推商品（当前默认）</label><select id="ftProd"><option value="">— 自动匹配在售商品 —</option>' + prods.map(p => '<option value="' + esc(p.id) + '"' + (t.productId === p.id ? ' selected' : '') + '>' + esc(p.name) + '（¥' + esc(p.price) + '）</option>').join('') + '</select></div>' +
      '<div class="field"><label>冷场插话间隔(秒) / 每小时上限</label><div style="display:flex;gap:6px"><input id="ftIdle" type="number" value="' + esc(ins.idleSeconds || 90) + '"><input id="ftMaxIns" type="number" value="' + esc(ins.maxPerHour || 15) + '"></div></div>' +
      '<div class="field full" id="ftQueueWrap"><label>2. 多品循环播队列（按勾选顺序自动切品带入 AI 问答事实依据）</label><div>' + queueBoxes + '</div></div>' +
      '<div class="field"><label>整点/周期报时</label><select id="ftTellStyle"><option value="完整"' + ((tt.enabled !== false && (tt.style || '完整') === '完整') ? ' selected' : '') + '>开启 · 完整报时</option><option value="简洁"' + ((tt.enabled !== false && tt.style === '简洁') ? ' selected' : '') + '>开启 · 简洁报时</option><option value="关闭"' + (tt.enabled === false ? ' selected' : '') + '>关闭报时</option></select></div>' +
      '<div class="field"><label>夜间免打扰起止 (HH:MM)</label><div style="display:flex;gap:6px"><input id="ftQStart" value="' + esc(tt.quietStart || '23:00') + '"><input id="ftQEnd" value="' + esc(tt.quietEnd || '08:00') + '"></div></div>' +
      '<div class="field full"><label>多音字纠偏（格式：重=chong2, 行=hang2）</label><div style="display:flex;gap:8px"><input id="ftPoly" style="flex:1" value="' + esc(a.polyphoneRules || '') + '" placeholder="重=chong2, 折=zhe2"><button class="btn mini" type="button" id="ftTestPoly">🔊 测试纠偏朗读</button></div></div>' +
      '<div class="field full"><label>3. 定时自动开播 / 关播排班</label>' +
        '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:#fafcff">' +
          '<label style="display:inline-flex;align-items:center;gap:5px"><input type="checkbox" id="ftSchedOn"' + (sch.enabled ? ' checked' : '') + '> <b>启用自动排班</b></label>' +
          '<span class="muted" style="font-size:12px">每日开播</span><input id="ftDailyStart" style="width:86px" placeholder="09:00" value="' + esc(sch.dailyStart || '') + '">' +
          '<span class="muted" style="font-size:12px">每日关播</span><input id="ftDailyStop" style="width:86px" placeholder="23:00" value="' + esc(sch.dailyStop || '') + '">' +
          '<span class="muted" style="font-size:12px">单次预约开播</span><input id="ftOnceStart" style="width:165px" placeholder="2026-12-02 19:30" value="' + esc(sch.onceStartAt || '') + '">' +
          '<label style="display:inline-flex;align-items:center;gap:5px;margin-left:8px"><input type="checkbox" id="ftSemiAuto"' + (t.semiAutoReply ? ' checked' : '') + '> <b>弹幕半自动拦截（人工点一下再播）</b></label>' +
        '</div>' +
      '</div>' +
      '<div class="field full"><label>4. 分时段策略 (早/中/晚自动切话术+商品 JSON，选填)</label>' +
        '<div style="display:flex;gap:6px;margin-bottom:6px"><button class="btn mini" type="button" id="ftFillSlotsTpl">填入早中晚模板</button></div>' +
        '<textarea id="ftSlots" style="min-height:74px;font-family:monospace;font-size:12px" placeholder=\'[{"id":"morning","name":"早场引流","start":"08:00","end":"12:00","scriptId":"","productId":""}]\'>' + esc(slotsJson) + '</textarea>' +
      '</div>' +
      '<div class="field full"><label>AI 人设 / 自由发挥指令</label><textarea id="ftPrompt" style="min-height:58px">' + esc(t.customerPrompt || '') + '</textarea></div>' +
      '<div class="field full"><label>从话术库快速载入</label><select id="ftScriptPick"><option value="">— 手动编辑下方文案 —</option>' + scripts.map(s => '<option value="' + esc(s.id) + '"' + (t.scriptId === s.id ? ' selected' : '') + '>' + esc(s.scene) + ' · ' + esc(s.product || cut(s.content, 24)) + '</option>').join('') + '</select></div>' +
      '<div class="field full"><label>口播话术分段文案（【段落名】自动分段，留空且已选商品时自动生成）</label><textarea id="ftStream" style="min-height:110px">' + esc(streamText) + '</textarea></div>' +
    '</div>',
    [
      { label: '取消', run: closeModal },
      { label: isEdit ? '保存配置' : '创建任务', cls: 'primary', run: async () => {
        const modeEl = document.querySelector('input[name="ftMode"]:checked');
        const pickedMode = modeEl ? modeEl.value : '5';
        const partners = Array.from(document.querySelectorAll('.ftPartnerChk:checked')).map(x => x.value);
        const queue = Array.from(document.querySelectorAll('.ftQueueChk:checked')).map(x => x.value);
        let parsedSlots = [];
        const rawSlots = ($('#ftSlots').value || '').trim();
        if (rawSlots) {
          try { parsedSlots = JSON.parse(rawSlots); } catch (e) { return toast('分时段策略 JSON 格式有误'); }
        }
        const tellVal = $('#ftTellStyle').value;
        const auxId = $('#ftAuxPool').value;
        const payload = {
          ...(isEdit ? { id: t.id } : {}),
          name: $('#ftName').value.trim() || '未命名开播任务',
          platform: $('#ftPlat').value,
          liveType: $('#ftLiveType') ? $('#ftLiveType').value : '带货',
          priceMechanism: $('#ftPriceMech') ? $('#ftPriceMech').value.trim() : '',
          cartLink: $('#ftCartLink') ? $('#ftCartLink').value.trim() : '',
          groupBuy: {
            couponNote: $('#ftGbCoupon') ? $('#ftGbCoupon').value.trim() : '',
            storeAddress: $('#ftGbAddr') ? $('#ftGbAddr').value.trim() : '',
            businessHours: $('#ftGbHours') ? $('#ftGbHours').value.trim() : '',
          },
          liveUrl: $('#ftUrl').value.trim(),
          roomId: $('#ftRoom').value.trim(),
          language: $('#ftLang').value,
          dialect: $('#ftDial').value,
          productId: $('#ftProd').value || queue[0] || '',
          productQueue: queue,
          semiAutoReply: !!($('#ftSemiAuto') && $('#ftSemiAuto').checked),
          timeSlots: Array.isArray(parsedSlots) ? parsedSlots : [],
          customerPrompt: $('#ftPrompt').value.trim(),
          scriptId: $('#ftScriptPick').value || '',
          voice: {
            anchor: $('#ftAnchor').value,
            partners,
            rotateMinutes: Number($('#ftRotMin').value) || 15,
          },
          audio: {
            mode: pickedMode,
            hostRatio: Number($('#ftRatio').value) || 30,
            hostGapSec: Number($('#ftHostGap').value) || 3,
            auxGapSec: Number($('#ftAuxGap').value) || 12,
            hostPoolId: $('#ftHostPool').value,
            auxPoolId: pickedMode === '7' ? '' : auxId,
            remixPoolId: pickedMode === '7' ? auxId : '',
            polyphoneRules: $('#ftPoly').value.trim(),
          },
          tellTime: {
            enabled: tellVal !== '关闭',
            style: tellVal === '关闭' ? '完整' : tellVal,
            quietStart: $('#ftQStart').value.trim() || '23:00',
            quietEnd: $('#ftQEnd').value.trim() || '08:00',
            withOnline: true,
          },
          insert: {
            enabled: true,
            idleSeconds: Number($('#ftIdle').value) || 90,
            maxPerHour: Number($('#ftMaxIns').value) || 15,
          },
          schedule: {
            enabled: !!$('#ftSchedOn').checked,
            dailyStart: $('#ftDailyStart').value.trim(),
            dailyStop: $('#ftDailyStop').value.trim(),
            onceStartAt: $('#ftOnceStart').value.trim(),
          },
        };
        const stTxt = $('#ftStream').value.trim();
        if (stTxt) {
          payload.streamText = stTxt;
          delete payload.scriptId;
        }
        try {
          const act = (isEdit && t.status === '直播中') ? 'saveTaskAdvanced' : 'saveLiveTask';
          const r = await api('/api/action/' + act, 'POST', payload);
          if (r && r.item) LIVE_ID = r.item.id;
          closeModal();
          toast(r.msg || (isEdit ? '任务配置已更新' : '开播任务已创建'));
          await reload();
        } catch (e) { toast(e.message); }
      } }
    ]
  );

  const pick = $('#ftScriptPick');
  if (pick) pick.onchange = () => {
    const sc = scripts.find(s => s.id === pick.value);
    if (sc) $('#ftStream').value = sc.content || '';
  };
  // 直播类型联动：带货→价格机制/小黄车；团购→券核销/门店/营业时间；普通→隐藏商品字段
  const ftTypeSync = () => {
    const lt = $('#ftLiveType') ? $('#ftLiveType').value : '带货';
    const show = (id, on) => { const el = $(id); if (el) el.style.display = on ? '' : 'none'; };
    show('#ftMechWrap', lt === '带货'); show('#ftCartWrap', lt === '带货');
    show('#ftGbCouponWrap', lt === '团购'); show('#ftGbAddrWrap', lt === '团购'); show('#ftGbHoursWrap', lt === '团购');
    show('#ftProdWrap', lt !== '普通'); show('#ftQueueWrap', lt !== '普通');
  };
  if ($('#ftLiveType')) $('#ftLiveType').onchange = ftTypeSync;
  ftTypeSync();
  if ($('#ftFillSlotsTpl')) $('#ftFillSlotsTpl').onclick = () => {
    const scId0 = (scripts[0] && scripts[0].id) || '';
    const pId0 = (prods[0] && prods[0].id) || '';
    $('#ftSlots').value = JSON.stringify([
      { id: 'morning', name: '早场暖场', start: '08:00', end: '12:00', scriptId: scId0, productId: pId0 },
      { id: 'noon', name: '午间促单', start: '12:00', end: '18:00', scriptId: scId0, productId: pId0 },
      { id: 'evening', name: '晚间冲刺', start: '18:00', end: '23:30', scriptId: scId0, productId: pId0 },
    ], null, 2);
  };
  if ($('#ftTestPoly')) $('#ftTestPoly').onclick = () => {
    const rules = $('#ftPoly').value.trim() || '重=chong2, 行=hang2';
    playVoiceAudition($('#ftAnchor').value, '多音字测试：银行门口重播一遍打折优惠。规则：' + rules, '');
  };
}

function bindTasks() {
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos, pos); } };
  if ($('#btnTaskNew')) $('#btnTaskNew').onclick = () => openFullTaskModal(null);
  document.querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => {
    const t = (DB.liveTasks || []).find(x => x.id === b.dataset.tedit);
    if (t) openFullTaskModal(t);
  });
  document.querySelectorAll('[data-tconsole]').forEach(b => b.onclick = () => {
    LIVE_ID = b.dataset.tconsole;
    navigate('console');
  });
  document.querySelectorAll('[data-tstart]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/action/startLiveTask', 'POST', { id: b.dataset.tstart }); toast(r.msg || '已开播'); await reload(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-tstop]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/action/stopLiveTask', 'POST', { id: b.dataset.tstop }); toast(r.msg || '已关播'); await reload(); }
    catch (e) { toast(e.message); }
  });
  document.querySelectorAll('[data-tdel]').forEach(b => b.onclick = async () => {
    if (!confirm('确认删除该开播任务？')) return;
    await api('/api/liveTasks/' + encodeURIComponent(b.dataset.tdel), 'DELETE');
    toast('已删除'); await reload();
  });
}

function syntheticHTML() {
  const rows = DB.syntheticLedgers || [];
  const voices = DB.voiceClones || [];
  const scripts = DB.scripts || [];
  const ttsOk = !!(CTX && CTX.ttsConfigured);
  const trRows = rows.map(r => {
    const dlUrl = r.url ? (r.url + '&download=1&name=' + encodeURIComponent((r.title || 'audio') + '.mp3')) : '';
    const stText = r.status === '未配置TTS' ? '无音频' : r.status;
    const playCell = r.url
      ? '<div style="display:flex;align-items:center;gap:6px"><audio controls preload="none" src="' + esc(r.url) + '" style="height:30px;max-width:210px"></audio><a class="btn mini primary" href="' + esc(dlUrl) + '" target="_blank" rel="noopener">⬇ 下载</a></div>'
      : '<span class="muted" style="font-size:12px">无文件</span>';
    return '<tr>' +
      '<td><b>' + esc(r.title) + '</b><div class="muted" style="font-size:11px">' + esc(r.provider || '本地记录') + (r.parts ? (' · ' + r.parts + '段') : '') + '</div></td>' +
      '<td><span class="cell" title="' + esc(r.script || '') + '">' + esc(cut(r.script || '—', 32)) + '</span></td>' +
      '<td>' + Number(r.chars || 0) + ' 字</td>' +
      '<td>' + esc(r.duration || '—') + '</td>' +
      '<td>' + badge(stText) + '</td>' +
      '<td>' + playCell + '</td>' +
      '<td class="mono">' + esc(String(r.createdAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
    '</tr>';
  }).join('');

  return '<div class="page-head"><h1>合成音频工坊</h1><p>调用云端 TTS 实时合成长篇口播成品，生成可在线试听与下载的 MP3/WAV 文件，按实际计费字符扣减「合成字数」</p></div>' +
    (!ttsOk ? '<div class="trial-bar" style="margin-bottom:14px">语音合成暂时不可用，当前无法生成音频文件，请稍后再试。</div>' : '') +
    '<div class="panel box" style="margin-bottom:16px">' +
      '<h3>新建语音合成任务</h3>' +
      '<div class="form-grid">' +
        '<div class="field"><label>音频标题</label><input id="synTitle" placeholder="如：冬季防晒霜开场完整配音"></div>' +
        '<div class="field"><label>载入已有话术（选填）</label><select id="synScript"><option value="">— 手动输入下方口播文案 —</option>' + scripts.map(s => '<option value="' + esc(s.id) + '">' + esc(s.scene) + ' · ' + esc(s.product || cut(s.content, 20)) + '</option>').join('') + '</select></div>' +
        '<div class="field"><label>目标音色</label><select id="synVoice"><option value="">默认系统音色</option>' + voices.map(v => '<option value="' + esc(v.id) + '">' + esc(v.name) + '（' + esc(v.dialect || '普通话') + '）</option>').join('') + '</select></div>' +
        '<div class="field"><label>语速 / 多音字纠偏</label><div style="display:flex;gap:6px"><input id="synSpeed" type="number" step="0.1" min="0.5" max="2" value="1.0" style="width:90px"><input id="synPoly" style="flex:1" placeholder="重=chong2, 折=zhe2"></div></div>' +
        '<div class="field full"><label>合成文案内容</label><textarea id="synText" style="min-height:110px" placeholder="粘贴需要合成为成品音频的直播话术全文（支持超长文本自动分句合成并合并为单个下载文件）"></textarea></div>' +
      '</div>' +
      '<div style="margin-top:12px;display:flex;gap:10px;align-items:center">' +
        '<button class="btn primary" id="btnRunSynth">🔊 立即合成音频（扣合成字数）</button>' +
        '<span class="muted" style="font-size:12px">当前合成字数余额：<b>' + ((CTX && CTX.balances && CTX.balances['合成字数']) || 0) + '</b> 字</span>' +
      '</div>' +
    '</div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>标题 / 引擎</th><th>场景/摘要</th><th>字数</th><th>预估时长</th><th>状态</th><th>试听与下载</th><th>时间</th></tr></thead><tbody>' +
    (trRows || '<tr><td colspan="7" class="empty">暂无合成记录</td></tr>') +
    '</tbody></table></div>';
}

function bindSynthetic() {
  const sc = $('#synScript');
  if (sc) sc.onchange = () => {
    const hit = (DB.scripts || []).find(x => x.id === sc.value);
    if (hit) {
      $('#synText').value = hit.content || '';
      if (!$('#synTitle').value.trim()) $('#synTitle').value = (hit.product || hit.scene) + '-成品音频';
    }
  };
  if ($('#btnRunSynth')) $('#btnRunSynth').onclick = async () => {
    const content = ($('#synText').value || '').trim();
    const scriptId = ($('#synScript') && $('#synScript').value) || '';
    if (!content && !scriptId) return toast('请填写文案或选择话术');
    const btn = $('#btnRunSynth'); btn.disabled = true; btn.textContent = '合成中…';
    try {
      const r = await api('/api/action/generateSyntheticAudio', 'POST', {
        title: ($('#synTitle').value || '').trim(),
        scriptId,
        content,
        voice: ($('#synVoice') && $('#synVoice').value) || '',
        speed: Number($('#synSpeed').value) || 1,
        polyphoneRules: ($('#synPoly').value || '').trim(),
      });
      toast(r.msg || (r.ok ? '合成成功' : '未能生成音频'));
      await reload();
    } catch (e) {
      toast(e.message);
      btn.disabled = false; btn.textContent = '🔊 立即合成音频（扣合成字数）';
    }
  };
}

function sessionsHTML() {
  const list = DB.liveSessions || [];
  const rows = list.map(s => {
    const sm = s.summary || {};
    return '<tr>' +
      '<td><b>' + esc(s.task || '直播场次') + '</b><div class="muted" style="font-size:11px">' + esc(s.platform || '直播') + ' · 峰值段落：' + esc(s.peakSegment || '—') + '</div></td>' +
      '<td>' + Number(s.minutes || 0) + ' 分钟（-' + Number(s.hours || 0) + 'h）</td>' +
      '<td>播报 ' + (sm.totalPlays != null ? sm.totalPlays : '—') + ' 次 · 弹幕 ' + (sm.chatsCount != null ? sm.chatsCount : '—') + ' 条' + (sm.unmatchedCount ? (' · <span class="warn-t">未收录 ' + sm.unmatchedCount + '</span>') : '') + '</td>' +
      '<td class="mono">' + esc(String(s.startedAt || '').slice(0, 16).replace('T', ' ')) + '<br>' + esc(String(s.endedAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
      '<td>' + badge(s.status || '已结算') + '</td>' +
      '<td style="white-space:nowrap">' +
        '<button class="btn mini" data-srev="' + esc(s.id) + '">📊 深度复盘</button> ' +
        '<button class="btn mini primary" data-srep="' + esc(s.id) + '">🔁 一键复播</button>' +
      '</td></tr>';
  }).join('');

  return '<div class="page-head"><h1>场次复盘与一键复播</h1><p>自动汇总每场开播的播报频次、弹幕互动、未命中提问热词，并可一键克隆原场次参数与话术立即复播</p></div>' +
    '<div class="panel table-wrap"><table><thead><tr><th>任务 / 平台</th><th>时长与扣费</th><th>互动概览</th><th>起止时间</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="6" class="empty">暂无已结算场次（任务关播后将自动生成复盘卡片）</td></tr>') +
    '</tbody></table></div>';
}

async function openSessionReviewModal(sessionId) {
  try {
    const d = await api('/api/action/sessionReview', 'POST', { id: sessionId });
    const rev = d.review || {};
    const m = rev.metrics || {};
    const segRows = (rev.topSegments || []).map(x => '<li>' + esc(x.name) + '（<b>' + x.count + '</b> 次）</li>').join('');
    const umRows = (rev.topUnmatched || []).map(x => '<li><b>' + esc(x.text) + '</b>（问 ' + x.hits + ' 次）</li>').join('');
    const prRows = (rev.productsMentioned || []).map(x => '<span class="badge ok" style="margin-right:6px">' + esc(x.name) + ' ¥' + esc(x.price) + '</span>').join('');
    openModal('📊 场次复盘报告 · ' + esc(rev.taskName || ''),
      '<div class="stats" style="grid-template-columns:repeat(4,1fr);margin-bottom:12px">' +
        '<div class="stat"><span>本场时长</span><b>' + (m.durationMinutes || 0) + '分</b></div>' +
        '<div class="stat"><span>口播总次数</span><b>' + (m.totalPlays || 0) + '</b></div>' +
        '<div class="stat"><span>公屏弹幕/回复</span><b>' + (m.chatsCount || 0) + '/' + (m.repliedCount || 0) + '</b></div>' +
        '<div class="stat"><span>未收录弹幕</span><b>' + (m.unmatchedCount || 0) + '</b></div>' +
      '</div>' +
      (prRows ? ('<div style="margin-bottom:10px"><b>本场主推商品：</b>' + prRows + '</div>') : '') +
      '<div class="grid2">' +
        '<div class="panel box"><h4>高频播报段落</h4>' + (segRows ? '<ul style="margin:6px 0 0 18px">' + segRows + '</ul>' : '<div class="muted">暂无段落统计</div>') + '</div>' +
        '<div class="panel box"><h4>未收录高频观众问题（建议补进关键词库）</h4>' + (umRows ? '<ul style="margin:6px 0 0 18px">' + umRows + '</ul>' : '<div class="muted">本场弹幕已全覆盖</div>') + '</div>' +
      '</div>',
      [
        { label: '关闭', run: closeModal },
        { label: '🔁 克隆并立即开播', cls: 'primary', run: async () => {
          try {
            const r = await api('/api/action/replaySession', 'POST', { id: sessionId, autoStart: true });
            if (r && r.item) LIVE_ID = r.item.id;
            closeModal();
            toast('已一键复播，进入云播控大屏');
            await reload();
            navigate('console');
          } catch (e) { toast(e.message); }
        } }
      ]
    );
  } catch (e) { toast(e.message); }
}

function bindSessions() {
  document.querySelectorAll('[data-srev]').forEach(b => b.onclick = () => openSessionReviewModal(b.dataset.srev));
  document.querySelectorAll('[data-srep]').forEach(b => b.onclick = async () => {
    try {
      const r = await api('/api/action/replaySession', 'POST', { id: b.dataset.srep, autoStart: false });
      if (r && r.item) LIVE_ID = r.item.id;
      toast(r.msg || '已克隆任务');
      await reload();
      navigate('tasks');
    } catch (e) { toast(e.message); }
  });
}

/* ---------------- 通用列表 ---------------- */
function listHTML(m) {
  const rows = DB[m.coll] || [];
  const kw = SEARCH.toLowerCase();
  let filtered = kw ? rows.filter(r => JSON.stringify(r).toLowerCase().includes(kw)) : rows;
  const filterSel = (m.filters || []).map(f => {
    const cur = LIST_FILTERS[m.id + ':' + f.k] || '全部';
    if (cur !== '全部') filtered = filtered.filter(r => String(r[f.k] || '') === cur);
    return '<select data-listfilter="' + esc(f.k) + '" style="padding:7px 9px;border:1px solid var(--line);border-radius:8px">' +
      f.options.map(o => '<option' + (cur === o ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select>';
  }).join('');
  // 生卡/发位卡仅平台超管（服务端同口径拦截）：商家端不显示入口，兑换入口保留
  const acts = (m.actions||[]).map((a,i) => (!isPlatform() && (a.action === 'generateCardKeys' || a.action === 'issueSeatCard')) ? '' : '<button class="btn" data-act="' + i + '">' + esc(a.label) + '</button>').join('');
  // 账本/卡密/位卡商家不可手工增删改（服务端拒绝直写）：隐藏按钮避免点了报错，平台超管保留调账
  const lockWrites = !isPlatform() && ['ledgers', 'cardKeys', 'seatCards'].includes(m.coll);
  const cols = m.cols.map(c => '<th>' + esc(c.l) + '</th>').join('');
  const body = filtered.map(r => {
    const cells = m.cols.map(c => {
      const v = r[c.k]; const s = String(v == null ? '' : v);
      const isStatus = /状态|意向|类型|方向|平台/.test(c.l);
      return '<td>' + (isStatus ? badge(s) : '<span class="cell" title="' + esc(s) + '">' + esc(cut(s, 90)) + '</span>') + '</td>';
    }).join('');
    const rowActs = (lockWrites ? '' : '<button class="btn mini" data-edit="' + r.id + '">编辑</button> <button class="btn mini danger" data-del="' + r.id + '">删除</button> ') +
      (m.rowActions||[]).map((a,i) => '<button class="btn mini primary" data-rowact="' + i + '" data-id="' + r.id + '">' + esc(a.label) + '</button>').join('');
    return '<tr>' + cells + '<td>' + rowActs + '</td></tr>';
  }).join('');
  return '<div class="page-head"><h1>' + esc(m.name) + '</h1><p>' + esc(m.desc) + '</p></div>' +
    '<div class="toolbar"><input class="search" id="listSearch" placeholder="搜索…" value="' + esc(SEARCH) + '">' +
    filterSel + acts + (lockWrites ? '' : '<button class="btn primary" id="btnAdd">新增</button>') + '</div>' +
    '<div class="panel table-wrap"><table><thead><tr>' + cols + '<th>操作</th></tr></thead><tbody>' +
    (body || '<tr><td colspan="' + (m.cols.length+1) + '" class="empty">暂无数据' + (lockWrites ? '' : '，点击右上角「新增」开始') + '</td></tr>') + '</tbody></table></div>';
}

function bindPage(m) {
  if (m.custom === 'dashboard') return bindDashboard();
  if (m.custom === 'matrix') return bindMatrix();
  if (m.custom === 'console') return bindConsole();
  if (m.custom === 'tasks') return bindTasks();
  if (m.custom === 'products') return bindProducts();
  if (m.custom === 'fragments') return bindFragments();
  if (m.custom === 'sessions') return bindSessions();
  if (m.custom === 'synthetic') return bindSynthetic();
  if (m.custom === 'scripts') return bindScripts();
  if (m.custom === 'voice') return bindVoice();
  if (m.custom === 'clients') return bindClients();
  if (m.custom === 'system') return bindSystem();
  if (m.custom === 'douyin') return bindDouyin();
  if (m.custom === 'reply') return bindReply();
  if (m.custom === 'users') return bindUsers();
  if (m.custom === 'pdash') return bindPlatformDash();
  if (m.custom === 'porders') return bindPlatformOrders();
  if (m.custom === 'pbilling') return bindPlatformBilling();
  if (m.custom === 'announce') return bindPlatformAnn();
  if (m.custom === 'padmins') return bindPlatformAdmins();
  if (m.custom === 'psessions') return bindPlatformSessions();
  if (m.custom === 'pops') return bindPlatformOps();
  if (m.custom === 'analytics') return bindPlatformAnalytics();
  if (m.custom === 'tenants') return bindTenants();
  if (m.custom === 'oem') return bindOem();
  if (m.custom === 'audit') return bindAudit();
  if (m.custom === 'billing') return bindBilling();
  if (m.custom === 'security') return bindSecurity();
  if (m.custom === 'realname') return bindRealname();
  const s = $('#listSearch');
  if (s) s.oninput = () => { SEARCH = s.value; const pos = s.selectionStart; render(); const ns = $('#listSearch'); if (ns) { ns.focus(); ns.setSelectionRange(pos,pos); } };
  document.querySelectorAll('[data-listfilter]').forEach(el => el.onchange = () => { LIST_FILTERS[m.id + ':' + el.dataset.listfilter] = el.value; render(); });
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
    if (act && act.customFn === 'openPurchaseLiveSeatModal') return openPurchaseLiveSeatModal();
    if (act && act.customFn === 'openPackageCheckout') return openPackageCheckout();
    if (act && act.customFn === 'goBilling') return navigate('billing');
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
  closeModal();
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

/* ---------------- 算力直购永久直播位弹窗 ---------------- */
function openPurchaseLiveSeatModal() {
  const price = Number((CTX && CTX.seatPrice) || 500);
  const bal = Number((CTX && CTX.balances && CTX.balances['算力']) || 0);
  const seats = Array.isArray(DB && DB.liveSeats) ? DB.liveSeats : [];
  let maxIdx = 0;
  seats.forEach(s => {
    const m = String((s && s.name) || '').match(/^直播位\s*(\d+)$/);
    if (m) maxIdx = Math.max(maxIdx, Number(m[1]) || 0);
  });
  const startIdx = Math.max(maxIdx, seats.length);
  const body =
    '<div class="tip" style="margin-bottom:12px;line-height:1.7">' +
      '一次性消耗 <b>' + price + ' 算力/个</b>，自动顺延命名并<b>永久激活</b>（有效期「永久」）。<br>' +
      '当前算力余额：<b>' + bal + '</b>' +
    '</div>' +
    '<div class="form-grid">' +
      '<div class="field"><label>购买数量（1–10 个）</label><input id="plsCount" type="number" min="1" max="10" step="1" value="1"></div>' +
      '<div class="field"><label>绑定手机（选填）</label><input id="plsPhone" type="text" maxlength="30" placeholder="可后续再绑定"></div>' +
      '<div class="field full"><label>备注（选填）</label><input id="plsRemark" type="text" maxlength="200" placeholder="算力直购 · 一次性永久激活"></div>' +
    '</div>' +
    '<div id="plsPreview" style="margin-top:12px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid var(--line);font-size:13px;line-height:1.6"></div>';

  let busy = false;
  openModal('算力直购永久直播位', body, [
    { label: '取消', run: closeModal },
    { label: '确认扣除并激活', cls: 'primary', run: async (ev) => {
      if (busy) return;
      const raw = Number($('#plsCount').value);
      if (!Number.isFinite(raw) || raw < 1 || raw > 10 || Math.floor(raw) !== raw) {
        return toast('请输入 1–10 之间的整数数量');
      }
      const cost = raw * price;
      if (bal < cost) {
        return maybeQuotaGuide('算力余额不足（当前 ' + bal + '，本次需要 ' + cost + ' 算力）');
      }
      const btn = ev && ev.currentTarget;
      busy = true;
      if (btn) { btn.disabled = true; btn.textContent = '扣费激活中…'; }
      try {
        const payload = { count: raw };
        const phone = ($('#plsPhone').value || '').trim();
        const remark = ($('#plsRemark').value || '').trim();
        if (phone) payload.phone = phone;
        if (remark) payload.remark = remark;
        const r = await api('/api/action/purchaseLiveSeat', 'POST', payload);
        closeModal();
        toast((r && r.msg) || ('已新增并永久激活 ' + raw + ' 个直播位'));
        await reload();
      } catch (e) {
        busy = false;
        if (btn) { btn.disabled = false; btn.textContent = '确认扣除并激活'; }
        toast(e.message || '购买失败');
      }
    } },
  ]);

  const syncPreview = () => {
    const raw = Number($('#plsCount').value);
    const n = Number.isFinite(raw) && raw >= 1 ? Math.min(10, Math.floor(raw)) : 1;
    const cost = n * price;
    const names = [];
    for (let i = 1; i <= n; i++) names.push('直播位' + (startIdx + i));
    const namesText = names.length <= 3 ? names.join('、') : (names[0] + ' ~ ' + names[names.length - 1] + '（共 ' + names.length + ' 个）');
    const enough = bal >= cost;
    const el = $('#plsPreview');
    if (!el) return;
    el.innerHTML =
      '将自动生成：<b>' + esc(namesText) + '</b><br>' +
      '本次合计消耗：<b style="color:' + (enough ? 'var(--brand,#2f6bff)' : '#b91c1c') + '">' + cost + ' 算力</b>' +
      (enough
        ? (' <span class="muted">（购后预计剩余 ' + (bal - cost) + ' 算力）</span>')
        : (' <span style="color:#b91c1c">（算力不足，还差 ' + (cost - bal) + ' 算力）</span>'));
  };
  $('#plsCount').oninput = syncPreview;
  syncPreview();
}

/* ---------------- 商业化套餐购买弹窗 ---------------- */
async function openPackageCheckout() {
  try {
    const d = await api('/api/pay/packages');
    const pkgs = d.packages || [];
    const pay = d.pay || {};
    const orders = d.orders || [];
    const cards = pkgs.map((p, idx) =>
      '<div class="panel box" style="padding:14px;border:1px solid var(--line);display:flex;flex-direction:column;gap:6px' + (p.purchasable === false ? ';opacity:.65' : '') + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center"><b>' + esc(p.name) + '</b>' + (p.tag ? '<span class="badge ok">' + esc(p.tag) + '</span>' : '') + '</div>' +
      '<div style="font-size:22px;font-weight:700;color:var(--brand)">¥' + esc(p.priceYuan) + '</div>' +
      '<div class="muted" style="font-size:12px">' + esc(p.desc || '') + '</div>' +
      '<div style="font-size:12px">时长 <b>' + (p.liveHours || 0) + 'h</b> · 字数 <b>' + (p.ttsChars || 0) + '</b> · 算力 <b>' + (Number(p.compute || 0) > 0 ? p.compute : '不含') + '</b> · 有效期 <b>' + (p.days || 0) + '天</b></div>' +
      (p.purchasable === false
        ? '<button class="btn mini" disabled style="margin-top:4px;opacity:.55;cursor:not-allowed">暂不可购买：价格与额度待平台审核</button><div class="muted" style="font-size:12px">这个套餐现在买不了、点了也不会扣款。请联系平台客服确认开通方式，或输入兑换码。</div>'
        : '<button class="btn primary mini" data-buy-pkg="' + esc(p.id) + '" style="margin-top:4px">联系开通 / 下单</button>') +
      '</div>'
    ).join('');
    const ordRows = orders.slice(0, 6).map(o =>
      '<tr><td class="mono">' + esc(o.orderNo) + '</td><td>' + esc(o.title) + '</td><td>¥' + esc(o.amountYuan) + '</td><td>' + badge(o.status === 'paid' ? '已完成' : '待支付') + '</td>' +
      '<td>' + (o.status !== 'paid' && pay.mockAllowed ? '<button class="btn mini primary" data-mock-pay="' + esc(o.orderNo) + '">模拟付款</button>' : esc(String(o.paidAt || '').slice(0, 16).replace('T', ' '))) + '</td></tr>'
    ).join('');
    const supportContact = String((d.brand && d.brand.supportContact) || '').trim();
    const html = '<div class="tip" style="margin-bottom:12px">' +
      (pay.configured
        ? '当前支付通道：<b>' + esc(pay.provider) + '</b>（下单后等待支付回调自动核销）'
        : '<b>这里不能在线付款。</b>开通请联系' + (supportContact ? '客服 <b>' + esc(supportContact) + '</b>' : '为你开通账号的平台客服') + '确认收款方式，平台发兑换码后输入兑换；灰色套餐为暂不可购买（价格与额度待平台审核），不会扣款。') + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">' + cards + '</div>' +
      '<h4 style="margin:16px 0 8px">最近订单</h4>' +
      '<div class="table-wrap"><table><thead><tr><th>订单号</th><th>套餐</th><th>金额</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (ordRows || '<tr><td colspan="5" class="empty">暂无订单</td></tr>') + '</tbody></table></div>';
    openModal('联系开通 / 套餐 · ' + esc((d.brand && d.brand.name) || '智讯云播'), html, [
      { label: '关闭', run: closeModal },
      { label: '输入兑换码', cls: 'primary', run: () => { closeModal(); openRedeemModal(); } },
    ]);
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
    if (!$('#clientsBody')) return;
    $('#clientsBody').innerHTML =
      '<div class="tip" style="margin-bottom:14px">当前品牌：<b>' + esc(d.brandName) + '</b> · 云端播控入口：<code>' + esc(d.h5Url) + '</code> · 浏览器播放器：<code>' + esc(d.playerUrl) + '</code>（亦可在服务端运行 <code>node scripts/package-client.js --base-url=' + esc(d.baseUrl) + '</code> 批量导出打包包）。</div>' +
      '<div class="grid2" style="margin-bottom:16px">' + cards + '</div>' +
      '<div class="grid2">' + guides + '</div>';
  } catch (e) { const b = $('#clientsBody'); if (b) b.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

/* ---------------- 平台控制台：OEM 品牌与支付配置 ---------------- */
function oemHTML() {
  return '<div class="page-head"><h1>OEM 白标品牌与商业支付</h1><p>配置多品牌贴牌域名、试用配额、客户端下载源及支付宝 RSA2 / Webhook 支付回调验签</p></div>' +
    '<div id="oemBody"><div class="empty">加载中…</div></div>';
}
function bindOem() { loadOem(); }
async function loadOem() {
  try {
    const [bRes, pRes, hRes, avRes] = await Promise.all([api('/api/platform/brands'), api('/api/pay/config'), api('/api/platform/hosted-keys'), api('/api/platform/app-version').catch(() => ({}))]);
    const list = (bRes.items && bRes.items.length) ? bRes.items : [bRes.defaultBrand];
    const isCustom = !!(bRes.items && bRes.items.length);
    const rows = list.map(b => {
      const tr = b.trial || {};
      return '<tr>' +
        '<td><b>' + esc(b.name) + '</b><div class="muted mono">' + esc(b.code) + (b.domain ? (' · ' + esc(b.domain)) : '') + '</div></td>' +
        '<td><span style="display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:middle;background:' + esc(b.primaryColor || '#2f6bff') + '"></span> <span class="mono">' + esc(b.primaryColor || '#2f6bff') + '</span></td>' +
        '<td>' + (tr.days || 14) + '天 / ' + (tr.liveHours || 2) + 'h / ' + (tr.ttsChars || 30000) + '字</td>' +
        '<td>' + (b.supportContact ? esc(b.supportContact) : '<b style="color:#b91c1c">未配置（商家端不显示客服号）</b>') + '</td>' +
        '<td>' + badge(b.status || '启用') + '</td>' +
        '<td class="ops"><a class="btn mini" href="/?brand=' + encodeURIComponent(b.code) + '" target="_blank">预览入口</a>' +
        '<button data-edit-brand="' + esc(b.id) + '">' + (b.supportContact ? '编辑' : '填写客服联系方式') + '</button>' +
        (isCustom ? '<button class="danger" data-del-brand="' + esc(b.id) + '" data-name="' + esc(b.name) + '">删除</button>' : '<span class="muted">默认品牌</span>') +
        '</td></tr>';
    }).join('');
    if (!$('#oemBody')) return;
    $('#oemBody').innerHTML =
      '<div class="toolbar"><button class="btn primary" id="btnNewBrand">+ 新增 OEM 白标品牌</button></div>' +
      (list.some(b => !b.supportContact) ? '<div class="trial-bar" style="margin-bottom:12px;background:#fef2f2;border-color:#fecaca;color:#b91c1c">⚠ 客服联系方式未配置：商家登录页、充值引导与下载页不会显示客服号。请点下方品牌行的「填写客服联系方式」，填真实客服电话/微信（不要填示例号）。</div>' : '') +
      '<div class="panel table-wrap" style="margin-bottom:18px"><table><thead><tr><th>品牌 / 域名</th><th>主题色</th><th>新用户试用配额</th><th>客服联系方式</th><th>状态</th><th class="ops">操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="panel box" style="margin-bottom:18px"><h3>平台托管共享算力与语音密钥池（开箱即用租户兜底）</h3>' +
      (hRes.ttsReady ? '' : '<div class="trial-bar" style="margin-bottom:12px;background:#fef2f2;border-color:#fecaca;color:#b91c1c">⚠ 平台 TTS 密钥池未就绪：租户试听与语音合成将无声。请填写 TTS 提供方、模型与 API Key 后保存。</div>') +
      (hRes.aiReady ? '' : '<div class="trial-bar" style="margin-bottom:12px;background:#fffbeb;border-color:#fde68a;color:#92400e">⚠ 平台 AI 密钥池未就绪：AI 话术生成将不可用。请填写 AI 提供方、模型与 API Key 后保存。</div>') +
      '<div class="form-grid">' +
      '<div class="field"><label>AI 提供方</label><input id="hkAiProv" value="' + esc(hRes.aiProvider || 'openai') + '"></div>' +
      '<div class="field"><label>AI 接口地址</label><input id="hkAiUrl" value="' + esc(hRes.aiBaseUrl || '') + '" placeholder="https://api.openai.com/v1"></div>' +
      '<div class="field"><label>AI 模型</label><input id="hkAiModel" value="' + esc(hRes.aiModel || '') + '" placeholder="gpt-4o-mini"></div>' +
      '<div class="field"><label>AI API Key（****** 表示已配置，留空或保持不变）</label><input id="hkAiKey" type="password" value="' + esc(hRes.aiApiKey || '') + '"></div>' +
      '<div class="field"><label>TTS 提供方</label><select id="hkTtsProv"><option value="aliyun"' + ((hRes.ttsProvider || 'aliyun') === 'aliyun' ? ' selected' : '') + '>aliyun (DashScope CosyVoice)</option><option value="openai"' + (hRes.ttsProvider === 'openai' ? ' selected' : '') + '>openai</option><option value="volc"' + (hRes.ttsProvider === 'volc' ? ' selected' : '') + '>volc</option><option value="custom"' + (hRes.ttsProvider === 'custom' ? ' selected' : '') + '>custom</option></select></div>' +
      '<div class="field"><label>TTS 系统音色模型</label><input id="hkTtsModel" value="' + esc(hRes.ttsModel || '') + '" placeholder="cosyvoice-v3-flash"></div>' +
      '<div class="field"><label>TTS 接口地址</label><input id="hkTtsUrl" value="' + esc(hRes.ttsBaseUrl || '') + '"></div>' +
      '<div class="field"><label>TTS API Key（****** 表示已配置）</label><input id="hkTtsKey" type="password" value="' + esc(hRes.ttsApiKey || '') + '"></div>' +
      '<div class="field"><label>默认兜底音色</label><input id="hkTtsVoice" value="' + esc(hRes.ttsVoice || '') + '"></div>' +
      '<div class="field"><label>复刻目标模型（克隆合成同模型）</label><input id="hkVcModel" placeholder="cosyvoice-v3.5-flash" value="' + esc(hRes.voiceCloneTargetModel || 'cosyvoice-v3.5-flash') + '"></div>' +
      '<div class="field"><label>允许租户自配 TTS Key</label><select id="hkAllowTenantTtsKey"><option value="0"' + (hRes.allowTenantTtsKey === true ? '' : ' selected') + '>关闭（默认 · 强制走平台池，按合成字数扣算力分）</option><option value="1"' + (hRes.allowTenantTtsKey === true ? ' selected' : '') + '>开启（租户可自配，自配不扣平台算力）</option></select></div>' +
      '<div class="field"><label>允许自助注册试用</label><select id="hkAllowSelfRegister"><option value="0"' + (hRes.allowSelfRegister === true ? '' : ' selected') + '>关闭（默认 · 人工模式，账号由平台开通）</option><option value="1"' + (hRes.allowSelfRegister === true ? ' selected' : '') + '>开启（任何人可自助注册试用租户）</option></select></div>' +
      '</div><div style="margin-top:14px"><button class="btn primary" id="saveHostedKeys">保存平台托管密钥池</button></div>' +
      '<div class="tip">新注册商家无需填写 Key 即可直接使用 AI 话术、TTS 合成与声音复刻（可在「系统设置」关闭托管兜底）。密钥 AES-256-GCM 加密存储且绝不下发前端。</div></div>' +
      '<div class="panel box" style="margin-bottom:18px"><h3>APP 版本发布（Android 壳升级提示 + 下载页）</h3>' +
      (avRes.enabled ? '' : '<div class="trial-bar" style="margin-bottom:12px;background:#fffbeb;border-color:#fde68a;color:#92400e">尚未发布 APP 版本：壳不会弹升级提示，下载页显示「敬请期待」。填好版本号并保存后生效。</div>') +
      '<div class="form-grid">' +
      '<div class="field"><label>展示版本号（versionName）</label><input id="avVersionName" value="' + esc(avRes.versionName || '') + '" placeholder="如 2.4.1"></div>' +
      '<div class="field"><label>内部版本号（versionCode，递增整数）</label><input id="avVersionCode" type="number" min="0" value="' + esc(avRes.versionCode || 0) + '"></div>' +
      '<div class="field full"><label>APK 下载地址（留空用默认 ' + esc(avRes.defaultApkPath || '/download/zhixun-livecloud.apk') + '，把 APK 放到服务器 public/download/ 下）</label><input id="avApkUrl" value="' + esc(avRes.appApkUrl || '') + '" placeholder="留空用默认路径，或填 https 完整地址"></div>' +
      '<div class="field"><label>最低支持版本（versionCode，低于此版本强制升级，0=不限）</label><input id="avMinSupported" type="number" min="0" value="' + esc(avRes.minSupportedVersionCode || 0) + '"></div>' +
      '<div class="field"><label>强制升级</label><select id="avForceUpdate"><option value="0"' + (avRes.forceUpdate === true ? '' : ' selected') + '>关闭（用户可点「稍后」）</option><option value="1"' + (avRes.forceUpdate === true ? ' selected' : '') + '>开启（弹窗不可取消）</option></select></div>' +
      '<div class="field full"><label>APK 更新说明（多行，展示在原生升级弹窗与下载页）</label><textarea id="avChangelog" rows="3">' + esc(avRes.changelog || '') + '</textarea></div>' +
      '<div class="field"><label>H5 功能热更新版本号（选填，无需重新打 APK）</label><input id="avWebVersion" value="' + esc(avRes.webVersion || '') + '" placeholder="如 2.5.0（留空默认用服务端版本）"></div>' +
      '<div class="field full"><label>H5 功能更新说明（选填；填写后已装 APP 与网页用户打开/回前台各弹一次更新日志，清空则静默更新）</label><textarea id="avWebChangelog" rows="3" placeholder="例：1. 首页与我的页极简改版&#10;2. 支持算力直购永久直播位">' + esc(avRes.webChangelog || '') + '</textarea></div>' +
      '</div><div style="margin-top:14px"><button class="btn primary" id="saveAppVersion">保存 APP / H5 版本配置</button></div>' +
      '<div class="tip">发新版三步：① 构建 APK 并放到服务器 public/download/（默认文件名 zhixun-livecloud.apk）② 在此填版本号保存 ③ 已装旧版的用户下次启动自动收到升级提示，新用户打开下载页 ' + esc(avRes.downloadPageUrl || '/download') + ' 安装。</div></div>' +
      '<div class="panel box"><h3>商业化支付通道配置（平台统一收单）</h3>' +
      '<div class="form-grid">' +
      '<div class="field"><label>支付通道</label><select id="payProvider">' +
        '<option value="mock"' + (pRes.payProvider === 'mock' ? ' selected' : '') + '>演示沙箱 (mock)</option>' +
        '<option value="webhook"' + (pRes.payProvider === 'webhook' ? ' selected' : '') + '>聚合 / 微信 HMAC Webhook</option>' +
        '<option value="alipay"' + (pRes.payProvider === 'alipay' ? ' selected' : '') + '>支付宝当面付 / 电脑网站 (RSA2)</option>' +
      '</select></div>' +
      '<div class="field"><label>应用 AppId / 商户号</label><input id="payAppId" value="' + esc(pRes.payAppId || '') + '"></div>' +
      '<div class="field"><label>回调通知地址 (Notify URL)</label><input id="payNotifyUrl" value="' + esc(pRes.payNotifyUrl || '') + '" placeholder="留空自动使用当前域名 /api/pay/callback"></div>' +
      '<div class="field"><label>允许沙箱演示核销</label><select id="payMockEnabled"><option value="0"' + (pRes.payMockEnabled === true ? '' : ' selected') + '>禁止（默认 · 生产口径，租户不可模拟付款自助入账）</option><option value="1"' + (pRes.payMockEnabled === true ? ' selected' : '') + '>允许（仅测试阶段，开启记审计）</option></select></div>' +
      '<div class="field full"><label>Webhook HMAC Secret（留空或保持 ****** 不修改）</label><input id="payWebhookSecret" type="password" value="' + esc(pRes.payWebhookSecret || '') + '"></div>' +
      '<div class="field full"><label>支付宝公钥 (RSA2 Public Key PEM/Base64)</label><textarea id="payPublicKey" rows="3">' + esc(pRes.payPublicKey || '') + '</textarea></div>' +
      '<div class="field full"><label>商户应用私钥（留空或保持 ****** 不修改）</label><input id="payPrivateKey" type="password" value="' + esc(pRes.payPrivateKey || '') + '"></div>' +
      '</div><div style="margin-top:14px"><button class="btn primary" id="savePayCfg">保存支付配置</button></div>' +
      '<div class="tip">异步回调地址：<code>POST /api/pay/callback</code>（强制校验 RSA2 或 X-Pay-Signature HMAC-SHA256 签名与订单金额一致，幂等入账）。</div></div>';

    $('#btnNewBrand').onclick = () => openBrandModal(null);
    document.querySelectorAll('[data-edit-brand]').forEach(btn => btn.onclick = () => {
      const hit = list.find(x => x.id === btn.dataset.editBrand);
      // 默认品牌尚无记录时，编辑保存走 POST 落一条 code=default 的品牌记录
      if (hit) openBrandModal(isCustom ? hit : Object.assign({}, hit, { __createDefault: true }));
    });
    document.querySelectorAll('[data-del-brand]').forEach(btn => btn.onclick = async () => {
      if (!confirm('确认删除 OEM 品牌「' + btn.dataset.name + '」？')) return;
      await api('/api/platform/brands/' + encodeURIComponent(btn.dataset.delBrand), 'DELETE');
      toast('已删除'); await loadOem();
    });
    if ($('#saveHostedKeys')) $('#saveHostedKeys').onclick = async () => {
      try {
        await api('/api/platform/hosted-keys', 'POST', {
          aiProvider: $('#hkAiProv').value.trim() || 'openai',
          aiBaseUrl: $('#hkAiUrl').value.trim(),
          aiModel: $('#hkAiModel').value.trim(),
          aiApiKey: $('#hkAiKey').value,
          ttsProvider: $('#hkTtsProv').value,
          ttsModel: $('#hkTtsModel').value.trim(),
          ttsBaseUrl: $('#hkTtsUrl').value.trim(),
          ttsApiKey: $('#hkTtsKey').value,
          ttsVoice: $('#hkTtsVoice').value.trim(),
          voiceCloneTargetModel: $('#hkVcModel').value.trim() || 'cosyvoice-v3.5-flash',
          allowTenantTtsKey: $('#hkAllowTenantTtsKey').value === '1',
          allowSelfRegister: $('#hkAllowSelfRegister').value === '1',
        });
        toast('平台托管共享密钥池已加密保存');
        await loadOem();
      } catch (e) { toast(e.message); }
    };
    if ($('#saveAppVersion')) $('#saveAppVersion').onclick = async () => {
      try {
        await api('/api/platform/app-version', 'POST', {
          appVersionName: $('#avVersionName').value.trim(),
          appVersionCode: Number($('#avVersionCode').value || 0),
          appApkUrl: $('#avApkUrl').value.trim(),
          appMinSupportedVersionCode: Number($('#avMinSupported').value || 0),
          appForceUpdate: $('#avForceUpdate').value === '1',
          appChangelog: $('#avChangelog').value,
          appWebVersion: ($('#avWebVersion') ? $('#avWebVersion').value : '').trim(),
          appWebChangelog: $('#avWebChangelog') ? $('#avWebChangelog').value : '',
        });
        toast('APP 版本配置已保存');
        await loadOem();
      } catch (e) { toast(e.message); }
    };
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
  } catch (e) { const b = $('#oemBody'); if (b) b.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

function openBrandModal(existing) {
  const b = existing || {};
  const tr = b.trial || {};
  const dl = b.downloadLinks || {};
  openForm(existing ? ('编辑品牌与客服联系方式 · ' + b.name) : '新增 OEM 品牌', [
    F('code', '品牌编码（URL 参数 ?brand=xxx）'),
    F('name', '品牌名称'),
    F('slogan', '副标题 / Slogan', 'text', [], true),
    F('domain', '独立绑定域名（如 live.oem.com）'),
    F('primaryColor', '主色调 Hex（如 #2f6bff）'),
    F('heroImageUrl', 'H5 首页主视觉图 URL（选填，留空用默认图）', 'text', [], true),
    F('supportContact', '客服联系方式（必填真实电话/微信，商家登录页/充值/下载页显示；留空则不显示）'),
    F('supportQrUrl', '客户专员二维码图片 URL（留空使用平台默认微信二维码，填自己的合法图片 URL 可覆盖）', 'text', [], true),
    F('trialDays', '新用户试用天数', 'number'),
    F('trialHours', '新用户赠送直播时长(小时)', 'number'),
    F('trialChars', '新用户赠送合成字数', 'number'),
    F('androidApkUrl', 'Android APK 下载链接（选填）', 'text', [], true),
    F('iosTestflightUrl', 'iOS TestFlight 链接（选填）', 'text', [], true),
    F('windowsClientUrl', 'Windows 套件下载链接（选填）', 'text', [], true),
  ], {
    code: b.code || '', name: b.name || '', slogan: b.slogan || '',
    domain: b.domain || '', primaryColor: b.primaryColor || '#2f6bff',
    heroImageUrl: b.heroImageUrl || '',
    supportContact: b.supportContact || '',
    supportQrUrl: b.supportQrUrl || '',
    trialDays: tr.days != null ? tr.days : 3,
    trialHours: tr.liveHours != null ? tr.liveHours : 2,
    trialChars: tr.ttsChars != null ? tr.ttsChars : 30000,
    androidApkUrl: dl.androidApkUrl || '',
    iosTestflightUrl: dl.iosTestflightUrl || '',
    windowsClientUrl: dl.windowsClientUrl || '',
  }, async v => {
    const payload = {
      code: v.code, name: v.name, slogan: v.slogan, domain: v.domain,
      primaryColor: v.primaryColor, heroImageUrl: v.heroImageUrl,
      supportContact: v.supportContact, supportQrUrl: v.supportQrUrl,
      trial: { days: v.trialDays, liveHours: v.trialHours, ttsChars: v.trialChars, compute: tr.compute != null ? tr.compute : 50, points: tr.points != null ? tr.points : 100 },
      downloadLinks: { androidApkUrl: v.androidApkUrl, iosTestflightUrl: v.iosTestflightUrl, windowsClientUrl: v.windowsClientUrl },
    };
    if (existing && !existing.__createDefault) await api('/api/platform/brands/' + encodeURIComponent(existing.id), 'PATCH', payload);
    else await api('/api/platform/brands', 'POST', payload);
    toast(existing ? '品牌与客服联系方式已保存' : 'OEM 品牌已创建');
    await loadOem();
  });
}

/* ---------------- 平台控制台：租户管理 ---------------- */
/* ---------------- 企业实名认证（商户端） ---------------- */
function realnameHTML() {
  const a = DB.realNameAuth || { status: '未认证' };
  const statusBadge = { '已认证': '<span class="badge ok">已认证</span>', '审核中': '<span class="badge">审核中</span>', '已驳回': '<span class="badge warn">已驳回</span>', '未认证': '<span class="badge">未认证</span>' }[a.status] || badge(a.status);
  const industries = ['餐饮美食','美业丽人','服饰穿搭','食品生鲜','3C数码家电','酒旅景区','家居日百','教育培训','汽车车品','通用电商','其他'];
  return '<div class="page-head"><h1>企业实名认证</h1><p>提交企业资料供平台审核；联系人证件号加密存储、页面脱敏展示，导出不含明文</p></div>' +
    '<div class="panel box" style="margin-bottom:14px;display:flex;gap:14px;align-items:center;flex-wrap:wrap">' +
      '<span>当前状态：' + statusBadge + '</span>' +
      (a.submittedAt ? '<span class="muted">提交于 ' + esc(String(a.submittedAt).slice(0, 10)) + '</span>' : '') +
      (a.reviewedAt ? '<span class="muted">审核于 ' + esc(String(a.reviewedAt).slice(0, 10)) + (a.reviewer ? '（' + esc(a.reviewer) + '）' : '') + '</span>' : '') +
      (a.status === '已驳回' && a.reviewReason ? '<span style="color:#b45309">驳回原因：' + esc(a.reviewReason) + '，请修改后重新提交</span>' : '') +
      '<span class="muted" style="margin-left:auto" id="rnRequiredTip"></span>' +
    '</div>' +
    '<div class="panel box"><div class="form-grid">' +
      '<div class="field"><label>企业名称 *</label><input id="rnEnt" value="' + esc(a.enterpriseName || '') + '" placeholder="与营业执照一致"></div>' +
      '<div class="field"><label>所属行业 *</label><select id="rnInd">' + industries.map(x => '<option' + (a.industry === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>统一社会信用代码 *</label><input id="rnCredit" value="' + esc(a.creditCode || '') + '" placeholder="18 位字母/数字" maxlength="18"></div>' +
      '<div class="field"><label>营业执照图片 *（≤5MB）</label><input type="file" id="rnLicense" accept="image/png,image/jpeg,image/webp">' + (a.licenseFile ? '<div class="muted" style="font-size:12px;margin-top:4px">已上传：' + esc(a.licenseFile) + '（不重新选择则沿用）</div>' : '') + '</div>' +
      '<div class="field"><label>通讯地址 *</label><input id="rnAddr" value="' + esc(a.address || '') + '" placeholder="省/市/区"></div>' +
      '<div class="field"><label>详细地址 *</label><input id="rnDetail" value="' + esc(a.detailAddress || '') + '" placeholder="街道门牌号"></div>' +
      '<div class="field"><label>联系人姓名 *</label><input id="rnContact" value="' + esc(a.contactName || '') + '"></div>' +
      '<div class="field"><label>联系人手机号 *</label><input id="rnPhone" value="' + esc(a.contactPhone || '') + '" placeholder="11 位手机号" maxlength="11"></div>' +
      '<div class="field"><label>联系人证件号 *</label><input id="rnIdCard" value="' + esc(a.contactIdCard || '') + '" placeholder="18 位身份证号（脱敏显示，修改请重填）" maxlength="18"></div>' +
      '<div class="field"><label>品牌名称 *（最多 9 个，逗号分隔）</label><input id="rnBrands" value="' + esc((a.brandNames || []).join('，')) + '" placeholder="如：智讯云播，云播助手"></div>' +
      '<div class="field full"><label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" id="rnPromise"> 我承诺所提交资料真实、合法、有效，如有不实愿承担相应责任 *</label></div>' +
    '</div>' +
    '<div style="margin-top:12px;display:flex;gap:8px"><button class="btn primary" id="rnSubmit">' + (a.status === '已驳回' ? '修改后重新提交' : '提交审核') + '</button></div></div>';
}
function bindRealname() {
  api('/api/action/getRealNameAuth', 'POST', {}).then(d => {
    const el = $('#rnRequiredTip');
    if (el) el.textContent = d.required ? '平台已开启强制实名认证：未认证将无法开播' : '当前为非强制认证：未认证不影响现有功能';
  }).catch(() => {});
  if ($('#rnSubmit')) $('#rnSubmit').onclick = async () => {
    const f = $('#rnLicense') && $('#rnLicense').files && $('#rnLicense').files[0];
    let licenseDataUrl = '';
    if (f) {
      if (f.size > 5 * 1024 * 1024) return toast('营业执照图片不能超过 5MB');
      licenseDataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(f); });
    }
    try {
      const r = await api('/api/action/submitRealNameAuth', 'POST', {
        enterpriseName: $('#rnEnt').value.trim(),
        industry: $('#rnInd').value,
        creditCode: $('#rnCredit').value.trim(),
        licenseDataUrl,
        address: $('#rnAddr').value.trim(),
        detailAddress: $('#rnDetail').value.trim(),
        contactName: $('#rnContact').value.trim(),
        contactPhone: $('#rnPhone').value.trim(),
        contactIdCard: $('#rnIdCard').value.trim(),
        brandNames: $('#rnBrands').value.trim(),
        promise: !!$('#rnPromise').checked,
      });
      toast(r.msg || '已提交'); await reload();
    } catch (e) { toast(e.message); }
  };
}

function tenantsHTML() {
  return '<div class="page-head"><h1>租户管理</h1><p>开通企业、绑定 OEM 品牌、管理套餐与试用期</p></div>' +
    '<div id="tenantsBody"><div class="empty">加载中…</div></div>';
}
function bindTenants() { loadTenants(); }

async function loadTenants() {
  try {
    const d = await api('/api/platform/overview');
    PLATFORM = d;
    if (!$('#tenantsBody')) return;
    renderTenants();
    await loadRealNameReviews();
  } catch (e) { const b = $('#tenantsBody'); if (b) b.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}
function renderTenants() {
    $('#tenantsBody').innerHTML = tenantsBodyHTML(PLATFORM);
    const ghk = $('#goHostedKeys'); if (ghk) ghk.onclick = () => navigate('oem');
    $('#btnNewTenant').onclick = openTenantForm;
    document.querySelectorAll('[data-exp-filter]').forEach(b => b.onclick = () => {
      TENANT_EXPIRY_FILTER = b.dataset.expFilter;
      renderTenants();
      loadRealNameReviews();
    });
    document.querySelectorAll('[data-enter]').forEach(b => b.onclick = () => enterTenant(b.dataset.enter, b.dataset.name));
    document.querySelectorAll('[data-grant]').forEach(b => b.onclick = () => openGrantForm(b.dataset.grant, b.dataset.name));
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
      [F('password', '新密码（至少 6 位，可用数字）', 'password', [], true)], {}, async v => {
        if (!v.password || v.password.length < 6) throw new Error('新密码至少 6 位（可用数字）');
        const r = await api('/api/platform/tenants/' + b.dataset.pwd + '/reset-admin', 'POST', { password: v.password });
        toast(r.msg || '已重置'); await loadTenants();
      }));
    document.querySelectorAll('[data-del-tenant]').forEach(b => b.onclick = async () => {
      if (!confirm('删除后该企业所有数据将不可恢复，确认删除「' + b.dataset.name + '」？')) return;
      await api('/api/platform/tenants/' + b.dataset.delTenant, 'DELETE');
      toast('已删除'); await loadTenants();
    });
}

async function loadRealNameReviews() {
  const box = $('#rnReviewBody');
  if (!box) return;
  try {
    const d = await api('/api/action/listRealNameAuth', 'POST', {});
    const chk = $('#rnRequiredChk');
    if (chk) {
      chk.checked = !!d.required;
      chk.onchange = async () => {
        try { const r = await api('/api/action/setRealNameAuthRequired', 'POST', { required: chk.checked }); toast(r.msg || '已更新'); }
        catch (e) { toast(e.message); chk.checked = !chk.checked; }
      };
    }
    const rows = (d.list || []).map(x => {
      const st = x.status === '已认证' ? '<span class="badge ok">已认证</span>' : (x.status === '审核中' ? '<span class="badge">审核中</span>' : (x.status === '已驳回' ? '<span class="badge warn">已驳回</span>' : '<span class="badge">未认证</span>'));
      const ops = x.status === '审核中'
        ? '<button class="btn mini primary" data-rnpass="' + esc(x.tenantId) + '">通过</button> <button class="btn mini danger" data-rnreject="' + esc(x.tenantId) + '">驳回</button> ' + (x.licenseFile ? '<button class="btn mini" data-rnlicense="' + esc(x.tenantId) + '">看执照</button>' : '')
        : (x.licenseFile ? '<button class="btn mini" data-rnlicense="' + esc(x.tenantId) + '">看执照</button>' : '<span class="muted">—</span>');
      return '<tr><td><b>' + esc(x.tenantName) + '</b><div class="muted" style="font-size:11px">' + esc(x.enterpriseName || '未提交') + '</div></td>' +
        '<td>' + st + '</td>' +
        '<td>' + esc(x.creditCode || '—') + '</td>' +
        '<td>' + esc(x.contactName || '—') + '<div class="muted" style="font-size:11px">' + esc(x.contactPhone || '') + ' · ' + esc(x.contactIdCard || '') + '</div></td>' +
        '<td>' + esc((x.brandNames || []).join('、') || '—') + '</td>' +
        '<td>' + esc(x.submittedAt ? String(x.submittedAt).slice(0, 10) : '—') + '</td>' +
        '<td>' + ops + '</td></tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr><th>商户</th><th>认证状态</th><th>信用代码</th><th>联系人（脱敏）</th><th>品牌</th><th>提交日期</th><th>操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="7" class="empty">暂无商户</td></tr>') + '</tbody></table></div>';
    box.querySelectorAll('[data-rnpass]').forEach(b => b.onclick = async () => {
      try { const r = await api('/api/action/reviewRealNameAuth', 'POST', { tenantId: b.dataset.rnpass, decision: '通过' }); toast(r.msg || '已通过'); await loadRealNameReviews(); }
      catch (e) { toast(e.message); }
    });
    box.querySelectorAll('[data-rnreject]').forEach(b => b.onclick = async () => {
      const reason = prompt('驳回原因（商户可见，请写清需修改项）：', '营业执照与企业名称不一致，请核对后重新提交');
      if (!reason) return;
      try { const r = await api('/api/action/reviewRealNameAuth', 'POST', { tenantId: b.dataset.rnreject, decision: '驳回', reason }); toast(r.msg || '已驳回'); await loadRealNameReviews(); }
      catch (e) { toast(e.message); }
    });
    box.querySelectorAll('[data-rnlicense]').forEach(b => b.onclick = async () => {
      try {
        const res = await fetch('/api/platform/realname/license?tenantId=' + encodeURIComponent(b.dataset.rnlicense), { headers: { Authorization: 'Bearer ' + TOKEN } });
        if (!res.ok) throw new Error('执照加载失败');
        const blob = await res.blob();
        openModal('营业执照', '<img src="' + URL.createObjectURL(blob) + '" style="max-width:100%;border-radius:8px">', [{ label: '关闭', cls: 'primary', run: closeModal }]);
      } catch (e) { toast(e.message); }
    });
  } catch (e) { box.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

function tenantsBodyHTML(d) {
  const s = d.stats || {};
  const brands = d.brands || [];
  const brandName = (bid) => { const h = brands.find(x => x.id === bid || x.code === bid); return h ? h.name : '默认品牌'; };
  const daysOf = (t) => t.trialEndsAt ? Math.ceil((new Date(t.trialEndsAt) - Date.now()) / 86400000) : null;
  const all = d.tenants || [];
  const soonCount = all.filter(t => { const dd = daysOf(t); return dd !== null && dd > 0 && dd <= 7; }).length;
  const expiredCount = all.filter(t => { const dd = daysOf(t); return dd !== null && dd <= 0; }).length;
  const list = all.filter(t => {
    const dd = daysOf(t);
    if (TENANT_EXPIRY_FILTER === 'soon') return dd !== null && dd > 0 && dd <= 7;
    if (TENANT_EXPIRY_FILTER === 'expired') return dd !== null && dd <= 0;
    return true;
  });
  const rows = list.map(t => {
    const days = daysOf(t);
    let expire, rowStyle = '';
    if (!t.trialEndsAt) expire = '长期';
    else if (days <= 0) { expire = esc(String(t.trialEndsAt).slice(0, 10)) + ' <span class="badge danger">已过期</span>'; rowStyle = ' style="background:#fdf2f2"'; }
    else if (days <= 7) { expire = esc(String(t.trialEndsAt).slice(0, 10)) + ' <span class="badge warn">剩 ' + days + ' 天</span>'; rowStyle = ' style="background:#fffbeb"'; }
    else expire = esc(String(t.trialEndsAt).slice(0, 10)) + '（剩 ' + days + ' 天）';
    const last = t.usage && t.usage.lastActiveAt ? String(t.usage.lastActiveAt).slice(0, 10) : '未登录';
    return '<tr' + rowStyle + '>' +
      '<td><b>' + esc(t.name) + '</b><div class="muted mono">' + esc(t.id) + (t.brandId ? (' · ' + esc(brandName(t.brandId))) : '') + '</div></td>' +
      '<td>' + badge(t.plan) + '</td>' +
      '<td>' + (t.status === '正常' ? '<span class="badge ok">正常</span>' : '<span class="badge danger">停用</span>') + '</td>' +
      '<td>' + expire + '</td>' +
      '<td>' + (t.usage ? t.usage.docs : 0) + '</td>' +
      '<td>' + (t.usage ? t.usage.users : 0) + '</td>' +
      '<td>' + esc(last) + '</td>' +
      '<td class="ops">' + (t.id === 'platform'
        ? '<span class="muted">平台自身，不可停用</span>'
        : '<button data-enter="' + t.id + '" data-name="' + esc(t.name) + '">进入</button>' +
          '<button data-grant="' + t.id + '" data-name="' + esc(t.name) + '">调额度</button>' +
          '<button data-renew="' + t.id + '">续期</button>' +
          '<button data-pwd="' + t.id + '" data-name="' + esc(t.name) + '">重置密码</button>' +
          '<button data-toggle="' + t.id + '" data-status="' + t.status + '">' + (t.status === '正常' ? '停用' : '启用') + '</button>' +
          '<button class="danger" data-del-tenant="' + t.id + '" data-name="' + esc(t.name) + '">删除</button>') +
      '</td></tr>';
  }).join('');
  const fBtn = (key, label) => '<button class="btn mini' + (TENANT_EXPIRY_FILTER === key ? ' primary' : '') + '" data-exp-filter="' + key + '">' + label + '</button>';
  const hostedAlert = (d.hosted && !d.hosted.ttsReady)
    ? '<div class="trial-bar" style="margin-bottom:14px;background:#fef2f2;border-color:#fecaca;color:#b91c1c">⚠ 平台 TTS 密钥池未就绪：所有租户的试听与语音合成将无声。<button class="btn mini primary" id="goHostedKeys" style="margin-left:8px">去配置密钥池</button></div>' : '';
  return hostedAlert + '<div class="stats">' +
    '<div class="stat"><span>租户总数</span><b>' + (s.tenants || 0) + '</b><small>正常 ' + (s.activeTenants || 0) + ' 个</small></div>' +
    '<div class="stat"><span>账号总数</span><b>' + (s.users || 0) + '</b><small>在线会话 ' + (s.sessions || 0) + '</small></div>' +
    '<div class="stat"><span>数据记录</span><b>' + (s.docs || 0) + '</b><small>数据库 ' + Math.round((s.dbSize || 0) / 1024) + ' KB</small></div>' +
    '</div>' +
    '<div class="toolbar"><button class="btn primary" id="btnNewTenant">+ 开通新企业</button>' +
    '<span style="margin-left:10px;font-size:13px;color:var(--sub)">到期筛选：</span>' +
    fBtn('all', '全部') + fBtn('soon', '即将到期（7天内）' + (soonCount ? ' · ' + soonCount : '')) + fBtn('expired', '已过期' + (expiredCount ? ' · ' + expiredCount : '')) +
    '</div>' +
    '<div class="table-wrap"><table><thead><tr><th>企业</th><th>套餐</th><th>状态</th><th>到期</th><th>记录</th><th>账号</th><th>最近登录</th><th class="ops">操作</th></tr></thead>' +
    '<tbody>' + (rows || '<tr><td colspan="8" class="empty">' + (all.length ? '没有符合筛选的租户' : '还没有租户') + '</td></tr>') + '</tbody></table></div>' +
    '<div class="panel box" style="margin-top:16px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">' +
      '<h3 style="margin:0">🪪 企业实名认证审核</h3>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" id="rnRequiredChk"> 强制实名认证（未认证拦截开播，默认关）</label>' +
    '</div><div id="rnReviewBody"><div class="empty">加载中…</div></div></div>';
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
    if (!v.adminPassword || v.adminPassword.length < 6) throw new Error('初始密码至少 6 位（可用数字）');
    const hitBrand = (PLATFORM.brands || []).find(b => b.code === v.brandCode);
    const r = await api('/api/platform/tenants', 'POST', {
      name: v.name.trim(), adminName: v.adminName, adminUsername: v.adminUsername.trim(),
      adminPassword: v.adminPassword, plan: v.plan || '试用',
      days: Number(v.days) || 3, brandId: hitBrand ? hitBrand.id : '',
      demo: String(v.demo).indexOf('带演示数据') === 0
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

/* ---------------- 平台控制台：审计日志（筛选/导出实现在 platform.js） ---------------- */
function auditHTML() {
  return platformAuditHTML();
}
function bindAudit() { bindPlatformAudit(); }

let PLATFORM = { tenants: [] };
let TENANT_EXPIRY_FILTER = 'all'; // 租户到期筛选：all 全部 | soon 7天内到期 | expired 已过期

/* ---------------- 启动 ---------------- */
window.addEventListener('message', async function (e) {
  if (!e.data || e.data.type !== 'douyin-auth-done') return;
  toast(e.data.ok ? (e.data.message || '抖音授权成功') : ('授权失败：' + (e.data.message || '')));
  await reload();
  if (e.data.ok) navigate('douyin');
});

window.addEventListener('hashchange', () => {
  const raw = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  const t = raw === 'hub' ? 'console' : raw;
  if (t && byId(t) && t !== CURRENT) { CURRENT = t; SEARCH = ''; render(); }
});

(async function init() {
  const saved = localStorage.getItem('og_token');
  if (!saved) return renderLogin();
  TOKEN = saved;
  try {
    const me = await api('/api/me');
    CTX = me; USER = me.user;
    // 刷新恢复时同样先判强制改密（审查 P0-9）：否则 bootstrap 4031 后 token 被清、回登录页死循环
    if (me.user && me.user.pwdMustChange) {
      MUST_CHANGE = true;
      $('#loginRoot').innerHTML = ''; $('#appRoot').style.display = '';
      renderForceChange();
      return;
    }
    await reload();
    const rawTarget = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
    const target = rawTarget === 'hub' ? 'console' : rawTarget;
    CURRENT = (target && byId(target)) ? target : (isPlatform() ? (typeof pdFirstAllowed === 'function' ? pdFirstAllowed() : 'pdash') : 'dashboard');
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
    TOKEN = ''; CTX = null; USER = null; DB = {}; BRAND = null;
    renderLogin();
    loadPublicBrand().then(() => { if (!TOKEN) renderLogin(); });
    toast('已退出登录');
  } else {
    toast('当前账号：' + (CTX && CTX.user ? CTX.user.username + ' · ' + CTX.user.role : '') + '（Shift+点击头像可退出）');
  }
});
