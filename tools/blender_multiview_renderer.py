"""Headless Spec-Driven Blender 3D -> RimWorld 2D Multi-View Sprite Renderer.

Deterministic Agent CLI entrypoint (zero GUI, zero manual clicks):
  blender -b --python tools/blender_multiview_renderer.py -- specs/vehicle_turret_multiview_1024.json

Outputs standalone 1024x1024 RGBA (Alpha=0 transparent background) raw source views
(south.png, east.png, north.png, optional asymmetric west.png), spatial half-space
ForegroundOverlay sprites for 2D RimWorld Pawn seat layering, optional 90-deg pure
top-down modular layers (Hull / Turret / MainGun), and multiview_manifest.json with
8-connected alpha island audit metrics.
"""
import json
import math
import os
import sys
from collections import deque

import bpy
import numpy as np
from mathutils import Euler, Vector

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def resolve_path(p):
    if os.path.isabs(p):
        return p
    return os.path.abspath(os.path.join(PROJECT_ROOT, p))


def configure_rimworld_eevee_and_freestyle(res_px, fs_cfg):
    scene = bpy.context.scene
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except TypeError:
            continue

    scene.render.resolution_x = res_px
    scene.render.resolution_y = res_px
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = 1.0
    scene.render.pixel_aspect_y = 1.0
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"

    try:
        scene.eevee.taa_render_samples = 64
    except AttributeError:
        pass
    try:
        scene.view_settings.view_transform = "Standard"
        scene.view_settings.look = "None"
    except TypeError:
        pass

    floor = bpy.data.objects.get("StudioFloor")
    if floor:
        floor.hide_render = True
        floor.hide_viewport = True

    outer_w = float(fs_cfg.get("outerThicknessPx", 4.2))
    inner_w = float(fs_cfg.get("innerThicknessPx", 1.12))
    crease_deg = float(fs_cfg.get("creaseAngleDeg", 144.0))
    excl_col_name = fs_cfg.get("excludeFloorCollection", "98_Floor_NoOutline")

    scene.render.use_freestyle = True
    scene.render.line_thickness_mode = "ABSOLUTE"
    scene.render.line_thickness = 1.0
    vl = bpy.context.view_layer
    vl.use_freestyle = True
    fs = vl.freestyle_settings
    fs.crease_angle = math.radians(crease_deg)
    while fs.linesets:
        fs.linesets.remove(fs.linesets[0])

    floor_col = bpy.data.collections.get(excl_col_name)

    ls_outer = fs.linesets.new("RW_OuterContour")
    ls_outer.select_silhouette = False
    ls_outer.select_border = False
    ls_outer.select_crease = False
    ls_outer.select_edge_mark = False
    ls_outer.select_material_boundary = False
    ls_outer.select_external_contour = True
    if floor_col:
        ls_outer.select_by_collection = True
        ls_outer.collection = floor_col
        ls_outer.collection_negation = "EXCLUSIVE"
    ls_outer.linestyle.color = (0.035, 0.038, 0.042)
    ls_outer.linestyle.alpha = 1.0
    ls_outer.linestyle.thickness = outer_w
    ls_outer.linestyle.caps = "ROUND"

    ls_inner = fs.linesets.new("RW_InnerSeams")
    ls_inner.select_silhouette = True
    ls_inner.select_border = True
    ls_inner.select_crease = True
    ls_inner.select_edge_mark = False
    ls_inner.select_external_contour = False
    ls_inner.select_material_boundary = True
    if floor_col:
        ls_inner.select_by_collection = True
        ls_inner.collection = floor_col
        ls_inner.collection_negation = "EXCLUSIVE"
    ls_inner.linestyle.color = (0.14, 0.145, 0.155)
    ls_inner.linestyle.alpha = 0.90
    ls_inner.linestyle.thickness = inner_w
    ls_inner.linestyle.caps = "ROUND"


