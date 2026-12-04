"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const E=require("./engine.cjs"),p=require("./protocol.json"),{simulate}=require("./pilot.cjs"),{shuffle}=require("../lib.cjs");
const h=b=>crypto.createHash("sha256").update(b).digest("hex");
if(fs.existsSync(path.join(__dirname,"registration.json")))throw Error("Already registered; preserve the prepared schedule");
const worlds=[];
for(const seed of p.design.seedUnits)for(const arm of ["baseline","full"]){
 worlds.push({id:seed+"-"+arm,seed,arm,days:p.design.days,climate:"Seasonal",focalTown:0,
 flags:{technology:arm==="full",jobs:arm==="full",buildings:arm==="full"},maxDecisions:p.design.days*3*4});
}
const seedOrder=shuffle(p.design.seedUnits,p.design.orderSeed);
const armOrders=shuffle([false,false,false,true,true,true],p.design.orderSeed+1);
const schedule=seedOrder.flatMap((seed,i)=>(armOrders[i]?["full","baseline"]:["baseline","full"]).map(arm=>worlds.find(w=>w.seed===seed&&w.arm===arm))).map((w,index)=>({...w,order:index+1}));
if(schedule.filter((w,i)=>i%2===0&&w.arm==="baseline").length!==3)throw Error("Condition order imbalance");
const dir=path.join(__dirname,"prepared");fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,"schedule.json"),JSON.stringify(schedule,null,2)+"\n");
const examples=simulate(p.pilot.seeds[0],p.design.days,{technology:true,jobs:true,buildings:true},"Seasonal","development").snapshots;
fs.writeFileSync(path.join(dir,"request-examples.json"),JSON.stringify(examples,null,2)+"\n");
const sizes=examples.map(x=>Buffer.byteLength(JSON.stringify(x)));
const sourcePaths=["engine.cjs","pilot.cjs","check.cjs","prepare.cjs","protocol.json","README.md"];
const sources=Object.fromEntries(sourcePaths.map(n=>[n,h(fs.readFileSync(path.join(__dirname,n)))]));
const report={status:"prepared-not-registered",mainWorlds:schedule.length,maxMainDecisions:schedule.reduce((n,w)=>n+w.maxDecisions,0),
 calibrationDecisions:p.budget.maxCalibrationCalls,paidCallsExecuted:0,
 sampleRequestUtf8Bytes:{min:Math.min(...sizes),max:Math.max(...sizes),count:sizes.length},
 requestSizingLimit:"These are early scripted examples, not a worst-case token bound or actual provider tokenization. Later memories and legal menus vary. Price and quota must be verified before launch.",
 requestedOutputCeiling:p.design.maxOutputTokens,sourceSha256:sources,scheduleSha256:h(fs.readFileSync(path.join(dir,"schedule.json"))),
 requiredBeforeInference:["durable multi-world collection adapter with mock failure/resume checks","fixed live dollar/attempt ceiling and full prompt-size bound","source/protocol/schedule registration before calibration"]};
fs.writeFileSync(path.join(dir,"PREPARATION.json"),JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify({...report,sourceSha256:undefined}));
