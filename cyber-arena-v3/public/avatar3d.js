/* 3D 角色层：在 2.5D 舞台上叠一层透明的 three.js 画布，把角色换成按原画生成的 3D 模型。
   - 模型由腾讯混元 3D 按每名角色的原画（正面立绘 + 3/4 侧面立绘）生成，保持原画姿势，没有骨骼。
   - 动作：沿用舞台立牌的位移曲线（前冲、后退、起落），再在顶点着色器里让上半身以腰为支点前屈、后仰、扭转、侧弯，
     冲刺时头发和裙摆往后拖、身后留下几道发光残影；出招时角色身前扫过一道斩击光弧，隐蔽渗透时身形转暗、只留紫色轮廓。
   - 模型属于 AI 生成内容：选角画面的提示语和对战场地底部都标明「AI 生成」（混元 3D 服务协议要求公开传播时显著标明）。
   - 浏览器支持 WebGL2、不是本地文件打开、舞台本身是 WebGL 时才加载（index.html、screen.html 里先检查）。
   - 模型加载好之前、加载失败、超时或帧率太低时，原来的 2.5D 立牌照常显示；名牌、点击区域、弹道和光效仍由舞台负责。
   - 来源、处理方式和校验值见 assets/3d/SOURCES.md；three.js 为 MIT 许可，全文在 vendor/three/LICENSE。 */
import * as THREE from 'three';
import { GLTFLoader } from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from './vendor/three/examples/jsm/environments/RoomEnvironment.js';

const ST = window.Stage3D;
const REDUCED = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const BASE = 'assets/3d/models/';
const LOAD_TIMEOUT = 25000; // 25 秒还没加载好就放弃（同时中断下载，不再占用对战的带宽），继续用立牌
const FADE = 0.35; // 模型淡入用时（秒）；淡入过半时舞台停画立牌
const FACE = 0.3; // 对战时在舞台给的朝向之外，再朝场地中央多转这么多（弧度），两队面对面
const HIP = 0.48; // 腰的高度（占身高的比例）：上半身的前屈、扭转以这里为支点，越往上转得越多
const DRAG_T = 0.04; // 拖尾：头发、裙摆往身体运动的反方向偏移「这么多秒的位移」
const TEAM_RIM = { me: 0x3fa2ff, op: 0xff4d63, none: 0x8cc8ff };
const SLASH_COL = { me: 0x7cc6ff, op: 0xff7c8a, none: 0xbfe3ff, sneak: 0xb48cff };
const TIP_3D = '拖动可整圈转身 · 3D 模型由 AI 生成';
const BADGE_3D = '3D 角色 · AI 生成';

// 有 3D 模型的角色：角色 id → 模型文件（assets/3d/models/<id>.glb）
const MODELS = {
  sun: { url: BASE + 'sun.glb' },
  fox: { url: BASE + 'fox.glb' },
  dragon: { url: BASE + 'dragon.glb' },
  star: { url: BASE + 'star.glb' },
  moon: { url: BASE + 'moon.glb' },
  fan: { url: BASE + 'fan.glb' },
  tide: { url: BASE + 'tide.glb' },
  crown: { url: BASE + 'crown.glb' },
};

/* ---------- 加载：每个模型文件只下载一次；每名角色单独解析一份（材质参数互不影响） ---------- */
const loader = new GLTFLoader();
const bufs = new Map();
function fetchBuf(url) {
  if (!bufs.has(url)) {
    const ac = window.AbortController ? new AbortController() : null;
    const timer = setTimeout(() => ac && ac.abort(), LOAD_TIMEOUT); // 超时就中断下载
    const p = fetch(url, ac ? { signal: ac.signal } : undefined)
      .then((r) => {
        if (!r.ok) throw new Error(url + ' ' + r.status);
        return r.arrayBuffer();
      })
      .finally(() => clearTimeout(timer));
    p.catch(() => bufs.delete(url)); // 下载失败不缓存，下次出场再试
    bufs.set(url, p);
  }
  return bufs.get(url);
}
const parse = (buf) => new Promise((resolve, reject) => loader.parse(buf.slice(0), '', resolve, reject));
function disposeTree(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
      for (const k of Object.keys(m)) {
        const v = m[k];
        if (v && v.isTexture) {
          if (v.source && v.source.data && v.source.data.close) v.source.data.close(); // ImageBitmap
          v.dispose();
        }
      }
      m.dispose();
    });
  });
}