def get_or_make_ortho_cam(name, loc, rot_euler, ortho_scale, col_studio):
    cam_ob = bpy.data.objects.get(name)
    if cam_ob is None:
        cam_data = bpy.data.cameras.new(name)
        cam_ob = bpy.data.objects.new(name, cam_data)
        col_studio.objects.link(cam_ob)
    cam_ob.data.type = "ORTHO"
    cam_ob.data.ortho_scale = ortho_scale
    cam_ob.data.clip_start = 0.1
    cam_ob.data.clip_end = 60.0
    cam_ob.location = Vector(loc)
    cam_ob.rotation_euler = Euler(rot_euler, "XYZ")
    return cam_ob


def mesh_world_bbox_and_center(ob):
    deps = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(deps)
    me = ev.to_mesh()
    if len(me.vertices) == 0:
        ev.to_mesh_clear()
        t = ob.matrix_world.translation.copy()
        return t, t, t
    mw = ob.matrix_world
    pts = [mw @ v.co for v in me.vertices]
    c = sum(pts, Vector((0.0, 0.0, 0.0))) / len(pts)
    bmin = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    bmax = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    ev.to_mesh_clear()
    return c, bmin, bmax


def load_rgba_np(path):
    im = bpy.data.images.load(path)
    w, h = im.size
    px = np.array(im.pixels[:], dtype=np.float32).reshape((h, w, 4))
    bpy.data.images.remove(im)
    return px


def save_rgba_np(px, path):
    h, w, _ = px.shape
    im = bpy.data.images.new("TmpSave", w, h, alpha=True)
    im.pixels.foreach_set(px.ravel())
    im.filepath_raw = path
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    return path


def audit_alpha_islands(px_rgba, alpha_thresh=0.04):
    mask = px_rgba[:, :, 3] > alpha_thresh
    h, w = mask.shape
    vis = np.zeros_like(mask, dtype=bool)
    comps = []
    for y in range(h):
        xs = np.where(mask[y] & ~vis[y])[0]
        for x0 in xs:
            if vis[y, x0]:
                continue
            q = deque([(y, int(x0))])
            vis[y, x0] = True
            cnt = 0
            while q:
                cy, cx = q.popleft()
                cnt += 1
                for dy in (-1, 0, 1):
                    ny = cy + dy
                    if ny < 0 or ny >= h:
                        continue
                    for dx in (-1, 0, 1):
                        nx = cx + dx
                        if 0 <= nx < w and mask[ny, nx] and not vis[ny, nx]:
                            vis[ny, nx] = True
                            q.append((ny, nx))
            comps.append(cnt)
    comps.sort(reverse=True)
    tiny_noise = [c for c in comps[1:] if c < 12]
    return {
        "width": int(w),
        "height": int(h),
        "corner_alpha_zero": bool(px_rgba[0, 0, 3] == 0.0 and px_rgba[-1, -1, 3] == 0.0),
        "nonzero_pixels": int(mask.sum()),
        "components_count": len(comps),
        "tiny_noise_islands_lt12px": len(tiny_noise),
    }


def scale_isotropic_bilinear(px, scale):
    """Strictly 1:1 equal-ratio isotropic scaling (sx == sy == scale) with premultiplied alpha."""
    h, w, _ = px.shape
    nh = max(1, int(round(h * scale)))
    nw = max(1, int(round(w * scale)))
    ys = np.clip((np.arange(nh, dtype=np.float32) + 0.5) / scale - 0.5, 0.0, h - 1.0001)
    xs = np.clip((np.arange(nw, dtype=np.float32) + 0.5) / scale - 0.5, 0.0, w - 1.0001)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, h - 1)
    x1 = np.minimum(x0 + 1, w - 1)
    wy = (ys - y0).reshape((nh, 1, 1))
    wx = (xs - x0).reshape((1, nw, 1))
    pre = np.concatenate([px[:, :, :3] * px[:, :, 3:4], px[:, :, 3:4]], axis=2)
    interp = (pre[y0][:, x0] * (1 - wx) + pre[y0][:, x1] * wx) * (1 - wy) + (
        pre[y1][:, x0] * (1 - wx) + pre[y1][:, x1] * wx
    ) * wy
    a = interp[:, :, 3:4]
    rgb = np.where(a > 1e-6, interp[:, :, :3] / np.maximum(a, 1e-6), 0.0)
    return np.concatenate([np.clip(rgb, 0.0, 1.0), np.clip(a, 0.0, 1.0)], axis=2)


