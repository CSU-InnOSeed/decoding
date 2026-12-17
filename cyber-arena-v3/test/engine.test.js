// 规则引擎验收测试：覆盖方案书第十二章「规则与系统验收（必测）」及第七章五轮示例
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');

const RISK = { none: 0, auth: 1, perm: 2, share: 3 };
function match(cfgA = { w: 0, r: 0, t: 1 }, cfgB = { w: 1, r: 0, t: 1 }, opt = {}) {
  return E.create({ mode: opt.mode || 'formal', seed: opt.seed || 12345, teams: [{ id: 'A', name: 'A队', cfg: cfgA }, { id: 'B', name: 'B队', cfg: cfgB }] });
}
let n = 0;
function hand(s, i, h) {
  const t = s.teams[i];
  const mk = (k) => ({ k, id: `x${i}_${k}_${++n}` });
  for (const z of ['atk', 'def', 'trk', 'discard']) if (h[z]) t[z] = h[z].map(mk);
}
const idOf = (arr, k) => {
  const c = arr.find((x) => x.k === k);
  assert.ok(c, `手牌中缺少 ${k}`);
  return c.id;
};
function must(r) {
  assert.equal(r.ok, true, r.err);
}
function toAttack(s) {
  let g = 0;
  while (s.phase !== 'attack' && s.phase !== 'end' && g++ < 20) E.step(s);
  assert.equal(s.phase, 'attack');
}
// 一轮攻防：atk = [A的攻击, B的攻击]，def = [A对来袭攻击的防御, B对来袭攻击的防御]
function play(s, atk, def) {
  [0, 1].forEach((i) => {
    if (atk[i] === undefined) return; // 不提交 = 超时
    must(E.act(s, i, atk[i] === 'pass' ? { kind: 'attack', pass: true } : { kind: 'attack', id: idOf(s.teams[i].atk, atk[i]) }));
  });
  E.step(s);
  assert.equal(s.phase, 'defense');
  [0, 1].forEach((i) => {
    if (s.teams[i].lock || def[i] === undefined) return;
    const d = def[i];
    must(E.act(s, i, d === 'pass' ? { kind: 'defense', pass: true } : d === 'off' ? { kind: 'defense', id: 'off' } : { kind: 'defense', id: idOf(s.teams[i].def, d) }));
  });
  E.step(s);
  assert.equal(s.phase, 'result');
  return s.result;
}
function nextRound(s) {
  E.step(s); // result → trick / end
  if (s.phase === 'trick') E.step(s); // 未操作视为跳过
}

test('3 级攻击命中公开共享风险：攻击方 +3、防御方 −4，不重复扣分', () => {
  const s = match({ w: 0, r: 0, t: 1 }, { w: 0, r: RISK.share, t: 1 });
  toAttack(s);
  hand(s, 0, { atk: ['a5'], def: ['d1'] });
  hand(s, 1, { atk: ['a1'], def: ['d1'] });
  const r = play(s, ['a5', 'a1'], ['d1', 'd1']); // B 用错误防御
  assert.equal(r.dirs[0].kind, 'hit');
  assert.equal(r.dirs[0].atk, 3);
  assert.equal(r.dirs[0].def, -4);
  assert.equal(r.dirs[0].risk, 1);
  assert.deepEqual(r.p, [3 + 1, -4 + 0]);
  assert.equal(s.teams[1].def.length, 0, '错误防御同样消耗');
  assert.equal(s.teams[1].discard.length, 1, '错误防御进入可恢复弃牌区');
});

