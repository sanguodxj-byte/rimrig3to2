# 建筑与载具三维转多视图贴图制作方法（Hard-Surface 3D → RimWorld 2D Multi-View）

本文档归纳总结 `rimrig3to2` 中面向环世界（RimWorld 1.7）**硬表面建筑、炮塔、外骨骼装甲与履带载具**的三维建模转正交多视图 2D 贴图标准化管线。全流程遵循纯无头（Headless）、JSON 规格驱动与确定性几何投影原则。

---

## 1. 核心原则与职责边界

1. **建模冻结与纯 2D 角色解耦**：
   - 硬表面建筑与载具在 Blender 中完成三维结构闭合后即**冻结几何建模**；
   - 环世界小人（`Pawn`）始终作为**独立 2D 多视图贴图**参与落座校准与遮挡叠层，**严禁**在载具或建筑三维工程中捏制三维角色模型。
2. **`1024×1024` RGBA 透明底原素材契约**：
   - 多视图原素材（`south.png`、`east.png`、`north.png`，以及左右非对称载具的 `west.png`）必须逐张独立输出为 **`1024×1024` 8-bit RGBA 透明背景单图（四角 `Alpha === 0`）**；
   - 严禁将带黑白底框或缩图拼板的检视图（QA Grid）充当原素材；`1024×1024` 透明底单图既可直接送入下游图生图画风细化管线，也可经 `1:1` 预乘均值下采样直接交付游戏引擎。
3. **全链路 `1:1` 等比例铁律（`sx === sy`）**：
   - 渲染像素宽高比强制锁定 `1:1`（`pixel_aspect_x = pixel_aspect_y = 1.0`）；
   - 同一套多视图（`south` / `east` / `north` / `west`）强制共享同一个 `ortho_scale`（米），确保每米对应的像素密度 `pixelsPerMeter = 1024 / ortho_scale` 在全部朝向上严格恒等；
   - 2D 小人试坐与贴图缩放仅允许严格的同向等比例缩放（`sx === sy`）配合整数像素平移，严禁任何单轴拉伸、边界框强钳或错切形变。

---

## 2. 三维硬表面组装与手性镜像规范（Blender Z-Up）

### 2.1 标准世界坐标系与集合分层

| 维度 / 集合 | 定义 | 环世界映射关系 |
|---|---|---|
| 原点与地面基准 | 履带底面 / 建筑地基严格贴合 `Z = 0.000m` | 杜绝悬空阴影与多视角地平线漂移 |
| 前向轴 | `-Y_world` 为载具车头 / 建筑正面朝向 | `45° South` 朝画面下方；`90° Top` 朝画面正北上方 |
| 左右手性 | `+X_world` 为车体左侧；`-X_world` 为车体右侧 | 非对称武装（如右侧主炮、左侧附加盾牌）必须显式区分 `east` 与 `west` |
| `01`–`03` 集合 | 底盘履带、悬挂车体、敞开式座舱与座椅 | 对应旋转分件中的 `Hull` 层 |
| `04_Upper_Turret_Weapons` | 炮塔主体、舱盖、观瞄与主副武器 | 可按前缀进一步拆分为 `Turret`（炮塔座圈旋转）与 `MainGun`（耳轴俯仰/后坐） |
| `98_Floor_NoOutline` | 棚拍地面 `StudioFloor`（仅透视检视启用） | 正交贴图渲染时自动隐藏并从 Freestyle 轮廓集中排除 |

### 2.2 镜面对称矩阵反射定理（防局部轴上下翻转）

对斜面装甲楔块（如中空复合楔形装甲、斜置翼子板）生成左右对称件时，**严禁**通过手动将局部欧拉角取反构造对称矩阵（会导致局部法向与上下斜角颠倒）。必须使用以世界 `X=0` 为对称面的反射矩阵左乘参考侧变换矩阵：

$$
M_{\text{mirror}} = \operatorname{Scale}(-1, 1, 1) \cdot M_{\text{ref}}
$$

由于 $\det(M_{\text{mirror}}) < 0$，应用矩阵后必须同步翻转网格面法向（`bmesh.ops.reverse_faces`），从而获得几何与法向 100% 严丝合缝的镜像部件。

### 2.3 看不见面域的物理结构闭合

单张原画通常仅展示左前 `3/4` 视角。在进入多视图拍摄前，必须补全背面与底面真实承力结构：
- **炮塔后部**：尾舱（Bustle）、防爆泄压板、储物尾篮、底部圆形座圈（Slewing Ring）与横贯式炮耳轴（Trunnion）；
- **敞开式战斗室**：前向 U 型装甲围板（Coaming）、火炮后坐防盾隔板、座椅底座承力梁与车底装甲底盘；
- 经几何体检确保 `0` 空网格、`0` 悬空孤立零件，使 `east`、`north`、`west` 与 `90°` 顶视图在物理结构上完全自洽。

