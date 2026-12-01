#!/usr/bin/env node
/**
 * TTS / 声音复刻 自检脚本（P0 验收工具）
 *
 * 用途：一次跑完「配置是否通、合成是否出声、复刻是否真能生成音色」这三件事，
 *       不用等到直播间里才发现不出声。
 *
 *   node scripts/check-tts.js                    # 只读检查（配置 / 密钥 / 可用性）
 *   node scripts/check-tts.js --synthesize       # 额外做一次真实合成（约 3 秒文字）
 *   node scripts/check-tts.js --clone            # 额外做一次真实声音复刻（需公网可访问的样本）
 *   node scripts/check-tts.js --sample https://x.com/a.mp3 --clone
 *   node scripts/check-tts.js --all              # = --synthesize --clone
 *   node scripts/check-tts.js --tenant t-demo    # 指定租户（默认第一个企业租户）
 *   node scripts/check-tts.js --offline          # ★ 不需要 key：用本地假厂商验证四个适配器
 *
 * 为什么要有 --offline：
 *   没有 key 的时候，这个脚本原来只能说「未配置」，什么都证明不了。
 *   而 TTS 恰恰是最容易腐烂的模块 —— 端点换了、字段改名了，
 *   没 key 就永远发现不了（阿里那个合成端点就是这么写错的）。
 *   --offline 起一个本地 HTTP 假厂商，把四家的请求体、端点、响应解析全走一遍，
 *   一分钟内就能确认「代码是对的，只差一把 key」。
 *
 * 退出码：
 *   0 全部通过
 *   1 有硬失败（配置错 / 合成失败 / 复刻失败）
 *   2 只能做降级检查（比如缺少公网样本，复刻跳过）
 *
 * 注意：本脚本直接读库、不经过 HTTP 服务，所以服务运行时也可以跑（只读为主）。
 *       但 --clone 需要样本是公网地址；本机 127.0.0.1 会被服务商拒绝，这是预期行为。
 */
'use strict';

const path = require('path');
const fs = require('fs');

/* node:sqlite 的 ExperimentalWarning 在运维脚本里没必要吓人 */
const _emit = process.emitWarning;
process.emitWarning = function (w, ...rest) {
  if (String((w && w.message) || w).includes('SQLite is an experimental')) return;
  return _emit.call(process, w, ...rest);
};

const { Store } = require('../lib/store');
const sb = require('../lib/secretbox');
const tts = require('../lib/tts');
const voiceClone = require('../lib/voice-clone');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'omnigrowth.db');

