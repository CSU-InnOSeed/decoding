#!/usr/bin/env node
'use strict';
/*
 * CYBER ARENA 联机服务器（零依赖，Node.js ≥ 18）
 *   /          选手端（队伍登录、配置锁定、随机匹配、房间码、对战）
 *   /screen    大屏（公开赛程、比分、阶段倒计时、排行榜）
 *   /admin     后台（开赛配对、暂停/恢复/终止、锁分、作废、导出、异常日志）
 *   /ws        WebSocket 实时通道
 * 服务端状态是唯一判定依据：发牌、计时、超时、结算都在这里完成，客户端只收到本队授权视图。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const E = require('./shared/engine.js');
const D = require('./shared/duo.js');
const EN = (s) => (s && s.fmt === 'duo' ? D : E); // 按对局的赛制选规则引擎：duo 2V2 组队 / 经典 1V1
const FORMATS = ['duo', 'classic'];

const VERSION = require('./package.json').version;
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_MSG = 16 * 1024;
const REPEAT_WAIT_MS = 20000; // 正式随机匹配：优先不同对手，等待 20 秒后才接受重复对手
const LAN_ENTRY = []; // 局域网选手入口地址（大屏展示）
const ARGS = process.argv.slice(2);
const on = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
const TUNNEL = ARGS.includes('--tunnel') || on(process.env.TUNNEL); // 用 cloudflared 申请外网临时地址
const NO_ART = ARGS.includes('--no-art') || /^(0|off|false|no)$/i.test(String(process.env.ART || '').trim()); // 隐藏角色形象
const TRUST_PROXY = on(process.env.TRUST_PROXY); // 反向代理不在本机时才需要
const PUBLIC_URL = ((u) => (/^https?:\/\/[^\s/?#]+/i.test(u) ? u.replace(/\/*$/, '/') : ''))(String(process.env.PUBLIC_URL || '').trim());
let tunnelUrl = '';
// 选手入口：固定公网地址 → 临时外网地址 → 局域网地址（大屏、后台凭据条、邀请链接都用第一个）
const entries = () => [...new Set([PUBLIC_URL, tunnelUrl, ...LAN_ENTRY].filter(Boolean))];
// 挂到答题系统下：用它的账号登录。ACCOUNT_API 是服务器端访问它接口的根地址，例如 http://127.0.0.1:3100
const ACCOUNT_API = ((u) => (/^https?:\/\/[^\s?#]+$/i.test(u) ? u.replace(/\/+$/, '') : ''))(String(process.env.ACCOUNT_API || '').trim());
const ACCOUNT_LABEL = String(process.env.ACCOUNT_LABEL || '').trim().slice(0, 12) || '答题系统'; // 页面上怎么称呼原网站
const ACCOUNT_HOME = ((u) => (/^(https?:\/\/|\/)[^\s"'<>`]*$/i.test(u) ? u : ''))(String(process.env.ACCOUNT_HOME || '').trim()); // 原网站首页，登录页显示「去注册」，可省略
// 子路径：反向代理把 /card/ 转过来却没有去掉前缀时，由服务器去掉。推荐在 Nginx 里去掉前缀，这一项就不用设
const BASE_PATH = ((x) => (/^(\/[\w.~-]+)+$/.test(x) ? x : ''))(String(process.env.BASE_PATH || '').trim().replace(/\/+$/, ''));
if (ACCOUNT_API && typeof fetch !== 'function') {
  // 账号核对用 Node 自带的 fetch；缺了它，线上只会一直显示「暂时连不上」，不如启动时就说清楚
  console.error(`用${ACCOUNT_LABEL}的账号登录（ACCOUNT_API）需要 Node.js 18 及以上，当前是 ${process.version}`);
  process.exit(1);
}

/* ================= 数据与持久化 ================= */
const db = {
  v: 1,
  settings: {
    adminKey: '',
    eventCode: '',
    queues: { training: true, formal: true },
    maxFormal: 3,
    rankBy: 'total',
    locked: false,
    timing: Object.assign({}, E.TIMING),
    timingDuo: Object.assign({}, D.TIMING), // 2V2 赛制单独限时
    graceSec: 60,
    allowReg: true, // 允许队伍自助注册；关闭后只能用后台发放的凭据登录
    boardPublic: true, // 公开榜单（大屏与大厅）
    cfgPublic: false, // 全部队伍锁定后，由后台统一公开配置
    closed: false, // 活动结束后关闭选手入口
    pool: 'extended', // 卡池：classic 方案书经典 / extended 扩展 / ai 扩展 + AI 安全（新开的对局生效）
    format: 'duo', // 赛制：duo 2V2 组队（默认）/ classic 经典 1V1（新开的对局生效）
  },
  teams: {},
  rooms: {},
  matches: [],
  trainingCount: 0,
  stage: 0,
  seq: 0,
  savedAt: 0,
};

fs.mkdirSync(path.join(DATA_DIR, 'matches'), { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'arena.json');

function load() {
  try {
    const saved = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const settings = Object.assign(db.settings, saved.settings || {});
    // 旧版存档没有赛制字段：已经打过正式比赛的活动沿用经典赛制，避免进行中的活动中途换规则
    if (!saved.settings || !saved.settings.format) settings.format = (saved.matches || []).length ? 'classic' : 'duo';
    Object.assign(db, saved, { settings });
    db.settings.timing = Object.assign({}, E.TIMING, db.settings.timing);
    db.settings.timingDuo = Object.assign({}, D.TIMING, db.settings.timingDuo);
    if (!E.POOLS[db.settings.pool]) db.settings.pool = 'extended';
    if (!FORMATS.includes(db.settings.format)) db.settings.format = 'duo';
    for (const t of Object.values(db.teams)) if (!Array.isArray(t.lineup)) Object.assign(t, { lineup: ['', ''], lineupLocked: false, lineupDefaulted: false });
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('读取存档失败，已使用空白数据：', e.message);
  }
  if (process.env.ADMIN_KEY) db.settings.adminKey = process.env.ADMIN_KEY;
  if (process.env.EVENT_CODE !== undefined) db.settings.eventCode = process.env.EVENT_CODE;
  if (!db.settings.adminKey) db.settings.adminKey = crypto.randomBytes(4).toString('hex');
  const now = Date.now();
  for (const room of Object.values(db.rooms)) {
    // v3.0 及更早的 2V2 对局（队员各自掉血、没有抽卡）不能按新规则续打：终止，请双方重新开局
    if (room.state && room.state.fmt === 'duo' && room.state.v !== 2 && ['live', 'paused'].includes(room.status)) {
      room.status = 'aborted';
      room.reason = '规则已升级（保卫服务器 + 抽卡），旧对局无法续打，请重新开局';
      room.deadline = 0;
      continue;
    }
    if (room.status === 'live') {
      room.status = 'paused';
      room.pausedBy = 'restart';
      room.remaining = Math.max(5000, (room.deadline || 0) - (db.savedAt || now));
      room.graceUntil = now + db.settings.graceSec * 1000;
    }
  }
}

let saveTimer = null;
function save() {
  if (!saveTimer) saveTimer = setTimeout(flush, 400);
}
function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  db.savedAt = Date.now();
  try {
    fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db));
    fs.renameSync(DB_FILE + '.tmp', DB_FILE);
  } catch (e) {
    console.error('保存失败：', e.message);
  }
}

const auditStream = fs.createWriteStream(path.join(DATA_DIR, 'audit.jsonl'), { flags: 'a' });
const auditTail = [];
const ANOMALY = new Set(['reject', 'timeout', 'disconnect', 'pause', 'grace.expired', 'cfg.default', 'admin.denied', 'admin.locked', 'login.locked', 'error', 'abort', 'void']);
function audit(ev, data) {
  const e = Object.assign({ ts: Date.now(), ev }, data);
  auditStream.write(JSON.stringify(e) + '\n');
  auditTail.push(e);
  if (auditTail.length > 400) auditTail.shift();
  if (ANOMALY.has(ev) || ev.startsWith('admin') || ev.startsWith('match')) markAdmin();
}

