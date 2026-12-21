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
  for (const c of all) for (const m of c.all.filter((x) => x.t === 'match' && x.view.fmt === 'duo')) m.view.me.chars.forEach((ch) => ch.atk.concat(ch.def, ch.fn).forEach((z) => own.add(z.id)));
  assert.ok(own.size > 0);
  for (const m of screen.all.filter((x) => x.t === 'screen')) {
    const s = JSON.stringify(m);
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

// 两名队员可由同一台设备代操。测试用独立房间，不依赖前序比赛的阵容或场次。
async function ruleRoom(t, name) {
  const adm = await admin();
  const blue = await team(name + '蓝队');
  const red = await team(name + '红队');
  const screen = new Client();
  await screen.opened;
  screen.send({ t: 'hello', role: 'screen' });
  t.after(async () => {
    for (const c of [screen, blue, red, adm]) await c.close();
  });
  const cmd = async (action, opts = {}) => {
    const from = adm.all.length;
    adm.send({ t: 'admin.' + action, ...opts });
    const reply = await adm.until((x) => x.all.slice(from).find((m) => m.t === 'admin.result'), action);
    assert.ok(reply.ok, reply.err);
  };
  await cmd('match', { a: blue.id, b: red.id, mode: 'formal' });
  for (const c of [blue, red]) await c.until((x) => x.room && x.room.status === 'live', '正式开赛');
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

test('2V2 联机扣除算力后对手和大屏立即看到余额', async (t) => {
  const { blue, red, screen, cmd, room } = await ruleRoom(t, '算力');
  const ch = blue.view.me.chars[0];
  const card = ch.atk[0];
  const cp = ch.cp - D.costOf(card.k);
  blue.send({ t: 'act', room, seq: blue.view.seq, action: { kind: 'attack', seat: 0, id: card.id, target: 0 } });
  await red.until((x) => x.view.op.chars[0].cp === cp, '对手看到扣除后的算力');
  await screen.until((x) => x.last.screen.rooms.some((r) => r.id === room && r.view.teams[0].chars[0].cp === cp), '大屏算力同步');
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
  await red.until((x) => x.room.seats.every(Boolean), '对手两台设备就位');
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
