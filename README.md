# 智讯云播 · 直播语音版（Zhixun LiveCloud）

> 一人控多场：话术、音色、报时、插话、时长计费
> 出品方：**智讯网络科技** ｜ 技术平台：智讯云播（Zhixun LiveCloud）
> **多租户 SaaS 业务系统**：AI 直播语音中控（不含 GEO / 矩阵发布线）。

- **版本**：2.4.1（v2.4.0 之上补复刻状态轮询器；v2.3 云播控之上，补齐 P0–P2：**真实音色克隆**、服务端 TTS、**原生壳适配层 / PWA**、**商品素材库驱动话术与应答**）
- **形态**：单进程 Node 服务 + 单页前端 + 独立播放器页 + SQLite（WAL），**零第三方依赖**，只用 Node 内置模块
- **规模**：**20 个企业端模块 + 2 个平台端模块（共 22 个） / 40 个有效业务动作** / 按租户隔离的数据集 / 1 条 WS 指令流（14 类下行 + 8 类上行）
- **产品线边界**：原厂网页后台同时有 GEO（107 个 `/biz/geo/*` 接口）、矩阵发布（约 23 个）、直播语音（36 个 `/biz/ail/*`）三条线；手机 APP（`com.zhuoxu.ailive`）**只做直播语音**。本版本按 APP 定位，GEO / 矩阵页面与接口已下线（历史数据留在库里但不对外）。

---

## 〇、能力边界（v2.4 更新）

| 能力 | 状态 |
|---|---|
| 云端播控 + WS 指令流 + 8 种播报模式 + 段末等待对齐 | ✅ 真实可用 |
| 真实音色克隆（5–30 秒样本 → 专属音色） | ✅ 代码就绪，填 TTS key 即生效（见 `docs/P0-P3实施记录.md`） |
| 复刻状态自动轮询（异步复刻完成自动转「训练完成」） | ✅ 已接入，20 秒一轮，可 `VOICE_POLLER=0` 关闭 |
| 长跑压测（8 小时不断音证据，自动出等级报告） | ✅ 真实可用，`node scripts/soak-live.js --hours 8` |
| iOS 壳（锁屏不断播 / 麦克风录音 / 后台音频） | 🔶 工程就绪（`mobile/ios/`），未真机编译 |
| 服务端 TTS 出声 | ✅ 代码就绪，未配 key 时降级浏览器朗读 |
| 商品素材库 → 话术 / 弹幕应答的依据 | ✅ 真实可用 |
| 原生壳（锁屏保活 / 桌面图标 / 浮窗） | 🔶 前端就绪，壳工程待移动端（`docs/原生壳接入说明.md`） |
| 真实平台弹幕 | ⏸ 未接（合规红线，需抖音互动插件资质，理由见 `docs/P0-P3实施记录.md` §5） |
| **客户交付包**（演示数据 + 演示脚本 + 异议应答 + 一键自检） | ✅ 真实可用，`node scripts/seed-demo.js` |
| **接口对接**（REST + WebSocket + 桥接 + 自定义 TTS） | ✅ 见 `docs/接口对接方案.md`，接口清单自动生成且 CI 校验 |
| **Android 构建自动化** | ✅ 可出未签名 APK；构建前有 11 项静态自检，签名配 Secrets 即生效 |
| **iOS 构建自动化** | ⏸ 已缓（仅手动触发）。契约校验照旧在 CI 跑，工程不会烂 |
| 数字人形象 / 视频合成 | ❌ 不做（合规红线） |

> 对标小魔推 AI 闪播的逐项对比见 `docs/对标小魔推AI闪播-功能对比.md`（17 胜 / 7 平 / 8 负，8 项落后集中在声音与端形态）。

---

## 一、快速开始

### 1.1 本地开发（明文 HTTP，只跑后端）

```bash
cd zhixun-livecloud
node server.js              # 或双击 start.bat
```

打开 `http://127.0.0.1:8787`

**语音链路自检**：

```bash
node scripts/check-tts.js --offline   # 不需要 key：本地假厂商验证四家适配器（10 项）
node scripts/check-tts.js --all       # 配完 key 后：真实合成 + 真实复刻
```

> `--offline` 证明的是「代码与厂商协议对得上」，不证明 key 有效。
> 没有 key 时这是唯一能确认 TTS 没腐烂的办法 ——
> 端点写错、字段改名这类问题，配了 key 才会炸，而那时往往已经在客户现场。
> CI 每次 push 都会跑它。

退出码 0 = 全通；详见 `docs/上线自检清单.md`。

**长跑压测**（出「8 小时不断音」证据，签单用）：

```bash
node scripts/soak-live.js --minutes 3 --chaos-kill 1     # 3 分钟冒烟（带断连干扰）
node scripts/soak-live.js --hours 8 --bullets-per-min 6  # 正式验收，建议挂 nohup 跑一夜
```

全程只走真实 HTTP + `/ws/live`，结束后出 `reports/soak-*.md`（等级 A/B/C/D）与逐帧 JSON；
退出码 0 通过 / 1 待修 / 2 连接失败。口径与判定规则见 `docs/长跑压测说明.md`。

当前实测：**20 分钟 / 6 次强制断连 → A 级通过**（断音 0、用户可感知重播 0、丢帧 0、心跳 1ms）。
8 小时正式报告仍需你本机跑（这个环境无法真跑 8 小时真实时间）。

### 1.2 对外 / 正式（HTTPS，一条命令起全套，推荐）

```bash
node scripts/start-all.js    # Windows 也可双击 start-https.bat
```

打开 `https://localhost`（服务器上是 `https://你的域名`）。

这条命令自动完成：生成/读取反代密钥 → 检查证书（没有就自建一张自签证书）→ 把后端锁在 `127.0.0.1:8787` → 健康检查通过后启动 HTTPS 反代（443），80 端口自动 301 跳 HTTPS。详细原理见**第十一节**。

> 本机测试若 443/80 被占用：`HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/start-all.js`

| 项目 | 值 |
|---|---|
| 平台超管 | `admin` / `123456` → 进入「租户管理」控制台 |
| 演示租户 | `demo` / `123456` → 一套直播演示数据（1 个直播位、1 个 5 段开播任务、2 张卡密、100 小时时长） |
| 其它演示租户 | `tenantA` / `tenantB` / `tenantC` / `staffA` / `Xmt@2026live` |
| 新企业 | 登录页点「免费开通」，自助注册，14 天试用 + 1000 算力 |
| 默认监听 | `127.0.0.1:8787`，**只让本机反代访问** |
| 局域网直连调试 | `HOST=0.0.0.0 node server.js`（明文 HTTP，仅限内网） |
| 改后端端口 | `PORT=9000 node server.js` |
| 健康检查 | `GET /api/health`（公开，无敏感信息） |
| 数据文件 | `data/omnigrowth.db`（SQLite，另有 `-wal` / `-shm` 临时文件） |
| 自动备份 | 每天 03:00 → `backups/`；`BACKUP_ENABLED=0` 关闭，见**第十二节** |
| 口令维护 | `node scripts/reset-password.js --list`，见 **1.3** |
| 移动端 H5 | `https://127.0.0.1:8443/app.html`（别名 `/app`、`/h5`），PC 端顶栏和登录页也有入口 |

> 上面这批内置账号已关掉「首次登录强制改密」，直接输密码就能进。**新注册的租户仍然强制首登改密**（`makeAdmin()` 里写死 `pwdMustChange: true`），要放开就把那行改成 `false`。

### 1.3 忘记口令 / 关掉强制改密（命令行兜底）

```bash
node scripts/reset-password.js --list                 # 列出所有账号：角色 / 租户 / 是否需改密
node scripts/reset-password.js admin 'Xs@2026live01'  # 直接设新口令（顺带关掉强制改密、踢掉旧会话）
node scripts/reset-password.js demo  --unlock         # 不动口令，只解除「首登强制改密」
node scripts/reset-password.js --all --no-force-change # 所有账号批量解除（仅内网演示用）
node scripts/reset-password.js tenantA 'Xxx@123456' --tenant platform   # 同名账号跨租户时定位
```

规则与安全边界：

- **必须先停服务**（脚本会探测 8787/8443 并拒绝执行）。`Store` 有内存缓存，运行中写库会被下一次 `save()` 覆盖；确要强写加 `--force`，然后立刻重启。
- 新口令走同一套密码策略：普通账号 ≥10 位、管理员 ≥12 位，纯数字/纯字母/键盘连串/含账号名一律拒绝。
- 重置时 `pwdMustChange=false`、`pwdChangedAt=now()`，并 `deleteUserSessions()` 把该账号的历史 token 全部作废。
- 每次操作都写 `audit` 表（模块「安全」，操作人 `cli`），可追溯。
- 哈希仍是 `scrypt$16384$salt$hash`，与后端 `checkPwd()` 完全同格式，改完重启即可登录。

**要求 Node.js ≥ 22**（v2.0 用了内置 `node:sqlite`；22.22 实测可用，会打印一条 ExperimentalWarning，可忽略）。

> **首次启动会自动迁移**：若存在旧版 `data/db.json`，会整体迁入 `t-demo` 租户，原文件改名为 `data/db.json.migrated` 保留。只会执行一次。

---

## 二、目录结构

