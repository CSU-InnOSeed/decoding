'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../shared/tournament');
const service = require('../tournament-service');

const list = n => Array.from({ length:n }, (_,i) => 'T' + (i+1));
const draw = n => {
  const ids = list(n);
  return { ...rules.draw(ids, max => max-1), names:Object.fromEntries(ids.map(id => [id,id])) };
};
const result = (win, diff=0, score=0) => ({ win, hp:[10+diff,10], base:[10+score,10] });

test('所有可开赛人数都均分八组，每人每轮至多一场，组内单循环，前二分居两半区', () => {
  for (const n of [15,33]) assert.throws(() => draw(n));
  assert.throws(() => rules.draw([...list(16),'T1']));
  for (let n=16; n<=32; n++) {
    const c = draw(n);
    assert.equal(c.groups.length,8);
    assert.deepEqual(c.lots.slice().sort(),list(n).sort());
    assert.deepEqual(c.groups.flat().sort(),list(n).sort());
    const seen = new Set();
    const key = (a,b) => [a,b].sort().join('-');
    for (const r of c.rounds) {
      const teams = r.games.flatMap(g => g.teams);
      assert.equal(new Set(teams).size,teams.length);
      for (const g of r.games) {
        const pair = key(...g.teams);
        assert.ok(!seen.has(pair));
        seen.add(pair);
        g.result = result(-1);
      }
    }
    assert.equal(seen.size,n<=24 ? 8+2*(n-16) : 24+3*(n-24));
    for (const ids of c.groups) {
      assert.ok(ids.length>=Math.floor(n/8) && ids.length<=Math.ceil(n/8));
      for (const a of ids) for (const b of ids) if (a!==b) assert.ok(seen.has(key(a,b)));
    }
    const rows = rules.standings(c);
    const ko = rules.firstKnockout(rows);
    assert.deepEqual(ko.games.map(g=>g.teams.map(id=>{
      const row=rows.flat().find(r=>r.id===id);
      return row.group+row.place;
    }).join('-')),['A1-B2','C1-D2','E1-F2','G1-H2','B1-A2','D1-C2','F1-E2','H1-G2']);
    assert.throws(()=>rules.nextKnockout(ko.games));
    c.rounds.push(ko);
    for (let i=0;i<4;i++) {
      const r=c.rounds.at(-1);
      for (const g of r.games) g.result=result(0,1);
      if (i<3) c.rounds.push(rules.nextKnockout(r.games));
    }
    const ranks=rules.finalRanks(c);
    assert.deepEqual(ranks.map(r=>r.id).sort(),list(n).sort());
    assert.deepEqual(ranks.slice(0,4).map(r=>r.id),c.rounds.at(-1).games.flatMap(g=>g.teams));
    assert.deepEqual(ranks.map(r=>r.rank),list(n).map((_,i)=>i+1));
    for (const r of ranks) {
      assert.equal(r.played,r.draws);
      assert.equal(r.played,r.pts);
      assert.equal(r.played,rows.find(g=>g.some(t=>t.id===r.id)).length-1);
    }
    // 所有场次为平局时，同阶段场均分相同，按公开签号排列，不能优先多打一场的队。
    for (let i=1;i<n;i++) if (ranks[i].tier===ranks[i-1].tier) assert.ok(ranks[i].lot>ranks[i-1].lot);
  }
});

test('三队循环胜负看净血再看基础分。两队同分时直接交手优先于净血', () => {
  const c=draw(24);
  const [a,b,d]=c.groups[0];
  const games=c.rounds.map(r=>r.games[0]);
  games[0].result=result(0,4);
  games[1].result=result(0,3);
  games[2].result=result(0,1);
  assert.deepEqual(rules.standings(c)[0].map(r=>[r.id,r.pts,r.hp]),[[a,3,3],[b,3,-1],[d,3,-2]]);
  games.forEach(g=>g.result=result(0,1));
  games[1].result=result(0,1,2);
  assert.deepEqual(rules.standings(c)[0].map(r=>r.id),[b,a,d]);
  games.forEach(g=>g.result=result(-1));
  assert.deepEqual(rules.standings(c)[0].map(r=>r.id),[a,b,d]);
  const four=draw(32);
  // 1 胜 2、4，负 3。2 大胜 3、4。3 负 4。1、2 同积六分。
  const outcomes=[[0,1],[0,1],[0,0]];
  four.rounds.forEach((r,i)=>outcomes[i].forEach((win,j)=>{
    r.games[j].result=result(win,win===1 ? -1 : i===0 ? 1 : 5);
  }));
  const top=rules.standings(four)[0].slice(0,2);
  assert.equal(top[0].pts,6);
  assert.equal(top[1].pts,6);
  assert.ok(top[0].hp<top[1].hp);
  assert.equal(top[0].id,four.groups[0][0]);
  assert.equal(top[1].tie,'直接交手');
});

