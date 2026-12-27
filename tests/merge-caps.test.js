'use strict';
/**
 * 配置写入防丢字段 + 平台能力兜底 的回归测试。
 * 运行：node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert');

const { mergeRecord } = require('../lib/record-merge');
const { schemaOf, LIVE_PLATFORM_CONFIG } = require('../lib/schema');
const caps = require('../lib/platform-caps');

const settingsSchema = schemaOf('settings');

test('未知键：服务端不认识的新客户端字段必须原样保留', () => {
  const existing = { id: 'a1', platformName: '旧名', futureFlagFromMobile: { x: 1 }, anotherNewKey: 'keep' };
  const r = mergeRecord(existing, { platformName: '新名' }, settingsSchema);
  assert.equal(r.record.platformName, '新名');
  assert.deepEqual(r.record.futureFlagFromMobile, { x: 1 });
  assert.equal(r.record.anotherNewKey, 'keep');
  assert.deepEqual(r.changes.map(c => c.key), ['platformName']);
});

test('未知键：提交里带着库里没有的键，要写进去（向前兼容）', () => {
  const r = mergeRecord({ id: 'a1' }, { brandNewKey: 'v' }, settingsSchema);
  assert.equal(r.record.brandNewKey, 'v');
});

test('嵌套对象：只改 enabled，voices 不能消失', () => {
  const existing = {
    id: 'a1',
    subAnchor: { enabled: false, rotateMinutes: 10, voices: [{ voiceId: 9001, name: '小雅', promptText: '参考文本' }], mobileOnlyKey: 1 },
  };
  const r = mergeRecord(existing, { subAnchor: { enabled: true } }, {
    fields: { subAnchor: 'object' },
    nested: { subAnchor: { fields: { enabled: 'bool', rotateMinutes: 'int', voices: 'array' } } },
  });
  assert.equal(r.record.subAnchor.enabled, true);
  assert.equal(r.record.subAnchor.voices.length, 1);
  assert.equal(r.record.subAnchor.voices[0].voiceId, 9001);
  assert.equal(r.record.subAnchor.rotateMinutes, 10);
  assert.equal(r.record.subAnchor.mobileOnlyKey, 1, '嵌套里的未知子键也要保留');
});

test('嵌套对象：null 不允许时被忽略，不允许清空凭证类结构', () => {
  const r = mergeRecord({ id: 'a1', subAnchor: { enabled: true } }, { subAnchor: null }, {
    fields: { subAnchor: 'object' },
  });
  assert.equal(r.record.subAnchor.enabled, true);
  assert.ok(r.ignored.some(i => i.key === 'subAnchor' && i.reason === 'null-not-allowed'));
});

test('空串：不能把已有的布尔/数字冲掉', () => {
  const existing = { id: 'a1', productPopupEnabled: true, defaultSeatQuota: 100 };
  const r = mergeRecord(existing, { productPopupEnabled: '', defaultSeatQuota: '' }, settingsSchema);
  assert.equal(r.record.productPopupEnabled, true);
  assert.equal(r.record.defaultSeatQuota, 100);
  assert.deepEqual(r.ignored.map(i => i.reason), ['blank-skipped', 'blank-skipped']);
});

test('空串：字符串字段允许清空', () => {
  const r = mergeRecord({ id: 'a1', slogan: '旧口号' }, { slogan: '' }, settingsSchema);
  assert.equal(r.record.slogan, '');
});

test('空串：密钥字段受保护，不填 = 不改', () => {
  const r = mergeRecord({ id: 'a1', aiApiKey: 'sk-real' }, { aiApiKey: '' }, settingsSchema);
  assert.equal(r.record.aiApiKey, 'sk-real');
  assert.ok(r.ignored.some(i => i.key === 'aiApiKey' && i.reason === 'blank-protected'));
});

test('类型归一：字符串布尔 → 真布尔（"false" 不能再是真值）', () => {
  const r = mergeRecord({ id: 'a1', douyinMock: false }, { douyinMock: 'false' }, settingsSchema);
  assert.strictEqual(r.record.douyinMock, false);
  const r2 = mergeRecord({ id: 'a1', douyinMock: false }, { douyinMock: '是' }, settingsSchema);
  assert.strictEqual(r2.record.douyinMock, true);
  assert.deepEqual(r2.coerced.map(c => c.key), ['douyinMock']);
});

test('类型归一：中文开关字面量', () => {
  const r = mergeRecord({ id: 'a1', enabled: true }, { enabled: '停用' }, { fields: { enabled: 'bool' } });
  assert.strictEqual(r.record.enabled, false);
});

test('类型归一：数字字符串 → 数字', () => {
  const r = mergeRecord({ id: 'a1', defaultSeatQuota: 100 }, { defaultSeatQuota: ' 250 ' }, settingsSchema);
  assert.strictEqual(r.record.defaultSeatQuota, 250);
  const bad = mergeRecord({ id: 'a1', defaultSeatQuota: 100 }, { defaultSeatQuota: '很多' }, settingsSchema);
  assert.strictEqual(bad.record.defaultSeatQuota, 100);
  assert.ok(bad.ignored.some(i => i.key === 'defaultSeatQuota'));
});

test('数组：整体替换而不是合并', () => {
  const r = mergeRecord({ id: 'a1', tags: ['a', 'b'] }, { tags: ['c'] }, { fields: { tags: 'array' } });
  assert.deepEqual(r.record.tags, ['c']);
});

test('lines：一行一条的文本框 → 数组', () => {
  const r = mergeRecord({ id: 'a1', temps: [] }, { temps: '第一句\n第二句\n\n第三句' }, { fields: { temps: 'lines' } });
  assert.deepEqual(r.record.temps, ['第一句', '第二句', '第三句']);
});

test('不可变字段：id / createdAt 不能被外部改写', () => {
  const r = mergeRecord({ id: 'real', createdAt: '2026-01-01' }, { id: 'hack', createdAt: '2020-01-01', name: 'x' }, {});
  assert.equal(r.record.id, 'real');
  assert.equal(r.record.createdAt, '2026-01-01');
  assert.equal(r.record.name, 'x');
  assert.equal(r.ignored.filter(i => i.reason === 'immutable').length, 2);
});

test('不改入参：合并是纯函数', () => {
  const existing = { id: 'a1', platformName: '原名', nested: { a: 1 } };
  const snapshot = JSON.parse(JSON.stringify(existing));
  mergeRecord(existing, { platformName: '新名', nested: { b: 2 } }, { fields: { nested: 'object' } });
  assert.deepEqual(existing, snapshot);
});

test('无变化时 changed 为 false（前端可据此跳过写盘提示）', () => {
  const r = mergeRecord({ id: 'a1', platformName: '同名' }, { platformName: '同名' }, settingsSchema);
  assert.equal(r.changed, false);
});

test('平台能力：拼多多关掉公屏文字与自动发言，并回报原因', () => {
  const c = caps.capsOf('pinduoduo');
  assert.strictEqual(c.textReplyEnabled, false);
  assert.strictEqual(c.autoChatEnabled, false);
  assert.strictEqual(c.voiceReplyEnabled, true);

  const applied = caps.applyCaps({ textReplyEnabled: true, autoChatEnabled: true, voiceReplyEnabled: true }, 'pinduoduo');
  assert.strictEqual(applied.config.textReplyEnabled, false);
  assert.strictEqual(applied.config.autoChatEnabled, false);
  assert.equal(applied.enforced.length, 2);
  assert.ok(applied.enforced.some(e => e.key === 'textReplyEnabled' && /拼多多/.test(e.reason)));
});

test('平台能力：抖音普通直播没有商品弹窗，抖音电商有', () => {
  assert.strictEqual(caps.capsOf('douyin').productPopupEnabled, false);
  assert.strictEqual(caps.capsOf('douyin_ecommerce').productPopupEnabled, true);
  assert.strictEqual(caps.capsOf('kuaishou').productPopupEnabled, false);
  assert.strictEqual(caps.capsOf('kuaishou_shop').productPopupEnabled, true);
});

test('平台能力：互动采集只有抖音系', () => {
  for (const id of ['douyin', 'douyin_ecommerce', 'douyin_group']) {
    assert.strictEqual(caps.capsOf(id).interactionEnabled, true, id + ' 应支持互动采集');
  }
  for (const id of ['wechat_channels', 'taobao', 'pinduoduo', 'jd', 'xiaohongshu', 'kuaishou', 'bilibili']) {
    assert.strictEqual(caps.capsOf(id).interactionEnabled, false, id + ' 不应支持互动采集');
  }
});

test('平台解析：中文名 / 别名 / id 都能认出来', () => {
  assert.equal(caps.resolvePlatform('抖音'), 'douyin');
  assert.equal(caps.resolvePlatform('抖音普通直播'), 'douyin');
  assert.equal(caps.resolvePlatform('视频号'), 'wechat_channels');
  assert.equal(caps.resolvePlatform('B站'), 'bilibili');
  assert.equal(caps.resolvePlatform('kuaishou'), 'kuaishou');
  assert.equal(caps.resolvePlatform('火星直播'), null);
  assert.equal(caps.resolvePlatform(''), null);
});

test('平台能力：默认配置本身就不违反能力表', () => {
  for (const p of caps.PLATFORMS) {
    const d = caps.defaultsFor(p.id);
    const c = caps.capsOf(p.id);
    for (const key of Object.keys(c)) {
      if (c[key] === false) assert.strictEqual(d[key], false, p.id + ' 的默认值 ' + key + ' 与能力表冲突');
    }
    // 默认值再收敛一次不应产生任何 enforced（说明默认就是合法的）
    assert.equal(caps.applyCaps(d, p.id).enforced.length, 0, p.id + ' 的默认值被收敛了');
  }
});

test('平台能力：13 个平台都在册且 id 不重复', () => {
  assert.equal(caps.PLATFORMS.length, 13);
  assert.equal(new Set(caps.PLATFORMS.map(p => p.id)).size, 13);
  assert.ok(caps.listPlatforms().every(p => Array.isArray(p.disabled)));
});

test('直播平台配置 schema：开关字段都是 bool，语言是 string', () => {  assert.equal(LIVE_PLATFORM_CONFIG.fields.textReplyEnabled, 'bool');
  assert.equal(LIVE_PLATFORM_CONFIG.fields.productPopupEnabled, 'bool');
  assert.equal(LIVE_PLATFORM_CONFIG.fields.language, 'string');
  const r = mergeRecord({ textReplyEnabled: false }, { textReplyEnabled: 'true', language: 123 }, LIVE_PLATFORM_CONFIG);
  assert.strictEqual(r.record.textReplyEnabled, true);
  assert.strictEqual(r.record.language, '123');
});

test('mapOf：settings.liveConfigs 子项按平台 schema 归一，未提交的平台原样保留', () => {
  const existing = {
    id: 's1',
    liveConfigs: { douyin: { textReplyEnabled: true, productPopupEnabled: false, note: '原有' } },
  };
  const r = mergeRecord(existing, {
    liveConfigs: { douyin_ecommerce: { textReplyEnabled: '是', productPopupEnabled: '否' } },
  }, settingsSchema);

  assert.deepEqual(r.record.liveConfigs.douyin, existing.liveConfigs.douyin, '没提交的平台不能被动');
  assert.strictEqual(r.record.liveConfigs.douyin_ecommerce.textReplyEnabled, true);
  assert.strictEqual(r.record.liveConfigs.douyin_ecommerce.productPopupEnabled, false);
});

test('normalizeAll：整包写入后所有平台配置都不违反能力表', () => {  const n = caps.normalizeAll({
    抖音: { productPopupEnabled: true, interactionEnabled: true },
    拼多多: { textReplyEnabled: true, voiceReplyEnabled: true },
  });
  assert.strictEqual(n.configs.douyin.productPopupEnabled, false);
  assert.strictEqual(n.configs.douyin.interactionEnabled, true);
  assert.strictEqual(n.configs.pinduoduo.textReplyEnabled, false);
  assert.strictEqual(n.configs.pinduoduo.voiceReplyEnabled, true);
  const names = n.enforced.map(e => e.platform).sort();
  assert.deepEqual(names, ['douyin', 'pinduoduo']);
  assert.ok(Object.values(n.configs).every(c => c.configVersion === caps.CONFIG_VERSION), '整包写入必须打迁移标记');
});

test('迁移标记：老配置按能力表读，新配置尊重存的值', () => {
  // 老配置：库里存了 true，但平台不支持 → 读出来必须是 false（显示 == 生效）
  const legacy = { textReplyEnabled: true, autoChatEnabled: true, voiceReplyEnabled: true };
  const readLegacy = caps.readLiveConfig(legacy, 'pinduoduo');
  assert.strictEqual(readLegacy.textReplyEnabled, false);
  assert.strictEqual(readLegacy.autoChatEnabled, false);
  assert.strictEqual(readLegacy.voiceReplyEnabled, true);

  // 保存一次后恒写标记；此后读取方尊重用户的意图
  const saved = caps.stampLiveConfig({ textReplyEnabled: false, autoChatEnabled: false, voiceReplyEnabled: true }, 'pinduoduo');
  assert.strictEqual(saved.configVersion, caps.CONFIG_VERSION);
  assert.strictEqual(saved.capabilitiesApplied, true);
  const readNew = caps.readLiveConfig(saved, 'pinduoduo');
  assert.strictEqual(readNew.textReplyEnabled, false);
  assert.strictEqual(readNew.voiceReplyEnabled, true);
});

test('迁移标记：能力支持的平台，老配置里用户关掉的开关不会被强行打开', () => {
  const legacy = { productPopupEnabled: false, configVersion: undefined };
  const read = caps.readLiveConfig(legacy, 'douyin_ecommerce');
  assert.strictEqual(read.productPopupEnabled, false);
});

// APK V8.1.4 的平台脚本按场景拆分；跨平台复用配置时读取端不能泄漏旧能力。
test('读取已迁移配置仍强制收敛不支持的平台能力', () => {
  const src = { configVersion: caps.CONFIG_VERSION, textReplyEnabled: true, autoChatEnabled: true, interactionEnabled: true, productPopupEnabled: true };
  const pdd = caps.readLiveConfig(src, 'pinduoduo');
  assert.equal(pdd.textReplyEnabled, false);
  assert.equal(pdd.autoChatEnabled, false);
  assert.equal(pdd.interactionEnabled, false);
  assert.equal(pdd.productPopupEnabled, true);
  assert.equal(src.textReplyEnabled, true, '读取不能修改原始记录');
  const dy = caps.readLiveConfig(src, 'douyin');
  assert.equal(dy.productPopupEnabled, false);
});