```
zhixun-livecloud/
├── server.js                     # 主服务：seed、40 个有效动作、路由、鉴权、抖音适配器、播控定时器
├── lib/
│   ├── voice-clone.js            # ★ 真实音色克隆：样本落盘 / 服务商复刻 / 状态查询
│   ├── voice-clone-poller.js     # ★ 复刻状态轮询器：异步复刻完成自动落库
│   ├── soak-metrics.js           # ★ 压测指标聚合与判定（纯函数，可单测）
│   ├── pricing.js                # ★ 报价与成本模型：折算 / 毛利 / 套餐推荐
│   ├── ground-reply.js           # ★★ 素材驱动应答：只用商品素材作答，不知道就说不知道（纯函数）
│   ├── version.js                # 版本号唯一来源（横幅/健康检查/报告共用）
│   ├── store.js                  # ★ 多租户数据层：SQLite + AsyncLocalStorage + DB 代理
│   ├── ai.js                     # ★ AI 双通道适配器（真实模型 / 本地模板）
│   ├── https-proxy.js            # ★ HTTPS 反向代理（TLS 终止、安全头、XFF、证书热重载）
│   ├── backup.js                 # ★ 备份/校验/还原/审计归档核心
│   ├── backup-scheduler.js       # ★ 每日调度（独立子进程跑备份）
│   ├── live-engine.js             # ★★ 播控引擎：时间轴 / 状态机 / 报时 / 插话 / 音色轮换（纯函数）
│   ├── live-ticker.js             # ★★ 每 5 秒按租户推进直播中任务，写播报流水
│   ├── live-assist.js            # ★ 话术引擎 / 合规自检 / 七层弹幕过滤 / 回复建议
│   ├── record-merge.js           # ★ 写入合并：未知键保留 / 类型归一 / 空串不覆盖
│   ├── schema.js                 # ★ 集合字段类型登记表
│   ├── platform-caps.js          # ★ 13 个直播平台的能力表与迁移标记
│   ├── keyword-rules.js          # ★ 关键词规则：优先级 / 匹配方式 / 正则 / 冷却
│   ├── reply-merger.js           # ★ 弹幕回复合并窗口
│   ├── auth-policy.js            # ★★ 口令强度 / 失败锁定 / 会话双重过期（纯函数）
│   ├── secretbox.js              # ★★ 字段级 AES-256-GCM 加密 + Store 编解码器
│   ├── certs.js                  # ★★ 证书体检：自签 / 到期 / SAN / 私钥匹配 / 续期建议
│   ├── billing.js                # ★★ 对账口径：场次 / 按日 / 按任务 / 卡密 / CSV（纯函数）
│   ├── tts.js                    # ★★★ TTS 适配层：openai 兼容 / 火山 / 阿里 / 自定义 + 缓存 + 降级
│   ├── audio-plan.js             # ★★★ 音频编排：8 种播报模式 / 主辅比例 / 碎音频切分 / 失败自愈
│   ├── live-protocol.js          # ★★★ 指令流协议：14 类下行 + 8 类上行 + 等待对齐 + 低水位
│   ├── interaction.js            # ★★★ 五类互动语：[昵称] 占位 + 滑动窗口节流 + 确定性选词
│   ├── ws-server.js              # ★★★ 零依赖 WebSocket：握手 / 掩码 / 分片 / 心跳 / 超时剔除
│   ├── live-hub.js               # ★★★ 云播控会话中枢：LINK 状态机 / seq 防重 / 续播 / 巡检
│   └── templates/private-ai.json #   私域引流行业模板（8 块稿 + 敏感词 + 自检项）
├── public/
│   ├── index.html / js/app.js / css/style.css  # 管理后台单页（22 个模块）
│   └── player.html               # ★★★ 浏览器播放器：WS 收指令、出声、上报进度、断线重连
├── docs/
│   ├── 对标智讯语音-借鉴清单.md   # 功能对标、借鉴优先级、不借鉴项与理由
│   ├── 配置写入防丢字段与平台能力.md # 工程规范对标、三条不变量、能力表与实测
│   ├── 弹幕模块P2-关键词规则与合并窗口.md # P2 两项的规则、链路、实测与边界
│   ├── 产品线裁剪与直播语音中控.md  # 网页后台 vs APP 的模块边界、播控设计、计费口径
│   ├── 上线安全门槛与对账.md       # v2.2 的口令/加密/证书/对账设计与实测
│   ├── 帮卖语音与蓝波逆向-差距与升级方案.md # 两个 APK 的取证、差距与升级路线
│   ├── 云播控WS指令流与播放器.md   # ★★★ v2.3 协议、状态机、播放器与端到端实测
│   ├── 接口对接方案.md            # ★★★ 四种对接形态、鉴权、WS、桥接、自定义 TTS
│   ├── 接口清单.md                # 自动生成（勿手改），CI 校验不脱节
│   ├── Android 发版与签名.md      # ★★ 签名密钥生成/备份/Secrets/上架检查清单
│   ├── 客户演示脚本.md            # 15 分钟演示动线
│   └── 常见异议应答.md            # 15 条异议标准答法
├── tests/
│   ├── merge-caps.test.js        # 26 个回归用例：合并 + 类型 + 能力 + 迁移标记
│   ├── keyword-rules.test.js     # 17 个回归用例：规则引擎 + 合并窗口
│   ├── live-engine.test.js       # 20 个回归用例：时间轴 + 状态机 + 报时 + 插话 + 轮换 + 分段
│   ├── security.test.js          # 35 个回归用例：口令策略 + 字段加密 + 证书 + 对账
│   ├── audio-plan.test.js        # 24 个回归用例：8 模式 + 切分 + 防连续重复 + 插播
│   ├── live-protocol.test.js     # 17 个回归用例：组帧 + 等待对齐 + 失败自愈 + 联动
│   ├── ws-hub.test.js            # 33 个回归用例：帧编解码 + 互动语节流 + 会话中枢
│   ├── voice-clone.test.js       # 19 个回归用例：复刻链路 + 样本签名 + 服务商适配
│   ├── voice-clone-poller.test.js # 17 个回归用例：轮询推进 + 放弃条件 + 上下文还原
│   ├── soak-metrics.test.js      # 37 个回归用例：断音口径 + 丢帧/重播判定 + 阈值余量 + 报告渲染
│   ├── pricing.test.js           # 29 个回归用例：成本折算 + 套餐自洽 + 毛利与报价
│   ├── ground-reply.test.js      # 16 个回归用例：素材应答 + 租户上下文 + 音色解析
│   ├── shell-contract.test.js    # 17 个回归用例：H5↔Android↔iOS 桥接契约
│   ├── version-sync.test.js      #  8 个回归用例：版本号单一真相源 + 编码规则
│   ├── api-contract.test.js      # 18 个回归用例：文档承诺必须与代码一致
│   └── android-check.test.js     # 11 个回归用例：故意造坏工程，验证自检能抓到
├── mobile/
│   ├── android/                  # ★ Android 壳工程（WebView + 前台 Service 保活）
│   └── ios/                      # ★ iOS 壳工程（WKWebView + 后台音频 + 异步桥垫片）
├── scripts/
│   ├── check-tts.js              # ★ TTS / 声音复刻自检（上线前必跑）
│   ├── seed-demo.js              # ★ 一键铺演示数据（独立租户，不碰真实数据）
│   ├── check-demo.js             # ★ 演示环境自检：真实 WS 链路跑一遍素材应答
│   ├── sync-version.js           # ★ 版本号同步到 Android/iOS 工程（--check 给 CI 用）
│   ├── api-catalog.js            # ★★ 从 server.js 提取接口清单（生成对接文档 + CI 防脱节）
│   ├── check-android.js          # ★★ Android 工程静态自检（无需 SDK/JDK，11 项）
│   ├── soak-live.js              # ★ 长跑压测：真实 WS 播报 + 断连干扰 + 出报告
│   ├── start-all.js              # 一键启动：后端 + HTTPS 反代
│   ├── https-proxy.js            # 只启动 HTTPS 反代（后端已单独在跑时用）
│   ├── gen-dev-cert.js           # 生成自签开发证书（调 openssl）
│   ├── check-cert.js             # ★★ 证书体检 / 自动续期 / 监控退出码
│   ├── backup.js                 # 备份 CLI：备份 / 列表 / 校验 / 还原
│   ├── reset-password.js         # ★ 口令维护 CLI：重置 / 解锁 / 批量关强制改密（忘了 admin 的兜底）
│   ├── backup.bat                # Windows 手动备份包装
│   └── register-backup-task.ps1  # 注册 Windows 计划任务（可选，替代内置调度）
├── deploy/
│   ├── nginx/omnigrowth.conf     # 生产 Nginx HTTPS 配置（与内置反代二选一）
│   ├── cert/README.md            # 证书放哪、怎么换正式证书
│   ├── cert/fullchain.pem        # 证书（不入库）
│   ├── cert/privkey.pem          # 私钥（不入库、权限 600）
│   └── acme/                     # certbot --webroot 验证目录
├── backups/                      # 自动备份产物（可改到别的盘）
│   ├── omnigrowth-*.db.gz        # 数据库快照（gzip，可选 .enc 加密）
│   ├── omnigrowth-*.db.gz.sha256 # 校验文件
│   ├── manifest.jsonl            # 每次备份的结果清单
│   └── audit/audit-YYYY-MM.jsonl # 审计日志按月归档
├── start.bat / start-https.bat   # Windows 一键启动（HTTP / HTTPS）
├── data/
│   ├── omnigrowth.db             # 唯一数据源（含 -wal / -shm）
│   ├── .proxy-secret             # 反代共享密钥（自动生成）
│   ├── logs/backup.log           # 备份调度日志
│   └── db.json.migrated          # 旧版数据备份（迁移后）
├── public/
│   ├── index.html                # SPA 外壳（PC 管理后台）
│   ├── app.html                  # 移动端 APP (H5) 展示台：4 Tab + 手机边框仿真
│   ├── css/style.css             # PC 后台样式
│   ├── css/h5.css                # H5 暗黑科技直播风样式
│   ├── js/app.js                 # 模块定义、渲染、表单、平台控制台
│   ├── js/h5.js                  # H5 交互：工作台 / 直播中控 / 话术音色 / 我的，直连 /api/* 与 /ws/live
│   ├── player.html               # 云播控播放器（WS 指令流）
│   └── site/index.html           # 微官网发布产物（会被覆盖）
└── README.md
```

**没有构建步骤，没有 node_modules。** 改完 `server.js` / `lib/*` 要重启服务；改完 `public/*` 刷新浏览器即可（已设 `no-cache`）。

> 证书、私钥、备份文件、`.proxy-secret` 都属于敏感文件，**不要**放进 `public/`，也不要提交到代码仓库。

---

## 二·五、拿去演示 / 拿去交付

三件东西凑成一套完整的客户交付包，全部零依赖、可离线：

```bash
# 1. 铺演示数据（独立租户，不碰真实客户数据；服务必须先停）
node scripts/seed-demo.js
#    登录：demo / Demo@2026live   租户：t-demo-showcase（蜀味餐饮为例）

# 2. 起服务
node server.js

# 3. 演示前自检（走真实 WS 链路，会真的开播、发弹幕、兑卡密、再清理干净）
node scripts/check-demo.js
#    ✔ 可以开始演示   → 放心上台
#    ✘ N 项会翻车    → 当场修，别留到客户面前
```

| 文件 | 用途 |
|---|---|
| `docs/客户演示脚本.md` | 15 分钟演示动线：讲什么、点哪里、说什么话，含故障处置 |
| `docs/常见异议应答.md` | 15 条客户异议的标准答法（价格 / 封号 / 声音像不像 / 对比竞品） |
| `docs/报价与套餐设计.md` | 三档报价、成本下限、折扣边界、OEM |
| `scripts/check-demo.js` | 演示环境自检，11 项 ✅/⚠️/✘ |

> **演示数据与真实数据是隔离的**：`t-demo-showcase` 是独立租户，
> `seed-demo.js` 只写这一个租户，`--purge` 也只删这一个。
> 在客户真实租户上演示是事故，所以自检脚本会先确认当前登录的就是演示租户。

### 接口对接

完整方案见 **`docs/接口对接方案.md`**，接口清单见 **`docs/接口清单.md`**（自动生成，勿手改）。

