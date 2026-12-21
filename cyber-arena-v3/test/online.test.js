// 联机系统验收：真实启动服务器，用多个 WebSocket 客户端模拟队伍、大屏和后台
// 覆盖方案书第十二章「系统与隐私」：并行房间、迟到/重复提交、断网恢复、隐藏手牌接口、训练成绩隔离，以及服务器重启恢复
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../shared/engine.js');
const { FUNC_DEFAULT } = require('../shared/duo.js');

if (typeof WebSocket !== 'function') {
  test('联机测试需要 Node.js 22 及以上（内置 WebSocket 客户端）', { skip: true }, () => {});
  return;
}

const PORT = 19000 + Math.floor(Math.random() * 3000);
const KEY = 'test-admin-key';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-arena-test-'));
let server = null;

function start() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DIR, ADMIN_KEY: KEY, EVENT_CODE: '' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const t = setTimeout(() => reject(new Error('服务器启动超时：' + out)), 8000);
    server.stdout.on('data', (d) => {
      out += d;
      if (out.includes('已启动')) {
        clearTimeout(t);
        resolve();
      }
    });
    server.stderr.on('data', (d) => (out += d));
    server.on('exit', (code) => code && reject(new Error('服务器退出 ' + code + '：' + out)));
  });
}
function stop() {
  return new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', () => resolve());
    server.kill('SIGTERM');
  });
}

