'use strict';
// 3D 角色层（v3.3.0）：模型文件、AI 生成标识、页面加载开关和随项目附带的 three.js 文件
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('../shared/duo.js');

const PUB = path.join(__dirname, '..', 'public');
const read = (rel) => fs.readFileSync(path.join(PUB, rel), 'utf8');

// GLB：12 字节文件头 + JSON 块 + 二进制块
function glbJson(buf) {
  assert.equal(buf.toString('latin1', 0, 4), 'glTF', '文件头是 glTF');
  assert.equal(buf.readUInt32LE(4), 2, 'glTF 2.0');
  assert.equal(buf.readUInt32LE(8), buf.length, '文件头里的长度和实际一致');
  const len = buf.readUInt32LE(12);
  assert.equal(buf.toString('latin1', 16, 20), 'JSON');
  return JSON.parse(buf.toString('utf8', 20, 20 + len));
}

test('3D 角色模型：8 名角色都有模型，是带「AI 生成」说明的 GLB（量化顶点、WebP 贴图），校验值与 SOURCES.md 一致', () => {
  const js = read('avatar3d.js');
  const models = Object.fromEntries([...js.matchAll(/^ {2}(\w+): \{ url: BASE \+ '(\w+)\.glb' \}/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(models).sort(), D.ROSTER.map((r) => r.id).sort(), '每名 2V2 角色都登记了模型');
  const sources = read('assets/3d/SOURCES.md');
  for (const [id, file] of Object.entries(models)) {
    assert.equal(file, id, id + ' 的模型文件按角色 id 命名');
    const rel = `assets/3d/models/${id}.glb`;
    const buf = fs.readFileSync(path.join(PUB, rel));
    assert.ok(buf.length < 2.5 * 1024 * 1024, `${rel} 不超过 2.5 MB（实际 ${buf.length} 字节）`);
    const j = glbJson(buf);
    assert.match((j.asset.extras || {}).AIGC || '', /AI-generated/, rel + ' 的 asset.extras.AIGC 写明是 AI 生成（服务协议要求，不能去掉）');
    assert.ok((j.extensionsUsed || []).includes('KHR_mesh_quantization'), rel + ' 顶点已量化');
    assert.ok(j.images.length >= 1 && j.images.every((im) => im.mimeType === 'image/webp'), rel + ' 贴图是 WebP');
    assert.equal(j.meshes.length, 1, rel + ' 只有一个网格（形变支点按它计算）');
    const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    assert.ok(sources.includes(`| \`${rel}\` | ${buf.length.toLocaleString('en-US')} | \`${sha}…\` |`), rel + ' 的大小和校验值已写进 SOURCES.md');
  }
  assert.match(sources, /由人工智能生成/, 'SOURCES.md 写明模型由人工智能生成');
});

test('3D 角色层：选手端和大屏默认加载，?2d、?nogl、本地文件打开时不加载；画面标明「AI 生成」；three.js 随项目附带', () => {
  for (const page of ['index.html', 'screen.html']) {
    const html = read(page);
    assert.ok(html.includes('<script type="importmap">{ "imports": { "three": "./vendor/three/build/three.module.min.js" } }</script>'), page + ' 用 importmap 从本站加载 three.js');
    const loader = html.slice(html.lastIndexOf('<script', html.indexOf("import('./avatar3d.js')")), html.indexOf('</script>', html.indexOf("import('./avatar3d.js')")));
    assert.ok(loader.includes("location.protocol === 'file:'"), page + ' 本地文件打开时不加载');
    assert.ok(loader.includes('[?&]2d\\b') && loader.includes('[?&]nogl\\b'), page + ' 支持 ?2d 和 ?nogl 关闭');
    assert.ok(!loader.includes('[?&]3d\\b'), page + ' 不再需要 ?3d 才加载');
    assert.ok(loader.includes("getContext('webgl2')"), page + ' 先检查 WebGL2');
  }
  assert.ok(read('index.html').includes('net.saveData'), '选手端：手机开了省流量时不加载');
  const js = read('avatar3d.js');
  assert.ok(js.includes("'拖动可整圈转身 · 3D 模型由 AI 生成'"), '选角提示语标明 AI 生成');
  assert.ok(js.includes("'3D 角色 · AI 生成'"), '对战场地底部标明 AI 生成');
  assert.ok(read('squad.css').includes('.st3d-aigc{') && read('screen.html').includes('.st3d-aigc{'), '选手端和大屏都有「AI 生成」标识的样式');
  assert.ok(!/混元|Hunyuan|Tencent|腾讯/.test(js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), '界面文字里不出现模型或公司名字（只在注释里注明来源）');
  for (const f of ['build/three.module.min.js', 'build/three.core.min.js', 'examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/environments/RoomEnvironment.js', 'LICENSE']) {
    assert.ok(fs.statSync(path.join(PUB, 'vendor/three', f)).size > 0, 'vendor/three/' + f + ' 随项目附带');
  }
  for (const m of js.matchAll(/from '(\.\/vendor\/[^']+)'/g)) assert.ok(fs.existsSync(path.join(PUB, m[1])), 'avatar3d.js 引用的 ' + m[1] + ' 存在');
});
