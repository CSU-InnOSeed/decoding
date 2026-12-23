'use strict';
// 本机隔离演练。使用兄弟项目的真实账号服务，只在临时目录创建账号和比赛。
// Node 22+ 运行 node scripts/rehearse-cup.js，Node 20 加 --experimental-websocket。
// --teams=14 等可改为 10–32 队，--groups 使用原八组赛制。--fast 提前结束轮间倒计时，不跳过卡牌回合。--wait-first 保留首轮结束后的真实倒计时。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { decide, assertPrivate } = require('../test-support/battle');
const { setTimeout: delay } = require('node:timers/promises');
const fast = process.argv.includes('--fast');
const size = Number(process.argv.find(arg=>arg.startsWith('--teams='))?.split('=')[1] || 14);
const grouped=process.argv.includes('--groups');
assert.ok(Number.isInteger(size) && size>=(grouped?16:10) && size<=32, '队数范围 10–32，分组赛至少 16 队');
const first = Math.max(8,size-16), later = size-16;
const target=size<=16?8:16;
const batches = grouped?[first,later,later,8,4,2,2].filter(Boolean):
  [size-target,...(target===16?[8]:[]),4,2,2];
const total = batches.reduce((a,b)=>a+b,0);
const root = path.resolve(__dirname,'..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cup-'));
const key = randomUUID();
const children = [], clients = [], players = [], errors = [], records = new Map();
const started = Date.now();
const log = (...a) => console.log(Math.floor((Date.now()-started)/1000) + 's', ...a);
let base, port, adm, screen, card, playing = false, actions = 0, drawRoom;
async function wait(fn, label, ms=12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (errors.length) throw new Error(errors[0]);
    const result = fn();
    if (result) return result;
    await delay(25);
  }
  throw new Error('超时 ' + label + ' ' + (adm?.last.admin?.cup?.title || ''));
}
async function freePort() {
  const s = net.createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  s.close();
  await once(s, 'close');
  return p;
}
async function start(quiz) {
  const p = quiz ? await freePort() : port;
  if (quiz) base = 'http://127.0.0.1:' + p;
  const child = spawn(process.execPath,[quiz ? 'server/index.js' : 'server.js'],{
    cwd: quiz ? path.resolve(root,'../cyber-arena') : root, windowsHide:true,
    env:{ PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, HOST:'127.0.0.1', PORT:String(p),
      DATA_DIR:path.join(dir,quiz?'quiz':'card'), ACCOUNT_API:base, ADMIN_KEY:key },
    stdio:['ignore','pipe','pipe'],
  });
  children.push(child);
  let output = '';
  child.stdout.on('data',b=>output+=b);
  child.stderr.on('data',b=>output+=b);
  await wait(() => {
    if (child.exitCode !== null) throw new Error('服务未启动 ' + output.slice(-450));
    return output.includes('已启动');
  }, '服务启动');
  return child;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const gone = once(child, 'exit');
  child.kill();
  await gone;
}
function play(c, msg) {
  const v = msg.view, seat = msg.you;
  assert.equal(v.rounds,msg.room.byePractice ? 3 : 5);
  if (msg.room.byePractice) {
    assert.equal(msg.room.mode,'training');
    assert.ok(!msg.room.cup);
    if (msg.room.status==='aborted') c.interrupted = true;
    if (playing || msg.room.status!=='live' || ![0,1].includes(seat)) return;
    const action=decide(v,seat);
    const token=msg.room.id+'-'+v.seq;
    if (action && token!==c.sent) {
      c.sent=token;
      c.send({t:'act',room:msg.room.id,seq:v.seq,action});
    }
    return;
  }
  if (!msg.room.cup) throw new Error('进入了非赛事房间');
  if (msg.room.status === 'ended') records.set(msg.room.id,v.round);
  if (!playing || msg.room.status !== 'live' || ![0,1].includes(seat)) return;
  assertPrivate(v);
  const token = msg.room.id + '-' + v.seq;
  if (c.sent === token) return;
  const a = decide(v,seat);
  if (!a) return;
  // 第一场淘汰赛刻意打平，验证暂停晋级和重赛。其他房间双方使用真实手牌。
  if (msg.room.cup.ko && !drawRoom) drawRoom = msg.room.id;
  if (msg.room.id === drawRoom && a.kind === 'attack') Object.assign(a,{ pass:true, id:undefined, target:undefined });
  c.sent = token;
  actions++;
  c.send({t:'act',room:msg.room.id,seq:v.seq,action:a});
}
async function connect(role, opts={}) {
  const ws = new WebSocket('ws://127.0.0.1:'+port+'/ws');
  const c = {ws, last:{}, send:m => ws.send(JSON.stringify(m))};
  clients.push(c);
  ws.addEventListener('message', e=>{
    try {
      const m = JSON.parse(e.data);
      c.last[m.t] = m;
      if (m.t==='auth') throw new Error(m.msg || '账号未加入队伍');
      if (m.t==='error' && !c.expectError) throw new Error(m.msg);
      if (m.t==='match') play(c,m);
    } catch (err) { errors.push(err.stack); }
  });
  await once(ws,'open');
  c.send({t:'hello',role,...opts});
  await wait(()=>c.last[role==='team'?'lobby':role], '连接 '+role);
  return c;
}
const snap = () => adm.last.admin.cup;
async function cmd(action, fields={}, err) {
  const before = snap();
  delete adm.last['admin.result'];
  adm.send({ t:'admin.cup'+action, id:before?.id, revision:before?.revision,...fields });
  const r = await wait(()=>adm.last['admin.result'], action);
  if (err) { assert.match(r.err,err); return; }
  assert.equal(r.err,undefined,action+' '+r.err);
  await wait(()=>snap()?.revision !== before?.revision, action+' 快照');
}
async function reject(c,m,re) {
  c.expectError = true;
  delete c.last.error;
  c.send(m);
  const e = await wait(()=>c.last.error,'拒绝非法操作');
  assert.match(e.msg,re);
  c.expectError = false;
}
async function player(i, seat, cred) {
  const username = 'arena'+i+'u'+seat;
  const resp = await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username, nickname:username,password:'Aa9'+randomUUID().slice(0,10)})});
  const body = await resp.json();
  if (!body.data?.token) throw new Error('注册失败 '+JSON.stringify(body));
  const opts = {acct:body.data.token,seat};
  const c = await connect('team',cred ? {...opts,cred} : {...opts,name:'战队'+String(i).padStart(2,'0')});
  players.push({c,opts});
  return c;
}
async function managers() {
  adm = await connect('admin',{key});
  screen = await connect('screen');
}
async function run() {
  assert.equal(typeof WebSocket,'function','需要 Node 22 或 --experimental-websocket');
  await start(true);
  port = await freePort();
  card = await start(false);
  await managers();
  await cmd('Open',{name:size+' 队联机演练'});
  const {code,id} = snap();
  const enrolled = [];
  for(let i=1; i<=size; i++) {
    const a = await player(i,0);
    const cred = a.last.lobby.team.cred;
    const b = await player(i,1,cred);
    if (!(i%3)) await player(i,2,cred);
    enrolled.push(a.last.lobby.team.id);
    if (i===1) {
      await reject(a,{t:'cup.join',code:cred,id},/邀请码/);
      await reject(b,{t:'cup.join',code,id},/队长/);
      assert.equal(JSON.stringify(screen.last.screen).includes(code),false);
    }
    a.send({t:'cup.join',code,id});
    await wait(()=>a.last.toast?.msg.includes('成功报名'),'报名');
    if (i===1) {
      await reject(a,{t:'cup.join',code,id},/已报名/);
      await reject(a,{t:'queue',mode:'training',fmt:'duo'},/邀请赛/);
    }
  }
  const outsider = await player(size+1,0);
  await wait(()=>snap().count===size,'参赛名单');
  assert.equal(snap().roster.filter(x=>!x.issue).length,size);
  log(size+' 队报名，'+(size*2)+' 名上场队员、'+Math.floor(size/3)+' 名观战员、1 名场外选手');
  const lost = players[1];
  lost.c.ws.close();
  await wait(()=>snap().roster.some(x=>x.issue),'掉线');
  await cmd('Start',{size},/席|人数|2–3/);
  lost.c = await connect('team',lost.opts);
  await wait(()=>!snap().roster.some(x=>x.issue),'重新就绪');
  await cmd('Start',{size,format:grouped?'groups':'direct'});
  assert.equal(snap().phase,grouped?'groups':'knockout');
  enrolled.sort();
  if (grouped) {
    const draw=snap().groups.map(g=>g.map(x=>x.id));
    assert.ok(draw.length===8 && draw.every(g=>g.length===Math.floor(size/8)||g.length===Math.ceil(size/8)));
    assert.deepEqual(draw.flat().sort(),enrolled);
  } else {
    const round=snap().rounds[0];
    assert.equal(round.byes.length,2*target-size);
    assert.deepEqual([...round.games.flatMap(g=>g.teams),...round.byes.map(b=>b.id)].sort(),enrolled);
    log('正式首轮轮空',round.byes.length);
  }
  assert.equal(adm.last.admin.trainingCount,0);
  assert.ok(snap().rounds[0].games.every(g=>g.room));
  assert.equal(outsider.last.match,undefined);
  await cmd('Start',{size},/已开赛|已经开赛/);
  const r = snap().rounds[0].games[0].room;
  const dis = players.find(p=>p.opts.seat===1 && p.c.last.match?.room.id===r);
  dis.c.ws.close();
  await wait(()=>snap().rounds[0].games[0].status==='已暂停','席位离线暂停');
  dis.c = await connect('team',dis.opts);
  await wait(()=>snap().rounds[0].games[0].status==='进行中','原房间重连');
  await cmd('Hold',{paused:true});
  const rooms = snap().rounds[0].games.map(g=>g.room);
  await stop(card);
  card = await start(false);
  await managers();
  for(const p of players) p.c = await connect('team',p.opts);
  assert.deepEqual(snap().rounds[0].games.map(g=>g.room),rooms);
  assert.equal(snap().hold,true);
  log('重启后 '+rooms.length+' 间正式房间、暂停状态均保留');
  const byes=snap().rounds[0].byes;
  const captain=id=>players.find(p=>p.c.last.lobby.team.id===id && p.c.last.lobby.cup.captain).c;
  const practice={t:'cup.practice',id};
  await reject(captain(snap().rounds[0].games[0].teams[0]),practice,/轮空/);
  if (byes.length>=2) {
    const [a,b]=byes.map(x=>captain(x.id));
    await reject(a,practice,/暂停/);
    await cmd('Hold',{paused:false});
    a.send(practice);
    await wait(()=>a.last.lobby.cup.practice?.queued,'轮空排队');
    a.send({t:'cup.cancelPractice',id});
    await wait(()=>!a.last.lobby.cup.practice?.queued,'取消轮空排队');
    a.send(practice);
    b.send(practice);
    await wait(()=>[a,b].every(c=>c.last.match?.room.status==='ended'),'完整练习');
    assert.equal(adm.last.admin.trainingCount,0);
    assert.equal(adm.last.admin.matches.length,0);
    log('轮空练习完整结算，不计成绩');
    playing=true;
    a.send(practice);
    b.send(practice);
    await wait(()=>[a,b].every(c=>c.last.match?.room.byePractice && c.last.match.room.status==='live'),'再次练习');
    if (byes.length>2) {
      const waiting=captain(byes[2].id);
      waiting.send(practice);
      await wait(()=>waiting.last.lobby.cup.practice?.queued,'第三队等待中');
    }
  }
  playing = true;
  if (byes.length<2) await cmd('Hold',{paused:false});
  else for (const p of players) if (p.c.last.match?.room.cup) play(p.c,p.c.last.match);
  let review = false, retries=0, printed=-1;
  const limit = Date.now()+360000;
  while (snap().phase!=='awards') {
    if (errors.length) throw new Error(errors[0]);
    if (Date.now()>limit) throw new Error('整场演练超时');
    const cup = snap(), batch = cup.rounds[cup.index];
    if (printed!==cup.index) { printed=cup.index; log(batch.label, batch.games.length+' 场'); }
    if (cup.phase==='review16') {
      assert.equal(cup.rounds.length,batches.length-4);
      const groups = cup.groups;
      assert.ok(groups.every(g=>g.every(row=>row.played===g.length-1)));
      assert.equal(cup.preview.length,8);
      for(const g of groups) {
        const a = cup.preview.findIndex(row=>row.includes(g[0].name));
        const b = cup.preview.findIndex(row=>row.includes(g[1].name));
        assert.ok(a>=0 && b>=0 && Math.floor(a/4)!==Math.floor(b/4));
      }
      assert.equal(cup.nextAt,0);
      await delay(550);
      assert.equal(snap().phase,'review16');
      review=true;
      log('复核通过，确认 16 强');
      await cmd('Confirm');
    } else if (batch.games.some(g=>g.status==='淘汰赛平局') && batch.games.every(g=>!g.room)) {
      const index = batch.games.findIndex(g=>g.status==='淘汰赛平局');
      assert.equal(cup.nextAt,0);
      log('平局，仅重赛',batch.games[index].label);
      retries++;
      // 避免同一名模拟选手在短时间连续完成多场比赛时触发普通客户端限流。
      await delay(5100);
      await cmd('Retry',{round:cup.index,index,reason:'演练淘汰赛平局重赛'});
    } else if (fast && cup.nextAt && !(cup.index===0 && process.argv.includes('--wait-first'))) {
      await delay(5100);
      await cmd('Next');
    } else await delay(75);
  }
  if(byes.length>=2) {
    for(const bye of byes.slice(0,2)) assert.ok(captain(bye.id).interrupted);
    for(const bye of byes) assert.ok(snap().rounds[1].games.some(g=>g.teams.includes(bye.id)&&g.result));
    log('轮空练习自动打断，所有轮空队正常完成下一轮');
  }
  assert.equal(review,grouped);
  assert.ok(retries>=1);
  const end = snap();
  assert.deepEqual(end.rounds.map(r=>r.games.length),batches);
  assert.equal(end.ranks.length,size);
  assert.equal(screen.last.screen.cup.ranks,undefined);
  const semis = end.rounds.at(-2).games;
  for(const [i,g] of semis.entries()) {
    assert.equal(end.rounds.at(-1).games[0].teams[i],g.teams[g.result.win]);
    assert.equal(end.rounds.at(-1).games[1].teams[i],g.teams[1-g.result.win]);
  }
  await cmd('Publish');
  await wait(()=>screen.last.screen.cup?.ranks && players.every(p=>p.c.last.lobby.cup?.ranks),'同步总榜');
  const ranks=snap().ranks;
  for(const p of players) assert.deepEqual(p.c.last.lobby.cup.ranks,ranks);
  assert.deepEqual(screen.last.screen.cup.ranks,ranks);
  assert.deepEqual(ranks.map(r=>r.rank),Array.from({length:size},(_,i)=>i+1));
  assert.deepEqual(ranks.map(r=>r.id).sort(),enrolled);
  assert.equal(adm.last.admin.boards.duo.length+adm.last.admin.boards.classic.length,0);
  assert.equal(adm.last.admin.matches.filter(m=>!m.void).length,total);
  assert.equal(adm.last.admin.matches.length,total+retries);
  for (const m of adm.last.admin.matches) {
    assert.ok(m.cup && !m.ko);
    assert.deepEqual(m.total,m.base);
    assert.deepEqual(m.bonus,[0,0]);
  }
  assert.equal(adm.last.admin.trainingCount,0);
  assert.equal(records.size,total+retries);
  assert.equal(outsider.last.match,undefined);
  assert.ok(players.every(p=>p.c.last.lobby.team.played===0));
  assert.equal(adm.last.admin.matches.filter(m=>m.void).length,retries);
  assert.ok(ranks.every(r=>r.id && r.rank>=1 && r.rank<=size));
  for(const [file,count] of [['cup.csv',size],['cup-games.csv',total]]) {
    const resp=await fetch('http://127.0.0.1:'+port+'/api/export/'+file,{headers:{'X-Admin-Key':key}});
    assert.equal(resp.status,200);
    const lines=(await resp.text()).trim().split(/\r?\n/);
    assert.equal(lines.length,count+1);
    if(file==='cup.csv') ranks.forEach((r,i)=>assert.ok(lines[i+1].startsWith('"'+r.rank+'","'+r.name+'"')));
  }
  if(errors.length) throw new Error(errors[0]);
  log('PASS',JSON.stringify({effective:total,retries,actions,finishedAtRound5:[...records.values()].filter(n=>n===5).length,
    ranking:ranks.map(r=>r.name), mode:fast?'fast':'auto'}));
}
run().catch(e=>{
  console.error(e.stack);
  const cup=adm?.last.admin?.cup;
  if(cup) console.error(cup.phase,cup.index,cup.rounds?.[cup.index]?.games.map(g=>[g.label,g.status,g.room]));
  process.exitCode=1;
}).finally(async()=>{
  for (const c of clients) c.ws.close();
  for (const p of children) await stop(p);
  fs.rmSync(dir,{recursive:true,force:true});
});
