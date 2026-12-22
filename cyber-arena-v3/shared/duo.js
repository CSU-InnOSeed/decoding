/*
 * CYBER ARENA · 2V2 组队攻防规则引擎（v3.1 保卫服务器）
 * 每队两名队员，各操控一名角色，共同守护本队的一台服务器；攻击、防御仍按 shared/kb.js 攻防知识库判定（完全防御 / 部分缓解 / 命中）。
 * 与经典赛制（shared/engine.js）共用卡牌表、卡池和克制关系；状态同样是可 JSON 序列化的普通对象，
 * 服务器权威判定，浏览器离线人机练习也用它。
 *
 * 联机开局先同时选角。双方仅看得到对手的确认进度，四人确认或超时后揭晓阵容并发牌。
 * 服务器血量 = 两名角色的防线值之和。每轮四个阶段（四名队员同时操作，统一计时）：
 *   抽卡：从第 2 轮起，每名队员翻开 3 张候选（R / SR / SSR），选 1 张收入手牌；第 1 轮按角色风格直接发牌；
 *   攻击：每名队员出 1 张攻击牌，选择攻击方式和突破口，或不攻击；伤害打在对方服务器上；
 *   防御：双方攻击揭晓后，每名队员部署 1 张防御牌，守住自己或队友那一路（掩护）；
 *         Web 应用防火墙会在服务器前立起一堵墙，两路都护住，持续两轮；
 *   结算：逐条判定，扣减服务器血量；勒索软件、供应链投毒、DDoS 命中后还会在之后几轮继续扣血，可部署对口防御或使用应急响应清除。
 * 每名队员开局有 3 点算力，从第 2 轮起每轮补 2 点，上限 5 点。锁定攻击时按强度扣除，普通防御、紧急断网和不攻击免费。
 * 两人不能连续两轮集火同一名对手。只有一人攻击该目标仍可出牌，仅当对方存活角色少于两名时解除限制，与设备和座位数无关。
 * 防御牌的完全防御与部分缓解提示可由管理台单独控制，默认跟随原克制提示，赛后始终显示。
 * 正面突破按原强度出牌，隐蔽渗透隐藏牌名，横向移动分路攻击且不参与集火。后两种方式额外消耗 1 点算力。
 * 功能牌默认每人每轮补一张，最多三张。发放规则和各牌权重按开局时的设置执行。在对应阶段锁定前可以连续使用，立即生效，当轮结算后公开。
 * 打满轮数或一方服务器血量归零即结束：服务器先宕机的一方落败，其次比剩余血量，再比得分。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.ArenaDuo = factory(root.ArenaEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const CARDS = E.CARDS;
  const eff = E.eff;
  const POOLS = E.POOLS;
  const poolOf = (s) => POOLS[s.pool] || POOLS.extended;

  /* ---------- 角色：形象取自 8 张角色卡，界面只用称号，不出现任何 AI 名字 ---------- */
  // style 决定防线值和首轮手牌；skill 来自经典赛制里该角色的职责（kb.js 的 CAST，仅内部对照）。
  const ROLE_STYLES = {
    atk: { name: '进攻型', hp: 8, init: [3, 2] },
    mid: { name: '均衡型', hp: 9, init: [2, 2] }, // 首轮再随机多 1 张攻击或防御
    def: { name: '防守型', hp: 10, init: [2, 3] },
  };
  /* ---------- 攻击方式与功能牌。来源说明术语，算力和伤害为游戏规则。 ---------- */
  const STYLES = {
    direct: { key: 'direct', name: '正面突破', extra: 0, desc: '按原强度攻击选中的一路。', src: [] },
    covert: {
      key: 'covert', name: '隐蔽渗透', extra: 1, desc: '防御阶段隐藏攻击牌名，除非对方使用威胁情报。结算时公开。',
      src: [{ name: 'MITRE ATT&CK TA0005 · Stealth', url: 'https://attack.mitre.org/tactics/TA0005/' }],
    },
    lateral: {
      key: 'lateral', name: '横向移动', extra: 1, desc: '攻击所有存活角色，每路强度减 1，至少为 1。不参与集火，持续效果只留一次。',
      src: [{ name: 'MITRE ATT&CK TA0008 · Lateral Movement', url: 'https://attack.mitre.org/tactics/TA0008/' }],
    },
  };
  // 旧版选角页仍用 STYLES[角色类型]。兼容这些读取，遍历时只列出攻击方式。
  const STYLE_KEYS = Object.keys(STYLES);
  for (const [k, v] of Object.entries(ROLE_STYLES)) Object.defineProperty(STYLES, k, { value: v });

  const FUN_MAX = 3;
  const FUNCS = {
    scan: {
      id: 'FUN-01', name: '端口扫描', en: 'Port Scanning', cost: 1, phase: 'attack', target: 'op',
      desc: '本轮全队可查看一名对手手里的全部防御牌。', src: [{ name: 'MITRE ATT&CK T1046 · Network Service Discovery', url: 'https://attack.mitre.org/techniques/T1046/' }],
    },
    boost: {
      id: 'FUN-02', name: '权限提升', en: 'Privilege Escalation', cost: 1, phase: 'attack', target: 'none',
      desc: '本轮攻击在防御判定后伤害加 1。完全挡住时无效，横向移动只加第一路。每人每轮限一次。', src: [{ name: 'MITRE ATT&CK TA0004 · Privilege Escalation', url: 'https://attack.mitre.org/tactics/TA0004/' }],
    },
    intel: {
      id: 'FUN-03', name: '威胁情报', en: 'Threat Intelligence', cost: 1, phase: 'defense', target: 'none',
      desc: '本轮全队看清隐蔽攻击牌名。除非管理台设置为始终隐藏，同时显示防御牌克制提示。', src: [{ name: 'NIST SP 800-150 · Guide to Cyber Threat Information Sharing', url: 'https://csrc.nist.gov/pubs/sp/800/150/final' }],
    },
    trap: {
      id: 'FUN-04', name: '蜜罐诱捕', en: 'Honeypot', cost: 2, phase: 'defense', target: 'me',
      desc: '所选一路本轮首次受到的攻击伤害减 1，最低为 0。每路每轮限一个。', src: [{ name: 'MITRE D3FEND D3-DE · Decoy Environment', url: 'https://d3fend.mitre.org/technique/d3f%3ADecoyEnvironment/' }],
    },
    ir: {
      id: 'FUN-05', name: '应急响应', en: 'Incident Response', cost: 2, phase: 'defense', target: 'none',
      desc: '立即清除己方服务器上最早留下的一个持续效果。', src: [{ name: 'NIST SP 800-61 Rev. 3 · Incident Response Recommendations and Considerations for Cybersecurity Risk Management: A CSF 2.0 Community Profile', url: 'https://csrc.nist.gov/pubs/sp/800/61/r3/final' }],
    },
  };
  const FUNC_KEYS = Object.keys(FUNCS);
  const FUNC_DEFAULT = { on: true, per: 1, max: FUN_MAX, from: 1, w: { scan: 1, boost: 1, intel: 1, trap: 1, ir: 1 } };

  // 每场对局单独保存一份规则，权重也复制，避免后台修改影响进行中的房间。
  function normFuncs(x) {
    const d = FUNC_DEFAULT;
    const int = (v, lo, hi, fallback) => {
      if (typeof v === 'string' && v.trim()) v = Number(v);
      return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.trunc(v))) : fallback;
    };
    const w = {};
    for (const k of FUNC_KEYS) w[k] = int(x?.w?.[k], 0, 5, d.w[k]);
    return {
      on: typeof x?.on === 'boolean' ? x.on : d.on,
      per: int(x?.per, 0, 3, d.per),
      max: int(x?.max, 1, 5, d.max),
      from: int(x?.from, 1, 10, d.from),
      w,
    };
  }

  function funcRules(s) {
    const { on, per, max, from, w } = s.funcs || FUNC_DEFAULT;
    return { on, per, max, from, keys: FUNC_KEYS.filter((k) => w[k] > 0) };
  }

  const ROSTER = [
    {
      id: 'fox', name: '玄夜知狐', style: 'atk', hp: 9, role: '攻击担当',
      trait: ['聪慧', '安静', '灵敏'], motif: ['墨卷', '银铃', '狐尾'], colors: ['#e8e6e5', '#252527', '#4c587b'], quote: '',
      skill: { key: 'stealth', name: '潜入', desc: '从第 2 轮起每轮多补 1 张攻击牌；她的攻击遇到「部分缓解」时仍造成全额伤害，只有对口的完全防御才挡得住。' },
    },
    {
      id: 'dragon', name: '白龙司书', style: 'def', role: '防御担当',
      trait: ['沉静', '博学', '好奇'], motif: ['白龙', '云灵', '银纹'], colors: ['#f6f5f8', '#bcb4d7', '#cec5d2'], quote: '以云为卷，以知为光。',
      skill: { key: 'wing', name: '龙翼守护', desc: '她部署的防御牌同时守住两路。' },
    },
    {
      id: 'star', name: '幻星灵猫', style: 'mid', role: '攻守兼备',
      trait: ['灵巧', '多变', '好奇'], motif: ['星芒', '幻彩', '猫尾'], colors: ['#d4aff3', '#56509e', '#94cced'], quote: '',
      skill: { key: 'twin', name: '双子', desc: '从第 2 轮起，每轮多补 1 张牌，攻击、防御交替。' },
    },
    {
      id: 'sun', name: '暖阳学者', style: 'def', role: '知识讲解',
      trait: ['温和', '细腻', '审慎'], motif: ['书卷', '花饰', '暖阳'], colors: ['#f4dbc1', '#cc6433', '#4f3426'], quote: '在书页之间，也有温暖的光。',
      skill: { key: 'insight', name: '审慎研判', desc: '正式比赛中也为全队标出：哪张防御牌能完全防住或缓解来袭的攻击。' },
    },
    {
      id: 'moon', name: '月律奏者', style: 'mid', role: '暗处侦察',
      trait: ['清雅', '敏锐', '专注'], motif: ['月弧', '棱镜', '乐谱'], colors: ['#ede9f1', '#b1b2d6', '#393f63'], quote: '',
      skill: { key: 'scout', name: '情报侦察', desc: '每轮开始时，查看每名对手手里随机 2 张防御牌（全队可见），挑对手防不住的牌打。' },
    },
    {
      id: 'fan', name: '青岚雅士', style: 'mid', role: '注入与清洗',
      trait: ['从容', '通达', '温雅'], motif: ['折扇', '流苏', '青花'], colors: ['#f7f2ef', '#8c9ada', '#323e72'], quote: '',
      skill: { key: 'scrub', name: '流量清洗', desc: '她部署的防御牌即使不对口，也能把这一路受到的每次攻击伤害减 1（相当于部分缓解）。' },
    },
    {
      id: 'tide', name: '深海女仆', style: 'atk', role: '洪流与开源',
      trait: ['灵动', '亲切', '专注'], motif: ['海洋', '鲸尾', '浪花'], colors: ['#485179', '#8199c1', '#9ac8df'], quote: '与更深的海洋一起，看见更广阔的世界。',
      skill: { key: 'flood', name: '洪流', desc: '她和队友从同一路集火时，集火加成从 +1 提高到 +2。' },
    },
    {
      id: 'crown', name: '黑曜公主', style: 'atk', role: '暴力与断网',
      trait: ['张扬', '机敏', '无畏'], motif: ['王冠', '巨斧', '黑金'], colors: ['#ead0bb', '#762638', '#31282b'], quote: '',
      skill: { key: 'off', name: '紧急断网', desc: '每场一次：防御阶段切断自己或队友这一路的网络，本轮从这一路打来的攻击全部无效。断网牺牲可用性：本队 −1 分，被断网的队员下一轮不能攻击。' },
    },
  ];
  const BY_ID = {};
  ROSTER.forEach((c) => (BY_ID[c.id] = c));
  const DEFAULT_LINEUP = ['fox', 'dragon']; // 超时未选：攻击担当 + 防御担当
  const HAND_MAX = 4; // 每名队员攻击、防御手牌各最多 4 张
  const CP_START = 3;
  const CP_GAIN = 2;
  const CP_MAX = 5;
  const FOCUS = 1; // 集火：同一轮两名队员打同一目标，第二击 +1
  const OFF_COST = 1;
  const DRAW_N = 3; // 抽卡：每轮翻开 3 张候选，选 1 张
  // 2V2 的默认限时：一台设备可能要替两名队员各选牌和目标，比经典赛制宽松；每轮约 2 分钟（第 1 轮没有抽卡），仍在「每轮 3 分钟」以内
  const TIMING = { pick: 45, draw: 20, attack: 40, defense: 35, result: 25 };
  const PHASE_NAMES = { pick: '选择角色', draw: '抽卡 · 三选一', attack: '攻击 · 选突破口', defense: '防御部署', result: '攻防结算', end: '本场结束' };
  const SEAT_NAMES = ['队员 A', '队员 B'];

  const validCid = (cid) => typeof cid === 'string' && Object.hasOwn(BY_ID, cid);
  // 预填时保留空位，只有阵容揭晓或直接开局时才补齐。
  function prefill(x) {
    const ids = [0, 1].map((i) => Array.isArray(x) && validCid(x[i]) ? x[i] : '');
    if (ids[0] === ids[1]) ids[1] = '';
    return ids;
  }
  function normLineup(x) {
    const ids = prefill(x);
    for (let i = 0; i < 2; i++) if (!ids[i]) ids[i] = DEFAULT_LINEUP.concat(ROSTER.map((c) => c.id)).find((id) => !ids.includes(id));
    return ids;
  }

  /* ---------- 工具（随机数与经典赛制同一算法，状态存在 s.rng 里，可复核） ---------- */
  function rand(s) {
    let t = (s.rng = (s.rng + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const pick = (s, arr) => arr[Math.floor(rand(s) * arr.length)];
  const mk = (s, k) => ({ k, id: 'c' + ++s.uid });
  const byId = (arr, id) => (id ? arr.find((c) => c.id === id) || null : null);
  const pull = (arr, id) => {
    const i = arr.findIndex((c) => c.id === id);
    return i < 0 ? null : arr.splice(i, 1)[0];
  };
  const ok = (extra) => Object.assign({ ok: true }, extra);
  const fail = (err) => ({ ok: false, err });
  const own = (arr) => arr.map((c) => ({ k: c.k, id: c.id }));
  const nameOf = E.nameOf;
  const sign = E.sign;
  const skillOf = (ch) => (BY_ID[ch.cid] ? BY_ID[ch.cid].skill.key : '');
  const charName = (cid) => (BY_ID[cid] ? BY_ID[cid].name : '队员');
  const has = (tm, key) => tm.chars.some((c) => c.alive && skillOf(c) === key);
  const lineOf = (cid) => BY_ID[cid].hp || ROLE_STYLES[BY_ID[cid].style].hp; // 角色的防线值，两人相加就是服务器血量
  const isAtk = (k) => CARDS[k].type === 'attack';
  function costOf(k, style = 'direct') {
    if (!CARDS[k] || !isAtk(k)) return 0;
    return STYLE_KEYS.includes(style) ? CARDS[k].power + STYLES[style].extra : Infinity;
  }
  // 旧版对局从恢复时开始按初始算力计算，已经锁定的攻击不追扣。
  const cpOf = (ch) => ch.cp ?? CP_START;
  const fits = (ch, c) => (isAtk(c.k) ? ch.atk : ch.def).length < HAND_MAX;
  // 稀有度（抽卡光效和卡框用）：攻击按强度 1 / 2 / 3 → R / SR / SSR；
  // 防御按覆盖面打分：每个完全防御 2 分、部分缓解 1 分，持续到下一轮、立起墙体各 +2；≥6 为 SSR，≥4 为 SR
  const RANK = { R: 1, SR: 2, SSR: 3 };
  function rarity(k) {
    const c = CARDS[k];
    if (!c) return 'R';
    if (c.type === 'attack') return c.power >= 3 ? 'SSR' : c.power === 2 ? 'SR' : 'R';
    const v = (c.full || []).length * 2 + (c.part || []).length + (c.dur === 2 ? 2 : 0) + (c.stand ? 2 : 0);
    return v >= 6 ? 'SSR' : v >= 4 ? 'SR' : 'R';
  }

  function pushLog(s, t0, t1) {
    s.log.unshift({ r: s.round, txt: [t0, t1 === undefined ? t0 : t1] });
    if (s.log.length > 120) s.log.length = 120;
  }
  const logBy = (s, fn) => pushLog(s, fn(0), fn(1));
  const who = (s, side, seat, viewer) => `${side === viewer ? '己方' : '对手'}「${charName(s.teams[side].chars[seat].cid)}」`;

  /* ---------- 创建对局 ---------- */
  function setLineup(tm, ids) {
    tm.cfg = { chars: normLineup(ids) };
    tm.chars = tm.cfg.chars.map((cid, seat) => ({ seat, cid, max: lineOf(cid), alive: true, cp: CP_START, atk: [], def: [], fn: [], boost: false, offer: [], active: [], off: skillOf({ cid }) === 'off' ? 1 : 0, cut: 0, lock: null, aim: null }));
    const hp = tm.chars.reduce((n, ch) => n + ch.max, 0);
    tm.server = { hp, max: hp };
  }

  function create(opt) {
    const choosing = opt.pick === true;
    const mode = opt.mode || 'formal';
    const seed = opt.seed >>> 0 || 1;
    const s = {
      v: 2, // v2：保卫服务器 + 抽卡三选一 + 持续效果
      fmt: 'duo',
      defHint: opt.defHint || 'auto',
      funcs: normFuncs(opt.funcs),
      id: opt.id || '',
      mode,
      pool: POOLS[opt.pool] ? opt.pool : 'extended',
      matchNo: opt.matchNo || 0,
      rounds: opt.rounds || (mode === 'training' ? 3 : 5),
      seed,
      rng: seed,
      uid: 0,
      round: 1,
      phase: choosing ? 'pick' : 'attack',
      seq: 1,
      teams: opt.teams.map((t) => {
        const tm = {
          id: t.id || '',
          name: String(t.name || '队伍'),
          cfg: { chars: [] },
          score: 0, wins: 0, defOk: 0, mit: 0, cured: 0, dmg: 0,
          server: { hp: 0, max: 0 },
          status: [], // 服务器上的持续效果：文件加密、后门潜伏、流量冲击
          walls: [], // 立在服务器前的防火墙
          chars: [],
          intel: [], traps: [], removed: [], seeAll: false,
        };
        const ids = t.cfg?.chars;
        if (choosing) tm.pick = { cid: prefill(ids), ready: [false, false] };
        else setLineup(tm, ids);
        return tm;
      }),
      reveal: null,
      result: null,
      history: [],
      log: [],
      deals: [],
      actions: [],
      final: null,
    };
    if (choosing) {
      pushLog(s, '比赛开始，双方选择角色。');
      return s;
    }
    deal(s);
    beginAttack(s);
    pushLog(s, '双方阵容就位，服务器上线，第 1 轮发牌完成。');
    autoLock(s);
    return s;
  }

  /* ---------- 补牌与抽卡 ---------- */
  // 第 1 轮按角色风格直接发牌（先攻击、后防御）。从第 2 轮起改为抽卡：
  //   保底：哪类手牌空了，先直接补 1 张；「双子」「潜入」的额外补牌也直接发；
  //   然后每名队员翻开 3 张候选（攻击、防御、随机各一，顺序打乱），抽卡阶段选 1 张收入手牌；
  //   第 3 轮的攻击位保底一张 3 级攻击（沿用「第 3 轮每人一张 3 级攻击」）。
  // 扩展卡池的「辅助发牌」会参考对手手里的攻击，让防御位常有对口的牌。
  function defKey(s, ti, P) {
    const foes = [];
    s.teams[1 - ti].chars.forEach((f) => f.atk.forEach((z) => foes.push(z.k)));
    if (P.assist && foes.length && rand(s) < 0.6) {
      const opts = CARDS[pick(s, foes)].stop.filter((d) => P.def.includes(d));
      if (opts.length) return pick(s, opts);
    }
    return pick(s, P.def);
  }
  // 抽卡概率：每张候选先定稀有度（SSR 10%、SR 35%、R 55%），再从卡池里这一档的牌中抽；卡池没有这一档就换相邻档
  const RATES = [['SSR', 0.1], ['SR', 0.35], ['R', 0.55]];
  const NEAR = { SSR: ['SSR', 'SR', 'R'], SR: ['SR', 'R', 'SSR'], R: ['R', 'SR', 'SSR'] };
  function tierOf(s) {
    let r = rand(s);
    for (const [t, p] of RATES) {
      if (r < p) return t;
      r -= p;
    }
    return 'R';
  }
  function inTier(list, t) {
    for (const x of NEAR[t]) {
      const l = list.filter((k) => rarity(k) === x);
      if (l.length) return l;
    }
    return list;
  }
  const atkDraw = (s, P, t) => pick(s, inTier(P.normal.concat(P.high), t));
  function defDraw(s, ti, P, t) {
    const tm = s.teams[ti];
    // 辅助：服务器上有持续效果时，35% 概率直接给出能清除它的牌（离线备份、来源校验、流量清洗）
    if (P.assist && tm.status.length && rand(s) < 0.35) {
      const cures = P.def.filter((d) => tm.status.some((z) => eff(d, z.k) === 2));
      if (cures.length) return pick(s, cures);
    }
    const list = inTier(P.def, t);
    // 辅助发牌：这一档里有能完全防住对手手中攻击的，60% 概率从中抽
    if (P.assist && rand(s) < 0.6) {
      const foes = [];
      s.teams[1 - ti].chars.forEach((f) => f.atk.forEach((z) => foes.push(z.k)));
      const opts = list.filter((d) => foes.some((a) => eff(d, a) === 2));
      if (opts.length) return pick(s, opts);
    }
    return pick(s, list);
  }

  // 一组候选：攻击、防御、随机各一张，三张不重样，顺序打乱；第 3 轮攻击位保底 SSR（3 级攻击）
  function offerFor(s, ti, P) {
    const keys = [s.round === 3 ? pick(s, P.high) : atkDraw(s, P, tierOf(s)), defDraw(s, ti, P, tierOf(s))];
    for (let i = 0; i < 4; i++) {
      const t = tierOf(s);
      const k = rand(s) < 0.5 ? atkDraw(s, P, t) : defDraw(s, ti, P, t);
      if (!keys.includes(k) || i === 3) {
        keys.push(k);
        break;
      }
    }
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(rand(s) * (i + 1));
      [keys[i], keys[j]] = [keys[j], keys[i]];
    }
    return keys.map((k) => mk(s, k));
  }

  function deal(s) {
    const P = poolOf(s);
    const first = s.round === 1;
    const rec = { round: s.round, a: [], d: [], o: [], p: [] };
    const need = s.teams.map((tm) =>
      tm.chars.map((ch) => {
        const R = BY_ID[ch.cid];
        if (first) {
          const n = ROLE_STYLES[R.style].init.slice();
          if (R.style === 'mid') rand(s) < 0.5 ? n[0]++ : n[1]++;
          return n;
        }
        const n = [ch.atk.length ? 0 : 1, ch.def.length ? 0 : 1]; // 保底
        if (R.skill.key === 'twin') s.round % 2 ? n[0]++ : n[1]++;
        if (R.skill.key === 'stealth') n[0]++;
        return n;
      })
    );
    const give = (ti, ci, k) => {
      const ch = s.teams[ti].chars[ci];
      const hand = isAtk(k) ? ch.atk : ch.def;
      if (hand.length >= HAND_MAX) return;
      hand.push(mk(s, k));
      (isAtk(k) ? rec.a : rec.d).push([ti, ci, k]);
    };
    s.teams.forEach((tm, ti) => tm.chars.forEach((ch, ci) => { for (let i = 0; i < need[ti][ci][0]; i++) give(ti, ci, pick(s, P.normal)); }));
    s.teams.forEach((tm, ti) => tm.chars.forEach((ch, ci) => { for (let i = 0; i < need[ti][ci][1]; i++) give(ti, ci, defKey(s, ti, P)); }));
    if (!first)
      s.teams.forEach((tm, ti) =>
        tm.chars.forEach((ch, ci) => {
          ch.offer = offerFor(s, ti, P);
          rec.o.push([ti, ci, ch.offer.map((c) => c.k)]);
        })
      );
    // 功能牌独立发放，不占三选一的候选位或普通手牌上限。
    rec.fn = [];
    dealFuncs(s, rec);
    s.deals.push(rec);
  }

  function dealFuncs(s, rec) {
    const F = s.funcs || FUNC_DEFAULT; // 旧存档沿用原规则
    if (!F.on || !F.per || s.round < F.from) return;
    // 等权时继续从原列表抽取，同一种子下保持原发牌顺序。其余按权重重复放入，最多 25 项。
    const equal = FUNC_KEYS.every((k) => F.w[k] === F.w[FUNC_KEYS[0]]);
    const keys = equal && F.w[FUNC_KEYS[0]] > 0 ? FUNC_KEYS : FUNC_KEYS.flatMap((k) => Array(F.w[k]).fill(k));
    if (!keys.length) return;
    s.teams.forEach((tm, ti) => tm.chars.forEach((ch) => {
      const hand = (ch.fn ||= []);
      for (let i = 0; i < F.per && hand.length < F.max; i++) {
        const k = pick(s, keys);
        hand.push(mk(s, k));
        rec.fn.push([ti, ch.seat, k]);
      }
    }));
  }

  // 超时没选：替他收下能放进手牌的候选里稀有度最高的一张
  function autoPick(ch) {
    let best = null;
    ch.offer.forEach((c) => {
      if (fits(ch, c) && (!best || RANK[rarity(c.k)] > RANK[rarity(best.k)])) best = c;
    });
    return best ? best.id : '';
  }

  // 抽卡阶段结束：把选中的候选收入手牌，其余候选作废
  function takePicks(s) {
    const rec = s.deals[s.deals.length - 1];
    const got = s.teams.map(() => []);
    s.teams.forEach((tm, ti) =>
      tm.chars.forEach((ch, ci) => {
        const c = ch.lock && ch.lock.id ? byId(ch.offer, ch.lock.id) : null;
        if (c && fits(ch, c)) {
          (isAtk(c.k) ? ch.atk : ch.def).push(c);
          if (rec && rec.round === s.round) rec.p.push([ti, ci, c.k]);
          got[ti].push([ci, c.k, !!ch.lock.timeout]);
        }
        ch.offer = [];
      })
    );
    logBy(s, (v) => {
      const mine = got[v].map(([ci, k, auto]) => `「${charName(s.teams[v].chars[ci].cid)}」${auto ? '超时，自动收下' : '收下'}「${nameOf(k)}」（${rarity(k)}）`);
      return `第 ${s.round} 轮抽卡完成：${mine.length ? mine.join('，') : '己方没有收下新牌'}。`;
    });
  }

  function beginAttack(s) {
    s.phase = 'attack';
    // 所有扣费都在攻击开始到防御结束之间。记录起点，结算时按余额差计算，横向移动只扣一次。
    s.cpStart = s.teams.map((tm) => tm.chars.map(cpOf));
    scout(s);
  }

  // 情报侦察：每轮出牌前看每名对手随机 2 张防御牌
  function scout(s) {
    s.teams.forEach((tm, ti) => {
      tm.intel = [];
      if (!has(tm, 'scout')) return;
      s.teams[1 - ti].chars.forEach((c) => {
        if (!c.alive) return;
        const left = c.def.slice();
        for (let i = 0; i < 2 && left.length; i++) tm.intel.push({ seat: c.seat, k: left.splice(Math.floor(rand(s) * left.length), 1)[0].k, round: s.round });
      });
    });
  }

  // 上一轮的出牌明细含被完全防住、被断网的攻击。按出牌目标判断，不依赖是否造成伤害。
  function noFocus(s, side) {
    if (s.round === 1 || s.phase === 'end' || s.teams[1 - side].chars.filter((ch) => ch.alive).length < 2) return -1;
    const prev = s.history.find((h) => h.r === s.round - 1);
    if (!prev) return -1;
    const attacks = prev.ev.filter((e) => e[0] === side && e[6] !== 'lateral');
    return attacks.length === 2 && attacks[0][2] === attacks[1][2] ? attacks[0][2] : -1;
  }

  // 记录出牌顺序，防御结算前只把本队记录发给玩家。
  const played = (s) => s.actions.filter((a) => a.round === s.round && a.func);
  function useFunc(s, side, ch, id, target) {
    if (!(s.funcs || FUNC_DEFAULT).on) return fail('本场未启用功能牌');
    const tm = s.teams[side];
    const op = s.teams[1 - side];
    const card = byId(ch.fn || [], id);
    if (!card || !FUNC_KEYS.includes(card.k)) return fail('该功能牌不在手牌中');
    const f = FUNCS[card.k];
    if (s.phase !== f.phase) return fail('当前阶段不能使用这张功能牌');
    if (cpOf(ch) < f.cost) return fail(`算力不足：这张牌要 ${f.cost} 点，你现在只有 ${cpOf(ch)} 点`);
    if (f.target === 'none') {
      if (target !== -1) return fail('这张功能牌不需要目标');
    } else {
      const dst = f.target === 'op' ? op : tm;
      if (!dst.chars[target] || !dst.chars[target].alive) return fail('请选择有效的目标');
    }
    const seat = ch.seat;
    switch (card.k) {
      case 'scan': {
        // 同一路重复扫描、与情报侦察重合时，每个牌种只显示一次。
        const intel = (tm.intel || []).filter((z) => z.seat !== target);
        for (const k of new Set(op.chars[target].def.map((c) => c.k))) intel.push({ seat: target, k, round: s.round });
        tm.intel = intel;
        break;
      }
      case 'boost':
        if (ch.boost) return fail('每名队员每轮只能使用一次权限提升');
        ch.boost = true;
        break;
      case 'intel':
        tm.seeAll = true;
        break;
      case 'trap':
        if ((tm.traps || []).some((x) => x.lane === target)) return fail('这一路本轮已经放过蜜罐');
        (tm.traps ||= []).push({ lane: target, by: seat });
        break;
      case 'ir':
        if (!tm.status.length) return fail('己方服务器没有待清除的持续效果');
        (tm.removed ||= []).push(tm.status.shift());
        tm.cured++;
        break;
    }
    pull(ch.fn, id);
    ch.cp = cpOf(ch) - f.cost;
    const func = { k: card.k, target };
    s.actions.push({ seq: s.seq, round: s.round, phase: s.phase, side, seat, id, func });
    return ok({ func });
  }

  /* ---------- 提交操作（校验 + 锁定，不推进阶段） ---------- */
  function act(s, side, a) {
    if (!a || typeof a !== 'object') return fail('无效操作');
    if (s.phase === 'end') return fail('本场已结束');
    const tm = s.teams[side];
    const op = s.teams[1 - side];
    if (!tm || !op) return fail('无效队伍');
    if (a.seq !== undefined && a.seq !== s.seq) return fail('阶段已变化，请以最新界面为准');
    if (s.phase === 'pick') {
      if (a.kind !== 'pick') return fail('请先选择角色');
      const { seat, cid } = a;
      if (seat !== 0 && seat !== 1) return fail('请选择要操作的队员');
      if (!validCid(cid)) return fail('请选择有效的角色');
      if (cid === tm.pick.cid[1 - seat]) return fail('队友已经选了这名角色，同队不能重复');
      const readyChanged = !tm.pick.ready[seat];
      tm.pick.cid[seat] = cid;
      tm.pick.ready[seat] = true;
      s.actions.push({ seq: s.seq, round: s.round, phase: s.phase, side, seat, cid });
      return ok({ pick: true, readyChanged });
    }
    const seat = Number(a.seat);
    const ch = tm.chars[seat];
    if (!ch) return fail('请选择要操作的队员');
    if (!ch.alive) return fail('该队员已下线，不能再行动');
    const target = a.target == null || a.target === '' ? -1 : a.target;
    if (![-1, 0, 1, '-1', '0', '1'].includes(target)) return fail('无效的目标');
    const tgt = Number(target);

    if (a.kind === 'aim') {
      // 锁定前的意向：只有队友看得到，方便商量集火和掩护
      if (ch.lock || (s.phase !== 'attack' && s.phase !== 'defense')) return fail('当前不能调整');
      const id = typeof a.id === 'string' ? a.id : '';
      const okCard = s.phase === 'attack' ? byId(ch.atk, id) : id === 'off' || byId(ch.def, id);
      ch.aim = id && okCard ? { id, target: tgt } : null;
      return ok({ aim: true });
    }

    if (ch.lock) return fail(ch.lock.auto ? '本阶段无需操作' : '本阶段已锁定，不能重复提交');
    if (a.kind === 'func') return useFunc(s, side, ch, a.id, tgt);
    const expect = s.phase === 'result' ? 'ready' : s.phase;
    if (a.kind !== expect) return fail('当前不是该阶段，不能跨阶段出牌');

    switch (s.phase) {
      case 'draw': {
        const c = byId(ch.offer, typeof a.id === 'string' ? a.id : '');
        if (!c) return fail('请从翻开的 3 张候选里选 1 张');
        if (!fits(ch, c)) return fail(`${isAtk(c.k) ? '攻击' : '防御'}手牌已满（每类最多 ${HAND_MAX} 张），请选另一张`);
        ch.lock = { id: c.id };
        break;
      }
      case 'attack': {
        const style = a.style === undefined ? 'direct' : a.style;
        if (!STYLE_KEYS.includes(style)) return fail('无效的攻击方式');
        if (a.pass) ch.lock = { pass: true };
        else {
          const card = byId(ch.atk, a.id);
          if (!card) return fail('该攻击牌不在手牌中');
          const cost = costOf(card.k, style);
          if (cost > cpOf(ch)) return fail(`算力不足：这张牌要 ${cost} 点，你现在只有 ${cpOf(ch)} 点`);
          if (style !== 'lateral') {
            const foe = op.chars[tgt];
            if (!foe || !foe.alive) return fail('请选择一名对手作为突破口');
            const mate = tm.chars[1 - seat].lock;
            if (mate && mate.id && mate.style !== 'lateral' && mate.target === tgt && noFocus(s, side) === tgt) return fail('上一轮你们已经集火过这名对手，本轮不能两人再打同一个人');
          } else if (!op.chars.some((c) => c.alive)) return fail('没有可攻击的目标');
          ch.cp = cpOf(ch) - cost;
          ch.lock = { id: a.id, target: style === 'lateral' ? -1 : tgt, style };
        }
        break;
      }
      case 'defense':
        if (a.pass) ch.lock = { pass: true };
        else {
          const mate = tm.chars[tgt];
          if (!mate || !mate.alive) return fail('请选择要守住哪一路');
          if (a.id === 'off') {
            if (skillOf(ch) !== 'off' || !ch.off) return fail('紧急断网本场已使用或不可用');
            ch.lock = { off: true, target: tgt };
          } else {
            if (!byId(ch.def, a.id)) return fail('该防御牌不在手牌中');
            ch.lock = { id: a.id, target: tgt };
          }
        }
        break;
      case 'result':
        ch.lock = { ready: true };
        break;
      default:
        return fail('当前阶段不能操作');
    }
    ch.aim = null;
    s.actions.push({ seq: s.seq, round: s.round, phase: s.phase, side, seat, lock: ch.lock });
    return ok();
  }

  // 选角时还没有角色实例，改按两个位置的确认状态判断。
  const waiting = (s) => s.teams.map((tm) => s.phase === 'pick' ? !tm.pick.ready.every(Boolean) : tm.chars.some((c) => c.alive && !c.lock));
  const isReady = (s) => s.phase !== 'end' && !waiting(s).some(Boolean);
  // 这名队员手里有没有能清除本队服务器持续效果的牌
  const canCure = (tm, ch) => tm.status.some((z) => ch.def.some((d) => eff(d.k, z.k) === 2));

  // 无需决策的队员自动锁定：候选都放不进手牌；没有付得起的攻击牌；本队没有受到攻击也没有可清除的持续效果；没有防御牌也没有断网可用
  function autoLock(s) {
    if (s.phase === 'pick' || s.phase === 'end') return;
    s.teams.forEach((tm, i) => {
      const incoming = s.phase === 'defense' && s.reveal ? s.reveal.atk.filter((x) => x.side !== i).length : 0;
      tm.chars.forEach((ch) => {
        if (!ch.alive || ch.lock) return;
        if (s.phase === 'draw') {
          if (!ch.offer.some((c) => fits(ch, c))) ch.lock = { auto: 'full' };
        } else if (s.phase === 'attack' && ch.cut === s.round) ch.lock = { pass: true, auto: 'cut' };
        else if (s.phase === 'attack' && !ch.atk.some((c) => costOf(c.k) <= cpOf(ch))) ch.lock = { pass: true, auto: 'empty' };
        else if (s.phase === 'defense') {
          // 没有普通防御牌时仍要给可用的功能牌留出操作机会，尤其是无来袭时的应急响应。
          const useful = (s.funcs || FUNC_DEFAULT).on && (ch.fn || []).some(({ k }) => FUNCS[k].phase === 'defense' && FUNCS[k].cost <= cpOf(ch) && (k === 'ir' ? tm.status.length : incoming));
          if (useful) return;
          if (!incoming && !canCure(tm, ch)) ch.lock = { auto: 'none' };
          else if (!ch.def.length && !(skillOf(ch) === 'off' && ch.off)) ch.lock = { pass: true, auto: 'empty' };
        }
      });
    });
  }

  /* ---------- 阶段结算 ---------- */
  function resolvePick(s) {
    s.teams.forEach((tm, side) => {
      setLineup(tm, tm.pick.cid);
      tm.pick.ready.forEach((ready, seat) => {
        if (ready) return;
        const cid = tm.cfg.chars[seat];
        s.actions.push({ seq: s.seq, round: s.round, phase: s.phase, side, seat, cid, timeout: true });
        pushLog(s, `${tm.name} · ${SEAT_NAMES[seat]} 选角超时，由「${charName(cid)}」出战。`);
      });
      delete tm.pick;
    });
    deal(s);
    beginAttack(s);
    const names = s.teams.map((tm) => tm.name + '（' + tm.cfg.chars.map(charName).join('、') + '）');
    pushLog(s, '双方阵容揭晓：' + names.join(' 对阵 ') + '。第 1 轮发牌完成。');
  }

  function resolveAttack(s) {
    const atk = [];
    s.teams.forEach((tm, i) =>
      tm.chars.forEach((ch) => {
        if (!ch.alive || !ch.lock || !ch.lock.id) return;
        const card = pull(ch.atk, ch.lock.id);
        if (!card) return;
        const foes = s.teams[1 - i].chars;
        const style = ch.lock.style || 'direct';
        if (style === 'lateral') {
          for (const foe of foes) if (foe.alive) atk.push({ side: i, seat: ch.seat, card, target: foe.seat, style });
        } else {
          let target = ch.lock.target;
          if (!foes[target] || !foes[target].alive) target = foes.findIndex((c) => c.alive);
          if (target >= 0) atk.push({ side: i, seat: ch.seat, card, target, style });
        }
      })
    );
    s.reveal = { round: s.round, atk };
    logBy(s, (v) =>
      atk.length
        ? '攻击揭晓：' + atk.map((x) => `${who(s, x.side, x.seat, v)} → ${who(s, 1 - x.side, x.target, v)}一路${x.style === 'covert' && v !== x.side ? '未知攻击' : `「${nameOf(x.card.k)}」`}`).join('；') + '。'
        : '攻击揭晓：本轮双方都没有出手。'
    );
  }

  function attackPower(x) {
    const power = CARDS[x.card.k].power;
    return x.style === 'lateral' ? Math.max(1, power - 1) : power;
  }

  function resolveDefense(s) {
    const R = s.round;
    const placed = s.teams.map(() => [[], []]); // placed[队][线路] = 部署在这一路的防御
    const used = s.teams.map(() => []); // 本轮各队打出的防御牌（清除持续效果时用）
    const deployed = s.teams.map(() => []);
    const offOn = s.teams.map(() => [false, false]);
    const offUsed = [0, 0];
    s.teams.forEach((tm, i) =>
      tm.chars.forEach((ch) => {
        const L = ch.lock;
        if (!ch.alive || !L) return;
        if (L.off) {
          if (!ch.off || !tm.chars[L.target] || !tm.chars[L.target].alive) return;
          ch.off = 0;
          offOn[i][L.target] = true;
          tm.chars[L.target].cut = R + 1; // 断网后下一轮恢复中，不能攻击
          offUsed[i] = 1;
          deployed[i].push({ seat: ch.seat, target: L.target, k: 'off' });
          return;
        }
        if (!L.id) return;
        const c = pull(ch.def, L.id);
        if (!c) return;
        used[i].push(c);
        const stand = CARDS[c.k].stand;
        deployed[i].push({ seat: ch.seat, target: L.target, k: c.k, wall: !!stand });
        if (stand) {
          // 防火墙：在本队服务器前立起一堵墙，两路都护住，本轮和之后 stand−1 轮都在
          tm.walls.push({ c, by: ch.seat, lane: L.target, from: R, until: R + stand - 1 });
          return;
        }
        placed[i][L.target].push({ c, by: ch.seat });
        const other = 1 - L.target;
        if (skillOf(ch) === 'wing' && tm.chars[other].alive) placed[i][other].push({ c, by: ch.seat, wing: true });
      })
    );
    const seen = {};
    const trapped = new Set();
    const lingered = new Set();
    const kept = new Set();
    const ev = [];
    const p = [0, 0];
    for (const x of s.reveal.atk) {
      const di = 1 - x.side;
      const T = s.teams[di];
      const A = s.teams[x.side];
      const X = T.chars[x.target];
      const key = `${di}:${x.target}`;
      const style = x.style || 'direct';
      if (style !== 'lateral') seen[key] = (seen[key] || 0) + 1;
      const e = { from: [x.side, x.seat], to: [di, x.target], card: { k: x.card.k }, style, kind: 'hit', dmg: 0, lost: 0, boost: 0, trap: false };
      const power = attackPower(x);
      const ps = placed[di][x.target];
      const walls = T.walls.filter((w) => w.until >= R).map((w) => ({ c: w.c, by: w.by, wall: true }));
      const live = X.active.find((z) => z.until >= R && !(z.from >= R) && eff(z.c.k, x.card.k) === 2); // 本轮刚建立的持续状态按「完全防御」计，不重复算
      if (offOn[di][x.target]) {
        e.kind = 'off';
        e.desc = '紧急断网 · 攻击无效';
      } else if (live) {
        e.kind = 'active';
        e.def = { k: live.c.k };
        T.defOk++;
        p[di] += 1;
        e.desc = '持续防御自动生效';
      } else {
        let best = null;
        let be = 0;
        ps.concat(walls).forEach((z) => {
          const v = eff(z.c.k, x.card.k);
          if (v > be) {
            be = v;
            best = z;
          }
        });
        if (be === 2) {
          e.kind = 'block';
          e.def = { k: best.c.k, by: best.by, wing: !!best.wing };
          T.defOk++;
          p[di] += 1;
          if (CARDS[best.c.k].dur === 2 && !kept.has(best.c.id)) {
            kept.add(best.c.id);
            X.active.push({ c: best.c, until: R + 1, from: R });
            e.sustain = true;
          }
          e.desc = e.sustain ? '完全防御 · 持续到下一轮' : '完全防御';
        } else if (be === 1) {
          T.mit++;
          const stealth = skillOf(A.chars[x.seat]) === 'stealth';
          e.kind = 'mitigate';
          e.def = { k: best.c.k, by: best.by, wing: !!best.wing, wall: !!best.wall };
          e.stealth = stealth;
          e.dmg = stealth ? power : power - 1;
          const how = best.wall ? '防火墙拦截' : '部分缓解';
          e.desc = stealth ? `${how} · 被「潜入」绕过，全额伤害` : `${how} · 伤害减 1`;
        } else if (ps.some((z) => skillOf(T.chars[z.by]) === 'scrub')) {
          const z = ps.find((y) => skillOf(T.chars[y.by]) === 'scrub');
          e.kind = 'mitigate';
          e.scrub = true;
          e.def = { k: z.c.k, by: z.by };
          e.dmg = power - 1;
          T.mit++;
          e.desc = '流量清洗 · 伤害减 1';
        } else {
          e.dmg = power;
          if (ps.length) e.wrong = { k: ps[0].c.k, by: ps[0].by };
          e.desc = ps.length ? '攻击命中 · 防御不对口' : X.lock && X.lock.timeout ? '攻击命中 · 防御超时' : '攻击命中 · 这一路没有部署防御';
        }
      }
      // 横向移动按存活座位顺序结算，第一路被完全挡住也不把提权转给第二路。
      if (A.chars[x.seat].boost && (e.kind === 'hit' || e.kind === 'mitigate') && !ev.some((z) => z.from[0] === x.side && z.from[1] === x.seat)) {
        e.boost = 1;
        e.dmg++;
      }
      // 集火：同一轮两名队员都从这一路突破，第二击额外伤害（有「洪流」时 +2）
      if (style !== 'lateral' && e.dmg > 0 && seen[key] === 2) {
        const flood = s.reveal.atk.some((y) => y.side === x.side && y.style !== 'lateral' && y.target === x.target && skillOf(A.chars[y.seat]) === 'flood');
        e.focus = flood ? 2 : FOCUS;
        e.dmg += e.focus;
      }
      if (e.dmg > 0 && !trapped.has(key) && (T.traps || []).some((z) => z.lane === x.target)) {
        trapped.add(key);
        e.trap = true;
        e.dmg--;
      }
      if (e.dmg > 0) {
        const d = Math.min(e.dmg, T.server.hp);
        T.server.hp -= d;
        e.lost = d;
        p[x.side] += d;
        p[di] -= d;
        A.dmg += d;
        if (d > 0 && T.server.hp <= 0) e.down = true;
      }
      // 持续效果：完整命中（包括被「潜入」绕过缓解）才会留在对方服务器上；对方本轮已经打出对口防御的不会留下
      const lg = CARDS[x.card.k].linger;
      if (lg && !lingered.has(x.card.id) && e.lost > 0 && (e.kind === 'hit' || e.stealth) && T.server.hp > 0 && !used[di].some((c) => eff(c.k, x.card.k) === 2)) {
        lingered.add(x.card.id);
        T.status.push({ id: 'z' + ++s.uid, k: x.card.k, name: lg.name, dmg: lg.dmg, left: lg.rounds, src: x.side, seat: x.seat, from: R });
        e.linger = lg.name;
      }
      ev.push(e);
    }
    // 持续效果发作：更早留下的，本轮部署了对口防御（完全防御）就清除，否则继续扣血
    const tick = [];
    s.teams.forEach((T, di) => {
      // 应急响应已经即时移除效果并记入清除次数，这里只补入本轮公开结算。
      for (const z of T.removed || []) tick.push({ side: di, src: z.src, k: z.k, name: z.name, dmg: 0, lost: 0, left: 0, cure: 'ir' });
      const cures = used[di].concat(...T.chars.map((ch) => ch.active.filter((z) => z.until >= R).map((z) => z.c)));
      T.status = T.status.filter((z) => {
        if (z.from >= R) return true; // 本轮刚留下的，下一轮才开始发作
        const t = { side: di, src: z.src, k: z.k, name: z.name, dmg: 0, lost: 0, left: z.left };
        const cure = cures.find((c) => eff(c.k, z.k) === 2);
        if (cure) {
          t.cure = cure.k;
          t.left = 0;
          T.cured++;
          tick.push(t);
          return false;
        }
        const d = Math.min(z.dmg, T.server.hp);
        T.server.hp -= d;
        t.dmg = z.dmg;
        t.lost = d;
        p[z.src] += d;
        p[di] -= d;
        s.teams[z.src].dmg += d;
        z.left--;
        t.left = z.left;
        if (d > 0 && T.server.hp <= 0) t.down = true;
        tick.push(t);
        return z.left > 0;
      });
    });
    offUsed.forEach((n, i) => {
      if (n) p[i] -= OFF_COST;
    });
    s.teams.forEach((tm, i) => (tm.score += p[i]));
    const win = p[0] > p[1] ? 0 : p[0] < p[1] ? 1 : -1;
    if (win >= 0) s.teams[win].wins++;
    s.result = { round: R, ev, tick, p, win, deployed, off: offUsed };
    const fn = played(s).map(({ side, seat, func }) => ({ from: side, seat, ...func }));
    // 旧存档可能在半轮时恢复，没有起点就不补造本轮数据。
    const cp = s.cpStart?.map((pair, i) => pair.map((start, j) => [start, start - cpOf(s.teams[i].chars[j])]));
    s.history.push({
      r: R,
      ...(cp ? { cp } : {}),
      fn,
      p,
      win,
      ev: ev.map((e) => [e.from[0], e.from[1], e.to[1], e.card.k, e.kind, e.lost, e.style]),
      tick: tick.map((t) => [t.side, t.k, t.lost, t.cure || '']),
      hp: s.teams.map((tm) => tm.server.hp),
    });
    logBy(s, (v) => {
      const lines = fn.map((a) => `${who(s, a.from, a.seat, v)}使用「${FUNCS[a.k].name}」`);
      for (const e of ev) lines.push(`${who(s, e.from[0], e.from[1], v)}「${nameOf(e.card.k)}」→ ${who(s, e.to[0], e.to[1], v)}一路：${e.desc}${e.boost ? ' · 权限提升 +1' : ''}${e.trap ? ' · 蜜罐诱捕 −1' : ''}${e.focus ? ` · 集火 +${e.focus}` : ''}${e.lost ? ` · 服务器 −${e.lost}` : ''}${e.linger ? ` · 留下「${e.linger}」` : ''}${e.down ? ' · 服务器宕机' : ''}`);
      tick.forEach((t) => lines.push(`${t.side === v ? '己方' : '对手'}服务器的「${t.name}」${t.cure ? `被「${t.cure === 'ir' ? FUNCS.ir.name : nameOf(t.cure)}」清除` : `发作 −${t.lost}${t.left ? `（还剩 ${t.left} 轮）` : '，已结束'}`}`));
      if (offUsed[v]) lines.push(`己方使用紧急断网，−${OFF_COST} 分`);
      if (offUsed[1 - v]) lines.push(`对手使用紧急断网，−${OFF_COST} 分`);
      return `第 ${R} 轮结算：己方 ${sign(p[v])}，对手 ${sign(p[1 - v])}。` + (lines.length ? lines.join('；') + '。' : '');
    });
  }

  function endRound(s) {
    s.teams.forEach((tm) => {
      tm.chars.forEach((ch) => {
        ch.active = ch.active.filter((z) => z.until > s.round);
        ch.cp = Math.min(CP_MAX, cpOf(ch) + CP_GAIN);
        ch.boost = false;
      });
      tm.traps = [];
      tm.removed = [];
      tm.seeAll = false;
      tm.intel = [];
      tm.walls = tm.walls.filter((w) => w.until > s.round);
    });
  }

  const downed = (s) => s.teams.some((tm) => tm.server.hp <= 0);

  function finish(s) {
    const hp = s.teams.map((tm) => tm.server.hp);
    const sc = s.teams.map((tm) => tm.score);
    const cmp = (a) => (a[0] > a[1] ? 0 : a[0] < a[1] ? 1 : -1);
    let by = 'down';
    let win = hp[0] <= 0 && hp[1] > 0 ? 1 : hp[1] <= 0 && hp[0] > 0 ? 0 : -1;
    if (win < 0) (by = 'hp'), (win = cmp(hp));
    if (win < 0) (by = 'score'), (win = cmp(sc));
    if (win < 0) by = 'tie';
    const scored = s.mode !== 'training';
    const bonus = [scored && win === 0 ? 3 : 0, scored && win === 1 ? 3 : 0];
    s.final = {
      win,
      by,
      scored,
      base: sc,
      bonus,
      total: [sc[0] + bonus[0], sc[1] + bonus[1]],
      wins: s.teams.map((tm) => tm.wins),
      defOk: s.teams.map((tm) => tm.defOk),
      mit: s.teams.map((tm) => tm.mit),
      cured: s.teams.map((tm) => tm.cured),
      dmg: s.teams.map((tm) => tm.dmg),
      hp,
      max: s.teams.map((tm) => tm.server.max),
    };
    s.teams.forEach((tm) =>
      tm.chars.forEach((ch) => {
        ch.atk = [];
        ch.def = [];
        ch.fn = [];
        ch.offer = [];
        ch.active = [];
        ch.aim = null;
      })
    );
    s.phase = 'end';
    logBy(s, (i) => {
      if (win < 0) return '本场平局。';
      const head = win === i ? '本场胜利！' : '本场落败。';
      if (by === 'down') return head + (win === i ? '（对手服务器宕机）' : '（己方服务器宕机）');
      return head + `（按${by === 'hp' ? '服务器剩余血量' : '得分'}判定）`;
    });
  }

  // 推进一个阶段：没提交的队员按超时处理（抽卡自动收下稀有度最高的一张；攻击、防御视为放弃）
  function step(s) {
    if (s.phase === 'end') return s;
    const from = s.phase;
    s.teams.forEach((tm) =>
      tm.chars.forEach((ch) => {
        if (ch.alive && !ch.lock) ch.lock = from === 'result' ? { ready: true, timeout: true } : from === 'draw' ? { id: autoPick(ch), timeout: true } : { pass: true, timeout: true };
      })
    );
    switch (from) {
      case 'pick':
        resolvePick(s);
        break;
      case 'draw':
        takePicks(s);
        beginAttack(s);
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
        if (s.round >= s.rounds || downed(s)) {
          finish(s);
          break;
        }
        endRound(s);
        s.round++;
        s.reveal = null;
        s.result = null;
        deal(s);
        s.phase = 'draw';
        pushLog(s, `第 ${s.round} 轮开始：保底补牌完成，每名队员翻开 ${DRAW_N} 张候选，选 1 张收入手牌。`);
        break;
    }
    s.seq++;
    s.teams.forEach((tm) =>
      tm.chars.forEach((ch) => {
        ch.lock = null;
        ch.aim = null;
      })
    );
    autoLock(s);
    return s;
  }

  /* ---------- 视图：只返回当前队伍有权看到的信息 ---------- */
  // 服务器血量、持续效果、防火墙都摆在场上，双方都看得到。
  // 持续效果的内部编号和卡牌实例共用一个计数器，不下发（客户端按卡牌种类对应，不需要编号）
  function field(tm, rel, hideRemoval = false) {
    // 服务器上的变化也会透露对手使用了应急响应，防御阶段只向本队显示。
    const status = hideRemoval && tm.removed?.length ? tm.removed.concat(tm.status) : tm.status;
    return {
      server: { hp: tm.server.hp, max: tm.server.max },
      status: status.map((z) => ({ k: z.k, name: z.name, dmg: z.dmg, left: z.left, from: z.from, src: rel ? rel(z.src) : z.src })),
      walls: tm.walls.map((w) => ({ k: w.c.k, by: w.by, lane: w.lane, from: w.from, until: w.until })),
    };
  }
  // 攻防结算前，对手和大屏只能看轮初算力、功能牌张数。锁定进度仍然公开。
  function publicResources(s, side, ch, roundFuncs) {
    const hidden = s.cpStart && (s.phase === 'attack' || s.phase === 'defense');
    let fn = (ch.fn || []).length;
    if (hidden) {
      for (const a of roundFuncs) if (a.side === side && a.seat === ch.seat) fn++;
    }
    return {
      cp: hidden ? s.cpStart[side][ch.seat] : cpOf(ch),
      counts: { atk: ch.atk.length, def: ch.def.length, fn },
    };
  }

  // 大屏没有所属队伍，任何一方的威胁情报都不会解开大屏上的隐蔽牌。
  function revealCard(s, x, side) {
    const style = x.style || 'direct';
    const covert = style === 'covert';
    const hidden = covert && s.phase === 'defense' && x.side !== side && !s.teams[side]?.seeAll;
    return { style, covert, k: hidden ? '' : x.card.k };
  }

  function view(s, side, { defHint = s.defHint } = {}) {
    const me = s.teams[side];
    const op = s.teams[1 - side];
    const roundFuncs = played(s);
    const hint = s.mode !== 'formal' || s.phase === 'end' || has(me, 'insight');
    const rel = (sd) => (sd === side ? 'me' : 'op');
    const flip = (arr) => [arr[side], arr[1 - side]];
    const winOf = (w) => (w < 0 ? 'tie' : w === side ? 'me' : 'op');
    const act = (ch) => ch.active.map((z) => ({ k: z.c.k, until: z.until }));
    return {
      fmt: 'duo',
      id: s.id,
      mode: s.mode,
      pool: s.pool,
      funcs: funcRules(s),
      rounds: s.rounds,
      round: s.round,
      phase: s.phase,
      seq: s.seq,
      matchNo: s.matchNo,
      hint, // 攻击牌的克星提示沿用原规则，管理台只调整防御牌提示
      defHint: s.phase === 'end' || defHint === 'show' || (defHint !== 'hide' && (hint || !!me.seeAll)),
      me: Object.assign(
        {
          name: me.name,
          ...(s.phase === 'pick' ? { pick: { cid: me.pick.cid.slice(), ready: me.pick.ready.slice() } } : {}),
          noFocus: noFocus(s, side),
          score: me.score,
          wins: me.wins,
          defOk: me.defOk,
          mit: me.mit,
          cured: me.cured,
          chars: me.chars.map((ch) => ({ seat: ch.seat, cid: ch.cid, max: ch.max, alive: ch.alive, cp: cpOf(ch), atk: own(ch.atk), def: own(ch.def), fn: own(ch.fn || []), boost: !!ch.boost, offer: own(ch.offer), active: act(ch), off: ch.off, cut: ch.cut, lock: ch.lock, aim: ch.aim })),
          intel: me.intel,
          traps: me.traps || [],
          seeAll: !!me.seeAll,
          played: roundFuncs.filter((a) => a.side === side).map((a) => ({ seat: a.seat, ...a.func })),
        },
        field(me, rel)
      ),
      op: Object.assign(
        {
          name: op.name,
          ...(s.phase === 'pick' ? { pick: { ready: op.pick.ready.slice() } } : {}),
          score: op.score,
          wins: op.wins,
          defOk: op.defOk,
          chars: op.chars.map((ch) => ({ seat: ch.seat, cid: ch.cid, max: ch.max, alive: ch.alive, ...publicResources(s, 1 - side, ch, roundFuncs), drawing: ch.offer.length > 0, active: act(ch), off: ch.off, locked: !!ch.lock, auto: !!(ch.lock && ch.lock.auto) })),
        },
        field(op, rel, s.phase === 'defense')
      ),
      reveal: s.reveal ? { round: s.reveal.round, atk: s.reveal.atk.map((x) => ({ from: rel(x.side), seat: x.seat, to: x.target, ...revealCard(s, x, side) })) } : null,
      result: s.result
        ? {
            round: s.result.round,
            ev: s.result.ev.map((e) => Object.assign({ style: 'direct', boost: 0, trap: false }, e, { from: { side: rel(e.from[0]), seat: e.from[1] }, to: { side: rel(e.to[0]), seat: e.to[1] } })),
            tick: s.result.tick.map((t) => Object.assign({}, t, { side: rel(t.side), src: rel(t.src) })),
            deployed: { me: s.result.deployed[side], op: s.result.deployed[1 - side] },
            my: s.result.p[side],
            op: s.result.p[1 - side],
            off: flip(s.result.off),
            win: winOf(s.result.win),
          }
        : null,
      history: s.history.map((h) => ({
        r: h.r, my: h.p[side], op: h.p[1 - side], win: winOf(h.win), hp: flip(h.hp),
        ...(h.cp ? { cp: flip(h.cp) } : {}),
        atk: h.ev.map(([from, seat, to, k, kind, lost, style = 'direct']) => ({ from: rel(from), seat, to, k, style, kind, lost })),
        fn: (h.fn || []).map((a) => ({ ...a, from: rel(a.from) })),
      })),
      final: s.final
        ? {
            win: winOf(s.final.win),
            by: s.final.by,
            scored: s.final.scored,
            base: flip(s.final.base),
            bonus: flip(s.final.bonus),
            total: flip(s.final.total),
            wins: flip(s.final.wins),
            defOk: flip(s.final.defOk),
            mit: flip(s.final.mit),
            cured: flip(s.final.cured),
            dmg: flip(s.final.dmg),
            hp: flip(s.final.hp),
            max: flip(s.final.max),
          }
        : null,
      log: s.log.filter((e) => e.txt[side]).map((e) => ({ r: e.r, txt: e.txt[side] })),
    };
  }

  // 大屏 / 后台公开视图：不含手牌、候选和未揭晓的选择；防御阶段只公开隐蔽攻击的方向
  function publicView(s) {
    const roundFuncs = played(s);
    return {
      fmt: 'duo',
      id: s.id,
      mode: s.mode,
      pool: s.pool,
      funcs: funcRules(s),
      rounds: s.rounds,
      round: s.round,
      phase: s.phase,
      seq: s.seq,
      matchNo: s.matchNo,
      teams: s.teams.map((tm, side) =>
        Object.assign(
          {
            name: tm.name,
            ...(s.phase === 'pick' ? { pick: { ready: tm.pick.ready.slice() } } : {}),
            cfg: tm.cfg,
            score: tm.score,
            wins: tm.wins,
            defOk: tm.defOk,
            chars: tm.chars.map((ch) => ({ cid: ch.cid, max: ch.max, alive: ch.alive, ...publicResources(s, side, ch, roundFuncs), active: ch.active.map((z) => ({ k: z.c.k, until: z.until })), drawing: ch.offer.length > 0, locked: !!ch.lock, off: ch.off })),
          },
          field(tm, null, s.phase === 'defense')
        )
      ),
      reveal: s.reveal ? { round: s.reveal.round, atk: s.reveal.atk.map((x) => ({ side: x.side, seat: x.seat, target: x.target, ...revealCard(s, x) })) } : null,
      result: s.result
        ? {
            round: s.result.round,
            ev: s.result.ev.map((e) => ({ from: e.from, to: e.to, k: e.card.k, style: e.style || 'direct', boost: e.boost || 0, trap: !!e.trap, kind: e.kind, lost: e.lost, down: !!e.down, linger: e.linger || '', focus: e.focus || 0, shield: e.def ? { k: e.def.k, wall: !!e.def.wall } : null })), // 字段不叫 def，免得和手牌字段混淆
            tick: s.result.tick,
            p: s.result.p,
            win: s.result.win,
          }
        : null,
      history: s.history.map((h) => ({ r: h.r, p: h.p, win: h.win, ev: h.ev.map((e) => e.length === 6 ? e.concat('direct') : e), tick: h.tick, hp: h.hp })),
      final: s.final,
    };
  }

  /* ---------- AI（离线人机、压测机器人、演示）：按知识库挑牌 ---------- */
  const jitter = () => Math.random(); // AI 自身决策不消耗对局随机序列
  function aiAct(s, side, seat) {
    const tm = s.teams[side];
    const op = s.teams[1 - side];
    if (s.phase === 'pick') {
      if ((seat !== 0 && seat !== 1) || tm.pick.ready[seat]) return null;
      return { kind: 'pick', seat, cid: normLineup(tm.pick.cid)[seat] };
    }
    const ch = tm.chars[seat];
    if (!ch || !ch.alive || ch.lock || s.phase === 'end') return null;
    const mate = tm.chars[1 - seat];
    const R0 = s.round;
    // 一次只返回一个动作。功能牌立即生效，同一座位可继续决策直到锁定。
    const use = (k, target = -1) => {
      if (!(s.funcs || FUNC_DEFAULT).on) return null;
      const c = (ch.fn || []).find((x) => x.k === k);
      return c && cpOf(ch) >= FUNCS[k].cost ? { kind: 'func', seat, id: c.id, target } : null;
    };
    switch (s.phase) {
      case 'draw': {
        let best = null;
        for (const c of ch.offer) {
          if (!fits(ch, c)) continue;
          const C = CARDS[c.k];
          let v = RANK[rarity(c.k)] + jitter() * 0.8;
          if (C.type === 'attack') {
            v += ch.atk.length ? (ch.atk.length >= 3 ? -1.5 : 0) : 3;
            if (C.linger) v += 0.8;
          } else {
            v += ch.def.length ? (ch.def.length >= 3 ? -1.5 : 0.3) : 2.5;
            v += tm.status.filter((z) => eff(c.k, z.k) === 2).reduce((n, z) => n + z.dmg * z.left * 1.5, 0);
          }
          if (!best || v > best.v) best = { v, c };
        }
        return best ? { kind: 'draw', seat, id: best.c.id } : null;
      }
      case 'attack': {
        const restricted = noFocus(s, side);
        const mateAim = mate && mate.alive ? (mate.lock && mate.lock.id ? mate.lock.target : mate.aim ? mate.aim.target : -1) : -1;
        let best = null;
        for (const c of ch.atk) {
          if (costOf(c.k) > cpOf(ch)) continue;
          const C = CARDS[c.k];
          for (const f of op.chars) {
            if (!f.alive || (f.seat === restricted && mateAim === f.seat)) continue;
            let v = C.power * 2 + jitter();
            if (f.active.some((z) => z.until >= R0 && eff(z.c.k, c.k) === 2)) v -= 9;
            if (op.walls.some((w) => w.until >= R0 && eff(w.c.k, c.k) >= 1)) v -= 1.2; // 防火墙会削掉 1 点
            (tm.intel || []).forEach((z) => z.seat === f.seat && (v -= eff(z.k, c.k) * 1.5));
            if (C.linger && !op.status.some((z) => z.k === c.k)) v += C.linger.rounds * C.linger.dmg * 0.8;
            if (op.server.hp <= C.power + 1) v += 3;
            if (mateAim === f.seat) v += 1.5;
            if (!best || v > best.v) best = { v, c, f };
          }
        }
        if (!best) return { kind: 'attack', seat, pass: true };
        const { c, f } = best;
        if (cpOf(ch) >= costOf(c.k, 'covert')) {
          const boost = !ch.boost && use('boost');
          if (boost) return boost;
          const scanned = played(s).filter((a) => a.side === side && a.func.k === 'scan');
          const foe = [f, op.chars[1 - f.seat]].find((x) => x.alive && x.def.length && !scanned.some((a) => a.func.target === x.seat));
          const scan = foe && use('scan', foe.seat);
          if (scan) return scan;
          if (mateAim < 0 && op.chars.every((x) => x.alive) && CARDS[c.k].power !== 2) return { kind: 'attack', seat, id: c.id, style: 'lateral' };
          return { kind: 'attack', seat, id: c.id, style: 'covert', target: f.seat };
        }
        return { kind: 'attack', seat, id: c.id, style: 'direct', target: f.seat };
      }
      case 'defense': {
        const inc = s.reveal.atk.filter((x) => x.side !== side);
        const ir = tm.status.length && use('ir');
        if (ir) return ir;
        const hidden = (x) => x.style === 'covert' && !tm.seeAll;
        const intel = inc.some(hidden) && use('intel');
        if (intel) return intel;
        // 未识破的隐蔽牌按中等强度估算，不读取它的牌名或克制关系。
        const strength = (x) => hidden(x) ? 2 : attackPower(x);
        const lane = inc.filter((x) => !(tm.traps || []).some((z) => z.lane === x.target)).sort((a, b) => strength(b) - strength(a))[0];
        const trap = lane && use('trap', lane.target);
        if (trap) return trap;
        if (!inc.length && !canCure(tm, ch)) return { kind: 'defense', seat, pass: true };
        const mateCard = mate && mate.lock && mate.lock.id ? byId(mate.def, mate.lock.id) : null;
        let best = null;
        for (const t of [seat, 1 - seat]) {
          if (!tm.chars[t] || !tm.chars[t].alive) continue;
          for (const d of ch.def) {
            const D0 = CARDS[d.k];
            const lanes = D0.stand || skillOf(ch) === 'wing' ? [0, 1] : [t];
            let v = t === seat ? 0.3 : 0;
            for (const x of inc) {
              if (!lanes.includes(x.target)) continue;
              if (hidden(x)) {
                v += 0.8;
                continue;
              }
              if (tm.chars[x.target].active.some((z) => z.until >= R0 && eff(z.c.k, x.card.k) === 2)) continue;
              if (mateCard && mate.lock.target === x.target && eff(mateCard.k, x.card.k) === 2) continue;
              const e = eff(d.k, x.card.k);
              const C = CARDS[x.card.k];
              v += e === 2 ? strength(x) + 1 + (C.linger ? 1 : 0) : e === 1 ? 1 : 0;
            }
            if (D0.stand && v > 0) v += 0.8; // 墙体下一轮还在
            v += tm.status.filter((z) => eff(d.k, z.k) === 2).reduce((n, z) => n + z.dmg * z.left, 0);
            if (skillOf(ch) === 'wing') v += 0.5;
            if (v > 0.6 && (!best || v > best.v)) best = { v, d, t };
          }
        }
        if (skillOf(ch) === 'off' && ch.off) {
          for (const t of [seat, 1 - seat]) {
            if (!tm.chars[t] || !tm.chars[t].alive) continue;
            const dmg = inc.filter((x) => x.target === t).reduce((n, x) => n + strength(x), 0);
            if ((dmg >= tm.server.hp || dmg >= 4) && (!best || best.v < dmg)) return { kind: 'defense', seat, id: 'off', target: t };
          }
        }
        return best ? { kind: 'defense', seat, id: best.d.id, target: best.t } : { kind: 'defense', seat, pass: true };
      }
      case 'result':
        return { kind: 'ready', seat };
    }
    return null;
  }

  return {
    ROSTER, BY_ID, ROLE_STYLES, STYLES, FUNCS, FUN_MAX, FUNC_DEFAULT, normFuncs, DEFAULT_LINEUP, HAND_MAX, CP_START, CP_GAIN, CP_MAX, FOCUS, OFF_COST, DRAW_N, TIMING, PHASE_NAMES, SEAT_NAMES,
    normLineup, charName, skillOf, rarity, lineOf, costOf,
    create, act, step, isReady, waiting, autoLock, view, publicView, aiAct,
  };
});