/* ================= 工具 ================= */
const hex = (n) => crypto.randomBytes(n).toString('hex');
const CRED_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCred() {
  let s;
  do s = Array.from(crypto.randomBytes(6), (b) => CRED_ALPHA[b % 32]).join('');
  while (Object.values(db.teams).some((t) => t.cred === s));
  return s;
}
function newCode() {
  let s;
  do s = String(1000 + crypto.randomInt(9000));
  while (Object.values(db.rooms).some((r) => r.code === s && r.status === 'waiting'));
  return s;
}
const cleanName = (x) => String(x || '').replace(/[\u0000-\u001f\u007f<>"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
/* ================= 公网访问：真实来源与防暴力尝试 ================= */
// 经隧道（cloudflared）或本机反向代理（nginx）转发时，TCP 对端是本机，真实 IP 在 X-Forwarded-For 末尾（由代理追加，客户端伪造不了）。
// 只有对端是本机（或设置 TRUST_PROXY=1）才信任这个头。
// 本机直连（对端是本机、没有任何转发头）视为主办方，不受下面的次数限制；带任何转发头都按外网访问处理。
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;
const FWD_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'via'];
function peerInfo(req) {
  const peer = String(req.socket.remoteAddress || '');
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  const ip = (TRUST_PROXY || LOOPBACK.test(peer)) && xff.length ? xff[xff.length - 1] : peer;
  return { ip: ip.replace(/^::ffff:/, ''), local: LOOPBACK.test(peer) && !FWD_HEADERS.some((h) => req.headers[h]) };
}
// IPv6 按 /64 前缀计数（同一用户可以随意换后 64 位）
function ipKey(ip) {
  if (!ip.includes(':')) return ip;
  const [a, b = ''] = ip.split('%')[0].split('::');
  const h = a ? a.split(':') : [];
  const t = b ? b.split(':') : [];
  const full = ip.includes('::') ? h.concat(Array(Math.max(0, 8 - h.length - t.length)).fill('0'), t) : h;
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}
// 计数器：窗口内累计到上限就锁定一段时间；hit 返回剩余锁定毫秒（0 = 未锁定）
function limiter(max, windowMs, blockMs) {
  const m = new Map();
  const left = (k) => Math.max(0, ((m.get(k) || {}).until || 0) - Date.now());
  return {
    left,
    hit(k) {
      const now = Date.now();
      let e = m.get(k);
      if (!e || now - e.start > windowMs) m.set(k, (e = { start: now, n: 0, until: 0 }));
      if (++e.n >= max) Object.assign(e, { start: now, n: 0, until: now + blockMs });
      return left(k);
    },
    clear: (k) => m.delete(k),
    sweep(now) {
      for (const [k, e] of m) if (now - e.start > windowMs && e.until < now) m.delete(k);
    },
  };
}
const MIN = 60000;
const adminFails = limiter(5, 10 * MIN, 15 * MIN); // 管理口令错 5 次锁 15 分钟（后台登录与导出接口共用）
const loginFails = limiter(30, 10 * MIN, 5 * MIN); // 队伍凭据或活动口令错 30 次锁 5 分钟（同一教室共用出口 IP，阈值放宽）
const joinFails = limiter(30, 10 * MIN, 5 * MIN); // 房间码错 30 次锁 5 分钟
const regHits = limiter(60, 10 * MIN, 10 * MIN); // 同一来源 10 分钟最多新建 60 支队伍
setInterval(() => [adminFails, loginFails, joinFails, regHits].forEach((l) => l.sweep(Date.now())), MIN).unref();
const lockMsg = (ms) => `尝试次数过多，请 ${Math.ceil(ms / MIN)} 分钟后再试`;

// 正式比赛前的「锁定」：2V2 锁阵容，经典赛制锁网站、风险与牌组
const cfgReady = (t) => (db.settings.format === 'duo' ? !!t.lineupLocked : !!t.cfgLocked);
const timingOf = (fmt) => (fmt === 'duo' ? db.settings.timingDuo : db.settings.timing);
const phaseMs = (phase, fmt) => Math.max(5, Number(timingOf(fmt)[phase]) || (fmt === 'duo' ? D.TIMING : E.TIMING)[phase] || 30) * 1000;

/* ================= 战绩与排名（第八章） ================= */
function met(a, b) {
  return db.matches.filter((m) => !m.void && m.teams.includes(a) && m.teams.includes(b)).length;
}
function formalPlayed(id) {
  return db.matches.filter((m) => !m.void && m.teams.includes(id)).length;
}
function board() {
  const rows = {};
  for (const t of Object.values(db.teams)) rows[t.id] = { id: t.id, name: t.name, played: 0, wins: 0, draws: 0, losses: 0, base: 0, bonus: 0, total: 0, defOk: 0 };
  for (const m of db.matches) {
    if (m.void) continue;
    m.teams.forEach((id, i) => {
      const r = rows[id];
      if (!r) return;
      r.played++;
      r.base += m.final.base[i];
      r.bonus += m.final.bonus[i];
      r.total += m.final.total[i];
      r.defOk += m.final.defOk[i];
      if (m.final.win === i) r.wins++;
      else if (m.final.win === -1) r.draws++;
      else r.losses++;
    });
  }
  const avg = db.settings.rankBy === 'avg';
  const list = Object.values(rows).filter((r) => r.played > 0); // 无有效场次不进入正式排名
  list.forEach((r) => {
    r.avg = Math.round((r.total / r.played) * 100) / 100;
    r.winRate = r.wins / r.played;
    r.defAvg = r.defOk / r.played;
  });
  const key = (r) => (avg ? [r.avg, r.winRate, r.defAvg] : [r.total, r.wins, r.defOk]);
  list.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || a.name.localeCompare(b.name, 'zh');
  });
  let prev = '';
  list.forEach((r, i) => {
    const sig = key(r).join('|');
    r.rank = sig === prev ? list[i - 1].rank : i + 1; // 仍同分可并列
    prev = sig;
  });
  return list;
}

/* ================= 连接 ================= */
const conns = new Set();
const online = (id) => {
  for (const c of conns) if (c.role === 'team' && c.teamId === id) return true;
  return false;
};
const onlineTeams = () => new Set([...conns].filter((c) => c.role === 'team').map((c) => c.teamId)).size;
function busy(t) {
  const r = t && db.rooms[t.room];
  return !!r && ['waiting', 'live', 'paused'].includes(r.status);
}

/* 2V2 座位：每台设备可以认领一个队员位置（0 = 队员 A，1 = 队员 B）。
   没人认领的位置，本队任何设备都能代为操作——一个人用一台设备也能同时操控两名角色。 */
const seatOf = (c) => (c.seat === 0 || c.seat === 1 ? c.seat : -1);
function seatsOf(team) {
  const s = [false, false];
  if (team) for (const c of conns) if (c.role === 'team' && c.teamId === team.id && seatOf(c) >= 0) s[c.seat] = true;
  return s;
}
function canSeat(c, team, seat) {
  if (seat !== 0 && seat !== 1) return false;
  if (seatOf(c) === seat) return true;
  for (const o of conns) if (o !== c && o.role === 'team' && o.teamId === team.id && o.seat === seat) return false;
  return true;
}

function selfInfo(t, list) {
  const b = (list || board()).find((r) => r.id === t.id);
  const pub = db.settings.boardPublic;
  return { id: t.id, name: t.name, cred: t.cred, members: ACCOUNT_API ? membersOf(t) : undefined, cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, lineup: t.lineup, lineupLocked: !!t.lineupLocked, lineupDefaulted: !!t.lineupDefaulted, byes: t.byes || 0, played: formalPlayed(t.id), rank: pub && b ? b.rank : 0, record: b ? Object.assign({}, b, { rank: pub ? b.rank : 0 }) : null };
}
function publicSettings() {
  const s = db.settings;
  return { queues: s.queues, maxFormal: s.maxFormal, rankBy: s.rankBy, locked: s.locked, timing: s.timing, timingDuo: s.timingDuo, needCode: !!s.eventCode, allowReg: s.allowReg, boardPublic: s.boardPublic, cfgPublic: s.cfgPublic, pool: s.pool, format: s.format, entry: entries()[0] || '', pub: !!(PUBLIC_URL || tunnelUrl), acct: ACCOUNT_API ? ACCOUNT_LABEL : '' };
}
function queueOf(id) {
  for (const mode of ['training', 'formal']) {
    const q = queues[mode].find((x) => x.id === id);
    if (q) return { mode, since: q.at };
  }
  return null;
}
function lobbyFor(t, b, c) {
  b = b || board();
  const room = db.rooms[t.room];
  return {
    t: 'lobby',
    now: Date.now(),
    team: selfInfo(t, b),
    seat: c ? seatOf(c) : -1,
    seats: seatsOf(t),
    queue: queueOf(t.id),
    waitRoom: room && room.status === 'waiting' ? { code: room.code, mode: room.mode } : null,
    online: onlineTeams(),
    teams: Object.keys(db.teams).length,
    stage: db.stage,
    settings: publicSettings(),
    board: db.settings.boardPublic ? b.slice(0, 10).map((r) => ({ rank: r.rank, name: r.name, played: r.played, wins: r.wins, total: r.total, avg: r.avg, me: r.id === t.id })) : [],
    acct: ACCOUNT_API ? { label: ACCOUNT_LABEL, home: ACCOUNT_HOME, user: pubAcct(c && c.acct), max: ACCT_MAX } : null,
  };
}

function roomInfo(room, side) {
  const now = Date.now();
  return {
    id: room.id,
    code: room.code,
    mode: room.mode,
    status: room.status,
    stage: room.stage,
    matchNo: (room.matchNos && room.matchNos[side]) || 0,
    deadline: room.deadline,
    remaining: room.status === 'paused' ? room.remaining : Math.max(0, room.deadline - now),
    pausedBy: room.pausedBy || '',
    reason: room.reason || '',
    now,
    opOnline: online(room.teams[1 - side]),
    timing: timingOf(room.state && room.state.fmt),
    fmt: room.state ? room.state.fmt || 'classic' : room.fmt || 'classic',
    seats: seatsOf(db.teams[room.teams[side]]),
  };
}
// 对局快照按设备附上它认领的座位（you），其余内容同队相同
const matchFor = (room, side, c) => JSON.stringify({ t: 'match', room: roomInfo(room, side), view: EN(room.state).view(room.state, side), you: seatOf(c) });
function pushRoom(room) {
  if (room.state) {
    room.teams.forEach((tid, side) => {
      const team = db.teams[tid];
      if (!team || team.room !== room.id) return; // 已离开该房间的队伍不再接收旧对局
      const data = JSON.stringify({ t: 'match', room: roomInfo(room, side), view: EN(room.state).view(room.state, side) });
      for (const c of conns) if (c.role === 'team' && c.teamId === tid) sendRaw(c, data.slice(0, -1) + `,"you":${seatOf(c)}}`);
    });
  }
  markScreens();
  markAdmin();
}

/* ================= 房间与对局 ================= */
const queues = { training: [], formal: [] };
function leaveQueues(id) {
  let changed = false;
  for (const mode of ['training', 'formal']) {
    const i = queues[mode].findIndex((x) => x.id === id);
    if (i >= 0) {
      queues[mode].splice(i, 1);
      changed = true;
    }
  }
  if (changed) markLobby();
}

