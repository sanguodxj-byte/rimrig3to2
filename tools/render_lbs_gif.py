"""Headless offline LBS mesh rasterizer and QA verifier for rimrig3to2.

Consumes binary vertex packets exported by offline SkinnedMeshRuntime evaluation,
composites continuous silhouette underlays (*_Sil.png) and 1:1 RGBA skin meshes
sorted by 2D layerOffset, verifies connected-component & internal-hole invariants,
and writes seamless looping GIF + multi-frame contact sheet + JSON QA telemetry.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import cv2
import numpy as np
from numba import njit
from PIL import Image, ImageDraw, ImageFont


@njit(cache=True)
def raster_triangles(
    canvas: np.ndarray,
    tex: np.ndarray,
    verts: np.ndarray,
    uv: np.ndarray,
    triangles: np.ndarray,
    cx: float,
    cz: float,
    scale: float,
) -> np.ndarray:
    h, w = canvas.shape[:2]
    th, tw = tex.shape[:2]
    for t in range(0, len(triangles), 3):
        i = triangles[t]
        j = triangles[t + 1]
        k = triangles[t + 2]
        x0 = w * 0.5 + (verts[i, 0] - cx) * scale
        y0 = h * 0.5 - (verts[i, 1] - cz) * scale
        x1 = w * 0.5 + (verts[j, 0] - cx) * scale
        y1 = h * 0.5 - (verts[j, 1] - cz) * scale
        x2 = w * 0.5 + (verts[k, 0] - cx) * scale
        y2 = h * 0.5 - (verts[k, 1] - cz) * scale
        den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(den) < 1e-5:
            continue
        left = max(0, int(math.floor(min(x0, x1, x2))))
        right = min(w - 1, int(math.ceil(max(x0, x1, x2))))
        top = max(0, int(math.floor(min(y0, y1, y2))))
        bottom = min(h - 1, int(math.ceil(max(y0, y1, y2))))
        for y in range(top, bottom + 1):
            for x in range(left, right + 1):
                a = ((y1 - y2) * (x + 0.5 - x2) + (x2 - x1) * (y + 0.5 - y2)) / den
                b = ((y2 - y0) * (x + 0.5 - x2) + (x0 - x2) * (y + 0.5 - y2)) / den
                c = 1.0 - a - b
                if a < -1e-5 or b < -1e-5 or c < -1e-5:
                    continue
                u = a * uv[i, 0] + b * uv[j, 0] + c * uv[k, 0]
                v = a * uv[i, 1] + b * uv[j, 1] + c * uv[k, 1]
                tx = min(tw - 1.0, max(0.0, u * tw - 0.5))
                ty = min(th - 1.0, max(0.0, (1.0 - v) * th - 0.5))
                ix = int(tx)
                iy = int(ty)
                xx = min(ix + 1, tw - 1)
                yy = min(iy + 1, th - 1)
                fx = tx - ix
                fy = ty - iy
                color = (
                    tex[iy, ix] * (1.0 - fx) * (1.0 - fy)
                    + tex[iy, xx] * fx * (1.0 - fy)
                    + tex[yy, ix] * (1.0 - fx) * fy
                    + tex[yy, xx] * fx * fy
                )
                alpha = color[3] / 255.0
                if alpha <= 0.001:
                    continue
                olda = canvas[y, x, 3] / 255.0
                outa = alpha + olda * (1.0 - alpha)
                for ch in range(3):
                    canvas[y, x, ch] = (
                        color[ch] * alpha + canvas[y, x, ch] * olda * (1.0 - alpha)
                    ) / outa
                canvas[y, x, 3] = outa * 255.0
    return canvas


def decode_packet(data_dir: Path, clip_name: str) -> tuple[dict, list[dict]]:
    packet = json.loads((data_dir / f"{clip_name}.json").read_text(encoding="utf-8"))
    stride = sum(m["vertexCount"] * 2 for m in packet["meshes"])
    values = np.fromfile(data_dir / packet["binary"], dtype="<f4").reshape(
        packet["frameCount"], stride
    )
    frames = []
    for i in range(packet["frameCount"]):
        meshes = []
        offset = 0
        for m in packet["meshes"]:
            size = m["vertexCount"] * 2
            verts = values[i, offset : offset + size].reshape(-1, 2)
            meshes.append(
                {
                    **m,
                    "vertices": verts,
                }
            )
            offset += size
        frames.append({"tick": packet["timeline"][i], "meshes": meshes})
    return packet, frames


def render_clip(
    data_dir: Path,
    tex_root: Path,
    out_dir: Path,
    clip_name: str,
    prefix: str,
    width: int = 520,
    height: int = 800,
) -> dict:
    packet, frames = decode_packet(data_dir, clip_name)
    tex_cache: dict[str, np.ndarray] = {}
    all_verts = []

    for frame in frames:
        for mesh in frame["meshes"]:
            all_verts.append(mesh["vertices"])
            tkey = mesh["texture"]
            if tkey not in tex_cache:
                tex_cache[tkey] = np.array(
                    Image.open(tex_root / f"{tkey}.png").convert("RGBA"),
                    dtype=np.float32,
                )
            skey = mesh.get("silhouette")
            if skey and skey not in tex_cache:
                tex_cache[skey] = np.array(
                    Image.open(tex_root / f"{skey}.png").convert("RGBA"),
                    dtype=np.float32,
                )

    concat_v = np.concatenate(all_verts, axis=0)
    lo = concat_v.min(axis=0)
    hi = concat_v.max(axis=0)
    cx = float((lo[0] + hi[0]) * 0.5)
    cz = float((lo[1] + hi[1]) * 0.5)
    span_x = max(1e-3, float(hi[0] - lo[0]))
    span_z = max(1e-3, float(hi[1] - lo[1]))
    # Strict isotropic 1:1 scale (sx === sy), zero non-uniform stretching
    scale = min((width - 64.0) / span_x, (height - 72.0) / span_z)

    clean_frames: list[Image.Image] = []
    sheet_frames: list[Image.Image] = []
    qa_records: list[dict] = []

    try:
        label_font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 14)
    except Exception:
        label_font = ImageFont.load_default()

    for idx, frame in enumerate(frames):
        canvas = np.zeros((height, width, 4), dtype=np.float32)

        # Pass 1: Continuous black silhouette underlay
        for mesh in frame["meshes"]:
            skey = mesh.get("silhouette")
            if skey:
                raster_triangles(
                    canvas,
                    tex_cache[skey],
                    np.asarray(mesh["vertices"], dtype=np.float32),
                    np.asarray(mesh["uv"], dtype=np.float32),
                    np.asarray(mesh["triangles"], dtype=np.int32),
                    cx,
                    cz,
                    scale,
                )

        # Pass 2: Skinned meshes sorted monotonically by 2D layerOffset
        for mesh in sorted(frame["meshes"], key=lambda m: m["layer"]):
            raster_triangles(
                canvas,
                tex_cache[mesh["texture"]],
                np.asarray(mesh["vertices"], dtype=np.float32),
                np.asarray(mesh["uv"], dtype=np.float32),
                np.asarray(mesh["triangles"], dtype=np.int32),
                cx,
                cz,
                scale,
            )

        rgba_u8 = np.clip(canvas, 0, 255).astype(np.uint8)
        alpha_mask = (rgba_u8[..., 3] > 128).astype(np.uint8)

        _, _, stats, _ = cv2.connectedComponentsWithStats(alpha_mask, 8)
        major_components = [
            int(s[cv2.CC_STAT_AREA]) for s in stats[1:] if s[cv2.CC_STAT_AREA] > 30
        ]

        inv_filled = (1 - alpha_mask).copy()
        cv2.floodFill(inv_filled, None, (0, 0), 2)
        _, _, hstats, _ = cv2.connectedComponentsWithStats(
            (inv_filled == 1).astype(np.uint8), 8
        )
        holes = [
            int(s[cv2.CC_STAT_AREA]) for s in hstats[1:] if s[cv2.CC_STAT_AREA] > 20
        ]

        qa_records.append(
            {
                "frame": idx,
                "tick": float(frame["tick"]),
                "majorConnectedComponents": major_components,
                "internalOpeningsPixels": holes,
            }
        )

        # Clean studio frame for GIF (zero debug text overlay, zero blur)
        bg = Image.new("RGBA", (width, height), (34, 40, 48, 255))
        shadow_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sdraw = ImageDraw.Draw(shadow_layer)
        sh_w = int(width * 0.34)
        sh_h = int(height * 0.44)
        sh_cx = width // 2
        sh_cy = int(height * 0.46)
        sdraw.ellipse(
            (sh_cx - sh_w // 2, sh_cy - sh_h // 2, sh_cx + sh_w // 2, sh_cy + sh_h // 2),
            fill=(18, 22, 27, 90),
        )
        bg.alpha_composite(shadow_layer)
        bg.alpha_composite(Image.fromarray(rgba_u8))
        rgb_clean = bg.convert("RGB")
        clean_frames.append(rgb_clean)

        # Annotated frame for QA contact sheet
        sheet_im = rgb_clean.copy()
        draw = ImageDraw.Draw(sheet_im)
        draw.rectangle((0, height - 28, width, height), fill=(24, 28, 34))
        draw.text(
            (12, height - 24),
            f"{clip_name} | frame {idx + 1}/{len(frames)} | tick={frame['tick']:.1f} | comp={len(major_components)} holes={len(holes)}",
            font=label_font,
            fill=(196, 208, 222),
        )
        sheet_frames.append(sheet_im)

    is_loop = bool(packet.get("loop", True))
    # Drop duplicate loop-seam end frame so cyclic GIF plays with zero wrap pause
    gif_frames = clean_frames[:-1] if (is_loop and len(clean_frames) > 2) else clean_frames
    durations = [33 if i % 3 != 2 else 34 for i in range(len(gif_frames))]
    if not is_loop and durations:
        durations[-1] = 500

    out_dir.mkdir(parents=True, exist_ok=True)
    base_name = f"{prefix}_{clip_name.lower()}" if prefix else clip_name.lower()
    gif_path = out_dir / f"{base_name}.gif"
    sheet_path = out_dir / f"{base_name}_sheet.png"
    qa_path = out_dir / f"{base_name}_qa.json"

    # Unified 256-color palette across the full cycle eliminates inter-frame palette flicker
    # and enables lossless GIF sub-rectangle frame optimization.
    strip = Image.new("RGB", (width * len(gif_frames), height))
    for idx_f, frm in enumerate(gif_frames):
        strip.paste(frm, (idx_f * width, 0))
    master_pal = strip.quantize(
        colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE
    )
    pal_frames = [
        f.quantize(palette=master_pal, dither=Image.Dither.NONE) for f in gif_frames
    ]
    pal_frames[0].save(
        gif_path,
        save_all=True,
        append_images=pal_frames[1:],
        duration=durations,
        loop=0,
        optimize=True,
    )

    # 8-frame contact sheet (4x2 grid) across unique cycle frames for visual inspection
    sample_pool = sheet_frames[:-1] if (is_loop and len(sheet_frames) > 2) else sheet_frames
    cols = 4
    rows = 2
    sel_indices = np.linspace(0, len(sample_pool) - 1, cols * rows, dtype=int)
    board = Image.new("RGB", (width * cols, height * rows), (20, 24, 30))
    for k, f_idx in enumerate(sel_indices):
        board.paste(sample_pool[int(f_idx)], ((k % cols) * width, (k // cols) * height))
    board.save(sheet_path)

    max_comp = max((len(r["majorConnectedComponents"]) for r in qa_records), default=0)
    max_hole = max(
        (px for r in qa_records for px in r["internalOpeningsPixels"]),
        default=0,
    )
    summary = {
        "clip": clip_name,
        "gifPath": str(gif_path),
        "contactSheetPath": str(sheet_path),
        "qaJsonPath": str(qa_path),
        "frameCount": len(gif_frames),
        "evaluatedPoses": len(frames),
        "maxMajorComponents": max_comp,
        "maxHolePixels": max_hole,
        "frames": qa_records,
    }
    qa_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "frames"}), flush=True)
    return summary


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--tex-root", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--prefix", default="")
    parser.add_argument("--clips", nargs="+", required=True)
    args = parser.parse_args()

    results = {}
    for clip in args.clips:
        results[clip] = render_clip(
            Path(args.data_dir),
            Path(args.tex_root),
            Path(args.out_dir),
            clip,
            args.prefix,
        )
    (Path(args.out_dir) / "lbs_render_manifest.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
