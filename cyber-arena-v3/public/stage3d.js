/* 2V2 全息立牌舞台（2.5D）
   做法：把透明底的角色立绘「充气」成有厚度的浮雕网格——按透明通道做距离变换，离轮廓越远越厚，
   再用 WebGL 打光：主光 + 轮廓光（本队青色、对手红色）+ 扫描线，地面是全息网格和站位光圈。
   v3.1 对战场地加了场景道具：每队一台 3D 服务器机柜（指示灯、血量灯带、受损冒火花和烟），
   防火墙是围在服务器前的弧形全息砖墙（升起动画、火焰、受击波纹），持续防御是罩住角色的六边形护盾，
   勒索加密 / 后门潜伏 / 流量冲击各有专属效果；攻击是带拖尾的弹道：攻击者 → 突破口 → 防火墙 → 服务器。
   v3.1 立绘换成 3D 渲染风格：对战场地用 3/4 侧身像（<id>.webp，红方水平镜像，面朝场内），选人界面用正面像（<id>-front.webp）；
   机柜正面板和防火墙用美术贴图（assets/ui/），贴图没加载到时用程序画的版本。
   立绘只是一张图，不是真正的三维模型：转动角度限制在 ±45° 以内，看起来像立体全息立牌。
   不支持 WebGL（或显卡上下文丢失）时退回 CSS 立牌，位置和尺寸一致，界面叠层的坐标两种模式通用。 */
