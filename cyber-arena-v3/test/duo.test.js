// 2V2 组队攻防规则测试（v3.1 保卫服务器）：发牌与抽卡、判定、掩护、集火、持续防御、防火墙、持续效果、八名角色技能、服务器宕机与胜负、隐私
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');
const D = require('../shared/duo.js');

function match(a = ['fox', 'dragon'], b = ['star', 'sun'], opt = {}) {
  return D.create({ mode: opt.mode || 'formal', pool: opt.pool || 'extended', seed: opt.seed || 2468, pick: opt.pick, funcs: opt.funcs, teams: [{ id: 'A', name: 'A队', cfg: { chars: a } }, { id: 'B', name: 'B队', cfg: { chars: b } }] });
}

test('开赛选角只预填有效且不重复的角色，不发牌、不耗随机数，双方只能看对手的确认进度', () => {
  assert.equal(D.TIMING.pick, 45);
  assert.equal(D.PHASE_NAMES.pick, '选择角色');
  const s = match(['fox', 'fox'], ['无效', 'sun'], { pick: true });
  assert.deepEqual([s.phase, s.round, s.seq], ['pick', 1, 1]);
  assert.deepEqual(s.teams.map((tm) => tm.pick.cid), [['fox', ''], ['', 'sun']]);
  assert.deepEqual(D.waiting(s), [true, true]);
  assert.equal(D.isReady(s), false);
  for (const tm of s.teams) {
    assert.deepEqual(tm.pick.ready, [false, false]);
    assert.deepEqual(tm.server, { hp: 0, max: 0 });
    assert.deepEqual(tm.cfg.chars, []);
    assert.deepEqual(tm.chars, []);
  }
  assert.equal(s.cpStart, undefined);
  assert.equal(s.deals.length, 0);
  assert.match(D.view(s, 0).log[0].txt, /比赛开始，双方选择角色/);
  assert.equal(D.act(s, 0, { kind: 'attack', seat: 0, pass: true }).err, '请先选择角色');
  for (const cid of ['', '无效', 'constructor', ['sun']]) {
    assert.equal(D.act(s, 0, { kind: 'pick', seat: 0, cid }).ok, false);
  }
  assert.equal(D.act(s, 0, { kind: 'pick', seat: 2, cid: 'fox' }).ok, false);
  assert.equal(D.act(s, 0, { kind: 'pick', seat: 1, cid: 'fox' }).err, '队友已经选了这名角色，同队不能重复');
  assert.equal(s.actions.length, 0);
  must(D.act(s, 0, { kind: 'pick', seat: 0, cid: 'tide' }));
  must(D.act(s, 1, { kind: 'pick', seat: 1, cid: 'sun' }));
  for (const side of [0, 1]) {
    const v = D.view(s, side);
    assert.deepEqual(v.me.pick, s.teams[side].pick);
    assert.deepEqual(v.op.pick, { ready: s.teams[1 - side].pick.ready });
    assert.deepEqual(v.me.chars, []);
    assert.deepEqual(v.op.chars, []);
    assert.doesNotMatch(JSON.stringify(v.op), /"cid"|tide|sun/);
  }
  const screen = D.publicView(s);
  assert.deepEqual(screen.teams.map((tm) => tm.pick), [{ ready: [true, false] }, { ready: [false, true] }]);
  assert.doesNotMatch(JSON.stringify(screen), /"cid"|tide|sun/);
  assert.equal(s.rng, s.seed);
});

test('选角确认后可在同一阶段换人，四人确认立即揭晓，同种子同阵容与直接开局的发牌一致', () => {
  const s = match([], [], { pick: true });
  const choose = (side, seat, cid) => must(D.act(s, side, { kind: 'pick', seat, cid, seq: 1 }));
  choose(0, 0, 'tide');
  choose(0, 1, 'dragon');
  assert.deepEqual(D.waiting(s), [false, true]);
  choose(0, 0, 'fox');
  assert.deepEqual(D.view(s, 0).me.pick, { cid: ['fox', 'dragon'], ready: [true, true] });
  choose(1, 1, 'sun');
  assert.equal(D.isReady(s), false);
  choose(1, 0, 'star');
  assert.equal(D.isReady(s), true);
  assert.equal(s.seq, 1);
  assert.deepEqual(s.actions.map((a) => a.cid), ['tide', 'dragon', 'fox', 'sun', 'star']);
  assert.equal(s.rng, s.seed);
  D.step(s);
  const direct = match();
  assert.deepEqual([s.phase, s.seq, s.round], ['attack', 2, 1]);
  for (const k of ['rng', 'uid', 'teams', 'deals', 'cpStart']) assert.deepEqual(s[k], direct[k], k);
  const v = D.view(s, 0);
  for (const tm of [v.me, v.op, ...D.publicView(s).teams]) assert.ok(!('pick' in tm));
  assert.match(v.log[0].txt, /双方阵容揭晓.*第 1 轮发牌完成/);
  assert.equal(D.act(s, 0, { kind: 'pick', seat: 1, cid: 'moon', seq: 1 }).ok, false);
});

test('选角超时优先沿用原角色，再补齐空位，逐人记录，旧对局读档直接继续攻防', () => {
  const s = match(['', 'fox'], ['sun', ''], { pick: true });
  must(D.act(s, 1, { kind: 'pick', seat: 0, cid: 'tide' }));
  D.step(s);
  assert.deepEqual(s.teams.map((tm) => tm.cfg.chars), [D.normLineup(['', 'fox']), D.normLineup(['tide', ''])]);
  assert.deepEqual(s.actions.filter((a) => a.timeout).map((a) => [a.side, a.seat]), [[0, 0], [0, 1], [1, 1]]);
  const log = D.view(s, 1).log.filter((e) => e.txt.includes('选角超时'));
  assert.equal(log.length, 3);
  assert.ok(log.some((e) => e.txt.includes('A队 · 队员 B') && e.txt.includes(D.BY_ID.fox.name)));
  const old = JSON.parse(JSON.stringify(match()));
  assert.equal(old.phase, 'attack');
  assert.deepEqual(D.waiting(old), [true, true]);
  passRest(old, 'attack');
  assert.ok(D.isReady(old));
  D.step(old);
  assert.equal(D.view(old, 1).phase, 'defense');
  assert.ok(D.publicView(old).teams.every((tm) => !('pick' in tm)));
});

