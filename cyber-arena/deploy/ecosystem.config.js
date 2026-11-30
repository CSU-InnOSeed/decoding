// pm2 配置：cyber-arena（答题系统）
// 用法（在服务器项目目录）：pm2 startOrReload deploy/ecosystem.config.js --update-env && pm2 save
//
// 注意：
// 1) instances 必须是 1：比赛状态在内存里、数据库是单文件 SQLite，开多进程会串数据；
// 2) 端口 3100 刻意与现有 NanoCamp-test（3000）错开，互不影响；
// 3) 日志单独放在 /var/log/cyber-arena/，方便排查 502。
const APP_DIR = process.env.APP_DIR || '/opt/cyber-arena';

module.exports = {
  apps: [{
    name: 'cyber-arena',
    script: 'server/index.js',
    cwd: APP_DIR,
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    restart_delay: 2000,
    max_restarts: 20,
    min_uptime: '20s',
    max_memory_restart: '450M',
    env: {
      NODE_ENV: 'production',
      HOST: process.env.HOST || '127.0.0.1',
      PORT: process.env.PORT || '3100',
      DATA_DIR: process.env.DATA_DIR || (APP_DIR + '/data'),
      PUBLIC_URL: process.env.PUBLIC_URL || 'https://arena.nanocamp.club',
      SEED_ON_EMPTY: process.env.SEED_ON_EMPTY || '1'
    },
    out_file: '/var/log/cyber-arena/out.log',
    error_file: '/var/log/cyber-arena/err.log',
    merge_logs: true,
    time: true
  }]
};
