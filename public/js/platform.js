/* 智讯云播 · 平台运营控制台（P0）
   ------------------------------------------------------------
   这些页面只对平台超管可见（MODULES 里 platformOnly: true）。
   为什么单独一个文件而不是继续堆在 app.js 里：
     app.js 已经 4000+ 行，再塞大盘/订单/账单/公告四个页面会让「按模块找代码」
     彻底失效。这里只依赖 app.js 暴露的全局工具（$ / api / esc / toast / openForm…），
     不反向依赖，加载顺序放在 app.js 之后即可。
   口径说明：所有金额、时长、消耗都来自后端 lib/platform-insights.js，
   前端只做展示与筛选，不在浏览器里二次计算，避免两套口径。 */

/* ---------------- 通用小工具 ---------------- */

const PD = {
  from: '', to: '',
  data: null,
  loading: false,
  orders: { data: null, q: '', status: 'all', tenantId: '', from: '', to: '' },
  bills: { data: null, from: '', to: '', tenantId: '' },
  audit: { data: null, q: '', module: '', action: '', role: '', tenantId: '', from: '', to: '', offset: 0 },
  ann: null,
  tenantDetail: null,
  oemTab: 'brands',
  admins: { data: null },
  sessions: { data: null },
  ops: { data: null, selfReg: null },
  analytics: { data: null, months: 6 },
};

/* ---------------- 首次加载守卫（2026-12-08 修复） ----------------
   背景：8 个平台页 bind 时不触发 load，永远停在「加载中…」；审计页 bind 无条件
   load，load 完 render 又 bind，形成无限请求循环；快速切页时旧响应还会覆盖当前页。
   规则：bind 只调 pdEnsureLoad——无数据或数据过期（>30 秒）且无在途请求才真正加载；
   load 内部用 pdTrackLoad 登记在途请求与序号，render/报错前用 pdIsCurrent 确认
   仍停留在本页且没有更新的请求，旧响应只更新缓存、不动界面。 */
const PD_FRESH_MS = 30000;
const PD_LOAD_STATE = {};
function pdLoadState(key) {
  return PD_LOAD_STATE[key] || (PD_LOAD_STATE[key] = { inflight: null, loadedAt: 0, seq: 0 });
}
function pdEnsureLoad(key, hasData, loader) {
  const st = pdLoadState(key);
  if (st.inflight) return st.inflight;
  if (hasData && Date.now() - st.loadedAt < PD_FRESH_MS) return null;
  return loader();
}
function pdTrackLoad(key, run) {
  const st = pdLoadState(key);
  const seq = ++st.seq;
  const p = (async () => run(seq))();
  st.inflight = p;
  const done = () => { if (st.inflight === p) st.inflight = null; };
  p.then(() => { st.loadedAt = Date.now(); done(); }, done);
  return p;
}
function pdIsCurrent(key, seq, pageId) {
  return CURRENT === pageId && pdLoadState(key).seq === seq;
}
function pdLoadErrorHTML(title, key, e) {
  return '<div class="page-head"><h1>' + esc(title) + '</h1></div>' +
    '<div class="empty">加载失败：' + esc((e && e.message) || e) +
    '<div style="margin-top:12px"><button class="btn primary" data-pd-retry="' + esc(key) + '">重试</button></div></div>';
}
const PD_RETRY_LOADERS = {
  pdash: () => loadPlatformDash(true),
  porders: () => loadPlatformOrders(),
  pbilling: () => loadPlatformBilling(),
  announce: () => loadPlatformAnn(),
  audit: () => loadPlatformAudit(),
  padmins: () => loadPlatformAdmins(),
  psessions: () => loadPlatformSessions(),
  pops: () => loadPlatformOps(),
  analytics: () => loadPlatformAnalytics(true),
};
function pdRetryLoad(key) {
  const fn = PD_RETRY_LOADERS[key];
  return fn ? fn() : null;
}
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest('[data-pd-retry]') : null;
    if (b) pdRetryLoad(b.dataset.pdRetry);
  });
}
/** 查询/刷新按钮加载中禁用，避免连点重复请求（render 后按钮会重建为可用态） */
async function pdBusy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } finally { if (btn) btn.disabled = false; }
}

/* 权限判断：perms 来自后端 /api/me 的 authz（平台超管为全部）。
   注意这只是「按钮显不显示」，真正的闸门在服务端 requirePerm。 */
const pdCan = (perm) => {
  const a = (CTX && CTX.authz) || (USER && USER.authz) || null;
  if (!a) return false;
  if (a.isOwner) return true;
  return Array.isArray(a.perms) && a.perms.includes(perm);
};

const pdToday = () => new Date().toISOString().slice(0, 10);
const pdDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const pdYuan = (n) => '¥' + (Math.round(Number(n || 0) * 100) / 100).toLocaleString('zh-CN');
const pdInt = (n) => Number(n || 0).toLocaleString('zh-CN');
const pdWan = (n) => {
  const v = Number(n || 0);
  if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + ' 万';
  return pdInt(v);
};
const pdPct = (n) => Number(n || 0) + '%';
const pdTime = (iso) => String(iso || '').replace('T', ' ').slice(0, 19);
const pdDay = (iso) => String(iso || '').slice(0, 10);
const pdChannelName = (c) => ({ mock: '线下/模拟', webhook: 'Webhook', alipay: '支付宝', unknown: '未填' }[String(c || '')] || c || '—');
const pdPlanBadge = (p) => {
  const s = String(p || '');
  const cls = s === '试用' ? '' : (s === '专业' || s === '旗舰' ? 'ok' : (s === 'OEM' ? 'warn' : ''));
  return '<span class="badge ' + cls + '">' + esc(s || '—') + '</span>';
};
const pdStatusBadge = (s) => (String(s) === '正常'
  ? '<span class="badge ok">正常</span>'
  : '<span class="badge danger">' + esc(s || '停用') + '</span>');

/** 简易折线/柱状图（纯 SVG，零依赖）：给「近 30 天趋势」用 */
function pdSpark(values, opts) {
  const o = opts || {};
  const list = (Array.isArray(values) ? values : []).map((v) => Number(v) || 0);
  if (!list.length) return '<div class="empty" style="padding:12px">暂无数据</div>';
  const W = o.width || 640;
  const H = o.height || 120;
  const pad = 6;
  const max = Math.max.apply(null, list.concat([1]));
  const step = list.length > 1 ? (W - pad * 2) / (list.length - 1) : 0;
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  const pts = list.map((v, i) => (pad + i * step).toFixed(1) + ',' + y(v).toFixed(1));
  const area = 'M' + pad + ',' + (H - pad) + ' L' + pts.join(' L') + ' L' + (pad + (list.length - 1) * step).toFixed(1) + ',' + (H - pad) + ' Z';
  const color = o.color || '#2f6bff';
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="width:100%;height:' + H + 'px;display:block">' +
    '<path d="' + area + '" fill="' + color + '" opacity=".10"></path>' +
    '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round"></polyline>' +
    '</svg>';
}

/** 按天表格（日期 / 数值列），用于大盘下方「每天一行」的核对视图 */
function pdSeriesTable(series, cols) {
  if (!series || !series.length) return '<div class="empty">账期内没有数据</div>';
  const head = '<tr><th>日期</th>' + (cols || []).map((c) => '<th>' + esc(c.label) + '</th>').join('') + '</tr>';
  const body = series.slice().reverse().map((r) => '<tr><td class="mono">' + esc(r.date) + '</td>' +
    (cols || []).map((c) => '<td>' + esc(fmtSeries(c.key, r[c.key])) + '</td>').join('') + '</tr>').join('');
  return '<div class="table-wrap"><table><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
}
function fmtSeries(key, v) {
  if (key === 'revenue') return pdYuan(v);
  if (key === 'ttsChars') return pdWan(v);
  if (key === 'minutes') return pdInt(v);
  return pdInt(v);
}

/* ================================================================== */
/* P0-1 平台总览大盘                                                    */
/* ================================================================== */

/** 路由守卫：平台页只对平台超管可见；非平台账号（或被进入租户查看时）直接重定向 */
function pdGuard() {
  if (isPlatform()) return true;
  if (typeof navigate === 'function') navigate('dashboard');
  return false;
}

function platformDashHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  if (!PD.data) return '<div class="page-head"><h1>平台总览</h1><p>全站营收、开播、TTS 消耗与到期预警</p></div>' +
    '<div class="empty">加载中…</div>';
  const d = PD.data;
  const t = d.totals || {};
  const alerts = d.alerts || [];
  const alertHTML = alerts.length
    ? '<div class="panel box" style="margin-bottom:16px"><h3 style="margin-top:0">⚡ 今日待办</h3><ul style="margin:0;padding-left:18px;line-height:1.9">' +
      alerts.map((a) => '<li><span class="badge ' + (a.level === 'fail' ? 'danger' : (a.level === 'warn' ? 'warn' : '')) + '">' +
        (a.level === 'fail' ? '紧急' : (a.level === 'warn' ? '注意' : '提示')) + '</span> ' +
        esc(a.msg) + (a.to ? ' <a href="javascript:void 0" data-pd-go="' + esc(a.to) + '">去处理 →</a>' : '') + '</li>').join('') +
      '</ul></div>'
    : '<div class="panel box" style="margin-bottom:16px"><h3 style="margin-top:0">✅ 今日无待办</h3><p class="muted" style="margin:0">没有到期、欠费或未配置项需要处理。</p></div>';

  const rangeBar = '<div class="toolbar">' +
    '<span class="muted">账期</span><input id="pdFrom" type="date" value="' + esc(PD.from) + '">' +
    '<span class="muted">至</span><input id="pdTo" type="date" value="' + esc(PD.to) + '">' +
    '<button class="btn primary" id="pdQuery">查询</button>' +
    '<button data-pd-range="7">近 7 天</button><button data-pd-range="30">近 30 天</button><button data-pd-range="90">近 90 天</button>' +
    '<span class="muted" style="margin-left:auto">更新于 ' + esc(pdTime(d.generatedAt)) + ' · 版本 ' + esc((d.platform || {}).version || '') + '</span></div>';

  const cards = [
    { label: '账期营收', v: pdYuan(t.paidAmount), s: '已支付 ' + (t.paidOrders || 0) + ' 笔 · 待收 ' + pdYuan(t.pendingAmount) },
    { label: '开播中', v: pdInt(t.liveNow), s: '任务 ' + pdInt(t.tasks) + ' 个 · 账期场次 ' + pdInt(t.settledSessions) },
    { label: 'TTS 消耗', v: pdWan(t.ttsChars) + ' 字', s: '成本约 ' + pdYuan(t.cost) + ' · 毛利率 ' + pdPct(t.grossRate) },
    { label: '直播时长', v: (t.liveHours || 0) + ' h', s: '租户合计 ' + pdInt(t.settledSessions) + ' 场' },
    { label: '租户', v: pdInt(t.tenants), s: '正常 ' + pdInt(t.activeTenants) + ' · 试用 ' + pdInt(t.trialTenants) + ' · 停用 ' + pdInt(t.suspended) },
    { label: '账号', v: pdInt(t.users), s: '账期新增 ' + pdInt(t.newUsers) },
    { label: '到期预警', v: pdInt(t.expiring7), s: '7 天内 · 已过期 ' + pdInt(t.expired) },
    { label: '新签租户', v: pdInt(t.newTenants), s: '账期内开通' },
  ];

  const series = d.series || [];
  const expiring = d.expiring || [];
  const expRows = expiring.map((x) => '<tr' + (x.expired ? ' style="background:#fdf2f2"' : (x.daysLeft <= 3 ? ' style="background:#fffbeb"' : '')) + '>' +
    '<td><b>' + esc(x.name) + '</b></td>' +
    '<td>' + pdPlanBadge(x.plan) + '</td>' +
    '<td>' + pdStatusBadge(x.status) + '</td>' +
    '<td>' + (x.expired ? '<span class="badge danger">已过期 ' + Math.abs(x.daysLeft) + ' 天</span>' : '<span class="badge ' + (x.daysLeft <= 3 ? 'warn' : '') + '">剩 ' + x.daysLeft + ' 天</span>') + '</td>' +
    '<td>' + pdInt(x.users) + '</td>' +
    '<td>' + pdYuan(x.paidAmount) + '</td>' +
    '<td class="ops"><button data-pd-grant="' + esc(x.id) + '" data-name="' + esc(x.name) + '">调额度</button>' +
    '<button data-pd-renew="' + esc(x.id) + '" data-name="' + esc(x.name) + '">加时长</button>' +
    '<button data-pd-enter="' + esc(x.id) + '" data-name="' + esc(x.name) + '">进入查看</button></td></tr>').join('');

  const top = d.topTenants || [];
  const topRows = top.map((x, i) => '<tr><td>' + (i + 1) + '</td>' +
    '<td><b>' + esc(x.name) + '</b> ' + pdPlanBadge(x.plan) + (x.liveNow ? ' <span class="badge ok">直播中 ' + x.liveNow + '</span>' : '') + '</td>' +
    '<td>' + pdYuan(x.paidAmount) + '</td><td>' + pdInt(x.paidOrders) + '</td>' +
    '<td>' + pdWan(x.ttsChars) + '</td><td>' + pdInt(x.liveMinutes) + ' 分</td>' +
    '<td>' + (x.daysLeft == null ? '长期' : (x.daysLeft <= 0 ? '<span class="badge danger">已过期</span>' : x.daysLeft + ' 天')) + '</td></tr>').join('');

  const chRows = (t.channels || []).map((c) => '<tr><td>' + esc(pdChannelName(c.channel)) + '</td><td>' + pdInt(c.orders) + '</td><td>' + pdYuan(c.amount) + '</td></tr>').join('');
  const planRows = (t.plans || []).map((p) => '<tr><td>' + pdPlanBadge(p.plan) + '</td><td>' + pdInt(p.tenants) + '</td></tr>').join('');
  const stale = d.staleOrders || [];
  const staleRows = stale.slice(0, 10).map((o) => '<tr><td class="mono">' + esc(o.orderNo) + '</td><td>' + esc(o.tenantName) + '</td>' +
    '<td>' + esc(cut(o.title || '', 18)) + '</td><td>' + pdYuan(o.amountYuan) + '</td>' +
    '<td>' + esc(pdTime(o.createdAt)) + '</td><td><button class="btn mini" data-pd-order-tenant="' + esc(o.tenantId) + '">查看订单</button></td></tr>').join('');

  const hosted = d.hosted || {};
  const hub = d.hub || {};

  return '<div class="page-head"><h1>平台总览</h1><p>全站营收 / 开播 / TTS 消耗 / 到期预警。所有数字按账期实时汇总，口径与对账单一致。</p></div>' +
    rangeBar + alertHTML +
    '<div class="stats">' + cards.map((c) => '<div class="stat"><span>' + esc(c.label) + '</span><b>' + esc(c.v) + '</b><small>' + esc(c.s) + '</small></div>').join('') + '</div>' +
    '<div class="grid2">' +
      '<div class="panel box"><h3 style="margin-top:0">营收趋势</h3>' + pdSpark(series.map((r) => r.revenue), { color: '#2f6bff' }) +
        '<div class="muted" style="font-size:12px;margin-top:6px">' + esc(series.length ? (series[0].date + ' ~ ' + series[series.length - 1].date) : '') + ' · 合计 ' + pdYuan(t.paidAmount) + '</div></div>' +
      '<div class="panel box"><h3 style="margin-top:0">TTS 消耗趋势（字）</h3>' + pdSpark(series.map((r) => r.ttsChars), { color: '#f59e0b' }) +
        '<div class="muted" style="font-size:12px;margin-top:6px">账期合计 ' + pdWan(t.ttsChars) + ' 字 · 成本 ' + pdYuan(t.cost) + '</div></div>' +
    '</div>' +
    '<div class="grid2" style="margin-top:16px">' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">到期预警（' + expiring.length + '）</h3><table><thead><tr><th>租户</th><th>套餐</th><th>状态</th><th>到期</th><th>账号</th><th>累计付费</th><th>操作</th></tr></thead><tbody>' +
        (expRows || '<tr><td colspan="7" class="empty">没有 7 天内到期或已过期的租户</td></tr>') + '</tbody></table></div>' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">营收 TOP 10</h3><table><thead><tr><th>#</th><th>租户</th><th>营收</th><th>订单</th><th>TTS</th><th>时长</th><th>到期</th></tr></thead><tbody>' +
        (topRows || '<tr><td colspan="7" class="empty">账期内还没有订单</td></tr>') + '</tbody></table></div>' +
    '</div>' +
    '<div class="grid2" style="margin-top:16px">' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">收款渠道</h3><table><thead><tr><th>渠道</th><th>笔数</th><th>金额</th></tr></thead><tbody>' +
        (chRows || '<tr><td colspan="3" class="empty">账期内没有收款</td></tr>') + '</tbody></table></div>' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">套餐分布</h3><table><thead><tr><th>套餐</th><th>租户数</th></tr></thead><tbody>' +
        (planRows || '<tr><td colspan="2" class="empty">暂无租户</td></tr>') + '</tbody></table></div>' +
    '</div>' +
    (stale.length ? '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">超时未支付（' + stale.length + '）</h3><table><thead><tr><th>订单号</th><th>租户</th><th>套餐</th><th>金额</th><th>创建时间</th><th>操作</th></tr></thead><tbody>' + staleRows + '</tbody></table></div>' : '') +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">按日明细</h3>' + pdSeriesTable(series, [
      { key: 'orders', label: '订单' }, { key: 'revenue', label: '营收' },
      { key: 'ttsChars', label: 'TTS 字数' }, { key: 'minutes', label: '直播分钟' },
    ]) + '</div>' +
    '<div class="panel box" style="margin-top:16px"><h3 style="margin-top:0">系统状态</h3><div class="muted" style="font-size:13px;line-height:1.9">' +
      'TTS 密钥池：' + (hosted.ttsReady ? '<span class="badge ok">就绪</span>' : '<span class="badge danger">未配置</span>') + '　' +
      'AI 密钥池：' + (hosted.aiReady ? '<span class="badge ok">就绪</span>' : '<span class="badge warn">未配置</span>') + '<br>' +
      '在线直播会话 ' + pdInt(hub.sessions || 0) + ' 个（连麦播放器 ' + pdInt(hub.players || 0) + '）· ' +
      '数据库 ' + (((d.platform || {}).db || {}).docs || 0) + ' 条记录 · 运行 ' + Math.round(((d.platform || {}).uptimeSec || 0) / 60) + ' 分钟<br>' +
      '最近操作：' + ((d.platform || {}).audit || []).slice(0, 4).map((a) => esc(a.username + ' ' + a.action)).join('、') +
    '</div></div>';
}

function bindPlatformDash() {
  const q = $('#pdQuery');
  if (q) q.onclick = () => {
    PD.from = ($('#pdFrom') || {}).value || PD.from;
    PD.to = ($('#pdTo') || {}).value || PD.to;
    pdBusy(q, () => loadPlatformDash(true));
  };
  document.querySelectorAll('[data-pd-range]').forEach((b) => {
    b.onclick = () => {
      const n = Number(b.dataset.pdRange);
      PD.from = pdDaysAgo(n - 1); PD.to = pdToday();
      pdBusy(b, () => loadPlatformDash(true));
    };
  });
  document.querySelectorAll('[data-pd-go]').forEach((b) => { b.onclick = () => navigate(b.dataset.pdGo); });
  document.querySelectorAll('[data-pd-grant]').forEach((b) => { b.onclick = () => openGrantForm(b.dataset.pdGrant, b.dataset.name); });
  document.querySelectorAll('[data-pd-renew]').forEach((b) => { b.onclick = () => openRenewForm(b.dataset.pdRenew, b.dataset.name); });
  document.querySelectorAll('[data-pd-enter]').forEach((b) => { b.onclick = () => enterTenant(b.dataset.pdEnter, b.dataset.name); });
  document.querySelectorAll('[data-pd-order-tenant]').forEach((b) => {
    b.onclick = () => { PD.orders.tenantId = b.dataset.pdOrderTenant; navigate('porders'); };
  });
  pdEnsureLoad('pdash', !!PD.data, () => loadPlatformDash());
}

async function loadPlatformDash(force) {
  if (!PD.from) { PD.from = pdDaysAgo(29); PD.to = pdToday(); }
  // 没有总览权限（如客服只被授予订单只读）→ 直接跳到他有权看的页面；
  // 一个平台页都没权限时停在本页提示，不能 navigate 回 pdash 造成 bind 循环
  if (!pdCan('overview.view')) {
    const target = pdFirstAllowed();
    if (target !== 'pdash') return navigate(target);
    const c = $('#content');
    if (c && CURRENT === 'pdash') {
      c.innerHTML = '<div class="page-head"><h1>平台总览</h1></div><div class="empty">当前账号没有平台页面权限，请联系平台超管授权。</div>';
    }
    return;
  }
  return pdTrackLoad('pdash', async (seq) => {
    try {
      const d = await api('/api/platform/dashboard?from=' + encodeURIComponent(PD.from) + '&to=' + encodeURIComponent(PD.to) + (force ? '&_=' + Date.now() : ''));
      PD.data = d;
      if (pdIsCurrent('pdash', seq, 'pdash')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('pdash', seq, 'pdash')) c.innerHTML = pdLoadErrorHTML('平台总览', 'pdash', e);
    }
  });
}

