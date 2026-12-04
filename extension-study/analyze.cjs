"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const E=require("./engine.cjs"),C=require("./collect.cjs"),p=require("./protocol.json"),schedule=require("./prepared/schedule.json"),{xorshift}=require("../lib.cjs");
const ROOT=__dirname;
function stats(w){
 const t=w.state.towns[0],people=t.people,counts=t.counts;
 const completed=(kind)=>Object.entries(t.extension[kind]).filter(([,v])=>v>=3).map(([name])=>name);
 const completionTicks={};
 for(const kind of ["research","build"]){
  const names=kind==="research"?Object.keys(E.TECH):Object.keys(E.BUILDINGS);
  for(const name of names){
   let progress=0;
   for(const e of t.extension.events)if(e.action===kind+"_"+name){
    progress=Math.min(3,progress+((kind==="research"&&e.job==="scholar")||(kind==="build"&&e.job==="builder")?2:1));
    if(progress===3){completionTicks[kind+"_"+name]=e.tick;break;}
   }
  }
 }
 return {id:w.world.id,seed:w.world.seed,arm:w.world.arm,days:w.world.days,
  health:people.reduce((n,a)=>n+a.hp,0)/4,survival:people.filter(a=>a.alive).length/4,
  hungerDamage:people.reduce((n,a)=>n+a.hungerLoss,0),exhaustionDamage:people.reduce((n,a)=>n+a.exhaustionLoss,0),
  meanDaysAlive:people.reduce((n,a)=>n+(a.alive?w.world.days:a.deathTick/3),0)/4,
  finalRoles:people.map(a=>a.extension.job),jobSwitches:people.reduce((n,a)=>n+a.extension.jobChanges,0),
  completedTechnologies:completed("tech"),completedBuildings:completed("buildings"),completionTicks,
  contributionActions:t.extension.contributions,contributionShareMax:Math.max(...t.extension.contributions)/Math.max(1,t.extension.contributions.reduce((a,b)=>a+b,0)),
  counts,finalResources:people.map(a=>({id:a.id,alive:a.alive,hp:a.hp,food:a.food,energy:a.energy,cash:a.cash,wood:a.wood})),
  stateHash:w.stateHash};
}
function quantile(xs,q){const a=xs.slice().sort((a,b)=>a-b),v=(a.length-1)*q,i=Math.floor(v);return a[i]+(a[Math.min(i+1,a.length-1)]-a[i])*(v-i);}
function main(){
 C.verify();const data=C.rows(ROOT),ix=C.index(data);
 const rows=[],replays=[];let totalAccepted=0;
 for(const world of schedule){
  const file=path.join(ROOT,"data/worlds/"+world.id+".json");if(!fs.existsSync(file))throw Error("INCOMPLETE_WORLD: "+world.id);
  const w=JSON.parse(fs.readFileSync(file));assert.equal(w.ticks,world.days*3);assert.equal(w.stateHash,E.hash(w.state));assert.deepEqual(w.world,world);
  const s=E.create(world.seed,world.days,world.flags);s.scenario=world.climate;
  const opportunities={delivery:0,repayment:0};let accepted=0;
  for(const frame of w.frames){
   assert(E.P.start(s));let offset=0;
   for(const t of s.towns)for(const [i,a]of E.P.order(s,t).entries()){
    const [town,id,k]=frame.actions[offset++];assert.equal(town,t.k);assert.equal(id,a.id);
    if(t.k===0){
     const row=ix.accepted.get(world.id+"__"+s.tick+"__"+a.id);assert(row);assert.equal(row.action,k);assert.equal(row.beforeHash,E.hash(s));
     const input={observation:E.observation(s,t,a,E.P.order(s,t).length-i-1),legal:E.legal(s,t,a),instructions:p.design.systemInstruction};
     assert.equal(E.hash(input),row.inputHash);opportunities.delivery+=input.legal.includes("deliver");opportunities.repayment+=input.legal.includes("repay");
     E.act(s,t,a,k);assert.equal(row.afterActionHash,E.hash(s));accepted++;
    }else{
     assert.equal(k,E.P.choose(s,t,a,E.P.context(s,t,a)));E.act(s,t,a,k);
    }
   }
   assert.equal(offset,frame.actions.length);E.P.finish(s);assert.equal(frame.stateHash,E.hash(s));
  }
  assert.equal(w.stateHash,E.hash(s));totalAccepted+=accepted;rows.push({...stats(w),accepted,opportunities});replays.push({id:world.id,passed:true,accepted});
 }
 assert.equal([...ix.accepted.values()].filter(x=>x.stage==="study").length,totalAccepted);
 const pairs=p.design.seedUnits.map(seed=>{const a=rows.find(r=>r.seed===seed&&r.arm==="baseline"),b=rows.find(r=>r.seed===seed&&r.arm==="full");return{seed,baselineHealth:a.health,fullHealth:b.health,difference:b.health-a.health,baselineSurvival:a.survival,fullSurvival:b.survival};});
 const effect=pairs.reduce((n,x)=>n+x.difference,0)/pairs.length,rng=xorshift(p.estimands.bootstrapSeed),boot=[];
 for(let i=0;i<p.estimands.bootstrapDraws;i++){let n=0;for(let k=0;k<pairs.length;k++)n+=pairs[Math.floor(rng()*pairs.length)].difference;boot.push(n/pairs.length);}
 const summary={complete:true,worlds:rows.length,acceptedStudy:totalAccepted,independentPairedSeeds:pairs.length,primary:{outcome:"Day-10 mean founder health; deceased founders zero",differenceFullMinusBaseline:effect,exploratory95Interval:[quantile(boot,.025),quantile(boot,.975)]},pairs,rows,accounting:C.accounted(data,p),
  note:"World seeds are the paired units. This is a bundled intervention; six-seed intervals are exploratory. No equilibrium or separate feature effect is estimated."};
 C.save(ROOT,"results/summary.json",summary);C.save(ROOT,"verification/replay-audit.json",{passed:true,registeredSourceVerified:true,worlds:replays});
 console.log(JSON.stringify({...summary,pairs:undefined,rows:undefined}));
}
if(require.main===module)main();module.exports={stats,quantile};