四种形态，按「能不改系统就不改系统」排序：

| 形态 | 适用 | 工作量 |
|---|---|---|
| **A 卡密接入**（零代码） | 客户已有售卖系统，只想卖服务 | 0 |
| **B REST**（服务端到服务端） | 客户后台要拉流水、用量、开账号 | 1–3 人日 |
| **C WebSocket** | 客户有自有播放端/大屏/硬件 | 3–5 人日 |
| **D 嵌入 H5** | 客户 App 里加直播 tab | 5–10 人日 |

```bash
# 重新生成接口清单（改了 server.js 之后必跑，否则 CI 会红）
node scripts/api-catalog.js > docs/接口清单.md

# 校验文档里列的接口都真实存在
node scripts/api-catalog.js --check docs/接口清单.md
```

> 清单是**从 `server.js` 机器提取**的，不是手写。
> 手写接口文档 100% 会脱节，脱节方式是「文档里有、代码里没有」——
> 对接方照着写完调半天才发现 404。CI 每次 push 都校验清单与源码一致。

---

### 构建自动化（GitHub Actions）

| 工作流 | 触发 | 产出 |
|---|---|---|
| `.github/workflows/ci.yml` | push / PR | 全量单测（Node 20+22）+ 语法 + 版本一致性 + iOS 工程完整性 + 桥接契约 + 接口清单防脱节 + 起服务跑演示自检 |
| `.github/workflows/android.yml` | 改动 `mobile/android/**` | 先跑 11 项静态自检快速失败，再出 `app-debug.apk` + `app-release-unsigned.apk`；配了签名 Secrets 自动出签名包 |
| `.github/workflows/ios.yml` | **仅手动触发**（暂缓） | 结构校验（plist / JSON / pbxproj）；勾选真机构建且配 Secrets 才在 macOS 上归档 |

> **iOS 为什么暂缓**：真机包必须有 Apple Developer 账号（$99/年），
> 账号没到位之前跑出来的东西没人下载，只会白占 CI 额度和告警噪音。
> 但**「壳和 H5 的约定有没有断」这件事不能没人管** ——
> 那部分（`tests/shell-contract.test.js` + Info.plist 完整性）已经搬进 `ci.yml`，
> 每次 push 都跑，所以 iOS 工程不会在无人看管的情况下烂掉。
> 等账号到位：把 `ios.yml` 里注释掉的 `push`/`pull_request` 两段取消注释即可恢复。

签名密钥**绝不入库**。要出正式包，在仓库 Secrets 里配这四个即可，工作流不用改：

```
ANDROID_KEYSTORE_BASE64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD
```

没配时会**跳过签名而不是失败** —— 没准备好签名不该堵住构建。
iOS 真机包额外需要 macOS runner + Apple Developer 账号（`MACOS_SIGNING_CERT_BASE64` 等）。

---

## 三、多租户架构（升级前必读）

这是 v2.0 最核心的设计，改业务代码前一定要理解。

```
HTTP 请求
  │  ① 从 sessions 表查 token → 得到 tenantId
  ▼
AsyncLocalStorage.run(ctx, handler)      ← 整个请求都在这个上下文里
  │
  ├─ DB.customers        → 返回「该租户」的 customers 数组
  ├─ DB[key].find(x=>x.id===p.id) → 天然只在本租户内查找
  └─ saveDB()            → 只把「该租户」的快照写回 SQLite
```

**关键结论**：`DB` 不是普通对象，而是 `lib/store.js` 里的 Proxy。它按 `AsyncLocalStorage` 的当前上下文把 `DB[集合]` 路由到对应租户的数据。所以 **40 个有效业务动作一行都不用改，就自动获得了租户隔离**；跨租户传 id 只会得到「记录不存在」。

### 数据库表

| 表 | 用途 |
|---|---|
| `tenants` | 租户：id、名称、套餐、状态、试用到期、备注 |
| `docs` | 业务数据：`(tenantId, coll, id, ord, data)`，`data` 是 JSON 文档 |
| `sessions` | 登录态：token、用户、租户、模拟进入的租户、最后活跃时间 |
| `audit` | 操作审计：谁 / 何时 / 哪个模块 / 做了什么 / 对象 / IP |

`docs` 是文档型设计：保留原版「一个集合一个数组」的语义，用 `ord` 记录数组下标（`unshift` 的新记录永远在最前）。空集合用 `id='__empty__'` 占位，保证重启后集合仍存在。

> **写入策略**：`saveDB()` 在一个事务里重写当前租户的整个快照。每租户几千行内足够快；数据量上来后改成「按脏集合增量写」即可，见第十节。

### 两类租户

- `platform`：平台控制台，只有超管 `admin`。看不到企业业务模块，只有「租户管理 / 审计日志」。
- `t_*` / `t-demo`：企业租户，看到 20 个企业端模块，数据完全独立。

平台超管可以点「进入」临时切到某个企业租户看数据（token 带 `impersonate` 标记，操作会记入审计，页面顶部有醒目提示和「退出并返回平台」）。

---

## 四、账号、权限与试用期

| 角色 | 能做什么 |
|---|---|
| 平台超管 | 开通/停用/删除企业、续期、重置企业管理员密码、进入任意租户、查看全部审计 |
| 超级管理员 / 企业管理员 | 本企业全部功能，含用户管理、AI 配置、抖音授权配置、数据导入导出、重置演示数据 |
| 普通运营等其他角色 | 正常业务增删改查；**被拦住**：`createUser` `toggleUser` `resetUserPassword` `resetDemo` `importAll`，以及 `/api/users` 的写操作 |

- 权限是**后端真校验**（不是只存个 role 字段）：`ADMIN_ONLY_ACTIONS` / `ADMIN_ONLY_COLLS` 两道白名单，越权返回 403。
- 密码 `scrypt` 哈希；登录有按 IP 的简易限流（5 分钟 10 次）。
- 会话**持久化在 SQLite**，重启服务不会把用户踢下线；30 天无活动自动失效。
- 试用租户到期 → 登录返回 402；平台可续期或改套餐。

---

## 五、注册与开通

**自助注册**（`POST /api/register`）：企业名称、联系人、手机号、账号、密码 → 自动创建租户 + 企业管理员 + 14 天试用 + 1000 算力 / 100 点数，业务集合为空。

**平台开通**（「租户管理 → 开通新企业」）：可指定套餐、初始密码，并选择「空数据」或「带演示数据」（演示用）。开通后弹窗显示账号密码，交给客户。

> 新租户默认是**空数据**，这是刻意的：真实客户不该看到别的公司的示例客户和线索。

---

## 六、登录与鉴权

- 登录 `POST /api/login` → `{ token, user, tenant, settings }`；前端存 `localStorage.og_token`。
- 之后所有请求带 `Authorization: Bearer <token>`。
- 免鉴权白名单只有 3 个：`/api/login`、`/api/register`、`/api/douyin/callback`（抖音回跳不带 header，靠 `state` 里记录的 `tenantId` 定位租户）。
- 脱敏：`bootstrap` 屏蔽 `douyinClientSecret` / `aiApiKey` / `accessToken` / `refreshToken` / 用户密码；`/api/users` 与 `/api/socialAccounts` 列表接口同样脱敏。

---

## 七、AI 双通道（本地模板 ⇄ 真实大模型）

在「系统与管理 → AI 引擎」配置：

| 字段 | 说明 |
|---|---|
| `aiProvider` | `local`（默认，模板引擎） / `openai`（OpenAI 兼容接口） |
| `aiBaseUrl` | 如 `https://api.openai.com/v1`、DeepSeek / Moonshot / 智谱等兼容地址 |
| `aiModel` | 模型名 |
| `aiApiKey` | 密钥（前端显示 `******`，留空则不修改） |

规则：**配了密钥就走真实模型；没配、超时（20s）或报错，自动回落本地模板，业务不中断**。每个生成结果带 `source: 'ai' | 'local'`，如实反映来源。

已接入真实模型的动作：`generateScript`（话术）、`rewriteScript`（改写）、`generateCopy`（文案）、`generatePortrait`（企业画像）、`generateOpinion` / `regenerateOpinion`（舆情）、`generateMaterialCopy`（素材文案）、`generateHotArticle`（爆文复刻）。

**算力计费**：这些动作按次扣算力（2–10 不等），余额不足直接拦截并提示充值。余额由 `ledgers` 流水汇总，不单独存字段，避免对不上账。新租户送 1000 算力。

> ⚠️ 仍是本地模拟的部分：声音克隆、数字人/视频合成、抖音/快手/小红书发布与获客、查收录、智能剪辑。它们有完整状态流转和任务记录，但不产生真实外部副作用。销售话术不要承诺这些能力「真发」。

---

## 八、第三方对接

| 能力 | 状态 |
|---|---|
| 抖音 OAuth | ✅ 官方接口；需自备 ClientKey/Secret；`douyinMock` 演示模式可跑通链路 |
| 高德地图 POI | ✅ 填 `mapConfig.amapKey` 走真实接口，否则回退演示数据 |
| AI 文案类 | ✅ 双通道（见第七节） |
| 声音克隆 / 数字人 / 视频合成 | ⚠️ 模拟 |
| 平台发布与获客 | ⚠️ 模拟 |
| 支付充值 | ⚠️ 只记账，无支付网关 |

抖音接口：`open.douyin.com/platform/oauth/connect`（授权）、`/oauth/access_token/`（换票）、`/oauth/userinfo/`（用户信息）、`/oauth/refresh_token/`（刷新）。`state` 10 分钟有效、校验后立即删除。

---

## 九、后端 API