/* 子管理员的落地页：按第一个有权限的模块跳转 */
function pdFirstAllowed() {
  if (pdCan('overview.view')) return 'pdash';
  if (pdCan('tenant.read')) return 'tenants';
  if (pdCan('money.order.read')) return 'porders';
  if (pdCan('money.bill.read')) return 'pbilling';
  if (pdCan('ops.announce')) return 'announce';
  if (pdCan('ops.health.view')) return 'sessions';
  if (pdCan('ops.ops.view')) return 'pops';
  if (pdCan('admin.manage')) return 'padmins';
  if (pdCan('ops.audit.read')) return 'audit';
  return 'pdash';
}

/** 平台菜单按权限过滤：没权限的模块不显示（后端仍会拦） */
const PD_MODULE_PERM = {
  pdash: 'overview.view',
  tenants: 'tenant.read',
  porders: 'money.order.read',
  pbilling: 'money.bill.read',
  announce: 'ops.announce',
  audit: 'ops.audit.read',
  padmins: 'admin.manage',
  psessions: 'ops.health.view',
  pops: 'ops.ops.view',
  oem: 'settings.pay',
  analytics: 'overview.view',
};

/* ---------------- 调额度 / 加时长 弹窗 ---------------- */

function openGrantForm(tenantId, name) {
  if (!tenantId) return toast('缺少租户');
  const body = '<div class="form-grid">' +
    '<div class="field full"><label>租户</label><input value="' + esc(name || tenantId) + '" disabled></div>' +
    '<div class="field"><label>直播时长（小时，正数发放 / 负数扣减）</label><input id="g_hours" type="number" step="0.5" placeholder="0"></div>' +
    '<div class="field"><label>合成字数（正数发放 / 负数扣减）</label><input id="g_chars" type="number" step="100" placeholder="0"></div>' +
    '<div class="field"><label>算力</label><input id="g_compute" type="number" placeholder="0"></div>' +
    '<div class="field"><label>点数</label><input id="g_points" type="number" placeholder="0"></div>' +
    '<div class="field"><label>套餐</label><select id="g_plan"><option value="">不调整</option>' +
      ['试用', '标准', '专业', '旗舰', '企业', 'OEM'].map((p) => '<option>' + esc(p) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>加时长（天，负数可缩短）</label><input id="g_days" type="number" placeholder="0"></div>' +
    '<div class="field full"><label>调整原因（写入客户账本，客户可见）</label><input id="g_reason" placeholder="如：双十一活动补贴 / 补偿断线 2 小时"></div>' +
    '</div><div class="tip" style="margin-top:10px">调额度会立即写入客户账本（类型「管理员调整」）并给客户发一条站内通知，操作会记入审计日志。扣减不会让余额变成负数。</div>';
  openModal('调整额度 / 加时长 · ' + (name || tenantId), body, [
    { label: '取消', run: closeModal },
    {
      label: '确认调整', cls: 'primary', run: async () => {
        const val = (id) => Number((($('#' + id) || {}).value || '0').trim() || 0);
        const payload = {
          tenantId,
          grants: { hours: val('g_hours'), chars: val('g_chars'), compute: val('g_compute'), points: val('g_points') },
          plan: (($('#g_plan') || {}).value || '').trim(),
          addDays: val('g_days'),
          reason: (($('#g_reason') || {}).value || '').trim(),
        };
        if (!payload.reason) return toast('请填写调整原因');
        const any = Object.keys(payload.grants).some((k) => payload.grants[k]) || payload.plan || payload.addDays;
        if (!any) return toast('请至少填写一项要调整的内容');
        try {
          const r = await api('/api/platform/grant', 'POST', payload);
          closeModal();
          toast(r.msg || '已调整');
          PD.data = null;
          await loadPlatformDash(true);
        } catch (e) { toast(e.message); }
      }
    }
  ]);
}

function openRenewForm(tenantId, name) {
  openForm('加时长 · ' + (name || tenantId), [
    F('days', '延长天数（负数可缩短）', 'number'),
    F('plan', '同时改为套餐', 'select', ['不调整', '试用', '标准', '专业', '旗舰', '企业', 'OEM']),
    F('reason', '续期原因', 'text', [], true),
  ], { days: 30, plan: '不调整', reason: '客户续费' }, async (v) => {
    const payload = {
      tenantId, addDays: Number(v.days) || 0,
      plan: v.plan === '不调整' ? '' : v.plan,
      reason: v.reason || '客户续费',
    };
    if (!payload.addDays && !payload.plan) throw new Error('请填写天数或选择套餐');
    const r = await api('/api/platform/grant', 'POST', payload);
    toast(r.msg || '已续期');
    PD.data = null;
    await loadPlatformDash(true);
  });
}

/* ================================================================== */
/* P0-2 全站订单                                                        */
/* ================================================================== */

function platformOrdersHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.orders.data;
  const f = PD.orders;
  const rangeBar = '<div class="toolbar">' +
    '<input class="search" id="poQ" placeholder="搜订单号 / 租户 / 套餐 / 交易号" value="' + esc(f.q) + '">' +
    '<select id="poStatus"><option value="all"' + (f.status === 'all' ? ' selected' : '') + '>全部状态</option>' +
      '<option value="paid"' + (f.status === 'paid' ? ' selected' : '') + '>已支付</option>' +
      '<option value="pending"' + (f.status === 'pending' ? ' selected' : '') + '>待支付</option></select>' +
    '<select id="poTenant"><option value="">全部租户</option>' +
      (PD.tenantOptions || []).map((t) => '<option value="' + esc(t.id) + '"' + (f.tenantId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>').join('') + '</select>' +
    '<input id="poFrom" type="date" value="' + esc(f.from) + '"><span class="muted">至</span><input id="poTo" type="date" value="' + esc(f.to) + '">' +
    '<button class="btn primary" id="poQuery">查询</button>' +
    '<button id="poExport">导出 CSV</button>' +
    '<button id="poAll">全部历史</button></div>';
  if (!d) return '<div class="page-head"><h1>全站订单</h1><p>跨租户订单流水与收款核对</p></div>' + rangeBar + '<div class="empty">加载中…</div>';
  const s = d.summary || {};
  const rows = (d.items || []).map((o) => '<tr>' +
    '<td class="mono" style="font-size:12px">' + esc(o.orderNo) + '</td>' +
    '<td><b>' + esc(o.tenantName) + '</b><div class="muted" style="font-size:11px">' + esc(o.username || '') + '</div></td>' +
    '<td>' + esc(cut(o.title || '', 20)) + '<div class="muted" style="font-size:11px">' + esc(o.packageId || '') + '</div></td>' +
    '<td style="text-align:right"><b>' + pdYuan(o.amountYuan) + '</b></td>' +
    '<td>' + (o.status === 'paid' ? '<span class="badge ok">已支付</span>' : '<span class="badge warn">待支付</span>') + '</td>' +
    '<td>' + esc(pdChannelName(o.channel)) + '</td>' +
    '<td class="mono" style="font-size:12px">' + esc(pdTime(o.createdAt)) + '</td>' +
    '<td class="mono" style="font-size:12px">' + esc(o.paidAt ? pdTime(o.paidAt) : '—') + '</td>' +
    '<td class="ops">' + (o.status === 'paid'
      ? '<button data-po-tenant="' + esc(o.tenantId) + '">进入租户</button>'
      : '<button class="primary" data-po-settle="' + esc(o.orderNo) + '" data-po-tid="' + esc(o.tenantId) + '" data-po-name="' + esc(o.tenantName) + '">线下核销</button>') +
    '</td></tr>').join('');
  return '<div class="page-head"><h1>全站订单</h1><p>跨租户订单流水；线下收款后可在此直接核销（等同支付回调入账）</p></div>' + rangeBar +
    '<div class="stats">' +
      '<div class="stat"><span>订单数</span><b>' + pdInt(s.count) + '</b><small>已支付 ' + pdInt(s.paid) + ' · 待支付 ' + pdInt(s.pending) + '</small></div>' +
      '<div class="stat"><span>已收款</span><b>' + pdYuan(s.paidAmount) + '</b><small>账期内</small></div>' +
      '<div class="stat"><span>待收款</span><b>' + pdYuan(s.pendingAmount) + '</b><small>账期内未支付</small></div>' +
    '</div>' +
    '<div class="table-wrap"><table><thead><tr><th>订单号</th><th>租户 / 下单人</th><th>套餐</th><th>金额</th><th>状态</th><th>渠道</th><th>创建</th><th>支付</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="9" class="empty">没有符合条件的订单</td></tr>') + '</tbody></table></div>' +
    '<div class="tip">默认只看最近 90 天。核销会写入租户账本并发通知，操作记入审计；请先确认线下款项已到账。</div>';
}

function bindPlatformOrders() {
  const go = async () => {
    PD.orders.q = (($('#poQ') || {}).value || '').trim();
    PD.orders.status = (($('#poStatus') || {}).value || 'all');
    PD.orders.tenantId = (($('#poTenant') || {}).value || '');
    PD.orders.from = (($('#poFrom') || {}).value || '');
    PD.orders.to = (($('#poTo') || {}).value || '');
    PD.orders.all = false;
    await pdBusy($('#poQuery'), () => loadPlatformOrders());
  };
  if ($('#poQuery')) $('#poQuery').onclick = go;
  if ($('#poQ')) $('#poQ').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  if ($('#poAll')) $('#poAll').onclick = async () => {
    PD.orders.from = ''; PD.orders.to = ''; PD.orders.all = true;
    await pdBusy($('#poAll'), () => loadPlatformOrders());
  };
  if ($('#poExport')) $('#poExport').onclick = () => pdDownload('/api/platform/orders/export.csv?' + pdOrderQuery()).catch(() => {});
  document.querySelectorAll('[data-po-tenant]').forEach((b) => { b.onclick = () => enterTenant(b.dataset.poTenant, ''); });
  document.querySelectorAll('[data-po-settle]').forEach((b) => {
    b.onclick = () => openForm('线下核销 · ' + b.dataset.poName, [
      F('tradeNo', '收款凭证号（可选，如银行流水号）'),
      F('note', '备注（可选，写入审计）'),
    ], { tradeNo: 'OFFLINE_' + Date.now(), note: '平台线下收款核销' }, async (v) => {
      if (!confirm('确认已收到款项，核销订单 ' + b.dataset.poSettle + ' ？核销后客户额度立即到账。')) return;
      const r = await api('/api/platform/orders/settle', 'POST', {
        tenantId: b.dataset.poTid, orderNo: b.dataset.poSettle,
        tradeNo: v.tradeNo || '', note: v.note || '',
      });
      toast(r.msg || '已核销');
      await loadPlatformOrders();
    });
  });
  pdEnsureLoad('porders', !!PD.orders.data, () => loadPlatformOrders());
}

function pdOrderQuery() {
  const f = PD.orders;
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.status) p.set('status', f.status);
  if (f.tenantId) p.set('tenantId', f.tenantId);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.all) p.set('all', '1');
  return p.toString();
}

