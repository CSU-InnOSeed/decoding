/* 前端的回归检查（静态读取页面脚本和样式，不启动浏览器）：
   抽卡翻牌的换面时机、选角画面不自动做动作、对战里出牌亮相（螺旋升空 + 烟花）排在攻击动作之前，
   观战席与席位、大厅只组队、取消房间、开赛选角 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
// 取某个选择器单独成条的规则体（不算 ".a,.b{" 这种合写）；同一选择器有多条时，取含 has 的那条
const rule = (css, sel, has = '') => {
  const re = new RegExp('(?:^|[}\\n])' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}', 'g');
  const body = [...css.matchAll(re)].map((m) => m[1]).find((b) => b.includes(has));
  assert.ok(body !== undefined, `找不到样式 ${sel}${has ? `（含 ${has}）` : ''}`);
  return body;
};
const keyframes = (css, name) => {
  const i = css.indexOf(`@keyframes ${name}{`);
  assert.ok(i >= 0, `找不到 @keyframes ${name}`);
  let depth = 0;
  for (let j = i; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}' && --depth === 0) return css.slice(i, j + 1);
  }
  throw new Error('keyframes 没有闭合');
};

test('抽卡翻牌：转到 90° 时用 visibility 换面，和翻转动画同时长、同延迟', () => {
  const css = read('squad.css');
  const timing = (body, name) => {
    const m = body.match(new RegExp(`${name} ([\\d.]+s) .*?(calc\\(.*?var\\(--el\\)\\))`));
    assert.ok(m, `${name} 的动画声明格式不对：${body}`);
    return [m[1], m[2]];
  };
  const flip = timing(rule(css, '.gx-flip', 'gxFlip'), 'gxFlip');
  assert.deepStrictEqual(timing(rule(css, '.gx-front', 'gxFaceF'), 'gxFaceF'), flip, '卡面换面要和翻转同步');
  assert.deepStrictEqual(timing(rule(css, '.gx-back', 'gxFaceB'), 'gxFaceB'), flip, '普通背面按时换面');
  assert.deepStrictEqual(timing(rule(css, '.gx-pick.r-SSR .gx-back', 'gxFaceB'), 'gxFaceB'), flip, 'SSR 背面蓄力时也要按时换面');
  assert.match(rule(css, '.gx-back', 'gxFaceB'), /visibility:hidden/, '不播动画时（已翻开、减少动效）背面隐藏');

  // 翻转在哪个关键帧转到 90°，换面就在哪个关键帧
  const at90 = keyframes(css, 'gxFlip').match(/(\d+(?:\.\d+)?)%\{transform:rotateY\(90deg\)/);
  assert.ok(at90, 'gxFlip 要有一个 rotateY(90deg) 的关键帧');
  const showF = keyframes(css, 'gxFaceF').match(/(\d+(?:\.\d+)?)%,100%\{visibility:visible\}/);
  const showB = keyframes(css, 'gxFaceB').match(/(\d+(?:\.\d+)?)%,100%\{visibility:hidden\}/);
  assert.strictEqual(showF && showF[1], at90[1]);
  assert.strictEqual(showB && showB[1], at90[1]);

  assert.match(css, /\.sq-gacha\.shown \.gx-back,\.sq-gacha\.shown \.gx-front,\.sq-gacha\.shown \.gx-pick:after\{animation:none\}/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{[^@]*\.gx-front[^@]*animation:none!important/);
});

test('选角画面：3D 模型出场只站着展示，不自动做动作', () => {
  const src = read('avatar3d.js');
  const i = src.indexOf('  onReady(actor) {');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\n  }\n', i));
  assert.doesNotMatch(body, /\.act\(/, 'onReady 里不再触发动作');
});

test('出牌亮相：卡牌螺旋升空、到顶放烟花，排在攻击 / 施法动作之前，关掉特效时不播', () => {
  const js = read('squad.js');
  const show = js.slice(js.indexOf('function cardShow('), js.indexOf('async function playSettle('));
  assert.match(show, /if \(!fxOn\(\) \|\| S\.skip/, '特效关闭、减少动效或跳过演出时直接出招');
  assert.match(show, /fireworks\(/);
  assert.match(show, /A\.SFX\.firework\(/);

  const settle = js.slice(js.indexOf('async function playSettle('), js.indexOf('// ③ 持续效果'));
  const cast = settle.indexOf('await cardShow(fk, e.card');
  assert.ok(cast > 0 && cast < settle.indexOf('await S.stage.shot('), '攻击牌先亮相，再出招');
  const fnShow = settle.indexOf("cardShow(f.from + f.seat, f, { fn: true");
  assert.ok(fnShow > 0 && fnShow < settle.indexOf('S.stage.spell(f.from + f.seat'), '对手的功能牌先亮相，再施法');
  assert.match(js, /cardShow\(key, x, \{ fn: true \}\)\.then\(\(\) => S\.stage && S\.stage\.spell\(/, '自己用出功能牌时先亮相，再施法');

  const css = read('squad.css');
  assert.match(css, /\.cs-front \.gc-face:after[^{]*\{display:none\}/, '飞起的卡牌不带 SSR 扫光层（部分浏览器会穿过背面）');
  assert.match(read('index.html'), /\n  firework\(r\) \{/);
});

/* ================= 组队 · 观战席（2–3 人一队：两人上场，第三人观战、记录牌情） ================= */
test('观战席：只能看不能出牌；上场队员能操作自己和队友空出来的位置；没占座位的设备只能看', () => {
  const src = read('squad.js');
  const m = src.match(/ {2}function canAct\(seat\) \{[\s\S]*?\n {2}\}/);
  assert.ok(m, '找不到 canAct');
  const make = (you, seats, local = false, cup = false) => new Function('S', 'isLocal', `${m[0]}\nreturn canAct;`)({ you, seats, cup }, () => local);
  assert.equal(make(0, [true, false, false], false, true)(1), false, '邀请赛不能代打队友空位');
  assert.equal(make(2, [true, false, true])(1), false, '观战席不能代打空位（要先顶替上场）');
  assert.equal(make(2, [true, true, true])(0), false);
  assert.equal(make(-1, [false, false, false])(0), false, '没占座位只能看');
  const a = make(0, [true, false, false]);
  assert.equal(a(0), true);
  assert.equal(a(1), true, '队友位置空着时上场队员可以代打');
  assert.equal(make(0, [true, true, false])(1), false, '队友的设备坐着时不能替他操作');
  assert.equal(make(-1, [false, false, false], true)(1), true, '离线人机练习两名队员都能操作');
});

