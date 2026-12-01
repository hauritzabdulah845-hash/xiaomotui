/**
 * 接口对接契约测试
 * 运行：node --test tests/api-contract.test.js
 *
 * 这些测试守的是**文档里对客户做出的承诺**，不是内部实现。
 * 对接方案（docs/接口对接方案.md）里写了「字段只增不减」「没有分页」
 * 「清单自动生成且 CI 校验」这类话 —— 只要有一句不成立，
 * 对接方就会在生产上踩坑，而且是我们自己的文档坑的。
 *
 * 所以每条承诺都配一条断言。文档改了口径，测试就得跟着改，
 * 这个「必须同时改两处」的摩擦本身，就是防止文档随口写。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { extract, markdown, groupOf, authOf } = require('../scripts/api-catalog');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const CAT = extract(SRC);
const DOC = fs.readFileSync(path.join(ROOT, 'docs/接口对接方案.md'), 'utf8');
const CATALOG = fs.readFileSync(path.join(ROOT, 'docs/接口清单.md'), 'utf8');

/* ---------------- 1. 提取器本身要准 ---------------- */

test('提取到全部精确路由（33 条；少于这个数说明路由写法变了，提取器要跟着改）', () => {
  assert.ok(CAT.routes.length >= 33, '只提取到 ' + CAT.routes.length + ' 条精确路由');
});

test('带参数路由要还原成能读的样子，不能把 [^/] 弄成 [/]', () => {
  const pats = CAT.regexRoutes.map((r) => r.pattern);
  assert.ok(pats.some((p) => p.includes('/api/action/([^/]+)')), 'action 路由还原错了：' + pats.join(' | '));
  assert.ok(pats.some((p) => p.includes('/api/platform/tenants/([^/]+)')), 'tenants 路由还原错了');
  for (const p of pats) {
    assert.ok(!p.includes('([/]+)'), '出现被吃掉的字符类：' + p);
  }
});

test('业务动作清单非空，且下线清单被正确识别', () => {
  assert.ok(CAT.actions.length >= 76, '动作数 ' + CAT.actions.length);
  assert.ok(CAT.offlineActions.length > 0, '下线动作没识别出来，会误导对接方去调已下线接口');
  assert.ok(CAT.offlineActions.includes('generateVideo'), 'generateVideo 应已下线');
});

test('核心接口必须在提取结果里（少一个都意味着对接方案是错的）', () => {
  const paths = new Set(CAT.routes.map((r) => r.path));
  for (const p of ['/api/health', '/api/login', '/api/bootstrap', '/api/live/protocol', '/api/live/sessions', '/api/billing/statement']) {
    assert.ok(paths.has(p), '提取结果缺少核心接口：' + p);
  }
});

test('鉴权分级正确：health/login 公开，platform 要超管', () => {
  assert.equal(authOf('/api/health'), '公开');
  assert.equal(authOf('/api/login'), '公开');
  assert.equal(authOf('/api/bootstrap'), 'Bearer');
  assert.equal(authOf('/api/platform/tenants'), '超管');
});

test('分组不为空（防止新路由落进「其他」却没人管）', () => {
  const groups = new Set(CAT.routes.map((r) => groupOf(r.path)));
  assert.ok(groups.has('直播与语音'));
  assert.ok(groups.has('认证与会话'));
});

/* ---------------- 2. 提交的清单文件必须是最新生成的 ---------------- */

test('docs/接口清单.md 与 server.js 同步（改了接口忘了重新生成，CI 会红）', () => {
  const fresh = markdown(CAT) + '\n';
  assert.equal(CATALOG, fresh,
    '接口清单过期。跑：node scripts/api-catalog.js > docs/接口清单.md');
});

test('清单里统计数字与实际一致（防止手改了数字没改内容）', () => {
  assert.match(CATALOG, new RegExp('\\*\\*' + CAT.routes.length + '\\*\\* 个精确路由'));
  assert.match(CATALOG, new RegExp('\\*\\*' + CAT.actions.length + '\\*\\* 个业务动作'));
});

/* ---------------- 3. 文档承诺的可验证项 ---------------- */

