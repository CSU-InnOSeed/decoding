'use strict';
const router = require('express').Router();
const path = require('path');
const QRCode = require('qrcode');
const XLSX = require('xlsx');
const { db, J, P, audit } = require('../db');
const A = require('../auth');
const { bad, wrap, now, clamp, roomCode, str } = require('../util');
const { DEFAULT_SETTINGS, TEAM_COLORS } = require('../game/engine');

const TYPE_NAME = { required: '必答题', buzzer: '抢答题', scenario: '情景挑战题' };
const roundRow = `SELECT r.*, q.stem, q.type, q.options FROM match_rounds r JOIN questions q ON q.id = r.question_id`;

function own(req, res, next) {
  if (req.user.role !== 'owner' && req.match.host_id !== req.user.id) return next(new (require('../util').HttpError)(403, '这不是你主持的比赛'));
  next();
}
router.param('id', (req, res, next, id) => {
  const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (!m) return next(bad('比赛不存在'));
  req.match = m;
  next();
});

/**
 * 加入链接的域名来源，优先级：
 * 1. PUBLIC_URL（部署在正式域名时用这个）
 * 2. 浏览器访问时用的地址
 * 3. 如果访问地址是 localhost / 127.0.0.1（在主持人自己电脑上打开时的常见情况），
 *    换成这台机器的局域网 IP —— 否则二维码里是 localhost，手机扫了根本连不上。
 */
function lanIp() {
  const os = require('os');
  for (const list of Object.values(os.networkInterfaces() || {})) {
    for (const i of list || []) if (i && i.family === 'IPv4' && !i.internal) return i.address;
  }
  return '';
}
const origin = req => {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = req.get('host') || '';
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  if (local) {
    const ip = lanIp();
    if (ip) return req.protocol + '://' + ip + (host.includes(':') ? ':' + host.split(':').pop() : '');
  }
  return (req.protocol + '://' + host).replace(/\/$/, '');
};
const joinUrl = req => origin(req) + '/play.html?c=' + req.match.code;

function cleanSettings(input, base) {
  const s = Object.assign({}, DEFAULT_SETTINGS, base || {});
  if (!input) return s;
  if (typeof input.requireTeam === 'boolean') s.requireTeam = input.requireTeam;
  if (typeof input.speedBonus === 'boolean') s.speedBonus = input.speedBonus;
  if (typeof input.allowLateJoin === 'boolean') s.allowLateJoin = input.allowLateJoin;
  if (input.maxTeamSize != null) s.maxTeamSize = clamp(Math.round(Number(input.maxTeamSize) || 8), 1, 50);
  if (input.maxTeams != null) s.maxTeams = clamp(Math.round(Number(input.maxTeams) || 0), 0, 100);
  if (input.buzzerPenalty != null) s.buzzerPenalty = clamp(Number(input.buzzerPenalty), 0, 1);
  if (input.danmakuMode != null && ['on', 'review', 'off'].includes(input.danmakuMode)) s.danmakuMode = input.danmakuMode;
  return s;
}

// ---------- 大屏 / 扫码落地页：无需登录，仅凭房间码获取展示信息 ----------
router.get('/join/:code', wrap(async (req, res) => {
  const m = db.prepare('SELECT id, code, title, status FROM matches WHERE code = ?').get(str(req.params.code, 10));
  if (!m) throw bad('房间码不存在');
  const url = origin(req) + '/play.html?c=' + m.code;
  res.json({ code: 0, data: Object.assign(m, { joinUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 480 }) }) });
}));

// 此后所有接口都需要登录
router.use(A.authRequired);

