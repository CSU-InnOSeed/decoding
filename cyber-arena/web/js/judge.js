import { api, guard, qs, session } from './lib/api.js';
import { Sock } from './lib/sock.js';
import { $, el, esc, toast, statusTag, netBadge, renderUser } from './lib/ui.js';

const me = await guard(['judge', 'owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
renderUser(me);
$('#logout').onclick = () => { session.clear(); location.replace('login.html'); };
const app = $('#app');
const net = netBadge();
const sock = new Sock().connect();
sock.on('_disconnect', net.show);
sock.on('_connect', net.hide);
sock.on('judge', render);
let cur = null;   // 当前绑定的比赛

if (qs('id')) {
  // 用链接直接打开某场比赛：先去后端取真实的比赛名称与状态（结束了的比赛也能看，便于赛后复核打分）
  const mid = Number(qs('id'));
  try { bind(await api.get('/api/matches/judge/' + mid)); }
  catch (e) { toast(e.message, 'err'); pick(); }
} else pick();

async function pick() {
  app.innerHTML = '';
  const h = el('h2', { class: 'page-title' }, '选择要评分的比赛');
  const box = el('div', { class: 'pick mt14' });
  app.append(h, el('p', { class: 'hint' }, '主持人推送情景挑战题并进入揭晓阶段后，各战队提交的主观题会出现在这里。所有在场评委都打完分后自动结算。'), box);
  try {
    const list = await api.get('/api/matches/judge/list');
    if (!list.length) box.appendChild(el('div', { class: 'card empty' }, el('b', {}, '当前没有进行中的比赛'), '请等待主持人开始比赛；此页面会自动刷新'));
    list.forEach(m => box.appendChild(el('div', { class: 'pickRow', onclick: () => bind(m) }, statusTag(m.status), el('b', {}, esc(m.title)), el('span', { class: 'muted small' }, '进行到第 ' + m.round_no + ' 题'), el('button', { class: 'btn primary sm' }, '进入打分'))));
  } catch (e) { toast(e.message, 'err'); }
  setTimeout(() => { if (!cur) pick(); }, 6000);
}

function bind(m) {
  cur = m;
  sock.enter('judge:enter', { matchId: m.id }).catch(e => { toast(e.message, 'err'); cur = null; pick(); });
  head();
}
function head() {
  let h = $('#jhead');
  if (!h) { h = el('div', { class: 'between mb10', id: 'jhead' }); app.innerHTML = ''; app.appendChild(el('div', { id: 'tasks' })); app.prepend(h); }
  h.innerHTML = '';
  h.append(el('h2', { class: 'page-title' }, esc(cur.title), ' ', el('small', {}, '主观题打分')), statusTag(cur.status),
    el('span', { class: 'muted small', id: 'judgesOnline' }), el('button', { class: 'btn sm', onclick: () => { sock.cmd('leave').catch(() => {}); cur = null; pick(); } }, '切换比赛'));
}

let lastKey = '';
function render(d) {
  if (!cur) return;
  head();
  $('#judgesOnline').textContent = '评委在线 ' + d.judgesOnline + ' 人';
  const box = $('#tasks');
  const key = JSON.stringify(d.tasks.map(t => [t.teamId, t.myScore, t.judgeCount, t.done]));
  if (key === lastKey) return;   // 没有变化就不重绘，避免打断输入
  lastKey = key;
  box.innerHTML = '';
  if (!d.tasks.length) {
    box.appendChild(el('div', { class: 'card empty' }, el('b', {}, '暂时没有待评分的主观题'), '等待主持人推送情景挑战题，同学提交后这里会自动出现'));
    return;
  }
  const allDone = d.tasks.every(t => t.myScore != null);
  box.prepend(el('div', { class: 'alert ' + (allDone ? 'ok' : 'warn') }, allDone ? '本题你已经全部评完，等待其他评委。' : '还有 ' + d.tasks.filter(t => t.myScore == null).length + ' 个战队未打分。分数提交后可以修改，以最后一次为准。'));
  if (d.tasks[0].stem) box.append(el('div', { class: 'card violet mb10' }, el('h3', {}, '题目'), el('p', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.7' } }, esc(d.tasks[0].stem)),
    d.tasks[0].rubric ? el('div', { class: 'rubric mt8' }, el('b', {}, '评分要点　'), esc(d.tasks[0].rubric)) : null));
  d.tasks.forEach(t => box.appendChild(task(t)));
}

function task(t) {
  const scored = t.myScore != null;
  const score = el('input', { class: 'inp', type: 'number', min: 0, max: t.full, value: scored ? t.myScore : '', placeholder: '0 – ' + t.full });
  const comment = el('input', { class: 'inp', maxlength: 300, placeholder: '评语（可选，300 字以内）' });
  const status = el('span', { class: 'avg' }, scored ? '我的评分 ' + t.myScore + ' 分' + (t.judgeCount ? ' · 已有 ' + t.judgeCount + ' 位评委打分，平均 ' + t.avg + ' 分' : '') : '未打分');
  const submit = el('button', { class: 'btn ' + (scored ? '' : 'primary'), onclick: async () => {
    const v = score.value;
    if (v === '' || Number(v) < 0 || Number(v) > t.full) return toast('请输入 0 到 ' + t.full + ' 之间的分数', 'err');
    submit.disabled = true; submit.textContent = '提交中…';
    try {
      await sock.cmd('judge:score', { teamId: t.teamId, score: Number(v), comment: comment.value });
      toast('已提交对「' + t.teamName + '」的评分', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    submit.disabled = t.done; submit.textContent = scored ? '更新评分' : '提交评分';
  } }, scored ? '更新评分' : '提交评分');
  submit.disabled = !!t.done;
  return el('div', { class: 'task ' + (t.done ? 'done' : '') + (scored ? ' done' : ''), style: { '--c': t.color } },
    el('h3', {}, el('i', { class: 'dot', style: { '--c': t.color } }), esc(t.teamName), el('span', { class: 'tag' }, '提交人 ' + esc(t.submittedBy)), t.done && t.teamScore != null ? el('span', { class: 'tag gr' }, '结算 ' + t.teamScore + ' 分') : el('span', { class: 'tag vi' }, '满分 ' + t.full)),
    el('div', { class: 'text' }, esc(t.text)),
    el('div', { class: 'scoreRow' }, score, comment, submit), status);
}
