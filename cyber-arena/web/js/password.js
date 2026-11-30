import { api, guard, homeOf, session, qs } from './lib/api.js';
import { $, toast, renderUser } from './lib/ui.js';

const me = await guard();
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
renderUser(me);
if (me.mustChangePassword) $('#msg').classList.remove('hidden');
const home = homeOf(me.role);
$('#home').href = qs('from') || home;
$('#back').onclick = () => location.href = qs('from') || home;

$('#form').onsubmit = async e => {
  e.preventDefault();
  const b = Object.fromEntries(new FormData(e.target).entries());
  if (b.newPassword !== b.newPassword2) return toast('两次输入的新密码不一致', 'err');
  const btn = $('#btn'); btn.disabled = true;
  try {
    await api.post('/api/auth/password', { oldPassword: b.oldPassword, newPassword: b.newPassword });
    session.save(session.token, Object.assign({}, me, { mustChangePassword: false }));
    toast('密码修改成功', 'ok');
    setTimeout(() => location.href = qs('from') || home, 800);
  } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
};