// ---------- 同学端：可加入的比赛 ----------
router.get('/active', A.roleRequired('student'), wrap(async (req, res) => {
  const rows = db.prepare(`SELECT m.id, m.code, m.title, m.status, m.started_at,
      (SELECT COUNT(*) FROM participants p WHERE p.match_id = m.id) AS player_count,
      (SELECT COUNT(*) FROM teams t WHERE t.match_id = m.id) AS team_count
    FROM matches m WHERE m.status = 'lobby' OR (m.status IN ('running','paused') AND json_extract(m.settings, '$.allowLateJoin') != 0)
    ORDER BY m.id DESC LIMIT 50`).all();
  res.json({ code: 0, data: rows });
}));
router.get('/find', A.roleRequired('student'), wrap(async (req, res) => {
  const m = db.prepare('SELECT id, code, title, status FROM matches WHERE code = ?').get(str(req.query.code, 10));
  if (!m) throw bad('没有找到这个房间码对应的比赛');
  const mine = db.prepare('SELECT 1 FROM participants WHERE match_id = ? AND user_id = ?').get(m.id, req.user.id);
  res.json({ code: 0, data: Object.assign({ joined: !!mine, canJoin: m.status === 'lobby' || m.status === 'running' || m.status === 'paused' }, m) });
}));

// ---------- 系统设置（超管） ----------
router.get('/sys/settings', A.roleRequired('owner'), wrap(async (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'sensitiveWords'").get();
  res.json({ code: 0, data: { sensitiveWords: row ? P(row.value, []) : [] } });
}));
router.put('/sys/settings', A.roleRequired('owner'), wrap(async (req, res) => {
  const words = [...new Set(((req.body || {}).sensitiveWords || []).map(w => str(w, 20)).filter(Boolean))].slice(0, 500);
  db.prepare("INSERT INTO settings(key, value) VALUES ('sensitiveWords', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(J(words));
  audit(req.user.id, null, 'settings.sensitiveWords', { count: words.length });
  res.json({ code: 0, data: { sensitiveWords: words } });
}));

// ---------- 评委：能看到正在进行或暂停的比赛 ----------
router.get('/judge/list', A.roleRequired('judge', 'owner'), wrap(async (req, res) => {
  const rows = db.prepare("SELECT id, code, title, status, current_seq, current_seq + 1 AS round_no FROM matches WHERE status IN ('running','paused') ORDER BY id DESC").all();
  res.json({ code: 0, data: rows });
}));

// 评委直接用链接打开某场比赛（judge.html?id=）时取比赛信息：只读基本信息，不需要是主持人
router.get('/judge/:id', A.roleRequired('judge', 'owner'), wrap(async (req, res) => {
  const row = db.prepare('SELECT id, code, title, status, current_seq, current_seq + 1 AS round_no FROM matches WHERE id = ?').get(req.params.id);
  if (!row) throw bad('比赛不存在');
  res.json({ code: 0, data: row });
}));

// ---------- 主持人 / 超管 ----------
router.use(A.authRequired, A.roleRequired('host', 'owner'));

router.get('/', wrap(async (req, res) => {
  // 主持人只列出自己主持的比赛（否则点别人的比赛会被权限拦截，看起来像“没有权限”）；超管看全部
  const mine = req.user.role !== 'owner';
  const rows = db.prepare(`SELECT m.id, m.code, m.title, m.status, m.created_at, m.started_at, m.finished_at, u.nickname AS host_name,
      (SELECT COUNT(*) FROM match_rounds r WHERE r.match_id = m.id) AS round_count,
      (SELECT COUNT(*) FROM participants p WHERE p.match_id = m.id) AS player_count
    FROM matches m JOIN users u ON u.id = m.host_id
    ${mine ? 'WHERE m.host_id = ?' : ''} ORDER BY m.id DESC LIMIT 200`).all(...(mine ? [req.user.id] : []));
  res.json({ code: 0, data: rows });
}));

router.post('/', wrap(async (req, res) => {
  const info = db.prepare('INSERT INTO matches(code, title, host_id, status, settings, created_at) VALUES (?,?,?,?,?,?)')
    .run('DRAFT-' + now(), str((req.body || {}).title, 40) || '未命名比赛', req.user.id, 'draft', '{}', now());
  audit(req.user.id, Number(info.lastInsertRowid), 'match.create', {});
  res.json({ code: 0, data: { id: Number(info.lastInsertRowid) } });
}));

router.post('/:id/copy', wrap(async (req, res) => {
  const m = req.match;
  const info = db.prepare('INSERT INTO matches(code, title, host_id, status, settings, created_at) VALUES (?,?,?,?,?,?)')
    .run('DRAFT-' + now(), m.title + '（副本）', req.user.id, 'draft', m.settings, now());
  db.prepare(`INSERT INTO match_rounds(match_id, seq, question_id, score, time_limit, buzzer_window, answer_time)
              SELECT ?, seq, question_id, score, time_limit, buzzer_window, answer_time FROM match_rounds WHERE match_id = ?`).run(Number(info.lastInsertRowid), m.id);
  res.json({ code: 0, data: { id: Number(info.lastInsertRowid) } });
}));

function detail(req) {
  // 每次都重新读库，避免返回路由参数阶段缓存的旧数据
  const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.match.id) || req.match;
  const rounds = db.prepare(roundRow + ' WHERE r.match_id = ? ORDER BY r.seq').all(m.id).map(r => ({
    id: r.id, seq: r.seq, questionId: r.question_id, type: r.type, stem: r.stem.slice(0, 80), score: r.score, timeLimit: r.time_limit,
    buzzerWindow: r.buzzer_window, answerTime: r.answer_time
  }));
  return {
    id: m.id, title: m.title, status: m.status, code: m.code, settings: cleanSettings(null, P(m.settings, {})), rounds,
    createdAt: m.created_at, startedAt: m.started_at, finishedAt: m.finished_at, teamColors: TEAM_COLORS
  };
}