class Client {
  constructor(headers, port = PORT) {
    // headers：模拟经隧道 / 反向代理转发（X-Forwarded-For）
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, headers ? { headers } : undefined);
    this.last = {};
    this.errors = [];
    this.all = [];
    this.checks = [];
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      this.all.push(m);
      this.last[m.t] = m;
      if (m.t === 'error') this.errors.push(m.msg);
      if (this.onMatch && m.t === 'match') this.onMatch(m);
      this.checks = this.checks.filter((c) => !c());
    });
    this.opened = new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.closed = new Promise((res) => this.ws.addEventListener('close', res));
  }
  send(o) {
    this.ws.send(JSON.stringify(o));
  }
  until(pred, label = '', ms = 6000) {
    return new Promise((resolve, reject) => {
      let t = null;
      const check = () => {
        let v = false;
        try {
          v = pred(this);
        } catch (e) {
          v = false;
        }
        if (v) {
          clearTimeout(t);
          resolve(v);
          return true;
        }
        return false;
      };
      if (check()) return;
      t = setTimeout(() => {
        this.checks = this.checks.filter((c) => c !== check);
        reject(new Error(`等待超时：${label}（最近消息：${Object.keys(this.last).join(',')}）`));
      }, ms);
      this.checks.push(check);
    });
  }
  get view() {
    return this.last.match && this.last.match.view;
  }
  get room() {
    return this.last.match && this.last.match.room;
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

async function team(name, token) {
  const c = new Client();
  await c.opened;
  c.send(token ? { t: 'hello', role: 'team', token } : { t: 'hello', role: 'team', name });
  await c.until((x) => x.last.welcome && x.last.lobby, '登录 ' + name);
  c.token = c.last.welcome.token;
  c.id = c.last.welcome.team.id;
  return c;
}
async function admin() {
  const c = new Client();
  await c.opened;
  c.send({ t: 'hello', role: 'admin', key: KEY });
  await c.until((x) => x.last.admin, '后台登录');
  return c;
}

// 简单机器人：每个阶段按合法规则立即提交（用于驱动完整对局）
function decide(v) {
  const me = v.me;
  if (me.lock || v.phase === 'end') return null;
  switch (v.phase) {
    case 'draft': {
      const l = v.limits;
      const fixed = me.cand.d.find((x) => x.id === me.fixedId);
      const d = (fixed ? [fixed] : []).concat(me.cand.d.filter((x) => x !== fixed));
      return { kind: 'draft', a: me.cand.a.slice(0, l.a).map((x) => x.id), d: d.slice(0, l.d).map((x) => x.id), t: me.cand.t.slice(0, l.t).map((x) => x.id) };
    }
    case 'attack':
      return me.atk.length ? { kind: 'attack', id: me.atk[0].id } : { kind: 'attack', pass: true };
    case 'defense': {
      const inc = v.reveal && v.reveal.theirs;
      // 按知识库挑效果最好的防御：完全防御优先，其次部分缓解
      const c = inc && me.def.filter((x) => E.eff(x.k, inc.k) > 0).sort((x, y) => E.eff(y.k, inc.k) - E.eff(x.k, inc.k))[0];
      return c ? { kind: 'defense', id: c.id } : { kind: 'defense', pass: true };
    }
    case 'result':
      return { kind: 'ready' };
    case 'trick':
      return { kind: 'trick', pass: true };
  }
  return null;
}
function autoplay(c, stopAt) {
  const sent = new Set();
  c.onMatch = (m) => {
    const v = m.view;
    if (m.room.status !== 'live' || !v || (stopAt && stopAt(v))) return;
    const a = decide(v);
    const key = m.room.id + ':' + v.seq;
    if (!a || sent.has(key)) return;
    sent.add(key);
    c.send({ t: 'act', room: m.room.id, seq: v.seq, action: a });
  };
  if (c.last.match) c.onMatch(c.last.match);
}
const ended = (c) => c.view && c.view.phase === 'end' && c.room.status === 'ended';
const OP_KEYS = ['name', 'cfg', 'score', 'wins', 'off', 'active', 'counts', 'locked', 'auto'];
function assertPrivate(v) {
  assert.deepEqual(Object.keys(v.op).sort(), OP_KEYS.slice().sort(), '对手区域只允许公开字段');
  assert.ok(!JSON.stringify(v.op).includes('"id"'), '对手区域不得包含卡牌实例');
  if (v.reveal && v.reveal.theirs) assert.deepEqual(Object.keys(v.reveal.theirs), ['k']);
}

let A;
let B;
let ADM;

test.before(start);
test.after(async () => {
  for (const c of [A, B, ADM]) if (c) c.ws.close();
  await stop();
  fs.rmSync(DIR, { recursive: true, force: true });
});

test('队伍注册、凭据登录、重名与后台鉴权、导出权限', async () => {
  A = await team('蓝鲸队');
  B = await team('赤狐队');
  assert.match(A.last.welcome.team.cred, /^[A-HJ-NP-Z2-9]{6}$/);
  const dup = new Client();
  await dup.opened;
  dup.send({ t: 'hello', role: 'team', name: '蓝鲸队' });
  await dup.until((x) => x.last.auth && /已被使用/.test(x.last.auth.msg), '重名提示');
  assert.equal(dup.last.auth.fmt, 'duo', '重名提示也带当前赛制');
  dup.send({ t: 'hello', role: 'team', cred: A.last.welcome.team.cred.toLowerCase() });
  await dup.until((x) => x.last.welcome, '凭据登录');
  assert.equal(dup.last.welcome.team.id, A.id);
  await dup.close();

  const bad = new Client();
  await bad.opened;
  bad.send({ t: 'hello', role: 'admin', key: 'wrong' });
  await bad.until((x) => x.last.auth && x.last.auth.role === 'admin', '错误口令被拒');
  await bad.close();
  ADM = await admin();
  assert.equal(ADM.last.admin.teams.length, 2);
  assert.equal(ADM.last.admin.settings.format, 'duo', '新活动默认 2V2 组队赛制');
  // 以下用例验收经典 1V1 赛制（2V2 的联机用例见 duo-online.test.js）
  ADM.send({ t: 'admin.settings', settings: { format: 'classic' } });
  await ADM.until((x) => x.last.admin.settings.format === 'classic', '切换经典赛制');
  const guest = new Client();
  await guest.opened;
  guest.send({ t: 'hello', role: 'team' });
  const login = await guest.until((x) => x.last.auth, '登录前获取赛制');
  assert.equal(login.fmt, 'classic', '登录页跟随赛制切换');
  await guest.close();
  assert.equal(ADM.last.admin.settings.adminKey, undefined, '后台快照不回传管理口令');

  const deny = await fetch(`http://127.0.0.1:${PORT}/api/export/board.csv`);
  assert.equal(deny.status, 403);
  const ok = await fetch(`http://127.0.0.1:${PORT}/api/export/board.csv`, { headers: { 'x-admin-key': KEY } });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /排名/);
  const trav = await fetch(`http://127.0.0.1:${PORT}/..%2f..%2fserver.js`);
  assert.equal(trav.status, 404, '静态文件不能越出 public 目录');
});

test('试玩随机匹配：完整 2 轮、隐私视图、训练成绩隔离', async () => {
  A.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  await A.until((x) => x.view && x.view.mode === 'training', 'A 进入试玩');
  await B.until((x) => x.view && x.view.mode === 'training', 'B 进入试玩');
  assert.equal(A.room.id, B.room.id);
  assert.equal(A.view.rounds, 2);
  assert.deepEqual(A.view.me.cfg, E.DEFAULT_CFG, '试玩统一使用均衡训练配置');
  assertPrivate(A.view);
  autoplay(A);
  autoplay(B);
  await A.until(ended, 'A 打完试玩', 10000);
  await B.until(ended, 'B 打完试玩', 10000);
  for (const m of A.all.filter((x) => x.t === 'match')) assertPrivate(m.view);
  assert.equal(A.view.final.scored, false);
  assert.deepEqual(A.view.final.bonus, [0, 0], '试玩不计胜场奖励');
  await ADM.until((x) => x.last.admin.trainingCount === 1 && x.last.admin.matches.length === 0, '训练局不进入正式成绩');
  assert.equal(ADM.last.admin.board.length, 0);
  A.send({ t: 'room.leave' });
  B.send({ t: 'room.leave' });
  await A.until((x) => x.last.left, 'A 回到大厅');
  await B.until((x) => x.last.left, 'B 回到大厅');
});

