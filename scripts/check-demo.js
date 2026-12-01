#!/usr/bin/env node
/**
 * 演示环境自检 —— 演示前跑一遍，任何一个 ✗ 都会在客户面前翻车。
 *
 * 用法：
 *   node scripts/check-demo.js                     # 默认 http://127.0.0.1:8787
 *   node scripts/check-demo.js --base https://...  # 指定地址
 *   node scripts/check-demo.js --user demo --pass 'Demo@2026live'
 *   node scripts/check-demo.js --redeem          # 连卡密也真兑一次（会消耗一张）
 *
 * 检查的是**真实链路**，不是配置项：
 *   登录 → 数据齐不齐 → 建任务（素材驱动话术）→ 开播 → 真开 WS 发弹幕
 *   → 应答里必须带出商品真价 → 卡密 → 关播 → 清理现场。
 *
 * 为什么非要用真 WS：素材应答曾经在 HTTP 单测里一切正常、
 * 在真实直播链路上完全失效（取数没有租户上下文），
 * 只有走一遍真 WS 才能测出来。
 */
'use strict';

process.removeAllListeners('warning');

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const BASE = argOf('base', process.env.DEMO_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const USER = argOf('user', 'demo');
const PASS = argOf('pass', 'Demo@2026live');
// 默认**不**真的兑卡密：自检是为了确认「有可用卡密」，不是为了把它用掉。
// 每跑一次自检就消耗一张卡密，演示现场才发现没卡可用，这种自伤没必要。
const REDEEM = argv.includes('--redeem');

// 只在终端里上色：CI 日志重定向到文件时，一堆 \x1b[ 只会让人看不清
const C = process.stdout.isTTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[36m', d: '\x1b[2m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', b: '', d: '', x: '' };
let fails = 0;
let warns = 0;

const ok = (m) => console.log('  ' + C.g + '✓' + C.x + ' ' + m);
const bad = (m, hint) => { fails++; console.log('  ' + C.r + '✗' + C.x + ' ' + m + (hint ? C.d + '\n      → ' + hint + C.x : '')); };
const warn = (m, hint) => { warns++; console.log('  ' + C.y + '!' + C.x + ' ' + m + (hint ? C.d + '\n      → ' + hint + C.x : '')); };
const step = (m) => console.log('\n' + C.b + m + C.x);

async function api(p, opt) {
  const r = await fetch(BASE + p, opt);
  const txt = await r.text();
  let j;
  try { j = JSON.parse(txt); } catch (e) { j = { raw: txt.slice(0, 200) }; }
  return { status: r.status, body: j };
}
const json = (t, data) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
  body: JSON.stringify(data),
});

(async () => {
  console.log('');
  console.log(C.b + '智讯云播 · 演示环境自检' + C.x + C.d + '  ' + BASE + C.x);

  /* ---------- 1. 服务 ---------- */
  step('1. 服务可达');
  try {
    const h = await api('/api/health');
    if (h.status === 200) ok('健康检查 200，版本 ' + (h.body.version || h.body.data && h.body.data.version || '?'));
    else bad('健康检查返回 ' + h.status, '服务没跑起来：HOST=0.0.0.0 PORT=8787 node server.js');
  } catch (e) {
    bad('连不上 ' + BASE, '服务没跑起来，或地址写错了：' + e.message);
    return finish();
  }

  /* ---------- 2. 登录 + 数据 ---------- */
  step('2. 演示账号与数据');
  let token = '';
  let boot = null;
  try {
    const lg = await api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASS }) });
    if (lg.status === 200 && lg.body.data && lg.body.data.token) {
      token = lg.body.data.token;
      const t = lg.body.data.tenant || {};
      ok('登录成功：' + USER + ' @ ' + (t.name || t.id || '?'));
      if (/演示|demo|例子/.test(String(t.name || ''))) ok('这是演示租户，不是真实客户数据');
      else warn('当前租户看起来不是演示租户：' + (t.name || t.id), '确认你在演示环境中，别在客户真实租户上做演示');
    } else {
      bad('登录失败（' + lg.status + '）', '先停服务跑 node scripts/seed-demo.js 铺演示数据');
      return finish();
    }
  } catch (e) {
    bad('登录异常：' + e.message);
    return finish();
  }

  const bs = await api('/api/bootstrap', { headers: { authorization: 'Bearer ' + token } });
  boot = bs.body.data || {};

  const checks = [
    ['products', '商品', 1, '商品是素材应答的原料，没有商品它答不出价格'],
    ['scripts', '话术', 1, '没有话术开播就是空播'],
    ['voiceClones', '音色', 1, '没有音色播报会走系统语音'],
  ];
  for (const [key, label, min, hint] of checks) {
    const n = (boot[key] || []).length;
    if (n >= min) ok(label + ' ' + n + ' 条');
    else bad(label + ' 缺失（' + n + '）', hint + '；跑 node scripts/seed-demo.js');
  }

  const hotpot = (boot.products || []).find((p) => /火锅/.test(String(p.name || ''))) || (boot.products || [])[0];
  if (hotpot) {
    const hasMaterial = Array.isArray(hotpot.sellingPoints) && hotpot.sellingPoints.length > 0 && hotpot.params;
    if (hasMaterial) ok('主推商品素材完整：' + hotpot.name + '（卖点 ' + hotpot.sellingPoints.length + ' 条 + 参数）');
    else bad('主推商品素材不全：' + hotpot.name, '演示「依据素材作答」需要卖点 + 参数 + 价格齐全');
    if (Number(hotpot.price) > 0) ok('商品有真实价格：' + hotpot.price + ' 元（应答里要能报出来）');
    else bad('商品没有价格', '素材应答报不出价格，演示最关键的一击就没了');
  }

  // 状态取值以 server.js / app.js 为准：未开播 / 直播中 / 已暂停 / 已结束
  const pending = (boot.liveTasks || []).filter((t) => t.status === '未开播' || !t.status);
  if (pending.length) ok('待开播任务 ' + pending.length + ' 场（状态「未开播」）');
  else warn('没有待开播任务', '不影响演示（现场建一场即可），但少一幕');

  const usableCard = (boot.cardKeys || []).find((c) => c.status === '未使用' || !c.status);
  if (usableCard) ok('可用卡密 1 张：' + usableCard.code);
  else warn('没有可用卡密', '第 5 站（卡密兑换）演不了，跑 seed 脚本或现场补一张');

  /* ---------- 3. 建任务：素材驱动话术 ---------- */
  step('3. 素材驱动话术（用商品一键生成 4 段口播）');
  let taskId = '';
  if (hotpot) {
    const sv = await api('/api/action/saveLiveTask', json(token, { name: '自检任务（可删）', productId: hotpot.id }));
    if (sv.status === 200 && sv.body.data && sv.body.data.item) {
      taskId = sv.body.data.item.id;
      ok('建任务成功');
      if (sv.body.data.autoScript) ok('话术自动生成成功，分段 ' + (sv.body.data.segments || '?') + ' 段');
      else bad('话术没有自动生成', '任务没绑上商品，演示时播出来是通用内容');
    } else {
      bad('建任务失败（' + sv.status + '）', JSON.stringify(sv.body).slice(0, 160));
    }
  }

  /* ---------- 4. 开播 ---------- */
  step('4. 开播');
  if (taskId) {
    const st = await api('/api/action/startLiveTask', json(token, { id: taskId }));
    if (st.status === 200) ok('开播成功' + (st.body.data && st.body.data.msg ? '：' + st.body.data.msg : ''));
    else bad('开播失败（' + st.status + '）', JSON.stringify(st.body).slice(0, 200));
  } else {
    warn('跳过开播检查（没有建出任务）');
  }

  /* ---------- 5. 真 WS：素材应答 ---------- */
  step('5. 真实弹幕链路（这一项是全场重点）');
  if (taskId && hotpot) {
    const wsUrl = BASE.replace(/^http/, 'ws') + '/ws/live';
    const answers = [];
    let ws;
    try {
      ws = new WebSocket(wsUrl);
      ws.addEventListener('message', (e) => {
        try {
          const o = JSON.parse(e.data);
          if (o.text && /问：/.test(o.text)) answers.push(String(o.text));
        } catch (err) { /* ignore */ }
      });
      await new Promise((res, rej) => {
        ws.addEventListener('open', res);
        ws.addEventListener('error', () => rej(new Error('WS 连接失败：' + wsUrl)));
        setTimeout(() => rej(new Error('WS 连接超时（5s）')), 5000);
      });
      ok('WS 已连上 ' + wsUrl);
      ws.send(JSON.stringify({ type: 'ready', token, taskId, proto: 1 }));
      await sleep(400);

      // 用商品真价提问 —— 答出来的数字必须是素材里的
      ws.send(JSON.stringify({ type: 'bullet', kind: 'reply', nickname: '自检观众', content: '这个多少钱', genMs: 0 }));
      await sleep(900);

      const hit = answers.find((x) => String(x).includes(String(hotpot.price)));
      if (hit) {
        ok('素材应答生效，报出真实价格 ' + hotpot.price + ' 元');
        console.log(C.d + '      「' + hit.slice(0, 90) + '」' + C.x);
      } else if (answers.length) {
        bad('弹幕有回应，但没报出商品真价', '应答退化成通用话术了 —— 检查任务是否绑了商品、商品是否在售');
        console.log(C.d + '      实际收到：「' + answers[0].slice(0, 90) + '」' + C.x);
      } else {
        bad('弹幕完全没有回应', '互动语被限流或 WS 没收到帧；检查 LIVE_WS_DEBUG=1 的服务端日志');
      }

      // 素材里没有的问题，必须不编
      const before = answers.length;
      ws.send(JSON.stringify({ type: 'bullet', kind: 'reply', nickname: '自检观众2', content: '能开发票吗', genMs: 0 }));
      await sleep(2500);
      const after = answers.slice(before);
      if (!after.length) {
        warn('第二条被频率保护拦下了（reply 类最小间隔 2 秒）', '这本身是特性；要在演示里讲，不要当成故障');
      } else if (/发票.*(可以|支持|能开|没问题)/.test(after[0])) {
        bad('素材里没有「发票」，它却编了一个肯定答复', '这是最危险的失败：直播间编信息要赔钱');
      } else {
        ok('素材外的提问没有瞎编（边界守住了）');
      }
    } catch (e) {
      bad('WS 检查失败：' + e.message, '确认服务端 WS 正常：curl -s ' + BASE + '/api/live/sessions');
    } finally {
      try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    }
  } else {
    warn('跳过弹幕检查（任务没建出来）');
  }

  /* ---------- 6. 卡密 ---------- */
  step('6. 卡密兑换');
  if (usableCard) {
    if (!REDEEM) {
      ok('有可用卡密 ' + usableCard.code + '（未兑换，保留给演示现场；加 --redeem 可实测）');
    } else {
      const rd = await api('/api/action/redeemCard', json(token, { code: usableCard.code }));
      if (rd.status === 200) ok('卡密兑换成功：' + usableCard.code + '（已用掉，重跑 seed 可重置）');
      else bad('卡密兑换失败（' + rd.status + '）', JSON.stringify(rd.body).slice(0, 160));
    }
  } else {
    warn('跳过（没有可用卡密）');
  }

  /* ---------- 7. 收尾清理 ---------- */
  step('7. 收尾');
  if (taskId) {
    await api('/api/action/stopLiveTask', json(token, { id: taskId }));
    const del = await api('/api/liveTasks/' + taskId, { method: 'DELETE', headers: { authorization: 'Bearer ' + token } });
    if (del.status === 200) ok('自检任务已关播并删除，现场没留垃圾');
    else warn('自检任务没删掉（' + del.status + '）', '手动去中控删掉「自检任务（可删）」，别让客户看到');
  }

  finish();
})().catch((e) => {
  bad('自检脚本异常：' + e.message);
  finish();
});

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function finish() {
  console.log('');
  if (!fails) {
    console.log(C.g + '✔ 可以开始演示' + C.x + (warns ? C.y + '（' + warns + ' 条提醒，见上）' + C.x : ''));
  } else {
    console.log(C.r + '✘ ' + fails + ' 项会翻车' + C.x + (warns ? '，另有 ' + warns + ' 条提醒' : ''));
    console.log(C.d + '  修完再跑一遍：node scripts/check-demo.js' + C.x);
    process.exitCode = 1;
  }
  console.log('');
}
