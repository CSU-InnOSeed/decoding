'use strict';
const { db, P, J } = require('../db');
const { bad, now, clamp } = require('../util');
const { MatchEngine, sameSet } = require('./engine');

const normChoice = (raw, optionCount) =>
  [...new Set((Array.isArray(raw) ? raw : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < optionCount))].sort();
const questionOf = r => db.prepare('SELECT * FROM questions WHERE id = ?').get(r.questionId);
const blank = () => [0, 1, 2, 3, 4, 5, 6, 7].map(() => 0);

Object.assign(MatchEngine.prototype, {
  activeRound() {
    const r = this.current();
    if (!r || r.status !== 'active') throw bad('当前没有进行中的题目');
    return r;
  },

  // ---------- 比赛生命周期 ----------
  start(userId) {
    if (this.status !== 'lobby') throw bad('比赛不在等待加入状态');
    if (!this.parts.size) throw bad('还没有同学加入');
    if (this.settings.requireTeam && [...this.parts.values()].some(p => !p.teamId)) throw bad('还有同学没有加入战队，不能开始');
    this.status = 'running'; this.startedAt = now(); this.view = 'wait';
    this.saveMatch(['status', 'started_at', 'view']);
    this.log(userId, 'match.start', { players: this.parts.size });
    this.pushAll();
  },
  resume(userId) {
    if (this.status !== 'paused') throw bad('比赛没有处于暂停状态');
    this.status = 'running'; this.saveMatch(['status']);
    this.log(userId, 'match.resume', {});
    this.pushAll();
  },
  pause(userId) {
    if (this.status !== 'running') throw bad('比赛没有在进行中');
    if (this.activeRoundSafe()) throw bad('请先结束当前题目，再暂停比赛');
    this.status = 'paused'; this.saveMatch(['status']);
    this.log(userId, 'match.pause', {});
    this.pushAll();
  },
  activeRoundSafe() { const r = this.current(); return r && r.status === 'active' ? r : null; },
  nextRound(userId) {
    if (this.status !== 'running') throw bad('比赛当前不能推题');
    const cur = this.current();
    if (cur && cur.status === 'active') throw bad('当前题目还在进行中');
    if (cur && cur.type === 'scenario' && cur.status === 'reveal' && cur.judge && !cur.judge.done) throw bad('评委还没有评完主观题');
    let r = cur;
    if (!r || r.status !== 'pending') {
      // 当前题已经推过（揭晓 / 作废），翻到下一题
      if (cur && cur.status === 'reveal') { cur.status = 'done'; this.saveRound(cur); }
      if (this.seq >= this.rounds.length - 1) throw bad('所有题目都已经推送完了');
      this.seq++;
      r = this.current();
    }
    Object.assign(r, { status: 'active', startedAt: now(), answers: new Map(), subCount: [], teamText: new Map(), judge: null, teamScores: {}, result: null, buzzer: null });
    if (r.type === 'buzzer') r.endsAt = 0;
    else {
      r.endsAt = now() + r.timeLimit * 1000;
      this.later(() => { if (r.status === 'active') this.endRound('timeout'); }, r.timeLimit * 1000);
    }
    this.saveMatch(['current_seq']); this.saveRound(r);
    this.view = 'question'; this.saveMatch(['view']);
    this.log(userId, 'round.start', { seq: r.seq });
    this.pushAll(); this.fx('round:start', { seq: r.seq });
  },
  endRound(reason) {
    const r = this.current();
    if (!r || r.status !== 'active') return;
    r.status = 'reveal'; r.endsAt = 0; this.clearTimers();
    const q = questionOf(r), counts = blank();
    r.answers.forEach(a => (a.choice || []).forEach(c => { if (counts[c] != null) counts[c]++; }));
    const res = {
      reason, answer: P(q.answer, []), subAnswers: (P(q.sub_questions, []) || []).map(s => s.answer), analysis: q.analysis || '', counts,
      correctCount: [...r.answers.values()].filter(a => a.correct).length, nobody: reason === 'nobody', winnerAnswer: null, winMs: 0
    };
    if (r.buzzer && r.buzzer.winnerPid) {
      const a = r.answers.get(r.buzzer.winnerPid);
      res.winnerAnswer = a ? { correct: a.correct, score: a.score, choice: a.choice, timeout: reason === 'timeout' } : null;
      res.winMs = r.buzzer.winMs;
    }
    r.result = res; this.saveRound(r);
    this.view = 'reveal'; this.saveMatch(['view']);
    if (r.type === 'scenario' && r.teamText.size) r.judge = { total: r.teamText.size, scores: new Map(), done: false };
    this.pushAll(); this.fx('round:end', { seq: r.seq, type: r.type }); this.pushScores(true);
  },
  abortRound(userId) {
    const r = this.activeRound();
    r.status = 'aborted'; r.endsAt = 0; this.clearTimers(); this.saveRound(r);
    this.view = 'wait'; this.saveMatch(['view']);
    this.log(userId, 'round.abort', { seq: r.seq });
    this.pushAll();
  },
  finish(userId) {
    if (!['running', 'paused'].includes(this.status)) throw bad('比赛当前不能结束');
    const cur = this.current();
    if (cur && cur.status === 'active') throw bad('请先结束当前题目');
    if (cur && cur.type === 'scenario' && cur.status === 'reveal' && cur.judge && !cur.judge.done) throw bad('评委还没有评完主观题');
    const ranked = this.ranked();
    const upd = db.prepare('UPDATE participants SET rank = ? WHERE id = ?');
    db.transaction(() => ranked.forEach((p, i) => { p.rank = i + 1; upd.run(p.rank, p.id); }))();
    this.status = 'finished'; this.finishedAt = now(); this.view = 'ranking';
    this.saveMatch(['status', 'finished_at', 'view']);
    this.log(userId, 'match.finish', { players: ranked.length });
    this.pushAll(); this.pushScores(true);
  },
  setView(userId, payload) {
    const view = payload && payload.view;
    if (!['ranking', 'award', 'lottery', 'wait', 'question', 'reveal'].includes(view)) throw bad('未知的大屏画面');
    if (['award', 'lottery'].includes(view) && this.status !== 'finished') throw bad('比赛结束后才能使用该画面');
    this.view = view; this.saveMatch(['view']);
    this.log(userId, 'view.set', { view });
    this.pushAll();
  },

  // ---------- 抢答 ----------
  openBuzzer(userId) {
    const r = this.activeRound();
    if (r.type !== 'buzzer') throw bad('当前不是抢答题');
    if (r.buzzer && (r.buzzer.open || r.buzzer.winnerPid)) throw bad('抢答已经开始或已有结果');
    r.buzzer = { open: true, t0: Date.now(), closesAt: now() + r.buzzerWindow * 1000, winnerPid: null, winMs: 0, deadline: 0 };
    this.later(() => { if (r.status === 'active' && r.buzzer && r.buzzer.open) this.endRound('nobody'); }, r.buzzerWindow * 1000 + 20);
    this.log(userId, 'buzzer.open', { seq: r.seq });
    this.pushAll(); this.fx('buzzer:open', { seq: r.seq });
  },
  buzz(userId) {
    const r = this.current();
    if (!r || r.type !== 'buzzer' || r.status !== 'active' || !r.buzzer || !r.buzzer.open) return { ok: false, message: '现在不能抢答' };
    const p = this.mustPart(userId);
    // 判定顺序完全取决于请求到达服务器的先后，不信任客户端时间
    r.buzzer.open = false; r.buzzer.winnerPid = p.id; r.buzzer.winMs = Date.now() - r.buzzer.t0; r.buzzer.deadline = now() + r.answerTime * 1000;
    this.later(() => {
      if (r.status === 'active' && r.buzzer && r.buzzer.winnerPid === p.id && !r.answers.has(p.id)) this.storeAnswer(r, p, {}, true);
    }, r.answerTime * 1000 + 30);
    this.log(p.userId, 'buzzer.win', { seq: r.seq, winMs: r.buzzer.winMs });
    this.pushAll(); this.fx('buzzer:result', { seq: r.seq, nickname: p.nickname, winMs: r.buzzer.winMs });
    return { ok: true, winMs: r.buzzer.winMs };
  },

  // ---------- 作答与计分 ----------
  answer(userId, payload) {
    this.storeAnswer(this.activeRound(), this.mustPart(userId), payload || {}, false);
    return { ok: true };
  },
  storeAnswer(r, p, payload, timeout) {
    if (r.answers.has(p.id)) throw bad('你已经提交过本题了');
    const t = Date.now(), q = questionOf(r);
    let choice = [], sub = null, text = '', correct = false, score = 0;
    if (r.type === 'buzzer') {
      if (!r.buzzer || r.buzzer.winnerPid !== p.id) throw bad('你没有获得本题答题权');
      if (!timeout && t > r.buzzer.deadline) throw bad('作答超时');   // timeout = 服务端计时到点代为提交，此时不再卡截止时间
      choice = timeout ? [] : normChoice(payload.choice, P(q.options, []).length);
      if (!timeout && !choice.length) throw bad('请选择一个答案');
      correct = !timeout && sameSet(choice, P(q.answer, []));
      score = correct ? r.score : -Math.round(r.score * this.settings.buzzerPenalty);
    } else if (r.type === 'required') {
      if (t > r.endsAt) throw bad('本题已经结束');
      choice = normChoice(payload.choice, P(q.options, []).length);
      if (!choice.length) throw bad('请选择答案');
      correct = sameSet(choice, P(q.answer, []));
      if (correct) {
        const remain = Math.max(0, (r.endsAt - t) / (r.timeLimit * 1000));
        score = Math.round(this.settings.speedBonus ? r.score * (0.6 + 0.4 * remain) : r.score);
      }
    } else {
      if (t > r.endsAt) throw bad('本题已经结束');
      const subs = P(q.sub_questions, []);
      sub = (Array.isArray(payload.sub) ? payload.sub : []).map(a => normChoice(a, 8));
      subs.forEach((s, i) => {
        r.subCount[i] = r.subCount[i] || blank();
        if (sub[i] && sub[i].length) {
          sub[i].forEach(c => { if (r.subCount[i][c] != null) r.subCount[i][c]++; });
          if (sameSet(sub[i], s.answer)) score += r.score;
        }
      });
      correct = score > 0;
      text = String(payload.text || '').trim().slice(0, 2000);
      if (p.teamId && text && r.teamText.has(p.teamId)) throw bad('队友已经为本队提交了主观题');
    }
    const info = db.prepare('INSERT INTO answers(round_id, participant_id, choice, sub, text, correct, score, time_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(r.id, p.id, J(choice), sub ? J(sub) : null, text, correct ? 1 : 0, score, t - r.startedAt, t);
    r.answers.set(p.id, { choice, sub, text, correct, score, at: t });
    if (p.teamId && text) r.teamText.set(p.teamId, { pid: p.id, answerId: Number(info.lastInsertRowid), text, nickname: p.nickname });
    this.addScore(p, score);
    if (r.type === 'buzzer') { this.endRound(timeout ? 'timeout' : 'answered'); return; }
    if ([...this.parts.values()].every(x => r.answers.has(x.id))) this.endRound('all');
    else if (text) this.pushAll();
    else { this.pushPart(p); this.pushHost(); this.pushStats(); this.pushScores(); }   // 本人立刻看到“已提交”；主持人的监控名单立刻标出谁已作答
  },

  // ---------- 评委评分 ----------
  judgeScore(judgeId, { teamId, score, comment }) {
    const r = this.current();
    if (!r || r.type !== 'scenario' || r.status !== 'reveal' || !r.judge) throw bad('当前没有待评分的题目');
    if (r.judge.done) throw bad('本题评分已经结束');
    const tid = Number(teamId), task = r.teamText.get(tid);
    if (!task) throw bad('该战队没有提交主观题');
    const full = (P(questionOf(r).subjective, {}) || {}).full || 0;
    score = clamp(Math.round(Number(score)), 0, full);
    comment = String(comment || '').slice(0, 300);
    db.prepare(`INSERT INTO judge_scores(answer_id, judge_id, score, comment, created_at) VALUES (?,?,?,?,?)
                ON CONFLICT(answer_id, judge_id) DO UPDATE SET score = excluded.score, comment = excluded.comment, created_at = excluded.created_at`)
      .run(task.answerId, judgeId, score, comment, now());
    if (!r.judge.scores.get(tid)) r.judge.scores.set(tid, new Set());
    r.judge.scores.get(tid).add(judgeId);
    this.log(judgeId, 'judge.score', { seq: r.seq, teamId: tid, score });
    this.pushJudge(); this.pushAll();
    this.maybeFinishJudging();
  },
  /** 在场每位评委都给每个战队打完分后自动结算。 */
  maybeFinishJudging() {
    const r = this.current();
    if (!r || !r.judge || r.judge.done) return;
    const judges = [...new Set(this.judgeSockets.values())];
    if (!judges.length) return;
    if ([...r.teamText.keys()].every(tid => judges.every(j => (r.judge.scores.get(tid) || new Set()).has(j)))) this.finishJudging(null);
  },
  finishJudging(userId) {
    const r = this.current();
    if (!r || !r.judge || r.judge.done) return;
    r.judge.done = true;
    r.teamText.forEach((task, tid) => {
      const rows = db.prepare('SELECT score FROM judge_scores WHERE answer_id = ?').all(task.answerId);
      const avg = rows.length ? Math.round(rows.reduce((s, x) => s + x.score, 0) / rows.length) : 0;
      r.teamScores[tid] = avg;
      const team = this.teams.get(tid);
      if (team) team.members.forEach(uid => { const m = this.parts.get(uid); if (m) this.addScore(m, avg); });
    });
    r.result = Object.assign(r.result || {}, { teamScores: Object.assign({}, r.teamScores) });
    this.saveRound(r);
    this.log(userId, 'judge.finish', { seq: r.seq, teamScores: r.teamScores });
    this.pushAll(); this.pushScores(true);
  },

  // ---------- 抽奖 ----------
  draw(userId, { prize, count }) {
    if (this.status !== 'finished') throw bad('比赛结束后才能抽奖');
    prize = String(prize || '').trim().slice(0, 30) || '幸运奖';
    count = clamp(Math.round(Number(count) || 3), 1, 50);
    const pool = this.ranked();
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const winners = pool.slice(0, count).map(p => { const t = this.teamOf(p); return { pid: p.id, nickname: p.nickname, teamName: t ? t.name : '', teamColor: t ? t.color : '#fff' }; });
    const info = db.prepare('INSERT INTO lotteries(match_id, prize, winners, created_at) VALUES (?,?,?,?)').run(this.id, prize, J(winners), now());
    this.lotteries = this.lotteries || [];
    this.lotteries.push({ id: Number(info.lastInsertRowid), prize, winners });
    this.view = 'lottery'; this.saveMatch(['view']);
    this.log(userId, 'lottery.draw', { prize, count });
    this.pushAll(); this.fx('lottery', { prize });
  },

  // ---------- 弹幕 ----------
  addDanmaku(userId, content) {
    if (!['running', 'finished'].includes(this.status)) throw bad('比赛进行中才能发弹幕');
    const mode = this.settings.danmakuMode;
    if (mode === 'off') throw bad('主持人已关闭弹幕');
    const p = this.mustPart(userId), t = Date.now();
    if (t - (this.lastDmk.get(userId) || 0) < 1500) throw bad('发得太快了，歇一歇');
    content = String(content || '').trim().slice(0, 30);
    if (!content) throw bad('弹幕不能为空');
    const words = P(db.prepare("SELECT value FROM settings WHERE key = 'sensitiveWords'").get()?.value, []) || [];
    if (words.some(w => w && content.includes(w))) throw bad('弹幕包含不允许的内容');
    this.lastDmk.set(userId, t);
    const status = mode === 'review' ? 'pending' : 'approved';
    db.prepare('INSERT INTO danmaku(match_id, participant_id, content, status, created_at) VALUES (?,?,?,?,?)').run(this.id, p.id, content, status, t);
    const team = this.teamOf(p);
    if (status === 'approved') this.io.to(this.room('screen')).to(this.room('host')).to(this.room('play')).emit('danmaku', { nickname: p.nickname, color: team ? team.color : '#00e5ff', text: content });
    else this.io.to(this.room('host')).emit('danmaku:pending', { count: db.prepare("SELECT COUNT(*) AS n FROM danmaku WHERE match_id = ? AND status = 'pending'").get(this.id).n });
  },
  moderateDanmaku(userId, { id, approve }) {
    const row = db.prepare("SELECT * FROM danmaku WHERE id = ? AND match_id = ? AND status = 'pending'").get(id, this.id);
    if (!row) throw bad('该条弹幕不存在或已处理');
    db.prepare('UPDATE danmaku SET status = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', row.id);
    if (approve) {
      const part = [...this.parts.values()].find(p => p.id === row.participant_id), team = this.teamOf(part);
      this.io.to(this.room('screen')).to(this.room('play')).emit('danmaku', { nickname: part ? part.nickname : '', color: team ? team.color : '#00e5ff', text: row.content });
    }
    this.log(userId, 'danmaku.moderate', { id: row.id, approve: !!approve });
    if (this.hostSockets.size) this.io.to(this.room('host')).emit('state', this.hostState());
  },
  setDanmakuMode(userId, payload) {
    const mode = payload && payload.mode;
    if (!['on', 'review', 'off'].includes(mode)) throw bad('弹幕模式不合法');
    this.settings.danmakuMode = mode; this.saveMatch(['settings']);
    this.log(userId, 'danmaku.mode', { mode });
    this.pushAll();
  }
});
