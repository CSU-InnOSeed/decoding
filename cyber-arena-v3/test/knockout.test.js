// 独立临时存档，走真实的管理台、选手和大屏连接。
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (typeof WebSocket !== 'function') {
  test('联机测试需要 Node.js 22 及以上', { skip: true }, () => {});
  return;
}

class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.last = {};
    this.ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      this.last[msg.t] = msg;
    });
  }
  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }
  wait(type, pred = () => true) {
    return new Promise((resolve, reject) => {
      const done = (err, msg) => {
        clearTimeout(timer);
        this.ws.removeEventListener('message', check);
        if (err) reject(err);
        else resolve(msg);
      };
      const check = () => {
        const msg = this.last[type];
        if (msg && pred(msg)) done(null, msg);
      };
      const timer = setTimeout(() => done(new Error('等待超时：' + type)), 6000);
      this.ws.addEventListener('message', check);
      check();
    });
  }
}

async function arena(t, count, funcs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-ko-'));
  const file = path.join(dir, 'arena.json');
  if (funcs) fs.writeFileSync(file, JSON.stringify({ settings: { format: 'duo', funcs } }));
  const port = 32000 + Math.floor(Math.random() * 5000);
  const key = randomUUID();
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { PORT: String(port), HOST: 'localhost', DATA_DIR: dir, ADMIN_KEY: key },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.ws.close();
    if (server.exitCode === null && !server.signalCode) {
      const stopped = once(server, 'exit');
      server.kill('SIGTERM');
      await stopped;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('启动超时')), 8000);
    server.stdout.on('data', (data) => {
      if (data.toString().includes('已启动')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('服务器退出'));
    });
  });
  async function connect(role, opts) {
    const c = new Client('ws://localhost:' + port + '/ws');
    clients.push(c);
    await once(c.ws, 'open');
    c.send({ t: 'hello', role, ...opts });
    await c.wait(role === 'team' ? 'lobby' : role);
    return c;
  }
  const admin = await connect('admin', { key });
  const screen = await connect('screen');
  const teams = [];
  for (let i = 1; i <= count; i++) teams.push(await connect('team', { name: '战队' + i }));
  const seeds = teams.map((c) => c.last.lobby.team.id);
  const snap = (pred) => admin.wait('admin', pred);
  async function cmd(action, opts = {}, err) {
    delete admin.last['admin.result'];
    admin.send({ t: 'admin.' + action, ...opts });
    const r = await admin.wait('admin.result');
    if (err) assert.match(r.err, err);
    else assert.ok(r.ok || r.plan, r.err || action);
    return r;
  }
  async function exported(kind) {
    const res = await fetch('http://localhost:' + port + '/api/export/' + kind, { headers: { 'x-admin-key': key } });
    assert.equal(res.status, 200);
    return kind === 'data.json' ? res.json() : res.text();
  }
  return { admin, screen, teams, seeds, cmd, snap, exported, file };
}

// 全部跳过会平局。指定出牌时只让一方首轮攻击一次，另一方超时不防守。
async function enterAttack(cmd, team) {
  const { room, view } = await team.wait('match', (x) => x.room.status === 'live');
  assert.equal(view.phase, 'pick');
  assert.deepEqual(view.me.chars, []);
  await cmd('skip', { room: room.id });
  return team.wait('match', (x) => x.room.id === room.id && x.view.phase === 'attack');
}

async function finish(cmd, team, attack = false) {
  let { room, view } = await enterAttack(cmd, team);
  if (attack) {
    const card = view.me.chars[0].atk[0];
    team.send({ t: 'act', room: room.id, seq: view.seq, action: { kind: 'attack', seat: 0, id: card.id, target: 0 } });
    await team.wait('match', (x) => x.view.me.chars[0].lock);
  }
  for (let i = 0; i < 24 && room.status === 'live'; i++) {
    await cmd('skip', { room: room.id });
    ({ room, view } = await team.wait('match', (x) => x.view.seq !== view.seq));
  }
  assert.equal(room.status, 'ended');
  return room.id;
}

