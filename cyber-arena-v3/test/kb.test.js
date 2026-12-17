// v2 知识库与新机制测试：克制表完整性、部分缓解计分、多对多克制、威胁情报、扩展卡池发牌保证
const test = require('node:test');
const assert = require('node:assert/strict');
const KB = require('../shared/kb.js');
const E = require('../shared/engine.js');

let n = 0;
function hand(s, i, h) {
  const t = s.teams[i];
  const mk = (k) => ({ k, id: `y${i}_${k}_${++n}` });
  for (const z of ['atk', 'def', 'trk', 'discard']) if (h[z]) t[z] = h[z].map(mk);
}
const idOf = (arr, k) => {
  const c = arr.find((x) => x.k === k);
  assert.ok(c, `手牌中缺少 ${k}`);
  return c.id;
};
const must = (r) => assert.equal(r.ok, true, r.err);
function match(pool, cfgA = { w: 0, r: 0, t: 1 }, cfgB = { w: 1, r: 0, t: 1 }) {
  const s = E.create({ mode: 'formal', pool, seed: 99, teams: [{ name: 'A', cfg: cfgA }, { name: 'B', cfg: cfgB }] });
  while (s.phase !== 'attack') E.step(s);
  return s;
}
function play(s, atk, def) {
  [0, 1].forEach((i) => must(E.act(s, i, atk[i] === 'pass' ? { kind: 'attack', pass: true } : { kind: 'attack', id: idOf(s.teams[i].atk, atk[i]) })));
  E.step(s);
  [0, 1].forEach((i) => {
    if (s.teams[i].lock || def[i] === undefined) return;
    must(E.act(s, i, def[i] === 'pass' ? { kind: 'defense', pass: true } : def[i] === 'off' ? { kind: 'defense', id: 'off' } : { kind: 'defense', id: idOf(s.teams[i].def, def[i]) }));
  });
  E.step(s);
  return s.result;
}

test('知识库完整：克制关系只指向攻击牌，每张牌都有出处，卡池内每张攻击都有解法', () => {
  const atk = Object.keys(KB.ATTACKS);
  for (const [k, d] of Object.entries(KB.DEFENSES)) {
    assert.ok(d.full.length + d.part.length > 0, `${k} 至少克制或缓解一种攻击`);
    [...d.full, ...d.part].forEach((a) => assert.ok(atk.includes(a), `${k} 指向未知攻击 ${a}`));
    assert.ok(!d.full.some((a) => d.part.includes(a)), `${k} 不能对同一攻击既完全防御又部分缓解`);
    assert.ok(d.refs.length && d.desc && d.limit, `${k} 缺少出处、说明或局限`);
  }
  for (const [k, a] of Object.entries(KB.ATTACKS)) assert.ok(a.refs.length && a.desc && a.case && a.point && [1, 2, 3].includes(a.power), `${k} 字段不全`);
  for (const [name, P] of Object.entries(KB.POOLS)) {
    const all = P.normal.concat(P.high);
    all.forEach((a) => {
      const inPool = P.def.filter((d) => E.eff(d, a) > 0);
      assert.ok(inPool.length, `${name} 卡池中 ${a} 没有任何防御`);
      if (a !== 'a16') assert.ok(P.def.some((d) => E.eff(d, a) === 2), `${name} 卡池中 ${a} 没有完全防御`);
    });
    P.def.forEach((d) => assert.ok(all.some((a) => E.eff(d, a) > 0), `${name} 卡池中 ${d} 派不上用场`));
    P.normal.forEach((a) => assert.ok(KB.ATTACKS[a].power < 3, `${a} 是 3 级攻击，只能放进 high`));
    P.high.forEach((a) => assert.equal(KB.ATTACKS[a].power, 3));
  }
  // 方案书经典卡池保持原有一一对应（另加一条有出处的部分缓解：独立核验可缓解恶意宏附件）
  ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].forEach((a, i) => assert.equal(E.eff('d' + (i + 1), a), 2));
});

test('立绘区域都在原图内，且不截到半个水印', () => {
  for (const [k, c] of Object.entries(KB.CAST)) {
    const [fx, fy, fs] = c.face;
    const [bx, by, bw, bh] = c.bust;
    assert.ok(fx >= 0 && fy >= 0 && fx + fs <= KB.SHEET.w && fy + fs <= KB.SHEET.h, `${k} 头像越界`);
    assert.ok(bx >= 0 && by >= 0 && bx + bw <= KB.SHEET.w && by + bh <= KB.SHEET.h, `${k} 半身像越界`);
    assert.ok(fy + fs <= 1597 && by + bh <= 1597, `${k} 裁切不得截到底部水印`);
  }
  E.TACTICS.forEach((t) => assert.ok(KB.CAST[t.cast], '战术指挥官必须是已知角色'));
  Object.values(KB.TRICKS).forEach((t) => assert.ok(KB.CAST[t.cast], '锦囊角色必须是已知角色'));
});

