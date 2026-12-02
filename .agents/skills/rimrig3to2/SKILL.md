---
name: rimrig3to2
description: 环世界（RimWorld 1.7）三维转二维正交工程管线：(1) 生物/巨兽纯三维空间骨骼与关键帧解算、三维高度至二维图层高度映射与 GiantRigDef 重定向；(2) 硬表面建筑与载具三维转多视图 1024x1024 RGBA 透明底原素材、90° 旋转分件与 2D 小人座椅空间半空间遮挡分层渲染。
---

# rimrig3to2 Agent 调用契约

工作目录：`D:\rimmod\rimdevtools\rimrig3to2`（纯无头 CLI / API 驱动，零人工 GUI）。

## 1. 子系统 A：建筑与载具多视图贴图制作管线（Hard-Surface 3D → 2D Multi-View）

完整制作规范与数学推导见 [`docs/BUILDING_VEHICLE_MULTIVIEW.md`](../../../docs/BUILDING_VEHICLE_MULTIVIEW.md)。

### 1.1 标准无头渲染入口（Blender Headless + JSON Spec）

```powershell
D:/123/blender/blender.exe -b --python tools/blender_multiview_renderer.py -- specs/vehicle_turret_multiview_1024.json
```

### 1.2 TypeScript 几何投影与遮挡解算 API

从 `./src/index.ts` 导入：
- `solveOrthoMultiViewCameras(cfg)`：由三维包围盒解算共享 `ortho_scale`（`>= 42 px` 安全边距）的 `45°` 四向正交相机（`south` / `east` / `north` / `west`）与 `90°` 纯俯视正北相机（`Euler(0, 0, π)`）；
- `projectWorldAnchorToOrthoPx(cam, worldPt)`：将座椅顶面、炮塔座圈圆心或炮口锚点精确投射为 `1024×1024` 像素坐标；
- `classifyForegroundOccluderMeshes(meshes, view, cfg)`：按相对座椅的水平半空间切分敞开式座舱前景遮挡网格，杜绝 `45°` 仰角下后置高耸天线/舱盖误挡正面 2D 小人。

### 1.3 标准多视图输出结构（`output/<jobId>/`）

- `south.png` / `east.png` / `north.png`（及非对称载具 `west.png`）：独立 **`1024×1024` 8-bit RGBA 透明背景原素材**（四角 `Alpha === 0`，严格 `1:1` 等比例）；
- `south_overlay.png` / `east_overlay.png` / `north_overlay.png`（及 `west_overlay.png`）：独立 `1024×1024` RGBA 前景装甲遮挡层，供 `底图 + 2D 小人贴图 + 前景层` 三明治合成；
- `tryon_2dpawn_*.png`（可选）：将外部 2D 小人三视图贴图按 `sx === sy` 等比例落座合成后的 `1024×1024` RGBA 透明底核验单图；
- `top90_full.png` / `top90_hull.png` / `top90_turret.png` / `top90_maingun.png`（可选）：`90°` 纯正交俯视旋转分件；
- `multiview_manifest.json`：像素比例尺、座椅落座像素坐标与 8-连通域离散碎渣门禁报告。

---

## 2. 子系统 B：生物与巨兽三维骨骼转二维骨骼动画管线（Skeletal 3D → 2D）

1. **通过 JSON 规格文件调用**：
   ```powershell
   npx tsx src/index.ts specs/wolf_quadruped_3to2.json
   ```
2. **通过模块 API 调用**：
   从 `./src/index.ts` 导入 `executeRig3To2Job`、`solveBindHeightTo2DLayers`、`evaluateClipDynamicHeightLayers`。
3. **输出产物结构（`output/<jobId>/`）**：
   - `rig_2d.json`、`anim_2d.json`、`layer_height_2d.json`、`audit_report.json`；
   - `GiantRigDef_<defName>.xml`、`GiantAnimDefs_<defName>.xml`、`topdown_bind_preview.svg`；
   - 配置 `externalTargetRig` 时额外输出离线 LBS 序列帧 GIF、拼板图与连通域质检报告。
