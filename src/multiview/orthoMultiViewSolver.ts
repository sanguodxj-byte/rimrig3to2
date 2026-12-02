export type RimWorldCardinalView = 'south' | 'east' | 'north' | 'west';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface MeshBounds3D {
  name: string;
  collection?: string;
  centroid: Vec3;
  bmin: Vec3;
  bmax: Vec3;
  isSeatOrBackrest?: boolean;
  isBackrest?: boolean;
}

export interface OrthoCameraTransform {
  name: string;
  view: RimWorldCardinalView | 'top90';
  location: Vec3;
  rotationEulerRad: Vec3;
  orthoScaleM: number;
  resolutionPx: number;
  pixelsPerMeter: number;
}

export interface MultiViewRigConfig {
  resolutionPx?: number;
  /** World-space bounds [bmin, bmax] of the full hard-surface building or vehicle (Blender Z-up, -Y forward). */
  modelBounds: { bmin: Vec3; bmax: Vec3 };
  /** Minimum transparent border margin (in pixels) guaranteed on all 4 sides of the 1024x1024 frame. */
  minMarginPx?: number;
  /** Optional explicit shared ortho_scale override (meters). */
  fixedOrthoScale45M?: number;
  fixedOrthoScale90M?: number;
  /** Optional camera target override for 45-deg multi-view. */
  target45?: Vec3;
  /** Camera stand-off distance along horizontal & vertical axes (d_horiz === d_vert => exact 45.0 deg). */
  cameraDistanceM?: number;
}

export interface CockpitOcclusionConfig {
  /** 3D seat cushion top-surface anchor in Blender Z-up space (-Y = South/Forward, +X = Left, -X = Right). */
  seatAnchor: Vec3;
  /** Inner cockpit clear X interval [minX, maxX] so side armor/weapons outside it can occlude wide 2D capes in South view. */
  cockpitInnerClearX: [number, number];
  /** Optional forward dash/coaming Y threshold in front of seat (default: seatAnchor.y - 0.18). */
  frontCoamingMaxY?: number;
  /** Lateral half-space margin for East (-X) and West (+X) views (default: 0.12m). */
  sideHalfSpaceMarginM?: number;
  /** Rear half-space margin for North (+Y) view (default: 0.10m). */
  rearHalfSpaceMarginM?: number;
  /** Minimum mesh top Z to participate in side/front cockpit occlusion (excludes lower roadwheels/tracks). */
  minOccluderTopZ?: number;
}

export interface ProjectedAnchor2D {
  view: RimWorldCardinalView | 'top90';
  /** Horizontal pixel in [0, resolutionPx], 0 = left, resolutionPx = right. */
  uPx: number;
  /** Bottom-up pixel row in [0, resolutionPx] matching Blender bpy.data.images buffer. */
  vBottomUpPx: number;
  /** Standard top-down PNG pixel row in [0, resolutionPx], 0 = top, resolutionPx = bottom. */
  vTopDownPx: number;
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function norm3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

interface CamBasis {
  right: Vec3;
  up: Vec3;
  back: Vec3; // +Z_cam points from target toward camera
}

function buildLookAtBasis(camLoc: Vec3, target: Vec3): CamBasis {
  const back = norm3(sub3(camLoc, target));
  const worldUp: Vec3 = { x: 0, y: 0, z: 1 };
  const right = norm3(cross3(worldUp, back));
  const up = norm3(cross3(back, right));
  return { right, up, back };
}

function basisToXYZRad(b: CamBasis): Vec3 {
  // Columns of R_cam_to_world are [right, up, back], matching Blender camera (-Z forward, +Y up, +X right)
  const r00 = b.right.x;
  const r10 = b.right.y;
  const r20 = b.right.z;
  const r11 = b.up.y;
  const r12 = b.back.y;
  const r21 = b.up.z;
  const r22 = b.back.z;
  const r01 = b.up.x;
  const r02 = b.back.x;

  const sy = Math.max(-1, Math.min(1, -r20));
  const ry = Math.asin(sy);
  let rx: number;
  let rz: number;
  if (Math.abs(r20) < 0.999999) {
    rx = Math.atan2(r21, r22);
    rz = Math.atan2(r10, r00);
  } else {
    rx = Math.atan2(-r12, r11);
    rz = 0;
  }
  // Keep unused r01/r02 referenced for clarity of full 3x3 orthonormal frame
  void r01;
  void r02;
  return { x: round4(rx), y: round4(ry), z: round4(rz) };
}

function aabbCorners(bmin: Vec3, bmax: Vec3): Vec3[] {
  const xs = [bmin.x, bmax.x];
  const ys = [bmin.y, bmax.y];
  const zs = [bmin.z, bmax.z];
  const out: Vec3[] = [];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        out.push({ x, y, z });
      }
    }
  }
  return out;
}

