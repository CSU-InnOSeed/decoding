'use strict';
const router = require('express').Router();
const { db, audit } = require('../db');
const A = require('../auth');
const { bad, wrap, str } = require('../util');

// 仅超管：管理主持人与评委账号
router.use(A.authRequired, A.roleRequired('owner'));

router.get('/', wrap(async (req, res) => {
  const role = req.query.role;
  const q = str(req.query.q, 40);
  let rows;
  if (role === 'student') {
    // 同学账号：带上参赛场次、累计得分、最近一次参赛时间，管理员一眼能看出“是不是真的在用”
    rows = db.prepare(`SELECT u.id, u.username, u.nickname, u.role, u.class_name, u.must_change_pw, u.created_at,
        (SELECT COUNT(*) FROM participants p WHERE p.user_id = u.id) AS match_count,
        (SELECT COALESCE(SUM(p.score), 0) FROM participants p JOIN matches m ON m.id = p.match_id
           WHERE p.user_id = u.id AND m.status = 'finished') AS total_score,
        (SELECT MAX(m.finished_at) FROM participants p JOIN matches m ON m.id = p.match_id
           WHERE p.user_id = u.id AND m.status = 'finished') AS last_played
      FROM users u WHERE u.role = 'student'
      ${q ? 'AND (u.username LIKE ? OR u.nickname LIKE ? OR u.class_name LIKE ?)' : ''}
      ORDER BY u.id DESC LIMIT 2000`).all(...(q ? ['%' + q + '%', '%' + q + '%', '%' + q + '%'] : []));
  } else if (role) {
    rows = db.prepare('SELECT id, username, nickname, role, class_name, must_change_pw, created_at FROM users WHERE role = ? ORDER BY id').all(role);
  } else {
    rows = db.prepare("SELECT id, username, nickname, role, class_name, must_change_pw, created_at FROM users WHERE role != 'student' ORDER BY id").all();
  }
  const students = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'student'").get().n;
  res.json({ code: 0, data: { list: rows.map(r => ({ ...r, mustChangePassword: !!r.must_change_pw })), studentCount: students } });
}));

router.get('/export', wrap(async (req, res) => {
  const XLSX = require('xlsx');
  const rows = db.prepare(`SELECT u.id, u.username, u.nickname, u.class_name, u.created_at,
      (SELECT COUNT(*) FROM participants p WHERE p.user_id = u.id) AS matches,
      (SELECT COALESCE(SUM(p.score), 0) FROM participants p JOIN matches m ON m.id = p.match_id WHERE p.user_id = u.id AND m.status = 'finished') AS total_score
    FROM users u WHERE u.role = 'student' ORDER BY u.id`).all();
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([['ID', '用户名', '昵称', '班级', '注册时间', '参赛场次', '累计得分'],
    ...rows.map(r => [r.id, r.username, r.nickname, r.class_name || '', new Date(r.created_at).toLocaleString('zh-CN'), r.matches, r.total_score])]);
  ws['!cols'] = [6, 18, 14, 16, 20, 10, 10].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, '学生账号');
  audit(req.user.id, null, 'user.export', { count: rows.length });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment;filename="students.xlsx"');
  res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}));

router.post('/', wrap(async (req, res) => {
  const { username, password, nickname, role } = req.body || {};
  if (!['host', 'judge'].includes(role)) throw bad('只能创建主持人或评委账号');
  const user = A.createUser({ username, password, nickname, role, mustChangePassword: false });
  audit(req.user.id, null, 'user.create', { username, role });
  res.json({ code: 0, data: { id: user.id, username: user.username, nickname: user.nickname, role: user.role } });
}));

router.delete('/:id', wrap(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw bad('账号不存在');
  if (u.id === req.user.id) throw bad('不能删除当前登录的账号');
  if (u.role === 'owner') throw bad('不能删除超级管理员');
  const hosting = db.prepare("SELECT COUNT(*) AS n FROM matches WHERE host_id = ? AND status IN ('lobby','running','paused')").get(u.id).n;
  if (hosting) throw bad('该主持人还有进行中的比赛，不能删除');
  if (u.role === 'student') {
    // 比赛还在进行时不许删，否则会把正在答题的人从场上抹掉
    const playing = db.prepare(`SELECT COUNT(*) AS n FROM participants p JOIN matches m ON m.id = p.match_id
      WHERE p.user_id = ? AND m.status IN ('lobby','running','paused')`).get(u.id).n;
    if (playing) throw bad('该同学正在参加进行中的比赛，结束后才能删除');
    // 参赛记录（含作答）一并删除，否则外键约束会拦住删除
    db.transaction(() => {
      db.prepare('DELETE FROM participants WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    })();
  } else {
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  }
  audit(req.user.id, null, 'user.delete', { username: u.username });
  res.json({ code: 0, data: { ok: true } });
}));

router.post('/:id/reset-password', wrap(async (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw bad('账号不存在');
  const pw = String((req.body || {}).newPassword || '');
  if (pw.length < 6) throw bad('新密码至少 6 位');
  const salt = A.newSalt();
  db.prepare('UPDATE users SET pass_hash = ?, salt = ?, must_change_pw = 1 WHERE id = ?').run(A.hashPassword(pw, salt), salt, u.id);
  audit(req.user.id, null, 'user.resetPassword', { username: u.username });
  res.json({ code: 0, data: { ok: true } });
}));

module.exports = router;
