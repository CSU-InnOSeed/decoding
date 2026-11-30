import { api, guard } from './lib/api.js';
import { $, el, esc, fmtTime, toast, topbar, modal, confirmDlg, tag } from './lib/ui.js';

const me = await guard(['owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('users.html');
const ROLE = { owner: ['超级管理员', 'gr'], host: ['主持人', 'cy'], judge: ['评委', 'am'] };

let view = 'staff';        // staff = 主持人/评委/超管；student = 同学
let keyword = '';

const HINT = {
  staff: '同学账号由同学本人在登录页注册，会自动出现在「同学账号」里。主持人可以创建比赛、编排题目、主持比赛、导出成绩；评委只能对情景题主观题打分。',
  student: '同学在登录页注册后会自动保存到这里，之后用同一个用户名和密码随时可以重新登录；忘记密码可在这里重置。删除同学会连同他的参赛记录一起删除。'
};

function renderHead() {
  const cols = view === 'staff'
    ? ['ID', '用户名', '昵称', '角色', '密码状态', '创建时间']
    : ['ID', '用户名', '昵称', '班级', '注册时间', '参赛场次', '累计得分'];
  const tr = el('tr', {}, cols.map(c => el('th', {}, c)), el('th', { style: { textAlign: 'right' } }, '操作'));
  const head = $('#thead'); head.innerHTML = ''; head.appendChild(tr);
  $('#hint').textContent = HINT[view];
}

async function load() {
  try {
    const url = view === 'student'
      ? '/api/users?role=student' + (keyword ? '&q=' + encodeURIComponent(keyword) : '')
      : '/api/users';
    const d = await api.get(url);
    $('#stuCount').textContent = '同学账号共 ' + d.studentCount + ' 个';
    const box = $('#list'); box.innerHTML = '';
    if (!d.list.length) {
      box.appendChild(el('tr', {}, el('td', { colspan: 8, class: 'empty' },
        view === 'student' ? el('span', {}, keyword ? '没有匹配的同学' : '还没有同学注册，同学在登录页注册后会自动出现在这里') : '还没有员工账号')));
      return;
    }
    d.list.forEach(u => view === 'student' ? studentRow(u, box) : staffRow(u, box));
  } catch (e) { toast(e.message, 'err'); }
}

function staffRow(u, box) {
  box.appendChild(el('tr', {},
    el('td', { class: 'muted' }, u.id), el('td', { class: 'mono' }, esc(u.username)), el('td', {}, esc(u.nickname)),
    el('td', {}, tag(ROLE[u.role][0], ROLE[u.role][1])),
    el('td', {}, u.mustChangePassword ? tag('需改密', 'am') : tag('已设置', 'gr')),
    el('td', { class: 'muted small' }, fmtTime(u.created_at)),
    el('td', { style: { textAlign: 'right' } }, u.role === 'owner' ? el('span', { class: 'muted small' }, '—') : el('span', { class: 'flex gap6', style: { justifyContent: 'flex-end' } },
      el('button', { class: 'btn sm', onclick: () => reset(u) }, '重置密码'), el('button', { class: 'btn sm danger', onclick: () => remove(u) }, '删除')))));
}

function studentRow(u, box) {
  box.appendChild(el('tr', {},
    el('td', { class: 'muted' }, u.id),
    el('td', { class: 'mono' }, esc(u.username)),
    el('td', {}, esc(u.nickname)),
    el('td', {}, u.class_name ? esc(u.class_name) : el('span', { class: 'muted' }, '—')),
    el('td', { class: 'muted small' }, fmtTime(u.created_at)),
    el('td', { class: 'num' }, u.match_count),
    el('td', { class: 'num' }, u.total_score),
    el('td', { style: { textAlign: 'right' } }, el('span', { class: 'flex gap6', style: { justifyContent: 'flex-end' } },
      el('button', { class: 'btn sm', onclick: () => reset(u) }, '重置密码'),
      el('button', { class: 'btn sm danger', onclick: () => remove(u) }, '删除')))));
}

function reset(u) {
  const inp = el('input', { class: 'inp', type: 'text', maxlength: 32, placeholder: '新密码（至少 6 位）' });
  const m = modal({ title: '重置「' + u.nickname + '」的密码', width: 'sm', body: el('div', { class: 'fld' }, el('label', {}, '新密码'), inp,
    el('p', { class: 'hint' }, '重置后把这个密码告诉同学，他下次登录时会被提示自行修改。')),
    footer: [el('button', { class: 'btn', onclick: () => m.close() }, '取消'), el('button', { class: 'btn primary', onclick: async () => {
      try { await api.post('/api/users/' + u.id + '/reset-password', { newPassword: inp.value }); m.close(); toast('密码已重置', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    } }, '重置')] });
  inp.focus();
}

async function remove(u) {
  const extra = view === 'student' && u.match_count ? '该同学有 ' + u.match_count + ' 场比赛记录，会一并删除，无法恢复。' : '';
  if (!await confirmDlg('删除账号「' + u.username + '（' + u.nickname + '）」？' + extra, '删除')) return;
  try { await api.del('/api/users/' + u.id); toast('已删除', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
}

// 员工 / 同学 切换
document.querySelectorAll('.tabs [data-view]').forEach(b => {
  b.onclick = () => {
    view = b.dataset.view;
    document.querySelectorAll('.tabs [data-view]').forEach(x => x.classList.toggle('on', x === b));
    $('#q').classList.toggle('hidden', view !== 'student');
    renderHead(); load();
  };
});
let qt;
$('#q').oninput = e => { clearTimeout(qt); const v = e.target.value.trim(); qt = setTimeout(() => { keyword = v; load(); }, 250); };

$('#newBtn').onclick = () => {
  const f = el('form', { class: 'form-grid' });
  const fd = (label, input) => el('div', { class: 'fld' }, el('label', {}, label), input);
  const username = el('input', { class: 'inp', name: 'username', maxlength: 20, required: true, pattern: '[A-Za-z0-9_]{3,20}', title: '3–20 位字母、数字或下划线' });
  const nickname = el('input', { class: 'inp', name: 'nickname', maxlength: 12, required: true });
  const password = el('input', { class: 'inp', name: 'password', maxlength: 32, required: true, minlength: 6 });
  const role = el('select', { class: 'inp', name: 'role' }, el('option', { value: 'host' }, '主持人'), el('option', { value: 'judge' }, '评委'));
  f.append(fd('用户名（登录用）', username), fd('昵称（显示用）', nickname), fd('初始密码', password), fd('角色', role));
  const m = modal({ title: '新建主持人 / 评委账号', width: 'sm', body: f,
    footer: [el('button', { class: 'btn', onclick: () => m.close() }, '取消'), el('button', { class: 'btn primary', onclick: async () => {
      if (!f.reportValidity()) return;
      const b = Object.fromEntries(new FormData(f).entries());
      try { const d = await api.post('/api/users', b); m.close(); toast('已创建账号 ' + d.username, 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    } }, '创建')] });
  username.focus();
};

$('#expBtn').onclick = () => api.download('/api/users/export', 'students.xlsx').catch(e => toast(e.message, 'err'));
$('#refreshBtn').onclick = () => load();
$('#refreshBtn').onclick = () => load();

renderHead();
load();
