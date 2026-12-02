# 云播控 WS 指令流与浏览器播放器（v2.3）

> 本文记录 v2.3 的实现细节、取证依据、实测数据与两个在真实浏览器里才暴露的缺陷。
> 面向以后要改播控链路的人：先读「三、链路」和「五、状态机」，再看代码。

---

## 一、为什么要换架构

拆解 `E:/直播语音/2edeba761c24dd1b1a5629ed12c8a798.apk`（帮卖语音 v1.7.7）时发现，
它的 `app-service.js` 里没有「客户端自己决定下一句念什么」的逻辑，取而代之的是：

- 服务端通过 WebSocket 下发播放指令；
- 客户端只是播放器（音频队列 + 上报进度）；
- `webviewBackgroundLive` / `webLiveSocketMessageMethods.js` 处理云端下发的 `play`、`dengdanmu`、`sendAudio`；
- 连音频 URL 过期都有 `oldFailTimes` → 强制换签名的自愈逻辑。

对照我们 v2.2 的实现：`live-engine.js` 按时间轴算「现在该念哪段」，结果只写进
`livePlayLogs` 播报流水 —— **有稿无声**。所以这一轮不是补一个 TTS 调用，而是把播控
从「时间轴推算」换成「事件驱动的指令流」。

---

## 二、总体链路

```
   ┌──────────────────────── 服务端（单进程） ────────────────────────┐
   │                                                                  │
   │  lib/audio-plan.js  决定下一条（8 模式 / 主辅 / 插播队列）        │
   │          ↓ {action, item, speed, pauseMs}                        │
   │  lib/live-hub.js    会话中枢（LINK 状态 / seq / 低水位 / 等待对齐）│
   │          ↓ P.frame(type, payload, seq)                           │
   │  lib/ws-server.js   RFC6455 帧编码 → socket.write                 │
   │                                                                  │
   └──────────────────────────┬───────────────────────────────────────┘
                              │  wss://<host>/ws/live
                   8443 反代（lib/https-proxy.js 原生透传 upgrade）
                              │
                    public/player.html（浏览器）
                    · 收 play → audio / speechSynthesis
                    · 上报 played / progress / bullet / error
                    · 断线按 backoffMs 重连
```

**分层原则**：`audio-plan` / `live-protocol` / `interaction` 是零 IO 纯函数；
`ws-server` 只管字节；`live-hub` 只管会话状态与调度；`server.js` 负责注入
鉴权、读任务、落流水、TTS。任何一层都能单独回归。

---

## 三、协议（`lib/live-protocol.js`）

### 3.1 服务端 → 播放器（14 类）

| 指令 | 作用 | 关键字段 |
|---|---|---|
| `hello` | 握手回执 | `taskId, name, mode, heartbeatMs, resumed` |
| `play` | 播这一条 | `seq, itemId, text, url, textOnly, kind, speed, pauseMs, estMs` |
| `addAudio` | 插播通知（**只提示，不实际播**） | `text, kind, queued` |
| `dengdanmu` | 段末等待对齐提示 | `wait, waitMs, reason, kind` |
| `nextaudio` | 立刻切下一条 | — |
| `pause` / `resume` / `closet` | 播控 | `reason` |
| `sendbulletp` | 房间统计 | `online, played, bullets, replies, errors` |
| `upsuanli` | 算力/时长余额变化 | — |
| `sendAudio` | 让播放器来拉下一段 | — |
| `whatstatus` | 服务端状态回执 | `status, note`（`forceRefresh` 时） |
| `pong` / `error` | 心跳 / 协议错误 | `code, msg` |

### 3.2 播放器 → 服务端（8 类）

| 指令 | 作用 | 关键字段 |
|---|---|---|
| `ready` | 第一帧，鉴权 | `token, taskId` |
| `played` | 一条播完 | `seq, itemId, playedMs, reason` |
| `progress` | 播放进度 | `seq, positionMs, durationMs` |
| `error` | **音频 URL 加载失败** | `itemId, url, code` |
| `bullet` | 弹幕 / 互动事件 | `kind, nickname, content, genMs` |
| `log` / `pull` / `ping` | 日志 / 主动要下一条 / 心跳 | — |

