'use strict'
const { db } = require('../db');
const { verifyToken } = require('../auth');
const { bad, HttpError } = require('../util');

/**
 * 实时通道。同学的所有操作走 socket（低延迟、带在线状态）；
 * 主持人和评委的控制操作走 REST，这里只负责让他们的界面收到实时更新。
 */
function initSocket(io, mgr) {
  io.use((socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (token) {
      const user = verifyToken(token);
      if (user) socket.data.user = user;
    }
    next();
  });

  const step = socket => {
    const done = (msg, cb) => {
      const reply = typeof cb === 'function' ? cb : () => {};
      try { reply(handle(socket, msg || {})); }
      catch (e) { reply({ ok: false, message: e.message || '操作失败' }); }
    };
    socket.on('cmd', done);
    socket.on('disconnect', () => { if (socket.data.eng) socket.data.eng.detach(socket); });
  };
  io.on('connection', step);

  const need = (socket, ...roles) => {
    const u = socket.data.user;
    if (!u) throw new HttpError(401, '请先登录');
    if (roles.length && !roles.includes(u.role)) throw new HttpError(403, '当前账号不能进入这里');
    return u;
  };
  /** 切换当前绑定的比赛，先从上一场里摘掉。 */
  const bind = (socket, eng) => {
    if (socket.data.eng && socket.data.eng !== eng) socket.data.eng.detach(socket);
    socket.data.eng = eng;
    return eng;
  };
  const cur = socket => {
    const eng = socket.data.eng;
    if (!eng) throw bad('你还没有进入任何比赛');
    return eng;
  };

  function handle(socket, { action, payload = {} }) {
    const u = socket.data.user;
    switch (action) {
      case 'ping':
        return { ok: true, serverNow: Date.now() };
      case 'leave': {
        // 在大厅里主动退出 = 真正离开这场比赛（移出战队、删除参赛记录）；开赛后只断开连接，成绩保留
        const eng = socket.data.eng;
        if (eng) {
          if (socket.data.role === 'play' && u && eng.status === 'lobby') eng.leave(u.id);
          else if (socket.data.role === 'play') { const p = eng.parts.get(u && u.id); if (p) p.sockets.delete(socket.id); }
          eng.detach(socket); socket.data.eng = null;
        }
        return { ok: true };
      }
      case 'play:enter': {
        need(socket, 'student');
        const eng = bind(socket, mgr.get(payload.matchId));
        if (!eng.parts.has(u.id)) eng.join(u);
        socket.data.role = 'play';
        eng.attach('play', socket, u.id);
        const p = eng.parts.get(u.id);
        socket.emit('state', eng.stateFor(p));
        socket.emit('scores', Object.assign({ me: { score: p.score, rank: eng.rankOf(p) } }, eng.scoreBoard()));
        eng.pushPresence();
        eng.pushHost();
        return { ok: true };
      }
      case 'host:enter': {
        need(socket, 'host', 'owner');
        const eng = bind(socket, mgr.get(payload.matchId));
        if (u.role !== 'owner' && eng.hostId !== u.id) throw new HttpError(403, '这不是你主持的比赛');
        socket.data.role = 'host';
        eng.attach('host', socket);
        socket.emit('state', eng.hostState());
        socket.emit('ranks', eng.ranked().map(p => ({ pid: p.id, nickname: p.nickname, score: p.score, teamId: p.teamId })));
        return { ok: true };
      }
      case 'judge:enter': {
        need(socket, 'judge', 'owner');
        const eng = bind(socket, mgr.get(payload.matchId));
        socket.data.role = 'judge';
        eng.attach('judge', socket, u.id);
        eng.pushJudge();
        return { ok: true };
      }
      case 'screen:enter': {
        const row = db.prepare('SELECT id FROM matches WHERE code = ?').get(String(payload.code || ''));
        if (!row) throw bad('房间码不存在');
        const eng = bind(socket, mgr.get(row.id));
        socket.data.role = 'screen';
        eng.attach('screen', socket);
        socket.emit('state', eng.publicState());
        socket.emit('scores', eng.scoreBoard());
        return { ok: true };
      }
      case 'team:create': return { ok: true, id: cur(socket).createTeam(u.id, payload) };
      case 'team:join': cur(socket).joinTeam(u.id, payload.teamId); return { ok: true };
      case 'team:leave': cur(socket).leaveTeam(u.id); return { ok: true };
      case 'team:kick': cur(socket).kickMember(u.id, payload.userId); return { ok: true };
      case 'team:disband': cur(socket).disbandTeam(u.id); return { ok: true };
      case 'buzz': return cur(socket).buzz(u.id);
      case 'answer': return cur(socket).answer(u.id, payload);
      case 'danmaku': cur(socket).addDanmaku(u.id, payload.content); return { ok: true };
      case 'judge:score': need(socket, 'judge', 'owner'); cur(socket).judgeScore(u.id, payload); return { ok: true };
      default: throw bad('未知操作：' + action);
    }
  }
}

module.exports = { initSocket };
