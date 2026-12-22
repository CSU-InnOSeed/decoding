(()=>{
'use strict';
const $=s=>document.querySelector(s), {chapters,all,short}=Lessons, {CARDS:cards,eff}=ArenaEngine;
const phrases=['未能防御','部分缓解','完全防御'], steps=['案例','攻击牌','防御牌','对比','复盘'];
const sceneNames={a1:'奖学金通知',a2:'校园网查分',a3:'陌生登录请求',a4:'奖助申请档案',a5:'班级报名表',a6:'期末复习附件',a7:'二手市场搜索框',a8:'社团邮箱',a9:'选课高峰',a10:'社团留言板',a11:'实验室软件维护',a12:'实验记录',a13:'建模插件更新',a14:'AI 网页摘要',a15:'志愿者排班',a16:'智能问答项目'};
const guides={fox:'玄夜知狐',dragon:'白龙司书',moon:'月律奏者',sun:'暖阳学者',star:'幻星灵猫',tide:'深海女仆',fan:'青岚雅士',crown:'黑曜公主'};
const path={left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',down:'M5 9l7 7 7-7',arrow:'M4 12h16m-7-7 7 7-7 7',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',screen:'M2 4h20v13H2zM12 17v4m-4 0h8',join:'M4 3h6v6H4zM15 3h6v6h-6zM4 14h6v6H4zM15 14h3v3h3v4h-4m-3 0v-3',expand:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',mail:'M2 5h20v14H2zM2 6l10 7 10-7',close:'M5 5l14 14M19 5 5 19',check:'M4 12l5 5L20 6',menu:'M3 5h18M3 12h18M3 19h18',home:'M3 10l9-7 9 7v11h-7v-7h-4v7H3z'};
const ic=n=>`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="${path[n]}"/></svg>`;
const btn=(act,txt,cls='btn',disabled=false)=>`<button class="${cls}" data-act="${act}" ${disabled?'disabled':''}>${txt}</button>`;
const pad=n=>String(n).padStart(2,'0'), letter=i=>'ABC'[i];
const picture=n=>window.lessonImages?.[n]||'assets/chars/'+n+'-front.webp';
const offline=location.protocol==='file:'||!!window.lessonImages;
const params=new URLSearchParams(location.search), box=$('#box'), stage=$('#stage');
function read(key,fallback){try{return JSON.parse(localStorage.getItem('ca.lesson.'+key))??fallback}catch{return fallback}}
function save(key,val){try{localStorage.setItem('ca.lesson.'+key,JSON.stringify(val))}catch{}}
let fast=false,id='a1',step=0,mode='self',live=null,selected=-1,question=-1,show=false,done=new Set(read('done',[])),doneScreen=false;
let timer,atlasId,atlasDef,roomTimer,renderId=0,syncing=false;
const current=()=>all.find(x=>x.id===id), list=()=>fast?all.filter(x=>short.includes(x.id)):all;
const idx=()=>list().findIndex(x=>x.id===id);
const myCard=()=>current().cards[selected]||best(current());
function best(item){return item.cards.slice().sort((a,b)=>eff(b,item.id)-eff(a,item.id))[0]}
function toast(msg){clearTimeout(timer);$('#toast').textContent=msg;timer=setTimeout(()=>$('#toast').textContent='',3200)}
function popup(title,html,css=''){
  box.className=css;box.innerHTML=`<div class="between pophead"><h2>${title}</h2>${btn('close',ic('close')+'<span class="sr">关闭</span>','tool square')}</div>${html}`;
  if(!box.open)box.showModal();box.scrollTop=0;
}
function sidebar(){
  const items=list(),completed=items.filter(x=>done.has(x.id)).length;
  return `<div><div class="spread"><strong>课程目录</strong><span class="stat"><b>${pad(idx()+1)}</b> / ${items.length}</span></div><div class="progress"><div style="width:${100*(idx()+1)/items.length}%"></div></div></div>
    <div class="toggle">${['完整 · 25 分','精简 · 10 分'].map((n,i)=>btn('speed:'+i,n,fast===!!i?'on':'')).join('')}</div>
    <div class="chapters">${chapters.map((title,c)=>{
      const rows=items.filter(x=>x.chapter===c),open=current().chapter===c;
      return `<div>${btn('go:'+rows[0].id,`<i class="num">${pad(c+1)}</i>${title}${ic(open?'down':'right')}`,'chapter '+(open?'is':''))}
      ${open?`<div class="sublist">${rows.map(x=>btn('go:'+x.id,(done.has(x.id)?'✓ ':'')+sceneNames[x.id],'subitem '+(x.id===id?'is':''))).join('')}</div>`:''}</div>`
    }).join('')}</div>
    <div class="tail"><small class="light" style="text-align:center">已学完 ${completed} / ${items.length} 个案例</small>${btn('atlas',ic('grid')+'攻防关系总览','quick')}${'<a href="'+(offline?'#home':'../index.html')+'" class="back">'+ic('home')+'返回活动选择</a>'}</div>`
}
function header(){
  const tools=$('#tools');
  tools.innerHTML=btn('menu',ic('menu')+'<span class="sr">目录</span>','tool square compact')+
    (mode==='guest'?btn('quit','退出互动','tool'):live?btn('invite',ic('join')+'互动码 '+live.code,'tool lit')+btn('quit','结束互动','tool'):btn('modes',ic(mode==='self'?'book':'screen')+(mode==='self'?'自主学习':'主持讲解')+ic('down'),'tool lit')+
    (!offline?btn(mode==='self'?'join':'start',ic('join')+(mode==='self'?'加入互动':'开启互动'),'tool liveTool'):''))+
    (document.fullscreenEnabled?btn('full',ic('expand')+'<span class="sr">切换全屏</span>','tool square fullscreen'):'');
  $('#aside').innerHTML=sidebar();
}
function portrait(x){
  return `<div class="portrait"><div class="ghost">${pad(idx()+1)}</div><div class="orbit"></div><div class="orbit inner"></div>
  <div class="particles">${Array.from({length:25},(_,i)=>`<i style="left:${(i*47+9)%97}%;top:${(i*29+5)%94}%;animation-delay:-${i*.34}s"></i>`).join('')}</div>
  <div class="figure"><img src="${picture(x.hero)}" alt="${guides[x.hero]}"></div>
  <div class="caption"><span class="pill">讲解员</span><b>${guides[x.hero]}</b><small>${x.hero.toUpperCase()}　/　AI 生成角色</small></div></div>`
}
function choices(options,correct,defense=false){
  const chosen=defense?selected:question;
  return `<div class="choices ${defense?'hand':''}">${options.map((opt,i)=>{
    const active=chosen===i;
    const right=defense?eff(opt,id)===eff(best(current()),id):i===correct;
    let cls=active?' picked':'';
    if(show&&!defense)cls=right?' good':active?' bad':'';
    const text=defense?`<span class="dIcon">${CARD_ICONS[opt]}</span><b>${cards[opt].name}</b><span class="hint">${cards[opt].desc}</span>`:opt;
    return btn('choose:'+i,`<span class="meter"></span><i>${letter(i)}</i>${text}<span class="pct">${!defense&&show&&right?ic('check'):active?'已选':''}</span>`,'choice'+cls,show||mode==='host'&&!!live)
  }).join('')}</div>`
}
const exhibits={
  a1:['校资助中心 · 短信','你的奖学金资料尚未完善，请于今天 18:00 前完成身份验证，逾期将取消申请资格。'],
  a2:['浏览器提醒','连接不安全。你在此页面填写的信息可能被他人看到。'],
  a3:['统一身份认证','刚刚有一台新设备尝试登录你的账号。是你本人操作吗？'],
  a4:['申请人信息','登录账号为阿宁，材料列表中却多了一份其他申请人的收入证明。'],
  a5:['网盘 · 当前权限','任何获得链接的人均可查看，链接长期有效。'],
  a6:['复习资料 · 文档提示','内容暂时无法显示，请先启用宏，再查看期末复习提纲。'],
  a7:['测试记录','检索词是“单车”，页面却返回了无关商品的订单和买家资料。'],
  a8:['社团邮箱 · 安全提醒','凌晨 02:13 至 02:18，出现 126 次登录失败。'],
  a9:['教务平台 · 值班记录','选课请求持续超时。大量异常访问正在挤占正常用户的连接。'],
  a10:['社团留言板 · 突然弹窗','登录已过期，请再次输入校园账号和密码，继续查看招新信息。'],
  a11:['软件厂商 · 安全公告','当前版本存在已知安全缺陷，修复版已发布，请尽快更新。'],
  a12:['实验室电脑 · 桌面留言','文件已被加密。如需恢复，请按要求支付赎金。'],
  a13:['建模社 · 群消息','新版插件我已经打包好了，直接用群里的安装包，省得大家去官网找。'],
  a14:['AI 助手 · 权限申请','请求读取私人文件并发送到外部邮箱。是否允许？'],
  a15:['待上传的报名表','姓名、可用时段、身份证号、联系电话、家庭住址，共 5 列。'],
  a16:['版本对照 · 同一道问题','旧版提供校方公布的号码。新版连续三次给出另一个陌生号码。']
};
function story(x){
  const [source,msg]=exhibits[id];
  return `${portrait(x)}<section class="story caseStory"><h2>${x.headline.replace('|','<em>')}</em></h2>
  <span class="mobileGuide">AI 讲解员 · ${guides[x.hero]}</span>
  <p class="lead">${x.start}</p>
  <div class="message"><div class="row"><span class="ico">${ic('mail')}</span>${source}<small>模拟案例</small></div>
  <p>${msg.replace('18:00','<mark>18:00</mark>')}</p></div>
  <p class="turn">${x.turn}</p>
  <div class="coming">${ic('arrow')} 这件事对应哪张攻击牌？</div></section>`
}
function quiz(x){
  return `<div class="middle drill"><div class="kicker">课后练习　/　${sceneNames[id]}</div><h2>遇到这种情况，你会怎么做？</h2>
  <p>${x.message}</p>${choices(x.answers,x.correct)}
  ${show?`<div class="feedback"><b>建议选 ${letter(x.correct)}　</b>${x.why}</div>`:''}</div>`
}
function card(k,def=false){
  const t=cards[k];
  return `<article class="battlecard ${def?'blue':''}"><div class="between"><strong>${def?'防御':'攻击'}牌</strong><span>${k.toUpperCase().replace(/(\d+)$/,n=>'-'+pad(n))}</span></div>
  <div class="symbol">${CARD_ICONS[k]}</div><h3>${t.name}</h3><small>${t.en}</small>
  <div class="power">${def?'持续 '+t.dur+' 轮':'攻击强度 '+ '◆'.repeat(t.power)+'◇'.repeat(3-t.power)}</div></article>`
}
function attack(x,a){
  return `<div class="pair reveal casePair"><div class="showcard">${card(id)}</div><article class="explain">
    <div class="kicker red">攻击牌　/　${ArenaKB.FAMILY[a.family]}</div><h2>${a.name}</h2>
    <p>${a.desc}</p><h3>回到「${sceneNames[id]}」</h3><p>${x.mechanism}</p>
    <div class="callout clue"><strong>从哪里看出风险？</strong><p>${x.signal}</p></div></article></div>`
}
function defend(x,a){
  const key=best(x),d=cards[key];
  return `<div class="pair reveal casePair safeguard"><div class="showcard">${card(key,true)}</div><article class="explain">
    <div class="kicker">防御牌　/　应对${a.name}</div><h2>${d.name}</h2>
    <p>${d.desc}</p><h3>${sceneNames[id]} · 具体怎么做？</h3>
    <ol class="actions">${x.actions.map((t,i)=>`<li><span>${pad(i+1)}</span>${t}</li>`).join('')}</ol>
    <div class="caution">${eff(key,id)===1?'这张牌只能部分缓解风险。':''}${x.compare[x.cards.indexOf(key)]}</div></article></div>`
}
function hand(x,a){
  return `<div class="middle"><div class="prompt"><div class="kicker red">${CARD_ICONS[id]}　对方打出 · ${a.name}</div><h2>你会打出哪张防御牌？</h2><p>${a.scene}。选择一张你认为最有效的牌。</p></div>
  ${choices(x.cards,null,true)}<p class="statusline" id="defnote">${mode==='host'&&live?'等待同学投票，揭晓时演示得票最高的选择':selected<0?'选定后可以更换，揭晓时查看三张牌的效果。':'已选 '+cards[myCard()].name}</p></div>`
}
function battle(x,a){
  const d=myCard(),r=eff(d,id),top=best(x),score=eff(top,id);
  return `<div class="middle duel"><div class="arena">${card(id)}
    <div class="clash result${r}"><div class="beam"></div><div class="vs">VS</div><div class="burst"></div>
    <span class="kicker">游戏判定</span><h2>${phrases[r]}</h2>
    <small>${score<2?'本例没有完全防御牌':mode==='guest'?'跟随主持人对比':'切换下方卡牌看区别'}</small></div>${card(d,true)}</div>
    <div class="compare">${x.cards.map((k,i)=>btn('compare:'+i,`<span>${letter(i)}　${cards[k].name}</span><b class="result${eff(k,id)}">${phrases[eff(k,id)]}</b>`,'option '+(d===k?'active':''),mode==='guest')).join('')}</div>
    <div class="feedback"><b>${sceneNames[id]}　</b>${x.compare[x.cards.indexOf(d)]}${r<score?' 这里更适合用「'+cards[top].name+'」。':''}</div></div>`
}
function summary(x,a){
  return `<div class="middle summary"><div class="kicker">${a.name}　→　${cards[best(x)].name}</div><h2>${x.take}</h2>
    <div class="two"><article><h3>${sceneNames[id]} · 后续处置</h3><p>${x.after}</p></article><article><h3>牌库中的相关案例</h3><p>${a.case}</p></article></div>
    <div class="refs">牌库知识出处　${a.refs.join('　·　')}</div>
    <div class="row">${mode==='guest'?'':btn('step:5','课后练习','btn primary')}${btn('sources',ic('book')+'拓展阅读')}${btn('atlas',ic('grid')+'攻防关系总览')}</div></div>`
}
function finish(){
  return `<div class="middle summary"><div class="kicker">RECAP　/　赛前复盘</div><h2>${list().every(x=>done.has(x.id))?'本轮学习完成':'本轮讲解结束'}</h2><p>已学完 ${list().filter(x=>done.has(x.id)).length} / ${list().length} 个案例，正式比赛积分不受影响。</p><div class="two">${chapters.map((c,i)=>btn('go:'+list().find(x=>x.chapter===i).id,pad(i+1)+'　'+c+'　'+list().filter(x=>x.chapter===i&&done.has(x.id)).length+'/'+list().filter(x=>x.chapter===i).length,'quick')).join('')}</div>
    <div class="row">${btn('atlas',ic('grid')+'攻防关系总览')}${practice()}</div></div>`
}
function practice(){return `<a class="btn primary" href="${offline?'https://decoding.nanocamp.club/card/':'./'}" ${offline?'target="_blank" rel="noopener"':''}>开始实战 ${ic('arrow')}</a>`}
function controls(){
  const drill=step>=5;
  const needsVote=mode==='self'&&!show&&((step===5&&question<0)||(step===6&&selected<0));
  const txt=doneScreen?'再学一次':step===4?(idx()===list().length-1?'课程回顾':'下一案例'):
    ['认识攻击牌','学习防御牌','对比防御效果','案例复盘','',show?'选牌练习':'揭晓答案',show?'返回复盘':'揭晓攻防'][step];
  $('#bar').innerHTML=mode==='guest'?`<b>${live.code} · 现场互动</b><span id="guestNote">跟随主持人翻页</span>`:
    btn('prev',ic('left')+'上一步','btn',!doneScreen&&!step&&!idx()&&!show)+
    (drill?btn('step:4','退出练习','step exitDrill'):`<div class="steps">${steps.map((s,i)=>btn('step:'+i,'<i></i>'+s,'step '+(step===i?'on':i<step?'done':''))).join('')}</div>`)+
    btn('next',txt+ic('arrow'),'btn primary',needsVote);
}
function render(keep=false){
  const x=current(),a=cards[id],turn=++renderId;
  document.body.classList.toggle('guest',mode==='guest');
  header();
  const crumb=`<div class="crumb"><b>${mode==='host'?'主持讲解':mode==='guest'?'现场互动':'生活案例'}</b><i></i>${chapters[x.chapter]}<small>${pad(idx()+1)} / ${pad(list().length)}</small></div>`;
  stage.innerHTML=crumb+(doneScreen?finish():[story,attack,defend,battle,summary,quiz,show?battle:hand][step](x,a));
  if(mode==='guest'){
    stage.querySelectorAll('[data-act="atlas"],[data-act^="go:"]').forEach(n=>n.remove());
    if(doneScreen)stage.innerHTML=crumb+'<div class="middle summary"><h2>本轮讲解结束</h2><p>投票不计入正式比赛。可退出互动查看攻防关系总览。</p></div>';
  }
  controls();
  if(!keep)window.scrollTo(0,0);
  if(!offline&&!doneScreen&&step===0&&innerWidth>760&&window.WebGL2RenderingContext){
    import('./lesson-model.js').then(m=>{if(renderId===turn)m.draw($('.figure'),x.hero)}).catch(()=>{});
  }
  if(live)stats();
}
function move(nextId,nextStep,reveal=false){
  if(mode==='guest'||syncing)return;
  if(id!==nextId||nextStep===0&&!reveal){selected=question=-1}
  if(nextStep===5&&!reveal)question=-1;
  if(nextStep===3||nextStep===6&&!reveal)selected=-1;
  id=nextId;step=nextStep;show=reveal;doneScreen=false;
  if(step===4){done.add(id);save('done',[...done])}
  render();if(live)publish();
}
function next(){
  if(doneScreen)return move(list()[0].id,0);
  if(step===5){
    if(show)return move(id,6);
    if(mode==='self'&&question<0)return toast('请先选择一个答案');
    return move(id,5,true);
  }
  if(step===6){
    if(show)return move(id,4);
    if(mode==='self'&&selected<0)return toast('请先选择一张防御牌');
    if(live&&Math.max(...live.counts)>0)selected=live.counts.indexOf(Math.max(...live.counts));
    return move(id,6,true);
  }
  if(step<4)return move(id,step+1);
  if(idx()+1<list().length)return move(list()[idx()+1].id,0);
  doneScreen=true;render();if(live)publish();
}
function prev(){
  if(doneScreen)return move(id,4);
  if(step>=5&&show)return move(id,step);
  if(step>0)return move(id,step-1,step===6);
  if(idx())move(list()[idx()-1].id,4)
}

function atlas(k=id,d){
  atlasId=k;
  const a=cards[k],def=d||a.stop[0]||a.ease[0];atlasDef=def;
  const item=(key,n,kind)=>btn(kind+':'+key,`<i>${key.toUpperCase()}</i> ${n}`,'tile '+(key===k||key===def?'sel ':'')+(kind==='def'?'r'+eff(key,k):''));
  const top=$('.atlas')?.scrollTop||0;
  popup('攻防关系总览',`<p class="legend">选一张攻击牌，查看对应防御　<b class="result2">● 完全防御</b>　<b class="result1">● 部分缓解</b>　<span>● 未能防御</span></p>
    <div class="atlas"><section><h3>攻击牌 · 16</h3><div class="tiles">${Object.entries(ArenaKB.ATTACKS).map(([key,v])=>item(key,v.name,'atk')).join('')}</div></section>
    <section><h3>防御牌 · 16</h3><div class="tiles">${Object.entries(ArenaKB.DEFENSES).map(([key,v])=>item(key,v.name,'def')).join('')}</div></section></div>
    <div class="atlasnote"><strong>${a.name}　×　${cards[def].name}　<b class="result${eff(def,k)}">${phrases[eff(def,k)]}</b></strong><p>${cards[def].desc} ${cards[def].limit}</p></div>
    <div class="between">${btn('study:'+k,'讲解这张牌')}${practice()}</div>`,'wide');
  $('.atlas').scrollTop=top
}
function modes(){
  popup('选择学习方式',`<p class="light">${fast?'精简版 · 6 个案例 · 约 10 分钟':'完整版 · 16 个案例 · 约 25–30 分钟'}</p>
  ${btn('mode:self',ic('book')+'<span><b>自主学习</b><small>从生活案例认识攻防牌，课后可选练习</small></span>','fullrow')}
  ${btn('mode:host',ic('screen')+'<span><b>主持讲解</b><small>大屏投放 · 方向键或翻页笔控制进度</small></span>','fullrow')}
  ${offline?'<p class="light">离线版可自学和投屏，互动投票请使用联机版。</p>':btn('join',ic('join')+'<span><b>加入互动</b><small>输入讲解码，跟随大屏听讲，课后参与投票</small></span>','fullrow')}`)
}
function invite(){
  const local=['localhost','127.0.0.1'].includes(location.hostname);
  const url=location.origin+location.pathname+'?join='+live.code;
  popup('邀请同学投票',`<div class="center"><p>讲解码</p><h2 class="bigcode">${live.code}</h2>${local?'<p class="light">本机预览仅限同一台电脑。请在另一个窗口打开学生端，或输入上方讲解码。</p>':`<img width="225" src="${live.qr}" alt="讲解互动二维码"><p>扫描二维码，或从网络知识讲解页输入讲解码。</p>`}
  <a href="${url}" target="_blank" rel="noopener" class="btn primary">打开学生端 ${ic('arrow')}</a>
  <small class="light">匿名练习 · 每个浏览器保留最后一次投票 · 不计入比赛成绩</small></div>`)
}
function join(){
  popup('加入现场互动',`<form id="joinForm"><label>请输入大屏上的 5 位讲解码<input id="entry" inputmode="numeric" autocomplete="off" required maxlength="5" pattern="[0-9]{5}" placeholder="00000"></label><button type="submit" class="btn primary">加入互动</button></form>`);$('#entry').focus()
}
let device=read('voter',null);
if(!device){device=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');save('voter',device)}
const slide=()=>({id,step,fast,show,selected,finished:doneScreen});
async function api(route,body,host=false){
  const headers={'Content-Type':'application/json'};
  if(host){
    let auth={};try{auth=JSON.parse(localStorage.getItem('ca_sessions')||'{}')}catch{}
    const token=auth.host?.token||auth.owner?.token;
    if(token)headers.Authorization='Bearer '+token;
  }
  const res=await fetch('../api/lessons/'+route,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  if(!res.ok){const err=new Error(({401:'请用主持人或管理员账号登录后开启互动',403:'仅主持人或管理员可开启互动',404:'讲解码无效或互动已结束',409:'题目已经更新，请重新选择',429:'当前互动已满'})[res.status]||'互动服务暂不可用');err.status=res.status;throw err}
  return res.json()
}
function stats(){
  if(!live)return;
  const total=live.counts.reduce((n,v)=>n+v,0);
  const voting=!show&&[5,6].includes(step);
  const crumb=$('.crumb small');
  if(crumb)crumb.textContent=voting||step===5?'已投 '+total+' 票':'讲解码 '+live.code;
  if(mode==='guest'&&$('#guestNote'))$('#guestNote').textContent=voting?(live.mine<0?'请投票':'已投 '+letter(live.mine)+' · 可改选'):'跟随主持人翻页';
  if(mode==='guest'&&voting)return;
  document.querySelectorAll('.choice').forEach((n,i)=>{
    const p=total?Math.round(100*live.counts[i]/total):0;
    n.querySelector('.meter').style.width=p+'%';
    n.querySelector('.pct').textContent=live.counts[i]+' 票 · '+p+'%';
  });
}
const hostKey='ca.lesson.host';
function remember(code){try{if(code)sessionStorage.setItem(hostKey,code);else sessionStorage.removeItem(hostKey)}catch{}}
function unbind(){
  if(mode==='host')remember(null);
  if(box.open)box.close();
  clearInterval(roomTimer);live=null;mode='self';selected=question=-1;doneScreen=show=false;step=0;
  if(params.has('join'))history.replaceState(null,'',location.pathname);
  render()
}
function fail(e){const msg=e.status?e.message:'连接暂时中断，请检查网络';if(e.status===404&&live)unbind();if(box.open){let hint=box.querySelector('.problem');if(!hint){hint=document.createElement('p');hint.className='red problem';box.append(hint)}hint.textContent=msg}else toast(msg)}
function receive(s,force=false){
  if(!live||s.code!==live.code||s.rev<live.rev)return;
  const moved=s.rev!==live.rev,changed=s.mine!==live.mine;
  Object.assign(live,s);
  if((mode==='guest'&&(force||moved||changed))||(mode==='host'&&(force||moved))){
    if(moved&&box.open)box.close();
    id=s.id;fast=s.fast;step=s.step;show=s.show;doneScreen=s.finished;
    question=step===5?s.mine:-1;selected=step===6&&!show&&mode==='guest'?s.mine:s.selected;
    render(!moved&&!force)
  }else stats()
}
let reading=false;
async function visit(choice){
  if(!live||syncing||reading&&choice===undefined)return;
  const room=live;
  if(choice!==undefined)syncing=true;else reading=true;
  try{
    const s=await api(room.code+'/visit',{device,choice,rev:room.rev});
    if(room===live&&(choice!==undefined||!syncing))receive(s)
  }catch(e){if(live===room)fail(e)}finally{if(choice!==undefined)syncing=false;else reading=false}
}
async function publish(){
  const room=live;
  syncing=true;
  try{
    const s=await api(room.code+'/control',{...slide(),rev:room.rev},true);
    if(live===room){Object.assign(live,s);stats()}
  }catch(e){
    if(live===room){id=room.id;step=room.step;show=room.show;selected=room.selected;fast=room.fast;doneScreen=room.finished;render();fail(e)}
  }finally{syncing=false}
}
async function connect(code,resume=false){
  if(syncing||live)return;
  syncing=true;
  try{
    live=resume?await api(code+'/control',{resume:true},true):code?await api(code+'/visit',{device}):await api('open',slide(),true);
    box.close();mode=code&&!resume?'guest':'host';
    if(mode==='host')remember(live.code);
    else if(params.get('join')!==code)history.replaceState(null,'',location.pathname+'?join='+code);
    if(code)receive(live,true);else{render();invite()}
    roomTimer=setInterval(()=>visit(),1300)
  }catch(e){if(resume&&e.status)remember(null);fail(e)}finally{syncing=false}
}
function choose(i){
  if(show||mode==='host'&&live||!Number.isInteger(i)||i<0||i>2)return;
  if(mode==='guest')return visit(i);
  if(step===5)question=i;else if(step===6)selected=i;
  document.querySelectorAll('.choice').forEach((el,j)=>{el.classList.toggle('picked',j===i);el.querySelector('.pct').textContent=i===j?'已选':''});
  if(step===6)$('#defnote').textContent='已选 '+cards[myCard()].name;
  controls()
}
async function act(action){
  const [op,v]=action.split(':');
  if(op==='close'){box.close();return}
  if(op==='full'){try{document.fullscreenElement?await document.exitFullscreen():await document.documentElement.requestFullscreen()}catch{toast('当前浏览器不支持全屏')}return}
  if(op==='quit'){
    if(mode==='host'){
      if(!confirm('结束后所有同学会退出本次互动，确认结束？'))return;
      try{await api(live.code+'/control',{end:true},true)}catch(e){fail(e);return}
    }
    box.close();unbind();return
  }
  if(op==='choose')return choose(+v);
  if(op==='sources')return popup('知识出处',`<p class="light">课堂故事为模拟案例。攻防判定和复盘中的相关案例来自比赛牌库。</p>${ArenaKB.SOURCES.map(x=>`<a class="fullrow" target="_blank" rel="noopener" href="${x.url}"><span>${x.name}<small>${x.note}</small></span>↗</a>`).join('')}`);
  if(mode==='guest'||syncing)return;
  switch(op){
    case 'modes':return modes();
    case 'mode':box.close();mode=v;render();return;
    case 'join':return join();
    case 'invite':return invite();
    case 'start':return connect();
    case 'menu':return popup('课程目录',sidebar(),'drawer');
    case 'speed':box.close();fast=!!+v;return move(list().some(x=>x.id===id)?id:list().find(x=>x.chapter===current().chapter).id,0);
    case 'study':if(!short.includes(v))fast=false;
    case 'go':box.close();return move(v,0);
    case 'next':return next();
    case 'prev':return prev();
    case 'step':return move(id,+v);
    case 'compare':selected=+v;render(true);if(live)publish();return;
    case 'atlas':return atlas();
    case 'atk':return atlas(v);
    case 'def':return atlas(atlasId,v);
  }
}
document.addEventListener('click',e=>{const target=e.target.closest('[data-act]');if(target&&!target.disabled)act(target.dataset.act)});
document.addEventListener('submit',e=>{if(e.target.id==='joinForm'){e.preventDefault();connect($('#entry').value)}});
document.addEventListener('keydown',e=>{
  if(box.open||mode==='guest'||e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
  const name=['ArrowRight','PageDown'].includes(e.key)?'next':['ArrowLeft','PageUp'].includes(e.key)?'prev':'';
  if(name){e.preventDefault();act(name)}
});
if(offline){$('.brand').href='#home'}
matchMedia('(max-width:760px)').addEventListener('change',()=>{if(!doneScreen&&step===0)render(true)});
render();
if(!offline&&/^\d{5}$/.test(params.get('join')))connect(params.get('join'));
else if(!offline){
  try{const saved=sessionStorage.getItem(hostKey);if(/^\d{5}$/.test(saved))connect(saved,true)}catch{}
}
})();
