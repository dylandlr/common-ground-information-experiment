"use strict";
const fs=require("node:fs"),path=require("node:path");
const E=require("./engine.cjs"),protocol=require("./protocol.json");
function safety(s,t,a){
 const meal=s.scenario==="Lean season"&&s.weather==="Drought"?3:1;
 if(a.food<Math.max(3,meal+1))return "forage";
 if(a.energy<28)return a.cash>0?"recharge":"rest";
 if(a.hp<80)return "rest";
 return null;
}
function choose(s,t,a,controller){
 const safe=safety(s,t,a);if(safe)return safe;
 if(controller==="survival")return a.food<8?"forage":a.energy<80?"rest":"work";
 const menu=E.legal(s,t,a),desired=["farmer","builder","scholar","medic"][a.id];
 if(s.extension.flags.jobs&&a.extension.job!==desired)return "job_"+desired;
 if(s.extension.flags.technology&&a.id===2){
  const target=Object.keys(E.TECH).find(k=>t.extension.tech[k]<3);
  if(target)return menu.includes("research_"+target)?"research_"+target:"work";
 }
 if(s.extension.flags.buildings&&a.id===1){
  const target=Object.keys(E.BUILDINGS).find(k=>t.extension.buildings[k]<3);
  if(target)return menu.includes("build_"+target)?"build_"+target:"chop";
 }
 if(a.id===3&&menu.includes("tend"))return "tend";
 if(t.store<8&&a.food>6)return "donate";
 return a.food<8?"forage":a.energy<80?"rest":"work";
}
function simulate(seed,days,flags,climate,controller,keepTape=false){
 const s=E.create(seed,days,flags);s.scenario=climate;
 const tape=[],snapshots=[];
 while(E.P.start(s)){
  const frame=[];
  for(const t of s.towns){
   const people=E.P.order(s,t);
   for(const [ix,a]of people.entries()){
    const k=t.k===0?choose(s,t,a,controller):E.P.choose(s,t,a,E.P.context(s,t,a));
    if(t.k===0&&snapshots.length<6)snapshots.push(E.observation(s,t,a,people.length-ix-1));
    E.act(s,t,a,k);frame.push([t.k,a.id,k]);
   }
  }
  E.P.finish(s);if(keepTape)tape.push(frame);
 }
 const t=s.towns[0],people=t.people;
 return {seed,days,flags,climate,controller,
  healthAllFounders:people.reduce((n,a)=>n+a.hp,0)/4,
  founderSurvival:people.filter(a=>a.alive).length/4,
  grossDamage:people.reduce((n,a)=>n+a.hungerLoss+a.exhaustionLoss,0),
  damagePerFounderShift:people.reduce((n,a)=>n+a.hungerLoss+a.exhaustionLoss,0)/(4*days*3),
  technologies:t.extension.tech,buildings:t.extension.buildings,contributions:t.extension.contributions,
  roles:people.map(a=>a.extension.job),jobChanges:people.map(a=>a.extension.jobChanges),
  finalHash:E.hash(s),tape,snapshots};
}
function main(){
 const records=[];
 for(const seed of protocol.pilot.seeds)for(const climate of protocol.pilot.climates)
 for(let mask=0;mask<8;mask++)for(const controller of protocol.pilot.controllers){
  const flags={technology:!!(mask&4),jobs:!!(mask&2),buildings:!!(mask&1)};
  const result=simulate(seed,protocol.pilot.days,flags,climate,controller);
  delete result.tape;delete result.snapshots;records.push(result);
 }
 const full=records.filter(r=>Object.values(r.flags).every(Boolean)&&r.controller==="development");
 if(full.some(r=>Object.values(r.technologies).some(x=>x!==3)||Object.values(r.buildings).some(x=>x!==3)))throw Error("Pilot failed to reach every project");
 const report={status:"offline-development-pilot-only",paidCalls:0,worlds:records.length,
  independentPilotSeeds:protocol.pilot.seeds,allFullFeatureProjectsReachable:true,
  survivalRange:[Math.min(...records.map(r=>r.founderSurvival)),Math.max(...records.map(r=>r.founderSurvival))],
  interpretation:"Scripted feasibility and mechanics checks; not evidence about LLMs or treatment efficacy",records};
 const dir=path.join(__dirname,"pilot");fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"results.json"),JSON.stringify(report,null,2)+"\n");
 const sample=simulate(protocol.pilot.seeds[0],30,{technology:true,jobs:true,buildings:true},"Seasonal","development",true);
 fs.writeFileSync(path.join(dir,"replay.json"),JSON.stringify(sample)+"\n");
 console.log(JSON.stringify({...report,records:undefined}));
}
if(require.main===module)main();
module.exports={simulate,choose,safety};