响应统一 `{ code, msg, data }`，失败 `code` 为 400/401/402/403/404/405/429/500，`msg` 可直接展示。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | **公开**健康检查（版本、租户数、记录数、是否启用反代密钥），供反代/监控探活 |
| POST | `/api/login` / `/api/register` | 登录 / 自助开通 |
| POST | `/api/logout` · GET `/api/me` | 退出 / 当前上下文（租户、角色、额度、AI 状态） |
| GET | `/api/bootstrap` | 当前租户全量数据（脱敏）+ `__ctx` |
| POST | `/api/saveSettings` | 更新本租户配置 |
| GET/POST | `/api/ai/config` · POST `/api/ai/test` | AI 配置与连通性测试 |
| GET/POST | `/api/douyin/config` | 抖音凭证 |
| GET | `/api/douyin/auth-url` · `/api/douyin/callback` | 授权与回跳 |
| POST | `/api/douyin/refresh` · `/api/douyin/demo` | 刷新 / 演示账号 |
| GET | `/api/platform/overview` | 平台统计 + 租户列表 + 最近审计 |
| POST | `/api/platform/tenants` | 开通企业 |
| PATCH/DELETE | `/api/platform/tenants/:id` | 调整 / 删除 |
| POST | `/api/platform/tenants/:id/reset-admin` · `/enter` | 重置密码 / 进入查看 |
| GET | `/api/audit` | 审计（平台看全部，企业看自己） |
| POST | `/api/action/:name` | **40 个有效业务动作统一入口**（另有 32 个 GEO/矩阵动作已下线，调用返回 404） |
| GET | `/api/platform-caps` | 13 个直播平台的能力表（前端可据此置灰开关） |
| GET | `/api/live-config?platform=抖音` | 单平台运行配置（含迁移口径与 `enforced`） |
| POST | `/api/change-password` | 修改本人密码（强制改密期间唯一放行的写接口） |
| GET | `/api/security/policy` | 口令与会话策略（前端据此显示位数要求） |
| GET | `/api/billing/statement?from=&to=` | 对账单 JSON（按场次/日/任务/平台/流水/卡密） |
| GET | `/api/billing/export.csv?from=&to=` | 导出 CSV（带 BOM，Excel 可直接打开），仅管理员 |
| GET | `/api/ops/status` · `/api/ops/cert` | 上线体检（证书、加密、初始口令、备份、反代） |
| GET/POST/PUT/DELETE | `/api/:coll[/:id]` | 通用 CRUD，自动限定当前租户；写入走合并层 |

`/api/:coll` 是按集合名反射的：只要该租户的 `DB[coll]` 是数组就自动可用，不用写路由。
`PUT` 返回 `changed` / `ignored`；`POST` 会忽略外部提交的 `id` / `createdAt`。

新增的 5 个直播话术/合规动作（详见第十六节）：`generateScriptPro`、`auditScriptText`、`filterBarrage`、`suggestReply`、`privateAiTemplate`。原 `generateScript` / `rewriteScript` / `sendLiveChat` / `testAutoReply` 也已接入合规自检与七层过滤。
第十七节新增 `platformCaps`、重写 `saveLiveConfig`（平台选择 + 能力收敛）。
第十八节新增 `auditKeywordRules`（规则体检）、`simulateBarrageBurst`（弹幕连发合并演示），
并给 `sendLiveChat` 增加 `merge` / `mergeWindowMs` / `mergeMaxItems` / `platform` 参数。
第十九节新增 10 个播控动作：`saveLiveTask`、`taskState`、`startLiveTask`、`pauseLiveTask`、
`resumeLiveTask`、`stopLiveTask`、`gotoSegment`、`previewTellTime`、`generateCardKeys`、`redeemCard`。

**下线模块清单**在 `server.js` 顶部的 `OFFLINE_COLLS` / `OFFLINE_ACTIONS`：
通用 CRUD、动作分发、bootstrap 下发三处都做拦截，历史数据保留但不可见、不可改。

---

## 十、如何升级

### 10.1 加一个业务模块

改 `public/js/app.js` 的 `MODULES` 数组，加一条对象（导航、列表、搜索、表单、CRUD 全部自动生成）：

```js
{
  id: 'myModule', name: '我的模块', group: 'GEO增长', coll: 'myCollection',
  desc: '一句话说明',
  cols:   [F('title','标题'), F('status','状态')],
  fields: [F('title','标题'), F('status','状态','select',['启用','停用'])],
  actions:    [{ label:'批量导入', action:'myAction', fields:[F('text','内容','textarea',[],true)] }],
  rowActions: [{ label:'执行', action:'myRowAction', params:{ id:'id' } }]
}
```

`F(key, label, type, options, fullWidth)`；`type` 支持 `text` / `number` / `date` / `password` / `textarea` / `select`。

**必须在 `server.js` 的 `seed()` 里加同名集合**，否则启动后该集合不存在，接口返回 404：

```js
myCollection: [],
```

`platformOnly: true` 的模块只有平台超管可见。

### 10.2 加一个业务动作

在 `server.js` 的 `handleAction` 的 `switch` 里加 `case`。`p` 是入参，`DB` 自动指向当前租户：

```js
case 'myAction': {
  charge('算力', 3, '我的动作');            // 需要计费才加
  const item = { id: uid(), title: p.title || '默认', createdAt: now() };
  DB.myCollection.unshift(item);
  logTask('我的模块', 'myAction', item.title);
  saveDB();                                 // 必须调，否则不落盘
  return { item };
}
```

异步动作（模拟耗时）还**必须**加进 `recoverPending()`，否则服务重启后永远卡在「执行中」：

```js
// 动作里
const item = { id: uid(), status: '执行中', ... };
DB.myCollection.unshift(item); saveDB();
setTimeout(() => { item.status = '已完成'; saveDB(); }, 3000);

// recoverPending() 里补一条（它已经按租户遍历了）
(DB.myCollection || []).forEach(x => { if (x.status === '执行中') x.status = '已完成'; });
```

> `setTimeout` 回调会继承创建时的 `AsyncLocalStorage` 上下文，所以仍写回正确的租户——这是 ALS 的天然好处，不要改成全局任务队列。

### 10.3 标准升级流程

```bash
# 1. 在线备份（不用停服，WAL 里的数据也会进快照）
node scripts/backup.js
#    或系统每天已在自动跑，直接看 node scripts/backup.js --list

# 2. 停服务，改代码

# 3. 语法检查
node --check server.js
node --check lib/store.js
node --check lib/ai.js
node --check public/js/app.js

# 4. 起服务，看启动日志（租户数、记录数是否正常）

# 5. 冒烟：登录 → bootstrap → 改动的模块 → 新建/编辑/删除 → 刷新确认数据还在
```

**新增集合的坑**：`seed()` 用于生成新租户的初始数据模板。老租户的数据在 SQLite 里，不会自动补新集合；需要为已有租户补集合时，写个一次性脚本遍历 `listTenants()`，用 `store.writeColl(tenantId, 'myCollection', [])` 补齐，或让代码用 `DB.myCollection || (DB.myCollection = [])` 兼容。

### 10.4 改版本号

`server.js` → `seed().meta.version`；`app.js` → 系统管理页「版本 x.x.x」；本文件顶部。

---

## 十一、HTTPS 反向代理（上线必配）

后端默认只监听 `127.0.0.1:8787` 的**明文 HTTP**，公网流量必须经反代转成 HTTPS：密码和 token 不能明文传，抖音/微信的 OAuth 回调也强制要求 HTTPS。

### 11.1 两套方案，二选一

| | A. 内置 Node 反代（默认） | B. Nginx（生产推荐） |
|---|---|---|
| 启动 | `node scripts/start-all.js` | `node server.js` + Nginx |
| 依赖 | 只需 Node，零第三方依赖 | 需装 Nginx |
| 适合 | 单机、内网、快速上线 | 多站点、已有 Nginx、需要成熟生态 |
| 配置 | 环境变量 | `deploy/nginx/omnigrowth.conf` |

> 两者不要同时监听 443。用 Nginx 时给后端设 `PROXY_SECRET` / `TRUST_PROXY=1`，并把 Nginx 里的 `X-Proxy-Secret` 改成同一个值。

### 11.2 方案 A：一键启动

```bash
node scripts/start-all.js                 # Windows：双击 start-https.bat
# 本机测试端口被占用时：
HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/start-all.js
```

它会依次：读/生成 `data/.proxy-secret` → 检查证书（没有就自签一张）→ 以 `HOST=127.0.0.1` 起后端 → 轮询 `/api/health` → 起 HTTPS 反代。任一进程退出会一起退出，Ctrl+C 全停。

反代做的事：

| 能力 | 说明 |
|---|---|
| TLS 终止 | TLS 1.2 / 1.3，443 监听；80 端口 301 跳 HTTPS |
| 安全响应头 | HSTS(1年)、nosniff、SAMEORIGIN、Referrer-Policy、Permissions-Policy |
| 真实 IP | 注入 `X-Forwarded-For / Proto / Host / Port`、`X-Real-IP`；后端**只有** `TRUST_PROXY=1` 且来源是本机才采信，防止伪造 |
| 防绕过 | 注入 `X-Proxy-Secret`，后端校验；直连 8787 调业务接口返回 403 |
| 证书续期 | `/.well-known/acme-challenge/` 在 80 端口放行；证书文件变更后 10 分钟内自动热重载 |
| 其他 | WebSocket/Upgrade 透传、8 MB 请求体上限、60s 上游超时、JSONL 访问日志 |

验证：

```bash
curl -k https://127.0.0.1:8443/__proxy/health   # 反代自身 / 证书到期时间
curl -k https://127.0.0.1:8443/api/health       # 后端（proxySecret: true）
curl -I http://127.0.0.1:8080/                  # 301 → https
```

### 11.3 证书

```bash
# 内网/测试：自签（浏览器会提示不安全，点继续即可）
node scripts/gen-dev-cert.js --domains localhost,127.0.0.1,192.168.0.108

# 正式：Let's Encrypt
sudo certbot certonly --webroot -w /var/www/certbot -d app.example.com
sudo cp /etc/letsencrypt/live/app.example.com/fullchain.pem deploy/cert/
sudo cp /etc/letsencrypt/live/app.example.com/privkey.pem  deploy/cert/
```

证书放在 `deploy/cert/`：完整链 `fullchain.pem` + 私钥 `privkey.pem`（不要带口令），权限 `chmod 600`。云厂商下载的 Nginx 证书改名放进去也一样。替换文件后反代自动热重载，Nginx 则 `systemctl reload nginx`。详见 `deploy/cert/README.md`。

**上线别忘了改抖音回调**：系统设置 → 抖音配置，把回调地址写成 `https://你的域名/api/douyin/callback`，同时在抖音开放平台把该 URL 加入授权回调白名单。

### 11.4 方案 B：Nginx

```bash
sudo cp deploy/nginx/omnigrowth.conf /etc/nginx/conf.d/omnigrowth.conf
sudo sed -i 's/app.your-domain.com/app.example.com/g' /etc/nginx/conf.d/omnigrowth.conf
# 把配置里的 CHANGE_ME_PROXY_SECRET 换成 data/.proxy-secret 的内容
sudo nginx -t && sudo systemctl reload nginx

# 后端（另开一个终端 / systemd 服务）
HOST=127.0.0.1 PROXY_SECRET=<同一密钥> TRUST_PROXY=1 node server.js
```

