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
const DEF_HINTS = ['auto', 'show', 'hide'];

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
// 答题系统里哪些角色的账号登录卡牌就是管理台（逗号分隔），默认只有超级管理员 owner；设成空就只能用管理口令。管理口令一直可用，作应急入口
const ADMIN_ROLES = String(process.env.ADMIN_ROLES === undefined ? 'owner' : process.env.ADMIN_ROLES).split(/[\s,，]+/).filter((x) => /^[\w-]{1,20}$/.test(x));
const ROLE_NAMES = { owner: '超级管理员', host: '主持人', judge: '评委', student: '同学' };
const roleName = (r) => ROLE_NAMES[r] || r;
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
    funcs: D.normFuncs(), // 2V2 功能牌发放规则，开局时固定
    defHint: 'auto', // 2V2 防御牌提示，保存后对进行中的对局同步生效
    format: 'duo', // 赛制：duo 2V2 组队（默认）/ classic 经典 1V1（新开的对局生效）
  },
  teams: {},
  rooms: {},
  matches: [],
  ko: null,
  cup: null,
  trainingCount: 0,
  stage: 0,
  seq: 0,
  savedAt: 0,
  ctl: { mode: 'auto', room: '', until: 0, title: '' }, // 大屏遥控：自动轮换 / 聚焦一场 / 只看排行榜 / 倒计时 / 淘汰赛对阵
  notice: null, // 全场公告：{ text, level, at, by }，同时显示在大屏和选手端
};

