// 挂到答题系统下的验收：用一个模拟的答题系统账号接口（登录、查询本人），真实启动卡牌服务器
// 覆盖：账号密码登录、令牌续用、建队、邀请码加入、每队最多三个账号、只带队伍令牌不能进队、退出与解散、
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
  dave: { id: 14, pw: 'pw-dave-123', nickname: '大卫', className: '二班', role: 'student' },
  eve: { id: 15, pw: 'pw-eve-123', nickname: '伊芙', className: '三班', role: 'student' },
  finn: { id: 16, pw: 'pw-finn-123', nickname: '芬恩', className: '三班', role: 'student' },
  gina: { id: 17, pw: 'pw-gina-123', nickname: '吉娜', className: '三班', role: 'student' },
  root: { id: 1, pw: 'pw-root-123', nickname: '超管', className: '', role: 'owner' },
  hal: { id: 2, pw: 'pw-hal-123', nickname: '主持人甲', className: '', role: 'host' },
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
  assert.equal(login.fmt, 'duo', '账号登录页收到当前赛制');
  assert.equal(login.acct.user, null);
  assert.equal(login.acct.label, '答题系统');
  assert.equal(login.acct.max, 3);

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

  // 第三人自动观战，第四人不能加入。
  const third = await opened();
  const joined = third.next((m) => m.t === 'lobby' && m.team.id === T.id, '第三人进入观战席');
  third.send({ t: 'hello', role: 'team', acctUser: 'dave', acctPass: USERS.dave.pw, cred: T.cred });
  const spectator = await joined;
  assert.equal(spectator.seat, 2);
  assert.deepEqual(spectator.seats, [true, true, true]);
  assert.deepEqual(spectator.seatNames, [USERS.alice.nickname, USERS.bob.nickname, USERS.dave.nickname]);
  const c = await opened();
  let wc = c.next((m) => m.t === 'auth' && m.acct.user, 'carol 登录');
  c.send({ t: 'hello', role: 'team', acctUser: 'carol', acctPass: 'pw-carol-123' });
  await wc;
  const carolTok = c.last.acct.token;
  wc = c.next(isAuth(/每队最多三个账号/), '满员');
  c.send({ t: 'hello', role: 'team', cred: T.cred, acct: carolTok });
  await wc;
  wc = c.next(isAuth(/队名已被使用/), '重名');
  c.send({ t: 'hello', role: 'team', name: '红队', acct: carolTok });
  await wc;
  wc = c.next(isAuth(/邀请码无效/), '邀请码错');
  c.send({ t: 'hello', role: 'team', cred: 'ZZZZZZ', acct: carolTok });
  await wc;

  const left = third.next(isAuth(/已退出队伍/), '观战员退出');
  third.send({ t: 'teamLeave' });
  await left;
  third.close();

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
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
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
  // 浏览器里登录着的教师账号交给服务器核对是不是管理员（超管排在前面）；本页单独登录过就不带
  const staffCases = [
    ['超管、主持人和同学都登录过', { ca_sessions: J({ student: { token: 'S1' }, host: { token: 'H1' }, owner: { token: 'O1' } }) }, ['O1', 'H1']],
    ['旧字段是超管', { ca_token: 'O2', ca_user: J({ role: 'owner' }) }, ['O2']],
    ['只有同学', { ca_sessions: J({ student: { token: 'S1' } }) }, []],
    ['本页单独登录过', { 'ca.acct': J('OWN'), ca_sessions: J({ owner: { token: 'O1' } }) }, []],
  ];
  for (const [name, st, want] of staffCases) {
    mem.clear();
    for (const [k, v] of Object.entries(st)) mem.set(k, v);
    assert.deepEqual(Acct.staff(), want, name);
  }
  // 管理员账号只写进答题系统的会话，不留作本页的选手登录
  mem.clear();
  Acct.save('T8', { role: 'owner', username: 'o' }, false);
  assert.equal(mem.get('ca.acct'), undefined);
  assert.equal(JSON.parse(mem.get('ca_sessions')).owner.token, 'T8');
  // 在卡牌登录后按角色写回答题系统的会话；切换账号只清卡牌自己的令牌
  mem.clear();
  Acct.save('T9', { role: 'host', username: 'h' });
  assert.equal(JSON.parse(mem.get('ca_sessions')).host.token, 'T9');
  assert.equal(mem.get('ca_token'), 'T9');
  Acct.drop();
  assert.equal(mem.get('ca.acct'), J(''));
  assert.equal(JSON.parse(mem.get('ca_sessions')).host.token, 'T9');
});