test('功能牌设置读档和保存时规整，权重按键合并，已开房间和新开的淘汰赛各用自己的快照', async (t) => {
  const { cmd, snap, seeds, teams, screen, exported, file } = await arena(t, 4, { per: -1, w: { trap: 8, other: 1 } });
  const before = { on: true, per: 0, max: 3, from: 1, w: { scan: 1, boost: 1, intel: 1, trap: 5, ir: 1 } };
  assert.deepEqual(teams[0].last.lobby.settings.funcs, before);
  await cmd('match', { a: seeds[0], b: seeds[1], mode: 'formal' });
  const first = await enterAttack(cmd, teams[0]);
  assert.equal(first.view.funcs.per, 0);
  assert.ok(first.view.me.chars.every((ch) => !ch.fn.length));

  await cmd('settings', { settings: { funcs: { on: false, per: 9, max: 0, from: '无效', w: { scan: 0, boost: -1, other: 3 } } } });
  const interim = await snap((x) => !x.settings.funcs.on);
  assert.deepEqual(interim.settings.funcs, { on: false, per: 3, max: 1, from: 1, w: { scan: 0, boost: 0, intel: 1, trap: 5, ir: 1 } });
  await cmd('settings', { settings: { funcs: { on: true, max: 5, w: { intel: 0, ir: 0 } } } });
  const after = { on: true, per: 3, max: 5, from: 1, w: { scan: 0, boost: 0, intel: 0, trap: 5, ir: 0 } };
  const lobby = await teams[2].wait('lobby', (x) => x.settings.funcs.max === 5);
  assert.deepEqual(lobby.settings.funcs, after);
  assert.deepEqual((await exported('data.json')).settings.funcs, after);
  await cmd('koCreate', { seeds: seeds.slice(2) });
  await cmd('koStart', { m: 0 });
  const second = await enterAttack(cmd, teams[2]);
  assert.deepEqual(second.view.funcs, { on: true, per: 3, max: 5, from: 1, keys: ['trap'] });
  for (const ch of second.view.me.chars) assert.deepEqual(ch.fn.map((c) => c.k), ['trap', 'trap', 'trap']);
  const broadcast = await screen.wait('screen', (x) => x.rooms.some((r) => r.id === second.room.id));
  assert.deepEqual(broadcast.settings.funcs, after);
  for (const { room, view } of [first, second]) {
    assert.deepEqual(broadcast.rooms.find((r) => r.id === room.id).view.funcs, view.funcs);
  }

  // 只读本测试的临时存档，等服务器合并写盘后检查完整权重。
  let saved;
  for (let i = 0; i < 80; i++) {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.rooms?.[second.room.id]?.state) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(saved.settings.funcs, after);
  assert.deepEqual(saved.rooms[first.room.id].state.funcs, before);
  assert.deepEqual(saved.rooms[second.room.id].state.funcs, after);
});

test('手动批量配对先校验全表，统一计时，轮空和试玩各自计数', async (t) => {
  const { cmd, snap, seeds, teams } = await arena(t, 5);
  const [a, b, c, d, e] = seeds;
  const pairs = [[b, a], [d, c]];
  const stage = { mode: 'formal', pairs, bye: e };
  await cmd('stage', { ...stage, bye: c }, /重复.*重新预览/);
  await cmd('stage', { ...stage, pairs: [[a, b], [c]] }, /重新预览/);
  await cmd('stage', { ...stage, bye: '未知' }, /不存在.*重新预览/);
  await cmd('stage', stage);
  const s = await snap((x) => x.stage === 1);
  assert.deepEqual(s.rooms.map((r) => r.teamIds), pairs);
  assert.ok(s.rooms.every((r) => r.stage === 1));
  assert.ok(s.audit.some((x) => x.ev === 'admin.stage' && x.manual));
  assert.equal(s.teams.find((x) => x.id === e).byes, 1);
  assert.match((await teams[4].wait('toast')).msg, /轮空/);
  const deadlines = await Promise.all(teams.slice(0, 4).map(async (c) => (await c.wait('match')).room.deadline));
  assert.equal(new Set(deadlines).size, 1);
  await cmd('stage', stage, /重新预览/);
  for (const r of s.rooms) await cmd('abort', { room: r.id });
  await cmd('stage', { ...stage, mode: 'training' });
  const training = await snap((x) => x.teams.some((y) => y.tbyes));
  assert.equal(training.stage, 1);
  assert.equal(training.teams.find((x) => x.id === e).tbyes, 1);
  await cmd('endTraining');
  teams[4].ws.close();
  await snap((x) => x.teams.some((y) => y.id === e && !y.online));
  await cmd('stage', stage, /离线.*重新预览/);
  await cmd('match', { a, b: e, mode: 'formal' }, /离线/);
});

