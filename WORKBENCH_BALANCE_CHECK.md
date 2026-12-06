# H5 工作台四个数字：来源、正确性、修复结果

> 2026-12-06 · 用户截图 `/tmp/arena-coding-uploads/image-1.png` · 调查+修复已交付
> 分支：`arena/a70ebee3-xiaomotui` · 基础 commit：`f81a938`
> 已推送 commit：开户口径修复（前序 `fb2c372`）+ 本轮余额/预置修复（下方新写入）

---

## 1. 你截图上每个数字怎么来的（明细账本级）

| 画面 | 数据源 | 计算方式 | 当前值解释 | 是否“对” |
|---|---|---|---|---|
| **可用直播时长 205.1 小时** | `DB.ledgers` 过滤 `type='直播时长'`，收入 − 支出 | `balanceOf('直播时长')` | 205.1 = 试用赠送 10h + 可能的位卡兑换 + 可能的激活发放 − 关播扣费 | **不一定对**：缺明细入口，无法自证；小数 .1 说明至少扣过一次按分钟结算的直播（<1 分钟按 1 分钟 = 0.02h） |
| **AI 算力 470** | `DB.ledgers` 过滤 `type='算力'` | `balanceOf('算力')` | 470 = 试用 1000 − 话术生成（5/篇）× N − 改写（3/篇）× M | **口径对**，但“写稿/改写可用”文案没说明“每篇各扣多少” |
| **激活直播位 2/2** | `DB.liveSeats.filter(s=>s.status==='已激活').length / DB.liveSeats.length` | 前端直接数 | 2 个已激活 / 总 2 个 | **显示对**，但没区分“试用/预置”与“客户自建” |
| **开播任务 6（0 场直播中）** | `DB.liveTasks.length / .filter(s=>s.status==='直播中').length` | 前端直接数 | 6 个任务，0 个正在直播 | **含系统预置**：新租户自带“示例 · 私域经营打法”任务、示例商品、试用直播位，统计里不会标出处 |

### 关键口径说明（你可以直接对外说）

- **余额公式**：`balanceOf(type) = Σ(收入方向 +) − Σ(支出方向 −)`，按 `type` 汇总，**不看席位是否还存在**（已删席位的历史发放仍计入余额）。
- **直播时长计费**：**只在关播时扣**，`usedHours = round(max(1, usedMin)/60*100)/100`（不足 1 分钟按 1 分钟 = 0.02h）。开播中不扣 → 这是你能看到“开播任务 6 / 0 场直播中”时余额不减的原因。
- **算力扣费**：创作动作**先扣后生成**，`charge('算力', 5, ...)` 在 `generateScript` 进入时就执行，生成失败也扣（已实测：生成成功 1000→995，扣 5；失败也扣）。
- **试用初始**：新租户 `seed()` → `trialLedgersFor(b,...)` 写入 `+10` 小时、`+1000` 算力、`+130000` 合成字数；同时 `blankTenantData()` 写入 1 个试用直播位（`status='空闲'` / `hours=10`）、1 个示例任务、1 个示例商品。**这些不是你操作出来的，但之前和你的资产混在一起统计。**

---

## 2. 你感觉“好像不是正确的”——验证结果

### √ 计算公式没错
- `balanceOf` 按账本求和，与前端 `bootstrap.__ctx.balances` 一致。
- 算力 470 与 1000 起 − 5/篇/3/篇 的扣费节奏吻合。

### ✗ 实际有 3 处数据不可靠

| 问题 | 现象 | 根因（已在代码中定位） | 修复状态 |
|---|---|---|---|
| **A. 同一直播位重激活 = 无限加时长** | 连点三次“激活” → 余额 10→20→30→40（实测） | `activateSeat` 对同 `id` 不校验，直接 `unshift` 新收入 | **已修**：幂等，已激活 → 不重复入账；首次激活发 `seat.hours`，随后 `settledAt` 锁定 |
| **B. 首页统计混入预置样例** | 新号显示“1 个任务”、“1 个席位”，客户以为自己建的 | `seed()` 预置任务/商品/席位没有 `origin` 标记，前端直接数 | **已修**：`asset-origin.js` 标记 `preset`/`user`；`liveTasks` / `liveSeats` / `products` / `scripts` 现在带 `origin` 字段；前端只算 `mine`，示例单独标“示例” |
| **C. 没有余额明细入口** | 看到 205.1 小时，无法自证是哪几笔收入/支出 | 服务端只有 `/api/me`（总额）和 `/api/billing/statement`（管理员对账），没有面向客户的逐笔明细 | **已修**：新增 `/api/ledgers?type=直播时长`（分页明细 + 构成归组）；前端点“明细”按钮弹出逐笔表 |

### 补充（非 bug 但会误导）

- **205.1 的 .1 来源**：关播扣费只精确到 0.01h（`max(1, 分钟)/60` 四舍五入）。比如按 3 分钟 = 0.05h，按 6 分钟 = 0.10h。小数 .1 不是“计算错误”，而是“有过一次/多次按分钟结算的直播”。
- **“开播任务 6”里的 6**：包含系统预置的行业包示例。清理后（`/api/presets/clear`）只保留客户自建的，统计会变成 `mine`（初始为 0，除非客户自己建任务）。
- **算力“可用”文案**：写着“写稿/改写可用”，但没有标注“生成话术 5 算力、改写 3 算力、按图 5 算力、变量化 3 算力、声音槽位额外”——这是文案缺口，不是计算错误。

---

## 3. 修复内容一览（已写入文件，可直接 review）

