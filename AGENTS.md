# rimrig3to2 Agent 架构契约与硬性边界

## 1. 项目定位与纯 Agent 自治铁律

- `rimrig3to2` 位于 `D:\rimmod\rimdevtools\rimrig3to2`，是面向环世界（RimWorld 1.7）的**三维空间至二维正交俯视确定性映射与贴图工程管线**，包含两大无头子系统：
  1. **生物与巨兽三维骨骼转二维骨骼动画解算器（`src/rig3d/` + `src/mapper3to2/`）**：在无头环境下解算纯三维空间骨骼与关键帧动画（内置 `assets/skeletons/` 与 `assets/animations/` 严格保持零网格、零材质纯骨骼轨道），确定性映射至环世界俯视角二维骨骼树、三维高程至二维图层栈、LBS 蒙皮胶囊体与 XML 定义。
  2. **建筑与载具三维硬表面转多视图 `1024×1024` RGBA 贴图管线（`src/multiview/` + `tools/blender_multiview_renderer.py` + `docs/BUILDING_VEHICLE_MULTIVIEW.md`）**：基于冻结硬表面 Blender 工程与结构化 JSON 规格，确定性解算环世界 `45°` 正交多视图（`south` / `east` / `north` 及非对称 `west`）与 `90°` 纯俯视模块化旋转分件（`Hull` / `Turret` / `MainGun`），输出独立 `1024×1024` RGBA 透明底原素材与空间半空间前景遮挡层（`ForegroundOverlay`），支持纯 2D 小人贴图等比例落座合成。
- **零人工界面与零人工指令铁律**：
  - 本项目完全由 Agent 编程调用、投递 JSON 规格并读取结构化产物。
  - 严禁在本项目中引入任何面向人类的图形界面（禁止 React、Vue、HTML 页面、CSS、WebGL 交互视口、画板组件、本地前端预览服务器）或面向人类的交互式命令行提示。
  - 所有入口仅接收结构化 JSON 载荷或 TypeScript/Python CLI 参数，所有输出均为确定性 JSON 清单、XML 定义与无损透明底图像资产。

## 2. 生物骨骼坐标系变换与手性映射规范（3D -> RimWorld Top-Down 2D）

1. **三维归一化空间（Canonical 3D Rig Space，右手系）**：
   - 原点 `(0, 0, 0)`：站姿最低触地骨骼关节严格归零至 `Y_3d = 0.000m`，水平包围盒中心位于 `X_3d = 0, Z_3d = 0`。
   - `+Z_3d`：生物头吻前向（Cranio-caudal Forward）。
   - `+Y_3d`：背侧向上高度（Dorsal Up，单位：米）。
   - `+X_3d`：生物解剖学左侧；`-X_3d`：生物解剖学右侧（由语义骨骼左右锚点自动校正手性符号 `chiralitySign`）。
2. **环世界俯视二维绑定空间（RimWorld Top-Down 2D Space，面朝正北 North）**：
   - `X_rw = (-chiralitySign * X_3d) / metersPerCell`（`-X_rw` 左 / `+X_rw` 右）
   - `Z_rw = Z_3d / metersPerCell`（`+Z_rw` 正北前向，对应贴图像素 `-Y_px`）
   - `H_rw = Y_3d / metersPerCell`
   - `pixelsPerCell = resolution / S`，`pixelX = resolution * 0.5 + localX_rw * pixelsPerCell`，`pixelY = resolution * 0.5 - localZ_rw * pixelsPerCell`。
3. **三维关节姿态向俯视二维骨骼自由度分解**：
   - `angle`：水平面 `XZ` 顺时针偏航角增量（度，`0 = North`，`+90 = East`，`180 = South`，`-90 = West`）。
   - `offset`：节点在父空间或根空间的平面位移 `(dx_rw, dz_rw)`（单位：格，根节点含腾空正交透视抬升补偿 `airborneVisualLiftCellsZ`）。
   - `sagittalPitch`：矢状面俯仰角增量（度，配合 `sagittalDropCells` 表达抬头、低头、弓背与前后摆腿透视缩短）。
   - `coronalFlap`：冠状面抬升/外展角增量（度，配合 `isCoronalFlapHinge` 表达肢体侧向挥击或腾跃外展）。

## 3. 三维高度 -> 二维图层高度解算规范（`src/mapper3to2/heightLayerSolver.ts`）

1. **静态绑定高度与四向深度分层（`solveBindHeightTo2DLayers`）**：
   - 提取每个骨骼段在站姿下的三维枢轴高度 `bindPivotYM`、末端高度 `bindTipYM` 与质心高度 `bindCentroidYM`，并对左右成对节点求双侧对称均值 `symmetricCentroidYM`。
   - **俯视背向层（`dorsalLayerOffset`）**：按父子拓扑自根部 `thorax_core` 递推解算：
     - 前躯头颈链（`neck_base -> skull`）随三维高程增量向上递增；
     - 尾椎链（`tail_seg1 -> tail_seg2 -> tail_tip`）根据真实三维高度差自适应判定：上卷高尾（`deltaYM > 0.045 * H`）向背侧上层递增，下垂尾向腹侧下层递减；
     - 地面驱动肢体链（`isLocomotionDrivePart === true`）严格向躯干下方单调递降（`child <= parent - 0.5`）。
   - **四朝向正交深度层（`directionalLayerOffsets: { dorsal, north, south, east, west }`）**：
     - 结合相机俯仰角 `cameraTiltDeg` 与侧向深度 `|X_rw|` 解算侧视遮挡：朝东（`East`）时右侧近景肢体位于躯干上层、左侧远景肢体压入躯干下层，朝西（`West`）严格镜像反转（`left.east === right.west` 且 `left.west === right.east`）。
   - **双引擎世界深度换算**：
     - 原版 `PawnRenderTree` 深度：`vanillaPawnWorldY = 8.414634 + Clamp(layer, -10, 100) * 0.0003658537`；
     - 五段实体世界高度带深度：`gcfStandingWorldY = bandCenterY + layer * 0.00025`。
