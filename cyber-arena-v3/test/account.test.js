// 挂到答题系统下的验收：用一个模拟的答题系统账号接口（登录、查询本人），真实启动卡牌服务器
// 覆盖：账号密码登录、令牌续用、建队、邀请码加入、每队最多两个账号、只带队伍令牌不能进队、退出与解散、
// 答题系统连不上、密码不落盘，以及挂在 /card/ 子路径下的页面、脚本、健康检查和 WebSocket
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (typeof WebSocket !== 'function') {
  test('账号模式测试需要 Node.js 22 及以上（内置 WebSocket 客户端）', { skip: true }, () => {});
  return;
}

const PORT = 22000 + Math.floor(Math.random() * 3000);
const KEY = 'test-admin-key';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-arena-acct-'));

/* ---------- 模拟的答题系统：只实现卡牌会用到的两个接口，返回格式与它一致 ---------- */
const USERS = {
  alice: { id: 11, pw: 'pw-alice-123', nickname: '爱丽丝', className: '一班', role: 'student' },
  bob: { id: 12, pw: 'pw-bob-123', nickname: '鲍勃', className: '一班', role: 'student' },
  carol: { id: 13, pw: 'pw-carol-123', nickname: '卡罗尔', className: '', role: 'student' },
};
const pub = (name) => {
  const u = USERS[name];
  return { id: u.id, username: name, nickname: u.nickname, role: u.role, className: u.className, mustChangePassword: false };
};
const site = { down: false, tokens: new Map(), xff: [] };
const mock = http.createServer((req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  if (site.down) return json(502, { code: 502, message: '网关错误' });
  if (req.method === 'POST' && req.url === '/api/auth/login') {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      let b = {};
      try {
        b = JSON.parse(raw);
      } catch (e) {}
      site.xff.push(req.headers['x-forwarded-for'] || '');
      const u = USERS[b.username];
      if (!u || u.pw !== b.password) return json(401, { code: 401, message: '用户名或密码不正确' });
      const token = `tok-${b.username}-${site.tokens.size + 1}`;
      site.tokens.set(token, b.username);
      json(200, { code: 0, data: { token, user: pub(b.username) } });
    });
    return;
  }
  if (req.method === 'GET' && req.url === '/api/auth/me') {
    const name = site.tokens.get(String(req.headers.authorization || '').replace(/^Bearer /, ''));
    return name ? json(200, { code: 0, data: pub(name) }) : json(401, { code: 401, message: '登录已失效，请重新登录' });
  }
  json(404, { code: 404, message: '接口不存在' });
});

let server = null;
let serverOut = '';
function start(mockPort) {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: Object.assign({}, process.env, {
        PORT: String(PORT),
        HOST: '127.0.0.1',
        DATA_DIR: DIR,
        ADMIN_KEY: KEY,
        EVENT_CODE: '',
        ACCOUNT_API: `http://127.0.0.1:${mockPort}/`,
        BASE_PATH: '/card/',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const t = setTimeout(() => reject(new Error('服务器启动超时：' + out)), 8000);
    server.stdout.on('data', (d) => {
      out += d;
      serverOut = out;
      if (out.includes('已启动')) {
        clearTimeout(t);
        resolve(out);
      }
    });
    server.stderr.on('data', (d) => (out += d));
    server.on('exit', (code) => code && reject(new Error('服务器退出 ' + code + '：' + out)));
  });
}

