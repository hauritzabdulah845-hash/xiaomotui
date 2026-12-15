/**
 * 智讯云播 · 直播话术与合规助手
 * ------------------------------------------------------------
 * 能力来源：同用户的另一套产品「智讯语音」（E:/直播语音/智讯语音）里的
 *   server/script.js、server/reception.js、server/private-ai-scene.json。
 * 借的是「方法与结构」，代码按本项目的多租户 / 算力 / 审计体系重写：
 *
 *   1. 结构化话术：场景骨架 + 多版本 + 语义分段 + 变量密度替换（本地即可用，不耗算力）
 *   2. 话术合规自检：医疗功效 / 收益承诺 / 层级计酬 / 虚假背书 / 工具越界 / 紧迫施压 六类
 *   3. 弹幕七层过滤：NFKC + 同形字还原（加Ⅴ / 徽信 / vx）+ 联系方式 / 刷屏 / 负面 / 违规
 *   4. 接待话术：进场 / 关注 / 点赞 / 礼物 / 评论承接，多分支模板 + 建议间隔
 *   5. 回复建议：FAQ 优先 → 意图模板 → 安全兜底（绝不编造价格与承诺）
 *
 * 纯函数，无第三方依赖，不读写数据库；频率/刷屏状态按「租户+场次」隔离。
 */
'use strict';

const PRIVATE_TEMPLATE = (() => {
  try { return require('./templates/private-ai.json'); } catch (e) { return null; }
})();

/* ================================================================== */
/* 重点行业包（内置行业模板 + 问答规则 + 自检增项）                      */
/* ================================================================== */

const PRIVATE_DOMAIN_PACK = (() => {
  try { return require('./templates/private-domain-playbook.json'); } catch (e) { return null; }
})();

/** 行业名 → 行业包。包内容：script 分块话术（核心段带 {a|b} 防重变体）、qaRules 问答规则、preflight 自检增项、complianceNote 合规口径 */
const INDUSTRY_PACKS = {};
if (PRIVATE_DOMAIN_PACK && PRIVATE_DOMAIN_PACK.industry) INDUSTRY_PACKS[PRIVATE_DOMAIN_PACK.industry] = PRIVATE_DOMAIN_PACK;

function getIndustryPack(industry) {
  return INDUSTRY_PACKS[String(industry || '').trim()] || null;
}

function listIndustryPacks() {
  return Object.values(INDUSTRY_PACKS).map((p) => ({
    industry: p.industry, label: p.label, liveType: p.liveType || '普通', scene: p.scene || 'normal',
    hint: p.hint || '', complianceNote: p.complianceNote || '',
    skeleton: p.skeleton || (p.script || []).map((b) => b.name),
    blockCount: (p.script || []).length,
    qaCount: (p.qaRules || []).length,
    preflight: p.preflight || [],
  }));
}

/** 把行业包话术分块渲染成可播段落（{a|b} 按 seed 确定性选分支，{变量} 按 vars 替换） */
function buildPackScript(pack, vars = {}) {
  if (!pack || !Array.isArray(pack.script)) return [];
  const v = Object.assign({ seed: 'pack', group: '粉丝群' }, vars);
  return pack.script.map((b) => ({
    key: b.key, name: b.name, minutes: b.minutes || '', loop: !!b.loop,
    text: applyVars(b.text, v, 1, v.seed + b.key),
    cta: (b.cta || []).map((c) => applyVars(c, v, 1, v.seed + b.key)),
  }));
}

/** 开播自检：通用 8 条 + 该行业包的自检增项（无行业包时只有通用项） */
function preflightFor(industry) {
  const pack = getIndustryPack(industry);
  return pack && Array.isArray(pack.preflight) ? [...PREFLIGHT, ...pack.preflight] : [...PREFLIGHT];
}

const platformCaps = require('./platform-caps');

/* ================================================================== */
/* 一、平台风格                                                        */
/* ================================================================== */

const PLATFORMS = {
  douyin: {
    label: '抖音',
    style: '节奏紧凑、口语化、强留人和促单，多用短句和互动指令',
    hooks: ['刚进直播间的朋友先别急着划走', '屏幕前的家人们先扣个 1 让我看到你', '停留 30 秒听我说完再决定', '刚刷到的朋友先点个关注不迷路'],
    cta: ['点击下方小黄车直接看规格', '点个免费关注不迷路', '右下角点亮粉丝灯牌领福利']
  },
  shipinhao: {
    label: '视频号',
    style: '亲切可信、重私域沉淀、强调品质和售后，语速舒缓',
    hooks: ['老朋友都知道咱家脾气，只讲实在的', '新进来的朋友点个关注，后面开播不迷路', '今天慢下来跟大家把细节讲透'],
    cta: ['点关注进粉丝群看详细清单', '点个关注方便下次找不到我', '觉得实在可以转发给需要的朋友']
  },
  kuaishou: {
    label: '快手',
    style: '实在、接地气、重老铁信任，少套路多讲人话',
    hooks: ['老铁们看过来，今天咱不整任何虚的', '刚进屋的老铁扣个 666 报个到', '今天实打实给老铁们把价格打下来'],
    cta: ['点关注不迷路，咱天天都在', '下方小黄车 1 号链接直接拍', '有疑问直接打在公屏上']
  },
  xiaohongshu: {
    label: '小红书',
    style: '真诚分享、重体验感和细节，弱促销强种草',
    hooks: ['姐妹们先别划走，今天分享我自用很久的宝藏', '先把体验结论放前面，再看细节', '刚进来的姐妹记得先收藏起来慢慢看'],
    cta: ['左下角同款链接可以直接看细节', '有问题评论区打给我我挨个回', '主页还有更多真实测评笔记']
  },
  meituan: {
    label: '美团',
    style: '本地到店团购、核销透明、随时退无套路、多套餐对比',
    hooks: ['同城刷到的朋友停一下，附近门店核销福利来了', '平时逛街吃饭/做项目的先囤一张券再说', '看清楚套餐内容和适用门店，随时可退'],
    cta: ['点下方团购袋直接囤券，不用不花钱', '支持过期自动退，先锁优惠再预约', '发给同城朋友一起约着去最划算']
  }
};

const platformOf = (key) => PLATFORMS[key] || PLATFORMS.douyin;

/* ================================================================== */
/* 二、行业深度模板库 · 主播风格 · 万能积木句库                         */
/* ================================================================== */

const STYLE_PROFILES = {
  passion: {
    key: 'passion', label: '激情促单型',
    openers: ['{家人们|宝宝们|各位}抓紧脚步，', '{听我一句劝|重点来了}，', '{今天这场真是难得|错过这波等下次}，'],
    closers: ['喜欢的别犹豫，直接点开详情看看规格！', '拍下优先安排，有疑问马上在公屏问我！', '趁现在还有库存活动，先锁定再慢慢挑！'],
    toneHint: '节奏明快、口语短句、强化动作指令与福利感',
  },
  expert: {
    key: 'expert', label: '专业干货拆解',
    openers: ['先帮大家把核心参数拆解清楚，', '挑这类产品最关键看三点，', '咱不吹牛，直接对比材质与细节，'],
    closers: ['把需求打在公屏上，我按你的具体情况帮你选。', '所有细节透明公开，对照自己需求理性下单就行。', '参数和售后都在详情页写得清清楚楚。'],
    toneHint: '条理清晰、参数对比、强调专业选品标准与避坑点',
  },
  chatty: {
    key: 'chatty', label: '闺蜜/朋友种草',
    openers: ['跟大家像朋友聊天一样实话实说，', '我自己平时每天都在用，', '好多老粉昨天就在催我返场，'],
    closers: ['用得顺心比什么都重要，不懂的随时问我。', '先点关注交个朋友，觉得合适再带走。', '真的建议对比看看，不好用咱也不敢天天播。'],
    toneHint: '第一人称真实体验、温和自然、强调生活场景共鸣',
  },
  store: {
    key: 'store', label: '门店实景/产地直发',
    openers: ['现在镜头就在咱门店/仓库现场，', '所见即所得，现场直接给你们看实物，', '线下做实体这么多年靠的就是回头客，'],
    closers: ['附近同城可以直接过来，外地朋友当天现发！', '实体店和线上同权同质，售后随时找得到人。', '欢迎截图留存，线上线下服务一个标准。'],
    toneHint: '强实景信任、展示发货/门店画面、强调售后兜底与本地可核销',
  },
};