test('观战记录：输入框挂在页面上、不随对局重绘；只发 note 消息给服务器；大屏和管理台不渲染记录', () => {
  const src = read('squad.js');
  const composer = src.slice(src.indexOf('  function composer(on)'), src.indexOf('  function sendNote()'));
  assert.match(composer, /doc\.body\.appendChild\(el\)/, '输入框要挂在 body 上，打字（含中文输入法）不被重绘打断');
  assert.match(composer, /maxlength="120"/);
  const send = src.slice(src.indexOf('  function sendNote()'), src.indexOf('  /* ================= 出牌记录'));
  assert.match(send, /isWatch\(\)/, '只有观战席能记');
  assert.match(send, /A\.Net\.send\(\{ t: 'note', room: C\.room\.id, text \}\)/);
  assert.match(send, /< 800/, '和服务器一样限速');
  // 只有本队的对局消息带 notes；大屏、管理台页面都不碰
  assert.match(src, /takeNotes\(m, sameMatch\)/);
  for (const f of ['screen.html', 'admin.html']) assert.doesNotMatch(read(f), /notes/, `${f} 不应出现观战记录`);
});

test('大厅只组队、占席位：不选角色、不锁阵容；观战席要等队员 A、B 都由队友的设备坐下才开放', () => {
  const src = read('squad.js');
  const lobby = src.slice(src.indexOf('  function lobbyPanel('), src.indexOf('  function homePanel('));
  assert.match(lobby, /const canWatch = !seats\[2\] && other\(0\) && other\(1\);/);
  assert.doesNotMatch(lobby, /lineupLock|slotHtml|'pick'/, '大厅里不再有选角和锁阵容');
  assert.match(lobby, /角色在每场比赛开赛后选/);
  assert.doesNotMatch(src, /t: 'lineup'|t: 'lineupLock'/, '前端不再发大厅选角 / 锁阵容消息');
  const index = read('index.html');
  assert.doesNotMatch(index, /cfgLock|赛前配置/);
  assert.doesNotMatch(index, /请先锁定左侧 2V2 阵容/);
});

test('等待对手时「取消房间」直接通知服务器（大厅里还不是联机对局，不能走 leave）', () => {
  const index = read('index.html');
  const box = index.slice(index.indexOf('} else if (L.waitRoom) {'), index.indexOf('} else {', index.indexOf('} else if (L.waitRoom) {')));
  assert.match(box, /btn\('取消房间', 'roomCancel'\)/);
  assert.match(index, /case 'roomCancel': Net\.send\(\{ t: 'room\.leave' \}\); break;/);
});

