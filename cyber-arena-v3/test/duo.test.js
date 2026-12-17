// 2V2 组队攻防规则测试（v3.1 保卫服务器）：发牌与抽卡、判定、掩护、集火、持续防御、防火墙、持续效果、八名角色技能、服务器宕机与胜负、隐私
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');
const D = require('../shared/duo.js');

function match(a = ['fox', 'dragon'], b = ['star', 'sun'], opt = {}) {
  return D.create({ mode: opt.mode || 'formal', pool: opt.pool || 'extended', seed: opt.seed || 2468, teams: [{ id: 'A', name: 'A队', cfg: { chars: a } }, { id: 'B', name: 'B队', cfg: { chars: b } }] });
}
let n = 0;
// 指定手牌：h = { atk: [...], def: [...] }
function hand(s, side, seat, h) {
  const ch = s.teams[side].chars[seat];
  const mk = (k) => ({ k, id: `x${side}${seat}_${k}_${++n}` });
  ch.atk = (h.atk || []).map(mk);
  ch.def = (h.def || []).map(mk);
}
const idOf = (s, side, seat, k, z = 'atk') => {
  const c = s.teams[side].chars[seat][z].find((x) => x.k === k);
  assert.ok(c, `手牌中缺少 ${k}`);
  return c.id;
};
function must(r) {
  assert.equal(r.ok, true, r.err);
}
// 一轮：atk = [[队, 座位, 攻击牌, 目标座位]]，def = [[队, 座位, 防御牌或 'off', 保护的座位]]；其余在线队员放弃
function play(s, atk = [], def = []) {
  assert.equal(s.phase, 'attack');
  for (const [side, seat, k, target] of atk) must(D.act(s, side, { kind: 'attack', seat, id: idOf(s, side, seat, k), target, seq: s.seq }));
  passRest(s, 'attack');
  D.step(s);
  assert.equal(s.phase, 'defense');
  for (const [side, seat, k, target] of def) must(D.act(s, side, k === 'off' ? { kind: 'defense', seat, id: 'off', target, seq: s.seq } : { kind: 'defense', seat, id: idOf(s, side, seat, k, 'def'), target, seq: s.seq }));
  passRest(s, 'defense');
  D.step(s);
  assert.equal(s.phase, 'result');
  return s.result;
}
function passRest(s, kind) {
  s.teams.forEach((tm, side) => tm.chars.forEach((ch) => ch.alive && !ch.lock && must(D.act(s, side, { kind, seat: ch.seat, pass: true, seq: s.seq }))));
}
// 进入下一轮的攻击阶段：结算 → 抽卡（超时自动收下一张）→ 攻击
function nextRound(s) {
  assert.equal(s.phase, 'result');
  D.step(s);
  if (s.phase === 'draw') D.step(s);
}
const hpOf = (s, side) => s.teams[side].server.hp;
const ev = (r, side, seat) => r.ev.filter((e) => e.from[0] === side && e.from[1] === seat);