### 3.3 三个关键算法

**`shouldPush(p)` 低水位预推**：播放器侧队列 `q > lowWater(1)` 不推；
距上次下发不足 `leadMs(6000)` 不推；否则推。保证播放器永远有 1 条缓冲。

**`shouldWait(p)` 等待对齐**：

```
若 genMs <= remainingMs            → 不等（生成比剩余快）
若 差 > maxWaitMs(8s) 且缓冲也不够 → 跳过本次回复（迟到比不说更糟）
否则                                → 段末等 (genMs - remainingMs)，封顶 8s
```

服务端用 `session.holdUntil` 实现等待，`advance()` 在等待期内不下发新条，
播放器只把 `dengdanmu` 当提示显示 —— **控制权始终在服务端**。

**`backoffMs(attempt)`**：1s → 2s → 4s → 8s → 15s 封顶，连接成功归零。

---

## 四、WebSocket 实现（`lib/ws-server.js`）

零第三方依赖，手写 RFC 6455 子集：

- 握手：`Sec-WebSocket-Key` 正则校验 + `base64(sha1(key + GUID))`；
  校验 `Upgrade: websocket`、`Sec-WebSocket-Version: 13`；
- 解码：`RSV` 位检查、7 / 126 / 127 扩展长度、客户端掩码 XOR、**分片重组**
  （`fin=0` text + continuation）、不完整帧留在 `rest` 等下一批；
- 编码：服务端不掩码，支持 `fin:false` 分片（测试用）；
- 控制帧：ping 自动回 pong（截断 125 字节）、close 回显状态码、
  每 20s ping 一轮，两轮无 pong 直接 `close(1001)`；
- 防护：单条消息 2MB、累积缓冲 8MB、客户端帧**必须**掩码，违规即 `1002` 关闭。

`attachWS(server, { path, secret, onConnection })` 挂在 `http.Server` 的
`upgrade` 事件上。`lib/https-proxy.js::handleUpgrade()` 会把 101 响应与
socket 双向 pipe 原样转发，所以 **8443 的 `wss://` 无需任何额外配置**。
启用 `PROXY_SECRET` 时，直连 8789 的握手返回 403（实测确认，属预期安全策略）。

---

## 五、会话中枢与 LINK 状态机（`lib/live-hub.js`）

### 5.1 为什么不改 `live-engine.js`

`live-engine.STATUS`（未开播/直播中/已暂停/已结束）描述**这一场直播**；
`live-hub.LINK` 描述**播放器到服务端的连接**。断网时业务上仍是「直播中」，
只是链路 `reconnecting`。合并会让断网被误判成关播，也会破坏已有 20 个播控用例。

### 5.2 迁移白名单

| from | 允许到 |
|---|---|
| `idle` | `connecting` |
| `connecting` | `live` / `failed` / `ended` |
| `live` | `reconnecting` / `paused` / `failed` / `ended` |
| `reconnecting` | `live` / `failed` / `ended` |
| `failed` | `connecting` / `ended` |
| `paused` | `live` / `ended` |
| `ended` | `connecting` |

非法迁移记日志并忽略。`hello()` 里对 `failed/ended/idle` 先回 `connecting` 再进 `live`。

### 5.3 关键机制

| 机制 | 实现 |
|---|---|
| 鉴权 | 握手不校验；`ready` 帧用 `store.getSession(token)`，停用 / 初始口令未改的账号拒绝 |
| seq 防重 | `lastPlayedSeq` 单调；`seq <= lastPlayedSeq` 的 `played` 直接忽略 |
| 播完即推 | `played` 用 `advance(force=true)` 绕过预推水位立即给下一条（否则断音），但 `holdUntil` 仍生效 |
| 插播 | `plan.pushForced()` 只入队，广播 `addAudio` 提示；真正的播放仍由下一轮 `play` 驱动，避免双播 |
| 断线续播 | 播放器全离线 → `reconnecting` + 60s 宽限；重连重发 `current`（**seq 不变**，播放器按 seq 去重）；超时 → `failed` |
| 巡检 | 5 秒：低水位补帧、单条超 30 分钟强制跳过、广播房间统计、清理 10 分钟前的 ended 会话 |
| TTS | `deps.synthesize(text, {tenantId, voice, speed})` 注入；成功则 `play.url` 有值、`textOnly=false`；未配置返回 null → 纯文本降级 |