const INDUSTRY_TEMPLATES = {
  '通用电商': {
    key: '通用电商',
    pain: '很多朋友买东西最怕图片好看但拿到手质感一般、或者用两天就闲置。',
    proof: '咱们从选品源头把关，拿到手先摸质感、再试细节，不玩文字游戏。',
    scene: '不管是自己日常天天用，还是买给家人长辈，实用率都非常高。',
    guarantee: '支持平台七天无理由退换和运费险保障，收到不合适直接退，购物零压力。',
  },
  '餐饮美食': {
    key: '餐饮美食',
    pain: '同城出来聚餐最怕照骗、菜品分量缩水或者周末去还要加价排队。',
    proof: '今天镜头带大家看真材实料和门店现切现做，锅底、配菜、份量全部明码标价。',
    scene: '情侣约会、朋友小聚、一家老小周末改善伙食都很合适，点套餐比单点省一大截。',
    guarantee: '支持随时退、过期自动退，不用担心囤了券没时间来消费浪费钱。',
  },
  '美业丽人': {
    key: '美业丽人',
    pain: '姐妹们去门店做护理最怕隐形推销办卡，或者做完项目皮肤不适应。',
    proof: '咱们家坚持透明流程和温和体验，用什么产品、做多少分钟全部写进详情页，全程不强推。',
    scene: '平时熬夜暗沉、换季干燥或者周末想放松犒劳自己，花小钱享受一次整套护理。',
    guarantee: '支持提前预约时段，到店核销直接做，未核销随时可退，放心冲。',
  },
  '服饰穿搭': {
    key: '服饰穿搭',
    pain: '网上买衣服最头疼洗一次就缩水起球、或者版型挑人不遮肉显胖。',
    proof: '重点看面料克重、走线和版型剪裁，上身透气垂顺不软塌，微胖身材也能穿出利落感。',
    scene: '日常通勤、周末逛街、出门旅游拍照都很百搭，怎么搭配都不容易出错。',
    guarantee: '拍不确定尺码的报一下身高体重，我现场帮你推荐；支持七天无理由试穿退换。',
  },
  '食品生鲜': {
    key: '食品生鲜',
    pain: '买吃的大家最看重配料表干不干净、新不新鲜、大人小孩吃得放不放心。',
    proof: '今天直接给大家看配料表、生产日期和独立小包装设计，拒绝多余添加，锁鲜直发。',
    scene: '办公室解馋小零食、家里追剧囤货、或者给孩子当加餐点心都很合适。',
    guarantee: '坏果包赔、破损包赔，冷链或优先快递发货，收到有任何问题直接联系客服处理。',
  },
  '3C数码家电': {
    key: '3C数码家电',
    pain: '数码家电买回来最怕续航虚标、噪音大或者买完找不到售后维修。',
    proof: '给你们实测核心功率、噪音分贝和续航时间，重点配置一个不虚标，实用耐造。',
    scene: '租房改善幸福感、办公提效、或者送朋友当实用礼都很拿得出手。',
    guarantee: '正品保障带全国联保质保服务，拿回家放心用，不懂操作客服手把手教。',
  },
  '酒旅景区': {
    key: '酒旅景区',
    pain: '周末节假日带娃或陪家人出去玩，最怕现场买票贵、房型临时涨价订不上。',
    proof: '今天直播间把吃住玩门票打包成特惠套餐，价格透明，比现场单买划算很多。',
    scene: '周末近郊放松、亲子研学遛娃、或者情侣度假打卡都非常适合先囤后约。',
    guarantee: '支持先囤券后预约，未预约随时全额退，过期系统自动原路退回。',
  },
  '家居日百': {
    key: '家居日百',
    pain: '居家日用小物件看起来便宜，但买到劣质易坏的反而更添堵。',
    proof: '实打实看用料厚度、承重和收纳细节，拿在手里沉甸甸有质感，能用很久。',
    scene: '租房改造、新家添置、厨房卫生间整理收纳，装点一下家里整洁度立马提升。',
    guarantee: '破损补发、七天无理由退换，家里刚需消耗品多囤几件放着绝对用得上。',
  },
  '教育培训': {
    key: '教育培训',
    pain: '学习提升最怕买完课程没人管、听不懂跟不上、最后全吃灰。',
    proof: '咱们把核心大纲拆成可落地的步骤，搭配实操案例和答疑清单，零基础也能听懂上手。',
    scene: '适合想利用下班和周末系统提升技能、少走弯路的朋友循序渐进跟着学。',
    guarantee: '课程权益、服务范围和退费规则全部白纸黑字写清楚，不夸大效果，按节奏来。',
  },
  '汽车车品': {
    key: '汽车车品',
    pain: '车主买车品最怕车型不适配、夏天晒出异味或者安装麻烦还得花手工费。',
    proof: '专车适配设计加上环保无异味材质，手残党几分钟自己也能轻松装好。',
    scene: '日常通勤代步、跑长途自驾、新车提车防护都能显著提升驾驶舒适度。',
    guarantee: '拍下备注车型年份，不合适直接退换，安装过程有问题客服一对一发教程。',
  },
  '私域经营打法': {
    key: '私域经营打法',
    pain: '很多朋友做销售最怕跑断腿、请客吃饭花了钱，最后对方一句「我再考虑考虑」就没了下文。',
    proof: '这套打法把重复解释、筛选客户、基础培训交给标准化话术和工具，普通人照着步骤做，不用自己硬开口推销。',
    scene: '适合手里有产品、有服务，却卡在「不会讲、没人带、复制不下去」的朋友先看资料、再决定要不要继续。',
    guarantee: '学习群里的基础课和资料免费开放，不收学费；涉及产品购买或合作，费用和规则提前书面说明；个案不代表普遍结果，不承诺收益与效果。',
  },
};

const SNIPPET_BANK = [
  { group: '开场留人', items: [
    '{欢迎新进来的家人们|刚刷到直播间的朋友先停两秒}，今天把最核心的福利和细节一次讲透，不绕弯子。',
    '屏幕前的{宝宝们|朋友们|老铁们}，先点个免费关注不迷路，接下来 1 分钟讲清楚为什么值。',
    '正在挑{产品}的先别急着去别家比，留下来看一眼实物细节和今天直播间到手价再决定。',
  ] },
  { group: '痛点共鸣', items: [
    '是不是经常买回来才发现图片好看但用两天就不顺手？这次选品我就专门盯着这个痛点解决。',
    '很多朋友私信问我怎么选才不踩坑，其实只要盯住材质、规格和真实使用场景这三点就够了。',
  ] },
  { group: '卖点拆解', items: [
    '重点给你们看三个亮点：第一够实用不吃灰；第二细节做工经得起放大看；第三性价比确实高。',
    '把细节放到镜头前，大家自己看质感、看用料，好不好用一眼就能分辨出来。',
  ] },
  { group: '逼单促单', items: [
    '今天直播间专属到手价只要{价格}，算下来比平时单买划算太多了，需要的朋友直接看下方链接！',
    '有尺码、适用人群或者发货问题，别直接划走，在公屏打出来我现在就能直接给你答复。',
    '这波活动力度真的可以，刚需的{朋友们|家人们}趁库存齐先拍下锁定，收到不合适随时退。',
  ] },
  { group: '防重变量词（复制插入口播稿）', items: [
    '{家人们|宝宝们|朋友们|各位老粉}',
    '{点个关注|亮个灯牌|留个小赞}',
    '{直播间专属价|今天活动到手价|宠粉福利价}',
    '{下方小黄车|左下角 1 号链接|下方团购袋}',
    '{收到不合适支持七天无理由|不满意随时退换|先锁优惠不吃亏}',
  ] },
];

const listIndustries = () => Object.keys(INDUSTRY_TEMPLATES).map((k) => Object.assign({ name: k }, INDUSTRY_TEMPLATES[k]));
const listStyles = () => Object.values(STYLE_PROFILES).map(({ key, label, toneHint }) => ({ key, label, toneHint }));
const listSnippetBank = () => SNIPPET_BANK;

/* ================================================================== */
/* 三、话术骨架（电商带货 / 本地团购 / 普通聊天 / 私域引流）              */
/* ================================================================== */

const SKELETON = [
  { key: 'hook', name: '开场留人', build: (v, p, ind, st) => `${pick(v.seed + 'hook', p.hooks)}！${pick(v.seed + 'open', st.openers)}今天咱们重点把【${v.product}】给{家人们|朋友们|宝宝们}一次讲透，为什么这么多回头客都在等这一场，听我 60 秒说清楚。` },
  { key: 'intro', name: '产品亮相', build: (v, p, ind) => `先看今天的主角——【${v.product}】。${ind.pain}${v.selling ? '而咱们这款刚好直击痛点：' + v.selling + '，' : ''}${ind.proof}` },
  { key: 'value', name: '价值塑造与场景', loop: true, build: (v, p, ind) => `再来聊聊值不值、拿回家怎么用。${ind.scene}${v.selling ? '核心优势我再帮大家拎一遍：' + v.selling + '。' : ''}你拿它跟平时线下的同档位产品比一比做工、用料和体验，差距一下子就看出来了。` },
  { key: 'price', name: '报价促单', loop: true, build: (v, p, ind, st) => `${v.price ? `重点听好了，今天{直播间专属价|宠粉到手价}直接给到：${v.price}！` : '价格和组合福利我都挂在下方链接上了，点开就能看到明细。'}${pick(v.seed + 'cta', p.cta)}，${pick(v.seed + 'close', st.closers)}` },
  { key: 'trust', name: '信任售后保障', build: (v, p, ind) => `很多新进来的朋友会问售后靠不靠谱、适不适合自己。跟大家透个底：${v.afterSales ? v.afterSales + '。' : ind.guarantee}咱们做的是长久口碑生意，有什么顾虑直接看页面说明或者公屏打字问我。` },
  { key: 'interact', name: '互动暖场', loop: true, build: (v, p) => `直播间现在有没有用过咱家产品的老粉？用过觉得好的在公屏扣个「真实」或者「666」给新朋友做个参考。还在犹豫规格或者适合什么场景的朋友，把你的需求打在公屏上，我现场一个个回答大家！` },
  { key: 'close', name: '收尾引导', build: (v, p) => `这一轮【${v.product}】就先讲到这里，需要的{朋友们|家人们}记得${pick(v.seed + 'cta2', p.cta)}，还没下单的可以先点个免费关注不迷路，接下来继续下一轮讲解！` }
];

