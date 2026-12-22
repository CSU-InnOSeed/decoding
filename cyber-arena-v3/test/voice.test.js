'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../shared/duo.js');

function player() {
  const pending = new Map(), played = [], names = new Map();
  let serial = 0;
  const document = {
    hidden: false, addEventListener() {}, body: { appendChild() {} },
    createElement() { return { setAttribute() {}, addEventListener() {} }; },
  };
  const env = {
    document, atob, setInterval() {}, Stage3D: { artOn: () => false },
    ArenaDuo: D, ArenaEngine: require('../shared/engine.js'),
    setTimeout(fn) { pending.set(++serial, fn); return serial; },
    clearTimeout(id) { pending.delete(id); },
  };
  env.window = env;
  for (const file of ['voice-data.js', 'arena-voice.js', 'squad.js'])
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'), env);
  for (const { id } of D.ROSTER) {
    for (const line of ['intro', 'attack', 'defense', 'skill', 'victory']) {
      const data = env.ArenaVoiceData[id][line];
      assert.ok(Buffer.from(data, 'base64').length > 1500);
      names.set(data, id + '/' + line);
    }
  }
  assert.equal(names.size, 40);
  const sfx = {
    ok: () => true, master: {},
    ctx: {
      decodeAudioData(bytes, done) { done(names.get(Buffer.from(bytes).toString('base64'))); },
      createGain() { return { gain: {}, context: this, connect() {} }; },
      createBufferSource() {
        return { connect() {}, stop() {}, start() { played.push(this.buffer); this.onended(); } };
      },
    },
  };
  const C = { mode: 'game', src: 'net', ui: { sound: true, fx: false }, net: {}, view: null };
  env.Squad.init({ C, SFX: sfx, FX: { on: () => false }, app: { addEventListener() {} },
    esc: String, render() {}, phaseBanner() {}, toast() {} });
  async function drain() {
    for (const [key, fn] of pending) { pending.delete(key); await fn(); }
    return played.splice(0);
  }
  async function fire(view, phase, seat = 1) {
    env.ArenaVoice.speak(view, sfx, seat, phase);
    return drain();
  }
  return { env, drain, fire, sfx };
}
const team = (...ids) => ({ chars: ids.map(cid => ({ cid })) });
function view(id, cid) {
  return { id, phase: 'attack', round: 1, me: team(cid === 'moon' ? 'fox' : 'moon', cid),
    op: team('star', 'dragon'), final: { win: 'me' } };
}

test('先选角再揭晓，按最终席位说登场台词，重复视图不重播', async () => {
  const { env, drain } = player();
  for (const [i, { id }] of D.ROSTER.entries()) {
    const seat = i % 2;
    const s = D.create({ id: 'online' + i, pick: true, mode: 'formal', seed: 31,
      teams: [{ cfg: { chars: ['moon', 'tide'] } }, { cfg: { chars: ['sun', 'fan'] } }] });
    const update = () => env.Squad.onMatch({ view: D.view(s, 0), you: seat,
      room: { status: 'live', solo: true, seats: [true, true] } });
    update();
    if (s.teams[0].pick.cid[1 - seat] === id)
      assert.ok(D.act(s, 0, { kind: 'pick', seat: 1 - seat, cid: 'crown' }).ok);
    assert.ok(D.act(s, 0, { kind: 'pick', seat, cid: id }).ok);
    update();
    assert.deepEqual(await drain(), []);
    D.step(s);
    update();
    update();
    assert.deepEqual(await drain(), [id + '/intro']);
  }
});

test('每位角色的攻击、防御、胜利按出牌和归属席位播放，隐蔽牌延后', async () => {
  const { fire } = player();
  for (const { id } of D.ROSTER) {
    const v = view(id, id);
    v.reveal = { atk: [{ from: 'op', seat: 1, k: '' }, ...Array(2).fill({ from: 'me', seat: 1, k: 'x' })] };
    assert.deepEqual(await fire(v, 'defense'), [id + '/attack']);
    assert.deepEqual(await fire(v, 'defense'), []);
    v.result = { ev: [{ from: { side: 'op', seat: 1 } }], deployed: { me: [{ seat: 1, k: 'x' }], op: [] } };
    assert.deepEqual(await fire(v, 'settle'), id === 'dragon' ? ['dragon/defense'] : [id + '/defense', 'dragon/attack']);
    v.final.win = 'op';
    assert.deepEqual(await fire(v, 'victory'), []);
    v.final.win = 'me';
    assert.deepEqual(await fire(v, 'victory'), [id + '/victory']);
  }
});

test('八种专属技能匹配触发者，代防不使用被保护角色的语音', async () => {
  const { fire } = player();
  for (const { id } of D.ROSTER) {
    const v = view(id, id);
    const e = { from: { side: 'me', seat: 1 }, to: { side: 'op', seat: 0 } };
    v.result = { ev: [e], deployed: { me: [], op: [] } };
    let phase = 'settle';
    switch (id) {
      case 'star': phase = 'draw'; v.round = 2; break;
      case 'moon': phase = 'attack'; v.me.intel = [{ round: 1 }]; break;
      case 'sun':
        phase = 'defense'; v.mode = 'formal'; v.defHint = true;
        v.reveal = { atk: [{ from: 'op', seat: 0, k: 'x' }] }; break;
      case 'fox': e.stealth = true; break;
      case 'tide': e.focus = 2; e.from.seat = 0; break;
      case 'crown': v.result.deployed.me.push({ seat: 1, k: 'off' }); break;
      case 'fan': case 'dragon':
        e.from = { side: 'op', seat: 0 }; e.to.side = 'me';
        e.def = { by: 1, wing: id === 'dragon' }; e.scrub = id === 'fan'; break;
    }
    assert.equal((await fire(v, phase))[0], id + '/skill');
  }
});

test('语音单独静音、总静音、隐藏页面和取消队列', async () => {
  const { env, fire, sfx, drain } = player();
  env.ArenaVoice.setVolume(0);
  assert.deepEqual(await fire(view('mute', 'sun'), 'intro'), []);
  env.ArenaVoice.setVolume(1);
  env.document.hidden = true;
  assert.deepEqual(await fire(view('hidden', 'sun'), 'intro'), []);
  env.document.hidden = false;
  env.ArenaVoice.speak(view('stop', 'sun'), sfx, 1, 'intro', 500);
  env.ArenaVoice.stop();
  assert.deepEqual(await drain(), []);
  sfx.ok = () => false;
  assert.deepEqual(await fire(view('off', 'sun'), 'intro'), []);
});
