#!/usr/bin/env node
'use strict';
/**
 * 智讯云播 · 本地多平台弹幕直连采集伴侣 CLI
 * ─────────────────────────────────────────────────────────────
 * 用法：
 *   1) B站公开直播间直接进云：
 *      node scripts/barrage-bridge.js --ingest=https://live.yourbrand.com/api/barrage/ingest --task=TASK_ID --token=COLLECTOR_TOKEN --url=https://live.bilibili.com/21452505
 *   2) 抖音签名网关：
 *      node scripts/barrage-bridge.js --ingest=... --task=... --token=... --url=https://live.douyin.com/123456 --sign-url=https://signer/SignWss --sign-key=KEY
 */

const collector = require('../lib/barrage-collector');

function parseArgs(argv) {
  const out = {};
  for (const a of argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const args = parseArgs(process.argv);
const ingestUrl = args.ingest || process.env.BARRAGE_INGEST_URL || '';
const taskId = args.task || process.env.BARRAGE_TASK_ID || '';
const collectorToken = args.token || process.env.BARRAGE_COLLECTOR_TOKEN || '';
const shareUrl = args.url || process.env.BARRAGE_ROOM_URL || '';
const signApiUrl = args['sign-url'] || process.env.BARRAGE_SIGN_URL || '';
const signApiKey = args['sign-key'] || process.env.BARRAGE_SIGN_KEY || '';
const biliCookie = args['bili-cookie'] || process.env.BARRAGE_BILI_COOKIE || '';

if (!ingestUrl || !taskId || !collectorToken || !shareUrl) {
  console.error('用法：node scripts/barrage-bridge.js --ingest=<URL> --task=<ID> --token=<TOKEN> --url=<直播间链接>');
  process.exit(1);
}

(async () => {
  const parsed = await collector.resolveShareUrl(shareUrl);
  if (!parsed.ok) {
    console.error('[barrage-bridge] 无法解析直播间链接：', parsed.error);
    process.exit(1);
  }
  console.log(`[barrage-bridge] 识别平台=${parsed.platformName} (${parsed.platform}) 房间=${parsed.roomId} 建议模式=${parsed.recommendedMode}`);

  const pushEvents = async (events) => {
    try {
      const r = await fetch(ingestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, collectorToken, platform: parsed.platform, events }),
      });
      const j = await r.json().catch(() => null);
      if (r.ok) {
        console.log(`[barrage-bridge] 上报 ${events.length} 条 -> 云端已接纳 ${(j && j.data && j.data.accepted) || events.length}`);
      } else {
        console.warn('[barrage-bridge] 上报失败：', r.status, j && j.msg);
      }
    } catch (e) {
      console.warn('[barrage-bridge] 网络异常：', e.message);
    }
  };

  if (parsed.platform === 'bilibili') {
    await collector.connectBilibiliRoom({
      roomId: parsed.roomId,
      cookie: biliCookie,
      onStatus: (st, info) => console.log('[barrage-bridge] B站链路状态：', st, info || ''),
      onError: (err) => console.error('[barrage-bridge] B站链路异常：', err.message),
      onEvents: pushEvents,
    });
  } else if (parsed.platform.startsWith('douyin') && signApiUrl) {
    await collector.connectDouyinViaSigner({
      roomId: parsed.roomId,
      shareUrl: parsed.cleanUrl || shareUrl,
      signApiUrl,
      signApiKey,
      onStatus: (st, info) => console.log('[barrage-bridge] 抖音链路状态：', st, info || ''),
      onError: (err) => console.error('[barrage-bridge] 抖音链路异常：', err.message),
      onEvents: pushEvents,
    });
  } else {
    console.log('[barrage-bridge] 该平台建议在网页直播中控台安装「浏览器弹幕伴侣脚本」直接采集：');
    console.log('  可从后台「云播控 / 弹幕伴侣」下载预配置 Userscript 或直接运行到浏览器控制台。');
  }
})();
