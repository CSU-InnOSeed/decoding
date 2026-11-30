import { api, qs } from './lib/api.js';
import { Sock, clock } from './lib/sock.js';
import { $, $$, el, esc, LETTERS, TYPE_NAME } from './lib/ui.js';
import { sound } from './lib/audio.js';

const screen = $('#screen'), view = $('#view'), dmkLayer = $('#dmk');
let code = (qs('c') || '').replace(/\D/g, ''), INFO = null, S = null, ST = null, B = null, clockNow = () => Date.now();
const lastFx = {};

function fit() { const s = Math.min(innerWidth / 1280, innerHeight / 720); screen.style.transform = 'scale(' + s + ')'; }
addEventListener('resize', fit); fit();
document.addEventListener('dblclick', () => { if (!document.fullscreenElement) document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => {}); });

const sock = new Sock().connect();
sock.on('state', s => { S = s; clockNow = clock(s.serverNow); render(); });
sock.on('stats', st => { ST = st; renderLive(); });
sock.on('scores', b => { B = b; renderBoards(); });
sock.on('danmaku', d => spawnDanmaku(d));
sock.on('fx', f => { if (!lastFx[f.type + (f.seq || '') + (f.nickname || '')]) { lastFx[f.type + (f.seq || '') + (f.nickname || '')] = 1; setTimeout(() => delete lastFx[f.type], 4000); fx(f); } });
sock.on('_disconnect', () => { const n = $('#sStatus'); if (n) n.textContent = '连接中断，正在重连…'; });

async function start() {
  if (!code) {
    view.innerHTML = '';
    const inp = el('input', { class: 'inp', style: { height: '64px', fontSize: '28px', width: '360px', textAlign: 'center', fontFamily: 'var(--mono)', letterSpacing: '.4em' }, maxlength: 6, placeholder: '房间码' });
    view.appendChild(el('div', { class: 'scrC sErr' }, el('div', { class: 'sKicker' }, 'CYBER ARENA 大屏'), el('div', { class: 'sSub mt8' }, '输入主持人提供的 6 位房间码'), el('div', { class: 'mt20', style: { display: 'flex', gap: '12px' } }, inp, el('button', { class: 'btn xl primary', onclick: () => { code = inp.value; start(); } }, '连接'))));
    inp.focus(); inp.onkeydown = e => { if (e.key === 'Enter') { code = inp.value; start(); } };
    return;
  }
  try {
    INFO = await api.get('/api/matches/join/' + code);
    document.title = '大屏 · ' + INFO.title;
    render();
    await sock.enter('screen:enter', { code });
  } catch (e) {
    view.innerHTML = '';
    view.appendChild(el('div', { class: 'scrC sErr' }, el('div', { class: 'sKicker' }, '无法连接到比赛'), el('div', { class: 'code' }, esc(code)), el('p', { class: 'sSub' }, e.message),
      el('button', { class: 'btn xl mt20', onclick: () => { code = ''; start(); } }, '重新输入房间码')));
  }
}
start();

// ---------- 画面 ----------
function render() {
  const s = S;
  const st = s ? s.status : 'lobby';
  const brand = el('div', { class: 'sBrand' }, 'Cyber', el('span', {}, 'Arena'), ' · ', INFO.title);
  const status = el('div', { class: 'sStatus', id: 'sStatus' }, sock.connected ? (st === 'lobby' ? '等待加入' : st === 'running' ? '比赛进行中' : st === 'paused' ? '暂停' : '比赛结束') : '连接中…');
  let page;
  const r = s && s.round;
  if (!s || st === 'lobby' || st === 'paused') page = waitPage(st === 'paused' ? '比赛暂停' : null);
  else if (st === 'finished') page = s.view === 'award' ? awardPage() : s.view === 'lottery' ? lotteryPage() : rankPage();
  else if (r && r.status === 'reveal' && ['reveal', 'question'].includes(s.view)) page = revealPage(s, r);
  else if (r && r.status === 'active' && s.view === 'question') page = questionPage(s, r);
  else if (st === 'running' || st === 'paused') page = waitPage(st === 'paused' ? '比赛暂停' : s.view === 'reveal' ? '准备下一题' : '比赛即将开始');
  view.innerHTML = '';
  view.append(brand, status, page.node);
  if (page.live) renderLive();
  renderBoards();
}

