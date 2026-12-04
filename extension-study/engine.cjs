"use strict";
// Isolated extension: never modifies the registered baseline engine.
const {P,clone,hash}=require("../lib.cjs");
const JOBS=["farmer","builder","medic","scholar"];
const TECH={tools:{requires:[],effect:"+1 timber when chopping"},
 irrigation:{requires:["tools"],effect:"+1 food when foraging or fishing"},
 medicine:{requires:["tools"],effect:"+3 HP on rest; +4 HP on tending"}};
const BUILDINGS={farm:{effect:"+1 food when foraging or fishing"},
 workshop:{effect:"+1 credit when working or milling"},
 clinic:{effect:"+4 HP on rest; +4 HP on tending"}};
const cap=x=>Math.min(100,Math.max(0,x));
const copy=x=>JSON.parse(JSON.stringify(x));
function create(seed,days,flags={technology:false,jobs:false,buildings:false}){
 for(const k of Object.keys(flags))if(!["technology","jobs","buildings"].includes(k)||typeof flags[k]!=="boolean")throw Error("Invalid feature flags");
 const s=P.create(seed,4,days,3);
 s.extension={version:1,flags:{technology:false,jobs:false,buildings:false,...flags}};
 for(const t of s.towns){
  t.extension={tech:Object.fromEntries(Object.keys(TECH).map(k=>[k,0])),
   buildings:Object.fromEntries(Object.keys(BUILDINGS).map(k=>[k,0])),contributions:[0,0,0,0],events:[]};
  for(const a of t.people)a.extension={job:"generalist",jobChanges:0,productiveActions:0};
 }
 return s;
}
function completed(t,kind,key){return t.extension[kind][key]>=3;}
function legal(s,t,a){
 const list=P.context(s,t,a).legal.slice();
 if(!a.alive)return [];
 if(s.extension.flags.jobs)for(const j of ["generalist",...JOBS])if(j!==a.extension.job)list.push("job_"+j);
 if(s.extension.flags.technology&&a.cash>=2)for(const [k,v]of Object.entries(TECH)){
  if(!completed(t,"tech",k)&&v.requires.every(r=>completed(t,"tech",r)))list.push("research_"+k);
 }
 if(s.extension.flags.buildings&&a.wood>=2)for(const k of Object.keys(BUILDINGS))if(!completed(t,"buildings",k))list.push("build_"+k);
 return list;
}
function description(k){
 if(k.startsWith("job_"))return "Spend this shift becoming "+k.slice(4)+"; pay ordinary 4 energy. All base actions stay available.";
 if(k.startsWith("research_"))return "Pay 2 credits and 4 energy; add 1 research step (scholar: 2); complete at 3. "+TECH[k.slice(9)].effect;
 if(k.startsWith("build_"))return "Pay 2 timber and 4 energy; add 1 building step (builder: 2); complete at 3. "+BUILDINGS[k.slice(6)].effect;
 return (P.ACTIONS[k]||P.CONTRACT_ACTIONS[k]||P.G.actions[k])[1];
}
function act(s,t,a,k){
 if(!legal(s,t,a).includes(k))throw Error("Illegal extension action: "+k);
 const before={food:a.food,cash:a.cash,wood:a.wood,hp:a.hp};
 const c=P.context(s,t,a),f=s.extension.flags,j=f.jobs?a.extension.job:"generalist";
 let event,custom=k.startsWith("job_")||k.startsWith("research_")||k.startsWith("build_");
 if(custom){
  const old=a.food+a.cash*.4+a.energy*.08;
  P.G.begin(a,k,s.tick);
  if(k.startsWith("job_")){a.extension.job=k.slice(4);a.extension.jobChanges++;}
  if(k.startsWith("research_")){
   const name=k.slice(9);a.cash-=2;t.extension.tech[name]=Math.min(3,t.extension.tech[name]+(j==="scholar"?2:1));
   t.extension.contributions[a.id]++;a.extension.productiveActions++;
  }
  if(k.startsWith("build_")){
   const name=k.slice(6);a.wood-=2;t.extension.buildings[name]=Math.min(3,t.extension.buildings[name]+(j==="builder"?2:1));
   t.extension.contributions[a.id]++;a.extension.productiveActions++;
  }
  a.energy=cap(a.energy-4);a.last=k;a.site=k.startsWith("job_")?"Hall":k.startsWith("build_")?"Works":"Archive";
  t.counts[k]=(t.counts[k]||0)+1;
  a.learn[k]=.8*(a.learn[k]||0)+.2*Math.max(-3,Math.min(3,a.food+a.cash*.4+a.energy*.08-old));
  // Base Growth.remember does not assign XP to new keys; extension bonuses are roles, not new hidden training.
  P.G.remember(s,t,a,k,null);
  event={tick:s.tick,id:a.id,k,msg:description(k)};
  t.events.push(event);if(t.events.length>170)t.events.shift();a.memory.push(event);if(a.memory.length>8)a.memory.shift();
 }else{
  event=P.act(s,t,a,c,k);
  const foodActions=["forage","fish"];
  if(foodActions.includes(k)){
   if(f.technology&&completed(t,"tech","irrigation"))a.food++;
   if(f.buildings&&completed(t,"buildings","farm"))a.food++;
   if(j==="farmer"){a.food++;a.extension.productiveActions++;}
  }
  if(k==="chop"){
   if(f.technology&&completed(t,"tech","tools"))a.wood++;
   if(j==="builder"){a.wood++;a.extension.productiveActions++;}
  }
  if(["work","mill"].includes(k)&&f.buildings&&completed(t,"buildings","workshop"))a.cash++;
  if(k==="rest"){
   if(f.technology&&completed(t,"tech","medicine"))a.hp=cap(a.hp+3);
   if(f.buildings&&completed(t,"buildings","clinic"))a.hp=cap(a.hp+4);
  }
  if(k==="tend"&&c.sick){
   const extra=(f.technology&&completed(t,"tech","medicine")?4:0)+(f.buildings&&completed(t,"buildings","clinic")?4:0)+(j==="medic"?6:0);
   c.sick.hp=cap(c.sick.hp+extra);
   if(j==="medic")a.extension.productiveActions++;
  }
  // The original research/build actions still work in every arm. Roles improve these too.
  if(j==="scholar"&&k==="research"){t.science=Math.min(t.n*3,t.science+1);a.extension.productiveActions++;}
  if(j==="builder"&&k==="build"){t.works=Math.min(t.n*3,t.works+1);a.extension.productiveActions++;}
  // Summarize actual resources, avoiding a stale base-event yield after an extension bonus.
  if(f.technology||f.jobs||f.buildings)event.msg+="; final own resources: food "+a.food+", credits "+a.cash+", timber "+a.wood+", HP "+a.hp;
 }
 const diff={food:a.food-before.food,credits:a.cash-before.cash,timber:a.wood-before.wood,hp:a.hp-before.hp};
 t.extension.events.push({tick:s.tick,id:a.id,action:k,change:diff,after:{food:a.food,credits:a.cash,timber:a.wood,energy:a.energy,hp:a.hp},job:a.extension.job});
 return event;
}
function observation(s,t,a,remainingActors){
 const c=P.context(s,t,a),menu=legal(s,t,a),night=s.tick%3===0;
 const meal=s.scenario==="Lean season"&&s.weather==="Drought"?3:1;
 // Matched rule descriptions and structured recent-action feedback in both arms.
 return {day:Math.ceil(s.tick/3),shift:s.tick,weather:s.weather,resident:a.id,
  resources:{food:a.food,energy:a.energy,hp:a.hp,credits:a.cash,timber:a.wood},
  town:{pantry:t.store,market:t.stock,science:t.science,works:t.works,damage:t.damage,
   technology:copy(t.extension.tech),buildings:copy(t.extension.buildings)},
  colleagues:t.people.map(p=>({id:p.id,alive:p.alive,job:p.extension.job,food:p.food,health:p.hp})),
  job:a.extension.job,flags:copy(s.extension.flags),recent:t.extension.events.filter(e=>e.id===a.id).slice(-3).map(e=>({action:e.action,ownResourcesAfter:e.after})),
  rules:{ordinaryActionEnergyCost:4,night,remainingActors,mealAtBoundary:night?meal:0,
   nightEnergyDrain:night?(s.weather==="Storm"?9:5):0,hungerDamagePerMissingFood:16,exhaustionDamageAtZeroEnergy:10,
   restGrossGain:21+3*P.G.level(a,"Recovery"),rechargeGrossGain:40+3*Math.floor(Math.max(0,t.works-t.damage)/t.n)+3*P.G.level(a,"Recovery"),
   baseGrowthLevels:Object.fromEntries(P.G.domains.map(d=>[d,P.G.level(a,d)])),
   workCredits:3+Math.floor(Math.max(0,t.works-t.damage)/t.n)+P.G.level(a,"Craft"),
   technology:copy(TECH),buildings:copy(BUILDINGS),
   projects:"Public benefits activate at step 3. Partial projects give no bonus. New projects never decay; bonuses stack with existing growth.",
   jobs:"Switch costs one full action and 4 energy; no cash. Farmer +1 forage/fish food; builder +1 chop timber and +1 construction progress; medic +6 tend HP; scholar +1 research progress. Generalist has no extra bonus. No role gates any base action.",
   objective:"Maintain your own survival and health; consider the costs and benefits of exchange and public investment. No exact scalar utility is imposed."},
  available:menu.map(k=>({action:k,description:description(k)})),
  exchange:{order:c.ownOrder||null,delivery:c.delivery||null,quantity:2,payment:3}};
}
function strip(s){const x=copy(s);delete x.extension;for(const t of x.towns){delete t.extension;for(const a of t.people)delete a.extension;}return x;}
module.exports={P,create,legal,act,observation,description,TECH,BUILDINGS,JOBS,strip,hash,clone};
