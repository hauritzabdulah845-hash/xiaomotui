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
const { startVoiceClonePoller } = require('./lib/voice-clone-poller');
const protocol = require('./lib/live-protocol');
const interaction = require('./lib/interaction');
const hubLib = require('./lib/live-hub');
const wsLib = require('./lib/ws-server');
const liveAi = require('./lib/live-ai');
const audioFrag = require('./lib/audio-fragment');
const brandLib = require('./lib/brand');
const payLib = require('./lib/payment');
const clientPackager = require('./lib/client-packager');
const barrageCol = require('./lib/barrage-collector');
const liveSchedule = require('./lib/live-schedule');
const pwdRec = require('./lib/password-recovery');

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

const OFFLINE_ACTIONS = new Set([
  'generateCopy', 'generatePortrait', 'checkIndexing', 'autoIndexing', 'shareIndexing',
  'generateOpinion', 'regenerateOpinion', 'cancelOpinion', 'generateImage',
  'executePublish', 'executeAcq', 'executeMatrix', 'distillKeywords', 'explodeVideo',
  'generateVideo', 'collectTenders', 'collectMap', 'exportSelected', 'importRows',
  'sendEmail', 'publishSite', 'qrLink', 'pauseTask', 'generateMaterialCopy',
  'syncIndustryResource', 'exportQA', 'importQA', 'spawnAcq', 'executeClip',
  'generateHotArticle', 'submitStateMedia', 'verifyIdentity',
]);

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const LEGACY_JSON = path.join(DATA_DIR, 'db.json');   // 旧版单文件数据，仅用于一次性迁移
const DB_FILE = path.join(DATA_DIR, 'omnigrowth.db');
const PORT = Number(process.env.PORT || 8787);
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
  const d = {
    meta: { version: '1.2.0', createdAt: now(), name: '智讯云播 Zhixun LiveCloud · 直播语音版' },
    users: [
      { id: uid(), username: 'admin', password: hashPwd(INITIAL_ADMIN_PASSWORD), name: '系统管理员', role: '超级管理员', status: '启用', phone: '', email: '', recoveryCodeHashes: [], recoveryCodesUpdatedAt: '', createdAt: now(), pwdChangedAt: '', pwdMustChange: true }
    ],
    settings: {
      platformName: '智讯云播', slogan: '智讯云播 · 让每场直播都成为增长引擎', domain: '', contact: '',
      theme: 'light', industry: '企业服务', serviceExpire: day(365),算力单价: 1, defaultSeatQuota: 100,
      douyinClientKey: '', douyinClientSecret: '', douyinRedirectUri: '', douyinScope: 'user_info', douyinMock: false,
      aiReplyMergeEnabled: false, aiReplyMergeWindowMs: 3000, aiReplyMergeMaxItems: 3,
      aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
      allowPlatformKeyPool: true,
      // TTS / 真实音色复刻（留空 = 演示模式，播报降级为浏览器朗读）
      ttsProvider: '', ttsBaseUrl: '', ttsApiKey: '', ttsModel: '',
      ttsVoice: '', ttsFormat: 'mp3', ttsTimeoutMs: 12000, ttsRetries: 2,
      voiceCloneTargetModel: 'cosyvoice-v3.5-flash',
      // 商业化支付通道（留空 = 沙箱模拟支付）
      payProvider: 'mock', payAppId: '', payPublicKey: '', payPrivateKey: '',
      payWebhookSecret: '', payNotifyUrl: '', payMockEnabled: true,
      // 四维屏蔽防线（问题词/回复词/屏蔽用户/主播自发回避昵称）
      blockedQuestionWords: [], blockedReplyWords: [], blockedUsers: [], hostNicknames: [],
    },
    companies: [
      { id: uid(), name: '成都云帆科技有限公司', industry: '教育培训', profile: '专注企业数字化营销培训，服务中小微企业超过 500 家。', tags: '数字化营销,企业培训', status: '已生成', createdAt: now() },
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
      { id: uid(), name: '主播-晓雅', role: '主播', gender: '女声', language: '中文', dialect: '普通话', duration: '8秒', engine: '系统内置', scope: '私密', mode: 'builtin', provider: '', providerVoiceId: '', status: '训练完成', createdAt: now() }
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
      { id: uid(), scene: '带货直播', product: '企业数字化营销课程', content: '【开场】欢迎来到直播间，今天给大家带来一套真正能落地的数字化营销方法……【互动】想要资料的扣1……【逼单】今晚下单附赠私域答疑群名额……', createdAt: now() }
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
      { id: uid(), account: '云帆企业号', customer: '王女士', direction: '收到', content: '请问课程什么时候开课？', intent: '高意向', createdAt: now() },
      { id: uid(), account: '云帆企业号', customer: '王女士', direction: '发送', content: '今晚8点正式开课，点击链接可预约席位。', intent: '高意向', createdAt: now() }
    ],
    qa: [
      { id: uid(), question: '课程有效期多久？', answer: '课程永久有效，可反复观看，并享受后续更新。' },
      { id: uid(), question: '是否支持企业内训？', answer: '支持，可联系客服定制企业内训方案。' }
    ],
    miniweb: [
      { id: uid(), key: 'companyName', value: '成都云帆科技有限公司', note: '公司名称' },
      { id: uid(), key: 'phone', value: '400-888-1234', note: '联系电话' },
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
      { id: uid(), brand: '云帆科技', competitor: '竞品A', status: '已完成', summary: '品牌声量稳步上升，主要集中在数字化营销与AI直播话题，建议加强短视频渠道内容密度。', createdAt: now() }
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
      { id: uid(), name: '云帆企业号直播间', scene: '带货直播', status: '未开播', planTime: '', remark: '主力直播位', createdAt: now() }
    ],
    /* 开播任务：一条任务 = 一个直播位 + 一套话术 + 一套播控参数 */
    liveTasks: [
      {
        id: uid(), name: '早场带货 · 榨汁杯', seatId: '', platform: '抖音',
        liveUrl: 'https://live.douyin.com/000000000', roomId: '000000000',
        scriptId: '', status: '未开播', mode: '全自动',
        language: '中文', dialect: '普通话',
        stream: [
          { key: 'p1', name: '开场暖场', text: '欢迎来到直播间，新来的朋友先点个关注，今天这场我们只讲三件事：怎么选、怎么用、怎么省。', minutes: 0, loop: false },
          { key: 'p2', name: '产品讲解', text: '这款便携榨汁杯三十秒出汁，杯体可拆洗，充一次电能用一整天。', minutes: 2, loop: false },
          { key: 'p3', name: '卖点循环', text: '再讲一遍：三十秒出汁、可拆洗、满电一天，今天下单还送便携袋。', minutes: 1, loop: true },
          { key: 'p4', name: '互动引导', text: '想要细节的朋友扣个 1，我把杯口、刀头、续航都拆开给你看。', minutes: 0, loop: false },
          { key: 'p5', name: '收尾逼单', text: '福利价只到今晚十二点，拍下备注「直播」再加送一年保修。', minutes: 0, loop: false }
        ],
        voice: { anchor: '', partners: [], rotateMinutes: 15 },
        tellTime: { enabled: true, style: '完整', intervalMinutes: 0, template: '', quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0 },
        insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
        progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
        createdAt: now()
      }
    ],
    /* 播报流水：话术 / 报时 / 插话 每次进段落都记一条，供复盘 */
    livePlayLogs: [],
    liveSessions: [],
    /* 卡密：兑换直播时长或音频合成字数 */
    cardKeys: [
      { id: uid(), code: 'XM-8F2K-3Q7D', product: '直播时长', quota: 10, unit: '小时', status: '未使用', batch: '演示批次', createdAt: now() },
      { id: uid(), code: 'XM-5T9B-6M1P', product: '合成字数', quota: 50000, unit: '字', status: '未使用', batch: '演示批次', createdAt: now() }
    ],
    liveChats: [
      { id: uid(), room: '云帆企业号直播间', user: '直播间观众', content: '课程适合零基础吗？', direction: '收到', createdAt: now() }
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
    pwdResetRequests: [],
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
    // 密码重置工单队列
    if (!Array.isArray(DB.pwdResetRequests)) { DB.pwdResetRequests = []; changed = true; }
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
    if (DB.settings && DB.settings.voiceCloneTargetModel === undefined) { DB.settings.voiceCloneTargetModel = tts.DEFAULT_ALIYUN_MODEL; changed = true; }
    // 老用户补安全字段：没有「改过密」记录的，一律要求下次登录改密
    for (const u of (DB.users || [])) {
      if (u.pwdMustChange === undefined) { u.pwdMustChange = !u.pwdChangedAt; changed = true; }
      if (u.pwdChangedAt === undefined) { u.pwdChangedAt = ''; changed = true; }
      if (u.phone === undefined) { u.phone = ''; changed = true; }
      if (u.email === undefined) { u.email = ''; changed = true; }
      if (!Array.isArray(u.recoveryCodeHashes)) { u.recoveryCodeHashes = []; changed = true; }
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
    voiceCloneTargetModel: ps.voiceCloneTargetModel || process.env.ZX_VOICE_CLONE_TARGET_MODEL || tts.DEFAULT_ALIYUN_MODEL,
  };
}

/** 解析实际生效的 TTS/克隆配置：租户自配优先，否则自动回落平台托管密钥池（永不向租户前端泄露平台原密钥） */
function resolveTenantTtsSettings(rawSettings, opts) {
  const s = Object.assign({}, rawSettings || {});
  if (tts.configured(s)) {
    return Object.assign({}, s, { _ttsSourceMode: 'tenant' });
  }
  const allowPool = s.allowPlatformKeyPool !== false && !(opts && opts.noFallback);
  if (!allowPool) return Object.assign({}, s, { _ttsSourceMode: 'none' });
  const ps = getPlatformHostedSettings();
  if (tts.configured(ps)) {
    return Object.assign({}, s, {
      ttsProvider: ps.ttsProvider,
      ttsBaseUrl: ps.ttsBaseUrl,
      ttsApiKey: ps.ttsApiKey,
      ttsModel: ps.ttsModel,
      ttsVoice: s.ttsVoice || ps.ttsVoice,
      ttsFormat: s.ttsFormat || ps.ttsFormat || 'mp3',
      voiceCloneTargetModel: s.voiceCloneTargetModel || ps.voiceCloneTargetModel,
      _ttsSourceMode: 'platform',
    });
  }
  return Object.assign({}, s, { _ttsSourceMode: 'none' });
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

async function synthesizeFor(text, opts) {
  const o = opts || {};
  const tid = o.tenantId || PLATFORM_TENANT;
  let settings = {};
  let voice = o.voice;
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
        if (vc && vc.providerVoiceId) voice = vc.providerVoiceId;
        else if (vc && vc.mode === 'demo') voice = vc.id; // 演示音色：交给服务商默认音色兜底
      }
    });
  } catch (e) { return null; }
  if (!tts.configured(settings)) return null;
  const ext = String(settings.ttsFormat || 'mp3').replace(/^\./, '') || 'mp3';

  const r = await tts.synthesize({
    text,
    voice,
    speed: o.speed,
    format: ext,
    language: o.language || '中文',
    dialect: o.dialect || '普通话',
    polyphoneRules: o.polyphoneRules || '',
    dataDir: DATA_DIR,
    config: settings,
  });
  if (!r.ok || !r.file) return null;

  const fname = path.basename(String(r.file));
  // 真实生成（非缓存命中）时：记录合成字数流水并温和扣减「合成字数」（不因余额为 0 阻断正在播的场次）
  if (!o.skipLedger && !r.cached && r.billableChars > 0) {
    try {
      withTenant(tid, () => {
        if (!Array.isArray(DB.syntheticLedgers)) DB.syntheticLedgers = [];
        DB.syntheticLedgers.unshift({
          id: uid(),
          title: '云端 TTS 实时合成（' + (r.provider || '') + '）',
          script: String(text || '').slice(0, 80),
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
function buildProductStream(prod) {
  const p = prod || {};
  const pid = p.id || '';
  const points = (Array.isArray(p.sellingPoints) ? p.sellingPoints : [])
    .map((x) => String(x).replace(/^[0-9]+[.、]\s*/, '')).filter(Boolean);
  const p1 = points[0] || '品质有保障';
  const p2 = points[1] || '性价比很高';
  const p3 = points[2] || '售后无忧';
  const name = p.name || '这款商品';
  const priceLine = p.originPrice > p.price
    ? '原价 ' + p.originPrice + '，今天直播间到手 ' + p.price + ' 元'
    : '直播间到手 ' + p.price + ' 元';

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
        '。喜欢就点小黄车，不喜欢也可以先关注，我每天这个点都在。',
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
  queryClone: (voiceId, settings) => voiceClone.queryClone(voiceId, resolveTenantTtsSettings(settings)),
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
  const trialChars = (b.trial && b.trial.ttsChars) || 20000;

  if (companyName !== '平台控制台') {
    base.voiceClones = [
      { id: uid(), name: '晓雅（甜美女主播）', role: '主播', gender: '女声', language: '中文', dialect: '普通话', engine: '系统内置', scope: '私密', duration: '系统内置', status: '训练完成', createdAt: now() },
      { id: uid(), name: '云帆（沉稳男助播）', role: '助播', gender: '男声', language: '中文', dialect: '普通话', engine: '系统内置', scope: '私密', duration: '系统内置', status: '训练完成', createdAt: now() }
    ];
    base.liveSeats = [
      { id: uid(), name: '1号直播机位（试用）', platform: '抖音', accountName: '待绑定直播间', status: '空闲', hours: trialHours, expiry: new Date(Date.now() + ((b.trial && b.trial.days) || 3) * 86400000).toISOString().slice(0, 10), createdAt: now() }
    ];
    base.products = [
      { id: uid(), name: '夏季冰丝防晒衣（示例商品）', price: 79, unit: '件', status: '在售', sellingPoints: ['UPF50+全波段防晒', '凉感透气不闷汗', '支持7天无理由退换'], notes: '点击可修改为您的真实商品', createdAt: now() }
    ];
    base.autoReplies = [
      { id: uid(), type: '关键词', keyword: '多少钱|价格|优惠', reply: '亲，今天直播间专属优惠价，点左下角小黄车看规格和立减券哦~', enabled: '启用', matchType: '包含', priority: 10, minIntervalSeconds: 12, createdAt: now() },
      { id: uid(), type: '关键词', keyword: '怎么拍|链接|在哪买', reply: '点屏幕下方购物车 1 号链接就能直接拍，现在下单优先安排发货~', enabled: '启用', matchType: '包含', priority: 8, minIntervalSeconds: 12, createdAt: now() },
      { id: uid(), type: '关键词', keyword: '发货|快递|几天到', reply: '今天拍下的订单 48 小时内按顺序发出，支持七天无理由退换~', enabled: '启用', matchType: '包含', priority: 6, minIntervalSeconds: 15, createdAt: now() }
    ];
  }

  base.notices = [{
    id: uid(), title: '欢迎使用 ' + companyName,
    content: '账号已开通！已赠送 ' + trialHours + ' 小时直播时长 + ' + trialChars + ' 合成字数，并预置 2 组主播音色、1 个试用直播位和示例商品。直接点击首页「三步极速开播向导」，30 秒即可开启第一场直播。',
    read: false, createdAt: now()
  }];
  return base;
}

function makeAdmin(username, password, name, role, opts = {}) {
  const phone = opts.phone ? (pwdRec.normalizePhone(opts.phone) || String(opts.phone).trim()) : '';
  const email = opts.email ? (pwdRec.normalizeEmail(opts.email) || '') : '';
  return {
    id: uid(), username, password: hashPwd(password), name, role,
    status: '启用', phone, email, recoveryCodeHashes: [], recoveryCodesUpdatedAt: '',
    createdAt: now(),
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
  store.purgeSessions();
}
bootstrapStore();

/* ---------------- 额度与审计 ---------------- */

/** 当前租户某类额度余额（由流水汇总，不单独存余额字段，避免对不上账） */
function balanceOf(type) {
  return (DB.ledgers || []).filter(l => l.type === type)
    .reduce((s, l) => s + (l.direction === '收入' ? 1 : -1) * Number(l.amount || 0), 0);
}

/** 扣费：余额不足直接抛错，避免白送算力 */
function charge(type, amount, reason) {
  if (!amount) return;
  const bal = balanceOf(type);
  if (bal < amount) throw new Error(`${type}余额不足（当前 ${bal}，本次需要 ${amount}），请到「账户与财务」充值`);
  DB.ledgers.unshift({ id: uid(), type, direction: '支出', amount, reason, createdAt: now() });
}

function audit(action, target, detail) {
  try {
    const ctx = store.context();
    if (ctx) store.audit(ctx, '业务操作', action, target || '', detail || '', ctx.ip || '');
  } catch (e) { /* 审计失败不影响主流程 */ }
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
  const segStream = buildProductStream(prod);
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
  const hours = balanceOf('直播时长');
  if (hours <= 0) throw new Error('直播时长余额为 0，请先购买套餐或兑换卡密再开播');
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
        autoScript = buildProductStream(prod);
        t.stream = autoScript;
        t.productId = prod.id;
        t.activeProductId = prod.id;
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
  if (usedMs > 0) {
    try {
      charge('直播时长', usedHours, '开播消耗（' + Math.max(1, usedMin) + ' 分钟）');
      chargeMsg = '本次消耗 ' + usedHours + ' 小时';
    } catch (e) {
      chargeMsg = '扣费失败：' + e.message;
    }
  }
  if (!Array.isArray(DB.liveSessions)) DB.liveSessions = [];
  const sessRec = {
    id: uid(), taskId: t.id, task: t.name, platform: t.platform || '',
    startedAt, endedAt: new Date(ts).toISOString(),
    billedMs: usedMs, minutes: Math.max(1, usedMin), hours: usedHours,
    status: '已结算', peakSegment: (eng.computeState(t, ts).current || {}).name || '',
    note: chargeMsg.startsWith('扣费失败') ? chargeMsg : '',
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
function completeAcq(task) {
  itemStatusDone(task);
  const names = ['张先生', '李女士', '王经理', '陈总', '刘女士'];
  const n = Math.min(Number(task.count) || 50, 10);
  for (let i = 0; i < n; i++) {
    (DB.customers || (DB.customers = [])).unshift({ id: uid(), name: names[rand(names.length)], platform: task.platform || '抖音', tag: '新线索', phone: '1' + [3,5,7,8,9][rand(5)] + '****' + String(1000 + rand(8999)), address: ['成都', '重庆', '北京', '上海', '广州'][rand(5)], source: task.type || '关键词获客', account: task.account || '', status: '新线索', createdAt: now() });
  }
  logTask('智能获客', task.type || '获客任务', '采集 ' + n + ' 条线索');
}
function itemStatusDone(item) { if (item) { item.status = '已完成'; item.finishedAt = now(); } }
function recoverPending() {
  store.forEachTenant(() => {
    (DB.voiceClones || []).forEach(v => { if (v.status === '训练中') { v.status = '训练完成'; v.finishedAt = now(); } });
    (DB.acqTasks || []).forEach(t => { if (t.status === '执行中') completeAcq(t); });
    (DB.videoGenTasks || []).forEach(v => { if (v.status === '合成中') { v.status = '已完成'; v.finishedAt = now(); } });
    (DB.identity || []).forEach(v => { if (v.status === '审核中') v.status = '已认证'; });
    saveDB();
  });
}
recoverPending();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.webmanifest': 'application/manifest+json; charset=utf-8', '.aac': 'audio/aac', '.webm': 'audio/webm' };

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
function dyBuildAuthUrl() {
  const c = dyConfig();
  if (!c.douyinClientKey || !c.douyinRedirectUri) throw new Error('请先在「抖音授权账号」中配置 ClientKey 与回调地址');
  const state = uid() + uid();
  const ctx = store.context();
  dyStates.set(state, { createdAt: Date.now(), tenantId: ctx ? ctx.dataTenant : PLATFORM_TENANT });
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
function generateOpinion(p) {
  const brand = p.brand || '本品牌';
  const comp = p.competitor || '主要竞品';
  return `【${brand} 舆情分析报告】\n\n一、概览：近7天品牌相关声量${rand(900) + 100}条，正面占比${60 + rand(30)}%，主要讨论集中在产品效果与服务体验。\n二、竞品对比：${comp}声量略高，但内容同质化严重；${brand}在专业内容深度上具备优势。\n三、风险提示：部分用户反馈价格敏感，建议在内容中强化长期价值与案例证明。\n四、行动建议：1）加大短视频渠道内容密度；2）建立关键词舆情周报机制；3）针对高意向评论设置自动回复。`;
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
  let kw;
  if (merged) {
    // 合并模式要逐条匹配再挑最优：把多条拼成一段文本的话，
    // 「精确」和 ^...$ 这类锚定正则永远匹配不上。
    const results = merged.texts.map(t => keywordRules.matchRules(live.normalizeText(t), rules, { scope, dryRun: true }));
    let best = null;
    for (const r of results) if (r.hit && (!best || keywordRules.compareRules(r.hit, best.hit) > 0)) best = r;
    const invalid = (results[0] && results[0].invalid) || [];
    const gated = results.reduce((acc, r) => acc.concat(r.gated), []);
    kw = { hit: best ? best.hit : null, gated, invalid };
    if (kw.hit) keywordRules.commitHit(kw.hit, scope); // 只有最终选中的规则才消耗冷却
  } else {
    kw = keywordRules.matchRules(live.normalizeText(content), rules, { scope });
  }
  const reply = kw.hit ? String(kw.hit.reply || '') : '';
  const pid = caps.resolvePlatform(p.platform);
  const capOf = pid ? caps.capsOf(pid) : null;
  const out = {
    item,
    merged: merged ? { count: merged.count, unique: merged.unique, texts: merged.texts, elapsedMs: merged.elapsedMs } : null,
    rule: kw.hit ? { id: kw.hit.id, keyword: kw.hit.keyword, matchType: kw.hit.matchType, priority: kw.hit.priority } : null,
    gated: kw.gated,
    invalid: kw.invalid
  };

  if (!reply) {
    if (kw.gated.length) {
      item.filtered.note = '规则「' + kw.gated[0].keyword + '」冷却中，还需 ' + Math.ceil(kw.gated[0].waitMs / 1000) + ' 秒';
    } else if (content.trim().length >= 2) {
      // 未命中任何规则的观众真实问题，自动沉淀到「公屏未收录词库」供商户一键加入自动回复
      if (!Array.isArray(DB.unmatchedBullets)) DB.unmatchedBullets = [];
      const norm = live.normalizeText(content);
      if (norm && norm.length >= 2) {
        const hit = DB.unmatchedBullets.find((x) => x.norm === norm);
        if (hit) {
          hit.hits = (Number(hit.hits) || 1) + 1;
          hit.lastUser = user;
          hit.lastRoom = room;
          hit.lastSeenAt = now();
        } else {
          DB.unmatchedBullets.unshift({
            id: uid(), text: content.trim().slice(0, 120), norm,
            hits: 1, lastUser: user, lastRoom: room, adopted: false,
            createdAt: now(), lastSeenAt: now(),
          });
          if (DB.unmatchedBullets.length > 100) DB.unmatchedBullets.length = 100;
        }
      }
    }
    saveDB();
    return Object.assign(out, { filtered: null, reply: '' });
  }

  // 出站回复词屏蔽检查
  const rg = live.checkReplyGuard({ reply, guards });
  if (!rg.pass) {
    item.filtered.note = rg.reason;
    saveDB();
    return Object.assign(out, { filtered: { layer: 'blockedReply', label: '回复词屏蔽', reason: rg.reason }, reply: '' });
  }

  // 平台没有公屏文字位：只给语音播报稿，不写「自动回复」记录
  if (capOf && capOf.textReplyEnabled === false) {
    item.filtered.note = (caps.platformName(pid) || '该平台') + '不支持公屏文字回复，已跳过自动回复';
    saveDB();
    return Object.assign(out, {
      voiceScript: reply, suppressed: true,
      notice: '该平台没有公屏文字位，这条回复不会打字发出去，请用语音念出来：' + reply
    });
  }

  // 观众级频率闸门：同一观众 5 秒内只自动回一次
  const g = live.gate('auto|' + tenant, 'reply', user);
  if (!g.ok) {
    const waitSec = Math.ceil(g.waitMs / 1000);
    item.filtered.note = '同一观众 ' + waitSec + ' 秒内已自动回复，本次跳过';
    saveDB();
    return Object.assign(out, {
      filtered: null, reply: '', dropped: 'viewer-gate', waitMs: g.waitMs,
      note: '同一观众 ' + waitSec + ' 秒内已自动回复过，本条跳过（关键词规则本身是命中的：' + (kw.hit ? kw.hit.keyword : '') + '）'
    });
  }

  DB.liveChats.unshift({
    id: uid(), room, user: 'AI助手', replyTo: user, content: reply, direction: '自动回复',
    ruleId: kw.hit.id, ruleKeyword: kw.hit.keyword,
    mergedFrom: merged ? merged.count : 1, createdAt: now()
  });
  saveDB();
  return Object.assign(out, { filtered: null, reply });
}

async function handleAction(action, p, req) {
  switch (action) {
    case 'generateScript': {
      charge('算力', 5, 'AI 话术生成');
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
      charge('算力', 3, 'AI 话术改写');
      const src = String(p.content || '');
      const r = await ai.generate({
        system: ai.SYS.script,
        user: `产品/主题：${p.product || '未指定'}\n请把下面这段原话术改写得更适合直播口播，保留原意，强化互动与转化，控制篇幅：\n\n${src}`
      }, () => {
        const sentences = src.split(/[。！？\n]+/).map(s => s.trim()).filter(Boolean);
        const opening = '【开场】欢迎来到直播间，今天重点聊「' + (p.product || src.slice(0, 12) || '本场主题') + '」，先说结论：值得听完。';
        const body = sentences.map((s, i) => '【要点' + (i + 1) + '】' + s.replace(/^(欢迎|大家好)[，, ]*/, '') + '。' + (i % 2 === 0 ? '这里补充一个真实场景，方便大家理解。' : '这一条可以直接对照自己的业务做检查。')).join('\n');
        return opening + '\n' + body + '\n【互动】有疑问打在公屏，我会挑典型问题现场解答。\n【行动】点击关注并私信「资料」，领取完整清单。';
      });
      const audit = live.auditText(r.content);
      const item = { id: uid(), scene: '改写文案', product: p.product || '', content: r.content, source: r.source, riskLevel: audit.level, createdAt: now() };
      DB.scripts.unshift(item); saveDB();
      return { content: r.content, source: r.source, item, risk: audit, notice: live.riskReport(audit) };
    }
    /* ---- 借鉴「智讯语音」与「小魔推」的深度直播话术引擎（支持行业模板+大模型双模）---- */
    case 'generateScriptPro': {
      const sceneMap = { '带货直播': 'goods', '团购直播': 'groupbuy', '普通直播': 'normal', '私域引流': 'private_ai' };
      const platMap = { '抖音': 'douyin', '视频号': 'shipinhao', '快手': 'kuaishou', '小红书': 'xiaohongshu', '美团': 'meituan' };
      /**
       * 商品素材库优先：传 productId 时，卖点 / 价格 / 参数全部取自 products，
       * 对应小魔推的「依据商品信息自动生成讲解内容」。
       */
      const prod = p.productId ? (DB.products || []).find((x) => x.id === p.productId) : null;
      const prodSelling = prod
        ? (prod.sellingPoints || [])
            .map((x) => String(x).replace(/^[0-9]+[.、)]\s*/, '').trim())
            .filter(Boolean)
            .join('；')
        : '';
      const prodParams = prod && prod.params ? '规格参数：' + String(prod.params).replace(/\s+/g, ' ') + '。' : '';
      const brief = {
        scene: sceneMap[p.scene] || 'goods',
        platform: platMap[p.platform] || 'douyin',
        product: (prod && prod.name) || p.product || '',
        selling: [prodSelling ? '核心卖点：' + prodSelling : '', prodParams ? prodParams.replace(/[。；;]+$/, '') : '',
          prod && prod.notes ? '话术注意：' + String(prod.notes).replace(/[。；;]+$/, '') : '', p.selling || '']
          .filter(Boolean).join('。'),
        price: prod ? (Number(prod.price) + '元' + (prod.unit ? '/' + prod.unit : '')) : (p.price || ''),
        group: p.group || '粉丝群',
        industry: p.industry || (prod && prod.category) || '',
        style: p.style || '',
        customerPrompt: p.customerPrompt || '',
        useAi: p.useAi !== false && p.useAi !== 'false',
        seed: (p.product || '') + '|' + (p.selling || '') + '|' + (p.industry || '')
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
        styles: live.listStyles(),
        snippets: live.listSnippetBank(),
        platforms: Object.keys(live.PLATFORMS).map((k) => ({ key: k, label: live.PLATFORMS[k].label, style: live.PLATFORMS[k].style })),
        scenes: Object.keys(live.SCENES).map((k) => ({ key: k, label: live.SCENES[k].label, hint: live.SCENES[k].hint })),
        aiConfigured: ai.configured(),
      };
    }
    case 'fixScriptCompliance': {
      let text = String(p.text || '');
      let rec = null;
      if (!text && p.id) {
        rec = (DB.scripts || []).find((x) => x.id === p.id);
        text = rec ? rec.content : '';
      }
      if (!text.trim()) throw new Error('请先输入或选择要合规改写的话术内容');
      const fixed = live.autoFixCompliance(text);
      if (rec && p.save !== false) {
        rec.content = fixed.text;
        rec.riskLevel = fixed.afterAudit.level;
        saveDB();
      }
      return {
        text: fixed.text,
        fixedCount: fixed.fixedCount,
        changes: fixed.changes,
        beforeAudit: fixed.beforeAudit,
        afterAudit: fixed.afterAudit,
        saved: !!(rec && p.save !== false),
        notice: fixed.fixedCount > 0
          ? '已完成一键洗白，自动替换 ' + fixed.fixedCount + ' 处风险/施压词：' + fixed.changes.map((c) => c.from + '→' + c.to).slice(0, 6).join('、')
          : '未发现需要自动替换的违禁词（可人工查看提示明细）。',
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
      return {
        source: res.source || 'local',
        variants: res.variants || [],
        pooledText: res.pooledText || '',
        count: (res.variants || []).length,
        notice: '已生成 ' + (res.variants || []).length + ' 组同义防重变体（' + (res.source === 'ai' ? '云端大模型' : '本地泛化引擎') + '）。用 ||| 连接存入直播段落后，每轮播报将自动随机抽不同说法，显著降低复读判重风险。',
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
      const audit = live.auditText(text, { ignoreSoft: p.ignoreSoft === '是' });
      const lines = [
        '字数：' + text.length + ' 字',
        '结论：' + (audit.pass ? '未发现硬红线，可以使用' : '建议修改后再使用') +
          '（硬红线 ' + audit.hardCount + ' 处 / 施压类 ' + audit.softCount + ' 处）'
      ];
      if (audit.hits.length) {
        lines.push('', '命中明细：');
        audit.hits.slice(0, 20).forEach((h, i) => {
          lines.push((i + 1) + '. 「' + h.word + '」 ' + h.groupLabel + (h.level === 'soft' ? '（提示，非硬红线）' : '') + '  …' + h.snippet + '…');
        });
        if (audit.hits.length > 20) lines.push('… 其余 ' + (audit.hits.length - 20) + ' 处略');
      } else {
        lines.push('', '未发现风险表述 ✓');
      }
      lines.push('', '开播前自检（8 条）：');
      live.PREFLIGHT.forEach(x => lines.push('☐ ' + x));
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
    case 'generateCopy': {
      charge('算力', 3, 'AI 文案生成');
      const n = Math.max(1, Math.min(Number(p.count) || 3, 10));
      const r = await ai.generate({
        system: ai.SYS.copy,
        user: `关键词：${p.keyword || '全域营销'}\n行业：${p.industry || '企业服务'}\n创作类型：${p.type || '关键词创作'}\n请生成 ${n} 条，每条独立一行，不要编号。`
      }, () => generateCopy(p));
      const item = { id: uid(), title: `${p.keyword || '文案'}-AI生成`, type: p.type || '关键词创作', keyword: p.keyword || '', content: r.content, source: r.source, status: '待发布', createdAt: now() };
      DB.articles.unshift(item); saveDB(); return { content: r.content, source: r.source, item };
    }
    case 'generatePortrait': {
      charge('算力', 4, 'AI 企业画像');
      const r = await ai.generate({
        system: ai.SYS.article,
        user: `企业名称：${p.name || '示例企业'}\n所属行业：${p.industry || '企业服务'}\n补充标签：${p.tags || '无'}\n请输出一段 200 字左右的企业画像，包含主营业务、目标客户、核心优势、内容营销建议四部分。`
      }, () => generatePortrait(p));
      const item = { id: uid(), name: p.name || '示例企业', industry: p.industry || '企业服务', profile: r.content, tags: p.tags || '', status: '已生成', source: r.source, createdAt: now() };
      DB.companies.unshift(item); saveDB(); return { content: r.content, source: r.source, item };
    }
    case 'checkIndexing': {
      const platforms = Array.isArray(p.platforms) && p.platforms.length ? p.platforms : ['豆包', '元宝', '千问', '文心'];
      const created = platforms.map(platform => ({ id: uid(), word: p.word || '', platform, status: Math.random() > 0.4 ? '已收录' : '未收录', queryTime: now() }));
      DB.indexingTasks.unshift(...created); saveDB(); return { items: created };
    }
    case 'generateOpinion': {
      charge('算力', 8, 'AI 舆情分析');
      const r = await ai.generate({
        system: ai.SYS.opinion,
        user: `品牌：${p.brand || '未填写'}\n主要竞品：${p.competitor || '未填写'}\n请输出一份舆情分析报告，包含：整体声量判断、主要讨论方向、潜在风险点、三条可执行建议。`
      }, () => generateOpinion(p));
      const item = { id: uid(), brand: p.brand || '', competitor: p.competitor || '', status: '已完成', summary: r.content, source: r.source, createdAt: now() };
      DB.opinionReports.unshift(item); saveDB(); return { content: r.content, source: r.source, item };
    }
    /**
     * 训练音色：真实复刻优先。
     * - 传 sampleDataUrl（录音 / 上传的 base64）→ 落盘到 data/voice-samples，再用公网 URL 调服务商复刻
     * - 未配置服务商 → 演示模式，本地建档并标记 mode='demo'
     * - 真实模式下 providerVoiceId 可直接用于 TTS 的 voice 参数
     */
    case 'trainVoice': {
      const settings = resolveTenantTtsSettings(DB.settings || {});
      const cap = voiceClone.describe(settings);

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
        provider: '', providerVoiceId: '', requestId: '',
        mode: cap.mode, status: '训练中', statusMessage: '', failReason: '',
        createdAt: now(), trainedAt: '',
      };

      const r = await voiceClone.buildClone({
        name: item.name,
        url: sampleUrlPath,
        publicBaseUrl: publicBaseUrl(req),
        sampleSeconds: item.sampleSeconds,
        denoise: p.denoise !== false,
        targetModel: settings.voiceCloneTargetModel || '',
        settings,
      });

      item.mode = r.mode;
      item.provider = r.provider || '';
      item.requestId = r.requestId || '';
      if (r.ok) {
        item.providerVoiceId = r.voiceId || '';
        item.status = r.mode === 'demo' ? '训练完成' : (r.status || '训练中');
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
        const q = await voiceClone.queryClone(item.providerVoiceId, resolveTenantTtsSettings(DB.settings || {}));
        if (q && q.status) {
          item.status = q.status;
          if (q.status === '训练完成' && !item.trainedAt) item.trainedAt = now();
          if (q.status === '训练失败') item.failReason = '服务商返回 UNDEPLOYED，请检查样本质量';
          saveDB();
        }
      }
      return { item };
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
      const voice = item ? (item.providerVoiceId || item.id) : String((DB.settings || {}).ttsVoice || '');
      const cur = store.context() || {};
      const r = await synthesizeFor(text, {
        voice,
        language: p.language || (item && item.language) || '中文',
        dialect: p.dialect || (item && item.dialect) || '普通话',
        polyphoneRules: p.polyphoneRules || '',
        tenantId: cur.dataTenant || cur.tenantId,
      });
      return {
        ok: !!r, text, voice,
        url: r ? r.url : '', provider: r ? r.provider : '',
        cached: r ? !!r.cached : false,
        billableChars: r ? (Number(r.billableChars) || 0) : 0,
        mode: r ? 'audio' : 'text-only',
        reason: r ? '' : '未生成音频，前端用浏览器朗读兜底',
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
    case 'generateImage': {
      const item = { id: uid(), title: p.title || 'AI生成图片', style: p.style || '宣传海报', size: p.size || '1080x1440', status: '生成成功', createdAt: now() };
      DB.aiImages.unshift(item); saveDB(); return { item };
    }
    case 'executePublish': {
      const task = DB.publishTasks.find(x => x.id === p.id);
      if (!task) throw new Error('任务不存在');
      if (task.status === '已暂停') throw new Error('任务已暂停，请先恢复');
      const inc = Math.max(1, Number(task.dailyCount || 1));
      task.status = '进行中';
      task.published = Number(task.published || 0) + inc;
      const platforms = String(task.platform || '综合门户').split(/[,，]/).map(x => x.trim()).filter(Boolean);
      for (let i = 0; i < Math.min(inc, 5); i++) {
        (DB.publishDetails || (DB.publishDetails = [])).unshift({ id: uid(), task: task.name, article: task.article || '', platform: platforms[rand(platforms.length)] || '综合门户', time: now(), status: '发布成功' });
      }
      logTask('全渠道发布', task.channel || '发布任务', '执行 ' + inc + ' 篇，平台 ' + task.platform);
      saveDB(); return { item: task };
    }
    case 'executeAcq': {
      const item = { id: uid(), type: p.type || '关键词获客', platform: p.platform || '抖音', keyword: p.keyword || '', count: Number(p.count) || 50, account: p.account || '', status: '执行中', createdAt: now() };
      DB.acqTasks.unshift(item); saveDB();
      setTimeout(() => { completeAcq(item); saveDB(); }, 3000);
      return { item };
    }
    case 'executeMatrix': {
      const task = DB.matrixTasks.find(x => x.id === p.id);
      if (!task) throw new Error('任务不存在');
      if (task.status === '已暂停') throw new Error('任务已暂停，请先恢复');
      const inc = Math.max(1, Number(task.dailyCount || 5));
      task.status = '进行中';
      task.published = Math.min(Number(task.total) || 100, Number(task.published || 0) + inc);
      if (task.published >= Number(task.total) || !task.continuous) task.status = '已完成';
      logTask('矩阵任务', task.name || '矩阵执行', '本次发布 ' + inc + ' 条，累计 ' + task.published);
      saveDB(); return { item: task };
    }
    case 'recharge': {
      const cx = store.context() || {};
      const canAdjust = cx.tenantId === PLATFORM_TENANT || cx.impersonate || process.env.ALLOW_DEMO_RECHARGE === '1';
      if (!canAdjust) throw new Error('自助充值请通过「在线购买套餐」下单或兑换卡密');
      const amt = Number(p.amount) || 0;
      if (!amt) throw new Error('充值数量不能为 0');
      DB.ledgers.unshift({ id: uid(), type: p.type || '算力', direction: amt >= 0 ? '收入' : '支出', amount: Math.abs(amt), reason: p.reason || '平台调账', createdAt: now() });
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
    case 'exportAll': { return { data: JSON.parse(JSON.stringify(DB)) }; }
    case 'importAll': {
      if (!p.data || typeof p.data !== 'object') throw new Error('数据格式错误');
      const keepUsers = DB.users;
      Object.keys(DB).forEach(k => { delete DB[k]; });
      Object.keys(p.data).forEach(k => { DB[k] = p.data[k]; });
      DB.users = keepUsers;
      saveDB(); return { ok: true };
    }

    /* ---- GEO 增长动作 ---- */
    case 'distillKeywords': {
      const words = String(p.words || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean);
      if (!words.length) throw new Error('请输入待蒸馏关键词');
      const created = words.map(w => ({ id: uid(), word: w, type: p.type || '搜索词', heat: p.heat || '中', status: '已蒸馏', createdAt: now() }));
      DB.keywords.unshift(...created); logTask('企业关键词库', '关键词蒸馏', '蒸馏 ' + created.length + ' 个词');
      saveDB(); return { items: created };
    }
    case 'explodeVideo': {
      const copies = String(p.content || '').split(/[。！？\n]/).map(x => x.trim()).filter(Boolean);
      const lines = copies.length ? copies : ['开场 3 秒抛出痛点', '中段用真实案例建立信任', '结尾引导私信领取方案'];
      const task = { id: uid(), title: p.title || '爆款视频拆解', type: p.type || '视频链接拆解', source: p.source || '', status: '解析成功', items: lines.length, createdAt: now() };
      DB.explodeTasks.unshift(task);
      lines.forEach((line, i) => {
        DB.explodeCopies.unshift({ id: uid(), title: (p.title || '爆款拆解') + '-文案' + (i + 1), source: p.source || '视频拆解', content: line, status: '可入库', createdAt: now() });
      });
      if (p.toMaterial !== false) DB.materials.unshift({ id: uid(), type: '文案', title: p.title || '爆款拆解文案', category: '行业资源', content: lines.join('\n'), tags: '爆款拆解', createdAt: now() });
      logTask('爆款拆解', task.type, '产出 ' + lines.length + ' 条文案');
      saveDB(); return { item: task, content: lines.join('\n') };
    }
    case 'generateVideo': {
      const item = { id: uid(), name: p.name || '数字人视频', image: p.image || '', voice: p.voice || '', script: p.script || '', status: '合成中', createdAt: now() };
      DB.videoGenTasks.unshift(item); saveDB();
      setTimeout(() => { item.status = '已完成'; item.finishedAt = now(); logTask('数字人', '视频合成', item.name); saveDB(); }, 5000);
      return { item };
    }
    case 'shareIndexing': {
      const q = encodeURIComponent(p.word || '');
      return { url: 'http://127.0.0.1:' + PORT + '/#/indexing?word=' + q, word: p.word || '' };
    }
    case 'collectTenders': {
      const buyers = ['某某集团', '市教育局', '区卫健委', '某银行分行', '城投公司'];
      const platforms = ['中国政府采购网', '招标网', '公共资源交易中心', '企业采购平台'];
      const created = [];
      const n = Math.max(1, Math.min(Number(p.count) || 3, 10));
      for (let i = 0; i < n; i++) created.unshift({ id: uid(), title: (p.keyword || '数字化项目') + '招标公告-' + (i + 1), buyer: p.buyer || buyers[rand(buyers.length)], platform: p.platform || platforms[rand(platforms.length)], date: p.date || now().slice(0, 10), contact: '028-88' + String(100000 + rand(899999)), detail: '需求内容：' + (p.keyword || '数字化建设') + '，详见公告正文。', status: '已采集', createdAt: now() });
      DB.tenders.unshift(...created); logTask('招标信息采集', '采集', '新增 ' + n + ' 条');
      saveDB(); return { items: created };
    }
    case 'collectMap': {
      const cfg = Object.fromEntries((DB.mapConfig || []).map(x => [x.key, x.value]));
      const key = String(cfg.amapKey || '').trim();
      const city = p.city || cfg.city || '成都';
      const keyword = p.keyword || cfg.keyword || '餐饮';
      const radius = Number(p.radius || cfg.radius || 3000);
      let items = [], source = '本地演示数据';
      if (key) {
        try {
          const url = 'https://restapi.amap.com/v3/place/text?key=' + encodeURIComponent(key) + '&keywords=' + encodeURIComponent(keyword) + '&city=' + encodeURIComponent(city) + '&offset=20&output=json';
          const r = await fetch(url); const j = await r.json();
          if (j.status === '1' && Array.isArray(j.pois)) {
            items = j.pois.map(poi => ({ id: uid(), name: poi.name, tag: poi.tag || '', address: [poi.adname, poi.address].filter(Boolean).join(''), phone: poi.tel || '', hours: poi.businessarea || '', city, status: '未收藏', source: '高德地图', createdAt: now() }));
            source = '高德地图实时数据';
          }
        } catch (e) { source = '高德接口不可用，已回退本地演示数据'; }
      }
      if (!items.length) {
        const names = [keyword + '体验店', keyword + '旗舰店', '本地' + keyword + '服务中心'];
        items = names.map((name, i) => ({ id: uid(), name: name + '(' + city + '店' + (i + 1) + ')', tag: keyword, address: city + '市' + ['锦江区', '武侯区', '成华区'][i % 3] + '示例路' + (i + 1) + '号', phone: '028-88' + String(100000 + rand(899999)), hours: '09:00-21:00', city, radius, status: '未收藏', source: '本地演示数据', createdAt: now() }));
      }
      DB.mapCustomers.unshift(...items); logTask('地图获客', '采集', city + '/' + keyword + '，' + items.length + ' 条（' + source + '）');
      saveDB(); return { items, source };
    }
    case 'exportSelected': {
      const list = (DB[p.coll] || []).filter(x => (p.ids || []).includes(x.id));
      return { rows: list, filename: (p.coll || 'data') + '.json' };
    }
    case 'importRows': {
      if (!Array.isArray(p.rows) || !Array.isArray(DB[p.coll])) throw new Error('目标集合或数据格式错误');
      const added = p.rows.map(r => Object.assign({ id: uid(), createdAt: now() }, r));
      DB[p.coll].unshift(...added); logTask('数据导入', p.coll, '导入 ' + added.length + ' 条');
      saveDB(); return { count: added.length };
    }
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
      const detail = results.map((r, i) => {
        const line = lines[i];
        if (!r) return (i + 1) + '. ' + line + ' → 未处理';
        if (r.buffered) return (i + 1) + '. ' + line + ' → 已并入';
        if (r.filtered) return (i + 1) + '. ' + line + ' → 拦截：' + r.filtered.reason;
        if (r.suppressed) return (i + 1) + '. ' + line + ' → 转语音稿';
        if (r.dropped === 'viewer-gate') return (i + 1) + '. ' + line + ' → 同一观众冷却中，跳过';
        if (r.reply) return (i + 1) + '. ' + line + ' → 命中「' + (r.rule ? r.rule.keyword : '') + '」';
        if (r.gated && r.gated.length) return (i + 1) + '. ' + line + ' → 规则「' + r.gated[0].keyword + '」冷却中（还需 ' + Math.ceil(r.gated[0].waitMs / 1000) + ' 秒）';
        return (i + 1) + '. ' + line + ' → 无匹配规则';
      });
      const mergedReply = leader ? (leader.reply || leader.voiceScript || '') : (results.find(r => r && r.reply) || {}).reply || '';
      const reason = mergedReply ? '' : (
        results.some(r => r && r.dropped === 'viewer-gate') ? '\n\n未产生回复：同一观众 5 秒内已回过一次。'
          : results.some(r => r && r.gated && r.gated.length) ? '\n\n未产生回复：命中的规则还在冷却中。'
            : '\n\n没有命中任何规则，未产生回复。'
      );
      return {
        content: '共 ' + lines.length + ' 条弹幕，窗口内合并为 1 次回复' +
          (leader && leader.merged ? '（' + leader.merged.elapsedMs + 'ms，去重后 ' + leader.merged.unique + ' 条）' : '') + '\n\n' +
          detail.join('\n') + (mergedReply ? '\n\n合成回复：\n' + mergedReply : reason),
        merged: leader ? leader.merged : null,
        rule: leader ? leader.rule : null,
        reply: mergedReply
      };
    }
    case 'sendEmail': {
      const item = { id: uid(), subject: p.subject || '未命名邮件', recipients: p.recipients || '', content: p.content || '', time: p.time || now(), status: '已发送', createdAt: now() };
      DB.emailPush.unshift(item); logTask('邮件推送', '发送', item.subject); saveDB(); return { item };
    }
    case 'publishSite': {
      const s = DB.settings || {};
      const eh = v => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const types = ['产品服务', '新闻资讯', '用户案例', '全景VR', 'PDF', '活动海报', '报价单', '智能客服', '友情链接'];
      const sections = types.map(t => {
        const list = (DB.sitePages || []).filter(x => x.type === t && x.status === '已发布');
        if (!list.length) return '';
        return '<section><h2>' + t + '</h2>' + list.map(x => '<article><h3>' + eh(x.title) + '</h3><p>' + eh(x.content) + '</p></article>').join('') + '</section>';
      }).join('');
      const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + eh(s.platformName || '微官网') + '</title>' +
        '<style>body{margin:0;font:15px/1.7 -apple-system,"Microsoft YaHei",sans-serif;color:#1b2437;background:#f6f8fc}header{background:#fff;border-bottom:1px solid #e4e9f3;padding:34px 24px;text-align:center}header h1{margin:0;font-size:28px}header p{color:#66748d;margin:8px 0 0}main{max-width:880px;margin:0 auto;padding:28px 20px 70px}section{background:#fff;border:1px solid #e4e9f3;border-radius:14px;padding:20px 24px;margin-bottom:16px}h2{font-size:17px;margin:0 0 14px;padding-left:10px;border-left:4px solid #3457d5}article{border-bottom:1px solid #eef1f7;padding:10px 0}article:last-child{border-bottom:none}h3{font-size:15px;margin:0 0 4px}article p{margin:0;color:#5b6880;white-space:pre-wrap}footer{text-align:center;color:#8a95a9;font-size:12px;padding:20px}</style></head><body>' +
        '<header><h1>' + eh(s.platformName || '微官网') + '</h1><p>' + eh(s.slogan || '') + '</p><p>' + eh(s.contact || '') + '</p></header><main>' + (sections || '<section><h2>站点内容</h2><article><p>暂无已发布内容，请先在微官网内容管理中添加。</p></article></section>') + '</main><footer>由智讯云播 Zhixun LiveCloud 生成</footer></body></html>';
      fs.mkdirSync(path.join(PUBLIC, 'site'), { recursive: true });
      fs.writeFileSync(path.join(PUBLIC, 'site', 'index.html'), html, 'utf8');
      const rec = (DB.siteConfig || []).find(x => x.key === 'serviceStatus');
      if (rec) rec.value = '已发布';
      logTask('微官网', '发布站点', '已生成 /site/index.html');
      saveDB(); return { url: '/site/index.html', publishedAt: now() };
    }
    case 'qrLink': {
      const target = p.url || ('http://127.0.0.1:' + PORT + '/site/index.html');
      return { url: target, qr: 'https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=' + encodeURIComponent(target) };
    }

    /* ---- AI 直播动作 ---- */
    /* 开播任务：新建 / 修改（含话术分段） */
    case 'saveLiveTask': {
      const patch = Object.assign({}, p);
      const id = patch.id;
      delete patch.id;
      delete patch.createdAt;
      // 从话术库取内容，或直接粘贴文案，自动切成分段
      if (patch.scriptId && !Array.isArray(patch.stream)) {
        const sc = (DB.scripts || []).find((x) => x.id === patch.scriptId);
        if (!sc) throw new Error('所选话术不存在');
        patch.stream = eng.splitScript(sc.content);
      } else if (typeof patch.streamText === 'string' && !Array.isArray(patch.stream)) {
        patch.stream = eng.splitScript(patch.streamText);
      }
      delete patch.streamText;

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
       */
      let generatedFromProduct = false;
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
            task.stream = buildProductStream(prod);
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
      if (tenantRec) {
        if (tenantRec.status !== '正常') throw new Error('企业账号已停用，无法开播');
        if (tenantRec.plan === '试用' && tenantRec.trialEndsAt && new Date(tenantRec.trialEndsAt) < new Date()) {
          throw new Error('试用期已到期，请先购买正式套餐或兑换卡密后再开播');
        }
        if (tenantRec.expireAt && new Date(tenantRec.expireAt) < new Date()) {
          throw new Error('企业服务有效期已到期，请续费后再开播');
        }
      }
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
    case 'generateCardKeys': {
      const n = Math.min(200, Math.max(1, Number(p.count) || 10));
      const product = p.product === '合成字数' ? '合成字数' : '直播时长';
      const unit = product === '合成字数' ? '字' : '小时';
      const quota = Math.max(1, Number(p.quota) || (product === '合成字数' ? 50000 : 10));
      const batch = String(p.batch || '').trim() || '批次-' + new Date().toISOString().slice(0, 10);
      const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
      const created = [];
      for (let i = 0; i < n; i++) {
        let code;
        do { code = 'XM-' + seg() + '-' + seg(); } while ((DB.cardKeys || []).some((x) => x.code === code));
        created.push({ id: uid(), code, product, quota, unit, status: '未使用', batch, createdAt: now() });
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
      const code = String(p.code || '').trim().toUpperCase();
      if (!code) throw new Error('请输入卡密');
      const c = (DB.cardKeys || []).find((x) => String(x.code).toUpperCase() === code);
      if (!c) throw new Error('卡密不存在，请核对后重试');
      if (c.status === '已使用') throw new Error('该卡密已于 ' + fmtLocal(c.usedAt) + ' 使用');
      let boundSeat = null;
      if (p.seatId) {
        boundSeat = (DB.liveSeats || []).find((s) => s.id === p.seatId || s.name === p.seatId);
        if (!boundSeat) throw new Error('指定的直播位不存在');
      }
      const me = store.context() || {};
      c.status = '已使用';
      c.usedAt = now();
      c.usedBy = me.username || '';
      if (boundSeat) {
        c.seatId = boundSeat.id;
        c.seatName = boundSeat.name;
        boundSeat.status = '已激活';
        if (c.product === '直播时长') {
          boundSeat.hours = Number(boundSeat.hours || 0) + Number(c.quota || 0);
        } else {
          boundSeat.ttsChars = Number(boundSeat.ttsChars || 0) + Number(c.quota || 0);
        }
        const curExp = boundSeat.expiry ? Math.max(Date.now(), new Date(boundSeat.expiry).getTime()) : Date.now();
        boundSeat.expiry = new Date(curExp + 30 * 86400000).toISOString().slice(0, 10);
      }
      const reason = boundSeat ? (`卡密兑换 ${c.code}（绑定席位：${boundSeat.name}）`) : ('卡密兑换 ' + c.code);
      DB.ledgers.unshift({ id: uid(), type: c.product, direction: '收入', amount: c.quota, reason, createdAt: now() });
      const cx2 = store.context() || {};
      store.audit(cx2, '直播位卡', '兑换卡密', c.code, c.quota + c.unit + ' ' + c.product + (boundSeat ? (' -> ' + boundSeat.name) : ''), cx2.ip);
      saveDB();
      return {
        item: c,
        seat: boundSeat,
        balance: balanceOf(c.product),
        content: '兑换成功：' + c.quota + c.unit + c.product + (boundSeat ? ('（已绑定直播位：' + boundSeat.name + '）') : '') + '\n当前余额：' + balanceOf(c.product) + c.unit,
      };
    }

    case 'controlLive': {
      const room = (DB.liveRooms || []).find(x => x.id === p.id);
      if (!room) throw new Error('直播间不存在');
      const cmd = p.command || '开播';
      if (cmd === '开播') { room.status = '直播中'; room.startedAt = now(); }
      else if (cmd === '停播') { room.status = '已停播'; room.stoppedAt = now(); }
      else if (cmd === '重进') { room.status = '直播中'; room.rejoinedAt = now(); }
      else if (cmd === '定时播报') { room.status = '定时等待'; room.planTime = p.time || ''; }
      else throw new Error('未知直播指令');
      logTask('AI直播', cmd, room.name + '（' + room.status + '）');
      saveDB(); return { item: room };
    }
    case 'sendLiveChat': return await ingestChat(p);
    case 'generateSyntheticAudio': {
      const script = (DB.scripts || []).find((x) => x.id === (p.scriptId || p.id));
      const text = String(p.content || (script ? script.content : '') || '').trim();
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
          chars, duration: durText, status: '未配置TTS', voice,
          file: '', url: '', provider: '', billableChars: 0, parts: 0, createdAt: now(),
        };
        DB.syntheticLedgers.unshift(item);
        saveDB();
        return {
          ok: false, configured: false, item,
          msg: '未配置云端 TTS 密钥，未能生成可下载音频。请在「系统配置 → 语音合成 TTS」填写 API Key 后重试。',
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
          return { ok: false, configured: true, item: failItem, msg: 'TTS 合成调用失败，请检查密钥、音色与网络配置' };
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
      const seat = { id: uid(), name: '位卡兑换-' + card.code, phone: p.phone || '', status: '已激活', expiry: '', hours: Number(card.quota) || 100, remark: '来自' + card.source, createdAt: now() };
      DB.liveSeats.unshift(seat);
      DB.ledgers.unshift({ id: uid(), type: '直播时长', direction: '收入', amount: seat.hours, reason: '位卡兑换 ' + card.code, createdAt: now() });
      logTask('直播位卡', '兑换', card.code + ' → ' + seat.hours + ' 小时'); saveDB(); return { item: seat };
    }
    case 'activateSeat': {
      const seat = (DB.liveSeats || []).find(x => x.id === p.id);
      if (!seat) throw new Error('直播位不存在');
      seat.status = '已激活'; seat.activatedAt = now();
      DB.ledgers.unshift({ id: uid(), type: '直播时长', direction: '收入', amount: Number(seat.hours) || 0, reason: '直播位激活 ' + seat.name, createdAt: now() });
      logTask('运营台', '激活直播位', seat.name); saveDB(); return { item: seat };
    }

    /* ---- 财务 / 系统动作 ---- */
    case 'exchangeBalance': {
      const amount = Number(p.amount) || 0;
      if (amount <= 0) throw new Error('兑换数量必须大于 0');
      const from = p.from || '算力', to = p.to || '余额';
      DB.ledgers.unshift({ id: uid(), type: from, direction: '支出', amount, reason: '兑换为' + to, createdAt: now() });
      DB.ledgers.unshift({ id: uid(), type: to, direction: '收入', amount, reason: '由' + from + '兑换', createdAt: now() });
      DB.balanceExchange.unshift({ id: uid(), from, to, amount, rate: Number(p.rate) || 1, createdAt: now() });
      saveDB(); return { ok: true };
    }
    case 'verifyIdentity': {
      const rec = (DB.identity || [])[0] || {};
      rec.name = p.name || rec.name || ''; rec.idCard = p.idCard || rec.idCard || ''; rec.phone = p.phone || rec.phone || '';
      rec.status = '审核中'; rec.updatedAt = now();
      if (!rec.id) { rec.id = uid(); rec.createdAt = now(); DB.identity.unshift(rec); }
      setTimeout(() => { rec.status = '已认证'; rec.finishedAt = now(); saveDB(); }, 5000);
      saveDB(); return { item: rec };
    }
    case 'createUser': {
      if (!p.username || !p.password) throw new Error('账号与密码不能为空');
      if (DB.users.some(u => u.username === p.username)) throw new Error('账号已存在');
      if (store.usernameTaken(p.username)) throw new Error('该登录账号已被系统其他企业占用');
      if (p.phone && !pwdRec.isValidPhoneInput(p.phone)) throw new Error('手机号格式不正确');
      if (p.email && !pwdRec.isValidEmailInput(p.email)) throw new Error('邮箱格式不正确');
      const chk = pol.analyzePassword(p.password, {
        username: p.username, role: p.role, brand: (DB.settings || {}).platformName || '',
        minLength: pol.isAdminRole(p.role) ? 12 : 10
      });
      if (!chk.ok) throw new Error('初始密码不符合要求：' + pol.explain(chk));
      const item = {
        id: uid(), username: p.username, password: hashPwd(p.password), name: p.name || p.username,
        role: p.role || '普通用户', status: '启用',
        phone: p.phone ? pwdRec.normalizePhone(p.phone) : '',
        email: p.email ? pwdRec.normalizeEmail(p.email) : '',
        recoveryCodeHashes: [], recoveryCodesUpdatedAt: '',
        createdAt: now(),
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
        username: u.username, role: u.role, brand: (DB.settings || {}).platformName || '',
        minLength: pol.isAdminRole(u.role) ? 12 : 10
      });
      if (!chk.ok) throw new Error('新密码不符合要求：' + pol.explain(chk));
      u.password = hashPwd(p.password);
      u.pwdChangedAt = ''; u.pwdMustChange = true;
      u.pwdOtp = null;
      accountLock.delete(String(u.username || '').toLowerCase());
      store.deleteUserSessions(u.id);
      saveDB(); return { ok: true, msg: '已重置，该账号下次登录需重新设置密码，其它设备的会话已失效' };
    }
    case 'changeOwnPassword': {
      // 只能改自己的密码：以前这里在找不到 userId 时会退化成 DB.users[0]，
      // 等于给了一个「改掉超级管理员密码」的越权口子。
      const ctx0 = store.context() || {};
      const u = DB.users.find(x => x.id === ctx0.userId);
      if (!u) throw new Error('当前登录用户不存在，请重新登录');
      if (!checkPwd(p.oldPassword || '', u.password)) throw new Error('原密码不正确');
      const chk = pol.analyzePassword(p.newPassword, {
        username: u.username, role: u.role, oldPassword: p.oldPassword,
        brand: (DB.settings || {}).platformName || '',
        minLength: pol.isAdminRole(u.role) ? 12 : 10
      });
      if (!chk.ok) throw new Error('新密码不符合要求：' + pol.explain(chk));
      u.password = hashPwd(p.newPassword);
      u.pwdChangedAt = now();
      u.pwdMustChange = false;
      u.pwdOtp = null;
      accountLock.delete(String(u.username || '').toLowerCase());
      // 保留当前设备，其它设备全部失效：改密的常见动机就是「怀疑被盗」
      const kicked = store.deleteUserSessions(u.id, ctx0.token || '');
      saveDB();
      return { ok: true, kicked, level: chk.level, msg: '密码已更新' + (kicked ? '，已在 ' + kicked + ' 台其它设备退出登录' : '') };
    }
    case 'updateOwnSecurityProfile': {
      const ctx0 = store.context() || {};
      const u = DB.users.find(x => x.id === ctx0.userId);
      if (!u) throw new Error('当前登录用户不存在，请重新登录');
      if ('name' in p) {
        const nm = String(p.name || '').trim();
        if (nm) u.name = nm.slice(0, 40);
      }
      if ('phone' in p) {
        if (!pwdRec.isValidPhoneInput(p.phone)) throw new Error('手机号格式不正确（请输入 7-15 位有效手机号，留空可解绑）');
        u.phone = pwdRec.normalizePhone(p.phone);
      }
      if ('email' in p) {
        if (!pwdRec.isValidEmailInput(p.email)) throw new Error('邮箱格式不正确（留空可解绑）');
        u.email = pwdRec.normalizeEmail(p.email);
      }
      saveDB();
      return {
        ok: true,
        profile: buildSecurityProfileView(u, ctx0),
        msg: '账号安全绑定信息已保存'
      };
    }
    case 'handleResetRequest': {
      const ctx0 = store.context() || {};
      const tid = String(p.id || '').trim();
      if (!tid) throw new Error('缺少工单 ID');
      return approveOrRejectResetTicket({
        sourceTenantId: ctx0.dataTenant,
        ticketId: tid,
        decision: p.decision === 'reject' ? 'reject' : 'approve',
        tempPassword: p.tempPassword,
        note: p.note,
        handlerCtx: ctx0,
      });
    }
    case 'regenerateOpinion': { const r = await handleAction('generateOpinion', p, req); return r; }
    case 'cancelOpinion': {
      const r = (DB.opinionReports || []).find(x => x.id === p.id); if (!r) throw new Error('报告不存在');
      r.status = '已取消'; saveDB(); return { item: r };
    }
    case 'pauseTask': case 'resumeTask': {
      const coll = p.coll || 'matrixTasks';
      const t = (DB[coll] || []).find(x => x.id === p.id); if (!t) throw new Error('任务不存在');
      t.status = action === 'pauseTask' ? '已暂停' : '进行中';
      logTask('任务管理', action === 'pauseTask' ? '暂停' : '恢复', t.name || t.type || p.id);
      saveDB(); return { item: t };
    }

    /* ---- 第二轮：对齐原版业务动作 ---- */
    case 'generateMaterialCopy': {
      charge('算力', 2, 'AI 素材文案');
      const style = p.style || '爆款标题';
      const kw = p.keyword || '全域营销';
      const industry = p.industry || '企业服务';
      const r = await ai.generate({
        system: ai.SYS.copy,
        user: `行业：${industry}\n关键词：${kw}\n文案风格：${style}\n请生成 3 条，每条独立一行，不要编号与解释。`
      }, () => {
        const bank = {
          '爆款标题': ['90%的' + industry + '老板都不知道的' + kw + '方法', '为什么你做' + kw + '总没效果？这3点最关键', kw + '实操清单：从0到1的完整路径'],
          '口播文案': ['大家好，今天用一个真实案例讲清楚' + kw + '。', '很多' + industry + '朋友问我' + kw + '怎么做，其实就三步。', '如果你也在为' + kw + '发愁，这条视频建议看完。'],
          '种草文案': ['亲测这套' + kw + '方案，' + industry + '场景真的好用。', '被同行问了无数次的' + kw + '工具，今天一次性分享。', '用完才发现，' + kw + '原来可以这么省力。'],
          '引导式文案': ['想要' + kw + '完整方案？评论区扣「方案」。', '关于' + kw + '你最想解决哪一步？留言告诉我。', '点个关注，下条讲' + kw + '最容易踩的坑。']
        };
        return (bank[style] || bank['爆款标题']).join('\n');
      });
      const item = { id: uid(), type: '文案', title: p.title || (style + '-' + kw), category: 'AI生成', content: r.content, source: r.source, tags: style + ',' + kw, createdAt: now() };
      DB.materials.unshift(item); logTask('企业素材库', 'AI文案生成', style + '：' + item.title);
      saveDB(); return { content: r.content, source: r.source, item };
    }
    case 'syncIndustryResource': {
      const industry = p.industry || '企业服务';
      const count = Math.max(1, Math.min(Number(p.count) || 3, 10));
      const created = [];
      for (let i = 0; i < count; i++) created.unshift({ id: uid(), type: '文案', title: industry + '行业报告-' + (i + 1), category: '行业资源', content: industry + '行业趋势与标杆案例汇编（同步自公共资源库）第' + (i + 1) + '期。', tags: industry + ',行业资源', createdAt: now() });
      DB.materials.unshift(...created); logTask('企业素材库', '行业资源同步', industry + ' 同步 ' + count + ' 条');
      saveDB(); return { items: created };
    }
    case 'exportQA': {
      const q = h => '"' + String(h == null ? '' : h).replace(/"/g, '""') + '"';
      const lines = ['question,answer'].concat((DB.qa || []).map(x => q(x.question) + ',' + q(x.answer)));
      return { csv: lines.join('\n'), filename: '智能客服问答库.csv', count: (DB.qa || []).length };
    }
    case 'importQA': {
      const text = String(p.csv || '');
      const unquote = s => s.trim().replace(/^"|"$/g, '').replace(/""/g, '"');
      const parsed = [];
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (i === 0 && /^question/i.test(line)) continue;
        const idx = line.indexOf(',');
        const question = unquote(idx >= 0 ? line.slice(0, idx) : line);
        const answer = unquote(idx >= 0 ? line.slice(idx + 1) : '');
        if (question) parsed.push({ id: uid(), question, answer: answer || question, createdAt: now() });
      }
      if (!parsed.length) throw new Error('未解析到有效问答，请检查 CSV 格式（首行可为 question,answer）');
      DB.qa.unshift(...parsed); logTask('智能客服', '导入问答', '导入 ' + parsed.length + ' 条');
      saveDB(); return { count: parsed.length };
    }
    case 'spawnAcq': {
      const typeMap = { batchFollow: '批量关注', commentPeer: '同行视频留言', followAndDM: '关注并私信粉丝' };
      const type = typeMap[p.kind] || p.kind || '批量关注';
      const item = { id: uid(), type, platform: p.platform || '抖音', keyword: p.keyword || '', count: Number(p.count) || 30, account: p.account || '', status: '执行中', createdAt: now() };
      DB.acqTasks.unshift(item); saveDB();
      setTimeout(() => { completeAcq(item); saveDB(); }, 2500);
      return { item };
    }
    case 'executeClip': {
      const effects = ['淡入淡出', '推拉转场', '闪白', '旋转', '故障风', '缩放', '模糊切换', '遮罩擦除'];
      const picked = [];
      const n = Math.max(2, Math.min(Number(p.effects) || 4, 8));
      while (picked.length < n) { const e = effects[rand(effects.length)]; if (!picked.includes(e)) picked.push(e); }
      const item = { id: uid(), title: p.title || '智能剪辑工程', type: p.type || '智能剪辑', duration: p.duration || '01:30', effects: picked.join('、'), status: '已完成', createdAt: now() };
      DB.clips.unshift(item); logTask('智能剪辑', '执行剪辑', item.title + '，' + n + ' 个转场特效');
      saveDB(); return { item };
    }
    case 'generateHotArticle': {
      charge('算力', 10, 'AI 爆文复刻');
      const src = p.sourceTitle || '标杆爆文';
      const kw = p.keyword || '全域营销';
      const r = await ai.generate({
        system: ai.SYS.article,
        user: `参考爆款选题：《${src}》\n我的关键词：${kw}\n请复刻这篇文章的结构与节奏，写一篇 800 字左右的新文章，标题另起一行。`
      }, () => '【选题复刻】参考《' + src + '》的结构与节奏，围绕「' + kw + '」重新组织内容。\n\n一、痛点开场：用' + kw + '场景里最常见的失误切入，3 秒抓住注意力。\n二、认知反转：给出与常识相反但可验证的结论。\n三、方法拆解：分 3 步给出可照做的操作清单。\n四、案例佐证：用一个真实数据说明效果。\n五、行动引导：结尾引导收藏与私信领取资料。\n\n—— 本报告由爆文复刻引擎基于结构模板生成，请人工审校后发布。');
      const item = { id: uid(), title: p.title || ('【复刻】' + src + '-' + kw), type: '爆文复刻', keyword: kw, content: r.content, source: r.source, status: '待发布', createdAt: now() };
      DB.articles.unshift(item); logTask('内容创作', '爆文复刻', item.title);
      saveDB(); return { content: r.content, source: r.source, item };
    }
    case 'submitStateMedia': {
      const level = p.level || '省级';
      const pkg = p.pkg || '标准套餐';
      const media = { '中央级': ['人民网', '新华网', '央视网'], '省级': ['腾讯网', '新浪', '网易', '搜狐', '凤凰网'], '市级': ['地方门户', '行业垂直媒体'] }[level] || ['腾讯网', '新浪'];
      const item = { id: uid(), name: p.name || ('官媒投稿-' + (p.industry || '综合') + '-' + level), channel: '官媒', platform: media.join(','), article: p.article || '', region: p.region || '全国', industry: p.industry || '综合', level, pkg, dailyCount: 1, published: 0, status: '待执行', createdAt: now() };
      DB.publishTasks.unshift(item);
      media.forEach(m => DB.publishDetails.unshift({ id: uid(), task: item.name, article: item.article, platform: m, time: now(), status: '待投稿' }));
      logTask('全渠道发布', '官媒投稿', item.name + '，' + media.length + ' 家媒体');
      saveDB(); return { item };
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
      const n = Math.max(1, Number(p.slots) || 1);
      const cost = n * 50;
      DB.ledgers.unshift({ id: uid(), type: '算力', direction: '支出', amount: cost, reason: '购买 ' + n + ' 个声音槽位', createdAt: now() });
      DB.settings.voiceSlots = Number(DB.settings.voiceSlots || 0) + n;
      logTask('声音克隆', '购买槽位', n + ' 个，消耗 ' + cost + ' 算力');
      saveDB(); return { slots: DB.settings.voiceSlots, cost };
    }
    case 'autoIndexing': {
      const words = (DB.keywords || []).slice(0, Math.max(1, Math.min(Number(p.words) || 3, 10)));
      const platforms = (p.platforms && p.platforms.length ? p.platforms : ['豆包', '元宝', '千问']);
      const created = [];
      words.forEach(w => platforms.forEach(pl => created.push({ id: uid(), word: w.word, platform: pl, status: Math.random() > 0.4 ? '已收录' : '未收录', queryTime: now(), mode: '自动查收录' })));
      DB.indexingTasks.unshift(...created); logTask('AI查收录', '自动查收录', words.length + ' 词 × ' + platforms.length + ' 平台');
      saveDB(); return { items: created, count: created.length };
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
      const cmd = String(p.command || '').trim();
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
      title: '反代校验', detail: PROXY_SECRET ? '已启用 PROXY_SECRET，后端只接受反代转发' : '未启用：知道 8787 端口的人可绕过 HTTPS 直连',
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
const ADMIN_ONLY_ACTIONS = new Set(['createUser', 'toggleUser', 'resetUserPassword', 'handleResetRequest', 'resetDemo', 'importAll', 'generateCardKeys']);
const ADMIN_ONLY_COLLS = new Set(['users']);

function maskSettings(s) {
  const o = Object.assign({}, s || {});
  if (o.douyinClientSecret) o.douyinClientSecret = '******';
  if (o.aiApiKey) o.aiApiKey = '******';
  if (o.ttsApiKey) o.ttsApiKey = '******';
  if (o.payPrivateKey) o.payPrivateKey = '******';
  if (o.payWebhookSecret) o.payWebhookSecret = '******';
  if (o.barrageSignApiKey) o.barrageSignApiKey = '******';
  if (o.barrageBiliCookie) o.barrageBiliCookie = '******';
  if (o.pwdSmsWebhookSecret) o.pwdSmsWebhookSecret = '******';
  if (o.pwdEmailWebhookSecret) o.pwdEmailWebhookSecret = '******';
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
function publicUser(u) {
  const c = Object.assign({}, u);
  c.recoveryCodesRemaining = pwdRec.countRemainingRecoveryCodes(u && u.recoveryCodeHashes);
  delete c.password;
  delete c.aiApiKey;
  delete c.recoveryCodeHashes;
  delete c.pwdOtp;
  return c;
}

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
function clientMeta(req) {
  const ctx = store.context();
  const t = store.getTenant(ctx.dataTenant);
  const daysLeft = t && t.trialEndsAt ? Math.ceil((new Date(t.trialEndsAt) - Date.now()) / 86400000) : null;
  const trialExpired = !!(t && t.plan === '试用' && t.trialEndsAt && new Date(t.trialEndsAt) < new Date());
  const me = (DB.users || []).find(x => x.id === ctx.userId);
  const brand = currentBrand(req, { tenantId: ctx.dataTenant });
  return {
    tenant: t ? {
      id: t.id, name: t.name, plan: t.plan, status: t.status,
      brandId: t.brandId || '', trialEndsAt: t.trialEndsAt, expireAt: t.expireAt || '', daysLeft, trialExpired
    } : null,
    brand: brandLib.publicBrandView(brand),
    user: {
      id: ctx.userId, username: ctx.username, name: me ? me.name : ctx.username, role: ctx.role,
      phone: me ? (me.phone || '') : '',
      email: me ? (me.email || '') : '',
      recoveryCodesRemaining: me ? pwdRec.countRemainingRecoveryCodes(me.recoveryCodeHashes) : 0,
      recoveryCodesUpdatedAt: me ? (me.recoveryCodesUpdatedAt || '') : '',
      impersonate: ctx.impersonate,
      pwdMustChange: !!(me && me.pwdMustChange),
      pwdChangedAt: me ? (me.pwdChangedAt || '') : '',
      pwdAgeDays: me ? pol.passwordAgeDays(me.pwdChangedAt, Date.now()) : null
    },
    pwdGateway: (() => {
      const gw = getPlatformPwdGateway();
      return { smsReady: gw.smsReady, emailReady: gw.emailReady };
    })(),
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
    hostedAiAvailable: (() => { const ps = getPlatformHostedSettings(); return !!(ps.aiProvider && ps.aiProvider !== 'local' && ps.aiApiKey); })(),
    hostedTtsAvailable: tts.configured(getPlatformHostedSettings()),
    hasFfmpeg: audioFrag.hasFfmpeg(),
    isPlatform: ctx.tenantId === PLATFORM_TENANT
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
  return brandLib.resolveBrand(brands, { brandId, code: o.code, host });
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
  if (tenant.plan === '试用' && tenant.trialEndsAt && new Date(tenant.trialEndsAt) < new Date()) {
    return json(res, 402, { code: 402, msg: '试用期已结束，请联系平台开通正式套餐' });
  }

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
    '认证', '登录', hit.user.username, fresh && fresh.pwdMustChange ? '初始口令未修改' : '', ip);

  return json(res, 200, {
    code: 200, msg: '操作成功',
    data: {
      token, user: publicUser(fresh || hit.user),
      mustChangePassword: !!(fresh && fresh.pwdMustChange),
      tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan },
      settings: maskSettings(store.loadData(hit.tenantId).settings)
    }
  });
}

const registerThrottle = new Map();   // ip -> { n, resetAt }

async function doRegister(req, res, data) {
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
  // 自助注册口令由用户自己定，按普通账号强度要求（10 位 + 三类字符，挡住 123456 这类）
  const chk = pol.analyzePassword(password, { username, brand: name, minLength: 10 });
  if (!chk.ok) throw new Error('密码不符合要求：' + pol.explain(chk));
  if (store.usernameTaken(username)) throw new Error('该账号已被占用，请换一个');

  const brand = currentBrand(req, { code: data.brandCode || '' });
  const trialDays = Math.max(1, Number((brand.trial && brand.trial.days) || 3));
  const brandIdToBind = brand && brand.id && brand.id !== 'brand_default' ? brand.id : '';

  const tenant = store.createTenant({ name, plan: '试用', days: trialDays, contact: String(data.phone || ''), brandId: brandIdToBind });
  const admin = makeAdmin(username, password, String(data.contactName || '').trim() || (name + ' 管理员'), '企业管理员', { phone: data.phone, email: data.email });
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
      brand: brandLib.publicBrandView(brand),
      trial: brand.trial,
    }
  });
}

const forgotThrottle = new Map(); // ip -> { n, resetAt }
const ticketThrottle = new Map(); // ip -> { n, resetAt }
const recoveryLock = new Map();   // username(lower) -> { count, firstAt, lockedUntil }

function checkForgotIpLimit(req, map, max, windowMs) {
  const ip = ipOf(req);
  const cur = map.get(ip);
  const t = Date.now();
  if (cur && cur.n >= max && t < cur.resetAt) {
    return { ok: false, ip, wait: pol.humanRemain(cur.resetAt - t) };
  }
  const next = (cur && t < cur.resetAt) ? cur : { n: 0, resetAt: t + windowMs };
  next.n++;
  map.set(ip, next);
  return { ok: true, ip };
}

function getPlatformPwdGateway() {
  let ps = {};
  try {
    ps = withTenant(PLATFORM_TENANT, () => Object.assign({}, DB.settings || {}));
  } catch (e) { ps = {}; }
  return pwdRec.gatewayConfigFrom(ps, process.env);
}

function buildSecurityProfileView(u, ctx0 = {}) {
  const gw = getPlatformPwdGateway();
  const sessions = store.listSessions(u.id).map((s) => ({
    sid: crypto.createHash('sha256').update(String(s.token || '')).digest('hex').slice(0, 12),
    ip: s.ip || '-',
    at: s.at ? new Date(s.at).toISOString() : '',
    seenAt: s.seenAt ? new Date(s.seenAt).toISOString() : '',
    current: !!(ctx0.token && s.token === ctx0.token),
  }));
  return {
    id: u.id,
    username: u.username,
    name: u.name || u.username,
    role: u.role,
    phone: u.phone || '',
    email: u.email || '',
    pwdChangedAt: u.pwdChangedAt || '',
    pwdAgeDays: pol.passwordAgeDays(u.pwdChangedAt, Date.now()),
    pwdExpired: pol.passwordExpired(u.pwdChangedAt, Date.now()),
    pwdMustChange: !!u.pwdMustChange,
    minPasswordLength: pol.isAdminRole(u.role) ? pol.POLICY.adminMinLength : pol.POLICY.minLength,
    recoveryCodesRemaining: pwdRec.countRemainingRecoveryCodes(u.recoveryCodeHashes),
    recoveryCodesUpdatedAt: u.recoveryCodesUpdatedAt || '',
    sessions,
    gateway: { smsReady: gw.smsReady, emailReady: gw.emailReady },
  };
}

function syncTicketAcrossTenants(ticketId, patch, targetTenantId) {
  const apply = (tid) => {
    try {
      withTenant(tid, () => {
        if (!Array.isArray(DB.pwdResetRequests)) return;
        const row = DB.pwdResetRequests.find((x) => x.id === ticketId || x.ticketNo === ticketId);
        if (row) {
          Object.assign(row, patch);
          saveDB();
        }
      });
    } catch (e) { /* ignore missing tenant */ }
  };
  if (targetTenantId) apply(targetTenantId);
  apply(PLATFORM_TENANT);
}

function approveOrRejectResetTicket({ sourceTenantId, ticketId, decision, tempPassword, note, handlerCtx }) {
  const ticket = withTenant(sourceTenantId, () => {
    const list = Array.isArray(DB.pwdResetRequests) ? DB.pwdResetRequests : [];
    const hit = list.find((x) => x.id === ticketId || x.ticketNo === ticketId);
    return hit ? JSON.parse(JSON.stringify(hit)) : null;
  });
  if (!ticket) throw new Error('找回工单不存在');
  if (sourceTenantId !== PLATFORM_TENANT && ticket.targetTenantId && ticket.targetTenantId !== sourceTenantId) {
    throw new Error('无权操作其他企业的找回工单');
  }
  if (ticket.status && ticket.status !== '待审核') {
    throw new Error('该工单已处理（状态：' + ticket.status + '）');
  }

  const targetTid = ticket.targetTenantId || sourceTenantId;
  const handledAt = now();
  const handlerName = (handlerCtx && handlerCtx.username) || 'admin';
  const handleNote = String(note || '').trim().slice(0, 200);

  if (decision === 'reject') {
    const patch = { status: '已驳回', handledBy: handlerName, handledAt, handleNote };
    syncTicketAcrossTenants(ticket.id, patch, targetTid);
    store.audit(handlerCtx || { tenantId: sourceTenantId }, '认证', '驳回找回申请', ticket.targetUsername, handleNote, (handlerCtx && handlerCtx.ip) || '');
    return { ok: true, status: '已驳回', ticket: Object.assign({}, ticket, patch), msg: '已驳回该找回申请' };
  }

  const tenantObj = store.getTenant(targetTid);
  const out = withTenant(targetTid, () => {
    const u = (DB.users || []).find((x) => x.id === ticket.targetUserId || x.username === ticket.targetUsername);
    if (!u) throw new Error('目标用户账号不存在或已被删除');
    const minLen = pol.isAdminRole(u.role) ? 12 : 10;
    const brandName = (DB.settings && DB.settings.platformName) || (tenantObj && tenantObj.name) || '';
    const customPwd = String(tempPassword || '').trim();
    const finalPwd = customPwd || pwdRec.generateCompliantTempPassword({
      username: u.username,
      role: u.role,
      brand: brandName,
      minLength: Math.max(12, minLen),
    }, pol.analyzePassword);
    if (customPwd) {
      const chk = pol.analyzePassword(customPwd, { username: u.username, role: u.role, brand: brandName, minLength: minLen });
      if (!chk.ok) throw new Error('临时密码不符合要求：' + pol.explain(chk));
    }
    u.password = hashPwd(finalPwd);
    u.pwdChangedAt = '';
    u.pwdMustChange = true;
    u.pwdOtp = null;
    accountLock.delete(String(u.username || '').toLowerCase());
    recoveryLock.delete(String(u.username || '').toLowerCase());
    store.deleteUserSessions(u.id);
    saveDB();
    return { username: u.username, tempPassword: finalPwd };
  });

  const patch = { status: '已批准重置', handledBy: handlerName, handledAt, handleNote };
  syncTicketAcrossTenants(ticket.id, patch, targetTid);
  store.audit(handlerCtx || { tenantId: sourceTenantId }, '认证', '批准找回密码', out.username, '已生成一次性临时口令', (handlerCtx && handlerCtx.ip) || '');
  return {
    ok: true,
    status: '已批准重置',
    username: out.username,
    tempPassword: out.tempPassword,
    ticket: Object.assign({}, ticket, patch),
    msg: `已重置「${out.username}」的密码并踢出所有旧设备会话`,
  };
}

async function doForgotChannels(req, res, data) {
  const lim = checkForgotIpLimit(req, forgotThrottle, 20, 15 * 60 * 1000);
  if (!lim.ok) return json(res, 429, { code: 429, msg: '操作过于频繁，请 ' + lim.wait + '后再试' });
  const uname = String(data.username || '').trim();
  if (!uname) return json(res, 400, { code: 400, msg: '请输入登录账号' });
  const gw = getPlatformPwdGateway();
  const hits = store.findUsersByName(uname).filter((h) => h.user && h.user.status !== '停用');
  const hit = hits[0] || null;
  const u = hit ? hit.user : null;
  const hasPhone = !!(u && pwdRec.normalizePhone(u.phone));
  const hasEmail = !!(u && pwdRec.normalizeEmail(u.email));
  const recoveryLeft = u ? pwdRec.countRemainingRecoveryCodes(u.recoveryCodeHashes) : 0;
  return json(res, 200, {
    code: 200,
    data: {
      methods: {
        sms: !!(gw.smsReady && hasPhone),
        email: !!(gw.emailReady && hasEmail),
        recoveryCode: recoveryLeft > 0,
        ticket: true,
      },
      maskedPhone: (gw.smsReady && hasPhone) ? pwdRec.maskPhone(u.phone) : '',
      maskedEmail: (gw.emailReady && hasEmail) ? pwdRec.maskEmail(u.email) : '',
      smsGatewayConfigured: gw.smsReady,
      emailGatewayConfigured: gw.emailReady,
    },
  });
}

async function doForgotSendCode(req, res, data) {
  const lim = checkForgotIpLimit(req, forgotThrottle, 15, 15 * 60 * 1000);
  if (!lim.ok) return json(res, 429, { code: 429, msg: '请求过于频繁，请 ' + lim.wait + '后再试' });
  const uname = String(data.username || '').trim();
  const channel = String(data.channel || 'sms').trim().toLowerCase();
  const contact = String(data.contact || '').trim();
  if (!uname) return json(res, 400, { code: 400, msg: '请输入登录账号' });
  if (!['sms', 'email'].includes(channel)) return json(res, 400, { code: 400, msg: '不支持的验证方式' });
  if (!contact) return json(res, 400, { code: 400, msg: channel === 'sms' ? '请输入绑定的完整手机号' : '请输入绑定的完整邮箱' });

  const gw = getPlatformPwdGateway();
  if (channel === 'sms' && !gw.smsReady) return json(res, 400, { code: 400, msg: '平台尚未配置短信验证码网关，请使用备用恢复码或提交人工重置工单' });
  if (channel === 'email' && !gw.emailReady) return json(res, 400, { code: 400, msg: '平台尚未配置邮件验证码网关，请使用备用恢复码或提交人工重置工单' });

  const normInput = channel === 'sms' ? pwdRec.normalizePhone(contact) : pwdRec.normalizeEmail(contact);
  if (!normInput) return json(res, 400, { code: 400, msg: channel === 'sms' ? '手机号格式不正确' : '邮箱格式不正确' });

  const hits = store.findUsersByName(uname).filter((h) => h.user && h.user.status !== '停用');
  const hit = hits[0] || null;
  if (!hit) {
    return json(res, 200, { code: 200, msg: '如果账号与绑定方式匹配，验证码已发送（5 分钟内有效）', data: { ok: true, expiresInSeconds: 300 } });
  }

  const bound = channel === 'sms' ? pwdRec.normalizePhone(hit.user.phone) : pwdRec.normalizeEmail(hit.user.email);
  if (!bound || bound !== normInput) {
    return json(res, 200, { code: 200, msg: '如果账号与绑定方式匹配，验证码已发送（5 分钟内有效）', data: { ok: true, expiresInSeconds: 300 } });
  }

  const gate = withTenant(hit.tenantId, () => {
    const u = (DB.users || []).find((x) => x.id === hit.user.id);
    if (!u) return { error: '用户不存在' };
    const cool = pwdRec.canSendOtp(u.pwdOtp, Date.now());
    if (!cool.ok) return { cooldown: cool.waitSeconds };
    const created = pwdRec.createOtpRecord({ channel, target: bound, nowMs: Date.now() });
    const brandName = (DB.settings && DB.settings.platformName) || '智讯云播';
    u.pwdOtp = created.record;
    saveDB();
    return { code: created.code, brandName, username: u.username, userId: u.id };
  });

  if (gate.cooldown) {
    return json(res, 429, { code: 429, retryAfter: gate.cooldown, msg: `发送过于频繁，请 ${gate.cooldown} 秒后再试` });
  }
  try {
    await pwdRec.dispatchGatewayCode({
      channel,
      to: bound,
      code: gate.code,
      username: gate.username,
      brandName: gate.brandName,
      cfg: gw,
    });
  } catch (err) {
    withTenant(hit.tenantId, () => {
      const u = (DB.users || []).find((x) => x.id === hit.user.id);
      if (u) { u.pwdOtp = null; saveDB(); }
    });
    return json(res, 502, { code: 502, msg: '验证码发送失败：' + err.message });
  }

  store.audit({ tenantId: hit.tenantId, userId: gate.userId, username: gate.username, role: hit.user.role },
    '认证', '发送找回验证码', gate.username, channel, lim.ip);
  return json(res, 200, {
    code: 200,
    msg: '验证码已发送（5 分钟内有效）',
    data: {
      ok: true,
      channel,
      maskedTo: channel === 'sms' ? pwdRec.maskPhone(bound) : pwdRec.maskEmail(bound),
      expiresInSeconds: 300,
    },
  });
}

async function doForgotVerifyCode(req, res, data) {
  const lim = checkForgotIpLimit(req, forgotThrottle, 20, 15 * 60 * 1000);
  if (!lim.ok) return json(res, 429, { code: 429, msg: '尝试过于频繁，请 ' + lim.wait + '后再试' });
  const uname = String(data.username || '').trim();
  const channel = String(data.channel || 'sms').trim().toLowerCase();
  const contact = String(data.contact || '').trim();
  const code = String(data.code || '').trim();
  const newPwd = String(data.newPassword || '');
  if (!uname || !contact || !code || !newPwd) return json(res, 400, { code: 400, msg: '请完整填写账号、绑定手机/邮箱、验证码与新密码' });
  const normTarget = channel === 'sms' ? pwdRec.normalizePhone(contact) : pwdRec.normalizeEmail(contact);
  if (!normTarget) return json(res, 400, { code: 400, msg: '联系方式格式不正确' });

  const hits = store.findUsersByName(uname).filter((h) => h.user && h.user.status !== '停用');
  const hit = hits[0] || null;
  if (!hit) return json(res, 400, { code: 400, msg: '验证码不正确或已失效' });

  const out = withTenant(hit.tenantId, () => {
    const u = (DB.users || []).find((x) => x.id === hit.user.id);
    if (!u) return { error: '用户不存在' };
    const vr = pwdRec.verifyOtpAttempt(u.pwdOtp, { channel, target: normTarget, code, nowMs: Date.now() });
    u.pwdOtp = vr.record;
    if (!vr.ok) {
      saveDB();
      return { error: vr.msg };
    }
    const chk = pol.analyzePassword(newPwd, {
      username: u.username,
      role: u.role,
      brand: (DB.settings && DB.settings.platformName) || '',
      minLength: pol.isAdminRole(u.role) ? 12 : 10,
    });
    if (!chk.ok) {
      return { error: '新密码不符合要求：' + pol.explain(chk) };
    }
    u.password = hashPwd(newPwd);
    u.pwdChangedAt = now();
    u.pwdMustChange = false;
    u.pwdOtp = null;
    accountLock.delete(uname.toLowerCase());
    recoveryLock.delete(uname.toLowerCase());
    store.deleteUserSessions(u.id);
    saveDB();
    return { ok: true, userId: u.id, username: u.username, role: u.role };
  });

  if (out.error) return json(res, 400, { code: 400, msg: out.error });
  store.audit({ tenantId: hit.tenantId, userId: out.userId, username: out.username, role: out.role },
    '认证', '验证码找回改密', out.username, channel, lim.ip);
  return json(res, 200, { code: 200, msg: '密码已重置，请使用新密码登录', data: { ok: true, username: out.username } });
}

async function doForgotVerifyRecovery(req, res, data) {
  const lim = checkForgotIpLimit(req, forgotThrottle, 20, 15 * 60 * 1000);
  if (!lim.ok) return json(res, 429, { code: 429, msg: '尝试过于频繁，请 ' + lim.wait + '后再试' });
  const uname = String(data.username || '').trim();
  const unameKey = uname.toLowerCase();
  const recCode = String(data.recoveryCode || '').trim();
  const newPwd = String(data.newPassword || '');
  if (!uname || !recCode || !newPwd) return json(res, 400, { code: 400, msg: '请完整填写账号、备用恢复码与新密码' });

  const lock = pol.lockStatus(recoveryLock.get(unameKey), Date.now());
  if (lock.locked) {
    return json(res, 429, { code: 429, retryAfter: lock.retryAfterSeconds, msg: '恢复码验证失败次数过多，请 ' + pol.humanRemain(lock.remainMs) + '后再试' });
  }

  const hits = store.findUsersByName(uname).filter((h) => h.user && h.user.status !== '停用');
  const hit = hits[0] || null;
  if (!hit) {
    const r = pol.recordFailure(recoveryLock.get(unameKey), Date.now());
    recoveryLock.set(unameKey, r.state);
    return json(res, 400, { code: 400, msg: '账号不存在或恢复码不正确' });
  }

  const out = withTenant(hit.tenantId, () => {
    const u = (DB.users || []).find((x) => x.id === hit.user.id);
    if (!u) return { error: '用户不存在' };
    const vr = pwdRec.verifyAndConsumeRecoveryCode(u.recoveryCodeHashes || [], recCode, now());
    if (!vr.ok) return { badCode: true, error: '备用恢复码不正确或已使用' };
    const chk = pol.analyzePassword(newPwd, {
      username: u.username,
      role: u.role,
      brand: (DB.settings && DB.settings.platformName) || '',
      minLength: pol.isAdminRole(u.role) ? 12 : 10,
    });
    if (!chk.ok) return { error: '新密码不符合要求：' + pol.explain(chk) };
    u.recoveryCodeHashes = vr.hashes;
    u.password = hashPwd(newPwd);
    u.pwdChangedAt = now();
    u.pwdMustChange = false;
    u.pwdOtp = null;
    store.deleteUserSessions(u.id);
    saveDB();
    return { ok: true, remaining: vr.remaining, userId: u.id, username: u.username, role: u.role };
  });

  if (out.badCode) {
    const r = pol.recordFailure(recoveryLock.get(unameKey), Date.now());
    recoveryLock.set(unameKey, r.state);
    return json(res, 400, { code: 400, msg: out.error });
  }
  if (out.error) return json(res, 400, { code: 400, msg: out.error });

  accountLock.delete(unameKey);
  recoveryLock.delete(unameKey);
  store.audit({ tenantId: hit.tenantId, userId: out.userId, username: out.username, role: out.role },
    '认证', '恢复码找回改密', out.username, '剩余恢复码 ' + out.remaining + ' 组', lim.ip);
  return json(res, 200, {
    code: 200,
    msg: `密码已重置，请使用新密码登录（该恢复码已作废，剩余 ${out.remaining} 组）`,
    data: { ok: true, username: out.username, remaining: out.remaining },
  });
}

async function doForgotRequestReset(req, res, data) {
  const lim = checkForgotIpLimit(req, ticketThrottle, 8, 60 * 60 * 1000);
  if (!lim.ok) return json(res, 429, { code: 429, msg: '提交重置工单过于频繁，请 ' + lim.wait + '后再试' });
  const uname = String(data.username || '').trim();
  const contact = String(data.contact || '').trim().slice(0, 80);
  const reason = String(data.reason || '').trim().slice(0, 240);
  if (!uname) return json(res, 400, { code: 400, msg: '请填写需要找回密码的登录账号' });
  if (!contact) return json(res, 400, { code: 400, msg: '请填写您的手机或微信号，便于管理员核实身份' });

  const hits = store.findUsersByName(uname).filter((h) => h.user && h.user.status !== '停用');
  const hit = hits[0] || null;
  if (!hit) {
    const fakeNo = 'PR-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    return json(res, 200, {
      code: 200,
      msg: '重置申请已提交，如账号存在将由管理员审核处理',
      data: { ok: true, ticketNo: fakeNo, status: '待审核' },
    });
  }

  const tObj = store.getTenant(hit.tenantId);
  const ticket = withTenant(hit.tenantId, () => {
    if (!Array.isArray(DB.pwdResetRequests)) DB.pwdResetRequests = [];
    const existing = DB.pwdResetRequests.find((x) => x.targetUsername === hit.user.username && x.status === '待审核');
    if (existing) {
      existing.contact = contact;
      existing.reason = reason;
      existing.ip = lim.ip;
      existing.updatedAt = now();
      saveDB();
      return JSON.parse(JSON.stringify(existing));
    }
    const row = {
      id: uid(),
      ticketNo: 'PR-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      targetTenantId: hit.tenantId,
      targetTenantName: (tObj && tObj.name) || hit.tenantId,
      targetUserId: hit.user.id,
      targetUsername: hit.user.username,
      targetName: hit.user.name || hit.user.username,
      targetRole: hit.user.role || '普通用户',
      contact,
      reason: reason || '忘记密码申请重置',
      ip: lim.ip,
      status: '待审核',
      handledBy: '',
      handledAt: '',
      handleNote: '',
      createdAt: now(),
      updatedAt: now(),
    };
    DB.pwdResetRequests.unshift(row);
    if (!Array.isArray(DB.notices)) DB.notices = [];
    DB.notices.unshift({
      id: uid(),
      title: '密码找回审核申请 · ' + hit.user.username,
      content: `账号「${hit.user.username}」(${row.targetRole}) 提交了重置密码申请，联系方式：${contact}。请前往「用户与角色」审核处理。`,
      read: false,
      createdAt: now(),
    });
    saveDB();
    return JSON.parse(JSON.stringify(row));
  });

  if (hit.tenantId !== PLATFORM_TENANT && pol.isAdminRole(hit.user.role)) {
    withTenant(PLATFORM_TENANT, () => {
      if (!Array.isArray(DB.pwdResetRequests)) DB.pwdResetRequests = [];
      const dup = DB.pwdResetRequests.find((x) => x.id === ticket.id);
      if (dup) Object.assign(dup, ticket);
      else DB.pwdResetRequests.unshift(Object.assign({}, ticket));
      if (!Array.isArray(DB.notices)) DB.notices = [];
      DB.notices.unshift({
        id: uid(),
        title: '企业管理员密码找回 · ' + (ticket.targetTenantName || ''),
        content: `企业「${ticket.targetTenantName}」管理员账号「${ticket.targetUsername}」提交重置申请（联系方式：${contact}），请在「租户管理」审核。`,
        read: false,
        createdAt: now(),
      });
      saveDB();
    });
  }

  store.audit({ tenantId: hit.tenantId, userId: hit.user.id, username: hit.user.username, role: hit.user.role },
    '认证', '提交找回密码工单', ticket.ticketNo, contact, lim.ip);

  return json(res, 200, {
    code: 200,
    msg: `已提交找回申请（工单号 ${ticket.ticketNo}），请联系管理员审核`,
    data: { ok: true, ticketNo: ticket.ticketNo, status: ticket.status },
  });
}

function requirePlatform() {
  const ctx = store.context();
  if (!ctx || ctx.tenantId !== PLATFORM_TENANT) { const e = new Error('需要平台管理员权限'); e.status = 403; throw e; }
}

/** 平台侧建租户：一次事务写完租户行 + 初始数据 + 管理员（支持指定天数与绑定 OEM 品牌） */
function platformCreateTenant(data) {
  const name = String(data.name || '').trim();
  const username = String(data.adminUsername || '').trim();
  const password = String(data.adminPassword || '');
  if (name.length < 2) throw new Error('请填写企业名称');
  if (!/^[a-zA-Z0-9_]{4,20}$/.test(username)) throw new Error('管理员账号需为 4-20 位字母、数字或下划线');
  // 平台代开的初始口令是「平台知道、客户不知道」的口令，强度要求可以略低（客户首登必改），
  // 但仍要挡住 123456 / admin123 这类，否则等于没有门槛。
  const chk = pol.analyzePassword(password, { username, brand: name, minLength: 10 });
  if (!chk.ok) throw new Error('初始密码不符合要求：' + pol.explain(chk));
  if (store.usernameTaken(username)) throw new Error('该账号已被占用');

  const plan = data.plan || '标准';
  const brandId = String(data.brandId || '').trim();
  const brand = currentBrand(null, { brandId });
  const daysNum = Number(data.days);
  const effectiveDays = Number.isFinite(daysNum) && daysNum > 0 ? daysNum : (plan === '试用' ? Number((brand.trial && brand.trial.days) || 3) : 0);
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

/* 误直连后端端口（最常见是 http://127.0.0.1:8787）时，给浏览器一张能点的跳转页，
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
  /* 目的：即使 8787 端口被公网扫到，也无法绕过 HTTPS 直接调接口。      */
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
    const file = p === '/' ? '/index.html' : ((p === '/app' || p === '/app/' || p === '/h5' || p === '/h5/') ? '/app.html' : p);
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
    if (p === '/api/forgot-password/channels' && req.method === 'POST') return await doForgotChannels(req, res, data);
    if (p === '/api/forgot-password/send-code' && req.method === 'POST') return await doForgotSendCode(req, res, data);
    if (p === '/api/forgot-password/verify-code' && req.method === 'POST') return await doForgotVerifyCode(req, res, data);
    if (p === '/api/forgot-password/verify-recovery' && req.method === 'POST') return await doForgotVerifyRecovery(req, res, data);
    if (p === '/api/forgot-password/request-reset' && req.method === 'POST') return await doForgotRequestReset(req, res, data);

    // 公开白标品牌 & 客户端下载包（登录页/落地页/打包脚本直接拉取，不含敏感密钥）
    if (p === '/api/brand' && req.method === 'GET' && !req.headers.authorization) {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      return json(res, 200, { code: 200, data: brandLib.publicBrandView(br) });
    }
    if (p === '/api/client/downloads' && req.method === 'GET') {
      const br = currentBrand(req, { code: u.searchParams.get('brand') || '' });
      const manifest = clientPackager.buildClientManifest({ baseUrl: publicBaseUrl(req), brand: br, rootDir: ROOT });
      return json(res, 200, { code: 200, data: manifest });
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
            '/api/me', '/api/logout', '/api/action/changeOwnPassword', '/api/change-password', '/api/security/change-password', '/api/security/policy'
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
          const br = currentBrand(req, { tenantId: ctx.dataTenant, code: u.searchParams.get('brand') || '' });
          return json(res, 200, { code: 200, data: brandLib.publicBrandView(br) });
        }

        /* -------- 改密（强制改密时唯一放行的写接口） -------- */
        if ((p === '/api/change-password' || p === '/api/security/change-password') && req.method === 'POST') {
          const out = await handleAction('changeOwnPassword', data);
          store.audit(ctx, '认证', '修改密码', ctx.username, '强度：' + (out.level || ''), ctx.ip);
          return json(res, 200, { code: 200, msg: out.msg || '密码已更新', data: out });
        }
        if (p === '/api/security/policy' && req.method === 'GET') {
          return json(res, 200, { code: 200, data: {
            minLength: pol.isAdminRole(ctx.role) ? pol.POLICY.adminMinLength : pol.POLICY.minLength,
            maxLength: pol.POLICY.maxLength, minClasses: pol.POLICY.minClasses,
            passwordMaxAgeDays: pol.POLICY.passwordMaxAgeDays,
            accountFailLimit: pol.POLICY.accountFailLimit,
            accountLockMinutes: Math.round(pol.POLICY.accountLockMs / 60000),
            sessionIdleDays: Math.round(pol.POLICY.sessionIdleMs / 86400000),
            sessionMaxDays: Math.round(pol.POLICY.sessionMaxMs / 86400000),
            mustChangePassword: !!(me && me.pwdMustChange)
          } });
        }
        if (p === '/api/security/profile' && req.method === 'GET') {
          const uObj = (DB.users || []).find((x) => x.id === ctx.userId);
          if (!uObj) return json(res, 404, { code: 404, msg: '当前登录用户不存在' });
          return json(res, 200, { code: 200, data: buildSecurityProfileView(uObj, ctx) });
        }
        if (p === '/api/security/profile' && req.method === 'POST') {
          const out = await handleAction('updateOwnSecurityProfile', data);
          store.audit(ctx, '认证', '更新安全绑定', ctx.username, (out.profile && out.profile.phone ? '手机已绑 ' : '') + (out.profile && out.profile.email ? '邮箱已绑' : ''), ctx.ip);
          return json(res, 200, { code: 200, msg: out.msg, data: out.profile });
        }
        if (p === '/api/security/recovery-codes/regenerate' && req.method === 'POST') {
          const uObj = (DB.users || []).find((x) => x.id === ctx.userId);
          if (!uObj) return json(res, 404, { code: 404, msg: '当前登录用户不存在' });
          if (!checkPwd(data.password || '', uObj.password)) {
            return json(res, 400, { code: 400, msg: '当前登录密码不正确，验证通过后才可生成备用恢复码' });
          }
          const gen = pwdRec.generateRecoveryCodes(6, now());
          uObj.recoveryCodeHashes = gen.hashes;
          uObj.recoveryCodesUpdatedAt = now();
          saveDB();
          store.audit(ctx, '认证', '生成备用恢复码', ctx.username, '6 组一次性恢复码', ctx.ip);
          return json(res, 200, {
            code: 200,
            msg: '已生成 6 组一次性备用恢复码，请妥善保存（仅此一次完整显示）',
            data: {
              codes: gen.plainCodes,
              remaining: gen.plainCodes.length,
              updatedAt: uObj.recoveryCodesUpdatedAt,
            },
          });
        }
        if (p === '/api/security/sessions/revoke-others' && req.method === 'POST') {
          const kicked = store.deleteUserSessions(ctx.userId, ctx.token || '');
          store.audit(ctx, '认证', '踢出其他登录设备', ctx.username, '数量：' + kicked, ctx.ip);
          return json(res, 200, { code: 200, msg: kicked ? `已踢出 ${kicked} 台其他设备` : '当前没有其他在线设备', data: { kicked } });
        }
        if (p === '/api/security/reset-requests' && req.method === 'GET') {
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可查看找回工单' });
          const items = (Array.isArray(DB.pwdResetRequests) ? DB.pwdResetRequests : []).slice(0, 100);
          return json(res, 200, { code: 200, data: { items } });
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
          (safe.socialAccounts || []).forEach(a => { if (a.accessToken) a.accessToken = '******'; if (a.refreshToken) a.refreshToken = '******'; });
          (safe.users || []).forEach(x => {
            x.recoveryCodesRemaining = pwdRec.countRemainingRecoveryCodes(x.recoveryCodeHashes);
            delete x.password;
            delete x.aiApiKey;
            delete x.recoveryCodeHashes;
            delete x.pwdOtp;
          });
          safe.__ctx = clientMeta(req);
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
          if (patch.pwdSmsWebhookSecret === '******') delete patch.pwdSmsWebhookSecret;
          if (patch.pwdEmailWebhookSecret === '******') delete patch.pwdEmailWebhookSecret;
          const r = mergeSettings(patch); saveDB();
          store.audit(ctx, '系统', '修改配置', '', mergeSummary(r).slice(0, 300) || Object.keys(data).join(','), ctx.ip);
          return json(res, 200, { code: 200, data: maskSettings(DB.settings), ignored: r.ignored });
        }

        /* -------- 商业化套餐 / 在线订单 / 支付配置 -------- */
        if (p === '/api/pay/packages' && req.method === 'GET') {
          const br = currentBrand(req, { tenantId: ctx.dataTenant });
          const payCfg = getPlatformPaySettings();
          return json(res, 200, { code: 200, data: {
            brand: brandLib.publicBrandView(br),
            packages: br.packages || brandLib.DEFAULT_PACKAGES,
            pay: payLib.describePay(payCfg),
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
          const payCfg = getPlatformPaySettings();
          const payInfo = payLib.describePay(payCfg);
          const reqChannel = String(data.channel || '').trim().toLowerCase();
          const channel = ['mock', 'webhook', 'alipay'].includes(reqChannel) ? reqChannel : payInfo.provider;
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
          const realPay = payLib.payConfigured(payCfg);
          if (realPay && payCfg.payMockEnabled === false) {
            return json(res, 403, { code: 403, msg: '平台已启用真实支付通道，禁止模拟付款确认' });
          }
          const orderNo = String(data.orderNo || data.id || '').trim();
          if (!orderNo) return json(res, 400, { code: 400, msg: '缺少 orderNo' });
          const settled = settleOrderInTenant(ctx.dataTenant, orderNo, 'MOCK_' + uid().toUpperCase(), 'mock');
          return json(res, 200, { code: 200, msg: settled.alreadyPaid ? '订单已核销' : '演示支付成功，已实时入账', data: settled });
        }
        if (p === '/api/pay/config' && req.method === 'GET') {
          requirePlatform();
          const s = DB.settings || {};
          return json(res, 200, { code: 200, data: Object.assign(payLib.describePay(s), {
            payProvider: s.payProvider || 'mock',
            payAppId: s.payAppId || '',
            payPublicKey: s.payPublicKey || '',
            payPrivateKey: s.payPrivateKey ? '******' : '',
            payWebhookSecret: s.payWebhookSecret ? '******' : '',
            payNotifyUrl: s.payNotifyUrl || '',
            payMockEnabled: s.payMockEnabled !== false,
          }) });
        }
        if (p === '/api/pay/config' && req.method === 'POST') {
          requirePlatform();
          const patch = {};
          ['payProvider', 'payAppId', 'payPublicKey', 'payPrivateKey', 'payWebhookSecret', 'payNotifyUrl', 'payMockEnabled']
            .forEach((k) => { if (k in data) patch[k] = data[k]; });
          if (patch.payPrivateKey === '******') delete patch.payPrivateKey;
          if (patch.payWebhookSecret === '******') delete patch.payWebhookSecret;
          const r = mergeSettings(patch); saveDB();
          store.audit(ctx, '平台', '支付配置', patch.payProvider || '', mergeSummary(r).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, msg: '支付配置已保存', data: payLib.describePay(DB.settings) });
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
            tts: Object.assign({}, tts.describe(resolvedTts), { sourceMode: resolvedTts._ttsSourceMode || 'none' }),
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
        /** 音色复刻能力（前端据此显示「真实复刻 / 演示模式」徽章） */
        if (p === '/api/voice/capabilities' && req.method === 'GET') {
          const resolvedTts = resolveTenantTtsSettings(DB.settings || {});
          return json(res, 200, { code: 200, data: Object.assign({}, voiceClone.describe(resolvedTts), {
            sourceMode: resolvedTts._ttsSourceMode || 'none',
            publicBaseUrl: publicBaseUrl(req),
            activeVoices: (DB.voiceClones || []).filter((x) => x.mode !== 'demo').length,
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
          const st = DB.settings || {};
          const sess = await barrageHub.startCollector({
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
        if (p === '/api/douyin/auth-url' && req.method === 'GET') return json(res, 200, { code: 200, data: dyBuildAuthUrl() });
        if (p === '/api/douyin/refresh' && req.method === 'POST') return json(res, 200, { code: 200, data: await dyRefreshAccount(data.id) });
        if (p === '/api/douyin/demo' && req.method === 'POST') {
          const rec = dySaveAccount({ open_id: 'demo_' + uid(), nickname: '演示抖音账号' },
            { access_token: 'mock_act_' + uid(), refresh_token: 'mock_rft_' + uid(), open_id: 'demo_' + uid(), expires_in: 1296000, refresh_expires_in: 2592000, scope: 'user_info' }, true);
          return json(res, 200, { code: 200, data: rec });
        }

        /* -------- 平台控制台 -------- */
        if (p === '/api/platform/overview' && req.method === 'GET') {
          requirePlatform();
          const brands = Array.isArray(DB.brands) && DB.brands.length ? DB.brands : [brandLib.defaultBrand()];
          return json(res, 200, { code: 200, data: {
            stats: store.stats(), tenants: store.listTenants(), audit: store.listAudit({ limit: 50 }),
            brands, pay: payLib.describePay(DB.settings || {}),
            pwdResetRequests: (Array.isArray(DB.pwdResetRequests) ? DB.pwdResetRequests : []).slice(0, 100),
          } });
        }
        /* -------- 平台托管全局 AI / TTS 密钥池（供新租户零配置开箱即用） -------- */
        if (p === '/api/platform/hosted-keys' && req.method === 'GET') {
          requirePlatform();
          const s = DB.settings || {};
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
            voiceCloneTargetModel: s.voiceCloneTargetModel || tts.DEFAULT_ALIYUN_MODEL,
            ttsReady: tts.configured(s),
          } });
        }
        if (p === '/api/platform/hosted-keys' && req.method === 'POST') {
          requirePlatform();
          const patch = {};
          [
            'aiProvider', 'aiBaseUrl', 'aiModel', 'aiApiKey',
            'ttsProvider', 'ttsBaseUrl', 'ttsModel', 'ttsVoice', 'ttsFormat', 'ttsApiKey', 'voiceCloneTargetModel',
          ].forEach((k) => { if (k in data) patch[k] = data[k]; });
          if (patch.aiApiKey === '******') delete patch.aiApiKey;
          if (patch.ttsApiKey === '******') delete patch.ttsApiKey;
          const r = mergeSettings(patch);
          saveDB();
          store.audit(ctx, '平台', '托管密钥池配置', patch.ttsProvider || patch.aiProvider || '', mergeSummary(r).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, msg: '平台托管密钥池已更新（密钥加密落盘，租户不可见）', data: {
            aiReady: ai.configured(DB.settings || {}),
            ttsReady: tts.configured(DB.settings || {}),
          } });
        }
        /* -------- 平台找回密码短信/邮件验证码网关 & 跨租户管理员重置工单 -------- */
        if (p === '/api/platform/pwd-gateway' && req.method === 'GET') {
          requirePlatform();
          const s = DB.settings || {};
          const gw = pwdRec.gatewayConfigFrom(s, process.env);
          return json(res, 200, { code: 200, data: {
            pwdSmsWebhookUrl: s.pwdSmsWebhookUrl || '',
            pwdSmsWebhookSecret: s.pwdSmsWebhookSecret ? '******' : '',
            pwdEmailWebhookUrl: s.pwdEmailWebhookUrl || '',
            pwdEmailWebhookSecret: s.pwdEmailWebhookSecret ? '******' : '',
            pwdResetEmailFrom: s.pwdResetEmailFrom || '',
            smsReady: gw.smsReady,
            emailReady: gw.emailReady,
          } });
        }
        if (p === '/api/platform/pwd-gateway' && req.method === 'POST') {
          requirePlatform();
          const patch = {};
          ['pwdSmsWebhookUrl', 'pwdSmsWebhookSecret', 'pwdEmailWebhookUrl', 'pwdEmailWebhookSecret', 'pwdResetEmailFrom']
            .forEach((k) => { if (k in data) patch[k] = typeof data[k] === 'string' ? data[k].trim() : data[k]; });
          if (patch.pwdSmsWebhookUrl && !/^https?:\/\/\S+$/i.test(patch.pwdSmsWebhookUrl)) {
            return json(res, 400, { code: 400, msg: '短信网关 Webhook 地址需以 http:// 或 https:// 开头' });
          }
          if (patch.pwdEmailWebhookUrl && !/^https?:\/\/\S+$/i.test(patch.pwdEmailWebhookUrl)) {
            return json(res, 400, { code: 400, msg: '邮件网关 Webhook 地址需以 http:// 或 https:// 开头' });
          }
          if (patch.pwdSmsWebhookSecret === '******') delete patch.pwdSmsWebhookSecret;
          if (patch.pwdEmailWebhookSecret === '******') delete patch.pwdEmailWebhookSecret;
          const r = mergeSettings(patch);
          saveDB();
          const gw = pwdRec.gatewayConfigFrom(DB.settings || {}, process.env);
          store.audit(ctx, '平台', '验证码网关配置', '', mergeSummary(r).slice(0, 200), ctx.ip);
          return json(res, 200, { code: 200, msg: '找回密码验证码网关配置已保存', data: { smsReady: gw.smsReady, emailReady: gw.emailReady } });
        }
        if (p === '/api/platform/reset-requests' && req.method === 'GET') {
          requirePlatform();
          const items = (Array.isArray(DB.pwdResetRequests) ? DB.pwdResetRequests : []).slice(0, 100);
          return json(res, 200, { code: 200, data: { items } });
        }
        const prMatch = p.match(/^\/api\/platform\/reset-requests\/([^/]+)\/handle$/);
        if (prMatch && req.method === 'POST') {
          requirePlatform();
          const out = approveOrRejectResetTicket({
            sourceTenantId: PLATFORM_TENANT,
            ticketId: decodeURIComponent(prMatch[1]),
            decision: data.decision === 'reject' ? 'reject' : 'approve',
            tempPassword: data.tempPassword,
            note: data.note,
            handlerCtx: ctx,
          });
          return json(res, 200, { code: 200, msg: out.msg, data: out });
        }
        /* -------- 平台白标 OEM 品牌管理 -------- */
        if (p === '/api/platform/brands' && req.method === 'GET') {
          requirePlatform();
          const brands = Array.isArray(DB.brands) ? DB.brands : [];
          return json(res, 200, { code: 200, data: { items: brands, defaultBrand: brandLib.defaultBrand() } });
        }
        if (p === '/api/platform/brands' && req.method === 'POST') {
          requirePlatform();
          if (!Array.isArray(DB.brands)) DB.brands = [];
          const br = brandLib.normalizeBrand(data);
          if (DB.brands.some((x) => x.code === br.code)) {
            return json(res, 400, { code: 400, msg: '品牌编码已存在：' + br.code });
          }
          DB.brands.unshift(br);
          saveDB();
          store.audit(ctx, '平台', '新增OEM品牌', br.name, `${br.code} / ${br.domain || '-'}`, ctx.ip);
          return json(res, 200, { code: 200, msg: 'OEM 品牌已创建', data: br });
        }
        const brMatch = p.match(/^\/api\/platform\/brands\/([^/]+)$/);
        if (brMatch) {
          requirePlatform();
          const bid = decodeURIComponent(brMatch[1]);
          if (!Array.isArray(DB.brands)) DB.brands = [];
          const idx = DB.brands.findIndex((x) => x.id === bid || x.code === bid);
          if (idx < 0) return json(res, 404, { code: 404, msg: 'OEM 品牌不存在' });
          if (req.method === 'PATCH') {
            const updated = brandLib.normalizeBrand(data, DB.brands[idx]);
            DB.brands[idx] = updated;
            saveDB();
            store.audit(ctx, '平台', '修改OEM品牌', updated.name, updated.code, ctx.ip);
            return json(res, 200, { code: 200, msg: 'OEM 品牌已更新', data: updated });
          }
          if (req.method === 'DELETE') {
            const removed = DB.brands.splice(idx, 1)[0];
            saveDB();
            store.audit(ctx, '平台', '删除OEM品牌', removed.name, removed.code, ctx.ip);
            return json(res, 200, { code: 200, msg: '已删除' });
          }
          return json(res, 405, { code: 405, msg: '方法不支持' });
        }
        if (p === '/api/platform/tenants' && req.method === 'POST') {
          requirePlatform();
          const r = platformCreateTenant(data);
          store.audit(ctx, '平台', '开通租户', r.tenant.name, r.admin.username, ctx.ip);
          return json(res, 200, { code: 200, msg: '租户已开通', data: r.tenant });
        }
        const tMatch = p.match(/^\/api\/platform\/tenants\/([^/]+)(\/[a-z-]+)?$/);
        if (tMatch) {
          requirePlatform();
          const tid = tMatch[1], sub = tMatch[2] || '';
          const t = store.getTenant(tid);
          if (!t) return json(res, 404, { code: 404, msg: '租户不存在' });

          if (!sub && req.method === 'PATCH') {
            const patch = {};
            ['name', 'plan', 'status', 'brandId', 'trialEndsAt', 'expireAt', 'note', 'contact'].forEach(k => { if (k in data) patch[k] = data[k]; });
            if (tid === PLATFORM_TENANT && 'status' in patch && patch.status !== '正常') throw new Error('平台租户不可停用');
            const out = store.updateTenant(tid, patch);
            store.audit(ctx, '平台', '调整租户', out.name, JSON.stringify(patch).slice(0, 200), ctx.ip);
            return json(res, 200, { code: 200, msg: '已更新', data: out });
          }
          if (!sub && req.method === 'DELETE') {
            store.deleteTenant(tid);
            store.audit(ctx, '平台', '删除租户', t.name, '', ctx.ip);
            return json(res, 200, { code: 200, msg: '已删除' });
          }
          if (sub === '/reset-admin' && req.method === 'POST') {
            const pwd = String(data.password || '');
            const target = withTenant(tid, () => {
              const admin = (DB.users || []).find(x => x.role === '企业管理员') || (DB.users || [])[0];
              return admin ? JSON.parse(JSON.stringify(admin)) : null;
            });
            if (!target) throw new Error('该租户还没有管理员账号');
            const chk = pol.analyzePassword(pwd, { username: target.username, brand: t.name, minLength: 12 });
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
            const tk = store.createSession({ userId: ctx.userId, tenantId: PLATFORM_TENANT, impersonate: tid, ip: ctx.ip });
            store.audit(ctx, '平台', '进入租户', t.name, '', ctx.ip);
            return json(res, 200, { code: 200, msg: '已切换', data: { token: tk, tenant: t } });
          }
          return json(res, 405, { code: 405, msg: '方法不支持' });
        }

        /* -------- 审计日志（租户看自己，平台看全部） -------- */
        if (p === '/api/audit' && req.method === 'GET') {
          const limit = u.searchParams.get('limit') || 200;
          if (ctx.tenantId === PLATFORM_TENANT) return json(res, 200, { code: 200, data: store.listAudit({ limit }) });
          if (!isAdmin(ctx.role)) return json(res, 403, { code: 403, msg: '仅管理员可查看审计日志' });
          return json(res, 200, { code: 200, data: store.listAudit({ tenantId: ctx.dataTenant, limit }) });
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
          const out = await handleAction(name, data, req);
          store.audit(ctx, '动作', name, String(data.id || data.title || data.word || ''), JSON.stringify(data).slice(0, 300), ctx.ip);
          return json(res, 200, { code: 200, data: out });
        }

        /* -------- 通用 CRUD（自动限定在当前租户内） -------- */
        const parts = p.split('/').filter(Boolean);
        const coll = parts[1], id = parts[2];
        if (coll && OFFLINE_COLLS.has(coll)) {
          return json(res, 404, { code: 404, msg: '该模块已下线（本版本只提供直播语音能力）' });
        }
        if (!coll || !Array.isArray(DB[coll])) return json(res, 404, { code: 404, msg: '资源不存在' });
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && ADMIN_ONLY_COLLS.has(coll) && !isAdmin(ctx.role)) {
          return json(res, 403, { code: 403, msg: '仅管理员可管理账号' });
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
    return json(res, code, { code, msg: e.message || '请求处理失败' });
  }
});

/**
 * WebSocket 升级：/ws/live
 * HTTPS 反代（lib/https-proxy.js）已原生转发 upgrade，所以浏览器走 8443 时
 * 握手会原样透传到这里的 8787，无需额外配置。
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

