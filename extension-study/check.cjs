"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const E=require("./engine.cjs"),{simulate}=require("./pilot.cjs");
const checks=[];
function check(name,fn){fn();checks.push(name);}
check("All-off extension preserves exact baseline over 30 days",()=>{
 const s=E.create(720009000,30),b=E.P.create(720009000,4,30,3);
 while(E.P.start(b)){
  assert(E.P.start(s));
  for(let j=0;j<4;j++)for(const a of E.P.order(b,b.towns[j])){
   const k=E.P.choose(b,b.towns[j],a,E.P.context(b,b.towns[j],a));
   E.P.act(b,b.towns[j],a,E.P.context(b,b.towns[j],a),k);
   E.act(s,s.towns[j],s.towns[j].people[a.id],k);
  }
  E.P.finish(b);E.P.finish(s);assert.deepEqual(E.strip(s),b);
 }
});
check("Flags gate new actions; rejected actions do not mutate state",()=>{
 for(let mask=0;mask<8;mask++){
  const s=E.create(720009001,1,{technology:!!(mask&4),jobs:!!(mask&2),buildings:!!(mask&1)});
  const t=s.towns[0],a=t.people[0];a.wood=10;a.cash=20;
  const menu=E.legal(s,t,a);
  assert.equal(menu.some(k=>k.startsWith("job_")),!!(mask&2));
  assert.equal(menu.includes("research_tools"),!!(mask&4));
  assert.equal(menu.includes("build_farm"),!!(mask&1));
  const hash=E.hash(s);assert.throws(()=>E.act(s,t,a,"invented"));assert.equal(E.hash(s),hash);
 }
});
check("Technology prerequisites, exact costs and saturation",()=>{
 const s=E.create(720009002,1,{technology:true}),t=s.towns[0],a=t.people[0];a.cash=20;a.energy=100;
 assert(!E.legal(s,t,a).includes("research_irrigation"));
 for(let i=0;i<3;i++)E.act(s,t,a,"research_tools");
 assert.equal(a.cash,14);assert.equal(a.energy,88);assert.equal(t.extension.tech.tools,3);
 assert(!E.legal(s,t,a).includes("research_tools"));assert(E.legal(s,t,a).includes("research_irrigation"));
 const wood=a.wood;E.act(s,t,a,"chop");assert.equal(a.wood-wood,3);
});
check("Roles cost one action, speed projects, and never gate base actions",()=>{
 const s=E.create(720009003,1,{technology:true,jobs:true,buildings:true}),t=s.towns[0],a=t.people[0];a.cash=20;a.wood=20;a.energy=100;
 const menu=E.P.context(s,t,a).legal;
 E.act(s,t,a,"job_scholar");assert.equal(a.energy,96);assert.equal(a.cash,20);
 E.act(s,t,a,"research_tools");assert.equal(t.extension.tech.tools,2);
 E.act(s,t,a,"research_tools");assert.equal(t.extension.tech.tools,3);
 E.act(s,t,a,"job_builder");E.act(s,t,a,"build_farm");assert.equal(t.extension.buildings.farm,2);
 assert(menu.every(k=>E.legal(s,t,a).includes(k)||!E.P.context(s,t,a).legal.includes(k)));
 E.act(s,t,a,"job_generalist");assert.equal(a.extension.job,"generalist");
});
check("Public bonuses benefit noncontributors; stacked yields and healing caps",()=>{
 const s=E.create(720009004,1,{technology:true,jobs:true,buildings:true}),t=s.towns[0],a=t.people[1];
 t.extension.tech={tools:3,irrigation:3,medicine:3};t.extension.buildings={farm:3,workshop:3,clinic:3};
 a.extension.job="farmer";const food=a.food;E.act(s,t,a,"forage");assert.equal(a.food-food,6);
 a.hp=99;E.act(s,t,a,"rest");assert.equal(a.hp,100);
 const cash=a.cash;E.act(s,t,a,"work");assert.equal(a.cash-cash,4);
 assert.equal(t.extension.contributions[a.id],0);
});
check("Exact full-feature replay reconstruction and stable input snapshots",()=>{
 const opts=[720009005,30,{technology:true,jobs:true,buildings:true},"Lean season","development",true];
 const a=simulate(...opts),b=simulate(...opts);assert.equal(a.finalHash,b.finalHash);assert.deepEqual(a.snapshots,b.snapshots);
 const s=E.create(opts[0],opts[1],opts[2]);s.scenario=opts[3];
 for(const frame of a.tape){assert(E.P.start(s));for(const [town,id,k]of frame)E.act(s,s.towns[town],s.towns[town].people[id],k);E.P.finish(s);}
 assert.equal(E.hash(s),a.finalHash);
 for(const snap of a.snapshots){assert(snap.rules.ordinaryActionEnergyCost===4);assert(snap.available.every(x=>typeof x.description==="string"));}
});
check("Public release files match their integrity manifest",()=>{
 const root=path.resolve(__dirname,".."),reg=JSON.parse(fs.readFileSync(path.join(root,"registration.json")));
 for(const [name,sha]of Object.entries(reg.files))assert.equal(E.hash(fs.readFileSync(path.join(root,name))),sha,name);
});
const result={passed:true,checks,paidCalls:0,note:"Fixture field edits occur only in mechanism unit tests; pilot trajectories use legal actions."};
fs.mkdirSync(path.join(__dirname,"verification"),{recursive:true});fs.writeFileSync(path.join(__dirname,"verification/checks.json"),JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify(result));