async function loadPlatformOrders() {
  return pdTrackLoad('porders', async (seq) => {
    try {
      if (!PD.tenantOptions) await loadTenantOptions();
      PD.orders.data = await api('/api/platform/orders?' + pdOrderQuery());
      if (pdIsCurrent('porders', seq, 'porders')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('porders', seq, 'porders')) c.innerHTML = pdLoadErrorHTML('全站订单', 'porders', e);
    }
  });
}

let PD_TENANT_OPTIONS_PROMISE = null;
async function loadTenantOptions() {
  if (PD.tenantOptions) return;
  if (PD_TENANT_OPTIONS_PROMISE) return PD_TENANT_OPTIONS_PROMISE;
  PD_TENANT_OPTIONS_PROMISE = (async () => {
    try {
      const d = await api('/api/platform/overview');
      PLATFORM = d;
      PD.tenantOptions = (d.tenants || []).filter((t) => t.id !== 'platform');
    } catch (e) { PD.tenantOptions = PD.tenantOptions || []; }
  })();
  try { await PD_TENANT_OPTIONS_PROMISE; } finally { PD_TENANT_OPTIONS_PROMISE = null; }
}

/** 带鉴权头的文件下载（fetch → blob，避免 a[href] 丢 Bearer 头） */
async function pdDownload(url, fallbackName) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + TOKEN } });
  if (!r.ok) throw new Error('导出失败（' + r.status + '）');
  pdSaveBlob(await r.blob(), fallbackName, pdFileName(r, fallbackName));
}

/** 真正触发浏览器下载（pdDownload 返回 blob 后调用） */
function pdSaveBlob(blob, fallbackName, respName) {
  try {
    const name = respName || fallbackName || '导出.csv';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('已导出 ' + name);
  } catch (e) { toast(e.message); }
}
/** 解析 Content-Disposition 里的文件名（服务端做了 encodeURIComponent） */
function pdFileName(res, fallback) {
  const cd = res.headers.get('Content-Disposition') || '';
  const m = /filename="?([^";]+)"?/.exec(cd);
  return m ? decodeURIComponent(m[1]) : fallback;
}

/* ================================================================== */
/* P0-3 全站账单                                                        */
/* ================================================================== */

function platformBillingHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.bills.data;
  const f = PD.bills;
  const rangeBar = '<div class="toolbar">' +
    '<input id="pbFrom" type="date" value="' + esc(f.from) + '"><span class="muted">至</span><input id="pbTo" type="date" value="' + esc(f.to) + '">' +
    '<select id="pbTenant"><option value="">全部租户</option>' +
      (PD.tenantOptions || []).map((t) => '<option value="' + esc(t.id) + '"' + (f.tenantId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>').join('') + '</select>' +
    '<button class="btn primary" id="pbQuery">查询</button><button id="pbExport">导出 CSV</button>' +
    '<button data-pb-range="7">近 7 天</button><button data-pb-range="30">近 30 天</button></div>';
  if (!d) return '<div class="page-head"><h1>全站账单</h1><p>按租户 / 按天核对场次、时长与流水</p></div>' + rangeBar + '<div class="empty">加载中…</div>';
  const t = d.totals || {};
  const tenantRows = (d.byTenant || []).map((x) => '<tr>' +
    '<td><b>' + esc(x.name) + '</b> ' + pdPlanBadge(x.plan) + (x.status !== '正常' ? ' <span class="badge danger">停用</span>' : '') + '</td>' +
    '<td>' + pdInt(x.sessions) + '</td><td>' + pdInt(x.settled) + '</td><td>' + pdInt(x.running) + '</td>' +
    '<td>' + pdInt(x.minutes) + '</td><td>' + x.hours + '</td>' +
    '<td>' + pdInt(x.cardsIssued) + '</td><td>' + pdInt(x.cardsRedeemed) + '</td></tr>').join('');
  const dayRows = (d.byDay || []).slice().reverse().map((x) => '<tr><td class="mono">' + esc(x.key) + '</td><td>' + pdInt(x.sessions) + '</td><td>' + pdInt(x.minutes) + '</td><td>' + x.hours + '</td></tr>').join('');
  const ledRows = (d.ledger || []).map((l) => '<tr><td>' + esc(l.type) + '</td><td>' + pdInt(l.count) + '</td><td>' + l.income + '</td><td>' + l.expense + '</td><td><b>' + l.net + '</b></td></tr>').join('');
  const anomRows = (d.anomalies || []).slice(0, 30).map((a) => '<tr><td><span class="badge ' + (a.level === 'warn' ? 'warn' : '') + '">' + esc(a.level) + '</span></td>' +
    '<td>' + esc(a.date) + '</td><td>' + esc(a.tenant) + '</td><td>' + esc(cut(a.task || '', 20)) + '</td><td class="muted">' + esc(a.msg) + '</td></tr>').join('');
  return '<div class="page-head"><h1>全站账单</h1><p>口径：一场 = 一次开播到关播，暂停不计时；进行中的场次不计入已结算合计</p></div>' + rangeBar +
    '<div class="stats">' +
      '<div class="stat"><span>场次</span><b>' + pdInt(t.sessions) + '</b><small>已结算 ' + pdInt(t.settledSessions) + ' · 进行中 ' + pdInt(t.runningSessions) + '</small></div>' +
      '<div class="stat"><span>总时长</span><b>' + (t.hours || 0) + ' h</b><small>' + pdInt(t.minutes) + ' 分钟 · 平均 ' + pdInt(t.avgMinutes) + ' 分/场</small></div>' +
      '<div class="stat"><span>流水收入</span><b>' + pdInt(t.income) + '</b><small>支出 ' + pdInt(t.expense) + '</small></div>' +
      '<div class="stat"><span>卡密</span><b>' + pdInt(t.cardsIssued) + ' 张</b><small>已核销 ' + pdInt(t.cardsRedeemed) + '</small></div>' +
    '</div>' +
    '<div class="panel table-wrap"><h3 style="margin-top:0">按租户</h3><table><thead><tr><th>租户</th><th>场次</th><th>已结算</th><th>进行中</th><th>分钟</th><th>小时</th><th>发卡</th><th>核销</th></tr></thead><tbody>' +
    (tenantRows || '<tr><td colspan="8" class="empty">没有数据</td></tr>') + '</tbody></table></div>' +
    '<div class="grid2" style="margin-top:16px">' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">按日</h3><table><thead><tr><th>日期</th><th>场次</th><th>分钟</th><th>小时</th></tr></thead><tbody>' +
        (dayRows || '<tr><td colspan="4" class="empty">账期内没有场次</td></tr>') + '</tbody></table></div>' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">流水汇总</h3><table><thead><tr><th>类型</th><th>笔数</th><th>收入</th><th>支出</th><th>净额</th></tr></thead><tbody>' +
        (ledRows || '<tr><td colspan="5" class="empty">账期内没有流水</td></tr>') + '</tbody></table></div>' +
    '</div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">异常项（' + (d.anomalies || []).length + '）</h3><table><thead><tr><th>级别</th><th>日期</th><th>租户</th><th>任务</th><th>说明</th></tr></thead><tbody>' +
    (anomRows || '<tr><td colspan="5" class="empty">没有异常项</td></tr>') + '</tbody></table></div>';
}

function bindPlatformBilling() {
  const go = async () => {
    PD.bills.from = (($('#pbFrom') || {}).value || '');
    PD.bills.to = (($('#pbTo') || {}).value || '');
    PD.bills.tenantId = (($('#pbTenant') || {}).value || '');
    await pdBusy($('#pbQuery'), () => loadPlatformBilling());
  };
  if ($('#pbQuery')) $('#pbQuery').onclick = go;
  if ($('#pbExport')) $('#pbExport').onclick = () => pdDownload('/api/platform/billing/export.csv?' + pbBillingQuery()).catch(() => {});
  document.querySelectorAll('[data-pb-range]').forEach((b) => {
    b.onclick = async () => {
      const n = Number(b.dataset.pbRange);
      PD.bills.from = pdDaysAgo(n - 1); PD.bills.to = pdToday();
      await pdBusy(b, () => loadPlatformBilling());
    };
  });
  pdEnsureLoad('pbilling', !!PD.bills.data, () => loadPlatformBilling());
}

function pbBillingQuery() {
  const f = PD.bills;
  const p = new URLSearchParams();
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.tenantId) p.set('tenantId', f.tenantId);
  return p.toString();
}

async function loadPlatformBilling() {
  return pdTrackLoad('pbilling', async (seq) => {
    try {
      if (!PD.bills.from) { PD.bills.from = pdDaysAgo(29); PD.bills.to = pdToday(); }
      if (!PD.tenantOptions) await loadTenantOptions();
      PD.bills.data = await api('/api/platform/billing?' + pbBillingQuery());
      if (pdIsCurrent('pbilling', seq, 'pbilling')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('pbilling', seq, 'pbilling')) c.innerHTML = pdLoadErrorHTML('全站账单', 'pbilling', e);
    }
  });
}

/* ================================================================== */
/* P0-4 公告群发                                                        */
/* ================================================================== */

function platformAnnHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.ann || { items: [] };
  const items = d.items || [];
  const rows = items.map((a) => '<tr>' +
    '<td><b>' + esc(a.title) + '</b><div class="muted" style="font-size:12px;max-width:420px;white-space:pre-wrap">' + esc(cut(a.content, 120)) + '</div></td>' +
    '<td>' + (a.level === '重要' ? '<span class="badge warn">重要</span>' : (a.level === '紧急' ? '<span class="badge danger">紧急</span>' : '<span class="badge">普通</span>')) + '</td>' +
    '<td>' + esc({ all: '全体租户', trial: '试用租户', paid: '付费租户', selected: '指定租户' }[a.audience] || a.audience) + '</td>' +
    '<td>' + pdInt(a.delivered) + '</td>' +
    '<td>' + esc(pdTime(a.createdAt)) + '</td>' +
    '<td>' + esc(a.createdBy || '—') + '</td>' +
    '<td class="ops"><button class="danger" data-ann-del="' + esc(a.id) + '" data-ann-title="' + esc(a.title) + '">撤回</button></td></tr>').join('');
  return '<div class="page-head"><h1>公告群发</h1><p>向全体 / 试用 / 付费 / 指定租户发布站内公告；租户点右上角「通知」即可看到</p></div>' +
    '<div class="panel box" style="margin-bottom:16px"><div class="form-grid">' +
      '<div class="field full"><label>标题</label><input id="annTitle" placeholder="如：12 月 20 日 02:00 系统升级公告"></div>' +
      '<div class="field full"><label>正文</label><textarea id="annContent" rows="5" placeholder="写清楚影响范围与客户需要做什么。纯文本，支持换行。"></textarea></div>' +
      '<div class="field"><label>级别</label><select id="annLevel"><option>普通</option><option>重要</option><option>紧急</option></select></div>' +
      '<div class="field"><label>接收人群</label><select id="annAudience"><option value="all">全体正常租户</option><option value="trial">试用租户</option><option value="paid">付费租户</option><option value="selected">指定租户</option></select></div>' +
      '<div class="field full" id="annTargetsWrap" style="display:none"><label>指定租户（可多选，按住 Ctrl/⌘）</label><select id="annTargets" multiple size="6" style="height:auto">' +
        (PD.tenantOptions || []).map((t) => '<option value="' + esc(t.id) + '">' + esc(t.name) + '（' + esc(t.plan) + '）</option>').join('') + '</select></div>' +
    '</div><div class="toolbar" style="margin-top:12px"><button class="btn primary" id="annSend">发布公告</button>' +
    '<span class="muted">发布即刻对目标租户可见；撤回后租户侧立即消失（已读记录保留在本地）。</span></div></div>' +
    '<div class="panel table-wrap"><h3 style="margin-top:0">已发布（' + items.length + '）</h3><table><thead><tr><th>标题 / 正文</th><th>级别</th><th>人群</th><th>送达</th><th>发布时间</th><th>发布人</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="7" class="empty">还没有发布过公告</td></tr>') + '</tbody></table></div>';
}

