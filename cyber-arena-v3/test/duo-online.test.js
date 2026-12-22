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

async function team(name, token, seat, dev) {
  const c = new Client();
  await c.opened;
  const hello = token ? { t: 'hello', role: 'team', token, flow: 0 } : { t: 'hello', role: 'team', name };
  if (seat !== undefined) hello.seat = seat;
  if (dev !== undefined) hello.dev = dev;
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
  return (m.you === 0 || m.you === 1) && (m.you === seat || !m.room.seats[seat]);
}
function choose(c, seat, cid) {
  c.send({ t: 'act', room: c.room.id, seq: c.view.seq, action: { kind: 'pick', seat, cid } });
}
async function confirmPicks(...clients) {
  for (const c of clients) {
    assert.equal(c.view.phase, 'pick');
    const ids = D.normLineup(c.view.me.pick.cid);
    for (const seat of [0, 1]) if (mine(c.last.match, seat) && !c.view.me.pick.ready[seat]) choose(c, seat, ids[seat]);
  }
  for (const c of clients) await c.until((x) => x.view.phase === 'attack', '四人确认后提前进入第 1 轮');
}
function decide(v, seat) {
  if (v.phase === 'pick') return v.me.pick.ready[seat] ? null : { kind: 'pick', seat, cid: D.normLineup(v.me.pick.cid)[seat] };
  const ch = v.me.chars[seat];
  if (!ch || !ch.alive || ch.lock || v.phase === 'end') return null;
  if (v.phase === 'draw') {
    const c = ch.offer.find((z) => (E.CARDS[z.k].type === 'attack' ? ch.atk : ch.def).length < D.HAND_MAX);
    return c ? { kind: 'draw', seat, id: c.id } : null;
  }
  if (v.phase === 'attack') {
    const foe = v.op.chars.find((c) => c.alive && c.seat !== v.me.noFocus);
    const card = ch.atk.find((c) => D.costOf(c.k) <= ch.cp);
    return card && foe ? { kind: 'attack', seat, id: card.id, target: foe.seat } : { kind: 'attack', seat, pass: true };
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

test('2V2 大厅分配队员、观战和无席位置，旧版选角与锁阵容消息被拒绝', async () => {
  ADM = await admin();
  assert.equal(ADM.last.admin.settings.format, 'duo', '新活动默认 2V2 组队赛制');
  A1 = await team('蓝鲸队');
  assert.equal(A1.last.lobby.seat, 0, '第一台设备是队员 A');
  assert.deepEqual(A1.last.lobby.team.lineup, ['', '']);
  assert.equal(A1.last.lobby.settings.format, 'duo');
  A2 = await team('', A1.token);
  assert.equal(A2.last.lobby.seat, 1, '第二台设备是队员 B');
  await A1.until((x) => x.last.lobby.seats[0] && x.last.lobby.seats[1], '队友上线后座位都被认领');
  const before = A1.errors.length;
  A1.send({ t: 'seat', seat: 2 });
  await errAfter(A1, before, /观战席/, '只有两台设备时不能改为观战');
  const extra = await team('', A1.token);
  assert.equal(extra.last.lobby.seat, 2);
  assert.deepEqual(extra.last.lobby.seats, [true, true, true]);
  assert.deepEqual(extra.last.lobby.seatNames, ['', '', '']);
  const fourth = await team('', A1.token, 2);
  assert.equal(fourth.last.lobby.seat, -1);
  for (const c of [A1, A2, extra, fourth]) {
    const n = c.errors.length;
    c.send({ t: 'lineup', seat: 0, cid: 'moon' });
    await errAfter(c, n, /角色改为每场开赛后选择/, '大厅不能选角色');
    c.send({ t: 'lineupLock' });
    await errAfter(c, n + 1, /角色改为每场开赛后选择/, '大厅不能锁阵容');
  }
  fourth.send({ t: 'seat', seat: 2 });
  await errAfter(fourth, 2, /观战席/, '不能挤占观战席');
  await fourth.close();
  await extra.close();

  await A1.until((x) => !x.last.lobby.seats[2], '观战设备离线');
  assert.deepEqual(A1.last.lobby.team.lineup, ['', '']);
  assert.ok(!('lineupLocked' in A1.last.lobby.team));
  B = await team('赤狐队');
});

test('2V2 试玩：双设备分别操控、单设备操控两人；意向只给队友；隐私视图；打满 3 轮且不计成绩', async () => {
  A1.send({ t: 'room.create', mode: 'training' });
  const code = (await A1.until((x) => x.last.lobby && x.last.lobby.waitRoom, '创建房间')).code;
  B.send({ t: 'room.join', code });
  for (const c of [A1, A2, B]) await c.until((x) => x.view && x.room.status === 'live', '开局');
  assert.equal(A1.view.fmt, 'duo');
  assert.equal(A1.room.fmt, 'duo');
  assert.equal(A1.view.rounds, 3, '试玩 3 轮');
  assert.equal(A1.view.phase, 'pick');
  assert.deepEqual(A1.view.me.pick, { cid: ['', ''], ready: [false, false] });
  assert.deepEqual(B.view.op.pick, { ready: [false, false] });
  const before = A1.errors.length;
  choose(A1, 1, 'dragon');
  await errAfter(A1, before, /队友的设备操作/, '不能替已就席的队友选角');
  choose(A1, 0, 'tide');
  await A2.until((x) => x.view.me.pick.cid[0] === 'tide', '队友看到选角');
  await B.until((x) => x.view.op.pick.ready[0], '对手看到首次确认');
  const from = B.all.length;
  choose(A1, 0, 'fox');
  await A2.until((x) => x.view.me.pick.cid[0] === 'fox', '换人只同步本队');
  B.send({ t: 'ping' });
  await B.until((x) => x.last.pong, '已收到此前的全部消息');
  assert.ok(!B.all.slice(from).some((m) => m.t === 'match'), '换人未触发对手推送');
  const prev = A2.errors.length;
  choose(A2, 1, 'fox');
  await errAfter(A2, prev, /同队不能重复/, '重复角色被拒');
  choose(A2, 1, 'dragon');
  await B.until((x) => x.view.op.pick.ready.every(Boolean), '对手看到两人都确认');
  for (const m of B.all.filter((x) => x.t === 'match')) {
    assert.doesNotMatch(JSON.stringify(m.view.op), /"cid"/);
    assert.doesNotMatch(JSON.stringify(m), /"fox"|"tide"|"dragon"/);
  }
  choose(B, 0, 'star');
  choose(B, 1, 'sun');
  for (const c of [A1, A2, B]) await c.until((x) => x.view.phase === 'attack', '提前揭晓并发牌');
  assert.deepEqual(B.errors, []);
  assert.deepEqual([A1.you, A2.you, B.you], [0, 1, 0]);
  assert.deepEqual(A1.room.seats, [true, true, false]);
  assert.deepEqual(B.room.seats, [true, false, false], '赤狐队的队员 B 没人认领，由同一台设备操控');
  assert.deepEqual(A1.view.me.chars.map((c) => c.cid), ['fox', 'dragon']);
  assert.deepEqual(B.view.me.chars.map((c) => c.cid), ['star', 'sun'], '一台设备选好两个位置');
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
  const pickLeft = A1.room.deadline - A1.room.now;
  assert.ok(pickLeft > (D.TIMING.pick - 3) * 1000 && pickLeft <= D.TIMING.pick * 1000);
  assert.deepEqual(A1.view.me.pick, { cid: ['fox', 'dragon'], ready: [false, false] });
  assert.deepEqual(B.view.me.pick, { cid: ['star', 'sun'], ready: [false, false] });
  await confirmPicks(A1, A2, B);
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

test('2V2 正式开赛：开赛后选角超时补齐并记录；胜场奖励入榜；大屏与后台不泄露手牌；导出含赛制与阵容', async () => {
  for (const c of [A1, A2, B]) {
    c.onMatch = null;
    c.last.match = null;
  }
  const C = await team('青松队');
  const W = await team('白鸽队');
  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  await screen.until((x) => x.last.screen, '大屏连接');

  ADM.send({ t: 'admin.plan', mode: 'formal' });
  const plan = await ADM.until((x) => x.last['admin.result'] && x.last['admin.result'].plan, '配对预览');
  assert.equal(plan.pairs.length, 2);
  assert.deepEqual(plan.unlocked, []);
  const all = [A1, A2, B, C, W];
  ADM.send({ t: 'admin.stage', mode: 'formal' });
  for (const c of all) await c.until((x) => x.view && x.view.mode === 'formal' && x.room.stage === 1, '正式开赛');
  for (const c of all) assert.equal(c.view.phase, 'pick');
  choose(C, 0, 'tide');
  await C.until((x) => x.view.me.pick.ready[0], '青松队只确认第一个位置');
  const cmd = roomCommands(ADM);
  for (const room of new Set(all.map((c) => c.room.id))) await cmd('skip', { room });
  for (const c of all) await c.until((x) => x.view.phase === 'attack', '选角超时补齐');
  assert.deepEqual(W.view.me.chars.map((c) => c.cid), D.DEFAULT_LINEUP, '空阵容按攻击担当 + 防御担当补齐');
  assert.deepEqual(B.view.me.chars.map((c) => c.cid), ['star', 'sun'], '超时沿用上场角色');
  assert.equal(A1.view.rounds, 5);
  const audit = await ADM.until((x) => x.last.admin.audit.find((e) => e.ev === 'match.lineup' && e.room === C.room.id), '选角结果写入日志');
  const side = audit.teams.indexOf('青松队');
  assert.deepEqual(audit.timeouts[side], [1]);
  assert.deepEqual(audit.timeouts[1 - side], [0, 1]);
  assert.deepEqual(audit.lineups[side], D.normLineup(['tide', '']));
  await screen.until((x) => x.last.screen.rooms.filter((r) => r.view.fmt === 'duo').length === 2, '大屏显示两组 2V2');

  all.forEach((c) => autoplay(c));
  for (const c of all) await c.until(ended, '打完正式比赛', 30000);
  await ADM.until((x) => x.last.admin.matches.length === 2 && x.last.admin.board.length === 4, '成绩入榜');
  const snap = ADM.last.admin;
  for (const m of snap.matches) {
    assert.equal(m.fmt, 'duo');
    if (m.win >= 0) assert.equal(m.total[m.win], m.base[m.win] + 3, '胜方获得一次胜场奖励');
  }
  assert.ok(snap.teams.every((t) => !('lineupDefaulted' in t) && !('lineupLocked' in t)));

  // 大屏只含公开信息：没有任何手牌实例、意向和选择
  const own = new Set();
  for (const c of all) for (const m of c.all.filter((x) => x.t === 'match' && x.view.fmt === 'duo')) m.view.me.chars.forEach((ch) => ch.atk.concat(ch.def, ch.fn).forEach((z) => own.add(z.id)));
  assert.ok(own.size > 0);
  for (const m of screen.all.filter((x) => x.t === 'screen')) {
    // 公开设置的 w.intel 是威胁情报的抽取权重。单独校验整份设置，其余字段仍不得含队伍侦察情报。
    const { funcs, ...settings } = m.settings;
    assert.deepEqual(funcs, D.FUNC_DEFAULT);
    const s = JSON.stringify({ ...m, settings });
    assert.ok(!/"(aim|lock|intel|atk|def|fn|played|seeAll|traps)":/.test(s.replace(/"counts":\{"atk":\d+,"def":\d+,"fn":\d+\}/g, '').replace(/"reveal":\{"round":\d+,"atk":/g, '')), '大屏不含私有字段');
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

test('2V2 对局处置：加时、跳过阶段、让出位置给队友代操作、分数修正（只改积分）、作废并重赛', async () => {
  const adminDo = (msg, label) => {
    const from = ADM.all.length;
    ADM.send(msg);
    return ADM.until((x) => x.all.slice(from).find((m) => m.t === 'admin.result'), label);
  };
  for (const c of [A1, A2, B]) {
    c.onMatch = null;
    c.last.match = null;
  }
  assert.ok((await adminDo({ t: 'admin.settings', settings: { queues: { training: true, formal: false } } }, '打开试玩')).ok);
  for (const c of [A1, B]) {
    c.send({ t: 'room.leave' });
    await c.until((x) => x.last.left, '离开上一场的房间');
  }
  A1.send({ t: 'queue', mode: 'training' });
  B.send({ t: 'queue', mode: 'training' });
  for (const c of [A1, A2, B]) await c.until((x) => x.view && x.room.status === 'live', '开局');
  const room = A1.room.id;

  // 加时：截止时间往后推 30 秒，选手端跟着更新
  const before = A1.room.deadline;
  assert.ok((await adminDo({ t: 'admin.extend', room, sec: 30 }, '加时')).ok);
  await A1.until((x) => x.room.deadline >= before + 29000, '选手看到加时');

  // 跳过阶段：立即进入下一阶段，没提交的按超时写日志
  const phase = A1.view.phase;
  const seq = A1.view.seq;
  assert.ok((await adminDo({ t: 'admin.skip', room }, '跳过阶段')).ok);
  await A1.until((x) => x.view.seq > seq && x.view.phase !== phase, '进入下一阶段');
  await ADM.until((x) => x.last.admin.audit.some((e) => e.ev === 'admin.skip' && e.room === room), '跳过写入日志');

  // 让出位置：A2 的设备还连着，管理员把队员 B 的位置让出来，A1 就能代为操作
  assert.equal(A2.you, 1);
  assert.ok((await adminDo({ t: 'admin.freeSeat', team: A1.id, seat: 1 }, '让出位置')).ok);
  await A1.until((x) => x.room.seats[1] === false, '座位空出');
  await A2.until((x) => x.last.toast && /交给队友代为操作/.test(x.last.toast.msg), '原设备收到提示');
  assert.equal(A2.you, -1);
  const v = A1.view;
  const pass = { kind: v.phase === 'defense' ? 'defense' : v.phase === 'result' ? 'ready' : v.phase, seat: 1, pass: v.phase !== 'result' };
  A1.send({ t: 'act', room, seq: v.seq, action: pass });
  await A1.until((x) => x.view.seq !== v.seq || x.view.me.chars[1].lock, 'A1 替队员 B 操作');
  A2.send({ t: 'seat', seat: 1 });
  await A2.until((x) => x.you === 1, '原设备回来重新认领');
  assert.match((await adminDo({ t: 'admin.freeSeat', team: B.id, seat: 1 }, '空位置不能让出')).err, /没有设备占用/);
  assert.ok((await adminDo({ t: 'admin.abort', room, reason: '测试结束' }, '终止试玩')).ok);
  for (const c of [A1, B]) {
    await c.until((x) => x.room.status === 'aborted', '试玩终止');
    c.send({ t: 'room.leave' });
    await c.until((x) => x.last.left, '回到大厅');
  }

  // 分数修正：只改积分不改胜负；必须写原因，分值有范围
  const mt = ADM.last.admin.matches.find((m) => !m.void);
  const rowOf = (name) => ADM.last.admin.board.find((r) => r.name === name);
  const t0 = rowOf(mt.names[0]).total;
  assert.match((await adminDo({ t: 'admin.adjust', match: mt.id, side: 0, delta: 2, reason: '' }, '没写原因')).err, /原因/);
  assert.match((await adminDo({ t: 'admin.adjust', match: mt.id, side: 0, delta: 99, reason: '超范围' }, '超出范围')).err, /-50 到 50/);
  assert.ok((await adminDo({ t: 'admin.adjust', match: mt.id, side: 0, delta: 2, reason: '裁判判罚' }, '加分')).ok);
  await ADM.until((x) => rowOf(mt.names[0]).total === t0 + 2, '排行榜含修正');
  const m2 = ADM.last.admin.matches.find((m) => m.id === mt.id);
  assert.deepEqual(m2.adj, [2, 0]);
  assert.equal(m2.win, mt.win, '修正不改胜负');
  assert.equal(m2.adjList[0].by, '管理口令');
  assert.equal(rowOf(mt.names[0]).adj, 2);
  const csv = await (await fetch(`http://127.0.0.1:${PORT}/api/export/matches.csv`, { headers: { 'x-admin-key': KEY } })).text();
  assert.match(csv, /修正说明/);
  assert.match(csv, /裁判判罚/);

  // 作废并重赛：离线的队伍先用凭据连上；两队都在线才能重赛，同一场次立即开局
  const extra = [];
  for (const name of mt.names) {
    const t = ADM.last.admin.teams.find((x) => x.name === name);
    if (t.online) continue;
    const c = new Client();
    await c.opened;
    c.send({ t: 'hello', role: 'team', cred: t.cred });
    await c.until((x) => x.last.welcome, name + ' 用凭据连上');
    extra.push(c);
  }
  await ADM.until((x) => x.last.admin.matches.find((m) => m.id === mt.id).online.every(Boolean), '两队都在线');
  const played0 = rowOf(mt.names[0]).played;
  const r = await adminDo({ t: 'admin.rematch', match: mt.id, note: '设备故障' }, '作废并重赛');
  assert.ok(r.ok, r.err);
  await ADM.until((x) => {
    const m = x.last.admin.matches.find((y) => y.id === mt.id);
    const re = x.last.admin.rooms.find((y) => y.mode === 'formal' && ['live', 'paused'].includes(y.status) && y.names.join() === mt.names.join());
    return m.void && m.note === '设备故障' && re && re.stage === mt.stage;
  }, '原成绩作废、同一场次重赛开局');
  assert.equal((rowOf(mt.names[0]) || { played: 0 }).played, played0 - 1, '作废的成绩不再计入场次');
  await ADM.until((x) => x.last.admin.audit.some((e) => e.ev === 'admin.rematch' && e.match === mt.id), '重赛写入日志');
  const re = ADM.last.admin.rooms.find((y) => y.mode === 'formal' && ['live', 'paused'].includes(y.status));
  assert.ok((await adminDo({ t: 'admin.abort', room: re.id, reason: '测试结束' }, '终止重赛')).ok);
  for (const c of extra) await c.close();
});

test('大屏遥控与全场公告：聚焦一场、只看排行榜、倒计时；公告同时发到大屏和选手端，可以撤下', async () => {
  const adminDo = (msg, label) => {
    const from = ADM.all.length;
    ADM.send(msg);
    return ADM.until((x) => x.all.slice(from).find((m) => m.t === 'admin.result'), label);
  };
  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  await screen.until((x) => x.last.screen, '大屏连接');
  assert.equal(screen.last.screen.ctl.mode, 'auto');

  // 公告：选手端立即收到（对局中弹提示），大厅和大屏都带上；对外不带发布人
  assert.ok((await adminDo({ t: 'admin.notice', text: '第 2 场  10:30 开赛', level: 'warn' }, '发布公告')).ok);
  await A1.until((x) => x.last.notice && x.last.notice.notice && x.last.notice.notice.text === '第 2 场 10:30 开赛', '选手收到公告');
  await B.until((x) => x.last.lobby && x.last.lobby.notice && x.last.lobby.notice.level === 'warn', '大厅带公告');
  await screen.until((x) => x.last.screen.notice && x.last.screen.notice.text === '第 2 场 10:30 开赛', '大屏显示公告');
  assert.equal(screen.last.screen.notice.by, undefined);
  assert.equal(ADM.last.admin.notice.by, '管理口令', '后台看得到是谁发布的');

  // 倒计时：分钟数有范围
  assert.match((await adminDo({ t: 'admin.screen', mode: 'countdown', min: 0 }, '倒计时 0 分钟')).err, /1 到 180/);
  assert.ok((await adminDo({ t: 'admin.screen', mode: 'countdown', min: 5, title: '第 2 场开赛' }, '倒计时')).ok);
  await screen.until((x) => x.last.screen.ctl.mode === 'countdown' && x.last.screen.ctl.title === '第 2 场开赛' && x.last.screen.ctl.until > Date.now() + 4 * 60000, '大屏倒计时');

  // 只看排行榜
  assert.ok((await adminDo({ t: 'admin.screen', mode: 'board' }, '只看榜')).ok);
  await screen.until((x) => x.last.screen.ctl.mode === 'board', '大屏只看榜');

  // 聚焦一场：不存在的房间被拒；已结束的对局也能聚焦，大屏照常给出这一场
  assert.match((await adminDo({ t: 'admin.screen', mode: 'focus', room: 'NOPE' }, '聚焦不存在的房间')).err, /房间不存在/);
  // 上一场的随机配对和重赛可能清理所有旧房间，单独打完一场手动试玩供聚焦。
  const blue = await team('投屏蓝队');
  const red = await team('投屏红队');
  autoplay(blue);
  autoplay(red);
  assert.ok((await adminDo({ t: 'admin.match', mode: 'training', a: blue.id, b: red.id }, '手动试玩')).ok);
  await blue.until((x) => x.room && x.room.manual && x.room.status === 'ended', '打完手动试玩');
  const ended = await ADM.until((x) => x.last.admin.rooms.find((r) => r.id === blue.room.id && r.status === 'ended'), '后台看到已结束的手动对阵');
  assert.ok(ended.manual);
  assert.ok((await adminDo({ t: 'admin.screen', mode: 'focus', room: ended.id }, '聚焦')).ok);
  await screen.until((x) => x.last.screen.ctl.mode === 'focus' && x.last.screen.ctl.room === ended.id && x.last.screen.rooms.some((r) => r.id === ended.id && r.manual), '大屏聚焦这一场');
  await ADM.until((x) => x.last.admin.audit.some((e) => e.ev === 'admin.screen' && e.mode === 'focus'), '遥控写入日志');

  // 撤下公告、回到自动
  assert.ok((await adminDo({ t: 'admin.notice', text: '' }, '撤下公告')).ok);
  await A1.until((x) => x.last.notice && x.last.notice.notice === null, '选手端撤下');
  await screen.until((x) => x.last.screen.notice === null, '大屏撤下');
  assert.ok((await adminDo({ t: 'admin.screen', mode: 'auto' }, '回到自动')).ok);
  await screen.until((x) => x.last.screen.ctl.mode === 'auto', '大屏回到自动');
  for (const c of [blue, red, screen]) await c.close();
});

function roomCommands(adm) {
  return async (action, opts = {}) => {
    const from = adm.all.length;
    adm.send({ t: 'admin.' + action, ...opts });
    const reply = await adm.until((x) => x.all.slice(from).find((m) => m.t === 'admin.result'), action);
    assert.ok(reply.ok, reply.err);
  };
}

// 两名队员可由同一台设备代操。测试用独立房间，不依赖前序比赛的阵容或场次。
async function ruleRoom(t, name, funcs) {
  const adm = await admin();
  const blue = await team(name + '蓝队');
  const red = await team(name + '红队');
  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  t.after(async () => {
    for (const c of [screen, blue, red, adm]) await c.close();
  });
  const cmd = roomCommands(adm);
  const previous = adm.last.admin.settings.funcs;
  if (funcs) await cmd('settings', { settings: { funcs } });
  try {
    await cmd('match', { a: blue.id, b: red.id, mode: 'formal' });
  } finally {
    if (funcs) await cmd('settings', { settings: { funcs: previous } });
  }
  for (const c of [blue, red]) await c.until((x) => x.room && x.room.status === 'live', '正式开赛');
  await confirmPicks(blue, red);
  return { adm, blue, red, screen, cmd, room: blue.room.id };
}

test('2V2 防御提示设置同步到大厅、大屏、管理台和进行中及暂停的对局', async (t) => {
  const { adm, blue, red, screen, cmd, room } = await ruleRoom(t, '提示');
  const seq = blue.view.seq;
  assert.equal(adm.last.admin.settings.defHint, 'auto');
  assert.equal(blue.view.defHint, false);
  const check = async (defHint, expected) => {
    await cmd('settings', { settings: { defHint } });
    for (const c of [blue, red]) {
      await c.until((x) => x.view.defHint === expected && x.last.lobby.settings.defHint === defHint, '提示同步到对局和大厅');
      assert.equal(c.view.hint, false, '攻击牌提示不受影响');
      assert.equal(c.view.seq, seq);
    }
    await screen.until((x) => x.last.screen.settings.defHint === defHint, '大屏同步');
    await adm.until((x) => x.last.admin.settings.defHint === defHint, '后台同步');
  };
  await check('show', true);
  await cmd('settings', { settings: { defHint: '无效值' } });
  await cmd('pause', { room });
  await blue.until((x) => x.room.status === 'paused', '暂停');
  assert.equal(blue.view.defHint, true);
  await check('hide', false);
  await check('show', true);
  await cmd('resume', { room });
  await check('auto', false);
  await cmd('abort', { room });
});

test('2V2 联机功能牌仅推送本队，攻击与防御阶段对手和大屏只见轮初资源', async (t) => {
  const { blue, red, screen, cmd, room } = await ruleRoom(t, '算力', { w: { scan: 0, boost: 1, intel: 0, trap: 0, ir: 0 } });
  const live = (c) => c.last.screen.rooms.find((r) => r.id === room).view;
  const check = (ch, cp, fn) => assert.deepEqual([ch.cp, ch.counts.fn], [cp, fn]);
  const ch = blue.view.me.chars[0];
  const card = ch.atk[0];
  const cp = ch.cp - D.FUNCS.boost.cost - D.costOf(card.k);
  const act = (action) => blue.send({ t: 'act', room, seq: blue.view.seq, action: { seat: 0, ...action } });
  await screen.until((x) => live(x).phase === 'attack', '大屏进入攻击阶段');
  const from = red.all.length;
  act({ kind: 'func', id: ch.fn[0].id });
  await blue.until((x) => x.view.me.chars[0].fn.length === 0, '本队立即看到功能牌移除');
  assert.equal(blue.view.me.chars[0].cp, ch.cp - D.FUNCS.boost.cost);
  act({ kind: 'attack', id: card.id, target: 0 });
  await blue.until((x) => x.view.me.chars[0].cp === cp, '本队看到实际余额');
  await red.until((x) => x.view.op.chars[0].locked, '对手看到已锁定');
  assert.equal(red.all.slice(from).filter((m) => m.t === 'match').length, 1, '功能牌未触发额外推送');
  await screen.until((x) => live(x).teams[0].chars[0].locked, '大屏看到已锁定');
  check(red.view.op.chars[0], ch.cp, 1);
  check(live(screen).teams[0].chars[0], ch.cp, 1);
  await cmd('skip', { room });
  await red.until((x) => x.view.phase === 'defense', '对手开始防御');
  await screen.until((x) => live(x).phase === 'defense', '大屏进入防御阶段');
  check(red.view.op.chars[0], ch.cp, 1);
  check(live(screen).teams[0].chars[0], ch.cp, 1);
  await cmd('skip', { room });
  await red.until((x) => x.view.phase === 'result', '对手看到结算');
  await screen.until((x) => live(x).phase === 'result', '大屏显示结算');
  check(red.view.op.chars[0], cp, 0);
  check(live(screen).teams[0].chars[0], cp, 0);
  await cmd('abort', { room });
});

test('2V2 联机校验攻击方式与功能牌，跳过阶段仍保留已锁定的方式，结算前大屏不显示隐蔽牌名', async (t) => {
  const { blue, red, screen, cmd, room } = await ruleRoom(t, '方式');
  const act = (c, action) => c.send({ t: 'act', room, seq: c.view.seq, action });
  const card = blue.view.me.chars[0].atk[0];
  const action = { kind: 'attack', seat: 0, id: card.id, target: 0 };
  act(blue, { ...action, style: 1 });
  await blue.until((x) => x.errors.some((e) => e.includes('攻击方式')), '非法攻击方式被拒绝');
  act(blue, { kind: 'func', seat: 0, id: card.id });
  await blue.until((x) => x.errors.some((e) => e.includes('功能牌')), '普通牌不能当功能牌使用');
  act(blue, { ...action, style: 'covert' });
  await blue.until((x) => x.view.me.chars[0].lock.style === 'covert', '隐蔽渗透锁定');
  const mate = blue.view.me.chars[1].atk[0];
  act(blue, { kind: 'attack', seat: 1, id: mate.id, style: 'lateral' });
  await blue.until((x) => x.view.me.chars[1].lock.style === 'lateral', '横向移动无需选路');
  const ch = red.view.me.chars.find((c) => D.FUNCS[c.fn[0].k].phase === 'attack');
  if (ch) {
    const f = ch.fn[0];
    act(red, { kind: 'func', seat: ch.seat, id: f.id, target: f.k === 'scan' ? 0 : undefined });
    await red.until((x) => x.view.me.played.some((a) => a.k === f.k), '功能牌生效');
    assert.equal(red.view.me.chars[ch.seat].lock, null);
    assert.equal(red.view.me.chars[ch.seat].cp, ch.cp - D.FUNCS[f.k].cost);
  }
  await cmd('skip', { room });
  const live = (x) => x.last.screen.rooms.find((r) => r.id === room).view;
  await red.until((x) => x.view.phase === 'defense', '防御开始');
  await screen.until((x) => live(x).phase === 'defense', '大屏进入防御');
  for (const v of [red.view, live(screen)]) {
    assert.deepEqual(v.reveal.atk.map((x) => x.style), ['covert', 'lateral', 'lateral']);
    assert.equal(v.reveal.atk[0].k, '');
    assert.deepEqual(v.history, []);
  }
  assert.match(red.view.log[0].txt, /一路未知攻击/);
  await cmd('skip', { room });
  await screen.until((x) => live(x).phase === 'result', '结算揭晓');
  assert.equal(live(screen).reveal.atk[0].k, card.k);
  await red.until((x) => x.view.history[0].atk[0].k === card.k, '出牌记录揭晓');
  assert.equal(red.view.history[0].fn.length, ch ? 1 : 0);
  assert.deepEqual(red.errors, []);
  await cmd('abort', { room });
});

test('2V2 对方一台设备代操两名角色时仍然限制连续集火', async (t) => {
  const { blue, red, cmd, room } = await ruleRoom(t, '集火');
  const second = await team('', red.token, 1);
  t.after(() => second.close());
  await red.until((x) => x.room.seats.slice(0, 2).every(Boolean), '对手两台设备就位');
  const attack = (seat, target = 0) => {
    const ch = blue.view.me.chars[seat];
    const card = ch.atk.find((c) => D.costOf(c.k) <= ch.cp);
    blue.send({ t: 'act', room, seq: blue.view.seq, action: { kind: 'attack', seat, id: card.id, target } });
    return ch.cp - D.costOf(card.k);
  };
  attack(0);
  attack(1);
  await blue.until((x) => x.view.me.chars.every((ch) => ch.lock), '首轮集火锁定');
  for (let i = 0; i < 4 && !(blue.view.round === 2 && blue.view.phase === 'attack'); i++) {
    const seq = blue.view.seq;
    await cmd('skip', { room });
    await blue.until((x) => x.view.seq > seq, '推进到第二轮');
  }
  assert.equal(blue.view.me.noFocus, 0);
  attack(0);
  await blue.until((x) => x.view.me.chars[0].lock, '第一人仍可选上一轮的目标');
  const before = blue.view.me.chars[1].cp;
  const errors = blue.errors.length;
  attack(1);
  await errAfter(blue, errors, /上一轮你们已经集火过/, '重复集火被拒');
  await second.close();
  await red.until((x) => x.room.seats[0] && !x.room.seats[1], '对手只剩一台设备');
  assert.ok(red.view.me.chars.every((ch) => ch.alive));
  // 由剩下的设备替第二个角色提交，等蓝方收到新视图再检查限制。
  red.send({ t: 'act', room, seq: red.view.seq, action: { kind: 'attack', seat: 1, pass: true } });
  await blue.until((x) => x.view.op.chars[1].locked, '单设备代操成功');
  assert.equal(blue.view.me.noFocus, 0);
  assert.equal(blue.view.me.chars[1].cp, before);
  const denied = blue.errors.length;
  attack(1);
  await errAfter(blue, denied, /上一轮你们已经集火过/, '只有一台设备时仍拒绝连续集火');
  const after = attack(1, 1);
  await blue.until((x) => x.view.me.chars[1].lock && x.view.me.chars[1].cp === after, '换目标后可以攻击');
  await cmd('abort', { room });
});

test('同队同设备重新登录接回原席位，旧连接收到提示并关闭，不影响异队及无效设备码', async (t) => {
  const dev = require('node:crypto').randomBytes(8).toString('hex');
  const a = await team('重连甲', undefined, 1, dev);
  const other = await team('重连乙', undefined, 0, dev);
  const b = await team('', a.token, 2, '无效');
  const watch = await team('', a.token, 2, '无效');
  const clients = [a, b, other, watch];
  t.after(async () => { for (const c of clients) await c.close(); });
  assert.equal(a.last.lobby.seat, 1);
  assert.equal(b.last.lobby.seat, 0, '空缺队员优先于观战席');
  assert.equal(watch.last.lobby.seat, 2);
  const fresh = await team('', a.token, 0, dev.toUpperCase());
  clients.push(fresh);
  assert.equal(fresh.last.lobby.seat, 1, '原席位优先于登录偏好');
  assert.deepEqual(fresh.last.lobby.seats, [true, true, true]);
  await a.until((x) => x.last.toast?.msg === '这台设备在别处重新登录了', '旧设备收到提示');
  assert.equal((await a.closed).code, 4001);
  assert.equal(other.ws.readyState, WebSocket.OPEN);
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  assert.equal(watch.ws.readyState, WebSocket.OPEN);
});

test('2V2 观战与无席设备只能看，队友可代打空位，观战员顶替上场后全队收到通知', async (t) => {
  const { adm, blue, red, cmd, room } = await ruleRoom(t, '顶替');
  const b = await team('', blue.token);
  const watcher = await team('', blue.token);
  const spare = await team('', blue.token);
  t.after(async () => { for (const c of [b, watcher, spare]) await c.close(); });
  await blue.until((x) => x.room.seats.every(Boolean), '本队三席');
  await adm.until((x) => x.last.admin.teams.find((row) => row.id === blue.id)?.seats[2], '管理台显示观战席');
  for (const c of [b, watcher, spare]) await c.until((x) => x.view, '对局同步');
  assert.deepEqual([blue.you, b.you, watcher.you, spare.you], [0, 1, 2, -1]);
  assert.deepEqual(watcher.room.seatNames, ['', '', '']);
  assert.deepEqual(blue.view, watcher.view);
  assertPrivate(watcher.view);
  const act = (c, action) => c.send({ t: 'act', room, seq: c.view.seq, action });
  for (const c of [watcher, spare]) {
    act(c, { kind: 'aim', seat: 0, id: c.view.me.chars[0].atk[0].id, target: 0 });
    act(c, { kind: 'attack', seat: 0, pass: true });
    await errAfter(c, 0, /观战席只能看和记录，不能出牌/, '非上场设备不能出牌');
    assert.equal(c.errors.length, 1, '意向被静默忽略');
  }
  await cmd('freeSeat', { team: blue.id, seat: 2 });
  await watcher.until((x) => x.you === -1 && x.last.toast?.msg.includes('观战席'), '管理员让出观战席');
  watcher.send({ t: 'seat', seat: 2 });
  await watcher.until((x) => x.you === 2, '观战席重新认领');
  await blue.close();
  await watcher.until((x) => !x.room.seats[0], '队员 A 下线');
  for (const c of [watcher, spare]) {
    act(c, { kind: 'attack', seat: 0, pass: true });
    await errAfter(c, 1, /观战席只能看和记录/, '队员离线也不能直接代打');
  }
  assert.equal(b.view.me.chars[0].aim, null);
  act(b, { kind: 'attack', seat: 0, pass: true });
  await watcher.until((x) => x.view.me.chars[0].lock?.pass, 'B 能替空位 A 操作');
  watcher.send({ t: 'seat', seat: 0 });
  const msg = '观战席顶替队员 A 上场';
  for (const c of [watcher, b, spare]) await c.until((x) => x.last.toast?.msg === msg && !x.room.seats[2], '本队看到顶替');
  assert.equal(watcher.you, 0);
  assert.ok(!red.all.some((m) => m.msg === msg));
  await cmd('skip', { room });
  await watcher.until((x) => x.view.phase === 'result', '双方超时不出牌后进入结算');
  act(watcher, { kind: 'ready', seat: 0 });
  await b.until((x) => x.view.me.chars[0].lock?.ready, '顶替队员可确认结算');
  for (const phase of ['draw', 'attack']) {
    await cmd('skip', { room });
    await watcher.until((x) => x.view.phase === phase, '进入下一轮');
  }
  const card = watcher.view.me.chars[0].atk[0];
  act(watcher, { kind: 'attack', seat: 0, id: card.id, target: 0 });
  await b.until((x) => x.view.me.chars[0].lock?.id === card.id, '顶替队员能实际出牌');
  await cmd('abort', { room });
});

test('观战记录只在本队同步，校验席位、房间、长度与频率，暂停时可增删', async (t) => {
  const { adm, blue, red, screen, cmd, room } = await ruleRoom(t, '记录');
  const b = await team('', blue.token);
  const watcher = await team('', blue.token);
  const spare = await team('', blue.token);
  const rb = await team('', red.token);
  const rw = await team('', red.token);
  t.after(async () => { for (const c of [b, watcher, spare, rb, rw]) await c.close(); });
  await rw.until((x) => x.you === 2, '红方观战席');
  await watcher.until((x) => x.you === 2, '蓝方观战席');
  const reject = async (c, data, re) => {
    const n = c.errors.length;
    c.send({ t: 'note', room, text: '本队记录', ...data });
    await errAfter(c, n, re, '拒绝不合规的记录');
  };
  for (const c of [blue, spare]) await reject(c, {}, /只有观战席/);
  await reject(watcher, { room: '其他房间' }, /对局/);
  for (const text of ['  \n\t\u0007 ', '长'.repeat(121), {}]) await reject(watcher, { text }, /120/);
  const text = '本队专属测试记录 先守左路';
  const matchCount = () => red.all.filter((x) => x.t === 'match').length;
  const before = matchCount();
  watcher.send({ t: 'note', room, text: '  本队专属测试记录\t\r\n 先守\u0000左路\u007f  ' });
  await reject(watcher, { text: '连续添加' }, /频繁/);
  for (const c of [blue, b, watcher, spare]) {
    await c.until((x) => x.last.match.notes?.[0]?.text === text, '同队所有设备收到同一条记录');
    assert.deepEqual(c.last.match.notes, blue.last.match.notes);
    assert.ok(!JSON.stringify(c.view).includes(text));
  }
  const note = blue.last.match.notes[0];
  assert.deepEqual(Object.keys(note).sort(), ['at', 'id', 'ph', 'r', 'text']);
  assert.ok(note.id && Number.isInteger(note.at));
  assert.equal(note.ph, 'attack');
  assert.equal(note.r, 1);
  assert.equal(matchCount(), before, '添加记录没有给对手推送对局');
  await reject(blue, { t: 'note.del', id: note.id }, /只有观战席/);
  await reject(rw, { t: 'note.del', id: note.id }, /不存在/);
  await cmd('pause', { room });
  await watcher.until((x) => x.room.status === 'paused', '暂停刷新');
  await screen.until((x) => x.last.screen.rooms.some((r) => r.id === room && r.status === 'paused'), '大屏刷新');
  await adm.until((x) => x.last.admin.rooms.some((r) => r.id === room && r.status === 'paused'), '管理台刷新');
  for (const c of [red, rb, rw, screen, adm]) assert.ok(!JSON.stringify(c.all).includes(text), '对手和公共快照没有本队记录');
  assert.deepEqual(red.last.match.notes, []);
  assert.ok(!JSON.stringify(screen.last.screen).includes('"seatNames"'));
  assert.ok(!JSON.stringify(adm.last.admin).includes('"seatNames"'));
  const len = matchCount();
  watcher.send({ t: 'note.del', room, id: note.id });
  await b.until((x) => x.last.match.notes.length === 0, '暂停时可删除');
  assert.equal(matchCount(), len, '删除记录没有给对手推送对局');
  await new Promise((resolve) => setTimeout(resolve, 810));
  watcher.send({ t: 'note', room, text: '字'.repeat(120) });
  await blue.until((x) => x.last.match.notes[0]?.text.length === 120, '暂停时可以写满 120 字');
  await cmd('abort', { room });
  await reject(watcher, { t: 'note.del', id: blue.last.match.notes[0].id }, /对局/);
});

test('观战记录随临时存档恢复，每队限 60 条，结算复核文件单独保存两队记录', async (t) => {
  const { blue, red, room } = await ruleRoom(t, '恢复记录');
  const teammate = await team('', blue.token);
  const watcher = await team('', blue.token);
  const clients = [teammate, watcher];
  t.after(async () => { for (const c of clients) await c.close(); });
  const text = '仅供蓝方复核的记录';
  watcher.send({ t: 'note', room, text });
  await blue.until((x) => x.last.match.notes?.[0]?.text === text, '记录落盘前已同步');
  const original = blue.last.match.notes[0];
  // Windows 的 SIGTERM 会直接终止进程，等待服务端的延迟保存完成。
  const snapshot = path.join(DIR, 'arena.json');
  for (let i = 0; i < 60; i++) {
    if (fs.existsSync(snapshot) && JSON.parse(fs.readFileSync(snapshot, 'utf8')).rooms[room]?.notes?.[0]?.length) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await stop();
  // 仅在测试专用的临时目录内补齐到 59 条，避免用真实时间等候 60 次限频。
  const file = path.join(DIR, 'arena.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const record = saved.rooms[room];
  assert.deepEqual(record.notes, [[original], []]);
  assert.ok(!JSON.stringify(D.publicView(record.state)).includes(text));
  for (let i = 1; i < 59; i++) record.notes[0].push({ ...original, id: '补入' + i, text: '占位' + i });
  fs.writeFileSync(file, JSON.stringify(saved));
  await start();
  const adm = await admin();
  const cmd = roomCommands(adm);
  const a = await team('', blue.token);
  const b = await team('', blue.token);
  const watch = await team('', blue.token, 2);
  const op = await team('', red.token);
  clients.push(adm, a, b, watch, op);
  await watch.until((x) => x.room.status === 'live', '重连恢复');
  assert.deepEqual(watch.last.match.notes[0], original);
  assert.equal(watch.last.match.notes.length, 59);
  watch.send({ t: 'note', room, text: '第六十条' });
  await b.until((x) => x.last.match.notes.length === 60, '可以写满六十条');
  watch.send({ t: 'note', room, text: '第六十一条' });
  await errAfter(watch, 0, /60 条/, '达到上限');
  for (let i = 0; i < 24 && !ended(a); i++) {
    const seq = a.view.seq;
    await cmd('skip', { room });
    await a.until((x) => x.view.seq > seq || ended(x), '推进比赛');
  }
  assert.ok(ended(a));
  await op.until(ended, '对手结算');
  assert.ok(!JSON.stringify(op.all).includes(text));
  assert.ok(!JSON.stringify(adm.all).includes(text));
  watch.send({ t: 'note', room, text: '赛后不能写' });
  await errAfter(watch, 1, /对局/, '结算后禁止添加');
  const review = path.join(DIR, 'matches', room + '.json');
  for (let i = 0; i < 60 && !fs.existsSync(review); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  const archive = JSON.parse(fs.readFileSync(review, 'utf8'));
  assert.deepEqual(archive.notes, [a.last.match.notes, []]);
  assert.equal(archive.notes[0].length, 60);
  assert.ok(!JSON.stringify(archive.summary).includes(text));
  assert.ok(!JSON.stringify(D.publicView(archive.state)).includes(text));
  assert.deepEqual(archive.summary.history[0].cp, [[[3, 0], [3, 0]], [[3, 0], [3, 0]]]);
});

test('正式房不要求锁阵容，等待中可取消，重新建房后按设置的选角限时自动揭晓', async (t) => {
  const adm = await admin();
  const blue = await team('建房蓝队');
  const red = await team('建房红队');
  t.after(async () => { for (const c of [adm, blue, red]) await c.close(); });
  const cmd = roomCommands(adm);
  await cmd('settings', { settings: { timingDuo: { pick: 5 } } });
  const create = async () => {
    blue.send({ t: 'room.create', mode: 'formal' });
    return blue.until((x) => x.last.lobby.waitRoom, '创建正式房');
  };
  const cancelled = await create();
  blue.send({ t: 'room.leave' });
  await blue.until((x) => x.last.lobby.waitRoom === null, '房主取消后回到大厅');
  red.send({ t: 'room.join', code: cancelled.code });
  await errAfter(red, 0, /房间码不存在/, '取消后原房间不能加入');
  const next = await create();
  red.send({ t: 'room.join', code: next.code });
  for (const c of [red, blue]) await c.until((x) => x.view?.phase === 'pick', '直接加入正式房并选角');
  assert.equal(blue.room.timing.pick, 5);
  assert.ok(blue.room.remaining > 0 && blue.room.remaining <= 5000);
  choose(blue, 1, 'fox');
  await blue.until((x) => x.view.me.pick.ready[1], '只确认一个位置');
  await red.until((x) => x.view.phase === 'attack', '服务器到时自行补选', 8000);
  assert.deepEqual(red.view.op.chars.map((ch) => ch.cid), D.normLineup(['', 'fox']));
  await cmd('abort', { room: red.room.id });
  await cmd('settings', { settings: { timingDuo: { pick: D.TIMING.pick } } });
});

test('正式随机匹配直接选角，观战席只读，选角重启后保留私有选择和双方进度', async (t) => {
  const adm = await admin();
  const blue = await team('选角蓝队');
  const mate = await team('', blue.token);
  const watcher = await team('', blue.token);
  const red = await team('选角红队');
  const screen = new Client();
  const clients = [adm, blue, mate, watcher, red, screen];
  t.after(async () => { for (const c of clients) await c.close(); });
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  await roomCommands(adm)('settings', { settings: { queues: { training: true, formal: true }, cfgPublic: true } });
  for (const c of [blue, red]) c.send({ t: 'queue', mode: 'formal' });
  for (const c of [blue, mate, watcher, red]) await c.until((x) => x.view?.phase === 'pick', '正式随机匹配进入选角');
  assert.equal(blue.room.mode, 'formal');
  assert.equal(watcher.you, 2);
  choose(watcher, 0, 'tide');
  await errAfter(watcher, 0, /观战席/, '不能替上场队员选角');
  choose(blue, 0, 'tide');
  await watcher.until((x) => x.view.me.pick.cid[0] === 'tide', '本队观战席可见选择');
  await red.until((x) => x.view.op.pick.ready[0], '只公开确认进度');
  const room = blue.room.id;
  const live = await screen.until((x) => x.last.screen.rooms.find((r) => r.id === room && r.view.teams.some((tm) => tm.pick.ready[0])), '大屏同步选角进度');
  assert.ok(screen.last.screen.configs.every((cfg) => !('lineup' in cfg)));
  assert.equal(screen.last.screen.ready, screen.last.screen.teams);
  assert.doesNotMatch(JSON.stringify(live), /"cid"|"tide"/);
  const active = await adm.until((x) => x.last.admin.rooms.find((r) => r.id === room && r.pick?.includes(1)), '管理台确认进度');
  assert.deepEqual(active.pick, active.names.map((name) => name === '选角蓝队' ? 1 : 0));
  assert.deepEqual(active.chars, [[], []]);
  choose(blue, 0, 'moon');
  await mate.until((x) => x.view.me.pick.cid[0] === 'moon', '已确认后更换角色');
  await stop();
  await start();
  const a = await team('', blue.token);
  const b = await team('', red.token);
  const monitor = await admin();
  clients.push(a, b, monitor);
  for (const c of [a, b]) await c.until((x) => x.room?.status === 'live', '选角阶段重启恢复');
  assert.equal(a.room.id, room);
  assert.equal(a.view.phase, 'pick');
  assert.equal(a.view.seq, 1);
  assert.deepEqual(a.view.me.pick, { cid: ['moon', ''], ready: [true, false] });
  assert.deepEqual(b.view.op.pick, { ready: [true, false] });
  for (const c of [red, b]) for (const m of c.all.filter((x) => x.t === 'match')) {
    assert.doesNotMatch(JSON.stringify(m.view.op), /"cid"/);
    assert.doesNotMatch(JSON.stringify(m), /"tide"|"moon"/);
  }
  await confirmPicks(a, b);
  const lineup = D.normLineup(['moon', '']);
  assert.deepEqual(b.view.op.chars.map((ch) => ch.cid), lineup);
  await a.until((x) => x.last.lobby.team.lineup[0] === 'moon', '揭晓后写回上场阵容');
  const log = await monitor.until((x) => x.last.admin.audit.find((e) => e.ev === 'match.lineup' && e.room === room), '完整阵容日志');
  assert.deepEqual(log.timeouts, [[], []]);
  assert.deepEqual(log.lineups[log.teams.indexOf('选角蓝队')], lineup);
  await roomCommands(monitor)('abort', { room });
});

test('跨赛制队列隔离、分榜、独立正式额度与作废恢复', async (t) => {
  const adm = await admin();
  const cmd = roomCommands(adm);
  const a = await team('分榜甲'), b = await team('分榜乙');
  t.after(async () => { for (const c of [a, b, adm]) await c.close(); });
  await cmd('settings', { settings: { maxFormal: 1, locked: false, boardPublic: true, queues: { formal: true, training: true } } });
  const choose = async (c, fmt) => {
    c.send({ t: 'format', fmt });
    await c.until(x => x.last.lobby.settings.format === fmt && !x.last.lobby.queue, '切换 ' + fmt);
  };
  await choose(a, 'classic');
  await choose(b, 'duo');
  for (const c of [a, b]) c.send({ t: 'queue', mode: 'training' });
  for (const c of [a, b]) await c.until(x => x.last.lobby.queue, '不同赛制各自等待');
  a.send({ t: 'format', fmt: 'duo' });
  await errAfter(a, 0, /取消/, '排队不能切换');
  for (const c of [a, b]) {
    c.send({ t: 'unqueue' });
    await c.until(x => !x.last.lobby.queue, '取消匹配');
    c.send({ t: 'cfgLock', cfg: { w: 0, r: 0, t: 0 } });
    await c.until(x => x.last.lobby.team.cfgLocked, '1V1 准备完成');
  }
  a.send({ t: 'room.create', mode: 'training' });
  await a.until(x => x.last.lobby.waitRoom, '等待房间码');
  const code = a.last.lobby.waitRoom.code;
  b.send({ t: 'room.join', code });
  await b.until(x => x.last['room.format']?.fmt === 'classic', '跨赛制房间必须确认');
  assert.ok(!b.room);
  await choose(b, 'classic');
  b.send({ t: 'room.join', code, fmt: 'classic' });
  await b.until(x => x.room?.fmt === 'classic', '切换后加入经典房');
  await a.until(x => x.room?.id === b.room.id, '双方进入同一房间');
  a.send({ t: 'room.leave' });
  await b.until(x => x.room.status === 'aborted', '退出试玩');
  b.send({ t: 'room.leave' });
  const rooms = {};
  for (const fmt of ['classic', 'duo']) {
    for (const c of [a, b]) {
      await choose(c, fmt);
      assert.equal(c.last.lobby.team.played, 0);
      c.send({ t: 'queue', mode: 'formal', fmt });
    }
    await a.until(x => x.room?.status === 'live', '开赛 ' + fmt);
    assert.equal(a.room.fmt, fmt);
    if (fmt === 'duo') assert.equal(a.view.phase, 'pick');
    const room = rooms[fmt] = a.room.id;
    for (let i = 0; i < 32 && a.room.status === 'live'; i++) {
      const seq = a.view.seq;
      await cmd('skip', { room });
      await a.until(x => x.view.seq !== seq || x.room.status === 'ended', '推进阶段');
    }
    for (const c of [a, b]) {
      await c.until(x => x.room.status === 'ended' && x.last.lobby.team.played === 1, '独立结算');
      c.send({ t: 'room.leave' });
    }
    const n = a.errors.length;
    a.send({ t: 'room.create', mode: 'formal' });
    await errAfter(a, n, /已满/, '本赛制已满');
  }
  const played = (x, fmt) => x.last.admin.boards[fmt].find(row => row.id === a.id)?.played || 0;
  await adm.until(x => played(x, 'classic') === 1 && played(x, 'duo') === 1, '双榜独立');
  await cmd('void', { match: rooms.classic, void: true });
  await adm.until(x => !played(x, 'classic') && played(x, 'duo') === 1, '作废只影响该榜');
  await choose(a, 'classic');
  assert.equal(a.last.lobby.team.played, 0);
});
