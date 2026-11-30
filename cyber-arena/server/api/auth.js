'use strict';
const router = require('express').Router();
const { db, audit } = require('../db');
const A = require('../auth');
const { HttpError, bad, wrap, rateLimit, str } = require('../util');

// 登录：按“IP + 用户名”限流，防的是针对某个账号的暴力破解，所以每个账号单独计数
const authLimiter = rateLimit(60 * 1000, 20);
// 注册：按 IP 限流。活动现场同学们通常共用同一个出口 IP（校园网/教学楼），
// 300 人同时扫码注册是正常场景，所以额度必须是人数上限的 2 倍以上（同学填错重新注册也要有余量）；且只统计“成功注册”的次数
// （真正消耗服务器资源的是成功时的密码哈希），输错用户名后重试不会被额度挡住。
const REGISTER_PER_MINUTE = Math.max(10, Number(process.env.REGISTER_PER_MINUTE) || 600);
const registerLimiter = rateLimit(60 * 1000, REGISTER_PER_MINUTE);

// 同学自助注册
router.post('/register', wrap(async (req, res) => {
  const key = 'reg:' + req.ip;
  if (!registerLimiter(key, true)) throw new HttpError(429, '当前注册人数较多，请一分钟后再试');
  const { username, password, nickname, className } = req.body || {};
  const user = A.createUser({ username, password, nickname: nickname || username, role: 'student', className });
  registerLimiter(key);   // 创建成功才计入
  audit(user.id, null, 'auth.register', { username });
  res.json({ code: 0, data: { token: A.signToken(user), user: A.publicUser(user) } });
}));

// 学生、主持人、评委共用同一个登录接口，前端按 role 跳转
router.post('/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const key = 'login:' + req.ip + ':' + str(username, 40);
  if (!authLimiter(key)) throw new HttpError(429, '尝试次数过多，请一分钟后再试');
  // 用户名不区分大小写：同学注册时用的 LiHua，登录时输 lihua 也能进（否则看起来像“密码失效”）
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(str(username, 40));
  if (!user || !A.checkPassword(user, password)) throw new HttpError(401, '用户名或密码不正确');
  audit(user.id, null, 'auth.login', { role: user.role });
  res.json({ code: 0, data: { token: A.signToken(user), user: A.publicUser(user) } });
}));

router.get('/me', A.authRequired, (req, res) => res.json({ code: 0, data: A.publicUser(req.user) }));

router.post('/password', A.authRequired, wrap(async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!A.checkPassword(req.user, oldPassword)) throw bad('原密码不正确');
  if (!newPassword || String(newPassword).length < 6) throw bad('新密码至少 6 位');
  const salt = A.newSalt();
  db.prepare('UPDATE users SET pass_hash = ?, salt = ?, must_change_pw = 0 WHERE id = ?')
    .run(A.hashPassword(String(newPassword), salt), salt, req.user.id);
  audit(req.user.id, null, 'auth.changePassword', {});
  res.json({ code: 0, data: { ok: true } });
}));

// 同学个人历史成绩
router.get('/history', A.authRequired, wrap(async (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.title, m.code, m.finished_at, p.score, p.rank, p.team_id,
           (SELECT COUNT(*) FROM participants x WHERE x.match_id = m.id) AS player_count
    FROM participants p JOIN matches m ON m.id = p.match_id
    WHERE p.user_id = ? AND m.status = 'finished' ORDER BY m.finished_at DESC LIMIT 100`).all(req.user.id);
  const teamStmt = db.prepare('SELECT name, color FROM teams WHERE id = ?');
  res.json({ code: 0, data: rows.map(r => ({ id: r.id, title: r.title, code: r.code, finishedAt: r.finished_at, score: r.score, rank: r.rank, playerCount: r.player_count,
    team: r.team_id ? teamStmt.get(r.team_id) : null })) });
}));

module.exports = router;
