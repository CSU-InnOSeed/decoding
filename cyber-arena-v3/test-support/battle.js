'use strict';
const assert = require('node:assert/strict');
const E = require('../shared/engine.js');
const D = require('../shared/duo.js');

// 2V2 机器人：只替本设备能操控的队员出牌（自己认领的座位，或者没人认领的座位）
function mine(m, seat) {
  return (m.you === 0 || m.you === 1) && (m.you === seat || !m.room.seats[seat]);
}
function choose(c, seat, cid) {
  c.send({ t: 'act', room: c.room.id, seq: c.view.seq, action: { kind: 'pick', seat, cid } });
}
async function confirmPicks(...clients) {
  for (const c of clients) {
    assert.equal(c.view.phase, 'pick');
    const ids = D.normLineup(c.view.me.pick.cid);
    for (const seat of [0, 1]) if (mine(c.last.match, seat) && !c.view.me.pick.ready[seat]) choose(c, seat, ids[seat]);
  }
  for (const c of clients) await c.until((x) => x.view.phase === 'attack', '四人确认后提前进入第 1 轮');
}
function decide(v, seat) {
  if (v.phase === 'pick') return v.me.pick.ready[seat] ? null : { kind: 'pick', seat, cid: D.normLineup(v.me.pick.cid)[seat] };
  const ch = v.me.chars[seat];
  if (!ch || !ch.alive || ch.lock || v.phase === 'end') return null;
  if (v.phase === 'draw') {
    const c = ch.offer.find((z) => (E.CARDS[z.k].type === 'attack' ? ch.atk : ch.def).length < D.HAND_MAX);
    return c ? { kind: 'draw', seat, id: c.id } : null;
  }
  if (v.phase === 'attack') {
    const foe = v.op.chars.find((c) => c.alive && c.seat !== v.me.noFocus);
    const card = ch.atk.find((c) => D.costOf(c.k) <= ch.cp);
    return card && foe ? { kind: 'attack', seat, id: card.id, target: foe.seat } : { kind: 'attack', seat, pass: true };
  }
  if (v.phase === 'defense') {
    for (const x of (v.reveal ? v.reveal.atk : []).filter((z) => z.from === 'op')) {
      const d = ch.def.filter((c) => E.eff(c.k, x.k) > 0).sort((p, q) => E.eff(q.k, x.k) - E.eff(p.k, x.k))[0];
      if (d) return { kind: 'defense', seat, id: d.id, target: x.to };
    }
    return { kind: 'defense', seat, pass: true };
  }
  if (v.phase === 'result') return { kind: 'ready', seat };
  return null;
}
function autoplay(c, stopAt) {
  const sent = new Set();
  c.onMatch = (m) => {
    const v = m.view;
    if (m.room.status !== 'live' || !v || (stopAt && stopAt(v))) return;
    for (const seat of [0, 1]) {
      if (!mine(m, seat)) continue;
      const a = decide(v, seat);
      const key = `${m.room.id}:${v.seq}:${seat}`;
      if (!a || sent.has(key)) continue;
      sent.add(key);
      c.send({ t: 'act', room: m.room.id, seq: v.seq, action: a });
    }
  };
  if (c.last.match) c.onMatch(c.last.match);
}
const ended = (c) => c.view && c.view.phase === 'end' && c.room.status === 'ended';
const AI_WORDS = /GLM|GPT|Gemini|Claude|Kimi|Qwen|DeepSeek|Grok|OpenAI|Anthropic|智谱|通义|月之暗面|深度求索|xAI/i;
function assertPrivate(v) {
  for (const ch of v.op.chars) {
    assert.equal(ch.atk, undefined, '对手区域不含攻击手牌');
    assert.equal(ch.def, undefined, '对手区域不含防御手牌');
    assert.equal(ch.aim, undefined, '对手区域不含出牌意向');
    assert.equal(ch.lock, undefined, '对手区域不含已锁定的选择');
  }
  assert.ok(!JSON.stringify(v.op).includes('"id"'), '对手区域不得包含卡牌实例');
  assert.ok(!AI_WORDS.test(JSON.stringify(v)), '对局数据不出现 AI 名称');
}

module.exports = { mine, choose, confirmPicks, decide, autoplay, ended, AI_WORDS, assertPrivate };
