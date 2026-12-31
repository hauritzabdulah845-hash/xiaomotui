'use strict';
/**
 * 集合字段类型登记表。
 *
 * 写入走 lib/record-merge.js 时按这张表归一类型；表里没声明的字段，
 * 会按"库里已有值的类型"推断，推断不出来就原样写入（未知键保留）。
 *
 * 只有真的需要"把字符串表单值归一成布尔/数字/数组"的集合才登记，
 * 不追求把 53 个集合全写一遍 —— 登记表越长越容易和 seed() 漂移。
 * 新增字段时：如果前端提交的是字符串而业务要布尔/数字，就加到对应的 fields 里。
 */

/** 单个直播平台的运行配置（每个平台一份）。 */
const LIVE_PLATFORM_CONFIG = {
  fields: {
    textReplyEnabled: 'bool',
    voiceReplyEnabled: 'bool',
    autoChatEnabled: 'bool',
    productPopupEnabled: 'bool',
    interactionEnabled: 'bool',
    welcomeEnabled: 'bool',
    language: 'string',
    simulation: 'string',
    note: 'string',
  },
  nullable: ['note'],
};

const SCHEMAS = {
  settings: {
    fields: {
      platformName: 'string', slogan: 'string', domain: 'string', contact: 'string',
      theme: 'string', industry: 'string', serviceExpire: 'string',
      算力单价: 'number', defaultSeatQuota: 'int',
      douyinClientKey: 'string', douyinClientSecret: 'string', douyinRedirectUri: 'string',
      douyinScope: 'string', douyinMock: 'bool',
      aiProvider: 'string', aiBaseUrl: 'string', aiModel: 'string', aiApiKey: 'string',
      allowPlatformKeyPool: 'bool',
      // 平台开关：是否允许租户自配 TTS Key（平台 settings，默认关=强制走平台池扣分）
      allowTenantTtsKey: 'bool',
      // 平台开关：是否允许自助注册试用（平台 settings，默认关=人工模式，账号由平台开通）
      allowSelfRegister: 'bool',
      // 显式关标记：用来覆盖 env ZX_ALLOW_SELF_REGISTER=1 的兜底
      allowSelfRegisterExplicit: 'bool',
      // 企业实名认证强制开关（平台设置，默认关：未认证不阻断开播）
      requireRealNameAuth: 'bool',
      // APP 版本发布（平台 settings，OEM 页「APP 版本发布」维护；见 lib/app-version.js）
      appVersionCode: 'int', appVersionName: 'string', appApkUrl: 'string',
      appChangelog: 'string', appForceUpdate: 'bool', appMinSupportedVersionCode: 'int',
      aiReplyMergeEnabled: 'bool', aiReplyMergeWindowMs: 'int', aiReplyMergeMaxItems: 'int',
      // TTS / 真实音色复刻：provider ∈ openai | aliyun | volc | custom
      ttsProvider: 'string', ttsBaseUrl: 'string', ttsApiKey: 'string', ttsModel: 'string',
      ttsVoice: 'string', ttsFormat: 'string', ttsTimeoutMs: 'int', ttsRetries: 'int',
      voiceCloneTargetModel: 'string',
      // 商业化支付通道配置（平台/租户）：provider ∈ mock | webhook | alipay
      payProvider: 'string', payAppId: 'string', payPublicKey: 'string',
      payPrivateKey: 'string', payWebhookSecret: 'string', payNotifyUrl: 'string', payMockEnabled: 'bool',
      // 多平台实时弹幕采集配置 + 四维屏蔽规则（问题词/回复词/屏蔽用户/主播回避昵称）
      barrageSignApiUrl: 'string', barrageSignApiKey: 'string', barrageBiliCookie: 'string', barrageAutoReply: 'bool',
      blockedQuestionWords: 'lines', blockedReplyWords: 'lines', blockedUsers: 'lines', hostNicknames: 'lines',
    },
    // 密钥类字段：提交空串时不覆盖。前端读回来的是 ******，用户不重填就等于"不改"。
    keepEmpty: ['douyinClientSecret', 'aiApiKey', 'ttsApiKey', 'payPrivateKey', 'payWebhookSecret', 'barrageSignApiKey', 'barrageBiliCookie'],
    // liveConfigs 是「平台 id → 平台配置」的映射：每个子对象按 LIVE_PLATFORM_CONFIG 归一，
    // 未提交的平台保持原样（不能让改一个平台把别的平台配置清掉）。
    nested: { liveConfigs: { mapOf: LIVE_PLATFORM_CONFIG } },
    maxLength: { platformName: 60, slogan: 120, domain: 120, aiBaseUrl: 300, aiModel: 120, ttsBaseUrl: 300, ttsModel: 120, payNotifyUrl: 300, barrageSignApiUrl: 300 },
  },

  /** 在线充值订单 */
  orders: {
    fields: {
      orderNo: 'string', tenantId: 'string', userId: 'string', username: 'string',
      brandCode: 'string', packageId: 'string', title: 'string',
      amountYuan: 'number', amountCents: 'int', channel: 'string', status: 'string',
      tradeNo: 'string', notifyUrl: 'string', payUrl: 'string', paidAt: 'string',
    },
    maxLength: { orderNo: 60, title: 80, tradeNo: 100 },
  },

  /** 白标 OEM 品牌配置（存平台租户） */
  brands: {
    fields: {
      code: 'string', name: 'string', slogan: 'string', domain: 'string',
      primaryColor: 'string', logoText: 'string', logoUrl: 'string',
      supportContact: 'string', icpNote: 'string', status: 'string',
    },
    maxLength: { code: 32, name: 40, slogan: 120, domain: 120 },
  },

  autoReplies: {
    fields: {
      type: 'string', keyword: 'string', reply: 'string',
      // 保留中文字面量：业务里到处是 `r.enabled === '启用'`，归一成布尔会全线失效。
      enabled: 'string',
      matchType: 'string', priority: 'int', minIntervalSeconds: 'int',
      voiceReply: 'string',
    },
    maxLength: { keyword: 120, reply: 2000 },
  },

  greetings: {
    fields: { name: 'string', content: 'string', start: 'string', end: 'string', enabled: 'string' },
    maxLength: { name: 60, content: 1000 },
  },

  liveSeats: {
    fields: {
      name: 'string', phone: 'string', status: 'string', expiry: 'string', hours: 'int', remark: 'string',
      // 归属与结算标记：origin=preset 是试用席位；settledAt 表示时长已发过（防重复入账）；permanent 表示算力直购永久激活
      origin: 'string', settledAt: 'string', grantedLedgerId: 'string', grantedHours: 'number', activatedAt: 'string', permanent: 'bool',
    },
    maxLength: { name: 60, remark: 300 },
  },

  /** 音色：真实复刻后带 providerVoiceId，未配置服务商时为演示模式 */
  voiceClones: {
    fields: {
      name: 'string', role: 'string', gender: 'string', language: 'string', dialect: 'string',
      engine: 'string', scope: 'string', duration: 'string', status: 'string',
      // 真实复刻字段
      mode: 'string', provider: 'string', providerVoiceId: 'string', providerModel: 'string', sampleFile: 'string',
      sampleSeconds: 'number', requestId: 'string', statusMessage: 'string',
      failReason: 'string', trainedAt: 'string', failedAt: 'string',
      // 轮询器字段
      pollCount: 'int', pollErrors: 'int', lastPolledAt: 'string', lastPollError: 'string',
    },
    maxLength: { name: 60, providerVoiceId: 160, providerModel: 120, sampleFile: 160, failReason: 500, statusMessage: 300 },
  },

  /** 商品素材库：话术与弹幕应答的「素材依据」，对齐小魔推「依据商品信息作答」 */
  products: {
    fields: {
      name: 'string', category: 'string', price: 'number', originPrice: 'number',
      stock: 'int', unit: 'string', image: 'string', status: 'string',
      sellingPoints: 'array', params: 'string', notes: 'string',
      // 小魔推形态的两个录入依据：核销规则 / 售后信息（生成的稿子里讲真实的核销与售后）
      rules: 'string', afterSales: 'string',
      origin: 'string',
    },
    maxLength: { name: 120, category: 60, image: 500, params: 1000, notes: 2000, rules: 500, afterSales: 500 },
  },

  seatCards: {
    fields: { code: 'string', source: 'string', quota: 'int', status: 'string' },
    maxLength: { code: 60 },
  },

  /** 开播任务：播控参数是嵌套对象，走 nested 递归合并，未知键一律保留 */
  liveTasks: {
    fields: {
      name: 'string', seatId: 'string', platform: 'string', liveUrl: 'string', roomId: 'string',
      scriptId: 'string', productId: 'string', activeProductId: 'string', activeSlotId: 'string',
      productQueue: 'array', timeSlots: 'array', semiAutoReply: 'bool',
      status: 'string', mode: 'string', language: 'string', dialect: 'string', customerPrompt: 'string',
      // 直播类型三分（带货/团购/普通）：带货用商品+价格机制+小黄车，团购用 groupBuy 字段，普通无商品字段
      liveType: 'string', priceMechanism: 'string', cartLink: 'string',
      // 归属：preset = 系统预置样例（不计入「我的」）；user = 客户自建
      origin: 'string',
    },
    nested: {
      groupBuy: { fields: { couponNote: 'string', storeAddress: 'string', businessHours: 'string' } },
      voice: { fields: { anchor: 'string', partners: 'array', rotateMinutes: 'int' } },
      audio: {
        fields: {
          mode: 'string', hostRatio: 'int', hostGapSec: 'int', auxGapSec: 'int',
          chunkSec: 'int', polyphoneRules: 'string',
          hostPoolId: 'string', auxPoolId: 'string', remixPoolId: 'string',
          hostAudios: 'array', auxAudios: 'array', remixAudios: 'array', skipWords: 'array',
        },
      },
      tellTime: {
        fields: {
          enabled: 'bool', style: 'string', intervalMinutes: 'int', template: 'string',
          quietStart: 'string', quietEnd: 'string', withOnline: 'bool', anchorAt: 'number',
        },
      },
      insert: { fields: { enabled: 'bool', idleSeconds: 'int', maxPerHour: 'int', templates: 'array' } },
      schedule: {
        fields: {
          enabled: 'bool', dailyStart: 'string', dailyStop: 'string',
          onceStartAt: 'string', onceStopAt: 'string',
          lastAutoStartDay: 'string', lastAutoStopDay: 'string',
          lastOnceStartAt: 'string', lastOnceStopAt: 'string',
        },
      },
    },
    maxLength: { name: 80, liveUrl: 500, customerPrompt: 3000, priceMechanism: 200, cartLink: 500 },
  },

  /** 场次模板：一键复用商品排期、分时段策略、音色与音频模式 */
  sessionTemplates: {
    fields: {
      name: 'string', platform: 'string', productId: 'string', scriptId: 'string',
      semiAutoReply: 'bool',
      productQueue: 'array', timeSlots: 'array', stream: 'array',
      note: 'string',
    },
    maxLength: { name: 80, note: 300 },
  },

  /** 碎音频切片与二创池 */
  audioFragments: {
    fields: {
      poolId: 'string', poolName: 'string', kind: 'string', index: 'int',
      file: 'string', url: 'string', durMs: 'int', bytes: 'int', text: 'string',
    },
    maxLength: { poolName: 80, file: 160, text: 500 },
  },

  /** 卡密：兑换直播时长 / 合成字数 */
  cardKeys: {
    fields: {
      code: 'string', product: 'string', quota: 'int', unit: 'string', status: 'string',
      batch: 'string', usedBy: 'string', usedAt: 'string',
    },
    maxLength: { code: 60, batch: 60 },
  },

  /** 播报流水：话术 / 报时 / 插话 */
  livePlayLogs: {
    fields: { taskId: 'string', task: 'string', type: 'string', name: 'string', text: 'string', voice: 'string', chars: 'int' },
    maxLength: { text: 4000 },
  },

  /** 场次记录：一次开播到关播，对账报表的唯一数据源 */
  liveSessions: {
    fields: {
      taskId: 'string', task: 'string', platform: 'string', startedAt: 'string', endedAt: 'string',
      billedMs: 'number', minutes: 'int', hours: 'number', billedHours: 'number', unpaidHours: 'number', status: 'string',
      peakSegment: 'string', note: 'string',
    },
    maxLength: { task: 80, note: 300 },
  },

  matrixTasks: {
    fields: {
      name: 'string', type: 'string', accounts: 'int', total: 'int', published: 'int',
      dailyCount: 'int', interval: 'int', continuous: 'bool', status: 'string',
    },
    maxLength: { name: 80 },
  },

  publishTasks: {
    fields: {
      name: 'string', channel: 'string', platform: 'string', article: 'string',
      region: 'string', dailyCount: 'int', published: 'int', status: 'string',
    },
    maxLength: { name: 80 },
  },

  schedules: {
    fields: { taskId: 'string', count: 'int', interval: 'int', continuous: 'bool', status: 'string' },
  },

  ledgers: {
    fields: { type: 'string', direction: 'string', amount: 'number', reason: 'string' },
    maxLength: { reason: 200 },
  },

  syntheticLedgers: {
    fields: {
      title: 'string', script: 'string', chars: 'int', duration: 'string', status: 'string',
      file: 'string', url: 'string', voice: 'string', provider: 'string', billableChars: 'int', parts: 'int',
    },
  },

  scripts: {
    fields: { scene: 'string', product: 'string', content: 'string', origin: 'string' },
    maxLength: { product: 120, content: 20000 },
  },

  liveRooms: {
    fields: { name: 'string', scene: 'string', status: 'string', planTime: 'string', remark: 'string' },
    maxLength: { name: 80, remark: 300 },
  },

  liveChats: {
    fields: { room: 'string', user: 'string', content: 'string', direction: 'string' },
    maxLength: { content: 2000 },
  },

  users: {
    fields: { username: 'string', name: 'string', role: 'string', status: 'string', seatQuota: 'int' },
    maxLength: { username: 40, name: 40 },
  },

  socialAccounts: {
    fields: {
      platform: 'string', nickname: 'string', avatar: 'string', openId: 'string', unionId: 'string',
      scope: 'string', accessToken: 'string', refreshToken: 'string',
      expiresAt: 'string', refreshExpiresAt: 'string', status: 'string', source: 'string',
    },
  },

  versions: {
    fields: { platform: 'string', version: 'string', force: 'bool', note: 'string' },
  },

  identity: {
    fields: { name: 'string', idCard: 'string', phone: 'string', status: 'string' },
  },
};

/** 该集合的 schema；没登记返回空对象（走类型推断 + 未知键保留）。 */
function schemaOf(coll) {
  return SCHEMAS[coll] || {};
}

module.exports = { SCHEMAS, schemaOf, LIVE_PLATFORM_CONFIG };
