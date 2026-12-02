import { MIN_PARENT_CHILD_LAYER_SEPARATION } from '../mapper3to2/heightLayerSolver.js';
import type { Solved3DRigSequence } from '../types/rig3d.js';
import type {
  AnimDef2D,
  AuditCheck,
  AuditReport,
  HeightLayerReport2D,
  Rig2DDefinition,
} from '../types/rig2d.js';

/**
 * Verifies geometric, kinematic, and 3D-height-to-2D-layer invariants across the bundle:
 * 1. Strict 1:1 square drawSize (sx === sy)
 * 2. Valid parent-child node hierarchy & finite socket pixels
 * 3. North-facing Left (-X) vs Right (+X) chirality
 * 4. Ground contact non-penetration (minJointY >= -1e-3)
 * 5. Cyclic loop seam closure (angle, pitch, offset, dynamicLayerOffset)
 * 6. Bounded inter-keyframe angle step
 * 7. Parent-child 2D layer separation >= 0.5 across Dorsal, East, and West
 * 8. Bilateral 2D layer symmetry (|L.dorsal - R.dorsal| <= 1e-4, |L.east - R.west| <= 1e-4, symmetric meshes)
 * 9. Grounded locomotion limb descent (child.dorsal <= parent.dorsal - 0.5)
 * 10. Global silhouette underlay floor (silhouetteLayerOffset <= minRenderedLayer - 0.49)
 * 11. 5-Band entity altitude & Dead/Downed zero-airborne-lift gate
 */
