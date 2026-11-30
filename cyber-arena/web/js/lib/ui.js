/* 界面小工具 */
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
/**
 * 标记“这段内容已经做过 HTML 转义”。
 * - 拼进 innerHTML 时按转义后的字符串输出（不会被当成标签）；
 * - 作为 el() 的子节点时用原文输出（el 内部本来就是文本节点，再转义一次会把 &#39; 直接显示出来）。
 */
class EscapedText {
  constructor(raw) { this.raw = raw; this.html = raw.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  toString() { return this.raw; }   // 拼字符串/作为文本节点时用原文；只有真正写 innerHTML 时才用 .html
}
export const esc = (s) => new EscapedText(String(s == null ? '' : s));
export const LETTERS = 'ABCDEFGH';
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') node.innerHTML = v;
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    if (c.nodeType) node.append(c);
    else node.append(document.createTextNode(c instanceof EscapedText ? c.raw : String(c)));
  }
  return node;
}

export function toast(msg, type = '') {
  let box = $('#toasts');
  if (!box) { box = el('div', { id: 'toasts' }); document.body.appendChild(box); }
  const t = el('div', { class: 'toast ' + type }, msg);
  box.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = '.3s'; setTimeout(() => t.remove(), 300); }, 2800);
}

export function modal({ title, body, footer, width = '' }) {
  const close = () => { mask.remove(); document.removeEventListener('keydown', onKey); };
  const box = el('div', { class: 'modal ' + width }, el('div', { class: 'modal-h' }, el('span', {}, title), el('button', { class: 'x', onclick: close }, '×')), el('div', { class: 'modal-b' }, body));
  if (footer) box.appendChild(el('div', { class: 'modal-f' }, footer));
  const mask = el('div', { class: 'mask', onclick: e => { if (e.target === mask) close(); } }, box);
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.body.appendChild(mask);
  return { close, box };
}

export function confirmDlg(message, okText = '确定') {
  return new Promise(resolve => {
    const m = modal({ title: '请确认', width: 'sm', body: el('p', { style: { fontSize: '14px', lineHeight: '1.7' } }, message),
      footer: [el('button', { class: 'btn', onclick: () => { m.close(); resolve(false); } }, '取消'), el('button', { class: 'btn danger', onclick: () => { m.close(); resolve(true); } }, okText)] });
  });
}

export function fmtTime(ms, withDate = true) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  const p = n => String(n).padStart(2, '0');
  const date = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  return withDate ? date + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) : p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

export function copy(text) {
  return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text)) : Promise.resolve(fallbackCopy(text));
}
function fallbackCopy(text) {
  const ta = el('textarea', { style: { position: 'fixed', left: '-9999px' } }); ta.value = text; document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
  ta.remove(); return ok;
}

export function fileToB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

export const TYPE_NAME = { required: '必答题', buzzer: '抢答题', scenario: '情景挑战题' };
export const STATUS_NAME = { draft: '草稿', lobby: '等待加入', running: '进行中', paused: '已暂停', finished: '已结束' };
export const STATUS_TAG = { draft: '', lobby: 'cy', running: 'am', paused: 'vi', finished: 'gr' };

export const tag = (text, cls = '') => el('span', { class: 'tag ' + cls }, text);
export const statusTag = s => tag(STATUS_NAME[s] || s, STATUS_TAG[s] || '');
export const typeTag = t => tag(TYPE_NAME[t] || t, t === 'buzzer' ? 'vi' : t === 'scenario' ? 'am' : 'cy');

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

export function renderUser(me) {
  const who = $('#who');
  if (who && me) who.innerHTML = '<span>' + esc(me.nickname).html + '（' + esc(me.username).html + '）</span>';
}

export async function logout() { const { session } = await import('./api.js'); session.clear(); location.replace('login.html'); }

/** 顶栏显示谁：从“按角色分开存的会话”里取（操控端优先取超管/主持人） */
function topbarUser() {
  try {
    const all = JSON.parse(localStorage.getItem('ca_sessions') || '{}') || {};
    for (const r of ['owner', 'host', 'judge', 'student']) if (all[r] && all[r].user) return all[r].user;
  } catch (e) { /* 忽略，退回旧字段 */ }
  try { return JSON.parse(localStorage.getItem('ca_user') || 'null'); } catch (e) { return null; }
}

/** 通用顶栏：主持人与超管共用 */
export function topbar(active) {
  const u = topbarUser();
  const links = [['admin.html', '比赛管理', 'host'], ['questions.html', '题库', 'host'], ['users.html', '账号', 'owner'], ['settings.html', '系统设置', 'owner']];
  const nav = el('div', { class: 'nav' }, links.filter(l => !u || u.role === 'owner' || l[2] !== 'owner').map(l => {
    const a = el('a', { href: l[0], class: l[0] === active ? 'on' : '' }, l[1]);
    if (l[0] === active) {
      // 点的就是当前页：浏览器只是原地重载，看起来像“点了没反应”。给个明确反馈：回到顶部并闪一下
      a.addEventListener('click', e => {
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        a.classList.remove('flash'); void a.offsetWidth; a.classList.add('flash');
        setTimeout(() => a.classList.remove('flash'), 600);
      });
    }
    return a;
  }));
  const bar = el('div', { class: 'topbar' },
    el('a', { class: 'brand', href: 'admin.html' }, 'CyberArena', el('small', {}, '操控端')),
    nav,
    el('span', { class: 'who', id: 'who' }),
    el('a', { class: 'btn sm ghost', href: 'password.html' }, '改密'),
    el('button', { class: 'btn sm ghost', onclick: logout }, '退出登录'));
  document.body.prepend(bar);
  renderUser(u);
}

export function netBadge() {
  const n = el('div', { id: 'net' }, '与服务器断开连接，正在重连…');
  document.body.appendChild(n);
  return { show: () => n.classList.add('show'), hide: () => n.classList.remove('show') };
}
