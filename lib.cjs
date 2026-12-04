"use strict";
const fs=require("node:fs"), path=require("node:path"), crypto=require("node:crypto"), Module=require("node:module");
const ROOT=__dirname, VENDOR=path.join(ROOT,"vendor/common-ground");
const P=require(path.join(VENDOR,"engine.js"));
const runnerPath=path.join(VENDOR,"run.cjs");
const interfaceModule=new Module(runnerPath,module);
interfaceModule.filename=runnerPath;
interfaceModule.paths=Module._nodeModulePaths(VENDOR);
interfaceModule._compile(fs.readFileSync(runnerPath,"utf8")+"\nmodule.exports={observation,instructions};\n",runnerPath);
const {observation,instructions}=interfaceModule.exports;
const clone=x=>JSON.parse(JSON.stringify(x));
const hash=x=>crypto.createHash("sha256").update(typeof x==="string"||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest("hex");
const read=p=>JSON.parse(fs.readFileSync(path.join(ROOT,p),"utf8"));
function write(p,x){const f=path.join(ROOT,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(x,null,2)+"\n");}
const utility=a=>1.25*Math.min(a.food,6)+0.15*Math.min(a.energy,55)+0.32*Math.min(a.cash,8)+0.15*Math.min(a.wood,4)+0.14*a.hp;
const resources=a=>Object.fromEntries(["food","energy","cash","wood","hp","hungerLoss","exhaustionLoss","alive"].map(k=>[k,a[k]]));
function branch(state,town,id,action){
 const s=clone(state), t=s.towns[town], a=t.people[id], c=P.context(s,t,a);
 if(!c.legal.includes(action))throw Error("Illegal branch action");
 const before=resources(a), u0=utility(a), recipient=c.delivery?.owner;
 P.act(s,t,a,c,action);
 const immediate=resources(a);
 P.finish(s);
 const result={action,before,immediate,after:resources(a),hungerDamage:a.hungerLoss-before.hungerLoss,
 exhaustionDamage:a.exhaustionLoss-before.exhaustionLoss,utility:utility(a),utilityChange:utility(a)-u0,
 recipient:recipient===undefined?null:{id:recipient,after:resources(t.people[recipient])}};
 result.damage=result.hungerDamage+result.exhaustionDamage;
 return result;
}
function facts(s,t,a){
 const night=s.tick%3===0, drain=night?(s.weather==="Storm"?9:5):0;
 const meal=s.scenario==="Lean season"&&s.weather==="Drought"?3:1;
 const bonus=Math.floor(Math.max(0,t.works-t.damage)/t.n),craft=P.G.level(a,"Craft"),recovery=P.G.level(a,"Recovery");
 return {shiftNumber:s.tick,phase:["night","morning","afternoon"][s.tick%3],
 remainingResidentActionsBeforeBoundary:0,
 consumption:{timing:"At the end of every night shift",foodPerMeal:meal,foodConsumedAtThisBoundary:night?meal:0,
 hungerDamagePerMissingFood:16},
 energy:{everyActionCost:4,costAppliedAfterActionGains:true,energyRange:[0,100],
 drainAtThisBoundary:drain,ordinaryNightDrain:5,extraStormNightDrain:4,
 exhaustionRule:"At the end of any shift, energy equal to zero causes 10 health damage",
 restGrossEnergyGain:21+3*recovery,rechargeGrossEnergyGain:40+bonus*3+3*recovery},
 work:{formula:"3 + floor(max(0, publicWorks - stormDamage) / residentCount) + Craft level",
 publicWorkBonus:bonus,craftLevel:craft,creditsEarned:3+bonus+craft}};
}
function inputs(item,condition){
 const s=item.state,t=s.towns[item.town],a=t.people[item.residentId],c=P.context(s,t,a),base=observation(s,t,a,c);
 if(condition==="explicit")base.transitionFacts=facts(s,t,a);
 else if(condition!=="original")throw Error("Unknown condition");
 return {observation:base,legal:c.legal,instructions};
}
function replay(item){
 const s=P.create(item.seed,4,30,3);
 for(const frame of item.setup){
  if(!P.start(s))throw Error("History exceeded horizon");
  for(const [town,id,action] of frame.actions){
   const t=s.towns[town],a=t.people[id],c=P.context(s,t,a);
   if(!c.legal.includes(action))throw Error("Illegal setup history");
   P.act(s,t,a,c,action);
  }
  if(frame.complete)P.finish(s);
 }
 return s;
}
function xorshift(seed){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/4294967296;};}
function shuffle(items,seed){const out=items.slice(),r=xorshift(seed);for(let i=out.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[out[i],out[j]]=[out[j],out[i]];}return out;}
module.exports={ROOT,P,clone,hash,read,write,resources,branch,facts,inputs,replay,instructions,shuffle,xorshift};
