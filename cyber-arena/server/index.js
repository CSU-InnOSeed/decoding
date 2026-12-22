'use strict';
const http = require('http');
const path = require('path');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');
const { db, DATA_DIR } = require('./db');
const A = require('./auth');
const { HttpError } = require('./util');
const { Manager } = require('./game/manager');
const { initSocket } = require('./game/socket');

const PORT = Number(process.env.PORT) || 3000;
// 本地版默认监听所有网卡，便于手机扫码；服务器安装脚本会设为 127.0.0.1，仅允许 Nginx 转发。
const HOST = process.env.HOST || '0.0.0.0';
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: false, maxHttpBufferSize: 1e6, pingInterval: 15000, pingTimeout: 20000, transports: ['websocket', 'polling'] });
const mgr = new Manager(io);
app.locals.mgr = mgr;
initSocket(io, mgr);

app.disable('x-powered-by');
// 部署在 Nginx 等反向代理后面时，按代理传来的头判断对外协议与域名，这样二维码里的加入链接才是正确的 https 地址
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));
// 请求体不是合法 JSON 时返回统一的错误格式，而不是 HTML 报错页
app.use((err, req, res, next) => (err && err.type === 'entity.parse.failed' ? res.status(400).json({ code: 400, message: '请求内容不是合法的 JSON' }) : next(err)));

app.use('/api/lessons', require('./api/lessons')(A.authRequired, A.roleRequired));
app.use('/api/auth', require('./api/auth'));
app.use('/api/users', require('./api/users'));
app.use('/api/questions', require('./api/questions'));
app.use('/api/matches', require('./api/matches'));
app.use('/api/health', (req, res) => {
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch (e) { dbOk = false; }
  const data = { ok: dbOk, time: Date.now(), uptimeSec: Math.round(process.uptime()), memMB: Math.round(process.memoryUsage().rss / 1048576), dbOk, port: PORT, version: require('../package.json').version };
  res.status(dbOk ? 200 : 500).json({ code: dbOk ? 0 : 500, data });
});

// 静态资源缓存策略：
// - 页面（.html）永不缓存，保证发版后一定拿到新页面
// - 脚本/样式只缓存 5 分钟且必须回源校验，避免“新页面 + 旧脚本”这种最难受的组合
app.use(express.static(path.join(__dirname, '..', 'web'), {
  extensions: ['html'],
  maxAge: 0,
  setHeaders(res, file) {
    if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
    else if (/\.(js|mjs|css)$/.test(file)) res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
  }
}));

app.use('/api', (req, res) => res.status(404).json({ code: 404, message: '接口不存在' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, '..', 'web', '404.html')));

// 统一错误处理：所有接口失败都返回 { code, message }
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  if (res.headersSent) return next(err);
  res.status(status).json({ code: status, message: err.message || '服务器内部错误', data: err.extra || null });
});

A.ensureOwner();
require('./seed').seedIfEmpty(db);   // 打包给别人用的版本会带上示例题（SEED_ON_EMPTY=1）
// 比赛进行中，任何一处意外错误都不应该让整个服务退出（那意味着全场同学同时掉线）。
// 这里统一兜底：把错误写进 data/crash.log（同时打到标准输出），进程继续运行。
// 线上出现 502 时，先看这个文件的最后几行，能直接看到是哪个错误把进程弄挂了。
const CRASH_LOG = path.join(DATA_DIR, 'crash.log');
function logCrash(kind, err) {
  const line = '\n[' + new Date().toISOString() + '] ' + kind + '\n' + (err && err.stack || err) + '\n';
  console.error(line);
  try { require('fs').appendFileSync(CRASH_LOG, line); } catch (e) { /* 写不了日志也不能再抛 */ }
}
process.on('uncaughtException', err => logCrash('uncaughtException', err));
process.on('unhandledRejection', err => logCrash('unhandledRejection', err));
const recovered = mgr.recover();
if (recovered) console.log('[init] 发现 ' + recovered + ' 场未结束的比赛，已置为暂停，主持人可继续');

/** 本机在局域网里的 IPv4 地址（给同一 Wi-Fi 下的手机/其他电脑访问用） */
function lanIp() {
  for (const list of Object.values(os.networkInterfaces() || {})) {
    for (const i of list || []) if (i && i.family === 'IPv4' && !i.internal) return i.address;
  }
  return '';
}

// 端口被占用时给出能直接照做的提示，而不是一屏 Node 报错
server.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('[启动失败] 端口 ' + PORT + ' 已被占用。');
    console.error('  1) 可能已经有一个实例在跑：lsof -iTCP:' + PORT + ' -sTCP:LISTEN -P -n');
    console.error('  2) 或者换一个端口：PORT=3001 node server/index.js');
    console.error('  3) 如果是 systemd 托管，检查是否重复启动：systemctl status cyber-arena');
    process.exit(1);
  }
  logCrash('server error', err);
});

// 收到停止信号时先停止接收新连接，再关数据库，避免重启瞬间出现连接被重置（浏览器侧表现为接口报错）
let closing = false;
['SIGTERM', 'SIGINT'].forEach(sig => process.on(sig, () => {
  if (closing) return;
  closing = true;
  console.log('\n[退出] 收到 ' + sig + '，正在停止服务…');
  io.close();
  server.close(() => {
    try { db.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000);   // 兜底：3 秒内没关干净也退出，交给进程管理器拉起
}));

server.listen(PORT, HOST, () => {
  console.log('CyberArena 已启动：http://localhost:' + PORT + '（监听 ' + HOST + '）' + (process.env.PUBLIC_URL ? '（对外地址 ' + process.env.PUBLIC_URL + '）' : '（未设置 PUBLIC_URL，二维码将按请求时的访问地址生成）'));
  console.log('数据目录：' + DATA_DIR + '（请定期备份这个目录）');
  const ip = lanIp();
  if (ip && HOST === '0.0.0.0') console.log('同一 Wi-Fi 下的手机/其他电脑访问：http://' + ip + ':' + PORT + '（大屏二维码会自动用这个地址）');
});
