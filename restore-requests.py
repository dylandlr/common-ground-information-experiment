"""Restore exact saved requests, refusing to replace different local files."""
from pathlib import Path
import hashlib,json,zipfile
R=Path(__file__).resolve().parent
manifest=json.loads((R/"REQUEST_MANIFEST.json").read_text(encoding="utf8"))
sha=lambda b:hashlib.sha256(b).hexdigest()
if sha((R/"registration.json").read_bytes())!=manifest["registrationSha256"]:raise ValueError("Registration mismatch")
if sha((R/"data/attempts.jsonl").read_bytes())!=manifest["attemptLedgerSha256"]:raise ValueError("Ledger mismatch")
with zipfile.ZipFile(R/"request-bundle.zip") as z:
 if set(z.namelist())!=set(manifest["files"]):raise ValueError("Request archive inventory mismatch")
 for entry in z.infolist():
  target=(R/entry.filename).resolve();payload=z.read(entry)
  if not target.is_relative_to(R/"data/requests") or entry.is_dir():raise ValueError("Unexpected archive entry")
  if sha(payload)!=manifest["files"][entry.filename]:raise ValueError("Request hash mismatch")
  if target.exists() and target.read_bytes()!=payload:raise ValueError("Refusing to replace different saved request")
  target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(payload)
print("Restored and verified all 300 calibration/main request snapshots.")