function createRoom(mode, teamIds, opt = {}) {
  const id = 'R' + (++db.seq).toString(36).toUpperCase() + hex(2).toUpperCase();
  const room = { id, mode, fmt: db.settings.format, teams: teamIds.slice(), status: 'waiting', code: opt.code || '', stage: opt.stage || 0, created: Date.now(), deadline: 0, remaining: 0, pausedBy: '', graceUntil: 0, reason: '', state: null, matchNos: [0, 0] };
  db.rooms[id] = room;
  teamIds.forEach((tid) => tid && detachTo(db.teams[tid], id));
  return room;
}
function detachTo(team, roomId) {
  const old = db.rooms[team.room];
  team.room = roomId;
  if (old && old.id !== roomId && !['live', 'paused'].includes(old.status)) {
    const stillUsed = old.teams.some((tid) => tid && db.teams[tid] && db.teams[tid].room === old.id);
    if (!stillUsed) delete db.rooms[old.id];
  }
}
function startRoom(room, t0) {
  const teams = room.teams.map((id) => db.teams[id]);
  const duo = room.fmt === 'duo';
  if (room.mode === 'formal') {
    teams.forEach((t) => {
      if (duo) {
        if (t.lineupLocked) return;
        t.lineup = D.normLineup(t.lineup); // 超时未锁定：空位按攻击担当 + 防御担当补齐，后台记录
        t.lineupLocked = true;
        t.lineupDefaulted = true;
        audit('cfg.default', { team: t.name, lineup: t.lineup });
        return;
      }
      if (t.cfgLocked) return;
      t.cfg = Object.assign({}, E.DEFAULT_CFG); // 超时未确认：均衡型、稳健配置、校园教务系统，后台记录
      t.cfgLocked = true;
      t.cfgDefaulted = true;
      audit('cfg.default', { team: t.name });
    });
    room.matchNos = teams.map((t) => formalPlayed(t.id) + 1);
  }
  room.state = (duo ? D : E).create({ id: room.id, mode: room.mode, pool: db.settings.pool, seed: crypto.randomBytes(4).readUInt32LE(0) || 1, teams: teams.map((t) => ({ id: t.id, name: t.name, cfg: duo ? { chars: D.normLineup(t.lineup) } : t.cfg })) });
  room.status = 'live';
  room.startedAt = t0 || Date.now();
  room.deadline = room.startedAt + phaseMs(room.state.phase, room.state.fmt);
  teams.forEach((t) => leaveQueues(t.id));
  audit('match.start', { room: room.id, mode: room.mode, fmt: room.state.fmt || 'classic', stage: room.stage, pool: room.state.pool, teams: teams.map((t) => t.name), cfgs: room.state.teams.map((t) => t.cfg), seed: room.state.seed });
  pushRoom(room);
  markLobby();
  save();
}
function advance(room) {
  const s = room.state;
  let guard = 0;
  do {
    const from = s.phase;
    const round = s.round;
    const timeouts = s.fmt === 'duo' ? D.waiting(s) : s.teams.map((t) => !t.lock);
    EN(s).step(s);
    audit('step', { room: room.id, round, from, to: s.phase, timeouts });
    if (timeouts.some(Boolean) && from !== 'result') audit('timeout', { room: room.id, round, phase: from, teams: s.teams.filter((t, i) => timeouts[i]).map((t) => t.name) });
  } while (s.phase !== 'end' && EN(s).isReady(s) && ++guard < 8);
  if (s.phase === 'end') endRoom(room);
  else room.deadline = Date.now() + phaseMs(s.phase, s.fmt);
  pushRoom(room);
  save();
}
function endRoom(room) {
  const s = room.state;
  room.status = 'ended';
  room.endedAt = Date.now();
  room.deadline = 0;
  const summary = { id: room.id, mode: room.mode, fmt: s.fmt || 'classic', stage: room.stage, matchNos: room.matchNos, teams: room.teams.slice(), names: s.teams.map((t) => t.name), cfgs: s.teams.map((t) => t.cfg), final: s.final, history: s.history, started: room.startedAt, ended: room.endedAt, void: false, note: '' };
  if (room.mode === 'formal') db.matches.push(summary);
  else db.trainingCount++;
  fs.writeFile(path.join(DATA_DIR, 'matches', room.id + '.json'), JSON.stringify(Object.assign({ summary }, { state: s })), () => {}); // 种子、完整候选与操作记录，供复核
  audit('match.end', { room: room.id, mode: room.mode, names: summary.names, total: s.final.total, win: s.final.win });
  markLobby();
}
function pause(room, by) {
  if (room.status !== 'live') return;
  room.status = 'paused';
  room.pausedBy = by;
  room.remaining = Math.max(0, room.deadline - Date.now());
  audit('pause', { room: room.id, by });
  pushRoom(room);
  save();
}
function resume(room, by) {
  if (room.status !== 'paused') return;
  room.status = 'live';
  room.deadline = Date.now() + Math.max(room.remaining, 5000);
  room.pausedBy = '';
  room.graceUntil = 0;
  audit('resume', { room: room.id, by });
  pushRoom(room);
  save();
}
function abort(room, reason) {
  if (!['waiting', 'live', 'paused'].includes(room.status)) return;
  room.status = 'aborted';
  room.reason = reason;
  room.deadline = 0;
  audit('abort', { room: room.id, reason });
  if (!room.state) {
    room.teams.forEach((tid) => tid && db.teams[tid] && (db.teams[tid].room = ''));
    delete db.rooms[room.id];
  } else pushRoom(room);
  markLobby();
  save();
}

function tryMatch(mode) {
  const q = queues[mode];
  for (let i = q.length - 1; i >= 0; i--) {
    const t = db.teams[q[i].id];
    const closed = mode === 'formal' && (db.settings.locked || !db.settings.queues.formal || formalPlayed(t ? t.id : '') >= db.settings.maxFormal);
    if (!t || !online(t.id) || busy(t) || closed || (mode === 'training' && !db.settings.queues.training)) q.splice(i, 1);
  }
  const now = Date.now();
  while (q.length >= 2) {
    let best = null;
    for (let i = 0; i < q.length; i++) {
      for (let j = i + 1; j < q.length; j++) {
        const rep = mode === 'formal' ? met(q[i].id, q[j].id) : 0;
        if (rep > 0 && now - Math.max(q[i].at, q[j].at) < REPEAT_WAIT_MS) continue;
        const cost = rep * 100 + (mode === 'formal' ? Math.abs(formalPlayed(q[i].id) - formalPlayed(q[j].id)) : 0) + (i + j) / 1000;
        if (!best || cost < best.cost) best = { i, j, cost };
      }
    }
    if (!best) break;
    const b = q.splice(best.j, 1)[0];
    const a = q.splice(best.i, 1)[0];
    startRoom(createRoom(mode, [a.id, b.id]));
  }
}

// 批量配对：正式场次尽量不同对手、等场次；试玩随机配对。奇数时轮换轮空（轮空不计分）
function planStage(mode) {
  const formal = mode !== 'training';
  const byeKey = formal ? 'byes' : 'tbyes';
  const elig = Object.values(db.teams).filter((t) => online(t.id) && !busy(t) && (!formal || formalPlayed(t.id) < db.settings.maxFormal));
  let bye = null;
  let pool = elig.slice();
  if (pool.length % 2) {
    pool.sort((x, y) => (x[byeKey] || 0) - (y[byeKey] || 0) || (formal ? formalPlayed(y.id) - formalPlayed(x.id) : 0) || Math.random() - 0.5);
    bye = pool.shift();
  }
  const cost = (a, b) => (formal ? met(a.id, b.id) * 100 + Math.abs(formalPlayed(a.id) - formalPlayed(b.id)) : 0);
  let best = null;
  for (let it = 0; it < 400 && pool.length; it++) {
    const rest = pool.slice().sort(() => Math.random() - 0.5);
    const pairs = [];
    let total = 0;
    while (rest.length) {
      const a = rest.shift();
      let bi = 0;
      let bc = Infinity;
      rest.forEach((b, i) => {
        const c = cost(a, b) + Math.random() / 100;
        if (c < bc) {
          bc = c;
          bi = i;
        }
      });
      pairs.push([a, rest.splice(bi, 1)[0]]);
      total += Math.floor(bc);
    }
    if (!best || total < best.total) best = { pairs, total };
    if (total === 0) break;
  }
  const pairs = best ? best.pairs : [];
  return {
    mode: formal ? 'formal' : 'training',
    next: formal ? db.stage + 1 : 0,
    pairs: pairs.map(([a, b]) => ({ a: a.id, b: b.id, names: [a.name, b.name], repeat: formal ? met(a.id, b.id) : 0 })),
    bye: bye ? { id: bye.id, name: bye.name } : null,
    waiting: Object.values(db.teams).filter((t) => !elig.includes(t)).map((t) => ({ name: t.name, why: !online(t.id) ? '离线' : busy(t) ? '对局中' : '已满场次' })),
    unlocked: formal ? elig.filter((t) => !cfgReady(t)).map((t) => t.name) : [],
  };
}
function startStage(mode) {
  const formal = mode !== 'training';
  if (formal && db.settings.locked) return { err: '已锁分，不能开启新的正式场次' };
  const plan = planStage(mode);
  if (!plan.pairs.length) return { err: '在线且空闲的队伍不足 2 支' };
  if (formal) db.stage++;
  const t0 = Date.now();
  plan.pairs.forEach((p) => startRoom(createRoom(formal ? 'formal' : 'training', [p.a, p.b], { stage: formal ? db.stage : 0 }), t0)); // 统一计时
  if (plan.bye) {
    const t = db.teams[plan.bye.id];
    if (formal) t.byes = (t.byes || 0) + 1;
    else t.tbyes = (t.tbyes || 0) + 1;
    const msg = formal ? `第 ${db.stage} 场本队轮空（轮空不计分），请等待下一场。` : '本时段试玩本队轮空，下一时段优先安排；也可以在大厅随机匹配。';
    for (const c of conns) if (c.role === 'team' && c.teamId === t.id) send(c, { t: 'toast', msg });
  }
  audit(formal ? 'admin.stage' : 'admin.trainingStage', { stage: formal ? db.stage : 0, pairs: plan.pairs.map((p) => p.names), bye: plan.bye && plan.bye.name });
  save();
  return { ok: true, stage: db.stage, plan };
}

function newTeam(name) {
  const team = { id: 'T' + hex(4), name, cred: newCred(), token: hex(24), cfg: Object.assign({}, E.DEFAULT_CFG), cfgLocked: false, cfgDefaulted: false, lineup: ['', ''], lineupLocked: false, lineupDefaulted: false, created: Date.now(), room: '', byes: 0, tbyes: 0 };
  db.teams[team.id] = team;
  return team;
}
const nameTaken = (name) => Object.values(db.teams).some((t) => t.name.toLowerCase() === name.toLowerCase());