test('建局与发牌：阵容去重补齐、服务器血量为两名角色防线值之和、首轮手牌按风格、第 3 轮抽卡保底 3 级攻击、手牌上限 4', () => {
  assert.deepEqual(D.normLineup(['fox', 'fox']), ['fox', 'dragon']);
  assert.deepEqual(D.normLineup(['xx', 'gpt']), ['fox', 'dragon']);
  assert.deepEqual(D.normLineup(['sun']), ['sun', 'fox']);
  const hp = { fox: 9, crown: 8, tide: 8, star: 9, moon: 9, fan: 9, dragon: 10, sun: 10 };
  const init = { atk: [3, 2], def: [2, 3] };
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const s = D.create({ mode: 'formal', pool: 'extended', seed, teams: [{ name: 'A', cfg: { chars: ['fox', 'crown'] } }, { name: 'B', cfg: { chars: ['dragon', 'star'] } }] });
    for (const tm of s.teams) assert.deepEqual(tm.server, { hp: hp[tm.chars[0].cid] + hp[tm.chars[1].cid], max: hp[tm.chars[0].cid] + hp[tm.chars[1].cid] });
    for (const tm of s.teams)
      for (const ch of tm.chars) {
        assert.equal(ch.max, hp[ch.cid]);
        assert.equal(ch.offer.length, 0, '第 1 轮直接发牌，不抽卡');
        const style = D.BY_ID[ch.cid].style;
        if (init[style]) assert.deepEqual([ch.atk.length, ch.def.length], init[style], ch.cid);
        else assert.equal(ch.atk.length + ch.def.length, 5, '均衡型首轮 5 张');
        assert.ok(ch.atk.every((c) => E.CARDS[c.k].type === 'attack' && E.CARDS[c.k].power < 3), '首轮没有 3 级攻击');
      }
    // 打到第 3 轮的抽卡阶段：每人的候选里保底 1 张 3 级攻击（SSR）
    while (!(s.round === 3 && s.phase === 'draw')) D.step(s);
    const P = E.POOLS.extended;
    for (const tm of s.teams)
      for (const ch of tm.chars) {
        assert.equal(ch.offer.length, D.DRAW_N);
        assert.ok(ch.offer.some((c) => P.high.includes(c.k) && D.rarity(c.k) === 'SSR'), `${ch.cid} 第 3 轮候选应保底 3 级攻击`);
        assert.equal(new Set(ch.offer.map((c) => c.k)).size, ch.offer.length, '三张候选不重样');
        assert.ok(ch.atk.length <= D.HAND_MAX && ch.def.length <= D.HAND_MAX);
      }
  }
  // 扩展卡池辅助发牌：防御手牌里常有能完全防住对手手中攻击的牌
  let solvable = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const s = match(['fox', 'dragon'], ['star', 'sun'], { seed });
    const foeAtk = s.teams[1].chars.flatMap((c) => c.atk.map((z) => z.k));
    if (s.teams[0].chars.some((c) => c.def.some((d) => foeAtk.some((a) => E.eff(d.k, a) === 2)))) solvable++;
  }
  assert.ok(solvable >= 180, `首轮可完全防御的比例过低：${solvable}/200`);
});

test('判定：完全防御 0 伤害且防守方 +1，部分缓解减 1，命中扣全额；攻击方得分等于对方损失', () => {
  const s = match(['crown', 'moon'], ['dragon', 'star']);
  hand(s, 0, 0, { atk: ['a3', 'a7'], def: [] });
  hand(s, 0, 1, { atk: ['a7'], def: [] });
  hand(s, 1, 0, { atk: [], def: ['d3'] });
  hand(s, 1, 1, { atk: [], def: ['d8'] });
  // A0 密码盗用 → B0 一路（B0 自己部署多因素认证：完全防御）；A1 SQL 注入 → B1 一路（B1 立起 WAF 防火墙：部分缓解）
  const r = play(s, [[0, 0, 'a3', 0], [0, 1, 'a7', 1]], [[1, 0, 'd3', 0], [1, 1, 'd8', 1]]);
  const [e1] = ev(r, 0, 0);
  const [e2] = ev(r, 0, 1);
  assert.equal(e1.kind, 'block');
  assert.equal(e1.lost, 0);
  assert.equal(e1.sustain, true, '多因素认证是持续型防御');
  assert.equal(e2.kind, 'mitigate');
  assert.equal(e2.def.wall, true, 'WAF 以防火墙的形式拦截');
  assert.equal(e2.lost, E.CARDS.a7.power - 1);
  assert.equal(hpOf(s, 1), 10 + 9 - (E.CARDS.a7.power - 1), '伤害打在服务器上');
  assert.equal(s.teams[1].chars[1].alive, true, '队员不会下线');
  assert.deepEqual(r.p, [1, 1 - 1], 'A：造成 1 点；B：防住 +1，受损 −1');
  assert.equal(s.teams[1].defOk, 1);
  assert.equal(s.teams[1].mit, 1);
  nextRound(s);
  // 命中：没有防御
  hand(s, 0, 0, { atk: ['a4'], def: [] });
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: [] });
  const r2 = play(s, [[0, 0, 'a4', 1]]);
  assert.equal(ev(r2, 0, 0)[0].kind, 'hit');
  assert.equal(ev(r2, 0, 0)[0].lost, E.CARDS.a4.power);
  assert.deepEqual(r2.p, [E.CARDS.a4.power, -E.CARDS.a4.power]);
});

