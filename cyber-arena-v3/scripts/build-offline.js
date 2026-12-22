#!/usr/bin/env node
'use strict';
/*
 * 生成离线单文件版 dist/cyber-arena-offline.html：
 * 把攻防知识库 shared/kb.js、规则引擎 shared/engine.js、2V2 组队（shared/duo.js、public/card-icons.js、public/stage3d.js、
 * public/squad.js、public/squad.css）、全部立绘和卡面 / 场景贴图（data URI）内联进选手端页面。
 * 双击用浏览器打开即可人机练习，无需服务器。
 * （页面在 file:// 下自动进入离线模式，不会尝试连接联机服务器。）
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const { version } = require('../package.json');
let out = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

function inline(tag, file, label) {
  if (out.split(tag).length !== 2) throw new Error(`public/index.html 中应恰好有一处 ${tag}`);
  const code = fs.readFileSync(file, 'utf8');
  if (/<\/script/i.test(code)) throw new Error(`${label} 中含有 </script>，不能直接内联`);
  // 用函数作替换值，避免代码里的 $& $1 等被当作替换模式
  out = out.replace(tag, () => `<script>\n/* ${label} v${version}（构建时内联） */\n${code}\n</script>`);
}
inline('<script src="kb.js"></script>', path.join(root, 'shared', 'kb.js'), 'shared/kb.js');
inline('<script src="engine.js"></script>', path.join(root, 'shared', 'engine.js'), 'shared/engine.js');
inline('<script src="duo.js"></script>', path.join(root, 'shared', 'duo.js'), 'shared/duo.js');
inline('<script src="card-icons.js"></script>', path.join(root, 'public', 'card-icons.js'), 'public/card-icons.js');
inline('<script src="stage3d.js"></script>', path.join(root, 'public', 'stage3d.js'), 'public/stage3d.js');
inline('<script src="voice-data.js"></script>', path.join(root, 'public', 'voice-data.js'), 'public/voice-data.js');
inline('<script src="arena-voice.js"></script>', path.join(root, 'public', 'arena-voice.js'), 'public/arena-voice.js');
inline('<script src="squad.js"></script>', path.join(root, 'public', 'squad.js'), 'public/squad.js');

// 2V2 角色立绘：内联成 data URI，3D 舞台优先从 window.SQUAD_ART 取图（本地文件打开也能读像素做立体立牌）
const charsDir = path.join(root, 'public', 'assets', 'chars');
const squadArt = {};
for (const f of fs.readdirSync(charsDir).filter((x) => x.endsWith('.webp')).sort()) squadArt[f.slice(0, -5)] = 'data:image/webp;base64,' + fs.readFileSync(path.join(charsDir, f)).toString('base64');
// 场景贴图（机柜面板、防火墙）：3D 舞台要读像素，同样内联
const uiDir = path.join(root, 'public', 'assets', 'ui');
const uiData = (f) => 'data:image/webp;base64,' + fs.readFileSync(path.join(uiDir, f)).toString('base64');
for (const n of ['server-front', 'firewall-wall']) squadArt['ui/' + n] = uiData(n + '.webp');
const ART_AT = '/* public/stage3d.js';
if (out.split(ART_AT).length !== 2) throw new Error('找不到内联后的 stage3d.js');
out = out.replace(ART_AT, () => `window.SQUAD_ART = ${JSON.stringify(squadArt)};\n${ART_AT}`);

inline('<script src="cup.js"></script>', path.join(root, 'public', 'cup.js'), 'public/cup.js');
out = out.replace('<link rel="stylesheet" href="cup.css">', () => '<style>' + fs.readFileSync(path.join(root,'public','cup.css'),'utf8') + '</style>');
const CSS = '<link rel="stylesheet" href="squad.css">';
if (out.split(CSS).length !== 2) throw new Error(`public/index.html 中应恰好有一处 ${CSS}`);
// 卡面底图、稀有度边框、抽卡光柱：样式表里的 url(assets/ui/…) 换成 data URI
const css = fs.readFileSync(path.join(root, 'public', 'squad.css'), 'utf8').replace(/url\(assets\/ui\/([\w-]+\.webp)\)/g, (m, f) => `url("${uiData(f)}")`);
if (/<\/style/i.test(css)) throw new Error('squad.css 中含有 </style>，不能直接内联');
out = out.replace(CSS, () => `<style>\n/* public/squad.css v${version}（构建时内联） */\n${css}\n</style>`);

const IMG = 'url(assets/ai-cast.webp)';
if (out.split(IMG).length !== 2) throw new Error(`public/index.html 中应恰好有一处 ${IMG}`);
const img = fs.readFileSync(path.join(root, 'public', 'assets', 'ai-cast.webp')).toString('base64');
out = out.replace(IMG, () => `url("data:image/webp;base64,${img}")`);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'cyber-arena-offline.html'), out);
console.log(`已生成 dist/cyber-arena-offline.html（v${version}，${Math.round(Buffer.byteLength(out) / 1024)} KB）`);