2. **动态逐帧三维高度与五段高度带解算（`evaluateClipDynamicHeightLayers`）**：
   - 逐帧判定全局五段高度带：`DeadCorpse (8.2705)` < `DownedGround (8.3505)` < `StandingGround (8.4305)` < `LowSkimAirborne (10.4720)` < `HighAirborne (11.0280)`；死亡与倒地态强制门控 `airborneVisualLiftCellsZ = 0`、`layerDelta = 0`。
   - 逐帧计算各节点相对躯体的局部三维抬升量 `bodyRelativeDeltaM`，映射为动态二维图层偏移 `dynamicLayerOffset` 与 `unityWorldY`，完整写入 `layer_height_2d.json`。

## 4. 建筑与载具三维转多视图贴图规范（`src/multiview/` + `tools/blender_multiview_renderer.py`）

1. **建模冻结与纯 2D 角色解耦铁律**：
   - 建筑与载具硬表面三维工程定型后即锁定几何，**严禁**在三维工程中制作三维小人模型；环世界小人（`Pawn`）一律以独立 2D 贴图按 `1:1` 等比例参与座椅投影叠层。
2. **`1024×1024` RGBA 透明底原素材规范**：
   - 每个视图（`south.png`、`east.png`、`north.png`，以及左右非对称载具的 `west.png`）必须独立输出为 `1024×1024` 8-bit RGBA 透明底单图（四角 `Alpha === 0`），同一套多视图强制锁定唯一共享 `ortho_scale`（边距 `>= 42 px`）。
3. **镜面反射与墨线平涂规范**：
   - 斜面装甲左右对称件必须经 `Scale(-1, 1, 1) * M_ref` 并翻转负行列式面法向生成，严禁手工取反局部欧拉角；
   - 渲染强制使用 `Standard` 色彩变换、`film_transparent = True`、排除地面集合的双线宽 `ABSOLUTE` Freestyle 墨线（外轮廓 `4.2 px` / 内折缝 `1.12 px`）。
4. **敞开式座舱空间半空间遮挡分离（`classifyForegroundOccluderMeshes`）**：
   - 严禁单纯用 `45°` 视线内积排序前景（会导致后方高耸天线/舱盖误盖正面小人头部）；必须按相对座椅锚点的水平半空间切分 `south` / `east` / `west` / `north` 前景遮挡网格并独立渲染 `*_overlay.png`。

## 5. 硬性几何与图层门禁

- 骨骼动画管线执行 11 项全自动不变量审计（`strict_1to1_draw_size`、`parent_socket_topology`、`north_facing_chirality`、`ground_non_penetration`、`cyclic_loop_seam_closure`、`frame_step_continuity`、`parent_child_layer_separation`、`bilateral_layer_symmetry`、`locomotion_limb_descent`、`silhouette_underlay_floor`、`altitude_band_and_corpse_gating`）。
- 建筑与载具多视图管线执行 `1024×1024` 尺寸锁、四角 `Alpha === 0` 透明底校验、跨视角恒定 `pixelsPerMeter` 校验与 8-连通域微小离散噪点岛清零审计（`< 12 px` 噪点岛数量必须为 `0`）。

## 6. 目录结构契约

- `assets/`：9 个纯三维骨骼资产（`assets/skeletons/*.glb`）与 8 个纯骨骼动画资产（`assets/animations/*.glb`）及 `catalog.json`（严格保持零三维网格、零材质贴图）。
- `docs/`：建筑与载具多视图贴图制作方法论规范文档（`docs/BUILDING_VEHICLE_MULTIVIEW.md`）。
- `presets/`：生物力学参数、步态周期、外部作业预设与俯视二维骨骼映射模板。
- `schemas/`：骨骼映射与建筑/载具多视图渲染 JSON Schema（`job-spec.schema.json`、`rig2d-output.schema.json`、`multiview-spec.schema.json`）。
- `src/rig3d/`、`src/mapper3to2/`、`src/exporters/`、`src/audit/`：三维骨骼采样、高度分层映射、巨兽重定向、导出与自动审计器。
- `src/multiview/`：建筑与载具正交多视图相机解算、三维锚点像素投影与敞开座舱空间半空间前景遮挡分类器（`orthoMultiViewSolver.ts`）。
- `tools/`：离线 LBS 序列帧光栅化工具与 Blender 无头多视图贴图渲染器（`blender_multiview_renderer.py`）。
- `specs/`、`output/`、`tests/`：标准作业输入规格、运行产物输出目录与自动化回归单测。