function waitPage(text) {
  const s = S || { playerCount: 0, teams: [], online: 0 };
  const node = el('div', { class: 'scrC sWait' },
    el('div', { class: 'sKicker' }, text || '网络安全知识竞技'),
    el('div', { class: 'sTitle' }, INFO.title),
    text ? el('div', { class: 'sSub' }, '请稍候') : el('div', { class: 'sSub' }, '扫码加入 · 自己组建战队 · 实时竞技'),
    text ? null : el('div', { class: 'qrWrap' }, INFO.qr ? el('div', { class: 'qr' }, el('img', { src: INFO.qr, alt: '二维码' })) : null,
      el('div', {}, el('div', { class: 'roomLbl' }, '房间码'), el('div', { class: 'roomCode' }, INFO.code), el('div', { class: 'joinUrl' }, INFO.joinUrl))),
    (s.teams || []).length ? el('div', { class: 'sTeams' }, s.teams.map(t => el('div', { class: 'sTeamChip', style: { '--c': t.color, borderColor: t.color } }, t.name, el('small', {}, t.members + ' 人')))) : null,
    text ? null : el('div', { class: 'sCount' }, '已加入 ', el('b', {}, s.playerCount || 0), ' 人 · 在线 ', el('b', {}, s.online || 0), ' 人 · 战队 ', el('b', {}, (s.teams || []).length), ' 个'));
  return { node };
}

function header(s, r, timerKey) {
  return el('div', { class: 'sHead' },
    el('div', { class: 'sRound' }, el('span', {}, '第 ' + (s.seq + 1) + ' 题 / ' + s.total), el('span', { class: 'tag ' + (r.type === 'buzzer' ? 'vi' : r.type === 'scenario' ? 'am' : 'cy') }, TYPE_NAME[r.type]), el('span', { class: 'muted' }, r.type === 'scenario' ? '每小问 ' + r.score + ' 分' : r.score + ' 分')),
    el('div', { class: 'sStats' }, '已作答 ', el('b', { id: 'sAnswered' }, r.answered), ' / ', s.playerCount),
    timerNode(timerKey, r));
}
function timerNode(kind, r) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '100'); svg.setAttribute('height', '100'); svg.setAttribute('viewBox', '0 0 100 100');
  const c1 = document.createElementNS('http://www.w3.org/2000/svg', 'circle'), c2 = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  [c1, c2].forEach(c => { c.setAttribute('cx', '50'); c.setAttribute('cy', '50'); c.setAttribute('r', '44'); c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '6'); });
  c1.setAttribute('stroke', 'rgba(255,255,255,.1)'); c2.setAttribute('stroke', 'var(--cyan)'); c2.setAttribute('stroke-dasharray', '276.5'); c2.setAttribute('stroke-linecap', 'round');
  svg.append(c1, c2);
  const n = el('div', { class: 'sTimer', dataset: { kind } }, svg, el('span', {}, ''));
  n._ring = c2; n._r = r;
  return n;
}