test('迟到与重复提交被拒绝，不能跨阶段出牌', async () => {
  A.onMatch = null;
  B.onMatch = null;
  A.send({ t: 'room.create', mode: 'training' });
  const code = (await A.until((x) => x.last.lobby && x.last.lobby.waitRoom, '创建房间')).code;
  assert.match(code, /^\d{4}$/);
  B.send({ t: 'room.join', code });
  await B.until((x) => x.view && x.room.status === 'live' && x.view.phase === 'draft', 'B 加入房间');
  await A.until((x) => x.view && x.room.status === 'live', 'A 开局');
  const v = A.view;
  const room = A.room.id;
  const n0 = A.errors.length;
  A.send({ t: 'act', room, seq: v.seq, action: decide(v) });
  await A.until((x) => x.view.me.lock, 'A 选牌锁定');
  A.send({ t: 'act', room, seq: v.seq, action: decide(v) });
  await A.until((x) => x.errors.length > n0, '重复提交报错');
  A.send({ t: 'act', room, seq: v.seq - 1, action: { kind: 'attack', pass: true } });
  await A.until((x) => x.errors.length > n0 + 1, '过期提交报错');
  assert.match(A.errors[A.errors.length - 1], /阶段已变化/);
  A.send({ t: 'act', room, seq: v.seq, action: { kind: 'attack', pass: true } });
  await A.until((x) => x.errors.length > n0 + 2, '跨阶段提交报错');
  assert.equal(A.view.phase, 'draft');
  A.send({ t: 'room.leave' });
  await A.until((x) => x.last.left, 'A 退出试玩');
  await B.until((x) => x.room.status === 'aborted', 'B 收到试玩终止');
  B.send({ t: 'room.leave' });
  await B.until((x) => x.last.left, 'B 回到大厅');
});

test('掉线只暂停受影响房间；刷新重连恢复同一状态和剩余时间，不重复发牌', async () => {
  A.last = {};
  B.last = {};
  A.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  await A.until((x) => x.view && x.room.status === 'live', 'A 开局');
  await B.until((x) => x.view && x.room.status === 'live', 'B 开局');
  const stopAtAttack = (v) => v.phase === 'attack';
  autoplay(A, stopAtAttack);
  autoplay(B, stopAtAttack);
  await A.until((x) => x.view.phase === 'attack', '进入攻击阶段');
  await new Promise((r) => setTimeout(r, 1500));
  const before = A.view;
  const token = A.token;
  await A.close();
  await B.until((x) => x.room.status === 'paused' && x.room.pausedBy === 'disconnect', '对手掉线暂停');
  const frozen = B.room.remaining;
  assert.ok(frozen < 19000 && frozen > 10000, '暂停时冻结剩余时间：' + frozen);
  await new Promise((r) => setTimeout(r, 1200));
  A = await team('', token);
  await A.until((x) => x.view && x.room.status === 'live', '重连后自动恢复');
  assert.equal(A.view.seq, before.seq, '恢复同一阶段');
  assert.deepEqual(A.view.me.atk, before.me.atk, '手牌不变，不重复抽牌');
  assert.equal(A.view.me.score, before.me.score);
  const left = A.room.deadline - A.room.now;
  assert.ok(Math.abs(left - frozen) < 1500, `剩余时间从暂停处继续：${left} vs ${frozen}`);
  A.send({ t: 'room.leave' });
  await A.until((x) => x.last.left, 'A 退出');
  await B.until((x) => x.room.status === 'aborted', 'B 收到终止');
  B.send({ t: 'room.leave' });
  await B.until((x) => x.last.left, 'B 回到大厅');
});

