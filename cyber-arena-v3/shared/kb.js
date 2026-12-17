/*
 * CYBER ARENA · 攻防知识库（卡牌效果的唯一依据）
 *
 * 每张攻击牌被哪些防御「完全防御」、哪些只能「部分缓解」，全部由本文件的 full / part 决定；
 * 规则引擎、AI、图鉴、复盘讲解都只读这里，改规则只改这一处。
 *
 * 出处：MITRE ATT&CK（T 开头为攻击技术，M 开头为缓解措施）、MITRE ATLAS（AI 系统攻击）、
 *       OWASP Top 10:2021、OWASP Top 10 for LLM Applications 2025、CWE。
 * 案例只收录公开报道过的真实事件；数字均为报道中的约数。
 * 方案书原有 12 张牌（a1–a6、d1–d6）沿用其名称、强度、持续轮数与情景描述。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ArenaKB = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SOURCES = [
    { name: 'MITRE ATT&CK', note: '攻击技术（T）与缓解措施（M）编号', url: 'https://attack.mitre.org/' },
    { name: 'MITRE ATLAS', note: '针对 AI 系统的攻击技术（AML.T）', url: 'https://atlas.mitre.org/' },
    { name: 'OWASP Top 10:2021', note: 'Web 应用十大安全风险', url: 'https://owasp.org/Top10/' },
    { name: 'OWASP Top 10 for LLM Applications 2025', note: '大模型应用十大安全风险', url: 'https://genai.owasp.org/llm-top-10/' },
    { name: 'CWE', note: '软件弱点分类编号', url: 'https://cwe.mitre.org/' },
  ];

  // 攻击所属领域 / 防御所在层面：卡面图标与图鉴分组
  const FAMILY = {
    social: '社会工程',
    net: '网络通信',
    identity: '身份认证',
    web: 'Web 应用',
    endpoint: '终端与恶意代码',
    data: '数据与共享',
    supply: '供应链',
    ai: 'AI 安全',
    people: '人员与流程',
  };

  /* ---------- 攻击 ---------- */
  const ATTACKS = {
    a1: {
      name: '钓鱼诱导', en: 'Phishing', power: 1, family: 'social', cast: 'glm',
      refs: ['ATT&CK T1566 网络钓鱼', 'ATT&CK T1598 钓鱼获取信息'],
      desc: '伪装成学校、平台或熟人发通知，诱导点开链接，或交出账号、验证码等敏感信息。',
      scene: '虚假通知索取敏感信息',
      signs: '催促或威胁；发件域名与官方不一致；要求在聊天或网页里填写验证码。',
      case: '2016 年，美国一位竞选团队主席的邮箱，因一封伪装成谷歌安全提醒的钓鱼邮件被入侵。',
      point: '域名、信息来源、独立官方渠道核验',
      castWhy: '黑猫换上熟人的外衣：冒充学校、平台发通知。',
    },
    a2: {
      name: '明文通信窃听', en: 'Network Sniffing', power: 1, family: 'net', cast: 'kimi',
      refs: ['ATT&CK T1040 网络嗅探', 'ATT&CK T1557 中间人攻击', 'CWE-319 明文传输敏感信息'],
      desc: '在公共 Wi‑Fi 等共享网络里截获未加密的流量，读出其中的密码、Cookie 和聊天内容。',
      scene: '传输内容遭旁观',
      signs: '网址是 http:// 而不是 https://；浏览器提示连接不安全或证书错误。',
      case: '2010 年的浏览器插件 Firesheep，演示了在公共 Wi‑Fi 上一键劫持未加密网站的登录会话，推动大型网站全站启用 HTTPS。',
      point: '正确验证证书的 TLS、传输保密',
      castWhy: '出身「月之暗面」：躲在看不见的地方偷听明文。',
    },
    a3: {
      name: '密码盗用', en: 'Credential Stuffing', power: 2, family: 'identity', cast: 'glm',
      refs: ['ATT&CK T1078 有效账户', 'ATT&CK T1110.004 撞库'],
      desc: '拿其他网站泄露的账号密码来尝试登录（撞库），只要密码被重复使用就能直接进门。',
      scene: '仅凭已泄露密码尝试登录',
      signs: '异地或陌生设备登录提醒；大量账号在短时间内登录失败。',
      case: '2021 年美国 Colonial Pipeline 遭勒索攻击，入口是一个没有启用多因素认证的旧 VPN 账号的泄露密码。',
      point: '独立认证因素、密码泄露的局限',
      castWhy: '拿着别处泄露的钥匙挨个试门，是攻击担当最常用的进门方式。',
    },
    a4: {
      name: '越权访问', en: 'Broken Access Control', power: 2, family: 'web', cast: 'glm',
      refs: ['OWASP A01:2021 访问控制失效', 'CWE-639 通过用户可控的键绕过授权'],
      desc: '改一下网址里的编号或接口参数，就能看到别人的成绩、订单等本无权访问的数据。',
      scene: '普通用户访问无权限资料',
      signs: '网址或请求里出现连续编号，改动后仍能打开别人的记录。',
      case: '2019 年，美国产权保险公司 First American 被曝只要修改文档链接里的编号，就能查看约 8.85 亿份含个人信息的文件。',
      point: '身份认证与访问授权、服务端检查',
      castWhy: '猫耳黑影溜进不该进的房间：改个编号就进去了。',
    },
    a5: {
      name: '共享资料外泄', en: 'Misconfigured Sharing', power: 3, family: 'data', cast: 'kimi',
      refs: ['ATT&CK T1530 云存储中的数据', 'OWASP A01:2021 访问控制失效'],
      desc: '网盘、在线文档或云存储被设成「任何人可查看」，链接流传出去，资料就落到未授权的人手里。',
      scene: '未经授权人员获得共享访问',
      signs: '分享设置为「公开」或「知道链接即可访问」；分享链接长期不过期。',
      case: '2017 年，一家为美国运营商 Verizon 提供客服服务的供应商，把数百万条客户记录放在公开可访问的 Amazon S3 存储桶里。',
      point: '最小权限、授权对象、信息保密',
      castWhy: '立绘指尖停在眼角：偷看一份本不该公开的资料。',
    },
    a6: {
      name: '恶意宏文件', en: 'Malicious Macro', power: 3, family: 'endpoint', cast: 'glm',
      refs: ['ATT&CK T1566.001 鱼叉式钓鱼附件', 'ATT&CK T1204.002 用户执行恶意文件'],
      desc: '附件文档诱导点击「启用内容」，宏代码一运行就下载并执行恶意程序。',
      scene: '诱导执行不可信宏',
      signs: '打开文档后提示「启用编辑」「启用内容」才能查看正文。',
      case: 'Emotet 木马长期借带宏的 Word 附件传播，2021 年 1 月被欧洲刑警组织牵头的多国执法行动摧毁基础设施。',
      point: '文件中的代码执行风险与宏策略',
      castWhy: '手里那本来历不明的黑皮书：一翻开就中招。',
    },
    a7: {
      name: 'SQL 注入', en: 'SQL Injection', power: 2, family: 'web', cast: 'qwen',
      refs: ['OWASP A03:2021 注入', 'CWE-89 SQL 注入', 'ATT&CK T1190 利用面向公众的应用'],
      desc: '把一段 SQL 代码填进登录框或搜索框，程序把它拼进数据库查询，于是能绕过登录或导出整张数据表。',
      scene: '登录框里输入的不是密码而是代码',
      signs: '输入单引号就报数据库错误；搜索结果异常地多。',
      case: '2015 年，英国电信运营商 TalkTalk 的网站因 SQL 注入泄露了约 15.7 万名用户的个人信息，后被英国信息专员办公室罚款 40 万英镑。',
      point: '参数化查询把输入当作数据而不是代码',
      castWhy: '「千问」的问就是查询，SQL 的 Q 正是 Query。',
    },
    a8: {
      name: '弱口令爆破', en: 'Brute Force', power: 1, family: 'identity', cast: 'grok',
      refs: ['ATT&CK T1110 暴力破解', 'ATT&CK T1078.001 默认账户', 'CWE-521 弱密码要求'],
      desc: '用字典或出厂默认密码批量试登录，专挑 123456、admin 这类弱口令和从没改过的默认账号。',
      scene: '设备还在用出厂默认密码',
      signs: '同一账号短时间内大量登录失败；设备后台仍是 admin / admin。',
      case: '2016 年，Mirai 僵尸网络靠约 60 组出厂默认账号密码控制了大量摄像头和路由器，随后对 DNS 服务商 Dyn 发动大规模 DDoS。',
      point: '多因素认证、登录限速与账户锁定',
      castWhy: '扛着 X 形巨斧，正是「暴力」破解。',
    },
    a9: {
      name: 'DDoS 流量攻击', en: 'DDoS', power: 2, family: 'net', cast: 'deepseek',
      // 2V2 持续效果：攻击流量不会自己停，下一轮再 −1；部署「流量清洗与限流」即清除
      linger: { name: '流量冲击', rounds: 1, dmg: 1 },
      refs: ['ATT&CK T1498 网络拒绝服务', 'ATT&CK T1499 终端拒绝服务'],
      desc: '操纵大量被控设备同时发送海量请求，耗尽带宽或服务器资源，让正常用户打不开网站。',
      scene: '选课高峰网站被流量冲垮',
      signs: '流量突然暴涨且来源分散；正常用户大面积超时。',
      case: '2018 年 2 月，GitHub 遭到峰值约 1.35 Tbps 的 memcached 反射放大攻击，借助流量清洗服务在约 10 分钟内恢复。',
      point: '流量清洗、CDN 与限流',
      castWhy: '立绘身后的巨浪：海量请求像潮水一样涌来。',
    },
    a10: {
      name: '跨站脚本 XSS', en: 'Cross-Site Scripting', power: 1, family: 'web', cast: 'gemini',
      refs: ['OWASP A03:2021 注入', 'CWE-79 跨站脚本'],
      desc: '把恶意脚本藏进留言、昵称这类会被别人浏览的内容里，网页原样输出后，脚本就在其他人的浏览器里运行。',
      scene: '留言板里藏了一段脚本',
      signs: '页面上出现本不该有的弹窗；留言内容里带有 <script> 等代码。',
      case: '2005 年，Samy 蠕虫利用 MySpace 的 XSS 漏洞，在约 20 小时内感染了超过 100 万个用户主页。',
      point: '输出编码与内容安全策略（CSP）',
      castWhy: '「双子」：一条留言两副面孔，表面是文字，背后藏着脚本。',
    },
    a11: {
      name: '已知漏洞利用', en: 'Exploit Public-Facing App', power: 2, family: 'web', cast: 'deepseek',
      refs: ['ATT&CK T1190 利用面向公众的应用', 'OWASP A06:2021 易受攻击和过时的组件'],
      desc: '扫描互联网上还没打补丁的服务器，用公开的漏洞利用代码直接拿下系统。',
      scene: '服务器上的组件三年没更新',
      signs: '组件版本落后于安全公告；日志里出现针对已知漏洞的探测请求。',
      case: '2017 年，美国征信机构 Equifax 没有及时修补已公开两个月的 Apache Struts 漏洞（CVE-2017-5638），泄露了约 1.47 亿人的个人信息。',
      point: '补丁与漏洞管理、Web 应用防火墙',
      castWhy: '「深度求索」：在全网深挖还没打补丁的服务器。',
    },
    a12: {
      name: '勒索软件', en: 'Ransomware', power: 3, family: 'endpoint', cast: 'grok',
      // 2V2 持续效果：文件被加密、备份被删（T1486 / T1490），之后 2 轮各 −1，部署「离线备份」恢复即清除
      linger: { name: '文件加密', rounds: 2, dmg: 1 },
      refs: ['ATT&CK T1486 加密数据以造成影响', 'ATT&CK T1490 阻止系统恢复'],
      desc: '加密文件并索要赎金，常顺手删除本机的卷影副本等备份，让受害者没法自己恢复。',
      scene: '实验数据被加密，弹窗索要赎金',
      signs: '文件扩展名被批量改写；桌面出现勒索说明。',
      case: '2017 年 5 月，WannaCry 利用微软 3 月已发布补丁（MS17-010）的 SMB 漏洞快速蔓延，波及 150 多个国家的大量机构。',
      point: '离线备份、补丁与终端防护',
      castWhy: '蝙蝠翼哥特装的反派气场：锁住文件，开价赎金。',
    },
    a13: {
      name: '供应链投毒', en: 'Supply Chain Compromise', power: 3, family: 'supply', cast: 'glm',
      // 2V2 持续效果：后门随正常更新进门后潜伏下来，之后 2 轮各 −1，部署「来源与完整性校验」换掉被投毒的组件即清除
      linger: { name: '后门潜伏', rounds: 2, dmg: 1 },
      refs: ['ATT&CK T1195 供应链入侵', 'OWASP A08:2021 软件和数据完整性故障'],
      desc: '不直接攻击你，而是在你信任的软件更新、开源依赖或第三方组件里植入后门，随正常更新一起进门。',
      scene: '常用开源组件的新版本被植入后门',
      signs: '依赖包突然更换维护者；新版本带有来历不明的二进制文件。',
      case: '2024 年 3 月，一名开发者在排查 SSH 登录变慢时，意外发现开源压缩库 XZ Utils 被植入后门（CVE-2024-3094）。',
      point: '来源与完整性校验、软件物料清单（SBOM）',
      castWhy: '把东西夹带进别人信任的更新包，随正常更新一起进门。',
    },
    a14: {
      name: '提示词注入', en: 'Prompt Injection', power: 2, family: 'ai', cast: 'qwen',
      refs: ['OWASP LLM01:2025 提示词注入', 'ATLAS AML.T0051 LLM 提示词注入'],
      desc: '在网页、邮件或文档里藏一段指令，AI 助手读到时把它当成命令执行，比如泄露对话或调用不该用的工具。',
      scene: 'AI 助手读网页时被藏在里面的指令带偏',
      signs: '外部内容里夹带「忽略之前的指令」之类的话；AI 突然执行了你没要求的操作。',
      case: '2023 年 2 月，有学生用一句「忽略之前的指令」，让必应聊天（Bing Chat）说出了内部代号「Sydney」和隐藏的系统提示词。',
      point: '最小权限、人工确认、隔离不可信输入',
      castWhy: '同样在「问」上做手脚：把指令藏进 AI 要读的内容里。',
    },
    a15: {
      name: '敏感信息泄露', en: 'Sensitive Info Disclosure', power: 2, family: 'ai', cast: 'glm',
      refs: ['OWASP LLM02:2025 敏感信息泄露', 'CWE-200 向未授权者暴露敏感信息'],
      desc: '把源代码、个人信息或内部资料直接贴给公共 AI 服务，或让 AI 在回答里带出上下文中的隐私。',
      scene: '把内部资料贴进公共 AI 求助',
      signs: '对话里出现身份证号、密钥或未公开的代码。',
      case: '2023 年，三星员工把内部源代码粘贴进 ChatGPT 求助，三星随后限制员工在公司设备上使用生成式 AI。',
      point: '数据脱敏、防泄漏策略与使用规范',
      castWhy: '不用破门，等你自己把资料贴出去。',
    },
    a16: {
      name: '训练数据投毒', en: 'Data Poisoning', power: 3, family: 'ai', cast: 'glm',
      refs: ['OWASP LLM04:2025 数据与模型投毒', 'ATLAS AML.T0020 投毒训练数据'],
      desc: '往模型要学习的数据里掺进精心构造的样本，让模型学到错误规律，甚至埋下只在特定触发词下出现的后门。',
      scene: '模型从被污染的数据里学坏了',
      signs: '模型对特定词语给出离谱回答；训练数据来源无法追溯。',
      case: '2016 年，微软聊天机器人 Tay 上线后被大量网友刻意「教坏」，不到一天就发出大量冒犯性推文，被紧急下线。',
      point: '数据来源校验、数据版本可回滚',
      castWhy: '往模型的课本里偷偷夹进错页。',
    },
  };

  /* ---------- 防御 ---------- */
  // full：完全防御（攻击无效，防御方 +1）；part：部分缓解（伤害 −1，不加分）。dur 2 = 成功防御后持续到下一轮。
  const DEFENSES = {
    d1: {
      name: '独立身份核验', en: 'Out-of-band Verification', dur: 1, family: 'people', cast: 'doubao',
      refs: ['ATT&CK M1017 用户培训（识别社会工程）'],
      desc: '不点通知里的链接、不回拨通知里的号码，改用官网、官方 App 或已知电话，独立确认信息来源。',
      limit: '只对需要「确认来源」的骗局有效；看不出伪装、或嫌麻烦跳过核验时就会失效。',
      full: ['a1'], part: ['a6'],
      castWhy: '最亲切的向导提醒你：先去官网或官方电话核实。',
    },
    d2: {
      name: 'TLS 加密传输', en: 'TLS / HTTPS', dur: 2, family: 'net', cast: 'gemini',
      refs: ['ATT&CK M1041 加密敏感信息'],
      desc: '用正确验证证书的 TLS（HTTPS）加密传输，流量即使被截获，旁人也读不出内容、改不了数据。',
      limit: 'TLS 只保护传输过程，不能证明网站本身可信，也保护不了服务器上已经存着的数据。',
      full: ['a2'], part: [],
      castWhy: '谷歌 Chrome 从 2018 年起把所有 http 网站标为「不安全」，推动全网改用 HTTPS。',
    },
    d3: {
      name: '多因素认证', en: 'MFA', dur: 2, family: 'identity', cast: 'gemini',
      refs: ['ATT&CK M1032 多因素认证'],
      desc: '登录时除了密码，还要验证手机动态码、安全密钥等独立因素；只偷到密码登不进来。',
      limit: '短信和动态码仍可能被实时钓鱼转发；基于 FIDO2 的安全密钥抗钓鱼能力更强。',
      full: ['a3', 'a8'], part: [],
      castWhy: '「双子」就是双因素：密码之外还要第二重验证。',
    },
    d4: {
      name: '服务端权限校验', en: 'Server-side Access Control', dur: 2, family: 'web', cast: 'gpt',
      refs: ['OWASP A01:2021 预防：默认拒绝、在服务端强制校验'],
      desc: '每次请求都在服务器上检查「这个人能不能访问这条数据」，默认拒绝，不靠前端隐藏按钮。',
      limit: '漏校验一个接口就会留下越权口子，需要代码审查和测试配合。',
      full: ['a4'], part: ['a14'],
      castWhy: '白龙守门：每一次请求都要在服务器上验明权限。',
    },
    d5: {
      name: '关闭不当共享', en: 'Restrict Sharing', dur: 1, family: 'data', cast: 'wenxin',
      refs: ['ATT&CK M1022 限制文件和目录权限', 'ATT&CK M1018 用户账户管理'],
      desc: '把「任何人可查看」改为指定人员，定期清理过期分享链接，按最小权限授权。',
      limit: '关闭共享只能挡住之后的访问，撤不回已经被下载或转发的资料。',
      full: ['a5'], part: ['a15'],
      castWhy: '藏书只借给登记过的人：分享前先看清授权对象。',
    },
    d6: {
      name: '阻止不可信宏执行', en: 'Block Untrusted Macros', dur: 1, family: 'endpoint', cast: 'gpt',
      refs: ['ATT&CK M1042 禁用或移除功能', 'ATT&CK M1038 执行防护'],
      desc: '用策略默认禁止来自互联网的文档运行宏，只放行签名可信的宏。微软 Office 自 2022 年起默认阻止互联网文件中的 VBA 宏。',
      limit: '只挡住宏这一种执行方式，攻击者可能换用其他文件类型或诱导手段。',
      full: ['a6'], part: ['a12'],
      castWhy: '白龙守门：来路不明的宏一律不放行。',
    },
    d7: {
      name: '参数化查询', en: 'Parameterized Queries', dur: 2, family: 'web', cast: 'claude',
      refs: ['OWASP A03:2021 预防：参数化查询', 'CWE-89'],
      desc: '用预编译语句把 SQL 结构和用户输入分开交给数据库，输入只会被当作数据，不会被当成代码执行。',
      limit: '表名、排序字段等无法参数化的部分，仍要用白名单校验。',
      full: ['a7'], part: [],
      castWhy: '手捧规则书：语句结构先写定，输入只当数据，不当命令。',
    },
    d8: {
      name: 'Web 应用防火墙', en: 'WAF', dur: 1, family: 'net', cast: 'grok',
      stand: 2, // 2V2：部署后在本队服务器前立起防火墙，护住两条线路，本轮和下一轮都在（只缓解）；经典赛制不用
      refs: ['ATT&CK M1050 漏洞利用防护（含 Web 应用防火墙）'],
      desc: '在网站前面按规则拦下常见攻击特征和异常请求，为来不及修复的漏洞争取时间（虚拟补丁）。',
      limit: '规则可能被变形绕过，只能缓解，代替不了修好代码本身。',
      full: [], part: ['a7', 'a9', 'a10', 'a11'],
      castWhy: '扛着巨斧把守大门：可疑请求先拦下，伪装得好的仍可能混过去。',
    },
    d9: {
      name: '离线备份', en: 'Offline Backup', dur: 1, family: 'data', cast: 'wenxin',
      refs: ['ATT&CK M1053 数据备份'],
      desc: '定期把重要数据备份到与生产网络隔离的离线或不可篡改介质上，并演练恢复。',
      limit: '备份保证「数据还在」，挡不住数据被窃取后的公开勒索。',
      full: ['a12'], part: ['a16'],
      castWhy: '执笔捧卷、典籍存档：先有备份，才谈得上恢复。',
    },
    d10: {
      name: '流量清洗与限流', en: 'Scrubbing & Rate Limit', dur: 1, family: 'net', cast: 'qwen',
      refs: ['ATT&CK M1037 过滤网络流量'],
      desc: '由运营商或 CDN 的清洗中心过滤攻击流量，并给登录等接口限速，超过阈值就暂时锁定或要求验证。',
      limit: '清洗能力有上限；限流也可能误伤高峰期的正常用户。',
      full: ['a9'], part: ['a8'],
      castWhy: '出身云厂商阿里云：洪峰先过清洗中心，再按阈值放行。',
    },
    d11: {
      name: '补丁与漏洞管理', en: 'Patch Management', dur: 2, family: 'endpoint', cast: 'kimi',
      refs: ['ATT&CK M1051 更新软件', 'ATT&CK M1016 漏洞扫描'],
      desc: '持续扫描服务器和依赖里的已知漏洞，按风险及时安装安全补丁。',
      limit: '补丁发布前的零日漏洞仍是盲区，需要其他防线兜底。',
      full: ['a11'], part: ['a12', 'a13'],
      castWhy: '照见暗面：把服务器里没人注意的旧漏洞找出来补上。',
    },
    d12: {
      name: '输出编码与 CSP', en: 'Output Encoding & CSP', dur: 2, family: 'web', cast: 'gpt',
      refs: ['OWASP 跨站脚本防御速查表', 'CWE-79'],
      desc: '按输出位置对用户内容转义后再显示，并用内容安全策略（CSP）限制页面能运行哪些脚本。',
      limit: 'CSP 配置过宽（例如允许内联脚本）会大大削弱效果。',
      full: ['a10'], part: [],
      castWhy: '白龙守门：页面上能运行哪些脚本，由她说了算。',
    },
    d13: {
      name: '来源与完整性校验', en: 'Provenance & Integrity', dur: 2, family: 'supply', cast: 'deepseek',
      refs: ['OWASP A08:2021 预防：数字签名与可信仓库', 'OWASP CycloneDX 软件物料清单'],
      desc: '只从可信源获取更新和依赖，校验数字签名与哈希，用软件物料清单（SBOM）记下每个组件的来源和版本。',
      limit: '如果可信源本身被攻破、签名密钥被盗，校验也会被骗过。',
      full: ['a13'], part: ['a16'],
      castWhy: '以开放模型权重著称：开源讲究每个组件都查得到来源。',
    },
    d14: {
      name: '隔离不可信输入', en: 'Segregate Untrusted Input', dur: 1, family: 'ai', cast: 'gpt',
      refs: ['OWASP LLM01:2025 缓解：隔离并标记外部内容、过滤输入输出'],
      desc: '把网页、邮件等外部内容与系统指令分开标记，对 AI 的输入和输出做过滤与格式校验。',
      limit: '目前还没有能彻底杜绝提示词注入的方法，过滤只能降低成功率。',
      full: [], part: ['a14', 'a15'],
      castWhy: 'OpenAI 在 2024 年提出「指令层级」训练方法，让模型优先服从系统指令、区分外部内容。',
    },
    d15: {
      name: '最小权限与人工确认', en: 'Least Privilege & Approval', dur: 2, family: 'ai', cast: 'claude',
      refs: ['OWASP LLM06:2025 过度代理 缓解：最小权限、高风险操作人工批准'],
      desc: '只给 AI 助手完成任务所需的最少工具和权限；转账、删除、外发等高风险操作必须由人确认。',
      limit: '确认弹窗太多会让人习惯性点「同意」，只在真正高风险时打断才有效。',
      full: ['a14'], part: [],
      castWhy: '照「宪法」办事：只拿需要的权限，高风险操作先问人。',
    },
    d16: {
      name: '数据脱敏与防泄漏', en: 'Masking & DLP', dur: 2, family: 'data', cast: 'gpt',
      refs: ['ATT&CK M1057 数据防泄漏', 'OWASP LLM02:2025 缓解：数据清洗与脱敏'],
      desc: '数据离开系统前识别并遮盖身份证号、源代码等敏感内容；用防泄漏（DLP）策略拦下向外部 AI 服务上传机密。',
      limit: '规则只认识已知格式，换个说法描述的机密仍可能漏出去。',
      full: ['a15'], part: ['a5'],
      castWhy: '巨龙守着宝库：机密数据不许带出门。',
    },
  };

  /* ---------- 锦囊（方案书 t1–t3，扩展卡池新增 t4） ---------- */
  const TRICKS = {
    t1: { name: '情报侦察', desc: '随机查看对手一张防御手牌', cond: '对手至少有 1 张防御手牌', cast: 'kimi' },
    t2: { name: '资源交换', desc: '选择己方一张防御牌，与对手随机一张防御牌交换', cond: '双方至少各有 1 张防御手牌', cast: 'deepseek' },
    t3: { name: '应急恢复', desc: '从己方可恢复弃牌区取回一张防御牌', cond: '可恢复弃牌区至少有 1 张防御牌', cast: 'wenxin' },
    t4: { name: '威胁情报', desc: '随机查看对手一张攻击手牌', cond: '对手至少有 1 张攻击手牌', cast: 'qwen' },
  };

  /* ---------- 卡池 ---------- */
  // classic：方案书原始 12 张，发牌完全随机；extended / ai：扩展卡池，发牌时保证防御候选里至少有对应的解法
  const POOLS = {
    classic: { name: '方案书经典', note: '方案书原有 6 攻 6 防 3 锦囊', normal: ['a1', 'a2', 'a3', 'a4'], high: ['a5', 'a6'], def: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'], trk: ['t1', 't2', 't3'], assist: false },
    extended: { name: '扩展卡池', note: '加入 Web、网络、终端、供应链攻防', normal: ['a1', 'a2', 'a3', 'a4', 'a7', 'a8', 'a9', 'a10', 'a11'], high: ['a5', 'a6', 'a12', 'a13'], def: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9', 'd10', 'd11', 'd12', 'd13'], trk: ['t1', 't2', 't3', 't4'], assist: true },
    ai: { name: '扩展 + AI 安全', note: '再加入提示词注入、敏感信息泄露、数据投毒', normal: ['a1', 'a2', 'a3', 'a4', 'a7', 'a8', 'a9', 'a10', 'a11', 'a14', 'a15'], high: ['a5', 'a6', 'a12', 'a13', 'a16'], def: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9', 'd10', 'd11', 'd12', 'd13', 'd14', 'd15', 'd16'], trk: ['t1', 't2', 't3', 't4'], assist: true },
  };

  /* ---------- AI 角色（立绘来自用户提供的「AI 娘形象对照图」） ---------- */
  // 每张攻击 / 防御牌的 cast 是主理这张牌的角色，castWhy 是这样安排的理由（立绘特征或公开为人所知的特点）
  // 立绘区域为原图像素坐标：face 正方形头像 [x, y, 边长]，bust 半身像 [x, y, 宽, 高]，panel 原图整格
  const SHEET = { src: 'assets/ai-cast.webp', w: 941, h: 1672, credit: '抖音号 Mao920_YH_02', note: 'AI 角色形象取自网友同人作品，与各模型公司无关，仅用于社团教学活动。' };
  const CAST = {
    glm: { name: 'GLM', org: '智谱', role: '攻击担当 · 进攻型指挥官', face: [618, 740, 170], bust: [598, 708, 210, 280], panel: [479, 708, 448, 288], why: '黑衣猫耳、手捧黑皮书，按策划设定是攻击担当：潜入、伪装、夹带类攻击都由她出手。' },
    gpt: { name: 'GPT', org: 'OpenAI', role: '防御担当 · 防守型指挥官', face: [165, 145, 170], bust: [145, 98, 210, 280], panel: [13, 98, 449, 292], why: '白龙角与龙翼的守护者，按策划设定是防御担当。OpenAI 在 2024 年提出「指令层级」训练方法，让模型优先服从系统指令、抵御提示词注入。' },
    gemini: { name: 'Gemini', org: 'Google', role: '攻守兼备 · 均衡型指挥官', face: [171, 422, 170], bust: [171, 406, 210, 280], panel: [13, 406, 449, 286], why: 'Gemini 意为「双子」：一张攻击、两张防御，攻守兼备；双因素认证也由她把关。' },
    claude: { name: 'Claude', org: 'Anthropic', role: '知识讲解 · 规则防线', face: [633, 118, 170], bust: [633, 98, 210, 280], panel: [479, 98, 448, 292], why: '立绘手捧书本、身后是书架；Anthropic 用一份写明原则的「宪法」训练 Claude。图鉴和复盘由她讲解，「按规矩办事」的两张防御牌也归她。' },
    kimi: { name: 'Kimi', org: '月之暗面', role: '暗处侦察', face: [633, 1050, 170], bust: [613, 1013, 210, 280], panel: [479, 1013, 448, 289], why: '出身「月之暗面」，专看藏在暗处的东西：窃听、偷看外泄资料，也负责把没人注意的旧漏洞找出来；锦囊「情报侦察」随机查看对手一张防御牌。' },
    qwen: { name: 'Qwen', org: '阿里云 · 通义千问', role: '注入与清洗', face: [170, 1062, 170], bust: [150, 1013, 210, 280], panel: [13, 1013, 449, 289], why: '「千问」的问就是查询：两种注入攻击由她出手；出身云厂商阿里云，也负责流量清洗；锦囊「威胁情报」多方打听，摸清对手手里的攻击牌。' },
    deepseek: { name: 'DeepSeek', org: '深度求索', role: '洪流与开源', face: [206, 732, 170], bust: [206, 708, 210, 280], panel: [13, 708, 449, 288], why: '立绘身后是巨浪与鲸尾：DDoS 洪流和全网漏洞扫描由她出手；以开放模型权重著称，开源讲究互通有无、来源可查，所以也负责来源校验和锦囊「资源交换」。' },
    wenxin: { name: '文心一言', org: '百度', role: '存档与恢复', face: [181, 1356, 170], bust: [181, 1318, 207, 276], panel: [13, 1318, 449, 337], why: '立绘执笔捧卷、仙鹤相伴，管的是典籍存档：离线备份、借阅授权，锦囊「应急恢复」从存档里把用过的防御牌复原回来。' },
    grok: { name: 'Grok', org: 'xAI', role: '暴力与断网', face: [630, 442, 170], bust: [610, 406, 210, 280], panel: [479, 406, 448, 286], why: '手持 X 形巨斧、一身蝙蝠翼哥特装：暴力破解和勒索软件由她出手，也扛着斧头把守 Web 应用防火墙；紧急断网用可用性换安全，每场只能挥一次。' },
    doubao: { name: '豆包', org: '字节跳动', role: '现场向导 · 身份核验', face: [633, 1342, 170], bust: [613, 1318, 207, 276], panel: [479, 1318, 448, 337], why: '圆滚滚的吉祥物：连接服务器、排队匹配对手时陪你等待，也提醒你先用官方渠道核实身份。' },
  };
  const CAST_ORDER = ['glm', 'gpt', 'gemini', 'claude', 'kimi', 'qwen', 'deepseek', 'wenxin', 'grok', 'doubao'];

  return { SOURCES, FAMILY, ATTACKS, DEFENSES, TRICKS, POOLS, SHEET, CAST, CAST_ORDER };
});
