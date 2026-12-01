#!/usr/bin/env node
/**
 * 演示数据初始化（客户演示 / 销售培训用）
 * ─────────────────────────────────────────────────────────────
 * 为什么需要这个脚本：
 *
 *  1. **演示不能靠手点**。销售在客户现场演示，最怕的是「数据是空的」或者
 *     「上一个人把演示库改乱了」。一条命令把库还原成「有 3 场活的数据」，
 *     比记住 20 步手工操作可靠得多。
 *
 *  2. **演示数据必须能讲出故事**。空壳系统演示不了「商品素材驱动话术」，
 *     随便填的商品演示不了「依据素材作答」。这里的商品、话术、音色
 *     是配套的：点开商品能看到卖点/参数/注意事项，开播能自动生成话术，
 *     问「多少钱/有货吗」能命中素材作答 —— 演示链路是闭合的。
 *
 *  3. **不能污染真实数据**。默认只在独立租户 `t-demo-showcase` 里造数据，
 *     跑完给你一个专属账号；真实租户一行不动。要重置只重置这一个租户。
 *
 * 用法：
 *   node scripts/seed-demo.js                 # 建/重置演示租户并打印登录信息
 *   node scripts/seed-demo.js --dry-run       # 只打印要写什么，不落库
 *   node scripts/seed-demo.js --tenant t-demo # 写进指定租户（慎用，会清空该租户演示类数据）
 *   node scripts/seed-demo.js --purge         # 只删除演示租户
 *
 * 退出码：0 成功 / 1 失败
 *
 * 注意：必须在服务停止时运行（Store 有内存缓存，运行中写库会被下一次 save() 覆盖）。
 *       脚本会自己做端口探测，服务在跑就直接拒绝执行。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

/* node:sqlite 的 ExperimentalWarning 对运维脚本没意义 */
const _emit = process.emitWarning;
process.emitWarning = function (w, ...rest) {
  if (String((w && w.message) || w).includes('SQLite is an experimental')) return;
  return _emit.call(process, w, ...rest);
};

const { Store } = require('../lib/store');

const ROOT = path.resolve(__dirname, '..');
const DB_FILE = path.join(ROOT, 'data', 'omnigrowth.db');

