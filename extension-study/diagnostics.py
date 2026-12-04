"""Descriptive usage and behavior diagnostics; does not change the primary estimate."""
from pathlib import Path
import json,collections,statistics
R=Path(__file__).resolve().parent
def main():
 rows=[json.loads(x) for x in (R/"data/attempts.jsonl").read_text().splitlines()]
 ends=[r for r in rows if r["type"]=="completed"]
 groups=[]
 for stage,arm in [("calibration","full"),("study","baseline"),("study","full")]:
  g=[r for r in ends if r["stage"]==stage and r["arm"]==arm]
  accepted=[r for r in g if r["outcome"]=="accepted"]
  inputs=[r["usage"]["prompt_tokens"] for r in accepted if isinstance((r.get("usage") or {}).get("prompt_tokens"),int)]
  outputs=[r["usage"]["completion_tokens"] for r in accepted if isinstance((r.get("usage") or {}).get("completion_tokens"),int)]
  groups.append({"stage":stage,"arm":arm,"attempts":len(g),"accepted":len(accepted),"meanInputTokens":statistics.mean(inputs) if inputs else None,"meanOutputTokens":statistics.mean(outputs) if outputs else None,"inputUsageCovered":len(inputs),"outputUsageCovered":len(outputs),"meanLatencyMs":statistics.mean(r["latencyMs"] for r in accepted) if accepted else None,"actions":dict(collections.Counter(r["action"] for r in accepted))})
 result={"groups":groups,"returnedModelIds":sorted({m for r in ends for m in r.get("providerMetadata",{}).get("returnedModelIds",[])}),"firstRequestUtc":min(r["startedAt"] for r in ends),"lastCompletionUtc":max(r["finishedAt"] for r in ends),"failures":[{"trialId":r["trialId"],"errorCode":r["errorCode"],"httpStatus":r["httpStatus"]} for r in ends if r["outcome"]=="failed"],"scope":"Descriptive operational/action accounting; no additional hypothesis test"}
 summary=json.loads((R/"results/summary.json").read_text())
 assert summary["complete"]
 result["resourceDispersion"]=[]
 for world in summary["rows"]:
  metrics={}
  for key in ["food","energy","cash","wood","hp"]:
   values=[r[key] for r in world["finalResources"]]
   metrics[key]={"populationSd":statistics.pstdev(values),"range":max(values)-min(values)}
  result["resourceDispersion"].append({"world":world["id"],"metrics":metrics})
 result["resourceDispersionDefinition"]="Within-world population SD and max-minus-min across all four original founders at day ten; descriptive, no additional test."
 (R/"results/diagnostics.json").write_text(json.dumps(result,indent=2)+"\n");print(json.dumps({k:v for k,v in result.items() if k not in ("groups","resourceDispersion")}))
if __name__=="__main__":main()