const GROUPBUY_SKELETON = [
  { key: 'hook', name: '开场留人', build: (v, p, ind, st) => `${pick(v.seed + 'hook', p.hooks)}！${pick(v.seed + 'open', st.openers)}同城刷到直播间的朋友注意了，今天给你们争取到了【${v.product}】超实在的团购福利，平时经常要消费的先停下来看一眼！` },
  { key: 'intro', name: '套餐明细拆解', loop: true, build: (v, p, ind) => `先把这份【${v.product}】套餐里到底包含什么给大家盘清楚，绝对不玩文字游戏：${v.selling || '核心主打菜品/核心项目全包，分量足、不缩水'}。${ind.proof}` },
  { key: 'value', name: '对比与适用场景', loop: true, build: (v, p, ind) => `${ind.pain}${ind.scene}平时你在店里按原价单买要花多少，今天在直播间直接囤团购券，相当于帮你省下一大笔预算，自己用、约朋友一起来或者带着家人体验都划算。` },
  { key: 'store', name: '核销方式与有效期', build: (v) => `大家最关心的核销规则我也统一说清楚：${v.rules || '下单之后订单里直接生成核销码，去门店出示给前台核销就行，不用复杂操作。门店周末通用规则、是否需要提前预约，详情页都标得清清楚楚，所见即所得！'}` },
  { key: 'price', name: '团购价与囤券催单', loop: true, build: (v, p, ind, st) => `${v.price ? `今天的直播间团购价只要 ${v.price}！` : '团购特惠价就在下方团购袋里，点击就能看多款套餐。'}建议经常过来的朋友一次可以先囤两份慢慢用，${pick(v.seed + 'cta', p.cta)}，${pick(v.seed + 'close', st.closers)}` },
  { key: 'trust', name: '随时退无忧保障', build: (v, p, ind) => `${v.afterSales ? v.afterSales + '。' : ind.guarantee}也就是你今天先把这个优惠价格锁在手里，后面想哪天去就哪天去；万一临时计划有变没来得及去核销，系统直接全额退给你，一分钱不损失！` },
  { key: 'close', name: '互动答疑与收尾', build: (v, p) => `想问附近哪家门店能用、停车方不方便、或者几个人吃够不够的朋友，现在直接打在公屏上！新朋友点个关注不迷路，需要的抓紧点下方链接锁定。` }
];

const NORMAL_LINES = [
  (v) => `老朋友都懂，今天不卖货、不推销，就纯纯跟{大家|朋友们}聊聊天、唠唠家常。`,
  (v) => `今天想跟大家聊聊【${v.product || '最近大家关心的事'}】，${v.selling ? '我自己琢磨出几个有意思的点：' + v.selling + '。' : '其实把细节捋清楚之后你会发现没那么复杂。'}`,
  () => `这个话题其实很多朋友都私下问过我，我结合自己碰过的真实情况，慢慢摊开讲给大家听，大家听个思路、做个参考。`,
  () => `听的过程中有任何不同想法，或者你有更好的经验，都可以直接发在评论区，我看到都会认真一条条回复。`,
  () => `刚点进来的新朋友如果觉得氛围还不错，可以点个免费关注，后面每次开播都能收到开播提醒，也不用急着走。`,
  () => `刚才评论区有几位朋友说得特别实在，我顺着这个话题再往下展开两句，咱们一起聊聊怎么避坑。`,
  () => `这一趴就先聊到这儿，感谢{屏幕前的家人们|各位老粉}一直陪着我聊这么久，点赞关注走一波，咱们接着往下唠！`
];

const SCENES = {
  goods: { key: 'goods', label: '带货直播', hint: '成交漏斗：开场留人 → 痛点亮相 → 价值场景 → 报价促单 → 售后信任 → 互动暖场 → 收尾', skeleton: ['开场留人', '产品亮相', '价值塑造与场景', '报价促单', '信任售后保障', '互动暖场', '收尾引导'] },
  groupbuy: { key: 'groupbuy', label: '团购直播', hint: '本地生活：开场留人 → 套餐拆解 → 对比场景 → 核销规则 → 团购催拍 → 随时退保障 → 答疑收尾', skeleton: ['开场留人', '套餐明细拆解', '对比与适用场景', '核销方式与有效期', '团购价与囤券催单', '随时退无忧保障', '互动答疑与收尾'] },
  normal: { key: 'normal', label: '普通直播', hint: '互动聊天为主，不报价、不催单、不造紧迫', skeleton: ['开场留人', '今日话题', '内容分享', '观众互动', '观点交流', '氛围维护', '收尾引导'] },
  private_ai: { key: 'private_ai', label: '私域引流', hint: '8 个可循环口播块，唯一目标是让人进群看说明', skeleton: (PRIVATE_TEMPLATE && PRIVATE_TEMPLATE.skeleton) || ['开场定调', '为什么做私域', '私域不是加好友', 'AI 帮上哪几件活', '一套能跑通的流程', '说明在群里', '边界与合规', '收尾引导'] }
};

/* ================================================================== */
/* 三、变量与确定性伪随机                                               */
/* ================================================================== */

function hash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const pick = (seed, arr) => (arr && arr.length ? arr[hash(seed) % arr.length] : '');

/**
 * 变量替换
 *   {产品} {价格} {卖点} {昵称} {问题} {行业} {群名}  → 取 vars
 *   {欢迎|感谢|谢谢}                                  → 多分支，按 seed 确定性选
 *   [昵称] [问题] [答案]                              → 接待模板语法
 * density 0~1：占位符替换比例，确定性（同输入同结果），0 全保留、1 全替换
 */
const VAR_ALIAS = {
  '产品': 'product', '价格': 'price', '卖点': 'selling', '福利': 'price',
  '昵称': 'nickname', '问题': 'question', '答案': 'answer', '行业': 'industry', '群名': 'group'
};

function applyVars(text, vars = {}, density = 1, seed = '') {
  const d = Math.max(0, Math.min(1, Number(density)));
  const v = vars || {};
  let out = String(text == null ? '' : text).replace(/\{([^{}]+)\}/g, (m, inner) => {
    const opts = String(inner).split('|').filter(Boolean);
    if (opts.length > 1) return pick(seed + '|' + inner, opts);
    const val = v[inner] !== undefined && v[inner] !== null
      ? v[inner]
      : (VAR_ALIAS[inner] ? v[VAR_ALIAS[inner]] : undefined);
    if (val === undefined || val === null || val === '') return m;
    if (d <= 0) return m;
    // 确定性分布：同一个占位符在同样的 density 下是否替换是固定的
    if (d < 1 && (hash(seed + '|' + inner + '|' + String(val)) % 100) / 100 >= d) return m;
    return String(val);
  });
  out = out.replace(/\[昵称\]/g, v.nickname || '朋友')
    .replace(/\[问题\]/g, v.question || '这个问题')
    .replace(/\[答案\]/g, v.answer || '我确认一下再回你');
  return out;
}

/* ================================================================== */
/* 四、分段与改写                                                      */
/* ================================================================== */