function bindPlatformAnn() {
  const sel = $('#annAudience');
  if (sel) sel.onchange = () => {
    const w = $('#annTargetsWrap');
    if (w) w.style.display = sel.value === 'selected' ? '' : 'none';
  };
  if ($('#annSend')) $('#annSend').onclick = async () => {
    const title = (($('#annTitle') || {}).value || '').trim();
    const content = (($('#annContent') || {}).value || '').trim();
    if (title.length < 2) return toast('请填写公告标题');
    if (!content) return toast('请填写公告正文');
    const audience = (($('#annAudience') || {}).value || 'all');
    let targets = '';
    if (audience === 'selected') {
      const selEl = $('#annTargets');
      const picked = selEl ? Array.from(selEl.selectedOptions).map((o) => o.value) : [];
      if (!picked.length) return toast('请选择接收租户');
      targets = picked.join(',');
    }
    if (!confirm('确认发布给' + ({ all: '全部正常租户', trial: '全部试用租户', paid: '全部付费租户', selected: '指定租户' }[audience]) + '？')) return;
    try {
      const r = await api('/api/platform/announcements', 'POST', { title, content, level: (($('#annLevel') || {}).value || '普通'), audience, targets });
      toast(r.msg || '已发布');
      await loadPlatformAnn();
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-ann-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('撤回公告「' + b.dataset.annTitle + '」？撤回顾客侧将立即看不到。')) return;
      try { await api('/api/platform/announcements/' + b.dataset.annDel, 'DELETE'); toast('已撤回'); await loadPlatformAnn(); }
      catch (e) { toast(e.message); }
    };
  });
  if (!PD.ann) pdEnsureLoad('announce', false, () => loadPlatformAnn());
}

async function loadPlatformAnn() {
  return pdTrackLoad('announce', async (seq) => {
    try {
      if (!PD.tenantOptions) await loadTenantOptions();
      PD.ann = await api('/api/platform/announcements');
      if (pdIsCurrent('announce', seq, 'announce')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('announce', seq, 'announce')) c.innerHTML = pdLoadErrorHTML('公告群发', 'announce', e);
    }
  });
}

/* ================================================================== */
/* P0-5 审计日志（筛选 + 导出，替换原来的「只能看最近 300 条」）         */
/* ================================================================== */

function platformAuditHTML() {
  const d = PD.audit.data;
  const f = PD.audit;
  const isPlat = isPlatform();
  const filterBar = '<div class="toolbar">' +
    '<input class="search" id="paQ" placeholder="搜操作人 / 对象 / 详情 / IP" value="' + esc(f.q) + '">' +
    '<select id="paModule"><option value="">全部模块</option>' + ((d && d.modules) || []).map((m) => '<option' + (f.module === m ? ' selected' : '') + '>' + esc(m) + '</option>').join('') + '</select>' +
    '<select id="paAction"><option value="">全部操作</option>' + ((d && d.actions) || []).slice(0, 120).map((a) => '<option' + (f.action === a ? ' selected' : '') + '>' + esc(a) + '</option>').join('') + '</select>' +
    '<input id="paFrom" type="date" value="' + esc(f.from) + '"><span class="muted">至</span><input id="paTo" type="date" value="' + esc(f.to) + '">' +
    (isPlat ? '<select id="paTenant"><option value="">全部租户</option>' + (PD.tenantOptions || []).map((t) => '<option value="' + esc(t.id) + '"' + (f.tenantId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>').join('') + '</select>' : '') +
    '<button class="btn primary" id="paQuery">查询</button><button id="paExport">导出 CSV</button><button id="paReset">重置</button></div>';
  if (!d) return '<div class="page-head"><h1>审计日志</h1><p>谁在什么时候做了什么操作</p></div>' + filterBar + '<div class="empty">加载中…</div>';
  const items = d.items || [];
  const rows = items.map((a) => '<tr>' +
    '<td class="mono" style="font-size:12px">' + esc(pdTime(a.at)) + '</td>' +
    (isPlat ? '<td>' + esc(a.tenantName || '-') + '</td>' : '') +
    '<td>' + esc(a.username || '-') + '<div class="muted" style="font-size:11px">' + esc(a.role || '') + '</div></td>' +
    '<td>' + esc(a.module || '-') + '</td>' +
    '<td><b>' + esc(a.action || '-') + '</b></td>' +
    '<td class="mono">' + esc(cut(a.target || '', 36)) + '</td>' +
    '<td class="muted">' + esc(cut(a.detail || '', 70)) + '</td>' +
    '<td class="mono">' + esc(cut(a.ip || '-', 18)) + '</td></tr>').join('');
  const cols = isPlat ? 8 : 7;
  return '<div class="page-head"><h1>审计日志</h1><p>平台超管可看全部租户并按条件筛选导出；企业管理员只能看到本企业</p></div>' + filterBar +
    '<div class="muted" style="margin:6px 0 10px;font-size:12px">共 ' + pdInt(d.total) + ' 条匹配，显示最近 ' + items.length + ' 条' + (d.total > items.length ? '（可分页或导出 CSV 看全部）' : '') + '</div>' +
    '<div class="table-wrap"><table><thead><tr><th>时间</th>' + (isPlat ? '<th>租户</th>' : '') + '<th>操作人</th><th>模块</th><th>操作</th><th>对象</th><th>详情</th><th>IP</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="' + cols + '" class="empty">没有符合条件的日志</td></tr>') + '</tbody></table></div>' +
    '<div class="toolbar" style="margin-top:12px"><button id="paPrev"' + (d.offset > 0 ? '' : ' disabled') + '>上一页</button>' +
    '<button id="paNext"' + (d.offset + items.length < d.total ? '' : ' disabled') + '>下一页</button>' +
    '<span class="muted">每页 ' + (d.limit || 300) + ' 条</span></div>';
}

function bindPlatformAudit() {
  const go = async (offset) => {
    PD.audit.q = (($('#paQ') || {}).value || '').trim();
    PD.audit.module = (($('#paModule') || {}).value || '');
    PD.audit.action = (($('#paAction') || {}).value || '');
    PD.audit.from = (($('#paFrom') || {}).value || '');
    PD.audit.to = (($('#paTo') || {}).value || '');
    PD.audit.tenantId = (($('#paTenant') || {}).value || '');
    PD.audit.offset = offset || 0;
    await pdBusy($('#paQuery'), () => loadPlatformAudit());
  };
  if ($('#paQuery')) $('#paQuery').onclick = () => go(0);
  if ($('#paQ')) $('#paQ').onkeydown = (e) => { if (e.key === 'Enter') go(0); };
  if ($('#paReset')) $('#paReset').onclick = async () => {
    PD.audit = { q: '', module: '', action: '', role: '', tenantId: '', from: '', to: '', offset: 0 };
    await loadPlatformAudit();
  };
  if ($('#paExport')) $('#paExport').onclick = () => pdDownload('/api/audit/export.csv?' + pdAuditQuery()).catch(() => {});
  if ($('#paPrev')) $('#paPrev').onclick = () => go(Math.max(0, (PD.audit.data.limit || 300) * Math.floor(PD.audit.offset / (PD.audit.data.limit || 300)) - (PD.audit.data.limit || 300)));
  if ($('#paNext')) $('#paNext').onclick = () => go((PD.audit.offset || 0) + (PD.audit.data.limit || 300));
  pdEnsureLoad('audit', !!PD.audit.data, () => loadPlatformAudit());
}

function pdAuditQuery() {
  const f = PD.audit;
  const p = new URLSearchParams();
  ['q', 'module', 'action', 'role', 'tenantId', 'from', 'to'].forEach((k) => { if (f[k]) p.set(k, f[k]); });
  return p.toString();
}

async function loadPlatformAudit() {
  return pdTrackLoad('audit', async (seq) => {
    try {
      if (!PD.tenantOptions) await loadTenantOptions();
      const p = new URLSearchParams(pdAuditQuery());
      p.set('limit', '300');
      // 首次进入不传任何筛选，避免一打开页面就带上一堆空条件
      const qs = p.toString();
      PD.audit.data = await api('/api/audit' + (qs ? ('?' + qs) : ''));
      if (pdIsCurrent('audit', seq, 'audit')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('audit', seq, 'audit')) c.innerHTML = pdLoadErrorHTML('审计日志', 'audit', e);
    }
  });
}

/* ================================================================== */
/* P1-1 子管理员                                                        */
/* ================================================================== */

function platformAdminsHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.admins.data;
  if (!d) return '<div class="page-head"><h1>平台管理员</h1><p>给运营/客服/运维开子账号，按权限点分权</p></div><div class="empty">加载中…</div>';
  const allPerms = d.allPerms || [];
  const labels = d.permLabels || {};
  const items = d.items || [];
  const rows = items.map((u) => {
    const perms = u.role === '平台超管' ? ['*'] : (u.platformPerms || []);
    const permHTML = u.role === '平台超管'
      ? '<span class="badge ok">全部权限</span>'
      : ((d.roles.find((r) => r.role === u.role) || {}).perms || []);
    const roleBadge = u.role === '平台超管' ? '<span class="badge ok">平台超管</span>' : '<span class="badge warn">' + esc(u.role) + '</span>';
    return '<tr>' +
      '<td><b>' + esc(u.username) + '</b><div class="muted" style="font-size:11px">' + esc(u.name || '') + '</div></td>' +
      '<td>' + roleBadge + '</td>' +
      '<td style="font-size:12px">' + (u.role === '平台超管'
        ? '<span class="muted">不受限</span>'
        : (Array.isArray(permHTML) ? permHTML.map((p) => '<span class="badge" style="margin:1px 2px">' + esc(labels[p] || p) + '</span>').join('') : esc(String(permHTML)))) +
        (u.role !== '平台超管' && perms.length ? '<div class="muted" style="font-size:11px;margin-top:4px">额外授权：' + perms.map((p) => esc(labels[p] || p)).join('、') + '</div>' : '') +
      '</td>' +
      '<td>' + pdStatusBadge(u.status || '启用') + '</td>' +
      '<td class="mono" style="font-size:12px">' + esc(u.lastLoginAt ? pdTime(u.lastLoginAt) : '从未登录') + '</td>' +
      '<td class="ops">' + (u.role === '平台超管'
        ? '<span class="muted">受保护</span>'
        : '<button data-adm-edit="' + esc(u.id) + '">改角色/授权</button>' +
          '<button data-adm-pwd="' + esc(u.id) + '" data-name="' + esc(u.username) + '">重置密码</button>' +
          '<button data-adm-toggle="' + esc(u.id) + '" data-status="' + esc(u.status || '启用') + '">' + ((u.status || '启用') === '启用' ? '停用' : '启用') + '</button>' +
          '<button class="danger" data-adm-del="' + esc(u.id) + '" data-name="' + esc(u.username) + '">删除</button>') +
      '</td></tr>';
  }).join('');
  const roleCards = (d.roles || []).map((r) => '<div class="panel box" style="margin-bottom:10px"><h4 style="margin:0 0 4px">' + esc(r.label) + '</h4>' +
    '<div class="muted" style="font-size:12px;line-height:1.7">' + esc(r.desc) + '</div></div>').join('');
  return '<div class="page-head"><h1>平台管理员</h1><p>「平台超管」拥有全部权限；子管理员按角色默认权限 + 额外授权工作，所有平台接口都会逐个校验</p></div>' +
    '<div class="toolbar"><button class="btn primary" id="admNew">+ 新增子管理员</button><span class="muted">账号首次登录需自行设置新密码（12 位 + 三类字符）</span></div>' +
    '<div class="table-wrap"><table><thead><tr><th>账号</th><th>角色</th><th>权限</th><th>状态</th><th>最近登录</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="6" class="empty">还没有子管理员</td></tr>') + '</tbody></table></div>' +
    '<div class="grid2" style="margin-top:16px"><div>' + roleCards + '</div>' +
    '<div class="panel box"><h3 style="margin-top:0">权限点说明</h3><div class="muted" style="font-size:12px;line-height:1.9">' +
      allPerms.map((p) => '<div><code>' + esc(p) + '</code> ' + esc(labels[p] || '') + '</div>').join('') + '</div></div></div>';
}