### 11.5 相关环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | 后端监听；`0.0.0.0` 为局域网直连（不加密，谨慎） |
| `PORT` | `8787` | 后端端口 |
| `PROXY_SECRET` | 空 | 设置后后端只接受带同名 `X-Proxy-Secret` 的请求；`/api/health` 例外 |
| `TRUST_PROXY` | 关 | `1` 时才采信来自本机的 `X-Forwarded-For` |
| `HTTPS_PORT` / `HTTP_PORT` | `443` / `80` | 反代端口；`HTTP_PORT=0` 可关掉跳转服务 |
| `HTTPS_CERT` / `HTTPS_KEY` | `deploy/cert/*` | 自定义证书路径 |
| `UPSTREAM` | `http://127.0.0.1:8787` | 后端地址 |
| `PROXY_ACCESS_LOG` | 空 | 设路径后写 JSONL 访问日志，默认只在控制台打印 4xx/5xx |
| `PROXY_LOG_ALL` | 关 | `1` 记录全部请求 |
| `HSTS_MAX_AGE` | `31536000` | 设 `0` 关闭 HSTS（用自签证书做内网测试时可关） |

---

## 十二、自动备份与审计归档

### 12.1 默认行为

服务启动时自动拉起备份调度：**每天 03:00**（本地时间）跑一次，不用停服。用的是 `node:sqlite` 在线备份 API，WAL 里已提交的数据也会进快照，因此不会出现「拷了 .db 却少了 wal」的坑。备份在**独立子进程**执行，失败不影响业务。

```
node scripts/backup.js --list              # 看已有备份
node scripts/backup.js                     # 立刻再备份一次
node scripts/backup.js --verify <文件>      # 校验能不能还原
```

一次备份产出：

| 文件 | 内容 |
|---|---|
| `backups/omnigrowth-YYYYMMDD-HHmmss.db.gz` | gzip 压缩的一致性快照（加密时后缀多 `.enc`） |
| `*.db.gz.sha256` | SHA-256 校验文件 |
| `backups/manifest.jsonl` | 每次备份的结果（成功/失败、行数、耗时） |
| `backups/audit/audit-YYYY-MM.jsonl` | 审计日志按月追加归档（`_state.json` 记录游标，不重复导） |
| `data/logs/backup.log` | 调度日志（超 2 MB 自动轮转成 `.1`） |

### 12.2 保留与清理

| 参数 | 默认 | 含义 |
|---|---|---|
| `--keep-days` / `BACKUP_KEEP_DAYS` | 30 | 保留 30 天内的备份 |
| `--keep-count` / `BACKUP_KEEP_COUNT` | 60 | 最多保留 60 份 |
| `--dir` / `BACKUP_DIR` | `./backups` | **建议指到另一块盘 / NAS / 网络盘** |
| `BACKUP_TIME` | `03:00` | 每天执行时间 |
| `BACKUP_ENABLED=0` | — | 关闭内置调度 |
| `BACKUP_ON_START=1` | 关 | 启动 60 秒后先备份一次 |

清理时会无条件保留最近 3 份，避免把所有备份删光。

### 12.3 加密（强烈建议）

备份里有密码哈希、会话 token、AI 密钥、抖音令牌和客户手机号，等于一份全量数据副本：

```bash
BACKUP_PASSPHRASE='一个至少8位的口令' node scripts/backup.js --encrypt
BACKUP_PASSPHRASE='...' node scripts/backup.js --verify backups/xxx.db.gz.enc
```

AES-256-GCM + scrypt 派生密钥，口令丢失**无法还原**。口令只放环境变量或密钥管理，不要写进备份目录。备份目录权限设 700/600。

### 12.4 审计归档与清理

默认每月一个 `audit-YYYY-MM.jsonl`，只追加新行（游标在 `_state.json`）。想让 `audit` 表不无限增长：

```bash
node scripts/backup.js --prune-audit-days 180    # 归档成功后，删 180 天前的表内记录
BACKUP_PRUNE_AUDIT_DAYS=180 ...                 # 每日调度同理
```

只删「已成功归档」的行，默认 `0` 即**不删**任何审计记录。

### 12.5 还原（务必先停服）

```bash
# 1. 停掉 server.js / start-all.js（Windows 上文件被占用会还原失败）
node scripts/backup.js --verify backups/xxx.db.gz      # 先校验
node scripts/backup.js --restore backups/xxx.db.gz --force
#    加密备份加 --passphrase xxx 或 BACKUP_PASSPHRASE

# 2. 启动，冒烟：登录 → bootstrap → 抽查几个模块
node server.js
```

还原会先把当前库另存为 `data/omnigrowth.db.pre-restore-<时间戳>`，再原子替换，并自动清掉旧的 `-wal` / `-shm`。**建议每季度做一次还原演练**，没演练过的备份不算备份。

### 12.6 换用系统级定时（可选）

内置调度已够用。若想让「服务没开也备份」，二选一避免重复：

```powershell
# Windows 计划任务
powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1 -Time "02:30" -BackupDir "D:\omnigrowth-backups"
# 启动服务时设 BACKUP_ENABLED=0
```

```bash
# Linux /etc/cron.d/omnigrowth-backup（服务启动时同样设 BACKUP_ENABLED=0）
0 3 * * * root cd /opt/omnigrowth && /usr/bin/node scripts/backup.js --quiet >> data/logs/backup-cron.log 2>&1
```

异地副本：`BACKUP_DIR` 直接指到挂载的网络盘；或备份后用 `rclone` / `scp` 把 `backups/` 同步到另一台机器。

---

## 十三、部署到正式环境前必须补的清单

v2.2 已补上「口令 / 加密 / 证书 / 对账」四条上线硬门槛，但**仍不能直接上线收费**：

- [x] **HTTPS 反向代理**：内置 Node 反代 + Nginx 配置 + 自签/正式证书工具（见第十一节）
- [x] **自动备份**：在线一致性快照、校验、保留策略、还原（见第十二节）
- [x] **审计日志归档**：按月增量归档，可选清理
- [x] **直播内容合规护栏**：七层弹幕过滤、六类风险词自检、人工确认口径（见第十六节）
- [x] **强制改掉默认密码**：初始口令登录后只放行改密接口（`4031`），口令强度校验、账号级锁定、会话双重过期（见 20.1）
- [x] **敏感字段落盘加密**：抖音 ClientSecret / 令牌 / AI API Key 用 AES-256-GCM 加密后落库，密钥来自环境变量或 `data/secret.key`（见 20.2）
- [x] **关播对账报表**：按场次/日/任务汇总时长与流水，CSV 导出，异常场次提示（见 20.4）
- [x] **证书体检与续期**：自签/到期/SAN 不匹配/私钥不配套检查，启动日志与 `/api/ops/status` 一屏可见，`check-cert.js --renew`（见 20.3）
- [ ] **换成正式 CA 证书**：自签证书只能内网用，浏览器和抖音回调都不认（体检会标红，这一步是"人去申请证书"，不能靠代码自动完成）
- [ ] **密钥与数据库分开存放**：当前 `data/secret.key` 与 `data/omnigrowth.db` 同目录，生产应改用 `OMNI_SECRET_KEY` 环境变量注入或 KMS（见 20.2 边界）
- [ ] **备份异地副本 + 定期还原演练**：默认备份在本机，机器故障会一起丢
- [ ] **真实支付网关**：卡密兑换、时长扣费目前只写本地流水，没有接支付与对账（见第十九节）
- [ ] **接入真实大模型**，或把销售话术改成「智能模板辅助生成」，避免承诺 AI 效果
- [ ] **播控定时器多实例隔离**：当前单进程推进，多副本部署需按任务加锁（见 19.8）
- [ ] **隐私合规**：注册时勾选用户协议/隐私政策（数据已有 `agreements` 集合，但注册流程未强制同意）
- [ ] **压测**：单进程 + 全租户快照写入，量大后要按脏集合增量写、给 `docs` 加更细的索引

---

## 十四、常见问题

**端口被占用 / 页面还是旧版**
Windows 上 `127.0.0.1:8787` 和 `0.0.0.0:8787` 可能被两个进程分别占用，本机请求会命中先绑 `127.0.0.1` 的旧进程，症状是「新接口全 404」。
```powershell
Get-NetTCPConnection -LocalPort 8787 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```
全部停掉后重新 `node server.js`。

**登录一直报「登录已失效」**
token 超过 30 天未活动，或数据库被换掉。重新登录即可（会话现在持久化，普通重启不会掉线）。

**忘记平台超管密码**
停服务，用 `node:sqlite` 直接改 `platform` 租户的 `users` 文档：
```js
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('data/omnigrowth.db');
// 找到 platform/users 那行，把 password 改成明文 "123456"，重启后会被自动哈希
```

**数据乱了想回出厂**
企业端：系统管理 → 重置演示数据（只影响本租户，保留本企业账号）。
平台端：租户管理 → 删除该租户后重新开通。整库回退用第十二节的备份文件（`node scripts/backup.js --restore <文件> --force`，先停服）。

**HTTPS 起不来 / 443、80 被占用**
Windows 上 80/443 常被 IIS、Skype、VMware 占用，且绑定 1024 以下端口通常需要管理员。先换端口验证：
`HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/start-all.js`，正式上线再释放 443 并以管理员运行。
Linux 上 `sudo ss -lntp | grep -E ':80|:443'` 查占用进程。

**浏览器提示「您的连接不是私密连接」**
自签证书的正常现象，内网测试点「高级 → 继续」即可；正式环境必须换成 Let's Encrypt 或云厂商证书（第十一节）。

**直连 `http://127.0.0.1:8787/api/login` 返回 403**
这是**故意的**：一键启动会生成 `data/.proxy-secret`，后端只接受反代转发的请求，防止有人绕过 HTTPS 直接打内网端口。`/api/health` 是例外，供监控探活。开发时想直连调试就单独 `node server.js`（不带 `PROXY_SECRET`）。

**看到「请通过 HTTPS 入口访问」的卡片**
走错入口了。v2.3.1 起浏览器直接访问会得到一张带按钮的跳转页（API 调用仍返回 `{code:403, entry:"https://..."}`），点按钮即可进 `https://127.0.0.1:8443`。正确入口永远是 HTTPS 那个端口。

**忘记 admin 口令 / 进不去控制台**
先停服务，再 `node scripts/reset-password.js admin 'Xs@2026live01'`，重启后用新口令登录。这是唯一不依赖后台的兜底通道，详见 **1.3**。

**还原时报「数据库文件被占用」**
先停掉 `server.js` / `start-all.js`，Windows 上还要确认没有残留 node 进程占着 `omnigrowth.db`。还原前脚本会把当前库另存为 `.pre-restore-<时间戳>`，不用担心改错回不去。

**加密备份忘了口令**
无法找回，只能换未加密的备份。口令请放密码管理器，不要和备份放在同一个目录。

**任务卡在「执行中」**
检查动作是否加进了 `recoverPending()`；重启服务也会触发一次全租户补偿。

**微官网手工改的内容丢了**
`public/site/index.html` 是「发布站点」动作的生成物，每次发布整份覆盖——而且它是**全局文件**，多租户下会互相覆盖。正式 SaaS 必须改成按租户生成到不同路径（当前版本的已知限制）。

---

