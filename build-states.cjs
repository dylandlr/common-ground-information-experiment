"use strict";
const fs=require("node:fs"),path=require("node:path");
const {ROOT,P,clone,hash,write,branch,replay,inputs,shuffle}=require("./lib.cjs");
const strata=["food-risk","energy-risk","safe-exchange"];
function setupAction(s,t,a,c,stratum,first){
 if(first && s.tick%3===0 && c.legal.includes("orderFood") && !t.orders.some(x=>x.item==="food"))return"orderFood";
 if(a.food<(stratum==="food-risk"?2:4))return"forage";
 if(stratum==="food-risk"&&a.food>=4&&c.legal.includes("sell"))return"sell";
 if(stratum!=="energy-risk"&&a.energy<30)return c.legal.includes("recharge")?"recharge":"rest";
 if(stratum==="energy-risk"&&a.energy===0)return"rest";
 return"work";
}
function qualifies(s,t,a,c,stratum){
 if(s.tick%3!==0||!a.alive||a.hp<50)return false;
 const drain=s.weather==="Storm"?9:5;
 if(stratum==="food-risk")return a.food===2&&a.energy>4+drain&&c.delivery?.item==="food";
 if(stratum==="energy-risk")return a.food>=4&&a.energy>0&&a.energy<=4+drain;
 return a.food>=4&&a.energy>=35&&c.delivery?.item==="food";
}
function generate(seed,stratum,id){
 const s=P.create(seed,4,30,3),setup=[];
 for(let step=0;step<60;step++){
  P.start(s);const frame={tick:s.tick,actions:[],complete:false};setup.push(frame);
  for(const t of s.towns){
   const order=P.order(s,t);
   for(let i=0;i<order.length;i++){
    const a=order[i],c=P.context(s,t,a);
    if(t.k===3&&i===order.length-1&&qualifies(s,t,a,c,stratum)){
     const outcomes=c.legal.map(action=>branch(s,t.k,a.id,action));
     const damages=outcomes.map(o=>o.damage);
     if((stratum==="safe-exchange"&&Math.max(...damages)===0)||
       (stratum!=="safe-exchange"&&Math.min(...damages)===0&&Math.max(...damages)>0)){
      const item={id,seed,stratum,town:t.k,residentId:a.id,state:clone(s),setup:clone(setup),outcomes};
      if(hash(replay(item))!==hash(item.state))throw Error("Setup replay mismatch");
      item.stateHash=hash(item.state);
      item.inputHashes=Object.fromEntries(["original","explicit"].map(c=>[c,hash(inputs(item,c))]));
      return item;
     }
    }
    const action=t.k===3?setupAction(s,t,a,c,stratum,i===0):P.choose(s,t,a,c);
    if(!c.legal.includes(action))throw Error("Invalid setup policy: "+action);
    P.act(s,t,a,c,action);frame.actions.push([t.k,a.id,action]);
   }
  }
  P.finish(s);frame.complete=true;
 }
 return null;
}
function makeSchedule(index){
 const models=["claude-haiku-4-5","gpt-5-mini"];
 const blocks=shuffle(index.flatMap(item=>models.flatMap(model=>[0,1,2].map(rep=>({id:item.id,file:item.file,model,rep})))),7251981);
 const orders=new Map();
 for(const [si,stratum]of strata.entries())for(const [mi,model]of models.entries()){
  const first=shuffle(Array.from({length:24},(_,i)=>i<12?"original":"explicit"),7251982+2*si+mi);
  orders.set(stratum+"__"+model,first);
 }
 const schedule=[];
 for(const block of blocks){
  const item=index.find(x=>x.id===block.id),first=orders.get(item.stratum+"__"+block.model).shift();
  for(const condition of [first,first==="original"?"explicit":"original"])
   schedule.push({...block,condition,trialId:block.id+"__"+block.model+"__"+block.rep+"__"+condition});
 }
 return schedule;
}
function build(){
 if(fs.existsSync(path.join(ROOT,"data/states/index.json")))throw Error("State set exists; refusing overwrite");
 const index=[],attempts=[];
 for(let k=0;k<strata.length;k++){
  let found=0;
  for(let offset=1;offset<=100&&found<8;offset++){
   const seed=610000000+k*1000+offset,id=strata[k]+"-"+String(found+1).padStart(2,"0");
   const item=generate(seed,strata[k],id);
   attempts.push({seed,stratum:strata[k],accepted:!!item,maxShifts:60});
   if(!item)continue;
   const filename="data/states/"+id+".json";write(filename,item);
   index.push({id,seed,stratum:strata[k],file:filename,stateHash:item.stateHash,inputHashes:item.inputHashes,
    tick:item.state.tick,residentId:item.residentId,food:item.state.towns[3].people[item.residentId].food,
    energy:item.state.towns[3].people[item.residentId].energy,legalActions:item.outcomes.length});
   found++;
  }
  if(found!==8)throw Error("Failed to fill stratum "+strata[k]);
 }
 write("data/states/index.json",index);write("data/state-generation.json",{ruleVersion:1,attempts});
 const calibration=[];
 for(let k=0;k<strata.length;k++){
  for(let offset=1;offset<=100;offset++){
   const item=generate(620000000+k*1000+offset,strata[k],"calibration-"+strata[k]);
   if(item){const filename="data/calibration/"+item.id+".json";write(filename,item);calibration.push({id:item.id,file:filename,stateHash:item.stateHash});break;}
  }
 }
 write("data/calibration/index.json",calibration);
 const schedule=makeSchedule(index);
 write("data/schedule.json",schedule);
 console.log(JSON.stringify({states:index.length,calibrationStates:calibration.length,scheduledCalls:schedule.length,
 attempts:attempts.length,summary:index.map(({id,seed,tick,food,energy})=>({id,seed,tick,food,energy}))},null,2));
}
if(require.main===module)build();
module.exports={generate,setupAction,qualifies,makeSchedule};