/* ================= 答题系统账号（设了 ACCOUNT_API 才启用） =================
   认人：用户名 + 密码转给答题系统的登录接口（本服务器不保存密码），或者直接用答题系统签发的令牌（同域时浏览器里已有）。
   认队：账号所在的队伍；没有队伍就建队，或者用队友给的邀请码（就是队伍凭据）加入，每队最多两个账号。 */
const ACCT_MAX = 2;
const ACCT_TTL = 5 * MIN; // 令牌的校验结果缓存 5 分钟，重连时不必每次都去问答题系统
const acctCache = new Map();
function acctPut(token, user) {
  acctCache.delete(token);
  acctCache.set(token, { user, until: Date.now() + ACCT_TTL });
  if (acctCache.size > 5000) acctCache.delete(acctCache.keys().next().value);
}
async function acctCall(p, opt) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(ACCOUNT_API + p, Object.assign({ signal: ctl.signal, redirect: 'error' }, opt));
    let body = null;
    try {
      body = await r.json();
    } catch (e) {
      body = null;
    }
    return { status: r.status, body: body && typeof body === 'object' ? body : {} };
  } finally {
    clearTimeout(timer);
  }
}
// 只留比赛用得到的字段：账号 id、用户名、昵称、班级
const acctUser = (u) =>
  u && (typeof u.id === 'number' || typeof u.id === 'string') && typeof u.username === 'string' && u.username
    ? { uid: String(u.id).slice(0, 40), username: u.username.slice(0, 40), nickname: cleanName(u.nickname) || cleanName(u.username), cls: cleanName(u.className) }
    : null;
const pubAcct = (a) => (a ? { username: a.username, nickname: a.nickname, cls: a.cls } : null);
const acctMsg = (body, fallback) => String((body && (body.message || body.msg)) || fallback).slice(0, 60);
async function acctVerify(m, ip) {
  const down = { err: ACCOUNT_LABEL + '暂时连不上，请稍后再试' };
  if (typeof m.acctUser === 'string' && m.acctUser.trim() && typeof m.acctPass === 'string') {
    let r;
    try {
      r = await acctCall('/api/auth/login', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, ip ? { 'X-Forwarded-For': ip } : {}), // 答题系统按真实来源限制试错
        body: JSON.stringify({ username: m.acctUser.trim().slice(0, 40), password: m.acctPass.slice(0, 128) }),
      });
    } catch (e) {
      return down;
    }
    const d = r.body.data;
    const user = r.status === 200 && r.body.code === 0 && d && typeof d.token === 'string' && d.token.length <= 2048 ? acctUser(d.user) : null;
    if (user) {
      acctPut(d.token, user);
      return { user, token: d.token, raw: d.user, fresh: true };
    }
    if (r.status >= 500) return down;
    return { err: acctMsg(r.body, '用户名或密码不正确'), bad: r.status !== 429 };
  }
  if (typeof m.acct === 'string' && m.acct && m.acct.length <= 2048) {
    const hit = acctCache.get(m.acct);
    if (hit && hit.until > Date.now()) return { user: hit.user, token: m.acct };
    let r;
    try {
      r = await acctCall('/api/auth/me', { headers: { Authorization: 'Bearer ' + m.acct } });
    } catch (e) {
      return down;
    }
    const user = r.status === 200 && r.body.code === 0 ? acctUser(r.body.data) : null;
    if (user) {
      acctPut(m.acct, user);
      return { user, token: m.acct };
    }
    acctCache.delete(m.acct);
    if (r.status >= 500) return down;
    return { err: '登录已过期，请重新登录', expired: true };
  }
  return { err: '' };
}
const teamOfUid = (uid) => Object.values(db.teams).find((t) => (t.members || []).some((x) => x.uid === uid)) || null;
function addMember(team, a) {
  team.members = Array.isArray(team.members) ? team.members : [];
  const old = team.members.find((x) => x.uid === a.uid);
  if (old) Object.assign(old, { username: a.username, nickname: a.nickname, cls: a.cls });
  else team.members.push({ uid: a.uid, username: a.username, nickname: a.nickname, cls: a.cls, at: Date.now() });
}
const membersOf = (t) => (t.members || []).map((x) => ({ username: x.username, nickname: x.nickname, cls: x.cls }));
function acctAuth(c, msg, extra) {
  const st = db.settings;
  return { t: 'auth', msg, needCode: !!st.eventCode, allowReg: st.allowReg, closed: st.closed, acct: Object.assign({ label: ACCOUNT_LABEL, home: ACCOUNT_HOME, user: pubAcct(c.acct), max: ACCT_MAX }, extra) };
}

/* ================= 消息处理 ================= */
function onHello(c, m) {
  if (m.flow === 1) c.flow = true; // 客户端会对快照回确认，按确认节奏推送
  if (m.role === 'screen') {
    c.role = 'screen';
    send(c, screenSnapshot());
    return;
  }
  if (m.role === 'admin') {
    const key = ipKey(c.ip);
    const wait = c.local ? 0 : adminFails.left(key);
    if (wait) return send(c, { t: 'auth', role: 'admin', msg: lockMsg(wait) });
    if (!safeEq(m.key || '', db.settings.adminKey)) {
      audit('admin.denied', { ip: c.ip });
      const w = c.local ? 0 : adminFails.hit(key);
      if (w) audit('admin.locked', { ip: c.ip });
      return send(c, { t: 'auth', role: 'admin', msg: w ? lockMsg(w) : '管理口令错误' });
    }
    adminFails.clear(key);
    c.role = 'admin';
    audit('admin.login', { ip: c.ip });
    send(c, adminSnapshot());
    return;
  }
  const st = db.settings;
  const authInfo = (msg) => ({ t: 'auth', msg, needCode: !!st.eventCode, allowReg: st.allowReg, closed: st.closed });
  if (st.closed) return send(c, authInfo('活动入口已关闭，感谢参与！'));
  if (ACCOUNT_API)
    return void acctHello(c, m).catch((e) => {
      audit('error', { err: String((e && e.stack) || e).slice(0, 500) });
      send(c, acctAuth(c, '登录处理失败，请重试'));
    });
  let team = null;
  if (typeof m.token === 'string' && m.token) team = Object.values(db.teams).find((t) => safeEq(t.token, m.token)) || null;
  // 凭据和活动口令按来源 IP 限制试错次数（令牌是长随机串，不计）
  const key = ipKey(c.ip);
  const failed = (msg) => {
    const w = c.local ? 0 : loginFails.hit(key);
    if (w) audit('login.locked', { ip: c.ip });
    return send(c, authInfo(w ? lockMsg(w) : msg));
  };
  const wait = c.local ? 0 : loginFails.left(key);
  if (!team && (m.cred || m.name) && wait) return send(c, authInfo(lockMsg(wait)));
  if (!team && m.cred) {
    const cred = String(m.cred).trim().toUpperCase();
    team = Object.values(db.teams).find((t) => t.cred === cred) || null;
    if (!team) return failed('队伍凭据无效，请核对后重试');
  }
  if (!team && m.name) {
    if (!st.allowReg) return send(c, authInfo('本场活动由后台统一发放队伍凭据，请用凭据登录'));
    if (st.eventCode && String(m.code || '').trim() !== st.eventCode) return failed('活动口令不正确');
    const name = cleanName(m.name);
    if (!name) return send(c, authInfo('请输入 1–16 个字的队伍名称'));
    if (nameTaken(name)) return send(c, authInfo('队名已被使用；如果是本队，请用队伍凭据登录'));
    if (!c.local && regHits.left(key)) return send(c, authInfo('新建队伍过于频繁，请稍后再试'));
    if (!c.local) regHits.hit(key);
    team = newTeam(name);
    audit('team.create', { team: name });
    save();
  }
  if (!team) return send(c, authInfo(''));
  enterTeam(c, m, team);
}

/** 进入队伍：认领座位，发欢迎和大厅；有进行中的对局就恢复 */
function enterTeam(c, m, team) {
  const taken = seatsOf(team);
  c.role = 'team';
  c.teamId = team.id;
  // 座位：设备上次用的位置空着就回到原位；否则先到的设备是队员 A，第二台是队员 B，再多的设备不占位
  const pref = m.seat === 0 || m.seat === 1 ? m.seat : -1;
  c.seat = pref >= 0 && !taken[pref] ? pref : !taken[0] ? 0 : !taken[1] ? 1 : -1;
  audit('team.login', { team: team.name, ip: c.ip });
  send(c, { t: 'welcome', token: team.token, team: selfInfo(team), version: VERSION });
  send(c, lobbyFor(team, null, c));
  const room = db.rooms[team.room];
  if (room) {
    if (room.state) sendRaw(c, matchFor(room, room.teams.indexOf(team.id), c));
    if (room.status === 'paused' && ['disconnect', 'restart'].includes(room.pausedBy) && room.teams.every(online)) resume(room, 'reconnect');
    else if (room.state) pushRoom(room); // 通知对手：已重新连线
  }
  markLobby();
}