test('2 轮防御成功后再遇同类攻击：下一轮自动 +1 不耗牌，再下一轮失效并可恢复', () => {
  const s = match();
  toAttack(s);
  hand(s, 0, { atk: ['a4', 'a4', 'a4'], def: [] });
  hand(s, 1, { atk: ['a1', 'a1', 'a1'], def: ['d4', 'd5'], trk: ['t3'] });
  let r = play(s, ['a4', 'a1'], ['pass', 'd4']);
  assert.equal(r.dirs[0].kind, 'block');
  assert.equal(r.dirs[0].sustain, true);
  assert.deepEqual(s.teams[1].active.map((z) => [z.c.k, z.until]), [['d4', 2]]);
  assert.equal(s.teams[1].discard.length, 0, '持续状态不占手牌、不进弃牌区');
  nextRound(s);
  assert.equal(s.round, 2);
  toAttack(s);
  must(E.act(s, 0, { kind: 'attack', id: s.teams[0].atk.find((c) => c.k === 'a4').id }));
  must(E.act(s, 1, { kind: 'attack', id: s.teams[1].atk.find((c) => c.k === 'a1').id }));
  E.step(s);
  assert.deepEqual(s.teams[1].lock, { auto: 'active' }, '持续防御自动生效，无需出牌');
  assert.equal(E.act(s, 1, { kind: 'defense', id: 'off' }).ok, false, '自动抵御时不得额外使用断网');
  const defBefore = s.teams[1].def.length;
  E.act(s, 0, { kind: 'defense', pass: true });
  E.step(s);
  r = s.result;
  assert.equal(r.dirs[0].kind, 'active');
  assert.equal(r.dirs[0].def, 1);
  assert.equal(r.dirs[0].atk, 0);
  assert.equal(s.teams[1].def.length, defBefore, '自动防御不消耗新牌');
  E.step(s); // → 第 2 轮锦囊阶段：状态仍在本轮内，不得提前回收
  assert.equal(s.phase, 'trick');
  assert.ok(!s.teams[1].discard.some((c) => c.k === 'd4'), '持续期内不得进入可恢复弃牌区');
  E.step(s); // 第 2 轮结束 → 到期
  assert.equal(s.round, 3);
  assert.equal(s.teams[1].active.length, 0);
  assert.ok(s.teams[1].discard.some((c) => c.k === 'd4'), '到期后进入可恢复弃牌区');
  toAttack(s);
  hand(s, 0, { atk: ['a4'] });
  must(E.act(s, 0, { kind: 'attack', id: idOf(s.teams[0].atk, 'a4') }));
  must(E.act(s, 1, { kind: 'attack', pass: true }));
  E.step(s);
  assert.equal(s.teams[1].lock, null, '状态失效后同类攻击需要重新选择防御');
});

test('紧急断网：每场一次、扣 1 分、不撤销己方攻击、不叠加风险扣分', () => {
  const s = match({ w: 0, r: RISK.share, t: 1 }, { w: 0, r: 0, t: 1 });
  toAttack(s);
  hand(s, 0, { atk: ['a3', 'a3'], def: [] });
  hand(s, 1, { atk: ['a5', 'a5'], def: [] });
  const r = play(s, ['a3', 'a5'], ['off', 'pass']);
  assert.equal(r.dirs[1].kind, 'off');
  assert.equal(r.dirs[1].atk, 0, '对方攻击得 0 分');
  assert.equal(r.dirs[1].def, -1, '断网只扣 1 分，不叠加公开风险');
  assert.equal(r.dirs[0].atk, 2, '己方已提交的攻击照常结算');
  assert.deepEqual(r.p, [1, -2]);
  assert.equal(s.teams[0].off, 0);
  nextRound(s);
  toAttack(s);
  must(E.act(s, 0, { kind: 'attack', id: idOf(s.teams[0].atk, 'a3') }));
  must(E.act(s, 1, { kind: 'attack', id: idOf(s.teams[1].atk, 'a5') }));
  E.step(s);
  const again = E.act(s, 0, { kind: 'defense', id: 'off' });
  assert.equal(again.ok, false);
  assert.match(again.err, /已使用/);
});

test('不攻击与超时：攻击方 −1，防御方无需防御且不得分', () => {
  const s = match();
  toAttack(s);
  hand(s, 0, { atk: ['a1'], def: ['d1'] });
  hand(s, 1, { atk: ['a1'], def: ['d1'] });
  must(E.act(s, 0, { kind: 'attack', pass: true }));
  // B 不提交 → 超时
  E.step(s);
  assert.deepEqual(s.teams[0].lock, { auto: 'none' });
  assert.deepEqual(s.teams[1].lock, { auto: 'none' });
  E.step(s);
  const r = s.result;
  assert.equal(r.dirs[0].desc, '主动不攻击');
  assert.equal(r.dirs[1].desc, '攻击超时');
  assert.deepEqual(r.p, [-1, -1]);
  assert.equal(s.teams[0].def.length, 1, '未受攻击不消耗防御牌');
});

