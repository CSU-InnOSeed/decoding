#!/usr/bin/env node
'use strict';
/*
 * 并发压测：在临时目录里单独启动一个服务器（不读写正式数据 data/），
 * 让 N 支机器人队伍同时在线，由后台「统一开赛」把所有队伍一次配对，所有房间并行打完一场（5 轮；2V2 一方服务器宕机时提前结束）。
 * 同时挂一个大屏和一个后台连接，检查广播负载。机器人每步只「思考」0.1～0.6 秒，比真人密集得多。
 *
 * 用法：node scripts/loadtest.js [队伍数=40] [正式场次=1，最多 3] [平均思考毫秒=300] [赛制=duo|classic]
 * 2V2（duo，默认）：每支队伍一台设备同时操控两名队员，每场开赛后选两名不同角色。
 * 需要 Node.js 22 及以上（内置 WebSocket 客户端）。
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const E = require('../shared/engine.js');
const D = require('../shared/duo.js');

if (typeof WebSocket !== 'function') {
  console.error('压测需要 Node.js 22 及以上（内置 WebSocket 客户端）。');
  process.exit(1);
}

const N = Math.max(2, parseInt(process.argv[2], 10) || 40);
const STAGES = Math.min(3, Math.max(1, parseInt(process.argv[3], 10) || 1));
const THINK = Math.max(0, parseInt(process.argv[4], 10) || 300);
const FORMAT = process.argv[5] === 'classic' ? 'classic' : 'duo';
const PORT = 23000 + Math.floor(Math.random() * 2000);
const KEY = crypto.randomBytes(8).toString('hex');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-arena-load-'));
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
    server.stderr.on('data', (d) => {
      out += d;
      process.stderr.write(d);
    });
  });
}

function rssMB() {
  try {
    return Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(server.pid)]).toString().trim()) / 1024);
  } catch (e) {
    return null; // Windows 等没有 ps 时跳过
  }
}

const stats = { acts: 0, lat: [], errors: [], msgs: 0, bytes: 0 };

function connect(hello) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const c = { ws, last: {}, waiters: [], sent: new Set() };
    ws.addEventListener('open', () => ws.send(JSON.stringify(Object.assign({ flow: 1 }, hello))));
    ws.addEventListener('error', reject);
    ws.addEventListener('message', (e) => {
      stats.msgs++;
      stats.bytes += e.data.length;
      const m = JSON.parse(e.data);
      if (m.t === 'lobby' || m.t === 'screen' || m.t === 'admin') ws.send('{"t":"ack"}'); // 和真实页面一样对快照回确认
      c.last[m.t] = m;
      if (m.t === 'error') stats.errors.push(m.msg);
      if (m.t === 'match') onMatch(c, m);
      c.waiters = c.waiters.filter((w) => !w());
      if (m.t === 'welcome' || m.t === 'admin' || m.t === 'screen') resolve(c);
    });
  });
}
function until(c, pred, ms = 120000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('等待超时')), ms);
    const w = () => {
      if (!pred(c)) return false;
      clearTimeout(t);
      resolve();
      return true;
    };
    if (!w()) c.waiters.push(w);
  });
}

// 机器人：合法出牌；防御时如果手里有对应防御就用上
function decide(v) {
  const me = v.me;
  if (me.lock || v.phase === 'end') return null;
  if (v.phase === 'draft') {
    const l = v.limits;
    const fixed = me.cand.d.find((x) => x.id === me.fixedId);
    const d = (fixed ? [fixed] : []).concat(me.cand.d.filter((x) => x !== fixed));
    return { kind: 'draft', a: me.cand.a.slice(0, l.a).map((x) => x.id), d: d.slice(0, l.d).map((x) => x.id), t: me.cand.t.slice(0, l.t).map((x) => x.id) };
  }
  if (v.phase === 'attack') return me.atk.length ? { kind: 'attack', id: me.atk[Math.floor(Math.random() * me.atk.length)].id } : { kind: 'attack', pass: true };
  if (v.phase === 'defense') {
    const inc = v.reveal && v.reveal.theirs;
    // 按知识库挑效果最好的防御：完全防御优先，其次部分缓解
    const card = inc && me.def.filter((x) => E.eff(x.k, inc.k) > 0).sort((x, y) => E.eff(y.k, inc.k) - E.eff(x.k, inc.k))[0];
    return card ? { kind: 'defense', id: card.id } : { kind: 'defense', pass: true };
  }
  if (v.phase === 'result') return { kind: 'ready' };
  if (v.phase === 'trick') return { kind: 'trick', pass: true };
  return null;
}
// 2V2 机器人：每名队员各自出牌；抽卡收下第一张放得下的候选，攻击优先走没有持续防御的那一路，防御优先挡住打向本队的攻击
function decideDuo(v, seat, lineup) {
  if (v.phase === 'pick') return v.me.pick.ready[seat] ? null : { kind: 'pick', seat, cid: lineup[seat] };
  const ch = v.me.chars[seat];
  if (!ch || !ch.alive || ch.lock || v.phase === 'end') return null;
  if (v.phase === 'draw') {
    const c = (ch.offer || []).find((o) => (E.CARDS[o.k].type === 'attack' ? ch.atk : ch.def).length < D.HAND_MAX);
    return c ? { kind: 'draw', seat, id: c.id } : null;
  }
  if (v.phase === 'attack') {
    const cards = ch.atk.filter((c) => D.costOf(c.k) <= ch.cp);
    const mate = v.me.chars[1 - seat].lock;
    // 两个计时器可能在服务器回传锁定前同时出牌。队友未锁定时，只让座位 0 选上轮集火目标。
    const avoid = mate ? mate.id && mate.style !== 'lateral' && mate.target === v.me.noFocus : seat === 1;
    const foe = v.op.chars.filter((x) => x.alive && !(avoid && x.seat === v.me.noFocus)).sort((x, y) => x.active.length - y.active.length)[0];
    if (!cards.length || !foe) return { kind: 'attack', seat, pass: true };
    const card = cards[Math.floor(Math.random() * cards.length)];
    const styles = Object.keys(D.STYLES).filter((k) => D.costOf(card.k, k) <= ch.cp);
    const style = styles[Math.floor(Math.random() * styles.length)];
    return { kind: 'attack', seat, id: card.id, style, target: style === 'lateral' ? undefined : foe.seat };
  }
  if (v.phase === 'defense') {
    for (const x of (v.reveal ? v.reveal.atk : []).filter((z) => z.from === 'op' && z.k)) {
      const d = ch.def.filter((y) => E.eff(y.k, x.k) > 0).sort((p, q) => E.eff(q.k, x.k) - E.eff(p.k, x.k))[0];
      if (d) return { kind: 'defense', seat, id: d.id, target: x.to };
    }
    return { kind: 'defense', seat, pass: true };
  }
  if (v.phase === 'result') return { kind: 'ready', seat };
  return null;
}
function onDuo(c, m) {
  const v = m.view;
  if (v.phase === 'pick' && c.pickRoom !== m.room.id) {
    c.pickRoom = m.room.id;
    // 首场随机选两名，以后沿用预填，避免与队友尚未确认的角色重复。
    c.lineup = v.me.pick.cid.some(Boolean) ? D.normLineup(v.me.pick.cid) : D.ROSTER.map((r) => r.id).sort(() => Math.random() - 0.5).slice(0, 2);
  }
  for (const seat of [0, 1]) {
    if (!(m.you === seat || !m.room.seats[seat])) continue; // 只替本设备认领的或空着的位置出牌
    const key = m.room.id + ':' + v.seq + ':' + seat;
    if (!decideDuo(v, seat, c.lineup) || c.sent.has(key)) continue;
    c.sent.add(key);
    setTimeout(() => {
      const cur = c.last.match;
      if (!cur || cur.room.status !== 'live' || cur.room.id + ':' + cur.view.seq + ':' + seat !== key) return;
      const a = decideDuo(cur.view, seat, c.lineup);
      if (!a) return;
      c.pending = Date.now();
      stats.acts++;
      c.ws.send(JSON.stringify({ t: 'act', room: cur.room.id, seq: cur.view.seq, action: a }));
    }, THINK ? 100 + Math.random() * (THINK * 2 - 100) : 0);
  }
}
function onMatch(c, m) {
  if (c.pending) {
    stats.lat.push(Date.now() - c.pending);
    c.pending = 0;
  }
  const v = m.view;
  if (!v || m.room.status !== 'live') return;
  if (v.fmt === 'duo') return onDuo(c, m);
  const key = m.room.id + ':' + v.seq;
  if (!decide(v) || c.sent === key) return;
  c.sent = key;
  // 模拟思考时间：到点时按最新视图出牌（期间阶段可能已推进，则放弃这一步）
  setTimeout(() => {
    const cur = c.last.match;
    if (!cur || cur.room.status !== 'live' || cur.room.id + ':' + cur.view.seq !== key) return;
    const a = decide(cur.view);
    if (!a) return;
    c.pending = Date.now();
    stats.acts++;
    c.ws.send(JSON.stringify({ t: 'act', room: cur.room.id, seq: cur.view.seq, action: a }));
  }, THINK ? 100 + Math.random() * (THINK * 2 - 100) : 0);
}

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = arr.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

(async () => {
  console.log(`启动临时服务器（端口 ${PORT}）：${N} 支机器人队伍 · ${FORMAT === 'duo' ? '2V2 组队' : '经典 1V1'} · ${STAGES} 场正式赛 · 平均思考 ${THINK} ms`);
  await start();
  const admin = await connect({ t: 'hello', role: 'admin', key: KEY });
  admin.ws.send(JSON.stringify({ t: 'admin.settings', settings: { format: FORMAT } }));
  await connect({ t: 'hello', role: 'screen' });
  const rss0 = rssMB();

  let t = Date.now();
  const teams = await Promise.all(Array.from({ length: N }, (_, i) => connect({ t: 'hello', role: 'team', name: '压测队 ' + String(i + 1).padStart(2, '0') })));
  console.log(`${N} 支队伍登录完成：${Date.now() - t} ms`);
  const rows = [];
  for (let s = 1; s <= STAGES; s++) {
    // 2V2 每台设备操作两个位置。极速连场时将两次开赛至少隔开一个限频窗口，场间等待不计入对局耗时。
    if (FORMAT === 'duo' && s > 1) {
      const gap = 5000 - (Date.now() - t);
      if (gap > 0) await new Promise((res) => setTimeout(res, gap));
    }
    t = Date.now();
    const before = stats.acts;
    admin.last['admin.result'] = null;
    admin.ws.send(JSON.stringify({ t: 'admin.stage', mode: 'formal' }));
    await until(admin, (a) => a.last['admin.result']);
    const r = admin.last['admin.result'];
    if (!r.ok) throw new Error('开赛失败：' + r.err);
    const playing = [];
    await new Promise((res) => setTimeout(res, 300));
    for (const c of teams) if (c.last.match && c.last.match.room.stage === s) playing.push(c);
    await Promise.all(playing.map((c) => until(c, (x) => x.last.match && x.last.match.room.stage === s && x.last.match.room.status === 'ended' && x.last.match.view.phase === 'end')));
    rows.push({ s, rooms: playing.length / 2, ms: Date.now() - t, acts: stats.acts - before, msg: r.msg });
  }

  // 用后台导出接口核对：每场都有记录、排行榜覆盖所有队伍
  const data = await (await fetch(`http://127.0.0.1:${PORT}/api/export/data.json`, { headers: { 'x-admin-key': KEY } })).json();
  const expectMatches = rows.reduce((n, r) => n + r.rooms, 0);
  const rss1 = rssMB();

  console.log(`\n场次 | 并行房间 | ${FORMAT === 'duo' ? '打完一场用时（5 轮或服务器宕机提前结束）' : '打满 5 轮用时'} | 提交动作数`);
  for (const r of rows) console.log(`第 ${r.s} 场 | ${r.rooms} | ${(r.ms / 1000).toFixed(2)} s | ${r.acts}    （${r.msg}）`);
  console.log(`\n动作确认延迟（提交 → 收到服务器更新）：p50 ${pct(stats.lat, 50)} ms · p95 ${pct(stats.lat, 95)} ms · 最大 ${Math.max(0, ...stats.lat)} ms`);
  console.log(`客户端共收到 ${stats.msgs} 条消息（${(stats.bytes / 1024 / 1024).toFixed(1)} MB）`);
  if (rss0 !== null) console.log(`服务器内存：开始 ${rss0} MB → 结束 ${rss1} MB`);
  console.log(`对局记录 ${data.matches.length}/${expectMatches} · 排行榜 ${data.board.length} 队 · 服务器报错 ${stats.errors.length} 条${stats.errors.length ? '：' + [...new Set(stats.errors)].join('；') : ''}`);
  const ok = data.matches.length === expectMatches && !stats.errors.length;
  console.log(ok ? '\n结果：通过' : '\n结果：未通过');
  for (const c of [admin, ...teams]) c.ws.close();
  await cleanup();
  process.exit(ok ? 0 : 1);
})().catch(async (e) => {
  console.error(e);
  await cleanup();
  process.exit(1);
});

// 等服务器写完存档、退出后再删除临时目录
async function cleanup() {
  if (server && server.exitCode === null) {
    const exited = new Promise((res) => server.once('exit', res));
    server.kill('SIGTERM');
    await exited;
  }
  fs.rmSync(DIR, { recursive: true, force: true });
}
