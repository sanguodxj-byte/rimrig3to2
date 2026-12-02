import base64, hashlib
from pathlib import Path
raw = Path(r"D:\rimmod\rimdevtools\rimrig3to2\output\defrog_zoom_audit_v2.png").read_bytes()
print("SHA256:" + hashlib.sha256(raw).hexdigest())
print("ZOOMV2_B64:" + base64.b64encode(raw).decode("ascii") + ":END_ZOOMV2")