/** 语义分段：按句末标点切，超长单句保持整段，不改写原文 */
function segmentSemantic(text, targetLen = 300) {
  const sents = String(text || '').split(/(?<=[。！？!?；;])/).filter(x => x.trim());
  const out = [];
  let cur = '';
  for (const sent of sents) {
    if (cur.length + sent.length > targetLen && cur) { out.push(cur.trim()); cur = ''; }
    cur += sent;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/** 硬切分段：约 targetLen 字一段，优先在标点断句，超长单句才按字数切，不改写原文 */
function segmentHard(text, targetLen = 300) {
  const s = String(text || '').trim();
  if (!s) return [];
  const parts = s.split(/(?<=[。！？!?；;])/).filter(Boolean);
  const out = [];
  let cur = '';
  for (const part of parts) {
    if (part.length > targetLen) {
      if (cur) { out.push(cur); cur = ''; }
      let rest = part;
      while (rest.length > targetLen) { out.push(rest.slice(0, targetLen)); rest = rest.slice(targetLen); }
      cur = rest;
      continue;
    }
    if (cur.length + part.length > targetLen && cur) { out.push(cur); cur = ''; }
    cur += part;
  }
  if (cur.trim()) out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}

const segment = (text, len = 300, mode = 'semantic') => (mode === 'hard' ? segmentHard(text, len) : segmentSemantic(text, len));

const LEADS = ['接下来', '再说一个重点', '很多朋友问到', '这里划个重点', '言归正传'];

/** 三种改写模式：整篇原样 / 逐句加过渡语 / 中段随机编排（首尾固定） */
function rewrite(paras, mode = 'whole', seed = '') {
  if (mode === 'sentence') {
    return paras.map((p, i) => Object.assign({}, p, { text: (i ? pick(seed + 'lead' + i, LEADS) + '，' : '') + p.text }));
  }
  if (mode === 'random' && paras.length > 3) {
    const head = paras[0];
    const tail = paras[paras.length - 1];
    const mid = paras.slice(1, -1);
    for (let i = mid.length - 1; i > 0; i--) {
      const j = hash(seed + 'shuffle' + i) % (i + 1);
      [mid[i], mid[j]] = [mid[j], mid[i]];
    }
    return [head, ...mid, tail];
  }
  return paras;
}

/**
 * v2.6 P2-5 碎片化组合改写（文本碎片池，对标帮卖语音“碎片随机组合”）：
 * 把整篇话术按空行 / 语义分段切成碎片，首段 role=head（开场留人）、末段 role=tail
 * （收尾引导），中间 role=body。lockHead / lockTail 为 true 时首尾锁定不参与打乱。
 * 注意：这是文本碎片，不是 lib/audio-fragment.js 的音频碎片。
 * 确定性：同 seed 同顺序，便于测试与复现；seed 不同则顺序不同。
 */
function splitScriptFragments(text, opts = {}) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const parts = raw.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const segs = parts.length > 1 ? parts : segmentSemantic(raw, Number(opts.targetLen) || 300);
  return segs.map((s, i) => ({
    key: 'f' + (i + 1),
    index: i,
    text: s,
    role: i === 0 ? 'head' : (i === segs.length - 1 ? 'tail' : 'body'),
    locked: i === 0 ? (opts.lockHead !== false) : (i === segs.length - 1 ? (opts.lockTail !== false) : false),
  }));
}

/** 按锁定规则重组碎片：锁定段固定在原位，未锁定段确定性打乱。返回 { fragments, order, text }。 */
function recombineFragments(fragments, opts = {}) {
  const seed = String(opts.seed || 'frag');
  const list = (Array.isArray(fragments) ? fragments : []).map((f, i) => ({
    key: f.key || ('f' + (i + 1)),
    index: i,
    text: String(f.text || ''),
    role: f.role || (i === 0 ? 'head' : 'body'),
    locked: !!f.locked,
  })).filter((f) => f.text.trim());
  if (!list.length) return { fragments: [], order: [], text: '' };
  const lockedPos = new Set(list.filter((f) => f.locked).map((f) => f.index));
  const free = list.filter((f) => !f.locked);
  for (let i = free.length - 1; i > 0; i--) {
    const j = hash(seed + '|frag-shuffle|' + i) % (i + 1);
    [free[i], free[j]] = [free[j], free[i]];
  }
  const out = [];
  let fi = 0;
  for (let i = 0; i < list.length; i++) {
    if (lockedPos.has(i)) out.push(list[i]);
    else out.push(free[fi++]);
  }
  return {
    fragments: out,
    order: out.map((f) => f.key),
    text: out.map((f) => f.text).join('\n\n'),
  };
}

/* 拟人化：给稿子加口语语气词、停顿与轻微重复，确定性（同 seed 同结果） */
const FILLERS = ['嗯', '啊', '就是说', '你看', '对吧', '其实'];
function humanize(text, seed = '') {
  const sents = String(text || '').split(/(?<=[。！？!?；;])/).filter(x => x.trim());
  if (!sents.length) return String(text || '');
  return sents.map((s, i) => {
    let t = s.trim();
    // 每 2-3 句在句首加一个语气词（确定性挑词）
    if (i > 0 && hash(seed + 'hz' + i) % 3 !== 0) {
      t = pick(seed + 'filler' + i, FILLERS) + '，' + t;
    }
    // 长句中间加一次停顿标记（TTS 会读成自然停顿）
    if (t.length > 24) {
      const mid = Math.floor(t.length / 2);
      const cut = t.indexOf('，', mid - 6);
      if (cut > 0 && cut < t.length - 4) t = t.slice(0, cut + 1) + '……' + t.slice(cut + 1);
    }
    return t;
  }).join('');
}

/* ================================================================== */
/* 五、话术生成                                                        */
/* ================================================================== */

function privateAiBlocks(v) {
  // 私域场景刻意不报价、不承诺，留空时用安全默认值，绝不在稿子里留 {占位符} 让主播照读
  const vv = Object.assign({}, v);
  if (!vv.selling) vv.selling = '一套统一说明和一套可复制的流程';
  if (!vv.price) vv.price = '以群内说明为准';
  const tpl = PRIVATE_TEMPLATE;
  if (tpl && Array.isArray(tpl.script) && tpl.script.length) {
    return tpl.script.map(s => ({
      key: s.key, name: s.name, minutes: s.minutes || '', loop: !!s.loop,
      text: applyVars(s.text, vv, 1, v.seed + s.key),
      cta: (s.cta || []).map(c => applyVars(c, vv, 1, v.seed + s.key))
    }));
  }
  // 模板缺失时的通用 8 块骨架（不依赖外部文件，保证功能可用）
  const names = SCENES.private_ai.skeleton;
  const generic = [
    '刚进来的朋友先别急着划走，我先说清今天讲什么：不报价、不劝你买，只讲方法和资料在哪拿。',
    '为什么现在要把重心从「到处找人」挪到「服务好已经认识的人」，这里面的差别讲清楚。',
    '私域不是加个好友就完事，是能长期联系、能反复触达的关系。',
    'AI 在这件事上真正帮得上的是三件：整理内容、节省时间、把重复回答标准化。',
    '一套能跑通的流程：准备说明 → 固定输出 → 有人问就指向同一份资料。',
    '更细的说明我都放在{群名}里了，群公告第一份就是，自己看、不用回我。',
    '这里说清边界：不承诺收益、不承诺效果，涉及费用与规则一律以书面说明为准。',
    '今天就讲到这里，想看完整说明的进{群名}自取，按你自己的节奏来。'
  ];
  return names.map((name, i) => ({ key: 'p' + (i + 1), name, minutes: '', loop: i > 0 && i < 7, text: applyVars(generic[i] || '', vv, 1, v.seed + i), cta: [] }));
}

function industryOf(name) {
  const k = String(name || '').trim();
  return INDUSTRY_TEMPLATES[k] || INDUSTRY_TEMPLATES['通用电商'];
}

function styleOf(key) {
  const k = String(key || '').trim();
  return STYLE_PROFILES[k] || STYLE_PROFILES.passion;
}

/**
 * 生成话术段落
 * brief: { scene, platform, product, selling, price, tone, style, audience, industry, group, seed }
 * 返回 [{ key, name, text, minutes?, loop?, cta? }]
 */
function buildScript(brief = {}) {
  const sceneKey = SCENES[brief.scene] ? brief.scene : 'goods';
  const p = platformOf(brief.platform);
  const ind = industryOf(brief.industry);
  const st = styleOf(brief.style || brief.tone);
  const v = {
    product: String(brief.product || '').trim() || '今天的内容',
    selling: String(brief.selling || '').trim(),
    price: String(brief.price || '').trim(),
    industry: String(brief.industry || '').trim() || ind.key,
    group: String(brief.group || '').trim() || '粉丝群',
    nickname: String(brief.nickname || '').trim() || '朋友',
    // 小魔推口径的两个录入依据：核销规则 / 售后信息（有值时覆盖通用兜底口径）
    rules: String(brief.rules || '').trim(),
    afterSales: String(brief.afterSales || '').trim(),
    seed: String(brief.seed || (brief.product || '') + '|' + sceneKey + '|' + ind.key + '|' + st.key + '|' + (brief.selling || ''))
  };

  if (sceneKey === 'private_ai') return privateAiBlocks(v);

  if (sceneKey === 'normal') {
    return NORMAL_LINES.map((fn, i) => ({
      key: SKELETON[i].key, name: SCENES.normal.skeleton[i] || SKELETON[i].name,
      text: applyVars(fn(v), v, 1, v.seed + i)
    })).filter(x => x.text);
  }

  const skel = sceneKey === 'groupbuy' ? GROUPBUY_SKELETON : SKELETON;
  return skel.map((seg, i) => {
    const raw = seg.build(v, p, ind, st);
    const text = applyVars(raw, v, 1, v.seed + seg.key);
    return {
      key: seg.key,
      name: (SCENES[sceneKey] && SCENES[sceneKey].skeleton[i]) || seg.name,
      loop: !!seg.loop,
      text: text.trim()
    };
  }).filter(x => x.text);
}

/** 多版本：每版换钩子/主播口吻/改写策略，真实拉开差异以防同质化判重 */
function variants(brief = {}, count = 3) {
  const modes = ['whole', 'sentence', 'random'];
  const styleCycle = ['passion', 'expert', 'chatty', 'store'];
  const baseStyle = brief.style || '';
  const out = [];
  for (let i = 0; i < Math.max(1, Math.min(5, count)); i++) {
    const style = baseStyle ? baseStyle : styleCycle[i % styleCycle.length];
    const b = Object.assign({}, brief, {
      style,
      seed: String(brief.seed || brief.product || '') + '|v' + i + '|' + style
    });
    const paras = buildScript(b);
    const rw = rewrite(paras, modes[i % modes.length], b.seed);
    out.push({
      version: i + 1,
      style,
      styleLabel: styleOf(style).label,
      mode: modes[i % modes.length],
      chars: rw.reduce((s, p) => s + p.text.length, 0),
      paras: rw
    });
  }
  return out;
}

/** 把段落拼成适合提词器/复制粘贴的纯文本 */
function scriptToText(paras, withMinutes = true) {
  return (paras || []).map((p, i) => {
    const head = `【第${i + 1}段 · ${p.name}】` + (withMinutes && p.minutes ? p.minutes : '');
    const body = p.text + ((p.cta && p.cta.length) ? '\n（可换：' + p.cta.join(' / ') + '）' : '');
    return head + '\n' + body;
  }).join('\n\n');
}

/* ================================================================== */
/* 六、合规词库与话术自检                                              */
/* ================================================================== */

/**
 * 六类风险表述。
 *   hard = 硬红线，出现在对外话术里就可能被判违规/虚假宣传
 *   soft = 施压/紧迫类，平台允许但容易引起反感，提示即可
 */
const RISK_GROUPS = [
  {
    key: 'medical', label: '医疗功效', level: 'hard',
    words: ['治疗', '治好', '治愈', '根治', '降压', '降糖', '降脂', '降尿酸', '三高', '通血管', '排毒', '消炎', '防癌', '调理', '修复', '见效', '保证能好', '停药', '减药', '无副作用', '人人适用', '神药', '包治百病', '权威认证', '免检', 'fda']
  },
  {
    key: 'income', label: '收益承诺', level: 'hard',
    words: ['保证赚钱', '躺赚', '轻松赚', '稳赚', '包赚', '回本', '零风险', '兜底', '日加百人', '日加千人', '爆粉', '送钱', '暴利', '马上到手', '干了就给', '年入', '月入', '复购率90', '利润85', '无理由退款', '被动收入', '管道收益']
  },
  {
    key: 'pyramid', label: '层级计酬', level: 'hard',
    words: ['双轨', '太阳线', '拉人头', '下级', '伞下', '平级', '返利', '返点', '波比', '分红', '级差', '排线', '滑落', '公共线', '奖金制度', '晋升承诺', '总经销商', '原始股', '上市']
  },
  {
    key: 'endorse', label: '虚假背书', level: 'hard',
    words: ['专家研发', '医生推荐', '医院在用', '国医大师', '四大央媒', '央企背书', '绝不外传', '老师很牛']
  },
  {
    key: 'tool', label: '工具越界', level: 'hard',
    words: ['自动加人', '自动成交', '自动发消息', '代发', '保证出单', '包出单', '手把手带赚', '跟着做就赚', '加群就赚', '进群领钱', '进群就送钱', '扫码就有', '零成本躺赚']
  },
  {
    key: 'urgency', label: '紧迫施压', level: 'soft',
    words: ['限时', '名额', '最后机会', '最后几个', '群满即止', '抢位', '占位', '错过再等', '不进就亏', '今晚必须定', '赶紧', '趁热打铁', '免费送', '内部名额', '挑人', '听话照做', '进了就有']
  }
];

const RISK_INDEX = (() => {
  const m = new Map();
  for (const g of RISK_GROUPS) {
    for (const w of g.words) {
      const key = String(w).toLowerCase();
      if (!m.has(key)) m.set(key, g);   // 同一个词先出现的分组优先（hard 在前）
    }
  }
  return m;
})();

const RISK_WORDS = [...RISK_INDEX.keys()];

/* ================================================================== */
/* 六之二、否定语境护栏与导流表述自检                                  */
/* ================================================================== */

/**
 * 否定/禁止语境标记：合规提醒句（「不能讲治疗功效」「绝对不能夸大宣传」）
 * 里的敏感词是被禁止的对象，不是违规表述本身——审计不报硬红线、洗白不替换。
 */
const NEGATION_MARKERS = ['不能', '不得', '禁止', '不要', '严禁', '不许', '切勿', '不可以', '不允许', '不会', '没有', '勿'];

const CLAUSE_BREAKS = '。！？；;，,、\n';

/**
 * 判断 s[idx, idx+wordLen) 处的一次命中是否处在否定/禁止语境：
 *   · 同一分句内、命中之前出现否定标记（如「不能讲治疗功效」）；
 *   · 命中词本身是「绝对」且紧跟「不」（「绝对不能…」「绝对不发…」）；
 *   · 同一分句内、命中之后紧跟「不能/不得/禁止」类禁止表述（如「治疗功效不能讲」）。
 */
function isNegatedContext(s, idx, wordLen) {
  const str = String(s || '');
  let start = idx - 1;
  while (start >= 0 && CLAUSE_BREAKS.indexOf(str[start]) < 0) start--;
  const before = str.slice(start + 1, idx);
  if (NEGATION_MARKERS.some((m) => before.includes(m))) return true;
  const word = str.slice(idx, idx + wordLen);
  const afterStart = idx + wordLen;
  let end = afterStart;
  while (end < str.length && CLAUSE_BREAKS.indexOf(str[end]) < 0) end++;
  const after = str.slice(afterStart, end);
  if (word === '绝对' && after.startsWith('不')) return true;
  if (/^(不能|不得|禁止|不要|严禁|不许|切勿|不可以|不允许|勿)/.test(after)) return true;
  return false;
}

/**
 * 导流类表述词库：进群/加微信/免费领取/私信我/点关注进群等。
 * 只做风险提示、不自动改文（与六类硬红线分开计，不影响 auditText 的 pass 判定）。
 */
const DIVERSION_WORDS = [
  '进粉丝群', '点关注进群', '拉你进群', '拉人进群', '拉进群', '进群免费', '免费进群',
  '进群领', '进群', '学习群', '加群', '粉丝群',
  '加个微信', '加我微信', '加微信', '加v', '私信我',
  '免费领取', '免费领', '免费学习', '免费学', '领取资料', '领资料', '群里领',
];

/**
 * 导流表述自检：覆盖式匹配（长词优先，同一位置不重复计），
 * 返回命中明细 + 分平台风险口径（口径表在 lib/platform-caps.js，可维护）。
 * opts.platform 给定则 platformRisk 为该平台口径；platformRisks 恒给出主要平台对照。
 */
function auditDiversion(text, opts = {}) {
  const s = String(text || '');
  const lower = s.toLowerCase();
  const covered = new Array(s.length).fill(false);
  const hits = [];
  const words = [...DIVERSION_WORDS].sort((a, b) => b.length - a.length);
  for (const w of words) {
    const lw = w.toLowerCase();
    let idx = lower.indexOf(lw);
    while (idx >= 0 && hits.length < 200) {
      let overlap = false;
      for (let i = idx; i < idx + lw.length; i++) if (covered[i]) { overlap = true; break; }
      if (!overlap) {
        for (let i = idx; i < idx + lw.length; i++) covered[i] = true;
        hits.push({
          word: w, index: idx,
          snippet: s.slice(Math.max(0, idx - 10), Math.min(s.length, idx + w.length + 10)),
        });
      }
      idx = lower.indexOf(lw, idx + lw.length);
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const MAIN_PLATFORMS = ['douyin', 'wechat_channels', 'kuaishou', 'xiaohongshu'];
  return {
    count: hits.length,
    hits,
    platformRisk: opts.platform ? platformCaps.diversionRiskOf(opts.platform) : null,
    platformRisks: MAIN_PLATFORMS.map((id) => platformCaps.diversionRiskOf(id)),
    summary: hits.length
      ? `发现 ${hits.length} 处导流类表述（进群/加微信/免费领取等），请按平台口径降频或改站内引导`
      : '未发现导流类表述',
  };
}

/**
 * 话术合规自检
 * 返回 { pass, level, hardCount, softCount, groups, hits }
 */
function auditText(text, opts = {}) {
  const s = String(text || '');
  const lower = s.toLowerCase();
  const hits = [];
  const seen = new Set();
  for (const [word, group] of RISK_INDEX) {
    let idx = lower.indexOf(word);
    while (idx >= 0 && hits.length < 200) {
      const key = word + '@' + idx;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({
          word, group: group.key, groupLabel: group.label, level: group.level, index: idx,
          // 否定/禁止语境（合规提醒句）里的命中只标注不计红线，避免「不能讲治疗功效」误报
          negated: isNegatedContext(s, idx, word.length),
          snippet: s.slice(Math.max(0, idx - 10), Math.min(s.length, idx + word.length + 10))
        });
      }
      idx = lower.indexOf(word, idx + word.length);
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const negatedHits = hits.filter(h => h.negated);
  const hard = hits.filter(h => h.level === 'hard' && !h.negated);
  const soft = hits.filter(h => h.level === 'soft' && !h.negated);
  const hardGroups = [...new Set(hard.map(h => h.groupLabel))];
  const softGroups = [...new Set(soft.map(h => h.groupLabel))];
  const ignoreSoft = opts.ignoreSoft === true;
  const diversion = auditDiversion(s, { platform: opts.platform });
  return {
    pass: hard.length === 0 && (ignoreSoft || soft.length === 0),
    level: hard.length ? 'hard' : (soft.length ? 'soft' : 'ok'),
    hardCount: hard.length,
    softCount: soft.length,
    negatedCount: negatedHits.length,
    groups: hardGroups,
    softGroups,
    hits,
    diversion,
    summary: (hard.length
      ? `发现 ${hard.length} 处硬红线表述（${hardGroups.join('、')}），建议改写后再使用`
      : (soft.length ? `发现 ${soft.length} 处紧迫/施压类表述（${softGroups.join('、')}），建议弱化` : '未发现风险表述'))
      + (negatedHits.length ? `；另有 ${negatedHits.length} 处出现在禁止/否定语境（合规提醒句），已豁免不计红线` : '')
      + (diversion.count ? `；${diversion.summary}` : '')
  };
}

/** 把自检结果转成给人看的几行提示 */
function riskReport(audit) {
  if (!audit || !audit.hits.length) return '合规自检：未发现风险表述 ✓';
  const active = audit.hits.filter(h => !h.negated);
  const lines = active.slice(0, 8).map(h => `· 「${h.word}」(${h.groupLabel}) …${h.snippet}…`);
  const tail = [];
  if (active.length > 8) tail.push(`· 其余 ${active.length - 8} 处略`);
  if (audit.negatedCount) tail.push(`· 另有 ${audit.negatedCount} 处在禁止/否定语境（合规提醒句），已豁免`);
  if (audit.diversion && audit.diversion.count) tail.push(`· 导流表述 ${audit.diversion.count} 处（进群/加微信/免费领取等），请按平台口径降频`);
  return `合规自检：${audit.summary}\n` + lines.concat(tail).join('\n');
}

const DISCLAIMER = [
  '今天讲的是方法与工具，不构成任何收益、效果或结果承诺；涉及费用、权益、退出与合作规则，一律以书面说明和正式协议为准。',
  'AI 只做内容整理与建议，所有消息由使用者本人确认后发出；我们不代发、不自动加人、不获取通讯录，也不提供规避平台规则的方法。',
  '个案与演示不构成结果保证；是否继续了解、是否参与，均按你自己的节奏决定，我们不做催促。'
];

const PREFLIGHT = [
  '话术里有没有出现收益、见效天数、收入数字或复购率',
  '有没有出现制度、层级、返利、晋升、原始股',
  '有没有出现限时、名额、最后机会之类的话',
  '有没有把「进群」包装成带义务的福利或收益',
  '有没有承诺 AI 会自动加人、自动成交、自动发消息',
  '群公告/群文件里有没有同等口径的免责说明',
  '口头经不经得起录音、文字经不经得起截图',
  '所有回复是否仍由人工确认后才发出'
];

/* ================================================================== */
/* 七、弹幕过滤（七层链）                                              */
/* ================================================================== */

const HOMOGRAPH = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j',
  'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'α': 'a', 'ο': 'o', 'ρ': 'p', 'χ': 'x', 'ι': 'i', 'κ': 'k',
  'ν': 'v', '徽': '微'
};

const CONTACT_PATTERNS = [/加微/, /微信/, /私聊/, /私信我/, /扣扣/, /qq/, /电话/, /联系方式/, /加v/, /vx/, /wx/, /\d{11}/, /公众号/, /群号/];
const NEGATIVE_PATTERNS = [/傻/, /蠢/, /垃圾/, /骗子/, /滚蛋/, /去死/, /假货/, /举报/, /12315/, /骗人/];
const SEC_WORDS = ['洗钱', '刷单', '套现', '代开发票', '毒品', '枪支', '违禁品', '色情', '裸聊', '赌博', '站外'];
const MEANINGLESS_MAX = 6;

/** NFKC 规范化 + 同形字还原 + 剥离标点符号/emoji，输出小写 */
function normalizeText(input) {
  let s = String(input == null ? '' : input);
  if (typeof s.normalize === 'function') { try { s = s.normalize('NFKC'); } catch (e) { /* 忽略 */ } }
  const isPureLatin = /^[a-z]{3,}$/i.test(s);
  s = s.replace(/vx|wx/gi, '微信');
  const chars = Array.from(s);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    let ch = HOMOGRAPH[chars[i]] || chars[i];
    if (ch === 'v' && !isPureLatin) {
      const prev = /[a-z]/i.test(chars[i - 1] || '');
      const next = /[a-z]/i.test(chars[i + 1] || '');
      if (!prev && !next) { out += '微信'; continue; }
    }
    const cp = ch.codePointAt(0) || 0;
    const isPunctOrSymbol =
      cp <= 47 || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 127) ||
      (cp >= 8192 && cp <= 8303) || (cp >= 8592 && cp <= 11263) || (cp >= 12288 && cp <= 12351) ||
      (cp >= 65024 && cp <= 65039) || (cp >= 65280 && cp <= 65381) || (cp >= 65504 && cp <= 65510) ||
      (cp >= 126976 && cp <= 129791);
    if (!isPunctOrSymbol) out += ch;
  }
  return out.toLowerCase();
}

/* 刷屏状态：tenant|session -> Map(文本 -> 最近时间戳[]) */
const DUP_STORE = new Map();
function recordDup(scope, text, windowMs, threshold) {
  const key = String(scope || 'default');
  let bucket = DUP_STORE.get(key);
  if (!bucket) { bucket = new Map(); DUP_STORE.set(key, bucket); }
  const t = Date.now();
  const arr = (bucket.get(text) || []).filter(x => t - x <= windowMs);
  arr.push(t);
  bucket.set(text, arr);
  if (bucket.size > 500) {
    for (const k of bucket.keys()) {
      const a = bucket.get(k) || [];
      if (!a.length || t - a[a.length - 1] > windowMs) bucket.delete(k);
    }
  }
  return arr.length >= threshold;
}
function clearDup(scope) {
  if (scope) DUP_STORE.delete(String(scope));
  else DUP_STORE.clear();
}

/**
 * 七层过滤：空 → 自己回显 → 无意义 → 联系方式 → 关键词 → 重复刷屏 → 负面 → 内容安全 → 通过
 * options: { selfEcho, skipMeaningless, skipContact, keywords:[{words,reply}], dupScope, dupWindow, dupThreshold, skipNegative, skipSec, secWords, extraRisk }
 */
function filterText(text, options = {}) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { pass: false, reason: '空内容', layer: 'empty' };
  if (options.selfEcho) return { pass: false, reason: '自己回显', layer: 'selfEcho' };

  const normalized = normalizeText(raw);
  const compact = normalized.replace(/\s/g, '');

  if (options.skipMeaningless !== false) {
    if (!compact) return { pass: false, reason: '无意义内容', layer: 'meaningless', normalized };
    if (compact.length <= MEANINGLESS_MAX && /^[\d]+$/u.test(compact)) {
      return { pass: false, reason: '无意义内容', layer: 'meaningless', normalized };
    }
  }

  if (options.skipContact !== false && CONTACT_PATTERNS.some(re => re.test(normalized))) {
    return { pass: false, reason: '含联系方式', layer: 'contact', normalized };
  }

  if (Array.isArray(options.keywords)) {
    for (const rule of options.keywords) {
      const words = Array.isArray(rule.words) ? rule.words : (rule.word ? [rule.word] : []);
      if (words.some(w => w && normalized.includes(String(w).toLowerCase()))) {
        return { pass: true, handled: true, layer: 'keyword', reply: String(rule.reply || ''), normalized, text: raw };
      }
    }
  }

  if (options.dupScope) {
    const windowMs = Number(options.dupWindow) || 5000;
    const threshold = Number(options.dupThreshold) || 3;
    if (recordDup(options.dupScope, compact, windowMs, threshold)) {
      return { pass: false, reason: '重复刷屏', layer: 'dup', normalized };
    }
  }

  if (options.skipNegative !== false && NEGATIVE_PATTERNS.some(re => re.test(normalized))) {
    return { pass: false, reason: '负面评论', layer: 'negative', normalized };
  }

  if (options.skipSec !== false) {
    const extra = Array.isArray(options.secWords) ? options.secWords : [];
    const extraRisk = Array.isArray(options.extraRisk) ? options.extraRisk : [];
    if ([...SEC_WORDS, ...extra, ...extraRisk].some(w => normalized.includes(String(w).toLowerCase()))) {
      return { pass: false, reason: '含违规内容', layer: 'sec', normalized };
    }
  }

  return { pass: true, text: raw, normalized, layer: 'pass' };
}

