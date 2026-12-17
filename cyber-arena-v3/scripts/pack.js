#!/usr/bin/env node
'use strict';
/*
 * 打包交付：生成 release/cyber-arena-v<版本>.zip，解压后是一个 cyber-arena/ 目录。
 * 包含源码、离线单文件版、测试、脚本和文档；不含运行数据 data/（内有队伍凭据与成绩）、node_modules、release/ 自身，
 * 以及 art-src/（抠图用的原始角色卡和工具：原卡上印有模型名称，按要求不随包分发；页面只用 public/assets/chars 里抠好的立绘）。
 * 零依赖：用 Node 自带 zlib 压缩，自行写 ZIP 结构（文件名按 UTF-8 标记，Windows / macOS 解压中文名不乱码）。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const { version } = require('../package.json');
const TOP = 'cyber-arena';
const SKIP = new Set(['data', 'node_modules', 'release', 'art-src', '.git', '.claude', '.DS_Store']);

function walk(dir, rel) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (SKIP.has(e.name) || (e.name.startsWith('.') && e.name !== '.gitignore')) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dos(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

const files = walk(root, '');
if (!files.includes('dist/cyber-arena-offline.html')) console.warn('提示：未找到 dist/cyber-arena-offline.html，请先运行 npm run build:offline（npm run pack 会自动构建）');

const chunks = [];
const central = [];
let offset = 0;
for (const rel of files) {
  const abs = path.join(root, rel);
  const data = fs.readFileSync(abs);
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const deflate = packed.length < data.length;
  const body = deflate ? packed : data;
  const name = Buffer.from(TOP + '/' + rel, 'utf8');
  const { time, date } = dos(fs.statSync(abs).mtime);
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // 解压所需版本 2.0
  local.writeUInt16LE(0x0800, 6); // 文件名为 UTF-8
  local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  chunks.push(local, name, body);

  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(0x0314, 4); // 由 Unix 系统创建，规范 2.0（保留文件权限）
  cen.writeUInt16LE(20, 6);
  cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(deflate ? 8 : 0, 10);
  cen.writeUInt16LE(time, 12);
  cen.writeUInt16LE(date, 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(body.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(name.length, 28);
  cen.writeUInt32LE((0o100644 * 0x10000) >>> 0, 38); // -rw-r--r--
  cen.writeUInt32LE(offset, 42);
  central.push(cen, name);
  offset += local.length + name.length + body.length;
}
const cdSize = central.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cdSize, 12);
end.writeUInt32LE(offset, 16);

fs.mkdirSync(path.join(root, 'release'), { recursive: true });
const out = path.join('release', `${TOP}-v${version}.zip`);
const zip = Buffer.concat([...chunks, ...central, end]);
fs.writeFileSync(path.join(root, out), zip);
console.log(`已生成 ${out}（${files.length} 个文件，${Math.round(zip.length / 1024)} KB）`);