/* ---------- 材质 ----------
   顶点：上半身按高度加权旋转（腰部不动、头顶转满），法线跟着转，光照不会错；头发和裙摆加拖尾偏移。
   片元：队色菲涅尔轮廓光、受击泛红、隐身转暗、阵亡变灰（和舞台立牌的着色一致）。 */
const BODY_GLSL = `uniform vec4 uBody;
uniform vec4 uPiv;
uniform vec3 uDrag;
float cyW(vec3 p) {
  float h = clamp((p.y - uPiv.x) / max(uPiv.y - uPiv.x, 1e-4), 0.0, 1.0);
  return h * h * (3.0 - 2.0 * h);
}
mat3 cyRot(float w) {
  float a = uBody.y * w, b = uBody.x * w, c = uBody.z * w;
  float ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b), cc = cos(c), sc = sin(c);
  return mat3(cc, sc, 0.0, -sc, cc, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, cb, sb, 0.0, -sb, cb) * mat3(ca, 0.0, -sa, 0.0, 1.0, 0.0, sa, 0.0, ca);
}
vec3 cyBody(vec3 p, mat3 r) {
  vec3 piv = vec3(0.0, uPiv.x, 0.0);
  float w = cyW(p);
  float lo = clamp((uPiv.x - p.y) / max(uPiv.x - uPiv.z, 1e-4), 0.0, 1.0);
  float rad = clamp(length(p.xz) / max(uPiv.w, 1e-4), 0.0, 1.0);
  return r * (p - piv) + piv + uDrag * max(w * w, lo * rad);
}
`;
function prepMaterial(mat) {
  if (!mat.isMeshStandardMaterial) return null;
  const u = {
    uRim: { value: new THREE.Color(TEAM_RIM.none) },
    uRimK: { value: 0.15 },
    uFlash: { value: 0 },
    uDead: { value: 0 },
    uCloak: { value: 0 },
    uBody: { value: new THREE.Vector4() }, // 前屈（正）/后仰、扭转、侧弯（弧度）
    uPiv: { value: new THREE.Vector4(0, 1, -1, 1) }, // 腰高、头顶、脚底、最大半径（模型自身坐标）
    uDrag: { value: new THREE.Vector3() }, // 拖尾偏移（模型自身坐标）
  };
  mat.userData.rim = u;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader =
      BODY_GLSL +
      sh.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          mat3 cyR = cyRot(cyW(position));
          objectNormal = cyR * objectNormal;
          #ifdef USE_TANGENT
          objectTangent = cyR * objectTangent;
          #endif`
        )
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n          transformed = cyBody(transformed, cyR);');
    sh.fragmentShader =
      'uniform vec3 uRim;\nuniform float uRimK;\nuniform float uFlash;\nuniform float uDead;\nuniform float uCloak;\n' +
      sh.fragmentShader
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float rimF = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);
          totalEmissiveRadiance += uRim * rimF * uRimK + vec3(0.9, 0.12, 0.16) * uFlash * (0.35 + 0.65 * rimF);`
        )
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.08, 0.05, 0.16) + vec3(0.55, 0.38, 1.0) * rimF * 1.4, uCloak * 0.8);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(dot(gl_FragColor.rgb, vec3(0.3, 0.59, 0.11))) * vec3(0.5, 0.58, 0.68) * 0.55, uDead);`
        );
  };
  mat.customProgramCacheKey = () => 'cyber-body-r2';
  mat.needsUpdate = true;
  return u;
}