test('正式统一开赛：配置锁定/默认锁定、并行房间、胜场奖励、排行榜、作废复核、大屏不泄露手牌', async () => {
  A.onMatch = null;
  B.onMatch = null;
  const C = await team('青松队');
  const D = await team('白鸽队');
  A.send({ t: 'cfgLock', cfg: { w: 1, r: 2, t: 0 } });
  B.send({ t: 'cfgLock', cfg: { w: 2, r: 0, t: 2 } });
  C.send({ t: 'cfgLock', cfg: { w: 0, r: 3, t: 1 } });
  await A.until((x) => x.last.lobby.team.cfgLocked, 'A 锁定配置');
  A.send({ t: 'cfg', cfg: { w: 0, r: 0, t: 0 } });
  await A.until((x) => x.errors.some((e) => /已锁定/.test(e)), '锁定后不能改配置');

  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  await screen.until((x) => x.last.screen, '大屏连接');

  ADM.send({ t: 'admin.settings', settings: { cfgPublic: true } });
  await screen.until((x) => x.last.screen.configs && x.last.screen.configs.length === 4, '大屏公示配置');

  ADM.send({ t: 'admin.plan', mode: 'formal' });
  const plan = await ADM.until((x) => x.last['admin.result'] && x.last['admin.result'].plan, '配对预览');
  assert.equal(plan.pairs.length, 2);
  assert.deepEqual(plan.unlocked, ['白鸽队']);

  const all = [A, B, C, D];
  all.forEach((c) => (c.last.match = null));
  ADM.send({ t: 'admin.stage', mode: 'formal' });
  for (const c of all) await c.until((x) => x.view && x.view.mode === 'formal' && x.room.stage === 1, '正式开赛 ' + c.id);
  assert.deepEqual(D.view.me.cfg, E.DEFAULT_CFG, '超时未确认按默认配置锁定');
  assert.deepEqual(A.view.me.cfg, { w: 1, r: 2, t: 0 });
  const rooms = new Set(all.map((c) => c.room.id));
  assert.equal(rooms.size, 2, '两组并行');
  assert.equal(new Set(all.map((c) => c.room.deadline)).size, 1, '统一计时');

  await screen.until((x) => x.last.screen.rooms.length === 2, '大屏显示两组');
  all.forEach((c) => autoplay(c));
  for (const c of all) await c.until(ended, '打完正式比赛 ' + c.id, 15000);

  // 大屏消息只含公开信息：不出现任何队伍的候选、手牌、选择或侦察
  const own = new Set();
  for (const c of all) for (const m of c.all.filter((x) => x.t === 'match' && x.view.me)) for (const k of ['atk', 'def', 'trk']) m.view.me[k].forEach((z) => own.add(z.id));
  for (const m of screen.all.filter((x) => x.t === 'screen')) {
    // 公开设置的 w.intel 是威胁情报的抽取权重。单独校验整份设置，其余字段仍不得含队伍侦察情报。
    const { funcs, ...settings } = m.settings;
    assert.deepEqual(funcs, FUNC_DEFAULT);
    const s = JSON.stringify({ ...m, settings });
    assert.ok(!/"(cand|sel|intel|lock|discard)"/.test(s), '大屏不含私有字段');
    m.rooms.forEach((r) => r.view.teams.forEach((tm) => assert.equal(typeof tm.counts.atk, 'number')));
    assert.ok(!/"id":"c\d+"/.test(s), '大屏不含卡牌实例');
  }
  assert.ok(own.size > 0);

  await ADM.until((x) => x.last.admin.matches.length === 2 && x.last.admin.board.length === 4, '成绩入榜');
  const snap = ADM.last.admin;
  for (const m of snap.matches) {
    const w = m.win;
    if (w >= 0) assert.equal(m.total[w], m.base[w] + 3, '胜方获得一次胜场奖励');
    assert.equal(m.bonus[0] + m.bonus[1], w >= 0 ? 3 : 0);
  }
  const totals = snap.board.map((r) => r.total);
  assert.deepEqual(totals, totals.slice().sort((x, y) => y - x), '排行榜按总积分排序');
  assert.ok(snap.teams.find((t) => t.name === '白鸽队').cfgDefaulted);
  assert.ok(snap.audit.some((e) => e.ev === 'cfg.default'), '默认锁定写入日志');

  const target = snap.matches[0];
  ADM.send({ t: 'admin.void', match: target.id, void: true, note: '测试作废' });
  await ADM.until((x) => x.last.admin.board.length === 2, '作废后排行榜只剩另一组');
  ADM.send({ t: 'admin.void', match: target.id, void: false, note: '' });
  await ADM.until((x) => x.last.admin.board.length === 4, '恢复有效');

  ADM.send({ t: 'admin.settings', settings: { boardPublic: false } });
  await screen.until((x) => x.last.screen.board.length === 0 && x.last.screen.settings.boardPublic === false, '大屏隐藏榜单');
  await A.until((x) => x.last.lobby.board.length === 0 && x.last.lobby.team.rank === 0, '大厅隐藏榜单');
  ADM.send({ t: 'admin.settings', settings: { boardPublic: true } });
  await screen.until((x) => x.last.screen.board.length === 4, '大屏恢复榜单');

  for (const c of [C, D]) {
    c.send({ t: 'room.leave' });
    await c.until((x) => x.last.left, '离开房间');
    await c.close();
  }
  await screen.close();
  for (const c of [A, B]) {
    c.send({ t: 'room.leave' });
    await c.until((x) => x.last.left, '离开房间');
  }
});