router.get('/:id', own, wrap(async (req, res) => {
  const d = detail(req);
  if (req.match.code && !req.match.code.startsWith('DRAFT')) {
    d.joinUrl = joinUrl(req);
    d.qr = await QRCode.toDataURL(d.joinUrl, { margin: 1, width: 360 });
  }
  res.json({ code: 0, data: d });
}));

const draftOnly = (req, res, next) => (req.match.status === 'draft' ? next() : next(bad('比赛已创建房间，编排不能再修改')));

router.put('/:id', own, draftOnly, wrap(async (req, res) => {
  const { title, settings } = req.body || {};
  db.prepare('UPDATE matches SET title = ?, settings = ? WHERE id = ?')
    .run(str(title, 40) || req.match.title, J(cleanSettings(settings, P(req.match.settings, {}))), req.match.id);
  req.app.locals.mgr.drop(req.match.id);
  res.json({ code: 0, data: detail(req) });
}));

router.put('/:id/rounds', own, draftOnly, wrap(async (req, res) => {
  const list = Array.isArray((req.body || {}).rounds) ? req.body.rounds : [];
  if (list.length > 200) throw bad('一场比赛最多 200 题');
  const q = db.prepare('SELECT * FROM questions WHERE id = ?');
  const rows = list.map((r, i) => {
    const question = q.get(r && r.questionId);
    if (!question) throw bad('第 ' + (i + 1) + ' 题不存在');
    return [req.match.id, i, question.id, clamp(Math.round(Number(r.score) || question.score), 1, 1000),
      clamp(Math.round(Number(r.timeLimit) || question.time_limit), 5, 900), clamp(Math.round(Number(r.buzzerWindow) || question.buzzer_window), 3, 60),
      clamp(Math.round(Number(r.answerTime) || question.answer_time), 5, 120)];
  });
  db.transaction(() => {
    db.prepare('DELETE FROM match_rounds WHERE match_id = ?').run(req.match.id);
    const ins = db.prepare('INSERT INTO match_rounds(match_id, seq, question_id, score, time_limit, buzzer_window, answer_time) VALUES (?,?,?,?,?,?,?)');
    rows.forEach(r => ins.run(...r));
  })();
  req.app.locals.mgr.drop(req.match.id);
  res.json({ code: 0, data: detail(req) });
}));

