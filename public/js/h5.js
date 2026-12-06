/* ==========================================================================
   智讯云播 · AI 直播语音 APP (H5 端核心逻辑)
   直连多租户后端 API (/api/*) + 云播控指令流 (/ws/live)
   ========================================================================== */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const cut = (v, n) => {
    const s = String(v == null ? '' : v);
    return s.length > n ? s.slice(0, n) + '…' : s;
  };
  const fmtTime = (iso) => {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').slice(0, 16);
  };

  /* 线性 SVG 图标集（同线宽 1.8、同圆角，替代 emoji 功能图标） */
  const ic = (p) => '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const IC = {
    mic: ic('<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>'),
    card: ic('<rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/>'),
    ticket: ic('<path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2.5 2.5 0 0 0 0 5v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2.5 2.5 0 0 0 0-5z"/><path d="M13 5v2M13 11v2M13 17v2"/>'),
    sparkles: ic('<path d="M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15zM5 16l.7 1.6L7.3 18.3l-1.6.7L5 20.6l-.7-1.6-1.6-.7 1.6-.7L5 16z"/>'),
    shield: ic('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>'),
    fileText: ic('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'),
    refresh: ic('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>'),
    repeat: ic('<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'),
    upload: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'),
    download: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'),
    link: ic('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'),
    pencil: ic('<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>'),
    bag: ic('<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>'),
    chart: ic('<line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/>'),
    gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    lock: ic('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
    phone: ic('<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>'),
    list: ic('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'),
    bell: ic('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
    megaphone: ic('<path d="M3 11l18-7v14L3 13v-2z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>'),
    music: ic('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'),
    check: ic('<polyline points="20 6 9 17 4 12"/>'),
    alert: ic('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
    clock: ic('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
    zap: ic('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>'),
    building: ic('<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M8 10h.01M16 10h.01M12 10h.01M8 14h.01M16 14h.01M12 14h.01"/>'),
    package: ic('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>'),
    monitor: ic('<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>'),
    volume: ic('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>'),
    volumeX: ic('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>'),
    radio: ic('<circle cx="12" cy="12" r="2"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14M7.76 16.24a6 6 0 0 1 0-8.49M16.24 7.76a6 6 0 0 1 0 8.49M19.07 4.93a10 10 0 0 1 0 14.14"/>'),
    message: ic('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
    search: ic('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'),
    folder: ic('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
    pause: ic('<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>'),
  };

  /* ---------------- 常量定义（对标小魔推 APP + 帮卖语音） ---------------- */
  const PLATFORMS = ['抖音', '快手', '视频号', '淘宝直播', '拼多多', '京东', '小红书', '美团', 'B站'];
  const LANGUAGES = ['中文', '英语', '日语', '韩语', '泰语', '越南语', '马来语', '印尼语', '西班牙语', '俄语', '法语', '德语'];
  const DIALECTS = ['普通话', '广东', '四川', '河南', '湖南', '湖北', '江西', '山东', '山西', '陕西', '甘肃', '贵州', '云南', '宁夏', '天津', '闽南', '上海'];

  const AUDIO_MODES = [
    { value: '5', name: '全拟人模式', tag: '推荐', desc: '模拟真人语气、随机停顿与语速起伏，防判重更自然' },
    { value: '1', name: '半自由模式', tag: '常用', desc: '按参考话术逐段播报，遇观众提问自动插入 AI 回复' },
    { value: '0', name: '全自由模式', tag: 'AI主讲', desc: 'AI 根据商品卖点与公屏弹幕自主发挥持续讲解' },
    { value: '4', name: '碎片化音频', tag: '降重', desc: 'AI 话术与主/辅实录音频按比例循环交替插播' },
    { value: '3', name: '助播模式', tag: '真人配合', desc: '真人主播主讲，AI 负责进场欢迎、整点报时与捧场互动' },
    { value: '2', name: '关闭模式', tag: '原稿提词', desc: '不改写文案，严格挨句读取原稿与变量词' },
    { value: '6', name: '唠星人模式', tag: '纯互动', desc: '不播固定商品稿，高频回应公屏弹幕活跃气氛' },
    { value: '7', name: '碎音频二创', tag: '切片重组', desc: '将历史音频切片过滤敏感词后二次随机组合播放' },
  ];
  const modeInfo = (val) => AUDIO_MODES.find((m) => m.value === String(val ?? '1')) || AUDIO_MODES[1];

  /* ---------------- 全局应用状态 ---------------- */
  const STATE = {
    token: localStorage.getItem('og_token') || '',
    db: {},
    ctx: null,
    brand: null,
    mustChange: false,
    tab: 'home',          // home | live | studio | mine
    studioSub: 'scripts', // scripts | voices | keywords | greetings
    voiceFilter: { language: '全部', dialect: '全部', source: 'all' },
    activeTaskId: '',
    soundEnabled: true,
    feed: [],             // 直播中控实时互动/播报流
    statement: null,
    platformTenants: [],
  };

  function applyH5Brand(b) {
    if (!b) return;
    STATE.brand = b;
    if (b.name) document.title = b.name + ' · AI 直播语音 APP';
    if (b.primaryColor && /^#[0-9a-fA-F]{3,8}$/.test(b.primaryColor)) {
      document.documentElement.style.setProperty('--brand', b.primaryColor);
    }
  }
  async function loadH5Brand() {
    try {
      const code = new URLSearchParams(location.search).get('brand') || '';
      const r = await fetch('/api/brand' + (code ? ('?brand=' + encodeURIComponent(code)) : ''));
      const j = await r.json().catch(() => null);
      if (j && j.code === 200 && j.data) {
        applyH5Brand(j.data);
        if (!STATE.token) renderAuthScreen();
      }
    } catch (e) { /* ignore */ }
  }

  /* ---------------- 云播控 WebSocket 客户端状态 ---------------- */
  const LIVE_WS = {
    ws: null,
    taskId: '',
    connected: false,
    paused: false,
    stopped: true,
    attempt: 0,
    hbTimer: null,
    reconnectTimer: null,
    progressTimer: null,
    fallbackTimer: null,
    audio: new Audio(),
    queue: [],
    current: null,
    playing: false,
    finished: false,
    lastPlayedSeq: 0,
    holdUntil: 0,
    waitBanner: '',
    startedAt: 0,
    estMs: 0,
    progressPct: 0,
    stat: { played: 0, bullets: 0, replies: 0, errors: 0 },
    voiceCap: null,
    duckCtrl: null,
    duckEnabled: false,
    duckDucked: false,
    bgmMixer: null,
    bgmRunning: false,
    pendingReplies: [],
    fragments: [],
  };

  /* ---------------- 基础工具：时钟、Toast、Bottom Sheet、API ---------------- */
  function tickClock() {
    const d = new Date();
    const s = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const el = $('#statusClock');
    if (el) el.textContent = s;
  }
  setInterval(tickClock, 15000);
  tickClock();

  let toastTimer = null;
  function toast(msg) {
    const host = $('#toastHost');
    if (!host) return;
    host.innerHTML = '<div class="app-toast">' + esc(msg) + '</div>';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { host.innerHTML = ''; }, 2600);
  }

  function openSheet(title, bodyHTML, footHTML, onMount) {
    $('#sheetTitle').textContent = title || '详情';
    $('#sheetBody').innerHTML = bodyHTML || '';
    const foot = $('#sheetFoot');
    if (footHTML) {
      foot.style.display = 'flex';
      foot.innerHTML = footHTML;
    } else {
      foot.style.display = 'none';
      foot.innerHTML = '';
    }
    $('#sheetMask').classList.remove('hidden');
    if (typeof onMount === 'function') onMount($('#sheetBody'), foot);
  }

  function closeSheet() {
    $('#sheetMask').classList.add('hidden');
    $('#sheetBody').innerHTML = '';
    $('#sheetFoot').innerHTML = '';
  }

  /* 自定义确认抽屉（替代原生 confirm） */
  function confirmSheet(text, okLabel) {
    return new Promise((resolve) => {
      openSheet('请确认', '<p style="margin:4px 0;line-height:1.7">' + esc(text) + '</p>',
        '<button class="m-btn block" id="cfCancel">取消</button>' +
        '<button class="m-btn primary block" id="cfOk" style="background:linear-gradient(135deg,#f43f5e,#e11d48)">' + esc(okLabel || '确认') + '</button>',
        (body, foot) => {
          foot.querySelector('#cfCancel').onclick = () => { closeSheet(); resolve(false); };
          foot.querySelector('#cfOk').onclick = () => { closeSheet(); resolve(true); };
        });
    });
  }

  /*
   * 原生壳返回键约定（docs/原生壳接入说明.md §2.3）：
   * 壳调用 window.ZX_SHELL_CALLBACK('{"type":"back"}')，
   * 这里返回 'true' 表示「H5 已经处理了」（比如关掉了底部抽屉），壳就不再退出。
   * 必须返回字符串 'true' / 'false'，因为壳是用 evaluateJavascript 读返回值的。
   */
  window.__ZX_ON_BACK__ = function () {
    const mask = $('#sheetMask');
    if (mask && !mask.classList.contains('hidden')) {
      closeSheet();
      return true;
    }
    return false;
  };

  $('#sheetCloseBtn').onclick = closeSheet;
  $('#sheetMask').onclick = (e) => {
    if (e.target.id === 'sheetMask') closeSheet();
  };

  async function api(url, method, data) {
    const r = await fetch(url, {
      method: method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(STATE.token ? { 'Authorization': 'Bearer ' + STATE.token } : {}),
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    const j = await r.json().catch(() => ({ code: 500, msg: '响应解析失败' }));
    if (j.code === 401 && STATE.token) {
      STATE.token = '';
      localStorage.removeItem('og_token');
      stopWsClient();
      renderApp();
      throw new Error(j.msg || '登录已过期，请重新登录');
    }
    if (j.code === 4031) {
      STATE.mustChange = true;
      renderApp();
      throw new Error(j.msg || '首次登录请先修改初始密码');
    }
    if (j.code && j.code !== 200) { maybeQuotaGuide(j.msg); throw new Error(j.msg || '操作失败'); }
    return j.data !== undefined ? j.data : j;
  }

  /** 额度不足统一引导：弹层直达在线购买套餐 */
  const QUOTA_ERR_RE = /余额不足|余额为 0|额度不足|额度已用完/;
  function maybeQuotaGuide(msg) {
    if (!QUOTA_ERR_RE.test(String(msg || ''))) return;
    try {
      openSheet(
        '额度不足',
        `<div style="font-size:13.5px;color:var(--ink-2);line-height:1.7">${esc(msg)}<br>购买套餐或兑换卡密后即可继续使用。</div>`,
        `<button class="m-btn block" id="quotaLater">稍后再说</button><button class="m-btn block primary" id="quotaBuy">去购买套餐</button>`,
        () => {
          $('#quotaLater').onclick = closeSheet;
          $('#quotaBuy').onclick = () => { closeSheet(); openRechargeSheet(); };
        }
      );
    } catch (e) { /* 引导弹层失败不影响原错误提示 */ }
  }

  async function reloadDB(silent) {
    if (!STATE.token) {
      renderApp();
      return;
    }
    try {
      const data = await api('/api/bootstrap');
      STATE.db = data || {};
      STATE.ctx = data.__ctx || null;
      if (STATE.ctx && STATE.ctx.brand) applyH5Brand(STATE.ctx.brand);
      STATE.mustChange = !!(STATE.ctx && STATE.ctx.user && STATE.ctx.user.pwdMustChange);
      const tasks = STATE.db.liveTasks || [];
      if (tasks.length && (!STATE.activeTaskId || !tasks.some((t) => t.id === STATE.activeTaskId))) {
        const running = tasks.find((t) => t.status === '直播中') || tasks[0];
        STATE.activeTaskId = running.id;
      }
      // 音色复刻能力（真实 / 演示），失败不影响主流程
      try { STATE.voiceCap = await api('/api/voice/capabilities'); } catch (e) { STATE.voiceCap = STATE.voiceCap || null; }
      try {
        const fr = await api('/api/live/fragments');
        LIVE_WS.fragments = (fr && fr.items) || [];
      } catch (e) { LIVE_WS.fragments = STATE.db.audioFragments || []; }
      if (STATE.ctx && STATE.ctx.isPlatform) {
        try {
          const ov = await api('/api/platform/overview');
          STATE.platformTenants = ov.tenants || [];
        } catch (e) { /* ignore */ }
      }
      syncChromeStatus();
      try { syncVoiceWatch(); } catch (e) { /* 轮询可视化失败不影响主流程 */ }
      if (!silent) renderApp();
      handleDyAuthReturn();
    } catch (e) {
      if (!silent) toast(e.message);
    }
  }

  /* 抖音 OAuth 回跳处理：回调 302 回 /app?dyAuth=1&dyOk=&dyMsg=，登录态就绪后消费一次 */
  let dyReturnHandled = false;
  function handleDyAuthReturn() {
    if (dyReturnHandled || !STATE.token) return;
    const q = new URLSearchParams(location.search);
    if (q.get('dyAuth') !== '1') return;
    dyReturnHandled = true;
    const ok = q.get('dyOk') === '1';
    const msg = q.get('dyMsg') || (ok ? '授权成功' : '授权未完成');
    q.delete('dyAuth'); q.delete('dyOk'); q.delete('dyMsg');
    const rest = q.toString();
    history.replaceState(null, '', location.pathname + (rest ? '?' + rest : ''));
    switchTab('mine');
    toast(msg);
    openPlatformAuthSheet();
  }

  function activeTask() {
    const list = STATE.db.liveTasks || [];
    return list.find((x) => x.id === STATE.activeTaskId) || list[0] || null;
  }

  function addFeed(tag, text, cls) {
    const d = new Date();
    const ts = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
    STATE.feed.unshift({ ts, tag, text, cls: cls || '' });
    if (STATE.feed.length > 60) STATE.feed.length = 60;
    refreshLiveDomOnly();
  }

  /* ---------------- 复刻进度自动跟随 ----------------
   * 服务端有轮询器（lib/voice-clone-poller.js）在查状态，
   * 前端这边只需要「有训练中的音色就静默刷新一次 bootstrap」，
   * 完成时给一次 toast —— 不用用户守着页面手动点复查。
   */
  let voiceWatchTimer = null;
  let voiceWatchDone = {};   // 已提示过的音色 id，避免重复 toast

  function syncVoiceWatch() {
    const pending = (STATE.db.voiceClones || []).filter((v) => v.mode === 'real' && v.status === '训练中');

    // 完成提示：上一轮在训练中、这一轮完成了
    const nowReady = (STATE.db.voiceClones || []).filter((v) => v.mode === 'real' && v.status === '训练完成' && v.providerVoiceId);
    nowReady.forEach((v) => {
      if (!voiceWatchDone[v.id]) {
        voiceWatchDone[v.id] = 1;
        if (v.trainedAt && (Date.now() - Date.parse(v.trainedAt)) < 120000) {
          toast('音色「' + v.name + '」复刻完成，可以直接开播了');
        }
      }
    });

    if (!pending.length) {
      if (voiceWatchTimer) { clearInterval(voiceWatchTimer); voiceWatchTimer = null; }
      return;
    }
    if (voiceWatchTimer) return;
    voiceWatchTimer = setInterval(async () => {
      if (!STATE.token) { clearInterval(voiceWatchTimer); voiceWatchTimer = null; return; }
      await reloadDB(true);
      syncChromeStatus();
      // 只在音色页重绘，别打断用户正在别的页操作
      if (STATE.tab === 'studio' && STATE.studioSub === 'voices') renderStudioTab();
      syncVoiceWatch();
    }, 15000);
  }

  /* ---------------- 原生壳适配（P1：锁屏不断播 / 常亮 / 浮窗） ---------------- */

  /**
   * 进入直播态：
   *   1) 请求屏幕常亮（Wakelock 或壳的 FLAG_KEEP_SCREEN_ON）
   *   2) 启动静音音频保活，避免移动端锁屏后页面被冻结
   *   3) 通知壳「正在直播」，壳可以据此挂通知栏 / 浮窗
   * 没有壳时自动降级为浏览器能力，不报错。
   */
  function enterLiveShell(task) {
    try {
      if (window.ZX_SHELL && window.ZX_SHELL.enterLive) {
        window.ZX_SHELL.enterLive({
          taskId: task ? task.id : '',
          name: task ? task.name : '',
          platform: task ? task.platform : '',
        }).then((r) => {
          const env = (r && r.env) || {};
          if (!r || !r.wake || !r.wake.ok) {
            // 常亮失败不阻断直播，但要让运营知道
            if (env.inShell === false && !env.pwa) {
              console.info('[shell] 常亮不可用，锁屏可能中断播放');
            }
          }
        }).catch(() => {});
      }
    } catch (e) { /* 壳层异常不影响播控 */ }
  }

  function exitLiveShell() {
    try { if (window.ZX_SHELL && window.ZX_SHELL.exitLive) window.ZX_SHELL.exitLive(); } catch (e) { /* ignore */ }
  }

  function syncChromeStatus() {
    const authTag = $('#deckAuthTag');
    if (authTag) {
      if (STATE.token && STATE.ctx && STATE.ctx.user) {
        authTag.className = 'pill ok';
        authTag.textContent = (STATE.ctx.tenant ? STATE.ctx.tenant.name : '已登录') + ' · ' + STATE.ctx.user.username;
      } else {
        authTag.className = 'pill muted';
        authTag.textContent = '未登录';
      }
    }
    const t = activeTask();
    const isLive = !!(LIVE_WS.connected || (t && t.status === '直播中'));
    const island = $('#dynamicIsland');
    const islandText = $('#islandText');
    const tabDot = $('#tabLiveDot');
    const wsTag = $('#deckWsTag');
    const playerLink = $('#deckPlayerLink');

    if (island && islandText) {
      island.classList.toggle('live-active', isLive);
      islandText.textContent = LIVE_WS.connected ? '云播控直播中' : (isLive ? '任务直播中' : ((STATE.brand && STATE.brand.name) || '智讯云播'));
    }
    if (tabDot) tabDot.style.display = isLive ? 'block' : 'none';
    if (wsTag) {
      wsTag.className = LIVE_WS.connected ? 'pill live' : (isLive ? 'pill ok' : 'pill muted');
      wsTag.textContent = LIVE_WS.connected ? 'WS 实时在线' : (isLive ? '任务运行中' : '待开播');
    }
    if (playerLink) {
      playerLink.href = t ? ('/player.html?taskId=' + encodeURIComponent(t.id)) : '/player.html';
    }
  }

  document.getElementById('heroDetailBtn') && (document.getElementById('heroDetailBtn').onclick = () => openBalanceDetail('直播时长'));
  $$('[data-ledger-type]').forEach((el) => { el.addEventListener('click', () => openBalanceDetail(el.dataset.ledgerType)); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBalanceDetail(el.dataset.ledgerType); } }); });

    /* ==========================================================================
     云播控 WebSocket 引擎（复用服务端 /ws/live 14类下行 + 8类上行协议）
     ========================================================================== */

  function wsSend(obj) {
    if (!LIVE_WS.ws || LIVE_WS.ws.readyState !== 1) return false;
    LIVE_WS.ws.send(JSON.stringify(obj));
    return true;
  }

  function clearPlayTimers() {
    if (LIVE_WS.fallbackTimer) { clearTimeout(LIVE_WS.fallbackTimer); LIVE_WS.fallbackTimer = null; }
    if (LIVE_WS.progressTimer) { clearInterval(LIVE_WS.progressTimer); LIVE_WS.progressTimer = null; }
  }

  function stopWsClient() {
    LIVE_WS.stopped = true;
    LIVE_WS.connected = false;
    LIVE_WS.playing = false;
    LIVE_WS.current = null;
    LIVE_WS.queue = [];
    LIVE_WS.waitBanner = '';
    clearPlayTimers();
    if (LIVE_WS.hbTimer) { clearInterval(LIVE_WS.hbTimer); LIVE_WS.hbTimer = null; }
    if (LIVE_WS.reconnectTimer) { clearTimeout(LIVE_WS.reconnectTimer); LIVE_WS.reconnectTimer = null; }
    try { LIVE_WS.audio.pause(); } catch (e) { /* ignore */ }
    try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    if (LIVE_WS.ws) {
      try { LIVE_WS.ws.close(1000, 'client stop'); } catch (e) { /* ignore */ }
      LIVE_WS.ws = null;
    }
    syncChromeStatus();
    refreshLiveDomOnly();
  }

  function connectWs(taskId) {
    if (!taskId || !STATE.token) return;
    if (LIVE_WS.ws && LIVE_WS.taskId === taskId && LIVE_WS.ws.readyState <= 1) return;
    stopWsClient();
    LIVE_WS.stopped = false;
    LIVE_WS.taskId = taskId;
    LIVE_WS.paused = false;

    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = scheme + '//' + location.host + '/ws/live';
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      toast('WebSocket 初始化失败：' + e.message);
      return;
    }
    LIVE_WS.ws = ws;

    ws.onopen = () => {
      LIVE_WS.connected = true;
      LIVE_WS.attempt = 0;
      wsSend({ type: 'ready', token: STATE.token, taskId });
      LIVE_WS.hbTimer = setInterval(() => wsSend({ type: 'ping' }), 15000);
      syncChromeStatus();
      refreshLiveDomOnly();
    };

    ws.onmessage = (ev) => {
      let frame;
      try { frame = JSON.parse(ev.data); } catch (e) { return; }
      handleWsFrame(frame);
    };

    ws.onclose = () => {
      LIVE_WS.connected = false;
      if (LIVE_WS.hbTimer) { clearInterval(LIVE_WS.hbTimer); LIVE_WS.hbTimer = null; }
      syncChromeStatus();
      refreshLiveDomOnly();
      if (!LIVE_WS.stopped) {
        const delay = Math.min(12000, 1000 * Math.pow(2, LIVE_WS.attempt++));
        LIVE_WS.reconnectTimer = setTimeout(() => connectWs(taskId), delay);
      }
    };
  }

  function handleWsFrame(o) {
    // 壳状态上报：正在播哪一句、什么模式（壳可据此刷新通知栏）
    try {
      if (window.ZX_SHELL && window.ZX_SHELL.reportLive && o) {
        // 本端播放帧统一走 type → 通知栏与浮窗文案跟着一起走
        if (o.type === 'play' || o.type === 'hold' || o.type === 'clock') {
          window.ZX_SHELL.reportLive({
            playing: true,
            seq: o.seq || 0,
            text: String(o.text || '').slice(0, 40),
          });
        }
      }
    } catch (e) { /* ignore */ }

    switch (o.type) {
      case 'hello':
        addFeed('云播控', '握手就绪 · ' + (o.name || o.taskId) + (o.resumed ? '（断线续播）' : ''), '');
        break;
      case 'play':
        if (o.seq <= LIVE_WS.lastPlayedSeq) return;
        if (LIVE_WS.current && LIVE_WS.current.seq === o.seq) return;
        if (LIVE_WS.queue.some((x) => x.seq === o.seq)) return;
        LIVE_WS.queue.push(o);
        playNextInQueue();
        refreshLiveDomOnly();
        break;
      case 'addAudio':
        addFeed('插播入队', (o.kind ? '[' + o.kind + '] ' : '') + (o.text || ''), 'reply');
        break;
      case 'dengdanmu':
        if (o.wait) {
          LIVE_WS.holdUntil = Math.max(LIVE_WS.holdUntil, Date.now() + Number(o.waitMs || 0));
          LIVE_WS.waitBanner = '段末等待对齐 ' + Math.round((o.waitMs || 0) / 1000) + 's：' + (o.reason || '等待弹幕回复合成');
          addFeed('等待对齐', LIVE_WS.waitBanner, 'bullet');
        } else {
          LIVE_WS.waitBanner = '';
        }
        refreshLiveDomOnly();
        break;
      case 'pause':
        LIVE_WS.paused = true;
        try { LIVE_WS.audio.pause(); } catch (e) { /* ignore */ }
        try { if ('speechSynthesis' in window) speechSynthesis.pause(); } catch (e) { /* ignore */ }
        addFeed('播控', '服务端已暂停播报', '');
        refreshLiveDomOnly();
        break;
      case 'resume':
        LIVE_WS.paused = false;
        try { if ('speechSynthesis' in window) speechSynthesis.resume(); } catch (e) { /* ignore */ }
        if (LIVE_WS.current && LIVE_WS.current.url) LIVE_WS.audio.play().catch(() => {});
        addFeed('播控', '服务端已恢复播报', '');
        playNextInQueue();
        refreshLiveDomOnly();
        break;
      case 'nextaudio':
        if (LIVE_WS.current) finishCurrentPlay(LIVE_WS.current, 'skipped');
        break;
      case 'closet':
        addFeed('关播', '云端已结束本场播控', '');
        stopWsClient();
        reloadDB();
        break;
      case 'sendbulletp':
        if (o.replies != null) LIVE_WS.stat.replies = Number(o.replies) || 0;
        refreshLiveDomOnly();
        break;
      case 'sendAudio':
        wsSend({ type: 'pull' });
        break;
      case 'soundfx':
        if (window.LiveAudioTools && window.LiveAudioTools.playSoundEffect) {
          window.LiveAudioTools.playSoundEffect(o.fxId || 'ding', o.volume != null ? o.volume : 0.72);
        }
        addFeed('音效', o.label || o.fxId || 'ding', 'reply');
        break;
      case 'pendingReply':
        if (o.item) {
          LIVE_WS.pendingReplies = [o.item].concat(LIVE_WS.pendingReplies.filter((x) => x.id !== o.item.id)).slice(0, 8);
          addFeed('待确认', (o.item.nickname || '观众') + ' 问：' + (o.item.content || ''), 'bullet');
          refreshLiveDomOnly();
        }
        break;
      case 'error':
        addFeed('异常', (o.code || '') + ' ' + (o.msg || ''), '');
        toast(o.msg || '云播控提示异常');
        break;
    }
  }

  function finishCurrentPlay(f, reason) {
    if (LIVE_WS.finished || LIVE_WS.current !== f) return;
    LIVE_WS.finished = true;
    clearPlayTimers();
    try { LIVE_WS.audio.pause(); } catch (e) { /* ignore */ }
    // 注意：不调用 speechSynthesis.cancel()，防止无语音引擎环境下触发 onerror 递归死循环
    LIVE_WS.lastPlayedSeq = Math.max(LIVE_WS.lastPlayedSeq, f.seq);
    LIVE_WS.stat.played++;
    LIVE_WS.playing = false;
    LIVE_WS.progressPct = 0;
    LIVE_WS.waitBanner = '';
    if (LIVE_WS.bgmMixer && LIVE_WS.bgmRunning) LIVE_WS.bgmMixer.setSpeechActive(false);
    wsSend({
      type: 'played',
      seq: f.seq,
      itemId: f.itemId || '',
      playedMs: Date.now() - LIVE_WS.startedAt,
      reason: reason || 'ended',
    });
    const waitMore = Math.max(0, LIVE_WS.holdUntil - Date.now());
    const pauseMs = Math.max(0, Number(f.pauseMs) || 400) + waitMore;
    if (LIVE_WS.queue.length <= 1) wsSend({ type: 'pull' });
    setTimeout(playNextInQueue, pauseMs);
    refreshLiveDomOnly();
  }

  function playNextInQueue() {
    if (LIVE_WS.paused || LIVE_WS.playing || !LIVE_WS.queue.length) return;
    const f = LIVE_WS.queue.shift();
    LIVE_WS.current = f;
    LIVE_WS.playing = true;
    LIVE_WS.finished = false;
    LIVE_WS.startedAt = Date.now();
    LIVE_WS.estMs = Math.max(2200, Number(f.estMs) || Math.min(14000, String(f.text || '').length * 220));
    LIVE_WS.progressPct = 0;
    if (LIVE_WS.bgmMixer && LIVE_WS.bgmRunning) LIVE_WS.bgmMixer.setSpeechActive(true);

    const isReply = /welcome|follow|thumb|reply|互动|插播|欢迎|关注|点赞|回复/i.test(String(f.kind || f.name || ''));
    addFeed(f.name || f.kind || ('#' + f.seq), f.text || '（音频片段）', isReply ? 'reply' : '');

    LIVE_WS.progressTimer = setInterval(() => {
      const pos = (f.url && LIVE_WS.audio.duration) ? LIVE_WS.audio.currentTime * 1000 : (Date.now() - LIVE_WS.startedAt);
      const dur = (f.url && LIVE_WS.audio.duration) ? LIVE_WS.audio.duration * 1000 : LIVE_WS.estMs;
      LIVE_WS.progressPct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0;
      wsSend({ type: 'progress', seq: f.seq, positionMs: Math.round(pos), durationMs: Math.round(dur) });
      refreshPrompterProgress();
    }, 600);

    if (f.url && STATE.soundEnabled) {
      LIVE_WS.audio.src = f.url;
      LIVE_WS.audio.playbackRate = Math.min(2, Math.max(0.5, Number(f.speed) || 1));
      LIVE_WS.audio.onended = () => finishCurrentPlay(f, 'ended');
      LIVE_WS.audio.onerror = () => {
        LIVE_WS.stat.errors++;
        wsSend({ type: 'error', itemId: f.itemId || '', url: f.url, code: 'MEDIA_ERR' });
        finishCurrentPlay(f, 'error');
      };
      LIVE_WS.audio.play().catch(() => {
        LIVE_WS.fallbackTimer = setTimeout(() => finishCurrentPlay(f, 'timer'), LIVE_WS.estMs);
      });
    } else {
      if (STATE.soundEnabled && 'speechSynthesis' in window && f.text) {
        try {
          const u = new SpeechSynthesisUtterance(f.text);
          u.lang = 'zh-CN';
          u.rate = Math.min(1.8, Math.max(0.7, Number(f.speed) || 1.05));
          u.onend = () => finishCurrentPlay(f, 'tts-end');
          speechSynthesis.speak(u);
        } catch (e) { /* ignore */ }
      }
      LIVE_WS.fallbackTimer = setTimeout(() => finishCurrentPlay(f, 'timer'), LIVE_WS.estMs);
    }
    refreshLiveDomOnly();
  }

  function refreshPrompterProgress() {
    const bar = $('#liveProgFill');
    if (bar) bar.style.width = LIVE_WS.progressPct + '%';
  }

  function refreshLiveDomOnly() {
    if (STATE.tab !== 'live' || !STATE.token || STATE.mustChange) return;
    const box = $('#liveDynamicZone');
    if (box) {
      box.innerHTML = buildLiveDynamicHTML();
      bindLiveDynamicEvents();
    }
  }

  /* ==========================================================================
     视图总控路由：登录 / 强制改密 / 4 大业务 Tab
     ========================================================================== */

  function renderApp() {
    syncChromeStatus();
    const authRoot = $('#authRoot');
    const viewport = $('#viewport');
    const tabbar = $('#tabbar');

    if (!STATE.token) {
      authRoot.style.display = 'block';
      viewport.style.display = 'none';
      tabbar.style.display = 'none';
      renderAuthScreen();
      return;
    }

    if (STATE.mustChange) {
      authRoot.style.display = 'block';
      viewport.style.display = 'none';
      tabbar.style.display = 'none';
      renderForceChangeScreen();
      return;
    }

    authRoot.style.display = 'none';
    viewport.style.display = 'block';
    tabbar.style.display = 'block';

    $$('.tab-btn', tabbar).forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === STATE.tab);
    });

    if (STATE.tab === 'home') renderHomeTab();
    else if (STATE.tab === 'live') renderLiveTab();
    else if (STATE.tab === 'studio') renderStudioTab();
    else if (STATE.tab === 'mine') renderMineTab();
  }

  function switchTab(tab, sub) {
    STATE.tab = tab;
    if (sub) STATE.studioSub = sub;
    $('#viewport').scrollTop = 0;
    renderApp();
  }

  /* ==========================================================================
     登录与 14 天免费注册页 + 强制改密页
     ========================================================================== */

  let authMode = 'login';
  function renderAuthScreen() {
    const root = $('#authRoot');
    const br = STATE.brand || {};
    const bName = br.name || '智讯云播 · 直播语音';
    const bSlogan = br.slogan || '一人控多场 · AI 助播 · 8 种音频编排 · 实时弹幕场控';
    const tr = br.trial || { days: 14, liveHours: 10, ttsChars: 130000 };
    const brandCode = br.code || new URLSearchParams(location.search).get('brand') || '';
    /*
     * 平台开关「允许自助注册试用」默认关（人工模式，账号由平台开通）。
     * 这里以前写的是 `!(br.allowSelfRegister === false)`：
     *   · 品牌还没加载回来（STATE.brand=null）、或品牌来自 bootstrap/登录态快照（旧版没有该字段）
     *     时，undefined !== false → 入口冒出来；
     *   · 同一个 APP 首屏（品牌未回）有入口，等 /api/brand 回来后又消失，
     *     用户看到的就是「有时有、有时没有」。
     * 现在改成白名单：只有明确为 true 才显示，且维护模式下一律隐藏。
     */
    const regOpen = br.allowSelfRegister === true && br.maintenance !== true;
    if (!regOpen && authMode === 'reg') authMode = 'login';
    root.innerHTML = `
      <div class="auth-screen">
        <div class="auth-logo">
          <img src="/icon-192.png" alt="${esc(bName)}">
        </div>
        <h2>${esc(bName)}</h2>
        <p>${esc(bSlogan)}</p>

        <div class="segmented" style="margin-bottom:16px">
          <button class="seg-btn ${authMode === 'login' ? 'active' : ''}" data-amode="login">账号登录</button>
          ${regOpen ? `<button class="seg-btn ${authMode === 'reg' ? 'active' : ''}" data-amode="reg">免费开通(${tr.days || 3}天)</button>` : ''}
        </div>

        ${authMode === 'login' ? `
          <div class="form-field">
            <label>登录账号</label>
            <input class="form-input" id="h5User" value="" placeholder="${regOpen ? '请输入企业账号（新用户点上方「免费开通」）' : '请输入平台开通的企业账号'}">
          </div>
          <div class="form-field">
            <label>登录密码</label>
            <input class="form-input" id="h5Pass" type="password" value="" placeholder="请输入密码">
          </div>
          <button class="m-btn primary block" id="h5LoginBtn" style="margin-top:6px;padding:12px">立即进入 APP</button>

          ${regOpen ? `<div class="demo-quick-box">
            <span>快捷入口（首次使用点上方「免费开通」，即送试用礼包）：</span>
            <div style="display:flex;gap:8px">
              <button class="m-btn sm primary" style="flex:1" id="h5GoRegQuick">30秒免费注册体验</button>
              <button class="m-btn sm" style="flex:1" data-quick="admin">平台超管端 (admin)</button>
            </div>
          </div>` : `<div class="demo-quick-box">
            <span>账号由平台开通，请使用平台发放的账号登录。</span>
            <div style="display:flex;gap:8px">
              <button class="m-btn sm" style="flex:1" data-quick="admin">平台超管端 (admin)</button>
            </div>
          </div>`}
        ` : `
          <div class="form-field">
            <label>企业 / 直播团队名称 *</label>
            <input class="form-input" id="regCompany" placeholder="如：星辰MCN直播基地">
          </div>
          <div class="form-row2">
            <div class="form-field">
              <label>登录账号 *</label>
              <input class="form-input" id="regUser" placeholder="4-20位字母数字">
            </div>
            <div class="form-field">
              <label>联系电话</label>
              <input class="form-input" id="regPhone" placeholder="选填">
            </div>
          </div>
          <div class="form-field">
            <label>设置密码 *（至少 6 位，可用数字）</label>
            <input class="form-input" id="regPass" type="password" placeholder="如：258036（好记的数字即可）">
          </div>
          <button class="m-btn primary block" id="h5RegBtn" style="margin-top:6px;padding:12px">立即开通（赠 ${tr.liveHours || 2}h 时长 + ${tr.ttsChars || 20000} 字）</button>
        `}
      </div>
    `;

    $$('[data-amode]', root).forEach((b) => {
      b.onclick = () => { authMode = b.dataset.amode; renderAuthScreen(); };
    });

    if (authMode === 'login') {
      const doSub = async (u, p) => {
        try {
          const d = await api('/api/login', 'POST', { username: u, password: p });
          STATE.token = d.token;
          localStorage.setItem('og_token', d.token);
          localStorage.removeItem('og_orig');
          STATE.mustChange = !!d.mustChangePassword;
          toast('登录成功，欢迎回来');
          await reloadDB();
        } catch (e) {
          toast(u === 'admin' && e.message.includes('错误') ? '平台超管已修改默认密码，请手动输入登录' : e.message);
        }
      };
      $('#h5LoginBtn').onclick = () => doSub($('#h5User').value.trim(), $('#h5Pass').value);
      ['#h5User', '#h5Pass'].forEach((s) => {
        const el = $(s);
        if (el) el.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('#h5LoginBtn').click(); } };
      });
      if ($('#h5GoRegQuick')) $('#h5GoRegQuick').onclick = () => { authMode = 'reg'; renderAuthScreen(); };
      $$('[data-quick]', root).forEach((b) => {
        b.onclick = () => doSub(b.dataset.quick, '123456');
      });
    } else {
      const doH5Reg = async () => {
        try {
          const d = await api('/api/register', 'POST', {
            companyName: $('#regCompany').value.trim(),
            username: $('#regUser').value.trim(),
            phone: $('#regPhone').value.trim(),
            password: $('#regPass').value,
            brandCode,
          });
          STATE.token = d.token;
          localStorage.setItem('og_token', d.token);
          if (d.brand) applyH5Brand(d.brand);
          toast(`企业开通成功！已送 ${(d.trial && d.trial.liveHours) || 2} 小时试用时长`);
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
      $('#h5RegBtn').onclick = doH5Reg;
      ['#regCompany', '#regUser', '#regPhone', '#regPass'].forEach((s) => {
        const el = $(s);
        if (el) el.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); doH5Reg(); } };
      });
    }
  }

  function renderForceChangeScreen() {
    const root = $('#authRoot');
    const role = (STATE.ctx && STATE.ctx.user && STATE.ctx.user.role) || '';
    const strict = ['平台超管', '超级管理员'].includes(role);
    root.innerHTML = `
      <div class="auth-screen">
        <h2>请先更新初始密码</h2>
        <p>为保障直播间与算力资产安全，首次使用初始密码登录需设置新口令（${strict ? '至少 12 位，包含大小写字母、数字与符号' : '至少 6 位，可用数字'}）。</p>
        <div class="form-field">
          <label>当前密码</label>
          <input class="form-input" id="fcOld" type="password" placeholder="输入当前初始密码">
        </div>
        <div class="form-field">
          <label>新密码</label>
          <input class="form-input" id="fcNew" type="password" placeholder="${strict ? '如：XmLive@2026#99' : '如：258036（好记的数字即可）'}">
        </div>
        <button class="m-btn primary block" id="fcSubmitBtn">保存新密码并进入</button>
        <button class="m-btn block" id="fcLogoutBtn" style="margin-top:10px">切换其他账号</button>
      </div>
    `;
    $('#fcSubmitBtn').onclick = async () => {
      try {
        const r = await api('/api/change-password', 'POST', {
          oldPassword: $('#fcOld').value,
          newPassword: $('#fcNew').value,
        });
        if (r && r.token) {
          STATE.token = r.token;
          localStorage.setItem('og_token', r.token);
        }
        STATE.mustChange = false;
        toast('密码已更新');
        await reloadDB();
      } catch (e) { toast(e.message); }
    };
    $('#fcLogoutBtn').onclick = doLogout;
  }

  async function doLogout() {
    stopWsClient();
    try { await api('/api/logout', 'POST', {}); } catch (e) { /* ignore */ }
    STATE.token = '';
    STATE.ctx = null;
    localStorage.removeItem('og_token');
    localStorage.removeItem('og_orig');
    // 丢掉登录态品牌快照（它可能带着旧开关），重新拉公开接口再渲染登录页
    STATE.brand = null;
    renderApp();
    loadH5Brand();
  }

  /* ==========================================================================
     Tab 1：工作台（Home — 资产概览 / 8宫格金刚区 / 快捷开播 / 直播位 / 超管租户）
     ========================================================================== */

  /* 开播准备清单（与 PC 仪表盘同口径）：四步按真实数据打勾，全完成或手动关闭后不再出现 */
  function setupCardHTML() {
    let hidden = false;
    try { hidden = localStorage.getItem('h5_setup_hide') === '1'; } catch (e) {}
    if (hidden) return '';
    const s = STATE.db.settings || {};
    const ttsLocked = !!(STATE.ctx && STATE.ctx.ttsTenantKeyLocked);
    const ttsOk = ttsLocked ? !!(STATE.ctx && STATE.ctx.hostedTtsAvailable) : (!!s.ttsProvider && (s.ttsProvider === 'custom' ? !!s.ttsBaseUrl : s.ttsApiKey === '******'));
    const steps = [
      { done: ttsLocked ? true : ttsOk, label: ttsLocked ? '语音合成（平台统一提供）' : '配置语音合成', hint: ttsLocked ? '平台统一提供语音合成（按字数扣算力分），无需自配' : ((STATE.ctx && STATE.ctx.platformTts) ? '已可直接用平台语音合成（按字数扣费）；自配可免字数费' : '在 PC 管理端「系统与管理」里填'), act: 'pc', btn: 'PC 端配置' },
      { done: (STATE.db.scripts || []).length > 0, label: '准备第一份话术', hint: 'AI 生成或粘贴现成稿子', act: 'studio', btn: '去准备' },
      { done: (STATE.db.liveTasks || []).length > 0, label: '建开播任务', hint: '话术 + 音色 + 播报模式', act: 'live', btn: '去创建' },
      { done: (STATE.db.liveSessions || []).length > 0 || (STATE.db.livePlayLogs || []).length > 0, label: '完成首次开播', hint: '到中控台点开播听听效果', act: 'live', btn: '去开播' },
    ];
    const doneCount = steps.filter((x) => x.done).length;
    if (doneCount === steps.length) return '';
    const rows = steps.map((x, i) => x.done ? `
      <div class="setup-step done">
        <span class="setup-mark">✓</span>
        <span class="setup-text"><b>${esc(x.label)}</b><small>${esc(x.hint)}</small></span>
        <span class="setup-ok">已完成</span>
      </div>` : `
      <button class="setup-step" data-setup="${x.act}">
        <span class="setup-mark">${i + 1}</span>
        <span class="setup-text"><b>${esc(x.label)}</b><small>${esc(x.hint)}</small></span>
        <span class="setup-act">${esc(x.btn)}</span>
      </button>`).join('');
    return `
      <div class="card setup-card">
        <div class="setup-head">
          <b>开播准备</b>
          <span class="setup-prog">已完成 ${doneCount}/${steps.length}</span>
          <span class="setup-bar"><i style="width:${Math.round(doneCount / steps.length * 100)}%"></i></span>
          <button class="setup-hide" id="setupHideBtn">不再提示</button>
        </div>
        ${rows}
      </div>`;
  }

  /* ==========================================================================
     表面层升级辅助（2026-12-05）：hero 图 / 步骤条 / 声音槽位 / 贴链接流程 / 直播规范
     ========================================================================== */

  /** 首页 hero 图：OEM 品牌 heroImageUrl 优先，默认静态图（替换 public/img/hero-host.webp 即可换图） */
  function heroImageUrl() {
    const b = STATE.brand || (STATE.ctx && STATE.ctx.brand) || {};
    return b.heroImageUrl || '/img/hero-host.webp';
  }

  /** 步骤条：steps 为文案数组，activeIdx 为当前步（0 起），之前的显示已完成 */
  function stepBarHTML(steps, activeIdx) {
    return `<div class="step-bar">${steps.map((s, i) => `
      <div class="step-item ${i < activeIdx ? 'done' : (i === activeIdx ? 'active' : '')}">
        <span class="step-dot">${i < activeIdx ? '✓' : (i + 1)}</span>
        <span class="step-label">${esc(s)}</span>
      </div>`).join('')}</div>`;
  }

  /** 声音槽位三格数据：优先服务端 __ctx.voiceSlots（套餐含+已购/已用/剩余），缺失时按本地 DB 兜底 */
  function voiceSlotInfoH5() {
    const fromCtx = STATE.ctx && STATE.ctx.voiceSlots;
    if (fromCtx && Number.isFinite(Number(fromCtx.total))) return fromCtx;
    const purchased = Number(((STATE.db || {}).settings || {}).voiceSlots || 0);
    const used = (STATE.db.voiceClones || []).filter((v) => v.engine !== '系统内置').length;
    return { planVoices: 0, purchased, total: purchased, used, remain: Math.max(0, purchased - used), pricePerSlot: 50 };
  }

  /** 贴直播间链接流程：无任务自动建默认任务再开贴链接抽屉（首页与开播页共用） */
  async function openPasteLinkFlow() {
    let task = activeTask();
    if (!task) {
      try {
        const r = await api('/api/action/saveLiveTask', 'POST', { name: '弹幕直播任务', platform: '抖音' });
        if (r && r.item) STATE.activeTaskId = r.item.id;
        await reloadDB();
        task = activeTask();
        toast('已自动建好开播任务，贴上直播间链接即可接弹幕');
      } catch (e) { toast(e.message); return; }
    }
    if (task) openBarrageConnectSheet(task);
  }

  /** 购买声音槽位（后端 purchaseVoiceSlot，50 算力/个） */
  function openBuyVoiceSlotSheet() {
    const info = voiceSlotInfoH5();
    const price = Number(info.pricePerSlot) || 50;
    openSheet('购买声音槽位', `
      <div style="font-size:13px;color:var(--ink-2);line-height:1.7">每个克隆音色占 1 个槽位，系统内置音色不占。当前：套餐含 ${Number(info.planVoices) || 0} 个 + 已购 ${Number(info.purchased) || 0} 个，已用 ${Number(info.used) || 0} 个，剩余 ${Number(info.remain) || 0} 个。单价 ${price} 算力/个，购买后立即生效。</div>
      <div class="form-field" style="margin-top:10px">
        <label>购买数量</label>
        <input class="form-input" type="number" id="buySlotN" min="1" max="100" value="1">
      </div>
      <div style="font-size:13px;color:var(--ink-2)">需消耗：<b id="buySlotCost" style="color:#fff">${price}</b> 算力</div>
    `, `<button class="m-btn block" id="buySlotCancel">取消</button><button class="m-btn primary block" id="buySlotOk">确认购买</button>`, () => {
      const upd = () => { const n = Math.max(1, Math.min(100, Math.floor(Number($('#buySlotN').value) || 1))); $('#buySlotCost').textContent = n * price; };
      $('#buySlotN').oninput = upd;
      $('#buySlotCancel').onclick = closeSheet;
      $('#buySlotOk').onclick = async () => {
        const n = Math.max(1, Math.min(100, Math.floor(Number($('#buySlotN').value) || 1)));
        try {
          const r = await api('/api/action/purchaseVoiceSlot', 'POST', { slots: n });
          closeSheet();
          toast('已购买 ' + n + ' 个声音槽位，消耗 ' + (r && r.cost != null ? r.cost : n * price) + ' 算力');
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    });
  }

  /** 抖音直播规范要点（归纳版）：分级违规要点 + 本系统对应自查项；以平台官方最新版为准 */
  function openLiveRulesSheet() {
    openSheet('抖音直播规范要点', `
      <div style="font-size:12.5px;color:var(--ink-3);line-height:1.7;margin-bottom:12px">以下为平台直播行为规范的要点归纳，帮助开播前自查；具体处罚口径以抖音官方最新公布版本为准。</div>
      <div class="rules-sec">
        <h4>🔴 一级违规（严重，直接处置）</h4>
        <ul>
          <li>涉政敏感、危害国家安全与社会稳定的言论与画面</li>
          <li>低俗色情、赌博、诈骗、毒品及违禁品相关内容</li>
          <li>危险行为示范、未成年人不当出镜与诱导</li>
          <li>侵犯他人隐私、肖像与名誉的恶意内容</li>
        </ul>
        <div class="rules-self">系统自查：话术库「违禁词合规自检」红线词扫描，开播前自检清单逐项确认。</div>
      </div>
      <div class="rules-sec">
        <h4>🟠 二级违规（营销与交易类）</h4>
        <ul>
          <li>虚假宣传：夸大功效、虚构销量/评价、价格欺诈（虚构原价、虚假限时）</li>
          <li>绝对化用语：「全网最低」「第一」「100%」等无法证实的表述</li>
          <li>诱导站外交易：引导加微信、跳出平台私下成交、站外付款链接</li>
          <li>医疗/保健/金融类功效与收益承诺：治病、稳赚、保本高收益等表述</li>
        </ul>
        <div class="rules-self">系统自查：合规自检软提示词 + 一键洗白；价格与福利以书面规则为准，不口头承诺。</div>
      </div>
      <div class="rules-sec">
        <h4>🟡 三级违规（行为与体验类）</h4>
        <ul>
          <li>不文明用语、辱骂挑衅、恶意引战</li>
          <li>挂机、录播冒充直播、长时间无人讲解或画面静止</li>
          <li>画质/声音严重异常、标题封面与内容不符</li>
          <li>诱导点赞关注的虚假承诺（点关注就送大奖等）</li>
        </ul>
        <div class="rules-self">系统自查：开播前自检含画面与声音确认；话术避免虚假福利承诺。</div>
      </div>
      <div class="rules-sec">
        <h4>开播前 30 秒自查</h4>
        <ul>
          <li>话术跑一遍违禁词自检，红线词清零再开播</li>
          <li>价格、福利、赠品口径与书面说明一致</li>
          <li>引导动作只用站内工具（粉丝群/橱窗），不诱导站外联系</li>
          <li>案例只讲个案并带免责，不承诺收益与效果</li>
        </ul>
      </div>
    `, `<button class="m-btn primary block" id="rulesOk">知道了</button>`, () => { $('#rulesOk').onclick = closeSheet; });
  }

  function renderHomeTab() {
    const vp = $('#viewport');
    const ctx = STATE.ctx || {};
    const bal = ctx.balances || {};
    const tenant = ctx.tenant || {};
    const tasks = STATE.db.liveTasks || [];
    const seats = STATE.db.liveSeats || [];
    const notices = STATE.db.notices || [];
    const unread = notices.some((n) => !n.read);
    const activeSeats = seats.filter((s) => s.status === '已激活').length;
    const isImpersonating = !!(ctx.user && ctx.user.impersonate);
    /*
     * 资产归属：预置样例（系统给的示例任务/商品）不计入「我的」。
     * 统计口径来自服务端 __ctx.assetCounts（lib/asset-origin.js），前端不自己猜名字。
     */
    const counts = ctx.assetCounts || {};
    const tCount = counts.liveTasks || { total: tasks.length, preset: 0, mine: tasks.length };
    const seatCount = counts.liveSeats || { total: seats.length, preset: 0, mine: seats.length };
    const myTasks = tasks.filter((t) => (t.origin || 'user') !== 'preset');
    const myActiveSeats = seats.filter((s) => (s.origin || 'user') !== 'preset' && s.status === '已激活').length;

    vp.innerHTML = `
      <div class="app-header">
        <div>
          <div class="app-header-title">
            <span>${esc((STATE.db.settings && STATE.db.settings.platformName) || tenant.name || '智讯云播')}</span>
            <span class="pill ${ctx.isPlatform ? 'warn' : 'ok'}">${ctx.isPlatform ? '平台超管' : esc(tenant.plan || '标准版')}</span>
          </div>
          <div class="app-header-sub">账号：${esc((ctx.user && ctx.user.name) || '管理员')} · 一人控多场 AI 语音场控</div>
        </div>
        <button class="icon-btn" id="btnNotices" title="系统通知">
          ${unread ? '<i class="dot-unread"></i>' : ''}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0" stroke-linecap="round"/></svg>
        </button>
      </div>

      ${isImpersonating ? `
        <div class="card" style="background:rgba(245,158,11,0.14);border-color:rgba(245,158,11,0.35);display:flex;align-items:center;justify-content:space-between;padding:10px 12px">
          <span style="font-size:12px;color:#fde68a">当前正在代运维租户：<b>${esc(tenant.name)}</b></span>
          <button class="m-btn sm" id="btnExitImp">返回超管台</button>
        </div>
      ` : ''}

      ${ctx.isPlatform ? buildPlatformBannerHTML() : ''}

      ${setupCardHTML()}

      <!-- 首页 hero：人物图 + 卖点（对标小魔推首屏，图经 OEM 品牌 heroImageUrl 可替换） -->
      <div class="hero-banner">
        <img class="hero-banner-img" src="${esc(heroImageUrl())}" alt="">
        <div class="hero-banner-body">
          <span class="hero-banner-kicker">AI 语音直播</span>
          <div class="hero-banner-title">一部手机<br>开启 AI 实景直播</div>
          <ul class="hero-banner-points">
            <li>AI 按商家资料自动讲解答疑</li>
            <li>话术一键生成 · 合规自检</li>
            <li>贴链接接弹幕 · 观众问了自动答</li>
          </ul>
          <button class="hero-banner-cta" id="heroGoLiveBtn">去开播 →</button>
        </div>
      </div>

      <!-- 5 个核心入口（第一屏只放最常用的，其余收进下方更多功能） -->
      <div class="core-cards">
        <button class="core-card wide" data-core="paste-link">
          <span class="cc-icon cc-purple">${IC.link}</span>
          <span><b>贴直播间链接 · 接弹幕</b><small>贴抖音 / B站 / 快手链接，弹幕自动进来触发回复</small></span>
        </button>
        <button class="core-card" data-core="ai-script">
          <span class="cc-icon cc-cyan">${IC.sparkles}</span>
          <span><b>AI 话术生成</b><small>填商品信息，生成多版本口播稿</small></span>
        </button>
        <button class="core-card" data-core="rewrite">
          <span class="cc-icon cc-green">${IC.pencil}</span>
          <span><b>话术改写加变量</b><small>一句变多句，轮播不重复</small></span>
        </button>
        <button class="core-card" data-core="voice-clone">
          <span class="cc-icon cc-amber">${IC.mic}</span>
          <span><b>声音克隆</b><small>录一段样本，克隆自己的声音</small></span>
        </button>
        <button class="core-card" data-core="live-hub">
          <span class="cc-icon cc-live">${IC.radio}</span>
          <span><b>云播控台</b><small>提词、插播、弹幕互动大屏</small></span>
        </button>
      </div>

      <!-- 核心资产卡 -->
      <div class="hero-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <div style="min-width:0">
            <span style="font-size:12px;color:var(--ink-2)">可用直播时长余额</span>
            <div class="hero-balance-num">
              ${Number(bal['直播时长'] || 0).toFixed(1)} <small style="font-size:13px;font-weight:500;color:var(--ink-2)">小时</small>
            </div>
          </div>
          <div style="font-size:12.5px;padding:6px 10px;background:#e8f5e9;border-radius:8px;border-left:3px solid #2e7d32;color:#1b5e20;margin-top:4px">✓ TTS 已配置 (aliyun · longxiaochun) · 生成话术可直接出声 · builtin 限制已解除</div>
          <div style="display:flex;gap:7px;flex-shrink:0">
            <button class="m-btn sm" id="heroDetailBtn">${IC.chart} 明细</button>
            <button class="m-btn sm" id="heroRedeemBtn">${IC.ticket} 兑卡密</button>
          </div>
        </div>
        <div class="metrics-row">
          <div class="metric-box" data-ledger-type="算力" role="button" tabindex="0" style="cursor:pointer">
            <span>AI 算力 <i style="font-style:normal;color:var(--ink-3)">›</i></span>
            <b>${Number(bal['算力'] || 0)}</b>
            <small>写稿/改写可用 · 生成 5 · 改写 3 · 变量化 3 · 按图 5 算力/篇</small>
          </div>
          <div class="metric-box">
            <span>激活直播位</span>
            <b>${activeSeats}<small style="font-size:12px;color:var(--ink-3)"> / ${seats.length}</small></b>
            <small>${seatCount.preset ? '含 ' + seatCount.preset + ' 个试用/预置位' : '多平台并发'}</small>
          </div>
          <div class="metric-box">
            <span>我的开播任务</span>
            <b>${tCount.mine}</b>
            <small>${tasks.filter((t) => t.status === '直播中').length} 场直播中${tCount.preset ? ' · 另有 ' + tCount.preset + ' 个示例' : ''}</small>
          </div>
        </div>
      </div>

      <!-- 更多功能（二级入口，保持可达） -->
      <div class="kingkong-grid">
        <button class="kk-item" data-kk="new-task">
          <span class="kk-icon kk-c1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg></span>
          <span>新建开播</span>
        </button>
        <button class="kk-item" data-kk="audit-script">
          <span class="kk-icon kk-c4"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg></span>
          <span>合规自检</span>
        </button>
        <button class="kk-item" data-kk="keywords">
          <span class="kk-icon kk-c5"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>
          <span>弹幕规则</span>
        </button>
        <button class="kk-item" data-kk="live-rules">
          <span class="kk-icon kk-c6"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></span>
          <span>直播规范</span>
        </button>
        <button class="kk-item" data-kk="redeem">
          <span class="kk-icon kk-c8"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg></span>
          <span>卡密兑换</span>
        </button>
        <button class="kk-item" data-kk="caps">
          <span class="kk-icon kk-c7"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg></span>
          <span>平台能力</span>
        </button>
      </div>

      <!-- 开播任务列表快览 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.mic} 我的开播任务</span>
          <button class="card-more" id="homeNewTaskLink">+ 新建任务</button>
        </div>
        ${tasks.length ? [...myTasks, ...tasks.filter((t) => (t.origin || 'user') === 'preset')].map((t) => {
          const m = modeInfo(t.audio && t.audio.mode);
          const isLive = t.status === '直播中';
          return `
            <div class="list-card" style="margin-bottom:8px">
              <div class="list-card-top">
                <div>
                  <div class="list-card-title">${esc(t.name)}</div>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:5px">
                    ${(t.origin || 'user') === 'preset' ? '<span class="pill warn">示例</span>' : ''}
                    <span class="pill muted">${esc(t.platform || '抖音')}</span>
                    <span class="pill">${esc(m.name)}</span>
                    <span class="pill muted">${esc(t.dialect || '普通话')} · ${(t.stream || []).length}段</span>
                  </div>
                </div>
                <span class="pill ${isLive ? 'live' : 'muted'}">${esc(t.status || '未开播')}</span>
              </div>
              <div class="list-card-foot">
                <span>报时：${t.tellTime && t.tellTime.enabled ? '已开启' : '关闭'} · 插话：${t.insert && t.insert.enabled ? '已开启' : '关闭'}</span>
                <button class="m-btn sm ${isLive ? 'live-btn' : 'primary'}" data-enter-task="${esc(t.id)}">${isLive ? '进入直播间' : '进入场控'}</button>
              </div>
            </div>
          `;
        }).join('') : '<div class="empty-state">暂无开播任务，点击右上角新建一场直播吧</div>'}
      </div>

      <!-- 直播位状态与一键激活 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.radio} 直播位管理</span>
          <button class="card-more" id="homeSeatCardBtn">位卡激活</button>
        </div>
        ${seats.length ? seats.map((s) => `
          <div class="list-card" style="margin-bottom:8px">
            <div class="list-card-top">
              <div>
                <div class="list-card-title">${esc(s.name)}</div>
                <div style="font-size:12.5px;color:var(--ink-3);margin-top:2px">绑定手机：${esc(s.phone || '未绑定')} · 有效期：${esc(s.expiry || '长期')}</div>
              </div>
              <span class="pill ${s.status === '已激活' ? 'ok' : (s.status === '空闲' && (s.origin || '') === 'preset' ? 'ok' : 'warn')}">${esc(s.status === '空闲' && (s.origin || '') === 'preset' ? '试用已开通' : s.status)}</span>
            </div>
            <div class="list-card-foot">
              <span>席位配额：<b>${Number(s.hours || 0)}</b> 小时</span>
              ${s.status !== '已激活' ? `<button class="m-btn sm ok-btn" data-act-seat="${esc(s.id)}">立即激活</button>` : '<span style="color:var(--ok)">✓ 运行正常</span>'}
            </div>
          </div>
        `).join('') : '<div class="empty-state">暂无直播位</div>'}
      </div>
    `;

    $('#btnNotices').onclick = openNoticesSheet;
    $('#heroRedeemBtn').onclick = openRedeemSheet;
    $('#heroGoLiveBtn').onclick = () => switchTab('live');
    $$('[data-setup]', vp).forEach((b) => {
      b.onclick = () => {
        if (b.dataset.setup === 'pc') toast('请在 PC 管理端「系统与管理 → 语音合成与音色复刻」里配置');
        else switchTab(b.dataset.setup);
      };
    });
    const sh = $('#setupHideBtn');
    if (sh) sh.onclick = () => { try { localStorage.setItem('h5_setup_hide', '1'); } catch (e) {} renderHomeTab(); };
    $('#homeNewTaskLink').onclick = () => openTaskEditorSheet(null);
    $('#homeSeatCardBtn').onclick = openSeatCardsSheet;

    const btnExitImp = $('#btnExitImp');
    if (btnExitImp) btnExitImp.onclick = exitImpersonate;

    $$('[data-enter-task]', vp).forEach((b) => {
      b.onclick = () => {
        STATE.activeTaskId = b.dataset.enterTask;
        switchTab('live');
      };
    });

    $$('[data-act-seat]', vp).forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/action/activateSeat', 'POST', { id: b.dataset.actSeat });
          toast('直播位已激活，时长已计入账户');
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    });

    $$('[data-enter-tenant]', vp).forEach((b) => {
      b.onclick = () => enterTenantAsAdmin(b.dataset.enterTenant, b.dataset.tname);
    });
    const newTenantBtn = $('#btnNewTenantSheet');
    if (newTenantBtn) newTenantBtn.onclick = openCreateTenantSheet;

    $$('[data-core]', vp).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.core;
        if (k === 'paste-link') openPasteLinkFlow();
        else if (k === 'ai-script') { switchTab('studio', 'scripts'); openAiScriptSheet(); }
        else if (k === 'rewrite') { switchTab('studio', 'scripts'); openVariableWizardSheet(); }
        else if (k === 'voice-clone') switchTab('studio', 'voices');
        else if (k === 'live-hub') switchTab('live');
      };
    });

    $$('[data-kk]', vp).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.kk;
        if (k === 'new-task') openTaskEditorSheet(null);
        else if (k === 'live-hub') switchTab('live');
        else if (k === 'ai-script') { switchTab('studio', 'scripts'); openAiScriptSheet(); }
        else if (k === 'audit-script') openAuditScriptSheet();
        else if (k === 'voice-clone') switchTab('studio', 'voices');
        else if (k === 'keywords') switchTab('studio', 'keywords');
        else if (k === 'live-rules') openLiveRulesSheet();
        else if (k === 'redeem') openRedeemSheet();
        else if (k === 'caps') openPlatformCapsSheet();
      };
    });
  }

  function buildPlatformBannerHTML() {
    const list = STATE.platformTenants || [];
    return `
      <div class="card" style="border-color:rgba(245,158,11,0.35);background:var(--grad-gold)">
        <div class="card-head">
          <span class="card-title">${IC.building} 平台超管 · 企业租户一键进入 (${list.length})</span>
          <button class="card-more" id="btnNewTenantSheet" style="color:#fcd34d">+ 开通企业</button>
        </div>
        ${list.map((t) => `
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid rgba(255,255,255,0.08)">
            <div>
              <div style="font-size:13px;font-weight:600;color:#fff">${esc(t.name)}</div>
              <div style="font-size:12px;color:var(--ink-2)">套餐：${esc(t.plan)} · 状态：${esc(t.status)}</div>
            </div>
            <button class="m-btn sm primary" data-enter-tenant="${esc(t.id)}" data-tname="${esc(t.name)}">进入租户端</button>
          </div>
        `).join('')}
      </div>
    `;
  }

  async function enterTenantAsAdmin(tid, name) {
    try {
      const r = await api('/api/platform/tenants/' + tid + '/enter', 'POST', {});
      localStorage.setItem('og_orig', STATE.token);
      STATE.token = r.token;
      localStorage.setItem('og_token', r.token);
      toast('已切入租户：' + name);
      await reloadDB();
    } catch (e) { toast(e.message); }
  }

  async function exitImpersonate() {
    const orig = localStorage.getItem('og_orig');
    if (!orig) return;
    stopWsClient();
    STATE.token = orig;
    localStorage.setItem('og_token', orig);
    localStorage.removeItem('og_orig');
    toast('已返回平台超管视角');
    await reloadDB();
  }

  /* ==========================================================================
     Tab 2：直播中控大屏（Live — 实时 WS 指令流 + 声波提词器 + 8模式 + 弹幕互动）
     ========================================================================== */

  function renderLiveTab() {
    const vp = $('#viewport');
    const tasks = STATE.db.liveTasks || [];
    const t = activeTask();

    // 若当前任务处于「直播中」且 WS 尚未连接，自动接入云播控
    if (t && t.status === '直播中' && !LIVE_WS.connected && LIVE_WS.stopped) {
      setTimeout(() => connectWs(t.id), 60);
    }

    vp.innerHTML = `
      <div class="app-header">
        <div>
          <div class="app-header-title">直播语音中控台</div>
          <div class="app-header-sub">WebSocket 云端大脑调度 · 低水位缓冲 · 段末等待对齐</div>
        </div>
        <button class="icon-btn" id="btnToggleSound" title="本地语音朗读开关">
          ${STATE.soundEnabled ? IC.volume : IC.volumeX}
        </button>
      </div>

      <div class="task-picker-bar">
        <select class="task-select" id="liveTaskSelect">
          ${tasks.length
            ? tasks.map((x) => `<option value="${esc(x.id)}" ${t && x.id === t.id ? 'selected' : ''}>${esc(x.name)}（${esc(x.platform)} · ${esc(x.status)}）</option>`).join('')
            : '<option value="">暂无开播任务</option>'}
        </select>
        ${t ? `<button class="m-btn sm" id="btnEditTaskCfg">${IC.gear} 配置</button>` : ''}
        <button class="m-btn sm primary" id="btnCreateTask">+ 新建</button>
      </div>

      <!-- 贴直播间链接接弹幕：开播链路必经一步，常驻显眼入口（无任务时点按自动建任务） -->
      <div id="pasteLinkEntry" role="button" style="display:flex;align-items:center;gap:10px;margin:10px 12px 0;padding:12px 14px;border-radius:14px;background:linear-gradient(135deg,rgba(109,40,217,0.35),rgba(20, 184, 166,0.18));border:1px solid rgba(167,139,250,0.45);cursor:pointer;min-height:44px">
        <div style="flex:1;min-width:0">
          <div style="font-size:15px;font-weight:700;color:#fff">${IC.link} 贴直播间链接 · 接弹幕</div>
          <div id="pasteLinkSub" style="font-size:12.5px;color:var(--ink-2);margin-top:2px;line-height:1.5">贴抖音 / B站 / 快手直播间链接或分享口令，观众弹幕自动进来触发回复</div>
        </div>
        <span class="pill muted" id="pasteLinkState" style="flex-shrink:0">未连接</span>
      </div>

      <div id="liveDynamicZone">
        ${buildLiveDynamicHTML()}
      </div>
    `;

    $('#btnToggleSound').onclick = () => {
      STATE.soundEnabled = !STATE.soundEnabled;
      if (!STATE.soundEnabled && 'speechSynthesis' in window) {
        try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      }
      toast(STATE.soundEnabled ? '已开启浏览器语音出声' : '已切换静音字幕模式');
      renderLiveTab();
    };

    const sel = $('#liveTaskSelect');
    if (sel) {
      sel.onchange = () => {
        stopWsClient();
        STATE.activeTaskId = sel.value;
        renderLiveTab();
      };
    }

    const editBtn = $('#btnEditTaskCfg');
    if (editBtn && t) editBtn.onclick = () => openTaskEditorSheet(t);
    $('#btnCreateTask').onclick = () => openTaskEditorSheet(null);

    /* 贴链接入口：无任务时自动建一个默认任务再打开贴链接抽屉，不让用户先去建任务 */
    const ple = $('#pasteLinkEntry');
    if (ple) ple.onclick = openPasteLinkFlow;
    /* 入口状态行：已在采集时显示平台与条数 */
    if (t) {
      api('/api/barrage/status?taskId=' + encodeURIComponent(t.id)).then((st) => {
        const el = $('#pasteLinkState');
        const sub = $('#pasteLinkSub');
        if (!el || !st || !st.active) return;
        el.textContent = '采集中';
        el.className = 'pill ok';
        if (sub) sub.textContent = `已连接 ${st.active.platformName} · 已采 ${st.active.stats ? st.active.stats.total : 0} 条弹幕，点这里可换链接或停止`;
      }).catch(() => {});
    }

    bindLiveDynamicEvents();
  }

  function buildLiveDynamicHTML() {
    const t = activeTask();
    if (!t) {
      return `
        <div class="card empty-state">
          <p style="margin:0 0 12px">还没有开播任务，创建一个即可体验云端语音播控</p>
          <button class="m-btn primary" id="emptyNewTaskBtn">+ 立即创建开播任务</button>
        </div>
      `;
    }

    const m = modeInfo(t.audio && t.audio.mode);
    const voices = STATE.db.voiceClones || [];
    const anchorVoice = voices.find((v) => v.id === (t.voice && t.voice.anchor)) || voices[0];
    const isLive = t.status === '直播中' || LIVE_WS.connected;
    const isPaused = t.status === '已暂停' || LIVE_WS.paused;
    const speaking = LIVE_WS.connected && LIVE_WS.playing && !LIVE_WS.paused;
    const cur = LIVE_WS.current;
    const balHours = Number((STATE.ctx && STATE.ctx.balances && STATE.ctx.balances['直播时长']) || 0).toFixed(1);

    return `
      <!-- 核心直播监视器 -->
      <div class="stage-monitor ${isLive ? 'is-live' : ''}">
        <div class="monitor-top">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <span class="pill ${isLive ? 'live' : (isPaused ? 'warn' : 'muted')}">
              ${LIVE_WS.connected ? '● 云播控实时在线' : esc(t.status || '未开播')}
            </span>
            <span class="pill">${esc(m.name)}</span>
            <span class="pill muted">${esc(t.platform || '抖音')} · ${esc(t.dialect || '普通话')}</span>
          </div>
          <span style="font-size:12px;color:var(--ink-2)">余 ${balHours}h</span>
        </div>

        <!-- 音色与 16 柱动态声波 -->
        <div class="wave-row">
          <div class="voice-chip">
            <span class="voice-avatar">${esc((anchorVoice ? anchorVoice.name : 'AI').slice(0, 1))}</span>
            <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              <b style="color:#fff">${esc(anchorVoice ? anchorVoice.name : '默认女声')}</b>
              <span style="font-size:12px;color:var(--ink-3)"> · 主播${t.voice && (t.voice.partners || []).length ? ' + ' + t.voice.partners.length + '助播轮换' : ''}</span>
            </div>
          </div>
          <div class="eq-bars ${speaking ? 'speaking' : ''}">
            ${'<i></i>'.repeat(14)}
          </div>
        </div>

        <!-- 实时口播字幕提词器 -->
        <div class="prompter-box">
          <div class="prompter-meta">
            <span>${cur ? ('#' + cur.seq + ' · ' + esc(cur.name || cur.kind || '口播段落')) : ('共 ' + (t.stream || []).length + ' 段预设话术')}</span>
            <span>已播 ${LIVE_WS.stat.played} 条 · 回复 ${LIVE_WS.stat.replies} 次</span>
          </div>
          <div class="prompter-text ${cur ? '' : 'idle'}">
            ${cur ? esc(cur.text) : (t.stream && t.stream[0] ? '待播首段：' + esc(t.stream[0].text) : '点击下方「立即开播」，云端大脑将自动推流播报…')}
          </div>
          <div class="prog-track">
            <div class="prog-fill" id="liveProgFill" style="width:${LIVE_WS.progressPct}%"></div>
          </div>
        </div>

        ${LIVE_WS.waitBanner ? `<div class="wait-align-banner">${esc(LIVE_WS.waitBanner)}</div>` : ''}

        ${(() => {
          const prods = (STATE.db.products || []).filter((x) => x.status !== '下架');
          if (!prods.length) return '';
          const actId = t.activeProductId || t.productId || '';
          const actP = prods.find((x) => x.id === actId) || prods[0];
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:7px 10px;border-radius:10px;background:rgba(20, 184, 166,0.12);border:1px solid rgba(20, 184, 166,0.28)">
              <span style="font-size:12.5px;color:#ccfbf1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${IC.bag} 讲解：<b>${esc(actP ? actP.name : '未关联')}</b></span>
              <button class="m-btn sm" id="btnSwitchProd" type="button" style="flex-shrink:0">${IC.refresh} 切下一品</button>
            </div>
          `;
        })()}

        <!-- 四键播控矩阵 -->
        <div class="transport-grid">
          ${!isLive && !isPaused
            ? `<button class="m-btn live-btn" id="btnStartLive">▶ 立即开播</button>`
            : `<button class="m-btn" style="border-color:rgba(244,63,94,0.5);color:#fda4af" id="btnStopLive">关播结算</button>`}
          <button class="m-btn" id="btnPauseResume" ${!isLive && !isPaused ? 'disabled' : ''}>
            ${isPaused ? '▶ 继续' : '暂停'}
          </button>
          <button class="m-btn" id="btnSkipNext" ${!isLive ? 'disabled' : ''}>下一句</button>
          <button class="m-btn" id="btnForceInsert" ${!isLive ? 'disabled' : ''}>${IC.megaphone} 插话</button>
        </div>

        <div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.08)">
          <div style="display:flex;align-items:center;gap:8px">
            <div style="flex:1;min-width:0">
              <div id="h5DuckBadge" style="font-size:12.5px;color:${LIVE_WS.duckDucked ? '#fda4af' : 'var(--ink-2)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${LIVE_WS.duckEnabled ? (LIVE_WS.duckDucked ? '检测到真人说话 · AI 已自动压低' : '真人避让监听中') : '真人插话自动压低 AI（未开启）'}
              </div>
              <div id="h5DuckDb" style="font-family:monospace;font-size:12px;color:var(--ink-3);margin-top:2px">${LIVE_WS.duckEnabled ? '-- dB' : '未监听'}</div>
            </div>
            <button class="m-btn sm" id="btnToggleDuck" type="button" style="flex-shrink:0;min-height:44px">
              ${LIVE_WS.duckEnabled ? '关闭避让' : '开启避让'}
            </button>
          </div>
          <div style="font-size:14px;color:var(--ink-2);line-height:1.6;margin-top:6px">开启真人避让需允许本 APP 使用麦克风，用于检测真人说话并压低 AI 语音；无需配置 TTS。若未弹出授权窗口，请到手机系统设置中开启麦克风权限后重试。</div>
          <div class="h5-vu-row">
            <div class="h5-vu-bars" id="h5DuckVu">${'<i></i>'.repeat(14)}</div>
          </div>
        </div>

        <div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08)">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px">
            <span style="font-size:12.5px;color:var(--ink-2)">${IC.music} 氛围底乐(口播自动压低)</span>
            <button class="m-btn sm ${LIVE_WS.bgmRunning ? 'primary' : ''}" id="btnH5Bgm" type="button">${LIVE_WS.bgmRunning ? '停止底乐' : '▶ 开启底乐'}</button>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap">
            <button class="chip-btn" data-h5fx="ding">叮咚</button>
            <button class="chip-btn" data-h5fx="countdown">倒计时</button>
            <button class="chip-btn" data-h5fx="applause">掌声</button>
            <button class="chip-btn" data-h5fx="rush">抢购</button>
            <button class="chip-btn" data-h5fx="bell">敲黑板</button>
          </div>
        </div>
      </div>

      ${LIVE_WS.pendingReplies.length ? `
        <div class="card" style="border-color:rgba(245,158,11,0.45)">
          <div class="card-head">
            <span class="card-title">${IC.pause} 待确认半自动回复 (${LIVE_WS.pendingReplies.length})</span>
            <span style="font-size:12px;color:var(--ink-3)">点一下才插播</span>
          </div>
          ${LIVE_WS.pendingReplies.map((pr) => `
            <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.04);margin-bottom:6px;font-size:12px">
              <div><b>${esc(pr.nickname || '观众')}</b>：${esc(pr.content || '')}</div>
              <div style="color:#6ee7b7;margin:4px 0">${esc(pr.text || pr.reply || '')}</div>
              <div style="display:flex;gap:6px">
                <button class="m-btn sm primary" data-h5-prapp="${esc(pr.id)}">${IC.check} 播</button>
                <button class="m-btn sm" data-h5-prskp="${esc(pr.id)}">略</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <!-- 实时弹幕互动与播报流水面板 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.message} 实时弹幕互动 & 播报流</span>
          <button class="card-more" id="btnBarrageConnect" type="button">${IC.radio} 直播间直连(13平台)</button>
        </div>

        <div class="quick-chips">
          <button class="chip-btn" data-qsim="welcome">欢迎进场</button>
          <button class="chip-btn" data-qsim="follow">感谢关注</button>
          <button class="chip-btn" data-qsim="thumb">点赞感谢</button>
          <button class="chip-btn" data-qsim="price">问价格触发关键词</button>
          <button class="chip-btn" data-qsim="slow">慢回复(段末对齐)</button>
        </div>

        <div class="feed-list" id="liveFeedList">
          ${STATE.feed.length
            ? STATE.feed.slice(0, 25).map((f) => `
                <div class="feed-item ${esc(f.cls)}">
                  <span style="color:var(--ink-3);font-size:12px;margin-right:4px">${esc(f.ts)}</span>
                  <b>[${esc(f.tag)}]</b>${esc(f.text)}
                </div>
              `).join('')
            : '<div class="empty-state" style="padding:18px 8px">开播后，云端下发的每一句口播、报时与观众弹幕回复都会在这里实时滚动</div>'}
        </div>

        <div class="barrage-bar">
          <input id="barrageInput" placeholder="输入模拟观众公屏弹幕（如：价格多少 / 想要资料）">
          <button class="m-btn sm primary" id="btnSendBarrage">发送</button>
        </div>
      </div>

      <!-- 本场话术分段结构快览 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.list} 话术段落时间轴 (${(t.stream || []).length} 段)</span>
          <button class="card-more" id="btnQuickModePick">切换播报模式</button>
        </div>
        ${(t.stream || []).map((seg, idx) => `
          <div style="padding:8px 10px;border-radius:10px;background:var(--bg-0);border:1px solid var(--line);margin-bottom:6px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
            <div style="min-width:0">
              <div style="font-size:12px;font-weight:600;color:#fff">
                #${idx + 1} ${esc(seg.name || '段落')}
                ${seg.loop ? '<span class="pill ok" style="margin-left:4px;font-size:12px">循环段</span>' : ''}
              </div>
              <div style="font-size:12.5px;color:var(--ink-2);margin-top:2px">${esc(cut(seg.text, 66))}</div>
            </div>
            ${isLive ? `<button class="m-btn sm" style="flex-shrink:0;padding:4px 8px;font-size:12px" data-jump-seg="${idx}">播此段</button>` : ''}
          </div>
        `).join('')}
      </div>
    `;
  }

  function bindLiveDynamicEvents() {
    const t = activeTask();
    const emptyBtn = $('#emptyNewTaskBtn');
    if (emptyBtn) emptyBtn.onclick = () => openTaskEditorSheet(null);
    if (!t) return;

    const startBtn = $('#btnStartLive');
    if (startBtn) {
      startBtn.onclick = async () => {
        try {
          const r = await api('/api/action/startLiveTask', 'POST', { id: t.id });
          t.status = '直播中';
          toast(r.msg || '已开播，正在接入云播控指令流');
          enterLiveShell(t);
          connectWs(t.id);
          await reloadDB(true);
          syncChromeStatus();
          refreshLiveDomOnly();
        } catch (e) { toast(e.message); }
      };
    }

    const stopBtn = $('#btnStopLive');
    if (stopBtn) {
      stopBtn.onclick = async () => {
        try {
          exitLiveShell();
          stopWsClient();
          const r = await api('/api/action/stopLiveTask', 'POST', { id: t.id });
          addFeed('结算', r.msg || '已关播并完成时长结算', '');
          toast(r.msg || '已关播结算');
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    }

    const prBtn = $('#btnPauseResume');
    if (prBtn) {
      prBtn.onclick = async () => {
        try {
          const paused = t.status === '已暂停' || LIVE_WS.paused;
          if (paused) {
            if (t.status === '已暂停') await api('/api/action/resumeLiveTask', 'POST', { id: t.id });
            else if (LIVE_WS.connected) await api('/api/live/hub', 'POST', { taskId: t.id, op: 'resume' }).catch(() => {});
            t.status = '直播中';
            LIVE_WS.paused = false;
            toast('已恢复播报');
          } else {
            if (t.status === '直播中') await api('/api/action/pauseLiveTask', 'POST', { id: t.id });
            else if (LIVE_WS.connected) await api('/api/live/hub', 'POST', { taskId: t.id, op: 'pause' }).catch(() => {});
            t.status = '已暂停';
            LIVE_WS.paused = true;
            toast('已暂停播报（暂停期间不计费）');
          }
          refreshLiveDomOnly();
        } catch (e) { toast(e.message); }
      };
    }

    const nextBtn = $('#btnSkipNext');
    if (nextBtn) {
      nextBtn.onclick = async () => {
        if (LIVE_WS.connected && LIVE_WS.current) {
          finishCurrentPlay(LIVE_WS.current, 'skipped');
          toast('已切到下一条');
        } else {
          try {
            await api('/api/action/gotoSegment', 'POST', { id: t.id, mode: 'next' });
            toast('已切到下一段');
            await reloadDB();
          } catch (e) { toast(e.message); }
        }
      };
    }

    const insBtn = $('#btnForceInsert');
    if (insBtn) insBtn.onclick = () => openForceInsertSheet(t);
    const barBtn = $('#btnBarrageConnect');
    if (barBtn) barBtn.onclick = () => openBarrageConnectSheet(t);
    const swBtn = $('#btnSwitchProd');
    if (swBtn) swBtn.onclick = async () => {
      try {
        const r = await api('/api/action/switchTaskProduct', 'POST', { id: t.id });
        toast(r.msg || '已切换主推商品');
        await reloadDB();
      } catch (e) { toast(e.message); }
    };

    const duckBtn = $('#btnToggleDuck');
    if (duckBtn && window.LiveDucking) {
      if (!LIVE_WS.duckCtrl) {
        LIVE_WS.duckCtrl = window.LiveDucking.createController({
          audioEl: LIVE_WS.audio,
          thresholdDb: -34,
          duckVolume: 0.08,
          onLevel: (lv) => {
            const bars = document.querySelectorAll('#h5DuckVu i');
            const lit = lv.active ? Math.round(((lv.pct != null ? lv.pct : 0) / 100) * bars.length) : 0;
            bars.forEach((el, idx) => {
              el.className = idx < lit ? (idx >= 11 ? 'hot' : (idx >= 8 ? 'warn' : 'on')) : '';
            });
            const dbEl = $('#h5DuckDb');
            if (dbEl) dbEl.textContent = lv.active ? (lv.db + ' dB') : '未监听';
          },
          onState: (st) => {
            LIVE_WS.duckEnabled = !!st.enabled;
            LIVE_WS.duckDucked = !!st.ducked;
            const bd = $('#h5DuckBadge');
            const bt = $('#btnToggleDuck');
            if (bd) {
              bd.style.color = st.ducked ? '#fda4af' : 'var(--ink-2)';
              bd.textContent = st.enabled
                ? (st.ducked ? '检测到真人说话 · AI 已自动压低' : '真人避让监听中')
                : '真人插话自动压低 AI（未开启）';
            }
            if (bt) bt.textContent = st.enabled ? '关闭避让' : '开启避让';
            if (!st.enabled) {
              document.querySelectorAll('#h5DuckVu i').forEach((el) => { el.className = ''; });
              if ($('#h5DuckDb')) $('#h5DuckDb').textContent = '未监听';
            }
          },
        });
      }
      duckBtn.onclick = async () => {
        if (LIVE_WS.duckCtrl.isEnabled()) {
          LIVE_WS.duckCtrl.stop();
          toast('已关闭真人插话避让');
        } else {
          try {
            await LIVE_WS.duckCtrl.start();
            toast('已开启真人插话避让（说话时自动压低 AI 声音）');
          } catch (e) { toast('无法开启麦克风：' + (e.message || e) + '。请检查系统麦克风权限并重启 APP 后重试'); }
        }
      };
    }

    const modePick = $('#btnQuickModePick');
    if (modePick) modePick.onclick = () => openTaskEditorSheet(t);

    const bgmBtn = $('#btnH5Bgm');
    if (bgmBtn && window.LiveAudioTools && window.LiveAudioTools.createBgmMixer) {
      if (!LIVE_WS.bgmMixer) LIVE_WS.bgmMixer = window.LiveAudioTools.createBgmMixer({ volume: 0.24, duckGain: 0.22 });
      bgmBtn.onclick = async () => {
        if (LIVE_WS.bgmRunning) {
          LIVE_WS.bgmMixer.stop();
          LIVE_WS.bgmRunning = false;
          toast('已停止氛围底乐');
        } else {
          await LIVE_WS.bgmMixer.start('warm');
          LIVE_WS.bgmRunning = true;
          LIVE_WS.bgmMixer.setSpeechActive(!!LIVE_WS.playing);
          toast('已开启双轨底乐（口播自动压低）');
        }
        refreshLiveDomOnly();
      };
    }

    $$('[data-h5fx]').forEach((b) => {
      b.onclick = async () => {
        const fx = b.dataset.h5fx;
        if (window.LiveAudioTools && window.LiveAudioTools.playSoundEffect) window.LiveAudioTools.playSoundEffect(fx, 0.72);
        try { await api('/api/action/triggerSoundFx', 'POST', { taskId: t.id, fxId: fx, label: b.textContent.trim() }); } catch (e) { /* local already played */ }
      };
    });

    $$('[data-h5-prapp]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/action/resolvePendingReply', 'POST', { taskId: t.id, replyId: b.dataset.h5Prapp, decision: 'approve' });
          LIVE_WS.pendingReplies = LIVE_WS.pendingReplies.filter((x) => x.id !== b.dataset.h5Prapp);
          toast('已批准插入最高优先级口播');
          refreshLiveDomOnly();
        } catch (e) { toast(e.message); }
      };
    });

    $$('[data-h5-prskp]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api('/api/action/resolvePendingReply', 'POST', { taskId: t.id, replyId: b.dataset.h5Prskp, decision: 'skip' });
          LIVE_WS.pendingReplies = LIVE_WS.pendingReplies.filter((x) => x.id !== b.dataset.h5Prskp);
          refreshLiveDomOnly();
        } catch (e) { toast(e.message); }
      };
    });

    $$('[data-qsim]').forEach((b) => {
      b.onclick = () => triggerLiveSimulation(b.dataset.qsim);
    });

    $$('[data-jump-seg]').forEach((b) => {
      b.onclick = async () => {
        const idx = Number(b.dataset.jumpSeg) || 0;
        try {
          await api('/api/action/gotoSegment', 'POST', { id: t.id, mode: 'index', index: idx });
          toast('已指定插播第 ' + (idx + 1) + ' 段');
          await reloadDB(true);
        } catch (e) { toast(e.message); }
      };
    });

    const sendBarBtn = $('#btnSendBarrage');
    const barInput = $('#barrageInput');
    if (sendBarBtn && barInput) {
      const fireText = async () => {
        const txt = barInput.value.trim();
        if (!txt) { toast('请输入观众弹幕内容'); return; }
        barInput.value = '';
        await sendAudienceBarrage('公屏观众', txt, 0);
      };
      sendBarBtn.onclick = fireText;
      barInput.onkeydown = (e) => { if (e.key === 'Enter') fireText(); };
    }
  }

  async function sendAudienceBarrage(nickname, content, genMs) {
    const t = activeTask();
    addFeed(nickname, content, 'bullet');
    LIVE_WS.stat.bullets++;

    // 1) 走后端弹幕过滤 + 关键词规则引擎
    try {
      const r = await api('/api/action/sendLiveChat', 'POST', {
        room: t ? t.name : '默认直播间',
        user: nickname,
        content,
      });
      if (r && r.blocked) {
        addFeed('七层合规拦截', '已过滤敏感/引流弹幕（' + (r.reason || '违规表述') + '）', '');
        toast('弹幕触发合规护栏，已安全拦截');
        return;
      }
      if (r && r.reply && r.reply.content) {
        addFeed('关键词命中', r.reply.content, 'reply');
        if (LIVE_WS.connected && t) {
          await api('/api/live/hub', 'POST', { taskId: t.id, op: 'push', text: r.reply.content }).catch(() => {});
        }
        return;
      }
    } catch (e) { /* ignore */ }

    // 2) 若开播 WS 在线，上报 bullet 帧触发云播控互动语与等待对齐
    if (LIVE_WS.connected) {
      wsSend({ type: 'bullet', kind: 'reply', nickname, content, genMs: genMs || 1200 });
    } else {
      toast('弹幕已记录（点击「立即开播」可听 AI 实时语音回复）');
    }
  }

  async function triggerLiveSimulation(kind) {
    const t = activeTask();
    if (!t) { toast('请先创建一个开播任务'); return; }
    if (STATE.tab !== 'live') switchTab('live');

    if (kind === 'insert') {
      openForceInsertSheet(t);
      return;
    }

    if (!LIVE_WS.connected) {
      toast('正在为您自动开播并接入云播控…');
      try {
        await api('/api/action/startLiveTask', 'POST', { id: t.id });
        t.status = '直播中';
        connectWs(t.id);
        await new Promise((r) => setTimeout(r, 450));
      } catch (e) {
        toast(e.message);
        return;
      }
    }

    const nicks = ['小鹿同学', '成都张姐', '阿杰测评', '茉莉爱囤货', '凯哥创业记'];
    const nick = nicks[Math.floor(Math.random() * nicks.length)];

    if (kind === 'price') {
      await sendAudienceBarrage(nick, '主播这个价格怎么算？有资料方案吗？', 1000);
      return;
    }
    if (kind === 'slow') {
      addFeed(nick, '（长问题）零基础团队怎么配主播和助播？[预计合成耗时 4.5s]', 'bullet');
      wsSend({ type: 'bullet', kind: 'reply', nickname: nick, content: '零基础怎么配音色', genMs: 4500 });
      toast('已发送慢生成弹幕，观察段末等待对齐');
      return;
    }

    const labels = { welcome: '进入了直播间', follow: '关注了主播', thumb: '点亮了爱心 ×10' };
    addFeed(nick, labels[kind] || '互动事件', 'bullet');
    wsSend({ type: 'bullet', kind, nickname: nick, content: '', genMs: 600 });
  }

  function openForceInsertSheet(task) {
    openSheet(
      '紧急手动插播',
      `
        <div class="form-field">
          <label>插播口播内容（下一句立即优先播报，不断音）</label>
          <textarea class="form-textarea" id="insText" placeholder="例如：最后 3 单福利库存刚放出来，1 号链接拍下今天顺丰现发！">最后 3 单福利库存刚放出来，1 号链接拍下今天顺丰现发！</textarea>
        </div>
      `,
      `<button class="m-btn block" id="insCancel">取消</button><button class="m-btn primary block" id="insOk">立即插播</button>`,
      () => {
        $('#insCancel').onclick = closeSheet;
        $('#insOk').onclick = async () => {
          const text = $('#insText').value.trim();
          if (!text) { toast('请输入插播内容'); return; }
          try {
            if (!LIVE_WS.connected) {
              await api('/api/action/startLiveTask', 'POST', { id: task.id });
              connectWs(task.id);
              await new Promise((r) => setTimeout(r, 400));
            }
            await api('/api/live/hub', 'POST', { taskId: task.id, op: 'push', text });
            addFeed('手动插播', text, 'reply');
            toast('已加入最高优先级插播队列');
            closeSheet();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openBarrageConnectSheet(task) {
    openSheet(
      '多平台弹幕直连采集',
      `
        <div style="font-size:12px;color:var(--ink-2);line-height:1.6;margin-bottom:10px">
          粘贴抖音 / B站 / 快手 / 视频号 / 淘宝 / 拼多多 / 京东 / 小红书分享口令或直播间链接。B站支持原生 WSS 直连，其它平台自动生成伴侣采集入口。
        </div>
        <div class="form-field">
          <label>直播间分享链接 / 口令 / 房间号</label>
          <textarea class="form-textarea" id="h5BarUrl" rows="2" placeholder="例如：https://live.bilibili.com/21452505 或 复制抖音分享口令"></textarea>
        </div>
        <div class="form-field">
          <label>采集模式</label>
          <select class="form-select" id="h5BarMode">
            <option value="auto">自动匹配最佳通道</option>
            <option value="native-ws">B站原生 WebSocket 直连</option>
            <option value="sign-wss">抖音 SignWSS 协议直连</option>
            <option value="companion">13 平台浏览器伴侣脚本</option>
          </select>
        </div>
        <div id="h5BarInfo" style="display:none;padding:10px;border-radius:10px;background:rgba(255,255,255,0.05);font-size:12px;line-height:1.6"></div>
      `,
      `<button class="m-btn" id="h5BarStop">停止采集</button><button class="m-btn primary block" id="h5BarStart">开启直连采集</button>`,
      async () => {
        const box = $('#h5BarInfo');
        try {
          const st = await api('/api/barrage/status?taskId=' + encodeURIComponent(task.id));
          if (st && st.active) {
            box.style.display = 'block';
            box.innerHTML = `当前通道：<b>${esc(st.active.platformName)}</b> · 状态 <b>${esc(st.active.status)}</b>${st.active.status === 'reconnecting' ? ` (第 ${st.active.reconnectCount || 1} 次重连)` : ''} · 已采 <b>${st.active.stats ? st.active.stats.total : 0}</b> 条`
              + (st.extensionZipUrl ? `<br><a href="${esc(st.extensionZipUrl)}" target="_blank" style="color:var(--brand-2)">下载 Chrome/Edge 扩展包(免CSP)</a>` : '')
              + (st.companionUrl ? ` · <a href="${esc(st.companionUrl)}" target="_blank" style="color:var(--brand-2)">油猴伴侣脚本 v2.0</a>` : '');
          }
        } catch (e) {}
        $('#h5BarStop').onclick = async () => {
          try {
            await api('/api/barrage/stop', 'POST', { taskId: task.id });
            toast('已停止弹幕直连');
            closeSheet();
          } catch (e) { toast(e.message); }
        };
        $('#h5BarStart').onclick = async () => {
          const shareUrl = $('#h5BarUrl').value.trim();
          const mode = $('#h5BarMode').value;
          try {
            const r = await api('/api/barrage/start', 'POST', { taskId: task.id, shareUrl, mode });
            box.style.display = 'block';
            box.innerHTML = `已启动：<b>${esc(r.platformName)}</b>（<code>${esc(r.mode)}</code> · 状态 <b>${esc(r.status)}</b>）`
              + (r.lastError ? `<br><span style="color:#fca5a5">${esc(r.lastError)}</span>` : '')
              + (r.extensionZipUrl ? `<br><a href="${esc(r.extensionZipUrl)}" target="_blank" style="color:var(--brand-2)">下载 Chrome/Edge 扩展包(推荐/防CSP)</a>` : '')
              + (r.companionUrl ? `<br><a href="${esc(r.companionUrl)}" target="_blank" style="color:var(--brand-2)">安装浏览器弹幕伴侣脚本 (v2.0 智能选区)</a>` : '');
            addFeed('弹幕直连', `${r.platformName} (${r.mode}) -> ${r.status}`, 'reply');
            toast('已配置直连采集通道');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /* -------- 开播任务新建/编辑抽屉（含 8 种播报模式、16 方言、主辅音色、报时预览） -------- */

  /** 企业实名认证表单（商户端，证件号脱敏回填、明文不出前端日志） */
  /* 平台授权（抖音 OAuth 绑定）：与 PC「平台授权」页同一套接口，移动端整页跳转授权 */
  async function openPlatformAuthSheet() {
    let st = null;
    try { st = await api('/api/douyin/status'); } catch (e) { toast(e.message); return; }
    const accounts = (st && st.accounts) || [];
    const configured = !!(st && st.configured);
    const mock = !!(st && st.mock);
    const accHTML = accounts.length ? accounts.map((a) => `
      <div class="list-card" style="margin-bottom:8px;padding:12px">
        <div style="display:flex;align-items:center;gap:8px">
          <b style="font-size:14px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.nickname || '抖音账号')}</b>
          <span class="pill ${a.status === '已授权' ? 'ok' : 'muted'}" style="flex-shrink:0">${esc(a.status || '未知')}</span>
        </div>
        <div style="font-size:14px;color:var(--ink-2);line-height:1.6;margin-top:4px">
          ${esc(a.source || '')}${a.scope ? ' · 范围 ' + esc(a.scope) : ''}<br>
          令牌到期：${fmtTime(a.expiresAt)}
        </div>
        <div style="display:flex;gap:8px;margin-top:8px">
          <button class="m-btn" style="flex:1" data-dy-refresh="${esc(a.id)}">${IC.refresh} 刷新令牌</button>
          <button class="m-btn danger" style="flex:1" data-dy-unbind="${esc(a.id)}" data-dy-name="${esc(a.nickname || '该账号')}">解绑</button>
        </div>
      </div>`).join('') : '<div class="empty-state" style="padding:14px">暂无已绑定抖音账号</div>';
    const topHTML = configured ? `
        <button class="m-btn primary block" id="dyBindBtn">绑定抖音账号</button>
        <div style="font-size:14px;color:var(--ink-2);line-height:1.6;margin-top:8px">点击后将跳转抖音授权页，确认授权后自动返回本页。${mock ? '<br><span class="pill warn">演示模式已开启</span>' : ''}</div>
        ${mock ? '<button class="m-btn block" id="dyDemoBtn" style="margin-top:8px">添加演示账号（本地测试）</button>' : ''}
      ` : `
        <div style="font-size:14px;color:var(--ink-2);line-height:1.6">平台尚未配置抖音应用，暂时无法绑定。请联系平台管理员在 PC 后台「平台授权」页填写 Client Key 与回调地址后再试。</div>
        <button class="m-btn block" id="dyBindBtn" style="margin-top:8px">绑定抖音账号</button>
      `;
    openSheet('平台授权', `
        ${topHTML}
        <div style="font-size:14px;font-weight:600;margin:14px 0 8px">已绑定账号</div>
        ${accHTML}
      `, '', (body) => {
        const bindBtn = body.querySelector('#dyBindBtn');
        if (bindBtn) bindBtn.onclick = async () => {
          if (!configured) { toast('平台尚未配置抖音应用，请联系平台管理员完成配置'); return; }
          try {
            const d = await api('/api/douyin/auth-url?source=h5');
            if (d && d.url) location.href = d.url;
            else toast('授权链接生成失败，请重试');
          } catch (e) { toast(e.message); }
        };
        const demoBtn = body.querySelector('#dyDemoBtn');
        if (demoBtn) demoBtn.onclick = async () => {
          try { await api('/api/douyin/demo', 'POST', {}); toast('演示账号已添加'); await reloadDB(true); openPlatformAuthSheet(); }
          catch (e) { toast(e.message); }
        };
        body.querySelectorAll('[data-dy-refresh]').forEach((b) => {
          b.onclick = async () => {
            try { await api('/api/douyin/refresh', 'POST', { id: b.dataset.dyRefresh }); toast('令牌已刷新'); await reloadDB(true); openPlatformAuthSheet(); }
            catch (e) { toast(e.message); }
          };
        });
        body.querySelectorAll('[data-dy-unbind]').forEach((b) => {
          b.onclick = async () => {
            const ok = await confirmSheet('确认解绑抖音账号「' + (b.dataset.dyName || '') + '」？解绑后获客与私信模块将无法再调用该账号的授权令牌。', '确认解绑');
            if (!ok) { openPlatformAuthSheet(); return; }
            try { await api('/api/socialAccounts/' + b.dataset.dyUnbind, 'DELETE'); toast('已解绑'); await reloadDB(true); openPlatformAuthSheet(); }
            catch (e) { toast(e.message); }
          };
        });
      });
  }

  function openRealNameSheet() {
    const a = STATE.db.realNameAuth || {};
    const industries = ['餐饮美食', '美业丽人', '服饰穿搭', '食品生鲜', '3C数码家电', '酒旅景区', '家居日百', '教育培训', '汽车车品', '通用电商', '其他'];
    openSheet(
      '企业实名认证',
      `
        <div class="form-field">
          <div style="font-size:13px;color:var(--ink-2);line-height:1.6">当前状态：<b>${esc(a.status || '未认证')}</b>${a.status === '已驳回' && a.reviewReason ? '<br><span style="color:#fda4af">驳回原因：' + esc(a.reviewReason) + '</span>' : ''}<br>联系人证件号加密存储，页面脱敏展示。</div>
        </div>
        <div class="form-field"><label>企业名称 *</label><input class="form-input" id="rnEntH5" value="${esc(a.enterpriseName || '')}" placeholder="与营业执照一致"></div>
        <div class="form-row2">
          <div class="form-field"><label>所属行业 *</label><select class="form-select" id="rnIndH5">${industries.map((x) => `<option ${a.industry === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="form-field"><label>统一社会信用代码 *</label><input class="form-input" id="rnCreditH5" value="${esc(a.creditCode || '')}" placeholder="18 位" maxlength="18"></div>
        </div>
        <div class="form-field"><label>营业执照图片 *（≤5MB）</label><input class="form-input" type="file" id="rnLicenseH5" accept="image/png,image/jpeg,image/webp">${a.licenseFile ? `<div style="font-size:12px;color:var(--ink-3);margin-top:4px">已上传：${esc(a.licenseFile)}（不重新选择则沿用）</div>` : ''}</div>
        <div class="form-row2">
          <div class="form-field"><label>通讯地址 *</label><input class="form-input" id="rnAddrH5" value="${esc(a.address || '')}" placeholder="省/市/区"></div>
          <div class="form-field"><label>详细地址 *</label><input class="form-input" id="rnDetailH5" value="${esc(a.detailAddress || '')}" placeholder="街道门牌号"></div>
        </div>
        <div class="form-row2">
          <div class="form-field"><label>联系人姓名 *</label><input class="form-input" id="rnContactH5" value="${esc(a.contactName || '')}"></div>
          <div class="form-field"><label>联系人手机号 *</label><input class="form-input" id="rnPhoneH5" value="${esc(a.contactPhone || '')}" placeholder="11 位手机号" maxlength="11"></div>
        </div>
        <div class="form-field"><label>联系人证件号 *</label><input class="form-input" id="rnIdCardH5" value="${esc(a.contactIdCard || '')}" placeholder="18 位身份证号（脱敏显示，修改请重填）" maxlength="18"></div>
        <div class="form-field"><label>品牌名称 *（最多 9 个，逗号分隔）</label><input class="form-input" id="rnBrandsH5" value="${esc((a.brandNames || []).join('，'))}" placeholder="如：智讯云播，云播助手"></div>
        <div class="form-field"><label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" id="rnPromiseH5"> 我承诺所提交资料真实、合法、有效 *</label></div>
      `,
      `<button class="m-btn block" id="rnCancelH5">取消</button><button class="m-btn primary block" id="rnOkH5">提交审核</button>`,
      () => {
        $('#rnCancelH5').onclick = closeSheet;
        $('#rnOkH5').onclick = async () => {
          const f = $('#rnLicenseH5') && $('#rnLicenseH5').files && $('#rnLicenseH5').files[0];
          let licenseDataUrl = '';
          if (f) {
            if (f.size > 5 * 1024 * 1024) return toast('营业执照图片不能超过 5MB');
            licenseDataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(f); });
          }
          try {
            const r = await api('/api/action/submitRealNameAuth', 'POST', {
              enterpriseName: $('#rnEntH5').value.trim(),
              industry: $('#rnIndH5').value,
              creditCode: $('#rnCreditH5').value.trim(),
              licenseDataUrl,
              address: $('#rnAddrH5').value.trim(),
              detailAddress: $('#rnDetailH5').value.trim(),
              contactName: $('#rnContactH5').value.trim(),
              contactPhone: $('#rnPhoneH5').value.trim(),
              contactIdCard: $('#rnIdCardH5').value.trim(),
              brandNames: $('#rnBrandsH5').value.trim(),
              promise: !!$('#rnPromiseH5').checked,
            });
            closeSheet();
            toast(r.msg || '已提交');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }
  function openTaskEditorSheet(task) {
    const isEdit = !!task;
    if (isEdit && (task.status === '直播中' || task.status === '已暂停')) {
      toast('直播中不能修改配置，请先关播');
      return;
    }
    const curMode = (task && task.audio && task.audio.mode) || '5';
    const curRatio = (task && task.audio && task.audio.hostRatio) || 30;
    const voices = STATE.db.voiceClones || [];
    const scripts = STATE.db.scripts || [];
    const products = STATE.db.products || [];
    const frags = (LIVE_WS.fragments && LIVE_WS.fragments.length ? LIVE_WS.fragments : (STATE.db.audioFragments || []));
    const curHostPool = (task && task.audio && task.audio.hostPoolId) || '';
    const curAuxPool = (task && task.audio && task.audio.auxPoolId) || '';
    const curRemixPool = (task && task.audio && task.audio.remixPoolId) || '';
    const streamText = task && Array.isArray(task.stream)
      ? task.stream.map((s) => '【' + (s.name || '段落') + '】' + s.text).join('\n')
      : '【开场暖场】欢迎来到直播间，新进来的朋友点个关注，今天给大家把核心福利讲透。\n【痛点拆解】很多朋友平时买同类产品容易踩坑，核心就看材质和售后。\n【卖点循环】咱们今天直播间源头直发，拍下立享专属福利价，还送运费险。\n【逼单促单】库存只剩最后十几单，看到 1 号链接还在就能拍！';

    let pickedMode = String(curMode);
    let pickedLiveType = (task && task.liveType) || '带货';
    const gb0 = (task && task.groupBuy) || {};

    openSheet(
      isEdit ? '播控配置 · ' + task.name : '新建 AI 开播任务',
      `
        <div class="form-row2">
          <div class="form-field">
            <label>任务名称 *</label>
            <input class="form-input" id="tkName" value="${esc(task ? task.name : '晚场带货 · 爆款专场')}">
          </div>
          <div class="form-field">
            <label>直播平台</label>
            <select class="form-select" id="tkPlat">
              ${PLATFORMS.map((p) => `<option value="${esc(p)}" ${task && task.platform === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-field">
          <label>直播类型</label>
          <div class="mode-grid" id="tkTypeGrid" style="grid-template-columns:repeat(3,1fr)">
            ${['带货', '团购', '普通'].map((t) => `
              <div class="mode-option ${pickedLiveType === t ? 'selected' : ''}" data-ltype="${t}">
                <b>${t}直播</b>
                <span>${t === '带货' ? '卖商品走小黄车/橱窗，话术围绕价格机制与下单转化' : (t === '团购' ? '卖到店券/套餐，话术围绕核销规则、门店地址与营业时间' : '不带货，聊天互动/知识分享，话术围绕留人互动')}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <div id="tkGoodsFields" style="${pickedLiveType === '带货' ? '' : 'display:none'}">
          <div class="form-row2">
            <div class="form-field">
              <label>价格机制</label>
              <input class="form-input" id="tkPriceMech" value="${esc((task && task.priceMechanism) || '')}" placeholder="如：买一送一 / 第二件半价">
            </div>
            <div class="form-field">
              <label>小黄车链接</label>
              <input class="form-input" id="tkCartLink" value="${esc((task && task.cartLink) || '')}" placeholder="粘贴商品链接（选填）">
            </div>
          </div>
        </div>

        <div id="tkGroupFields" style="${pickedLiveType === '团购' ? '' : 'display:none'}">
          <div class="form-field">
            <label>券核销说明</label>
            <input class="form-input" id="tkGbCoupon" value="${esc(gb0.couponNote || '')}" placeholder="如：下单后凭核销码到店使用，过期未用可退">
          </div>
          <div class="form-row2">
            <div class="form-field">
              <label>门店地址</label>
              <input class="form-input" id="tkGbAddr" value="${esc(gb0.storeAddress || '')}" placeholder="如：春熙路 88 号 2 楼">
            </div>
            <div class="form-field">
              <label>营业时间</label>
              <input class="form-input" id="tkGbHours" value="${esc(gb0.businessHours || '')}" placeholder="如：每天 10:00–22:00">
            </div>
          </div>
        </div>

        <div class="form-field">
          <label>选择播报编排模式（8 种防判重架构）</label>
          <div class="mode-grid" id="tkModeGrid">
            ${AUDIO_MODES.map((m) => `
              <div class="mode-option ${String(m.value) === pickedMode ? 'selected' : ''}" data-mval="${m.value}">
                <b>${esc(m.name)} <span class="pill" style="font-size:12px;padding:1px 5px">${esc(m.tag)}</span></b>
                <span>${esc(m.desc)}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="form-row2">
          <div class="form-field">
            <label>播报语种（支持海外自动翻译）</label>
            <select class="form-select" id="tkLang">
              ${LANGUAGES.map((l) => `<option value="${esc(l)}" ${(task && (task.language === l || (task.language === '英文' && l === '英语'))) ? 'selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label>地域方言（17种）</label>
            <select class="form-select" id="tkDialect">
              ${DIALECTS.map((d) => `<option value="${esc(d)}" ${task && task.dialect === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-row2">
          <div class="form-field">
            <label>主播音色</label>
            <select class="form-select" id="tkVoice">
              ${voices.length
                ? voices.map((v) => `<option value="${esc(v.id)}" ${task && task.voice && task.voice.anchor === v.id ? 'selected' : ''}>${esc(v.name)} (${esc(v.gender || '音色')})</option>`).join('')
                : '<option value="">默认系统音色</option>'}
            </select>
          </div>
          <div class="form-field">
            <label>主音频占比 (%)</label>
            <input class="form-input" id="tkRatio" type="number" min="10" max="100" value="${Number(curRatio)}">
          </div>
        </div>

        ${products.length ? `
          <div class="form-field" id="tkProdWrap" style="${pickedLiveType === '普通' ? 'display:none' : ''}">
            <label>关联主推商品（AI 实时改写与弹幕回复严格依据该商品）</label>
            <select class="form-select" id="tkProd">
              <option value="">— 自动匹配在售商品 —</option>
              ${products.map((pr) => `<option value="${esc(pr.id)}" ${task && task.productId === pr.id ? 'selected' : ''}>${esc(pr.name)}（¥${Number(pr.price || 0)}）</option>`).join('')}
            </select>
          </div>
        ` : ''}

        <div class="form-row2">
          <div class="form-field">
            <label>主碎音频池（碎片化/全自由混插）</label>
            <select class="form-select" id="tkHostPool">
              <option value="">— 未绑定（可去工坊·碎音频上传）—</option>
              ${frags.map((fr) => `<option value="${esc(fr.id)}" ${curHostPool === fr.id ? 'selected' : ''}>${esc(fr.name)} (${fr.count || 0}片/${Math.round(fr.totalSec || 0)}s)</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label>辅助 / 二创音频池</label>
            <select class="form-select" id="tkAuxPool">
              <option value="">— 未绑定 —</option>
              ${frags.map((fr) => `<option value="${esc(fr.id)}" ${(curAuxPool === fr.id || curRemixPool === fr.id) ? 'selected' : ''}>${esc(fr.name)} (${fr.count || 0}片)</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-field">
          <label>AI 直播间人设 / 自由发挥指令（选填，全自由/半自由/拟人改写及弹幕回答生效）</label>
          <textarea class="form-textarea" id="tkPrompt" style="min-height:66px" placeholder="例如：语气热情干脆像成都本地老板娘，多强调今天包邮和七天无理由，遇到问价格先报活动价再催拍。">${esc((task && task.customerPrompt) || '')}</textarea>
        </div>

        <div class="form-field">
          <label>多音字校正规则（选填，逗号分隔，如：重=chong2, 行=hang2, 折=zhe2）</label>
          <input class="form-input" id="tkPoly" value="${esc((task && task.audio && task.audio.polyphoneRules) || '')}" placeholder="重=chong2, 行=hang2">
        </div>

        <div class="form-row2">
          <div class="form-field">
            <label>整点报时</label>
            <select class="form-select" id="tkTell">
              <option value="完整" ${!task || !task.tellTime || task.tellTime.style === '完整' ? 'selected' : ''}>开启 · 完整报时</option>
              <option value="简洁" ${task && task.tellTime && task.tellTime.style === '简洁' ? 'selected' : ''}>开启 · 简洁报时</option>
              <option value="关闭" ${task && task.tellTime && !task.tellTime.enabled ? 'selected' : ''}>关闭报时</option>
            </select>
          </div>
          <div class="form-field">
            <label>冷场插话间隔(秒)</label>
            <input class="form-input" id="tkIdle" type="number" min="30" max="600" value="${(task && task.insert && task.insert.idleSeconds) || 90}">
          </div>
        </div>

        <div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:12.5px;color:var(--ink-3)">夜间免打扰默认 23:00–08:00</span>
          <button class="m-btn sm" id="btnPreviewTell" type="button">${IC.clock} 预览报时口播</button>
        </div>

        ${scripts.length ? `
          <div class="form-field">
            <label>从话术库快速载入（可选）</label>
            <select class="form-select" id="tkPickScript">
              <option value="">-- 手动编辑下方分段文案 --</option>
              ${scripts.map((s) => `<option value="${esc(s.id)}">${esc(s.scene)} · ${esc(s.product || cut(s.content, 18))}</option>`).join('')}
            </select>
          </div>
        ` : ''}

        <div class="form-row2">
          <div class="form-field">
            <label>定时自动开播 (HH:MM)</label>
            <input class="form-input" id="tkDailyStart" placeholder="留空不自动开播，如 09:00" value="${esc((task && task.schedule && task.schedule.dailyStart) || '')}">
          </div>
          <div class="form-field">
            <label>定时自动关播 (HH:MM)</label>
            <input class="form-input" id="tkDailyStop" placeholder="如 23:00" value="${esc((task && task.schedule && task.schedule.dailyStop) || '')}">
          </div>
        </div>
        <div class="form-field" style="display:flex;align-items:center;gap:8px">
          <input type="checkbox" id="tkSemiAuto" style="width:18px;height:18px" ${(task && task.semiAutoReply) ? 'checked' : ''}>
          <label for="tkSemiAuto" style="margin:0">开启半自动弹幕接管（观众问答先入人工确认条）</label>
        </div>

        <div class="form-field">
          <label>直播口播话术（按【小标题】自动切分时间轴段落）</label>
          <textarea class="form-textarea" id="tkStream" style="min-height:130px">${esc(streamText)}</textarea>
        </div>
      `,
      `<button class="m-btn block" id="tkCancel">取消</button><button class="m-btn primary block" id="tkSave">${isEdit ? '保存配置' : '创建并进入中控'}</button>`,
      (body) => {
        $$('.mode-option', body).forEach((card) => {
          card.onclick = () => {
            pickedMode = card.dataset.mval;
            $$('.mode-option', body).forEach((x) => x.classList.toggle('selected', x.dataset.mval === pickedMode));
          };
        });

        const pickSel = $('#tkPickScript');
        if (pickSel) {
          pickSel.onchange = () => {
            const sc = scripts.find((s) => s.id === pickSel.value);
            if (sc) $('#tkStream').value = sc.content;
          };
        }

        $('#btnPreviewTell').onclick = async () => {
          try {
            const st = $('#tkTell').value;
            if (st === '关闭') { toast('当前选择为关闭报时'); return; }
            const r = await api('/api/action/previewTellTime', 'POST', { style: st, online: 168 });
            toast('报时预览：' + r.content);
          } catch (e) { toast(e.message); }
        };

        $('#tkCancel').onclick = closeSheet;
        $$('#tkTypeGrid [data-ltype]').forEach((el) => {
          el.onclick = () => {
            pickedLiveType = el.dataset.ltype;
            $$('#tkTypeGrid [data-ltype]').forEach((x) => x.classList.toggle('selected', x === el));
            const show = (id, on) => { const n = $(id); if (n) n.style.display = on ? '' : 'none'; };
            show('#tkGoodsFields', pickedLiveType === '带货');
            show('#tkGroupFields', pickedLiveType === '团购');
            show('#tkProdWrap', pickedLiveType !== '普通');
          };
        });
        $('#tkSave').onclick = async () => {
          const tellVal = $('#tkTell').value;
          const auxId = $('#tkAuxPool') ? $('#tkAuxPool').value : '';
          const payload = {
            ...(isEdit ? { id: task.id } : {}),
            name: $('#tkName').value.trim() || '未命名开播任务',
            platform: $('#tkPlat').value,
            liveType: pickedLiveType,
            priceMechanism: $('#tkPriceMech') ? $('#tkPriceMech').value.trim() : '',
            cartLink: $('#tkCartLink') ? $('#tkCartLink').value.trim() : '',
            groupBuy: {
              couponNote: $('#tkGbCoupon') ? $('#tkGbCoupon').value.trim() : '',
              storeAddress: $('#tkGbAddr') ? $('#tkGbAddr').value.trim() : '',
              businessHours: $('#tkGbHours') ? $('#tkGbHours').value.trim() : '',
            },
            language: $('#tkLang').value,
            dialect: $('#tkDialect').value,
            productId: pickedLiveType === '普通' ? '' : ($('#tkProd') ? $('#tkProd').value : (task ? task.productId || '' : '')),
            customerPrompt: $('#tkPrompt') ? $('#tkPrompt').value.trim() : '',
            streamText: $('#tkStream').value.trim(),
            audio: {
              mode: pickedMode,
              hostRatio: Number($('#tkRatio').value) || 30,
              hostPoolId: $('#tkHostPool') ? $('#tkHostPool').value : '',
              auxPoolId: pickedMode === '7' ? '' : auxId,
              remixPoolId: pickedMode === '7' ? auxId : '',
              polyphoneRules: $('#tkPoly') ? $('#tkPoly').value.trim() : '',
            },
            voice: {
              anchor: $('#tkVoice').value,
              partners: (voices.filter((v) => v.id !== $('#tkVoice').value).slice(0, 4).map((v) => v.id)),
              rotateMinutes: 15,
            },
            tellTime: {
              enabled: tellVal !== '关闭',
              style: tellVal === '关闭' ? '完整' : tellVal,
              quietStart: '23:00',
              quietEnd: '08:00',
              withOnline: true,
            },
            insert: {
              enabled: true,
              idleSeconds: Number($('#tkIdle').value) || 90,
              maxPerHour: 15,
            },
            schedule: {
              enabled: Boolean(($('#tkDailyStart') && $('#tkDailyStart').value.trim()) || ($('#tkDailyStop') && $('#tkDailyStop').value.trim())),
              dailyStart: $('#tkDailyStart') ? $('#tkDailyStart').value.trim() : '',
              dailyStop: $('#tkDailyStop') ? $('#tkDailyStop').value.trim() : '',
            },
            semiAutoReply: Boolean($('#tkSemiAuto') && $('#tkSemiAuto').checked),
          };
          try {
            const r = await api('/api/action/saveLiveTask', 'POST', payload);
            if (r && r.item) STATE.activeTaskId = r.item.id;
            closeSheet();
            toast(isEdit ? '播控配置已更新' : '任务已创建（共 ' + (r.segments || 0) + ' 段）');
            await reloadDB();
            switchTab('live');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /* ==========================================================================
     Tab 3：话术与音色工坊（Studio — 智能话术 / 声音克隆 / 关键词规则 / 互动欢迎语）
     ========================================================================== */

  function renderStudioTab() {
    const vp = $('#viewport');
    const sub = STATE.studioSub;

    vp.innerHTML = `
      <div class="app-header">
        <div>
          <div class="app-header-title">AI 话术与音色工坊</div>
          <div class="app-header-sub">多版本结构化写稿 · 合规红线检测 · 克隆音色 · 弹幕引擎</div>
        </div>
      </div>

      <div class="segmented">
        <button class="seg-btn ${sub === 'scripts' ? 'active' : ''}" data-ssub="scripts">智能话术</button>
        <button class="seg-btn ${sub === 'voices' ? 'active' : ''}" data-ssub="voices">声音克隆</button>
        <button class="seg-btn ${sub === 'fragments' ? 'active' : ''}" data-ssub="fragments">碎音频</button>
        <button class="seg-btn ${sub === 'keywords' ? 'active' : ''}" data-ssub="keywords">关键词</button>
        <button class="seg-btn ${sub === 'greetings' ? 'active' : ''}" data-ssub="greetings">互动语</button>
        <button class="seg-btn ${sub === 'products' ? 'active' : ''}" data-ssub="products">商品素材</button>
      </div>

      <div id="studioSubBody"></div>
    `;

    $$('[data-ssub]', vp).forEach((b) => {
      b.onclick = () => { STATE.studioSub = b.dataset.ssub; renderStudioTab(); };
    });

    const box = $('#studioSubBody');
    if (sub === 'scripts') renderScriptsSub(box);
    else if (sub === 'voices') renderVoicesSub(box);
    else if (sub === 'fragments') renderFragmentsSub(box);
    else if (sub === 'keywords') renderKeywordsSub(box);
    else if (sub === 'products') renderProductsSub(box);
    else renderGreetingsSub(box);
  }

  /* ---- 3.1 智能话术 ---- */

  /** 重点行业包卡片（H5）：内置行业模板 + 问答规则 + 自检增项，一键启用（重复启用不重复生成） */
  async function renderH5IndustryPacks() {
    const bar = $('#h5PackBar');
    if (!bar) return;
    if (!STATE.industryPacks) {
      try {
        const d = await api('/api/action/scriptAssets', 'POST', {});
        STATE.industryPacks = (d && d.industryPacks) || [];
      } catch (e) { STATE.industryPacks = []; }
      if (!$('#h5PackBar')) return; // 已切走
    }
    const packs = STATE.industryPacks || [];
    if (!packs.length) { bar.innerHTML = ''; return; }
    const scripts = STATE.db.scripts || [];
    const rules = STATE.db.autoReplies || [];
    bar.innerHTML = packs.map((pk) => {
      const scriptItem = scripts.find((s) => s.source === 'industry-pack' && s.industry === pk.industry);
      const qaEnabled = rules.filter((r) => r.pack === pk.industry).length;
      const enabled = qaEnabled > 0;
      const skel = (pk.skeleton || []).map((n, i) => `<span class="pill muted">${i + 1}. ${esc(n)}</span>`).join('');
      const actions = enabled
        ? `<button class="m-btn primary" data-h5pack-script="${esc(scriptItem ? scriptItem.id : '')}">${IC.fileText} 查看生成的话术</button>
           <button class="m-btn" data-h5pack-rules="1">${IC.message} 查看问答规则</button>`
        : `<button class="m-btn primary block" data-h5pack-apply="${esc(pk.industry)}">${IC.package} 一键启用行业包</button>`;
      return `
        <div class="list-card" style="border:1px solid var(--line-strong);margin-bottom:12px">
          <div class="list-card-top">
            <div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span style="font-size:13px;font-weight:700;color:var(--ink-2)">重点行业包</span>
                ${enabled ? '<span class="pill ok">已启用</span>' : '<span class="pill">未启用</span>'}
              </div>
              <div class="list-card-title" style="margin-top:4px">${esc(pk.label || pk.industry)}</div>
            </div>
          </div>
          <div style="font-size:14px;line-height:1.65;color:var(--ink);margin-top:6px">${esc(pk.hint || '')}</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px">
            <span class="pill">话术 ${pk.blockCount || 0} 段</span>
            <span class="pill">问答规则 ${pk.qaCount || 0} 条</span>
            <span class="pill">自检增项 ${(pk.preflight || []).length} 条</span>
            <span class="pill muted">直播类型：${esc(pk.liveType || '普通')}</span>
          </div>
          ${skel ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px">${skel}</div>` : ''}
          ${(pk.preflight || []).length ? `<div style="font-size:14px;line-height:1.65;color:var(--ink-2);margin-top:8px">自检增项：${pk.preflight.map((x) => esc(x)).join('；')}</div>` : ''}
          ${pk.complianceNote ? `<div style="font-size:14px;line-height:1.65;color:var(--ink-2);margin-top:6px">${esc(pk.complianceNote)}</div>` : ''}
          <div style="font-size:14px;line-height:1.6;margin-top:8px">${enabled
            ? '话术已在话术库 · 问答规则已启用 ' + qaEnabled + ' 条 · 开播自检已含行业增项'
            : '启用后自动生成话术记录并开启问答规则，重复启用不会重复生成'}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${actions}</div>
        </div>`;
    }).join('');

    $$('[data-h5pack-apply]', bar).forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await api('/api/action/applyIndustryPack', 'POST', { industry: b.dataset.h5packApply });
          toast('行业包已启用：话术 ' + (r.blocks || 0) + ' 段，问答新增 ' + (r.qaAdded || 0) + ' 条');
          await reloadDB(true);
          renderScriptsSub($('#studioSubBody'));
          openSheet('行业包已启用',
            `<div style="font-size:14px;line-height:1.75;white-space:pre-wrap">${esc(r.notice || '已启用')}</div>`,
            `<button class="m-btn block" id="h5packSheetRules">${IC.message} 查看问答规则</button><button class="m-btn primary block" id="h5packSheetScript">${IC.fileText} 查看生成的话术</button>`,
            (body, foot) => {
              const rs = $('#h5packSheetRules', foot);
              const ss = $('#h5packSheetScript', foot);
              if (rs) rs.onclick = () => { closeSheet(); STATE.studioSub = 'keywords'; renderStudioTab(); };
              if (ss) ss.onclick = () => {
                closeSheet();
                const s = (STATE.db.scripts || []).find((x) => x.id === (r.item && r.item.id));
                if (s) openAuditScriptSheet(s.content, s);
              };
            });
        } catch (e) { toast(e.message); b.disabled = false; }
      };
    });
    $$('[data-h5pack-script]', bar).forEach((b) => {
      b.onclick = () => {
        const s = (STATE.db.scripts || []).find((x) => x.id === b.dataset.h5packScript);
        if (s) openAuditScriptSheet(s.content, s);
      };
    });
    $$('[data-h5pack-rules]', bar).forEach((b) => {
      b.onclick = () => { STATE.studioSub = 'keywords'; renderStudioTab(); };
    });
  }

  function renderScriptsSub(box) {
    const list = STATE.db.scripts || [];
    box.innerHTML = `
      <div id="h5PackBar"></div>
      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px">
        <button class="m-btn primary sm" id="btnGenPro" style="padding:10px">${IC.sparkles} AI 多版本写稿</button>
        <button class="m-btn primary sm" id="btnVarWiz" style="padding:10px">🧩 变量改写向导</button>
        <button class="m-btn sm" id="btnRewrite" style="padding:10px">${IC.pencil} 口播文案改写</button>
        <button class="m-btn sm" id="btnAuditText" style="padding:10px">${IC.shield} 违禁词合规自检</button>
        <button class="m-btn sm" id="btnPrivateTpl" style="padding:10px">${IC.package} 载入私域8段样板</button>
      </div>

      ${list.length ? list.map((s) => {
        const lvl = s.riskLevel === 'hard' ? 'live' : (s.riskLevel === 'soft' ? 'warn' : 'ok');
        const lvlTxt = s.riskLevel === 'hard' ? '含红线词' : (s.riskLevel === 'soft' ? '软提示' : '合规通过');
        return `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div class="list-card-title">${esc(s.product || s.scene || '未命名话术')}</div>
                <div style="display:flex;gap:5px;margin-top:4px">
                  <span class="pill">${esc(s.scene || '带货直播')}</span>
                  <span class="pill ${lvl}">${lvlTxt}</span>
                  <span class="pill muted">${String(s.content || '').length} 字</span>
                </div>
              </div>
            </div>
            <div class="list-card-desc" style="margin-top:6px">${esc(s.content)}</div>
            <div class="list-card-foot">
              <span>${fmtTime(s.createdAt)}</span>
              <div style="display:flex;gap:6px">
                <button class="m-btn sm" data-view-script="${esc(s.id)}">详情/自检</button>
                <button class="m-btn sm primary" data-use-script="${esc(s.id)}">一键建任务</button>
              </div>
            </div>
          </div>
        `;
      }).join('') : '<div class="empty-state">暂无话术，点击上方「AI 多版本写稿」立即生成</div>'}
    `;

    $('#btnGenPro').onclick = openAiScriptSheet;
    renderH5IndustryPacks();
    if ($('#btnVarWiz')) $('#btnVarWiz').onclick = openVariableWizardSheet;
    $('#btnRewrite').onclick = openRewriteSheet;
    $('#btnAuditText').onclick = () => openAuditScriptSheet('');
    $('#btnPrivateTpl').onclick = async () => {
      try {
        await api('/api/action/privateAiTemplate', 'POST', { product: '企业获客实战营', group: 'VIP福利群', industry: '本地生活' });
        toast('已载入私域引流 8 段循环样板话术');
        await reloadDB();
      } catch (e) { toast(e.message); }
    };

    $$('[data-view-script]', box).forEach((b) => {
      b.onclick = () => {
        const s = list.find((x) => x.id === b.dataset.viewScript);
        if (s) openAuditScriptSheet(s.content, s);
      };
    });

    $$('[data-use-script]', box).forEach((b) => {
      b.onclick = async () => {
        const s = list.find((x) => x.id === b.dataset.useScript);
        if (!s) return;
        try {
          const r = await api('/api/action/saveLiveTask', 'POST', {
            name: (s.product || s.scene || '新直播') + ' · 自动场',
            platform: '抖音',
            scriptId: s.id,
            audio: { mode: '5', hostRatio: 30 },
          });
          if (r && r.item) STATE.activeTaskId = r.item.id;
          toast('已用该话术建好开播任务！');
          await reloadDB();
          switchTab('live');
        } catch (e) { toast(e.message); }
      };
    });
  }

  /** 图片文件 → 压缩后的 JPEG data URL（最长边 1024） */
  async function fileToImageDataUrlH5(file) {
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

  /** 生成结果审核：可编辑 → 存入话术库（按图生成共用） */
  function openScriptReviewSheet(title, content, notice, meta) {
    const m = meta || {};
    openSheet(
      title,
      `
        ${notice ? `<div class="form-field"><div style="font-size:13px;color:var(--ink-2);line-height:1.6">${esc(notice)}</div></div>` : ''}
        <div class="form-field">
          <label>话术内容（可直接修改）</label>
          <textarea class="form-textarea" id="rvContentH5" style="min-height:200px">${esc(content || '')}</textarea>
        </div>
      `,
      `<button class="m-btn block" id="rvCancel">关闭</button><button class="m-btn primary block" id="rvSave">存入话术库</button>`,
      () => {
        $('#rvCancel').onclick = closeSheet;
        $('#rvSave').onclick = async () => {
          try {
            await api('/api/scripts', 'POST', { scene: m.scene || '带货直播', product: m.product || '', content: $('#rvContentH5').value, source: m.source || 'local' });
            closeSheet();
            toast('已存入话术库');
            await reloadDB();
            switchTab('studio', 'scripts');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /** 变量改写向导：原文 → 变量化改写 → 效果预览 → 存入话术库 */
  function openVariableWizardSheet() {
    const prods = STATE.db.products || [];
    openSheet(
      '🧩 话术变量改写向导',
      `
        ${stepBarHTML(['贴原文', '变量化改写', '预览效果', '存入话术库'], 0)}
        <div class="effect-demo">
          <div class="effect-demo-title">效果展示（取自系统内置《私域经营打法》真实话术）</div>
          <div class="effect-demo-row"><span class="effect-demo-tag src">原话术</span>刚刚刷进直播间的朋友，先别急着划走，花两分钟听句大实话。这套打法的核心只有八个字：不出门、不开口、可复制。</div>
          <div class="effect-demo-row"><span class="effect-demo-tag dst">变量版</span><code>{刚刚刷进|刚点进}</code>直播间的朋友，<code>{先别急着划走|先停两秒}</code>，花两分钟听句大实话。这套打法的核心<code>{只有|就}</code>八个字：不出门、不开口、可复制。</div>
          <div style="font-size:12px;color:var(--ink-3);margin-top:6px">播报时每组变量随机抽一个说法，同一段话每轮都不完全一样，防重复、防判重。</div>
        </div>
        <div class="form-field">
          <div style="font-size:13px;color:var(--ink-2);line-height:1.6">把原文改写成带 {选项1|选项2|选项3} 分支变量与 {产品}/{价格} 占位符的版本，播报时每组分支随机抽一个说法防重。走模型通道计费（3 算力），无通道时本地规则改写并标注来源。</div>
        </div>
        <div class="form-field">
          <label>关联商品（自动替换 {产品}/{价格}）</label>
          <select class="form-select" id="vwProdIdH5">
            <option value="">— 不绑定商品 —</option>
            ${prods.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}（¥${Number(p.price || 0)}）</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label>① 原文话术 *</label>
          <textarea class="form-textarea" id="vwSrcH5" placeholder="粘贴要变量化改写的话术…">欢迎来到直播间，今天给大家带来夏季冰丝防晒衣，只要79元，赶紧点击下方小黄车，不要错过！</textarea>
        </div>
        <div class="form-field">
          <label>② 变量化改写结果（可编辑）</label>
          <textarea class="form-textarea" id="vwOutH5" placeholder="点下方「开始变量化改写」生成"></textarea>
        </div>
        <div class="form-field">
          <label>③ 效果预览（随机抽 3 次）</label>
          <div id="vwExamplesH5" style="font-size:13px;line-height:1.6;white-space:pre-wrap;color:var(--ink-2)">—</div>
        </div>
      `,
      `<button class="m-btn block" id="vwCancel">关闭</button><button class="m-btn block" id="vwSave">存入话术库</button><button class="m-btn primary block" id="vwGo">开始变量化改写</button>`,
      () => {
        let vwSource = 'local';
        $('#vwCancel').onclick = closeSheet;
        $('#vwGo').onclick = async () => {
          const src = $('#vwSrcH5').value.trim();
          if (!src) return toast('请先填写原文话术');
          try {
            const r = await api('/api/action/variableRewrite', 'POST', { text: src, productId: $('#vwProdIdH5').value });
            $('#vwOutH5').value = r.content || '';
            vwSource = r.source || 'local';
            $('#vwExamplesH5').textContent = (r.examples || []).map((e, i) => '示例' + (i + 1) + '：' + e).join('\n\n') || '—';
            toast(r.notice || '改写完成');
          } catch (e) { toast(e.message); }
        };
        $('#vwSave').onclick = async () => {
          const v = $('#vwOutH5').value.trim();
          if (!v) return toast('先生成改写结果');
          const pr = (STATE.db.products || []).find((x) => x.id === $('#vwProdIdH5').value);
          try {
            await api('/api/scripts', 'POST', { scene: '改写文案', product: pr ? pr.name : '', content: v, source: vwSource });
            closeSheet();
            toast('已存入话术库');
            await reloadDB();
            switchTab('studio', 'scripts');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openAiScriptSheet() {
    openSheet(
      'AI 结构化多版本话术生成',
      `
        ${stepBarHTML(['选场景类型', '填商品信息', 'AI 生成', '审核存库'], 1)}
        <div class="form-row2">
          <div class="form-field">
            <label>直播场景</label>
            <select class="form-select" id="spScene">
              <option>带货直播</option><option>团购直播</option><option>普通直播</option><option>私域引流</option>
            </select>
          </div>
          <div class="form-field">
            <label>目标平台</label>
            <select class="form-select" id="spPlat">
              <option>抖音</option><option>视频号</option><option>快手</option><option>小红书</option><option>美团</option>
            </select>
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>所属行业</label>
            <select class="form-select" id="spIndustry">
              <option>通用电商</option><option>餐饮美食</option><option>美业丽人</option><option>服饰穿搭</option>
              <option>食品生鲜</option><option>3C数码家电</option><option>酒旅景区</option><option>家居日百</option>
              <option>教育培训</option><option>汽车车品</option>
            </select>
          </div>
          <div class="form-field">
            <label>主播口吻</label>
            <select class="form-select" id="spStyle">
              <option value="passion">激情促单型</option>
              <option value="expert">专业干货拆解</option>
              <option value="chatty">闺蜜/朋友种草</option>
              <option value="store">门店实景/产地直发</option>
            </select>
          </div>
        </div>
        ${(STATE.db.products || []).length ? `
        <div class="form-field">
          <label>从商品素材库导入（推荐）</label>
          <select class="form-select" id="spProdSel">
            <option value="">— 不使用素材，手动填写 —</option>
            ${(STATE.db.products || []).map((pr) => `<option value="${esc(pr.id)}">${esc(pr.name)}（¥${Number(pr.price || 0)}）</option>`).join('')}
          </select>
        </div>` : ''}
        <div class="form-field">
          <label>主推产品 / 直播主题 *</label>
          <input class="form-input" id="spProd" value="双人核销火锅团购套餐" placeholder="如：便携式破壁豆浆机">
        </div>
        <div class="form-field">
          <label>核心卖点（逗号分隔）</label>
          <input class="form-input" id="spSell" value="鲜切吊龙不限量, 锅底全含, 不用预约随时退">
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>直播间福利价</label>
            <input class="form-input" id="spPrice" value="128元双人餐">
          </div>
          <div class="form-field">
            <label>一次生成版本数</label>
            <select class="form-select" id="spCount">
              <option value="3">3 个防重版本</option><option value="2">2 个版本</option><option value="1">1 个标准版</option>
            </select>
          </div>
        </div>
        <div class="form-field">
          <label>商品图片（按图生成用，最多 6 张）</label>
          <input class="form-input" type="file" id="spImgs" accept="image/*" multiple>
          <div id="spImgPrev" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div>
        </div>
      `,
      `<button class="m-btn block" id="spCancel">取消</button><button class="m-btn block" id="spImgOk">📷 按图生成</button><button class="m-btn primary block" id="spOk">生成并合规自检</button>`,
      () => {
        $('#spCancel').onclick = closeSheet;
        const sel = $('#spProdSel');
        if (sel) {
          sel.onchange = () => {
            const pr = (STATE.db.products || []).find((x) => x.id === sel.value);
            if (!pr) return;
            $('#spProd').value = pr.name;
            $('#spSell').value = (pr.sellingPoints || []).join(', ');
            $('#spPrice').value = Number(pr.price || 0) + '元';
          };
        }
        if ($('#spImgs')) $('#spImgs').onchange = () => {
          const box = $('#spImgPrev');
          if (box) box.innerHTML = [...$('#spImgs').files].slice(0, 6).map((f) => `<img src="${URL.createObjectURL(f)}" style="width:48px;height:48px;object-fit:cover;border-radius:8px">`).join('');
        };
        $('#spImgOk').onclick = async () => {
          const files = ($('#spImgs') && $('#spImgs').files) ? [...$('#spImgs').files].slice(0, 6) : [];
          if (!files.length) return toast('请先选择商品图片（最多 6 张）');
          const sceneVal = $('#spScene').value;
          const prodVal = $('#spProd').value.trim();
          try {
            const images = [];
            for (const f of files) images.push(await fileToImageDataUrlH5(f));
            const r = await api('/api/action/generateScriptFromImages', 'POST', {
              images,
              productId: sel ? sel.value : '',
              product: prodVal,
              scene: sceneVal,
              selling: $('#spSell').value.trim(),
              price: $('#spPrice').value.trim(),
              industry: $('#spIndustry').value,
              style: $('#spStyle').value,
            });
            closeSheet();
            openScriptReviewSheet('📷 按图生成结果', r.content || '', r.notice || '', { scene: sceneVal, product: prodVal, source: r.source || 'local' });
          } catch (e) { toast(e.message); }
        };
        $('#spOk').onclick = async () => {
          try {
            const r = await api('/api/action/generateScriptPro', 'POST', {
              scene: $('#spScene').value,
              platform: $('#spPlat').value,
              industry: $('#spIndustry').value,
              style: $('#spStyle').value,
              productId: sel ? sel.value : '',
              product: $('#spProd').value.trim(),
              selling: $('#spSell').value.trim(),
              price: $('#spPrice').value.trim(),
              count: Number($('#spCount').value) || 3,
            });
            closeSheet();
            toast((r.source === 'ai' ? '大模型' : '行业引擎') + '已生成 ' + (r.versions ? r.versions.length : 3) + ' 套分段口播稿');
            await reloadDB();
            switchTab('studio', 'scripts');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openRewriteSheet() {
    openSheet(
      'AI 口播化改写（消耗 3 算力）',
      `
        ${stepBarHTML(['贴原文', 'AI 改写', '存入话术库'], 0)}
        <div class="form-field">
          <label>产品 / 主题</label>
          <input class="form-input" id="rwProd" placeholder="如：颈椎按摩仪">
        </div>
        <div class="form-field">
          <label>粘贴原始商品详情或平铺文案 *</label>
          <textarea class="form-textarea" id="rwContent" placeholder="粘贴需要改成直播间口播节奏的文字…">本款热敷按摩仪采用脉冲加恒温热敷双模设计，重量仅160克，充一次电可用7天，适合上班族日常舒缓。</textarea>
        </div>
      `,
      `<button class="m-btn block" id="rwCancel">取消</button><button class="m-btn primary block" id="rwOk">立即改写</button>`,
      () => {
        $('#rwCancel').onclick = closeSheet;
        $('#rwOk').onclick = async () => {
          try {
            await api('/api/action/rewriteScript', 'POST', {
              product: $('#rwProd').value.trim(),
              content: $('#rwContent').value.trim(),
            });
            closeSheet();
            toast('口播改写完成，已存入话术库');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openAuditScriptSheet(initialText, scriptItem) {
    const sample = initialText || '家人们今天这款绝对全网最低价，百分百包治百病，稳赚不赔躺赚副业，加我微信私聊领资料！';
    openSheet(
      scriptItem ? ('话术详情 · ' + (scriptItem.product || scriptItem.scene)) : '直播违禁词与防重工作台',
      `
        <div class="form-field">
          <label>口播文案编辑与合规洗白（可用 ||| 拼接多变体防重）</label>
          <textarea class="form-textarea" id="auText" style="min-height:135px">${esc(sample)}</textarea>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button class="m-btn sm primary" id="auFix" type="button">${IC.sparkles} 一键自动洗白违禁词</button>
          <button class="m-btn sm" id="auGenVar" type="button">${IC.refresh} 生成防重变体池(||)</button>
        </div>
        <div id="auResult"></div>
      `,
      `<button class="m-btn block" id="auClose">关闭</button><button class="m-btn primary block" id="auRun">运行红线扫描</button>`,
      () => {
        $('#auClose').onclick = closeSheet;
        const runScan = async () => {
          try {
            const r = await api('/api/action/auditScriptText', 'POST', { text: $('#auText').value });
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.content)}</div>`;
          } catch (e) { toast(e.message); }
        };
        $('#auRun').onclick = runScan;
        $('#auFix').onclick = async () => {
          try {
            const r = await api('/api/action/fixScriptCompliance', 'POST', {
              text: $('#auText').value,
              id: scriptItem ? scriptItem.id : '',
              save: !!scriptItem,
            });
            $('#auText').value = r.text || $('#auText').value;
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.notice)}</div>`;
            toast(r.fixedCount > 0 ? ('已洗白 ' + r.fixedCount + ' 处') : '未检出违禁词');
            if (scriptItem) await reloadDB();
          } catch (e) { toast(e.message); }
        };
        $('#auGenVar').onclick = async () => {
          try {
            const r = await api('/api/action/generalizeScript', 'POST', { text: $('#auText').value.slice(0, 600), count: 3 });
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.notice)}\n\n${esc(r.pooledText)}</div>`;
            toast('已生成防重变体池');
          } catch (e) { toast(e.message); }
        };
        if (initialText) runScan();
      }
    );
  }

  /* ---- 3.2 声音克隆（真实复刻 + 录音上传 + 云端状态轮询） ---- */
  function renderVoicesSub(box) {
    const all = STATE.db.voiceClones || [];
    const cap = STATE.voiceCap || {};
    const realCap = !!cap.real;
    const slot = voiceSlotInfoH5();
    const f = STATE.voiceFilter || { language: '全部', dialect: '全部', source: 'all' };
    const list = all.filter((v) => {
      if (f.language !== '全部' && (v.language || '中文') !== f.language) return false;
      if (f.dialect !== '全部' && (v.dialect || '普通话') !== f.dialect) return false;
      if (f.source === 'builtin' && v.engine !== '系统内置') return false;
      if (f.source === 'clone' && v.engine === '系统内置') return false;
      return true;
    });
    const fsel = (id, opts, val) => `<select class="form-select" id="${id}" style="flex:1;min-width:0">${opts.map((o) => `<option value="${esc(o.v)}" ${String(val) === String(o.v) ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>`;

    box.innerHTML = `
      <div class="hint-card ${realCap ? 'ok' : 'warn'}">
        <div class="hint-card-title">${realCap ? IC.check + ' 真实复刻已就绪' : IC.alert + ' 声音克隆'}</div>
        <div class="hint-card-body">${esc(cap.hint || '录制 5–30 秒样本即可生成专属音色。')}</div>
      </div>

      <div class="card" style="margin-bottom:12px">
        <div class="card-head">
          <span class="card-title">🎙️ 声音槽位</span>
          <button class="card-more" id="btnBuySlotsH5">购买槽位</button>
        </div>
        <div class="slot-grid">
          <div class="slot-box"><span>槽位总数</span><b>${Number(slot.total) || 0}</b></div>
          <div class="slot-box"><span>已用</span><b>${Number(slot.used) || 0}</b></div>
          <div class="slot-box hot"><span>剩余可用</span><b>${Number(slot.remain) || 0}</b></div>
        </div>
        <div style="font-size:12px;color:var(--ink-3)">套餐含 ${Number(slot.planVoices) || 0} 个 + 已购 ${Number(slot.purchased) || 0} 个 · 系统内置音色不占槽位 · 单价 ${Number(slot.pricePerSlot) || 50} 算力/个</div>
      </div>

      <button class="m-btn primary block" id="btnNewVoice" style="margin-bottom:12px">${IC.mic} 录制样本 · 克隆真人音色</button>

      <div style="display:flex;gap:8px;margin-bottom:6px">
        ${fsel('vfLangH5', [{ v: '全部', l: '全部语种' }, ...LANGUAGES.map((x) => ({ v: x, l: x }))], f.language)}
        ${fsel('vfDialectH5', [{ v: '全部', l: '全部方言' }, ...DIALECTS.map((x) => ({ v: x, l: x }))], f.dialect)}
        ${fsel('vfSourceH5', [{ v: 'all', l: '全部来源' }, { v: 'builtin', l: '系统音色' }, { v: 'clone', l: '我的克隆' }], f.source)}
      </div>
      <div style="font-size:12px;color:var(--ink-3);margin-bottom:10px">共 ${list.length} / ${all.length} 个音色 · 标「暂不可试听」的系统音色试听为参考朗读</div>

      ${list.length ? list.map((v) => {
        const isReal = v.mode === 'real' && v.providerVoiceId;
        const mapped = v.providerVoices ? Object.keys(v.providerVoices).some((k) => String(v.providerVoices[k] || '').trim()) : true;
        const badge = v.status === '训练失败'
          ? '<span class="pill danger">训练失败</span>'
          : (v.status === '训练中'
            // 轮询器在后台自动查，运营不用手点；把「第几次、多久前查的」显示出来才有安全感
            ? `<span class="pill warn">复刻中${v.pollCount ? ' · 已查 ' + v.pollCount + ' 次' : ''}</span>`
            : '<span class="pill ok">训练完成</span>');
        return `
        <div class="list-card">
          <div class="list-card-top">
            <div style="display:flex;gap:10px;align-items:center">
              <span class="voice-avatar" style="width:36px;height:36px;font-size:14px">${esc((v.name || '音').slice(0, 1))}</span>
              <div>
                <div class="list-card-title">${esc(v.name)} ${isReal ? '<span class="pill live-s">真实</span>' : (v.engine === '系统内置' ? '<span class="pill muted">系统</span>' : '')}${v.engine === '系统内置' && v.providerVoices ? (mapped ? ' <span class="pill ok">已映射</span>' : ' <span class="pill warn">暂不可试听</span>') : ''}</div>
                <div style="font-size:12.5px;color:var(--ink-3);margin-top:2px">${esc(v.role || '主播')} · ${esc(v.gender || '女声')} · ${esc(v.language || '中文')} · ${esc(v.dialect || '普通话')}${v.style ? ' · ' + esc(v.style) : ''}</div>
              </div>
            </div>
            ${badge}
          </div>
          ${v.providerVoiceId ? `<div class="list-card-meta"><span>voice_id</span><code>${esc(v.providerVoiceId)}</code></div>` : ''}
          ${v.failReason ? `<div class="list-card-err">${esc(v.failReason)}</div>` : ''}
          ${v.lastPollError ? `<div class="list-card-err">最近一次查询异常：${esc(v.lastPollError)}</div>` : ''}
          <div style="display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--line);margin:8px 0">
            <div class="h5-wave" id="h5Wave_${esc(v.id)}">${'<i></i>'.repeat(16)}</div>
            <button class="m-btn sm primary" data-try-voice="${esc(v.id)}">▶ 试听音色</button>
          </div>
          <div class="list-card-foot">
            <span>${esc(v.status === '训练中' && v.lastPolledAt
              ? ('后台自动查询中 · 上次 ' + timeAgo(v.lastPolledAt))
              : (v.statusMessage || ('样本时长：' + (v.duration || '10秒'))))}</span>
            <button class="m-btn sm" data-reclone="${esc(v.id)}">复查</button>
            ${v.engine !== '系统内置' ? `<button class="m-btn sm" data-retrain="${esc(v.id)}">再训练 ${Number(v.trainCount) || 0}/15</button>` : ''}
            <button class="m-btn sm danger" data-del-voice="${esc(v.id)}">删除</button>
          </div>
        </div>`;
      }).join('') : '<div class="empty-state">当前筛选下没有音色，换个语种/方言试试，或录一段样本克隆自己的声音</div>'}
    `;

    $('#btnNewVoice').onclick = () => openVoiceCloneSheet();
    const buySlotsBtn = $('#btnBuySlotsH5');
    if (buySlotsBtn) buySlotsBtn.onclick = openBuyVoiceSlotSheet;
    const bindVf = (id, key) => { const el = $(id); if (el) el.onchange = () => { STATE.voiceFilter[key] = el.value; renderStudioTab(); }; };
    bindVf('#vfLangH5', 'language'); bindVf('#vfDialectH5', 'dialect'); bindVf('#vfSourceH5', 'source');

    $$('[data-retrain]', box).forEach((b) => {
      b.onclick = () => openRetrainSheet(b.dataset.retrain);
    });

    $$('[data-try-voice]', box).forEach((b) => {
      b.onclick = async () => {
        const v = list.find((x) => x.id === b.dataset.tryVoice) || {};
        const waveEl = $('#h5Wave_' + v.id);
        $$('.h5-wave.playing').forEach((w) => w.classList.remove('playing'));
        if (waveEl) waveEl.classList.add('playing');
        const text = '你好，我是' + (v.name || '这位主播') + '，欢迎来到直播间，今天由我配合大家完成整场直播场控。';
        b.disabled = true; b.textContent = '合成中…';
        try {
          const r = await api('/api/action/previewVoice', 'POST', { id: v.id, text });
          if (r.mode === 'audio' && r.url) {
            const a = new Audio(r.url);
            a.onended = () => { if (waveEl) waveEl.classList.remove('playing'); };
            a.onerror = () => { if (waveEl) waveEl.classList.remove('playing'); };
            a.play().catch(() => { if (waveEl) waveEl.classList.remove('playing'); toast('浏览器拦截了自动播放，请再点一次'); });
            toast('服务端合成音频 · ' + (r.provider || 'TTS'));
          } else {
            speakLocal(text);
            setTimeout(() => { if (waveEl) waveEl.classList.remove('playing'); }, 3500);
            toast('已用本地语音播放（参考朗读）');
          }
        } catch (e) {
          speakLocal(text);
          setTimeout(() => { if (waveEl) waveEl.classList.remove('playing'); }, 2500);
          toast(e.message);
        } finally { b.disabled = false; b.textContent = '▶ 试听音色'; }
      };
    });

    $$('[data-reclone]', box).forEach((b) => {
      b.onclick = async () => {
        b.disabled = true; b.textContent = '查询中…';
        try {
          const r = await api('/api/action/queryVoice', 'POST', { id: b.dataset.reclone });
          toast('当前状态：' + (r.item && r.item.status || '未知'));
          await reloadDB();
        } catch (e) { toast(e.message); b.disabled = false; b.textContent = '复查'; }
      };
    });

    $$('[data-del-voice]', box).forEach((b) => {
      b.onclick = async () => {
        if (!(await confirmSheet('确定删除这个音色？远端音色也会一并删除。', '删除'))) return;
        try {
          await api('/api/action/deleteVoice', 'POST', { id: b.dataset.delVoice });
          toast('已删除');
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    });
  }

  /** 相对时间（音色复刻轮询显示用） */
  function timeAgo(iso) {
    const t = Date.parse(iso || '');
    if (!t) return '—';
    const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (sec < 60) return sec + ' 秒前';
    if (sec < 3600) return Math.round(sec / 60) + ' 分钟前';
    return Math.round(sec / 3600) + ' 小时前';
  }

  /** 浏览器本地朗读（兜底） */
  function speakLocal(text) {
    if (!('speechSynthesis' in window)) { toast('当前浏览器不支持语音朗读'); return; }
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN'; u.rate = 1.02;
      speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }

  /** 声音再训练：追加样本（≤15 次，演示模式只记录不真训） */
  function openRetrainSheet(voiceId) {
    const v = (STATE.db.voiceClones || []).find((x) => x.id === voiceId);
    if (!v) return;
    openSheet(
      '声音再训练 · ' + v.name,
      `
        <div class="form-field">
          <div style="font-size:13px;color:var(--ink-2);line-height:1.6">给「${esc(v.name)}」追加一段更清晰的样本重新训练（已用 ${Number(v.trainCount) || 0}/15 次）。建议 5–30 秒、安静环境、与原样本同一人声。</div>
        </div>
        <div class="form-field">
          <label>训练样本音频</label>
          <input class="form-input" type="file" id="rtFileH5" accept="audio/*">
        </div>
        <div class="form-field">
          <label>样本时长（秒，可选）</label>
          <input class="form-input" type="number" id="rtSecsH5" min="1" max="120" placeholder="如 12">
        </div>
      `,
      `<button class="m-btn block" id="rtCancel">取消</button><button class="m-btn primary block" id="rtOk">提交再训练</button>`,
      () => {
        $('#rtCancel').onclick = closeSheet;
        $('#rtOk').onclick = async () => {
          const f = $('#rtFileH5') && $('#rtFileH5').files && $('#rtFileH5').files[0];
          if (!f) return toast('请先选择样本音频文件');
          const dataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(f); });
          const ext = (f.name.split('.').pop() || 'wav').toLowerCase();
          try {
            const r = await api('/api/action/retrainVoice', 'POST', { id: voiceId, sampleDataUrl: dataUrl, sampleExt: ext, sampleSeconds: Number($('#rtSecsH5').value) || 0 });
            toast((r && r.notice) || '再训练已提交');
            closeSheet();
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /** 录音 / 上传样本 → base64 → trainVoice */
  function openVoiceCloneSheet() {
    const cap = STATE.voiceCap || {};
    const rule = cap.sample || {};
    openSheet(
      '克隆新音色',
      `
        <div class="hint-card ${cap.real ? 'ok' : 'warn'}">
          <div class="hint-card-title">${cap.real ? '真实复刻已就绪' : '声音克隆'}</div>
          <div class="hint-card-body">${esc((rule.tip) || '安静环境、单人朗读，5–30 秒。')}</div>
        </div>

        <div class="form-field">
          <label>音色名称 *</label>
          <input class="form-input" id="vcName" placeholder="如：助播-阿泽（激情促单）">
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>用途</label>
            <select class="form-select" id="vcRole"><option>主播</option><option>助播</option><option>通用</option></select>
          </div>
          <div class="form-field">
            <label>声音性别</label>
            <select class="form-select" id="vcGender"><option>女声</option><option>男声</option></select>
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>语种</label>
            <select class="form-select" id="vcLang">${LANGUAGES.map((l) => `<option>${esc(l)}</option>`).join('')}</select>
          </div>
          <div class="form-field">
            <label>方言口音</label>
            <select class="form-select" id="vcDialect">${DIALECTS.map((d) => `<option>${esc(d)}</option>`).join('')}</select>
          </div>
        </div>

        <div class="form-field">
          <label>声音样本（5–30 秒）</label>
          <div class="rec-bar">
            <button class="m-btn" id="vcRec">● 开始录音</button>
            <button class="m-btn sm" id="vcUpload">${IC.upload} 上传音频</button>
            <span id="vcRecState" class="rec-state">未录制</span>
          </div>
          <input type="file" id="vcFile" accept="audio/*" style="display:none">
          <div class="rec-tip">请朗读一段 10 秒左右的口播稿，例如：「欢迎来到直播间，今天给大家带来一款特别好用的东西。」</div>
          <div id="vcPreview" style="margin-top:8px"></div>
        </div>
      `,
      `<button class="m-btn block" id="vcCancel">取消</button><button class="m-btn primary block" id="vcOk">提交复刻</button>`,
      () => {
        let sample = null;      // { dataUrl, ext, seconds }
        let recorder = null, chunks = [], timer = null, startedAt = 0;

        $('#vcCancel').onclick = () => { stopRec(); closeSheet(); };

        $('#vcRec').onclick = async () => {
          if (recorder && recorder.state === 'recording') { stopRec(); return; }
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            toast('当前环境不支持录音，请改用「上传音频」'); return;
          }
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
            chunks = [];
            recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
            recorder.onstop = async () => {
              stream.getTracks().forEach((t) => t.stop());
              const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
              const dataUrl = await blobToDataUrl(blob);
              sample = { dataUrl, ext: (blob.type.includes('mp4') ? 'm4a' : 'mp3'), seconds: Math.round((Date.now() - startedAt) / 1000) };
              $('#vcRecState').textContent = '已录制 ' + sample.seconds + ' 秒';
              $('#vcPreview').innerHTML = `<audio controls src="${dataUrl}" style="width:100%;height:34px"></audio>`;
            };
            recorder.start();
            startedAt = Date.now();
            $('#vcRec').textContent = '■ 停止录音';
            $('#vcRecState').textContent = '录音中… 0s';
            timer = setInterval(() => {
              const sec = Math.round((Date.now() - startedAt) / 1000);
              $('#vcRecState').textContent = '录音中… ' + sec + 's' + (sec > 30 ? '（超长，建议 10s 左右）' : '');
              if (sec >= 45) stopRec();
            }, 500);
          } catch (e) {
            const micErr = {
              NotAllowedError: '麦克风权限被拒绝。请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试，或改用「上传音频」',
              NotFoundError: '未检测到可用麦克风，请检查设备，或改用「上传音频」',
              OverconstrainedError: '未检测到可用麦克风，请检查设备，或改用「上传音频」',
              NotReadableError: '麦克风被其他应用占用，请关闭占用后重试，或改用「上传音频」',
              SecurityError: '当前页面不允许访问麦克风，请改用「上传音频」',
            }[e && e.name] || ('无法访问麦克风：' + ((e && e.message) || '未知错误') + '。可改用「上传音频」');
            toast(micErr);
          }
        };

        function stopRec() {
          if (timer) { clearInterval(timer); timer = null; }
          if (recorder && recorder.state === 'recording') recorder.stop();
          $('#vcRec').textContent = '● 重新录音';
        }

        $('#vcUpload').onclick = () => $('#vcFile').click();
        $('#vcFile').onchange = async (e) => {
          const f = e.target.files && e.target.files[0];
          if (!f) return;
          if (f.size > 8 * 1024 * 1024) { toast('文件超过 8MB，请压缩后再传'); return; }
          const dataUrl = await blobToDataUrl(f);
          const ext = (f.name.split('.').pop() || 'mp3').toLowerCase();
          sample = { dataUrl, ext, seconds: 0 };
          $('#vcRecState').textContent = '已选择：' + f.name;
          $('#vcPreview').innerHTML = `<audio controls src="${dataUrl}" style="width:100%;height:34px"></audio>`;
        };

        $('#vcOk').onclick = async () => {
          const name = $('#vcName').value.trim();
          if (!name) { toast('请填写音色名称'); return; }
          if (cap.real && !sample) { toast('真实复刻需要先录制或上传样本'); return; }
          const btn = $('#vcOk');
          btn.disabled = true; btn.textContent = cap.real ? '提交云端复刻…' : '正在建档…';
          try {
            const r = await api('/api/action/trainVoice', 'POST', {
              name,
              role: $('#vcRole').value,
              gender: $('#vcGender').value,
              language: $('#vcLang').value,
              dialect: $('#vcDialect').value,
              sampleDataUrl: sample ? sample.dataUrl : '',
              sampleExt: sample ? sample.ext : '',
              sampleSeconds: sample ? sample.seconds : 0,
              denoise: true,
            });
            closeSheet();
            toast(r.item && r.item.status === '训练失败'
              ? ('复刻失败：' + (r.item.failReason || '未知原因'))
              : (r.mode === 'real' ? '已提交云端复刻，通常 1–3 分钟完成，可点「复查」看进度' : '音色已建档'));
            await reloadDB();
          } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '提交复刻'; }
        };
      }
    );
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('读取音频失败'));
      fr.readAsDataURL(blob);
    });
  }

  /* ---- 3.2b 碎音频切片与二创池 ---- */
  function renderFragmentsSub(box) {
    const pools = LIVE_WS.fragments && LIVE_WS.fragments.length ? LIVE_WS.fragments : (STATE.db.audioFragments || []);
    const roleMap = { host: '主碎音频', aux: '辅助碎音频', remix: '二创混音' };
    box.innerHTML = `
      <div class="hint-card">
        <div class="hint-card-title">长音频静音自动切片 · 碎片化防判重 · 一键二创</div>
        <div class="hint-card-body">上传任意 MP3/WAV/M4A/WEBM 录音（浏览器自动转码无损切片），按静音停顿切为 8–18s 自然片段，绑定到任务的「碎片化音频」或「碎音频二创」模式。</div>
      </div>
      <div class="card" style="margin-bottom:12px">
        <div class="form-row2">
          <div class="form-field">
            <label>音频池名称</label>
            <input class="form-input" id="fragName" placeholder="如：王牌主播晚场干声">
          </div>
          <div class="form-field">
            <label>用途角色</label>
            <select class="form-select" id="fragRole">
              <option value="host">主碎音频（AI 主播间隙插播）</option>
              <option value="aux">辅助碎音频（双轨交替防重）</option>
            </select>
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>目标每片时长 (秒)</label>
            <input class="form-input" id="fragSec" type="number" min="4" max="45" value="12">
          </div>
          <div class="form-field" style="display:flex;align-items:flex-end">
            <button class="m-btn primary block" id="btnFragPick" type="button">${IC.folder} 选择音频并智能切片</button>
            <input type="file" id="fragFile" accept="audio/*" style="display:none">
          </div>
        </div>
        <div id="fragProg" style="font-size:12.5px;color:var(--ink-2)"></div>
      </div>

      ${pools.length ? pools.map((pl) => `
        <div class="list-card">
          <div class="list-card-top">
            <div>
              <div class="list-card-title">${esc(pl.name || '未命名音频池')}</div>
              <div style="display:flex;gap:5px;margin-top:4px;flex-wrap:wrap">
                <span class="pill ok">${esc(roleMap[pl.role] || '碎音频')}</span>
                <span class="pill">${Number(pl.count) || (pl.slices || []).length} 段切片</span>
                <span class="pill muted">共 ${Math.round(Number(pl.totalSec) || 0)}s</span>
              </div>
            </div>
          </div>
          ${(pl.slices && pl.slices[0] && pl.slices[0].url) ? `
            <div style="margin-top:8px">
              <div style="font-size:12px;color:var(--ink-3);margin-bottom:4px">首片试听（${esc(pl.slices[0].name || '片段 1')} · ${Number(pl.slices[0].durSec || 0).toFixed(1)}s）：</div>
              <audio controls preload="none" src="${esc(pl.slices[0].url)}" style="width:100%;height:32px"></audio>
            </div>
          ` : ''}
          <div class="list-card-foot" style="margin-top:8px">
            <span style="font-size:12px">${fmtTime(pl.createdAt)}</span>
            <div style="display:flex;gap:6px">
              <button class="m-btn sm" data-frag-remix="${esc(pl.id)}">一键二创</button>
              <button class="m-btn sm danger" data-frag-del="${esc(pl.id)}">删除</button>
            </div>
          </div>
        </div>
      `).join('') : '<div class="empty-state">还没有上传碎音频池。选一段带货录音上传，系统会自动按停顿点切片并加入可选池。</div>'}
    `;

    $('#btnFragPick').onclick = () => $('#fragFile').click();
    $('#fragFile').onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const prog = $('#fragProg');
      const btn = $('#btnFragPick');
      btn.disabled = true; btn.textContent = '解码与切片中…';
      if (prog) prog.textContent = '正在浏览器端转码 16kHz 单声道 WAV 并智能识别静音断点…';
      try {
        const wav = window.LiveAudioTools
          ? await window.LiveAudioTools.fileToWavBase64(f, 16000)
          : { base64: (await blobToDataUrl(f)).split(',')[1] || '', filename: f.name };
        const res = await api('/api/live/fragments/upload', 'POST', {
          name: $('#fragName').value.trim() || f.name.replace(/\.[^.]+$/, ''),
          role: $('#fragRole').value,
          chunkSec: Number($('#fragSec').value) || 12,
          filename: wav.filename || f.name,
          dataBase64: wav.base64,
        });
        toast('切片完成：共 ' + (res && res.item ? res.item.count : 0) + ' 段');
        await reloadDB();
      } catch (err) {
        toast('切片失败：' + (err.message || err));
        if (prog) prog.textContent = '';
      } finally {
        btn.disabled = false; btn.textContent = '选择音频并智能切片';
      }
    };

    $$('[data-frag-remix]', box).forEach((b) => {
      b.onclick = async () => {
        b.disabled = true; b.textContent = '二创混音中…';
        try {
          const r = await api('/api/live/fragments/remix', 'POST', { poolId: b.dataset.fragRemix, speedRatio: 1.03 });
          toast('二创音频池已生成（' + (r && r.item ? r.item.count : 0) + ' 段）');
          await reloadDB();
        } catch (err) {
          toast(err.message || err);
          b.disabled = false; b.textContent = '一键二创';
        }
      };
    });

    $$('[data-frag-del]', box).forEach((b) => {
      b.onclick = async () => {
        if (!confirm('确认删除该碎音频池及全部切片？')) return;
        try {
          await api('/api/live/fragments/delete', 'POST', { id: b.dataset.fragDel });
          toast('已删除');
          await reloadDB();
        } catch (err) { toast(err.message || err); }
      };
    });
  }

  /* ---- 3.5 商品素材库（话术与应答的依据 · P2） ---- */
  function renderProductsSub(box) {
    const list = STATE.db.products || [];
    box.innerHTML = `
      <div class="hint-card">
        <div class="hint-card-title">素材驱动，不编参数</div>
        <div class="hint-card-body">话术与弹幕应答优先引用这里的卖点、价格、参数。直播间最怕 AI 瞎报价，命中不到素材时它会主动避开。</div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <button class="m-btn primary" id="btnNewProd" style="flex:1">+ 新增商品素材</button>
        <button class="m-btn" id="btnParseProdH5" style="flex:1">${IC.link} 链接/口令抓卖点</button>
      </div>
      ${list.length ? list.map((pr) => `
        <div class="list-card">
          <div class="list-card-top">
            <div style="display:flex;gap:10px;align-items:center">
              <span class="voice-avatar" style="width:36px;height:36px;font-size:15px">${IC.bag}</span>
              <div>
                <div class="list-card-title">${esc(pr.name)}</div>
                <div style="font-size:12.5px;color:var(--ink-3);margin-top:2px">
                  ${esc(pr.category || '通用')} · 库存 ${esc(pr.stock || 0)}${esc(pr.unit || '件')}
                </div>
              </div>
            </div>
            <span class="pill ${pr.status === '在售' ? 'ok' : 'muted'}">${esc(pr.status || '在售')}</span>
          </div>
          <div class="price-line">
            <b>¥${Number(pr.price || 0)}</b>
            ${pr.originPrice > pr.price ? `<s>¥${Number(pr.originPrice)}</s>` : ''}
          </div>
          ${(pr.sellingPoints || []).length ? `<ul class="sp-list">${pr.sellingPoints.slice(0, 3).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <div class="list-card-foot">
            <button class="m-btn sm" data-prod-edit="${esc(pr.id)}">${IC.pencil} 编辑</button>
            <button class="m-btn sm primary" data-prod-script="${esc(pr.id)}">${IC.sparkles} 生成话术</button>
          </div>
        </div>
      `).join('') : '<div class="empty-state">还没有商品素材。加一条商品，AI 就能按它的卖点和参数写话术、答弹幕。</div>'}
    `;

    $('#btnNewProd').onclick = () => openProductSheet(null);
    const parseBtnH5 = $('#btnParseProdH5');
    if (parseBtnH5) parseBtnH5.onclick = () => {
      openSheet(
        '粘贴电商口令 / 链接抓取卖点',
        `<div class="form-field"><label>商品口令或团购链接文本</label><textarea class="form-textarea" id="h5ParseRaw" style="min-height:110px" placeholder="粘贴抖音口令、美团/淘宝链接文本，自动提取品名、价格与卖点"></textarea></div>`,
        `<button class="m-btn block" id="h5ParseCancel">取消</button><button class="m-btn primary block" id="h5ParseGo">提取并预览</button>`,
        () => {
          $('#h5ParseCancel').onclick = closeSheet;
          $('#h5ParseGo').onclick = async () => {
            try {
              const r = await api('/api/action/parseProductLink', 'POST', { raw: $('#h5ParseRaw').value });
              closeSheet();
              openProductSheet(r.product || {});
              toast('已自动提取商品参数，请核对后保存');
            } catch (e) { toast(e.message); }
          };
        }
      );
    };

    $$('[data-prod-edit]', box).forEach((b) => {
      b.onclick = () => {
        const pr = list.find((x) => x.id === b.dataset.prodEdit);
        openProductSheet(pr);
      };
    });

    $$('[data-prod-script]', box).forEach((b) => {
      b.onclick = async () => {
        const pr = list.find((x) => x.id === b.dataset.prodScript);
        b.disabled = true; b.textContent = '生成中…';
        try {
          const r = await api('/api/action/generateScriptPro', 'POST', {
            scene: '带货直播', platform: '抖音', productId: pr.id, count: 2,
          });
          openSheet(
            '按商品素材生成的话术',
            `<div class="hint-card ok">
               <div class="hint-card-title">${esc(pr.name)}</div>
               <div class="hint-card-body">已按该商品的卖点、价格与参数生成 ${esc((r.versions || []).length)} 个版本，可直接用于开播任务。</div>
             </div>
             <pre class="script-pre">${esc((r.content || '').slice(0, 6000))}</pre>
             ${r.notice ? `<div class="hint-card"><div class="hint-card-body">${esc(r.notice)}</div></div>` : ''}`,
            `<button class="m-btn block" id="psClose">关闭</button><button class="m-btn primary block" id="psUse">应用到当前任务</button>`,
            () => {
              $('#psClose').onclick = closeSheet;
              $('#psUse').onclick = async () => {
                const t = activeTask();
                if (!t) { toast('请先创建开播任务'); return; }
                try {
                  const v0 = r.versions && r.versions[0];
                  let stream = [];
                  if (v0 && Array.isArray(v0.paras) && v0.paras.length) {
                    stream = v0.paras.map((p, i) => ({
                      key: p.key || ('p' + (i + 1)),
                      name: String(p.name || ('第 ' + (i + 1) + ' 段')).replace(/^第\d+段\s*[·:：\-]\s*/, ''),
                      text: p.text,
                      minutes: Number(p.minutes) || 3,
                    }));
                  } else {
                    const segs = String(r.content || '').split(/\n{2,}【|【/).map((x) => x.trim()).filter(Boolean);
                    stream = (segs.length ? segs : [r.content]).slice(0, 8).map((text, i) => ({
                      key: 'p' + (i + 1), name: '第 ' + (i + 1) + ' 段', text, minutes: 3,
                    }));
                  }
                  await api('/api/action/saveLiveTask', 'POST', {
                    id: t.id, name: t.name, platform: t.platform, stream, productId: pr.id,
                  });
                  closeSheet();
                  toast('已应用第 1 版干净口播稿到「' + t.name + '」');
                  await reloadDB();
                } catch (e) { toast(e.message); }
              };
            }
          );
        } catch (e) { toast(e.message); }
        finally { b.disabled = false; b.textContent = '生成话术'; }
      };
    });
  }

  function openProductSheet(pr) {
    const p = pr || { sellingPoints: [] };
    const isEdit = !!(pr && pr.id);
    openSheet(
      isEdit ? '编辑商品素材' : '新增商品素材',
      `
        <div class="form-field">
          <label>商品名称 *</label>
          <input class="form-input" id="pdName" value="${esc(p.name || '')}" placeholder="如：便携榨汁杯 600ml">
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>分类</label>
            <input class="form-input" id="pdCat" value="${esc(p.category || '')}" placeholder="如：本地生活">
          </div>
          <div class="form-field">
            <label>单位</label>
            <input class="form-input" id="pdUnit" value="${esc(p.unit || '份')}">
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>直播价（元）*</label>
            <input class="form-input" id="pdPrice" type="number" value="${esc(p.price || '')}">
          </div>
          <div class="form-field">
            <label>原价（元）</label>
            <input class="form-input" id="pdOrigin" type="number" value="${esc(p.originPrice || '')}">
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>库存</label>
            <input class="form-input" id="pdStock" type="number" value="${esc(p.stock || 0)}">
          </div>
          <div class="form-field">
            <label>状态</label>
            <select class="form-select" id="pdStatus">
              ${['在售', '预售', '下架'].map((x) => `<option ${p.status === x ? 'selected' : ''}>${x}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-field">
          <label>核心卖点（每行一条，AI 会引用）</label>
          <textarea class="form-input" id="pdPoints" rows="4" placeholder="Type-C 充电，充一次打 15 杯&#10;六叶钝刀，冰块也能打">${esc((p.sellingPoints || []).join('\n'))}</textarea>
        </div>
        <div class="form-field">
          <label>规格参数</label>
          <textarea class="form-input" id="pdParams" rows="2" placeholder="容量：600ml；功率：45W；续航：15 杯">${esc(p.params || '')}</textarea>
        </div>
        <div class="form-field">
          <label>话术注意事项（红线提示）</label>
          <textarea class="form-input" id="pdNotes" rows="2" placeholder="不承诺具体收益，回避「保证涨粉」等表述">${esc(p.notes || '')}</textarea>
        </div>
      `,
      `<button class="m-btn block" id="pdCancel">取消</button><button class="m-btn primary block" id="pdOk">保存</button>`,
      () => {
        $('#pdCancel').onclick = closeSheet;
        $('#pdOk').onclick = async () => {
          const name = $('#pdName').value.trim();
          if (!name) { toast('请填写商品名称'); return; }
          const points = $('#pdPoints').value.split('\n').map((x) => x.trim()).filter(Boolean);
          try {
            await api('/api/action/saveProduct', 'POST', {
              id: isEdit ? pr.id : '',
              name,
              category: $('#pdCat').value.trim() || '通用',
              unit: $('#pdUnit').value.trim() || '份',
              price: Number($('#pdPrice').value) || 0,
              originPrice: Number($('#pdOrigin').value) || 0,
              stock: Number($('#pdStock').value) || 0,
              status: $('#pdStatus').value,
              sellingPoints: points,
              params: $('#pdParams').value.trim(),
              notes: $('#pdNotes').value.trim(),
            });
            closeSheet();
            toast('商品素材已保存');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /* ---- 3.3 关键词弹幕回复规则 ---- */
  function renderKeywordsSub(box) {
    const list = STATE.db.autoReplies || [];
    box.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin-bottom:12px">
        <button class="m-btn primary sm" id="btnAddKw">+ 新增规则</button>
        <button class="m-btn sm" id="btnTestKw">${IC.search} 试匹配</button>
        <button class="m-btn sm" id="btnAuditKw">${IC.check} 规则体检</button>
      </div>
      ${list.length ? list.map((r) => {
        const on = r.enabled === '启用';
        return `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div class="list-card-title">关键词：「${esc(r.keyword)}」</div>
                <div style="display:flex;gap:5px;margin-top:4px">
                  <span class="pill">${esc(r.matchType || '包含')}</span>
                  <span class="pill muted">优先级 ${Number(r.priority || 0)}</span>
                  <span class="pill muted">冷却 ${Number(r.minIntervalSeconds || 0)}s</span>
                </div>
              </div>
              <button class="switch-toggle ${on ? 'on' : ''}" data-toggle-kw="${esc(r.id)}"></button>
            </div>
            <div class="list-card-desc" style="margin-top:6px">自动回复：${esc(r.reply)}</div>
          </div>
        `;
      }).join('') : '<div class="empty-state">暂无关键词规则</div>'}
    `;

    $$('[data-toggle-kw]', box).forEach((b) => {
      b.onclick = async () => {
        const item = list.find((x) => x.id === b.dataset.toggleKw);
        if (!item) return;
        try {
          const next = item.enabled === '启用' ? '停用' : '启用';
          await api('/api/autoReplies/' + item.id, 'PUT', { enabled: next });
          toast('规则已' + next);
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    });

    $('#btnAddKw').onclick = () => {
      openSheet(
        '新增弹幕关键词规则',
        `
          <div class="form-row2">
            <div class="form-field">
              <label>触发关键词 / 正则 *</label>
              <input class="form-input" id="kwWord" placeholder="如：发货|快递|多久到">
            </div>
            <div class="form-field">
              <label>匹配方式</label>
              <select class="form-select" id="kwMatch">
                <option value="包含">包含匹配</option>
                <option value="精确">精确等于</option>
                <option value="前缀">前缀开头</option>
                <option value="正则">正则表达式</option>
              </select>
            </div>
          </div>
          <div class="form-row2">
            <div class="form-field">
              <label>优先级（数字越大越先）</label>
              <input class="form-input" id="kwPri" type="number" value="10">
            </div>
            <div class="form-field">
              <label>冷却间隔（秒）</label>
              <input class="form-input" id="kwCool" type="number" value="15">
            </div>
          </div>
          <div class="form-field">
            <label>AI 助播回复话术 *</label>
            <textarea class="form-textarea" id="kwReply" placeholder="如：今天下午4点前拍下的订单全部顺丰现发，一般次日达！"></textarea>
          </div>
        `,
        `<button class="m-btn block" id="kwCancel">取消</button><button class="m-btn primary block" id="kwOk">保存规则</button>`,
        () => {
          $('#kwCancel').onclick = closeSheet;
          $('#kwOk').onclick = async () => {
            const keyword = $('#kwWord').value.trim();
            const reply = $('#kwReply').value.trim();
            if (!keyword || !reply) { toast('请填写关键词与回复文案'); return; }
            try {
              await api('/api/autoReplies', 'POST', {
                type: '关键词回复',
                keyword,
                matchType: $('#kwMatch').value,
                priority: Number($('#kwPri').value) || 0,
                minIntervalSeconds: Number($('#kwCool').value) || 0,
                reply,
                enabled: '启用',
              });
              closeSheet();
              toast('关键词规则已添加');
              await reloadDB();
            } catch (e) { toast(e.message); }
          };
        }
      );
    };

    $('#btnTestKw').onclick = () => {
      openSheet(
        '弹幕规则试匹配（不消耗冷却）',
        `
          <div class="form-field">
            <label>输入模拟观众弹幕</label>
            <input class="form-input" id="tkwInput" value="主播这个课程价格怎么算？">
          </div>
          <div id="tkwOut"></div>
        `,
        `<button class="m-btn block" id="tkwClose">关闭</button><button class="m-btn primary block" id="tkwRun">测试命中</button>`,
        () => {
          $('#tkwClose').onclick = closeSheet;
          $('#tkwRun').onclick = async () => {
            try {
              const r = await api('/api/action/testAutoReply', 'POST', { content: $('#tkwInput').value });
              $('#tkwOut').innerHTML = `<div class="mono-pre">${esc(r.content || JSON.stringify(r, null, 2))}</div>`;
            } catch (e) { toast(e.message); }
          };
        }
      );
    };

    $('#btnAuditKw').onclick = async () => {
      try {
        const r = await api('/api/action/auditKeywordRules', 'POST', {});
        openSheet('关键词规则冲突体检', `<div class="mono-pre">${esc(r.content || '全部规则正常')}</div>`, `<button class="m-btn primary block" id="akClose">知道了</button>`, () => {
          $('#akClose').onclick = closeSheet;
        });
      } catch (e) { toast(e.message); }
    };
  }

  /* ---- 3.4 互动欢迎语 ---- */
  function renderGreetingsSub(box) {
    const list = STATE.db.greetings || [];
    box.innerHTML = `
      <div class="card" style="background:var(--grad-card)">
        <div class="card-title" style="margin-bottom:6px">${IC.message} 云播控内置五类实时互动语</div>
        <div style="font-size:12px;color:var(--ink-2);line-height:1.6">
          系统已内置 <b>进场欢迎 / 关注感谢 / 点赞感谢 / 评论回复 / 整点报时</b> 滑动窗口节流器，自动将 <code>[昵称]</code> <code>[时间]</code> <code>[在线]</code> 替换为直播间实时观众数据，防止高频刷屏打断主讲。
        </div>
      </div>

      <button class="m-btn primary block" id="btnAddGreet" style="margin-bottom:12px">+ 新增时段问候模板</button>

      ${list.map((g) => {
        const on = g.enabled === '启用';
        return `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div class="list-card-title">${esc(g.name)}</div>
                <div style="font-size:12px;color:var(--ink-3)">生效时段：${esc(g.start || '00:00')} – ${esc(g.end || '23:59')}</div>
              </div>
              <button class="switch-toggle ${on ? 'on' : ''}" data-toggle-gr="${esc(g.id)}"></button>
            </div>
            <div class="list-card-desc" style="margin-top:6px">${esc(g.content)}</div>
          </div>
        `;
      }).join('')}
    `;

    $$('[data-toggle-gr]', box).forEach((b) => {
      b.onclick = async () => {
        const g = list.find((x) => x.id === b.dataset.toggleGr);
        if (!g) return;
        try {
          const next = g.enabled === '启用' ? '停用' : '启用';
          await api('/api/greetings/' + g.id, 'PUT', { enabled: next });
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    });

    $('#btnAddGreet').onclick = () => {
      openSheet(
        '新增问候语模板',
        `
          <div class="form-field">
            <label>模板名称</label>
            <input class="form-input" id="grName" value="晚间黄金档欢迎语">
          </div>
          <div class="form-row2">
            <div class="form-field"><label>开始时间</label><input class="form-input" id="grStart" value="19:00"></div>
            <div class="form-field"><label>结束时间</label><input class="form-input" id="grEnd" value="23:30"></div>
          </div>
          <div class="form-field">
            <label>问候文案（支持 [昵称] 占位）</label>
            <textarea class="form-textarea" id="grText">欢迎 [昵称] 来到晚间福利专场，左上角先领福袋再看品！</textarea>
          </div>
        `,
        `<button class="m-btn block" id="grCancel">取消</button><button class="m-btn primary block" id="grOk">保存</button>`,
        () => {
          $('#grCancel').onclick = closeSheet;
          $('#grOk').onclick = async () => {
            try {
              await api('/api/greetings', 'POST', {
                name: $('#grName').value.trim() || '问候语',
                start: $('#grStart').value.trim(),
                end: $('#grEnd').value.trim(),
                content: $('#grText').value.trim(),
                enabled: '启用',
              });
              closeSheet();
              toast('问候模板已保存');
              await reloadDB();
            } catch (e) { toast(e.message); }
          };
        }
      );
    };
  }

  /* ==========================================================================
     Tab 4：我的与商业化（Mine — 资产钱包 / 卡密核销与制卡 / 场次对账单 / 安全设置）
     ========================================================================== */

  function renderMineTab() {
    const vp = $('#viewport');
    const ctx = STATE.ctx || {};
    const user = ctx.user || {};
    const tenant = ctx.tenant || {};
    const bal = ctx.balances || {};
    const cards = STATE.db.cardKeys || [];
    const sessions = STATE.db.liveSessions || [];
    const ledgers = STATE.db.ledgers || [];
    const isAdmin = ['平台超管', '超级管理员', '企业管理员'].includes(user.role);

    vp.innerHTML = `
      <!-- 个人与租户名片 -->
      <div class="hero-card" style="margin-top:4px">
        <div style="display:flex;align-items:center;gap:12px">
          <div class="voice-avatar" style="width:48px;height:48px;font-size:18px;border-radius:16px">
            ${esc((user.name || user.username || 'U').slice(0, 1))}
          </div>
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:6px">
              <b style="font-size:16px">${esc(user.name || user.username)}</b>
              <span class="pill">${esc(user.role || '成员')}</span>
            </div>
            <div style="font-size:12px;color:var(--ink-2);margin-top:3px">
              所属企业：${esc(tenant.name || '平台控制台')} ${tenant.daysLeft != null ? `（试用剩 ${tenant.daysLeft} 天）` : ''}
            </div>
          </div>
        </div>

        <div class="metrics-row" style="grid-template-columns:repeat(4,1fr)">
          <div class="metric-box" style="padding:8px">
            <span>直播时长</span>
            <b style="font-size:15px">${Number(bal['直播时长'] || 0).toFixed(1)}h</b>
          </div>
          <div class="metric-box" style="padding:8px">
            <span>AI算力</span>
            <b style="font-size:15px">${Number(bal['算力'] || 0)}</b>
          </div>
          <div class="metric-box" style="padding:8px">
            <span>合成字数</span>
            <b style="font-size:15px">${Number(bal['合成字数'] || 0)}</b>
          </div>
          <div class="metric-box" style="padding:8px">
            <span>账户余额</span>
            <b style="font-size:15px">¥${Number(bal['余额'] || 0)}</b>
          </div>
        </div>
      </div>

      <!-- 企业实名认证 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">🪪 企业实名认证</span>
          <span class="pill ${((STATE.db.realNameAuth || {}).status === '已认证') ? 'ok' : (((STATE.db.realNameAuth || {}).status === '已驳回') ? 'danger' : 'muted')}">${esc((STATE.db.realNameAuth || {}).status || '未认证')}</span>
        </div>
        <div style="font-size:12.5px;color:var(--ink-2);line-height:1.6">
          ${(STATE.db.realNameAuth || {}).enterpriseName ? esc((STATE.db.realNameAuth || {}).enterpriseName) + ' · ' : ''}提交企业资料供平台审核，证件号加密存储、脱敏展示。
          ${((STATE.db.realNameAuth || {}).status === '已驳回' && (STATE.db.realNameAuth || {}).reviewReason) ? '<br><span style="color:#fda4af">驳回原因：' + esc((STATE.db.realNameAuth || {}).reviewReason) + '</span>' : ''}
        </div>
        <button class="m-btn primary block" id="mineRealNameBtn" style="margin-top:8px">${((STATE.db.realNameAuth || {}).status === '已驳回') ? '修改后重新提交' : '填写 / 查看认证资料'}</button>
      </div>

      <!-- 平台授权（抖音 OAuth 绑定） -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.link} 平台授权</span>
          <span class="pill ${(STATE.db.socialAccounts || []).length ? 'ok' : 'muted'}">${(STATE.db.socialAccounts || []).length ? '已绑定 ' + (STATE.db.socialAccounts || []).length + ' 个' : '未绑定'}</span>
        </div>
        <div style="font-size:14px;color:var(--ink-2);line-height:1.6">
          绑定抖音账号后，获客与私信模块可调用授权令牌。开播不需要绑定——在开播页贴直播间链接即可接弹幕。授权在抖音页面完成，完成后自动返回本页。
        </div>
        <button class="m-btn ${(STATE.db.socialAccounts || []).length ? 'primary' : ''} block" id="minePlatformAuthBtn" style="margin-top:8px">绑定 / 管理抖音账号</button>
      </div>

      <!-- 直播规范 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.shield} 直播规范</span>
          <span class="pill muted">开播前必看</span>
        </div>
        <div style="font-size:14px;color:var(--ink-2);line-height:1.6">抖音直播行为规范要点归纳：分级违规清单 + 本系统对应自查项，开播前 30 秒过一遍。</div>
        <button class="m-btn block" id="mineLiveRulesBtn" style="margin-top:8px">查看规范要点</button>
      </div>

      <!-- 卡密兑换与持卡夹 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.card} 卡密兑换中心</span>
          ${isAdmin ? `<button class="card-more" id="btnGenCards">+ 批量生卡</button>` : ''}
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input class="form-input" id="mineCardInput" placeholder="输入 XM-XXXX-XXXX 卡密核销" style="text-transform:uppercase">
          <button class="m-btn primary" id="mineRedeemBtn" style="flex-shrink:0">立即兑换</button>
        </div>
        ${cards.length ? `
          <div style="font-size:12.5px;color:var(--ink-3);margin-bottom:6px">本企业持卡列表（点击未使用卡密可一键填入）：</div>
          ${cards.slice(0, 6).map((c) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border-radius:9px;background:var(--bg-0);border:1px solid var(--line);margin-bottom:5px;font-size:12px"
                 ${c.status === '未使用' ? `data-pick-card="${esc(c.code)}" style="cursor:pointer"` : ''}>
              <div>
                <code style="color:#5eead4;font-weight:600">${esc(c.code)}</code>
                <span style="color:var(--ink-2);margin-left:6px">${esc(c.product)} +${c.quota}${esc(c.unit)}</span>
              </div>
              <span class="pill ${c.status === '未使用' ? 'ok' : 'muted'}">${esc(c.status)}</span>
            </div>
          `).join('')}
        ` : ''}
      </div>

      <!-- 直播场次结算与财务对账 -->
      <div class="card">
        <div class="card-head">
          <span class="card-title">${IC.chart} 场次结算与账单流水</span>
          <button class="card-more" id="btnFullStatement">完整对账单</button>
        </div>
        ${sessions.length ? sessions.slice(0, 5).map((s) => {
          const sm = s.summary || {};
          return `
            <div class="list-card" style="margin-bottom:7px;padding:10px">
              <div class="list-card-top" style="margin-bottom:2px">
                <span class="list-card-title" style="font-size:12.5px">${esc(s.task)} (${esc(s.platform || '直播')})</span>
                <span class="pill ok">-${s.hours} 小时</span>
              </div>
              <div style="font-size:12px;color:var(--ink-3)">计费 ${s.minutes} 分 · 口播 ${sm.totalPlays != null ? sm.totalPlays : '-'} · 弹幕 ${sm.chatsCount != null ? sm.chatsCount : '-'} · 结算于 ${fmtTime(s.endedAt)}</div>
              <div style="display:flex;gap:6px;margin-top:6px">
                <button class="m-btn sm" data-h5-srev="${esc(s.id)}">${IC.chart} 复盘</button>
                <button class="m-btn sm primary" data-h5-srep="${esc(s.id)}">${IC.repeat} 一键复播</button>
              </div>
            </div>
          `;
        }).join('') : ''}
        ${ledgers.slice(0, 5).map((l) => `
          <div style="display:flex;justify-content:space-between;padding:7px 2px;border-bottom:1px solid var(--line);font-size:12px">
            <div>
              <div style="color:#fff">${esc(l.reason || l.type)}${l.bizType ? ` <span class="pill muted" style="font-size:12px;padding:0 5px">${esc(l.bizType)}</span>` : ''}</div>
              <div style="font-size:12px;color:var(--ink-3)">${fmtTime(l.createdAt)}</div>
            </div>
            <b style="color:${l.direction === '收入' ? 'var(--ok)' : '#fda4af'}">
              ${l.direction === '收入' ? '+' : '-'}${l.amount} ${esc(l.type)}
            </b>
          </div>
        `).join('')}
      </div>

      <!-- 系统与账号操作 -->
      <div class="card">
        <div class="card-title" style="margin-bottom:10px">${IC.gear} 套餐充值 · 客户端 · 运维工具</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <button class="m-btn sm primary" id="mineRechargeBtn">${IC.zap} 在线购买套餐</button>
          <button class="m-btn sm" id="minePreflightBtn">${IC.list} 今日自检 & 模板</button>
          <button class="m-btn sm" id="mineClientsBtn">${IC.download} 客户端与声卡接声</button>
          <button class="m-btn sm" id="mineCapsBtn">${IC.phone} 13平台能力表</button>
          <button class="m-btn sm" id="minePwdBtn">${IC.lock} 修改登录密码</button>
          ${(window.ZX_SHELL && window.ZX_SHELL.ENV && window.ZX_SHELL.ENV.inShell) ? `<button class="m-btn sm" id="mineFloatBtn">悬浮控场球</button>` : ''}
          ${(STATE.ctx && STATE.ctx.isPlatform) ? `<button class="m-btn sm" id="mineResetDemoBtn">${IC.refresh} 恢复演示数据（平台超管）</button>` : ''}
        </div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <a class="m-btn sm block" href="/" style="text-decoration:none">${IC.monitor} 切回 PC 管理后台</a>
          <button class="m-btn sm block" id="mineLogoutBtn" style="color:#fda4af;border-color:rgba(244,63,94,0.35)">退出登录</button>
        </div>
      </div>
    `;

    $$('[data-pick-card]', vp).forEach((el) => {
      el.onclick = () => {
        $('#mineCardInput').value = el.dataset.pickCard;
        toast('已填入卡密，点击「立即兑换」即可核销');
      };
    });

    $('#mineRedeemBtn').onclick = async () => {
      const code = $('#mineCardInput').value.trim();
      if (!code) { toast('请输入或点选一张卡密'); return; }
      try {
        const r = await api('/api/action/redeemCard', 'POST', { code });
        toast('' + (r.content || '兑换成功').replace(/\n/g, ' '));
        await reloadDB();
      } catch (e) { toast(e.message); }
    };

    const genBtn = $('#btnGenCards');
    if (genBtn) genBtn.onclick = openGenerateCardsSheet;

    $('#btnFullStatement').onclick = openStatementSheet;
    if ($('#mineRealNameBtn')) $('#mineRealNameBtn').onclick = openRealNameSheet;
    if ($('#minePlatformAuthBtn')) $('#minePlatformAuthBtn').onclick = openPlatformAuthSheet;
    if ($('#mineLiveRulesBtn')) $('#mineLiveRulesBtn').onclick = openLiveRulesSheet;
    $('#mineRechargeBtn').onclick = openRechargeSheet;
    if ($('#minePreflightBtn')) $('#minePreflightBtn').onclick = openPreflightTemplateSheet;
    if ($('#mineFloatBtn')) $('#mineFloatBtn').onclick = async () => {
      try {
        const show = confirm('确定开启/更新 Android 悬浮提词控场球？（切到抖音/快手App外挂播控）');
        if (window.ZX_SHELL && window.ZX_SHELL.toggleFloating) {
          const ok = window.ZX_SHELL.toggleFloating(show, activeTask() ? activeTask().name : '直播中');
          toast(ok ? '已请求原生壳开启/更新悬浮控场球' : '当前运行在普通浏览器，悬浮球需 Android 壳环境');
        }
      } catch (e) { toast(e.message); }
    };
    $('#mineClientsBtn').onclick = openClientsSheet;
    $('#mineCapsBtn').onclick = openPlatformCapsSheet;
    $('#minePwdBtn').onclick = openChangePwdSheet;
    $('#mineLogoutBtn').onclick = doLogout;

    $$('[data-h5-srev]', vp).forEach((b) => {
      b.onclick = async () => {
        try {
          const d = await api('/api/action/sessionReview', 'POST', { id: b.dataset.h5Srev });
          const rev = d.review || {};
          const m = rev.metrics || {};
          openSheet(
            '场次复盘 · ' + (rev.taskName || ''),
            `
              <div class="metrics-row" style="grid-template-columns:repeat(4,1fr);margin-bottom:12px">
                <div class="metric-box" style="padding:8px"><span>时长</span><b>${m.durationMinutes || 0}分</b></div>
                <div class="metric-box" style="padding:8px"><span>口播</span><b>${m.totalPlays || 0}次</b></div>
                <div class="metric-box" style="padding:8px"><span>弹幕</span><b>${m.chatsCount || 0}条</b></div>
                <div class="metric-box" style="padding:8px"><span>未收录</span><b>${m.unmatchedCount || 0}</b></div>
              </div>
              <div class="card">
                <div class="card-title" style="margin-bottom:6px">高频播报段落</div>
                ${(rev.topSegments || []).length ? (rev.topSegments || []).map((x) => `<div style="font-size:12px;padding:3px 0">${esc(x.name)} · <b>${x.count}次</b></div>`).join('') : '<div style="font-size:12px;color:var(--ink-3)">暂无段落数据</div>'}
              </div>
              <div class="card">
                <div class="card-title" style="margin-bottom:6px">未收录提问词</div>
                ${(rev.topUnmatched || []).length ? (rev.topUnmatched || []).map((x) => `<div style="font-size:12px;padding:3px 0">${esc(x.text)}（${x.hits}次）</div>`).join('') : '<div style="font-size:12px;color:var(--ink-3)">弹幕全部命中规则</div>'}
              </div>
            `,
            `<button class="m-btn block" id="revClose">关闭</button><button class="m-btn primary block" id="revReplay">${IC.repeat} 一键复播开播</button>`,
            () => {
              $('#revClose').onclick = closeSheet;
              $('#revReplay').onclick = async () => {
                try {
                  const r = await api('/api/action/replaySession', 'POST', { id: b.dataset.h5Srev, autoStart: true });
                  if (r && r.item) STATE.activeTaskId = r.item.id;
                  closeSheet();
                  toast('已复播开播');
                  await reloadDB();
                  switchTab('live');
                } catch (err) { toast(err.message); }
              };
            }
          );
        } catch (err) { toast(err.message); }
      };
    });
    $$('[data-h5-srep]', vp).forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await api('/api/action/replaySession', 'POST', { id: b.dataset.h5Srep, autoStart: false });
          if (r && r.item) STATE.activeTaskId = r.item.id;
          toast(r.msg || '已复制原场次任务');
          await reloadDB();
          switchTab('live');
        } catch (err) { toast(err.message); }
      };
    });

    const resetBtn = $('#mineResetDemoBtn');
    if (resetBtn) {
      resetBtn.onclick = async () => {
        if (!confirm('确认恢复初始演示数据？当前企业数据将被覆盖。')) return;
        if (!confirm('再次确认：恢复将覆盖当前企业全部业务数据且不可恢复，确定继续？')) return;
        try {
          stopWsClient();
          await api('/api/action/resetDemo', 'POST', {});
          toast('已恢复初始直播演示数据集');
          await reloadDB();
        } catch (e) { toast(e.message); }
      };
    }
  }

  /* ==========================================================================
     公共业务抽屉（卡密兑换 / 批量制卡 / 位卡核销 / 对账单 / 平台能力 / 通知 / 改密 / 开通租户）
     ========================================================================== */

  function openBalanceDetail(type) {
    const t = type || '直播时长';
    openSheet('余额明细 · ' + t, '<div id="balDetailBody" style="padding:8px 0">加载中…</div>', '<button class="m-btn sm" onclick="closeSheet()">关闭</button>', async (body) => {
      try {
        const r = await api('/api/ledgers?type=' + encodeURIComponent(t) + '&limit=20', 'GET', null, true); // true = 不需要 token 对某些？保持原 api
        const d = r.data || {};
        const items = d.items || [];
        const comp = d.composition || [];
        const html = (comp.length ? '<div style="margin-bottom:10px;font-size:12.5px;color:var(--ink-3)">构成：' + comp.map(c => c.label + ' ' + c.amount).join(' · ') + '</div>' : '') +
          '<table style="width:100%;border-collapse:collapse;font-size:12.5px">' +
          '<tr style="text-align:left;border-bottom:1px solid #ddd"><th>时间</th><th>方向</th><th>金额</th><th>原因</th></tr>' +
          items.map(x => '<tr style="border-bottom:1px solid #eee"><td style="padding:4px 2px">' + (x.at ? x.at.slice(0, 10) + ' ' + x.at.slice(11, 16) : '') + '</td><td>' + (x.direction || '') + '</td><td style="font-weight:600;color:' + (x.signed >= 0 ? 'var(--green)' : 'var(--red)') + '">' + (x.signed >= 0 ? '+' : '') + x.signed + '</td><td style="max-width:160px;overflow:hidden;text-overflow:ellipsis">' + (x.reason || '') + '</td></tr>').join('') +
          '</table>' +
          (items.length < (d.total || 0) ? '<div style="margin-top:6px;color:var(--ink-2)">仅显示最近 ' + items.length + ' / ' + d.total + ' 条，点下拉或传 offset 翻页</div>' : '') +
          (d.migratedNoDetail ? '<div style="margin-top:6px;color:#c27;font-size:12px">↳ 余额有历史迁移数据，但无明细流水（可能是旧版本写入）</div>' : '');
        document.getElementById('balDetailBody').innerHTML = html;
      } catch (e) {
        document.getElementById('balDetailBody').innerHTML = '<div style="color:var(--red)">加载失败：' + (e && e.message ? e.message : e) + '</div>';
      }
    });
  }

    function openRedeemSheet() {
    const unused = (STATE.db.cardKeys || []).filter((c) => c.status === '未使用');
    const seats = STATE.db.liveSeats || [];
    openSheet(
      '卡密兑换时长 / 合成字数',
      `
        <div class="form-field">
          <label>卡密编号</label>
          <input class="form-input" id="shCardCode" value="${unused[0] ? esc(unused[0].code) : ''}" placeholder="输入 XM-XXXX-XXXX">
        </div>
        <div class="form-field">
          <label>绑定直播位（选填，留空则充入企业公共池）</label>
          <select class="form-select" id="shCardSeat">
            <option value="">不指定直播位（充入公共余额）</option>
            ${seats.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.status || '待激活')})</option>`).join('')}
          </select>
        </div>
        ${unused.length ? `
          <div style="font-size:12.5px;color:var(--ink-3);margin-bottom:6px">点击下方我的卡密快速填入：</div>
          ${unused.map((c) => `
            <button class="m-btn sm block" style="justify-content:space-between;margin-bottom:6px" data-fill-c="${esc(c.code)}">
              <span>${esc(c.code)}</span>
              <span class="pill ok">${esc(c.product)} +${c.quota}${esc(c.unit)}</span>
            </button>
          `).join('')}
        ` : '<div class="empty-state" style="padding:10px">暂无未使用卡密，管理员可在「我的 → 批量生卡」生成</div>'}
      `,
      `<button class="m-btn block" id="rdCancel">取消</button><button class="m-btn primary block" id="rdOk">立即核销兑换</button>`,
      (body) => {
        $$('[data-fill-c]', body).forEach((b) => {
          b.onclick = () => { $('#shCardCode').value = b.dataset.fillC; };
        });
        $('#rdCancel').onclick = closeSheet;
        $('#rdOk').onclick = async () => {
          try {
            const r = await api('/api/action/redeemCard', 'POST', {
              code: $('#shCardCode').value.trim(),
              seatId: ($('#shCardSeat') && $('#shCardSeat').value) || '',
            });
            closeSheet();
            toast((r.content || '兑换成功').replace(/\n/g, ' · '));
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openGenerateCardsSheet() {
    openSheet(
      '批量生成卡密（管理员/分销发卡）',
      `
        <div class="form-row2">
          <div class="form-field">
            <label>卡密类型</label>
            <select class="form-select" id="gcProd"><option value="直播时长">直播时长(小时)</option><option value="合成字数">合成字数(字)</option></select>
          </div>
          <div class="form-field">
            <label>单张面额</label>
            <input class="form-input" id="gcQuota" type="number" value="20">
          </div>
        </div>
        <div class="form-row2">
          <div class="form-field">
            <label>生成张数</label>
            <input class="form-input" id="gcCount" type="number" value="5">
          </div>
          <div class="form-field">
            <label>批次备注</label>
            <input class="form-input" id="gcBatch" value="APP演示发卡">
          </div>
        </div>
      `,
      `<button class="m-btn block" id="gcCancel">取消</button><button class="m-btn primary block" id="gcOk">立即制卡</button>`,
      () => {
        $('#gcCancel').onclick = closeSheet;
        $('#gcOk').onclick = async () => {
          try {
            const r = await api('/api/action/generateCardKeys', 'POST', {
              product: $('#gcProd').value,
              quota: Number($('#gcQuota').value) || 10,
              count: Number($('#gcCount').value) || 5,
              batch: $('#gcBatch').value.trim(),
            });
            closeSheet();
            toast('成功生成 ' + ((r.items && r.items.length) || 5) + ' 张新卡密');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openSeatCardsSheet() {
    const cards = STATE.db.seatCards || [];
    openSheet(
      '直播位卡管理与核销',
      `
        ${cards.length ? cards.map((c) => `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <div class="list-card-title">${esc(c.code)}</div>
                <div style="font-size:12.5px;color:var(--ink-3)">来源：${esc(c.source)} · 含 ${c.quota} 小时时长</div>
              </div>
              <span class="pill ${c.status === '未使用' ? 'ok' : 'muted'}">${esc(c.status)}</span>
            </div>
            ${c.status === '未使用' ? `<button class="m-btn sm primary block" style="margin-top:8px" data-use-sc="${esc(c.id)}">核销并开通新直播位</button>` : ''}
          </div>
        `).join('') : '<div class="empty-state">暂无直播位卡</div>'}
      `,
      `<button class="m-btn block" id="scClose">关闭</button><button class="m-btn primary block" id="scIssue">+ 派发新位卡</button>`,
      (body) => {
        $('#scClose').onclick = closeSheet;
        $('#scIssue').onclick = async () => {
          try {
            await api('/api/action/issueSeatCard', 'POST', { source: 'APP端派发', quota: 100 });
            toast('已生成一张 100 小时直播位卡');
            await reloadDB();
            openSeatCardsSheet();
          } catch (e) { toast(e.message); }
        };
        $$('[data-use-sc]', body).forEach((b) => {
          b.onclick = async () => {
            try {
              await api('/api/action/redeemSeatCard', 'POST', { id: b.dataset.useSc, phone: '13900008888' });
              closeSheet();
              toast('位卡核销成功！已新增激活直播位与 100h 时长');
              await reloadDB();
            } catch (e) { toast(e.message); }
          };
        });
      }
    );
  }

  async function openStatementSheet() {
    try {
      const st = await api('/api/billing/statement');
      const sum = st.summary || {};
      openSheet(
        '多维度财务对账单',
        `
          <div class="metrics-row" style="margin-top:0;margin-bottom:12px">
            <div class="metric-box"><span>已结算场次</span><b>${sum.sessionCount || 0}</b></div>
            <div class="metric-box"><span>累计分钟</span><b>${sum.totalMinutes || 0}m</b></div>
            <div class="metric-box"><span>扣减时长</span><b>${sum.totalHours || 0}h</b></div>
          </div>
          <div class="card-title" style="margin-bottom:6px">按平台汇总</div>
          ${(st.byPlatform || []).length ? st.byPlatform.map((p) => `
            <div style="display:flex;justify-content:space-between;padding:7px 10px;background:var(--bg-0);border-radius:9px;margin-bottom:5px;font-size:12px">
              <span>${esc(p.platform || '未指定')}（${p.sessions} 场）</span>
              <b>${p.minutes} 分钟 / ${p.hours}h</b>
            </div>
          `).join('') : '<div class="empty-state" style="padding:12px">暂无已关播结算场次，开播后再关播即自动生成账单</div>'}
          <div style="margin-top:12px">
            <a class="m-btn sm block" href="/api/billing/export.csv" target="_blank" style="text-decoration:none">导出对账单 CSV（财务留档）</a>
          </div>
        `,
        `<button class="m-btn primary block" id="stClose">完成</button>`,
        () => { $('#stClose').onclick = closeSheet; }
      );
    } catch (e) { toast(e.message); }
  }

  async function openPlatformCapsSheet() {
    try {
      const r = await api('/api/platform-caps');
      const list = r.platforms || [];
      openSheet(
        '13 大直播平台官方能力表',
        `
          <div style="font-size:12px;color:var(--ink-3);margin-bottom:10px">系统在保存配置时自动按各平台真实边界收敛开关，防止误开不支持的能力：</div>
          ${list.map((p) => {
            const c = p.caps || {};
            const tags = [
              c.voiceReplyEnabled && '语音回复',
              c.textReplyEnabled && '公屏文字',
              c.productPopupEnabled && '商品弹窗',
              c.interactionEnabled && '互动采集',
              c.welcomeEnabled && '进场欢迎',
            ].filter(Boolean);
            return `
              <div class="list-card" style="padding:10px;margin-bottom:7px">
                <div class="list-card-title" style="font-size:13px;margin-bottom:5px">${esc(p.name)}</div>
                <div style="display:flex;gap:5px;flex-wrap:wrap">
                  ${tags.map((t) => `<span class="pill ok" style="font-size:12px">${esc(t)}</span>`).join('')}
                </div>
              </div>
            `;
          }).join('')}
        `,
        `<button class="m-btn primary block" id="cpClose">知道了</button>`,
        () => { $('#cpClose').onclick = closeSheet; }
      );
    } catch (e) { toast(e.message); }
  }

  async function openPreflightTemplateSheet() {
    try {
      const pf = await api('/api/action/getPreflight', 'POST', {});
      const tpls = STATE.db.sessionTemplates || [];
      openSheet(
        '今日开播前自检 & 场次模板',
        `
          <div style="font-size:12px;color:var(--ink-2);margin-bottom:8px">开播前自检（${esc(pf.day)} · <b id="h5PfCount">${pf.doneCount || 0}/${pf.totalCount || 8}</b>）</div>
          ${(pf.items || []).map((it) => `
            <label style="display:flex;align-items:center;gap:8px;padding:7px 4px;border-bottom:1px solid var(--line);font-size:12.5px">
              <input type="checkbox" class="h5PfChk" data-pfid="${esc(it.id)}" ${it.done ? 'checked' : ''} style="width:16px;height:16px">
              <span>${esc(it.title)}</span>
            </label>
          `).join('')}
          <div style="font-size:12px;color:var(--ink-2);margin:14px 0 6px">场次模板（一键新建并开播）</div>
          ${tpls.length ? tpls.map((tp) => `
            <div class="list-card" style="padding:10px;margin-bottom:8px">
              <div class="list-card-top">
                <div><b>${esc(tp.name)}</b><div style="font-size:12px;color:var(--ink-3)">${esc(tp.platform || '抖音')}</div></div>
                <button class="m-btn sm primary" data-h5-tpl="${esc(tp.id)}">一键套用</button>
              </div>
            </div>
          `).join('') : '<div class="empty-state" style="padding:12px">暂无场次模板（在 PC 云播控台点「存为场次模板」后同步到这里）</div>'}
        `,
        `<button class="m-btn primary block" id="pfClose">完成</button>`,
        () => {
          $('#pfClose').onclick = closeSheet;
          $$('.h5PfChk').forEach((chk) => {
            chk.onchange = async () => {
              const checks = {};
              $$('.h5PfChk').forEach((c) => { checks[c.dataset.pfid] = !!c.checked; });
              const saved = await api('/api/action/savePreflight', 'POST', { day: pf.day, checks });
              if ($('#h5PfCount')) $('#h5PfCount').textContent = (saved.doneCount || 0) + '/' + (pf.totalCount || 8);
            };
          });
          $$('[data-h5-tpl]').forEach((b) => {
            b.onclick = async () => {
              const r = await api('/api/action/applySessionTemplate', 'POST', { templateId: b.dataset.h5Tpl, autoStart: true });
              if (r && r.item) STATE.activeTaskId = r.item.id;
              closeSheet();
              toast(r.msg || '已套用模板并开播');
              await reloadDB();
              switchTab('live');
            };
          });
        }
      );
    } catch (e) { toast(e.message); }
  }

  if (window.ZX_SHELL && window.ZX_SHELL.onAction) {
    window.ZX_SHELL.onAction(async (action) => {
      const t = activeTask();
      if (!t) return;
      if (action === 'next') {
        if (LIVE_WS.connected && LIVE_WS.current) finishCurrentPlay(LIVE_WS.current, 'skipped');
        else {
          await api('/api/action/gotoSegment', 'POST', { id: t.id, mode: 'next' }).catch(() => {});
          await reloadDB(true);
        }
      } else if (action === 'toggle') {
        await api('/api/action/' + (t.status === '直播中' ? 'pauseLiveTask' : 'resumeLiveTask'), 'POST', { id: t.id }).catch(() => {});
        await reloadDB(true);
      } else if (action === 'ding') {
        if (window.LiveAudioTools && window.LiveAudioTools.playSoundEffect) window.LiveAudioTools.playSoundEffect('ding', 0.72);
        await api('/api/action/triggerSoundFx', 'POST', { taskId: t.id, fxId: 'ding', label: '悬浮球叮咚' }).catch(() => {});
      }
    });
  }

  async function openRechargeSheet() {
    try {
      const d = await api('/api/pay/packages');
      const pkgs = d.packages || [];
      const pay = d.pay || {};
      const orders = d.orders || [];
      openSheet(
        '在线购买套餐 · ' + esc((d.brand && d.brand.name) || '智讯云播'),
        `
          <div style="font-size:12.5px;color:var(--ink-3);margin-bottom:8px">
            支付方式：<b>${esc(pay.configured ? pay.provider : (pay.mockAllowed ? '演示沙箱' : '未配置在线支付'))}</b>
            ${pay.configured ? '（下单后等待支付回调自动入账）' : (pay.mockAllowed ? '（测试阶段可模拟付款核销）' : '（请联系平台管理员线下收款后手动入账）')}
          </div>
          ${pkgs.map((p) => `
            <div class="list-card" style="padding:11px;margin-bottom:8px">
              <div class="list-card-top">
                <div>
                  <div class="list-card-title">${esc(p.name)} ${p.tag ? `<span class="pill ok">${esc(p.tag)}</span>` : ''}</div>
                  <div style="font-size:12.5px;color:var(--ink-3)">${esc(p.desc || '')}</div>
                  <div style="font-size:12.5px;color:#5eead4;margin-top:3px">含 ${p.liveHours || 0}h 时长 · ${p.ttsChars || 0} 字 · ${p.days || 0} 天</div>
                </div>
                <div style="text-align:right;flex-shrink:0">
                  <div style="font-size:16px;font-weight:700;color:#fff">¥${esc(p.priceYuan)}</div>
                  <button class="m-btn sm primary" data-h5-buy="${esc(p.id)}" style="margin-top:4px">购买</button>
                </div>
              </div>
            </div>
          `).join('')}
          ${orders.length ? `
            <div class="card-title" style="margin:10px 0 6px">最近订单</div>
            ${orders.slice(0, 4).map((o) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 8px;background:var(--bg-0);border-radius:8px;margin-bottom:5px;font-size:12.5px">
                <div><b>${esc(o.title)}</b> <span style="color:var(--ink-3)">¥${esc(o.amountYuan)}</span></div>
                ${o.status === 'paid' ? '<span class="pill ok">已入账</span>' : (pay.mockAllowed ? `<button class="m-btn sm primary" data-h5-mock="${esc(o.orderNo)}">模拟付款</button>` : '<span class="pill muted">待支付</span>')}
              </div>
            `).join('')}
          ` : ''}
        `,
        `<button class="m-btn block" id="rcCancel">关闭</button>`,
        (body) => {
          $('#rcCancel').onclick = closeSheet;
          $$('[data-h5-buy]', body).forEach((b) => {
            b.onclick = async () => {
              try {
                const res = await api('/api/pay/orders', 'POST', { packageId: b.dataset.h5Buy });
                const ord = res.order;
                if (res.pay && res.pay.mockAllowed) {
                  await api('/api/pay/mock/confirm', 'POST', { orderNo: ord.orderNo });
                  closeSheet();
                  toast('购买成功，时长与合成字数已入账');
                  await reloadDB();
                  return;
                }
                toast('订单已生成：' + ord.orderNo);
                openRechargeSheet();
              } catch (e) { toast(e.message); }
            };
          });
          $$('[data-h5-mock]', body).forEach((b) => {
            b.onclick = async () => {
              try {
                await api('/api/pay/mock/confirm', 'POST', { orderNo: b.dataset.h5Mock });
                closeSheet();
                toast('核销成功');
                await reloadDB();
              } catch (e) { toast(e.message); }
            };
          });
        }
      );
    } catch (e) { toast(e.message); }
  }

  async function openClientsSheet() {
    try {
      const code = (STATE.brand && STATE.brand.code) || '';
      const d = await api('/api/client/downloads' + (code ? ('?brand=' + encodeURIComponent(code)) : ''));
      openSheet(
        '客户端打包与虚拟声卡接声',
        `
          <div style="font-size:12.5px;color:var(--ink-2);margin-bottom:8px">
            云控地址：<code>${esc(d.h5Url)}</code>
          </div>
          ${(d.clients || []).map((c) => `
            <div class="list-card" style="padding:10px;margin-bottom:8px">
              <div class="list-card-top">
                <div class="list-card-title">${esc(c.name)}</div>
                <span class="pill ${c.status === 'ready' ? 'ok' : 'muted'}">${c.status === 'ready' ? '就绪' : '源码就绪'}</span>
              </div>
              <div style="font-size:12px;color:var(--ink-3);margin:4px 0">${(c.features || []).join(' · ')}</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
                ${c.downloadUrl ? `<a class="m-btn sm primary" href="${esc(c.downloadUrl)}" target="_blank" style="text-decoration:none">下载安装包</a>` : ''}
                ${c.configUrl ? `<a class="m-btn sm" href="${esc(c.configUrl)}${code ? ('?brand=' + encodeURIComponent(code)) : ''}" target="_blank" style="text-decoration:none">预置配置</a>` : ''}
                ${c.helperScriptUrl ? `<a class="m-btn sm primary" href="${esc(c.helperScriptUrl)}${code ? ('?brand=' + encodeURIComponent(code)) : ''}" target="_blank" style="text-decoration:none">VB-CABLE 一键脚本</a>` : ''}
                ${c.vbCableOfficialUrl ? `<a class="m-btn sm" href="${esc(c.vbCableOfficialUrl)}" target="_blank" style="text-decoration:none">VB-CABLE 官网</a>` : ''}
              </div>
            </div>
          `).join('')}
          ${(d.routingGuides || []).map((g) => `
            <div class="list-card" style="padding:10px;margin-bottom:8px">
              <div class="list-card-title" style="font-size:12.5px">${esc(g.scene)}</div>
              <ol style="padding-left:16px;margin:4px 0;font-size:12.5px;color:var(--ink-2)">
                ${(g.steps || []).map((s) => `<li style="margin:3px 0">${esc(s)}</li>`).join('')}
              </ol>
            </div>
          `).join('')}
        `,
        `<button class="m-btn primary block" id="clClose">知道了</button>`,
        () => { $('#clClose').onclick = closeSheet; }
      );
    } catch (e) { toast(e.message); }
  }

  function openChangePwdSheet() {
    const role = (STATE.ctx && STATE.ctx.user && STATE.ctx.user.role) || '';
    const strict = ['平台超管', '超级管理员'].includes(role);
    openSheet(
      '修改当前账号密码',
      `
        <div class="form-field"><label>当前密码</label><input class="form-input" id="cpOld" type="password"></div>
        <div class="form-field"><label>新密码（${strict ? '至少 12 位，含三类字符' : '至少 6 位，可用数字'}）</label><input class="form-input" id="cpNew" type="password" placeholder="${strict ? '如：XmLive@2026#88' : '如：258036（好记的数字即可）'}"></div>
      `,
      `<button class="m-btn block" id="cpCancel">取消</button><button class="m-btn primary block" id="cpSave">更新密码</button>`,
      () => {
        $('#cpCancel').onclick = closeSheet;
        $('#cpSave').onclick = async () => {
          try {
            const r = await api('/api/action/changeOwnPassword', 'POST', {
              oldPassword: $('#cpOld').value,
              newPassword: $('#cpNew').value,
            });
            if (r && r.token) {
              STATE.token = r.token;
              localStorage.setItem('og_token', r.token);
            }
            closeSheet();
            toast('密码修改成功');
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openNoticesSheet() {
    const list = STATE.db.notices || [];
    openSheet(
      '系统消息通知',
      list.length ? list.map((n) => `
        <div class="list-card">
          <div class="list-card-top">
            <span class="list-card-title">${esc(n.title)}</span>
            ${!n.read ? '<span class="pill live">未读</span>' : ''}
          </div>
          <div class="list-card-desc">${esc(n.content)}</div>
        </div>
      `).join('') : '<div class="empty-state">暂无通知</div>',
      `<button class="m-btn primary block" id="ntReadAll">全部标为已读</button>`,
      () => {
        $('#ntReadAll').onclick = async () => {
          try {
            await api('/api/action/readAllNotices', 'POST', {});
            closeSheet();
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  function openCreateTenantSheet() {
    openSheet(
      '平台超管 · 开通新企业租户',
      `
        <div class="form-field"><label>企业名称 *</label><input class="form-input" id="ntName" placeholder="如：杭州智播文化传媒"></div>
        <div class="form-row2">
          <div class="form-field"><label>管理员账号 *</label><input class="form-input" id="ntUser" placeholder="4-20位字母数字"></div>
          <div class="form-field"><label>套餐版本</label><select class="form-select" id="ntPlan"><option>标准</option><option>旗舰</option><option>试用</option></select></div>
        </div>
        <div class="form-field"><label>初始密码 *（至少 6 位，可用数字）</label><input class="form-input" id="ntPass" value="Live@2026init"></div>
      `,
      `<button class="m-btn block" id="ntCancel">取消</button><button class="m-btn primary block" id="ntOk">立即开通并带演示数据</button>`,
      () => {
        $('#ntCancel').onclick = closeSheet;
        $('#ntOk').onclick = async () => {
          try {
            await api('/api/platform/tenants', 'POST', {
              name: $('#ntName').value.trim(),
              adminUsername: $('#ntUser').value.trim(),
              adminPassword: $('#ntPass').value,
              plan: $('#ntPlan').value,
              demo: true,
            });
            closeSheet();
            toast('新租户已开通！可直接点击进入租户端');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /* ==========================================================================
     底部导航与 PC 侧边演示控制台事件绑定
     ========================================================================== */

  $$('#tabbar .tab-btn').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  // 机型与全屏无壳切换
  function setDeviceMode(mode) {
    const shell = $('#phoneShell');
    document.body.classList.toggle('mode-full', mode === 'full');
    shell.classList.toggle('device-android', mode === 'android');
    $$('[data-device]').forEach((b) => b.classList.toggle('active', b.dataset.device === mode));
  }

  $$('[data-device]').forEach((b) => {
    b.onclick = () => setDeviceMode(b.dataset.device);
  });
  $('#exitFullBtn').onclick = () => setDeviceMode('iphone');

  // 支持 URL ?mode=full 直接进入纯全屏 H5
  const initParams = new URLSearchParams(location.search);
  if (initParams.get('mode') === 'full') setDeviceMode('full');

  // 真机（原生壳 / PWA 独立窗口 / 触屏窄屏）自动全屏，不给任何演示控件
  const shellEnv = (window.ZX_SHELL && ZX_SHELL.ENV) || {};
  const coarsePointer = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
  const narrowScreen = !!(window.matchMedia && matchMedia('(max-width: 860px)').matches);
  const realDevice = !!(shellEnv.inShell || shellEnv.pwa || (coarsePointer && narrowScreen));
  if (realDevice) {
    document.body.classList.add('real-device');
    setDeviceMode('full');
  }
  // 演示台默认藏起：?demo=1 才展示，PC 上也可点左上角浮动按钮开关
  if (initParams.get('demo') === '1' && !realDevice) document.body.classList.add('show-deck');
  const deckToggle = $('#deckToggleBtn');
  if (deckToggle) deckToggle.onclick = () => document.body.classList.toggle('show-deck');

  // PC 演示台核心模块快速跳转
  $$('[data-jump]').forEach((b) => {
    b.onclick = () => {
      if (!STATE.token) { toast('请先点击右侧手机屏幕登录（已预填 demo）'); return; }
      closeSheet();
      const j = b.dataset.jump;
      if (j === 'home') switchTab('home');
      else if (j === 'live') switchTab('live');
      else if (j === 'live-cfg') { switchTab('live'); openTaskEditorSheet(activeTask()); }
      else if (j === 'scripts') switchTab('studio', 'scripts');
      else if (j === 'voices') switchTab('studio', 'voices');
      else if (j === 'keywords') switchTab('studio', 'keywords');
      else if (j === 'redeem') { switchTab('mine'); openRedeemSheet(); }
      else if (j === 'mine') { switchTab('mine'); openStatementSheet(); }
    };
  });

  // PC 演示台直播间互动模拟器
  $$('[data-sim]').forEach((b) => {
    b.onclick = () => {
      if (!STATE.token) { toast('请先登录手机端账号'); return; }
      triggerLiveSimulation(b.dataset.sim);
    };
  });

  // 启动加载
  loadH5Brand();
  reloadDB();
})();