function bindPlatformAdmins() {
  const d = PD.admins.data || {};
  const post = async (payload, editingId) => {
    if (editingId) await api('/api/platform/admins/' + encodeURIComponent(editingId), 'PATCH', payload);
    await loadPlatformAdmins();
  };
  if ($('#admNew')) $('#admNew').onclick = () => openSubAdminForm(null);
  document.querySelectorAll('[data-adm-edit]').forEach((b) => {
    b.onclick = () => {
      const hit = (d.items || []).find((x) => x.id === b.dataset.admEdit);
      if (hit) openSubAdminForm(hit);
    };
  });
  document.querySelectorAll('[data-adm-pwd]').forEach((b) => {
    b.onclick = () => openForm('重置密码 · ' + b.dataset.name, [F('password', '新密码（至少 12 位，含三类字符）', 'password', [], true)], {}, async (v) => {
      const r = await api('/api/platform/admins/reset-password', 'POST', { id: b.dataset.admPwd, password: v.password });
      toast(r.msg || '已重置');
    });
  });
  document.querySelectorAll('[data-adm-toggle]').forEach((b) => {
    b.onclick = async () => {
      const next = b.dataset.status === '启用' ? '停用' : '启用';
      if (next === '停用' && !confirm('停用后该账号立即被踢下线且无法登录，确认？')) return;
      try { await post({ status: next }, b.dataset.admToggle); toast('已' + next); }
      catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-adm-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('删除子管理员「' + b.dataset.name + '」？该账号所有会话会立即失效。')) return;
      try { await api('/api/platform/admins/' + encodeURIComponent(b.dataset.admDel), 'DELETE'); toast('已删除'); await loadPlatformAdmins(); }
      catch (e) { toast(e.message); }
    };
  });
  pdEnsureLoad('padmins', !!PD.admins.data, () => loadPlatformAdmins());
}

function openSubAdminForm(existing) {
  const d = PD.admins.data || {};
  const roles = d.roles || [];
  const allPerms = d.allPerms || [];
  const labels = d.permLabels || {};
  const cur = existing || {};
  const body = '<div class="form-grid">' +
    (existing ? '' : '<div class="field"><label>登录账号</label><input id="sa_name" placeholder="4-20 位字母/数字/下划线"></div>' +
      '<div class="field"><label>初始密码</label><input id="sa_pwd" type="password" placeholder="至少 12 位，含三类字符"></div>') +
    '<div class="field"><label>显示名</label><input id="sa_display" value="' + esc(cur.name || '') + '"></div>' +
    '<div class="field"><label>角色</label><select id="sa_role">' +
      roles.map((r) => '<option value="' + esc(r.role) + '"' + (cur.role === r.role ? ' selected' : '') + '>' + esc(r.label) + '</option>').join('') +
    '</select></div>' +
    '</div><div class="tip" style="margin-top:8px">角色默认权限见「平台管理员」页说明；下面勾选的是<b>额外</b>授权（在原角色基础上增加）。</div>' +
    '<div class="form-grid" style="margin-top:8px">' +
      allPerms.map((p) => '<div class="field"><label style="display:flex;gap:6px;align-items:center;font-weight:400">' +
        '<input type="checkbox" class="sa-perm" value="' + esc(p) + '"' + ((cur.platformPerms || []).includes(p) ? ' checked' : '') + '> ' +
        esc(labels[p] || p) + '</label></div>').join('') +
    '</div>';
  openModal(existing ? ('编辑子管理员 · ' + cur.username) : '新增子管理员', body, [
    { label: '取消', run: closeModal },
    {
      label: '保存', cls: 'primary', run: async () => {
        const grants = Array.from(document.querySelectorAll('.sa-perm')).filter((x) => x.checked).map((x) => x.value);
        const role = ($('#sa_role') || {}).value || '';
        try {
          if (existing) {
            await api('/api/platform/admins/' + encodeURIComponent(existing.id), 'PATCH', { role, grants, name: (($('#sa_display') || {}).value || '').trim() });
            toast('已更新');
          } else {
            const r = await api('/api/platform/admins', 'POST', {
              username: (($('#sa_name') || {}).value || '').trim(),
              password: (($('#sa_pwd') || {}).value || ''),
              name: (($('#sa_display') || {}).value || '').trim(),
              role, grants,
            });
            toast(r.msg || '已创建');
          }
          closeModal();
          await loadPlatformAdmins();
        } catch (e) { toast(e.message); }
      }
    }
  ]);
}

async function loadPlatformAdmins() {
  return pdTrackLoad('padmins', async (seq) => {
    try {
      PD.admins.data = await api('/api/platform/admins');
      if (pdIsCurrent('padmins', seq, 'padmins')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('padmins', seq, 'padmins')) c.innerHTML = pdLoadErrorHTML('平台管理员', 'padmins', e);
    }
  });
}

/* ================================================================== */
/* P1-2 在线会话                                                        */
/* ================================================================== */

function platformSessionsHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.sessions.data;
  if (!d) return '<div class="page-head"><h1>在线会话</h1><p>谁在用哪个账号、从哪个 IP 在线；可疑会话可立即踢下线</p></div><div class="empty">加载中…</div>';
  const rows = (d.items || []).map((s) => '<tr>' +
    '<td><b>' + esc(s.tenantName) + '</b>' + (s.impersonate ? '<div class="muted" style="font-size:11px">代查看 → ' + esc(s.dataTenantName) + '</div>' : '') + '</td>' +
    '<td>' + esc(s.username || s.userId) + '<div class="muted" style="font-size:11px">' + esc(s.role || '') + '</div></td>' +
    '<td class="mono" style="font-size:12px">' + esc(s.ip || '—') + '</td>' +
    '<td>' + esc(pdTime(s.seenAt)) + '<div class="muted" style="font-size:11px">闲置 ' + s.idleMinutes + ' 分钟</div></td>' +
    '<td>' + esc(String(s.at || '').slice(0, 10)) + '<div class="muted" style="font-size:11px">第 ' + s.ageDays + ' 天</div></td>' +
    '<td class="ops">' + (d.canManage
      ? '<button class="danger" data-sess-kick="' + esc(s.token) + '" data-name="' + esc(s.username) + '">踢下线</button>' +
        '<button data-sess-kickuser="' + esc(s.userId) + '" data-name="' + esc(s.username) + '">该账号全部下线</button>'
      : '<span class="muted">只读</span>') +
    '</td></tr>').join('');
  const byTenant = (d.byTenant || []).map((x) => '<tr><td>' + esc(x.tenantName) + '</td><td>' + pdInt(x.sessions) + '</td><td>' + pdInt(x.users) + '</td></tr>').join('');
  return '<div class="page-head"><h1>在线会话</h1><p>共 ' + pdInt(d.total) + ' 个有效会话（闲置 30 天或签发满 180 天自动失效）</p></div>' +
    '<div class="toolbar"><button id="sessRefresh">刷新</button>' +
      '<span class="muted">' + (d.canManage ? '踢下线会立即失效，用户需重新登录；操作会记入审计。' : '当前角色只读，无法踢下线。') + '</span></div>' +
    '<div class="table-wrap"><table><thead><tr><th>企业</th><th>账号</th><th>IP</th><th>最近活跃</th><th>登录时间</th><th>操作</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="6" class="empty">当前没有在线会话</td></tr>') + '</tbody></table></div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">按企业分布</h3><table><thead><tr><th>企业</th><th>会话</th><th>账号</th></tr></thead><tbody>' +
    (byTenant || '<tr><td colspan="3" class="empty">暂无</td></tr>') + '</tbody></table></div>';
}

function bindPlatformSessions() {
  if ($('#sessRefresh')) $('#sessRefresh').onclick = () => pdBusy($('#sessRefresh'), () => loadPlatformSessions());
  document.querySelectorAll('[data-sess-kick]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('把「' + b.dataset.name + '」的这个会话踢下线？')) return;
      try { const r = await api('/api/platform/sessions/revoke', 'POST', { token: b.dataset.sessKick }); toast(r.msg || '已下线'); await loadPlatformSessions(); }
      catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-sess-kickuser]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('把「' + b.dataset.name + '」的所有会话都踢下线？')) return;
      try { const r = await api('/api/platform/sessions/revoke', 'POST', { userId: b.dataset.sessKickuser }); toast(r.msg || '已下线'); await loadPlatformSessions(); }
      catch (e) { toast(e.message); }
    };
  });
  pdEnsureLoad('psessions', !!PD.sessions.data, () => loadPlatformSessions());
}

