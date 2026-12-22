import { api, guard, qs, session } from './lib/api.js';
import { $, el, esc, fmtTime, statusTag, renderUser, toast } from './lib/ui.js';

const me = await guard(['student']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
renderUser(me);
$('#logout').onclick = () => { session.clear(); location.replace('login.html'); };

if (qs('activity') === 'quiz' || qs('c')) {
  $('#quiz').hidden = false;
  openQuiz();
} else {
  $('#activities').hidden = false;
  if (['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '3000') {
    $('#cardEntry').href = location.protocol + '//' + location.hostname + ':18080/';
  }
}

function openQuiz() {
  const codeInput = $('#code');
  codeInput.value = (qs('c') || '').replace(/\D/g, '').slice(0, 6);
  codeInput.oninput = () => { codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6); };
  codeInput.focus();

  function go(code) { location.href = 'play.html?c=' + code; }

  $('#joinForm').onsubmit = async e => {
    e.preventDefault();
    const code = codeInput.value.trim();
    if (code.length !== 6) return toast('请输入 6 位房间码', 'err');
    const btn = $('#joinBtn'); btn.disabled = true;
    try {
      const m = await api.get('/api/matches/find?code=' + encodeURIComponent(code));
      if (!m.canJoin) return toast(m.status === 'finished' ? '这场比赛已经结束了' : '这场比赛暂时不能加入', 'err');
      go(m.code);
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; }
  };

  async function loadActive() {
    const box = $('#activeList');
    try {
      const list = await api.get('/api/matches/active');
      box.innerHTML = '';
      if (!list.length) return box.appendChild(el('div', { class: 'empty' }, el('b', {}, '暂时没有进行中的比赛'), '等主持人开放房间后，用房间码加入即可'));
      list.forEach(m => box.appendChild(el('div', { class: 'matchRow' },
        statusTag(m.status),
        el('div', { class: 't' }, el('b', {}, m.title), el('span', {}, '房间码 ', el('b', { class: 'mono cy' }, m.code), ' · ', m.player_count, ' 人已加入 · ', m.team_count, ' 个战队')),
        el('button', { class: 'btn sm primary', onclick: () => go(m.code) }, m.status === 'lobby' ? '进入' : '中途加入'))));
    } catch (err) { box.appendChild(el('div', { class: 'empty' }, err.message)); }
  }

  async function loadHistory() {
    const box = $('#history');
    try {
      const rows = await api.get('/api/auth/history');
      box.innerHTML = '';
      if (!rows.length) return box.appendChild(el('tr', {}, el('td', { colspan: 5, class: 'center muted' }, '还没有参加过比赛')));
      rows.forEach(r => box.appendChild(el('tr', {},
        el('td', {}, esc(r.title)),
        el('td', { class: 'num' + (r.rank <= 3 ? ' warn' : '') }, r.rank ? r.rank + ' / ' + r.playerCount : '—'),
        el('td', { class: 'num cy' }, r.score),
        el('td', {}, r.team ? el('span', { class: 'flex', style: { gap: '6px' } }, el('i', { class: 'dot', style: { '--c': r.team.color } }), esc(r.team.name)) : el('span', { class: 'muted' }, '个人')),
        el('td', { class: 'muted small' }, fmtTime(r.finishedAt)))));
    } catch (err) { box.innerHTML = ''; box.appendChild(el('tr', {}, el('td', { colspan: 5, class: 'err' }, err.message))); }
  }

  loadActive(); loadHistory();
  setInterval(loadActive, 8000);
}