/* ================================================================== */
/* 八、接待话术                                                        */
/* ================================================================== */

const MAX_VARIANTS = 3;

const RECEPTION = {
  welcome: {
    key: 'welcome', label: '进场欢迎', hint: '观众进入时给一句欢迎，顺势把「说明在群里」讲清楚', minInterval: 30,
    lines: [
      '{欢迎|热烈欢迎|很高兴见到}「[昵称]」{来到|进入}直播间，先别急着走，重点马上讲到。',
      '「[昵称]」来了，{扣个 1|打个招呼}让我看到你，有问题直接打在公屏上。',
      '{欢迎|欢迎欢迎}「[昵称]」，{想细看的|想看完整说明的}我放在{群名}里了，群公告第一份就是，自己看、不用回我。'
    ]
  },
  follow: {
    key: 'follow', label: '关注答谢', hint: '对方点关注后的一句答谢，不追问、不催单', minInterval: 15,
    lines: [
      '{感谢|谢谢}「[昵称]」的关注，{下次开播|后面开播}你就能收到提醒。',
      '「[昵称]」关注了，{感谢|谢谢}，有想了解的直接问，我看到就回，不着急。'
    ]
  },
  thumb: {
    key: 'thumb', label: '点赞答谢', hint: '点赞是最轻的互动，一句就够，别堆话', minInterval: 10,
    lines: [
      '{感谢|谢谢}「[昵称]」的点赞。',
      '「[昵称]」点了赞，{收到|看到了}，我{接着讲|继续往下说}。'
    ]
  },
  gift: {
    key: 'gift', label: '礼物答谢', hint: '逐条答谢，不做金额比较、不引导攀比', minInterval: 0,
    lines: [
      '{感谢|谢谢}「[昵称]」的{礼物|心意}，{太客气了|破费了}。',
      '「[昵称]」送的礼物收到了，{感谢|谢谢}，我{接着讲|继续}。'
    ]
  },
  reply: {
    key: 'reply', label: '评论承接', hint: '把答案套进模板；没有答案时只做承接，不编造', minInterval: 5,
    lines: [
      '「[昵称]」{问的|说的}这个，[答案]',
      '{看到|有}朋友问[问题]，「[昵称]」[答案]'
    ]
  }
};