test('角色穿插：每张牌有主理角色和理由，攻防对位时两边不是同一个角色', () => {
  const lead = {};
  for (const [k, d] of Object.entries(Object.assign({}, KB.ATTACKS, KB.DEFENSES))) {
    assert.ok(KB.CAST[d.cast], `${k} 的主理角色必须是已知角色`);
    assert.ok(d.castWhy && d.castWhy.length >= 8, `${k} 缺少角色理由`);
    assert.equal(E.CARDS[k].cast, d.cast, `${k} 的角色要原样进入规则引擎`);
    lead[d.cast] = (lead[d.cast] || 0) + 1;
  }
  // 不再是「攻击全归 GLM、防御全归 GPT」，但 GLM 仍是出手最多的攻击担当，GPT 仍是防御担当
  const atkBy = (c) => Object.values(KB.ATTACKS).filter((a) => a.cast === c).length;
  const defBy = (c) => Object.values(KB.DEFENSES).filter((d) => d.cast === c).length;
  assert.ok(atkBy('glm') < Object.keys(KB.ATTACKS).length && defBy('gpt') < Object.keys(KB.DEFENSES).length);
  KB.CAST_ORDER.forEach((c) => {
    assert.ok(atkBy('glm') >= atkBy(c), `GLM 应是出手最多的攻击担当（${c}）`);
    assert.ok(defBy('gpt') >= defBy(c), `GPT 应是守住最多的防御担当（${c}）`);
  });
  // 十个角色都至少主理一张牌或一张锦囊
  Object.values(KB.TRICKS).forEach((t) => { lead[t.cast] = (lead[t.cast] || 0) + 1; });
  KB.CAST_ORDER.forEach((c) => assert.ok(lead[c] >= 1, `${c} 没有主理任何牌`));
  // 一张攻击和能完全防御 / 部分缓解它的防御，主理角色不同，对局演出里两边总是两个角色
  for (const [dk, d] of Object.entries(KB.DEFENSES)) {
    d.full.concat(d.part).forEach((a) => assert.notEqual(KB.ATTACKS[a].cast, d.cast, `${a} 与 ${dk} 是同一个角色`));
  }
});

test('部分缓解：伤害减 1、不加分、不建立持续状态、不触发公开风险', () => {
  const s = match('ai', { w: 0, r: 0, t: 1 }, { w: 1, r: 3, t: 1 }); // B 公开风险：资料共享管理不足（a5）
  hand(s, 0, { atk: ['a7', 'a5'], def: [] });
  hand(s, 1, { atk: ['a8'], def: ['d8', 'd16'] });
  let r = play(s, ['a7', 'a8'], ['pass', 'd8']); // B 用 WAF 缓解 SQL 注入
  assert.equal(r.dirs[0].kind, 'mitigate');
  assert.deepEqual([r.dirs[0].atk, r.dirs[0].def], [1, -1]);
  assert.equal(s.teams[1].defOk, 0);
  assert.equal(s.teams[1].mit, 1);
  assert.equal(s.teams[1].active.length, 0);
  assert.ok(s.teams[1].discard.some((c) => c.k === 'd8'), '缓解用掉的牌进入可恢复弃牌区');
  E.step(s);
  if (s.phase === 'trick') E.step(s);
  while (s.phase !== 'attack') E.step(s);
  hand(s, 1, { atk: ['a8'], def: ['d16'] });
  r = play(s, ['a5', 'a8'], ['pass', 'd16']); // 3 级攻击命中风险项，但被部分缓解
  assert.equal(r.dirs[0].kind, 'mitigate');
  assert.deepEqual([r.dirs[0].atk, r.dirs[0].def], [2, -2], '缓解时不叠加公开风险');
});