test('掩护与持续防御：队友的防御牌可以部署在你身上；一张牌挡住两名对手打来的同类攻击；持续到下一轮后失效', () => {
  const s = match(['fox', 'moon'], ['sun', 'fan']);
  hand(s, 0, 0, { atk: ['a3', 'a3', 'a3'], def: [] });
  hand(s, 0, 1, { atk: ['a8', 'a8'], def: [] });
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: ['d3'] });
  // 两人集火 B0，B1 把多因素认证部署到队友 B0 身上：同时挡住密码盗用和弱口令爆破
  const r = play(s, [[0, 0, 'a3', 0], [0, 1, 'a8', 0]], [[1, 1, 'd3', 0]]);
  assert.deepEqual(r.ev.map((e) => e.kind), ['block', 'block']);
  assert.equal(hpOf(s, 1), 19);
  assert.equal(r.p[1], 2);
  assert.equal(s.teams[1].chars[0].active.length, 1, '持续状态挂在被保护的队员身上');
  nextRound(s);
  // 下一轮：持续防御自动生效，不耗牌
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: [] });
  const r2 = play(s, [[0, 0, 'a3', 0]]);
  assert.equal(r2.ev[0].kind, 'active');
  assert.equal(hpOf(s, 1), 19);
  nextRound(s);
  // 再下一轮：已失效
  assert.equal(s.teams[1].chars[0].active.length, 0);
  const r3 = play(s, [[0, 0, 'a3', 0]]);
  assert.equal(r3.ev[0].kind, 'hit');
});

test('集火：同一轮两人从同一路突破，第二击 +1；深海女仆参与集火时 +2', () => {
  const s = match(['fox', 'moon'], ['dragon', 'sun']);
  hand(s, 0, 0, { atk: ['a1'], def: [] });
  hand(s, 0, 1, { atk: ['a2'], def: [] });
  for (const seat of [0, 1]) hand(s, 1, seat, { atk: [], def: [] });
  const r = play(s, [[0, 0, 'a1', 1], [0, 1, 'a2', 1]]);
  assert.equal(r.ev[0].focus, undefined);
  assert.equal(r.ev[1].focus, 1);
  assert.equal(hpOf(s, 1), 20 - 1 - (1 + 1));
  const t = match(['tide', 'moon'], ['dragon', 'sun']);
  hand(t, 0, 0, { atk: ['a1'], def: [] });
  hand(t, 0, 1, { atk: ['a2'], def: [] });
  for (const seat of [0, 1]) hand(t, 1, seat, { atk: [], def: [] });
  const r2 = play(t, [[0, 0, 'a1', 0], [0, 1, 'a2', 0]]);
  assert.equal(r2.ev[1].focus, 2);
  assert.equal(hpOf(t, 1), 20 - 1 - (1 + 2));
});

test('技能：潜入无视部分缓解、龙翼守护一张牌保护两人、流量清洗不对口也减 1', () => {
  const s = match(['fox', 'moon'], ['fan', 'dragon']);
  hand(s, 0, 0, { atk: ['a7'], def: [] });
  hand(s, 0, 1, { atk: ['a7'], def: [] });
  hand(s, 1, 0, { atk: [], def: ['d8'] });
  hand(s, 1, 1, { atk: [], def: ['d8'] });
  // 潜入：WAF 防火墙只能缓解 SQL 注入，对玄夜知狐无效；对月律奏者照常减 1
  const r = play(s, [[0, 0, 'a7', 0], [0, 1, 'a7', 1]], [[1, 0, 'd8', 0], [1, 1, 'd8', 1]]);
  assert.equal(ev(r, 0, 0)[0].stealth, true);
  assert.equal(ev(r, 0, 0)[0].lost, E.CARDS.a7.power);
  assert.equal(ev(r, 0, 1)[0].lost, E.CARDS.a7.power - 1);
  nextRound(s);
  // 龙翼守护：白龙司书把多因素认证部署在自己身上，队友也被保护
  hand(s, 0, 0, { atk: ['a3'], def: [] });
  hand(s, 0, 1, { atk: ['a8'], def: [] });
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: ['d3'] });
  const r2 = play(s, [[0, 0, 'a3', 0], [0, 1, 'a8', 1]], [[1, 1, 'd3', 1]]);
  assert.deepEqual(r2.ev.map((e) => e.kind), ['block', 'block']);
  assert.equal(r2.ev[0].def.wing, true);
  nextRound(s);
  // 流量清洗：青岚雅士部署了不对口的防御，仍减 1
  hand(s, 0, 0, { atk: ['a4'], def: [] });
  hand(s, 0, 1, { atk: [], def: [] });
  hand(s, 1, 0, { atk: [], def: ['d2'] });
  hand(s, 1, 1, { atk: [], def: [] });
  const hp = hpOf(s, 1);
  assert.equal(s.teams[1].walls.length, 0, '第 1 轮立起的防火墙到第 3 轮已撤下');
  const r3 = play(s, [[0, 0, 'a4', 0]], [[1, 0, 'd2', 0]]);
  assert.equal(r3.ev[0].kind, 'mitigate');
  assert.equal(r3.ev[0].scrub, true);
  assert.equal(hpOf(s, 1), hp - (E.CARDS.a4.power - 1));
});