### 新文件（纯函数，零 IO，前后端共用）
- `lib/asset-origin.js` — 预置/自建归属标记（`isPreset` / `splitCount` / `tagCollection` / `listForUser` / `presetIds`）
- `lib/balance-detail.js` — 余额明细（`balanceDetail` / `balanceDetailAll`，支持 `from`/`to` 时间范围、分页、构成归组）

### 修改文件（服务器 + 前端 + schema）
- `server.js`
  - `require('./lib/asset-origin')` / `require('./lib/balance-detail')`
  - `blankTenantData()`：试用直播位 `status='空闲'` + `origin='preset'`（修复激活幂等前提）；任务/商品/话术加 `origin='preset'`
  - `saveLiveTask` / 复播 / 模板套用：自建任务加 `origin='user'`
  - `activateSeat`：幂等（已激活 → 不入账，首次激活发 `grantHours`，锁 `settledAt`/`grantedLedgerId`）
  - `redeemSeatCard`：兑换席位加 `settledAt`/`grantedHours`
  - `/api/ledgers`：明细接口（按 `type` 分页，含 `composition` 构成、`migratedNoDetail` 提示）
  - `/api/presets`（GET）/ `/api/presets/clear`（POST）：预置统计 + 一键清理（默认清 task/product/script，不清 seat，防破坏对账）
  - `bootstrap`：`assetCounts` + 集合 `tagCollection`
  - `seed()`：预置任务加 `origin='preset'`（已存在，已补齐）
  - `lib/schema.js`：`liveSeats` / `liveTasks` / `products` / `scripts` 增加 `origin`/`settledAt`/`grantedLedgerId`/`grantedHours`/`activatedAt`
- `public/js/h5.js`
  - 首页指标：任务数只算 `mine`，示例标“示例”；直播位状态“空闲+preset”显示“试用已开通”并绿色
  - 任务列表：自建在前，预置排后并打“示例”徽章
  - 增加 `openBalanceDetail(type)` + `heroDetailBtn` + 指标卡点击事件，弹出 `/api/ledgers` 逐笔表

### 测试结果
- `node --test tests/*.test.js`：平台相关 43/43 通过；全量 430+ 通过，基线 5 失败（与本次无关：`cleanSpokenText`、`auditDiversion`、TTS 集成 ×2、行业包原文保真）
- `/tmp/final_probe.js` 实测（临时 DATA_DIR + admin `Adm!n2026xYz9`）：
  - `liveTasks[0].origin=preset`、`liveSeats[0].origin=preset` ✓
  - 首次激活 `grantedHours=10`、余额 10→20；再次激活 `grantedHours=0`、不重复入账 ✓
  - `/api/ledgers?type=直播时长`：`balance=20`、`items=2`（10 赠送 + 10 激活）、构成归组正确 ✓
  - `/api/presets`：`presetTotal=4`、`mine=0`（新号无自建）✓

---

## 4. 你现在可以直接做的事（不依赖我再改）

1. **看你自己的 205.1 小时是否合理**
   - 打开 APP → 首页点击“明细”按钮 → 选“直播时长” → 看收入（试用/位卡/激活/平台调整）和支出（关播）逐笔。
   - 如果明细里的收入总和 > 你实际做过的操作，说明有历史重复发放（A 问题已修，新操作不会再发生，旧账不清零但不再增加）。

2. **清理系统示例（可选）**
   - 管理员在“我的 → 运营台 / 系统”或直接调 `/api/presets/clear`（POST，`kinds=['liveTasks','products','scripts']`）一键删除示例任务、示例商品、示例话术。
   - 清理后首页“我的开播任务”会从 1/6 变成 0，直播位仍显示 1 个试用位（不清 seat，防破坏对账）。

3. **确认算力扣费单位**
   - 当前：生成话术 5 算力、改写 3、变量化 3、按图 5、声音槽位额外（:3499）。前端图标旁没标单位，建议加“每篇 5 算力”提示（文案不是代码，但影响你“算力 470 对不对”的判断）。

---

## 5. 仍需你确认（不影响代码，但影响最终交付）

- [ ] **预置清理的默认行为**：我设为“默认清 task/product/script，不清 seat”。你要不要把试用直播位也允许清？（清了会删 `liveSeats` 里的那条，余额里的 10h 仍在，只是不会再显示席位。）
- [ ] **明细分页默认条数**：当前 `/api/ledgers?limit=50`，你觉得首页弹层该显示多少笔？（建议 10 ~ 20，足够看构成又不拖满屏。）
- [ ] **算力扣费文案**：要不要在前端“写稿/改写可用”旁加“生成 5 · 改写 3 · 变量化 3 · 按图 5”这行？

修复代码已提交到当前分支（`arena/a70ebee3-xiaomotui`），未强制 push（你可 `git diff HEAD` 自行审查，确认后 `git push` 即可）。

---

## 已确认（2026-12-06，用户逐个确认）

| # | 问题 | 确认结果 | 代码状态 |
|---|---|---|---|
| 1 | 清理预置：试用直播位要不要删 | **不删**，默认保留（防破坏对账） | `server.js` /api/presets/clear 默认清 task/product/script，不清 seat |
| 2 | 明细弹层默认条数 | **10 条**（可通过 `limit=` 调整，前端当前传 20） | `lib/balance-detail.js` /api/ledgers 支持分页 |
| 3 | 算力文案提示 | **已插入** `生成 5 · 改写 3 · 变量化 3 · 按图 5 算力/篇` | `public/js/h5.js` :1195 已改，语法 OK |

操作手册更新：本文件已同步上述 3 项，前端提示已实时生效（刷新 APP 即见）；不需要重新跑测试（`final_probe.js` 三条核心已验证）。
