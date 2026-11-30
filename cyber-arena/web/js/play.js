import { api, guard, qs } from './lib/api.js';
import { Sock, clock } from './lib/sock.js';
import { $, el, esc, toast, LETTERS, confirmDlg, TYPE_NAME } from './lib/ui.js';
import { sound } from './lib/audio.js';

const COLORS = ['#00e5ff', '#8b5cf6', '#22c55e', '#ff5c7a', '#fbbf24', '#fb923c', '#38bdf8', '#f472b6', '#a3e635', '#f97316', '#e879f9', '#34d399'];

const me = await guard(['student']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
const code = (qs('c') || '').replace(/\D/g, '');
if (!code) location.replace('index.html');

const stage = $('#stage');
let S = null;              // 最新状态快照
let board = null;          // 最新排行榜
let clockNow = () => Date.now();
let lastKey = '', lastLobbyKey = '';
let draft = { rid: 0, choice: [], sub: [], text: '' };   // 本题未提交的作答草稿
let submitting = false;
let pickColor = COLORS[0], createName = '';
const net = el('div', { id: 'net' }, '与服务器断开连接，正在重连…');
document.body.appendChild(net);

// ---------- 查找比赛 ----------
let matchId;
try { matchId = (await api.get('/api/matches/find?code=' + code)).id; }
catch (e) {
  // 输错房间码很常见：给出可读的提示并停在这里，不抛未捕获异常
  stage.innerHTML = '';
  stage.appendChild(el('div', { class: 'waiting' },
    el('h2', {}, '无法进入比赛'),
    el('p', {}, e.message === '没有找到这个房间码对应的比赛' ? '房间码 ' + code + ' 不存在，或者这场比赛已经结束。请向主持人确认大屏上的 6 位房间码。' : e.message),
    el('a', { class: 'btn primary', href: 'index.html' }, '重新输入房间码')));
  await new Promise(() => {});
}

// ---------- 实时通道 ----------
const sock = new Sock().connect();
sock.on('_disconnect', () => net.classList.add('show'));
sock.on('_connect', () => net.classList.remove('show'));
sock.on('state', s => { S = s; clockNow = clock(s.serverNow); render(); });
sock.on('scores', b => { board = b; renderSide(); });
sock.on('fx', onFx);
sock.on('danmaku', d => appendDanmaku(d));
sock.on('_enterError', e => { if (!S) showFatal(e.message); });

function showFatal(msg) {
  stage.innerHTML = '';
  stage.appendChild(el('div', { class: 'waiting' }, el('h2', {}, '无法进入比赛'), el('p', {}, msg), el('a', { class: 'btn primary', href: 'index.html' }, '返回首页')));
}
sock.enter('play:enter', { matchId }).catch(e => { if (!S) showFatal(e.message); });

// ---------- 音效与动画 ----------
let lastFx = {};
function onFx(f) {
  const id = f.type + (f.seq != null ? ':' + f.seq : '') + (f.nickname || '');
  if (lastFx[id]) return;   // 重连后可能重复收到同一个效果
  lastFx[id] = 1;
  setTimeout(() => delete lastFx[id], 5000);
  const mine = S && S.me;
  switch (f.type) {
    case 'round:start': sound.play('round'); window.scrollTo(0, 0); break;
    case 'round:end': { const a = mine && mine.answer; if (a) sound.play(a.score > 0 ? 'ok' : 'no'); break; }
    case 'buzzer:open': sound.play('buzz'); break;
    case 'buzzer:result': sound.play(mine && f.nickname === mine.nickname ? 'win' : 'alarm'); break;
    case 'lottery': sound.play('lottery'); break;
  }
}
$('#soundBtn').textContent = sound.muted ? '♪̸' : '♪';
$('#soundBtn').onclick = () => { const m = sound.toggle(); $('#soundBtn').textContent = m ? '♪̸' : '♪'; toast(m ? '音效已关闭' : '音效已开启'); };

$('#exitBtn').onclick = async () => {
  const lobby = S && S.status === 'lobby';
  if (!await confirmDlg(lobby ? '退出后你将离开这场比赛（同时退出战队），确定吗？' : '离开比赛页面？比赛仍在进行，你可以用房间码重新进入。', '退出')) return;
  try { await sock.cmd('leave'); } catch (e) { /* 忽略 */ }
  location.href = 'index.html';
};

// ---------- 计时器刷新 ----------
setInterval(() => {
  const bar = $('.timerBar i', stage), num = $('.timerNum', stage);
  if (!S || !S.round || S.round.status !== 'active') return;
  const r = S.round;
  let left = 0, total = 1;
  if (r.buzzer && r.buzzer.open) { left = r.buzzer.closesAt - clockNow(); total = r.buzzerWindow * 1000; }
  else if (r.buzzer && r.buzzer.winner) { if (!(S.me && r.buzzer.winner.pid === S.me.pid)) return; left = r.buzzer.deadline - clockNow(); total = r.answerTime * 1000; }
  else { left = r.endsAt - clockNow(); total = r.timeLimit * 1000; }
  const pct = Math.max(0, Math.min(100, left / total * 100));
  if (bar) { bar.style.width = pct + '%'; bar.classList.toggle('low', left < 5000); }
  if (num) { const s = Math.max(0, Math.ceil(left / 1000)); if (num.textContent !== String(s)) { num.textContent = s; if (s <= 5 && s > 0) sound.play('tick'); } }
}, 100);

// ---------- 渲染 ----------
function key(s) {
  const r = s.round, b = r && r.buzzer, m = s.me;
  return [s.status, s.view, s.seq, r && r.status, b && b.open, b && b.winner && b.winner.pid, m && m.teamId, m && m.team && m.team.isLeader, m && m.answer ? 1 : 0,
    m && m.teamLocked, r && r.judge && r.judge.scored, r && r.judge && r.judge.done, s.lotteries && s.lotteries.length, s.danmakuMode, s.view === 'wait' && s.status].join('|');
}

function render() {
  const s = S;
  $('#mTitle').textContent = s.title;
  $('#mStatus').innerHTML = '';
  $('#mStatus').appendChild(el('span', { class: 'tag ' + ({ lobby: 'cy', running: 'am', paused: 'vi', finished: 'gr' }[s.status] || '') },
    { lobby: '等待开始', running: '进行中', paused: '已暂停', finished: '已结束' }[s.status] || s.status));
  if (draft.rid !== (s.round ? s.round.id : 0)) draft = { rid: s.round ? s.round.id : 0, choice: [], sub: [], text: '' };
  renderSide();
  if (s.status === 'lobby') return renderLobby(s);
  const k = key(s);
  if (k === lastKey) return;
  lastKey = k;
  const r = s.round;
  if (s.status === 'finished') return renderFinished(s);
  if (s.status === 'paused') return renderWaiting(s, '比赛已暂停', '请稍候，主持人恢复比赛后会自动继续');
  if (!r || r.status !== 'active') {
    if (r && r.status === 'reveal') return renderReveal(s, r);
    return renderWaiting(s, '准备中', s.status === 'running' ? '等待主持人推送下一题' : '等待主持人开始比赛');
  }
  return renderActive(s, r);
}

function progress(s) {
  return el('div', { class: 'roundLbl' }, el('b', {}, s.seq + 1 + ' / ' + s.total), el('span', {}, '第 ' + (s.seq + 1) + ' 题'), s.seq > 0 ? el('span', { class: 'muted' }, '· 已完成 ' + s.seq + ' 题') : null);
}
function timerBar(withNum) {
  return el('div', { class: 'timerBar' }, el('i', {}), withNum ? el('span', { class: 'timerNum', style: { position: 'absolute', right: '18px', top: '14px', fontFamily: 'var(--mono)', fontWeight: '900', fontSize: '26px' } }) : null);
}

function renderWaiting(s, title, text) {
  stage.innerHTML = '';
  stage.appendChild(el('div', { class: 'waiting' }, el('div', { class: 'spin' }), el('h2', {}, title), el('p', {}, text),
    s.status !== 'lobby' && s.total ? el('p', { class: 'small' }, '进度：已进行 ' + s.seq + ' / ' + s.total + ' 题') : null));
}

// ---------- 大厅 ----------
function renderLobby(s) {
  if (lastKey !== 'lobby') {
    lastKey = 'lobby'; lastLobbyKey = '';
    stage.innerHTML = '';
    const create = el('form', { class: 'createRow', onsubmit: async e => { e.preventDefault(); await doCmd('team:create', { name: createName, color: pickColor }, '战队创建成功'); } },
      el('input', { class: 'inp', maxlength: 10, placeholder: '给战队起个名字（10 字以内）', value: createName, oninput: e => { createName = e.target.value; } }),
      el('button', { class: 'btn primary', type: 'submit' }, '创建战队'));
    const sw = el('div', { class: 'swatches' }, COLORS.map(c => el('span', { class: 'swatch' + (c === pickColor ? ' on' : ''), style: { '--c': c }, onclick: e => { pickColor = c; $$('.swatch', sw).forEach(x => x.classList.toggle('on', x === e.currentTarget)); } })));
    stage.append(
      el('div', { class: 'between' }, el('div', {}, el('div', { class: 'muted small', style: { letterSpacing: '.3em' } }, '房间码'), el('div', { class: 'codeBig' }, s.code)),
        el('div', { class: 'center' }, el('div', { class: 'muted small' }, '扫码或输入房间码加入'), el('div', { class: 'muted small mt8' }, '在线 ', el('b', { class: 'cy' }, s.online), ' / ', s.playerCount, ' 人'))),
      el('div', { class: 'lobbyStats' }, el('span', {}, el('b', {}, s.playerCount), '已加入'), el('span', {}, el('b', {}, s.online), '在线'), el('span', {}, el('b', {}, s.teams.length), '个战队')),
      s.settings.requireTeam ? el('div', { class: 'alert warn' }, '本场比赛要求所有人加入战队后才能开始，请创建或加入一个战队。') : null,
      el('div', { id: 'myTeamBox' }),
      el('div', { class: 'between mt14' }, el('h3', {}, '全部战队'), el('span', { class: 'muted small' }, '每队最多 ' + s.settings.maxTeamSize + ' 人' + (s.settings.maxTeams ? '，最多 ' + s.settings.maxTeams + ' 队' : ''))),
      el('div', { id: 'teamsBox', class: 'teamsGrid' }),
      el('div', { class: 'card ghost mt14' }, el('h3', { style: { marginBottom: '8px' } }, '还没有战队？自己建一个'), sw, create,
        el('p', { class: 'hint mt8' }, '把战队名告诉同学，他们点「加入」即可。比赛开始后不能再调整战队。')),
      el('p', { class: 'hint center mt14' }, '等待主持人开始比赛…'));
  }
  const lk = JSON.stringify([s.teams, s.playerCount, s.me.teamId, s.settings]);
  if (lk === lastLobbyKey) return;
  lastLobbyKey = lk;
  const myTeam = s.me.team;
  const myBox = $('#myTeamBox'); myBox.innerHTML = '';
  if (myTeam) {
    const t = s.teams.find(x => x.id === myTeam.id);
    myBox.appendChild(el('div', { class: 'myTeam slide', style: { '--c': myTeam.color } },
      el('h4', {}, el('i', { class: 'dot', style: { '--c': myTeam.color } }), esc(myTeam.name), myTeam.isLeader ? el('span', { class: 'tag am' }, '队长') : el('span', { class: 'tag' }, '队员'),
        el('span', { class: 'muted small', style: { marginLeft: 'auto' } }, t ? t.members.length : 1, ' / ', s.settings.maxTeamSize, ' 人')),
      el('div', { class: 'members' }, (t ? t.members : []).map(m => el('span', { class: 'member' }, el('i', { class: m.online ? 'on' : '' }), esc(m.nickname), m.userId === me.id ? el('em', { class: 'muted', style: { fontStyle: 'normal', fontSize: '11px' } }, '（我）') : null,
        myTeam.isLeader && m.userId !== me.id ? el('span', { class: 'x', title: '移出战队', onclick: () => doCmd('team:kick', { userId: m.userId }, '已移出 ' + m.nickname) }, '×') : null))),
      el('div', { class: 'flex mt8' },
        el('button', { class: 'btn sm', onclick: () => confirmDlg('退出当前战队？').then(ok => ok && doCmd('team:leave', {}, '已退出战队')) }, '退出战队'),
        myTeam.isLeader ? el('button', { class: 'btn sm danger', onclick: () => confirmDlg('解散战队？所有成员都会变为未组队。', '解散').then(ok => ok && doCmd('team:disband', {}, '战队已解散')) }, '解散战队') : null)));
  } else {
    myBox.appendChild(el('div', { class: 'alert' }, '你还没有加入战队。可以在下方创建一个，或者点击其他战队的「加入」。'));
  }
  const box = $('#teamsBox'); box.innerHTML = '';
  if (!s.teams.length) return box.appendChild(el('div', { class: 'empty' }, el('b', {}, '还没有人创建战队'), '成为第一个队长吧'));
  s.teams.forEach(t => {
    const full = t.members.length >= s.settings.maxTeamSize;
    box.appendChild(el('div', { class: 'teamCard slide', style: { '--c': t.color } },
      el('div', {}, el('b', {}, esc(t.name)), el('span', { class: 'cap' }, t.members.length, ' / ', s.settings.maxTeamSize, ' 人')),
      el('div', { class: 'members' }, t.members.map(m => el('span', { class: 'member' }, el('i', { class: m.online ? 'on' : '' }), esc(m.nickname)))),
      el('button', { class: 'btn sm' + (full ? '' : ' primary'), disabled: full || !!myTeam, onclick: () => doCmd('team:join', { teamId: t.id }, '已加入 ' + t.name) }, full ? '已满员' : '加入')));
  });
}

async function doCmd(action, payload, okMsg) {
  try { await sock.cmd(action, payload); if (okMsg) toast(okMsg, 'ok'); }
  catch (e) { toast(e.message, 'err'); }
}

// ---------- 选项组件 ----------
/** mode: pick 可点选 | reveal 揭晓 */
function optionList(q, { mode = 'pick', selected = [], onToggle, revealAnswer = null, small = false, prefix = '' } = {}) {
  const multi = q.multi;
  const wrap = el('div', { class: 'opts' });
  q.options.forEach((text, i) => {
    const sel = selected.includes(i), correct = revealAnswer && revealAnswer.includes(i);
    const node = el('div', { class: 'opt ' + (small ? 'sm ' : '') + (mode === 'pick' ? 'pick ' : 'static ') + (mode === 'pick' && sel ? 'sel ' : '') + (correct ? 'correct ' : '') + (mode === 'reveal' && sel && !correct ? 'wrong ' : '') },
      el('span', { class: 'k' }, LETTERS[i]), el('span', { class: 't' }, esc(text)));
    if (mode === 'pick') node.onclick = () => { onToggle(i); sound.play('select'); };
    if (mode === 'reveal' && sel && correct) node.appendChild(el('span', { class: 'm ok' }, '✓ 已选'));
    wrap.appendChild(node);
  });
  if (mode === 'pick') wrap.appendChild(el('p', { class: 'hint', style: { marginTop: '2px' } }, prefix, multi ? '多选题：可选择多个选项' : '单选题：选择一个选项'));
  return wrap;
}
const toggleIn = (arr, i, multi) => multi ? (arr.includes(i) ? arr.filter(x => x !== i) : [...arr, i].sort()) : [i];

// ---------- 进行中的题目 ----------
function renderActive(s, r) {
  stage.innerHTML = '';
  const q = r.question, mine = S.me;
  const head = [progress(s), el('span', {}, el('b', {}, TYPE_NAME[r.type]), r.type === 'scenario' ? '每小问 ' + r.score + ' 分' : r.score + ' 分')];
  const submitted = mine.answer;

  if (r.type === 'buzzer') {
    const b = r.buzzer;
    stage.appendChild(el('div', { class: 'roundLbl' }, head));
    const zone = el('div', { class: 'buzzZone' });
    stage.appendChild(timerBar(false));
    if (q.stem) zone.appendChild(el('p', { class: 'stem', style: { textAlign: 'left', width: '100%', margin: 0 } }, esc(q.stem)));
    if (!b || (!b.open && !b.winner)) {
      zone.append(el('button', { class: 'buzzBtn armed', disabled: true }, '等待抢答'), el('p', { class: 'muted' }, '主持人开启抢答后，最先按下按钮的人获得答题权'), el('p', { class: 'keyhint' }, '电脑端可按 ', el('kbd', {}, '空格'), ' 抢答'));
      stage.appendChild(zone);
    } else if (b.open) {
      const btn = el('button', { class: 'buzzBtn live', onclick: buzz }, '抢 答！');
      zone.append(el('div', { class: 'countBig timerNum' }), btn, el('p', { class: 'keyhint' }, '电脑端可按 ', el('kbd', {}, '空格'), ' 抢答'));
      stage.appendChild(zone);
      btn.id = 'buzzBtn';
    } else if (b.winner.pid === mine.pid) {
      stage.appendChild(el('div', { class: 'roundLbl' }, el('b', { class: 'cy' }, '⚡ 你抢到了！'), el('span', { class: 'timerNum', style: { fontFamily: 'var(--mono)', fontWeight: '900', fontSize: '20px' } })));
      stage.appendChild(timerBar(false));
      stage.appendChild(el('div', { class: 'stem' }, esc(q.stem)));
      const body = el('div', {});
      body.appendChild(optionList(q, { selected: draft.choice, onToggle: i => { if (submitting) return; draft.choice = toggleIn(draft.choice, i, q.multi); renderActive(s, r); } }));
      body.appendChild(el('div', { class: 'submitRow' }, el('button', { class: 'btn xl primary', disabled: submitting, onclick: () => submit(r) }, '提交答案')));
      stage.appendChild(body);
    } else {
      zone.append(el('div', { class: 'buzzWho' }, el('small', {}, '抢到答题权'), esc(b.winner.nickname), b.winner.team ? el('span', { class: 'muted', style: { fontSize: '13px', marginLeft: '8px' } }, esc(b.winner.team.name)) : null),
        el('div', { class: 'buzzMs' }, (b.winMs / 1000).toFixed(3) + ' s'), el('p', { class: 'muted' }, '本轮由 TA 作答，请等待结果'));
      stage.appendChild(zone);
    }
    return;
  }

  stage.appendChild(el('div', { class: 'roundLbl' }, head));
  stage.appendChild(timerBar(true));
  if (r.type === 'required') {
    stage.appendChild(el('div', { class: 'stem' }, esc(q.stem)));
    if (submitted) return stage.appendChild(submittedBox(submitted));
    stage.appendChild(optionList(q, { selected: draft.choice, onToggle: i => { if (submitting) return; draft.choice = toggleIn(draft.choice, i, q.multi); renderActive(s, r); } }));
    stage.appendChild(el('div', { class: 'submitRow' }, el('button', { class: 'btn xl primary', disabled: submitting || !draft.choice.length, onclick: () => submit(r) }, '提交答案'),
      el('span', { class: 'keyhint', style: { alignSelf: 'center' } }, '电脑端：字母键选择，', el('kbd', {}, 'Enter'), ' 提交')));
    return;
  }

  // 情景挑战题
  stage.appendChild(el('div', { class: 'material' }, el('h4', {}, '情景材料'), esc(q.material || q.stem)));
  if (submitted) { stage.appendChild(submittedBox(submitted, true)); return; }
  const wrap = el('div', {});
  (q.subQuestions || []).forEach((sq, i) => {
    const blk = el('div', { class: 'scenBlock' }, el('h4', {}, el('b', {}, '小问 ' + (i + 1)), r.score + ' 分'));
    blk.appendChild(optionList(Object.assign({ multi: sq.multi }, sq), { small: true, selected: draft.sub[i] || [], onToggle: j => { if (submitting) return; draft.sub[i] = toggleIn(draft.sub[i] || [], j, sq.multi); renderActive(s, r); } }));
    wrap.appendChild(blk);
  });
  if (q.subjective) {
    const sj = el('div', { class: 'scenBlock', style: { borderColor: 'rgba(139,92,246,.5)' } }, el('h4', {}, el('b', {}, '团队主观题'), '满分 ' + q.subjective.full + ' 分 · 评委打分'),
      el('p', { class: 'small', style: { color: '#c9d4ea', marginBottom: '8px', whiteSpace: 'pre-wrap' } }, esc(q.subjective.stem)));
    if (mine.teamLocked) sj.appendChild(el('div', { class: 'alert' }, '队友已经为本队提交了主观题，本题你只需完成上面的客观小问。'));
    else {
      const ta = el('textarea', { class: 'inp', maxlength: 2000, placeholder: mine.team ? '以战队为单位作答，写清楚你的分析、处置步骤和依据…' : '你还没有加入战队，主观题不会参与评分', value: draft.text,
        oninput: e => { draft.text = e.target.value; } });
      sj.appendChild(ta);
    }
    wrap.appendChild(sj);
  }
  wrap.appendChild(el('div', { class: 'submitRow' }, el('button', { class: 'btn xl primary', disabled: submitting, onclick: () => submit(r) }, '提交本题'),
    el('span', { class: 'keyhint', style: { alignSelf: 'center' } }, '所有小问一次性提交')));
  stage.appendChild(wrap);
}

function submittedBox(a, scenario) {
  const picks = (a.choice || []).map(i => LETTERS[i]).join('') || (a.sub || []).map(x => x.length ? x.map(i => LETTERS[i]).join('') : '—').join(' / ');
  return el('div', { class: 'submitted pop' }, el('b', {}, '已提交'), scenario ? '各小问作答：' + esc(picks) : '你的答案：' + esc(picks), a.text ? el('div', { class: 'small mt8' }, '已附主观题作答（' + a.text.length + ' 字）') : null, el('div', { class: 'mt8' }, '等待其他同学作答，本题结束后统一揭晓'));
}

async function buzz() {
  const btn = $('#buzzBtn'); if (btn) btn.disabled = true;
  try { const r = await sock.cmd('buzz'); sound.play('send'); toast('抢答成功，请作答！', 'ok'); }
  catch (e) { toast(e.message === '现在不能抢答' ? '手慢了，别人已抢到' : e.message, 'err'); }
}
async function submit(r) {
  if (submitting) return;
  const q = r.question;
  if (r.type !== 'scenario' && !draft.choice.length) return toast('请先选择答案', 'err');
  submitting = true;
  try {
    await sock.cmd('answer', r.type === 'scenario' ? { sub: draft.sub.map(x => x || []), text: draft.text } : { choice: draft.choice });
    sound.play('send');
  } catch (e) { toast(e.message, 'err'); submitting = false; }
  submitting = false;
}

// ---------- 揭晓 ----------
function renderReveal(s, r) {
  stage.innerHTML = '';
  const q = r.question, a = s.me.answer, res = r.reveal || {};
  const head = el('div', { class: 'roundLbl' }, progress(s), el('span', {}, el('b', {}, TYPE_NAME[r.type])), el('span', { class: 'tag gr' }, '已揭晓'));
  stage.appendChild(head);
  const delta = a ? a.score : 0;
  const big = (ok, text, sub) => el('div', { class: 'result' }, el('div', { class: 'big ' + (ok ? 'ok' : 'no') }, text),
    a ? el('div', { class: 'delta' + (delta < 0 ? ' neg' : '') }, (delta > 0 ? '+' : '') + delta + ' 分') : null, el('div', { class: 'sub' }, sub));

  if (r.type === 'buzzer') {
    if (!r.buzzer || !r.buzzer.winner || res.nobody) {
      stage.appendChild(el('div', { class: 'result' }, el('div', { class: 'big warn' }, '无人抢答'), el('div', { class: 'sub' }, '本题作废')));
    } else {
      const w = r.buzzer.winner, mineWin = w.pid === s.me.pid;
      stage.appendChild(el('div', { class: 'buzzWho', style: { textAlign: 'center', margin: '0 auto 10px', display: 'table' } }, el('small', {}, '抢答成功'), esc(w.nickname), el('span', { class: 'muted', style: { fontSize: '13px', marginLeft: '8px' } }, w.team ? esc(w.team.name) : ''), el('div', { class: 'buzzMs' }, (r.buzzer.winMs / 1000).toFixed(3) + ' s')));
      if (mineWin) stage.appendChild(big(res.winnerAnswer && res.winnerAnswer.correct, res.winnerAnswer && res.winnerAnswer.correct ? '抢答正确' : (res.reason === 'timeout' ? '作答超时' : '抢答答错'), res.winnerAnswer && res.winnerAnswer.correct ? '手快心细！' : ('答错扣除本题 ' + Math.round(s.settings.buzzerPenalty * 100) + '% 分值')));
      else stage.appendChild(el('div', { class: 'result' }, el('div', { class: 'big warn' }, '本题未获得答题权'), el('div', { class: 'sub' }, '下次手再快一点')));
    }
    if (q.stem) stage.appendChild(el('div', { class: 'stem' }, esc(q.stem)));
    stage.appendChild(optionList(q, { mode: 'reveal', selected: res.winnerAnswer ? res.winnerAnswer.choice : [], revealAnswer: res.answer || [] }));
  } else if (r.type === 'required') {
    stage.appendChild(el('div', { class: 'stem' }, esc(q.stem)));
    stage.appendChild(big(a && a.correct, a ? (a.correct ? '答对了' : '答错了') : '未作答', a ? (a.correct ? (s.settings.speedBonus ? '含速度加成' : '') + ' 本题 ' + r.score + ' 分' : '答错不扣分') : '本题没有提交答案'));
    stage.appendChild(optionList(q, { mode: 'reveal', selected: a ? a.choice : [], revealAnswer: res.answer || [] }));
    stage.appendChild(statsLine(res, q.options.length));
  } else {
    stage.appendChild(el('div', { class: 'material' }, el('h4', {}, '情景材料'), esc(q.material || q.stem)));
    (q.subQuestions || []).forEach((sq, i) => {
      stage.appendChild(el('div', { class: 'scenBlock' }, el('h4', {}, el('b', {}, '小问 ' + (i + 1)), r.score + ' 分'),
        optionList(Object.assign({ multi: sq.multi }, sq), { mode: 'reveal', small: true, selected: a && a.sub && a.sub[i] ? a.sub[i] : [], revealAnswer: (res.subAnswers || [])[i] || [] })));
    });
    if (q.subjective) {
      const j = r.judge || { total: 0, scored: 0, done: false };
      const myTeamScore = s.me.teamId && r.teamScores ? r.teamScores[s.me.teamId] : null;
      stage.appendChild(el('div', { class: 'judgeBox ' + (j.done ? 'done' : '') },
        el('b', {}, '主观题评分：'), j.done ? el('span', { class: 'ok' }, '已结算') : el('span', { class: 'warn' }, '评委打分中（' + j.scored + ' / ' + j.total + ' 个战队已评完）'),
        j.done && myTeamScore != null ? el('div', { class: 'mt8' }, '本队主观题得分 ', el('b', { class: 'cy', style: { fontFamily: 'var(--mono)', fontSize: '20px' } }, '+' + myTeamScore), ' 分（已计入每位队员）') : null,
        a && a.text ? el('div', { class: 'small muted mt8', style: { whiteSpace: 'pre-wrap' } }, '本队提交：', esc(a.text)) : null));
    }
    stage.appendChild(big(a && a.score > 0, a ? (a.score > 0 ? '客观小问答对 ' : '客观小问') + (a.score > 0 ? Math.round(a.score / r.score) + ' 个' : '全错') : '未作答', a ? '客观部分 ' + (a.score > 0 ? '+' : '') + a.score + ' 分' : '本题没有提交答案'));
  }
  if (res.analysis) stage.appendChild(el('div', { class: 'analysis' }, el('b', {}, '解析　'), esc(res.analysis)));
  stage.appendChild(el('p', { class: 'hint center mt14' }, '等待主持人推送下一题…'));
}
function statsLine(res, n) {
  const total = (res.counts || []).slice(0, n).reduce((s, x) => s + x, 0) || 1;
  return el('div', { class: 'mt14' }, el('div', { class: 'muted small mb10' }, '全班作答分布 · 答对 ', el('b', { class: 'ok' }, res.correctCount || 0), ' 人'), el('div', { class: 'flex gap6', style: { flexWrap: 'wrap' } },
    (res.counts || []).slice(0, n).map((c, i) => el('span', { class: 'tag' }, LETTERS[i] + ' ' + Math.round(c / total * 100) + '%'))));
}

// ---------- 结束 ----------
function renderFinished(s) {
  stage.innerHTML = '';
  const myTeam = s.me.teamId && board ? board.teams.find(t => t.id === s.me.teamId) : null;
  const head = el('div', { class: 'roundLbl' }, el('span', { class: 'tag gr' }, '比赛结束'), el('span', { class: 'muted' }, s.title));
  stage.appendChild(head);
  if (s.view === 'award') {
    stage.appendChild(el('div', { class: 'finalRank' }, el('div', { class: 'lbl' }, '颁奖 · 个人前三'), podium(board ? board.top : [])));
  } else if (s.view === 'lottery' && s.lotteries && s.lotteries.length) {
    const last = s.lotteries[s.lotteries.length - 1];
    const iWon = last.winners.some(w => w.pid === s.me.pid);
    stage.appendChild(el('div', { class: 'finalRank' }, el('div', { class: 'lbl' }, '幸运抽奖 · ' + esc(last.prize)), iWon ? el('div', { class: 'big ok', style: { fontSize: '48px', fontWeight: '900', marginTop: '10px' } }, '🎉 恭喜你中奖了！') : null,
      el('div', { class: 'lotGrid' }, last.winners.map(w => el('div', { class: 'lotCard pop', style: { '--c': w.teamColor } }, esc(w.nickname), w.teamName ? el('small', {}, esc(w.teamName)) : null)))));
  } else {
    stage.appendChild(el('div', { class: 'finalRank' },
      el('div', { class: 'rank' }, s.me.rankAtFinish || s.me.rank || '—'), el('div', { class: 'lbl' }, '我的最终名次 / 共 ' + s.playerCount + ' 人'),
      el('div', { class: 'delta', style: { fontSize: '34px', fontFamily: 'var(--mono)', fontWeight: '900', color: 'var(--cyan)', margin: '8px 0' } }, s.me.score + ' 分'),
      myTeam ? el('div', { class: 'muted' }, '所在战队 ', el('b', { style: { color: myTeam.color } }, esc(myTeam.name)), ' · 战队均分 ', el('b', { class: 'mono' }, myTeam.score)) : null,
      el('div', { class: 'podium' }, podium(board ? board.top : [])),
      el('p', { class: 'hint mt14' }, '完整榜单见右侧，成绩可在「历史成绩」中随时回看。')));
  }
}
function podium(top) {
  const order = [1, 0, 2].filter(i => top[i]);
  return el('div', { class: 'podium' }, order.map(i => { const p = top[i]; return el('div', { class: 'pod p' + (i + 1) + (i === 0 ? ' p1' : i === 1 ? ' p2' : ' p3'), style: { '--c': p.teamColor || ['#fbbf24', '#c0c8d8', '#fb923c'][i] } },
    el('div', { class: 'nm' }, esc(p.nickname)), el('div', { class: 'base' }, i + 1), el('div', { class: 'mono small muted mt8' }, p.score)); }));
}

// ---------- 侧栏 ----------
function renderSide() {
  const s = S; if (!s) return;
  const m = board ? board.me : { score: s.me.score, rank: s.me.rank };
  const meCard = $('#meCard'); meCard.innerHTML = '';
  meCard.append(el('div', { class: 'avatar' }, esc((s.me.nickname || '?').slice(0, 1))),
    el('div', { class: 'n' }, el('b', {}, esc(s.me.nickname)), el('span', { class: s.me.team ? '' : 'muted' }, s.me.team ? el('span', { class: 'flex', style: { gap: '5px', display: 'inline-flex' } }, el('i', { class: 'dot', style: { '--c': s.me.team.color } }), esc(s.me.team.name)) : '未组队')),
    el('div', { class: 'sc' }, el('b', {}, m.score), el('span', {}, '第 ' + (m.rank || '—') + ' 名')));
  const top = $('#topList'); top.innerHTML = '';
  const rows = (board ? board.top : []).slice(0, 10);
  if (!rows.length) top.appendChild(el('div', { class: 'empty' }, '暂无数据'));
  rows.forEach((p, i) => top.appendChild(el('div', { class: 'rkRow ' + (p.pid === s.me.pid ? 'me ' : '') + (i < 3 ? 'top' : '') }, el('span', { class: 'no' }, i + 1),
    el('span', { class: 'nm' }, p.teamId ? el('i', { class: 'dot', style: { '--c': p.teamColor || '#fff' } }) : null, el('span', {}, esc(p.nickname))), el('span', { class: 'sc' }, p.score))));
  const tl = $('#teamList'); tl.innerHTML = '';
  const teams = board ? board.teams : [];
  if (!teams.length) tl.appendChild(el('div', { class: 'empty' }, '还没有战队'));
  teams.forEach((t, i) => tl.appendChild(el('div', { class: 'tRow' }, el('span', { class: 'no' }, i + 1), el('span', { class: 'nm' }, el('i', { class: 'dot', style: { '--c': t.color } }), el('span', {}, esc(t.name))), el('span', { class: 'sc' }, t.score))));
  const dc = $('#dmkCard'); dc.innerHTML = '';
  dc.appendChild(el('h3', {}, '弹幕', s.danmakuMode === 'review' ? el('small', {}, '先审后发') : s.danmakuMode === 'off' ? el('small', {}, '主持人已关闭') : null));
  if (s.danmakuMode !== 'off' && ['running', 'finished'].includes(s.status)) {
    const inp = el('input', { class: 'inp', maxlength: 30, placeholder: '发条弹幕加油（30 字以内）' });
    const send = async () => { const v = inp.value.trim(); if (!v) return; try { await sock.cmd('danmaku', { content: v }); inp.value = ''; if (s.danmakuMode === 'review') toast('已发送，等待主持人审核', 'ok'); } catch (e) { toast(e.message, 'err'); } };
    dc.appendChild(el('div', { class: 'dmkRow' }, inp, el('button', { class: 'btn sm', onclick: send }, '发送')));
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); send(); } };
  }
  dc.appendChild(el('div', { class: 'dmkList', id: 'dmkList' }));
  dmkBuffer.forEach(d => $('#dmkList').appendChild(dmkLine(d)));
}
const dmkBuffer = [];
function dmkLine(d) { return el('div', {}, el('b', { style: { '--c': d.color, color: d.color } }, esc(d.nickname) + ':'), esc(d.text)); }
function appendDanmaku(d) {
  dmkBuffer.push(d); if (dmkBuffer.length > 30) dmkBuffer.shift();
  const list = $('#dmkList'); if (list) { list.appendChild(dmkLine(d)); while (list.children.length > 30) list.firstChild.remove(); list.scrollTop = list.scrollHeight; }
}

// ---------- 电脑端键盘 ----------
document.addEventListener('keydown', e => {
  if (!S || /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName)) return;
  const r = S.round;
  if (!r || r.status !== 'active') return;
  const k = e.key;
  if (r.type === 'buzzer' && k === ' ') { e.preventDefault(); if (r.buzzer && r.buzzer.open && $('#buzzBtn')) buzz(); return; }
  if (r.type === 'buzzer' && !(r.buzzer && r.buzzer.winner && r.buzzer.winner.pid === S.me.pid)) return;
  if (r.type !== 'scenario') {
    const i = LETTERS.indexOf(k.toUpperCase());
    if (i >= 0 && i < r.question.options.length) { e.preventDefault(); if (!submitting && !S.me.answer) { draft.choice = toggleIn(draft.choice, i, r.question.multi); renderActive(S, r); sound.play('select'); } return; }
  }
  if (k === 'Enter') { e.preventDefault(); if (!submitting && !S.me.answer && (r.type === 'scenario' || draft.choice.length)) submit(r); }
});
