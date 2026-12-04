"use strict";
const fs=require("node:fs"),path=require("node:path"),E=require("./engine.cjs");
const root=__dirname;
if(fs.existsSync(path.join(root,"data/attempts.jsonl")))throw Error("Cannot register after collection starts");
const names=["engine.cjs","collect.cjs","check.cjs","check-collector.cjs","analyze.cjs","audit.py","protocol.json","prepared/schedule.json","../lib.cjs","../vendor/common-ground/engine.js","../vendor/common-ground/growth.js","../vendor/common-ground/run.cjs","../vendor/common-ground/llm/gateway.cjs"];
const files=Object.fromEntries(names.map(n=>[n,E.hash(fs.readFileSync(path.join(root,n)))]));
const r={schema:"common-ground-extension-registration/1",registeredAt:new Date().toISOString(),calibrationCallsBeforeRegistration:0,studyCallsBeforeRegistration:0,
 files,protocolSha256:files["protocol.json"],plannedMainWorlds:12,plannedMaximumMainDecisions:1440};
fs.writeFileSync(path.join(root,"registration.json"),JSON.stringify(r,null,2)+"\n");console.log(JSON.stringify(r));