def alpha_over(dst, src):
    sa = src[:, :, 3:4]
    da = dst[:, :, 3:4]
    out_a = sa + da * (1.0 - sa)
    out_rgb = np.where(
        out_a > 1e-6,
        (src[:, :, :3] * sa + dst[:, :, :3] * da * (1.0 - sa)) / np.maximum(out_a, 1e-6),
        0.0,
    )
    return np.concatenate([np.clip(out_rgb, 0.0, 1.0), np.clip(out_a, 0.0, 1.0)], axis=2)


def place_bottom_aligned_1024(sprite_px, res_px, center_x_px, bottom_y_px):
    canvas = np.zeros((res_px, res_px, 4), dtype=np.float32)
    sh, sw, _ = sprite_px.shape
    ys_nz, xs_nz = np.where(sprite_px[:, :, 3] > 0.1)
    if len(ys_nz) == 0:
        return canvas
    vis_y_min = int(ys_nz.min())
    vis_x_mid = 0.5 * float(xs_nz.min() + xs_nz.max())
    x0 = int(round(center_x_px - vis_x_mid))
    y0 = int(round(bottom_y_px - vis_y_min))
    sx0, sy0 = max(0, -x0), max(0, -y0)
    dx0, dy0 = max(0, x0), max(0, y0)
    cw, ch = min(sw - sx0, res_px - dx0), min(sh - sy0, res_px - dy0)
    if cw > 0 and ch > 0:
        canvas[dy0 : dy0 + ch, dx0 : dx0 + cw] = sprite_px[sy0 : sy0 + ch, sx0 : sx0 + cw]
    return canvas


def project_ortho_px(cam_ob, pt_world, res_px):
    p_cam = cam_ob.matrix_world.inverted() @ pt_world
    o_scale = cam_ob.data.ortho_scale
    u_px = (p_cam.x / o_scale + 0.5) * res_px
    v_px = (p_cam.y / o_scale + 0.5) * res_px
    return float(u_px), float(v_px)


def set_visibility(all_meshes, active_subset):
    active_ids = {ob.name for ob in active_subset}
    for ob in all_meshes:
        vis = ob.name in active_ids
        ob.hide_render = not vis
        ob.hide_viewport = not vis
    bpy.context.view_layer.update()


def render_cam(cam_ob, out_path):
    scene = bpy.context.scene
    scene.camera = cam_ob
    scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)
    return out_path


