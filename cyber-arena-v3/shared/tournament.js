'use strict';

// 赛程与普通匹配、普通淘汰赛完全独立。每个赛程位置只保留一个有效结果。
const { randomInt } = require('node:crypto');
const letters = 'ABCDEFGH';
const game = (a, b, label) => ({ teams: [a, b], label, room: '', result: null, flag: '', attempts: [] });

function shuffle(values, random = randomInt) {
  const a = values.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function draw(entries, random = randomInt) {
  if (entries.length < 16 || entries.length > 32 || new Set(entries).size !== entries.length) {
    throw new Error('请确认 16–32 支不同的队伍');
  }
  const lots = shuffle(entries, random);
  // 额外名额和队伍各独立抽签，签号不与大小组绑定。
  const groups = Array.from(letters, () => []);
  const order = shuffle(groups, random);
  shuffle(lots, random).forEach((id, i) => order[i % 8].push(id));
  const rounds = [[[0,1],[2,3]], [[1,2],[3,0]], [[2,0],[1,3]]].map((pairs, i) => ({
    label: '小组赛第 ' + (i + 1) + ' 轮',
    games: groups.flatMap((ids, k) => pairs.filter(([a,b]) => ids[a] && ids[b])
      .map(([a,b]) => game(ids[a], ids[b], letters[k] + ' 组 · 第 ' + (i + 1) + ' 轮'))),
  })).filter(r => r.games.length);
  return { lots, groups, rounds };
}

function standings(cup) {
  const rows = new Map();
  cup.groups.forEach((ids, i) => ids.forEach(id => rows.set(id, {
    id, name: cup.names[id], group: letters[i], lot: cup.lots.indexOf(id) + 1,
    played: 0, wins: 0, draws: 0, losses: 0, pts: 0, hp: 0, score: 0,
  })));
  const games = cup.rounds.filter(r => !r.ko).flatMap(r => r.games).filter(g => g.result);
  for (const { teams, result } of games) {
    for (const [side, id] of teams.entries()) {
      const row = rows.get(id);
      row.played++;
      if (result.win === side) { row.pts += 3; row.wins++; }
      else if (result.win === -1) { row.pts++; row.draws++; }
      else row.losses++;
      if (result.hp) {
        row.hp += result.hp[side] - result.hp[1 - side];
        row.score += result.base[side] - result.base[1 - side];
      }
    }
  }
  return cup.groups.map(ids => {
    const group = ids.map(id => rows.get(id));
    // 三方循环胜负时不能做两两比较。只在同分集合恰为两队时使用直接交手。
    for (const a of group) {
      const tied = group.filter(b => b.pts === a.pts);
      if (tied.length !== 2) continue;
      const g = games.find(g => tied.every(b => g.teams.includes(b.id)));
      if (g && g.result.win >= 0) a.direct = g.teams[g.result.win] === a.id ? 1 : -1;
    }
    group.sort((a, b) => b.pts - a.pts || (b.direct || 0) - (a.direct || 0) ||
      b.hp - a.hp || b.score - a.score || a.lot - b.lot);
    group.forEach((row, i) => {
      row.place = i + 1;
      const prev = group[i-1];
      if (prev && row.pts === prev.pts) {
        row.tie = row.direct ? '直接交手' : row.hp !== prev.hp ? '净胜血量' :
          row.score !== prev.score ? '净胜基础分' : '签号';
      }
    });
    return group;
  });
}

function firstKnockout(groups) {
  const label = '16 进 8';
  return { ko: true, label, games: [0,2,4,6,1,3,5,7].map((i, n) =>
    game(groups[i][0].id, groups[i ^ 1][1].id, label + ' · ' + (n + 1))) };
}
const winner = g => g.teams[g.result.win];
const loser = g => g.teams[1 - g.result.win];
// 首轮把轮空分散到各半区，slots 中的空位依次填入实际胜者。
function directDraw(entries, random=randomInt) {
  const n=entries.length;
  if (n<10 || n>32 || new Set(entries).size!==n) throw new Error('单败赛需要 10–32 支不同的队伍');
  const lots=shuffle(entries, random);
  const target=2**(Math.ceil(Math.log2(n))-1);
  const label=n+' 进 '+target;
  const games=[], slots=Array(target).fill(null);
  const byeCount=2*target-n;
  for (let i=0;i<byeCount;i++) slots[Math.floor(i*target/byeCount)]=lots[i];
  for (let i=byeCount;i<n;i+=2) games.push(game(lots[i],lots[i+1],label+' · '+(games.length+1)));
  return {lots, groups:[], rounds:[{ko:true, label, games, slots}]};
}

function directRows(cup) {
  const map=new Map(cup.lots.map((id,i)=>[id,{
    id, name:cup.names[id], lot:i+1, played:0, wins:0, draws:0, losses:0, pts:0, hp:0, score:0,
  }]));
  for (const round of cup.rounds) {
    for (const [index,{teams,result:f}] of round.games.entries()) {
      if (!f) continue;
      teams.forEach((id,i)=>{
        const row=map.get(id);
        row.played++;
        if (f.win===i) row.wins++;
        else row.losses++;
        if (f.hp) {
          row.hp+=f.hp[i]-f.hp[1-i];
          row.score+=f.base[i]-f.base[1-i];
        }
        if (round.finals) row.tier=(index===0?1:3)+(f.win===i?0:1);
        else if (f.win!==i) row.tier=(round.slots?.length || round.games.length)+1;
      });
    }
  }
  return [...map.values()];
}

function directRanks(cup) {
  const rows=directRows(cup);
  rows.sort((a,b)=>a.tier-b.tier || b.hp*a.played-a.hp*b.played ||
    b.score*a.played-a.score*b.played || a.lot-b.lot);
  return rows.map((r,i)=>({...r,rank:i+1,title:['冠军','亚军','季军','第四名'][i] ||
    (i<8?'八强':i<16?'十六强':'三十二强')}));
}

function nextKnockout(games, slots) {
  if (games.some(g => !g.result || g.result.win < 0)) throw new Error('未决场次不能推进');
  if (slots) {
    let j=0;
    const ids=slots.map(id=>id || winner(games[j++]));
    const label=ids.length+' 进 '+ids.length/2;
    return {ko:true,label,games:Array.from({length:ids.length/2},(_,i)=>
      game(ids[2*i],ids[2*i+1],label+' · '+(i+1)))};
  }
  if (games.length === 2) return { ko: true, finals:true, label: '决赛与季军赛', games: [
    game(winner(games[0]), winner(games[1]), '决赛'), game(loser(games[0]), loser(games[1]), '季军赛'),
  ] };
  const label = games.length === 8 ? '8 进 4' : '半决赛';
  return { ko: true, label, games: Array.from({ length: games.length / 2 }, (_, i) =>
    game(winner(games[i*2]), winner(games[i*2+1]), label + ' · ' + (i + 1))) };
}

function finalRanks(cup) {
  const [sixteen, eight, , finals] = cup.rounds.filter(r => r.ko);
  const tier = new Map();
  sixteen.games.forEach(g => tier.set(loser(g), 9));
  eight.games.forEach(g => tier.set(loser(g), 5));
  finals.games.forEach((g,i) => {
    tier.set(winner(g), 1 + i * 2);
    tier.set(loser(g), 2 + i * 2);
  });
  const rows = standings(cup).flat().map(row => ({ ...row, tier: tier.get(row.id) || 17 }));
  rows.sort((a,b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    for (const k of ['pts','hp','score']) {
      const diff = b[k] * a.played - a[k] * b.played;
      if (diff) return diff;
    }
    return a.lot - b.lot;
  });
  return rows.map((row,i) => ({
    ...row, rank: i+1, title: ['冠军','亚军','季军','第四名'][i] || (i < 8 ? '八强' : i < 16 ? '十六强' : '小组赛'),
  }));
}

module.exports = { directDraw, directRows, directRanks, draw, standings, firstKnockout, nextKnockout, finalRanks };
