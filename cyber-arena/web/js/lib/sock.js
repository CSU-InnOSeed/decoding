/* 实时通道：封装 Socket.IO，带 ack 的命令调用 + 自动重连后自动重新进入比赛 */
import { session, goLogin } from './api.js';

export class Sock {
  constructor() {
    this.io = null;
    this.handlers = {};
    this.connected = false;
    this.enterAction = null;   // 最近一次 enter 命令，重连后自动重发
    this.enterPayload = null;
    this.onReconnect = null;
    this.waiters = [];   // 连接建立前发出的命令，连上后自动发送
  }

  connect() {
    if (this.io) return this;
    this.io = io({ auth: { token: session.token }, transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
    this.io.on('connect', () => {
      const first = !this.connected;
      this.connected = true;
      this.waiters.splice(0).forEach(w => w.fn());
      if (!first && this.enterAction) this.reenter();   // 断线重连：自动重新进入比赛
      this.emit('_connect');
    });
    this.io.on('disconnect', reason => { this.connected = false; this.emit('_disconnect', reason); });
    ['state', 'stats', 'scores', 'ranks', 'presence', 'fx', 'danmaku', 'danmaku:pending', 'judge'].forEach(ev => this.io.on(ev, d => this.emit(ev, d)));
    return this;
  }

  reenter() {
    if (this.enterAction) this.cmd(this.enterAction, this.enterPayload || {}).then(r => { if (this.onReconnect) this.onReconnect(r); }).catch(e => this.emit('_enterError', e));
  }

  /** 记住 enter 命令，断线重连后自动重新进入 */
  enter(action, payload) { this.enterAction = action; this.enterPayload = payload; return this.cmd(action, payload); }

  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return () => { this.handlers[ev] = (this.handlers[ev] || []).filter(x => x !== fn); }; }
  emit(ev, data) { (this.handlers[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); }

  /** 发送命令并等待服务器确认；失败时 reject(Error) */
  cmd(action, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!this.io || !this.io.connected) {
        // 还没连上：最多等 8 秒，连上后自动发送（页面刚打开时，命令常常比连接先发出）
        const w = { fn: null, reject: null };
        const timer = setTimeout(() => { this.dropWaiter(w); reject(new Error('尚未连接到服务器，请检查网络后重试')); }, 8000);
        w.fn = () => { clearTimeout(timer); this.cmd(action, payload).then(resolve, reject); };
        w.reject = () => { clearTimeout(timer); reject(new Error('连接已断开')); };
        this.waiters.push(w);
        return;
      }
      const t = setTimeout(() => reject(new Error('服务器没有响应，请重试')), 8000);
      this.io.timeout(8000).emit('cmd', { action, payload }, (err, resp) => {
        clearTimeout(t);
        if (err) return reject(new Error('服务器没有响应，请重试'));
        if (!resp || resp.ok === false) return reject(new Error((resp && resp.message) || '操作失败'));
        resolve(resp);
      });
    });
  }

  dropWaiter(w) { this.waiters = this.waiters.filter(x => x !== w); }

  disconnect() {
    this.waiters.splice(0).forEach(w => w.reject());
    if (this.io) { this.io.disconnect(); this.io = null; }
    this.connected = false;
  }
}

/** 与服务器对时：返回一个函数，调用得到服务器当前时间 */
export function clock(serverNow) {
  const off = serverNow - Date.now();
  return () => Date.now() + off;
}