let n = 0;
// 指定手牌：h = { atk: [...], def: [...], fn: [...] }
function hand(s, side, seat, h) {
  const ch = s.teams[side].chars[seat];
  const mk = (k) => ({ k, id: `x${side}${seat}_${k}_${++n}` });
  ch.atk = (h.atk || []).map(mk);
  ch.def = (h.def || []).map(mk);
  ch.fn = (h.fn || []).map(mk);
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
  hand(s, 1, 0, {}); // 这一名队员没有普通防御牌和应急响应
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
  const mine = new Set(s.teams[0].chars.flatMap((c) => c.atk.concat(c.def, c.fn).map((z) => z.id)));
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

test('算力按攻击强度在锁定时扣除，防御和不攻击免费，换轮补充且不超上限', () => {
  assert.deepEqual([D.CP_START, D.CP_GAIN, D.CP_MAX], [3, 2, 5]);
  for (const [k, c] of Object.entries(E.CARDS)) assert.equal(D.costOf(k), c.type === 'attack' ? c.power : 0);
  const s = match();
  const [a, b] = s.teams[0].chars;
  hand(s, 0, 0, { atk: ['a5', 'a5', 'a1'] });
  hand(s, 1, 0, { def: ['d1'] });
  const shot = { kind: 'attack', seat: 0, id: a.atk[0].id, target: 0 };
  must(D.act(s, 0, { ...shot, kind: 'aim' }));
  assert.equal(a.cp, 3);
  assert.equal(D.act(s, 0, { ...shot, target: 7 }).ok, false);
  assert.equal(a.cp, 3);
  must(D.act(s, 0, shot));
  assert.equal(a.cp, 0);
  assert.equal(D.act(s, 0, shot).ok, false);
  assert.equal(D.view(s, 0).me.chars[0].cp, 0);
  assert.equal(D.view(s, 1).op.chars[0].cp, 3);
  assert.equal(D.publicView(s).teams[0].chars[0].cp, 3);
  must(D.act(s, 0, { kind: 'attack', seat: 1, pass: true }));
  assert.equal(b.cp, 3);
  D.step(s);
  must(D.act(s, 1, { kind: 'defense', seat: 0, id: idOf(s, 1, 0, 'd1', 'def'), target: 0 }));
  assert.equal(s.teams[1].chars[0].cp, 3);
  D.step(s);
  assert.equal(a.cp, 0);
  D.step(s);
  assert.equal(s.phase, 'draw');
  assert.deepEqual([a.cp, b.cp], [2, 5]);
  D.step(s);
  assert.equal(a.cp, 2, '抽卡后不重复补充');
  const expensive = { ...shot, id: idOf(s, 0, 0, 'a5') };
  assert.deepEqual(D.act(s, 0, expensive), { ok: false, err: '算力不足：这张牌要 3 点，你现在只有 2 点' });
  assert.equal(a.lock, null);
  assert.equal(a.cp, 2);
  hand(s, 0, 0, { atk: ['a5', 'a1'] });
  assert.equal(D.aiAct(s, 0, 0).id, a.atk[1].id);
  play(s, [[0, 0, 'a1', 0]]);
  assert.equal(a.cp, 1);
  nextRound(s);
  assert.deepEqual([a.cp, b.cp], [3, 5]);
});

test('算力不足时自动不攻击，保留手牌，下一轮补充后可以出牌', () => {
  const s = match();
  const a = s.teams[0].chars[0];
  hand(s, 0, 0, { atk: ['a5', 'a6'] });
  play(s, [[0, 0, 'a5', 0]]);
  D.step(s);
  a.atk = a.atk.filter((c) => c.k === 'a6');
  a.offer = [];
  D.step(s);
  assert.equal(a.cp, 2);
  assert.deepEqual(a.lock, { pass: true, auto: 'empty' });
  assert.equal(D.aiAct(s, 0, 0), null);
  play(s);
  assert.equal(a.atk[0].k, 'a6');
  nextRound(s);
  assert.equal(a.cp, 4);
  assert.equal(a.lock, null);
  play(s, [[0, 0, 'a6', 1]]);
  assert.equal(a.cp, 1);
});

test('连续集火按实际出牌判断，被完全防住也算，单人攻击和隔轮再集火允许', () => {
  const s = match();
  for (const seat of [0, 1]) hand(s, 0, seat, { atk: ['a8', 'a8', 'a8'] });
  hand(s, 1, 1, { def: ['d3'] });
  const shots = [[0, 1, 'a8', 0], [0, 0, 'a8', 0]];
  const r = play(s, shots, [[1, 1, 'd3', 0]]);
  assert.ok(r.ev.every((e) => e.kind === 'block'));
  nextRound(s);
  assert.equal(D.view(s, 0).me.noFocus, 0);
  assert.equal(D.view(s, 1).me.noFocus, -1);
  const attack = (seat) => ({ kind: 'attack', seat, id: idOf(s, 0, seat, 'a8'), target: 0 });
  must(D.act(s, 0, { ...attack(0), kind: 'aim' }));
  must(D.act(s, 0, attack(1)));
  const a = s.teams[0].chars[0];
  const cp = a.cp;
  assert.equal(D.act(s, 0, attack(0)).err, '上一轮你们已经集火过这名对手，本轮不能两人再打同一个人');
  assert.equal(a.cp, cp);
  assert.equal(a.lock, null);
  a.fn = []; // 单独检查普通攻击的选路
  assert.equal(D.aiAct(s, 0, 0).target, 1);
  play(s); // 第一名已锁定，另一名不攻击
  nextRound(s);
  assert.equal(D.view(s, 0).me.noFocus, -1);
  play(s, shots);
});

test('对方只剩一个存活角色时可以连续集火，紧急断网不消耗算力', () => {
  const s = match(['fox', 'dragon'], ['crown', 'star']);
  for (const seat of [0, 1]) hand(s, 0, seat, { atk: ['a1', 'a1'] });
  const shots = [[0, 0, 'a1', 1], [0, 1, 'a1', 1]];
  play(s, shots, [[1, 0, 'off', 1]]);
  assert.equal(s.teams[1].chars[0].cp, 3);
  nextRound(s);
  assert.equal(D.view(s, 0).me.noFocus, 1);
  s.teams[1].chars[0].alive = false;
  assert.equal(D.view(s, 0).me.noFocus, -1);
  play(s, shots);
});

test('防御提示可单独显示或隐藏，自动模式沿用原规则，赛后始终显示', () => {
  for (const mode of ['formal', 'training', 'ai']) {
    const s = match(undefined, undefined, { mode });
    for (const side of [0, 1]) {
      const hint = mode !== 'formal' || side === 1;
      for (const option of ['auto', 'show', 'hide']) {
        s.defHint = option;
        const v = D.view(s, side);
        assert.equal(v.hint, hint);
        assert.equal(v.defHint, option === 'auto' ? hint : option === 'show');
      }
    }
    while (s.phase !== 'end') D.step(s);
    assert.equal(D.view(s, 0).defHint, true);
  }
});

test('旧存档缺少算力和提示时仍可续打，上一轮集火可从记录恢复', () => {
  const s = match();
  for (const seat of [0, 1]) hand(s, 0, seat, { atk: ['a1', 'a1'] });
  play(s, [[0, 0, 'a1', 1], [0, 1, 'a1', 1]]);
  nextRound(s);
  delete s.defHint;
  delete s.cpStart;
  for (const tm of s.teams) for (const ch of tm.chars) delete ch.cp;
  const v = D.view(s, 0);
  assert.equal(v.me.noFocus, 1);
  assert.equal(v.me.chars[0].cp, 3);
  assert.equal(v.defHint, v.hint);
  assert.equal(D.publicView(s).teams[1].chars[1].cp, 3);
  play(s, [[0, 0, 'a1', 1]]);
  assert.equal(s.teams[0].chars[0].cp, 2);
  nextRound(s);
  assert.deepEqual(s.teams[0].chars.map((ch) => ch.cp), [4, 5]);
});

// 攻击方式和功能牌都走正式动作入口，目标缺省时仅允许无需选路的动作。
function shot(s, seat, style, target) {
  return D.act(s, 0, { kind: 'attack', seat, id: s.teams[0].chars[seat].atk[0].id, style, target });
}
function use(s, side, seat, k, target) {
  return D.act(s, side, { kind: 'func', seat, id: idOf(s, side, seat, k, 'fn'), target });
}

test('攻击方式按强度加算力，非法方式和算力不足不扣点、不锁定', () => {
  assert.deepEqual(Object.keys(D.STYLES), ['direct', 'covert', 'lateral']);
  assert.equal(D.STYLES.atk.hp, D.ROLE_STYLES.atk.hp);
  for (const [i, k] of ['a1', 'a4', 'a12'].entries()) {
    assert.equal(D.costOf(k), i + 1);
    for (const [style, extra] of [['direct', 0], ['covert', 1], ['lateral', 1]]) {
      const s = match();
      hand(s, 0, 0, { atk: [k] });
      const ch = s.teams[0].chars[0];
      assert.equal(D.STYLES[style].extra, extra);
      assert.equal(D.costOf(k, style), i + 1 + extra);
      assert.equal(D.costOf('d1', style), 0);
      for (const bad of ['atk', '', 'other', ['covert'], null]) assert.equal(shot(s, 0, bad, 0).ok, false);
      ch.cp = i + extra;
      assert.match(shot(s, 0, style, 1).err, /算力不足/);
      assert.equal(ch.cp, i + extra);
      assert.equal(ch.lock, null);
      ch.cp++;
      must(shot(s, 0, style, style === 'lateral' ? undefined : 1));
      assert.equal(ch.lock.style, style);
      assert.equal(ch.cp, 0);
    }
  }
});

test('隐蔽渗透只向己方和用过威胁情报的防守方显示，结算后揭晓牌名和双方出牌记录', () => {
  let s = match(['fox', 'dragon'], ['star', 'crown']);
  hand(s, 0, 0, { atk: ['a4'], fn: ['boost'] });
  s.teams[0].chars[0].cp = 4;
  hand(s, 1, 0, { fn: ['intel'] });
  must(use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'covert', 1));
  assert.equal(use(s, 1, 0, 'intel').ok, false);
  D.step(s);
  const own = D.view(s, 0);
  assert.equal(own.reveal.atk[0].k, 'a4');
  assert.equal(own.reveal.atk[0].covert, true);
  assert.ok(own.log[0].txt.includes(E.nameOf('a4')));
  const other = D.view(s, 1);
  assert.equal(other.defHint, false);
  assert.match(other.log[0].txt, /一路未知攻击/);
  for (const v of [other, D.publicView(s)]) {
    assert.equal(v.reveal.atk[0].k, '');
    assert.equal(v.reveal.atk[0].covert, true);
    assert.equal(v.history.length, 0);
    const txt = JSON.stringify(v);
    assert.ok(!txt.includes(E.nameOf('a4')) && !txt.includes('权限提升'));
    assert.ok(!JSON.stringify(v.reveal).includes('"a4"'));
  }
  assert.equal(other.op.played, undefined);
  assert.equal(other.op.chars[0].boost, undefined);
  assert.equal(use(s, 1, 0, 'intel', 1).ok, false);
  must(use(s, 1, 0, 'intel'));
  s = JSON.parse(JSON.stringify(s));
  assert.equal(D.view(s, 1).me.seeAll, true);
  assert.equal(D.view(s, 1).reveal.atk[0].k, 'a4');
  assert.equal(D.view(s, 1).defHint, true);
  assert.equal(D.view(s, 1).hint, false);
  assert.equal(D.view(s, 1, { defHint: 'hide' }).defHint, false);
  assert.equal(D.publicView(s).reveal.atk[0].k, '');
  assert.deepEqual(D.view(s, 0).history, []);
  D.step(s);
  assert.equal(D.publicView(s).reveal.atk[0].k, 'a4');
  assert.equal(s.result.ev[0].style, 'covert');
  assert.equal(s.history[0].ev[0][6], 'covert');
  const h = D.view(s, 1).history[0];
  assert.deepEqual(h.atk, [{ from: 'op', seat: 0, to: 1, k: 'a4', style: 'covert', kind: 'hit', lost: 3 }]);
  assert.deepEqual(h.fn, [{ from: 'op', seat: 0, k: 'boost', target: -1 }, { from: 'me', seat: 0, k: 'intel', target: -1 }]);
  assert.ok(D.view(s, 1).log[0].txt.includes(E.nameOf('a4')));
  assert.match(D.view(s, 0).log[0].txt, /权限提升.*威胁情报/);
  nextRound(s);
  assert.equal(D.view(s, 1).me.seeAll, false);
  assert.equal(D.view(s, 1).defHint, false);
  assert.equal(D.view(s, 0).me.chars[0].boost, false);
  assert.deepEqual(D.view(s, 0).me.played, []);
});