## 十五、已知限制

1. **单进程**：不支持多实例，`node:sqlite` 虽开了 WAL，但多进程写同一库仍需额外协调。
2. **全量快照写入**：每次 `saveDB()` 重写当前租户全部集合，单租户上万行后会变慢。
3. **全量 bootstrap**：每次返回整个租户数据，无分页。
4. **播控定时器单进程**：`lib/live-ticker.js` 每 5 秒推进一次，多副本会重复推进，需要按任务加锁（见 19.8）。
5. **AI / 声音 / 发布为模拟或双通道**：除抖音授权、高德 POI、AI 文案外不产生真实外部副作用。
6. **无支付、无消息通知（短信/邮件网关）**：卡密兑换与时长计费是本地账本。自动备份 / 审计归档已在第十二节补齐。
7. **审计不记录字段级 diff**，只记录操作名与入参摘要。
8. **备份为全库快照**：库超过几百 MB 后 gzip 会吃内存，届时要改流式压缩。GEO/矩阵历史数据虽已下线，仍占存量租户的库空间。
9. **单机反代**：内置 HTTPS 反代是单进程，没有多实例负载均衡；流量大后换 Nginx / 云负载均衡，后端再横向扩展。
10. **弹幕仍为模拟数据**：`liveChats` 是人工录入/模拟记录，未接真实直播间消息；接真实弹幕须走官方互动插件资质，见 `docs/对标智讯语音-借鉴清单.md` §5。
11. **音频出声**：v2.3 已接 TTS 适配层与浏览器本地朗读（见第二十一节）。配 `ttsProvider + ttsApiKey` 即由服务端合成真实音频；未配置时自动降级为纯文本朗读，播控链路不中断。音色克隆仍是本地记录，未接克隆服务。

---

## 十六、直播话术与合规助手（借鉴「智讯语音」）

对标 `E:/直播语音/` 下的「智讯语音」项目后补上的一组能力。完整对比、优先级与「明确不借鉴」的理由见 **`docs/对标智讯语音-借鉴清单.md`**。核心实现在 `lib/live-assist.js`（纯函数，零第三方依赖），行业模板在 `lib/templates/private-ai.json`。

### 16.1 补了什么

| 原来 | 现在 |
|---|---|
| 话术是「一次生成 400 字一段」 | 4 场景 × 4 平台 × 1-5 版本 × 7 段结构化话术，语义分段、变量替换、三种改写模式，本地生成不耗算力 |
| 弹幕自动回复是裸 `includes` 关键词 | 七层过滤（空 / 自回显 / 无意义 / 联系方式 / 关键词 / 刷屏 / 负面 / 违规）+ NFKC 同形字还原（`加Ⅴ`、`徽信`、`vx` 都能识别） |
| 命中风险内容照样自动回复 | 风险内容一律不自动回复，返回安全兜底话术；同一观众 5 秒内只回一次 |
| 无话术合规检查 | 六类风险词分 hard/soft：`generateScript` / `rewriteScript` 自动生成后自检并提示 |
| 只有欢迎语 | 进场 / 关注 / 点赞 / 礼物 / 评论承接 5 类接待话术，确定性多分支模板 |
| 无引导口径 | 私域引流 8 块循环口播 + 开播自检 8 条 + 免责三句 |

### 16.2 新动作

| 动作 | 说明 |
|---|---|
| `generateScriptPro` | 结构化多版本话术，结果写回 `scripts` 集合，可直接当提词器 |
| `auditScriptText` | 粘贴话术或按 ID 自检，输出硬红线/施压类命中明细与上下文 |
| `filterBarrage` | 一行一条批量检测弹幕，输出拦截层与规范化结果 |
| `suggestReply` | FAQ 优先 → 7 类意图 → 安全兜底；支持接待事件与自定义问答 |
| `privateAiTemplate` | 载入私域引流 8 块样板（目标 / 自检 / 免责随 `notice` 返回） |

前端：「智能话术 · 开播」页 6 个动作按钮，「弹幕互动记录」页 3 个；动作结果弹窗支持 `notice` 提示块。

### 16.3 合规边界（对外口径照此写）

- 系统**只生成建议文本**，不自动向任何平台发送消息、不自动播报。
- 未接真实弹幕数据源；`liveChats` 是人工录入与模拟记录。
- 未来若接官方互动数据，仍须遵守：只绑客户自己的直播间、消息不落库不画像、不伪装客户端、不依赖第三方签名服务、宣传口径不写「无人值守 / 自动抓弹幕」。

### 16.4 P2 清单（已补两项，见第十八节）

已补：关键词规则优先级/正则/同规则最小间隔、AI 回复合并窗口。
仍未搬：场次模板（建议做租户级而非 localStorage）、开播自检可勾选卡片、AI 状态五档 + 零消耗探测、
批量建议队列（`live.suggestBatch()` 已就绪）、渠道码下载归因。**私有 WSS / 签名引擎 / protobuf 链路明确不做**。

---

## 十七、配置写入防丢字段与平台能力（借鉴「直播配置中心」）

对标 `https://ailiving.ymhss.cn/webconfig/` 后落地的一组**工程规范**。完整对比、四条真实事故、
能力表与实测结果见 **`docs/配置写入防丢字段与平台能力.md`**。
**只搬规范，不搬它的无人值守自动发言 / 自动感谢 / 自动弹窗**（平台风控红线）。

### 17.1 写入三条不变量

所有 `PUT` / `POST` / `saveSettings` / AI 与抖音配置写入统一走 `lib/record-merge.js`：

1. **未知键保留** —— 以库里原对象为底，只覆盖认识的键；更新版客户端写入的新字段不会被保存冲掉。
2. **按 `lib/schema.js` 归一类型** —— 字符串 `"false"` 不再当真值，`"30"` 不再参与字符串拼接；
   归一失败就跳过并回报 `ignored`，不猜。
3. **嵌套对象递归合并，数组整体替换**；空串对布尔/数字/数组/对象视为"没填"，不冲掉旧值；
   密钥字段空串 = 不修改；`id` / `createdAt` / `tenantId` / `password` 外部提交一律忽略。

审计日志只记「改动 / 归一 / 忽略了哪些键」，不记值，避免密钥进日志。

> 新增字段时：如果前端提交字符串而业务当布尔/数字用，记得加到 `schema.js` 对应集合的 `fields` 里。
> `autoReplies.enabled` 故意保留为 `string`（业务用 `=== '启用'` 判断），别"顺手规范化"。

### 17.2 13 个平台的能力兜底

`lib/platform-caps.js`：拼多多关闭公屏文字回复与自动发言；抖音普通直播 / 视频号 / 快手普通直播 / B站
关闭商品弹窗；互动采集只有抖音系。保存时强制关掉不支持项，并返回 `enforced` + `notice` 说明原因。

能力还接进了回复链路：`testAutoReply` / `sendLiveChat` 传 `platform=拼多多达人` 时，
只返回语音播报稿、不写公屏「自动回复」记录。

`configVersion` 迁移标记：老配置按能力表解释（显示 == 生效），每次保存恒写标记（之后尊重用户意图）。
这条对应对方「改了没生效 / 被自动调回去」的事故。

### 17.3 界面与回归测试

「智能话术 · 开播」页的「直播参数设置」新增平台选择 + 6 个能力开关，
旁边有「查看平台能力表」按钮；结果弹窗会显示自动关闭了哪些能力。

```bash
node --test tests/merge-caps.test.js     # 26 个用例，全绿
```

### 17.4 边界

`handleAction()` 内部不少动作仍直接 `Object.assign` 到记录上，**没有走合并层**；
本次覆盖的是通用 CRUD、settings 与 `saveLiveConfig`。后续动作若涉及嵌套配置，要逐个接进 `mergeWrite()`。
能力表是静态维护的，平台开放能力变化要改 `PLATFORMS` 并重跑测试。

---

## 十八、弹幕模块 P2：关键词规则与合并窗口

完整说明见 **`docs/弹幕模块P2-关键词规则与合并窗口.md`**。

### 18.1 关键词规则（`lib/keyword-rules.js`）

`autoReplies` 新增 `matchType`（包含/精确/前缀/正则）、`priority`（越大越优先）、
`minIntervalSeconds`（同规则最小间隔，按租户+房间隔离）。

命中顺序：优先级降序 → 特异性（精确 > 前缀 > 正则 > 包含）→ 创建顺序。
冷却中的规则会跳过并继续看下一条命中的规则，不会堵死链路。
正则做 try/catch + 长度上限 + 嵌套量词拦截，**写错只让这条规则失效**，接口不会 500。

新增 `auditKeywordRules` 动作做规则体检（无效正则 / 重复 / 无回复 / 同优先级）。
「私信自动回复」页表格加了三列，新增「编辑」「规则自检」按钮。

### 18.2 回复合并窗口（`lib/reply-merger.js`）

窗口内（默认 3000ms、最多 3 条）的弹幕合成**一次回复**：第一个入队的是 leader 负责写，
其余 follower 只返回"已并入"；重复文本去重；按 `租户|房间` 隔离。
开关 `settings.aiReplyMergeEnabled`（默认关）、`aiReplyMergeWindowMs`、`aiReplyMergeMaxItems`。

合并模式是**逐条试匹配再挑最优规则**，不是把多条拼成一段再匹配 —— 后者会让 `^...$`
这类锚定正则和「精确」永远失效。用 `dryRun` 保证只有最终选中的规则才消耗冷却。

### 18.3 统一链路与界面

`sendLiveChat` 与新增的 `simulateBarrageBurst` 共用 `ingestChat()`：
七层过滤 → 合并窗口 → 关键词规则 → 平台能力 → 观众级 5 秒闸门 → 写 1 条自动回复
（带 `ruleId` / `ruleKeyword` / `mergedFrom`）。

「弹幕互动记录」页的「发送互动消息」加合并参数，新增「模拟弹幕连发（合并回复）」按钮。

```bash
node --test tests/keyword-rules.test.js    # 17 个用例
node --test tests/merge-caps.test.js       # 26 个用例
```

实测：4 条弹幕 811ms 内合并成 1 条回复（`mergedFrom=4`）；优先级 9 冷却 30 秒后回落到 P1；
锚定正则在合并模式下正常命中；同观众冷却提示不再误报「无匹配规则」。

**边界**：合并状态在进程内，重启会丢未完成的窗口（多实例需换共享缓冲）；
leader 的 HTTP 响应最多延迟一个窗口时长；合并只挑一条最优规则的回复文本，不是多段回复拼接。

---

## 十九、直播语音中控（v2.1 产品线裁剪与播控深度）

### 19.1 为什么砍掉 GEO

