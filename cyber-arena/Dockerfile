# 网络安全知识竞技答题系统
# 用法见 docs/部署说明.md
FROM node:22-slim

ENV NODE_ENV=production \
    DATA_DIR=/app/data \
    PORT=3000

# better-sqlite3 需要编译工具才能装预编译包失败时的兜底；python3 make g++ 仅在构建阶段需要
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
# 仅安装运行所需依赖（测试用的客户端不装）
RUN npm install --omit=dev --no-audit --no-fund

COPY server ./server
COPY web ./web

# 数据目录（数据库、密钥）挂载为卷，容器重建后数据仍在
RUN mkdir -p /app/data && chown -R node:node /app
USER node
VOLUME ["/app/data"]

EXPOSE 3000

# 每 30 秒自检一次，连续 3 次失败 docker 会标记为不健康
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:3000/api/health', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "server/index.js"]
