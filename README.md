# rimrig3to2

面向《环世界》（RimWorld 1.7）的无头确定性 **3D → 2D 正交投影、多视图贴图制作与俯视二维骨骼解算工具库**。

本项目将三维空间中的几何结构、旋转枢轴、高程遮挡与骨骼运动确定性地映射为符合环世界正交俯视规范的二维贴图原素材、前景遮挡分层与二维骨骼动画定义，包含两大核心子系统：

1. **建筑与载具多视图贴图制作管线（Hard-Surface Building & Vehicle 3D → 2D Multi-View）**：从冻结的 Blender 硬表面三维工程出发，按结构化 JSON 规格自动导出 **`1024×1024` RGBA 透明背景多视图原素材**（`south` / `east` / `north` 及左右非对称载具 `west`）、`90°` 纯正交俯视模块化旋转分件（车体 / 炮塔 / 主炮），以及面向 **2D 小人贴图落座**的空间半空间前景遮挡层（`ForegroundOverlay`）。
2. **生物与巨兽三维骨骼转二维骨骼动画管线（Skeletal Rig 3D → 2D）**：从无网格三维骨骼与步态轨道出发，自动解算环世界正北绑定二维骨骼树、三维高度至四向二维图层高度栈、LBS 二维蒙皮胶囊体、`GiantRigDef` / `GiantAnimDef` XML 以及外部巨兽骨架高幅度无折叠动作重定向。

---

## 目录