test('技能：紧急断网每场一次、本轮攻击无效、−1 分、被断网的队员下一轮不能攻击', () => {
  const s = match(['dragon', 'sun'], ['crown', 'star']);
  hand(s, 0, 0, { atk: ['a4', 'a4'], def: [] });
  hand(s, 0, 1, { atk: ['a7', 'a7'], def: [] });
  hand(s, 1, 0, { atk: ['a1'], def: ['d1'] });
  hand(s, 1, 1, { atk: ['a1'], def: [] });
  const r = play(s, [[0, 0, 'a4', 1], [0, 1, 'a7', 1]], [[1, 0, 'off', 1]]);
  assert.deepEqual(r.ev.map((e) => e.kind), ['off', 'off']);
  assert.equal(hpOf(s, 1), 8 + 9);
  assert.equal(r.p[1], -D.OFF_COST);
  assert.equal(s.teams[1].chars[0].off, 0);
  nextRound(s);
  const star = s.teams[1].chars[1];
  assert.deepEqual(star.lock, { pass: true, auto: 'cut' }, '被断网的幻星灵猫本轮自动不攻击');
  assert.equal(D.act(s, 1, { kind: 'attack', seat: 1, id: star.atk[0] && star.atk[0].id, target: 0, seq: s.seq }).ok, false);
  passRest(s, 'attack');
  D.step(s);
  if (s.phase === 'defense') {
    assert.equal(D.act(s, 1, { kind: 'defense', seat: 0, id: 'off', target: 0, seq: s.seq }).ok, false, '断网每场只能用一次');
  }
});

test('技能：情报侦察只有本队看得到；双子从第 2 轮起多补；审慎研判在正式比赛中显示克制提示', () => {
  const s = match(['moon', 'star'], ['fox', 'dragon']);
  const v0 = D.view(s, 0);
  const v1 = D.view(s, 1);
  assert.ok(v0.me.intel.length >= 2 && v0.me.intel.length <= 4);
  assert.ok(v0.me.intel.every((z) => s.teams[1].chars[z.seat].def.some((c) => c.k === z.k)));
  assert.equal(v1.me.intel.length, 0);
  assert.ok(!JSON.stringify(v1).includes('"intel":[{'));
  // 双子：第 2 轮在保底之外多补 1 张（第 2 轮偶数，多补防御）；两类手牌都空了，保底各补 1 张
  const star = s.teams[0].chars[1];
  star.atk = [];
  star.def = [];
  D.step(s);
  D.step(s);
  D.step(s);
  assert.equal(s.round, 2);
  assert.equal(s.phase, 'draw');
  assert.equal(star.atk.length + star.def.length, 3);
  assert.equal(star.def.length, 2);
  assert.equal(star.offer.length, D.DRAW_N, '另外翻开 3 张候选');
  // 审慎研判：正式比赛中带暖阳学者的队伍有提示，对手没有
  const t = match(['sun', 'fox'], ['dragon', 'star']);
  assert.equal(D.view(t, 0).hint, true);
  assert.equal(D.view(t, 1).hint, false);
  assert.equal(D.view(match(['fox', 'crown'], ['dragon', 'star'], { mode: 'training' }), 0).hint, true, '试玩始终有提示');
});

