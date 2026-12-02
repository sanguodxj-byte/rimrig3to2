import type { SampledClip3D, SampledFrame3D } from '../types/rig3d.js';
import type {
  AnimDef2D,
  ClipFrameAltitude2D,
  ClipHeightLayerSummary2D,
  DirectionalLayerOffsets2D,
  EntityAltitudeBand,
  HeightLayerReport2D,
  LayerOcclusionTransition2D,
  NodeDynamicLayerEnvelope2D,
  NodeHeightLayer2D,
  RigNode2D,
  SkinnedMesh2D,
} from '../types/rig2d.js';
import type { MappingProfileTemplate } from './topDownProjector.js';

/**
 * RimWorld Vanilla Verse.Altitudes & PawnRenderUtility constants:
 * AltitudeLayer.Pawn (index 23) * 0.36585367 = 8.414634f
 * AltitudeForLayer(layer) = Clamp(layer, -10, 100) * 0.0003658537f
 */
export const VANILLA_PAWN_BASE_WORLD_Y = 23 * 0.36585367;
export const VANILLA_LAYER_STEP_WORLD_Y = 0.0003658537;

/**
 * RimWorld 1.7 5-Band Global Entity World-Y Stratification:
 * Shadows (~8.214) < DeadCorpse [8.259..8.282] < DownedGround [8.339..8.362]
 * < StandingGround [8.419..8.442] < LowSkimAirborne [10.466..10.478] < HighAirborne [11.022..11.034]
 */
export const GCF_INTRA_LAYER_STEP_WORLD_Y = 0.00025;
export const GCF_BAND_CENTERS_WORLD_Y: Record<EntityAltitudeBand, number> = {
  DeadCorpse: 8.2705,
  DownedGround: 8.3505,
  StandingGround: 8.4305,
  LowSkimAirborne: 10.472,
  HighAirborne: 11.028,
};

export const MIN_PARENT_CHILD_LAYER_SEPARATION = 0.5;
const SAFE_SEPARATION_STEP = 0.6;

