'use strict';
// 讲解房间仅保存在内存中，与比赛、成绩和卡牌房间隔离。
const express=require('express');
const crypto=require('node:crypto');
const QRCode=require('qrcode');
module.exports=function lessonRoutes(auth, roles) {
  const router=express.Router(),rooms=new Map();
  const maxIdle=90*60*1000;
  const clean=()=>{for(const [code,r] of rooms)if(Date.now()-r.at>maxIdle)rooms.delete(code)};
  setInterval(clean,60000).unref();
  function state(r,key){
    const counts=[0,0,0];
    for(const choice of r.votes.values())counts[choice]++;
    return {...r.slide,code:r.code,rev:r.rev,counts,mine:r.votes.get(key)??-1};
  }
  function valid(s){
    return typeof s.id==='string'&&/^a([1-9]|1[0-6])$/.test(s.id)&&Number.isInteger(s.step)&&s.step>=0&&s.step<=6
       &&[-1,0,1,2].includes(s.selected)&&['show','fast','finished'].every(k=>typeof s[k]==='boolean')
       &&(!s.fast||['a1','a5','a7','a9','a12','a14'].includes(s.id));
  }
  function change(r,s) {
    if(s.id!==r.slide?.id||s.step!==r.slide?.step||(!s.show&&r.slide?.show))r.votes.clear();
    const {id,step,selected,show,fast,finished}=s;
    r.slide={id,step,selected,show,fast,finished};
    r.at=Date.now();r.rev++;
  }
  const host=[auth,roles('host','owner')];
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');next()});
  router.post('/open',host,async(req,res)=>{
    if(!req.body||!valid(req.body))return res.sendStatus(400);
    clean();
    if(rooms.size>=80)return res.sendStatus(429);
    let code;
    do code=String(crypto.randomInt(10000,100000));while(rooms.has(code));
    const r={code,owner:req.user.id,rev:0,votes:new Map()};
    change(r,req.body);
    const url=req.protocol+'://'+req.get('host')+'/card/learn.html?join='+code;
    rooms.set(code,r);
    try{
      const qr=await QRCode.toDataURL(url,{width:320,margin:2});
      r.qr=qr;res.json({...state(r),qr});
    }catch{rooms.delete(code);res.sendStatus(500)}
  });
  router.param('code',(req,res,next,code)=>{
    const r=rooms.get(code);
    if(!r||Date.now()-r.at>maxIdle)return res.sendStatus(404);
    req.lesson=r;next();
  });
  router.post('/:code/control',host,(req,res)=>{
    const r=req.lesson;
    if(req.user.id!==r.owner)return res.sendStatus(403);
    if(req.body?.resume){r.at=Date.now();return res.json({...state(r),qr:r.qr})}
    if(req.body?.end){rooms.delete(r.code);return res.json({ended:true})}
    if(!req.body||!valid(req.body)||req.body.rev!==r.rev)return res.sendStatus(409);
    change(r,req.body);res.json(state(r));
  });
  router.post('/:code/visit',(req,res)=>{
    const r=req.lesson,{device,choice,rev}=req.body||{};
    if(typeof device!=='string'||!/^[a-f0-9]{32}$/.test(device))return res.sendStatus(400);
    if(choice!==undefined){
      if(![0,1,2].includes(choice)||!([5,6].includes(r.slide.step))||r.slide.show||rev!==r.rev)return res.sendStatus(409);
      if(!r.votes.has(device)&&r.votes.size>=1000)return res.sendStatus(429);
      r.votes.set(device,choice);
    }
    res.json(state(r,device));
  });
  return router;
};
