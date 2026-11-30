import { api, session, qs, homeOf } from './lib/api.js';
import { $, toast } from './lib/ui.js';

// 登录后回到来时的页面（例如评委点开的打分链接、主持人的控制台链接）。只接受站内相对地址，防止被利用跳到外部网站。
const next = qs('next');
const safeNext = next && next.startsWith('/') && !next.startsWith('//') && !next.includes('login.html') ? next : '';
// 已登录的直接按角色跳转
if (session.token && session.user) {
  api.get('/api/auth/me').then(me => { session.save(session.token, me); location.replace(safeNext || homeOf(me.role)); }).catch(() => {});
}

const tabLogin = $('#tabLogin'), tabReg = $('#tabReg');
function tab(reg) {
  tabLogin.classList.toggle('on', !reg); tabReg.classList.toggle('on', reg);
  $('#loginForm').classList.toggle('hidden', reg); $('#regForm').classList.toggle('hidden', !reg);
}
tabLogin.onclick = () => tab(false);
tabReg.onclick = () => tab(true);
if (qs('reg') === '1') tab(true);

const form = (f) => Object.fromEntries(new FormData(f).entries());

$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const msg = $('#loginMsg'); msg.classList.add('hidden');
  const btn = $('#loginBtn'); btn.disabled = true; btn.textContent = '登录中…';
  try {
    const d = await api.post('/api/auth/login', form(e.target));
    session.save(d.token, d.user);
    location.replace(safeNext || homeOf(d.user.role));
  } catch (err) { msg.textContent = err.message; msg.classList.remove('hidden'); $('#loginForm').classList.add('shake'); setTimeout(() => $('#loginForm').classList.remove('shake'), 450); }
  finally { btn.disabled = false; btn.textContent = '进入系统'; }
};

$('#regForm').onsubmit = async e => {
  e.preventDefault();
  const msg = $('#regMsg'); msg.classList.add('hidden');
  const b = form(e.target);
  if (b.password !== b.password2) { msg.textContent = '两次输入的密码不一致'; msg.classList.remove('hidden'); return; }
  const btn = $('#regBtn'); btn.disabled = true; btn.textContent = '注册中…';
  try {
    const d = await api.post('/api/auth/register', b);
    session.save(d.token, d.user);
    toast('注册成功，欢迎 ' + d.user.nickname, 'ok');
    location.replace(safeNext || 'index.html');
  } catch (err) { msg.textContent = err.message; msg.classList.remove('hidden'); $('#regForm').classList.add('shake'); setTimeout(() => $('#regForm').classList.remove('shake'), 450); }
  finally { btn.disabled = false; btn.textContent = '注册并登录'; }
};