/** 账号模式的握手：先认人（答题系统账号），再认队（账号所在的队伍；没有就建队，或者用邀请码加入） */
async function acctHello(c, m) {
  const st = db.settings;
  const seq = (c.helloSeq = (c.helloSeq || 0) + 1);
  const key = ipKey(c.ip);
  const info = (msg, extra) => acctAuth(c, msg, extra);
  const failed = (msg) => {
    const w = c.local ? 0 : loginFails.hit(key);
    if (w) audit('login.locked', { ip: c.ip });
    return send(c, info(w ? lockMsg(w) : msg));
  };
  const pw = typeof m.acctUser === 'string' && !!m.acctUser.trim();
  const wait = c.local ? 0 : loginFails.left(key);
  if (wait && (pw || m.cred || m.name)) return send(c, info(lockMsg(wait)));
  const v = await acctVerify(m, c.ip);
  if (seq !== c.helloSeq || !conns.has(c)) return; // 等待期间连接断了，或者又发来了新的握手
  if (c.role === 'team') {
    // 同一台设备重新登录（切换账号等）：先离开原来的队伍
    c.role = '';
    c.teamId = '';
    c.seat = -1;
    markLobby();
  }
  if (!v.user) {
    c.acct = null;
    if (pw && v.bad) {
      audit('acct.fail', { ip: c.ip });
      return failed(v.err);
    }
    return send(c, info(v.err || '', { expired: !!v.expired }));
  }
  c.acct = v.user;
  if (v.fresh) {
    audit('acct.login', { user: v.user.username, ip: c.ip });
    send(c, { t: 'acct', token: v.token, user: v.raw }); // 浏览器存起来，同域时回到答题系统也是登录状态
  }
  let team = teamOfUid(v.user.uid);
  if (team) addMember(team, v.user); // 昵称、班级跟着答题系统更新
  if (!team && m.cred) {
    const cred = String(m.cred).trim().toUpperCase();
    const t = Object.values(db.teams).find((x) => x.cred === cred) || null;
    if (!t) return failed('邀请码无效，请核对后重试');
    if ((t.members || []).length >= ACCT_MAX) return send(c, info(`这支队伍已经有 ${ACCT_MAX} 个账号了`));
    addMember(t, v.user);
    audit('team.join', { team: t.name, user: v.user.username });
    save();
    team = t;
  }
  if (!team && m.name) {
    if (!st.allowReg) return send(c, info('本场活动由后台统一建队，请向主持人要队伍邀请码'));
    if (st.eventCode && String(m.code || '').trim() !== st.eventCode) return failed('活动口令不正确');
    const name = cleanName(m.name);
    if (!name) return send(c, info('请输入 1–16 个字的队伍名称'));
    if (nameTaken(name)) return send(c, info('队名已被使用，换一个吧；如果是本队，请向队友要邀请码'));
    if (!c.local && regHits.left(key)) return send(c, info('新建队伍过于频繁，请稍后再试'));
    if (!c.local) regHits.hit(key);
    team = newTeam(name);
    addMember(team, v.user);
    audit('team.create', { team: name, user: v.user.username });
    save();
  }
  if (!team) return send(c, info(''));
  enterTeam(c, m, team);
}

function sanitizeAction(a) {
  a = a && typeof a === 'object' ? a : {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 32) : undefined);
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 32)) : undefined);
  return { kind: str(a.kind), id: str(a.id), target: Number.isInteger(a.target) ? a.target : str(a.target), seat: a.seat === 0 || a.seat === 1 ? a.seat : undefined, pass: a.pass === true, a: arr(a.a), d: arr(a.d), t: arr(a.t) };
}

function onTeam(c, m) {
  const team = db.teams[c.teamId];
  if (!team) return;
  const room = db.rooms[team.room];
  switch (m.t) {
    case 'teamLeave': {
      // 账号模式：在大厅里退出队伍（房间、对局或匹配中不行）；最后一人退出、且没有对局记录时解散队伍
      if (!ACCOUNT_API || !c.acct) return;
      if (busy(team) || queueOf(team.id)) return send(c, { t: 'error', msg: '房间、对局或匹配中不能退出队伍' });
      const uid = c.acct.uid;
      team.members = (team.members || []).filter((x) => x.uid !== uid);
      const gone = !team.members.length && !db.matches.some((x) => x.teams.includes(team.id));
      audit(gone ? 'team.dissolve' : 'team.leave', { team: team.name, user: c.acct.username });
      if (gone) delete db.teams[team.id];
      save();
      for (const o of conns) {
        if (o.role !== 'team' || o.teamId !== team.id || !(gone || (o.acct && o.acct.uid === uid))) continue;
        o.role = '';
        o.teamId = '';
        o.seat = -1;
        send(o, acctAuth(o, gone ? '队伍已解散' : '已退出队伍'));
      }
      markLobby();
      return;
    }
    case 'cfg': {
      if (team.cfgLocked) return send(c, { t: 'error', msg: '配置已锁定，整场活动不更改' });
      team.cfg = E.normCfg(m.cfg);
      save();
      markLobby();
      return;
    }
    case 'cfgLock': {
      if (team.cfgLocked) return;
      team.cfg = E.normCfg(m.cfg || team.cfg);
      team.cfgLocked = true;
      audit('cfg.lock', { team: team.name, cfg: team.cfg });
      save();
      markLobby();
      markAdmin();
      return;
    }
    case 'seat': {
      const want = m.seat === 0 || m.seat === 1 ? m.seat : -1;
      if (want >= 0 && !canSeat(c, team, want)) return send(c, { t: 'error', msg: '这个位置已由队友的设备认领' });
      c.seat = want;
      markLobby();
      if (room && room.state) pushRoom(room);
      return;
    }
    case 'lineup': {
      if (team.lineupLocked) return send(c, { t: 'error', msg: '阵容已锁定，整场活动不更改' });
      const seat = m.seat === 0 || m.seat === 1 ? m.seat : -1;
      if (seat < 0) return;
      if (!canSeat(c, team, seat)) return send(c, { t: 'error', msg: '这个位置由队友的设备选择角色' });
      const cid = typeof m.cid === 'string' && D.BY_ID[m.cid] ? m.cid : '';
      if (cid && team.lineup[1 - seat] === cid) return send(c, { t: 'error', msg: '队友已经选了这名角色，同队不能重复' });
      team.lineup[seat] = cid;
      save();
      markLobby();
      return;
    }
    case 'lineupLock': {
      if (team.lineupLocked) return;
      if (!team.lineup[0] || !team.lineup[1]) return send(c, { t: 'error', msg: '两名队员都选好角色后才能锁定阵容' });
      team.lineup = D.normLineup(team.lineup);
      team.lineupLocked = true;
      audit('cfg.lock', { team: team.name, lineup: team.lineup });
      save();
      markLobby();
      markAdmin();
      return;
    }
    case 'queue': {
      const mode = m.mode === 'formal' ? 'formal' : 'training';
      if (busy(team)) return send(c, { t: 'error', msg: '当前已在房间中' });
      if (!db.settings.queues[mode]) return send(c, { t: 'error', msg: mode === 'formal' ? '正式随机匹配暂未开放，请等待统一开赛' : '试玩匹配已关闭' });
      if (mode === 'formal') {
        if (db.settings.locked) return send(c, { t: 'error', msg: '已锁分，正式比赛已结束' });
        if (!cfgReady(team)) return send(c, { t: 'error', msg: db.settings.format === 'duo' ? '正式比赛前请先锁定两名队员的角色阵容' : '正式比赛前请先锁定网站、风险与牌组配置' });
        if (formalPlayed(team.id) >= db.settings.maxFormal) return send(c, { t: 'error', msg: `本队已完成 ${db.settings.maxFormal} 场正式比赛` });
      }
      leaveQueues(team.id);
      queues[mode].push({ id: team.id, at: Date.now() });
      audit('queue', { team: team.name, mode });
      markLobby();
      tryMatch(mode);
      return;
    }
    case 'unqueue':
      leaveQueues(team.id);
      return;
    case 'room.create': {
      const mode = m.mode === 'formal' ? 'formal' : 'training';
      if (busy(team)) return send(c, { t: 'error', msg: '当前已在房间中' });
      if (mode === 'formal') {
        if (db.settings.locked) return send(c, { t: 'error', msg: '已锁分，不能创建正式房间' });
        if (!cfgReady(team)) return send(c, { t: 'error', msg: '正式比赛前请先锁定配置' });
        if (formalPlayed(team.id) >= db.settings.maxFormal) return send(c, { t: 'error', msg: '本队正式场次已满' });
      }
      leaveQueues(team.id);
      createRoom(mode, [team.id, null], { code: newCode() });
      audit('room.create', { team: team.name, mode });
      save();
      markLobby();
      return;
    }
    case 'room.join': {
      const code = String(m.code || '').trim();
      const ipk = ipKey(c.ip);
      const wait = c.local ? 0 : joinFails.left(ipk);
      if (wait) return send(c, { t: 'error', msg: lockMsg(wait) });
      const r = Object.values(db.rooms).find((x) => x.status === 'waiting' && x.code === code);
      if (!r) {
        const w = c.local ? 0 : joinFails.hit(ipk);
        return send(c, { t: 'error', msg: w ? lockMsg(w) : '房间码不存在或对局已开始' });
      }
      if (r.teams[0] === team.id) return send(c, { t: 'error', msg: '不能加入自己创建的房间' });
      if (busy(team)) return send(c, { t: 'error', msg: '当前已在房间中' });
      if (!online(r.teams[0])) return send(c, { t: 'error', msg: '房主暂时离线' });
      if (r.mode === 'formal') {
        if (!cfgReady(team)) return send(c, { t: 'error', msg: '正式比赛前请先锁定配置' });
        if (formalPlayed(team.id) >= db.settings.maxFormal) return send(c, { t: 'error', msg: '本队正式场次已满' });
      }
      r.teams[1] = team.id;
      detachTo(team, r.id);
      audit('room.join', { team: team.name, room: r.id });
      startRoom(r);
      return;
    }
    case 'room.leave': {
      if (!room) return;
      if (room.status === 'waiting') {
        abort(room, '房主取消');
        return;
      }
      if (['live', 'paused'].includes(room.status)) {
        if (room.mode === 'formal') return send(c, { t: 'error', msg: '正式比赛进行中不能退出；如有问题请联系现场技术人员' });
        abort(room, `${team.name} 退出了试玩`);
      }
      detachTo(team, '');
      save();
      markLobby();
      send(c, { t: 'left' });
      return;
    }
    case 'act': {
      if (!room || !room.state || room.id !== m.room) return send(c, { t: 'error', msg: '对局不存在或已结束' });
      const a = sanitizeAction(m.action);
      if (room.status === 'paused') return a.kind === 'select' || a.kind === 'aim' ? undefined : send(c, { t: 'error', msg: '对局已暂停，请稍候' });
      if (room.status !== 'live') return send(c, { t: 'error', msg: '对局已结束' });
      const side = room.teams.indexOf(team.id);
      a.seq = Number(m.seq);
      const duo = room.state.fmt === 'duo';
      if (duo && !canSeat(c, team, a.seat)) return a.kind === 'aim' ? undefined : send(c, { t: 'error', msg: '这名队员由队友的设备操作' });
      const r = EN(room.state).act(room.state, side, a);
      if (!r.ok) {
        if (a.kind === 'select' || a.kind === 'aim') return;
        audit('reject', { room: room.id, team: team.name, phase: room.state.phase, err: r.err });
        return send(c, { t: 'error', msg: r.err });
      }
      if (r.quiet) return save();
      if (r.aim) {
        pushRoom(room); // 意向只同步给队友（对手视图里没有），不记审计
        return save();
      }
      audit('act', { room: room.id, team: team.name, round: room.state.round, phase: room.state.phase, seat: duo ? a.seat : undefined, lock: duo ? room.state.teams[side].chars[a.seat].lock : room.state.teams[side].lock });
      if (EN(room.state).isReady(room.state)) advance(room);
      else {
        pushRoom(room);
        save();
      }
      return;
    }
  }
}