test('横向移动拆成两路，提权只加第一路，只留一个持续效果，不触发集火和跨轮限制', () => {
  let s = match(['fox', 'tide']);
  hand(s, 0, 0, { atk: ['a12'], fn: ['boost'] });
  hand(s, 0, 1, { atk: ['a1'] });
  s.teams[0].chars[0].cp = 5;
  must(use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'lateral'));
  must(shot(s, 1, undefined, 1));
  D.step(s);
  assert.deepEqual(s.reveal.atk.map((x) => [x.target, x.style]), [[0, 'lateral'], [1, 'lateral'], [1, 'direct']]);
  s = JSON.parse(JSON.stringify(s));
  D.step(s);
  assert.deepEqual(s.result.ev.map((e) => [e.lost, e.boost, !!e.focus]), [[3, 1, false], [2, 0, false], [1, 0, false]]);
  assert.equal(s.teams[1].status.length, 1);
  assert.equal(s.result.ev.filter((e) => e.linger).length, 1);
  nextRound(s);
  assert.equal(D.view(s, 0).me.noFocus, -1);
  for (const seat of [0, 1]) hand(s, 0, seat, { atk: ['a1'] });
  must(shot(s, 0, 'covert', 1));
  must(shot(s, 1, 'direct', 1));
  D.step(s);
  D.step(s);
  assert.equal(s.result.ev[1].focus, 2);
  nextRound(s);
  assert.equal(D.view(s, 0).me.noFocus, 1);
  for (const seat of [0, 1]) hand(s, 0, seat, { atk: ['a1'] });
  must(shot(s, 0, 'direct', 1));
  must(shot(s, 1, 'lateral', 1));
  D.step(s);
  D.step(s);
  assert.deepEqual(s.result.ev.map((e) => e.lost), [1, 1, 1]);
  const single = match();
  single.teams[1].chars[0].alive = false;
  hand(single, 0, 0, { atk: ['a1'] });
  must(shot(single, 0, 'lateral'));
  D.step(single);
  D.step(single);
  assert.deepEqual(single.result.ev.map((e) => [e.to[1], e.lost]), [[1, 1]]);
});