test('服务器重启后恢复进行中的对局（同一阶段、手牌与比分）', async () => {
  A.onMatch = null;
  B.onMatch = null;
  A.last.match = null;
  B.last.match = null;
  A.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  await A.until((x) => x.view && x.room.status === 'live', 'A 开局');
  await B.until((x) => x.view && x.room.status === 'live', 'B 开局');
  const atAttack = (v) => v.phase === 'attack';
  autoplay(A, atAttack);
  autoplay(B, atAttack);
  await A.until((x) => x.view.phase === 'attack', '进入攻击阶段');
  await B.until((x) => x.view.phase === 'attack', 'B 进入攻击阶段');
  await new Promise((r) => setTimeout(r, 600)); // 等待存档落盘
  const before = A.view;
  const room = A.room.id;
  const [ta, tb] = [A.token, B.token];
  ADM.ws.close();
  await stop();
  await A.closed;
  await B.closed;
  await start();
  A = await team('', ta);
  B = await team('', tb);
  await A.until((x) => x.view && x.room.id === room && x.room.status === 'live', '重启后恢复房间');
  assert.equal(A.view.seq, before.seq);
  assert.deepEqual(A.view.me.atk, before.me.atk);
  assert.deepEqual(A.view.me.def, before.me.def);
  ADM = await admin();
  assert.ok(ADM.last.admin.audit.length >= 0);
  autoplay(A);
  autoplay(B);
  await A.until(ended, '重启后打完对局', 10000);
  await ADM.until((x) => x.last.admin.trainingCount === 2 && x.last.admin.matches.length === 2, '重启后数据完整');
});