---

## 3. 环世界双制式正交相机数学模型

相关纯函数实现位于 [`src/multiview/orthoMultiViewSolver.ts`](../src/multiview/orthoMultiViewSolver.ts)，无头渲染器位于 [`tools/blender_multiview_renderer.py`](../tools/blender_multiview_renderer.py)。

```mermaid
flowchart LR
  A["冻结硬表面 .blend 工程"] --> B["多视图规格 JSON<br/>(specs/*.json)"]
  B --> C["solveOrthoMultiViewCameras<br/>锁定共享 ortho_scale 与 >=42px 边距"]
  C --> D["45° 多视图原素材 (1024x1024 RGBA)<br/>south / east / north (+ west)"]
  C --> E["空间半空间前景分离<br/>south/east/north_overlay.png"]
  C --> F["90° 纯俯视旋转分件<br/>Hull / Turret / MainGun"]
  D --> G["下游 2D 图生图画风细化<br/>或直接等比落盘"]
  D & E --> H["2D 小人贴图等比落座校准<br/>tryon_2dpawn_*.png (1024x1024 RGBA)"]
```

### 3.1 制式一：`Graphic_Multi` 45° 正交多视图（建筑与四向载具标准）

给定包围盒中心锚点 $T = (x_t, y_t, z_t)$ 与水平/垂直等距偏移 $d_h = d_v = d$（精确形成 $\arctan(d_v / d_h) = 45.0^\circ$ 正交俯角）：

- **`south`**：$C_S = (x_t,\; y_t - d,\; z_t + d)$，车头朝画面下方；
- **`east`**：$C_E = (x_t - d,\; y_t,\; z_t + d)$，车头朝画面右方（右侧近景、左侧远景）；
- **`north`**：$C_N = (x_t,\; y_t + d,\; z_t + d)$，车头朝画面上方（背向尾舱朝向镜头）；
- **`west`**：$C_W = (x_t + d,\; y_t,\; z_t + d)$，车头朝画面左方（左侧近景、右侧远景；左右对称建筑可省略，非对称载具必出）。

遍历模型包围盒 8 个顶点在四台相机平面上的最大半幅投影 $E_{\max}$，按安全边距 $m \ge 42\text{ px}$ 锁定共享视场宽度：

$$
S_{45} = \frac{2 \cdot E_{\max}}{1 - 2m / 1024}
$$

### 3.2 制式二：`90°` 纯正交俯视模块化分件（旋转炮塔与独立火炮后坐）

- 天顶俯视相机若调用 `to_track_quat("-Z", "Y")` 易触发万向节退化，固定采用欧拉角 **`rotation_euler = (0, 0, π)`**：
  - 将世界前向 `-Y_world` 精确映射为图像正上方（`+Y_img` / `North`）；
  - 将车体左侧 `+X_world` 映射为图像左方，右侧 `-X_world` 映射为图像右方。
- **双模式导出**：
  1. **同画布对齐层**（`top90_hull.png` / `top90_turret.png` / `top90_maingun.png`）：共享相机中心与 `ortho_scale`，直接叠合即还原整车；
  2. **枢轴居中旋转层**（`pivots90`）：将相机 `(X, Y)` 直接平移至三维炮塔座圈圆心 $(x_{\text{slew}}, y_{\text{slew}})$ 或火炮耳轴中心，使导出贴图几何中心 `(512, 512)` 与物理旋转轴零误差重合。

---

## 4. 平涂色彩管理、防眩光布光与双线宽墨线

1. **色彩空间校准**：强制设置 `view_transform = "Standard"`、`look = "None"`，避免 `Filmic` / `AgX` 将高明度白色装甲压缩成灰阶；
2. **背景与地面解耦**：`film_transparent = True` 直接输出干净透明通道；世界环境使用 `LightPath -> Is Camera Ray` 节点隔离环境照明与背景可见性，视口与贴图渲染全程隐藏 `StudioFloor`；
3. **双线宽 `ABSOLUTE` Freestyle 墨线**（`1024×1024` 分辨率基准）：
   - **外轮廓粗墨线（`RW_OuterContour`）**：仅勾选 `select_external_contour = True`，色值 `#090A0B`，线宽 `4.2 px`，圆头端帽（`ROUND`），复刻环世界机械族/载具厚重外描边；
   - **内部结构细墨线（`RW_InnerSeams`）**：勾选 `silhouette + border + crease(144°) + material_boundary`，色值 `#242528`，线宽 `1.12 px`，清晰勾勒装甲分块与舱盖折缝。

