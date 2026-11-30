import { api, guard } from './lib/api.js';
import { $, el, esc, fmtTime, statusTag, topbar, toast, modal, confirmDlg } from './lib/ui.js';

const me = await guard(['host', 'owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('admin.html');
if (me.mustChangePassword) $('#pwAlert').classList.remove('hidden');

let list = [];
function renderStats() {
  const n = s => list.filter(m => m.status === s).length;
  const box = $('#stats'); box.innerHTML = '';
  [['全部比赛', list.length, ''], ['草稿', n('draft'), ''], ['等待加入', n('lobby'), 'cy'], ['进行中', n('running') + n('paused'), 'am'], ['已结束', n('finished'), 'gr']].forEach(([k, v, c]) =>
    box.appendChild(el('div', { class: 'stat' }, el('div', { class: 'k' }, k), el('div', { class: 'v ' + c }, v))));
}

function render() {
  renderStats();
  const box = $('#list'); box.innerHTML = '';
  if (!list.length) { $('#emptyBox').appendChild(el('div', { class: 'empty' }, el('b', {}, '还没有比赛'), '点击右上角「新建比赛」开始：先编排题目，再开设房间让同学扫码加入')); return; }
  list.forEach(m => {
    const ops = el('div', { class: 'flex gap6', style: { justifyContent: 'flex-end' } });
    if (m.status === 'draft') ops.appendChild(el('button', { class: 'btn sm primary', onclick: () => location.href = 'match.html?id=' + m.id }, '编排 / 开房间'));
    else {
      ops.appendChild(el('button', { class: 'btn sm primary', onclick: () => location.href = 'console.html?id=' + m.id }, '控制台'));
      ops.appendChild(el('button', { class: 'btn sm', onclick: () => window.open('screen.html?c=' + m.code, '_blank') }, '大屏'));
      ops.appendChild(el('button', { class: 'btn sm', onclick: () => api.download('/api/matches/' + m.id + '/export').catch(e => toast(e.message, 'err')) }, '导出'));
    }
    ops.appendChild(el('button', { class: 'btn sm', title: '复制题目编排为一场新比赛', onclick: async () => { try { const d = await api.post('/api/matches/' + m.id + '/copy'); toast('已复制为新比赛', 'ok'); await load(); location.href = 'match.html?id=' + d.id; } catch (e) { toast(e.message, 'err'); } } }, '复制'));
    ops.appendChild(el('button', { class: 'btn sm danger', onclick: () => remove(m) }, '删除'));
    box.appendChild(el('tr', {},
      el('td', { class: 'muted' }, m.id),
      el('td', { class: 'rowTitle', title: m.title }, esc(m.title)),
      el('td', {}, statusTag(m.status)),
      el('td', { class: 'mono' }, m.status === 'draft' ? el('span', { class: 'muted' }, '未分配') : el('b', { class: 'cy' }, m.code)),
      el('td', { class: 'num' }, m.round_count),
      el('td', { class: 'num' }, m.player_count),
      el('td', {}, esc(m.host_name || '')),
      el('td', { class: 'muted small' }, fmtTime(m.created_at)),
      el('td', {}, ops)));
  });
}

async function remove(m) {
  if (!await confirmDlg('删除比赛「' + m.title + '」？' + (m.player_count ? '该比赛的 ' + m.player_count + ' 名同学的作答记录也会一并删除，且无法恢复。' : ''), '删除')) return;
  try { await api.del('/api/matches/' + m.id); toast('已删除', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
}

$('#newBtn').onclick = () => {
  const inp = el('input', { class: 'inp', maxlength: 40, placeholder: '例如：2026 春季网络安全知识竞赛' });
  const m = modal({ title: '新建比赛', width: 'sm', body: el('div', { class: 'fld' }, el('label', {}, '比赛名称'), inp),
    footer: [el('button', { class: 'btn', onclick: () => m.close() }, '取消'), el('button', { class: 'btn primary', onclick: async () => {
      try { const d = await api.post('/api/matches', { title: inp.value }); location.href = 'match.html?id=' + d.id; } catch (e) { toast(e.message, 'err'); }
    } }, '创建并去编排')] });
  inp.focus();
  inp.onkeydown = e => { if (e.key === 'Enter') m.box.querySelector('.modal-f .primary').click(); };
};

async function load() {
  try { list = await api.get('/api/matches'); render(); } catch (e) { toast(e.message, 'err'); }
}
load();
