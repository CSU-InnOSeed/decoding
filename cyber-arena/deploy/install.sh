#!/bin/sh
# 在已上传的服务器目录中安装并启动 CyberArena。
# 用法：sudo sh deploy/install.sh [域名] [端口]
# 例：sudo sh deploy/install.sh arena.nanocamp.club 3100
set -eu

APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DOMAIN=${1:-arena.nanocamp.club}
PORT=${2:-3100}
ENV_FILE=/etc/cyber-arena/env
NGINX_CONF=/etc/nginx/conf.d/cyber-arena.conf

case "$DOMAIN" in ''|*[!A-Za-z0-9.-]*) echo "域名格式不正确：$DOMAIN" >&2; exit 1;; esac
case "$PORT" in ''|*[!0-9]*) echo "端口格式不正确：$PORT" >&2; exit 1;; esac
if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 运行：sudo sh deploy/install.sh $DOMAIN $PORT" >&2
  exit 1
fi
for cmd in node npm curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "缺少命令：$cmd。请先安装 Node.js 22 和 curl。" >&2
    exit 1
  fi
done
NODE_MAJOR=$(node -p "Number(process.versions.node.split('.')[0])")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node.js 版本过低，需要 18 或更高版本，推荐 22 LTS。" >&2
  exit 1
fi
if ! command -v pm2 >/dev/null 2>&1; then
  echo "==> 安装 PM2 进程管理器"
  npm install -g pm2 --no-audit --no-fund
fi

mkdir -p "$APP_DIR/data" /var/log/cyber-arena /etc/cyber-arena
FRESH_INSTALL=0
if [ ! -f "$ENV_FILE" ]; then
  ADMIN_PASSWORD=$(node -e "process.stdout.write(require('crypto').randomBytes(18).toString('base64url'))")
  if [ ! -f "$APP_DIR/data/app.db" ]; then FRESH_INSTALL=1; fi
  echo "==> 生成独立生产配置 $ENV_FILE"
  (umask 077 && cat > "$ENV_FILE" <<EOF
NODE_ENV=production
HOST=127.0.0.1
PORT=$PORT
DATA_DIR=$APP_DIR/data
PUBLIC_URL=https://$DOMAIN
ADMIN_USER=admin
ADMIN_PASSWORD=$ADMIN_PASSWORD
SEED_ON_EMPTY=1
EOF
)
else
  echo "==> 沿用已有配置 $ENV_FILE（不会覆盖密码和数据）"
fi
chmod 600 "$ENV_FILE"

# 将生产环境传给 PM2；初始密码仅保存在权限 600 的服务器 env 文件中。
set -a
. "$ENV_FILE"
set +a
export APP_DIR
EFFECTIVE_DOMAIN=$(node -e "process.stdout.write(new URL(process.env.PUBLIC_URL).hostname)")
EFFECTIVE_PORT=$PORT

cd "$APP_DIR"
echo "==> 安装生产依赖"
npm ci --omit=dev --no-audit --no-fund

echo "==> 启动独立 PM2 进程 cyber-arena"
pm2 startOrReload deploy/ecosystem.config.js --update-env
pm2 save

echo "==> 检查本机后端接口"
i=0
until curl -fsS --max-time 3 "http://127.0.0.1:$EFFECTIVE_PORT/api/health"; do
  i=$((i + 1))
  if [ "$i" -ge 15 ]; then
    echo "\n后端未通过健康检查，最近日志如下：" >&2
    pm2 logs cyber-arena --lines 40 --nostream >&2 || true
    exit 1
  fi
  sleep 1
done
echo

# 仅在本站配置不存在时新增；绝不覆盖已有官网或其他站点配置。
if command -v nginx >/dev/null 2>&1 && [ -d /etc/nginx/conf.d ]; then
  if [ -f "$NGINX_CONF" ]; then
    echo "==> Nginx 配置已存在，跳过：$NGINX_CONF"
  else
    echo "==> 新增独立 Nginx 站点 $EFFECTIVE_DOMAIN"
    sed -e "s/arena\.nanocamp\.club/$EFFECTIVE_DOMAIN/g" \
        -e "s/127\.0\.0\.1:3100/127.0.0.1:$EFFECTIVE_PORT/g" \
        deploy/nginx-cyber-arena.conf > "$NGINX_CONF"
    if nginx -t; then
      systemctl reload nginx
    else
      rm -f "$NGINX_CONF"
      echo "Nginx 检查失败，已撤回新增配置；原有站点未改动。" >&2
      exit 1
    fi
  fi
else
  echo "==> 未检测到可用 Nginx，跳过反向代理配置"
fi

cat <<EOF

安装完成。
  后端健康检查：http://127.0.0.1:$EFFECTIVE_PORT/api/health
  对外访问地址：https://$EFFECTIVE_DOMAIN
  PM2 进程：cyber-arena（其他 PM2 项目未修改）
  数据目录：$APP_DIR/data（备份整个目录）
  生产配置：$ENV_FILE

如果 HTTPS 尚未配置，请先确认域名解析，再执行：
  certbot --nginx -d $EFFECTIVE_DOMAIN

日常维护：
  pm2 status
  pm2 logs cyber-arena
  pm2 restart cyber-arena
EOF

if [ "$FRESH_INSTALL" -eq 1 ]; then
  echo "\n首次管理员账号：admin\n首次管理员密码：$ADMIN_PASSWORD\n请登录后立即修改密码。"
else
  echo "\n管理员密码未被重置；如需查看首次配置，请由 root 读取 $ENV_FILE。"
fi
