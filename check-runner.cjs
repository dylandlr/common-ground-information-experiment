"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {ROOT,read}=require("./lib.cjs");
const {runOne,terminalTrials,requestReservation}=require("./run-study.cjs");
async function main(){
 const p=read("protocol.json"),plan=read("data/schedule.json")[0];
 fs.mkdirSync(path.join(ROOT,"verification"),{recursive:true});
 const temp=fs.mkdtempSync(path.join(ROOT,"verification/runner-test-"));
 const env={POLIS_CHAT_URL:"https://mock.invalid/v1/chat/completions",POLIS_CHAT_TOKEN:"synthetic-test-key",POLIS_CHAT_TIMEOUT_MS:"1000"};
 let calls=0;
 const mock=async(url,options)=>{
  calls++;assert.equal(url,env.POLIS_CHAT_URL);
  const body=JSON.parse(options.body);
  assert.equal(body.model,plan.model);assert.equal(body.temperature,.3);assert.equal(body.stream,true);
  const legal=body.response_format.json_schema.schema.properties.action.enum;
  const answer={action:legal.find(x=>x==="rest")||legal[0]};
  const chunk={id:"mock-response",model:"mock-returned-model",object:"chat.completion.chunk",created:0,
   choices:[{index:0,delta:{content:JSON.stringify(answer)},finish_reason:"stop"}],
   usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}};
  return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{status:200,headers:{"content-type":"text/event-stream"}});
 };
 const accepted=await runOne(plan,p,{env,fetchImpl:mock,storageRoot:temp});
 assert.equal(accepted.outcome,"accepted");assert.deepEqual(accepted.providerMetadata.returnedModelIds,["mock-returned-model"]);
 const again=await runOne(plan,p,{env,fetchImpl:mock,storageRoot:temp});assert.ok(again.skipped);assert.equal(calls,1);
 const failPlan={...plan,trialId:plan.trialId+"-invalid"};
 const invalid=async()=>new Response('data: {"id":"bad","model":"mock","object":"chat.completion.chunk","created":0,"choices":[{"index":0,"delta":{"content":"{\\"action\\":\\"not-legal\\"}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{status:200,headers:{"content-type":"text/event-stream"}});
 const failed=await runOne(failPlan,p,{env,fetchImpl:invalid,storageRoot:temp});assert.equal(failed.outcome,"failed");assert.equal(failed.retryable,false);
 assert.ok((await runOne(failPlan,p,{env,fetchImpl:mock,storageRoot:temp})).skipped);assert.equal(calls,1);
 await assert.rejects(runOne({...plan,trialId:"budget"}, {...p,maxAttempts:0},{env,fetchImpl:mock,storageRoot:temp}),/budget/);
 assert.throws(()=>terminalTrials([{type:"started",attemptId:"unknown"}]),/unresolved/);
 assert.throws(()=>terminalTrials([{type:"completed",trialId:"duplicate",outcome:"accepted"},{type:"completed",trialId:"duplicate",outcome:"failed"}]),/after accepted/);
 const logs=fs.readFileSync(path.join(temp,"data/attempts.jsonl"),"utf8");
 assert.ok(!logs.includes(env.POLIS_CHAT_TOKEN));assert.ok(!logs.includes("mock-response"));
 const result={passed:true,networkCalls:0,mockCalls:2,checks:["strict request settings","returned-model capture","durable acceptance","resume skips accepted trials","invalid action preserved without substitution","no retry for invalid action","attempt budget","unknown in-flight stop","duplicate accepted protection","credential-free ledger"]};
 fs.writeFileSync(path.join(ROOT,"verification/runner-checks.json"),JSON.stringify(result,null,2)+"\n");console.log(JSON.stringify(result,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