class Client {
  constructor(p = '/ws') {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}${p}`);
    this.last = {};
    this.all = [];
    this.checks = [];
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      this.all.push(m);
      this.last[m.t] = m;
      // 和真实客户端一样：收到快照就回确认（握手带 flow: 1 时，服务器等确认再推下一帧）
      if (['lobby', 'match', 'screen', 'admin'].includes(m.t) && this.ws.readyState === 1) this.ws.send('{"t":"ack"}');
      this.checks = this.checks.filter((c) => !c());
    });
    this.opened = new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
  }
  send(o) {
    this.ws.send(JSON.stringify(o));
  }
  /** 等到某条消息出现：只看调用之后新收到的消息 */
  next(pred, label, ms = 6000) {
    const from = this.all.length;
    return new Promise((resolve, reject) => {
      const check = () => {
        const hit = this.all.slice(from).find((m) => {
          try {
            return pred(m);
          } catch (e) {
            return false;
          }
        });
        if (hit) {
          clearTimeout(t);
          resolve(hit);
          return true;
        }
        return false;
      };
      const t = setTimeout(() => {
        this.checks = this.checks.filter((c) => c !== check);
        reject(new Error(`等待超时：${label}（最近：${this.all.slice(-3).map((m) => m.t + (m.msg ? ':' + m.msg : '')).join(' | ')}）`));
      }, ms);
      if (!check()) this.checks.push(check);
    });
  }
  close() {
    this.ws.close();
  }
}
const opened = async (p) => {
  const c = new Client(p);
  await c.opened;
  return c;
};
const isAuth = (re) => (m) => m.t === 'auth' && re.test(m.msg);

test.before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  await start(mock.address().port);
  // 启动信息分几次输出：等到账号那一行，写明在用答题系统的账号
  for (let i = 0; i < 40 && !/账号/.test(serverOut); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(serverOut, /账号.*答题系统/);
  assert.match(serverOut, /子路径\s+\/card\//);
  // 作为服务运行（输出不是终端）时，管理口令不进日志
  assert.ok(!serverOut.includes(KEY), '启动日志里出现了管理口令');
  assert.match(serverOut, /管理口令：见环境变量 ADMIN_KEY/);
});
test.after(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server.once('exit', r));
    server.kill('SIGTERM');
    await gone;
  }
  await new Promise((r) => mock.close(r));
  fs.rmSync(DIR, { recursive: true, force: true });
});

test('账号模式：答题系统账号登录、建队、邀请码加入、满员、退出与解散', async () => {
  // 没登录过：登录页，标明用答题系统的账号
  const a = await opened();
  const first = a.next((m) => m.t === 'auth', '登录页');
  a.send({ t: 'hello', role: 'team', token: '', acct: '', flow: 1 });
  const login = await first;
  assert.equal(login.acct.user, null);
  assert.equal(login.acct.label, '答题系统');
  assert.equal(login.acct.max, 2);

  // 密码错：原样转告答题系统的提示
  let w = a.next(isAuth(/用户名或密码不正确/), '密码错');
  a.send({ t: 'hello', role: 'team', acctUser: 'alice', acctPass: 'wrong' });
  await w;

  // 密码对：拿到答题系统的令牌（存在浏览器，两边共用登录），还没有队伍
  const gotTok = a.next((m) => m.t === 'acct', '账号令牌');
  w = a.next((m) => m.t === 'auth' && m.acct.user, '已登录未建队');
  a.send({ t: 'hello', role: 'team', acctUser: 'alice', acctPass: 'pw-alice-123' });
  const tok = await gotTok;
  const noTeam = await w;
  const aliceTok = tok.token;
  assert.equal(tok.user.username, 'alice');
  assert.equal(tok.user.role, 'student');
  assert.equal(noTeam.acct.user.nickname, '爱丽丝');
  assert.equal(noTeam.acct.user.cls, '一班');
  assert.equal(site.xff.at(-1), '127.0.0.1'); // 把选手的来源地址转给答题系统，它按人限制试错

  // 建队
  w = a.next((m) => m.t === 'lobby', '建队进大厅');
  a.send({ t: 'hello', role: 'team', name: '红队', acct: aliceTok });
  const lobby = await w;
  const T = lobby.team;
  assert.deepEqual(T.members.map((x) => x.username), ['alice']);
  assert.equal(lobby.acct.user.username, 'alice');
  assert.match(T.cred, /^[A-Z2-9]{6}$/);

  // 队友用自己的账号登录，输入邀请码加入（大小写都行）
  const b = await opened();
  let wb = b.next((m) => m.t === 'auth' && m.acct.user, 'bob 登录');
  b.send({ t: 'hello', role: 'team', acctUser: 'bob', acctPass: 'pw-bob-123' });
  await wb;
  const bobTok = b.last.acct.token;
  wb = b.next((m) => m.t === 'welcome', 'bob 加入');
  const aSeesBob = a.next((m) => m.t === 'lobby' && m.team.members.length === 2, '队长看到队友');
  b.send({ t: 'hello', role: 'team', cred: T.cred.toLowerCase(), acct: bobTok });
  assert.equal((await wb).team.id, T.id);
  assert.deepEqual((await aSeesBob).team.members.map((x) => x.nickname), ['爱丽丝', '鲍勃']);

  // 第三个账号：满员；同名建队被拒
  const c = await opened();
  let wc = c.next((m) => m.t === 'auth' && m.acct.user, 'carol 登录');
  c.send({ t: 'hello', role: 'team', acctUser: 'carol', acctPass: 'pw-carol-123' });
  await wc;
  const carolTok = c.last.acct.token;
  wc = c.next(isAuth(/2 个账号/), '满员');
  c.send({ t: 'hello', role: 'team', cred: T.cred, acct: carolTok });
  await wc;
  wc = c.next(isAuth(/队名已被使用/), '重名');
  c.send({ t: 'hello', role: 'team', name: '红队', acct: carolTok });
  await wc;
  wc = c.next(isAuth(/邀请码无效/), '邀请码错');
  c.send({ t: 'hello', role: 'team', cred: 'ZZZZZZ', acct: carolTok });
  await wc;

  // 不带账号：拿着队伍令牌、或者只报队名，都进不了队
  const d = await opened();
  let wd = d.next((m) => m.t === 'auth', '只带队伍令牌');
  d.send({ t: 'hello', role: 'team', token: a.last.welcome.token });
  assert.equal((await wd).acct.user, null);
  wd = d.next((m) => m.t === 'auth', '只报队名');
  d.send({ t: 'hello', role: 'team', name: '蓝队' });
  await wd;
  // 伪造或过期的账号令牌
  wd = d.next((m) => m.t === 'auth' && m.acct.expired, '令牌失效');
  d.send({ t: 'hello', role: 'team', acct: 'tok-forged' });
  await wd;
  assert.ok(!d.all.some((m) => m.t === 'welcome'));

  // 换设备：用答题系统的令牌直接回到本队
  const a2 = await opened();
  const wa2 = a2.next((m) => m.t === 'welcome', '换设备');
  a2.send({ t: 'hello', role: 'team', acct: aliceTok });
  assert.equal((await wa2).team.id, T.id);

  // 后台能看到每队的队员账号
  const adm = await opened();
  const wadm = adm.next((m) => m.t === 'admin', '后台');
  adm.send({ t: 'hello', role: 'admin', key: KEY });
  const snap = await wadm;
  assert.equal(snap.acct, '答题系统');
  assert.deepEqual(snap.teams.find((x) => x.id === T.id).members.map((x) => x.username).sort(), ['alice', 'bob']);

  // 队友退出：只有他回到登录页，队伍还在
  wb = b.next(isAuth(/已退出队伍/), '队友退出');
  const aSeesLeave = a.next((m) => m.t === 'lobby' && m.team.members.length === 1, '队长看到队友退出');
  b.send({ t: 'teamLeave' });
  await wb;
  await aSeesLeave;
  // 退出后可以加入别的队：carol 现在能用邀请码进来
  wc = c.next((m) => m.t === 'welcome', 'carol 补位');
  c.send({ t: 'hello', role: 'team', cred: T.cred, acct: carolTok });
  assert.equal((await wc).team.id, T.id);

  // 剩下的人都退出、又没有对局记录：队伍解散，同队的所有设备回到登录页
  wc = c.next(isAuth(/已退出队伍/), 'carol 退出');
  c.send({ t: 'teamLeave' });
  await wc;
  const wa = a.next(isAuth(/解散/), '解散');
  const wa2b = a2.next(isAuth(/解散/), '另一台设备也回到登录页');
  const gone = adm.next((m) => m.t === 'admin' && !m.teams.some((x) => x.id === T.id), '后台里队伍消失');
  a.send({ t: 'teamLeave' });
  await Promise.all([wa, wa2b, gone]);

  // 密码只转给答题系统，不落盘
  await new Promise((r) => setTimeout(r, 600));
  const saved = fs.readdirSync(DIR, { recursive: true }).map((f) => path.join(DIR, String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const u of Object.values(USERS)) assert.ok(!saved.includes(u.pw), '数据目录里出现了密码');
  for (const x of [a, a2, b, c, d, adm]) x.close();
});

test('账号模式：答题系统连不上时给出提示，不当成密码错', async () => {
  const e = await opened();
  site.down = true;
  try {
    const w = e.next(isAuth(/连不上/), '答题系统故障');
    e.send({ t: 'hello', role: 'team', acctUser: 'alice', acctPass: 'pw-alice-123' });
    await w;
  } finally {
    site.down = false;
  }
  const ok = e.next((m) => m.t === 'acct', '恢复后能登录');
  e.send({ t: 'hello', role: 'team', acctUser: 'alice', acctPass: 'pw-alice-123' });
  await ok;
  e.close();
});

test('子路径：挂在 /card/ 下，页面、脚本、健康检查和 WebSocket 都可用', async () => {
  const get = (p) => fetch(`http://127.0.0.1:${PORT}${p}`, { redirect: 'manual' });
  let r = await get('/card');
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), '/card/');
  r = await get('/card?room=AB12');
  assert.equal(r.headers.get('location'), '/card/?room=AB12');
  for (const p of ['/card/', '/card/screen', '/card/admin', '/card/kb.js', '/card/engine.js', '/card/duo.js', '/card/api/health']) {
    r = await get(p);
    assert.equal(r.status, 200, p);
    await r.arrayBuffer();
  }
  r = await get('/');
  assert.equal(r.status, 200); // 反向代理去掉前缀时照常可用
  await r.arrayBuffer();
  const s = await opened('/card/ws');
  const w = s.next((m) => m.t === 'screen', '大屏');
  s.send({ t: 'hello', role: 'screen' });
  await w;
  s.close();
});