function onAdmin(c, m) {
  const st = db.settings;
  const room = m.room ? db.rooms[m.room] : null;
  const reply = (o) => send(c, Object.assign({ t: 'admin.result' }, o));
  switch (m.t) {
    case 'admin.settings': {
      const p = m.settings || {};
      if (p.queues) st.queues = { training: !!p.queues.training, formal: !!p.queues.formal };
      if (p.maxFormal !== undefined) st.maxFormal = Math.min(10, Math.max(1, Number(p.maxFormal) | 0));
      if (p.rankBy) st.rankBy = p.rankBy === 'avg' ? 'avg' : 'total';
      if (p.locked !== undefined) st.locked = !!p.locked;
      if (p.graceSec !== undefined) st.graceSec = Math.min(600, Math.max(10, Number(p.graceSec) | 0));
      if (p.eventCode !== undefined) st.eventCode = String(p.eventCode).trim().slice(0, 20);
      if (p.pool !== undefined && E.POOLS[p.pool]) st.pool = p.pool; // 只影响之后新开的对局，进行中的对局沿用开局时的卡池
      if (p.format !== undefined && FORMATS.includes(p.format)) st.format = p.format; // 同上：只影响之后新开的对局
      for (const k of ['allowReg', 'boardPublic', 'cfgPublic', 'closed']) if (p[k] !== undefined) st[k] = !!p[k];
      if (p.timing) for (const k of Object.keys(E.TIMING)) if (p.timing[k] !== undefined) st.timing[k] = Math.min(600, Math.max(5, Number(p.timing[k]) | 0));
      if (p.timingDuo) for (const k of Object.keys(D.TIMING)) if (p.timingDuo[k] !== undefined) st.timingDuo[k] = Math.min(600, Math.max(5, Number(p.timingDuo[k]) | 0));
      audit('admin.settings', { settings: Object.assign({}, st, { adminKey: undefined }) });
      save();
      markLobby();
      markScreens();
      return reply({ ok: true, msg: '设置已保存' });
    }
    case 'admin.plan':
      return reply({ plan: planStage(m.mode) });
    case 'admin.stage': {
      const r = startStage(m.mode);
      if (r.err) return reply({ err: r.err });
      return reply({ ok: true, msg: m.mode === 'training' ? `试玩已配对：${r.plan.pairs.length} 组并行${r.plan.bye ? `，${r.plan.bye.name} 本时段轮空` : ''}` : `第 ${r.stage} 场已开赛：${r.plan.pairs.length} 组并行${r.plan.bye ? `，${r.plan.bye.name} 轮空` : ''}` });
    }
    case 'admin.endTraining': {
      let n = 0;
      for (const r of Object.values(db.rooms)) {
        if (r.mode === 'training' && ['waiting', 'live', 'paused'].includes(r.status)) {
          abort(r, '试玩时间结束，后台已关闭训练房间');
          n++;
        }
      }
      queues.training.length = 0;
      st.queues.training = false;
      audit('admin.endTraining', { rooms: n });
      save();
      markLobby();
      return reply({ ok: true, msg: `已关闭 ${n} 个训练房间并停止试玩匹配；训练数据不计入成绩` });
    }
    case 'admin.createTeams': {
      const names = (Array.isArray(m.names) ? m.names : []).slice(0, 80).map(cleanName).filter(Boolean);
      const made = [];
      const skipped = [];
      for (const name of names) {
        if (nameTaken(name)) skipped.push(name);
        else made.push(newTeam(name).name);
      }
      audit('admin.createTeams', { made, skipped });
      save();
      markLobby();
      return reply({ ok: true, msg: `已创建 ${made.length} 支队伍${skipped.length ? `；重名跳过：${skipped.join('、')}` : ''}` });
    }
    case 'admin.revoke': {
      for (const t of Object.values(db.teams)) {
        t.token = hex(24);
        t.cred = newCred();
      }
      st.closed = true;
      for (const cc of conns) if (cc.role === 'team') cc.socket.destroy();
      audit('admin.revoke', { teams: Object.keys(db.teams).length });
      save();
      markLobby();
      return reply({ ok: true, msg: '已撤销全部队伍凭据并关闭选手入口' });
    }
    case 'admin.pause':
      if (room) pause(room, 'admin');
      return reply({ ok: true });
    case 'admin.resume':
      if (room) resume(room, 'admin');
      return reply({ ok: true });
    case 'admin.pauseAll':
      Object.values(db.rooms).forEach((r) => pause(r, 'admin'));
      return reply({ ok: true, msg: '已暂停全部进行中的对局' });
    case 'admin.resumeAll':
      Object.values(db.rooms).forEach((r) => r.pausedBy === 'admin' && resume(r, 'admin'));
      return reply({ ok: true, msg: '已恢复全部由后台暂停的对局' });
    case 'admin.abort':
      if (room) abort(room, String(m.reason || '管理员终止').slice(0, 60));
      return reply({ ok: true });
    case 'admin.unlockCfg': {
      const t = db.teams[m.team];
      if (t) {
        t.cfgLocked = false;
        t.cfgDefaulted = false;
        t.lineupLocked = false;
        t.lineupDefaulted = false;
        audit('admin.unlockCfg', { team: t.name });
        save();
        markLobby();
      }
      return reply({ ok: true });
    }
    case 'admin.removeTeam': {
      const t = db.teams[m.team];
      if (!t) return reply({ err: '队伍不存在' });
      if (busy(t) || db.matches.some((x) => x.teams.includes(t.id))) return reply({ err: '该队伍已有对局记录或正在房间中，不能删除' });
      leaveQueues(t.id);
      for (const cc of conns) if (cc.teamId === t.id) cc.socket.destroy();
      delete db.teams[t.id];
      audit('admin.removeTeam', { team: t.name });
      save();
      markLobby();
      return reply({ ok: true });
    }
    case 'admin.void': {
      const x = db.matches.find((mm) => mm.id === m.match);
      if (!x) return reply({ err: '对局不存在' });
      x.void = !!m.void;
      x.note = String(m.note || '').slice(0, 80);
      audit('void', { match: x.id, void: x.void, note: x.note });
      save();
      markLobby();
      markScreens();
      return reply({ ok: true });
    }
  }
}

function onMessage(c, raw) {
  const now = Date.now();
  c.hits = c.hits.filter((t) => now - t < 5000);
  c.hits.push(now);
  if (c.hits.length > 60) return send(c, { t: 'error', msg: '操作过于频繁，请稍候' });
  let m;
  try {
    m = JSON.parse(raw);
  } catch (e) {
    return;
  }
  if (!m || typeof m.t !== 'string') return;
  try {
    if (m.t === 'ping') return send(c, { t: 'pong', now: Date.now() });
    if (m.t === 'ack') return void (c.wait = 0); // 客户端已收到上一帧快照
    if (m.t === 'hello') return onHello(c, m);
    if (c.role === 'team') return onTeam(c, m);
    if (c.role === 'admin' && m.t.startsWith('admin.')) return onAdmin(c, m);
  } catch (e) {
    audit('error', { err: String((e && e.stack) || e).slice(0, 500) });
    send(c, { t: 'error', msg: '服务器处理失败，已记录' });
  }
}

function onClose(c) {
  conns.delete(c);
  if (c.role === 'team' && c.teamId && seatOf(c) >= 0 && online(c.teamId)) {
    // 队友的设备还在线：座位空出来了，刷新大厅和对局里的座位状态
    const t = db.teams[c.teamId];
    const r = t && db.rooms[t.room];
    markLobby();
    if (r && r.state) pushRoom(r);
  }
  if (c.role !== 'team' || !c.teamId || online(c.teamId)) return;
  const team = db.teams[c.teamId];
  if (!team) return;
  audit('disconnect', { team: team.name });
  leaveQueues(team.id);
  const room = db.rooms[team.room];
  if (room && room.status === 'live') {
    room.graceUntil = Date.now() + db.settings.graceSec * 1000; // 掉线暂停受影响房间，超过宽限时间自动恢复计时
    pause(room, 'disconnect');
  } else if (room) pushRoom(room);
  markLobby();
}

