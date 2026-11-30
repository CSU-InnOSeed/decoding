# CyberArena · 网络安全知识竞技答题系统

课堂实时竞赛与宣传活动用：同学扫码注册、自己组建战队、手机/电脑都能答题；主持人逐题控制，评委给主观题打分，大屏实时投放。

前端是原生 ES 模块（无打包、无构建），后端 Node.js + SQLite，数据全部落库，不预置任何示例题目或战队。

## 本地跑起来

```bash
npm install
npm start            # 打开 http://127.0.0.1:3000
```

首次启动会打印初始超管账号 `admin` / `admin123456`（登录后请立即修改）。
主持人、评委账号由超管在「账号管理」里创建；同学自己注册。

本地想清空数据重来：

```bash
sh test/reset-db.sh   # 停服务 + 删除 data/app.db
```

## 页面对应的角色

| 页面 | 谁用 | 说明 |
|---|---|---|
| `login.html` / `index.html` | 同学 | 注册、登录、输房间码或扫码进入、历史成绩 |
| `play.html?c=房间码` | 同学 | 答题界面：手机与电脑两套布局，电脑端支持键盘 A–H / 回车 / 空格 |
| `admin.html` | 超管 / 主持人 | 比赛列表 |
| `questions.html` | 超管 / 主持人 | 题库：分类、三类题型编辑、Excel 批量导入（先校验再写入） |
| `match.html?id=` | 超管 / 主持人 | 设置与编排、开设房间（生成房间码与二维码） |
| `console.html?id=` | 超管 / 主持人 | 实时控制台：推题、抢答、揭晓、监控、大屏画面切换、弹幕审核、抽奖、导出 |
| `screen.html?c=房间码` | 大屏 | 投影用，无需登录，1280×720 等比缩放 |
| `judge.html?id=` | 评委 | 主观题打分 |
| `users.html` / `settings.html` | 仅超管 | 账号管理、系统设置 |

## 示例题库

`server/seed/questions.json` 里有 17 道开箱可用的网络安全题（必答 10、抢答 5、情景 2 含主观题），
分类名为「示例题库」。

- 打包给别人用的本地版，**第一次运行**会自动放进去（之后重启不会重复塞题）；
- 已有系统里点题库页的「导入示例题库」可随时放入（题干相同的会自动跳过，可重复点）；
- 不想要就按分类删掉，或直接删 `server/seed/questions.json` 里不用的条目。

## 三类题型与计分

- **必答题**：限时作答，答对按 `0.6 + 0.4 × 剩余时间比例` 给分（速度加成可关）。
- **抢答题**：按请求到达服务器的先后判定（不信客户端时间），抢到者单独限时作答，答错按设定的比例扣分。
- **情景挑战题**：材料 + 若干客观小问（自动判分）+ 一道主观题（以**战队**为单位提交，所有在场评委都打完分后取平均，计入每位队员）。

战队分 = 成员平均分。个人榜与战队榜同时存在。

## 测试

三套自动化测试，都需要**干净的数据库**（先 `sh test/reset-db.sh`，再启动服务）：

```bash
node test/api-smoke.mjs      # 131 项：接口、权限、Excel 导入导出
node test/realtime.mjs       # 102 项：实时协议（主持人 + 2 评委 + 大屏 + 5 名同学）
node test/browser.mjs        # 96 项：无头 Chrome 里真实点击走完整场比赛（手机与电脑两种视口）
node test/load.mjs 300       # 300 人并发压测：推题延迟、齐发提交、同时抢答的裁决（不需要干净数据库）
node test/edge.mjs           # 边角流程：复制比赛、重复开房间、暂停/继续、作废本题、删除、Excel 模板
node test/restart-check.mjs setup   # 造一场进行中的比赛 → 手动重启服务 → node test/restart-check.mjs verify
```

`test/deploy-check.mjs` 用于验证按生产环境变量启动后的表现（二维码域名、健康检查、注册限流等），
用法见 `docs/部署说明.md`。

## 打成可以直接发给别人的本地版

```bash
npm run pack
```

产出两个压缩包（在 `dist/` 下）：

| 文件 | 用途 |
|---|---|
| `CyberArena 本地版-macOS含依赖.zip` | 已带好依赖，苹果芯片的 Mac 解压后双击即用（约 11 MB） |
| `CyberArena 本地版-通用.zip` | 不含依赖，Windows / Linux / Intel Mac 用；首次启动会自动联网装依赖（约 150 KB） |

解压后双击 `启动 - macOS.command` / `启动 - Windows.bat`（Linux 用 `bash 启动\ -\ Linux.sh`），
会自动找空闲端口、启动服务并打开浏览器，首次登录 `admin` / `admin123456`。
包内 `使用说明.txt` 是给收到包的人看的中文说明。

## 线上出问题先跑自检

```bash
sh scripts/diagnose.sh          # 后端是否健康、端口有没有监听、systemd 状态、崩溃日志、Nginx 错误
```

502 的排查步骤见 `docs/部署说明.md` 的「线上报 502 怎么查」；崩溃日志写在 `data/crash.log`。

## 线上出问题先跑自检

```bash
sh scripts/diagnose.sh          # 后端是否健康、端口有没有监听、systemd 状态、崩溃日志、Nginx 错误
```

502 的排查步骤见 `docs/部署说明.md` 的「线上报 502 怎么查」；崩溃日志写在 `data/crash.log`。

## 部署到自己的服务器

见 [docs/部署说明.md](docs/部署说明.md)。里面有 Nginx 配置示例（`nginx.conf.example`）、
systemd 服务、备份与更新步骤，以及 300 人压测的实测数据。

## 目录

```
server/          后端：路由 api/、比赛引擎 game/、认证 auth.js、数据库 db.js
web/             前端：每个页面一对 html + js，公共库在 web/js/lib/
test/            API 测试、实时协议测试、浏览器端到端测试、压测
docs/            部署说明
data/            运行时生成：app.db（数据库）、secret.key（令牌签名密钥），已在 .gitignore 中
```
