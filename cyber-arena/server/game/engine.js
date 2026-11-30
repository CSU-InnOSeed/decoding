'use strict';
const { db, P, J, audit } = require('../db');
const { bad, now, roomCode, pick } = require('../util');
const { publicQuestion, viewQuestion } = require('../questions');

const TEAM_COLORS = ['#00e5ff', '#8b5cf6', '#22c55e', '#ff5c7a', '#fbbf24', '#fb923c', '#38bdf8', '#f472b6', '#a3e635', '#f97316', '#e879f9', '#34d399'];
const DEFAULT_SETTINGS = {
  requireTeam: false,      // 是否必须组队才能开始
  maxTeamSize: 8,          // 每队人数上限
  maxTeams: 0,             // 战队数上限，0 为不限
  allowLateJoin: true,     // 开赛后是否允许加入
  speedBonus: true,        // 必答题是否给速度加成
  buzzerPenalty: 0.5,      // 抢答答错扣除本题分值的比例
  danmakuMode: 'on'        // on 直接显示 / review 先审后发 / off 关闭
};

const roundInit = r => ({
  id: r.id, seq: r.seq, questionId: r.question_id, type: r.type, score: r.score, timeLimit: r.time_limit,
  buzzerWindow: r.buzzer_window, answerTime: r.answer_time, status: r.status, startedAt: r.started_at || 0, endsAt: 0,
  buzzer: null, answers: new Map(), subCount: [], teamText: new Map(), judge: null, teamScores: {}, result: r.result ? P(r.result, null) : null
});

const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

class MatchEngine {
  constructor(manager, row, rounds, teams, parts) {
    this.mgr = manager;
    this.io = manager.io;
    Object.assign(this, {
      id: row.id, code: row.code, title: row.title, hostId: row.host_id, status: row.status, view: row.view || 'wait',
      settings: Object.assign({}, DEFAULT_SETTINGS, P(row.settings, {})), createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at
    });
    this.rounds = rounds.map(roundInit);
    this.seq = Math.max(0, row.current_seq || 0);   // 新建比赛库里是 -1，对外一律从 0 开始
    this.parts = new Map();      // userId -> participant
    this.teams = new Map();      // teamId -> team
    this.timers = new Set();
    this.hostSockets = new Set();
    this.judgeSockets = new Map(); // socket.id -> judge userId
    this.screenSockets = new Set();
    this.lastDmk = new Map();    // userId -> timestamp，弹幕限速
    this._statsAt = 0; this._scoresAt = 0;
    teams.forEach(t => this.teams.set(t.id, { id: t.id, name: t.name, color: t.color, leaderId: t.leader_id, members: new Set() }));
    parts.forEach(p => {
      const part = { id: p.id, userId: p.user_id, nickname: p.nickname, teamId: p.team_id, score: p.score, rank: p.rank, scoreAt: p.score_at || p.joined_at, joinedAt: p.joined_at, sockets: new Set() };
      this.parts.set(part.userId, part);
      if (part.teamId && this.teams.has(part.teamId)) this.teams.get(part.teamId).members.add(part.userId);
    });
  }