test('锦囊：同时交换只执行一次，顺序为交换 → 恢复 → 侦察', () => {
  const s = match();
  toAttack(s);
  hand(s, 0, { atk: ['a1'], def: ['d1', 'd2'], trk: ['t2'] });
  hand(s, 1, { atk: ['a1'], def: ['d3', 'd4'], trk: ['t2'] });
  play(s, ['pass', 'pass'], [undefined, undefined]);
  E.step(s);
  assert.equal(s.phase, 'trick');
  must(E.act(s, 0, { kind: 'trick', id: s.teams[0].trk[0].id, target: idOf(s.teams[0].def, 'd1') }));
  must(E.act(s, 1, { kind: 'trick', id: s.teams[1].trk[0].id, target: idOf(s.teams[1].def, 'd4') }));
  E.step(s);
  assert.deepEqual(s.teams[0].def.map((c) => c.k).sort(), ['d2', 'd4']);
  assert.deepEqual(s.teams[1].def.map((c) => c.k).sort(), ['d1', 'd3']);
  assert.equal(s.teams[0].trk.length + s.teams[1].trk.length, 0, '双方锦囊均消耗');

  const s2 = match({ w: 0, r: 0, t: 1 }, { w: 1, r: 0, t: 1 }, { seed: 99 });
  toAttack(s2);
  hand(s2, 0, { atk: ['a1'], def: ['d1'], trk: ['t2'] });
  hand(s2, 1, { atk: ['a1'], def: ['d5'], discard: ['d6'], trk: ['t1', 't3'] });
  play(s2, ['pass', 'pass'], [undefined, undefined]);
  E.step(s2);
  must(E.act(s2, 0, { kind: 'trick', id: s2.teams[0].trk[0].id, target: idOf(s2.teams[0].def, 'd1') }));
  must(E.act(s2, 1, { kind: 'trick', id: idOf(s2.teams[1].trk, 't1') }));
  E.step(s2);
  assert.deepEqual(s2.teams[0].def.map((c) => c.k), ['d5'], '单方交换随机取得对手合法防御牌');
  assert.equal(s2.teams[1].intel.k, 'd5', '侦察在交换之后执行，看到交换后的手牌');
  assert.deepEqual(s2.teams[1].trk.map((c) => c.k), ['t3'], '每轮最多 1 张，未用的锦囊保留');
});

test('锦囊：仍在生效的持续状态不能恢复；目标失效时取消效果并保留锦囊', () => {
  const s = match();
  toAttack(s);
  hand(s, 0, { atk: ['a4'], def: [] });
  hand(s, 1, { atk: ['a1'], def: ['d4'], trk: ['t3', 't1'] });
  play(s, ['a4', 'pass'], [undefined, 'd4']);
  E.step(s);
  assert.equal(s.phase, 'trick');
  const t3 = idOf(s.teams[1].trk, 't3');
  assert.equal(E.act(s, 1, { kind: 'trick', id: t3, target: s.teams[1].active[0].c.id }).ok, false);
  // 侦察：锁定时合法，结算前对手防御牌被清空 → 取消并保留
  hand(s, 0, { def: ['d2'] });
  must(E.act(s, 1, { kind: 'trick', id: idOf(s.teams[1].trk, 't1') }));
  s.teams[0].def = [];
  E.step(s);
  assert.ok(s.teams[1].trk.some((c) => c.k === 't1'), '目标无效时锦囊保留');
  assert.equal(s.teams[1].intel, null);
});