async function loadPlatformSessions() {
  return pdTrackLoad('psessions', async (seq) => {
    try {
      PD.sessions.data = await api('/api/platform/sessions');
      if (pdIsCurrent('psessions', seq, 'psessions')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('psessions', seq, 'psessions')) c.innerHTML = pdLoadErrorHTML('在线会话', 'psessions', e);
    }
  });
}

/* ================================================================== */
/* P1-3 系统运维（备份 / 证书 / 健康 / 存储）                            */
/* ================================================================== */

function pdBytes(n) {
  const v = Number(n || 0);
  if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
  return v + ' B';
}

function platformOpsHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.ops.data;
  if (!d) return '<div class="page-head"><h1>系统运维</h1><p>备份 / 证书 / 健康 / 存储</p></div><div class="empty">加载中…</div>';
  const items = d.items || [];
  const itemRows = items.map((x) => '<tr><td><span class="badge ' + (x.level === 'ok' ? 'ok' : (x.level === 'fail' ? 'danger' : 'warn')) + '">' +
      (x.level === 'ok' ? '正常' : (x.level === 'fail' ? '异常' : '注意')) + '</span> ' + esc(x.title) + '</td>' +
    '<td class="muted" style="font-size:12px">' + esc(x.detail) + '</td>' +
    '<td class="muted" style="font-size:12px">' + esc(x.fix || '') + '</td></tr>').join('');
  const st = d.storage || {};
  const backups = d.backups || [];
  const bRows = backups.map((b) => '<tr><td class="mono" style="font-size:12px">' + esc(b.file) + '</td>' +
    '<td>' + esc(b.humanSize || pdBytes(b.bytes)) + '</td>' +
    '<td>' + esc(b.createdAtLocal || pdTime(b.createdAt)) + '</td>' +
    '<td>' + (b.ok ? '<span class="badge ok">完整</span>' : '<span class="badge danger">异常</span>') + '</td>' +
    '<td>' + (b.counts ? (b.counts.tenants + ' 租户 / ' + (b.counts.docs || 0) + ' 记录') : '—') + '</td>' +
    '<td class="ops"><button data-bk-verify="' + esc(b.file) + '">校验</button></td></tr>').join('');
  const live = d.live || {};
  const sessRows = (live.sessions || []).map((s) => '<tr><td>' + esc(s.name || s.taskId) + '</td><td>' + esc(s.tenantId) + '</td>' +
    '<td>' + esc(s.status) + '</td><td>' + pdInt(s.players) + '</td><td>' + pdInt(s.queueSize) + '</td></tr>').join('');
  const sys = d.system || {};
  return '<div class="page-head"><h1>系统运维</h1><p>' + esc(d.version) + ' · 已运行 ' + Math.round((d.uptimeSec || 0) / 3600) + ' 小时 · 生成于 ' + esc(pdTime(d.at)) + '</p></div>' +
    '<div class="stats">' +
      '<div class="stat"><span>总体状态</span><b>' + (d.overall === 'ok' ? '正常' : (d.overall === 'fail' ? '异常' : '注意')) + '</b><small>失败项 ' + pdInt(d.failCount) + ' 个</small></div>' +
      '<div class="stat"><span>数据库</span><b>' + pdBytes(st.dbSize) + '</b><small>' + pdInt((d.accountsNeedingChange || []).length) + ' 个账号仍用初始口令</small></div>' +
      '<div class="stat"><span>备份</span><b>' + pdInt(st.backupCount) + ' 份</b><small>' + pdBytes(st.backupBytes) + ' · 每天 ' + (d.scheduler && d.scheduler.enabled ? String(d.scheduler.hour).padStart(2, '0') + ':' + String(d.scheduler.minute).padStart(2, '0') : '未启用') + '</small></div>' +
      '<div class="stat"><span>TTS 缓存</span><b>' + pdInt(st.ttsCacheFiles) + ' 个</b><small>' + pdBytes(st.ttsCacheBytes) + '</small></div>' +
      '<div class="stat"><span>日志</span><b>' + pdBytes(st.logsBytes) + '</b><small>logs/ 目录</small></div>' +
      '<div class="stat"><span>在线直播</span><b>' + pdInt((live.hub || {}).sessions) + '</b><small>播放器 ' + pdInt((live.hub || {}).players) + ' 个</small></div>' +
    '</div>' +
    '<div class="grid2">' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">上线检查</h3><table><thead><tr><th>项目</th><th>现状</th><th>怎么修</th></tr></thead><tbody>' +
        (itemRows || '<tr><td colspan="3" class="empty">暂无</td></tr>') + '</tbody></table></div>' +
      '<div class="panel box"><h3 style="margin-top:0">运维操作</h3>' +
        '<div class="toolbar"><button class="btn primary" id="opsBackup">立即备份</button><button id="opsRefresh">刷新</button></div>' +
        '<div class="form-grid" style="margin-top:8px">' +
          '<div class="field"><label>维护模式</label><select id="opsMaint"><option value="0"' + (sys.maintenance ? '' : ' selected') + '>关闭</option><option value="1"' + (sys.maintenance ? ' selected' : '') + '>开启（登录页提示维护中）</option></select></div>' +
          '<div class="field"><label>维护说明（展示给客户）</label><input id="opsMaintNote" value="' + esc(sys.maintenanceNote || '') + '" placeholder="如：今晚 02:00-04:00 升级"></div>' +
          '<div class="field full"><label>平台公告条（登录页顶部，留空不展示）</label><input id="opsNotice" value="' + esc(sys.notice || '') + '"></div>' +
        '</div><div style="margin-top:10px"><button id="opsSaveMeta">保存开关</button></div>' +
        '<div class="tip">维护模式只影响登录页提示与自助注册，不会中止正在进行的直播。</div></div>' +
    '</div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">最近备份（' + backups.length + '）</h3><table><thead><tr><th>文件</th><th>大小</th><th>时间</th><th>状态</th><th>内容</th><th>操作</th></tr></thead><tbody>' +
    (bRows || '<tr><td colspan="6" class="empty">还没有备份文件（可点「立即备份」）</td></tr>') + '</tbody></table></div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">直播会话（最多 50 条）</h3><table><thead><tr><th>任务</th><th>租户</th><th>状态</th><th>播放器</th><th>队列</th></tr></thead><tbody>' +
    (sessRows || '<tr><td colspan="5" class="empty">当前没有直播会话</td></tr>') + '</tbody></table></div>' +
    '<div class="panel box" style="margin-top:16px"><h3 style="margin-top:0">APP 注册入口</h3>' + selfRegHTML() + '</div>' +
    '<div class="panel box" style="margin-top:16px"><h3 style="margin-top:0">证书与安全</h3><div class="muted" style="font-size:13px;line-height:1.9">' +
      '证书：' + esc((d.cert || {}).brief || '—') + '<br>' +
      '证书路径：<code>' + esc((d.cert || {}).certPath || '') + '</code><br>' +
      '字段加密：' + (d.secret && d.secret.enabled ? ('已启用（' + esc(d.secret.source) + '）') : '未启用') + '<br>' +
      '会话策略：闲置 ' + ((d.sessionPolicy || {}).idleDays || 30) + ' 天失效 / 绝对 ' + ((d.sessionPolicy || {}).maxDays || 180) + ' 天 / 连续失败 ' + ((d.sessionPolicy || {}).accountFailLimit || 8) + ' 次锁 ' + ((d.sessionPolicy || {}).accountLockMinutes || 15) + ' 分钟' +
    '</div></div>';
}

/** APP 登录页「免费开通」入口开关：关 = 人工模式，账号由平台开通 */
function selfRegHTML() {
  const r = PD.ops.selfReg;
  if (!r) return '<div class="empty" style="padding:10px">加载中…</div>';
  const canSwitch = typeof pdCan === 'function' ? pdCan('ops.register.switch') : true;
  const state = r.allowSelfRegister
    ? '<span class="badge ok">已开启</span> 任何人可在 APP / 网页登录页自助注册试用'
    : '<span class="badge">已关闭（人工模式）</span> 只显示登录，账号由平台开通';
  return '<div style="font-size:13px;line-height:1.9">当前：' + state + '</div>' +
    (r.maintenance ? '<div class="trial-bar" style="margin-top:8px;background:#fffbeb;border-color:#fde68a;color:#92400e">⚠ 系统处于维护模式：即使开关打开，注册入口也会隐藏，注册接口直接拒绝。</div>' : '') +
    (canSwitch
      ? '<div style="margin-top:10px"><button class="btn primary" id="selfRegToggle">' +
        (r.allowSelfRegister ? '关闭自助注册（转为人工开通）' : '开启自助注册（APP 出现免费开通）') + '</button></div>' +
        '<div class="tip">关闭后：APP/网页登录页不再显示「免费开通」，<code>POST /api/register</code> 直接返回 403；已有的试用租户不受影响。开关变更写审计。</div>'
      : '<div class="tip">当前账号没有「自助注册开关」权限，只能查看状态。</div>');
}