function round4(val: number): number {
  const r = Math.round(val * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function round6(val: number): number {
  const r = Math.round(val * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

export function computeVanillaPawnWorldY(layerOffset: number): number {
  const clamped = Math.max(-10, Math.min(100, layerOffset));
  return round6(VANILLA_PAWN_BASE_WORLD_Y + clamped * VANILLA_LAYER_STEP_WORLD_Y);
}

export function computeGcfBandWorldY(
  band: EntityAltitudeBand,
  layerOffset: number,
): number {
  return round6(
    GCF_BAND_CENTERS_WORLD_Y[band] + layerOffset * GCF_INTRA_LAYER_STEP_WORLD_Y,
  );
}

function mirrorNodeId(nodeId: string): string | null {
  if (nodeId.endsWith('_left')) return nodeId.slice(0, -5) + '_right';
  if (nodeId.endsWith('_right')) return nodeId.slice(0, -6) + '_left';
  return null;
}

export interface SolvedBindLayerMap {
  nodeLayers: Map<string, NodeHeightLayer2D>;
  meshLayers: Map<
    string,
    {
      layerOffset: number;
      glowLayerOffset: number;
      meanMemberHeightM: number;
      vanillaPawnWorldY: number;
      gcfStandingWorldY: number;
    }
  >;
  silhouetteLayerOffset: number;
  layersPerMeter: number;
  cameraTiltDeg: number;
}

/**
 * Solves static 2D layer heights (`dorsal`, `north`, `south`, `east`, `west`),
 * SkinnedMesh layers, and global `silhouetteLayerOffset` directly from 3D bind bone elevations
 * and lateral camera depth while strictly enforcing:
 * 1. Parent-child separation >= 0.5 across Dorsal, East, and West
 * 2. Exact bilateral Dorsal symmetry (|L - R| == 0) & East<->West mirror symmetry (L.east == R.west)
 * 3. Locomotion limb chains strictly descending below parent/chassis (child <= parent - 0.5)
 * 4. Global silhouette underlay floor <= minRenderedLayer - 0.49
 */
export function solveBindHeightTo2DLayers(options: {
  bindFrame: SampledFrame3D;
  chiralitySign: 1 | -1;
  normalizedHeightM: number;
  profile: MappingProfileTemplate;
  cameraTiltDeg?: number;
  baseRootLayerOffset?: number;
  layerSpan?: number;
}): SolvedBindLayerMap {
  const {
    bindFrame,
    chiralitySign,
    profile,
    cameraTiltDeg = 22,
    baseRootLayerOffset = 1.5,
    layerSpan = 3.6,
  } = options;
  const H = Math.max(0.15, options.normalizedHeightM);
  const layersPerMeter = round4(layerSpan / H);
  const tiltRad = (Math.max(0, Math.min(89.5, cameraTiltDeg)) * Math.PI) / 180;
  const sinTilt = Math.sin(tiltRad);
  const cosTilt = Math.cos(tiltRad);

  const tmplById = new Map(profile.nodes.map((n) => [n.nodeId, n]));
  const rawMetrics = new Map<
    string,
    { pivotYM: number; tipYM: number; centroidYM: number; xRwM: number; zRwM: number }
  >();

  for (const tmpl of profile.nodes) {
    const j = bindFrame.joints[tmpl.sourceSlot];
    const pivotYM = j.worldPos[1];
    const tipYM = j.worldTailPos[1];
    const centroidYM = 0.5 * (pivotYM + tipYM);
    const xRwM = -chiralitySign * 0.5 * (j.worldPos[0] + j.worldTailPos[0]);
    const zRwM = 0.5 * (j.worldPos[2] + j.worldTailPos[2]);
    rawMetrics.set(tmpl.nodeId, { pivotYM, tipYM, centroidYM, xRwM, zRwM });
  }

  // Bilaterally average 3D heights on _left/_right pairs so Dorsal symmetry is exact to 0.0000
  const symCentroidYM = new Map<string, number>();
  const symLateralAbsXM = new Map<string, number>();
  for (const tmpl of profile.nodes) {
    const cur = rawMetrics.get(tmpl.nodeId)!;
    const mateId = mirrorNodeId(tmpl.nodeId);
    if (mateId && rawMetrics.has(mateId)) {
      const mate = rawMetrics.get(mateId)!;
      symCentroidYM.set(tmpl.nodeId, 0.5 * (cur.centroidYM + mate.centroidYM));
      symLateralAbsXM.set(tmpl.nodeId, 0.5 * (Math.abs(cur.xRwM) + Math.abs(mate.xRwM)));
    } else {
      symCentroidYM.set(tmpl.nodeId, cur.centroidYM);
      symLateralAbsXM.set(tmpl.nodeId, Math.abs(cur.xRwM));
    }
  }

  // Solve Dorsal top-down layers in topological parent-before-child order
  const dorsalById = new Map<string, number>();
  const eastById = new Map<string, number>();
  const westById = new Map<string, number>();
  const northById = new Map<string, number>();
  const southById = new Map<string, number>();

  const resolveNode = (nodeId: string): void => {
    if (dorsalById.has(nodeId)) return;
    const tmpl = tmplById.get(nodeId)!;
    if (!tmpl.parentId) {
      const rootL = round4(baseRootLayerOffset);
      dorsalById.set(nodeId, rootL);
      northById.set(nodeId, rootL);
      southById.set(nodeId, rootL);
      eastById.set(nodeId, rootL);
      westById.set(nodeId, rootL);
      return;
    }

    resolveNode(tmpl.parentId);
    const pDorsal = dorsalById.get(tmpl.parentId)!;
    const pEast = eastById.get(tmpl.parentId)!;
    const pWest = westById.get(tmpl.parentId)!;
    const pNorth = northById.get(tmpl.parentId)!;
    const pSouth = southById.get(tmpl.parentId)!;

    const myY = symCentroidYM.get(nodeId)!;
    const parentY = symCentroidYM.get(tmpl.parentId)!;
    const deltaYM = myY - parentY;
    const curRaw = rawMetrics.get(nodeId)!;
    const parentRaw = rawMetrics.get(tmpl.parentId)!;
    const deltaZM = curRaw.zRwM - parentRaw.zRwM;

    let dorsal: number;
    if (tmpl.isLocomotionDrivePart) {
      // Rule 4: Grounded locomotion limbs strictly descend below parent & ventral hull
      const dropMag = Math.max(
        SAFE_SEPARATION_STEP,
        SAFE_SEPARATION_STEP + Math.max(0, -deltaYM) * layersPerMeter * 0.65,
      );
      const isRootLimbAttach = !tmplById.get(tmpl.parentId)!.isLocomotionDrivePart;
      const hullClearance = isRootLimbAttach ? Math.max(dropMag, 1.8) : dropMag;
      dorsal = round4(Math.min(isRootLimbAttach ? -0.6 : pDorsal - SAFE_SEPARATION_STEP, pDorsal - hullClearance));
    } else if (nodeId === 'neck_base' || nodeId === 'skull') {
      // Anterior dorsal cranial chain rises above thorax/neck scaled by 3D elevation gain
      const riseMag =
        SAFE_SEPARATION_STEP +
        Math.max(0, deltaYM + 0.12 * H) * layersPerMeter * 0.55;
      dorsal = round4(pDorsal + riseMag);
    } else if (tmpl.role === 'tail') {
      // 3D-height-sensitive tail: curled high dorsal tails (e.g. Shiba) step UP; hanging tails (e.g. Wolf) step DOWN
      if (deltaYM > 0.045 * H) {
        const riseMag = SAFE_SEPARATION_STEP + deltaYM * layersPerMeter * 0.6;
        dorsal = round4(pDorsal + riseMag);
      } else {
        const dropMag =
          SAFE_SEPARATION_STEP + Math.max(0, -deltaYM) * layersPerMeter * 0.55;
        dorsal = round4(pDorsal - dropMag);
      }
    } else {
      // Posterior axial spine (lumbar, pelvis): descends monotonically behind thorax_core
      const spineStep =
        SAFE_SEPARATION_STEP + Math.abs(deltaYM) * layersPerMeter * 0.45;
      dorsal = round4(pDorsal - spineStep);
    }

    dorsalById.set(nodeId, dorsal);

    // North (facing +Z, camera at -Z looking +Z -> posterior is nearer in South-tilted view; in North view posterior tail is nearer viewer)
    // Preserve >= 0.5 parent-child separation in North/South as well
    const nsDepthBias = round4((deltaYM * sinTilt - deltaZM * cosTilt) * 0.25);
    const northStep =
      dorsal >= pDorsal
        ? Math.max(SAFE_SEPARATION_STEP, dorsal - pDorsal + nsDepthBias * 0.2)
        : -Math.max(SAFE_SEPARATION_STEP, pDorsal - dorsal);
    const southStep =
      dorsal >= pDorsal
        ? Math.max(SAFE_SEPARATION_STEP, dorsal - pDorsal - nsDepthBias * 0.2)
        : -Math.max(SAFE_SEPARATION_STEP, pDorsal - dorsal);
    northById.set(nodeId, round4(pNorth + northStep));
    southById.set(nodeId, round4(pSouth + southStep));

    // Side-sector East (+X facing) & West (-X facing) camera-depth solving:
    // Facing East: Right side (_right) is on NEAR camera side (+depth); Left side (_left) is on FAR side (-depth)
    const latAbsM = symLateralAbsXM.get(nodeId)!;
    const depthStep = round4(
      SAFE_SEPARATION_STEP + (latAbsM * cosTilt + Math.abs(deltaYM) * sinTilt) * layersPerMeter * 0.45,
    );
    const isLeft = nodeId.endsWith('_left');
    const isRight = nodeId.endsWith('_right');
    const parentIsLimb = tmplById.get(tmpl.parentId)!.isLocomotionDrivePart;

    if (isRight) {
      // Near camera in East (above parent), Far from camera in West (below parent)
      eastById.set(
        nodeId,
        round4(parentIsLimb ? pEast + SAFE_SEPARATION_STEP : pEast + Math.max(1.4, depthStep)),
      );
      westById.set(
        nodeId,
        round4(parentIsLimb ? pWest - SAFE_SEPARATION_STEP : pWest - Math.max(1.4, depthStep)),
      );
    } else if (isLeft) {
      // Exact mirror of Right: Far in East (below parent), Near in West (above parent)
      eastById.set(
        nodeId,
        round4(parentIsLimb ? pEast - SAFE_SEPARATION_STEP : pEast - Math.max(1.4, depthStep)),
      );
      westById.set(
        nodeId,
        round4(parentIsLimb ? pWest + SAFE_SEPARATION_STEP : pWest + Math.max(1.4, depthStep)),
      );
    } else {
      // Centerline axial nodes keep identical Dorsal/East/West ordering
      eastById.set(nodeId, dorsal);
      westById.set(nodeId, dorsal);
    }
  };

  for (const tmpl of profile.nodes) {
    resolveNode(tmpl.nodeId);
  }

  let minRenderedLayer = Infinity;
  let maxAxialNodeLayer = -Infinity;
  for (const tmpl of profile.nodes) {
    const d = dorsalById.get(tmpl.nodeId)!;
    const e = eastById.get(tmpl.nodeId)!;
    const w = westById.get(tmpl.nodeId)!;
    minRenderedLayer = Math.min(minRenderedLayer, d, e, w);
    if (!tmpl.isLocomotionDrivePart) {
      maxAxialNodeLayer = Math.max(maxAxialNodeLayer, d);
    }
  }

  // Solve SkinnedMesh 2D layers from member 3D symmetric elevations (enforcing Fore_left == Fore_right, Hind_left == Hind_right)
  const rawMeshHeights = new Map<string, number>();
  for (const mg of profile.skinnedMeshGroups) {
    let sum = 0;
    let cnt = 0;
    for (const bId of mg.memberBoneIds) {
      if (symCentroidYM.has(bId)) {
        sum += symCentroidYM.get(bId)!;
        cnt++;
      }
    }
    rawMeshHeights.set(mg.meshId, cnt > 0 ? sum / cnt : 0.5 * H);
  }

  const meshLayers = new Map<
    string,
    {
      layerOffset: number;
      glowLayerOffset: number;
      meanMemberHeightM: number;
      vanillaPawnWorldY: number;
      gcfStandingWorldY: number;
    }
  >();

  const foreMeanY =
    0.5 *
    ((rawMeshHeights.get('Fore_left') ?? 0.3 * H) +
      (rawMeshHeights.get('Fore_right') ?? 0.3 * H));
  const hindMeanY =
    0.5 *
    ((rawMeshHeights.get('Hind_left') ?? 0.3 * H) +
      (rawMeshHeights.get('Hind_right') ?? 0.3 * H));
  const axialMeanY = rawMeshHeights.get('Axial') ?? 0.65 * H;

  for (const mg of profile.skinnedMeshGroups) {
    let meanY = rawMeshHeights.get(mg.meshId) ?? 0.5 * H;
    let meshLayer: number;
    if (mg.meshId === 'Axial') {
      meanY = axialMeanY;
      meshLayer = round4(Math.max(maxAxialNodeLayer + 0.8, baseRootLayerOffset + 2.8));
    } else if (mg.meshId.startsWith('Fore_')) {
      meanY = foreMeanY;
      meshLayer = round4(baseRootLayerOffset + 1.4 + (foreMeanY / H) * 0.4);
    } else if (mg.meshId.startsWith('Hind_')) {
      meanY = hindMeanY;
      const foreL = round4(baseRootLayerOffset + 1.4 + (foreMeanY / H) * 0.4);
      meshLayer = round4(Math.min(foreL - 0.6, baseRootLayerOffset + 0.6 + (hindMeanY / H) * 0.4));
    } else {
      meshLayer = round4(mg.layerOffset);
    }
    minRenderedLayer = Math.min(minRenderedLayer, meshLayer);
    meshLayers.set(mg.meshId, {
      layerOffset: meshLayer,
      glowLayerOffset: 0.05,
      meanMemberHeightM: round4(meanY),
      vanillaPawnWorldY: computeVanillaPawnWorldY(meshLayer),
      gcfStandingWorldY: computeGcfBandWorldY('StandingGround', meshLayer),
    });
  }

  // Rule 5: Global silhouette underlay floor strictly <= minRenderedLayer - 0.49
  const silhouetteLayerOffset = round4(
    Math.min(-9.2, Math.floor((minRenderedLayer - 0.8) * 10) / 10),
  );

  const nodeLayers = new Map<string, NodeHeightLayer2D>();
  for (const tmpl of profile.nodes) {
    const m = rawMetrics.get(tmpl.nodeId)!;
    const symY = symCentroidYM.get(tmpl.nodeId)!;
    const dorsal = dorsalById.get(tmpl.nodeId)!;
    const directional: DirectionalLayerOffsets2D = {
      dorsal,
      north: northById.get(tmpl.nodeId)!,
      south: southById.get(tmpl.nodeId)!,
      east: eastById.get(tmpl.nodeId)!,
      west: westById.get(tmpl.nodeId)!,
    };
    nodeLayers.set(tmpl.nodeId, {
      bindPivotYM: round4(m.pivotYM),
      bindTipYM: round4(m.tipYM),
      bindCentroidYM: round4(m.centroidYM),
      symmetricCentroidYM: round4(symY),
      normalizedElevation01: round4(Math.max(0, Math.min(1.5, symY / H))),
      dorsalLayerOffset: dorsal,
      directionalLayerOffsets: directional,
      vanillaPawnWorldY: computeVanillaPawnWorldY(dorsal),
      gcfStandingWorldY: computeGcfBandWorldY('StandingGround', dorsal),
    });
  }

  return {
    nodeLayers,
    meshLayers,
    silhouetteLayerOffset,
    layersPerMeter,
    cameraTiltDeg,
  };
}

export function classifyEntityAltitudeBand(
  animId: string,
  sourceClipName: string,
  groundClearanceM: number,
  normalizedHeightM: number,
): EntityAltitudeBand {
  const tag = `${animId} ${sourceClipName}`;
  if (/death|corpse|dead/i.test(tag)) {
    return 'DeadCorpse';
  }
  if (/downed|sleep|unconscious/i.test(tag)) {
    return 'DownedGround';
  }
  const H = Math.max(0.15, normalizedHeightM);
  if (groundClearanceM >= 0.32 * H) {
    return 'HighAirborne';
  }
  if (groundClearanceM >= 0.075 * H) {
    return 'LowSkimAirborne';
  }
  return 'StandingGround';
}

export interface FrameDynamicNodeLayerSample {
  height3dM: number;
  layerDelta: number;
  dynamicLayerOffset: number;
  unityWorldY: number;
  aboveTorso: boolean;
}

/**
 * Evaluates dynamic per-keyframe 3D heights -> 2D layer heights, 5-Band entity altitude state,
 * foreshortened airborne screen lift, and dorsal torso cross-over transitions.
 */
export function evaluateClipDynamicHeightLayers(options: {
  clip: SampledClip3D;
  defName: string;
  nodes2d: RigNode2D[];
  normalizedHeightM: number;
  metersPerCell: number;
  layersPerMeter: number;
  silhouetteLayerOffset: number;
  cameraTiltDeg: number;
}): {
  perNodeSamples: Map<string, FrameDynamicNodeLayerSample[]>;
  summary: ClipHeightLayerSummary2D;
} {
  const {
    clip,
    defName,
    nodes2d,
    normalizedHeightM,
    metersPerCell,
    layersPerMeter,
    silhouetteLayerOffset,
    cameraTiltDeg,
  } = options;

  const cosTilt = Math.cos((Math.max(0, Math.min(89.5, cameraTiltDeg)) * Math.PI) / 180);
  const mpc = Math.max(1e-4, metersPerCell);
  const minAllowedDynamicLayer = round4(silhouetteLayerOffset + 0.55);

  const perNodeSamples = new Map<string, FrameDynamicNodeLayerSample[]>();
  for (const n of nodes2d) perNodeSamples.set(n.nodeId, []);

  const frameAltitudes: ClipFrameAltitude2D[] = [];
  const transitions: LayerOcclusionTransition2D[] = [];
  const prevAboveTorso = new Map<string, boolean>();
  const bandCounts: Record<EntityAltitudeBand, number> = {
    DeadCorpse: 0,
    DownedGround: 0,
    StandingGround: 0,
    LowSkimAirborne: 0,
    HighAirborne: 0,
  };

  let peakClearanceM = 0;
  let peakLiftCellsZ = 0;

  for (let fIdx = 0; fIdx < clip.frames.length; fIdx++) {
    const frame = clip.frames[fIdx];
    const tick = round4(frame.phase * clip.durationTicks);
    const rawClearance = Math.max(0, frame.minJointY);
    const band = classifyEntityAltitudeBand(
      clip.animId,
      clip.sourceClipName,
      rawClearance,
      normalizedHeightM,
    );
    bandCounts[band]++;

    // Dead/Downed hard invariant: flightAltitudeBoost = 0 (zero airborne visual lift)
    const isDeadOrDowned = band === 'DeadCorpse' || band === 'DownedGround';
    const effectiveClearanceM = isDeadOrDowned ? 0 : rawClearance;
    const airborneVisualLiftCellsZ = round4((effectiveClearanceM / mpc) * cosTilt);
    const entityBaseWorldY = GCF_BAND_CENTERS_WORLD_Y[band];

    if (effectiveClearanceM > peakClearanceM) peakClearanceM = effectiveClearanceM;
    if (airborneVisualLiftCellsZ > peakLiftCellsZ) peakLiftCellsZ = airborneVisualLiftCellsZ;

    const thoraxJoint = frame.joints.q_thorax;
    const thoraxHeightM = 0.5 * (thoraxJoint.worldPos[1] + thoraxJoint.worldTailPos[1]);

    frameAltitudes.push({
      tick,
      phase: round4(frame.phase),
      altitudeBand: band,
      entityBaseWorldY,
      groundClearanceM: round4(effectiveClearanceM),
      rootHeightM: round4(frame.rootPos[1]),
      airborneVisualLiftCellsZ,
    });

    for (const node of nodes2d) {
      const j = frame.joints[node.sourceSlot];
      const curHeightM = 0.5 * (j.worldPos[1] + j.worldTailPos[1]);
      // Subtract rigid whole-body ground clearance so internal bone layerDelta measures local skeletal elevation relative to body
      const bodyRelativeDeltaM =
        curHeightM - effectiveClearanceM - node.heightLayer.bindCentroidYM;
      const layerDelta = isDeadOrDowned
        ? 0
        : round4(bodyRelativeDeltaM * layersPerMeter);
      const dynamicLayerOffset = round4(
        Math.max(
          minAllowedDynamicLayer,
          Math.min(95, node.layerOffset + layerDelta),
        ),
      );
      const unityWorldY = computeGcfBandWorldY(band, dynamicLayerOffset);
      const aboveTorso =
        node.nodeId !== 'thorax_core' && curHeightM > thoraxHeightM + 0.025;

      const wasAbove = prevAboveTorso.get(node.nodeId);
      if (wasAbove !== undefined && wasAbove !== aboveTorso && node.isLocomotionDrivePart) {
        transitions.push({
          nodeId: node.nodeId,
          referenceNodeId: 'thorax_core',
          tick,
          transition: aboveTorso ? 'crossed_above' : 'crossed_below',
          nodeHeightM: round4(curHeightM),
          referenceHeightM: round4(thoraxHeightM),
          dynamicLayerOffset,
        });
      }
      prevAboveTorso.set(node.nodeId, aboveTorso);

      perNodeSamples.get(node.nodeId)!.push({
        height3dM: round4(curHeightM),
        layerDelta,
        dynamicLayerOffset,
        unityWorldY,
        aboveTorso,
      });
    }
  }

  // Enforce cyclic closure on loop clips for dynamic height/layer fields
  if (clip.loop && clip.frames.length >= 2) {
    for (const node of nodes2d) {
      const arr = perNodeSamples.get(node.nodeId)!;
      arr[arr.length - 1] = { ...arr[0] };
    }
  }

  const nodeEnvelopes: NodeDynamicLayerEnvelope2D[] = nodes2d.map((node) => {
    const arr = perNodeSamples.get(node.nodeId)!;
    let minL = Infinity;
    let maxL = -Infinity;
    let minH = Infinity;
    let maxH = -Infinity;
    for (const s of arr) {
      if (s.dynamicLayerOffset < minL) minL = s.dynamicLayerOffset;
      if (s.dynamicLayerOffset > maxL) maxL = s.dynamicLayerOffset;
      if (s.height3dM < minH) minH = s.height3dM;
      if (s.height3dM > maxH) maxH = s.height3dM;
    }
    return {
      nodeId: node.nodeId,
      bindLayerOffset: node.layerOffset,
      minDynamicLayerOffset: minL,
      maxDynamicLayerOffset: maxL,
      minHeightM: minH,
      maxHeightM: maxH,
    };
  });

  // Pick dominant altitude band (preferring airborne bands if creature leaps during the clip)
  let dominantBand: EntityAltitudeBand = 'StandingGround';
  if (bandCounts.DeadCorpse > 0) dominantBand = 'DeadCorpse';
  else if (bandCounts.DownedGround > 0) dominantBand = 'DownedGround';
  else if (bandCounts.HighAirborne > 0) dominantBand = 'HighAirborne';
  else if (bandCounts.LowSkimAirborne > 0) dominantBand = 'LowSkimAirborne';

  return {
    perNodeSamples,
    summary: {
      animId: clip.animId,
      defName: `${defName}_Anim_${clip.animId}`,
      dominantAltitudeBand: dominantBand,
      peakGroundClearanceM: round4(peakClearanceM),
      peakAirborneVisualLiftCellsZ: round4(peakLiftCellsZ),
      frames: frameAltitudes,
      nodeEnvelopes,
      occlusionTransitions: transitions,
    },
  };
}

export function buildHeightLayerReport(options: {
  nodes2d: RigNode2D[];
  skinnedMeshes: SkinnedMesh2D[];
  silhouetteLayerOffset: number;
  layersPerMeter: number;
  cameraTiltDeg: number;
  clipSummaries: ClipHeightLayerSummary2D[];
  anims2d?: AnimDef2D[];
}): HeightLayerReport2D {
  const {
    nodes2d,
    skinnedMeshes,
    silhouetteLayerOffset,
    layersPerMeter,
    cameraTiltDeg,
    clipSummaries,
  } = options;

  const sortedNodes = [...nodes2d].sort((a, b) => a.layerOffset - b.layerOffset);
  const sortedMeshes = [...skinnedMeshes].sort((a, b) => a.layerOffset - b.layerOffset);

  return {
    conventions: {
      cameraTiltDeg,
      layersPerMeter,
      minParentChildSeparation: MIN_PARENT_CHILD_LAYER_SEPARATION,
      silhouetteLayerOffset,
      vanillaPawnBaseWorldY: round6(VANILLA_PAWN_BASE_WORLD_Y),
      vanillaLayerStepWorldY: VANILLA_LAYER_STEP_WORLD_Y,
      gcfIntraLayerStepWorldY: GCF_INTRA_LAYER_STEP_WORLD_Y,
      gcfBandCentersWorldY: GCF_BAND_CENTERS_WORLD_Y,
    },
    staticNodeOrderDorsal: sortedNodes.map((n, idx) => ({
      rankBottomToTop: idx + 1,
      nodeId: n.nodeId,
      parentId: n.parentId,
      bindCentroidYM: n.heightLayer.bindCentroidYM,
      dorsalLayerOffset: n.layerOffset,
      eastLayerOffset: n.heightLayer.directionalLayerOffsets.east,
      westLayerOffset: n.heightLayer.directionalLayerOffsets.west,
      vanillaPawnWorldY: n.heightLayer.vanillaPawnWorldY,
      gcfStandingWorldY: n.heightLayer.gcfStandingWorldY,
    })),
    skinnedMeshOrderDorsal: sortedMeshes.map((m) => ({
      meshId: m.meshId,
      meanMemberHeightM: m.meanMemberHeightM,
      layerOffset: m.layerOffset,
      glowLayerOffset: m.glowLayerOffset,
      silhouetteLayerOffset: m.silhouetteLayerOffset,
      gcfStandingWorldY: m.gcfStandingWorldY,
    })),
    clipSummaries,
  };
}
