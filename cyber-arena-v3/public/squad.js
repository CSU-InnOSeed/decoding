/* 2V2 组队攻防 · 选手端
   大厅阵容与 3D 角色选取、2V2 对战页面（保卫服务器：双方对峙 + 服务器血量 + 抽卡三选一 + 手牌 + 计时）、离线 2V2 人机练习。
   index.html 的主脚本启动时调用 Squad.init(api) 接入：共用联机连接、音效、提示和卡面样式。 */
(function (root) {
  'use strict';
  if (!root.ArenaDuo || !root.ArenaEngine || !root.Stage3D) {
    // 2V2 脚本没加载到（例如页面由还没升级的旧版服务器提供，它不认识 /duo.js）：退回经典赛制，页面其余部分照常工作
    const none = () => '';
    root.Squad = { init() {}, onMatch() {}, onView() {}, renderGame: none, lobbyPanel: none, homePanel: none, needsMe: () => false, onError() {}, close() {} };
    return;
  }
  const E = root.ArenaEngine;
  const D = root.ArenaDuo;
  const ST = root.Stage3D;
  const KB = root.ArenaKB || {};
  const doc = root.document;
  const CARDS = E.CARDS;
  const nameOf = E.nameOf;
  const sign = E.sign;
  const SEAT = ['A', 'B'];
  const R = (cid) => D.BY_ID[cid] || D.ROSTER[0];
  // 场地站位（世界坐标 x, z）：本队在左、对手在右，队员 A 在外侧靠前，队员 B 在内侧靠后；两队的服务器机柜在各自身后外侧
  const SPOT = { me: [[-1.85, 0.75], [-0.9, -0.4]], op: [[1.85, 0.75], [0.9, -0.4]] };
  const SHOT = { me: [0.3, 0.95, 0.9], op: [1, 0.36, 0.4] }; // 攻击弹道：本队青、对手红
  const LINGER = Object.keys(CARDS).filter((k) => CARDS[k].linger); // 命中后会留在服务器上的攻击
  const blank = () => ({ id: '', target: -1 });
  let A = null; // 主页面接口

  const S = {
    you: -1, // 本设备认领的座位
    seats: [false, false], // 本队哪些座位已被设备认领
    seat: -1, // 当前操作（查看）的队员
    manual: -1, // 玩家在这一阶段手动切换过队员（记录 seq）
    pick: [blank(), blank()],
    pending: {},
    focus: '',
    dealt: '',
    beams: [],
    field: null,
    stage: null,
    // 结算演出期间，场地和状态栏停在结算前，随演出一步步更新
    srvShown: null, // 服务器血量 [本队, 对手]
    stShown: null, // 服务器上的持续效果
    wallShown: null, // 防火墙：0 无 / 1 本轮后撤下 / 2 下一轮还在
    shieldShown: null, // 持续防御护盾（站位 key 的集合）
    lostShown: {},
    playing: false,
    playId: 0, // 每段结算演出的编号：新阶段到来时作废旧演出
    evIdx: 0, // 演出中已揭晓的攻击条目数
    tickIdx: 0, // 演出中已揭晓的持续效果条目数
    scoreHold: null, // 演出期间比分停在结算前，演完再滚动
    skip: false,
    gx: '', // 抽卡浮层当前对应的「阶段:队员:候选」
    gxT0: 0, // 这次翻牌动画开始的时刻
    gxDone: 0,
    flipped: new Set(), // 已经翻过牌的「阶段:队员」：来回切换队员时不重播翻牌
    fresh: new Set(), // 这一阶段新到手的牌（保底补牌、抽到的），手牌里标 NEW
    sel: null,
    home: null,
    aimT: 0,
    aimKey: '',
    lastLocal: null,
  };

  const esc = (v) => A.esc(v);
  const art = () => !!ST && ST.artOn();
  const faceUrl = (cid) => ST.srcOf(cid + '-face');
  const byId = (arr, id) => (arr || []).find((c) => c.id === id) || null;
  const isLocal = () => A.C.src === 'local';
  const fxOn = () => A.FX.on();
  const styleOf = (cid) => D.STYLES[R(cid).style];
  const hpOf = (cid) => R(cid).hp || styleOf(cid).hp;
  const isAtk = (k) => !!CARDS[k] && CARDS[k].type === 'attack';
  const fitsHand = (ch, c) => !!c && (isAtk(c.k) ? ch.atk : ch.def).length < D.HAND_MAX;
  const btn = (label, act, primary, disabled, extra) => `<button class="btn ${primary ? 'primary' : ''} ${extra || ''}" data-sq="${act}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  function face(cid, cls) {
    return art() ? `<span class="sq-face ${cls || ''}" style="background-image:url('${faceUrl(cid)}')"></span>` : `<span class="sq-face none ${cls || ''}">${esc(R(cid).name.slice(0, 1))}</span>`;
  }
  function hpBar(hp, max, side, lost) {
    let h = '';
    for (let i = 0; i < max; i++) h += `<i class="${i < hp ? 'on' : i < hp + (lost || 0) ? 'lost' : ''}"></i>`;
    return `<span class="sq-hp ${side || ''}" role="img" aria-label="服务器血量 ${hp}/${max}">${h}</span>`;
  }
  function canAct(seat) {
    if (isLocal()) return true;
    return S.you === seat || !S.seats[seat];
  }
  const sideIdx = (side) => (side === 'me' ? 0 : 1);
  const srvHp = (v, side) => (S.srvShown ? S.srvShown[sideIdx(side)] : v[side].server.hp);
  const statusOf = (v, side) => (S.stShown ? S.stShown[sideIdx(side)] : v[side].status);
  const wallState = (walls, round) => (!walls || !walls.length ? 0 : walls.some((w) => w.until > round) ? 2 : 1);
  const wallOf = (v, side) => (S.wallShown ? S.wallShown[sideIdx(side)] : wallState(v[side].walls, v.round));
  const incoming = (v) => (v.reveal ? v.reveal.atk.filter((x) => x.from === 'op') : []);
  // 这名队员手里能清除本队服务器上持续效果的牌
  const curesOf = (v, ch) => ch.def.filter((c) => v.me.status.some((z) => E.eff(c.k, z.k) === 2));
  function shieldKeys(v) {
    const out = new Set();
    ['me', 'op'].forEach((side) => v[side].chars.forEach((ch) => ch.active.length && out.add(side + ch.seat)));
    return out;
  }
  function resetShown() {
    S.srvShown = null;
    S.stShown = null;
    S.wallShown = null;
    S.shieldShown = null;
    S.lostShown = {};
  }

  /* ================= 2V2 卡面：稀有度边框 + 通用图标 + 能力标签（人物只出现在场地上） ================= */
  const iconOf = (k) => (root.CARD_ICONS && root.CARD_ICONS[k]) || A.glyph(CARDS[k].family);
  function cardFace(c, o) {
    o = o || {};
    const k = c.k;
    const d = CARDS[k];
    const r = D.rarity(k);
    const atk = d.type === 'attack';
    const ok = A.inPool(o.pool || A.poolOfView(A.C.view));
    let stat;
    let meter;
    if (atk) {
      stat = `伤害 ${d.power}`;
      meter = A.pips(d.power, 3);
    } else if (d.stand) {
      stat = `防火墙 · ${d.stand} 轮`;
      meter = A.pips(d.stand, 2);
    } else {
      stat = d.dur === 2 ? '可留守 2 轮' : '单次防御';
      meter = A.pips(d.dur, 2);
    }
    const tags = [];
    if (atk && d.linger) tags.push(['lg', `持续 · ${d.linger.name}`]);
    if (d.stand) tags.push(['wall', '护住两路']);
    if (!atk && d.dur === 2) tags.push(['dur', '挡下后留守']);
    if (!atk && o.hint) {
      const cu = LINGER.filter((a) => ok(a) && E.eff(k, a) === 2);
      if (cu.length) tags.push(['cure', '清除' + cu.map((a) => `「${CARDS[a].linger.name}」`).join('')]);
    }
    let tx = '';
    if (o.hint) {
      if (atk) {
        const stop = d.stop.filter(ok);
        tx = stop.length ? '克星：' + stop.map(nameOf).join('、') : '本卡池没有完全克星';
      } else {
        const full = d.full.filter(ok);
        const part = d.part.filter(ok);
        tx = full.length ? '完全防御：' + full.map(nameOf).join('、') : part.length ? '缓解：' + part.map(nameOf).join('、') : '本卡池没有它能对付的攻击';
      }
    } else tx = atk ? d.scene || '' : KB.FAMILY && KB.FAMILY[d.family] ? KB.FAMILY[d.family] + '防线' : '';
    const badge = o.badge ? `<span class="gc-badge ${o.badge[0]}">${esc(o.badge[1])}</span>` : '';
    return `<span class="gc-face"><span class="gc-top"><b class="gc-r">${r}</b><span class="gc-type">${atk ? '攻击' : '防御'}</span><span class="gc-code">${A.codeOf(k)}</span></span>${badge}<span class="gc-art"><span class="gc-ic">${iconOf(k)}</span></span><span class="gc-nm">${esc(d.name)}</span><span class="gc-en">${esc(d.en || '')}</span><span class="gc-stat"><b>${stat}</b>${meter}</span>${tags.length ? `<span class="gc-tags">${tags.map((t) => `<i class="${t[0]}">${esc(t[1])}</i>`).join('')}</span>` : ''}${tx ? `<span class="gc-tx">${esc(tx)}</span>` : ''}</span>`;
  }
  function cardHtml(c, o) {
    o = o || {};
    const d = CARDS[c.k];
    const r = D.rarity(c.k);
    const label = `${d.name} · ${r} · ${d.type === 'attack' ? '攻击 · 伤害 ' + d.power : '防御'}${o.badge ? ' · ' + o.badge[1] : ''}`;
    return `<button class="gc ${d.type === 'attack' ? 'atk' : 'def'} r-${r} ${o.sel ? 'sel' : ''} ${o.fresh ? 'new' : ''} ${o.mini ? 'mini' : ''}" ${o.attr || 'data-sq="noop"'} ${o.disabled ? 'disabled' : ''} aria-pressed="${!!o.sel}" aria-label="${esc(label)}">${cardFace(c, o)}</button>`;
  }
  function offCardHtml(sel) {
    return `<button class="gc off r-SR ${sel ? 'sel' : ''}" data-sq="card:off" aria-pressed="${!!sel}" aria-label="紧急断网 · 专属技能"><span class="gc-face"><span class="gc-top"><b class="gc-r">技能</b><span class="gc-type">断网</span><span class="gc-code">SYS-00</span></span><span class="gc-art"><span class="gc-ic">${A.glyph('off')}</span></span><span class="gc-nm">紧急断网</span><span class="gc-en">专属技能 · 每场一次</span><span class="gc-stat"><b>本队 −${D.OFF_COST}</b></span><span class="gc-tags"><i class="wall">这一路攻击全部无效</i></span><span class="gc-tx">被断网的队员下一轮不能攻击</span></span></button>`;
  }

  /* ================= 离线 2V2 人机 ================= */
  const Local = {
    start(lineup) {
      const C = A.C;
      const ids = D.ROSTER.map((r) => r.id).filter((id) => !lineup.includes(id)).sort(() => Math.random() - 0.5); // 陪练避开你的阵容，场上四个角色各不相同
      S.lastLocal = lineup.slice();
      const s = D.create({ id: 'L' + Date.now(), mode: 'ai', pool: C.ui.homePool || 'extended', seed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, teams: [{ name: '你的小队', cfg: { chars: lineup } }, { name: '陪练小队', cfg: { chars: ids.slice(0, 2) } }] });
      C.src = 'local';
      C.local = s;
      C.view = null;
      C.room = { mode: 'ai', status: 'live' };
      S.you = -1;
      S.seats = [false, false];
      this.ai();
      onView(D.view(s, 0), C.room);
    },
    ai() {
      const s = A.C.local;
      for (const seat of [0, 1]) {
        const a = D.aiAct(s, 1, seat);
        if (a) D.act(s, 1, Object.assign(a, { seq: s.seq }));
      }
    },
    act(a) {
      const s = A.C.local;
      if (!s) return;
      const r = D.act(s, 0, Object.assign({ seq: s.seq }, a));
      if (!r.ok) return A.toast(r.err, 'err');
      if (r.aim) return;
      this.ai();
      let g = 0;
      while (D.isReady(s) && g++ < 10) {
        D.step(s);
        this.ai();
      }
      onView(D.view(s, 0), A.C.room);
    },
  };
  function homeLineup() {
    if (!S.home) S.home = D.normLineup(A.store.get('ca.duoLineup', []));
    return S.home;
  }
  function startLocal(again) {
    const lu = again && S.lastLocal ? S.lastLocal : homeLineup();
    Local.start(D.normLineup(lu));
  }

  /* ================= 提交与意向 ================= */
  function send(seat, action) {
    const C = A.C;
    const v = C.view;
    if (!v) return;
    const key = v.seq + ':' + seat;
    if (S.pending[key]) return;
    A.SFX.lock();
    S.manual = -1;
    if (isLocal()) return Local.act(Object.assign({ seat }, action));
    S.pending[key] = true;
    if (!A.Net.send({ t: 'act', room: C.room.id, seq: v.seq, action: Object.assign({ seat }, action) })) delete S.pending[key];
    renderGame();
  }
  // 锁定前的意向同步给队友（对手看不到），方便商量集火和掩护
  function aim(seat) {
    const C = A.C;
    const v = C.view;
    if (!v || isLocal() || !C.room || C.room.status !== 'live') return;
    if (v.phase !== 'attack' && v.phase !== 'defense') return;
    const p = S.pick[seat];
    const key = [v.seq, seat, p.id, p.target].join(':');
    if (key === S.aimKey) return;
    S.aimKey = key;
    clearTimeout(S.aimT);
    S.aimT = setTimeout(() => {
      if (A.Net.ws && A.Net.ws.readyState === 1 && A.C.view && A.C.view.seq === v.seq) A.Net.send({ t: 'act', room: C.room.id, seq: v.seq, action: { kind: 'aim', seat, id: p.id, target: p.target } });
    }, 250);
  }

  /* ================= 视图更新 ================= */
  function onMatch(m) {
    const C = A.C;
    const live = ['live', 'paused'].includes(m.room.status);
    if (C.src === 'local' && C.mode === 'game' && !live) return; // 人机进行中，不被旧的联机结果打断
    if (C.src === 'local' && C.mode === 'game' && live) A.toast('联机对局已开始，已切换到联机对战');
    C.src = 'net';
    C.local = null;
    S.you = m.you === 0 || m.you === 1 ? m.you : -1;
    S.seats = (m.room && m.room.seats) || [false, false];
    onView(m.view, m.room);
  }
  function onView(v, room) {
    const C = A.C;
    const prev = C.view && C.view.fmt === 'duo' ? C.view : null;
    const fresh = !prev || prev.id !== v.id;
    if (room) {
      C.room = room;
      if (room.now) C.net.offset = room.now - Date.now();
    }
    C.view = v;
    C.mode = 'game';
    const step = fresh || prev.seq !== v.seq;
    if (step) {
      S.pick = [blank(), blank()];
      S.pending = {};
      S.aimKey = '';
      S.focus = ''; // 讲解栏回到本阶段的提示
      // 新阶段到了：作废上一段演出，界面直接显示最新状态
      S.playId++;
      S.playing = false;
      resetShown();
      S.scoreHold = null;
      // 新到手的牌：和上一阶段的手牌比（保底补牌、抽卡收下的），手牌里标出来
      S.fresh = new Set();
      if (prev && !fresh) {
        const had = new Set();
        prev.me.chars.forEach((ch) => ch.atk.concat(ch.def).forEach((c) => had.add(c.id)));
        v.me.chars.forEach((ch) => ch.atk.concat(ch.def).forEach((c) => had.has(c.id) || S.fresh.add(c.id)));
      }
    } else {
      Object.keys(S.pending).forEach((k) => {
        const ch = v.me.chars[+k.split(':')[1]];
        if (ch && ch.lock) delete S.pending[k];
      });
    }
    if (fresh) {
      if (root.scrollY > 80) root.scrollTo(0, 0);
      S.focus = '';
      S.seat = -1;
      S.manual = -1;
      S.beams = [];
      S.flipped = new Set();
      S.gx = '';
      C.shown = { me: v.phase === 'end' && v.final ? v.final.total[0] : v.me.score, op: v.phase === 'end' && v.final ? v.final.total[1] : v.op.score };
    }
    if (step && v.phase === 'defense') presetDefense(v);
    let settle = false;
    let ending = false;
    let reveal = false;
    if (!fresh && step) {
      settle = !!(v.result && (v.phase === 'result' || v.phase === 'end') && (prev.phase === 'attack' || prev.phase === 'defense') && v.result.round === prev.round);
      reveal = prev.phase === 'attack' && v.phase === 'defense' && !!(v.reveal && v.reveal.atk.length);
      if (reveal && incoming(v).length) A.SFX.alert();
      ending = v.phase === 'end' && prev.phase !== 'end';
    }
    const r = v.result;
    const animate = settle && fxOn() && (r.ev.length || r.tick.length || r.deployed.me.some((d) => d.wall) || r.deployed.op.some((d) => d.wall));
    if (animate) {
      S.srvShown = [prev.me.server.hp, prev.op.server.hp];
      S.stShown = [prev.me.status.slice(), prev.op.status.slice()];
      S.wallShown = [wallState(prev.me.walls, prev.round), wallState(prev.op.walls, prev.round)];
      S.shieldShown = shieldKeys(prev);
      S.scoreHold = [prev.me.score, prev.op.score];
      S.playing = true;
      S.evIdx = 0;
      S.tickIdx = 0;
    }
    A.render();
    if (animate) playSettle(v, ending);
    else {
      if (settle) soundOnly(v);
      if (ending) endFx(v);
      else if (!fresh && step) {
        if (v.phase !== 'draw') A.phaseBanner(v);
        // 阶段横幅（1.5 秒）过后，双方的攻击牌再在场地中央亮相，两者不叠在一起
        if (reveal) setTimeout(() => A.C.view === v && revealFx(v), fxOn() ? 1300 : 0);
      }
    }
  }
  // 当前操作的队员：优先本设备的座位，其次还没提交的可操作队员；玩家手动切换后本阶段不再自动切走
  function chooseSeat(v) {
    const chars = v.me.chars;
    const free = (i) => chars[i] && chars[i].alive && canAct(i) && !chars[i].lock && !S.pending[v.seq + ':' + i];
    if (S.seat >= 0 && S.manual === v.seq) return;
    if (S.seat >= 0 && free(S.seat)) return;
    const order = [S.you, 0, 1].filter((i) => i === 0 || i === 1);
    const next = order.find(free);
    if (next !== undefined) S.seat = next;
    else if (S.seat < 0 || !chars[S.seat]) S.seat = S.you >= 0 ? S.you : chars[0].alive ? 0 : 1;
  }
  // 防御阶段默认守哪一路：自己这一路被打就守自己，否则守被打的队友那一路；只为清除持续效果时守自己这一路
  function presetDefense(v) {
    const inc = incoming(v);
    v.me.chars.forEach((ch) => {
      if (!ch.alive) return;
      const self = inc.some((x) => x.to === ch.seat);
      const mate = v.me.chars[1 - ch.seat];
      S.pick[ch.seat].target = self || !inc.length || !mate || !mate.alive || !inc.some((x) => x.to === mate.seat) ? ch.seat : mate.seat;
    });
  }

  /* ================= 结算演出 ================= */
  const wait = (ms) => new Promise((r) => setTimeout(r, S.skip ? 0 : ms));
  function fxLayer() {
    return S.field && S.field.querySelector('.sq-fx');
  }
  function popAt(q, html, cls, dy) {
    const L = fxLayer();
    if (!L || !q) return;
    const el = doc.createElement('div');
    el.className = 'sq-pop ' + cls;
    el.innerHTML = html;
    el.style.left = q.chest.x + 'px';
    el.style.top = q.chest.y + (dy || 0) + 'px';
    L.appendChild(el);
    el.animate([{ opacity: 0, transform: 'translate(-50%,-30%) scale(.6)' }, { opacity: 1, transform: 'translate(-50%,-60%) scale(1.12)', offset: 0.18 }, { opacity: 1, transform: 'translate(-50%,-80%) scale(1)', offset: 0.7 }, { opacity: 0, transform: 'translate(-50%,-125%) scale(1)' }], { duration: 1400, easing: 'ease-out' }).onfinish = () => el.remove();
  }
  // 3D 退回 CSS 模式时，护盾用 CSS 画（WebGL 模式下由舞台画全息护盾）
  function shieldAt(q, part) {
    const L = fxLayer();
    if (!L || !q) return;
    const el = doc.createElement('div');
    el.className = 'sq-shield' + (part ? ' part' : '');
    el.style.cssText = `left:${q.x + q.w / 2}px;top:${q.y + q.h * 0.5}px;width:${Math.max(60, q.w * 1.25)}px;height:${Math.max(90, q.h * 0.95)}px`;
    L.appendChild(el);
    el.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.7)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1.05)', offset: 0.25 }, { opacity: 0.9, transform: 'translate(-50%,-50%) scale(1)', offset: 0.75 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.1)' }], { duration: 1150, easing: 'ease-out' }).onfinish = () => el.remove();
  }
  async function playSettle(v, ending) {
    const id = ++S.playId;
    S.playing = true;
    S.skip = false;
    const live = () => S.playId === id && !S.skip && A.C.view === v && S.field && S.field.isConnected;
    const r = v.result;
    const gl = S.stage.mode() === 'webgl';
    const rect = (k) => S.stage.rects()[k];
    // ① 防御部署揭晓：Web 应用防火墙在服务器前立起一道墙
    const walls = ['me', 'op'].filter((side) => r.deployed[side].some((d) => d.wall));
    if (walls.length && live()) {
      walls.forEach((side) => {
        S.wallShown[sideIdx(side)] = wallState(v[side].walls, v.round);
        popAt(rect('srv:' + side), '防火墙升起<small>护住两路 · 本轮和下一轮</small>', 'wall', -46);
      });
      A.SFX.wall();
      renderGame();
      await wait(1200);
    }
    // ② 逐次攻击：攻击者 → 突破口（对口防御、护盾、断网在这一路拦下）→ 防火墙 → 服务器
    for (let i = 0; i < r.ev.length; i++) {
      if (!live()) break;
      const e = r.ev[i];
      const fk = e.from.side + e.from.seat;
      const tk = e.to.side + e.to.seat;
      const ds = e.to.side;
      const di = sideIdx(ds);
      S.evIdx = i + 1;
      S.beams = [{ from: fk, to: tk, cls: e.from.side + ' live ghost', label: nameOf(e.card.k), anim: true }];
      renderGame();
      S.stage.set(fk, { glow: 1 });
      A.SFX.launch();
      const wall = !!(e.def && e.def.wall);
      const guard = e.kind === 'block' || e.kind === 'active';
      const lanefx = guard ? 'block' : e.kind === 'off' ? 'off' : e.kind === 'mitigate' && !wall ? 'part' : '';
      const stop = guard || e.kind === 'off' ? 'lane' : wall ? 'wall' : e.lost > 0 ? 'server' : 'lane';
      if (!gl) await wait(380);
      await S.stage.shot({ from: fk, lane: tk, side: ds, stop, lanefx, col: SHOT[e.from.side], power: CARDS[e.card.k].power, lost: e.lost });
      S.stage.set(fk, { glow: 0 });
      if (!live()) break;
      const qL = rect(tk);
      const qS = rect('srv:' + ds);
      if (guard) {
        if (!gl) shieldAt(qL, false);
        popAt(qL, `+1<small>${e.kind === 'active' ? '持续防御' : '完全防御'}${e.def && e.def.wing ? ' · 龙翼守护' : ''}</small>`, 'block');
        A.SFX.block();
        if (e.sustain && S.shieldShown) S.shieldShown.add(tk);
      } else if (e.kind === 'off') {
        popAt(qL, '断网<small>这一路的攻击无效</small>', 'off');
        A.SFX.off();
      } else if (e.kind === 'mitigate') {
        if (!gl) shieldAt(wall ? qS : qL, true);
        popAt(wall ? qS : qL, `${wall ? '防火墙' : e.scrub ? '流量清洗' : '缓解'}<small>${e.stealth ? '被「潜入」绕过 · 全额伤害' : '伤害 −1'}</small>`, 'mit', wall ? -54 : 0);
        A.SFX.mitigate();
      } else if (e.wrong) {
        popAt(qL, `不对口<small>${esc(nameOf(e.wrong.k))}</small>`, 'miss');
        A.SFX.fizz();
      }
      if (e.lost > 0 && S.srvShown) {
        S.srvShown[di] = Math.max(0, S.srvShown[di] - e.lost);
        S.lostShown[ds] = e.lost;
        popAt(qS, `−${e.lost}<small>${e.kind === 'mitigate' ? (e.stealth ? '潜入 · 全额' : wall ? '防火墙后' : '缓解后') : '命中服务器'}${e.focus ? ` · 集火 +${e.focus}` : ''}</small>`, 'hit', 10);
        A.SFX.hit();
      }
      if (e.linger && S.stShown) {
        const lg = CARDS[e.card.k].linger;
        S.stShown[di] = S.stShown[di].concat([{ id: 'n' + i, k: e.card.k, name: e.linger, dmg: lg.dmg, left: lg.rounds, fresh: true }]);
        popAt(qS, `留下「${esc(e.linger)}」<small>之后 ${lg.rounds} 轮每轮 −${lg.dmg}</small>`, 'lg', -48);
        A.SFX.pulse();
      }
      renderGame();
      if (e.down) {
        await wait(420);
        popAt(qS, '服务器宕机', 'ko', -80);
        A.SFX.down();
      }
      await wait(e.down ? 1200 : 680);
      delete S.lostShown[ds];
    }
    // ③ 持续效果：更早留下的发作扣血；本轮部署了对口防御的被清除
    for (let i = 0; i < r.tick.length; i++) {
      if (!live()) break;
      const t = r.tick[i];
      const di = sideIdx(t.side);
      S.tickIdx = i + 1;
      const q = rect('srv:' + t.side);
      const list = S.stShown[di];
      const at = list.findIndex((z) => z.k === t.k && !z.fresh);
      if (t.cure) {
        S.stage.pulse(t.side, 'cure');
        if (at >= 0) S.stShown[di] = list.filter((_, j) => j !== at);
        popAt(q, `清除「${esc(t.name)}」<small>${esc(nameOf(t.cure))}</small>`, 'cure', -40);
        A.SFX.cure();
      } else {
        S.stage.pulse(t.side, 'tick', t.k);
        S.srvShown[di] = Math.max(0, S.srvShown[di] - t.lost);
        S.lostShown[t.side] = t.lost;
        if (at >= 0) S.stShown[di] = t.left > 0 ? list.map((z, j) => (j === at ? Object.assign({}, z, { left: t.left }) : z)) : list.filter((_, j) => j !== at);
        popAt(q, `−${t.lost}<small>「${esc(t.name)}」发作${t.left ? ` · 还剩 ${t.left} 轮` : ' · 结束'}</small>`, 'hit', 10);
        A.SFX.pulse();
      }
      renderGame();
      if (t.down) {
        await wait(420);
        popAt(q, '服务器宕机', 'ko', -80);
        A.SFX.down();
      }
      await wait(t.down ? 1200 : 820);
      delete S.lostShown[t.side];
    }
    if (S.playId !== id) return; // 已有新阶段接管界面
    S.playing = false;
    S.beams = [];
    resetShown();
    S.scoreHold = null;
    if (A.C.mode === 'game' && A.C.view && A.C.view.fmt === 'duo') {
      renderGame();
      if (ending && A.C.view === v) endFx(v);
    }
  }
  function soundOnly(v) {
    const r = v.result || {};
    const ev = r.ev || [];
    const tk = r.tick || [];
    if (ev.some((e) => e.down) || tk.some((t) => t.down)) A.SFX.down();
    else if (ev.some((e) => e.lost && e.to.side === 'me') || tk.some((t) => t.lost && t.side === 'me')) A.SFX.hit();
    else if (ev.some((e) => e.kind === 'block' || e.kind === 'active')) A.SFX.block();
    else if (ev.some((e) => e.kind === 'mitigate')) A.SFX.mitigate();
    else if (tk.some((t) => t.cure)) A.SFX.cure();
  }
  function endFx(v) {
    const f = v.final;
    if (!f) return;
    A.SFX[f.win === 'me' ? 'win' : f.win === 'op' ? 'lose' : 'tie']();
    const L = fxLayer();
    if (!fxOn() || !L) return;
    const how = f.by === 'down' ? (f.win === 'me' ? '对手服务器宕机' : '己方服务器宕机') + ' · ' : '';
    const el = doc.createElement('div');
    el.className = 'sq-banner';
    el.style.setProperty('--c', f.win === 'me' ? 'var(--def)' : f.win === 'op' ? 'var(--atk)' : 'var(--trk)');
    el.innerHTML = `<b>${f.win === 'me' ? 'VICTORY' : f.win === 'op' ? 'DEFEAT' : 'DRAW'}</b><span>${f.win === 'me' ? '本队获胜' : f.win === 'op' ? (isLocal() ? '陪练获胜' : '对手获胜') : '本场平局'} · ${how}${sign(f.total[0])} : ${sign(f.total[1])}</span>`;
    L.appendChild(el);
    el.animate([{ opacity: 0, transform: 'translateY(-50%) scaleY(.2)' }, { opacity: 1, transform: 'translateY(-50%) scaleY(1)', offset: 0.12 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], { duration: 2800, easing: 'ease-out' }).onfinish = () => el.remove();
  }
  // 攻击揭晓：双方本轮打出的攻击牌在场地中央亮相
  function revealFx(v) {
    const L = fxLayer();
    if (!fxOn() || !L || !v.reveal || !v.reveal.atk.length) return;
    const el = doc.createElement('div');
    el.className = 'sq-reveal';
    const who = (x) => (x.from === 'me' ? `本队 ${SEAT[x.seat]} → 对手 ${SEAT[x.to]} 路` : `${isLocal() ? '陪练' : '对手'} ${SEAT[x.seat]} → 本队 ${SEAT[x.to]} 路`);
    el.innerHTML = `<b class="ttl">第 ${v.round} 轮 · 攻击揭晓</b><div class="rv-row">${v.reveal.atk.map((x, i) => `<div class="it ${x.from}" style="--i:${i}">${cardHtml({ k: x.k, id: '' }, { mini: true, disabled: true })}<small>${esc(who(x))}</small></div>`).join('')}</div>`;
    L.appendChild(el);
    A.SFX.deal();
    el.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.9)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.1 }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.84 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.04)' }], { duration: 2600, easing: 'ease-out' }).onfinish = () => el.remove();
  }

  /* ================= 场地：3D 舞台 + 名牌 / 服务器血条 / 目标框 / 攻击光束 ================= */
  function ensureField() {
    if (S.field) return;
    const el = doc.createElement('div');
    el.className = 'sq-field';
    el.innerHTML = '<div class="sq-stagebox"></div><svg class="sq-beams" aria-hidden="true"></svg><div class="sq-ov"></div><div class="sq-gx"></div><div class="sq-fx"></div>';
    S.field = el;
    S.stage = new ST.Stage(el.querySelector('.sq-stagebox'), { mode: 'field' });
    S.stage.onLayout(() => placeOverlay());
  }
  function glowOf(v, side, seat) {
    const p = S.pick[S.seat] || blank();
    const me = v.me.chars[S.seat];
    if (!me || me.lock || !canAct(S.seat)) return 0;
    if (v.phase === 'attack' && side === 'op' && p.target === seat) return 1;
    if (v.phase === 'defense' && side === 'me' && p.target === seat && incoming(v).length) return 1;
    return 0;
  }
  function fieldState(v) {
    const f = { shields: {} };
    ['me', 'op'].forEach((side) => {
      const hp = srvHp(v, side);
      f[side] = { hp, max: v[side].server.max, down: hp <= 0, status: statusOf(v, side).map((z) => z.k), wall: wallOf(v, side) };
    });
    (S.shieldShown || shieldKeys(v)).forEach((k) => (f.shields[k] = 1));
    return f;
  }
  function updateCast(v) {
    const list = [];
    ['me', 'op'].forEach((side) =>
      v[side].chars.forEach((ch) => {
        const xz = SPOT[side][ch.seat];
        list.push({ key: side + ch.seat, cid: ch.cid, team: side, x: xz[0], z: xz[1], yaw: side === 'me' ? 0.42 : -0.42, h: 1.55, dead: false, glow: glowOf(v, side, ch.seat), active: side === 'me' && ch.seat === S.seat && v.phase !== 'end' && canAct(ch.seat) });
      })
    );
    S.stage.setCast(list);
    S.stage.setField(fieldState(v));
  }
  function badgesOf(v, side, ch) {
    let h = '';
    if (!S.shieldShown || S.shieldShown.has(side + ch.seat)) ch.active.forEach((z) => (h += `<span class="sh">持续 · ${esc(nameOf(z.k))}</span>`));
    if (D.skillOf(ch) === 'off' && ch.off) h += `<span class="${side === 'me' ? 'sh' : 'warn'}">断网 ×1</span>`;
    if (side === 'me') {
      const L = ch.lock;
      if (L && v.phase === 'draw') h += L.auto ? '<span>手牌已满</span>' : '<span class="ok">✓ 已抽卡</span>';
      else if (!L && v.phase === 'draw' && ch.offer.length) h += '<span class="intel">抽卡中</span>';
      else if (L && v.phase === 'attack') h += L.auto === 'cut' ? '<span class="warn">断网恢复中</span>' : L.id ? '<span class="ok">✓ 已出牌</span>' : '<span>不攻击</span>';
      else if (L && v.phase === 'defense' && (L.id || L.off)) h += '<span class="ok">✓ 已部署</span>';
      else if (L && v.phase === 'result') h += '<span class="ok">✓ 准备</span>';
    } else {
      if (v.phase === 'draw' && ch.drawing) h += ch.locked ? '<span class="ok">✓ 已抽卡</span>' : '<span class="intel">抽卡中</span>';
      else if (ch.locked && (v.phase === 'attack' || v.phase === 'defense') && !ch.auto) h += `<span class="ok">✓ 已${v.phase === 'attack' ? '出牌' : '部署'}</span>`;
      const seen = v.phase === 'attack' ? (v.me.intel || []).filter((z) => z.seat === ch.seat && z.round === v.round).map((z) => nameOf(z.k)) : [];
      if (seen.length) h += `<span class="intel" title="${esc(seen.join('、'))}">侦察到 ${seen.length} 张防御</span>`;
    }
    return h;
  }
  function hitAct(v, side, ch) {
    if (v.phase === 'end') return '';
    const me = v.me.chars[S.seat];
    const mine = me && me.alive && !me.lock && canAct(S.seat);
    if (side === 'op') return mine && v.phase === 'attack' ? 'tgt:' + ch.seat : '';
    if (mine && v.phase === 'defense' && incoming(v).length) return 'prot:' + ch.seat;
    return 'seat:' + ch.seat;
  }
  function srvTagHtml(v, side) {
    const T = v[side];
    const hp = srvHp(v, side);
    const w = wallOf(v, side);
    let chips = '';
    statusOf(v, side).forEach((z) => {
      const soon = z.fresh || z.from >= v.round;
      chips += `<span class="lg" title="每轮 −${z.dmg}；部署对口的防御牌可以清除">${esc(z.name)} · ${soon ? `下轮起 ${z.left} 轮` : `剩 ${z.left} 轮`}</span>`;
    });
    if (w) chips += `<span class="wl">防火墙 · ${w === 2 ? '下轮还在' : '本轮后撤下'}</span>`;
    const who = side === 'me' ? '本队服务器' : isLocal() ? '陪练服务器' : '对手服务器';
    return `<div class="sq-stag ${side} ${hp <= 0 ? 'down' : ''}" data-k="srv:${side}"><span class="nm">${who} <b>${hp <= 0 ? '宕机' : hp}</b>${hp <= 0 ? '' : `/${T.server.max}`}</span>${hpBar(hp, T.server.max, side, S.lostShown[side])}${chips ? `<span class="sq-badges">${chips}</span>` : ''}</div>`;
  }
  function ovHtml(v) {
    let h = '';
    ['me', 'op'].forEach((side) => {
      v[side].chars.forEach((ch) => {
        const k = side + ch.seat;
        const badges = badgesOf(v, side, ch);
        h += `<div class="sq-tag ${side}" data-k="${k}"><span class="nm">${esc(R(ch.cid).name)}<small>${SEAT[ch.seat]} 路</small></span>${badges ? `<span class="sq-badges">${badges}</span>` : ''}</div>`;
        const act = hitAct(v, side, ch);
        const label = `${side === 'me' ? '队员' : '对手'} ${SEAT[ch.seat]} · ${R(ch.cid).name}${act.startsWith('tgt') ? ' · 选为突破口' : act.startsWith('prot') ? ' · 守住这一路' : ''}`;
        h += `<button class="sq-hit ${side} ${act && !act.startsWith('seat') ? 'can' : ''} ${glowOf(v, side, ch.seat) ? 'on' : ''}" data-k="${k}" ${act ? `data-sq="${act}"` : 'tabindex="-1"'} aria-label="${esc(label)}"></button>`;
      });
      h += srvTagHtml(v, side);
    });
    return h;
  }
  function beamsOf(v) {
    const out = [];
    if (v.phase === 'attack') {
      v.me.chars.forEach((ch) => {
        if (!ch.alive) return;
        const p = S.pick[ch.seat];
        let id = '';
        let t = -1;
        let cls = 'me aim';
        if (ch.lock && ch.lock.id) {
          id = ch.lock.id;
          t = ch.lock.target;
          cls = 'me';
        } else if (canAct(ch.seat) && p.id && p.target >= 0) {
          id = p.id;
          t = p.target;
        } else if (ch.aim && ch.aim.id && ch.aim.target >= 0) {
          id = ch.aim.id;
          t = ch.aim.target;
        }
        const card = byId(ch.atk, id);
        if (card && t >= 0) out.push({ from: 'me' + ch.seat, to: 'op' + t, cls, label: nameOf(card.k) });
      });
    } else if ((v.phase === 'defense' || v.phase === 'result') && v.reveal) {
      v.reveal.atk.forEach((x) => out.push({ from: x.from + x.seat, to: (x.from === 'me' ? 'op' : 'me') + x.to, cls: x.from + (v.phase === 'result' ? ' aim' : ''), label: v.phase === 'defense' ? nameOf(x.k) : '' }));
    }
    return out;
  }
  function drawBeams(r) {
    const svg = S.field.querySelector('.sq-beams');
    svg.setAttribute('viewBox', `0 0 ${S.stage.w} ${S.stage.h}`);
    const count = {};
    let h = '';
    S.beams.forEach((b) => {
      const a = r[b.from];
      const c = r[b.to];
      if (!a || !c) return;
      const n = (count[b.to] = (count[b.to] || 0) + 1);
      const x1 = a.chest.x;
      const y1 = a.chest.y;
      const x2 = c.chest.x;
      const y2 = c.chest.y + (n - 1) * 22;
      const mx = (x1 + x2) / 2;
      const my = Math.min(y1, y2) - Math.abs(x2 - x1) * 0.2 - 12;
      const red = b.cls.startsWith('op');
      h += `<path class="sq-beam ${b.cls}${b.anim ? ' grow' : ''}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" marker-end="url(#sqArrow${red ? 'R' : 'C'})"/>`;
      if (b.label) h += `<text class="sq-blabel" x="${mx.toFixed(1)}" y="${(0.25 * y1 + 0.5 * my + 0.25 * y2 - 6 + (n - 1) * 14).toFixed(1)}" text-anchor="middle">${esc(b.label)}</text>`;
    });
    svg.innerHTML = '<defs><marker id="sqArrowC" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#2ee6d6"/></marker><marker id="sqArrowR" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#ff4d63"/></marker></defs>' + h;
    S.beams.forEach((b) => (b.anim = false));
    svg.querySelectorAll('.sq-beam.grow').forEach((p) => {
      const len = p.getTotalLength();
      p.style.strokeDasharray = len;
      if (p.animate) p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 380, easing: 'ease-out', fill: 'forwards' });
    });
  }
  function placeOverlay() {
    if (!S.field || !S.stage || !S.field.isConnected) return;
    const r = S.stage.rects();
    const W = S.stage.w;
    const tags = [];
    S.field.querySelectorAll('.sq-tag[data-k],.sq-stag[data-k]').forEach((el) => {
      const q = r[el.dataset.k];
      if (!q) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const half = w / 2 + 4;
      // 服务器在场地两侧边缘：名牌不出界；也不压住顶部的操作提示（名牌的定位点在底边中央）
      tags.push({ el, w, h, srv: el.classList.contains('sq-stag'), x: Math.max(half, Math.min(W - half, q.head.x)), y: Math.max(q.head.y - 2, 40 + h) });
    });
    // 服务器名牌和前面角色的名牌重叠时，服务器名牌往上让开
    const hit = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 4 && a.y - a.h < b.y + 3 && b.y - b.h < a.y + 3;
    tags
      .filter((t) => t.srv)
      .forEach((t) => {
        for (let i = 0; i < 3; i++) {
          const o = tags.find((c) => !c.srv && hit(t, c));
          if (!o) break;
          t.y = Math.max(40 + t.h, o.y - o.h - 5);
        }
      });
    tags.forEach((t) => {
      t.el.style.left = t.x + 'px';
      t.el.style.top = t.y + 'px';
    });
    S.field.querySelectorAll('.sq-hit[data-k]').forEach((el) => {
      const q = r[el.dataset.k];
      if (!q) return;
      el.style.left = q.x + 'px';
      el.style.top = q.y + 'px';
      el.style.width = q.w + 'px';
      el.style.height = q.h + 'px';
    });
    drawBeams(r);
  }

  /* ================= 抽卡：场地上翻开 3 张候选牌，按稀有度出光效，三选一 ================= */
  const GX_MS = 2800; // 三张牌依次翻开、光效收尾的总时长（和 squad.css 里 .gx-* 的动画时间对应）
  function gachaHtml(v, ch, anim) {
    const picks = ch.offer
      .map((c, i) => {
        const r = D.rarity(c.k);
        const fit = fitsHand(ch, c);
        const label = `候选 ${i + 1}：${nameOf(c.k)} · ${r} · ${isAtk(c.k) ? '攻击 · 伤害 ' + CARDS[c.k].power : '防御'}${fit ? '' : ' · 这一类手牌已满'}`;
        return `<button class="gx-pick r-${r} ${isAtk(c.k) ? 'atk' : 'def'}" data-sq="offer:${c.id}" data-id="${c.id}" style="--i:${i}" aria-label="${esc(label)}"><span class="gx-beam"></span><span class="gx-flip"><span class="gx-back"><i></i></span><span class="gx-front">${cardFace(c, { hint: v.hint })}</span></span>${fit ? '' : '<span class="gx-full">手牌已满</span>'}</button>`;
      })
      .join('');
    return `<div class="sq-gacha ${anim ? '' : 'shown'}"><div class="gx-head"><small>第 ${v.round} 轮 · 队员 ${SEAT[ch.seat]} · ${esc(R(ch.cid).name)}</small><b>抽卡 · 三选一</b></div><div class="gx-row">${picks}</div><div class="gx-foot"></div></div>`;
  }
  function gachaFoot(v, ch) {
    const L = ch.lock;
    const hand = `<span class="gx-hand">手牌 · 攻击 ${ch.atk.length}/${D.HAND_MAX} · 防御 ${ch.def.length}/${D.HAND_MAX}</span>`;
    if (L) return `${hand}<span class="gx-ok">✓ ${esc(seatStatus(v, ch)[0])}</span>`;
    if (S.pending[v.seq + ':' + ch.seat]) return `${hand}<span class="gx-ok">提交中…</span>`;
    if (!canAct(ch.seat)) return `${hand}<span class="gx-wait">队友正在选择…</span>`;
    const c = byId(ch.offer, S.pick[ch.seat].id);
    return `${hand}${btn(c ? `收下「${esc(nameOf(c.k))}」` : '点一张候选牌', 'take', true, !c)}`;
  }
  function syncGacha(v) {
    const host = S.field && S.field.querySelector('.sq-gx');
    if (!host) return;
    const ch = v.phase === 'draw' ? v.me.chars[S.seat] : null;
    if (!ch || !ch.offer || !ch.offer.length) {
      S.gx = '';
      const el = host.firstElementChild;
      if (el && !el.classList.contains('out')) {
        el.classList.add('out');
        setTimeout(() => el.remove(), 320);
      }
      return;
    }
    const key = [v.seq, ch.seat, ch.offer.map((c) => c.id).join(',')].join(':');
    if (key !== S.gx) {
      S.gx = key;
      const fk = v.seq + ':' + ch.seat;
      const anim = fxOn() && !S.flipped.has(fk);
      S.flipped.add(fk);
      host.innerHTML = gachaHtml(v, ch, anim);
      S.gxT0 = performance.now();
      if (anim) {
        A.SFX.deal();
        ch.offer.forEach((c, i) =>
          setTimeout(() => {
            if (S.gx === key) A.SFX.flip(D.rarity(c.k));
          }, 700 + i * 420)
        );
      }
    }
    // 每次渲染只同步选中状态和底栏，不重播翻牌：页面重绘会把场地移出再放回，CSS 动画随之从头开始，
    // 这里用负的延迟接上已经播放的进度；翻牌全部演完后固定为翻开状态
    const box = host.querySelector('.sq-gacha');
    if (box && !box.classList.contains('shown')) {
      const t = performance.now() - S.gxT0;
      if (t > GX_MS) box.classList.add('shown');
      else {
        box.style.setProperty('--el', Math.round(t) + 'ms');
        clearTimeout(S.gxDone);
        S.gxDone = setTimeout(() => box.isConnected && box.classList.add('shown'), GX_MS - t + 20);
      }
    }
    const L = ch.lock;
    const chosen = L && L.id ? L.id : S.pick[ch.seat].id;
    const can = canAct(ch.seat) && !L && !S.pending[v.seq + ':' + ch.seat];
    host.querySelectorAll('.gx-pick').forEach((b) => {
      const id = b.dataset.id;
      b.classList.toggle('sel', id === chosen);
      b.classList.toggle('dim', !!chosen && id !== chosen);
      b.classList.toggle('taken', !!(L && L.id === id));
      b.disabled = !(can && fitsHand(ch, byId(ch.offer, id)));
    });
    const foot = host.querySelector('.gx-foot');
    if (foot) foot.innerHTML = gachaFoot(v, ch);
  }

  /* ================= 渲染：顶部状态栏 ================= */
  function unitHtml(v, side, ch) {
    let st = '';
    if (side === 'me' && ch.lock && v.phase !== 'end') st = '<span class="ok">✓</span>';
    else if (side === 'me' && ch.aim && ch.aim.id) st = '<span class="think">考虑中</span>';
    else if (side === 'op' && ch.locked && v.phase !== 'end' && v.phase !== 'result') st = '<span class="ok">✓</span>';
    else if (v.phase === 'draw' && (side === 'op' ? ch.drawing : ch.offer.length)) st = '<span class="think">抽卡中</span>';
    const inner = `${face(ch.cid)}<span><b>${esc(R(ch.cid).name)}</b><span class="sq-meta"><span>${SEAT[ch.seat]} 路 · ${esc(R(ch.cid).skill.name)}</span>${st}</span></span>`;
    const cls = `sq-unit ${side} ${side === 'me' && ch.seat === S.seat && v.phase !== 'end' ? 'cur' : ''}`;
    return side === 'me' ? `<button class="${cls}" data-sq="seat:${ch.seat}" aria-label="切换到队员 ${SEAT[ch.seat]}">${inner}</button>` : `<div class="${cls}">${inner}</div>`;
  }
  function hudHtml(v) {
    const C = A.C;
    const side = (who) => {
      const t = v[who];
      const k = sideIdx(who);
      const total = S.scoreHold ? S.scoreHold[k] : v.phase === 'end' && v.final ? v.final.total[k] : t.score;
      const label = who === 'me' ? '蓝方 · 本队' : isLocal() ? '红方 · 陪练' : '红方 · 对手';
      const name = who === 'me' && isLocal() ? '你的小队' : t.name;
      const hp = srvHp(v, who);
      const srv = `<div class="sq-srv ${who} ${hp <= 0 ? 'down' : ''}"><span class="lb">服务器</span>${hpBar(hp, t.server.max, who, S.lostShown[who])}<b>${hp <= 0 ? '宕机' : hp}<small>/${t.server.max}</small></b></div>`;
      return `<div class="sq-side ${who}"><div class="sq-tline"><div class="sq-tname"><small>${label}</small><b>${esc(name)}</b></div><b class="score" data-side="${who}" data-v="${total}">${sign(total)}</b></div>${srv}<div class="sq-units">${t.chars.map((ch) => unitHtml(v, who, ch)).join('')}</div></div>`;
    };
    const dots = [];
    for (let r = 1; r <= v.rounds; r++) {
      const z = v.history.find((x) => x.r === r);
      dots.push(`<span class="dot ${z ? (z.win === 'me' ? 'win' : z.win === 'op' ? 'loss' : 'tie') : ''}">${z ? (z.win === 'me' ? '胜' : z.win === 'op' ? '负' : '平') : r}</span>`);
    }
    const clock = C.src === 'net' && v.phase !== 'end' ? '<div class="clock" id="clock"><b>0:00</b><span class="bar"><i></i></span></div>' : `<span class="sq-free">${v.phase === 'end' ? '本场结束' : '人机练习 · 不限时'}</span>`;
    return `<header class="sq-hud">${side('me')}<div class="sq-center"><div class="sq-round">ROUND ${Math.min(v.round, v.rounds)} / ${v.rounds}</div><div class="sq-phase">${esc(D.PHASE_NAMES[v.phase] || '')}</div>${clock}<div class="dots">${dots.join('')}</div></div>${side('op')}</header>`;
  }
  function noticeHtml() {
    const C = A.C;
    const r = C.room || {};
    if (isLocal()) return '';
    if (C.net.status !== 'online') return '<div class="notice alert">与服务器的连接中断，正在自动重连；重连后恢复同一状态和剩余时间。</div>';
    if (r.status === 'paused') return `<div class="notice gold">${r.pausedBy === 'admin' ? '主持人已暂停对局，请稍候。' : r.pausedBy === 'restart' ? '服务器刚重启，等双方重新连线后继续。' : '有队伍掉线，对局暂停，等待重新连线（超过宽限时间自动继续）。'}</div>`;
    if (r.status === 'aborted') return `<div class="notice alert">本场已终止：${esc(r.reason || '')}</div>`;
    return '';
  }
  function calloutHtml(v) {
    const ch = v.me.chars[S.seat];
    let tip = '';
    const mine = ch && ch.alive && canAct(S.seat) && !ch.lock;
    if (S.playing) tip = '结算演出中 · 点场地或「跳过演出」可跳过';
    else if (v.phase === 'draw') tip = mine ? '翻开的 3 张候选牌里点一张，再按「收下」' : '等待其他队员抽卡…';
    else if (v.phase === 'attack') tip = mine ? '① 选一张攻击牌　② 点右边的对手，从他那一路突破' : '等待其他队员出牌…';
    else if (v.phase === 'defense') tip = incoming(v).length ? (mine ? '红线是打向本队的攻击：选防御牌，点要守住的那一路' : '等待队员部署防御…') : v.me.status.length ? '对手本轮没有出手 · 可以部署对口防御清除持续效果' : '对手本轮没有出手';
    else if (v.phase === 'result') tip = '本轮结算完成';
    else tip = '本场结束';
    const who = ch ? `${canAct(S.seat) ? '操作' : '查看'} · 队员 ${SEAT[S.seat]} ${R(ch.cid).name}` : '';
    return `<div class="sq-callout"><span>${esc(tip)}</span>${who && v.phase !== 'end' && v.phase !== 'result' ? `<span class="who">${esc(who)}</span>` : ''}</div>`;
  }

  /* ================= 渲染：底部操作区 ================= */
  function seatStatus(v, ch) {
    if (v.phase === 'end') return [`${SEAT[ch.seat]} 路 · ${R(ch.cid).skill.name}`, ''];
    const L = ch.lock;
    if (L) {
      if (v.phase === 'draw') {
        if (L.auto) return ['两类手牌都满了，本轮不抽卡', 'ok'];
        const c = byId(ch.offer, L.id);
        return [`已收下：${c ? nameOf(c.k) : '候选牌'}${L.timeout ? '（超时自动选）' : ''}`, 'ok'];
      }
      if (v.phase === 'attack') {
        if (L.id) {
          const c = byId(ch.atk, L.id);
          return [`已出牌：${c ? nameOf(c.k) : '攻击'} → 从对手 ${SEAT[L.target]} 路突破`, 'ok'];
        }
        return [L.auto === 'cut' ? '断网恢复中，本轮不能攻击' : L.auto === 'empty' ? '没有攻击牌，本轮跳过' : '本轮不攻击', 'ok'];
      }
      if (v.phase === 'defense') {
        if (L.off) return [`紧急断网 → ${SEAT[L.target]} 路`, 'ok'];
        if (L.id) {
          const c = byId(ch.def, L.id);
          return [`已部署：${c ? nameOf(c.k) : '防御'}${c && CARDS[c.k].stand ? '（服务器前 · 两路）' : ` → ${SEAT[L.target]} 路`}`, 'ok'];
        }
        return [L.auto === 'none' ? '本队没有受到攻击' : L.auto === 'empty' ? '没有可用的防御牌' : '本轮不部署', 'ok'];
      }
      return ['已准备', 'ok'];
    }
    if (S.pending[v.seq + ':' + ch.seat]) return ['提交中…', 'wait'];
    if (ch.aim && ch.aim.id) {
      const c = ch.aim.id === 'off' ? { k: 'off' } : byId(v.phase === 'attack' ? ch.atk : ch.def, ch.aim.id);
      const what = c ? (c.k === 'off' ? '紧急断网' : nameOf(c.k)) : '';
      return [`考虑：${what}${ch.aim.target >= 0 ? ` → ${v.phase === 'attack' ? '对手' : '本队'} ${SEAT[ch.aim.target]} 路` : ''}`, 'wait'];
    }
    if (v.phase === 'draw') return [canAct(ch.seat) ? '翻开 3 张候选，选 1 张' : '队友正在抽卡', 'wait'];
    if (v.phase === 'result') return [canAct(ch.seat) ? '等待你确认' : '等待队友确认', 'wait'];
    return [canAct(ch.seat) ? '等待你操作' : '等待队友操作', 'wait'];
  }
  function seatTabs(v) {
    return `<div class="sq-seats" role="tablist" aria-label="本队队员">${v.me.chars
      .map((ch) => {
        const i = ch.seat;
        const on = i === S.seat;
        const owner = isLocal() ? '本机操控' : S.you === i ? '本设备' : S.seats[i] ? '队友设备' : '空位 · 本设备代操作';
        const st = seatStatus(v, ch);
        return `<button class="sq-seat ${on ? 'on' : ''} ${ch.alive ? '' : 'dead'}" role="tab" aria-selected="${on}" data-sq="seat:${i}">${face(ch.cid)}<span><small>队员 ${SEAT[i]} · ${owner}</small><b>${esc(R(ch.cid).name)}</b><span class="st ${st[1]}">${esc(st[0])}</span></span></button>`;
      })
      .join('')}</div>`;
  }
  function focusNote(v, seat, target) {
    if (target < 0) return '';
    const mate = v.me.chars[1 - seat];
    if (!mate || !mate.alive) return '';
    const t = mate.lock && mate.lock.id ? mate.lock.target : mate.aim && mate.aim.id ? mate.aim.target : canAct(mate.seat) ? S.pick[mate.seat].target : -1;
    if (t !== target || !(mate.lock && mate.lock.id) && !(mate.aim && mate.aim.id) && !S.pick[mate.seat].id) return '';
    const flood = [v.me.chars[seat], mate].some((c) => D.skillOf(c) === 'flood');
    return ` · <span class="fo">与队友从同一路集火：第二击 +${flood ? 2 : D.FOCUS}${flood ? '（洪流）' : ''}</span>`;
  }
  function intelLine(v, seat) {
    const ks = (v.me.intel || []).filter((z) => z.seat === seat && z.round === v.round).map((z) => nameOf(z.k));
    return ks.length ? ` · 侦察到：${ks.join('、')}` : '';
  }
  function dealCls(v, seat) {
    const key = v.seq + ':' + seat;
    if (S.dealt === key) return '';
    S.dealt = key;
    return 'deal';
  }
  function drawBody(v, ch) {
    const p = S.pick[ch.seat];
    const hand = (arr, label) => `<div class="sq-hand"><small>${label} ${arr.length}/${D.HAND_MAX}</small><div class="cards mini">${arr.map((c) => cardHtml(c, { mini: true, hint: v.hint, fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"` })).join('') || '<span class="empty">空</span>'}</div></div>`;
    const c = byId(ch.offer, p.id);
    const summary = c ? `收下 <b>${esc(nameOf(c.k))}</b>（${D.rarity(c.k)} · ${isAtk(c.k) ? '攻击' : '防御'}）` : '在场地上翻开的 3 张候选里点一张';
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 抽卡三选一</b><span>哪类手牌空了先保底补 1 张 · 每类手牌最多 ${D.HAND_MAX} 张</span></div><div class="sq-hands">${hand(ch.atk, '攻击手牌')}${hand(ch.def, '防御手牌')}</div><div class="sq-actbar">${mclock()}<span class="sq-pick">${summary}</span>${btn('收下这张', 'take', true, !c || !fitsHand(ch, c))}</div>`;
  }
  function attackBody(v, ch) {
    const p = S.pick[ch.seat];
    const lane = p.target >= 0 ? v.op.chars[p.target] : null;
    // 克制提示：选中的突破口有对口的持续防御、对方服务器前的防火墙能缓解这张牌
    const badge = (k) => {
      if (!v.hint) return null;
      if (lane && lane.active.some((z) => E.eff(z.k, k) === 2)) return ['bad', '会被持续防御挡下'];
      if (v.op.walls.some((w) => E.eff(w.k, k) >= 1)) return ['part', '防火墙会缓解'];
      return null;
    };
    const cards = ch.atk.map((c) => cardHtml(c, { sel: p.id === c.id, hint: v.hint, fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"`, badge: badge(c.k) })).join('');
    const tg = v.op.chars
      .map((o) => `<button class="sq-tgt ${p.target === o.seat ? 'on' : ''}" data-sq="tgt:${o.seat}">${face(o.cid)}<span><b>突破口 · 对手 ${SEAT[o.seat]} 路 · ${esc(R(o.cid).name)}</b><small>${o.active.length ? `持续防御：${esc(o.active.map((z) => nameOf(z.k)).join('、'))}` : '从这一路打向对方服务器'}${esc(intelLine(v, o.seat))}</small></span></button>`)
      .join('');
    const card = byId(ch.atk, p.id);
    const d = card ? CARDS[card.k] : null;
    const summary = card ? `<b>${esc(nameOf(card.k))}</b>（伤害 ${d.power}${d.linger ? ` · 命中后留下「${esc(d.linger.name)}」` : ''}）→ ${lane ? `从<b>对手 ${SEAT[lane.seat]} 路 · ${esc(R(lane.cid).name)}</b>突破` : '请选择突破口'}${focusNote(v, ch.seat, p.target)}` : '先选一张攻击牌，再选从哪一路突破';
    const notes = [];
    if (D.skillOf(ch) === 'stealth') notes.push('潜入：只有对口的完全防御才挡得住你的攻击');
    if (wallOf(v, 'op')) notes.push('对方服务器前立着防火墙：部分攻击会被缓解');
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 选择攻击</b><span>伤害打在对方服务器上 · 两人从同一路突破为集火</span></div><div class="sq-play"><div class="cards ${dealCls(v, ch.seat)}">${cards || '<span class="empty">没有攻击牌</span>'}</div><div class="sq-side2"><div class="sq-tgts" role="group" aria-label="突破口">${tg}</div><div class="sq-actbar">${mclock()}${notes.map((n) => `<span class="sq-pick">${esc(n)}</span>`).join('')}<span class="sq-pick">${summary}</span>${btn('本轮不攻击', 'pass')}${btn('确认出牌', 'lock', true, !(card && lane && lane.alive))}</div></div></div>`;
  }
  function defenseBody(v, ch) {
    const p = S.pick[ch.seat];
    const inc = incoming(v);
    const cure = curesOf(v, ch);
    if (!inc.length && !cure.length) return '<div class="sq-wait">对手本轮没有出手，不需要防御。</div>';
    const sel = p.id && p.id !== 'off' ? byId(ch.def, p.id) : null;
    const wallSel = !!(sel && CARDS[sel.k].stand);
    const onT = inc.filter((x) => wallSel || x.to === p.target);
    const cures = (k) => v.me.status.some((z) => E.eff(k, z.k) === 2);
    const badge = (k) => {
      if (!v.hint) return null;
      const hits = inc.filter((x) => CARDS[k].stand || x.to === p.target);
      const e = hits.length ? Math.max(...hits.map((x) => E.eff(k, x.k))) : 0;
      if (e === 2) return ['full', '完全防御'];
      if (e === 1) return ['part', CARDS[k].stand ? '防火墙缓解' : '部分缓解'];
      if (cures(k)) return ['full', '清除持续效果'];
      return hits.length ? ['none', '不对口'] : null;
    };
    let cards = ch.def.map((c) => cardHtml(c, { sel: p.id === c.id, hint: v.hint, fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"`, badge: badge(c.k) })).join('');
    if (D.skillOf(ch) === 'off' && ch.off && inc.length) cards += offCardHtml(p.id === 'off');
    const tg = inc.length
      ? v.me.chars
          .map((m) => {
            const hits = inc.filter((x) => x.to === m.seat);
            return `<button class="sq-tgt me ${p.target === m.seat ? 'on' : ''}" data-sq="prot:${m.seat}" ${m.alive ? '' : 'disabled'}>${face(m.cid)}<span><b>守住 ${SEAT[m.seat]} 路 · ${esc(R(m.cid).name)}${m.seat === ch.seat ? '（自己）' : ''}</b><small>${hits.length ? '来袭：' + esc(hits.map((x) => `${nameOf(x.k)}（${CARDS[x.k].power}）`).join('、')) : '这一路没有来袭'}</small></span></button>`;
          })
          .join('')
      : '';
    const sk = D.skillOf(ch);
    const notes = [];
    if (sk === 'wing') notes.push('龙翼守护：你部署的防御同时守住两路');
    else if (sk === 'scrub') notes.push('流量清洗：你部署的防御即使不对口，也能让这一路每次攻击伤害减 1');
    else if (sk === 'off' && ch.off && inc.length) notes.push('紧急断网：每场一次，本轮打向这一路的攻击全部无效');
    if (wallSel) notes.push('防火墙立在服务器前，两路都护住，本轮和下一轮都在（只能缓解）');
    if (v.me.status.length) notes.push(`服务器上有${v.me.status.map((z) => `「${z.name}」`).join('')}：部署对口的防御牌即可清除`);
    let summary = inc.length ? '先选一张防御牌，再选要守住哪一路' : '选一张对口的防御牌，清除服务器上的持续效果';
    if (p.id) {
      const name = p.id === 'off' ? '紧急断网' : nameOf((sel || {}).k || '');
      const t = v.me.chars[p.target];
      const ks = [...new Set(onT.map((x) => x.k))];
      const eff = sel && v.hint && ks.length ? `（${ks.map((k) => `对${nameOf(k)}：${['不对口', '部分缓解', '完全防御'][E.eff(sel.k, k)]}`).join('；')}）` : '';
      summary = `部署 <b>${esc(name)}</b> → ${wallSel ? '<b>服务器前 · 两路</b>' : !inc.length ? '<b>本队服务器</b>' : t ? `<b>${SEAT[t.seat]} 路 · ${esc(R(t.cid).name)}</b>` : '请选择要守住哪一路'}${esc(eff)}`;
    }
    const can = !!p.id && !!v.me.chars[p.target] && v.me.chars[p.target].alive;
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 部署防御</b><span>${v.hint ? '卡面角标：这张牌对这一路来袭攻击的效果' : '正式比赛不提示克制关系，全靠攻防知识判断'}</span></div><div class="sq-play"><div class="cards ${dealCls(v, ch.seat)}">${cards || '<span class="empty">没有防御牌</span>'}</div><div class="sq-side2">${tg ? `<div class="sq-tgts" role="group" aria-label="守住哪一路">${tg}</div>` : ''}<div class="sq-actbar">${mclock()}${notes.map((n) => `<span class="sq-pick">${esc(n)}</span>`).join('')}<span class="sq-pick">${summary}</span>${btn('不部署', 'pass')}${btn('部署防御', 'lock', true, !can)}</div></div></div>`;
  }
  function evHtml(v, e) {
    const from = v[e.from.side].chars[e.from.seat];
    const to = v[e.to.side].chars[e.to.seat];
    const mine = e.from.side === 'me';
    const tag = (side, seat) => `${side === 'me' ? '队员' : isLocal() ? '陪练' : '对手'} ${SEAT[seat]}`;
    const my = mine ? e.lost : -e.lost + (e.kind === 'block' || e.kind === 'active' ? 1 : 0);
    const ds = [e.desc];
    if (e.def && e.kind !== 'hit' && !e.def.wall) ds.push(`防御：${nameOf(e.def.k)}${e.def.wing ? '（龙翼守护）' : ''}`);
    if (e.wrong) ds.push(`部署的是「${nameOf(e.wrong.k)}」`);
    if (e.focus) ds.push(`集火 +${e.focus}`);
    if (e.lost) ds.push(`服务器 −${e.lost}`);
    if (e.linger) ds.push(`留下「${e.linger}」`);
    if (e.down) ds.push('服务器宕机');
    return `<div class="sq-ev ${e.kind} ${mine ? 'mine' : 'theirs'}"><span class="ln">${tag(e.from.side, e.from.seat)} <b>${esc(R(from.cid).name)}</b>「${esc(nameOf(e.card.k))}」→ ${e.to.side === 'me' ? '本队' : isLocal() ? '陪练' : '对手'} ${SEAT[e.to.seat]} 路 <b>${esc(R(to.cid).name)}</b></span><span class="pt">${sign(my)}</span><span class="ds">${esc(ds.join(' · '))}</span></div>`;
  }
  function tickHtml(v, t) {
    const mine = t.side === 'me'; // 发作在本队服务器上：对本队不利
    const whose = mine ? '本队' : isLocal() ? '陪练' : '对手';
    const ds = t.cure ? `被「${nameOf(t.cure)}」清除` : `发作 · 服务器 −${t.lost}${t.left ? ` · 还剩 ${t.left} 轮` : ' · 已结束'}${t.down ? ' · 服务器宕机' : ''}`;
    return `<div class="sq-ev ${t.cure ? 'cure' : 'tick'} ${mine ? 'theirs' : 'mine'}"><span class="ln">${whose}服务器上的「${esc(t.name)}」</span><span class="pt">${t.cure ? '清除' : sign(mine ? -t.lost : t.lost)}</span><span class="ds">${esc(ds)}</span></div>`;
  }
  function resultBody(v) {
    const r = v.result;
    const head = !r ? '本轮结算' : S.playing ? `第 ${r.round} 轮结算中…` : `第 ${r.round} 轮结算：己方 ${sign(r.my)} · ${isLocal() ? '陪练' : '对手'} ${sign(r.op)} · ${r.win === 'me' ? '本轮胜' : r.win === 'op' ? '本轮负' : '本轮平'}`;
    const off = r && r.off ? [r.off[0] ? `己方使用紧急断网 −${D.OFF_COST}` : '', r.off[1] ? `对手使用紧急断网 −${D.OFF_COST}` : ''].filter(Boolean).join(' · ') : '';
    const left = v.me.chars.filter((c) => c.alive && canAct(c.seat) && !c.lock && !S.pending[v.seq + ':' + c.seat]);
    const evs = r ? (S.playing ? r.ev.slice(0, S.evIdx) : r.ev) : [];
    const ticks = r ? (S.playing ? r.tick.slice(0, S.tickIdx) : r.tick) : [];
    const more = r && S.playing ? r.ev.length - evs.length + r.tick.length - ticks.length : 0;
    const go = S.playing ? btn('跳过演出', 'skip') : v.phase === 'end' ? '' : left.length ? btn('准备好了 · 继续', 'ready', true) : '<span class="sq-wait">等待其他队员确认…</span>';
    const rows = evs.map((e) => evHtml(v, e)).join('') + ticks.map((t) => tickHtml(v, t)).join('');
    const none = r && !r.ev.length && !r.tick.length ? '<p class="empty">本轮双方都没有出手。</p>' : '';
    return `<div class="sq-ask"><b>${esc(head)}</b><span>${v.phase === 'end' ? '最后结算' : v.round < v.rounds ? `下一轮：第 ${v.round + 1} 轮` : '最后一轮'}</span></div><div class="sq-evs">${rows || none}${more ? `<p class="empty">还有 ${more} 项结算中…</p>` : ''}</div><div class="sq-actbar">${v.phase === 'end' ? '' : mclock()}${off ? `<span class="sq-pick">${esc(off)}</span>` : ''}${go}</div>`;
  }
  function finalBody(v) {
    const f = v.final;
    const cls = f.win === 'me' ? 'win' : f.win === 'op' ? 'lose' : 'tie';
    const title = f.win === 'me' ? '胜利 · VICTORY' : f.win === 'op' ? '失利 · DEFEAT' : '平局 · DRAW';
    const both = f.hp[0] <= 0 && f.hp[1] <= 0; // 同一轮双方服务器一起宕机
    const by = { down: f.win === 'me' ? '对手服务器宕机' : '己方服务器宕机', hp: `打满 ${v.rounds} 轮，比服务器剩余血量`, score: both ? '双方服务器同时宕机，比积分' : '服务器剩余血量相同，比积分', tie: both ? '双方服务器同时宕机，积分也相同' : '服务器剩余血量和积分都相同' }[f.by] || '';
    const note = isLocal() ? '人机练习 · 不计成绩' : v.mode === 'formal' ? `正式比赛 · 胜方 +3 已计入排行` : '试玩 · 不计成绩';
    const acts = isLocal() ? `${btn('再来一局', 'again', true)}<button class="btn" data-act="home">返回首页</button>` : '<button class="btn primary" data-act="leave">返回大厅</button>';
    return `<div class="sq-final ${cls}"><h2>${title}</h2><p class="sub" style="margin:0">${esc(f.win === 'tie' ? by : `判定：${by}`)} · ${esc(note)}</p><div class="stats"><div><b>${sign(f.total[0])} : ${sign(f.total[1])}</b><span>总积分（含胜场奖励 ${f.bonus[0] || f.bonus[1] ? '+3' : '0'}）</span></div><div><b>${f.hp[0]} : ${f.hp[1]}</b><span>服务器剩余血量</span></div><div><b>${f.dmg[0]} : ${f.dmg[1]}</b><span>造成伤害</span></div><div><b>${f.defOk[0]} : ${f.defOk[1]}</b><span>成功防御</span></div><div><b>${f.cured[0]} : ${f.cured[1]}</b><span>清除持续效果</span></div></div><div class="actions" style="justify-content:center">${acts}</div></div>`;
  }
  function dockHtml(v) {
    const ch = v.me.chars[S.seat];
    let body;
    if (v.phase === 'end' && v.final && !S.playing) body = finalBody(v);
    else if (v.phase === 'result' || v.phase === 'end') body = resultBody(v);
    else if (!ch) body = '';
    else if (!canAct(ch.seat)) {
      const hand = v.phase === 'attack' ? ch.atk : v.phase === 'defense' ? ch.def : ch.atk.concat(ch.def);
      body = `<div class="sq-wait">这名队员由<b>队友的设备</b>操作。队友的${v.phase === 'draw' ? '候选牌（场地上）和' : ''}手牌对你可见，方便商量：</div><div class="cards" style="margin-top:10px">${hand.map((c) => cardHtml(c, { disabled: true, hint: v.hint })).join('') || '<span class="empty">没有可用的牌</span>'}</div>`;
    } else if (ch.lock || S.pending[v.seq + ':' + ch.seat]) body = `<div class="sq-wait">✓ <b>${esc(R(ch.cid).name)}</b> ${esc(seatStatus(v, ch)[0])}。等待其他队员…</div>`;
    else if (v.phase === 'draw') body = drawBody(v, ch);
    else if (v.phase === 'attack') body = attackBody(v, ch);
    else body = defenseBody(v, ch);
    return `<section class="sq-dock panel">${v.phase === 'end' ? '' : seatTabs(v)}${body}</section>`;
  }

  // 手机上状态栏不吸顶：把倒计时同步到吸底的出牌栏（宽屏隐藏）
  const mclock = () => (A.C.src === 'net' ? '<span class="sq-mclock" aria-hidden="true"></span>' : '');
  function mirrorClock() {
    const els = doc.querySelectorAll('.sq-mclock');
    if (!els.length) return;
    const src = doc.getElementById('clock');
    const t = src ? src.querySelector('b').textContent : '';
    const cls = 'sq-mclock' + (src ? ['warn', 'crit', 'paused'].filter((c) => src.classList.contains(c)).map((c) => ' ' + c).join('') : '');
    els.forEach((el) => {
      if (el.textContent !== t) el.textContent = t;
      if (el.className !== cls) el.className = cls;
    });
  }

  /* ================= 渲染：右侧讲解 / 情报 / 战报 / 规则 ================= */
  function explain(head, body, refs) {
    return `<div class="explain">${face('sun')}<div><div class="who">知识讲解 · 暖阳学者</div>${head ? `<div class="eh">${head}</div>` : ''}<p>${body}</p>${refs && refs.length ? `<div class="refs">${refs.map((r) => `<span>${esc(r)}</span>`).join('')}</div>` : ''}</div></div>`;
  }
  function explainCard(k, v) {
    if (k === 'off') return explain('<b>紧急断网</b><span>SYS-00 · 专属技能</span>', `切断这一路的网络：本轮打向这一路的攻击全部无效。断网牺牲可用性：本队 −${D.OFF_COST} 分，被断网的队员下一轮不能攻击。每场一次。`);
    const d = CARDS[k];
    if (!d) return tipHtml(v);
    const ok = A.inPool(A.poolOfView(v));
    let body;
    if (d.type === 'attack') {
      const stop = d.stop.filter(ok);
      const ease = d.ease.filter(ok);
      body = esc(d.desc) + (v.hint ? `<br><span class="k">完全防御：</span>${A.names(stop) || '本卡池中没有'}${ease.length ? `；<span class="k">部分缓解：</span>${A.names(ease)}` : ''}` : '') + `<br><span class="k">真实案例：</span>${esc(d.case)}`;
      if (d.linger) body += `<br><span class="k">持续效果：</span>完整命中后在对方服务器上留下「${esc(d.linger.name)}」，之后 ${d.linger.rounds} 轮每轮 −${d.linger.dmg}；对方部署对口的防御牌即可清除。`;
    } else {
      const full = d.full.filter(ok);
      const part = d.part.filter(ok);
      body = esc(d.desc) + (v.hint ? `<br><span class="k">完全防御：</span>${A.names(full) || '—'}${part.length ? `；<span class="k">部分缓解：</span>${A.names(part)}` : ''}` : '') + `<br><span class="k">局限：</span>${esc(d.limit)}`;
      if (d.stand) body += `<br><span class="k">防火墙：</span>部署后在本队服务器前立起一道墙，两路都护住，本轮和下一轮都在；只能缓解，挡不死。`;
      else if (d.dur === 2) body += '<br><span class="k">留守：</span>完全防住一次攻击后，在这一路留守到下一轮，自动挡住同类攻击。';
    }
    return explain(`<b>${esc(d.name)}</b><span>${A.codeOf(k)} · ${D.rarity(k)} · ${esc(d.en || '')}</span>`, body, d.refs);
  }
  function tipHtml(v) {
    const tips = {
      draw: '每轮开始先补牌：哪类手牌空了先保底补 1 张，再翻开 3 张候选牌三选一。看边框认稀有度：SSR 金、SR 紫、R 银，出率约 10% / 35% / 55%；攻击越稀有伤害越高，防御越稀有覆盖面越广。第 3 轮的攻击候选必有一张 SSR。',
      attack: `选一张攻击牌和一个突破口（对手的一名队员）。伤害打在对方服务器上；两名队员从同一路突破是「集火」：第二击伤害 +${D.FOCUS}。勒索软件、供应链投毒、DDoS 完整命中后还会留在对方服务器上持续扣血。点卡牌可以看原理和真实案例。`,
      defense: v.hint ? '防御牌守的是一路：选来袭攻击走的那一路。完全防御：攻击无效、本队 +1；部分缓解：伤害减 1；用错一样消耗手牌。Web 应用防火墙会在服务器前立起一道墙，两路都护住、持续两轮。' : '正式比赛不提示克制关系（队里有暖阳学者除外）。完全防御 +1，部分缓解伤害减 1；防火墙护住两路、持续两轮，只能缓解。',
      result: '左边是本轮每一次攻击和持续效果的结果。服务器血量归零就宕机，本场直接判负。',
      end: '赛后所有克制关系都会显示，点一下手牌里的卡就能复盘。',
    };
    return explain('', esc(tips[v.phase] || ''));
  }
  function asideHtml(v) {
    const intel = (v.me.intel || []).filter((z) => z.round === v.round);
    const intelHtml = intel.length && v.phase !== 'end' ? `<div class="panel"><h3>情报侦察 · 第 ${v.round} 轮</h3>${v.op.chars.map((o) => { const ks = intel.filter((z) => z.seat === o.seat).map((z) => `<span class="chip def">${esc(nameOf(z.k))}</span>`); return ks.length ? `<p style="margin:4px 0">${isLocal() ? '陪练' : '对手'} ${SEAT[o.seat]} · ${esc(R(o.cid).name)}：${ks.join(' ')}</p>` : ''; }).join('')}<p class="sub" style="margin:6px 0 0">月律奏者每轮查看对手手里随机 2 张防御牌，挑它防不住的攻击打。</p></div>` : '';
    const log = v.log.slice(-8).reverse();
    return `<div>${S.focus ? explainCard(S.focus, v) : tipHtml(v)}</div>${intelHtml}<div class="panel"><h3>战报</h3>${log.length ? `<ul class="sq-log">${log.map((e) => `<li>${esc(e.txt)}</li>`).join('')}</ul>` : '<p class="empty">暂无</p>'}</div><details class="panel"><summary>2V2 规则速览</summary><ol class="sq-rules"><li><b>组队</b>：每队两名队员，各操控一名角色、各有一手牌，共同守护本队服务器；服务器血量是两人防线值之和。</li><li><b>抽卡</b>：从第 2 轮起，每轮先保底补牌，再翻开 3 张候选牌三选一（SSR / SR / R）；每类手牌最多 ${D.HAND_MAX} 张。</li><li><b>攻击</b>：每人每轮最多出一张攻击牌，选对手一名队员作为突破口，伤害打在对方服务器上；两人从同一路突破为集火，第二击 +${D.FOCUS}。</li><li><b>防御</b>：攻击揭晓后部署，守住自己或队友那一路；完全防御 +1，部分缓解伤害 −1。Web 应用防火墙立在服务器前，两路都护住、持续两轮。</li><li><b>持续效果</b>：勒索软件、供应链投毒、DDoS 完整命中后留在服务器上，之后每轮扣血；部署对口的防御牌即可清除。</li><li><b>胜负</b>：服务器宕机直接判负；打满 ${v.rounds} 轮比服务器剩余血量，再比积分。造成的伤害记给攻击方；正式比赛胜方再 +3。</li></ol></details>`;
  }

  function renderGame() {
    const C = A.C;
    const v = C.view;
    if (!v) return;
    ensureField();
    chooseSeat(v);
    if (!S.playing) S.beams = beamsOf(v);
    A.app.innerHTML = `<div class="sq-game">${hudHtml(v)}<section class="sq-arena ${v.phase === 'draw' ? 'draw' : ''}" aria-label="对战场地">${noticeHtml()}<div class="sq-fieldslot"></div>${calloutHtml(v)}</section>${dockHtml(v)}<aside class="sq-aside">${asideHtml(v)}</aside></div>`;
    A.app.querySelector('.sq-fieldslot').replaceWith(S.field);
    S.field.querySelector('.sq-ov').innerHTML = ovHtml(v);
    updateCast(v);
    S.stage.resize();
    syncGacha(v);
    placeOverlay();
    A.updateClock();
    mirrorClock();
    A.tickScores();
  }
  function needsMe(v) {
    if (!v || v.phase === 'end') return false;
    if (A.C.room && A.C.room.status !== 'live') return false;
    return v.me.chars.some((c) => c.alive && !c.lock && canAct(c.seat));
  }

  /* ================= 大厅阵容 / 首页练习 ================= */
  function slotHtml(i, cid, o) {
    const head = `<small class="${o.mine ? 'mine' : ''}">队员 ${SEAT[i]} · ${o.who}</small>`;
    if (!cid) return `<button class="sq-slot empty" data-sq="${o.act}:${i}" ${o.can ? '' : 'disabled'}>${head}<b>${o.can ? '＋ 选择角色' : '等待队友选择'}</b></button>`;
    const r = R(cid);
    return `<button class="sq-slot" data-sq="${o.act}:${i}" ${o.can ? '' : 'disabled'} aria-label="队员 ${SEAT[i]}：${esc(r.name)}${o.can ? '，点击更换' : ''}">${art() ? `<span class="sq-slotart" style="background-image:url('${ST.srcOf(cid)}')"></span>` : ''}${head}<b>${esc(r.name)}</b><span>${esc(r.role)} · ${esc(D.STYLES[r.style].name)} · 服务器 +${hpOf(cid)}</span><em>技能 · ${esc(r.skill.name)}</em></button>`;
  }
  function lobbyPanel(L) {
    const T = L.team;
    const lu = T.lineup || ['', ''];
    const locked = !!T.lineupLocked;
    const seats = L.seats || [false, false];
    const slot = (i) => {
      const mine = L.seat === i;
      return slotHtml(i, lu[i], { act: 'pick', mine, who: mine ? '本设备' : seats[i] ? '队友设备' : '空位 · 本设备可代选', can: !locked && (mine || !seats[i]) });
    };
    const seatBtns = [0, 1].map((i) => (L.seat === i ? '' : btn(`我来当队员 ${SEAT[i]}`, 'lseat:' + i, false, seats[i], 'small ghost'))).join('') + (L.seat >= 0 ? btn('不占座位', 'lseat:-1', false, false, 'small ghost') : '');
    return `<h3>2V2 阵容 · ${locked ? '<span class="state">已锁定</span>' : '<span class="risk">未锁定</span>'}</h3><div class="sq-seatbar">${L.seat >= 0 ? `本设备：<b>队员 ${SEAT[L.seat]}</b>` : '本设备没有占座位'}${seatBtns}</div><div class="sq-lineup">${slot(0)}${slot(1)}</div><p class="sub">每队两名队员，各自操控一名角色、各有一手牌，共同守护本队服务器（血量是两人防线值之和）。两台设备登录同一队伍时各认领一个位置；只用一台设备也能同时操控两人。正式比赛前锁定阵容，整场活动不再更改${T.lineupDefaulted ? '（本队超时未锁定，已按当时的选择补齐锁定）' : ''}；试玩用当前阵容。</p>${locked ? '<div class="stamp">✓ 阵容已锁定</div>' : btn('锁定阵容（整场不可更改）', 'lineupLock', true, !(lu[0] && lu[1]))}`;
  }
  function homePanel() {
    const lu = homeLineup();
    return `<div class="panel sq-home"><div><p class="kicker">2V2 · 组队攻防</p><h2>2V2 组队人机练习</h2><p class="sub">你一人操控两名队员，对阵随机组合的两名陪练：5 轮、不限时、不计分。先熟悉抽卡、选突破口、集火、防火墙和持续效果，守住本队服务器，再去联机组队。点角色卡可以在 3D 选人界面里更换。</p><div class="actions" style="justify-content:flex-start">${btn('开始 2V2 练习', 'duoStart', true)}</div></div><div class="sq-lineup">${slotHtml(0, lu[0], { act: 'hpick', mine: true, who: '点击更换', can: true })}${slotHtml(1, lu[1], { act: 'hpick', mine: true, who: '点击更换', can: true })}</div></div>`;
  }

  /* ================= 3D 角色选取 ================= */
  function tint(hex, k) {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (255 - c) * k));
    return `rgb(${ch.join(',')})`;
  }
  // 主题色：取角色色板里最鲜明的一种（太暗或太灰就用系统青色）
  function hueOf(r) {
    let best = '';
    let bs = -1;
    for (const c of r.colors || []) {
      const n = parseInt(c.slice(1), 16);
      const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255);
      const mx = Math.max(...rgb);
      const mn = Math.min(...rgb);
      const s = mx ? (mx - mn) / mx : 0;
      const score = s * 0.7 + mx * 0.3;
      if (mx > 0.3 && score > bs) {
        bs = score;
        best = c;
      }
    }
    return best && bs > 0.38 ? [best, tint(best, 0.45)] : ['#2ee6d6', '#62f1e6'];
  }
  function openSelect(seat, ctx) {
    closeSelect();
    const lu = ctx === 'local' ? homeLineup() : (A.C.net.lobby && A.C.net.lobby.team && A.C.net.lobby.team.lineup) || ['', ''];
    const taken = lu[1 - seat] || '';
    const cid = lu[seat] && lu[seat] !== taken ? lu[seat] : D.ROSTER.find((r) => r.id !== taken).id;
    const wrap = doc.createElement('div');
    wrap.className = 'sq-select';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', `为队员 ${SEAT[seat]} 选择角色`);
    wrap.innerHTML = '<div class="sq-sel"><div class="sq-selstage"><span class="code"></span><span class="tip">拖动可转身 · 2.5D 全息立牌</span></div><div class="sq-selinfo"></div><div class="sq-roster"></div><button class="sq-x" data-sel="close" aria-label="关闭">✕</button></div>';
    doc.body.appendChild(wrap);
    const stage = new ST.Stage(wrap.querySelector('.sq-selstage'), { mode: 'solo' });
    S.sel = { seat, ctx, cid, taken, el: wrap, stage, back: doc.activeElement };
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) return closeSelect();
      const b = e.target.closest('[data-sel]');
      if (!b || b.disabled) return;
      const [g, x] = b.dataset.sel.split(':');
      if (g === 'close') closeSelect();
      else if (g === 'confirm') confirmSelect();
      else if (g === 'ros') showSelect(x);
    });
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSelect();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (e.target.closest('input,select,textarea')) return;
        const ids = D.ROSTER.map((r) => r.id).filter((id) => id !== S.sel.taken);
        const i = ids.indexOf(S.sel.cid);
        showSelect(ids[(i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]);
      }
    });
    showSelect(cid);
    const go = wrap.querySelector('[data-sel="confirm"]');
    if (go) go.focus({ preventScroll: true }); // 手机上面板比屏幕高：聚焦时不滚动，先露出角色全身
  }
  function showSelect(cid) {
    const s = S.sel;
    if (!s || !D.BY_ID[cid]) return;
    s.cid = cid;
    const r = R(cid);
    const st = D.STYLES[r.style];
    const hue = hueOf(r);
    const box = s.el.querySelector('.sq-sel');
    box.style.setProperty('--hue', hue[1]);
    s.el.querySelector('.sq-selstage').style.setProperty('--hue', hue[0]);
    s.el.querySelector('.code').textContent = `UNIT-${String(D.ROSTER.indexOf(r) + 1).padStart(2, '0')} // ${st.name}`;
    s.stage.setCast([{ key: 'solo', cid, team: 'me', x: 0, z: 0, yaw: 0, h: 1 }]);
    const later = r.skill.key === 'stealth' ? '3 选 1 · 攻+1' : r.skill.key === 'twin' ? '3 选 1 · 交替+1' : '抽卡 3 选 1';
    s.el.querySelector('.sq-selinfo').innerHTML = `<p class="kicker">队员 ${SEAT[s.seat]} · 角色选取</p><h2 class="sq-name">${esc(r.name)}</h2><div class="sq-role"><b>${esc(r.role)}</b> · ${esc(st.name)}</div><div class="sq-statrow"><div><b>+${hpOf(cid)}</b><span>服务器血量</span></div><div><b>${st.init[0]} 攻 ${st.init[1]} 防${r.style === 'mid' ? '+1' : ''}</b><span>首轮手牌</span></div><div><b>${later}</b><span>之后每轮</span></div></div><div class="sq-skill"><small>专属技能</small><b>${esc(r.skill.name)}</b><p>${esc(r.skill.desc)}</p></div><p class="sq-trait">气质：${r.trait.map(esc).join(' · ')}　意象：${r.motif.map(esc).join(' · ')}</p>${r.quote ? `<blockquote class="sq-quote">「${esc(r.quote)}」</blockquote>` : ''}<div class="sq-swatch" role="img" aria-label="角色配色">${(r.colors || []).map((c) => `<i style="background:${c}"></i>`).join('')}</div><div class="sq-selact"><button class="btn" data-sel="close">取消</button><button class="btn primary" data-sel="confirm" ${cid === s.taken ? 'disabled' : ''}>选定 · 队员 ${SEAT[s.seat]}</button></div>`;
    s.el.querySelector('.sq-roster').innerHTML = D.ROSTER.map((x) => {
      const tk = x.id === s.taken;
      return `<button class="sq-ros ${x.id === cid ? 'on' : ''}" data-sel="ros:${x.id}" ${tk ? 'disabled' : ''} aria-label="${esc(x.name)} · ${esc(x.role)}${tk ? '（队友已选）' : ''}" aria-pressed="${x.id === cid}" style="${art() ? `background-image:url('${faceUrl(x.id)}')` : ''}">${art() ? '' : `<b class="glyph">${{ atk: '攻', def: '守', mid: '衡' }[x.style] || ''}</b>`}${tk ? '<span class="tk">队友已选</span>' : ''}<small>${esc(x.name)}</small></button>`;
    }).join('');
  }
  function confirmSelect() {
    const s = S.sel;
    if (!s || s.cid === s.taken) return;
    A.SFX.lock();
    if (s.ctx === 'local') {
      const lu = homeLineup();
      lu[s.seat] = s.cid;
      A.store.set('ca.duoLineup', lu);
      closeSelect();
      A.render();
    } else {
      A.Net.send({ t: 'lineup', seat: s.seat, cid: s.cid });
      closeSelect();
    }
  }
  function closeSelect() {
    const s = S.sel;
    if (!s) return;
    S.sel = null;
    s.stage.destroy();
    s.el.remove();
    if (s.back && s.back.isConnected && s.back.focus) s.back.focus({ preventScroll: true });
  }

  /* ================= 交互 ================= */
  function pickCard(id) {
    const v = A.C.view;
    const ch = v.me.chars[S.seat];
    S.focus = id === 'off' ? 'off' : ((ch && (byId(ch.atk, id) || byId(ch.def, id))) || {}).k || S.focus;
    if (!ch || !ch.alive || !canAct(S.seat) || ch.lock || (v.phase !== 'attack' && v.phase !== 'defense')) return renderGame();
    const p = S.pick[S.seat];
    p.id = p.id === id ? '' : id;
    if (v.phase === 'attack' && p.target < 0) {
      const alive = v.op.chars.filter((o) => o.alive);
      if (alive.length === 1) p.target = alive[0].seat;
    }
    aim(S.seat);
    renderGame();
  }
  function pickOffer(id) {
    const v = A.C.view;
    const ch = v.me.chars[S.seat];
    if (!ch || v.phase !== 'draw') return;
    const c = byId(ch.offer, id);
    if (!c) return;
    S.focus = c.k;
    if (!canAct(S.seat) || ch.lock) return renderGame();
    if (!fitsHand(ch, c)) return A.toast(`${isAtk(c.k) ? '攻击' : '防御'}手牌已满（每类最多 ${D.HAND_MAX} 张），请选另一张`, 'err');
    const p = S.pick[S.seat];
    p.id = p.id === id ? '' : id;
    A.SFX.blip();
    renderGame();
  }
  function pickTarget(n, side) {
    const v = A.C.view;
    const ch = v.me.chars[S.seat];
    if (!ch || !ch.alive || !canAct(S.seat) || ch.lock) return;
    if (v.phase !== 'attack' && v.phase !== 'defense') return;
    if ((side === 'op') !== (v.phase === 'attack')) return;
    S.pick[S.seat].target = n;
    A.SFX.blip();
    aim(S.seat);
    renderGame();
  }
  function lockNow() {
    const v = A.C.view;
    const ch = v.me.chars[S.seat];
    const p = S.pick[S.seat];
    if (!ch || !canAct(S.seat) || ch.lock) return;
    if (v.phase === 'draw') {
      if (!p.id) return A.toast('先从翻开的 3 张候选牌里点一张', 'err');
      return send(S.seat, { kind: 'draw', id: p.id });
    }
    if (!p.id || p.target < 0) return A.toast(v.phase === 'attack' ? '先选攻击牌和突破口' : '先选防御牌和要守住的那一路', 'err');
    send(S.seat, { kind: v.phase, id: p.id, target: p.target });
  }
  function click(act) {
    const [g, x] = act.split(':');
    const C = A.C;
    const v = C.view;
    switch (g) {
      case 'pick':
        return openSelect(+x, 'net');
      case 'hpick':
        return openSelect(+x, 'local');
      case 'lseat':
        return A.Net.send({ t: 'seat', seat: +x });
      case 'lineupLock': {
        const lu = (C.net.lobby && C.net.lobby.team.lineup) || [];
        if (!lu[0] || !lu[1]) return A.toast('两名队员都选好角色后才能锁定', 'err');
        if (root.confirm(`锁定后整场活动不能修改：\n\n队员 A：${R(lu[0]).name}\n队员 B：${R(lu[1]).name}\n\n确认锁定？`)) A.Net.send({ t: 'lineupLock' });
        return;
      }
      case 'duoStart':
        return startLocal(false);
      case 'again':
        return startLocal(true);
      case 'noop':
        return;
    }
    if (!v || v.fmt !== 'duo') return;
    switch (g) {
      case 'seat':
        if (+x === S.seat) return;
        S.seat = +x;
        S.manual = v.seq;
        A.SFX.blip();
        return renderGame();
      case 'card':
        return pickCard(x);
      case 'offer':
        return pickOffer(x);
      case 'take':
      case 'lock':
        return lockNow();
      case 'tgt':
        return pickTarget(+x, 'op');
      case 'prot':
        return pickTarget(+x, 'me');
      case 'pass': {
        const ch = v.me.chars[S.seat];
        if (ch && canAct(S.seat) && !ch.lock) send(S.seat, { kind: v.phase, pass: true });
        return;
      }
      case 'skip':
        S.skip = true;
        return;
      case 'ready':
        v.me.chars.filter((c) => c.alive && canAct(c.seat) && !c.lock).forEach((c) => send(c.seat, { kind: 'ready' }));
        return;
    }
  }

  function init(api) {
    A = api;
    setInterval(mirrorClock, 250);
    A.app.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sq]');
      if (b && !b.disabled) return click(b.dataset.sq);
      if (S.playing && e.target.closest('.sq-arena')) S.skip = true;
    });
  }

  root.Squad = {
    init,
    onMatch,
    onView,
    renderGame,
    lobbyPanel,
    homePanel,
    needsMe,
    onError() {
      S.pending = {};
    },
    close: closeSelect,
  };
})(window);
