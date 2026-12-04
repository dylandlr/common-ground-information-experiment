"use strict";
const fs=require("node:fs"),path=require("node:path");
const {ROOT,hash,read,write}=require("./lib.cjs");
function walk(dir){return fs.readdirSync(path.join(ROOT,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.posix.join(dir,e.name)):[path.posix.join(dir,e.name)]);}
function main(){
 const target=path.join(ROOT,"registration.json");
 if(fs.existsSync(target))throw Error("Registration already exists; refusing overwrite");
 const source=read("SOURCE_MANIFEST.json");
 for(const [file,expected]of Object.entries(source.files))if(hash(fs.readFileSync(path.join(ROOT,"vendor/common-ground",file)))!==expected)throw Error("Frozen vendor mismatch");
 const files=["lib.cjs","build-states.cjs","analyze.cjs","run-study.cjs","check.cjs","check-runner.cjs","register.cjs","protocol.json","SOURCE_MANIFEST.json","audit/pilot-attempts.jsonl","docs/AMENDMENT.md",
 ...walk("vendor"),...walk("data/states"),...walk("data/calibration"),"data/schedule.json","data/state-generation.json"];
 const p=read("protocol.json"),schedule=read("data/schedule.json"),{inputs}=require("./lib.cjs"),{requestReservation}=require("./run-study.cjs");
 const reserves=schedule.map(t=>requestReservation(t.model,inputs(read(t.file),t.condition),p));
 const record={schema:"common-ground-information-registration/2",createdAt:new Date().toISOString(),
 inferenceCallsBeforeRegistration:30,calibrationCallsBeforeRegistration:12,pilotCallsBeforeRegistration:18,mainStudyCallsBeforeRegistration:0,selectedStates:24,scheduledStudyCalls:288,
 notes:"Amended after schedule audit without inspecting study action outcomes. All 18 initial study calls are archived as pilot-v1 and excluded from the new main comparison. Calibration is retained; states, treatment, models, estimand, and analysis are unchanged. See docs/AMENDMENT.md.",
 plannedStudyReservedListPriceUsd:reserves.reduce((a,x)=>a+x.usdReserve,0),
 plannedStudyReservedTokens:reserves.reduce((a,x)=>a+x.inputReserve+x.outputReserve,0),
 files:Object.fromEntries(files.sort().map(f=>[f,hash(fs.readFileSync(path.join(ROOT,f)))]))};
 write("registration.json",record);
 console.log(JSON.stringify({registeredFiles:files.length,studyReserveUsd:record.plannedStudyReservedListPriceUsd,studyReserveTokens:record.plannedStudyReservedTokens,registrationSha256:hash(fs.readFileSync(target))},null,2));
}
if(require.main===module)main();