const KIND_ORDER = ['welcome', 'follow', 'thumb', 'gift', 'reply'];

function receptionBuild(kind, input = {}) {
  const t = RECEPTION[kind] || RECEPTION.welcome;
  const nickname = String(input.nickname || '').trim().slice(0, 16) || '朋友';
  const vars = {
    nickname,
    question: String(input.question || '').trim().slice(0, 40),
    answer: String(input.answer || '').trim().slice(0, 120),
    group: String(input.group || '').trim().slice(0, 20) || '粉丝群'
  };
  const out = [];
  for (let i = 0; i < Math.min(MAX_VARIANTS, t.lines.length); i++) {
    const line = applyVars(t.lines[i].replace(/\{群名\}/g, vars.group), vars, 1, nickname + '|' + i);
    if (line && out.indexOf(line) < 0) out.push(line);
  }
  return { kind: t.key, label: t.label, reply: out[0] || '', variants: out, interval: t.minInterval, hint: t.hint };
}

/* 频率闸门：同租户+同场次+同观众+同类型，在建议间隔内不再重复给同一句 */
const GATE_STORE = new Map();
const GATE_MAX = 2000;

function gate(scope, kind, nickname, nowMs) {
  const t = RECEPTION[kind];
  if (!t || !t.minInterval) return { ok: true, interval: 0, waitMs: 0 };
  const key = String(scope || 'local') + '|' + kind + '|' + hash(String(nickname || ''));
  const now = Number(nowMs) || Date.now();
  const prev = GATE_STORE.get(key) || 0;
  const gap = t.minInterval * 1000;
  if (prev && now - prev < gap) return { ok: false, interval: t.minInterval, waitMs: gap - (now - prev) };
  GATE_STORE.set(key, now);
  if (GATE_STORE.size > GATE_MAX) GATE_STORE.clear();
  return { ok: true, interval: t.minInterval, waitMs: 0 };
}

const receptionKinds = () => KIND_ORDER.map(k => ({
  key: k, label: RECEPTION[k].label, hint: RECEPTION[k].hint,
  minInterval: RECEPTION[k].minInterval, count: RECEPTION[k].lines.length
}));

/* ================================================================== */
/* 九、回复建议                                                        */
/* ================================================================== */

const REPLY_INTENTS = [
  { key: 'group', label: '进群询问', words: ['怎么进群', '怎么加群', '进群', '加群', '群在哪', '群里有', '粉丝群', '群公告', '进粉丝群', '在哪看', '哪里看', '在哪领', '怎么领', '资料在哪', '在哪学', '怎么进', '进哪个群'], build: v => `点我头像进${v.group}，群公告写了资料顺序，群文件第一份就是说明；进群不用交钱、不用报名，看完觉得不合适可以退，按自己的节奏来。` },
  { key: 'free', label: '免费收费', words: ['免费', '收费', '要钱', '花钱', '付费', '学费', '收钱'], build: () => `学习群里的基础课和资料是免费开放的，不收学费；如果后续涉及产品购买或合作，费用和规则会提前书面说明，由你自己决定参不参加。` },
  { key: 'price', label: '价格询问', words: ['多少钱', '价格', '价位', '几块', '多少', '优惠', '便宜'], build: v => `价格统一说一下：${v.price || '以直播间页面显示为准'}。下单前再看一眼规格和活动，别着急。` },
  { key: 'stock', label: '库存规格', words: ['有货', '库存', '还有吗', '卖完了', '补货', '规格', '尺码'], build: () => `库存和规格以页面显示为准，我看到问题先记下来，稍后统一回复大家。` },
  { key: 'shipping', label: '发货售后', words: ['发货', '快递', '几天到', '包邮', '运费', '退货', '换货', '售后'], build: () => `发货和售后按商品页规则来，下单前可以看详情；特殊情况我会再单独说明。` },
  { key: 'howto', label: '怎么做', words: ['怎么做', '怎么开始', '如何开始', '如何做', '第一步', '从哪开始', '从哪里开始', '怎么操作', '怎么入手', '怎么参与', '不会做'], build: v => `第一步先看资料：点我头像进${v.group}，群公告里有资料目录和课程顺序，从第一课开始按顺序看；看不懂的在群里问，按自己的节奏来，不用着急。` },
  { key: 'usage', label: '使用效果', words: ['怎么用', '使用', '效果', '适合', '好用吗', '介绍', '卖点'], build: v => `这个问题问得好。简单说，${v.selling || v.product || '今天讲的内容'}是我重点讲的；我一会儿再展开讲一遍。` },
  { key: 'source', label: '来源资质', words: ['哪里', '厂家', '正品', '真假', '品牌'], build: () => `来源和资质以页面信息为准，我这里不夸大；你把详情点开看，有问题我再补充说明。` },
  { key: 'where', label: '购买入口', words: ['怎么买', '下单', '小黄车', '链接', '哪里买'], build: () => `购买入口在直播间页面，按页面提示操作就行；看不清的地方我可以再讲一遍。` }
];