对 `https://xmtlive.canzan.com/app/` 的静态 bundle 逆向得到 69 个路由、226 个接口；
按后端一级模块分组是：`/biz/geo/*` **107 个**、`/biz/ail/*` **36 个**、`/biz/douyin/*` 16 个、
`/biz/mat/*` 7 个，其余为系统/账务。GEO 那 107 个接口是完整闭环：
`article`（内容）→ `subject`（专题 + AI 生成问题）→ `publish/task`（分发）→
`checktask`（收录检测）→ `statistics/included/scale`（收录率）。

但用户给的手机 APP `com.zhuoxu.ailive`（`直播_xiaomotui_release_v6.1.6`）拆包后，
中文文案 609 条里**没有一个 GEO / 矩阵 / 收录字样**，全是抖音/快手/视频号/淘宝/拼多多、
带货/团购/普通直播、主播/助播、报时、插话、方言外语、音色克隆、算力、兑换、直播位。
dex 里 33 次 "GEO" 全是高德 `GEOFENCE` 地理围栏，与生成式引擎优化无关。

结论：**GEO 原本就有，但属于同一后台的另一条产品线，不是直播语音的必需品**。
本版本按 APP 定位只做直播语音。

### 19.2 裁剪方式（数据不删）

`server.js` 顶部两个集合：

```js
const OFFLINE_COLLS = new Set([...]);     // 30 个已下线集合
const OFFLINE_ACTIONS = new Set([...]);   // 32 个已下线动作
```

三处拦截：通用 CRUD（`404`）、业务动作分发（`404`）、`bootstrap` 下发（不下发）。
`seed()` 里直接删掉这些键，所以新租户彻底干净；存量租户启动时
`ensureLiveCollections()` 只补建 `liveTasks` / `livePlayLogs` / `cardKeys` 三个新集合。
**历史 GEO 数据仍留在 SQLite 里，没有删除**，需要时可从备份还原查看。

前端 `MODULES` 从 51 个精简到 17 个企业端模块 + 2 个平台模块（共 19 个），分组为
`总览 / AI直播 / 系统 / 平台`；首页指标全部换成直播口径（直播位、直播中任务、
时长余额、音色、话术、播报记录）。

### 19.3 播控引擎 `lib/live-engine.js`（纯函数）

| 能力 | 实现 |
|---|---|
| 话术分段 | `splitScript()`：优先按 `【小标题】` 切，否则按句号每 3 句一块；含「循环/卖点」自动打 `loop` |
| 时间轴 | `buildTimeline()`：显式 `minutes` 优先，否则按 4 字/秒折算，最短 8 秒；记录 `loopFrom` 回绕点 |
| 状态机 | `start/pause/resume/stop/seek/next`，暂停期间不累计时长；已结束再开播清零 |
| 定时报时 | 完整 / 简洁 / 仅整点 / 每半点 / 自定义模板；`{period}{hour}{minute}{minuteCn}{hour12}{time}{online}`；夜间免打扰（默认 23:00–08:00）自动跳过 |
| 冷场插话 | `idleSeconds` 无互动触发、`maxPerHour` 上限、模板按种子确定性选取 |
| 音色轮换 | 非循环段用主播，循环段用助播；助播池最多 10 个，按 `rotateMinutes`（1–60）轮换 |

**关键防坑**：
- `start()` 会把 `lastTellAt` 对齐到当前报时边界，否则开播第一次 tick 会把上一个整点补报一遍。
- 报时预览与实际运行共用 `renderTellTime()`，避免「三十分分」这类预览/运行时不一致。
- `tick()` 返回新对象，不修改入参，便于测试和多租户推进。

### 19.4 服务端定时器 `lib/live-ticker.js`

每 **5 秒**（`LIVE_TICK_MS` 可调、`LIVE_TICKER=0` 关）用 `store.forEachTenant()` 进入每个租户上下文，
对「直播中」任务跑一次 `eng.tick()`，跨段 / 报时 / 插话各写一条 `livePlayLogs` 播报流水，
最多保留 2000 条。定时器不在请求链里，**必须靠 `forEachTenant` 显式建 ALS 上下文**，否则 DB 代理拿不到租户。

### 19.5 计费口径

- 开播前校验 `直播时长` 余额 > 0，为 0 直接拒绝并提示去兑换卡密。
- 关播按分钟结算：`max(1, round(已播毫秒/60000)) / 60` 小时，保留 2 位，写 `ledgers` 支出流水。
- 卡密 `generateCardKeys`（仅管理员）→ `redeemCard`：一次性核销，重复兑换返回 400，兑换入账到对应类型。
- **目前是本地模拟账本，没有接真实支付网关**；上线收费前必须替换。

### 19.6 界面

「播控台」一屏包含：任务选择、开播/暂停/恢复/关播/下一句/跳过、当前段进度条、
分段列表（点一段直接切）、当前音色、下次报时与报时预览、冷场插话状态、本场播报流水。
「新建任务」用 `【小标题】` 粘贴文案即可自动分段。

### 19.7 实测

```bash
node --test tests/live-engine.test.js     # 20 个用例全绿
```

端到端验证过：4 段话术自动分段并给「循环卖点」打标；开播后定时器自动推进段落、
写播报流水；整点报时只报一次；暂停 3 秒不计时；关播扣 0.02 小时；
生成 3 张卡密、兑换 1 张余额从 99.98 → 104.98、重复兑换被拒；
无头 Chrome 确认播控台渲染正常（截图 `shots/live-console.png`）。

### 19.8 边界

- 播控定时器是**单进程**的：多实例部署时同一任务会被多个进程推进，需要按任务加锁或只让 leader 跑。
- **音频**：v2.3 已支持 TTS 合成与浏览器朗读（见第二十一节）；未配 TTS key 时是浏览器本地朗读，不是服务端音频。不生成数字人、不代发消息。
- `voicePlan` 只有在助播池非空时才会出现助播轮换，没配助播时全程主播。
- 报时以服务器本地时区为准；跨时区客户需要按租户存时区。

---

## 二十、上线安全门槛与对账（v2.2）

这一节回答的问题是：**「功能齐了，能不能真的放出去给客户用？」** 之前缺的不是功能，
而是四条运维/安全底线：默认口令、密钥明文、证书过期、账目说不清。全部按「纯函数 +
服务端接入 + 前端一屏可见 + 回归测试」的方式补齐。

### 20.1 强制改密与登录加固（`lib/auth-policy.js`）

| 项 | 实现 |
|---|---|
| 口令强度 | 普通 ≥10 位 / 管理员 ≥12 位、至少三类字符；拦常见弱口令（含形近字 `P@ssw0rd`）、`常见词+数字`变体、键盘连键、连续字母数字、重复片段、包含账号名/品牌名 |
| 初始口令 | 种子账号与平台下发账号带 `pwdMustChange:true`；登录成功后后端只放行 `/api/me`、`/api/logout`、`/api/change-password`、`/api/action/changeOwnPassword`，其它一律返回 `4031`，前端自动切到「设置新密码」页 |
| 口令哈希 | `scrypt` + **每用户随机盐**（`scrypt$16384$salt$hash`）；老库里的固定盐哈希仍可验证，登录时自动升级 |
| 失败锁定 | IP 维度 5 分钟 10 次（429）；账号维度连续 8 次失败锁 15 分钟，成功即清零，锁定写审计 |
| 会话 | 闲置 30 天失效 **且** 签发满 180 天强制重新登录（防令牌被长期复用）；改密后吊销其它设备会话、停用账号立即踢下线 |
| 越权修复 | 旧 `changeOwnPassword` 在找不到 userId 时会退化成改 `DB.users[0]`（超管），现在只按当前上下文的 `userId` 定位 |

前端：`系统 → 安全与上线检查` 可修改本人密码；`用户与角色` 的重置密码不再允许弱口令，
重置后强制客户首登改密。

### 20.2 敏感字段落盘加密（`lib/secretbox.js`）

- **范围**：`settings.douyinClientSecret` / `aiApiKey` / `smtpPassword` / `webhookSecret`、
  `socialAccounts[].accessToken` / `refreshToken`。业务数据不加密，查询与索引不受影响。
- **格式**：`enc:v1:<iv>:<tag>:<ct>`（AES-256-GCM，IV 12 字节随机，同明文两次密文不同）。
- **密钥**：优先 `OMNI_SECRET_KEY`（64 位 hex / base64）；否则 `data/secret.key`
  （首次自动生成，权限 0600）。`lib/store.js` 通过可选 `codec` 在 `save()` / `writeColl()`
  前加密、`loadData()` 后解密，**业务代码读到的始终是明文**。
- **兼容**：老库里的明文值原样读出，下一次保存自动升级成密文，无需迁移脚本；
  密钥不对时返回空值并告警，**不会把整个租户的数据卡死**。
- **实测**：写入 `sk-PLAINTEXT-CANARY-*` 与 `SECRET-CANARY-*`，直接扫
  `data/omnigrowth.db` 二进制 —— 两个明文串 `not found`，`enc:v1:` `FOUND`；
  接口读回仍是 `******` 掩码且 `configured:true`。
- **边界**：密钥文件与数据库同目录时能读库的人通常也能读密钥。生产必须用环境变量/KMS
  注入，并且 **`data/secret.key` 要和数据库同等对待地备份**（丢了业务数据没事，
  已加密的密钥字段会解不开）。

### 20.3 证书体检与续期（`lib/certs.js` + `scripts/check-cert.js`）

`X509Certificate` 读取，回答四件事：自签（`issuer===subject` 或自身签名可验）、
剩余天数（30 天告警 / 7 天紧急 / 已过期）、SAN 是否覆盖实际域名（含通配符）、
私钥与证书是否配套。还会检查证书链是否只有一张（部分安卓/微信客户端会报链不完整）。

```bash
node scripts/check-cert.js                 # 人读报告，退出码 0/1/2
node scripts/check-cert.js --json          # 接监控
node scripts/check-cert.js --renew         # 剩余 <30 天自动续期（CERT_RENEW_CMD / certbot / acme.sh）
node scripts/check-cert.js --renew --force
```

续期成功后**不用重启**：`lib/https-proxy.js` 每 10 分钟检查证书文件 mtime，变化即热重载。
服务端 `/api/ops/status` 与启动日志都会打出体检结论；本机当前是自签证书，
体检结果标为「1 项未通过」，这一项只能由人去申请 CA 证书解决。

### 20.4 关播对账报表（`lib/billing.js`）

以前只有 `ledgers` 里一句「开播消耗（12 分钟）」，客户问「这一场为什么扣了 2 小时」
没法核。现在 `stopLiveTask` 落一条 `liveSessions` 场次记录（起止时间、计费毫秒、
分钟、小时、平台），报表统一按 `billable()` 口径折算 —— **与关播扣费是同一个函数**：

```
分钟 = max(1, round(ms/60000))；小时 = round(分钟/60, 2)
```