test('服务器宕机与胜负：伤害打在服务器上，队员不下线；服务器血量归零当轮结算后结束，正式胜方 +3；打满轮数比剩余血量', () => {
  const s = match(['crown', 'fox'], ['tide', 'moon']);
  assert.equal(s.teams[1].server.max, 8 + 9);
  s.teams[1].server.hp = 3;
  hand(s, 0, 0, { atk: ['a4', 'a4'], def: [] });
  hand(s, 0, 1, { atk: ['a4'], def: [] });
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: [] });
  const r = play(s, [[0, 0, 'a4', 0], [0, 1, 'a4', 0]]);
  assert.equal(r.ev[0].lost, 2);
  assert.equal(r.ev[1].focus, 1);
  assert.equal(r.ev[1].lost, 1, '扣到 0 为止');
  assert.equal(r.ev[1].down, true);
  assert.equal(hpOf(s, 1), 0);
  assert.ok(s.teams[1].chars.every((c) => c.alive), '队员不会下线');
  assert.equal(r.p[0], 3);
  D.step(s);
  assert.equal(s.phase, 'end', '服务器宕机，结算后结束');
  assert.equal(s.final.win, 0);
  assert.equal(s.final.by, 'down');
  assert.deepEqual(s.final.hp, [17, 0]);
  assert.deepEqual(s.final.bonus, [3, 0]);
  assert.equal(s.final.total[0], s.final.base[0] + 3);
  assert.match(D.view(s, 1).log[0].txt, /己方服务器宕机/);
  // 打满轮数：按服务器剩余血量；试玩不加胜场奖励
  const t = match(['crown', 'fox'], ['tide', 'moon'], { mode: 'training' });
  assert.equal(t.rounds, 3);
  t.teams[1].server.hp = 5;
  while (t.phase !== 'end') D.step(t);
  assert.equal(t.final.by, 'hp');
  assert.equal(t.final.win, 0);
  assert.deepEqual(t.final.bonus, [0, 0]);
});

test('抽卡：第 2 轮起翻开 3 张候选、选 1 张收入手牌；候选只给本队看；手牌满的一类不能选；超时自动收下稀有度最高的一张', () => {
  const s = match(['fox', 'dragon'], ['star', 'sun']);
  assert.equal(s.phase, 'attack', '第 1 轮没有抽卡阶段');
  D.step(s);
  D.step(s);
  D.step(s);
  assert.equal(s.round, 2);
  assert.equal(s.phase, 'draw');
  assert.equal(D.PHASE_NAMES.draw, '抽卡 · 三选一');
  const fox = s.teams[0].chars[0];
  const dragon = s.teams[0].chars[1];
  assert.equal(fox.offer.length, 3);
  // 候选只给本队：对手视图和公开视图里看不到候选的编号和内容
  const ids = s.teams[0].chars.flatMap((c) => c.offer.map((z) => z.id));
  for (const txt of [JSON.stringify(D.view(s, 1)), JSON.stringify(D.publicView(s))]) for (const id of ids) assert.ok(!txt.includes(`"${id}"`));
  assert.equal(D.view(s, 1).op.chars[0].drawing, true);
  assert.deepEqual(D.view(s, 0).me.chars[0].offer.map((z) => z.id), fox.offer.map((z) => z.id));
  // 手牌满的一类不能选
  fox.offer = [{ k: 'a12', id: 'o1' }, { k: 'd1', id: 'o2' }, { k: 'a1', id: 'o3' }];
  fox.atk = ['a1', 'a2', 'a3', 'a4'].map((k, i) => ({ k, id: 'h' + i }));
  assert.equal(D.act(s, 0, { kind: 'draw', seat: 0, id: 'o1', seq: s.seq }).ok, false, '攻击手牌已满');
  assert.equal(D.act(s, 0, { kind: 'draw', seat: 0, id: 'zz', seq: s.seq }).ok, false, '只能选翻开的候选');
  assert.equal(D.act(s, 0, { kind: 'attack', seat: 0, pass: true, seq: s.seq }).ok, false, '抽卡阶段不能出攻击牌');
  must(D.act(s, 0, { kind: 'draw', seat: 0, id: 'o2', seq: s.seq }));
  // 白龙司书超时：自动收下稀有度最高的一张
  dragon.offer = [{ k: 'a1', id: 'p1' }, { k: 'd3', id: 'p2' }, { k: 'a3', id: 'p3' }];
  dragon.atk = [];
  dragon.def = [];
  const before = fox.def.length;
  D.step(s);
  assert.equal(s.phase, 'attack');
  assert.equal(fox.def.length, before + 1);
  assert.ok(fox.def.some((c) => c.id === 'o2'));
  assert.deepEqual(dragon.def.map((c) => c.id), ['p2'], 'SSR 的多因素认证');
  assert.ok(s.teams[0].chars.every((c) => c.offer.length === 0), '没选的候选作废');
  assert.deepEqual(s.deals[s.deals.length - 1].p.filter((x) => x[0] === 0), [[0, 0, 'd1'], [0, 1, 'd3']], '抽卡结果记录在案，可复核');
  // 稀有度：攻击按强度，防御按覆盖面
  assert.deepEqual(['a1', 'a3', 'a12', 'd1', 'd2', 'd3', 'd8'].map(D.rarity), ['R', 'SR', 'SSR', 'R', 'SR', 'SSR', 'SSR']);
  // 候选都放不进手牌时自动跳过
  const t = match();
  while (t.phase !== 'draw') D.step(t);
  const c = t.teams[0].chars[0];
  c.offer = [{ k: 'a1', id: 'q1' }];
  c.atk = ['a1', 'a2', 'a3', 'a4'].map((k, i) => ({ k, id: 'f' + i }));
  c.lock = null;
  D.autoLock(t);
  assert.deepEqual(c.lock, { auto: 'full' });
});