---

## 5. 敞开式座舱 2D 小人落座与空间半空间遮挡分离

当建筑（如有人操控防空炮、操作台）或敞开式载具需要在座椅锚点 $P_{\text{seat}} = (x_s, y_s, z_s)$ 处挂载 2D 小人贴图时，采用 **`底图 (Full/Underlay) + 2D 小人贴图 + 前景遮挡层 (ForegroundOverlay)`** 三明治叠层架构。

### 5.1 为什么不能直接按 `45°` 视线深度筛选前景网格？

在 $45^\circ$ 正交相机下，视线方向向量为 $\vec{v}_{\text{south}} = (0, -\tfrac{\sqrt{2}}{2}, +\tfrac{\sqrt{2}}{2})$。若单纯按 $(c - P_{\text{seat}}) \cdot \vec{v} > 0$ 判定前景，位于座椅**后方**（$y > y_s$）但高程较高（$z \gg z_s$）的部件（如后置天线、车长周视镜、高耸尾舱顶板）会因 $+z$ 分量过大被误判为前景，导致后方零件错误绘制在正面小人头发之上。

### 5.2 空间半空间前景分类准则（`classifyForegroundOccluderMeshes`）

排除坐垫本体（`Seat*`）后，按水平半空间精确切分各朝向 `ForegroundOverlay`：

- **`south`（正面敞开舱口）**：仅纳入座舱横向净空 $[x_{\min}, x_{\max}]$ 两侧之外的侧翼装甲/火炮（$c_x < x_{\min}$ 或 $c_x > x_{\max}$ 且 $c_z > z_s$）或前挡风围板（$c_y < y_{\text{front}}$），**严禁**纳入座椅后方（$c_y > y_s$）的顶盖与天线；
- **`east`（镜头在 `-X` 右侧）**：纳入 $c_x < x_s - \Delta x$ 且顶高 $z_{\max} > z_{\text{deck}}$ 的右侧火炮、右侧楔形装甲与右侧护板；
- **`west`（镜头在 `+X` 左侧）**：纳入 $c_x > x_s + \Delta x$ 且顶高 $z_{\max} > z_{\text{deck}}$ 的左侧装甲盾牌、烟幕弹发射器与左侧护板；
- **`north`（镜头在 `+Y` 背面）**：纳入 $c_y > y_s + \Delta y$ 且 $z_{\max} > z_s - 0.05$ 的后靠背（`OperatorBackrest*`）、炮塔尾舱、顶盖与天线。

### 5.3 座椅像素投影与等比叠层公式

给定正交相机变换矩阵 $M_{\text{cam}}$ 与视场宽度 $S$，座椅落座点对应的 `1024×1024` 像素坐标（Blender 自下而上行序）为：

$$
p_{\text{cam}} = M_{\text{cam}}^{-1} P_{\text{seat}}, \quad u_{\text{px}} = \left(\frac{p_{\text{cam}, x}}{S} + 0.5\right) \times 1024, \quad v_{\text{px}} = \left(\frac{p_{\text{cam}, y}}{S} + 0.5\right) \times 1024
$$

将 2D 小人三视图贴图按单一标量缩放因子 $k$（`sx === sy === k`）预乘双线性缩放后，将其非透明像素底边对齐至 $(u_{\text{px}}, v_{\text{px}})$，再按 Porter-Duff `AlphaOver` 顺序合成：

$$
I_{\text{tryon}} = \operatorname{AlphaOver}\Big(\operatorname{AlphaOver}(I_{\text{raw}},\, I_{\text{pawn2d}}),\, I_{\text{overlay}}\Big)
$$

---

## 6. 标准无头调用方式与自动门禁

```powershell
# 在 Blender 无头模式下按 JSON 规格一键导出全部 1024x1024 RGBA 原素材与遮挡层
D:/123/blender/blender.exe -b --python tools/blender_multiview_renderer.py -- specs/vehicle_turret_multiview_1024.json
```

每次运行自动生成 `multiview_manifest.json` 并执行以下硬性校验：
1. **尺寸与透明底门禁**：全部单图严格满足 `1024 × 1024` 且四角像素 `Alpha === 0`；
2. **8-连通域碎渣门禁**：统计 `Alpha > 0.04` 的连通分量，要求离散微小噪点岛（`< 12 px`）数量为 `0`；
3. **跨视角比例一致性**：`pixelsPerMeter` 在全部多视图间严格一致，无任何非等比形变。