/* ---------- 斩击光弧：出招时在角色身前扫过的一道弧光（本队颜色，隐蔽渗透为紫色） ---------- */
let ARC = null;
function arcGeo() {
  if (ARC) return ARC;
  const N = 32, SPAN = 2.4, pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N, a = -SPAN / 2 + SPAN * u, w = Math.sin(u * Math.PI); // 两头细、中间宽
    const r0 = 1 - 0.34 * w, r1 = 1 + 0.05 * w;
    pos.push(Math.sin(a) * r0, 0, Math.cos(a) * r0, Math.sin(a) * r1, 0, Math.cos(a) * r1);
    uv.push(u, 0, u, 1);
    if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  ARC = new THREE.BufferGeometry();
  ARC.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  ARC.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  ARC.setIndex(idx);
  return ARC;
}
const ARC_VS = `varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const ARC_FS = `uniform vec3 uCol;
uniform float uProg;
uniform float uAlpha;
varying vec2 vUv;
void main() {
  float a = smoothstep(uProg - 0.6, uProg, vUv.x) * (1.0 - smoothstep(uProg, uProg + 0.05, vUv.x));
  float e = vUv.y * vUv.y;
  gl_FragColor = vec4(mix(uCol, vec3(1.0), 0.7 * a * e), a * (0.45 + 0.55 * e) * uAlpha);
  #include <colorspace_fragment>
}`;
// 残影：冲刺时按当时的身体姿态（含前屈、扭转）复制一个只有轮廓发光的半透明身影，很快淡出
const GHOST_VS = BODY_GLSL + `varying vec3 vN;
varying vec3 vV;
void main() {
  mat3 r = cyRot(cyW(position));
  vN = normalize(normalMatrix * (r * normal));
  vec4 mv = modelViewMatrix * vec4(cyBody(position, r), 1.0);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const GHOST_FS = `uniform vec3 uCol;
uniform float uAlpha;
varying vec3 vN;
varying vec3 vV;
void main() {
  float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
  gl_FragColor = vec4(uCol, (0.12 + 0.88 * rim) * uAlpha);
  #include <colorspace_fragment>
}`;

/* ---------- 3D 动作曲线 ----------
   每个通道是一串关键帧 [进度, 数值, 'o'（这一段快出慢收）]，进度走完都回到 0（转圈正好一整圈）。
   bend 上半身前屈为正、后仰为负；twist 上半身扭转；side 上半身侧弯；pitch 整个人以脚底为支点前倾；spin 整个人转身；
   cloak 隐身转暗；glow 轮廓光增强。slash：进度到 at 时放出斩击光弧（tilt 倾斜、mirror 反手、y 高度、span 弧长比例）；
   ghost：在这些进度区间里每隔一小会儿留下一道残影。
   舞台的弹道出手时刻：正面突破 0.24、隐蔽渗透 0.34、横向移动 0.21、施法 0.42（见 stage3d.js 的 LAUNCH）。 */
const MOVES = {
  // 正面突破：拧身后撤蓄力，前扑挥斩，定格，收回
  atk: {
    bend: [[0, 0], [0.24, -0.28], [0.42, 0.55, 'o'], [0.6, 0.48], [1, 0]],
    twist: [[0, 0], [0.24, -0.45], [0.42, 0.32, 'o'], [0.6, 0.26], [1, 0]],
    pitch: [[0, 0], [0.24, -0.05], [0.42, 0.08, 'o'], [0.6, 0.06], [1, 0]],
    slash: [{ at: 0.27, tilt: 0.5 }],
    ghost: [[0.26, 0.44]],
  },
  // 隐蔽渗透：伏低身形、转暗，贴地潜入，到位后起身突刺
  sneak: {
    bend: [[0, 0], [0.28, 0.5], [0.46, 0.58, 'o'], [0.52, 0.18, 'o'], [0.62, 0.22], [1, 0]],
    twist: [[0, 0], [0.46, 0], [0.52, 0.3, 'o'], [0.62, 0.24], [1, 0]],
    cloak: [[0, 0], [0.12, 1], [0.48, 1], [0.66, 0], [1, 0]],
    slash: [{ at: 0.46, tilt: 0.08, y: 0.42, span: 0.55 }],
    ghost: [[0.3, 0.47]],
  },
  // 横向移动：先拧身，左右各扭身横斩一记（两路各打一下）
  sweep: {
    twist: [[0, 0], [0.18, -0.5], [0.3, 0.55, 'o'], [0.42, 0.48], [0.54, -0.55, 'o'], [0.66, -0.48], [1, 0]],
    bend: [[0, 0], [0.18, 0.08], [0.3, 0.3, 'o'], [0.42, 0.2], [0.54, 0.3, 'o'], [0.66, 0.22], [1, 0]],
    spin: [[0, 0], [0.18, -0.15], [0.3, 0.35, 'o'], [0.42, 0.3], [0.54, -0.35, 'o'], [0.66, -0.3], [1, 0]],
    slash: [{ at: 0.2, tilt: 0.25 }, { at: 0.44, tilt: -0.25, mirror: true }],
    ghost: [[0.2, 0.32], [0.44, 0.56]],
  },
  // 施法（高稀有度攻击、功能牌）：升起时后仰蓄能、轮廓光变亮，再向前推出
  cast: {
    bend: [[0, 0], [0.38, -0.28], [0.5, 0.3, 'o'], [0.68, 0.24], [1, 0]],
    twist: [[0, 0], [0.38, -0.12], [0.5, 0.12, 'o'], [0.68, 0.1], [1, 0]],
    glow: [[0, 0], [0.3, 1], [0.5, 1.2], [0.72, 0], [1, 0]],
  },
  // 蓄力强化（权限提升）：弯腰蓄力，再挺身后仰
  power: {
    bend: [[0, 0], [0.3, 0.3], [0.55, -0.3, 'o'], [0.72, -0.24], [1, 0]],
    glow: [[0, 0], [0.3, 0.5], [0.55, 1.2], [0.85, 0], [1, 0]],
  },
  // 被突破：上半身被打得后仰、扭开（方向每次随机）
  hit: {
    bend: [[0, 0], [0.18, -0.34, 'o'], [1, 0]],
    twist: [[0, 0], [0.18, 0.2, 'o'], [1, 0]],
    pitch: [[0, 0], [0.18, -0.05, 'o'], [1, 0]],
    flip: true,
  },
  // 重击：仰得更狠，晃两下才站稳
  stagger: {
    bend: [[0, 0], [0.2, -0.5, 'o'], [0.45, -0.3], [1, 0]],
    twist: [[0, 0], [0.2, 0.32, 'o'], [1, 0]],
    pitch: [[0, 0], [0.2, -0.09, 'o'], [1, 0]],
    flip: true,
    wobble: true,
  },
  // 挡下：弓身护住，轮廓光一亮
  guard: {
    bend: [[0, 0], [0.25, 0.2, 'o'], [0.6, 0.16], [1, 0]],
    twist: [[0, 0], [0.25, -0.14, 'o'], [1, 0]],
    glow: [[0, 0], [0.25, 0.6], [1, 0]],
  },
  // 落败：低头、侧身垂下，停一会儿再站直
  lose: {
    bend: [[0, 0], [0.35, 0.45], [0.8, 0.45], [1, 0]],
    side: [[0, 0], [0.35, 0.08], [0.8, 0.08], [1, 0]],
    pitch: [[0, 0], [0.35, -0.04], [0.8, -0.04], [1, 0]],
  },
  // 获胜：跳两下、原地转一圈，跳到最高时挺胸后仰
  win: { spin: [[0, 0], [1, Math.PI * 2]], hop: true },
};
const smooth = (x) => x * x * (3 - 2 * x);
const easeO = (x) => 1 - (1 - x) * (1 - x) * (1 - x);
function kf(p, keys) {
  if (p <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const k = keys[i];
    if (p > k[0]) continue;
    const a = keys[i - 1];
    const x = (p - a[0]) / (k[0] - a[0] || 1);
    return a[1] + (k[1] - a[1]) * (k[2] === 'o' ? easeO(x) : smooth(x));
  }
  return keys[keys.length - 1][1];
}
const CHANNELS = ['bend', 'twist', 'side', 'pitch', 'spin', 'cloak', 'glow'];
function body3d(c, p, t, mv, calm) {
  const o = { pitch: 0, roll: 0, spin: 0, bend: 0, twist: 0, side: 0, cloak: 0, glow: 0 };
  if (c.dead) {
    o.bend = 0.3; // 服务器宕机：垂头
    o.pitch = -0.03;
    return o;
  }
  if (calm) return o;
  o.bend = 0.014 * Math.sin(t * 1.9 + (c.phase || 0)); // 呼吸：胸口微微起伏
  o.side = 0.01 * Math.sin(t * 0.8 + (c.phase || 0) * 1.7);
  if (!mv) return o;
  for (const k of CHANNELS) if (mv[k]) o[k] += kf(p, mv[k]);
  if (mv.flip && Math.floor(c.actAt) % 2) o.twist = -o.twist;
  if (mv.wobble) o.side += 0.12 * Math.sin(p * Math.PI * 4) * (1 - p);
  if (mv.hop) o.bend -= 0.22 * Math.abs(Math.sin(p * Math.PI * 2));
  return o;
}

/* ---------- 一名 3D 角色 ---------- */
class Actor {
  constructor(layer, c) {
    this.layer = layer;
    this.key = c.key;
    this.cid = c.cid;
    this.group = new THREE.Group(); // 站位、朝向、缩放
    this.lean = new THREE.Group(); // 倾斜：模型脚底在原点，倾斜以脚底为支点
    this.group.add(this.lean);
    this.ready = false;
    this.failed = false;
    this.fade = 0;
    this.fx = []; // 斩击光弧
    this.ghosts = []; // 残影
    this.vel = new THREE.Vector3();
    this.drag = new THREE.Vector3();
    this.inv = new THREE.Matrix4();
    this.invN = new THREE.Matrix3();
    this.load().catch(() => this.fail());
  }
  // 脚底对齐地面、水平居中，高度按舞台给的身高缩放
  async load() {
    const timer = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT));
    const buf = await Promise.race([fetchBuf(MODELS[this.cid].url), timer]);
    const gltf = await parse(buf);
    if (this.dead) return disposeTree(gltf.scene);
    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    model.position.set(-center.x, -box.min.y, -center.z);
    this.height = Math.max(0.01, box.max.y - box.min.y);
    this.mats = [];
    model.traverse((o) => {
      if (!o.isMesh) return;
      // 形变支点按网格自身坐标算：腰高、头顶、脚底、水平方向的最大半径
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      const piv = new THREE.Vector4(bb.min.y + HIP * (bb.max.y - bb.min.y), bb.max.y, bb.min.y, Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x), Math.abs(bb.min.z), Math.abs(bb.max.z), 1e-3));
      o.frustumCulled = false; // 顶点会被形变挪动，不按静止时的包围盒裁掉
      if (!this.mesh) this.mesh = o;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
        const u = prepMaterial(m);
        if (!u) return;
        u.uPiv.value.copy(piv);
        m.transparent = true; // 淡入期间半透明，淡入完再改回不透明
        m.opacity = 0;
        this.mats.push(m);
      });
    });
    this.lean.add(model);
    this.model = model;
    this.ready = true;
    this.layer.onReady(this);
  }
  update(c, stage, dt, now, t) {
    if (!this.ready) return;
    // 淡入：过半时舞台停画这名角色的立牌，像全息影像显形
    if (this.fade < 1) {
      this.fade = REDUCED.matches ? 1 : Math.min(1, this.fade + dt / FADE);
      if (this.fade >= 0.5 && !c.hide3d) {
        c.hide3d = true;
        stage.dirty = true;
      }
      for (const m of this.mats) {
        m.opacity = this.fade;
        if (this.fade >= 1) {
          m.transparent = false;
          m.needsUpdate = true;
        }
      }
    }
    const live = c.act && !c.dead && ST.ACT && ST.ACT[c.act];
    const p = live ? Math.min(1, (now - c.actAt) / (ST.ACT[c.act] * 1000)) : 1;
    const q = live && ST.pose ? ST.pose(c.act, p) : null;
    const calm = REDUCED.matches;
    const mv = live ? MOVES[c.act] : null;
    const b = body3d(c, p, t, mv, calm);
    const s = c.h / this.height;
    const sh = c.shake ? Math.sin(t * 70) * 0.035 * c.shake * c.h : 0;
    const bob = calm ? 0 : Math.sin(t * 1.3 + (c.phase || 0)) * 0.006 * c.h;
    const breath = calm ? 0 : Math.sin(t * 1.9 + (c.phase || 0)) * 0.005; // 呼吸：身形微微起伏
    const dir = c.x > 0 ? -1 : 1; // 朝场地中央
    const field = stage.opt.mode === 'field';
    const bx = c.x + (q ? q.dx * c.h * dir : 0);
    this.group.position.set(bx + sh, q ? q.dy * c.h : c.dead ? -0.02 : bob, c.z);
    this.group.rotation.set(0, stage.yawOf(c, t) + (field ? FACE * dir : 0) + b.spin, 0);
    // 立牌的横竖伸缩放在写实模型上减半，免得像橡皮人
    const sx = q ? 1 + (q.sx - 1) * 0.5 : 1;
    const sy = q ? 1 + (q.sy - 1) * 0.5 : 1 + breath;
    this.group.scale.set(s * sx, s * sy, s * sx);
    this.lean.rotation.set(b.pitch, 0, b.roll);
    // 拖尾：按身体的平滑速度（不算受击抖动）往反方向偏移，换算到网格自身坐标
    if (this.prevX !== undefined && dt > 0) {
      const k = 1 - Math.exp(-dt * 14);
      this.vel.x += ((bx - this.prevX) / dt - this.vel.x) * k;
      this.vel.z += ((c.z - this.prevZ) / dt - this.vel.z) * k;
    }
    this.prevX = bx;
    this.prevZ = c.z;
    const d = this.drag.set(-this.vel.x * DRAG_T, 0, -this.vel.z * DRAG_T);
    const lim = 0.1 * c.h;
    if (calm) d.set(0, 0, 0);
    else {
      if (d.lengthSq() > lim * lim) d.setLength(lim);
      if (this.mesh) d.applyMatrix3(this.invN.setFromMatrix4(this.inv.copy(this.mesh.matrixWorld).invert()));
    }
    // 选中出手的队员、当前操作的队员：轮廓光更亮；受击闪红；隐蔽渗透转暗；阵亡变灰
    const glow = Math.max(c.glow || 0, (c.active || 0) * 0.35);
    const rim = TEAM_RIM[c.team] || TEAM_RIM.none;
    for (const m of this.mats) {
      const u = m.userData.rim;
      u.uRim.value.set(rim);
      u.uRimK.value = 0.16 + 0.5 * glow + 0.5 * b.glow;
      u.uFlash.value = c.flash || 0;
      u.uDead.value = c.dead ? 1 : 0;
      u.uCloak.value = b.cloak;
      u.uBody.value.set(b.bend, b.twist, b.side, 0);
      u.uDrag.value.copy(d);
    }
    // 斩击光弧：每个动作按关键进度放出，跟着角色移动
    if (this.actAt !== c.actAt) {
      this.actAt = c.actAt;
      this.fired = 0;
    }
    if (mv && mv.slash && !calm) while (this.fired < mv.slash.length && p >= mv.slash[this.fired].at) this.slash(c, mv.slash[this.fired++]);
    this.ghostT = (this.ghostT || 0) + dt;
    if (mv && mv.ghost && !calm && this.mesh && this.mats.length && this.fade >= 1 && this.ghostT >= 0.045 && mv.ghost.some((g) => p >= g[0] && p <= g[1])) {
      this.ghostT = 0;
      this.ghost(c, this.mats[0].userData.rim);
    }
    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      const g = this.ghosts[i];
      g.t += dt;
      if (g.t >= g.dur) {
        g.m.removeFromParent();
        g.m.material.dispose();
        this.ghosts.splice(i, 1);
        continue;
      }
      g.m.material.uniforms.uAlpha.value = 0.5 * (1 - g.t / g.dur);
    }
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.t += dt;
      const k = f.t / f.dur;
      if (k >= 1) {
        f.m.removeFromParent();
        f.m.material.dispose();
        this.fx.splice(i, 1);
        continue;
      }
      f.m.material.uniforms.uProg.value = k * 1.7;
      f.m.material.uniforms.uAlpha.value = 1 - smooth(Math.max(0, (k - 0.5) / 0.5));
    }
  }
  slash(c, s) {
    const H = this.height;
    const col = c.act === 'sneak' ? SLASH_COL.sneak : SLASH_COL[c.team] || SLASH_COL.none;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uCol: { value: new THREE.Color(col) }, uProg: { value: 0 }, uAlpha: { value: 1 } },
      vertexShader: ARC_VS,
      fragmentShader: ARC_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(arcGeo(), mat);
    const R = 0.55 * H;
    m.position.set(0, (s.y || 0.6) * H, 0.1 * H);
    m.scale.set((s.mirror ? -1 : 1) * R * (s.span || 1), R, R);
    m.rotation.z = s.tilt || 0;
    m.frustumCulled = false;
    m.renderOrder = 3;
    this.group.add(m);
    this.fx.push({ m, t: 0, dur: 0.34 });
  }
  ghost(c, u) {
    const col = c.act === 'sneak' ? SLASH_COL.sneak : SLASH_COL[c.team] || SLASH_COL.none;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCol: { value: new THREE.Color(col) },
        uAlpha: { value: 0.5 },
        uBody: { value: u.uBody.value.clone() },
        uPiv: { value: u.uPiv.value.clone() },
        uDrag: { value: u.uDrag.value.clone() },
      },
      vertexShader: GHOST_VS,
      fragmentShader: GHOST_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const m = new THREE.Mesh(this.mesh.geometry, mat);
    m.matrixAutoUpdate = false;
    m.matrix.copy(this.mesh.matrixWorld); // 上一帧画出来的位置和朝向
    m.frustumCulled = false;
    m.renderOrder = 2;
    this.layer.scene.add(m);
    this.ghosts.push({ m, t: 0, dur: 0.24 });
  }
  fail() {
    this.failed = true;
    this.layer.onFail(this);
  }
  dispose() {
    this.dead = true;
    this.fx.forEach((f) => f.m.material.dispose());
    this.fx = [];
    this.ghosts.forEach((g) => {
      g.m.removeFromParent();
      g.m.material.dispose();
    });
    this.ghosts = [];
    if (this.model) disposeTree(this.model);
    this.group.removeFromParent();
  }
}