/**
 * Solves deterministic RimWorld 45-deg 4-directional (South/East/North/West) and 90-deg pure
 * top-down (North-up) orthographic cameras with a single locked ortho_scale per suite,
 * guaranteeing strict 1:1 equal aspect ratio (sx === sy) and >= minMarginPx border padding.
 */
export function solveOrthoMultiViewCameras(cfg: MultiViewRigConfig): {
  top90: OrthoCameraTransform;
  cardinal45: Record<RimWorldCardinalView, OrthoCameraTransform>;
} {
  const res = cfg.resolutionPx ?? 1024;
  const marginPx = cfg.minMarginPx ?? 42;
  const usableFrac = Math.max(0.2, (res - 2 * marginPx) / res);
  const d = cfg.cameraDistanceM ?? 7.5;

  const { bmin, bmax } = cfg.modelBounds;
  const corners = aabbCorners(bmin, bmax);

  const center90: Vec3 = {
    x: 0.5 * (bmin.x + bmax.x),
    y: 0.5 * (bmin.y + bmax.y),
    z: bmax.z + 6.0,
  };
  const span90 = Math.max(bmax.x - bmin.x, bmax.y - bmin.y);
  const orthoScale90 = round4(cfg.fixedOrthoScale90M ?? span90 / usableFrac);

  // Exact zenith top-down Euler(0, 0, pi): avoids track_quat gimbal lock, maps -Y_world -> +Y_cam (North UP)
  const top90: OrthoCameraTransform = {
    name: 'RW_Ortho90_TopCamera',
    view: 'top90',
    location: { x: round4(center90.x), y: round4(center90.y), z: round4(center90.z) },
    rotationEulerRad: { x: 0, y: 0, z: round4(Math.PI) },
    orthoScaleM: orthoScale90,
    resolutionPx: res,
    pixelsPerMeter: round4(res / orthoScale90),
  };

  const tgt45: Vec3 = cfg.target45 ?? {
    x: 0.5 * (bmin.x + bmax.x),
    y: 0.5 * (bmin.y + bmax.y),
    z: 0.5 * (bmin.z + bmax.z),
  };

  const rawLocs: Record<RimWorldCardinalView, Vec3> = {
    south: { x: tgt45.x, y: tgt45.y - d, z: tgt45.z + d },
    east: { x: tgt45.x - d, y: tgt45.y, z: tgt45.z + d },
    north: { x: tgt45.x, y: tgt45.y + d, z: tgt45.z + d },
    west: { x: tgt45.x + d, y: tgt45.y, z: tgt45.z + d },
  };

  let maxHalfExtent45 = 0.01;
  const bases = {} as Record<RimWorldCardinalView, CamBasis>;
  for (const v of ['south', 'east', 'north', 'west'] as const) {
    const basis = buildLookAtBasis(rawLocs[v], tgt45);
    bases[v] = basis;
    for (const pt of corners) {
      const rel = sub3(pt, rawLocs[v]);
      const cx = Math.abs(dot3(rel, basis.right));
      const cy = Math.abs(dot3(rel, basis.up));
      maxHalfExtent45 = Math.max(maxHalfExtent45, cx, cy);
    }
  }

  const sharedScale45 = round4(cfg.fixedOrthoScale45M ?? (2 * maxHalfExtent45) / usableFrac);

  const cardinal45 = {} as Record<RimWorldCardinalView, OrthoCameraTransform>;
  for (const v of ['south', 'east', 'north', 'west'] as const) {
    const cap = v.charAt(0).toUpperCase() + v.slice(1);
    cardinal45[v] = {
      name: `RW_Ortho45_${cap}Camera`,
      view: v,
      location: {
        x: round4(rawLocs[v].x),
        y: round4(rawLocs[v].y),
        z: round4(rawLocs[v].z),
      },
      rotationEulerRad: basisToXYZRad(bases[v]),
      orthoScaleM: sharedScale45,
      resolutionPx: res,
      pixelsPerMeter: round4(res / sharedScale45),
    };
  }

  return { top90, cardinal45 };
}

/**
 * Projects any 3D world anchor (e.g. SeatCushion top center, turret slewing pivot, muzzle tip)
 * into exact 1024x1024 pixel coordinates for a solved orthographic camera.
 */
