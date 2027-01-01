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
    video: ic('<rect x="2" y="6" width="14" height="12" rx="3"/><path d="M16 10l6-3v10l-6-3z"/>'),
    swap: ic('<polyline points="17 2 21 6 17 10"/><line x1="3" y1="6" x2="21" y2="6"/><polyline points="7 22 3 18 7 14"/><line x1="21" y1="18" x2="3" y2="18"/>'),
    userPlus: ic('<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>'),
    qr: ic('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14h1v4h-4v-1M20 20h1v1h-1z"/>'),
    store: ic('<path d="M3 9l1.5-5h15L21 9"/><path d="M3 9a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 3 0"/><path d="M5 11v9h14v-9"/>'),
    user: ic('<circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>'),
    chevLeft: ic('<polyline points="15 18 9 12 15 6"/>'),
    sun: ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>'),
    moon: ic('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'),
    pause: ic('<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>'),
  };

  /* ---------------- 常量定义（对标小魔推 APP + 帮卖语音） ---------------- */
  const PLATFORMS = ['抖音', '快手', '视频号', '淘宝直播', '拼多多', '京东', '小红书', '美团', 'B站'];
  const LANGUAGES = ['中文', '英语', '日语', '韩语', '泰语', '越南语', '马来语', '印尼语', '西班牙语', '俄语', '法语', '德语'];
  const DIALECTS = ['普通话', '广东', '四川', '河南', '湖南', '湖北', '江西', '山东', '山西', '陕西', '甘肃', '贵州', '云南', '宁夏', '天津', '闽南', '上海'];

  /** 场景标签集（P2-1：与 lib/voice-presets.js 的 SCENE_TAGS 同口径，另加“全部”） */
  const VOICE_SCENE_TAGS = ['全部', '带货', '温柔', '磁性', '热情', '甜美', '沉稳', '活泼'];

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
  const savedTheme = (() => {
    try { return localStorage.getItem('h5_theme') === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; }
  })();
  const STATE = {
    token: localStorage.getItem('og_token') || '',
    db: {},
    ctx: null,
    brand: null,
    mustChange: false,
    theme: savedTheme,    // light（默认浅色清爽） | dark（深色科技）
    tab: 'home',          // home | live | studio | mine（底栏 3 Tab，studio 为二级创作工坊）
    studioSub: 'scripts', // scripts | voices | keywords | greetings | products | fragments
    voiceView: 'clone',   // clone（克隆/替换双 Tab） | library（吸顶倍速试听音色库）
    voiceCloneTab: 'new', // new | replace
    voiceFilter: { language: '全部', dialect: '全部', source: 'all', tag: '全部' },
    activeSeatId: '',
    activeTaskId: '',
    soundEnabled: true,
    feed: [],             // 直播中控实时互动/播报流
    statement: null,
    platformTenants: [],
  };

  /* APP 壳 & H5 热更新检测状态 */
  const UPDATE_STATE = {
    loaded: false,
    remote: null,
    bootWebBuild: '',
    promptedReloadBuild: '',
    promptedNoticeKey: '',
    hasApkUpdate: false,
    forceApkUpdate: false,
    hasWebReload: false,
    hasWebNotice: false,
    hasAnyBadge: false,
    inAndroidShell: false,
    localCode: 0,
    localVerName: '',
    lastCheckedAt: 0,
  };

  /* 音色库吸顶试听播放器状态（跨重绘复用 Audio 实例，支持倍速 + 进度条拖拽） */
  const VOICE_PLAYER = {
    audio: new Audio(),
    voiceId: '',
    voiceName: '',
    speed: 1.0,
    playing: false,
    loading: false,
    mode: 'idle', // idle | audio | speech
    duration: 0,
    currentTime: 0,
    timer: null,
    speechTimer: null,
  };

  function applyH5Theme(mode) {
    const next = mode === 'dark' ? 'dark' : 'light';
    STATE.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'dark' ? '#071613' : '#f3f6fb');
    const barMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (barMeta) barMeta.setAttribute('content', next === 'dark' ? 'black-translucent' : 'default');
    try { localStorage.setItem('h5_theme', next); } catch (e) { /* ignore */ }
    $$('[data-theme-pick]').forEach((b) => b.classList.toggle('active', b.dataset.themePick === next));
  }
  applyH5Theme(savedTheme);

  function applyH5Brand(b) {
    if (!b) return;
    STATE.brand = b;
    if (b.name) document.title = b.name + ' · AI 直播语音 APP';
    if (b.primaryColor && /^#[0-9a-fA-F]{3,8}$/.test(b.primaryColor) && b.primaryColor.toLowerCase() !== '#2f6bff') {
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
    nextTimer: null,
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
    stat: { played: 0, bullets: 0, replies: 0, errors: 0, unverified: 0, skipped: 0 },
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
    // 长提示（如带麦克风诊断）多留一会儿，用户才来得及看清/截图
    toastTimer = setTimeout(() => { host.innerHTML = ''; }, String(msg || '').length > 60 ? 6000 : 2600);
  }

  // 麦克风错误统一转中文提示（录音复刻、真人避让共用；别再直接显示 e.message 英文原文）
  // 权限被拒时带上壳诊断（系统权限/AppOps/包名/版本，只显示不上报），一次定位卡在哪层：
  // 系统已授权但仍被拒，多半是 ROM 第二层开关（AppOps 忽略）或授权的不是正在用的包。
  function micErrText(e, fallbackAction) {
    // 原生电平检测的错误已由壳说清原因（无权限/初始化失败/被占用），直接透传
    if (e && e.name === 'NativeMicError') return e.message || '原生麦克风启动失败，请重试';
    const tail = fallbackAction ? '，或改用「' + fallbackAction + '」' : '';
    let diag = '';
    if (e && e.name === 'NotAllowedError') {
      try {
        if (window.ZX_SHELL && typeof window.ZX_SHELL.micDiagText === 'function') {
          const t = window.ZX_SHELL.micDiagText();
          if (t) diag = '（' + t + '）';
        }
      } catch (err) { /* 旧壳无诊断，降级原提示 */ }
    }
    return {
      NotAllowedError: '麦克风权限被拒绝。请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试' + tail + diag,
      NotFoundError: '未检测到可用麦克风，请检查设备' + tail,
      OverconstrainedError: '未检测到可用麦克风，请检查设备' + tail,
      NotReadableError: '麦克风被其他应用占用，请关闭占用后重试' + tail,
      SecurityError: '当前页面不允许访问麦克风' + tail,
    }[e && e.name] || ('无法访问麦克风：' + ((e && e.message) || '未知错误') + (fallbackAction ? '。可改用「' + fallbackAction + '」' : ''));
  }

  /**
   * 克隆样本录音控制器（克隆新声音/替换已有/克隆弹窗三处共用）：
   * 壳内优先原生录音（AudioRecord 录 WAV 回传，绕开 WebView getUserMedia
   * 在部分机型系统已授权仍 NotAllowedError 的问题），浏览器/旧壳保留
   * getUserMedia + MediaRecorder 兜底。录好经 onSample({dataUrl,ext,seconds}) 交回。
   */
  function attachSampleRecorder({ btn, idleText, setState, tickSuffix, onSample }) {
    let webRec = null, chunks = [], timer = null, startedAt = 0, nativeOn = false;
    const setBtn = (t) => { if (btn) btn.textContent = t; };
    const tickText = (sec) => '录音中… ' + sec + 's' + (tickSuffix ? tickSuffix(sec) : '');
    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
      if (nativeOn) {
        nativeOn = false;
        try { window.ZX_SHELL.stopRecordSample(); } catch (e) { /* 旧壳无此接口 */ }
      }
      if (webRec && webRec.state === 'recording') webRec.stop();
      setBtn('● 重新录音');
    }
    function cancel() {
      if (timer) { clearInterval(timer); timer = null; }
      if (nativeOn) {
        nativeOn = false;
        try { window.ZX_SHELL.cancelRecordSample(); } catch (e) { /* 旧壳无此接口 */ }
      }
      if (webRec && webRec.state === 'recording') webRec.stop();
    }
    async function toggle() {
      if (nativeOn || (webRec && webRec.state === 'recording')) { stop(); return; }
      if (window.ZX_SHELL && typeof window.ZX_SHELL.supportsNativeRecord === 'function'
        && window.ZX_SHELL.supportsNativeRecord()) {
        nativeOn = true;
        startedAt = Date.now();
        setBtn('■ 停止录音');
        setState(tickText(0));
        try {
          const sample = await window.ZX_SHELL.recordSample({
            maxSeconds: 45,
            onTick: (ms) => { if (nativeOn) setState(tickText(Math.round(ms / 1000))); },
          });
          nativeOn = false;
          setBtn('● 重新录音');
          onSample(sample);
        } catch (e) {
          nativeOn = false;
          setBtn(idleText);
          if (!(e && e.reason === 'cancelled')) toast(micErrText(e, '上传音频'));
        }
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return toast('当前环境不支持录音，请点击上方上传音频');
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        chunks = [];
        webRec = new MediaRecorder(stream);
        webRec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
        webRec.onstop = async () => {
          stream.getTracks().forEach((tr) => tr.stop());
          const blob = new Blob(chunks, { type: webRec.mimeType || 'audio/webm' });
          const dataUrl = await blobToDataUrl(blob);
          const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          onSample({ dataUrl, ext: blob.type.includes('mp4') ? 'm4a' : 'mp3', seconds: secs });
        };
        webRec.start();
        startedAt = Date.now();
        setBtn('■ 停止录音');
        setState(tickText(0));
        timer = setInterval(() => {
          const sec = Math.round((Date.now() - startedAt) / 1000);
          setState(tickText(sec));
          if (sec >= 45) stop();
        }, 500);
      } catch (e) { toast(micErrText(e, '上传音频')); }
    }
    if (btn) btn.onclick = toggle;
    return { stop, cancel, isRecording: () => nativeOn || !!(webRec && webRec.state === 'recording') };
  }

  let sheetLocked = false;
  function openSheet(title, bodyHTML, footHTML, onMount, opts) {
    sheetLocked = !!(opts && opts.locked);
    $('#sheetTitle').textContent = title || '详情';
    $('#sheetBody').innerHTML = bodyHTML || '';
    const closeEl = $('#sheetCloseBtn');
    if (closeEl) closeEl.style.visibility = sheetLocked ? 'hidden' : 'visible';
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

  function closeSheet(force) {
    if (sheetLocked && !force) return;
    sheetLocked = false;
    const closeEl = $('#sheetCloseBtn');
    if (closeEl) closeEl.style.visibility = 'visible';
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

  $('#sheetCloseBtn').onclick = () => closeSheet(false);
  $('#sheetMask').onclick = (e) => {
    if (e.target.id === 'sheetMask') closeSheet(false);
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

  /** 额度不足/到期统一引导：弹层直达联系开通 / 兑换码（到期开播被拦也走这里） */
  const QUOTA_ERR_RE = /余额不足|余额为 0|额度不足|额度已用完|已到期|开播已暂停/;
  function maybeQuotaGuide(msg) {
    if (!QUOTA_ERR_RE.test(String(msg || ''))) return;
    const expired = /到期|开播已暂停/.test(String(msg || ''));
    try {
      openSheet(
        expired ? '账号已到期，开播已暂停' : '额度不足',
        `<div style="font-size:13.5px;color:var(--ink-2);line-height:1.7">${esc(msg)}<br>${expired ? '你可以继续登录查看数据，兑换卡密或联系平台开通后即可恢复开播，不用重新注册。' : '联系平台客服开通，或输入兑换码后即可继续使用（APP 内不能自助付款）。'}</div>`,
        `<button class="m-btn block" id="quotaLater">稍后再说</button><button class="m-btn block primary" id="quotaBuy">联系开通 / 输入兑换码</button>`,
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
      // 首屏仅等待 bootstrap；附加资料并行更新，慢接口不能阻塞主界面。
      const snapshotToken = STATE.token;
      void Promise.allSettled([
        api('/api/voice/capabilities').then(v => { if (STATE.token === snapshotToken) STATE.voiceCap = v; }),
        api('/api/live/fragments').then(fr => { if (STATE.token === snapshotToken) LIVE_WS.fragments = (fr && fr.items) || []; }).catch(() => { if (STATE.token === snapshotToken) LIVE_WS.fragments = STATE.db.audioFragments || []; }),
        ...(STATE.ctx && STATE.ctx.isPlatform ? [api('/api/platform/overview').then(ov => { if (STATE.token === snapshotToken) STATE.platformTenants = ov.tenants || []; })] : []),
      ]);
      syncChromeStatus();
      try { syncVoiceWatch(); } catch (e) { /* 轮询可视化失败不影响主流程 */ }
      if (!silent) renderApp();
      handleDyAuthReturn();
      if (!UPDATE_STATE.loaded && STATE.token && !STATE.mustChange) {
        setTimeout(() => { pollAppVersionH5({ autoPrompt: true }); }, 600);
      } else {
        syncUpdateBadges();
      }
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
  let micEnsureAsked = false;
  function enterLiveShell(task) {
    // 进直播页先让壳在原生层申请一次麦克风（已授权静默/未授权弹系统框/永久拒绝引导设置），
    // 别等点「开启避让」getUserMedia 才触发；每会话只主动问一次，避免反复打扰。
    if (!micEnsureAsked) {
      micEnsureAsked = true;
      try {
        if (window.ZX_SHELL && typeof window.ZX_SHELL.ensureMicPermission === 'function') {
          window.ZX_SHELL.ensureMicPermission();
        }
      } catch (e) { /* 旧壳忽略 */ }
    }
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
    // 关播同时停避让采集，状态栏麦克风指示随之消失，别关播了还在监听
    try { if (LIVE_WS.duckCtrl && LIVE_WS.duckCtrl.isEnabled()) LIVE_WS.duckCtrl.stop(); } catch (e) { /* ignore */ }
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

  /* 余额明细点击绑定已移入 renderHomeTab / openWalletOverviewSheet（随视图渲染动态挂载） */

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
    if (LIVE_WS.nextTimer) { clearTimeout(LIVE_WS.nextTimer); LIVE_WS.nextTimer = null; }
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
    if (reason === 'skipped') {
      LIVE_WS.audio.onended = null;
      LIVE_WS.audio.onerror = null;
      try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    }
    // 注意：不调用 speechSynthesis.cancel()，防止无语音引擎环境下触发 onerror 递归死循环
    LIVE_WS.lastPlayedSeq = Math.max(LIVE_WS.lastPlayedSeq, f.seq);
    // 已播只计算真实结束回调；跳过与计时兜底单列，不冒充播完。
    if (reason === 'ended' || reason === 'tts-end') LIVE_WS.stat.played++;
    else if (reason === 'skipped') LIVE_WS.stat.skipped++;
    else if (reason === 'timer') LIVE_WS.stat.unverified++;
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
    const pauseMs = reason === 'skipped' ? 0 : Math.max(0, Number(f.pauseMs) || 400) + waitMore;
    if (reason === 'skipped') LIVE_WS.holdUntil = 0;
    if (LIVE_WS.queue.length <= 1) wsSend({ type: 'pull' });
    LIVE_WS.nextTimer = setTimeout(() => { LIVE_WS.nextTimer = null; playNextInQueue(); }, pauseMs);
    refreshLiveDomOnly();
  }

  function playNextInQueue() {
    if (LIVE_WS.paused || LIVE_WS.playing || LIVE_WS.nextTimer || !LIVE_WS.queue.length) return;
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
        LIVE_WS.stat.errors++;
        addFeed('播放异常', '音频启动失败，当前段未确认播完', 'warn');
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

  let liveRefreshPending = false;
  function refreshLiveDomOnly() {
    if (STATE.tab !== 'live' || !STATE.token || STATE.mustChange || liveRefreshPending) return;
    liveRefreshPending = true;
    requestAnimationFrame(() => {
      liveRefreshPending = false;
      if (STATE.tab !== 'live' || !STATE.token || STATE.mustChange) return;
      const box = $('#liveDynamicZone');
      if (!box) return;
      const scroller = $('#viewport');
      const scrollTop = scroller ? scroller.scrollTop : 0;
      box.innerHTML = buildLiveDynamicHTML();
      bindLiveDynamicEvents();
      if (scroller) scroller.scrollTop = scrollTop;
    });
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

    const navKey = STATE.tab === 'studio' ? 'home' : STATE.tab;
    $$('.tab-btn', tabbar).forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === navKey);
    });

    if (STATE.tab === 'home') renderHomeTab();
    else if (STATE.tab === 'live') renderLiveTab();
    else if (STATE.tab === 'studio') renderStudioTab();
    else if (STATE.tab === 'mine') renderMineTab();
  }

  function switchTab(tab, sub) {
    if (tab !== 'studio' || (sub && sub !== 'voices')) {
      stopVoicePlayer();
    }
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
    const tr = br.trial || { days: 14, liveHours: 2, ttsChars: 30000 };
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

          ${!regOpen ? `<div style="margin-top:12px;padding:12px;border-radius:12px;background:var(--bg-2);font-size:13px;line-height:1.7;color:var(--ink-2);text-align:left">
            <b style="color:var(--ink)">还没有账号？</b>当前为人工开通：请联系为你开通的平台客服获取账号与初始密码${br.supportContact ? '（客服：<b>' + esc(br.supportContact) + '</b>）' : ''}，开通后用发放的账号登录。忘记密码请联系企业管理员或平台客服重置。
          </div>` : ''}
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
          toast(d.expired || (d.tenant && d.tenant.expired) ? '账号已到期：可登录查看，兑换卡密或联系开通后恢复开播' : '登录成功，欢迎回来');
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
        <div class="form-field">
          <label>再输一次</label>
          <input class="form-input" id="fcNew2" type="password" placeholder="再次输入新密码">
        </div>
        <button class="m-btn primary block" id="fcSubmitBtn">保存新密码并进入</button>
        <button class="m-btn block" id="fcLogoutBtn" style="margin-top:10px">切换其他账号</button>
      </div>
    `;
    $('#fcSubmitBtn').onclick = async () => {
      if ($('#fcNew').value !== $('#fcNew2').value) return toast('两次输入的新密码不一致');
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

  function cnGreeting() {
    const h = new Date().getHours();
    if (h < 6) return '凌晨好，欢迎回来';
    if (h < 11) return '早上好，欢迎回来';
    if (h < 13) return '中午好，欢迎回来';
    if (h < 18) return '下午好，欢迎回来';
    return '晚上好，欢迎回来';
  }

  function cnTodayLabel() {
    const d = new Date();
    const w = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return `${d.getMonth() + 1}月${d.getDate()}日 ${w}`;
  }

  function maskAccount(s) {
    const str = String(s || '').trim();
    if (/^1\d{10}$/.test(str)) return str.slice(0, 3) + '****' + str.slice(-4);
    return str || '—';
  }

  function seatPriceH5() {
    return Number((STATE.ctx && STATE.ctx.seatPrice) || 500);
  }

  function nextSeatLabel() {
    const seats = STATE.db.liveSeats || [];
    let maxIdx = 0;
    for (const s of seats) {
      const m = String((s && s.name) || '').match(/^直播位\s*(\d+)$/);
      if (m) maxIdx = Math.max(maxIdx, Number(m[1]) || 0);
    }
    return '直播位' + (Math.max(maxIdx, seats.length) + 1);
  }

  function activeSeat() {
    const seats = STATE.db.liveSeats || [];
    if (!seats.length) return null;
    const hit = STATE.activeSeatId && seats.find((s) => s.id === STATE.activeSeatId);
    if (hit) return hit;
    const activated = seats.find((s) => s.status === '已激活') || seats[0];
    STATE.activeSeatId = activated.id;
    return activated;
  }

  function tasksForSeat(seat) {
    const tasks = STATE.db.liveTasks || [];
    const seats = STATE.db.liveSeats || [];
    if (!seat) return tasks;
    const firstId = seats[0] ? seats[0].id : '';
    return tasks.filter((t) => {
      if (t.seatId) return t.seatId === seat.id || t.seatId === seat.name;
      // 历史未绑定 seatId 的任务归入默认激活席位展示，不丢失任务
      return seat.id === (seats.find((s) => s.status === '已激活')?.id || firstId);
    });
  }


  /** PR3 统一余额条：H5 首页/我的/钱包与 PC 同口径（时长/字数/算力/到期日），
   *  点数/余额无消费路径，不进余额条（钱包页对存量单独说明）。 */
  function expiryLabelH5() {
    const t = (STATE.ctx && STATE.ctx.tenant) || {};
    const raw = String(t.expireAt || t.trialEndsAt || '').slice(0, 10);
    if (t.expired) return '已到期' + (raw ? '（' + raw + '）' : '');
    if (!raw) return '长期有效';
    return raw + (t.daysLeft != null ? '（剩 ' + Math.max(0, t.daysLeft) + ' 天）' : '');
  }
  function balanceBarHTML() {
    const bal = (STATE.ctx && STATE.ctx.balances) || {};
    const item = (label, val, unit) =>
      `<div style="flex:1;min-width:0;text-align:center"><div style="font-size:11px;color:var(--ink-3)">${label}</div>` +
      `<div style="font-size:15px;font-weight:700;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${val}<small style="font-size:11px;font-weight:400;color:var(--ink-3)">${unit}</small></div></div>`;
    return `<div class="card" style="margin:0 14px 10px;padding:10px 12px" aria-label="余额条">
      <div style="display:flex;gap:6px;align-items:flex-start">
        ${item('直播时长', Number(bal['直播时长'] || 0).toFixed(1), 'h')}
        ${item('合成字数', Number(bal['合成字数'] || 0), '字')}
        ${item('算力', Number(bal['算力'] || 0), '')}
        <div style="flex:1.4;min-width:0;text-align:center"><div style="font-size:11px;color:var(--ink-3)">到期日</div>
        <div style="font-size:13px;font-weight:700;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(expiryLabelH5())}</div></div>
      </div>
      <button class="m-btn primary block" data-balance-recharge style="margin-top:10px">联系开通 / 输入兑换码</button>
      <div style="font-size:11px;color:var(--ink-3);margin-top:6px;text-align:center">算力用于买音色槽位（50/个）、新增直播位（500/个）等；APP 内不能自助付款</div>
    </div>`;
  }
  function bindBalanceBar(scope) {
    $$('[data-balance-recharge]', scope || document).forEach((b) => { b.onclick = openRechargeSheet; });
  }
  /** 直播位只表并发席位：时长是公共池账本，不在位上显示小时数，避免永久位「余 0h」像空位。 */
  function seatMetaText(s) {
    if (!s) return '';
    if (s.permanent) return '永久激活 · 直播时长看余额条（公共池）';
    if (s.expiry) return '席位有效期至 ' + String(s.expiry).slice(0, 10) + ' · 直播时长看余额条（公共池）';
    return '直播时长看余额条（公共池），不在单个直播位上扣';
  }

  function openWalletOverviewSheet() {
    const bal = (STATE.ctx && STATE.ctx.balances) || {};
    openSheet(
      '账户余额与明细',
      `
        <div class="metrics-row" style="grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:14px">
          <div class="metric-box" data-ledger-pick="算力" role="button" tabindex="0" style="cursor:pointer;padding:12px">
            <span>算力余额 ›</span>
            <b style="color:#c25e00">${Number(bal['算力'] || 0)}</b>
            <small>克隆/直购/写稿</small>
          </div>
          <div class="metric-box" data-ledger-pick="直播时长" role="button" tabindex="0" style="cursor:pointer;padding:12px">
            <span>可用直播时长 ›</span>
            <b>${Number(bal['直播时长'] || 0).toFixed(1)}<small> h</small></b>
            <small>开播按分钟扣减</small>
          </div>
          <div class="metric-box" data-ledger-pick="合成字数" role="button" tabindex="0" style="cursor:pointer;padding:12px">
            <span>合成字数 ›</span>
            <b>${Number(bal['合成字数'] || 0)}</b>
            <small>语音合成额度</small>
          </div>
          <div class="metric-box" style="padding:12px">
            <span>到期日</span>
            <b style="font-size:15px">${esc(expiryLabelH5())}</b>
            <small>到期后可登录兑换恢复</small>
          </div>
        </div>
        <div style="font-size:12px;color:var(--ink-3);line-height:1.6">提示：点卡片可查看最近流水明细。直播时长、合成字数、算力是实际消费的三种额度，口径与首页/PC 余额条一致。${(Number(bal['点数'] || 0) > 0 || Number(bal['余额'] || 0) > 0) ? `<br>你账户里还有历史点数 ${Number(bal['点数'] || 0)} / 余额 ¥${Number(bal['余额'] || 0)}：这两项目前没有消费入口、不能抵扣开播或购买，如需处理请联系平台客服，不要当作可用额度。` : ''}</div>
      `,
      `<button class="m-btn block" id="woRedeem">${IC.ticket} 卡密兑换</button><button class="m-btn primary block" id="woRecharge">${IC.zap} 联系开通 / 兑换码</button>`,
      (body) => {
        $$('[data-ledger-pick]', body).forEach((el) => {
          el.onclick = () => openBalanceDetail(el.dataset.ledgerPick);
        });
        $('#woRedeem').onclick = openRedeemSheet;
        $('#woRecharge').onclick = openRechargeSheet;
      }
    );
  }

  function openSwitchSeatSheet() {
    const seats = STATE.db.liveSeats || [];
    const cur = activeSeat();
    openSheet(
      '切换直播位',
      seats.length ? seats.map((s) => {
        const isCur = cur && cur.id === s.id;
        const cnt = tasksForSeat(s).length;
        const ok = s.status === '已激活';
        const isPresetFree = s.status === '空闲' && (s.origin || '') === 'preset';
        return `
          <div class="seat-row-card ${isCur ? 'active' : ''}" data-pick-seat="${esc(s.id)}" role="button" tabindex="0" style="cursor:pointer">
            <div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <b style="font-size:15px;color:var(--ink)">${esc(s.name)}</b>
                <span class="pill ${ok || isPresetFree ? 'ok' : 'warn'}">${esc(isPresetFree ? '试用已开通' : (s.status || '待激活'))}</span>
                ${isCur ? '<span class="pill">当前</span>' : ''}
              </div>
              <div style="font-size:12px;color:var(--ink-3);margin-top:4px">${cnt} 个任务 · ${esc(seatMetaText(s))}</div>
            </div>
            <span class="mine-menu-arrow">›</span>
          </div>
        `;
      }).join('') : '<div class="empty-state">暂无直播位，请先添加直播位</div>',
      `<button class="m-btn block" id="swSeatCancel">取消</button><button class="m-btn primary block" id="swSeatManage">管理直播位</button>`,
      (body) => {
        $('#swSeatCancel').onclick = closeSheet;
        $('#swSeatManage').onclick = openSeatManageSheet;
        $$('[data-pick-seat]', body).forEach((el) => {
          el.onclick = () => {
            STATE.activeSeatId = el.dataset.pickSeat;
            const seat = (STATE.db.liveSeats || []).find((x) => x.id === STATE.activeSeatId);
            const list = tasksForSeat(seat);
            if (list.length && (!STATE.activeTaskId || !list.some((x) => x.id === STATE.activeTaskId))) {
              stopWsClient();
              STATE.activeTaskId = list[0].id;
            }
            closeSheet();
            if (STATE.tab === 'live') renderLiveTab();
            toast('已切换至 ' + (seat ? seat.name : '直播位'));
          };
        });
      }
    );
  }

  function openBuySeatConfirmSheet() {
    const price = seatPriceH5();
    const bal = Number(((STATE.ctx && STATE.ctx.balances) || {})['算力'] || 0);
    const nextName = nextSeatLabel();
    const enough = bal >= price;
    openSheet(
      '添加直播位',
      `
        <div style="font-size:13.5px;color:var(--ink-2);line-height:1.65">
          新增直播位消耗 <b style="color:#c25e00">${price} 算力</b>，一次性永久激活；未激活前不可开播。
        </div>
        <div class="seat-info-box">
          将按顺序自动创建下一个直播位，名称由系统生成（如「<b>${esc(nextName)}</b>」），无需手动填写。
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:12.5px;color:var(--ink-3);padding:2px 2px 4px">
          <span>当前算力余额</span>
          <b style="color:${enough ? '#059669' : '#dc2626'}">${bal} 算力${enough ? '（充足）' : '（还差 ' + (price - bal) + '）'}</b>
        </div>
        ${!enough ? `<div style="margin-top:8px;display:flex;gap:8px"><button class="m-btn sm block" id="bsGoRedeem">卡密兑换</button><button class="m-btn sm primary block" id="bsGoRecharge">联系开通 / 兑换码</button></div>` : ''}
      `,
      `<button class="m-btn block" id="bsCancel">取消</button><button class="m-btn primary block" id="bsConfirm" ${enough ? '' : 'disabled'}>确认添加</button>`,
      () => {
        $('#bsCancel').onclick = openSeatManageSheet;
        if ($('#bsGoRedeem')) $('#bsGoRedeem').onclick = openRedeemSheet;
        if ($('#bsGoRecharge')) $('#bsGoRecharge').onclick = openRechargeSheet;
        $('#bsConfirm').onclick = async () => {
          const btn = $('#bsConfirm');
          btn.disabled = true; btn.textContent = '开通中…';
          try {
            const r = await api('/api/action/purchaseLiveSeat', 'POST', { count: 1 });
            if (r && r.item) STATE.activeSeatId = r.item.id;
            toast((r && r.msg) || '已新增并永久激活直播位');
            await reloadDB();
            openSeatManageSheet();
          } catch (e) {
            toast(e.message);
            btn.disabled = false; btn.textContent = '确认添加';
          }
        };
      }
    );
  }

  function openSeatManageSheet() {
    const seats = STATE.db.liveSeats || [];
    const price = seatPriceH5();
    openSheet(
      '直播位管理',
      `
        <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
          <button class="card-more" id="smSeatCardBtn">${IC.card} 位卡兑换</button>
        </div>
        ${seats.length ? seats.map((s) => {
          const ok = s.status === '已激活';
          const isPresetFree = s.status === '空闲' && (s.origin || '') === 'preset';
          return `
            <div class="seat-row-card">
              <div>
                <div style="display:flex;align-items:center;gap:7px">
                  <b style="font-size:15.5px;color:var(--ink)">${esc(s.name)}</b>
                  <span class="pill ${ok || isPresetFree ? 'ok' : 'warn'}">${esc(isPresetFree ? '试用已开通' : (s.status || '待激活'))}</span>
                </div>
                <div style="font-size:12.5px;color:var(--ink-3);margin-top:5px">
                  ${esc(seatMetaText(s))}
                </div>
              </div>
              ${!ok ? `<button class="m-btn sm ok-btn" data-act-seat="${esc(s.id)}">立即激活</button>` : '<span style="font-size:12px;color:#059669;font-weight:600">✓ 已激活</span>'}
            </div>
          `;
        }).join('') : '<div class="empty-state">暂无直播位</div>'}
        <button class="dashed-add-btn" id="smAddSeatBtn" style="margin-top:6px">+ 添加直播位</button>
        <div class="seat-price-note">新增直播位消耗 ${price} 算力，一次性永久激活</div>
      `,
      `<button class="m-btn block" id="smClose">完成</button>`,
      (body) => {
        $('#smClose').onclick = closeSheet;
        $('#smSeatCardBtn').onclick = openSeatCardsSheet;
        $('#smAddSeatBtn').onclick = openBuySeatConfirmSheet;
        $$('[data-act-seat]', body).forEach((b) => {
          b.onclick = async () => {
            try {
              const r = await api('/api/action/activateSeat', 'POST', { id: b.dataset.actSeat });
              toast((r && r.msg) || '直播位已激活');
              await reloadDB();
              openSeatManageSheet();
            } catch (e) { toast(e.message); }
          };
        });
      }
    );
  }

  /** 首页折叠的二级工具抽屉：保留全部专业入口，首屏只露最核心 3 动作 */
  function openMoreToolsSheet() {
    openSheet(
      '全部直播工具',
      `
        <div class="core-cards" style="margin:0 0 12px;padding:0">
          <button class="core-card wide" data-core="paste-link">
            <span class="cc-icon cc-purple">${IC.link}</span>
            <span><b>贴直播间链接 · 接弹幕</b><small>抖音填链接采集（待真机实测）· B站贴链接 · 快手电脑伴侣</small></span>
          </button>
          <button class="core-card" data-core="rewrite">
            <span class="cc-icon cc-green">${IC.pencil}</span>
            <span><b>导入话术·合规重写</b><small>选平台，粘贴或导入 TXT 后重新改写</small></span>
          </button>
          <button class="core-card" data-core="live-hub">
            <span class="cc-icon cc-live">${IC.radio}</span>
            <span><b>云播控台</b><small>提词、插播、弹幕互动</small></span>
          </button>
        </div>
        <div class="kingkong-grid" style="margin:0;padding:0">
          <button class="kk-item" data-kk="new-task">
            <span class="kk-icon kk-c1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg></span>
            <span>新建开播</span>
          </button>
          <button class="kk-item" data-kk="products">
            <span class="kk-icon kk-c2">${IC.package}</span>
            <span>商品素材</span>
          </button>
          <button class="kk-item" data-kk="fragments">
            <span class="kk-icon kk-c3">${IC.music}</span>
            <span>碎音频</span>
          </button>
          <button class="kk-item" data-kk="audit-script">
            <span class="kk-icon kk-c4"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg></span>
            <span>合规自检</span>
          </button>
          <button class="kk-item" data-kk="keywords">
            <span class="kk-icon kk-c5"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>
            <span>弹幕规则</span>
          </button>
          <button class="kk-item" data-kk="greetings">
            <span class="kk-icon kk-c1">${IC.megaphone}</span>
            <span>互动欢迎语</span>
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
        ${setupCardHTML() ? `<div style="margin-top:12px">${setupCardHTML()}</div>` : ''}
      `,
      `<button class="m-btn block" id="mtClose">关闭</button>`,
      (body) => {
        $('#mtClose').onclick = closeSheet;
        $$('[data-core]', body).forEach((b) => {
          b.onclick = () => {
            const k = b.dataset.core;
            closeSheet();
            if (k === 'paste-link') openPasteLinkFlow();
            else if (k === 'rewrite') { openRewriteSheet(); }
            else if (k === 'live-hub') switchTab('live');
          };
        });
        $$('[data-kk]', body).forEach((b) => {
          b.onclick = () => {
            const k = b.dataset.kk;
            closeSheet();
            if (k === 'new-task') openTaskEditorSheet(null);
            else if (k === 'products') switchTab('studio', 'products');
            else if (k === 'fragments') switchTab('studio', 'fragments');
            else if (k === 'greetings') switchTab('studio', 'greetings');
            else if (k === 'audit-script') openAuditScriptSheet();
            else if (k === 'keywords') switchTab('studio', 'keywords');
            else if (k === 'live-rules') openLiveRulesSheet();
            else if (k === 'redeem') openRedeemSheet();
            else if (k === 'caps') openPlatformCapsSheet();
          };
        });
        $$('[data-setup]', body).forEach((b) => {
          b.onclick = () => {
            closeSheet();
            if (b.dataset.setup === 'pc') toast('请在 PC 管理端「系统与管理」中查看');
            else switchTab(b.dataset.setup);
          };
        });
        const sh = $('#setupHideBtn');
        if (sh) sh.onclick = () => { try { localStorage.setItem('h5_setup_hide', '1'); } catch (e) {} closeSheet(); };
      }
    );
  }

  /**
   * v2.6 P2-4：悬浮球入口判断 —— 仅 Android 原生壳可用。
   * 旧逻辑用 inShell（iOS 也算壳）会在 iOS 上露出打不开的入口；浏览器环境不承诺该能力。
   */
  function floatingBallAvailable() {
    try {
      if (window.ZX_SHELL && typeof window.ZX_SHELL.supportsFloatingBall === 'function') return !!window.ZX_SHELL.supportsFloatingBall();
      return !!(window.ZX_SHELL && window.ZX_SHELL.ENV && window.ZX_SHELL.ENV.android);
    } catch (e) { return false; }
  }

  function renderHomeTab() {
    const vp = $('#viewport');
    const ctx = STATE.ctx || {};
    const bal = ctx.balances || {};
    const tenant = ctx.tenant || {};
    const user = ctx.user || {};
    const tasks = STATE.db.liveTasks || [];
    const seats = STATE.db.liveSeats || [];
    const notices = STATE.db.notices || [];
    const unread = notices.some((n) => !n.read);
    const activeSeats = seats.filter((s) => s.status === '已激活').length;
    const liveCount = tasks.filter((t) => t.status === '直播中').length;
    const isImpersonating = !!(user && user.impersonate);
    const userInitial = (user.name || user.username || tenant.name || '智').slice(0, 1);

    vp.innerHTML = `
      <div class="greet-head">
        <div>
          <div class="greet-title">${cnGreeting()} 👋</div>
          <div class="greet-sub">${cnTodayLabel()} · ${esc((STATE.db.settings && STATE.db.settings.platformName) || tenant.name || '智讯云播')}</div>
        </div>
        <div class="greet-actions">
          <button class="circle-icon-btn" id="btnNotices" title="系统通知" aria-label="系统通知">
            ${unread ? '<i class="dot-unread"></i>' : ''}
            ${IC.bell}
          </button>
          <button class="avatar-circle" id="btnHomeAvatar" title="个人中心">${esc(userInitial)}</button>
        </div>
      </div>

      ${isImpersonating ? `
        <div class="card" style="margin:0 14px 10px;background:rgba(245,158,11,0.14);border-color:rgba(245,158,11,0.35);display:flex;align-items:center;justify-content:space-between;padding:10px 12px">
          <span style="font-size:12px;color:#b45309">当前代运维租户：<b>${esc(tenant.name)}</b></span>
          <button class="m-btn sm" id="btnExitImp">返回超管台</button>
        </div>
      ` : ''}

      ${tenant.expired ? `
        <div class="card" style="margin:0 14px 10px;background:rgba(220,38,38,0.08);border-color:rgba(220,38,38,0.35);padding:12px">
          <div style="font-size:14px;font-weight:700;color:#b91c1c">账号已到期，开播已暂停</div>
          <div style="font-size:12.5px;color:var(--ink-2);line-height:1.7;margin-top:4px">你可以继续登录查看数据。兑换卡密或联系平台开通后即可恢复开播，不用重新注册。</div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button class="m-btn primary" id="expiredRedeemBtn" style="flex:1">输入兑换码</button>
            <button class="m-btn" id="expiredContactBtn" style="flex:1">联系开通</button>
          </div>
        </div>
      ` : ''}

      ${ctx.isPlatform ? `<div style="margin:0 2px">${buildPlatformBannerHTML()}</div>` : ''}

      ${ctx.isPlatform ? '' : balanceBarHTML()}

      <!-- 极简 3 栏核心资产卡（点任意项下钻明细/管理） -->
      <div class="stat-trio">
        <div class="stat-trio-item" data-ledger-type="算力" role="button" tabindex="0">
          <span class="stat-trio-label">算力余额</span>
          <div class="stat-trio-val amber">${Number(bal['算力'] || 0)}</div>
          <span class="stat-trio-link">明细 ›</span>
        </div>
        <div class="stat-trio-item" id="heroDetailBtn" role="button" tabindex="0">
          <span class="stat-trio-label">直播时长</span>
          <div class="stat-trio-val">${Number(bal['直播时长'] || 0).toFixed(1)}<small>h</small></div>
          <span class="stat-trio-link">明细 ›</span>
        </div>
        <div class="stat-trio-item" id="homeSeatStatBtn" role="button" tabindex="0">
          <span class="stat-trio-label">激活直播位</span>
          <div class="stat-trio-val">${activeSeats}<small>个</small></div>
          <span class="stat-trio-link">管理 ›</span>
        </div>
      </div>

      <!-- 主 CTA 大卡：AI 直播工作台（保留 .hero-banner 与 OEM heroImageUrl 水印融合） -->
      <div class="hero-banner slim-hero">
        <img class="hero-banner-img" src="${esc(heroImageUrl())}" alt="">
        <svg class="slim-hero-cam" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="6" y="16" width="34" height="32" rx="8"/>
          <path d="M40 27l16-9v28l-16-9z"/>
        </svg>
        <div class="slim-hero-body">
          ${liveCount > 0 ? `<div class="slim-hero-live-tag">● ${liveCount} 场直播中</div>` : ''}
          <div class="slim-hero-title">AI 直播工作台</div>
          <div class="slim-hero-sub">切换直播位 · 配置任务 · 一键开播${floatingBallAvailable() ? '<br>切后台可用悬浮球实时监控' : ''}</div>
          <button class="slim-hero-cta" id="heroGoLiveBtn">${liveCount > 0 ? '进入直播间 ›' : '去开播 ›'}</button>
        </div>
      </div>

      <!-- 创作工具（仅 2 张高频大卡，一屏装完零压迫感） -->
      <div class="sec-bar">
        <div class="sec-bar-left">
          <span class="sec-bar-title">创作工具</span>
          <span class="sec-bar-sub">话术与音色</span>
        </div>
        <button class="sec-bar-link" id="homeVoiceLibLink">音色库 ›</button>
      </div>
      <div class="tool-duo">
        <button class="tool-duo-card" data-core="ai-script">
          <span class="tool-duo-ico blue">${IC.fileText}</span>
          <b>AI话术生成</b>
          <small>选类型一键出稿</small>
        </button>
        <button class="tool-duo-card" data-core="voice-clone">
          <span class="tool-duo-ico mint">${IC.mic}</span>
          <b>声音克隆</b>
          <small>复刻专属音色</small>
        </button>
      </div>

      <div class="home-foot-bar">
        <div class="home-foot-hint">与桌面端数据实时互通 · 支持快速配置与开播</div>
        <button class="home-more-pill" id="btnMoreTools">展开全部工具（弹幕 / 改写 / 商品 / 合规） ›</button>
      </div>
    `;

    $('#btnNotices').onclick = openNoticesSheet;
    $('#btnHomeAvatar').onclick = () => switchTab('mine');
    $('#heroGoLiveBtn').onclick = () => switchTab('live');
    bindBalanceBar(vp);
    $('#heroDetailBtn').onclick = openWalletOverviewSheet;
    $('#homeSeatStatBtn').onclick = openSeatManageSheet;
    $('#homeVoiceLibLink').onclick = () => { STATE.voiceView = 'library'; switchTab('studio', 'voices'); };
    $('#btnMoreTools').onclick = openMoreToolsSheet;

    $$('[data-ledger-type]', vp).forEach((el) => {
      el.onclick = () => openBalanceDetail(el.dataset.ledgerType);
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBalanceDetail(el.dataset.ledgerType); } };
    });

    const btnExitImp = $('#btnExitImp');
    if (btnExitImp) btnExitImp.onclick = exitImpersonate;
    const expiredRedeemBtn = $('#expiredRedeemBtn');
    if (expiredRedeemBtn) expiredRedeemBtn.onclick = openRedeemSheet;
    const expiredContactBtn = $('#expiredContactBtn');
    if (expiredContactBtn) expiredContactBtn.onclick = openRechargeSheet;

    $$('[data-enter-tenant]', vp).forEach((b) => {
      b.onclick = () => enterTenantAsAdmin(b.dataset.enterTenant, b.dataset.tname);
    });
    const newTenantBtn = $('#btnNewTenantSheet');
    if (newTenantBtn) newTenantBtn.onclick = openCreateTenantSheet;

    $$('[data-core]', vp).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.core;
        if (k === 'ai-script') openAiScriptSheet();
        else if (k === 'voice-clone') { STATE.voiceView = 'clone'; switchTab('studio', 'voices'); }
      };
    });
  }

  function buildPlatformBannerHTML() {
    const list = STATE.platformTenants || [];
    return `
      <div class="card" style="border-color:rgba(245,158,11,0.35);background:var(--grad-gold)">
        <div class="card-head">
          <span class="card-title">${IC.building} 平台超管 · 企业租户 (${list.length})</span>
          <button class="card-more" id="btnNewTenantSheet" style="color:var(--warn)">+ 开通企业</button>
        </div>
        ${list.map((t) => `
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid var(--line)">
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--ink)">${esc(t.name)}</div>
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
    const seat = activeSeat();
    const seatTasks = seat ? tasksForSeat(seat) : tasks;
    const t = activeTask();
    const isLive = !!(t && t.status === '直播中');

    // 若当前任务处于「直播中」且 WS 尚未连接，自动接入云播控
    if (t && t.status === '直播中' && !LIVE_WS.connected && LIVE_WS.stopped) {
      setTimeout(() => connectWs(t.id), 60);
    }

    vp.innerHTML = `
      <div class="app-header" style="padding:12px 14px 8px">
        <div class="app-header-title" style="font-size:20px;font-weight:800">AI 直播</div>
        <div style="display:flex;align-items:center;gap:6px">
          <button class="seat-switch-btn" id="btnSwitchSeat">${IC.swap} 切换直播位</button>
          <button class="circle-icon-btn" id="btnToggleSound" title="语音出声开关" aria-label="语音出声开关">
            ${STATE.soundEnabled ? IC.volume : IC.volumeX}
          </button>
        </div>
      </div>

      <!-- 直播位顶层容器：一机位下挂多任务，减少选择焦虑 -->
      <div class="seat-shell">
        <div class="seat-shell-head">
          <div>
            <div class="seat-shell-title">
              <span>${esc(seat ? seat.name : '默认直播位')}</span>
              <span class="pill ${isLive ? 'live' : 'muted'}">${isLive ? '直播中' : '未开播'}</span>
            </div>
            <div class="seat-shell-meta">
              ${seat ? (`状态：${esc(seat.status || '已激活')} · ${esc(seatMetaText(seat))}`) : '点右上角管理或新增直播位'}
            </div>
          </div>
          <button class="card-more" id="btnLiveSeatManage">管理 ›</button>
        </div>
        <div class="seat-shell-body">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:12.5px;color:var(--ink-2)">
            <span>${IC.list} 该直播位下的任务 · <b>${seatTasks.length}</b> 个</span>
            ${tasks.length !== seatTasks.length ? `<span style="font-size:11.5px;color:var(--ink-3)">全部 ${tasks.length} 个</span>` : ''}
          </div>
          <div class="task-picker-bar" style="margin:0;padding:0">
            <select class="task-select" id="liveTaskSelect">
              ${tasks.length
                ? tasks.map((x) => `<option value="${esc(x.id)}" ${t && x.id === t.id ? 'selected' : ''}>${esc(x.name)}（${esc(x.platform)} · ${esc(x.status)}）</option>`).join('')
                : '<option value="">暂无任务，点下方新增</option>'}
            </select>
            ${t ? `<button class="m-btn sm" id="btnEditTaskCfg">${IC.gear} 配置</button>` : ''}
            <button class="m-btn sm primary" id="btnCreateTask">+ 新增</button>
          </div>
        </div>
      </div>

      <!-- 贴直播间链接接弹幕：开播链路必经一步，常驻显眼入口（无任务时点按自动建任务） -->
      <div id="pasteLinkEntry" role="button" style="display:flex;align-items:center;gap:10px;margin:0 12px 6px;padding:11px 14px;border-radius:14px;background:linear-gradient(135deg,rgba(109,40,217,0.35),rgba(20, 184, 166,0.18));border:1px solid rgba(167,139,250,0.45);cursor:pointer;min-height:44px">
        <div style="flex:1;min-width:0">
          <div style="font-size:14.5px;font-weight:700;color:#fff">${IC.link} 贴直播间链接 · 接弹幕</div>
          <div id="pasteLinkSub" style="font-size:12px;color:var(--ink-2);margin-top:2px;line-height:1.45">抖音填链接采集（待真机实测，以已采条数为准）· B站贴链接 · 快手需电脑伴侣</div>
        </div>
        <span class="pill muted" id="pasteLinkState" style="flex-shrink:0">未连接</span>
      </div>

      <div id="liveDynamicZone">
        ${buildLiveDynamicHTML()}
      </div>
    `;

    $('#btnSwitchSeat').onclick = openSwitchSeatSheet;
    $('#btnLiveSeatManage').onclick = openSeatManageSheet;
    $('#btnToggleSound').onclick = () => {
      STATE.soundEnabled = !STATE.soundEnabled;
      if (!STATE.soundEnabled && 'speechSynthesis' in window) {
        try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      }
      toast(STATE.soundEnabled ? '已开启语音出声' : '已切换静音字幕模式');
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
        if (activeTask()?.id !== t.id) return;
        BARRAGE_STATUS.taskId = t.id;
        BARRAGE_STATUS.connected = !!(st && st.active && st.active.taskId === t.id && st.active.connected === true);
        BARRAGE_STATUS.checkedAt = Date.now();
        const el = $('#pasteLinkState');
        const sub = $('#pasteLinkSub');
        if (!el || !st || !st.active) return;
        el.textContent = st.active.connected ? '采集中' : '待连通';
        el.className = st.active.connected ? 'pill ok' : 'pill warn';
        if (sub) sub.textContent = `${st.active.connected ? '已连接' : '等待连接'} ${st.active.platformName} · 已采 ${st.active.stats ? st.active.stats.total : 0} 条弹幕，点这里可换链接或停止`;
      }).catch(() => {});
    }

    bindLiveDynamicEvents();
  }

  /* 智讯独立交互：展示配置预检；最终开播权限仍由服务端裁决。 */
  const BARRAGE_STATUS = { taskId: '', connected: false, checkedAt: 0 };

  async function refreshBarrageReadiness(task) {
    if (!task) return;
    const id = task.id;
    BARRAGE_STATUS.taskId = id;
    BARRAGE_STATUS.connected = false;
    BARRAGE_STATUS.checkedAt = 0;
    try {
      const status = await api('/api/barrage/status?taskId=' + encodeURIComponent(id));
      if (BARRAGE_STATUS.taskId !== id) return;
      BARRAGE_STATUS.connected = !!(status && status.active && status.active.taskId === id && status.active.connected === true);
      BARRAGE_STATUS.checkedAt = Date.now();
    } catch (e) { /* 网络异常按未验证处理，不能假装已连通 */ }
    if (STATE.tab === 'live' && activeTask()?.id === id) refreshLiveDomOnly();
  }

  function liveReadiness(task) {
    // 按任务所属直播位判断，不按当前选中位：多位商家选中别的位时不能误拦/误放。
    // 任务未绑位（历史数据）归默认激活位，与 tasksForSeat 的归属口径一致。
    const seats = STATE.db.liveSeats || [];
    const seat = (task && task.seatId)
      ? (seats.find((s) => s.id === task.seatId || s.name === task.seatId) || null)
      : (seats.find((s) => s.status === '已激活') || seats[0] || null);
    const balance = Number(STATE.ctx?.balances?.['直播时长'] || 0);
    const voice = (STATE.db.voiceClones || []).find(v => v.id === task?.voice?.anchor);
    const hasText = (task?.stream || []).some(x => String(x?.text || '').trim());
    const checks = [
      { name: '直播位', ok: !!seat && seat.status === '已激活', hard: true, detail: seat ? (seat.status === '已激活' ? ('任务所属直播位「' + seat.name + '」已激活') : ('任务所属直播位「' + seat.name + '」未激活，请先激活或把任务改绑到已激活的直播位')) : (task && task.seatId ? '任务绑定的直播位不存在，请在任务配置里改绑' : '请先激活直播位'), action: 'seat' },
      { name: '口播内容', ok: hasText, hard: true, detail: hasText ? ((task.stream || []).length + ' 段话术已配置') : '未检测到非空口播段；请检查任务配置', action: 'task' },
      { name: '声音路径', ok: !!voice && voice.status !== '训练中', hard: false, detail: voice ? (voice.status === '训练中' ? '音色训练中，暂用默认声音' : voice.name) : '未选专属音色，将使用默认声音', action: 'voice' },
      { name: '直播时长', ok: balance > 0, hard: true, detail: balance > 0 ? ('剩余 ' + balance.toFixed(1) + ' 小时') : '时长不足，请充值或兑换', action: 'wallet' },
      { name: '弹幕连接', ok: BARRAGE_STATUS.taskId === task?.id && BARRAGE_STATUS.connected && Date.now() - BARRAGE_STATUS.checkedAt < 15000, hard: false, detail: BARRAGE_STATUS.taskId === task?.id && BARRAGE_STATUS.connected && Date.now() - BARRAGE_STATUS.checkedAt < 15000 ? '采集器报告已连接（15 秒内）' : '尚未确认采集器连通；不影响纯语音开播', action: 'link' },
    ];
    return { checks, ready: checks.filter(x => x.hard).every(x => x.ok) };
  }

  function liveHealth(task) {
    if (task?.status === '已暂停' || (LIVE_WS.taskId === task?.id && LIVE_WS.paused)) return { level: 'warn', title: '已暂停', detail: '暂停期间不计费；点击继续恢复播报' };
    if (task?.status !== '直播中') return { level: 'idle', title: '待开播', detail: '完成准备检查后可启动播报' };
    if (!LIVE_WS.connected || LIVE_WS.taskId !== task?.id) return { level: 'bad', title: '连接恢复中', detail: '播控链路未连接；若持续异常请检查网络并重新进入任务' };
    if (LIVE_WS.stat.errors > 0 || LIVE_WS.stat.unverified > 0) return { level: 'warn', title: '需要关注', detail: '播放异常 ' + LIVE_WS.stat.errors + ' 次，未验证播完 ' + LIVE_WS.stat.unverified + ' 条；请确认设备实际出声' };
    return LIVE_WS.playing
      ? { level: 'ok', title: '正在播报', detail: '云播控在线 · 当前音频正在播放' }
      : { level: 'warn', title: '等待音频', detail: '云播控在线，但当前未播放；可能处于段末等待或音频加载' };
  }

  function buildLiveAssuranceHTML(task) {
    const h = liveHealth(task);
    const p = liveReadiness(task);
    return `<section class="zx-assurance" aria-label="开播状态与准备检查">
      <div class="zx-assurance-head"><span class="zx-eyebrow">智讯 · 直播保障</span><span class="zx-health zx-health-${h.level}">${esc(h.title)}</span></div>
      <p class="zx-health-detail">${esc(h.detail)}</p>
      ${task.status === '直播中' || task.status === '已暂停' ? `<div class="zx-live-stats"><span>已播 <b>${LIVE_WS.stat.played}</b> 条</span><span>回复 <b>${LIVE_WS.stat.replies}</b> 次</span><span>异常 <b>${LIVE_WS.stat.errors}</b> 次</span><span>未验 <b>${LIVE_WS.stat.unverified}</b> 条</span></div>` : `<button class="zx-ready-entry" id="btnOpenReadiness" type="button"><span>开播准备检查</span><strong>${p.ready ? '可尝试纯语音开播' : '必要项待确认'} ›</strong></button>`}
    </section>`;
  }

  function openLiveReadiness(task) {
    openLiveReadinessView(task);
    refreshBarrageReadiness(task).then(() => {
      if (activeTask()?.id === task.id && $('#sheetTitle')?.textContent === '智讯 · 开播准备' && !$('#sheetMask')?.classList.contains('hidden')) openLiveReadinessView(task);
    });
  }

  function tryLiveOutput() {
    if (!STATE.soundEnabled) { toast('当前为静音字幕模式，请先开启右上角语音开关'); return; }
    if (!('speechSynthesis' in window)) { toast('本设备没有浏览器试音能力；请在开播后检查实际音频'); return; }
    try {
      speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance('试音成功，请检查设备音量和输出设备。');
      utterance.lang = 'zh-CN';
      utterance.onerror = () => toast('试音失败，请检查系统语音与音量；这不代表云端音频可用');
      speechSynthesis.speak(utterance);
      toast('正在本机试音；这不代表云端音频或平台授权已验证');
    } catch (e) { toast('本机试音失败：' + e.message); }
  }

  function openLiveReadinessView(task) {
    const p = liveReadiness(task);
    openSheet('智讯 · 开播准备', `<div class="zx-ready-intro">${p.ready ? '必要项已就绪；弹幕和专属音色为可选增强。' : '必要项待确认，建议先处理；最终以服务端校验为准。'}<br><small>仅检查配置；本机试音不能验证云端 TTS、弹幕及平台授权。</small></div>
      <div class="zx-ready-list">${p.checks.map(c => `<button class="zx-ready-row" type="button" data-ready-action="${c.action}"><span class="zx-ready-dot ${c.ok ? 'done' : c.hard ? 'blocked' : 'optional'}">${c.ok ? '✓' : c.hard ? '!' : '·'}</span><span><b>${esc(c.name)} · ${c.hard ? '开播必要' : '可选增强'}</b><small>${esc(c.detail)}</small></span><em>处理 ›</em></button>`).join('')}</div>`, `<button class="m-btn block" id="zxTrySound" type="button">先试音（本机语音）</button><button class="m-btn primary block" id="zxReadyStart" type="button" ${p.ready ? '' : 'disabled'}>${p.ready ? '确认并尝试开播' : '请先处理上方必要项'}</button>`, (body, foot) => {
      body.querySelectorAll('[data-ready-action]').forEach(el => el.onclick = () => {
        const a = el.dataset.readyAction;
        closeSheet();
        if (a === 'task') openTaskEditorSheet(task);
        else if (a === 'seat') openSeatManageSheet();
        else if (a === 'voice') switchTab('studio', 'voices');
        else if (a === 'wallet') openWalletOverviewSheet();
        else if (a === 'link') openBarrageConnectSheet(task);
      });
      foot.querySelector('#zxTrySound').onclick = tryLiveOutput;
      foot.querySelector('#zxReadyStart').onclick = () => { if (!liveReadiness(task).ready) return; closeSheet(); startLiveAfterReadiness(task); };
    });
  }

  async function startLiveAfterReadiness(task) {
    try {
      const result = await api('/api/action/startLiveTask', 'POST', { id: task.id });
      task.status = '直播中';
      LIVE_WS.stat = { played: 0, bullets: 0, replies: 0, errors: 0, unverified: 0, skipped: 0 };
      toast(result.msg || '已开播，正在接入云播控指令流');
      enterLiveShell(task);
      connectWs(task.id);
      await reloadDB(true);
      syncChromeStatus();
      refreshLiveDomOnly();
    } catch (e) { toast(e.message); }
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

    const isExampleTask = t.origin === 'preset' || /^示例/.test(String(t.name || ''));
    return `
      ${isExampleTask ? `<div class="card" style="margin:0 12px 8px;background:rgba(245,158,11,0.14);border-color:rgba(245,158,11,0.4);padding:10px 12px;font-size:12.5px;line-height:1.6;color:var(--ink-2)"><b>这是示例任务。</b>话术、商品和直播间链接都是示例，开播前请替换成你自己的商品、话术与真实直播间链接，不要直接照示例对外播。</div>` : ''}
      ${buildLiveAssuranceHTML(t)}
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
              <b style="color:var(--ink)">${esc(anchorVoice ? anchorVoice.name : '默认女声')}</b>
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
              <span style="font-size:12.5px;color:var(--cut-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${IC.bag} 讲解：<b>${esc(actP ? actP.name : '未关联')}</b></span>
              <button class="m-btn sm" id="btnSwitchProd" type="button" style="flex-shrink:0">${IC.refresh} 切下一品</button>
            </div>
          `;
        })()}

        <!-- 四键播控矩阵 -->
        <div class="transport-grid">
          ${!isLive && !isPaused
            ? `<button class="m-btn live-btn" id="btnStartLive">▶ 立即开播</button>`
            : `<button class="m-btn danger" id="btnStopLive">关播结算</button>`}
          <button class="m-btn" id="btnPauseResume" ${!isLive && !isPaused ? 'disabled' : ''}>
            ${isPaused ? '▶ 继续' : '暂停'}
          </button>
          <button class="m-btn" id="btnSkipNext" ${!isLive ? 'disabled' : ''}>${LIVE_WS.connected ? '跳过当前条' : '播下一话术段'}</button>
          <button class="m-btn" id="btnForceInsert" ${!isLive ? 'disabled' : ''}>${IC.megaphone} 插话</button>
        </div>

        <div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--bg-2);border:1px solid var(--line)">
          <div style="display:flex;align-items:center;gap:8px">
            <div style="flex:1;min-width:0">
              <div id="h5DuckBadge" style="font-size:12.5px;color:${LIVE_WS.duckDucked ? 'var(--danger-ink)' : 'var(--ink-2)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${LIVE_WS.duckEnabled ? (LIVE_WS.duckDucked ? '检测到真人说话 · AI 已自动压低' : '真人避让监听中') : '真人插话自动压低 AI（未开启）'}
              </div>
              <div id="h5DuckDb" style="font-family:monospace;font-size:12px;color:var(--ink-2);margin-top:2px">${LIVE_WS.duckEnabled ? '-- dB' : '未监听'}</div>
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

        <div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:var(--bg-2);border:1px solid var(--line)">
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
            <div style="padding:8px;border-radius:8px;background:var(--bg-2);color:var(--ink);margin-bottom:6px;font-size:12px">
              <div><b>${esc(pr.nickname || '观众')}</b>：${esc(pr.content || '')}</div>
              <div style="color:var(--ok-ink);margin:4px 0">${esc(pr.text || pr.reply || '')}</div>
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
          <button class="card-more" id="btnBarrageConnect" type="button">${IC.radio} 接弹幕（按平台）</button>
        </div>

        <div style="font-size:12px;color:var(--ink-3);margin:2px 0 8px">以下为<b>模拟测试</b>：未开播时只在页面内演示，不开播、不计费、不对外播报。</div>
        <div class="quick-chips">
          <button class="chip-btn" data-qsim="welcome">模拟·欢迎进场</button>
          <button class="chip-btn" data-qsim="follow">模拟·感谢关注</button>
          <button class="chip-btn" data-qsim="thumb">模拟·点赞感谢</button>
          <button class="chip-btn" data-qsim="price">模拟·问价格</button>
          <button class="chip-btn" data-qsim="slow">模拟·慢回复</button>
        </div>

        <div class="feed-list" id="liveFeedList">
          ${STATE.feed.length
            ? STATE.feed.slice(0, 25).map((f) => `
                <div class="feed-item ${esc(f.cls)}">
                  <span style="color:var(--ink-2);font-size:12px;margin-right:4px">${esc(f.ts)}</span>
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
          <div style="padding:8px 10px;border-radius:10px;background:var(--bg-2);border:1px solid var(--line);margin-bottom:6px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
            <div style="min-width:0">
              <div style="font-size:12px;font-weight:600;color:var(--ink)">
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

    const readyBtn = $('#btnOpenReadiness');
    if (readyBtn) readyBtn.onclick = () => openLiveReadiness(t);
    const startBtn = $('#btnStartLive');
    if (startBtn) startBtn.onclick = () => openLiveReadiness(t);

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
          toast('已跳过当前播报；下一条加载中');
        } else {
          try {
            await api('/api/action/gotoSegment', 'POST', { id: t.id, mode: 'next' });
            toast('已请求播下一话术段（非当前音频的下一句）');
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
            if (dbEl) dbEl.textContent = lv.active ? (lv.silent ? '未收到声音' : (lv.db + ' dB')) : '未监听';
          },
          onError: (e) => { toast(micErrText(e)); },
          onState: (st) => {
            LIVE_WS.duckEnabled = !!st.enabled;
            LIVE_WS.duckDucked = !!st.ducked;
            const bd = $('#h5DuckBadge');
            const bt = $('#btnToggleDuck');
            if (bd) {
              bd.style.color = st.ducked ? 'var(--danger-ink)' : 'var(--ink-2)';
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
          } catch (e) { toast(micErrText(e)); }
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
      // 模拟按钮绝不自动真开播：未开播只做页面内演示，不计费、不对外播报
      const demoLabels = { welcome: '进入了直播间（模拟）', follow: '关注了主播（模拟）', thumb: '点亮了爱心 ×10（模拟）', price: '主播这个价格怎么算？（模拟）', slow: '零基础团队怎么配主播和助播？（模拟）' };
      addFeed('模拟观众', demoLabels[kind] || '互动事件（模拟）', 'bullet');
      toast('模拟演示：未开播、未计费。开播后点模拟才会触发真实回复');
      return;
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
      `<button class="m-btn block" id="insCancel">取消</button><button class="m-btn primary block" id="insOk">立即插播（需已开播）</button>`,
      () => {
        $('#insCancel').onclick = closeSheet;
        $('#insOk').onclick = async () => {
          const text = $('#insText').value.trim();
          if (!text) { toast('请输入插播内容'); return; }
          try {
            if (!LIVE_WS.connected) {
              toast('尚未开播：插播不会自动开播，请先点「立即开播」');
              return;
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
      '接弹幕（按平台如实接入）',
      `
        <div style="font-size:12px;color:var(--ink-2);line-height:1.6;margin-bottom:10px">
          <b>抖音</b>：填直播间链接采集，新版待真机实测，以下方「已采条数」为准；<b>B站</b>：贴直播间链接采集；<b>快手</b>：需电脑伴侣模式。其它平台需浏览器伴侣/扩展。未显示已采到弹幕前，不算接通。
        </div>
        <div class="form-field">
          <label>直播间分享链接 / 口令 / 房间号</label>
          <textarea class="form-textarea" id="h5BarUrl" rows="2" placeholder="例如：https://live.bilibili.com/21452505 或 复制抖音分享口令"></textarea>
        </div>
        <div class="form-field">
          <label>采集模式</label>
          <select class="form-select" id="h5BarMode">
            <option value="auto">自动匹配（推荐）</option>
            <option value="native-ws">B站贴链接采集</option>
            <option value="sign-wss">抖音填链接采集（待真机实测）</option>
            <option value="companion">快手/其它：电脑伴侣脚本</option>
          </select>
        </div>
        <div id="h5BarInfo" style="display:none;padding:10px;border-radius:10px;background:rgba(255,255,255,0.05);font-size:12px;line-height:1.6"></div>
      `,
      `<button class="m-btn" id="h5BarStop">停止采集</button><button class="m-btn primary block" id="h5BarStart">开始采集</button>`,
      async () => {
        const box = $('#h5BarInfo');
        // 壳内直连状态：Android 壳用自己的隐藏 WebView 采集，不装扩展
        if (window.ZX_SHELL && typeof window.ZX_SHELL.supportsNativeBarrage === 'function'
          && window.ZX_SHELL.supportsNativeBarrage()) {
          window.ZX_SHELL.onBarrageState((s) => {
            const el = $('#h5BarInfo');
            if (!el) return;
            const label = {
              loading: '正在打开直播间…', connecting: '正在建立弹幕连接…', waiting: '等待弹幕连接…',
              connected: '弹幕已连接',
              running: '采集运行中', reconnecting: '断线重连中', disconnected: '连接已断开',
              error: '采集异常', stopped: '已停止',
            }[s.state] || s.state;
            el.style.display = 'block';
            el.innerHTML = `壳内直连 · <b>${esc(label)}</b><br>已收帧 <b>${Number(s.frames) || 0}</b>`
              + ` · 事件 <b>${Number(s.events) || 0}</b> · 已上报 <b>${Number(s.sent) || 0}</b>`
              + (s.lastError ? `<br><span style="color:#fca5a5">${esc(s.lastError)}</span>` : '');
          });
        }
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
            if (window.ZX_SHELL && typeof window.ZX_SHELL.stopBarrage === 'function') {
              try { window.ZX_SHELL.stopBarrage(); } catch (e) { /* 旧壳无此接口 */ }
            }
            await api('/api/barrage/stop', 'POST', { taskId: task.id });
            toast('已停止弹幕采集');
            closeSheet();
          } catch (e) { toast(e.message); }
        };
        $('#h5BarStart').onclick = async () => {
          const shareUrl = $('#h5BarUrl').value.trim();
          if (!shareUrl) { toast('请先粘贴直播间链接或分享口令，空链接不能开始采集'); return; }
          const mode = $('#h5BarMode').value;
          const nativeShell = window.ZX_SHELL && typeof window.ZX_SHELL.supportsNativeBarrage === 'function'
            && window.ZX_SHELL.supportsNativeBarrage();
          // 壳内签名通道：签名脚本由服务端下发、壳内执行，不需要服务端配签名服务，
          // 所以服务端会话先用 companion 占位，真正的连接在壳内完成。
          const wantSign = mode === 'sign-wss' && nativeShell;
          const reqMode = wantSign ? 'companion' : mode;
          try {
            const r = await api('/api/barrage/start', 'POST', { taskId: task.id, shareUrl, mode: reqMode });
            box.style.display = 'block';
            box.innerHTML = `已启动：<b>${esc(r.platformName)}</b>（<code>${esc(r.mode)}</code> · 状态 <b>${esc(r.status)}</b>）`
              + (r.notice ? `<br><span style="color:#fbbf24">${esc(r.notice)}</span>` : '')
              + (r.lastError ? `<br><span style="color:#fca5a5">${esc(r.lastError)}</span>` : '')
              + (r.extensionZipUrl ? `<br><a href="${esc(r.extensionZipUrl)}" target="_blank" style="color:var(--brand-2)">下载 Chrome/Edge 扩展包(推荐/防CSP)</a>` : '')
              + (r.companionUrl ? `<br><a href="${esc(r.companionUrl)}" target="_blank" style="color:var(--brand-2)">安装浏览器弹幕伴侣脚本 (v2.0 智能选区)</a>` : '');
            // 抖音 + Android 壳：直接走壳内隐藏 WebView 直连，无需安装扩展
            if (nativeShell && (wantSign || String(r.platform || '').indexOf('douyin') === 0)) {
              const ok = window.ZX_SHELL.startBarrage({
                taskId: task.id,
                roomId: r.roomId || '',
                shareUrl: r.shareUrl || shareUrl,
                token: r.collectorToken || '',
                ingestUrl: r.ingestUrl || '',
                mode: wantSign ? 'sign' : 'hook',
                authToken: STATE.token || '',
              });
              if (ok) toast('已在 APP 内开始采集抖音弹幕，是否采到以下方已采条数为准');
            }
            addFeed('弹幕采集', `${r.platformName} (${r.mode}) -> ${r.status}`, 'reply');
            toast(r.connected ? '弹幕已连接，已采 ' + ((r.stats && r.stats.total) || 0) + ' 条' : '已提交采集，尚未确认连通：请看状态与已采条数，未采到不算接通');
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
  /* P0-1 v2.6：复制已有任务 — 纯函数（不依赖 DOM，便于测试抽取） */
  function copyTaskName(name) {
    const base = String(name || '').trim() || '未命名开播任务';
    const suffix = '（副本）';
    return base.length + suffix.length > 30 ? base.slice(0, 30 - suffix.length) + suffix : base + suffix;
  }

  function seatNameForTask(t) {
    const seats = STATE.db.liveSeats || [];
    const hit = t && seats.find((s) => s.id === t.seatId || s.name === t.seatId);
    if (hit) return hit.name;
    const act = seats.find((s) => s.status === '已激活') || seats[0];
    return act ? act.name : '默认直播位';
  }

  function buildCopyTaskDraft(source, seatId) {
    if (!source) return null;
    const deep = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
    const audio = source.audio || {};
    const tell = source.tellTime || {};
    const insert = source.insert || {};
    const sched = source.schedule || {};
    return {
      name: copyTaskName(source.name),
      seatId: seatId || '',
      platform: source.platform || '抖音',
      liveType: source.liveType || '带货',
      priceMechanism: source.priceMechanism || '',
      cartLink: source.cartLink || '',
      groupBuy: deep(source.groupBuy) || { couponNote: '', storeAddress: '', businessHours: '' },
      language: source.language || '中文',
      dialect: source.dialect || '普通话',
      productId: source.productId || '',
      activeProductId: source.activeProductId || source.productId || '',
      customerPrompt: source.customerPrompt || '',
      stream: Array.isArray(source.stream) ? deep(source.stream) : [],
      audio: {
        mode: (audio.mode != null && audio.mode !== '') ? String(audio.mode) : '5',
        hostRatio: Number(audio.hostRatio) || 30,
        hostPoolId: audio.hostPoolId || '',
        auxPoolId: audio.auxPoolId || '',
        remixPoolId: audio.remixPoolId || '',
        polyphoneRules: audio.polyphoneRules || '',
      },
      voice: { anchor: (source.voice && source.voice.anchor) || '', partners: [], rotateMinutes: 15 },
      tellTime: {
        enabled: tell.enabled !== false,
        style: tell.style || '完整',
        quietStart: tell.quietStart || '23:00',
        quietEnd: tell.quietEnd || '08:00',
        withOnline: tell.withOnline !== false,
      },
      insert: { enabled: true, idleSeconds: Number(insert.idleSeconds) || 90, maxPerHour: 15 },
      schedule: { enabled: !!sched.enabled, dailyStart: sched.dailyStart || '', dailyStop: sched.dailyStop || '' },
      semiAutoReply: !!source.semiAutoReply,
    };
  }

  function openTaskEditorSheet(task, opts) {
    const isEdit = !!task;
    if (isEdit && (task.status === '直播中' || task.status === '已暂停')) {
      toast('直播中不能修改配置，请先关播');
      return;
    }
    // P0-1 v2.6：复制已有任务。仅新建流程可用；编辑流程不受影响。
    // 复制模式仍走新建分支（isEdit=false，保存时不带 id），只是用源任务的值预填充。
    const copyMode = !isEdit && !!(opts && (opts.copyFrom || opts.copyMode));
    const copySource = (!isEdit && opts && opts.copyFrom) || null;
    const currentSeatId = (activeSeat() || {}).id || '';
    const allTasks = STATE.db.liveTasks || [];
    if (copySource) task = buildCopyTaskDraft(copySource, currentSeatId);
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
      : '【示例·开场（须替换）】欢迎来到直播间，这里换成你自己的开场白和本场主题。\n【示例·商品讲解（须替换）】这里写你的商品名称、规格和真实卖点，价格以商品页为准。\n【示例·互动（须替换）】有问题可以在公屏留言，这里换成你自己的答疑说法。\n【示例·收尾（须替换）】这里写你自己的下单方式和售后说明，不要写没核实过的承诺。';

    let pickedMode = String(curMode);
    let pickedLiveType = (task && task.liveType) || '带货';
    const gb0 = (task && task.groupBuy) || {};

    openSheet(
      isEdit ? '播控配置 · ' + task.name : '新建 AI 开播任务',
      `
        ${!isEdit ? `
        <div class="segmented" style="margin:0 0 12px">
          <button type="button" class="seg-btn ${!copyMode ? 'active' : ''}" id="tkModeDirect">直接新增</button>
          <button type="button" class="seg-btn ${copyMode ? 'active' : ''}" id="tkModeCopy">复制已有任务</button>
        </div>
        <div id="tkCopyWrap" style="${copyMode ? '' : 'display:none'}">
          ${allTasks.length ? `
          <div class="form-field">
            <label>选择要复制的任务</label>
            <select class="form-select" id="tkCopySource">
              <option value="">— 请选择要复制的源任务 —</option>
              ${allTasks.map((x) => `<option value="${esc(x.id)}" ${copySource && x.id === copySource.id ? 'selected' : ''}>${esc(seatNameForTask(x))} · ${esc(x.name)} · ${esc(x.liveType || '带货')}直播</option>`).join('')}
            </select>
          </div>` : `
          <div style="font-size:12.5px;color:var(--ink-3);line-height:1.65;padding:4px 4px 12px">暂无可复制的任务，先新建一个任务</div>`}
        </div>` : ''}
        <div class="form-row2">
          <div class="form-field">
            <label>任务名称 *</label>
            <input class="form-input" id="tkName" maxlength="30" placeholder="${copyMode && !copySource ? '先选择要复制的任务' : '最多 30 字'}" value="${esc(task ? task.name : '')}">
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
      (body, foot) => {
        // P0-1 v2.6：直接新增 / 复制已有任务切换。切换模式时重新打开抽屉，
        // 复制模式下选中源任务后同样重新打开并用源任务预填充，避免逐字段同步遗漏。
        const modeDirectBtn = $('#tkModeDirect');
        if (modeDirectBtn) modeDirectBtn.onclick = () => { closeSheet(); openTaskEditorSheet(null); };
        const modeCopyBtn = $('#tkModeCopy');
        if (modeCopyBtn) modeCopyBtn.onclick = () => { closeSheet(); openTaskEditorSheet(null, { copyMode: true }); };
        const copySel = $('#tkCopySource');
        if (copySel) {
          copySel.onchange = () => {
            const src = allTasks.find((x) => x.id === copySel.value);
            if (!src) return;
            closeSheet();
            openTaskEditorSheet(null, { copyFrom: src });
          };
        }
        // 复制模式且没有任何任务时，保存不可点（空状态已提示先新建任务）
        if (copyMode && !allTasks.length) {
          const saveBtn = foot ? foot.querySelector('#tkSave') : $('#tkSave');
          if (saveBtn) saveBtn.disabled = true;
        }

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
          // P0-1 v2.6：复制模式校验必须在“未命名开播任务”兜底之前，否则兜底会掩盖校验。
          if (!isEdit && copyMode && !copySource) { toast('请选择要复制的源任务'); return; }
          const nameVal = $('#tkName').value.trim();
          if (!isEdit && copyMode && !nameVal) { toast('请填写任务名称'); return; }
          const tellVal = $('#tkTell').value;
          const auxId = $('#tkAuxPool') ? $('#tkAuxPool').value : '';
          const payload = {
            ...(isEdit ? { id: task.id } : {}),
            // 复制的任务落在当前选中的直播位下（源任务可能属于其他直播位）
            ...(copyMode && currentSeatId ? { seatId: currentSeatId } : {}),
            name: copyMode ? nameVal.slice(0, 30) : (nameVal || '未命名开播任务'),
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
    const isVoiceClonePage = sub === 'voices' && STATE.voiceView !== 'library';
    const isVoiceLibPage = sub === 'voices' && STATE.voiceView === 'library';
    const titleMap = {
      scripts: 'AI 话术库',
      voices: isVoiceLibPage ? '音色库' : 'AI 声音克隆',
      fragments: '碎音频素材',
      keywords: '弹幕关键词',
      greetings: '互动欢迎语',
      products: '商品素材库',
    };
    const rightAction = sub === 'voices'
      ? (isVoiceLibPage
        ? '<button class="subpage-action" id="studioRightBtn">去克隆</button>'
        : '<button class="subpage-action" id="studioRightBtn">音色库</button>')
      : (sub === 'scripts'
        ? '<button class="subpage-action" id="studioRightBtn">+ AI生成</button>'
        : '<span></span>');

    vp.innerHTML = `
      <div class="subpage-bar">
        <div>
          <button class="circle-icon-btn" id="studioBackBtn" title="返回" aria-label="返回">${IC.chevLeft}</button>
        </div>
        <div class="subpage-title">${esc(titleMap[sub] || '创作工坊')}</div>
        <div style="display:flex;justify-content:flex-end">${rightAction}</div>
      </div>

      ${sub === 'voices' ? '' : `
      <div class="segmented" style="margin:2px 12px 10px">
        <button class="seg-btn ${sub === 'scripts' ? 'active' : ''}" data-ssub="scripts">话术</button>
        <button class="seg-btn ${sub === 'products' ? 'active' : ''}" data-ssub="products">商品</button>
        <button class="seg-btn ${sub === 'fragments' ? 'active' : ''}" data-ssub="fragments">碎音频</button>
        <button class="seg-btn ${sub === 'keywords' ? 'active' : ''}" data-ssub="keywords">关键词</button>
        <button class="seg-btn ${sub === 'greetings' ? 'active' : ''}" data-ssub="greetings">互动语</button>
        <button class="seg-btn" data-ssub="voices">音色</button>
      </div>`}

      <div id="studioSubBody" style="${sub === 'voices' ? 'padding:4px 14px 12px' : ''}"></div>
    `;

    $('#studioBackBtn').onclick = () => {
      if (isVoiceLibPage) {
        STATE.voiceView = 'clone';
        renderStudioTab();
      } else {
        stopVoicePlayer();
        switchTab('home');
      }
    };

    const rBtn = $('#studioRightBtn');
    if (rBtn) {
      rBtn.onclick = () => {
        if (sub === 'voices') {
          stopVoicePlayer();
          STATE.voiceView = isVoiceLibPage ? 'clone' : 'library';
          renderStudioTab();
        } else if (sub === 'scripts') {
          openAiScriptSheet();
        }
      };
    }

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
        <button class="m-btn primary sm" id="btnGenPro" style="padding:10px">${IC.sparkles} 话术写稿（多版本）</button>
        <button class="m-btn primary sm" id="btnVarWiz" style="padding:10px">🧩 变量改写向导</button>
        <button class="m-btn sm" id="btnRewrite" style="padding:10px">${IC.pencil} 口播文案改写</button>
        <button class="m-btn sm" id="btnAuditText" style="padding:10px">${IC.shield} 违禁词合规自检</button>
        <button class="m-btn sm" id="btnPrivateTpl" style="padding:10px">${IC.package} 载入私域8段样板</button>
        <button class="m-btn sm" id="btnScriptHistory" style="padding:10px">🕘 话术历史记录</button>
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
      }).join('') : '<div class="empty-state">暂无话术，点击上方「话术写稿（多版本）」生成</div>'}
    `;

    $('#btnGenPro').onclick = openAiScriptSheet;
    $('#btnScriptHistory').onclick = openScriptHistoryPage;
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

  /** v2.6 P1-1：话术历史页头行「共 N 条 · 生成记录保留 90 天」（纯函数，便于测试） */
  function scriptHistorySummaryText(total, retentionDays) {
    return '共 ' + Math.max(0, Number(total) || 0) + ' 条 · 生成记录保留 ' + (Number(retentionDays) || 90) + ' 天';
  }

  /** v2.6 P1-1：话术历史记录独立页（总数 / 90 天保留期 / 卡片点开看商品信息与完整话术 / 清空 / 空状态） */
  function openScriptHistoryPage() {
    openSheet(
      '话术历史记录',
      '<div id="shHistBody" style="font-size:13px;color:var(--ink-3)">加载中…</div>',
      `<button class="m-btn block" id="shHistClose">关闭</button><button class="m-btn danger block" id="shHistClear">清空记录</button>`,
      () => {
        $('#shHistClose').onclick = closeSheet;
        const load = async () => {
          const body = $('#shHistBody');
          if (!body) return;
          try {
            const d = await api('/api/scripts/history', 'GET');
            const items = Array.isArray(d.items) ? d.items : [];
            const total = Number(d.total != null ? d.total : items.length);
            const retention = Number(d.retentionDays || 90);
            body.innerHTML = `
              <div class="seat-info-box" style="margin:0 0 10px">
                <div style="font-weight:700;color:var(--ink)">${esc(scriptHistorySummaryText(total, retention))}</div>
                <div style="font-size:12px;color:var(--ink-3);margin-top:4px">点击卡片可查看商品信息与完整话术 · 以服务端时间为准（服务端时间 ${esc(fmtTime(d.serverNow))}），超过 ${retention} 天的记录自动清理${d.pruned ? ' · 本次已清理过期 ' + Number(d.pruned) + ' 条' : ''}</div>
              </div>
              ${items.length ? items.map((s) => `
                <div class="list-card" data-hist-script="${esc(s.id)}" style="cursor:pointer">
                  <div class="list-card-top">
                    <div>
                      <div class="list-card-title">${esc(s.product || s.scene || '未命名话术')}</div>
                      <div style="display:flex;gap:5px;margin-top:4px">
                        <span class="pill">${esc(s.scene || '带货直播')}</span>
                        <span class="pill muted">${String(s.content || '').length} 字</span>
                      </div>
                    </div>
                    <span style="color:var(--ink-3)">›</span>
                  </div>
                  <div class="list-card-desc" style="margin-top:6px">${esc(cut(s.content || '', 80))}</div>
                  <div class="list-card-foot">
                    <span>${fmtTime(s.createdAt)}</span>
                    <span style="color:var(--ink-3)">点击查看完整话术 ›</span>
                  </div>
                </div>
              `).join('') : '<div class="empty-state">暂无话术生成记录<br><span style="font-size:12px">去「话术写稿（多版本）」生成第一篇话术后，这里会显示完整记录</span></div>'}
            `;
            body.querySelectorAll('[data-hist-script]').forEach((b) => {
              b.onclick = () => {
                const s = items.find((x) => x.id === b.dataset.histScript);
                if (s) openScriptHistoryDetail(s);
              };
            });
          } catch (e) {
            body.innerHTML = '<div style="color:var(--danger)">加载失败：' + esc(e && e.message ? e.message : e) + '</div>';
          }
        };
        $('#shHistClear').onclick = async () => {
          if (!(await confirmSheet('确定清空全部话术历史记录吗？清空后无法恢复。', '清空'))) return;
          try {
            const r = await api('/api/scripts/history', 'DELETE');
            toast('已清空话术历史记录（' + (r.cleared != null ? r.cleared : 0) + ' 条）');
            await load();
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
        load();
      }
    );
  }

  /** v2.6 P1-1：话术历史卡片详情（商品信息 + 完整话术，可一键建任务） */
  function historyScriptVersions(content) {
    const text = String(content || '').replace(/\r/g, '').trim();
    if (!/^【版本\s*1[^】]*】/.test(text)) return [text];
    const parts = text.split(/\n*─{4,}\n*/).map(x => x.trim()).filter(Boolean);
    return parts.length > 1 && parts.every((x, i) => new RegExp('^【版本\\s*' + (i + 1) + '[^】]*】').test(x)) ? parts : [text];
  }

  function openScriptHistoryDetail(s) {
    const versions = historyScriptVersions(s.content);
    if (!versions.length) { toast('这份话术内容为空，无法建任务'); return; }
    const lvlTxt = s.riskLevel === 'hard' ? '含红线词' : (s.riskLevel === 'soft' ? '软提示' : '合规自检通过');
    let picked = 0;
    openSheet(
      '话术详情 · ' + (s.product || s.scene || '未命名话术'),
      `
        <div class="card" style="margin:0 0 10px">
          <div class="card-title" style="margin-bottom:8px">商品与来源</div>
          <div style="font-size:13px;line-height:1.9;color:var(--ink-2)">
            <div>主推产品：<b style="color:var(--ink)">${esc(s.product || '未填')}</b></div>
            <div>直播类型：${esc(s.scene || '带货直播')}</div>
            <div>生成时间：${esc(fmtTime(s.createdAt))}</div>
            <div>合规：${esc(lvlTxt)} · 最终请人工核对价格与承诺</div>
          </div>
        </div>
        ${versions.length > 1 ? `<div class="form-field"><label>选择实际开播的版本（只播选中一版）</label><select class="form-select" id="shdVersion">${versions.map((_, i) => `<option value="${i}">版本 ${i + 1}</option>`).join('')}</select></div>` : ''}
        <div class="form-field"><label>本次口播稿预览 · <span id="shdChars">${versions[0].length} 字</span></label><div class="mono-pre" id="shdPreview" style="white-space:pre-wrap">${esc(versions[0])}</div></div>
      `,
      `<button class="m-btn block" id="shdClose">关闭</button><button class="m-btn primary block" id="shdUse">用选中版本建任务</button>`,
      () => {
        $('#shdClose').onclick = closeSheet;
        if ($('#shdVersion')) $('#shdVersion').onchange = (e) => {
          picked = Number(e.target.value) || 0;
          $('#shdPreview').textContent = versions[picked];
          $('#shdChars').textContent = versions[picked].length + ' 字';
        };
        $('#shdUse').onclick = async () => {
          try {
            const result = await api('/api/action/saveLiveTask', 'POST', {
              name: (s.product || s.scene || '新直播') + ' · 版本' + (picked + 1),
              platform: s.platform || '抖音', scriptId: s.id, scriptVersion: picked + 1,
              audio: { mode: '5', hostRatio: 30 },
            });
            if (result && result.item) STATE.activeTaskId = result.item.id;
            closeSheet();
            toast('已用版本 ' + (picked + 1) + ' 建好开播任务');
            await reloadDB();
            switchTab('live');
          } catch (e) { toast(e.message); }
        };
      }
    );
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
            await api('/api/scripts', 'POST', { scene: m.scene || '带货直播', platform: m.platform || '', product: m.product || '', content: $('#rvContentH5').value, source: m.source || 'local' });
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

  /**
   * v2.6 P2-3：生成页内审核复核区 —— “审核存库”不再单独成步，生成成功后直接在
   * 第 2 步展示：逐版本真实合规自检结果（服务端 generateScriptPro 返回的 risk，
   * auditText 在入库前已执行，riskLevel 随记录落库）+ 已存入话术库确认 + 版本预览。
   * level 非 ok 时明确提示，不再像旧第 4 步那样无条件写“已通过敏感词自检”。
   * 只依赖 esc 与 IC，便于测试抽取。
   */
  function wizardAuditReviewHTML(r, meta) {
    const res = r || {};
    const vers = Array.isArray(res.versions) ? res.versions : [];
    const risks = Array.isArray(res.risk) ? res.risk : [];
    const rank = (x) => (x && x.level === 'hard' ? 2 : (x && x.level === 'soft' ? 1 : 0));
    const worst = risks.reduce((a, b) => (rank(b) > rank(a) ? b : a), risks[0] || { level: 'ok', summary: '未发现风险表述' });
    const levelLabel = worst.level === 'hard' ? '发现硬红线表述' : (worst.level === 'soft' ? '含提醒类表述' : '已通过敏感词自检');
    const cardCls = worst.level === 'hard' ? 'hint-card warn' : 'hint-card ok';
    const m = meta || {};
    return `
      <div class="${cardCls}" style="margin-top:6px">
        <div class="hint-card-title">${IC.check} 已生成 ${vers.length || 1} 套分段口播稿并存入话术库</div>
        ${m.scene || m.product ? `<div class="hint-card-body">• 直播类型：${esc(m.scene || '')}${m.product ? ' · 主推商品：' + esc(m.product) : ''}${m.price ? '（' + esc(m.price) + '）' : ''}</div>` : ''}
        <div class="hint-card-body">来源：${res.source === 'ai' ? '大模型生成' : '<b>本地模板整理，不是大模型生成</b>，请逐句核对后再播'} · 合规自检：${esc(levelLabel)}</div>
        ${risks.length ? `<div class="hint-card-body" style="margin-top:4px">${risks.map((rk, i) => `<div>版本 ${i + 1}：${esc(rk.summary || '')}</div>`).join('')}</div>` : ''}
      </div>
      ${vers.slice(0, 2).map((v, idx) => `
        <div class="list-card" style="margin-top:8px">
          <div class="list-card-title">${esc(v.title || ('版本 ' + (idx + 1)))}</div>
          <div style="font-size:12px;color:var(--ink-2);line-height:1.6;margin-top:4px;max-height:110px;overflow:hidden">${esc(String(v.content || '').slice(0, 220))}${String(v.content || '').length > 220 ? '…' : ''}</div>
        </div>
      `).join('')}
      ${worst.level === 'hard' ? `<div class="hint-card warn" style="margin-top:8px"><div class="hint-card-body">含硬红线表述，建议在合规工作台改写后再使用；话术已先存入话术库，入库记录标注了风险等级。</div></div>` : ''}
    `;
  }

  function openAiScriptSheet() {
    const draft = {
      step: 0, // 0: 选场景类型 | 1: 填商品信息 | 2: AI 生成·审核存库（P2-3：审核并进生成页，不单独成步）
      title: '',
      scene: '带货直播',
      platform: '抖音',
      industry: '通用电商',
      style: 'passion',
      productId: '',
      product: '',
      selling: '',
      rules: '',
      afterSales: '',
      price: '',
      count: 3,
      showAdv: false,
      files: [],
      result: null,
      taskId: '',
      taskInherited: false,
    };

    // 小魔推式：向导继承当前进行中的开播任务（平台/场景/当前商品），用户手动改动后仍可覆盖
    try {
      const _t = activeTask();
      if (_t) {
        draft.taskId = _t.id;
        draft.taskInherited = true;
        const _sceneByLiveType = { '带货': '带货直播', '团购': '团购直播', '普通': '普通直播' };
        if (_t.liveType && _sceneByLiveType[_t.liveType]) draft.scene = _sceneByLiveType[_t.liveType];
        if (_t.platform) draft.platform = _t.platform;
        const _wpId = _t.activeProductId || _t.productId;
        const _wp = _wpId ? (STATE.db.products || []).find((x) => x.id === _wpId) : null;
        if (_wp) {
          draft.productId = _wp.id;
          draft.product = _wp.name;
          draft.selling = (_wp.sellingPoints || []).join(', ');
          draft.rules = _wp.rules || '';
          draft.afterSales = _wp.afterSales || '';
          draft.price = Number(_wp.price || 0) + '元' + (_wp.unit ? '/' + _wp.unit : '');
        }
      }
    } catch (e) { /* 继承失败不阻断向导 */ }

    const sceneHints = {
      '带货直播': '适合小黄车/橱窗卖货，围绕卖点、价格机制与下单转化出稿',
      '团购直播': '适合本地生活到店券，围绕套餐内容、核销规则与门店位置出稿',
      '普通直播': '适合互动聊天/知识分享，围绕留人节奏与公屏互动出稿',
      '私域引流': '适合合规引导了解品牌与关注，避免硬广敏感词',
    };

    function renderWizardStep() {
      const products = STATE.db.products || [];
      let bodyHTML = `${stepBarHTML(['选场景类型', '填商品信息', 'AI 生成·审核存库'], draft.step)}`;
      let footHTML = '';

      if (draft.step === 0) {
        bodyHTML += `
          <div style="display:flex;justify-content:flex-end;margin:-2px 0 8px">
            <button class="card-more" id="spHistoryBtn">历史记录 ›</button>
          </div>
          <div class="form-field">
            <label>话术标题 <span style="font-weight:400;color:var(--ink-3)">（便于在记录中查找）</span></label>
            <input class="form-input" id="spTitle" value="${esc(draft.title)}" placeholder="如：玫瑰花苗带货话术">
          </div>
          <div class="form-field">
            <label>直播类型 <span style="font-weight:400;color:var(--ink-3)">（不同类型生成策略不同）</span></label>
            <div class="scene-card-grid">
              <button type="button" class="scene-card ${draft.scene === '带货直播' ? 'active' : ''}" data-pick-scene="带货直播">
                <span class="scene-card-ico blue">${IC.bag}</span>
                <b>带货直播</b>
                <small>商品讲解转化</small>
              </button>
              <button type="button" class="scene-card ${draft.scene === '团购直播' ? 'active' : ''}" data-pick-scene="团购直播">
                <span class="scene-card-ico mint">${IC.store}</span>
                <b>团购直播</b>
                <small>套餐核销引导</small>
              </button>
              <button type="button" class="scene-card ${draft.scene === '普通直播' ? 'active' : ''}" data-pick-scene="普通直播">
                <span class="scene-card-ico violet">${IC.user}</span>
                <b>普通直播</b>
                <small>互动聊天陪伴</small>
              </button>
            </div>
            <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px">
              <span id="spSceneHint" style="font-size:12px;color:var(--ink-3);line-height:1.5">${esc(sceneHints[draft.scene] || '')}</span>
              <button type="button" class="pill ${draft.scene === '私域引流' ? '' : 'muted'}" data-pick-scene="私域引流" style="cursor:pointer;flex-shrink:0">私域引流</button>
            </div>
          </div>
        `;
        footHTML = `<button class="m-btn block" id="spCancel">取消</button><button class="m-btn primary block" id="spNext1">下一步</button>`;
      } else if (draft.step === 1) {
        bodyHTML += `
          ${products.length ? `
          <div class="form-field">
            <label>从商品素材库导入（推荐）</label>
            <select class="form-select" id="spProdSel">
              <option value="">— 不使用素材，手动填写 —</option>
              ${products.map((pr) => `<option value="${esc(pr.id)}" ${draft.productId === pr.id ? 'selected' : ''}>${esc(pr.name)}（¥${Number(pr.price || 0)}）</option>`).join('')}
            </select>
          </div>` : ''}
          <div class="form-field">
            <label>主推产品 / 直播主题 *</label>
            <input class="form-input" id="spProd" value="${esc(draft.product)}" placeholder="如：便携式破壁豆浆机">
          </div>
          <div class="form-field">
            <label>核心卖点（逗号分隔）</label>
            <input class="form-input" id="spSell" value="${esc(draft.selling)}" placeholder="如：鲜切不限量, 免预约随时退">
          </div>
          <div class="form-field">
            <label>直播间福利价</label>
            <input class="form-input" id="spPrice" value="${esc(draft.price)}" placeholder="如：128元双人餐">
          </div>
          <div class="form-field">
            <label>核销规则</label>
            <input class="form-input" id="spRules" value="${esc(draft.rules)}" placeholder="如：下单后生成核销码，30 天内有效">
          </div>
          <div class="form-field">
            <label>售后信息</label>
            <input class="form-input" id="spAfter" value="${esc(draft.afterSales)}" placeholder="如：七天无理由，过期自动退">
          </div>

          <button type="button" class="adv-toggle" id="spAdvToggle">
            <span>高级选项（平台：${esc(draft.platform)} · ${draft.count} 个版本${draft.files.length ? ' · ' + draft.files.length + '张图' : ''}）</span>
            <span>${draft.showAdv ? '收起 ▴' : '展开 ▾'}</span>
          </button>
          <div id="spAdvBox" style="display:${draft.showAdv ? 'block' : 'none'}">
            <div class="form-row2">
              <div class="form-field">
                <label>目标平台</label>
                <select class="form-select" id="spPlat">
                  ${['抖音', '视频号', '快手', '小红书', '美团'].map((x) => `<option ${draft.platform === x ? 'selected' : ''}>${x}</option>`).join('')}
                </select>
              </div>
              <div class="form-field">
                <label>所属行业</label>
                <select class="form-select" id="spIndustry">
                  ${['通用电商', '餐饮美食', '美业丽人', '服饰穿搭', '食品生鲜', '3C数码家电', '酒旅景区', '家居日百', '教育培训', '汽车车品'].map((x) => `<option ${draft.industry === x ? 'selected' : ''}>${x}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="form-row2">
              <div class="form-field">
                <label>主播口吻</label>
                <select class="form-select" id="spStyle">
                  <option value="passion" ${draft.style === 'passion' ? 'selected' : ''}>激情促单型</option>
                  <option value="expert" ${draft.style === 'expert' ? 'selected' : ''}>专业干货拆解</option>
                  <option value="chatty" ${draft.style === 'chatty' ? 'selected' : ''}>闺蜜/朋友种草</option>
                  <option value="store" ${draft.style === 'store' ? 'selected' : ''}>门店实景/产地直发</option>
                </select>
              </div>
              <div class="form-field">
                <label>一次生成版本数</label>
                <select class="form-select" id="spCount">
                  <option value="3" ${draft.count === 3 ? 'selected' : ''}>3 个防重版本</option>
                  <option value="2" ${draft.count === 2 ? 'selected' : ''}>2 个版本</option>
                  <option value="1" ${draft.count === 1 ? 'selected' : ''}>1 个标准版</option>
                </select>
              </div>
            </div>
            <div class="form-field">
              <label>商品图片（按图生成可选，最多 6 张）</label>
              <input class="form-input" type="file" id="spImgs" accept="image/*" multiple>
              <div id="spImgPrev" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
                ${draft.files.map((f) => `<img src="${URL.createObjectURL(f)}" style="width:46px;height:46px;object-fit:cover;border-radius:8px">`).join('')}
              </div>
            </div>
          </div>
        `;
        footHTML = `<button class="m-btn block" id="spBack0">上一步</button><button class="m-btn primary block" id="spNext2">下一步</button>`;
      } else if (draft.step === 2) {
        const styleName = { passion: '激情促单型', expert: '专业干货拆解', chatty: '闺蜜/朋友种草', store: '门店实景/产地直发' }[draft.style] || draft.style;
        if (draft.result) {
          // P2-3：审核并进生成页 —— 生成成功后直接在页内展示审核复核区，不再单独成步
          bodyHTML += wizardAuditReviewHTML(draft.result, { scene: draft.scene, product: draft.product, price: draft.price });
          footHTML = `<button class="m-btn block" id="spDoneClose">返回首页</button><button class="m-btn primary block" id="spGoScripts">查看全部话术</button>`;
        } else {
        bodyHTML += `
          <div id="spModelNotice" style="margin-top:6px;padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:13px;line-height:1.6">生成方式确认中…未配大模型时为<b>本地模板整理，不是大模型生成</b>。</div>
          <div class="seat-info-box" style="margin-top:6px">
            <div style="font-weight:700;color:var(--ink);margin-bottom:6px">确认本次生成配置</div>
            <div>• 直播类型：<b>${esc(draft.scene)}</b>${draft.title ? ' · ' + esc(draft.title) : ''}</div>
            <div>• 主推商品：<b>${esc(draft.product || '未填')}</b>${draft.price ? '（' + esc(draft.price) + '）' : ''}</div>
            ${draft.taskInherited ? `<div>• 继承自当前开播任务：平台 / 场景 / 当前商品</div>` : ''}
            ${draft.selling ? `<div>• 核心卖点：${esc(draft.selling)}</div>` : ''}
            ${draft.rules ? `<div>• 核销规则：${esc(draft.rules)}</div>` : ''}
            ${draft.afterSales ? `<div>• 售后信息：${esc(draft.afterSales)}</div>` : ''}
            <div>• 输出设置：${esc(draft.platform)} · ${esc(draft.industry)} · ${esc(styleName)} · <b>${draft.count} 套防重稿</b></div>
            ${draft.files.length ? `<div>• 已附图片：${draft.files.length} 张（支持按图生成）</div>` : ''}
          </div>
          <div style="font-size:12px;color:var(--ink-3);line-height:1.6">生成完成后会自动执行敏感词合规自检，并保存到话术库随时调用；未配大模型时为本地模板整理，不是大模型生成。</div>
        `;
        footHTML = `<button class="m-btn block" id="spBack1">上一步</button>`
          + (draft.files.length ? `<button class="m-btn block" id="spImgOk">📷 按图生成</button>` : '')
          + `<button class="m-btn primary block" id="spOk">生成并合规自检</button>`;
        }
      }

      openSheet('话术生成（未配大模型时为本地模板）', bodyHTML, footHTML, (body) => {
        if (draft.step === 0) {
          $('#spCancel').onclick = closeSheet;
          $('#spHistoryBtn').onclick = () => { closeSheet(); openScriptHistoryPage(); };
          $$('[data-pick-scene]', body).forEach((b) => {
            b.onclick = () => {
              draft.title = ($('#spTitle') && $('#spTitle').value.trim()) || '';
              draft.scene = b.dataset.pickScene;
              renderWizardStep();
            };
          });
          $('#spNext1').onclick = () => {
            draft.title = ($('#spTitle') && $('#spTitle').value.trim()) || '';
            if (draft.title && !draft.product) draft.product = draft.title;
            draft.step = 1;
            renderWizardStep();
          };
        } else if (draft.step === 1) {
          const syncStep1 = () => {
            draft.product = ($('#spProd') && $('#spProd').value.trim()) || '';
            draft.selling = ($('#spSell') && $('#spSell').value.trim()) || '';
            draft.price = ($('#spPrice') && $('#spPrice').value.trim()) || '';
            draft.rules = ($('#spRules') && $('#spRules').value.trim()) || '';
            draft.afterSales = ($('#spAfter') && $('#spAfter').value.trim()) || '';
            if ($('#spPlat')) draft.platform = $('#spPlat').value;
            if ($('#spIndustry')) draft.industry = $('#spIndustry').value;
            if ($('#spStyle')) draft.style = $('#spStyle').value;
            if ($('#spCount')) draft.count = Number($('#spCount').value) || 3;
            if ($('#spProdSel')) draft.productId = $('#spProdSel').value;
          };
          const sel = $('#spProdSel');
          if (sel) {
            sel.onchange = () => {
              draft.productId = sel.value;
              const pr = products.find((x) => x.id === sel.value);
              if (!pr) return;
              draft.rules = pr.rules || '';
              draft.afterSales = pr.afterSales || '';
              $('#spProd').value = pr.name;
              $('#spSell').value = (pr.sellingPoints || []).join(', ');
              $('#spPrice').value = Number(pr.price || 0) + '元';
              if ($('#spRules')) $('#spRules').value = pr.rules || '';
              if ($('#spAfter')) $('#spAfter').value = pr.afterSales || '';
            };
          }
          if ($('#spImgs')) {
            $('#spImgs').onchange = () => {
              draft.files = [...$('#spImgs').files].slice(0, 6);
              const box = $('#spImgPrev');
              if (box) box.innerHTML = draft.files.map((f) => `<img src="${URL.createObjectURL(f)}" style="width:46px;height:46px;object-fit:cover;border-radius:8px">`).join('');
            };
          }
          $('#spAdvToggle').onclick = () => {
            syncStep1();
            draft.showAdv = !draft.showAdv;
            renderWizardStep();
          };
          $('#spBack0').onclick = () => { syncStep1(); draft.step = 0; renderWizardStep(); };
          $('#spNext2').onclick = () => {
            syncStep1();
            if (!draft.product) return toast('请先填写主推产品或直播主题');
            draft.result = null;
            draft.step = 2;
            renderWizardStep();
          };
        } else if (draft.step === 2) {
          if (draft.result) {
            $('#spDoneClose').onclick = closeSheet;
            $('#spGoScripts').onclick = () => { closeSheet(); switchTab('studio', 'scripts'); };
          } else {
          api('/api/action/rewriteModelStatus', 'POST', {}).then((st) => {
            const el = $('#spModelNotice');
            if (el) el.innerHTML = st && st.configured
              ? '本次将使用<b>大模型生成</b>' + (st.model ? '（' + esc(st.model) + '）' : '') + '，生成后请核对再播。'
              : '⚠ 当前未配大模型：本次为<b>本地模板整理，不是大模型生成</b>，内容为通用模板，务必逐句改成你的真实商品信息再播。';
          }).catch(() => {});
          $('#spBack1').onclick = () => { draft.result = null; draft.step = 1; renderWizardStep(); };
          if ($('#spImgOk')) {
            $('#spImgOk').onclick = async () => {
              const btn = $('#spImgOk');
              btn.disabled = true; btn.textContent = '识别生成中…';
              try {
                const images = [];
                for (const f of draft.files) images.push(await fileToImageDataUrlH5(f));
                const r = await api('/api/action/generateScriptFromImages', 'POST', {
                  images,
                  taskId: draft.taskId || '',
                  productId: draft.productId,
                  product: draft.product,
                  scene: draft.scene,
                  selling: draft.selling,
                  rules: draft.rules,
                  afterSales: draft.afterSales,
                  price: draft.price,
                  industry: draft.industry,
                  style: draft.style,
                });
                closeSheet();
                openScriptReviewSheet('📷 按图生成结果', r.content || '', r.notice || '', { scene: draft.scene, product: draft.product, source: r.source || 'local' });
              } catch (e) {
                toast(e.message);
                btn.disabled = false; btn.textContent = '📷 按图生成';
              }
            };
          }
          $('#spOk').onclick = async () => {
            const btn = $('#spOk');
            btn.disabled = true; btn.textContent = '生成中…';
            try {
              const r = await api('/api/action/generateScriptPro', 'POST', {
                taskId: draft.taskId || '',
                scene: draft.scene,
                platform: draft.platform,
                industry: draft.industry,
                style: draft.style,
                productId: draft.productId,
                product: draft.product,
                title: draft.title || draft.product,
                selling: draft.selling,
                rules: draft.rules,
                afterSales: draft.afterSales,
                price: draft.price,
                count: draft.count,
              });
              draft.result = r;
              await reloadDB();
              renderWizardStep();
            } catch (e) {
              toast(e.message);
              btn.disabled = false; btn.textContent = '生成并合规自检';
            }
          };
          }
        }
      });
    }

    renderWizardStep();
  }

  function openRewriteSheet() {
    openSheet(
      '口播化改写（消耗 3 算力）',
      `
        ${stepBarHTML(['贴原文', '改写', '存入话术库'], 0)}
        <div class="form-field">
          <label>目标平台</label>
          <select class="form-input" id="rwPlatform"><option>通用</option><option>抖音</option><option>视频号</option><option>快手</option><option>小红书</option><option>美团</option></select>
          <small style="color:var(--ink-2)">平台规则会调整；改写结果需人工核实，不代表平台审核保证。未配大模型时为本地模板整理，不是大模型生成。</small>
        </div>
        <div class="form-field">
          <label>产品 / 主题</label>
          <input class="form-input" id="rwProd" placeholder="如：家居用品">
        </div>
        <div class="form-field">
          <label>导入话术（支持 .txt）</label>
          <input class="form-input" id="rwFile" type="file" accept=".txt,text/plain">
        </div>
        <div class="form-field">
          <label>粘贴原始话术或商品详情 *</label>
          <textarea class="form-textarea" id="rwContent" maxlength="20000" placeholder="粘贴需要重新创作的原稿。请确保产品参数、资质、案例等内容真实可核实…"></textarea>
        </div>
        <div id="rwModelStatus" style="padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:13px;line-height:1.6">改写方式确认中…未配大模型时为<b>本地模板整理，不是大模型生成</b>（仍消耗 3 算力）。</div>
      `,
      `<button class="m-btn block" id="rwCancel">取消</button><button class="m-btn primary block" id="rwOk">立即改写</button>`,
      () => {
        $('#rwCancel').onclick = closeSheet;
        $('#rwFile').onchange = async () => {
          const file = $('#rwFile').files && $('#rwFile').files[0];
          if (!file) return;
          if (file.size > 200000) { toast('TXT 文件不能超过 200 KB'); $('#rwFile').value = ''; return; }
          try { $('#rwContent').value = await file.text(); }
          catch (e) { toast('文件读取失败，请尝试复制粘贴'); }
        };
        api('/api/action/rewriteModelStatus', 'POST', {}).then((st) => {
          const el = $('#rwModelStatus');
          if (el) el.innerHTML = st && st.configured
            ? '本次将使用<b>大模型改写</b>' + (st.model ? '（' + esc(st.model) + '）' : '') + '，消耗 3 算力。'
            : '⚠ 当前未配大模型：本次为<b>本地模板整理，不是大模型生成</b>，只做过渡语/同义替换/段落重排，仍消耗 3 算力，请确认后再改写。';
        }).catch(() => { /* 状态查询失败不阻塞改写 */ });
        $('#rwOk').onclick = async () => {
          try {
            const content = $('#rwContent').value.trim();
            if (!content) return toast('请先粘贴或导入原话术');
            const r = await api('/api/action/rewriteScript', 'POST', {
              product: $('#rwProd').value.trim(),
              platform: $('#rwPlatform').value,
              style: '自然口语',
              deferSave: true,
              content,
            });
            const product = $('#rwProd').value.trim();
            const platform = $('#rwPlatform').value;
            closeSheet();
            await reloadDB();
            openScriptReviewSheet('平台合规重写结果', r.content || '', (r.notice || '') + (r.source === 'local' ? '\n当前为本地整理，未完成语义级平台合规审核。' : ''), { scene: r.item && r.item.scene, platform, product, source: r.source || 'local' });
          } catch (e) { toast(e.message); }
        };
      }
    );
  }

  /* v2.6 P1-5 逐段改写：把话术切成段（空行优先，单段超长时按句切，约 300 字一段） */
  function splitParasForRewrite(text) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const blocks = raw.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    if (blocks.length > 1) return blocks;
    const sents = raw.split(/(?<=[。！？!?；;])/).filter((x) => x.trim());
    const out = [];
    let cur = '';
    for (const s of sents) {
      if (cur.length + s.length > 300 && cur) { out.push(cur.trim()); cur = ''; }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter(Boolean);
  }

  /* v2.6 P1-5：用整篇替换指定段（只改该段，其余段原样不动），返回替换后的全文 */
  function replaceParagraphInText(text, paragraphIndex, newSegment) {
    const paras = splitParasForRewrite(text);
    if (paragraphIndex < 0 || paragraphIndex >= paras.length) return String(text || '');
    paras[paragraphIndex] = String(newSegment || '').trim();
    return paras.join('\n\n');
  }

  /* v2.6 P1-5：逐段改写 SSE 流式调用。服务端不支持流式时回落非流式接口。 */
  async function rewriteParagraphStream(text, paragraphIndex, product, onDelta) {
    const r = await fetch('/api/action/rewriteParagraphStream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(STATE.token ? { 'Authorization': 'Bearer ' + STATE.token } : {}),
      },
      body: JSON.stringify({ text, paragraphIndex, product: product || '' }),
    });
    if (!r.ok || !r.body || !r.body.getReader) {
      return api('/api/action/rewriteParagraph', 'POST', { text, paragraphIndex, product: product || '' });
    }
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let done = null;
    let meta = null;
    for (;;) {
      const { value, done: d } = await reader.read();
      if (d) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const event = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of event.split('\n')) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          let obj;
          try { obj = JSON.parse(t.slice(5).trim()); } catch (e) { continue; }
          if (obj.type === 'meta') meta = obj;
          else if (obj.type === 'delta' && typeof onDelta === 'function') onDelta(obj.delta, obj.full);
          else if (obj.type === 'done') done = obj;
        }
      }
    }
    if (!done) throw new Error('流式改写中断，未收到完成信号');
    if (meta) done.meta = meta;
    return done;
  }

  function openAuditScriptSheet(initialText, scriptItem) {
    const sample = initialText || '家人们今天这款绝对全网最低价，百分百包治百病，稳赚不赔躺赚副业，加我微信私聊领资料！';
    openSheet(
      scriptItem ? ('话术详情 · ' + (scriptItem.product || scriptItem.scene)) : '直播违禁词与防重工作台',
      `
        <div class="form-field">
          <label>口播文案与风险词检查（可用 ||| 拼接多变体防重）</label>
          <textarea class="form-textarea" id="auText" style="min-height:135px">${esc(sample)}</textarea>
        </div>
        <div id="auModelStatus" style="font-size:12px;color:var(--ink-2);margin-bottom:8px">改写模型状态查询中…</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button class="m-btn sm primary" id="auFix" type="button">${IC.sparkles} 生成风险词修改建议</button>
          <button class="m-btn sm" id="auGenVar" type="button">${IC.refresh} 生成防重变体池(||)</button>
          <button class="m-btn sm" id="auFrag" type="button">${IC.refresh} 碎片重组</button>
          <label style="font-size:12px;display:flex;gap:4px;align-items:center"><input type="checkbox" id="auLockHead" checked> 锁定开场</label>
          <label style="font-size:12px;display:flex;gap:4px;align-items:center"><input type="checkbox" id="auLockTail" checked> 锁定收尾</label>
        </div>
        <div id="auParaList" style="margin-bottom:10px"></div>
        <div id="auResult"></div>
      `,
      `<button class="m-btn block" id="auClose">关闭</button><button class="m-btn" id="auSaveCopy">人工复核后另存</button><button class="m-btn primary block" id="auRun">运行风险词扫描</button>`,
      () => {
        $('#auClose').onclick = closeSheet;
        const runScan = async () => {
          try {
            const r = await api('/api/action/auditScriptText', 'POST', { text: $('#auText').value });
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.content)}</div>`;
          } catch (e) { toast(e.message); }
        };
        $('#auSaveCopy').onclick = async () => {
          const content = $('#auText').value.trim();
          if (!content) return toast('请先填写话术内容');
          try {
            await api('/api/scripts', 'POST', {
              scene: scriptItem ? scriptItem.scene : '改写文案',
              product: scriptItem ? scriptItem.product : '',
              content, origin: '人工复核后另存',
            });
            toast('已另存新话术，原稿未覆盖');
            await reloadDB();
          } catch (e) { toast(e.message); }
        };
        $('#auRun').onclick = runScan;
        $('#auFix').onclick = async () => {
          try {
            const original = $('#auText').value;
            const r = await api('/api/action/fixScriptCompliance', 'POST', { text: original, save: false });
            const proposal = String(r.text || original);
            const after = r.afterAudit || {};
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.notice || '仅供参考，请人工复核')}

原稿与建议稿请逐项核对；剩余硬红线 ${Number(after.hardCount) || 0} 处，提示类 ${Number(after.softCount) || 0} 处。词库扫描不是平台审核结论。</div>
              <div class="form-field"><label>修改建议预览（不会自动覆盖原稿）</label><div class="mono-pre" style="white-space:pre-wrap">${esc(proposal)}</div></div>
              <button class="m-btn sm" id="auProposalApply" type="button">人工核对后填入编辑框</button>`;
            $('#auProposalApply').onclick = () => {
              $('#auText').value = proposal;
              renderParaList();
              toast('建议稿已填入编辑框；原话术库记录未修改');
            };
          } catch (e) { toast(e.message); }
        };
        $('#auGenVar').onclick = async () => {
          try {
            const r = await api('/api/action/generalizeScript', 'POST', { text: $('#auText').value.slice(0, 600), count: 3 });
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.notice)}\n\n${esc(r.pooledText)}</div>`;
            toast('已生成防重变体池');
          } catch (e) { toast(e.message); }
        };
        /* v2.6 P0-3：如实展示改写模型来源（租户自配 / 平台托管 / 本地规则改写） */
        const loadModelStatus = async () => {
          try {
            const st = await api('/api/action/rewriteModelStatus', 'POST', {});
            const el = $('#auModelStatus');
            if (el) el.textContent = '改写模型：' + (st.sourceLabel || '本地规则改写（未接模型）') + (st.model ? '（' + st.model + '）' : '') + (st.sourceMode === 'local' ? ' · 未配置模型时为本地规则改写，非语义改写' : '');
          } catch (e) { /* 状态查询失败不阻塞编辑 */ }
        };
        loadModelStatus();
        /* v2.6 P1-5：逐段改写面板（每段一个“改写本段”，流式逐字显示，替换/撤销） */
        const renderParaList = () => {
          const list = $('#auParaList');
          if (!list) return;
          const paras = splitParasForRewrite($('#auText').value);
          list.innerHTML = paras.map((p, i) => `
            <div style="display:flex;gap:8px;align-items:flex-start;border:1px solid var(--line);border-radius:8px;padding:8px;margin-bottom:6px">
              <div style="flex:1;font-size:13px;line-height:1.6;white-space:pre-wrap">${esc('第' + (i + 1) + '段 · ' + p.slice(0, 48) + (p.length > 48 ? '…' : ''))}</div>
              <button class="m-btn sm" type="button" data-para="${i}">改写本段</button>
            </div>`).join('');
          list.querySelectorAll('[data-para]').forEach((btn) => {
            btn.onclick = async () => {
              const idx = Number(btn.dataset.para);
              const paras = splitParasForRewrite($('#auText').value);
              const original = paras[idx];
              if (!original) return;
              btn.disabled = true; btn.textContent = '改写中…';
              const prevFull = $('#auText').value;
              let streamed = '';
              try {
                const r = await rewriteParagraphStream(prevFull, idx, scriptItem ? (scriptItem.product || '') : '', (delta, full) => {
                  streamed = full;
                  $('#auResult').innerHTML = `<div class="mono-pre">第 ${idx + 1} 段流式改写中…\n\n${esc(full)}</div>`;
                });
                const content = (r && r.content) || streamed;
                if (!content) throw new Error('改写未返回内容');
                const srcLabel = (r && r.sourceLabel) || '本地规则改写';
                $('#auResult').innerHTML = `<div class="mono-pre">改写前：${esc(original)}\n\n改写后（${esc(srcLabel)}${r && r.stream === false ? ' · 流式不可用，已一次性返回' : ''}）：${esc(content)}\n\n${esc((r && r.notice) || '')}</div>
                  <div style="display:flex;gap:8px;margin-top:8px">
                    <button class="m-btn sm primary" id="auParaApply" type="button">用改写替换该段</button>
                    <button class="m-btn sm" id="auParaUndo" type="button">撤销（恢复原文）</button>
                  </div>`;
                $('#auParaApply').onclick = () => {
                  $('#auText').value = replaceParagraphInText(prevFull, idx, content);
                  renderParaList();
                  toast('已替换第 ' + (idx + 1) + ' 段，其余段未改动');
                };
                $('#auParaUndo').onclick = () => { $('#auText').value = prevFull; renderParaList(); toast('已恢复原文'); };
              } catch (e) { toast(e.message); }
              btn.disabled = false; btn.textContent = '改写本段';
            };
          });
        };
        renderParaList();
        $('#auText').addEventListener('input', renderParaList);
        /* v2.6 P2-5：碎片重组（首尾默认锁定，只打乱中间段） */
        $('#auFrag').onclick = async () => {
          try {
            const r = await api('/api/action/fragmentRecombine', 'POST', {
              text: $('#auText').value,
              lockHead: $('#auLockHead').checked,
              lockTail: $('#auLockTail').checked,
              seed: 'h5-' + Date.now(),
            });
            $('#auResult').innerHTML = `<div class="mono-pre">${esc(r.notice)}\n\n${esc(r.text)}</div>
              <div style="display:flex;gap:8px;margin-top:8px">
                <button class="m-btn sm primary" id="auFragApply" type="button">用重组结果替换全文</button>
              </div>`;
            $('#auFragApply').onclick = () => { $('#auText').value = r.text; renderParaList(); toast('已替换为碎片重组结果'); };
          } catch (e) { toast(e.message); }
        };
        if (initialText) runScan();
      }
    );
  }

  function fmtSec(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return '--:--';
    const m = Math.floor(n / 60);
    const s = Math.floor(n % 60);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function stopVoicePlayer() {
    try { VOICE_PLAYER.audio.pause(); } catch (e) { /* ignore */ }
    if (VOICE_PLAYER.timer) { clearInterval(VOICE_PLAYER.timer); VOICE_PLAYER.timer = null; }
    if (VOICE_PLAYER.speechTimer) { clearTimeout(VOICE_PLAYER.speechTimer); VOICE_PLAYER.speechTimer = null; }
    if (VOICE_PLAYER.mode === 'speech' && 'speechSynthesis' in window) {
      try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    }
    VOICE_PLAYER.playing = false;
    VOICE_PLAYER.loading = false;
    VOICE_PLAYER.mode = 'idle';
    syncVoicePlayerUI();
  }

  function syncVoicePlayerUI() {
    const titleEl = $('#vpName');
    const playBtn = $('#vpPlay');
    const curEl = $('#vpCur');
    const durEl = $('#vpDur');
    const rangeEl = $('#vpRange');
    if (titleEl && VOICE_PLAYER.voiceName) titleEl.textContent = VOICE_PLAYER.voiceName;
    if (playBtn) playBtn.textContent = VOICE_PLAYER.loading ? '…' : (VOICE_PLAYER.playing ? '❚❚' : '▶');
    if (curEl) curEl.textContent = fmtSec(VOICE_PLAYER.currentTime || 0);
    if (durEl) durEl.textContent = VOICE_PLAYER.duration > 0 ? fmtSec(VOICE_PLAYER.duration) : '--:--';
    if (rangeEl) {
      rangeEl.max = VOICE_PLAYER.duration > 0 ? String(Math.round(VOICE_PLAYER.duration * 10)) : '100';
      rangeEl.value = VOICE_PLAYER.duration > 0 ? String(Math.round((VOICE_PLAYER.currentTime || 0) * 10)) : '0';
      rangeEl.disabled = VOICE_PLAYER.mode !== 'audio' || !(VOICE_PLAYER.duration > 0);
    }
    $$('.vc-lib-row').forEach((row) => {
      row.classList.toggle('selected', row.dataset.vid === VOICE_PLAYER.voiceId);
    });
  }

  async function playVoiceInPlayer(v) {
    if (!v || !v.id) return;
    // 若正在播放同一音色的音频，则切换暂停/继续
    if (VOICE_PLAYER.voiceId === v.id && VOICE_PLAYER.mode === 'audio' && VOICE_PLAYER.audio.src) {
      if (VOICE_PLAYER.playing) {
        VOICE_PLAYER.audio.pause();
        VOICE_PLAYER.playing = false;
        syncVoicePlayerUI();
      } else {
        VOICE_PLAYER.audio.playbackRate = VOICE_PLAYER.speed;
        VOICE_PLAYER.audio.play().then(() => { VOICE_PLAYER.playing = true; syncVoicePlayerUI(); }).catch(() => toast('浏览器拦截了播放，请再点一次'));
      }
      return;
    }
    stopVoicePlayer();
    VOICE_PLAYER.voiceId = v.id;
    VOICE_PLAYER.voiceName = v.name || '未命名音色';
    VOICE_PLAYER.currentTime = 0;
    VOICE_PLAYER.duration = 0;
    VOICE_PLAYER.loading = true;
    syncVoicePlayerUI();

    const text = '你好，我是' + (v.name || '这位主播') + '，欢迎来到直播间，今天由我配合大家完成整场直播场控。';
    try {
      const r = await api('/api/action/previewVoice', 'POST', { id: v.id, text });
      VOICE_PLAYER.loading = false;
      if (r.mode === 'audio' && r.url) {
        const a = VOICE_PLAYER.audio;
        a.src = r.url;
        a.playbackRate = VOICE_PLAYER.speed;
        VOICE_PLAYER.mode = 'audio';
        a.onloadedmetadata = () => {
          VOICE_PLAYER.duration = Number.isFinite(a.duration) ? a.duration : 0;
          syncVoicePlayerUI();
        };
        a.ontimeupdate = () => {
          VOICE_PLAYER.currentTime = a.currentTime || 0;
          if (Number.isFinite(a.duration) && a.duration > 0) VOICE_PLAYER.duration = a.duration;
          syncVoicePlayerUI();
        };
        a.onended = () => {
          VOICE_PLAYER.playing = false;
          VOICE_PLAYER.currentTime = 0;
          syncVoicePlayerUI();
        };
        a.onerror = () => {
          VOICE_PLAYER.playing = false;
          VOICE_PLAYER.mode = 'idle';
          syncVoicePlayerUI();
        };
        await a.play();
        VOICE_PLAYER.playing = true;
        syncVoicePlayerUI();
        toast('试听中 · ' + VOICE_PLAYER.speed + 'x');
      } else if (r.mapped === false || !('speechSynthesis' in window)) {
        // 无映射音色明确暂不可试听；WebView 无本地朗读时也不假装已播放
        VOICE_PLAYER.mode = 'idle';
        VOICE_PLAYER.playing = false;
        syncVoicePlayerUI();
        toast(r.reason || '该音色暂不可试听');
      } else {
        VOICE_PLAYER.mode = 'speech';
        VOICE_PLAYER.playing = true;
        syncVoicePlayerUI();
        speakLocal(text, VOICE_PLAYER.speed, () => {
          VOICE_PLAYER.playing = false;
          VOICE_PLAYER.mode = 'idle';
          syncVoicePlayerUI();
        });
        VOICE_PLAYER.speechTimer = setTimeout(() => {
          if (VOICE_PLAYER.mode === 'speech') {
            VOICE_PLAYER.playing = false;
            VOICE_PLAYER.mode = 'idle';
            syncVoicePlayerUI();
          }
        }, 7000);
        toast('已用本地语音播放（参考朗读）');
      }
    } catch (e) {
      VOICE_PLAYER.loading = false;
      VOICE_PLAYER.mode = 'idle';
      VOICE_PLAYER.playing = false;
      syncVoicePlayerUI();
      toast(e.message || '试听失败');
    }
  }

  function openVoiceDisclaimerSheet() {
    openSheet(
      '声音克隆合规与免责声明',
      `
        <div class="rules-sec">
          <h4>1. 声音权属与合法授权</h4>
          <ul>
            <li>您上传或录制的人声样本必须为您本人声音，或已取得声音权利人书面明确授权。</li>
            <li>严禁未经授权复刻明星、公众人物、他人声音用于直播带货、营销或误导性传播。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>2. 内容合规与 AI 标识</h4>
          <ul>
            <li>使用合成语音开展网络直播时，须遵守国家互联网信息服务及各直播平台关于 AI 生成内容的显著标识与日志留存要求。</li>
            <li>不得用于虚假宣传、医疗/收益承诺、欺诈、低俗或其他违法违规用途。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>3. 责任归属</h4>
          <ul>
            <li>因样本来源不合法或违规使用克隆音色引发的侵权纠纷、平台处罚与法律责任，由上传及使用方自行承担。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>4. 克隆使用规则（以克隆页实际规则为准）</h4>
          <ul>
            <li>克隆音色仅供合法合规使用，不得用于违法违规用途。</li>
            <li>每次克隆占用 1 个音色槽位；同一声音支持反复替换 15 次，替换不重复占用槽位。</li>
            <li>不得克隆公众人物、没有版权的音色；仅可克隆本人声音或已获书面授权的声音。</li>
            <li>克隆与替换音频建议 10–15 秒（支持 5–30 秒），内容为本人清晰人声，无背景音乐。</li>
            <li>克隆页支持 mp3 / wav / m4a 三种格式上传。</li>
            <li>因违规使用克隆音色引发的法律责任，由用户自行承担。</li>
          </ul>
        </div>
      `,
      `<button class="m-btn primary block" id="vdOk">我已知晓</button>`,
      () => { $('#vdOk').onclick = closeSheet; }
    );
  }

  /* ---- 3.2 AI 声音克隆（双 Tab：克隆新声音 / 替换已有声音） & 音色库（吸顶倍速试听器） ---- */
  function renderVoicesSub(box) {
    const all = STATE.db.voiceClones || [];
    const clonedVoices = all.filter((v) => v.engine !== '系统内置');
    const builtinVoices = all.filter((v) => v.engine === '系统内置');
    const slot = voiceSlotInfoH5();
    const price = Number(slot.pricePerSlot) || 50;

    if (STATE.voiceView === 'library') {
      const f = STATE.voiceFilter || { language: '全部', dialect: '全部', source: 'all', tag: '全部' };
      const filteredBuiltin = builtinVoices.filter((v) => {
        if (f.language !== '全部' && (v.language || '中文') !== f.language) return false;
        if (f.dialect !== '全部' && (v.dialect || '普通话') !== f.dialect) return false;
        if (f.tag && f.tag !== '全部' && !(Array.isArray(v.tags) && v.tags.includes(f.tag)) && !String(v.style || '').includes(f.tag)) return false;
        return true;
      });
      const playOrder = [...clonedVoices, ...filteredBuiltin];
      if (!VOICE_PLAYER.voiceId && playOrder.length) {
        VOICE_PLAYER.voiceId = playOrder[0].id;
        VOICE_PLAYER.voiceName = playOrder[0].name;
      }
      const curVoice = playOrder.find((x) => x.id === VOICE_PLAYER.voiceId) || playOrder[0] || null;
      const speeds = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5];

      box.innerHTML = `
        <div class="sec-bar" style="padding:2px 2px 8px">
          <div class="sec-bar-left">
            <span class="sec-bar-title">音色试听</span>
            <span class="sec-bar-sub">可拖进度条试听</span>
          </div>
        </div>
        <div class="vc-player">
          <div class="vc-player-top">
            <div class="vc-player-name" id="vpName">${esc(curVoice ? curVoice.name : '请选择音色')}</div>
            <select class="vc-speed-sel" id="vpSpeed" aria-label="试听倍速">
              ${speeds.map((s) => `<option value="${s}" ${Number(VOICE_PLAYER.speed) === s ? 'selected' : ''}>${s.toFixed(s % 1 === 0 ? 1 : (s * 100 % 10 === 0 ? 1 : 2))}x</option>`).join('')}
            </select>
          </div>
          <div class="vc-player-seek">
            <span id="vpCur">${fmtSec(VOICE_PLAYER.currentTime || 0)}</span>
            <input type="range" class="vc-player-range" id="vpRange" min="0" max="100" value="0" ${VOICE_PLAYER.mode === 'audio' && VOICE_PLAYER.duration > 0 ? '' : 'disabled'}>
            <span id="vpDur">${VOICE_PLAYER.duration > 0 ? fmtSec(VOICE_PLAYER.duration) : '--:--'}</span>
          </div>
          <div class="vc-player-ctrl">
            <button class="vc-ctrl-skip" id="vpPrev" title="上一个音色" aria-label="上一个">«</button>
            <button class="vc-ctrl-play" id="vpPlay" title="播放/暂停" aria-label="播放">${VOICE_PLAYER.loading ? '…' : (VOICE_PLAYER.playing ? '❚❚' : '▶')}</button>
            <button class="vc-ctrl-skip" id="vpNext" title="下一个音色" aria-label="下一个">»</button>
          </div>
        </div>

        <div class="sec-bar" style="padding:4px 2px 8px">
          <div class="sec-bar-left">
            <span class="sec-bar-title">用户克隆声音</span>
            <span class="sec-bar-sub">支持编辑与替换</span>
          </div>
          <button class="sec-bar-link" id="libGoCloneBtn">+ 克隆</button>
        </div>
        ${clonedVoices.length ? `
          <div class="vc-lib-group">
            ${clonedVoices.map((v) => {
              const remainRetrain = Math.max(0, 15 - (Number(v.trainCount) || 0));
              // v2.6 P0-2：演示模式（未提交云端、无 providerVoiceId）不标「已就绪」，
              // 只标「本地建档」，避免看起来像已完成真复刻；真复刻完成才标已就绪。
              const badge = v.status === '训练失败'
                ? '<span class="pill danger">训练失败</span>'
                : (v.status === '训练中'
                  ? `<span class="pill warn">复刻中${v.pollCount ? ' · ' + v.pollCount + '次' : ''}</span>`
                  : (v.mode === 'demo'
                    ? '<span class="pill muted">本地建档</span>'
                    : '<span class="pill ok">已就绪</span>'));
              return `
                <div class="vc-lib-row ${VOICE_PLAYER.voiceId === v.id ? 'selected' : ''}" data-vid="${esc(v.id)}" style="flex-direction:column;align-items:stretch;gap:8px">
                  <div style="display:flex;align-items:center;gap:12px">
                    <button class="vc-lib-play" data-try-voice="${esc(v.id)}" aria-label="试听">▶</button>
                    <div class="vc-lib-info" data-try-voice="${esc(v.id)}">
                      <div class="vc-lib-title">${esc(v.name)}</div>
                      <div class="vc-lib-sub">用户克隆 · ${esc(v.language || '中文')} · ${esc(v.dialect || '普通话')} · 剩 ${remainRetrain}/15 次替换</div>
                    </div>
                    ${badge}
                  </div>
                  ${v.failReason ? `<div class="list-card-err" style="margin:0">${esc(v.failReason)}</div>` : ''}
                  ${v.lastPollError ? `<div class="list-card-err" style="margin:0">最近查询异常：${esc(v.lastPollError)}</div>` : ''}
                  <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px">
                    <span style="margin-right:auto;font-size:11.5px;color:var(--ink-3)">${esc(v.status === '训练中' && v.lastPolledAt ? ('上次 ' + timeAgo(v.lastPolledAt)) : (v.duration || '10秒'))}</span>
                    <button class="m-btn sm" data-reclone="${esc(v.id)}">复查</button>
                    <button class="m-btn sm" data-retrain="${esc(v.id)}">再训练 ${Number(v.trainCount) || 0}/15</button>
                    <button class="m-btn sm danger" data-del-voice="${esc(v.id)}">删除</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : `<div style="font-size:12.5px;color:var(--ink-3);line-height:1.65;padding:4px 4px 14px">暂无克隆声音——在「AI 声音克隆」完成一次克隆后展示，支持编辑与替换。</div>`}

        <div class="sec-bar" style="padding:4px 2px 8px">
          <div class="sec-bar-left">
            <span class="sec-bar-title">系统内置声音</span>
            <span class="sec-bar-sub">情感稳定 · 直接选用</span>
          </div>
          <select class="form-select" id="vfLangH5" style="width:auto;min-height:32px;padding:4px 10px;border-radius:999px;font-size:12px">
            <option value="全部" ${f.language === '全部' ? 'selected' : ''}>全部语种</option>
            ${LANGUAGES.map((x) => `<option value="${esc(x)}" ${f.language === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;padding:0 2px">
          <span style="font-size:11.5px;color:var(--ink-3)">共 ${filteredBuiltin.length} 个内置音色</span>
          <select class="form-select" id="vfDialectH5" style="width:auto;min-height:28px;padding:2px 8px;border-radius:999px;font-size:11.5px">
            <option value="全部" ${f.dialect === '全部' ? 'selected' : ''}>全部方言</option>
            ${DIALECTS.map((x) => `<option value="${esc(x)}" ${f.dialect === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;padding:0 2px">
          ${VOICE_SCENE_TAGS.map((t) => `<button type="button" class="pill ${f.tag === t ? 'ok' : 'muted'}" data-voice-tag="${esc(t)}" style="cursor:pointer">${esc(t === '全部' ? '全部场景' : t)}</button>`).join('')}
        </div>
        ${filteredBuiltin.length ? `
          <div class="vc-lib-group">
            ${filteredBuiltin.map((v) => {
              const mapped = v.providerVoices ? Object.keys(v.providerVoices).some((k) => String(v.providerVoices[k] || '').trim()) : true;
              return `
                <div class="vc-lib-row ${VOICE_PLAYER.voiceId === v.id ? 'selected' : ''}" data-vid="${esc(v.id)}">
                  <button class="vc-lib-play" data-try-voice="${esc(v.id)}" aria-label="试听">▶</button>
                  <div class="vc-lib-info" data-try-voice="${esc(v.id)}">
                    <div class="vc-lib-title">${esc(v.name)}</div>
                    <div class="vc-lib-sub">系统内置声音 · ${esc(v.language || '中文')}${v.dialect && v.dialect !== '普通话' ? ' · ' + esc(v.dialect) : ''}</div>
                    ${(v.tags || []).length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">${v.tags.map((t) => `<span class="pill muted" style="font-size:10.5px;padding:1px 7px">${esc(t)}</span>`).join('')}</div>` : ''}
                  </div>
                  ${mapped ? '<span class="pill ok">情感稳定</span>' : '<span class="pill warn">暂不可试听</span>'}
                </div>
              `;
            }).join('')}
          </div>
        ` : '<div class="empty-state">当前语种/方言下暂无内置音色</div>'}
      `;

      syncVoicePlayerUI();

      $('#vpSpeed').onchange = () => {
        VOICE_PLAYER.speed = Number($('#vpSpeed').value) || 1.0;
        if (VOICE_PLAYER.audio) VOICE_PLAYER.audio.playbackRate = VOICE_PLAYER.speed;
      };
      $('#vpRange').oninput = () => {
        if (VOICE_PLAYER.mode !== 'audio' || !(VOICE_PLAYER.duration > 0)) return;
        const target = (Number($('#vpRange').value) || 0) / 10;
        VOICE_PLAYER.audio.currentTime = target;
        VOICE_PLAYER.currentTime = target;
        const curEl = $('#vpCur');
        if (curEl) curEl.textContent = fmtSec(target);
      };
      $('#vpPlay').onclick = () => {
        const v = playOrder.find((x) => x.id === VOICE_PLAYER.voiceId) || playOrder[0];
        if (v) playVoiceInPlayer(v);
      };
      const jumpVoice = (delta) => {
        if (!playOrder.length) return;
        const idx = Math.max(0, playOrder.findIndex((x) => x.id === VOICE_PLAYER.voiceId));
        const next = playOrder[(idx + delta + playOrder.length) % playOrder.length];
        playVoiceInPlayer(next);
      };
      $('#vpPrev').onclick = () => jumpVoice(-1);
      $('#vpNext').onclick = () => jumpVoice(1);
      $('#libGoCloneBtn').onclick = () => { stopVoicePlayer(); STATE.voiceView = 'clone'; STATE.voiceCloneTab = 'new'; renderStudioTab(); };
      $('#vfLangH5').onchange = () => { STATE.voiceFilter.language = $('#vfLangH5').value; renderStudioTab(); };
      $('#vfDialectH5').onchange = () => { STATE.voiceFilter.dialect = $('#vfDialectH5').value; renderStudioTab(); };
      $$('[data-voice-tag]', box).forEach((b) => { b.onclick = () => { STATE.voiceFilter.tag = b.dataset.voiceTag; renderStudioTab(); }; });

      $$('[data-try-voice]', box).forEach((el) => {
        el.onclick = () => {
          const v = all.find((x) => x.id === el.dataset.tryVoice);
          if (v) playVoiceInPlayer(v);
        };
      });
      $$('[data-retrain]', box).forEach((b) => { b.onclick = () => openRetrainSheet(b.dataset.retrain); });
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
      return;
    }

    /* ---- 默认视图：AI 声音克隆双 Tab（克隆新声音 | 替换已有声音） ---- */
    const tab = STATE.voiceCloneTab === 'replace' ? 'replace' : 'new';
    const cap = STATE.voiceCap || {};

    if (tab === 'replace') {
      const target = clonedVoices[0] || null;
      const remain0 = target ? Math.max(0, 15 - (Number(target.trainCount) || 0)) : 0;
      box.innerHTML = `
        <div class="vc-dual-tabs">
          <button class="vc-dual-tab" data-vctab="new">克隆新声音</button>
          <button class="vc-dual-tab active" data-vctab="replace">替换已有声音</button>
        </div>

        ${clonedVoices.length ? `
          <div class="card" style="margin:0 0 14px">
            <div class="form-field">
              <label>选择要替换的克隆声音</label>
              <select class="form-select" id="repVoiceSel">
                ${clonedVoices.map((v) => {
                  const rem = Math.max(0, 15 - (Number(v.trainCount) || 0));
                  return `<option value="${esc(v.id)}" data-rem="${rem}">${esc(v.name)}（剩余 ${rem}/15 次）</option>`;
                }).join('')}
              </select>
            </div>
            <div class="form-field" style="margin-bottom:0">
              <label>新的人声样本（10~15 秒，支持 5~30 秒）</label>
              <div class="vc-upload-drop" id="repDrop">
                <div style="color:var(--ink-3)">${IC.upload}</div>
                <div class="vc-upload-drop-title" id="repDropTitle">点击上传录制好的人声素材</div>
                <div class="vc-upload-drop-sub">支持 mp3 / wav / m4a · 不重复占用槽位</div>
              </div>
              <input type="file" id="repFile" accept="audio/*" style="display:none">
              <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
                <button type="button" class="m-btn sm" id="repRecBtn">● 直接麦克风录音</button>
                <span id="repRecState" style="font-size:12px;color:var(--ink-3)">与原样本同一人声效果更佳</span>
              </div>
              <div id="repPreview" style="margin-top:8px"></div>
            </div>
          </div>
          <button class="m-btn primary block" id="repSubmitBtn" ${remain0 > 0 ? '' : 'disabled'}>开始替换 · 剩余 ${remain0} 次</button>
        ` : `
          <div style="font-size:13px;color:var(--ink-3);line-height:1.7;padding:4px 2px 18px">
            暂无克隆声音——先在上方「克隆新声音」完成一次克隆，之后可在此替换，不重复占用音色槽位。
          </div>
          <button class="m-btn primary block" disabled>开始替换 · 剩余 0 次</button>
        `}
        <button type="button" class="disclaimer-link" id="vcDisclaimerBtn">免责声明</button>
      `;

      $$('[data-vctab]', box).forEach((b) => {
        b.onclick = () => { STATE.voiceCloneTab = b.dataset.vctab; renderStudioTab(); };
      });
      $('#vcDisclaimerBtn').onclick = openVoiceDisclaimerSheet;

      if (clonedVoices.length) {
        let repSample = null;
        const sel = $('#repVoiceSel');
        const subBtn = $('#repSubmitBtn');
        sel.onchange = () => {
          const opt = sel.options[sel.selectedIndex];
          const rem = Number(opt && opt.dataset.rem) || 0;
          subBtn.textContent = '开始替换 · 剩余 ' + rem + ' 次';
          subBtn.disabled = rem <= 0;
        };
        $('#repDrop').onclick = () => $('#repFile').click();
        $('#repFile').onchange = async (e) => {
          const f = e.target.files && e.target.files[0];
          if (!f) return;
          if (f.size > 8 * 1024 * 1024) return toast('文件超过 8MB，请压缩后再传');
          const dataUrl = await blobToDataUrl(f);
          repSample = { dataUrl, ext: (f.name.split('.').pop() || 'mp3').toLowerCase(), seconds: 0 };
          $('#repDropTitle').textContent = '已选择：' + f.name;
          $('#repPreview').innerHTML = `<audio controls src="${dataUrl}" style="width:100%;height:34px"></audio>`;
        };
        attachSampleRecorder({
          btn: $('#repRecBtn'),
          idleText: '● 直接麦克风录音',
          setState: (t) => { if ($('#repRecState')) $('#repRecState').textContent = t; },
          onSample: (s) => {
            repSample = s;
            if ($('#repRecState')) $('#repRecState').textContent = '已录制 ' + s.seconds + ' 秒';
            if ($('#repDropTitle')) $('#repDropTitle').textContent = '已录制麦克风人声（' + s.seconds + ' 秒）';
            if ($('#repPreview')) $('#repPreview').innerHTML = `<audio controls src="${s.dataUrl}" style="width:100%;height:34px"></audio>`;
          },
        });
        subBtn.onclick = async () => {
          if (!repSample) return toast('请先上传或录制新的人声样本');
          subBtn.disabled = true; subBtn.textContent = '提交替换中…';
          try {
            const r = await api('/api/action/retrainVoice', 'POST', {
              id: sel.value,
              sampleDataUrl: repSample.dataUrl,
              sampleExt: repSample.ext,
              sampleSeconds: repSample.seconds,
            });
            toast((r && r.notice) || '声音替换已提交');
            await reloadDB();
          } catch (e) {
            toast(e.message);
            subBtn.disabled = false;
            sel.onchange();
          }
        };
      }
      return;
    }

    /* ---- 克隆新声音 Tab ---- */
    box.innerHTML = `
      <div class="vc-dual-tabs">
        <button class="vc-dual-tab active" data-vctab="new">克隆新声音</button>
        <button class="vc-dual-tab" data-vctab="replace">替换已有声音</button>
      </div>

      <div class="sec-bar" style="padding:2px 2px 8px">
        <div class="sec-bar-left"><span class="sec-bar-title">音色槽位</span></div>
        <button class="sec-bar-link amber" id="btnBuySlotsH5">+ 购买槽位 · ${price}算力/个</button>
      </div>
      <div class="slot-grid" style="margin-bottom:6px">
        <div class="slot-box"><span>声音槽位总数</span><b>${Number(slot.total) || 0}</b></div>
        <div class="slot-box"><span>已用槽位</span><b style="color:var(--brand)">${Number(slot.used) || 0}</b></div>
        <div class="slot-box hot"><span>剩余槽位</span><b>${Number(slot.remain) || 0}</b></div>
      </div>
      <div style="font-size:11.5px;color:var(--ink-3);margin-bottom:12px;padding:0 2px">
        套餐含 ${Number(slot.planVoices) || 0} 个 + 已购 ${Number(slot.purchased) || 0} 个 · 系统内置音色不占槽位 · 单价 ${price} 算力/个
      </div>

      <div class="card" style="margin:0 0 14px">
        <div style="font-size:12.5px;color:var(--ink-3);margin-bottom:12px">ⓘ 录制或上传 10~15 秒人声即可完成克隆（支持 5~30 秒）</div>
        <div class="form-field">
          <label>声音名称</label>
          <input class="form-input" id="vciName" placeholder="名称不要重复">
        </div>
        <div class="form-field">
          <label>声音性别</label>
          <div class="vc-gender-grid">
            <button type="button" class="vc-gender-btn active" data-vgen="男声">男</button>
            <button type="button" class="vc-gender-btn" data-vgen="女声">女</button>
          </div>
        </div>
        <div class="form-field">
          <label>语种</label>
          <select class="form-select" id="vciLang">${LANGUAGES.map((l) => `<option>${esc(l)}</option>`).join('')}</select>
        </div>

        <button type="button" class="adv-toggle" id="vciAdvToggle">
          <span>更多设置（用途：主播 · 方言：普通话）</span>
          <span>展开 ▾</span>
        </button>
        <div id="vciAdvBox" style="display:none">
          <div class="form-row2">
            <div class="form-field">
              <label>用途</label>
              <select class="form-select" id="vciRole"><option>主播</option><option>助播</option><option>通用</option></select>
            </div>
            <div class="form-field">
              <label>方言口音</label>
              <select class="form-select" id="vciDialect">${DIALECTS.map((d) => `<option>${esc(d)}</option>`).join('')}</select>
            </div>
          </div>
        </div>

        <div class="vc-upload-drop" id="vciDrop" style="margin-top:8px">
          <div style="color:var(--ink-3)">${IC.upload}</div>
          <div class="vc-upload-drop-title" id="vciDropTitle">点击上传录制好的人声素材</div>
          <div class="vc-upload-drop-sub">支持 mp3 / wav / m4a · 10~15 秒</div>
        </div>
        <input type="file" id="vciFile" accept="audio/*" style="display:none">
        <div style="display:flex;align-items:center;gap:8px;margin-top:10px">
          <button type="button" class="m-btn sm" id="vciRecBtn">● 直接麦克风录音</button>
          <span id="vciRecState" style="font-size:12px;color:var(--ink-3)">安静环境单人朗读</span>
        </div>
        <div id="vciPreview" style="margin-top:8px"></div>
      </div>

      <button class="m-btn primary block" id="vciSubmitBtn">开始克隆 · 消耗 1 个音色槽位</button>
      <button type="button" class="disclaimer-link" id="vcDisclaimerBtn">免责声明</button>
    `;

    let chosenGender = '男声';
    let sample = null;

    $$('[data-vctab]', box).forEach((b) => {
      b.onclick = () => { STATE.voiceCloneTab = b.dataset.vctab; renderStudioTab(); };
    });
    $('#btnBuySlotsH5').onclick = openBuyVoiceSlotSheet;
    $('#vcDisclaimerBtn').onclick = openVoiceDisclaimerSheet;

    $$('[data-vgen]', box).forEach((b) => {
      b.onclick = () => {
        chosenGender = b.dataset.vgen;
        $$('[data-vgen]', box).forEach((x) => x.classList.toggle('active', x === b));
      };
    });

    $('#vciAdvToggle').onclick = () => {
      const ab = $('#vciAdvBox');
      const show = ab.style.display === 'none';
      ab.style.display = show ? 'block' : 'none';
      $('#vciAdvToggle').lastElementChild.textContent = show ? '收起 ▴' : '展开 ▾';
    };

    $('#vciDrop').onclick = () => $('#vciFile').click();
    $('#vciFile').onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) return toast('文件超过 8MB，请压缩后再传');
      const dataUrl = await blobToDataUrl(f);
      sample = { dataUrl, ext: (f.name.split('.').pop() || 'mp3').toLowerCase(), seconds: 0 };
      $('#vciDropTitle').textContent = '已选择：' + f.name;
      $('#vciRecState').textContent = '已就绪';
      $('#vciPreview').innerHTML = `<audio controls src="${dataUrl}" style="width:100%;height:34px"></audio>`;
    };

    attachSampleRecorder({
      btn: $('#vciRecBtn'),
      idleText: '● 直接麦克风录音',
      setState: (t) => { if ($('#vciRecState')) $('#vciRecState').textContent = t; },
      tickSuffix: (sec) => (sec > 30 ? '（建议 10~15 秒）' : ''),
      onSample: (s) => {
        sample = s;
        if ($('#vciRecState')) $('#vciRecState').textContent = '已录制 ' + s.seconds + ' 秒';
        if ($('#vciDropTitle')) $('#vciDropTitle').textContent = '已录制麦克风人声（' + s.seconds + ' 秒）';
        if ($('#vciPreview')) $('#vciPreview').innerHTML = `<audio controls src="${s.dataUrl}" style="width:100%;height:34px"></audio>`;
      },
    });

    $('#vciSubmitBtn').onclick = async () => {
      const name = $('#vciName').value.trim();
      if (!name) return toast('请填写声音名称');
      if (cap.real && !sample) return toast('请先录制或上传 10~15 秒人声样本');
      const btn = $('#vciSubmitBtn');
      btn.disabled = true; btn.textContent = cap.real ? '提交云端复刻…' : '正在提交…';
      try {
        const r = await api('/api/action/trainVoice', 'POST', {
          name,
          role: ($('#vciRole') && $('#vciRole').value) || '主播',
          gender: chosenGender,
          language: ($('#vciLang') && $('#vciLang').value) || '中文',
          dialect: ($('#vciDialect') && $('#vciDialect').value) || '普通话',
          sampleDataUrl: sample ? sample.dataUrl : '',
          sampleExt: sample ? sample.ext : '',
          sampleSeconds: sample ? sample.seconds : 0,
          denoise: true,
        });
        toast(r.item && r.item.status === '训练失败'
          ? ('复刻失败：' + (r.item.failReason || '未知原因'))
          : (r.mode === 'real' ? '已提交云端复刻，可在「音色库」查看进度' : '音色已建档，可在「音色库」查看'));
        STATE.voiceView = 'library';
        await reloadDB();
      } catch (e) {
        toast(e.message);
        btn.disabled = false; btn.textContent = '开始克隆 · 消耗 1 个音色槽位';
      }
    };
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

  /** 浏览器本地朗读（参考朗读，支持倍速） */
  function speakLocal(text, rate, onEnd) {
    if (!('speechSynthesis' in window)) { toast('当前浏览器不支持语音朗读'); if (onEnd) onEnd(); return; }
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = Math.min(2.0, Math.max(0.5, Number(rate) || 1.02));
      if (typeof onEnd === 'function') { u.onend = onEnd; u.onerror = onEnd; }
      speechSynthesis.speak(u);
    } catch (e) { if (onEnd) onEnd(); }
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

        const recCtrl = attachSampleRecorder({
          btn: $('#vcRec'),
          idleText: '● 开始录音',
          setState: (t) => { if ($('#vcRecState')) $('#vcRecState').textContent = t; },
          tickSuffix: (sec) => (sec > 30 ? '（超长，建议 10s 左右）' : ''),
          onSample: (s) => {
            sample = s;
            if ($('#vcRecState')) $('#vcRecState').textContent = '已录制 ' + s.seconds + ' 秒';
            if ($('#vcPreview')) $('#vcPreview').innerHTML = `<audio controls src="${s.dataUrl}" style="width:100%;height:34px"></audio>`;
          },
        });

        $('#vcCancel').onclick = () => { recCtrl.cancel(); closeSheet(); };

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
                ${(pr.rules || pr.afterSales) ? `<div style="font-size:12px;color:var(--ink-3);margin-top:4px;line-height:1.5">${pr.rules ? '核销：' + esc(cut(pr.rules, 80)) : ''}${pr.rules && pr.afterSales ? ' · ' : ''}${pr.afterSales ? '售后：' + esc(cut(pr.afterSales, 80)) : ''}</div>` : ''}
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
            taskId: (activeTask() && activeTask().id) || '',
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
          <label>核销规则（团购/本地场景必填）</label>
          <textarea class="form-input" id="pdRules" rows="2" placeholder="如：下单后生成核销码，30 天内有效">${esc(p.rules || '')}</textarea>
        </div>
        <div class="form-field">
          <label>售后信息</label>
          <textarea class="form-input" id="pdAfterSales" rows="2" placeholder="如：七天无理由，过期自动退">${esc(p.afterSales || '')}</textarea>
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
              rules: $('#pdRules').value.trim(),
              afterSales: $('#pdAfterSales').value.trim(),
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

  async function copyTextH5(text, okMsg) {
    const val = String(text || '');
    if (!val) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
        toast(okMsg || '已复制');
        return;
      }
    } catch (e) { /* fallback below */ }
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(okMsg || '已复制');
    } catch (e) {
      toast('请长按手动复制');
    }
    document.body.removeChild(ta);
  }

  function safeImgSrcH5(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    if (/^(\/[^/]|https?:\/\/)/i.test(s)) return s;
    return '';
  }

  /** v2.6 P1-3：推荐注册二维码保存文件名（纯函数，便于测试） */
  function referralQrFileName(brandName) {
    const name = String(brandName || '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 20);
    return name ? ('邀请二维码-' + name + '.svg') : '邀请二维码.svg';
  }

  /** v2.6 P1-3：把二维码 SVG 存为文件下载；返回是否已触发下载 */
  function saveQrSvgH5(svg, filename) {
    const s = String(svg || '');
    if (!s) return false;
    try {
      const blob = new Blob([s], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || '邀请二维码.svg';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch (e) { return false; }
  }

  function qrSvgH5(text) {
    const s = String(text || '').trim();
    if (!s || !window.QrLite || typeof window.QrLite.toSvg !== 'function') return '';
    try {
      return window.QrLite.toSvg(s, { cell: 6, margin: 2, dark: '#0f172a', light: '#ffffff' });
    } catch (e) {
      return '';
    }
  }

  function openAccountSwitchSheet() {
    const ctx = STATE.ctx || {};
    const user = ctx.user || {};
    const tenant = ctx.tenant || {};
    const rawAcc = user.phone || user.username || '';
    openSheet(
      '切换账号',
      `
        <div class="card" style="margin:0 0 12px">
          <div style="font-size:12px;color:var(--ink-3);margin-bottom:6px">当前登录账号</div>
          <div style="display:flex;align-items:center;gap:12px">
            <div class="voice-avatar" style="width:42px;height:42px;font-size:16px;border-radius:14px">${esc((user.name || user.username || 'U').slice(0, 1))}</div>
            <div style="flex:1;min-width:0">
              <div style="font-size:15px;font-weight:700">${esc(user.name || user.username || '商户账号')}</div>
              <div style="font-size:12px;color:var(--ink-3);margin-top:2px">${esc(maskAccount(rawAcc))} · ${esc(tenant.name || '平台控制台')}</div>
            </div>
            <span class="pill ok">使用中</span>
          </div>
        </div>
        <div style="font-size:12.5px;color:var(--ink-3);line-height:1.65;padding:0 2px">
          切换其他门店或子账号将退出当前登录态并返回登录页；如有多门店管理需求，也可前往 PC 管理后台统一切换。
        </div>
      `,
      `
        <button class="m-btn block" id="accSwCancel">取消</button>
        <button class="m-btn primary block" id="accSwConfirm">退出并切换账号</button>
      `,
      () => {
        $('#accSwCancel').onclick = closeSheet;
        $('#accSwConfirm').onclick = () => { closeSheet(); doLogout(); };
      }
    );
  }

  // 客服联系方式分行显示：默认「微信 LKYSYS001 · 电话 18874413798」拆成微信一行、电话一行，
  // 每行独占一个 div 且不再用 break-all，避免电话号码被截断拆到两行中间。
  // 只有一段联系方式（如单个微信号/单个电话）时返回一行，不强行拆分。
  function supportContactLinesH5(contact) {
    const raw = String(contact || '').trim();
    if (!raw) return [];
    let lines = raw.split(/\r?\n|·|•|\|/).map((s) => s.trim()).filter(Boolean);
    if (lines.length === 1) {
      const m = raw.match(/^(.+?)\s+(电话|手机|热线)\s*[:：]?\s*(.+)$/);
      if (m) lines = [m[1].trim(), (m[2] + ' ' + m[3]).trim()];
    }
    return lines.length ? lines : [raw];
  }

  function openSpecialistSheet() {
    const br = STATE.brand || (STATE.ctx && STATE.ctx.brand) || {};
    const bName = br.name || '智讯云播';
    const contact = String(br.supportContact || '').trim();
    // 后端品牌默认已下发平台微信二维码（lib/brand.js cleanSupportQrUrl）；前端再兜底一层，
    // 兼容旧缓存/未走 publicBrandView 的品牌数据，有联系方式时始终展示专员微信扫码图。
    const qrImg = safeImgSrcH5(br.supportQrUrl) || (contact ? '/img/support-qr.png' : '');
    const qrFallback = (!qrImg && contact && contact.length <= 140) ? qrSvgH5(contact) : '';
    const contactLines = supportContactLinesH5(contact);
    openSheet(
      '客户专员',
      `
        <div class="qr-card">
          <div style="font-size:15px;font-weight:700;color:var(--ink)">${esc(bName)} 专属服务顾问</div>
          <div style="font-size:12.5px;color:var(--ink-3);margin-top:4px">开播配置指导 · 卡密/算力开通 · 声卡接声协助</div>
          ${qrImg ? `
            <div class="qr-frame"><img src="${esc(qrImg)}" alt="客户专员二维码"></div>
            <div style="font-size:12px;color:var(--ink-3)">微信扫一扫或截图识别添加专员</div>
          ` : (qrFallback ? `
            <div class="qr-frame">${qrFallback}</div>
            <div style="font-size:12px;color:var(--ink-3)">扫码获取联系方式，或直接点击下方复制</div>
          ` : `
            <div style="margin:14px 0;padding:14px;border-radius:12px;background:var(--bg-2);font-size:12.5px;color:var(--ink-3)">
              暂未添加客户专员信息
              <div style="font-size:12px;margin-top:4px">添加后这里会显示二维码与联系方式。</div>
            </div>
          `)}
          ${contact ? `
            <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--bg-2);display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left">
              <div style="min-width:0">
                <div style="font-size:11px;color:var(--ink-3)">客服热线 / 微信</div>
                ${contactLines.map((line) => '<div style="font-size:14px;font-weight:700;color:var(--ink);line-height:1.6;word-break:normal;overflow-wrap:anywhere">' + esc(line) + '</div>').join('')}
              </div>
              <button class="m-btn sm primary" id="spCopyBtn">复制</button>
            </div>
          ` : ''}
        </div>
      `,
      `<button class="m-btn block" id="spCloseBtn">关闭</button>`,
      () => {
        $('#spCloseBtn').onclick = closeSheet;
        const cp = $('#spCopyBtn');
        if (cp) cp.onclick = () => copyTextH5(contact, '已复制联系方式');
      }
    );
  }

  function openReferralSheet() {
    const ctx = STATE.ctx || {};
    const user = ctx.user || {};
    const tenant = ctx.tenant || {};
    const br = STATE.brand || ctx.brand || {};
    const regOpen = br.allowSelfRegister === true && br.maintenance !== true;
    const baseUrl = location.origin + '/app.html';
    const qs = new URLSearchParams();
    if (br.code) qs.set('brand', br.code);
    if (tenant.id) qs.set('ref', tenant.id);
    const inviteUrl = baseUrl + (qs.toString() ? '?' + qs.toString() : '');
    const qrSvg = qrSvgH5(inviteUrl);
    const contact = String(br.supportContact || '').trim();

    openSheet(
      '推荐注册',
      `
        <div class="qr-card">
          <div style="font-size:15px;font-weight:700;color:var(--ink)">邀请好友体验 ${esc(br.name || '智讯云播')}</div>
          <div style="font-size:12.5px;color:var(--ink-3);margin-top:4px">推荐人：${esc(user.name || user.username || '当前商户')}${tenant.name ? ' · ' + esc(tenant.name) : ''}</div>
          ${qrSvg ? `<div class="qr-frame">${qrSvg}</div>` : ''}
          <div style="margin-top:8px;padding:9px 10px;border-radius:10px;background:var(--bg-2);font-size:11.5px;color:var(--ink-2);word-break:break-all;text-align:left">${esc(inviteUrl)}</div>
          <div style="margin-top:10px;font-size:12px;color:${regOpen ? 'var(--ok)' : 'var(--ink-3)'};line-height:1.6;text-align:left">
            ${regOpen
              ? '✓ 当前已开启自助注册试用，好友扫码即可在线开通体验账号。'
              : ('ⓘ 当前平台采用人工开户模式，暂未开放自助注册；好友扫码可访问登录入口，如需开通新账号请联系客户专员' + (contact ? '（' + esc(contact) + '）' : '') + '。')}
          </div>
        </div>
      `,
      `
        <button class="m-btn block" id="refCloseBtn">关闭</button>
        ${qrSvg ? '<button class="m-btn block" id="refSaveBtn">保存二维码</button>' : ''}
        <button class="m-btn primary block" id="refCopyBtn">复制邀请链接</button>
      `,
      () => {
        $('#refCloseBtn').onclick = closeSheet;
        const saveBtn = $('#refSaveBtn');
        if (saveBtn) saveBtn.onclick = () => {
          const ok = saveQrSvgH5(qrSvg, referralQrFileName(br.name));
          toast(ok ? '二维码已保存' : '保存失败，请长按二维码另存');
        };
        $('#refCopyBtn').onclick = () => copyTextH5(inviteUrl, '邀请链接已复制');
      }
    );
  }

  function openSessionReviewH5(sessionId) {
    return api('/api/action/sessionReview', 'POST', { id: sessionId }).then((d) => {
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
              const r = await api('/api/action/replaySession', 'POST', { id: sessionId, autoStart: true });
              if (r && r.item) STATE.activeTaskId = r.item.id;
              closeSheet();
              toast('已复播开播');
              await reloadDB();
              switchTab('live');
            } catch (err) { toast(err.message); }
          };
        }
      );
    }).catch((err) => toast(err.message));
  }

  function openBizHubSheet() {
    const ctx = STATE.ctx || {};
    const user = ctx.user || {};
    const isAdmin = ['平台超管', '超级管理员', '企业管理员'].includes(user.role);
    const auth = STATE.db.realNameAuth || {};
    const social = STATE.db.socialAccounts || [];
    const cards = STATE.db.cardKeys || [];
    const sessions = STATE.db.liveSessions || [];
    const ledgers = STATE.db.ledgers || [];

    openSheet(
      '账单、实名与授权',
      `
        <div class="card" style="margin:0 0 10px">
          <div class="card-head">
            <span class="card-title">${IC.card} 余额明细 & 联系开通</span>
            <button class="card-more" id="bhWalletBtn">余额明细 ›</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <button class="m-btn sm primary" id="bhRechargeBtn">${IC.zap} 联系开通 / 兑换码</button>
            <button class="m-btn sm" id="bhStatementBtn">${IC.chart} 完整对账单</button>
          </div>
        </div>

        <div class="card" style="margin:0 0 10px">
          <div class="card-head">
            <span class="card-title">${IC.shield} 企业实名认证</span>
            <span class="pill ${auth.status === '已认证' ? 'ok' : (auth.status === '已驳回' ? 'danger' : 'muted')}">${esc(auth.status || '未认证')}</span>
          </div>
          <div style="font-size:12.5px;color:var(--ink-2);line-height:1.6">
            ${auth.enterpriseName ? esc(auth.enterpriseName) + ' · ' : ''}证件号加密存储、脱敏展示。
            ${auth.status === '已驳回' && auth.reviewReason ? '<br><span style="color:var(--danger)">驳回原因：' + esc(auth.reviewReason) + '</span>' : ''}
          </div>
          <button class="m-btn sm block" id="bhRealNameBtn" style="margin-top:8px">${auth.status === '已驳回' ? '修改后重新提交' : '填写 / 查看认证资料'}</button>
        </div>

        <div class="card" style="margin:0 0 10px">
          <div class="card-head">
            <span class="card-title">${IC.link} 平台授权（抖音 OAuth）</span>
            <span class="pill ${social.length ? 'ok' : 'muted'}">${social.length ? '已绑定 ' + social.length + ' 个' : '未绑定'}</span>
          </div>
          <div style="font-size:12.5px;color:var(--ink-2);line-height:1.55">开播无需绑定，在 AI 直播页贴直播间链接即可接弹幕；授权仅用于获客与私信令牌。</div>
          <button class="m-btn sm block" id="bhPlatformAuthBtn" style="margin-top:8px">绑定 / 管理抖音账号</button>
        </div>

        <div class="card" style="margin:0 0 10px">
          <div class="card-head">
            <span class="card-title">${IC.ticket} 卡密夹（共 ${cards.length} 张）</span>
            ${(STATE.ctx && STATE.ctx.isPlatform) ? `<button class="card-more" id="bhGenCardsBtn">+ 批量生卡</button><button class="card-more" id="bhPackageCardsBtn">+ 套餐码</button>` : `<button class="card-more" id="bhRedeemLink">去兑换 ›</button>`}
          </div>
          ${cards.length ? cards.slice(0, 5).map((c) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 8px;border-radius:8px;background:var(--bg-2);margin-bottom:5px;font-size:12px">
              <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                <code style="font-weight:700">${esc(c.code)}</code>
                <span style="color:var(--ink-3);margin-left:6px">${esc(c.product)} +${c.quota}${esc(c.unit)}</span>
              </div>
              <span class="pill ${c.status === '未使用' ? 'ok' : 'muted'}">${esc(c.status)}</span>
            </div>
          `).join('') : '<div style="font-size:12px;color:var(--ink-3)">暂无持卡记录</div>'}
        </div>

        ${sessions.length ? `
          <div class="card" style="margin:0 0 10px">
            <div class="card-title" style="margin-bottom:8px">最近场次结算</div>
            ${sessions.slice(0, 4).map((s) => {
              const sm = s.summary || {};
              return `
                <div class="list-card" style="margin-bottom:7px;padding:10px">
                  <div class="list-card-top" style="margin-bottom:2px">
                    <span class="list-card-title" style="font-size:12.5px">${esc(s.task)} (${esc(s.platform || '直播')})</span>
                    <span class="pill ok">-${s.hours} 小时</span>
                  </div>
                  <div style="font-size:11.5px;color:var(--ink-3)">计费 ${s.minutes} 分 · 口播 ${sm.totalPlays != null ? sm.totalPlays : '-'} · 弹幕 ${sm.chatsCount != null ? sm.chatsCount : '-'} · ${fmtTime(s.endedAt)}</div>
                  <div style="display:flex;gap:6px;margin-top:6px">
                    <button class="m-btn sm" data-h5-srev="${esc(s.id)}">${IC.chart} 复盘</button>
                    <button class="m-btn sm primary" data-h5-srep="${esc(s.id)}">${IC.repeat} 一键复播</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        <div class="card" style="margin:0">
          <div class="card-title" style="margin-bottom:6px">最近账单流水</div>
          ${ledgers.length ? ledgers.slice(0, 6).map((l) => `
            <div style="display:flex;justify-content:space-between;padding:7px 2px;border-bottom:1px solid var(--line);font-size:12px">
              <div style="min-width:0;padding-right:8px">
                <div style="color:var(--ink)">${esc(l.reason || l.type)}${l.bizType ? ` <span class="pill muted" style="font-size:10.5px;padding:0 5px">${esc(l.bizType)}</span>` : ''}</div>
                <div style="font-size:11px;color:var(--ink-3)">${fmtTime(l.createdAt)}</div>
              </div>
              <b style="white-space:nowrap;color:${l.direction === '收入' ? 'var(--ok)' : 'var(--danger)'}">
                ${l.direction === '收入' ? '+' : '-'}${l.amount} ${esc(l.type)}
              </b>
            </div>
          `).join('') : '<div style="font-size:12px;color:var(--ink-3)">暂无账单流水</div>'}
        </div>
      `,
      `<button class="m-btn block" id="bhCloseBtn">关闭</button>`,
      (body) => {
        $('#bhCloseBtn').onclick = closeSheet;
        $('#bhWalletBtn').onclick = openWalletOverviewSheet;
        $('#bhRechargeBtn').onclick = openRechargeSheet;
        $('#bhStatementBtn').onclick = openStatementSheet;
        $('#bhRealNameBtn').onclick = openRealNameSheet;
        $('#bhPlatformAuthBtn').onclick = openPlatformAuthSheet;
        if ($('#bhGenCardsBtn')) $('#bhGenCardsBtn').onclick = openGenerateCardsSheet;
        if ($('#bhPackageCardsBtn')) $('#bhPackageCardsBtn').onclick = openGeneratePackageCardsSheet;
        if ($('#bhRedeemLink')) $('#bhRedeemLink').onclick = openRedeemSheet;
        $$('[data-h5-srev]', body).forEach((b) => { b.onclick = () => openSessionReviewH5(b.dataset.h5Srev); });
        $$('[data-h5-srep]', body).forEach((b) => {
          b.onclick = async () => {
            try {
              const r = await api('/api/action/replaySession', 'POST', { id: b.dataset.h5Srep, autoStart: false });
              if (r && r.item) STATE.activeTaskId = r.item.id;
              closeSheet();
              toast(r.msg || '已复制原场次任务');
              await reloadDB();
              switchTab('live');
            } catch (err) { toast(err.message); }
          };
        });
      }
    );
  }

  /* ---- APP 壳版本精确比对 + 新版本小红点 + H5 热更新提示 ---- */
  function seenWebNoticeKey(v) {
    if (!v || !v.webChangelog) return '';
    const ver = String(v.webVersion || '').trim();
    const stamp = String(v.webUpdatedAt || '').trim();
    const snippet = String(v.webChangelog || '').trim().slice(0, 120);
    return ver + '|' + (stamp || snippet);
  }

  function readSeenWebNoticeKey() {
    try { return localStorage.getItem('h5_seen_web_notice') || ''; } catch (e) { return ''; }
  }

  function markWebNoticeSeen(v) {
    const key = seenWebNoticeKey(v);
    if (!key) return;
    try { localStorage.setItem('h5_seen_web_notice', key); } catch (e) { /* ignore */ }
    UPDATE_STATE.hasWebNotice = false;
    UPDATE_STATE.hasAnyBadge = !!(UPDATE_STATE.hasApkUpdate || UPDATE_STATE.hasWebReload || UPDATE_STATE.hasWebNotice);
    syncUpdateBadges();
  }

  function compareSemverH5(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function evaluateUpdateState(v) {
    const data = v || {};
    const shell = (window.ZX_SHELL && window.ZX_SHELL.ENV) || {};
    const inAndroid = !!shell.android;
    const localCode = Number(shell.shellVersionCode) > 0 ? Math.trunc(Number(shell.shellVersionCode)) : 0;
    const localVerName = String(shell.shellVersion || '').trim();
    const remoteCode = Number(data.versionCode) > 0 ? Math.trunc(Number(data.versionCode)) : 0;
    const remoteVerName = String(data.versionName || '').trim();
    const minCode = Number(data.minSupportedVersionCode) > 0 ? Math.trunc(Number(data.minSupportedVersionCode)) : 0;
    const apkPublished = !!(data.enabled && remoteCode > 0 && safeImgSrcH5(data.apkUrl));

    let hasApkUpdate = false;
    if (apkPublished && inAndroid) {
      if (localCode > 0) {
        hasApkUpdate = remoteCode > localCode;
      } else if (localVerName && remoteVerName) {
        // 兼容老版本 Android 壳（未注入 getVersionCode）
        hasApkUpdate = compareSemverH5(remoteVerName, localVerName) > 0;
      } else {
        hasApkUpdate = true;
      }
    }
    const forceApkUpdate = !!(hasApkUpdate && (data.forceUpdate === true || (localCode > 0 && minCode > 0 && localCode < minCode)));

    const wb = String(data.webBuild || '').trim();
    if (!UPDATE_STATE.bootWebBuild && wb) UPDATE_STATE.bootWebBuild = wb;
    const hasWebReload = !!(UPDATE_STATE.bootWebBuild && wb && wb !== UPDATE_STATE.bootWebBuild);

    const nKey = seenWebNoticeKey(data);
    const hasWebNotice = !!(nKey && nKey !== readSeenWebNoticeKey());

    UPDATE_STATE.loaded = true;
    UPDATE_STATE.remote = data;
    UPDATE_STATE.inAndroidShell = inAndroid;
    UPDATE_STATE.localCode = localCode;
    UPDATE_STATE.localVerName = localVerName;
    UPDATE_STATE.hasApkUpdate = hasApkUpdate;
    UPDATE_STATE.forceApkUpdate = forceApkUpdate;
    UPDATE_STATE.hasWebReload = hasWebReload;
    UPDATE_STATE.hasWebNotice = hasWebNotice;
    UPDATE_STATE.hasAnyBadge = !!(hasApkUpdate || hasWebReload || hasWebNotice);
    UPDATE_STATE.lastCheckedAt = Date.now();
    return UPDATE_STATE;
  }

  function updateSummarySubtextH5() {
    const r = UPDATE_STATE.remote || {};
    if (UPDATE_STATE.hasApkUpdate) {
      return '发现新版本 ' + (r.versionName ? ('v' + r.versionName) : ('code ' + (r.versionCode || ''))) + '，点此升级';
    }
    if (UPDATE_STATE.hasWebReload) {
      return '发现新版本 ' + (r.webVersion ? ('v' + r.webVersion) : '页面') + '，点击刷新生效';
    }
    if (UPDATE_STATE.hasWebNotice) {
      return '功能已更新' + (r.webVersion ? (' v' + r.webVersion) : '') + '，点此查看说明';
    }
    return '主题外观、账号安全与检查更新';
  }

  function syncUpdateBadges() {
    const show = !!UPDATE_STATE.hasAnyBadge;
    const tabDot = $('#tabMineUpdDot');
    if (tabDot) tabDot.style.display = show ? 'block' : 'none';
    const rowDot = $('#mineSettingsDot');
    if (rowDot) rowDot.style.display = show ? 'inline-flex' : 'none';
    const rowSub = $('#mineSettingsSub');
    if (rowSub) {
      rowSub.textContent = updateSummarySubtextH5();
      rowSub.style.color = show ? '#dc2626' : '';
    }
    const verDot = $('#mineVerDot');
    if (verDot) verDot.style.display = show ? 'inline-block' : 'none';
  }

  function isBroadcastActiveH5() {
    return (STATE.db.liveTasks || []).some((t) => t && t.status === '直播中');
  }

  function triggerApkDownloadH5(v) {
    const apkHref = safeImgSrcH5(v && v.apkUrl);
    if (!apkHref) { toast('安装包地址未配置'); return; }
    if (window.ZX_SHELL && typeof window.ZX_SHELL.startUpdate === 'function') {
      const ok = window.ZX_SHELL.startUpdate({
        versionCode: v.versionCode,
        versionName: v.versionName,
        changelog: v.changelog,
        apkUrl: apkHref,
        forceUpdate: !!UPDATE_STATE.forceApkUpdate,
      });
      if (ok) {
        toast('已开始后台下载更新，请在通知栏查看进度');
        if (!UPDATE_STATE.forceApkUpdate) closeSheet(true);
        return;
      }
    }
    window.open(apkHref, '_blank', 'noopener');
  }

  function openWebUpdatePromptSheet(v, needReload) {
    const verLabel = v.webVersion ? ('v' + v.webVersion) : '新版';
    const notes = String(v.webChangelog || '').trim();
    openSheet(
      needReload ? ('发现新版本 ' + verLabel) : ('功能已更新 · ' + verLabel),
      `
        <div class="card" style="margin:0">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
            <b>${needReload ? '新页面已就绪（无需重装 APK）' : ('欢迎使用 ' + esc(verLabel))}</b>
            <span class="pill ok">热更新</span>
          </div>
          <div style="font-size:13px;color:var(--ink-2);white-space:pre-wrap;line-height:1.7">${esc(notes || '服务端已部署最新功能与体验优化，点击下方按钮立即刷新生效。')}</div>
        </div>
      `,
      needReload
        ? `<button class="m-btn block" id="webUpdLater">稍后刷新</button><button class="m-btn primary block" id="webUpdNow">立即刷新生效</button>`
        : `<button class="m-btn primary block" id="webUpdOk">我知道了</button>`,
      () => {
        if (needReload) {
          $('#webUpdLater').onclick = () => closeSheet(false);
          $('#webUpdNow').onclick = () => {
            markWebNoticeSeen(v);
            location.reload();
          };
        } else {
          $('#webUpdOk').onclick = () => {
            markWebNoticeSeen(v);
            closeSheet(false);
          };
        }
      }
    );
  }

  function openForceApkSheet(v) {
    const label = v.versionName ? ('v' + v.versionName) : ('code ' + (Number(v.versionCode) || 0));
    openSheet(
      '发现重要版本更新 · ' + label,
      `
        <div class="card" style="margin:0">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
            <b>${esc(label)}</b>
            <span class="pill danger">必须升级</span>
          </div>
          <div style="font-size:12px;color:var(--ink-3);margin-bottom:8px">
            当前已安装：${esc(UPDATE_STATE.localVerName ? ('v' + UPDATE_STATE.localVerName) : '旧版')}${UPDATE_STATE.localCode > 0 ? (' (code ' + UPDATE_STATE.localCode + ')') : ''} → 最新 code ${Number(v.versionCode) || 0}
          </div>
          <div style="font-size:13px;color:var(--ink-2);white-space:pre-wrap;line-height:1.7">${esc(v.changelog || '包含重要稳定性与安全更新，请升级后继续使用。')}</div>
        </div>
      `,
      `<button class="m-btn primary block" id="forceUpdGo">立即升级</button>`,
      () => {
        $('#forceUpdGo').onclick = () => triggerApkDownloadH5(v);
      },
      { locked: true }
    );
  }

  async function pollAppVersionH5(opts) {
    const o = opts || {};
    const nowMs = Date.now();
    if (!o.force && UPDATE_STATE.lastCheckedAt && (nowMs - UPDATE_STATE.lastCheckedAt < 60000)) {
      return UPDATE_STATE;
    }
    try {
      const r = await api('/api/app/version', 'GET');
      const st = evaluateUpdateState(r || {});
      syncUpdateBadges();

      if (o.autoPrompt && STATE.token && !STATE.mustChange) {
        const mask = $('#sheetMask');
        const sheetOpen = mask && !mask.classList.contains('hidden');
        if (!sheetOpen) {
          if (st.forceApkUpdate) {
            openForceApkSheet(st.remote);
          } else if (st.hasWebReload && !isBroadcastActiveH5() && st.promptedReloadBuild !== st.remote.webBuild) {
            st.promptedReloadBuild = st.remote.webBuild;
            openWebUpdatePromptSheet(st.remote, true);
          } else if (st.hasWebNotice && !isBroadcastActiveH5()) {
            const nk = seenWebNoticeKey(st.remote);
            if (nk && st.promptedNoticeKey !== nk) {
              st.promptedNoticeKey = nk;
              openWebUpdatePromptSheet(st.remote, false);
            }
          }
        }
      }
      return st;
    } catch (e) {
      return UPDATE_STATE;
    }
  }

  async function checkAppUpdateH5() {
    toast('正在检查最新版本…');
    try {
      const r = await api('/api/app/version', 'GET');
      const v = r || {};
      const st = evaluateUpdateState(v);
      syncUpdateBadges();

      const apkHref = safeImgSrcH5(v.apkUrl);
      const apkPublished = !!(v.enabled && Number(v.versionCode) > 0 && apkHref);
      const webVerLabel = v.webVersion ? ('v' + v.webVersion) : '当前版本';
      const remoteApkLabel = v.versionName ? ('v' + v.versionName) : ('code ' + (Number(v.versionCode) || 0));
      const localApkLabel = (st.localVerName ? ('v' + st.localVerName) : '未知') + (st.localCode > 0 ? (' (code ' + st.localCode + ')') : '');

      const webPill = st.hasWebReload
        ? '<span class="pill warn">有新版可刷新</span>'
        : (st.hasWebNotice ? '<span class="pill ok">有新功能说明</span>' : '<span class="pill ok">已是最新</span>');

      let apkSection = '';
      if (st.inAndroidShell) {
        if (!apkPublished) {
          apkSection = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              <b>Android 客户端</b>
              <span class="pill ok">已是最新</span>
            </div>
            <div style="font-size:12.5px;color:var(--ink-2)">已安装版本：${esc(localApkLabel)} · 暂未发布更新的安装包。</div>
          `;
        } else if (st.hasApkUpdate) {
          apkSection = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
              <b>Android 客户端 · ${esc(remoteApkLabel)}</b>
              <span class="pill ${st.forceApkUpdate ? 'danger' : 'warn'}">${st.forceApkUpdate ? '必须升级' : '发现新版本'}</span>
            </div>
            <div style="font-size:12px;color:var(--ink-3);margin-bottom:6px">
              当前已安装：${esc(localApkLabel)} → 最新：${esc(remoteApkLabel)} (code ${Number(v.versionCode) || 0})
            </div>
            <div style="font-size:12.5px;color:var(--ink-2);white-space:pre-wrap;line-height:1.65">${esc(v.changelog || '常规体验优化与稳定性提升。')}</div>
          `;
        } else {
          apkSection = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              <b>Android 客户端</b>
              <span class="pill ok">✓ 已是最新版本</span>
            </div>
            <div style="font-size:12.5px;color:var(--ink-2)">当前已安装：${esc(localApkLabel)}，与线上最新 ${esc(remoteApkLabel)} (code ${Number(v.versionCode) || 0}) 一致。</div>
          `;
        }
      } else {
        apkSection = `
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
            <b>Android 客户端</b>
            <span class="pill muted">${apkPublished ? ('最新 ' + esc(remoteApkLabel)) : '网页模式'}</span>
          </div>
          <div style="font-size:12.5px;color:var(--ink-2);line-height:1.6">
            ${apkPublished
              ? ('当前为浏览器访问。如需锁屏保活与悬浮控场球，可下载安装 Android 客户端 ' + esc(remoteApkLabel) + ' (code ' + (Number(v.versionCode) || 0) + ')。' + (v.changelog ? ('<div style="margin-top:6px;white-space:pre-wrap;color:var(--ink-3)">' + esc(v.changelog) + '</div>') : ''))
              : '当前为浏览器访问，暂未发布 Android 安装包。'}
          </div>
        `;
      }

      const footBtns = [];
      if (!st.forceApkUpdate) footBtns.push('<button class="m-btn block" id="verClose">关闭</button>');
      if (st.hasWebReload) footBtns.push('<button class="m-btn primary block" id="verReloadWeb">立即刷新页面</button>');
      if (st.hasApkUpdate && apkPublished) {
        footBtns.push('<button class="m-btn primary block" id="verUpgradeApk">立即升级 APP</button>');
      } else if (!st.inAndroidShell && apkPublished) {
        footBtns.push(`<a class="m-btn primary block" href="${esc(apkHref)}" target="_blank" rel="noopener" style="text-decoration:none">下载 Android 版</a>`);
      }

      /* v2.6 P1-2：商户语言 + 带版本号（H5 与 APK 分开说，不混在一起） */
      const webBody = st.hasWebReload
        ? '服务端已发布新版页面，点击下方「立即刷新页面」即可体验。'
        : ((st.hasWebNotice && v.webChangelog) ? v.webChangelog : ('已是最新版本 ' + webVerLabel + '，无需重新下载安装包。'));

      openSheet(
        st.hasApkUpdate ? ('发现新版本 ' + remoteApkLabel) : (st.hasWebReload ? ('发现新版本 ' + webVerLabel) : ('已是最新版本 ' + webVerLabel)),
        `
          <div class="card" style="margin:0 0 10px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
              <b>页面功能（H5）· ${esc(webVerLabel)}</b>
              ${webPill}
            </div>
            <div style="font-size:12.5px;color:var(--ink-2);white-space:pre-wrap;line-height:1.65">${esc(webBody)}</div>
          </div>
          <div class="card" style="margin:0">${apkSection}</div>
        `,
        footBtns.join(''),
        () => {
          if (st.hasWebNotice && !st.hasWebReload) markWebNoticeSeen(v);
          const closeEl = $('#verClose');
          if (closeEl) closeEl.onclick = () => closeSheet(false);
          const reloadEl = $('#verReloadWeb');
          if (reloadEl) reloadEl.onclick = () => { markWebNoticeSeen(v); location.reload(); };
          const upgEl = $('#verUpgradeApk');
          if (upgEl) upgEl.onclick = () => triggerApkDownloadH5(v);
        },
        { locked: st.forceApkUpdate }
      );
    } catch (e) {
      toast('检查更新失败：' + (e.message || e));
    }
  }

  /** v2.6 P1-2：「2026-12-07」→「12月7日修改」（纯函数，便于测试；与 lib/legal-docs.js 同口径） */
  function formatLegalUpdatedLabel(iso) {
    const s = String(iso || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const d = new Date(s + 'T00:00:00.000Z');
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return '';
    const m = s.split('-');
    return Number(m[1]) + '月' + Number(m[2]) + '日修改';
  }

  /** v2.6 P1-2：用户协议 / 隐私政策修改日期（服务端 /api/legal，失败时不显示假日期） */
  async function loadLegalMetaH5() {
    if (STATE.legalMeta) return STATE.legalMeta;
    try {
      const d = await api('/api/legal', 'GET');
      STATE.legalMeta = d || {};
    } catch (e) { STATE.legalMeta = {}; }
    return STATE.legalMeta;
  }

  function legalDateLabelH5(key) {
    const meta = STATE.legalMeta || {};
    const doc = meta[key] || {};
    if (doc.updatedLabel) return doc.updatedLabel;
    if (doc.updatedAt) return formatLegalUpdatedLabel(doc.updatedAt);
    return '';
  }

  function openUserAgreementSheet() {
    const br = STATE.brand || (STATE.ctx && STATE.ctx.brand) || {};
    openSheet(
      '用户协议',
      `
        <div style="font-size:12px;color:var(--ink-3);margin-bottom:10px" id="legalUaDate">${esc(legalDateLabelH5('userAgreement') || '修改日期加载中…')}</div>
        <div class="rules-sec">
          <h4>一、服务内容</h4>
          <ul>
            <li>智讯云播为商户提供直播话术生成、声音克隆、AI 直播播控等服务，具体功能以当前开通的版本为准。</li>
            <li>服务依赖网络与第三方直播平台，平台规则或网络原因导致的中断，平台会尽力恢复。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>二、账号与安全</h4>
          <ul>
            <li>账号仅供本企业使用，请妥善保管登录密码；使用初始密码登录后须按提示修改。</li>
            <li>实名证件号、授权令牌等敏感信息在服务端加密存储并脱敏展示。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>三、合规使用</h4>
          <ul>
            <li>话术与直播内容须遵守法律法规与直播平台规范，不得含有违禁词、虚假宣传与导流话术。</li>
            <li>违规内容一经发现，平台有权下线相关话术或暂停播控服务。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>四、算力与计费</h4>
          <ul>
            <li>算力按实际使用扣减（话术改写、语音合成、开播消耗等），卡密兑换后计入余额。</li>
            <li>价格以购买 / 兑换页展示为准，兑换成功后不支持退回。</li>
          </ul>
        </div>
        <div class="rules-sec">
          <h4>五、责任</h4>
          <ul>
            <li>商户对自行上传的商品信息、话术内容与直播行为负责，因内容不实引发的纠纷由商户自行承担。</li>
          </ul>
        </div>
        ${br.icpNote ? `<div style="font-size:11.5px;color:var(--ink-3);text-align:center;margin-top:8px">${esc(br.icpNote)}</div>` : ''}
      `,
      `<button class="m-btn primary block" id="uaClose">知道了</button>`,
      () => {
        $('#uaClose').onclick = closeSheet;
        loadLegalMetaH5().then(() => {
          const el = $('#legalUaDate');
          if (el) el.textContent = legalDateLabelH5('userAgreement') || '修改日期暂未公布';
        });
      }
    );
  }

  function openPrivacyPolicySheet() {
    const br = STATE.brand || (STATE.ctx && STATE.ctx.brand) || {};
    openSheet(
      '隐私政策',
      `
        <div style="font-size:12px;color:var(--ink-3);margin-bottom:10px" id="legalPpDate">${esc(legalDateLabelH5('privacyPolicy') || '修改日期加载中…')}</div>
        <div class="rules-sec">
          <h4>数据与隐私保护</h4>
          <ul>
            <li>实名证件号、授权令牌等敏感字段在服务端加密存储并脱敏展示。</li>
            <li>人声样本仅用于当前企业账号下的音色复刻与合成预览，不跨企业共享。</li>
            <li>您可随时在「音色库」删除已克隆音色，远端音色将同步清理。</li>
            <li>话术生成记录保留 90 天，超期由服务端自动清理；您也可随时在话术历史页清空记录。</li>
            <li>您的业务数据不出售、不共享给无关第三方；法律法规另有要求时除外。</li>
          </ul>
        </div>
        ${br.icpNote ? `<div style="font-size:11.5px;color:var(--ink-3);text-align:center;margin-top:8px">${esc(br.icpNote)}</div>` : ''}
      `,
      `<button class="m-btn primary block" id="ppClose">知道了</button>`,
      () => {
        $('#ppClose').onclick = closeSheet;
        loadLegalMetaH5().then(() => {
          const el = $('#legalPpDate');
          if (el) el.textContent = legalDateLabelH5('privacyPolicy') || '修改日期暂未公布';
        });
      }
    );
  }

  function openHelpSheet() {
    const br = STATE.brand || (STATE.ctx && STATE.ctx.brand) || {};
    openSheet(
      '使用帮助',
      `
        <div class="rules-sec">
          <h4>快速排查</h4>
          <ul>
            <li>无声音：请先检查手机静音键与媒体音量，或重新点击播放解除浏览器自动播放拦截。</li>
            <li>无弹幕：抖音填直播间链接采集（待真机实测）、B站贴链接、快手用电脑伴侣；以页面显示的已采条数为准，未采到不算接通。</li>
          </ul>
        </div>
        ${br.icpNote ? `<div style="font-size:11.5px;color:var(--ink-3);text-align:center;margin-top:8px">${esc(br.icpNote)}</div>` : ''}
      `,
      `<button class="m-btn primary block" id="hpClose">知道了</button>`,
      () => { $('#hpClose').onclick = closeSheet; }
    );
  }

  function openSettingsSheet() {
    const isDark = STATE.theme === 'dark';
    openSheet(
      '设置',
      `
        <div class="card" style="margin:0 0 12px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
            <div>
              <div style="font-size:14px;font-weight:700">界面主题</div>
              <div style="font-size:12px;color:var(--ink-3);margin-top:2px">默认浅色卡片风，支持切换深色夜播模式</div>
            </div>
            <div style="display:flex;gap:6px">
              <button type="button" class="m-btn sm ${!isDark ? 'primary' : ''}" id="setThemeLight">${IC.sun} 浅色</button>
              <button type="button" class="m-btn sm ${isDark ? 'primary' : ''}" id="setThemeDark">${IC.moon} 深色</button>
            </div>
          </div>
        </div>

        <div class="card" style="margin:0 0 12px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
            <div>
              <div style="font-size:14px;font-weight:700" id="setVerMain">当前版本 加载中…</div>
              <div style="font-size:12px;color:var(--ink-3);margin-top:2px" id="setVerSub">正在读取版本信息…</div>
            </div>
            <button class="m-btn sm" id="setVerCheckBtn">${IC.refresh} 检查更新</button>
          </div>
        </div>

        <div class="card" style="margin:0 0 12px">
          <div class="card-title" style="margin-bottom:10px">账号与安全</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <button class="m-btn sm" id="minePwdBtn">${IC.lock} 修改登录密码</button>
            <button class="m-btn sm" id="mineSwitchAccBtn">${IC.swap} 切换账号</button>
            <button class="m-btn sm" id="mineVerBtn" style="position:relative">${IC.refresh} 检查更新<i class="upd-dot-corner" id="mineVerDot" style="display:${UPDATE_STATE.hasAnyBadge ? 'inline-block' : 'none'}"></i></button>
          </div>
        </div>

        <div class="card" style="margin:0 0 12px">
          <div class="card-title" style="margin-bottom:10px">协议、隐私与帮助</div>
          <button class="mine-menu-row" id="mineAgreementBtn" style="width:100%">
            <span class="mine-menu-ico amber">${IC.fileText}</span>
            <span class="mine-menu-text">
              <b>用户协议</b>
              <small id="mineAgreementDate">修改日期加载中…</small>
            </span>
            <span class="mine-menu-arrow">›</span>
          </button>
          <button class="mine-menu-row" id="minePrivacyBtn" style="width:100%">
            <span class="mine-menu-ico mint">${IC.shield}</span>
            <span class="mine-menu-text">
              <b>隐私政策</b>
              <small id="minePrivacyDate">修改日期加载中…</small>
            </span>
            <span class="mine-menu-arrow">›</span>
          </button>
          <button class="mine-menu-row" id="mineHelpBtn" style="width:100%">
            <span class="mine-menu-ico violet">${IC.list}</span>
            <span class="mine-menu-text">
              <b>使用帮助</b>
              <small>无声音 / 无弹幕快速排查</small>
            </span>
            <span class="mine-menu-arrow">›</span>
          </button>
        </div>

        <div class="card" style="margin:0 0 12px">
          <div class="card-title" style="margin-bottom:10px">客户端与运维工具</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <button class="m-btn sm" id="mineClientsBtn">${IC.download} 客户端与声卡接声</button>
            <button class="m-btn sm" id="mineCapsBtn">${IC.phone} 弹幕接入说明</button>
            <button class="m-btn sm" id="minePreflightBtn">${IC.list} 今日自检 & 模板</button>
            <button class="m-btn sm" id="mineDisclaimerBtn">${IC.fileText} 声音免责声明</button>
            ${floatingBallAvailable() ? `<button class="m-btn sm" id="mineFloatBtn">悬浮控场球</button>` : ''}
            ${(STATE.ctx && STATE.ctx.isPlatform) ? `<button class="m-btn sm" id="mineResetDemoBtn">${IC.refresh} 恢复演示数据（平台超管）</button>` : ''}
          </div>
        </div>

        <div style="display:flex;gap:8px">
          <a class="m-btn sm block" href="/" style="text-decoration:none">${IC.monitor} 切回 PC 管理后台</a>
          <button class="m-btn sm block danger" id="mineLogoutBtn">退出登录</button>
        </div>
      `,
      `<button class="m-btn block" id="setCloseBtn">关闭</button>`,
      () => {
        $('#setCloseBtn').onclick = closeSheet;
        const syncBtns = () => {
          const dk = STATE.theme === 'dark';
          $('#setThemeLight').classList.toggle('primary', !dk);
          $('#setThemeDark').classList.toggle('primary', dk);
        };
        $('#setThemeLight').onclick = () => { applyH5Theme('light'); syncBtns(); toast('已切换浅色主题'); };
        $('#setThemeDark').onclick = () => { applyH5Theme('dark'); syncBtns(); toast('已切换深色夜播主题'); };
        $('#minePwdBtn').onclick = openChangePwdSheet;
        $('#mineSwitchAccBtn').onclick = openAccountSwitchSheet;
        $('#mineVerBtn').onclick = checkAppUpdateH5;
        $('#setVerCheckBtn').onclick = checkAppUpdateH5;
        $('#mineAgreementBtn').onclick = openUserAgreementSheet;
        $('#minePrivacyBtn').onclick = openPrivacyPolicySheet;
        $('#mineHelpBtn').onclick = openHelpSheet;
        /* v2.6 P1-2：设置页版本行（服务端真实版本，H5 与 APK 分开显示）与协议修改日期 */
        (async () => {
          try {
            const v = await api('/api/app/version', 'GET');
            const main = $('#setVerMain');
            const sub = $('#setVerSub');
            if (!main || !sub) return;
            const web = String((v && v.webVersion) || '').trim();
            main.textContent = web ? ('当前版本 v' + web) : '当前版本';
            const apk = (v && v.enabled && Number(v.versionCode) > 0)
              ? ('Android 客户端 v' + String(v.versionName || '').trim() + ' (code ' + Number(v.versionCode) + ')')
              : 'Android 客户端：暂未发布安装包';
            sub.textContent = (web ? ('页面版本（H5）v' + web) : '页面版本（H5）') + ' · ' + apk;
          } catch (e) {
            const sub = $('#setVerSub');
            if (sub) sub.textContent = '版本信息读取失败，请点「检查更新」重试';
          }
        })();
        loadLegalMetaH5().then(() => {
          const ua = $('#mineAgreementDate');
          if (ua) ua.textContent = legalDateLabelH5('userAgreement') || '修改日期暂未公布';
          const pp = $('#minePrivacyDate');
          if (pp) pp.textContent = legalDateLabelH5('privacyPolicy') || '修改日期暂未公布';
        });
        $('#mineClientsBtn').onclick = openClientsSheet;
        $('#mineCapsBtn').onclick = openPlatformCapsSheet;
        $('#minePreflightBtn').onclick = openPreflightTemplateSheet;
        $('#mineDisclaimerBtn').onclick = openVoiceDisclaimerSheet;
        $('#mineLogoutBtn').onclick = () => { closeSheet(); doLogout(); };
        if ($('#mineFloatBtn')) $('#mineFloatBtn').onclick = async () => {
          try {
            const show = confirm('确定开启/更新 Android 悬浮提词控场球？（切到抖音/快手App外挂播控）');
            if (window.ZX_SHELL && window.ZX_SHELL.toggleFloating) {
              const ok = window.ZX_SHELL.toggleFloating(show, activeTask() ? activeTask().name : '直播中');
              toast(ok ? '已请求原生壳开启/更新悬浮控场球' : '悬浮球需 Android 壳环境，当前环境不支持');
            } else {
              toast('悬浮球需 Android 壳环境，当前环境不支持');
            }
          } catch (e) { toast(e.message); }
        };
        const resetBtn = $('#mineResetDemoBtn');
        if (resetBtn) {
          resetBtn.onclick = async () => {
            if (!confirm('确认恢复初始演示数据？当前企业数据将被覆盖。')) return;
            if (!confirm('再次确认：恢复将覆盖当前企业全部业务数据且不可恢复，确定继续？')) return;
            try {
              stopWsClient();
              await api('/api/action/resetDemo', 'POST', {});
              closeSheet();
              toast('已恢复初始直播演示数据集');
              await reloadDB();
            } catch (e) { toast(e.message); }
          };
        }
      }
    );
  }

  function renderMineTab() {
    const vp = $('#viewport');
    const ctx = STATE.ctx || {};
    const user = ctx.user || {};
    const tenant = ctx.tenant || {};
    const bal = ctx.balances || {};
    const seats = STATE.db.liveSeats || [];
    const activeSeatsCount = seats.filter((s) => s.status === '已激活').length;
    const authStatus = (STATE.db.realNameAuth || {}).status || '未认证';
    const rawAcc = user.phone || user.username || '';
    const subAcc = maskAccount(rawAcc);
    const computeVal = Math.round(Number(bal['算力'] || 0));

    vp.innerHTML = `
      <div class="mine-topbar">
        <div class="mine-topbar-title">我的</div>
        <div class="mine-topbar-mid">${esc(tenant.name || '')}</div>
        <button class="mine-topbar-right" id="mineSwitchTopBtn" title="切换账号" aria-label="切换账号">${IC.swap}</button>
      </div>

      <div class="mine-profile">
        <div class="mine-profile-name">${esc(user.name || user.username || '商户账号')}</div>
        <div class="mine-profile-sub">
          ${esc(subAcc)}${user.role ? ' · ' + esc(user.role) : ''}${tenant.expired ? ' · 已到期，开播已暂停（可兑换恢复）' : (tenant.daysLeft != null ? ` · ${tenant.plan === '试用' ? '试用' : '有效期'}剩 ${tenant.daysLeft} 天` : '')}
        </div>
      </div>

      ${ctx.isPlatform ? '' : balanceBarHTML()}
      <div class="mine-asset-grid">
        <div class="mine-asset-card" id="mineComputeCard" style="cursor:pointer">
          <div class="mine-asset-label">${IC.zap} 算力余额</div>
          <div class="mine-asset-num amber">${computeVal}</div>
          <button class="mine-asset-btn mint" id="mineRedeemQuickBtn">卡密兑换</button>
        </div>
        <div class="mine-asset-card" id="mineSeatCard" style="cursor:pointer">
          <div class="mine-asset-label">${IC.store} 直播位</div>
          <div class="mine-asset-num">${activeSeatsCount}<small>个激活</small></div>
          <button class="mine-asset-btn blue" id="mineSeatManageBtn">管理直播位</button>
        </div>
      </div>

      <div class="mine-menu">
        <button class="mine-menu-row" id="mineLiveRulesBtn">
          <span class="mine-menu-ico amber">${IC.shield}</span>
          <span class="mine-menu-text">
            <b>抖音直播规范</b>
            <small>查看最新平台直播规范要求</small>
          </span>
          <span class="mine-menu-arrow">›</span>
        </button>

        <button class="mine-menu-row" id="mineSpecialistBtn">
          <span class="mine-menu-ico mint">${IC.qr}</span>
          <span class="mine-menu-text">
            <b>客户专员</b>
            <small>专属顾问指导 · 扫码添加</small>
          </span>
          <span class="mine-menu-arrow">›</span>
        </button>

        <button class="mine-menu-row" id="mineReferralBtn">
          <span class="mine-menu-ico violet">${IC.userPlus}</span>
          <span class="mine-menu-text">
            <b>推荐注册</b>
            <small>邀请好友使用直播助手</small>
          </span>
          <span class="mine-menu-arrow">›</span>
        </button>

        <button class="mine-menu-row" id="mineBizHubBtn">
          <span class="mine-menu-ico blue">${IC.chart}</span>
          <span class="mine-menu-text">
            <b>账单与认证</b>
            <small>对账流水 · 实名 ${esc(authStatus)} · 平台授权</small>
          </span>
          <span class="mine-menu-arrow">›</span>
        </button>

        <button class="mine-menu-row" id="mineSettingsBtn">
          <span class="mine-menu-ico slate">${IC.gear}</span>
          <span class="mine-menu-text">
            <b>设置</b>
            <small id="mineSettingsSub" style="${UPDATE_STATE.hasAnyBadge ? 'color:#dc2626' : ''}">${esc(updateSummarySubtextH5())}</small>
          </span>
          <span class="upd-pill" id="mineSettingsDot" style="display:${UPDATE_STATE.hasAnyBadge ? 'inline-flex' : 'none'}">NEW</span>
          <span class="mine-menu-arrow">›</span>
        </button>
      </div>
    `;

    bindBalanceBar(vp);
    $('#mineSwitchTopBtn').onclick = openAccountSwitchSheet;
    $('#mineComputeCard').onclick = (e) => {
      if (e.target && e.target.closest('#mineRedeemQuickBtn')) return;
      openWalletOverviewSheet();
    };
    $('#mineRedeemQuickBtn').onclick = (e) => { e.stopPropagation(); openRedeemSheet(); };
    $('#mineSeatCard').onclick = (e) => {
      if (e.target && e.target.closest('#mineSeatManageBtn')) return;
      openSeatManageSheet();
    };
    $('#mineSeatManageBtn').onclick = (e) => { e.stopPropagation(); openSeatManageSheet(); };
    $('#mineLiveRulesBtn').onclick = openLiveRulesSheet;
    $('#mineSpecialistBtn').onclick = openSpecialistSheet;
    $('#mineReferralBtn').onclick = openReferralSheet;
    $('#mineBizHubBtn').onclick = openBizHubSheet;
    $('#mineSettingsBtn').onclick = openSettingsSheet;
  }

  /* ==========================================================================
     公共业务抽屉（卡密兑换 / 批量制卡 / 位卡核销 / 对账单 / 平台能力 / 通知 / 改密 / 开通租户）
     ========================================================================== */

  function openBalanceDetail(type) {
    const t = type || '直播时长';
    openSheet(
      '余额明细 · ' + t,
      '<div id="balDetailBody" style="padding:8px 0;color:var(--ink-3)">加载中…</div>',
      '<button class="m-btn block" id="balDetailClose">关闭</button>',
      async () => {
        const closeBtn = $('#balDetailClose');
        if (closeBtn) closeBtn.onclick = closeSheet;
        const box = $('#balDetailBody');
        try {
          const r = await api('/api/ledgers?type=' + encodeURIComponent(t) + '&limit=20', 'GET');
          const d = (r && Array.isArray(r.items)) ? r : ((r && r.data) || {});
          const items = d.items || [];
          const comp = d.composition || [];
          const html = (comp.length
            ? '<div style="margin-bottom:10px;font-size:12.5px;color:var(--ink-3)">构成：' + comp.map((c) => esc(c.label) + ' ' + esc(c.amount)).join(' · ') + '</div>'
            : '') +
            (items.length
              ? '<table style="width:100%;border-collapse:collapse;font-size:12.5px">' +
                '<tr style="text-align:left;border-bottom:1px solid var(--line);color:var(--ink-3)"><th style="padding:6px 2px">时间</th><th>方向</th><th>金额</th><th>原因</th></tr>' +
                items.map((x) => {
                  const at = x.at ? (String(x.at).slice(0, 10) + ' ' + String(x.at).slice(11, 16)) : '—';
                  const signed = Number(x.signed || 0);
                  return '<tr style="border-bottom:1px solid var(--line)">' +
                    '<td style="padding:6px 2px;white-space:nowrap;color:var(--ink-2)">' + esc(at) + '</td>' +
                    '<td>' + esc(x.direction || '') + '</td>' +
                    '<td style="font-weight:700;white-space:nowrap;color:' + (signed >= 0 ? 'var(--ok)' : 'var(--danger)') + '">' + (signed >= 0 ? '+' : '') + esc(signed) + (redeemBalanceText(x.balanceBefore, x.balanceAfter) ? '<div style="font-size:11px;font-weight:400;color:var(--ink-3)">余额 ' + esc(redeemBalanceText(x.balanceBefore, x.balanceAfter)) + '</div>' : '') + '</td>' +
                    '<td style="max-width:160px;overflow:hidden;text-overflow:ellipsis;color:var(--ink)">' + esc(x.reason || '') + '</td>' +
                  '</tr>';
                }).join('') +
                '</table>'
              : '<div style="padding:18px 0;text-align:center;color:var(--ink-3);font-size:13px">暂无 ' + esc(t) + ' 变动流水</div>') +
            (items.length < (d.total || 0)
              ? '<div style="margin-top:8px;font-size:12px;color:var(--ink-3)">仅显示最近 ' + items.length + ' / ' + Number(d.total || 0) + ' 条，完整记录请查看「完整对账单」</div>'
              : '') +
            (d.migratedNoDetail
              ? '<div style="margin-top:8px;color:var(--warn);font-size:12px">↳ 余额含历史迁移数据，无明细流水</div>'
              : '');
          if (box) box.innerHTML = html;
        } catch (e) {
          if (box) box.innerHTML = '<div style="color:var(--danger)">加载失败：' + esc(e && e.message ? e.message : e) + '</div>';
        }
      }
    );
  }

  /** v2.6 P1-4：兑换记录余额变化文案「0→50」；老记录无前后余额时返回空串（纯函数，便于测试） */
  function redeemBalanceText(before, after) {
    if (before == null || after == null || before === '' || after === '') return '';
    return String(before) + '→' + String(after);
  }

    function openRedeemSheet() {
    const unused = (STATE.db.cardKeys || []).filter((c) => c.status === '未使用');
    const seats = STATE.db.liveSeats || [];
    openSheet(
      '兑换套餐码 / 时长 / 合成字数',
      `
        <div class="form-field">
          <label>卡密编号</label>
          <input class="form-input" id="shCardCode" value="" placeholder="输入平台提供的 ZX-P-... 或 XM-... 兑换码">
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
        ` : '<div class="empty-state" style="padding:10px">暂无未使用卡密，卡密由平台发放，拿到卡号后在此兑换</div>'}
        <div style="margin-top:14px;border-top:1px solid var(--line);padding-top:10px">
          <div style="font-size:13px;font-weight:700;margin-bottom:8px">兑换记录</div>
          <div id="rdHistBody" style="font-size:12.5px;color:var(--ink-3)">加载中…</div>
        </div>
      `,
      `<button class="m-btn block" id="rdCancel">取消</button><button class="m-btn primary block" id="rdOk">立即核销兑换</button>`,
      (body) => {
        $$('[data-fill-c]', body).forEach((b) => {
          b.onclick = () => { $('#shCardCode').value = b.dataset.fillC; };
        });
        /* v2.6 P1-4：卡密兑换记录（时间 / +到账 / 兑换前后余额），分页 +「没有更多了」 */
        let histOffset = 0;
        const histLimit = 20;
        const loadHist = async (append) => {
          const wrap = $('#rdHistBody');
          if (!wrap) return;
          try {
            const d = await api('/api/cards/redeem-records?limit=' + histLimit + '&offset=' + (append ? histOffset : 0), 'GET');
            const items = Array.isArray(d.items) ? d.items : [];
            if (!append) { histOffset = 0; wrap.innerHTML = ''; }
            if (!items.length && !append) {
              wrap.innerHTML = '<div class="empty-state">暂无兑换记录<br><span style="font-size:12px">兑换卡密后，这里会显示时间、到账与兑换前后余额</span></div>';
              return;
            }
            histOffset += items.length;
            wrap.insertAdjacentHTML('beforeend', items.map((r) => {
              const balTxt = redeemBalanceText(r.balanceBefore, r.balanceAfter);
              return '<div style="display:flex;justify-content:space-between;gap:8px;padding:8px 2px;border-bottom:1px solid var(--line)">' +
                '<div style="min-width:0">' +
                  '<div style="color:var(--ink)">卡密兑换 ' + esc(r.cardCode || '') + (r.seatName ? ' · ' + esc(r.seatName) : '') + '</div>' +
                  '<div style="font-size:11px;color:var(--ink-3);margin-top:2px">' + esc(fmtTime(r.at)) + ' · ' + esc(r.product || '') + '</div>' +
                '</div>' +
                '<div style="text-align:right;white-space:nowrap">' +
                  '<b style="color:var(--ok)">+' + esc(r.amount) + ' ' + esc(r.unit || '') + '</b>' +
                  (balTxt ? '<div style="font-size:11px;color:var(--ink-3);margin-top:2px">余额 ' + esc(balTxt) + '</div>' : '<div style="font-size:11px;color:var(--ink-3);margin-top:2px">余额 —</div>') +
                '</div>' +
              '</div>';
            }).join(''));
            const more = wrap.querySelector('#rdHistMore');
            if (more) more.remove();
            const noMore = wrap.querySelector('#rdHistEnd');
            if (noMore) noMore.remove();
            if (d.hasMore) {
              wrap.insertAdjacentHTML('beforeend', '<button class="m-btn sm block" id="rdHistMore" style="margin-top:8px">加载更多</button>');
              const btn = wrap.querySelector('#rdHistMore');
              if (btn) btn.onclick = () => loadHist(true);
            } else if (histOffset > 0) {
              wrap.insertAdjacentHTML('beforeend', '<div id="rdHistEnd" style="margin-top:8px;font-size:12px;color:var(--ink-3);text-align:center">没有更多了</div>');
            }
          } catch (e) {
            if (!append) wrap.innerHTML = '<div style="color:var(--danger)">加载失败：' + esc(e && e.message ? e.message : e) + '</div>';
          }
        };
        loadHist(false);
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
      '批量生成卡密（平台超管发卡）',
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

  async function openGeneratePackageCardsSheet() {
    try {
      const overview = await api('/api/platform/overview');
      const tenants = overview.tenants || [];
      openSheet('指定企业 · 发放套餐码', `<div class="form-field"><label>指定企业</label><select class="form-select" id="pcTenant"><option value="">选择企业账户</option>${tenants.filter(t => t.id !== 'platform').map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></div>
        <div class="form-field"><label>已审核套餐</label><select class="form-select" id="pcPackage"><option value="">请先选择企业</option></select><small id="pcBrandHint"></small></div>
        <div class="form-field"><label>收款凭证号或发放事由</label><input class="form-input" id="pcNote" placeholder="填写内部收款流水号；请勿粘贴敏感支付凭据"></div>
        <div class="form-field"><label>张数（1–100）</label><input class="form-input" id="pcCount" type="number" value="1" min="1" max="100"></div>
        <div class="hint-card">套餐码仅限所选企业兑换；平台必须先核对收款与价格。未通过成本审核的套餐即使显示也会被服务端拒绝发码；发码前请核对目标企业品牌套餐。</div>`, `<button class="m-btn" id="pcCancel">关闭</button><button class="m-btn primary" id="pcIssue">确认发码</button>`, () => {
        $('#pcCancel').onclick = closeSheet;
        $('#pcTenant').onchange = async () => {
          const tid = $('#pcTenant').value;
          const pick = $('#pcPackage'); pick.innerHTML = '<option value="">加载中…</option>';
          if (!tid) { pick.innerHTML = '<option value="">请先选择企业</option>'; return; }
          try {
            const d = await api('/api/platform/package-catalog?tenantId=' + encodeURIComponent(tid));
            if ($('#pcTenant').value !== tid) return;
            $('#pcBrandHint').textContent = '所属品牌：' + (d.brand?.name || '默认品牌');
            pick.innerHTML = '<option value="">选择已审核套餐</option>' + (d.packages || []).map(x =>
              '<option value="' + esc(x.id) + '"' + (x.purchasable ? '' : ' disabled') + '>' + esc(x.name) + ' · ¥' + esc(x.priceYuan) + (x.purchasable ? '' : '（价格待审核）') + '</option>').join('');
          } catch (e) { pick.innerHTML = '<option value="">读取失败</option>'; toast(e.message); }
        };
        $('#pcIssue').onclick = async () => {
          try {
            const r = await api('/api/action/generatePackageCards', 'POST', {
              tenantId: $('#pcTenant').value, packageId: $('#pcPackage').value,
              note: $('#pcNote').value.trim(), count: Number($('#pcCount').value),
            });
            $('#sheetBody').innerHTML = '<div class="mono-pre">' + esc(r.content || '') + '</div>';
            $('#sheetFoot').innerHTML = '<button class="m-btn block" id="pcDone">完成</button>';
            $('#pcDone').onclick = async () => { closeSheet(); await reloadDB(); };
          } catch (e) { toast(e.message); }
        };
      });
    } catch (e) { toast(e.message); }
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
      `<button class="m-btn block" id="scClose">关闭</button>${(STATE.ctx && STATE.ctx.isPlatform) ? '<button class="m-btn primary block" id="scIssue">+ 派发新位卡</button>' : ''}`,
      (body) => {
        $('#scClose').onclick = closeSheet;
        if ($('#scIssue')) $('#scIssue').onclick = async () => {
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
    const contact = String((STATE.brand && STATE.brand.supportContact) || '').trim();
    let pkgs = [];
    try { const d = await api('/api/pay/packages'); pkgs = (d && d.packages) || []; } catch (e) { /* 套餐列表失败不阻塞联系开通说明 */ }
    const pkgHTML = pkgs.length ? pkgs.map((pk) => {
      const buyable = pk.purchasable === true;
      return `<div class="list-card" style="margin-bottom:8px;padding:12px;${buyable ? '' : 'opacity:.55'}">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(pk.name)}</b><b>¥${esc(pk.priceYuan)}</b></div>
        <div style="font-size:12px;color:var(--ink-3);margin-top:4px">时长 ${pk.liveHours || 0}h · 字数 ${pk.ttsChars || 0} · 算力 ${Number(pk.compute || 0) > 0 ? pk.compute : '不含'} · 有效期 ${pk.days || 0} 天</div>
        <button class="m-btn sm block" style="margin-top:8px" disabled>${buyable ? '联系客服开通（不能在 APP 内付款）' : '暂不可购买：价格与额度待平台审核，请联系客服'}</button>
      </div>`;
    }).join('') : '<div style="font-size:12.5px;color:var(--ink-3)">套餐列表暂时加载不到，请直接联系客服确认。</div>';
    openSheet('联系开通 / 输入兑换码', `<div class="card" style="line-height:1.8;margin-bottom:10px">
      <b>本平台不提供 APP 内自助付款，也没有在线充值。</b><br>
      ${contact ? '请联系客服 <b>' + esc(contact) + '</b> 咨询套餐与收款方式。' : '请联系为你开通账号的平台客服咨询套餐与收款方式（客服联系方式尚未配置到页面上）。'}
      平台确认后向你的企业账户发放专属兑换码；收到码后点下方「输入兑换码」，权益自动到账。
      <div style="font-size:12px;color:var(--ink-3);margin-top:8px">灰色套餐为暂不可购买（价格与额度待平台审核），点了也不会扣款；不要向不明账号转账。</div>
    </div>${pkgHTML}`, `<button class="m-btn" id="rcCancel">关闭</button><button class="m-btn primary" id="rcRedeem">输入兑换码</button>`, () => {
      $('#rcCancel').onclick = closeSheet;
      $('#rcRedeem').onclick = () => { closeSheet(); openRedeemSheet(); };
    });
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
        <div class="form-field"><label>再输一次</label><input class="form-input" id="cpNew2" type="password" placeholder="再次输入新密码"></div>
      `,
      `<button class="m-btn block" id="cpCancel">取消</button><button class="m-btn primary block" id="cpSave">更新密码</button>`,
      () => {
        $('#cpCancel').onclick = closeSheet;
        $('#cpSave').onclick = async () => {
          if ($('#cpNew').value !== $('#cpNew2').value) return toast('两次输入的新密码不一致');
          try {
            const r = await api('/api/change-password', 'POST', {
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
        <div class="form-field"><label>初始密码 *（至少 6 位，可用数字）</label><input class="form-input" id="ntPass" type="password" value="Live@2026init"></div>
      `,
      `<button class="m-btn block" id="ntCancel">取消</button><button class="m-btn primary block" id="ntOk">立即开通</button>`,
      () => {
        $('#ntCancel').onclick = closeSheet;
        $('#ntOk').onclick = async () => {
          try {
            await api('/api/platform/tenants', 'POST', {
              name: $('#ntName').value.trim(),
              adminUsername: $('#ntUser').value.trim(),
              adminPassword: $('#ntPass').value,
              plan: $('#ntPlan').value,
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
  $$('[data-theme-pick]').forEach((b) => {
    b.onclick = () => {
      applyH5Theme(b.dataset.themePick);
      toast(b.dataset.themePick === 'dark' ? '已切换深色夜播主题' : '已切换浅色主题');
    };
  });
  applyH5Theme(STATE.theme);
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

  // 前台恢复时静默检查 H5 热更新 / APK 新版本（60 秒节流，不打断正在开播的任务）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && STATE.token && !STATE.mustChange) {
      pollAppVersionH5({ autoPrompt: true });
    }
  });
  if (window.ZX_SHELL && typeof window.ZX_SHELL.onResume === 'function') {
    window.ZX_SHELL.onResume(() => {
      if (STATE.token && !STATE.mustChange) pollAppVersionH5({ autoPrompt: true });
    });
  }

  // 启动加载
  loadH5Brand();
  reloadDB();
})();