test('防火墙：部署后立在本队服务器前，两路都护住，本轮和下一轮都在，只缓解它能拦的攻击', () => {
  const s = match(['moon', 'star'], ['sun', 'dragon']);
  hand(s, 0, 0, { atk: ['a7', 'a10'], def: [] });
  hand(s, 0, 1, { atk: ['a9', 'a4'], def: [] });
  hand(s, 1, 0, { atk: [], def: ['d8'] });
  hand(s, 1, 1, { atk: [], def: [] });
  // 暖阳学者把防火墙立在自己这一路，队友那一路也被护住
  const r = play(s, [[0, 0, 'a7', 0], [0, 1, 'a9', 1]], [[1, 0, 'd8', 0]]);
  assert.deepEqual(r.ev.map((e) => [e.kind, !!(e.def && e.def.wall), e.lost]), [['mitigate', true, 1], ['mitigate', true, 1]]);
  assert.deepEqual(s.teams[1].walls.map((w) => [w.c.k, w.lane, w.until]), [['d8', 0, 2]]);
  assert.deepEqual(r.deployed[1], [{ seat: 0, target: 0, k: 'd8', wall: true }]);
  const pub = D.publicView(s);
  assert.deepEqual(pub.teams[1].walls, [{ k: 'd8', by: 0, lane: 0, from: 1, until: 2 }], '防火墙摆在场上，大屏也看得到');
  nextRound(s);
  // 第 2 轮：不用再出牌，墙还在；越权访问不在 WAF 的拦截范围内
  hand(s, 1, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: [] });
  const r2 = play(s, [[0, 0, 'a10', 1], [0, 1, 'a4', 0]]);
  assert.deepEqual(r2.ev.map((e) => [e.kind, e.lost]), [['mitigate', 0], ['hit', 2]]);
  nextRound(s);
  assert.equal(s.teams[1].walls.length, 0, '第 3 轮撤下');
});