function detectIntent(normalized) {
  const s = String(normalized || '');
  for (const it of REPLY_INTENTS) if (it.words.some(w => s.includes(w))) return it;
  return null;
}

/**
 * 回复建议（人工确认式）
 * input: { kind, question, nickname, platform, product, selling, price, group,
 *          faq:[{q,a}|{words,reply}], scope, secWords, nowMs }
 */
function suggestReply(input = {}) {
  const question = String(input.question || '').trim();
  const nickname = String(input.nickname || '').trim();
  const kind = String(input.kind || 'chat');
  const platform = PLATFORMS[input.platform] ? input.platform : 'douyin';
  const v = {
    product: String(input.product || '').trim() || '今天的内容',
    selling: String(input.selling || '').trim(),
    price: String(input.price || '').trim(),
    nickname: nickname || '朋友',
    question,
    group: String(input.group || '').trim() || '粉丝群'
  };
  const scope = String(input.scope || 'local');

  // 1) 接待类：进场 / 关注 / 点赞 / 礼物 / 评论承接
  const receptionKindsList = ['welcome', 'enter', 'follow', 'thumb', 'gift', 'reply'];
  if (receptionKindsList.indexOf(kind) >= 0 || (kind === 'chat' && !question)) {
    const rk = (kind === 'chat' || kind === 'enter') ? 'welcome' : kind;
    const r = receptionBuild(rk, { nickname, question, answer: input.answer, group: v.group });
    const g = gate(scope, rk, nickname, input.nowMs);
    const out = {
      reply: r.reply, variants: r.variants, source: 'reception', intent: rk, label: r.label,
      platform, mode: 'manual', filtered: null, interval: r.interval, hint: r.hint, gated: false, waitMs: 0, note: ''
    };
    if (!g.ok) {
      out.gated = true;
      out.waitMs = g.waitMs;
      out.note = `「${nickname || '这位朋友'}」的${r.label}刚给过建议，建议 ${r.interval} 秒内不必重复；确实要再说，换个版本别照读同一句。`;
      const alt = r.variants.find(x => x !== r.reply);
      if (alt) out.reply = alt;
    }
    return out;
  }

  // 2) FAQ 优先
  const faq = Array.isArray(input.faq) ? input.faq : [];
  const keywords = faq.map(f => ({
    words: Array.isArray(f.words) ? f.words : (f.q ? [f.q] : []),
    reply: f.a || f.reply || ''
  })).filter(x => x.words.length && x.reply);

  const filtered = filterText(question, {
    skipMeaningless: false,
    skipContact: true,
    skipNegative: true,
    skipSec: true,
    secWords: Array.isArray(input.secWords) ? input.secWords : [],
    keywords
  });

  if (filtered.handled && filtered.reply) {
    const reply = applyVars(String(filtered.reply), v, 1, scope);
    return { reply, variants: [reply], source: 'faq', intent: 'faq', platform, mode: 'manual', filtered };
  }
  if (!filtered.pass) {
    const reply = '这个问题我先确认一下，稍后统一回复大家。';
    return { reply, variants: [reply], source: 'safe', intent: 'safe', platform, mode: 'manual', filtered };
  }

  const it = detectIntent(filtered.normalized);
  const body = it ? it.build(v) : `这个问题我记下了：${question.slice(0, 24)}${question.length > 24 ? '…' : ''}。我先说个简短结论，稍后再展开。`;
  const reply = applyVars(body, v, 1, scope);
  const alt = (it && it.key === 'price')
    ? `价格以页面显示为准，活动价我再说一遍：${v.price || '请看直播间页面'}。`
    : `简单回一下：${reply}`;
  return { reply, variants: [reply, alt], source: 'local', intent: it ? it.key : 'generic', platform, mode: 'manual', filtered };
}

const COMPLIANCE_FIX_MAP = {
  // 医疗功效 -> 日常温和养护表达
  '包治百病': '日常呵护陪伴',
  '保证能好': '用起来体验更好',
  '无副作用': '用料温和舒适',
  '专家研发': '团队潜心打磨',
  '医生推荐': '口碑好评之选',
  '医院在用': '专业场景常见配置',
  '国医大师': '资深研发老师',
  '权威认证': '质检报告齐全',
  '四大央媒': '多平台口碑推荐',
  '央企背书': '正规品牌资质齐全',
  '绝不外传': '精心整理的方法',
  '老师很牛': '讲师经验丰富',
  '治疗': '日常养护',
  '治好': '舒缓照顾',
  '治愈': '温和陪伴',
  '根治': '日常注意打理',
  '降压': '日常健康管理',
  '降糖': '日常饮食配合',
  '降脂': '日常轻负担养护',
  '降尿酸': '日常清淡配合',
  '三高': '日常健康关注人群',
  '通血管': '日常活力养护',
  '排毒': '清爽负担轻',
  '消炎': '舒缓温和',
  '防癌': '注重日常营养',
  '调理': '温和养护',
  '修复': '细致呵护',
  '见效': '有直观感受',
  '停药': '谨遵专业建议',
  '减药': '谨遵专业建议',
  '人人适用': '适合大多数日常场景',
  '神药': '贴心好物',
  '免检': '按标准抽检',
  'fda': '合规备案',
  // 收益承诺 & 层级 & 工具越界
  '保证赚钱': '助力提升运营效率',
  '轻松赚': '把日常流程跑顺',
  '躺赚': '省时省力跑流程',
  '稳赚': '尽量少走弯路',
  '包赚': '用心做好细节',
  '零风险': '风险边界提前讲清',
  '回本': '逐步积累效果',
  '兜底': '明确服务与退换规则',
  '暴利': '性价比不错',
  '被动收入': '沉淀长期复利思路',
  '管道收益': '做好长期留存服务',
  '无理由退款': '按平台规则支持退换',
  '自动加人': '辅助整理客户跟进',
  '自动成交': '辅助提升承接效率',
  '自动发消息': '生成建议文案供人工确认',
  '保证出单': '帮助打磨开播流程',
  '包出单': '帮您完善话术细节',
  '手把手带赚': '手把手带练实操流程',
  '跟着做就赚': '跟着步骤练习上手',
  '加群就赚': '进群看详细资料清单',
  '进群领钱': '进群看活动规则说明',
  '进群就送钱': '进群查看粉丝专属福利说明',
  '零成本躺赚': '低门槛轻装上手',
  '双轨': '常规分组',
  '拉人头': '分享邀请',
  '原始股': '门店权益说明',
  '返利': '满减优惠',
  '返点': '活动折扣',
  '分红': '阶梯福利',
  '代发': '人工确认后发出',
  '日加百人': '逐步积累有效互动',
  '日加千人': '积累真实意向互动',
  '爆粉': '吸引精准关注',
  '送钱': '安排粉丝福利券',
  '马上到手': '拍下按流程安排',
  '干了就给': '按规则逐步推进',
  '月入': '经营参考',
  '年入': '年度参考',
  '复购率90': '老粉回头率高',
  '利润85': '空间可观',
  '下级': '团队协作伙伴',
  '伞下': '协作小组',
  '太阳线': '协作结构',
  '平级': '同组协作',
  '波比': '权益比例',
  '级差': '分档规则',
  '排线': '排期说明',
  '滑落': '自动顺延',
  '公共线': '共享排期',
  '奖金制度': '激励规则说明',
  '晋升承诺': '成长路径说明',
  '总经销商': '区域合作方',
  '上市': '长期规划',
  '扫码就有': '页面按规则查看',
  // 紧迫施压 & 广告极限词
  '最后机会': '今天这波活动先看看',
  '最后几个': '当前这一批库存',
  '今晚必须定': '先了解清楚再决定',
  '错过再等': '趁现在有活动先锁一下',
  '不进就亏': '建议先了解一下',
  '群满即止': '群内人数满后分批进',
  '内部名额': '直播间粉丝名额',
  '听话照做': '按步骤循序练习',
  '进了就有': '进群可以看详细清单',
  '全网最低': '直播间超值活动价',
  '最便宜': '性价比非常高',
  '第一名': '口碑优选',
  '绝对': '整体体验相当不错',
  '限时': '本场活动期间',
  '名额': '预约名额',
  '抢位': '先锁定名额',
  '占位': '先记一下名额',
  '赶紧': '有需要的朋友可以先看',
  '趁热打铁': '顺便把细节也看一看',
  '免费送': '随单附赠小礼物',
  '挑人': '按真实需求匹配',
};

const COMPLIANCE_FIX_KEYS = Object.keys(COMPLIANCE_FIX_MAP).sort((a, b) => b.length - a.length);

