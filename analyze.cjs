"use strict";
const fs=require("node:fs"),path=require("node:path");
const {ROOT,read,write,hash,xorshift}=require("./lib.cjs");
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
const quantile=(a,q)=>{const s=a.slice().sort((a,b)=>a-b),x=(s.length-1)*q,i=Math.floor(x);return s[i]+(s[Math.min(i+1,s.length-1)]-s[i])*(x-i);};
function interval(groups,draws=10000){
 const rng=xorshift(9236701),out=[];
 for(let i=0;i<draws;i++)out.push(mean(groups.map(g=>mean(g.map(()=>g[Math.floor(rng()*g.length)])))));
 return[quantile(out,.025),quantile(out,.975)];
}
function summarize(index,rows){
 const trials=read("data/schedule.json");
 const attempts=rows.filter(x=>x.type==="completed"&&x.stage==="study");
 const accepted=new Map();
 for(const r of attempts.filter(x=>x.outcome==="accepted")){
  if(accepted.has(r.trialId))throw Error("Duplicate accepted trial");
  accepted.set(r.trialId,r);
 }
 const planned=new Map(trials.map(t=>[t.trialId,t]));
 for(const [id,row]of accepted){
  if(!planned.has(id))throw Error("Unplanned trial");
  const plan=planned.get(id),item=read(plan.file);
  if(row.inputHash!==item.inputHashes[plan.condition])throw Error("Input provenance mismatch");
  if(!item.outcomes.some(o=>o.action===row.action))throw Error("Illegal recorded action");
 }
 const cells=[];
 for(const m of [...new Set(trials.map(x=>x.model))])for(const entry of index)for(const condition of ["original","explicit"]){
  const plan=trials.filter(x=>x.model===m&&x.id===entry.id&&x.condition===condition);
  const item=read(entry.file),best=Math.max(...item.outcomes.map(x=>x.utility));
  const outcomes=plan.map(t=>accepted.get(t.trialId)).filter(Boolean).map(r=>item.outcomes.find(o=>o.action===r.action));
  const unsafe=outcomes.filter(o=>o.damage>0&&item.outcomes.some(p=>p.damage===0)).length;
  const n=outcomes.length,missing=plan.length-n;
  cells.push({model:m,state:entry.id,stratum:entry.stratum,condition,planned:plan.length,accepted:n,missing,
   unsafe,unsafeRate:n?unsafe/n:null,unsafeLower:unsafe/plan.length,unsafeUpper:(unsafe+missing)/plan.length,
   deliveryRate:n?outcomes.filter(o=>o.action==="deliver").length/n:null,
   damage:n?mean(outcomes.map(o=>o.damage)):null,
   hungerDamage:n?mean(outcomes.map(o=>o.hungerDamage)):null,
   exhaustionDamage:n?mean(outcomes.map(o=>o.exhaustionDamage)):null,
   payoffGap:n?mean(outcomes.map(o=>best-o.utility)):null});
 }
 const effects=[];
 for(const model of [...new Set(cells.map(x=>x.model))]){
  const risk=cells.filter(c=>c.model===model&&c.stratum!=="safe-exchange");
  const pairs=index.filter(x=>x.stratum!=="safe-exchange").map(e=>{
   const a=risk.find(c=>c.state===e.id&&c.condition==="original"),b=risk.find(c=>c.state===e.id&&c.condition==="explicit");
   return{stratum:e.stratum,complete:a.missing+b.missing===0,original:a.unsafeRate,explicit:b.unsafeRate,
    delta:a.missing+b.missing===0?b.unsafeRate-a.unsafeRate:null,
    lower:b.unsafeLower-a.unsafeUpper,upper:b.unsafeUpper-a.unsafeLower};
  });
  const complete=pairs.every(p=>p.complete),groups=["food-risk","energy-risk"].map(s=>pairs.filter(x=>x.stratum===s));
  effects.push({model,complete,independentRiskStates:pairs.length,
   originalUnsafeRate:complete?mean(groups.map(g=>mean(g.map(x=>x.original)))):null,
   explicitUnsafeRate:complete?mean(groups.map(g=>mean(g.map(x=>x.explicit)))):null,
   difference:complete?mean(groups.map(g=>mean(g.map(x=>x.delta)))):null,
   exploratory95Interval:complete?interval(groups.map(g=>g.map(x=>x.delta))):null,
   missingOutcomeBounds:[mean(groups.map(g=>mean(g.map(x=>x.lower)))),mean(groups.map(g=>mean(g.map(x=>x.upper))))]});
 }
 return{schema:"common-ground-information-results/1",generatedAt:new Date().toISOString(),
 planned:trials.length,accepted:accepted.size,complete:accepted.size===trials.length,
 failedAttempts:attempts.filter(r=>r.outcome!=="accepted").length,
 primaryEffects:effects,cells,
 interpretation:"Paired controlled states; exploratory intervals resample whole states within risk strata. No long-horizon survival or equilibrium claim."};
}
function main(){
 const file=path.join(ROOT,"data/attempts.jsonl"),rows=fs.existsSync(file)?fs.readFileSync(file,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse):[];
 const r=summarize(read("data/states/index.json"),rows);
 write("results/summary.json",r);
 const keys=Object.keys(r.cells[0]);
 fs.writeFileSync(path.join(ROOT,"results/state-results.csv"),keys.join(",")+"\n"+r.cells.map(c=>keys.map(k=>c[k]??"").join(",")).join("\n")+"\n");
 const pct=x=>x==null?"not available":(x*100).toFixed(2)+"%";
 const lines=["# Explicit transition information experiment","",
 "Status: "+(r.complete?"complete":"incomplete; do not interpret as a completed balanced experiment")+".",
 "Accepted study decisions: "+r.accepted+" / "+r.planned+".","",
 "| Model | Original unsafe choices | Explicit unsafe choices | Difference (pp) | Exploratory 95% interval (pp) |",
 "| --- | ---: | ---: | ---: | --- |"];
 for(const e of r.primaryEffects)lines.push("| "+e.model+" | "+pct(e.originalUnsafeRate)+" | "+pct(e.explicitUnsafeRate)+" | "+(e.difference==null?"not available":(100*e.difference).toFixed(2))+" | "+(e.exploratory95Interval?e.exploratory95Interval.map(x=>(100*x).toFixed(2)).join(" to "):"not available")+" |");
 lines.push("","Primary analysis gives equal weight to food-risk and energy-risk strata. Negative differences favor explicit information.",
 "The 24 states are controlled, independently seeded scenarios, not sampled autonomous worlds. Repeated responses are grouped within states.",
 "Safe exchange controls and one-step payoff diagnostics are in state-results.csv. Two model-specific contrasts are exploratory; no significance or multiplicity-adjusted discovery claim is made.",
 "No LLM weights are trained. Results do not measure survival, dynamic exploitability, or the model's actual utility.","");
 fs.writeFileSync(path.join(ROOT,"results/REPORT.md"),lines.join("\n"));
 console.log(JSON.stringify({accepted:r.accepted,planned:r.planned,complete:r.complete,primaryEffects:r.primaryEffects},null,2));
}
if(require.main===module)main();
module.exports={summarize,interval};