test('页面里不写站点根路径（/xxx），挂到任意子路径下都能用', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dir).filter((x) => /\.(html|js|css)$/.test(x))) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(s, /\b(src|href|action)="\/(?!\/)/, f);
    assert.doesNotMatch(s, /url\(\s*['"]?\/(?!\/)/, f);
    assert.doesNotMatch(s, /['"`]\/(ws|api\/|assets\/|kb\.js|engine\.js|duo\.js|squad\.js|screen|admin)\b/, f);
    assert.doesNotMatch(s, /location\.host\s*\+\s*['"]\//, f);
  }
});

test('浏览器只自动沿用答题系统的同学身份；切换账号不退出答题系统', () => {
  // 取出页面里的登录状态代码，配一个假的 localStorage 来跑
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const a = src.indexOf('const store = {');
  const b = src.indexOf('\n};\n', src.indexOf('const Acct = {')) + 4;
  assert.ok(a > 0 && b > a, '找不到页面里的登录状态代码');
  const mem = new Map();
  const ls = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const Acct = new Function('localStorage', src.slice(a, b) + '\nreturn Acct;')(ls);
  const J = JSON.stringify;
  const cases = [
    ['同学和主持人都登录过：用同学', { ca_sessions: J({ student: { token: 'S1' }, host: { token: 'H1' } }) }, 'S1'],
    ['只有主持人：不沿用', { ca_sessions: J({ host: { token: 'H1' } }), ca_token: 'H1', ca_user: J({ role: 'host' }) }, ''],
    ['旧字段是同学：沿用', { ca_token: 'S2', ca_user: J({ role: 'student' }) }, 'S2'],
    ['旧字段是超管：不沿用', { ca_token: 'O2', ca_user: J({ role: 'owner' }) }, ''],
    ['切换账号后：不再沿用', { ca_sessions: J({ student: { token: 'S1' } }), 'ca.acctSkip': J('S1') }, ''],
    ['卡牌自己的令牌优先', { 'ca.acct': J('OWN'), ca_sessions: J({ student: { token: 'S1' } }) }, 'OWN'],
  ];
  for (const [name, st, want] of cases) {
    mem.clear();
    for (const [k, v] of Object.entries(st)) mem.set(k, v);
    assert.equal(Acct.token(), want, name);
  }
  // 在卡牌登录后按角色写回答题系统的会话；切换账号只清卡牌自己的令牌
  mem.clear();
  Acct.save('T9', { role: 'host', username: 'h' });
  assert.equal(JSON.parse(mem.get('ca_sessions')).host.token, 'T9');
  assert.equal(mem.get('ca_token'), 'T9');
  Acct.drop();
  assert.equal(mem.get('ca.acct'), J(''));
  assert.equal(JSON.parse(mem.get('ca_sessions')).host.token, 'T9');
});
