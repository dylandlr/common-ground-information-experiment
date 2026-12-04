"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const E=require("./engine.cjs"),C=require("./collect.cjs"),source=require("./protocol.json");
const env={POLIS_CHAT_URL:"https://mock.invalid/v1/chat/completions",POLIS_CHAT_TOKEN:"test-key"};
const roots=[],checks=[];
function root(){const d=fs.mkdtempSync(path.join(os.tmpdir(),"common-ground-extension-test-"));roots.push(d);return d;}
function config(){const p=structuredClone(source);p.stopping.minimumSpacingMs=0;p.stopping.stopByUtc="2099-01-01T00:00:00Z";return p;}
function response(action,model){
 const events=[{id:"mock-response",model,choices:[{index:0,delta:{content:JSON.stringify({action})},finish_reason:null}]},
 {choices:[{index:0,delta:{},finish_reason:"stop"}]},
 {choices:[],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}}];
 return new Response(events.map(x=>"data: "+JSON.stringify(x)+"\n\n").join("")+"data: [DONE]\n\n",{status:200,headers:{"Content-Type":"text/event-stream"}});
}
async function main(){
 let calls=0;const p=config(),r=root();
 const fetchImpl=async(url,opt)=>{calls++;const b=JSON.parse(opt.body),o=JSON.parse(b.messages[1].content);
  const k=o.resources.food<3?"forage":o.resources.energy<30?"rest":"work";return response(k,p.design.model);};
 const world={id:"mock-world",seed:720009100,arm:"full",days:1,climate:"Seasonal",flags:{technology:true,jobs:true,buildings:true}};
 const first=new C.Collector(p,{root:r,env,fetchImpl});const a=await first.world(world,"calibration");assert.equal(calls,12);
 assert.equal(C.accounted(C.rows(r),p).accepted,12);assert.equal(C.accounted(C.rows(r),p).usageCovered,12);
 const second=new C.Collector(p,{root:r,env,fetchImpl:()=>{throw Error("Resume must not call");}});const b=await second.world(world,"calibration");assert.deepEqual(a,b);checks.push("complete replay resume makes zero duplicate calls");
 const rows=C.rows(r);assert(rows.every(x=>!JSON.stringify(x).includes(env.POLIS_CHAT_TOKEN)&&!JSON.stringify(x).includes("mock-response")));assert(rows.filter(x=>x.outcome==="accepted").every(x=>x.providerMetadata.returnedModelIds[0]===p.design.model));checks.push("inputs/wire/metadata retained without authentication headers");
 const unresolved=root();fs.mkdirSync(path.join(unresolved,"data"));fs.writeFileSync(path.join(unresolved,"data/attempts.jsonl"),JSON.stringify(rows[0])+"\n");
 assert.throws(()=>new C.Collector(p,{root:unresolved,env,fetchImpl}),/UNRESOLVED/);checks.push("unresolved in-flight request blocks resume");
 const changed=structuredClone(world);changed.seed++;await assert.rejects(new C.Collector(p,{root:r,env,fetchImpl}).world(changed,"calibration"),/RESUME_INPUT_MISMATCH/);checks.push("mismatched replay rejected");
 const low=config();low.budget.ceilingUsd=0;let attempted=0;await assert.rejects(new C.Collector(low,{root:root(),env,fetchImpl:()=>{attempted++;}}).world(world,"calibration"),/REGISTERED_BUDGET/);assert.equal(attempted,0);checks.push("budget stops before transport");
 const bad=root(),failFetch=async()=>new Response("unavailable",{status:503});
 await assert.rejects(new C.Collector(p,{root:bad,env,fetchImpl:failFetch}).world(world,"calibration"),/503/);
 assert.equal(C.accounted(C.rows(bad),p).failed,1);assert.equal(C.accounted(C.rows(bad),p).inFlight,0);
 const recovered=await new C.Collector(p,{root:bad,env,fetchImpl}).world(world,"calibration");assert.equal(recovered.stateHash,a.stateHash);checks.push("recorded 503 resumes once without scripted substitution");
 // Concurrent requests must reserve the full in-flight amount, not only completed usage.
 const concurrent=root(),q=config();const s=E.create(world.seed,1,world.flags);E.P.start(s);
 const town=s.towns[0],person=E.P.order(s,town)[0],inp={observation:E.observation(s,town,person,3),legal:E.legal(s,town,person),instructions:q.design.systemInstruction};
 q.budget.ceilingUsd=C.reservation(inp,q).usd*1.5;let release;
 const gate=new Promise(done=>release=done),c=new C.Collector(q,{root:concurrent,env,fetchImpl:async(...args)=>{await gate;return fetchImpl(...args);}});
 const pending=c.one(world,s,town,person,3,"calibration");
 await new Promise(done=>setTimeout(done,20));
 await assert.rejects(c.one({...world,id:"other"},s,town,person,3,"calibration"),/REGISTERED_BUDGET/);release();await pending;
 checks.push("simultaneous requests cannot over-reserve budget");
 const originalRename=fs.renameSync;let simulatedLocks=2;try{fs.renameSync=(...args)=>{if(simulatedLocks-->0)throw Object.assign(Error("mock sharing lock"),{code:"EPERM"});return originalRename(...args);};C.save(root(),"lock-retry.json",{passed:true});}finally{fs.renameSync=originalRename;}checks.push("bounded Windows sharing-lock retry preserves atomic saves");
 const report={passed:true,checks,networkCalls:0,testDirectories:roots.length};
 C.save(__dirname,"verification/collector-checks.json",report);console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