test('攻击和防御阶段仅本队实时看到算力与功能牌数，双方和大屏在结算时同步', () => {
  let s = match();
  hand(s, 0, 0, { atk: ['a1'], fn: ['boost', 'scan'] });
  hand(s, 0, 1, { fn: ['trap'] });
  hand(s, 1, 0, { fn: ['intel', 'trap'] });
  hand(s, 1, 1, { atk: ['a1'], fn: ['scan', 'boost'] });
  const resources = (tm) => tm.chars.map((c) => [c.cp, c.counts.fn]);
  const own = (side) => D.view(s, side).me.chars.map((c) => [c.cp, c.fn.length]);
  const check = (expected) => {
    const screen = D.publicView(s);
    for (const side of [0, 1]) {
      assert.deepEqual(resources(D.view(s, 1 - side).op), expected[side], '对手视图');
      assert.deepEqual(resources(screen.teams[side]), expected[side], '大屏视图');
    }
  };
  const start = [own(0), own(1)];
  must(use(s, 0, 0, 'boost'));
  assert.deepEqual(own(0)[0], [2, 1]);
  check(start);
  must(shot(s, 0, 'covert', 0));
  assert.deepEqual(own(0)[0], [0, 1]);
  check(start);
  must(use(s, 1, 1, 'scan', 0));
  must(use(s, 1, 1, 'boost'));
  must(D.act(s, 1, { kind: 'attack', seat: 1, id: idOf(s, 1, 1, 'a1'), target: 1 }));
  assert.deepEqual(own(1)[1], [0, 0]);
  check(start);
  D.step(s);
  assert.equal(s.phase, 'defense');
  check(start);
  must(use(s, 0, 1, 'trap', 1));
  assert.deepEqual(own(0)[1], [1, 0]);
  must(use(s, 1, 0, 'intel'));
  must(use(s, 1, 0, 'trap', 0));
  assert.deepEqual(own(1)[0], [0, 0]);
  check(start);
  s = JSON.parse(JSON.stringify(s));
  check(start);
  D.step(s);
  assert.equal(s.phase, 'result');
  check([[[0, 1], [1, 0]], [[0, 0], [0, 0]]]);
  D.step(s);
  assert.equal(s.phase, 'draw');
  check([own(0), own(1)]);
  D.step(s);
  assert.equal(s.phase, 'attack');
  check([own(0), own(1)]); // 上轮已公布的功能牌不能重复加回
});

