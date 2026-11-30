import { api, guard, qs } from './lib/api.js';
import { $, el, esc, toast, topbar, statusTag, typeTag, confirmDlg, copy } from './lib/ui.js';

const me = await guard(['host', 'owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('admin.html');
if (me.mustChangePassword) $('#pwAlert').classList.remove('hidden');

const id = Number(qs('id'));
let M = null;             // 比赛详情
let rounds = [];          // 编排中的题目列表
let allQ = [], cats = [];
const draft = () => M.status === 'draft';

// ---------- 载入 ----------
try {
  M = await api.get('/api/matches/' + id);
  rounds = M.rounds.map(r => Object.assign({}, r));
  cats = await api.get('/api/questions/categories');
  allQ = await api.get('/api/questions/all');
} catch (e) {
  document.body.insertAdjacentHTML('afterbegin', '<div class="wrap"><div class="alert err">' + esc(e.message).html + ' <a href="admin.html">返回列表</a></div></div>');
  throw e;
}
$('#pageTitle').innerHTML = ''; $('#pageTitle').append('比赛编排 ', el('small', {}, '#' + M.id));
$('#statusBox').appendChild(statusTag(M.status));
const opt = $('#pCat');
cats.forEach(c => opt.appendChild(el('option', { value: c.id }, c.name + '（' + c.count + '）')));

$('#title').value = M.title;
$('#requireTeam').checked = M.settings.requireTeam; $('#allowLateJoin').checked = M.settings.allowLateJoin; $('#speedBonus').checked = M.settings.speedBonus;
$('#maxTeamSize').value = M.settings.maxTeamSize; $('#maxTeams').value = M.settings.maxTeams;
$('#buzzerPenalty').value = String(M.settings.buzzerPenalty); $('#danmakuMode').value = M.settings.danmakuMode;
if (!draft()) ['title', 'requireTeam', 'allowLateJoin', 'speedBonus', 'maxTeamSize', 'maxTeams', 'buzzerPenalty', 'danmakuMode'].forEach(k => $('#' + k).disabled = true);
$('#saveBtn').disabled = !draft();
if (!draft()) $('#saveHint').textContent = '比赛已开设房间，设置已锁定。';

// ---------- 设置 ----------
$('#saveBtn').onclick = async () => {
  try {
    M = await api.put('/api/matches/' + id, { title: $('#title').value, settings: {
      requireTeam: $('#requireTeam').checked, allowLateJoin: $('#allowLateJoin').checked, speedBonus: $('#speedBonus').checked,
      maxTeamSize: Number($('#maxTeamSize').value), maxTeams: Number($('#maxTeams').value), buzzerPenalty: Number($('#buzzerPenalty').value), danmakuMode: $('#danmakuMode').value } });
    toast('设置已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
};

// ---------- 选题 ----------
function renderPicker() {
  const t = $('#pType').value, c = $('#pCat').value, k = $('#pKey').value.trim();
  const box = $('#pickList'); box.innerHTML = '';
  const list = allQ.filter(q => (!t || q.type === t) && (!c || String(q.categoryId) === c) && (!k || q.stem.includes(k))).slice(0, 300);
  if (!list.length) return box.appendChild(el('div', { class: 'empty' }, '没有匹配的题目，请先到题库添加'));
  list.forEach(q => box.appendChild(el('div', { class: 'pItem' }, typeTag(q.type), el('span', { class: 's', title: q.stem }, esc(q.stem)), el('span', { class: 'muted small mono' }, q.score + '分'), el('button', { class: 'btn sm', disabled: !draft(), onclick: () => { addRound(q); } }, '+'))));
}
['pType', 'pCat'].forEach(k => $('#' + k).onchange = renderPicker);
$('#pKey').oninput = renderPicker;
function addRound(q) {
  const full = { required: { score: q.score, timeLimit: q.timeLimit, buzzerWindow: q.buzzerWindow || 10, answerTime: q.answerTime || 15 }, buzzer: { score: q.score, timeLimit: 15, buzzerWindow: q.buzzerWindow || 10, answerTime: q.answerTime || 15 }, scenario: { score: q.score, timeLimit: 180, buzzerWindow: 10, answerTime: 15 } }[q.type];
  rounds.push(Object.assign({ questionId: q.id, type: q.type, stem: q.stem }, full));
  renderRounds(); sound();
}
function sound() { $('#roundCount').textContent = rounds.length + ' 题'; }

function renderRounds() {
  const box = $('#roundList'); box.innerHTML = '';
  sound();
  rounds.forEach((r, i) => {
    const num = (k, label, val, min, max) => el('label', {}, label, el('input', { type: 'number', value: val, min, max, disabled: !draft(), onchange: e => { r[k] = Number(e.target.value) || val; } }));
    const nums = el('div', { class: 'nums' }, num('score', '分值', r.score, 1, 1000), num('timeLimit', '限时(s)', r.timeLimit, 5, 900),
      r.type === 'buzzer' ? num('buzzerWindow', '抢答窗口(s)', r.buzzerWindow, 3, 60) : null, r.type === 'buzzer' ? num('answerTime', '作答限时(s)', r.answerTime, 5, 120) : null);
    box.appendChild(el('div', { class: 'rRow slide' }, el('div', { class: 'no' }, i + 1),
      el('div', { class: 't' }, el('b', { title: r.stem }, typeTag(r.type), ' ', esc(r.stem)), nums),
      draft() ? el('div', { class: 'ops' },
        el('button', { class: 'btn', disabled: i === 0, title: '上移', onclick: () => { [rounds[i - 1], rounds[i]] = [rounds[i], rounds[i - 1]]; renderRounds(); } }, '↑'),
        el('button', { class: 'btn', disabled: i === rounds.length - 1, title: '下移', onclick: () => { [rounds[i + 1], rounds[i]] = [rounds[i], rounds[i + 1]]; renderRounds(); } }, '↓'),
        el('button', { class: 'btn danger', title: '移除', onclick: () => { rounds.splice(i, 1); renderRounds(); } }, '×')) : null));
  });
  if (!rounds.length) box.appendChild(el('div', { class: 'empty' }, el('b', {}, '还没有编排题目'), '从左侧题库中点击「+」加入'));
}
$('#clearBtn').onclick = async () => { if (await confirmDlg('清空当前编排？（保存前可以重新刷新页面恢复）', '清空')) { rounds = []; renderRounds(); } };
$('#saveRoundsBtn').onclick = async () => {
  try {
    M = await api.put('/api/matches/' + id + '/rounds', { rounds: rounds.map(r => ({ questionId: r.questionId, score: r.score, timeLimit: r.timeLimit, buzzerWindow: r.buzzerWindow, answerTime: r.answerTime })) });
    rounds = M.rounds.map(r => Object.assign({}, r));
    renderRounds(); renderRoom(); toast('编排已保存', 'ok');
  } catch (e) { toast(e.message, 'err'); }
};
if (!draft()) $('#saveRoundsBtn').disabled = true, $('#clearBtn').disabled = true;

// ---------- 房间 ----------
function renderRoom() {
  const box = $('#roomBox'); box.innerHTML = '';
  if (draft()) {
    box.appendChild(el('p', { class: 'hint mb10' }, '编排并保存后，开设房间会生成 6 位房间码与二维码，同学扫码或输入房间码即可加入。'));
    box.appendChild(el('button', { class: 'btn primary lg block', onclick: openRoom }, '开设房间，让同学加入'));
    return;
  }
  const url = M.joinUrl;
  box.appendChild(el('div', { class: 'room' }, M.qr ? el('img', { src: M.qr, alt: '加入二维码' }) : null,
    el('div', {}, el('div', { class: 'muted small', style: { letterSpacing: '.3em' } }, '房间码'), el('div', { class: 'code' }, M.code),
      el('div', { class: 'url' }, url), el('div', { class: 'flex mt8' }, el('button', { class: 'btn sm', onclick: async () => { (await copy(url)) ? toast('加入链接已复制', 'ok') : toast('复制失败，请手动复制', 'err'); } }, '复制链接'),
        el('button', { class: 'btn sm primary', onclick: () => location.href = 'console.html?id=' + id }, '进入控制台')))));
}
async function openRoom() {
  if (!rounds.length) return toast('请先编排题目并保存', 'err');
  if (M.rounds.length !== rounds.length || M.rounds.some((r, i) => r.questionId !== rounds[i].questionId)) return toast('编排有改动，请先点击「保存编排」', 'err');
  if (!await confirmDlg('开设房间后将不能修改编排和设置，确定现在开放加入吗？', '开设房间')) return;
  try {
    const d = await api.post('/api/matches/' + id + '/open');
    toast('房间已开设，房间码 ' + d.code, 'ok');
    M = await api.get('/api/matches/' + id);
    $('#statusBox').innerHTML = ''; $('#statusBox').appendChild(statusTag(M.status));
    ['title', 'requireTeam', 'allowLateJoin', 'speedBonus', 'maxTeamSize', 'maxTeams', 'buzzerPenalty', 'danmakuMode', 'saveBtn', 'saveRoundsBtn', 'clearBtn'].forEach(k => $('#' + k).disabled = true);
    $('#saveHint').textContent = '比赛已开设房间，设置已锁定。';
    renderRounds(); renderRoom();
  } catch (e) { toast(e.message, 'err'); }
}
renderPicker(); renderRounds(); renderRoom();
