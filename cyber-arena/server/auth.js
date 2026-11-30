'use strict';
const { db, SECRET } = require('./db');
const { crypto, now, HttpError, bad } = require('./util');

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sign = data => crypto.createHmac('sha256', SECRET).update(data).digest('base64url');

const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;
/** 学生之外的场景一律按服务端时间为准，令牌里带签发时间。 */
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const newSalt = () => crypto.randomBytes(16).toString('hex');

function signToken(user) {
  const payload = { uid: user.id, role: user.role, iat: now(), exp: now() + TOKEN_TTL_MS };
  const body = b64(payload);
  return body + '.' + sign(body);
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = sign(body);
  const a = Buffer.from(mac || ''), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < now()) return null;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid);
    return user && user.role === payload.role ? user : null;
  } catch (e) {
    return null;
  }
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

function authRequired(req, res, next) {
  const user = verifyToken(bearer(req));
  if (!user) return next(new HttpError(401, '登录已失效，请重新登录'));
  req.user = user;
  next();
}

function roleRequired(...roles) {
  return (req, res, next) => (!req.user ? next(new HttpError(401, '请先登录')) : roles.includes(req.user.role) ? next() : next(new HttpError(403, '没有权限执行此操作')));
}

function publicUser(u) {
  return { id: u.id, username: u.username, nickname: u.nickname, role: u.role, className: u.class_name, mustChangePassword: !!u.must_change_pw };
}

function createUser({ username, password, nickname, role, className, mustChangePassword }) {
  username = String(username || '').trim();
  nickname = String(nickname || '').trim();
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) throw bad('用户名需为 3–20 位字母、数字或下划线');
  if (!password || String(password).length < 6) throw bad('密码至少 6 位');
  if (!nickname || nickname.length > 12) throw bad('昵称需为 1–12 个字符');
  if (!['owner', 'host', 'judge', 'student'].includes(role)) throw bad('账号类型不合法');
  if (String(password) !== String(password).trim()) throw bad('密码的首尾不能有空格，请去掉后再试');
  // 用户名按“不分大小写”查重：否则 LiHua 和 LIHUA 会变成两个看起来一样的账号，之后登录必错
  if (db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username)) throw bad('该用户名已被注册（不区分大小写）');
  const salt = newSalt();
  const info = db.prepare(
    'INSERT INTO users(username, pass_hash, salt, role, nickname, class_name, must_change_pw, created_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(username, hashPassword(String(password), salt), salt, role, nickname, String(className || '').slice(0, 30), mustChangePassword ? 1 : 0, now());
  return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
}

function checkPassword(user, password) {
  const hash = hashPassword(String(password || ''), user.salt);
  const a = Buffer.from(hash), b = Buffer.from(user.pass_hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 首次启动时创建超管，密码取环境变量，否则用默认值并在界面提示修改。 */
function ensureOwner() {
  if (db.prepare("SELECT id FROM users WHERE role = 'owner'").get()) return;
  createUser({
    username: process.env.ADMIN_USER || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin123456',
    nickname: '管理员', role: 'owner', mustChangePassword: !process.env.ADMIN_PASSWORD
  });
  console.log('[init] 已创建初始管理员账号：' + (process.env.ADMIN_USER || 'admin') + '（请登录后尽快修改密码）');
}

module.exports = { signToken, verifyToken, bearer, authRequired, roleRequired, publicUser, createUser, checkPassword, ensureOwner, hashPassword, newSalt };