test('使用功能牌不会改变对手或大屏的完整快照，锁定断网只公开锁定进度', () => {
  const s = match(['fox', 'dragon'], ['star', 'crown']);
  hand(s, 0, 0, { atk: ['a1'], fn: ['boost'] });
  hand(s, 1, 1, { fn: ['intel', 'trap'] });
  const hidden = (side, playCard) => {
    const op = D.view(s, 1 - side);
    const screen = D.publicView(s);
    must(playCard());
    assert.deepEqual(D.view(s, 1 - side), op);
    assert.deepEqual(D.publicView(s), screen);
  };
  hidden(0, () => use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'covert', 0));
  D.step(s);
  hidden(1, () => use(s, 1, 1, 'intel'));
  hidden(1, () => use(s, 1, 1, 'trap', 0));
  const before = D.view(s, 0).op.chars[1];
  const pub = D.publicView(s).teams[1].chars[1];
  must(D.act(s, 1, { kind: 'defense', seat: 1, id: 'off', target: 0 }));
  assert.deepEqual(D.view(s, 0).op.chars[1], { ...before, locked: true });
  assert.deepEqual(D.publicView(s).teams[1].chars[1], { ...pub, locked: true });
  D.step(s);
  assert.equal(D.view(s, 0).op.chars[1].off, 0);
  assert.equal(D.publicView(s).teams[1].chars[1].off, 0);
});

test('每轮算力历史按阵营和座位记录实际扣费，包括攻击方式、功能牌和补充上限', () => {
  let s = match();
  hand(s, 0, 0, { atk: ['a1'], fn: ['boost'] });
  hand(s, 0, 1, { atk: ['a4'] });
  hand(s, 1, 0, { fn: ['intel', 'trap'] });
  hand(s, 1, 1, { atk: ['a1'] });
  must(use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'covert', 0));
  must(shot(s, 1, 'direct', 1));
  must(D.act(s, 1, { kind: 'attack', seat: 1, id: idOf(s, 1, 1, 'a1'), style: 'lateral' }));
  D.step(s);
  must(use(s, 1, 0, 'intel'));
  must(use(s, 1, 0, 'trap', 0));
  assert.deepEqual(D.view(s, 0).history, []);
  s = JSON.parse(JSON.stringify(s));
  D.step(s);
  const cp = [[[3, 3], [3, 2]], [[3, 3], [3, 2]]];
  assert.deepEqual(s.history[0].cp, cp);
  assert.deepEqual(D.view(s, 0).history[0].cp, cp);
  nextRound(s);
  hand(s, 0, 1, { atk: ['a1'] });
  must(shot(s, 1, 'direct', 1));
  play(s);
  const second = [[[2, 0], [3, 1]], [[2, 0], [3, 0]]];
  assert.deepEqual(D.view(s, 0).history[1].cp, second);
  assert.deepEqual(D.view(s, 1).history[1].cp, [second[1], second[0]]);
  nextRound(s);
  play(s);
  assert.deepEqual(s.history[2].cp, [[[4, 0], [4, 0]], [[4, 0], [5, 0]]]);
});

test('旧存档没有算力历史或本轮起始值时不补造，新轮次正常记录', () => {
  const s = match();
  play(s);
  delete s.history[0].cp;
  nextRound(s);
  delete s.cpStart;
  hand(s, 0, 0, { atk: ['a1'], fn: ['boost'] });
  must(use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'direct', 1));
  for (const c of [D.view(s, 1).op.chars[0], D.publicView(s).teams[0].chars[0]]) {
    assert.equal(c.cp, 3, '旧存档没有轮初值时沿用实时算力');
    assert.equal(c.counts.fn, 0);
  }
  play(s);
  for (const h of D.view(s, 1).history) assert.ok(!Object.hasOwn(h, 'cp'));
  nextRound(s);
  play(s);
  assert.deepEqual(s.history[2].cp, [[[5, 0], [5, 0]], [[5, 0], [5, 0]]]);
});

test('功能牌设置补齐缺省值、整数限幅，忽略未知牌种，开局时复制权重', () => {
  const defaults = { on: true, per: 1, max: 3, from: 1, w: { scan: 1, boost: 1, intel: 1, trap: 1, ir: 1 } };
  assert.deepEqual(D.FUNC_DEFAULT, defaults);
  for (const x of [undefined, null, {}, { on: 'false', per: '坏值', max: NaN, from: Infinity, w: { boost: null } }]) {
    const f = D.normFuncs(x);
    assert.deepEqual(f, defaults);
    assert.notEqual(f, D.FUNC_DEFAULT);
    assert.notEqual(f.w, D.FUNC_DEFAULT.w);
  }
  assert.deepEqual(D.normFuncs({ on: false, per: -1, max: 7, from: 11, w: { scan: 9, boost: -3, intel: 3.9, other: 2 } }), {
    on: false, per: 0, max: 5, from: 10, w: { scan: 5, boost: 0, intel: 3, trap: 1, ir: 1 },
  });
  const funcs = D.normFuncs({ per: 9, max: -1, from: 0, w: { trap: 0 } });
  const s = match(undefined, undefined, { funcs });
  funcs.w.scan = 0;
  funcs.on = false;
  assert.equal(s.funcs.w.scan, 1);
  const visible = { on: true, per: 3, max: 1, from: 1, keys: ['scan', 'boost', 'intel', 'ir'] };
  assert.deepEqual(D.view(s, 0).funcs, visible);
  assert.deepEqual(D.view(s, 1).funcs, visible);
  assert.deepEqual(D.publicView(s).funcs, visible);
  assert.ok(s.teams.every((tm) => tm.chars.every((ch) => ch.fn.length === 1)));
});

