/*
 * CYBER ARENA · 规则引擎（服务端权威判定 + 浏览器离线人机共用）
 * 对局流程依据《云盾社技术部交接文档·电子卡牌攻防版（最终版）》第二—七章；
 * v2 起卡牌效果全部来自 shared/kb.js 攻防知识库：一张攻击可被多种防御「完全防御」或「部分缓解」。
 * 纯函数式状态机：状态是可 JSON 序列化的普通对象，便于持久化、重连与复核。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./kb.js'));
  else root.ArenaEngine = factory(root.ArenaKB);
})(typeof self !== 'undefined' ? self : this, function (KB) {
  'use strict';

  /* ---------- 卡牌表：由知识库生成（每张牌的主理角色 cast 写在知识库里，GLM / GPT 只是缺省值） ---------- */
  const CARDS = {};
  for (const k of Object.keys(KB.ATTACKS)) CARDS[k] = Object.assign({ type: 'attack', cast: 'glm', stop: [], ease: [] }, KB.ATTACKS[k]);
  for (const k of Object.keys(KB.DEFENSES)) CARDS[k] = Object.assign({ type: 'defense', cast: 'gpt' }, KB.DEFENSES[k]);
  for (const k of Object.keys(KB.TRICKS)) CARDS[k] = Object.assign({ type: 'trick' }, KB.TRICKS[k]);
  // 反查：每张攻击能被哪些防御完全防御（stop）/ 部分缓解（ease）
  for (const k of Object.keys(KB.DEFENSES)) {
    KB.DEFENSES[k].full.forEach((a) => CARDS[a].stop.push(k));
    KB.DEFENSES[k].part.forEach((a) => CARDS[a].ease.push(k));
  }
  // 防御 d 对攻击 a 的效果：2 完全防御，1 部分缓解，0 无效
  const eff = (d, a) => (!d || !a || !CARDS[d] || CARDS[d].type !== 'defense' ? 0 : CARDS[d].full.includes(a) ? 2 : CARDS[d].part.includes(a) ? 1 : 0);
  const POOLS = KB.POOLS;
  const POOL_KEYS = Object.keys(POOLS);
  const poolOf = (s) => POOLS[s.pool] || POOLS.classic; // v1 存档没有 pool 字段，按方案书经典卡池处理

  /* ---------- 赛前配置（第二章） ---------- */
  const WEBSITES = [
    { name: '校园教务系统', scene: '账号、课程、学生信息', fixed: 'd3' },
    { name: '科研资料中心', scene: '实验数据、内部资料', fixed: 'd4' },
    { name: '校园活动平台', scene: '报名、公告、信息交互', fixed: 'd2' },
  ];
  const RISKS = [
    { name: '稳健配置', atk: '', gain: '无额外资源' },
    { name: '身份认证投入不足', atk: 'a3', gain: '额外 1 张普通或进阶攻击牌' },
    { name: '权限管理投入不足', atk: 'a4', gain: '额外 1 张普通或进阶攻击牌' },
    { name: '资料共享管理不足', atk: 'a5', gain: '额外 1 张普通或进阶攻击牌' },
  ];
  const TACTICS = [
    { name: '进攻型', init: [6, 4], later: [4, 2], note: '优先扩展攻击选择', cast: 'glm' },
    { name: '均衡型', init: [5, 5], later: [3, 3], note: '攻防均衡', cast: 'gemini' },
    { name: '防守型', init: [4, 6], later: [2, 4], note: '优先扩展防御选择', cast: 'gpt' },
  ];
  const DEFAULT_CFG = { w: 0, r: 0, t: 1 }; // 超时默认 & 试玩统一配置：校园教务系统 · 稳健配置 · 均衡型
  const TIMING = { draft: 50, attack: 20, defense: 20, result: 30, trick: 60 }; // 第五章：每轮 3 分钟
  const PHASE_NAMES = { draft: '选牌 / 补牌', attack: '攻击选择', defense: '限时防御', result: '攻防结算', trick: '锦囊', end: '本场结束' };
  const DISCONNECT_NOTE = '断网可能牺牲可用性以限制风险，但现实中不能抵御所有威胁，也不能撤销既有泄露或损害。';
  const GROUP_NAME = { a: '攻击', d: '防御', t: '锦囊' };

  /* ---------- 工具 ---------- */
  const nameOf = (k) => (k && CARDS[k] ? CARDS[k].name : '—');
  const sign = (n) => (n > 0 ? '+' + n : String(n));
  const byId = (arr, id) => (id ? arr.find((c) => c.id === id) || null : null);
  const pull = (arr, id) => {
    const i = arr.findIndex((c) => c.id === id);
    return i < 0 ? null : arr.splice(i, 1)[0];
  };
  const ok = (extra) => Object.assign({ ok: true }, extra);
  const fail = (err) => ({ ok: false, err });
  const pub = (c) => (c ? { k: c.k } : null);
  const own = (arr) => arr.map((c) => ({ k: c.k, id: c.id }));

  // mulberry32：状态保存在 s.rng 中，可序列化、可复核
  function rand(s) {
    let t = (s.rng = (s.rng + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const pick = (s, arr) => arr[Math.floor(rand(s) * arr.length)];
  function shuffle(s, arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand(s) * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  // 前 unique 张互不相同，其余等概率按卡种抽取（允许重复）
  function series(s, keys, n, unique) {
    const x = shuffle(s, keys).slice(0, unique);
    while (x.length < n) x.push(pick(s, keys));
    return x;
  }
  const mk = (s, k) => ({ k, id: 'c' + ++s.uid });

  function normCfg(c) {
    c = c || {};
    const valid = (v, n) => Number.isInteger(v) && v >= 0 && v < n;
    return { w: valid(c.w, 3) ? c.w : DEFAULT_CFG.w, r: valid(c.r, 4) ? c.r : DEFAULT_CFG.r, t: valid(c.t, 3) ? c.t : DEFAULT_CFG.t };
  }

  function pushLog(s, t0, t1) {
    s.log.unshift({ r: s.round, txt: [t0, t1 === undefined ? t0 : t1] });
    if (s.log.length > 80) s.log.length = 80;
  }
  const logBy = (s, fn) => pushLog(s, fn(0), fn(1));
  const logTo = (s, side, txt) => pushLog(s, side === 0 ? txt : null, side === 1 ? txt : null);

  /* ---------- 创建对局 ---------- */
  function create(opt) {
    const mode = opt.mode || 'formal';
    const seed = opt.seed >>> 0 || 1;
    const s = {
      v: 2,
      id: opt.id || '',
      mode,
      pool: POOLS[opt.pool] ? opt.pool : 'classic',
      matchNo: opt.matchNo || 0,
      rounds: opt.rounds || (mode === 'training' ? 2 : 5),
      seed,
      rng: seed,
      uid: 0,
      round: 1,
      phase: 'draft',
      seq: 1,
      teams: opt.teams.map((t) => ({
        id: t.id || '',
        name: String(t.name || '队伍'),
        cfg: mode === 'training' ? Object.assign({}, DEFAULT_CFG) : normCfg(t.cfg),
        atk: [], def: [], trk: [], discard: [], active: [],
        off: 1, score: 0, wins: 0, defOk: 0, mit: 0,
        cand: null, fixedId: '', bonus: null, sel: null, lock: null, intel: null, threat: null,
      })),
      reveal: null,
      result: null,
      trick: null,
      history: [],
      log: [],
      deals: [],
      actions: [],
      final: null,
    };
    deal(s);
    pushLog(s, '双方网站、公开风险及战术牌组已锁定，第 1 轮发牌完成。');
    return s;
  }

  /* ---------- 发牌（第三章：同源候选序列，按战术截取） ---------- */
  // 扩展卡池：防御候选里保证有解法——从所有战术都看得到的攻击候选前缀里抽几种，放入它们的完全防御
  function assisted(s, P, a, first) {
    const want = [];
    for (const ak of shuffle(s, [...new Set(a.slice(0, first ? 4 : 2))])) {
      if (want.length >= (first ? 2 : 1)) break;
      const opts = CARDS[ak].stop.filter((d) => P.def.includes(d) && !want.includes(d));
      if (opts.length) want.push(pick(s, opts));
    }
    const fill = shuffle(s, P.def.filter((d) => !want.includes(d)));
    const out = first ? [fill.shift()] : []; // 首轮第 1 位会被各队的网站保底防御占用
    out.push(...want);
    while (first && out.length < 4 && fill.length) out.push(fill.shift()); // 首轮前 4 位互不相同
    while (out.length < (first ? 6 : 4)) out.push(pick(s, P.def));
    return out;
  }

  function deal(s) {
    const P = poolOf(s);
    const first = s.round === 1;
    const third = s.round === 3;
    const a = series(s, P.normal, first ? 6 : 4, first ? 3 : 0);
    const common = {
      round: s.round,
      a,
      d: P.assist ? assisted(s, P, a, first) : series(s, P.def, first ? 6 : 4, first ? 4 : 0),
      t: first || third ? series(s, P.trk, 2, 2) : [],
      high: third ? pick(s, P.high) : '',
      bonus: first ? pick(s, P.normal) : '',
    };
    s.deals.push(common); // 保存完整候选记录以便复核
    s.teams.forEach((tm) => {
      const tac = TACTICS[tm.cfg.t];
      const [na, nd] = first ? tac.init : tac.later;
      const a = common.a.slice(0, na);
      const d = common.d.slice(0, nd);
      if (first) d[0] = WEBSITES[tm.cfg.w].fixed; // 保底防御占用一个初始防御候选位
      if (third) a[0] = common.high; // 第 3 轮唯一 3 级攻击候选（占正常候选名额）
      tm.cand = { a: a.map((k) => mk(s, k)), d: d.map((k) => mk(s, k)), t: common.t.map((k) => mk(s, k)) };
      tm.fixedId = first ? tm.cand.d[0].id : '';
      tm.sel = { a: [], d: first ? [tm.fixedId] : [], t: [] };
      tm.bonus = first && tm.cfg.r ? mk(s, common.bonus) : null; // 公开风险奖励：普通或进阶攻击
    });
  }

  function limits(s) {
    const first = s.round === 1;
    return { a: first ? 3 : 1, d: first ? 3 : 1, t: first || s.round === 3 ? 1 : 0 };
  }

  function activeFor(s, tm, a) {
    if (!a) return null;
    return tm.active.find((z) => eff(z.c.k, a.k) === 2 && z.until >= s.round) || null;
  }

  function legalTrick(me, op, k) {
    if (k === 't1') return op.def.length > 0;
    if (k === 't2') return me.def.length > 0 && op.def.length > 0;
    if (k === 't3') return me.discard.length > 0;
    if (k === 't4') return !!op.atk && op.atk.length > 0;
    return false;
  }

  /* ---------- 提交操作（校验 + 锁定，不推进阶段） ---------- */
  function cleanSel(a) {
    const f = (x) => (Array.isArray(x) ? x.filter((v) => typeof v === 'string').slice(0, 12) : []);
    return { a: f(a.a), d: f(a.d), t: f(a.t) };
  }

  function checkDraft(s, tm, sel) {
    const l = limits(s);
    for (const g of ['a', 'd', 't']) {
      const ids = sel[g];
      if (new Set(ids).size !== ids.length) return '不能重复选择同一张卡';
      if (!ids.every((id) => byId(tm.cand[g], id))) return '所选卡牌不在候选中';
      if (ids.length !== l[g]) return `需要保留 ${l[g]} 张${GROUP_NAME[g]}牌`;
    }
    if (s.round === 1 && !sel.d.includes(tm.fixedId)) return '网站保底防御牌必须保留';
    return '';
  }

  function act(s, side, a) {
    if (!a || typeof a !== 'object') return fail('无效操作');
    if (s.phase === 'end') return fail('本场已结束');
    const tm = s.teams[side];
    const op = s.teams[1 - side];
    if (!tm || !op) return fail('无效队伍');
    if (a.seq !== undefined && a.seq !== s.seq) return fail('阶段已变化，请以最新界面为准');

    if (a.kind === 'select') {
      // 锁牌前的选择：仅本队可见，用于选牌超时时“在未完成的类别中随机补足”
      if (s.phase !== 'draft' || tm.lock) return fail('当前不能调整选牌');
      const sel = cleanSel(a);
      const l = limits(s);
      for (const g of ['a', 'd', 't']) sel[g] = [...new Set(sel[g])].filter((id) => byId(tm.cand[g], id)).slice(0, l[g]);
      if (s.round === 1 && !sel.d.includes(tm.fixedId)) sel.d = [tm.fixedId].concat(sel.d).slice(0, l.d);
      tm.sel = sel;
      return ok({ quiet: true });
    }

    if (tm.lock) return fail(tm.lock.auto ? '本阶段无需操作' : '本阶段已锁定，不能重复提交');
    const expect = s.phase === 'result' ? 'ready' : s.phase;
    if (a.kind !== expect) return fail('当前不是该阶段，不能跨阶段出牌');

    switch (s.phase) {
      case 'draft': {
        const sel = cleanSel(a);
        const e = checkDraft(s, tm, sel);
        if (e) return fail(e);
        tm.lock = { sel };
        break;
      }
      case 'attack':
        if (a.pass) tm.lock = { pass: true };
        else if (byId(tm.atk, a.id)) tm.lock = { id: a.id };
        else return fail('该攻击牌不在手牌中');
        break;
      case 'defense':
        if (a.pass) tm.lock = { pass: true };
        else if (a.id === 'off') {
          if (!tm.off) return fail('紧急断网本场已使用');
          tm.lock = { off: true };
        } else if (byId(tm.def, a.id)) tm.lock = { id: a.id };
        else return fail('该防御牌不在手牌中');
        break;
      case 'result':
        tm.lock = { ready: true };
        break;
      case 'trick': {
        if (a.pass) {
          tm.lock = { pass: true };
          break;
        }
        const c = byId(tm.trk, a.id);
        if (!c) return fail('该锦囊不在手牌中');
        if (!legalTrick(tm, op, c.k)) return fail('当前不满足该锦囊的发动条件');
        if (c.k === 't2' && !byId(tm.def, a.target)) return fail('请选择要交换的己方防御牌');
        if (c.k === 't3' && !byId(tm.discard, a.target)) return fail('请选择要恢复的防御牌');
        tm.lock = { id: c.id, target: c.k === 't1' ? '' : a.target };
        break;
      }
      default:
        return fail('当前阶段不能操作');
    }
    s.actions.push({ seq: s.seq, round: s.round, phase: s.phase, side, lock: tm.lock });
    return ok();
  }

  const isReady = (s) => s.phase !== 'end' && s.teams.every((tm) => !!tm.lock);

  // 无需决策的一方自动锁定：未受攻击、持续防御自动生效、无锦囊/攻击可用
  function autoLock(s) {
    s.teams.forEach((tm, i) => {
      if (tm.lock || s.phase === 'end') return;
      if (s.phase === 'defense') {
        const inc = s.reveal.atk[1 - i];
        if (!inc) tm.lock = { auto: 'none' };
        else if (activeFor(s, tm, inc)) tm.lock = { auto: 'active' };
      } else if (s.phase === 'trick') {
        if (!tm.trk.length) tm.lock = { pass: true, auto: 'empty' };
      } else if (s.phase === 'attack') {
        if (!tm.atk.length) tm.lock = { pass: true, auto: 'empty' };
      }
    });
  }

  /* ---------- 阶段结算 ---------- */
  function fillDraft(s, tm) {
    const l = limits(s);
    const base = tm.sel || { a: [], d: [], t: [] };
    const sel = { a: base.a.slice(), d: base.d.slice(), t: base.t.slice() };
    if (s.round === 1 && !sel.d.includes(tm.fixedId)) sel.d.unshift(tm.fixedId);
    for (const g of ['a', 'd', 't']) {
      for (const c of shuffle(s, tm.cand[g])) {
        if (sel[g].length >= l[g]) break;
        if (!sel[g].includes(c.id)) sel[g].push(c.id);
      }
      sel[g] = sel[g].slice(0, l[g]);
    }
    return sel;
  }

  function resolveDraft(s) {
    s.teams.forEach((tm, i) => {
      if (!tm.lock || !tm.lock.sel) {
        tm.lock = { sel: fillDraft(s, tm), timeout: true };
        logTo(s, i, '选牌超时：系统已在未完成的类别中随机补足。');
      }
      const sel = tm.lock.sel;
      tm.atk.push(...tm.cand.a.filter((c) => sel.a.includes(c.id)));
      tm.def.push(...tm.cand.d.filter((c) => sel.d.includes(c.id)));
      tm.trk.push(...tm.cand.t.filter((c) => sel.t.includes(c.id)));
      if (tm.bonus) {
        tm.atk.push(tm.bonus);
        logTo(s, i, `公开风险奖励：获得 ${nameOf(tm.bonus.k)}。`);
      }
      tm.cand = null;
      tm.sel = null;
      tm.fixedId = '';
      tm.bonus = null;
    });
    s.trick = null;
    pushLog(s, `第 ${s.round} 轮选牌结束，双方进入攻击阶段。`);
  }

  function resolveAttack(s) {
    const atk = s.teams.map((tm) => (tm.lock.id ? pull(tm.atk, tm.lock.id) : null));
    const how = s.teams.map((tm) => (tm.lock.id ? 'card' : tm.lock.timeout ? 'timeout' : 'pass'));
    s.reveal = { round: s.round, atk, how };
    logBy(s, (i) => `攻击揭晓：己方 ${atk[i] ? nameOf(atk[i].k) : '未攻击'}；对手 ${atk[1 - i] ? nameOf(atk[1 - i].k) : '未攻击'}。`);
  }

  // 单方向结算：attacker i → defender 1-i（第七章计分表）
  function direction(s, i) {
    const dt = s.teams[1 - i];
    const a = s.reveal.atk[i];
    const how = s.reveal.how[i];
    const lock = dt.lock || {};
    if (!a) return { card: null, kind: 'none', atk: -1, def: 0, desc: how === 'timeout' ? '攻击超时' : '主动不攻击' };
    const card = pub(a);
    const live = activeFor(s, dt, a);
    if (live) {
      dt.defOk++;
      return { card, kind: 'active', atk: 0, def: 1, defCard: pub(live.c), until: live.until, desc: '持续防御自动生效' };
    }
    if (lock.off && dt.off) {
      dt.off = 0;
      return { card, kind: 'off', atk: 0, def: -1, desc: '紧急断网' };
    }
    const used = lock.id ? pull(dt.def, lock.id) : null;
    const e = used ? eff(used.k, a.k) : 0;
    if (e === 2) {
      dt.defOk++;
      const sustain = CARDS[used.k].dur === 2;
      if (sustain) dt.active.push({ c: used, until: s.round + 1 });
      else dt.discard.push(used);
      return { card, kind: 'block', atk: 0, def: 1, defCard: pub(used), sustain, until: sustain ? s.round + 1 : 0, desc: sustain ? '防御成功 · 持续至下一轮' : '防御成功' };
    }
    if (used) dt.discard.push(used); // 缓解或错误防御同样消耗，且不建立持续状态
    const power = CARDS[a.k].power;
    if (e === 1) {
      dt.mit = (dt.mit || 0) + 1; // v1 存档没有 mit 字段
      const dmg = power - 1; // 部分缓解：伤害减 1，不加分，也不触发公开风险
      return { card, kind: 'mitigate', atk: dmg, def: -dmg, defCard: pub(used), desc: dmg ? '部分缓解 · 伤害减 1' : '部分缓解 · 未造成损失' };
    }
    const risk = RISKS[dt.cfg.r].atk === a.k ? 1 : 0;
    const why = used ? '错误防御' : lock.timeout ? '防御超时' : '放弃防御';
    return { card, kind: 'hit', atk: power, def: -power - risk, defCard: pub(used), risk, why, desc: '攻击命中 · ' + why + (risk ? ' · 公开风险 −1' : '') };
  }

  function resolveDefense(s) {
    // 两个方向基于同一轮冻结快照：每个方向只改动各自防御方的状态，互不影响
    const dirs = [direction(s, 0), direction(s, 1)];
    const p = [dirs[0].atk + dirs[1].def, dirs[1].atk + dirs[0].def];
    s.teams[0].score += p[0];
    s.teams[1].score += p[1];
    const win = p[0] > p[1] ? 0 : p[0] < p[1] ? 1 : -1;
    if (win >= 0) s.teams[win].wins++;
    s.result = { round: s.round, dirs, p, win };
    s.history.push({ r: s.round, p, win, atk: dirs.map((d) => (d.card ? d.card.k : null)), kinds: dirs.map((d) => d.kind) });
    logBy(s, (i) => `攻防结算：己方 ${sign(p[i])}，对手 ${sign(p[1 - i])}。`);
    s.teams.forEach((tm, i) => {
      if (tm.wins === 3 && win === i) logBy(s, (j) => (j === i ? '已取得三轮胜利，锁定本场胜局（仍须打满全部轮次）。' : '对手已取得三轮胜利，锁定本场胜局（仍须打满全部轮次）。'));
    });
  }

  function resolveTricks(s) {
    const L = s.teams.map((tm) => tm.lock || { pass: true });
    const C = s.teams.map((tm, i) => (L[i].id ? byId(tm.trk, L[i].id) : null));
    const K = C.map((c) => (c ? c.k : ''));
    const msg = [[], []];
    const fx = [[], []];
    const consume = (i) => pull(s.teams[i].trk, C[i].id);
    const exchange = (A, x, B, y) => {
      pull(A.def, x.id);
      pull(B.def, y.id);
      A.def.push(y);
      B.def.push(x);
    };

    // ① 资源交换
    if (K[0] === 't2' && K[1] === 't2') {
      const x = byId(s.teams[0].def, L[0].target);
      const y = byId(s.teams[1].def, L[1].target);
      if (x && y) {
        exchange(s.teams[0], x, s.teams[1], y);
        consume(0);
        consume(1);
        msg[0].push(`双方同时发动资源交换（只执行一次）：你的 ${nameOf(x.k)} 换为 ${nameOf(y.k)}。`);
        msg[1].push(`双方同时发动资源交换（只执行一次）：你的 ${nameOf(y.k)} 换为 ${nameOf(x.k)}。`);
        fx[0].push({ t: 'swap', who: 'both', give: x.k, get: y.k });
        fx[1].push({ t: 'swap', who: 'both', give: y.k, get: x.k });
      } else {
        [0, 1].forEach((i) => msg[i].push('资源交换目标无效，效果取消，锦囊保留。'));
      }
    } else {
      [0, 1].forEach((i) => {
        if (K[i] !== 't2') return;
        const me = s.teams[i];
        const op = s.teams[1 - i];
        const x = byId(me.def, L[i].target);
        const y = op.def.length ? pick(s, op.def) : null;
        if (!x || !y) {
          msg[i].push('资源交换目标无效，效果取消，锦囊保留。');
          fx[i].push({ t: 'cancel', who: 'me', k: 't2' });
          return;
        }
        exchange(me, x, op, y);
        consume(i);
        msg[i].push(`资源交换：以 ${nameOf(x.k)} 换得 ${nameOf(y.k)}。`);
        msg[1 - i].push(`对手发动资源交换：你的 ${nameOf(y.k)} 被换为 ${nameOf(x.k)}。`);
        fx[i].push({ t: 'swap', who: 'me', give: x.k, get: y.k });
        fx[1 - i].push({ t: 'swap', who: 'op', give: y.k, get: x.k });
      });
    }

    // ② 应急恢复（只从己方可恢复弃牌区取牌，不含仍在生效的持续状态）
    [0, 1].forEach((i) => {
      if (K[i] !== 't3') return;
      const me = s.teams[i];
      const d = pull(me.discard, L[i].target);
      if (!d) {
        msg[i].push('应急恢复目标无效，效果取消，锦囊保留。');
        fx[i].push({ t: 'cancel', who: 'me', k: 't3' });
        return;
      }
      me.def.push(d);
      consume(i);
      msg[i].push(`应急恢复：取回 ${nameOf(d.k)}。`);
      msg[1 - i].push('对手发动应急恢复。');
      fx[i].push({ t: 'recover', who: 'me', k: d.k });
      fx[1 - i].push({ t: 'recover', who: 'op' });
    });

    // ③ 情报侦察（在其他技能结束后执行）
    [0, 1].forEach((i) => {
      if (K[i] !== 't1') return;
      const op = s.teams[1 - i];
      if (!op.def.length) {
        msg[i].push('对手暂无防御手牌，情报侦察取消，锦囊保留。');
        fx[i].push({ t: 'cancel', who: 'me', k: 't1' });
        return;
      }
      const d = pick(s, op.def);
      s.teams[i].intel = { round: s.round, k: d.k };
      consume(i);
      msg[i].push(`情报侦察：发现对手持有 ${nameOf(d.k)}（仅己方可见）。`);
      msg[1 - i].push('对手发动情报侦察。');
      fx[i].push({ t: 'recon', who: 'me', k: d.k });
      fx[1 - i].push({ t: 'recon', who: 'op' });
    });

    // ④ 威胁情报（扩展卡池）：随机查看对手一张攻击手牌
    [0, 1].forEach((i) => {
      if (K[i] !== 't4') return;
      const op = s.teams[1 - i];
      if (!op.atk.length) {
        msg[i].push('对手暂无攻击手牌，威胁情报取消，锦囊保留。');
        fx[i].push({ t: 'cancel', who: 'me', k: 't4' });
        return;
      }
      const a = pick(s, op.atk);
      s.teams[i].threat = { round: s.round, k: a.k };
      consume(i);
      msg[i].push(`威胁情报：获悉对手持有 ${nameOf(a.k)}（仅己方可见）。`);
      msg[1 - i].push('对手发动威胁情报。');
      fx[i].push({ t: 'threat', who: 'me', k: a.k });
      fx[1 - i].push({ t: 'threat', who: 'op' });
    });

    if (!msg[0].length && !msg[1].length) pushLog(s, '双方未发动锦囊。');
    else [0, 1].forEach((i) => msg[i].forEach((m) => logTo(s, i, m)));
    s.trick = { round: s.round, msg, fx };
  }

  // 本轮结束：持续期满的防御进入可恢复弃牌区（不得提前回收）
  function endRound(s) {
    s.teams.forEach((tm, i) => {
      const expired = tm.active.filter((z) => z.until <= s.round);
      if (!expired.length) return;
      tm.active = tm.active.filter((z) => z.until > s.round);
      expired.forEach((z) => {
        tm.discard.push(z.c);
        logBy(s, (j) => `${j === i ? '己方' : '对手'}持续防御「${nameOf(z.c.k)}」到期，进入可恢复弃牌区。`);
      });
    });
  }

  function finish(s) {
    const [A, B] = s.teams;
    const win = A.wins > B.wins ? 0 : A.wins < B.wins ? 1 : A.score > B.score ? 0 : A.score < B.score ? 1 : -1;
    const scored = s.mode !== 'training';
    const bonus = [scored && win === 0 ? 3 : 0, scored && win === 1 ? 3 : 0];
    s.final = {
      win,
      scored,
      base: [A.score, B.score],
      bonus,
      total: [A.score + bonus[0], B.score + bonus[1]],
      wins: [A.wins, B.wins],
      defOk: [A.defOk, B.defOk],
      mit: [A.mit || 0, B.mit || 0],
    };
    // 场次结束：清除手牌、候选、弃牌和持续状态；比赛记录由 history / final 保留。
    // 断网剩余次数保留（与 v0.1 一致），结束页和大屏据此如实显示本场是否用过断网；下一场会重新建局、重置为 1 次。
    s.teams.forEach((tm) => {
      tm.atk = [];
      tm.def = [];
      tm.trk = [];
      tm.discard = [];
      tm.active = [];
      tm.cand = null;
      tm.intel = null;
      tm.threat = null;
    });
    s.phase = 'end';
    logBy(s, (i) => (win < 0 ? '本场平局。' : win === i ? '本场胜利！' : '本场落败。'));
  }

  // 推进一个阶段：未提交者按超时规则处理（选牌随机补足、攻击/防御/锦囊视为超时）
  function step(s) {
    if (s.phase === 'end') return s;
    const from = s.phase;
    s.teams.forEach((tm) => {
      if (tm.lock || from === 'draft') return;
      tm.lock = from === 'result' ? { ready: true, timeout: true } : { pass: true, timeout: true };
    });
    switch (from) {
      case 'draft':
        resolveDraft(s);
        s.phase = 'attack';
        break;
      case 'attack':
        resolveAttack(s);
        s.phase = 'defense';
        break;
      case 'defense':
        resolveDefense(s);
        s.phase = 'result';
        break;
      case 'result':
        if (s.round >= s.rounds) finish(s);
        else s.phase = 'trick';
        break;
      case 'trick':
        resolveTricks(s);
        endRound(s);
        s.round++;
        s.reveal = null;
        s.result = null;
        deal(s);
        s.phase = 'draft';
        pushLog(s, `第 ${s.round} 轮开始补牌。`);
        break;
    }
    s.seq++;
    s.teams.forEach((tm) => (tm.lock = null));
    autoLock(s);
    return s;
  }

  /* ---------- 视图：只返回当前队伍有权看到的信息 ---------- */
  function orientDir(d) {
    return d ? JSON.parse(JSON.stringify(d)) : null;
  }

  function view(s, side) {
    const me = s.teams[side];
    const op = s.teams[1 - side];
    const flip = (arr) => [arr[side], arr[1 - side]];
    const winOf = (w) => (w < 0 ? 'tie' : w === side ? 'me' : 'op');
    let cover = null;
    if (s.phase === 'defense' && s.reveal && s.reveal.atk[1 - side]) {
      const live = activeFor(s, me, s.reveal.atk[1 - side]);
      if (live) cover = { k: live.c.k, until: live.until };
    }
    return {
      id: s.id,
      mode: s.mode,
      pool: s.pool || 'classic',
      rounds: s.rounds,
      round: s.round,
      phase: s.phase,
      seq: s.seq,
      matchNo: s.matchNo,
      limits: limits(s),
      me: {
        name: me.name,
        cfg: me.cfg,
        score: me.score,
        wins: me.wins,
        defOk: me.defOk,
        off: me.off,
        atk: own(me.atk),
        def: own(me.def),
        trk: own(me.trk),
        discard: own(me.discard),
        active: me.active.map((z) => ({ k: z.c.k, until: z.until })),
        cand: me.cand ? { a: own(me.cand.a), d: own(me.cand.d), t: own(me.cand.t) } : null,
        fixedId: me.fixedId,
        bonus: pub(me.bonus),
        sel: me.sel,
        lock: me.lock,
        intel: me.intel,
        threat: me.threat || null,
        mit: me.mit || 0,
      },
      op: {
        name: op.name,
        cfg: op.cfg,
        score: op.score,
        wins: op.wins,
        off: op.off,
        active: op.active.map((z) => ({ k: z.c.k, until: z.until })),
        counts: { atk: op.atk.length, def: op.def.length, trk: op.trk.length, discard: op.discard.length },
        locked: !!op.lock,
        auto: !!(op.lock && op.lock.auto),
      },
      reveal: s.reveal ? { round: s.reveal.round, mine: pub(s.reveal.atk[side]), theirs: pub(s.reveal.atk[1 - side]), how: flip(s.reveal.how) } : null,
      cover,
      result: s.result
        ? { round: s.result.round, out: orientDir(s.result.dirs[side]), in: orientDir(s.result.dirs[1 - side]), my: s.result.p[side], op: s.result.p[1 - side], win: winOf(s.result.win) }
        : null,
      trick: s.trick ? { round: s.trick.round, msg: s.trick.msg[side], fx: s.trick.fx[side] } : null,
      history: s.history.map((h) => ({ r: h.r, my: h.p[side], op: h.p[1 - side], win: winOf(h.win), myAtk: h.atk[side], opAtk: h.atk[1 - side] })),
      final: s.final
        ? { win: winOf(s.final.win), scored: s.final.scored, base: flip(s.final.base), bonus: flip(s.final.bonus), total: flip(s.final.total), wins: flip(s.final.wins), defOk: flip(s.final.defOk), mit: flip(s.final.mit || [0, 0]) }
        : null,
      log: s.log.filter((e) => e.txt[side]).map((e) => ({ r: e.r, txt: e.txt[side] })),
    };
  }

  // 大屏 / 后台公开视图：不含任何私有牌面与选择
  function publicView(s) {
    return {
      id: s.id,
      mode: s.mode,
      pool: s.pool || 'classic',
      rounds: s.rounds,
      round: s.round,
      phase: s.phase,
      seq: s.seq,
      matchNo: s.matchNo,
      teams: s.teams.map((tm) => ({
        name: tm.name,
        cfg: tm.cfg,
        score: tm.score,
        wins: tm.wins,
        off: tm.off,
        active: tm.active.map((z) => ({ k: z.c.k, until: z.until })),
        counts: { atk: tm.atk.length, def: tm.def.length, trk: tm.trk.length },
        locked: !!tm.lock,
      })),
      history: s.history.map((h) => ({ r: h.r, p: h.p, win: h.win, atk: h.atk, kinds: h.kinds })),
      final: s.final,
    };
  }

  /* ---------- AI（离线人机 / 演示）：按知识库挑牌 ---------- */
  const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)]; // AI 自身决策不消耗对局随机序列
  function aiAct(s, side) {
    const me = s.teams[side];
    const op = s.teams[1 - side];
    if (me.lock || s.phase === 'end') return null;
    const P = poolOf(s);
    const riskK = RISKS[op.cfg.r].atk;
    const reach = (k) => P.normal.concat(P.high).reduce((n, a) => n + eff(k, a), 0); // 覆盖面：完全 2 分、缓解 1 分
    switch (s.phase) {
      case 'draft': {
        const l = limits(s);
        const c = me.cand;
        const pw = (z) => CARDS[z.k].power;
        const aa = c.a.slice().sort((x, y) => (s.round === 3 ? pw(y) - pw(x) : (y.k === riskK ? 2 : 0) + pw(y) - ((x.k === riskK ? 2 : 0) + pw(x))));
        const have = (k) => (me.def.some((z) => z.k === k) ? 1 : 0);
        const seen = c.a.map((z) => z.k); // 对手的攻击候选是同一序列的前缀
        const worth = (z) => seen.reduce((n, a) => n + eff(z.k, a) * 2, 0) + reach(z.k) * 0.3 - have(z.k) * 3 + Math.random();
        const rest = c.d.filter((z) => z.id !== me.fixedId).sort((x, y) => worth(y) - worth(x));
        const dd = s.round === 1 ? c.d.filter((z) => z.id === me.fixedId).concat(rest) : rest;
        return { kind: 'draft', a: aa.slice(0, l.a).map((z) => z.id), d: dd.slice(0, l.d).map((z) => z.id), t: l.t ? [rnd(c.t).id] : [] };
      }
      case 'attack': {
        const known = me.intel ? me.intel.k : '';
        const ranked = me.atk
          .map((c) => ({ c, r: CARDS[c.k].power * 2 + (c.k === riskK ? 2 : 0) - (activeFor(s, op, c) ? 9 : 0) - eff(known, c.k) * 1.5 + Math.random() * 0.5 }))
          .sort((x, y) => y.r - x.r);
        return ranked.length ? { kind: 'attack', id: ranked[0].c.id } : { kind: 'attack', pass: true };
      }
      case 'defense': {
        const inc = s.reveal.atk[1 - side];
        const best = me.def.map((z) => ({ z, e: eff(z.k, inc.k) })).filter((x) => x.e).sort((x, y) => y.e - x.e)[0];
        if (best && best.e === 2) return { kind: 'defense', id: best.z.id };
        const power = CARDS[inc.k].power;
        const risky = RISKS[me.cfg.r].atk === inc.k;
        if (me.off && (power >= 3 || (!best && (power >= 2 || risky)))) return { kind: 'defense', id: 'off' };
        if (best) return { kind: 'defense', id: best.z.id };
        return { kind: 'defense', pass: true };
      }
      case 'result':
        return { kind: 'ready' };
      case 'trick': {
        const c = me.trk.find((x) => legalTrick(me, op, x.k) && (x.k === 't3' || s.round >= 2));
        if (!c) return { kind: 'trick', pass: true };
        const target = c.k === 't2' ? rnd(me.def).id : c.k === 't3' ? rnd(me.discard).id : '';
        return { kind: 'trick', id: c.id, target };
      }
    }
    return null;
  }

  /* ---------- 原 demo「继续聊天中第 2 轮」示例残局 ---------- */
  function scenario(name) {
    if (name !== 'demo-r2') return null;
    const s = create({ mode: 'ai', pool: 'classic', seed: 20261210, teams: [{ name: '你', cfg: { w: 0, r: 0, t: 1 } }, { name: 'AI', cfg: { w: 1, r: 2, t: 1 } }] });
    const m = (k) => mk(s, k);
    const [p, b] = s.teams;
    Object.assign(p, { atk: ['a2', 'a3'].map(m), def: ['d4', 'd1'].map(m), discard: ['d3'].map(m), trk: [], score: -2, wins: 0, defOk: 0, intel: { round: 1, k: 'd2' } });
    Object.assign(b, { atk: ['a2', 'a3', 'a4'].map(m), def: ['d2', 'd4'].map(m), discard: ['d1'].map(m), trk: ['t3'].map(m), score: 3, wins: 1, defOk: 1 });
    s.round = 2;
    s.history = [{ r: 1, p: [-2, 3], win: 1, atk: ['a1', 'a4'], kinds: ['block', 'hit'] }];
    s.log = [
      { r: 1, txt: ['情报侦察：发现对手持有 TLS 加密传输。', null] },
      { r: 1, txt: ['钓鱼被抵御；多因素认证未能抵御越权访问。', null] },
    ];
    s.teams.forEach((tm) => {
      tm.cand = { a: ['a4', 'a3', 'a1'].map(m), d: ['d2', 'd3', 'd6'].map(m), t: [] };
      tm.fixedId = '';
      tm.sel = { a: [], d: [], t: [] };
      tm.bonus = null;
      tm.lock = null;
    });
    s.deals = [{ round: 2, scenario: 'demo-r2', a: ['a4', 'a3', 'a1'], d: ['d2', 'd3', 'd6'] }];
    return s;
  }

  return {
    KB, CARDS, POOLS, POOL_KEYS, WEBSITES, RISKS, TACTICS, TIMING, DEFAULT_CFG, PHASE_NAMES, DISCONNECT_NOTE,
    nameOf, sign, normCfg, limits, legalTrick, activeFor, eff, poolOf,
    create, act, step, isReady, autoLock, view, publicView, aiAct, scenario,
  };
});