export function auditRig2DBundle(
  seq3d: Solved3DRigSequence,
  rig2d: Rig2DDefinition,
  anims2d: AnimDef2D[],
  heightReport: HeightLayerReport2D,
): AuditReport {
  const checks: AuditCheck[] = [];
  const nodeById = new Map(rig2d.nodes.map((n) => [n.nodeId, n]));

  // 1. Strict 1:1 aspect ratio
  const nonSquare = rig2d.nodes.filter(
    (n) => Math.abs(n.drawSize[0] - n.drawSize[1]) > 1e-9 || n.drawSize[0] <= 0,
  );
  checks.push({
    name: 'strict_1to1_draw_size',
    passed: nonSquare.length === 0,
    detail:
      nonSquare.length === 0
        ? `All ${rig2d.nodes.length} nodes satisfy drawSize sx === sy`
        : `Non-1:1 nodes: ${nonSquare.map((n) => n.nodeId).join(', ')}`,
  });

  // 2. Parent-child hierarchy & socket finiteness
  const invalidParents = rig2d.nodes.filter(
    (n) =>
      (n.parentId !== null && !nodeById.has(n.parentId)) ||
      (n.parentId !== null &&
        (!n.parentSocketPixel ||
          !Number.isFinite(n.parentSocketPixel[0]) ||
          !Number.isFinite(n.parentSocketPixel[1]))),
  );
  checks.push({
    name: 'parent_socket_topology',
    passed: invalidParents.length === 0,
    detail:
      invalidParents.length === 0
        ? 'All child nodes reference valid parentIds and finite parentSocketPixels'
        : `Invalid parent refs: ${invalidParents.map((n) => n.nodeId).join(', ')}`,
  });

  // 3. North-facing Left (-X) vs Right (+X) chirality
  const foreL = nodeById.get('fore_upper_left');
  const foreR = nodeById.get('fore_upper_right');
  const chiralityOk = Boolean(
    foreL && foreR && foreL.worldBindPivotXZ[0] < 0 && foreR.worldBindPivotXZ[0] > 0,
  );
  checks.push({
    name: 'north_facing_chirality',
    passed: chiralityOk,
    detail:
      foreL && foreR
        ? `fore_upper_left.x=${foreL.worldBindPivotXZ[0]}, fore_upper_right.x=${foreR.worldBindPivotXZ[0]}`
        : 'Missing fore_upper_left/right nodes',
  });

  // 4. Ground plane contact non-penetration
  let minGroundedY = seq3d.groundedMinY;
  for (const c of seq3d.clips) {
    for (const f of c.frames) {
      if (f.minJointY < minGroundedY) minGroundedY = f.minJointY;
    }
  }
  checks.push({
    name: 'ground_non_penetration',
    passed: minGroundedY >= -1e-3,
    detail: `Minimum sampled 3D joint Y = ${minGroundedY.toFixed(6)}m`,
  });

  // 5 & 6. Loop seam closure & frame step smoothness
  let maxLoopSeamError = 0;
  let maxFrameAngleStepDeg = 0;
  for (const anim of anims2d) {
    for (const tr of anim.tracks) {
      const kfs = tr.keyframes;
      for (let i = 1; i < kfs.length; i++) {
        const step = Math.abs(kfs[i].angle - kfs[i - 1].angle);
        if (step > maxFrameAngleStepDeg) maxFrameAngleStepDeg = step;
      }
      if (anim.loop && kfs.length >= 2) {
        const first = kfs[0];
        const last = kfs[kfs.length - 1];
        const angleErr = Math.abs(first.angle - last.angle);
        const pitchErr = Math.abs((first.sagittalPitch ?? 0) - (last.sagittalPitch ?? 0));
        const flapErr = Math.abs((first.coronalFlap ?? 0) - (last.coronalFlap ?? 0));
        const layerErr = Math.abs(first.dynamicLayerOffset - last.dynamicLayerOffset);
        const offErr =
          first.offset && last.offset
            ? Math.hypot(first.offset[0] - last.offset[0], first.offset[1] - last.offset[1])
            : 0;
        maxLoopSeamError = Math.max(maxLoopSeamError, angleErr, pitchErr, flapErr, layerErr, offErr);
      }
    }
  }

  checks.push({
    name: 'cyclic_loop_seam_closure',
    passed: maxLoopSeamError <= 1e-4,
    detail: `Max loop seam discrepancy = ${maxLoopSeamError.toExponential(3)}`,
  });

  checks.push({
    name: 'frame_step_continuity',
    passed: maxFrameAngleStepDeg < 90,
    detail: `Max inter-keyframe local angle step = ${maxFrameAngleStepDeg.toFixed(3)} deg`,
  });

  // 7. Physical Layer Rule 1: Parent-child separation >= 0.5 across Dorsal, East, and West
  let minParentChildLayerGap = Infinity;
  const layerGapViolations: string[] = [];
  for (const n of rig2d.nodes) {
    if (!n.parentId) continue;
    const p = nodeById.get(n.parentId);
    if (!p) continue;
    const dGap = Math.abs(n.layerOffset - p.layerOffset);
    const eGap = Math.abs(
      n.heightLayer.directionalLayerOffsets.east -
        p.heightLayer.directionalLayerOffsets.east,
    );
    const wGap = Math.abs(
      n.heightLayer.directionalLayerOffsets.west -
        p.heightLayer.directionalLayerOffsets.west,
    );
    const minGap = Math.min(dGap, eGap, wGap);
    if (minGap < minParentChildLayerGap) minParentChildLayerGap = minGap;
    if (minGap < MIN_PARENT_CHILD_LAYER_SEPARATION - 1e-6) {
      layerGapViolations.push(`${p.nodeId}->${n.nodeId}(gap=${minGap.toFixed(3)})`);
    }
  }
  checks.push({
    name: 'parent_child_layer_separation',
    passed: layerGapViolations.length === 0,
    detail:
      layerGapViolations.length === 0
        ? `Min parent-child layer gap across Dorsal/East/West = ${minParentChildLayerGap.toFixed(3)} (>= 0.5)`
        : `Violations: ${layerGapViolations.join(', ')}`,
  });

  // 8. Physical Layer Rule 2: Bilateral Dorsal symmetry & East<->West side-sector mirror symmetry
  let maxBilateralLayerAsymmetry = 0;
  const symViolations: string[] = [];
  for (const n of rig2d.nodes) {
    if (!n.nodeId.endsWith('_left')) continue;
    const rightId = n.nodeId.slice(0, -5) + '_right';
    const r = nodeById.get(rightId);
    if (!r) continue;
    const dorsalDiff = Math.abs(n.layerOffset - r.layerOffset);
    const ewMirrorDiff = Math.abs(
      n.heightLayer.directionalLayerOffsets.east -
        r.heightLayer.directionalLayerOffsets.west,
    );
    const weMirrorDiff = Math.abs(
      n.heightLayer.directionalLayerOffsets.west -
        r.heightLayer.directionalLayerOffsets.east,
    );
    const silDiff = Math.abs(n.silhouetteLayerOffset - r.silhouetteLayerOffset);
    const err = Math.max(dorsalDiff, ewMirrorDiff, weMirrorDiff, silDiff);
    if (err > maxBilateralLayerAsymmetry) maxBilateralLayerAsymmetry = err;
    if (err > 1e-4) {
      symViolations.push(`${n.nodeId}<->${rightId}(err=${err.toFixed(5)})`);
    }
  }
  const meshById = new Map(rig2d.skinnedMeshes.map((m) => [m.meshId, m]));
  for (const [lMesh, rMesh] of [
    ['Fore_left', 'Fore_right'],
    ['Hind_left', 'Hind_right'],
  ] as const) {
    const ml = meshById.get(lMesh);
    const mr = meshById.get(rMesh);
    if (ml && mr) {
      const mDiff = Math.abs(ml.layerOffset - mr.layerOffset);
      if (mDiff > maxBilateralLayerAsymmetry) maxBilateralLayerAsymmetry = mDiff;
      if (mDiff > 1e-4) symViolations.push(`${lMesh}<->${rMesh}(err=${mDiff.toFixed(5)})`);
    }
  }
  checks.push({
    name: 'bilateral_layer_symmetry',
    passed: symViolations.length === 0,
    detail:
      symViolations.length === 0
        ? `Max bilateral Dorsal & East/West mirror asymmetry = ${maxBilateralLayerAsymmetry.toFixed(6)}`
        : `Asymmetric pairs: ${symViolations.join(', ')}`,
  });

  // 9. Physical Layer Rule 4: Grounded locomotion limb descent
  const limbViolations: string[] = [];
  for (const n of rig2d.nodes) {
    if (!n.isLocomotionDrivePart || !n.parentId) continue;
    const p = nodeById.get(n.parentId);
    if (!p) continue;
    if (n.layerOffset > p.layerOffset - MIN_PARENT_CHILD_LAYER_SEPARATION + 1e-6) {
      limbViolations.push(`${n.nodeId}(${n.layerOffset}) > ${p.nodeId}(${p.layerOffset})-0.5`);
    }
  }
  checks.push({
    name: 'locomotion_limb_descent',
    passed: limbViolations.length === 0,
    detail:
      limbViolations.length === 0
        ? 'All locomotion drive limb segments strictly descend below parent by >= 0.5'
        : `Limb layer violations: ${limbViolations.join(', ')}`,
  });

  // 10. Physical Layer Rule 5: Global silhouette underlay floor <= minRenderedLayer - 0.49
  let minNodeLayerOffset = Infinity;
  let maxNodeLayerOffset = -Infinity;
  let minRenderedLayer = Infinity;
  for (const n of rig2d.nodes) {
    minNodeLayerOffset = Math.min(minNodeLayerOffset, n.layerOffset);
    maxNodeLayerOffset = Math.max(maxNodeLayerOffset, n.layerOffset);
    const dir = n.heightLayer.directionalLayerOffsets;
    minRenderedLayer = Math.min(minRenderedLayer, dir.dorsal, dir.east, dir.west);
  }
  for (const m of rig2d.skinnedMeshes) {
    minRenderedLayer = Math.min(minRenderedLayer, m.layerOffset);
  }
  for (const anim of anims2d) {
    for (const tr of anim.tracks) {
      for (const kf of tr.keyframes) {
        minRenderedLayer = Math.min(minRenderedLayer, kf.dynamicLayerOffset);
      }
    }
  }
  const silClearance = minRenderedLayer - rig2d.silhouetteLayerOffset;
  checks.push({
    name: 'silhouette_underlay_floor',
    passed: silClearance >= 0.49,
    detail: `silhouetteLayerOffset=${rig2d.silhouetteLayerOffset}, minRenderedLayer=${minRenderedLayer.toFixed(3)}, clearance=${silClearance.toFixed(3)}`,
  });

  // 11. 5-Band global entity altitude ordering & Dead/Downed zero-lift gate
  const bands = heightReport.conventions.gcfBandCentersWorldY;
  const bandOrderOk =
    bands.DeadCorpse < bands.DownedGround &&
    bands.DownedGround < bands.StandingGround &&
    bands.StandingGround < bands.LowSkimAirborne &&
    bands.LowSkimAirborne < bands.HighAirborne;

  const corpseLiftViolations: string[] = [];
  for (const cs of heightReport.clipSummaries) {
    for (const fa of cs.frames) {
      if (
        (fa.altitudeBand === 'DeadCorpse' || fa.altitudeBand === 'DownedGround') &&
        fa.airborneVisualLiftCellsZ !== 0
      ) {
        corpseLiftViolations.push(`${cs.animId}@tick${fa.tick}`);
      }
    }
  }
  checks.push({
    name: 'altitude_band_and_corpse_gating',
    passed: bandOrderOk && corpseLiftViolations.length === 0,
    detail:
      bandOrderOk && corpseLiftViolations.length === 0
        ? '5-Band world-Y stratification monotonic and Dead/Downed airborne lift gated to 0'
        : `Corpse lift violations: ${corpseLiftViolations.join(', ')}`,
  });

  const capsuleCount = rig2d.skinnedMeshes.reduce((acc, m) => acc + m.capsules.length, 0);
  const passed = checks.every((c) => c.passed);

  return {
    passed,
    checks,
    metrics: {
      nodeCount: rig2d.nodes.length,
      capsuleCount,
      clipCount: anims2d.length,
      minNodeLayerOffset: Math.round(minNodeLayerOffset * 1000) / 1000,
      maxNodeLayerOffset: Math.round(maxNodeLayerOffset * 1000) / 1000,
      silhouetteLayerOffset: rig2d.silhouetteLayerOffset,
      minParentChildLayerGap: Math.round(minParentChildLayerGap * 1000) / 1000,
      maxBilateralLayerAsymmetry: Math.round(maxBilateralLayerAsymmetry * 1e6) / 1e6,
      maxFrameAngleStepDeg: Math.round(maxFrameAngleStepDeg * 1000) / 1000,
      maxLoopSeamError,
      minGroundedY: Math.round(minGroundedY * 1e6) / 1e6,
    },
  };
}