function questionPage(s, r) {
  const q = r.question;
  const node = el('div', { class: 'scrC' });
  node.appendChild(header(s, r, r.type === 'buzzer' ? 'buzzer' : 'round'));
  if (r.type === 'buzzer') {
    node.appendChild(el('div', { class: 'sStem' }, esc(q.stem)));
    const b = r.buzzer;
    const zone = el('div', { class: 'sBuzz ' + (!b || (!b.open && !b.winner) ? 'pre' : b.open ? 'open' : '') });
    if (!b || (!b.open && !b.winner)) zone.appendChild(el('div', {}, '抢答即将开始，请准备'));
    else if (b.open) zone.append(el('div', {}, '抢答中'), el('b', {}, Math.ceil(Math.max(0, b.closesAt - clockNow()) / 1000)));
    else zone.append(el('div', { class: 'sWinner' }, el('span', { class: 'tag' }, '抢到答题权'), el('span', { class: 'who' }, esc(b.winner.nickname), b.winner.team ? el('span', { class: 'muted', style: { fontSize: '20px', marginLeft: '10px' } }, esc(b.winner.team.name)) : null), el('span', { class: 'ms' }, (b.winMs / 1000).toFixed(3) + ' s')),
      el('div', { class: 'sSub' }, '作答中…'));
    node.appendChild(zone);
    if (b && b.winner && !b.open) node.appendChild(el('div', { style: { marginTop: '20px' } }, options(q, r, false)));
    return { node, live: true };
  }
  if (r.type === 'required') {
    node.appendChild(el('div', { class: 'sStem' }, esc(q.stem), q.multi ? el('span', { class: 'sMulti' }, '多选') : null));
    node.appendChild(el('div', { style: { flex: 1, minHeight: 0, overflow: 'hidden' } }, options(q, r, false)));
    return { node, live: true };
  }
  const grid = el('div', { class: 'sScen' });
  grid.appendChild(el('div', { class: 'sMat' }, el('h3', {}, '情景材料'), el('p', {}, esc(q.material || q.stem))));
  const right = el('div', { class: 'sRight' });
  (q.subQuestions || []).forEach((sq, i) => right.appendChild(el('div', { class: 'sSubQ' }, el('div', { class: 'sqT' }, el('span', { class: 'tag am' }, '小问 ' + (i + 1)), esc(sq.stem)))));
  const j = el('div', { class: 'sJudge' }, el('div', { class: 'sJT' }, el('span', {}, '作答进度'), el('span', { id: 'sSub' }, r.teamSubmitted + ' / ' + s.teams.length + ' 队已交主观题')), el('div', { class: 'sJBar' }, el('i', { id: 'sSubBar', style: { width: '0%' } })));
  right.appendChild(j);
  grid.appendChild(right);
  node.appendChild(grid);
  return { node, live: true };
}

/** 选项块（题目页：实时人数条；揭晓页：正确答案） */
function options(q, r, reveal) {
  const box = el('div', { class: 'sOpts' });
  q.options.forEach((text, i) => {
    const o = el('div', { class: 'sOpt' }, el('div', { class: 'bar', dataset: { i } }), el('div', { class: 'key' }, LETTERS[i]), el('div', { class: 'txt' }, esc(text)), el('div', { class: 'cnt' }, reveal ? '' : ''), reveal ? null : el('div', { class: 'pct' }));
    if (reveal && (r.reveal.answer || []).includes(i)) { o.classList.add('correct'); o.appendChild(el('div', { class: 'cnt', style: { color: 'var(--green)' } }, '✓')); }
    box.appendChild(o);
  });
  return box;
}

function revealPage(s, r) {
  const q = r.question, res = r.reveal || {};
  const node = el('div', { class: 'scrC' });
  node.appendChild(el('div', { class: 'sHead' }, el('div', { class: 'sRound' }, el('span', {}, '第 ' + (s.seq + 1) + ' 题 / ' + s.total), el('span', { class: 'tag gr' }, '揭晓'), el('span', { class: 'muted' }, TYPE_NAME[r.type])),
    el('div', { class: 'sStats' }, '作答 ', el('b', {}, r.answered), ' 人 · 答对 ', el('b', { style: { color: 'var(--green)' } }, res.correctCount || 0), ' 人')));
  if (r.type === 'buzzer') {
    node.appendChild(el('div', { class: 'sStem' }, esc(q.stem)));
    if (res.nobody || !r.buzzer || !r.buzzer.winner) node.appendChild(el('div', { class: 'sBuzz pre' }, el('div', {}, '无人抢答，本题作废')));
    else {
      const ok = res.winnerAnswer && res.winnerAnswer.correct;
      node.appendChild(el('div', { class: 'sWinner ' + (ok ? '' : 'bad') }, el('span', { class: 'tag' }, ok ? '抢答正确' : res.reason === 'timeout' ? '作答超时' : '抢答答错'), el('span', { class: 'who' }, esc(r.buzzer.winner.nickname)), r.buzzer.winner.team ? el('span', { class: 'muted' }, esc(r.buzzer.winner.team.name)) : null, el('span', { class: 'ms' }, (r.buzzer.winMs / 1000).toFixed(3) + ' s')));
    }
    node.appendChild(options(q, r, true));
  } else if (r.type === 'required') {
    node.appendChild(el('div', { class: 'sStem' }, esc(q.stem)));
    node.appendChild(options(q, r, true));
  } else {
    node.appendChild(el('div', { class: 'sStem', style: { fontSize: '28px', margin: '14px 0 12px' } }, esc(q.stem)));
    const grid = el('div', { class: 'sScen', style: { gridTemplateColumns: '1fr 1fr' } });
    const left = el('div', { class: 'sRight' });
    (q.subQuestions || []).forEach((sq, i) => left.appendChild(el('div', { class: 'sSubQ' }, el('div', { class: 'sqT' }, el('span', { class: 'tag am' }, '小问 ' + (i + 1)), esc(sq.stem)),
      el('div', { class: 'sqA' }, (sq.options || []).map((t, j) => el('div', {}, el('i', { class: ((res.subAnswers || [])[i] || []).includes(j) ? 'ok' : '' }, LETTERS[j]), esc(t)))))));
    const right = el('div', { class: 'sRight' });
    if (q.subjective) {
      const j = r.judge || { total: 0, scored: 0, done: false };
      const jb = el('div', { class: 'sJudge ' + (j.done ? 'done' : '') }, el('div', { class: 'sJT' }, el('span', {}, '主观题 · 评委打分'), el('span', {}, j.done ? '已结算' : j.scored + ' / ' + j.total + ' 队已评')),
        el('div', { class: 'sJBar' }, el('i', { style: { width: (j.total ? j.scored / j.total * 100 : 0) + '%' } })),
        el('div', { class: 'sJTeams' }, Object.keys(r.teamScores || {}).map(tid => { const t = s.teams.find(x => x.id === Number(tid)); return t ? el('span', { style: { '--c': t.color, borderColor: t.color, color: t.color } }, t.name + ' ' + r.teamScores[tid]) : null; })));
      right.appendChild(jb);
    }
    grid.append(left, right);
    node.appendChild(grid);
  }
  if (res.analysis) node.appendChild(el('div', { class: 'sAnalysis' }, esc(res.analysis)));
  return { node, live: true };
}

