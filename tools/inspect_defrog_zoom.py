import base64
import io
import xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(r"D:\rimmod\rimdevtools\rimrig3to2\output")
for sub in sorted(root.glob("zinogre_m2m_dog_*")):
    files = [p.name for p in sorted(sub.iterdir())]
    print("DIR:", sub.name, "->", files)

gaits = [
    ("Walk (24f)", root / "zinogre_m2m_dog_walk" / "zinogre_m2m_dog_walk_walk.gif", [0, 4, 8, 12, 16, 20]),
    ("Trot (18f)", root / "zinogre_m2m_dog_trot" / "zinogre_m2m_dog_trot.gif", [0, 3, 6, 9, 12, 15]),
    ("Run  (18f)", root / "zinogre_m2m_dog_run" / "zinogre_m2m_dog_run.gif", [0, 3, 6, 9, 12, 15]),
]

crop_box = (85, 430, 435, 745)
cw, ch = crop_box[2] - crop_box[0], crop_box[3] - crop_box[1]
canvas = Image.new("RGB", (cw * 6, (ch + 24) * 3), (24, 26, 32))
draw = ImageDraw.Draw(canvas)

for r_idx, (label, gif_path, idxs) in enumerate(gaits):
    im = Image.open(gif_path)
    n_frames = im.n_frames
    for c_idx, f_idx in enumerate(idxs):
        im.seek(f_idx % n_frames)
        fr = im.convert("RGB").crop(crop_box)
        ox = c_idx * cw
        oy = r_idx * (ch + 24)
        canvas.paste(fr, (ox, oy + 24))
        for rx in (83, 266):
            for yy in range(oy + 24, oy + 24 + ch, 8):
                draw.line([(ox + rx, yy), (ox + rx, min(yy + 4, oy + 24 + ch - 1))], fill=(90, 175, 255), width=1)
        draw.rectangle([ox, oy, ox + cw - 1, oy + 24 + ch - 1], outline=(55, 60, 72))
        draw.text((ox + 6, oy + 5), f"{label} f={f_idx}/{n_frames}", fill=(230, 235, 245))

q = canvas.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
out_png = root / "defrog_zoom_audit_v2.png"
q.save(out_png, format="PNG", optimize=True, compress_level=9)
raw = out_png.read_bytes()
b64_lines = base64.b64encode(raw).decode("ascii")
out_b64 = root / "defrog_zoom_audit_v2.b64.txt"
# Write in 120-char lines so fs_read_text_file can read cleanly
wrapped = "\n".join(b64_lines[i:i+120] for i in range(0, len(b64_lines), 120))
out_b64.write_text(wrapped, encoding="ascii")
print("SAVED_ZOOM:", out_png, "BYTES:", len(raw), "B64_CHARS:", len(b64_lines), "LINES:", wrapped.count("\n") + 1)

anim_path = Path(r"D:\rimmod\[GCF]Zinogre\1.7\Defs\Animations_Zinogre.xml")
tree = ET.parse(anim_path)
for adef in tree.getroot().findall("GiantCreatureFramework.GiantAnimDef"):
    dn = adef.findtext("defName")
    dur = adef.findtext("durationTicks")
    loop = adef.findtext("loop")
    tracks = adef.find("tracks")
    hind_bones = []
    if tracks is not None:
        for li in tracks.findall("li"):
            nid = li.findtext("nodeId") or ""
            if nid.startswith("hind_"):
                kfs = li.findall("keyframes/li")
                angles = [float(k.findtext("angle") or 0) for k in kfs]
                flaps = [float(k.findtext("coronalFlap") or 0) for k in kfs]
                hind_bones.append(
                    f"{nid}(n={len(kfs)},ang=[{min(angles):.1f},{max(angles):.1f}],flap=[{min(flaps):.1f},{max(flaps):.1f}])"
                )
    print(f"CLIP {dn}[dur={dur},loop={loop}]:", ", ".join(hind_bones) if hind_bones else "NO_HIND_TRACKS")
