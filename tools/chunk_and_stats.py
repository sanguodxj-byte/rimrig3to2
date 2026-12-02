import base64
import hashlib
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path(r"D:\rimmod\rimdevtools\rimrig3to2\output")
chunk_dir = root / "b64_chunks"
chunk_dir.mkdir(parents=True, exist_ok=True)

raw = (root / "defrog_zoom_audit_v2.png").read_bytes()
b64 = base64.b64encode(raw).decode("ascii")
CHUNK = 50000
parts = [b64[i:i+CHUNK] for i in range(0, len(b64), CHUNK)]
for idx, p in enumerate(parts):
    (chunk_dir / f"zoom_{idx:02d}.txt").write_text(p, encoding="ascii")
print(f"ZOOM_PARTS: {len(parts)} total_chars={len(b64)}")

for sub in ["zinogre_m2m_dog_walk", "zinogre_m2m_dog_trot", "zinogre_m2m_dog_run", "zinogre_m2m_dog_suite"]:
    xp = root / sub / "GiantAnimDefs_GCF_Rig_Zinogre.xml"
    t = ET.parse(xp)
    for adef in t.getroot().findall("GiantCreatureFramework.GiantAnimDef"):
        dn = adef.findtext("defName")
        lbl = adef.findtext("label")
        if sub == "zinogre_m2m_dog_suite" and lbl not in ("Idle", "Idle2"):
            continue
        print(f"=== {sub} :: {dn} ({lbl}) ===")
        for li in adef.find("tracks").findall("li"):
            nid = li.findtext("nodeId") or ""
            if nid.startswith("hind_"):
                kfs = li.findall("keyframes/li")
                angs = [float(k.findtext("angle") or 0) for k in kfs]
                sps = [float(k.findtext("sagittalPitch") or 0) for k in kfs]
                cfs = [float(k.findtext("coronalFlap") or 0) for k in kfs]
                print(f"  {nid}: n={len(kfs)} ang=[{min(angs):.2f}, {max(angs):.2f}] mean={sum(angs)/len(angs):.2f} sp=[{min(sps):.2f}, {max(sps):.2f}] cf=[{min(cfs):.2f}, {max(cfs):.2f}] mean_cf={sum(cfs)/len(cfs):.2f}")

m38 = Path(r"D:\rimmod\[GCF]Zinogre\Work\production_v7\hind_paw_repair\dorsal_anatomy_38_final_rgba.png")
print("HASH_38E:", hashlib.sha256(m38.read_bytes()).hexdigest())
tex_dir = Path(r"D:\rimmod\[GCF]Zinogre\1.7\Textures\Things\Pawn\Giant\ZinogreV7")
tex_pngs = sorted(tex_dir.glob("*.png"))
h_all = hashlib.sha256()
for p in tex_pngs:
    h_all.update(p.name.encode("utf-8"))
    h_all.update(hashlib.sha256(p.read_bytes()).digest())
print(f"TEX_COUNT: {len(tex_pngs)} COMBINED_SHA256: {h_all.hexdigest()}")
