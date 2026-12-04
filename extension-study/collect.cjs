"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const E=require("./engine.cjs"),gateway=require("../vendor/common-ground/llm/gateway.cjs");
const ROOT=__dirname,read=(p)=>JSON.parse(fs.readFileSync(path.join(ROOT,p),"utf8"));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const digest=E.hash;
function save(root,name,data){const f=path.join(root,name);fs.mkdirSync(path.dirname(f),{recursive:true});const tmp=f+".tmp";const fd=fs.openSync(tmp,"w");try{fs.writeFileSync(fd,JSON.stringify(data,null,2)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}for(let retry=0;;retry++){try{fs.renameSync(tmp,f);break;}catch(e){if(!["EPERM","EACCES","EBUSY"].includes(e.code)||retry>=40)throw e;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);}}}
function append(root,row){const f=path.join(root,"data/attempts.jsonl");fs.mkdirSync(path.dirname(f),{recursive:true});const fd=fs.openSync(f,"a");try{fs.writeFileSync(fd,JSON.stringify(row)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function rows(root){const f=path.join(root,"data/attempts.jsonl");return fs.existsSync(f)?fs.readFileSync(f,"utf8").split("\n").filter(Boolean).map(JSON.parse):[];}
function index(data,allowInFlight=false){
 const starts=new Map(),ends=new Map(),accepted=new Map();
 for(const r of data){
  if(r.type==="started"){if(starts.has(r.attemptId))throw Error("DUPLICATE_START");starts.set(r.attemptId,r);}
  else if(r.type==="completed"){
   const start=starts.get(r.attemptId);if(!start||ends.has(r.attemptId)||start.trialId!==r.trialId||start.inputHash!==r.inputHash)throw Error("BROKEN_LEDGER");
   ends.set(r.attemptId,r);if(r.outcome==="accepted"){if(accepted.has(r.trialId))throw Error("DUPLICATE_ACCEPTED");accepted.set(r.trialId,r);}
  }else throw Error("UNKNOWN_LEDGER_ROW");
 }
 if(!allowInFlight&&[...starts.keys()].some(id=>!ends.has(id)))throw Error("UNRESOLVED_IN_FLIGHT_REQUEST");
 return {starts,ends,accepted};
}
function accounted(data,p){
 const ix=index(data,true);let charged=0,inFlight=0,failed=0,usageCovered=0;
 for(const [id,r]of ix.starts){
  const end=ix.ends.get(id),u=end?.usage;
  const inp=u?.prompt_tokens??u?.input_tokens,out=u?.completion_tokens??u?.output_tokens;
  if(end?.outcome==="accepted"&&Number.isSafeInteger(inp)&&Number.isSafeInteger(out)){
   charged+=(inp*p.budget.inputUsdPerMillion+out*p.budget.outputUsdPerMillion)/1e6;usageCovered++;
  }else{charged+=r.reservation.usd;if(!end)inFlight++;if(end?.outcome==="failed")failed++;}
 }
 return {chargedUsd:charged,inFlight,failed,usageCovered,attempted:ix.starts.size,accepted:ix.accepted.size};
}
function reservation(input,p){
 const bytes=Buffer.byteLength(JSON.stringify(input))+2048;
 if(bytes>p.budget.maxInputReserveBytes)throw Error("INPUT_RESERVATION_BOUND");
 return {inputBytes:bytes,outputTokens:p.design.maxOutputTokens,usd:(bytes*p.budget.inputUsdPerMillion+p.design.maxOutputTokens*p.budget.outputUsdPerMillion)/1e6};
}
function verify(){
 const r=read("registration.json");
 for(const [name,sha]of Object.entries(r.files))if(digest(fs.readFileSync(path.resolve(ROOT,name)))!==sha)throw Error("REGISTERED_FILE_CHANGED: "+name);
 const old=JSON.parse(fs.readFileSync(path.join(ROOT,"../registration.json")));
 for(const [name,sha]of Object.entries(old.files))if(digest(fs.readFileSync(path.join(ROOT,"..",name)))!==sha)throw Error("ORIGINAL_STUDY_CHANGED: "+name);
 return r;
}
function status(root,p,state){
 const data=rows(root),a=accounted(data,p);
 const done=data.filter(r=>r.type==="completed"&&r.outcome==="accepted");
 save(root,"STATUS.json",{status:state,updatedAt:new Date().toISOString(),acceptedStudy:done.filter(r=>r.stage==="study").length,
  acceptedCalibration:done.filter(r=>r.stage==="calibration").length,...a});
}
function privateEnv(p,provided=process.env){
 return {
  POLIS_CHAT_URL:provided.POLIS_CHAT_URL,
  POLIS_CHAT_TOKEN:provided.POLIS_CHAT_TOKEN,
  POLIS_CHAT_STREAM:"true",
  POLIS_CHAT_TIMEOUT_MS:String(p.stopping.timeoutMs),
  POLIS_CHAT_MAX_TOKENS:String(p.design.maxOutputTokens),
  POLIS_CHAT_TEMPERATURE:String(p.design.temperature)
 };
}
class Collector{
 constructor(p,{root=ROOT,env=process.env,fetchImpl=global.fetch}={}){this.p=p;this.root=root;this.env=privateEnv(p,env);this.fetchImpl=fetchImpl;this.stopped=null;this.nextStart=0;index(rows(root));}
 async one(world,s,t,a,remaining,stage){
  if(this.stopped)throw Error(this.stopped);
  const p=this.p,trialId=world.id+"__"+s.tick+"__"+a.id;
  const input={observation:E.observation(s,t,a,remaining),legal:E.legal(s,t,a),instructions:p.design.systemInstruction};
  const inputHash=digest(input),beforeHash=digest(s);
  let data=rows(this.root),ix=index(data,true),prior=ix.accepted.get(trialId);
  if(prior){
   if(prior.inputHash!==inputHash||prior.beforeHash!==beforeHash)throw Error("RESUME_INPUT_MISMATCH");
   const next=E.clone(s);E.act(next,next.towns[0],next.towns[0].people[a.id],prior.action);
   if(digest(next)!==prior.afterActionHash)throw Error("RESUME_TRANSITION_MISMATCH");
   return prior.action;
  }
  const wait=Math.max(0,this.nextStart-Date.now());this.nextStart=Math.max(this.nextStart,Date.now())+p.stopping.minimumSpacingMs;
  if(wait)await sleep(wait);
  if(this.stopped)throw Error(this.stopped);
  if(Date.now()>Date.parse(p.stopping.stopByUtc))throw Error("ADMINISTRATIVE_STOP");
  data=rows(this.root);ix=index(data,true);
  const prev=[...ix.starts.values()].filter(r=>r.trialId===trialId);
  if(prev.some(r=>!ix.ends.has(r.attemptId)))throw Error("UNRESOLVED_IN_FLIGHT_REQUEST");
  if(prev.length>=p.budget.maxAttemptsPerDecision)throw Error("DECISION_ATTEMPT_LIMIT");
  if(prev.some(r=>[401,403,429].includes(ix.ends.get(r.attemptId)?.httpStatus)))throw Error("PROVIDER_REJECTION_REQUIRES_REVIEW");
  const res=reservation(input,p),account=accounted(data,p);
  if(account.attempted>=p.budget.maxTotalAttempts||account.failed>=p.budget.maxFailedAttempts||account.chargedUsd+res.usd>p.budget.ceilingUsd)throw Error("REGISTERED_BUDGET_REACHED");
  const attemptId=crypto.randomUUID(),start={type:"started",attemptId,trialId,stage,world:world.id,seed:world.seed,arm:world.arm,tick:s.tick,resident:a.id,
   model:p.design.model,startedAt:new Date().toISOString(),beforeHash,inputHash,reservation:res,settings:{temperature:p.design.temperature,maxOutputTokens:p.design.maxOutputTokens}};
  save(this.root,"data/requests/"+attemptId+".json",{trialId,input,inputHash,beforeHash});
  append(this.root,start);
  const meta={returnedModelIds:[]};let metaTask=Promise.resolve();
  const fetchImpl=async(url,options)=>{
   // Retain exact credential-free request body. Authorization headers are never saved.
   const body=JSON.parse(options.body);
   if(Buffer.byteLength(options.body)>res.inputBytes)throw Object.assign(Error("WIRE_INPUT_BOUND"),{code:"WIRE_INPUT_BOUND",requestAttempted:false});
   save(this.root,"data/wire/"+attemptId+".json",body);
   const response=await this.fetchImpl(url,options);
   if(response.ok&&response.body){
    const copy=response.clone();metaTask=(async()=>{
     const reader=copy.body.getReader(),decoder=new TextDecoder();let pending="";
     while(true){const {done,value}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});const lines=pending.split(/\r?\n/);pending=lines.pop();
      for(const line of lines)if(line.startsWith("data:"))try{const j=JSON.parse(line.slice(5));
       if(typeof j.model==="string"&&j.model.length<300&&!meta.returnedModelIds.includes(j.model))meta.returnedModelIds.push(j.model);
      }catch{}
      if(pending.length>1024*1024){await reader.cancel();break;}
     }
    })().catch(()=>{meta.captureIncomplete=true;});
   }return response;
  };
  let end;
  try{
   const result=await gateway.chooseAction(p.design.model,input.observation,input.legal,input.instructions,{env:this.env,fetchImpl});await metaTask;
   const next=E.clone(s);E.act(next,next.towns[0],next.towns[0].people[a.id],result.action);
   end={...start,type:"completed",outcome:"accepted",finishedAt:new Date().toISOString(),action:result.action,
    acceptedJson:{action:result.action},usage:result.usage,latencyMs:result.latencyMs,finishReason:result.finishReason,providerMetadata:meta,afterActionHash:digest(next)};
  }catch(e){
   await metaTask;const code=typeof e.code==="string"&&/^[A-Z0-9_-]{1,100}$/.test(e.code)?e.code:"COLLECTION_ERROR";
   end={...start,type:"completed",outcome:"failed",finishedAt:new Date().toISOString(),errorCode:code,httpStatus:Number.isInteger(e.status)?e.status:null,requestAttempted:e.requestAttempted===true,providerMetadata:meta};
  }
  append(this.root,end);status(this.root,p,"collecting");
  if(end.outcome!=="accepted"){this.stopped=end.errorCode;throw Error(end.errorCode);}
  return end.action;
 }
 async world(world,stage){
  const s=E.create(world.seed,world.days,world.flags);s.scenario=world.climate;
  const frames=[];
  while(E.P.start(s)){
   const actions=[];
   for(const t of s.towns){
    const people=E.P.order(s,t);
    for(const [i,a]of people.entries()){
     if(this.stopped)throw Error(this.stopped);
     const k=t.k===0?await this.one(world,s,t,a,people.length-i-1,stage):E.P.choose(s,t,a,E.P.context(s,t,a));
     E.act(s,t,a,k);actions.push([t.k,a.id,k]);
    }
   }
   E.P.finish(s);frames.push({tick:s.tick,actions,stateHash:digest(s)});
   save(this.root,"data/worlds/"+world.id+".json",{world,stage,ticks:s.tick,frames,state:s,stateHash:digest(s)});
   if(s.tick%3===0)console.log(JSON.stringify({world:world.id,day:s.tick/3,accepted:accounted(rows(this.root),this.p).accepted}));
  }
  return {world:world.id,stateHash:digest(s),ticks:s.tick};
 }
 async stage(stage,schedule){
  const p=this.p;
  if(stage==="study"){
   const done=[...index(rows(this.root)).accepted.values()].filter(r=>r.stage==="calibration");
   if(done.length!==p.budget.maxCalibrationCalls)throw Error("CALIBRATION_INCOMPLETE");
  }
  const selected=stage==="calibration"?[{id:"calibration-"+p.budget.calibrationSeed,seed:p.budget.calibrationSeed,arm:"full",days:1,climate:"Seasonal",flags:{technology:true,jobs:true,buildings:true}}]:schedule;
  for(let i=0;i<selected.length;i+=p.design.concurrency){
   const result=await Promise.allSettled(selected.slice(i,i+p.design.concurrency).map(w=>this.world(w,stage).catch(e=>{this.stopped=e.message;throw e;})));
   if(result.some(x=>x.status==="rejected")){status(this.root,p,"stopped");throw Error(this.stopped||"WORLD_FAILED");}
  }
  status(this.root,p,stage+"-complete");
 }
}
async function main(){
 const p=read("protocol.json"),mode=process.argv[2]||"--preflight";verify();
 if(!["--preflight","--calibrate","--study"].includes(mode))throw Error("INVALID_MODE");
 const lock=path.join(ROOT,"collection.lock"),fd=fs.openSync(lock,"wx");fs.writeFileSync(fd,JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()}));fs.closeSync(fd);
 try{
  const env=privateEnv(p);index(rows(ROOT));
  const pre=await gateway.preflight([p.design.model],{env});save(ROOT,"verification/provider-preflight.json",{...pre,checkedAt:new Date().toISOString(),inferenceRequests:0});
  if(mode==="--preflight"){console.log(JSON.stringify(pre));return;}
  const collector=new Collector(p,{env});await collector.stage(mode==="--calibrate"?"calibration":"study",read("prepared/schedule.json"));
 }finally{fs.unlinkSync(lock);}
}
if(require.main===module)main().catch(e=>{console.error(JSON.stringify({status:"stopped",code:e.code||e.message,httpStatus:e.status||null}));process.exitCode=1;});
module.exports={Collector,accounted,index,rows,reservation,save,verify,main};