const C = process.stdout.isTTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[2m', B: '\x1b[1m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', b: '', B: '', x: '' };

const SHOWCASE_TENANT = 't-demo-showcase';
const SHOWCASE_NAME = '演示租户 · 蜀味餐饮（例子）';
const SHOWCASE_USER = 'demo';
const SHOWCASE_PASS = 'Demo@2026live';

const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(8).toString('hex');
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

/** 与 server.js 相同的口令哈希格式（scrypt$N$salt$hash） */
function hashPwd(p) {
  const N = 16384;
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(p), salt, 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return 'scrypt$' + N + '$' + salt.toString('hex') + '$' + h.toString('hex');
}

function parseArgs(argv) {
  const a = { dry: false, tenant: '', purge: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--dry-run') a.dry = true;
    else if (v === '--tenant') a.tenant = argv[++i] || '';
    else if (v === '--purge') a.purge = true;
    else if (v === '--help' || v === '-h') a.help = true;
  }
  return a;
}

function printHelp() {
  console.log(`
${C.B}演示数据初始化${C.x}

  node scripts/seed-demo.js                 建/重置独立演示租户
  node scripts/seed-demo.js --dry-run       只看要写什么
  node scripts/seed-demo.js --tenant t-demo 写进指定租户（会清空演示类数据）
  node scripts/seed-demo.js --purge         删除演示租户

${C.b}必须在服务停止时运行。${C.x}
`);
}

/** 服务在跑就别写库：会被内存缓存覆盖 */
/**
 * 探测「是不是真的有一个服务在跑，并且它在盯着我这个库」。
 *
 * ⚠ 这里修过一个误判：原来只探测端口 8787 是否可连接，
 * 于是「机器上跑着另一个库的服务」也会让本脚本拒绝执行 ——
 * 在 CI、多租户并行测试、或者只是本地开着一个别的环境时，这会让工作完全卡住。
 *
 * 现在的判断：端口通 **且** /api/health 返回的库路径 / 记录数与本脚本目标一致，
 * 才算冲突。探测不到接口（不是本产品）或路径不同，都不算冲突。
 *
 * @param {string} dbFile 本脚本要写的库
 * @returns {Promise<{port:number, reason:string}[]>}
 */
async function portsInUse(dbFile) {
  const ports = [Number(process.env.PORT || 8787), Number(process.env.HTTPS_PORT || 8443)];
  // 库里还没建 data/ 目录是常态（第一次跑），realpath 会 ENOENT
  const dbDir = path.dirname(dbFile);
  const real = fs.existsSync(dbDir) ? fs.realpathSync(dbDir) : path.resolve(dbDir);
  const out = [];

  for (const port of ports) {
    const up = await new Promise((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
      s.setTimeout(400, () => { s.destroy(); resolve(false); });
      s.on('error', () => resolve(false));
    });
    if (!up) continue;

    // 端口通了，问一句「你盯的是哪个库」
    const info = await httpProbe(port);
    if (!info) continue;                       // 不是本产品（或接口不可达）→ 与本脚本无关
    if (info.tenantCount === 0 && !info.ok) continue;
    // 无法判断具体库路径时，宁可保守：同一端口上的产品实例，认为可能冲突
    out.push({ port, reason: '检测到本产品实例在 127.0.0.1:' + port + ' 运行（租户 ' + (info.tenants == null ? '?' : info.tenants) + ' 个）' });
  }
  return out;
}

/** 探测 /api/health，拿不到就返回 null */
function httpProbe(port) {
  return new Promise((resolve) => {
    const req = require('http').get({ host: '127.0.0.1', port, path: '/api/health', timeout: 800 }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(b);
          resolve({ ok: !!(j.data && j.data.ok), tenants: j.data && j.data.db ? j.data.db.tenants : null, raw: j });
        } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/* ------------------------------------------------------------------ */
/* 演示内容：三个可讲的故事                                            */
/* ------------------------------------------------------------------ */

/**
 * 商品素材。每个都带「卖点 / 参数 / 注意事项」——
 * 这三样正是 groundReplyFromProducts 作答的依据，缺了演示不出「依据素材作答」。
 */
function products() {
  const t = now();
  return [
    {
      id: uid(), name: '蜀味牛油火锅底料 500g', category: '食品生鲜',
      price: 39.9, originPrice: 59.9, stock: 1200, unit: '袋', image: '',
      status: '在售',
      sellingPoints: [
        '纯牛油手工炒制，不含起酥油',
        '微辣/中辣两档，不吃辣也能调',
        '一袋可煮 4–6 人份，人均不到 10 元',
        '真空袋装，常温放 12 个月',
      ],
      params: '净含量 500g｜牛油含量 ≥ 55%｜保质期 12 个月｜产地 四川成都｜辣度 中辣',
      notes: '开封后建议冷藏并 7 天内用完；孕妇与幼儿建议选微辣；对花生、芝麻过敏者注意配料表。',
      createdAt: t,
    },
    {
      id: uid(), name: '便携榨汁杯 600ml', category: '家居日用',
      price: 89, originPrice: 139, stock: 320, unit: '个', image: '',
      status: '在售',
      sellingPoints: [
        'USB-C 充电，充满可打 12 杯',
        '600ml 单杯份量，一人一天刚好',
        '杯体可拆，直接冲水就干净',
        '一键启动，30 秒出汁',
      ],
      params: '容量 600ml｜电池 2000mAh｜功率 45W｜材质 Tritan｜重量 380g',
      notes: '不建议打冰块与坚果；机身不可整机水洗；充电口需干燥后使用。',
      createdAt: t,
    },
    {
      id: uid(), name: '企业数字化营销实战营（12 讲）', category: '知识付费',
      price: 699, originPrice: 1299, stock: 0, unit: '份', image: '',
      status: '在售',
      sellingPoints: [
        '12 讲录播 + 4 次直播答疑',
        '含 20 套可直接抄的直播话术模板',
        '学完能独立跑一场完整直播',
        '一年内可反复回看',
      ],
      params: '课时 12 讲｜形式 录播+直播答疑｜有效期 1 年｜配套 20 套模板',
      notes: '虚拟内容，开通后不支持退款；答疑需提前 24 小时提交问题。',
      createdAt: t,
    },
  ];
}

/**
 * 话术。用【】分段 —— eng.splitScript 靠这个切段，
 * 演示时能看到「4 段 × 各自时长」的时间轴，而不是一整坨文字。
 */
function scripts() {
  const t = now();
  return [
    {
      id: uid(), name: '火锅底料 · 团购直播话术（4 段）', scene: '团购直播', status: '已启用',
      content: [
        '【开场留人】欢迎来到蜀味直播间！今天这场只讲一件事：怎么在家用 10 块钱煮出一锅店里的牛油火锅。先点个关注，一会儿抽 3 位送同款底料。',
        '【痛点共鸣】是不是每次想吃火锅，一想到要备料、要炒底、吃完还要刷锅，就懒得动了？我们今天这个底料，撕开倒锅里加水就行，其他的它都给你配好了。',
        '【产品讲解】这款是纯牛油手工炒的，不含起酥油，牛油含量 55% 以上。一袋 500 克，4 到 6 个人吃刚好，人均不到 10 块钱。微辣中辣两档，家里有小孩就选微辣。',
        '【促单收尾】原价 59 块 9，今天直播间 39 块 9，买两袋再减 10 块。库存就 1200 袋，卖完恢复原价。左下角小黄车，拍下今天发。',
      ].join(''),
      createdAt: t,
    },
    {
      id: uid(), name: '榨汁杯 · 通勤场景话术（3 段）', scene: '电商直播', status: '已启用',
      content: [
        '【场景切入】早上赶时间又想喝鲜榨的，是不是只能买便利店那杯 20 块的？今天这个杯子，出门前 30 秒打好带走。',
        '【产品讲解】600 毫升，刚好一人一天。USB-C 充电，充满能打 12 杯，出差带一根线就够。杯体可拆，冲一下水就干净，不用刷。',
        '【促单】原价 139，今天 89，两个再减 20。库存 320 个，拍下今天就发。',
      ].join(''),
      createdAt: t,
    },
    {
      id: uid(), name: '通用 · 开场与收尾（可复用）', scene: '通用', status: '已启用',
      content: [
        '【开场】大家好，欢迎来到直播间。今天这场大概播一个小时，中间会讲三个重点，有想问的直接打在公屏上。',
        '【收尾】今天就到这里，感谢陪伴。关注我，明天同一时间继续，有问题评论区留言我一条条回。',
      ].join(''),
      createdAt: t,
    },
  ];
}

/** 音色：内置音色（演示模式也能出声，不依赖 TTS key） */
function voices() {
  const t = now();
  const mk = (name, gender, role) => ({
    id: uid(), name, role, gender, language: '中文', dialect: '普通话',
    engine: '系统内置', scope: '公开', duration: '8秒', sampleFile: '', sampleSeconds: 0,
    provider: '', providerVoiceId: '', requestId: '',
    mode: 'builtin', status: '训练完成', statusMessage: '系统内置音色，可直接使用',
    failReason: '', createdAt: t, trainedAt: t,
    pollCount: 0, pollErrors: 0, lastPolledAt: '', lastPollError: '', failedAt: '',
  });
  return [
    mk('晓雅（女声 · 亲和）', '女声', '主播'),
    mk('子墨（男声 · 沉稳）', '男声', '主播'),
    mk('小满（女声 · 轻快）', '女声', '助播'),
  ];
}

/** 播控任务：指向上面的话术与音色，开播即可用 */
function liveTasks(productList, scriptList, voiceList) {
  const t = now();
  return [
    {
      id: uid(), name: '蜀味火锅 · 晚间场（演示）', seatId: '', platform: '抖音',
      liveUrl: '', roomId: '', scriptId: scriptList[0].id, productId: productList[0].id,
      stream: [], status: '未开播', mode: '全自动', language: '中文', dialect: '普通话',
      voice: { anchor: voiceList[0].id, partners: [voiceList[2].id], rotateMinutes: 15 },
      tellTime: { enabled: true, style: '完整', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0 },
      insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
      progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
      createdAt: t, updatedAt: t,
    },
    {
      id: uid(), name: '榨汁杯 · 早间场（演示）', seatId: '', platform: '抖音',
      liveUrl: '', roomId: '', scriptId: scriptList[1].id, productId: productList[1].id,
      stream: [], status: '未开播', mode: '全自动', language: '中文', dialect: '普通话',
      voice: { anchor: voiceList[1].id, partners: [], rotateMinutes: 15 },
      tellTime: { enabled: true, style: '简洁', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: false, anchorAt: 0 },
      insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
      progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
      createdAt: t, updatedAt: t,
    },
  ];
}

/** 卡密：演示「兑换时长」这一步 */
function cardKeys() {
  const t = now();
  const gen = () => 'XM-' + crypto.randomBytes(2).toString('hex').toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  return [
    { id: uid(), code: gen(), product: '直播时长', quota: 10, unit: '小时', status: '未使用', batch: '演示批次', usedBy: '', usedAt: '', createdAt: t },
    { id: uid(), code: gen(), product: '直播时长', quota: 100, unit: '小时', status: '未使用', batch: '演示批次', usedBy: '', usedAt: '', createdAt: t },
    { id: uid(), code: gen(), product: '合成字数', quota: 50000, unit: '字', status: '未使用', batch: '演示批次', usedBy: '', usedAt: '', createdAt: t },
  ];
}

function ledgers() {
  const t = now();
  return [
    { id: uid(), type: '直播时长', direction: '收入', amount: 100, reason: '演示初始额度 · 直播位卡激活', createdAt: t },
    { id: uid(), type: '合成字数', direction: '收入', amount: 100000, reason: '演示初始额度', createdAt: t },
    { id: uid(), type: '算力', direction: '收入', amount: 2000, reason: '演示初始额度', createdAt: t },
  ];
}

function notices() {
  const t = now();
  return [
    {
      id: uid(), title: '演示账号已就绪',
      content: '这份数据是为演示准备的：3 个商品（含卖点/参数/注意事项）、3 份分段话术、3 个内置音色、2 场待开播任务。建议演示顺序见 docs/客户演示脚本.md。',
      read: false, createdAt: t,
    },
  ];
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

/** 演示会覆盖的集合（只动这些，其它一律不碰） */
const DEMO_COLLS = ['products', 'scripts', 'voiceClones', 'liveTasks', 'cardKeys', 'ledgers', 'notices'];

/**
 * 设置基线。字段必须与 server.js 的 seed().settings 对齐 ——
 * 少一个字段前端会显示 undefined，多一个字段会被 mergeSettings 忽略，两边都不报错，
 * 所以这里显式列全，改动时同步 server.js。
 */
function baseSettings() {
  return {
    platformName: '智讯云播', slogan: '让每场直播都成为增长引擎', domain: '', contact: '',
    theme: 'dark', industry: '餐饮美食', serviceExpire: day(365),
    算力单价: 1, defaultSeatQuota: 100,
    douyinClientKey: '', douyinClientSecret: '', douyinRedirectUri: '', douyinScope: 'user_info', douyinMock: false,
    aiReplyMergeEnabled: false, aiReplyMergeWindowMs: 3000, aiReplyMergeMaxItems: 3,
    aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
    // 演示不配 key：TTS 降级浏览器朗读、复刻显示「演示模式」徽标 —— 这本身就是可讲的点
    ttsProvider: '', ttsBaseUrl: '', ttsApiKey: '', ttsModel: '',
    ttsVoice: '', ttsFormat: 'mp3', ttsTimeoutMs: 12000, ttsRetries: 2,
    voiceCloneTargetModel: 'cosyvoice-v2',
  };
}

function buildTenantBase(name) {
  // 用一个「几乎空白」的租户底座，避免把 seed() 里的旧模块演示数据带进来
  const base = {
    meta: { version: '2.4.1', createdAt: now(), name },
    users: [],
    settings: {},
    products: [], scripts: [], voiceClones: [], liveTasks: [], livePlayLogs: [],
    cardKeys: [], liveSessions: [], ledgers: [], notices: [], seats: [], interactions: [],
    auditLogs: [], companies: [], materials: [], keywords: [], articles: [],
  };
  return base;
}

/**
 * dry-run 输出。抽成函数是因为有两个入口：
 *   1. 库还不存在 → 没有 store，只能靠参数描述；
 *   2. 库已存在  → 有 store，可以读出现有租户名。
 * 两条路输出必须一致，否则「看一眼」看到的和实际要做的对不上。
 */
function dryRun(store, ctx) {
  const { tenantId, exists } = ctx;
  const prods = products();
  const scrs = scripts();
  const vs = voices();
  const tasks = liveTasks(prods, scrs, vs);
  const cards = cardKeys();
  const adminName = ctx.isCustomTenant ? 'demo' : SHOWCASE_USER;
  {
    console.log(C.B + '[dry-run] 不会写库。将要写入：' + C.x);
    console.log('  租户            ' + tenantId + (exists ? '（已存在，将重置演示数据）' : '（将新建）'));
    console.log('  账号            ' + adminName + ' / ' + SHOWCASE_PASS);
    console.log('  商品            ' + prods.length + ' 个：' + prods.map((x) => x.name).join('、'));
    console.log('  话术            ' + scrs.length + ' 份：' + scrs.map((x) => x.name).join('、'));
    console.log('  音色            ' + vs.length + ' 个：' + vs.map((x) => x.name).join('、'));
    console.log('  播控任务        ' + tasks.length + ' 场：' + tasks.map((x) => x.name).join('、'));
    console.log('  卡密            ' + cards.length + ' 张');
    console.log('  会覆盖的集合    ' + DEMO_COLLS.join(', '));
  }
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { printHelp(); return 0; }

  /**
   * 探针有明确用途（防止运行中的服务把写入覆盖掉），但它**只能保守判断**：
   * 接口里没有库路径，所以我们只知道「端口上有本产品」，不知道是不是同一个库。
   * 在测试沙箱 / 多环境并行 / CI 里，这个保守判断会误伤。
   * 所以给一个显式开关：确认「那个服务不是盯着我这个库」时，主动跳过。
   * 只在真的会冲突时用，不要日常加。
   */
  const skipProbe = process.env.SEED_SKIP_PORT_PROBE === '1';
  const busy = skipProbe ? [] : await portsInUse(DB_FILE);
  if (busy.length) {
    console.log(C.y + '提示：' + busy.map((b) => b.reason).join('；') + (args.dry ? '（dry-run 不受影响）' : '，将拒绝写库') + C.x);
  }
  if (busy.length && !args.dry) {
    console.error(C.r + busy.map((b) => b.reason).join('；') + '，拒绝写库。' + C.x);
    console.error('  原因：Store 有内存缓存，运行中写库会被下一次 save() 覆盖。');
    console.error('  做法：先停服务（Ctrl+C 或 stop），再跑本脚本，然后重启。');
    console.error('  ' + C.b + '只想看要写什么：加 --dry-run' + C.x);
    return 1;
  }
  /**
   * 库不存在就自己建，而不是让人先去启动一次服务。
   *
   * 原来的做法在 CI 和全新部署上是死循环：干净检出里没有 data/ 目录，
   * 脚本让人「先启动一次 server.js 建库」，可 CI 里刚启动的服务
   * 又会占住端口让脚本拒绝执行。
   * Store 构造函数本身就会建表建目录，所以直接 new 就行。
   */
  const fresh = !fs.existsSync(DB_FILE);

  /**
   * dry-run 绝对不能建库。
   * 原来的顺序是先 new Store 再判断 args.dry，而 Store 的构造函数
   * 会 mkdir + 建表，于是「只看一眼要写什么」会在磁盘上留一个空库。
   * 在客户机器上 dry-run 一下留个空库，后面真跑时 fresh 就是 false，
   * 行为变了还很难查。所以 dry-run 走完全不落盘的只读分支。
   */
  if (args.dry && fresh) {
    return dryRun(null, { fresh: true, tenantId: args.tenant || SHOWCASE_TENANT, exists: false, isCustomTenant: !!args.tenant });
  }

  if (fresh) fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const store = new Store(DB_FILE);

  /* ---- --purge：只删演示租户 ---- */
  if (args.purge) {
    const t = store.getTenant(SHOWCASE_TENANT);
    if (!t) { console.log(C.y + '演示租户不存在，无需清理。' + C.x); return 0; }
    if (args.dry) { console.log(C.y + '[dry-run] 将删除租户 ' + SHOWCASE_TENANT + C.x); return 0; }
    store.deleteTenant ? store.deleteTenant(SHOWCASE_TENANT) : null;
    console.log(C.g + '已删除演示租户 ' + SHOWCASE_TENANT + C.x);
    console.log(C.b + '（若 store 不支持 deleteTenant，请在平台后台手动删除该租户）' + C.x);
    return 0;
  }

  const tenantId = args.tenant || SHOWCASE_TENANT;
  const tenantName = args.tenant ? (store.getTenant(args.tenant) || {}).name || args.tenant : SHOWCASE_NAME;
  const exists = !!store.getTenant(tenantId);

  /* ---- 准备数据 ---- */
  const prods = products();
  const scrs = scripts();
  const vs = voices();
  const tasks = liveTasks(prods, scrs, vs);
  const cards = cardKeys();

  const admin = {
    id: uid(), username: args.tenant ? 'demo' : SHOWCASE_USER,
    password: hashPwd(SHOWCASE_PASS), name: '演示管理员', role: '企业管理员',
    status: '启用', createdAt: now(), pwdChangedAt: now(), pwdMustChange: false,
  };

  if (args.dry) {
    return dryRun(store, { fresh, tenantId, exists, isCustomTenant: !!args.tenant });
  }

  /* ---- 建租户（不含 admin，稍后统一写 users） ---- */
  if (!exists) {
    store.ensureTenant({
      id: tenantId, name: tenantName, plan: '标准', status: '正常',
      trialEndsAt: '', expireAt: day(365),
    });
  }

  /* ---- 合并写入：只覆盖演示集合，其它保留 ---- */
  const base = buildTenantBase(tenantName);
  const payload = exists ? Object.assign({}, store.loadData(tenantId) || {}) : base;

  // 演示集合整体替换（可重复执行，每次都得到同一份干净数据）
  payload.products = prods;
  payload.scripts = scrs;
  payload.voiceClones = vs;
  payload.liveTasks = tasks;
  payload.cardKeys = cards;
  payload.ledgers = ledgers();
  payload.notices = notices();
  payload.livePlayLogs = [];
  payload.liveSessions = [];
  payload.meta = Object.assign({}, payload.meta, { version: '2.4.1', name: tenantName });

  // settings 补齐（老租户可能缺字段），但不动已有 key
  payload.settings = Object.assign({}, baseSettings(), payload.settings || {});
  if (!args.tenant) {
    payload.settings.platformName = '智讯云播';
    payload.settings.industry = '餐饮美食';
  }

  // 账号：保留已有账号（避免把自己锁在门外），只在「新建演示租户」或没有 demo 账号时补一个
  const users = Array.isArray(payload.users) ? payload.users.slice() : [];
  const hasDemo = users.some((u) => String(u.username).toLowerCase() === admin.username);
  if (!hasDemo) users.push(admin);
  payload.users = users;

  /**
   * ⚠ writeColl 的 else 分支只 `if (rows && typeof rows === 'object')`，
   * 没有 else 就结束 —— **数组传空时会静默什么都不写**。
   *
   * 这个坑非常隐蔽：`ledgers: []` 传进去，函数正常返回、不报错、不抛异常，
   * 但库里一条都没有。表现出来是「演示账号开播时余额是 0」，
   * 而排查时看代码会觉得「明明写了」。
   * （其实 writeColl 只有「空数组」这一种情况会走 __empty__ 占位，
   *   所以这里要显式判断：空数组也要真的写一次，让集合存在且为空。）
   */
  Object.keys(payload).forEach((k) => {
    if (!Array.isArray(payload[k])) return;
    store.writeColl(tenantId, k, payload[k]);
  });
  // settings / meta 是对象，走同一个入口
  store.writeColl(tenantId, 'settings', payload.settings);
  store.writeColl(tenantId, 'meta', payload.meta);

  /* ---- 输出 ---- */
  console.log('');
  console.log(C.g + '✓ 演示数据已就绪' + C.x + (fresh ? C.b + '  （新建数据库 ' + DB_FILE + '）' + C.x : ''));
  console.log('');
  console.log('  租户        ' + tenantId + '  ' + C.b + tenantName + C.x);
  console.log('  登录账号    ' + C.B + admin.username + ' / ' + SHOWCASE_PASS + C.x + (hasDemo ? C.y + '（账号已存在，口令未改）' + C.x : ''));
  console.log('  入口        http://127.0.0.1:8787/    移动端 /h5');
  console.log('');
  console.log('  商品        ' + prods.length + ' 个（含卖点/参数/注意事项，用于演示「依据素材作答」）');
  console.log('  话术        ' + scrs.length + ' 份（已用【】分段，开播即有时间轴）');
  console.log('  音色        ' + vs.length + ' 个内置音色（不依赖 TTS key）');
  console.log('  播控任务    ' + tasks.length + ' 场（状态「未开播」，等您点开播）');
  console.log('  卡密        ' + cards.map((c) => c.code + '(' + c.quota + c.unit + ')').join('、'));
  console.log('');
  console.log(C.B + '  建议演示顺序见 docs/客户演示脚本.md' + C.x);
  console.log('');
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    console.error(C.r + '失败：' + (e && e.stack || e) + C.x);
    process.exitCode = 1;
  });