test('卡池：后台切换只影响之后新开的对局，大厅与大屏可见，非法值被忽略；知识库和立绘可下载', async () => {
  A.onMatch = null;
  B.onMatch = null;
  A.send({ t: 'room.leave' });
  B.send({ t: 'room.leave' });
  await A.until((x) => x.last.lobby && !x.last.lobby.queue, 'A 回到大厅');
  assert.equal(A.last.lobby.settings.pool, 'extended', '默认使用扩展卡池');
  ADM.send({ t: 'admin.settings', settings: { pool: 'nonsense' } });
  ADM.send({ t: 'admin.settings', settings: { pool: 'ai' } });
  await ADM.until((x) => x.last.admin.settings.pool === 'ai', '后台切换到 AI 安全卡池');
  await A.until((x) => x.last.lobby.settings.pool === 'ai', '大厅看到新卡池');

  A.last.match = null;
  B.last.match = null;
  A.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  await A.until((x) => x.view && x.room.status === 'live', 'A 开局');
  await B.until((x) => x.view && x.room.status === 'live', 'B 开局');
  assert.equal(A.view.pool, 'ai', '新对局使用开局时的卡池');
  const P = E.POOLS.ai;
  assert.ok(A.view.me.cand.a.every((c) => P.normal.includes(c.k)) && A.view.me.cand.d.every((c) => P.def.includes(c.k)), '候选来自所选卡池');
  ADM.send({ t: 'admin.settings', settings: { pool: 'classic' } });
  await ADM.until((x) => x.last.admin.settings.pool === 'classic', '后台切回经典卡池');

  const scr = new Client();
  await scr.opened;
  scr.send({ t: 'hello', role: 'screen' });
  await scr.until((x) => x.last.screen && x.last.screen.settings.pool === 'classic', '大屏看到卡池');
  const tile = scr.last.screen.rooms.find((r) => r.id === A.room.id);
  assert.equal(tile.view.pool, 'ai', '进行中的对局沿用开局时的卡池');
  await scr.close();

  autoplay(A);
  autoplay(B);
  await A.until(ended, '打完 AI 安全卡池对局', 10000);
  assert.equal(A.view.pool, 'ai');

  const kb = await fetch(`http://127.0.0.1:${PORT}/kb.js`);
  assert.equal(kb.status, 200);
  assert.match(kb.headers.get('content-type'), /javascript/);
  assert.match(await kb.text(), /ArenaKB/);
  const img = await fetch(`http://127.0.0.1:${PORT}/assets/ai-cast.webp`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.equal((await img.arrayBuffer()).byteLength, fs.statSync(path.join(__dirname, '..', 'public', 'assets', 'ai-cast.webp')).size);
});

test('慢连接不积压：大厅、大屏、后台快照在确认前不再推送，确认后补发最新一帧；旧客户端照常推送', async () => {
  const count = (c, t) => c.all.filter((m) => m.t === t).length;
  const flowAdmin = new Client();
  const oldAdmin = new Client();
  const flowScreen = new Client();
  const flowTeam = new Client();
  await Promise.all([flowAdmin.opened, oldAdmin.opened, flowScreen.opened, flowTeam.opened]);
  flowAdmin.send({ t: 'hello', role: 'admin', key: KEY, flow: 1 });
  oldAdmin.send({ t: 'hello', role: 'admin', key: KEY });
  flowScreen.send({ t: 'hello', role: 'screen', flow: 1 });
  flowTeam.send({ t: 'hello', role: 'team', name: '流控队', flow: 1 });
  await Promise.all([flowAdmin.until((x) => x.last.admin, '后台'), oldAdmin.until((x) => x.last.admin, '旧后台'), flowScreen.until((x) => x.last.screen, '大屏'), flowTeam.until((x) => x.last.lobby, '队伍')]);
  // 不回确认，期间陆续有 5 支队伍加入（每次都让大厅、大屏、后台变脏）
  const made = [];
  for (let i = 0; i < 5; i++) {
    made.push(await team('流控测试 ' + i));
    await new Promise((r) => setTimeout(r, 400));
  }
  // 进门一帧 + 变化后一帧，之后在确认前不再推送；旧客户端每次变化都推
  assert.equal(count(flowAdmin, 'admin'), 2);
  assert.equal(count(flowScreen, 'screen'), 2);
  assert.equal(count(flowTeam, 'lobby'), 2);
  assert.ok(count(oldAdmin, 'admin') >= 6, '旧客户端照常推送：' + count(oldAdmin, 'admin'));
  // 回确认后下一拍补发一帧，内容是最新状态
  for (const c of [flowAdmin, flowScreen, flowTeam]) c.send({ t: 'ack' });
  await flowAdmin.until((x) => count(x, 'admin') === 3, '后台确认后补发');
  await flowScreen.until((x) => count(x, 'screen') === 3, '大屏确认后补发');
  await flowTeam.until((x) => count(x, 'lobby') === 3, '大厅确认后补发');
  assert.ok(flowAdmin.last.admin.teams.some((t) => t.name === '流控测试 4'), '补发的是最新状态');
  assert.equal(flowScreen.last.screen.teams, flowAdmin.last.admin.teams.length);
  assert.deepEqual([flowAdmin, flowScreen, flowTeam].flatMap((c) => c.errors), []);
  for (const c of [flowAdmin, oldAdmin, flowScreen, flowTeam, ...made]) await c.close();
});

test('静态资源缓存：页面和脚本每次向服务器确认（没变返回 304、不重传），立绘和 3D 模型允许缓存 1 小时', async () => {
  const base = `http://127.0.0.1:${PORT}`;
  const glb = await fetch(base + '/assets/3d/models/sun.glb');
  assert.equal(glb.headers.get('content-type'), 'model/gltf-binary', '3D 模型按 glTF 二进制类型返回');
  assert.equal(Buffer.from(await glb.arrayBuffer()).subarray(0, 4).toString('latin1'), 'glTF');
  for (const [p, cc] of [['/', 'no-cache'], ['/screen', 'no-cache'], ['/kb.js', 'no-cache'], ['/assets/ai-cast.webp', 'public, max-age=3600'], ['/assets/3d/models/sun.glb', 'public, max-age=3600']]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    const size = (await r.arrayBuffer()).byteLength;
    const tag = r.headers.get('etag');
    assert.match(tag || '', /^W\/".+"$/, p + ' 应带 ETag');
    assert.equal(r.headers.get('cache-control'), cc, p);
    const same = await fetch(base + p, { headers: { 'If-None-Match': tag } });
    assert.equal(same.status, 304, p + ' 没变时返回 304');
    assert.equal((await same.arrayBuffer()).byteLength, 0, p + ' 304 不带正文');
    const old = await fetch(base + p, { headers: { 'If-None-Match': 'W/"old", ' + 'W/"older"' } });
    assert.equal(old.status, 200, p + ' 标签不符时照常返回');
    assert.equal((await old.arrayBuffer()).byteLength, size);
  }
  const miss = await fetch(base + '/assets/');
  assert.equal(miss.status, 404, '目录不当文件返回');
  await miss.arrayBuffer();
});

test('外网访问：经代理按真实来源 IP 计数；后台口令、队伍凭据、房间码防暴力尝试；本机直连不受限', async () => {
  // 代理会把真实 IP 追加在 X-Forwarded-For 末尾；最前面的地址客户端可以随便填，服务器不认
  const via = (ip, fake = '10.9.9.9') => ({ 'X-Forwarded-For': `${fake}, ${ip}` });
  const auths = (x) => x.all.filter((m) => m.t === 'auth').length;

  const bad = new Client(via('203.0.113.7'));
  await bad.opened;
  for (let i = 1; i <= 5; i++) {
    bad.send({ t: 'hello', role: 'admin', key: 'guess-' + i });
    await bad.until((x) => auths(x) === i, `第 ${i} 次错误口令`);
  }
  assert.match(bad.last.auth.msg, /尝试次数过多/, '错 5 次后锁定');
  bad.send({ t: 'hello', role: 'admin', key: KEY });
  await bad.until((x) => auths(x) === 6, '锁定期内再试');
  assert.match(bad.last.auth.msg, /尝试次数过多/, '锁定期内正确口令也进不去');
  assert.equal(bad.last.admin, undefined, '锁定期间不下发后台数据');
  await bad.close();

  const spoof = new Client(via('203.0.113.7', '198.51.100.1'));
  await spoof.opened;
  spoof.send({ t: 'hello', role: 'admin', key: KEY });
  await spoof.until((x) => x.last.auth, '改写最前面的转发地址');
  assert.match(spoof.last.auth.msg, /尝试次数过多/, '伪造转发头换不掉真实来源');
  await spoof.close();
  const locked = await fetch(`http://127.0.0.1:${PORT}/api/export/board.csv`, { headers: Object.assign({ 'x-admin-key': KEY }, via('203.0.113.7')) });
  assert.equal(locked.status, 429, '导出接口同样锁定');

  const other = new Client(via('203.0.113.8'));
  await other.opened;
  other.send({ t: 'hello', role: 'admin', key: KEY });
  await other.until((x) => x.last.admin, '其他来源照常登录后台');
  await other.close();

  // 队伍凭据：同一来源错 30 次锁定；锁定期间令牌（长随机串）登录不受影响
  const cr = new Client(via('203.0.113.20'));
  await cr.opened;
  for (let i = 0; i < 30; i++) cr.send({ t: 'hello', role: 'team', cred: 'ZZZZZ' + (i % 2) });
  await cr.until((x) => auths(x) === 30, '30 次错误凭据');
  assert.match(cr.last.auth.msg, /尝试次数过多/);
  cr.send({ t: 'hello', role: 'team', cred: A.last.welcome.team.cred });
  await cr.until((x) => auths(x) === 31, '锁定期间用正确凭据');
  assert.match(cr.last.auth.msg, /尝试次数过多/);
  assert.equal(cr.last.welcome, undefined);
  cr.send({ t: 'hello', role: 'team', token: A.token });
  await cr.until((x) => x.last.welcome, '令牌登录不受凭据锁定影响');
  await cr.close();

  // 房间码：同一来源错 30 次锁定
  const g = new Client(via('203.0.113.30'));
  await g.opened;
  g.send({ t: 'hello', role: 'team', name: '外网测试队' });
  await g.until((x) => x.last.welcome && x.last.lobby, '经代理注册队伍');
  for (let i = 0; i < 30; i++) g.send({ t: 'room.join', code: 'x' + i });
  await g.until((x) => x.errors.length === 30, '30 次错误房间码');
  assert.match(g.errors[0], /房间码不存在/);
  assert.match(g.errors[29], /尝试次数过多/);
  await g.close();

  // 带其他转发头（没有 X-Forwarded-For）也按外网访问处理，照样计数
  const cf = new Client({ 'CF-Connecting-IP': '203.0.113.40' });
  await cf.opened;
  for (let i = 1; i <= 5; i++) {
    cf.send({ t: 'hello', role: 'admin', key: 'guess-' + i });
    await cf.until((x) => auths(x) === i, `转发头第 ${i} 次错误口令`);
  }
  assert.match(cf.last.auth.msg, /尝试次数过多/, '只带 CF-Connecting-IP 也不算本机直连');
  await cf.close();

  // 本机直连（主办方，没有转发头）不计数，审计记录真实来源 IP
  const local = new Client();
  await local.opened;
  for (let i = 0; i < 6; i++) local.send({ t: 'hello', role: 'admin', key: 'typo' });
  local.send({ t: 'hello', role: 'admin', key: KEY });
  await local.until((x) => x.last.admin, '本机直连输错多次仍可登录');
  const log = local.last.admin.audit;
  assert.ok(log.some((e) => e.ev === 'admin.locked' && e.ip === '203.0.113.7'), '审计记下锁定和真实 IP');
  assert.ok(log.some((e) => e.ev === 'login.locked' && e.ip === '203.0.113.20'));
  assert.ok(log.some((e) => e.ev === 'team.login' && e.team === '外网测试队' && e.ip === '203.0.113.30'));
  await local.close();
});

test('外网部署选项：固定公网地址、cloudflared 临时地址自动上大屏、隐藏形象', { skip: process.platform === 'win32' && '假 cloudflared 用 shebang 脚本，Windows 跳过' }, async () => {
  const port = PORT + 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-arena-online-'));
  // 假 cloudflared：先报一条带 api 地址的错误（不能被当成入口），再给出临时地址，然后常驻
  const fake = path.join(dir, 'fake-cloudflared');
  fs.writeFileSync(fake, `#!${process.execPath}
require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'args.json'))}, JSON.stringify({ args: process.argv.slice(2), pid: process.pid }));
console.error('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": retrying');
setTimeout(() => console.error('INF |  https://quiet-test-words.trycloudflare.com                      |'), 300);
setInterval(() => {}, 1000);
`);
  fs.chmodSync(fake, 0o755);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--tunnel', '--no-art'], {
    env: Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1', DATA_DIR: path.join(dir, 'data'), ADMIN_KEY: KEY, CLOUDFLARED: fake, PUBLIC_URL: ' https://arena.example.org ' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  srv.stdout.on('data', (d) => (out += d));
  srv.stderr.on('data', (d) => (out += d));
  try {
    const until = async (pred, label, ms = 6000) => {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 50))) if (pred()) return;
      throw new Error('等待超时：' + label + '\n' + out);
    };
    await until(() => out.includes('trycloudflare.com/'), '拿到临时地址');
    assert.match(out, /外网入口\s+https:\/\/quiet-test-words\.trycloudflare\.com\//);
    assert.doesNotMatch(out, /外网入口\s+https:\/\/api\./, '错误信息里的 api 地址不能当成入口');
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'));
    assert.deepEqual(run.args, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`]);

    const scr = new Client(null, port);
    await scr.opened;
    scr.send({ t: 'hello', role: 'screen' });
    await scr.until((x) => x.last.screen && x.last.screen.entry.length >= 2, '大屏收到入口地址');
    assert.deepEqual(scr.last.screen.entry.slice(0, 2), ['https://arena.example.org/', 'https://quiet-test-words.trycloudflare.com/'], '固定公网地址优先，其次临时地址');
    await scr.close();
    const t = new Client(null, port);
    await t.opened;
    t.send({ t: 'hello', role: 'team', name: '邀请链接队' });
    await t.until((x) => x.last.lobby, '队伍进入大厅');
    assert.equal(t.last.lobby.settings.entry, 'https://arena.example.org/', '大厅拿到对外入口（用于邀请链接）');
    assert.equal(t.last.lobby.settings.pub, true);
    await t.close();

    for (const u of ['/assets/ai-cast.webp', '/assets/AI-Cast.webp', '/assets//ai-cast.webp', '/assets/x/../ai-cast.webp']) {
      const img = await fetch(`http://127.0.0.1:${port}${u}`);
      assert.equal(img.status, 404, '隐藏形象时不提供对照图：' + u);
    }
    for (const u of ['/assets/chars/sun.webp', '/assets/3d/models/sun.glb', '/assets/3D/Models/SUN.glb', '/assets/3d//models/sun.glb']) {
      const r = await fetch(`http://127.0.0.1:${port}${u}`);
      assert.equal(r.status, 404, '隐藏形象时不提供角色立绘和 3D 模型：' + u);
    }
    for (const p of ['/', '/screen']) {
      const html = await (await fetch(`http://127.0.0.1:${port}${p}`)).text();
      assert.ok(html.includes('--sheet:none') && !html.includes('url(assets/ai-cast.webp)'), p + ' 不再引用对照图');
    }
    // 隐藏形象时页面内容不同，ETag 也不同：浏览器不会拿显示形象时缓存的页面来用
    const tagOf = async (p) => {
      const r = await fetch(`http://127.0.0.1:${p}/`);
      await r.arrayBuffer();
      return r.headers.get('etag');
    };
    assert.notEqual(await tagOf(port), await tagOf(PORT));
    assert.ok((await (await fetch(`http://127.0.0.1:${port}/admin`)).text()).includes('CYBER ARENA'));
    srv.kill('SIGTERM');
    await new Promise((r) => srv.once('exit', r));
    await until(() => {
      try {
        process.kill(run.pid, 0);
        return false;
      } catch (e) {
        return true;
      }
    }, '服务器退出时一并关闭隧道进程');
  } finally {
    if (srv.exitCode === null) srv.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
