#!/bin/sh
# 线上出现 502 / 打不开时的自检脚本：在服务器项目目录里执行
#   sh scripts/diagnose.sh
# 判断顺序：先看后端自己是否健康（最权威），再看进程/端口/systemd/日志，最后给结论。
PORT="${PORT:-3000}"
DIR=$(cd "$(dirname "$0")/.." && pwd)

echo "==================== CyberArena 自检 ===================="
echo "项目目录：$DIR"
echo "检查端口：$PORT"
echo

echo "== 1. 后端健康检查（最关键）=="
HEALTH=$(curl -s -m 3 "http://127.0.0.1:$PORT/api/health" 2>/dev/null)
if [ -n "$HEALTH" ]; then
  case "$HEALTH" in
    *'"ok":true'*|*'"ok": true'*)
      echo "  ✓ 后端正常：$HEALTH"
      echo "    → 后端没问题，502 出在 Nginx 这一层（proxy_pass 端口/防火墙/SELinux）"
      ;;
    *)
      echo "  ! 后端有响应但状态异常：$HEALTH"
      ;;
  esac
else
  echo "  ✗ 后端没有响应（Nginx 因此返回 502）"
fi
echo

echo "== 2. Node 进程 =="
if command -v ps >/dev/null 2>&1; then
  P=$(ps -ef 2>/dev/null | grep -v grep | grep "server/index.js")
  if [ -n "$P" ]; then echo "$P" | sed 's/^/  /'; else echo "  没有找到运行中的 server/index.js"; fi
else
  echo "  （本机没有 ps 命令，跳过）"
fi
echo

echo "== 3. 端口监听 =="
if command -v ss >/dev/null 2>&1; then L=$(ss -ltn 2>/dev/null); elif command -v netstat >/dev/null 2>&1; then L=$(netstat -ltn 2>/dev/null); else L=""; fi
if [ -n "$L" ]; then
  echo "$L" | grep -E "[:.]$PORT " | grep -i listen | sed 's/^/  /' || echo "  端口 $PORT 上没有处于 LISTEN 状态的进程"
else
  echo "  （没有 ss/netstat，跳过）"
fi
echo

echo "== 4. systemd 状态 =="
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q cyber-arena; then
  systemctl is-active cyber-arena 2>/dev/null | sed 's/^/  active: /'
  systemctl status cyber-arena --no-pager -n 6 2>/dev/null | tail -8 | sed 's/^/  /'
else
  echo "  （没有名为 cyber-arena 的 systemd 服务；如果是直接在终端里 node 启动的，关掉终端就会 502）"
fi
echo

echo "== 5. 崩溃日志 data/crash.log（最后 20 行）=="
if [ -f "$DIR/data/crash.log" ]; then
  tail -20 "$DIR/data/crash.log" | sed 's/^/  /'
else
  echo "  （没有 crash.log：说明不是“代码抛异常”，更像是进程被外部停掉）"
fi
echo

echo "== 6. Nginx 错误日志（最后 15 行）=="
if [ -r /var/log/nginx/error.log ]; then
  tail -15 /var/log/nginx/error.log | sed 's/^/  /'
else
  echo "  读不到 /var/log/nginx/error.log，请用 sudo 再执行一次"
fi
echo
echo "==================== 自检结束 ===================="
echo "把上面的输出发我，就能定位 502 的具体原因。"
