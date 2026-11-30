/* 会话与 HTTP 接口封装：所有请求统一带令牌、统一解包、统一处理登录失效 */
const TOKEN_KEY = 'ca_token';   // 旧版单份会话，只用于兼容
const USER_KEY = 'ca_user';
const STORE = 'ca_sessions';    // 按角色分开存：{ owner:{token,user}, host:{...}, judge:{...}, student:{...} }

const readAll = () => { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { return {}; } };
const writeAll = v => localStorage.setItem(STORE, JSON.stringify(v));

// 当前页面应该用哪个角色的会话（由 guard() 指定）。同一浏览器里可以同时登录超管和同学，
// 互不覆盖——不然在这台电脑上测同学端，就会把主持人的登录顶掉，回到控制台操作时报“没有权限”。
let pageRoles = null;

export const session = {
  set roles(r) { pageRoles = r; },
  get cur() {
    const all = readAll();
    const order = pageRoles && pageRoles.length ? pageRoles : ['owner', 'host', 'judge', 'student'];
    for (const r of order) if (all[r] && all[r].token) return all[r];
    return null;
  },
  get token() {
    const c = this.cur;
    if (c) return c.token;
    return localStorage.getItem(TOKEN_KEY) || '';   // 兼容旧版留下的会话
  },
  get user() {
    const c = this.cur;
    if (c) return c.user;
    try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; }
  },
  /** 保存某个角色的会话（按 user.role 存，互不影响） */
  save(token, user) {
    if (!user || !user.role) return;
    const all = readAll();
    all[user.role] = { token, user };
    writeAll(all);
    localStorage.setItem(TOKEN_KEY, token);                  // 保留旧字段，避免旧页面读不到
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  /** 只清当前角色的会话（令牌失效时用，别把同浏览器里其他角色也退掉） */
  clearRole(role) {
    const all = readAll();
    const target = role || (this.cur && this.cur.user && this.cur.user.role);
    if (!target) return this.clear();
    delete all[target];
    writeAll(all);
  },
  /** 退出登录：这个浏览器的所有会话都清掉，否则登录页会读到残留身份又把用户“登回去” */
  clear() {
    localStorage.removeItem(STORE);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }
};

export function goLogin(next) {
  const r = next || location.pathname + location.search;
  location.replace('login.html' + (r && r !== '/' ? '?next=' + encodeURIComponent(r) : ''));
}

let inflight401 = false;
async function request(method, url, body, opts = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session.token) headers['Authorization'] = 'Bearer ' + session.token;
  let res;
  try { res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (e) { throw new Error('无法连接服务器，请检查网络'); }
  if (res.status === 401 && !opts.keep401) {
    session.clearRole();   // 只清当前角色的这份会话，别把同浏览器的其他角色也退掉
    if (!inflight401) { inflight401 = true; toastOnce('登录已失效，请重新登录'); setTimeout(() => goLogin(opts.next), 600); }
    throw new Error('登录已失效，请重新登录');
  }
  if (opts.raw) return res;
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('json')) throw new Error('服务器返回了异常内容（' + res.status + '）');
  let data;
  try { data = await res.json(); } catch (e) { throw new Error('服务器返回了无法解析的内容'); }
  if (!res.ok || data.code !== 0) { const err = new Error(data.message || ('请求失败（' + res.status + '）')); err.status = res.status; err.data = data.data; throw err; }
  return data.data;
}

let lastToast = 0;
function toastOnce(msg) { const t = Date.now(); if (t - lastToast > 2000) { lastToast = t; import('./ui.js').then(m => m.toast(msg, 'err')); } }

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
  /** 下载需要鉴权的文件（Excel 模板 / 导出） */
  async download(url, filename) {
    const res = await request('GET', url, undefined, { raw: true });
    if (!res.ok) {
      let msg = '下载失败（' + res.status + '）';
      try { const j = await res.json(); if (j.message) msg = j.message; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const name = filename || ((res.headers.get('content-disposition') || '').match(/filename="?([^";]+)"?/) || [])[1] || 'download';
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
};

export const qs = (k) => new URLSearchParams(location.search).get(k);

/** 进入页面前检查登录与角色；不满足直接跳走，返回 null */
export async function guard(roles) {
  session.roles = roles || null;            // 后面所有请求都会用这个角色的令牌
  if (!session.token || !session.user) { goLogin(); return null; }
  try {
    const me = await request('GET', '/api/auth/me', undefined, { next: location.pathname + location.search });
    session.save(session.token, me);
    if (roles && !roles.includes(me.role)) { location.replace(me.role === 'student' ? 'index.html' : me.role === 'judge' ? 'judge.html' : 'admin.html'); return null; }
    return me;
  } catch (e) { return null; }
}

/** 按角色跳到各自首页 */
export function homeOf(role) {
  return role === 'student' ? 'index.html' : role === 'judge' ? 'judge.html' : 'admin.html';
}
