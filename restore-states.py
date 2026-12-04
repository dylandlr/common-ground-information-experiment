"""Restore the frozen scenario bundle after cloning the repository."""
import hashlib,json,pathlib,zipfile
base=pathlib.Path(__file__).resolve().parent
registration=json.loads((base/"registration.json").read_text(encoding="utf-8"))
with zipfile.ZipFile(base/"state-bundle.zip") as bundle:
    for entry in bundle.infolist():
        target=(base/entry.filename).resolve()
        if not target.is_relative_to(base/"data") or entry.is_dir():
            raise ValueError("Unexpected archive entry")
        payload=bundle.read(entry)
        expected=registration["files"].get(entry.filename)
        if not expected or hashlib.sha256(payload).hexdigest()!=expected:
            raise ValueError("Frozen state hash mismatch")
        target.parent.mkdir(parents=True,exist_ok=True)
        if target.exists() and target.read_bytes()!=payload:
            raise ValueError("Refusing to replace different local state")
        target.write_bytes(payload)
print("Restored and verified frozen states, setup histories, and schedule.")