test('开赛选角：选角阶段单独一页；只发 pick 操作；对手只看确认进度；揭晓阵容后再进第 1 轮', () => {
  const src = read('squad.js');
  const render = src.slice(src.indexOf('  function renderGame() {'), src.indexOf('  function renderGame() {') + 400);
  assert.ok(render.indexOf("if (v.phase === 'pick') return renderPick(v);") >= 0 && render.indexOf("if (v.phase === 'pick') return renderPick(v);") < render.indexOf('chooseSeat(v)'), '选角阶段双方还没有角色，要在 chooseSeat 之前单独渲染');
  const send = src.slice(src.indexOf('  function sendPick('), src.indexOf('  function pickInfo('));
  assert.match(send, /!canAct\(seat\)/, '观战席和没有席位的设备不能选');
  assert.match(send, /action: \{ kind: 'pick', seat, cid \}/);
  assert.doesNotMatch(src, /op\.pick\.cid|op\.pick && v\.op\.pick\.cid/, '前端不读对手选角阶段的角色');
  const op = src.slice(src.indexOf('  function opSlot('), src.indexOf('  function pickClaim('));
  assert.doesNotMatch(op, /cid/, '对手的位置只画确认进度');
  const reveal = src.slice(src.indexOf("if (prev.phase === 'pick') {"), src.indexOf("if (prev.phase === 'pick') {") + 400);
  assert.match(reveal, /lineupReveal\(v\)\.then\(/, '选角结束先揭晓阵容');
  assert.match(reveal, /A\.phaseBanner\(c\)/, '揭晓之后再出阶段横幅');
  assert.match(src, /const step = fresh \|\| prev\.seq !== v\.seq \|\| prev\.phase !== v\.phase;/, '换阶段一定算新的一步（选角结束时 seq 不变也能揭晓）');
  const needs = src.slice(src.indexOf('  function needsMe(v) {'), src.indexOf('  function needsMe(v) {') + 500);
  assert.match(needs, /v\.phase === 'pick'/, '选角阶段还没确认的位置要提醒');
  const screen = read('screen.html');
  assert.match(screen, /if \(v\.phase === 'pick'\) return setHTML\(el, `\$\{esc\(tm\.name\)\} · 选择角色中`\);/, '大屏聚焦：选角阶段不显示服务器宕机');
  assert.match(screen, /duo && tm\.server && v\.phase !== 'pick'/, '大屏对局卡片：选角阶段不画服务器血条');
  assert.match(screen, /'角色揭晓前保密'/);
});

test('登录握手带上本页面的设备码和上次的席位；被别的页面顶替（关闭码 4001）后不再自动重连', () => {
  const html = read('index.html');
  const logins = (html.match(/\{ t: 'hello', role: 'team', [^}]*\}/g) || []).filter((h) => /token|name, code|cred|acctUser/.test(h));
  assert.equal(logins.length, 4, '自动重连 + 三种登录方式');
  for (const h of logins) assert.match(h, /dev: devKey\(\), seat: seatPref\(\)/, h);
  const dev = html.slice(html.indexOf('function devKey()'), html.indexOf('function seatPref()'));
  assert.match(dev, /tabStore\.get\('ca\.dev'\)/, '设备码存在标签页自己的会话里：同一浏览器两个标签页算两台设备');
  const i = html.indexOf('ws.onclose = (e) =>');
  const close = html.slice(i, html.indexOf('this.retry();', i));
  assert.match(close, /e\.code === 4001[\s\S]*?return;/, '4001 要在重连之前返回');
});

test('选角重连等待当前连接的本局首帧，迟到的旧连接消息不放行操作', () => {
  const page = read('index.html');
  const src = page.slice(page.indexOf('const Net = {'), page.indexOf('function netState()'));
  const sent = [];
  const net = require('node:vm').runInNewContext(src + '\nNet', {
    C: { net: {} }, clearTimeout() {}, wsUrl() {}, netState() {}, toast() {}, onServer() {},
    WebSocket: class {
      constructor() { this.readyState = 1; }
      send(data) { sent.push(JSON.parse(data)); }
    },
  });
  const action = { t: 'act', room: 'r1', action: { kind: 'pick' } };
  const sync = (ws, id) => ws.onmessage({ data: JSON.stringify({ t: 'match', room: { id } }) });
  net.connect();
  const old = net.ws;
  sync(old, 'r1');
  assert.equal(net.send(action), true);
  net.connect();
  assert.equal(net.send({ t: 'hello' }), true);
  assert.equal(net.send(action), false);
  sync(old, 'r1');
  assert.equal(net.send(action), false);
  sync(net.ws, 'r2');
  assert.equal(net.send(action), false);
  sync(net.ws, 'r1');
  assert.equal(net.send(action), true);
  assert.deepEqual(sent.map((o) => o.t), ['act', 'hello', 'act']);
});