test('第七章五轮示例：A 队 3 胜 1 负 1 平，基础 3 : 0，胜场奖励后 6 : 0', () => {
  const s = match({ w: 0, r: RISK.perm, t: 1 }, { w: 1, r: RISK.none, t: 1 });
  const rounds = [
    { A: { atk: ['a1'], def: [] }, B: { atk: ['a4'], def: ['d1'] }, atk: ['a1', 'a4'], def: ['pass', 'd1'], p: [-3, 3] },
    { A: { atk: ['a3'], def: ['d4'] }, B: { atk: ['a4'], def: [] }, atk: ['a3', 'a4'], def: ['d4', 'pass'], p: [3, -2] },
    { A: { atk: ['a5'], def: [] }, B: { atk: ['a4'], def: [] }, atk: ['a5', 'a4'], def: [undefined, 'off'], p: [1, -1] },
    { A: { atk: ['a1'], def: ['d2'] }, B: { atk: ['a2'], def: ['d1'] }, atk: ['a1', 'a2'], def: ['d2', 'd1'], p: [1, 1] },
    { A: { atk: ['a3'], def: [] }, B: { atk: ['a1'], def: [] }, atk: ['a3', 'a1'], def: ['pass', 'pass'], p: [1, -1] },
  ];
  rounds.forEach((rd, i) => {
    toAttack(s);
    assert.equal(s.round, i + 1);
    hand(s, 0, Object.assign({ trk: [] }, rd.A));
    hand(s, 1, Object.assign({ trk: [] }, rd.B));
    const r = play(s, rd.atk, rd.def);
    assert.deepEqual(r.p, rd.p, `第 ${i + 1} 轮得分`);
    nextRound(s);
  });
  assert.equal(s.phase, 'end');
  assert.deepEqual(s.final.base, [3, 0]);
  assert.deepEqual(s.final.wins, [3, 1]);
  assert.deepEqual(s.final.bonus, [3, 0]);
  assert.deepEqual(s.final.total, [6, 0]);
  assert.equal(s.teams[0].atk.length + s.teams[0].def.length + s.teams[0].active.length, 0, '场次结束清空手牌与状态');
  assert.deepEqual(s.teams.map((t) => t.off), [1, 0], '结束后如实保留断网记录：A 未用，B 第 3 轮已用');
});

test('三胜锁局仍打满五轮；平局无奖励；训练模式两轮且不计奖励', () => {
  const s = match();
  for (let i = 0; i < 5; i++) {
    toAttack(s);
    hand(s, 0, { atk: ['a2'], def: [], trk: [] });
    hand(s, 1, { atk: ['a1'], def: [], trk: [] });
    play(s, i < 3 ? ['a2', 'pass'] : ['pass', 'pass'], ['pass', 'pass']);
    if (i === 2) assert.equal(s.teams[0].wins, 3);
    nextRound(s);
    if (i < 4) assert.notEqual(s.phase, 'end', '锁定胜局后继续比赛');
  }
  assert.equal(s.phase, 'end');
  assert.equal(s.history.length, 5);
  assert.deepEqual(s.final.bonus, [3, 0], '胜场奖励只发一次');

  const d = match();
  for (let i = 0; i < 5; i++) {
    toAttack(d);
    hand(d, 0, { atk: ['a1'], def: [], trk: [] });
    hand(d, 1, { atk: ['a1'], def: [], trk: [] });
    play(d, ['a1', 'a1'], ['pass', 'pass']);
    nextRound(d);
  }
  assert.equal(d.final.win, -1);
  assert.deepEqual(d.final.bonus, [0, 0]);

  const t = match({ w: 2, r: 3, t: 0 }, { w: 2, r: 3, t: 2 }, { mode: 'training' });
  assert.deepEqual(t.teams[0].cfg, E.DEFAULT_CFG, '训练统一校园教务系统 · 稳健配置 · 均衡型');
  for (let i = 0; i < 2; i++) {
    toAttack(t);
    hand(t, 0, { atk: ['a1'], def: [], trk: [] });
    hand(t, 1, { atk: ['a1'], def: [], trk: [] });
    play(t, ['a1', 'pass'], ['pass', 'pass']);
    nextRound(t);
  }
  assert.equal(t.phase, 'end');
  assert.equal(t.final.scored, false);
  assert.deepEqual(t.final.bonus, [0, 0]);
});