- [整体架构](#整体架构)
- [一、建筑与载具多视图贴图制作方法](#一建筑与载具多视图贴图制作方法)
  - [1. 核心铁律与资产规范](#1-核心铁律与资产规范)
  - [2. 三维硬表面组装与镜像变换准则](#2-三维硬表面组装与镜像变换准则)
  - [3. 双制式正交相机矩阵（45° 多视图 + 90° 旋转分件）](#3-双制式正交相机矩阵45-多视图--90-旋转分件)
  - [4. 平涂色彩校准与双线宽 Freestyle 墨线](#4-平涂色彩校准与双线宽-freestyle-墨线)
  - [5. 敞开式座舱 2D 小人落座与空间半空间遮挡分离](#5-敞开式座舱-2d-小人落座与空间半空间遮挡分离)
  - [6. 无头命令与 API 调用示例](#6-无头命令与-api-调用示例)
- [二、生物与巨兽三维骨骼转二维骨骼动画管线](#二生物与巨兽三维骨骼转二维骨骼动画管线)
- [三、质量门禁与自动化测试](#三质量门禁与自动化测试)
- [四、仓库目录结构](#四仓库目录结构)

---

## 整体架构

```mermaid
flowchart TB
  subgraph HardSurface["子系统一：建筑与载具三维转多视图贴图管线"]
    B1["冻结硬表面 .blend 工程<br/>(Z=0 触地 / -Y 前向 / 语义集合分层)"] --> B2["多视图规格 JSON<br/>(specs/vehicle_turret_multiview_1024.json)"]
    B2 --> B3["orthoMultiViewSolver.ts & blender_multiview_renderer.py"]
    B3 --> B4["45° 独立 1024x1024 RGBA 透明底原素材<br/>south.png / east.png / north.png (+ west.png)"]
    B3 --> B5["敞开座舱空间半空间前景遮挡层<br/>*_overlay.png + 2D 小人等比落座校准"]
    B3 --> B6["90° 纯俯视模块化旋转分件<br/>Hull / Turret / MainGun (座圈枢轴对齐)"]
  end

  subgraph Skeletal["子系统二：生物与巨兽三维骨骼转二维动画管线"]
    S1["纯三维骨骼/动画 GLB 或生物力学步态器"] --> S2["三维高度 -> 二维四向图层解算<br/>(heightLayerSolver.ts)"]
    S2 --> S3["俯视二维骨骼投影与姿态分解<br/>(topDownProjector / pose3dTo2dSolver)"]
    S3 --> S4["GiantRigDef / GiantAnimDef XML<br/>+ 离线 LBS 蒙皮序列帧质检"]
  end
```

---

## 一、建筑与载具多视图贴图制作方法

详细数学推导与工程细则见专篇文档：[`docs/BUILDING_VEHICLE_MULTIVIEW.md`](./docs/BUILDING_VEHICLE_MULTIVIEW.md)。

### 1. 核心铁律与资产规范

| 规范项 | 硬性要求 | 说明 |
|---|---|---|
| **建模与 2D 小人解耦** | 载具/建筑建模完成后即锁定冻结；小人（`Pawn`）固定为 **2D 贴图** | 严禁在三维场景中捏制三维小人充当乘员；乘员统一在二维层按座椅锚点投影叠合 |
| **原素材规格** | 每视角独立 **`1024×1024` 8-bit RGBA 透明背景 PNG** | 四角像素 `Alpha === 0`；可直接作为原素材输入下游 2D 画风细化管线或等比缩放进游戏 |
| **对称 vs 非对称视图** | 对称建筑导出标准三视图（`south` / `east` / `north`）；左右非对称载具额外导出 `west` | 当左翼盾牌/标识与右翼主炮不对称时，禁止简单水平翻转 `east` 充当 `west` |
| **全链路 `1:1` 等比例** | 严格满足 `sx === sy`（共享唯一 `ortho_scale`） | 严禁非等比拉伸、单轴边界框强钳或错切变形；跨视角 `pixelsPerMeter` 严格恒等 |

### 2. 三维硬表面组装与镜像变换准则

1. **标准右手系定标（Blender Z-Up）**：
   - 履带底面或建筑地基底板严格落于 `Z = 0.000m`；
   - 正面/车头朝向 `-Y_world`，车体左侧为 `+X_world`，车体右侧为 `-X_world`；
   - 按功能拆分为清晰集合：`01_Chassis_Tracks`、`02_Hull_Suspension`、`03_Cockpit_Seat`、`04_Upper_Turret_Weapons`、`98_Floor_NoOutline`、`99_Studio_Camera_Lights`。
2. **斜面装甲镜像反射定律**：
   - 对中空楔形附加装甲、斜置翼子板等带复合倾角的左右成对部件，必须通过平面反射矩阵 `Scale(-1, 1, 1) * M_ref` 左乘参考侧矩阵并在 $\det(M) < 0$ 时翻转面法向，杜绝手工取反欧拉角造成的部件上下颠倒。
3. **全视角物理闭合**：
   - 单角度概念图未展示的背面、尾舱、储物篮、圆形炮塔座圈（Slewing Ring）、横贯炮耳轴（Trunnion）与底盘护板必须在三维阶段补齐为闭合实体，确保 `0` 空网格、`0` 悬空零件。

### 3. 双制式正交相机矩阵（45° 多视图 + 90° 旋转分件）

- **制式 A：`45°` 正交多视图（`Graphic_Multi` 建筑与载具）**
  - 围绕目标中心 $T = (x_t, y_t, z_t)$ 取水平距离与垂直高度相等 $d_h = d_v = d$（精确 $45.0^\circ$ 正交俯仰角）：
    - `south`：$(x_t,\; y_t - d,\; z_t + d)$
    - `east`：$(x_t - d,\; y_t,\; z_t + d)$
    - `north`：$(x_t,\; y_t + d,\; z_t + d)$
    - `west`：$(x_t + d,\; y_t,\; z_t + d)$
  - 扫描全模型包围盒顶点在四向相机平面上的最大投影跨度，自动预留四周 $\ge 42\text{ px}$ 透明安全边距，锁定全局唯一 `ortho_scale`。
- **制式 B：`90°` 纯正交俯视旋转分件（独立旋转炮塔与火炮后坐）**
  - 天顶相机固定采用 `rotation_euler = (0, 0, π)`（规避天顶方向 `track_quat` 万向节退化），使车头 `-Y_world` 严格指向画面正北上方（`North`）；
  - 支持导出共享画布层（`top90_hull` / `top90_turret` / `top90_maingun`）以及将相机 `(X, Y)` 对准炮塔座圈圆心的枢轴居中贴图（图像中心 `(512, 512)` 即物理旋转中心）。

### 4. 平涂色彩校准与双线宽 Freestyle 墨线

- **色彩变换**：固定 `view_transform = "Standard"`、`look = "None"`，防止高明度白色/浅沙色装甲被色调映射压灰；
- **防眩光隔离**：`StudioFloor` 归入 `98_Floor_NoOutline` 并在正交渲染与实时视口中隐藏，世界背景通过 `LightPath -> Is Camera Ray` 节点隔离照明与透明背景；
- **双线宽墨线（`1024×1024` 绝对像素模式）**：
  - `RW_OuterContour`：仅外轮廓（`External Contour`），`#090A0B`，线宽 `4.2 px`；
  - `RW_InnerSeams`：剪影 + 边界 + `144°` 折痕 + 材质分界，`#242528`，线宽 `1.12 px`。

### 5. 敞开式座舱 2D 小人落座与空间半空间遮挡分离

对于带敞开式座椅的载具或有人操控炮台，通过 **`原素材底图 + 2D 小人贴图 + ForegroundOverlay 前景遮挡层`** 实现真实的舱内包裹关系：

1. **规避 `45°` 仰角伪前景陷阱**：不能直接用 `dot(pos - seat, camToViewer)` 筛选前景（否则座椅后方高处的天线、周视镜与尾舱顶盖会因 $+Z$ 分量过大而错误盖住正面小人头部）。
2. **水平半空间精确分类（`classifyForegroundOccluderMeshes`）**：
   - `south`：仅提取座舱横向净空 $[x_{\min}, x_{\max}]$ 外侧的侧翼装甲/火炮或前围板，严格排除座椅后方顶盖与天线；
   - `east` / `west`：严格按 $c_x < x_s - \Delta x$（右侧近景）与 $c_x > x_s + \Delta x$（左侧近景）提取近机侧火炮与楔形装甲；
   - `north`：提取 $c_y > y_s + \Delta y$ 的靠背、炮塔尾舱、顶盖与天线，自然遮挡乘员背部。
3. **座椅锚点像素反求与 `1:1` 叠层**：由正交相机逆矩阵将三维坐垫顶面锚点投射至 `(uPx, vBottomUpPx)`，将 2D 小人三视图贴图按单一等比系数 `sx === sy` 缩放后整数像素平移落座，输出独立 `1024×1024` RGBA 透明底核验单图。

### 6. 无头命令与 API 调用示例

**Blender 无头一键渲染 `1024×1024` RGBA 原素材与遮挡层：**

```powershell
D:/123/blender/blender.exe -b --python tools/blender_multiview_renderer.py -- specs/vehicle_turret_multiview_1024.json
```

**TypeScript 相机矩阵、锚点投影与前景分类调用：**

```ts
import {
  solveOrthoMultiViewCameras,
  projectWorldAnchorToOrthoPx,
  classifyForegroundOccluderMeshes,
} from './src/index.js';

const cams = solveOrthoMultiViewCameras({
  resolutionPx: 1024,
  modelBounds: {
    bmin: { x: -0.92, y: -2.45, z: 0.0 },
    bmax: { x: 0.92, y: 1.13, z: 2.38 },
  },
  target45: { x: 0, y: -0.45, z: 1.25 },
  fixedOrthoScale45M: 4.56,
});

const seatSouthPx = projectWorldAnchorToOrthoPx(cams.cardinal45.south, {
  x: 0.025,
  y: -0.02,
  z: 1.008,
});
```

---

## 二、生物与巨兽三维骨骼转二维骨骼动画管线

面向四足兽、巨型生物与机甲骨骼的 3D → 2D 俯视动画映射引擎：

```powershell
# 运行标准狼骨架 3D -> 2D 转换与四向高度分层解算
npx tsx src/index.ts specs/wolf_quadruped_3to2.json
```

核心能力：
- **异构三维骨骼语义识别与四元数清洗**（`src/rig3d/`）：支持无网格纯骨骼 `.glb` 轨道采样与生物力学参数化步态生成；
- **三维高程至四向二维图层高度解算**（`src/mapper3to2/heightLayerSolver.ts`）：自动区分上卷尾与下垂尾、解算 `East` / `West` 近远景肢体图层镜像反转，并映射原版 `PawnRenderTree` 与 GCF 五段世界高度带（`DeadCorpse` 至 `HighAirborne`）；
- **外部 `GiantRigDef` 高幅度无折叠重定向**（`src/mapper3to2/externalRigRetargeter.ts`）：耦合外部二维巨兽部件 XML 并离线渲染 LBS 蒙皮序列帧 GIF 与质检拼板。

---

## 三、质量门禁与自动化测试

```powershell
npm install
npm run typecheck
npm test
```

内置自动化门禁涵盖：
- **多视图贴图门禁**：`1024×1024` 分辨率锁、四角 `Alpha === 0` 透明底校验、四向恒定 `pixelsPerMeter` 比例锁、`East`/`West` 对称像素投影守恒、敞开座舱半空间遮挡无伪前景验证、8-连通域离散噪点岛（`< 12 px`）清零校验；
- **二维骨骼与图层门禁**：11 项硬性几何与运动学不变量审计（`1:1 drawSize`、正北手性、地面零穿模、循环首尾闭合误差 `<= 1e-4`、父子图层最小间距 `>= 0.5`、死亡/倒地态腾空归零等）。

---

## 四、仓库目录结构

```text
rimrig3to2/
├── assets/
│   ├── animations/                  # 8 个纯三维骨骼动画轨道 GLB
│   ├── skeletons/                   # 9 个纯三维生物骨骼层级 GLB
│   └── catalog.json                 # 骨骼与动作资产目录索引
├── docs/
│   └── BUILDING_VEHICLE_MULTIVIEW.md # 建筑与载具三维转多视图贴图完整制作规范
├── presets/
│   ├── jobs/                        # 外部巨兽骨架重定向标准作业预设
│   ├── mapping_profiles/            # 俯视二维骨骼拓扑与胶囊体映射模板
│   ├── gait_cycles.json             # 步态相位周期定义
│   └── species_biomechanics.json    # 物种生物力学参数表
├── schemas/
│   ├── job-spec.schema.json         # 三维骨骼转二维作业输入 Schema
│   ├── multiview-spec.schema.json   # 建筑与载具多视图 1024x1024 贴图规格 Schema
│   └── rig2d-output.schema.json     # 俯视二维骨骼输出包 Schema
├── specs/
│   ├── vehicle_turret_multiview_1024.json # 履带炮塔载具多视图与座舱遮挡示例规格
│   └── wolf_quadruped_3to2.json     # 四足生物骨骼映射示例规格
├── src/
│   ├── audit/                       # 11 项骨骼与图层不变量自动审计器
│   ├── exporters/                   # XML、结构化 JSON 与分层预览 SVG 导出器
│   ├── mapper3to2/                  # 俯视投影、三维高度分层、姿态分解与重定向器
│   ├── multiview/                   # 建筑/载具正交多视图相机、锚点投影与半空间遮挡解算器
│   ├── rig3d/                       # 无头 GLB 采样、语义骨骼识别与生物力学解算器
│   ├── types/                       # TypeScript 类型定义
│   └── index.ts                     # 统一模块与 CLI 入口
├── tests/
│   └── rig3to2.test.ts              # 全量单元测试（骨骼映射 + 建筑载具多视图解算）
├── tools/
│   ├── blender_multiview_renderer.py # Blender 无头规格驱动 1024x1024 RGBA 多视图渲染器
│   └── render_lbs_gif.py            # 离线二维 LBS 蒙皮序列帧光栅化与连通域质检工具
├── AGENTS.md                        # 项目工程契约与硬性边界规范
├── package.json
├── tsconfig.json
└── README.md
```