(function (root) {
  'use strict';
  const REDUCED = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const artOn = () => root.document.documentElement.dataset.art !== '0';
  // ?r31：v3.1 换了同名的 3D 渲染立绘，带上版本号，浏览器不会拿缓存里的旧图（服务器允许立绘缓存 1 小时）
  const ART_REV = 'r31';
  const srcOf = (cid) => (root.SQUAD_ART && root.SQUAD_ART[cid]) || 'assets/chars/' + cid + '.webp?' + ART_REV;
  const uiSrc = (n) => (root.SQUAD_ART && root.SQUAD_ART['ui/' + n]) || 'assets/ui/' + n + '.webp'; // 离线单文件版内联成 data URI
  // 隐藏形象时的占位：程序画的全息人形（不含任何立绘），胸口标出攻 / 守 / 衡，颜色取角色卡的主色
  const ghostCache = new Map();
  function ghostSrc(cid) {
    if (ghostCache.has(cid)) return ghostCache.get(cid);
    const info = (root.ArenaDuo && root.ArenaDuo.BY_ID && root.ArenaDuo.BY_ID[cid]) || {};
    const W = 260, H = 600, cx = W / 2;
    const cv = root.document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d');
    g.beginPath();
    g.arc(cx, 82, 44, 0, Math.PI * 2); // 头
    g.rect(cx - 15, 118, 30, 30); // 颈
    g.moveTo(cx - 64, 168); // 肩 → 腰 → 裙摆
    g.quadraticCurveTo(cx - 70, 146, cx - 30, 142);
    g.lineTo(cx + 30, 142);
    g.quadraticCurveTo(cx + 70, 146, cx + 64, 168);
    g.quadraticCurveTo(cx + 40, 250, cx + 36, 300);
    g.quadraticCurveTo(cx + 70, 400, cx + 92, 478);
    g.lineTo(cx - 92, 478);
    g.quadraticCurveTo(cx - 70, 400, cx - 36, 300);
    g.quadraticCurveTo(cx - 40, 250, cx - 64, 168);
    g.closePath();
    g.fillStyle = '#fff';
    g.fill();
    g.beginPath(); // 双臂
    g.ellipse(cx - 70, 248, 15, 88, 0.12, 0, Math.PI * 2);
    g.ellipse(cx + 70, 248, 15, 88, -0.12, 0, Math.PI * 2);
    g.rect(cx - 34, 470, 22, 118); // 双腿
    g.rect(cx + 12, 470, 22, 118);
    g.fill();
    // 只在人形内部上色：主色渐变 + 扫描线 + 胸口徽记
    g.globalCompositeOperation = 'source-atop';
    const c0 = (info.colors && info.colors[1]) || '#3fa2ff';
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#d9fbff');
    grad.addColorStop(0.35, c0);
    grad.addColorStop(1, '#0b2a3a');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(46,230,214,.18)';
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(0,0,0,.16)';
    for (let y = 0; y < H; y += 6) g.fillRect(0, y, W, 2);
    g.strokeStyle = 'rgba(255,255,255,.75)';
    g.lineWidth = 3;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = Math.PI / 6 + (i * Math.PI) / 3;
      g[i ? 'lineTo' : 'moveTo'](cx + 30 * Math.cos(a), 222 + 30 * Math.sin(a));
    }
    g.closePath();
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,.92)';
    g.font = '700 30px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText({ atk: '攻', def: '守', mid: '衡' }[info.style] || '◆', cx, 223);
    const url = cv.toDataURL('image/png');
    ghostCache.set(cid, url);
    return url;
  }
  const imgOf = (id) => (artOn() ? srcOf(id) : ghostSrc(id.replace(/-front$/, '')));
  const TEAM = { me: [0.25, 0.64, 1.0], op: [1.0, 0.3, 0.39], none: [0.55, 0.75, 0.95] }; // 本队蓝、对手红（与界面配色一致）
  // 角色动作（秒）：出招前冲、被突破后仰、挡下时站稳缩身、获胜跳两下
  const ACT = { atk: 0.75, hit: 0.5, guard: 0.55, win: 1.3, cast: 0.9, sneak: 0.8, sweep: 0.95, stagger: 0.7, lose: 1.6, power: 0.8 };
  const LAUNCH = { cast: 380, sneak: 270, sweep: 200 }; // 各种出招动作里弹道出手的时刻（毫秒），没列出的用 LAUNCH_MS
  const LAUNCH_MS = 180; // 出招蓄力这么久之后弹道才出手，和前冲对上
  const easeOut = (x) => 1 - (1 - x) * (1 - x);
  const SPELL_COL = { scan: [0.3, 0.9, 1], boost: [1, 0.78, 0.3], intel: [0.62, 0.5, 1], trap: [0.8, 0.45, 1], ir: [0.35, 1, 0.75] }; // 功能牌光效：扫描青、提权金、情报紫、蜜罐品红、应急绿
  // 动作在进度 p（0–1）时的姿态：dx 朝场地中央为正、dy 向上（都按角色身高计），sx / sy 是横竖缩放
  function pose(kind, p) {
    if (kind === 'atk') {
      if (p < 0.24) {
        const k = p / 0.24; // 蓄力：微微后撤、压低
        return { dx: -0.04 * k, dy: 0, sx: 1 + 0.03 * k, sy: 1 - 0.05 * k };
      }
      if (p < 0.45) {
        const k = easeOut((p - 0.24) / 0.21); // 前冲：拉长身形冲向场地中央，弹道在这时出手
        return { dx: -0.04 + 0.28 * k, dy: 0.025 * Math.sin(k * Math.PI), sx: 1.03 - 0.06 * k, sy: 0.95 + 0.1 * k };
      }
      if (p < 0.6) return { dx: 0.24, dy: 0, sx: 0.97, sy: 1.05 }; // 定格一下
      const k = easeOut((p - 0.6) / 0.4); // 收回原位
      return { dx: 0.24 * (1 - k), dy: 0, sx: 0.97 + 0.03 * k, sy: 1.05 - 0.05 * k };
    }
    if (kind === 'hit') {
      const k = p < 0.3 ? Math.sin((p / 0.3) * Math.PI * 0.5) : 1 - easeOut((p - 0.3) / 0.7);
      return { dx: -0.1 * k, dy: 0, sx: 1 + 0.03 * k, sy: 1 - 0.04 * k };
    }
    if (kind === 'guard') {
      const k = Math.sin(p * Math.PI);
      return { dx: -0.03 * k, dy: 0, sx: 1 + 0.05 * k, sy: 1 - 0.06 * k };
    }
    if (kind === 'cast') {
      // 施法（高稀有度攻击、功能牌）：升起蓄能，向前推出，再落回
      if (p < 0.4) {
        const k = easeOut(p / 0.4);
        return { dx: -0.02 * k, dy: 0.06 * k, sx: 1 - 0.02 * k, sy: 1 + 0.04 * k };
      }
      if (p < 0.55) {
        const k = easeOut((p - 0.4) / 0.15);
        return { dx: -0.02 + 0.14 * k, dy: 0.06, sx: 0.98 + 0.05 * k, sy: 1.04 - 0.06 * k };
      }
      if (p < 0.68) return { dx: 0.12, dy: 0.06, sx: 1.03, sy: 0.98 };
      const k = easeOut((p - 0.68) / 0.32);
      return { dx: 0.12 * (1 - k), dy: 0.06 * (1 - k), sx: 1.03 - 0.03 * k, sy: 0.98 + 0.02 * k };
    }
    if (kind === 'sneak') {
      // 隐蔽渗透：压低身形，贴地快速突入，再退回
      if (p < 0.28) {
        const k = easeOut(p / 0.28);
        return { dx: -0.03 * k, dy: -0.01 * k, sx: 1 + 0.06 * k, sy: 1 - 0.14 * k };
      }
      if (p < 0.46) {
        const k = easeOut((p - 0.28) / 0.18);
        return { dx: -0.03 + 0.33 * k, dy: -0.01, sx: 1.06 - 0.02 * k, sy: 0.86 };
      }
      if (p < 0.58) return { dx: 0.3, dy: -0.01, sx: 1.04, sy: 0.86 };
      const k = easeOut((p - 0.58) / 0.42);
      return { dx: 0.3 * (1 - k), dy: -0.01 * (1 - k), sx: 1.04 - 0.04 * k, sy: 0.86 + 0.14 * k };
    }
    if (kind === 'sweep') {
      // 横向移动：后撤一下，连出两击（两路各打一下），再收回
      if (p < 0.18) return { dx: -0.04 * easeOut(p / 0.18), dy: 0, sx: 1, sy: 1 };
      if (p < 0.66) {
        const u = (p - 0.18) / 0.24;
        const i = Math.floor(u);
        const k = Math.sin((u - i) * Math.PI);
        return { dx: -0.04 + 0.12 * Math.min(1, u) + 0.16 * k, dy: 0.015 * k, sx: 1 + 0.06 * k * (i ? -1 : 1), sy: 1 - 0.05 * k };
      }
      return { dx: 0.08 * (1 - easeOut((p - 0.66) / 0.34)), dy: 0, sx: 1, sy: 1 };
    }
    if (kind === 'stagger') {
      // 重击：被打退一大步、离地一点，晃两下才站稳
      const k = p < 0.25 ? easeOut(p / 0.25) : 1 - easeOut((p - 0.25) / 0.75);
      const wob = p > 0.25 ? Math.sin((p - 0.25) * 18) * 0.02 * (1 - p) : 0;
      return { dx: -0.2 * k + wob, dy: 0.035 * Math.sin(Math.min(1, p / 0.35) * Math.PI), sx: 1 + 0.05 * k, sy: 1 - 0.07 * k };
    }
    if (kind === 'power') {
      // 蓄力强化（权限提升）：下蹲，再伸展拔高
      if (p < 0.3) {
        const k = easeOut(p / 0.3);
        return { dx: 0, dy: 0, sx: 1 + 0.05 * k, sy: 1 - 0.08 * k };
      }
      if (p < 0.55) {
        const k = easeOut((p - 0.3) / 0.25);
        return { dx: 0, dy: 0.04 * k, sx: 1.05 - 0.08 * k, sy: 0.92 + 0.14 * k };
      }
      const k = easeOut((p - 0.55) / 0.45);
      return { dx: 0, dy: 0.04 * (1 - k), sx: 0.97 + 0.03 * k, sy: 1.06 - 0.06 * k };
    }
    if (kind === 'lose') {
      // 落败：身形垂下、后退半步，停一会儿再慢慢站直
      const k = p < 0.35 ? easeOut(p / 0.35) : p < 0.8 ? 1 : 1 - easeOut((p - 0.8) / 0.2);
      return { dx: -0.05 * k, dy: -0.015 * k, sx: 1 + 0.03 * k, sy: 1 - 0.1 * k };
    }
    if (kind === 'win') {
      const hop = Math.abs(Math.sin(p * Math.PI * 2));
      return { dx: 0, dy: 0.07 * hop * (1 - p * 0.3), sx: 1 - 0.03 * hop, sy: 1 + 0.04 * hop };
    }
    return null;
  }
  /* ---------- 场景道具：布局、网格、程序贴图 ---------- */
  // 每队一台服务器，放在本队后方外侧，正面朝向场地中央；防火墙是围在服务器前面的一道弧形砖墙（两路都护住）
  const SRV = { me: [-3.4, -2.05], op: [3.4, -2.05] };
  const SRV_YAW = { me: 0.5, op: -0.5 };
  const SRV_W = 0.95, SRV_H = 1.45, SRV_D = 0.72;
  const WALL_R = 1.02, WALL_H = 0.82, WALL_A = [-1.35, 2.85]; // 弧度：从场内一侧的后方，经场内、正面，绕到外侧
  const WALL_LEN = WALL_R * (WALL_A[1] - WALL_A[0]);
  const FAM_COL = { social: [1, 0.62, 0.25], net: [0.3, 0.82, 1], identity: [1, 0.85, 0.3], web: [0.45, 1, 0.55], endpoint: [1, 0.38, 0.35], data: [0.55, 0.72, 1], supply: [0.78, 0.45, 1], ai: [1, 0.45, 0.85], people: [0.95, 0.95, 0.95] };
  const ST_COL = { a12: [1, 0.22, 0.28], a13: [0.72, 0.35, 1], a9: [0.35, 0.85, 1] }; // 持续效果：加密红、后门紫、流量蓝
  const add3 = (a, b, k) => [a[0] + b[0] * (k === undefined ? 1 : k), a[1] + b[1] * (k === undefined ? 1 : k), a[2] + b[2] * (k === undefined ? 1 : k)];
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rnd = (a, b) => a + Math.random() * (b - a);

  function boxMesh() {
    // 单位立方体：x、z ∈ [-0.5, 0.5]，y ∈ [0, 1]；aF：0 正面 1 背面 2 左 3 右 4 顶
    const F = [
      [[0, 0, 1], [[-0.5, 1, 0.5], [0.5, 1, 0.5], [-0.5, 0, 0.5], [0.5, 0, 0.5]]],
      [[0, 0, -1], [[0.5, 1, -0.5], [-0.5, 1, -0.5], [0.5, 0, -0.5], [-0.5, 0, -0.5]]],
      [[-1, 0, 0], [[-0.5, 1, -0.5], [-0.5, 1, 0.5], [-0.5, 0, -0.5], [-0.5, 0, 0.5]]],
      [[1, 0, 0], [[0.5, 1, 0.5], [0.5, 1, -0.5], [0.5, 0, 0.5], [0.5, 0, -0.5]]],
      [[0, 1, 0], [[-0.5, 1, -0.5], [0.5, 1, -0.5], [-0.5, 1, 0.5], [0.5, 1, 0.5]]],
    ];
    const pos = [], nor = [], uv = [], fid = [], idx = [];
    F.forEach(([n, q], f) => {
      const b = pos.length / 3;
      q.forEach((p, i) => {
        pos.push(p[0], p[1], p[2]);
        nor.push(n[0], n[1], n[2]);
        uv.push(i % 2, i < 2 ? 0 : 1);
        fid.push(f);
      });
      idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    });
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), fid: new Float32Array(fid), idx: new Uint16Array(idx) };
  }
  // 竖直的弧形带：半径 1，y 取 rows 里的高度（防火墙 0–1 是砖、1–1.62 是火焰）
  function arcMesh(a0, a1, n, rows) {
    const pos = [], nor = [], uv = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n, c = Math.cos(a), s = Math.sin(a);
      rows.forEach((y) => {
        pos.push(c, y, s);
        nor.push(c, 0, s);
        uv.push(i / n, y);
      });
    }
    const R = rows.length;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < R - 1; j++) {
        const a = i * R + j, b = a + R;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
  }
  // 半椭球护罩：赤道贴地，罩住站着的角色
  function domeMesh() {
    const pos = [], nor = [], uv = [], idx = [], N = 36, K = 14;
    for (let j = 0; j <= K; j++) {
      const t = (j / K) * (Math.PI / 2);
      for (let i = 0; i <= N; i++) {
        const p = (i / N) * Math.PI * 2, x = Math.sin(t) * Math.cos(p), z = Math.sin(t) * Math.sin(p), y = Math.cos(t);
        pos.push(x, y, z);
        nor.push(x, y, z);
        uv.push(i / N, y);
      }
    }
    for (let j = 0; j < K; j++)
      for (let i = 0; i < N; i++) {
        const a = j * (N + 1) + i, b = a + N + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
  }
  const quadMesh = () => ({ pos: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]), nor: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), idx: new Uint16Array([0, 1, 2, 1, 3, 2]) });
  const decalMesh = () => ({ pos: new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5]), nor: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), uv: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), idx: new Uint16Array([0, 2, 1, 1, 2, 3]) });

  // 机柜正面板：深色金属、10 个机位（散热格栅 + 硬盘位 + 指示灯），右侧留出血量灯带；指示灯像素的透明度设为 0.62，着色器据此让它们闪烁
  function panelCanvas() {
    const W = 256, H = 512, cv = root.document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d');
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#18212d');
    bg.addColorStop(1, '#0b1017');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#33404f';
    g.lineWidth = 8;
    g.strokeRect(4, 4, W - 8, H - 8);
    const LED = ['46,230,214', '120,255,140', '255,196,80', '90,170,255'];
    for (let i = 0; i < 10; i++) {
      const y = 22 + i * 46.5;
      g.fillStyle = '#141c26';
      g.fillRect(14, y, 200, 40);
      g.strokeStyle = '#2a3646';
      g.lineWidth = 2;
      g.strokeRect(14, y, 200, 40);
      g.fillStyle = '#05080c';
      for (let k = 0; k < 7; k++) g.fillRect(22 + k * 12, y + 9, 7, 22); // 散热格栅
      g.fillStyle = '#1d2733';
      g.fillRect(112, y + 8, 56, 24); // 硬盘位
      g.strokeStyle = '#3a4a5c';
      g.strokeRect(112, y + 8, 56, 24);
      for (let k = 0; k < 4; k++) {
        const x = 176 + (k % 2) * 16, yy = y + 10 + Math.floor(k / 2) * 14;
        g.clearRect(x, yy, 9, 7);
        g.fillStyle = `rgba(${LED[(i + k) % LED.length]},0.62)`;
        g.fillRect(x, yy, 9, 7);
      }
    }
    g.fillStyle = '#04060a';
    g.fillRect(220, 28, 20, 456); // 血量灯带槽（着色器里点亮）
    return cv;
  }
  // 机柜正面板（美术贴图版）：面板图按正面的实际宽高比放在左侧，右侧是金属边条和血量灯带槽；
  // 明亮、饱和的指示灯像素透明度设为 0.62，着色器据此让它们闪烁（和程序画的面板约定一致）
  function serverPanel(im) {
    const W = 512, H = 1024, cv = root.document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    const bg = g.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0, '#0b1017');
    bg.addColorStop(1, '#18212d');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    const pw = Math.min(W - 70, Math.round(((im.naturalWidth / im.naturalHeight) * SRV_H * W) / SRV_W)); // 贴图铺满正面，面板图先按比例压窄，贴上去才不变形
    g.drawImage(im, 0, 0, pw, H);
    g.fillStyle = '#04060a';
    g.fillRect(Math.round(0.86 * W), 28, Math.round(0.08 * W), H - 56); // 血量灯带槽（着色器里点亮）
    const d = g.getImageData(0, 0, pw, H);
    const px = d.data;
    for (let i = 0; i < px.length; i += 4) {
      const mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]);
      px[i + 3] = mx > 150 && mx - mn > 70 ? 158 : 255;
    }
    g.putImageData(d, 0, 0);
    return cv;
  }
  // 状态图标（白色，着色时乘以颜色）：锁（文件加密）、蠕虫（后门潜伏）、波纹箭头（流量冲击）、警示灯
  function iconCanvas(kind) {
    const S = 128, cv = root.document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    const g = cv.getContext('2d');
    g.strokeStyle = '#fff';
    g.fillStyle = '#fff';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.shadowColor = '#fff';
    g.shadowBlur = 10;
    if (kind === 'lock') {
      g.lineWidth = 11;
      g.beginPath();
      g.arc(64, 54, 22, Math.PI, 0);
      g.lineTo(86, 66);
      g.moveTo(42, 66);
      g.lineTo(42, 54);
      g.stroke();
      g.fillRect(30, 64, 68, 50);
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.arc(64, 84, 8, 0, Math.PI * 2);
      g.fill();
      g.fillRect(60, 86, 8, 16);
    } else if (kind === 'worm') {
      g.lineWidth = 13;
      g.beginPath();
      g.moveTo(22, 88);
      g.bezierCurveTo(40, 40, 60, 112, 78, 64);
      g.bezierCurveTo(88, 40, 100, 44, 106, 52);
      g.stroke();
      g.beginPath();
      g.arc(106, 50, 9, 0, Math.PI * 2);
      g.fill();
    } else if (kind === 'flood') {
      g.lineWidth = 9;
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(14, 34 + i * 30);
        g.bezierCurveTo(40, 20 + i * 30, 60, 48 + i * 30, 96, 34 + i * 30);
        g.lineTo(84, 24 + i * 30);
        g.moveTo(96, 34 + i * 30);
        g.lineTo(84, 44 + i * 30);
        g.stroke();
      }
    } else {
      const grd = g.createRadialGradient(64, 64, 0, 64, 64, 60);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.35, 'rgba(255,255,255,.55)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, S, S);
    }
    return cv;
  }
  function texFrom(gl, cv, premul) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!premul);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  const newSide = () => ({ hp: null, show: 0, max: 1, down: 0, downT: 0, hit: 0, cure: 0, lock: 0, worm: 0, flood: 0, st: { a12: 0, a13: 0, a9: 0 }, wall: 0, wallOn: 0, wallWarn: 0, wallHit: 0, wallHitU: 0.5, ring: 0 });

  /* ---------- 4×4 矩阵（列主序，与 WebGL 一致） ---------- */
  const M = {
    persp(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
      return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
    },
    look(e, a, u) {
      let z = [e[0] - a[0], e[1] - a[1], e[2] - a[2]];
      let l = Math.hypot(z[0], z[1], z[2]);
      z = z.map((v) => v / l);
      let x = [u[1] * z[2] - u[2] * z[1], u[2] * z[0] - u[0] * z[2], u[0] * z[1] - u[1] * z[0]];
      l = Math.hypot(x[0], x[1], x[2]);
      x = x.map((v) => v / l);
      const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
      const d = (p) => -(p[0] * e[0] + p[1] * e[1] + p[2] * e[2]);
      return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1]);
    },
    mul(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      return o;
    },
    // 模型矩阵：平移 · 绕 Y 转 · 绕 X 转 · 等比缩放
    model(x, y, z, ry, rx, s) {
      const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
      return new Float32Array([cy * s, 0, -sy * s, 0, sy * sx * s, cx * s, cy * sx * s, 0, sy * cx * s, -sx * s, cy * cx * s, 0, x, y, z, 1]);
    },
    // 平移 · 绕 Y 转 · 三个方向分别缩放（机柜、墙体、护罩用）
    trs(x, y, z, ry, sx, sy, sz) {
      const c = Math.cos(ry), s = Math.sin(ry);
      return new Float32Array([c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, x, y, z, 1]);
    },
    apply(m, p) {
      const o = [0, 0, 0, 0];
      for (let r = 0; r < 4; r++) o[r] = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * (p[3] === undefined ? 1 : p[3]);
      return o;
    },
  };

  /* ---------- 立绘 → 浮雕网格（按角色缓存，几个舞台共用） ---------- */
  const imgCache = new Map();
  function loadImage(cid) {
    if (!imgCache.has(cid)) {
      imgCache.set(cid, new Promise((resolve, reject) => {
        const im = new Image();
        im.decoding = 'async';
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('立绘加载失败：' + cid));
        im.src = imgOf(cid);
      }));
    }
    return imgCache.get(cid);
  }
  const meshCache = new Map();
  const DEPTH = 0.085; // 最厚处约为身高的 8.5%
  function buildMesh(cid, im) {
    if (meshCache.has(cid)) return meshCache.get(cid);
    const H = 240, W = Math.max(16, Math.round((im.naturalWidth * H) / im.naturalHeight));
    const cv = root.document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data;
    const N = W * H, mask = new Uint8Array(N), d = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      mask[i] = px[i * 4 + 3] > 100 ? 1 : 0;
      d[i] = mask[i] ? 1e9 : 0;
    }
    // 3-4 倒角距离变换：每个不透明像素到最近轮廓的距离（图片边界也算轮廓）
    const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[y * W + x]);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (mask[i]) d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
      }
    for (let y = H - 1; y >= 0; y--)
      for (let x = W - 1; x >= 0; x--) {
        const i = y * W + x;
        if (mask[i]) d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
      }
    // 圆弧截面：靠近轮廓迅速变厚，躯干处最厚；细小部分（发丝、长柄）保持扁平
    const R = W * 0.17;
    let z = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t = Math.min(1, d[i] / 3 / R);
      z[i] = mask[i] ? Math.sqrt(1 - (1 - t) * (1 - t)) : 0;
    }
    for (let pass = 0; pass < 2; pass++) {
      const o = new Float32Array(N);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          let s = 0, n = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= W || yy >= H) { n++; continue; }
              s += z[yy * W + xx];
              n++;
            }
          o[y * W + x] = mask[y * W + x] ? s / n : 0;
        }
      z = o;
    }
    const aspect = W / H, STEP = 2;
    const GX = Math.ceil((W - 1) / STEP) + 1, GY = Math.ceil((H - 1) / STEP) + 1;
    const sx = (i) => Math.min(W - 1, i * STEP), sy = (j) => Math.min(H - 1, j * STEP);
    const Z = (x, y) => z[Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))] * DEPTH;
    const pos = new Float32Array(GX * GY * 3), nor = new Float32Array(GX * GY * 3), uv = new Float32Array(GX * GY * 2);
    const dxw = aspect / (W - 1), dyw = 1 / (H - 1);
    for (let j = 0; j < GY; j++)
      for (let i = 0; i < GX; i++) {
        const x = sx(i), y = sy(j), k = j * GX + i;
        const u = x / (W - 1), v = y / (H - 1);
        pos[k * 3] = (u - 0.5) * aspect;
        pos[k * 3 + 1] = 1 - v;
        pos[k * 3 + 2] = Z(x, y);
        const gx = (Z(x + 2, y) - Z(x - 2, y)) / (4 * dxw);
        const gy = (Z(x, y - 2) - Z(x, y + 2)) / (4 * dyw);
        const l = Math.hypot(gx, gy, 1);
        nor[k * 3] = -gx / l;
        nor[k * 3 + 1] = -gy / l;
        nor[k * 3 + 2] = 1 / l;
        uv[k * 2] = u;
        uv[k * 2 + 1] = v;
      }
    const idx = [];
    const solid = (x0, y0) => {
      for (let y = y0; y <= Math.min(H - 1, y0 + STEP); y++) for (let x = x0; x <= Math.min(W - 1, x0 + STEP); x++) if (mask[y * W + x]) return true;
      return false;
    };
    for (let j = 0; j < GY - 1; j++)
      for (let i = 0; i < GX - 1; i++) {
        if (!solid(sx(i), sy(j))) continue;
        const a = j * GX + i, b = a + 1, c = a + GX, e = c + 1;
        idx.push(a, c, b, b, c, e);
      }
    const mesh = { aspect, pos, nor, uv, idx: new Uint16Array(idx) };
    meshCache.set(cid, mesh);
    return mesh;
  }

  /* ---------- WebGL 着色器 ---------- */
  const VS_CHAR = `attribute vec3 aP;attribute vec3 aN;attribute vec2 aU;uniform mat4 uVP;uniform mat4 uM;varying vec2 vU;varying vec3 vN;varying vec3 vW;
void main(){vU=aU;vN=mat3(uM)*aN;vec4 w=uM*vec4(aP,1.);vW=w.xyz;gl_Position=uVP*w;}`;
  const FS_CHAR = `precision mediump float;uniform sampler2D uT;uniform vec3 uRim;uniform vec3 uEye;uniform float uDead,uFlash,uGlow,uTime,uScan;varying vec2 vU;varying vec3 vN;varying vec3 vW;
void main(){vec4 c=texture2D(uT,vU);if(c.a<.5)discard;vec3 base=c.rgb/c.a;vec3 n=normalize(vN);vec3 v=normalize(uEye-vW);if(dot(n,v)<0.)n=-n;
vec3 L=normalize(vec3(-.5,.75,.65));float dif=max(dot(n,L),0.);float spec=pow(max(dot(reflect(-L,n),v),0.),24.)*.18;float rim=pow(1.-max(dot(n,v),0.),2.4);
vec3 col=base*(.6+.5*dif)+spec;col+=uRim*rim*(.65+1.4*uGlow);col+=uRim*uGlow*.07;
col*=1.-uScan*(.5+.5*sin(gl_FragCoord.y*1.7+uTime*5.));float g=dot(col,vec3(.3,.59,.11));col=mix(col,vec3(g)*vec3(.5,.58,.68)*.55,uDead);
col=mix(col,vec3(1.,.28,.32),uFlash*.6);gl_FragColor=vec4(col,1.);}`;
  const VS_FLOOR = `attribute vec2 aP;uniform mat4 uVP;varying vec3 vW;void main(){vW=vec3(aP.x,0.,aP.y);gl_Position=uVP*vec4(vW,1.);}`;
  const FS_FLOOR = `precision mediump float;varying vec3 vW;uniform vec4 uPad[4];uniform vec4 uPadC[4];uniform float uTime;uniform float uMid;
float ln(float x,float w){float f=abs(fract(x)-.5);return smoothstep(.5-w,.5,f);}
void main(){vec2 p=vW.xz;float fade=exp(-dot(p*vec2(.16,.3),p*vec2(.16,.3)));float grid=max(ln(p.x*1.25,.03),ln(p.y*1.25,.05))*.3*fade;
vec3 glow=vec3(.18,.9,.84)*grid*.55;float shade=0.;
float mid=uMid*exp(-abs(p.x)*9.)*fade;glow+=vec3(.75,.85,1.)*mid*.35;
for(int i=0;i<4;i++){vec4 q=uPad[i];if(q.z<=0.)continue;float r=length((p-q.xy)*vec2(1.,1.35));float ring=smoothstep(q.z+.05,q.z,r)*smoothstep(q.z-.12,q.z-.02,r);
float disc=exp(-r*r*5.)*.32;float pulse=.75+.25*sin(uTime*3.+float(i));glow+=uPadC[i].rgb*(ring*(.55+.45*uPadC[i].a*pulse)+disc*(.35+.65*uPadC[i].a));shade+=exp(-r*r*9.)*.55*q.w;}
gl_FragColor=vec4(glow,clamp(shade,0.,.7));}`;

  /* ---------- 场景道具着色器：服务器机柜、防火墙 / 护盾 / 锁链 / 图标、粒子 ---------- */
  const VS_BOX = `attribute vec3 aP;attribute vec3 aN;attribute vec2 aU;attribute float aF;uniform mat4 uVP;uniform mat4 uM;varying vec2 vU;varying vec3 vN;varying vec3 vW;varying float vF;
void main(){vU=aU;vF=aF;vN=mat3(uM)*aN;vec4 w=uM*vec4(aP,1.);vW=w.xyz;gl_Position=uVP*w;}`;
  // 机柜：正面贴程序画的面板（指示灯会闪），右侧竖条是血量灯带；受击泛红、加密时红色扫描、后门紫色脉冲、宕机变暗闪红
  const FS_BOX = `precision mediump float;uniform sampler2D uT;uniform vec3 uRim;uniform vec3 uEye;uniform float uTime,uHP,uDown,uLock,uWorm,uHit,uCure;varying vec2 vU;varying vec3 vN;varying vec3 vW;varying float vF;
float hs(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){vec3 n=normalize(vN);vec3 v=normalize(uEye-vW);vec3 L=normalize(vec3(-.5,.75,.65));float dif=max(dot(n,L),0.);vec3 col;
if(vF<.5){vec4 t=texture2D(uT,vU);col=t.rgb*(.8+.35*dif);float led=1.-step(.9,t.a);vec2 cell=floor(vU*vec2(24.,96.));float bl=step(.42,hs(cell+floor(uTime*(1.5+3.*hs(cell)))));
col+=t.rgb*led*(1.6*bl+.25)*(1.-uDown);
if(vU.x>.868&&vU.x<.93&&vU.y>.06&&vU.y<.94){float k=(.94-vU.y)/.88;float seg=step(.22,fract(k*18.));vec3 hc=mix(vec3(1.,.22,.25),vec3(.25,1.,.6),smoothstep(.18,.62,uHP));
float on=step(k,uHP);col=mix(col,hc*(.35+.95*seg),on*(1.-uDown*.7));}}
else if(vF>3.5){vec2 g=fract(vU*vec2(10.,6.));col=vec3(.06,.08,.11)+vec3(.05,.07,.09)*step(.5,g.x)*step(.2,g.y);}
else{col=vec3(.07,.09,.13)*(.55+.6*dif)+vec3(.03,.04,.05)*step(.5,fract(vU.y*18.));}
float e=max(abs(vU.x-.5),abs(vU.y-.5))*2.;col+=uRim*smoothstep(.9,1.,e)*.55*(1.-uDown);
col+=uRim*pow(1.-max(dot(n,v),0.),2.5)*.35;
col=mix(col,col*vec3(1.25,.4,.4)+vec3(.3,0.,.03)*(.5+.5*sin(vW.y*26.-uTime*7.)),uLock*.65);
col+=vec3(.6,.2,1.)*uWorm*pow(.5+.5*sin(vW.y*11.-uTime*3.+vW.x*4.),8.)*.7;
col+=vec3(.3,1.,.85)*uCure*(.4+.6*pow(.5+.5*sin(vW.y*14.+uTime*9.),4.));
col=mix(col,vec3(1.,.32,.28),uHit*.55);
float g=dot(col,vec3(.3,.59,.11));col=mix(col,vec3(g)*.32+vec3(.35,0.,0.)*step(.5,fract(uTime*1.6))*step(vF,.5),uDown*.85);
gl_FragColor=vec4(col,1.);}`;
  const VS_FX = `attribute vec3 aP;attribute vec3 aN;attribute vec2 aU;uniform mat4 uVP;uniform mat4 uM;varying vec2 vU;varying vec3 vN;varying vec3 vW;
void main(){vU=aU;vN=mat3(uM)*aN;vec4 w=uM*vec4(aP,1.);vW=w.xyz;gl_Position=uVP*w;}`;
  // 加法混合的全息道具：uMode 0 图标 / 1 防火墙砖墙 / 2 六边形护盾 / 3 锁链环 / 4 地面光环
  const FS_FX = `precision mediump float;uniform sampler2D uT;uniform vec3 uCol;uniform vec3 uEye;uniform float uMode,uTime,uAlpha,uRise,uHit,uHitU,uLen,uWarn,uTexOn;varying vec2 vU;varying vec3 vN;varying vec3 vW;
float hs(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hs(i),hs(i+vec2(1.,0.)),f.x),mix(hs(i+vec2(0.,1.)),hs(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){return vn(p)*.55+vn(p*2.07)*.3+vn(p*4.3)*.15;}
void main(){vec3 col=vec3(0.);float fres=pow(1.-abs(dot(normalize(vN),normalize(uEye-vW))),1.6);
if(uMode<.5){vec4 t=texture2D(uT,vU);col=t.rgb*uCol;}
else if(uMode<1.5){float v=vU.y;float u=vU.x*uLen;float grow=uRise*1.62;if(v>grow)discard;
if(v<1.){vec2 b=vec2(u/.32,v*7.);float row=floor(b.y);b.x+=mod(row,2.)*.5;vec2 f=fract(b);
float m=max(1.-smoothstep(0.,.09,min(f.y,1.-f.y)),1.-smoothstep(0.,.05,min(f.x,1.-f.x)));float nz=hs(floor(b));
float flow=.5+.5*sin(u*2.6-uTime*2.2+v*5.);vec3 brick=mix(vec3(.5,.1,.04),vec3(.95,.36,.08),nz)*(.32+.3*flow);
if(uTexOn>.5){vec4 tx=texture2D(uT,vec2(u*.61+uTime*.02,1.-v));col=tx.rgb*(.55+.35*flow)*(.75+.45*fres)+uCol*smoothstep(.16,0.,v)*.9+uCol*smoothstep(.04,0.,abs(v-.985))*.6;}
else col=(brick+uCol*m*.95+vec3(1.,.5,.15)*m*.45)*(.62+.5*fres)+uCol*smoothstep(.16,0.,v)*.9;
col*=1.-uWarn*.45*step(.5,fract(uTime*1.3));}
else{float fz=(v-1.)/.62;float fl=fbm(vec2(u*2.3,v*3.2-uTime*2.6));float sh=fl+(1.-fz)*.62-fz*.78;float a=smoothstep(.32,.74,sh)*(1.-fz);
col=mix(vec3(1.,.92,.55),vec3(1.,.3,.06),clamp(fz*1.3,0.,1.))*a*1.5;}
if(uHit>0.){float d=length(vec2((vU.x-uHitU)*uLen,(v-.45)*.8));float r=(1.-uHit)*1.6;float w=smoothstep(.2,0.,abs(d-r))*uHit;col+=vec3(1.,.82,.45)*w*2.2+vec3(1.,.6,.3)*uHit*.25*step(v,1.);}
col+=vec3(1.,.92,.7)*smoothstep(grow-.1,grow,v)*step(uRise,.999)*1.6;}
else if(uMode<2.5){vec2 p=vec2(vU.x*20.,vU.y*7.5);vec2 r=vec2(1.,1.732);vec2 h=r*.5;vec2 a1=mod(p,r)-h;vec2 b1=mod(p-h,r)-h;vec2 gv=dot(a1,a1)<dot(b1,b1)?a1:b1;
vec2 q=abs(gv);float hd=max(dot(q,normalize(vec2(1.,1.732))),q.x);float line=smoothstep(.43,.5,hd);float scan=.5+.5*sin(vW.y*8.-uTime*3.);
float a=(fres*1.05+line*.4*(.55+.45*scan)+.06)*clamp(uRise*1.3-(1.-vU.y)*.3,0.,1.);
col=uCol*a*1.1+vec3(1.)*line*fres*.22+(uCol+.25)*uHit*(.12+fres*1.1);}
else if(uMode<3.5){float u=vU.x*uLen*3.2-uTime*1.4;float f=fract(u);float link=smoothstep(.0,.12,f)*smoothstep(.62,.5,f);float edge=1.-abs(vU.y-.5)*2.;
col=uCol*(link*.95+.18)*smoothstep(0.,.35,edge)*(1.+uHit*1.5);}
else{float r=length(vU-.5)*2.;float ring=smoothstep(1.,.92,r)*smoothstep(.7,.86,r);col=uCol*(ring*.9+exp(-r*r*3.)*.22)*(.8+.2*sin(uTime*2.));}
gl_FragColor=vec4(col*uAlpha,0.);}`;
  const VS_PT = `attribute vec3 aP;attribute vec4 aC;attribute float aS;uniform mat4 uVP;uniform float uScale;varying vec4 vC;
void main(){vec4 p=uVP*vec4(aP,1.);gl_Position=p;gl_PointSize=clamp(aS*uScale/p.w,1.,96.);vC=aC;}`;
  // 粒子：加法（火花、光点）和普通混合（烟）共用一套，uSmoke=1 时按烟的透明度混合
  const FS_PT = `precision mediump float;uniform float uSmoke;varying vec4 vC;
void main(){vec2 d=gl_PointCoord-.5;float r=dot(d,d)*4.;if(r>1.)discard;float a=mix(exp(-r*3.2),(1.-r)*.9,uSmoke)*vC.a;
gl_FragColor=uSmoke>.5?vec4(vC.rgb*a,a):vec4(vC.rgb*a,0.);}`;

  /* ---------- 对战背景：极光 / 星空 / 星云 / 数据雨，全部由着色器实时算出，没有贴图 ---------- */
  // 屏幕空间的"远景幕布"：地平线对齐地面网格的远边，上面是天空、下面是暗色地面；
  // 会随战况变化：领先一方的队色轻轻渗进天空，服务器被重创时闪一下，胜利时整片天空换成胜方颜色（星空会下流星雨）
  const SCENES = ['aurora', 'stars', 'nebula', 'rain'];
  const SCENE_ID = { none: 0, aurora: 1, stars: 2, nebula: 3, rain: 4 };
  const VS_SKY = `attribute vec2 aP;void main(){gl_Position=vec4(aP,0.,1.);}`;
  const FS_SKY = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;uniform float uPx,uTime,uScene,uHz,uLean,uPulse,uWin,uMove;uniform vec3 uPulseC,uWinC;