function rankPage() {
  const top = (B ? B.top : []).slice(0, 10), teams = B ? B.teams : [];
  const node = el('div', { class: 'scrC' }, el('h2', { class: 'aTitle' }, '最终排名', el('small', {}, '个人榜 · 战队榜（战队分 = 成员平均分）')));
  const g = el('div', { class: 'sRank' });
  g.appendChild(el('div', {}, top.map((p, i) => el('div', { class: 'rkRow ' + (i < 3 ? 'top' : ''), style: { animationDelay: (i * 60) + 'ms' } }, el('span', { class: 'rkNo' }, i + 1),
    el('span', { class: 'rkName' }, p.teamColor ? el('i', { class: 'dot', style: { '--c': p.teamColor } }) : null, esc(p.nickname)), el('span', { class: 'rkScore' }, p.score)))));
  const max = Math.max(1, ...teams.map(t => t.score));
  g.appendChild(el('div', {}, teams.map((t, i) => el('div', { class: 'tRow', style: { borderColor: t.color, animationDelay: (i * 60) + 'ms' } }, el('b', {}, esc(t.name)), el('div', { class: 'tb' }, el('i', { style: { width: (t.score / max * 100) + '%', background: t.color } })), el('span', { class: 'ts' }, t.score)))));
  node.appendChild(g);
  return { node };
}
function awardPage() {
  const top = (B ? B.top : []).slice(0, 3);
  const cols = ['#fbbf24', '#c8d0e0', '#fb923c'];
  const order = [1, 0, 2].filter(i => top[i]);
  return { node: el('div', { class: 'scrC sAward' }, el('div', { class: 'sKicker' }, '颁奖'), el('div', { class: 'sTitle', style: { fontSize: '64px' } }, INFO.title),
    el('div', { class: 'podium' }, order.map(i => el('div', { class: 'pod g' + (i + 1) + (i === 0 ? ' g1' : i === 1 ? ' g2' : ' g3'), style: { '--c': top[i].teamColor || cols[i] } }, el('div', { class: 'nm' }, esc(top[i].nickname)), el('div', { class: 'sub' }, top[i].teamName ? esc(top[i].teamName) + ' · ' : '', top[i].score, ' 分'), el('div', { class: 'base' }, i + 1)))),
    el('div', { class: 'sSub', style: { marginTop: '28px' } }, '恭喜以上同学！')) };
}
function lotteryPage() {
  const last = (S.lotteries || []).slice(-1)[0];
  return { node: el('div', { class: 'scrC sAward' }, el('div', { class: 'sKicker' }, '幸运抽奖'), last ? el('div', { class: 'sTitle', style: { fontSize: '56px' } }, esc(last.prize)) : el('div', { class: 'sSub' }, '等待主持人开奖'),
    last ? el('div', { class: 'lotGrid' }, last.winners.map((w, i) => el('div', { class: 'lotCard', style: { animationDelay: (i * 150) + 'ms', color: w.teamColor || '#fff', borderColor: w.teamColor || '#fbbf24' } }, esc(w.nickname), el('small', {}, esc(w.teamName || ''))))) : null) };
}