/**
 * 一键违规词/紧迫施压词洗白改写（带护栏）：
 *   · 否定/禁止语境里的命中不替换（「不能讲治疗功效」「绝对不能夸大宣传」是合规提醒，
 *     机械替换会把提醒句改坏），改为记入 skipped 提示人工确认；
 *   · 洗白改动占比过大时标 needsReview，提示「洗白改动较大，请人工复核」。
 * 返回 { text, fixedCount, changes, skipped, diffRatio, needsReview, reviewNote, beforeAudit, afterAudit }
 */
function autoFixCompliance(text, opts = {}) {
  const original = String(text || '');
  const beforeAudit = auditText(original, opts);
  let out = original;
  const changes = [];
  const skippedMap = new Map(); // word -> count（否定语境跳过）
  let replacedChars = 0;
  for (const k of COMPLIANCE_FIX_KEYS) {
    const rep = COMPLIANCE_FIX_MAP[k];
    const re = new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let count = 0;
    let skipped = 0;
    let rebuilt = '';
    let last = 0;
    let m;
    while ((m = re.exec(out)) !== null) {
      if (isNegatedContext(out, m.index, m[0].length)) {
        skipped++;
        continue; // 原样保留，rebuilt 不动（last 不推进，最终整段拼回）
      }
      rebuilt += out.slice(last, m.index) + rep;
      last = m.index + m[0].length;
      count++;
      replacedChars += m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    if (count > 0) {
      rebuilt += out.slice(last);
      out = rebuilt;
      changes.push({ from: k, to: rep, count });
    }
    if (skipped > 0) skippedMap.set(k, (skippedMap.get(k) || 0) + skipped);
  }
  const afterAudit = auditText(out, opts);
  const fixedCount = changes.reduce((s, c) => s + c.count, 0);
  const skipped = [...skippedMap.entries()].map(([from, count]) => ({
    from, count, reason: '否定/禁止语境（合规提醒句），未自动替换，请人工确认',
  }));
  const diffRatio = original.length ? replacedChars / original.length : 0;
  const needsReview = diffRatio > 0.1 || fixedCount >= 10;
  return {
    text: out, fixedCount, changes, skipped,
    diffRatio: Math.round(diffRatio * 1000) / 1000,
    needsReview,
    reviewNote: needsReview ? '洗白改动较大，请人工复核后再使用' : '',
    beforeAudit, afterAudit,
  };
}

/**
 * 同义泛化防重：把一段现有话术改写成 count 条语义一致、表达不同的轮播变体，
 * 并附带 "|||" 拼接格式可直接存入直播任务做"顺序轮播 + 变体随机抽播"。
 */
function generalizeVariants(text, opts = {}) {
  const raw = String(text || '').trim();
  const count = Math.max(2, Math.min(5, Number(opts.count) || 3));
  const seed = String(opts.seed || raw.slice(0, 24));
  if (!raw) return { variants: [], pooledText: '', chars: 0 };

  const openerPool = [
    ['跟大家实打实讲清楚，', '先给刚进来的朋友划个重点：', '很多朋友都在问这个细节，', '咱不绕弯子直接说核心，', '听我给你们捋一遍重点，'],
    ['注意看这个地方，', '再给大家补充一个很关键的点：', '用过或者了解过的都知道，', '实话实说这一块特别值得看，', '帮大家省掉比价踩坑的时间，'],
  ];
  const closerPool = [
    '不懂的直接打在公屏上我实时答复。',
    '喜欢的点开下方链接自己核对一下规格。',
    '先点个免费关注，有问题随时进直播间问我。',
    '适合自己的话趁活动先把优惠锁住再慢慢选。',
    '收到不满意按规则支持退换，放心看！',
  ];

  // 先做一轮可替换同义词语（不改数字和价格）
  const SYNONYMS = [
    ['朋友', ['家人们', '宝宝们', '老铁们', '各位伙伴']],
    ['非常', ['特别', '确实', '相当', '挺']],
    ['划算', ['超值', '实在', '性价比高', '省不少']],
    ['可以', ['完全能', '放心去', '直接就能']],
    ['今天', ['本场', '现在直播间', '这一波']],
    ['推荐', ['分享给', '安利给', '挑出来讲给']],
    ['细节', ['做工和用料', '核心看点', '真实参数']],
  ];

  const out = [];
  for (let i = 0; i < count; i++) {
    let line = applyVars(raw, opts.vars || {}, 1, seed + '|gen|' + i);
    for (const [src, targets] of SYNONYMS) {
      if (line.includes(src)) {
        const rep = targets[(i + hash(seed + src)) % targets.length];
        line = line.replace(src, rep);
      }
    }
    const mode = i === 0 ? 'whole' : (i % 2 === 1 ? 'sentence' : 'random');
    const r = rewrite([{ key: 'g' + i, name: '变体' + (i + 1), text: line }], mode, seed + '|rw|' + i);
    let txt = (r[0] && r[0].text) || line;
    const prefix = openerPool[i % openerPool.length][(i + hash(seed)) % 5];
    if (i > 0 && !txt.startsWith(prefix.slice(0, 4))) {
      txt = prefix + txt.replace(/^(另外，|重点来了，|说句实在话，|简单讲就是，|接下来，)/, '');
    }
    if (i > 0 && txt.length < 110) {
      txt = txt.replace(/[。！!？?]*$/, '，') + closerPool[(i + hash(seed + 'c')) % closerPool.length];
    }
    const cleaned = autoFixCompliance(txt).text;
    if (cleaned && out.indexOf(cleaned) < 0) out.push(cleaned);
  }
  return {
    variants: out,
    pooledText: out.join(' ||| '),
    count: out.length,
  };
}

function normalizeWordList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
  return String(val || '').split(/[,，\n;|]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/**
 * 四维屏蔽校验（入站弹幕）：主播账号回避 / 屏蔽用户 / 问题关键词屏蔽
 * guards: { hostNicknames, blockedUsers, blockedQuestionWords, blockedReplyWords }
 */
function checkBarrageGuard({ nickname, content, guards }) {
  const g = guards || {};
  const nick = String(nickname || '').trim().toLowerCase();
  const qNorm = normalizeText(content || '');
  const qRaw = String(content || '').trim().toLowerCase();

  const hosts = normalizeWordList(g.hostNicknames);
  if (nick && hosts.some((h) => h === nick || (h.length >= 2 && nick.includes(h)))) {
    return { pass: false, reason: '命中主播自发消息回避', layer: 'hostEcho' };
  }
  const blockedUsers = normalizeWordList(g.blockedUsers);
  if (nick && blockedUsers.some((u) => u === nick || nick.includes(u))) {
    return { pass: false, reason: '命中已屏蔽用户', layer: 'blockedUser' };
  }
  const qWords = normalizeWordList(g.blockedQuestionWords);
  for (const w of qWords) {
    const wn = normalizeText(w);
    if ((wn && qNorm.includes(wn)) || qRaw.includes(w)) {
      return { pass: false, reason: '命中问题关键词屏蔽（' + w + '）', layer: 'blockedQuestion' };
    }
  }
  return { pass: true };
}

/**
 * 四维屏蔽校验（出站回复词屏蔽）：防止 AI / 自动回复说出不希望出现的词
 */
function checkReplyGuard({ reply, guards }) {
  const g = guards || {};
  const rRaw = String(reply || '').trim().toLowerCase();
  const rNorm = normalizeText(rRaw);
  const words = normalizeWordList(g.blockedReplyWords);
  for (const w of words) {
    const wn = normalizeText(w);
    if ((wn && rNorm.includes(wn)) || rRaw.includes(w)) {
      return { pass: false, hitWord: w, reason: '命中回复关键词屏蔽（' + w + '）' };
    }
  }
  return { pass: true };
}

/* ================================================================== */
/* 十、批量与格式化输出                                                */
/* ================================================================== */

/** 批量回复建议：直播时一次粘贴多条观众问题（上限 12 条） */
function suggestBatch(items, base = {}) {
  const list = (Array.isArray(items) ? items : []).slice(0, 12);
  if (!list.length) return { total: 0, results: [], note: '没有可处理的问题' };
  const results = list.map((it, i) => {
    const o = typeof it === 'string' ? { question: it } : (it || {});
    const r = suggestReply(Object.assign({}, base, o, { scope: String(base.scope || 'local') }));
    return Object.assign({ index: i, question: o.question || '', nickname: o.nickname || '' }, r);
  });
  return { total: results.length, engine: 'local', results, note: '以上均为建议，需人工确认后使用' };
}

const LEVEL_LABEL = {
  empty: '空内容', selfEcho: '自己回显', hostEcho: '主播自发回避', blockedUser: '已屏蔽用户',
  blockedQuestion: '问题词屏蔽', meaningless: '无意义', contact: '联系方式', keyword: '关键词命中',
  dup: '重复刷屏', negative: '负面评论', sec: '违规内容', pass: '通过'
};
const layerLabel = (l) => LEVEL_LABEL[l] || l;

module.exports = {
  PLATFORMS, SCENES, SKELETON, GROUPBUY_SKELETON, INDUSTRY_TEMPLATES, STYLE_PROFILES, SNIPPET_BANK,
  RISK_GROUPS, RISK_WORDS, DISCLAIMER, PREFLIGHT,
  INDUSTRY_PACKS, getIndustryPack, listIndustryPacks, buildPackScript, preflightFor,
  NEGATION_MARKERS, isNegatedContext, DIVERSION_WORDS, auditDiversion,
  listIndustries, listStyles, listSnippetBank,
  applyVars, hash, pick,
  segment, segmentSemantic, segmentHard, rewrite, humanize, LEADS,
  splitScriptFragments, recombineFragments,
  buildScript, variants, scriptToText,
  auditText, riskReport, autoFixCompliance, generalizeVariants,
  normalizeText, filterText, clearDup, layerLabel,
  checkBarrageGuard, checkReplyGuard,
  receptionBuild, receptionKinds, gate, RECEPTION,
  suggestReply, suggestBatch, REPLY_INTENTS,
  PRIVATE_TEMPLATE
};
