'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, process.env.DB_FILE || 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

/** 签名令牌用的密钥：首次启动生成并落盘，重启后已登录的用户不掉线。 */
function loadSecret() {
  const f = path.join(DATA_DIR, 'secret.key');
  try {
    return fs.readFileSync(f, 'utf8').trim();
  } catch (e) {
    const s = require('crypto').randomBytes(32).toString('hex');
    fs.writeFileSync(f, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = process.env.SECRET || loadSecret();

// 每个元素是一段幂等迁移脚本，按顺序执行一次。
const MIGRATIONS = [
  `
  CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL, salt TEXT NOT NULL,
    role TEXT NOT NULL, nickname TEXT NOT NULL, class_name TEXT DEFAULT '', must_change_pw INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, sort INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS questions(
    id INTEGER PRIMARY KEY, type TEXT NOT NULL, category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    stem TEXT NOT NULL, options TEXT, answer TEXT, analysis TEXT DEFAULT '', material TEXT DEFAULT '',
    sub_questions TEXT, subjective TEXT, score INTEGER DEFAULT 100, time_limit INTEGER DEFAULT 20,
    buzzer_window INTEGER DEFAULT 10, answer_time INTEGER DEFAULT 15, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS matches(
    id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL, host_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'draft', settings TEXT NOT NULL DEFAULT '{}', current_seq INTEGER DEFAULT -1,
    view TEXT DEFAULT 'wait', created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
  CREATE TABLE IF NOT EXISTS match_rounds(
    id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    question_id INTEGER NOT NULL REFERENCES questions(id), score INTEGER NOT NULL, time_limit INTEGER NOT NULL,
    buzzer_window INTEGER NOT NULL, answer_time INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    started_at INTEGER, ends_at INTEGER, result TEXT, UNIQUE(match_id, seq));
  CREATE TABLE IF NOT EXISTS teams(
    id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE, name TEXT NOT NULL,
    color TEXT NOT NULL, leader_id INTEGER, created_at INTEGER NOT NULL, UNIQUE(match_id, name));
  CREATE TABLE IF NOT EXISTS participants(
    id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id), nickname TEXT NOT NULL, team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
    score INTEGER DEFAULT 0, rank INTEGER, score_at INTEGER, joined_at INTEGER NOT NULL, UNIQUE(match_id, user_id));
  CREATE TABLE IF NOT EXISTS answers(
    id INTEGER PRIMARY KEY, round_id INTEGER NOT NULL REFERENCES match_rounds(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE, choice INTEGER, sub TEXT, text TEXT DEFAULT '',
    correct INTEGER DEFAULT 0, score INTEGER DEFAULT 0, time_ms INTEGER, created_at INTEGER NOT NULL,
    UNIQUE(round_id, participant_id));
  CREATE INDEX IF NOT EXISTS idx_answers_participant ON answers(participant_id);
  CREATE TABLE IF NOT EXISTS judge_scores(
    id INTEGER PRIMARY KEY, answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
    judge_id INTEGER NOT NULL REFERENCES users(id), score INTEGER NOT NULL, comment TEXT DEFAULT '',
    created_at INTEGER NOT NULL, UNIQUE(answer_id, judge_id));
  CREATE TABLE IF NOT EXISTS danmaku(
    id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    participant_id INTEGER, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'approved', created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS lotteries(
    id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    prize TEXT NOT NULL, winners TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit_logs(
    id INTEGER PRIMARY KEY, user_id INTEGER, match_id INTEGER, action TEXT NOT NULL, detail TEXT DEFAULT '', created_at INTEGER NOT NULL);
  `
];

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations(v INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(db.prepare('SELECT v FROM _migrations').all().map(r => r.v));
  MIGRATIONS.forEach((sql, i) => {
    if (applied.has(i)) return;
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations(v, applied_at) VALUES (?, ?)').run(i, Date.now());
    })();
  });
}
migrate();

const J = v => JSON.stringify(v);
const P = (v, fallback = null) => {
  if (v == null || v === '') return fallback;
  try { return JSON.parse(v); } catch (e) { return fallback; }
};

const getSetting = (key, fallback = null) => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
};
const setSetting = (key, value) =>
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, J(value));

function audit(userId, matchId, action, detail) {
  db.prepare('INSERT INTO audit_logs(user_id, match_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId || null, matchId || null, action, J(detail || {}), Date.now());
}

module.exports = { db, DATA_DIR, SECRET, J, P, getSetting, setSetting, audit };
