'use strict';
const { db, P } = require('../db');
const { bad, now, roomCode } = require('../util');

/**
 * 比赛引擎注册表：按需从数据库加载进行中的比赛，空闲后卸载。
 * 所有对某场比赛的操作都通过这里拿到同一个引擎实例，保证状态只有一份。
 */
class Manager {
  constructor(io) {
    this.io = io;
    this.engines = new Map();
  }
  load(id) {
    const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
    if (!row) throw bad('比赛不存在');
    const { MatchEngine } = require('./engine');
    require('./engine-rounds');
    const eng = new MatchEngine(this, row,
      // 题型存在题目表里，赛程表没有这一列，必须关联取出来，否则引擎无法区分三类题型
      db.prepare('SELECT r.*, q.type FROM match_rounds r JOIN questions q ON q.id = r.question_id WHERE r.match_id = ? ORDER BY r.seq').all(id),
      db.prepare('SELECT * FROM teams WHERE match_id = ? ORDER BY id').all(id),
      db.prepare('SELECT * FROM participants WHERE match_id = ? ORDER BY id').all(id));
    eng.lotteries = db.prepare('SELECT * FROM lotteries WHERE match_id = ? ORDER BY id').all(id).map(l => ({ id: l.id, prize: l.prize, winners: P(l.winners, []) }));
    this.engines.set(id, eng);
    return eng;
  }
  get(id) {
    id = Number(id);
    const cached = this.engines.get(id);
    if (cached) {
      // 防幽灵实例：数据库行被删除或替换后（SQLite 会复用行 ID），内存里的旧实例必须作废
      const row = db.prepare('SELECT created_at FROM matches WHERE id = ?').get(id);
      if (row && row.created_at === cached.createdAt) return cached;
      cached.clearTimers();
      this.engines.delete(id);
    }
    return this.load(id);
  }
  /** 丢弃缓存实例：数据库被接口直接改写（删除比赛、修改编排、开设房间）后必须调用 */
  drop(id, kick) {
    const eng = this.engines.get(Number(id));
    if (!eng) return false;
    eng.clearTimers();
    if (kick) ['play', 'host', 'screen', 'judge'].forEach(r => this.io.in(eng.room(r)).disconnectSockets(true));
    this.engines.delete(eng.id);
    return true;
  }
  create(hostId, title) {
    const info = db.prepare('INSERT INTO matches(code, title, host_id, status, settings, created_at) VALUES (?,?,?,?,?,?)')
      .run(roomCode() + now() % 1000, String(title).trim() || '未命名比赛', hostId, 'draft', '{}', now());
    return this.get(Number(info.lastInsertRowid));
  }
  /** 没有任何连接且不会自己变化的比赛可以从内存里卸载。 */
  idle(eng) {
    if (['running', 'paused'].includes(eng.status)) return;
    if (eng.hostSockets.size || eng.screenSockets.size || eng.judgeSockets.size) return;
    if ([...eng.parts.values()].some(p => p.sockets.size)) return;
    if (eng.timers.size) return;
    this.engines.delete(eng.id);
  }
  /** 服务重启后，进行中的题目无法续接：把该题作废、比赛置为暂停，由主持人决定何时继续。 */
  recover() {
    const rows = db.prepare("SELECT id FROM matches WHERE status IN ('running','paused')").all();
    for (const r of rows) {
      const eng = this.get(r.id);
      const cur = eng.current();
      if (cur && cur.status === 'active') { cur.status = 'aborted'; cur.endsAt = 0; eng.saveRound(cur); }
      eng.clearTimers();
      eng.status = 'paused'; eng.view = 'wait';
      eng.saveMatch(['status', 'view']);
    }
    return rows.length;
  }
}

module.exports = { Manager };