function setup(size=24) {
  const ids=list(size), events=[];
  const db={settings:{},teams:{},rooms:{},matches:[]};
  for (const id of ids) {
    const members=[{uid:id+'a'},{uid:id+'b'}];
    db.teams[id]={id,name:id,members,seats:members.map(acct=>({acct}))};
  }
  const cup=service({
    db,accounts:true,occupants:t=>t.seats,inTeamRoom:()=>false,personalBusy:()=>false,queueOf:()=>null,
    newCred:()=>'ABC123',hex:()=> '00001',safeEq:(a,b)=>a===b,audit:(...args)=>events.push(args),
    createRoom(mode,teams,opts) {
      assert.equal(opts.fmt,'duo');
      const id='R'+Object.keys(db.rooms).length;
      return db.rooms[id]={id,teams,mode,status:'waiting'};
    },
    startRoom:r=>{r.status='live';}, pause:(r,by)=>{if(r.status==='live') { r.status='paused'; r.pausedBy=by; }},
    resume:r=>{r.status='live'; r.pausedBy='';},markLobby:()=>{},flush:()=>{},
  });
  const admin=(action,fields={})=>cup.admin({t:'admin.cup'+action,id:db.cup?.id,revision:db.cup?.revision,...fields});
  const finish=(g,win=0)=>{
    const r=db.rooms[g.room];
    r.status='ended';
    r.state={final:result(win)};
    db.matches.push({id:r.id});
    cup.settle(r);
    return r;
  };
  assert.ok(admin('Open').ok);
  for (const t of Object.values(db.teams)) {
    assert.equal(cup.register(t,t.seats[0],{t:'cup.join',code:db.cup.code,id:db.cup.id}),undefined);
  }
  return {db,cup,admin,finish,events,c:db.cup};
}

test('报名校验、换场暂停、复核旧场重赛、双复核、发布与归档',()=>{
  const {db,cup,admin,finish,c,events}=setup();
  const t=db.teams.T1, b=t.seats[1];
  assert.equal(cup.snapshot('screen').code,undefined);
  assert.ok(admin('Start',{size:23}).err);
  assert.ok(admin('Start',{size:24,revision:0}).err);
  t.seats[1]=t.seats[0];
  assert.match(admin('Start',{size:24}).err,/不同账号/);
  t.seats[1]=b;
  assert.ok(admin('Start',{size:24,format:'groups'}).ok);
  assert.ok(admin('Start',{size:24}).err);
  assert.ok(admin('Next').err);
  assert.ok(admin('Confirm').err);
  assert.equal(cup.reserved(t.id),true);
  const games=()=>c.rounds[c.index].games;
  const complete=()=>games().forEach(g=>finish(g));
  const first=games()[0], original=finish(first);
  const revision=c.revision;
  cup.settle(original);
  assert.equal(c.revision,revision);
  games().slice(1).forEach(g=>finish(g));
  assert.ok(c.nextAt>Date.now());
  admin('Hold',{paused:true});
  cup.tick(c.nextAt+1);
  assert.equal(c.index,0);
  admin('Hold',{paused:false});
  cup.tick(c.nextAt+1);
  complete();
  cup.tick(c.nextAt+1);
  complete();
  assert.equal(c.phase,'review16');
  cup.tick(Date.now()+900000);
  assert.equal(c.rounds.length,3);
  assert.ok(admin('Retry',{round:0,index:0,reason:'复查'}).ok);
  assert.ok(db.matches[0].void);
  assert.equal(first.attempts.length,2);
  assert.equal(Object.keys(db.rooms).length,25);
  finish(first,1);
  assert.equal(c.phase,'review16');
  assert.ok(admin('Confirm').ok);
  assert.ok(admin('Confirm').err);
  assert.ok(admin('Retry',{round:0,index:0,reason:'已锁定'}).err);
  finish(games()[0],-1);
  games().slice(1).forEach(g=>finish(g));
  assert.equal(c.nextAt,0);
  assert.ok(admin('Next').err);
  assert.ok(admin('Award',{round:c.index,index:0,win:0}).err);
  assert.ok(admin('Retry',{round:c.index,index:0,reason:'平局重赛'}).ok);
  finish(games()[0]);
  for(let i=0;i<2;i++){cup.tick(c.nextAt+1);complete();}
  cup.tick(c.nextAt+1);
  finish(games()[0]);
  assert.ok(admin('Publish').err);
  finish(games()[1]);
  assert.equal(c.phase,'awards');
  cup.tick(Date.now()+900000);
  assert.equal(cup.snapshot('screen').ranks,undefined);
  assert.equal(cup.exportRows(false).length,1);
  assert.ok(admin('Publish').ok);
  assert.deepEqual(cup.snapshot('screen').ranks,c.ranks);
  assert.equal(cup.exportRows(false).length,25);
  assert.equal(cup.exportRows(true).length,41);
  assert.equal(cup.reserved(t.id),false);
  assert.ok(admin('Archive').ok);
  assert.equal(db.cupHistory.length,1);
  assert.ok(events.some(([action,data])=>action==='admin.cupRetry' && data.reason==='平局重赛'));
});

