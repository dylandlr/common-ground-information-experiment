"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {ROOT,read,write,inputs,hash}=require("./lib.cjs");
const gateway=require("./vendor/common-ground/llm/gateway.cjs");
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function append(file,event,root=ROOT){const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});const fd=fs.openSync(p,"a");try{fs.writeFileSync(fd,JSON.stringify(event)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function history(root=ROOT){const p=path.join(root,"data/attempts.jsonl");return fs.existsSync(p)?fs.readFileSync(p,"utf8").split("\n").filter(Boolean).map(JSON.parse):[];}
function verify(){
 const r=read("registration.json");
 for(const [file,expected]of Object.entries(r.files))if(hash(fs.readFileSync(path.join(ROOT,file)))!==expected)throw Error("Registered file changed: "+file);
 return r;
}
function trackedEnv(p){
 return {
  POLIS_CHAT_URL:process.env.POLIS_CHAT_URL,
  POLIS_CHAT_TOKEN:process.env.POLIS_CHAT_TOKEN,
  POLIS_CHAT_TIMEOUT_MS:String(p.timeoutMs)
 };
}
function terminalTrials(rows){
 const started=rows.filter(x=>x.type==="started"),done=rows.filter(x=>x.type==="completed");
 if(started.some(x=>!done.some(y=>y.attemptId===x.attemptId)))throw Error("An unresolved in-flight request exists; review its outcome before resume");
 const map=new Map();
 for(const row of done){
  const old=map.get(row.trialId);
  if(old?.outcome==="accepted")throw Error("Attempt after accepted trial");
  map.set(row.trialId,row);
 }
 return map;
}
function requestReservation(model,input,p){
 const rate=p.models.find(x=>x.id===model);if(!rate)throw Error("Unregistered model");
 // Byte-based reserve is intentionally conservative; billing remains provider-reported.
 const inputReserve=Buffer.byteLength(JSON.stringify(input),"utf8")+2048;
 return{inputReserve,outputReserve:rate.maxTokens,usdReserve:(inputReserve*rate.inputUsdPerMillion+rate.maxTokens*rate.outputUsdPerMillion)/1e6};
}
async function runOne(plan,p,{env,fetchImpl=global.fetch,storageRoot=ROOT}={}){
 const save=(file,value)=>{const target=path.join(storageRoot,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(value,null,2)+"\n");};
 const item=read(plan.file),input=inputs(item,plan.condition),inputHash=hash(input);
 if(inputHash!==item.inputHashes[plan.condition])throw Error("Input hash mismatch");
 const rows=history(storageRoot),term=terminalTrials(rows),prior=term.get(plan.trialId);
 if(prior?.outcome==="accepted")return{skipped:true};
 const priorAttempts=rows.filter(x=>x.type==="started"&&x.trialId===plan.trialId);
 if(prior && (!prior.retryable||priorAttempts.length>=2))return{skipped:true,failed:true};
 const attempts=rows.filter(x=>x.type==="started"),res=requestReservation(plan.model,input,p);
 if(attempts.length>=p.maxAttempts || attempts.reduce((a,x)=>a+x.reservation.usdReserve,0)+res.usdReserve>p.maxReservedListPriceUsd ||
 attempts.reduce((a,x)=>a+x.reservation.inputReserve+x.reservation.outputReserve,0)+res.inputReserve+res.outputReserve>p.maxReservedTokens)throw Error("Registered budget reached");
 const rate=p.models.find(x=>x.id===plan.model),privateEnv={...(env||trackedEnv(p)),POLIS_CHAT_STREAM:"true",POLIS_CHAT_MAX_TOKENS:String(rate.maxTokens),POLIS_CHAT_TEMPERATURE:String(rate.temperature)};
 const attemptId=crypto.randomUUID(),stage=plan.stage||"study";
 const start={type:"started",stage,attemptId,trialId:plan.trialId,stateId:plan.id,model:plan.model,condition:plan.condition,
 replicate:plan.rep??null,inputHash,startedAt:new Date().toISOString(),reservation:res,settings:{temperature:rate.temperature,maxTokens:rate.maxTokens}};
 save("data/requests/"+plan.trialId+".json",{...plan,input,inputHash,settings:start.settings});
 append("data/attempts.jsonl",start,storageRoot);
 const metadata={returnedModelIds:[],usage:null};let metadataTask=Promise.resolve();
 const wrappedFetch=async(url,options)=>{
  const response=await fetchImpl(url,options);
  if(response.ok&&response.body){
   const duplicate=response.clone();
   metadataTask=(async()=>{
    const reader=duplicate.body.getReader(),decoder=new TextDecoder();let pending="",bytes=0;
    while(true){
     const {done,value}=await reader.read();if(done)break;
     bytes+=value.length;if(bytes>64*1024*1024){await reader.cancel();break;}
     pending+=decoder.decode(value,{stream:true});
     const lines=pending.split(/\r?\n/);pending=lines.pop();
     for(const line of lines){if(!line.startsWith("data:"))continue;
      try{const obj=JSON.parse(line.slice(5).trim());
       if(typeof obj.model==="string"&&obj.model.length<=300&&!metadata.returnedModelIds.includes(obj.model))metadata.returnedModelIds.push(obj.model);
       if(obj.usage&&typeof obj.usage==="object")metadata.usage=Object.fromEntries(["prompt_tokens","completion_tokens","total_tokens"].filter(k=>Number.isSafeInteger(obj.usage[k])).map(k=>[k,obj.usage[k]]));
      }catch{}
     }
     if(pending.length>1024*1024){await reader.cancel();break;}
    }
   })().catch(()=>{metadata.captureIncomplete=true;});
  }
  return response;
 };
 let completed;
 try{
  const result=await gateway.chooseAction(plan.model,input.observation,input.legal,input.instructions,{env:privateEnv,fetchImpl:wrappedFetch});
  await metadataTask;
  completed={...start,type:"completed",outcome:"accepted",finishedAt:new Date().toISOString(),action:result.action,
   usage:result.usage,latencyMs:result.latencyMs,finishReason:result.finishReason,providerMetadata:metadata};
 }catch(e){
  await metadataTask;
  const code=typeof e.code==="string"&&/^[A-Z0-9_-]{1,80}$/i.test(e.code)?e.code:"UNCLASSIFIED_ERROR";
  completed={...start,type:"completed",outcome:"failed",finishedAt:new Date().toISOString(),
   errorCode:code,httpStatus:Number.isInteger(e.status)?e.status:null,requestAttempted:e.requestAttempted===true,
   retryable:["GATEWAY_HTTP_429","GATEWAY_HTTP_502","GATEWAY_HTTP_503","GATEWAY_HTTP_504"].includes(code),providerMetadata:metadata};
 }
 append("data/attempts.jsonl",completed,storageRoot);
 const all=history(storageRoot);save("STATUS.json",{updatedAt:new Date().toISOString(),status:"collecting",
  acceptedStudy:all.filter(x=>x.type==="completed"&&x.stage==="study"&&x.outcome==="accepted").length,
  acceptedCalibration:all.filter(x=>x.type==="completed"&&x.stage==="calibration"&&x.outcome==="accepted").length,
  attemptedCalls:all.filter(x=>x.type==="started").length,lastError:completed.errorCode||null});
 return completed;
}
async function main(){
 const args=process.argv.slice(2),mode=args[0]||"--preflight";
 if(!["--preflight","--calibrate","--study"].includes(mode))throw Error("Use --preflight, --calibrate, or --study");
 const p=read("protocol.json");verify();
 if(Date.now()>Date.parse(p.stopByUtc))throw Error("Administrative stop time reached");
 const lock=path.join(ROOT,"study.lock"),fd=fs.openSync(lock,"wx");fs.writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));fs.closeSync(fd);
 try{
  terminalTrials(history());
  const env=trackedEnv(p);
  try{
   const result=await gateway.preflight(p.models.map(x=>x.id),{env});
   append("data/network-checks.jsonl",{checkedAt:new Date().toISOString(),status:"passed",...result});
  }catch(e){
   const failure={checkedAt:new Date().toISOString(),status:"provider-unavailable",code:e.code||"NETWORK_ERROR",httpStatus:e.status||null,inferenceRequests:0};
   append("data/network-checks.jsonl",failure);write("STATUS.json",failure);console.log(JSON.stringify(failure));process.exitCode=2;return;
  }
  if(mode==="--preflight"){console.log("Provider preflight passed; no inference calls made.");return;}
  const calibration=read("data/calibration/index.json").flatMap(x=>p.models.flatMap(m=>["original","explicit"].map(condition=>({...x,model:m.id,condition,rep:0,stage:"calibration",trialId:x.id+"__"+m.id+"__"+condition}))));
  if(mode==="--study"){
   const h=terminalTrials(history());
   if(calibration.some(x=>h.get(x.trialId)?.outcome!=="accepted"))throw Error("All 12 calibration requests must pass before study collection");
  }
  const schedule=mode==="--calibrate"?calibration:read("data/schedule.json");
  const at=args.indexOf("--limit"),limit=at<0?12:Number(args[at+1]);
  if(!Number.isInteger(limit)||limit<1||limit>312)throw Error("Invalid invocation limit");
  let called=0;
  for(const trial of schedule){
   if(called>=limit)break;
   const result=await runOne(trial,p,{env});
   if(result.skipped)continue;
   called++;console.log(JSON.stringify({trial:trial.trialId,outcome:result.outcome,attempt:called,error:result.errorCode||null}));
   if(result.outcome==="failed"){
    if(mode==="--calibrate"||[401,403,429].includes(result.httpStatus))break;
    if(result.retryable&&called<limit){await delay(5000);const retry=await runOne(trial,p,{env});if(!retry.skipped)called++;}
   }
   await delay(p.minimumSpacingMs);
  }
  const h=terminalTrials(history()),accepted=schedule.filter(x=>h.get(x.trialId)?.outcome==="accepted").length;
  write("STATUS.json",{updatedAt:new Date().toISOString(),status:accepted===schedule.length?(mode==="--study"?"complete":"calibration-complete"):"paused",mode,accepted,planned:schedule.length,invocationCalls:called});
  console.log(JSON.stringify({mode,accepted,planned:schedule.length,invocationCalls:called}));
 }finally{fs.unlinkSync(lock);}
}
if(require.main===module)main().catch(e=>{console.error(JSON.stringify({status:"stopped",message:e.message}));process.exitCode=1;});
module.exports={runOne,terminalTrials,requestReservation,verify};