const SCREEN_MODES = ['auto', 'focus', 'board', 'countdown', 'bracket'];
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
    db.settings.funcs = D.normFuncs(db.settings.funcs);
    if (!DEF_HINTS.includes(db.settings.defHint)) db.settings.defHint = 'auto';
    for (const t of Object.values(db.teams)) if (!Array.isArray(t.lineup)) t.lineup = ['', ''];
    if (!db.ctl || !SCREEN_MODES.includes(db.ctl.mode)) db.ctl = { mode: 'auto', room: '', until: 0, title: '' };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('读取存档失败，已使用空白数据：', e.message);
  }
  if (process.env.ADMIN_KEY) db.settings.adminKey = process.env.ADMIN_KEY;
  if (process.env.EVENT_CODE !== undefined) db.settings.eventCode = process.env.EVENT_CODE;
  if (!db.settings.adminKey) db.settings.adminKey = crypto.randomBytes(4).toString('hex');
  const now = Date.now();
  for (const room of Object.values(db.rooms)) {
    if (room.friends) {
      for (const p of room.friends) p.until = Math.min(p.until || Infinity, now + FRIEND_GRACE);
    }
    if (room.solo && !soloLive(room)) { delete db.rooms[room.id]; continue; }
    room.notes ||= [[], []];
    // v3.0 及更早的 2V2 对局（队员各自掉血、没有抽卡）不能按新规则续打：终止，请双方重新开局
    if (room.state && room.state.fmt === 'duo' && room.state.v !== 2 && ['live', 'paused'].includes(room.status)) {
      room.status = 'aborted';
      room.reason = '规则已升级（保卫服务器 + 抽卡），旧对局无法续打，请重新开局';
      room.deadline = 0;
      continue;
    }
    if (room.state && room.state.fmt === 'duo' && room.state.v === 2) {
      for (const tm of room.state.teams) for (const ch of tm.chars) ch.cp ??= D.CP_START;
    }
    if (room.status === 'live') {
      room.status = 'paused';
      room.pausedBy = 'restart';
      room.remaining = Math.max(5000, (room.deadline || 0) - (db.savedAt || now));
      room.graceUntil = now + (room.cup ? 60 : db.settings.graceSec) * 1000;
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
let auditBy = ''; // 正在处理哪位管理员的操作：账号登录记用户名，口令登录记「管理口令」
function audit(ev, data) {
  const e = Object.assign({ ts: Date.now(), ev }, auditBy ? { by: auditBy } : null, data);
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

// classic 是单人赛制的分榜键，所有新对局统一用 D 引擎开局选角。
const selectedFormat = (t) => queueOf(t.id)?.fmt || (inTeamRoom(t) && db.rooms[t.room].fmt) || t.selectedFormat || db.settings.format;
const teamLineup = (t, fmt) => fmt === 'classic' ? (t.singleLineup || ['', '']) : (t.lineup || ['', '']);
const timingOf = (fmt) => (fmt === 'duo' ? db.settings.timingDuo : db.settings.timing);
const phaseMs = (phase, fmt) => Math.max(5, Number(timingOf(fmt)[phase]) || (fmt === 'duo' ? D.TIMING : E.TIMING)[phase] || 30) * 1000;

/* ================= 战绩与排名（第八章） ================= */
// 无 fmt 的历史成绩来自经典赛制。
const countsForBoard = (m, fmt) => !m.void && !m.cup && !m.ko && (m.fmt || 'classic') === fmt;
function met(a, b, fmt = db.settings.format) {
  return db.matches.filter((m) => countsForBoard(m, fmt) && m.teams.includes(a) && m.teams.includes(b)).length;
}
function formalPlayed(id, fmt = db.settings.format) {
  return db.matches.filter((m) => countsForBoard(m, fmt) && m.teams.includes(id)).length;
}
// 后台对某场成绩的分数修正（带原因、操作人）：side 是蓝方 0 / 红方 1
const adjOf = (m, i) => (Array.isArray(m.adj) ? m.adj : []).reduce((sum, a) => sum + (a.side === i ? a.delta : 0), 0);
function board(fmt = db.settings.format) {
  const rows = {};
  for (const t of Object.values(db.teams)) rows[t.id] = { id: t.id, name: t.name, played: 0, wins: 0, draws: 0, losses: 0, base: 0, bonus: 0, adj: 0, total: 0, defOk: 0 };
  for (const m of db.matches) {
    if (!countsForBoard(m, fmt)) continue;
    m.teams.forEach((id, i) => {
      const r = rows[id];
      if (!r) return;
      r.played++;
      r.base += m.final.base[i];
      r.bonus += m.final.bonus[i];
      r.adj += adjOf(m, i);
      r.total += m.final.total[i] + adjOf(m, i);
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
function inTeamRoom(t) {
  const r = t && db.rooms[t.room];
  return !!r && ['waiting', 'live', 'paused'].includes(r.status);
}

// 单排、好友房按账号占位。原队的其他成员仍可单独参赛，整队操作则要等所有人返回。
function personalBusy(t) {
  if (!ACCOUNT_API || !t?.members?.length) return false;
  if (t.members.some((p) => soloQueue.has(p.uid))) return true;
  const member = (p) => !p.bot && t.members.some((m) => m.uid === p.uid);
  return Object.values(db.rooms).some((r) =>
    (r.status === 'waiting' && r.friends?.some(member)) ||
    (soloLive(r) && r.solo.some((side) => side.some(member))));
}
function busy(t) {
  return inTeamRoom(t) || personalBusy(t) || cup.reserved(t?.id);
}

/* 2V2 座位按连接分配。只有上场队员能代打空位，观战员须先换到空位。 */
const playerSeat = (seat) => seat === 0 || seat === 1;
const seatOf = (c) => (playerSeat(c.seat) || c.seat === 2 ? c.seat : -1);
function occupants(team, except) {
  const slots = [null, null, null];
  if (team) for (const c of conns) {
    if (c !== except && c.role === 'team' && c.teamId === team.id && seatOf(c) >= 0) slots[c.seat] = c;
  }
  return slots;
}
// 单人模式只给一条连接发放两个角色的操作权，不改变组队模式的真实座位。
const pilots = new WeakMap();
function pilot(t) {
  let owner = pilots.get(t);
  if (!conns.has(owner) || owner.role !== 'team' || owner.teamId !== t.id) {
    const peers = [...conns].filter(c => c.role === 'team' && c.teamId === t.id);
    owner = peers.find(c => playerSeat(c.seat)) || peers[0];
    if (owner) pilots.set(t, owner);
  }
  return owner;
}
function battleSeats(t, fmt) {
  if (fmt !== 'classic') return ownSeats(t);
  const c = pilot(t);
  return { seats: [!!c, false, false], seatNames: [c?.acct?.nickname || '', '', ''] };
}
const battleSeat = (t, c, fmt) => fmt === 'classic' ? (pilot(t) === c ? 0 : -1) : seatOf(c);
const seatsOf = (team) => occupants(team).map(Boolean);
// 昵称只进本队的大厅和对局，管理台仍单独用成员列表标明账号位置。
function ownSeats(team) {
  const slots = occupants(team);
  return { seats: slots.map(Boolean), seatNames: slots.map((c) => ACCOUNT_API && c?.acct ? c.acct.nickname : '') };
}
function canSeat(c, team, seat) {
  if (seat === -1) return true;
  if (!playerSeat(seat) && seat !== 2) return false;
  const slots = occupants(team, c);
  return !slots[seat] && (seat !== 2 || !!(slots[0] && slots[1]));
}

function selfInfo(t, list) {
  const b = (list || board(selectedFormat(t))).find((r) => r.id === t.id);
  const pub = db.settings.boardPublic;
  return { id: t.id, name: t.name, cred: t.cred, members: ACCOUNT_API ? membersOf(t) : undefined, cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, lineup: teamLineup(t, selectedFormat(t)), byes: t.byes || 0, played: b ? b.played : 0, rank: pub && b ? b.rank : 0, record: b ? Object.assign({}, b, { rank: pub ? b.rank : 0 }) : null };
}
function publicSettings() {
  const s = db.settings;
  return { queues: s.queues, maxFormal: s.maxFormal, rankBy: s.rankBy, locked: s.locked, timing: s.timing, timingDuo: s.timingDuo, needCode: !!s.eventCode, allowReg: s.allowReg, boardPublic: s.boardPublic, cfgPublic: s.cfgPublic, pool: s.pool, format: s.format, defHint: s.defHint, funcs: s.funcs, entry: entries()[0] || '', pub: !!(PUBLIC_URL || tunnelUrl), acct: ACCOUNT_API ? ACCOUNT_LABEL : '' };
}
function queueOf(id) {
  for (const mode of ['training', 'formal']) {
    const q = queues[mode].find((x) => x.id === id);
    if (q) return { mode, fmt: q.fmt, since: q.at };
  }
  return null;
}
const pubNotice = () => (db.notice ? { text: db.notice.text, level: db.notice.level, at: db.notice.at } : null);
function lobbyFor(t, b, c) {
  const fmt = selectedFormat(t);
  b = b || board(fmt);
  const room = db.rooms[t.room];
  return {
    t: 'lobby',
    now: Date.now(),
    team: selfInfo(t, b),
    ko: koFor(t.id),
    cup: cup.snapshot('team', t, c),
    seat: c ? battleSeat(t, c, fmt) : -1,
    ...battleSeats(t, fmt),
    queue: queueOf(t.id),
    personalBusy: personalBusy(t),
    waitRoom: room && room.status === 'waiting' ? { code: room.code, mode: room.mode } : null,
    online: onlineTeams(),
    teams: Object.keys(db.teams).length,
    stage: db.stage,
    settings: { ...publicSettings(), format: fmt },
    board: db.settings.boardPublic ? b.slice(0, 10).map((r) => ({ rank: r.rank, name: r.name, played: r.played, wins: r.wins, total: r.total, avg: r.avg, me: r.id === t.id })) : [],
    acct: ACCOUNT_API ? { label: ACCOUNT_LABEL, home: ACCOUNT_HOME, user: pubAcct(c && c.acct), max: ACCT_MAX } : null,
    notice: pubNotice(),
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
    ko: room.ko ? room.ko.label : '',
    cup: room.cup,
    byePractice: !!room.byePractice,
    manual: !!room.manual,
    matchNo: (room.matchNos && room.matchNos[side]) || 0,
    deadline: room.deadline,
    remaining: room.status === 'paused' ? room.remaining : Math.max(0, room.deadline - now),
    pausedBy: room.pausedBy || '',
    reason: room.reason || '',
    now,
    solo: !!room.solo,
    ...(room.invited ? { invited: true, side, bots: room.solo[side].map((p) => !!p.bot), opBots: room.solo[1 - side].map((p) => !!p.bot) } : {}),
    opOnline: room.solo ? soloSideHere(room, 1 - side) : online(room.teams[1 - side]),
    timing: timingOf(room.state && room.state.fmt),
    fmt: room.fmt || 'classic',
    ...(room.solo ? soloSeats(room, side) : battleSeats(db.teams[room.teams[side]], room.fmt)),
  };
}
const teamView = (room, side) => EN(room.state).view(room.state, side, { defHint: db.settings.defHint });
// 同队设备共享同一份视图和观战记录，只有 you 随设备变化。私有更新不通知另一方。
function pushSide(room, side) {
  const tid = room.teams[side];
  if (!room.state || (!room.solo && db.teams[tid]?.room !== room.id)) return;
  const data = JSON.stringify({ t: 'match', room: roomInfo(room, side), view: teamView(room, side), notes: room.notes[side] });
  for (const c of conns) {
    const recipient = room.solo ? soloOwn(c, room) && c.soloSide === side : c.role === 'team' && c.teamId === tid;
    if (recipient) sendRaw(c, data.slice(0, -1) + `,"you":${room.solo ? seatOf(c) : battleSeat(db.teams[tid], c, room.fmt)}}`);
  }
}
function pushRoom(room) {
  if (room.state) room.teams.forEach((_, side) => pushSide(room, side));
  markScreens();
  markAdmin();
}

/* ================= 房间与对局 ================= */
const queues = { training: [], formal: [] };

/* 个人随机匹配只认答题账号。排队不创建队伍，房间内临时分组，不占用原队的座位、阵容和成绩。 */
const soloQueue = new Map(); // 账号 id -> 唯一连接和入队时间。等待时断开即退队。
const acceptsSolo = () => !!ACCOUNT_API && !db.settings.closed && db.settings.queues.training;
const soloLive = (r) => !!r?.solo && (r.status === 'live' || r.status === 'paused');
const soloOnline = () => [...conns].filter((c) => c.role === 'solo').length;
function soloOwn(c, room) {
  return c.role === 'solo' && !!c.acct?.uid && c.soloRoom === room.id && playerSeat(c.seat) &&
    room.solo?.[c.soloSide]?.[c.seat]?.uid === c.acct?.uid;
}
function soloSeats(room, side) {
  const seats = [...room.solo[side].map((p) => !!p.bot), false];
  for (const c of conns) if (soloOwn(c, room) && c.soloSide === side && !c.closed && !c.socket.destroyed) seats[c.seat] = true;
  return { seats, seatNames: [...room.solo[side].map((p) => p.nickname), ''] };
}
const soloSideHere = (r, side) => soloSeats(r, side).seats.slice(0, 2).every(Boolean);
const allSoloHere = (r) => soloSideHere(r, 0) && soloSideHere(r, 1);
function soloProgress() {
  const now = Date.now();
  for (const { c, since } of soloQueue.values()) {
    send(c, { t: 'solo.wait', count: soloQueue.size, need: 4, since, now, settings: { ...publicSettings(), format: 'duo' } });
  }
  markAdmin();
}
function releaseSoloRoom(r) {
  if (!r?.solo || soloLive(r)) return;
  if (![...conns].some((o) => soloOwn(o, r))) {
    delete db.rooms[r.id];
    save();
  }
}
function claimSolo(c, room, side, seat, pref) {
  // 身份来自已校验的登录会话。相同账号刷新或换设备时，只让新连接操作原来的位置。
  if (c.role !== 'solo') c.homeSeat = c.role === 'team' ? seatOf(c) : pref;
  c.role = 'solo';
  c.teamId = '';
  c.soloRoom = room?.id || '';
  c.soloSide = side;
  c.seat = seat;
  c.helloSeq = (c.helloSeq || 0) + 1;
  for (const o of conns) {
    if (o === c || o.acct?.uid !== c.acct.uid || !['solo', 'team', ''].includes(o.role)) continue;
    const prev = db.rooms[o.soloRoom];
    o.role = '';
    o.teamId = '';
    o.acct = null;
    o.seat = -1;
    o.helloSeq = (o.helloSeq || 0) + 1;
    conns.delete(o);
    closeConn(o, 4001);
    releaseSoloRoom(prev);
  }
  markLobby();
}
function resumeSolo(c, pref) {
  const uid = c.acct.uid;
  const q = soloQueue.get(uid);
  if (q) {
    claimSolo(c, null, -1, -1, pref);
    q.c = c;
    soloProgress();
    return true;
  }
  for (const r of Object.values(db.rooms)) {
    if (r.friends) {
      expireFriends(r, Date.now());
      const p = r.friends.find((x) => x.uid === uid);
      if (p) {
        claimFriend(c, r, p, pref);
        return true;
      }
    }
    if (!soloLive(r)) continue;
    for (let side = 0; side < 2; side++) {
      const seat = r.solo[side].findIndex((p) => p.uid === uid);
      if (seat < 0) continue;
      claimSolo(c, r, side, seat, pref);
      if (r.status === 'paused' && ['restart', 'disconnect'].includes(r.pausedBy) && allSoloHere(r)) resume(r, 'reconnect');
      else pushRoom(r);
      return true;
    }
  }
  return false;
}
function returnSolo(c, msg) {
  const r = db.rooms[c.soloRoom];
  if (soloQueue.get(c.acct.uid)?.c === c) soloQueue.delete(c.acct.uid);
  c.role = '';
  c.soloRoom = '';
  c.soloSide = -1;
  c.seat = -1;
  c.wait = 0;
  c.owe = false;
  releaseSoloRoom(r);
  send(c, { t: 'solo.return', msg: msg || '' });
  const home = teamOfUid(c.acct.uid);
  if (home && !db.settings.closed) enterTeam(c, { seat: c.homeSeat }, home);
  else send(c, acctAuth(c, ''));
  markLobby();
}
function closeSoloQueue(msg) {
  for (const { c } of [...soloQueue.values()]) returnSolo(c, msg);
  markAdmin();
}
// 好友房只在候场期间保留加入码。按加入顺序保存真人，首位是房主。
// slot 0/1 属于极光队、2/3 属于星河队。选位与原队伍的座位互不关联。
const FRIEND_GRACE = 60000;
function friendConn(room, player) {
  for (const c of conns) {
    if (c.role === 'solo' && c.soloRoom === room.id && c.acct?.uid === player.uid && !c.closed && !c.socket.destroyed) return c;
  }
}
function friendStatus(room) {
  const clients = room.friends.map((p) => friendConn(room, p));
  const canStart = clients.length >= 2 && clients.length <= 4 && clients.every(Boolean) &&
    room.friends.every((p) => Number.isInteger(p.slot) && p.slot >= 0 && p.slot < 4) &&
    new Set(room.friends.map((p) => p.slot)).size === clients.length;
  return { clients, canStart };
}
function pushFriends(room) {
  const { clients, canStart } = friendStatus(room);
  const members = room.friends.map((p, i) => ({
    nickname: p.nickname, slot: p.slot, host: i === 0, online: !!clients[i], until: p.until || 0,
  }));
  clients.forEach((c, i) => {
    if (c) send(c, { t: 'friend.room', id: room.id, now: Date.now(), code: room.code, entry: PUBLIC_URL || tunnelUrl || '', canStart,
      members: members.map((p, j) => ({ ...p, me: i === j })) });
  });
  markAdmin();
  save();
}
function expireFriends(room, now) {
  if (!room.friends.some((p) => p.until && p.until <= now)) return;
  room.friends = room.friends.filter((p) => !p.until || p.until > now);
  if (!room.friends.length) return abort(room, '好友房已无人在线');
  markLobby();
  pushFriends(room); // 房主重连超时，由最早加入且仍在房内的玩家接任。
}
function claimFriend(c, room, p, pref) {
  claimSolo(c, room, -1, -1, pref);
  p.nickname = c.acct.nickname;
  delete p.until;
  pushFriends(room);
}
function enterFriends(c, m, reject) {
  let room;
  if (m.t === 'friend.create') {
    let code;
    do code = String(crypto.randomInt(100000, 1000000));
    while (Object.values(db.rooms).some((r) => r.friends && r.code === code));
    room = createRoom('training', [], { code, fmt: 'duo' });
    room.invited = true;
    room.friends = [];
  } else {
    const key = ipKey(c.ip);
    if (!c.local && joinFails.left(key)) return reject(lockMsg(joinFails.left(key)));
    const code = String(m.roomCode || '').trim();
    if (/^\d{6}$/.test(code)) room = Object.values(db.rooms).find((r) => r.friends && r.status === 'waiting' && r.code === code);
    if (!room) {
      const wait = c.local ? 0 : joinFails.hit(key);
      return reject(wait ? lockMsg(wait) : '好友房不存在、已解散或已经开局');
    }
    if (room.friends.length >= 4) return reject('好友房已满，最多 4 人');
  }
  const p = { uid: c.acct.uid, nickname: c.acct.nickname, slot: -1 };
  room.friends.push(p);
  claimFriend(c, room, p, seatOf(c));
}
function onFriend(c, room, m, fail) {
  if (m.room !== room.id) return fail('请在当前好友房内操作');
  const p = room.friends.find((x) => x.uid === c.acct?.uid);
  if (!p || friendConn(room, p) !== c) return fail('你不在本房间里');
  const host = room.friends[0] === p;
  if (m.t === 'friend.seat') {
    if (!Number.isInteger(m.slot) || m.slot < -1 || m.slot > 3) return fail('请选择有效的位置');
    if (m.slot >= 0 && room.friends.some((x) => x !== p && x.slot === m.slot)) return fail('该位置已有人，请选择其他空位');
    p.slot = m.slot;
    return pushFriends(room);
  }
  if (m.t === 'friend.leave') {
    if (host) return fail('房主请使用解散房间');
    room.friends.splice(room.friends.indexOf(p), 1);
    returnSolo(c, '已离开好友房');
    return pushFriends(room);
  }
  if (m.t === 'friend.disband') {
    if (!host) return fail('只有房主可以解散房间');
    return abort(room, '房主已解散好友房');
  }
  if (m.t !== 'friend.start') return fail('请先在好友房里选择位置，等待房主开始');
  if (!host) return fail('只有房主可以开始对战');
  const { clients, canStart } = friendStatus(room);
  if (!canStart) return fail('至少需要 2 人，所有玩家都要在线并选好位置');
  const slots = Array.from({ length: 4 }, (_, slot) => {
    const i = room.friends.findIndex((x) => x.slot === slot);
    if (i < 0) return { bot: true, nickname: '电脑 ' + (slot % 2 ? 'B' : 'A') };
    clients[i].soloSide = Math.floor(slot / 2);
    clients[i].seat = slot % 2;
    const { uid, nickname } = room.friends[i];
    return { uid, nickname };
  });
  room.teams = [room.id + '-A', room.id + '-B'];
  room.solo = [slots.slice(0, 2), slots.slice(2)];
  delete room.friends;
  room.code = '';
  startRoom(room);
}

// 电脑仅占开局时的空位，真人掉线仍按原规则暂停等候。
// 同队有真人时让真人优先挑角色。每张功能牌结算后继续决策，直到该位置锁定。
function playBots(room) {
  const state = room.state;
  if (!room.invited || room.status !== 'live' || state.phase === 'end') return;
  room.solo.forEach((players, side) => players.forEach((player, seat) => {
    if (!player.bot) return;
    if (state.phase === 'pick' && !players[1 - seat].bot && !state.teams[side].pick.ready[1 - seat]) return;
    for (let n = 0; n < 12; n++) {
      const action = D.aiAct(state, side, seat);
      if (!action) break;
      const result = D.act(state, side, action);
      if (!result.ok || !result.func) break;
    }
  }));
}

function joinSolo(c, m) {
  const reject = (msg) => send(c, { t: 'error', msg });
  if (!ACCOUNT_API || !c.acct?.uid || !['', 'team'].includes(c.role) || isAdminAcct(c.acct)) return reject('请先用个人账号登录');
  if (m.fmt && m.fmt !== 'duo') return reject('个人随机匹配和好友房仅支持 2V2');
  const invite = m.t === 'friend.create' || m.t === 'friend.join';
  if (!acceptsSolo()) return reject(invite ? '当前未开放好友房' : '当前未开放个人随机匹配');
  const home = teamOfUid(c.acct.uid);
  if (home && cup.reserved(home.id)) return reject('本队已报名邀请赛，请留在赛事大厅');
  if (home && (inTeamRoom(home) || queueOf(home.id))) return reject('你的队伍已在房间或匹配中，请先返回大厅');
  if (!home && db.settings.eventCode) {
    const key = ipKey(c.ip);
    if (!c.local && loginFails.left(key)) return reject(lockMsg(loginFails.left(key)));
    if (!safeEq(String(m.code || '').trim(), db.settings.eventCode)) {
      if (!c.local) loginFails.hit(key);
      return reject('活动口令不正确');
    }
  }
  if (resumeSolo(c, seatOf(c))) return;
  if (invite) return enterFriends(c, m, reject);
  claimSolo(c, null, -1, -1, seatOf(c));
  soloQueue.set(c.acct.uid, { c, since: Date.now() });
  for (const [uid, q] of soloQueue) {
    if (!conns.has(q.c) || q.c.closed || q.c.socket.destroyed || q.c.role !== 'solo' || q.c.acct?.uid !== uid) soloQueue.delete(uid);
  }
  if (soloQueue.size < 4) return soloProgress();
  const players = [...soloQueue.values()].slice(0, 4).map((q) => q.c);
  for (let i = 3; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [players[i], players[j]] = [players[j], players[i]];
  }
  const groups = [players.slice(0, 2), players.slice(2)];
  const r = createRoom('training', [], { fmt: 'duo' });
  r.teams = [r.id + '-A', r.id + '-B'];
  r.solo = groups.map((g) => g.map((p) => ({ uid: p.acct.uid, nickname: p.acct.nickname })));
  groups.forEach((g, side) => g.forEach((p, seat) => {
    soloQueue.delete(p.acct.uid);
    p.soloRoom = r.id;
    p.soloSide = side;
    p.seat = seat;
  }));
  startRoom(r);
  soloProgress();
}
function onSolo(c, m) {
  const room = db.rooms[c.soloRoom];
  const fail = (msg) => send(c, { t: 'error', msg });
  if (room?.friends) return onFriend(c, room, m, fail);
  if (m.t === 'unqueue' || m.t === 'solo.cancel') {
    // 取消请求与第 4 个账号同时到达，已开赛时不能把取消误当成退出对局。
    if (room) return pushSide(room, c.soloSide);
    returnSolo(c);
    return soloProgress();
  }
  if (!room) {
    if (m.t === 'solo.join' || m.t === 'queue') return soloProgress();
    return fail('请先取消随机匹配');
  }
  if (!soloOwn(c, room)) return fail('此账号没有该对局的操作席位');
  if (m.t === 'room.leave') {
    if (m.room && m.room !== room.id) return;
    if (soloLive(room)) abort(room, room.invited ? '有玩家退出了本场好友对战' : '有玩家退出了本场随机对战');
    return returnSolo(c);
  }
  if (m.t === 'act') return playAction(c, m, room, c.soloSide);
  return fail('每人只能操作自己的角色，不能换位或代打');
}
function disconnectSolo(c) {
  const r = db.rooms[c.soloRoom];
  if (soloQueue.get(c.acct.uid)?.c === c) {
    soloQueue.delete(c.acct.uid);
    soloProgress();
  }
  if (r?.friends) {
    const p = r.friends.find((x) => x.uid === c.acct.uid);
    if (p && !friendConn(r, p)) p.until = Date.now() + FRIEND_GRACE;
    return pushFriends(r);
  }
  if (soloLive(r)) {
    if (r.status === 'live') {
      r.graceUntil = Date.now() + db.settings.graceSec * 1000;
      pause(r, 'disconnect');
    } else pushRoom(r);
  } else releaseSoloRoom(r);
  markLobby();
}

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
  const room = { id, mode, fmt: opt.fmt || db.settings.format, teams: teamIds.slice(), status: 'waiting', code: opt.code || '', stage: opt.stage || 0, created: Date.now(), deadline: 0, remaining: 0, pausedBy: '', graceUntil: 0, reason: '', state: null, matchNos: [0, 0], notes: [[], []] };
  if (opt.manual) room.manual = true;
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
  const teams = room.solo
    ? room.teams.map((id, i) => ({ id, name: (i ? '星河队' : '极光队') + ' · ' + room.id.slice(-4), lineup: ['', ''] }))
    : room.teams.map((id) => db.teams[id]);
  if (room.mode === 'formal' && !room.ko && !room.cup) room.matchNos = teams.map(t => formalPlayed(t.id, room.fmt) + 1);
  room.state = D.create({
    id: room.id, mode: room.mode, pool: db.settings.pool, pick: true, funcs: db.settings.funcs,
    seed: crypto.randomBytes(4).readUInt32LE(0) || 1,
    teams: teams.map(t => ({ id: t.id, name: t.name, cfg: { chars: teamLineup(t, room.fmt) } })),
  });
  room.status = 'live';
  room.startedAt = t0 || Date.now();
  room.deadline = room.startedAt + phaseMs(room.state.phase, room.state.fmt);
  playBots(room);
  teams.forEach((t) => leaveQueues(t.id));
  audit('match.start', { room: room.id, mode: room.mode, fmt: room.fmt || 'classic', stage: room.stage, pool: room.state.pool, teams: teams.map((t) => t.name), cfgs: room.state.teams.map((t) => t.cfg), seed: room.state.seed });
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
    const autoSeats = from === 'pick' ? s.teams.map((tm) => [0, 1].filter((seat) => !tm.pick.ready[seat])) : null;
    EN(s).step(s);
    playBots(room);
    if (autoSeats) {
      const lineups = s.teams.map((tm) => tm.cfg.chars.slice());
      if (!room.solo) room.teams.forEach((id, i) => { db.teams[id][room.fmt === 'classic' ? 'singleLineup' : 'lineup'] = lineups[i].slice(); });
      audit('match.lineup', { room: room.id, teams: s.teams.map((tm) => tm.name), lineups, timeouts: autoSeats });
      markLobby();
    }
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
  const summary = { id: room.id, mode: room.mode, fmt: room.fmt || 'classic', stage: room.stage, matchNos: room.matchNos, teams: room.teams.slice(), names: s.teams.map((t) => t.name), cfgs: s.teams.map((t) => t.cfg), final: s.final, history: s.history, started: room.startedAt, ended: room.endedAt, void: false, note: '', rematchOf: room.rematchOf || '' };
  if (room.manual) summary.manual = true;
  if (room.ko) summary.ko = room.ko;
  if (room.cup) {
    // 战斗成绩只展示基础分，邀请赛的 3/1/0 小组积分由赛程独立汇总。
    summary.cup = room.cup;
    s.final.bonus = [0, 0];
    s.final.total = s.final.base.slice();
  }
  if (room.mode === 'formal') db.matches.push(summary);
  else if (!room.byePractice) db.trainingCount++;
  if (room.ko) finishKnockoutRoom(room);
  if (room.cup) cup.settle(room);
  fs.writeFile(path.join(DATA_DIR, 'matches', room.id + '.json'), JSON.stringify({ summary, state: s, notes: room.notes }), () => {}); // 种子、完整候选与操作记录，供复核
  audit('match.end', { room: room.id, mode: room.mode, names: summary.names, total: s.final.total, win: s.final.win });
  markLobby();
}
function pause(room, by) {
  if (room.status !== 'live') return;
  room.status = 'paused';
  room.pausedBy = by;
  room.remaining = Math.max(0, room.deadline - Date.now());
  if (room.cup) markLobby();
  audit('pause', { room: room.id, by });
  pushRoom(room);
  save();
}
function resume(room, by) {
  if (room.status !== 'paused') return;
  if (room.cup && db.cup?.hold) return;
  if (room.cup && !cup.allHere(room)) {
    room.pausedBy = 'disconnect';
    room.graceUntil = Date.now() + 60000;
    pushRoom(room);
    return save();
  }
  if (room.solo && !allSoloHere(room)) {
    room.pausedBy = 'disconnect';
    room.graceUntil = Date.now() + db.settings.graceSec * 1000;
    pushRoom(room);
    return save();
  }
  room.status = 'live';
  room.deadline = Date.now() + Math.max(room.remaining, 5000);
  room.pausedBy = '';
  room.graceUntil = 0;
  if (room.cup) markLobby();
  audit('resume', { room: room.id, by });
  pushRoom(room);
  save();
}
function abort(room, reason) {
  if (!['waiting', 'live', 'paused'].includes(room.status)) return;
  room.status = 'aborted';
  room.reason = reason;
  room.deadline = 0;
  if (room.ko) finishKnockoutRoom(room);
  if (room.cup) cup.settle(room);
  audit('abort', { room: room.id, reason });
  if (!room.state) {
    if (room.friends) {
      for (const c of [...conns]) if (c.role === 'solo' && c.soloRoom === room.id) returnSolo(c, reason);
    }
    room.teams.forEach((tid) => tid && db.teams[tid] && (db.teams[tid].room = ''));
    delete db.rooms[room.id];
  } else pushRoom(room);
  releaseSoloRoom(room);
  markLobby();
  save();
}

function tryMatch(mode) {
  const q = queues[mode];
  for (let i = q.length - 1; i >= 0; i--) {
    const t = db.teams[q[i].id];
    const closed = mode === 'formal' && (db.settings.locked || !db.settings.queues.formal || formalPlayed(q[i].id, q[i].fmt) >= db.settings.maxFormal);
    if (!t || !online(t.id) || busy(t) || closed || (mode === 'training' && !db.settings.queues.training)) q.splice(i, 1);
  }
  const now = Date.now();
  while (q.length >= 2) {
    let best = null;
    for (let i = 0; i < q.length; i++) {
      for (let j = i + 1; j < q.length; j++) {
        const fmt = q[i].fmt;
        if (fmt !== q[j].fmt) continue;
        const rep = mode === 'formal' ? met(q[i].id, q[j].id, fmt) : 0;
        if (rep > 0 && now - Math.max(q[i].at, q[j].at) < REPEAT_WAIT_MS) continue;
        const cost = rep * 100 + (mode === 'formal' ? Math.abs(formalPlayed(q[i].id, fmt) - formalPlayed(q[j].id, fmt)) : 0) + (i + j) / 1000;
        if (!best || cost < best.cost) best = { i, j, cost };
      }
    }
    if (!best) break;
    const b = q.splice(best.j, 1)[0];
    const a = q.splice(best.i, 1)[0];
    startRoom(createRoom(mode, [a.id, b.id], { fmt: a.fmt }));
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
    unlocked: [],
  };
}
function startStage(mode, pairs, bye) {
  const formal = mode !== 'training';
  if (formal && db.settings.locked) return { err: '已锁分，不能开启新的正式场次' };
  const manual = pairs !== undefined;
  const plan = manual ? manualPlan(mode, pairs, bye) : planStage(mode);
  if (plan.err) return plan;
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
  audit(formal ? 'admin.stage' : 'admin.trainingStage', { stage: formal ? db.stage : 0, pairs: plan.pairs.map((p) => p.names), bye: plan.bye && plan.bye.name, manual });
  save();
  return { ok: true, stage: db.stage, plan };
}

// 手动对阵、淘汰赛开房共用检查。淘汰赛和试玩不占积分赛场次。
function pairingError(ids, formal) {
  if (new Set(ids).size !== ids.length) return '队伍不能重复';
  for (const id of ids) {
    if (typeof id !== 'string' || !Object.hasOwn(db.teams, id)) return '队伍不存在';
    const t = db.teams[id];
    if (!online(id)) return t.name + ' 已离线';
    if (busy(t)) return t.name + ' 正在房间或对局中';
    if (formal && formalPlayed(id) >= db.settings.maxFormal) return t.name + ' 正式场次已满，可在「设置」中调高「每队正式场次」';
  }
  return '';
}

function manualPlan(mode, pairs, bye) {
  if (!Array.isArray(pairs) || !pairs.length || !pairs.every((p) => Array.isArray(p) && p.length === 2)) return { err: '配对格式有误，请重新预览' };
  const ids = pairs.flat();
  if (bye != null && bye !== '') ids.push(bye);
  const err = pairingError(ids, mode !== 'training');
  if (err) return { err: err + '，请重新预览' };
  return {
    pairs: pairs.map(([a, b]) => ({ a, b, names: [db.teams[a].name, db.teams[b].name] })),
    bye: bye ? db.teams[bye] : null,
  };
}

/* ================= 单败淘汰赛 ================= */
const inKnockout = (id) => db.ko && db.ko.seeds.includes(id);
const koName = (id) => id && db.teams[id] ? db.teams[id].name : '';
const koRound = (n) => n === 2 ? '决赛' : n === 4 ? '半决赛' : '1/' + (n / 2) + ' 决赛';

function createKnockout(seeds, third) {
  let order = [1, 2];
  while (order.length < seeds.length) {
    const n = order.length * 2;
    order = order.flatMap((x) => [x, n + 1 - x]);
  }
  const size = order.length;
  const m = [];
  third = !!third && size > 2;
  // 按轮次存放，上游索引总在下游之前。季军赛与决赛同轮，取两场半决赛的负者。
  for (let n = size, r = 0; n >= 2; n /= 2, r++) {
    const base = m.length;
    for (let i = 0; i < n / 2 + (n === 2 && third ? 1 : 0); i++) {
      const bronze = n === 2 && i === 1;
      const label = bronze ? '季军赛' : koRound(n) + (n > 2 ? ' ' + (i + 1) : '');
      const t = r ? ['', ''] : order.slice(i * 2, i * 2 + 2).map((s) => seeds[s - 1] || '');
      const src = r ? [0, 1].map((side) => base - n + (bronze ? 0 : i * 2) + side) : [];
      const next = n > 2 ? [base + n / 2 + Math.floor(i / 2), i % 2] : null;
      const lnext = n === 4 && third ? [base + 3, i] : null;
      m.push({ r, i, label, third: bronze, t, src, next, lnext, room: '', win: -1, by: '', note: '', draw: false, matchId: '' });
    }
  }
  db.ko = { id: 'K' + hex(6), created: Date.now(), size, third, seeds, m };
  advanceKnockout();
}

// 每次从首轮向后推导。来源未决的空位要等待，来源已决的空位才是轮空。
// 重置也走同一条路径，连同下游自动晋级一起撤回。
function advanceKnockout() {
  const { m } = db.ko;
  for (const game of m) {
    if (game.by === 'bye') Object.assign(game, { win: -1, by: '', note: '' });
    if (game.r) {
      game.t = game.src.map((idx) => {
        const prev = m[idx];
        return prev.win < 0 ? '' : prev.t[game.third ? 1 - prev.win : prev.win];
      });
      if (game.src.some((idx) => m[idx].win < 0)) continue;
    }
    if (game.t.filter(Boolean).length === 1) {
      game.win = game.t[0] ? 0 : 1;
      game.by = 'bye';
      game.note = '轮空晋级';
    }
  }
}

function koStatus(game) {
  if (game.win >= 0) return 'done';
  const room = db.rooms[game.room];
  if (room && ['waiting', 'live', 'paused'].includes(room.status)) return 'live';
  if (game.draw) return 'draw';
  return game.t.every(Boolean) ? 'ready' : 'pending';
}

function koResettable(game) {
  if (game.win < 0 || game.by === 'bye' || !game.matchId) return false;
  return [game.next, game.lnext].every((link) => {
    if (!link) return true;
    const child = db.ko.m[link[0]];
    return child.by === 'bye' || (child.win < 0 && !child.room && !child.draw);
  });
}

function finishKnockoutRoom(room) {
  const ko = db.ko;
  if (!ko || !room.ko || ko.id !== room.ko.id) return;
  const game = ko.m[room.ko.m];
  if (game.room !== room.id) return;
  game.room = '';
  if (room.status === 'aborted') return;
  game.matchId = room.id;
  game.win = room.state.final.win;
  game.draw = game.win < 0;
  if (!game.draw) {
    game.by = 'match';
    advanceKnockout();
  }
}

function koPlaces() {
  const { m, size, third } = db.ko;
  const final = m[size - 2];
  const places = [];
  if (final.win < 0) return places;
  const add = (id, place, title) => {
    if (id) places.push({ id, place, title, name: koName(id) });
  };
  add(final.t[final.win], 1, '冠军');
  add(final.t[1 - final.win], 2, '亚军');
  const bronze = m[size - 1];
  if (third && bronze.win >= 0) {
    add(bronze.t[bronze.win], 3, '季军');
    add(bronze.t[1 - bronze.win], 4, '第四名');
  }
  for (const game of m.slice().reverse()) {
    const n = size >> game.r;
    if (n === 2 || (n === 4 && third)) continue;
    add(game.t[1 - game.win], n / 2 + 1, { 4: '并列第三', 8: '并列第五', 16: '并列第九' }[n]);
  }
  return places;
}

function koFor(id) {
  if (!inKnockout(id)) return null;
  const { m, size } = db.ko;
  const game = m.slice().reverse().find((g) => g.t.includes(id));
  const side = game.t.indexOf(id);
  let status = koStatus(game);
  let place = '';
  if (status === 'done') {
    status = game.win === side && !game.third ? 'champ' : 'out';
    const rank = koPlaces().find((p) => p.id === id);
    place = rank ? rank.title : game.third ? '等待决赛结束' : '止步 ' + koRound(size >> game.r);
  }
  return { label: game.label, op: koName(game.t[1 - side]), status, place };
}

function koSnapshot(admin = false) {
  const ko = db.ko;
  if (!ko) return null;
  const { id, size, third, seeds } = ko;
  const places = koPlaces().map(({ place, title, name }) => ({ place, title, name }));
  const m = ko.m.map((game, idx) => {
    const { r, i, label, third, t, win, by, note, matchId } = game;
    const record = matchId && db.matches.find((x) => x.id === matchId && !x.void);
    const status = koStatus(game);
    const row = {
      idx, r, i, label, third, names: t.map(koName), seeds: t.map((team) => seeds.indexOf(team) + 1),
      status, win, by, note, room: status === 'live' ? game.room : '', score: record ? record.final.total : null,
    };
    if (admin) Object.assign(row, { ids: t, online: t.map((tid) => !!tid && online(tid)), busy: t.map((tid) => busy(db.teams[tid])), resettable: koResettable(game) });
    return row;
  });
  return { id, size, third, rounds: Math.log2(size), m, places };
}

function newTeam(name) {
  const team = { id: 'T' + hex(4), name, cred: newCred(), token: hex(24), cfg: Object.assign({}, E.DEFAULT_CFG), cfgLocked: false, cfgDefaulted: false, lineup: ['', ''], created: Date.now(), room: '', byes: 0, tbyes: 0 };
  db.teams[team.id] = team;
  return team;
}
const nameTaken = (name) => Object.values(db.teams).some((t) => t.name.toLowerCase() === name.toLowerCase());

/* ================= 答题系统账号（设了 ACCOUNT_API 才启用） =================
   认人：用户名 + 密码转给答题系统的登录接口（本服务器不保存密码），或者直接用答题系统签发的令牌（同域时浏览器里已有）。
   认队：账号所在的队伍；没有队伍就建队，或者用队友给的邀请码（就是队伍凭据）加入，每队最多三个账号。 */
const ACCT_MAX = 3;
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
// 只留比赛用得到的字段：账号 id、用户名、昵称、班级，以及角色（判断是不是管理员）
const acctUser = (u) =>
  u && (typeof u.id === 'number' || typeof u.id === 'string') && typeof u.username === 'string' && u.username
    ? { uid: String(u.id).slice(0, 40), username: u.username.slice(0, 40), nickname: cleanName(u.nickname) || cleanName(u.username), cls: cleanName(u.className), role: typeof u.role === 'string' ? u.role.slice(0, 20) : '' }
    : null;
const isAdminAcct = (a) => !!(a && a.role && ADMIN_ROLES.includes(a.role));
// 管理台能用答题系统账号登录：要接了答题系统，并且至少有一个管理员角色
const ACCT_ADMIN = !!ACCOUNT_API && ADMIN_ROLES.length > 0;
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
// 管理台把人请出队伍：账号模式回到「建队 / 加入」页并说明原因；凭据模式直接断开（重连时用旧凭据进不来，回到登录页）
function evict(team, pred, msg) {
  for (const o of conns) {
    if (o.role !== 'team' || o.teamId !== team.id || !pred(o)) continue;
    o.role = '';
    o.teamId = '';
    o.seat = -1;
    if (ACCOUNT_API && o.acct) send(o, acctAuth(o, msg));
    else o.socket.destroy();
  }
}
function acctAuth(c, msg, extra) {
  const st = db.settings;
  return { t: 'auth', msg, fmt: st.format, soloEnabled: acceptsSolo(), needCode: !!st.eventCode, allowReg: st.allowReg, closed: st.closed, acct: Object.assign({ label: ACCOUNT_LABEL, home: ACCOUNT_HOME, user: pubAcct(c.acct), max: ACCT_MAX }, extra) };
}

/* ================= 消息处理 ================= */
function onHello(c, m) {
  if (m.dev !== undefined) c.dev = typeof m.dev === 'string' && /^[a-f0-9]{16}$/i.test(m.dev) ? m.dev.toLowerCase() : '';
  if (m.flow === 1) c.flow = true; // 客户端会对快照回确认，按确认节奏推送
  if (m.role === 'screen') {
    c.role = 'screen';
    send(c, screenSnapshot());
    return;
  }
  if (m.role === 'admin')
    return void adminHello(c, m).catch((e) => {
      audit('error', { err: String((e && e.stack) || e).slice(0, 500) });
      send(c, { t: 'auth', role: 'admin', msg: '登录处理失败，请重试' });
    });
  const st = db.settings;
  const authInfo = (msg) => ({ t: 'auth', msg, fmt: st.format, needCode: !!st.eventCode, allowReg: st.allowReg, closed: st.closed });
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

/** 管理台登录：答题系统的管理员账号（默认是超级管理员），或者管理口令（应急） */
async function adminHello(c, m) {
  const key = ipKey(c.ip);
  const seq = (c.helloSeq = (c.helloSeq || 0) + 1);
  const deny = (msg) => send(c, { t: 'auth', role: 'admin', msg, acct: ACCT_ADMIN ? { label: ACCOUNT_LABEL, roles: ADMIN_ROLES.map(roleName) } : null });
  const fail = (audited, msg) => {
    audit('admin.denied', audited);
    const w = c.local ? 0 : adminFails.hit(key);
    if (w) audit('admin.locked', { ip: c.ip });
    return deny(w ? lockMsg(w) : msg);
  };
  const wait = c.local ? 0 : adminFails.left(key);
  if (wait) return deny(lockMsg(wait));
  const pw = typeof m.acctUser === 'string' && !!m.acctUser.trim();
  let who = null;
  let fresh = null;
  if (typeof m.key === 'string' && m.key) {
    if (!safeEq(m.key, db.settings.adminKey)) return fail({ ip: c.ip }, '管理口令错误');
  } else if (ACCT_ADMIN && pw) {
    // 在管理台输入答题系统的账号和密码：密码转给答题系统核对，本服务器不保存
    const v = await acctVerify({ acctUser: m.acctUser, acctPass: m.acctPass }, c.ip);
    if (seq !== c.helloSeq || !conns.has(c)) return;
    if (!v.user) return v.bad ? fail({ ip: c.ip, user: m.acctUser.trim().slice(0, 40) }, v.err) : deny(v.err);
    if (!isAdminAcct(v.user)) return fail({ ip: c.ip, user: v.user.username }, `这个账号不是${ADMIN_ROLES.map(roleName).join('、')}，不能进管理台`);
    who = v.user;
    if (v.fresh) fresh = { token: v.token, user: v.raw };
  } else if (ACCT_ADMIN && Array.isArray(m.accts)) {
    // 浏览器里已经登录着的答题系统账号（同域共用登录状态）：逐个问答题系统，第一个管理员账号进管理台；都不是就显示登录页，不算试错
    for (const tok of m.accts.slice(0, 4)) {
      if (typeof tok !== 'string' || !tok) continue;
      const v = await acctVerify({ acct: tok }, c.ip);
      if (seq !== c.helloSeq || !conns.has(c)) return;
      if (isAdminAcct(v.user)) {
        who = v.user;
        break;
      }
    }
    if (!who) return deny('');
  } else return deny('');
  adminFails.clear(key);
  if (c.role === 'team') {
    // 同一个连接从选手切到管理台：先离开原来的队伍
    c.teamId = '';
    c.seat = -1;
    markLobby();
  }
  c.role = 'admin';
  c.acct = who;
  c.by = who ? who.username : '管理口令';
  c.ticket = hex(16); // 导出接口凭这个票据认人，连接断开就失效（账号登录的管理员手里没有管理口令）
  audit('admin.login', { ip: c.ip, by: c.by });
  if (fresh) send(c, Object.assign({ t: 'admin.acct' }, fresh)); // 浏览器存起来，同域时回到答题系统也是登录状态
  send(c, { t: 'admin.hi', who: who ? Object.assign(pubAcct(who), { role: roleName(who.role) }) : null, ticket: c.ticket });
  send(c, adminSnapshot());
}

/** 进入队伍：认领座位，发欢迎和大厅；有进行中的对局就恢复 */
function enterTeam(c, m, team) {
  // 只在认证成功后、同一队内接回旧连接。先移除旧连接，避免它的关闭事件误触发掉线暂停。
  const old = [...conns].find(o => o !== c && o.role === 'team' && o.teamId === team.id &&
    ((c.dev && o.dev === c.dev) || (cup.reserved(team.id) && c.acct && o.acct?.uid === c.acct.uid)));
  c.role = 'team';
  c.teamId = team.id;
  if (old) {
    if (pilots.get(team) === old) pilots.set(team, c);
    c.seat = seatOf(old);
    send(old, { t: 'toast', msg: '这台设备在别处重新登录了' });
    old.role = '';
    old.teamId = '';
    old.seat = -1;
    conns.delete(old);
    closeConn(old, 4001); // 旧标签页应停止自动重连，避免轮流抢回席位
  } else {
    const pref = seatOf(m);
    c.seat = [pref, 0, 1, 2].find((seat) => seat >= 0 && canSeat(c, team, seat)) ?? -1;
  }
  audit('team.login', { team: team.name, ip: c.ip });
  send(c, { t: 'welcome', token: team.token, team: selfInfo(team), version: VERSION });
  send(c, lobbyFor(team, null, c));
  const room = db.rooms[team.room];
  if (room) {
    if (room.cup) {
      cup.checkSeats(room);
      if (['live', 'paused'].includes(room.status)) pushRoom(room);
    } else if (room.status === 'paused' && ['disconnect', 'restart'].includes(room.pausedBy) && room.teams.every(online)) resume(room, 'reconnect');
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
  // 管理员账号（默认是超级管理员）不当选手，登录卡牌就是管理台：刚输入的账号是管理员，
  // 或者本页没有单独登录过、浏览器里登录着答题系统的管理员账号（staff：页面带来的教师账号令牌，这里逐个核对）
  let adm = isAdminAcct(v.user) ? v : null;
  if (!adm && !pw && ACCT_ADMIN && Array.isArray(m.staff)) {
    for (const tok of m.staff.slice(0, 3)) {
      if (typeof tok !== 'string' || !tok || tok === m.acct) continue;
      const s = await acctVerify({ acct: tok }, c.ip);
      if (seq !== c.helloSeq || !conns.has(c)) return;
      if (isAdminAcct(s.user)) {
        adm = s;
        break;
      }
    }
  }
  if (c.role === 'team') {
    // 同一台设备重新登录（切换账号等）：先离开原来的队伍
    const previous = db.teams[c.teamId];
    c.role = '';
    c.teamId = '';
    c.seat = -1;
    cup.checkSeats(db.rooms[previous?.room]);
    markLobby();
  }
  if (adm) {
    c.acct = null;
    if (adm.fresh) audit('acct.login', { user: adm.user.username, ip: c.ip });
    return send(c, Object.assign({ t: 'admin.go' }, adm.fresh ? { token: adm.token, user: adm.raw } : null));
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
  if (resumeSolo(c, seatOf(m))) return;
  let team = teamOfUid(v.user.uid);
  if (team) addMember(team, v.user); // 昵称、班级跟着答题系统更新
  if (!team && m.cred) {
    const cred = String(m.cred).trim().toUpperCase();
    const t = Object.values(db.teams).find((x) => x.cred === cred) || null;
    if (!t) return failed('邀请码无效，请核对后重试');
    if (cup.reserved(t.id)) return send(c, info('本队已报名邀请赛，名单已锁定'));
    if ((t.members || []).length >= ACCT_MAX) return send(c, info('这支队伍已满，每队最多三个账号'));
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
  return { kind: str(a.kind), cid: str(a.cid), id: str(a.id), style: a.style === undefined ? undefined : str(a.style) || '', target: Number.isInteger(a.target) ? a.target : str(a.target), seat: a.seat === 0 || a.seat === 1 ? a.seat : undefined, pass: a.pass === true, a: arr(a.a), d: arr(a.d), t: arr(a.t) };
}

// 记录不进入引擎、公共快照或审计正文，复核文件单独保存两队的列表。
function onNote(c, m, team, room) {
  const fail = (msg) => send(c, { t: 'error', msg });
  if (c.seat !== 2) return fail('只有观战席可以添加或删除记录');
  if (!room || room.id !== m.room || room.state?.fmt !== 'duo' || !['live', 'paused'].includes(room.status)) return fail('只能记录本队正在进行或暂停的对局');
  const side = room.teams.indexOf(team.id);
  if (side < 0) return fail('本队不在这场对局中');
  const notes = room.notes[side];
  if (m.t === 'note.del') {
    const i = notes.findIndex((n) => n.id === m.id);
    if (i < 0) return fail('这条记录不存在或已删除');
    notes.splice(i, 1);
  } else {
    const text = typeof m.text === 'string' ? m.text.replace(/\s/gu, ' ').replace(/\p{Cc}/gu, '').trim().replace(/ +/g, ' ') : '';
    if (!text || [...text].length > 120) return fail('观战记录须为 1–120 字');
    if (notes.length >= 60) return fail('每队每场最多 60 条记录，请先删除旧记录');
    const at = Date.now();
    if (at - (c.lastNoteAt || 0) < 800) return fail('记录过于频繁，请稍后再试');
    c.lastNoteAt = at;
    notes.push({ id: hex(8), r: room.state.round, ph: room.state.phase, text, at });
  }
  save();
  pushSide(room, side);
}

function onTeam(c, m) {
  const team = db.teams[c.teamId];
  if (!team) return;
  const room = db.rooms[team.room];
  const fmt = selectedFormat(team);
  if (m.t === 'cup.practice' || m.t === 'cup.cancelPractice') {
    const err = cup.practice(team,c,m);
    if (err) send(c, { t:'error', msg:err });
    return;
  }
  if (m.t === 'cup.join' || m.t === 'cup.leave') {
    const key = 'cup:' + team.id;
    if (m.t === 'cup.join' && joinFails.left(key)) return send(c, { t: 'error', msg: lockMsg(joinFails.left(key)) });
    const err = cup.register(team, c, m);
    if (err?.includes('邀请码无效')) joinFails.hit(key);
    return send(c, err ? { t: 'error', msg: err } : { t: 'toast', msg: m.t === 'cup.join' ? '全队已成功报名' : '已取消报名' });
  }
  if (cup.reserved(team.id) && ['teamLeave','team.captain','format','queue','room.create','room.join'].includes(m.t)) {
    return send(c, { t: 'error', msg: '本队已报名邀请赛，请留在赛事大厅' });
  }
  if (m.t === 'team.captain') {
    const index = team.members?.findIndex(member => member.username === m.username);
    if (!ACCOUNT_API || team.members?.[0]?.uid !== c.acct?.uid || !(index > 0) || busy(team) || queueOf(team.id)) {
      return send(c, { t: 'error', msg: '只能由空闲队伍的队长转交给现有队员' });
    }
    team.members.unshift(team.members.splice(index, 1)[0]);
    audit('team.captain', { team: team.id, user: m.username });
    markLobby();
    return save();
  }
  if (fmt === 'classic' && ['seat', 'act', 'queue', 'unqueue', 'room.create', 'room.join', 'room.leave'].includes(m.t)) {
    if (m.t === 'seat' || pilot(team) !== c) return send(c, { t: 'error', msg: '1V1 仅由一台设备操控两个角色' });
  }
  if (['format', 'queue', 'room.create', 'room.join'].includes(m.t)) {
    if (queueOf(team.id)) return send(c, { t: 'error', msg: '请先取消当前匹配' });
    if (inTeamRoom(team)) return send(c, { t: 'error', msg: '当前已在房间中' });
    if (m.t !== 'format' && personalBusy(team)) return send(c, { t: 'error', msg: '有队员正在个人匹配或好友房中，请先结束个人对战' });
    if (m.t !== 'format' && m.fmt && m.fmt !== fmt) {
      return send(c, { t: 'error', msg: '队伍赛制已更新，请确认后重试' });
    }
  }
  switch (m.t) {
    case 'format':
      if (!FORMATS.includes(m.fmt)) return;
      if (m.fmt === 'classic' && fmt !== 'classic') pilots.set(team, c);
      team.selectedFormat = m.fmt;
      save();
      markLobby();
      return;
    case 'note':
    case 'note.del':
      return onNote(c, m, team, room);
    case 'teamLeave': {
      // 账号模式：在大厅里退出队伍（房间、对局或匹配中不行）；最后一人退出、且没有对局记录时解散队伍
      if (!ACCOUNT_API || !c.acct) return;
      if (busy(team) || queueOf(team.id)) return send(c, { t: 'error', msg: '房间、对局或匹配中不能退出队伍' });
      const uid = c.acct.uid;
      team.members = (team.members || []).filter((x) => x.uid !== uid);
      const gone = !team.members.length && !inKnockout(team.id) && !db.matches.some((x) => x.teams.includes(team.id));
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
    case 'cfg':
    case 'cfgLock':
      return send(c, { t: 'error', msg: '网站、风险与战术牌组由系统统一配置，不支持手动设置' });
    case 'seat': {
      const want = m.seat;
      if (room?.cup && ['live','paused'].includes(room.status) && playerSeat(c.seat) && want !== c.seat) {
        return send(c, { t: 'error', msg: '邀请赛对局中上场席位已锁定，换人请联系主持人' });
      }
      if (!canSeat(c, team, want)) return send(c, { t: 'error', msg: want === 2 ? '队员 A、B 都已上场且观战席空闲时才能认领观战席' : '这个位置无效或已由队友的设备认领' });
      const sub = c.seat === 2 && playerSeat(want) && room?.state?.fmt === 'duo' && ['live', 'paused'].includes(room.status);
      c.seat = want;
      if (sub) {
        const msg = `观战席顶替队员 ${'AB'[want]} 上场` + (c.acct ? `（${c.acct.nickname}）` : '');
        for (const o of conns) if (o.role === 'team' && o.teamId === team.id) send(o, { t: 'toast', msg });
      }
      markLobby();
      cup.checkSeats(room);
      if (room?.state) pushSide(room, room.teams.indexOf(team.id));
      return;
    }
    case 'lineup':
    case 'lineupLock':
      return send(c, { t: 'error', msg: '角色改为每场开赛后选择' });
    case 'queue': {
      const mode = m.mode === 'formal' ? 'formal' : 'training';
      if (!db.settings.queues[mode]) return send(c, { t: 'error', msg: mode === 'formal' ? '正式随机匹配暂未开放，请等待统一开赛' : '试玩匹配已关闭' });
      if (mode === 'formal') {
        if (db.settings.locked) return send(c, { t: 'error', msg: '已锁分，正式比赛已结束' });
        if (formalPlayed(team.id, fmt) >= db.settings.maxFormal) return send(c, { t: 'error', msg: `本队已完成 ${db.settings.maxFormal} 场正式比赛` });
      }
      leaveQueues(team.id);
      queues[mode].push({ id: team.id, fmt, at: Date.now() });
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
      if (mode === 'formal') {
        if (db.settings.locked) return send(c, { t: 'error', msg: '已锁分，不能创建正式房间' });
        if (formalPlayed(team.id, fmt) >= db.settings.maxFormal) return send(c, { t: 'error', msg: '本队正式场次已满' });
      }
      leaveQueues(team.id);
      createRoom(mode, [team.id, null], { fmt, code: newCode() });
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
      const r = /^\d{4}$/.test(code) && Object.values(db.rooms).find((x) => !x.invited && x.status === 'waiting' && x.code === code);
      if (!r) {
        const w = c.local ? 0 : joinFails.hit(ipk);
        return send(c, { t: 'error', msg: w ? lockMsg(w) : '房间码不存在或对局已开始' });
      }
      if (r.teams[0] === team.id) return send(c, { t: 'error', msg: '不能加入自己创建的房间' });
      if (!online(r.teams[0])) return send(c, { t: 'error', msg: '房主暂时离线' });
      if ((r.fmt || 'classic') !== fmt) return send(c, { t: 'room.format', fmt: r.fmt || 'classic', code, mode: r.mode });
      if (r.mode === 'formal') {
        if (db.settings.locked) return send(c, { t: 'error', msg: '已锁分，不能加入正式房间' });
        if (formalPlayed(r.teams[0], fmt) >= db.settings.maxFormal) return send(c, { t: 'error', msg: '房主正式场次已满' });
        if (formalPlayed(team.id, fmt) >= db.settings.maxFormal) return send(c, { t: 'error', msg: '本队正式场次已满' });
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
    case 'act':
      return playAction(c, m, room, room?.teams.indexOf(team.id));
  }
}

function playAction(c, m, room, side) {
  if (!room || !room.state || room.id !== m.room) return send(c, { t: 'error', msg: '对局不存在或已结束' });
  const a = sanitizeAction(m.action);
  const duo = room.state.fmt === 'duo';
  if (duo && room.fmt !== 'classic' && !playerSeat(c.seat)) return a.kind === 'aim' ? undefined : send(c, { t: 'error', msg: '观战席只能看和记录，不能出牌' });
  if (room.status === 'paused') return a.kind === 'select' || a.kind === 'aim' ? undefined : send(c, { t: 'error', msg: '对局已暂停，请稍候' });
  if (room.status !== 'live') return send(c, { t: 'error', msg: '对局已结束' });
  const team = room.solo ? room.state.teams[side] : db.teams[c.teamId];
  a.seq = Number(m.seq);
  if (room.cup && a.seat !== c.seat) return send(c, { t: 'error', msg: '邀请赛只能操作自己的角色' });
  if (room.solo && (!soloOwn(c, room) || side !== c.soloSide || a.seat !== c.seat)) return send(c, { t: 'error', msg: '每人只能操作自己的角色' });
  if (duo && !room.solo && (!playerSeat(a.seat) || (room.fmt !== 'classic' && !canSeat(c, team, a.seat)))) return a.kind === 'aim' ? undefined : send(c, { t: 'error', msg: '这名队员由队友的设备操作' });
  const r = EN(room.state).act(room.state, side, a);
  if (!r.ok) {
    if (room.state.phase !== 'pick' && (a.kind === 'select' || a.kind === 'aim')) return;
    audit('reject', { room: room.id, team: team.name, phase: room.state.phase, err: r.err });
    return send(c, { t: 'error', msg: r.err });
  }
  if (r.pick && r.readyChanged) playBots(room);
  if (r.quiet) return save();
  if (r.aim || (r.pick && !r.readyChanged)) {
    pushSide(room, side); // 意向和确认后的换人只同步给本队
    return save();
  }
  if (!r.pick) audit('act', { room: room.id, team: team.name, round: room.state.round, phase: room.state.phase, seat: duo ? a.seat : undefined, func: r.func, lock: duo ? room.state.teams[side].chars[a.seat].lock : room.state.teams[side].lock });
  if (duo && r.func) {
    // 功能牌不锁定也不推进阶段，单独广播会让对手从消息时机判断出牌。
    pushSide(room, side);
    markAdmin();
    return save();
  }
  if (EN(room.state).isReady(room.state)) advance(room);
  else {
    pushRoom(room);
    save();
  }
  return;
}

function onAdmin(c, m) {
  const st = db.settings;
  const room = m.room ? db.rooms[m.room] : null;
  const reply = (o) => send(c, Object.assign({ t: 'admin.result' }, o));
  if (m.t.startsWith('admin.cup')) return reply(cup.admin(m));
  if (db.cup && m.t === 'admin.koCreate') return reply({ err: '请先归档邀请赛' });
  if (db.cup && db.cup.phase !== 'published' &&
      (m.t === 'admin.revoke' || (m.t === 'admin.settings' && (m.settings?.closed || m.settings?.locked)))) {
    return reply({ err: '邀请赛尚未结束，请勿关闭选手入口或锁分' });
  }
  if (m.t === 'admin.renameTeam' && cup.reserved(m.team)) return reply({ err: '邀请赛名单已锁定' });
  if (room?.cup && m.t === 'admin.resume' && (db.cup?.hold || !cup.allHere(room))) {
    return reply({ err: '请先恢复邀请赛并确认双方上场席位' });
  }
  switch (m.t) {
    case 'admin.settings': {
      const p = m.settings || {};
      const previousEventCode = st.eventCode;
      if (p.queues) st.queues = { training: !!p.queues.training, formal: !!p.queues.formal };
      if (p.maxFormal !== undefined) st.maxFormal = Math.min(10, Math.max(1, Number(p.maxFormal) | 0));
      if (p.rankBy) st.rankBy = p.rankBy === 'avg' ? 'avg' : 'total';
      if (p.locked !== undefined) st.locked = !!p.locked;
      if (p.graceSec !== undefined) st.graceSec = Math.min(600, Math.max(10, Number(p.graceSec) | 0));
      if (p.eventCode !== undefined) st.eventCode = String(p.eventCode).trim().slice(0, 20);
      if (p.pool !== undefined && E.POOLS[p.pool]) st.pool = p.pool; // 只影响之后新开的对局，进行中的对局沿用开局时的卡池
      if (p.format !== undefined && FORMATS.includes(p.format)) st.format = p.format; // 同上：只影响之后新开的对局
      for (const k of ['allowReg', 'boardPublic', 'cfgPublic', 'closed']) if (p[k] !== undefined) st[k] = !!p[k];
      if (p.funcs && typeof p.funcs === 'object') {
        st.funcs = D.normFuncs({ ...st.funcs, ...p.funcs, w: { ...st.funcs.w, ...p.funcs.w } });
      }
      if (DEF_HINTS.includes(p.defHint) && p.defHint !== st.defHint) {
        st.defHint = p.defHint;
        for (const r of Object.values(db.rooms)) {
          if (r.state && r.state.fmt === 'duo' && ['live', 'paused'].includes(r.status)) pushRoom(r);
        }
      }
      if (p.timing) for (const k of Object.keys(E.TIMING)) if (p.timing[k] !== undefined) st.timing[k] = Math.min(600, Math.max(5, Number(p.timing[k]) | 0));
      if (p.timingDuo) for (const k of Object.keys(D.TIMING)) if (p.timingDuo[k] !== undefined) st.timingDuo[k] = Math.min(600, Math.max(5, Number(p.timingDuo[k]) | 0));
      if (!acceptsSolo() || st.eventCode !== previousEventCode) closeSoloQueue('随机匹配设置已更新，请重新进入');
      if (!acceptsSolo()) {
        for (const r of Object.values(db.rooms)) if (r.friends) abort(r, '主持人已关闭好友房');
      }
      for (const o of conns) if (!o.role && o.acct) send(o, { t: 'solo.settings', fmt: st.format, soloEnabled: acceptsSolo(), closed: st.closed, needCode: !!st.eventCode });
      audit('admin.settings', { settings: Object.assign({}, st, { adminKey: undefined }) });
      save();
      markLobby();
      markScreens();
      return reply({ ok: true, msg: '设置已保存' });
    }
    case 'admin.plan':
      return reply({ plan: planStage(m.mode) });
    case 'admin.stage': {
      const r = startStage(m.mode, m.pairs, m.bye);
      if (r.err) return reply({ err: r.err });
      return reply({ ok: true, msg: m.mode === 'training' ? `试玩已配对：${r.plan.pairs.length} 组并行${r.plan.bye ? `，${r.plan.bye.name} 本时段轮空` : ''}` : `第 ${r.stage} 场已开赛：${r.plan.pairs.length} 组并行${r.plan.bye ? `，${r.plan.bye.name} 轮空` : ''}` });
    }
    case 'admin.match': {
      const { a, b, mode } = m;
      if (!['formal', 'training'].includes(mode)) return reply({ err: '请选择正式或试玩' });
      if (mode === 'formal' && st.locked) return reply({ err: '已锁分，不能开启新的正式比赛' });
      const err = pairingError([a, b], mode === 'formal');
      if (err) return reply({ err });
      const r = createRoom(mode, [a, b], { manual: true });
      startRoom(r);
      audit('admin.match', { room: r.id, mode, teams: [a, b], manual: true });
      return reply({ ok: true, msg: '手动对阵已开始，房间 ' + r.id });
    }
    case 'admin.koCreate': {
      if (db.ko) return reply({ err: '已有淘汰赛对阵，请先删除原对阵' });
      const seeds = m.seeds;
      if (!Array.isArray(seeds) || seeds.length < 2 || seeds.length > 16) return reply({ err: '请选择 2 至 16 支参赛队伍' });
      if (new Set(seeds).size !== seeds.length || seeds.some((id) => typeof id !== 'string' || !Object.hasOwn(db.teams, id))) return reply({ err: '参赛队伍不存在或重复' });
      createKnockout(seeds, m.third);
      st.queues.formal = false;
      queues.formal.length = 0;
      audit(m.t, { id: db.ko.id, seeds, third: db.ko.third });
      save();
      markLobby();
      return reply({ ok: true, msg: '已生成淘汰赛对阵，已关闭正式随机匹配' });
    }
    case 'admin.koStart': {
      const ko = db.ko;
      if (!ko) return reply({ err: '尚未生成淘汰赛对阵' });
      const first = ko.m.find((g) => g.win < 0);
      if (!first) return reply({ err: '淘汰赛已结束' });
      const batch = m.round === true;
      if (!batch && (!Number.isInteger(m.m) || !ko.m[m.m])) return reply({ err: '淘汰赛场次不存在' });
      const started = [];
      const skipped = [];
      const t0 = Date.now();
      ko.m.forEach((g, idx) => {
        if (batch ? g.r !== first.r || g.win >= 0 : idx !== m.m) return;
        const status = koStatus(g);
        const err = { done: '已有结果', live: '正在进行中', pending: '对手未定', draw: batch ? '平局，请单场重赛或判定晋级' : '' }[status] || pairingError(g.t, false);
        if (err) return skipped.push(g.label + '：' + err);
        const r = createRoom('formal', g.t);
        r.ko = { id: ko.id, m: idx, label: g.label };
        Object.assign(g, { room: r.id, draw: false, matchId: '' });
        startRoom(r, t0);
        started.push({ m: idx, room: r.id });
      });
      if (!started.length) return reply({ err: skipped.join('；') });
      audit(m.t, { id: ko.id, started, skipped });
      save();
      markLobby();
      return reply({ ok: true, msg: '淘汰赛已开始 ' + started.length + ' 场' + (skipped.length ? '。' + skipped.join('；') : '') });
    }
    case 'admin.koDecide':
    case 'admin.koReset': {
      const ko = db.ko;
      const g = ko && Number.isInteger(m.m) && ko.m[m.m];
      if (!g) return reply({ err: '淘汰赛场次不存在' });
      const reason = typeof m.reason === 'string' ? m.reason.trim() : '';
      if (!reason || [...reason].length > 60) return reply({ err: '请填写原因，不超过 60 字' });
      const match = g.matchId;
      if (m.t === 'admin.koDecide') {
        if (!['draw', 'ready'].includes(koStatus(g))) return reply({ err: '进行中、已有结果或对手未定，不能判定晋级' });
        if (m.win !== 0 && m.win !== 1) return reply({ err: '请选择晋级队伍' });
        Object.assign(g, { win: m.win, by: 'admin', draw: false, note: reason });
      } else {
        if (!koResettable(g)) return reply({ err: '仅可重置实际打过且已决的非轮空场次，且下游不能有房间、结果或平局' });
        const x = db.matches.find((item) => item.id === match);
        if (x) {
          x.void = true;
          x.note = '淘汰赛重置：' + reason;
        }
        Object.assign(g, { win: -1, by: '', note: '', draw: false, matchId: '' });
      }
      advanceKnockout();
      audit(m.t, { id: ko.id, m: m.m, win: g.win, reason, match });
      save();
      markLobby();
      return reply({ ok: true, msg: g.label + (g.win < 0 ? ' 已重置' : ' 已判定胜者为「' + koName(g.t[g.win]) + '」') });
    }
    case 'admin.koDelete': {
      if (!db.ko) return reply({ err: '尚未生成淘汰赛对阵' });
      if (db.ko.m.some((g) => koStatus(g) === 'live')) return reply({ err: '淘汰赛对局进行中，不能删除对阵' });
      audit(m.t, { id: db.ko.id });
      db.ko = null;
      if (db.ctl.mode === 'bracket') db.ctl = { mode: 'auto', room: '', until: 0, title: '' };
      save();
      markLobby();
      return reply({ ok: true, msg: '已删除淘汰赛对阵，成绩记录保留，正式随机匹配需手动开启' });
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
      closeSoloQueue('随机匹配已经关闭');
      for (const o of conns) if (!o.role && o.acct) send(o, { t: 'solo.settings', fmt: st.format, soloEnabled: false, closed: st.closed, needCode: !!st.eventCode });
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
      for (const cc of conns) if (cc.role === 'team' || cc.role === 'solo') cc.socket.destroy();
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
      cup.hold(true);
      Object.values(db.rooms).forEach((r) => pause(r, 'admin'));
      return reply({ ok: true, msg: '已暂停全部进行中的对局' });
    case 'admin.resumeAll':
      cup.hold(false);
      Object.values(db.rooms).forEach((r) => r.pausedBy === 'admin' && resume(r, 'admin'));
      return reply({ ok: true, msg: '已恢复全部由后台暂停的对局' });
    case 'admin.abort':
      if (room?.cup && !String(m.reason || '').trim()) return reply({ err: '请填写中止邀请赛对局的原因' });
      if (room) abort(room, String(m.reason || '管理员终止').slice(0, 60));
      return reply({ ok: true });
    case 'admin.unlockCfg':
      return reply({ err: '两种赛制均在每场开局时选角' });
    case 'admin.removeTeam': {
      if (inKnockout(m.team)) return reply({ err: '该队在淘汰赛对阵中，请先到「淘汰赛」页处理' });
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
    case 'admin.screen': {
      const mode = SCREEN_MODES.includes(m.mode) ? m.mode : 'auto';
      if (mode === 'bracket' && !db.ko) return reply({ err: '请先生成淘汰赛对阵' });
      const ctl = { mode, room: '', until: 0, title: '' };
      if (mode === 'focus') {
        const r = db.rooms[m.room];
        if (!r || !r.state || !['live', 'paused', 'ended'].includes(r.status)) return reply({ err: '房间不存在、还没开局或已终止' });
        ctl.room = r.id;
      }
      if (mode === 'countdown') {
        const min = Number(m.min);
        if (!(min > 0 && min <= 180)) return reply({ err: '倒计时是 1 到 180 分钟' });
        ctl.until = Date.now() + Math.round(min * 60000);
        ctl.title = String(m.title || '').trim().slice(0, 30) || '距离开赛';
      }
      db.ctl = ctl;
      audit('admin.screen', ctl);
      save();
      markScreens();
      markAdmin();
      return reply({ ok: true, msg: { auto: '大屏：自动轮换', bracket: '大屏：淘汰赛对阵', focus: `大屏：聚焦 ${ctl.room}`, board: '大屏：只看排行榜', countdown: `大屏：倒计时「${ctl.title}」` }[mode] });
    }
    case 'admin.notice': {
      // 全场公告：发到大屏和所有选手端（对局里弹出提示，大厅里常驻一条）；文字为空就撤下
      const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      db.notice = text ? { text, level: m.level === 'warn' ? 'warn' : 'info', at: Date.now(), by: c.by || '' } : null;
      audit(text ? 'admin.notice' : 'admin.noticeClear', text ? { text } : {});
      save();
      for (const o of conns) if (o.role === 'team') send(o, { t: 'notice', notice: pubNotice() });
      markLobby();
      return reply({ ok: true, msg: text ? '公告已发布到大屏和所有选手端' : '公告已撤下' });
    }
    case 'admin.extend': {
      // 当前阶段加时（进行中加到截止时间上，暂停中加到剩余时间上）
      if (!room || !room.state || !['live', 'paused'].includes(room.status)) return reply({ err: '只有进行中或暂停的对局能加时' });
      const sec = Math.min(300, Math.max(5, Number(m.sec) | 0));
      if (room.status === 'live') room.deadline += sec * 1000;
      else room.remaining += sec * 1000;
      audit('admin.extend', { room: room.id, round: room.state.round, phase: room.state.phase, sec });
      pushRoom(room);
      save();
      return reply({ ok: true, msg: `已给 ${room.id} 当前阶段加时 ${sec} 秒` });
    }
    case 'admin.skip': {
      // 立即结束当前阶段：和到时一样处理，没提交的按超时
      if (!room || !room.state || room.status !== 'live') return reply({ err: '只有进行中的对局能跳过阶段' });
      audit('admin.skip', { room: room.id, round: room.state.round, phase: room.state.phase });
      advance(room);
      return reply({ ok: true, msg: `${room.id} 已进入下一阶段` });
    }
    case 'admin.rematch': {
      // 作废这场正式成绩，同样两队、同一场次立即重赛（两队都要在线、都不在房间里）
      const x = db.matches.find((mm) => mm.id === m.match);
      if (!x) return reply({ err: '对局不存在' });
      if (x.cup) return reply({ err: '邀请赛成绩请在邀请赛页面复核' });
      if (x.ko) return reply({ err: '淘汰赛成绩请到「淘汰赛」页处理' });
      const teams = x.teams.map((id) => db.teams[id]);
      if (teams.some((t) => !t)) return reply({ err: '有队伍已被删除，不能重赛' });
      if (teams.some(busy)) return reply({ err: '有队伍正在房间或对局中，结束后再重赛' });
      if (!teams.every((t) => online(t.id))) return reply({ err: '两队都在线时才能开始重赛' });
      x.void = true;
      x.note = String(m.note || '').trim().slice(0, 80) || '已安排重赛';
      audit('void', { match: x.id, void: true, note: x.note });
      teams.forEach((t) => leaveQueues(t.id));
      const r = createRoom('formal', x.teams, { stage: x.stage, manual: x.manual });
      r.fmt = x.fmt === 'duo' ? 'duo' : 'classic';
      r.rematchOf = x.id;
      startRoom(r);
      audit('admin.rematch', { match: x.id, room: r.id, teams: x.names });
      markScreens();
      return reply({ ok: true, msg: `已作废 ${x.id}，重赛已开始（房间 ${r.id}）` });
    }
    case 'admin.adjust': {
      // 分数修正：只改积分、不改胜负，写明原因和操作人；要撤销就再加一条相反的修正
      const x = db.matches.find((mm) => mm.id === m.match);
      if (!x) return reply({ err: '对局不存在' });
      if (x.cup) return reply({ err: '邀请赛成绩请在邀请赛页面复核' });
      if (x.ko) return reply({ err: '淘汰赛成绩请到「淘汰赛」页处理' });
      const side = m.side === 1 ? 1 : 0;
      const delta = Math.trunc(Number(m.delta)) || 0;
      const reason = String(m.reason || '').trim().slice(0, 60);
      if (!delta || Math.abs(delta) > 50) return reply({ err: '修正分值是 -50 到 50 之间、不为 0 的整数' });
      if (!reason) return reply({ err: '请写明修正原因' });
      x.adj = Array.isArray(x.adj) ? x.adj : [];
      x.adj.push({ side, delta, reason, by: c.by || '', at: Date.now() });
      audit('admin.adjust', { match: x.id, team: x.names[side], delta, reason });
      save();
      markLobby();
      markScreens();
      return reply({ ok: true, msg: `已给「${x.names[side]}」${delta > 0 ? '加' : '扣'} ${Math.abs(delta)} 分` });
    }
    case 'admin.freeSeat': {
      // 队员的设备还连着但人不在：让出他的位置，队友的设备就能代为操作这名角色（他回来后可以重新认领）
      const t = db.teams[m.team];
      const seat = seatOf(m);
      if (!t || seat < 0) return reply({ err: '队伍或位置不存在' });
      let n = 0;
      for (const o of conns) {
        if (o.role !== 'team' || o.teamId !== t.id || o.seat !== seat) continue;
        o.seat = -1;
        n++;
        send(o, { t: 'toast', msg: seat === 2 ? '管理员已让出观战席，队友可以重新认领' : `管理员已把队员 ${'AB'[seat]} 的位置交给队友代为操作；回来后可以重新认领` });
      }
      if (!n) return reply({ err: '这个位置现在没有设备占用' });
      audit('admin.freeSeat', { team: t.name, seat: seat === 2 ? '观战席' : 'AB'[seat] });
      const r = db.rooms[t.room];
      cup.checkSeats(r);
      if (r && r.state) pushRoom(r);
      markLobby();
      return reply({ ok: true, msg: seat === 2 ? `已让出「${t.name}」观战席` : `已让出「${t.name}」队员 ${'AB'[seat]} 的位置，${r?.cup ? '请由登记队员认领空席' : '队友可以代为操作'}` });
    }
    case 'admin.renameTeam': {
      const t = db.teams[m.team];
      if (!t) return reply({ err: '队伍不存在' });
      const name = cleanName(m.name);
      if (!name) return reply({ err: '请输入 1–16 个字的队伍名称' });
      if (Object.values(db.teams).some((x) => x !== t && x.name.toLowerCase() === name.toLowerCase())) return reply({ err: '队名已被使用' });
      audit('admin.renameTeam', { team: t.name, name });
      t.name = name;
      save();
      markLobby();
      return reply({ ok: true, msg: `已改名为「${name}」` });
    }
    case 'admin.resetCred': {
      // 账号模式：换邀请码，旧码立即失效，已在队里的账号不受影响。
      // 凭据模式：凭据就是登录口令；不在房间或对局中时，已登录的设备也要用新凭据重新登录
      const t = db.teams[m.team];
      if (!t) return reply({ err: '队伍不存在' });
      t.cred = newCred();
      const relog = !ACCOUNT_API && !busy(t);
      if (relog) {
        t.token = hex(24);
        leaveQueues(t.id);
        evict(t, () => true, '');
      }
      audit('admin.resetCred', { team: t.name });
      save();
      markLobby();
      return reply({ ok: true, msg: ACCOUNT_API ? `「${t.name}」的新邀请码：${t.cred}` : `「${t.name}」的新凭据：${t.cred}${relog ? '（已登录的设备需要重新登录）' : '（对局中，已登录的设备继续有效）'}` });
    }
    case 'admin.kickMember': {
      const t = db.teams[m.team];
      const x = t && ACCOUNT_API ? (t.members || []).find((y) => y.uid === m.uid) : null;
      if (!x) return reply({ err: '这个账号不在该队' });
      if (busy(t)) return reply({ err: '该队正在房间或对局中，结束后再移出队员' });
      leaveQueues(t.id);
      t.members = t.members.filter((y) => y.uid !== x.uid);
      evict(t, (o) => !!o.acct && o.acct.uid === x.uid, `你已被管理员移出队伍「${t.name}」`);
      audit('admin.kickMember', { team: t.name, user: x.username });
      save();
      markLobby();
      return reply({ ok: true, msg: `已把 ${x.nickname} 移出「${t.name}」` });
    }
    case 'admin.moveMember': {
      const t = db.teams[m.team];
      const to = db.teams[m.to];
      const x = t && ACCOUNT_API ? (t.members || []).find((y) => y.uid === m.uid) : null;
      if (!x || !to) return reply({ err: '队员或目标队伍不存在' });
      if (to === t) return reply({ err: '已经在这支队伍里' });
      if ((to.members || []).length >= ACCT_MAX) return reply({ err: `「${to.name}」已满，每队最多三个账号` });
      if (busy(t) || busy(to)) return reply({ err: '两支队伍都不在房间或对局中时才能调队' });
      leaveQueues(t.id);
      leaveQueues(to.id);
      t.members = t.members.filter((y) => y.uid !== x.uid);
      addMember(to, x);
      // 他在线的设备直接换到新队伍（重新认领座位、刷新大厅）
      for (const o of [...conns]) {
        if (o.role !== 'team' || o.teamId !== t.id || !o.acct || o.acct.uid !== x.uid) continue;
        send(o, { t: 'toast', msg: `管理员把你调到了「${to.name}」` });
        o.seat = -1;
        enterTeam(o, {}, to);
      }
      audit('admin.moveMember', { user: x.username, from: t.name, to: to.name });
      save();
      markLobby();
      return reply({ ok: true, msg: `已把 ${x.nickname} 调到「${to.name}」` });
    }
    case 'admin.disband': {
      if (inKnockout(m.team)) return reply({ err: '该队在淘汰赛对阵中，请先到「淘汰赛」页处理' });
      // 账号模式的解散：解除全部队员账号的绑定。有正式对局记录的队伍保留在榜上（换掉邀请码，旧队员不能再加回来），没有的直接删除
      const t = db.teams[m.team];
      if (!t || !ACCOUNT_API) return reply({ err: '队伍不存在' });
      if (busy(t)) return reply({ err: '该队正在房间或对局中，不能解散' });
      const kept = db.matches.some((x) => x.teams.includes(t.id));
      leaveQueues(t.id);
      evict(t, () => true, `队伍「${t.name}」已被管理员解散`);
      if (kept) {
        t.members = [];
        t.cred = newCred();
      } else delete db.teams[t.id];
      audit('admin.disband', { team: t.name, kept });
      save();
      markLobby();
      return reply({ ok: true, msg: kept ? `已解散「${t.name}」：队员账号已解除绑定，成绩记录保留` : `已解散并删除「${t.name}」` });
    }
    case 'admin.void': {
      const x = db.matches.find((mm) => mm.id === m.match);
      if (!x) return reply({ err: '对局不存在' });
      if (x.cup) return reply({ err: '邀请赛成绩请在邀请赛页面复核' });
      if (x.ko) return reply({ err: '淘汰赛成绩请到「淘汰赛」页处理' });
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
    if (c.role === 'solo') return onSolo(c, m);
    if (m.t === 'hello') return onHello(c, m);
    // 新大厅的 queue 属于当前赛制的整队匹配。兼容未组队的旧客户端发出的无赛制试玩请求。
    const legacySolo = ACCOUNT_API && !c.role && !m.fmt && m.t === 'queue' && m.mode === 'training';
    if (m.t === 'friend.create' || m.t === 'friend.join' || m.t === 'solo.join' || legacySolo) return joinSolo(c, m);
    if (c.role === 'team') return onTeam(c, m);
    if (c.role === 'admin' && m.t.startsWith('admin.')) {
      auditBy = c.by || '';
      try {
        return onAdmin(c, m);
      } finally {
        auditBy = '';
      }
    }
  } catch (e) {
    audit('error', { err: String((e && e.stack) || e).slice(0, 500) });
    send(c, { t: 'error', msg: '服务器处理失败，已记录' });
  }
}

function onClose(c) {
  conns.delete(c);
  if (c.role === 'solo') return disconnectSolo(c);
  if (c.role === 'team' && c.teamId) cup.checkSeats(db.rooms[db.teams[c.teamId]?.room]);
  if (c.role === 'team' && c.teamId && online(c.teamId)) {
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
  const focus = db.ctl.mode === 'focus' ? db.ctl.room : '';
  const inCup = db.cup && db.cup.phase !== 'signup';
  const shown = (r) => (!inCup || r.id === focus || (r.cup?.id === db.cup.id && r.cup.round === db.cup.index)) && r.state && ((r.id === focus && r.status !== 'aborted') || ['live', 'paused'].includes(r.status) || (r.status === 'ended' && ((r.mode === 'formal' && r.stage && r.stage === db.stage) || now - (r.endedAt || 0) < 300000)));
  return {
    t: 'screen',
    ko: koSnapshot(),
    cup: cup.snapshot('screen'),
    now,
    stage: db.stage,
    settings: publicSettings(),
    online: onlineTeams(),
    teams: teams.length,
    ready: teams.length, // 两种赛制均无需提前锁定配置
    rooms: Object.values(db.rooms)
      .filter(shown)
      .sort((x, y) => (x.status === 'ended') - (y.status === 'ended') || (y.mode === 'formal') - (x.mode === 'formal') || y.stage - x.stage || x.created - y.created)
      .map((r) => ({ id: r.id, mode: r.mode, status: r.status, stage: r.stage, cup: r.cup, ko: r.ko ? r.ko.label : '', manual: !!r.manual, deadline: r.deadline, remaining: r.status === 'paused' ? r.remaining : Math.max(0, r.deadline - now), pausedBy: r.pausedBy || '', view: EN(r.state).publicView(r.state) })),
    board: st.boardPublic ? board().map((r) => ({ rank: r.rank, name: r.name, played: r.played, wins: r.wins, draws: r.draws, losses: r.losses, base: r.base, bonus: r.bonus, total: r.total, avg: r.avg, defOk: r.defOk })) : [],
    configs: null, // 每场开局盲选，不公示历史阵容
    recent: db.matches.filter((m) => !m.void && (!inCup || m.cup?.id === db.cup.id)).slice(-8).reverse().map((m) => ({ stage: m.stage, cup: m.cup, ko: m.ko ? m.ko.label : '', manual: !!m.manual, names: m.names, total: m.final.total.map((v, i) => v + adjOf(m, i)), win: m.final.win })),
    entry: entries(),
    ctl: db.ctl,
    notice: pubNotice(),
  };
}
function adminSnapshot() {
  const boards = { classic: board('classic'), duo: board('duo') };
  // 账号模式下每个队员账号在不在线、坐在哪个位置（2V2 的队员 A / B 或观战席）；一个账号开了几台设备时取占了座位的那台
  const where = new Map();
  for (const c of conns) {
    if (c.role !== 'team' || !c.acct) continue;
    const k = c.teamId + '|' + c.acct.uid;
    if (!where.has(k) || seatOf(c) >= 0) where.set(k, seatOf(c));
  }
  const memberRows = (t) => (t.members || []).map((x) => {
    const k = t.id + '|' + x.uid;
    return { uid: x.uid, username: x.username, nickname: x.nickname, cls: x.cls, online: where.has(k), seat: where.has(k) ? where.get(k) : -1 };
  });
  return {
    t: 'admin',
    ko: koSnapshot(true),
    cup: cup.snapshot('admin'),
    now: Date.now(),
    version: VERSION,
    stage: db.stage,
    settings: Object.assign({}, db.settings, { adminKey: undefined }),
    acct: ACCOUNT_API ? ACCOUNT_LABEL : '',
    adminRoles: ACCT_ADMIN ? ADMIN_ROLES.map(roleName) : [],
    ctl: db.ctl,
    notice: db.notice,
    trainingCount: db.trainingCount,
    teams: Object.values(db.teams).map((t) => {
      const r = db.rooms[t.room];
      return { id: t.id, name: t.name, cred: t.cred, members: ACCOUNT_API ? memberRows(t) : membersOf(t), online: online(t.id), cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, seats: seatsOf(t), room: r ? { mode: r.mode, status: r.status, code: r.code } : null, byes: t.byes || 0, tbyes: t.tbyes || 0, played: formalPlayed(t.id), queue: queueOf(t.id) };
    }),
    rooms: Object.values(db.rooms).map((r) => ({
      id: r.id, code: r.invited ? '' : r.code, mode: r.mode, status: r.status, stage: r.stage, cup: r.cup, ko: r.ko ? r.ko.label : '', manual: !!r.manual, pausedBy: r.pausedBy, reason: r.reason,
      remaining: r.status === 'paused' ? r.remaining : Math.max(0, r.deadline - Date.now()),
      solo: !!r.solo, invited: !!r.invited,
      names: r.friends ? ['等待选位', r.friends.length + ' / 4 人'] : r.solo ? r.state.teams.map((t) => t.name) : r.teams.map((id) => (id && db.teams[id] ? db.teams[id].name : '（等待加入）')),
      online: r.teams.map((id, side) => r.solo ? soloSideHere(r, side) : !!id && online(id)),
      teamIds: r.teams.slice(),
      seats: r.teams.map((id, side) => r.solo ? soloSeats(r, side).seats : seatsOf(db.teams[id])),
      fmt: r.fmt || 'classic',
      round: r.state ? r.state.round : 0, phase: r.state ? r.state.phase : '', score: r.state ? r.state.teams.map((t) => t.score) : [], wins: r.state ? r.state.teams.map((t) => t.wins) : [],
      pick: r.state?.phase === 'pick' ? r.state.teams.map((tm) => tm.pick.ready.filter(Boolean).length) : null,
      locked: r.state ? (r.state.fmt === 'duo' ? D.waiting(r.state).map((w) => !w) : r.state.teams.map((t) => !!t.lock)) : [],
      chars: r.state && r.state.fmt === 'duo' ? r.state.teams.map((t) => t.chars.map((ch) => ({ cid: ch.cid, max: ch.max }))) : null,
      server: r.state && r.state.fmt === 'duo' && r.state.v === 2 ? r.state.teams.map((t) => ({ hp: t.server.hp, max: t.server.max })) : null,
    })),
    soloQueued: soloQueue.size,
    queues: { training: queues.training.map((q) => db.teams[q.id] && db.teams[q.id].name), formal: queues.formal.map((q) => db.teams[q.id] && db.teams[q.id].name) },
    matches: db.matches.map((m) => ({ id: m.id, fmt: m.fmt || 'classic', stage: m.stage, cup: m.cup, ko: m.ko ? m.ko.label : '', manual: !!m.manual, teams: m.teams, names: m.names, base: m.final.base, bonus: m.final.bonus, total: m.final.total, win: m.final.win, ended: m.ended, void: m.void, note: m.note, adj: [adjOf(m, 0), adjOf(m, 1)], adjList: Array.isArray(m.adj) ? m.adj : [], rematchOf: m.rematchOf || '', online: m.teams.map((id) => !!db.teams[id] && online(id)), busy: m.teams.map((id) => !!db.teams[id] && busy(db.teams[id])) })),
    board: boards[db.settings.format],
    boards,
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
  const boards = {};
  let screenData = null;
  let adminData = null;
  for (const c of conns) {
    if (c.role === 'team') {
      const team = db.teams[c.teamId];
      if (team && (lobby || c.owe) && ready(c)) {
        const fmt = selectedFormat(team);
        send(c, lobbyFor(team, boards[fmt] ||= board(fmt), c));
      }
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
    if (room.friends) { expireFriends(room, now); continue; }
    if (room.cup && db.cup?.hold) continue;
    if (room.cup && room.status === 'live') cup.checkSeats(room);
    if (room.status === 'live' && room.state && now >= room.deadline) advance(room);
    else if (room.status === 'paused' && ['disconnect', 'restart'].includes(room.pausedBy) && room.graceUntil && now >= room.graceUntil) {
      audit('grace.expired', { room: room.id });
      if (room.cup) {
        room.pausedBy = 'referee';
        room.graceUntil = 0;
        pushRoom(room);
        markLobby();
        save();
      } else if (room.solo && !allSoloHere(room)) abort(room, '有玩家未在重连时间内返回，本场不计分');
      else resume(room, 'grace');
    } else if (room.status === 'waiting' && !online(room.teams[0]) && now - room.created > 180000) abort(room, '房主离线');
  }
  tryMatch('training');
  tryMatch('formal');
  cup.tick(now);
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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const ROUTES = { '/': 'index.html', '/screen': 'screen.html', '/admin': 'admin.html' };
const HEADERS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' };

function csv(rows) {
  return '﻿' + rows.map((r) => r.map((v) => `"${String(v === undefined || v === null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
}
function exportData(kind) {
  const boards = Object.fromEntries(FORMATS.map(fmt => [fmt, board(fmt)]));
  const b = boards[db.settings.format];
  if (kind === 'cup.csv' || kind === 'cup-games.csv') return csv(cup.exportRows(kind === 'cup-games.csv'));
  if (kind === 'board.csv') return csv([['排名', '队伍', '有效场次', '胜', '平', '负', '基础积分', '胜场奖励', '总积分', '场均总积分', '成功防御', '分数修正（已计入总积分）', '赛制'], ...FORMATS.flatMap(fmt => boards[fmt].map((r) => [r.rank, r.name, r.played, r.wins, r.draws, r.losses, r.base, r.bonus, r.total, r.avg, r.defOk, r.adj, fmt === 'duo' ? '2V2' : '1V1']))]);
  if (kind === 'matches.csv') {
    return csv([
      ['场次批次', '对局ID', '蓝方', '红方', '蓝方基础', '红方基础', '蓝方奖励', '红方奖励', '蓝方总分', '红方总分', '胜者', '结束时间', '作废', '备注', '赛制', '蓝方阵容', '红方阵容', '蓝方修正', '红方修正', '修正说明', '重赛自'],
      ...db.matches.map((m) => [m.cup ? '邀请赛 · ' + m.cup.label : m.ko ? '淘汰赛 · ' + m.ko.label : m.manual ? '手动对阵' : m.stage || '随机匹配', m.id, m.names[0], m.names[1], m.final.base[0], m.final.base[1], m.final.bonus[0], m.final.bonus[1], m.final.total[0], m.final.total[1], m.final.win < 0 ? '平局' : m.names[m.final.win], new Date(m.ended).toLocaleString('zh-CN'), m.void ? '是' : '', m.note, m.fmt === 'duo' ? '2V2 组队' : m.cfgs?.[0]?.chars ? '1V1 单人' : '经典 1V1', ...[0, 1].map((i) => (m.cfgs && m.cfgs[i] && m.cfgs[i].chars ? m.cfgs[i].chars.map(D.charName).join(' + ') : '')), adjOf(m, 0), adjOf(m, 1), (m.adj || []).map((a) => `${m.names[a.side]} ${a.delta > 0 ? '+' : ''}${a.delta}：${a.reason}${a.by ? `（${a.by}）` : ''}`).join('；'), m.rematchOf || '']),
    ]);
  }
  return JSON.stringify({ exportedAt: new Date().toISOString(), version: VERSION, settings: Object.assign({}, db.settings, { adminKey: undefined }), teams: Object.values(db.teams).map((t) => ({ id: t.id, name: t.name, cfg: t.cfg, cfgLocked: t.cfgLocked, cfgDefaulted: !!t.cfgDefaulted, lineup: teamLineup(t, selectedFormat(t)), byes: t.byes || 0 })), matches: db.matches, ko: db.ko, cup: db.cup, cupHistory: db.cupHistory, board: b, boards, trainingCount: db.trainingCount }, null, 2);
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
    return res.end(JSON.stringify({ ok: true, version: VERSION, teams: Object.keys(db.teams).length, online: onlineTeams(), soloOnline: soloOnline(), soloQueued: soloQueue.size, friendWaiting: Object.values(db.rooms).filter((r) => r.friends).length }));
  }
  const exp = p.match(/^\/api\/export\/(board\.csv|matches\.csv|cup\.csv|cup-games\.csv|data\.json)$/);
  if (exp) {
    const who = peerInfo(req);
    const key = ipKey(who.ip);
    const wait = who.local ? 0 : adminFails.left(key);
    if (wait) {
      res.writeHead(429, Object.assign({ 'Retry-After': String(Math.ceil(wait / 1000)) }, HEADERS));
      return res.end('too many attempts');
    }
    const ticket = String(req.headers['x-admin-ticket'] || '');
    const by = ticket ? [...conns].find((x) => x.role === 'admin' && x.ticket && safeEq(ticket, x.ticket)) : null;
    if (!by && !safeEq(req.headers['x-admin-key'] || '', db.settings.adminKey)) {
      audit('admin.denied', { ip: who.ip, via: 'export' });
      if (!who.local && adminFails.hit(key)) audit('admin.locked', { ip: who.ip });
      res.writeHead(403, HEADERS);
      return res.end('forbidden');
    }
    audit('admin.export', { kind: exp[1], by: by ? by.by : '管理口令' });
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
  if (NO_ART && file && (path.basename(file).toLowerCase() === 'ai-cast.webp' || /[\\/]assets[\\/](chars|3d[\\/]models)[\\/]/i.test(file))) file = null; // 隐藏形象：不对外提供对照图、2V2 角色立绘和 3D 角色模型（macOS 文件名不分大小写）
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
    if (/\.(webp|png|jpe?g|svg|ico|glb)$/i.test(file)) head['Cache-Control'] = 'public, max-age=3600'; // 立绘、贴图和 3D 模型：页面请求时带版本号，可以缓存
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

const cup = require('./tournament-service')({
  db, accounts: !!ACCOUNT_API, occupants, inTeamRoom, personalBusy, queueOf, newCred, hex, safeEq, audit,
  createRoom, startRoom, abort, pause, resume, markLobby, flush,
  releasePractice(room) {
    abort(room, '下一轮正式赛开始，轮空练习已结束');
    for (const id of room.teams) {
      const team = db.teams[id];
      if (team?.room !== room.id) continue;
      detachTo(team, '');
      for (const c of conns) if (c.role === 'team' && c.teamId === id) {
        send(c, { t:'left' });
        send(c, { t:'toast', msg:'练习已结束，正在进入下一轮正式赛' });
      }
    }
  },
});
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
  if (ACCOUNT_API) console.log(`  账号    用${ACCOUNT_LABEL}的账号登录（${ACCOUNT_API}）${ACCT_ADMIN ? `；${ADMIN_ROLES.map(roleName).join('、')}账号登录即进后台` : ''}`);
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