/** 草稿 → 等待加入：生成唯一的 6 位房间码。 */
router.post('/:id/open', own, wrap(async (req, res) => {
  if (req.match.status !== 'draft') throw bad('比赛已经开过房间');
  const n = db.prepare('SELECT COUNT(*) AS n FROM match_rounds WHERE match_id = ?').get(req.match.id).n;
  if (!n) throw bad('请先编排至少一道题');
  let ok = false;
  for (let i = 0; i < 10 && !ok; i++) {
    try { db.prepare("UPDATE matches SET status = 'lobby', code = ? WHERE id = ?").run(roomCode(), req.match.id); ok = true; }
    catch (e) { if (!/UNIQUE/.test(e.message)) throw e; }
  }
  req.app.locals.mgr.drop(req.match.id);   // 状态已从草稿变为等待加入，旧实例不能再沿用
  req.match.status = 'lobby'; req.match.code = db.prepare('SELECT code FROM matches WHERE id = ?').get(req.match.id).code;
  audit(req.user.id, req.match.id, 'match.open', { code: req.match.code });
  const url = joinUrl(req);
  res.json({ code: 0, data: { code: req.match.code, joinUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 360 }) } });
}));

router.delete('/:id', own, wrap(async (req, res) => {
  if (['running', 'paused'].includes(req.match.status)) throw bad('比赛进行中不能删除，请先结束比赛');
  // 先断开仍留在该比赛房间里的连接，再删库、释放内存实例
  req.app.locals.mgr.drop(req.match.id, true);
  db.prepare('DELETE FROM matches WHERE id = ?').run(req.match.id);
  audit(req.user.id, req.match.id, 'match.delete', {});
  res.json({ code: 0, data: { ok: true } });
}));

// ---------- 主持人操作：统一入口 ----------
router.post('/:id/act', own, wrap(async (req, res) => {
  const { action, payload = {} } = req.body || {};
  const eng = req.app.locals.mgr.get(req.match.id);
  const simple = {
    start: 'start', resume: 'resume', pause: 'pause', 'round:next': 'nextRound', 'round:abort': 'abortRound', 'buzzer:open': 'openBuzzer',
    'match:finish': 'finish', 'view:set': 'setView', 'judging:finish': 'finishJudging', 'danmaku:mode': 'setDanmakuMode',
    'danmaku:moderate': 'moderateDanmaku', lottery: 'draw'
  };
  if (action === 'round:end') eng.endRound('host');
  else if (simple[action]) eng[simple[action]](req.user.id, payload);
  else throw bad('未知操作：' + action);
  res.json({ code: 0, data: { status: eng.status, view: eng.view } });
}));

router.get('/:id/danmaku', own, wrap(async (req, res) => {
  const status = req.query.status === 'pending' ? 'pending' : 'all';
  const rows = status === 'pending'
    ? db.prepare("SELECT d.*, p.nickname FROM danmaku d LEFT JOIN participants p ON p.id = d.participant_id WHERE d.match_id = ? AND d.status = 'pending' ORDER BY d.id").all(req.match.id)
    : db.prepare("SELECT d.*, p.nickname FROM danmaku d LEFT JOIN participants p ON p.id = d.participant_id WHERE d.match_id = ? ORDER BY d.id DESC LIMIT 500").all(req.match.id);
  res.json({ code: 0, data: rows });
}));