test('默认、等权和旧存档保持原版同种子发牌顺序，普通牌、抽卡和功能牌记录一致', () => {
  const initial = match();
  const explicit = match(undefined, undefined, { funcs: D.FUNC_DEFAULT });
  const equal = match(undefined, undefined, { funcs: { w: { scan: 4, boost: 4, intel: 4, trap: 4, ir: 4 } } });
  const old = match();
  delete old.funcs;
  assert.deepEqual(D.view(old, 0).funcs, D.publicView(initial).funcs);
  for (const s of [initial, explicit, equal, old]) {
    while (s.phase !== 'end') D.step(s);
    assert.deepEqual(s.deals, initial.deals);
    assert.equal(s.rng, initial.rng);
  }
  // v3.3.0 默认阵容、扩展卡池、种子 2468，所有阶段超时。
  assert.deepEqual(initial.deals.map((rec) => rec.fn.map((a) => a[2])), [
    ['intel', 'trap', 'ir', 'trap'], ['boost', 'trap', 'ir', 'scan'], ['trap', 'boost', 'trap', 'intel'], [], [],
  ]);
  assert.equal(initial.rng, 4016476076);
});

test('关闭功能牌、每轮补零张或所有权重为零时整场不发，关闭时拒绝使用', () => {
  for (const funcs of [{ on: false }, { per: 0 }, { w: { scan: 0, boost: 0, intel: 0, trap: 0, ir: 0 } }]) {
    const s = match(undefined, undefined, { funcs });
    if (!s.funcs.on) {
      const copy = JSON.parse(JSON.stringify(s));
      hand(copy, 0, 0, { atk: ['a1'], fn: ['boost'] });
      assert.deepEqual(use(copy, 0, 0, 'boost'), { ok: false, err: '本场未启用功能牌' });
      assert.equal(copy.teams[0].chars[0].cp, D.CP_START);
      assert.equal(copy.teams[0].chars[0].fn.length, 1);
      assert.equal(D.aiAct(copy, 0, 0).kind, 'attack');
    }
    if (funcs.w) assert.deepEqual(D.publicView(s).funcs.keys, []);
    while (s.phase !== 'end') {
      for (const tm of s.teams) for (const ch of tm.chars) assert.deepEqual(ch.fn, []);
      D.step(s);
    }
    assert.ok(s.deals.every((rec) => rec.fn.length === 0));
  }
});

test('功能牌从指定轮次起每人补两张，手牌上限三张，消耗后按空位补发', () => {
  const s = match(undefined, undefined, { funcs: { per: 2, max: 3, from: 3, w: { boost: 0, intel: 0, trap: 0, ir: 0 } } });
  for (const [round, count] of [0, 0, 2, 3, 3].entries()) {
    if (round > 0) {
      play(s);
      nextRound(s);
    }
    for (const tm of s.teams) for (const ch of tm.chars) {
      assert.equal(ch.fn.length, count);
      assert.ok(ch.fn.every((c) => c.k === 'scan'));
    }
    if (s.round === 4) must(use(s, 0, 1, 'scan', 0));
  }
  assert.deepEqual(s.deals.map((rec) => rec.fn.length), [0, 0, 8, 4, 1]);
  assert.deepEqual(s.deals.at(-1).fn, [[0, 1, 'scan']]);
});

test('功能牌按权重抽取，零权重永不出现，设置上限五张时可正常补满', () => {
  const funcs = { per: 3, max: 5, w: { scan: 1, boost: 0, intel: 0, trap: 5, ir: 0 } };
  let traps = 0;
  let drawn = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const s = match(undefined, undefined, { seed, funcs });
    play(s);
    nextRound(s);
    for (const tm of s.teams) for (const ch of tm.chars) {
      assert.equal(ch.fn.length, 5);
      for (const { k } of ch.fn) {
        assert.ok(k === 'scan' || k === 'trap');
        if (k === 'trap') traps++;
        drawn++;
      }
    }
  }
  assert.ok(Math.abs(traps / drawn - 5 / 6) < 0.04);
});

test('功能牌单独发放到上限，端口扫描和提权可连用，已锁定、非法目标、重复提权、算力不足均拒绝', () => {
  assert.deepEqual(Object.keys(D.FUNCS), ['scan', 'boost', 'intel', 'trap', 'ir']);
  assert.equal(D.FUN_MAX, 3);
  const s = match(['moon', 'dragon']);
  for (let round = 1; round <= 4; round++) {
    if (round > 1) {
      play(s);
      D.step(s);
      assert.equal(s.phase, 'draw');
      D.step(s);
    }
    for (const tm of s.teams) for (const ch of tm.chars) {
      assert.equal(ch.fn.length, Math.min(round, 3));
      assert.ok(ch.fn.every((c) => c.id && D.FUNCS[c.k]));
    }
  }
  hand(s, 0, 0, { atk: ['a1'], fn: ['scan', 'boost', 'boost'] });
  hand(s, 1, 1, { def: ['d1', 'd2', 'd3', 'd1'] });
  s.teams[0].intel = [{ seat: 0, k: 'd5', round: 4 }, { seat: 1, k: 'd1', round: 4 }];
  const ch = s.teams[0].chars[0];
  const seq = s.seq;
  assert.deepEqual(D.view(s, 0).me.chars[0].fn, ch.fn);
  assert.equal(D.view(s, 1).op.chars[0].counts.fn, 3);
  assert.equal(D.view(s, 1).op.chars[0].fn, undefined);
  for (const t of [undefined, 2, false, 0.5]) assert.equal(use(s, 0, 0, 'scan', t).ok, false);
  ch.cp = 0;
  assert.match(use(s, 0, 0, 'scan', 1).err, /算力不足/);
  ch.cp = 5;
  must(use(s, 0, 0, 'scan', 1));
  assert.deepEqual(D.view(s, 0).me.intel.map((z) => [z.seat, z.k]), [[0, 'd5'], [1, 'd1'], [1, 'd2'], [1, 'd3']]);
  must(use(s, 0, 0, 'boost'));
  assert.match(use(s, 0, 0, 'boost').err, /一次/);
  assert.equal(ch.cp, 3);
  assert.equal(ch.fn.length, 1);
  assert.equal(ch.lock, null);
  assert.equal(s.seq, seq);
  assert.deepEqual(D.view(s, 0).me.played, [{ seat: 0, k: 'scan', target: 1 }, { seat: 0, k: 'boost', target: -1 }]);
  must(shot(s, 0, 'direct', 0));
  assert.match(use(s, 0, 0, 'boost').err, /锁定/);
  D.step(s);
  assert.match(use(s, 0, 0, 'boost').err, /阶段/);
});