test('手动单场区分正式和试玩，检查锁分、上限、成绩修正和导出', async (t) => {
  const { cmd, snap, screen, seeds, teams, exported } = await arena(t, 2);
  const [a, b] = seeds;
  const pair = { a, b, mode: 'formal' };
  await cmd('settings', { settings: { locked: true, maxFormal: 1 } });
  await cmd('match', pair, /锁分/);
  await cmd('match', { ...pair, mode: 'training' });
  const training = (await teams[0].wait('match')).room;
  assert.ok(training.manual);
  assert.equal(training.stage, 0);
  await cmd('settings', { settings: { locked: false } });
  await cmd('match', pair, /房间/);
  await cmd('abort', { room: training.id });
  await cmd('match', { ...pair, a: b }, /重复/);
  await cmd('match', pair);
  const s = await snap((x) => x.rooms.some((r) => r.manual && r.mode === 'formal'));
  assert.equal(s.stage, 0);
  await screen.wait('screen', (x) => x.rooms.some((r) => r.manual && !r.ko && !r.stage));
  const match = await finish(cmd, teams[0]);
  await cmd('match', pair, /设置.*每队正式场次/);
  await cmd('stage', { mode: 'formal', pairs: [seeds] }, /已满.*重新预览/);
  await cmd('adjust', { match, side: 1, delta: 3, reason: '复核' });
  const record = (await snap((x) => x.matches.some((y) => y.adj[1] === 3))).matches[0];
  assert.ok(record.manual);
  assert.deepEqual(record.teams, seeds);
  assert.equal(record.stage, 0);
  const recent = (await screen.wait('screen', (x) => x.recent.some((y) => y.total[1] === record.total[1] + 3))).recent[0];
  assert.equal(recent.manual, true);
  assert.equal(recent.ko, '');
  assert.match(await exported('matches.csv'), /手动对阵/);
  await cmd('settings', { settings: { maxFormal: 2 } });
  assert.equal((await cmd('plan', { mode: 'formal' })).plan.pairs[0].repeat, 1);
});

test('3 队首轮轮空，实战胜负推进决赛和季军赛，重置连带撤回轮空', async (t) => {
  const { cmd, seeds, teams, snap, screen, exported } = await arena(t, 3);
  assert.equal(screen.last.screen.ko, null);
  await cmd('screen', { mode: 'bracket' }, /先生成/);
  const created = await cmd('koCreate', { seeds, third: true });
  assert.match(created.msg, /关闭正式随机匹配/);
  await cmd('screen', { mode: 'bracket' });
  const s = await snap((x) => x.ko && x.ctl.mode === 'bracket');
  assert.equal(s.settings.queues.formal, false);
  assert.deepEqual(s.ko.m.map((g) => g.seeds), [[1, 0], [2, 3], [1, 0], [0, 0]]);
  assert.deepEqual(s.ko.m.map((g) => g.status), ['done', 'ready', 'pending', 'pending']);
  assert.equal(s.ko.m[0].note, '轮空晋级');
  assert.equal(s.ko.m[0].resettable, false);
  const pub = (await screen.wait('screen', (x) => x.ctl.mode === 'bracket')).ko;
  assert.equal(pub.rounds, 2);
  assert.equal(pub.size, 4);
  assert.equal(pub.m[1].ids, undefined);
  assert.deepEqual(pub.m[1].names, ['战队2', '战队3']);
  await teams[0].wait('lobby', (x) => x.ko && x.ko?.status === 'pending' && x.ko.op === '');
  await cmd('koReset', { m: 0, reason: '复核' }, /轮空/);
  await cmd('koDecide', { m: 2, win: 1, reason: '弃权' }, /对手未定/);
  await cmd('koStart', { round: true });
  const live = await teams[1].wait('match');
  assert.equal(live.room.ko, '半决赛 2');
  assert.equal(live.room.stage, 0);
  assert.equal(live.room.matchNo, 0);
  assert.equal(live.room.manual, false);
  await teams[1].wait('lobby', (x) => x.ko && x.ko.op === '战队3' && x.ko?.status === 'live');
  await screen.wait('screen', (x) => x.rooms.some((r) => r.ko === '半决赛 2' && !r.manual));
  const match = await finish(cmd, teams[1], true);
  const after = await snap((x) => x.ko.m[1].status === 'done');
  assert.deepEqual(after.ko.m[2].ids, seeds.slice(0, 2));
  assert.equal(after.ko.m[1].by, 'match');
  assert.equal(after.ko.m[1].room, '');
  assert.equal(after.ko.m[3].by, 'bye');
  assert.equal(after.ko.m[3].win, 1);
  assert.deepEqual(after.ko.places, []);
  const data = await exported('data.json');
  assert.deepEqual(data.matches[0].ko, { id: s.ko.id, m: 1, label: '半决赛 2' });
  assert.deepEqual(data.ko.m[1].lnext, [3, 1]);
  assert.deepEqual(after.ko.m[1].score, data.matches[0].final.total);
  await cmd('koReset', { m: 1, reason: '现场复核' });
  const reset = await snap((x) => x.matches.some((y) => y.id === match && y.void));
  assert.equal(reset.matches[0].note, '淘汰赛重置：现场复核');
  assert.equal(reset.ko.m[1].score, null);
  assert.deepEqual(reset.ko.m.map((g) => g.status), ['done', 'ready', 'pending', 'pending']);
  assert.deepEqual(reset.ko.m[2].seeds, [1, 0]);
  await cmd('koDecide', { m: 1, win: 1, reason: '弃权' });
  await cmd('koReset', { m: 1, reason: '复核' }, /实际打过/);
  await cmd('koDecide', { m: 2, win: 1, reason: '弃权' });
  const final = await snap((x) => x.ko.places.length === 3);
  assert.deepEqual(final.ko.places.map((p) => [p.name, p.title]), [['战队3', '冠军'], ['战队1', '亚军'], ['战队2', '季军']]);
  await teams[2].wait('lobby', (x) => x.ko?.status === 'champ' && x.ko.place === '冠军');
  await teams[1].wait('lobby', (x) => x.ko?.status === 'out' && x.ko.place === '季军');
  await cmd('koReset', { m: 1, reason: '复核' }, /下游/);
});