/* ================= 大屏与后台快照 ================= */
function screenSnapshot() {
  const st = db.settings;
  const now = Date.now();
  const teams = Object.values(db.teams);
  // 公开赛程：进行中的对局 + 本场次已结束的对局（及 5 分钟内结束的其他对局）
  const shown = (r) => r.state && (['live', 'paused'].includes(r.status) || (r.status === 'ended' && ((r.mode === 'formal' && r.stage && r.stage === db.stage) || now - (r.endedAt || 0) < 300000)));
  return {
    t: 'screen',
    now,
    stage: db.stage,
    settings: publicSettings(),
    online: onlineTeams(),
    teams: teams.length,
    ready: teams.filter(cfgReady).length,
    rooms: Object.values(db.rooms)
      .filter(shown)
      .sort((x, y) => (x.status === 'ended') - (y.status === 'ended') || (y.mode === 'formal') - (x.mode === 'formal') || y.stage - x.stage || x.created - y.created)
      .map((r) => ({ id: r.id, mode: r.mode, status: r.status, stage: r.stage, deadline: r.deadline, remaining: r.status === 'paused' ? r.remaining : Math.max(0, r.deadline - now), pausedBy: r.pausedBy || '', view: EN(r.state).publicView(r.state) })),
    board: st.boardPublic ? board().map((r) => ({ rank: r.rank, name: r.name, played: r.played, wins: r.wins, draws: r.draws, losses: r.losses, base: r.base, bonus: r.bonus, total: r.total, avg: r.avg, defOk: r.defOk })) : [],
    configs: st.cfgPublic ? teams.map((t) => ({ name: t.name, cfg: t.cfg, lineup: t.lineup, locked: cfgReady(t) })).sort((a, b) => a.name.localeCompare(b.name, 'zh')) : null,
    recent: db.matches.filter((m) => !m.void).slice(-8).reverse().map((m) => ({ stage: m.stage, names: m.names, total: m.final.total, win: m.final.win })),
    entry: entries(),
  };
}
function adminSnapshot() {
  return {
    t: 'admin',
    now: Date.now(),
    version: VERSION,
    stage: db.stage,
    settings: Object.assign({}, db.settings, { adminKey: undefined }),
    acct: ACCOUNT_API ? ACCOUNT_LABEL : '',
    trainingCount: db.trainingCount,
    teams: Object.values(db.teams).map((t) => {
      const r = db.rooms[t.room];
      return { id: t.id, name: t.name, cred: t.cred, members: membersOf(t), online: online(t.id), cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, lineup: t.lineup, lineupLocked: !!t.lineupLocked, lineupDefaulted: !!t.lineupDefaulted, seats: seatsOf(t), room: r ? { mode: r.mode, status: r.status, code: r.code } : null, byes: t.byes || 0, tbyes: t.tbyes || 0, played: formalPlayed(t.id), queue: queueOf(t.id) };
    }),
    rooms: Object.values(db.rooms).map((r) => ({
      id: r.id, code: r.code, mode: r.mode, status: r.status, stage: r.stage, pausedBy: r.pausedBy, reason: r.reason,
      remaining: r.status === 'paused' ? r.remaining : Math.max(0, r.deadline - Date.now()),
      names: r.teams.map((id) => (id && db.teams[id] ? db.teams[id].name : '（等待加入）')),
      online: r.teams.map((id) => !!id && online(id)),
      fmt: r.state ? r.state.fmt || 'classic' : r.fmt || 'classic',
      round: r.state ? r.state.round : 0, phase: r.state ? r.state.phase : '', score: r.state ? r.state.teams.map((t) => t.score) : [], wins: r.state ? r.state.teams.map((t) => t.wins) : [],
      locked: r.state ? (r.state.fmt === 'duo' ? D.waiting(r.state).map((w) => !w) : r.state.teams.map((t) => !!t.lock)) : [],
      chars: r.state && r.state.fmt === 'duo' ? r.state.teams.map((t) => t.chars.map((ch) => ({ cid: ch.cid, max: ch.max }))) : null,
      server: r.state && r.state.fmt === 'duo' && r.state.v === 2 ? r.state.teams.map((t) => ({ hp: t.server.hp, max: t.server.max })) : null,
    })),
    queues: { training: queues.training.map((q) => db.teams[q.id] && db.teams[q.id].name), formal: queues.formal.map((q) => db.teams[q.id] && db.teams[q.id].name) },
    matches: db.matches.map((m) => ({ id: m.id, fmt: m.fmt || 'classic', stage: m.stage, names: m.names, base: m.final.base, bonus: m.final.bonus, total: m.final.total, win: m.final.win, ended: m.ended, void: m.void, note: m.note })),
    board: board(),
    entry: entries(),
    audit: auditTail.slice(-150),
  };
}

let lobbyDirty = false;
let screenDirty = false;
let adminDirty = false;
function markLobby() {
  lobbyDirty = true;
  screenDirty = true;
  adminDirty = true;
}
function markScreens() {
  screenDirty = true;
}
function markAdmin() {
  adminDirty = true;
}
// 快照流控：大厅、大屏、后台每次推的都是完整状态。客户端 hello 带 flow: 1 时，上一帧没回确认（ack）就先不推，
// 只记下「欠一帧」，确认后在下一拍补发最新状态。外网或弱网下消息不会越积越多、画面不会越来越滞后；
// 本机和局域网确认只要几毫秒，推送节奏不变。旧客户端不带 flow，照常每拍推送。
const FLOW_WAIT = 10000; // 超过 10 秒仍未确认，照常再推一帧
function ready(c) {
  if (c.flow && c.wait && Date.now() - c.wait < FLOW_WAIT) {
    c.owe = true;
    return false;
  }
  c.owe = false;
  c.wait = c.flow ? Date.now() : 0;
  return true;
}
setInterval(() => {
  const lobby = lobbyDirty;
  const screen = screenDirty;
  const admin = adminDirty;
  lobbyDirty = screenDirty = adminDirty = false;
  let b = null;
  let screenData = null;
  let adminData = null;
  for (const c of conns) {
    if (c.role === 'team') {
      const team = db.teams[c.teamId];
      if (team && (lobby || c.owe) && ready(c)) send(c, lobbyFor(team, b || (b = board()), c));
    } else if (c.role === 'screen') {
      if ((screen || c.owe) && ready(c)) sendRaw(c, screenData || (screenData = JSON.stringify(screenSnapshot())));
    } else if (c.role === 'admin') {
      if ((admin || c.owe) && ready(c)) sendRaw(c, adminData || (adminData = JSON.stringify(adminSnapshot())));
    }
  }
}, 300);

// 服务端统一时钟：截止自动推进；掉线宽限到期自动恢复；匹配队列
setInterval(() => {
  const now = Date.now();
  for (const room of Object.values(db.rooms)) {
    if (room.status === 'live' && room.state && now >= room.deadline) advance(room);
    else if (room.status === 'paused' && ['disconnect', 'restart'].includes(room.pausedBy) && room.graceUntil && now >= room.graceUntil) {
      audit('grace.expired', { room: room.id });
      resume(room, 'grace');
    } else if (room.status === 'waiting' && !online(room.teams[0]) && now - room.created > 180000) abort(room, '房主离线');
  }
  tryMatch('training');
  tryMatch('formal');
}, 250);

/* ================= WebSocket（RFC 6455 最小实现） ================= */
function sendFrame(c, op, data) {
  if (c.socket.destroyed || !c.socket.writable) return;
  const len = data.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | op, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | op;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | op;
    head[1] = 127;
    head.writeUInt32BE(Math.floor(len / 2 ** 32), 2);
    head.writeUInt32BE(len >>> 0, 6);
  }
  c.socket.write(Buffer.concat([head, data]));
}
const sendRaw = (c, str) => sendFrame(c, 1, Buffer.from(str));
const send = (c, obj) => sendRaw(c, JSON.stringify(obj));

function closeConn(c, code) {
  c.closed = true;
  if (!c.socket.destroyed) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code || 1000, 0);
    sendFrame(c, 0x8, b);
    c.socket.end();
    setTimeout(() => c.socket.destroy(), 1000).unref();
  }
}

function onData(c, chunk) {
  if (c.closed) return;
  c.buf = c.buf.length ? Buffer.concat([c.buf, chunk]) : chunk;
  while (c.buf.length >= 2) {
    const b0 = c.buf[0];
    const b1 = c.buf[1];
    const fin = (b0 & 0x80) !== 0;
    const op = b0 & 0x0f;
    let len = b1 & 0x7f;
    let off = 2;
    if (!(b1 & 0x80)) return closeConn(c, 1002); // 客户端帧必须带掩码
    if (len === 126) {
      if (c.buf.length < 4) return;
      len = c.buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (c.buf.length < 10) return;
      if (c.buf.readUInt32BE(2) !== 0) return closeConn(c, 1009);
      len = c.buf.readUInt32BE(6);
      off = 10;
    }
    if (len > MAX_MSG) return closeConn(c, 1009);
    if (c.buf.length < off + 4 + len) return;
    const mask = c.buf.subarray(off, off + 4);
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = c.buf[off + 4 + i] ^ mask[i & 3];
    c.buf = c.buf.subarray(off + 4 + len);
    if (op === 0x8) return closeConn(c, 1000);
    if (op === 0x9) {
      sendFrame(c, 0xa, payload);
      continue;
    }
    if (op === 0xa) {
      c.alive = true;
      continue;
    }
    if (op === 0x1 || op === 0x2 || op === 0x0) {
      if (op !== 0x0) c.frags = [];
      c.frags.push(payload);
      if (c.frags.reduce((n, p) => n + p.length, 0) > MAX_MSG) return closeConn(c, 1009);
      if (fin) {
        const msg = Buffer.concat(c.frags).toString('utf8');
        c.frags = [];
        c.alive = true;
        onMessage(c, msg);
      }
      continue;
    }
    return closeConn(c, 1002);
  }
}

function onUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  const up = req.url.split('?')[0];
  if ((BASE_PATH && up.startsWith(BASE_PATH + '/') ? up.slice(BASE_PATH.length) : up) !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 15000);
  const who = peerInfo(req);
  const c = { socket, buf: Buffer.alloc(0), frags: [], alive: true, role: '', teamId: '', ip: who.ip, local: who.local, hits: [], flow: false, wait: 0, owe: false };
  conns.add(c);
  socket.on('data', (d) => onData(c, d));
  socket.on('close', () => onClose(c));
  socket.on('error', () => socket.destroy());
}

setInterval(() => {
  for (const c of conns) {
    if (!c.alive) {
      c.socket.destroy();
      continue;
    }
    c.alive = false;
    sendFrame(c, 0x9, Buffer.alloc(0));
  }
}, 20000);

/* ================= HTTP ================= */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const ROUTES = { '/': 'index.html', '/screen': 'screen.html', '/admin': 'admin.html' };
const HEADERS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' };