test('发牌：同源候选、按战术截取、保底牌、首轮 ≥3 种类型、仅第 3 轮出现唯一 3 级攻击', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const tA = seed % 3;
    const tB = (seed + 1) % 3;
    const s = E.create({ mode: 'formal', seed, teams: [{ name: 'A', cfg: { w: seed % 3, r: seed % 4, t: tA } }, { name: 'B', cfg: { w: (seed + 2) % 3, r: 0, t: tB } }] });
    for (let round = 1; round <= 5; round++) {
      assert.equal(s.round, round);
      const deal = s.deals[s.deals.length - 1];
      s.teams.forEach((tm) => {
        const tac = E.TACTICS[tm.cfg.t];
        const [na, nd] = round === 1 ? tac.init : tac.later;
        assert.equal(tm.cand.a.length, na);
        assert.equal(tm.cand.d.length, nd);
        const ak = tm.cand.a.map((c) => c.k);
        const dk = tm.cand.d.map((c) => c.k);
        if (round === 1) {
          assert.equal(dk[0], E.WEBSITES[tm.cfg.w].fixed, '保底牌占用首个防御候选位');
          assert.ok(new Set(ak).size >= 3, '首轮攻击候选至少 3 种');
          assert.ok(new Set(dk).size >= 3, '首轮防御候选至少 3 种');
          assert.equal(tm.cand.t.length, 2);
          assert.equal(new Set(tm.cand.t.map((c) => c.k)).size, 2);
          if (tm.cfg.r) assert.ok(['a1', 'a2', 'a3', 'a4'].includes(tm.bonus.k), '风险奖励不得抽到 3 级攻击');
          else assert.equal(tm.bonus, null);
        }
        if (round === 3) {
          assert.equal(ak[0], deal.high, '双方获得同一种 3 级攻击候选');
          assert.ok(ak.slice(1).length >= 1 && ak.slice(1).every((k) => !['a5', 'a6'].includes(k)), '另有普通或进阶候选');
          assert.equal(tm.cand.t.length, 2);
        } else {
          assert.ok(ak.every((k) => !['a5', 'a6'].includes(k)), '其余轮次不得出现 3 级攻击');
          if (round !== 1) assert.equal(tm.cand.t.length, 0);
        }
        // 同源：截取自同一序列
        assert.deepEqual(ak.slice(round === 3 ? 1 : 0), deal.a.slice(round === 3 ? 1 : 0, na));
        assert.deepEqual(dk.slice(round === 1 ? 1 : 0), deal.d.slice(round === 1 ? 1 : 0, nd));
      });
      if (round === 5) break;
      // 随机推进：超时补足
      E.step(s);
      while (s.phase !== 'draft' && s.phase !== 'end') E.step(s);
    }
    const highs = s.teams.map((tm) => tm.atk.concat(tm.discard).filter((c) => ['a5', 'a6'].includes(c.k)).length);
    highs.forEach((h) => assert.ok(h <= 1, '每队每场最多 1 张 3 级攻击'));
  }
});

test('选牌超时：保留已选部分、随机补足，保底牌不得弃置', () => {
  const s = match({ w: 2, r: RISK.auth, t: 0 }, { w: 0, r: 0, t: 2 });
  const tm = s.teams[0];
  const pickA = tm.cand.a[4].id;
  must(E.act(s, 0, { kind: 'select', a: [pickA], d: [], t: [] }));
  assert.ok(tm.sel.d.includes(tm.fixedId), '预选自动包含保底牌');
  const fixedKey = tm.cand.d[0].k;
  E.step(s);
  assert.equal(s.phase, 'attack');
  assert.equal(tm.atk.length, 3 + 1, '3 张攻击 + 1 张风险奖励');
  assert.ok(tm.atk.some((c) => c.id === pickA), '保留超时前已选的牌');
  assert.equal(tm.def.length, 3);
  assert.ok(tm.def.some((c) => c.k === fixedKey));
  assert.equal(tm.trk.length, 1);
  assert.equal(s.teams[1].atk.length, 3, '稳健配置无额外攻击');
});

