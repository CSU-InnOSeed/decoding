'use strict';
const rules = require('./shared/tournament');
const BREAK = 30_000;
const REVIEW = { review16: '复核 16 强', awards: '复核奖项', published: '最终排名', signup: '报名中' };

// 用原有正式房间打比赛，赛程、复核和总榜只属于本届邀请赛。
module.exports = function tournament({
  db, accounts, occupants, inTeamRoom, personalBusy, queueOf, newCred, hex, safeEq, audit,
  createRoom, startRoom, abort, pause, resume, releasePractice, markLobby, flush,
}) {
  const reserved = id => !!db.cup && db.cup.phase !== 'published' && db.cup.entries.includes(id);
  const captain = (team, c) => !!c?.acct && team.members?.[0]?.uid === c.acct.uid;
  const members = t => t?.members?.length || 0;
  const active = cup => cup && ['groups', 'knockout'].includes(cup.phase);
  const round = cup => cup.rounds[cup.index];
  const name = id => db.cup.names?.[id] || db.teams[id]?.name || '';
  const allHere = room => room.teams.every(id => !seatIssue(db.teams[id]));
  const current = cup => round(cup)?.games || [];
  const pending = g => !g.room && !g.result && !g.flag;

  function seatIssue(t) {
    if (!t) return '队伍不存在';
    if (members(t) < 2 || members(t) > 3) return '每队需要 2–3 人';
    const [a,b] = occupants(t);
    if (!a || !b) return '请两位队员分别坐好 A、B 席';
    if (!a.acct || !b.acct || a.acct.uid === b.acct.uid) return 'A、B 席需要两个不同账号';
    if (![a,b].every(c => t.members.some(m => m.uid === c.acct.uid))) return '只能由本队登记成员上场';
    return '';
  }
  function problem(t) {
    return seatIssue(t) || (queueOf(t.id) || inTeamRoom(t) || personalBusy(t) ? '其他房间、匹配或候场中' : '');
  }
  function saved(action, extra = {}) {
    const cup = db.cup;
    cup.revision++;
    audit(action, { cup: cup.id, phase: cup.phase, round: cup.index, ...extra });
    markLobby();
    flush();
  }
  function register(t, c, m) {
    const cup = db.cup;
    if (!cup || cup.phase !== 'signup' || m.id !== cup.id) return '报名已关闭，请刷新大厅';
    if (!captain(t, c)) return '请由队长代表全队报名';
    if (m.t === 'cup.leave') {
      if (!reserved(t.id)) return '本队尚未报名';
      cup.entries = cup.entries.filter(id => id !== t.id);
    } else {
      if (!safeEq(String(m.code || '').trim().toUpperCase(), cup.code)) return '赛事邀请码无效，请向主持人核对';
      if (reserved(t.id)) return '本队已报名';
      if (cup.entries.length >= 32) return '报名已满 32 队';
      const err = problem(t);
      if (err) return err;
      cup.entries.push(t.id);
      t.selectedFormat = 'duo';
    }
    saved(m.t, { team: t.id });
  }

  function launch(cup, g, now) {
    const room = createRoom('formal', g.teams, { fmt: 'duo' });
    room.cup = { id: cup.id, round: cup.index, label: g.label, ko: !!round(cup).ko };
    g.room = room.id;
    g.flag = '';
    g.attempts.push(room.id);
    startRoom(room, now);
  }
  function launchReady(cup, now) {
    const ready = current(cup).filter(g => pending(g) && g.teams.every(id => !problem(db.teams[id])));
    for (const g of ready) launch(cup, g, now);
    if (ready.length) saved('cup.rooms', { rooms: ready.map(g => g.room) });
  }
  // 轮空队独立排队，不参与普通匹配，也不写入邀请赛的 games。
  const practiceQueue = new Set();
  function onBye(id) {
    const cup = db.cup;
    return cup?.direct && cup.phase === 'knockout' && cup.index === 0 && round(cup).slots?.includes(id);
  }
  function prunePractice() {
    for (const id of practiceQueue) {
      if (!onBye(id) || problem(db.teams[id])) {
        practiceQueue.delete(id);
        markLobby();
      }
    }
  }
  function practice(team, c, m) {
    const cup = db.cup;
    if (!onBye(team.id) || m.id !== cup.id) return '仅首轮轮空队伍可以练习';
    if (!captain(team,c)) return '请由队长操作';
    if (m.t === 'cup.cancelPractice') {
      practiceQueue.delete(team.id);
      markLobby();
      return;
    }
    if (cup.hold || cup.nextAt || db.settings.closed) return '已暂停或即将进入下一轮';
    if (round(cup).slots.filter(Boolean).length < 2) return '本轮没有其他轮空队伍';
    const issue = problem(team);
    if (issue) return issue;
    prunePractice();
    practiceQueue.add(team.id);
    markLobby();
    if (practiceQueue.size < 2) return;
    const ids = [...practiceQueue].slice(0,2);
    ids.forEach(id => practiceQueue.delete(id));
    const room = createRoom('training', ids, { fmt:'duo' });
    room.byePractice = cup.id;
    startRoom(room);
  }
  function next(cup, now) {
    if (cup.direct && cup.index === 0) {
      practiceQueue.clear();
      for (const room of Object.values(db.rooms)) {
        if (room.byePractice === cup.id) releasePractice(room);
      }
    }
    if (cup.phase === 'knockout') cup.rounds.push(rules.nextKnockout(current(cup),round(cup).slots));
    cup.index++;
    cup.nextAt = 0;
    saved('cup.round');
    launchReady(cup, now);
  }

  function check(cup) {
    if (!current(cup).every(g => g.result)) return;
    if (cup.phase === 'groups' && (cup.index === cup.groupCount - 1 || cup.repair)) {
      cup.phase = 'review16';
      cup.index = cup.groupCount - 1;
      delete cup.repair;
    } else if (cup.phase === 'knockout' && (round(cup).finals || (!cup.direct && cup.index === cup.groupCount + 3))) {
      cup.phase = 'awards';
      cup.ranks = cup.direct ? rules.directRanks(cup) : rules.finalRanks(cup);
    } else {
      practiceQueue.clear();
      cup.nextAt = Date.now() + BREAK;
    }
  }
  function settle(room) {
    const cup = db.cup;
    if (!active(cup) || room.cup.id !== cup.id) return;
    const g = current(cup).find(game => game.room === room.id);
    if (!g) return;
    g.room = '';
    if (room.status === 'aborted') g.flag = '已中止';
    else {
      const { win, hp, base } = room.state.final;
      if (room.cup.ko && win < 0) g.flag = '淘汰赛平局';
      else g.result = { win, hp, base, match: room.id };
    }
    check(cup);
    saved('cup.settle', { room: room.id, status: room.status, flag: g.flag });
  }

  function checkSeats(room) {
    if (!room?.cup || !['live','paused'].includes(room.status)) return;
    const here = allHere(room);
    if (!here && room.status === 'live') {
      room.graceUntil = Date.now() + 60000;
      pause(room, 'disconnect');
      markLobby();
    } else if (here && room.status === 'paused' && ['disconnect','restart'].includes(room.pausedBy) && !db.cup?.hold) {
      resume(room, 'reconnect');
      markLobby();
    }
  }

  function tick(now) {
    const cup = db.cup;
    if (!active(cup) || cup.hold) return;
    prunePractice();
    if (cup.nextAt) {
      if (now >= cup.nextAt) next(cup, now);
    } else launchReady(cup, now);
  }
  function hold(paused) {
    const cup = db.cup;
    if (!cup || ['published','signup'].includes(cup.phase) || cup.hold === paused) return;
    cup.hold = paused;
    if (paused) cup.left = Math.max(0, cup.nextAt - Date.now());
    else if (cup.nextAt) cup.nextAt = Date.now() + cup.left;
    for (const g of current(cup)) {
      const r = db.rooms[g.room];
      if (!r) continue;
      if (paused) {
        if (r.graceUntil) r.graceLeft = Math.max(0, r.graceUntil - Date.now());
        pause(r, 'cup');
      } else {
        if (r.graceLeft != null) {
          r.graceUntil = Date.now() + r.graceLeft;
          delete r.graceLeft;
        }
        if (r.pausedBy === 'cup') resume(r, 'cup');
        else checkSeats(r);
      }
    }
    saved(paused ? 'cup.hold' : 'cup.continue');
  }

  function admin(m) {
    const cup = db.cup;
    const ok = msg => ({ ok: true, msg });
    const fail = err => ({ err });
    if (m.t === 'admin.cupOpen') {
      if (!accounts) return fail('邀请赛需要接入答题系统账号，以核对参赛名单');
      if (cup || db.ko) return fail('请先归档邀请赛或处理已有淘汰赛对阵');
      if (db.settings.closed) return fail('请先开放选手入口');
      db.cup = { id: 'C' + hex(6), code: 'S-' + newCred(), entries: [], phase: 'signup', revision: 0,
        name: String(m.name || '').trim().slice(0,32) || '网络攻防卡牌邀请赛',
        rounds: [], index: 0, nextAt: 0, hold: false, created: Date.now() };
      saved(m.t);
      return ok('已开放报名，请将赛事邀请码发给各队队长');
    }
    if (!cup || cup.id !== m.id || m.revision !== cup.revision) return fail('赛事或名单有变化，请重新核对');
    if (m.t === 'admin.cupRemove') {
      if (cup.phase !== 'signup' || !reserved(m.team)) return fail('只能在开赛前移除已报名队伍');
      cup.entries = cup.entries.filter(id => id !== m.team);
      saved(m.t, { team: m.team });
      return ok('已移出本次报名名单，队伍仍保留');
    }
    if (m.t === 'admin.cupStart') {
      if (cup.phase !== 'signup') return fail('已经开赛，不能重复抽签');
      if (db.settings.closed || db.settings.locked) return fail('请先开放选手入口并解除锁分');
      const ids = cup.entries;
      const direct = m.format !== 'groups';
      if (ids.length < (direct ? 10 : 16) || ids.length > 32) return fail(direct?'单败淘汰赛需要 10–32 支队伍':'8 组取前二需要 16–32 支队伍');
      if (m.size !== ids.length) return fail('请确认参赛人数');
      const bad = ids.find(id => problem(db.teams[id]));
      if (bad) return fail(name(bad) + '：' + problem(db.teams[bad]));
      cup.names = Object.fromEntries(ids.map(id => [id, db.teams[id].name]));
      const schedule=direct ? rules.directDraw(ids) : rules.draw(ids);
      Object.assign(cup,schedule,{direct,phase:direct?'knockout':'groups',startedAt:Date.now()});
      delete cup.code;
      cup.groupCount=cup.direct?0:cup.rounds.length;
      saved(m.t,{lots:cup.lots,groups:cup.groups});
      launchReady(cup,Date.now());
      return ok('正式开赛，已随机抽签');
    }
    if (m.t === 'admin.cupArchive' || m.t === 'admin.cupStop') {
      const running = !['signup','published'].includes(cup.phase);
      if (running && (m.t !== 'admin.cupStop' || m.confirm !== '终止本届赛事')) return fail('请先完成赛事或确认终止');
      if (running) {
        cup.hold = true;
        for (const g of current(cup)) if (g.room) abort(db.rooms[g.room], '主持人终止本届赛事');
        cup.stoppedAt = Date.now();
      }
      if (cup.phase !== 'signup') (db.cupHistory ||= []).push(cup);
      db.cup = null;
      audit(m.t, { cup: cup.id });
      markLobby();
      flush();
      return ok(cup.phase === 'signup' ? '报名已取消' : '赛事已归档，数据保留在完整导出中');
    }
    if (m.t === 'admin.cupHold') {
      hold(!!m.paused);
      return ok(cup.hold ? '已暂停邀请赛' : '已恢复邀请赛');
    }
    if (cup.hold) return fail('请先恢复邀请赛');
    if (m.t === 'admin.cupConfirm') {
      if (cup.phase !== 'review16') return fail('小组赛尚未全部结算或已经确认');
      cup.phase = 'knockout';
      cup.rounds.push(rules.firstKnockout(rules.standings(cup)));
      cup.index++;
      saved(m.t);
      launchReady(cup, Date.now());
      return ok('16 强已确认，开始淘汰赛');
    }
    if (m.t === 'admin.cupPublish') {
      if (cup.phase !== 'awards') return fail('请先完成决赛和季军赛');
      cup.phase = 'published';
      cup.publishedAt = Date.now();
      saved(m.t);
      return ok('已公布邀请赛最终排行榜');
    }
    if (m.t === 'admin.cupNext') {
      if (!cup.nextAt || !active(cup)) return fail('本轮尚未全部结束');
      next(cup, Date.now());
      return ok('已提前开始下一轮');
    }
    if (!['admin.cupRetry','admin.cupAward'].includes(m.t) ||
        !['groups','knockout','review16','awards'].includes(cup.phase)) return fail('当前不能处理对局');
    const i = m.round;
    // 小组排名确认前可以回查之前的组内赛。重赛时只开启指定一场，不重打其他已结算场次。
    if (!Number.isInteger(i) || (i !== cup.index && !(cup.phase === 'review16' && i >= 0 && i < cup.groupCount))) return fail('该轮已锁定');
    const g = cup.rounds[i].games[m.index];
    if (!Number.isInteger(m.index) || !g || g.room) return fail('请先中止需要处理的房间');
    const note = typeof m.reason === 'string' ? m.reason.trim() : '';
    if (!note || [...note].length > 60) return fail('请填写处理原因，限 60 字');
    if (m.t === 'admin.cupRetry') {
      const bad = g.teams.find(id => problem(db.teams[id]));
      if (bad) return fail(name(bad) + '：' + problem(db.teams[bad]));
      const old = db.matches.find(x => x.id === g.attempts.at(-1));
      if (old) { old.void = true; old.note = '邀请赛重赛：' + note; }
      if (cup.phase === 'review16') cup.repair = true;
      cup.phase = cup.rounds[i].ko ? 'knockout' : 'groups';
      cup.index = i;
      cup.nextAt = 0;
      delete cup.ranks;
      g.result = null;
      launch(cup, g, Date.now());
    } else {
      if (g.result || ![0,1].includes(m.win)) return fail('只能判定未决的场次');
      g.result = { win: m.win, note };
      check(cup);
    }
    saved(m.t, { label: g.label, teams: g.teams, win: g.result?.win, reason: note });
    return ok('处理已记录');
  }

  function snapshot(role, team, c) {
    const cup = db.cup;
    if (!cup) return null;
    const admin = role === 'admin';
    const joined = team && cup.entries.includes(team.id);
    const overview = {
      id: cup.id, name: cup.name, phase: cup.phase, title: REVIEW[cup.phase] || round(cup)?.label,
      direct:!!cup.direct, count: cup.entries.length, index: cup.index, nextAt: cup.nextAt, hold: cup.hold,
    };
    if (admin) Object.assign(overview, { code: cup.code, revision: cup.revision });
    if (team && onBye(team.id)) overview.practice = {
      queued: practiceQueue.has(team.id),
      issue: round(cup).slots.filter(Boolean).length < 2 ? '本轮没有其他轮空队伍' :
        cup.hold ? '赛事暂停中' : cup.nextAt ? '即将进入下一轮' : problem(team),
    };
    if (team) Object.assign(overview, { joined, captain: captain(team,c), issue: cup.phase === 'signup' ? problem(team) : '' });
    if (cup.phase === 'signup') {
      if (admin) overview.roster = cup.entries.map(id => ({
        id, name: name(id), size: members(db.teams[id]), issue: problem(db.teams[id]),
      }));
      return overview;
    }
    const groups = cup.direct ? [] : rules.standings(cup);
    if (cup.direct) overview.rows=rules.directRows(cup);
    const showRank = cup.phase === 'published' || admin;
    return {
      ...overview, groups,
      rounds: cup.rounds.map(r => ({
        label: r.label, ko: !!r.ko,
        byes:(r.slots||[]).filter(Boolean).map(id=>({id,name:name(id)})),
        games: r.games.map(g => {
          const room = db.rooms[g.room];
          const issues = pending(g) && r === round(cup) ? g.teams.filter(id => problem(db.teams[id])).map(name) : [];
          return {
            label: g.label, teams: g.teams, names: g.teams.map(name), room: g.room,
            result: g.result && { win: g.result.win, hp: g.result.hp, base: g.result.base, judged: !!g.result.note,
              note: admin ? g.result.note : undefined },
            status: g.result ? '已结束' : g.flag || (room ? room.status === 'paused' ? (room.pausedBy === 'referee' ? '重连超时 · 待裁定' : '已暂停') : '进行中' :
              issues.length ? '等待 ' + issues.join('、') + ' 就绪' : '待开赛'),
            attempts: admin ? g.attempts : undefined,
          };
        }),
      })),
      preview: cup.phase === 'review16' ? rules.firstKnockout(groups).games.map(g => g.teams.map(name)) : undefined,
      ranks: showRank ? cup.ranks : undefined,
    };
  }
  function exportRows(details) {
    const cup = db.cup;
    const safe = s => /^[=+@-]/.test(s) ? "'" + s : s;
    const avg = (row,field) => (row[field] / row.played).toFixed(2);
    if (!details && cup?.direct) return [
      ['名次','队名','阶段','正式场次','胜','负','场均净胜血量','场均净胜基础分','签号'],
      ...(cup.phase==='published'?cup.ranks:[]).map(r=>[r.rank,safe(r.name),r.title,r.played,r.wins,r.losses,avg(r,'hp'),avg(r,'score'),r.lot]),
    ];
    if (!details) return [
      ['名次','队名','组别','组内名次','阶段','胜','平','负','场均积分','场均净胜血量','场均净胜基础分','签号'],
      ...(cup?.phase === 'published' ? cup.ranks : []).map(row => [
        row.rank, safe(row.name), row.group, row.place, row.title, row.wins, row.draws, row.losses,
        avg(row,'pts'), avg(row,'hp'), avg(row,'score'), row.lot,
      ]),
    ];
    return [
      ['阶段','场次','房间记录','蓝方','红方','胜者','蓝方剩余血量','红方剩余血量','蓝方基础分','红方基础分','判定原因'],
      ...(cup?.rounds || []).flatMap(r => r.games.map(g => [
        r.label, g.label, g.attempts.join(' / '), ...g.teams.map(id => safe(name(id))),
        g.result ? g.result.win < 0 ? '平局' : safe(name(g.teams[g.result.win])) : '待定',
        ...(g.result?.hp || ['','']), ...(g.result?.base || ['','']), safe(g.result?.note || ''),
      ])),
    ];
  }
  return { reserved, practice, register, allHere, checkSeats, settle, hold, admin, tick, snapshot, exportRows };
};
