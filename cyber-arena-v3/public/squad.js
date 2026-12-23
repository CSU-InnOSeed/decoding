/* 2V2 组队攻防 · 选手端
   大厅组队、开赛选角（3D 角色选取）、2V2 对战页面（保卫服务器：双方对峙 + 服务器血量 + 抽卡三选一 + 手牌 + 计时）、离线 2V2 人机练习。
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
  const cureName = (k) => (D.FUNCS && D.FUNCS[k] ? D.FUNCS[k].name : nameOf(k));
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
    you: -1, // 本设备认领的席位：0 队员 A / 1 队员 B / 2 观战席 / -1 没有
    seats: [false, false, false], // 本队哪些席位已被设备认领 [A, B, 观战]
    notes: [], // 本队观战席的记录（只发给本队）
    noteIds: null, // 已经提示过的记录 id：队友新记了一条时弹一下
    seat: -1, // 当前操作（查看）的队员
    manual: -1, // 玩家在这一阶段手动切换过队员（记录 seq）
    pick: [blank(), blank()],
    pending: {},
    pickSent: {}, // 开赛选角：已发出、服务器还没回的选择 { 座位: 角色 }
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
  const styleOf = (cid) => (D.ROLE_STYLES || D.STYLES)[R(cid).style];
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
  // 能不能操作这名队员：自己的席位；或者自己是上场队员、这一路没人坐（队友掉线时代打）。观战席只看不操作
  function canAct(seat) {
    if (isLocal()) return true;
    if (S.solo || S.cup) return (seat === 0 || seat === 1) && S.you === seat;
    if (S.you === seat) return true;
    return (S.you === 0 || S.you === 1) && !S.seats[seat];
  }
  const isWatch = () => !isLocal() && S.you === 2;
  const seatName = (i) => ((A.C.room && A.C.room.seatNames) || [])[i] || '';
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
  // 卡面图标区的类别短标签（攻防知识库里的 family）
  const FAM_SHORT = { web: 'Web', net: '网络', identity: '身份', endpoint: '终端', data: '数据', supply: '供应链', ai: 'AI 安全', social: '社工', people: '人员' };
  // 算力（下一版）：攻击牌消耗 = 强度；规则引擎还没升级、视图里没有 cp 时，界面不显示算力
  const cpMax = () => D.CP_MAX || 5;
  const costOf = (k, st) => (D.costOf ? D.costOf(k, st || 'direct') : 0);
  const hasCp = (ch) => !!ch && typeof ch.cp === 'number';
  const cpHtml = (ch, cls) =>
    hasCp(ch) ? `<span class="sq-cp ${cls || ''}" title="算力 ${ch.cp}/${cpMax()}" aria-label="算力 ${ch.cp}/${cpMax()}"><small>算力</small>${Array.from({ length: cpMax() }, (_, i) => `<i class="${i < ch.cp ? 'on' : ''}"></i>`).join('')}</span>` : '';
  // 防御牌上的「完全防御 / 部分缓解」由管理端单独设置（视图里的 defHint）；旧版引擎没有这个字段时跟随 hint
  const defHint = (v) => (v && v.defHint !== undefined ? v.defHint : !!(v && v.hint));
  // 上一轮本队集火过的那名对手（座位号），本轮两人不能再同打；没有限制为 -1
  const noFocus = (v) => (v && v.me && typeof v.me.noFocus === 'number' ? v.me.noFocus : -1);
  // 隐蔽渗透的攻击在防御阶段对守方是未知牌（k 为空）
  const known = (x) => !!(x && x.k && CARDS[x.k]);
  const STYLE_TAG = { covert: '隐蔽', lateral: '横向' };
  // 横向移动在视图里按两路拆成两条，展示时合成一条「两路」
  function mergeLateral(list) {
    const out = [];
    list.forEach((x) => {
      const twin = x.style === 'lateral' && out.find((y) => y.style === 'lateral' && y.from === x.from && y.seat === x.seat && y.k === x.k);
      if (twin) {
        twin.both = true;
        twin.parts.push(x);
      } else out.push(Object.assign({}, x, { parts: [x] }));
    });
    return out;
  }
  function unknownCard(mini) {
    return `<span class="gc atk r-R unk ${mini ? 'mini' : ''}" role="img" aria-label="未知攻击 · 隐蔽渗透，结算时揭晓"><span class="gc-face"><span class="gc-top"><span class="gc-r">?</span><span class="gc-type">攻击</span><span class="gc-code">???</span></span><span class="gc-art"><span class="gc-ic unk">?</span></span><span class="gc-nm">未知攻击</span><span class="gc-en">Covert</span><span class="gc-stat"><b>隐蔽渗透</b></span><span class="gc-tx">结算时揭晓</span></span></span>`;
  }
  /* ---------- 功能牌与攻击方式（引擎导出 FUNCS / STYLES；旧引擎没有时整块不显示） ---------- */
  const FN_IC = {
    scan: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12l6.2-3.6"/><circle cx="16.6" cy="7.6" r="1.1"/>',
    boost: '<path d="M6 12.5l6-6 6 6M6 18.5l6-6 6 6"/>',
    intel: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    trap: '<path d="M12 3.5l3.6 2.1v4.2L12 11.9 8.4 9.8V5.6zM8.4 9.8l-3.6 2.1v4.2l3.6 2.1 3.6-2.1M15.6 9.8l3.6 2.1v4.2l-3.6 2.1-3.6-2.1"/>',
    ir: '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6z"/><path d="M12 8.5v6M9 11.5h6"/>',
  };
  const fnIcon = (k) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${FN_IC[k] || FN_IC.scan}</svg>`;
  const HAS_STYLES = !!(D.STYLES && D.STYLES.direct);
  const ATK_KEYS = HAS_STYLES ? Object.keys(D.STYLES) : [];
  const atkStyle = (p) => (p && ATK_KEYS.includes(p.style) ? p.style : 'direct');
  const styleName = (k) => (ATK_KEYS.includes(k) ? D.STYLES[k].name : STYLE_TAG[k] || '');
  // 功能牌卡面（手牌按钮和出牌亮相共用）
  function fnFace(c, o) {
    const d = D.FUNCS[c.k];
    o = o || {};
    const ph = d.phase === 'attack' ? '攻击阶段' : '防御阶段';
    const tag = o.why ? (o.why === ph + '用' ? ph.slice(0, 2) + '时用' : o.why.split(' · ')[0]) : '';
    return `<span class="gc-face"><span class="gc-top"><span class="gc-r">功能</span><span class="gc-type">${ph.slice(0, 2)}</span><span class="gc-code">${esc(d.id)}</span></span>${tag ? `<span class="gc-badge bad" title="${esc(o.why)}">${esc(tag)}</span>` : ''}<span class="gc-art"><span class="gc-cp">算力 ${d.cost}</span><span class="gc-ic">${fnIcon(c.k)}</span></span><span class="gc-nm">${esc(d.name)}</span><span class="gc-en">${esc(d.en || '')}</span></span>`;
  }
  function fnCardHtml(c, o) {
    const d = D.FUNCS[c.k];
    o = o || {};
    const ph = d.phase === 'attack' ? '攻击阶段' : '防御阶段';
    return `<button class="gc fn r-SR mini ${o.sel ? 'sel' : ''} ${o.why ? 'short' : ''}" ${o.attr || 'data-sq="noop"'} ${o.disabled ? 'disabled' : ''} aria-pressed="${!!o.sel}" aria-label="${esc(`${d.name} · 功能牌 · 算力 ${d.cost} · ${ph}用${o.why && o.why !== ph + '用' ? ' · ' + o.why : ''}`)}">${fnFace(c, o)}</button>`;
  }
  // 这张功能牌现在为什么不能用；能用返回空串
  function fnWhy(v, ch, c) {
    const d = D.FUNCS[c.k];
    if (!d) return '未知功能牌';
    if (d.phase !== v.phase) return d.phase === 'attack' ? '攻击阶段用' : '防御阶段用';
    if (c.k === 'intel' && v.me.seeAll) return '已生效 · 本轮已经看得到';
    if (hasCp(ch) && d.cost > ch.cp) return `算力不足 · 要 ${d.cost} 点`;
    if (c.k === 'boost' && ch.boost) return '已提权 · 每人每轮限一次';
    if (c.k === 'ir' && !v.me.status.length) return '无需清除 · 服务器上没有持续效果';
    if (c.k === 'trap' && v.me.chars.every((m) => !m.alive || (v.me.traps || []).some((t) => t.lane === m.seat))) return '已放满 · 两路都有蜜罐';
    return '';
  }
  // 本场功能牌规则（管理台设置，开局时固定）；旧服务器不下发时按默认：每轮补 1 张、最多 3 张
  const fnRules = (v) => Object.assign({ on: true, per: 1, max: D.FUN_MAX || 3, from: 1, keys: Object.keys(D.FUNCS || {}) }, v && v.funcs);
  function fnStrip(v, ch) {
    if (!D.FUNCS || !Array.isArray(ch.fn)) return '';
    const F = fnRules(v);
    if (!F.on && !ch.fn.length) return ''; // 本场关闭了功能牌：整块不显示
    const can = ch.alive && canAct(ch.seat) && !ch.lock;
    const f = byId(ch.fn, S.fsel);
    const cards = ch.fn.map((c) => {
      const why = fnWhy(v, ch, c);
      return fnCardHtml(c, { sel: !!f && f.id === c.id, attr: `data-sq="fn:${c.id}"`, disabled: !can, why });
    }).join('');
    const d = f ? D.FUNCS[f.k] : null;
    let go = '';
    if (f && can && !fnWhy(v, ch, f)) {
      if (d.target === 'op') go = v.op.chars.filter((o) => o.alive).map((o) => `<button class="sq-fgo" data-sq="fngo:${o.seat}">${esc(d.name)} → 对手 ${SEAT[o.seat]} · ${esc(R(o.cid).name)}</button>`).join('');
      else if (d.target === 'me') go = v.me.chars.filter((m) => m.alive).map((m) => { const has = (v.me.traps || []).some((t) => t.lane === m.seat); return `<button class="sq-fgo" data-sq="fngo:${m.seat}" ${has ? 'disabled' : ''}>${esc(d.name)} → 本队 ${SEAT[m.seat]} 路${has ? '（已放）' : ''}</button>`; }).join('');
      else go = `<button class="sq-fgo" data-sq="fngo:-1">使用「${esc(d.name)}」· 花 ${d.cost} 点算力</button>`;
    }
    const used = (v.me.played || []).map((x) => {
      const fd = D.FUNCS[x.k];
      if (!fd) return '';
      const to = fd.target === 'op' && x.target >= 0 ? ` → 对手 ${SEAT[x.target]}` : fd.target === 'me' && x.target >= 0 ? ` → ${SEAT[x.target]} 路` : '';
      return `<i>${SEAT[x.seat]}：${esc(fd.name)}${to}</i>`;
    }).join('');
    const none = !F.per || !F.keys.length ? '本场不补发功能牌' : v.round < F.from ? `还没有功能牌：第 ${F.from} 轮起每轮补 ${F.per} 张` : `手里没有功能牌：每轮补 ${F.per} 张，最多 ${F.max} 张`;
    return `<div class="sq-fns"><div class="sq-fh"><b>功能牌</b><small>只花算力，一轮可出多张 · ${ch.fn.length}/${F.max}</small></div>${ch.fn.length ? `<div class="cards fn">${cards}</div>` : `<p class="sq-fnone">${none}</p>`}${d ? `<p class="sq-fdesc"><b>${esc(d.name)}</b>：${esc(d.desc)}</p>` : ''}${go ? `<div class="sq-fgos">${go}</div>` : ''}${used ? `<p class="sq-fused">本轮已用：${used}</p>` : ''}</div>`;
  }
  function useFn(t) {
    const v = A.C.view;
    const ch = v && v.me.chars[S.seat];
    const c = ch && byId(ch.fn || [], S.fsel);
    if (!c || !canAct(S.seat) || ch.lock) return;
    const why = fnWhy(v, ch, c);
    if (why) return A.toast(why, 'err');
    S.fsel = '';
    send(S.seat, { kind: 'func', id: c.id, target: t });
  }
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
    const fam = FAM_SHORT[d.family] ? d.family : '';
    return `<span class="gc-face${fam ? ' f-' + fam : ''}"><span class="gc-top"><b class="gc-r">${r}</b><span class="gc-type">${atk ? '攻击' : '防御'}</span><span class="gc-code">${A.codeOf(k)}</span></span>${badge}<span class="gc-art">${atk && D.costOf && o.cost !== false ? `<span class="gc-cp" title="出这张牌消耗 ${costOf(k)} 点算力">算力 ${costOf(k)}</span>` : ''}<span class="gc-ic">${iconOf(k)}</span>${fam ? `<span class="gc-fam" title="${esc((KB.FAMILY && KB.FAMILY[fam]) || '')}">${FAM_SHORT[fam]}</span>` : ''}</span><span class="gc-nm">${esc(d.name)}</span><span class="gc-en">${esc(d.en || '')}</span><span class="gc-stat"><b>${stat}</b>${meter}</span>${tags.length ? `<span class="gc-tags">${tags.map((t) => `<i class="${t[0]}">${esc(t[1])}</i>`).join('')}</span>` : ''}${tx ? `<span class="gc-tx">${esc(tx)}</span>` : ''}</span>`;
  }
  function cardHtml(c, o) {
    o = o || {};
    const d = CARDS[c.k];
    const r = D.rarity(c.k);
    const label = `${d.name} · ${r} · ${d.type === 'attack' ? '攻击 · 伤害 ' + d.power + (D.costOf ? ' · 算力 ' + costOf(c.k) : '') : '防御'}${o.badge ? ' · ' + o.badge[1] : ''}`;
    return `<button class="gc ${d.type === 'attack' ? 'atk' : 'def'} r-${r} ${o.sel ? 'sel' : ''} ${o.short ? 'short' : ''} ${o.fresh ? 'new' : ''} ${o.mini ? 'mini' : ''}" ${o.attr || 'data-sq="noop"'} ${o.disabled ? 'disabled' : ''} aria-pressed="${!!o.sel}" aria-label="${esc(label)}">${cardFace(c, o)}</button>`;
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
      S.localGame = (S.localGame || 0) + 1;
      const lobby = C.net && C.net.lobby && C.net.lobby.settings; // 连着服务器时，功能牌按本次活动的设置发（练习和正式赛一致）
      const s = D.create({ id: 'L' + Date.now(), mode: 'ai', pool: C.ui.homePool || 'extended', funcs: (lobby && lobby.funcs) || undefined, seed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, teams: [{ name: '你的小队', cfg: { chars: lineup } }, { name: '陪练小队', cfg: { chars: ids.slice(0, 2) } }] });
      C.src = 'local';
      C.local = s;
      C.view = null;
      C.room = { mode: 'ai', status: 'live' };
      S.solo = false;
      S.cup = false;
      S.you = -1;
      S.seats = [false, false, false];
      S.notes = [];
      S.noteIds = null;
      this.ai();
      onView(D.view(s, 0), C.room);
    },
    ai() {
      const s = A.C.local;
      for (const seat of [0, 1]) {
        for (let n = 0; n <= ((s.funcs && s.funcs.max) || D.FUN_MAX || 0); n++) {
          const a = D.aiAct(s, 1, seat);
          if (!a) break;
          const r = D.act(s, 1, Object.assign(a, { seq: s.seq }));
          if (a.kind !== 'func' || !r.ok) break;
        }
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
    const key = v.seq + ':' + seat + (action.kind === 'func' ? ':fn:' + action.id : '');
    if (S.pending[key]) return;
    if (action.kind === 'func') A.SFX.blip();
    else A.SFX.lock();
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
    const was = S.seats;
    const wasYou = S.you;
    const sameMatch = C.view && C.view.fmt === 'duo' && m.view && C.view.id === m.view.id;
    S.you = [0, 1, 2].includes(m.you) ? m.you : -1;
    const seats = (m.room && m.room.seats) || [];
    S.seats = [0, 1, 2].map((i) => !!seats[i]);
    S.solo = !!m.room?.solo;
    S.cup = !!m.room?.cup;
    if (!sameMatch || !live) clearTimeout(S.aimT);
    if ((S.cup || m.room?.byePractice) && !live) doc.querySelectorAll('.sq-lureveal').forEach(el=>el.remove());
    if (A.saveSeat && !S.solo && m.room.fmt !== 'classic') A.saveSeat(S.you);
    // 同一局里队友的位置空出来了（他的设备掉线，或者管理员让出了位置）：上场队员可以代打，观战席可以顶替上场
    if (live && sameMatch && !S.solo && !m.room.cup) {
      const freed = [0, 1].filter((i) => i !== S.you && i !== wasYou && was[i] && !S.seats[i]);
      if (freed.length) A.toast(`队员 ${freed.map((i) => 'AB'[i]).join('、')} 的位置空出来了，${S.you === 2 ? '你可以顶替上场' : '你可以代为操作 Ta 的角色'}`);
    }
    takeNotes(m, sameMatch);
    onView(m.view, m.room);
  }
  function fnTarget(f, from) {
    const fd = D.FUNCS && D.FUNCS[f.k];
    if (!fd || !(f.target >= 0)) return '';
    return (fd.target === 'me' ? from : from === 'me' ? 'op' : 'me') + f.target;
  }
  function castNewFns(v, fresh) {
    const list = v.me.played || [];
    const key = (x, i) => `${v.round}:${i}:${x.seat}:${x.k}`;
    if (fresh || !S.fnSeen) S.fnSeen = new Set();
    list.forEach((x, i) => {
      if (S.fnSeen.has(key(x, i))) return;
      S.fnSeen.add(key(x, i));
      if (!fresh && S.stage && S.stage.spell && fxOn()) {
        // 用出功能牌：先亮相（螺旋升空 + 烟花），再施法
        const key = 'me' + x.seat;
        cardShow(key, x, { fn: true }).then(() => S.stage && S.stage.spell(key, x.k, fnTarget(x, 'me')));
      }
    });
  }
  // 联机优先本人席位。单人操控两名角色时跟随正在操作的位置。
  function voiceSeat() {
    if (isLocal() || A.C.room?.fmt === 'classic') return S.seat === 1 ? 1 : 0;
    return S.you;
  }
  function onView(v, room) {
    const C = A.C;
    const prev = C.view && C.view.fmt === 'duo' ? C.view : null;
    const fresh = !prev || prev.id !== v.id;
    if (fresh) S.pickSent = {};
    castNewFns(v, fresh);
    if (room) {
      C.room = room;
      if (room.now) C.net.offset = room.now - Date.now();
    }
    C.view = v;
    C.mode = 'game';
    if (v.phase === 'pick') {
      const p = pickOf(v);
      [0, 1].forEach((i) => {
        if (S.pickSent[i] && p.ready[i] && p.cid[i] === S.pickSent[i]) delete S.pickSent[i];
      });
    } else S.pickSent = {};
    if (S.sel && S.sel.ctx === 'match') {
      // 选角阶段结束（揭晓或时间到）就收起选角界面；队友改了人，同步「队友已选」
      if (v.phase !== 'pick' || fresh || (S.solo && room?.status !== 'live')) closeSelect();
      else {
        const tk = pickOf(v).cid[1 - S.sel.seat] || '';
        if (tk !== S.sel.taken) {
          S.sel.taken = tk;
          showSelect(S.sel.cid === tk ? D.ROSTER.find((r) => r.id !== tk).id : S.sel.cid);
        }
      }
    }
    const step = fresh || prev.seq !== v.seq || prev.phase !== v.phase;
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
      if (prev && !fresh && prev.phase !== 'pick') {
        const had = new Set();
        prev.me.chars.forEach((ch) => ch.atk.concat(ch.def).forEach((c) => had.add(c.id)));
        v.me.chars.forEach((ch) => ch.atk.concat(ch.def).forEach((c) => had.has(c.id) || S.fresh.add(c.id)));
      }
    } else {
      Object.keys(S.pending).forEach((k) => {
        if (k.includes(':fn:')) return delete S.pending[k]; // 服务器已处理这张功能牌（视图已更新）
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
    if (step && root.ArenaVoice) {
      root.ArenaVoice.stop();
      // 联机第一帧是私密选角，等阵容揭晓后再按最终角色播放。
      const intro = v.phase === 'attack' && v.round === 1 && (fresh || prev.phase === 'pick');
      if (intro || !fresh) {
        root.ArenaVoice.speak(v, A.SFX, voiceSeat(), intro ? 'intro' : settle ? 'settle' : v.phase,
          reveal && fxOn() ? 1300 : 0);
      }
    }
    if (animate) playSettle(v, ending);
    else {
      if (settle) soundOnly(v);
      if (ending) endFx(v);
      else if (!fresh && step) {
        if (prev.phase === 'pick') {
          // 揭晓动画放完再出阶段横幅（期间来了新视图也照样出，只要还在这一轮这一阶段）
          lineupReveal(v).then(() => {
            const c = A.C.view;
            if (c && c.id === v.id && c.phase === v.phase && c.round === v.round) A.phaseBanner(c);
          });
        }
        else if (v.phase !== 'draw') A.phaseBanner(v);
        // 阶段横幅（1.5 秒）过后，双方的攻击牌再在场地中央亮相，两者不叠在一起
        if (reveal) setTimeout(() => A.C.view === v && revealFx(v), fxOn() ? 1300 : 0);
      }
    }
  }
  // 当前操作的队员：优先本设备的座位，其次还没提交的可操作队员；玩家手动切换后本阶段不再自动切走
  function chooseSeat(v) {
    const chars = v.me.chars;
    if (!chars.length) return;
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
  const POP_MS = 2200;
  function popAt(q, html, cls, dy) {
    const L = fxLayer();
    if (!L || !q) return;
    // 同一处还有没消失的飘字时往上错开，前后两条不叠在一起
    const x = q.chest.x;
    let y = q.chest.y + (dy || 0);
    const now = performance.now();
    S.pops = (S.pops || []).filter((p) => p.end > now);
    for (let i = 0; i < 6 && S.pops.some((p) => Math.abs(p.x - x) < 80 && Math.abs(p.y - y) < 36); i++) y -= 38;
    S.pops.push({ x, y, end: now + POP_MS * 0.8 });
    const el = doc.createElement('div');
    el.className = 'sq-pop ' + cls;
    el.innerHTML = html;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    L.appendChild(el);
    el.animate([{ opacity: 0, transform: 'translate(-50%,-30%) scale(.6)' }, { opacity: 1, transform: 'translate(-50%,-60%) scale(1.12)', offset: 0.18 }, { opacity: 1, transform: 'translate(-50%,-80%) scale(1)', offset: 0.7 }, { opacity: 0, transform: 'translate(-50%,-125%) scale(1)' }], { duration: POP_MS, easing: 'ease-out' }).onfinish = () => el.remove();
  }
  // 场地顶部的逐次说明：谁用哪张牌打哪一路、结果如何；下一次攻击时替换
  function caption(html, side) {
    S.cap = { html, side: side || '' };
  }
  function captionOff() {
    S.cap = null;
  }
  function evLine(e, done) {
    const who = (side, seat) => `${side === 'me' ? '本队' : isLocal() ? '陪练' : '对手'} ${SEAT[seat]}`;
    const head = `${who(e.from.side, e.from.seat)}「${nameOf(e.card.k)}」→ ${who(e.to.side, e.to.seat)} 路${STYLE_TAG[e.style] ? ' · ' + STYLE_TAG[e.style] : ''}`;
    if (!done) return `${esc(head)}<b>…</b>`;
    const tail = [e.desc, e.boost ? `权限提升 +${e.boost}` : '', e.trap ? '蜜罐 −1' : '', e.focus ? `集火 +${e.focus}` : '', e.lost ? `服务器 −${e.lost}` : ''].filter(Boolean).join(' · ');
    return `${esc(head)}<b>${esc(tail)}</b>`;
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
  /* ================= 出牌亮相：卡牌从出牌的角色身上螺旋升空，到顶炸开烟花，随后接上攻击 / 施法动作 ================= */
  const RISE_MS = 820; // 螺旋上升
  const HOLD_MS = 240; // 到顶停一下、烟花炸开，然后才出招
  const RAR_COL = { R: '#aebbc9', SR: '#a78bfa', SSR: '#f5c451', FN: '#c98bff' }; // 卡框颜色（squad.css 的 --r）
  // 烟花配色跟稀有度走：R 冷蓝、SR 紫、SSR 金；再掺一点出牌方的队伍色
  const FW_COL = { R: ['#a9d2ff', '#e9f4ff'], SR: ['#b997ff', '#efe5ff', '#86dcff'], SSR: ['#ffd36a', '#fff4c8', '#ffa04d'] };
  const FW_TEAM = { me: '#5ff3e6', op: '#ff6b7d' };
  const FW = { parts: [], rises: [], raf: 0, last: 0, cv: null, u: 1, dpr: 1 };
  function fwCanvas() {
    const L = fxLayer();
    if (!L) return null;
    if (!FW.cv || FW.cv.parentNode !== L) {
      FW.cv = doc.createElement('canvas');
      FW.cv.className = 'sq-fw';
      L.prepend(FW.cv); // 压在飘字和飞起的卡牌下面
    }
    const dpr = Math.min(2, root.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(L.clientWidth * dpr));
    const h = Math.max(1, Math.round(L.clientHeight * dpr));
    if (FW.cv.width !== w || FW.cv.height !== h) {
      FW.cv.width = w;
      FW.cv.height = h;
    }
    FW.dpr = dpr;
    FW.u = Math.max(0.7, Math.min(1.5, L.clientHeight / 420)); // 场地越高，烟花炸得越开
    return FW.cv;
  }
  function fwAdd(p) {
    if (FW.parts.length < 900) FW.parts.push(Object.assign({ vx: 0, vy: 0, life: 1, size: 2, drag: 1.4, grav: 240, kind: 'spark' }, p, { max: p.life || 1 }));
  }
  // 一团向四周散开的火花（球状烟花）
  function fwBurst(x, y, n, cols, speed, o) {
    o = o || {};
    const u = FW.u;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.25;
      const v = speed * u * (0.5 + Math.random() * 0.55);
      fwAdd({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, col: cols[i % cols.length], life: (o.life || 1) * (0.7 + Math.random() * 0.5), size: (o.size || 2) * (0.8 + Math.random() * 0.5), grav: (o.grav === undefined ? 240 : o.grav) * u, drag: o.drag || 1.4 });
    }
  }
  // 螺旋路径：p 从 0 到 1；绕竖直轴转两圈，半径逐渐收拢，越往上越慢；depth 近大远小
  function riseAt(r, p) {
    const e = 1 - Math.pow(1 - p, 2.4);
    const th = r.th0 + p * Math.PI * 4;
    return { x: r.x0 + Math.sin(th) * r.R0 * (1 - e), y: r.y0 - r.H * e, depth: Math.cos(th) * (1 - e), e, th };
  }
  function fwLoop(now) {
    const cv = FW.cv;
    const dt = Math.min(0.05, Math.max(0, (now - FW.last) / 1000));
    FW.last = now;
    if (!cv || !cv.isConnected || (!FW.parts.length && !FW.rises.length)) {
      if (cv) cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
      FW.parts = [];
      FW.rises = [];
      FW.raf = 0;
      return;
    }
    FW.raf = requestAnimationFrame(fwLoop);
    const u = FW.u;
    // 上升途中的卡牌拖出一串细碎的光点
    FW.rises = FW.rises.filter((r) => {
      const p = (now - r.t0) / RISE_MS;
      if (p >= 1) return false;
      if (p > 0) {
        const q = riseAt(r, p);
        for (let i = 0; i < 2; i++) fwAdd({ x: q.x + (Math.random() - 0.5) * r.w * 0.5, y: q.y + (Math.random() - 0.2) * r.w * 0.5, vx: (Math.random() - 0.5) * 30 * u, vy: (10 + Math.random() * 40) * u, col: Math.random() < 0.6 ? r.col : '#ffffff', life: 0.35 + Math.random() * 0.35, size: 1.6, grav: 40 * u, kind: 'dust' });
      }
      return true;
    });
    const ctx = cv.getContext('2d');
    ctx.setTransform(FW.dpr, 0, 0, FW.dpr, 0, 0);
    ctx.clearRect(0, 0, cv.width / FW.dpr, cv.height / FW.dpr);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const born = [];
    FW.parts = FW.parts.filter((p) => {
      p.life -= dt;
      if (p.life <= 0) return false;
      const k = p.life / p.max; // 1 → 0
      if (p.kind === 'ring') {
        const t = 1 - k;
        ctx.globalAlpha = k * 0.85;
        ctx.strokeStyle = p.col;
        ctx.lineWidth = 0.6 + 2.6 * k;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r0 + (p.r1 - p.r0) * (1 - Math.pow(1 - t, 3)), 0, Math.PI * 2);
        ctx.stroke();
        return true;
      }
      if (p.kind === 'flash') {
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r1);
        g.addColorStop(0, p.col);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = k * k;
        ctx.fillStyle = g;
        ctx.fillRect(p.x - p.r1, p.y - p.r1, p.r1 * 2, p.r1 * 2);
        return true;
      }
      const dr = Math.exp(-p.drag * dt);
      p.vx *= dr;
      p.vy = p.vy * dr + p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'shell') {
        // 礼花弹：升到引信燃尽时在空中开花
        p.fuse -= dt;
        if (p.fuse <= 0) {
          born.push(p);
          return false;
        }
      }
      // 先画一道宽而淡的光晕，再画亮芯；拖尾长度跟速度走
      const a = p.kind === 'glitter' ? (Math.random() < 0.45 ? k : k * 0.2) : Math.min(1, k * 1.7);
      const lw = p.size * (0.45 + 0.55 * k);
      ctx.strokeStyle = p.col;
      ctx.beginPath();
      ctx.moveTo(p.x - p.vx * 0.05, p.y - p.vy * 0.05);
      ctx.lineTo(p.x, p.y);
      ctx.globalAlpha = a * 0.28;
      ctx.lineWidth = lw * 2.8;
      ctx.stroke();
      ctx.globalAlpha = a;
      ctx.lineWidth = lw;
      ctx.stroke();
      return true;
    });
    born.forEach((p) => {
      fwBurst(p.x, p.y, 30, [p.col, '#ffffff', p.col2 || p.col], 220, { life: 0.95, size: 2.3 });
      fwAdd({ kind: 'flash', x: p.x, y: p.y, life: 0.22, col: p.col, r1: 46 * u });
    });
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  function fwStart() {
    if (FW.raf) return;
    FW.last = performance.now();
    FW.raf = requestAnimationFrame(fwLoop);
  }
  // 到顶的烟花：光环 + 闪光 + 一团火花；SR / SSR 再往上打出礼花弹，SSR 还有金色碎闪
  function fireworks(x, y, rar, side) {
    if (!fwCanvas()) return;
    const u = FW.u;
    const big = rar === 'SSR' ? 2 : rar === 'SR' ? 1 : 0;
    const cols = FW_COL[rar].concat(FW_TEAM[side] || FW_TEAM.me);
    fwAdd({ kind: 'flash', x, y, life: 0.3, col: FW_COL[rar][1], r1: (60 + 18 * big) * u });
    fwAdd({ kind: 'ring', x, y, life: 0.55, col: FW_COL[rar][0], r0: 12 * u, r1: (90 + 30 * big) * u });
    fwBurst(x, y, [38, 54, 72][big], cols, [270, 310, 360][big], { life: 1.05, size: 2.7 });
    const shells = [0, 2, 4][big];
    const up = Math.max(70, Math.min(330 * u, (y - 10) * 2.6)); // 礼花弹别飞出场地上沿
    for (let i = 0; i < shells; i++) {
      const dir = (i % 2 ? 1 : -1) * (0.45 + 0.55 * Math.floor(i / 2));
      fwAdd({ kind: 'shell', x, y, vx: dir * 150 * u, vy: -up * (0.9 + Math.random() * 0.25), col: cols[(i + 1) % cols.length], col2: FW_TEAM[side] || '#ffffff', life: 3, fuse: 0.32 + i * 0.08, size: 2.4, grav: 320 * u, drag: 0.5 });
    }
    if (big === 2) for (let i = 0; i < 44; i++) fwAdd({ kind: 'glitter', x: x + (Math.random() - 0.5) * 170 * u, y: y + (Math.random() - 0.75) * 100 * u, vx: (Math.random() - 0.5) * 36 * u, vy: Math.random() * 28 * u, col: '#ffe39a', life: 1.1 + Math.random() * 0.8, size: 1.7, grav: 55 * u, drag: 1.2 });
    fwStart();
  }
  // 一张牌的亮相。key 是出牌角色（me0 / op1 …），c 是卡牌 { k }；fn 为 true 时是功能牌。
  // 返回的 Promise 在烟花炸开、该出招的时候兑现；卡牌随后化作一团光消散。没有特效或被跳过时立即兑现。
  function cardShow(key, c, o) {
    o = o || {};
    const L = fxLayer();
    const q = S.stage && S.stage.rects()[key];
    const alive = o.alive || (() => true);
    const fnCard = !!o.fn && !!(D.FUNCS && D.FUNCS[c.k]);
    if (!fxOn() || S.skip || !L || !q || !L.clientWidth || (!fnCard && !CARDS[c.k])) return Promise.resolve();
    const side = key.slice(0, 2);
    const rar = fnCard ? 'SR' : D.rarity(c.k);
    const col = fnCard ? RAR_COL.FN : RAR_COL[rar];
    const fw = L.clientWidth, fh = L.clientHeight;
    const w = Math.round(Math.max(58, Math.min(104, fw * 0.1)));
    const x0 = Math.max(w * 0.7, Math.min(fw - w * 0.7, q.chest.x));
    const y0 = q.chest.y;
    const top = Math.max((w / 0.7) * 0.56 + 6, y0 - fh * 0.4); // 卡牌升到的高度：不出场地上沿
    const r = { t0: performance.now(), x0, y0, H: Math.max(40, y0 - top), R0: w * 0.55, th0: side === 'me' ? 0.6 : -0.6, w, col };
    const face = fnCard ? `<div class="gc fn r-SR">${fnFace(c)}</div>` : `<div class="gc ${isAtk(c.k) ? 'atk' : 'def'} r-${rar}">${cardFace(c)}</div>`;
    const el = doc.createElement('div');
    el.className = 'sq-cast';
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = `left:${x0}px;top:${y0}px;--w:${w}px;--r:${col}`;
    el.innerHTML = `<div class="cs-spin"><div class="cs-front">${face}</div><div class="cs-back"><i></i></div></div>`;
    L.appendChild(el);
    const spin = el.firstElementChild;
    const kf = [];
    for (let i = 0; i <= 20; i++) {
      const p = i / 20;
      const z = riseAt(r, p);
      const sc = (0.34 + 0.66 * z.e) * (1 + 0.16 * z.depth);
      kf.push({ offset: p, opacity: Math.min(1, p * 6), transform: `translate(-50%,-50%) translate(${(z.x - x0).toFixed(1)}px,${(z.y - y0).toFixed(1)}px) rotate(${(Math.sin(z.th) * 16 * (1 - z.e)).toFixed(1)}deg) scale(${sc.toFixed(3)})` });
    }
    const at = `translate(-50%,-50%) translate(0px,${(-r.H).toFixed(1)}px)`; // 顶点
    el.animate(kf, { duration: RISE_MS, easing: 'linear', fill: 'forwards' });
    spin.animate([{ transform: 'rotateY(1080deg)' }, { transform: 'rotateY(0deg)' }], { duration: RISE_MS, easing: 'cubic-bezier(.25,.6,.35,1)', fill: 'forwards' });
    if (fwCanvas()) {
      FW.rises.push(r);
      fwStart();
    }
    A.SFX.rise();
    // 卡牌升到场地上部时，顶部的战况说明先淡下去，免得挡住卡牌；出招时恢复
    S.casting = (S.casting || 0) + 1;
    if (S.field.parentNode) S.field.parentNode.classList.add('casting');
    const uncap = () => {
      if (r.capDone) return;
      r.capDone = true;
      S.casting = Math.max(0, S.casting - 1);
      const arena = S.field && S.field.parentNode;
      if (!S.casting && arena) arena.classList.remove('casting');
    };
    const gone = () => {
      const k = FW.rises.indexOf(r);
      if (k >= 0) FW.rises.splice(k, 1);
      uncap();
      el.remove();
    };
    return new Promise((resolve) => {
      setTimeout(() => {
        if (!el.isConnected || S.skip || !alive()) {
          gone();
          return resolve();
        }
        // 到顶：卡牌一亮，烟花炸开
        el.animate([{ transform: at + ' scale(1)' }, { transform: at + ' scale(1.14)', offset: 0.35 }, { transform: at + ' scale(1)' }], { duration: HOLD_MS + 80, easing: 'ease-out' });
        fireworks(x0, y0 - r.H, rar, side);
        A.SFX.firework(rar);
        setTimeout(() => {
          resolve();
          uncap();
          if (!el.isConnected) return gone();
          // 出招：卡牌化作一团光消散
          el.animate([{ opacity: 1, transform: at + ' scale(1)', filter: `drop-shadow(0 0 10px ${col}) brightness(1)` }, { opacity: 0, transform: at + ' scale(1.35)', filter: `drop-shadow(0 0 18px ${col}) brightness(2.4)` }], { duration: 360, easing: 'ease-in', fill: 'forwards' }).onfinish = gone;
        }, S.skip ? 0 : HOLD_MS);
      }, RISE_MS);
    });
  }
  async function playSettle(v, ending) {
    const id = ++S.playId;
    S.playing = true;
    S.skip = false;
    const live = () => S.playId === id && !S.skip && A.C.view === v && S.field && S.field.isConnected;
    const r = v.result;
    const gl = S.stage.mode() === 'webgl';
    const rect = (k) => S.stage.rects()[k];
    if (S.rvClose) S.rvClose(); // 攻击揭晓还开着（防御阶段很快结束）：结算开演时收起，不和演出叠在一起
    S.rvClose = null;
    const fns = (((v.history || []).find((h) => h.r === r.round) || {}).fn || []).filter((f) => D.FUNCS && D.FUNCS[f.k]);
    if (fns.length && live()) {
      const foe = isLocal() ? '陪练' : '对手';
      caption(`功能牌 · ${fns.map((f) => `${f.from === 'me' ? '本队' : foe} ${SEAT[f.seat]}「${esc(D.FUNCS[f.k].name)}」`).join('、')}`, fns.every((f) => f.from === 'op') ? 'op' : '');
      A.SFX.blip();
      renderGame();
      // 对手的功能牌这时才公开：先亮相（螺旋升空 + 烟花）再施放；本队的在使用时已经亮过相
      await Promise.all(fns.filter((f) => f.from === 'op').map((f, i) => wait(i * 140).then(() => cardShow(f.from + f.seat, f, { fn: true, alive: live }))));
      if (live()) fns.forEach((f) => S.stage.spell && S.stage.spell(f.from + f.seat, f.k, fnTarget(f, f.from)));
      await wait(1400);
    }
    const latSeen = new Set();
    const cardSeen = new Set(); // 已经亮过相的攻击牌（横向移动打两路，只亮一次）
    // ① 防御部署揭晓：Web 应用防火墙在服务器前立起一道墙
    const walls = ['me', 'op'].filter((side) => r.deployed[side].some((d) => d.wall));
    if (walls.length && live()) {
      walls.forEach((side) => {
        S.wallShown[sideIdx(side)] = wallState(v[side].walls, v.round);
        popAt(rect('srv:' + side), '防火墙升起<small>护住两路 · 本轮和下一轮</small>', 'wall', -46);
      });
      A.SFX.wall();
      renderGame();
      await wait(1500);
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
      caption(evLine(e, false), e.from.side);
      renderGame();
      // 出牌亮相：攻击牌从出牌的角色身上螺旋升空、到顶放烟花，随后才出招
      if (!cardSeen.has(fk + ':' + e.card.k)) {
        cardSeen.add(fk + ':' + e.card.k);
        await cardShow(fk, e.card, { alive: live });
        if (!live()) break;
      }
      S.stage.set(fk, { glow: 1 });
      A.SFX.launch();
      const wall = !!(e.def && e.def.wall);
      const guard = e.kind === 'block' || e.kind === 'active';
      const lanefx = guard ? 'block' : e.kind === 'off' ? 'off' : e.kind === 'mitigate' && !wall ? 'part' : '';
      const stop = guard || e.kind === 'off' ? 'lane' : wall ? 'wall' : e.lost > 0 ? 'server' : 'lane';
      if (!gl) await wait(380);
      const move = e.style === 'lateral' ? (latSeen.has(fk) ? 'atk' : 'sweep') : e.style === 'covert' ? 'sneak' : CARDS[e.card.k].power >= 3 ? 'cast' : 'atk';
      if (e.style === 'lateral') latSeen.add(fk);
      await S.stage.shot({ from: fk, lane: tk, side: ds, stop, lanefx, col: SHOT[e.from.side], power: CARDS[e.card.k].power, lost: e.lost, move, trap: !!e.trap });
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
      if (e.trap) popAt(qL, '蜜罐<small>伤害 −1</small>', 'wall', -34);
      if (e.lost > 0 && S.srvShown) {
        S.srvShown[di] = Math.max(0, S.srvShown[di] - e.lost);
        S.lostShown[ds] = e.lost;
        popAt(qS, `−${e.lost}<small>${e.kind === 'mitigate' ? (e.stealth ? '潜入 · 全额' : wall ? '防火墙后' : '缓解后') : '命中服务器'}${e.focus ? ` · 集火 +${e.focus}` : ''}${e.boost ? ` · 提权 +${e.boost}` : ''}</small>`, 'hit', 10);
        A.SFX.hit();
      }
      if (e.linger && S.stShown) {
        const lg = CARDS[e.card.k].linger;
        S.stShown[di] = S.stShown[di].concat([{ id: 'n' + i, k: e.card.k, name: e.linger, dmg: lg.dmg, left: lg.rounds, fresh: true }]);
        popAt(qS, `留下「${esc(e.linger)}」<small>之后 ${lg.rounds} 轮每轮 −${lg.dmg}</small>`, 'lg', -48);
        A.SFX.pulse();
      }
      caption(evLine(e, true), e.from.side);
      renderGame();
      if (e.down) {
        await wait(420);
        popAt(qS, '服务器宕机', 'ko', -80);
        A.SFX.down();
      }
      await wait(e.down ? 1500 : 1250);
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
        popAt(q, `清除「${esc(t.name)}」<small>${esc(cureName(t.cure))}</small>`, 'cure', -40);
        A.SFX.cure();
      } else {
        S.stage.pulse(t.side, 'tick', t.k);
        S.srvShown[di] = Math.max(0, S.srvShown[di] - t.lost);
        S.lostShown[t.side] = t.lost;
        if (at >= 0) S.stShown[di] = t.left > 0 ? list.map((z, j) => (j === at ? Object.assign({}, z, { left: t.left }) : z)) : list.filter((_, j) => j !== at);
        popAt(q, `−${t.lost}<small>「${esc(t.name)}」发作${t.left ? ` · 还剩 ${t.left} 轮` : ' · 结束'}</small>`, 'hit', 10);
        A.SFX.pulse();
      }
      caption(`${t.side === 'me' ? '本队' : isLocal() ? '陪练' : '对手'}服务器上的「${esc(t.name)}」<b>${t.cure ? `被「${esc(cureName(t.cure))}」清除` : `发作 · 服务器 −${t.lost}${t.left ? ` · 还剩 ${t.left} 轮` : ' · 结束'}`}</b>`, t.cure ? (t.side === 'me' ? 'me' : 'op') : t.side === 'me' ? 'op' : 'me');
      renderGame();
      if (t.down) {
        await wait(420);
        popAt(q, '服务器宕机', 'ko', -80);
        A.SFX.down();
      }
      await wait(t.down ? 1500 : 1200);
      delete S.lostShown[t.side];
    }
    if (live()) await wait(1000);
    captionOff();
    if (S.playId !== id) return; // 已有新阶段接管界面
    S.playing = false;
    S.beams = [];
    resetShown();
    S.scoreHold = null;
    if (A.C.mode === 'game' && A.C.view && A.C.view.fmt === 'duo') {
      renderGame();
      if (ending && A.C.view.id === v.id && A.C.view.phase === 'end') endFx(v);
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
    root.ArenaVoice?.speak(v, A.SFX, voiceSeat(), 'victory', 250);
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
    if (S.stage && S.stage.cheer && (f.win === 'me' || f.win === 'op')) {
      S.stage.cheer(f.win); // 获胜一方的角色跳两下
      S.stage.cheer(f.win === 'me' ? 'op' : 'me', 'lose'); // 落败一方垂下身形
    }
    el.animate([{ opacity: 0, transform: 'translateY(-50%) scaleY(.2)' }, { opacity: 1, transform: 'translateY(-50%) scaleY(1)', offset: 0.12 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], { duration: 2800, easing: 'ease-out' }).onfinish = () => el.remove();
  }
  // 攻击揭晓：对手一行、本队一行，在场地中央停留约 5 秒，点一下关闭；之后随时可在「出牌记录」里再看
  function revealFx(v) {
    const L = fxLayer();
    if (!fxOn() || !L || !v.reveal || !v.reveal.atk.length) return;
    const prev = L.querySelector('.sq-reveal');
    if (prev) prev.remove();
    const foe = isLocal() ? '陪练' : '对手';
    const where = (x) => `${SEAT[x.seat]} → <span class="nw">${x.from === 'me' ? foe : '本队'}${x.both ? '两路' : ` ${SEAT[x.to]} 路`}</span>${STYLE_TAG[x.style] ? ` <span class="nw">· ${STYLE_TAG[x.style]}</span>` : ''}`;
    const groups = ['me', 'op'] // 与场地一致：本队在左、对手在右
      .map((side) => {
        const list = mergeLateral(v.reveal.atk.filter((x) => x.from === side));
        if (!list.length) return '';
        const items = list.map((x, i) => `<div class="it ${side}" style="--i:${i}">${known(x) ? cardHtml({ k: x.k, id: '' }, { mini: true, disabled: true }) : unknownCard(true)}<small>${where(x)}</small></div>`).join('');
        return `<div class="rv-grp ${side}"><span class="rv-h">${side === 'me' ? '本队出手' : foe + '出手'}</span><div class="rv-row">${items}</div></div>`;
      })
      .join('');
    const el = doc.createElement('div');
    el.className = 'sq-reveal';
    el.innerHTML = `<b class="ttl">第 ${v.round} 轮 · 攻击揭晓</b><div class="rv-groups">${groups}</div><small class="rv-tip">点一下关闭 · 「出牌记录」里随时可看</small>`;
    L.appendChild(el);
    A.SFX.deal();
    doc.body.classList.add('sq-rv');
    const done = () => {
      el.remove();
      if (!fxLayer() || !fxLayer().querySelector('.sq-reveal')) doc.body.classList.remove('sq-rv');
    };
    const anim = el.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.9)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.06 }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.92 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.03)' }], { duration: 5200, easing: 'ease-out' });
    anim.onfinish = done;
    const close = () => {
      anim.cancel();
      done();
    };
    el.addEventListener('click', close);
    S.rvClose = close;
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
    // 背景：联机按房间号挑（双方和大屏一致），人机练习每局随机换一片天
    const sk = A.C.src === 'local' ? 'L' + S.localGame : (A.C.room && A.C.room.id) || '';
    if (sk !== S.sceneKey) {
      S.sceneKey = sk;
      S.stage.setScene(ST.sceneFor(A.C.src === 'local' ? '' : sk));
    }
    S.stage.setCast(list);
    S.stage.setField(fieldState(v));
  }
  function badgesOf(v, side, ch) {
    let h = '';
    if (!S.shieldShown || S.shieldShown.has(side + ch.seat)) ch.active.forEach((z) => (h += `<span class="sh">持续 · ${esc(nameOf(z.k))}</span>`));
    if (D.skillOf(ch) === 'off' && ch.off) h += `<span class="${side === 'me' ? 'sh' : 'warn'}">断网 ×1</span>`;
    if (side === 'me') {
      if (ch.boost && (v.phase === 'attack' || v.phase === 'defense')) h += '<span class="fx">权限提升 +1</span>';
      if ((v.me.traps || []).some((t) => t.lane === ch.seat)) h += '<span class="fx">蜜罐守路</span>';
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
      if (v.phase === 'attack' && noFocus(v) === ch.seat) h += '<span class="warn" title="上一轮你们集火过这名对手">本轮不能集火</span>';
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
        let lat = false;
        if (ch.lock && ch.lock.id) {
          id = ch.lock.id;
          t = ch.lock.target;
          lat = ch.lock.style === 'lateral';
          cls = 'me';
        } else if (canAct(ch.seat) && p.id && (p.target >= 0 || atkStyle(p) === 'lateral')) {
          id = p.id;
          t = p.target;
          lat = atkStyle(p) === 'lateral';
        } else if (ch.aim && ch.aim.id && ch.aim.target >= 0) {
          id = ch.aim.id;
          t = ch.aim.target;
        }
        const card = byId(ch.atk, id);
        if (card && lat) v.op.chars.filter((o) => o.alive).forEach((o, i) => out.push({ from: 'me' + ch.seat, to: 'op' + o.seat, cls, label: i ? '' : nameOf(card.k) + ' · 两路' }));
        else if (card && t >= 0) out.push({ from: 'me' + ch.seat, to: 'op' + t, cls, label: nameOf(card.k) });
      });
    } else if ((v.phase === 'defense' || v.phase === 'result') && v.reveal) {
      v.reveal.atk.forEach((x) => out.push({ from: x.from + x.seat, to: (x.from === 'me' ? 'op' : 'me') + x.to, cls: x.from + (v.phase === 'result' ? ' aim' : ''), label: '' }));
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
      if (b.label) {
        // 牌名放在靠近目标的一端（曲线 70% 处），对向的两条光束不会叠在中点；打同一目标的按顺序错开
        const t = 0.7;
        const u = 1 - t;
        const lx = u * u * x1 + 2 * u * t * mx + t * t * x2;
        const ly = u * u * y1 + 2 * u * t * my + t * t * y2 - 9 - (n - 1) * 15;
        h += `<text class="sq-blabel ${red ? 'op' : 'me'}" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle">${esc(b.label)}</text>`;
      }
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
    const H = S.stage.h;
    const tags = [];
    S.field.querySelectorAll('.sq-tag[data-k],.sq-stag[data-k]').forEach((el) => {
      const q = r[el.dataset.k];
      if (!q) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const half = w / 2 + 4;
      const srv = el.classList.contains('sq-stag');
      // 名牌的定位点在底边中央。角色名牌跟着头顶走，不出界、不压住顶部的操作提示；
      // 服务器名牌固定在场地底部外侧（各自机柜下方的地面）：外侧角色站得离机柜近，放在头顶会和角色名牌叠在一起
      const x = srv ? (el.classList.contains('op') ? W - half - 4 : half + 4) : Math.max(half, Math.min(W - half, q.head.x));
      tags.push({ el, w, h, srv, x, y: srv ? H - 8 : Math.max(q.head.y - 2, 40 + h) });
    });
    // 角色名牌之间重叠时（两人站得太近），靠后的一个往上让开
    const hit = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 4 && a.y - a.h < b.y + 3 && b.y - b.h < a.y + 3;
    tags
      .filter((t) => !t.srv)
      .forEach((t, i, list) => {
        const o = list.slice(0, i).find((c) => hit(t, c));
        if (o) t.y = Math.max(40 + t.h, o.y - o.h - 4);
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
        return `<button class="gx-pick r-${r} ${isAtk(c.k) ? 'atk' : 'def'}" data-sq="offer:${c.id}" data-id="${c.id}" style="--i:${i}" aria-label="${esc(label)}"><span class="gx-beam"></span><span class="gx-flip"><span class="gx-back"><i></i></span><span class="gx-front">${cardFace(c, { hint: isAtk(c.k) ? v.hint : defHint(v) })}</span></span>${fit ? '' : '<span class="gx-full">手牌已满</span>'}</button>`;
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
          }, 880 + i * 420) // 卡面在翻到 90° 时亮出（squad.css 的 gxFlip 45% 处）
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
    const inner = `${face(ch.cid)}<span><b>${esc(R(ch.cid).name)}</b><span class="sq-meta"><span>${SEAT[ch.seat]} 路 · ${esc(R(ch.cid).skill.name)}</span>${st}</span>${cpHtml(ch)}</span>`;
    const cls = `sq-unit ${side} ${side === 'me' && ch.seat === S.seat && v.phase !== 'end' ? 'cur' : ''}`;
    return side === 'me' ? `<button class="${cls}" data-sq="seat:${ch.seat}" aria-label="切换到队员 ${SEAT[ch.seat]}">${inner}</button>` : `<div class="${cls}">${inner}</div>`;
  }
  function hudHtml(v) {
    const C = A.C;
    const side = (who) => {
      const t = v[who];
      const k = sideIdx(who);
      const total = S.scoreHold ? S.scoreHold[k] : v.phase === 'end' && v.final ? v.final.total[k] : t.score;
      const label = A.C.room?.invited ? (who === 'me' ? '本队' : '对手') : who === 'me' ? '蓝方 · 本队' : isLocal() ? '红方 · 陪练' : '红方 · 对手';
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
    return `<header class="sq-hud">${side('me')}<div class="sq-center"><div class="sq-round">${C.room?.byePractice ? '轮空练习 · 不计分 · 下一轮自动结束 · ' : C.room?.cup ? esc(C.room.cup.label) + ' · ' + esc(C.room.id) + ' · ' : C.room && C.room.ko ? esc(C.room.ko) + ' · ' : ''}ROUND ${Math.min(v.round, v.rounds)} / ${v.rounds}</div><button class="sq-logbtn" data-sq="log" aria-haspopup="dialog">出牌记录</button><div class="sq-phase">${esc(D.PHASE_NAMES[v.phase] || '')}</div>${clock}<div class="dots">${dots.join('')}</div></div>${side('op')}</header>`;
  }
  function noticeHtml() {
    const C = A.C;
    const r = C.room || {};
    if (isLocal()) return '';
    if (C.net.status === 'replaced') return '<div class="notice alert">此账号已在另一页面登录。如需在此继续，请刷新本页。</div>';
    if (C.net.status !== 'online') return '<div class="notice alert">与服务器的连接中断，正在自动重连；重连后恢复同一状态和剩余时间。</div>';
    if (r.cup && r.status === 'paused') return `<div class="notice gold">${esc(r.id)} · ${r.pausedBy === 'referee' ? '重连已超时，等待主持人处理。' : ['admin','cup'].includes(r.pausedBy) ? '主持人已暂停比赛。' : '上场席位未齐，等待重连或由观战员顶替。'}</div>`;
    if (r.solo && r.status === 'paused' && r.pausedBy !== 'admin') return '<div class="notice gold">有玩家断线，等待原账号重连。超时后本场结束，不计分。</div>';
    if (r.solo && r.status === 'aborted') return `<div class="notice alert">${esc(r.reason || '本场已结束')} <button class="btn small" data-act="leave">返回大厅</button></div>`;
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
    if (S.playing && S.cap) return `<div class="sq-callout"><span class="cap ${S.cap.side}">${S.cap.html}<small>点场地或「跳过演出」可跳过</small></span></div>`;
    const who = ch ? `${canAct(S.seat) ? '操作' : '查看'} · 队员 ${SEAT[S.seat]} ${R(ch.cid).name}` : '';
    if (isWatch() && !S.playing) tip = '观战中 · ' + tip;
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
        const owner = isLocal() ? '本机操控' : A.C.room?.fmt === 'classic' ? (S.you === 0 ? '本设备' : '另一台设备') : S.you === i ? '本设备' : S.seats[i] ? seatName(i) || '队友设备' : '空位 · 本设备代操作';
        const st = seatStatus(v, ch);
        return `<button class="sq-seat ${on ? 'on' : ''} ${ch.alive ? '' : 'dead'}" role="tab" aria-selected="${on}" data-sq="seat:${i}">${face(ch.cid)}<span><small>队员 ${SEAT[i]} · ${owner}</small><b>${esc(R(ch.cid).name)}</b><span class="st ${st[1]}">${esc(st[0])}</span>${cpHtml(ch, 'tab')}</span></button>`;
      })
      .join('')}</div>`;
  }
  function focusNote(v, seat, target) {
    if (target < 0) return '';
    const mate = v.me.chars[1 - seat];
    if (!mate || !mate.alive) return '';
    const t = mate.lock && mate.lock.id ? mate.lock.target : mate.aim && mate.aim.id ? mate.aim.target : canAct(mate.seat) ? S.pick[mate.seat].target : -1;
    if (t !== target || !(mate.lock && mate.lock.id) && !(mate.aim && mate.aim.id) && !S.pick[mate.seat].id) return '';
    if (target === noFocus(v)) return ' · <span class="nf">上一轮已集火这名对手：本轮两人不能再同打，换一路或只留一人打他</span>';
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
    const hand = (arr, label, hint) => `<div class="sq-hand"><small>${label} ${arr.length}/${D.HAND_MAX}</small><div class="cards mini">${arr.map((c) => cardHtml(c, { mini: true, hint, fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"` })).join('') || '<span class="empty">空</span>'}</div></div>`;
    const c = byId(ch.offer, p.id);
    const summary = c ? `收下 <b>${esc(nameOf(c.k))}</b>（${D.rarity(c.k)} · ${isAtk(c.k) ? '攻击' : '防御'}）` : '在场地上翻开的 3 张候选里点一张';
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 抽卡三选一</b><span>哪类手牌空了先保底补 1 张 · 每类手牌最多 ${D.HAND_MAX} 张</span></div><div class="sq-hands">${hand(ch.atk, '攻击手牌', v.hint)}${hand(ch.def, '防御手牌', defHint(v))}</div><div class="sq-actbar">${mclock()}<span class="sq-pick">${summary}</span>${btn('收下这张', 'take', true, !c || !fitsHand(ch, c))}</div>`;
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
    // 算力不够的牌置灰、点不了；上一轮刚集火过的那名对手，队友已锁定打他时本轮你不能再打
    const short = (k) => hasCp(ch) && costOf(k) > ch.cp;
    const cards = ch.atk.map((c) => cardHtml(c, { sel: p.id === c.id, hint: v.hint, fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"`, disabled: short(c.k), short: short(c.k), badge: short(c.k) ? ['bad', `算力不足 · 要 ${costOf(c.k)} 点`] : badge(c.k) })).join('');
    const mate = v.me.chars[1 - ch.seat];
    const ban = noFocus(v);
    const mateLock = (t) => !!(mate && mate.alive && mate.lock && mate.lock.id && mate.lock.target === t && mate.lock.style !== 'lateral');
    const mateMay = (t) => !!(mate && mate.alive && !mateLock(t) && ((mate.aim && mate.aim.id && mate.aim.target === t) || (canAct(mate.seat) && S.pick[mate.seat] && S.pick[mate.seat].id && S.pick[mate.seat].target === t)));
    const nfNote = (t) => (t !== ban ? '' : mateLock(t) ? '上一轮已集火：队友已锁定这一路，本轮你不能再打' : mateMay(t) ? '上一轮已集火：本轮两人只能有一人打这一路' : '上一轮已集火：本轮两人不能再同打这一路');
    const tg = v.op.chars
      .map((o) => `<button class="sq-tgt ${p.target === o.seat ? 'on' : ''} ${o.seat === ban ? 'nf' : ''}" data-sq="tgt:${o.seat}" ${o.seat === ban && mateLock(o.seat) ? 'disabled' : ''}>${face(o.cid)}<span><b>突破口 · 对手 ${SEAT[o.seat]} 路 · ${esc(R(o.cid).name)}</b><small>${o.active.length ? `持续防御：${esc(o.active.map((z) => nameOf(z.k)).join('、'))}` : '从这一路打向对方服务器'}${esc(intelLine(v, o.seat))}</small>${nfNote(o.seat) ? `<em class="nf">${nfNote(o.seat)}</em>` : ''}</span></button>`)
      .join('');
    const card = byId(ch.atk, p.id);
    const d = card ? CARDS[card.k] : null;
    let st = atkStyle(p);
    if (card && hasCp(ch) && costOf(card.k, st) > ch.cp) st = 'direct';
    const lateral = st === 'lateral';
    const cost = card ? costOf(card.k, st) : 0;
    const styleBar = card && HAS_STYLES
      ? `<div class="sq-style" role="radiogroup" aria-label="攻击方式">${ATK_KEYS.map((key) => D.STYLES[key])
          .map((y) => {
            const no = hasCp(ch) && costOf(card.k, y.key) > ch.cp;
            return `<button role="radio" aria-checked="${st === y.key}" class="${st === y.key ? 'on' : ''}" data-sq="style:${y.key}" ${no ? 'disabled' : ''} title="${esc(y.desc || '')}"><b>${esc(y.name)}</b><small>${y.extra ? `+${y.extra} 算力` : '不加算力'}${no ? ' · 不够' : ''}</small></button>`;
          })
          .join('')}</div>`
      : '';
    const aimTxt = lateral ? `<b>同时打对手两路</b>（每路伤害 ${Math.max(1, d.power - 1)}，不参与集火）` : lane ? `从<b>对手 ${SEAT[lane.seat]} 路 · ${esc(R(lane.cid).name)}</b>突破` : '请选择突破口';
    const summary = card ? `<b>${esc(nameOf(card.k))}</b>（${st !== 'direct' ? esc(styleName(st)) + ' · ' : ''}伤害 ${d.power}${ch.boost ? ' · 权限提升 +1' : ''}${hasCp(ch) ? ` · 消耗 ${cost} 点算力，剩 ${Math.max(0, ch.cp - cost)} 点` : ''}${d.linger ? ` · 命中后留下「${esc(d.linger.name)}」` : ''}）→ ${aimTxt}${lateral ? '' : focusNote(v, ch.seat, p.target)}` : '先选一张攻击牌，再选从哪一路突破';
    const notes = [];
    if (hasCp(ch)) notes.push(`算力 ${ch.cp}/${cpMax()}：攻击牌消耗的算力等于它的伤害${HAS_STYLES ? '，隐蔽渗透、横向移动另加 1 点' : ''}，每轮开始补 ${D.CP_GAIN || 2} 点`);
    if (ban >= 0 && v.op.chars[ban]) notes.push(`上一轮你们集火了对手 ${SEAT[ban]} 路：本轮两人不能再一起打他，只打一人可以`);
    if (D.skillOf(ch) === 'stealth') notes.push('潜入：只有对口的完全防御才挡得住你的攻击');
    if (wallOf(v, 'op')) notes.push('对方服务器前立着防火墙：部分攻击会被缓解');
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 选择攻击</b><span>伤害打在对方服务器上 · 两人从同一路突破为集火</span></div><div class="sq-play"><div class="cards ${dealCls(v, ch.seat)}">${cards || '<span class="empty">没有攻击牌</span>'}</div><div class="sq-side2">${styleBar}${lateral ? '<p class="sq-latnote">横向移动：对手两路都打，不用选突破口</p>' : `<div class="sq-tgts" role="group" aria-label="突破口">${tg}</div>`}${fnStrip(v, ch)}<div class="sq-actbar">${mclock()}${notes.map((n) => `<span class="sq-pick">${esc(n)}</span>`).join('')}<span class="sq-pick">${summary}</span>${btn('本轮不攻击', 'pass')}${btn('确认出牌', 'lock', true, !(card && (lateral || (lane && lane.alive))))}</div></div></div>`;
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
      if (!defHint(v)) return null;
      const hits = inc.filter((x) => CARDS[k].stand || x.to === p.target);
      const seen = hits.filter(known);
      const e = seen.length ? Math.max(...seen.map((x) => E.eff(k, x.k))) : 0;
      if (e === 2) return ['full', '完全防御'];
      if (e === 1) return ['part', CARDS[k].stand ? '防火墙缓解' : '部分缓解'];
      if (cures(k)) return ['full', '清除持续效果'];
      if (hits.length && !seen.length) return ['unk', '来袭未知'];
      return hits.length ? ['none', '不对口'] : null;
    };
    let cards = ch.def.map((c) => cardHtml(c, { sel: p.id === c.id, hint: defHint(v), fresh: S.fresh.has(c.id), attr: `data-sq="card:${c.id}"`, badge: badge(c.k) })).join('');
    if (D.skillOf(ch) === 'off' && ch.off && inc.length) cards += offCardHtml(p.id === 'off');
    const tg = inc.length
      ? v.me.chars
          .map((m) => {
            const hits = inc.filter((x) => x.to === m.seat);
            return `<button class="sq-tgt me ${p.target === m.seat ? 'on' : ''}" data-sq="prot:${m.seat}" ${m.alive ? '' : 'disabled'}>${face(m.cid)}<span><b>守住 ${SEAT[m.seat]} 路 · ${esc(R(m.cid).name)}${m.seat === ch.seat ? '（自己）' : ''}</b><small>${hits.length ? '来袭：' + esc(hits.map((x) => (known(x) ? `${nameOf(x.k)}（${CARDS[x.k].power}）` : '未知攻击（隐蔽渗透）')).join('、')) : '这一路没有来袭'}</small></span></button>`;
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
    if (v.me.seeAll) notes.push(`威胁情报已生效：本轮看得到对方隐蔽渗透的牌${defHint(v) ? '，防御牌也标出克制关系' : ''}`);
    (v.me.traps || []).forEach((t) => notes.push(`蜜罐守在 ${SEAT[t.lane]} 路：打进这一路的第一次攻击伤害 −1`));
    let summary = inc.length ? '先选一张防御牌，再选要守住哪一路' : '选一张对口的防御牌，清除服务器上的持续效果';
    if (p.id) {
      const name = p.id === 'off' ? '紧急断网' : nameOf((sel || {}).k || '');
      const t = v.me.chars[p.target];
      const ks = [...new Set(onT.filter(known).map((x) => x.k))];
      const eff = sel && defHint(v) && ks.length ? `（${ks.map((k) => `对${nameOf(k)}：${['不对口', '部分缓解', '完全防御'][E.eff(sel.k, k)]}`).join('；')}）` : '';
      summary = `部署 <b>${esc(name)}</b> → ${wallSel ? '<b>服务器前 · 两路</b>' : !inc.length ? '<b>本队服务器</b>' : t ? `<b>${SEAT[t.seat]} 路 · ${esc(R(t.cid).name)}</b>` : '请选择要守住哪一路'}${esc(eff)}`;
    }
    const can = !!p.id && !!v.me.chars[p.target] && v.me.chars[p.target].alive;
    return `<div class="sq-ask"><b>${esc(R(ch.cid).name)} · 部署防御</b><span>${defHint(v) ? '卡面角标：这张牌对这一路来袭攻击的效果' : '本场不提示防御牌的克制关系，全靠攻防知识判断'}</span></div><div class="sq-play"><div class="cards ${dealCls(v, ch.seat)}">${cards || '<span class="empty">没有防御牌</span>'}</div><div class="sq-side2">${tg ? `<div class="sq-tgts" role="group" aria-label="守住哪一路">${tg}</div>` : ''}${fnStrip(v, ch)}<div class="sq-actbar">${mclock()}${notes.map((n) => `<span class="sq-pick">${esc(n)}</span>`).join('')}<span class="sq-pick">${summary}</span>${btn('不部署', 'pass')}${btn('部署防御', 'lock', true, !can)}</div></div></div>`;
  }
  function evHtml(v, e) {
    const from = v[e.from.side].chars[e.from.seat];
    const to = v[e.to.side].chars[e.to.seat];
    const mine = e.from.side === 'me';
    const tag = (side, seat) => `${side === 'me' ? '队员' : isLocal() ? '陪练' : '对手'} ${SEAT[seat]}`;
    const my = mine ? e.lost : -e.lost + (e.kind === 'block' || e.kind === 'active' ? 1 : 0);
    const ds = [e.desc];
    if (STYLE_TAG[e.style]) ds.push(styleName(e.style));
    if (e.boost) ds.push(`权限提升 +${e.boost}`);
    if (e.trap) ds.push('蜜罐诱捕 −1');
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
    const ds = t.cure ? `被「${esc(cureName(t.cure))}」清除` : `发作 · 服务器 −${t.lost}${t.left ? ` · 还剩 ${t.left} 轮` : ' · 已结束'}${t.down ? ' · 服务器宕机' : ''}`;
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
    const event = !isLocal() && A.C.room?.cup;
    const note = event ? event.label + ' · ' + (event.ko ? (f.win === 'tie' ? '平局，等待主持人安排重赛' : event.label === '半决赛' && f.win === 'op' ? '请留在大厅参加季军赛' : '返回大厅查看赛程') : '小组积分 +' + (f.win === 'me' ? 3 : f.win === 'op' ? 0 : 1)) : isLocal() ? '人机练习 · 不计成绩' : A.C.room && A.C.room.ko ? `淘汰赛 · ${A.C.room.ko} · 胜者晋级，不计入积分榜` : v.mode === 'formal' ? `正式比赛 · 胜方 +3 已计入排行` : A.C.room?.invited ? '好友房 · 不计成绩' : S.solo ? '随机匹配 · 不计成绩' : '试玩 · 不计成绩';
    const acts = isLocal() ? `${btn('再来一局', 'again', true)}<button class="btn" data-act="home">返回首页</button>` : '<button class="btn primary" data-act="leave">返回大厅</button>';
    return `<div class="sq-final ${cls}"><h2>${title}</h2><p class="sub" style="margin:0">${esc(f.win === 'tie' ? by : `判定：${by}`)} · ${esc(note)}</p><div class="stats"><div><b>${(event ? f.base : f.total).map(n=>sign(n)).join(' : ')}</b><span>${event ? '战斗基础分' : '总积分（含胜场奖励 ' + (f.bonus[0] || f.bonus[1] ? '+3' : '0') + '）'}</span></div><div><b>${f.hp[0]} : ${f.hp[1]}</b><span>服务器剩余血量</span></div><div><b>${f.dmg[0]} : ${f.dmg[1]}</b><span>造成伤害</span></div><div><b>${f.defOk[0]} : ${f.defOk[1]}</b><span>成功防御</span></div><div><b>${f.cured[0]} : ${f.cured[1]}</b><span>清除持续效果</span></div></div><div class="actions" style="justify-content:center">${acts}</div></div>`;
  }
  function dockHtml(v) {
    if (isWatch()) return watchDock(v);
    const ch = v.me.chars[S.seat];
    const last = !isLocal() && S.notes.length ? S.notes[S.notes.length - 1] : null;
    const strip = (last ? `<button class="sq-wstrip" data-sq="lognote"><small>观战记录 · ${S.notes.length} 条</small><span>${esc(last.text)}</span><b>查看</b></button>` : '') + seatClaim(v);
    let body;
    if (v.phase === 'end' && v.final && !S.playing) body = finalBody(v);
    else if (v.phase === 'result' || v.phase === 'end') body = resultBody(v);
    else if (!ch) body = '';
    else if (!canAct(ch.seat)) {
      const hand = v.phase === 'attack' ? ch.atk : v.phase === 'defense' ? ch.def : ch.atk.concat(ch.def);
      body = `<div class="sq-wait">这名队员由<b>队友的设备</b>操作。队友的${v.phase === 'draw' ? '候选牌（场地上）和' : ''}手牌对你可见，方便商量：</div><div class="cards" style="margin-top:10px">${hand.map((c) => cardHtml(c, { disabled: true, hint: isAtk(c.k) ? v.hint : defHint(v) })).join('') || '<span class="empty">没有可用的牌</span>'}</div>`;
    } else if (ch.lock || S.pending[v.seq + ':' + ch.seat]) body = `<div class="sq-wait">✓ <b>${esc(R(ch.cid).name)}</b> ${esc(seatStatus(v, ch)[0])}。等待其他队员…</div>`;
    else if (v.phase === 'draw') body = drawBody(v, ch);
    else if (v.phase === 'attack') body = attackBody(v, ch);
    else body = defenseBody(v, ch);
    return `<section class="sq-dock panel">${strip}${v.phase === 'end' ? '' : seatTabs(v)}${body}</section>`;
  }

  // 手机上状态栏不吸顶：把倒计时同步到吸底的出牌栏（宽屏隐藏）
  const mclock = () => (A.C.src === 'net' ? '<span class="sq-mclock" aria-hidden="true"></span>' : '');
  function mirrorClock() {
    if (doc.body.classList.contains('sq-watching') && !A.app.querySelector('.sq-game.watch')) doc.body.classList.remove('sq-watching');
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
    if (k && k.startsWith('fn:')) {
      const f = D.FUNCS && D.FUNCS[k.slice(3)];
      if (f) return explain(`<b>${esc(f.name)}</b><span>${esc(f.id)} · 功能牌 · ${esc(f.en || '')}</span>`, `${esc(f.desc)}<br><span class="k">怎么用：</span>${f.phase === 'attack' ? '攻击阶段' : '防御阶段'}、锁定出牌之前使用，花 ${f.cost} 点算力，立即生效；一轮可以出多张。`, (f.src || []).map((x) => x.name));
    }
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
      body = esc(d.desc) + (defHint(v) ? `<br><span class="k">完全防御：</span>${A.names(full) || '—'}${part.length ? `；<span class="k">部分缓解：</span>${A.names(part)}` : ''}` : '') + `<br><span class="k">局限：</span>${esc(d.limit)}`;
      if (d.stand) body += `<br><span class="k">防火墙：</span>部署后在本队服务器前立起一道墙，两路都护住，本轮和下一轮都在；只能缓解，挡不死。`;
      else if (d.dur === 2) body += '<br><span class="k">留守：</span>完全防住一次攻击后，在这一路留守到下一轮，自动挡住同类攻击。';
    }
    return explain(`<b>${esc(d.name)}</b><span>${A.codeOf(k)} · ${D.rarity(k)} · ${esc(d.en || '')}</span>`, body, d.refs);
  }
  function tipHtml(v) {
    const tips = {
      draw: '每轮开始先补牌：哪类手牌空了先保底补 1 张，再翻开 3 张候选牌三选一。看边框认稀有度：SSR 金、SR 紫、R 银，出率约 10% / 35% / 55%；攻击越稀有伤害越高，防御越稀有覆盖面越广。第 3 轮的攻击候选必有一张 SSR。',
      attack: `选一张攻击牌和一个突破口（对手的一名队员）。伤害打在对方服务器上；两名队员从同一路突破是「集火」：第二击伤害 +${D.FOCUS}。勒索软件、供应链投毒、DDoS 完整命中后还会留在对方服务器上持续扣血。点卡牌可以看原理和真实案例。`,
      defense: defHint(v) ? '防御牌守的是一路：选来袭攻击走的那一路。完全防御：攻击无效、本队 +1；部分缓解：伤害减 1；用错一样消耗手牌。Web 应用防火墙会在服务器前立起一道墙，两路都护住、持续两轮。' : '正式比赛不提示克制关系（队里有暖阳学者除外）。完全防御 +1，部分缓解伤害减 1；防火墙护住两路、持续两轮，只能缓解。',
      result: '左边是本轮每一次攻击和持续效果的结果。服务器血量归零就宕机，本场直接判负。',
      end: '赛后所有克制关系都会显示，点一下手牌里的卡就能复盘。',
    };
    return explain('', esc(tips[v.phase] || ''));
  }
  function asideHtml(v) {
    const intel = (v.me.intel || []).filter((z) => z.round === v.round);
    const intelHtml = intel.length && v.phase !== 'end' ? `<div class="panel"><h3>情报侦察 · 第 ${v.round} 轮</h3>${v.op.chars.map((o) => { const ks = intel.filter((z) => z.seat === o.seat).map((z) => `<span class="chip def">${esc(nameOf(z.k))}</span>`); return ks.length ? `<p style="margin:4px 0">${isLocal() ? '陪练' : '对手'} ${SEAT[o.seat]} · ${esc(R(o.cid).name)}：${ks.join(' ')}</p>` : ''; }).join('')}<p class="sub" style="margin:6px 0 0">月律奏者每轮查看对手手里随机 2 张防御牌，挑它防不住的攻击打。</p></div>` : '';
    const log = v.log.slice(-8).reverse();
    return `<div>${S.focus ? explainCard(S.focus, v) : tipHtml(v)}</div>${intelHtml}<div class="panel"><h3>战报</h3>${log.length ? `<ul class="sq-log">${log.map((e) => `<li>${esc(e.txt)}</li>`).join('')}</ul>` : '<p class="empty">暂无</p>'}</div><details class="panel"><summary>对战规则速览</summary><ol class="sq-rules"><li><b>组队</b>：每队 2–3 人。两名队员上场，各操控一名角色、各有一手牌，共同守护本队服务器；服务器血量是两人防线值之和。三人组队时第三人进观战席：只看不操作，看到的和上场队员一样，可以记录牌情给队友。</li><li><b>抽卡</b>：从第 2 轮起，每轮先保底补牌，再翻开 3 张候选牌三选一（SSR / SR / R）；每类手牌最多 ${D.HAND_MAX} 张。</li><li><b>攻击</b>：每人每轮最多出一张攻击牌，选对手一名队员作为突破口，伤害打在对方服务器上；两人从同一路突破为集火，第二击 +${D.FOCUS}。</li><li><b>防御</b>：攻击揭晓后部署，守住自己或队友那一路；完全防御 +1，部分缓解伤害 −1。Web 应用防火墙立在服务器前，两路都护住、持续两轮。</li><li><b>持续效果</b>：勒索软件、供应链投毒、DDoS 完整命中后留在服务器上，之后每轮扣血；部署对口的防御牌即可清除。</li><li><b>胜负</b>：服务器宕机直接判负；打满 ${v.rounds} 轮比服务器剩余血量，再比积分。造成的伤害记给攻击方；正式比赛胜方再 +3。</li></ol></details>`;
  }


  /* ================= 组队 · 观战席：三人队的第三人只看不操作，记录牌情给队友（记录只发给本队） ================= */
  const PH_SHORT = { pick: '选角', draw: '抽卡', attack: '攻击', defense: '防御', result: '结算', end: '赛后' };
  const NOTE_MAX = 60;
  function takeNotes(m, sameMatch) {
    const list = Array.isArray(m.notes) ? m.notes : [];
    // 上场队员：观战席新记了一条就提示一下（观战员自己记的不提示）
    if (sameMatch && S.noteIds && S.you !== 2) {
      const fresh = list.filter((n) => !S.noteIds.has(n.id));
      if (fresh.length) {
        A.toast(`观战席：${fresh[fresh.length - 1].text}`);
        A.SFX.blip();
      }
    }
    S.notes = list;
    S.noteIds = new Set(list.map((n) => n.id));
  }
  // 某一轮某名队员的算力：新服务器在 history 里给出 [开始时, 花掉]；旧对局只能按打出的牌推算花掉的部分
  function cpRound(h, atk, side, seat) {
    const z = h.cp && h.cp[side === 'me' ? 0 : 1];
    if (z && z[seat]) return { start: z[seat][0], spent: z[seat][1] };
    let spent = 0;
    const a = atk.find((x) => x.from === side && x.seat === seat);
    if (a && known(a)) spent += costOf(a.k, a.style);
    (h.fn || []).forEach((f) => {
      if (f.from === side && f.seat === seat && D.FUNCS && D.FUNCS[f.k]) spent += D.FUNCS[f.k].cost;
    });
    return { start: null, spent };
  }
  const bdCard = (x) => (known(x) ? `<i class="bd-c r-${D.rarity(x.k)}">${esc(nameOf(x.k))}</i>` : '<i class="bd-c unk">未知攻击</i>') + (STYLE_TAG[x.style] ? `<em>${esc(styleName(x.style))}</em>` : '');
  const bdFns = (list) => list.map((f) => (D.FUNCS && D.FUNCS[f.k] ? `<i class="bd-f">${esc(D.FUNCS[f.k].name)}</i>` : '')).join('');
  const bdWho = (side, ch) => `<span class="who"><b>${side === 'me' ? '本队' : isLocal() ? '陪练' : '对手'} ${SEAT[ch.seat]}</b><small>${esc(R(ch.cid).name)}${ch.alive ? '' : ' · 出局'}</small></span>`;
  function bdOut(x) {
    const one = (z) => KIND_TXT[z.kind] + (z.lost ? ` −${z.lost}` : '');
    if (!x.kind) return '等待防御结算';
    return x.both && x.parts.length > 1 ? x.parts.map((z) => `${SEAT[z.to]} 路${one(z)}`).join('，') : one(x);
  }
  // 当前这一轮：本队看得到队友的选择（和队友互相看到的一样）；对手只有锁定状态、手牌张数和已揭晓的攻击
  function bdNow(v, watch) {
    const foe = isLocal() ? '陪练' : '对手';
    const rv = v.reveal && v.reveal.round === v.round ? v.reveal.atk : [];
    const row = (side, ch) => {
      const mine = mergeLateral(rv.filter((x) => x.from === side && x.seat === ch.seat))[0];
      const atk = mine ? `${bdCard(mine)} → ${side === 'me' ? foe : '本队'}${mine.both ? '两路' : ` ${SEAT[mine.to]} 路`}` : '';
      let st;
      if (side === 'me') st = esc(seatStatus(v, ch)[0]) + bdFns((v.me.played || []).filter((x) => x.seat === ch.seat));
      else st = (ch.locked ? '已锁定' : v.phase === 'draw' && ch.drawing ? '抽卡中' : '还没锁定') + (ch.counts ? ` · 手牌 攻 ${ch.counts.atk} 防 ${ch.counts.def}${ch.counts.fn ? ` 功能 ${ch.counts.fn}` : ''}` : '');
      // 对手本轮花了多少算力要到结算才公布：攻击、防御阶段服务器给的是本轮开始时的算力
      const frozen = side === 'op' && (v.phase === 'attack' || v.phase === 'defense');
      const cp = hasCp(ch) ? `<span class="cp"${frozen ? ' title="对手本轮花了多少算力，结算后公布"' : ''}>${frozen ? '轮初算力' : '算力'} <b>${ch.cp}</b>/${cpMax()}</span>` : '<span class="cp"></span>';
      return `<div class="bd-row ${side}">${bdWho(side, ch)}<span class="what">${atk ? atk + '<br>' : ''}${st}</span>${cp}</div>`;
    };
    const rows = ['me', 'op'].map((side) => v[side].chars.map((ch) => row(side, ch)).join('')).join('');
    return `<section class="bd-r now"><header><b>第 ${v.round} 轮 · 进行中</b><span>${esc(D.PHASE_NAMES[v.phase] || '')}</span></header>${bdSrv(v)}<div class="bd-rows">${rows}</div></section>`;
  }
  // 两边服务器现在的状态：血量、持续效果、防火墙、本队蜜罐
  function bdSrv(v) {
    const one = (side) => {
      const t = v[side];
      const hp = srvHp(v, side);
      const bits = (statusOf(v, side) || []).map((z) => `<i class="bd-st">${esc(z.name)} · 每轮 −${z.dmg} · 还剩 ${z.left} 轮</i>`);
      (t.walls || []).forEach((w) => bits.push(`<i class="bd-wl">${esc(nameOf(w.k))} · ${w.until <= v.round ? '本轮后撤下' : `到第 ${w.until} 轮`}</i>`));
      if (side === 'me') (v.me.traps || []).forEach((z) => bits.push(`<i class="bd-tp">蜜罐 · ${SEAT[z.lane]} 路</i>`));
      return `<div class="bd-srv ${side}"><span>${side === 'me' ? '本队' : isLocal() ? '陪练' : '对手'}服务器 <b>${hp <= 0 ? '宕机' : hp}</b>/${t.server.max}</span>${bits.join('')}</div>`;
    };
    return one('me') + one('op');
  }
  function bdPast(v, h, watch) {
    const foe = isLocal() ? '陪练' : '对手';
    const atk = h.atk || (S.atkLog || {})[h.r] || null;
    const row = (side, ch) => {
      const a = atk ? mergeLateral(atk.filter((x) => x.from === side && x.seat === ch.seat))[0] : null;
      const fns = (h.fn || []).filter((f) => f.from === side && f.seat === ch.seat);
      const cp = cpRound(h, atk || [], side, ch.seat);
      const who = `${side === 'me' ? '本队' : foe} ${SEAT[ch.seat]}`;
      const what = (atk === null ? '这一轮没有记录（旧版本对局）' : a ? `${bdCard(a)} → ${side === 'me' ? foe : '本队'}${a.both ? '两路' : ` ${SEAT[a.to]} 路`} · ${esc(bdOut(a))}` : '不攻击') + (fns.length ? '<br>' : '');
      const cpTxt = cp.start !== null && cp.start !== undefined ? `<b>${cp.start}</b>→<b>${cp.start - cp.spent}</b><small>花 ${cp.spent}</small>` : `<small>花</small> <b>${cp.spent}</b>`;
      let attr = '';
      if (watch) {
        const fnTxt = fns.map((f) => (D.FUNCS[f.k] || {}).name).filter(Boolean);
        const snip = `第${h.r}轮 ${who}${a && known(a) ? `「${nameOf(a.k)}」${a.kind ? bdOut(a) : ''}` : a ? '隐蔽攻击' : ' 没攻击'}${fnTxt.length ? ` 用了${fnTxt.join('、')}` : ''} 花${cp.spent}算力`;
        S.snips.push(snip);
        attr = ` data-sq="noteins:${S.snips.length - 1}" title="引用到观战记录"`;
      }
      const cls = a ? (a.both && a.parts.some((z) => z.kind === 'hit') ? 'hit' : a.kind || '') : '';
      return `<${watch ? 'button' : 'div'} class="bd-row ${side} ${cls}"${attr}>${bdWho(side, ch)}<span class="what">${what}${bdFns(fns)}</span><span class="cp">${cpTxt}</span></${watch ? 'button' : 'div'}>`;
    };
    const res = h.win === 'me' ? '本轮胜' : h.win === 'op' ? '本轮负' : '本轮平';
    const hp = h.hp ? `<span>服务器 ${h.hp[0]} : ${h.hp[1]}</span>` : '';
    const rows = ['me', 'op'].map((side) => v[side].chars.map((ch) => row(side, ch)).join('')).join('');
    return `<section class="bd-r"><header><b>第 ${h.r} 轮</b><span class="${h.win}">${res} ${sign(h.my)} : ${sign(h.op)}</span>${hp}</header><div class="bd-rows">${rows}</div></section>`;
  }
  // 战况总览：观战席常驻；上场队员在「出牌记录」里也能打开同一份（两人队不吃亏）
  function boardHtml(v, watch) {
    S.snips = [];
    const out = [];
    if (['draw', 'attack', 'defense'].includes(v.phase)) out.push(bdNow(v, watch));
    else out.push(`<section class="bd-r now"><header><b>服务器状态</b><span>${v.phase === 'end' ? '本场结束' : `第 ${v.round} 轮结算`}</span></header>${bdSrv(v)}</section>`);
    const playing = S.playing && v.result ? v.result.round : -1; // 结算演出还没放完的这一轮先不剧透
    v.history.filter((h) => h.r !== playing).sort((a, b) => b.r - a.r).forEach((h) => out.push(bdPast(v, h, watch)));
    if (playing > 0) out.splice(1, 0, `<p class="bd-none">第 ${playing} 轮结算演出中…</p>`);
    return `<div class="sq-board">${out.join('')}</div>`;
  }
  function notesHtml(canEdit) {
    if (!S.notes.length) return `<p class="bd-none">${canEdit ? '在页面底部的输入框记下牌情，两名队员的对战界面里实时可见；点战况记录里的一行可以直接引用。' : isLocal() ? '人机练习没有观战席。' : '本队观战席还没有记录。三人组队时，第三名队员在观战席记下的牌情会实时出现在这里。'}</p>`;
    return `<ol class="sq-notes">${S.notes
      .slice()
      .reverse()
      .map((n) => `<li><i>第 ${n.r} 轮 · ${PH_SHORT[n.ph] || ''}</i><span>${esc(n.text)}</span>${canEdit ? `<button data-sq="notedel:${esc(String(n.id))}" aria-label="删除这条记录">×</button>` : ''}</li>`)
      .join('')}</ol>`;
  }
  // 本队两人的手牌（和队友之间互相看到的一样）：紧凑的牌名条，点一张看说明
  function handsHtml(v) {
    const chip = (name, cls, sub, attr) => `<button class="wh-c ${cls}" data-sq="${attr}">${esc(name)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
    const line = (label, list) => `<div class="wh-l"><i>${label}</i><span>${list.join('') || '<span class="empty">空</span>'}</span></div>`;
    return v.me.chars
      .map((ch) => {
        const atk = ch.atk.map((c) => chip(nameOf(c.k), `atk r-${D.rarity(c.k)}`, `${D.rarity(c.k)} · 伤害 ${CARDS[c.k].power}${D.costOf ? ` · 算力 ${costOf(c.k)}` : ''}`, 'wcard:' + c.k));
        const def = ch.def.map((c) => chip(nameOf(c.k), `def r-${D.rarity(c.k)}`, D.rarity(c.k), 'wcard:' + c.k));
        const fn = (ch.fn || []).filter((c) => D.FUNCS && D.FUNCS[c.k]).map((c) => chip(D.FUNCS[c.k].name, 'fn', `算力 ${D.FUNCS[c.k].cost}`, 'wcard:fn:' + c.k));
        return `<div class="sq-whand"><small>队员 ${SEAT[ch.seat]} · ${esc(R(ch.cid).name)}${ch.alive ? '' : ' · 已出局'}${hasCp(ch) ? ` · 算力 ${ch.cp}/${cpMax()}` : ''}</small>${line('攻击', atk)}${line('防御', def)}${fn.length || (ch.fn || []).length ? line('功能', fn) : ''}</div>`;
      })
      .join('');
  }
  // 对局中本设备没有席位（比如第四台设备，或者刚重新打开页面）：只能查看；有空位时可以坐下
  function seatClaim(v) {
    if (S.solo) return '';
    const room = A.C.room;
    if (isLocal() || S.you !== -1 || !room || !['live', 'paused'].includes(room.status) || v.phase === 'end') return '';
    if (room.fmt === 'classic') return '<p class="notice">当前为 1V1 旁观状态，另一台设备操控两个角色。</p>';
    const free = [0, 1].filter((i) => !S.seats[i] && v.me.chars[i] && v.me.chars[i].alive);
    const watch = !S.seats[2] && S.seats[0] && S.seats[1];
    const btns = free.map((i) => btn(`我来当队员 ${SEAT[i]}`, 'takeover:' + i, true)).join('') + (watch ? btn('去观战席', 'takeover:2', false, false, 'ghost') : '');
    return `<div class="sq-wtake"><span>${btns ? '本设备还没有席位，现在只能查看本队对局。' : '本设备没有席位，只能查看：队员 A、B 和观战席都已有人。'}</span>${btns}</div>`;
  }
  function watchDock(v) {
    const C = A.C;
    const live = !!C.room && ['live', 'paused'].includes(C.room.status);
    const free = live && v.phase !== 'end' ? [0, 1].filter((i) => !S.seats[i] && v.me.chars[i] && v.me.chars[i].alive) : [];
    const take = free.length ? `<div class="sq-wtake"><span>队员 ${free.map((i) => SEAT[i]).join('、')} 的位置空出来了（队友掉线或离开）。顶替上场后由你操作这名角色，观战记录会留着。</span>${free.map((i) => btn(`顶替队员 ${SEAT[i]} 上场`, 'takeover:' + i, true)).join('')}</div>` : '';
    let phase = '';
    if (v.phase === 'end' && v.final && !S.playing) phase = finalBody(v);
    else if (v.phase === 'result' || v.phase === 'end') phase = resultBody(v);
    const mates = [0, 1].map((i) => `队员 ${SEAT[i]}：${S.seats[i] ? esc(seatName(i) || '队友设备') : '空位'}`).join(' · ');
    return `<section class="sq-dock panel watch">${take}<div class="sq-whead"><b>观战席</b><span>只看不操作：看到的和上场队员完全一样，对手手牌和未揭晓的出牌都看不到；记录只给本队看。</span><small>${mates}</small></div>${phase}<div class="sq-wcols"><div class="sq-wcol"><h4>战况记录<small>点一行可引用到观战记录</small></h4>${boardHtml(v, true)}</div><div class="sq-wcol"><h4>观战记录<small>${S.notes.length}/${NOTE_MAX} · 队友实时可见</small></h4>${notesHtml(true)}<h4>本队手牌</h4>${handsHtml(v)}</div></div></section>`;
  }
  // 观战记录的输入框放在 body 上、不随对局界面重绘：打字（含中文输入法）不会被队友的操作打断
  function composer(on) {
    if (!on) return doc.body.classList.remove('sq-watching');
    if (!S.compose) {
      const el = (S.compose = doc.createElement('form'));
      el.className = 'sq-wcompose';
      el.setAttribute('aria-label', '观战记录');
      el.innerHTML = '<small>观战记录<br>队友可见</small><input maxlength="120" autocomplete="off" enterkeyhint="send" aria-label="记一条牌情" placeholder="记下牌情，如：对手 A 攻击牌只剩 1 张"><button class="btn primary" type="submit">记下</button>';
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        sendNote();
      });
      doc.body.appendChild(el);
    }
    doc.body.classList.add('sq-watching');
  }
  function sendNote() {
    const C = A.C;
    const inp = S.compose && S.compose.querySelector('input');
    if (!inp || !isWatch() || !C.room || !C.room.id) return;
    const text = inp.value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (Date.now() - (S.noteAt || 0) < 800) return A.toast('记得太快了，稍等一下再记', 'err');
    if (S.notes.length >= NOTE_MAX) return A.toast(`本场观战记录已满 ${NOTE_MAX} 条，可以先删掉几条`, 'err');
    if (A.Net.send({ t: 'note', room: C.room.id, text })) {
      S.noteAt = Date.now();
      inp.value = '';
      A.SFX.blip();
    }
  }

  /* ================= 出牌记录：按轮查看对手 / 本队打出的攻击牌和功能牌 ================= */
  const KIND_TXT = { block: '完全防御', active: '持续防御挡下', mitigate: '部分缓解', off: '断网 · 攻击无效', hit: '命中' };
  // 已结算的轮次用引擎给的 history[].atk；旧引擎没有这个字段时，用本机看到的结算结果补上
  function noteResult(v) {
    if (S.logGame !== v.id) {
      S.logGame = v.id;
      S.atkLog = {};
    }
    if (!v.result) return;
    S.atkLog[v.result.round] = v.result.ev.map((e) => ({ from: e.from.side, seat: e.from.seat, to: e.to.seat, k: e.card.k, style: e.style, kind: e.kind, lost: e.lost }));
  }
  function logRounds(v) {
    const rounds = (v.history || []).map((h) => ({ r: h.r, atk: h.atk || (S.atkLog || {})[h.r] || null, fn: h.fn || [], done: true }));
    if (v.phase === 'defense' && v.reveal && !rounds.some((z) => z.r === v.reveal.round)) rounds.push({ r: v.reveal.round, atk: v.reveal.atk.map((x) => Object.assign({}, x)), fn: [], done: false });
    return rounds.sort((a, b) => b.r - a.r);
  }
  function logItem(v, x) {
    const foe = isLocal() ? '陪练' : '对手';
    const att = `${x.from === 'me' ? '本队' : foe} ${SEAT[x.seat]}`;
    const tgt = `${x.from === 'me' ? foe : '本队'}${x.both ? '两路' : ` ${SEAT[x.to]} 路`}`;
    const one = (z) => (z.kind ? KIND_TXT[z.kind] + (z.lost ? ` · 服务器 −${z.lost}` : '') : '等待防御结算');
    const out = x.both && x.parts.length > 1 && x.kind ? x.parts.map((z) => `${SEAT[z.to]} 路：${one(z)}`).join('；') : one(x);
    const cls = x.both && x.parts.some((z) => z.kind === 'hit') ? 'hit' : x.kind || 'wait';
    const card = known(x) ? cardHtml({ k: x.k, id: '' }, { mini: true, sel: S.logCard === x.k, attr: `data-sq="logcard:${x.k}"` }) : unknownCard(true);
    return `<div class="lp-it ${cls}">${card}<span class="lp-tx"><b>${esc(att)} → ${esc(tgt)}</b>${STYLE_TAG[x.style] ? `<i class="st">${esc(styleName(x.style))}</i>` : ''}<small>${esc(out)}</small></span></div>`;
  }
  function logHtml(v) {
    const side = S.logSide || 'op';
    const foe = isLocal() ? '陪练' : '对手';
    const rounds = logRounds(v);
    const fnName = (k) => (D.FUNCS && D.FUNCS[k] ? D.FUNCS[k].name : k);
    let body = '';
    rounds.forEach((z) => {
      const atk = z.atk ? mergeLateral(z.atk.filter((x) => x.from === side)) : null;
      const fn = z.fn.filter((f) => f.from === side);
      const items = atk === null ? '<p class="lp-none">这一轮的出牌没有记录（旧版本对局）</p>' : atk.length ? atk.map((x) => logItem(v, x)).join('') : '<p class="lp-none">没有出攻击牌</p>';
      const fns = fn.length ? `<div class="lp-fn">功能牌：${fn.map((f) => `<i>${esc(fnName(f.k))}${f.target >= 0 && D.FUNCS && D.FUNCS[f.k] ? ` → ${(D.FUNCS[f.k].target === 'me') === (f.from === 'me') ? '本队' : foe} ${SEAT[f.target] || ''}${D.FUNCS[f.k].target === 'me' ? ' 路' : ''}` : ''}</i>`).join('')}</div>` : '';
      body += `<section class="lp-r"><h4>第 ${z.r} 轮${z.done ? '' : ' · 进行中'}</h4><div class="lp-list">${items}</div>${fns}</section>`;
    });
    if (!body) body = `<p class="lp-none">${v.phase === 'attack' && v.round === 1 ? '第 1 轮还没开打：双方攻击牌在防御阶段揭晓后出现在这里' : '还没有出牌记录'}</p>`;
    // 战况总览（每轮双方出牌、算力、服务器）和观战记录：和观战席看到的是同一份
    if (side === 'sum') body = boardHtml(v, false);
    if (side === 'note') body = notesHtml(false);
    const detail = side === 'sum' || side === 'note' ? '' : `<div class="lp-detail">${S.logCard ? explainCard(S.logCard, v) : '<p class="lp-none">点一张牌，看它的说明和攻防知识</p>'}</div>`;
    const tab = (k, label) => `<button role="tab" aria-selected="${side === k}" class="${side === k ? 'on' : ''}" data-sq="logside:${k}">${label}</button>`;
    const tabs = tab('op', `${foe}出牌`) + tab('me', '本队出牌') + tab('sum', '战况总览') + (isLocal() ? '' : tab('note', `观战记录${S.notes.length ? ' ' + S.notes.length : ''}`));
    return `<div class="sq-logp" role="dialog" aria-modal="true" aria-label="出牌记录"><button class="lp-back" data-sq="logx" aria-label="关闭出牌记录" tabindex="-1"></button><div class="lp-box ${detail ? '' : 'nodetail'}"><div class="lp-head"><b>出牌记录</b><div class="lp-tabs" role="tablist">${tabs}</div><button class="lp-x" data-sq="logx" aria-label="关闭">×</button></div><div class="lp-body">${body}</div>${detail}</div></div>`;
  }
  function renderGame() {
    const C = A.C;
    const v = C.view;
    if (!v) return;
    if (v.phase === 'pick') return renderPick(v);
    ensureField();
    chooseSeat(v);
    if (!S.playing) S.beams = beamsOf(v);
    noteResult(v);
    const lpb = A.app.querySelector('.sq-logp .lp-body');
    const lpTop = lpb ? lpb.scrollTop : 0;
    const watch = isWatch();
    composer(watch && !!C.room && ['live', 'paused'].includes(C.room.status) && v.phase !== 'end');
    A.app.innerHTML = `<div class="sq-game${watch ? ' watch' : ''}">${hudHtml(v)}<section class="sq-arena ${v.phase === 'draw' ? 'draw' : ''}${S.casting ? ' casting' : ''}" aria-label="对战场地">${noticeHtml()}<div class="sq-fieldslot"></div>${calloutHtml(v)}</section>${dockHtml(v)}<aside class="sq-aside">${asideHtml(v)}</aside>${S.logOpen ? logHtml(v) : ''}</div>`;
    if (S.logOpen) A.app.querySelector('.sq-logp .lp-body').scrollTop = lpTop;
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
    if (v.phase === 'pick') {
      const p = pickOf(v);
      return [0, 1].some((i) => canAct(i) && !p.ready[i] && !S.pickSent[i]);
    }
    return v.me.chars.some((c) => c.alive && !c.lock && canAct(c.seat));
  }

  /* ================= 大厅组队 / 首页练习 ================= */
  function slotHtml(i, cid, o) {
    const head = `<small class="${o.mine ? 'mine' : ''}">队员 ${SEAT[i]} · ${o.who}</small>`;
    if (!cid) return `<button class="sq-slot empty" data-sq="${o.act}:${i}" ${o.can ? '' : 'disabled'}>${head}<b>${o.can ? '＋ 选择角色' : '等待队友选择'}</b></button>`;
    const r = R(cid);
    return `<button class="sq-slot" data-sq="${o.act}:${i}" ${o.can ? '' : 'disabled'} aria-label="队员 ${SEAT[i]}：${esc(r.name)}${o.can ? '，点击更换' : ''}">${art() ? `<span class="sq-slotart" style="background-image:url('${ST.srcOf(cid)}')"></span>` : ''}${head}<b>${esc(r.name)}</b><span>${esc(r.role)} · ${esc(D.STYLES[r.style].name)} · 服务器 +${hpOf(cid)}</span><em>技能 · ${esc(r.skill.name)}</em></button>`;
  }
  function lobbyPanel(L) {
    const seats = [0, 1, 2].map((i) => !!(L.seats || [])[i]);
    const names = L.seatNames || [];
    const player = L.seat === 0 || L.seat === 1;
    const other = (i) => seats[i] && L.seat !== i; // 被本队别的设备占着
    const holder = (i) => (L.seat === i ? '本设备' : seats[i] ? esc(names[i] || '队友设备') : '空位');
    // 观战席只在 A、B 都由队友的设备坐着时开放：两人组队时两人都必须上场
    const canWatch = !seats[2] && other(0) && other(1);
    const seatBtns = [0, 1].map((i) => (L.seat === i ? '' : btn(`我来当队员 ${SEAT[i]}`, 'lseat:' + i, false, seats[i], 'small ghost'))).join('') + (L.seat === 2 ? '' : btn('我去观战席', 'lseat:2', false, !canWatch, 'small ghost')) + (L.seat >= 0 ? btn('不占座位', 'lseat:-1', false, false, 'small ghost') : '');
    const me = L.seat === 2 ? '本设备：<b>观战席</b>' : player ? `本设备：<b>队员 ${SEAT[L.seat]}</b>` : '本设备没有占座位';
    return `<h3>2V2 组队</h3><div class="sq-seatbar">${me}${seatBtns}</div><div class="sq-seatmap"><span>队员 A：<b>${holder(0)}</b></span><span>队员 B：<b>${holder(1)}</b></span><span>观战席：<b>${holder(2)}</b></span></div><div class="sq-pickhint"><b>角色在每场比赛开赛后选</b><span>开赛后先进入「选择角色」：双方同时选，揭晓前互相看不到；都确认或倒计时结束就揭晓阵容，进入第 1 轮。每个位置会先填上这名队员上一场用过的角色，可以直接确认，也可以换。</span></div><p class="sub">每队 2–3 人。两人时两人都上场，各自操控一名角色、各有一手牌，共同守护本队服务器（血量是两人防线值之和）；三人时第三人进观战席：只看不操作，看到的和上场队员一样（对手手牌、未揭晓的出牌都看不到），可以记录牌情，队友实时可见；对局中有队员掉线，观战员可以顶替上场。观战席要等队员 A、B 都有人坐下后才开放。${L.cup?.joined?'邀请赛中每人只能操作自己的角色。':'只用一台设备也能同时操控两人。'}</p>`;
  }
  function homePanel(solo = false) {
    const label = solo ? '1V1 单人' : '2V2 组队';
    const lu = homeLineup();
    return `<div class="panel sq-home"><div><p class="kicker">${label} · 保卫服务器</p><h2>${label}人机练习</h2><p class="sub">你一人操控两名队员，对阵随机组合的两名陪练：5 轮、不限时、不计分。先熟悉抽卡、选突破口、集火、防火墙和持续效果，守住本队服务器，再去联机组队。点角色卡可以在 3D 选人界面里更换。</p><div class="actions" style="justify-content:flex-start">${btn('开始 ' + label + '练习', 'duoStart', true)}</div></div><div class="sq-lineup">${slotHtml(0, lu[0], { act: 'hpick', mine: true, who: '点击更换', can: true })}${slotHtml(1, lu[1], { act: 'hpick', mine: true, who: '点击更换', can: true })}</div></div>`;
  }

  /* ================= 开赛选角（「选择角色」阶段） ================= */
  // 双方同时选，揭晓前互相看不到：本队看得到自己两人的选择（每个位置先填上一场用过的角色），对手只看到确认进度
  const NO_PICK = { cid: ['', ''], ready: [false, false] };
  function pickOf(v) {
    const p = v && v.me && v.me.pick;
    return p && Array.isArray(p.cid) && Array.isArray(p.ready) ? p : NO_PICK;
  }
  function sendPick(seat, cid) {
    const C = A.C;
    const v = C.view;
    if (!v || v.phase !== 'pick' || !C.room || !canAct(seat) || !D.BY_ID[cid]) return;
    A.SFX.lock();
    S.pickSent[seat] = cid;
    if (!A.Net.send({ t: 'act', room: C.room.id, seq: v.seq, action: { kind: 'pick', seat, cid } })) delete S.pickSent[seat];
    renderGame();
  }
  function pickInfo(cid) {
    const r = R(cid);
    return `${art() ? `<span class="sq-slotart" style="background-image:url('${ST.srcOf(cid)}')"></span>` : ''}<div class="sq-pinfo"><b>${esc(r.name)}</b><span>${esc(r.role)} · ${esc(D.STYLES[r.style].name)} · 服务器 +${hpOf(cid)}</span><em>技能 · ${esc(r.skill.name)}</em></div>`;
  }
  function pickSlot(v, i) {
    const p = pickOf(v);
    const sent = S.pickSent[i] || '';
    const cid = sent || p.cid[i];
    const ready = !sent && !!p.ready[i];
    const can = canAct(i) && (!S.solo || A.C.room?.status === 'live');
    const who = S.you === i ? (S.solo ? '我' : '本设备') : S.seats[i] ? esc(seatName(i) || '队友设备') : S.solo ? '等待重连' : can ? (A.C.room?.fmt === 'classic' ? '本设备' : '空位 · 本设备代选') : '空位';
    const chip = sent ? '<i class="pc wait">提交中…</i>' : ready ? '<i class="pc ok">已确认</i>' : cid ? '<i class="pc">上一场的角色 · 未确认</i>' : '<i class="pc">未选择</i>';
    let acts = '';
    if (can) {
      if (sent) acts = btn('提交中…', 'noop', true, true);
      else if (ready) acts = btn('更换角色', 'pick:' + i, false, false, 'small ghost');
      else if (cid) acts = btn('确认出战', 'pickok:' + i, true) + btn('更换', 'pick:' + i, false, false, 'ghost');
      else acts = btn('选择角色', 'pick:' + i, true);
    }
    const body = cid ? pickInfo(cid) : `<b class="sq-pq" aria-hidden="true">？</b><span>${can ? '点「选择角色」打开 3D 选角' : A.C.room?.bots?.[i] ? '你确认后电脑自动选角' : '等待队友选择'}</span>`;
    return `<div class="sq-slot sq-pslot ${ready ? 'ok' : cid ? '' : 'empty'}${can && !ready ? ' todo' : ''}" aria-label="队员 ${SEAT[i]}${cid ? '：' + esc(R(cid).name) : ''}"><small class="${S.you === i ? 'mine' : ''}">队员 ${SEAT[i]} · ${who}</small>${chip}${body}${acts ? `<div class="sq-pacts">${acts}</div>` : ''}</div>`;
  }
  function opSlot(v, i) {
    const ready = !!(v.op.pick && v.op.pick.ready && v.op.pick.ready[i]);
    return `<div class="sq-slot sq-pslot op empty${ready ? ' ok' : ''}"><small>队员 ${SEAT[i]}${A.C.room?.opBots?.[i] ? ' · 电脑' : ''}</small>${ready ? '<i class="pc ok">已确认</i>' : '<i class="pc">选择中…</i>'}<b class="sq-pq" aria-hidden="true">？</b><span>揭晓前看不到对手选了谁</span></div>`;
  }
  // 观战席、没有席位的设备：选角阶段也能坐到空着的位置上，替这名队员选
  function pickClaim() {
    if (S.solo || A.C.room?.fmt === 'classic') return '';
    const room = A.C.room;
    if (isLocal() || S.you === 0 || S.you === 1 || !room || !['live', 'paused'].includes(room.status)) return '';
    const free = [0, 1].filter((i) => !S.seats[i]);
    const label = (i) => (S.you === 2 ? `顶替队员 ${SEAT[i]} 上场` : `我来当队员 ${SEAT[i]}`);
    if (free.length) return `<div class="sq-wtake"><span>队员 ${free.map((i) => SEAT[i]).join('、')} 的位置现在没人坐，坐下后由你替这名队员选角色、出牌。</span>${free.map((i) => btn(label(i), 'takeover:' + i, true)).join('')}</div>`;
    if (S.you === -1) return `<div class="sq-wtake"><span>本设备没有席位，只能查看本队选角。</span>${!S.seats[2] ? btn('去观战席', 'takeover:2', false, false, 'ghost') : ''}</div>`;
    return '';
  }
  function renderPick(v) {
    const C = A.C;
    const watch = isWatch();
    const live = !!C.room && ['live', 'paused'].includes(C.room.status);
    composer(watch && live);
    const p = pickOf(v);
    const mine = [0, 1].filter((i) => canAct(i));
    const left = mine.filter((i) => !p.ready[i] && !S.pickSent[i]);
    const opDone = !!(v.op.pick && v.op.pick.ready && v.op.pick.ready.every(Boolean));
    const tip = S.solo ? (!live ? '本场已结束' : C.room.status === 'paused' ? '对局暂停，恢复后继续选角。' : left.length ? `你是队员 ${SEAT[S.you]}，请选择自己的角色并确认出战。` : !p.ready[1 - S.you] ? '已确认，等待队友选角…' : opDone ? '双方已确认，马上揭晓阵容…' : '本队已确认，等待对手选角…') : watch ? '观战席只看不操作：等两名队员选好角色。' : !mine.length ? '本设备没有可以选的位置，只能查看。' : left.length ? `请为队员 ${left.map((i) => SEAT[i]).join('、')} 选择角色，并点「确认出战」。` : opDone ? '双方都已确认，马上揭晓阵容…' : '本队已确认，等待对手确认（倒计时结束也会直接揭晓）。';
    const kind = C.room?.invited ? '好友房 · 每人一名角色' : S.solo ? '随机匹配 · 每人一名角色' : C.room?.byePractice ? '轮空练习 · 不计分' : C.room?.cup ? esc(C.room.cup.label)+' · '+esc(C.room.id) : C.room && C.room.ko ? esc(C.room.ko) : v.mode === 'formal' ? '正式赛' : '试玩';
    A.app.innerHTML = `<div class="sq-game sq-pick${watch ? ' watch' : ''}">${noticeHtml()}<header class="sq-pickhead"><div><p class="kicker">${kind} · ${v.rounds} 轮 · 开赛选角</p><h2>选择出战角色</h2><p class="sub">双方同时选，揭晓前互相看不到。四名队员都确认，或倒计时结束，就揭晓阵容、进入第 1 轮；没确认的位置按当前填着的角色出战。这一阶段里随时可以换人。</p></div><div class="sq-pickclock"><small>剩余时间</small><div class="clock" id="clock"><b>0:00</b><span class="bar"><i></i></span></div></div></header>${pickClaim()}<p class="sq-picktip ${left.length && !watch ? 'todo' : ''}" role="status">${tip}</p><div class="sq-pickvs"><section class="sq-pickside me" aria-label="本队"><h3><small>${C.room?.invited ? '本队' : '蓝方 · 本队'}</small>${esc(v.me.name)}</h3><div class="sq-picks">${pickSlot(v, 0)}${pickSlot(v, 1)}</div></section><div class="sq-vs" aria-hidden="true">VS</div><section class="sq-pickside op" aria-label="对手"><h3><small>${C.room?.invited ? '对手' : '红方 · 对手'}</small>${esc(v.op.name)}</h3><div class="sq-picks">${opSlot(v, 0)}${opSlot(v, 1)}</div></section></div></div>`;
    A.updateClock();
    mirrorClock();
  }
  // 选角结束、阵容揭晓：双方队名和两名角色从两侧滑入，中间 VS，约 3 秒（点一下可跳过）
  function lineupReveal(v) {
    return new Promise((done) => {
      const quick = !fxOn();
      const el = doc.createElement('div');
      el.className = 'sq-lureveal' + (quick ? ' quick' : '');
      el.setAttribute('role', 'status');
      const side = (t, k) => `<div class="lr-side ${k}"><small>${A.C.room?.invited ? (k === 'me' ? '本队' : '对手') : k === 'me' ? '蓝方 · 本队' : '红方 · 对手'}</small><b>${esc(t.name)}</b><div class="lr-cards">${t.chars.map((ch) => `<figure>${art() ? `<span class="lr-art" style="background-image:url('${ST.srcOf(ch.cid)}')"></span>` : '<span class="lr-art none"></span>'}<figcaption><small>队员 ${SEAT[ch.seat]}</small>${esc(R(ch.cid).name)}</figcaption></figure>`).join('')}</div></div>`;
      el.innerHTML = `<div class="lr-box">${side(v.me, 'me')}<div class="lr-vs">VS</div>${side(v.op, 'op')}<p class="lr-cap">阵容揭晓 · 第 1 轮开始</p></div>`;
      doc.body.appendChild(el);
      if (A.SFX.intro) A.SFX.intro();
      let t = 0;
      const end = () => {
        if (!el.isConnected) return;
        clearTimeout(t);
        el.classList.add('out');
        setTimeout(() => {
          el.remove();
          done();
        }, quick ? 0 : 320);
      };
      el.addEventListener('click', end);
      t = setTimeout(end, quick ? 1600 : 2900);
    });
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
    const lu = ctx === 'local' ? homeLineup() : pickOf(A.C.view).cid;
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
    const st = (D.ROLE_STYLES || D.STYLES)[r.style];
    const hue = hueOf(r);
    const box = s.el.querySelector('.sq-sel');
    box.style.setProperty('--hue', hue[1]);
    s.el.querySelector('.sq-selstage').style.setProperty('--hue', hue[0]);
    s.el.querySelector('.code').textContent = `UNIT-${String(D.ROSTER.indexOf(r) + 1).padStart(2, '0')} // ${st.name}`;
    s.stage.setCast([{ key: 'solo', cid, team: 'me', x: 0, z: 0, yaw: 0, h: 1 }]);
    const later = r.skill.key === 'stealth' ? '3 选 1 · 攻+1' : r.skill.key === 'twin' ? '3 选 1 · 交替+1' : '抽卡 3 选 1';
    s.el.querySelector('.sq-selinfo').innerHTML = `<p class="kicker">队员 ${SEAT[s.seat]} · 角色选取</p><h2 class="sq-name">${esc(r.name)}</h2><div class="sq-role"><b>${esc(r.role)}</b> · ${esc(st.name)}</div><div class="sq-statrow"><div><b>+${hpOf(cid)}</b><span>服务器血量</span></div><div><b>${st.init[0]} 攻 ${st.init[1]} 防${r.style === 'mid' ? '+1' : ''}</b><span>首轮手牌</span></div><div><b>${later}</b><span>之后每轮</span></div></div><div class="sq-skill"><small>专属技能</small><b>${esc(r.skill.name)}</b><p>${esc(r.skill.desc)}</p></div><p class="sq-trait">气质：${r.trait.map(esc).join(' · ')}　意象：${r.motif.map(esc).join(' · ')}</p>${r.quote ? `<blockquote class="sq-quote">「${esc(r.quote)}」</blockquote>` : ''}<div class="sq-swatch" role="img" aria-label="角色配色">${(r.colors || []).map((c) => `<i style="background:${c}"></i>`).join('')}</div><div class="sq-selact"><button class="btn" data-sel="close">取消</button><button class="btn primary" data-sel="confirm" ${cid === s.taken ? 'disabled' : ''}>${s.ctx === 'match' ? '确认出战' : '选定'} · 队员 ${SEAT[s.seat]}</button></div>`;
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
      const seat = s.seat;
      const cid = s.cid;
      closeSelect();
      sendPick(seat, cid);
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
    const st = v.phase === 'attack' ? atkStyle(p) : 'direct';
    if (!p.id || (p.target < 0 && st !== 'lateral')) return A.toast(v.phase === 'attack' ? '先选攻击牌和突破口' : '先选防御牌和要守住的那一路', 'err');
    if (v.phase === 'attack') {
      const c = byId(ch.atk, p.id);
      if (c && hasCp(ch) && costOf(c.k, st) > ch.cp) return A.toast(`算力不足：这样出要 ${costOf(c.k, st)} 点，你现在只有 ${ch.cp} 点`, 'err');
      const mate = v.me.chars[1 - S.seat];
      if (st !== 'lateral' && p.target === noFocus(v) && mate && mate.lock && mate.lock.id && mate.lock.target === p.target && mate.lock.style !== 'lateral') return A.toast('上一轮你们已经集火过这名对手，本轮不能两人再打同一个人', 'err');
      const tgt = st === 'lateral' && p.target < 0 ? (v.op.chars.find((o) => o.alive) || { seat: 0 }).seat : p.target;
      return send(S.seat, HAS_STYLES ? { kind: 'attack', id: p.id, target: tgt, style: st } : { kind: 'attack', id: p.id, target: tgt });
    }
    send(S.seat, { kind: v.phase, id: p.id, target: p.target });
  }
  function click(act) {
    const at = act.indexOf(':');
    const g = at < 0 ? act : act.slice(0, at);
    const x = at < 0 ? undefined : act.slice(at + 1);
    const C = A.C;
    const v = C.view;
    switch (g) {
      case 'log':
        S.logOpen = true;
        return renderGame();
      case 'logx':
        S.logOpen = false;
        return renderGame();
      case 'logside':
        S.logSide = ['me', 'op', 'sum', 'note'].includes(x) ? x : 'op';
        S.logCard = '';
        return renderGame();
      case 'lognote':
        S.logOpen = true;
        S.logSide = 'note';
        return renderGame();
      case 'takeover':
        // 观战席顶替掉线队员：换到空出来的位置，服务器校验后全队收到提示
        return A.Net.send({ t: 'seat', seat: +x });
      case 'noteins': {
        const t = (S.snips || [])[+x];
        const inp = S.compose && S.compose.querySelector('input');
        if (!t || !inp) return;
        inp.value = ((inp.value.trim() ? inp.value.trim() + '；' : '') + t).slice(0, 120);
        inp.focus();
        return A.SFX.blip();
      }
      case 'notedel': {
        const n = S.notes.find((z) => String(z.id) === x);
        if (n && A.C.room) A.Net.send({ t: 'note.del', room: A.C.room.id, id: n.id });
        return;
      }
      case 'wcard':
        S.focus = x;
        return renderGame();
      case 'logcard':
        S.logCard = S.logCard === x ? '' : x;
        return renderGame();
      case 'style': {
        const p = S.pick[S.seat];
        if (p && ATK_KEYS.includes(x)) p.style = x;
        A.SFX.blip();
        return renderGame();
      }
      case 'fn': {
        const ch = v && v.me.chars[S.seat];
        const c = ch && byId(ch.fn || [], x);
        S.fsel = S.fsel === x ? '' : x;
        if (c) S.focus = 'fn:' + c.k;
        A.SFX.blip();
        return renderGame();
      }
      case 'fngo':
        return useFn(+x);
      case 'pick':
        return A.C.view && A.C.view.phase === 'pick' && canAct(+x) ? openSelect(+x, 'match') : undefined;
      case 'pickok': {
        // 直接确认预填的角色（上一场用过的），不打开选角界面
        const cid = pickOf(A.C.view).cid[+x];
        return cid ? sendPick(+x, cid) : openSelect(+x, 'match');
      }
      case 'hpick':
        return openSelect(+x, 'local');
      case 'lseat':
        return A.Net.send({ t: 'seat', seat: +x });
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
    onDisconnect() {
      // 连接断开时上一条选择可能尚未送达，重连后以服务端的选角状态为准。
      S.pickSent = {};
    },
    onError() {
      S.pending = {};
      if (Object.keys(S.pickSent).length) {
        S.pickSent = {};
        if (A.C.view && A.C.view.phase === 'pick') renderGame();
      }
    },
    close: closeSelect,
  };
})(window);