test('持续效果：勒索软件命中后之后 2 轮各 −1，部署离线备份清除；被缓解或已有对口防御的不会留下；DDoS 下一轮再 −1', () => {
  const s = match(['crown', 'moon'], ['sun', 'dragon']);
  hand(s, 0, 0, { atk: ['a12', 'a12', 'a12'], def: [] });
  hand(s, 0, 1, { atk: ['a9'], def: [] });
  for (const seat of [0, 1]) hand(s, 1, seat, { atk: [], def: [] });
  const r = play(s, [[0, 0, 'a12', 0], [0, 1, 'a9', 1]]);
  assert.deepEqual(r.ev.map((e) => [e.lost, e.linger]), [[3, '文件加密'], [2, '流量冲击']]);
  assert.deepEqual(s.teams[1].status.map((z) => [z.k, z.left, z.src]), [['a12', 2, 0], ['a9', 1, 0]]);
  assert.equal(r.tick.length, 0, '命中当轮不发作');
  assert.equal(hpOf(s, 1), 20 - 5);
  assert.deepEqual(D.view(s, 0).op.status.map((z) => [z.name, z.left, z.src]), [['文件加密', 2, 'me'], ['流量冲击', 1, 'me']]);
  // 持续效果的内部编号和卡牌实例共用计数器，不能出现在对手区域（联机测试的隐私检查也查这一点）
  assert.ok(!JSON.stringify(D.view(s, 0).op).includes('"id"'), '对手区域的持续效果不带内部编号');
  assert.ok(!JSON.stringify(D.publicView(s)).includes('"id":"z'), '公开视图的持续效果不带内部编号');
  nextRound(s);
  // 第 2 轮：两个持续效果都发作，攻击方得分
  for (const seat of [0, 1]) hand(s, 1, seat, { atk: [], def: [] });
  hand(s, 0, 0, { atk: [], def: [] });
  hand(s, 0, 1, { atk: [], def: [] });
  const r2 = play(s);
  assert.deepEqual(r2.tick.map((t) => [t.k, t.lost, t.left]), [['a12', 1, 1], ['a9', 1, 0]]);
  assert.deepEqual(r2.p, [2, -2]);
  assert.equal(hpOf(s, 1), 20 - 7);
  assert.deepEqual(s.teams[1].status.map((z) => z.k), ['a12']);
  nextRound(s);
  // 第 3 轮：部署离线备份（哪一路都行）就清除加密；没有来袭的攻击也能部署
  hand(s, 0, 0, { atk: [], def: [] });
  hand(s, 1, 1, { atk: [], def: ['d9'] });
  assert.equal(s.phase, 'attack');
  passRest(s, 'attack');
  D.step(s);
  assert.equal(s.teams[1].chars[1].lock, null, '有能清除持续效果的牌，不自动跳过防御阶段');
  assert.ok(s.teams[1].chars[0].lock, '没有对口的牌，自动跳过');
  must(D.act(s, 1, { kind: 'defense', seat: 1, id: idOf(s, 1, 1, 'd9', 'def'), target: 1, seq: s.seq }));
  D.step(s);
  assert.deepEqual(s.result.tick.map((t) => [t.k, t.cure, t.lost]), [['a12', 'd9', 0]]);
  assert.equal(s.teams[1].status.length, 0);
  assert.equal(s.teams[1].cured, 1);
  assert.equal(hpOf(s, 1), 20 - 7);
  nextRound(s);
  // 被缓解的不留下；本轮已经打出对口防御（哪一路都行）的也不留下
  hand(s, 0, 0, { atk: ['a12'], def: [] });
  hand(s, 0, 1, { atk: ['a12'], def: [] });
  hand(s, 1, 0, { atk: [], def: ['d11'] });
  hand(s, 1, 1, { atk: [], def: [] });
  const r4 = play(s, [[0, 0, 'a12', 0]], [[1, 0, 'd11', 0]]);
  assert.equal(r4.ev[0].kind, 'mitigate');
  assert.equal(s.teams[1].status.length, 0, '被补丁缓解，没有留下加密');
  const t = match(['crown', 'moon'], ['sun', 'star']); // 不带白龙司书：她的防御两路都护住
  hand(t, 0, 0, { atk: ['a12'], def: [] });
  hand(t, 0, 1, { atk: [], def: [] });
  hand(t, 1, 0, { atk: [], def: [] });
  hand(t, 1, 1, { atk: [], def: ['d9'] });
  t.teams[1].chars[1].lock = null;
  const r5 = play(t, [[0, 0, 'a12', 0]], [[1, 1, 'd9', 1]]);
  assert.equal(r5.ev[0].kind, 'hit', '离线备份部署在另一路，没挡住这一击');
  assert.equal(t.teams[1].status.length, 0, '但有离线备份，加密留不下来');
});

test('校验：替队员行动要给出座位；重复提交、过期阶段、跨阶段出牌被拒绝；意向只给本队看', () => {
  const s = match();
  const a = s.teams[0].chars[0].atk[0];
  assert.equal(D.act(s, 0, { kind: 'attack', id: a.id, target: 0, seq: s.seq }).ok, false);
  assert.equal(D.act(s, 0, { kind: 'defense', seat: 0, pass: true, seq: s.seq }).ok, false);
  assert.equal(D.act(s, 0, { kind: 'attack', seat: 0, id: a.id, target: 5, seq: s.seq }).ok, false);
  must(D.act(s, 0, { kind: 'aim', seat: 0, id: a.id, target: 1 }));
  assert.deepEqual(D.view(s, 0).me.chars[0].aim, { id: a.id, target: 1 });
  assert.ok(!('aim' in D.view(s, 1).op.chars[0]), '对手看不到意向');
  must(D.act(s, 0, { kind: 'attack', seat: 0, id: a.id, target: 1, seq: s.seq }));
  assert.equal(D.act(s, 0, { kind: 'attack', seat: 0, pass: true, seq: s.seq }).ok, false);
  assert.equal(D.act(s, 0, { kind: 'attack', seat: 1, pass: true, seq: s.seq - 1 }).ok, false);
  assert.equal(D.view(s, 1).op.chars[0].locked, true);
});