test('提权在部分缓解后加伤，被完全防御、持续防御或断网挡住时无效，横向首路被挡也不转移加成', () => {
  for (const [kind, k, d, dmg] of [['block', 'a8', 'd3', 0], ['active', 'a8', '', 0], ['off', 'a8', 'off', 0], ['mitigate', 'a7', 'd8', 2]]) {
    const s = match(['star', 'dragon'], ['crown', 'moon']);
    hand(s, 0, 0, { atk: [k], fn: ['boost'] });
    hand(s, 1, 0, { def: d ? [d] : [] });
    if (kind === 'active') s.teams[1].chars[0].active.push({ c: { k: 'd3' }, until: 1, from: 0 });
    must(use(s, 0, 0, 'boost'));
    const e = play(s, [[0, 0, k, 0]], d ? [[1, 0, d, 0]] : []).ev[0];
    assert.deepEqual([e.kind, e.lost, e.boost], [kind, dmg, dmg ? 1 : 0]);
  }
  const s = match();
  hand(s, 0, 0, { atk: ['a8'], fn: ['boost'] });
  hand(s, 1, 0, { def: ['d3'] });
  must(use(s, 0, 0, 'boost'));
  must(shot(s, 0, 'lateral'));
  const ev = play(s, [], [[1, 0, 'd3', 0]]).ev;
  assert.deepEqual(ev.map((e) => [e.boost, e.lost]), [[0, 0], [0, 1]]);
});

test('蜜罐只能布置在己方有效路线上，每路限一次，跳过无伤攻击，只抵消首次伤害', () => {
  for (const block of [false, true]) {
    const s = match();
    hand(s, 0, 0, { atk: ['a8'] });
    hand(s, 0, 1, { atk: ['a1'] });
    hand(s, 1, 0, { def: ['d3'], fn: ['trap'] });
    hand(s, 1, 1, { fn: ['trap'] });
    assert.equal(use(s, 1, 1, 'trap', 0).ok, false);
    must(shot(s, 0, 'direct', 0));
    must(shot(s, 1, 'direct', 0));
    D.step(s);
    assert.equal(use(s, 1, 1, 'trap', 2).ok, false);
    assert.equal(use(s, 1, 1, 'trap').ok, false);
    must(use(s, 1, 1, 'trap', 0));
    assert.equal(s.teams[1].chars[1].cp, 1);
    assert.deepEqual(D.view(s, 1).me.traps, [{ lane: 0, by: 1 }]);
    assert.equal(D.view(s, 0).op.traps, undefined);
    assert.match(use(s, 1, 0, 'trap', 0).err, /蜜罐/);
    if (block) must(D.act(s, 1, { kind: 'defense', seat: 0, target: 0, id: idOf(s, 1, 0, 'd3', 'def') }));
    D.step(s);
    assert.deepEqual(s.result.ev.map((e) => [e.trap, e.lost]), block ? [[false, 0], [true, 1]] : [[true, 0], [false, 2]]);
    nextRound(s);
    assert.deepEqual(D.view(s, 1).me.traps, []);
  }
});

test('应急响应即时清除最早的持续效果，存档恢复后只计一次，未结算前对手和大屏看不出清除', () => {
  let s = match();
  hand(s, 0, 0, { atk: ['a12'] });
  hand(s, 0, 1, { atk: ['a9'] });
  play(s, [[0, 0, 'a12', 0], [0, 1, 'a9', 1]]);
  nextRound(s);
  hand(s, 1, 0, { fn: ['ir'] });
  assert.equal(use(s, 1, 0, 'ir').ok, false);
  D.step(s);
  assert.equal(s.teams[1].chars[0].lock, null, '没有来袭和普通防御牌也可应急响应');
  const before = D.view(s, 0);
  const screen = D.publicView(s);
  must(use(s, 1, 0, 'ir'));
  assert.deepEqual(D.view(s, 0), before, '应急响应不提前公开清除或扣费');
  assert.deepEqual(D.publicView(s), screen);
  assert.equal(s.teams[1].chars[0].cp, 3);
  assert.deepEqual(D.view(s, 1).me.status.map((z) => z.k), ['a9']);
  assert.equal(D.view(s, 1).me.cured, 1);
  assert.equal(D.view(s, 0).op.status.length, 2);
  assert.equal(D.publicView(s).teams[1].status.length, 2);
  s = JSON.parse(JSON.stringify(s));
  D.step(s);
  assert.deepEqual(s.result.tick.map((z) => [z.k, z.cure, z.lost]), [['a12', 'ir', 0], ['a9', undefined, 1]]);
  assert.equal(s.teams[1].cured, 1);
  assert.equal(D.view(s, 0).op.status.length, 0);
  nextRound(s);
  hand(s, 1, 0, { def: ['d1'], fn: ['ir'] });
  hand(s, 0, 0, { atk: ['a1'] });
  must(shot(s, 0, 'direct', 0));
  D.step(s);
  assert.match(use(s, 1, 0, 'ir').err, /没有/);
  assert.equal(s.teams[1].chars[0].fn.length, 1);
  assert.equal(s.teams[1].chars[0].cp, 5);
  D.step(s);
  assert.deepEqual(s.result.tick, []);
});