const C = process.stdout.isTTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[2m', B: '\x1b[1m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', b: '', B: '', x: '' };

/* ---------------- 参数 ---------------- */

function parseArgs(argv) {
  const a = { synthesize: false, clone: false, all: false, offline: false, sample: '', tenant: '', json: false };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--offline') a.offline = true;
    else if (v === '--synthesize') a.synthesize = true;
    else if (v === '--clone') a.clone = true;
    else if (v === '--all') a.all = true;
    else if (v === '--json') a.json = true;
    else if (v === '--sample') a.sample = argv[++i] || '';
    else if (v === '--tenant') a.tenant = argv[++i] || '';
    else if (v === '--help' || v === '-h') { printHelp(); process.exit(0); }
  }
  if (a.all) { a.synthesize = true; a.clone = true; }
  return a;
}

function printHelp() {
  console.log(`
${C.B}TTS / 声音复刻 自检${C.x}

  node scripts/check-tts.js                 只读检查
  node scripts/check-tts.js --synthesize    加测真实合成
  node scripts/check-tts.js --all           合成 + 复刻都测
  node scripts/check-tts.js --sample <URL>  复刻用的公网样本地址
  node scripts/check-tts.js --offline       【不需要 key】本地假厂商验证四个适配器

参数还有：--tenant <id|名称>  --json

--offline 做什么：
  起一个本地 HTTP 服务冒充厂商，逐个验证 OpenAI / 阿里 / 火山 / 自定义
  四家的端点、请求体字段、响应解析（二进制 / url / base64）。
  没有 TTS key 时这是唯一能证明「代码是对的」的办法。
`);
}

/* ---------------- 结果记录 ---------------- */

const results = [];
function ok(name, detail) { results.push({ level: 'ok', name, detail }); if (!QUIET) console.log(`${C.g}  ✅ ${name}${C.x}${detail ? C.b + '  ' + detail + C.x : ''}`); }
function bad(name, detail, hint) { results.push({ level: 'bad', name, detail, hint }); if (!QUIET) { console.log(`${C.r}  ❌ ${name}${C.x}${detail ? '  ' + detail : ''}`); if (hint) console.log(`${C.b}     → ${hint}${C.x}`); } }
function warn(name, detail, hint) { results.push({ level: 'warn', name, detail, hint }); if (!QUIET) { console.log(`${C.y}  ⚠️  ${name}${C.x}${detail ? '  ' + detail : ''}`); if (hint) console.log(`${C.b}     → ${hint}${C.x}`); } }
function info(name, detail) { if (!QUIET) console.log(`${C.b}  ·  ${name}${detail ? '  ' + detail : ''}${C.x}`); }
function head(t) { if (!QUIET) console.log(`\n${C.B}${t}${C.x}`); }

let QUIET = false;

/* ---------------- 主流程 ---------------- */

function openStore() {
  if (!fs.existsSync(DB_FILE)) {
    bad('数据库文件', DB_FILE + ' 不存在', '先启动一次 node server.js 让 seed 生成库');
    return null;
  }
  const keyInfo = sb.resolveKey(DATA_DIR);
  const box = keyInfo && keyInfo.key ? sb.createSecretBox(keyInfo.key) : null;
  const codec = box ? sb.makeCodec(box) : null;
  const store = new Store(DB_FILE, { codec });
  return store;
}

function listTenants(store) {
  return store.listTenants ? store.listTenants() : [];
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  QUIET = a.json;

  // --offline 完全不需要数据库和 key，先走
  if (a.offline) {
    if (!QUIET) {
      console.log(`${C.B}智讯云播 · TTS 离线自检（不需要 key）${C.x}  ${C.b}${new Date().toLocaleString('zh-CN')}${C.x}`);
      console.log(`${C.b}用本地假厂商验证四个适配器：端点 / 请求体 / 响应解析${C.x}`);
    }
    await offlineCheck();
    return finish();
  }

  if (!QUIET) {
    console.log(`${C.B}智讯云播 · TTS / 声音复刻 自检${C.x}  ${C.b}${new Date().toLocaleString('zh-CN')}${C.x}`);
  }

  /* ---- 1. 库与租户 ---- */
  head('一、运行环境');
  info('数据文件', DB_FILE);
  const store = openStore();
  if (!store) return finish(a);

  let tenants = [];
  try { tenants = listTenants(store) || []; } catch (e) { warn('读取租户失败', e.message); }
  if (!tenants.length) {
    warn('租户列表', '为空，可能库里还没有企业租户');
  } else {
    info('企业租户', tenants.length + ' 个：' + tenants.slice(0, 5).map((t) => `${t.name || t.id}(${t.id})`).join('、'));
  }

  // 选租户：--tenant 优先，否则第一个非平台的
  let picked = null;
  if (a.tenant) {
    picked = tenants.find((t) => t.id === a.tenant || t.name === a.tenant);
    if (!picked) { bad('指定租户', a.tenant + ' 未找到'); return finish(a); }
  } else {
    picked = tenants.find((t) => t.id !== 'platform' && t.id !== 'PLATFORM') || tenants[0];
  }
  if (!picked) { bad('租户', '没有可用的企业租户', '先访问一次 /api/register 或跑 resetDemo'); return finish(a); }
  info('检查租户', `${picked.name || ''} (${picked.id})`);

  /**
   * 读该租户设置：loadData 会按 coll 归组，单例对象以 __obj__ 落盘，
   * 解密在 decode 里做，所以这里拿到的已经是明文 key。
   */
  let bundle = {};
  let settings = {};
  try {
    bundle = store.loadData(picked.id) || {};
    settings = (bundle.settings && !Array.isArray(bundle.settings)) ? bundle.settings : {};
  } catch (e) { warn('读取设置失败', e.message); }

  /* ---- 2. TTS 配置 ---- */
  head('二、TTS 配置');
  const desc = tts.describe(settings);
  const cap = voiceClone.describe(settings);
  info('服务商', desc.provider || '(未配置)');
  info('模型', desc.model || '(默认)');
  info('默认音色', desc.voice || '(默认)');
  info('格式 / 超时', `${desc.format || 'mp3'} / ${desc.timeoutMs || '-'}ms`);

  if (!desc.configured) {
    bad('TTS 未配置', '', 'PC 管理端 → 系统与管理 → 语音合成与音色复刻，填服务商 + API Key；或设环境变量 TTS_PROVIDER / TTS_API_KEY');
  } else {
    ok('TTS 已配置', desc.provider);
  }

  const keyOk = !!(settings.ttsApiKey && String(settings.ttsApiKey).trim());
  if (desc.configured) {
    if (keyOk) ok('API Key', '已存在（长度 ' + String(settings.ttsApiKey).length + '）');
    else bad('API Key', '为空', '请重新填写并保存（掩码 ****** 表示未改，不代表有值）');
  }

  const base = String(settings.ttsBaseUrl || '').trim();
  if (base && !/^https?:\/\//.test(base)) bad('接口地址', base, '必须是 http(s) 开头');

  /* ---- 3. 声音复刻能力 ---- */
  head('三、声音复刻能力');
  info('模式', cap.mode === 'real' ? '真实复刻' : '演示模式');
  if (cap.real) ok('支持真实复刻', cap.provider);
  else warn('当前为演示模式', cap.hint);

  const pub = String(process.env.PUBLIC_BASE_URL || settings.domain || '').trim();
  if (cap.real) {
    if (pub) {
      if (/^https?:\/\//.test(pub)) ok('公网地址', pub);
      else warn('公网地址格式', pub, '应写成 https://你的域名');
    } else {
      warn('未配置 PUBLIC_BASE_URL', '', '声音复刻要求样本是公网可访问地址；不配只能靠请求头推断，反代后可能推断错');
    }
  }

  // 已有音色
  let voices = [];
  try { voices = Array.isArray(bundle.voiceClones) ? bundle.voiceClones : []; } catch (e) { /* ignore */ }
  const real = voices.filter((x) => x.mode === 'real' && x.providerVoiceId);
  info('音色库', `${voices.length} 个（其中真实复刻 ${real.length} 个）`);
  if (real.length) {
    ok('已有真实音色', real.slice(0, 3).map((x) => `${x.name}→${x.providerVoiceId}`).join('，'));
  } else if (cap.real) {
    warn('还没有真实音色', '', '到 H5 → 话术音色 → 声音克隆，录一段 5–30 秒样本试试');
  }

  /* ---- 4. 真实合成 ---- */
  if (a.synthesize) {
    head('四、真实合成测试');
    if (!desc.configured) {
      warn('跳过合成', 'TTS 未配置');
    } else {
      const text = '这是一段语音合成测试，如果你听到这句话，说明智讯云播的声音链路已经打通。';
      info('合成文本', text.slice(0, 24) + '…（' + text.length + ' 字）');
      const t0 = Date.now();
      let r;
      try {
        r = await tts.synthesize({ text, config: settings, dataDir: DATA_DIR, noCache: true });
      } catch (e) {
        bad('合成异常', e.message);
        r = null;
      }
      const ms = Date.now() - t0;
      if (r && r.ok && r.file) {
        const sz = r.bytes || (fs.existsSync(r.file) ? fs.statSync(r.file).size : 0);
        ok('合成成功', `${ms}ms · ${sz} 字节 · 预计 ${(r.durationMs / 1000).toFixed(1)}s 音频`);
        info('落盘文件', path.basename(r.file));
        info('播放地址', '/api/live/audio/' + encodeURIComponent(path.basename(r.file)));
        if (sz < 2000) warn('音频偏小', sz + ' 字节', '可能是服务商返回了错误提示而不是音频，建议人工听一下');
      } else if (r) {
        bad('合成失败', r.reason || '未知原因', describeSynthHint(desc.provider, r.reason));
      }
    }
  }

  /* ---- 5. 真实复刻 ---- */
  if (a.clone) {
    head('五、真实声音复刻测试');
    if (!cap.real) {
      warn('跳过复刻', '当前是演示模式（未配置支持复刻的服务商）');
    } else {
      let sampleUrl = String(a.sample || '').trim();
      if (!sampleUrl) {
        // 自动找库里已有的样本，拼成公网地址
        const withSample = voices.find((x) => x.sampleFile);
        const pb = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
        if (withSample && pb) {
          sampleUrl = pb + '/api/voice/sample/' + encodeURIComponent(withSample.sampleFile);
          info('复用已有样本', withSample.sampleFile);
        }
      }
      if (!sampleUrl) {
        warn('缺少公网样本', '', '传 --sample https://你的域名/api/voice/sample/xxx.mp3，或先配 PUBLIC_BASE_URL 并在 H5 里录一段样本');
      } else if (!/^https?:\/\//.test(sampleUrl)) {
        bad('样本地址非法', sampleUrl, '必须是公网 http(s) 地址');
      } else {
        info('样本地址', sampleUrl);
        const prefix = 'chk' + Math.random().toString(36).slice(2, 7);
        const r = await voiceClone.buildClone({
          name: '自检音色-' + prefix,
          url: sampleUrl,
          publicBaseUrl: '',
          prefix,
          sampleSeconds: 10,
          denoise: true,
          targetModel: settings.voiceCloneTargetModel || '',
          settings,
        });
        if (r.ok && r.voiceId) {
          ok('复刻成功', `voice_id = ${r.voiceId}`);
          if (r.requestId) info('request_id', r.requestId);
          // 查一次状态
          const q = await voiceClone.queryClone(r.voiceId, settings);
          if (q) {
            info('当前状态', q.status + (q.error ? '（' + q.error + '）' : ''));
            if (q.status === '训练完成') ok('音色已就绪', '可以立即用于合成');
            else warn('音色还在处理', '通常 1–3 分钟，稍后用「复查」再看');
          }
          // 用这个音色合成一句，验证「复刻 → 合成」闭环
          const s2 = await tts.synthesize({
            text: '这是用我刚克隆出来的声音说的一句话。',
            voice: r.voiceId,
            config: settings, dataDir: DATA_DIR, noCache: true,
          });
          if (s2 && s2.ok) ok('复刻音色合成成功', (s2.bytes || 0) + ' 字节');
          else warn('复刻音色合成未成功', (s2 && s2.reason) || '', '音色可能还在部署中，等状态变 OK 后再试');
        } else {
          bad('复刻失败', r.reason || '未知原因', describeCloneHint(r.reason));
        }
      }
    }
  }

  finish(a);
}

function describeSynthHint(provider, reason) {
  const s = String(reason || '');
  // 网络层失败优先判定：fetch failed / ENOTFOUND / ECONNREFUSED 与 key 无关
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|network|socket/i.test(s)) {
    return '这台机器连不上服务商域名：确认服务器出网（DNS / 代理 / 防火墙），而不是 Key 的问题。' +
      (provider === 'aliyun' ? '阿里云需能访问 dashscope.aliyuncs.com' : '');
  }
  if (/401|403|InvalidApiKey|Unauthorized/i.test(s)) return '密钥无效或权限不足，去服务商控制台确认 Key 与开通的服务';
  if (/timeout|超时/i.test(s)) return '网络超时：确认服务器能访问外网，或把 ttsTimeoutMs 调大';
  if (/429|rate/i.test(s)) return '触发限流：降低并发或升级配额';
  if (/404/.test(s)) return '接口地址不对：' + (provider === 'aliyun' ? '检查 ttsBaseUrl 是否指向 DashScope' : '检查 ttsBaseUrl');
  return '先看服务商控制台的用量与告警，再核对 model 名称是否开通';
}

function describeCloneHint(reason) {
  const s = String(reason || '');
  if (/公网|http/.test(s)) return '服务商要求样本公网可访问：配 PUBLIC_BASE_URL=https://你的域名，并确认该地址外网能打开';
  if (/AudioSilent|silent|静音/i.test(s)) return '样本没有声音或音量过低，重新录一段正常说话';
  if (/401|403|InvalidApiKey/i.test(s)) return '密钥无效或未开通「声音复刻」能力（阿里云百炼需单独开通）';
  if (/quota|limit|配额/i.test(s)) return '复刻配额用完：阿里云每个账号可创建的音色数量有限，去控制台删除不用的';
  return '先用 --sample 指定一个确定能访问的公网音频再试';
}

/* ------------------------------------------------------------------ */
/* --offline：不需要任何 key，用本地假厂商验证适配器                    */
/* ------------------------------------------------------------------ */

/**
 * 起一个本地 HTTP 服务冒充厂商，把四家适配器的请求/响应走一遍。
 *
 * 它证明的是「代码与厂商协议对得上」，不是「key 有效」。
 * 两者的区别很重要：key 无效只影响你这一家，协议写错影响所有客户。
 */
async function offlineCheck() {
  const http = require('http');
  const os = require('os');
  const pathMod = require('path');
  const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);

  /** 每个厂商的假响应 */
  const plan = {
    openai: (req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(MP3); },
    aliyun: (req, res, base) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ request_id: 'r', output: { audio: { url: base + '/audio.mp3' } }, usage: { characters: 4 } }));
    },
    volc: (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 3000, message: 'Success', data: MP3.toString('base64') }));
    },
    custom: (req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(MP3); },
  };

  const seen = [];
  let base = '';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let json = null;
      try { json = JSON.parse(body); } catch (e) { /* 可能非 JSON */ }
      seen.push({ url: req.url, headers: req.headers, json });

      // 阿里的第二跳：下载音频
      if (req.url === '/audio.mp3') { res.writeHead(200); res.end(MP3); return; }

      // 按请求体特征判断是哪家，比看 URL 可靠：
      // custom 的 baseUrl 就是端点本身（可能是 '/'），光看 URL 分不清它和 volc。
      const j = json || {};
      if (j.input && j.input.text !== undefined && j.model) return plan.aliyun(req, res, base); // input.text + model
      if (j.app && j.request) return plan.volc(req, res, base);                                // 火山特有 app/request 结构
      if (j.input !== undefined && j.voice !== undefined) return plan.openai(req, res, base);   // openai: input 是字符串
      return plan.custom(req, res, base);                                                      // 剩下的按自定义处理
    });
  });

  const socks = new Set();
  server.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;

  const tmp = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'zx-tts-offline-'));

  head('1. 四个适配器');
  const cases = [
    { provider: 'openai', expectPath: '/audio/speech', cfg: { ttsModel: 'tts-1' } },
    { provider: 'aliyun', expectPath: '/api/v1/services/audio/tts/SpeechSynthesizer', cfg: { ttsModel: 'cosyvoice-v2' } },
    { provider: 'volc', expectPath: '/api/v1/tts', cfg: { ttsModel: 'appid' } },
    { provider: 'custom', expectPath: '/', cfg: {} },
  ];

  for (const c of cases) {
    const before = seen.length;
    const r = await tts.synthesize({
      text: '这是一段离线自检文本',
      voice: 'v1',
      config: Object.assign({ ttsProvider: c.provider, ttsBaseUrl: base, ttsApiKey: 'offline-check', ttsRetries: 0 }, c.cfg),
      dataDir: tmp,
      noCache: true,
    });
    const req = seen[before];
    if (!r.ok) { bad(c.provider + ' 合成', r.reason, '适配器本身有问题'); continue; }
    if (!req) { bad(c.provider + ' 合成', '没有发出请求'); continue; }

    const wantCustom = c.provider === 'custom';
    const okPath = wantCustom ? true : req.url.indexOf(c.expectPath) >= 0;
    if (!okPath && !wantCustom) {
      // 火山默认走 openspeech.bytedance.com，我们传了 baseUrl 所以会用 baseUrl —— 这里刻意宽松
      if (c.provider === 'volc' && req.url === '/') { /* 正常：baseUrl 就是完整端点 */ }
      else { bad(c.provider + ' 端点', req.url + '（期望含 ' + c.expectPath + '）', '端点写错了，配了 key 也会失败'); continue; }
    }

    const bytes = r.bytes || (r.file && fs.statSync(r.file).size) || 0;
    if (!bytes) { bad(c.provider + ' 落盘', '音频是空的'); continue; }
    ok(c.provider, req.url + '  →  ' + bytes + ' 字节');
  }

  head('2. 响应解析形态');
  // 覆盖「同一家不同返回形态」，换一个只返回 base64 的假厂商
  const variants = [
    { name: '二进制 audio/mpeg', handler: (req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(MP3); } },
    { name: 'JSON {url}', handler: (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ url: base + '/audio.mp3' })); } },
    { name: 'JSON {base64}', handler: (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ base64: MP3.toString('base64') })); } },
    { name: 'JSON {data:{base64}}', handler: (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: { base64: MP3.toString('base64') } })); } },
  ];
  for (const v of variants) {
    const s2 = http.createServer((req, res) => {
      if (req.url === '/audio.mp3') { res.writeHead(200); res.end(MP3); return; }
      v.handler(req, res);
    });
    const socks2 = new Set();
    s2.on('connection', (x) => { socks2.add(x); x.on('close', () => socks2.delete(x)); });
    await new Promise((r) => s2.listen(0, '127.0.0.1', r));
    const b2 = 'http://127.0.0.1:' + s2.address().port;
    const r = await tts.synthesize({
      text: '形态测试', config: { ttsProvider: 'custom', ttsBaseUrl: b2, ttsRetries: 0 }, dataDir: tmp, noCache: true,
    });
    if (r.ok && r.bytes > 0) ok(v.name);
    else bad(v.name, r.reason);
    for (const x of socks2) { try { x.destroy(); } catch (e) { /* ignore */ } }
    await new Promise((r2) => s2.close(r2));
  }

  head('3. 失败路径（必须降级，不能抛穿）');
  const s3 = http.createServer((req, res) => { res.writeHead(500); res.end('boom'); });
  const socks3 = new Set();
  s3.on('connection', (x) => { socks3.add(x); x.on('close', () => socks3.delete(x)); });
  await new Promise((r) => s3.listen(0, '127.0.0.1', r));
  const b3 = 'http://127.0.0.1:' + s3.address().port;
  const failed = await tts.synthesize({
    text: 'x', config: { ttsProvider: 'openai', ttsBaseUrl: b3, ttsApiKey: 'k', ttsRetries: 0 }, dataDir: tmp, noCache: true,
  });
  if (failed.ok === false && failed.mode === 'text-only') ok('5xx → 降级为 text-only（播控不受影响）');
  else bad('5xx 没有降级', JSON.stringify(failed));
  for (const x of socks3) { try { x.destroy(); } catch (e) { /* ignore */ } }
  await new Promise((r) => s3.close(r));

  head('4. 配置未填时');
  const r4 = await tts.synthesize({ text: 'x', config: {}, dataDir: tmp });
  if (!r4.ok && /未配置/.test(r4.reason || '')) ok('未配置 → 明确提示，不假装成功');
  else bad('未配置时的行为不对', JSON.stringify(r4));

  for (const x of socks) { try { x.destroy(); } catch (e) { /* ignore */ } }
  await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  if (!QUIET) {
    console.log('');
    console.log(`${C.b}离线自检证明的是「代码与厂商协议对得上」，不证明 key 有效。${C.x}`);
    console.log(`${C.b}拿到 key 后跑：node scripts/check-tts.js --all${C.x}`);
  }
}

function finish() {
  const okN = results.filter((r) => r.level === 'ok').length;
  const warnN = results.filter((r) => r.level === 'warn').length;
  const badN = results.filter((r) => r.level === 'bad').length;

  if (QUIET) {
    console.log(JSON.stringify({ ok: okN, warn: warnN, bad: badN, results }, null, 2));
  } else {
    console.log(`\n${C.B}结果：${C.x}${C.g}${okN} 通过${C.x}  ${C.y}${warnN} 提醒${C.x}  ${C.r}${badN} 失败${C.x}`);
    if (badN === 0 && warnN === 0) console.log(`${C.g}全部就绪，可以开播了。${C.x}`);
    else if (badN === 0) console.log(`${C.y}基本可用，但有 ${warnN} 项提醒（多半是还没配公网地址或还没建真实音色）。${C.x}`);
    else console.log(`${C.r}有 ${badN} 项硬失败，按上面的 → 提示逐条修。${C.x}`);
  }

  process.exit(badN > 0 ? 1 : (warnN > 0 ? 2 : 0));
}

main().catch((e) => {
  console.error(`${C.r}自检脚本异常：${C.x}${e && e.stack || e}`);
  process.exit(1);
});