test('5 队种子与轮空，平局后判定，进行中、下游平局和成绩保护', async (t) => {
  const { cmd, seeds, teams, snap, screen } = await arena(t, 5);
  await cmd('koCreate', { seeds, third: false });
  const s = await snap((x) => !!x.ko);
  assert.deepEqual(s.ko.m.map((g) => g.seeds), [[1, 0], [4, 5], [2, 0], [3, 0], [1, 0], [2, 3], [0, 0]]);
  assert.deepEqual(s.ko.m.slice(0, 4).map((g) => g.by), ['bye', '', 'bye', 'bye']);
  await cmd('koStart', { round: true });
  await cmd('koDecide', { m: 1, win: 1, reason: '弃权' }, /进行中/);
  await cmd('koDelete', {}, /进行中/);
  await cmd('koStart', { m: 1 }, /进行中/);
  const match = await finish(cmd, teams[3]);
  const draw = await snap((x) => x.ko.m[1].status === 'draw');
  assert.equal(draw.ko.m[5].room, '');
  assert.equal(draw.ko.m[1].resettable, false);
  await teams[3].wait('lobby', (x) => x.ko && x.ko?.status === 'draw');
  await cmd('koStart', { round: true }, /平局/);
  await cmd('koReset', { m: 1, reason: '重赛' }, /已决/);
  await cmd('koDecide', { m: 1, win: 0, reason: ' ' }, /原因/);
  await cmd('koDecide', { m: 1, win: 0, reason: '甲'.repeat(61) }, /60/);
  await cmd('koDecide', { m: 1, win: 2, reason: '加赛' }, /选择/);
  await cmd('koDecide', { m: 1, win: 0, reason: '线下加赛' });
  const decided = await snap((x) => x.ko.m[1].by === 'admin');
  assert.equal(decided.ko.m[1].note, '线下加赛');
  assert.deepEqual(decided.ko.m[1].score, draw.matches[0].total);
  assert.equal(decided.ko.m[1].resettable, true);
  await cmd('koDecide', { m: 1, win: 1, reason: '改判' }, /已有结果/);
  await teams[4].wait('lobby', (x) => x.ko?.status === 'out' && x.ko.place === '止步 1/4 决赛');
  await cmd('koStart', { m: 4 });
  await cmd('koReset', { m: 1, reason: '改判' }, /下游/);
  await finish(cmd, teams[0]);
  await cmd('koReset', { m: 1, reason: '改判' }, /下游/);
  await cmd('koStart', { m: 4 });
  const again = await snap((x) => x.ko.m[4].status === 'live');
  assert.equal(again.ko.m[4].score, null);
  await cmd('abort', { room: again.ko.m[4].room });
  await snap((x) => x.ko.m[4].status === 'ready' && x.ko.m[1].resettable);
  await cmd('screen', { mode: 'bracket' });
  await screen.wait('screen', (x) => x.ctl.mode === 'bracket');
  await cmd('koDelete');
  await screen.wait('screen', (x) => x.ko === null && x.ctl.mode === 'auto');
  for (const act of ['void', 'adjust', 'rematch']) await cmd(act, { match, void: true, delta: 2, reason: '复核' }, /淘汰赛/);
  const last = await snap((x) => x.ko === null && x.matches.length === 2);
  assert.deepEqual(last.board, []);
  assert.ok(last.teams.every((x) => x.played === 0));
  assert.ok(last.matches.every((x) => x.ko && !x.void));
});