test('旧存档缺少功能牌、效果和攻击方式，按空手牌和正面突破续打', () => {
  const s = match();
  for (const tm of s.teams) {
    for (const key of ['seeAll', 'traps', 'removed']) delete tm[key];
    for (const ch of tm.chars) {
      delete ch.fn;
      delete ch.boost;
    }
  }
  assert.deepEqual(D.view(s, 0).me.chars[0].fn, []);
  assert.equal(D.view(s, 0).op.chars[0].counts.fn, 0);
  must(shot(s, 0, undefined, 0));
  delete s.teams[0].chars[0].lock.style;
  D.step(s);
  delete s.reveal.atk[0].style;
  assert.equal(D.publicView(s).reveal.atk[0].style, 'direct');
  D.step(s);
  delete s.history[0].fn;
  s.history[0].ev[0].pop();
  for (const k of ['style', 'boost', 'trap']) delete s.result.ev[0][k];
  const v = D.view(s, 1);
  assert.equal(v.result.ev[0].style, 'direct');
  assert.equal(v.history[0].atk[0].style, 'direct');
  assert.deepEqual(v.history[0].fn, []);
  assert.equal(D.publicView(s).history[0].ev[0][6], 'direct');
  nextRound(s);
  assert.equal(s.teams[0].chars[0].fn.length, 1);
});

test('人机先使用有余力支付的功能牌，识破隐蔽后在最强攻击路线上部署蜜罐', () => {
  const s = match();
  hand(s, 0, 0, { atk: ['a1'], fn: ['scan', 'boost'] });
  hand(s, 0, 1, { atk: ['a4'] });
  hand(s, 1, 0, { def: ['d1'], fn: ['ir', 'intel', 'trap'] });
  const a = s.teams[0].chars[0];
  const b = s.teams[1].chars[0];
  a.cp = 5;
  b.cp = 5;
  const decide = (side, k) => {
    const x = D.aiAct(s, side, 0);
    assert.equal(x.kind, 'func');
    assert.equal(x.id, idOf(s, side, 0, k, 'fn'));
    must(D.act(s, side, x));
  };
  decide(0, 'boost');
  decide(0, 'scan');
  const x = D.aiAct(s, 0, 0);
  assert.equal(x.style, 'lateral');
  must(D.act(s, 0, x));
  must(shot(s, 1, 'covert', 1));
  s.teams[1].status.push({ k: 'a9', name: '流量冲击', src: 0, from: 0, dmg: 1, left: 1 });
  D.step(s);
  decide(1, 'ir');
  decide(1, 'intel');
  decide(1, 'trap');
  assert.deepEqual(s.teams[1].traps, [{ lane: 1, by: 0 }]);
  assert.equal(b.cp, 0);
  must(D.act(s, 1, D.aiAct(s, 1, 0)));
  assert.ok(b.lock);
});

test('随机对局压力测试：AI 对打 + 随机超时、三种卡池，状态始终一致、可序列化', () => {
  const ids = D.ROSTER.map((r) => r.id);
  for (let g = 0; g < 300; g++) {
    const a = [ids[g % 8], ids[(g + 3) % 8]];
    const b = [ids[(g * 5 + 1) % 8], ids[(g * 5 + 6) % 8]];
    let s = D.create({ mode: g % 4 ? 'formal' : 'training', pool: ['classic', 'extended', 'ai'][g % 3], seed: g + 11, funcs: g % 2 ? { max: 5, per: 3 } : undefined, teams: [{ name: 'A', cfg: { chars: a } }, { name: 'B', cfg: { chars: b } }] });
    let guard = 0;
    while (s.phase !== 'end' && guard++ < 100) {
      for (let side = 0; side < 2; side++)
        for (let seat = 0; seat < 2; seat++) {
          if ((g + seat + guard) % 7 === 0) continue; // 偶尔有人超时
          const ch = s.teams[side].chars[seat];
          for (let i = 0; i <= s.funcs.max; i++) {
            const x = D.aiAct(s, side, seat);
            if (!x) break;
            if (x.kind === 'attack' && !x.pass) {
              const card = ch.atk.find((c) => c.id === x.id);
              assert.ok(card && D.costOf(card.k, x.style) <= ch.cp);
              const mate = s.teams[side].chars[1 - seat].lock;
              if (mate && mate.id && mate.target === x.target) assert.notEqual(D.view(s, side).me.noFocus, x.target);
            }
            must(D.act(s, side, { ...x, seq: s.seq }));
            if (x.kind !== 'func') break;
            assert.equal(ch.lock, null);
          }
          assert.ok(ch.lock, '功能牌连用后仍要正常锁定');
        }
      D.step(s);
      s = JSON.parse(JSON.stringify(s)); // 断点恢复
      for (const tm of s.teams) {
        assert.ok(tm.server.hp >= 0 && tm.server.hp <= tm.server.max);
        assert.ok(tm.status.every((z) => z.left >= 1 && z.left <= 2));
        for (const ch of tm.chars) {
          assert.equal(ch.alive, true);
          assert.ok(Number.isInteger(ch.cp) && ch.cp >= 0 && ch.cp <= D.CP_MAX);
          assert.ok(ch.atk.length <= D.HAND_MAX && ch.def.length <= D.HAND_MAX);
          assert.ok(ch.fn.length <= s.funcs.max);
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
