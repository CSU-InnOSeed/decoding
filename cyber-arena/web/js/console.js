import { api, guard, qs } from './lib/api.js';
import { Sock, clock } from './lib/sock.js';
import { $, el, esc, toast, topbar, statusTag, typeTag, confirmDlg, LETTERS, netBadge, TYPE_NAME, copy } from './lib/ui.js';

const me = await guard(['host', 'owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('admin.html');
const id = Number(qs('id'));
let M;
try { M = await api.get('/api/matches/' + id); } catch (e) { document.body.insertAdjacentHTML('afterbegin', '<div class="wrap"><div class="alert err">' + esc(e.message).html + ' <a href="admin.html">返回列表</a></div></div>'); throw e; }

let S = null, ST = null, clockNow = () => Date.now(), pending = [], keyword = '';
const dmks = [];
const net = netBadge();
$('#pageTitle').innerHTML = ''; $('#pageTitle').append('实时控制台 ', el('small', {}, M.title));
$('#codeBox').textContent = M.code;
$('#preview').src = 'screen.html?c=' + M.code;
$('#screenBtn').onclick = () => window.open('screen.html?c=' + M.code, '_blank');
$('#fullBtn').onclick = () => { const f = $('#preview'); if (f.requestFullscreen) f.requestFullscreen().catch(() => {}); };

const sock = new Sock().connect();
sock.on('_disconnect', net.show);
sock.on('_connect', net.hide);
sock.on('state', s => { S = s; clockNow = clock(s.serverNow); render(); });
sock.on('stats', st => { ST = st; renderLive(); });
sock.on('danmaku', d => pushDmk(d));
sock.on('danmaku:pending', () => loadPending());
sock.on('_enterError', e => { toast(e.message, 'err'); location.href = 'admin.html'; });
sock.enter('host:enter', { matchId: id }).catch(e => toast(e.message, 'err'));
loadPending();

async function act(action, payload) {
  try { await api.post('/api/matches/' + id + '/act', { action, payload: payload || {} }); }
  catch (e) { toast(e.message, 'err'); }
}
const btn = (label, cls, fn, extra) => el('button', Object.assign({ class: 'btn ' + cls, onclick: fn }, extra || {}), label);

// ---------- 控制 ----------
function render() {
  const s = S; if (!s) return;
  $('#statusBox').innerHTML = ''; $('#statusBox').appendChild(statusTag(s.status));
  const c = $('#ctrl'); c.innerHTML = ''; c.classList.add('ctl');
  const h = t => el('h3', {}, t);
  const row = (...b) => el('div', { class: 'row' }, b);
  // c.append(null) 会把 null 变成 "null" 这几个字显示出来，统一过滤掉
  const add = (...nodes) => c.append(...nodes.filter(n => n != null && n !== false));

  if (s.status === 'lobby') {
    const noTeam = s.participants.filter(p => !p.teamId).length;
    add(h('等待同学加入'),
      el('div', { class: 'q' }, el('b', {}, '房间码 ' + s.code), el('div', { class: 'muted', style: { wordBreak: 'break-all' } }, M.joinUrl || ''),
        el('div', { class: 'mt8' }, '已加入 ', el('b', { class: 'cy' }, s.playerCount), ' 人 · 在线 ', el('b', { class: 'cy' }, s.online), ' 人 · 战队 ', el('b', { class: 'cy' }, s.teams.length), ' 个')),
      s.settings.requireTeam && noTeam ? el('div', { class: 'alert warn' }, '还有 ' + noTeam + ' 位同学没有加入战队，开始前需要全部组队。') : null,
      /localhost|127\.0\.0\.1|\[::1\]/.test(M.joinUrl || '') ? el('div', { class: 'alert err' },
        '上面的加入链接是本机地址，手机扫了打不开。请用同一 Wi-Fi 下的局域网地址访问管理端（形如 http://192.168.x.x:' + (location.port || 80) + '），或设置 PUBLIC_URL。') : null,
      row(btn('复制加入链接', '', async () => (await copy(M.joinUrl || '')) ? toast('已复制', 'ok') : toast('复制失败', 'err'))),
      row(btn('开始比赛', 'primary lg', async () => {
        if (await confirmDlg('现在开始比赛？开始后同学不能再创建或调整战队。', '开始')) act('start');
      })));
    renderViewBar(); renderRounds(); renderLive(); return;   // 大厅阶段也要实时显示人数、战队与监控列表
  }

  if (s.status === 'finished') {
    add(h('比赛已结束'),
      el('div', { class: 'q' }, '共 ', s.playerCount, ' 人参赛 · 冠军 ', el('b', { class: 'cy' }, s.participants[0] ? s.participants[0].nickname : '—')),
      lotPanel(),
      row(btn('导出成绩与明细', 'primary', () => api.download('/api/matches/' + id + '/export').catch(e => toast(e.message, 'err')))));
    renderViewBar(); renderRounds(); renderLive(); return;
  }

  const r = s.round;
  const active = r && r.status === 'active';
  if (s.status === 'paused') c.append(el('div', { class: 'alert warn' }, '比赛处于暂停状态，同学端显示“请稍候”。'), row(btn('继续比赛', 'primary lg', () => act('resume'))));
  if (!active && !(r && r.status === 'reveal')) {
    // 后端只在不处于“未推送”状态时才下发 round；round 为空说明本题还没推过，待推的就是第 s.seq 题。
    // 原来固定用 s.seq + 1，导致开赛后第一题还没推就显示成“第 2 题”，只有一题时甚至直接显示“已推完”。
    const nextIdx = r ? s.seq + 1 : s.seq;
    const next = M.rounds[nextIdx];
    c.append(h('等待推题'));
    if (next) c.append(el('div', { class: 'q' }, el('b', {}, '第 ' + (nextIdx + 1) + ' 题 · ' + TYPE_NAME[next.type] + ' · ' + next.score + ' 分'), next.stem),
      row(btn('推送到大屏和同学端', 'primary lg', () => act('round:next'))));
    else c.append(el('div', { class: 'alert ok' }, '所有题目都已经推送完了。'), row(btn('结束比赛并生成排名', 'primary lg', () => confirmDlg('结束比赛？结束后将按当前得分生成最终排名。', '结束比赛').then(ok => ok && act('match:finish')))));
    c.append(row(btn('暂停比赛', '', () => act('pause'))));
  } else if (active) {
    const q = r.question;
    c.append(h('第 ' + (s.seq + 1) + ' 题 · ' + TYPE_NAME[r.type] + (r.type === 'scenario' ? '（每小问 ' + r.score + ' 分）' : ' · ' + r.score + ' 分')),
      el('div', { class: 'q' }, el('b', {}, esc(r.type === 'scenario' ? q.stem : q.stem))),
      el('div', { class: 'between' }, el('span', { class: 'muted small' }, '剩余时间'), el('span', { class: 'timer' }, '—')),
      el('div', { id: 'liveBox' }));
    if (r.type === 'buzzer') {
      const b = r.buzzer;
      if (!b || (!b.open && !b.winner)) c.append(el('div', { class: 'alert' }, '题目已展示。准备好后开启抢答，同学端在 ' + r.buzzerWindow + ' 秒内抢答。'), row(btn('开启抢答', 'primary lg', () => act('buzzer:open'))));
      else if (b.open) c.append(el('div', { class: 'alert warn' }, '抢答窗口进行中…'));
      else c.append(el('div', { class: 'alert ' + (b.winner ? 'ok' : 'warn') }, b.winner ? '抢到：' + esc(b.winner.nickname) + (b.winner.team ? '（' + esc(b.winner.team.name) + '）' : '') + ' · ' + (b.winMs / 1000).toFixed(3) + ' 秒' : '无人抢答'));
      c.append(row(btn('无人抢答 / 结束本题', '', () => act('round:end')), btn('作废本题', 'danger', () => confirmDlg('作废本题？本题不计分。', '作废').then(ok => ok && act('round:abort')))));
    } else c.append(row(btn('提前结束本题并揭晓', '', () => act('round:end')), btn('作废本题', 'danger', () => confirmDlg('作废本题？本题不计分。', '作废').then(ok => ok && act('round:abort')))));
  } else if (r.status === 'reveal') {
    const res = r.reveal || {};
    c.append(h('第 ' + (s.seq + 1) + ' 题 · 已揭晓'));
    if (r.type === 'buzzer') c.append(el('div', { class: 'q' }, res.nobody || !r.buzzer || !r.buzzer.winner ? '无人抢答' : (r.buzzer.winner.nickname + ' 抢答' + (res.winnerAnswer && res.winnerAnswer.correct ? '正确' : (res.reason === 'timeout' ? '超时' : '答错')))));
    else if (r.type === 'required') c.append(el('div', { class: 'q' }, '作答 ', r.answered, ' 人 · 答对 ', el('b', { class: 'ok' }, res.correctCount || 0), ' 人'));
    if (r.type === 'scenario') {
      const j = r.judge;
      if (j && !j.done) c.append(el('div', { class: 'alert warn' }, '评委打分中：', j.scored + ' / ' + j.total + ' 个战队已评完 · 评委在线 ' + s.judgesOnline + ' 人。全部评完后自动结算。'),
        row(btn('按现有评分提前结算', '', () => confirmDlg('还有战队未评完，提前结算后这些战队主观题按 0 分计。确定？', '结算').then(ok => ok && act('judging:finish')))));
      else if (j) c.append(el('div', { class: 'alert ok' }, '主观题已结算：', Object.keys(r.teamScores || {}).length + ' 个战队'));
      else c.append(el('div', { class: 'alert' }, '本题没有战队提交主观题。'));
    }
    const last = s.seq + 1 >= s.total;
    c.append(row(last ? btn('结束比赛并生成排名', 'primary lg', () => confirmDlg('这是最后一题。结束比赛并生成排名？', '结束比赛').then(ok => ok && act('match:finish'))) : btn('推送下一题', 'primary lg', () => act('round:next'))));
  }
  c.append(row(btn('结束比赛', 'danger', () => confirmDlg('确定现在结束比赛？未推送的题目将不再进行。', '结束比赛').then(ok => ok && act('match:finish')))));
  renderViewBar(); renderRounds(); renderLive();
}

function lotPanel() {
  const prize = el('input', { class: 'inp', maxlength: 30, placeholder: '奖项名称，如：幸运奖' });
  const count = el('input', { class: 'inp', type: 'number', min: 1, max: 50, value: 3 });
  return el('div', { class: 'mt14' }, el('div', { class: 'fld' }, el('label', {}, '抽奖（从全部参赛同学中随机抽取）')), el('div', { class: 'lotRow' }, prize, count, btn('开奖', 'amber', () => act('lottery', { prize: prize.value, count: Number(count.value) }))),
    S.lotteries.length ? el('div', { class: 'small muted' }, S.lotteries.map(l => el('div', { class: 'lotWin' }, l.prize + '：' + l.winners.map(w => w.nickname).join('、')))) : null);
}

// ---------- 实时统计 ----------
function renderLive() {
  const s = S; if (!s) return;
  const box = $('#statCards'); box.innerHTML = '';
  [['在线', s.online, 'cy'], ['已加入', s.playerCount, ''], ['本题已答', ST ? ST.answered : '—', ''], ['评委在线', s.judgesOnline, ''], ['待审弹幕', s.pendingDanmaku, s.pendingDanmaku ? 'no' : '']].forEach(([k, v, c]) => box.appendChild(el('div', { class: 'stat' }, el('div', { class: 'k' }, k), el('div', { class: 'v ' + c }, v))));
  const live = $('#liveBox');
  if (live && ST && s.round && s.round.status === 'active') {
    live.innerHTML = '';
    const r = s.round, q = r.question;
    if (r.type === 'scenario') {
      live.appendChild(el('div', { class: 'muted small' }, '已提交 ', el('b', { class: 'cy' }, r.answered), ' / ', s.playerCount, ' 人 · 主观题已交战队 ', el('b', { class: 'cy' }, r.teamSubmitted), ' / ', s.teams.length));
      (q.subQuestions || []).forEach((sq, i) => {
        const cnt = ST.subCount[i] || sq.options.map(() => 0), tot = cnt.reduce((a, b) => a + b, 0) || 1;
        live.appendChild(el('div', { class: 'muted small mt8' }, '小问 ' + (i + 1)));
        bars(sq.options, cnt, tot).forEach(b => live.appendChild(b));
      });
    } else {
      live.appendChild(el('div', { class: 'muted small' }, '已作答 ', el('b', { class: 'cy' }, r.answered), ' / ', s.playerCount, ' 人'));
      const cnt = ST.counts.slice(0, q.options.length), tot = cnt.reduce((a, b) => a + b, 0) || 1;
      bars(q.options, cnt, tot).forEach(b => live.appendChild(b));
    }
  }
  renderMon();
}
function bars(options, cnt, tot) {
  return options.map((o, i) => el('div', { class: 'bar' }, el('span', { class: 'mono' }, LETTERS[i]), el('div', { class: 't' }, el('i', { style: { width: (cnt[i] / tot * 100) + '%' } }), el('span', {}, esc(o))), el('span', { class: 'n' }, cnt[i] || 0)));
}

// ---------- 监控 ----------
function renderMon() {
  const s = S; if (!s) return;
  const r = s.round;
  const showAns = r && r.status === 'active';
  $('#monInfo').textContent = s.participants.length + ' 人';
  const box = $('#plist'); box.innerHTML = '';
  const list = s.participants.filter(p => !keyword || p.nickname.includes(keyword) || p.teamName.includes(keyword));
  if (!list.length) return box.appendChild(el('div', { class: 'empty' }, '还没有同学加入'));
  list.forEach((p, i) => box.appendChild(el('div', { class: 'pRow' + (p.online ? ' on' : '') },
    el('span', { class: 'no' }, i + 1), el('span', { class: 'nm' }, el('i', { class: 'on', title: p.online ? '在线' : '离线' }), esc(p.nickname)),
    el('span', { class: 'tm' }, p.teamColor ? el('i', { class: 'dot', style: { '--c': p.teamColor, width: '7px', height: '7px', marginRight: '4px' } }) : null, esc(p.teamName)),
    el('span', { class: 'sc' }, p.score), el('span', { class: 'ans ' + (showAns && p.answered ? 'yes' : ''), title: showAns ? (p.answered ? '本题已作答' : '本题未作答') : '' }, el('i')))));
}
$('#pSearch').oninput = e => { keyword = e.target.value.trim(); renderMon(); };

// ---------- 题目进度 ----------
function renderRounds() {
  const s = S; if (!s) return;
  // 已进行 = 已推过的题数：当前题还在等推送时就是前面推完的题数；已开赛且已推送则要算上本题
  const doneRounds = s.round ? (s.round.status === 'pending' ? s.seq : s.seq + 1) : 0;
  $('#progInfo').textContent = '已进行 ' + doneRounds + ' / ' + s.total + ' 题';
  const box = $('#rounds'); box.innerHTML = '';
  const hist = {}; (s.history || []).forEach(h => hist[h.seq] = h);
  M.rounds.forEach((r, i) => {
    const h = hist[i];
    const st = i === s.seq && s.round && s.round.status === 'active' ? el('span', { class: 'tag am' }, '进行中') : i === s.seq && s.round && s.round.status === 'reveal' ? el('span', { class: 'tag gr' }, '已揭晓') : h ? el('span', { class: 'tag vi' }, h.status === 'aborted' ? '已作废' : '已完成') : i < s.seq ? el('span', { class: 'tag' }, '已完成') : el('span', { class: 'tag' }, '未开始');
    box.appendChild(el('div', { class: 'rItem' + (i === s.seq && s.status !== 'lobby' ? ' cur' : '') }, el('span', { class: 'mono' }, i + 1), el('span', { class: 's', title: r.stem }, typeTag(r.type), ' ', esc(r.stem)), st));
  });
}

// ---------- 画面与工具 ----------
function renderViewBar() {
  const s = S; if (!s) return;
  const bar = $('#viewBar'); bar.innerHTML = '';
  const views = s.status === 'finished' ? [['ranking', '排行榜'], ['award', '颁奖'], ['lottery', '抽奖']] : s.status === 'lobby' ? [] : [['wait', '等待画面'], ['question', '题目'], ['reveal', '揭晓']];
  views.forEach(([v, t]) => bar.appendChild(btn(t, s.view === v ? 'on' : 'sm', () => act('view:set', { view: v }))));
  if (views.length && (s.status === 'running' || s.status === 'finished')) bar.appendChild(el('span', { class: 'sep' }));
  if (s.status !== 'lobby' && s.status !== 'finished') {
    const sel = el('select', { class: 'inp' }, el('option', { value: 'on' }, '弹幕：直接显示'), el('option', { value: 'review' }, '弹幕：先审后发'), el('option', { value: 'off' }, '弹幕：关闭'));
    sel.value = s.settings.danmakuMode;
    sel.onchange = () => act('danmaku:mode', { mode: sel.value });
    bar.appendChild(sel);
  }
}

// ---------- 弹幕 ----------
function dmkLine(d, pend) {
  return el('div', { class: 'd' }, el('b', { style: { '--c': d.color || '#00e5ff', color: d.color || '#00e5ff' } }, esc(d.nickname || '') + ':'), el('span', {}, esc(d.text || d.content)),
    pend ? [btn('通过', 'sm primary', () => moderate(d.id, true)), btn('拒绝', 'sm danger', () => moderate(d.id, false))] : null);
}
function pushDmk(d) { dmks.push(d); if (dmks.length > 60) dmks.shift(); renderDmk(); }
async function loadPending() {
  if (!['running', 'finished'].includes(S ? S.status : M.status)) return;
  try { pending = await api.get('/api/matches/' + id + '/danmaku?status=pending'); renderDmk(); } catch (e) { /* ignore */ }
}
async function moderate(did, ok) {
  try { await act('danmaku:moderate', { id: did, approve: ok }); pending = pending.filter(x => x.id !== did); renderDmk(); } catch (e) { toast(e.message, 'err'); }
}
function renderDmk() {
  const box = $('#dmkList'); if (!box) return;
  box.innerHTML = '';
  $('#dmkInfo').textContent = S && S.settings.danmakuMode !== 'on' ? (S.settings.danmakuMode === 'off' ? '已关闭' : '先审后发') : '实时';
  $('#pendingBtn').innerHTML = pending.length ? ' · ' + pending.length + ' 条待审' : '';
  pending.slice().reverse().forEach(d => box.appendChild(dmkLine(Object.assign({ color: '#fbbf24' }, d), true)));
  if (pending.length) box.appendChild(el('div', { class: 'muted', style: { fontSize: '11px', margin: '4px 0' } }, '—— 以上待审 / 以下已显示 ——'));
  dmks.slice().reverse().forEach(d => box.appendChild(dmkLine(d)));
  if (!pending.length && !dmks.length) box.appendChild(el('div', { class: 'empty', style: { padding: '16px' } }, '还没有弹幕'));
}

// ---------- 计时 ----------
setInterval(() => {
  const s = S; const t = $('.timer', $('#ctrl'));
  if (!s || !t || !s.round || s.round.status !== 'active') return;
  const r = s.round; let left = 0;
  if (r.buzzer && r.buzzer.open) left = r.buzzer.closesAt - clockNow();
  else if (r.buzzer && r.buzzer.winner) left = r.buzzer.deadline - clockNow();
  else left = r.endsAt - clockNow();
  t.textContent = Math.max(0, Math.ceil(left / 1000)) + ' s';
}, 200);
setInterval(loadPending, 15000);