test('超级管理员：登录卡牌就是管理台；管理台认浏览器里的答题系统账号，管理口令作应急入口', async () => {
  // 选手页输入超管账号：不建队，转去管理台，并带回令牌（页面存进答题系统的会话，管理台从那里登录）
  const p = await opened();
  const go = p.next((m) => m.t === 'admin.go', '转去管理台');
  p.send({ t: 'hello', role: 'team', acctUser: 'root', acctPass: 'pw-root-123', flow: 1 });
  const g = await go;
  assert.equal(g.user.role, 'owner');
  assert.ok(g.token);
  assert.ok(!p.all.some((m) => m.t === 'welcome' || m.t === 'acct'), '超管不该当选手');

  // 本页没有单独登录、浏览器里登录着超管：自动登录时也转去管理台（staff 里的令牌由服务器核对角色）
  const q = await opened();
  const go2 = q.next((m) => m.t === 'admin.go', '浏览器里登录着超管');
  q.send({ t: 'hello', role: 'team', acct: '', staff: ['bogus', g.token], flow: 1 });
  assert.equal((await go2).token, undefined); // 不是刚输入的账号，不再下发令牌
  // 同学明确输入自己的账号：照常当选手，浏览器里的超管登录不干扰
  const w = q.next((m) => m.t === 'auth' && m.acct && m.acct.user, '同学照常登录');
  q.send({ t: 'hello', role: 'team', acctUser: 'dave', acctPass: 'pw-dave-123', staff: [g.token] });
  assert.equal((await w).acct.user.username, 'dave');

  // 管理台：带着浏览器里的令牌握手，超管直接进入；表头写明是谁，并拿到导出用的票据
  const ad = await opened();
  const hi = ad.next((m) => m.t === 'admin.hi', '管理员身份');
  const snap = ad.next((m) => m.t === 'admin', '后台快照');
  ad.send({ t: 'hello', role: 'admin', accts: ['bogus', g.token], flow: 1 });
  const h = await hi;
  assert.deepEqual(h.who, { username: 'root', nickname: '超管', cls: '', role: '超级管理员' });
  assert.deepEqual((await snap).adminRoles, ['超级管理员']);

  // 导出凭票据；票据不对照样拒绝
  const url = `http://127.0.0.1:${PORT}/card/api/export/board.csv`;
  let r = await fetch(url, { headers: { 'x-admin-ticket': h.ticket } });
  assert.equal(r.status, 200);
  await r.text();
  r = await fetch(url, { headers: { 'x-admin-ticket': 'x' + h.ticket.slice(1) } });
  assert.equal(r.status, 403);
  await r.text();

  // 后台操作记下是谁做的
  const logged = ad.next((m) => m.t === 'admin' && m.audit.some((e) => e.ev === 'admin.settings' && e.by === 'root'), '日志记下操作人');
  ad.send({ t: 'admin.settings', settings: { graceSec: 61 } });
  await logged;

  // 主持人默认不是管理员：管理台不认；在选手页照常登录，不转去管理台
  const hs = await opened();
  hs.send({ t: 'hello', role: 'admin', acctUser: 'hal', acctPass: 'pw-hal-123', flow: 1 });
  await hs.next(isAuth(/不是超级管理员/), '主持人进不了管理台');
  const hp = await opened();
  const hw = hp.next((m) => m.t === 'auth' && m.acct && m.acct.user, '主持人在选手页照常登录');
  hp.send({ t: 'hello', role: 'team', acctUser: 'hal', acctPass: 'pw-hal-123' });
  assert.equal((await hw).acct.user.username, 'hal');

  // 在管理台输入超管账号密码：进入，并下发令牌
  const tok = hs.next((m) => m.t === 'admin.acct', '令牌');
  const hi2 = hs.next((m) => m.t === 'admin.hi', '进入');
  hs.send({ t: 'hello', role: 'admin', acctUser: 'root', acctPass: 'pw-root-123', flow: 1 });
  assert.equal((await tok).user.username, 'root');
  assert.equal((await hi2).who.username, 'root');

  // 没有口令也没有管理员账号：显示登录页，写明能用哪种账号，不算一次试错
  const e = await opened();
  const la = e.next((m) => m.t === 'auth' && m.role === 'admin', '管理台登录页');
  e.send({ t: 'hello', role: 'admin', accts: [], flow: 1 });
  const L = await la;
  assert.equal(L.msg, '');
  assert.deepEqual(L.acct, { label: '答题系统', roles: ['超级管理员'] });

  // 管理口令照常可用（应急）
  const k = await opened();
  const khi = k.next((m) => m.t === 'admin.hi', '口令登录');
  k.send({ t: 'hello', role: 'admin', key: KEY, flow: 1 });
  assert.equal((await khi).who, null);
  for (const x of [p, q, ad, hs, hp, e, k]) x.close();
});