test('隐私：队伍视图不含对手手牌和防御选择；公开视图不含任何手牌', () => {
  const s = match();
  const v = D.view(s, 1);
  assert.equal(v.op.chars[0].atk, undefined);
  assert.equal(v.op.chars[0].def, undefined);
  assert.equal(typeof v.op.chars[0].counts.atk, 'number');
  assert.equal(v.seed, undefined);
  assert.equal(v.rng, undefined);
  const mine = new Set(s.teams[0].chars.flatMap((c) => c.atk.concat(c.def).map((z) => z.id)));
  const txt = JSON.stringify(v);
  for (const id of mine) assert.ok(!txt.includes(`"${id}"`), '对手视图泄露了手牌编号');
  const pub = JSON.stringify(D.publicView(s));
  for (const id of mine) assert.ok(!pub.includes(`"${id}"`), '公开视图泄露了手牌编号');
  // 防御阶段：对手的防御选择在结算前不可见
  passRest(s, 'attack');
  s.teams[0].chars[0].atk = [{ k: 'a3', id: 'pa' }];
  s.teams[0].chars[0].lock = null;
  must(D.act(s, 0, { kind: 'attack', seat: 0, id: 'pa', target: 0, seq: s.seq }));
  D.step(s);
  if (s.phase === 'defense') {
    const d = s.teams[1].chars[0].def[0];
    if (d) {
      must(D.act(s, 1, { kind: 'defense', seat: 0, id: d.id, target: 0, seq: s.seq }));
      assert.ok(!JSON.stringify(D.view(s, 0)).includes(`"${d.id}"`));
    }
  }
});

test('随机对局压力测试：AI 对打 + 随机超时、三种卡池，状态始终一致、可序列化', () => {
  const ids = D.ROSTER.map((r) => r.id);
  for (let g = 0; g < 300; g++) {
    const a = [ids[g % 8], ids[(g + 3) % 8]];
    const b = [ids[(g * 5 + 1) % 8], ids[(g * 5 + 6) % 8]];
    let s = D.create({ mode: g % 4 ? 'formal' : 'training', pool: ['classic', 'extended', 'ai'][g % 3], seed: g + 11, teams: [{ name: 'A', cfg: { chars: a } }, { name: 'B', cfg: { chars: b } }] });
    let guard = 0;
    while (s.phase !== 'end' && guard++ < 100) {
      for (let side = 0; side < 2; side++)
        for (let seat = 0; seat < 2; seat++) {
          if ((g + seat + guard) % 7 === 0) continue; // 偶尔有人超时
          const x = D.aiAct(s, side, seat);
          if (x) must(D.act(s, side, Object.assign(x, { seq: s.seq })));
        }
      D.step(s);
      s = JSON.parse(JSON.stringify(s)); // 断点恢复
      for (const tm of s.teams) {
        assert.ok(tm.server.hp >= 0 && tm.server.hp <= tm.server.max);
        assert.ok(tm.status.every((z) => z.left >= 1 && z.left <= 2));
        for (const ch of tm.chars) {
          assert.equal(ch.alive, true);
          assert.ok(ch.atk.length <= D.HAND_MAX && ch.def.length <= D.HAND_MAX);
          if (s.phase !== 'draw') assert.equal(ch.offer.length, 0);
        }
      }
    }
    assert.equal(s.phase, 'end');
    const f = s.final;
    for (const i of [0, 1]) assert.equal(f.total[i], f.base[i] + f.bonus[i]);
    assert.equal(f.base[0], s.history.reduce((t, h) => t + h.p[0], 0));
    assert.ok(s.history.length >= 1 && s.history.length <= s.rounds);
    assert.deepEqual(f.hp, s.history[s.history.length - 1].hp);
    if (f.by === 'down') assert.ok(f.hp.includes(0));
  }
});