test('承诺「没有分页」—— 那么列表接口就真的不能有 page/limit 参数（audit 除外）', () => {
  // 文档第 4.5 节明确说：所有列表接口返回全量，只有 /api/audit 支持 limit
  // 如果哪天给 bootstrap 加了分页，这条会红，提醒去同步文档
  assert.match(DOC, /没有分页参数/);
  const pageParams = [...SRC.matchAll(/searchParams\.get\('(page|offset|per_?page|pageSize)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(pageParams)], [], '出现了分页参数，文档第 4.5 节要改写');
});

test('承诺「bootstrap 字段只增不减」—— 关键集合不能出现在下线清单里', () => {
  /*
   * bootstrap 的实现是 `JSON.stringify(DB)` 全量下发，再删掉 OFFLINE_COLLS，
   * 所以它天生就是「有就返回」。这意味着承诺能不能兑现，
   * 取决于「核心集合有没有被误加进下线清单」——这才是要守的东西。
   * （一开始我写成 grep 函数体里有没有集合名，那是错的：它压根不逐个列举。）
   */
  const offline = new Set(CAT.offlineColls);
  for (const coll of ['products', 'scripts', 'voiceClones', 'liveTasks', 'cardKeys', 'ledgers', 'notices']) {
    assert.ok(!offline.has(coll), coll + ' 被加进了下线清单，bootstrap 就再也拿不到，对接方会突然收不到数据');
  }
  // 确认实现确实是「全量 + 剔除下线」
  assert.match(SRC, /JSON\.parse\(JSON\.stringify\(DB\)\)/, 'bootstrap 的实现方式变了，本测试和文档都要复核');
  assert.match(SRC, /for \(const k of OFFLINE_COLLS\) delete safe\[k\]/);
});

test('bootstrap 必须抹掉敏感字段（对接方拿到的是脱敏数据）', () => {
  // 文档让客户直接拿 bootstrap，那它就不能返回明文口令和第三方 token
  const at = SRC.indexOf("if (p === '/api/bootstrap')");
  const body = SRC.slice(at, at + 1200);
  assert.match(body, /delete x\.password/, 'bootstrap 没删用户口令哈希');
  assert.match(body, /maskSettings/, 'bootstrap 没对 settings 脱敏（里面可能有 TTS key）');
  assert.match(body, /accessToken.*\*\*\*\*\*\*/s, 'bootstrap 没抹掉抖音 accessToken');
});

test('承诺「响应统一信封 {code,msg,data}」—— 错误响应真的长这样', () => {
  assert.match(DOC, /响应信封/);
  const at = SRC.indexOf('function json(res, code, obj)');
  assert.ok(at > 0, '找不到 json() 助手（签名变了就更新本测试）');
  const body = SRC.slice(at, at + 400);
  assert.match(body, /application\/json/, 'json() 必须设 JSON 内容类型');
  // 抽样检查：真正的错误响应都带 code + msg，不是裸字符串
  const errs = [...SRC.matchAll(/json\(res, (?:4\d\d|5\d\d), \{([^}]{0,160})/g)].map((m) => m[1]);
  assert.ok(errs.length > 5, '错误响应数量异常：' + errs.length);
  for (const e of errs) assert.match(e, /code:/, '错误响应缺 code：' + e.slice(0, 60));
  const noMsg = errs.filter((e) => !/msg:/.test(e));
  assert.equal(noMsg.length, 0, '有错误响应没带 msg，客户端没法给用户提示：' + noMsg.slice(0, 2).join(' | '));
});

test('承诺「登录限流两层」—— 代码里必须同时有 IP 限流和账号锁定', () => {
  assert.match(DOC, /按 IP.*按账号|IP.*限流.*账号锁定/);
  assert.match(SRC, /loginThrottle/, 'IP 限流实现不在，文档第 2.3 节是假的');
  assert.match(SRC, /lockedUntil|failCount|loginLock/i, '账号锁定实现不在，文档说的「连错 8 次锁 15 分钟」是假的');
});

test('承诺「WS 第一帧必须是 ready」—— 协议常量里 clientToServer.HELLO 得存在', () => {
  const proto = require('../lib/live-protocol');
  assert.equal(proto.C2S.HELLO, 'ready', '握手帧名变了，文档第 5.2 节要改');
  assert.equal(proto.S2C.ADD_AUDIO, 'addAudio');
  assert.ok(proto.TIMING.HEARTBEAT_MS > 0);
});

test('承诺「四种鉴权失败码」—— 401/403/429 在代码里都有出处', () => {
  assert.match(SRC, /code: 401/);
  assert.match(SRC, /code: 403/);
  assert.match(SRC, /code: 429/);
  assert.match(DOC, /429/);
});

/* ---------------- 4. 文档里引用的命令和文件必须存在 ---------------- */

test('文档里写的脚本都真实存在', () => {
  const used = [...DOC.matchAll(/node (scripts\/[a-z-]+\.js)/g)].map((m) => m[1]);
  assert.ok(used.length > 0, '文档里没引用任何脚本？');
  for (const f of [...new Set(used)]) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), '文档引用了不存在的脚本：' + f);
  }
});

test('文档里写的文档路径都真实存在', () => {
  const used = [...DOC.matchAll(/`(docs\/[^`]+\.md)`/g)].map((m) => m[1]);
  for (const f of [...new Set(used)]) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), '文档引用了不存在的文档：' + f);
  }
});

test('--check 能抓到「文档里写了但代码里没有」的接口', () => {
  const fake = path.join(ROOT, 'tmp-api-check-test.md');
  fs.writeFileSync(fake, '| GET | `/api/definitely/not/real` | Bearer |\n');
  const { execFileSync } = require('node:child_process');
  let failed = false;
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/api-catalog.js'), '--check', fake], { stdio: 'pipe' });
  } catch (e) {
    failed = true;
  } finally {
    fs.unlinkSync(fake);
  }
  assert.equal(failed, true, '--check 没有报出伪造的接口，那这个 CI 步骤就是摆设');
});
