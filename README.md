# decoding · 网络攻防战

本仓库收录两个网络攻防活动项目，各放在一个文件夹里。

| 文件夹 | 项目 | 说明 |
| --- | --- | --- |
| [`cyber-arena-v3/`](cyber-arena-v3/) | **CYBER ARENA · 网络攻防卡牌联机对战平台 v3.2.1**：2V2 组队「保卫服务器」、抽卡三选一、攻防知识库判定、2.5D 全息立牌；选手端、大屏、后台；可以挂在答题系统网站下作为一个入口，用答题系统的账号登录、组队；Node.js 服务，没有第三方依赖 | 当前版本 |
| [`cyber-arena/`](cyber-arena/) | **CyberArena · 网络安全知识竞技答题系统**：扫码注册、组队答题，主持人逐题控制，评委给主观题打分，大屏实时投放；Node.js + SQLite | 2026-11-30 上传，保持原样 |

## 下载（网络攻防卡牌）

- 在线入口：<https://decoding.nanocamp.club/card/>。这是答题系统网站上的 2V2 入口，用答题系统的账号和密码登录，不用下载。
- 最新版 **v3.2.1**：[Releases · v3.2.1](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.2.1)
  - `cyber-arena-v3.2.1.zip`：完整发布包。解压后运行 `cd cyber-arena && npm start`（需要 Node.js 18 及以上，无需 `npm install`）。挂到答题系统下、用它的账号登录的部署方法见 README 的「外网联机 · 方式三」。
  - `cyber-arena-offline.html`：离线单文件版，双击打开即可人机练习 2V2，不需要服务器。
- 上一版 v3.2.0：[Releases · v3.2.0](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.2.0)（作为服务运行时，日志里会打印管理口令）
- 更早的 v3.1.0：[Releases · v3.1.0](https://github.com/CSU-InnOSeed/decoding/releases/tag/v3.1.0)（只能用队伍凭据登录，不能挂在子路径下）
- 也可以克隆本仓库，进入 `cyber-arena-v3/` 后运行 `npm start`。

使用说明、技术栈、版本变化和开发历程见 [`cyber-arena-v3/README.md`](cyber-arena-v3/README.md)。v3.0.0 及更早的版本发布在私有仓库，各版本的变化也记在这份 README 的「版本变化」里。

## 立绘出处

网络攻防卡牌的角色立绘来自网友同人创作，出处和授权说明见 [`cyber-arena-v3/README.md` 的「立绘出处与授权」](cyber-arena-v3/README.md#立绘出处与授权)。
