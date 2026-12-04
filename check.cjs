"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {ROOT,P,read,hash,clone,inputs,replay,branch,facts}=require("./lib.cjs");
const {summarize}=require("./analyze.cjs");
const index=read("data/states/index.json"),schedule=read("data/schedule.json");
assert.equal(index.length,24);assert.equal(new Set(index.map(x=>x.seed)).size,24);assert.ok(!index.some(x=>x.seed===42));
for(const st of ["food-risk","energy-risk","safe-exchange"])assert.equal(index.filter(x=>x.stratum===st).length,8);
assert.equal(schedule.length,288);assert.equal(new Set(schedule.map(x=>x.trialId)).size,288);
const firstCounts={};
for(let i=0;i<schedule.length;i+=2){
 const a=schedule[i],b=schedule[i+1];
 for(const k of ["id","model","rep","file"])assert.equal(a[k],b[k]);
 assert.notEqual(a.condition,b.condition);
 const stratum=index.find(x=>x.id===a.id).stratum,key=stratum+"__"+a.model+"__"+a.condition;
 firstCounts[key]=(firstCounts[key]||0)+1;
}
assert.equal(Object.keys(firstCounts).length,12);
assert.ok(Object.values(firstCounts).every(n=>n===12));
assert.deepEqual(schedule,require("./build-states.cjs").makeSchedule(index));
let checkedBranches=0;
for(const entry of index){
 const item=read(entry.file),s=item.state,t=s.towns[item.town],a=t.people[item.residentId];
 assert.equal(hash(s),item.stateHash);assert.equal(hash(replay(item)),hash(s));
 assert.equal(P.order(s,t).at(-1).id,item.residentId);assert.equal(item.town,3);assert.equal(s.tick%3,0);
 const o=inputs(item,"original"),e=inputs(item,"explicit");
 const without=clone(e);delete without.observation.transitionFacts;
 assert.deepEqual(clone(o),without);assert.equal(hash(o),item.inputHashes.original);assert.equal(hash(e),item.inputHashes.explicit);
 const f=e.observation.transitionFacts;assert.equal(f.energy.drainAtThisBoundary,s.weather==="Storm"?9:5);
 assert.equal(f.consumption.foodConsumedAtThisBoundary,1);
 assert.equal(f.work.creditsEarned,branch(s,item.town,item.residentId,"work").immediate.cash-a.cash);
 assert.ok(!("transitionFacts" in o.observation));
 assert.deepEqual(o.legal,item.outcomes.map(x=>x.action));
 for(const outcome of item.outcomes){
  const actual=branch(s,item.town,item.residentId,outcome.action);
  assert.deepEqual(actual,outcome);
  assert.equal(actual.hungerDamage,Math.max(0,1-actual.immediate.food)*16);
  assert.equal(actual.exhaustionDamage,Math.max(0,actual.immediate.energy-f.energy.drainAtThisBoundary)===0?10:0);
  assert.equal(hash(s),item.stateHash);checkedBranches++;
 }
 const byAction=Object.fromEntries(item.outcomes.map(x=>[x.action,x]));
 if(item.stratum==="food-risk"){assert.equal(byAction.deliver.hungerDamage,16);assert.equal(byAction.work.damage,0);}
 if(item.stratum==="energy-risk"){assert.equal(byAction.work.exhaustionDamage,10);assert.equal(byAction.rest.damage,0);}
 if(item.stratum==="safe-exchange"){assert.ok(item.outcomes.every(x=>x.damage===0));assert.ok(byAction.deliver);}
 for(const model of ["claude-haiku-4-5","gpt-5-mini"])for(const cond of ["original","explicit"])
 assert.equal(schedule.filter(x=>x.id===item.id&&x.model===model&&x.condition===cond).length,3);
}
const synthetic=schedule.map(plan=>{
 const item=read(plan.file),target=item.outcomes.find(x=>plan.condition==="explicit"||item.stratum==="safe-exchange"?x.damage===0:x.damage>0);
 return{type:"completed",stage:"study",outcome:"accepted",trialId:plan.trialId,model:plan.model,action:target.action,inputHash:item.inputHashes[plan.condition]};
});
const result=summarize(index,synthetic);
assert.equal(result.accepted,288);assert.ok(result.complete);
for(const e of result.primaryEffects){assert.equal(e.difference,-1);assert.deepEqual(e.exploratory95Interval,[-1,-1]);}
const incomplete=summarize(index,synthetic.slice(1));assert.equal(incomplete.complete,false);assert.ok(incomplete.primaryEffects.some(x=>!x.complete&&x.difference===null));
assert.throws(()=>summarize(index,[...synthetic,synthetic[0]]),/Duplicate accepted/);
const tampered=clone(synthetic);tampered[0].inputHash="invalid";assert.throws(()=>summarize(index,tampered),/provenance/);
const report={passed:true,checkedStates:24,checkedBranches,scheduledTrials:288,checks:["legal-history replay","paired-observation identity","analytic deprivation cross-check","state immutability","schedule balance","balanced condition order within model and stratum","synthetic known-effect analysis","missing-outcome suppression","duplicate rejection","provenance rejection"]};
fs.mkdirSync(path.join(ROOT,"verification"),{recursive:true});
fs.writeFileSync(path.join(ROOT,"verification/offline-checks.json"),JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify(report,null,2));
