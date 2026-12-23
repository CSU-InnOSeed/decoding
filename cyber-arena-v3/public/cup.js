/* 卡牌邀请赛 · 主持人、参赛队伍与大屏共享赛程展示。 */
window.Cup = (() => {
  'use strict';
  const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const btn = (text,act,primary=false,disabled=false) =>
    `<button type="button" class="btn small ${primary?'primary':''}" data-act="${esc(act)}" ${disabled?'disabled':''}>${esc(text)}</button>`;
  const box = s => `<div class="cuBox">${s}</div>`;
  const wrap = s => `<div class="caCup">${s}</div>`;
  const actions = s => `<div class="cuActions">${s}</div>`;
  const warn = s => `<div class="cuWarn" role="status">${esc(s)}</div>`;
  const heading = (k,h,body) => `<section class="cuHero"><div class="cuTag">${esc(k)}</div><h2>${esc(h)}</h2>${body}</section>`;
  const details = (id,label,html) => `<details id="cu-${id}"><summary>${esc(label)}</summary>${html}</details>`;
  const table = (heads,rows) => `<div class="cuScroll"><table class="cuTbl"><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const avg = (row,k) => row.played ? (row[k]/row.played).toFixed(2) : '—';
  const sign = x => x>0 ? '+'+x : x;
  const my = (cup,id) => (cup.rows || cup.groups?.flat())?.find(row=>row.id===id);
  const stage = cup => cup.rounds?.[cup.index];
  const prizes = ['冠军','亚军','季军'];
  const rules = `<p>每队 2–3 人，A、B 两席各操作一名角色，第三人观战或替补。每场 5 回合，服务器宕机可提前结束。先比剩余血量，再比战斗基础分。</p>
    <p>八组单循环，每组前二晋级。胜 3 分、平 1 分、负 0 分，轮空不计场次。仅两队同分先看直接交手，再按净胜血量、净胜基础分、签号小者优先。三队以上同分跳过直接交手。</p>
    <p>16 强交叉对阵，淘汰赛平局重赛。半决赛负者参加季军赛。同阶段出局按小组场均积分、场均净胜血量、场均净胜基础分、签号排序。邀请赛独立计分。</p>`;
  const directRules = '<p>每队 2–3 人，两人上场，第三人可观战替补。每场 5 回合。</p><p>主持人确认后随机抽签，首轮轮空队直接晋级，等待时可由队长发起 3 回合练习匹配。练习不计分，下一轮开始时自动结束。胜者晋级，平局重赛，半决赛负者参加季军赛。同轮出局依次比较正式场均净胜血量、场均净胜基础分、签号。轮空不计场次。</p>';
  const instructions = c => c?.phase && c.phase!=='signup' ? (c.direct?directRules:rules) : directRules+'<p>16 队及以上主持人也可选择八组循环赛，正式赛制以主持人确认为准。</p>';
  const byeLine = r => r.byes?.length ? '<p class="cuGold">轮空晋级 · '+r.byes.map(b=>esc(b.name)).join('、')+'</p>' : '';
  function progress(c) {
    const r=stage(c);
    if (!r) return '';
    const done=r.games.filter(g=>g.result).length;
    return `<div class="cuProgress"><span style="width:${100*done/r.games.length}%"></span></div><div class="cuLine cuSpace"><span>${esc(r.label)} · 已完成 ${done} / ${r.games.length} 场</span>${c.hold?'<b class="cuGold">主持人已暂停</b>':c.nextAt?`<b class="cuGold" data-cup-time="${c.nextAt}">换场中</b>`:''}</div>`;
  }
  function clock(offset) {
    document.querySelectorAll('[data-cup-time]').forEach(el=>{
      const s=Math.max(0,Math.ceil((Number(el.dataset.cupTime)-Date.now()-(offset||0))/1000));
      const text=s ? s+' 秒后自动开赛' : '等待下一轮';
      if(el.textContent!==text) el.textContent=text;
    });
  }
  function group(rows,id) {
    return box(`<div class="cuLine cuSpace"><h3>${rows[0].group} 组 · ${rows.length} 队</h3><span class="cuBadge">前二出线</span></div>`
      +table(['#','队名','场','胜/平/负','分','净血','净分','签'],rows.map(r=>
        `<tr class="${r.place===2?'cuCut':''} ${r.id===id?'cuMine':''}"><td>${r.place}</td><td>${esc(r.name)}</td><td>${r.played}</td><td>${r.wins}/${r.draws}/${r.losses}</td><td class="cuGold">${r.pts}</td><td>${sign(r.hp)}</td><td>${sign(r.score)}</td><td>${r.lot}</td></tr>`).join(''))
      +rows.filter(r=>r.tie).map(r=>`<p>${esc(r.name)} 与前一队同分，按${r.tie}排序。</p>`).join(''));
  }
  const groupGrid = (c,id) => `<div class="cuGrid">${c.groups.map(g=>group(g,id)).join('')}</div>`;
  function ranking(c,id,compact=false) {
    if (!c.ranks) return '';
    const podium = `<div class="cuPodium">${c.ranks.slice(0,3).map((r,i)=>`<div>${prizes[i]}<b>${esc(r.name)}</b></div>`).join('')}</div>`;
    const block = rows => c.direct ? table(['名次','队名','胜/负','场均净血','场均净分','签'],rows.map(r=>
      `<tr class="${r.rank<=3?'cuPrize':''} ${id===r.id?'cuMine':''}"><td>${r.rank}</td><td>${esc(r.name)}</td><td>${r.wins}/${r.losses}</td><td>${avg(r,'hp')}</td><td>${avg(r,'score')}</td><td>${r.lot}</td></tr>`).join('')) : table(['名次','队名','阶段','组','场均分',...(compact?[]:['胜/平/负','场均净血','场均净分','签'])],rows.map(r=>
      `<tr class="${r.rank<=3?'cuPrize':''} ${id===r.id?'cuMine':''}"><td>${r.rank}</td><td>${esc(r.name)}</td><td>${r.title}</td><td>${r.group}${r.place}</td><td>${avg(r,'pts')}</td>${compact?'':`<td>${r.wins}/${r.draws}/${r.losses}</td><td>${avg(r,'hp')}</td><td>${avg(r,'score')}</td><td>${r.lot}</td>`}</tr>`).join(''));
    const half=Math.ceil(c.ranks.length/2);
    const list=compact?`<div class="cuRankCols">${block(c.ranks.slice(0,half))}${block(c.ranks.slice(half))}</div>`:block(c.ranks);
    if(c.direct) return podium+list+'<p>同轮出局按正式场均净胜血量、场均净胜基础分、签号排序。轮空不计场次。</p>';
    return podium+list+
      '<p>同阶段按小组场均积分、场均净胜血量、场均净胜基础分、签号依次排序。</p>';
  }
  function fixture(g,id,ops='') {
    const f=g.result;
    const verdict=!f ? g.status : (f.win<0?'平局':g.names[f.win]+' 胜') + (f.judged?' · 裁定':'');
    return `<div class="cuGame ${g.teams.includes(id)?'cuMine':''}"><div class="cuLine cuSpace"><b>${g.names.map(esc).join(' <small>vs</small> ')}</b><span class="${f?'cuHot':'cuGold'}">${esc(verdict)}</span></div>
      <small>${esc(g.label)}${g.room?' · '+esc(g.room):''}${f?.hp?' · 血量 '+f.hp.join(' / ')+' · 基础分 '+f.base.join(' / '):''}${f?.note?' · '+esc(f.note):''}</small>${ops}</div>`;
  }
  function history(c,id) {
    return `<div class="cuGrid">${c.rounds.map(r=>box(`<h3>${esc(r.label)}</h3>`+byeLine(r)+r.games.map(g=>fixture(g,id)).join(''))).join('')}</div>`;
  }
  function preview(c) {
    if (!c.preview) return '';
    return box('<h3>16 强拟对阵 · 待主持人确认</h3><div class="cuPairs">'+c.preview.map(([a,b],i)=>
      `<div class="cuLine"><span class="cuMuted">${i<4?'上':'下'}半区 ${i%4+1}</span> ${esc(a)} <span class="cuHot">vs</span> ${esc(b)}</div>`).join('')+'</div>');
  }
  function status(c,id) {
    const row=my(c,id), r=stage(c);
    if (r?.byes?.some(b=>b.id===id)) return '首轮轮空 · 已晋级下一轮';
    if (!row) return c.title;
    if (c.ranks) return '最终第 '+c.ranks.find(x=>x.id===id).rank+' 名';
    if (c.phase==='review16') return '暂列 '+row.group+' 组第 '+row.place+(row.place<=2?' · 暂列出线':' · 暂未出线')+' · 等待复核';
    if (c.phase==='awards') return '比赛结束 · 等待公布奖项';
    const g=r.games.find(g=>g.teams.includes(id));
    if (g) {
      if (!g.result) return g.label+' · '+g.status;
      const win=g.teams[g.result.win]===id;
      if (g.label==='半决赛') return win?'晋级决赛':'请留在大厅，下一场为季军赛';
      if (['决赛','季军赛'].includes(g.label)) return '本场结束 · 等待奖项复核';
      if (c.direct) return win?'已晋级 · 等待下一轮':'本场落败 · 等待最终排名';
      if (r.ko) return win?'已晋级 · 等待下一轮':(r.games.length===8?'止步十六强 · 第 9–16 名':'止步八强 · 第 5–8 名');
      return '本场已结束 · 等待本轮其他队伍';
    }
    if (c.direct) return '已出局 · 等待最终排名';
    if (!r.ko) return '本轮轮空，请留在大厅';
    if (row.place>2) return '止步小组赛 · 第 17–'+c.count+' 名';
    return c.rounds.find(x=>x.ko)?.games.some(x=>x.teams[x.result?.win]===id)?'止步八强 · 第 5–8 名':'止步十六强 · 第 9–16 名';
  }

  function practicePanel(c) {
    const p = c.practice;
    if (!p) return '<p>请保持页面开启，系统会自动安排对战。无需匹配或输入房间码。</p>';
    const hint = p.queued ? '正在匹配其他轮空队伍…' : p.issue || (c.captain ? '可与其他轮空队伍练习 · 2V2 · 3 回合' : '等待队长发起练习匹配');
    return '<p class="cuHot">'+esc(hint)+'</p><p>练习不计分、不占正式场次。下一轮开始时自动结束练习并切换到正式赛，请保持在线。</p>'+
      (c.captain && (p.queued || !p.issue) ? actions(p.queued ? btn('取消匹配','cupCancelPractice') : btn('轮空练习匹配','cupPractice',true)) : '');
  }

  function waiting(L,seats) {
    const c=L.cup, id=L.team.id, row=my(c,id);
    const groupRows=c.groups?.find(g=>g.some(r=>r.id===id));
    const next=c.rounds?.slice(c.index+1).flatMap(r=>r.games).find(g=>g.teams.includes(id) && !g.result);
    const intro=heading('邀请赛 / '+c.name, c.rounds?status(c,id):c.issue?'已报名 · 等待就绪':'已成功报名 · 等待主持人开赛',
      `<p>${esc(L.team.name)} · 已报名 ${c.count} 队${row?(c.direct?' · 正式签号 ':' · '+row.group+' 组 · 签号 ')+row.lot:''}</p>`+
      (c.issue?warn(c.issue):'')+progress(c)+
      (next?`<p class="cuHot">下一场　${esc(next.label)} 对阵 ${esc(next.names[1-next.teams.indexOf(id)])}</p>`:'')+
      practicePanel(c)+
      (c.phase==='signup'&&c.captain?actions(btn('取消报名','cupLeave')):''));
    const own=c.rounds?.flatMap(r=>r.games).filter(g=>g.teams.includes(id)).map(g=>fixture(g,id)).join('');
    return wrap(intro+`<div class="lobby"><div>${box('<h3>本队席位</h3><p>'+L.team.members.map((m,i)=>esc(m.nickname)+(i?'':' · 队长')).join('、')+'</p>'+seats)}${details('rules','邀请赛规则',instructions(c))}</div><div>${c.rounds?(groupRows?group(groupRows,id):'')+box('<h3>本队赛程</h3>'+byeLine(stage(c))+own):box('<h3>比赛规则</h3>'+instructions(c))}</div></div>`+
      preview(c)+(c.rounds?(c.groups?.length?details('groups','全部分组与积分',groupGrid(c,id)):'')+details('games','全场对阵与结果',history(c,id)):''));
  }

  let draft='';
  const entryInput = () => `<input id="cupCode" aria-label="赛事邀请码" autocomplete="off" maxlength="8" placeholder="S-XXXXXX" value="${esc(draft)}">`;
  const openTeam = () => {
    const target=document.querySelector('#cu-create, .teamPrep, #teamName');
    if(!target) return;
    if(target.tagName==='DETAILS') target.open=true;
    target.scrollIntoView({behavior:'smooth',block:'center'});
    target.querySelector('#teamName, #credInput')?.focus({preventScroll:true});
  };
  function entry(L) {
    const c=L?.cup;
    const join=!L || c?.phase==='signup';
    const rank=c?.ranks?.find(r=>r.id===L.team.id);
    return wrap(heading('2V2  /  每队 2–3 人',c?.name||'网络攻防卡牌邀请赛',
      `<p>${!L?'新建队伍或使用队伍码加入。组队后由队长输入赛事邀请码报名。':!c?'等待主持人开放报名。先邀请队友，各自登录并坐好 A、B 席。':c.phase==='signup'?'已报名 '+c.count+' 队 · '+(c.captain?'你是队长，请使用主持人公布的赛事码。':'请由队长代表全队报名。'):rank?esc(rank.name)+' · 最终第 '+rank.rank+' 名 / 共 '+c.count+' 队':c.title+' · '+c.count+' 支参赛队'}</p>`+
      actions(btn(L?'管理队伍':'组队 · 2–3 人','cupTeam',!L)+
        (join?(L&&!c.captain?'':entryInput()+btn('加入赛事','cupJoin',true)):!c?btn('加入赛事','cupJoin',false,true):btn('查看赛况','cupView',true)))+
      (c?.issue?`<p class="cuGold">${esc(c.issue)}</p>`:'')+
      (L?.team.cred && (L.team.members?.length||0)<3?`<p>队伍邀请码 <strong class="cuCode">${esc(L.team.cred)}</strong> ${btn('复制给队友','cupCopy')}</p>`:''))+
      (c?.groups?(c.ranks ? box('<h3>邀请赛最终排名</h3>'+ranking(c,L.team.id)) : '')+details('public','查看邀请赛赛程',preview(c)+groupGrid(c,L.team.id)+history(c,L.team.id)):''));
  }

  function playerAction(action,arg,L,send,toast) {
    if(action==='cupTeam') return openTeam();
    if(action==='cupView') {
      const d=document.getElementById('cu-public');
      if(d) { d.open=true; d.scrollIntoView({block:'start'}); }
      return;
    }
    if(action==='cupCopy') return copy(L.team.cred,toast);
    if(action==='cupCaptain') {
      const user=L.team.members[Number(arg)];
      if(user && confirm('把队长转交给 '+user.nickname+'？')) send({t:'team.captain',username:user.username});
      return;
    }
    if(action==='cupPractice' || action==='cupCancelPractice') {
      if(L?.cup?.practice) send({t:action==='cupPractice'?'cup.practice':'cup.cancelPractice',id:L.cup.id});
      return;
    }
    if(action==='cupLeave') {
      if(confirm('取消全队的邀请赛报名？队伍和成员将保留。')) send({t:'cup.leave',id:L.cup.id});
      return;
    }
    const input=document.getElementById('cupCode');
    draft=input?.value.trim().toUpperCase()||'';
    if(!L) { openTeam(); return toast('请先创建或加入队伍，赛事码会保留到组队完成'); }
    if(L.cup?.phase!=='signup') return toast('当前未开放报名');
    if(!/^S-[A-Z0-9]{6}$/.test(draft)) return toast('请输入主持人提供的赛事码 S-XXXXXX，队伍码用于组队','err');
    if(L.cup?.issue) return toast(L.cup.issue,'err');
    if(confirm('确认参加「'+L.cup.name+'」？\n'+L.team.name+' · 2V2 · 5 回合\nA 席 '+L.seatNames[0]+' / B 席 '+L.seatNames[1]+'\n全队成员 '+(L.team.members||[]).map(m=>m.nickname).join('、')+'\n报名后将锁定名单并退出日常匹配入口。')) {
      send({t:'cup.join',id:L.cup.id,code:draft});
      draft='';
    }
  }
  async function copy(code,toast) {
    try { await navigator.clipboard.writeText(code); toast('邀请码已复制'); }
    catch { prompt('请复制邀请码',code); }
  }

  function directPlan(n) {
    if(n<10 || n>32) return '单败赛需要 10–32 队，现有 '+n+' 队';
    const target=n<=16?8:16;
    return '正式单败赛 · '+n+' 进 '+target+'，首轮 '+(n-target)+' 场、'+(target*2-n)+' 队轮空，含季军赛共 '+n+' 场。';
  }
  function distribution(n) {
    if(n<16 || n>32) return '需要 16–32 队，现有 '+n+' 队';
    const small=Math.max(0,24-n), big=Math.max(0,n-24), mid=8-small-big;
    const counts=[small,mid,big].map((count,i)=>count?count+' 个'+(i+2)+'队组':'').filter(Boolean);
    return counts.join('、')+'，首轮 '+(8+big)+' 间房，共 '+(small+mid*3+big*6+16)+' 场'+
      (small?'。两队组双方直接出线，仅争第一。':big?'。四队组每队打 3 场，仅前二出线。':'。');
  }
  function controls(c,i,j,g) {
    if(c.phase==='published' || c.hold || (i!==c.index && c.phase!=='review16')) return '';
    const a=i+':'+j;
    if(g.room) return actions(btn('查看房间','tab:rooms')+btn('中止此场','cupAbort:'+a));
    const resolved=g.result;
    return actions(btn('单场重赛','cupRetry:'+a)+(!resolved?g.names.map((n,k)=>btn('判 '+n+' 胜','cupAward:'+a+':'+k)).join(''):''));
  }
  function admin(s) {
    const c=s.cup;
    if(!c) return wrap(heading('2V2  /  赛事管理','网络攻防卡牌邀请赛',
      '<p>10–32 队，主持人确认后直接开始单败赛。每场 5 回合，决赛和季军赛并行。报名后锁定队员，不占普通正式场次。</p>'+
      actions('<input id="cupName" aria-label="赛事名称" placeholder="赛事名称（可选）" maxlength="32">'+btn('开放邀请赛报名','cupOpen',true,!s.acct||!!s.ko||s.settings.closed))+
      (s.ko?warn('请先处理已有的独立淘汰赛对阵。'):s.settings.closed?warn('请先在赛程控制中开放选手入口。'):'')+
      (!s.acct?warn('请先接入答题系统账号（ACCOUNT_API），以核对邀请赛成员身份。'):''))+box(instructions(c)));
    if(c.phase==='signup') {
      const bad=c.roster.filter(t=>t.issue).length;
      const stats=[[c.count,'已报名'],[c.count-bad,'已就绪'],[bad,'待处理'],[c.count<10?'—':c.count-(c.count<=16?8:16),'单败首轮房间']];
      const list=c.roster.slice().sort((a,b)=>Number(!!b.issue)-Number(!!a.issue));
      return wrap(heading('邀请赛 / 报名中',c.name,
        `<div class="cuLine">赛事邀请码 <b class="cuCode">${esc(c.code)}</b>${btn('复制赛事码','cupCode')}</div>
        <div class="cuStats">${stats.map(([n,t])=>`<div><b>${n}</b>${t}</div>`).join('')}</div>`+
        `<p>${directPlan(c.count)}</p>`+(bad?warn('请先处理未就绪队伍。开赛前移出名单不会解散队伍。'):'')+
        (s.settings.locked?warn('请先在赛程控制解除锁分。'):'')+
        actions(btn('一键开赛 · 单败赛','cupStart',true,bad>0||c.count<10||c.count>32||s.settings.locked)+(c.count>=16?btn('按八组循环赛开赛','cupStart:groups',false,bad>0||s.settings.locked):'')+btn('查看队伍','tab:teams')+btn('取消本届报名','cupArchive'))) +
        box('<h3>报名名单</h3>'+(c.count?table(['队伍','人数','状态','操作'],list.map(t=>
          `<tr><td>${esc(t.name)}</td><td>${t.size} 人</td><td class="${t.issue?'cuGold':'cuHot'}">${esc(t.issue||'已就绪')}</td><td>${btn('移出','cupRemove:'+t.id)}</td></tr>`).join('')):'<p>等待队长输入赛事码。普通大厅在线队伍不会自动加入。</p>'))+details('rules','规则与同分判定',instructions(c)));
    }
    const published=c.phase==='published';
    const main = c.phase==='review16'?btn('确认 16 强并开赛','cupConfirm',true,c.hold):
      c.phase==='awards'?btn('确认奖项并公布','cupPublish',true,c.hold):
      c.nextAt?btn('提前开始下一轮','cupNext',true,c.hold):'';
    const info=heading('邀请赛 / '+c.name,c.title,progress(c)+
      (c.phase==='awards'?warn('待复核，只有主持人能看到总榜。请核对决赛和季军赛结果。'):'')+
      actions(main+(published?btn('导出总榜','export:cup.csv',true):btn(c.hold?'恢复邀请赛':'暂停邀请赛','cupHold'))+
        btn('导出对局','export:cup-games.csv')+btn('查看房间','tab:rooms')+(published?btn('归档赛事','cupArchive'):'')));
    const matches=c.rounds.map((r,i)=>{
      const body=byeLine(r)+r.games.map((g,j)=>fixture(g,null,controls(c,i,j,g))).join('');
      return i===c.index?box(`<h3>${esc(r.label)}</h3>`+body):details('round'+i,r.label+' · '+r.games.length+' 场',body);
    }).reverse().join('');
    return wrap(info+ranking(c)+preview(c)+(c.phase==='review16'?groupGrid(c):'')+
      matches+(c.phase==='review16'?'':groupGrid(c))+
      (published?'':details('stop','异常终止',btn('终止本届赛事','cupStop'))));
  }
  function adminAction(act,arg,c,send,toast) {
    if(act==='cupOpen') return send({t:'admin.cupOpen',name:document.getElementById('cupName').value});
    if(!c) return;
    const command=(key,data={})=>send({t:'admin.'+key,id:c.id,revision:c.revision,...data});
    if(act==='cupCode') return copy(c.code,toast);
    if(act==='cupStart') {
      const grouped=arg==='groups';
      if(confirm('共 '+c.count+' 队。'+(grouped?distribution(c.count):directPlan(c.count))+'\n确认锁定名单、随机抽签并立即正式开赛？')) command(act,{size:c.count,format:grouped?'groups':'direct'});
      return;
    }
    if(act==='cupRemove') {
      const t=c.roster.find(t=>t.id===arg);
      if(t && confirm('将「'+t.name+'」移出本次报名名单？队伍仍保留。')) command(act,{team:t.id});
      return;
    }
    if(act==='cupHold') return command(act,{paused:!c.hold});
    if(act==='cupStop') {
      const word=prompt('此操作会终止所有邀请赛房间并归档，不能恢复。输入“终止本届赛事”确认。');
      if(word==='终止本届赛事') command(act,{confirm:word});
      return;
    }
    const ask={cupConfirm:'已复核八组前二和交叉对阵，确认进入 16 强？',cupPublish:'确认奖项并向选手和大屏公布完整总榜？',cupNext:'提前结束换场等待，立即开赛？',cupArchive:c.phase==='signup'?'取消报名并清空本届名单？':'请先导出总榜和对局。归档后结束公示，历史数据可从完整 JSON 导出。确认归档？'};
    if(ask[act]) { if(confirm(ask[act])) command(act); return; }
    const [round,index,win]=arg.split(':').map(Number);
    const g=c.rounds[round].games[index];
    const verb=act==='cupAbort'?'中止此场，稍后重赛或裁定':act==='cupRetry'?'作废原结果并立即重赛':'判「'+g.names[win]+'」胜';
    const reason=prompt(g.label+' · '+g.names.join(' vs ')+'\n'+verb+'，请填写原因（1–60 字）');
    if(!reason?.trim()) return;
    if(act==='cupAbort') send({t:'admin.abort',room:g.room,reason});
    else command(act,{round,index,win,reason});
  }
  function screen(c) {
    if (c.phase==='signup') return wrap(heading('邀请赛 / 等待开赛',c.name,`<p>已报名 ${c.count} 队 · 请由队长输入赛事码</p>`)+box(instructions(c)));
    if(c.ranks) return wrap(ranking(c,null,true));
    return wrap(progress(c)+preview(c)+box(byeLine(stage(c))+stage(c).games.map(g=>fixture(g,null)).join(''))+
      (stage(c).ko?c.rounds.filter(r=>r.ko&&r!==stage(c)).reverse().map(r=>box(r.games.map(g=>fixture(g,null)).join(''))).join(''):groupGrid(c)));
  }
  return { entry, waiting, playerAction, admin, adminAction, screen, clock };
})();