`buildStatement()` 输出：汇总、按日、按任务、按平台、流水收支净额、卡密发卡/核销、
异常项（0 分钟场、超 8 小时、进行中超 12 小时、任务已删但留有场次）；
`toCSV()` 输出带 BOM 的多段 CSV。接口 `/api/billing/statement` 与
`/api/billing/export.csv`（仅管理员）。前端 `系统 → 对账报表` 支持账期选择、7/30 天快捷、
CSV 下载。

**实测**：两场直播（35 秒 / 45 秒）→ 对账单 2 场 / 2 分钟 / 0.04 小时；
流水 `直播时长` 收入 5、支出 0.04、净额 4.96，与关播扣费完全一致。

### 20.5 测试与页面

```bash
node --test tests/*.test.js           # 98 个用例全绿：20 + 26 + 17 + 35
```

| 文件 | 用例 |
|---|---|
| `tests/live-engine.test.js` | 20（播控） |
| `tests/merge-caps.test.js` | 26（写入合并 + 平台能力） |
| `tests/keyword-rules.test.js` | 17（弹幕规则 + 合并窗口） |
| `tests/security.test.js` | 35（口令策略 + 字段加密 + 证书体检 + 对账口径） |

前端新增两个模块：`对账报表`、`安全与上线检查`（当时共 21 个模块；v2.3 再增「云播控」后为 22 个）。
无头 Chrome 截图确认两页渲染正常：`shots/v22-billing.png`、`shots/v22-security.png`。

### 20.6 仍未解决（不能假装做完了）

- 正式 CA 证书需要人去申请/签发，代码只能检查与续期，**无法自动把自签变成可信证书**。
- 密钥文件与数据库同机；生产需环境变量/KMS 注入。
- 对账是本地流水口径，没有真实支付网关与银行对账单。
- **真实 TTS 音频需自行配置供应商 key**（代码只做适配与降级）；不生成数字人、不代发消息；真实弹幕私有协议不做（合规红线）。
- 播控定时器仍是单进程，多实例需加锁。

---

## 二十一、云播控：WS 指令流与浏览器播放器（v2.3）

这一节回答的是：**「为什么之前的直播只有文字稿，现在能真的出声？」** 关键不在 TTS，
而在架构换成了同行那套 **「服务端决定播什么，客户端只是播放器」**。

### 21.1 架构换挡

```
audio-plan（决定下一条） → live-protocol（组帧） → /ws/live（下发）
        ↑                                            ↓
        └──── played / progress / bullet / error ────┘
                                              浏览器 / App / 桌面端
```

旧版 `live-engine.js` 是**按时间轴算「现在该念哪段」**，结果只进播报流水；
新版 `live-hub.js` 是**按事件驱动一条条下发真实播放指令**，播放器收到才播。
好处：换端成本为零（一个 audio 标签即可）、话术改写与算力都在服务端、
多开 = 多开任务而不是多开账号。

链路状态（`LINK`）与业务开播状态（`STATUS`）**刻意分开**：
`live-engine.js` 的「未开播/直播中/已暂停/已结束」描述的是这一场直播，
`live-hub.js` 的 `connecting/live/reconnecting/failed/paused/ended` 描述的是
**播放器到服务端的连接**。混在一起会让「断网」被误判成「关播」，也会破坏已有 20 个播控回归用例。

### 21.2 指令流协议（`lib/live-protocol.js`）

| 方向 | 数量 | 主要指令 |
|---|---|---|
| 服务端 → 播放器 | 14 | `hello` `play` `addAudio` `dengdanmu` `nextaudio` `pause` `resume` `closet` `sendbulletp` `upsuanli` `sendAudio` `whatstatus` `pong` `error` |
| 播放器 → 服务端 | 8 | `ready` `played` `progress` `error` `bullet` `log` `pull` `ping` |

- `played` 必须带 `seq`，服务端据此防重复推进（断线重连不会把同一条播两遍）；
- `shouldPush()` 低水位预推：播放器侧始终留 1 条缓冲，网络抖动不断音；
- `shouldWait()` 等待对齐：弹幕回复生成慢于当前剩余时长时，在段末最多等 8 秒；
  差太多就跳过这次回复，而不是硬插导致音频断裂；
- `backoffMs()` 断线退避 1s → 2s → 4s … 封顶 15s，成功归零。

### 21.3 零依赖 WebSocket（`lib/ws-server.js`）

手写 RFC 6455 子集：握手 `Sec-WebSocket-Accept`、客户端掩码解码、
7/126/127 扩展长度、分片重组、ping/pong 心跳（20s，两轮无 pong 剔除）、
close 帧、单条消息 2MB 上限。帧编解码是纯函数，可单独回归。

`lib/https-proxy.js` 的 `handleUpgrade()` 原本就透传 upgrade，所以
**浏览器走 `wss://<host>/ws/live`（8443）会自动转发到后端 8787，无需额外配置**。
反过来，启用了 `PROXY_SECRET` 时直连 8787 的 WS 握手会被 403 拒绝 —— 实测确认这是
防绕过 HTTPS 的既定策略，不是故障。

### 21.4 会话中枢（`lib/live-hub.js`）

| 机制 | 做法 |
|---|---|
| 鉴权 | 握手不校验身份，第一帧 `ready` 带 token + taskId；停用账号、初始口令未改的账号一律拒绝 |
| 状态迁移 | `TRANSITIONS` 白名单，非法迁移记日志并忽略 |
| seq 防重 | `lastPlayedSeq` 单调；重复/乱序 `played` 直接忽略 |
| 播完即推 | `played` 绕过预推水位立即给下一条（否则会断音），但 `holdUntil` 等待对齐仍生效 |
| 插播 | 只进 `audio-plan` 的 forced 队列，仍由下一轮 `play` 驱动，避免 `addAudio` 双播 |
| 断线续播 | 全部播放器离线 → `reconnecting`，60 秒宽限期内重连重发 `current`（**seq 不变**）；超时转 `failed` |
| 巡检 | 5 秒一次：低水位补帧、单条超 30 分钟强制跳过、房间统计广播 |

`played(reason=error)` **不计失败次数**；只有单独的 `error` 帧（音频 URL 加载失败）
才让 `audio-plan.recordFailure()` 累加，5 分钟内 10 次触发强制换签名。
这条区分是实测中修出来的：浏览器本地朗读失败曾被误判成 URL 失效并刷爆播报流水。

### 21.5 五类互动语（`lib/interaction.js`）

进场欢迎 / 关注感谢 / 点赞感谢 / 评论回复 / 整点报时，支持
`[昵称] [时间] [在线] [平台]` 占位符。节流是**滑动 60 秒窗口 + 同类最小间隔**双重限制
（例：进场语 8 秒间隔、每分钟 6 次；点赞 20 秒间隔、每分钟 3 次），
选词用累计触发次数作 seed，同一场直播可复现。昵称会剥离控制字符与引号。

评论回复经 `live.suggestReply()` 走本地模板生成，不依赖外部大模型。

### 21.6 浏览器播放器（`public/player.html`）

- 从 `localStorage.og_token` 取令牌（同源），或 `?token=` 本地调试；`?taskId=` 指定任务；
- 收到 `play`：有 `url` 就走 `<audio>`（应用语速），否则用 Web Speech API 本地朗读；
- **每条至少占满估算时长**：headless / 静音 / 未装语音包时 `speechSynthesis` 会立即
  `onerror`，不设下限就会「一秒几十条」把服务端打爆（实测中修掉的真实缺陷）；
- 朗读失败按「正常播完」静默推进，不报 `error`，也不调用 `speechSynthesis.cancel()`
  触发连锁 `onerror`；
- 每 1 秒上报 `progress`，播完上报 `played`，音频加载失败上报 `error`；
- 处理 `pause/resume/closet/nextaudio/dengdanmu`，按退避自动重连；
- 自带 5 个模拟事件按钮，可直接验证互动语与等待对齐。

配了 `ttsProvider + ttsApiKey` 后，`server.js` 的 `synthesizeFor()` 会调
`lib/tts.js` 合成音频落 `data/tts-cache/`，播放器通过
`GET /api/live/audio/<file>` 拉取，此时 `textOnly=false`、由服务端出声。
**未配置时自动降级为纯文本 + 浏览器朗读，播控链路完全不受影响。**

### 21.7 前端与 API

新增模块 `AI直播 → 云播控`（共 22 个模块），一屏看到链路总览、
五类互动语节流表、实时会话（状态 / 播放器数 / seq / 当前播报 / 暂停恢复关播）。
`播控台` 增加「打开云播放器」按钮。

| 接口 | 用途 |
|---|---|
| GET `/api/live/protocol` | 协议说明 + 互动语配置 + TTS 能力 + 会话统计 |
| GET `/api/live/sessions` | 实时会话列表（含最近 8 条日志） |
| GET `/api/live/audio[/<file>]` | 缓存音频列表 / 音频文件（带鉴权，只取 basename） |
| POST `/api/live/bullet` | 控制台模拟弹幕，验证互动语与等待对齐 |
| POST `/api/live/hub` | `pause` / `resume` / `close` / `push`（手动插播） |

### 21.8 实测记录

```
node --test tests/*.test.js   → 172 个用例全绿（20+26+17+35+24+17+33）
```

真实 WebSocket 客户端 16 步端到端（经 8443 反代）：
WSS 握手 → `hello` → 首条 `play` → `played` 自动推进 → 重复上报被忽略 →
进场语插播 → 段末等待对齐（2.5s）→ 服务端暂停/恢复 → 会话统计 →
断线续播（重发 seq=3、会话 seq 不变）→ 直连 8787 握手 403 → 非法令牌 401。

无头 Chrome 通过 CDP 真实等待 9 秒后截图确认：状态「直播中」、
任务名 / 模式 / 正在播报文本 / 语速 0.96× / 停顿 980ms / 序号 #2 /
音源「本地朗读」/ 待播队列 / 房间统计 / 指令流日志全部正常；
修复前 9 秒刷了 995 条，修复后 9 秒只播 1 条、正在播第 2 条。

截图：`shots/v23-player-fixed.png`、`shots/v23-hub.png`。

### 21.9 仍未解决（不能假装做完了）

- **TTS 未配置时是浏览器朗读，不是服务端合成音频**；真要出声需填 TTS 供应商 key。
- 不生成数字人、不代发消息、不接平台私有弹幕 WSS（合规红线）。
- 云播控会话在**单进程内存里**，多实例部署需按任务加锁并共享会话状态。
- 播放器页的 `?token=` 只适合本地调试，生产应走同源登录态或短期播放器票据。
- SQLite WAL 下避免 `kill -9`：强杀可能让最近未 checkpoint 的写入丢失，
  生产用优雅停机（SIGTERM）或定期 `wal_checkpoint`。