// ---------- 实时刷新 ----------
function renderLive() {
  const s = S; if (!s || !ST || !s.round || s.round.status !== 'active') return;
  const r = s.round, q = r.question;
  const a = $('#sAnswered'); if (a) a.textContent = r.answered;
  if (r.type === 'scenario') {
    const sub = $('#sSub'), bar = $('#sSubBar');
    if (sub) sub.textContent = r.teamSubmitted + ' / ' + s.teams.length + ' 队已交主观题';
    if (bar) bar.style.width = (s.teams.length ? r.teamSubmitted / s.teams.length * 100 : 0) + '%';
    return;
  }
  if (r.type === 'buzzer' && !(r.buzzer && r.buzzer.winner)) return;
  const cnt = (ST.counts || []).slice(0, q.options.length), tot = cnt.reduce((x, y) => x + y, 0);
  $$('.sOpt', view).forEach((o, i) => {
    const n = cnt[i] || 0, pct = tot ? Math.round(n / tot * 100) : 0;
    const b = $('.bar', o), c = $('.cnt', o), p = $('.pct', o);
    if (b) b.style.width = pct + '%';
    if (c && !r.reveal) c.textContent = n;
    if (p) p.textContent = pct + '%';
  });
}
function renderBoards() {
  if (S && S.status === 'finished' && ['ranking', 'award', 'lottery'].includes(S.view)) {
    const key = JSON.stringify(B);
    if (key !== renderBoards._k) { renderBoards._k = key; render(); }
  }
}

setInterval(() => {
  const s = S; if (!s || !s.round || s.round.status !== 'active') return;
  const r = s.round;
  const t = $('.sTimer', view); if (!t) return;
  let left = 0, total = 1;
  if (r.type === 'buzzer' && r.buzzer && r.buzzer.open) { left = r.buzzer.closesAt - clockNow(); total = r.buzzerWindow * 1000; }
  else if (r.type === 'buzzer' && r.buzzer && r.buzzer.winner) { left = r.buzzer.deadline - clockNow(); total = r.answerTime * 1000; }
  else if (r.type !== 'buzzer') { left = r.endsAt - clockNow(); total = r.timeLimit * 1000; }
  else return;
  const pct = Math.max(0, Math.min(1, left / total));
  t._ring.setAttribute('stroke-dashoffset', String(276.5 * (1 - pct)));
  t.classList.toggle('amber', r.type === 'buzzer');
  t.classList.toggle('low', left < 5000);
  const sec = Math.max(0, Math.ceil(left / 1000));
  const span = $('span:last-child', t); if (span && span.textContent !== String(sec)) { span.textContent = sec; if (sec <= 5 && sec > 0) sound.play('tick'); }
  const big = $('.sBuzz.open b'); if (big) big.textContent = sec;
}, 150);

// ---------- 弹幕与音效 ----------
const tracks = [18, 34, 50, 66, 82]; let track = 0;
function spawnDanmaku(d) {
  const n = el('div', { class: 'dmk', style: { top: tracks[(track++) % tracks.length] + '%', color: d.color || '#00e5ff' } }, (d.nickname ? d.nickname + '：' : '') + d.text);
  dmkLayer.appendChild(n);
  setTimeout(() => n.remove(), 11500);
}
function fx(f) {
  if (f.type === 'round:start') sound.play('round');
  else if (f.type === 'round:end') sound.play('ok');
  else if (f.type === 'buzzer:open') sound.play('buzz');
  else if (f.type === 'buzzer:result') sound.play('win');
  else if (f.type === 'lottery') sound.play('lottery');
}