test('8 队标准种子，批量开赛跳过离线和忙碌队伍，已参赛队伍不能移除', async (t) => {
  const { cmd, snap, teams, seeds } = await arena(t, 8);
  for (const ids of [[], seeds.slice(0, 1), Array(17).fill(seeds[0]), [seeds[0], seeds[0]], [seeds[0], '未知']]) {
    await cmd('koCreate', { seeds: ids }, /参赛/);
  }
  await cmd('koCreate', { seeds, third: true });
  await cmd('koCreate', { seeds }, /已有/);
  const s = await snap((x) => !!x.ko);
  assert.deepEqual(s.ko.m.slice(0, 4).map((g) => g.seeds), [[1, 8], [4, 5], [2, 7], [3, 6]]);
  for (const act of ['removeTeam', 'disband']) await cmd(act, { team: seeds[0] }, /淘汰赛/);
  teams[7].ws.close();
  teams[3].send({ t: 'room.create', mode: 'training' });
  await snap((x) => !x.ko.m[0].online[1] && x.ko.m[1].busy[0]);
  const start = await cmd('koStart', { round: true });
  assert.match(start.msg, /1\/4 决赛 1.*离线.*1\/4 决赛 2.*房间/);
  const active = await snap((x) => x.ko.m[3].status === 'live');
  assert.deepEqual(active.ko.m.slice(0, 4).map((g) => g.status), ['ready', 'ready', 'live', 'live']);
  assert.equal((await teams[1].wait('match')).room.deadline, (await teams[2].wait('match')).room.deadline);
  for (const g of active.ko.m.filter((g) => g.room)) await cmd('abort', { room: g.room });
  for (let m = 0; m < 8; m++) await cmd('koDecide', { m, win: 0, reason: '现场判定' });
  const final = await snap((x) => x.ko.places.length === 8);
  assert.deepEqual(final.ko.places.map((p) => p.place), [1, 2, 3, 4, 5, 5, 5, 5]);
  assert.deepEqual(final.ko.m[7].seeds, [4, 3]);
});

test('两队淘汰赛不占场次、不入榜、不算交手，删除后成绩保留', async (t) => {
  const { cmd, snap, seeds, teams, screen } = await arena(t, 3);
  const [a, b] = seeds;
  await cmd('settings', { settings: { maxFormal: 1 } });
  await cmd('koCreate', { seeds: [a, b], third: true });
  await cmd('koStart', { m: 0 });
  await finish(cmd, teams[0], true);
  const s = await snap((x) => x.ko && x.ko.places.length === 2);
  assert.deepEqual(s.board, []);
  assert.equal(s.ko.third, false);
  assert.equal(s.ko.m[0].score[0], s.matches[0].total[0]);
  assert.ok(s.teams.every((x) => x.played === 0));
  assert.equal(teams[2].last.lobby.ko, null);
  await screen.wait('screen', (x) => x.recent.some((r) => r.ko === '决赛' && !r.manual) && !x.board.length);
  for (const act of ['void', 'adjust', 'rematch']) await cmd(act, { match: s.matches[0].id }, /淘汰赛/);
  await cmd('koDelete');
  teams[2].ws.close();
  await snap((x) => !x.ko && !x.teams.find((y) => y.id === seeds[2]).online);
  const { plan } = await cmd('plan', { mode: 'formal' });
  assert.equal(plan.pairs[0].repeat, 0);
  await cmd('match', { a, b, mode: 'formal' });
  const r = await teams[0].wait('match', (x) => x.room.manual);
  assert.equal(r.room.matchNo, 1);
  await cmd('abort', { room: r.room.id });
});

test('16 队无季军赛的完整名次，并列第三、第五和第九', async (t) => {
  const { cmd, snap, seeds } = await arena(t, 16);
  await cmd('koCreate', { seeds, third: false });
  for (let m = 0; m < 15; m++) await cmd('koDecide', { m, win: m % 2, reason: '现场判定' });
  const { ko } = await snap((x) => x.ko && x.ko.places.length === 16);
  assert.equal(ko.rounds, 4);
  assert.equal(ko.m[2].label, '1/8 决赛 3');
  assert.equal(new Set(ko.places.map((p) => p.name)).size, 16);
  assert.deepEqual(ko.places.map((p) => p.place), [1, 2, 3, 3, 5, 5, 5, 5, 9, 9, 9, 9, 9, 9, 9, 9]);
});