test('多对多：多因素认证挡下弱口令爆破后持续生效，下一轮同样自动挡下密码盗用', () => {
  const s = match('extended');
  hand(s, 0, { atk: ['a8', 'a3'], def: [] });
  hand(s, 1, { atk: ['a1', 'a1'], def: ['d3'] });
  let r = play(s, ['a8', 'a1'], ['pass', 'd3']);
  assert.equal(r.dirs[0].kind, 'block');
  assert.ok(r.dirs[0].sustain);
  E.step(s);
  if (s.phase === 'trick') E.step(s);
  while (s.phase !== 'attack') E.step(s);
  must(E.act(s, 0, { kind: 'attack', id: idOf(s.teams[0].atk, 'a3') }));
  must(E.act(s, 1, { kind: 'attack', id: idOf(s.teams[1].atk, 'a1') }));
  E.step(s);
  assert.equal(s.teams[1].lock && s.teams[1].lock.auto, 'active', '持续防御自动锁定');
  must(E.act(s, 0, { kind: 'defense', pass: true }));
  E.step(s);
  assert.equal(s.result.dirs[0].kind, 'active');
});

test('威胁情报：在其他锦囊之后执行，只让发动方看到对手一张攻击牌', () => {
  const s = match('extended');
  hand(s, 0, { atk: ['a7'], def: ['d1'], trk: [] });
  hand(s, 1, { atk: ['a1'], def: ['d2'], trk: ['t4'] });
  play(s, ['pass', 'pass'], []);
  E.step(s);
  assert.equal(s.phase, 'trick');
  must(E.act(s, 1, { kind: 'trick', id: idOf(s.teams[1].trk, 't4') }));
  E.step(s);
  assert.equal(s.teams[1].threat.k, 'a7');
  assert.equal(E.view(s, 1).me.threat.k, 'a7');
  assert.equal(E.view(s, 0).me.threat, null, '对手看不到威胁情报结果');
  assert.ok(!JSON.stringify(E.view(s, 0)).includes('"threat":{'), '视图不泄露对方情报');
  // 对手没有攻击牌时不能发动
  assert.equal(E.legalTrick(s.teams[1], { atk: [] }, 't4'), false);
});

test('扩展卡池发牌：防御候选保证含有所有战术都看得到的攻击的解法；经典卡池保持随机', () => {
  for (const pool of ['extended', 'ai']) {
    for (let seed = 1; seed <= 200; seed++) {
      const s = E.create({ mode: 'formal', pool, seed, teams: [{ name: 'A', cfg: { w: seed % 3, r: 0, t: seed % 3 } }, { name: 'B', cfg: { w: 0, r: 0, t: (seed + 1) % 3 } }] });
      for (let round = 1; round <= 5; round++) {
        const d = s.deals[s.deals.length - 1];
        const seen = d.a.slice(0, round === 1 ? 4 : 2);
        const head = round === 1 ? d.d.slice(1, 3) : d.d.slice(0, 1);
        assert.ok(head.every((k) => seen.some((a) => E.eff(k, a) === 2)), `${pool} 种子 ${seed} 第 ${round} 轮防御候选没有对应解法`);
        if (round === 1) assert.equal(new Set(d.d.slice(0, 4)).size, 4, '首轮前 4 个防御候选互不相同');
        assert.ok(d.a.concat(d.d, d.t).every((k) => E.POOLS[pool].normal.concat(E.POOLS[pool].def, E.POOLS[pool].trk).includes(k)), '候选不超出卡池');
        if (round === 5) break;
        E.step(s);
        while (s.phase !== 'draft' && s.phase !== 'end') E.step(s);
      }
    }
  }
});

test('三种卡池的 AI 对战压力测试：状态始终一致，卡牌实例不复制', () => {
  for (const pool of E.POOL_KEYS) {
    for (let seed = 1; seed <= 150; seed++) {
      const s = E.create({ mode: seed % 5 ? 'formal' : 'training', pool, seed: seed * 104729, teams: [{ name: 'A', cfg: { w: seed % 3, r: seed % 4, t: seed % 3 } }, { name: 'B', cfg: { w: (seed + 1) % 3, r: (seed + 2) % 4, t: (seed + 2) % 3 } }] });
      let g = 0;
      while (s.phase !== 'end' && g++ < 400) {
        [0, 1].forEach((i) => {
          if (Math.random() < 0.1) return;
          const a = E.aiAct(s, i);
          if (a) must(E.act(s, i, a));
        });
        E.step(s);
        const ids = [];
        s.teams.forEach((tm) => ids.push(...[...tm.atk, ...tm.def, ...tm.trk, ...tm.discard, ...tm.active.map((z) => z.c)].map((c) => c.id)));
        assert.equal(new Set(ids).size, ids.length);
      }
      assert.equal(s.phase, 'end');
      assert.equal(s.final.total[0] - s.final.bonus[0], s.teams[0].score);
      s.history.forEach((h) => h.kinds.forEach((k) => assert.ok(['none', 'active', 'off', 'block', 'mitigate', 'hit'].includes(k))));
    }
  }
});
