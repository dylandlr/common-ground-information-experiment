"""Freeze complete raw evidence after the registered audits pass."""
from pathlib import Path
import json,hashlib,zipfile,io
R=Path(__file__).resolve().parent
def main():
 summary=json.loads((R/"results/summary.json").read_text());audit=json.loads((R/"verification/independent-audit.json").read_text())
 assert summary["complete"] and audit["passed"]
 payload={p.relative_to(R).as_posix():p.read_bytes() for p in sorted((R/"data").rglob("*")) if p.is_file() and ".tmp" not in p.name}
 assert "data/attempts.jsonl" in payload
 manifest={n:{"bytes":len(b),"sha256":hashlib.sha256(b).hexdigest()} for n,b in payload.items()}
 stream=io.BytesIO()
 with zipfile.ZipFile(stream,"w",zipfile.ZIP_DEFLATED,compresslevel=9) as z:
  for n,b in payload.items():
   item=zipfile.ZipInfo(n,(2026,12,2,0,0,0));item.compress_type=zipfile.ZIP_DEFLATED;z.writestr(item,b)
  item=zipfile.ZipInfo("PAYLOAD-MANIFEST.json",(2026,12,2,0,0,0));item.compress_type=zipfile.ZIP_DEFLATED
  z.writestr(item,(json.dumps(manifest,indent=2)+"\n").encode())
 data=stream.getvalue();(R/"evidence.zip").write_bytes(data)
 report={"schema":"common-ground-extension-evidence/1","archive":"evidence.zip","bytes":len(data),"sha256":hashlib.sha256(data).hexdigest(),"files":manifest,
 "scope":"Public simulation inputs, replay data and model settings. Provider response identifiers omitted."}
 (R/"EVIDENCE_MANIFEST.json").write_text(json.dumps(report,indent=2)+"\n")
 print(json.dumps({k:v for k,v in report.items() if k!="files"}))
if __name__=="__main__":main()
