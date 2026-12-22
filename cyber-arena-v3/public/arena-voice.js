/* Character voice cues. Only consume the player's existing view, never network actions. */
(function (root) {
  'use strict';
  const bank = root.ArenaVoiceData || {};
  let current = null, source = null, timer = null, generation = 0;
  const buffers = new Map(), matches = new Map();
  let volume = 1, bus = null;
  function setVolume(level) {
    if (!Number.isFinite(level)) return;
    volume = Math.min(1, Math.max(0, level));
    if (bus) bus.gain.value = volume;
    if (!volume) stop();
  }
  function output(sfx, cid, line) {
    if (!bus || bus.context !== sfx.ctx) {
      bus = sfx.ctx.createGain();
      bus.gain.value = volume;
      bus.connect(sfx.master);
    }
    // Match two quieter defense clips to the rest of the bank (~ -17.4 LUFS).
    if (line !== 'defense' || (cid !== 'crown' && cid !== 'fan')) return bus;
    const trim = sfx.ctx.createGain();
    trim.gain.value = 10 ** ((cid === 'crown' ? 3.6 : 1.6) / 20);
    trim.connect(bus);
    return trim;
  }
  function stop() {
    generation++;
    clearTimeout(timer);
    if (source) { try { source.stop(); } catch {} source = null; }
  }
  function buffer(ctx, cid, line) {
    const key = cid + '/' + line;
    if (!buffers.has(key)) {
      const raw = Uint8Array.from(atob(bank[cid][line]), c => c.charCodeAt(0));
      const task = new Promise((resolve, reject) => ctx.decodeAudioData(raw.buffer, resolve, reject));
      buffers.set(key, task);
      task.catch(() => buffers.delete(key));
    }
    return buffers.get(key);
  }
  function play(v, sfx, cues, delay) {
    if (!volume || !cues.length || !sfx.ok() || document.hidden) return;
    stop();
    const stamp = generation;
    async function next() {
      if (stamp !== generation || !cues.length) return;
      const [cid, line] = cues.shift();
      try {
        const clip = await buffer(sfx.ctx, cid, line);
        if (stamp !== generation || !sfx.ok() || document.hidden || current !== v.id) return;
        const node = sfx.ctx.createBufferSource();
        node.buffer = clip;
        node.connect(output(sfx, cid, line));
        node.onended = () => {
          if (stamp !== generation) return;
          source = null;
          timer = setTimeout(next, 75);
        };
        source = node;
        node.start();
      } catch { if (stamp === generation) next(); }
    }
    timer = setTimeout(next, delay);
  }
  function cues(v, phase, seat) {
    if (!matches.has(v.id)) {
      if (matches.size >= 12) matches.delete(matches.keys().next().value);
      matches.set(v.id, new Set());
    }
    const seen = matches.get(v.id), out = [];
    const actor = (side, i) => v[side]?.chars?.[i]?.cid;
    const first = (side, cid) => v[side].chars.findIndex(c => c.cid === cid);
    function add(side, i, line, tag = line) {
      const cid = actor(side, i);
      if (!bank[cid]?.[line]) return;
      const key = [v.round, side, i, tag].join('/');
      if (seen.has(key)) return;
      seen.add(key);
      out.push({cid, side, line, local: side === 'me' && i === seat});
    }
    if (phase === 'intro' && v.round === 1 && v.phase === 'attack') add('me',seat,'intro');
    if (phase === 'victory' && v.final?.win === 'me') add('me',seat,'victory');
    if (phase === 'draw' && v.round === 2 && v.me.chars.some(c => c.cid === 'star' && c.alive !== false)) add('me',first('me','star'),'skill');
    if (phase === 'attack' && v.me.intel?.some(x => x.round === v.round) && v.me.chars.some(c => c.cid === 'moon' && c.alive !== false)) add('me',first('me','moon'),'skill');
    if (phase === 'defense') {
      for (const a of v.reveal?.atk || []) if (a.k) add(a.from,a.seat,'attack');
      if (v.defHint && v.mode === 'formal' && v.me.chars.some(c => c.cid === 'sun' && c.alive !== false) && v.reveal?.atk.some(a => a.from === 'op' && a.k))
        add('me',first('me','sun'),'skill');
    }
    if (phase === 'settle' && v.result) {
      const r = v.result;
      for (const e of r.ev) {
        const {side,seat:i} = e.from;
        if (e.stealth) add(side,i,'skill');
        if (e.focus === 2) add(side,first(side,'tide'),'skill');
        if (e.scrub || e.def?.wing) add(e.to.side,e.def.by,'skill');
      }
      for (const side of ['me','op']) for (const d of r.deployed[side])
        add(side,d.seat,d.k === 'off' ? 'skill' : 'defense');
      for (const e of r.ev) add(e.from.side,e.from.seat,'attack');
    }
    // Only the first passive callout per character each match. Active cutoffs always matter.
    const used = new Set();
    return out.sort((a,b) => Number(b.line === 'skill') - Number(a.line === 'skill') || Number(b.local) - Number(a.local))
      .filter(x => {
        if (used.has(x.cid) || used.size >= 4) return false;
        if (x.line === 'skill' && x.cid !== 'crown') {
          if (seen.has('passive/'+x.side+'/'+x.cid)) return false;
          seen.add('passive/'+x.side+'/'+x.cid);
        }
        used.add(x.cid);
        return true;
      }).map(x => [x.cid,x.line]);
  }
  function speak(v, sfx, seat, phase, delay = 0) {
    try {
      if (current !== v.id) { stop(); current = v.id; }
      play(v,sfx,cues(v,phase,seat),delay);
    } catch { /* The match continues even when audio is unavailable. */ }
  }
  root.ArenaVoice = { speak, stop, setVolume };
  root.document?.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
})(window);