`deps` 全部由 `server.js` 注入（`authenticate / loadTask / taskConfig / onEvent /
synthesize / replyFor / now / log / rnd`），所以中枢可以脱离数据库纯测。

---

## 六、五类互动语（`lib/interaction.js`）

| kind | 中文 | 最小间隔 | 每分钟上限 |
|---|---|---|---|
| `welcome` | 进场欢迎 | 8000 ms | 6 |
| `follow` | 关注感谢 | 5000 ms | 10 |
| `thumb` | 点赞感谢 | 20000 ms | 3 |
| `reply` | 评论回复 | 2000 ms | 20 |
| `clock` | 整点报时 | 0 | 2 |

- 占位符：`[昵称] [时间] [在线] [平台]`；昵称剥离控制字符与引号、超长截断；
- 节流是**滑动 60 秒窗口**（记录成功触发时刻），不是固定整点分桶 ——
  固定分桶会让 `12:00:59` 和 `12:01:01` 各算一次，一秒连播两句；
- 选词用 `state.fired` 作 seed，同一场直播可复现；
- 评论回复的文本由 `live.suggestReply()` 本地模板生成，不依赖外部大模型。

---

## 七、播放器（`public/player.html`）

单文件、零依赖。令牌取自同源 `localStorage.og_token`（或 `?token=` 本地调试），
任务由 `?taskId=` 指定。收 `play` 后：

- 有 `url` → `<audio>`，`playbackRate = speed`，`onended` 上报 `played`；
- 无 `url` → Web Speech API 朗读中文，`rate = speed`；
- 每条有**最短时长下限** `min(20s, max(1.2s, estMs))`，到点统一按
  `reason: 'ended'` 推进；
- 每 1 秒上报 `progress`，音频加载失败单独发 `error` 帧；
- 处理 `pause/resume/closet/nextaudio/dengdanmu`，断线自动退避重连；
- 5 个模拟事件按钮可直接验证互动语与等待对齐。

### 两个真实缺陷（无头 Chrome 才暴露）

**缺陷 1：9 秒刷了 995 条。**
headless 环境没有语音引擎，`speechSynthesis.speak()` 立即触发 `onerror`；
旧实现在 `onerror` 里直接 `finish(f,'error')` 上报，服务端立刻下发下一条，
同时 `finish()` 里的 `speechSynthesis.cancel()` 又触发上一条的 `onerror`，
形成无限连锁。日志里 995 条全是 `播完 #xxx（error）`。

修复：

1. `onerror` / `onend` **都不再提前结束**，统一交给兜底定时器；
2. 每条强制占满 `estMs`（最短 1.2s），保证节奏；
3. `finish()` 不再调用 `cancel()`，只在新条目 `speak()` 前清一次残留；
4. 朗读失败按 `ended` 上报，不发 `error`。

**缺陷 2：`forceRefresh` 被误触发。**
`played(reason=error)` 在服务端 `onPlayed()` 里被当成音频 URL 失效，
`recordFailure()` 累加，10 次后广播「强制换签名」。

修复：**只有 `C2S.ERROR` 帧计失败次数**；`played` 的 `reason` 只是
「本条怎么结束的」，仅记日志。`lib/live-hub.js` 与 `tests/ws-hub.test.js`
都加了对应断言。

修复后同样 9 秒：只播完 1 条、正在播第 2 条（seq #2），日志干净。

---

## 八、服务端接入与 API

`server.js` 里 `createHub(deps)` 的注入：

| dep | 实现 |
|---|---|
| `authenticate` | `store.getSession` + 查用户状态；平台模拟租户用 `impersonate` 作数据租户 |
| `loadTask` | `withTenant(tenantId, () => DB.liveTasks.find(...))` 深拷贝 |
| `taskConfig` | `defaultTaskConfig(task)`：`task.stream` → `scripts`，`task.audio` → 编排参数 |
| `onEvent` | `pushPlayLog()` 落播报流水 + `saveDB()` |
| `synthesize` | `tts.synthesize()` → 缓存文件 → `/api/live/audio/<basename>`；未配置返回 null |
| `replyFor` | `live.suggestReply()` 本地模板 |

