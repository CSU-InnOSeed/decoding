# decoding · 网络攻防战

本仓库收录两个网络攻防活动项目，各放在一个文件夹里。

| 文件夹 | 项目 | 说明 |
| --- | --- | --- |
| [`cyber-arena-v3/`](cyber-arena-v3/) | **CYBER ARENA · 网络攻防卡牌联机对战平台 v3.4.0**：2V2 组队「保卫服务器」（每队 2–3 人，第三人进观战席）、算力与功能牌、抽卡三选一、攻防知识库判定、按原画由 AI 生成的 3D 角色（带攻击动作）；选手端、大屏、管理台，单败淘汰赛；可以挂在答题系统网站下作为一个入口，用答题系统的账号登录、组队；Node.js 服务端没有第三方依赖 | 当前版本 |
| [`cyber-arena/`](cyber-arena/) | **CyberArena · 网络安全知识竞技答题系统**：扫码注册、组队答题，主持人逐题控制，评委给主观题打分，大屏实时投放；Node.js + SQLite | 2026-11-30 上传，保持原样 |

## 下载（网络攻防卡牌）

- 在线入口：<https://decoding.nanocamp.club/card/>。这是答题系统网站上的 2V2 入口，用答题系统的账号和密码登录，不用下载。
- [当前源码](cyber-arena-v3/) 支持 1V1 和 2V2。两种赛制每场开局选角，共用对战规则，分别排队、计分和排名。1V1 每人操作两名角色。2V2 可个人单排，满 4 人随机分队，也可创建 2–4 人好友房，自由选位，空位由电脑补齐。
- 最新独立发布包 **v3.3.1**（不含以上更新）见 [Releases · v3.3.1](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.3.1)
  - `cyber-arena-v3.3.1.zip`：完整发布包，含 8 个 3D 角色模型。解压后运行 `cd cyber-arena && npm start`（需要 Node.js 18 及以上，无需 `npm install`）。挂到答题系统下、用它的账号登录的部署方法见 README 的「外网联机 · 方式三」。
  - `cyber-arena-offline.html`：离线单文件版，双击打开即可人机练习 2V2，不需要服务器；不含 3D 模型，角色显示为全息立牌。
- 上一版 v3.3.0：[Releases · v3.3.0](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.3.0)（每队只能两人、没有观战席；对手和大屏能看到实时算力，揭晓前可以推出对方出牌）
- 更早的 v3.2.1：[Releases · v3.2.1](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.2.1)（没有算力和功能牌，角色是 2.5D 全息立牌）、v3.2.0：[Releases · v3.2.0](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.2.0)（作为服务运行时，日志里会打印管理口令）、v3.1.0：[Releases · v3.1.0](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.1.0)（只能用队伍凭据登录，不能挂在子路径下）
- 也可以克隆本仓库，进入 `cyber-arena-v3/` 后运行 `npm start`。

使用说明、技术栈、版本变化和开发历程见 [`cyber-arena-v3/README.md`](cyber-arena-v3/README.md)。v3.0.0 及更早的版本发布在私有仓库，各版本的变化也记在这份 README 的「版本变化」里。

## 立绘出处

网络攻防卡牌的角色立绘来自网友同人创作，出处和授权说明见 [`cyber-arena-v3/README.md` 的「立绘出处与授权」](cyber-arena-v3/README.md#立绘出处与授权)。

v3.3.0 起的 3D 角色模型**由人工智能生成**：用腾讯混元 3D 按这些立绘生成，游戏画面上也标明了「AI 生成」。生成参数、服务协议和文件校验值见 [`cyber-arena-v3/public/assets/3d/SOURCES.md`](cyber-arena-v3/public/assets/3d/SOURCES.md)。