float hs(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hs(i),hs(i+vec2(1.,0.)),f.x),mix(hs(i+vec2(0.,1.)),hs(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){return vn(p)*.57+vn(p*2.03+vec2(3.1,1.7))*.29+vn(p*4.11+vec2(7.3,2.9))*.14;}
float star(vec2 p,float dens,float keep,float halo,float t){vec2 g=p*dens,id=floor(g),f=fract(g);float r=hs(id+11.3);if(r>keep)return 0.;
vec2 o=vec2(hs(id+.37),hs(id+5.71))*.6+.2;float d=length(f-o)/(dens*uPx);float b=hs(id+2.9);b*=b;
float tw=1.-uMove*.5*(.5+.5*sin(t*(.7+2.4*hs(id+7.7))+r*90.));return ((1.-smoothstep(.25,1.35,d))*(.3+.7*b)+halo*b*.5*exp(-d*.55))*tw;}
float meteor(vec2 p,float t,float per,float sd,float asp){float k=t/per+sd,i=floor(k),tau=fract(k)*per;if(tau>1.2)return 0.;
vec2 s=vec2((hs(vec2(i,sd))-.5)*asp,uHz+.28+.3*hs(vec2(i,sd+1.3)));vec2 dir=normalize(vec2(hs(vec2(i,sd+2.1))>.5?-1.:1.,-.45-.35*hs(vec2(i,sd+3.7))));
vec2 q=p-(s+dir*tau*.75);float al=dot(q,-dir),sw=abs(dot(q,vec2(-dir.y,dir.x)));
return step(0.,al)*(1.-smoothstep(0.,.17,al))*(1.-smoothstep(.4*uPx,1.8*uPx,sw))*smoothstep(0.,.06,tau)*(1.-smoothstep(.8,1.2,tau));}
vec3 aurora(vec2 p,float h,float t){vec3 a=vec3(0.);for(int k=0;k<3;k++){float fk=float(k);
float base=.09+.1*fk+.12*(fbm(vec2(p.x*.55+fk*4.1+t*(.03+.012*fk),fk*2.3+t*.017))-.5);float y=h-base;if(y<-.03)continue;
float edge=smoothstep(-.025,.012,y),up=exp(-max(y,0.)*(3.2+1.4*fk));
float rays=.4+.6*vn(vec2(p.x*(17.+7.*fk)+2.4*sin(p.x*1.6+t*.22+fk*2.),t*.3+fk*9.));
float lum=.25+.75*smoothstep(.2,.8,vn(vec2(p.x*.85-t*.05+fk*7.,fk*3.)));
vec3 c=mix(vec3(.1,1.,.56),vec3(.6,.27,1.),smoothstep(.02,.3,y));a+=c*edge*up*rays*lum*(.5+1.1*exp(-max(y,0.)*20.))*(.52-.12*fk);}return a;}
vec3 galaxy(vec2 p,float h,float t){vec2 q=vec2(p.x*.94-(h-.25)*.34,(h-.25)*.94+p.x*.34);float w=q.y+.07*(vn(q*1.6+vec2(t*.004,0.))-.5);
float band=exp(-w*w*22.);if(band<.02)return vec3(0.);float cl=fbm(q*vec2(2.6,5.)+vec2(t*.006,1.3)),dust=smoothstep(.5,.72,fbm(q*vec2(4.,8.)+vec2(5.1,t*.004)));
vec3 c=mix(vec3(.16,.2,.48),vec3(.5,.32,.72),cl)+vec3(.05,.2,.22)*smoothstep(.55,.85,cl);return c*band*(.2+.8*cl)*(1.-.75*dust)*.55;}
vec3 nebula(vec2 p,float h,float t){vec2 w=vec2(fbm(p*1.3+vec2(t*.008,0.)),fbm(p*1.3+vec2(5.2,1.3)-vec2(0.,t*.01)));float n=fbm(p*1.05+w*1.8+vec2(0.,t*.005));
vec3 c=mix(vec3(.03,.3,.4),vec3(.5,.08,.4),smoothstep(.3,.7,w.x));c=mix(c,vec3(.26,.14,.6),smoothstep(.35,.75,w.y));
float I=smoothstep(.36,.88,n);return c*I*.7+vec3(.9,.82,1.)*pow(I,5.)*.22;}
vec3 rain(vec2 p,float h,float t){float cw=13.*uPx,chh=cw*1.3;vec2 g=vec2(p.x/cw,(1.-p.y)/chh),id=floor(g),f=fract(g);
float cr=hs(vec2(id.x,3.7));if(cr<.36)return vec3(0.);float len=6.+16.*hs(vec2(id.x,1.3)),sp=4.+7.*hs(vec2(id.x,9.1));
float d=mod(t*sp*uMove+cr*173.,1./chh+len*1.5)-id.y;if(d<0.||d>len)return vec3(0.);
vec2 gc=floor(f*vec2(4.,6.));if(gc.x>2.5||gc.y>4.5)return vec3(0.);
float ch=floor(t*uMove*(.8+3.*hs(id+.5)))+floor(hs(id)*50.);float bit=step(.45,hs(gc*1.7+vec2(ch*3.1,ch*1.9)));float head=1.-smoothstep(0.,1.3,d);
return mix(vec3(.1,.82,.76),vec3(.86,1.,.97),head)*bit*(pow(1.-d/len,1.6)*.62+head*.55);}
void main(){vec2 uv=gl_FragCoord.xy/uRes;float asp=uRes.x/uRes.y,t=uTime,h=uv.y-uHz;vec2 p=vec2((uv.x-.5)*asp,uv.y);
vec3 col=h>0.?mix(vec3(.022,.045,.078),vec3(.005,.01,.022),smoothstep(0.,.55,h)):mix(vec3(.02,.034,.052),vec3(.007,.011,.018),smoothstep(0.,.3,-h));
vec3 e=vec3(0.),gc=vec3(.1,.7,.45);float st=0.;
if(uScene<1.5){if(h>-.03)e=aurora(p,h,t);st=star(p,46.,.1,0.,t)*.7+star(p,14.,.2,1.,t);}
else if(uScene<2.5){gc=vec3(.3,.34,.7);if(h>-.05)e=galaxy(p,h,t);st=star(p,58.,.15,0.,t)+star(p,30.,.1,0.,t)*.8+star(p,12.,.26,1.,t)*1.2;st*=1.+2.5*(e.r+e.g+e.b);
if(uMove>.5){st+=meteor(p,t,6.5,.13,asp)*1.5;if(uWin>.01)st+=(meteor(p,t,.8,.41,asp)+meteor(p,t,1.1,.77,asp)+meteor(p,t,1.5,.29,asp))*1.5*uWin;}}
else if(uScene<3.5){gc=vec3(.48,.17,.5);if(h>-.02)e=nebula(p,h,t)*smoothstep(-.02,.16,h)*1.15;st=(star(p,50.,.12,0.,t)*.8+star(p,13.,.22,1.,t))*(1.-min(1.,(e.r+e.g+e.b)*1.2));}
else{gc=vec3(.1,.7,.65);if(h>-.02)e=rain(p,h,t)*smoothstep(-.02,.1,h);st=star(p,40.,.06,0.,t)*.45;}
st*=smoothstep(0.,.07,h);float l=dot(e,vec3(.3,.59,.11));
e=mix(e,(uLean>0.?vec3(.25,.64,1.):vec3(1.,.3,.39))*l*1.6,min(1.,abs(uLean))*.28);
e=mix(e,uWinC*l*1.9,uWin*.75)*(1.+uWin*.9+uPulse*1.1);gc=mix(gc,uWinC,uWin*.7);
col+=e+vec3(.82,.9,1.)*st+gc*(.05+.07*uWin+.05*uPulse)*exp(-abs(h)*14.)+uPulseC*uPulse*.1*exp(-abs(h)*5.);
col*=.58+.42*(1.-smoothstep(.3,1.3,length((uv-vec2(.5,.56))*vec2(1.,1.3))));gl_FragColor=vec4(col,1.);}`;
  // 按房间号挑背景：同一场里双方选手和大屏看到的是同一片天；地址栏 ?bg=aurora|stars|nebula|rain 可指定，?bg=off 关掉
  function sceneFor(seed) {
    const q = /[?&]bg=(\w+)/.exec(root.location.search);
    if (q) return q[1] === 'off' ? 'none' : SCENE_ID[q[1]] ? q[1] : SCENES[0];
    const s = String(seed || Math.random());
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return SCENES[(h >>> 0) % SCENES.length];
  }

  function compile(gl, vs, fs) {
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = { p };
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
      loc[u] = gl.getUniformLocation(p, u);
    }
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < na; i++) {
      const a = gl.getActiveAttrib(p, i).name;
      loc[a] = gl.getAttribLocation(p, a);
    }
    return loc;
  }

  /* ---------- 舞台 ---------- */
  // opt.mode: 'field'（对战场地，2 对 2）或 'solo'（角色选取，单人大立牌，可拖动转身）
  function Stage(host, opt) {
    this.host = host;
    this.opt = Object.assign({ mode: 'field' }, opt);
    this.cast = new Map();
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    this.camera(); // 先按 1×1 算一次相机：元素还没插进页面、被隐藏或尺寸为 0 时也有可用的矩阵
    this.t0 = performance.now();
    this.listeners = [];
    this.dirty = true;
    this.drag = null;
    this.yaw = 0;
    this.scene = 'none';
    this.gl = null;
    if (this.opt.mode === 'field') {
      this.props = { me: newSide(), op: newSide(), shields: new Map() };
      this.parts = [];
      this.shots = [];
    }
    this.el = root.document.createElement('div');
    this.el.className = 'st3d ' + this.opt.mode;
    host.appendChild(this.el);
    const want = this.opt.gl !== false && !/[?&]nogl\b/.test(root.location.search);
    if (want) {
      try {
        this.initGL();
      } catch (e) {
        this.gl = null;
      }
    }
    if (!this.gl) this.el.classList.add('css');
    this.ro = root.ResizeObserver ? new root.ResizeObserver(() => this.resize()) : null;
    if (this.ro) this.ro.observe(this.el);
    else root.addEventListener('resize', (this.onWin = () => this.resize()));
    if (this.opt.mode === 'solo') this.bindDrag();
    this.resize();
    this.loop = this.loop.bind(this);
    this.raf = root.requestAnimationFrame(this.loop);
    ALL.add(this);
    HOOKS.forEach((fn) => {
      try {
        fn(this);
      } catch (e) {
        /* 附加层出错不影响舞台 */
      }
    });
  }
  const ALL = new Set();
  const HOOKS = [];
  // 附加层（例如 3D 角色）：对已有的舞台立即调用一次，之后每新建一个舞台再调用
  const onStage = (fn) => {
    HOOKS.push(fn);
    ALL.forEach((st) => fn(st));
  };
  Stage.prototype.initGL = function () {
    const cv = root.document.createElement('canvas');
    const gl = cv.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true }) || cv.getContext('experimental-webgl');
    if (!gl) throw new Error('no webgl');
    this.canvas = cv;
    this.el.appendChild(cv);
    this.gl = gl;
    this.pc = compile(gl, VS_CHAR, FS_CHAR);
    this.pf = compile(gl, VS_FLOOR, FS_FLOOR);
    if (this.opt.mode === 'field') {
      try {
        this.sky = compile(gl, VS_SKY, FS_SKY);
        this.quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      } catch (e) {
        this.sky = null; // 个别显卡编译不了天空着色器：退回 CSS 版背景
        this.el.classList.add('nosky');
      }
    }
    if (this.props) {
      try {
        this.initProps();
      } catch (e) {
        this.mesh = null; // 个别显卡编译不了道具着色器：角色照常用 WebGL，服务器和墙退回 CSS
      }
    }
    const S = this.opt.mode === 'solo' ? 2.2 : 7.5;
    this.floor = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.floor);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-S, -S * 0.7, S, -S * 0.7, -S, S * 0.7, S, S * 0.7]), gl.STATIC_DRAW);
    cv.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
      cv.remove();
      this.el.classList.add('css');
      this.cast.forEach((c) => (c.gpu = null));
      this.syncCss();
    });
  };
  // 角色登场：list = [{ key, cid, team: 'me'|'op', x, z, yaw, h }]
  Stage.prototype.setCast = function (list) {
    const keep = new Set(list.map((c) => c.key));
    this.cast.forEach((c, k) => {
      if (!keep.has(k)) {
        if (c.img && c.img.parentNode) c.img.remove();
        this.cast.delete(k);
      }
    });
    for (const o of list) {
      let c = this.cast.get(o.key);
      if (!c || c.cid !== o.cid) {
        if (c && c.img && c.img.parentNode) c.img.remove();
        c = { key: o.key, cid: o.cid, art: this.opt.mode === 'solo' ? o.cid + '-front' : o.cid, mesh: null, gpu: null, img: null, flash: 0, shake: 0, phase: Math.random() * 6.28 };
        this.cast.set(o.key, c);
        this.load(c);
      }
      Object.assign(c, { team: o.team || 'none', x: o.x || 0, z: o.z || 0, yaw: o.yaw || 0, h: o.h || 1, dead: o.dead ? 1 : 0, glow: o.glow || 0, pad: o.pad === undefined ? 1 : o.pad, active: o.active ? 1 : 0, flip: this.opt.mode === 'field' && o.team === 'op' ? 1 : 0 });
    }
    this.dirty = true;
    this.syncCss();
    this.emit();
  };
  Stage.prototype.load = function (c) {
    loadImage(c.art).then(
      (im) => {
        c.src = im;
        try {
          c.mesh = buildMesh(c.art, im);
        } catch (e) {
          c.mesh = null; // 读不了像素（例如本地文件打开时浏览器限制）：退回 CSS 立牌
        }
        if (!c.mesh && this.gl) {
          this.gl = null;
          if (this.canvas) this.canvas.remove();
          this.el.classList.add('css');
        }
        this.dirty = true;
        this.syncCss();
        this.emit();
      },
      () => {}
    );
  };
  Stage.prototype.upload = function (c) {
    const gl = this.gl;
    const m = c.mesh;
    const buf = (data, target) => {
      const b = gl.createBuffer();
      gl.bindBuffer(target || gl.ARRAY_BUFFER, b);
      gl.bufferData(target || gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return b;
    };
    // 纹理统一缩放到 2 的幂（512×1024）再生成多级纹理，远处不闪烁
    const cv = root.document.createElement('canvas');
    cv.width = 512;
    cv.height = 1024;
    cv.getContext('2d').drawImage(c.src, 0, 0, 512, 1024);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    c.gpu = { pos: buf(m.pos), nor: buf(m.nor), uv: buf(m.uv), idx: buf(m.idx, gl.ELEMENT_ARRAY_BUFFER), n: m.idx.length, tex };
  };
  Stage.prototype.resize = function () {
    const r = this.el.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    const dpr = Math.min(2, root.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr && this.vp) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    if (this.canvas) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.camera();
    this.dirty = true;
    this.syncCss();
    this.emit();
  };
  // 相机：保证左右两队、头顶到脚底都在画面里；窄屏时自动拉远
  Stage.prototype.camera = function () {
    const aspect = this.w / this.h, fov = (this.opt.mode === 'solo' ? 24 : 28) * (Math.PI / 180);
    const tanV = Math.tan(fov / 2), tanH = tanV * aspect;
    let look, eye;
    if (this.opt.mode === 'solo') {
      const halfW = 0.42, top = 1.05, bottom = -0.06;
      const dist = Math.max(halfW / tanH, (top - bottom) / 2 / tanV) + 0.35;
      look = [0, (top + bottom) / 2, 0];
      eye = [0, look[1] + dist * 0.12, dist];
    } else {
      const halfW = 3.62, top = 2.05, bottom = -0.35; // 两侧留出服务器机柜和防火墙
      const fit = Math.max(halfW / tanH, (top - bottom) / 2 / tanV);
      const dist = fit + 0.7;
      // 竖屏等窄画面按宽度取景，上下会有富余：把人物压低，空间留给头顶的名牌和提示
      const spare = Math.max(0, fit * tanV - (top - bottom) / 2);
      look = [0, (top + bottom) / 2 + 0.02 + spare * 0.55, 0];
      eye = [0, look[1] + dist * 0.2, dist];
    }
    this.eye = eye;
    this.look = look;
    this.fov = fov;
    this.tanV = tanV;
    this.vp = M.mul(M.persp(fov, aspect, 0.1, 60), M.look(eye, look, [0, 1, 0]));
    if (this.opt.mode === 'field') {
      const fe = M.apply(this.vp, [0, 0, -5.25]); // 地面网格的远边就是背景的地平线
      this.hz = Math.max(0.15, Math.min(0.85, fe[1] / fe[3] * 0.5 + 0.5));
    }
  };
  Stage.prototype.project = function (p) {
    const c = M.apply(this.vp, p);
    return { x: (c[0] / c[3] * 0.5 + 0.5) * this.w, y: (1 - (c[1] / c[3] * 0.5 + 0.5)) * this.h };
  };
  Stage.prototype.yawOf = function (c, t) {
    const sway = REDUCED.matches ? 0 : Math.sin(t * 0.55 + c.phase) * 0.05;
    return c.yaw + sway + (this.opt.mode === 'solo' ? this.yaw : 0);
  };
  // 每名角色在画面上的位置（CSS 像素，相对舞台左上角），供界面叠层摆放名牌、血条、目标框和特效
  Stage.prototype.rects = function () {
    const out = {};
    this.cast.forEach((c) => {
      const a = c.mesh ? c.mesh.aspect : 0.55;
      const hw = (a / 2) * c.h;
      const foot = this.project([c.x, 0, c.z]);
      const head = this.project([c.x, c.h * 1.02, c.z]);
      const chest = this.project([c.x, c.h * 0.62, c.z]);
      const l = this.project([c.x - hw, c.h * 0.5, c.z]), r = this.project([c.x + hw, c.h * 0.5, c.z]);
      out[c.key] = { x: Math.min(l.x, r.x), y: head.y, w: Math.abs(r.x - l.x), h: foot.y - head.y, head, chest, foot };
    });
    // 服务器机柜：srv:me / srv:op（界面在它头顶放血条和状态）
    if (this.props)
      ['me', 'op'].forEach((side) => {
        const [x, z] = SRV[side];
        const top = this.project([x, SRV_H + 0.06, z]), mid = this.project([x, SRV_H * 0.55, z]), foot = this.project([x, 0, z]);
        const l = this.project([x - WALL_R, SRV_H * 0.5, z]), r = this.project([x + WALL_R, SRV_H * 0.5, z]);
        out['srv:' + side] = { x: Math.min(l.x, r.x), y: top.y, w: Math.abs(r.x - l.x), h: foot.y - top.y, head: top, chest: mid, foot };
      });
    return out;
  };
  Stage.prototype.onLayout = function (fn) {
    this.listeners.push(fn);
  };
  Stage.prototype.emit = function () {
    const r = this.rects();
    this.listeners.forEach((fn) => fn(r));
  };
  Stage.prototype.flash = function (key) {
    const c = this.cast.get(key);
    if (c) {
      c.flash = 1;
      c.shake = 1;
      this.dirty = true;
      if (c.img) c.img.animate([{ filter: 'brightness(2) saturate(0) sepia(1) hue-rotate(-50deg)' }, { filter: 'none' }], 420);
    }
  };
  // 让一名角色做一个动作（见 ACT）；只改绘制时的位移和缩放，不动站位，名牌和点击区域照旧
  Stage.prototype.act = function (key, kind) {
    const c = this.cast.get(key);
    if (!c || c.dead || !ACT[kind] || REDUCED.matches) return;
    c.act = kind;
    c.actAt = root.performance.now();
    this.dirty = true;
    if (this.gl || !c.img || !c.img.animate) return;
    // CSS 立牌（退回模式）：用独立的 translate / scale 属性做同样的动作，不覆盖原有的 transform
    const dir = c.x > 0 ? -1 : 1;
    const h = c.img.offsetHeight || 200;
    const frames = [];
    for (let i = 0; i <= 12; i++) {
      const q = pose(kind, i / 12);
      frames.push({ translate: `${(q.dx * h * dir).toFixed(1)}px ${(-q.dy * h).toFixed(1)}px`, scale: `${q.sx.toFixed(3)} ${q.sy.toFixed(3)}` });
    }
    c.img.animate(frames, { duration: ACT[kind] * 1000 });
  };
  // 一方全体角色一起做动作（获胜时跳两下，服务器重创时一起受震）
  Stage.prototype.cheer = function (team, kind) {
    this.cast.forEach((c) => c.team === team && this.act(c.key, kind || 'win'));
    if (!kind || kind === 'win') {
      this.winAt = root.performance.now();
      this.skyWinC = TEAM[team] || TEAM.none;
    }
  };
  // 换背景：'aurora' 极光、'stars' 星空、'nebula' 星云、'rain' 数据雨、'none' 沿用原来的 CSS 底色
  Stage.prototype.setScene = function (name) {
    const s = SCENE_ID[name] ? name : 'none';
    if (s === this.scene) return;
    this.scene = s;
    this.el.dataset.bg = s;
    this.dirty = true;
  };
  Stage.prototype.set = function (key, props) {
    const c = this.cast.get(key);
    if (!c) return;
    Object.assign(c, props);
    this.dirty = true;
    this.syncCss();
  };
  // CSS 立牌（退回模式）：图片放在投影位置，用 CSS 3D 转身
  Stage.prototype.syncCss = function () {
    if (this.props && (!this.gl || !this.mesh)) this.syncCssProps();
    if (this.gl) return;
    this.cast.forEach((c) => {
      if (!c.img) {
        c.img = root.document.createElement('img');
        c.img.className = 'st3d-img ' + c.team + (c.flip ? ' flip' : '');
        c.img.alt = '';
        c.img.decoding = 'async';
        c.img.src = imgOf(c.art);
        this.el.appendChild(c.img);
      }
      const foot = this.project([c.x, 0, c.z]), top = this.project([c.x, c.h, c.z]);
      const a = c.mesh ? c.mesh.aspect : c.src ? c.src.naturalWidth / c.src.naturalHeight : 0.55;
      const h = Math.max(1, foot.y - top.y);
      c.img.style.height = h + 'px';
      c.img.style.width = h * a + 'px';
      c.img.style.left = foot.x + 'px';
      c.img.style.top = foot.y + 'px';
      c.img.style.setProperty('--yaw', (this.yawOf(c, 0) * 57.3).toFixed(1) + 'deg');
      c.img.classList.toggle('dead', !!c.dead);
      c.img.classList.toggle('glow', c.glow > 0.3);
      c.img.classList.toggle('active', !!c.active);
    });
  };
  // 退回模式下的服务器和防火墙：CSS 画的机柜，墙是底部一道砖纹
  Stage.prototype.syncCssProps = function () {
    this.cssSrv = this.cssSrv || {};
    ['me', 'op'].forEach((side) => {
      let el = this.cssSrv[side];
      if (!el) {
        el = root.document.createElement('div');
        el.className = 'st3d-srv ' + side;
        el.innerHTML = '<i class="hp"></i><i class="wl"></i>';
        this.el.appendChild(el);
        this.cssSrv[side] = el;
      }
      const [x, z] = SRV[side];
      const foot = this.project([x, 0, z]), top = this.project([x, SRV_H, z]);
      const h = Math.max(1, foot.y - top.y);
      el.style.left = foot.x + 'px';
      el.style.top = foot.y + 'px';
      el.style.height = h + 'px';
      el.style.width = (h * SRV_W) / SRV_H + 'px';
      const P = this.props[side];
      el.style.setProperty('--hp', (P.hp === null ? 1 : P.hp / P.max).toFixed(3));
      el.classList.toggle('down', !!P.down);
      el.classList.toggle('wall', !!P.wallOn);
      el.classList.toggle('lock', !!P.st.a12);
    });
  };
  Stage.prototype.bindDrag = function () {
    const el = this.el;
    el.style.touchAction = 'pan-y';
    el.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, yaw: this.yaw, id: e.pointerId };
      try {
        el.setPointerCapture(e.pointerId);
      } catch (err) {
        /* 忽略 */
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.drag || e.pointerId !== this.drag.id) return;
      const y = this.drag.yaw + (e.clientX - this.drag.x) * (this.free3d ? 0.012 : 0.008);
      this.yaw = this.free3d ? y : Math.max(-0.8, Math.min(0.8, y));
      this.dirty = true;
      this.syncCss();
    });
    const up = () => {
      this.drag = null;
      this.release = performance.now();
      this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  Stage.prototype.loop = function (now) {
    if (this.dead) return;
    this.raf = root.requestAnimationFrame(this.loop);
    if (!this.el.isConnected || root.document.hidden) {
      this.lastT = now;
      return;
    }
    const t = (now - this.t0) / 1000;
    const dt = Math.min(0.05, Math.max(0, (now - (this.lastT || now)) / 1000));
    this.lastT = now;
    // 松手 1.5 秒后慢慢转回正面
    if (this.opt.mode === 'solo' && !this.drag && this.release && now - this.release > 1500 && Math.abs(this.yaw) > 0.002) {
      this.yaw *= 0.94;
      this.dirty = true;
      this.syncCss();
    }
    let busy = false;
    this.cast.forEach((c) => {
      if (c.flash > 0 || c.shake > 0) {
        c.flash = Math.max(0, c.flash - 0.045);
        c.shake = Math.max(0, c.shake - 0.035);
        busy = true;
      }
      if (c.act) {
        if (now - c.actAt < ACT[c.act] * 1000) busy = true;
        else {
          c.act = ''; // 动作结束：再画一帧回到原姿态
          this.dirty = true;
        }
      }
    });
    if (this.props) busy = this.stepProps(dt, t) || busy;
    // 背景随战况：重创闪光衰减、胜利时 0.4 秒亮起、保持 2 秒多再慢慢退回；领先方队色缓慢渗入
    if (this.skyPulse > 0) {
      this.skyPulse = Math.max(0, this.skyPulse - dt * 1.8);
      busy = true;
    }
    if (this.winAt) {
      const w = (now - this.winAt) / 1000;
      this.skyWin = w < 0.4 ? w / 0.4 : w < 2.6 ? 1 : Math.max(0, 1 - (w - 2.6) / 3.4);
      if (w > 6) this.winAt = 0;
      busy = true;
    }
    if (this.lean !== undefined && Math.abs(this.lean - (this.leanS || 0)) > 0.002) {
      this.leanS = (this.leanS || 0) + (this.lean - (this.leanS || 0)) * Math.min(1, dt * 1.5);
      this.dirty = true;
    }
    if (!this.gl) return;
    if (!busy && !this.dirty && REDUCED.matches) return;
    if (!busy && !this.dirty && now - (this.lastDraw || 0) < 32) return; // 待机摆动 30 帧足够，省电
    this.lastDraw = now;
    this.dirty = false;
    this.draw(REDUCED.matches ? 0 : t);
  };
  Stage.prototype.draw = function (t) {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // 背景天空：整屏一张四边形，不写深度，最先画
    if (this.sky && this.scene !== 'none') {
      const K = this.sky;
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(K.p);
      gl.uniform2f(K.uRes, this.canvas.width, this.canvas.height);
      gl.uniform1f(K.uPx, this.dpr / this.canvas.height);
      gl.uniform1f(K.uTime, t % 3600);
      gl.uniform1f(K.uScene, SCENE_ID[this.scene]);
      gl.uniform1f(K.uHz, this.hz || 0.5);
      gl.uniform1f(K.uLean, this.leanS || 0);
      gl.uniform1f(K.uPulse, this.skyPulse || 0);
      gl.uniform3fv(K.uPulseC, this.skyPulseC || TEAM.none);
      gl.uniform1f(K.uWin, this.skyWin || 0);
      gl.uniform3fv(K.uWinC, this.skyWinC || TEAM.none);
      gl.uniform1f(K.uMove, REDUCED.matches ? 0 : 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.enableVertexAttribArray(K.aP);
      gl.vertexAttribPointer(K.aP, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(K.aP);
    }
    // 地面：网格 + 站位光圈 + 影子（预乘透明度：颜色是发光，透明度是暗影）
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const F = this.pf;
    gl.useProgram(F.p);
    gl.uniformMatrix4fv(F.uVP, false, this.vp);
    gl.uniform1f(F.uTime, t);
    gl.uniform1f(F.uMid, this.opt.mode === 'field' ? 1 : 0);
    const pads = new Float32Array(16), padc = new Float32Array(16);
    let i = 0;
    this.cast.forEach((c) => {
      if (i >= 4) return;
      const col = TEAM[c.team] || TEAM.none;
      pads.set([c.x, c.z, c.pad ? 0.36 * c.h : 0, c.dead ? 0.4 : 1], i * 4);
      padc.set([col[0] * (c.dead ? 0.35 : 1), col[1] * (c.dead ? 0.35 : 1), col[2] * (c.dead ? 0.35 : 1), Math.max(c.active, c.glow)], i * 4);
      i++;
    });
    gl.uniform4fv(F.uPad, pads);
    gl.uniform4fv(F.uPadC, padc);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.floor);
    gl.enableVertexAttribArray(F.aP);
    gl.vertexAttribPointer(F.aP, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(F.aP);
    // 角色浮雕
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    const P = this.pc;
    gl.useProgram(P.p);
    gl.uniformMatrix4fv(P.uVP, false, this.vp);
    gl.uniform3fv(P.uEye, this.eye);
    gl.uniform1f(P.uTime, t);
    gl.uniform1f(P.uScan, 0.03); // 3D 渲染立绘自带明暗：扫描线压到很淡，只留一点全息感
    this.cast.forEach((c) => {
      if (!c.mesh || !c.src || c.hide3d) return;
      if (!c.gpu) this.upload(c);
      const g = c.gpu;
      const bob = Math.sin(t * 1.3 + c.phase) * 0.006 * c.h;
      const sh = c.shake ? Math.sin(t * 70) * 0.035 * c.shake * c.h : 0;
      const q = c.act && !c.dead ? pose(c.act, Math.min(1, (root.performance.now() - c.actAt) / (ACT[c.act] * 1000))) : null;
      const m = q
        ? M.trs(c.x + sh + q.dx * c.h * (c.x > 0 ? -1 : 1), bob + q.dy * c.h, c.z, this.yawOf(c, t), q.sx * c.h, q.sy * c.h, c.h) // 动作中：朝场地中央位移、横竖缩放
        : M.model(c.x + sh, c.dead ? -0.02 : bob, c.z, this.yawOf(c, t), c.dead ? -0.12 : 0, c.h);
      if (c.flip) for (let k = 0; k < 3; k++) m[k] = -m[k]; // 红方：侧身像水平镜像，面朝场内（没有背面剔除，镜像后照样画）
      gl.uniformMatrix4fv(P.uM, false, m);
      gl.uniform3fv(P.uRim, TEAM[c.team] || TEAM.none);
      gl.uniform1f(P.uDead, c.dead);
      gl.uniform1f(P.uFlash, c.flash);
      gl.uniform1f(P.uGlow, Math.max(c.glow, c.active * 0.35));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.uniform1i(P.uT, 0);
      const attr = (loc, b, n) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0);
      };
      attr(P.aP, g.pos, 3);
      attr(P.aN, g.nor, 3);
      attr(P.aU, g.uv, 2);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.idx);
      gl.drawElements(gl.TRIANGLES, g.n, gl.UNSIGNED_SHORT, 0);
    });
    [P.aP, P.aN, P.aU].forEach((loc) => loc >= 0 && gl.disableVertexAttribArray(loc));
    // 场景道具：机柜（不透明，参与遮挡）→ 墙、护盾、图标、粒子（加法混合）
    if (this.props && this.mesh) {
      this.drawServers(t);
      this.drawFx(t);
    }
  };
  /* ---------- 场景道具：状态、弹道与粒子（对战场地） ---------- */
  Stage.prototype.initProps = function () {
    const gl = this.gl;
    this.pb = compile(gl, VS_BOX, FS_BOX);
    this.px = compile(gl, VS_FX, FS_FX);
    this.pp = compile(gl, VS_PT, FS_PT);
    const buf = (data, target) => {
      const b = gl.createBuffer();
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return b;
    };
    const up = (m) => ({ n: m.idx.length, pos: buf(m.pos, gl.ARRAY_BUFFER), nor: buf(m.nor, gl.ARRAY_BUFFER), uv: buf(m.uv, gl.ARRAY_BUFFER), fid: m.fid ? buf(m.fid, gl.ARRAY_BUFFER) : null, idx: buf(m.idx, gl.ELEMENT_ARRAY_BUFFER) });
    this.mesh = { box: up(boxMesh()), wall: up(arcMesh(WALL_A[0], WALL_A[1], 64, [0, 0.5, 1, 1.3, 1.62])), ring: up(arcMesh(0, Math.PI * 2, 48, [0, 1])), dome: up(domeMesh()), quad: up(quadMesh()), decal: up(decalMesh()) };
    this.tex = { panel: texFrom(gl, panelCanvas(), false), a12: texFrom(gl, iconCanvas('lock'), true), a13: texFrom(gl, iconCanvas('worm'), true), a9: texFrom(gl, iconCanvas('flood'), true), glow: texFrom(gl, iconCanvas('glow'), true), wall: null };
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // 美术贴图：机柜正面板、防火墙能量墙。异步加载，到了再换上；加载失败就一直用程序画的版本
    const art = (src, done) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => {
        if (this.gl !== gl || gl.isContextLost()) return;
        try {
          done(im);
        } catch (e) {
          /* 贴图处理失败：保留程序画的版本 */
        }
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        this.dirty = true;
      };
      im.src = src;
    };
    art(uiSrc('server-front'), (im) => {
      const t = texFrom(gl, serverPanel(im), false);
      gl.deleteTexture(this.tex.panel);
      this.tex.panel = t;
    });
    art(uiSrc('firewall-wall'), (im) => {
      const t = texFrom(gl, im, true);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); // 1024×512，2 的幂，可以水平平铺
      this.tex.wall = t;
    });
    this.ptBuf = gl.createBuffer();
  };
  // 绑定网格的顶点属性，返回启用过的位置（画完要关掉，免得影响下一个程序）
  function bindMesh(gl, P, m) {
    const on = [];
    const attr = (name, b, n) => {
      const loc = P[name];
      if (loc === undefined || loc < 0 || !b) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 0, 0);
      on.push(loc);
    };
    attr('aP', m.pos, 3);
    attr('aN', m.nor, 3);
    attr('aU', m.uv, 2);
    attr('aF', m.fid, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx);
    return on;
  }

  // 场上局势（squad.js 每次渲染传入当前要显示的值，演出时可以先停在结算前）：
  // f = { me: { hp, max, down, status: ['a12', ...], wall: 0 无 / 1 本轮是最后一轮 / 2 下一轮还在 }, op: {...}, shields: { me0: 1, ... } }
  Stage.prototype.setField = function (f) {
    if (!this.props) return;
    const fr = (s) => (s && s.max ? Math.max(0, s.hp || 0) / s.max : 1);
    this.lean = Math.max(-1, Math.min(1, (fr(f && f.me) - fr(f && f.op)) * 2.5)); // 服务器血量领先 40% 就是满幅
    ['me', 'op'].forEach((side) => {
      const P = this.props[side];
      const s = (f && f[side]) || {};
      P.max = Math.max(1, s.max || 1);
      if (P.hp === null || s.snap) P.show = s.hp || 0;
      P.hp = s.hp || 0;
      const down = s.down ? 1 : 0;
      if (down && !P.down) {
        this.downFx(side);
        this.skyPulse = 1.5;
        this.skyPulseC = TEAM[side === 'me' ? 'op' : 'me'];
      }
      P.down = down;
      ['a12', 'a13', 'a9'].forEach((k) => (P.st[k] = (s.status || []).includes(k) ? 1 : 0));
      const on = s.wall ? 1 : 0;
      if (on && !P.wallOn) this.wallFx(side);
      P.wallOn = on;
      P.wallWarn = s.wall === 1 ? 1 : 0;
    });
    const want = (f && f.shields) || {};
    Object.keys(want).forEach((key) => {
      if (!want[key]) return;
      const z = this.props.shields.get(key);
      if (z) z.on = 1;
      else this.props.shields.set(key, { key, rise: 0, on: 1, hit: 0 });
    });
    this.props.shields.forEach((z, key) => {
      if (!want[key] && !z.tmp) z.on = 0;
    });
    this.dirty = true;
    this.syncCss();
  };
  Stage.prototype.srvPoint = function (side) {
    return [SRV[side][0], SRV_H * 0.55, SRV[side][1]];
  };
  // 来袭方向和防火墙弧的交点，以及它在弧上的位置（0–1，受击波纹从这里扩散）
  Stage.prototype.wallPoint = function (side, from) {
    const [x, z] = SRV[side];
    let dx = from[0] - x, dz = from[2] - z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    const th = Math.atan2(dz, side === 'me' ? dx : -dx);
    return { p: [x + dx * WALL_R, WALL_H * 0.5, z + dz * WALL_R], u: Math.max(0, Math.min(1, (th - WALL_A[0]) / (WALL_A[1] - WALL_A[0]))) };
  };
  Stage.prototype.spawn = function (p, v, col, size, life, o) {
    if (!this.parts || this.parts.length > 1800) return;
    o = o || {};
    this.parts.push({ p: p.slice(), v: v.slice(), c: col, s: size, life, max: life, drag: o.drag === undefined ? 1.6 : o.drag, grav: o.grav || 0, smoke: !!o.smoke, grow: o.grow || 0 });
  };
  Stage.prototype.burst = function (p, col, n, speed, size, o) {
    o = o || {};
    for (let i = 0; i < n; i++) {
      const th = Math.random() * Math.PI * 2, ph = Math.acos(rnd(-1, 1)), sp = speed * rnd(0.3, 1);
      this.spawn(p, [Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp * 0.8 + (o.up || 0), Math.sin(ph) * Math.sin(th) * sp], o.mix ? lerp3(col, o.mix, Math.random()) : col, size * rnd(0.6, 1.25), rnd(0.35, 0.85) * (o.life || 1), o);
    }
    this.dirty = true;
  };
  // 一圈向外扩散的光点（施法落地、端口扫描、蜜罐网）
  Stage.prototype.ring = function (p, col, n, speed) {
    if (!this.parts || REDUCED.matches) return;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      this.spawn(p, [Math.cos(a) * speed, rnd(0.05, 0.25), Math.sin(a) * speed * 0.7], lerp3(col, [1, 1, 1], Math.random() * 0.35), rnd(0.05, 0.08), rnd(0.55, 0.8), { drag: 1.8 });
    }
    this.dirty = true;
  };
  // 功能牌施放：使用者做施法 / 蓄力动作，按牌种放不同的光效；to 是目标角色（端口扫描、蜜罐诱捕）
  Stage.prototype.spell = function (key, kind, to) {
    const c = this.cast.get(key);
    if (!c || c.dead) return;
    this.act(key, kind === 'boost' ? 'power' : 'cast');
    if (!this.parts || REDUCED.matches) return;
    const col = SPELL_COL[kind] || SPELL_COL.intel;
    const t = to && this.cast.get(to);
    if (kind === 'boost') {
      for (let i = 0; i < 34; i++) this.spawn([c.x + rnd(-0.25, 0.25), rnd(0, c.h * 0.9), c.z + rnd(-0.2, 0.2)], [rnd(-0.1, 0.1), rnd(1, 2.2), rnd(-0.1, 0.1)], lerp3(col, [1, 1, 1], Math.random() * 0.5), rnd(0.04, 0.08), rnd(0.6, 1.1), { drag: 1, grav: 0.4 });
    } else this.burst([c.x, c.h * 0.62, c.z], col, 22, 1.1, 0.07, { mix: [1, 1, 1] });
    if (kind === 'scan' && t) {
      this.ring([t.x, 0.05, t.z], col, 44, 1.7);
      this.ring([t.x, t.h * 0.5, t.z], col, 28, 1.1);
    } else if (kind === 'trap' && t) this.ring([t.x, 0.05, t.z], col, 40, 1.2);
    else if (kind === 'intel') this.ring([c.x, c.h * 0.85, c.z], col, 30, 1.2);
    else if (kind === 'ir') this.pulse(c.team, 'cure');
    this.dirty = true;
  };
  Stage.prototype.wallFx = function (side) {
    if (!this.parts || REDUCED.matches) return;
    const [x, z] = SRV[side];
    for (let i = 0; i < 46; i++) {
      const a = rnd(WALL_A[0], WALL_A[1]);
      const px = x + Math.cos(a) * WALL_R * (side === 'me' ? 1 : -1), pz = z + Math.sin(a) * WALL_R;
      this.spawn([px, rnd(0, 0.15), pz], [rnd(-0.3, 0.3), rnd(1.2, 2.6), rnd(-0.3, 0.3)], lerp3([1, 0.85, 0.4], [1, 0.3, 0.06], Math.random()), rnd(0.05, 0.1), rnd(0.6, 1.1), { drag: 1.2, grav: -1.6 });
    }
  };
  Stage.prototype.downFx = function (side) {
    const P = this.props[side];
    P.hit = 1;
    if (!this.parts || REDUCED.matches) return;
    const c = this.srvPoint(side);
    this.burst(c, [1, 0.6, 0.25], 70, 3.2, 0.1, { grav: -4, mix: [1, 0.2, 0.15], life: 1.2 });
    this.burst([c[0], SRV_H, c[2]], [0.18, 0.18, 0.2], 18, 0.6, 0.45, { smoke: true, up: 0.7, grow: 0.9, life: 2.2, drag: 0.6 });
  };
  // 持续效果发作（红光一闪 + 碎屑）或被清除（青绿色光点上升）
  Stage.prototype.pulse = function (side, kind, k) {
    if (!this.props) return;
    const P = this.props[side];
    const c = this.srvPoint(side);
    if (kind === 'cure') {
      P.cure = 1;
      if (this.parts && !REDUCED.matches) for (let i = 0; i < 40; i++) this.spawn([c[0] + rnd(-0.5, 0.5), rnd(0, SRV_H), c[2] + rnd(-0.4, 0.4)], [rnd(-0.2, 0.2), rnd(0.6, 1.6), rnd(-0.2, 0.2)], [0.35, 1, 0.85], rnd(0.05, 0.1), rnd(0.7, 1.3), { drag: 0.8 });
    } else {
      P.hit = Math.max(P.hit, 0.75);
      if (this.parts && !REDUCED.matches) this.burst(c, ST_COL[k] || [1, 0.3, 0.3], 30, 2, 0.09, { grav: -2.5 });
    }
    this.dirty = true;
  };
  // 护盾闪一下：完全防御（亮）、部分缓解（暗一些）
  Stage.prototype.shieldPop = function (key, strength) {
    if (!this.props) return;
    let z = this.props.shields.get(key);
    if (!z) {
      z = { key, rise: 1, on: 0, hit: 0, tmp: true };
      this.props.shields.set(key, z);
    }
    z.hit = strength || 1;
    if (z.tmp) z.rise = 1;
    this.dirty = true;
  };

  // 一次攻击的弹道：攻击者 → 突破口（对口防御、护盾、断网在这里拦下）→ 防火墙（缓解）→ 服务器；打到最后一站时 resolve
  // o = { from, lane, side（被攻击的一方）, stop: 'lane' | 'wall' | 'server', lanefx: 'block' | 'part' | 'off' | '', col, power, lost }
  Stage.prototype.shot = function (o) {
    const move = ACT[o.move] ? o.move : 'atk';
    const launch = LAUNCH[move] || LAUNCH_MS;
    this.act(o.from, move);
    return new Promise((resolve) => {
      if (!this.gl || !this.props || REDUCED.matches) return setTimeout(resolve, 420);
      const a = this.cast.get(o.from), b = this.cast.get(o.lane);
      if (!a || !b) return setTimeout(resolve, 200);
      const chest = (c) => [c.x, c.h * 0.6, c.z];
      const P0 = chest(a), P1 = chest(b), S = this.srvPoint(o.side);
      const legs = [{ a: P0, b: P1, dur: move === 'sneak' ? 0.4 : 0.48, lift: move === 'sneak' ? 0.16 : move === 'cast' ? 0.95 : move === 'sweep' ? 0.32 : 0.55, end: o.stop === 'lane' ? 'lane' : 'pass' }];
      if (o.stop === 'wall') {
        const W = this.wallPoint(o.side, P1);
        legs.push({ a: P1, b: W.p, dur: 0.22, lift: 0.15, end: 'wall', u: W.u });
        if (o.lost > 0) legs.push({ a: W.p, b: S, dur: 0.18, lift: 0.05, end: 'srv', small: true }); // 缓解后仍有伤害：余波穿过墙打到服务器
      } else if (o.stop === 'server') legs.push({ a: P1, b: S, dur: 0.3, lift: 0.2, end: 'srv' });
      const s = { legs, i: 0, t: 0, o, col: o.col || [1, 1, 1], size: 0.13 + 0.045 * (o.power || 1), fin: false };
      s.done = () => {
        if (s.fin) return;
        s.fin = true;
        resolve();
      };
      // 页面切到后台时动画会停：最多等 2.6 秒（从出手算起），演出不会卡住
      setTimeout(() => {
        const k = this.shots.indexOf(s);
        if (k >= 0) this.shots.splice(k, 1);
        s.done();
      }, 2600 + launch);
      if (move === 'sneak' && this.parts) this.burst([a.x, a.h * 0.35, a.z], [0.42, 0.28, 0.66], 20, 0.8, 0.14, { smoke: true, grow: 0.7, life: 1.1, drag: 0.8 });
      if (move === 'cast' && this.parts) this.ring([a.x, 0.04, a.z], s.col, 30, 1.1);
      setTimeout(() => {
        if (s.fin || this.dead) return s.done();
        this.shots.push(s);
        this.dirty = true;
      }, launch);
    });
  };
  const bez = (a, b, lift, t) => {
    const m = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + lift, (a[2] + b[2]) / 2];
    const u = 1 - t;
    return [u * u * a[0] + 2 * u * t * m[0] + t * t * b[0], u * u * a[1] + 2 * u * t * m[1] + t * t * b[1], u * u * a[2] + 2 * u * t * m[2] + t * t * b[2]];
  };
  Stage.prototype.impact = function (s, leg) {
    const o = s.o;
    if (leg.end === 'pass' || leg.end === 'lane') {
      if (o.lanefx === 'block' || o.lanefx === 'part' || o.trap) this.act(o.lane, 'guard');
      else if (o.lanefx !== 'off') this.act(o.lane, o.lost >= 2 ? 'stagger' : 'hit');
      if (o.trap) this.ring([leg.b[0], 0.05, leg.b[2]], SPELL_COL.trap, 36, 1.3);
      if (o.lanefx === 'block') {
        this.shieldPop(o.lane, 1);
        this.burst(leg.b, TEAM[o.side], 34, 2.4, 0.08, { mix: [1, 1, 1] });
      } else if (o.lanefx === 'part') {
        this.shieldPop(o.lane, 0.55);
        this.burst(leg.b, TEAM[o.side], 14, 1.6, 0.07);
      } else if (o.lanefx === 'off') {
        this.burst(leg.b, [0.75, 0.75, 0.85], 26, 1.4, 0.07, { mix: [0.5, 0.35, 1] });
      } else if (leg.end === 'pass') this.burst(leg.b, s.col, 6, 0.8, 0.06);
    } else if (leg.end === 'wall') {
      const P = this.props[o.side];
      P.wallHit = 1;
      P.wallHitU = leg.u;
      this.burst(leg.b, [1, 0.6, 0.2], 36, 2.6, 0.08, { mix: [1, 0.9, 0.5], grav: -3 });
    } else if (leg.end === 'srv') {
      const P = this.props[o.side];
      const big = o.lost > 0 ? 0.6 + 0.25 * Math.min(4, o.lost) : 0.3;
      P.hit = Math.min(1, big);
      if (o.lost >= 3) {
        this.cheer(o.side, 'hit');
        this.skyPulse = Math.min(1.4, 0.5 + 0.2 * o.lost); // 天空闪一下进攻方的颜色
        this.skyPulseC = TEAM[o.side === 'me' ? 'op' : 'me'];
        if (this.el.animate) this.el.animate([{ translate: '0 0' }, { translate: '-5px 2px' }, { translate: '4px -2px' }, { translate: '-2px 1px' }, { translate: '0 0' }], { duration: 300 });
      } else if (o.lost === 2 && this.el.animate && !REDUCED.matches) this.el.animate([{ translate: '0 0' }, { translate: '-2px 1px' }, { translate: '2px -1px' }, { translate: '0 0' }], { duration: 220 });
      this.burst(leg.b, s.col, Math.round(26 * big + 10), 3 * big, 0.09, { mix: [1, 0.95, 0.8], grav: -3.5 });
      if (o.lost > 0) this.burst(leg.b, [1, 0.45, 0.2], Math.round(14 * big), 1.6, 0.11, { grav: -5, life: 1.2 });
    }
  };
  // 每帧推进：显示的血量、墙体升降、护盾、受击闪光、弹道、粒子和持续的环境特效；返回是否还在动
  Stage.prototype.stepProps = function (dt, t) {
    const pr = this.props;
    let busy = false;
    const toward = (cur, want, rate) => {
      if (Math.abs(want - cur) < 0.002) return want;
      busy = true;
      return cur + (want - cur) * Math.min(1, dt * rate);
    };
    const decay = (v, rate) => {
      if (v <= 0) return 0;
      busy = true;
      return Math.max(0, v - dt * rate);
    };
    const fx = !REDUCED.matches && this.gl;
    ['me', 'op'].forEach((side) => {
      const P = pr[side];
      P.show = toward(P.show, P.hp === null ? 0 : P.hp, 5);
      const wantWall = P.wallOn;
      if (P.wall !== wantWall) {
        busy = true;
        P.wall = wantWall ? Math.min(1, P.wall + dt * 1.5) : Math.max(0, P.wall - dt * 1.1);
      }
      P.lock = toward(P.lock, P.st.a12, 3);
      P.worm = toward(P.worm, P.st.a13, 3);
      P.flood = toward(P.flood, P.st.a9, 3);
      P.hit = decay(P.hit, 1.8);
      P.cure = decay(P.cure, 0.9);
      P.wallHit = decay(P.wallHit, 1.4);
      if (!fx) return;
      const [x, z] = SRV[side];
      const dir = side === 'me' ? 1 : -1;
      const frac = P.show / P.max;
      // 血量过半：机柜冒火花；三成以下或宕机：冒烟
      if (!P.down && frac < 0.5 && Math.random() < dt * (0.5 - frac) * 14) this.spawn([x + rnd(-0.4, 0.4), rnd(0.4, SRV_H), z + rnd(0, 0.4)], [rnd(-0.6, 0.6) + dir * 0.5, rnd(0.8, 2.2), rnd(-0.2, 0.6)], [1, 0.85, 0.45], rnd(0.04, 0.07), rnd(0.3, 0.6), { grav: -5, drag: 0.6 });
      if ((frac < 0.3 || P.down) && Math.random() < dt * 7) this.spawn([x + rnd(-0.3, 0.3), SRV_H + 0.02, z + rnd(-0.2, 0.2)], [rnd(-0.1, 0.1) + dir * 0.08, rnd(0.35, 0.6), rnd(-0.05, 0.05)], P.down ? [0.12, 0.1, 0.1] : [0.22, 0.22, 0.25], rnd(0.25, 0.4), rnd(1.6, 2.4), { smoke: true, grow: 0.7, drag: 0.4 });
      // 流量冲击：对面方向源源不断的流量打在服务器上
      if (P.flood > 0.05 && Math.random() < dt * 34 * P.flood) {
        const sp = [x + dir * rnd(1.8, 2.6), rnd(0.3, 1.4), z + rnd(-0.8, 0.9)];
        const to = [x + rnd(-0.2, 0.2), rnd(0.3, SRV_H), z + rnd(-0.2, 0.3)];
        const v = [(to[0] - sp[0]) * 2.2, (to[1] - sp[1]) * 2.2, (to[2] - sp[2]) * 2.2];
        this.spawn(sp, v, ST_COL.a9, rnd(0.04, 0.07), 0.45, { drag: 0 });
      }
      // 后门潜伏：紫色光点沿机柜爬升
      if (P.worm > 0.05 && Math.random() < dt * 10 * P.worm) this.spawn([x + rnd(-0.45, 0.45), rnd(0, 0.3), z + 0.38], [0, rnd(0.5, 1.1), 0], ST_COL.a13, rnd(0.05, 0.08), rnd(1.1, 1.6), { drag: 0 });
      // 防火墙：火焰顶上飘起的火星
      if (P.wall > 0.6 && Math.random() < dt * 16) {
        const a = rnd(WALL_A[0], WALL_A[1]);
        this.spawn([x + Math.cos(a) * WALL_R * dir, WALL_H * rnd(1, 1.35), z + Math.sin(a) * WALL_R], [rnd(-0.15, 0.15), rnd(0.5, 1.1), rnd(-0.15, 0.15)], lerp3([1, 0.8, 0.35], [1, 0.35, 0.08], Math.random()), rnd(0.035, 0.06), rnd(0.6, 1.1), { drag: 0.5 });
      }
    });
    pr.shields.forEach((zz, key) => {
      zz.rise = zz.on ? Math.min(1, zz.rise + dt * 2.2) : Math.max(0, zz.rise - dt * (zz.tmp ? 1.6 : 1.2));
      zz.hit = decay(zz.hit, 1.6);
      if (zz.on && zz.rise < 1) busy = true;
      if (!zz.on) busy = true;
      if (!zz.on && zz.rise <= 0 && zz.hit <= 0) pr.shields.delete(key);
    });
    // 弹道
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      const leg = s.legs[s.i];
      s.t += dt / leg.dur;
      const p = bez(leg.a, leg.b, leg.lift, Math.min(1, s.t));
      s.p = p;
      for (let k = 0; k < 3; k++) this.spawn(add3(p, [rnd(-0.03, 0.03), rnd(-0.03, 0.03), rnd(-0.03, 0.03)]), [rnd(-0.2, 0.2), rnd(-0.1, 0.25), rnd(-0.2, 0.2)], s.col, s.size * (leg.small ? 0.45 : 0.7) * rnd(0.6, 1), rnd(0.22, 0.4), { drag: 2.5 });
      busy = true;
      if (s.t >= 1) {
        this.impact(s, leg);
        s.i++;
        s.t = 0;
        if (s.i >= s.legs.length) {
          this.shots.splice(i, 1);
          s.done();
        }
      }
    }
    // 粒子
    const ps = this.parts;
    for (let i = ps.length - 1; i >= 0; i--) {
      const q = ps[i];
      q.life -= dt;
      if (q.life <= 0) {
        ps.splice(i, 1);
        continue;
      }
      const d = Math.max(0, 1 - q.drag * dt);
      q.v[0] *= d;
      q.v[1] = q.v[1] * d + q.grav * dt;
      q.v[2] *= d;
      q.p[0] += q.v[0] * dt;
      q.p[1] = Math.max(0.01, q.p[1] + q.v[1] * dt);
      q.p[2] += q.v[2] * dt;
      if (q.grow) q.s += q.grow * dt * 0.3;
    }
    if (ps.length) busy = true;
    return busy;
  };
  Stage.prototype.drawServers = function (t) {
    const gl = this.gl, B = this.pb, m = this.mesh.box;
    gl.useProgram(B.p);
    gl.uniformMatrix4fv(B.uVP, false, this.vp);
    gl.uniform3fv(B.uEye, this.eye);
    gl.uniform1f(B.uTime, t);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.panel);
    gl.uniform1i(B.uT, 0);
    const on = bindMesh(gl, B, m);
    ['me', 'op'].forEach((side) => {
      const P = this.props[side];
      const [x, z] = SRV[side];
      const sh = P.hit ? Math.sin(t * 90) * 0.025 * P.hit : 0;
      gl.uniformMatrix4fv(B.uM, false, M.trs(x + sh, 0, z, SRV_YAW[side] + (P.down ? (side === 'me' ? -0.08 : 0.08) : 0), SRV_W, SRV_H, SRV_D));
      gl.uniform3fv(B.uRim, TEAM[side]);
      gl.uniform1f(B.uHP, P.show / P.max);
      gl.uniform1f(B.uDown, P.down);
      gl.uniform1f(B.uLock, P.lock);
      gl.uniform1f(B.uWorm, P.worm);
      gl.uniform1f(B.uHit, P.hit);
      gl.uniform1f(B.uCure, P.cure);
      gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
    });
    on.forEach((loc) => gl.disableVertexAttribArray(loc));
  };
  Stage.prototype.drawFx = function (t) {
    const gl = this.gl, X = this.px;
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    // 烟：普通混合（预乘透明度）
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawParticles(true);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(X.p);
    gl.uniformMatrix4fv(X.uVP, false, this.vp);
    gl.uniform3fv(X.uEye, this.eye);
    gl.uniform1f(X.uTime, t);
    gl.uniform1i(X.uT, 0);
    const draw = (mesh, mat, mode, col, alpha, u) => {
      const on = bindMesh(gl, X, mesh);
      gl.uniformMatrix4fv(X.uM, false, mat);
      gl.uniform1f(X.uMode, mode);
      gl.uniform3fv(X.uCol, col);
      gl.uniform1f(X.uAlpha, alpha);
      u = u || {};
      gl.uniform1f(X.uRise, u.rise === undefined ? 1 : u.rise);
      gl.uniform1f(X.uHit, u.hit || 0);
      gl.uniform1f(X.uHitU, u.hitU || 0);
      gl.uniform1f(X.uLen, u.len || 1);
      gl.uniform1f(X.uWarn, u.warn || 0);
      gl.uniform1f(X.uTexOn, u.texOn ? 1 : 0);
      if (u.tex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, u.tex);
      }
      gl.drawElements(gl.TRIANGLES, mesh.n, gl.UNSIGNED_SHORT, 0);
      on.forEach((loc) => gl.disableVertexAttribArray(loc));
    };
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    ['me', 'op'].forEach((side) => {
      const P = this.props[side];
      const [x, z] = SRV[side];
      const dir = side === 'me' ? 1 : -1;
      draw(this.mesh.decal, M.trs(x, 0.004, z, 0, 2.4, 1, 2.4), 4, P.down ? [0.5, 0.08, 0.08] : TEAM[side], 0.5);
      if (P.wall > 0.001) draw(this.mesh.wall, M.trs(x, 0, z, 0, WALL_R * dir, WALL_H, WALL_R), 1, TEAM[side], 1, { rise: ease(P.wall), hit: P.wallHit, hitU: P.wallHitU, len: WALL_LEN, warn: P.wallWarn, tex: this.tex.wall, texOn: !!this.tex.wall });
      if (P.lock > 0.01) {
        draw(this.mesh.ring, M.trs(x, SRV_H * 0.38, z, t * 0.9, 0.74, 0.085, 0.74), 3, ST_COL.a12, P.lock, { len: 4.6 });
        draw(this.mesh.ring, M.trs(x, SRV_H * 0.72, z, -t * 0.7, 0.7, 0.085, 0.7), 3, ST_COL.a12, P.lock, { len: 4.4 });
      }
      // 持续效果图标：浮在机柜上方
      const keys = ['a12', 'a13', 'a9'].filter((k) => P[{ a12: 'lock', a13: 'worm', a9: 'flood' }[k]] > 0.02);
      keys.forEach((k, i) => {
        const a = P[{ a12: 'lock', a13: 'worm', a9: 'flood' }[k]];
        const ox = (i - (keys.length - 1) / 2) * 0.5;
        const bob = Math.sin(t * 2.2 + i) * 0.05;
        draw(this.mesh.quad, M.trs(x + ox, SRV_H + 0.22 + bob, z + 0.2, 0, 0.42, 0.42, 1), 0, ST_COL[k], a * (0.8 + 0.2 * Math.sin(t * 4 + i)), { tex: this.tex[k] });
      });
      // 宕机或血量很低：机柜顶上的警示灯闪红
      if (P.down || P.show / P.max < 0.3) draw(this.mesh.quad, M.trs(x, SRV_H - 0.1, z, 0, 0.6, 0.6, 1), 0, [1, 0.15, 0.15], blink(t) * 0.9, { tex: this.tex.glow });
    });
    this.props.shields.forEach((zz) => {
      const c = this.cast.get(zz.key);
      if (!c || zz.rise <= 0.001) return;
      const r = 0.36 * c.h;
      draw(this.mesh.dome, M.trs(c.x, 0, c.z, 0, r, 1.12 * c.h, r * 0.85), 2, TEAM[c.team] || TEAM.none, zz.tmp ? Math.min(1, zz.hit * 1.3) : 0.62 + 0.4 * zz.hit, { rise: zz.rise, hit: zz.hit });
    });
    this.drawParticles(false);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };
  const blink = (t) => (Math.sin(t * 9) > 0 ? 1 : 0);
  Stage.prototype.drawParticles = function (smoke) {
    const gl = this.gl, Q = this.pp;
    const list = this.parts.filter((q) => q.smoke === smoke);
    const heads = smoke ? [] : this.shots.filter((s) => s.p);
    const n = list.length + heads.length * 2;
    if (!n) return;
    const d = new Float32Array(n * 8);
    let o = 0;
    const put = (p, c, a, s) => {
      d[o++] = p[0];
      d[o++] = p[1];
      d[o++] = p[2];
      d[o++] = c[0];
      d[o++] = c[1];
      d[o++] = c[2];
      d[o++] = a;
      d[o++] = s;
    };
    list.forEach((q) => {
      const k = q.life / q.max;
      put(q.p, q.c, (smoke ? 0.55 : 1) * Math.min(1, k * 1.6) * Math.min(1, (1 - k) * 8 + 0.2), q.s);
    });
    heads.forEach((s) => {
      put(s.p, s.col, 1, s.size * 2.4);
      put(s.p, [1, 1, 1], 1, s.size * 1.1);
    });
    gl.useProgram(Q.p);
    gl.uniformMatrix4fv(Q.uVP, false, this.vp);
    gl.uniform1f(Q.uScale, this.canvas.height / (2 * this.tanV));
    gl.uniform1f(Q.uSmoke, smoke ? 1 : 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ptBuf);
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW);
    const on = [];
    [['aP', 3, 0], ['aC', 4, 12], ['aS', 1, 28]].forEach(([name, size, off]) => {
      const loc = Q[name];
      if (loc === undefined || loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 32, off);
      on.push(loc);
    });
    gl.drawArrays(gl.POINTS, 0, n);
    on.forEach((loc) => gl.disableVertexAttribArray(loc));
  };

  Stage.prototype.destroy = function () {
    this.dead = true;
    ALL.delete(this);
    root.cancelAnimationFrame(this.raf);
    if (this.ro) this.ro.disconnect();
    if (this.onWin) root.removeEventListener('resize', this.onWin);
    const ext = this.gl && this.gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    this.el.remove();
  };
  Stage.prototype.mode = function () {
    return this.gl ? 'webgl' : 'css';
  };

  root.Stage3D = { Stage, onStage, pose, ACT, preload: (ids) => ids.forEach((id) => artOn() && loadImage(id).catch(() => {})), srcOf, artOn, sceneFor, SCENES };
})(window);