// ---------- 赛后导出 ----------
router.get('/:id/export', own, wrap(async (req, res) => {
  const m = req.match;
  const parts = db.prepare('SELECT p.*, t.name AS team_name, t.color FROM participants p LEFT JOIN teams t ON t.id = p.team_id WHERE p.match_id = ? ORDER BY p.rank, p.score DESC').all(m.id);
  const rounds = db.prepare(roundRow + ' WHERE r.match_id = ? ORDER BY r.seq').all(m.id);
  const answers = db.prepare(`SELECT a.*, p.nickname, p.team_name FROM answers a
      JOIN (SELECT x.*, t.name AS team_name FROM participants x LEFT JOIN teams t ON t.id = x.team_id WHERE x.match_id = ?) p ON p.id = a.participant_id
      WHERE a.round_id IN (SELECT id FROM match_rounds WHERE match_id = ?) ORDER BY a.round_id, a.id`).all(m.id, m.id);
  const byRound = new Map(); answers.forEach(a => { if (!byRound.has(a.round_id)) byRound.set(a.round_id, []); byRound.get(a.round_id).push(a); });

  const wb = XLSX.utils.book_new();
  const aoa = (name, rows, widths) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = widths.map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  aoa('成绩', [['名次', '昵称', '战队', '得分'], ...parts.map(p => [p.rank || '', p.nickname, p.team_name || '', p.score])], [8, 18, 14, 10]);
  const letter = i => 'ABCDEFGH'[i] || i;
  const choiceText = (a, r) => {
    const opts = P(r.options, []);
    return (P(a.choice, []) || []).map(i => (opts[i] ? letter(i) : i)).join('') || '—';
  };
  aoa('答题明细', [['题号', '题型', '昵称', '战队', '提交答案', '是否正确', '得分', '用时(毫秒)'],
    ...[...byRound.entries()].map(([rid, list]) => { const r = rounds.find(x => x.id === rid); return list.map(a => [r.seq + 1, TYPE_NAME[r.type], a.nickname, a.team_name || '', r.type === 'scenario' ? (a.text ? '含主观题' : choiceText(a, r)) : choiceText(a, r), a.correct ? '是' : '否', a.score, a.time_ms]); }).flat()],
  [8, 12, 18, 14, 18, 10, 8, 14]);
  aoa('题目统计', [['题号', '题型', '题干', '作答人数', '答对人数', '正确率', '各选项人数'],
    ...rounds.map(r => { const list = byRound.get(r.id) || []; const nOpt = P(r.options, []).length; const cnt = Array(nOpt).fill(0); list.forEach(a => (P(a.choice, []) || []).forEach(c => { if (cnt[c] != null) cnt[c]++; }));
      return [r.seq + 1, TYPE_NAME[r.type], r.stem, list.length, list.filter(a => a.correct).length, list.length ? Math.round(list.filter(a => a.correct).length / list.length * 100) + '%' : '—', cnt.map((c, i) => letter(i) + ':' + c).join(' ')]; })],
  [8, 12, 50, 12, 12, 10, 30]);
  const judged = db.prepare(`SELECT t.name AS team, a.text, a.round_id, (SELECT COUNT(*) FROM judge_scores s WHERE s.answer_id = a.id) AS judges,
      (SELECT AVG(s.score) FROM judge_scores s WHERE s.answer_id = a.id) AS avg FROM answers a JOIN teams t ON t.id = (SELECT p.team_id FROM participants p WHERE p.id = a.participant_id)
      WHERE a.text != '' AND a.round_id IN (SELECT id FROM match_rounds WHERE match_id = ?)`).all(m.id);
  aoa('主观题评分', [['战队', '题号', '提交内容', '评委数', '平均分'], ...judged.map(j => [j.team, (rounds.find(r => r.id === j.round_id) || {}).seq + 1 || '', j.text, j.judges, j.avg == null ? '' : Math.round(j.avg)])], [14, 8, 60, 8, 10]);
  const lotteries = db.prepare('SELECT * FROM lotteries WHERE match_id = ? ORDER BY id').all(m.id);
  if (lotteries.length) aoa('抽奖记录', [['奖项', '中奖同学'], ...lotteries.map(l => [l.prize, (P(l.winners, []) || []).map(w => w.nickname).join('、')])], [16, 50]);

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="match-' + m.id + '-result.xlsx"');
  audit(req.user.id, m.id, 'match.export', {});
  res.send(buf);
}));

module.exports = router;