test('掉线仅暂停相应房间，裁定弃权计胜负不增加净胜值，16 队只打一轮小组赛',()=>{
  const {db,cup,admin,finish,c}=setup(16);
  assert.ok(admin('Start',{size:16,format:'groups'}).ok);
  const games=c.rounds[0].games, g=games[0],room=db.rooms[g.room], team=db.teams[g.teams[0]];
  const b=team.seats.pop();
  cup.checkSeats(room);
  assert.equal(room.status,'paused');
  assert.equal(db.rooms[games[1].room].status,'live');
  admin('Hold',{paused:true});
  assert.ok(room.graceLeft>0);
  team.seats.push(b);
  cup.checkSeats(room);
  assert.equal(room.status,'paused');
  admin('Hold',{paused:false});
  assert.equal(room.status,'live');
  room.status='aborted';
  cup.settle(room);
  games.slice(1).forEach(x=>finish(x));
  assert.equal(c.nextAt,0);
  assert.ok(admin('Award',{round:0,index:0,win:1,reason:'蓝方弃权'}).ok);
  assert.equal(c.phase,'review16');
  const group=rules.standings(c)[0];
  assert.deepEqual(group.map(r=>[r.pts,r.played,r.hp,r.score]),[[3,1,0,0],[0,1,0,0]]);
  assert.equal(group[0].id,g.teams[1]);
});


test('单败赛最低 10 队，直接开正式赛，轮空及胜者补齐下一轮，名次不重复',()=>{
  const small=setup(9);
  assert.match(small.admin('Start',{size:9}).err,/10–32/);
  for(let size=10;size<=32;size++){
    const {db,admin,cup,c,finish}=setup(size);
    assert.ok(admin('Start',{size}).ok);
    assert.ok(Object.values(db.rooms).every(r=>r.mode==='formal'));
    assert.ok(admin('Start',{size}).err);
    assert.ok(admin('Publish').err);
    assert.ok(admin('Next').err);
    assert.equal(c.phase,'knockout');
    const r=c.rounds[0];
    assert.equal(r.slots.filter(Boolean).length,(size<=16?16:32)-size);
    assert.deepEqual([...r.slots.filter(Boolean),...r.games.flatMap(g=>g.teams)].sort(),list(size).sort());
    let total=0;
    while(c.phase==='knockout'){
      const batch=c.rounds[c.index].games;
      const playing=batch.flatMap(g=>g.teams);
      assert.equal(new Set(playing).size,2*batch.length);
      for(const g of batch) finish(g,1);
      total+=batch.length;
      assert.ok(total<=size);
      if (c.nextAt) cup.tick(c.nextAt+1);
    }
    assert.equal(total,size);
    assert.equal(c.phase,'awards');
    assert.equal(cup.snapshot('screen').ranks,undefined);
    assert.ok(admin('Publish').ok);
    assert.equal(cup.exportRows(true).length,size+1);
    assert.equal(cup.exportRows(false).length,size+1);
    assert.deepEqual(c.ranks.map(row=>row.id).sort(),list(size).sort());
    assert.equal(c.ranks.reduce((n,row)=>n+row.played,0),2*size);
    assert.deepEqual(c.ranks.slice(0,4).map(row=>row.id),c.rounds.at(-1).games.flatMap(g=>g.teams.slice().reverse()));
  }
});

test('10–14 队按实际人数直接开首轮房间，轮空队不占场次',()=>{
  for (const [size,matches,byes] of [[10,2,6],[11,3,5],[12,4,4],[13,5,3],[14,6,2]]) {
    const {db,admin,c,cup,finish}=setup(size);
    assert.ok(admin('Start',{size}).ok);
    const first=cup.snapshot('screen').rounds[0];
    assert.equal(first.byes.length,byes);
    assert.equal(first.games.length,matches);
    assert.equal(Object.keys(db.rooms).length,matches);
    c.rounds[0].games.forEach(g=>finish(g));
    cup.tick(c.nextAt+1);
    const quarter=c.rounds[1].games.flatMap(g=>g.teams);
    assert.equal(new Set(quarter).size,8);
    for (const bye of first.byes) {
      assert.ok(quarter.includes(bye.id));
      assert.equal(cup.snapshot('team').rows.find(r=>r.id===bye.id).played,0);
    }
  }
});