function bindPlatformOps() {
  if ($('#opsRefresh')) $('#opsRefresh').onclick = () => pdBusy($('#opsRefresh'), () => loadPlatformOps());
  if ($('#opsBackup')) $('#opsBackup').onclick = async () => {
    const btn = $('#opsBackup');
    btn.disabled = true; btn.textContent = '备份中…';
    try {
      const r = await api('/api/platform/ops/backup', 'POST', {});
      toast(r.msg || '备份完成');
      await loadPlatformOps();
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '立即备份'; }
  };
  document.querySelectorAll('[data-bk-verify]').forEach((b) => {
    b.onclick = async () => {
      try { const r = await api('/api/platform/ops/backup/verify', 'POST', { file: b.dataset.bkVerify }); toast(r.msg || '校验通过'); }
      catch (e) { toast(e.message); }
    };
  });
  if ($('#selfRegToggle')) $('#selfRegToggle').onclick = async () => {
    const btn = $('#selfRegToggle');
    const next = !(PD.ops.selfReg && PD.ops.selfReg.allowSelfRegister);
    if (!confirm(next ? '开启自助注册？APP 登录页将出现「免费开通」，任何人都能注册试用租户。' : '关闭自助注册？APP 登录页将只保留登录，新账号必须由平台开通。')) return;
    btn.disabled = true;
    try {
      const r = await api('/api/platform/register-switch', 'POST', { allowSelfRegister: next });
      toast(r.msg || '已保存');
      await loadPlatformOps();
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  if ($('#opsSaveMeta')) $('#opsSaveMeta').onclick = async () => {
    try {
      await api('/api/platform/ops/meta', 'POST', {
        maintenance: (($('#opsMaint') || {}).value === '1'),
        maintenanceNote: (($('#opsMaintNote') || {}).value || '').trim(),
        notice: (($('#opsNotice') || {}).value || '').trim(),
      });
      toast('已保存');
      await loadPlatformOps();
    } catch (e) { toast(e.message); }
  };
  pdEnsureLoad('pops', !!PD.ops.data, () => loadPlatformOps());
}

async function loadPlatformOps() {
  return pdTrackLoad('pops', async (seq) => {
    try {
      PD.ops.data = await api('/api/platform/ops');
      // 开关单独一个接口（权限点 ops.register.switch）：没有权限就只显示运维页
      try { PD.ops.selfReg = await api('/api/platform/register-switch'); }
      catch (e) { PD.ops.selfReg = null; }
      if (pdIsCurrent('pops', seq, 'pops')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('pops', seq, 'pops')) c.innerHTML = pdLoadErrorHTML('系统运维', 'pops', e);
    }
  });
}

/* ================================================================== */
/* P2 数据分析：留存 / 试用转化 / 流失预警                                */
/* ================================================================== */

function platformAnalyticsHTML() {
  if (!pdGuard()) return '<div class="empty">正在返回工作台…</div>';
  const d = PD.analytics.data;
  const toolbar = '<div class="toolbar">' +
    '<span class="muted">统计窗口</span>' +
    [3, 6, 12].map((m) => '<button data-an-months="' + m + '"' + (PD.analytics.months === m ? ' class="primary"' : '') + '>' + m + ' 个月</button>').join('') +
    '<button id="anRefresh">刷新</button><button id="anExport">导出 CSV</button>' +
    '<span class="muted" style="margin-left:auto">' + (d ? ('生成于 ' + esc(pdTime(d.generatedAt))) : '') + '</span></div>';
  if (!d) return '<div class="page-head"><h1>数据分析</h1><p>留存、试用转化与流失预警</p></div>' + toolbar + '<div class="empty">加载中…</div>';

  const ret = d.retention || { cohorts: [], overall: { cells: [] } };
  const conv = d.conversion || { totals: {}, cohorts: [], items: [] };
  const churn = d.churn || { items: [], summary: {} };
  const dau = d.dailyActive || [];

  /* --- 留存矩阵 --- */
  const maxOffset = ret.months || 6;
  const headCells = Array.from({ length: maxOffset }, (_, i) => '<th>' + (i === 0 ? '开通月' : ('第 ' + i + ' 月')) + '</th>').join('');
  const retRows = (ret.cohorts || []).map((c) => '<tr><td class="mono"><b>' + esc(c.cohort) + '</b><div class="muted" style="font-size:11px">' + c.size + ' 家</div></td>' +
    c.cells.map((x) => {
      if (x.rate == null) return '<td class="muted" style="text-align:center">—</td>';
      const heat = x.rate >= 70 ? '#dcfce7' : (x.rate >= 40 ? '#fef9c3' : (x.rate > 0 ? '#fee2e2' : '#f8fafc'));
      return '<td style="text-align:center;background:' + heat + '"><b>' + x.rate + '%</b><div class="muted" style="font-size:11px">' + x.active + '/' + c.size + '</div></td>';
    }).join('') + '</tr>').join('');
  const overallRow = (ret.overall.cells || []).map((x) => '<td style="text-align:center"><b>' +
    (x.rate == null || x.base === 0 ? '—' : x.rate + '%') + '</b>' + (x.base ? '<div class="muted" style="font-size:11px">' + x.active + '/' + x.base + '</div>' : '') + '</td>').join('');

  /* --- 试用转化 --- */
  const convRows = (conv.cohorts || []).map((c) => '<tr><td class="mono">' + esc(c.cohort) + '</td><td>' + c.total + '</td><td>' + c.converted + '</td>' +
    '<td><b>' + c.rate + '%</b><div style="height:6px;background:#eef2f7;border-radius:3px;margin-top:4px"><div style="height:6px;width:' + Math.min(100, c.rate) + '%;background:var(--brand);border-radius:3px"></div></div></td></tr>').join('');
  const pendRows = (conv.items || []).filter((x) => !x.converted && x.daysLeft != null && x.daysLeft <= 3).slice(0, 12).map((x) => '<tr>' +
    '<td><b>' + esc(x.name) + '</b></td><td>' + (x.daysLeft <= 0 ? '<span class="badge danger">已过期</span>' : '<span class="badge warn">剩 ' + x.daysLeft + ' 天</span>') + '</td>' +
    '<td>' + pdInt(x.paidOrders) + '</td>' +
    '<td class="ops"><button data-an-grant="' + esc(x.id) + '" data-name="' + esc(x.name) + '">补额度</button>' +
    '<button data-an-enter="' + esc(x.id) + '" data-name="' + esc(x.name) + '">看看在用啥</button></td></tr>').join('');

  /* --- 流失预警 --- */
  const riskRows = (churn.items || []).map((x) => '<tr>' +
    '<td><b>' + esc(x.name) + '</b> ' + pdPlanBadge(x.plan) + '</td>' +
    '<td style="text-align:center"><b style="color:' + (x.level === '高' ? '#b91c1c' : (x.level === '中' ? '#b45309' : '#64748b')) + '">' + x.score + '</b></td>' +
    '<td><span class="badge ' + (x.level === '高' ? 'danger' : (x.level === '中' ? 'warn' : '')) + '">' + esc(x.level) + '</span></td>' +
    '<td class="muted" style="font-size:12px;max-width:320px">' + x.reasons.map((r) => esc(r)).join('；') + '</td>' +
    '<td>' + (x.daysSinceLast == null ? '—' : x.daysSinceLast + ' 天') + '</td>' +
    '<td>' + pdYuan(x.paidTotal) + '</td>' +
    '<td class="muted" style="font-size:12px">' + esc(x.suggestion) + '</td>' +
    '<td class="ops"><button data-an-grant="' + esc(x.id) + '" data-name="' + esc(x.name) + '">调额度</button>' +
    '<button data-an-enter="' + esc(x.id) + '" data-name="' + esc(x.name) + '">进入</button></td></tr>').join('');

  return '<div class="page-head"><h1>数据分析</h1><p>留存、试用转化与流失预警。口径：业务动作 = 开播 / 播报 / 账变 / 下单，只登录不算使用。</p></div>' + toolbar +
    '<div class="stats">' +
      '<div class="stat"><span>试用转化率</span><b>' + (conv.totals.rate || 0) + '%</b><small>' + pdInt(conv.totals.converted) + '/' + pdInt(conv.totals.trials) + ' 家 · 平均 ' +
        (conv.totals.avgDaysToConvert == null ? '—' : conv.totals.avgDaysToConvert + ' 天') + '</small></div>' +
      '<div class="stat"><span>首月留存</span><b>' + (ret.overall.m1 == null ? '—' : ret.overall.m1 + '%') + '</b><small>第 3 月留存 ' + (ret.overall.m3 == null ? '—' : ret.overall.m3 + '%') + '</small></div>' +
      '<div class="stat"><span>高危流失</span><b>' + pdInt(churn.summary.high) + '</b><small>中危 ' + pdInt(churn.summary.mid) + ' · 涉及累计付费 ' + pdYuan(churn.summary.mrrAtRisk) + '</small></div>' +
      '<div class="stat"><span>仍在试用</span><b>' + pdInt(conv.totals.stillTrial) + '</b><small>2 天内到期未转化 ' + pdInt(conv.totals.expiringSoon) + ' 家</small></div>' +
    '</div>' +
    '<div class="panel box"><h3 style="margin-top:0">活跃租户趋势（近 ' + dau.length + ' 天）</h3>' +
      pdSpark(dau.map((x) => x.tenants), { color: '#0ea5e9' }) +
      '<div class="muted" style="font-size:12px">红线以上为有业务动作的租户数；最后一天 ' + pdInt((dau[dau.length - 1] || {}).tenants) + ' 家</div></div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">按月留存（分母 = 该月新开租户数）</h3>' +
      '<table><thead><tr><th>开通月份</th>' + headCells + '</tr></thead><tbody>' +
      (retRows || '<tr><td colspan="' + (maxOffset + 1) + '" class="empty">还没有足够的租户数据</td></tr>') +
      (retRows ? '<tr style="background:#f8fafc"><td><b>整体</b></td>' + overallRow + '</tr>' : '') +
      '</tbody></table></div>' +
    '<div class="grid2" style="margin-top:16px">' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">按开通月转化率</h3><table><thead><tr><th>月份</th><th>试用</th><th>转化</th><th>转化率</th></tr></thead><tbody>' +
        (convRows || '<tr><td colspan="4" class="empty">还没有试用租户</td></tr>') + '</tbody></table></div>' +
      '<div class="panel table-wrap"><h3 style="margin-top:0">临门一脚（3 天内到期未转化）</h3><table><thead><tr><th>租户</th><th>到期</th><th>订单</th><th>操作</th></tr></thead><tbody>' +
        (pendRows || '<tr><td colspan="4" class="empty">没有即将到期且未转化的试用租户</td></tr>') + '</tbody></table></div>' +
    '</div>' +
    '<div class="panel table-wrap" style="margin-top:16px"><h3 style="margin-top:0">流失预警（' + (churn.items || []).length + ' 家 · 按风险分排序）</h3>' +
      '<table><thead><tr><th>租户</th><th>风险分</th><th>等级</th><th>原因</th><th>距上次动作</th><th>累计付费</th><th>建议动作</th><th>操作</th></tr></thead><tbody>' +
      (riskRows || '<tr><td colspan="8" class="empty">没有需要预警的租户，状态都健康</td></tr>') + '</tbody></table></div>' +
    '<div class="tip">风险分只用于排序与提醒，不代表客户一定流失。判据：距上次业务动作天数、近两周用量变化、到期情况、是否付过款、是否有可用账号。</div>';
}

function bindPlatformAnalytics() {
  if ($('#anRefresh')) $('#anRefresh').onclick = () => pdBusy($('#anRefresh'), () => loadPlatformAnalytics(true));
  if ($('#anExport')) $('#anExport').onclick = () => pdDownload('/api/platform/analytics/export.csv?months=' + PD.analytics.months).catch(() => {});
  document.querySelectorAll('[data-an-months]').forEach((b) => {
    b.onclick = () => { PD.analytics.months = Number(b.dataset.anMonths); pdBusy(b, () => loadPlatformAnalytics(true)); };
  });
  document.querySelectorAll('[data-an-grant]').forEach((b) => { b.onclick = () => openGrantForm(b.dataset.anGrant, b.dataset.anName); });
  document.querySelectorAll('[data-an-enter]').forEach((b) => { b.onclick = () => enterTenant(b.dataset.anEnter, b.dataset.anName); });
  pdEnsureLoad('analytics', !!PD.analytics.data, () => loadPlatformAnalytics());
}

async function loadPlatformAnalytics(force) {
  return pdTrackLoad('analytics', async (seq) => {
    try {
      PD.analytics.data = await api('/api/platform/analytics?months=' + PD.analytics.months + (force ? '&_=' + Date.now() : ''));
      if (pdIsCurrent('analytics', seq, 'analytics')) render();
    } catch (e) {
      const c = $('#content');
      if (c && pdIsCurrent('analytics', seq, 'analytics')) c.innerHTML = pdLoadErrorHTML('数据分析', 'analytics', e);
    }
  });
}