test('管理台队员管理：队员在线与座位、改名、重置邀请码、调队、移出、解散', async () => {
  const adm = await opened();
  const w0 = adm.next((m) => m.t === 'admin', '后台');
  adm.send({ t: 'hello', role: 'admin', key: KEY, flow: 1 });
  await w0;
  const result = (label) => adm.next((m) => m.t === 'admin.result', label);
  const teamIn = (snap, name) => snap.teams.find((t) => t.name === name);
  // 三个同学：伊芙建甲队、芬恩建乙队、吉娜用邀请码加入甲队
  const login = async (name) => {
    const c = await opened();
    const w = c.next((m) => m.t === 'auth' && m.acct && m.acct.user, name + ' 登录');
    c.send({ t: 'hello', role: 'team', acctUser: name, acctPass: USERS[name].pw, flow: 1 });
    await w;
    c.tok = c.last.acct.token;
    return c;
  };
  const eve = await login('eve');
  const finn = await login('finn');
  const gina = await login('gina');
  let w = eve.next((m) => m.t === 'welcome', '甲队建好');
  eve.send({ t: 'hello', role: 'team', name: '队员管理甲', acct: eve.tok });
  const A1 = (await w).team;
  w = finn.next((m) => m.t === 'welcome', '乙队建好');
  finn.send({ t: 'hello', role: 'team', name: '队员管理乙', acct: finn.tok });
  const B1 = (await w).team;
  w = gina.next((m) => m.t === 'welcome', '吉娜加入甲队');
  gina.send({ t: 'hello', role: 'team', cred: A1.cred, acct: gina.tok });
  await w;

  // 后台看到每个队员账号在线、坐在哪个位置
  let snap = await adm.next((m) => m.t === 'admin' && (teamIn(m, '队员管理甲') || {}).members?.length === 2, '甲队两名队员');
  const mem = teamIn(snap, '队员管理甲').members;
  assert.deepEqual(mem.map((x) => [x.username, x.online, x.seat]), [['eve', true, 0], ['gina', true, 1]]);
  assert.ok(mem.every((x) => x.uid));

  // 改名：重名被拒；改成功后队员的大厅跟着变
  let r = result('重名');
  adm.send({ t: 'admin.renameTeam', team: A1.id, name: '队员管理乙' });
  assert.match((await r).err, /队名已被使用/);
  const seen = eve.next((m) => m.t === 'lobby' && m.team.name === '队员管理丙', '队员看到新队名');
  adm.send({ t: 'admin.renameTeam', team: A1.id, name: '队员管理丙' });
  await seen;

  // 重置邀请码：旧码失效，已在队里的账号不受影响
  r = result('重置邀请码');
  adm.send({ t: 'admin.resetCred', team: A1.id });
  assert.match((await r).msg, /新邀请码/);
  snap = await adm.next((m) => m.t === 'admin' && teamIn(m, '队员管理丙') && teamIn(m, '队员管理丙').cred !== A1.cred, '邀请码已换');
  assert.equal(teamIn(snap, '队员管理丙').members.length, 2);

  // 调队：吉娜调到乙队，她在线的设备直接进乙队；满员的队伍调不进去
  const moved = gina.next((m) => m.t === 'welcome' && m.team.id === B1.id, '吉娜进了乙队');
  r = result('调队');
  adm.send({ t: 'admin.moveMember', team: A1.id, uid: mem[1].uid, to: B1.id });
  assert.ok((await r).ok);
  await moved;
  const watcher = await login('dave');
  const seated = watcher.next((m) => m.t === 'lobby' && m.seat === 2, '乙队观战席');
  watcher.send({ t: 'hello', role: 'team', cred: B1.cred, acct: watcher.tok });
  await seated;
  r = result('满员');
  adm.send({ t: 'admin.moveMember', team: A1.id, uid: mem[0].uid, to: B1.id });
  assert.match((await r).err, /每队最多三个账号/);
  const match = watcher.next((m) => m.t === 'match' && m.you === 2, '观战员收到比赛');
  r = result('开赛');
  adm.send({ t: 'admin.match', a: A1.id, b: B1.id, mode: 'formal' });
  assert.ok((await r).ok);
  const { room } = await match;
  assert.deepEqual(room.seatNames, [USERS.finn.nickname, USERS.gina.nickname, USERS.dave.nickname]);
  r = result('管理员让出队员位置');
  adm.send({ t: 'admin.freeSeat', team: B1.id, seat: 0 });
  assert.ok((await r).ok);
  const sub = gina.next((m) => m.t === 'toast' && m.msg.includes('观战席顶替队员 A 上场'), '顶替带昵称');
  watcher.send({ t: 'seat', seat: 0 });
  assert.ok((await sub).msg.includes(USERS.dave.nickname));
  assert.ok(!eve.all.some((m) => m.t === 'match' && m.room.seatNames.includes(USERS.dave.nickname)));
  r = result('终止');
  adm.send({ t: 'admin.abort', room: room.id });
  assert.ok((await r).ok);
  const leave = watcher.next(isAuth(/已退出队伍/), '顶替队员退出');
  watcher.send({ t: 'teamLeave' });
  await leave;
  watcher.close();

  // 移出：吉娜回到建队页并看到原因，乙队只剩芬恩
  const out = gina.next(isAuth(/被管理员移出队伍/), '吉娜被移出');
  adm.send({ t: 'admin.kickMember', team: B1.id, uid: mem[1].uid });
  await out;
  snap = await adm.next((m) => m.t === 'admin' && (teamIn(m, '队员管理乙') || {}).members?.length === 1, '乙队剩一人');
  assert.equal(teamIn(snap, '队员管理乙').members[0].username, 'finn');

  // 解散：没有对局记录的队伍直接删除，队员回到建队页
  const gone = finn.next(isAuth(/已被管理员解散/), '芬恩看到解散');
  adm.send({ t: 'admin.disband', team: B1.id });
  await gone;
  await adm.next((m) => m.t === 'admin' && !teamIn(m, '队员管理乙'), '乙队已删除');
  // 被移出、被解散的同学可以重新建队
  w = gina.next((m) => m.t === 'welcome', '吉娜重新建队');
  gina.send({ t: 'hello', role: 'team', name: '队员管理丁', acct: gina.tok });
  await w;
  for (const x of [adm, eve, finn, gina]) x.close();
});
