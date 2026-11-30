/* 合成音效：不依赖任何音频文件，全部由 WebAudio 实时生成 */
const KEY = 'ca_muted';
let ctx = null;
let muted = localStorage.getItem(KEY) === '1';

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, { type = 'sine', dur = 0.15, gain = 0.18, at = 0, slide = 0 } = {}) {
  const c = ac(), t0 = c.currentTime + at;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(c.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}

function noise(dur = 0.3, gain = 0.2, at = 0) {
  const c = ac(), t0 = c.currentTime + at;
  const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
  f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
  s.buffer = buf; g.gain.value = gain;
  s.connect(f).connect(g).connect(c.destination);
  s.start(t0);
}

const SFX = {
  tap: () => tone(880, { type: 'triangle', dur: 0.06, gain: 0.08 }),
  select: () => tone(660, { type: 'triangle', dur: 0.08, gain: 0.1 }),
  ok: () => { tone(660, { dur: 0.12 }); tone(880, { dur: 0.14, at: 0.1 }); tone(1320, { dur: 0.25, at: 0.2, gain: 0.14 }); },
  no: () => { tone(220, { type: 'sawtooth', dur: 0.25, gain: 0.1, slide: -80 }); tone(165, { type: 'sawtooth', dur: 0.35, at: 0.12, gain: 0.1, slide: -60 }); },
  send: () => tone(520, { type: 'triangle', dur: 0.12, gain: 0.12, slide: 400 }),
  buzz: () => { tone(1400, { type: 'square', dur: 0.08, gain: 0.12 }); tone(1400, { type: 'square', dur: 0.08, gain: 0.12, at: 0.1 }); noise(0.2, 0.12, 0.2); },
  round: () => { tone(440, { dur: 0.1 }); tone(660, { dur: 0.1, at: 0.1 }); tone(990, { dur: 0.2, at: 0.2, gain: 0.14 }); },
  tick: () => tone(1000, { type: 'square', dur: 0.03, gain: 0.04 }),
  win: () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, { dur: 0.3, at: i * 0.11, gain: 0.14 })),
  lose: () => [400, 350, 300, 250].forEach((f, i) => tone(f, { type: 'triangle', dur: 0.25, at: i * 0.13, gain: 0.12 })),
  lottery: () => [784, 988, 1175, 1568].forEach((f, i) => tone(f, { dur: 0.5, at: i * 0.15, gain: 0.14, type: 'triangle' })),
  alarm: () => { tone(880, { type: 'square', dur: 0.12, gain: 0.08 }); tone(880, { type: 'square', dur: 0.12, gain: 0.08, at: 0.18 }); }
};

export const sound = {
  get muted() { return muted; },
  toggle() { muted = !muted; localStorage.setItem(KEY, muted ? '1' : '0'); if (!muted) this.play('tap'); return muted; },
  play(name) { if (muted) return; try { SFX[name] && SFX[name](); } catch (e) { /* 浏览器未允许播放时静默 */ } },
  unlock() { try { ac(); } catch (e) { /* ignore */ } }
};

document.addEventListener('pointerdown', () => sound.unlock(), { once: true });
document.addEventListener('keydown', () => sound.unlock(), { once: true });