| 接口 | 用途 |
|---|---|
| `GET /api/live/protocol` | 协议 + 互动语配置 + TTS 能力 + 会话统计 |
| `GET /api/live/sessions` | 实时会话（含最近 8 条日志） |
| `GET /api/live/audio[/<file>]` | 缓存音频列表 / 音频文件（带鉴权，只取 basename） |
| `POST /api/live/bullet` | 控制台模拟弹幕 |
| `POST /api/live/hub` | `pause` / `resume` / `close` / `push` |

前端：`AI直播 → 云播控`（第 22 个模块）+ `播控台 → 打开云播放器`。

---

## 九、实测记录

### 9.1 单元测试

```
node --test tests/*.test.js  →  172 pass / 0 fail
  live-engine.test.js      20
  merge-caps.test.js       26
  keyword-rules.test.js    17
  security.test.js         35
  audio-plan.test.js       24
  live-protocol.test.js    17
  ws-hub.test.js           33
```

`ws-hub.test.js` 覆盖：RFC 6455 标准握手向量、短/126/127 长度帧、粘包、
半包、分片、控制帧、RSV/超长拒绝、掩码标志；互动语昵称清洗、占位符、
确定性选词、最小间隔、滑动窗口上限、批量事件；中枢状态迁移、鉴权失败、
hello 立即下发、seq 防重、progress、插播、等待对齐、TTS 注入、断线续播、
暂停恢复关播、未鉴权拦截、describe/stats、编排联动防重复、非法 JSON。

### 9.2 真实 WS 端到端（16 步，经 8443 反代）

```
1  注册租户                    OK
2  建开播任务                  OK
3  协议接口                    ws=/ws/live, s2c=14, c2s=8, tts=false
4  WSS 经 8443 反代握手         OK
5  hello                       name=WS演练-晨间, mode=半自由模式
6  首条 play                   seq=1, kind=script, textOnly=true
7  played 后自动推进            seq=2
8  重复 played 防重            play 帧 2 → 2  ✓
9  进场语插播                  addAudio + play#3（含「小美」）
10 段末等待对齐                wait=true, 2.5s
11 服务端暂停                  pause 帧
12 服务端恢复                  resume 帧
13 会话状态                    live / players=1 / pushed=3 / played=1
14 断线续播                    resumed=true, 重发 seq=3, 会话 seq 不变 ✓
15 直连 8789 WS 握手            403（反代密钥拦截生效）
16 非法令牌                    401
```

### 9.3 真实浏览器（CDP 等待 9 秒）

`--virtual-time-budget` 会快进虚拟时钟，WebSocket 握手来不及完成，
所以改用 CDP 让 Chrome 真实等待后再截图：

- 状态「直播中」、任务「WS演练-晨间」、模式「半自由模式」；
- 正在播报「卖点一省时间，卖点二省人力。」；
- 语速 0.96× / 停顿 980ms / 序号 #2 / 音源「本地朗读」；
- 待播队列 #3、房间统计 1 / 0 / 0 / 0、指令流日志清晰。

截图：`shots/v23-player-fixed.png`、`shots/v23-hub.png`。

---

## 十、边界与运维

- **TTS 未配置时是浏览器朗读，不是服务端音频**；真要服务端出声需填
  `ttsProvider + ttsApiKey`，音频会落 `data/tts-cache/` 并通过带鉴权接口拉取。
- 会话状态在**单进程内存**，多实例需按任务加锁 + 共享会话；`liveSessions`
  对账数据仍落库，不受影响。
- `?token=` 只适合本地调试；生产应走同源登录态或短期播放器票据。
- 不生成数字人、不代发消息、不接平台私有弹幕 WSS。
- SQLite WAL：避免 `kill -9`，强杀可能丢最近未 checkpoint 的写入；
  生产用 SIGTERM 优雅停机或定期 `wal_checkpoint`。
- 播放器断线宽限期 60 秒；超过转 `failed`，需重新打开播放器（会重新 `ready` 并续播）。
