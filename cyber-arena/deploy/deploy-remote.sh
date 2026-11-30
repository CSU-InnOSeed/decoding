#!/bin/sh
# 一键部署到服务器（可重复执行，用于升级）
#   sh deploy/deploy-remote.sh root@82.156.57.127 arena.nanocamp.club 3100
#
# 做什么：
#   1) 用 rsync 把代码同步到 /opt/cyber-arena（不覆盖服务器的 data/ 与 node_modules/）
#   2) 在服务器上安装生产依赖
#   3) pm2 启动/重载 cyber-arena（端口 3100，与现有 NanoCamp-test 隔离）
#   4) 写入 Nginx 站点配置（已存在则不覆盖）并 reload
#   5) 申请 HTTPS 证书（已申请过则跳过）
#   6) 自检 /api/health
set -e
TARGET="${1:?用法: $0 <user@host> [domain] [port]}"
DOMAIN="${2:-arena.nanocamp.club}"
PORT="${3:-3100}"
LOCAL=$(cd "$(dirname "$0")/.." && pwd)

echo "==> 1/6 同步代码到 $TARGET:/opt/cyber-arena"
ssh "$TARGET" "mkdir -p /opt/cyber-arena && mkdir -p /var/log/cyber-arena"
rsync -az --exclude node_modules --exclude data --exclude dist --exclude .git --exclude .DS_Store \
  --exclude 'test' --exclude 'sample' \
  "$LOCAL/" "$TARGET:/opt/cyber-arena/"

echo "==> 2/6 安装生产依赖"
ssh "$TARGET" "cd /opt/cyber-arena && npm ci --omit=dev --no-audit --no-fund"

echo "==> 3/6 pm2 启动 / 重载"
ssh "$TARGET" "cd /opt/cyber-arena && (pm2 describe cyber-arena >/dev/null 2>&1 && pm2 reload deploy/ecosystem.config.js --update-env || pm2 start deploy/ecosystem.config.js) && pm2 save && sleep 2 && pm2 list | grep -E 'cyber-arena|name'"

echo "==> 4/6 Nginx 站点配置"
if ssh "$TARGET" "[ -f /etc/nginx/conf.d/cyber-arena.conf ]"; then
  echo "    已存在，跳过（如需更新请手动改 /etc/nginx/conf.d/cyber-arena.conf）"
else
  ssh "$TARGET" "cat > /etc/nginx/conf.d/cyber-arena.conf" < "$LOCAL/deploy/nginx-cyber-arena.conf"
  ssh "$TARGET" "nginx -t && systemctl reload nginx"
fi

echo "==> 5/6 HTTPS 证书"
if ssh "$TARGET" "[ -d /etc/letsencrypt/live/$DOMAIN ]"; then
  echo "    证书已存在，跳过"
else
  ssh "$TARGET" "certbot --nginx -d $DOMAIN --non-interactive --agree-tos --register-unsafely-without-email --redirect || echo '    证书申请失败：请确认 $DOMAIN 的 A 记录已指向本机 80/443 可访问'"
fi

echo "==> 6/6 自检"
ssh "$TARGET" "curl -s -m 5 http://127.0.0.1:$PORT/api/health; echo"
echo "完成：https://$DOMAIN （首次登录 admin / admin123456，请立即改密）"
