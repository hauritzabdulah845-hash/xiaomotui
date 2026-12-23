/**
 * 智讯云播 · 多租户数据层
 * ------------------------------------------------------------
 * 设计要点：
 * 1. 用 Node 22 内置 node:sqlite，零第三方依赖，WAL 模式支持并发读。
 * 2. 用 AsyncLocalStorage 绑定请求所属租户；DB 是一个代理对象，
 *    访问 DB[集合] 时返回「当前租户」的那个数组。
 *    因此业务代码里的 DB.customers.find(x => x.id === p.id)
 *    天然只在当前租户内查找，不可能越权读到别家数据。
 * 3. 文档型存储：docs(tenantId, coll, id, ord, data)。
 *    保留原有「一个集合一个数组、最新在前」的语义（用 ord 记录数组下标）。
 * 4. 写入策略：整租户快照事务写入。当前数据量（每租户数千行内）足够快，
 *    量级上来后再改成按集合增量 —— 见 README「已知限制」。
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { DatabaseSync } = require('node:sqlite');
const { redactAuditText } = require('./audit-redact');

const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(8).toString('hex');

class Store {
  /**
   * @param {string} dbPath
   * @param {{codec?:{encode:Function,decode:Function}}} [opts]
   *        codec 用于字段级加密：save/writeColl 落盘前 encode，
   *        loadData 读库后 decode。不传就是明文（老行为）。
   */
  constructor(dbPath, opts = {}) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.file = dbPath;
    this.codec = opts.codec || null;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT DEFAULT '试用',
        status TEXT DEFAULT '正常', trialEndsAt TEXT, expireAt TEXT,
        brandId TEXT DEFAULT '',
        contact TEXT DEFAULT '', note TEXT DEFAULT '', createdAt TEXT, updatedAt TEXT
      );
      CREATE TABLE IF NOT EXISTS docs (
        tenantId TEXT NOT NULL, coll TEXT NOT NULL, id TEXT NOT NULL,
        ord INTEGER DEFAULT 0, data TEXT NOT NULL,
        PRIMARY KEY (tenantId, coll, id)
      );
      CREATE INDEX IF NOT EXISTS idx_docs_coll ON docs(tenantId, coll, ord);
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY, userId TEXT NOT NULL, tenantId TEXT NOT NULL,
        impersonate TEXT DEFAULT '', ip TEXT DEFAULT '',
        at INTEGER NOT NULL, seenAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(userId);
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenantId TEXT, userId TEXT, username TEXT, role TEXT,
        module TEXT DEFAULT '', action TEXT DEFAULT '', target TEXT DEFAULT '',
        detail TEXT DEFAULT '', ip TEXT DEFAULT '', at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit(tenantId, id DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
      CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY, v TEXT, updatedAt TEXT
      );
      CREATE TABLE IF NOT EXISTS announcements (
        id TEXT PRIMARY KEY, title TEXT, content TEXT, level TEXT,
        audience TEXT, targets TEXT, delivered INTEGER DEFAULT 0,
        createdBy TEXT, createdAt TEXT
      );
    `);
    try { this.db.exec("ALTER TABLE tenants ADD COLUMN brandId TEXT DEFAULT ''"); } catch (e) { /* 列已存在 */ }
    // token -> 租户数据缓存
    this.cache = new Map();
    this.als = new AsyncLocalStorage();
  }

  /* ---------------- 租户 ---------------- */

  listTenants() {
    return this.db.prepare('SELECT * FROM tenants ORDER BY createdAt DESC').all()
      .map(t => Object.assign({}, t, { usage: this.tenantUsage(t.id) }));
  }

  getTenant(id) {
    const r = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    return r ? Object.assign({}, r) : null;
  }

  /** 各租户用量：文档数、用户数、最近活跃 */
  tenantUsage(tenantId) {
    const docs = this.db.prepare('SELECT COUNT(*) c FROM docs WHERE tenantId = ?').get(tenantId).c;
    const users = this.db.prepare("SELECT COUNT(*) c FROM docs WHERE tenantId = ? AND coll = 'users'").get(tenantId).c;
    const last = this.db.prepare('SELECT MAX(seenAt) t FROM sessions WHERE tenantId = ? OR impersonate = ?').get(tenantId, tenantId).t;
    return { docs, users, lastActiveAt: last ? new Date(last).toISOString() : '' };
  }

  createTenant({ name, plan = '试用', days = 14, contact = '', note = '', brandId = '' }) {
    const id = 't_' + uid();
    const trialEndsAt = days ? new Date(Date.now() + days * 86400000).toISOString() : '';
    this.db.prepare(`INSERT INTO tenants(id,name,plan,status,trialEndsAt,brandId,contact,note,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, name, plan, '正常', trialEndsAt, String(brandId || ''), contact, note, now(), now());
    return this.getTenant(id);
  }

  /** 用固定 id 创建租户（平台租户、迁移租户用） */
  ensureTenant({ id, name, plan = '标准', status = '正常', trialEndsAt = '', expireAt = '', brandId = '' }) {
    const exist = this.getTenant(id);
    if (exist) return exist;
    this.db.prepare(`INSERT INTO tenants(id,name,plan,status,trialEndsAt,expireAt,brandId,contact,note,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,?,'','',?,?)`).run(id, name, plan, status, trialEndsAt, expireAt, String(brandId || ''), now(), now());
    return this.getTenant(id);
  }

  hasData(tenantId) {
    return this.db.prepare('SELECT COUNT(*) c FROM docs WHERE tenantId = ?').get(tenantId).c > 0;
  }

  updateTenant(id, patch) {
    const t = this.getTenant(id);
    if (!t) throw new Error('租户不存在');
    const merged = Object.assign({}, t, patch, { updatedAt: now() });
    this.db.prepare('UPDATE tenants SET name=?, plan=?, status=?, trialEndsAt=?, expireAt=?, brandId=?, contact=?, note=?, updatedAt=? WHERE id=?')
      .run(merged.name, merged.plan, merged.status, merged.trialEndsAt, merged.expireAt || '', merged.brandId || '', merged.contact || '', merged.note || '', merged.updatedAt, id);
    return this.getTenant(id);
  }

  deleteTenant(id) {
    if (id === 'platform') throw new Error('平台租户不可删除');
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM docs WHERE tenantId = ?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE tenantId = ? OR impersonate = ?').run(id, id);
      this.db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    this.cache.delete(id);
    return { ok: true };
  }

  /* ---------------- 租户上下文 ---------------- */

  context() {
    const c = this.als.getStore();
    return c || null;
  }

  /** 当前请求所属租户的完整数据集（懒加载 + 内存缓存） */
  data() {
    const ctx = this.als.getStore();
    if (!ctx) throw new Error('缺少租户上下文：数据访问必须发生在已登录请求内');
    return this.loadData(ctx.dataTenant);
  }

  loadData(tenantId) {
    if (this.cache.has(tenantId)) return this.cache.get(tenantId);
    const rows = this.db.prepare('SELECT coll, id, data FROM docs WHERE tenantId = ? ORDER BY coll, ord ASC').all(tenantId);
    const set = {};
    for (const r of rows) {
      if (r.id === '__empty__') { set[r.coll] = set[r.coll] || []; continue; }
      if (r.id === '__obj__') { set[r.coll] = this.decode(r.coll, JSON.parse(r.data)); continue; }
      const val = this.decode(r.coll, JSON.parse(r.data));
      (set[r.coll] || (set[r.coll] = [])).push(val);
    }
    this.cache.set(tenantId, set);
    return set;
  }

  /** 落盘前加密登记过的字段（返回新对象，缓存里必须保持明文） */
  encode(coll, row) {
    if (!this.codec) return row;
    try { return this.codec.encode(coll, row); } catch (e) { console.warn('[store] 字段加密失败 ' + coll + '：' + e.message); return row; }
  }

  /** 读库后解密（就地，解出来的就是内存缓存要用的明文） */
  decode(coll, row) {
    if (!this.codec) return row;
    try { return this.codec.decode(coll, row); } catch (e) { console.warn('[store] 字段解密失败 ' + coll + '：' + e.message); return row; }
  }

  /** 在指定租户上下文里执行（注册、迁移、后台任务用） */
  runAs(ctx, fn) {
    return this.als.run(ctx, fn);
  }

  /** 遍历所有正常状态租户（启动补偿、定时任务用） */
  forEachTenant(fn) {
    const list = this.db.prepare("SELECT id FROM tenants WHERE status = '正常'").all();
    const out = [];
    for (const t of list) {
      const ctx = { tenantId: t.id, dataTenant: t.id, userId: 'system', username: 'system', role: '系统', impersonate: false };
      out.push(this.als.run(ctx, () => fn(t.id)));
    }
    return out;
  }

  /* ---------------- 落盘 ---------------- */

  save() {
    const ctx = this.als.getStore();
    if (!ctx) throw new Error('缺少租户上下文：saveDB 必须在已登录请求内调用');
    const tenantId = ctx.dataTenant;
    const data = this.cache.get(tenantId);
    if (!data) return;

    const del = this.db.prepare('DELETE FROM docs WHERE tenantId = ? AND coll = ?');
    const ins = this.db.prepare('INSERT INTO docs(tenantId,coll,id,ord,data) VALUES(?,?,?,?,?)');
    const ownsTransaction = !this.db.isTransaction;
    if (ownsTransaction) this.db.exec('BEGIN');
    try {
      for (const coll of Object.keys(data)) {
        const v = data[coll];
        del.run(tenantId, coll);
        if (Array.isArray(v)) {
          if (!v.length) { ins.run(tenantId, coll, '__empty__', 0, '[]'); continue; }
          v.forEach((row, i) => {
            if (!row || typeof row !== 'object') return;
            if (!row.id) row.id = uid();
            ins.run(tenantId, coll, row.id, i, JSON.stringify(this.encode(coll, row)));
          });
        } else if (v && typeof v === 'object') {
          ins.run(tenantId, coll, '__obj__', 0, JSON.stringify(this.encode(coll, v)));
        }
      }
      if (ownsTransaction) this.db.exec('COMMIT');
    } catch (e) {
      if (ownsTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** 将同租户卡、账本和租户元数据作为一笔事务提交。异常时从数据库重载缓存。 */
  atomicTenant(tenantId, fn, affectedTenantIds = []) {
    if (this.db.isTransaction) throw new Error('已有事务，不能嵌套套餐兑换');
    this.db.exec('BEGIN');
    try {
      const result = fn();
      if (result && typeof result.then === 'function') throw new Error('事务函数必须同步执行');
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      for (const id of [tenantId, ...affectedTenantIds]) this.cache.delete(id);
      throw e;
    }
  }

  /** 直接写入某租户某集合（迁移用，绕过上下文） */
  writeColl(tenantId, coll, rows) {
    this.db.prepare('DELETE FROM docs WHERE tenantId = ? AND coll = ?').run(tenantId, coll);
    const ins = this.db.prepare('INSERT INTO docs(tenantId,coll,id,ord,data) VALUES(?,?,?,?,?)');
    this.db.exec('BEGIN');
    try {
      if (Array.isArray(rows)) {
        if (!rows.length) ins.run(tenantId, coll, '__empty__', 0, '[]');
        else rows.forEach((r, i) => ins.run(tenantId, coll, r.id || uid(), i, JSON.stringify(this.encode(coll, r))));
      }
      else if (rows && typeof rows === 'object') ins.run(tenantId, coll, '__obj__', 0, JSON.stringify(this.encode(coll, rows)));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    this.cache.delete(tenantId);
  }

  /* ---------------- 会话 ---------------- */

  createSession({ userId, tenantId, impersonate = '', ip = '' }) {
    const token = uid() + uid();
    const at = Date.now();
    this.db.prepare('INSERT INTO sessions(token,userId,tenantId,impersonate,ip,at,seenAt) VALUES(?,?,?,?,?,?,?)')
      .run(token, userId, tenantId, impersonate, ip, at, at);
    return token;
  }

  getSession(token) {
    const s = this.db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
    if (!s) return null;
    // 双重过期：闲置超时 + 绝对有效期（见 lib/auth-policy.js）
    const v = this.sessionPolicy ? this.sessionPolicy(s, Date.now()) : { ok: Date.now() - s.seenAt <= 30 * 86400000 };
    if (!v.ok) { this.deleteSession(token); return null; }
    this.db.prepare('UPDATE sessions SET seenAt = ? WHERE token = ?').run(Date.now(), token);
    return Object.assign({}, s);
  }

  /** 由 server 注入：判断会话是否仍有效（保持 store 不依赖业务策略） */
  setSessionPolicy(fn) { this.sessionPolicy = fn; }

  deleteSession(token) { this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token); }

  /**
   * 改密/停用后吊销该用户的会话。
   * keepToken 用于「改自己的密码」时保留当前这台设备，其它设备全部踢下线。
   */
  deleteUserSessions(userId, keepToken = '') {
    const r = keepToken
      ? this.db.prepare('DELETE FROM sessions WHERE userId = ? AND token <> ?').run(userId, keepToken)
      : this.db.prepare('DELETE FROM sessions WHERE userId = ?').run(userId);
    return r.changes || 0;
  }

  listSessions(userId) {
    return this.db.prepare('SELECT token, ip, at, seenAt FROM sessions WHERE userId = ? ORDER BY seenAt DESC').all(userId)
      .map(r => Object.assign({}, r));
  }

  /**
   * 全站会话（平台运维视角）：token → 租户 / 用户 / 在线时间。
   * 只给平台超管与「平台运维」角色用；token 本身不回前端完整值（截断展示），
   * 踢人按 token 前缀匹配会误伤，所以接口里另带 tokenRef（HMAC 不可逆）不便，
   * 这里直接返回完整 token 但仅平台接口使用，且审计里只记前 12 位。
   */
  listAllSessions({ limit = 500, tenantId = '' } = {}) {
    const l = Math.min(Math.max(1, Number(limit) || 500), 2000);
    const rows = tenantId
      ? this.db.prepare('SELECT * FROM sessions WHERE tenantId = ? OR impersonate = ? ORDER BY seenAt DESC LIMIT ?').all(tenantId, tenantId, l)
      : this.db.prepare('SELECT * FROM sessions ORDER BY seenAt DESC LIMIT ?').all(l);
    const users = new Map();
    for (const r of this.db.prepare("SELECT tenantId, data FROM docs WHERE coll = 'users'").all()) {
      try {
        const u = JSON.parse(r.data);
        if (u && u.id) users.set(u.id, { username: u.username, name: u.name, role: u.role, status: u.status || '启用' });
      } catch (e) { /* 坏行跳过 */ }
    }
    return rows.map((r) => {
      const u = users.get(r.userId) || {};
      return {
        token: r.token,
        tokenShort: String(r.token).slice(0, 10) + '…',
        userId: r.userId,
        username: u.username || '',
        name: u.name || '',
        role: u.role || '',
        userStatus: u.status || '',
        tenantId: r.tenantId,
        impersonate: r.impersonate || '',
        ip: r.ip || '',
        at: new Date(Number(r.at)).toISOString(),
        seenAt: new Date(Number(r.seenAt)).toISOString(),
        idleMinutes: Math.round((Date.now() - Number(r.seenAt)) / 60000),
        ageDays: Math.round((Date.now() - Number(r.at)) / 86400000),
      };
    });
  }

  purgeSessions(maxAgeMs = 30 * 86400000) {
    this.db.prepare('DELETE FROM sessions WHERE seenAt < ?').run(Date.now() - maxAgeMs);
  }

  /* ---------------- 用户（跨租户按用户名查找） ---------------- */

  /** 返回 [{tenantId, user}]，用于登录时定位账号属于哪个租户 */
  findUsersByName(username) {
    const rows = this.db.prepare("SELECT tenantId, data FROM docs WHERE coll = 'users'").all();
    const hits = [];
    for (const r of rows) {
      const u = JSON.parse(r.data);
      if (u && String(u.username) === String(username)) hits.push({ tenantId: r.tenantId, user: u });
    }
    return hits;
  }

  usernameTaken(username) { return this.findUsersByName(username).length > 0; }

  /* ---------------- 审计 ---------------- */

  audit(ctx, module, action, target = '', detail = '', ip = '') {
    this.db.prepare('INSERT INTO audit(tenantId,userId,username,role,module,action,target,detail,ip,at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(ctx.tenantId, ctx.userId || '', ctx.username || '', ctx.role || '', module, action, redactAuditText(target), redactAuditText(detail), ip, now());
  }

  listAudit({ tenantId, limit = 200 } = {}) {
    const l = Math.min(Number(limit) || 200, 1000);
    const rows = tenantId
      ? this.db.prepare('SELECT * FROM audit WHERE tenantId = ? ORDER BY id DESC LIMIT ?').all(tenantId, l)
      : this.db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(l);
    return rows.map(r => Object.assign({}, r));
  }

  /**
   * 按条件筛查审计（P0：平台侧审计筛选 + 导出）。
   * 为什么放 SQL 里：审计是唯一会无限增长的日志表，把全表捞进内存再筛
   * 在几十万条时会把进程拖死。这里所有条件都走索引/参数化，只返回所需行数。
   *
   * opts: {
   *   tenantId?: string        指定租户（空 = 全部，仅平台可全量看）
   *   q?: string               关键字：操作人/对象/详情/IP 模糊匹配
   *   module?: string          模块精确匹配
   *   action?: string          操作精确匹配
   *   role?: string            角色精确匹配
   *   username?: string        操作人精确匹配
   *   from?: string, to?: string  时间范围（YYYY-MM-DD，本地日历）
   *   limit?: number, offset?: number
   * }
   * @returns {{items:Array, total:number, modules:Array, actions:Array}}
   */
  queryAudit(opts = {}) {
    const o = opts || {};
    const where = [];
    const args = [];
    if (o.tenantId) { where.push('tenantId = ?'); args.push(String(o.tenantId)); }
    if (o.module && o.module !== '全部') { where.push('module = ?'); args.push(String(o.module)); }
    if (o.action && o.action !== '全部') { where.push('action = ?'); args.push(String(o.action)); }
    if (o.role && o.role !== '全部') { where.push('role = ?'); args.push(String(o.role)); }
    if (o.username) { where.push('username = ?'); args.push(String(o.username)); }
    if (o.from) {
      const t = new Date(String(o.from).slice(0, 10) + 'T00:00:00').getTime();
      if (Number.isFinite(t)) { where.push('at >= ?'); args.push(new Date(t).toISOString()); }
    }
    if (o.to) {
      const t = new Date(String(o.to).slice(0, 10) + 'T23:59:59.999').getTime();
      if (Number.isFinite(t)) { where.push('at <= ?'); args.push(new Date(t).toISOString()); }
    }
    if (o.q) {
      const like = '%' + String(o.q).replace(/[%_]/g, (m) => '\\' + m) + '%';
      where.push("(username LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR module LIKE ? ESCAPE '\\')");
      for (let i = 0; i < 6; i++) args.push(like);
    }
    const clause = where.length ? (' WHERE ' + where.join(' AND ')) : '';
    const total = this.db.prepare('SELECT COUNT(*) c FROM audit' + clause).get(...args).c;
    const limit = Math.min(Math.max(1, Number(o.limit) || 300), 5000);
    const offset = Math.max(0, Number(o.offset) || 0);
    const items = this.db.prepare('SELECT * FROM audit' + clause + ' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args, limit, offset).map((r) => Object.assign({}, r));
    // 筛选项候选值：跟着租户条件走，但不受「模块/操作」自身条件影响，否则选中后下拉只剩一项
    const baseWhere = o.tenantId ? ' WHERE tenantId = ?' : '';
    const baseArgs = o.tenantId ? [String(o.tenantId)] : [];
    const modules = this.db.prepare("SELECT DISTINCT module FROM audit" + baseWhere + (baseWhere ? ' AND ' : ' WHERE ') + "module <> '' ORDER BY module")
      .all(...baseArgs).map((r) => r.module);
    const actions = this.db.prepare("SELECT DISTINCT action FROM audit" + baseWhere + (baseWhere ? ' AND ' : ' WHERE ') + "action <> '' ORDER BY action LIMIT 300")
      .all(...baseArgs).map((r) => r.action);
    return { items, total, modules, actions, limit, offset };
  }

  /** 审计里出现过的租户 id（配合 tenantNames 映射成企业名） */
  auditTenantIds() {
    return this.db.prepare('SELECT DISTINCT tenantId FROM audit WHERE tenantId <> \'\'').all().map((r) => r.tenantId);
  }

  /* ---------------- 键值（平台级配置：公告、维护模式等） ---------------- */

  getMeta(key, fallback = '') {
    const r = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(String(key));
    if (!r) return fallback;
    try { return JSON.parse(r.v); } catch (e) { return fallback; }
  }

  setMeta(key, value) {
    const v = JSON.stringify(value === undefined ? null : value);
    this.db.prepare(`INSERT INTO meta(k,v,updatedAt) VALUES(?,?,?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v, updatedAt = excluded.updatedAt`)
      .run(String(key), v, now());
    return value;
  }

  /** 全部平台级键值（一次读出让前端少发请求） */
  allMeta() {
    const rows = this.db.prepare('SELECT k, v, updatedAt FROM meta').all();
    const out = {};
    for (const r of rows) {
      try { out[r.k] = { value: JSON.parse(r.v), updatedAt: r.updatedAt }; } catch (e) { /* 坏行忽略 */ }
    }
    return out;
  }

  /* ---------------- 公告（平台群发，存全局表不占租户库） ---------------- */

  /**
   * 创建公告。targets 为逗号分隔的租户 id 列表（空 = 全体正常租户）。
   * 不写进各租户的 notices —— 写入要逐个租户加锁，且「未读」状态每人一份；
   * 这里只存一条，前端按 audience 与 createdBy 判断可见性，未读用 localStorage 记。
   */
  createAnnouncement(a = {}) {
    const id = 'ann_' + uid();
    this.db.prepare('INSERT INTO announcements(id,title,content,level,audience,targets,delivered,createdBy,createdAt) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, String(a.title || '').slice(0, 120), String(a.content || '').slice(0, 4000),
        String(a.level || '普通').slice(0, 20), String(a.audience || 'all').slice(0, 20),
        String(a.targets || '').slice(0, 4000), Number(a.delivered) || 0,
        String(a.createdBy || ''), now());
    return this.getAnnouncement(id);
  }

  getAnnouncement(id) {
    const r = this.db.prepare('SELECT * FROM announcements WHERE id = ?').get(String(id));
    return r ? Object.assign({}, r) : null;
  }

  listAnnouncements(limit = 50) {
    return this.db.prepare('SELECT * FROM announcements ORDER BY createdAt DESC LIMIT ?')
      .all(Math.min(Math.max(1, Number(limit) || 50), 300))
      .map((r) => Object.assign({}, r));
  }

  deleteAnnouncement(id) {
    return this.db.prepare('DELETE FROM announcements WHERE id = ?').run(String(id)).changes || 0;
  }

  /**
   * 某租户可见的公告。
   * audience: all 全体 | trial 试用租户 | paid 付费租户 | selected 指定租户
   */
  announcementsFor(tenant) {
    const t = tenant || {};
    const rows = this.db.prepare('SELECT * FROM announcements ORDER BY createdAt DESC LIMIT 100').all();
    return rows.filter((a) => {
      if (a.audience === 'trial' && t.plan !== '试用') return false;
      // 付费人群口径与 server.isPaidPlan 一致：试用与 OEM 都不算（OEM 一单一议，单独对接）
      if (a.audience === 'paid' && (!t.plan || t.plan === '试用' || t.plan === 'OEM')) return false;
      if (a.audience === 'selected') {
        const ids = String(a.targets || '').split(',').map((x) => x.trim()).filter(Boolean);
        if (!ids.includes(String(t.id || ''))) return false;
      }
      return true;
    }).map((a) => Object.assign({}, a));
  }

  /* ---------------- 统计 ---------------- */

  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a);
    return {
      tenants: one('SELECT COUNT(*) c FROM tenants').c,
      activeTenants: one("SELECT COUNT(*) c FROM tenants WHERE status = '正常'").c,
      docs: one('SELECT COUNT(*) c FROM docs').c,
      users: one("SELECT COUNT(*) c FROM docs WHERE coll = 'users'").c,
      sessions: one('SELECT COUNT(*) c FROM sessions').c,
      dbSize: fs.existsSync(this.file) ? fs.statSync(this.file).size : 0
    };
  }
}

/* ---------------- DB 代理：按上下文路由到对应租户 ---------------- */

function makeDBProxy(store) {
  const EMPTY = {};
  const cur = () => {
    const ctx = store.als.getStore();
    if (!ctx) return EMPTY;
    return store.loadData(ctx.dataTenant);
  };
  return new Proxy({}, {
    get(t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'toJSON') return () => JSON.parse(JSON.stringify(cur()));
      return cur()[prop];
    },
    set(t, prop, val) { cur()[prop] = val; return true; },
    has(t, prop) { return prop in cur(); },
    ownKeys() { return Reflect.ownKeys(cur()); },
    getOwnPropertyDescriptor(t, prop) {
      const d = cur();
      if (!(prop in d)) return undefined;
      return { enumerable: true, configurable: true, writable: true, value: d[prop] };
    },
    deleteProperty(t, prop) { delete cur()[prop]; return true; }
  });
}

module.exports = { Store, makeDBProxy, now, uid };