function csv(rows) {
  return '﻿' + rows.map((r) => r.map((v) => `"${String(v === undefined || v === null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
}
function exportData(kind) {
  const b = board();
  if (kind === 'board.csv') return csv([['排名', '队伍', '有效场次', '胜', '平', '负', '基础积分', '胜场奖励', '总积分', '场均总积分', '成功防御'], ...b.map((r) => [r.rank, r.name, r.played, r.wins, r.draws, r.losses, r.base, r.bonus, r.total, r.avg, r.defOk])]);
  if (kind === 'matches.csv') {
    return csv([
      ['场次批次', '对局ID', '蓝方', '红方', '蓝方基础', '红方基础', '蓝方奖励', '红方奖励', '蓝方总分', '红方总分', '胜者', '结束时间', '作废', '备注', '赛制', '蓝方阵容', '红方阵容'],
      ...db.matches.map((m) => [m.stage || '随机匹配', m.id, m.names[0], m.names[1], m.final.base[0], m.final.base[1], m.final.bonus[0], m.final.bonus[1], m.final.total[0], m.final.total[1], m.final.win < 0 ? '平局' : m.names[m.final.win], new Date(m.ended).toLocaleString('zh-CN'), m.void ? '是' : '', m.note, m.fmt === 'duo' ? '2V2 组队' : '经典 1V1', ...[0, 1].map((i) => (m.fmt === 'duo' && m.cfgs && m.cfgs[i] && m.cfgs[i].chars ? m.cfgs[i].chars.map(D.charName).join(' + ') : ''))]),
    ]);
  }
  return JSON.stringify({ exportedAt: new Date().toISOString(), version: VERSION, settings: Object.assign({}, db.settings, { adminKey: undefined }), teams: Object.values(db.teams).map((t) => ({ id: t.id, name: t.name, cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, lineup: t.lineup, lineupLocked: !!t.lineupLocked, lineupDefaulted: !!t.lineupDefaulted, byes: t.byes || 0 })), matches: db.matches, board: b, trainingCount: db.trainingCount }, null, 2);
}

const server = http.createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch (e) {
    res.writeHead(400, HEADERS);
    return res.end('bad request');
  }
  if (BASE_PATH && p === BASE_PATH) {
    // 子路径要带结尾斜杠，页面里的相对地址才对
    const q = req.url.indexOf('?');
    res.writeHead(301, Object.assign({ Location: BASE_PATH + '/' + (q >= 0 ? req.url.slice(q) : '') }, HEADERS));
    return res.end();
  }
  if (BASE_PATH && p.startsWith(BASE_PATH + '/')) p = p.slice(BASE_PATH.length);
  if (p === '/api/health') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, HEADERS));
    return res.end(JSON.stringify({ ok: true, version: VERSION, teams: Object.keys(db.teams).length, online: onlineTeams() }));
  }
  const exp = p.match(/^\/api\/export\/(board\.csv|matches\.csv|data\.json)$/);
  if (exp) {
    const who = peerInfo(req);
    const key = ipKey(who.ip);
    const wait = who.local ? 0 : adminFails.left(key);
    if (wait) {
      res.writeHead(429, Object.assign({ 'Retry-After': String(Math.ceil(wait / 1000)) }, HEADERS));
      return res.end('too many attempts');
    }
    if (!safeEq(req.headers['x-admin-key'] || '', db.settings.adminKey)) {
      audit('admin.denied', { ip: who.ip, via: 'export' });
      if (!who.local && adminFails.hit(key)) audit('admin.locked', { ip: who.ip });
      res.writeHead(403, HEADERS);
      return res.end('forbidden');
    }
    audit('admin.export', { kind: exp[1] });
    res.writeHead(200, Object.assign({ 'Content-Type': exp[1].endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8' }, HEADERS));
    return res.end(exportData(exp[1]));
  }
  let file;
  if (ROUTES[p]) file = path.join(PUBLIC_DIR, ROUTES[p]);
  else if (p === '/engine.js' || p === '/kb.js' || p === '/duo.js') file = path.join(__dirname, 'shared', p.slice(1));
  else {
    file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) file = null;
  }
  if (NO_ART && file && (path.basename(file).toLowerCase() === 'ai-cast.webp' || /[\\/]assets[\\/]chars[\\/]/i.test(file))) file = null; // 隐藏形象：不对外提供对照图和 2V2 角色立绘（macOS 文件名不分大小写）
  if (!file || req.method !== 'GET') {
    res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, HEADERS));
    return res.end('Not found');
  }
  // 缓存：按文件大小和修改时间生成 ETag，再次打开时浏览器只需确认没变（304，不重传）；
  // 立绘等图片允许浏览器和 CDN 缓存 1 小时。外网时每台设备不必每次重下约 330 KB 的对照图和 150 KB 的页面。
  const notFound = () => {
    res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, HEADERS));
    res.end('Not found');
  };
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return notFound();
    const tag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${NO_ART ? '-n' : ''}"`; // 隐藏形象时页面内容不同，标签也不同
    const head = Object.assign({ 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }, HEADERS, { ETag: tag });
    if (/\.(webp|png|jpe?g|svg|ico)$/i.test(file)) head['Cache-Control'] = 'public, max-age=3600';
    if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(tag)) {
      res.writeHead(304, head);
      return res.end();
    }
    fs.readFile(file, (err2, buf) => {
      if (err2) return notFound();
      // 隐藏形象：卡面立绘区域只留深色底纹
      if (NO_ART && /(^|[\\/])(index|screen)\.html$/i.test(file)) buf = Buffer.from(String(buf).replace('--sheet:url(assets/ai-cast.webp)', '--sheet:none').replace('data-art="1"', 'data-art="0"'));
      res.writeHead(200, head);
      res.end(buf);
    });
  });
});
server.on('upgrade', onUpgrade);

load();
server.listen(PORT, HOST, () => {
  const all = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  // 只列出选手真正能访问到的地址：监听全部网卡时列出所有局域网 IP；只监听本机（127.0.0.1）时不列
  const addrs = HOST === '0.0.0.0' || HOST === '::' ? all : all.filter((a) => a === HOST);
  const base = (addrs[0] ? `http://${addrs[0]}` : 'http://localhost') + `:${PORT}`;
  LAN_ENTRY.push(...addrs.map((a) => `http://${a}:${PORT}/`));
  console.log(`\nCYBER ARENA 联机服务器 v${VERSION} 已启动`);
  console.log(`  选手端  ${base}/`);
  console.log(`  大屏    ${base}/screen`);
  // 在终端里直接运行时显示管理口令；作为服务在后台运行（systemd、PM2 等，输出写进日志）时只提示保管位置，口令不进日志
  const keyNote = process.stdout.isTTY ? `管理口令：${db.settings.adminKey}` : process.env.ADMIN_KEY ? '管理口令：见环境变量 ADMIN_KEY' : `管理口令：保存在 ${DB_FILE} 的 settings.adminKey`;
  console.log(`  后台    ${base}/admin   ${keyNote}`);
  if (addrs.length > 1) console.log(`  其他网卡地址：${addrs.slice(1).join('、')}`);
  console.log(`  本机    http://localhost:${PORT}/`);
  console.log(`  数据    ${DATA_DIR}`);
  if (PUBLIC_URL) console.log(`  公网    ${PUBLIC_URL}`);
  if (ACCOUNT_API) console.log(`  账号    用${ACCOUNT_LABEL}的账号登录（${ACCOUNT_API}）`);
  if (BASE_PATH) console.log(`  子路径  ${BASE_PATH}/`);
  if (NO_ART) console.log('  形象    已隐藏（--no-art）');
  console.log('');
  save();
  if (TUNNEL) startTunnel();
});

/* ================= 外网临时地址（cloudflared 快速隧道，无需账号） ================= */
// 本机跑服务器，cloudflared 把 https://<随机词>.trycloudflare.com 转发到本机端口；关掉服务器即停止外网访问。
let tunnel = null;
let tunnelTries = 0;
let stopping = false;
let awake = false;
function setTunnelUrl(u) {
  tunnelUrl = u;
  markLobby();
}
function startTunnel() {
  const bin = process.env.CLOUDFLARED || 'cloudflared';
  const target = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST;
  if (!tunnelTries) console.log('正在申请外网临时地址（cloudflared 快速隧道）…');
  let log = '';
  let found = false;
  const p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://${target}:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  tunnel = p;
  const onOut = (d) => {
    log = (log + d).slice(-8000);
    const m = !found && log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
    if (!m) return;
    found = true;
    tunnelTries = 0;
    setTunnelUrl(m[0] + '/');
    console.log(`\n  外网入口  ${tunnelUrl}      ← 发给不在同一 Wi-Fi 的队伍（大屏和后台会自动显示）`);
    console.log(`  外网大屏  ${tunnelUrl}screen`);
    console.log(`  外网后台  ${tunnelUrl}admin`);
    console.log('  提醒：拿到链接的任何人都能打开。建议在后台「设置」里填写活动口令；新地址可能要等几十秒才能访问；关掉本窗口即停止外网访问。');
    console.log('');
  };
  p.stdout.on('data', onOut);
  p.stderr.on('data', onOut);
  p.on('error', (e) => {
    tunnel = null;
    if (e.code === 'ENOENT') {
      stopping = true; // 没装就不再重试
      console.log('未找到 cloudflared，外网地址没有开启，局域网照常可用。安装方法：Mac 运行 brew install cloudflared；Windows 运行 winget install --id Cloudflare.cloudflared；装好后重新启动。');
    } else console.log('cloudflared 启动失败：' + e.message);
  });
  p.on('exit', (code) => {
    if (tunnel === p) tunnel = null;
    if (tunnelUrl) setTunnelUrl('');
    if (stopping) return;
    const wait = Math.min(60, 5 * 2 ** tunnelTries++);
    const tail = log.trim().split('\n').slice(-3).join('\n');
    console.log(`外网隧道已断开（退出码 ${code}），${wait} 秒后重新申请；外网地址会变，大屏会自动显示新地址。${found ? '' : '\n' + tail}`);
    setTimeout(() => !stopping && startTunnel(), wait * 1000);
  });
  // Mac 上阻止系统闲置睡眠（服务器进程退出时自动解除），避免无人操作时外网断开
  if (process.platform === 'darwin' && !awake) {
    awake = true;
    spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {});
  }
}

function shutdown() {
  stopping = true;
  if (tunnel) tunnel.kill();
  flush();
  auditStream.end();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // 直接关掉终端窗口：先存档，再一并关闭外网隧道