/* ---------- 每个舞台一层 ---------- */
class Layer {
  constructor(stage) {
    this.stage = stage;
    this.actors = new Map();
    this.frames = [];
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }
  ensureRenderer() {
    if (this.renderer || this.off) return !!this.renderer;
    try {
      const cv = document.createElement('canvas');
      cv.className = 'st3d-model';
      cv.style.pointerEvents = 'none';
      this.renderer = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
    } catch (e) {
      this.off = true;
      return false;
    }
    const r = this.renderer;
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.domElement.addEventListener('webglcontextlost', () => this.shutdown());
    this.stage.el.appendChild(r.domElement);
    this.scene = new THREE.Scene();
    const key = new THREE.DirectionalLight(0xfff4e6, 2.1);
    key.position.set(0.6, 1.4, 1.6);
    const fill = new THREE.HemisphereLight(0xfff1dc, 0x1a2238, 0.8);
    this.scene.add(key, fill);
    try {
      const pm = new THREE.PMREMGenerator(r);
      this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environmentIntensity = 0.6;
      pm.dispose();
    } catch (e) {
      /* 没有环境贴图也能画，只是金属部分偏暗 */
    }
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 60);
    return true;
  }
  onReady(actor) {
    if (this.off || !this.renderer) return actor.dispose();
    this.scene.add(actor.group);
    // 选人画面：出场时做一次施法动作
    if (this.stage.opt.mode === 'solo') setTimeout(() => this.stage.act(actor.key, 'cast'), 350);
    this.stage.dirty = true;
    this.readyAt = performance.now();
    this.frames = [];
  }
  // 有模型显示时：选人画面可整圈转身，提示语和对战场地底部标明「AI 生成」
  syncLabel() {
    const st = this.stage;
    const on = !this.off && [...this.actors.values()].some((a) => a.ready);
    if (on === !!this.labelOn) return;
    this.labelOn = on;
    if (st.opt.mode === 'solo') {
      st.free3d = on;
      if (!on) st.yaw = Math.max(-0.8, Math.min(0.8, Math.atan2(Math.sin(st.yaw), Math.cos(st.yaw))));
      const tip = st.host.querySelector('.tip');
      if (tip) {
        if (tip.dataset.tip2d === undefined) tip.dataset.tip2d = tip.textContent;
        tip.textContent = on ? TIP_3D : tip.dataset.tip2d;
      }
    } else {
      if (on && !this.badge) {
        this.badge = document.createElement('div');
        this.badge.className = 'st3d-aigc';
        this.badge.textContent = BADGE_3D;
        st.el.appendChild(this.badge);
      }
      if (this.badge) this.badge.hidden = !on;
    }
    st.dirty = true;
  }
  onFail(actor) {
    const c = this.stage.cast.get(actor.key);
    if (c) c.hide3d = false;
    this.stage.dirty = true;
  }
  // 出问题（显卡上下文丢失、帧率太低）：整层关掉，全部退回 2.5D 立牌
  shutdown() {
    if (this.off) return;
    this.off = true;
    this.actors.forEach((a) => {
      const c = this.stage.cast.get(a.key);
      if (c) c.hide3d = false;
      a.dispose();
    });
    this.actors.clear();
    this.syncLabel();
    if (this.badge) this.badge.remove();
    this.stage.dirty = true;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }
  }
  loop(now) {
    const st = this.stage;
    if (st.dead) {
      this.shutdown();
      LAYERS.delete(this);
      return;
    }
    this.raf = requestAnimationFrame(this.loop);
    if (this.off || !st.el.isConnected || document.hidden || !st.gl) {
      this.lastT = now;
      return;
    }
    const raw = Math.max(0, (now - (this.lastT || now)) / 1000);
    const dt = Math.min(0.05, raw);
    this.lastT = now;
    // 隐藏角色形象（服务器用 --no-art 启动）时不显示 3D 模型，舞台照常画程序生成的全息人形
    const art = !ST.artOn || ST.artOn();
    // 增减角色：舞台上出现有模型的角色就建一个，离场或换人就移除
    if (art) {
      st.cast.forEach((c) => {
        const a = this.actors.get(c.key);
        if (a && a.cid === c.cid) return;
        if (a) {
          a.dispose();
          this.actors.delete(c.key);
        }
        if (MODELS[c.cid] && this.ensureRenderer()) this.actors.set(c.key, new Actor(this, c));
      });
    }
    this.actors.forEach((a, k) => {
      const c = st.cast.get(k);
      if (!art || !c || c.cid !== a.cid) {
        if (c && c.cid === a.cid) c.hide3d = false;
        a.dispose();
        this.actors.delete(k);
      }
    });
    this.syncLabel();
    if (!this.renderer) return;
    const r = this.renderer;
    if (!this.actors.size) {
      // 模型都撤下了（换成没有模型的角色、隐藏形象）：清掉画布上最后一帧，免得留下残影
      if (this.drawn) r.clear();
      this.drawn = false;
      return;
    }
    // 相机和画布尺寸跟舞台一致
    const dpr = Math.min(st.dpr || 1, 1.5);
    if (this.w !== st.w || this.h !== st.h || this.dpr !== dpr) {
      this.w = st.w;
      this.h = st.h;
      this.dpr = dpr;
      r.setPixelRatio(dpr);
      r.setSize(st.w, st.h, false);
    }
    const cam = this.camera;
    cam.fov = ((st.fov || 0.49) * 180) / Math.PI;
    cam.aspect = st.w / st.h;
    cam.position.fromArray(st.eye);
    cam.lookAt(st.look[0], st.look[1], st.look[2]);
    cam.updateProjectionMatrix();
    const t = (now - st.t0) / 1000;
    this.actors.forEach((a) => a.update(st.cast.get(a.key), st, dt, now, t));
    r.render(this.scene, cam);
    this.drawn = true;
    // 帧率保护：模型出现后 0.5～3.5 秒，帧间隔的中位数低于 20 帧就退回立牌
    const since = this.readyAt ? now - this.readyAt : 0;
    if (since > 500 && since < 3500) this.frames.push(raw);
    else if (since >= 3500) {
      const f = this.frames.sort((x, y) => x - y);
      this.frames = [];
      this.readyAt = 0;
      if (f.length > 10 && f[f.length >> 1] > 1 / 20) {
        console.warn('3D 角色帧率太低，退回立牌');
        this.shutdown();
      }
    }
  }
}

const LAYERS = new Set();
if (ST && ST.onStage) {
  ST.onStage((stage) => {
    if (stage.mode() !== 'webgl' || stage.layer3d) return;
    stage.layer3d = new Layer(stage);
    LAYERS.add(stage.layer3d);
  });
  window.Avatar3D = { MODELS, layers: LAYERS, version: 'r2' };
}
