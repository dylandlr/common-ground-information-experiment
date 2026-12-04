"""Independent arithmetic, request-integrity and budget audit. No inference."""
from pathlib import Path
import json,hashlib,math
R=Path(__file__).resolve().parent
read=lambda n:json.loads((R/n).read_text())
def need(x,msg):
 if not x:raise ValueError(msg)
def sha(b):return hashlib.sha256(b).hexdigest()
def main():
 p=read("protocol.json");s=read("results/summary.json");data=[json.loads(x) for x in (R/"data/attempts.jsonl").read_text().splitlines()]
 starts={r["attemptId"]:r for r in data if r["type"]=="started"};ends={r["attemptId"]:r for r in data if r["type"]=="completed"}
 need(len(starts)==len(ends),"Unresolved attempts");accepted={};charged=0;tokens=0
 for id,start in starts.items():
  end=ends[id];need(end["inputHash"]==start["inputHash"] and end["trialId"]==start["trialId"],"Ledger mismatch")
  request=read("data/requests/"+id+".json");encoded=json.dumps(request["input"],separators=(",",":"),ensure_ascii=False).encode()
  need(sha(encoded)==start["inputHash"],"Input hash mismatch")
  if end["outcome"]=="accepted":
   need(end["trialId"] not in accepted,"Duplicate accepted");accepted[end["trialId"]]=end
   need(end["action"] in request["input"]["legal"],"Illegal response")
   wire=read("data/wire/"+id+".json")
   need(json.loads(wire["messages"][1]["content"])==request["input"]["observation"],"Wire observation mismatch")
   need(wire["model"]==p["design"]["model"],"Wire model mismatch")
   need(wire["temperature"]==p["design"]["temperature"],"Temperature mismatch")
   need(wire.get("max_tokens",wire.get("max_completion_tokens"))==p["design"]["maxOutputTokens"],"Output ceiling mismatch")
  u=end.get("usage") or {};i=u.get("prompt_tokens",u.get("input_tokens"));o=u.get("completion_tokens",u.get("output_tokens"))
  if end["outcome"]=="accepted" and isinstance(i,int) and isinstance(o,int):charged+=(i*.25+o*2)/1e6;tokens+=u.get("total_tokens",i+o)
  else:charged+=start["reservation"]["usd"]
 need(len(starts)<=p["budget"]["maxTotalAttempts"] and charged<=p["budget"]["ceilingUsd"],"Budget exceeded")
 pairs=[];raw={}
 for world in read("prepared/schedule.json"):
  w=read("data/worlds/"+world["id"]+".json");people=w["state"]["towns"][0]["people"]
  need(w["ticks"]==30 and len(people)==4,"Incomplete world")
  health=sum(a["hp"] for a in people)/4;survival=sum(a["alive"] for a in people)/4
  raw[(world["seed"],world["arm"])]=(health,survival)
  result=next(x for x in s["rows"] if x["id"]==world["id"])
  need(result["health"]==health and result["survival"]==survival,"World metric mismatch")
 for seed in p["design"]["seedUnits"]:pairs.append(raw[(seed,"full")][0]-raw[(seed,"baseline")][0])
 mean=sum(pairs)/len(pairs);x=p["estimands"]["bootstrapSeed"]&0xffffffff
 def rng():
  nonlocal x
  x^=(x<<13)&0xffffffff;x^=x>>17;x^=(x<<5)&0xffffffff;x&=0xffffffff
  return x/4294967296
 draws=sorted(sum(pairs[int(rng()*len(pairs))] for _ in pairs)/len(pairs) for _ in range(p["estimands"]["bootstrapDraws"]))
 def quantile(q):
  at=(len(draws)-1)*q;i=int(at);return draws[i]+(draws[min(i+1,len(draws)-1)]-draws[i])*(at-i)
 interval=[quantile(.025),quantile(.975)]
 need(abs(mean-s["primary"]["differenceFullMinusBaseline"])<1e-12,"Effect mismatch")
 need(all(abs(a-b)<1e-12 for a,b in zip(interval,s["primary"]["exploratory95Interval"])),"Interval mismatch")
 need(abs(charged-s["accounting"]["chargedUsd"])<1e-10,"Usage-cost mismatch")
 result={"passed":True,"acceptedStudy":sum(r["stage"]=="study" for r in accepted.values()),"acceptedCalibration":sum(r["stage"]=="calibration" for r in accepted.values()),"attempts":len(starts),"failed":sum(r["outcome"]=="failed" for r in ends.values()),"reportedTokens":tokens,"accountedListPriceUsd":charged,"primaryDifference":mean,"exploratory95Interval":interval,"checks":["ledger/input hash/wire settings","legal accepted actions","raw founder health and survival","independent paired bootstrap","attempt and cost ceiling"],"scope":"Dynamic replay and source identities are separately checked by analyze.cjs."}
 (R/"verification/independent-audit.json").write_text(json.dumps(result,indent=2)+"\n");print(json.dumps(result))
if __name__=="__main__":main()