def run_spec(spec_path):
    with open(spec_path, "r", encoding="utf-8") as f:
        spec = json.load(f)

    res_px = int(spec.get("resolutionPx", 1024))
    if res_px != 1024:
        raise ValueError("Multi-view raw source contract requires resolutionPx == 1024")

    blend_path = resolve_path(spec["blendFile"])
    out_dir = resolve_path(spec["outputDir"])
    os.makedirs(out_dir, exist_ok=True)

    bpy.ops.wm.open_mainfile(filepath=blend_path)
    col_studio = bpy.data.collections.get("99_Studio_Camera_Lights") or bpy.context.scene.collection

    all_meshes = [ob for ob in bpy.data.objects if ob.type == "MESH" and ob.name != "StudioFloor"]
    mesh_bounds = {ob.name: mesh_world_bbox_and_center(ob) for ob in all_meshes}

    configure_rimworld_eevee_and_freestyle(res_px, spec.get("freestyle", {}))

    cam_cfg = spec.get("camera", {})
    all_bmin = Vector((
        min(v[1].x for v in mesh_bounds.values()),
        min(v[1].y for v in mesh_bounds.values()),
        min(v[1].z for v in mesh_bounds.values()),
    ))
    all_bmax = Vector((
        max(v[2].x for v in mesh_bounds.values()),
        max(v[2].y for v in mesh_bounds.values()),
        max(v[2].z for v in mesh_bounds.values()),
    ))

    tgt_45 = Vector(cam_cfg.get("target45", [
        0.5 * (all_bmin.x + all_bmax.x),
        0.5 * (all_bmin.y + all_bmax.y),
        0.5 * (all_bmin.z + all_bmax.z),
    ]))
    scale_45 = float(cam_cfg.get("orthoScale45M", max(all_bmax.x - all_bmin.x, all_bmax.y - all_bmin.y) * 1.25))
    d = 7.5

    views_to_export = ["south", "east", "north"]
    if spec.get("exportAsymmetricWest", True):
        views_to_export.append("west")

    cam_locs_45 = {
        "south": Vector((tgt_45.x, tgt_45.y - d, tgt_45.z + d)),
        "east": Vector((tgt_45.x - d, tgt_45.y, tgt_45.z + d)),
        "north": Vector((tgt_45.x, tgt_45.y + d, tgt_45.z + d)),
        "west": Vector((tgt_45.x + d, tgt_45.y, tgt_45.z + d)),
    }

    set_visibility(all_meshes, all_meshes)
    raw_views = {}
    audits = {}
    cams_45 = {}

    for v in views_to_export:
        v_pos = cam_locs_45[v]
        rot_e = (tgt_45 - v_pos).to_track_quat("-Z", "Y").to_euler()
        cam_v = get_or_make_ortho_cam(
            f"RW_Ortho45_{v.capitalize()}Camera",
            loc=v_pos,
            rot_euler=(rot_e.x, rot_e.y, rot_e.z),
            ortho_scale=scale_45,
            col_studio=col_studio,
        )
        cams_45[v] = cam_v
        out_p = os.path.join(out_dir, f"{v}.png")
        render_cam(cam_v, out_p)
        raw_views[v] = out_p
        audits[f"{v}.png"] = audit_alpha_islands(load_rgba_np(out_p))

    overlays = {}
    tryon_outputs = {}
    seat_projections = {}
    seat_cfg = spec.get("cockpitSeatSplit", {})
    if seat_cfg.get("enabled", False):
        seat_pt = Vector(seat_cfg["seatAnchor3d"])
        min_cx, max_cx = seat_cfg["cockpitInnerClearX"]
        seat_prefixes = tuple(seat_cfg.get("seatObjectPrefixes", ["Seat", "CockpitControl"]))
        backrest_prefixes = tuple(seat_cfg.get("backrestPrefixes", ["OperatorBackrest"]))

        for v in views_to_export:
            cam_v = cams_45[v]
            u_px, v_px = project_ortho_px(cam_v, seat_pt, res_px)
            seat_projections[v] = {"uPx": round(u_px, 2), "vBottomUpPx": round(v_px, 2)}

            fg_subset = []
            for ob in all_meshes:
                c, bmin, bmax = mesh_bounds[ob.name]
                is_seat = ob.name.startswith(seat_prefixes)
                is_back = ob.name.startswith(backrest_prefixes)
                if is_seat or is_back:
                    if v == "north" and is_back:
                        fg_subset.append(ob)
                    continue
                if v == "south":
                    if c.z > seat_pt.z + 0.01 and (c.x < min_cx or c.x > max_cx) and c.y < seat_pt.y + 0.27:
                        fg_subset.append(ob)
                elif v == "east":
                    if c.x < seat_pt.x - 0.14 and bmax.z > 0.85:
                        fg_subset.append(ob)
                elif v == "west":
                    if c.x > seat_pt.x + 0.14 and bmax.z > 0.85:
                        fg_subset.append(ob)
                else:
                    if c.y > seat_pt.y + 0.12 and bmax.z > seat_pt.z - 0.05:
                        fg_subset.append(ob)

            set_visibility(all_meshes, fg_subset)
            ov_p = os.path.join(out_dir, f"{v}_overlay.png")
            render_cam(cam_v, ov_p)
            overlays[v] = ov_p
            audits[f"{v}_overlay.png"] = audit_alpha_islands(load_rgba_np(ov_p))

        pawn_cfg = seat_cfg.get("pawn2dTryOn")
        if pawn_cfg and pawn_cfg.get("southPng") and os.path.isfile(resolve_path(pawn_cfg["southPng"])):
            s_raw = load_rgba_np(resolve_path(pawn_cfg["southPng"]))
            e_raw = load_rgba_np(resolve_path(pawn_cfg["eastPng"]))
            n_raw = load_rgba_np(resolve_path(pawn_cfg["northPng"]))
            w_raw = e_raw[:, ::-1, :].copy()
            ys_s = np.where(s_raw[:, :, 3] > 0.1)[0]
            scale_2d = float(pawn_cfg.get("targetSeatedHeightPx", 138.0)) / float(ys_s.max() - ys_s.min() + 1)
            p_map = {
                "south": scale_isotropic_bilinear(s_raw, scale_2d),
                "east": scale_isotropic_bilinear(e_raw, scale_2d),
                "north": scale_isotropic_bilinear(n_raw, scale_2d),
                "west": scale_isotropic_bilinear(w_raw, scale_2d),
            }
            for v in views_to_export:
                bg_px = load_rgba_np(raw_views[v])
                ov_px = load_rgba_np(overlays[v])
                u_px = seat_projections[v]["uPx"]
                v_px = seat_projections[v]["vBottomUpPx"]
                p_layer = place_bottom_aligned_1024(p_map[v], res_px, u_px, v_px - 3.0)
                comp = alpha_over(alpha_over(bg_px, p_layer), ov_px)
                tp = os.path.join(out_dir, f"tryon_2dpawn_{v}.png")
                save_rgba_np(comp, tp)
                tryon_outputs[v] = tp

    topdown90_outputs = {}
    if spec.get("exportTopDown90Modular", False):
        mod_cfg = spec.get("modularGroups", {})
        col_tur = bpy.data.collections.get(mod_cfg.get("turretCollection", "04_Upper_Turret_Weapons"))
        tur_set = set(col_tur.all_objects) if col_tur else set()
        gun_prefixes = tuple(mod_cfg.get("mainGunPrefixes", ["Barrel", "Gun"]))
        hull_objs = [ob for ob in all_meshes if ob not in tur_set]
        gun_objs = [ob for ob in all_meshes if ob in tur_set and ob.name.startswith(gun_prefixes)]
        tur_objs = [ob for ob in all_meshes if ob in tur_set and not ob.name.startswith(gun_prefixes)]

        c90_xy = cam_cfg.get("center90XY", [0.5 * (all_bmin.x + all_bmax.x), 0.5 * (all_bmin.y + all_bmax.y)])
        scale_90 = float(cam_cfg.get("orthoScale90M", max(all_bmax.x - all_bmin.x, all_bmax.y - all_bmin.y) * 1.15))
        cam_90 = get_or_make_ortho_cam(
            "RW_Ortho90_TopCamera",
            loc=(c90_xy[0], c90_xy[1], all_bmax.z + 6.0),
            rot_euler=(0.0, 0.0, math.pi),
            ortho_scale=scale_90,
            col_studio=col_studio,
        )
        for tag, subset in (("top90_full", all_meshes), ("top90_hull", hull_objs), ("top90_turret", tur_objs), ("top90_maingun", gun_objs)):
            if not subset:
                continue
            set_visibility(all_meshes, subset)
            p90 = os.path.join(out_dir, f"{tag}.png")
            render_cam(cam_90, p90)
            topdown90_outputs[tag] = p90
            audits[f"{tag}.png"] = audit_alpha_islands(load_rgba_np(p90))

    manifest = {
        "jobId": spec["jobId"],
        "resolutionPx": res_px,
        "orthoScale45M": scale_45,
        "pixelsPerMeter45": round(res_px / scale_45, 4),
        "rawSourceViews": raw_views,
        "foregroundOverlays": overlays,
        "tryOn2DPawnViews": tryon_outputs,
        "topDown90Modular": topdown90_outputs,
        "seatAnchorProjections": seat_projections,
        "alphaAudit": audits,
    }
    manifest_path = os.path.join(out_dir, "multiview_manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    print("MULTIVIEW_OK", manifest_path)


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not argv:
        raise SystemExit("Usage: blender -b --python tools/blender_multiview_renderer.py -- <spec.json>")
    run_spec(resolve_path(argv[0]))
