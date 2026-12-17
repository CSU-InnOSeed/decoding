// 2V2 组队联机验收：真实启动服务器，一队用两台设备（各操控一名队员），一队用一台设备同时操控两名队员
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../shared/engine.js');
const D = require('../shared/duo.js');

if (typeof WebSocket !== 'function') {
  test('联机测试需要 Node.js 22 及以上（内置 WebSocket 客户端）', { skip: true }, () => {});
  return;
}

const PORT = 23000 + Math.floor(Math.random() * 3000);
const KEY = 'test-admin-key';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-arena-duo-'));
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
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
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
  get you() {
    return this.last.match ? this.last.match.you : -1;
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

async function team(name, token, seat) {
  const c = new Client();
  await c.opened;
  const hello = token ? { t: 'hello', role: 'team', token, flow: 0 } : { t: 'hello', role: 'team', name };
  if (seat !== undefined) hello.seat = seat;
  c.send(hello);
  await c.until((x) => x.last.welcome && x.last.lobby, '登录 ' + (name || '令牌'));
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
const errAfter = (c, n, re, label) => c.until((x) => x.errors.length > n && re.test(x.errors[x.errors.length - 1]), label);

// 2V2 机器人：只替本设备能操控的队员出牌（自己认领的座位，或者没人认领的座位）
function mine(m, seat) {
  return m.you === seat || !m.room.seats[seat];
}
function decide(v, seat) {
  const ch = v.me.chars[seat];
  if (!ch || !ch.alive || ch.lock || v.phase === 'end') return null;
  if (v.phase === 'draw') {
    const c = ch.offer.find((z) => (E.CARDS[z.k].type === 'attack' ? ch.atk : ch.def).length < D.HAND_MAX);
    return c ? { kind: 'draw', seat, id: c.id } : null;
  }
  if (v.phase === 'attack') {
    const foe = v.op.chars.filter((c) => c.alive)[0];
    return ch.atk.length && foe ? { kind: 'attack', seat, id: ch.atk[0].id, target: foe.seat } : { kind: 'attack', seat, pass: true };
  }
  if (v.phase === 'defense') {
    for (const x of (v.reveal ? v.reveal.atk : []).filter((z) => z.from === 'op')) {
      const d = ch.def.filter((c) => E.eff(c.k, x.k) > 0).sort((p, q) => E.eff(q.k, x.k) - E.eff(p.k, x.k))[0];
      if (d) return { kind: 'defense', seat, id: d.id, target: x.to };
    }
    return { kind: 'defense', seat, pass: true };
  }
  if (v.phase === 'result') return { kind: 'ready', seat };
  return null;
}
function autoplay(c, stopAt) {
  const sent = new Set();
  c.onMatch = (m) => {
    const v = m.view;
    if (m.room.status !== 'live' || !v || (stopAt && stopAt(v))) return;
    for (const seat of [0, 1]) {
      if (!mine(m, seat)) continue;
      const a = decide(v, seat);
      const key = `${m.room.id}:${v.seq}:${seat}`;
      if (!a || sent.has(key)) continue;
      sent.add(key);
      c.send({ t: 'act', room: m.room.id, seq: v.seq, action: a });
    }
  };
  if (c.last.match) c.onMatch(c.last.match);
}
const ended = (c) => c.view && c.view.phase === 'end' && c.room.status === 'ended';
const AI_WORDS = /GLM|GPT|Gemini|Claude|Kimi|Qwen|DeepSeek|Grok|OpenAI|Anthropic|智谱|通义|月之暗面|深度求索|xAI/i;
function assertPrivate(v) {
  for (const ch of v.op.chars) {
    assert.equal(ch.atk, undefined, '对手区域不含攻击手牌');
    assert.equal(ch.def, undefined, '对手区域不含防御手牌');
    assert.equal(ch.aim, undefined, '对手区域不含出牌意向');
    assert.equal(ch.lock, undefined, '对手区域不含已锁定的选择');
  }
  assert.ok(!JSON.stringify(v.op).includes('"id"'), '对手区域不得包含卡牌实例');
  assert.ok(!AI_WORDS.test(JSON.stringify(v)), '对局数据不出现 AI 名称');
}

let A1; // 蓝鲸队 · 设备一（队员 A）
let A2; // 蓝鲸队 · 设备二（队员 B）
let B; // 赤狐队 · 一台设备操控两名队员
let ADM;

test.before(start);
test.after(async () => {
  for (const c of [A1, A2, B, ADM]) if (c) c.ws.close();
  await stop();
  fs.rmSync(DIR, { recursive: true, force: true });
});

test('2V2 座位与阵容：两台设备各认领一名队员；同队角色不重复；只能替自己或空着的位置选；锁定后不能改', async () => {
  ADM = await admin();
  assert.equal(ADM.last.admin.settings.format, 'duo', '新活动默认 2V2 组队赛制');
  A1 = await team('蓝鲸队');
  assert.equal(A1.last.lobby.seat, 0, '第一台设备是队员 A');
  assert.deepEqual(A1.last.lobby.team.lineup, ['', '']);
  assert.equal(A1.last.lobby.settings.format, 'duo');
  A2 = await team('', A1.token);
  assert.equal(A2.last.lobby.seat, 1, '第二台设备是队员 B');
  await A1.until((x) => x.last.lobby.seats[0] && x.last.lobby.seats[1], '队友上线后座位都被认领');
  const extra = await team('', A1.token);
  assert.equal(extra.last.lobby.seat, -1, '第三台设备不占座位，只能观战和看手牌');
  extra.send({ t: 'lineup', seat: 0, cid: 'moon' });
  await errAfter(extra, 0, /队友的设备/, '没有座位的设备不能替已认领的位置选角色');
  await extra.close();

  let n = A1.errors.length;
  A1.send({ t: 'lineup', seat: 0, cid: 'fox' });
  await A1.until((x) => x.last.lobby.team.lineup[0] === 'fox', 'A 选玄夜知狐');
  A1.send({ t: 'lineup', seat: 1, cid: 'dragon' });
  await errAfter(A1, n, /队友的设备/, '队友认领的位置由队友自己选');
  n = A2.errors.length;
  A2.send({ t: 'lineup', seat: 1, cid: 'fox' });
  await errAfter(A2, n, /不能重复/, '同队不能选同一名角色');
  A2.send({ t: 'lineup', seat: 1, cid: 'unknown-unit' });
  await A2.until((x) => x.last.lobby.team.lineup[1] === '', '只接受角色编号，不接受模型名');
  n = A2.errors.length;
  A2.send({ t: 'lineupLock' });
  await errAfter(A2, n, /都选好/, '没选齐不能锁定');
  A2.send({ t: 'lineup', seat: 1, cid: 'dragon' });
  await A1.until((x) => x.last.lobby.team.lineup[1] === 'dragon', '队友的选择同步到本机');
  A2.send({ t: 'lineupLock' });
  await A1.until((x) => x.last.lobby.team.lineupLocked, '锁定阵容');
  n = A1.errors.length;
  A1.send({ t: 'lineup', seat: 0, cid: 'crown' });
  await errAfter(A1, n, /已锁定/, '锁定后不能改');
  await ADM.until((x) => x.last.admin.audit.some((e) => e.ev === 'cfg.lock' && e.team === '蓝鲸队'), '锁定写入日志');
  const row = ADM.last.admin.teams.find((t) => t.name === '蓝鲸队');
  assert.deepEqual(row.lineup, ['fox', 'dragon']);
  assert.deepEqual(row.seats, [true, true]);

  // 赤狐队只有一台设备：两个位置都能选
  B = await team('赤狐队');
  B.send({ t: 'lineup', seat: 0, cid: 'star' });
  B.send({ t: 'lineup', seat: 1, cid: 'sun' });
  await B.until((x) => x.last.lobby.team.lineup.join() === 'star,sun', '一台设备替两个位置选角色');
  assert.equal(B.last.lobby.team.lineupLocked, false);
});

test('2V2 试玩：双设备分别操控、单设备操控两人；意向只给队友；隐私视图；打满 3 轮且不计成绩', async () => {
  A1.send({ t: 'room.create', mode: 'training' });
  const code = (await A1.until((x) => x.last.lobby && x.last.lobby.waitRoom, '创建房间')).code;
  B.send({ t: 'room.join', code });
  for (const c of [A1, A2, B]) await c.until((x) => x.view && x.room.status === 'live', '开局');
  assert.equal(A1.view.fmt, 'duo');
  assert.equal(A1.room.fmt, 'duo');
  assert.equal(A1.view.rounds, 3, '试玩 3 轮');
  assert.equal(A1.view.phase, 'attack');
  assert.deepEqual([A1.you, A2.you, B.you], [0, 1, 0]);
  assert.deepEqual(A1.room.seats, [true, true]);
  assert.deepEqual(B.room.seats, [true, false], '赤狐队的队员 B 没人认领，由同一台设备操控');
  assert.deepEqual(A1.view.me.chars.map((c) => c.cid), ['fox', 'dragon']);
  assert.deepEqual(B.view.me.chars.map((c) => c.cid), ['star', 'sun'], '试玩用当前阵容（未锁定也可以）');
  for (const c of [A1, A2, B]) assertPrivate(c.view);
  assert.deepEqual(A1.view.me.chars[1].def, A2.view.me.chars[1].def, '队友之间手牌互相可见，方便配合');

  // 意向：A1 正在考虑的攻击同步给队友 A2，对手看不到
  const room = A1.room.id;
  const card = A1.view.me.chars[0].atk[0];
  A1.send({ t: 'act', room, seq: A1.view.seq, action: { kind: 'aim', seat: 0, id: card.id, target: 1 } });
  await A2.until((x) => x.view.me.chars[0].aim && x.view.me.chars[0].aim.target === 1, '队友看到出牌意向');
  assert.ok(!JSON.stringify(B.last.match).includes(`"${card.id}"`), '对手收不到意向');
  // 不能替队友已认领的队员出牌
  const n = A1.errors.length;
  A1.send({ t: 'act', room, seq: A1.view.seq, action: { kind: 'attack', seat: 1, pass: true } });
  await errAfter(A1, n, /队友的设备操作/, '不能替队友出牌');

  autoplay(A1);
  autoplay(A2);
  autoplay(B);
  for (const c of [A1, A2, B]) await c.until(ended, '打完试玩', 20000);
  for (const c of [A1, B]) for (const m of c.all.filter((x) => x.t === 'match' && x.view.fmt === 'duo')) assertPrivate(m.view);
  const f = A1.view.final;
  assert.equal(f.scored, false);
  assert.deepEqual(f.bonus, [0, 0], '试玩不计胜场奖励');
  assert.ok(A1.view.history.length >= 1 && A1.view.history.length <= 3);
  assert.equal(B.view.final.total[0], f.total[1], '双方看到的比分一致');
  await ADM.until((x) => x.last.admin.trainingCount === 1 && x.last.admin.matches.length === 0, '训练局不进入正式成绩');
  for (const c of [A1, B]) {
    c.send({ t: 'room.leave' });
    await c.until((x) => x.last.left, '回到大厅');
  }
});

test('2V2 掉线与重启：队友掉线后本机接管空出的位置；服务器重启恢复同一阶段与手牌，设备回到原座位', async () => {
  for (const c of [A1, A2, B]) {
    c.onMatch = null;
    c.last.match = null;
  }
  A1.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  for (const c of [A1, A2, B]) await c.until((x) => x.view && x.room.status === 'live', '开局');
  // 2V2 用单独的限时（一台设备可能要替两名队员出牌），经典赛制的限时不受影响
  assert.deepEqual(A1.room.timing, D.TIMING);
  assert.equal(ADM.last.admin.settings.timing.attack, E.TIMING.attack);
  const left = A1.room.deadline - A1.room.now;
  assert.ok(left > (D.TIMING.attack - 3) * 1000 && left <= D.TIMING.attack * 1000, '攻击阶段按 2V2 限时计时');
  // 队友 A2 掉线：位置空出，A1 可以接管队员 B（房间不暂停：本队仍有设备在线）
  await A2.close();
  await A1.until((x) => x.room.seats[1] === false, '队友掉线，座位空出');
  assert.equal(A1.room.status, 'live');
  const room = A1.room.id;
  const v = A1.view;
  A1.send({ t: 'act', room, seq: v.seq, action: { kind: 'attack', seat: 1, pass: true } });
  await A1.until((x) => x.view.me.chars[1].lock, '本机替掉线队友出牌');

  // 重启服务器：恢复同一阶段与手牌；A2 重新连上时回到原来的队员 B 位置
  const before = A1.view;
  await new Promise((r) => setTimeout(r, 600)); // 等存档写盘
  await stop();
  await start();
  ADM = await admin();
  A1 = await team('', A1.token, 0);
  A2 = await team('', A1.token, 1);
  B = await team('', B.token, 0);
  await A1.until((x) => x.view && x.room.status === 'live', '重连后自动恢复');
  assert.equal(A1.view.seq, before.seq, '恢复同一阶段');
  assert.deepEqual(A1.view.me.chars.map((c) => c.atk), before.me.chars.map((c) => c.atk), '手牌不变');
  assert.ok(A1.view.me.chars[1].lock, '已提交的选择保留');
  assert.equal(A2.you, 1, '设备回到原座位');
  A1.send({ t: 'room.leave' });
  await A1.until((x) => x.last.left, '退出');
  await B.until((x) => x.room.status === 'aborted', '对手收到终止');
  B.send({ t: 'room.leave' });
  await B.until((x) => x.last.left, '回到大厅');
});

test('2V2 正式开赛：未锁定阵容按当前选择补齐锁定并记录；胜场奖励入榜；大屏与后台不泄露手牌；导出含赛制与阵容', async () => {
  for (const c of [A1, A2, B]) {
    c.onMatch = null;
    c.last.match = null;
  }
  const C = await team('青松队');
  const W = await team('白鸽队');
  C.send({ t: 'lineup', seat: 0, cid: 'tide' });
  C.send({ t: 'lineup', seat: 1, cid: 'crown' });
  C.send({ t: 'lineupLock' });
  await C.until((x) => x.last.lobby.team.lineupLocked, '青松队锁定');
  const n = W.errors.length;
  W.send({ t: 'queue', mode: 'formal' });
  await errAfter(W, n, /角色阵容/, '未锁定阵容不能排正式比赛');

  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  await screen.until((x) => x.last.screen, '大屏连接');

  ADM.send({ t: 'admin.plan', mode: 'formal' });
  const plan = await ADM.until((x) => x.last['admin.result'] && x.last['admin.result'].plan, '配对预览');
  assert.equal(plan.pairs.length, 2);
  assert.deepEqual(plan.unlocked.sort(), ['白鸽队', '赤狐队'].sort());
  const all = [A1, A2, B, C, W];
  ADM.send({ t: 'admin.stage', mode: 'formal' });
  for (const c of all) await c.until((x) => x.view && x.view.mode === 'formal' && x.room.stage === 1, '正式开赛');
  assert.deepEqual(W.view.me.chars.map((c) => c.cid), D.DEFAULT_LINEUP, '空阵容按攻击担当 + 防御担当补齐');
  assert.deepEqual(B.view.me.chars.map((c) => c.cid), ['star', 'sun'], '已选未锁定：按当前选择锁定');
  assert.equal(A1.view.rounds, 5);
  await ADM.until((x) => x.last.admin.audit.some((e) => e.ev === 'cfg.default' && e.team === '白鸽队'), '默认补齐写入日志');
  await screen.until((x) => x.last.screen.rooms.filter((r) => r.view.fmt === 'duo').length === 2, '大屏显示两组 2V2');

  all.forEach((c) => autoplay(c));
  for (const c of all) await c.until(ended, '打完正式比赛', 30000);
  await ADM.until((x) => x.last.admin.matches.length === 2 && x.last.admin.board.length === 4, '成绩入榜');
  const snap = ADM.last.admin;
  for (const m of snap.matches) {
    assert.equal(m.fmt, 'duo');
    if (m.win >= 0) assert.equal(m.total[m.win], m.base[m.win] + 3, '胜方获得一次胜场奖励');
  }
  assert.ok(snap.teams.find((t) => t.name === '白鸽队').lineupDefaulted);

  // 大屏只含公开信息：没有任何手牌实例、意向和选择
  const own = new Set();
  for (const c of all) for (const m of c.all.filter((x) => x.t === 'match' && x.view.fmt === 'duo')) m.view.me.chars.forEach((ch) => ch.atk.concat(ch.def).forEach((z) => own.add(z.id)));
  assert.ok(own.size > 0);
  for (const m of screen.all.filter((x) => x.t === 'screen')) {
    const s = JSON.stringify(m);
    assert.ok(!/"(aim|lock|intel|atk|def)":/.test(s.replace(/"counts":\{"atk":\d+,"def":\d+\}/g, '')), '大屏不含私有字段');
    for (const id of own) assert.ok(!s.includes(`"${id}"`), '大屏不含手牌实例');
    assert.ok(!AI_WORDS.test(s), '大屏不出现 AI 名称');
  }
  const csv = await (await fetch(`http://127.0.0.1:${PORT}/api/export/matches.csv`, { headers: { 'x-admin-key': KEY } })).text();
  assert.match(csv, /2V2 组队/);
  assert.match(csv, /玄夜知狐 \+ 白龙司书/);
  const json = JSON.parse(await (await fetch(`http://127.0.0.1:${PORT}/api/export/data.json`, { headers: { 'x-admin-key': KEY } })).text());
  assert.deepEqual(json.teams.find((t) => t.name === '蓝鲸队').lineup, ['fox', 'dragon']);
  await screen.close();
  for (const c of [C, W]) await c.close();
});