test('防重复与跨阶段：重复提交、过期阶段、跨阶段出牌均被拒绝', () => {
  const s = match();
  const bad = E.act(s, 0, { kind: 'draft', a: [], d: [], t: [] });
  assert.equal(bad.ok, false);
  toAttack(s);
  const id = s.teams[0].atk[0].id;
  assert.equal(E.act(s, 0, { kind: 'defense', pass: true }).ok, false, '跨阶段');
  assert.equal(E.act(s, 0, { kind: 'attack', id, seq: s.seq - 1 }).ok, false, '过期阶段');
  must(E.act(s, 0, { kind: 'attack', id, seq: s.seq }));
  const dup = E.act(s, 0, { kind: 'attack', id });
  assert.equal(dup.ok, false, '重复提交');
  assert.equal(s.teams[0].atk.length, 3, '重复请求不重复消耗');
  E.step(s);
  assert.equal(s.teams[0].atk.length, 2);
});

test('隐私：队伍视图不含对手手牌、候选、选择与随机种子', () => {
  const s = match({ w: 0, r: 1, t: 0 }, { w: 1, r: 2, t: 2 });
  const check = () => {
    const v = JSON.stringify(E.view(s, 0));
    const opp = s.teams[1];
    const ids = [].concat(opp.atk, opp.def, opp.trk, opp.discard, opp.cand ? [].concat(opp.cand.a, opp.cand.d, opp.cand.t) : []).map((c) => c.id);
    ids.forEach((id) => assert.ok(!v.includes(`"${id}"`), `泄露对手卡牌 ${id}`));
    assert.ok(!/"seed"|"rng"|"deals"|"actions"/.test(v));
    const view = E.view(s, 0);
    assert.equal(view.op.atk, undefined);
    assert.equal(view.op.cand, undefined);
    assert.equal(view.op.intel, undefined);
  };
  check();
  must(E.act(s, 1, { kind: 'select', a: [s.teams[1].cand.a[0].id], d: [], t: [] }));
  check();
  for (let i = 0; i < 12; i++) {
    E.step(s);
    check();
  }
  const pv = JSON.stringify(E.publicView(s));
  assert.ok(!/"id":"c\d+"/.test(pv), '大屏视图不含任何卡牌实例');
});

test('原 demo 示例残局（第 2 轮）可以继续打完', () => {
  const s = E.scenario('demo-r2');
  assert.equal(s.round, 2);
  assert.equal(s.teams[0].score, -2);
  let g = 0;
  while (s.phase !== 'end' && g++ < 200) {
    [0, 1].forEach((i) => {
      const a = E.aiAct(s, i);
      if (a) must(E.act(s, i, a));
    });
    if (E.isReady(s)) E.step(s);
  }
  assert.equal(s.phase, 'end');
  assert.equal(s.history.length, 5);
});

test('随机对局压力测试：AI 对战 + 随机超时，状态始终一致', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const cfg = (k) => ({ w: k % 3, r: k % 4, t: (k >> 2) % 3 });
    const mode = seed % 7 === 0 ? 'training' : 'formal';
    const s = E.create({ mode, seed: seed * 7919, teams: [{ name: 'A', cfg: cfg(seed) }, { name: 'B', cfg: cfg(seed * 3 + 1) }] });
    let g = 0;
    while (s.phase !== 'end' && g++ < 400) {
      [0, 1].forEach((i) => {
        if (Math.random() < 0.15) return; // 模拟超时
        const a = E.aiAct(s, i);
        if (a) must(E.act(s, i, a));
      });
      E.step(s);
      const all = [];
      s.teams.forEach((tm) => {
        all.push(...tm.atk, ...tm.def, ...tm.trk, ...tm.discard, ...tm.active.map((z) => z.c));
        assert.ok(tm.off === 0 || tm.off === 1);
      });
      const ids = all.map((c) => c.id);
      assert.equal(new Set(ids).size, ids.length, '卡牌实例不得复制');
    }
    assert.equal(s.phase, 'end');
    assert.equal(s.history.length, s.rounds);
    [0, 1].forEach((i) => {
      const sum = s.history.reduce((acc, h) => acc + h.p[i], 0);
      assert.equal(s.final.base[i], sum, '基础积分 = 各轮得分之和');
      assert.equal(s.final.wins[i], s.history.filter((h) => h.win === i).length);
    });
  }
});
