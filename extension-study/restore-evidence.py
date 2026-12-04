"""Restore archived recorded evidence without network calls or overwriting changes."""
from pathlib import Path,PurePosixPath
import json,hashlib,zipfile,io
R=Path(__file__).resolve().parent
def main():
 report=json.loads((R/"EVIDENCE_MANIFEST.json").read_text());data=(R/"evidence.zip").read_bytes()
 assert hashlib.sha256(data).hexdigest()==report["sha256"],"Archive hash mismatch"
 restored=0
 with zipfile.ZipFile(io.BytesIO(data)) as z:
  assert set(z.namelist())==set(report["files"])|{"PAYLOAD-MANIFEST.json"},"Archive member mismatch"
  assert json.loads(z.read("PAYLOAD-MANIFEST.json"))==report["files"],"Embedded manifest mismatch"
  # Validate the entire archive and all target paths before writing anything.
  items=[]
  for name,meta in report["files"].items():
   rel=PurePosixPath(name);assert not rel.is_absolute() and ".." not in rel.parts and "\\" not in name and name.startswith("data/"),"Unsafe path"
   target=(R/name).resolve();assert target.is_relative_to(R)
   payload=z.read(name);assert len(payload)==meta["bytes"] and hashlib.sha256(payload).hexdigest()==meta["sha256"],"Payload mismatch"
   if target.exists():assert target.read_bytes()==payload,"Refusing to overwrite changed evidence: "+name
   else:items.append((target,payload))
  for target,payload in items:target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(payload);restored+=1
 print(json.dumps({"verified":True,"payloadFiles":len(report["files"]),"restored":restored,"networkCalls":0}))
if __name__=="__main__":main()