  /** 定时任务（题目倒计时、抢答窗口等）。回调里的异常只记日志，绝不能让整个服务退出——比赛进行中服务一停，全场都会中断。 */
  later(fn, ms) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      try { fn(); }
      catch (e) { console.error('[timer] 比赛 #' + this.id + ' 的定时任务出错：' + (e && e.stack || e)); }
    }, ms);
    this.timers.add(t);
    return t;
  }
  clearTimers() { this.timers.forEach(clearTimeout); this.timers.clear(); }
  room(name) { return 'm' + this.id + ':' + name; }

  // ---------- 持久化 ----------
  saveMatch(fields) {
    const sets = [], args = [];
    const map = { status: 'status', settings: () => J(this.settings), view: 'view', current_seq: 'seq', started_at: 'startedAt', finished_at: 'finishedAt', title: 'title' };
    for (const k of Object.keys(map)) { if (fields.includes(k)) { sets.push(k + ' = ?'); args.push(typeof map[k] === 'function' ? map[k]() : this[map[k]]); } }
    if (sets.length) db.prepare('UPDATE matches SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, this.id);
  }
  saveRound(r) {
    db.prepare('UPDATE match_rounds SET status = ?, started_at = ?, ends_at = ?, result = ? WHERE id = ?')
      .run(r.status, r.startedAt || null, r.endsAt || null, r.result ? J(r.result) : null, r.id);
  }
  savePart(p) {
    db.prepare('UPDATE participants SET score = ?, team_id = ?, rank = ?, score_at = ? WHERE id = ?').run(p.score, p.teamId, p.rank, p.scoreAt, p.id);
  }

  // ---------- 加入 / 离开 ----------
  get canJoin() { return this.status === 'lobby' || ((this.status === 'running' || this.status === 'paused') && this.settings.allowLateJoin); }
  join(user) {
    if (!this.canJoin) throw bad(this.status === 'finished' ? '该比赛已结束' : '该比赛不允许中途加入');
    let p = this.parts.get(user.id);
    if (!p) {
      const info = db.prepare('INSERT INTO participants(match_id, user_id, nickname, joined_at) VALUES (?,?,?,?)').run(this.id, user.id, user.nickname, now());
      p = { id: Number(info.lastInsertRowid), userId: user.id, nickname: user.nickname, teamId: null, score: 0, rank: null, scoreAt: Date.now(), joinedAt: now(), sockets: new Set() };
      this.parts.set(user.id, p);
      this.pushAll();
    }
    return p;
  }
  leave(userId) {
    const p = this.parts.get(userId);
    if (!p) return;
    if (this.status === 'lobby') { this.removeFromTeam(p); this.parts.delete(userId); db.prepare('DELETE FROM participants WHERE id = ?').run(p.id); }
    this.pushAll();
  }

  // ---------- 战队：由同学自己创建和加入 ----------
  teamEditing() { if (this.status !== 'lobby') throw bad('比赛已开始，不能再调整战队'); }
  createTeam(userId, { name, color } = {}) {
    this.teamEditing();
    const p = this.mustPart(userId);
    if (p.teamId) throw bad('你已经在战队里了，请先退出');
    name = String(name || '').trim().slice(0, 10);
    if (!name) throw bad('请给战队起个名字');
    if ([...this.teams.values()].some(t => t.name === name)) throw bad('这个战队名已经被用了');
    if (this.settings.maxTeams && this.teams.size >= this.settings.maxTeams) throw bad('战队数量已达上限');
    color = TEAM_COLORS.includes(color) ? color : TEAM_COLORS[this.teams.size % TEAM_COLORS.length];
    const info = db.prepare('INSERT INTO teams(match_id, name, color, leader_id, created_at) VALUES (?,?,?,?,?)').run(this.id, name, color, userId, now());
    const team = { id: Number(info.lastInsertRowid), name, color, leaderId: userId, members: new Set([userId]) };
    this.teams.set(team.id, team);
    p.teamId = team.id; this.savePart(p);
    this.pushAll();
    return team.id;
  }
  joinTeam(userId, teamId) {
    this.teamEditing();
    const p = this.mustPart(userId), t = this.teams.get(Number(teamId));
    if (!t) throw bad('战队不存在');
    if (p.teamId === t.id) return;
    if (p.teamId) throw bad('你已经在别的战队里了，请先退出');
    if (t.members.size >= this.settings.maxTeamSize) throw bad('该战队已满员');
    t.members.add(userId); p.teamId = t.id; this.savePart(p);
    this.pushAll();
  }
  removeFromTeam(p) {
    const t = this.teams.get(p.teamId);
    if (!t) { p.teamId = null; return; }
    t.members.delete(p.userId);
    if (!t.members.size) { this.teams.delete(t.id); db.prepare('DELETE FROM teams WHERE id = ?').run(t.id); }
    else if (t.leaderId === p.userId) { const next = t.members.values().next().value; t.leaderId = next; db.prepare('UPDATE teams SET leader_id = ? WHERE id = ?').run(next, t.id); }
    p.teamId = null;
  }
  leaveTeam(userId) { this.teamEditing(); const p = this.mustPart(userId); if (p.teamId) { this.removeFromTeam(p); this.savePart(p); this.pushAll(); } }
  kickMember(userId, targetUserId) {
    this.teamEditing();
    const t = this.teams.get(this.mustPart(userId).teamId);
    if (!t || t.leaderId !== userId) throw bad('只有队长可以移出成员');
    const target = this.parts.get(Number(targetUserId));
    if (!target || target.teamId !== t.id) throw bad('该成员不在你的战队里');
    this.removeFromTeam(target); this.savePart(target); this.pushAll();
  }
  disbandTeam(userId) {
    this.teamEditing();
    const t = this.teams.get(this.mustPart(userId).teamId);
    if (!t || t.leaderId !== userId) throw bad('只有队长可以解散战队');
    [...t.members].forEach(uid => { const m = this.parts.get(uid); if (m) { m.teamId = null; this.savePart(m); } });
    this.teams.delete(t.id); db.prepare('DELETE FROM teams WHERE id = ?').run(t.id);
    this.pushAll();
  }
  mustPart(userId) { const p = this.parts.get(userId); if (!p) throw bad('你还没有加入这场比赛'); return p; }
  /** parts 以 userId 为键；抢答记录、作答记录用的是参赛记录 id，需要这样反查 */
  partByPid(pid) { for (const p of this.parts.values()) if (p.id === pid) return p; return null; }
  teamOf(p) { return p && p.teamId ? this.teams.get(p.teamId) : null; }

  // ---------- 在线状态 ----------
  attach(role, socket, userId) {
    socket.join(this.room(role === 'play' ? 'play' : role));
    if (role === 'play') { const p = this.mustPart(userId); p.sockets.add(socket.id); socket.data.pid = p.id; }
    else if (role === 'host') this.hostSockets.add(socket.id);
    else if (role === 'judge') this.judgeSockets.set(socket.id, userId);
    else if (role === 'screen') this.screenSockets.add(socket.id);
    return this;
  }
  detach(socket) {
    const role = socket.data.role;
    if (role === 'play') { const p = [...this.parts.values()].find(x => x.sockets.has(socket.id)); if (p) p.sockets.delete(socket.id); this.pushPresence(); this.pushHost(); }
    else if (role === 'host') this.hostSockets.delete(socket.id);
    else if (role === 'judge') { this.judgeSockets.delete(socket.id); this.maybeFinishJudging(); }
    else if (role === 'screen') this.screenSockets.delete(socket.id);
    this.mgr.idle(this);
  }
  get onlineCount() { let n = 0; this.parts.forEach(p => { if (p.sockets.size) n++; }); return n; }
  isOnline(p) { return p.sockets.size > 0; }

  // ---------- 排名 ----------
  ranked() { return [...this.parts.values()].sort((a, b) => b.score - a.score || a.scoreAt - b.scoreAt); }
  rankOf(p) { return this.ranked().findIndex(x => x.id === p.id) + 1; }
  teamScore(t) {
    let sum = 0, n = 0;
    t.members.forEach(uid => { const m = this.parts.get(uid); if (m) { sum += m.score; n++; } });
    return n ? Math.round(sum / n) : 0;
  }
  teamView(t) {
    return { id: t.id, name: t.name, color: t.color, leaderId: t.leaderId, score: this.teamScore(t), capacity: this.settings.maxTeamSize,
      members: [...t.members].map(uid => { const m = this.parts.get(uid); return m ? { userId: uid, nickname: m.nickname, online: this.isOnline(m) } : null; }).filter(Boolean) };
  }
  teamsRanked() { return [...this.teams.values()].map(t => this.teamView(t)).sort((a, b) => b.score - a.score); }
  addScore(p, delta) { p.score += delta; p.scoreAt = Date.now(); this.savePart(p); }

  // ---------- 状态构建 ----------
  current() { return this.rounds[this.seq] || null; }
  publicState() {
    const r = this.current();
    const state = {
      id: this.id, code: this.code, title: this.title, status: this.status, view: this.view, settings: this.settings,
      seq: this.seq, total: this.rounds.length, online: this.onlineCount, playerCount: this.parts.size, serverNow: now(),
      teams: this.teamsRanked(), danmakuMode: this.settings.danmakuMode, lotteries: this.lotteries ? this.lotteries.slice(-5) : [],
      round: null
    };
    if (r && ['active', 'reveal', 'aborted'].includes(r.status)) state.round = this.roundState(r);
    return state;
  }
  roundState(r) {
    const q = publicQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(r.questionId));
    const counts = [0, 1, 2, 3, 4, 5, 6, 7].map(() => 0);
    let answered = 0;
    r.answers.forEach(a => { answered++; (a.choice || []).forEach(c => { if (counts[c] != null) counts[c]++; }); });
    const b = r.buzzer;
    const winner = b && b.winnerPid ? this.partByPid(b.winnerPid) : null;
    const wTeam = winner ? this.teamOf(winner) : null;
    return {
      id: r.id, seq: r.seq, type: r.type, status: r.status, score: r.score, timeLimit: r.timeLimit, buzzerWindow: r.buzzerWindow, answerTime: r.answerTime,
      question: q, startedAt: r.startedAt, endsAt: r.status === 'active' ? r.endsAt : 0, answered, counts,
      subCount: r.subCount.map(c => c.slice()),
      buzzer: b ? { open: !!b.open, closesAt: b.open ? b.closesAt : 0, deadline: b.deadline || 0,
        winner: winner ? { pid: winner.id, nickname: winner.nickname, teamId: winner.teamId, team: wTeam ? { name: wTeam.name, color: wTeam.color } : null } : null, winMs: b.winMs || 0 } : null,
      nobody: !!(r.result && r.result.nobody),
      reveal: r.status === 'reveal' && r.result ? r.result : null,
      teamSubmitted: [...this.teams.values()].filter(t => r.teamText.has(t.id)).length,
      judge: r.judge ? { total: r.judge.total, scored: r.judge.total - [...r.teamText.keys()].filter(tid => !this.teamScored(tid)).length, done: !!r.judge.done } : null,
      teamScores: r.teamScores
    };
  }
  stateFor(p) {
    const s = this.publicState();
    const r = this.current();
    const t = this.teamOf(p);
    s.me = {
      pid: p.id, userId: p.userId, nickname: p.nickname, teamId: p.teamId, team: t ? { id: t.id, name: t.name, color: t.color, isLeader: t.leaderId === p.userId } : null,
      score: p.score, rank: this.rankOf(p), rankAtFinish: p.rank,
      answer: r && r.answers.get(p.id) ? Object.assign({ at: r.answers.get(p.id).at }, r.answers.get(p.id)) : null,
      teamLocked: !!(r && p.teamId && r.teamText.has(p.teamId))
    };
    return s;
  }
  hostState() {
    const s = this.publicState();
    const r = this.current();
    s.participants = this.ranked().map(p => { const t = this.teamOf(p); return { pid: p.id, userId: p.userId, nickname: p.nickname, teamId: p.teamId, teamName: t ? t.name : '', teamColor: t ? t.color : '', score: p.score, online: this.isOnline(p), answered: !!(r && r.answers.has(p.id)) }; });
    s.pendingDanmaku = db.prepare("SELECT COUNT(*) AS n FROM danmaku WHERE match_id = ? AND status = 'pending'").get(this.id).n;
    s.judgesOnline = new Set(this.judgeSockets.values()).size;
    s.history = this.rounds.filter(x => ['done', 'reveal', 'aborted'].includes(x.status) || (x.result && x.status !== 'pending')).map(x => ({ seq: x.seq, type: x.type, status: x.status, result: x.result }));
    return s;
  }
  /** 评委看到的打分任务：当前情景题里各战队提交的主观题。 */
  judgeTasks(judgeUserId) {
    const r = this.current();
    if (!r || r.type !== 'scenario' || r.status !== 'reveal') return [];
    const full = viewQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(r.questionId)).subjective;
    return [...r.teamText.entries()].map(([tid, t]) => {
      const team = this.teams.get(tid);
      const rows = db.prepare('SELECT judge_id, score, comment FROM judge_scores WHERE answer_id = ?').all(t.answerId);
      const mine = rows.find(x => x.judge_id === judgeUserId);
      return { teamId: tid, teamName: team ? team.name : '（战队已解散）', color: team ? team.color : '#fff', text: t.text, submittedBy: t.nickname, answerId: t.answerId,
        full: full ? full.full : 0, stem: full ? full.stem : '', rubric: full ? full.rubric : '', myScore: mine ? mine.score : null, judgeCount: rows.length,
        avg: rows.length ? Math.round(rows.reduce((s, x) => s + x.score, 0) / rows.length) : null, done: !!r.judge.done, teamScore: r.teamScores[tid] };
    });
  }
  teamScored(tid) { const r = this.current(); if (!r || !r.judge) return false; const judges = new Set(this.judgeSockets.values()); return judges.size > 0 && [...judges].every(j => (r.judge.scores.get(tid) || new Set()).has(j)); }

  // ---------- 推送 ----------
  pushAll() {
    const pub = this.publicState();
    this.parts.forEach(p => {
      if (!p.sockets.size) return;
      const r = this.current();
      const t = this.teamOf(p);
      const state = Object.assign({}, pub, { me: { pid: p.id, userId: p.userId, nickname: p.nickname, teamId: p.teamId, team: t ? { id: t.id, name: t.name, color: t.color, isLeader: t.leaderId === p.userId } : null, score: p.score, rank: this.rankOf(p), rankAtFinish: p.rank,
        answer: r && r.answers.get(p.id) ? r.answers.get(p.id) : null, teamLocked: !!(r && p.teamId && r.teamText.has(p.teamId)) } });
      p.sockets.forEach(sid => this.io.to(sid).emit('state', state));
    });
    if (this.hostSockets.size) this.io.to(this.room('host')).emit('state', this.hostState());
    if (this.screenSockets.size) this.io.to(this.room('screen')).emit('state', pub);
    this.pushJudge();
  }
  stats() {
    const r = this.current(); if (!r) return null;
    const counts = [0, 1, 2, 3, 4, 5, 6, 7].map(() => 0);
    r.answers.forEach(a => (a.choice || []).forEach(c => { if (counts[c] != null) counts[c]++; }));
    return { seq: this.seq, status: r.status, answered: r.answers.size, counts, subCount: r.subCount.map(c => c.slice()), online: this.onlineCount, serverNow: now() };
  }
  pushStats(force) {
    const t = Date.now();
    if (!force && t - this._statsAt < 400) { if (!this._statsTimer) this._statsTimer = this.later(() => { this._statsTimer = null; this.pushStats(true); }, 420); return; }
    this._statsAt = t;
    const s = this.stats(); if (!s) return;
    this.io.to(this.room('host')).emit('stats', s);
    this.io.to(this.room('screen')).emit('stats', s);
  }
  scoreBoard() {
    const ranked = this.ranked();
    return { top: ranked.slice(0, 10).map(p => line(p, this)), teams: this.teamsRanked().map(t => ({ id: t.id, name: t.name, color: t.color, score: t.score, members: t.members.length })), serverNow: now() };
  }
  pushScores(force) {
    const t = Date.now();
    if (!force && t - this._scoresAt < 1000) { if (!this._scoresTimer) this._scoresTimer = this.later(() => { this._scoresTimer = null; this.pushScores(true); }, 1050); return; }
    this._scoresAt = t;
    const board = this.scoreBoard();
    this.io.to(this.room('screen')).emit('scores', board);
    this.parts.forEach(p => { if (p.sockets.size) p.sockets.forEach(sid => this.io.to(sid).emit('scores', { me: { score: p.score, rank: this.rankOf(p) }, top: board.top, teams: board.teams, serverNow: now() })); });
    if (this.hostSockets.size) this.io.to(this.room('host')).emit('ranks', this.ranked().map(p => line(p, this)));
  }
  /** 主持人面板：新同学连上/断开后在线数要立刻刷新，这里只推给主持人和大屏，不打扰其他同学 */
  pushHost() {
    if (this.hostSockets.size) this.io.to(this.room('host')).emit('state', this.hostState());
    if (this.screenSockets.size) this.io.to(this.room('screen')).emit('state', this.publicState());
  }
  pushPresence() {
    const data = { online: this.onlineCount, playerCount: this.parts.size, teams: this.teamsRanked() };
    ['play', 'host', 'screen'].forEach(r => this.io.to(this.room(r)).emit('presence', data));
  }
  /** 只把完整状态推给某一位同学（例如他刚提交答案后，页面要立刻切到“已提交”） */
  pushPart(p) { if (p && p.sockets.size) { const state = this.stateFor(p); p.sockets.forEach(sid => this.io.to(sid).emit('state', state)); } }
  pushJudge() { if (this.judgeSockets.size) this.judgeSockets.forEach((uid, sid) => this.io.to(sid).emit('judge', { tasks: this.judgeTasks(uid), judgesOnline: new Set(this.judgeSockets.values()).size })); }
  fx(type, data) { ['play', 'host', 'screen'].forEach(r => this.io.to(this.room(r)).emit('fx', Object.assign({ type, serverNow: now() }, data || {}))); }
  log(userId, action, detail) { audit(userId, this.id, action, detail); }
}
function line(p, eng) { const t = eng.teamOf(p); return { pid: p.id, nickname: p.nickname, score: p.score, teamId: p.teamId, teamName: t ? t.name : '', teamColor: t ? t.color : '', online: eng.isOnline(p) }; }

module.exports = { MatchEngine, DEFAULT_SETTINGS, TEAM_COLORS, sameSet, line };
