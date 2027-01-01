/**
 * 智讯云播 Zhixun LiveCloud — 多租户业务服务（v2.4.1 音色复刻版）
 * 启动：node server.js  （或双击 start.bat）
 * 数据：data/omnigrowth.db（SQLite，WAL），按租户隔离
 * 说明：仍为零第三方依赖，仅用 Node 内置模块。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Store, makeDBProxy } = require('./lib/store');
const ai = require('./lib/ai');
const live = require('./lib/live-assist');
const { mergeRecord } = require('./lib/record-merge');
const { schemaOf, LIVE_PLATFORM_CONFIG } = require('./lib/schema');
const caps = require('./lib/platform-caps');
const keywordRules = require('./lib/keyword-rules');
const { createMerger } = require('./lib/reply-merger');
const { startBackupScheduler } = require('./lib/backup-scheduler');
const eng = require('./lib/live-engine');
const pol = require('./lib/auth-policy');
const sb = require('./lib/secretbox');
const certs = require('./lib/certs');
const billing = require('./lib/billing');
const tts = require('./lib/tts');
const voiceClone = require('./lib/voice-clone');
const voicePresets = require('./lib/voice-presets');
const ledgerTypes = require('./lib/ledger-types');
const realname = require('./lib/realname');
const { startVoiceClonePoller } = require('./lib/voice-clone-poller');
const protocol = require('./lib/live-protocol');
const interaction = require('./lib/interaction');
const hubLib = require('./lib/live-hub');
const wsLib = require('./lib/ws-server');
const liveAi = require('./lib/live-ai');
const audioFrag = require('./lib/audio-fragment');
const brandLib = require('./lib/brand');
const pricing = require('./lib/pricing');
const insights = require('./lib/platform-insights');
const padmin = require('./lib/platform-admin');
const panaly = require('./lib/platform-analytics');
const assetOrigin = require('./lib/asset-origin');
const balDetail = require('./lib/balance-detail');
const scriptHistory = require('./lib/script-history');
const backupLib = require('./lib/backup');
const payLib = require('./lib/payment');
const clientPackager = require('./lib/client-packager');
const appVersionLib = require('./lib/app-version');
const legalDocs = require('./lib/legal-docs');
const barrageCol = require('./lib/barrage-collector');
const signScriptStore = require('./lib/sign-script-store');
const liveSchedule = require('./lib/live-schedule');
const fileLog = require('./lib/file-logger');
const { redactAuditValue } = require('./lib/audit-redact');

// 新图标（B 方案文本内嵌生成）：启动时生成 public/ 图标，标记一致则跳过；
// 生成失败只记日志，绝不拖垮服务（旧图标仍可正常 serving）。
try {
  const r = require('./scripts/generate-icons').ensureIcons(__dirname, 'public');
  if (!r.skipped) console.log('[icon] public 图标已生成 ' + r.written + ' 个文件');
} catch (e) {
  console.error('[icon] public 图标生成失败，继续使用现有图标：' + e.message);
}

/** 声音槽位单价（算力/个）：purchaseVoiceSlot 扣费与前端展示共用一处口径 */
const VOICE_SLOT_PRICE = 50;
/** 直播位直购单价（算力/个，一次性永久激活）：purchaseLiveSeat 扣费与前端展示共用一处口径 */
const LIVE_SEAT_PRICE = 500;

/**
 * 租户到期口径（审查 P0-1）：试用到期 / 服务到期只禁开播，不禁登录。
 * 商家到期后必须能登录查看、兑换卡密、联系开通自救；开播闸门（startLiveTask）按此拦截。
 * 兑换普通时长/字数卡恢复有效期的天数与绑定直播位延期口径一致（30 天），
 * 不改套餐定价/售卖闸门；套餐码仍按其 grant.days 延长。
 */
const REDEEM_RESTORE_DAYS = 30;
function tenantExpiry(tenant, nowMs) {
  const now = nowMs || Date.now();
  if (!tenant || tenant.id === 'platform') {
    return { expired: false, trialExpired: false, serviceExpired: false, expireAt: '' };
  }
  const trialExpired = !!(tenant.plan === '试用' && tenant.trialEndsAt && new Date(tenant.trialEndsAt).getTime() < now);
  const serviceExpired = !!(tenant.expireAt && new Date(tenant.expireAt).getTime() < now);
  return {
    expired: trialExpired || serviceExpired,
    trialExpired,
    serviceExpired,
    expireAt: tenant.expireAt || tenant.trialEndsAt || '',
  };
}
/**
 * 开播闸门统一入口：手动开播、定时自动开播、复播/模板 autoStart、恢复播报都必须过。
 * 此前只有 startLiveTask 动作查到期，定时/复播直调 startTaskInternal 可绕过。
 */
function assertTenantCanStart() {
  const cx = store.context() || {};
  const tenant = store.getTenant(cx.dataTenant || cx.tenantId);
  if (!tenant || tenant.id === 'platform') return;
  if (tenant.status !== '正常') throw new Error('企业账号已停用，无法开播');
  const expiry = tenantExpiry(tenant);
  if (expiry.trialExpired) {
    throw new Error('试用期已到期，开播已暂停。你可以继续登录查看，兑换卡密或联系平台开通后即可恢复开播');
  }
  if (expiry.serviceExpired) {
    throw new Error('企业服务已到期，开播已暂停。你可以继续登录查看，兑换卡密或联系平台开通后即可恢复开播');
  }
}
/** 过期租户兑换成功后恢复有效期；未过期不延长（不赠送服务期）。返回 {restored, validUntil} */
function restoreTenantValidity(tenantId) {
  const tenant = store.getTenant(tenantId);
  if (!tenant || !tenantExpiry(tenant).expired) return { restored: false, validUntil: '' };
  const end = new Date(Date.now() + REDEEM_RESTORE_DAYS * 86400000).toISOString();
  store.updateTenant(tenantId, { status: '正常', expireAt: end, trialEndsAt: end });
  return { restored: true, validUntil: end };
}

/**
 * 产品线裁剪：本版本只做「直播语音中控」。
 * GEO（内容获客/查收录/媒体分发）与矩阵发布已下线——
 * 页面、动作、通用 CRUD 一律 404；历史数据仍留在库里，不删除但不再对外暴露。
 */
const OFFLINE_COLLS = new Set([
  'companies', 'materials', 'folders', 'recycleBin', 'keywords', 'articles',
  'publishTasks', 'publishDetails', 'indexingTasks', 'customers', 'acqTasks',
  'messages', 'qa', 'miniweb', 'sitePages', 'siteConfig', 'mapCustomers',
  'miniProgramStaff', 'explodeTasks', 'explodeCopies', 'clips', 'digitalHumans',
  'aiImages', 'opinionReports', 'tenders', 'matrixTasks', 'schedules',
  'videoGenTasks', 'emailPush', 'mapConfig', 'identity',
]);

/* 离线化（合规与外部能力边界）：以下动作无外部服务/无消费者，前端统一置灰并返回明确提示。
   对应 case 实现已删除（2026-12-04 B批清理，含无消费者的 controlLive），恢复时从 git 历史取回。 */
const OFFLINE_ACTIONS = new Set([
  'generateCopy', 'generatePortrait', 'checkIndexing', 'autoIndexing', 'shareIndexing',
  'generateOpinion', 'regenerateOpinion', 'cancelOpinion', 'generateImage',
  'executePublish', 'executeAcq', 'executeMatrix', 'distillKeywords', 'explodeVideo',
  'generateVideo', 'collectTenders', 'collectMap', 'exportSelected', 'importRows',
  'sendEmail', 'publishSite', 'qrLink', 'pauseTask', 'generateMaterialCopy',
  'syncIndustryResource', 'exportQA', 'importQA', 'spawnAcq', 'executeClip',
  'generateHotArticle', 'submitStateMedia', 'verifyIdentity', 'controlLive',
]);

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
/* 服务端日志落盘（按天滚动到 logs/，写入前脱敏；FILE_LOG=0 可关，LOG_DIR 可改目录） */
if (process.env.FILE_LOG !== '0') fileLog.init(process.env.LOG_DIR || path.join(ROOT, 'logs'));
process.on('uncaughtException', (e) => {
  try { fileLog.error('process', 'uncaughtException: ' + (e && e.stack ? e.stack : e)); } catch (x) { /* 忽略 */ }
  console.error(e);
  process.exit(1);
});
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const LEGACY_JSON = path.join(DATA_DIR, 'db.json');   // 旧版单文件数据，仅用于一次性迁移
const DB_FILE = path.join(DATA_DIR, 'omnigrowth.db');
const PORT = Number(process.env.PORT || 8789);
const PLATFORM_TENANT = 'platform';

/**
 * 样本 URL 的 HMAC 签名。
 * 声音复刻服务商拉样本时没有登录态，所以样本地址用签名放行而不是 token：
 * 拿到链接的人只能在链接有效期内听这一段样本，不代表拿到了账号权限。
 */
function sampleSig(file) {
  const key = (DB && DB.settings && DB.settings.__sigBase) || process.env.OMNI_SECRET_KEY || 'zhixun-sample';
  return crypto.createHmac('sha256', String(key)).update('vs|' + path.basename(String(file || ''))).digest('hex').slice(0, 32);
}

/**
 * 站点公网地址。声音复刻服务商要求样本是公网可访问的绝对 URL，
 * 部署时用 PUBLIC_BASE_URL 指定（如 https://live.zhixun.com），没有就按请求头推断。
 */
function publicBaseUrl(req) {
  const env = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  const s = (DB && DB.settings) || {};
  const dom = String(s.domain || '').trim().replace(/\/+$/, '');
  if (dom) return /^https?:\/\//.test(dom) ? dom : 'https://' + dom;
  const host = (req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '127.0.0.1';
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || 'http').split(',')[0].trim();
  return proto + '://' + String(host).split(',')[0].trim();
}

const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(8).toString('hex');
const rand = (n) => Math.floor(Math.random() * n);
/**
 * 初始超管口令：默认仍是 123456 便于本机首次进入，但会被强制改密拦在门口
 * （登录成功也进不去业务页，必须先设一个合规新密码）。
 * 生产部署建议用环境变量指定，避免初始口令出现在部署脚本里。
 */
const INITIAL_ADMIN_PASSWORD = String(process.env.INITIAL_ADMIN_PASSWORD || '123456');
/**
 * 口令哈希：scrypt + 每用户随机盐（scrypt$N$salt$hash）。
 * 老库里存的是「固定盐 scrypt」，checkPwd 仍能验证，登录成功后自动升级成新格式。
 * 固定盐的问题：同一个密码全站哈希相同，撞库表一撞一个准，且无法单独加盐防串。
 */
const LEGACY_SALT = 'omnigrowth-omni-salt';
const SCRYPT_N = 16384;
function hashPwd(p) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(p), salt, 32, { N: SCRYPT_N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return 'scrypt$' + SCRYPT_N + '$' + salt.toString('hex') + '$' + h.toString('hex');
}
/** 老格式（32 字节 hex，无算法前缀）需要重新哈希 */
const needsRehash = (stored) => !String(stored || '').startsWith('scrypt$');
function checkPwd(input, stored) {
  const s = String(stored || '');
  if (!s) return false;
  try {
    if (s.startsWith('scrypt$')) {
      const [, nStr, saltHex, hashHex] = s.split('$');
      const N = Number(nStr) || SCRYPT_N;
      const salt = Buffer.from(saltHex, 'hex');
      const want = Buffer.from(hashHex, 'hex');
      const got = crypto.scryptSync(String(input), salt, want.length, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
      return want.length === got.length && crypto.timingSafeEqual(got, want);
    }
    // 兼容老数据：固定盐 scrypt，或更早的明文
    if (s === input) return true;
    const legacy = crypto.scryptSync(String(input), LEGACY_SALT, 32);
    const old = Buffer.from(s, 'hex');
    return old.length === legacy.length && crypto.timingSafeEqual(legacy, old);
  } catch (e) {
    return false;
  }
}

function seed() {
  const t = Date.now();
  const day = (d) => new Date(t + d * 86400000).toISOString().slice(0, 10);
  // 重点行业包示例：私域经营打法（普通直播 + 定稿话术，新租户开箱可见可改）
  const privatePack = live.getIndustryPack('私域经营打法');
  const privatePackBlocks = privatePack ? live.buildPackScript(privatePack, { seed: 'seed' }) : [];
  const privatePackScriptId = uid();
  const d = {
    meta: { version: '1.2.0', createdAt: now(), name: '智讯云播 Zhixun LiveCloud · 直播语音版' },
    users: [
      { id: uid(), username: 'admin', password: hashPwd(INITIAL_ADMIN_PASSWORD), name: '系统管理员', role: '超级管理员', status: '启用', createdAt: now(), pwdChangedAt: '', pwdMustChange: true }
    ],
    settings: {
      platformName: '智讯云播', slogan: '智讯云播 · 让每场直播都成为增长引擎', domain: '', contact: '',
      theme: 'light', industry: '企业服务', serviceExpire: day(365),算力单价: 1, defaultSeatQuota: 100,
      douyinClientKey: '', douyinClientSecret: '', douyinRedirectUri: '', douyinScope: 'user_info', douyinMock: false,
      aiReplyMergeEnabled: false, aiReplyMergeWindowMs: 3000, aiReplyMergeMaxItems: 3,
      aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
      allowPlatformKeyPool: true,
      // 平台统一扣分：默认不允许租户自配 TTS Key（强制走平台池扣算力）；平台管理员可在密钥池面板打开
      allowTenantTtsKey: false,
      // TTS / 真实音色复刻（留空 = 演示模式，播报降级为浏览器朗读）
      ttsProvider: '', ttsBaseUrl: '', ttsApiKey: '', ttsModel: '',
      ttsVoice: '', ttsFormat: 'mp3', ttsTimeoutMs: 12000, ttsRetries: 2,
      voiceCloneTargetModel: 'cosyvoice-v3.5-flash',
      // 平台开关：允许自助注册试用（默认关=人工模式，账号由平台开通；env ZX_ALLOW_SELF_REGISTER=1 可兜底打开）
      allowSelfRegister: false,
      // 商业化支付通道（留空 = 未配在线支付；沙箱模拟核销默认禁止，平台管理员可在 OEM 页显式开启）
      payProvider: 'mock', payAppId: '', payPublicKey: '', payPrivateKey: '',
      payWebhookSecret: '', payNotifyUrl: '', payMockEnabled: false,
      // 四维屏蔽防线（问题词/回复词/屏蔽用户/主播自发回避昵称）
      blockedQuestionWords: [], blockedReplyWords: [], blockedUsers: [], hostNicknames: [],
    },
    companies: [
      { id: uid(), name: '示例科技有限公司', industry: '教育培训', profile: '专注企业数字化营销培训，服务中小微企业超过 500 家。', tags: '数字化营销,企业培训', status: '已生成', createdAt: now() },
      { id: uid(), name: '蜀味餐饮管理有限公司', industry: '餐饮美食', profile: '川味连锁餐饮品牌，主打社区团购与到店消费。', tags: '川菜,团购,本地生活', status: '已生成', createdAt: now() }
    ],
    materials: [
      { id: uid(), type: '文案', title: '爆款标题模板-教育培训', category: '行业资源', content: '3个月从0到1，这套方法让培训机构获客成本降低60%', tags: '标题,教育', createdAt: now() },
      { id: uid(), type: '图片', title: '产品主图-企业宣传', category: '企业资料', content: '本地素材：product-main.png', tags: '海报', createdAt: now() },
      { id: uid(), type: '音频', title: '直播背景音乐-轻商务', category: '背景音频', content: '本地素材：bgm-business.mp3', tags: '直播,BGM', createdAt: now() }
    ],
    keywords: [
      { id: uid(), word: '企业数字化转型', type: '搜索词', heat: '高', status: '已蒸馏', createdAt: now() },
      { id: uid(), word: 'AI直播怎么做', type: '问答词', heat: '中', status: '已蒸馏', createdAt: now() },
      { id: uid(), word: '全域营销', type: '品牌词', heat: '中', status: '已蒸馏', createdAt: now() },
      { id: uid(), word: '低成本获客', type: '意图词', heat: '高', status: '已蒸馏', createdAt: now() }
    ],
    articles: [
      { id: uid(), title: '企业数字化转型的五个关键步骤', type: '关键词创作', keyword: '企业数字化转型', content: '数字化转型不是买一套系统，而是重构企业的经营方式。本文从战略、组织、流程、数据、工具五个维度拆解落地路径。', status: '已发布', createdAt: now() },
      { id: uid(), title: 'AI直播：中小企业的新增长入口', type: '热词创作', keyword: 'AI直播', content: 'AI直播正在把过去需要一支团队的工作压缩成一个人一台电脑。话术生成、数字人、实时互动让直播门槛大幅降低。', status: '待发布', createdAt: now() }
    ],
    publishTasks: [
      { id: uid(), name: '商媒体-西南地区10月投放', channel: '商媒体', platform: '综合门户', article: '企业数字化转型的五个关键步骤', region: '四川/成都', dailyCount: 5, published: 32, status: '进行中', createdAt: now() },
      { id: uid(), name: '自媒体-多平台日更', channel: '自媒体', platform: '百家号,头条号,知乎', article: 'AI直播：中小企业的新增长入口', region: '全国', dailyCount: 3, published: 18, status: '进行中', createdAt: now() }
    ],
    indexingTasks: [
      { id: uid(), word: '企业数字化转型', platform: '豆包', status: '已收录', queryTime: now() },
      { id: uid(), word: 'AI直播怎么做', platform: '元宝', status: '未收录', queryTime: now() }
    ],
    liveSeats: [
      { id: uid(), name: '直播位-01', phone: '15692065686', status: '已激活', expiry: day(90), hours: 128, remark: '主力账号' },
      { id: uid(), name: '直播位-02', phone: '13800000000', status: '未激活', expiry: '', hours: 0, remark: '' }
    ],
    voiceClones: [
      { id: uid(), name: '主播-晓雅', role: '主播', gender: '女声', language: '中文', dialect: '普通话', duration: '8秒', engine: '系统内置', scope: '私密', mode: 'builtin', provider: '', providerVoiceId: '', providerVoices: { aliyun: 'longxiaochun_v3', openai: 'nova' }, status: '训练完成', createdAt: now() }
    ],
    audioFragments: [],
    orders: [],
    brands: [],
    products: [
      {
        id: uid(), name: '企业数字化营销实战营', category: '教育培训', price: 2980, originPrice: 4980,
        stock: 200, unit: '份', image: '', status: '在售',
        sellingPoints: ['21 天陪跑，每天 1 小时实操', '送价值 1980 元的私域社群名额', '讲师服务 500+ 中小微企业'],
        params: '形式：线上直播 + 社群陪跑；周期：21 天；人数：小班 30 人',
        notes: '不承诺具体收益，话术需回避「保证涨粉」「必爆」等表述', createdAt: now()
      },
      {
        id: uid(), name: '便携榨汁杯 600ml', category: '本地生活', price: 79, originPrice: 129,
        stock: 1200, unit: '个', image: '', status: '在售',
        sellingPoints: ['Type-C 充电，充一次打 15 杯', '六叶钝刀，冰块也能打', '杯体可拆，冲洗 10 秒搞定'],
        params: '容量：600ml；功率：45W；续航：15 杯；颜色：奶油白 / 雾霾蓝',
        notes: '电池类商品需提示「不可托运」，不夸大续航', createdAt: now()
      }
    ],
    scripts: [
      { id: uid(), scene: '带货直播', product: '企业数字化营销课程', content: '【开场】欢迎来到直播间，今天给大家带来一套真正能落地的数字化营销方法……【互动】想要资料的扣1……【逼单】今晚下单附赠私域答疑群名额……', createdAt: now() },
      ...(privatePack ? [{
        id: privatePackScriptId, scene: '普通直播', product: '私域经营打法',
        industry: '私域经营打法', type: '行业模板', source: 'industry-pack',
        content: privatePackBlocks.map((b) => '【' + b.name + '】' + b.text).join('\n\n'),
        riskLevel: 'ok', createdAt: now(),
      }] : []),
    ],
    customers: [
      { id: uid(), name: '王女士', platform: '抖音', tag: '意向客户', phone: '139****2210', address: '四川成都', source: '关键词获客', status: '跟进中', createdAt: now() },
      { id: uid(), name: '李经理', platform: '快手', tag: '潜在客户', phone: '182****6688', address: '重庆渝北', source: '同行账号获客', status: '新线索', createdAt: now() }
    ],
    acqTasks: [
      { id: uid(), type: '关键词获客', platform: '抖音', keyword: '企业培训', count: 100, status: '已完成', createdAt: now() },
      { id: uid(), type: '直播获客', platform: '抖音', keyword: '数字化营销', count: 50, status: '执行中', createdAt: now() }
    ],
    messages: [
      { id: uid(), account: '示例企业号', customer: '王女士', direction: '收到', content: '请问课程什么时候开课？', intent: '高意向', createdAt: now() },
      { id: uid(), account: '示例企业号', customer: '王女士', direction: '发送', content: '今晚8点正式开课，点击链接可预约席位。', intent: '高意向', createdAt: now() }
    ],
    qa: [
      { id: uid(), question: '课程有效期多久？', answer: '课程永久有效，可反复观看，并享受后续更新。' },
      { id: uid(), question: '是否支持企业内训？', answer: '支持，可联系客服定制企业内训方案。' }
    ],
    miniweb: [
      { id: uid(), key: 'companyName', value: '示例科技有限公司', note: '公司名称' },
      { id: uid(), key: 'phone', value: '', note: '联系电话（未配置不显示）' },
      { id: uid(), key: 'theme', value: '亮色主题', note: '网站风格' }
    ],
    mapCustomers: [
      { id: uid(), name: '蜀味小馆(春熙路店)', tag: '火锅', address: '成都市锦江区春熙路', phone: '028-88886666', hours: '10:00-22:00', city: '成都', status: '已收藏', createdAt: now() }
    ],
    miniProgramStaff: [
      { id: uid(), name: '曾建光', account: 'zjg001', position: '商户管理员', permission: '全部权限', bindTime: now(), status: '启用' }
    ],
    explodeTasks: [
      { id: uid(), title: '爆款视频拆解-教育行业', type: '视频链接拆解', status: '解析成功', items: 12, createdAt: now() }
    ],
    clips: [
      { id: uid(), title: '10月直播切片-第3场', type: '智能剪辑', status: '已完成', duration: '02:35', createdAt: now() }
    ],
    digitalHumans: [
      { id: uid(), name: '晓雅-商务形象', voice: '晓雅', status: '可用', createdAt: now() }
    ],
    aiImages: [
      { id: uid(), title: '海报-数字化营销', style: '宣传海报', size: '1080x1440', status: '生成成功', createdAt: now() }
    ],
    opinionReports: [
      { id: uid(), brand: '示例科技', competitor: '竞品A', status: '已完成', summary: '品牌声量稳步上升，主要集中在数字化营销与AI直播话题，建议加强短视频渠道内容密度。', createdAt: now() }
    ],
    tenders: [
      { id: uid(), title: '某企业数字化平台建设项目招标', buyer: '某某集团', platform: '中国政府采购网', date: day(-2), contact: '028-12345678', status: '已采集' }
    ],
    ledgers: [
      { id: uid(), type: '算力', direction: '收入', amount: 500, reason: '套餐充值', createdAt: now() },
      { id: uid(), type: '算力', direction: '支出', amount: 30, reason: 'AI话术生成', createdAt: now() },
      { id: uid(), type: '直播时长', direction: '收入', amount: 100, reason: '直播位卡激活', createdAt: now() }
    ],
    matrixTasks: [
      { id: uid(), name: '10月视频矩阵-日更', type: '视频矩阵', accounts: 8, total: 80, published: 46, dailyCount: 5, interval: 30, continuous: true, status: '进行中', createdAt: now() }
    ],
    recycleBin: [
      { id: uid(), title: '旧版产品手册.pdf', type: '文件', deletedAt: now(), createdAt: now() }
    ],
    folders: [
      { id: uid(), name: '企业资料', count: 12, createdAt: now() },
      { id: uid(), name: '行业资源', count: 28, createdAt: now() }
    ],
    publishDetails: [
      { id: uid(), task: '商媒体-西南地区10月投放', article: '企业数字化转型的五个关键步骤', platform: '腾讯网', time: now(), status: '发布成功' },
      { id: uid(), task: '自媒体-多平台日更', article: 'AI直播：中小企业的新增长入口', platform: '知乎', time: now(), status: '发布成功' }
    ],
    seatCards: [
      { id: uid(), code: 'LIVE-2026-0001', source: '上级派发', quota: 100, status: '未使用', createdAt: now() },
      { id: uid(), code: 'LIVE-2026-0002', source: '充值购买', quota: 50, status: '已使用', createdAt: now() }
    ],
    syntheticLedgers: [
      { id: uid(), title: '带货话术-晓雅', script: '带货直播', chars: 486, duration: '01:36', status: '合成完成', createdAt: now() }
    ],
    liveRooms: [
      { id: uid(), name: '示例企业号直播间', scene: '带货直播', status: '未开播', planTime: '', remark: '主力直播位', createdAt: now() }
    ],
    /* 开播任务：一条任务 = 一个直播位 + 一套话术 + 一套播控参数 */
    liveTasks: [
      {
        id: uid(), name: '示例 · 早场带货 · 榨汁杯（须替换）', seatId: '', platform: '抖音', origin: 'preset',
        remark: '示例任务：商品、话术与直播间链接均为示例，开播前须替换为自己的',
        liveUrl: 'https://live.douyin.com/000000000', roomId: '000000000',
        scriptId: '', status: '未开播', mode: '全自动',
        language: '中文', dialect: '普通话',
        stream: [
          { key: 'p1', name: '开场暖场', text: '欢迎来到直播间，新来的朋友先点个关注，今天这场我们只讲三件事：怎么选、怎么用、怎么省。', minutes: 0, loop: false },
          { key: 'p2', name: '产品讲解', text: '这款便携榨汁杯三十秒出汁，杯体可拆洗，充一次电能用一整天。', minutes: 2, loop: false },
          { key: 'p3', name: '卖点循环', text: '再讲一遍：三十秒出汁、可拆洗、满电一天，今天下单还送便携袋。', minutes: 1, loop: true },
          { key: 'p4', name: '互动引导', text: '想要细节的朋友扣个 1，我把杯口、刀头、续航都拆开给你看。', minutes: 0, loop: false },
          { key: 'p5', name: '收尾（示例，须替换）', text: '价格和售后以商品页说明为准，这里换成你自己的下单与售后说明。', minutes: 0, loop: false }
        ],
        voice: { anchor: '', partners: [], rotateMinutes: 15 },
        tellTime: { enabled: true, style: '完整', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0 },
        insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
        progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
        createdAt: now()
      },
      ...(privatePack ? [{
        id: uid(), name: '示例 · 私域经营打法《不出门、不开口、可复制》', seatId: '', platform: '抖音', origin: 'preset',
        liveUrl: 'https://live.douyin.com/000000000', roomId: '000000000',
        scriptId: privatePackScriptId, status: '未开播', mode: '全自动',
        liveType: '普通', industry: '私域经营打法',
        language: '中文', dialect: '普通话',
        stream: privatePackBlocks.map((b) => ({ key: b.key, name: b.name, text: b.text, minutes: 0, loop: !!b.loop })),
        voice: { anchor: '', partners: [], rotateMinutes: 15 },
        tellTime: { enabled: true, style: '完整', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0 },
        insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
        progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
        createdAt: now()
      }] : [])
    ],
    /* 播报流水：话术 / 报时 / 插话 每次进段落都记一条，供复盘 */
    livePlayLogs: [],
    liveSessions: [],
    /* 卡密：兑换直播时长或音频合成字数（种子不写死任何卡密值，正式卡密由平台在后台生成） */
    cardKeys: [],
    liveChats: [
      { id: uid(), room: '示例企业号直播间', user: '直播间观众', content: '课程适合零基础吗？', direction: '收到', createdAt: now() }
    ],
    sitePages: [
      { id: uid(), type: '产品服务', title: '数字化营销培训', content: '面向中小微企业的实战课程与陪跑服务。', status: '已发布', createdAt: now() },
      { id: uid(), type: '新闻资讯', title: '10月企业沙龙圆满举办', content: '来自成都、重庆的 60 位企业主参与了本次沙龙。', status: '已发布', createdAt: now() },
      { id: uid(), type: '用户案例', title: '某餐饮连锁获客成本下降 42%', content: '通过关键词获客与短视频矩阵，三个月实现线索量翻倍。', status: '已发布', createdAt: now() },
      { id: uid(), type: '全景VR', title: '企业展厅全景', content: 'vr://showroom/cloud-sail', status: '已发布', createdAt: now() }
    ],
    siteConfig: [
      { id: uid(), key: 'domain', value: '', note: '绑定域名（留空则使用本地预览）' },
      { id: uid(), key: 'ssl', value: '未配置', note: 'SSL 证书状态' },
      { id: uid(), key: 'theme', value: '亮色主题', note: '站点风格' },
      { id: uid(), key: 'serviceStatus', value: '未发布', note: '站点发布状态' }
    ],
    autoReplies: [
      { id: uid(), type: '关键词回复', keyword: '价格', reply: '课程分为基础版与陪跑版，回复「方案」发送完整报价。', enabled: '启用', createdAt: now() },
      { id: uid(), type: '蓝字回复', keyword: '资料', reply: '已为您准备好资料包，请点击头像私信领取。', enabled: '启用', createdAt: now() }
    ],
    greetings: [
      { id: uid(), name: '工作日问候', content: '您好，欢迎咨询，请问有什么可以帮您？', start: '09:00', end: '18:00', enabled: '启用', createdAt: now() }
    ],
    emailPush: [
      { id: uid(), subject: '本周获客周报', recipients: 'admin@example.com', content: '本周新增线索 24 条，发布文章 18 篇。', time: now(), status: '已发送', createdAt: now() }
    ],
    videoGenTasks: [
      { id: uid(), name: '晓雅-产品讲解视频', image: '商务形象', voice: '晓雅', script: '带货话术-晓雅', status: '已完成', createdAt: now() }
    ],
    explodeCopies: [
      { id: uid(), title: '爆款拆解-教育行业', source: '抖音视频链接', content: '开场 3 秒抛出痛点 → 中段案例验证 → 结尾引导私信。', status: '可入库', createdAt: now() }
    ],
    mapConfig: [
      { id: uid(), key: 'amapKey', value: '', note: '高德开放平台 Web服务 Key（留空使用本地演示数据）' },
      { id: uid(), key: 'city', value: '成都', note: '默认城市' },
      { id: uid(), key: 'radius', value: '3000', note: '默认搜索半径（米）' }
    ],
    taskLogs: [
      { id: uid(), module: '智能获客', action: '关键词获客', detail: '采集 100 条，新增线索 10 条', createdAt: now() }
    ],
    schedules: [
      { id: uid(), taskId: '', count: 5, interval: 30, continuous: true, status: '未启用', createdAt: now() }
    ],
    identity: [
      { id: uid(), name: '', idCard: '', phone: '', status: '未认证', createdAt: now() }
    ],
    balanceExchange: [
      { id: uid(), from: '算力', to: '余额', amount: 100, rate: 1, createdAt: now() }
    ],
    versions: [
      { id: uid(), platform: 'Web', version: '1.0.0', force: false, note: '当前版本', createdAt: now() }
    ],
    agreements: [
      { id: uid(), type: '用户协议', content: '本系统为本地演示环境，数据仅保存在本机。', updatedAt: now() },
      { id: uid(), type: '隐私政策', content: '本系统不上传任何业务数据；抖音授权令牌仅用于本地适配器调用。', updatedAt: now() }
    ],
    socialAccounts: [],
    notices: [
      { id: uid(), title: '服务有效期提醒', content: '您的服务有效期至 ' + day(365) + '，请及时续期。', read: false, createdAt: now() }
    ]
  };
  // 演示任务默认绑定音色库里的第一个音色
  if (d.liveTasks && d.liveTasks.length && d.voiceClones && d.voiceClones.length) {
    d.liveTasks[0].voice.anchor = d.voiceClones[0].id;
  }
  // 下线模块不写进新租户的初始数据
  for (const k of OFFLINE_COLLS) delete d[k];
  return d;
}

/* ---------------- 存储：SQLite + 租户上下文 ---------------- */

// 敏感字段落盘加密：密钥来自 OMNI_SECRET_KEY，否则 data/secret.key（首次自动生成）
const secretBox = sb.createSecretBox({
  envKey: process.env.OMNI_SECRET_KEY,
  keyFile: process.env.OMNI_SECRET_KEY_FILE || path.join(DATA_DIR, 'secret.key'),
  quiet: false
});
const secretCodec = sb.makeCodec(secretBox);

const store = new Store(DB_FILE, { codec: secretCodec });
// 会话双重过期（闲置 + 绝对有效期）交给策略模块判断，store 只负责存
store.setSessionPolicy((s, nowMs) => pol.sessionValid(s, nowMs));
const DB = makeDBProxy(store);
function saveDB() { store.save(); }
ai.setDB(() => DB);
ai.setPlatformDB(() => getPlatformHostedSettings());
/** 弹幕回复合并窗口（进程内，按 租户|房间 隔离） */
const replyMerger = createMerger();

/**
 * 存量租户补建直播集合（v2.1 新增 liveTasks / livePlayLogs / cardKeys）。
 * 只补缺失的集合，不动已有数据；老租户里的 GEO 数据保留在库里但不再对外。
 */
function ensureLiveCollections() {
  const tpl = seed();
  store.forEachTenant(() => {
    let changed = false;
    if (!Array.isArray(DB.liveTasks)) { DB.liveTasks = tpl.liveTasks; changed = true; }
    if (!Array.isArray(DB.livePlayLogs)) { DB.livePlayLogs = []; changed = true; }
    if (!Array.isArray(DB.liveSessions)) { DB.liveSessions = []; changed = true; }
    if (!Array.isArray(DB.cardKeys)) { DB.cardKeys = tpl.cardKeys; changed = true; }
    // 商品素材库（P2）：话术与弹幕应答的素材依据
    if (!Array.isArray(DB.products)) { DB.products = tpl.products; changed = true; }
    // 碎音频切片与二创池
    if (!Array.isArray(DB.audioFragments)) { DB.audioFragments = []; changed = true; }
    // 场次模板（P2 一键套用商品/话术/分时段/定时配置）
    if (!Array.isArray(DB.sessionTemplates)) { DB.sessionTemplates = []; changed = true; }
    // 公屏未命中高频提问池（辅助商户一键收录关键词规则）
    if (!Array.isArray(DB.unmatchedBullets)) { DB.unmatchedBullets = []; changed = true; }
    // 品牌迁移：存量租户的 settings 里还留着改名前的「全域智营」，
    // 只改「恰好等于旧默认值」的，避免覆盖客户自己改过的平台名。
    if (DB.settings) {
      const st = DB.settings;
      if (st.platformName === '全域智营') { st.platformName = '智讯云播'; changed = true; }
      if (st.slogan === '全域流量 · AI 驱动 · 持续增长') { st.slogan = '智讯云播 · 让每场直播都成为增长引擎'; changed = true; }
    }
    // meta.name 也是品牌位（导出备份/关于页会显示）
    if (DB.meta && DB.meta.name && /全域智营|OmniGrowth|LiveCloud AI/.test(String(DB.meta.name))) {
      DB.meta.name = String(DB.meta.name)
        .replace(/全域智营/g, '智讯云播')
        .replace(/OmniGrowth/g, 'Zhixun LiveCloud')
        .replace(/LiveCloud\s+AI/g, 'LiveCloud');
      changed = true;
    }
    // 老音色记录补 mode：v2.4 之前没有这个概念，前端会把内置音色误显示成「演示」
    for (const v of (DB.voiceClones || [])) {
      if (v.mode === undefined) {
        v.mode = v.engine === '声音克隆' ? 'demo' : 'builtin';
        changed = true;
      }
    }
    // 老租户补 TTS / 声音复刻字段：不补的话前端设置页读不到 key 是否已配置
    if (DB.settings && DB.settings.ttsFormat === undefined) { DB.settings.ttsFormat = 'mp3'; changed = true; }
    if (DB.settings && DB.settings.voiceCloneTargetModel === undefined) { DB.settings.voiceCloneTargetModel = tts.DEFAULT_ALIYUN_CLONE_MODEL; changed = true; }
    // 老用户补安全字段：没有「改过密」记录的，一律要求下次登录改密
    for (const u of (DB.users || [])) {
      if (u.pwdMustChange === undefined) { u.pwdMustChange = !u.pwdChangedAt; changed = true; }
      if (u.pwdChangedAt === undefined) { u.pwdChangedAt = ''; changed = true; }
    }
    if (changed) saveDB();
  });
}
ensureLiveCollections();

/* ---------------- 云播控会话中枢：WS 指令流的服务端大脑 ---------------- */
const TTS_CACHE_DIR = tts.cacheDir(DATA_DIR);

/**
 * 版本号唯一来源。
 * 之前 /api/health、/api/system/info、启动横幅三处各写各的，改版本时漏一处就会出现
 * 「报告里写的 2.3.1，横幅却写 v2.4」这种自相矛盾。压测报告会直接引用这个值。
 */
const PRODUCT_VERSION = require('./lib/version').VERSION;

/** 按租户读设置（DB 代理已透明解密敏感字段） */
function tenantSettings(tenantId) {
  return withTenant(tenantId, () => JSON.parse(JSON.stringify(DB.settings || {})));
}

/** 平台托管全局密钥池（平台租户 DB.settings 优先，其次环境变量 ZX_AI_* / ZX_TTS_*） */
function getPlatformHostedSettings() {
  let ps = {};
  try {
    ps = withTenant(PLATFORM_TENANT, () => JSON.parse(JSON.stringify(DB.settings || {})));
  } catch (e) { ps = {}; }
  return {
    aiProvider: ps.aiProvider || process.env.ZX_AI_PROVIDER || '',
    aiBaseUrl: ps.aiBaseUrl || process.env.ZX_AI_BASE_URL || '',
    aiModel: ps.aiModel || process.env.ZX_AI_MODEL || '',
    aiApiKey: ps.aiApiKey || process.env.ZX_AI_API_KEY || '',
    ttsProvider: ps.ttsProvider || process.env.ZX_TTS_PROVIDER || '',
    ttsBaseUrl: ps.ttsBaseUrl || process.env.ZX_TTS_BASE_URL || '',
    ttsApiKey: ps.ttsApiKey || process.env.ZX_TTS_API_KEY || '',
    ttsModel: ps.ttsModel || process.env.ZX_TTS_MODEL || '',
    ttsVoice: ps.ttsVoice || process.env.ZX_TTS_VOICE || '',
    ttsFormat: ps.ttsFormat || process.env.ZX_TTS_FORMAT || 'mp3',
    voiceCloneTargetModel: ps.voiceCloneTargetModel || process.env.ZX_VOICE_CLONE_TARGET_MODEL || tts.DEFAULT_ALIYUN_CLONE_MODEL,
    // 平台开关：允许租户自配 TTS Key（默认关，平台统一扣分口径；env ZX_ALLOW_TENANT_TTS_KEY=1 可兜底打开）
    allowTenantTtsKey: ps.allowTenantTtsKey === true || process.env.ZX_ALLOW_TENANT_TTS_KEY === '1',
    // 平台开关：允许自助注册试用（默认关，人工模式口径；env ZX_ALLOW_SELF_REGISTER=1 可兜底打开）
    // 显式关标记：后台把开关拨到「关」时落一个 allowSelfRegisterExplicit=false，
    // 用来覆盖 env 兜底 —— 否则运维在界面上关了、重启后 env 又把它打开，
    // 正是「有的人能关有的人关不掉」的来源。
    allowSelfRegister: ps.allowSelfRegisterExplicit === false
      ? false
      : (ps.allowSelfRegister === true || process.env.ZX_ALLOW_SELF_REGISTER === '1'),
  };
}

/** 自助注册是否开放（平台开关默认关；关时 /api/register 拒绝，账号只能由平台开通） */
function selfRegisterOpen() {
  return getPlatformHostedSettings().allowSelfRegister === true;
}

/**
 * 品牌视图 + 平台开关（登录页/H5 登录页据此决定是否显示「免费开通」）。
 *
 * 坑：以前只有未登录的 GET /api/brand 挂这个字段，而：
 *   · 已登录的 GET /api/brand（第二段同名路由）、GET /api/me、/api/bootstrap.__ctx.brand、
 *     登录返回体、注册返回体，全都是裸 publicBrandView() —— 没有该字段；
 *   · 前端判断写的是 allowSelfRegister === false 才隐藏。
 * 于是同一个 APP 里，「未登录首屏」和「登录态拿到的品牌」对同一个开关给出两种答案：
 * 平台明明关了自助注册，退出登录后 /api/brand 补齐字段前的一瞬间、或品牌来自 bootstrap
 * 时，又冒出「免费开通」入口。统一走这个函数，保证所有出口口径一致。
 */
function brandWithPlatformFlags(req, opts) {
  const br = currentBrand(req, opts);
  const sys = store.getMeta('system', {}) || {};
  return Object.assign(brandLib.publicBrandView(br), {
    allowSelfRegister: selfRegisterOpen(),
    maintenance: sys.maintenance === true,
    maintenanceNote: String(sys.maintenanceNote || ''),
    notice: String(sys.notice || ''),
  });
}

/** APP 版本发布配置（平台租户 settings；公开接口与下载页共用，见 lib/app-version.js） */
function getAppVersionSettings() {
  try {
    return withTenant(PLATFORM_TENANT, () => JSON.parse(JSON.stringify(DB.settings || {})));
  } catch (e) { return {}; }
}

/** 计算 H5 核心静态文件指纹（mtimeMs+size 哈希），热部署页面后无需重启也能被前端感知 */
function computeH5BuildHash() {
  // Web 热更新指纹：PC 端 index.html 加载 js/app.js，故也纳入指纹，避免 PC 用户
  // 的「页面已更新」提示与 H5 端不同步（app.html 加载 js/h5.js，分开统计）
  const files = ['app.html', 'css/h5.css', 'js/h5.js', 'js/app-shell.js', 'js/app.js'];
  const parts = files.map((rel) => {
    try {
      const st = fs.statSync(path.join(PUBLIC, rel));
      return rel + ':' + Math.trunc(st.mtimeMs) + ':' + st.size;
    } catch (e) {
      return rel + ':0:0';
    }
  });
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 10);
}

function buildPublicAppVersion(req) {
  return appVersionLib.publicAppVersion(getAppVersionSettings(), publicBaseUrl(req), {
    defaultWebVersion: PRODUCT_VERSION,
    webBuild: computeH5BuildHash(),
  });
}

/** 解析实际生效的 TTS/克隆配置（永不向租户前端泄露平台原密钥）。
 * 平台开关 allowTenantTtsKey（默认关）：关时忽略租户自配、强制走平台池扣分，
 * 并以 _ttsTenantKeyLocked 标记供前端提示「平台统一提供，已锁定」（已存的自配 Key 不删除）；
 * 开时恢复「租户自配优先，否则回落平台托管密钥池」。 */
function resolveTenantTtsSettings(rawSettings, opts) {
  const s = Object.assign({}, rawSettings || {});
  const ps = getPlatformHostedSettings();
  const locked = !ps.allowTenantTtsKey;
  // 分流语义：ttsModel=系统音色合成模型，voiceCloneTargetModel=克隆目标/克隆音色合成模型。
  // 存量配置把 ttsModel 填成 v3.5（不支持系统音色）时纠正为 v3-flash，避免部署后试听仍被拒。
  const normalizeSplit = (cfg) => {
    const out = Object.assign({}, cfg);
    if (String(out.ttsProvider || '').toLowerCase() === 'aliyun' && /^cosyvoice-v3\.5-(flash|plus)$/i.test(String(out.ttsModel || ''))) {
      out.ttsModel = tts.DEFAULT_ALIYUN_MODEL;
    }
    if (!out.voiceCloneTargetModel) out.voiceCloneTargetModel = tts.DEFAULT_ALIYUN_CLONE_MODEL;
    return out;
  };
  if (!locked && tts.configured(s)) {
    return Object.assign(normalizeSplit(s), { _ttsSourceMode: 'tenant', _ttsTenantKeyLocked: false });
  }
  const allowPool = s.allowPlatformKeyPool !== false && !(opts && opts.noFallback);
  if (!allowPool) return Object.assign({}, s, { _ttsSourceMode: 'none', _ttsTenantKeyLocked: locked });
  if (tts.configured(ps)) {
    return Object.assign(normalizeSplit(Object.assign({}, s, {
      ttsProvider: ps.ttsProvider,
      ttsBaseUrl: ps.ttsBaseUrl,
      ttsApiKey: ps.ttsApiKey,
      ttsModel: ps.ttsModel,
      ttsVoice: s.ttsVoice || ps.ttsVoice,
      ttsFormat: s.ttsFormat || ps.ttsFormat || 'mp3',
      // 平台池模式下克隆目标以平台池为准，不让租户旧值（如 cosyvoice-v2）覆盖分流口径
      voiceCloneTargetModel: ps.voiceCloneTargetModel,
    })), {
      _ttsSourceMode: 'platform',
      _ttsTenantKeyLocked: locked,
    });
  }
  return Object.assign({}, s, { _ttsSourceMode: 'none', _ttsTenantKeyLocked: locked });
}

/**
 * 真实 TTS：音频落在 data/tts-cache，播放器通过 /api/live/audio/<file>?sig=... 拉取。
 * 没配 key 时返回 null → hub 降级成 text-only（浏览器本地语音朗读），播控不中断。
 */
function splitForTtsChunks(text, maxLen) {
  const limit = Math.max(200, Number(maxLen) || 1400);
  const raw = String(text || '').replace(/\r/g, '').trim();
  if (!raw) return [];
  if (raw.length <= limit) return [raw];
  const out = [];
  let buf = '';
  const pieces = raw.split(/(?<=[。！？.!?\n])/);
  for (const part of pieces) {
    if (!part) continue;
    if ((buf + part).length <= limit) {
      buf += part;
    } else {
      if (buf.trim()) out.push(buf.trim());
      if (part.length <= limit) {
        buf = part;
      } else {
        for (let i = 0; i < part.length; i += limit) {
          out.push(part.slice(i, i + limit));
        }
        buf = '';
      }
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

function mergeAudioChunksToFile(files, ext) {
  const list = (files || []).filter(Boolean);
  if (!list.length) return null;
  const fpaths = list.map((f) => path.join(TTS_CACHE_DIR, path.basename(String(f)))).filter((fp) => fs.existsSync(fp));
  if (!fpaths.length) return null;
  if (fpaths.length === 1) return path.basename(fpaths[0]);
  const cleanExt = String(ext || 'mp3').replace(/^\./, '').toLowerCase() || 'mp3';
  const bufs = fpaths.map((fp) => fs.readFileSync(fp));
  let merged;
  if (cleanExt === 'wav') {
    const first = bufs[0];
    if (first.length > 44 && first.slice(0, 4).toString('ascii') === 'RIFF') {
      const header = Buffer.from(first.slice(0, 44));
      const dataParts = bufs.map((b) => (b.length > 44 && b.slice(0, 4).toString('ascii') === 'RIFF') ? b.slice(44) : b);
      const dataBuf = Buffer.concat(dataParts);
      header.writeUInt32LE(36 + dataBuf.length, 4);
      header.writeUInt32LE(dataBuf.length, 40);
      merged = Buffer.concat([header, dataBuf]);
    } else {
      merged = Buffer.concat(bufs);
    }
  } else {
    merged = Buffer.concat(bufs);
  }
  const hash = crypto.createHash('sha1').update(merged).digest('hex').slice(0, 20);
  const outName = 'synth-' + hash + '.' + cleanExt;
  fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
  fs.writeFileSync(path.join(TTS_CACHE_DIR, outName), merged);
  return outName;
}

/** 租户侧中性失败文案：合成失败只告诉租户「暂时不可用」，详细原因（未配置/厂商错误/指引）只进服务端日志供运营排查 */
const TTS_TENANT_FAIL = '语音合成暂时不可用，请稍后再试';
function ttsFail(where, detail) {
  try { fileLog.warn('tts', where + '：' + String(detail || '')); } catch (e) { /* 日志失败不影响主流程 */ }
  return { ok: false, reason: TTS_TENANT_FAIL };
}

async function synthesizeFor(text, opts) {
  const o = opts || {};
  // 所有送 TTS 的路径（整稿合成 / 分段 / 试听 / 播控实时合成）统一走这一漏斗，
  // 在此用与播控改文同一清洗函数去掉 Markdown 符号，保证合成文本无星号残留。
  const cleanText = liveAi.cleanSpokenText(text);
  if (!cleanText) return { ok: false, reason: '空文本' };
  const tid = o.tenantId || PLATFORM_TENANT;
  let settings = {};
  let voice = o.voice;
  let voiceKind = 'system';
  let cloneRecordModel = '';
  let unmappedPreset = false;
  let cloneNotReady = false;
  try {
    withTenant(tid, () => {
      settings = resolveTenantTtsSettings(DB.settings || {});
      /**
       * 音色解析：任务里存的是 voiceClones 的本地 id，
       * 真正拿去合成的必须是服务商返回的 providerVoiceId（如 cosyvoice-v3.5-flash-zxab12-xxxx）。
       * 找不到（内置音色 / 演示模式）就回落到传进来的原值。
       */
      if (voice) {
        const vc = (DB.voiceClones || []).find((x) => x.id === voice || x.providerVoiceId === voice);
        if (vc && vc.providerVoiceId) {
          voice = vc.providerVoiceId;
          voiceKind = 'clone';
          cloneRecordModel = vc.providerModel || vc.cloneTargetModel || vc.targetModel || '';
        }
        else if (vc && vc.providerVoices) {
          // 系统预置音色：按当前 TTS 服务商取映射的厂商音色 ID；无映射不发本地 id
          //（厂商必然 400 拒绝、静默无声），也不拿别的音色冒充，直接降级并给出原因。
          const mapped = voicePresets.mappedVoiceId(vc, tts.pickConfig(settings).provider);
          if (mapped) voice = mapped;
          else unmappedPreset = true;
        }
        else if (vc && vc.mode === 'real') cloneNotReady = true; // 真实克隆尚无厂商音色 ID（训练中/失败）
        else if (vc) voice = ''; // 种子/演示/内置音色无厂商映射：交给服务商默认音色兜底（'' → 配置默认音色）
      }
    });
  } catch (e) { return ttsFail('音色解析失败 tenant=' + tid, e && e.message ? e.message : e); }
  if (unmappedPreset) return { ok: false, reason: '该音色暂不可试听' };
  if (cloneNotReady) return { ok: false, reason: '克隆音色尚未就绪，请稍后再试或换一个音色' };
  if (!tts.configured(settings)) return ttsFail('TTS 未配置 tenant=' + tid, '平台池与租户自配均无可用 TTS Key（sourceMode=' + (settings._ttsSourceMode || 'none') + '）');
  // 双模型分流（仅 aliyun）：系统音色 v3-flash，克隆音色按记录/推断/历史配置走其克隆模型（默认 v3.5-flash）
  let synthesisModel = '';
  if (tts.pickConfig(settings).provider === 'aliyun') {
    synthesisModel = tts.resolveAliyunSynthesisModel({
      voiceKind,
      voiceId: voice,
      recordModel: cloneRecordModel,
      cloneTargetModel: settings.voiceCloneTargetModel,
    });
    settings = Object.assign({}, settings, { ttsModel: synthesisModel });
  }
  const ext = String(settings.ttsFormat || 'mp3').replace(/^\./, '') || 'mp3';

  const r = await tts.synthesize({
    text: cleanText,
    voice,
    speed: o.speed,
    format: ext,
    language: o.language || '中文',
    dialect: o.dialect || '普通话',
    polyphoneRules: o.polyphoneRules || '',
    dataDir: DATA_DIR,
    config: settings,
  });
  if (!r.ok || !r.file) return ttsFail('TTS 合成失败 tenant=' + tid, r.reason || 'TTS 合成失败');

  const fname = path.basename(String(r.file));
  // 真实生成（非缓存命中）时：记录合成字数流水并温和扣减「合成字数」（不因余额为 0 阻断正在播的场次）
  if (!o.skipLedger && !r.cached && r.billableChars > 0) {
    try {
      withTenant(tid, () => {
        if (!Array.isArray(DB.syntheticLedgers)) DB.syntheticLedgers = [];
        DB.syntheticLedgers.unshift({
          id: uid(),
          title: '云端 TTS 实时合成（' + (r.provider || '') + '）',
          script: String(cleanText || '').slice(0, 80),
          chars: r.billableChars,
          duration: Math.max(1, Math.round((r.durationMs || 1000) / 1000)) + 's',
          status: '已合成',
          createdAt: now(),
        });
        if (DB.syntheticLedgers.length > 1000) DB.syntheticLedgers.length = 1000;
        const curChars = balanceOf('合成字数');
        if (curChars > 0) {
          const deduct = Math.min(curChars, r.billableChars);
          DB.ledgers.unshift({
            id: uid(), type: '合成字数', direction: '支出', amount: deduct,
            reason: 'TTS 实时合成（' + (r.provider || '') + ' · 计费 ' + r.billableChars + ' 字符）',
            bizType: '音频生成',
            createdAt: now(),
          });
        }
        saveDB();
      });
    } catch (e) { /* 账务记账失败不影响出声 */ }
  }

  return {
    ok: true,
    url: '/api/live/audio/' + encodeURIComponent(fname) + '?sig=' + sampleSig(fname),
    provider: r.provider || '',
    model: r.model || synthesisModel || '',
    voiceKind,
    file: fname,
    cached: !!r.cached,
    billableChars: Number(r.billableChars) || 0,
    savedChars: Number(r.savedChars) || 0,
  };
}

const liveHub = hubLib.createHub({
  now: () => Date.now(),
  log: (s) => { if (process.env.LIVE_WS_DEBUG === '1') console.log('[live-ws] ' + s); },
  authenticate: (token, taskId) => {
    const sess = token ? store.getSession(String(token)) : null;
    if (!sess) return null;
    const dataTenant = sess.impersonate || sess.tenantId;
    const u = withTenant(dataTenant, () => (DB.users || []).find(x => x.id === sess.userId));
    // 初始口令未改 / 停用账号不允许开播（与 HTTP 强制改密闸门保持一致）
    if (!u || u.status === '停用' || u.pwdMustChange) return null;
    return { tenantId: dataTenant, userId: sess.userId, username: u.username, role: u.role };
  },
  loadTask: (tenantId, taskId) => withTenant(tenantId, () => {
    const t = (DB.liveTasks || []).find(x => x.id === taskId);
    return t ? JSON.parse(JSON.stringify(t)) : null;
  }),
  onEvent: (tenantId, taskId, ev) => {
    try {
      withTenant(tenantId, () => {
        const t = (DB.liveTasks || []).find(x => x.id === taskId);
        if (!t) return;
        pushPlayLog(t, {
          type: ev.type || '播报', name: ev.name || '', text: ev.text || '',
        }, (t.voice && t.voice.anchor) || '');
        saveDB();
      });
    } catch (e) { console.error('[live-ws] 落播报流水失败：' + e.message); }
  },
  synthesize: synthesizeFor,
  rewriteText: async (item, session, ctx) => {
    try {
      const t = session.task || {};
      return await withTenant(session.tenantId || PLATFORM_TENANT, async () => {
        const curTask = (DB.liveTasks || []).find((x) => x.id === session.taskId) || t;
        const prod = liveSchedule.resolveActiveProduct({
          task: curTask,
          item,
          segIndex: session.plan && session.plan.cursor ? session.plan.cursor.script : 0,
          products: DB.products || [],
        });
        return await liveAi.rewriteLiveLine({
          text: item.text || '',
          mode: ctx.mode || 'off',
          product: prod,
          customerPrompt: curTask.customerPrompt || '',
          language: ctx.language || curTask.language || '中文',
          dialect: ctx.dialect || curTask.dialect || '普通话',
          seed: String(session.seq || 0) + '|' + String(item.id || ''),
          ai,
        });
      });
    } catch (e) { return { text: String(item.text || ''), source: 'error' }; }
  },
  translateText: async (text, session) => {
    try {
      const lang = (session && session.cfg && session.cfg.language) || '中文';
      if (!liveAi.isForeignLanguage(lang)) return { text, translated: false };
      return await withTenant(session.tenantId || PLATFORM_TENANT, async () => {
        return await liveAi.translateForLive({ text, targetLanguage: lang, ai });
      });
    } catch (e) { return { text, translated: false }; }
  },
  replyFor: async (bullet, session) => {
    try {
      const t = session.task || {};
      const question = String(bullet.content || '');
      const nickname = String(bullet.nickname || '观众');
      const language = (session.cfg && session.cfg.language) || t.language || '中文';

      return await withTenant(session.tenantId || PLATFORM_TENANT, async () => {
        const curTask = (DB.liveTasks || []).find((x) => x.id === session.taskId) || t;
        const prod = liveSchedule.resolveActiveProduct({
          task: curTask,
          item: session.current || null,
          segIndex: session.plan && session.plan.cursor ? session.plan.cursor.script : 0,
          products: DB.products || [],
        });
        const guards = {
          blockedQuestionWords: (DB.settings && DB.settings.blockedQuestionWords) || [],
          blockedReplyWords: (DB.settings && DB.settings.blockedReplyWords) || [],
          blockedUsers: (DB.settings && DB.settings.blockedUsers) || [],
          hostNicknames: (DB.settings && DB.settings.hostNicknames) || [],
        };
        const r = await liveAi.replyBulletWithAI({
          question,
          nickname,
          kind: bullet.kind || 'reply',
          product: prod,
          customerPrompt: curTask.customerPrompt || '',
          language,
          guards,
          dupScope: 'ws|' + (session.tenantId || '') + '|' + (session.taskId || ''),
          ai,
          groundFn: (q) => groundReplyFromProducts(q, prod ? prod.id : curTask.productId),
          localSuggest: (q, nick) => {
            const loc = live.suggestReply({
              question: q, nickname: nick,
              kind: 'reply', platform: t.platform || '抖音', scope: 'local', nowMs: Date.now(),
            });
            return loc && loc.reply ? loc.reply : '';
          },
        });
        if (r.blocked) return { blocked: true, reason: r.reason };
        return {
          reply: r.reply || '',
          translated: r.source === 'ai' && liveAi.isForeignLanguage(language),
          source: r.source,
        };
      });
    } catch (e) { return ''; }
  },
});

const giftThrottleMap = new Map();
const barrageHub = barrageCol.createBarrageHub({
  log: (m) => { if (process.env.BARRAGE_DEBUG === '1') console.log('[barrage] ' + m); },
  onEvent: async ({ tenantId, taskId, platform, event, session }) => {
    const tid = tenantId || PLATFORM_TENANT;
    const roomLabel = (session && session.roomId) ? (`${session.platformName}-${session.roomId}`) : taskId;
    let chatOut = null;

    if (event.kind === 'reply') {
      chatOut = await withTenant(tid, async () => await ingestChat({
        room: roomLabel,
        user: event.nickname,
        content: event.content,
        direction: '收到',
        platform,
      }));
    }

    let hubOut = null;
    if (liveHub.sessions.has(taskId)) {
      if (event.kind === 'gift') {
        const lastGift = giftThrottleMap.get(taskId) || 0;
        if (Date.now() - lastGift >= 5000) {
          giftThrottleMap.set(taskId, Date.now());
          const giftText = `感谢 ${event.nickname} 送出的 ${event.giftName}${event.giftCount > 1 ? (' ×' + event.giftCount) : ''}，谢谢老板支持！`;
          hubOut = await liveHub.pushForced(taskId, { kind: 'gift', text: giftText, source: '礼物感谢' });
        }
      } else {
        const pseudo = { id: 'barrage-' + taskId, closed: false, ready: true, meta: { taskId }, send: () => true };
        hubOut = await liveHub.onBullet(pseudo, {
          kind: event.kind,
          nickname: event.nickname,
          content: event.content,
          online: event.online || (session && session.online) || 0,
          genMs: event.kind === 'reply' ? 2500 : 0,
        });
      }
      const ls = liveHub.getSession(taskId);
      if (ls) {
        liveHub.broadcast(ls, protocol.S2C.ROOM_STATS, {
          online: Math.max(ls.players.size, (session && session.online) || 0),
          played: ls.stats.played,
          bullets: (session && session.stats.total) || ls.stats.bullets,
          replies: ls.stats.replies,
          errors: ls.stats.errors,
        }, ls.seq);
      }
    }
    return { chat: chatOut, hub: hubOut };
  },
});

function barrageSecret(tenantId) {
  let base = '';
  try {
    base = withTenant(tenantId || PLATFORM_TENANT, () => (DB && DB.settings && DB.settings.__sigBase) || '');
  } catch (e) {}
  return String(base || process.env.OMNI_SECRET_KEY || 'zhixun-barrage-secret');
}

function barrageToken(tenantId, taskId) {
  const payload = Buffer.from(String(tenantId || '') + '|' + String(taskId || ''), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', barrageSecret(tenantId)).update('barrage|' + payload).digest('hex').slice(0, 24);
  return payload + '.' + sig;
}

function verifyBarrageToken(tok) {
  const s = String(tok || '').trim();
  const dot = s.indexOf('.');
  if (dot <= 0) return null;
  const payload = s.slice(0, dot);
  const sig = s.slice(dot + 1);
  let tenantId = '';
  let taskId = '';
  try {
    const raw = Buffer.from(payload, 'base64url').toString('utf8');
    const bar = raw.indexOf('|');
    if (bar <= 0) return null;
    tenantId = raw.slice(0, bar);
    taskId = raw.slice(bar + 1);
  } catch (e) { return null; }
  const expected = crypto.createHmac('sha256', barrageSecret(tenantId)).update('barrage|' + payload).digest('hex').slice(0, 24);
  const ba = Buffer.from(sig, 'utf8');
  const bb = Buffer.from(expected, 'utf8');
  if (ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return null;
  return { tenantId, taskId };
}

/**
 * 用商品素材自动生成 4 段口播（P2）。
 * 结构与人工写的话术一致：[{key,name,text,minutes}]，
 * 这样提词器 / 播控台 / 播放器都不需要为「自动生成」单独适配。
 */
/**
 * 普通直播（无商品）兜底话术：欢迎/主题/互动/收尾，不带价格与购物车话术。
 */
function buildNormalStream(task) {
  const t = task || {};
  const topic = t.customerPrompt ? String(t.customerPrompt).slice(0, 60) : (t.name || '今天的主题');
  return [
    { key: 'n1', productId: '', name: '开场欢迎', minutes: 2, text: '欢迎来到直播间，新进来的朋友点个关注，今天和大家聊聊' + topic + '，有想问的直接打在公屏上。' },
    { key: 'n2', productId: '', name: '主题分享', minutes: 4, text: '先说说今天这个主题里最值得注意的几点，我会结合实际例子慢慢讲，听不懂的地方随时提问。' },
    { key: 'n3', productId: '', name: '互动问答', minutes: 4, loop: true, text: '公屏问题我挨个看，重复的我就不重复念了；想让我展开讲哪一块，扣个数字告诉我。' },
    { key: 'n4', productId: '', name: '收尾预告', minutes: 2, text: '今天就先聊到这儿，点关注不迷路，下次开播时间我会提前在主页预告，谢谢大家陪我聊天。' },
  ];
}

function buildProductStream(prod, opts = {}) {
  const p = prod || {};
  const pid = p.id || '';
  const liveType = opts.liveType || '带货';
  if (liveType === '普通') return buildNormalStream(opts.task || {});
  const points = (Array.isArray(p.sellingPoints) ? p.sellingPoints : [])
    .map((x) => String(x).replace(/^[0-9]+[.、]\s*/, '')).filter(Boolean);
  const p1 = points[0] || '品质有保障';
  const p2 = points[1] || '性价比很高';
  const p3 = points[2] || '售后无忧';
  const name = p.name || '这款商品';
  const mech = String(opts.priceMechanism || '').trim();
  const priceLine = (p.originPrice > p.price
    ? '原价 ' + p.originPrice + '，今天直播间到手 ' + p.price + ' 元'
    : '直播间到手 ' + p.price + ' 元') + (mech ? '（' + mech + '）' : '');
  const cartLine = opts.cartLink ? '链接已经挂在小黄车里了，点下方购物车就能拍。' : '喜欢就点小黄车，不喜欢也可以先关注，我每天这个点都在。';

  if (liveType === '团购') {
    const gb = opts.groupBuy || {};
    const addr = String(gb.storeAddress || '').trim();
    const hours = String(gb.businessHours || '').trim();
    const coupon = String(gb.couponNote || '').trim() || '下单后凭核销码到店使用，过期未用可退';
    return [
      {
        key: (pid ? pid + '_' : '') + 'g1', productId: pid, name: name + '·开场暖场', minutes: 2,
        text: '欢迎来到直播间，今天给大家带来的是' + name + '，' + priceLine + '。' + (addr ? '门店地址在' + addr + '，附近的朋友可以看看。' : ''),
      },
      {
        key: (pid ? pid + '_' : '') + 'g2', productId: pid, name: name + '·套餐讲解', minutes: 3,
        text: name + '包含这几项：' + p1 + '、' + p2 + '、' + p3 + '。' + (hours ? '营业时间是' + hours + '，' : '') + '有想了解的地方公屏打字，我一个个回。',
      },
      {
        key: (pid ? pid + '_' : '') + 'g3', productId: pid, name: name + '·核销说明', minutes: 3,
        text: '说一下使用方式：' + coupon + '。' + (addr ? '到店地址再重复一遍：' + addr + '。' : '') + (p.notes ? p.notes + '。' : ''),
      },
      {
        key: (pid ? pid + '_' : '') + 'g4', productId: pid, name: name + '·循环促单', minutes: 2, loop: true,
        text: '再给大家说一遍，' + name + '，' + priceLine + '，' + p1 + '。想去的先囤券，' + (hours ? '营业时间内' : '') + '随时能用。',
      },
    ];
  }

  return [
    {
      key: (pid ? pid + '_' : '') + 'p1', productId: pid, name: name + '·开场暖场', minutes: 2,
      text: '欢迎来到直播间，新来的朋友先点个关注，右下角点亮粉丝灯牌，' +
        '今天这场主推' + name + '，' + priceLine + '，先别急着划走，我给你讲清楚值不值。',
    },
    {
      key: (pid ? pid + '_' : '') + 'p2', productId: pid, name: name + '·卖点讲解', minutes: 3,
      text: name + '一共三个我特别想说的点：第一，' + p1 + '；第二，' + p2 + '；第三，' + p3 +
        '。' + (p.params ? '参数是这样的：' + p.params + '。' : '') +
        '有想了解的地方，公屏上打字，我一个个回。',
    },
    {
      key: (pid ? pid + '_' : '') + 'p3', productId: pid, name: name + '·疑虑回应', minutes: 3,
      text: '刚有朋友问会不会不合适、能不能退，我说清楚：' +
        (p.stock > 0 ? '现在现货 ' + p.stock + ' ' + (p.unit || '件') + '，拍了当天就能发。' : '目前排单发货。') +
        (p.notes ? p.notes + '。' : '') +
        '收到货有问题直接找客服，我们做的是长期生意，不会为了这一单砸招牌。',
    },
    {
      key: (pid ? pid + '_' : '') + 'p4', productId: pid, name: name + '·循环卖点', minutes: 2, loop: true,
      text: '再给大家说一遍，' + name + '，' + priceLine + '，' + p1 + '，' + p2 +
        '。' + cartLine,
    },
  ];
}

function buildQueueStream(prods) {
  const list = Array.isArray(prods) ? prods.filter(Boolean) : [];
  if (!list.length) return [];
  const out = [];
  for (const prod of list) {
    out.push(...buildProductStream(prod));
  }
  return out;
}

/**
 * 素材驱动应答（P2）。
 * 只回答「商品素材里有的东西」，命中不到就返回空串交给通用话术 ——
 * 这条边界比「让模型自由发挥」更值钱：直播间最怕 AI 编参数。
 *
 * @param {string} question 观众提问
 * @param {string} [productId] 指定商品；缺省用第一个在售商品
 * @returns {string} 应答文本，未命中返回 ''
 */
function groundReplyFromProducts(question, productId) {
  const q = String(question || '').trim();
  if (!q) return '';
  const list = (DB.products || []).filter((x) => x.status === '在售' || x.status === '预售');
  if (!list.length) return '';
  const prod = (productId && list.find((x) => x.id === productId)) || list[0];

  const priceHit = /(多少钱|价格|几块|优惠|便宜|多少米|售?价)/.test(q);
  const stockHit = /(有货|库存|还有吗|卖完|缺货|现货)/.test(q);
  const specHit = /(参数|规格|尺寸|型号|容量|配置|材质|怎么用|怎么使用|用法|续航|功率)/.test(q);

  if (priceHit) {
    const off = prod.originPrice > prod.price
      ? '，原价 ' + prod.originPrice + ' 元，现在直降 ' + (prod.originPrice - prod.price) + ' 元'
      : '';
    return '「' + prod.name + '」现在 ' + prod.price + ' 元' + off + '，' +
      (prod.unit ? '按' + prod.unit + '发' : '拍下就发') + '。';
  }
  if (stockHit) {
    return prod.stock > 0
      ? '「' + prod.name + '」还有 ' + prod.stock + ' ' + (prod.unit || '件') + '，现货当天就能发。'
      : '「' + prod.name + '」暂时缺货了，点上关注，到货第一时间通知你。';
  }
  if (specHit && prod.params) {
    return '「' + prod.name + '」的参数给你放这儿：' + prod.params.slice(0, 120);
  }

  // 卖点兜底：问题里出现某个卖点的关键词就复述那条卖点
  const points = Array.isArray(prod.sellingPoints) ? prod.sellingPoints : [];
  const hit = points.find((pt) => {
    const keys = String(pt).replace(/[0-9.、，,。；;：:（）()\s]/g, '').slice(0, 6);
    return keys && q.replace(/\s/g, '').includes(keys.slice(0, 4));
  });
  if (hit) return '「' + prod.name + '」' + String(hit).replace(/^[0-9]+[.、]\s*/, '') + '。';
  return '';
}

/**
 * 音色复刻状态轮询器：阿里 DashScope 的 create_voice 是异步的，
 * 必须有人去问「好了没」，否则用户只能手动点复查。
 * VOICE_POLLER=0 可关，VOICE_POLL_MS 调间隔。
 */
const voicePoller = process.env.VOICE_POLLER === '0' ? null : startVoiceClonePoller({
  store, DB, saveDB,
  queryClone: (voiceId, settings) => tts.queryCloneVoice(voiceId, resolveTenantTtsSettings(settings)),
  realCapable: (settings) => voiceClone.realCapable(resolveTenantTtsSettings(settings)),
  intervalMs: Number(process.env.VOICE_POLL_MS) || 20000,
  maxPolls: Number(process.env.VOICE_POLL_MAX) || 40,
  concurrency: Number(process.env.VOICE_POLL_CONCURRENCY) || 3,
  onEvent: (type, payload) => {
    // 落在审计里，方便事后追「这个音色到底什么时候好的」
    try {
      const ctx = { tenantId: payload.tenantId, dataTenant: payload.tenantId, userId: 'system', username: 'system', role: '系统', impersonate: false, ip: 'poller' };
      store.audit(
        ctx,
        'AI直播',
        type === 'ready' ? '音色复刻完成' : '音色复刻失败',
        payload.name || '',
        String(payload.voiceId || payload.reason || '').slice(0, 200),
        'poller'
      );
    } catch (e) { /* 审计失败不影响轮询 */ }
  },
  log: (m) => { if (process.env.VOICE_POLL_DEBUG === '1') console.log('[voice-poller] ' + m); },
  onError: (e) => { if (process.env.VOICE_POLL_DEBUG === '1') console.error('[voice-poller]', e.message); },
});

/** 直播播控定时器：5 秒推进一次，LIVE_TICKER=0 可关，LIVE_TICK_MS 可调 */
const liveTicker = process.env.LIVE_TICKER === '0' ? null : require('./lib/live-ticker').startLiveTicker({
  store, DB, eng, saveDB,
  intervalMs: Number(process.env.LIVE_TICK_MS) || 5000,
  onError: (e, t) => console.error('[live-ticker]', t ? t.name + '：' : '', e.message),
});

const ctxOf = (s) => ({
  tenantId: s.tenantId, dataTenant: s.impersonate || s.tenantId,
  userId: s.userId, username: s.username, role: s.role,
  impersonate: !!s.impersonate, ip: s.ip || ''
});

/** 把 seed() 的演示结构清空，得到一个「干净的新租户」（含试用配额与 OEM 品牌信息） */
function blankTenantData(companyName, adminUser, brand) {
  const b = brand || brandLib.defaultBrand();
  const base = seed();
  Object.keys(base).forEach(k => { if (Array.isArray(base[k])) base[k] = []; });
  base.settings.platformName = companyName;
  base.settings.brandCode = b.code || 'default';
  if (b.slogan) base.settings.slogan = b.slogan;
  base.users = adminUser ? [adminUser] : [];
  base.ledgers = brandLib.trialLedgersFor(b, uid, now());
  const trialHours = Math.max(1, Math.round((b.trial && b.trial.liveHours) || 2));
  const trialChars = (b.trial && b.trial.ttsChars) || 30000;

  if (companyName !== '平台控制台') {
    base.voiceClones = [
      { id: uid(), name: '晓雅（甜美女主播）', role: '主播', gender: '女声', language: '中文', dialect: '普通话', engine: '系统内置', scope: '私密', duration: '系统内置', status: '训练完成', mode: 'builtin', providerVoices: { aliyun: 'longxiaochun_v3', openai: 'nova' }, createdAt: now() },
      { id: uid(), name: '沉稳男助播', role: '助播', gender: '男声', language: '中文', dialect: '普通话', engine: '系统内置', scope: '私密', duration: '系统内置', status: '训练完成', mode: 'builtin', providerVoices: { aliyun: 'longshu_v3', openai: 'onyx' }, createdAt: now() }
    ];
    // 系统预置音色目录（带货/普通话/方言/多语种/特色），新租户开箱即有
    voicePresets.ensurePresets(base.voiceClones, uid, now);
    base.liveSeats = [
      {
        id: uid(), name: '1号直播机位（试用）', platform: '抖音', accountName: '待绑定直播间',
        // 试用席位开箱即是「已激活」：时长已经在 trialLedgersFor 里发过一次，
        // 所以 settledAt 直接落章，再点「激活」走 activateSeat 幂等保护，绝不二次发放。
        // （以前 status='空闲' 且未落章，管理页会冒出「立即激活」，点了白送一倍时长。）
        status: '已激活', origin: 'preset', grantedLedgerId: null, activatedAt: now(), settledAt: now(), grantedHours: 0,
        hours: trialHours, expiry: new Date(Date.now() + ((b.trial && b.trial.days) || 14) * 86400000).toISOString().slice(0, 10), createdAt: now()
      }
    ];
    base.products = [
      { id: uid(), name: '夏季冰丝防晒衣（示例商品）', price: 79, unit: '件', status: '在售', origin: 'preset', sellingPoints: ['示例卖点（须替换为核实过的真实卖点）'], notes: '示例商品：开播前请改成您的真实商品、价格与卖点', createdAt: now() }
    ];
    base.autoReplies = [
      { id: uid(), type: '关键词', keyword: '多少钱|价格|优惠', reply: '亲，价格和规格以商品页显示为准，点左下角购物车可以看详情哦~（示例回复，须替换）', enabled: '启用', matchType: '包含', priority: 10, minIntervalSeconds: 12, createdAt: now() },
      { id: uid(), type: '关键词', keyword: '怎么拍|链接|在哪买', reply: '点屏幕下方购物车就能看商品详情和下单方式哦~（示例回复，须替换）', enabled: '启用', matchType: '包含', priority: 8, minIntervalSeconds: 12, createdAt: now() },
      { id: uid(), type: '关键词', keyword: '发货|快递|几天到', reply: '发货时间和售后规则以商品页说明为准哦~（示例回复，须替换）', enabled: '启用', matchType: '包含', priority: 6, minIntervalSeconds: 15, createdAt: now() }
    ];
    // 重点行业包示例：私域经营打法（普通直播 + 定稿话术，新租户开箱可见可改）
    const privatePack = live.getIndustryPack('私域经营打法');
    if (privatePack) {
      const packBlocks = live.buildPackScript(privatePack, { seed: 'seed' });
      const packScriptId = uid();
      base.scripts = [{
        id: packScriptId, scene: '普通直播', product: '私域经营打法',
        origin: 'preset',
        industry: '私域经营打法', type: '行业模板', source: 'industry-pack',
        content: packBlocks.map((b) => '【' + b.name + '】' + b.text).join('\n\n'),
        riskLevel: 'ok', createdAt: now(),
      }];
      base.liveTasks = [{
        id: uid(), name: '示例 · 私域经营打法《不出门、不开口、可复制》', seatId: '', platform: '抖音',
        origin: 'preset',   // 系统预置样例：不计入「我的开播任务」，可一键清理
        remark: '示例任务：话术与直播间链接均为示例，开播前须替换为自己的商品、话术与真实链接',
        liveUrl: 'https://live.douyin.com/000000000', roomId: '000000000',
        scriptId: packScriptId, status: '未开播', mode: '全自动',
        liveType: '普通', industry: '私域经营打法',
        language: '中文', dialect: '普通话',
        stream: packBlocks.map((b) => ({ key: b.key, name: b.name, text: b.text, minutes: 0, loop: !!b.loop })),
        voice: { anchor: '', partners: [], rotateMinutes: 15 },
        tellTime: { enabled: true, style: '完整', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0 },
        insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
        progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
        createdAt: now()
      }];
    }
  }

  base.notices = [{
    id: uid(), title: '欢迎使用 ' + companyName,
    content: '账号已开通！已赠送 ' + trialHours + ' 小时直播时长 + ' + trialChars + ' 合成字数，并预置 ' + voicePresets.PRESETS.length + ' 个系统音色（带货/普通话/方言/多语种）、1 个试用直播位和示例商品。直接点击首页「三步极速开播向导」，30 秒即可开启第一场直播。',
    read: false, createdAt: now()
  }];
  return base;
}

function makeAdmin(username, password, name, role) {
  return {
    id: uid(), username, password: hashPwd(password), name, role,
    status: '启用', createdAt: now(),
    // 初始口令由管理员/平台设定，本人第一次登录必须改掉
    pwdChangedAt: '', pwdMustChange: true
  };
}

/**
 * 初始化：
 * 1. 平台租户（超管控制台）
 * 2. 若存在旧版 data/db.json 且尚未迁移，则整体迁入 t-demo 租户
 */
function bootstrapStore() {
  store.ensureTenant({ id: PLATFORM_TENANT, name: '平台控制台', plan: '自营', status: '正常' });
  if (!store.hasData(PLATFORM_TENANT)) {
    const data = blankTenantData('平台控制台', makeAdmin('admin', '123456', '平台超管', '平台超管'));
    data.meta.version = '2.0.0';
    store.writeColl(PLATFORM_TENANT, '__bootstrap__', []); // 占位，保证租户有数据
    store.runAs({ tenantId: PLATFORM_TENANT, dataTenant: PLATFORM_TENANT, userId: 'system', username: 'system', role: '平台超管' }, () => {
      Object.keys(data).forEach(k => { DB[k] = data[k]; });
      saveDB();
    });
  }

  // 旧版单文件数据迁移
  const migrated = store.getTenant('t-demo');
  if (!migrated && fs.existsSync(LEGACY_JSON)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_JSON, 'utf8'));
      const t = store.ensureTenant({ id: 't-demo', name: '演示租户（原单机版数据）', plan: '标准', status: '正常' });
      legacy.users = [makeAdmin('demo', '123456', '演示租户管理员', '企业管理员')];
      legacy.settings = Object.assign({}, seed().settings, legacy.settings, { platformName: '演示租户' });
      legacy.meta = Object.assign({}, legacy.meta, { version: '2.0.0' });
      Object.keys(legacy).forEach(k => store.writeColl('t-demo', k, legacy[k]));
      fs.renameSync(LEGACY_JSON, LEGACY_JSON + '.migrated');
      console.log('[迁移] 已将旧数据迁入租户 t-demo，原文件保留为 db.json.migrated');
      void t;
    } catch (e) {
      console.error('[迁移失败]', e.message);
    }
  }
  // 存量租户补齐系统预置音色目录（按 presetId 幂等，已有克隆音色不受影响）
  try {
    store.forEachTenant(() => {
      if (!Array.isArray(DB.voiceClones)) DB.voiceClones = [];
      if (voicePresets.ensurePresets(DB.voiceClones, uid, now) > 0) saveDB();
    });
  } catch (e) { console.error('[预置音色补齐]', e.message); }
  store.purgeSessions();
}
bootstrapStore();

/* ---------------- 额度与审计 ---------------- */

/** 当前租户某类额度余额（由流水汇总，不单独存余额字段，避免对不上账） */
function balanceOf(type) {
  const sum = (DB.ledgers || []).filter(l => l.type === type)
    .reduce((s, l) => s + (l.direction === '收入' ? 1 : -1) * Number(l.amount || 0), 0);
  // 流水金额按小时两位小数（或整数额度）入账；汇总后清掉浮点尾巴，避免 99.98000000000002 之类显示到账面
  return Math.round(sum * 100) / 100;
}

/** 扣费：余额不足直接抛错，避免白送算力。bizType 为业务变更类型（明细细化），不传时按事由推断 */
function charge(type, amount, reason, bizType) {
  if (!amount) return;
  const bal = balanceOf(type);
  if (bal < amount) throw new Error(`${type}余额不足（当前 ${bal}，本次需要 ${amount}），请点「联系开通 / 输入兑换码」补充`);
  DB.ledgers.unshift({ id: uid(), type, direction: '支出', amount, reason, bizType: ledgerTypes.isBizType(bizType) ? bizType : ledgerTypes.inferBizType({ reason, direction: '支出' }), createdAt: now() });
}

function audit(action, target, detail) {
  try {
    const ctx = store.context();
    if (ctx) store.audit(ctx, '业务操作', action, target || '', detail || '', ctx.ip || '');
  } catch (e) { /* 审计失败不影响主流程 */ }
  try { fileLog.info('audit', String(action || '') + ' ' + String(target || '') + ' ' + String(detail || '')); } catch (e) { /* 日志失败不影响主流程 */ }
}
function logTask(module, action, detail) {
  (DB.taskLogs || (DB.taskLogs = [])).unshift({ id: uid(), module, action, detail: detail || '', createdAt: now() });
}

/* ---------------- 直播任务辅助 ---------------- */

function fmtLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function mustTask(id) {
  const t = (DB.liveTasks || []).find((x) => x.id === id);
  if (!t) throw new Error('开播任务不存在');
  return t;
}

/** 播报流水：话术 / 报时 / 插话 进段落就记一条，供复盘与对账 */
function pushPlayLog(task, ev, voice) {
  if (!Array.isArray(DB.livePlayLogs)) DB.livePlayLogs = [];
  DB.livePlayLogs.unshift({
    id: uid(), taskId: task.id, task: task.name, type: ev.type,
    name: ev.name || '', text: String(ev.text || '').slice(0, 2000),
    chars: Number(ev.chars) || String(ev.text || '').replace(/\s+/g, '').length,
    voice: voice || '', createdAt: now(),
  });
  if (DB.livePlayLogs.length > 2000) DB.livePlayLogs.length = 2000;
}

/** 给前端看的实时视图：当前段、进度、该用谁的声音、下次报时 */
function taskView(task) {
  const t = Date.now();
  const st = eng.computeState(task, t);
  const v = eng.voicePlan(task, t);
  const nextTell = eng.nextTellTimeAt(task.tellTime, t);
  const curSeg = (task.stream || [])[st.cursor] || null;
  const activeProd = liveSchedule.resolveActiveProduct({
    task,
    item: curSeg,
    segIndex: st.cursor,
    products: DB.products || [],
  });
  return {
    id: task.id,
    status: task.status,
    liveType: task.liveType || '带货',
    liveTypeDefaulted: !task.liveType,
    cursor: st.cursor,
    segName: st.current ? st.current.name : '',
    segText: st.current ? st.current.text : '',
    segProgress: Math.round(st.segProgress * 100),
    remainSec: Math.round(st.remainMs / 1000),
    elapsedSec: Math.round(st.elapsedMs / 1000),
    totalSec: Math.round(st.timeline.totalMs / 1000),
    segments: st.timeline.items.map((i) => ({ index: i.index, name: i.name, loop: i.loop, durSec: Math.round(i.durMs / 1000), chars: i.chars })),
    voice: v,
    activeProductId: activeProd ? activeProd.id : (task.activeProductId || task.productId || ''),
    activeProductName: activeProd ? activeProd.name : '',
    activeSlotId: task.activeSlotId || '',
    productQueue: Array.isArray(task.productQueue) ? task.productQueue : [],
    timeSlots: Array.isArray(task.timeSlots) ? task.timeSlots : [],
    schedule: task.schedule || {},
    schedule: task.schedule || {},
    nextTellAt: nextTell ? new Date(nextTell).toISOString() : '',
    nextTellText: nextTell ? eng.renderTellTime(task.tellTime, nextTell, { online: task.online || 0 }) : '已关闭报时',
  };
}

function applyTaskTimeSlot(t, nowMs) {
  if (!t || !Array.isArray(t.timeSlots) || !t.timeSlots.length) return { changed: false };
  const slot = liveSchedule.pickTimeSlot(t.timeSlots, nowMs);
  if (!slot) return { changed: false };
  const sid = slot.id || (String(slot.startHM || slot.start || '') + '-' + String(slot.endHM || slot.end || ''));
  if (sid === t.activeSlotId) return { changed: false, slot };
  t.activeSlotId = sid;
  let updatedStream = false;
  if (slot.scriptId) {
    const sc = (DB.scripts || []).find((x) => x.id === slot.scriptId);
    if (sc && sc.content) {
      t.scriptId = sc.id;
      t.stream = eng.splitScript(sc.content);
      updatedStream = true;
    }
  }
  if (slot.productId) {
    const prod = (DB.products || []).find((x) => x.id === slot.productId && x.status !== '下架');
    if (prod) {
      t.productId = prod.id;
      t.activeProductId = prod.id;
      if (!updatedStream) {
        t.stream = buildProductStream(prod);
        updatedStream = true;
      }
    }
  }
  if (slot.anchorVoice) {
    if (!t.voice) t.voice = { anchor: '', partners: [], rotateMinutes: 15 };
    t.voice.anchor = slot.anchorVoice;
  }
  hydrateTaskPools(t);
  t.updatedAt = now();
  if (liveHub && typeof liveHub.reloadTask === 'function') {
    liveHub.reloadTask(t.id, t, '分时段策略切换：' + (slot.name || sid));
  }
  pushPlayLog(t, { type: '时段', name: slot.name || sid, text: '自动切入时段「' + (slot.name || sid) + '」' });
  return { changed: true, slot, updatedStream };
}

function switchTaskProductInternal(t, productId, opts) {
  const o = opts || {};
  const nextRes = liveSchedule.nextProductInQueue(t, DB.products || [], productId || '');
  const prod = nextRes ? nextRes.product : null;
  if (!prod) throw new Error('目标商品不存在或已下架');
  t.productId = prod.id;
  t.activeProductId = prod.id;
  if (!Array.isArray(t.productQueue)) t.productQueue = [];
  if (!t.productQueue.includes(prod.id)) t.productQueue.push(prod.id);
  const segStream = buildProductStream(prod, { liveType: t.liveType || '带货', priceMechanism: t.priceMechanism || '', cartLink: t.cartLink || '', groupBuy: t.groupBuy || {}, task: t });
  if (o.rebuildStream !== false) {
    t.stream = segStream;
  }
  t.updatedAt = now();
  if (liveHub && typeof liveHub.reloadTask === 'function') {
    liveHub.reloadTask(t.id, t, '切换讲解商品：' + prod.name);
    if (t.status === eng.STATUS.LIVE && segStream[0]) {
      liveHub.pushForced(t.id, segStream[0].text, { kind: '商品切换', name: '切品：' + prod.name });
    }
  }
  pushPlayLog(t, { type: '切品', name: prod.name, text: '主推切换为「' + prod.name + '」（' + prod.price + '元）' });
  logTask('AI直播', '切换商品', t.name + ' → ' + prod.name);
  saveDB();
  return { product: prod, stream: t.stream };
}

function startTaskInternal(t, nowMs, opts) {
  const ts = Number(nowMs) || Date.now();
  assertTenantCanStart();
  const hours = balanceOf('直播时长');
  if (hours <= 0) throw new Error('直播时长余额为 0，请先购买套餐或兑换卡密再开播');
  // 不足 1 分钟按 1 分钟计费（0.02 小时）：余额连最小计费单位都不到时直接拦下，不产生白播
  if (hours < 0.02) throw new Error('直播时长余额不足 1 分钟（当前 ' + hours + ' 小时），请先补充时长再开播');
  if (t.status === eng.STATUS.LIVE) return { item: t, view: taskView(t), msg: '已经在直播中' };

  applyTaskTimeSlot(t, ts);
  hydrateTaskPools(t);
  const audioMode = Number((t.audio && t.audio.mode) || 0);
  const hasPoolAudio = Boolean(
    (t.audio && Array.isArray(t.audio.hostPool) && t.audio.hostPool.length)
    || (t.audio && Array.isArray(t.audio.auxPool) && t.audio.auxPool.length)
    || (t.audio && Array.isArray(t.audio.remixPool) && t.audio.remixPool.length)
  );

  let autoScript = null;
  if (!([3, 4, 7].includes(audioMode) && hasPoolAudio)
      && (!Array.isArray(t.stream) || !t.stream.some((x) => x && String(x.text || '').trim()))) {
    if (t.liveType === '普通') {
      autoScript = buildNormalStream(t);
      t.stream = autoScript;
    } else {
    const queueProds = Array.isArray(t.productQueue) && t.productQueue.length
      ? t.productQueue.map((pid) => (DB.products || []).find((x) => x.id === pid && x.status !== '下架')).filter(Boolean)
      : [];
    if (queueProds.length > 1) {
      autoScript = buildQueueStream(queueProds);
      t.stream = autoScript;
      t.productId = queueProds[0].id;
      t.activeProductId = queueProds[0].id;
    } else {
      const prod = (DB.products || []).find((x) => x.id === (t.activeProductId || t.productId) && x.status !== '下架')
        || queueProds[0]
        || (DB.products || []).find((x) => x.status === '在售');
      if (prod) {
        autoScript = buildProductStream(prod, { liveType: t.liveType || '带货', priceMechanism: t.priceMechanism || '', cartLink: t.cartLink || '', groupBuy: t.groupBuy || {}, task: t });
        t.stream = autoScript;
        t.productId = prod.id;
        t.activeProductId = prod.id;
      }
    }
    }
  }
  const r = eng.start(t, ts);
  Object.assign(t, r.task);
  const prefix = (opts && opts.auto) ? '定时自动开播：' : '任务开播：';
  pushPlayLog(t, { type: '状态', name: '开播', text: prefix + t.name + (autoScript ? '（话术由商品素材自动生成）' : '') });
  logTask('AI直播', (opts && opts.auto) ? '定时开播' : '开播', t.name);
  saveDB();
  return {
    item: t, view: taskView(t),
    autoScript: !!autoScript, stream: autoScript || undefined,
    msg: '已开播，剩余时长 ' + hours.toFixed(1) + ' 小时' + (autoScript ? '；已按商品素材自动生成 ' + autoScript.length + ' 段话术' : ''),
  };
}

function stopTaskInternal(t, nowMs, opts) {
  const ts = Number(nowMs) || Date.now();
  const usedMs = eng.elapsedMs(t, ts);
  const startedAt = new Date(Number((t.progress || {}).startedAt) || ts).toISOString();
  const r = eng.stop(t, ts);
  Object.assign(t, r.task);
  const usedMin = Math.round(usedMs / 60000);
  const usedHours = Math.round((Math.max(1, usedMin) / 60) * 100) / 100;
  let chargeMsg = '';
  let billedHours = 0;
  let unpaidHours = 0;
  if (usedMs > 0) {
    // 按实际已用时长结算，但只扣到账面余额为止：超出的部分不再静默丢失，记进场次备注标「部分结算」。
    // （旧逻辑余额不足时整笔扣费失败、余额原样可再花，等于超播免费。）
    const balBefore = balanceOf('直播时长');
    billedHours = Math.round(Math.min(usedHours, Math.max(0, balBefore)) * 100) / 100;
    unpaidHours = Math.round((usedHours - billedHours) * 100) / 100;
    if (billedHours > 0) {
      charge('直播时长', billedHours, '开播消耗（' + Math.max(1, usedMin) + ' 分钟）', '自动扣除');
      chargeMsg = '本次消耗 ' + billedHours + ' 小时';
    }
    if (unpaidHours > 0) {
      chargeMsg += (chargeMsg ? '；' : '本场 ') + '剩余 ' + unpaidHours + ' 小时因余额不足未扣（已关播，实际已播 ' + usedHours + ' 小时）';
    }
  }
  if (!Array.isArray(DB.liveSessions)) DB.liveSessions = [];
  const sessRec = {
    id: uid(), taskId: t.id, task: t.name, platform: t.platform || '',
    startedAt, endedAt: new Date(ts).toISOString(),
    billedMs: usedMs, minutes: Math.max(1, usedMin), hours: usedHours,
    billedHours, unpaidHours,
    status: unpaidHours > 0 ? '部分结算' : '已结算', peakSegment: (eng.computeState(t, ts).current || {}).name || '',
    note: unpaidHours > 0 ? chargeMsg : '',
    createdAt: now(),
  };
  const rev = liveSchedule.buildSessionReview({
    session: sessRec,
    task: t,
    playLogs: DB.livePlayLogs || [],
    chats: DB.liveChats || [],
    unmatchedBullets: DB.unmatchedBullets || [],
    products: DB.products || [],
  });
  sessRec.summary = rev.metrics;
  DB.liveSessions.unshift(sessRec);
  if (DB.liveSessions.length > 2000) DB.liveSessions.length = 2000;
  const prefix = (opts && opts.auto) ? '定时自动关播，' : '关播，';
  pushPlayLog(t, { type: '状态', name: '关播', text: prefix + '本场 ' + Math.round(usedMs / 60000) + ' 分钟' });
  logTask('AI直播', (opts && opts.auto) ? '定时关播' : '关播', t.name + '（' + Math.round(usedMs / 60000) + ' 分钟）');
  try { liveHub.close(t.id); } catch (e) { /* ignore */ }
  saveDB();
  return { item: t, session: sessRec, review: rev, view: taskView(t), msg: '已关播，' + (chargeMsg || '本场未产生消耗'), balance: balanceOf('直播时长') };
}

function runLiveSchedulerTick(nowMs) {
  const ts = Number(nowMs) || Date.now();
  let actions = 0;
  try {
    store.forEachTenant((tenantId) => {
      const tenantRec = store.getTenant(tenantId);
      if (tenantRec && tenantRec.status !== '正常') return;
      let dirty = false;
      for (const t of (DB.liveTasks || [])) {
        if (!t) continue;
        // 1) 定时开播 / 关播
        const ev = liveSchedule.evaluateAutoSchedule(t, ts);
        if (ev.action === 'start') {
          try {
            if (!t.schedule) t.schedule = {};
            if (ev.marker) Object.assign(t.schedule, ev.marker);
            startTaskInternal(t, ts, { auto: true });
            dirty = true;
            actions++;
          } catch (e) { /* 余额为0或状态冲突跳过 */ }
        } else if (ev.action === 'stop') {
          try {
            if (!t.schedule) t.schedule = {};
            if (ev.marker) Object.assign(t.schedule, ev.marker);
            stopTaskInternal(t, ts, { auto: true });
            dirty = true;
            actions++;
          } catch (e) { /* ignore */ }
        }
        // 1.5) 时长余额耗尽自动关播：已播时长（暂停不计）顶到账面余额时关播结算，剩余不足部分记部分结算
        if (ev.action !== 'stop' && (t.status === eng.STATUS.LIVE || t.status === eng.STATUS.PAUSED)) {
          try {
            const accruedMin = Math.round(eng.elapsedMs(t, ts) / 60000);
            const accruedHours = Math.round((accruedMin / 60) * 100) / 100;
            if (accruedHours > 0 && balanceOf('直播时长') <= accruedHours) {
              stopTaskInternal(t, ts, { auto: true });
              dirty = true;
              actions++;
            }
          } catch (e) { /* ignore */ }
        }
        // 2) 运行中或待开播任务的分时段话术策略切换
        if (t.status === eng.STATUS.LIVE || t.status === eng.STATUS.PAUSED) {
          const slotRes = applyTaskTimeSlot(t, ts);
          if (slotRes.changed) {
            dirty = true;
            actions++;
          }
        }
      }
      if (dirty) saveDB();
    });
  } catch (e) { console.error('[live-schedule] tick: ' + e.message); }
  return actions;
}
/**
 * 服务重启恢复（诚实口径，2026-12-05 正式使用清理）：
 * - 音色复刻「训练中」且已拿到服务商音色 ID（mode=real）：轮询器重启后会继续向服务商查真实状态，
 *   保持「训练中」等待真实结果，不假标完成；没有服务商任务的（演示模式/未提交成功）标「训练失败」待重试。
 * - 获客任务「执行中」：执行器已下线，无法续跑，标「已中断」（原代码会随机生成假线索，已删除）。
 * - 视频合成「合成中」：标「合成失败」待重试，不假标完成。
 * - 实名「审核中」：等待平台人工审核，重启不改变其状态，保持原样（原代码假标「已认证」已删除）。
 */
function recoverPending() {
  let recovered = 0;
  store.forEachTenant(() => {
    let changed = false;
    (DB.voiceClones || []).forEach(v => {
      if (v.status !== '训练中') return;
      if (v.mode === 'real' && v.providerVoiceId) return; // 轮询器会续查服务商真实状态
      v.status = '训练失败';
      v.failReason = '服务重启中断，请重新训练';
      v.failedAt = now();
      changed = true; recovered++;
    });
    (DB.acqTasks || []).forEach(t => { if (t.status === '执行中') { t.status = '已中断'; t.finishedAt = now(); changed = true; recovered++; } });
    (DB.videoGenTasks || []).forEach(v => { if (v.status === '合成中') { v.status = '合成失败'; v.finishedAt = now(); changed = true; recovered++; } });
    if (changed) saveDB();
  });
  if (recovered) fileLog.warn('recover', '服务重启恢复：' + recovered + ' 条未完成任务已标失败/中断（不假完成）');
}
recoverPending();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.webmanifest': 'application/manifest+json; charset=utf-8', '.aac': 'audio/aac', '.webm': 'audio/webm', '.apk': 'application/vnd.android.package-archive' };

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' });
  res.end(JSON.stringify(obj));
}
function body(req, maxBytes) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 10e6;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) {
        tooLarge = true;
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('请求体过大（超过 ' + Math.round(limit / 1048576) + 'MB 限制）'), { status: 413 }));
      const s = Buffer.concat(chunks).toString('utf8');
      try { resolve(s ? JSON.parse(s) : {}); } catch (e) { resolve({}); }
    });
    req.on('error', () => { if (!tooLarge) resolve({}); });
  });
}

function serveAudioFile(req, res, fp, cacheHeader) {
  const ext = path.extname(fp).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  let stat;
  try { stat = fs.statSync(fp); } catch (e) { return json(res, 404, { code: 404, msg: '音频不存在' }); }
  const total = stat.size;
  const range = String((req && req.headers && req.headers.range) || '');
  const m = range.match(/^bytes=(\d*)-(\d*)$/);
  if (m && total > 0) {
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : total - 1;
    if (isNaN(start) || isNaN(end) || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + total });
      return res.end();
    }
    end = Math.min(end, total - 1);
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': cacheHeader || 'public, max-age=3600',
    });
    return fs.createReadStream(fp, { start, end }).pipe(res);
  }
  const qs = (() => {
    try { return new URL(String((req && req.url) || '/'), 'http://127.0.0.1').searchParams; } catch (e) { return null; }
  })();
  const dlName = (qs && qs.get('download') === '1')
    ? (path.basename(qs.get('name') || path.basename(fp)) || path.basename(fp))
    : '';
  const headers = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Cache-Control': cacheHeader || 'public, max-age=3600',
  };
  if (dlName) {
    headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(dlName);
  }
  res.writeHead(200, headers);
  return fs.createReadStream(fp).pipe(res);
}

function fragmentUrl(tenantId, poolId, file) {
  const t = path.basename(String(tenantId || PLATFORM_TENANT));
  const p = path.basename(String(poolId || ''));
  const f = path.basename(String(file || ''));
  const sig = sampleSig('frag|' + t + '|' + p + '|' + f);
  return '/api/live/fragments/' + encodeURIComponent(t) + '/' + encodeURIComponent(p) + '/' + encodeURIComponent(f) + '?sig=' + sig;
}

function hydrateTaskPools(task) {
  if (!task || !task.audio) return;
  const tid = (store.context() && store.context().dataTenant) || PLATFORM_TENANT;
  const pools = DB.audioFragments || [];
  const bindOne = (idKey, arrKey) => {
    const pid = String(task.audio[idKey] || '').trim();
    if (!pid) return;
    const pool = pools.find((x) => x.id === pid);
    if (!pool || !Array.isArray(pool.slices)) return;
    task.audio[arrKey] = pool.slices.map((sl) => ({
      id: sl.id,
      name: sl.name || sl.file,
      durSec: Number(sl.durSec) || Math.round(((Number(sl.durMs) || 8000) / 1000) * 10) / 10,
      durMs: Number(sl.durMs) || Math.round((Number(sl.durSec) || 8) * 1000),
      text: sl.text || '',
      url: fragmentUrl(tid, pool.id, sl.file),
    }));
  };
  bindOne('hostPoolId', 'hostPool');
  bindOne('auxPoolId', 'auxPool');
  bindOne('remixPoolId', 'remixPool');
}

// ---------- 抖音开放平台 OAuth 适配器 ----------
const DY_AUTH = 'https://open.douyin.com/platform/oauth/connect';
const DY_TOKEN = 'https://open.douyin.com/oauth/access_token/';
const DY_USERINFO = 'https://open.douyin.com/oauth/userinfo/';
const DY_REFRESH = 'https://open.douyin.com/oauth/refresh_token/';
const dyStates = new Map();

function dyConfig() { return DB.settings || {}; }
async function dyPost(url, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { throw new Error('抖音接口返回异常：' + String(t).slice(0, 160)); }
}
function dyError(j) {
  if (!j) return '空响应';
  if (j.data && j.data.error_code && j.data.error_code !== 0) return j.data.description || j.data.message || ('错误码 ' + j.data.error_code);
  if (j.error_code && j.error_code !== 0) return j.err_msg || j.description || ('错误码 ' + j.error_code);
  if (j.message && j.message !== 'success') return j.message;
  return '';
}
function dySaveAccount(user, token, mock) {
  const openId = (user && user.open_id) || token.open_id || '';
  const existing = (DB.socialAccounts || []).find(a => a.openId === openId && openId);
  const rec = existing || { id: uid(), createdAt: now() };
  Object.assign(rec, {
    platform: '抖音',
    nickname: (user && (user.nickname || user.nick_name)) || ('抖音用户' + String(openId).slice(-6)),
    avatar: (user && (user.avatar || user.avatar_url)) || '',
    openId, unionId: (user && user.union_id) || '',
    scope: token.scope || dyConfig().douyinScope || 'user_info',
    accessToken: token.access_token || '',
    refreshToken: token.refresh_token || '',
    expiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000).toISOString() : '',
    refreshExpiresAt: token.refresh_expires_in ? new Date(Date.now() + Number(token.refresh_expires_in) * 1000).toISOString() : '',
    status: '已授权', source: mock ? '演示授权' : '真实授权', updatedAt: now()
  });
  if (!existing) DB.socialAccounts.unshift(rec);
  saveDB();
  return rec;
}
function dyBuildAuthUrl(source) {
  const c = dyConfig();
  if (!c.douyinClientKey || !c.douyinRedirectUri) throw new Error('请先在「抖音授权账号」中配置 ClientKey 与回调地址');
  const state = uid() + uid();
  const ctx = store.context();
  // source 区分发起端：pc 走弹窗 postMessage 回传，h5 走整页跳转、回调后 302 回 /app
  dyStates.set(state, { createdAt: Date.now(), tenantId: ctx ? ctx.dataTenant : PLATFORM_TENANT, source: source === 'h5' ? 'h5' : 'pc' });
  const q = new URLSearchParams({
    client_key: c.douyinClientKey,
    response_type: 'code',
    scope: c.douyinScope || 'user_info',
    redirect_uri: c.douyinRedirectUri,
    state
  }).toString();
  return { url: DY_AUTH + '?' + q, state };
}
async function dyHandleCallback(code, state) {
  const st = dyStates.get(state);
  if (!st) throw new Error('state 校验失败，请重新发起授权');
  dyStates.delete(state);
  if (Date.now() - st.createdAt > 10 * 60000) throw new Error('授权请求已过期（10 分钟），请重新发起');
  if (!code) throw new Error('抖音未返回授权码 code');
  const c = dyConfig();
  let token, user = {};
  if (c.douyinMock) {
    token = { access_token: 'mock_act_' + uid(), refresh_token: 'mock_rft_' + uid(), open_id: 'mock_' + uid(), expires_in: 1296000, refresh_expires_in: 2592000, scope: c.douyinScope || 'user_info' };
    user = { open_id: token.open_id, nickname: '演示抖音账号' };
  } else {
    const tr = await dyPost(DY_TOKEN, { client_key: c.douyinClientKey, client_secret: c.douyinClientSecret, code, grant_type: 'authorization_code' });
    const err = dyError(tr); if (err) throw new Error('换取 access_token 失败：' + err);
    token = tr.data || {};
    try {
      const ur = await dyPost(DY_USERINFO, { access_token: token.access_token, open_id: token.open_id });
      user = ur.data || {};
    } catch (e) { user = {}; }
  }
  return dySaveAccount(user, token, !!c.douyinMock);
}
async function dyRefreshAccount(id) {
  const acc = (DB.socialAccounts || []).find(a => a.id === id);
  if (!acc) throw new Error('账号不存在');
  const c = dyConfig();
  let token;
  if (c.douyinMock || acc.source === '演示授权') {
    token = { access_token: 'mock_act_' + uid(), refresh_token: 'mock_rft_' + uid(), open_id: acc.openId, expires_in: 1296000, refresh_expires_in: 2592000, scope: acc.scope };
  } else {
    const r = await dyPost(DY_REFRESH, { client_key: c.douyinClientKey, grant_type: 'refresh_token', refresh_token: acc.refreshToken });
    const err = dyError(r); if (err) throw new Error('刷新令牌失败：' + err);
    token = r.data || {};
  }
  acc.accessToken = token.access_token || acc.accessToken;
  acc.refreshToken = token.refresh_token || acc.refreshToken;
  acc.expiresAt = token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000).toISOString() : '';
  acc.refreshExpiresAt = token.refresh_expires_in ? new Date(Date.now() + Number(token.refresh_expires_in) * 1000).toISOString() : '';
  acc.updatedAt = now();
  saveDB();
  return acc;
}

// ---------- 本地 AI / 业务动作引擎 ----------
function generateScript(p) {
  const scene = p.scene || '带货直播';
  const product = p.product || '您的产品';
  const extra = p.prompt || '';
  const opening = {
    '带货直播': `欢迎新进直播间的朋友，我是主播。今天给大家带来的是「${product}」，仅限本场直播间专属福利。`,
    '团购直播': `大家好，欢迎来到本地生活直播间！今天我们给大家争取到了「${product}」的超值团购套餐，数量有限。`,
    '普通直播': `欢迎来到直播间，今天和大家聊聊「${product}」，有任何问题都可以打在公屏上，我会一一解答。`
  }[scene] || `欢迎来到直播间，今天主题是「${product}」。`;
  const body = `
【产品讲解】${product}的核心价值在于解决真实场景中的问题：省时间、降成本、见效果。我们用三个真实案例来拆解，看完你就知道适不适合自己。
【互动提问】觉得有用的扣"1"，想看案例的扣"案例"，我按大家的需求讲。
【信任背书】我们已经服务了大量客户，所有效果都可以验证，不是空口承诺。
【促单转化】今天直播间专属价，只有本场有效。点击下方小黄车/团购链接，锁定名额。
【结尾留资】没听全的可以点关注，私信"资料"领取完整方案。`;
  return `${opening}\n${body}\n${extra ? '\n【补充要求】' + extra : ''}\n\n—— 由智讯云播 AI 话术引擎生成，请结合实际情况审核后使用。`;
}
function generateCopy(p) {
  const kw = p.keyword || '全域营销';
  const industry = p.industry || '企业服务';
  const n = Math.min(Math.max(Number(p.count) || 3, 1), 20);
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push(`${i}. 【${kw}】${['深度解析', '实操指南', '避坑清单', '完整方案', '趋势报告'][rand(5)]}：${industry}从业者必看的${rand(3) + 3}个关键点`);
  }
  return out.join('\n') + `\n\n正文框架：\n一、为什么${kw}现在值得做\n二、${industry}场景下的落地路径\n三、常见误区与数据验证\n四、行动清单与工具推荐`;
}
function generatePortrait(p) {
  const name = p.name || '示例企业';
  const industry = p.industry || '企业服务';
  return `${name}是一家专注于${industry}领域的企业。\n核心客户：中小微企业主、决策层管理者。\n主要诉求：降低获客成本、提升品牌声量、提高转化效率。\n内容方向：行业干货、案例拆解、趋势解读、产品价值。\n建议关键词：${industry}、数字化转型、低成本获客、AI营销。`;
}

/**
 * 一条进站弹幕的完整处理：
 * 七层过滤 →（可选）合并窗口 → 关键词规则（优先级/正则/同规则间隔）→ 观众频率闸门 → 落库。
 *
 * sendLiveChat 与 simulateBarrageBurst 共用这一份，保证两个入口行为完全一致。
 */
async function ingestChat(p = {}) {
  const room = String(p.room || '');
  const user = String(p.user || '直播间观众');
  const content = String(p.content || '');
  const direction = p.direction || '发送';
  const ctx = store.context() || {};
  const tenant = ctx.dataTenant || '';
  const item = { id: uid(), room, user, content, direction, createdAt: now() };
  DB.liveChats.unshift(item);
  if (direction !== '收到') { saveDB(); return { item }; }

  // 0) 四维屏蔽前置检测（主播自发回避 / 屏蔽用户 / 问题关键词屏蔽）
  const cfg0 = DB.settings || {};
  const guards = {
    blockedQuestionWords: cfg0.blockedQuestionWords || [],
    blockedReplyWords: cfg0.blockedReplyWords || [],
    blockedUsers: cfg0.blockedUsers || [],
    hostNicknames: cfg0.hostNicknames || [],
  };
  const guardRes = live.checkBarrageGuard({ nickname: user, content, guards });
  if (!guardRes.pass) {
    item.filtered = { pass: false, layer: guardRes.layer, reason: guardRes.reason };
    saveDB();
    return { item, filtered: { layer: guardRes.layer, label: live.layerLabel(guardRes.layer), reason: guardRes.reason } };
  }

  // 1) 七层过滤。这里不传 keywords：关键词改由规则引擎判定，便于回报命中了哪条、是否冷却中
  const f = live.filterText(content, {
    dupScope: 'chat|' + tenant + '|' + room + '|' + user,
    dupWindow: 5000, dupThreshold: 3
  });
  item.filtered = { pass: f.pass, layer: f.layer, reason: f.reason || '' };
  if (!f.pass) {
    saveDB();
    return { item, filtered: { layer: f.layer, label: live.layerLabel(f.layer), reason: f.reason } };
  }

  // 2) 合并窗口：窗口内多条只由 leader 生成一次回复，follower 直接并入
  //    显式传 merge 优先；不传时看租户设置（默认关，避免单条弹幕也等 3 秒）
  const cfg = DB.settings || {};
  const mergeOn = (p.merge === undefined || p.merge === '')
    ? cfg.aiReplyMergeEnabled === true
    : (p.merge === '是' || p.merge === true || p.merge === 'true');
  let merged = null;
  if (mergeOn) {
    merged = await replyMerger.enqueue(
      'merge|' + tenant + '|' + room,
      { text: content, meta: { user } },
      {
        windowMs: p.mergeWindowMs || cfg.aiReplyMergeWindowMs,
        maxItems: p.mergeMaxItems || cfg.aiReplyMergeMaxItems
      }
    );
    if (!merged.leader) {
      item.filtered.note = '已并入本次合并回复（窗口内共 ' + merged.count + ' 条）';
      saveDB();
      return {
        item, buffered: true, mergedCount: merged.count,
        note: '这条已并入合并回复，不再单独回一次（窗口内共 ' + merged.count + ' 条）'
      };
    }
  }

  // 3) 关键词规则：命中优先级最高的一条；冷却中的规则跳过并说明
  const scope = 'kw|' + tenant + '|' + room;
  const rules = DB.autoReplies || [];
  // 未命中任何规则的观众真实问题，自动沉淀到「公屏未收录词库」供商户一键加入自动回复
  const recordUnmatched = (rawText, fromUser) => {
    if (String(rawText || '').trim().length < 2) return;
    if (!Array.isArray(DB.unmatchedBullets)) DB.unmatchedBullets = [];
    const norm = live.normalizeText(rawText);
    if (!norm || norm.length < 2) return;
    const hit = DB.unmatchedBullets.find((x) => x.norm === norm);
    if (hit) {
      hit.hits = (Number(hit.hits) || 1) + 1;
      hit.lastUser = fromUser;
      hit.lastRoom = room;
      hit.lastSeenAt = now();
    } else {
      DB.unmatchedBullets.unshift({
        id: uid(), text: String(rawText).trim().slice(0, 120), norm,
        hits: 1, lastUser: fromUser, lastRoom: room, adopted: false,
        createdAt: now(), lastSeenAt: now(),
      });
      if (DB.unmatchedBullets.length > 100) DB.unmatchedBullets.length = 100;
    }
  };
  let kw;
  let mergedReplies = null; // 合并模式：[{ rule, reply, texts }] 按命中规则去重后的逐类回复
  if (merged) {
    // 合并模式要逐条匹配：把多条拼成一段文本的话，
    // 「精确」和 ^...$ 这类锚定正则永远匹配不上。
    const results = merged.texts.map(t => keywordRules.matchRules(live.normalizeText(t), rules, { scope, dryRun: true }));
    // 按命中规则（意图）去重分组：同一规则多条只回一次，不同规则逐类回复；
    // 上限 3 条防刷屏，只有实际回复的规则才消耗冷却。
    const MAX_MERGED_REPLIES = 3;
    const byRule = new Map();
    results.forEach((r, i) => {
      if (!r.hit) return;
      const key = r.hit.id || r.hit.keyword;
      if (!byRule.has(key)) byRule.set(key, { hit: r.hit, texts: [] });
      byRule.get(key).texts.push(merged.texts[i]);
    });
    const groups = [...byRule.values()].sort((a, b) => keywordRules.compareRules(b.hit, a.hit));
    const chosen = groups.slice(0, MAX_MERGED_REPLIES);
    chosen.forEach((g) => keywordRules.commitHit(g.hit, scope));
    mergedReplies = chosen.map((g) => ({ rule: g.hit, reply: String(g.hit.reply || ''), texts: g.texts }));
    // 窗口内未命中任何规则（且不在冷却中）的文本逐条沉淀，不再只记 leader 那条
    results.forEach((r, i) => {
      if (r.hit || (r.gated || []).length) return;
      const src = (merged.items || []).find((it) => it.text === merged.texts[i]);
      recordUnmatched(merged.texts[i], (src && src.meta && src.meta.user) || user);
    });
    const invalid = (results[0] && results[0].invalid) || [];
    const gated = results.reduce((acc, r) => acc.concat(r.gated), []);
    kw = { hit: chosen.length ? chosen[0].hit : null, gated, invalid };
  } else {
    kw = keywordRules.matchRules(live.normalizeText(content), rules, { scope });
  }
  const reply = kw.hit ? String(kw.hit.reply || '') : '';
  const pid = caps.resolvePlatform(p.platform);
  const capOf = pid ? caps.capsOf(pid) : null;
  const ruleView = (r) => r ? { id: r.id, keyword: r.keyword, matchType: r.matchType, priority: r.priority } : null;
  const out = {
    item,
    merged: merged ? { count: merged.count, unique: merged.unique, texts: merged.texts, elapsedMs: merged.elapsedMs } : null,
    rule: ruleView(kw.hit),
    gated: kw.gated,
    invalid: kw.invalid
  };

  if (!reply) {
    if (kw.gated.length) {
      item.filtered.note = '规则「' + kw.gated[0].keyword + '」冷却中，还需 ' + Math.ceil(kw.gated[0].waitMs / 1000) + ' 秒';
    } else if (!merged) {
      recordUnmatched(content, user); // 合并模式已在上面逐条记录
    }
    saveDB();
    return Object.assign(out, { filtered: null, reply: '', replies: [] });
  }

  // 出站回复词屏蔽检查（合并模式逐条查，被屏蔽的回复丢弃并注明）
  let replyList = mergedReplies && mergedReplies.length
    ? mergedReplies
    : [{ rule: kw.hit, reply, texts: [content] }];
  const blockedNotes = [];
  replyList = replyList.filter((r) => {
    const rg = live.checkReplyGuard({ reply: r.reply, guards });
    if (!rg.pass) { blockedNotes.push(rg.reason); return false; }
    return true;
  });
  if (!replyList.length) {
    item.filtered.note = blockedNotes[0] || '回复词屏蔽';
    saveDB();
    return Object.assign(out, { filtered: { layer: 'blockedReply', label: '回复词屏蔽', reason: blockedNotes[0] || '回复词屏蔽' }, reply: '', replies: [] });
  }
  if (blockedNotes.length) item.filtered.note = '有 ' + blockedNotes.length + ' 条回复命中回复词屏蔽已丢弃';
  const firstReply = replyList[0].reply;

  // 平台没有公屏文字位：只给语音播报稿，不写「自动回复」记录
  if (capOf && capOf.textReplyEnabled === false) {
    item.filtered.note = (caps.platformName(pid) || '该平台') + '不支持公屏文字回复，已跳过自动回复';
    saveDB();
    const voiceScript = replyList.map((r) => r.reply).join(' ');
    return Object.assign(out, {
      voiceScript, suppressed: true, reply: firstReply,
      replies: replyList.map((r) => ({ reply: r.reply, rule: ruleView(r.rule) })),
      notice: '该平台没有公屏文字位，这条回复不会打字发出去，请用语音念出来：' + voiceScript
    });
  }

  // 观众级频率闸门：同一观众 5 秒内只自动回一次
  const g = live.gate('auto|' + tenant, 'reply', user);
  if (!g.ok) {
    const waitSec = Math.ceil(g.waitMs / 1000);
    item.filtered.note = '同一观众 ' + waitSec + ' 秒内已自动回复，本次跳过';
    saveDB();
    return Object.assign(out, {
      filtered: null, reply: '', replies: [], dropped: 'viewer-gate', waitMs: g.waitMs,
      note: '同一观众 ' + waitSec + ' 秒内已自动回复过，本条跳过（关键词规则本身是命中的：' + (kw.hit ? kw.hit.keyword : '') + '）'
    });
  }

  // 合并模式逐类各写一条自动回复记录；非合并模式一条（与原行为一致）
  for (const r of replyList) {
    DB.liveChats.unshift({
      id: uid(), room, user: 'AI助手', replyTo: user, content: r.reply, direction: '自动回复',
      ruleId: r.rule.id, ruleKeyword: r.rule.keyword,
      mergedFrom: merged ? merged.count : 1, createdAt: now()
    });
  }
  saveDB();
  return Object.assign(out, {
    filtered: null, reply: firstReply,
    replies: replyList.map((r) => ({ reply: r.reply, rule: ruleView(r.rule), texts: r.texts })),
  });
}

async function handleAction(action, p, req) {
  switch (action) {
    case 'generateScript': {
      charge('算力', 5, 'AI 话术生成', '文本生成');
      const r = await ai.generate({
        system: ai.SYS.script,
        user: `直播场景：${p.scene || '带货直播'}\n推广产品：${p.product || '未指定'}\n请写一段 400 字左右的直播话术，分【开场】【产品介绍】【互动】【逼单】【收尾】五段。`
      }, () => generateScript(p));
      const audit = live.auditText(r.content);
      const item = { id: uid(), scene: p.scene || '带货直播', product: p.product || '', content: r.content, source: r.source, riskLevel: audit.level, createdAt: now() };
      DB.scripts.unshift(item); saveDB();
      return { content: r.content, source: r.source, item, risk: audit, notice: live.riskReport(audit) };
    }
    case 'rewriteScript': {
      const src = String(p.content || '').trim();
      if (!src) throw new Error('请先粘贴或导入需要改写的话术');
      if (src.length > 20000) throw new Error('原话术过长，请控制在 20000 字以内');
      // 先校验入参再扣费：空原文/超长直接报错，不白扣 3 算力
      charge('算力', 3, 'AI 话术改写', '文本生成');
      const platform = String(p.platform || '通用').trim();
      const style = String(p.style || '自然口语').trim();
      const r = await ai.generate({
        system: ai.SYS.script,
        user: `目标平台：${platform}（如未提供该平台明确规则，不要声称已保证符合平台规则；采用保守、真实、克制的表达）\n产品/主题：${p.product || '未指定'}\n表达风格：${style}\n任务：将用户原稿重新创作为适合直播口播的完整话术，并在输出前自行检查风险。\n硬性要求：\n1. 保留原稿中可核实的核心信息与真实卖点；不得编造产品功效、资质、销量、排名、案例、价格、优惠、收益或承诺。\n2. 删除或改写夸大绝对化、医疗/效果保证、收益承诺、虚假背书、诱导站外联系等可能违规内容，不得仅用近义词掩盖原有违规含义。\n3. 信息不足或依赖资质证明的内容，用【需核实】标记或省略；不要把猜测写成事实。\n4. 不添加原稿没有的私信、加好友、站外导流等行动号召；互动和行动指引保持平台内、克制且可选。\n5. 输出改写后的话术，并在末尾另列【改写与核实提示】，简要说明重要删改及需用户核实项。\n\n用户原稿：\\n${src}`
      }, () => {
        // 无模型时只做保守的本地口播整理；不冒充平台级语义审核。
        const lines = src.split(/[。！？\n]+/).map(s => s.trim()).filter(Boolean);
        return `【${platform}合规重写暂不可用】当前使用本地整理，仅做基础分句，未完成平台规则语义审核。请人工核实以下原稿后再发布：\n` + lines.map((s, i) => `【要点${i + 1}·待核实】${s}`).join('\n') + '\n【提示】请补充真实有效的产品资质、参数及适用范围；本地整理不代表合规结论。';
      });
      const audit = live.auditText(r.content);
      const item = { id: uid(), scene: '改写文案', platform, product: p.product || '', content: r.content, source: r.source, riskLevel: audit.level, createdAt: now() };
      if (p.deferSave !== true) { DB.scripts.unshift(item); saveDB(); }
      const rw = ai.describeRewrite();
      return {
        content: r.content, source: r.source, sourceMode: rw.sourceMode, sourceLabel: rw.sourceLabel,
        hostedAvailable: rw.hostedAvailable, model: rw.model || '', item, risk: audit,
        notice: (r.source === 'local' ? rw.notice + '\n' : '') + live.riskReport(audit),
      };
    }
    /* ---- v2.6 P0-3 服务端自带话术改写模型：改写通道状态（不计费） ----
     * 通道优先级：租户自配 > 平台托管池（平台超管在 /api/platform/hosted-keys 填入，
     * 或 ZX_AI_* 环境变量）> 本地模板。无任何 Key 时不伪装成 AI 改写，来源如实标注。 */
    case 'rewriteModelStatus': {
      return ai.describeRewrite();
    }
    /* ---- 借鉴「智讯语音」与「小魔推」的深度直播话术引擎（支持行业模板+大模型双模）---- */
    case 'generateScriptPro': {
      const sceneMap = { '带货直播': 'goods', '团购直播': 'groupbuy', '普通直播': 'normal', '私域引流': 'private_ai' };
      const platMap = { '抖音': 'douyin', '视频号': 'shipinhao', '快手': 'kuaishou', '小红书': 'xiaohongshu', '美团': 'meituan' };
      /* 小魔推式：请求可传 taskId → 继承任务的平台/场景/商家提示/当前时段/多品队列商品，
       * 显式传参仍然优先。不传 taskId 时行为不变。 */
      const task = p.taskId ? (DB.liveTasks || []).find((t) => t.id === String(p.taskId)) : null;
      const sceneByLiveType = { '带货': '带货直播', '团购': '团购直播', '普通': '普通直播' };
      const taskScene = task && task.liveType ? (sceneByLiveType[task.liveType] || '') : '';
      const resolveTaskProd = task ? liveSchedule.resolveActiveProduct({ task, products: DB.products || [] }) : null;
      const slot = task && Array.isArray(task.timeSlots) ? liveSchedule.pickTimeSlot(task.timeSlots, Date.now()) : null;
      const slotLabel = slot ? String(slot.name || slot.label || '').trim() : '';
      const queueNames = task && Array.isArray(task.productQueue)
        ? task.productQueue.map((q) => {
            const pr = q && q.productId ? (DB.products || []).find((x) => x.id === q.productId) : null;
            return pr ? pr.name : '';
          }).filter(Boolean)
        : [];
      const taskContext = task ? [
        '当前开播任务「' + (task.name || task.id) + '」',
        task.platform ? '平台 ' + task.platform : '',
        slotLabel ? '当前时段 ' + slotLabel : '',
        queueNames.length ? '播报商品队列：' + queueNames.join(' → ') : ''
      ].filter(Boolean).join('｜') : '';

      /**
       * 商品素材库优先：传 productId（或 taskId 解析出的当前商品）时，卖点 / 价格 / 参数全部取自 products，
       * 对应小魔推的「依据商品信息自动生成讲解内容」。
       */
      const prodId = String(p.productId || (resolveTaskProd ? resolveTaskProd.id : '') || '').trim();
      const requestProductName = String(p.product || '').trim();
      const prod = prodId ? (DB.products || []).find((x) => x.id === prodId) : null;
      const prodName = (prod && prod.name) || requestProductName || (resolveTaskProd ? resolveTaskProd.name : '') || '';
      const prodSelling = prod
        ? (prod.sellingPoints || [])
            .map((x) => String(x).replace(/^[0-9]+[.、)]\s*/, '').trim())
            .filter(Boolean)
            .join('；')
        : '';
      const prodParams = prod && prod.params ? '规格参数：' + String(prod.params).replace(/\s+/g, ' ') + '。' : '';
      // 小魔推口径：核销规则 / 售后信息两项从商品素材库优先，向导显式传值覆盖
      const rules = String(p.rules || (prod && prod.rules) || '').trim();
      const afterSales = String(p.afterSales || (prod && prod.afterSales) || '').trim();
      const scene = p.scene || taskScene || '带货直播';
      const platform = p.platform || (task && task.platform) || '抖音';
      const customerPrompt = String(p.customerPrompt || (task && task.customerPrompt) || '').trim();
      const brief = {
        scene: sceneMap[scene] || 'goods',
        platform: platMap[platform] || 'douyin',
        product: prodName,
        selling: [prodSelling ? '核心卖点：' + prodSelling : '', prodParams ? prodParams.replace(/[。；;]+$/, '') : '',
          prod && prod.notes ? '话术注意：' + String(prod.notes).replace(/[。；;]+$/, '') : '', p.selling || '']
          .filter(Boolean).join('。'),
        rules, afterSales,
        price: prod ? (Number(prod.price) + '元' + (prod.unit ? '/' + prod.unit : '')) : (p.price || ''),
        group: p.group || '粉丝群',
        industry: p.industry || (prod && prod.category) || '',
        style: p.style || '',
        customerPrompt,
        taskContext,
        useAi: p.useAi !== false && p.useAi !== 'false',
        seed: prodName + '|' + (p.selling || '') + '|' + (p.industry || '')
      };
      const count = Math.max(1, Math.min(Number(p.count) || 3, 5));
      const gen = await liveAi.generateStructuredScriptWithAI({ brief, product: prod, count, ai });
      const list = gen.versions || [];
      const risks = list.map(v => live.auditText(v.paras.map(x => x.text).join('\n')));
      const worst = risks.slice(1).reduce((a, b) => (b.hardCount > a.hardCount ? b : a), risks[0] || { level: 'ok' });
      const modeName = { ai: '大模型直出', whole: '整篇深度', sentence: '逐句过渡', random: '中段重排' };
      const content = list.map(v =>
        '【版本 ' + v.version + '｜' + (v.styleLabel ? v.styleLabel + '·' : '') + (modeName[v.mode] || v.mode) + '｜' + v.chars + ' 字】\n' + live.scriptToText(v.paras)
      ).join('\n\n──────────\n\n');
      const item = {
        id: uid(), scene: p.scene || '带货直播', product: brief.product || '', industry: brief.industry || '通用电商',
        type: '结构化话术', content, source: gen.source || 'local', versions: list.length, riskLevel: worst.level, createdAt: now()
      };
      DB.scripts.unshift(item); saveDB();
      const sourceNote = gen.source === 'ai'
        ? '✨ 本次已使用您配置的「云端大模型」深度生成 ' + (gen.aiCount || list.length) + ' 版主播逐字稿（已自动过滤敏感词）'
        : '📚 本次由「' + (brief.industry || '通用电商') + '行业深度模板引擎」生成（在 系统设置 配置大模型 Key 后可开启 AI 专属直出）';
      return {
        content, versions: list, risk: risks, item, source: gen.source || 'local',
        notice: sourceNote + '\n\n' + risks.map((r, i) => '版本 ' + (i + 1) + '：' + r.summary).join('\n') +
          '\n\n分段结构可直接用于提词器、逐段试听或导出开播。'
      };
    }
    case 'scriptAssets': {
      return {
        industries: live.listIndustries(),
        industryPacks: live.listIndustryPacks(),
        styles: live.listStyles(),
        snippets: live.listSnippetBank(),
        platforms: Object.keys(live.PLATFORMS).map((k) => ({ key: k, label: live.PLATFORMS[k].label, style: live.PLATFORMS[k].style })),
        scenes: Object.keys(live.SCENES).map((k) => ({ key: k, label: live.SCENES[k].label, hint: live.SCENES[k].hint })),
        aiConfigured: ai.configured(),
      };
    }
    case 'applyIndustryPack': {
      // 一键启用重点行业包：生成话术记录 + 启用问答规则（同关键词已存在则跳过；话术已存在则复用不重复生成）
      const pack = live.getIndustryPack(p.industry || '私域经营打法');
      if (!pack) throw new Error('未找到该行业包');
      const blocks = live.buildPackScript(pack, { seed: String(p.seed || 'pack'), group: p.group || '粉丝群' });
      const content = blocks.map((b) => '【' + b.name + '】' + b.text).join('\n\n');
      let item = (DB.scripts || []).find((s) => s.source === 'industry-pack' && s.industry === pack.industry);
      const scriptSkipped = !!item;
      if (!item) {
        item = {
          id: uid(), scene: '普通直播', product: pack.industry, industry: pack.industry,
          type: '行业模板', source: 'industry-pack', content,
          riskLevel: live.auditText(content).level, createdAt: now(),
        };
        DB.scripts.unshift(item);
      }
      if (!Array.isArray(DB.autoReplies)) DB.autoReplies = [];
      let qaAdded = 0, qaSkipped = 0;
      for (const q of pack.qaRules || []) {
        if (DB.autoReplies.some((r) => r.keyword === q.keyword)) { qaSkipped++; continue; }
        DB.autoReplies.unshift({
          id: uid(), type: q.type || '关键词回复', keyword: q.keyword, reply: q.reply,
          matchType: q.matchType || '包含', priority: Number(q.priority) || 5,
          minIntervalSeconds: 5, enabled: '启用', pack: pack.industry, createdAt: now(),
        });
        qaAdded++;
      }
      saveDB();
      const preflight = live.preflightFor(pack.industry);
      return {
        item, blocks: blocks.length, qaAdded, qaSkipped, scriptSkipped, preflight,
        notice: '已启用「' + pack.label + '」：话术 ' + blocks.length + ' 段' + (scriptSkipped ? '已在话术库（未重复生成）' : '已入库') + '，问答规则新增 ' + qaAdded + ' 条' +
          (qaSkipped ? '（' + qaSkipped + ' 条同关键词已存在跳过）' : '') +
          '。\n合规口径：' + String(pack.complianceNote || '').replace(/^合规口径：/, '') +
          '\n开播自检（' + preflight.length + ' 条）：\n' + preflight.map((x) => '☐ ' + x).join('\n'),
      };
    }
    case 'fixScriptCompliance': {
      let text = String(p.text || '');
      if (!text && p.id) {
        const rec = (DB.scripts || []).find((x) => x.id === p.id);
        text = rec ? rec.content : '';
      }
      if (!text.trim()) throw new Error('请先输入或选择要检查的话术内容');
      const fixed = live.autoFixCompliance(text);
      // 只返回建议，不再因旧客户端传 save:true 原地覆盖原稿。
      const skippedCount = (fixed.skipped || []).reduce((s, x) => s + x.count, 0);
      let notice = fixed.fixedCount > 0
        ? '已生成修改建议，拟替换 ' + fixed.fixedCount + ' 处风险/施压词：' + fixed.changes.map((c) => c.from + '→' + c.to).slice(0, 6).join('、')
        : '未发现需要自动替换的违禁词（可人工查看提示明细）。';
      if (skippedCount > 0) {
        notice += '；另有 ' + skippedCount + ' 处在否定/禁止语境（合规提醒句，如「不能讲治疗功效」），未自动替换，请人工确认';
      }
      if (fixed.needsReview) notice += '；修改范围较大，请人工逐句核对事实与语义';
      notice += '；仅供人工复核，不代表平台审核通过，原稿未修改';
      return {
        text: fixed.text,
        fixedCount: fixed.fixedCount,
        changes: fixed.changes,
        skipped: fixed.skipped || [],
        diffRatio: fixed.diffRatio,
        needsReview: !!fixed.needsReview,
        reviewNote: fixed.reviewNote || '',
        beforeAudit: fixed.beforeAudit,
        afterAudit: fixed.afterAudit,
        saved: false,
        notice,
      };
    }
    case 'generalizeScript': {
      let text = String(p.text || '').trim();
      if (!text && p.id) {
        const rec = (DB.scripts || []).find((x) => x.id === p.id);
        text = rec ? String(rec.content || '').trim() : '';
      }
      if (!text) throw new Error('请提供要进行防重泛化的话术片段');
      const prod = p.productId ? (DB.products || []).find((x) => x.id === p.productId) : null;
      const count = Math.max(2, Math.min(5, Number(p.count) || 3));
      const res = await liveAi.generalizeWithAI({ text, count, product: prod, ai });
      const rwGen = ai.describeRewrite();
      return {
        source: res.source || 'local',
        sourceMode: rwGen.sourceMode, sourceLabel: rwGen.sourceLabel, hostedAvailable: rwGen.hostedAvailable,
        variants: res.variants || [],
        pooledText: res.pooledText || '',
        count: (res.variants || []).length,
        notice: '已生成 ' + (res.variants || []).length + ' 组同义防重变体（' + (res.source === 'ai' ? '云端大模型' : '本地泛化引擎') + '）。用 ||| 连接存入直播段落后，每轮播报将自动随机抽不同说法，显著降低复读判重风险。',
      };
    }

    /**
     * 话术变量化改写向导（E2）：原文 → {a|b} 分支变量版 → 效果预览（随机抽 3 次）。
     * 生成走现有模型通道并计费（同 rewriteScript 口径 3 算力），无通道时本地规则改写并标注来源。
     * 结果不自动存库，由前端「存入话术库」确认后走通用 CRUD 保存（改写审核环节）。
     */
    case 'variableRewrite': {
      let text = String(p.text || '').trim();
      if (!text && p.id) {
        const rec = (DB.scripts || []).find((x) => x.id === p.id);
        text = rec ? String(rec.content || '').trim() : '';
      }
      if (!text) throw new Error('请提供要变量化改写的话术原文');
      const prod = p.productId ? (DB.products || []).find((x) => x.id === p.productId) : null;
      charge('算力', 3, '话术变量化改写', '文本生成');
      const res = await liveAi.variableRewriteWithAI({ text, product: prod, ai });
      const vars = {
        product: (prod && prod.name) || p.product || '这款好物',
        price: prod ? Number(prod.price || 0) : (p.price || ''),
      };
      const examples = [1, 2, 3].map((i) => live.applyVars(res.content, vars, 1, 'var-preview-' + i + '-' + text.length + '-' + (res.branchCount || 0)));
      const audit = live.auditText(res.content);
      const rwVar = ai.describeRewrite();
      return {
        content: res.content,
        examples,
        branchCount: res.branchCount || 0,
        source: res.source || 'local',
        sourceMode: rwVar.sourceMode, sourceLabel: rwVar.sourceLabel, hostedAvailable: rwVar.hostedAvailable,
        risk: audit,
        notice: '变量化改写完成（' + (res.source === 'ai' ? '云端大模型' : '本地规则改写') + '，共 ' + (res.branchCount || 0) + ' 组 {a|b} 分支）。播报时每组分支会随机抽一个说法，{产品}/{价格} 会按当前商品自动填充。确认无误后可存入话术库。',
      };
    }

    /**
     * v2.6 P1-5 逐段改写：只改指定的一段，其余段原样不动。
     * 计费同 rewriteScript 口径（3 算力）。段按空行切分，单段无空行时用语义分段。
     * paragraphIndex 越界时报明确错误，不静默改整篇。
     * 流式版见 /api/action/rewriteParagraphStream（SSE，同一逻辑）。
     */
    case 'rewriteParagraph': {
      const full = String(p.text || p.content || '').trim();
      if (!full) throw new Error('请提供要改写的话术全文');
      if (p.id && !p.text && !p.content) {
        const rec = (DB.scripts || []).find((x) => x.id === p.id);
        if (!rec) throw new Error('话术记录不存在');
      }
      const segs = full.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
      const paras = segs.length > 1 ? segs : live.segmentSemantic(full, 300);
      const idx = Number(p.paragraphIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= paras.length) {
        throw new Error('段落序号无效：共 ' + paras.length + ' 段，序号应在 0-' + (paras.length - 1) + ' 之间');
      }
      charge('算力', 3, 'AI 逐段改写', '文本生成');
      const target = paras[idx];
      const r = await ai.generate({
        system: ai.SYS.script,
        user: `产品/主题：${p.product || '未指定'}\n下面是直播话术的其中一段（第 ${idx + 1}/${paras.length} 段），请只改写这一段，保留原意与关键信息（价格、卖点、数字不改），改得更适合直播口播、更有互动感，控制在原文篇幅的 0.8-1.2 倍，只输出改写后的这一段，不要输出其它段：\n\n${target}`,
      }, () => {
        const rw = live.rewrite([{ key: 'p', name: '段', text: target }], 'sentence', 'para|' + idx + '|' + target.length);
        return (rw[0] && rw[0].text) || target;
      });
      const replaced = paras.slice();
      replaced[idx] = String(r.content || '').trim() || target;
      const fullText = replaced.join('\n\n');
      const audit = live.auditText(r.content);
      const rw = ai.describeRewrite();
      return {
        content: replaced[idx], original: target, paragraphIndex: idx, paragraphCount: paras.length,
        fullText, source: r.source, sourceMode: rw.sourceMode, sourceLabel: rw.sourceLabel,
        hostedAvailable: rw.hostedAvailable, model: rw.model || '', risk: audit,
        notice: (r.source === 'local' ? rw.notice + '\n' : '') + '已改写第 ' + (idx + 1) + ' 段（共 ' + paras.length + ' 段），其余段未改动。' + live.riskReport(audit),
      };
    }

    /**
     * v2.6 P2-5 碎片化组合改写：把话术切成文本碎片池，随机重组出新稿。
     * 首段（开场留人）与末段（收尾引导）默认锁定不参与打乱，可用 lockHead/lockTail 关闭。
     * 纯本地组合，不耗模型、不计费；重组后过合规自检。
     * 注意：不承诺 99 万字；长文案实测见 tests/script-rewrite-v26.test.js（1 万字+）。
     */
    case 'fragmentRecombine': {
      const text = String(p.text || p.content || '').trim();
      if (!text) throw new Error('请提供要碎片重组的话术全文');
      const lockHead = p.lockHead !== false && p.lockHead !== 'false';
      const lockTail = p.lockTail !== false && p.lockTail !== 'false';
      const seed = String(p.seed || ('frag-' + Date.now()));
      const frags = live.splitScriptFragments(text, { lockHead, lockTail, targetLen: Number(p.targetLen) || 300 });
      if (frags.length < 3) throw new Error('话术太短，至少需要 3 段才能碎片重组（当前 ' + frags.length + ' 段）');
      const count = Math.max(1, Math.min(3, Number(p.count) || 1));
      const variants = [];
      for (let i = 0; i < count; i++) {
        const rec = live.recombineFragments(frags, { seed: seed + '|' + i });
        variants.push({ seed: seed + '|' + i, order: rec.order, text: rec.text });
      }
      const first = variants[0];
      const audit = live.auditText(first.text);
      return {
        fragments: frags, variants, text: first.text, order: first.order,
        fragmentCount: frags.length, lockedHead: lockHead, lockedTail: lockTail,
        source: 'local', sourceLabel: '本地碎片重组（不耗模型）', risk: audit,
        notice: '已把 ' + frags.length + ' 个碎片重组为新稿' + (count > 1 ? '（共 ' + count + ' 种组合）' : '') + '，首段' + (lockHead ? '已锁定' : '未锁定') + '、末段' + (lockTail ? '已锁定' : '未锁定') + '。' + live.riskReport(audit),
      };
    }

    /**
     * AI 话术按图生成（F5）：上传 ≤6 张商品图 → 模型多模态看图出稿。
     * 无通道/模型不支持视觉时诚实降级为文字生成并明确提示（图片不参与生成）；
     * 结果不自动存库，由前端审核后存入话术库。计费同 generateScript（5 算力）。
     */
    case 'generateScriptFromImages': {
      const images = Array.isArray(p.images) ? p.images.filter((x) => typeof x === 'string' && x) : [];
      if (!images.length) throw new Error('请先上传商品图片（最多 6 张）');
      if (images.length > 6) throw new Error('图片最多 6 张，请删减后重试');
      for (const u of images) {
        if (!(/^data:image\//.test(u) || /^https?:\/\//.test(u))) throw new Error('图片格式不支持（请上传图片文件）');
        if (u.length > 1200000) throw new Error('单张图片过大，请压缩后重试');
      }
      const prod = p.productId ? (DB.products || []).find((x) => x.id === p.productId) : null;
      const productName = (prod && prod.name) || p.product || '';
      charge('算力', 5, 'AI 按图生成话术', '文本生成');

      let content = null;
      let visionUsed = false;
      let degradeReason = '';
      if (ai.configured()) {
        content = await ai.chat({
          system: ai.SYS.script,
          user: '请先看图识别商品（外观、材质、规格、适用人群、可见卖点），再结合下面的信息写一段 400 字左右的直播话术，分【开场】【产品介绍】【互动】【逼单】【收尾】五段。看不清的细节不要编造。\n直播场景：' + (p.scene || '带货直播') + '\n商品名称：' + (productName || '（以图片识别为准）') + '\n补充卖点：' + (p.selling || '') + '\n价格：' + (p.price || (prod ? prod.price + '元' : '')),
          images, maxTokens: 1200, timeout: 30000,
        });
        if (content) visionUsed = true;
        else degradeReason = '当前模型通道未能理解图片（不支持视觉或调用失败）';
      } else {
        degradeReason = '未配置大模型通道';
      }

      if (!content) {
        const sceneMap = { '带货直播': 'goods', '团购直播': 'groupbuy', '普通直播': 'normal', '私域引流': 'private_ai' };
        const gen = await liveAi.generateStructuredScriptWithAI({
          brief: {
            scene: sceneMap[p.scene] || 'goods',
            product: productName || '这款商品',
            selling: p.selling || '',
            price: p.price || (prod ? Number(prod.price) + '元' : ''),
            rules: String(p.rules || (prod && prod.rules) || '').trim(),
            afterSales: String(p.afterSales || (prod && prod.afterSales) || '').trim(),
            industry: p.industry || '', style: p.style || '',
          },
          product: prod, count: 1, ai,
        });
        const v = (gen.versions || [])[0];
        content = v ? live.scriptToText(v.paras) : generateScript({ scene: p.scene, product: productName });
      }

      const audit = live.auditText(content);
      return {
        content,
        visionUsed,
        degraded: !visionUsed,
        source: visionUsed ? 'ai-image' : 'local',
        imageCount: images.length,
        risk: audit,
        notice: visionUsed
          ? '已根据 ' + images.length + ' 张图片内容生成话术，请在下方审核修改后存入话术库。'
          : degradeReason + '，已按文字信息生成话术（图片内容未参与生成），请审核后存入话术库。',
      };
    }
    case 'getBarrageGuards': {
      const s = DB.settings || {};
      return {
        blockedQuestionWords: Array.isArray(s.blockedQuestionWords) ? s.blockedQuestionWords : [],
        blockedReplyWords: Array.isArray(s.blockedReplyWords) ? s.blockedReplyWords : [],
        blockedUsers: Array.isArray(s.blockedUsers) ? s.blockedUsers : [],
        hostNicknames: Array.isArray(s.hostNicknames) ? s.hostNicknames : [],
      };
    }
    case 'saveBarrageGuards': {
      const normArr = (v) => Array.isArray(v)
        ? v.map((x) => String(x || '').trim()).filter(Boolean)
        : String(v || '').split(/[,，\n;|]+/).map((x) => x.trim()).filter(Boolean);
      const patch = {
        blockedQuestionWords: normArr(p.blockedQuestionWords),
        blockedReplyWords: normArr(p.blockedReplyWords),
        blockedUsers: normArr(p.blockedUsers),
        hostNicknames: normArr(p.hostNicknames),
      };
      mergeSettings(patch);
      saveDB();
      return patch;
    }
    case 'unmatchedBullets': {
      const list = (DB.unmatchedBullets || []).slice().sort((a, b) => (Number(b.hits) || 1) - (Number(a.hits) || 1));
      return { list: list.slice(0, 60), total: list.length };
    }
    case 'adoptUnmatchedBullet': {
      const id = String(p.id || '');
      const rec = (DB.unmatchedBullets || []).find((x) => x.id === id);
      const keyword = String(p.keyword || (rec && rec.text) || '').trim().slice(0, 40);
      const reply = String(p.reply || '').trim();
      if (!keyword || !reply) throw new Error('请填写要收录的关键词和对应的自动回复内容');
      const rule = {
        id: uid(),
        type: p.type || '关键词回复',
        keyword,
        reply,
        matchType: p.matchType || '包含',
        priority: Number(p.priority) || 5,
        minIntervalSeconds: Number(p.minIntervalSeconds) || 5,
        enabled: '启用',
        createdAt: now(),
      };
      if (!Array.isArray(DB.autoReplies)) DB.autoReplies = [];
      DB.autoReplies.unshift(rule);
      if (rec) rec.adopted = true;
      saveDB();
      return { rule, adopted: true };
    }
    case 'auditScriptText': {
      let text = String(p.text || '');
      if (!text && p.id) {
        const s = (DB.scripts || []).find(x => x.id === p.id);
        text = s ? s.content : '';
      }
      if (!text.trim()) throw new Error('请粘贴要检测的话术，或填一条已有话术的 ID');
      const audit = live.auditText(text, { ignoreSoft: p.ignoreSoft === '是', platform: p.platform || '' });
      const lines = [
        '字数：' + text.length + ' 字',
        '结论：' + (audit.pass ? '未发现硬红线，可以使用' : '建议修改后再使用') +
          '（硬红线 ' + audit.hardCount + ' 处 / 施压类 ' + audit.softCount + ' 处' +
          (audit.negatedCount ? ' / 否定语境豁免 ' + audit.negatedCount + ' 处' : '') + '）'
      ];
      const activeHits = audit.hits.filter(h => !h.negated);
      if (activeHits.length) {
        lines.push('', '命中明细：');
        activeHits.slice(0, 20).forEach((h, i) => {
          lines.push((i + 1) + '. 「' + h.word + '」 ' + h.groupLabel + (h.level === 'soft' ? '（提示，非硬红线）' : '') + '  …' + h.snippet + '…');
        });
        if (activeHits.length > 20) lines.push('… 其余 ' + (activeHits.length - 20) + ' 处略');
      } else {
        lines.push('', '未发现风险表述 ✓');
      }
      if (audit.negatedCount) {
        lines.push('', '否定/禁止语境豁免（合规提醒句，不计红线）：');
        audit.hits.filter(h => h.negated).slice(0, 10).forEach((h, i) => {
          lines.push((i + 1) + '. 「' + h.word + '」 …' + h.snippet + '…');
        });
      }
      const dv = audit.diversion;
      if (dv && dv.count) {
        lines.push('', '导流表述提示（只提示，不自动改文）：共 ' + dv.count + ' 处');
        dv.hits.slice(0, 10).forEach((h, i) => {
          lines.push((i + 1) + '. 「' + h.word + '」 …' + h.snippet + '…');
        });
        if (dv.hits.length > 10) lines.push('… 其余 ' + (dv.hits.length - 10) + ' 处略');
        const risks = dv.platformRisk ? [dv.platformRisk] : dv.platformRisks;
        risks.forEach((r) => lines.push('· ' + r.name + '：风险' + r.level + '——' + r.note));
      } else {
        lines.push('', '导流表述：未发现 ✓');
      }
      const preflight = live.preflightFor(p.industry || '');
      lines.push('', '开播前自检（' + preflight.length + ' 条' + (p.industry && live.getIndustryPack(p.industry) ? '，含「' + p.industry + '」行业增项' : '') + '）：');
      preflight.forEach(x => lines.push('☐ ' + x));
      return { content: lines.join('\n'), audit };
    }
    case 'filterBarrage': {
      const rows = String(p.content || '').split(/\n+/).map(x => x.trim()).filter(Boolean).slice(0, 30);
      if (!rows.length) throw new Error('请粘贴要检测的弹幕，一行一条');
      const keywords = (DB.autoReplies || [])
        .filter(r => r.enabled === '启用' && r.keyword)
        .map(r => ({ words: [r.keyword], reply: r.reply }));
      const ctx0 = store.context() || {};
      const scope = 'probe|' + (ctx0.dataTenant || '') + '|' + (p.room || 'default');
      const results = rows.map((text, i) => {
        const r = live.filterText(text, { keywords, dupScope: scope });
        return { index: i + 1, text, pass: r.pass, layer: r.layer, reason: r.reason || '', normalized: r.normalized || '', reply: r.reply || '' };
      });
      const blocked = results.filter(r => !r.pass);
      const lines = ['共 ' + results.length + ' 条：拦截 ' + blocked.length + ' 条，通过 ' + (results.length - blocked.length) + ' 条', ''];
      results.forEach(r => {
        const tag = r.pass ? '✓ 通过' : '✗ ' + r.reason;
        const extra = [];
        if (r.normalized && r.normalized !== String(r.text).toLowerCase()) extra.push('规范化「' + r.normalized + '」');
        if (r.reply) extra.push('自动回复「' + r.reply + '」');
        lines.push(r.index + '. ' + tag + '（' + live.layerLabel(r.layer) + '）' + (extra.length ? '｜' + extra.join('｜') : ''));
      });
      lines.push('', '说明：命中联系方式/负面/违规一律不自动回复；同一会话 5 秒内重复 3 次判为刷屏。');
      return { content: lines.join('\n'), results };
    }
    case 'suggestReply': {
      const kindMap = { '观众提问': 'chat', '新朋友进场': 'welcome', '关注答谢': 'follow', '点赞答谢': 'thumb', '礼物答谢': 'gift', '评论承接': 'reply' };
      const faq = String(p.faq || '').split(/\n+/)
        .map(l => l.split('|'))
        .filter(a => a.length >= 2)
        .map(a => ({ q: a[0].trim(), a: a.slice(1).join('|').trim() }));
      const ctx0 = store.context() || {};
      const r = live.suggestReply({
        kind: kindMap[p.kind] || 'chat',
        question: p.question || '', nickname: p.nickname || '',
        product: p.product || '', selling: p.selling || '', price: p.price || '',
        group: p.group || '粉丝群', faq,
        scope: 'act|' + (ctx0.dataTenant || '') + '|' + (p.room || 'local')
      });
      const lines = [
        '建议回复：', r.reply, '',
        '备选：', ...(r.variants || []).map((x, i) => (i + 1) + '. ' + x), '',
        '来源：' + r.source + '｜意图：' + r.intent +
          (r.gated ? '｜建议间隔还剩 ' + Math.ceil(r.waitMs / 1000) + ' 秒' : ''),
        r.note || '',
        '',
        '边界：仅生成建议，需人工确认后再口播或手动回复；系统不代发消息。'
      ].filter(x => x !== null && x !== undefined);
      return { content: lines.join('\n'), ...r };
    }
    case 'privateAiTemplate': {
      const paras = live.buildScript({
        scene: 'private_ai', platform: 'douyin',
        product: p.product || '方法与资料说明', selling: p.selling || '',
        group: p.group || '粉丝群', industry: p.industry || ''
      });
      const content = live.scriptToText(paras);
      const item = {
        id: uid(), scene: '私域引流', product: p.product || '私域引流样板',
        type: '结构化话术', content, source: 'local', riskLevel: 'ok', createdAt: now()
      };
      DB.scripts.unshift(item); saveDB();
      const notice = [
        '本场唯一目标：进粉丝群（不报价、不催单）',
        '',
        '开播自检：',
        ...live.PREFLIGHT.map(x => '☐ ' + x),
        '',
        '免责三句（每轮口播一次）：',
        ...live.DISCLAIMER.map(x => '· ' + x)
      ].join('\n');
      return { content, notice, item, blocks: paras.length };
    }
    case 'trainVoice': {
      const settings = resolveTenantTtsSettings(DB.settings || {});
      const cap = voiceClone.describe(settings);
      if (!p.sampleDataUrl) throw new Error('请先上传本人清晰人声样本');

      let sampleFile = '', sampleBytes = 0, sampleUrlPath = '';
      if (p.sampleDataUrl) {
        const up = voiceClone.uploadSample({ dataUrl: p.sampleDataUrl, ext: p.sampleExt, dataDir: DATA_DIR });
        if (!up.ok) throw new Error(up.reason || '样本保存失败');
        sampleFile = up.file; sampleBytes = up.bytes;
        sampleUrlPath = voiceClone.sampleUrl(up.file) + '?sig=' + sampleSig(up.file);
      }

      const item = {
        id: uid(), name: p.name || '未命名声音',
        role: p.role || '主播', gender: p.gender || '女声',
        language: p.language || '中文', dialect: p.dialect || '普通话',
        engine: sampleFile ? '声音克隆' : '系统内置', scope: p.scope || '私密',
        duration: p.duration || (sampleBytes ? Math.round(sampleBytes / 16000) + '秒' : '8秒'),
        sampleFile, sampleSeconds: Number(p.sampleSeconds) || 0,
        provider: '', providerVoiceId: '', providerModel: '', requestId: '',
        mode: cap.mode, status: '训练中', statusMessage: '', failReason: '',
        trainCount: 0, samples: sampleFile ? [{ file: sampleFile, seconds: Number(p.sampleSeconds) || 0, addedAt: now() }] : [],
        createdAt: now(), trainedAt: '',
      };

      const r = await tts.cloneVoice({
        name: item.name,
        url: sampleUrlPath,
        publicBaseUrl: publicBaseUrl(req),
        sampleFile, dataDir: DATA_DIR,
        sampleSeconds: item.sampleSeconds,
        denoise: p.denoise !== false,
        targetModel: settings.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_CLONE_MODEL,
        settings,
      });

      item.mode = r.mode;
      item.provider = r.provider || '';
      item.providerModel = r.targetModel || settings.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_CLONE_MODEL;
      item.requestId = r.requestId || '';
      if (r.ok) {
        item.providerVoiceId = r.providerVoiceId || r.voiceId || '';
        item.status = r.mode === 'demo' ? '待配置复刻通道' : (r.status || '训练中');
        item.statusMessage = r.reason || (r.mode === 'real' ? '已提交云端复刻，通常 1–3 分钟完成' : '');
        if (item.status === '训练完成') item.trainedAt = now();
      } else {
        item.status = '训练失败';
        item.failReason = r.reason || '声音复刻失败';
      }
      if (item.status === '训练失败' && !sampleFile) {
        // 连样本都没有，没必要留一条失败记录
        throw new Error(item.failReason);
      }

      DB.voiceClones.unshift(item); saveDB();
      audit('训练音色', item.name, (r.mode || 'demo') + '/' + item.status);
      return { item, mode: item.mode, real: cap.real, hint: cap.hint };
    }

    /** 查询复刻进度（真实模式下轮询服务商，演示模式直接返回已就绪） */
    case 'queryVoice': {
      const item = (DB.voiceClones || []).find((x) => x.id === p.id);
      if (!item) throw new Error('音色不存在');
      if (item.mode === 'real' && item.providerVoiceId) {
        const q = await tts.queryCloneVoice(item.providerVoiceId, resolveTenantTtsSettings(DB.settings || {}));
        if (q && q.status) {
          item.status = q.status;
          if (q.status === '训练完成' && !item.trainedAt) item.trainedAt = now();
          if (q.status === '训练失败') item.failReason = '复刻未成功，请检查样本质量后重试';
          saveDB();
        }
      }
      return { item };
    }

    /**
     * 声音再训练：给已复刻声音追加样本、重新提交训练（对标对手「可再训练 ≤15 次」）。
     * - 计数 trainCount 落库，满 15 次拒绝；
     * - 真实模式走 tts.cloneVoice（内调 buildClone）+ 轮询器链路，新的 providerVoiceId 覆盖旧值（旧样本保留在 samples 历史里）；
     * - 演示模式只记录样本与计数，状态文案明确标「待通道」，不冒充真实训练成功。
     */
    case 'retrainVoice': {
      const item = (DB.voiceClones || []).find((x) => x.id === p.id);
      if (!item) throw new Error('音色不存在');
      if (item.engine === '系统内置' || item.mode === 'builtin') throw new Error('系统预置音色不能再训练；请先上传样本克隆自己的声音，再用再训练提升效果');
      const MAX_RETRAIN = 15;
      const count = Number(item.trainCount) || 0;
      if (count >= MAX_RETRAIN) throw new Error('再训练次数已达上限（' + MAX_RETRAIN + ' 次），请新建一个声音重新克隆');
      if (!p.sampleDataUrl) throw new Error('请上传要追加的训练样本（建议 5–30 秒清晰人声）');

      const up = voiceClone.uploadSample({ dataUrl: p.sampleDataUrl, ext: p.sampleExt, dataDir: DATA_DIR });
      if (!up.ok) throw new Error(up.reason || '样本保存失败');
      const sampleUrlPath = voiceClone.sampleUrl(up.file) + '?sig=' + sampleSig(up.file);
      const settings = resolveTenantTtsSettings(DB.settings || {});

      const r = await tts.cloneVoice({
        name: item.name,
        url: sampleUrlPath,
        publicBaseUrl: publicBaseUrl(req),
        sampleFile: up.file, dataDir: DATA_DIR,
        sampleSeconds: Number(p.sampleSeconds) || 0,
        denoise: p.denoise !== false,
        targetModel: settings.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_CLONE_MODEL,
        settings,
      });

      item.trainCount = count + 1;
      if (!Array.isArray(item.samples)) item.samples = [];
      item.samples.push({ file: up.file, seconds: Number(p.sampleSeconds) || 0, addedAt: now() });
      item.sampleFile = up.file;
      item.sampleSeconds = Number(p.sampleSeconds) || item.sampleSeconds || 0;
      item.lastRetrainAt = now();
      item.mode = r.mode || item.mode;
      item.provider = r.provider || item.provider;
      if (r.mode === 'real') item.providerModel = r.targetModel || settings.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_CLONE_MODEL;
      item.requestId = r.requestId || item.requestId;
      if (r.ok && r.mode === 'real') {
        if (r.providerVoiceId || r.voiceId) item.providerVoiceId = r.providerVoiceId || r.voiceId;
        item.status = r.status || '训练中';
        item.statusMessage = '第 ' + item.trainCount + ' 次再训练已提交云端，通常 1–3 分钟完成';
        item.failReason = '';
        if (item.status === '训练完成') item.trainedAt = now();
      } else if (r.ok) {
        // 演示模式：样本与计数已落库，但明确告诉用户没真正提交服务商
        item.status = '待配置复刻通道';
        item.statusMessage = '再训练样本已保存（第 ' + item.trainCount + ' 次）';
        item.failReason = '';
      } else {
        item.status = '训练失败';
        item.failReason = r.reason || '再训练提交失败';
      }
      saveDB();
      audit('再训练音色', item.name, '第 ' + item.trainCount + ' 次/' + (item.mode || 'demo') + '/' + item.status);
      return {
        item, trainCount: item.trainCount, maxRetrain: MAX_RETRAIN,
        remaining: MAX_RETRAIN - item.trainCount, mode: item.mode,
        notice: item.mode === 'real'
          ? '再训练已提交（第 ' + item.trainCount + '/' + MAX_RETRAIN + ' 次），完成后自动更新状态'
          : '样本已记录（第 ' + item.trainCount + '/' + MAX_RETRAIN + ' 次）',
      };
    }

    /** 删除音色（真实模式同时删远端，失败不阻断本地删除） */
    case 'deleteVoice': {
      const i = (DB.voiceClones || []).findIndex((x) => x.id === p.id);
      if (i < 0) throw new Error('音色不存在');
      const item = DB.voiceClones[i];
      let remote = { ok: false };
      if (item.mode === 'real' && item.providerVoiceId) {
        remote = await voiceClone.deleteClone(item.providerVoiceId, resolveTenantTtsSettings(DB.settings || {}));
      }
      DB.voiceClones.splice(i, 1); saveDB();
      audit('删除音色', item.name, remote.ok ? '远端已删' : '仅本地');
      return { ok: true, remote };
    }

    /** 用指定音色试听（真实模式走 TTS 合成，演示模式返回文本让浏览器朗读） */
    case 'previewVoice': {
      // 不传 id：用租户设置的默认音色做一次「链路是否通」的测试合成
      const item = p.id ? (DB.voiceClones || []).find((x) => x.id === p.id) : null;
      if (p.id && !item) throw new Error('音色不存在');
      const text = String(p.text || '欢迎来到直播间，今天给大家带来一款特别好用的东西。').slice(0, 200);
      // 系统预置音色：先看当前服务商有没有映射，没有就明确标「待通道映射」，
      // 不拿默认音色合成冒充这个音色的试听。
      const resolved = resolveTenantTtsSettings(DB.settings || {});
      const provider = tts.pickConfig(resolved).provider;
      const isPreset = !!(item && item.engine === '系统内置' && item.providerVoices);
      const mappedId = isPreset ? voicePresets.mappedVoiceId(item, provider) : '';
      const mapped = !isPreset || !!mappedId;
      const voice = item ? (item.providerVoiceId || mappedId || item.id) : String((DB.settings || {}).ttsVoice || '');
      const cur = store.context() || {};
      // 预置音色在当前服务商下无映射：明确暂不可试听，绝不换默认音色合成冒充
      //（曾把 18 个无映射男声试听成默认女声）；与开播 synthesizeFor 同一口径。
      const r = (isPreset && !mappedId && !item.providerVoiceId) ? null : await synthesizeFor(text, {
        voice,
        language: p.language || (item && item.language) || '中文',
        dialect: p.dialect || (item && item.dialect) || '普通话',
        polyphoneRules: p.polyphoneRules || '',
        tenantId: cur.dataTenant || cur.tenantId,
      });
      const ok = !!(r && r.ok && r.url);
      return {
        ok, text, voice,
        url: ok ? r.url : '', provider: ok ? r.provider : '',
        cached: ok ? !!r.cached : false,
        billableChars: ok ? (Number(r.billableChars) || 0) : 0,
        mode: ok ? 'audio' : 'text-only',
        mapped,
        reason: ok ? '' : (isPreset && !mapped
          ? '该音色暂不可试听'
          : ((r && r.reason) || '试听暂时不可用，请稍后再试')),
      };
    }

    /** 保存商品素材（话术与弹幕应答的依据） */
    case 'saveProduct': {
      const body = {
        name: String(p.name || '').slice(0, 120),
        category: p.category || '通用',
        price: Number(p.price) || 0,
        originPrice: Number(p.originPrice) || 0,
        stock: Number(p.stock) || 0,
        unit: p.unit || '份',
        image: p.image || '',
        status: p.status || '在售',
        sellingPoints: Array.isArray(p.sellingPoints)
          ? p.sellingPoints.map((x) => String(x)).filter(Boolean).slice(0, 12)
          : String(p.sellingPoints || '').split(/[\n,，;；]/).map((x) => x.trim()).filter(Boolean).slice(0, 12),
        params: String(p.params || '').slice(0, 1000),
        notes: String(p.notes || '').slice(0, 2000),
        rules: String(p.rules || '').slice(0, 500),
        afterSales: String(p.afterSales || '').slice(0, 500),
      };
      if (!body.name) throw new Error('商品名称不能为空');
      if (p.id) {
        const t = (DB.products || []).find((x) => x.id === p.id);
        if (!t) throw new Error('商品不存在');
        Object.assign(t, body, { updatedAt: now() });
        saveDB();
        return { item: t };
      }
      const item = Object.assign({ id: uid(), createdAt: now() }, body);
      (DB.products || (DB.products = [])).unshift(item);
      saveDB();
      return { item };
    }
    case 'recharge': {
      const cx = store.context() || {};
      const canAdjust = cx.tenantId === PLATFORM_TENANT || cx.impersonate || process.env.ALLOW_DEMO_RECHARGE === '1';
      if (!canAdjust) throw new Error('开通额度请联系平台客服开通，或输入兑换码兑换');
      const amt = Number(p.amount ?? p.points) || 0;
      if (!amt) throw new Error('充值数量不能为 0（参数 amount）');
      DB.ledgers.unshift({ id: uid(), type: p.type || '算力', direction: amt >= 0 ? '收入' : '支出', amount: Math.abs(amt), reason: p.reason || '平台调账', bizType: ledgerTypes.isBizType(p.bizType) ? p.bizType : '管理员调整', createdAt: now() });
      saveDB(); return { ok: true };
    }
    case 'readAllNotices': { DB.notices.forEach(n => n.read = true); saveDB(); return { ok: true }; }
    case 'resetDemo': {
      const fresh = seed();
      const keepUsers = DB.users;            // 保留本租户账号，避免把自己锁在门外
      Object.keys(DB).forEach(k => { delete DB[k]; });
      Object.keys(fresh).forEach(k => { DB[k] = fresh[k]; });
      DB.users = keepUsers;
      saveDB(); return { ok: true };
    }
    case 'exportAll': {
      // 管理员限定（见 ADMIN_ONLY_ACTIONS）；导出前脱敏：不带密码哈希与密钥明文（与 bootstrap 同口径）
      const safe = JSON.parse(JSON.stringify(DB));
      safe.settings = maskSettings(safe.settings);
      // 实名认证导出同样脱敏，证件号明文不出库
      if (safe.realNameAuth) safe.realNameAuth = realname.publicView(safe.realNameAuth);
      (safe.socialAccounts || []).forEach(a => { if (a.accessToken) a.accessToken = '******'; if (a.refreshToken) a.refreshToken = '******'; });
      (safe.users || []).forEach(x => { delete x.password; delete x.aiApiKey; });
      return { data: safe };
    }
    case 'importAll': {
      if (!p.data || typeof p.data !== 'object') throw new Error('数据格式错误');
      const keepUsers = DB.users;
      Object.keys(DB).forEach(k => { delete DB[k]; });
      Object.keys(p.data).forEach(k => { DB[k] = p.data[k]; });
      DB.users = keepUsers;
      saveDB(); return { ok: true };
    }

    /* ---- GEO 增长动作 ---- */
    case 'testAutoReply': {
      const text = String(p.content || '');
      // 先过合规过滤，再决定是否命中关键词——避免客户设的关键词被用来回风险内容
      const f = live.filterText(text, { skipMeaningless: false });

      // 平台能力：拼多多这类没有公屏文字位的平台，只能给语音播报稿
      const pid = caps.resolvePlatform(p.platform);
      const c = pid ? caps.capsOf(pid) : null;
      const voiceOnly = !!(c && c.textReplyEnabled === false);
      const wrap = (reply, rule, extra) => {
        const base = Object.assign({ reply, rule }, extra || {});
        if (!voiceOnly) return base;
        return Object.assign({}, base, {
          reply: '', voiceScript: reply, suppressed: true,
          notice: (caps.platformName(pid) || '该平台') + '没有公屏文字位，这条内容只能念出来、不能打字发送。已转为语音播报稿。'
        });
      };

      if (!f.pass) {
        return wrap('这个问题我先确认一下，稍后统一回复大家。',
          '安全兜底（' + live.layerLabel(f.layer) + '）',
          { filtered: { layer: f.layer, reason: f.reason } });
      }

      // 规则引擎：优先级 → 特异性 → 创建顺序；带同规则最小间隔
      const ctx = store.context() || {};
      const kw = keywordRules.matchRules(live.normalizeText(text), DB.autoReplies || [],
        { scope: 'kwtest|' + (ctx.dataTenant || '') + '|' + String(p.room || '') });
      if (kw.hit && String(kw.hit.reply || '').trim()) {
        return wrap(kw.hit.reply, '关键词命中「' + kw.hit.keyword + '」·' + kw.hit.matchType + '·优先级 ' + kw.hit.priority,
          { filtered: null, ruleId: kw.hit.id, gated: kw.gated, invalid: kw.invalid });
      }
      if (kw.gated.length) {
        return wrap('这条规则刚回过，' + Math.ceil(kw.gated[0].waitMs / 1000) + ' 秒后才能再触发。',
          '冷却中「' + kw.gated[0].keyword + '」', { filtered: null, gated: kw.gated });
      }
      const g = (DB.greetings || []).find(x => x.enabled === '启用');
      return wrap(g ? g.content : '您好，请问有什么可以帮您？', '默认问候语',
        { filtered: null, invalid: kw.invalid });
    }
    case 'auditKeywordRules': {
      const a = keywordRules.auditRules(DB.autoReplies || []);
      const lines = a.issues.map(x => '· [' + x.level + '] ' + x.text);
      return {
        content: '共 ' + a.total + ' 条规则｜启用 ' + a.active + '｜停用 ' + a.disabled + '｜无效 ' + a.invalid + '\n' +
          (lines.length ? lines.join('\n') : '没有发现问题。'),
        audit: a
      };
    }
    case 'simulateBarrageBurst': {
      const lines = String(p.content || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 10);
      if (!lines.length) throw new Error('请至少填一条弹幕（一行一条）');
      const room = String(p.room || '演示直播间');
      // 全部并发入队：模拟真实直播间的突发弹幕
      const results = await Promise.all(lines.map((text, i) => ingestChat({
        room, user: '观众' + (i + 1), content: text, direction: '收到',
        platform: p.platform, merge: '是',
        mergeWindowMs: p.mergeWindowMs, mergeMaxItems: p.mergeMaxItems
      })));
      const leader = results.find(r => r && r.merged) || null;
      const leaderReplies = (leader && Array.isArray(leader.replies) && leader.replies.length)
        ? leader.replies
        : (leader && (leader.reply || leader.voiceScript) ? [{ reply: leader.reply || leader.voiceScript, rule: leader.rule }] : []);
      const detail = results.map((r, i) => {
        const line = lines[i];
        if (!r) return (i + 1) + '. ' + line + ' → 未处理';
        if (r.buffered) return (i + 1) + '. ' + line + ' → 已并入（按规则去重后逐类回复，见下方）';
        if (r.filtered) return (i + 1) + '. ' + line + ' → 拦截：' + r.filtered.reason;
        if (r.suppressed) return (i + 1) + '. ' + line + ' → 转语音稿';
        if (r.dropped === 'viewer-gate') return (i + 1) + '. ' + line + ' → 同一观众冷却中，跳过';
        if (r.reply) return (i + 1) + '. ' + line + ' → 命中「' + (r.rule ? r.rule.keyword : '') + '」';
        if (r.gated && r.gated.length) return (i + 1) + '. ' + line + ' → 规则「' + r.gated[0].keyword + '」冷却中（还需 ' + Math.ceil(r.gated[0].waitMs / 1000) + ' 秒）';
        return (i + 1) + '. ' + line + ' → 无匹配规则';
      });
      const mergedReply = leaderReplies.length ? leaderReplies[0].reply : ((results.find(r => r && r.reply) || {}).reply || '');
      const reason = mergedReply ? '' : (
        results.some(r => r && r.dropped === 'viewer-gate') ? '\n\n未产生回复：同一观众 5 秒内已回过一次。'
          : results.some(r => r && r.gated && r.gated.length) ? '\n\n未产生回复：命中的规则还在冷却中。'
            : '\n\n没有命中任何规则，未产生回复。'
      );
      const repliesText = leaderReplies.length
        ? '\n\n合成回复（' + leaderReplies.length + ' 条，按命中规则去重逐类回复）：\n' +
          leaderReplies.map((x, i) => (i + 1) + '. [' + ((x.rule && x.rule.keyword) || '规则') + '] ' + x.reply).join('\n')
        : reason;
      return {
        content: '共 ' + lines.length + ' 条弹幕，窗口内合并处理' +
          (leader && leader.merged ? '（' + leader.merged.elapsedMs + 'ms，去重后 ' + leader.merged.unique + ' 条）' : '') + '\n\n' +
          detail.join('\n') + repliesText,
        merged: leader ? leader.merged : null,
        rule: leader ? leader.rule : null,
        reply: mergedReply,
        replies: leaderReplies
      };
    }
    case 'saveLiveTask': {
      const patch = Object.assign({}, p);
      const id = patch.id;
      delete patch.id;
      delete patch.createdAt;
      // 从话术库取内容，或直接粘贴文案，自动切成分段
      if (patch.scriptId && !Array.isArray(patch.stream)) {
        const sc = (DB.scripts || []).find((x) => x.id === patch.scriptId);
        if (!sc) throw new Error('所选话术不存在');
        patch.stream = eng.splitScript(eng.selectScriptVersion(sc.content, patch.scriptVersion));
      } else if (typeof patch.streamText === 'string' && !Array.isArray(patch.stream)) {
        patch.stream = eng.splitScript(patch.streamText);
      }
      delete patch.streamText;
      delete patch.scriptVersion;

      let task;
      if (id) {
        task = mustTask(id);
        if (task.status === eng.STATUS.LIVE || task.status === eng.STATUS.PAUSED) {
          throw new Error('直播中不能改配置，请先关播');
        }
        const r = mergeRecord(task, patch, schemaOf('liveTasks'));
        Object.assign(task, r.record, { updatedAt: now() });
      } else {
        const base = eng.defaultTask({ id: uid(), createdAt: now() });
        const r = mergeRecord(base, patch, schemaOf('liveTasks'));
        task = Object.assign(base, r.record);
        if (!task.name) task.name = '未命名开播任务';
        task.origin = 'user';        // 客户自建：计入「我的开播任务」
        DB.liveTasks.unshift(task);
      }
      let tl = eng.buildTimeline(task.stream || []);
      hydrateTaskPools(task);

      const audioMode = Number((task.audio && task.audio.mode) || 0);
      const hasPoolAudio = Boolean(
        (task.audio && Array.isArray(task.audio.hostPool) && task.audio.hostPool.length)
        || (task.audio && Array.isArray(task.audio.auxPool) && task.audio.auxPool.length)
        || (task.audio && Array.isArray(task.audio.remixPool) && task.audio.remixPool.length)
      );

      /**
       * P2：没填话术但有商品素材时，保存阶段就按素材补一份 4 段话术。
       * 之前只在开播时兜底，结果「保存任务」这一步就把人挡在门外了。
       * 直播类型三分：普通直播无商品字段，用无商品兜底话术；团购/带货按类型模板出稿。
       */
      if (!['带货', '团购', '普通'].includes(task.liveType)) task.liveType = '带货';
      const typeOpts = { liveType: task.liveType, priceMechanism: task.priceMechanism || '', cartLink: task.cartLink || '', groupBuy: task.groupBuy || {}, task };
      let generatedFromProduct = false;
      if (!tl.items.length && task.liveType === '普通') {
        task.stream = buildNormalStream(task);
        generatedFromProduct = true;
        tl = eng.buildTimeline(task.stream);
      }
      if (!tl.items.length) {
        const qList = Array.isArray(task.productQueue) && task.productQueue.length
          ? task.productQueue.map((pid) => (DB.products || []).find((x) => x.id === pid && x.status !== '下架')).filter(Boolean)
          : [];
        if (qList.length > 1) {
          task.stream = buildQueueStream(qList);
          task.productId = task.productId || qList[0].id;
          task.activeProductId = task.activeProductId || task.productId;
          generatedFromProduct = true;
          tl = eng.buildTimeline(task.stream);
        } else {
          const prod = (DB.products || []).find((x) => x.id === (task.activeProductId || task.productId) && x.status !== '下架')
            || qList[0]
            || (DB.products || []).find((x) => x.status === '在售');
          if (prod) {
            task.stream = buildProductStream(prod, typeOpts);
            task.productId = prod.id;
            task.activeProductId = task.activeProductId || prod.id;
            generatedFromProduct = true;
            tl = eng.buildTimeline(task.stream);
          }
        }
      }
      if (task.productId && !task.activeProductId) task.activeProductId = task.productId;
      if (Array.isArray(task.timeSlots) && task.timeSlots.length) {
        applyTaskTimeSlot(task, Date.now());
        tl = eng.buildTimeline(task.stream || []);
      }
      const pureAudioMode = [3, 4, 7].includes(audioMode) && hasPoolAudio;
      if (!tl.items.length && !pureAudioMode) throw new Error('话术为空：请选择一份话术、绑定碎音频池、先建一条商品素材，或粘贴文案由系统自动分段');

      // 音色默认：没指定就从音色库里挑一个主播 + 若干助播（助播最多 10 个）
      const voices = DB.voiceClones || [];
      if (!task.voice) task.voice = { anchor: '', partners: [], rotateMinutes: 15 };
      if (!task.voice.anchor) {
        const first = voices.find((v) => v.role !== '助播');
        if (first) task.voice.anchor = first.id;
      }
      if (!Array.isArray(task.voice.partners) || !task.voice.partners.length) {
        task.voice.partners = voices.filter((v) => v.role === '助播').slice(0, 10).map((v) => v.id);
      }
      logTask('AI直播', id ? '修改开播任务' : '新建开播任务', task.name);
      saveDB();
      return {
        item: task, view: taskView(task),
        segments: tl.items.length, totalSec: Math.round(tl.totalMs / 1000),
        autoScript: generatedFromProduct,
      };
    }

    /* 实时状态：播到哪一段、下一句、下次报时、该用谁的声音 */
    case 'taskState': {
      const t = mustTask(p.id);
      return {
        view: taskView(t),
        item: t,
        logs: (DB.livePlayLogs || []).filter((x) => x.taskId === t.id).slice(0, 20),
      };
    }

    case 'startLiveTask': {
      const t = mustTask(p.id);
      const cxStart = store.context() || {};
      const tenantRec = store.getTenant(cxStart.dataTenant);
      // 平台开启强制实名认证时，未认证商户拦截开播（默认关，不影响存量商户）
      if (cxStart.dataTenant !== PLATFORM_TENANT) {
        const platSet = withTenant(PLATFORM_TENANT, () => DB.settings || {});
        if (platSet.requireRealNameAuth === true) {
          const st = (DB.realNameAuth && DB.realNameAuth.status) || '未认证';
          if (st !== '已认证') throw new Error('平台要求完成企业实名认证后开播，当前状态：' + st + '（请到「企业实名认证」页提交资料）');
        }
      }
      // 到期只禁开播：登录/查看/兑换不受影响（审查 P0-1）；闸门统一在 assertTenantCanStart，
      // startTaskInternal 内还会再查一次，定时/复播等直调路径同样拦得住。
      if (tenantRec) assertTenantCanStart();
      return startTaskInternal(t, Date.now());
    }

    case 'pauseLiveTask': {
      const t = mustTask(p.id);
      const r = eng.pause(t, Date.now());
      Object.assign(t, r.task);
      pushPlayLog(t, { type: '状态', name: '暂停', text: '暂停播放' });
      try { liveHub.pause(t.id); } catch (e) { /* ignore */ }
      saveDB();
      return { item: t, view: taskView(t), msg: '已暂停' };
    }

    case 'resumeLiveTask': {
      const t = mustTask(p.id);
      assertTenantCanStart(); // 到期后暂停的任务也不能恢复播报绕过闸门
      const r = eng.resume(t, Date.now());
      Object.assign(t, r.task);
      pushPlayLog(t, { type: '状态', name: '恢复', text: '恢复播放' });
      try { liveHub.resume(t.id); } catch (e) { /* ignore */ }
      saveDB();
      return { item: t, view: taskView(t), msg: '已恢复' };
    }

    case 'stopLiveTask': {
      const t = mustTask(p.id);
      return stopTaskInternal(t, Date.now());
    }

    case 'switchTaskProduct': {
      const t = mustTask(p.id);
      const resSwitch = switchTaskProductInternal(t, p.productId || '', {
        rebuildStream: p.rebuildStream !== false && p.rebuildStream !== '否',
      });
      return {
        item: t,
        product: resSwitch.product,
        view: taskView(t),
        msg: '已切换讲解商品：' + resSwitch.product.name,
      };
    }

    case 'sessionReview': {
      const sess = (DB.liveSessions || []).find((x) => x.id === p.id);
      if (!sess) throw new Error('场次记录不存在');
      const task = (DB.liveTasks || []).find((x) => x.id === sess.taskId) || null;
      const review = liveSchedule.buildSessionReview({
        session: sess,
        task,
        playLogs: DB.livePlayLogs || [],
        chats: DB.liveChats || [],
        unmatchedBullets: DB.unmatchedBullets || [],
        products: DB.products || [],
      });
      return { review };
    }

    case 'replaySession': {
      const sess = (DB.liveSessions || []).find((x) => x.id === p.id);
      if (!sess) throw new Error('场次记录不存在');
      const orig = (DB.liveTasks || []).find((x) => x.id === sess.taskId);
      const base = eng.defaultTask({ id: uid(), createdAt: now() });
      const clonePatch = orig ? {
        name: (orig.name || sess.task || '复播任务').replace(/（复播.*）$/, '') + '（复播）',
        seatId: orig.seatId || '',
        platform: orig.platform || sess.platform || '抖音',
        liveType: orig.liveType || '带货',
        priceMechanism: orig.priceMechanism || '',
        cartLink: orig.cartLink || '',
        groupBuy: orig.groupBuy ? JSON.parse(JSON.stringify(orig.groupBuy)) : { couponNote: '', storeAddress: '', businessHours: '' },
        liveUrl: orig.liveUrl || '',
        roomId: orig.roomId || '',
        scriptId: orig.scriptId || '',
        productId: orig.productId || '',
        activeProductId: orig.activeProductId || orig.productId || '',
        productQueue: Array.isArray(orig.productQueue) ? orig.productQueue.slice() : [],
        timeSlots: Array.isArray(orig.timeSlots) ? JSON.parse(JSON.stringify(orig.timeSlots)) : [],
        language: orig.language || '中文',
        dialect: orig.dialect || '普通话',
        customerPrompt: orig.customerPrompt || '',
        voice: orig.voice ? JSON.parse(JSON.stringify(orig.voice)) : base.voice,
        audio: orig.audio ? JSON.parse(JSON.stringify(orig.audio)) : base.audio,
        tellTime: orig.tellTime ? JSON.parse(JSON.stringify(orig.tellTime)) : base.tellTime,
        insert: orig.insert ? JSON.parse(JSON.stringify(orig.insert)) : base.insert,
        stream: Array.isArray(orig.stream) ? JSON.parse(JSON.stringify(orig.stream)) : [],
        status: eng.STATUS.IDLE,
      } : {
        name: (sess.task || '复播任务') + '（复播）',
        platform: sess.platform || '抖音',
        stream: eng.splitScript('欢迎回到直播间，今天继续为大家带来精选好物。'),
        status: eng.STATUS.IDLE,
      };
      const cloned = Object.assign(base, clonePatch);
      cloned.origin = 'user';        // 一键复播出来的也是客户自己的
      hydrateTaskPools(cloned);
      DB.liveTasks.unshift(cloned);
      logTask('AI直播', '一键复播', cloned.name);
      saveDB();
      if (p.autoStart === true || p.autoStart === '是') {
        const started = startTaskInternal(cloned, Date.now());
        return Object.assign({}, started, { clonedFrom: sess.id, started: true });
      }
      return { item: cloned, view: taskView(cloned), clonedFrom: sess.id, started: false, msg: '已复制场次配置并生成新任务「' + cloned.name + '」' };
    }

    /* 播控：下一句 / 跳过 / 指定段 */
    case 'gotoSegment': {
      const t = mustTask(p.id);
      if (t.status !== eng.STATUS.LIVE && t.status !== eng.STATUS.PAUSED) throw new Error('任务未开播');
      const mode = p.mode || 'next';
      const t0 = Date.now();
      let r;
      if (mode === 'skip') {
        const st = eng.computeState(t, t0);
        r = eng.seek(t, st.cursor + 1, t0);
      } else if (mode === 'index') {
        r = eng.seek(t, Number(p.index) || 0, t0);
      } else {
        r = eng.next(t, t0);
      }
      Object.assign(t, r.task);
      const v = eng.voicePlan(t, t0);
      const st2 = eng.computeState(t, t0);
      if (st2.current) pushPlayLog(t, { type: '话术', name: st2.current.name, text: st2.current.text, chars: st2.current.chars }, v.voiceId);
      if (st2.current && st2.current.text && liveHub.sessions.get(t.id)) {
        try {
          await liveHub.pushForced(t.id, {
            kind: '切段插播',
            text: st2.current.text,
            source: '中控切段',
            key: st2.current.key,
            name: st2.current.name,
          });
        } catch (e) { /* ignore */ }
      }
      saveDB();
      return { item: t, view: taskView(t), msg: (r.events[0] && r.events[0].text) || '已切换' };
    }

    /* 报时预览：所见即所播，避免"三十分分"这类预览/运行时不一致 */
    case 'previewTellTime': {
      const cfg = {
        enabled: true,
        style: p.style || '完整',
        intervalMinutes: Number(p.intervalMinutes) || 0,
        template: p.template || '',
        quietStart: p.quietStart || '23:00',
        quietEnd: p.quietEnd || '08:00',
        withOnline: p.withOnline !== '否' && p.withOnline !== false,
        anchorAt: 0,
      };
      const at = p.at ? new Date(String(p.at).replace(' ', 'T')).getTime() : Date.now();
      const ts = Number.isFinite(at) ? at : Date.now();
      const text = eng.renderTellTime(cfg, ts, { online: Number(p.online) || 0 });
      const nextAt = eng.nextTellTimeAt(cfg, ts);
      return {
        content: text,
        at: new Date(ts).toISOString(),
        nextAt: nextAt ? new Date(nextAt).toISOString() : '',
        nextText: nextAt ? eng.renderTellTime(cfg, nextAt, { online: Number(p.online) || 0 }) : '当前配置不会报时',
      };
    }

    /* 卡密：批量生成与兑换 */
    case 'generatePackageCards': {
      const cx = store.context() || {};
      if (!isPlatformOwner(cx)) throw new Error('套餐卡仅平台超管可生成');
      const tid = String(p.tenantId || '').trim();
      if (!store.getTenant(tid) || tid === PLATFORM_TENANT) throw new Error('请指定有效的企业账户');
      const brand = currentBrand(null, { tenantId: tid });
      const pkg = (brand.packages || brandLib.DEFAULT_PACKAGES).find(x => x.id === String(p.packageId || ''));
      if (!pkg) throw new Error('套餐不存在');
      if (!pricing.saleSafety(pkg).ok) throw new Error('套餐价格与额度未通过售卖审核，不能发码');
      const count = p.count == null ? 1 : Number(p.count);
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('发码数量须为 1–100');
      const note = String(p.note || '').trim().slice(0, 120);
      if (!note) throw new Error('请填写收款凭证号或发码事由');
      const cards = [];
      for (let i = 0; i < count; i++) cards.push({
        id: uid(), code: 'ZX-P-' + crypto.randomBytes(12).toString('hex').toUpperCase(),
        product: '套餐', packageId: pkg.id, packageName: pkg.name, priceYuan: Number(pkg.priceYuan),
        grant: { liveHours: Number(pkg.liveHours) || 0, ttsChars: Number(pkg.ttsChars) || 0,
          compute: Number(pkg.compute) || 0, days: Number(pkg.days) || 0, plan: String(pkg.plan || '标准') },
        targetTenant: tid, note, status: '未使用', issuerTenant: PLATFORM_TENANT, createdAt: now(),
      });
      withTenant(tid, () => {
        if (!Array.isArray(DB.cardKeys)) DB.cardKeys = [];
        DB.cardKeys.unshift(...cards); saveDB();
      });
      store.audit(cx, '财务', '发放套餐卡', pkg.id, '客户 ' + tid + '，数量 ' + count + '，事由 ' + note, cx.ip);
      return { items: cards, content: '已为指定企业生成 ' + count + ' 张「' + pkg.name + '」套餐卡\n' + cards.map(c => c.code).join('\n') };
    }

    case 'generateCardKeys': {
      const n = Math.min(200, Math.max(1, Number(p.count) || 10));
      const product = p.product === '合成字数' ? '合成字数' : '直播时长';
      const unit = product === '合成字数' ? '字' : '小时';
      const quota = Math.max(1, Number(p.quota ?? p.amount) || (product === '合成字数' ? 50000 : 10));
      const batch = String(p.batch || '').trim() || '批次-' + new Date().toISOString().slice(0, 10);
      const cxGen = store.context() || {};
      const issuerTenant = cxGen.dataTenant || cxGen.tenantId || PLATFORM_TENANT;
      // 查重范围：本租户卡池 + 平台卡池（平台卡可跨租户兑换，码必须全局不撞）
      const taken = new Set((DB.cardKeys || []).map((x) => x.code));
      if (issuerTenant !== PLATFORM_TENANT) {
        try {
          withTenant(PLATFORM_TENANT, () => (DB.cardKeys || []).forEach((x) => taken.add(x.code)));
        } catch (e) { /* 平台卡池不可读时仅按本租户查重 */ }
      }
      const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
      const created = [];
      for (let i = 0; i < n; i++) {
        let code;
        do { code = 'XM-' + seg() + '-' + seg(); } while (taken.has(code));
        taken.add(code);
        created.push({ id: uid(), code, product, quota, unit, status: '未使用', batch, issuerTenant, createdAt: now() });
      }
      if (!Array.isArray(DB.cardKeys)) DB.cardKeys = [];
      DB.cardKeys.unshift(...created);
      const cx1 = store.context() || {};
      store.audit(cx1, '直播位卡', '生成卡密', batch, created.length + ' 张 / ' + quota + unit, cx1.ip);
      logTask('直播位卡', '生成卡密', created.length + ' 张，' + product + ' ' + quota + unit);
      saveDB();
      return {
        items: created,
        content: '已生成 ' + created.length + ' 张「' + product + '」卡密（每张 ' + quota + unit + '）\n' + created.map((x) => x.code).join('\n'),
      };
    }

    case 'redeemCard': {
      const code = String(p.code || p.key || '').trim().toUpperCase();
      if (!code) throw new Error('请输入卡密（参数 code）');
      const me = store.context() || {};
      const myTenant = me.dataTenant || me.tenantId || '';
      // 先校验绑定直播位，避免平台卡已核销却入账失败
      let boundSeat = null;
      if (p.seatId) {
        boundSeat = (DB.liveSeats || []).find((s) => s.id === p.seatId || s.name === p.seatId);
        if (!boundSeat) throw new Error('指定的直播位不存在');
      }
      let c = (DB.cardKeys || []).find(x => String(x.code).toUpperCase() === code);
      let fromPlatformPool = false;
      if (!c && myTenant && myTenant !== PLATFORM_TENANT) {
        c = withTenant(PLATFORM_TENANT, () => {
          const card = (DB.cardKeys || []).find(x => String(x.code).toUpperCase() === code);
          return card ? JSON.parse(JSON.stringify(card)) : null;
        });
        fromPlatformPool = !!c;
        if (c && c.product === '套餐') throw new Error('套餐码需由平台定向发放至本企业账户');
      }
      if (c && c.product === '套餐') {
        if (fromPlatformPool) throw new Error('套餐码需由平台定向发放至本企业账户');
        if (c.status === '已使用') throw new Error('该套餐码已兑换');
        if (c.targetTenant !== myTenant || myTenant === PLATFORM_TENANT) throw new Error('该套餐码仅限指定企业兑换');
        if (boundSeat) throw new Error('套餐码直接充入企业账户，无需绑定直播位');
        const tenant = store.getTenant(myTenant);
        if (!tenant) throw new Error('企业账户不存在');
        if (tenant.status !== '正常') throw new Error('企业账户已停用，请联系平台处理');
        const grant = c.grant || {};
        if (!['标准', '专业', '企业'].includes(String(grant.plan || ''))) throw new Error('套餐码级别无效');
        const amounts = [['直播时长', Number(grant.liveHours)], ['合成字数', Number(grant.ttsChars)], ['算力', Number(grant.compute)]];
        if (amounts.some(([, v]) => !Number.isFinite(v) || v < 0) || !Number.isFinite(Number(grant.days)) || Number(grant.days) < 0) throw new Error('套餐码权益数据异常');
        const at = now();
        const currentBalances = Object.fromEntries(amounts.map(([type]) => [type, balanceOf(type)]));
        if (!Array.isArray(DB.ledgers)) DB.ledgers = [];
        const entries = amounts.filter(([, v]) => v > 0).map(([type, amount]) => ({
          id: uid(), type, direction: '收入', amount, reason: '卡密兑换 ' + c.code,
          bizType: '兑换', createdAt: at, cardCode: c.code, packageName: c.packageName || '',
          balanceBefore: currentBalances[type], balanceAfter: currentBalances[type] + amount,
        }));
        const wasExpired = tenantExpiry(tenant).expired;
        let validUntil = '';
        store.atomicTenant(myTenant, () => {
          c.status = '已使用'; c.usedAt = at; c.usedByTenant = myTenant; c.usedBy = me.username || '';
          DB.ledgers.unshift(...entries);
          saveDB();
          if (Number(grant.days) > 0 || grant.plan) {
            const base = tenant.expireAt ? Math.max(Date.now(), Date.parse(tenant.expireAt) || 0) : Date.now();
            let endMs = base + Number(grant.days || 0) * 86400000;
            // days=0 的套餐码兑给已到期商家：不能把有效期写成「现在」导致兑完仍过期
            if (endMs <= Date.now()) endMs = Date.now() + REDEEM_RESTORE_DAYS * 86400000;
            validUntil = new Date(endMs).toISOString();
            store.updateTenant(myTenant, { plan: grant.plan || tenant.plan, status: '正常', expireAt: validUntil, trialEndsAt: validUntil });
          }
        });
        store.audit(me, '财务', '兑换套餐码', c.code, c.packageName || c.packageId || '', me.ip);
        return { item: c, packageName: c.packageName, grant, restored: wasExpired, validUntil,
          content: '兑换成功：' + (c.packageName || '套餐') + '，权益已加入账户' +
            (validUntil ? ('\n有效期已' + (wasExpired ? '恢复' : '延长') + '至 ' + validUntil.slice(0, 10) + '，可以重新开播') : '') };
      }
      if (!c) throw new Error('卡密不存在，请核对后重试');
      if (c.status === '已使用') throw new Error('该卡密已于 ' + fmtLocal(c.usedAt) + ' 使用');
      if (!['直播时长', '合成字数'].includes(c.product) || !Number.isFinite(Number(c.quota)) || Number(c.quota) <= 0) throw new Error('卡密面额无效');
      const reason = boundSeat ? ('卡密兑换 ' + c.code + '（绑定席位：' + boundSeat.name + '）') : ('卡密兑换 ' + c.code);
      const balanceBefore = balanceOf(c.product);
      const at = now();
      store.atomicTenant(myTenant, () => {
        if (fromPlatformPool) withTenant(PLATFORM_TENANT, () => {
          const pc = (DB.cardKeys || []).find(x => String(x.code).toUpperCase() === code);
          if (!pc || pc.status === '已使用') throw new Error('该卡密已使用');
          pc.status = '已使用'; pc.usedAt = at; pc.usedBy = me.username || ''; pc.usedByTenant = myTenant;
          saveDB();
        });
        else { c.status = '已使用'; c.usedAt = at; c.usedBy = me.username || ''; c.usedByTenant = myTenant; }
        if (boundSeat) {
          if (!fromPlatformPool) { c.seatId = boundSeat.id; c.seatName = boundSeat.name; }
          boundSeat.status = '已激活';
          if (c.product === '直播时长') boundSeat.hours = Number(boundSeat.hours || 0) + Number(c.quota);
          else boundSeat.ttsChars = Number(boundSeat.ttsChars || 0) + Number(c.quota);
          const curExp = boundSeat.expiry ? Math.max(Date.now(), new Date(boundSeat.expiry).getTime()) : Date.now();
          boundSeat.expiry = new Date(curExp + 30 * 86400000).toISOString().slice(0, 10);
        }
        if (!Array.isArray(DB.ledgers)) DB.ledgers = [];
        DB.ledgers.unshift({ id: uid(), type: c.product, direction: '收入', amount: Number(c.quota), reason,
          bizType: '兑换', createdAt: at, balanceBefore, balanceAfter: balanceBefore + Number(c.quota || 0),
          cardCode: c.code, unit: c.unit || '', seatName: boundSeat ? boundSeat.name : '' });
        saveDB();
      }, fromPlatformPool ? [PLATFORM_TENANT] : []);
      // 到期商家兑换普通卡必须能恢复开播（审查 P0-1）：只加额度不延有效期等于兑了也播不了。
      // 未过期不延长，不赠送服务期；恢复天数见 REDEEM_RESTORE_DAYS。
      const restore = restoreTenantValidity(myTenant);
      store.audit(me, '直播位卡', '兑换卡密', c.code,
        c.quota + c.unit + ' ' + c.product + (boundSeat ? (' -> ' + boundSeat.name) : '') +
        (restore.restored ? ('；有效期已恢复至 ' + restore.validUntil.slice(0, 10)) : ''), me.ip);
      return { item: c, seat: boundSeat, balance: balanceOf(c.product),
        restored: restore.restored, validUntil: restore.validUntil,
        content: '兑换成功：' + c.quota + c.unit + c.product + (boundSeat ? ('（已绑定直播位：' + boundSeat.name + '）') : '') +
          '\n当前余额：' + balanceOf(c.product) + c.unit +
          (restore.restored ? ('\n有效期已恢复至 ' + restore.validUntil.slice(0, 10) + '，可以重新开播') : '') };
    }

    case 'sendLiveChat': return await ingestChat(p);
    case 'generateSyntheticAudio': {
      const script = (DB.scripts || []).find((x) => x.id === (p.scriptId || p.id));
      // 整稿合成入口先统一清洗 Markdown 符号（与播控路径同一清洗函数），再分块合成；
      // synthesizeFor 内还会再洗一遍兜底（幂等），保证送 TTS 的文本无星号残留。
      const text = liveAi.cleanSpokenText(String(p.content || (script ? script.content : '') || ''));
      if (!text) throw new Error('请填写要合成的文案或选择一份话术');
      const chars = text.length;
      const title = String(p.title || (script ? (script.scene + '-合成音频') : '合成音频')).slice(0, 80);
      const voice = String(p.voice || ((DB.settings || {}).ttsVoice) || '');
      const settings = resolveTenantTtsSettings(DB.settings || {});
      const estSec = Math.max(1, Math.round(tts.estDurationMs(text, Number(p.speed) || 1) / 1000));
      const durText = Math.floor(estSec / 60) > 0
        ? (Math.floor(estSec / 60) + '分' + (estSec % 60) + '秒')
        : (estSec + '秒');

      if (!tts.configured(settings)) {
        const item = {
          id: uid(), title, script: script ? script.scene : text.slice(0, 80),
          chars, duration: durText, status: '无音频', voice,
          file: '', url: '', provider: '', billableChars: 0, parts: 0, createdAt: now(),
        };
        DB.syntheticLedgers.unshift(item);
        saveDB();
        return {
          ok: false, configured: false, item,
          msg: '语音合成暂时不可用，未能生成音频，请稍后再试。',
        };
      }

      const curChars = balanceOf('合成字数');
      if (curChars <= 0) throw new Error('合成字数余额为 0，请先购买套餐或兑换卡密');

      const chunks = splitForTtsChunks(text, 1400);
      const curCtx = store.context() || {};
      const tid = curCtx.dataTenant || curCtx.tenantId || PLATFORM_TENANT;
      const ext = String(settings.ttsFormat || 'mp3').replace(/^\./, '') || 'mp3';
      const files = [];
      let totalBillable = 0;
      let providerUsed = '';

      for (const chunk of chunks) {
        const resTts = await synthesizeFor(chunk, {
          voice,
          speed: Number(p.speed) || 1,
          language: p.language || '中文',
          dialect: p.dialect || '普通话',
          polyphoneRules: p.polyphoneRules || '',
          tenantId: tid,
          skipLedger: true,
        });
        if (!resTts || !resTts.ok || !resTts.file) {
          const failItem = {
            id: uid(), title, script: script ? script.scene : text.slice(0, 80),
            chars, duration: durText, status: '合成失败', voice,
            file: '', url: '', provider: settings.ttsProvider || '', billableChars: 0, parts: files.length, createdAt: now(),
          };
          DB.syntheticLedgers.unshift(failItem);
          saveDB();
          return { ok: false, configured: true, item: failItem, msg: (resTts && resTts.reason) || TTS_TENANT_FAIL };
        }
        files.push(resTts.file);
        providerUsed = resTts.provider || providerUsed;
        if (!resTts.cached) totalBillable += Number(resTts.billableChars) || chunk.length;
      }

      const mergedFile = mergeAudioChunksToFile(files, ext);
      if (!mergedFile) throw new Error('合成音频写入失败');
      const sig = sampleSig(mergedFile);
      const playUrl = '/api/live/audio/' + encodeURIComponent(mergedFile) + '?sig=' + sig;
      const dlName = (title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'synthetic') + '.' + ext;
      const downloadUrl = playUrl + '&download=1&name=' + encodeURIComponent(dlName);

      let charged = 0;
      if (totalBillable > 0 && curChars > 0) {
        charged = Math.min(curChars, totalBillable);
        DB.ledgers.unshift({
          id: uid(), type: '合成字数', direction: '支出', amount: charged,
          reason: '音频合成 ' + title + '（' + (providerUsed || 'tts') + ' · ' + totalBillable + ' 字符）',
          bizType: '音频生成',
          createdAt: now(),
        });
      }

      const item = {
        id: uid(), title, script: script ? script.scene : text.slice(0, 80),
        chars, duration: durText, status: '合成完成',
        file: mergedFile, url: playUrl, voice, provider: providerUsed,
        billableChars: totalBillable, parts: files.length, createdAt: now(),
      };
      DB.syntheticLedgers.unshift(item);
      logTask('AI直播', '音频合成', item.title + '，' + chars + ' 字（实扣 ' + charged + ' 字）');
      saveDB();
      return {
        ok: true, configured: true, item, url: playUrl, downloadUrl,
        charged, balance: balanceOf('合成字数'),
        msg: '音频合成完成（' + files.length + ' 段，实扣 ' + charged + ' 字）',
      };
    }
    case 'issueSeatCard': {
      const item = { id: uid(), code: 'LIVE-' + new Date().getFullYear() + '-' + String(1000 + rand(8999)), source: p.source || '上级派发', quota: Number(p.quota) || 100, status: '未使用', createdAt: now() };
      DB.seatCards.unshift(item); saveDB(); return { item };
    }
    case 'redeemSeatCard': {
      const card = (DB.seatCards || []).find(x => x.id === p.id);
      if (!card) throw new Error('位卡不存在');
      if (card.status === '已使用') throw new Error('该位卡已被使用');
      card.status = '已使用'; card.usedAt = now();
      const seat = { id: uid(), name: '位卡兑换-' + card.code, phone: p.phone || '', status: '已激活', expiry: '', hours: Number(card.quota) || 100, remark: '来自' + card.source, origin: 'user', settledAt: now(), grantedHours: Number(card.quota) || 100, createdAt: now() };
      DB.liveSeats.unshift(seat);
      DB.ledgers.unshift({ id: uid(), type: '直播时长', direction: '收入', amount: seat.hours, reason: '位卡兑换 ' + card.code, bizType: '兑换', createdAt: now() });
      logTask('直播位卡', '兑换', card.code + ' → ' + seat.hours + ' 小时'); saveDB();
      const restore = restoreTenantValidity((store.context() || {}).dataTenant || '');
      return { item: seat, restored: restore.restored, validUntil: restore.validUntil,
        content: '兑换成功' + (restore.restored ? ('，有效期已恢复至 ' + restore.validUntil.slice(0, 10) + '，可以重新开播') : '') };
    }
    case 'activateSeat': {
      const seat = (DB.liveSeats || []).find(x => x.id === p.id);
      if (!seat) throw new Error('直播位不存在');
      /*
       * 幂等保护（2026-12-06 修复）：
       * 之前这里对同一个 id 每调用一次就 unshift 一条「直播位激活 +hours」，
       * 重复点击 / 请求重放 / 前端状态回滚后再点，都能给账户无限加时长，
       * 账本被污染（实测连点三次 10h → 40h）。现在：
       *   · 已激活 → 不再入账，只返回结果（幂等）
       *   · 是否发过用 settled 标记判断：grantedLedgerId 或 settledAt
       */
      const settled = !!(seat.grantedLedgerId || seat.settledAt);
      if (seat.status === '已激活' && settled) {
        return { item: seat, activated: false, grantedHours: 0, msg: '该直播位已激活，时长已在上次发放，本次不重复入账' };
      }
      const grantHours = Number(seat.hours) || 0;
      const ledgerId = 'ledger-' + uid();
      seat.status = '已激活';
      seat.activatedAt = seat.activatedAt || now();
      seat.settledAt = now();
      seat.grantedLedgerId = ledgerId;
      seat.grantedHours = grantHours;
      if (grantHours > 0) {
        DB.ledgers.unshift({ id: ledgerId, type: '直播时长', direction: '收入', amount: grantHours, reason: '直播位激活 ' + seat.name, bizType: '赠送', createdAt: now(), seatId: seat.id });
      }
      logTask('运营台', '激活直播位', seat.name + '（+ ' + grantHours + ' 小时，仅此一次）');
      saveDB();
      return { item: seat, activated: true, grantedHours: grantHours, msg: '直播位已激活，' + (grantHours > 0 ? ('发放 ' + grantHours + ' 小时（仅此一次）') : '无附加时长') };
    }

    /* ---- 财务 / 系统动作 ---- */
    case 'exchangeBalance': {
      const amount = Number(p.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('兑换数量必须大于 0');
      const from = String(p.from || '算力').trim(), to = String(p.to || '余额').trim();
      const LEDGER_TYPES = ['算力', '点数', '余额', '直播时长', '合成字数'];
      if (!LEDGER_TYPES.includes(from) || !LEDGER_TYPES.includes(to)) throw new Error('兑换类型不支持（可选：' + LEDGER_TYPES.join(' / ') + '）');
      if (from === to) throw new Error('兑换的源与目标不能相同');
      const rate = Number(p.rate) || 1;
      if (!(rate > 0) || !Number.isFinite(rate)) throw new Error('兑换比例必须大于 0');
      // 先校验余额再落账，避免透支成负数；入账按 rate 折算，与 balanceExchange 记录一致
      charge(from, amount, '兑换为' + to, '转入转出');
      const credited = amount * rate;
      DB.ledgers.unshift({ id: uid(), type: to, direction: '收入', amount: credited, reason: '由' + from + '兑换', bizType: '转入转出', createdAt: now() });
      DB.balanceExchange.unshift({ id: uid(), from, to, amount, rate, createdAt: now() });
      saveDB(); return { ok: true, credited };
    }
    case 'createUser': {
      if (!p.username || !p.password) throw new Error('账号与密码不能为空');
      if (DB.users.some(u => u.username === p.username)) throw new Error('账号已存在');
      const chk = pol.analyzePassword(p.password, {
        username: p.username, role: p.role, brand: (DB.settings || {}).platformName || ''
      });
      if (!chk.ok) throw new Error('初始密码不符合要求：' + pol.explain(chk));
      const item = {
        id: uid(), username: p.username, password: hashPwd(p.password), name: p.name || p.username,
        role: p.role || '普通用户', status: '启用', createdAt: now(),
        pwdChangedAt: '', pwdMustChange: true      // 管理员设的口令，本人首登必须改
      };
      DB.users.unshift(item); logTask('系统管理', '新建用户', p.username); saveDB(); return { item: publicUser(item) };
    }
    case 'toggleUser': {
      const u = DB.users.find(x => x.id === p.id); if (!u) throw new Error('用户不存在');
      u.status = u.status === '启用' ? '停用' : '启用';
      // 停用必须同时踢下线，否则已登录的会话还能继续用
      if (u.status === '停用') store.deleteUserSessions(u.id);
      saveDB(); return { item: publicUser(u), msg: u.status === '停用' ? '已停用，该账号的登录会话已全部失效' : '已启用' };
    }
    case 'resetUserPassword': {
      const u = DB.users.find(x => x.id === p.id); if (!u) throw new Error('用户不存在');
      if (!p.password) throw new Error('请填写新密码（不再使用默认口令）');
      const chk = pol.analyzePassword(p.password, {
        username: u.username, role: u.role, brand: (DB.settings || {}).platformName || ''
      });
      if (!chk.ok) throw new Error('新密码不符合要求：' + pol.explain(chk));
      u.password = hashPwd(p.password);
      u.pwdChangedAt = ''; u.pwdMustChange = true;
      store.deleteUserSessions(u.id);
      saveDB(); return { ok: true, msg: '已重置，该账号下次登录需重新设置密码，其它设备的会话已失效' };
    }
    case 'changeOwnPassword': {
      // 只能改自己的密码：以前这里在找不到 userId 时会退化成 DB.users[0]，
      // 等于给了一个「改掉超级管理员密码」的越权口子。
      // 账号归属看 ctx.tenantId，不看当前正在查看的 dataTenant：平台超管
      // 代入租户时 DB 指向被代入租户，若按 DB.users 找人会失败，甚至误改商户账号。
      const ctx0 = store.context() || {};
      const accountTenant = ctx0.tenantId || ctx0.dataTenant;
      if (!accountTenant || !ctx0.userId) throw new Error('当前登录用户不存在，请重新登录');
      return withTenant(accountTenant, () => {
        const u = (DB.users || []).find(x => x.id === ctx0.userId);
        if (!u) throw new Error('当前登录用户不存在，请重新登录');
        if (!checkPwd(p.oldPassword || '', u.password)) throw new Error('原密码不正确');
        const chk = pol.analyzePassword(p.newPassword, {
          username: u.username, role: u.role, oldPassword: p.oldPassword,
          brand: (DB.settings || {}).platformName || ''
        });
        if (!chk.ok) throw new Error('新密码不符合要求：' + pol.explain(chk));
        u.password = hashPwd(p.newPassword);
        u.pwdChangedAt = now();
        u.pwdMustChange = false;
        // 保留当前设备，其它设备全部失效：改密的常见动机就是「怀疑被盗」
        const kicked = store.deleteUserSessions(u.id, ctx0.token || '');
        saveDB();
        return { ok: true, kicked, level: chk.level, msg: '密码已更新' + (kicked ? '，已在 ' + kicked + ' 台其它设备退出登录' : '') };
      }, { userId: ctx0.userId, username: ctx0.username, role: ctx0.role });
    }
    case 'platformCaps': {
      const rows = caps.listPlatforms();
      const lines = rows.map(p => p.name + '（' + p.id + '）：' +
        (p.disabled.length ? '不支持 ' + p.disabled.map(d => d.label).join('、') : '全部能力可用'));
      return {
        content: '共 ' + rows.length + ' 个直播平台。配置里打开了平台不支持的能力时，保存会自动关掉并提示。\n\n' + lines.join('\n'),
        platforms: rows
      };
    }
    case 'saveLiveConfig': {
      // 兼容旧表单：只传 basic/advanced/language/simulation 时仍然写老结构
      const platformId = caps.resolvePlatform(p.platform);
      if (!platformId) {
        if (p.platform) throw Object.assign(new Error('未知直播平台：' + p.platform + '，请重新选择'), { status: 400 });
        DB.settings.liveConfig = Object.assign({}, DB.settings.liveConfig || {}, {
          basic: p.basic || '', advanced: p.advanced || '',
          language: p.language || '中文', simulation: p.simulation || '标准', updatedAt: now()
        });
        saveDB();
        return { item: DB.settings.liveConfig };
      }

      const s = DB.settings || (DB.settings = {});
      const all = (s.liveConfigs && typeof s.liveConfigs === 'object' && !Array.isArray(s.liveConfigs)) ? s.liveConfigs : {};
      const prev = Object.assign(caps.defaultsFor(platformId), all[platformId] || {});
      const r = mergeRecord(prev, p, LIVE_PLATFORM_CONFIG);
      const applied = caps.applyCaps(r.record, platformId);
      // 恒写迁移标记：之后的读取都会尊重这一次保存的开关意图
      const next = Object.assign(caps.stampLiveConfig(applied.config, platformId), { updatedAt: now() });
      s.liveConfigs = Object.assign({}, all, { [platformId]: next });
      // 老字段保留，避免已有页面/租户数据看起来"配置没了"
      s.liveConfig = Object.assign({}, s.liveConfig || {}, {
        platform: platformId, language: next.language || '中文', simulation: next.simulation || '标准',
        basic: p.basic || (s.liveConfig && s.liveConfig.basic) || '',
        advanced: p.advanced || (s.liveConfig && s.liveConfig.advanced) || '',
        updatedAt: now()
      });
      saveDB();
      const notice = applied.enforced.length
        ? '已按平台能力自动关闭：' + applied.enforced.map(e => e.label + '（' + e.reason + '）').join('；')
        : '';
      return {
        item: s.liveConfig, platform: { id: platformId, name: caps.platformName(platformId) },
        config: next, enforced: applied.enforced, notice,
        changed: r.changes.map(c => c.key), ignored: r.ignored
      };
    }
    case 'purchaseVoiceSlot': {
      const nRaw = Number(p.slots);
      if (!Number.isFinite(nRaw) || nRaw < 1) throw new Error('购买数量至少为 1');
      const n = Math.floor(nRaw);
      if (n > 100) throw new Error('单次最多购买 100 个声音槽位，如需更多请分批购买');
      const cost = n * VOICE_SLOT_PRICE;
      charge('算力', cost, '购买 ' + n + ' 个声音槽位', '购买服务');
      DB.settings.voiceSlots = Number(DB.settings.voiceSlots || 0) + n;
      logTask('声音克隆', '购买槽位', n + ' 个，消耗 ' + cost + ' 算力');
      saveDB(); return { slots: DB.settings.voiceSlots, cost };
    }
    case 'purchaseLiveSeat': {
      const nRaw = p.count === undefined ? 1 : Number(p.count);
      if (!Number.isFinite(nRaw) || nRaw < 1) throw new Error('购买数量至少为 1');
      const n = Math.floor(nRaw);
      if (n > 10) throw new Error('单次最多新增 10 个直播位，如需更多请分批添加');
      const cost = n * LIVE_SEAT_PRICE;
      const existing = Array.isArray(DB.liveSeats) ? DB.liveSeats : (DB.liveSeats = []);
      let maxIdx = 0;
      for (const s of existing) {
        const m = String((s && s.name) || '').match(/^直播位\s*(\d+)$/);
        if (m) maxIdx = Math.max(maxIdx, Number(m[1]) || 0);
      }
      const startIdx = Math.max(maxIdx, existing.length);
      const names = [];
      for (let i = 1; i <= n; i++) names.push('直播位' + (startIdx + i));
      // 先校验并扣减算力，余额不足直接抛错，不产生半成品席位
      charge('算力', cost, '新增并永久激活 ' + names.join('、'), '购买服务');
      const ts = now();
      const phone = String(p.phone || '').trim().slice(0, 30);
      const remark = String(p.remark || '算力直购 · 一次性永久激活').trim().slice(0, 200);
      const created = names.map((seatName) => ({
        id: uid(),
        name: seatName,
        phone,
        status: '已激活',
        expiry: '永久',
        permanent: true,
        hours: 0,
        remark,
        origin: 'user',
        activatedAt: ts,
        settledAt: ts,
        grantedHours: 0,
        createdAt: ts,
      }));
      for (let i = created.length - 1; i >= 0; i--) existing.unshift(created[i]);
      logTask('直播位', '算力直购', names.join('、') + '，消耗 ' + cost + ' 算力（永久激活）');
      saveDB();
      return {
        item: created[0],
        items: created,
        cost,
        balance: balanceOf('算力'),
        seatPrice: LIVE_SEAT_PRICE,
        msg: '已新增并永久激活 ' + names.join('、') + '（消耗 ' + cost + ' 算力）',
      };
    }
    case 'saveTaskAdvanced': {
      const t = mustTask(p.id);
      const patch = Object.assign({}, p);
      delete patch.id;
      delete patch.createdAt;
      delete patch.status;
      const r = mergeRecord(t, patch, schemaOf('liveTasks'));
      Object.assign(t, r.record, { updatedAt: now() });
      hydrateTaskPools(t);
      if (t.productId && !t.activeProductId) t.activeProductId = t.productId;
      if (Array.isArray(t.timeSlots) && t.timeSlots.length) {
        applyTaskTimeSlot(t, Date.now());
      }
      if (liveHub && typeof liveHub.reloadTask === 'function') {
        liveHub.reloadTask(t.id, t, '高级播控配置热更新');
      }
      logTask('AI直播', '更新高级播控配置', t.name);
      saveDB();
      return { item: t, view: taskView(t), msg: '高级播控配置已保存' };
    }
    case 'runScheduleTick': {
      const ts = p.at ? new Date(String(p.at)).getTime() : Date.now();
      const count = runLiveSchedulerTick(Number.isFinite(ts) ? ts : Date.now());
      return { ok: true, count };
    }

    /* ---- 企业实名认证（F7）：提交 → 平台审核 → 状态可见；证件号加密落库、对外脱敏 ---- */
    case 'getRealNameAuth': {
      const plat = withTenant(PLATFORM_TENANT, () => DB.settings || {});
      return {
        auth: realname.publicView(DB.realNameAuth),
        required: plat.requireRealNameAuth === true,
      };
    }
    case 'submitRealNameAuth': {
      const prev = DB.realNameAuth || {};
      // 脱敏回填：前端把脱敏值原样提交时沿用已存明文，避免误覆盖
      const input = Object.assign({}, p);
      if (/^\d{6}\*+\d{4}$/.test(String(input.contactIdCard || '')) && prev.contactIdCard) input.contactIdCard = prev.contactIdCard;
      if (/^\d{3}\*+\d{4}$/.test(String(input.contactPhone || '')) && prev.contactPhone) input.contactPhone = prev.contactPhone;
      const v = realname.validateSubmission(input);
      if (!v.ok) throw new Error(v.errors.join('；'));
      let licenseFile = prev.licenseFile || '';
      if (p.licenseDataUrl) {
        const chk = realname.checkLicense(p.licenseDataUrl);
        if (!chk.ok) throw new Error(chk.reason);
        const dir = path.join(DATA_DIR, 'licenses');
        fs.mkdirSync(dir, { recursive: true });
        const cx = store.context() || {};
        licenseFile = (cx.dataTenant || 'tenant') + '-' + uid() + '.' + chk.ext;
        const b64 = String(p.licenseDataUrl).split(',')[1] || '';
        fs.writeFileSync(path.join(dir, licenseFile), Buffer.from(b64, 'base64'));
      }
      if (!licenseFile) throw new Error('请上传营业执照图片（≤5MB）');
      DB.realNameAuth = Object.assign({}, v.clean, {
        status: '审核中',
        licenseFile,
        submittedAt: now(),
        reviewedAt: '',
        reviewReason: '',
        reviewer: '',
      });
      saveDB();
      audit('提交实名认证', v.clean.enterpriseName, '状态：审核中');
      return { auth: realname.publicView(DB.realNameAuth), msg: '资料已提交，平台审核中（通常 1 个工作日内完成）' };
    }
    case 'listRealNameAuth': {
      requirePlatform();
      const tenants = store.listTenants().filter((t) => t.id !== PLATFORM_TENANT);
      const list = tenants.map((t) => {
        let rec = null;
        try { rec = (store.loadData(t.id) || {}).realNameAuth || null; } catch (e) { rec = null; }
        return Object.assign({ tenantId: t.id, tenantName: t.name, plan: t.plan, tenantStatus: t.status }, realname.publicView(rec));
      });
      const plat = DB.settings || {};
      return { list, required: plat.requireRealNameAuth === true };
    }
    case 'reviewRealNameAuth': {
      requirePlatform();
      const tenantId = String(p.tenantId || '');
      if (!tenantId || tenantId === PLATFORM_TENANT) throw new Error('请选择要审核的商户');
      const decision = p.decision === '通过' ? '已认证' : (p.decision === '驳回' ? '已驳回' : '');
      if (!decision) throw new Error('审核结论只能是「通过」或「驳回」');
      const reason = String(p.reason || '').trim().slice(0, 300);
      if (decision === '已驳回' && !reason) throw new Error('驳回时请填写原因，方便商户修改后重新提交');
      const ctx = store.context() || {};
      const out = withTenant(tenantId, () => {
        const rec = DB.realNameAuth;
        if (!rec || !rec.enterpriseName) throw new Error('该商户尚未提交实名认证资料');
        rec.status = decision;
        rec.reviewedAt = now();
        rec.reviewReason = decision === '已驳回' ? reason : '';
        rec.reviewer = ctx.username || '平台';
        saveDB();
        return realname.publicView(rec);
      });
      audit('审核实名认证', tenantId, decision + (reason ? '：' + reason : ''));
      return { auth: out, msg: '已' + (decision === '已认证' ? '通过' : '驳回') + '该商户的实名认证' };
    }
    case 'setRealNameAuthRequired': {
      requirePlatform();
      const required = p.required === true || p.required === '是';
      mergeSettings({ requireRealNameAuth: required });
      saveDB();
      audit('实名认证开关', required ? '强制' : '非强制', '');
      return { required, msg: required ? '已开启强制实名认证：未认证商户开播将被拦截' : '已关闭强制实名认证：未认证不阻断开播' };
    }

    /** 零消耗 AI 五档链路探测 */
    case 'aiProbe': {
      return await ai.probe({ quick: !!p.quick });
    }

    /** 商品链接 / 分享口令智能解析（支持抖音/美团/淘宝/拼多多/快手文本口令） */
    case 'parseProductLink': {
      const raw = String(p.raw || p.url || p.text || '').trim();
      if (!raw) throw new Error('请粘贴商品链接、团购链接或分享口令');
      let platform = '综合电商';
      if (/douyin|iesdouyin|jinritemai|抖音|精选联盟/i.test(raw)) platform = '抖音小店';
      else if (/meituan|dpurl|dianping|美团|大众点评/i.test(raw)) platform = '美团团购';
      else if (/taobao|tmall|tb\.cn|淘宝|天猫/i.test(raw)) platform = '淘宝天猫';
      else if (/pinduoduo|yangkeduo|拼多多/i.test(raw)) platform = '拼多多';
      else if (/kuaishou|kwaixiaodian|快手/i.test(raw)) platform = '快手小店';
      else if (/jd\.com|3\.cn|京东/i.test(raw)) platform = '京东';
      else if (/xiaohongshu|xhslink|小红书/i.test(raw)) platform = '小红书';

      // 提取价格与原价
      const priceMatches = [...raw.matchAll(/(?:到手|现价|特价|活动价|只要|低至|￥|¥)\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*元/gi)]
        .map((m) => Number(m[1] || m[2])).filter((n) => Number.isFinite(n) && n > 0 && n < 1000000);
      const originMatch = raw.match(/(?:原价|吊牌价|划线价|门市价)[：:\s￥¥]*(\d+(?:\.\d{1,2})?)/i);
      const price = priceMatches.length ? Math.min(...priceMatches) : 0;
      const originPrice = originMatch ? Number(originMatch[1]) : (priceMatches.length > 1 ? Math.max(...priceMatches) : 0);

      // 提取标题：去除 URL、口令噪点符号
      const cleanLine = raw
        .replace(/https?:\/\/[^\s]+/gi, ' ')
        .replace(/[【\[](?:抖音|淘宝|拼多多|美团|快手|小红书|京东|推荐|好物)[^】\]]*[】\]]/g, ' ')
        .replace(/(?:复制此口令|打开.*?查看|长按复制|戳链接|￥|¥|\d+(?:\.\d+)?元)[^\n]*/g, ' ')
        .replace(/\s+/g, ' ').trim();
      let name = cleanLine.split(/[，。！|｜]/)[0].trim().slice(0, 60);
      if (!name) name = platform + '精选好物';

      let category = /套餐|双人|单人|门票|到店|团购|代金券|美团/i.test(raw) ? '本地生活团购'
        : (/防晒|精华|面霜|护肤|口红|粉底/i.test(raw) ? '美妆护肤'
        : (/衣|裤|裙|鞋|帽|包/i.test(raw) ? '服饰鞋包'
        : (/零食|牛奶|咖啡|茶|糕|肉/i.test(raw) ? '食品饮料' : '精选带货')));

      let sellingPoints = [];
      const chunks = raw.replace(/https?:\/\/[^\s]+/gi, '').split(/[，,；;。\n|｜]+/)
        .map((s) => s.trim()).filter((s) => s.length >= 4 && s.length <= 42 && s !== name);
      sellingPoints = chunks.slice(0, 5);
      if (!sellingPoints.length) {
        sellingPoints = [
          price ? ('限时福利价 ' + price + ' 元') : '官方直供品质保障',
          category === '本地生活团购' ? '随时退过期自动退' : '七天无理由售后保障',
          '现货直发拍下优先安排',
        ];
      }

      let aiUsed = false;
      if (ai.configured()) {
        try {
          const out = await ai.chat({
            system: '你是电商选品解析助手。从商品分享文案中提取JSON：{"name":"","category":"","price":0,"originPrice":0,"sellingPoints":["","",""],"params":""}。只返回合法JSON。',
            user: raw.slice(0, 800),
            temperature: 0.2,
            maxTokens: 320,
            timeout: 8000,
          });
          if (out) {
            const m = out.match(/\{[\s\S]*\}/);
            if (m) {
              const parsed = JSON.parse(m[0]);
              if (parsed.name) name = String(parsed.name).slice(0, 60);
              if (parsed.category) category = String(parsed.category).slice(0, 30);
              if (Array.isArray(parsed.sellingPoints) && parsed.sellingPoints.length) {
                sellingPoints = parsed.sellingPoints.map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
              }
              aiUsed = true;
            }
          }
        } catch (e) { /* 解析降级使用本地启发式结果 */ }
      }

      return {
        ok: true, aiUsed,
        product: {
          name, category, price, originPrice,
          stock: 100, unit: category === '本地生活团购' ? '份' : '件',
          status: '在售', sellingPoints,
          params: '来源渠道：' + platform + (price ? ('；活动价 ' + price + ' 元') : ''),
          notes: raw.slice(0, 500),
        },
      };
    }

    /** 开播前 8 项每日自检卡片读写 */
    case 'getPreflight': {
      const dayKey = new Date().toISOString().slice(0, 10);
      const map = (DB.settings && DB.settings.preflightByDay) || {};
      const defaults = [
        { id: 'pf_audio', title: '声卡 / 播放器出声自检（含 VB-CABLE 通道）', done: false },
        { id: 'pf_mic', title: '真人麦克风与避让阈值（Ducking）测试', done: false },
        { id: 'pf_bgm', title: '背景音乐 BGM 音量比例调试（不盖过人声）', done: false },
        { id: 'pf_product', title: '主推商品价格 / 库存 / 排队顺序核对', done: false },
        { id: 'pf_compliance', title: '话术敏感词一键洗白扫描通过', done: false },
        { id: 'pf_barrage', title: '四维屏蔽词与高意向问答口径确认', done: false },
        { id: 'pf_voice', title: '主播与助播轮换音色试听确认', done: false },
        { id: 'pf_schedule', title: '定时开关播 / 分时段策略确认', done: false },
      ];
      const saved = map[dayKey] || {};
      const items = defaults.map((d) => Object.assign({}, d, { done: !!saved[d.id] }));
      return { day: dayKey, items, doneCount: items.filter((x) => x.done).length, totalCount: items.length };
    }
    case 'savePreflight': {
      const dayKey = String(p.day || new Date().toISOString().slice(0, 10)).slice(0, 16);
      if (!DB.settings) DB.settings = {};
      if (!DB.settings.preflightByDay || typeof DB.settings.preflightByDay !== 'object') DB.settings.preflightByDay = {};
      const next = {};
      if (Array.isArray(p.items)) {
        p.items.forEach((x) => { if (x && x.id) next[x.id] = !!x.done; });
      } else if (p.checks && typeof p.checks === 'object') {
        Object.keys(p.checks).forEach((k) => { next[k] = !!p.checks[k]; });
      }
      // 保留最近 7 天记录即可
      const keys = Object.keys(DB.settings.preflightByDay).sort();
      while (keys.length > 7) delete DB.settings.preflightByDay[keys.shift()];
      DB.settings.preflightByDay[dayKey] = next;
      saveDB();
      const doneCount = Object.values(next).filter(Boolean).length;
      return { ok: true, day: dayKey, checks: next, doneCount };
    }

    /** 场次模板（P2 一键保存/复用任务整套配置） */
    case 'saveSessionTemplate': {
      if (!Array.isArray(DB.sessionTemplates)) DB.sessionTemplates = [];
      let srcTask = null;
      if (p.taskId) srcTask = (DB.liveTasks || []).find((x) => x.id === p.taskId);
      const item = {
        id: p.id || uid(),
        name: String(p.name || (srcTask ? (srcTask.name + '·模板') : '场次模板')).slice(0, 80),
        platform: p.platform || (srcTask && srcTask.platform) || '抖音',
        productId: p.productId || (srcTask && srcTask.productId) || '',
        productQueue: Array.isArray(p.productQueue) ? p.productQueue : (srcTask && Array.isArray(srcTask.productQueue) ? srcTask.productQueue : []),
        scriptId: p.scriptId || (srcTask && srcTask.scriptId) || '',
        stream: Array.isArray(p.stream) ? p.stream : (srcTask && Array.isArray(srcTask.stream) ? JSON.parse(JSON.stringify(srcTask.stream)) : []),
        audio: p.audio || (srcTask && srcTask.audio ? JSON.parse(JSON.stringify(srcTask.audio)) : { mode: '0' }),
        voice: p.voice || (srcTask && srcTask.voice ? JSON.parse(JSON.stringify(srcTask.voice)) : {}),
        tellTime: p.tellTime || (srcTask && srcTask.tellTime ? JSON.parse(JSON.stringify(srcTask.tellTime)) : {}),
        insert: p.insert || (srcTask && srcTask.insert ? JSON.parse(JSON.stringify(srcTask.insert)) : {}),
        timeSlots: Array.isArray(p.timeSlots) ? p.timeSlots : (srcTask && Array.isArray(srcTask.timeSlots) ? JSON.parse(JSON.stringify(srcTask.timeSlots)) : []),
        schedule: p.schedule || (srcTask && srcTask.schedule ? JSON.parse(JSON.stringify(srcTask.schedule)) : {}),
        semiAutoReply: p.semiAutoReply != null ? !!p.semiAutoReply : !!(srcTask && srcTask.semiAutoReply),
        note: String(p.note || '').slice(0, 300),
        createdAt: now(),
      };
      const existIdx = DB.sessionTemplates.findIndex((x) => x.id === item.id);
      if (existIdx >= 0) DB.sessionTemplates[existIdx] = Object.assign({}, DB.sessionTemplates[existIdx], item);
      else DB.sessionTemplates.unshift(item);
      saveDB();
      return { item };
    }
    case 'applySessionTemplate': {
      const tpl = (DB.sessionTemplates || []).find((x) => x.id === (p.templateId || p.id));
      if (!tpl) throw new Error('场次模板不存在');
      const t = {
        id: uid(),
        name: String(p.name || (tpl.name + ' (' + new Date().toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5) + ')')).slice(0, 80),
        platform: p.platform || tpl.platform || '抖音',
        productId: tpl.productId || '',
        activeProductId: tpl.productId || '',
        productQueue: Array.isArray(tpl.productQueue) ? JSON.parse(JSON.stringify(tpl.productQueue)) : [],
        scriptId: tpl.scriptId || '',
        stream: Array.isArray(tpl.stream) ? JSON.parse(JSON.stringify(tpl.stream)) : [],
        audio: tpl.audio ? JSON.parse(JSON.stringify(tpl.audio)) : { mode: '0' },
        voice: tpl.voice ? JSON.parse(JSON.stringify(tpl.voice)) : {},
        tellTime: tpl.tellTime ? JSON.parse(JSON.stringify(tpl.tellTime)) : {},
        insert: tpl.insert ? JSON.parse(JSON.stringify(tpl.insert)) : {},
        timeSlots: Array.isArray(tpl.timeSlots) ? JSON.parse(JSON.stringify(tpl.timeSlots)) : [],
        schedule: tpl.schedule ? JSON.parse(JSON.stringify(tpl.schedule)) : {},
        semiAutoReply: !!tpl.semiAutoReply,
        status: '待开播',
        origin: 'user',              // 套用模板是客户主动行为
        createdAt: now(),
      };
      if (!t.stream.length && t.scriptId) {
        const sc = (DB.scripts || []).find((x) => x.id === t.scriptId);
        if (sc) t.stream = buildQueueStream(sc.content, t.productId);
      }
      DB.liveTasks.unshift(t);
      if (p.autoStart) startTaskInternal(t, Date.now(), { templateId: tpl.id });
      saveDB();
      return { item: t, view: taskView(t), msg: p.autoStart ? '已套用模板并开播' : '已按场次模板创建任务' };
    }
    case 'deleteSessionTemplate': {
      const idx = (DB.sessionTemplates || []).findIndex((x) => x.id === (p.id || p.templateId));
      if (idx < 0) throw new Error('模板不存在');
      DB.sessionTemplates.splice(idx, 1);
      saveDB();
      return { ok: true };
    }

    /** 批量弹幕建议队列（接入 lib/live-assist.js suggestBatch） */
    case 'barrageBatchSuggest': {
      const lines = Array.isArray(p.lines)
        ? p.lines
        : String(p.text || p.content || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (!lines.length) throw new Error('请粘贴至少一条弹幕（一行一条）');
      const items = lines.slice(0, 12).map((line, i) => {
        const parts = line.split(/[:：]/);
        return parts.length >= 2 && parts[0].length <= 12
          ? { id: 'b_' + i, kind: 'chat', nickname: parts[0].trim(), question: parts.slice(1).join('：').trim() }
          : { id: 'b_' + i, kind: 'chat', nickname: '观众' + (i + 1), question: line };
      });
      const task = p.taskId ? (DB.liveTasks || []).find((x) => x.id === p.taskId) : null;
      const prod = (p.productId && (DB.products || []).find((x) => x.id === p.productId))
        || (task && liveSchedule.resolveActiveProduct({ task, products: DB.products || [] }))
        || (DB.products || [])[0] || {};
      const faq = (DB.autoReplies || [])
        .filter((r) => r.enabled === '启用' && r.keyword && r.reply)
        .map((r) => ({ q: r.keyword, a: r.reply }));
      const ctxInfo = {
        product: prod.name || '本店精选商品',
        price: prod.price ? (prod.price + '元') : '',
        selling: Array.isArray(prod.sellingPoints) ? prod.sellingPoints.join('，') : (prod.params || ''),
        faq,
        scope: (store.context() && store.context().dataTenant) || 'local',
      };
      const batch = live.suggestBatch(items, ctxInfo);
      const outItems = (batch.results || []).map((r) => {
        const isBlocked = !!(r.filtered && r.filtered.pass === false);
        return Object.assign({}, r, {
          text: r.question || '',
          blocked: isBlocked,
          reason: (r.filtered && r.filtered.reason) || r.note || '',
        });
      });
      return { ok: true, count: outItems.length, items: outItems, product: prod.name || '', note: batch.note || '' };
    }

    /** 远程触发播放器音效垫音（ding / countdown / applause / rush / bell） */
    case 'triggerSoundFx': {
      const tid = String(p.taskId || p.id || '');
      const task = tid ? (DB.liveTasks || []).find((x) => x.id === tid) : (DB.liveTasks || []).find((x) => x.status === '直播中');
      if (!task) throw new Error('未找到直播任务');
      const resFx = liveHub.triggerSoundFx(task.id, p.fxId || 'ding', { label: p.label, volume: p.volume });
      return Object.assign({ taskId: task.id, taskName: task.name, fxId: p.fxId || 'ding' }, resFx);
    }

    /** 半自动待确认弹幕回复处理（approve / rewrite / skip） */
    case 'resolvePendingReply': {
      const tid = String(p.taskId || p.id || '');
      if (!tid || !p.replyId) throw new Error('缺少 taskId 或 replyId');
      const decision = p.decision || p.action || 'approve';
      const out = await liveHub.resolvePendingReply(tid, p.replyId, decision, p.overrideText || p.text || '');
      if (!out.ok) throw new Error(out.reason || '处理失败');
      return out;
    }

    /** 多直播间矩阵并发监播大盘 */
    case 'matrixOverview': {
      const curCtx = store.context() || {};
      const tenantId = curCtx.dataTenant || curCtx.tenantId || PLATFORM_TENANT;
      const hubSessions = liveHub.describe().filter((s) => s.tenantId === tenantId);
      const hubMap = new Map(hubSessions.map((s) => [s.taskId, s]));
      const tasks = (DB.liveTasks || []).map((t) => {
        const v = taskView(t);
        const hs = hubMap.get(t.id) || null;
        return {
          id: t.id,
          name: t.name,
          platform: t.platform || '抖音',
          status: t.status || '待开播',
          semiAutoReply: !!t.semiAutoReply,
          activeProductId: v.activeProductId || '',
          activeProductName: v.activeProductName || '未绑定商品',
          productQueueCount: (Array.isArray(t.productQueue) ? t.productQueue.length : 0),
          currentIndex: v.currentIndex || 0,
          segmentCount: (v.segments && v.segments.length) || 0,
          currentSegment: v.currentSegment ? v.currentSegment.name : '',
          players: hs ? hs.players : 0,
          linkStatus: hs ? hs.status : 'idle',
          pendingCount: hs && Array.isArray(hs.pendingReplies) ? hs.pendingReplies.length : 0,
          pendingReplies: hs && Array.isArray(hs.pendingReplies) ? hs.pendingReplies.slice(0, 5) : [],
          stats: hs ? hs.stats : { pushed: 0, played: 0, bullets: 0, replies: 0, errors: 0 },
          disconnectedWarn: t.status === '直播中' && (!hs || hs.players === 0),
          elapsedMinutes: Math.round((v.elapsedMs || 0) / 60000),
          scheduleEnabled: !!(t.schedule && t.schedule.enabled),
        };
      });
      return {
        total: tasks.length,
        liveCount: tasks.filter((x) => x.status === '直播中').length,
        pausedCount: tasks.filter((x) => x.status === '已暂停').length,
        onlinePlayers: tasks.reduce((s, x) => s + x.players, 0),
        warnCount: tasks.filter((x) => x.disconnectedWarn).length,
        tasks,
      };
    }

    /** 矩阵同屏批量控制（批量暂停 / 恢复 / 统一切品 / 广播垫音） */
    case 'matrixBatchControl': {
      const cmd = String(p.command || p.action || '').trim();
      const targetIds = Array.isArray(p.taskIds) && p.taskIds.length
        ? new Set(p.taskIds)
        : null;
      const targets = (DB.liveTasks || []).filter((t) => !targetIds || targetIds.has(t.id));
      const ts = Date.now();
      let affected = 0;
      const results = [];
      for (const t of targets) {
        try {
          if (cmd === 'pause' && t.status === '直播中') {
            const r = eng.pause(t, ts);
            Object.assign(t, r.task);
            liveHub.pause(t.id);
            pushPlayLog(t, { type: '状态', name: '矩阵暂停', text: '多房间矩阵批量暂停' });
            affected++;
            results.push({ id: t.id, ok: true, action: 'paused' });
          } else if (cmd === 'resume' && t.status === '已暂停') {
            const r = eng.resume(t, ts);
            Object.assign(t, r.task);
            liveHub.resume(t.id);
            pushPlayLog(t, { type: '状态', name: '矩阵恢复', text: '多房间矩阵批量恢复' });
            affected++;
            results.push({ id: t.id, ok: true, action: 'resumed' });
          } else if (cmd === 'switchProduct' && (t.status === '直播中' || t.status === '已暂停' || p.includeAll)) {
            const sw = switchTaskProductInternal(t, p.productId || '', { reason: '矩阵批量切品' });
            affected++;
            results.push({ id: t.id, ok: true, action: 'switched', product: sw.product.name });
          } else if (cmd === 'soundfx' && t.status === '直播中') {
            const r = liveHub.triggerSoundFx(t.id, p.fxId || 'ding', { label: p.label });
            if (r.ok) affected++;
            results.push({ id: t.id, ok: !!r.ok, action: 'soundfx' });
          }
        } catch (e) {
          results.push({ id: t.id, ok: false, error: e.message });
        }
      }
      if (affected > 0) saveDB();
      return { ok: true, command: cmd, affected, results };
    }
    default: throw new Error('未知操作：' + action);
  }
}

// ---------- 上线体检 / 对账 辅助 ----------

/** 证书体检（结果按文件 mtime 缓存 60 秒，避免每次请求都读盘解析） */
let certCache = { at: 0, data: null };
function certReport(force) {
  const certPath = process.env.HTTPS_CERT || path.join(ROOT, 'deploy', 'cert', 'fullchain.pem');
  const keyPath = process.env.HTTPS_KEY || path.join(ROOT, 'deploy', 'cert', 'privkey.pem');
  const domain = String((DB.settings || {}).domain || '').replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  if (!force && certCache.data && Date.now() - certCache.at < 60000) return certCache.data;
  const data = certs.inspect({ certPath, keyPath, domain: domain || undefined });
  data.brief = certs.brief(data);
  certCache = { at: Date.now(), data };
  return data;
}

/** 当前租户里还在用初始口令的账号（只给用户名，不含任何口令信息） */
function accountsNeedingChange() {
  return (DB.users || []).filter(u => u.pwdMustChange).map(u => ({
    username: u.username, name: u.name, role: u.role, lastLoginAt: u.lastLoginAt || ''
  }));
}

/** 上线检查清单：每项都是"能一键看到现状"的硬指标 */
function opsStatus() {
  const cert = certReport();
  const box = secretBox.info();
  const s = store.stats();
  const pending = accountsNeedingChange();
  const items = [
    { key: 'cert', level: cert.status === 'ok' ? 'ok' : (cert.status === 'warn' ? 'warn' : 'fail'),
      title: 'HTTPS 证书', detail: cert.brief, fix: cert.advice[0] || '' },
    { key: 'secret', level: box.enabled ? 'ok' : 'fail',
      title: '敏感字段加密', detail: box.enabled ? '已启用（来源 ' + box.source + '，指纹 ' + box.fingerprint + '）' : '未启用：密钥、令牌将以明文落盘',
      fix: box.enabled ? '' : '设置环境变量 OMNI_SECRET_KEY（64 位 hex）或让程序生成 data/secret.key 后重启' },
    { key: 'pwd', level: pending.length ? 'fail' : 'ok',
      title: '初始口令', detail: pending.length ? pending.length + ' 个账号仍在使用初始口令' : '全部账号已自行设置过密码',
      fix: pending.length ? '这些账号登录后会被强制要求修改密码；也可在「用户与角色」里重置' : '' },
    { key: 'backup', level: backupJob && backupJob.info && backupJob.info.enabled ? 'ok' : 'warn',
      title: '自动备份', detail: backupJob && backupJob.info && backupJob.info.enabled
        ? '每天 ' + String(backupJob.info.hour).padStart(2, '0') + ':' + String(backupJob.info.minute).padStart(2, '0') + ' 自动备份'
        : '未启用（BACKUP_ENABLED=0）',
      fix: backupJob && backupJob.info && backupJob.info.enabled ? '' : '去掉 BACKUP_ENABLED=0 并重启，或加入计划任务' },
    { key: 'proxy', level: PROXY_SECRET ? 'ok' : 'warn',
      title: '反代校验', detail: PROXY_SECRET ? '已启用 PROXY_SECRET，后端只接受反代转发' : '未启用：知道 8789 端口的人可绕过 HTTPS 直连',
      fix: PROXY_SECRET ? '' : '在反代与后端设置同一个 PROXY_SECRET 环境变量' },
    { key: 'data', level: 'ok', title: '数据量', detail: s.tenants + ' 个租户 / ' + s.docs + ' 条记录 / ' + (s.dbSize / 1024 / 1024).toFixed(1) + ' MB', fix: '' }
  ];
  const fail = items.filter(x => x.level === 'fail').length;
  return {
    version: PRODUCT_VERSION, at: now(), uptimeSec: Math.round(process.uptime()),
    overall: fail ? 'fail' : (items.some(x => x.level === 'warn') ? 'warn' : 'ok'),
    failCount: fail,
    items,
    cert: { status: cert.status, brief: cert.brief, daysLeft: cert.daysLeft, selfSigned: cert.selfSigned, cn: cert.cn, san: cert.san },
    secret: box,
    accountsNeedingChange: pending,
    sessionPolicy: {
      idleDays: Math.round(pol.POLICY.sessionIdleMs / 86400000),
      maxDays: Math.round(pol.POLICY.sessionMaxMs / 86400000),
      accountFailLimit: pol.POLICY.accountFailLimit,
      accountLockMinutes: Math.round(pol.POLICY.accountLockMs / 60000)
    }
  };
}

/** 对账单：只算当前租户，杜绝跨租户串账 */
function statementFor(from, to) {
  return billing.buildStatement({
    sessions: DB.liveSessions || [], ledgers: DB.ledgers || [], cards: DB.cardKeys || [],
    tasks: DB.liveTasks || [], from, to, now: Date.now()
  });
}

/* ------------------------------------------------------------------ */
/* 平台数据分析（P2）：留存 / 试用转化 / 流失预警                         */
/* ------------------------------------------------------------------ */

/**
 * 每个租户的「活跃痕迹」：哪些天、哪些月有业务动作。
 * 业务动作 = 开播（场次）/ 播报流水 / 账变（扣费、充值）/ 下单。
 * 只看登录不算 —— 点开看一眼不等于在用。
 * 为了不把每个租户几万条流水全捞进内存，这里只保留「日期集合」+ 最近 N 天计数。
 */
function tenantActivity(tenantId, nowMs, windowDays) {
  const since = new Date(nowMs - (windowDays || 180) * 86400000).toISOString();
  return withTenant(tenantId, () => {
    const marks = new Map();     // 'YYYY-MM-DD' → 次数
    const months = new Set();
    let lastAt = '';
    let liveNow = 0;
    let users = 0;
    const add = (at, weight) => {
      const t = new Date(at || 0).getTime();
      if (!Number.isFinite(t) || t <= 0) return;
      const iso = new Date(t).toISOString();
      if (!lastAt || iso > lastAt) lastAt = iso;
      if (t < new Date(since).getTime() || t > nowMs) return;
      const d = panaly.dayOf(iso);
      marks.set(d, (marks.get(d) || 0) + (weight || 1));
      months.add(panaly.monthOf(iso));
    };
    for (const x of (DB.liveSessions || [])) add(x.endedAt || x.startedAt, 3);
    for (const x of (DB.livePlayLogs || [])) add(x.createdAt, 1);
    for (const x of (DB.ledgers || [])) add(x.createdAt, 2);
    for (const x of (DB.orders || [])) add(x.paidAt || x.createdAt, 3);
    for (const x of (DB.liveTasks || [])) {
      if (x.status === eng.STATUS.LIVE) liveNow++;
      add(x.createdAt, 1);
    }
    users = (DB.users || []).filter((u) => u.status !== '停用').length;
    return {
      lastAt,
      months: Array.from(months).sort(),
      days: Array.from(marks.keys()).sort(),
      recent14: 0,
      prev14: 0,
      liveNow,
      users,
    };
  });
}

/** 平台分析：留存矩阵 + 试用转化 + 流失预警 + 日活 */
function platformAnalytics(query) {
  const q = query || {};
  const nowMs = Date.now();
  const months = Math.max(1, Math.min(12, Number(q.months) || 6));
  const tenants = store.listTenants().filter((t) => t.id !== PLATFORM_TENANT);
  const rows = [];
  for (const t of tenants) {
    const act = tenantActivity(t.id, nowMs, 190);
    const paid = withTenant(t.id, () => {
      const os = (DB.orders || []).filter((o) => o.status === 'paid');
      const first = os.slice().sort((a, b) => String(a.paidAt || '').localeCompare(String(b.paidAt || '')))[0];
      return {
        paidTotal: os.reduce((s, o) => s + (Number(o.amountYuan) || 0), 0),
        paidOrders: os.length,
        firstPaidAt: first ? (first.paidAt || '') : '',
      };
    });
    // 活跃日的 14 天强度：用于「使用量腰斩」判断
    const dayMs = (k) => new Date(k + 'T12:00:00').getTime();
    const recent14 = act.days.filter((k) => dayMs(k) >= nowMs - 14 * 86400000).length;
    const prev14 = act.days.filter((k) => dayMs(k) >= nowMs - 28 * 86400000 && dayMs(k) < nowMs - 14 * 86400000).length;
    rows.push({
      id: t.id, name: t.name, plan: t.plan, status: t.status,
      createdAt: t.createdAt, trialEndsAt: t.trialEndsAt || '',
      paidTotal: paid.paidTotal, paidOrders: paid.paidOrders,
      convertedAt: paid.firstPaidAt,      // 首次支付时间 = 转化时间
      activeMonths: act.months,
      activeDaysList: act.days,
      lastAt: act.lastAt,
      recent14, prev14,
      activeDays: act.days.length,
      users: act.users, liveNow: act.liveNow,
    });
  }
  const ret = panaly.retention(rows.map((r) => ({
    id: r.id, name: r.name, plan: r.plan, createdAt: r.createdAt, activeMonths: r.activeMonths,
  })), { months, nowMs });
  const conv = panaly.trialConversion(rows, { months, nowMs });
  const churn = panaly.churnRisk({ rows, nowMs });
  const dau = panaly.dailyActive(rows, { days: Math.min(90, months * 30), nowMs });
  return {
    generatedAt: new Date(nowMs).toISOString(),
    months,
    retention: ret,
    conversion: conv,
    churn,
    dailyActive: dau,
    tenants: rows.map((r) => ({
      id: r.id, name: r.name, plan: r.plan, status: r.status, createdAt: r.createdAt,
      activeDays: r.activeDays, lastAt: r.lastAt, liveNow: r.liveNow,
      paidTotal: Math.round(r.paidTotal * 100) / 100, paidOrders: r.paidOrders,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* 平台运营聚合（P0）                                                  */
/* ------------------------------------------------------------------ */

/**
 * 判「付费租户」：试用与 OEM 之外都算付费（OEM 一单一议，单列）。
 * 公告人群、大盘套餐分布、续费提醒都用这一个口径，不要各写各的。
 */
const isPaidPlan = (plan) => !!plan && plan !== '试用' && plan !== 'OEM';

/**
 * 租户列表附加字段：到期天数、余额、是否直播中。
 * 租户管理页要在一行里看出「还能用几天 / 还有多少额度 / 现在有没有在播」，
 * 不希望点开每个租户才发现。这里只做汇总，不做任何写操作。
 */
function tenantBadge(t) {
  if (!t || !t.id) return {};
  const daysLeft = insights.daysLeftOf(t.trialEndsAt, Date.now());
  let balances = {};
  let liveNow = 0;
  try {
    const s = withTenant(t.id, () => ({
      balances: insights.balanceMap(DB.ledgers || []),
      liveNow: (DB.liveTasks || []).filter((x) => x.status === eng.STATUS.LIVE).length,
    }));
    balances = s.balances;
    liveNow = s.liveNow;
  } catch (e) { /* 租户数据异构时不影响列表 */ }
  return {
    daysLeft,
    expiringSoon: daysLeft != null && daysLeft > 0 && daysLeft <= 7,
    expired: daysLeft != null && daysLeft <= 0,
    balances,
    liveNow,
  };
}

/**
 * 读出某租户的经营字段（用户/订单/账本/任务/场次）。
 * 只取需要的字段，避免把一个租户几千条商品/话术全搬进内存 —— 平台大盘是
 * 「遍历所有租户」的接口，单次请求的内存占用必须可预期。
 */
function tenantSnapshot(tenantId) {
  return withTenant(tenantId, () => ({
    users: (DB.users || []).map((u) => ({
      id: u.id, username: u.username, role: u.role, status: u.status || '正常',
      createdAt: u.createdAt || '', lastLoginAt: u.lastLoginAt || '',
    })),
    orders: (DB.orders || []).map((o) => Object.assign({}, o)),
    ledgers: (DB.ledgers || []).map((l) => ({
      id: l.id, type: l.type, direction: l.direction, amount: l.amount,
      reason: l.reason, bizType: l.bizType, createdAt: l.createdAt,
    })),
    tasks: (DB.liveTasks || []).map((t) => ({ id: t.id, name: t.name, status: t.status, platform: t.platform })),
    sessions: (DB.liveSessions || []).map((s) => ({
      taskId: s.taskId, task: s.task, platform: s.platform, startedAt: s.startedAt,
      endedAt: s.endedAt, billedMs: s.billedMs, status: s.status,
    })),
  }));
}

/** 全站租户摘要（带缓存：大盘 8 秒内的重复刷新直接复用，避免每次遍历全库） */
const platformDigestCache = { at: 0, key: '', data: null };
function platformDigests(from, to, force) {
  const range = billing.resolveRange(from, to, Date.now());
  const key = range.from + '|' + range.to;
  if (!force && platformDigestCache.data && platformDigestCache.key === key
    && Date.now() - platformDigestCache.at < 8000) {
    return { range, list: platformDigestCache.data, cached: true };
  }
  const tenants = store.listTenants();
  const list = [];
  for (const t of tenants) {
    const snap = tenantSnapshot(t.id);
    list.push(insights.tenantDigest(Object.assign({ tenant: t, range }, snap)));
  }
  platformDigestCache.at = Date.now();
  platformDigestCache.key = key;
  platformDigestCache.data = list;
  return { range, list, cached: false };
}

/** 平台大盘：营收 / 订单 / 开播中 / TTS 消耗 / 到期预警 / 待办 */
function platformDashboard(from, to) {
  const { range, list } = platformDigests(from, to);
  const agg = insights.aggregate(list, { range });
  const ps = getPlatformHostedSettings();
  const hosted = { ttsReady: tts.configured(ps), aiReady: !!(ps.aiProvider && ps.aiProvider !== 'local' && ps.aiApiKey) };
  // 超时未支付要跨全部租户、且不受账期限制，单独扫一遍「未支付订单」
  const staleOrders = [];
  for (const t of store.listTenants()) {
    const rows = withTenant(t.id, () => (DB.orders || []).filter((o) => o.status !== 'paid').map((o) => ({
      orderNo: o.orderNo, title: o.title, amountYuan: o.amountYuan, createdAt: o.createdAt,
      tenantName: t.name, tenantId: t.id, status: o.status,
    })));
    for (const r of rows) staleOrders.push(r);
  }
  const alerts = insights.buildAlerts({ totals: agg.totals, expiring: agg.expiring, hosted, orders: staleOrders });
  return Object.assign(agg, {
    alerts,
    hosted,
    hub: liveHub.stats(),
    platform: {
      version: PRODUCT_VERSION,
      uptimeSec: Math.round(process.uptime()),
      db: store.stats(),
      audit: store.listAudit({ limit: 8 }),
    },
    staleOrders: staleOrders.slice(0, 50),
  });
}

// ---------- HTTP 服务 ----------
// 默认只监听本机：对外由 HTTPS 反代（scripts/start-all.js）承接。
// 需要局域网直连调试时用：HOST=0.0.0.0 node server.js
const HOST = process.env.HOST || '127.0.0.1';
const PROXY_SECRET = String(process.env.PROXY_SECRET || '');
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
const MAX_BODY = 8 * 1024 * 1024;

/**
 * 取客户端 IP。
 * 只有「请求确实来自本机反代」且显式开了 TRUST_PROXY 时才采信 X-Forwarded-For，
 * 否则任何人伪造一个 XFF 头就能冒充别的 IP（登录限流、审计都会失真）。
 */
const ipOf = (req) => {
  const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (TRUST_PROXY && /^(127\.0\.0\.1|::1)$/.test(remote)) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return remote;
};
const ADMIN_ROLES = ['平台超管', '超级管理员', '企业管理员'];
const isAdmin = (role) => ADMIN_ROLES.includes(String(role || ''));
const ADMIN_ONLY_ACTIONS = new Set(['createUser', 'toggleUser', 'resetUserPassword', 'resetDemo', 'importAll', 'exportAll', 'generateCardKeys', 'generatePackageCards', 'issueSeatCard']);
const ADMIN_ONLY_COLLS = new Set(['users']);
/*
 * 白嫖口子封堵（2026-12-08）：
 * 1) 生卡/发位卡不扣任何额度，等于凭空印钱——只允许平台超管（平台租户 + 超管角色，
 *    含代入租户时发卡进该租户卡池）；商家企业管理员只能兑换平台发的卡。
 * 2) 账本/卡密/位卡集合禁止租户经通用 CRUD 直写（新增收入流水=直接加余额）；
 *    平台超管保留手工调账（走审计）。服务端内部正常落账（购买核销/调额度/
 *    兑换/试用赠送/消费扣减）不走通用 CRUD，不受影响。
 */
const PLATFORM_OWNER_ONLY_ACTIONS = new Set(['generateCardKeys', 'generatePackageCards', 'issueSeatCard']);
const PLATFORM_OWNER_ONLY_WRITE_COLLS = new Set(['ledgers', 'cardKeys', 'seatCards']);
const isPlatformOwner = (ctx) => !!ctx && ctx.tenantId === PLATFORM_TENANT && ctx.role === padmin.ROLE_OWNER;

function maskSettings(s) {
  const o = Object.assign({}, s || {});
  if (o.douyinClientSecret) o.douyinClientSecret = '******';
  if (o.aiApiKey) o.aiApiKey = '******';
  if (o.ttsApiKey) o.ttsApiKey = '******';
  if (o.payPrivateKey) o.payPrivateKey = '******';
  if (o.payWebhookSecret) o.payWebhookSecret = '******';
  if (o.barrageSignApiKey) o.barrageSignApiKey = '******';
  if (o.barrageBiliCookie) o.barrageBiliCookie = '******';
  if (o.smtpPassword) o.smtpPassword = '******';
  if (o.webhookSecret) o.webhookSecret = '******';
  return o;
}

/**
 * 统一的记录写入入口：合并 + 类型归一 + 未知键保留（见 lib/record-merge.js）。
 * 所有 PUT / POST 都应走这里，不要再直接 Object.assign。
 */
function mergeWrite(existing, patch, coll) {
  return mergeRecord(existing, patch, schemaOf(coll));
}

/** settings 是单例对象，同样走合并：密钥字段提交空串时不会被冲掉。 */
function mergeSettings(patch) {
  const s = DB.settings || (DB.settings = {});
  const r = mergeRecord(s, patch, schemaOf('settings'));
  Object.assign(s, r.record);
  // 平台配置不管从哪条路径写进来，最后都按能力表收敛一遍
  if (s.liveConfigs && typeof s.liveConfigs === 'object') {
    const n = caps.normalizeAll(s.liveConfigs);
    s.liveConfigs = n.configs;
    r.capsEnforced = n.enforced;
  }
  return r;
}

/** 合并结果 → 审计可读的一句话（只记改动了哪些键，不记值，避免密钥进日志）。 */
function mergeSummary(r) {
  if (!r) return '';
  const parts = [];
  if (r.changes && r.changes.length) parts.push('改动：' + r.changes.map(c => c.key).join(','));
  if (r.coerced && r.coerced.length) parts.push('归一：' + r.coerced.map(c => c.key).join(','));
  if (r.ignored && r.ignored.length) parts.push('忽略：' + r.ignored.map(c => c.key + '(' + c.reason + ')').join(','));
  return parts.join(' | ');
}
function publicUser(u) { const c = Object.assign({}, u); delete c.password; delete c.aiApiKey; return c; }

/** 通用列表接口的字段脱敏：避免通过 /api/users 直接拿到密码哈希 */
function sanitizeColl(coll, rows) {
  if (coll === 'users') return rows.map(publicUser);
  if (coll === 'socialAccounts') {
    return rows.map(x => {
      const c = Object.assign({}, x);
      if (c.accessToken) c.accessToken = '******';
      if (c.refreshToken) c.refreshToken = '******';
      return c;
    });
  }
  return rows;
}

/** 前端启动所需的上下文：租户、当前用户、额度、AI 状态、当前品牌 */
/**
 * 声音槽位三格数据（H5/PC 展示用，只读汇总，不改计费）：
 * 总数 = 套餐含可复刻音色数（lib/pricing PLANS.voices）+ 已购槽位（settings.voiceSlots 累计）
 * 已用 = 非系统内置的克隆音色数；剩余 = 总数 - 已用（下限 0）
 */
function voiceSlotInfo(tenant) {
  const planName = String((tenant && tenant.plan) || '');
  const planRec = pricing.PLANS.find((p) => p.id === planName || p.name === planName || (planName && p.name.startsWith(planName)));
  const planVoices = planRec ? Number(planRec.voices || 0) : 0;
  const purchased = Number((DB.settings || {}).voiceSlots || 0);
  const used = (DB.voiceClones || []).filter((v) => v.engine !== '系统内置').length;
  const total = planVoices + purchased;
  return { planVoices, purchased, total, used, remain: Math.max(0, total - used), pricePerSlot: VOICE_SLOT_PRICE };
}

function clientMeta(req) {
  const ctx = store.context();
  const t = store.getTenant(ctx.dataTenant);
  const expiry = tenantExpiry(t);
  const effectiveExpireAt = t ? (t.expireAt || t.trialEndsAt || '') : '';
  const daysLeft = effectiveExpireAt ? Math.ceil((new Date(effectiveExpireAt) - Date.now()) / 86400000) : null;
  const trialExpired = expiry.trialExpired;
  const me = withTenant(ctx.tenantId, () => {
    const hit = (DB.users || []).find(x => x.id === ctx.userId);
    return hit ? JSON.parse(JSON.stringify(hit)) : null;
  }, { userId: ctx.userId, username: ctx.username, role: ctx.role });
  const brand = brandWithPlatformFlags(req, { tenantId: ctx.dataTenant });
  return {
    tenant: t ? {
      id: t.id, name: t.name, plan: t.plan, status: t.status,
      brandId: t.brandId || '', trialEndsAt: t.trialEndsAt, expireAt: t.expireAt || '', daysLeft, trialExpired,
      expired: expiry.expired, serviceExpired: expiry.serviceExpired
    } : null,
    brand,
    user: {
      id: ctx.userId, username: ctx.username, name: me ? me.name : ctx.username, role: ctx.role,
      impersonate: ctx.impersonate,
      pwdMustChange: !!(me && me.pwdMustChange),
      pwdChangedAt: me ? (me.pwdChangedAt || '') : '',
      pwdAgeDays: me ? pol.passwordAgeDays(me.pwdChangedAt, Date.now()) : null
    },
    balances: {
      算力: balanceOf('算力'),
      点数: balanceOf('点数'),
      余额: balanceOf('余额'),
      直播时长: balanceOf('直播时长'),
      合成字数: balanceOf('合成字数'),
    },
    aiConfigured: ai.configured(),
    aiSourceMode: ai.resolveConfig().sourceMode,
    ttsConfigured: tts.configured(resolveTenantTtsSettings(DB.settings || {})),
    ttsSourceMode: resolveTenantTtsSettings(DB.settings || {})._ttsSourceMode || 'none',
    ttsTenantKeyLocked: !getPlatformHostedSettings().allowTenantTtsKey,
    hostedAiAvailable: (() => { const ps = getPlatformHostedSettings(); return !!(ps.aiProvider && ps.aiProvider !== 'local' && ps.aiApiKey); })(),
    hostedTtsAvailable: tts.configured(getPlatformHostedSettings()),
    hasFfmpeg: audioFrag.hasFfmpeg(),
    voiceSlots: voiceSlotInfo(t),
    seatPrice: LIVE_SEAT_PRICE,
    isPlatform: ctx.tenantId === PLATFORM_TENANT,
    // 平台账号额外下发权限点与系统开关：前端按 perms 渲染，后端仍然逐接口校验
    authz: ctx.tenantId === PLATFORM_TENANT ? platformAuthz(ctx) : null,
    // 资产归属统计（预置样例 vs 客户自建），前端首页据此显示「我的」数量
    assetCounts: {
      liveTasks: assetOrigin.splitCount('liveTasks', DB.liveTasks || []),
      products: assetOrigin.splitCount('products', DB.products || []),
      scripts: assetOrigin.splitCount('scripts', DB.scripts || []),
      liveSeats: assetOrigin.splitCount('liveSeats', DB.liveSeats || []),
    },
  };
}

function loadPlatformBrands() {
  try {
    return withTenant(PLATFORM_TENANT, () => Array.isArray(DB.brands) ? JSON.parse(JSON.stringify(DB.brands)) : []);
  } catch (e) { return []; }
}

function currentBrand(req, opts) {
  const o = opts || {};
  const brands = loadPlatformBrands();
  const host = req && req.headers ? (req.headers['x-forwarded-host'] || req.headers.host || '') : '';
  let brandId = o.brandId || '';
  if (!brandId && o.tenantId) {
    const t = store.getTenant(o.tenantId);
    if (t && t.brandId) brandId = t.brandId;
  }
  const brand = brandLib.resolveBrand(brands, { brandId, code: o.code, host });
  // 默认品牌存量旧套餐（19.9/99/269/899 旧四档）自动迁到 ¥3/小时、月租 ¥150 新定价；
  // OEM 自定义套餐与已改过价格/时长的默认套餐原样保留（effectivePackages 只换未改动旧四档）。
  return Object.assign({}, brand, { packages: brandLib.effectivePackages(brand) });
}

function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return String(process.env.PUBLIC_BASE_URL).replace(/\/+$/, '');
  const h = req && req.headers ? (req.headers['x-forwarded-host'] || req.headers.host || ('127.0.0.1:' + PORT)) : ('127.0.0.1:' + PORT);
  const proto = (req && req.headers && req.headers['x-forwarded-proto']) ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : 'http';
  return proto + '://' + h;
}

function getPlatformPaySettings() {
  try {
    return withTenant(PLATFORM_TENANT, () => Object.assign({}, DB.settings || {}));
  } catch (e) { return {}; }
}

function findOrderGlobally(orderNo) {
  const target = String(orderNo || '').trim();
  if (!target) return null;
  for (const t of store.listTenants()) {
    const hit = withTenant(t.id, () => (DB.orders || []).find((o) => o.orderNo === target || o.id === target));
    if (hit) return { tenantId: t.id, orderId: hit.id };
  }
  return null;
}

function settleOrderInTenant(tenantId, orderNo, tradeNo, channel) {
  return withTenant(tenantId, () => {
    const ord = (DB.orders || []).find((o) => o.orderNo === orderNo || o.id === orderNo);
    if (!ord) throw new Error('订单不存在');
    if (tradeNo) ord.tradeNo = String(tradeNo).slice(0, 100);
    if (channel) ord.channel = String(channel).slice(0, 30);
    if (!Array.isArray(DB.ledgers)) DB.ledgers = [];
    const tenant = store.getTenant(tenantId);
    const out = payLib.fulfillOrder({ order: ord, ledgers: DB.ledgers, tenant, uidFn: uid, nowIso: now() });
    if (!out.alreadyPaid) {
      saveDB();
      if (out.tenantPatch && tenantId !== PLATFORM_TENANT) {
        store.updateTenant(tenantId, out.tenantPatch);
      }
      store.audit({ tenantId, userId: ord.userId || 'pay', username: ord.username || 'pay', role: '支付回调' },
        '财务', '订单核销', ord.orderNo, `${ord.title} ¥${ord.amountYuan} (${ord.channel})`, 'callback');
    }
    return { order: JSON.parse(JSON.stringify(ord)), alreadyPaid: out.alreadyPaid, granted: out.granted };
  });
}

/** 在指定租户上下文里执行（平台代操作、注册初始化用） */
function withTenant(tenantId, fn, who) {
  const w = who || { userId: 'platform', username: 'platform', role: '平台超管' };
  return store.runAs({ tenantId, dataTenant: tenantId, userId: w.userId, username: w.username, role: w.role }, fn);
}

/**
 * 登录失败状态：
 *   - 按 IP 限流（已有）：5 分钟内 10 次 → 429
 *   - 按账号锁定（新增）：连续 8 次失败 → 锁 15 分钟
 * 两者都要有：只按 IP 可被秒拨代理绕过，只按账号可被拿来锁死别人的号，
 * 所以账号锁的时长要短、且成功登录即清零。
 */
const loginThrottle = new Map();      // ip -> { n, resetAt }
const accountLock = new Map();        // username(lower) -> { count, firstAt, lockedUntil }

async function doLogin(req, res, data) {
  const ip = ipOf(req);
  const uname = String(data.username || '').trim();
  const unameKey = uname.toLowerCase();

  // 1) IP 限流
  const th = loginThrottle.get(ip);
  if (th && th.n >= pol.POLICY.ipFailLimit && Date.now() < th.resetAt) {
    return json(res, 429, { code: 429, msg: '尝试过于频繁，请 ' + pol.humanRemain(th.resetAt - Date.now()) + '后再试' });
  }
  // 2) 账号锁定
  const lock = pol.lockStatus(accountLock.get(unameKey), Date.now());
  if (lock.locked) {
    return json(res, 429, {
      code: 429, retryAfter: lock.retryAfterSeconds,
      msg: '该账号因多次输错密码已被锁定，请 ' + pol.humanRemain(lock.remainMs) + '后再试'
    });
  }

  const hits = store.findUsersByName(uname);
  let hit = null;
  for (const h of hits) {
    if (h.user.status !== '停用' && checkPwd(data.password || '', h.user.password)) { hit = h; break; }
  }

  if (!hit) {
    // 记 IP
    const cur = (th && Date.now() < th.resetAt) ? th : { n: 0, resetAt: Date.now() + pol.POLICY.ipWindowMs };
    cur.n++; loginThrottle.set(ip, cur);
    // 记账号
    const r = pol.recordFailure(accountLock.get(unameKey), Date.now());
    accountLock.set(unameKey, r.state);
    if (r.justLocked) {
      store.audit({ tenantId: '', userId: '', username: uname, role: '' }, '认证', '账号锁定', uname,
        '连续失败 ' + r.state.count + ' 次，锁定 ' + Math.round(pol.POLICY.accountLockMs / 60000) + ' 分钟', ip);
      return json(res, 429, { code: 429, msg: '密码错误次数过多，账号已锁定 ' + Math.round(pol.POLICY.accountLockMs / 60000) + ' 分钟' });
    }
    return json(res, 401, { code: 401, msg: '账号或密码错误' });
  }
  loginThrottle.delete(ip);
  accountLock.delete(unameKey);

  const tenant = store.getTenant(hit.tenantId);
  if (!tenant) return json(res, 403, { code: 403, msg: '所属企业不存在' });
  if (tenant.status !== '正常') return json(res, 403, { code: 403, msg: '企业账号已停用，请联系平台' });
  // 到期不锁门外（审查 P0-1）：允许登录查看/兑换卡密/联系开通，只在开播时拦截。
  const expiry = tenantExpiry(tenant);

  const token = store.createSession({ userId: hit.user.id, tenantId: hit.tenantId, ip });
  const fresh = withTenant(hit.tenantId, () => {
    const u = (DB.users || []).find(x => x.id === hit.user.id);
    if (!u) return null;
    u.lastLoginAt = now();
    u.lastLoginIp = ip;
    // 老格式哈希（固定盐）在拿到明文时顺手升级成每用户随机盐
    if (needsRehash(u.password)) u.password = hashPwd(data.password || '');
    saveDB();
    return JSON.parse(JSON.stringify(u));
  }, { userId: hit.user.id, username: hit.user.username, role: hit.user.role });

  store.audit({ tenantId: hit.tenantId, userId: hit.user.id, username: hit.user.username, role: hit.user.role },
    '认证', '登录', hit.user.username,
    [fresh && fresh.pwdMustChange ? '初始口令未修改' : '', expiry.expired ? '已到期可登录自救（禁开播）' : ''].filter(Boolean).join('；'), ip);

  return json(res, 200, {
    code: 200, msg: expiry.expired ? '账号已到期：可登录兑换卡密或联系开通，开播已暂停' : '操作成功',
    data: {
      token, user: publicUser(fresh || hit.user),
      mustChangePassword: !!(fresh && fresh.pwdMustChange),
      expired: expiry.expired,
      tenant: {
        id: tenant.id, name: tenant.name, plan: tenant.plan,
        trialEndsAt: tenant.trialEndsAt || '', expireAt: tenant.expireAt || '',
        expired: expiry.expired, trialExpired: expiry.trialExpired, serviceExpired: expiry.serviceExpired,
      },
      // 平台账号：登录即下发权限点（子管理员首屏就要知道哪些菜单能用）
      authz: hit.tenantId === PLATFORM_TENANT
        ? platformAuthz({ tenantId: hit.tenantId, userId: hit.user.id, username: hit.user.username, role: hit.user.role })
        : null,
      // 品牌随登录一起下发：前端不再依赖「/api/brand 是否已经回来」决定登录页长相
      brand: brandWithPlatformFlags(req, { tenantId: hit.tenantId }),
      settings: maskSettings(store.loadData(hit.tenantId).settings)
    }
  });
}

const registerThrottle = new Map();   // ip -> { n, resetAt }

async function doRegister(req, res, data) {
  const sys = store.getMeta('system', {});
  if (sys.maintenance) {
    return json(res, 403, { code: 403, msg: '系统维护中：' + (sys.maintenanceNote || '暂停自助注册，请联系平台开通账号') });
  }
  // 平台开关「允许自助注册试用」默认关（人工模式：账号由平台开通）；关时直接拒绝
  if (!selfRegisterOpen()) {
    return json(res, 403, { code: 403, msg: '平台已关闭自助注册，请联系平台开通账号' });
  }
  const ip = ipOf(req);
  const regMax = Math.max(1, Number(process.env.REGISTER_IP_LIMIT) || 8);
  const rth = registerThrottle.get(ip);
  if (rth && rth.n >= regMax && Date.now() < rth.resetAt) {
    return json(res, 429, { code: 429, msg: '同一网络注册过于频繁，请稍后再试' });
  }

  const name = String(data.companyName || '').trim();
  const username = String(data.username || '').trim();
  const password = String(data.password || '');
  if (name.length < 2) throw new Error('请填写企业名称（至少 2 个字）');
  if (!/^[a-zA-Z0-9_]{4,20}$/.test(username)) throw new Error('登录账号需为 4-20 位字母、数字或下划线');
  // 自助注册口令由用户自己定，走租户侧策略（至少 6 位、可用数字；仍挡 123456 这类常见弱口令）
  const chk = pol.analyzePassword(password, { username, brand: name, role: '企业管理员' });
  if (!chk.ok) throw new Error('密码不符合要求：' + pol.explain(chk));
  if (store.usernameTaken(username)) throw new Error('该账号已被占用，请换一个');

  const brand = currentBrand(req, { code: data.brandCode || '' });
  const trialDays = Math.max(1, Number((brand.trial && brand.trial.days) || 14));
  const brandIdToBind = brand && brand.id && brand.id !== 'brand_default' ? brand.id : '';

  const tenant = store.createTenant({ name, plan: '试用', days: trialDays, contact: String(data.phone || ''), brandId: brandIdToBind });
  const admin = makeAdmin(username, password, String(data.contactName || '').trim() || (name + ' 管理员'), '企业管理员');
  admin.pwdChangedAt = now();
  admin.pwdMustChange = false;      // 自己设的口令，不需要再强制改
  const payload = blankTenantData(name, admin, brand);
  payload.settings.contact = String(data.phone || '');
  payload.settings.serviceExpire = new Date(Date.now() + trialDays * 86400000).toISOString().slice(0, 10);
  Object.keys(payload).forEach(k => store.writeColl(tenant.id, k, payload[k]));

  const cur = (rth && Date.now() < rth.resetAt) ? rth : { n: 0, resetAt: Date.now() + 3600 * 1000 };
  cur.n++;
  registerThrottle.set(ip, cur);

  const token = store.createSession({ userId: admin.id, tenantId: tenant.id, ip });
  store.audit({ tenantId: tenant.id, userId: admin.id, username, role: '企业管理员' },
    '认证', '注册开通', name, `试用 ${trialDays} 天 / 品牌 ${brand.code}`, ip);
  return json(res, 200, {
    code: 200, msg: '开通成功',
    data: {
      token,
      user: publicUser(admin),
      tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan, brandId: tenant.brandId || '', trialEndsAt: tenant.trialEndsAt },
      brand: brandWithPlatformFlags(req, { code: data.brandCode || '', brandId: tenant.brandId || '' }),
      trial: brand.trial,
    }
  });
}

/**
 * 预置样例资产汇总：告诉客户「你有几条是自己的、几条是系统给的」。
 * 首页的「开播任务 6」就应该显示 mine；preset 单独挂个「含 N 个示例」。
 */
function presetAssetsSummary() {
  const cols = {
    liveTasks: assetOrigin.splitCount('liveTasks', DB.liveTasks || []),
    products: assetOrigin.splitCount('products', DB.products || []),
    scripts: assetOrigin.splitCount('scripts', DB.scripts || []),
    liveSeats: assetOrigin.splitCount('liveSeats', DB.liveSeats || []),
  };
  return {
    collections: cols,
    presetTotal: Object.keys(cols).reduce((s, k) => s + cols[k].preset, 0),
    hint: '预置样例只在「我的」统计之外展示，可一键清理；清理不影响余额与直播记录。',
  };
}

/**
 * 清理预置样例。默认只清 liveTasks / products / scripts，
 * 直播位（liveSeats）一律不自动删：可能已被绑定或发过时长，动了会破坏对账。
 */
function clearPresetAssets(kinds) {
  const allow = ['liveTasks', 'products', 'scripts'];
  const detail = [];
  const kept = [];
  let removed = 0;
  for (const k of (Array.isArray(kinds) ? kinds : [])) {
    if (!allow.includes(k)) {
      kept.push(k);
      continue;
    }
    const before = (DB[k] || []).length;
    const ids = new Set(assetOrigin.presetIds(k, DB[k] || []));
    if (!ids.size) continue;
    DB[k] = (DB[k] || []).filter((x) => !ids.has(String(x.id || '')));
    const n = before - DB[k].length;
    removed += n;
    detail.push(k + ' 删除 ' + n + ' 条');
  }
  // 预置话术被清掉后，引用它的预置任务也要一起走（否则任务空转）
  if (kinds.includes('scripts')) {
    const taskIds = new Set(assetOrigin.presetIds('liveTasks', DB.liveTasks || []));
    if (taskIds.size) {
      DB.liveTasks = (DB.liveTasks || []).filter((t) => !(taskIds.has(String(t.id || '')) && !(t.stream || []).length));
    }
  }
  saveDB();
  return { removed, detail, kept: Array.from(new Set(kept)), ok: true };
}

function requirePlatform() {
  const ctx = store.context();
  if (!ctx || ctx.tenantId !== PLATFORM_TENANT) { const e = new Error('需要平台管理员权限'); e.status = 403; throw e; }
}

/* ------------------------------------------------------------------ */
/* 子管理员（P1）：平台角色 × 权限点                                     */
/* ------------------------------------------------------------------ */

/** 当前平台账号的权限上下文（角色默认权限 + 该账号的自定义授权） */
function platformActor(ctx) {
  const c = ctx || store.context() || {};
  let extra = [];
  try {
    const u = withTenant(PLATFORM_TENANT, () => (DB.users || []).find((x) => x.id === c.userId));
    extra = u && Array.isArray(u.platformPerms) ? u.platformPerms : [];
  } catch (e) { /* 平台库异常时按角色默认权限 */ }
  return { role: String(c.role || ''), perms: extra, ctx: c };
}

/**
 * 平台权限闸门。平台超管恒通过；子管理员按权限表判断，无权直接 403。
 * 返回 true 表示放行（调用方照常继续），false 表示已写响应。
 */
function requirePerm(res, ctx, perm) {
  if (ctx.tenantId !== PLATFORM_TENANT) {
    json(res, 403, { code: 403, msg: '需要平台管理员权限' });
    return false;
  }
  const actor = platformActor(ctx);
  if (padmin.can(actor.role, perm, { grants: actor.perms })) return true;
  json(res, 403, {
    code: 403,
    msg: '当前平台角色（' + (actor.role || '未知') + '）没有「' + (padmin.PERM_LABELS[perm] || perm) + '」权限，请联系平台超管开通',
    data: { need: perm, role: actor.role },
  });
  return false;
}

/** 子管理员可见的权限清单（前端按它渲染按钮） */
function platformAuthz(ctx) {
  const actor = platformActor(ctx);
  const perms = padmin.ALL_PERMS.filter((p) => padmin.can(actor.role, p, { grants: actor.perms }));
  // 显式给默认值：前端拿到的开关字段永远是布尔/字符串，不会出现 undefined
  const rawSys = store.getMeta('system', {}) || {};
  const system = {
    maintenance: rawSys.maintenance === true,
    maintenanceNote: String(rawSys.maintenanceNote || ''),
    notice: String(rawSys.notice || ''),
  };
  return {
    role: actor.role,
    isOwner: actor.role === padmin.ROLE_OWNER,
    perms,
    system,
    subRoles: Object.keys(padmin.SUB_ROLES).map((k) => ({
      role: k, label: padmin.SUB_ROLES[k].label, desc: padmin.SUB_ROLES[k].desc,
      perms: padmin.SUB_ROLES[k].perms,
    })),
    permLabels: padmin.PERM_LABELS,
  };
}

/** 平台侧建租户：一次事务写完租户行 + 初始数据 + 管理员（支持指定天数与绑定 OEM 品牌） */
function platformCreateTenant(data) {
  const name = String(data.name || '').trim();
  const username = String(data.adminUsername || '').trim();
  const password = String(data.adminPassword || '');
  if (name.length < 2) throw new Error('请填写企业名称');
  if (!/^[a-zA-Z0-9_]{4,20}$/.test(username)) throw new Error('管理员账号需为 4-20 位字母、数字或下划线');
  // 平台代开的初始口令是「平台知道、客户不知道」的口令，客户首登必改；
  // 走租户侧策略（至少 6 位、可用数字），仍挡住 123456 / admin123 这类，否则等于没有门槛。
  const chk = pol.analyzePassword(password, { username, brand: name, role: '企业管理员' });
  if (!chk.ok) throw new Error('初始密码不符合要求：' + pol.explain(chk));
  if (store.usernameTaken(username)) throw new Error('该账号已被占用');

  const plan = data.plan || '标准';
  const brandId = String(data.brandId || '').trim();
  const brand = currentBrand(null, { brandId });
  const daysNum = Number(data.days);
  const effectiveDays = Number.isFinite(daysNum) && daysNum > 0 ? daysNum : (plan === '试用' ? Number((brand.trial && brand.trial.days) || 14) : 0);
  const trialEndsAt = (plan === '试用' && effectiveDays > 0) ? new Date(Date.now() + effectiveDays * 86400000).toISOString() : '';
  const expireAt = data.expireAt || ((plan !== '试用' && effectiveDays > 0) ? new Date(Date.now() + effectiveDays * 86400000).toISOString().slice(0, 10) : '');

  const tenant = 't_' + uid();
  store.ensureTenant({ id: tenant, name, plan, status: '正常', trialEndsAt, expireAt, brandId });
  const admin = makeAdmin(username, password, data.adminName || (name + ' 管理员'), '企业管理员');
  const payload = blankTenantData(name, admin, brand);
  if (expireAt || trialEndsAt) {
    payload.settings.serviceExpire = (expireAt || trialEndsAt).slice(0, 10);
  }

  if (data.demo) {
    const demo = seed();
    demo.users = [admin];
    demo.settings.platformName = name;
    Object.keys(demo).forEach(k => store.writeColl(tenant, k, demo[k]));
  } else {
    Object.keys(payload).forEach(k => store.writeColl(tenant, k, payload[k]));
  }
  return { tenant: store.getTenant(tenant), admin };
}

/* 误直连后端端口（最常见是 http://127.0.0.1:8789）时，给浏览器一张能点的跳转页，
   而不是甩一段 JSON —— 这才是「请通过 HTTPS 入口访问」真正该有的样子。 */
function gatePage403(entry, host) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>请通过 HTTPS 入口访问</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    background:#0f1420;color:#e8edf7;font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .card{width:min(560px,92vw);background:#161d2c;border:1px solid #26324a;border-radius:16px;
    padding:32px 34px;box-shadow:0 18px 50px rgba(0,0,0,.45)}
  .tag{display:inline-block;font-size:12px;letter-spacing:.08em;color:#7ea6ff;background:#1b2740;
    border:1px solid #2b3d63;border-radius:999px;padding:4px 12px;margin-bottom:16px}
  h1{margin:0 0 8px;font-size:21px;font-weight:600}
  p{margin:8px 0;color:#a9b6cd}
  code{background:#0e1524;border:1px solid #26324a;border-radius:6px;padding:2px 7px;
    font-family:ui-monospace,Consolas,monospace;color:#cfe0ff}
  a.btn{display:inline-block;margin-top:20px;background:#3b6dff;color:#fff;text-decoration:none;
    padding:11px 22px;border-radius:10px;font-weight:600}
  a.btn:hover{background:#2f5ee6}
  .foot{margin-top:22px;padding-top:16px;border-top:1px solid #24314a;font-size:13px;color:#7b879c}
</style></head><body><div class="card">
<div class="tag">403 · 入口校验</div>
<h1>请通过 HTTPS 入口访问</h1>
<p>你现在打开的是后端内部端口 <code>${esc(host)}</code>，它只接受反向代理转发，直连会被密钥校验拦下。</p>
<p>正确入口：<code>${esc(entry)}</code></p>
<a class="btn" href="${esc(entry)}">前往 HTTPS 入口</a>
<div class="foot">自签证书会提示「不安全」，点「高级 → 继续前往」即可。<br>
对外提供服务请用 <code>node scripts/start-all.js</code> 启动。</div>
</div></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  /* 请求落盘日志：只记方法/路径/状态/耗时（不记 query 与请求体，防令牌进日志） */
  const reqStart = Date.now();
  res.on('finish', () => {
    if (!p.startsWith('/api/')) return;
    const line = req.method + ' ' + p + ' ' + res.statusCode + ' ' + (Date.now() - reqStart) + 'ms';
    if (res.statusCode >= 500) fileLog.error('http', line);
    else fileLog.info('http', line);
  });

  if (req.method === 'OPTIONS') {
    if (p === '/api/barrage/ingest') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      return res.end();
    }
    return json(res, 204, {});
  }

  /* -------- 健康检查：公开、无敏感信息，供反代/负载均衡/监控探活 -------- */
  if (p === '/api/health') {
    let s = { tenants: 0, docs: 0 };
    try { s = store.stats(); } catch (e) { /* 启动瞬间可能还没就绪 */ }
    return json(res, 200, {
      code: 200,
      data: {
        ok: true, version: PRODUCT_VERSION, uptime: Math.round(process.uptime()),
        db: { tenants: s.tenants, docs: s.docs },
        proxySecret: !!PROXY_SECRET, ts: now()
      }
    });
  }

  /* -------- 反代密钥：启用后只接受带正确 X-Proxy-Secret 的请求 -------- */
  /* 目的：即使 8789 端口被公网扫到，也无法绕过 HTTPS 直接调接口。      */
  if (PROXY_SECRET && req.headers['x-proxy-secret'] !== PROXY_SECRET) {
    /* 给浏览器（Accept: text/html）一张可点击的跳转页，API 调用仍返回 JSON */
    const accept = String(req.headers.accept || '');
    const httpsPort = String(process.env.HTTPS_PORT || '');
    const bareHost = String(req.headers.host || '').replace(/:\d+$/, '') || '127.0.0.1';
    const entry = 'https://' + bareHost + (httpsPort && httpsPort !== '443' ? ':' + httpsPort : '') + '/';
    if (/text\/html/i.test(accept) && (req.method === 'GET' || req.method === 'HEAD')) {
      const html = gatePage403(entry, req.headers.host || bareHost);
      res.writeHead(403, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(html)
      });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    return json(res, 403, { code: 403, msg: '请通过 HTTPS 入口访问', entry });
  }

  /* -------- 静态资源 -------- */
  if (!p.startsWith('/api/')) {
    const file = p === '/' ? '/index.html' : ((p === '/app' || p === '/app/' || p === '/h5' || p === '/h5/') ? '/app.html' : ((p === '/download' || p === '/download/') ? '/download.html' : p));
    const fp = path.join(PUBLIC, path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
    if (!fp.startsWith(PUBLIC)) { res.writeHead(403); return res.end('Forbidden'); }
    return fs.readFile(fp, (err, buf) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 Not Found'); }
      const ext = path.extname(fp);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ['.html', '.js', '.css'].includes(ext) ? 'no-cache' : 'public, max-age=3600'
      });
      res.end(buf);
    });
  }

  let data = {};
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const maxBytes = p === '/api/live/fragments/upload' ? 50e6 : 10e6;
      data = await body(req, maxBytes);
    }

    /* -------- 公开接口 -------- */
    if (p === '/api/login' && req.method === 'POST') return await doLogin(req, res, data);
    if (p === '/api/register' && req.method === 'POST') return await doRegister(req, res, data);

    // 公开白标品牌 & 客户端下载包（登录页/落地页/打包脚本直接拉取，不含敏感密钥）
    if (p === '/api/brand' && req.method === 'GET' && !req.headers.authorization) {
      // 登录页据此决定是否展示「免费开通」入口（平台开关关 或 维护中 都隐藏）
      const data = brandWithPlatformFlags(req, { code: u.searchParams.get('brand') || '' });
      data.allowSelfRegister = data.allowSelfRegister && !data.maintenance;
      return json(res, 200, { code: 200, data });
    }
    if (p === '/api/client/downloads' && req.method === 'GET') {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      const manifest = clientPackager.buildClientManifest({ baseUrl: publicBaseUrl(req), brand: br, rootDir: ROOT });
      return json(res, 200, { code: 200, data: manifest });
    }
    // APP 升级检查（公开，壳启动与 H5 热更新拉取；未发布 APK 时 enabled:false，壳不弹 APK 提示）
    if (p === '/api/app/version' && req.method === 'GET') {
      return json(res, 200, { code: 200, data: buildPublicAppVersion(req) });
    }
    // 用户协议 / 隐私政策修改日期（公开，设置页展示；正文在 H5 渲染）
    if (p === '/api/legal' && req.method === 'GET') {
      return json(res, 200, { code: 200, data: legalDocs.publicLegalDocs() });
    }
    // APP 自动发布（CI 专用：GitHub Actions 构建后带 X-Publish-Token 调用，写入同一份版本配置）。
    // 令牌走环境变量 ZX_APP_PUBLISH_TOKEN；未配置时接口禁用（503），绝不无鉴权开放。
    if (p === '/api/app/publish' && req.method === 'POST') {
      const expected = String(process.env.ZX_APP_PUBLISH_TOKEN || '');
      if (!expected) return json(res, 503, { code: 503, msg: '发布接口未启用（服务端未配置 ZX_APP_PUBLISH_TOKEN）' });
      const givenBuf = Buffer.from(String(req.headers['x-publish-token'] || ''));
      const expectedBuf = Buffer.from(expected);
      if (givenBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(givenBuf, expectedBuf)) {
        return json(res, 401, { code: 401, msg: '发布令牌无效' });
      }
      const v = appVersionLib.validateAppVersionPatch(appVersionLib.mapPublishBody(data));
      if (!v.ok) return json(res, 400, { code: 400, msg: v.msg });
      if (!(v.patch.appVersionCode > 0)) return json(res, 400, { code: 400, msg: 'versionCode 必须为大于 0 的整数' });
      const cur = appVersionLib.normalizeAppVersionConfig(getAppVersionSettings());
      const nextMin = v.patch.appMinSupportedVersionCode != null ? v.patch.appMinSupportedVersionCode : cur.minSupportedVersionCode;
      if (nextMin > v.patch.appVersionCode) return json(res, 400, { code: 400, msg: '最低支持版本不能高于最新版本号' });
      if ((('appWebVersion' in v.patch) && v.patch.appWebVersion !== cur.webVersion) ||
          (('appWebChangelog' in v.patch) && v.patch.appWebChangelog !== cur.webChangelog)) {
        v.patch.appWebUpdatedAt = now();
      }
      const out = withTenant(PLATFORM_TENANT, () => {
        const r = mergeSettings(v.patch);
        saveDB();
        return r;
      });
      const ip = String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '');
      store.audit({ tenantId: PLATFORM_TENANT, userId: 'ci', username: 'CI自动发布', role: '系统' }, '平台', 'APP版本发布(CI)', 'v' + (v.patch.appVersionName || cur.versionName || '') + ' (' + v.patch.appVersionCode + ')', mergeSummary(out).slice(0, 200), ip);
      return json(res, 200, { code: 200, msg: 'APP 版本已发布', data: buildPublicAppVersion(req) });
    }
    if (p === '/api/client/android-config.kt' && req.method === 'GET') {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      const bodyKt = clientPackager.renderAndroidShellConfig({ baseUrl: publicBaseUrl(req), brand: br });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="ShellConfig.kt"' });
      return res.end(bodyKt);
    }
    if (p === '/api/client/ios-config.swift' && req.method === 'GET') {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      const bodySw = clientPackager.renderIosShellConfig({ baseUrl: publicBaseUrl(req), brand: br });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="ShellConfig.swift"' });
      return res.end(bodySw);
    }
    if (p === '/api/client/vb-cable-helper.ps1' && req.method === 'GET') {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      const bodyPs = clientPackager.renderVbCableScript({ baseUrl: publicBaseUrl(req), brand: br });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="Setup-VirtualMic.ps1"' });
      return res.end('\uFEFF' + bodyPs);
    }

    // 支付平台异步回调：无需 Bearer Token，必须通过 RSA2 / HMAC-SHA256 验签与金额强校验
    if (p === '/api/pay/callback' && req.method === 'POST') {
      const payCfg = getPlatformPaySettings();
      const v = payLib.verifyCallback({ headers: req.headers, body: data, config: payCfg });
      if (!v.ok) return json(res, 403, { code: 403, msg: v.reason || '支付回调验签失败' });
      const found = findOrderGlobally(v.orderNo);
      if (!found) return json(res, 404, { code: 404, msg: '订单不存在：' + v.orderNo });
      const checkOrder = withTenant(found.tenantId, () => (DB.orders || []).find((o) => o.orderNo === v.orderNo || o.id === v.orderNo));
      if (!checkOrder) return json(res, 404, { code: 404, msg: '订单不存在' });
      if (v.channel !== checkOrder.channel) return json(res, 400, { code: 400, msg: '回调渠道与订单渠道不一致' });
      if (Number(v.amountCents) !== Number(checkOrder.amountCents)) {
        return json(res, 400, { code: 400, msg: `回调金额校验失败：预期 ${checkOrder.amountCents} 分，实收 ${v.amountCents} 分` });
      }
      const settled = settleOrderInTenant(found.tenantId, v.orderNo, v.tradeNo, v.channel);
      return json(res, 200, { code: 200, msg: settled.alreadyPaid ? '订单已核销（幂等跳过）' : '订单核销成功', data: settled });
    }

    // 浏览器弹幕伴侣脚本 & 本地桥接器：预签名上报接口（支持跨域 CORS）
    if (p === '/api/barrage/ingest' && req.method === 'POST') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      const authTok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const authSess = authTok ? store.getSession(authTok) : null;
      const verified = verifyBarrageToken(data.collectorToken || u.searchParams.get('token') || '');
      let tenantId = '';
      let taskId = String(data.taskId || '');
      if (verified) {
        if (taskId && verified.taskId !== taskId) {
          return json(res, 403, { code: 403, msg: '采集令牌与任务不匹配' });
        }
        tenantId = verified.tenantId;
        taskId = verified.taskId;
      } else if (authSess && taskId) {
        tenantId = authSess.impersonate || authSess.tenantId;
      } else {
        return json(res, 401, { code: 401, msg: '缺少有效采集令牌或登录态' });
      }
      const events = Array.isArray(data.events) ? data.events : (data.event ? [data.event] : []);
      const out = await barrageHub.ingestEvents({
        tenantId, taskId, platform: data.platform || 'douyin', events,
      });
      return json(res, 200, { code: 200, data: out });
    }

    if ((p === '/api/barrage/companion.user.js' || p === '/api/barrage/extension.zip') && req.method === 'GET') {
      const qTok = u.searchParams.get('token') || '';
      const qTask = u.searchParams.get('taskId') || '';
      const authTok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const authSess = authTok ? store.getSession(authTok) : null;
      const verified = verifyBarrageToken(qTok);
      let taskId = qTask;
      let tenantId = '';
      if (verified) {
        tenantId = verified.tenantId;
        taskId = verified.taskId;
      } else if (authSess && taskId) {
        tenantId = authSess.impersonate || authSess.tenantId;
      } else {
        return json(res, 401, { code: 401, msg: '无效的伴侣脚本签名' });
      }
      const cTok = barrageToken(tenantId, taskId);
      const br = currentBrand(req, { tenantId, code: u.searchParams.get('brand') || '' });
      const safeId = String(taskId || 'live').replace(/[^a-zA-Z0-9_-]/g, '') || 'live';
      const opt = {
        ingestUrl: publicBaseUrl(req) + '/api/barrage/ingest',
        collectorToken: cTok,
        taskId,
        brandName: (br && br.name) || '智讯云播',
      };
      if (p === '/api/barrage/extension.zip') {
        const zipBuf = barrageCol.buildChromeExtensionZip(opt);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBuf.length),
          'Content-Disposition': `attachment; filename="barrage-extension-${safeId}.zip"`,
        });
        return res.end(zipBuf);
      }
      const script = barrageCol.renderCompanionScript(opt);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Disposition': `attachment; filename="barrage-companion-${safeId}.user.js"`,
      });
      return res.end(script);
    }

    // HMAC 签名直出音频：服务商拉音色样本 + 浏览器 <audio> 标签播放 TTS/碎音频都走这里
    if (req.method === 'GET' && u.searchParams.get('sig')) {
      const sig = u.searchParams.get('sig');
      const sM = p.match(/^\/api\/voice\/sample\/(.+)$/);
      if (sM && sig === sampleSig(decodeURIComponent(sM[1]))) {
        const f0 = path.basename(decodeURIComponent(sM[1]));
        const fp0 = path.join(voiceClone.sampleDir(DATA_DIR), f0);
        if (!fp0.startsWith(voiceClone.sampleDir(DATA_DIR)) || !fs.existsSync(fp0)) return json(res, 404, { code: 404, msg: '样本不存在' });
        return serveAudioFile(req, res, fp0, 'private, max-age=600');
      }
      const aM = p.match(/^\/api\/live\/audio\/(.+)$/);
      if (aM && sig === sampleSig(decodeURIComponent(aM[1]))) {
        const f1 = path.basename(decodeURIComponent(aM[1]));
        const fp1 = path.join(TTS_CACHE_DIR, f1);
        if (!fp1.startsWith(TTS_CACHE_DIR) || !fs.existsSync(fp1)) return json(res, 404, { code: 404, msg: '音频不存在' });
        return serveAudioFile(req, res, fp1, 'public, max-age=3600');
      }
      const fM = p.match(/^\/api\/live\/fragments\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (fM) {
        const tid0 = path.basename(decodeURIComponent(fM[1]));
        const pid0 = path.basename(decodeURIComponent(fM[2]));
        const fn0 = path.basename(decodeURIComponent(fM[3]));
        if (sig === sampleSig('frag|' + tid0 + '|' + pid0 + '|' + fn0)) {
          const baseDir = audioFrag.fragmentDir(DATA_DIR);
          const fp2 = path.join(baseDir, tid0, pid0, fn0);
          if (!fp2.startsWith(baseDir) || !fs.existsSync(fp2)) return json(res, 404, { code: 404, msg: '碎音频片段不存在' });
          return serveAudioFile(req, res, fp2, 'private, max-age=3600');
        }
      }
    }

    // 抖音回调：浏览器跳转不带 header，靠 state 定位租户
    if (p === '/api/douyin/callback' && req.method === 'GET') {
      const code = u.searchParams.get('code') || '';
      const state = u.searchParams.get('state') || '';
      const saved = dyStates.get(state) || {};
      const tenantId = saved.tenantId || PLATFORM_TENANT;
      let ok = false, message = '';
      try {
        const acc = await withTenant(tenantId, () => dyHandleCallback(code, state));
        ok = true; message = '授权成功：' + acc.nickname;
      } catch (e) { message = e.message || '授权失败'; }
      // H5 发起的授权：整页跳转回 /app 并带结果参数（移动端无 opener，弹窗回传不可用）
      if (saved.source === 'h5') {
        const back = '/app?dyAuth=1&dyOk=' + (ok ? '1' : '0') + '&dyMsg=' + encodeURIComponent(String(message).slice(0, 120));
        res.writeHead(302, { Location: back }); return res.end();
      }
      const html = '<!doctype html><meta charset="utf-8"><title>抖音授权结果</title>' +
        '<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f5f7fb;color:#182337}' +
        '.box{background:#fff;border:1px solid #e4e9f3;border-radius:16px;padding:36px 42px;box-shadow:0 12px 34px rgba(30,50,100,.1);text-align:center;max-width:420px}' +
        'b{font-size:19px}.m{color:#66748d;font-size:13px;margin-top:10px}</style>' +
        '<div class="box"><b>' + (ok ? '授权已完成' : '授权未完成') + '</b><div class="m">' + String(message).replace(/</g, '&lt;') + '</div><div class="m">窗口将自动关闭…</div></div>' +
        '<script>if(window.opener){window.opener.postMessage({type:"douyin-auth-done",ok:' + (ok ? 'true' : 'false') + ',message:' + JSON.stringify(message) + '},"*");}setTimeout(function(){window.close();},1200);<\/script>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html);
    }

    /* -------- 需要登录 -------- */
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const sess = token ? store.getSession(token) : null;
    if (!sess) return json(res, 401, { code: 401, msg: '登录已失效，请重新登录' });

    const me = withTenant(sess.tenantId, () => (DB.users || []).find(x => x.id === sess.userId));
    const ctx = {
      tenantId: sess.tenantId, dataTenant: sess.impersonate || sess.tenantId,
      userId: sess.userId, username: me ? me.username : '未知', role: me ? me.role : '只读',
      impersonate: !!sess.impersonate, ip: ipOf(req), token
    };

    return await store.runAs(ctx, async () => {
      try {
        /**
         * 强制改密闸门：用初始口令登录成功后，除了「读自己信息 / 改密 / 退出」，
         * 其它接口一律 4031。放在所有路由之前，避免漏掉某个新接口就绕过去了。
         */
        if (me && me.pwdMustChange) {
          const allow = new Set([
            '/api/me', '/api/logout', '/api/action/changeOwnPassword', '/api/change-password'
          ]);
          if (!allow.has(p)) {
            return json(res, 403, {
              code: 4031, msg: '当前使用的是初始口令，请先设置新密码后再使用系统',
              data: { mustChangePassword: true }
            });
          }
        }

        if (p === '/api/logout' && req.method === 'POST') { store.deleteSession(token); return json(res, 200, { code: 200, msg: '已退出' }); }
        if (p === '/api/me') return json(res, 200, { code: 200, data: clientMeta(req) });
        if (p === '/api/brand' && req.method === 'GET') {
          // 与未登录分支同一口径：登录态刷新页面时也要拿到 allowSelfRegister
          return json(res, 200, { code: 200, data: brandWithPlatformFlags(req, { tenantId: ctx.dataTenant, code: u.searchParams.get('brand') || '' }) });
        }

        /* -------- 改密（强制改密时唯一放行的写接口） -------- */
        if ((p === '/api/change-password' || p === '/api/security/change-password') && req.method === 'POST') {
          const out = await handleAction('changeOwnPassword', data);
          store.audit(ctx, '认证', '修改密码', ctx.username, '强度：' + (out.level || ''), ctx.ip);
          return json(res, 200, { code: 200, msg: out.msg || '密码已更新', data: out });
        }
        if (p === '/api/security/policy' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: {
            minLength: pol.isPlatformAdminRole(ctx.role) ? pol.POLICY.adminMinLength : pol.POLICY.minLength,
            maxLength: pol.POLICY.maxLength,
            minClasses: pol.isPlatformAdminRole(ctx.role) ? pol.POLICY.adminMinClasses : pol.POLICY.minClasses,
            passwordMaxAgeDays: pol.POLICY.passwordMaxAgeDays,
            accountFailLimit: pol.POLICY.accountFailLimit,
            accountLockMinutes: Math.round(pol.POLICY.accountLockMs / 60000),
            sessionIdleDays: Math.round(pol.POLICY.sessionIdleMs / 86400000),
            sessionMaxDays: Math.round(pol.POLICY.sessionMaxMs / 86400000),
            mustChangePassword: !!(me && me.pwdMustChange)
          } });
        }

        /* -------- 余额明细（对账下钻）--------
         * 首页「可用直播时长余额 205.1 小时」必须能点开看构成，否则客户无法自证。
         * type 不传 = 返回全部 5 类余额摘要；传了 = 该类型的分页明细。
         */
        if (p === '/api/ledgers' && req.method === 'GET') {
          const type = String(u.searchParams.get('type') || '').trim();
          const ledgers = DB.ledgers || [];
          const range = {
            from: String(u.searchParams.get('from') || ''),
            to: String(u.searchParams.get('to') || ''),
          };
          if (!type) {
            const all = balDetail.balanceDetailAll(ledgers, { from: range.from, to: range.to, recent: 3 });
            return json(res, 200, { code: 200, data: {
              balances: insights.balanceMap(ledgers),
              types: balDetail.TYPES.map((t) => Object.assign({ type: t }, all[t])),
              range,
            } });
          }
          if (!balDetail.TYPES.includes(type)) {
            return json(res, 400, { code: 400, msg: '不支持的余额类型：' + type + '（可选：' + balDetail.TYPES.join(' / ') + '）' });
          }
          const d = balDetail.balanceDetail(ledgers, type, {
            from: range.from, to: range.to,
            limit: u.searchParams.get('limit') || 50,
            offset: u.searchParams.get('offset') || 0,
          });
          return json(res, 200, { code: 200, data: d });
        }

        /* -------- v2.6 P1-4 卡密兑换记录：时间 / +算力 / 兑换前后余额 --------
         * 只取卡密兑换（reason 以「卡密兑换」开头，bizType 兑换）；位卡核销
         * （reason「位卡兑换」）不在此列。余额前后取落账时存的字段，不重算，
         * 老记录没有该字段时返回 null，前端如实显示「—」不编造。 */
        if (p === '/api/cards/redeem-records' && req.method === 'GET') {
          const all = (DB.ledgers || []).filter((l) => l && l.bizType === '兑换' && String(l.reason || '').startsWith('卡密兑换'));
          const sorted = all.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          const limit = Math.max(1, Math.min(Number(u.searchParams.get('limit')) || 20, 100));
          const offset = Math.max(0, Number(u.searchParams.get('offset')) || 0);
          const page = sorted.slice(offset, offset + limit).map((l) => ({
            id: l.id || '',
            at: l.createdAt || '',
            cardCode: l.cardCode || '',
            product: l.type || '',
            amount: Number(l.amount) || 0,
            unit: l.unit || '',
            seatName: l.seatName || '',
            balanceBefore: l.balanceBefore != null ? Number(l.balanceBefore) : null,
            balanceAfter: l.balanceAfter != null ? Number(l.balanceAfter) : null,
            reason: l.reason || '',
          }));
          return json(res, 200, {
            code: 200,
            data: { items: page, total: sorted.length, limit, offset, hasMore: offset + page.length < sorted.length },
          });
        }

        /* -------- 预置样例资产：统计 / 一键清理 -------- */
        if (p === '/api/presets' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: presetAssetsSummary() });
        }
        if (p === '/api/presets/clear' && req.method === 'POST') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可清理预置样例' });
          const kinds = Array.isArray(data.kinds) && data.kinds.length ? data.kinds : ['liveTasks', 'products', 'scripts'];
          const out = clearPresetAssets(kinds);
          store.audit(ctx, '系统', '清理预置样例资产', out.removed + ' 条', out.detail.join('；'), ctx.ip);
          return json(res, 200, {
            code: 200,
            msg: '已清理 ' + out.removed + ' 条预置样例' + (out.kept.length ? ('（保留 ' + out.kept.join('、') + '）') : ''),
            data: out,
          });
        }

        /* -------- 对账报表 -------- */
        if (p === '/api/billing/statement' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: statementFor(u.searchParams.get('from'), u.searchParams.get('to')) });
        }
        if (p === '/api/billing/export.csv' && req.method === 'GET') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可导出对账单' });
          const st = statementFor(u.searchParams.get('from'), u.searchParams.get('to'));
          const csv = billing.toCSV(st);
          const fname = '对账单_' + st.range.from + '_' + st.range.to + '.csv';
          store.audit(ctx, '对账', '导出对账单', st.range.from + '~' + st.range.to, st.summary.sessions + ' 场', ctx.ip);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent(fname) + '"',
            'Cache-Control': 'no-store'
          });
          return res.end(csv);
        }

        /* -------- 上线体检：证书 / 加密 / 备份 / 弱口令 -------- */
        if (p === '/api/ops/status' && req.method === 'GET') {
          if (!isAdmin(ctx.role) && ctx.tenantId !== PLATFORM_TENANT) return json(res, 403, { code: 403, msg: '仅管理员可查看' });
          return json(res, 200, { code: 200, data: opsStatus() });
        }
        if (p === '/api/ops/cert' && req.method === 'GET') {
          if (!isAdmin(ctx.role) && ctx.tenantId !== PLATFORM_TENANT) return json(res, 403, { code: 403, msg: '仅管理员可查看' });
          const c = certReport();
          return json(res, 200, { code: 200, data: c });
        }

        if (p === '/api/bootstrap') {
          const safe = JSON.parse(JSON.stringify(DB));
          // 历史租户库里可能还留着已下线模块的数据，一并不下发
          for (const k of OFFLINE_COLLS) delete safe[k];
          safe.settings = maskSettings(safe.settings);
          // 算力明细：给历史记录补齐变更类型（按事由推断，不回写库）
          ledgerTypes.annotate(safe.ledgers);
          // 实名认证：证件号/手机号只下发脱敏视图
          if (safe.realNameAuth) safe.realNameAuth = realname.publicView(safe.realNameAuth);
          (safe.socialAccounts || []).forEach(a => { if (a.accessToken) a.accessToken = '******'; if (a.refreshToken) a.refreshToken = '******'; });
          (safe.users || []).forEach(x => { delete x.password; });
          safe.__ctx = clientMeta(req);
          // 归属统计：前端首页「开播任务」只算自建，预置样例单独标注（口径见 lib/asset-origin.js）
          safe.__ctx.assetCounts = {
            liveTasks: assetOrigin.splitCount('liveTasks', safe.liveTasks || []),
            products: assetOrigin.splitCount('products', safe.products || []),
            scripts: assetOrigin.splitCount('scripts', safe.scripts || []),
            liveSeats: assetOrigin.splitCount('liveSeats', safe.liveSeats || []),
          };
          // 每条记录带上 origin，前端直接按字段渲染「示例」徽章，不再自己猜名字
          safe.liveTasks = assetOrigin.tagCollection('liveTasks', safe.liveTasks || []);
          safe.liveSeats = assetOrigin.tagCollection('liveSeats', safe.liveSeats || []);
          safe.products = assetOrigin.tagCollection('products', safe.products || []);
          safe.scripts = assetOrigin.tagCollection('scripts', safe.scripts || []);
          // 平台公告：全局表按人群过滤，不占租户 notices（租户自己的通知仍走 notices）
          try { safe.announcements = store.announcementsFor(store.getTenant(ctx.dataTenant) || {}); }
          catch (e) { safe.announcements = []; }
          return json(res, 200, { code: 200, data: safe });
        }

        if (p === '/api/saveSettings' && req.method === 'POST') {
          const patch = Object.assign({}, data);
          // 前端读回来是 ******：用户没重填就等于"不改"，不能把掩码写进库
          if (patch.douyinClientSecret === '******') delete patch.douyinClientSecret;
          if (patch.aiApiKey === '******') delete patch.aiApiKey;
          if (patch.ttsApiKey === '******') delete patch.ttsApiKey;
          if (patch.payPrivateKey === '******') delete patch.payPrivateKey;
          if (patch.payWebhookSecret === '******') delete patch.payWebhookSecret;
          if (patch.barrageSignApiKey === '******') delete patch.barrageSignApiKey;
          if (patch.barrageBiliCookie === '******') delete patch.barrageBiliCookie;
          if (patch.smtpPassword === '******') delete patch.smtpPassword;
          if (patch.webhookSecret === '******') delete patch.webhookSecret;
          const r = mergeSettings(patch); saveDB();
          store.audit(ctx, '系统', '修改配置', '', mergeSummary(r).slice(0, 300) || Object.keys(data).join(','), ctx.ip);
          return json(res, 200, { code: 200, data: maskSettings(DB.settings), ignored: r.ignored });
        }

        /* -------- 商业化套餐 / 在线订单 / 支付配置 -------- */
                if (p === '/api/platform/package-catalog' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'tenant.read')) return;
          const tid = String(u.searchParams.get('tenantId') || '').trim();
          if (!tid || tid === PLATFORM_TENANT || !store.getTenant(tid)) return json(res, 404, { code: 404, msg: '企业不存在' });
          const brand = currentBrand(null, { tenantId: tid });
          return json(res, 200, { code: 200, data: {
            tenantId: tid, brand: { name: brand.name, code: brand.code },
            packages: (brand.packages || brandLib.DEFAULT_PACKAGES).map(pkg => ({
              id: pkg.id, name: pkg.name, priceYuan: pkg.priceYuan,
              liveHours: pkg.liveHours, ttsChars: pkg.ttsChars, compute: pkg.compute,
              days: pkg.days, plan: pkg.plan, purchasable: pricing.saleSafety(pkg).ok,
            })),
          } });
        }
if (p === '/api/pay/packages' && req.method === 'GET') {
          const br = currentBrand(req, { tenantId: ctx.dataTenant });
          const payCfg = getPlatformPaySettings();
          const payInfo = payLib.describePay(payCfg);
          return json(res, 200, { code: 200, data: {
            brand: brandLib.publicBrandView(br),
            packages: (br.packages || brandLib.DEFAULT_PACKAGES).map(pkg => Object.assign({}, pkg, { purchasable: pricing.saleSafety(pkg).ok })),
            pay: payInfo,
            orders: (DB.orders || []).slice(0, 50),
          } });
        }
        if (p === '/api/pay/orders' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: { items: (DB.orders || []).slice(0, 100) } });
        }
        if (p === '/api/pay/orders' && req.method === 'POST') {
          const br = currentBrand(req, { tenantId: ctx.dataTenant });
          const pkgId = String(data.packageId || '').trim();
          const pkg = (br.packages || brandLib.DEFAULT_PACKAGES).find((x) => x.id === pkgId);
          if (!pkg) return json(res, 400, { code: 400, msg: '所选套餐不存在' });
          if (!pricing.saleSafety(pkg).ok) return json(res, 409, { code: 409, msg: '该套餐暂不可购买：价格与额度需平台重新审核' });
          const payCfg = getPlatformPaySettings();
          const payInfo = payLib.describePay(payCfg);
          const channel = payInfo.provider; // 商户不能自行指定回调通道
          const order = payLib.createOrder({
            tenantId: ctx.dataTenant,
            userId: ctx.userId,
            username: ctx.username,
            pkg,
            channel,
            brandCode: br.code,
            baseUrl: publicBaseUrl(req),
            notifyUrl: payCfg.payNotifyUrl || '',
          });
          if (!Array.isArray(DB.orders)) DB.orders = [];
          DB.orders.unshift(order);
          saveDB();
          store.audit(ctx, '财务', '购买下单', order.orderNo, `${order.title} ¥${order.amountYuan} (${channel})`, ctx.ip);
          return json(res, 200, { code: 200, msg: '订单已创建', data: { order, pay: payInfo } });
        }
        if (p === '/api/pay/mock/confirm' && req.method === 'POST') {
          const payCfg = getPlatformPaySettings();
          // 沙箱模拟核销默认禁止：只有平台管理员在 OEM 页显式开启「允许沙箱演示核销」才放行，
          // 否则租户点「模拟付款」即可自助入账、绕过人工收款模式。
          if (payCfg.payMockEnabled !== true) {
            const realPay = payLib.payConfigured(payCfg);
            return json(res, 403, { code: 403, msg: realPay ? '平台已启用真实支付通道，禁止模拟付款确认' : '平台未开启沙箱演示核销，模拟付款不可用，请联系平台管理员线下收款后手动入账' });
          }
          const orderNo = String(data.orderNo || data.id || '').trim();
          if (!orderNo) return json(res, 400, { code: 400, msg: '缺少 orderNo' });
          const settled = settleOrderInTenant(ctx.dataTenant, orderNo, 'MOCK_' + uid().toUpperCase(), 'mock');
          return json(res, 200, { code: 200, msg: settled.alreadyPaid ? '订单已核销' : '演示支付成功，已实时入账', data: settled });
        }
        if (p === '/api/pay/config' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'settings.pay')) return;
          // 平台支付配置同 hosted-keys：强制平台上下文，避免 impersonate 时读错租户
          const s = withTenant(PLATFORM_TENANT, () => JSON.parse(JSON.stringify(DB.settings || {})));
          return json(res, 200, { code: 200, data: Object.assign(payLib.describePay(s), {
            payProvider: s.payProvider || 'mock',
            payAppId: s.payAppId || '',
            payPublicKey: s.payPublicKey || '',
            payPrivateKey: s.payPrivateKey ? '******' : '',
            payWebhookSecret: s.payWebhookSecret ? '******' : '',
            payNotifyUrl: s.payNotifyUrl || '',
            payMockEnabled: s.payMockEnabled === true,
          }) });
        }
        if (p === '/api/pay/config' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'settings.pay')) return;
          const patch = {};
          ['payProvider', 'payAppId', 'payPublicKey', 'payPrivateKey', 'payWebhookSecret', 'payNotifyUrl', 'payMockEnabled']
            .forEach((k) => { if (k in data) patch[k] = data[k]; });
          if (patch.payPrivateKey === '******') delete patch.payPrivateKey;
          if (patch.payWebhookSecret === '******') delete patch.payWebhookSecret;
          const out = withTenant(PLATFORM_TENANT, () => {
            const prevPayMockEnabled = (DB.settings || {}).payMockEnabled === true;
            const r = mergeSettings(patch); saveDB();
            return { r, prevPayMockEnabled, desc: payLib.describePay(DB.settings) };
          });
          store.audit(ctx, '平台', '支付配置', patch.payProvider || '', mergeSummary(out.r).slice(0, 200), ctx.ip);
          if ('payMockEnabled' in patch && (patch.payMockEnabled === true) !== out.prevPayMockEnabled) {
            store.audit(ctx, '平台', '沙箱模拟核销开关', patch.payMockEnabled === true ? '开' : '关', '允许沙箱演示核销由' + (out.prevPayMockEnabled ? '开' : '关') + '改为' + (patch.payMockEnabled === true ? '开' : '关') + '（开=租户可模拟付款自助入账，仅测试阶段）', ctx.ip);
          }
          return json(res, 200, { code: 200, msg: '支付配置已保存', data: out.desc });
        }

        /* -------- AI 配置 -------- */
        if (p === '/api/ai/config' && req.method === 'GET') {
          const s = DB.settings || {};
          return json(res, 200, { code: 200, data: {
            aiProvider: s.aiProvider || 'local', aiBaseUrl: s.aiBaseUrl || '', aiModel: s.aiModel || '',
            aiApiKey: s.aiApiKey ? '******' : '', configured: ai.configured()
          } });
        }
        if (p === '/api/ai/config' && req.method === 'POST') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可修改 AI 配置' });
          const patch = Object.assign({}, data);
          if (patch.aiApiKey === '******') delete patch.aiApiKey;
          const r = mergeSettings(patch); saveDB();
          store.audit(ctx, '系统', 'AI配置', patch.aiModel || '', mergeSummary(r).slice(0, 300), ctx.ip);
          return json(res, 200, { code: 200, msg: 'AI 配置已保存', data: { configured: ai.configured() }, ignored: r.ignored });
        }
        if (p === '/api/ai/test' && req.method === 'POST') return json(res, 200, { code: 200, data: await ai.test() });
        if (p === '/api/ai/probe' && (req.method === 'GET' || req.method === 'POST')) {
          const quick = u.searchParams.get('quick') === '1' || !!(data && data.quick);
          return json(res, 200, { code: 200, data: await ai.probe({ quick }) });
        }

        /* -------- 直播平台能力表 / 平台运行配置 -------- */
        if (p === '/api/platform-caps' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: { platforms: caps.listPlatforms() } });
        }
        if (p === '/api/live-config' && req.method === 'GET') {
          const pid = caps.resolvePlatform(u.searchParams.get('platform'));
          if (!pid) return json(res, 400, { code: 400, msg: '未知直播平台' });
          const all = (DB.settings && DB.settings.liveConfigs) || {};
          // 老配置（无 configVersion）按能力表解释，界面显示的必须等于实际生效的
          const raw = caps.readLiveConfig(all[pid], pid);
          const applied = caps.applyCaps(raw, pid);
          return json(res, 200, { code: 200, data: {
            platform: { id: pid, name: caps.platformName(pid) },
            caps: caps.capsOf(pid),
            config: applied.config,
            // 库里存的和能力表冲突时，这里能看出"被收敛了什么"
            enforced: applied.enforced
          } });
        }

        /* -------- 云播控：WS 指令流 / 会话 / 互动语 -------- */
        if (p === '/api/live/protocol' && req.method === 'GET') {
          const resolvedTts = resolveTenantTtsSettings(DB.settings || {});
          return json(res, 200, { code: 200, data: {
            protocol: protocol.describe(),
            interaction: interaction.describe(),
            // 租户侧中性文案：describe 的详细 hint 只留给运营工具（scripts/check-tts），租户接口不下发配置细节
            tts: Object.assign({}, tts.describe(resolvedTts), { sourceMode: resolvedTts._ttsSourceMode || 'none', hint: tts.configured(resolvedTts) ? '' : '语音合成暂时不可用' }),
            voiceClone: Object.assign({}, voiceClone.describe(resolvedTts), { sourceMode: resolvedTts._ttsSourceMode || 'none' }),
            aiConfigured: ai.configured(),
            aiSourceMode: ai.resolveConfig().sourceMode,
            hasFfmpeg: audioFrag.hasFfmpeg(),
            hub: liveHub.stats(),
          } });
        }
        if (p === '/api/live/sessions' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: {
            sessions: liveHub.describe(), stats: liveHub.stats(),
            playerPath: '/player.html',
          } });
        }
        if (p === '/api/live/audio' && req.method === 'GET') {
          // 只列缓存文件名，不泄露绝对路径
          let files = [];
          try { files = fs.readdirSync(TTS_CACHE_DIR).filter(x => /\.(mp3|wav|m4a|ogg)$/i.test(x)); } catch (e) { /* ignore */ }
          return json(res, 200, { code: 200, data: { count: files.length, files: files.slice(0, 200) } });
        }
        const audioM = p.match(/^\/api\/live\/audio\/(.+)$/);
        if (audioM && req.method === 'GET') {
          const file = path.basename(decodeURIComponent(audioM[1]));
          const fp = path.join(TTS_CACHE_DIR, file);
          if (!fp.startsWith(TTS_CACHE_DIR) || !fs.existsSync(fp)) return json(res, 404, { code: 404, msg: '音频不存在' });
          return serveAudioFile(req, res, fp, 'public, max-age=3600');
        }

        /* -------- 碎音频切片库 & 二次创作 -------- */
        if (p === '/api/live/fragments' && req.method === 'GET') {
          const rows = (DB.audioFragments || []).map((pool) => {
            const copy = Object.assign({}, pool);
            copy.slices = (pool.slices || []).map((sl) => Object.assign({}, sl, {
              url: fragmentUrl(ctx.dataTenant, pool.id, sl.file),
            }));
            return copy;
          });
          return json(res, 200, { code: 200, data: { items: rows, hasFfmpeg: audioFrag.hasFfmpeg() } });
        }
        if (p === '/api/live/fragments/upload' && req.method === 'POST') {
          const b64 = String(data.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
          if (!b64) return json(res, 400, { code: 400, msg: '缺少音频内容（dataBase64）' });
          const rawBuf = Buffer.from(b64, 'base64');
          if (!rawBuf.length) return json(res, 400, { code: 400, msg: '音频内容无效' });
          const poolId = 'pool_' + uid();
          const poolDir = path.join(audioFrag.fragmentDir(DATA_DIR), path.basename(ctx.dataTenant), poolId);
          const sliced = audioFrag.sliceUploadedAudio({
            buffer: rawBuf,
            filename: String(data.filename || 'upload.wav'),
            outDir: poolDir,
            chunkSec: Number(data.chunkSec) || 12,
            jitter: Number(data.jitter) || 0.2,
            silenceDb: Number(data.silenceDb) || -36,
          });
          if (!sliced.ok) return json(res, 400, { code: 400, msg: sliced.error || '切片失败' });
          const item = {
            id: poolId,
            name: String(data.name || sliced.sourceName || '碎音频池').slice(0, 60),
            role: ['host', 'aux', 'remix'].includes(data.role) ? data.role : 'host',
            sourceName: String(data.filename || 'upload.wav').slice(0, 80),
            chunkSec: Number(data.chunkSec) || 12,
            count: sliced.count,
            totalSec: sliced.totalSec,
            slices: sliced.slices.map((sl) => Object.assign({}, sl, {
              url: fragmentUrl(ctx.dataTenant, poolId, sl.file),
            })),
            createdAt: now(),
          };
          if (!Array.isArray(DB.audioFragments)) DB.audioFragments = [];
          DB.audioFragments.unshift(item);
          saveDB();
          store.audit(ctx, 'AI直播', '上传碎音频切片', item.name, item.count + '片/' + item.totalSec + 's', ctx.ip);
          return json(res, 200, { code: 200, data: { item, hasFfmpeg: audioFrag.hasFfmpeg() } });
        }
        if (p === '/api/live/fragments/remix' && req.method === 'POST') {
          const srcId = String(data.poolId || data.id || '');
          const src = (DB.audioFragments || []).find((x) => x.id === srcId);
          if (!src) return json(res, 404, { code: 404, msg: '原碎音频池不存在' });
          const srcDir = path.join(audioFrag.fragmentDir(DATA_DIR), path.basename(ctx.dataTenant), src.id);
          const outId = 'pool_' + uid();
          const outDir = path.join(audioFrag.fragmentDir(DATA_DIR), path.basename(ctx.dataTenant), outId);
          const remixed = audioFrag.createRemixPool({
            srcSlices: src.slices || [],
            srcDir,
            outDir,
            skipWords: data.skipWords || '',
            maxSlices: Number(data.maxSlices) || 40,
          });
          if (!remixed.ok) return json(res, 400, { code: 400, msg: remixed.error || '二创混音失败' });
          const item = {
            id: outId,
            name: String(data.name || (src.name + '·二创')).slice(0, 60),
            role: 'remix',
            sourceName: src.name,
            chunkSec: src.chunkSec || 12,
            count: remixed.count,
            totalSec: remixed.totalSec,
            slices: remixed.slices.map((sl) => Object.assign({}, sl, {
              url: fragmentUrl(ctx.dataTenant, outId, sl.file),
            })),
            createdAt: now(),
          };
          DB.audioFragments.unshift(item);
          saveDB();
          store.audit(ctx, 'AI直播', '碎音频二创', item.name, item.count + '片', ctx.ip);
          return json(res, 200, { code: 200, data: { item } });
        }
        if (p === '/api/live/fragments/delete' && req.method === 'POST') {
          const pid = String(data.id || '');
          const idx = (DB.audioFragments || []).findIndex((x) => x.id === pid);
          if (idx < 0) return json(res, 404, { code: 404, msg: '碎音频池不存在' });
          const removed = DB.audioFragments.splice(idx, 1)[0];
          try {
            const dir = path.join(audioFrag.fragmentDir(DATA_DIR), path.basename(ctx.dataTenant), path.basename(removed.id));
            if (dir.startsWith(audioFrag.fragmentDir(DATA_DIR)) && fs.existsSync(dir)) {
              fs.rmSync(dir, { recursive: true, force: true });
            }
          } catch (e) { /* ignore disk cleanup error */ }
          saveDB();
          store.audit(ctx, 'AI直播', '删除碎音频池', removed.name || pid, '', ctx.ip);
          return json(res, 200, { code: 200, ok: true });
        }
        const fragFileM = p.match(/^\/api\/live\/fragments\/([^/]+)\/([^/]+)\/([^/]+)$/);
        if (fragFileM && req.method === 'GET') {
          const tid0 = path.basename(decodeURIComponent(fragFileM[1]));
          if (tid0 !== path.basename(ctx.dataTenant) && ctx.tenantId !== PLATFORM_TENANT) {
            return json(res, 403, { code: 403, msg: '无权访问该碎音频' });
          }
          const pid0 = path.basename(decodeURIComponent(fragFileM[2]));
          const fn0 = path.basename(decodeURIComponent(fragFileM[3]));
          const baseDir = audioFrag.fragmentDir(DATA_DIR);
          const fp2 = path.join(baseDir, tid0, pid0, fn0);
          if (!fp2.startsWith(baseDir) || !fs.existsSync(fp2)) return json(res, 404, { code: 404, msg: '碎音频片段不存在' });
          return serveAudioFile(req, res, fp2, 'private, max-age=3600');
        }
        /** 平台审核查看营业执照（仅平台管理员，文件在 DATA_DIR/licenses 下） */
        if (p === '/api/platform/realname/license' && req.method === 'GET') {
          requirePlatform();
          const tid = String(u.searchParams.get('tenantId') || '');
          if (!tid) return json(res, 400, { code: 400, msg: '缺少 tenantId' });
          const rec = (store.loadData(tid) || {}).realNameAuth || {};
          const f = path.basename(String(rec.licenseFile || ''));
          if (!f) return json(res, 404, { code: 404, msg: '该商户未上传营业执照' });
          const fp = path.join(DATA_DIR, 'licenses', f);
          if (!fp.startsWith(path.join(DATA_DIR, 'licenses')) || !fs.existsSync(fp)) return json(res, 404, { code: 404, msg: '营业执照文件不存在' });
          const ext = path.extname(fp).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME[ext] || 'image/jpeg', 'Cache-Control': 'private, max-age=60' });
          return res.end(fs.readFileSync(fp));
        }
        /** 音色复刻能力（前端据此显示「真实复刻 / 演示模式」徽章） */
        if (p === '/api/voice/capabilities' && req.method === 'GET') {
          const resolvedTts = resolveTenantTtsSettings(DB.settings || {});
          const provider = tts.pickConfig(resolvedTts).provider;
          return json(res, 200, { code: 200, data: Object.assign({}, voiceClone.describe(resolvedTts), {
            sourceMode: resolvedTts._ttsSourceMode || 'none',
            publicBaseUrl: publicBaseUrl(req),
            activeVoices: (DB.voiceClones || []).filter((x) => x.mode !== 'demo').length,
            // 系统音色目录与语种/方言选项（克隆表单与筛选同口径）
            languages: voicePresets.LANGUAGES,
            dialects: voicePresets.DIALECTS,
            providerCoverage: voicePresets.PROVIDER_COVERAGE,
            currentProvider: provider,
            presetTotal: voicePresets.PRESETS.length,
            presetMapped: voicePresets.PRESETS.filter((x) => voicePresets.mappedVoiceId(x, provider)).length,
          }) });
        }
        /** 复刻轮询器状态（运维/前端看「后台有没有在帮我查」） */
        if (p === '/api/voice/poller' && req.method === 'GET') {
          const pending = (DB.voiceClones || []).filter((x) => x.mode === 'real' && x.status === '训练中');
          return json(res, 200, { code: 200, data: {
            running: !!voicePoller,
            intervalMs: voicePoller ? voicePoller.intervalMs : 0,
            maxPolls: voicePoller ? voicePoller.maxPolls : 0,
            stats: voicePoller ? voicePoller.stats : null,
            pending: pending.map((x) => ({
              id: x.id, name: x.name, voiceId: x.providerVoiceId,
              polls: Number(x.pollCount) || 0, lastPolledAt: x.lastPolledAt || '',
              lastError: x.lastPollError || '',
            })),
          } });
        }
        /** 音色样本回放（自己听、服务商拉取都用这个地址） */
        const sampleM = p.match(/^\/api\/voice\/sample\/(.+)$/);
        if (sampleM && req.method === 'GET' && u.searchParams.get('sig') === sampleSig(decodeURIComponent(sampleM[1]))) {
          // 无 token 也能取，但必须带 HMAC 签名 —— 声音复刻服务商拉取样本时走这条路
          const f0 = path.basename(decodeURIComponent(sampleM[1]));
          const fp0 = path.join(voiceClone.sampleDir(DATA_DIR), f0);
          if (!fp0.startsWith(voiceClone.sampleDir(DATA_DIR)) || !fs.existsSync(fp0)) return json(res, 404, { code: 404, msg: '样本不存在' });
          const ext0 = path.extname(fp0).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME[ext0] || 'audio/mpeg', 'Cache-Control': 'private, max-age=600' });
          return res.end(fs.readFileSync(fp0));
        }
        if (sampleM && req.method === 'GET') {
          const f = path.basename(decodeURIComponent(sampleM[1]));
          const fp = path.join(voiceClone.sampleDir(DATA_DIR), f);
          if (!fp.startsWith(voiceClone.sampleDir(DATA_DIR)) || !fs.existsSync(fp)) return json(res, 404, { code: 404, msg: '样本不存在' });
          const ext = path.extname(fp).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME[ext] || 'audio/mpeg', 'Cache-Control': 'private, max-age=600', 'Accept-Ranges': 'bytes' });
          return res.end(fs.readFileSync(fp));
        }
        /** 控制台/调试用：模拟一条弹幕，验证五类互动语与等待对齐 */
        if (p === '/api/live/bullet' && req.method === 'POST') {
          const taskId = String(data.taskId || '');
          if (!taskId) return json(res, 400, { code: 400, msg: '缺少 taskId' });
          if (!liveHub.sessions.has(taskId)) return json(res, 409, { code: 409, msg: '该任务还没有播放器接入云播控' });
          const pseudo = { id: 'http-api', closed: false, ready: true, meta: { taskId }, send: () => true };
          const out = await liveHub.onBullet(pseudo, {
            kind: String(data.kind || 'reply'), nickname: String(data.nickname || '观众'),
            content: String(data.content || ''), genMs: Number(data.genMs) || 0,
            time: data.time || '', online: data.online,
          });
          store.audit(ctx, 'AI直播', '模拟弹幕', taskId, String(data.kind || 'reply'), ctx.ip);
          return json(res, 200, { code: 200, data: out });
        }
        /** 服务端播控：暂停 / 恢复 / 关播 / 手动插播 */
        if (p === '/api/live/hub' && req.method === 'POST') {
          const taskId = String(data.taskId || '');
          const op = String(data.op || '');
          const tRef = (DB.liveTasks || []).find((x) => x.id === taskId);
          let out;
          if (op === 'pause') {
            if (tRef && tRef.status === eng.STATUS.LIVE) {
              Object.assign(tRef, eng.pause(tRef, Date.now()).task);
              pushPlayLog(tRef, { type: '状态', name: '暂停', text: '云播控暂停' });
              saveDB();
            }
            out = liveHub.pause(taskId);
          } else if (op === 'resume') {
            if (tRef && tRef.status === eng.STATUS.PAUSED) {
              Object.assign(tRef, eng.resume(tRef, Date.now()).task);
              pushPlayLog(tRef, { type: '状态', name: '恢复', text: '云播控恢复' });
              saveDB();
            }
            out = liveHub.resume(taskId);
          } else if (op === 'close') {
            if (tRef && (tRef.status === eng.STATUS.LIVE || tRef.status === eng.STATUS.PAUSED)) {
              stopTaskInternal(tRef, Date.now());
              out = { ok: true };
            } else {
              out = liveHub.close(taskId);
            }
          } else if (op === 'push') {
            let text = String(data.text || '').slice(0, 500);
            const sess = liveHub.sessions.get(taskId);
            const lang = (sess && sess.cfg && sess.cfg.language) || '';
            if (text && (data.translate || liveAi.isForeignLanguage(lang))) {
              const tr = await liveAi.translateForLive({ text, targetLanguage: lang || '英语', ai });
              if (tr && tr.text) text = tr.text;
            }
            out = await liveHub.pushForced(taskId, {
              kind: '手动插播', text, source: '控制台',
            });
          }
          else return json(res, 400, { code: 400, msg: '未知操作：' + op });
          store.audit(ctx, 'AI直播', '云播控' + op, taskId, String(data.text || '').slice(0, 60), ctx.ip);
          return json(res, 200, { code: 200, data: out });
        }

        /* -------- 多平台实时弹幕直连采集（Batch 3 + 扩展增强） -------- */
        if (p === '/api/barrage/catalog' && req.method === 'GET') {
          const st = DB.settings || {};
          return json(res, 200, { code: 200, data: {
            platforms: barrageCol.catalogSummary(),
            config: {
              barrageSignApiUrl: st.barrageSignApiUrl || '',
              barrageSignApiKey: st.barrageSignApiKey ? '******' : '',
              barrageBiliCookie: st.barrageBiliCookie ? '******' : '',
              barrageAutoReply: st.barrageAutoReply !== false,
              signConfigured: !!st.barrageSignApiUrl,
              biliCookieConfigured: !!st.barrageBiliCookie,
            },
          } });
        }
        if (p === '/api/barrage/config' && req.method === 'POST') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可修改弹幕采集配置' });
          const patch = {
            barrageSignApiUrl: data.barrageSignApiUrl !== undefined ? String(data.barrageSignApiUrl || '').trim() : undefined,
            barrageSignApiKey: (data.barrageSignApiKey && data.barrageSignApiKey !== '******') ? String(data.barrageSignApiKey) : undefined,
            barrageBiliCookie: (data.barrageBiliCookie && data.barrageBiliCookie !== '******') ? String(data.barrageBiliCookie).trim() : undefined,
            barrageAutoReply: data.barrageAutoReply !== undefined ? !!data.barrageAutoReply : undefined,
          };
          Object.keys(patch).forEach((k) => { if (patch[k] === undefined) delete patch[k]; });
          const r = mergeSettings(patch);
          saveDB();
          store.audit(ctx, 'AI直播', '更新弹幕网关配置', patch.barrageSignApiUrl || '', '', ctx.ip);
          return json(res, 200, { code: 200, msg: '弹幕采集配置已保存', ignored: r.ignored });
        }
        if (p === '/api/barrage/parse-url' && req.method === 'POST') {
          const parsed = await barrageCol.resolveShareUrl(data.url || data.shareUrl || '', data.platform || '');
          return json(res, parsed.ok ? 200 : 400, { code: parsed.ok ? 200 : 400, msg: parsed.error || 'ok', data: parsed });
        }
        if (p === '/api/barrage/status' && req.method === 'GET') {
          const taskId = u.searchParams.get('taskId') || '';
          const tasks = DB.liveTasks || [];
          const list = barrageHub.list(ctx.dataTenant);
          const tok = taskId ? barrageToken(ctx.dataTenant, taskId) : (tasks[0] ? barrageToken(ctx.dataTenant, tasks[0].id) : '');
          const refId = taskId || (tasks[0] ? tasks[0].id : '');
          const base = publicBaseUrl(req);
          return json(res, 200, { code: 200, data: {
            collectors: list,
            active: taskId ? barrageHub.get(taskId) : (list[0] || null),
            collectorToken: tok,
            ingestUrl: base + '/api/barrage/ingest',
            companionUrl: refId ? (`${base}/api/barrage/companion.user.js?taskId=${encodeURIComponent(refId)}&token=${encodeURIComponent(tok)}`) : '',
            extensionZipUrl: refId ? (`${base}/api/barrage/extension.zip?taskId=${encodeURIComponent(refId)}&token=${encodeURIComponent(tok)}`) : '',
          } });
        }
        if (p === '/api/barrage/start' && req.method === 'POST') {
          const taskId = String(data.taskId || '').trim();
          if (!taskId) return json(res, 400, { code: 400, msg: '请选择需要接入弹幕的直播任务' });
          const task = (DB.liveTasks || []).find((x) => x.id === taskId);
          if (!task) return json(res, 404, { code: 404, msg: '直播任务不存在' });
          if (!String(data.shareUrl || data.url || data.roomId || '').trim()) {
            return json(res, 400, { code: 400, msg: '请先粘贴直播间链接或分享口令，空链接不能启动弹幕采集' });
          }
          const st = DB.settings || {};
          let sess;
          try {
            sess = await barrageHub.startCollector({
              tenantId: ctx.dataTenant,
              taskId,
              platform: data.platform || task.platform || 'douyin',
              roomId: data.roomId || '',
              shareUrl: data.shareUrl || data.url || '',
              mode: data.mode || 'auto',
              signApiUrl: st.barrageSignApiUrl || '',
              signApiKey: st.barrageSignApiKey || '',
              biliCookie: st.barrageBiliCookie || '',
            });
          } catch (e) {
            if (e && e.statusCode === 400) return json(res, 400, { code: 400, msg: e.message });
            throw e;
          }
          const tok = barrageToken(ctx.dataTenant, taskId);
          const base = publicBaseUrl(req);
          store.audit(ctx, 'AI直播', '启动弹幕直连', taskId, `${sess.platform}:${sess.mode}`, ctx.ip);
          return json(res, 200, { code: 200, data: Object.assign({}, sess, {
            collectorToken: tok,
            ingestUrl: base + '/api/barrage/ingest',
            companionUrl: `${base}/api/barrage/companion.user.js?taskId=${encodeURIComponent(taskId)}&token=${encodeURIComponent(tok)}`,
            extensionZipUrl: `${base}/api/barrage/extension.zip?taskId=${encodeURIComponent(taskId)}&token=${encodeURIComponent(tok)}`,
            cliCommand: `node scripts/barrage-bridge.js --ingest=${base}/api/barrage/ingest --task=${taskId} --token=${tok} --url=${sess.shareUrl || 'https://live.bilibili.com/' + (sess.roomId || '房间号')}`,
          }) });
        }
        if (p === '/api/barrage/stop' && req.method === 'POST') {
          const taskId = String(data.taskId || '').trim();
          const out = barrageHub.stopCollector(taskId);
          store.audit(ctx, 'AI直播', '停止弹幕直连', taskId, '', ctx.ip);
          return json(res, 200, { code: 200, data: out });
        }
        if (p === '/api/barrage/test-simulate' && req.method === 'POST') {
          const taskId = String(data.taskId || '').trim();
          if (!taskId) return json(res, 400, { code: 400, msg: '缺少 taskId' });
          const events = Array.isArray(data.events) ? data.events : [{
            kind: String(data.kind || 'reply'),
            nickname: String(data.nickname || '测试观众'),
            content: String(data.content || '这件衣服怎么洗，会缩水吗？'),
            giftName: String(data.giftName || '小星星'),
            giftCount: Number(data.giftCount) || 1,
            online: Number(data.online) || 128,
          }];
          const out = await barrageHub.ingestEvents({
            tenantId: ctx.dataTenant, taskId, platform: data.platform || 'douyin', events,
          });
          return json(res, 200, { code: 200, data: out });
        }

        /* -------- 壳内可热更签名脚本（备用通道：脚本服务端下发，壳内执行） -------- */
        if (p === '/api/shell/sign-script' && req.method === 'GET') {
          const platform = String(u.searchParams.get('platform') || 'douyin').trim().toLowerCase();
          const out = signScriptStore.get(DATA_DIR, platform);
          if (!out) return json(res, 404, { code: 404, msg: '该平台暂未配置签名脚本' });
          return json(res, 200, { code: 200, data: out });
        }
        if (p === '/api/shell/sign-script' && req.method === 'POST') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可更新签名脚本' });
          const platform = String(data.platform || 'douyin').trim().toLowerCase();
          const out = signScriptStore.save(DATA_DIR, platform, data.script);
          if (!out.ok) return json(res, 400, { code: 400, msg: out.error });
          store.audit(ctx, 'AI直播', '更新壳内签名脚本', platform, `${out.bytes}B sha256=${String(out.sha256).slice(0, 12)}`, ctx.ip);
          return json(res, 200, { code: 200, msg: '签名脚本已更新，客户端下次启动生效', data: out });
        }

        /* -------- 抖音授权 -------- */
        if (p === '/api/douyin/config' && req.method === 'GET') {
          const c = dyConfig();
          return json(res, 200, { code: 200, data: {
            douyinClientKey: c.douyinClientKey || '', douyinClientSecret: c.douyinClientSecret ? '******' : '',
            douyinRedirectUri: c.douyinRedirectUri || '', douyinScope: c.douyinScope || 'user_info', douyinMock: !!c.douyinMock,
            configured: !!(c.douyinClientKey && c.douyinRedirectUri)
          } });
        }
        if (p === '/api/douyin/config' && req.method === 'POST') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可修改授权配置' });
          const patch = Object.assign({}, data);
          if (patch.douyinClientSecret === '******') delete patch.douyinClientSecret;
          const r = mergeSettings(patch); saveDB();
          store.audit(ctx, '系统', '抖音授权配置', patch.douyinClientKey || '', mergeSummary(r).slice(0, 300), ctx.ip);
          return json(res, 200, { code: 200, msg: '配置已保存', ignored: r.ignored });
        }
        if (p === '/api/douyin/auth-url' && req.method === 'GET') return json(res, 200, { code: 200, data: dyBuildAuthUrl(u.searchParams.get('source') || '') });
        // H5 平台授权页专用：只下发配置状态与账号摘要，令牌一律不回前端（连掩码都不给）
        if (p === '/api/douyin/status' && req.method === 'GET') {
          const c = dyConfig();
          const accounts = (DB.socialAccounts || []).map(a => ({
            id: a.id, platform: a.platform || '抖音', nickname: a.nickname || '', avatar: a.avatar || '',
            status: a.status || '', source: a.source || '', scope: a.scope || '',
            expiresAt: a.expiresAt || '', refreshExpiresAt: a.refreshExpiresAt || '', updatedAt: a.updatedAt || ''
          }));
          return json(res, 200, { code: 200, data: { configured: !!(c.douyinClientKey && c.douyinRedirectUri), mock: !!c.douyinMock, accounts } });
        }
        if (p === '/api/douyin/refresh' && req.method === 'POST') return json(res, 200, { code: 200, data: await dyRefreshAccount(data.id) });
        if (p === '/api/douyin/demo' && req.method === 'POST') {
          const rec = dySaveAccount({ open_id: 'demo_' + uid(), nickname: '演示抖音账号' },
            { access_token: 'mock_act_' + uid(), refresh_token: 'mock_rft_' + uid(), open_id: 'demo_' + uid(), expires_in: 1296000, refresh_expires_in: 2592000, scope: 'user_info' }, true);
          return json(res, 200, { code: 200, data: rec });
        }

        /* -------- 平台控制台 -------- */
        if (p === '/api/platform/overview' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'tenant.read')) return;
          const plat = withTenant(PLATFORM_TENANT, () => ({
            brands: Array.isArray(DB.brands) && DB.brands.length ? JSON.parse(JSON.stringify(DB.brands)).map((b) => Object.assign({}, b, { supportContact: brandLib.cleanSupportContact(b.supportContact), supportQrUrl: brandLib.cleanSupportQrUrl(b.supportQrUrl), packages: brandLib.effectivePackages(b) })) : [brandLib.defaultBrand()],
            pay: payLib.describePay(DB.settings || {}),
          }));
          return json(res, 200, { code: 200, data: {
            stats: store.stats(),
            // 租户列表附带「到期天 / 余额 / 是否直播中」，供租户管理页直接展示与筛选
            tenants: store.listTenants().map((t) => Object.assign({}, t, tenantBadge(t))),
            audit: store.listAudit({ limit: 50 }),
            brands: plat.brands, pay: plat.pay,
            hosted: (() => { const ps = getPlatformHostedSettings(); return { ttsReady: tts.configured(ps), aiReady: !!(ps.aiProvider && ps.aiProvider !== 'local' && ps.aiApiKey) }; })(),
          } });
        }

        /* -------- 平台数据分析（P2）：留存 / 试用转化 / 流失预警 -------- */
        if (p === '/api/platform/analytics' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'overview.view')) return;
          const d = platformAnalytics({ months: u.searchParams.get('months') });
          return json(res, 200, { code: 200, data: d });
        }
        if (p === '/api/platform/analytics/export.csv' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'overview.view')) return;
          const d = platformAnalytics({ months: u.searchParams.get('months') });
          const rows = [];
          const row = (arr) => rows.push(arr.map(billing.csvCell).join(','));
          row(['平台数据分析', '生成时间', d.generatedAt]);
          rows.push('');
          row(['【按开通月留存】']);
          row(['开通月份', '租户数'].concat(d.retention.overall.cells.map((c, i) => (i === 0 ? '开通当月' : ('第 ' + i + ' 月')))));
          for (const c of d.retention.cohorts) {
            row([c.cohort, c.size].concat(c.cells.map((x) => (x.rate == null ? '' : x.rate + '%'))));
          }
          rows.push('');
          row(['【试用转化】']);
          row(['试用租户', '已转化', '转化率', '平均转化天数', '仍在试用', '2 天内到期未转化']);
          row([d.conversion.totals.trials, d.conversion.totals.converted, d.conversion.totals.rate + '%',
            d.conversion.totals.avgDaysToConvert == null ? '' : d.conversion.totals.avgDaysToConvert,
            d.conversion.totals.stillTrial, d.conversion.totals.expiringSoon]);
          rows.push('');
          row(['【按开通月转化率】']);
          row(['月份', '试用数', '转化数', '转化率']);
          for (const c of d.conversion.cohorts) row([c.cohort, c.total, c.converted, c.rate + '%']);
          rows.push('');
          row(['【流失预警】']);
          row(['租户', '风险分', '等级', '原因', '距上次动作(天)', '剩余天数', '累计付费', '建议动作']);
          for (const x of d.churn.items) {
            row([x.name, x.score, x.level, x.reasons.join('；'), x.daysSinceLast == null ? '' : x.daysSinceLast,
              x.daysLeft == null ? '' : x.daysLeft, x.paidTotal, x.suggestion]);
          }
          store.audit(ctx, '平台', '导出数据分析', d.generatedAt.slice(0, 10), '留存/转化/流失', ctx.ip);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent('平台数据分析_' + d.generatedAt.slice(0, 10) + '.csv') + '"',
            'Cache-Control': 'no-store'
          });
          // 用 Buffer 显式拼 BOM：res.end 对字符串会走 utf8 编码，但中间若有转换
          // 可能丢失 BOM；显式字节最稳，Excel 打开才不会乱码。
          return res.end(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(rows.join('\r\n') + '\r\n', 'utf8')]));
        }

        /* -------- 平台权限上下文（P1）：前端据此渲染按钮，不做前端假鉴权 -------- */
        if (p === '/api/platform/authz' && req.method === 'GET') {
          requirePlatform();
          return json(res, 200, { code: 200, data: platformAuthz(ctx) });
        }

        /* -------- 子管理员（P1）：平台运营 / 客服 / 运维，按权限点分权 -------- */
        if (p === '/api/platform/admins' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'admin.manage')) return;
          const users = withTenant(PLATFORM_TENANT, () => (DB.users || []).map((u) => ({
            id: u.id, username: u.username, name: u.name, role: u.role,
            status: u.status || '启用', platformPerms: u.platformPerms || [],
            lastLoginAt: u.lastLoginAt || '', createdAt: u.createdAt || '',
          })));
          return json(res, 200, { code: 200, data: {
            items: users,
            roles: Object.keys(padmin.SUB_ROLES).map((k) => ({
              role: k, label: padmin.SUB_ROLES[k].label, desc: padmin.SUB_ROLES[k].desc,
            })),
            allPerms: padmin.ALL_PERMS, permLabels: padmin.PERM_LABELS,
          } });
        }
        if (p === '/api/platform/admins' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'admin.manage')) return;
          const username = String(data.username || '').trim();
          const password = String(data.password || '');
          const role = String(data.role || '');
          if (!/^[a-zA-Z0-9_]{4,20}$/.test(username)) return json(res, 400, { code: 400, msg: '账号需为 4-20 位字母、数字或下划线' });
          if (!padmin.isSubRole(role)) return json(res, 400, { code: 400, msg: '只能创建「平台运营 / 平台客服 / 平台运维」子管理员' });
          if (store.usernameTaken(username)) return json(res, 400, { code: 400, msg: '该账号已被占用' });
          // 平台账号口令按最严策略（12 位 + 三类字符），与平台超管同一档
          const chk = pol.analyzePassword(password, { username, role: '超级管理员' });
          if (!chk.ok) return json(res, 400, { code: 400, msg: '密码不符合要求：' + pol.explain(chk) });
          const extra = padmin.normalizeGrants(data.grants);
          const created = withTenant(PLATFORM_TENANT, () => {
            if (!Array.isArray(DB.users)) DB.users = [];
            const u = makeAdmin(username, password, String(data.name || username).slice(0, 40), role);
            u.platformPerms = extra;
            u.pwdMustChange = true;       // 平台账号一律首登改密
            u.createdBy = ctx.username;
            DB.users.unshift(u);
            saveDB();
            return JSON.parse(JSON.stringify(u));
          });
          store.audit(ctx, '平台', '新增子管理员', created.username, role + (extra.length ? ' + ' + extra.join(',') : ''), ctx.ip);
          return json(res, 200, {
            code: 200,
            msg: '子管理员已创建（' + role + '），该账号首次登录需设置新密码',
            data: { id: created.id, username: created.username, role: created.role, platformPerms: created.platformPerms },
          });
        }
        if (p === '/api/platform/admins/reset-password' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'admin.manage')) return;
          const targetId = String(data.id || '');
          const pwd = String(data.password || '');
          const done = withTenant(PLATFORM_TENANT, () => {
            const u = (DB.users || []).find((x) => x.id === targetId);
            if (!u) return { notFound: true };
            if (u.role === padmin.ROLE_OWNER) return { isOwner: true };
            return { username: u.username };
          });
          if (done.notFound) return json(res, 404, { code: 404, msg: '账号不存在' });
          if (done.isOwner) return json(res, 400, { code: 400, msg: '平台超管请用「修改我的密码」' });
          const chk = pol.analyzePassword(pwd, { username: done.username, role: '超级管理员' });
          if (!chk.ok) return json(res, 400, { code: 400, msg: '密码不符合要求：' + pol.explain(chk) });
          withTenant(PLATFORM_TENANT, () => {
            const u = (DB.users || []).find((x) => x.id === targetId);
            u.password = hashPwd(pwd);
            u.pwdMustChange = true;
            u.pwdChangedAt = '';
            saveDB();
            store.deleteUserSessions(u.id);
          });
          store.audit(ctx, '平台', '重置子管理员密码', done.username, '', ctx.ip);
          return json(res, 200, { code: 200, msg: '已重置，该账号下次登录需重新设置密码' });
        }

        // 注意顺序：具体路径必须写在 /admins/:id 之前，否则 reset-password 会被当成 id
        const adminMatch = p.match(/^\/api\/platform\/admins\/([^/]+)$/);
        if (adminMatch) {
          if (!requirePerm(res, ctx, 'admin.manage')) return;
          const targetId = decodeURIComponent(adminMatch[1]);
          if (targetId === ctx.userId && req.method === 'DELETE') return json(res, 400, { code: 400, msg: '不能删除自己' });
          const out = withTenant(PLATFORM_TENANT, () => {
            const u = (DB.users || []).find((x) => x.id === targetId);
            if (!u) return { notFound: true };
            if (u.username === 'admin' && u.role === padmin.ROLE_OWNER) return { protected: true };
            if (req.method === 'PATCH') {
              if (u.role === padmin.ROLE_OWNER) return { protected: true };
              if (data.role !== undefined) {
                if (!padmin.isSubRole(data.role)) return { badRole: true };
                u.role = String(data.role);
              }
              if (data.status !== undefined) u.status = data.status === '停用' ? '停用' : '启用';
              if (data.grants !== undefined) u.platformPerms = padmin.normalizeGrants(data.grants);
              if (data.name !== undefined) u.name = String(data.name || u.username).slice(0, 40);
              saveDB();
              if (u.status === '停用') store.deleteUserSessions(u.id);
              return { updated: { id: u.id, username: u.username, role: u.role, status: u.status, platformPerms: u.platformPerms || [] } };
            }
            if (req.method === 'DELETE') {
              if (u.role === padmin.ROLE_OWNER) return { protected: true };
              const removed = DB.users.splice(DB.users.indexOf(u), 1)[0];
              saveDB();
              store.deleteUserSessions(removed.id);
              return { removed: { username: removed.username, role: removed.role } };
            }
            return { methodNotAllowed: true };
          });
          if (out.notFound) return json(res, 404, { code: 404, msg: '账号不存在' });
          if (out.protected) return json(res, 400, { code: 400, msg: '平台超管账号不可被修改或删除' });
          if (out.badRole) return json(res, 400, { code: 400, msg: '角色只能是平台运营 / 平台客服 / 平台运维' });
          if (out.updated) {
            store.audit(ctx, '平台', '修改子管理员', out.updated.username, out.updated.role + ' / ' + out.updated.status, ctx.ip);
            return json(res, 200, { code: 200, msg: '已更新', data: out.updated });
          }
          if (out.removed) {
            store.audit(ctx, '平台', '删除子管理员', out.removed.username, out.removed.role, ctx.ip);
            return json(res, 200, { code: 200, msg: '已删除' });
          }
          return json(res, 405, { code: 405, msg: '方法不支持' });
        }

        /* -------- 在线会话管理（P1）：跨租户看谁在线，可踢下线 -------- */
        if (p === '/api/platform/sessions' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'ops.health.view')) return;
          const rows = store.listAllSessions({ limit: u.searchParams.get('limit') || 500 });
          const names = {};
          for (const t of store.listTenants()) names[t.id] = t.name;
          const items = rows.map((r) => Object.assign({}, r, {
            tenantName: names[r.tenantId] || r.tenantId,
            dataTenantName: r.impersonate ? (names[r.impersonate] || r.impersonate) : '',
          }));
          const byTenant = new Map();
          for (const r of items) {
            const k = r.tenantId;
            const o = byTenant.get(k) || { tenantId: k, tenantName: r.tenantName, sessions: 0, users: new Set() };
            o.sessions++;
            o.users.add(r.username || r.userId);
            byTenant.set(k, o);
          }
          return json(res, 200, { code: 200, data: {
            items,
            total: items.length,
            byTenant: Array.from(byTenant.values()).map((x) => ({
              tenantId: x.tenantId, tenantName: x.tenantName, sessions: x.sessions, users: x.users.size,
            })).sort((a, b) => b.sessions - a.sessions),
            canManage: padmin.can(platformActor(ctx).role, 'ops.session.manage', { grants: platformActor(ctx).perms }),
          } });
        }
        if (p === '/api/platform/sessions/revoke' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.session.manage')) return;
          const target = String(data.token || '');
          const uid1 = String(data.userId || '');
          if (target) {
            if (target === ctx.token) return json(res, 400, { code: 400, msg: '不能踢掉当前登录的自己' });
            store.deleteSession(target);
            store.audit(ctx, '平台', '强制下线（单会话）', target.slice(0, 12) + '…', String(data.note || ''), ctx.ip);
            return json(res, 200, { code: 200, msg: '该会话已下线' });
          }
          if (uid1) {
            const n = store.deleteUserSessions(uid1);
            store.audit(ctx, '平台', '强制下线（该账号全部会话）', uid1, n + ' 个会话', ctx.ip);
            return json(res, 200, { code: 200, msg: '已踢下线 ' + n + ' 个会话' });
          }
          return json(res, 400, { code: 400, msg: '缺少 token 或 userId' });
        }

        /* -------- 系统运维（P1）：备份 / 证书 / 健康 / 存储 -------- */
        if (p === '/api/platform/ops' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'ops.ops.view')) return;
          const base = opsStatus();
          const backupDir = process.env.BACKUP_DIR || path.join(ROOT, 'backups');
          let backups = [];
          try { backups = backupLib.listBackups({ dir: backupDir }).slice(0, 30); } catch (e) { backups = []; }
          const backupsAll = (() => { try { return backupLib.listBackups({ dir: backupDir }); } catch (e) { return []; } })();
          const totalBytes = backupsAll.reduce((s, b) => s + Number(b.size || b.bytes || 0), 0);
          let storage = { dataDir: DATA_DIR, dbSize: 0, ttsCacheBytes: 0, ttsCacheFiles: 0, backupDir, backupBytes: totalBytes, backupCount: backupsAll.length, logsBytes: 0 };
          try {
            storage.dbSize = fs.statSync(DB_FILE).size;
            if (fs.existsSync(TTS_CACHE_DIR)) {
              for (const f of fs.readdirSync(TTS_CACHE_DIR)) {
                try { const st = fs.statSync(path.join(TTS_CACHE_DIR, f)); if (st.isFile()) { storage.ttsCacheBytes += st.size; storage.ttsCacheFiles++; } } catch (e) { /* ignore */ }
              }
            }
            const logDir = process.env.LOG_DIR || path.join(ROOT, 'logs');
            if (fs.existsSync(logDir)) {
              for (const f of fs.readdirSync(logDir)) {
                try { const st = fs.statSync(path.join(logDir, f)); if (st.isFile()) storage.logsBytes += st.size; } catch (e) { /* ignore */ }
              }
            }
          } catch (e) { /* 存储统计失败不影响状态页 */ }
          return json(res, 200, { code: 200, data: Object.assign(base, {
            scheduler: backupJob && backupJob.info ? backupJob.info : { enabled: false },
            backups: backups.map((b) => ({
              file: b.file, bytes: b.size || b.bytes || 0, createdAt: b.createdAt,
              createdAtLocal: b.createdAtLocal, ok: b.ok !== false, counts: b.counts || null,
              humanSize: backupLib.humanSize(b.size || b.bytes || 0),
            })),
            storage,
            live: { hub: liveHub.stats(), sessions: liveHub.describe().slice(0, 50) },
            system: store.getMeta('system', {}),
          }) });
        }
        if (p === '/api/platform/ops/backup' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.ops.view')) return;
          const dir = process.env.BACKUP_DIR || path.join(ROOT, 'backups');
          let result;
          try {
            result = await backupLib.createBackup({ dbFile: DB_FILE, dir, encrypt: process.env.BACKUP_ENCRYPT === '1' });
          } catch (e) {
            return json(res, 500, { code: 500, msg: '备份失败：' + e.message });
          }
          store.audit(ctx, '平台', '手动备份', path.basename(result.file || ''), backupLib.humanSize(result.bytes || 0) + ' / ' + (result.durationMs || 0) + 'ms', ctx.ip);
          platformDigestCache.at = 0;
          return json(res, 200, {
            code: 200,
            msg: '备份完成：' + path.basename(result.file || '') + '（' + backupLib.humanSize(result.bytes || 0) + '）',
            data: { file: result.file, bytes: result.bytes, sha256: result.sha256, counts: result.counts, mode: result.mode, durationMs: result.durationMs },
          });
        }
        if (p === '/api/platform/ops/backup/verify' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.ops.view')) return;
          const file = path.basename(String(data.file || ''));
          const dir = process.env.BACKUP_DIR || path.join(ROOT, 'backups');
          if (!file) return json(res, 400, { code: 400, msg: '缺少备份文件名' });
          const full = path.join(dir, file);
          if (!full.startsWith(dir) || !fs.existsSync(full)) return json(res, 404, { code: 404, msg: '备份文件不存在' });
          const v = backupLib.verifyBackup(full, { passphrase: process.env.BACKUP_PASSPHRASE || '' });
          store.audit(ctx, '平台', '校验备份', file, v.ok ? '通过' : ('失败：' + v.error), ctx.ip);
          return json(res, 200, { code: v.ok ? 200 : 400, msg: v.ok ? '备份校验通过' : ('备份校验失败：' + v.error), data: v });
        }
        if (p === '/api/platform/ops/meta' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.ops.view')) return;
          const patch = {};
          if ('maintenance' in data) patch.maintenance = data.maintenance === true;
          if ('maintenanceNote' in data) patch.maintenanceNote = String(data.maintenanceNote || '').slice(0, 300);
          if ('notice' in data) patch.notice = String(data.notice || '').slice(0, 300);
          const prev = store.getMeta('system', {});
          const next = Object.assign({}, prev, patch);
          store.setMeta('system', next);
          store.audit(ctx, '平台', '系统开关', '维护模式', (next.maintenance ? '开' : '关') + ' / ' + (next.notice || ''), ctx.ip);
          return json(res, 200, { code: 200, msg: '已保存', data: next });
        }

        /* -------- 平台运营大盘（P0）：营收 / 订单 / 开播中 / TTS 消耗 / 到期预警 -------- */
        if (p === '/api/platform/dashboard' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'overview.view')) return;
          const d = platformDashboard(u.searchParams.get('from'), u.searchParams.get('to'));
          return json(res, 200, { code: 200, data: d });
        }

        /* -------- 全站订单（跨租户，支持状态/关键字/账期筛选与 CSV 导出） -------- */
        if (p === '/api/platform/orders' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'money.order.read')) return;
          const range = billing.resolveRange(u.searchParams.get('from'), u.searchParams.get('to'), Date.now());
          const entries = store.listTenants().map((t) => ({
            tenant: t,
            orders: withTenant(t.id, () => (DB.orders || []).map((o) => Object.assign({}, o))),
          }));
          const out = insights.collectOrders(entries, {
            status: u.searchParams.get('status') || 'all',
            q: u.searchParams.get('q') || '',
            tenantId: u.searchParams.get('tenantId') || '',
            // 订单页默认看最近 90 天，避免把全部历史一次性吐给前端
            range: u.searchParams.get('all') === '1' ? null : (u.searchParams.get('from') || u.searchParams.get('to') ? range : { startMs: Date.now() - 90 * 86400000, endMs: Date.now() }),
            limit: u.searchParams.get('limit') || 300,
          });
          return json(res, 200, { code: 200, data: Object.assign(out, { range: { from: range.from, to: range.to } }) });
        }
        if (p === '/api/platform/orders/export.csv' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'money.order.read')) return;
          const range = billing.resolveRange(u.searchParams.get('from'), u.searchParams.get('to'), Date.now());
          const entries = store.listTenants().map((t) => ({
            tenant: t,
            orders: withTenant(t.id, () => (DB.orders || []).map((o) => Object.assign({}, o))),
          }));
          const out = insights.collectOrders(entries, {
            status: u.searchParams.get('status') || 'all',
            q: u.searchParams.get('q') || '',
            tenantId: u.searchParams.get('tenantId') || '',
            range: u.searchParams.get('all') === '1' ? null : range,
            limit: 5000,
          });
          store.audit(ctx, '平台', '导出全站订单', range.from + '~' + range.to, out.total + ' 笔', ctx.ip);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent('全站订单_' + range.from + '_' + range.to + '.csv') + '"',
            'Cache-Control': 'no-store'
          });
          return res.end(insights.ordersCSV(out.items));
        }

        /* -------- 全站账单（按租户聚合，口径同 lib/billing） -------- */
        if (p === '/api/platform/billing' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'money.bill.read')) return;
          const range = billing.resolveRange(u.searchParams.get('from'), u.searchParams.get('to'), Date.now());
          const fid = String(u.searchParams.get('tenantId') || '');
          const list = store.listTenants().filter((t) => !fid || t.id === fid);
          const entries = list.map((t) => ({
            tenant: t,
            statement: withTenant(t.id, () => billing.buildStatement({
              sessions: DB.liveSessions || [], ledgers: DB.ledgers || [], cards: DB.cardKeys || [],
              tasks: DB.liveTasks || [], from: range.from, to: range.to, now: Date.now(),
            })),
          }));
          return json(res, 200, { code: 200, data: insights.mergeStatements(entries) });
        }
        if (p === '/api/platform/billing/export.csv' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'money.bill.export')) return;
          const range = billing.resolveRange(u.searchParams.get('from'), u.searchParams.get('to'), Date.now());
          const fid = String(u.searchParams.get('tenantId') || '');
          const list = store.listTenants().filter((t) => !fid || t.id === fid);
          const entries = list.map((t) => ({
            tenant: t,
            statement: withTenant(t.id, () => billing.buildStatement({
              sessions: DB.liveSessions || [], ledgers: DB.ledgers || [], cards: DB.cardKeys || [],
              tasks: DB.liveTasks || [], from: range.from, to: range.to, now: Date.now(),
            })),
          }));
          const merged = insights.mergeStatements(entries);
          store.audit(ctx, '平台', '导出全站账单', range.from + '~' + range.to, list.length + ' 个租户', ctx.ip);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent('全站账单_' + range.from + '_' + range.to + '.csv') + '"',
            'Cache-Control': 'no-store'
          });
          return res.end(insights.statementCSV(merged));
        }

        /* -------- 一键调额度 / 加时长 / 调套餐（平台代操作，全部可审计） -------- */
        if (p === '/api/platform/grant' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'money.grant')) return;
          const tid = String(data.tenantId || '');
          const t = store.getTenant(tid);
          if (!t) return json(res, 404, { code: 404, msg: '租户不存在' });
          if (tid === PLATFORM_TENANT) return json(res, 400, { code: 400, msg: '平台租户不参与额度调整' });
          const reason = String(data.reason || '').trim().slice(0, 120);
          if (!reason) return json(res, 400, { code: 400, msg: '请填写调整原因（会写进客户账本与审计）' });

          // 1) 额度：正数 = 补贴发放，负数 = 扣减（扣减不允许把余额扣成负数）
          const grants = data.grants && typeof data.grants === 'object' ? data.grants : {};
          const wanted = [];
          for (const [field, ledgerType] of Object.entries(insights.GRANT_FIELDS)) {
            const amount = Number(grants[field] || 0);
            if (!Number.isFinite(amount) || amount === 0) continue;
            if (Math.abs(amount) > 1e9) return json(res, 400, { code: 400, msg: '调整数量超出允许范围' });
            wanted.push({ field, ledgerType, amount });
          }
          // 2) 套餐：改 plan；加天数：把到期时间往后推（过期从今天算，未过期从原到期日算）
          const planPatch = {};
          if (data.plan) {
            if (!insights.PLAN_CHOICES.includes(String(data.plan))) return json(res, 400, { code: 400, msg: '未知套餐：' + data.plan });
            planPatch.plan = String(data.plan);
          }
          const addDays = Number(data.addDays || 0);
          if (Number.isFinite(addDays) && addDays !== 0) {
            if (Math.abs(addDays) > 3650) return json(res, 400, { code: 400, msg: '天数超出允许范围' });
            const baseMs = t.trialEndsAt ? Math.max(Date.now(), new Date(t.trialEndsAt).getTime()) : Date.now();
            const end = new Date(baseMs + addDays * 86400000);
            planPatch.trialEndsAt = end.toISOString();
            planPatch.expireAt = end.toISOString().slice(0, 10);
          }
          // 全量预检：失败不得先修改套餐或写入部分账本。
          withTenant(tid, () => {
            for (const w of wanted) {
              const bal = balanceOf(w.ledgerType);
              if (w.amount < 0 && bal + w.amount < 0) throw new Error(w.ledgerType + '余额不足：当前 ' + bal + '，本次要扣 ' + Math.abs(w.amount));
            }
          });
          if (planPatch.plan || planPatch.trialEndsAt) {
            planPatch.status = '正常';   // 调额度/加时长视为重新履约，顺手把停用改回正常
            store.updateTenant(tid, planPatch);
          }

          const applied = withTenant(tid, () => {
            if (!Array.isArray(DB.ledgers)) DB.ledgers = [];
            const entries = [];
            for (const w of wanted) {
              const bal = balanceOf(w.ledgerType);
              if (w.amount < 0 && bal + w.amount < 0) {
                throw new Error(w.ledgerType + '余额不足：当前 ' + bal + '，本次要扣 ' + Math.abs(w.amount));
              }
              const entry = {
                id: uid(), type: w.ledgerType,
                direction: w.amount > 0 ? '收入' : '支出',
                amount: Math.abs(w.amount),
                reason: '平台调整：' + reason,
                bizType: '管理员调整',
                createdAt: now(),
              };
              DB.ledgers.unshift(entry);
              entries.push(entry);
            }
            if (entries.length) saveDB();
            return entries;
          });
          const detail = []
            .concat(applied.map((e) => e.type + (e.direction === '收入' ? '+' : '-') + e.amount))
            .concat(planPatch.plan ? ['套餐→' + planPatch.plan] : [])
            .concat(planPatch.trialEndsAt ? ['到期→' + String(planPatch.trialEndsAt).slice(0, 10)] : []);
          // 记在被操作的租户名下：平台全局视图照样能看到（平台查全部），
          // 客户自己查审计时也能看到「平台超管给我调了什么」——透明优于隐藏。
          store.audit({ tenantId: tid, userId: ctx.userId, username: ctx.username, role: ctx.role },
            '平台', '调整租户额度', t.name, (detail.join(' ') + '；原因：' + reason + '（操作人：' + ctx.username + '）').slice(0, 300), ctx.ip);
          // 客户自己也该看到账变，写一条通知（不写账本，账本只记金额）
          try {
            withTenant(tid, () => {
              if (!Array.isArray(DB.notices)) DB.notices = [];
              DB.notices.unshift({
                id: uid(), title: '账户额度调整',
                content: '平台已为你调整：' + detail.join('、') + (reason ? ('（' + reason + '）') : '') + '。如有疑问请联系客服。',
                read: false, createdAt: now(),
              });
              saveDB();
            });
          } catch (e) { /* 通知失败不影响调账 */ }
          platformDigestCache.at = 0;
          return json(res, 200, {
            code: 200,
            msg: '已调整' + (detail.length ? '：' + detail.join('、') : ''),
            data: { ledgerEntries: applied, tenant: tenantBadge(store.getTenant(tid)) }
          });
        }
        /* -------- 平台托管全局 AI / TTS 密钥池（供新租户零配置开箱即用） --------
         * 注意：必须强制在 PLATFORM_TENANT 上下文读写。管理员「进入租户查看」(impersonate)
         * 时 dataTenant 是被查看租户，若按当前上下文读写，密钥会写进该租户而非平台池，
         * getPlatformHostedSettings 读不到 → 全站提示「未配置 TTS」。 */
        if (p === '/api/platform/hosted-keys' && req.method === 'GET') {
          // 读密钥池配置等于看到「用的哪家模型、哪个地址」，只给能改它的人看；
          // 大盘只需要 hosted.ttsReady/aiReady 两个布尔值（已含在 /api/platform/overview）
          if (!requirePerm(res, ctx, 'settings.keys')) return;
          requirePlatform();
          const s = withTenant(PLATFORM_TENANT, () => JSON.parse(JSON.stringify(DB.settings || {})));
          return json(res, 200, { code: 200, data: {
            aiProvider: s.aiProvider || 'local',
            aiBaseUrl: s.aiBaseUrl || '',
            aiModel: s.aiModel || '',
            aiApiKey: s.aiApiKey ? '******' : '',
            aiReady: !!(s.aiProvider && s.aiProvider !== 'local' && s.aiApiKey),
            ttsProvider: s.ttsProvider || '',
            ttsBaseUrl: s.ttsBaseUrl || '',
            ttsModel: s.ttsModel || '',
            ttsVoice: s.ttsVoice || '',
            ttsFormat: s.ttsFormat || 'mp3',
            ttsApiKey: s.ttsApiKey ? '******' : '',
            voiceCloneTargetModel: s.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_CLONE_MODEL,
            ttsReady: tts.configured(s),
            allowTenantTtsKey: s.allowTenantTtsKey === true,
            allowSelfRegister: s.allowSelfRegister === true,
          } });
        }
        if (p === '/api/platform/hosted-keys' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'settings.keys')) return;
          requirePlatform();
          const patch = {};
          [
            'aiProvider', 'aiBaseUrl', 'aiModel', 'aiApiKey',
            'ttsProvider', 'ttsBaseUrl', 'ttsModel', 'ttsVoice', 'ttsFormat', 'ttsApiKey', 'voiceCloneTargetModel',
            'allowTenantTtsKey',
            'allowSelfRegister',
          ].forEach((k) => { if (k in data) patch[k] = data[k]; });
          if (patch.aiApiKey === '******') delete patch.aiApiKey;
          if (patch.ttsApiKey === '******') delete patch.ttsApiKey;
          const out = withTenant(PLATFORM_TENANT, () => {
            const prevAllowTenantTtsKey = (DB.settings || {}).allowTenantTtsKey === true;
            const prevAllowSelfRegister = (DB.settings || {}).allowSelfRegister === true;
            const r = mergeSettings(patch);
            saveDB();
            return { r, prevAllowTenantTtsKey, prevAllowSelfRegister, aiReady: ai.configured(DB.settings || {}), ttsReady: tts.configured(DB.settings || {}) };
          });
          store.audit(ctx, '平台', '托管密钥池配置', patch.ttsProvider || patch.aiProvider || '', mergeSummary(out.r).slice(0, 200), ctx.ip);
          if ('allowTenantTtsKey' in patch && (patch.allowTenantTtsKey === true) !== out.prevAllowTenantTtsKey) {
            store.audit(ctx, '平台', '租户自配TTS开关', patch.allowTenantTtsKey === true ? '开' : '关', '允许租户自配 TTS Key 由' + (out.prevAllowTenantTtsKey ? '开' : '关') + '改为' + (patch.allowTenantTtsKey === true ? '开' : '关') + '（关=强制走平台池扣分）', ctx.ip);
          }
          if ('allowSelfRegister' in patch && (patch.allowSelfRegister === true) !== out.prevAllowSelfRegister) {
            store.audit(ctx, '平台', '自助注册开关', patch.allowSelfRegister === true ? '开' : '关', '允许自助注册试用由' + (out.prevAllowSelfRegister ? '开' : '关') + '改为' + (patch.allowSelfRegister === true ? '开' : '关') + '（关=人工模式，账号由平台开通）', ctx.ip);
          }
          return json(res, 200, { code: 200, msg: '平台托管密钥池已更新（密钥加密落盘，租户不可见）', data: {
            aiReady: out.aiReady,
            ttsReady: out.ttsReady,
            allowTenantTtsKey: getPlatformHostedSettings().allowTenantTtsKey,
            allowSelfRegister: getPlatformHostedSettings().allowSelfRegister,
          } });
        }
        /* -------- 自助注册开关（独立接口）--------
         * 为什么单独拎出来：开关以前只藏在「平台托管密钥池」面板里，那个面板要
         * settings.keys —— 运营/运维/客服都看不到，于是「谁能让 APP 出现注册入口」
         * 变成超管专属。开关本身不是密钥，不该和高危密钥绑在一起。 */
        if (p === '/api/platform/register-switch' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'ops.register.switch')) return;
          const sys = store.getMeta('system', {}) || {};
          return json(res, 200, { code: 200, data: {
            allowSelfRegister: selfRegisterOpen(),
            maintenance: sys.maintenance === true,
            // 给界面一句人话，避免运营自己猜「为什么入口还是不显示」
            effective: selfRegisterOpen() && sys.maintenance !== true,
          } });
        }
        if (p === '/api/platform/register-switch' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.register.switch')) return;
          requirePlatform();
          const want = data.allowSelfRegister === true;
          const prev = selfRegisterOpen();
          withTenant(PLATFORM_TENANT, () => {
            // allowSelfRegisterExplicit 让「关」能压过 env 兜底（ZX_ALLOW_SELF_REGISTER=1）
            mergeSettings({ allowSelfRegister: want, allowSelfRegisterExplicit: want });
            saveDB();
          });
          if (want !== prev) {
            store.audit(ctx, '平台', '自助注册开关', want ? '开' : '关',
              '允许自助注册试用由' + (prev ? '开' : '关') + '改为' + (want ? '开' : '关') + '（关=人工模式，账号由平台开通；APP 登录页入口随之显隐）', ctx.ip);
          }
          const sys = store.getMeta('system', {}) || {};
          return json(res, 200, {
            code: 200,
            msg: want ? '已开启自助注册，APP 登录页会出现「免费开通」入口' : '已关闭自助注册，APP 登录页只保留登录',
            data: { allowSelfRegister: selfRegisterOpen(), maintenance: sys.maintenance === true, effective: selfRegisterOpen() && sys.maintenance !== true },
          });
        }
        /* -------- APP 版本发布（平台上下文，壳升级检查与下载页共用同一份配置） -------- */
        if (p === '/api/platform/app-version' && req.method === 'GET') {
          requirePlatform();
          const s = getAppVersionSettings();
          return json(res, 200, { code: 200, data: Object.assign(appVersionLib.normalizeAppVersionConfig(s), {
            appApkUrl: s.appApkUrl || '',
            defaultApkPath: appVersionLib.DEFAULT_APK_PATH,
            downloadPageUrl: publicBaseUrl(req) + '/download',
          }) });
        }
        if (p === '/api/platform/app-version' && req.method === 'POST') {
          requirePlatform();
          const v = appVersionLib.validateAppVersionPatch(data);
          if (!v.ok) return json(res, 400, { code: 400, msg: v.msg });
          // 与合并后现状一起校验：最低支持版本不能高于最新版本号
          const cur = appVersionLib.normalizeAppVersionConfig(getAppVersionSettings());
          const nextCode = v.patch.appVersionCode != null ? v.patch.appVersionCode : cur.versionCode;
          const nextMin = v.patch.appMinSupportedVersionCode != null ? v.patch.appMinSupportedVersionCode : cur.minSupportedVersionCode;
          if (nextMin > nextCode) return json(res, 400, { code: 400, msg: '最低支持版本不能高于最新版本号' });
          if ((('appWebVersion' in v.patch) && v.patch.appWebVersion !== cur.webVersion) ||
              (('appWebChangelog' in v.patch) && v.patch.appWebChangelog !== cur.webChangelog)) {
            v.patch.appWebUpdatedAt = now();
          }
          const out = withTenant(PLATFORM_TENANT, () => {
            const r = mergeSettings(v.patch);
            saveDB();
            return r;
          });
          store.audit(ctx, '平台', 'APP版本发布', 'v' + (v.patch.appVersionName || cur.versionName || '') + ' (' + nextCode + ')', mergeSummary(out).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, msg: 'APP 版本配置已保存', data: buildPublicAppVersion(req) });
        }
        /* -------- 平台白标 OEM 品牌管理（强制平台上下文，防 impersonate 读写错租户） -------- */
        if (p === '/api/platform/brands' && req.method === 'GET') {
          // 品牌只读：订单/租户页要拿品牌名；写操作单独要求 settings.oem
          if (!requirePerm(res, ctx, 'overview.view')) return;
          requirePlatform();
          const brands = withTenant(PLATFORM_TENANT, () => (Array.isArray(DB.brands) ? JSON.parse(JSON.stringify(DB.brands)) : []))
            .map((b) => Object.assign({}, b, { supportContact: brandLib.cleanSupportContact(b.supportContact), supportQrUrl: brandLib.cleanSupportQrUrl(b.supportQrUrl), packages: brandLib.effectivePackages(b) }));
          return json(res, 200, { code: 200, data: { items: brands, defaultBrand: brandLib.defaultBrand() } });
        }
        if (p === '/api/platform/brands' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'settings.oem')) return;
          requirePlatform();
          const br = brandLib.normalizeBrand(data);
          const dup = withTenant(PLATFORM_TENANT, () => {
            if (!Array.isArray(DB.brands)) DB.brands = [];
            if (DB.brands.some((x) => x.code === br.code)) return true;
            DB.brands.unshift(br);
            saveDB();
            return false;
          });
          if (dup) return json(res, 400, { code: 400, msg: '品牌编码已存在：' + br.code });
          store.audit(ctx, '平台', '新增OEM品牌', br.name, `${br.code} / ${br.domain || '-'}`, ctx.ip);
          return json(res, 200, { code: 200, msg: 'OEM 品牌已创建', data: br });
        }
        const brMatch = p.match(/^\/api\/platform\/brands\/([^/]+)$/);
        if (brMatch) {
          if (!requirePerm(res, ctx, req.method === 'DELETE' ? 'settings.oem' : 'settings.oem')) return;
          const bid = decodeURIComponent(brMatch[1]);
          const out = withTenant(PLATFORM_TENANT, () => {
            if (!Array.isArray(DB.brands)) DB.brands = [];
            const idx = DB.brands.findIndex((x) => x.id === bid || x.code === bid);
            if (idx < 0) return { notFound: true };
            if (req.method === 'PATCH') {
              const updated = brandLib.normalizeBrand(data, DB.brands[idx]);
              DB.brands[idx] = updated;
              saveDB();
              return { updated: JSON.parse(JSON.stringify(updated)) };
            }
            if (req.method === 'DELETE') {
              const removed = DB.brands.splice(idx, 1)[0];
              saveDB();
              return { removed: { name: removed.name, code: removed.code } };
            }
            return { methodNotAllowed: true };
          });
          if (out.notFound) return json(res, 404, { code: 404, msg: 'OEM 品牌不存在' });
          if (out.updated) {
            store.audit(ctx, '平台', '修改OEM品牌', out.updated.name, out.updated.code, ctx.ip);
            return json(res, 200, { code: 200, msg: 'OEM 品牌已更新', data: out.updated });
          }
          if (out.removed) {
            store.audit(ctx, '平台', '删除OEM品牌', out.removed.name, out.removed.code, ctx.ip);
            return json(res, 200, { code: 200, msg: '已删除' });
          }
          return json(res, 405, { code: 405, msg: '方法不支持' });
        }
        if (p === '/api/platform/tenants' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'tenant.create')) return;
          const r = platformCreateTenant(data);
          store.audit(ctx, '平台', '开通租户', r.tenant.name, r.admin.username, ctx.ip);
          return json(res, 200, { code: 200, msg: '租户已开通', data: r.tenant });
        }
        const tMatch = p.match(/^\/api\/platform\/tenants\/([^/]+)(\/[a-z-]+)?$/);
        if (tMatch) {
          if (!requirePerm(res, ctx, 'tenant.read')) return;
          const tid = tMatch[1], sub = tMatch[2] || '';
          const t = store.getTenant(tid);
          if (!t) return json(res, 404, { code: 404, msg: '租户不存在' });

          if (!sub && req.method === 'PATCH') {
            if (!requirePerm(res, ctx, 'tenant.write')) return;
            const patch = {};
            ['name', 'plan', 'status', 'brandId', 'trialEndsAt', 'expireAt', 'note', 'contact'].forEach(k => { if (k in data) patch[k] = data[k]; });
            if (tid === PLATFORM_TENANT && 'status' in patch && patch.status !== '正常') throw new Error('平台租户不可停用');
            const out = store.updateTenant(tid, patch);
            store.audit(ctx, '平台', '调整租户', out.name, JSON.stringify(redactAuditValue(patch)).slice(0, 200), ctx.ip);
            return json(res, 200, { code: 200, msg: '已更新', data: out });
          }
          if (!sub && req.method === 'DELETE') {
            if (!requirePerm(res, ctx, 'tenant.delete')) return;
            store.deleteTenant(tid);
            store.audit(ctx, '平台', '删除租户', t.name, '', ctx.ip);
            return json(res, 200, { code: 200, msg: '已删除' });
          }
          if (sub === '/reset-admin' && req.method === 'POST') {
            if (!requirePerm(res, ctx, 'tenant.write')) return;
            const pwd = String(data.password || '');
            const target = withTenant(tid, () => {
              const admin = (DB.users || []).find(x => x.role === '企业管理员') || (DB.users || [])[0];
              return admin ? JSON.parse(JSON.stringify(admin)) : null;
            });
            if (!target) throw new Error('该租户还没有管理员账号');
            const chk = pol.analyzePassword(pwd, { username: target.username, brand: t.name, role: target.role });
            if (!chk.ok) throw new Error('新密码不符合要求：' + pol.explain(chk));
            const done = withTenant(tid, () => {
              const admin = (DB.users || []).find(x => x.id === target.id);
              admin.password = hashPwd(pwd);
              admin.pwdChangedAt = '';
              admin.pwdMustChange = true;   // 平台知道的口令，客户下次登录必须自己改
              saveDB();
              store.deleteUserSessions(admin.id);
              return admin.username;
            });
            store.audit(ctx, '平台', '重置管理员密码', t.name, done, ctx.ip);
            return json(res, 200, { code: 200, msg: '已重置，账号：' + done + '（该账号下次登录需重新设置密码）' });
          }
          if (sub === '/enter' && req.method === 'POST') {
            if (!requirePerm(res, ctx, 'tenant.enter')) return;
            const tk = store.createSession({ userId: ctx.userId, tenantId: PLATFORM_TENANT, impersonate: tid, ip: ctx.ip });
            store.audit(ctx, '平台', '进入租户', t.name, '', ctx.ip);
            return json(res, 200, { code: 200, msg: '已切换', data: { token: tk, tenant: t } });
          }
          return json(res, 405, { code: 405, msg: '方法不支持' });
        }

        /* -------- 全站订单核销（线下收款）：与支付回调同一条入账路径，天然幂等 -------- */
        if (p === '/api/platform/orders/settle' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'money.order.settle')) return;
          const tid = String(data.tenantId || '');
          const orderNo = String(data.orderNo || '').trim();
          if (!tid || !orderNo) return json(res, 400, { code: 400, msg: '缺少 tenantId 或 orderNo' });
          const t = store.getTenant(tid);
          if (!t) return json(res, 404, { code: 404, msg: '租户不存在' });
          const ord = withTenant(tid, () => {
            const o = (DB.orders || []).find((x) => x.orderNo === orderNo || x.id === orderNo);
            return o ? JSON.parse(JSON.stringify(o)) : null;
          });
          if (!ord) return json(res, 404, { code: 404, msg: '订单不存在：' + orderNo });
          if (ord.status === 'paid') return json(res, 400, { code: 400, msg: '该订单已核销，请勿重复操作' });
          const settled = settleOrderInTenant(tid, orderNo, String(data.tradeNo || ('OFFLINE_' + uid().toUpperCase())).slice(0, 100), 'offline');
          store.audit({ tenantId: tid, userId: ctx.userId, username: ctx.username, role: ctx.role },
            '平台', '线下核销订单', t.name + ' / ' + orderNo,
            '¥' + ord.amountYuan + ' ' + (data.note || '') + '（操作人：' + ctx.username + '）', ctx.ip);
          platformDigestCache.at = 0;
          return json(res, 200, {
            code: 200,
            msg: '已核销：' + ord.title + ' ¥' + ord.amountYuan + '，客户额度已到账',
            data: settled,
          });
        }

        /* -------- 平台公告群发（P0）：落全局表，按人群下发，不污染各租户 notices -------- */
        if (p === '/api/platform/announcements' && req.method === 'GET') {
          if (!requirePerm(res, ctx, 'ops.announce')) return;
          return json(res, 200, { code: 200, data: { items: store.listAnnouncements(100) } });
        }
        if (p === '/api/platform/announcements' && req.method === 'POST') {
          if (!requirePerm(res, ctx, 'ops.announce')) return;
          const title = String(data.title || '').trim();
          const content = String(data.content || '').trim();
          if (title.length < 2) return json(res, 400, { code: 400, msg: '请填写公告标题（至少 2 个字）' });
          if (!content) return json(res, 400, { code: 400, msg: '请填写公告正文' });
          const audience = ['all', 'trial', 'paid', 'selected'].includes(String(data.audience)) ? String(data.audience) : 'all';
          const allTenants = store.listTenants().filter((t) => t.id !== PLATFORM_TENANT && t.status === '正常');
          let targets = '';
          let delivered = 0;
          if (audience === 'selected') {
            // 前端多选框可能把数组直接 POST 上来，两种形态都接
            const rawTargets = Array.isArray(data.targets) ? data.targets.join(',') : String(data.targets || '');
            const ids = rawTargets.split(',').map((x) => x.trim()).filter(Boolean);
            const valid = ids.filter((id) => allTenants.some((t) => t.id === id));
            if (!valid.length) return json(res, 400, { code: 400, msg: '请选择至少一个接收租户' });
            targets = valid.join(',');
            delivered = valid.length;
          } else {
            delivered = allTenants.filter((t) => {
              if (audience === 'trial') return t.plan === '试用';
              if (audience === 'paid') return isPaidPlan(t.plan);
              return true;
            }).length;
          }
          const item = store.createAnnouncement({
            title, content,
            level: ['普通', '重要', '紧急'].includes(String(data.level)) ? String(data.level) : '普通',
            audience, targets, delivered, createdBy: ctx.username,
          });
          store.audit(ctx, '平台', '群发公告', item.title, '送达 ' + delivered + ' 个租户 / 人群 ' + audience, ctx.ip);
          return json(res, 200, { code: 200, msg: '公告已发布，送达 ' + delivered + ' 个租户', data: item });
        }
        const annMatch = p.match(/^\/api\/platform\/announcements\/([^/]+)$/);
        if (annMatch && req.method === 'DELETE') {
          if (!requirePerm(res, ctx, 'ops.announce')) return;
          const ann = store.getAnnouncement(decodeURIComponent(annMatch[1]));
          if (!ann) return json(res, 404, { code: 404, msg: '公告不存在' });
          store.deleteAnnouncement(ann.id);
          store.audit(ctx, '平台', '撤回公告', ann.title, '原送达 ' + ann.delivered + ' 个租户', ctx.ip);
          return json(res, 200, { code: 200, msg: '已撤回' });
        }
        /* 登录用户（含租户侧）拉取本租户可见的平台公告 */
        if (p === '/api/announcements' && req.method === 'GET') {
          const target = store.getTenant(ctx.dataTenant) || store.getTenant(ctx.tenantId);
          return json(res, 200, { code: 200, data: { items: store.announcementsFor(target || {}) } });
        }

        /* -------- 审计日志（租户看自己，平台看全部，支持筛选 + 导出） -------- */
        if (p === '/api/audit' && req.method === 'GET') {
          const isPlat = ctx.tenantId === PLATFORM_TENANT;
          if (isPlat && !requirePerm(res, ctx, 'ops.audit.read')) return;
          if (!isPlat && !isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可查看审计日志' });
          const out = store.queryAudit({
            // 非平台账号强制限定本租户，忽略前端传来的 tenantId
            tenantId: isPlat ? (u.searchParams.get('tenantId') || '') : ctx.dataTenant,
            q: u.searchParams.get('q') || '',
            module: u.searchParams.get('module') || '',
            action: u.searchParams.get('action') || '',
            role: u.searchParams.get('role') || '',
            username: u.searchParams.get('username') || '',
            from: u.searchParams.get('from') || '',
            to: u.searchParams.get('to') || '',
            limit: u.searchParams.get('limit') || 300,
            offset: u.searchParams.get('offset') || 0,
          });
          // 租户 id → 企业名（平台视角要能直接看出是哪个客户）
          const names = {};
          for (const t of store.listTenants()) names[t.id] = t.name;
          out.items = out.items.map((r) => Object.assign({}, r, { tenantName: names[r.tenantId] || (r.tenantId === PLATFORM_TENANT ? '平台控制台' : (r.tenantId || '-')) }));
          if (isPlat) out.authz = platformAuthz(ctx);
          return json(res, 200, { code: 200, data: out });
        }
        if (p === '/api/audit/export.csv' && req.method === 'GET') {
          const isPlat = ctx.tenantId === PLATFORM_TENANT;
          if (isPlat && !requirePerm(res, ctx, 'ops.audit.export')) return;
          if (!isPlat && !isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可导出审计日志' });
          const out = store.queryAudit({
            tenantId: isPlat ? (u.searchParams.get('tenantId') || '') : ctx.dataTenant,
            q: u.searchParams.get('q') || '',
            module: u.searchParams.get('module') || '',
            action: u.searchParams.get('action') || '',
            role: u.searchParams.get('role') || '',
            username: u.searchParams.get('username') || '',
            from: u.searchParams.get('from') || '',
            to: u.searchParams.get('to') || '',
            limit: 5000,
          });
          const names = {};
          for (const t of store.listTenants()) names[t.id] = t.name;
          const rows = out.items.map((r) => Object.assign({}, r, { tenantName: names[r.tenantId] || (r.tenantId === PLATFORM_TENANT ? '平台控制台' : (r.tenantId || '-')) }));
          store.audit(ctx, '审计', '导出审计日志', '共 ' + out.total + ' 条匹配', '导出 ' + rows.length + ' 条', ctx.ip);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent('审计日志_' + new Date().toISOString().slice(0, 10) + '.csv') + '"',
            'Cache-Control': 'no-store'
          });
          return res.end(insights.auditCSV(rows));
        }

        /* -------- v2.6 P1-5 逐段改写流式版（SSE） --------
         * 与 rewriteParagraph 同一逻辑、同一计费（3 算力），只是用 text/event-stream
         * 把模型增量逐段推给前端；模型不支持流式或失败时，服务端自动回落非流式
         * 一次性返回，并在首个事件里标明 stream:false，绝不谎称“流式成功”。
         * 注意：res.on('finish') 的日志钩子只记状态码，不记流式正文。 */
        if (p === '/api/action/rewriteParagraphStream' && req.method === 'POST') {
          const full = String(data.text || data.content || '').trim();
          if (!full) return json(res, 400, { code: 400, msg: '请提供要改写的话术全文' });
          const segs = full.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
          const paras = segs.length > 1 ? segs : live.segmentSemantic(full, 300);
          const idx = Number(data.paragraphIndex);
          if (!Number.isInteger(idx) || idx < 0 || idx >= paras.length) {
            return json(res, 400, { code: 400, msg: '段落序号无效：共 ' + paras.length + ' 段，序号应在 0-' + (paras.length - 1) + ' 之间' });
          }
          try { charge('算力', 3, 'AI 逐段改写', '文本生成'); } catch (e) { return json(res, 400, { code: 400, msg: e.message || '算力不足' }); }
          const target = paras[idx];
          const rw = ai.describeRewrite();
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*',
          });
          const send = (obj) => { try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (e) { /* 客户端已断开 */ } };
          send({ type: 'meta', paragraphIndex: idx, paragraphCount: paras.length, sourceMode: rw.sourceMode, sourceLabel: rw.sourceLabel, hostedAvailable: rw.hostedAvailable, model: rw.model || '' });
          const streamed = await ai.chatStream({
            system: ai.SYS.script,
            user: `产品/主题：${data.product || '未指定'}\n下面是直播话术的其中一段（第 ${idx + 1}/${paras.length} 段），请只改写这一段，保留原意与关键信息（价格、卖点、数字不改），改得更适合直播口播、更有互动感，控制在原文篇幅的 0.8-1.2 倍，只输出改写后的这一段，不要输出其它段：\n\n${target}`,
            onDelta: (delta, fullSoFar) => send({ type: 'delta', delta, full: fullSoFar }),
          });
          if (streamed) {
            const replaced = paras.slice(); replaced[idx] = streamed;
            const audit = live.auditText(streamed);
            send({ type: 'done', stream: true, content: streamed, fullText: replaced.join('\n\n'), source: 'ai', sourceMode: rw.sourceMode, sourceLabel: rw.sourceLabel, risk: audit, notice: '已改写第 ' + (idx + 1) + ' 段（共 ' + paras.length + ' 段），其余段未改动。' + live.riskReport(audit) });
          } else {
            // 流式不可用：本地模板一次性返回，并明确标注 stream:false
            const loc = live.rewrite([{ key: 'p', name: '段', text: target }], 'sentence', 'para|' + idx + '|' + target.length);
            const content = (loc[0] && loc[0].text) || target;
            const replaced = paras.slice(); replaced[idx] = content;
            const audit = live.auditText(content);
            send({ type: 'done', stream: false, streamFallback: true, content, fullText: replaced.join('\n\n'), source: 'local', sourceMode: 'local', sourceLabel: rw.sourceLabel, risk: audit, notice: '流式改写不可用（' + (ai.chat && ai.chat.lastError ? ai.chat.lastError : '模型未配置或网关不支持流式') + '），已用本地规则一次性改写该段。' + live.riskReport(audit) });
          }
          return res.end();
        }

        /* -------- 业务动作 -------- */
        const m = p.match(/^\/api\/action\/([^/]+)$/);
        if (m && req.method === 'POST') {
          const name = m[1];
          if (OFFLINE_ACTIONS.has(name)) {
            return json(res, 404, { code: 404, msg: '该功能已下线（本版本只提供直播语音能力）' });
          }
          if (ADMIN_ONLY_ACTIONS.has(name) && !isAdmin(ctx.role)) {
            return json(res, 403, { code: 403, msg: '该操作仅管理员可执行' });
          }
          // 重置演示数据会整租户覆盖业务数据：仅平台超管可执行（租户管理员也不行），防误触/滥用
          if (name === 'resetDemo' && ctx.tenantId !== PLATFORM_TENANT) {
            return json(res, 403, { code: 403, msg: '重置演示数据仅平台超管可执行' });
          }
          // 生卡/发位卡凭空产生额度：仅平台超管，商家管理员自生自兑是白嫖
          if (PLATFORM_OWNER_ONLY_ACTIONS.has(name) && !isPlatformOwner(ctx)) {
            store.audit(ctx, '安全', '拒绝生卡', name, '非平台超管尝试' + (name === 'generatePackageCards' ? '生成套餐码' : (name === 'generateCardKeys' ? '生成卡密' : '派发直播位卡')) + '，已拒绝', ctx.ip);
            return json(res, 403, { code: 403, msg: '生成卡密/套餐码/派发直播位卡仅平台超管可执行，商家请兑换平台发放的卡密' });
          }
          const out = await handleAction(name, data, req);
          store.audit(ctx, '动作', name, String(data.id || data.title || data.word || ''), JSON.stringify(redactAuditValue(data)).slice(0, 300), ctx.ip);
          return json(res, 200, { code: 200, data: out });
        }

        /* -------- v2.6 P1-1 话术历史记录：独立页数据 + 清空 --------
         * 保留期 90 天，以服务端时间（Date.now()）为准；过期记录在读取时
         * 由服务端直接清理，前端只按返回的 total / retentionDays / serverNow
         * 展示，不自己算保留期。清空删全部话术库记录（与话术库同一集合）。 */
        if (p === '/api/scripts/history' && req.method === 'GET') {
          const h = scriptHistory.filterScriptHistory(DB.scripts || [], Date.now());
          if (h.expiredIds.length) {
            const drop = new Set(h.expiredIds);
            DB.scripts = (DB.scripts || []).filter((s) => !drop.has(s.id));
            saveDB();
          }
          return json(res, 200, {
            code: 200,
            data: { total: h.total, retentionDays: h.retentionDays, serverNow: h.serverNow, pruned: h.expiredCount, items: h.items },
          });
        }
        if (p === '/api/scripts/history' && req.method === 'DELETE') {
          const cleared = (DB.scripts || []).length;
          DB.scripts = [];
          saveDB();
          store.audit(ctx, '话术库', '清空话术历史', '', '清空 ' + cleared + ' 条', ctx.ip);
          return json(res, 200, { code: 200, msg: '已清空话术历史记录', data: { cleared } });
        }

        /* -------- 通用 CRUD（自动限定在当前租户内） -------- */
        const parts = p.split('/').filter(Boolean);
        const coll = parts[1], id = parts[2];
        if (coll && OFFLINE_COLLS.has(coll)) {
          return json(res, 404, { code: 404, msg: '该模块已下线（本版本只提供直播语音能力）' });
        }
        if (!coll || !Array.isArray(DB[coll])) return json(res, 404, { code: 404, msg: '资源不存在' });
        // 平台子管理员（运营/客服/运维）只走平台接口，不允许借通用 CRUD 直接写平台租户数据；
        // 平台超管仍可按需直接维护平台库。
        if (ctx.tenantId === PLATFORM_TENANT && ctx.role !== padmin.ROLE_OWNER
          && ['POST', 'PUT', 'DELETE'].includes(req.method)) {
          return json(res, 403, { code: 403, msg: '当前平台角色无直接写库权限，请使用平台控制台操作' });
        }
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && ADMIN_ONLY_COLLS.has(coll) && !isAdmin(ctx.role)) {
          return json(res, 403, { code: 403, msg: '仅管理员可管理账号' });
        }
        // 账本/卡密/位卡禁止租户直写：新增收入流水等于直接给自己加余额
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && PLATFORM_OWNER_ONLY_WRITE_COLLS.has(coll) && !isPlatformOwner(ctx)) {
          store.audit(ctx, '安全', '拒绝直写账本', coll, req.method + ' /api/' + coll + (id ? '/' + id : '') + ' 非平台超管直写，已拒绝', ctx.ip);
          return json(res, 403, { code: 403, msg: '账本/卡密/直播位卡不允许直接修改，额度请通过购买套餐、兑换卡密或联系平台调整' });
        }
        if (req.method === 'GET') return json(res, 200, { code: 200, data: sanitizeColl(coll, DB[coll]) });
        if (req.method === 'POST') {
          // 走统一合并：外部传进来的 id / createdAt 一律忽略，类型按 schema 归一
          const r = mergeWrite({}, data, coll);
          const item = Object.assign({ id: uid(), createdAt: now() }, r.record);
          DB[coll].unshift(item); saveDB();
          store.audit(ctx, coll, '新增', item.id, mergeSummary(r).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, data: item, ignored: r.ignored });
        }
        if (req.method === 'PUT' && id) {
          const item = DB[coll].find(x => x.id === id);
          if (!item) return json(res, 404, { code: 404, msg: '记录不存在' });
          // 局部更新：未提交的键保留、嵌套对象递归合并、空串不冲掉布尔/数字
          const r = mergeWrite(item, data, coll);
          Object.assign(item, r.record, { updatedAt: now() }); saveDB();
          store.audit(ctx, coll, '修改', id, mergeSummary(r).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, data: item, changed: r.changes.map(c => c.key), ignored: r.ignored });
        }
        if (req.method === 'DELETE' && id) {
          const arr = DB[coll];
          if (!arr.some(x => x.id === id)) return json(res, 404, { code: 404, msg: '记录不存在' });
          DB[coll] = arr.filter(x => x.id !== id); saveDB();
          store.audit(ctx, coll, '删除', id, '', ctx.ip);
          return json(res, 200, { code: 200, msg: '删除成功' });
        }
        return json(res, 405, { code: 405, msg: '方法不支持' });
      } catch (e) {
        const code = e.status || 400;
        return json(res, code, { code, msg: e.message || '服务器错误' });
      }
    });
  } catch (e) {
    const code = e.status || 400;
    fileLog.error('http', req.method + ' ' + p + ' 处理异常：' + String(e && e.stack ? e.stack : e).slice(0, 600));
    return json(res, code, { code, msg: e.message || '请求处理失败' });
  }
});

/**
 * WebSocket 升级：/ws/live
 * HTTPS 反代（lib/https-proxy.js）已原生转发 upgrade，所以浏览器走 8443 时
 * 握手会原样透传到这里的 8789，无需额外配置。
 * 注意：握手本身不校验身份，鉴权放在第一帧 ready（token + taskId）。
 */
wsLib.attachWS(server, {
  path: protocol.describe().wsPath,
  secret: PROXY_SECRET || '',
  heartbeatMs: protocol.TIMING.HEARTBEAT_MS,
  log: (s) => { if (process.env.LIVE_WS_DEBUG === '1') console.log('[ws] ' + s); },
  onConnection: (conn) => liveHub.attach(conn),
});

/** 云播控巡检：低水位预推、重连超时、单条卡死检测 */
const hubTicker = setInterval(() => {
  liveHub.tick().catch(e => console.error('[live-hub] tick: ' + e.message));
}, Number(process.env.LIVE_HUB_TICK_MS) || 5000);
if (hubTicker.unref) hubTicker.unref();

/** 自动排班 & 分时段话术策略巡检：每 15 秒扫一次 */
const scheduleTicker = setInterval(() => {
  runLiveSchedulerTick(Date.now());
}, Number(process.env.LIVE_SCHEDULE_TICK_MS) || 15000);
if (scheduleTicker.unref) scheduleTicker.unref();

// 每日自动备份（独立子进程，默认 03:00；BACKUP_ENABLED=0 可关）
const backupJob = startBackupScheduler();

server.listen(PORT, HOST, () => {
  const s = store.stats();
  fileLog.info('server', '智讯云播 v' + PRODUCT_VERSION + ' 已启动，监听 ' + HOST + ':' + PORT + '，租户 ' + s.tenants + ' 个 / 记录 ' + s.docs + ' 条');
  console.log('');
  console.log('智讯云播 Zhixun LiveCloud v' + PRODUCT_VERSION + ' 已启动');
  console.log('监听地址：' + HOST + ':' + PORT + (HOST === '0.0.0.0' ? '（局域网可直接访问，仅建议内网调试）' : '（仅本机，外部需经 HTTPS 反代）'));
  if (PROXY_SECRET) {
    const hp = String(process.env.HTTPS_PORT || process.env.PUBLIC_PORT || '');
    const entry = 'https://127.0.0.1' + (hp && hp !== '443' ? ':' + hp : '') + '/';
    console.log('本机访问：' + entry + '（必须走 HTTPS 入口）');
    console.log('          ⚠ 直连 http://127.0.0.1:' + PORT + ' 会返回 403「请通过 HTTPS 入口访问」，这是反代密钥校验在起作用，不是故障');
    console.log('健康检查：http://127.0.0.1:' + PORT + '/api/health（唯一豁免直连的探活接口）');
  } else {
    console.log('本机访问：http://127.0.0.1:' + PORT);
    console.log('健康检查：http://127.0.0.1:' + PORT + '/api/health');
  }
  console.log('数据文件：' + DB_FILE + '  租户 ' + s.tenants + ' 个 / 记录 ' + s.docs + ' 条');
  console.log('平台超管：admin' + (INITIAL_ADMIN_PASSWORD === '123456' ? '（初始口令 123456，首次登录必须修改）' : '（口令见 INITIAL_ADMIN_PASSWORD）'));
  if (store.getTenant('t-demo')) console.log('演示租户：demo / 123456（首次登录必须修改）');
  if (PROXY_SECRET) console.log('反代校验：已启用（只接受带 X-Proxy-Secret 的请求）');
  console.log('云播控 WS：ws(s)://<host>' + protocol.describe().wsPath + '  （播放器 /player.html）');
  {
    const st = tenantSettings(PLATFORM_TENANT);
    console.log('TTS：' + (tts.configured(st) ? '已配置（' + (st.ttsProvider || '') + '），可合成音频' : '未配置，播报按纯文本降级（播放器用本地语音朗读）'));
    console.log('音色复刻：' + (voiceClone.realCapable(st) ? '真实复刻已就绪（' + (st.ttsProvider || '') + '）' : '演示模式（配置 TTS key 后可真实复刻）'));
    console.log('复刻轮询：' + (voicePoller ? ('每 ' + Math.round(voicePoller.intervalMs / 1000) + ' 秒自动查状态') : '已关闭（VOICE_POLLER=0）'));
  }
  // 上线体检：证书与加密是两条最容易漏的硬门槛，启动就把结论打出来
  console.log('字段加密：' + (secretBox.ready
    ? '已启用（来源 ' + secretBox.source + '，指纹 ' + secretBox.fingerprint + '）'
    : '⚠ 未启用（没拿到密钥，密钥字段将明文落盘）'));
  const cr = certReport();
  console.log('HTTPS 证书：' + cr.brief);
  if (cr.status !== 'ok' && cr.advice && cr.advice.length) console.log('           → ' + cr.advice[0]);
  if (backupJob.info.enabled) {
    console.log('自动备份：每天 ' + String(backupJob.info.hour).padStart(2, '0') + ':' + String(backupJob.info.minute).padStart(2, '0') +
      ' → ' + (process.env.BACKUP_DIR || path.join(ROOT, 'backups')) + '（下次 ' + new Date(backupJob.info.nextAt).toLocaleString('zh-CN', { hour12: false }) + '）');
  } else {
    console.log('自动备份：已关闭（BACKUP_ENABLED=0）');
  }
  if (HOST === '0.0.0.0') console.log('⚠ 当前是明文 HTTP 且对外监听，正式环境请改用：node scripts/start-all.js');
  else console.log('提示：对外提供服务请用 node scripts/start-all.js（HTTPS 反代 + 后端一起起）');
  console.log('');
});