export function projectWorldAnchorToOrthoPx(
  cam: OrthoCameraTransform,
  worldPt: Vec3,
): ProjectedAnchor2D {
  const rel = sub3(worldPt, cam.location);
  let camX: number;
  let camY: number;

  if (cam.view === 'top90') {
    // Euler(0, 0, pi) => right = (-1, 0, 0)? Wait: R_z(pi) maps +X_cam -> -X_world, +Y_cam -> -Y_world!
    // Wait: let's verify Blender Euler(0, 0, pi):
    // In Blender local camera, +X_cam is Right, +Y_cam is Up, -Z_cam is ViewDir.
    // Under R_z(pi): world_right = (-1, 0, 0), world_up = (0, -1, 0), world_back = (0, 0, +1).
    // Thus +X_world (vehicle Left) has camX < 0 (Image LEFT), and -Y_world (vehicle Forward) has camY > 0 (Image UP)!
    camX = -rel.x;
    camY = -rel.y;
  } else {
    const d = 1.0;
    const offsets: Record<RimWorldCardinalView, Vec3> = {
      south: { x: 0, y: +d, z: -d },
      east: { x: +d, y: 0, z: -d },
      north: { x: 0, y: -d, z: -d },
      west: { x: -d, y: 0, z: -d },
    };
    const pseudoTarget = {
      x: cam.location.x + offsets[cam.view].x,
      y: cam.location.y + offsets[cam.view].y,
      z: cam.location.z + offsets[cam.view].z,
    };
    const basis = buildLookAtBasis(cam.location, pseudoTarget);
    camX = dot3(rel, basis.right);
    camY = dot3(rel, basis.up);
  }

  const uPx = round4((camX / cam.orthoScaleM + 0.5) * cam.resolutionPx);
  const vBottomUpPx = round4((camY / cam.orthoScaleM + 0.5) * cam.resolutionPx);
  const vTopDownPx = round4((0.5 - camY / cam.orthoScaleM) * cam.resolutionPx);

  return {
    view: cam.view,
    uPx,
    vBottomUpPx,
    vTopDownPx,
  };
}

/**
 * Spatial Half-Space Foreground Occluder Classifier for Open-Cockpit Buildings & Vehicles.
 *
 * Prevents the classic 45-deg orthographic Z-elevation trap where tall rear components
 * (antennas, cupolas, rear roofs with y > seat.y) falsely sort in front of a seated 2D Pawn
 * if sorted naively by dot(pos, camToViewer).
 */
export function classifyForegroundOccluderMeshes(
  meshes: MeshBounds3D[],
  view: RimWorldCardinalView,
  cfg: CockpitOcclusionConfig,
): string[] {
  const seat = cfg.seatAnchor;
  const [minClearX, maxClearX] = cfg.cockpitInnerClearX;
  const frontCoamingMaxY = cfg.frontCoamingMaxY ?? seat.y - 0.18;
  const sideMargin = cfg.sideHalfSpaceMarginM ?? 0.12;
  const rearMargin = cfg.rearHalfSpaceMarginM ?? 0.10;
  const minTopZ = cfg.minOccluderTopZ ?? 0.85;

  const fgNames: string[] = [];
  for (const m of meshes) {
    if (m.isSeatOrBackrest) {
      if (view === 'north' && m.isBackrest) {
        fgNames.push(m.name);
      }
      continue;
    }

    const c = m.centroid;
    if (view === 'south') {
      const isSideCheekOutsideCockpit =
        c.z > seat.z + 0.01 && (c.x < minClearX || c.x > maxClearX) && c.y < seat.y + 0.27;
      const isFrontCoamingWall = c.y < frontCoamingMaxY && m.bmax.z > seat.z + 0.05;
      if (isSideCheekOutsideCockpit || isFrontCoamingWall) {
        fgNames.push(m.name);
      }
    } else if (view === 'east') {
      if (c.x < seat.x - sideMargin && m.bmax.z > minTopZ) {
        fgNames.push(m.name);
      }
    } else if (view === 'west') {
      if (c.x > seat.x + sideMargin && m.bmax.z > minTopZ) {
        fgNames.push(m.name);
      }
    } else {
      // north: viewer is behind the building/vehicle (+Y looking toward -Y)
      if (c.y > seat.y + rearMargin && m.bmax.z > seat.z - 0.05) {
        fgNames.push(m.name);
      }
    }
  }

  return fgNames;
}
