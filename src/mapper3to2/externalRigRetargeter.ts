import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { PROJECT_ROOT } from '../rig3d/assetRegistry.js';
import { serializeGiantAnimDefsXml } from '../exporters/rimworldXmlWriter.js';
import {
  MIN_PARENT_CHILD_LAYER_SEPARATION,
  computeGcfBandWorldY,
  computeVanillaPawnWorldY,
  evaluateClipDynamicHeightLayers,
} from './heightLayerSolver.js';
import { roundNum } from './topDownProjector.js';
import { unwrapContinuousDeg, wrapDeg180 } from './pose3dTo2dSolver.js';
import type {
  CanonicalSlot3D,
  RawSampledBone3D,
  SampledClip3D,
  SampledFrame3D,
  Solved3DRigSequence,
} from '../types/rig3d.js';
import type {
  AnimDef2D,
  AnimTrack2D,
  Capsule2D,
  ClipHeightLayerSummary2D,
  ExternalTargetRigSpec,
  Keyframe2D,
  NodeHeightLayer2D,
  RenderedClipPreviewInfo,
  Rig2DDefinition,
  RigNode2D,
  SkinnedMesh2D,
} from '../types/rig2d.js';

const RAD2DEG = 180 / Math.PI;

function extractTagText(xmlBlock: string, tag: string): string | null {
  const m = xmlBlock.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : null;
}

function extractLiBlocks(xmlBlock: string): string[] {
  const items: string[] = [];
  const depthTag = /<\/?li>/g;
  let depth = 0;
  let startIdx = -1;
  let match: RegExpExecArray | null;
  while ((match = depthTag.exec(xmlBlock)) !== null) {
    if (match[0] === '<li>') {
      if (depth === 0) startIdx = match.index + 4;
      depth++;
    } else {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        items.push(xmlBlock.slice(startIdx, match.index));
        startIdx = -1;
      }
    }
  }
  return items;
}

function parseVec2(raw: string | null, fallback: [number, number] = [0, 0]): [number, number] {
  if (!raw) return fallback;
  const parts = raw
    .replace(/[()]/g, '')
    .split(',')
    .map((s) => Number(s.trim()));
  if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return [parts[0], parts[1]];
  }
  return fallback;
}

function mirrorNodeId(nodeId: string): string | null {
  if (nodeId.endsWith('_left')) return nodeId.slice(0, -5) + '_right';
  if (nodeId.endsWith('_right')) return nodeId.slice(0, -6) + '_left';
  return null;
}

function inferNodeRole(nodeId: string, isLocomotion: boolean): string {
  if (nodeId.endsWith('_left')) return isLocomotion ? 'limb_left' : 'lateral_left';
  if (nodeId.endsWith('_right')) return isLocomotion ? 'limb_right' : 'lateral_right';
  if (nodeId.startsWith('tail')) return 'tail';
  if (nodeId.startsWith('neck') || nodeId === 'skull' || nodeId.includes('head')) {
    return 'cranial';
  }
  return 'axial';
}

function mapExternalNodeToSlotAndRawBones(nodeId: string): {
  slot: CanonicalSlot3D;
  rawCandidates: string[];
} {
  const id = nodeId.toLowerCase();
  if (id === 'thorax_core') return { slot: 'q_thorax', rawCandidates: ['spine_3', 'chest'] };
  if (id === 'thorax_rear') return { slot: 'q_thorax', rawCandidates: ['spine_2', 'spine_3'] };
  if (id === 'lumbar') return { slot: 'q_lumbar', rawCandidates: ['spine_1', 'spine_2'] };
  if (id === 'pelvis') return { slot: 'q_pelvis', rawCandidates: ['hips'] };
  if (id === 'neck_base') return { slot: 'q_cervical', rawCandidates: ['spine_4'] };
  if (id === 'neck_upper') return { slot: 'q_cervical', rawCandidates: ['spine_5', 'spine_4'] };
  if (id === 'skull' || id.includes('head')) {
    return { slot: 'q_head', rawCandidates: ['head', 'nose'] };
  }
  if (id === 'tail_seg1') return { slot: 'q_tail1', rawCandidates: ['tail_1'] };
  if (id === 'tail_seg2') return { slot: 'q_tail2', rawCandidates: ['tail_2', 'tail_1'] };
  if (id === 'tail_seg3') return { slot: 'q_tail2', rawCandidates: ['tail_3', 'tail_2'] };
  if (id === 'tail_seg4') return { slot: 'q_tail3', rawCandidates: ['tail_3', 'tail_4'] };
  if (id === 'tail_seg5') return { slot: 'q_tail3', rawCandidates: ['tail_4', 'tail_3'] };
  if (id === 'tail_tip') return { slot: 'q_tail3', rawCandidates: ['tail_tip', 'tail_4'] };

  if (id === 'fore_upper_left') {
    return { slot: 'q_humerusL', rawCandidates: ['front_leg_upper_l'] };
  }
  if (id === 'fore_lower_left') {
    return { slot: 'q_radiusL', rawCandidates: ['front_leg_lower_l', 'front_leg_ankle_l'] };
  }
  if (id === 'fore_paw_left') {
    return { slot: 'q_forePawL', rawCandidates: ['front_leg_foot_l', 'front_leg_tip_l'] };
  }
  if (id === 'fore_upper_right') {
    return { slot: 'q_humerusR', rawCandidates: ['front_leg_upper_r'] };
  }
  if (id === 'fore_lower_right') {
    return { slot: 'q_radiusR', rawCandidates: ['front_leg_lower_r', 'front_leg_ankle_r'] };
  }
  if (id === 'fore_paw_right') {
    return { slot: 'q_forePawR', rawCandidates: ['front_leg_foot_r', 'front_leg_tip_r'] };
  }

  if (id === 'hind_thigh_left') {
    return { slot: 'q_femurL', rawCandidates: ['back_leg_upper_l'] };
  }
  if (id === 'hind_shin_left') {
    return { slot: 'q_tibiaL', rawCandidates: ['back_leg_lower_l', 'back_leg_ankle_l'] };
  }
  if (id === 'hind_paw_left') {
    return { slot: 'q_hindPawL', rawCandidates: ['back_leg_foot_l', 'back_leg_tip_l'] };
  }
  if (id === 'hind_thigh_right') {
    return { slot: 'q_femurR', rawCandidates: ['back_leg_upper_r'] };
  }
  if (id === 'hind_shin_right') {
    return { slot: 'q_tibiaR', rawCandidates: ['back_leg_lower_r', 'back_leg_ankle_r'] };
  }
  if (id === 'hind_paw_right') {
    return { slot: 'q_hindPawR', rawCandidates: ['back_leg_foot_r', 'back_leg_tip_r'] };
  }

  return { slot: 'q_thorax', rawCandidates: ['chest'] };
}

function sampleNode3DBone(
  frame: SampledFrame3D,
  slot: CanonicalSlot3D,
  rawCandidates: string[],
): { worldPos: [number, number, number]; worldTailPos: [number, number, number]; worldQuat: [number, number, number, number] } {
  if (frame.rawBones) {
    for (const cand of rawCandidates) {
      const rb: RawSampledBone3D | undefined = frame.rawBones[cand];
      if (rb) return rb;
    }
  }
  const j = frame.joints[slot];
  return {
    worldPos: j.worldPos,
    worldTailPos: j.worldTailPos,
    worldQuat: j.worldQuat,
  };
}

export interface ParsedExternalRig {
  rawXmlText: string;
  animPrefix: string;
  rig2d: Rig2DDefinition;
  layersPerMeter: number;
  cameraTiltDeg: number;
  rawCandidatesByNodeId: Map<string, string[]>;
}

/**
 * Parses an existing RimWorld GiantRigDef XML (such as [GCF]Zinogre's GiantRig_Zinogre.xml),
 * reconstructs exact 2D bind world pivots/tips from pixel sockets and capsules,
 * and couples 3D template heights to bilaterally symmetric 2D layers.
 */
export function loadAndCoupleExternalRig2D(options: {
  rigXmlPath: string;
  seq3d: Solved3DRigSequence;
  metersPerCell: number;
  cameraTiltDeg?: number;
}): ParsedExternalRig {
  const { rigXmlPath, seq3d, metersPerCell, cameraTiltDeg = 22 } = options;
  const rawXmlText = fs.readFileSync(rigXmlPath, 'utf-8');
  const rigBlock = extractTagText(rawXmlText, 'GiantCreatureFramework\\.GiantRigDef');
  if (!rigBlock) {
    throw new Error(`No <GiantCreatureFramework.GiantRigDef> found in ${rigXmlPath}`);
  }

  const defName = extractTagText(rigBlock, 'defName') ?? 'GCF_ExternalRig';
  const label = extractTagText(rigBlock, 'label') ?? defName;
  const runAnimRef = extractTagText(rigBlock, 'runAnim') ?? `${defName}_Anim_Run`;
  const animPrefix = runAnimRef.endsWith('_Run')
    ? runAnimRef.slice(0, -4)
    : `${defName}_Anim`;

  const walkCycleDistance = Number(extractTagText(rigBlock, 'walkCycleDistance') ?? '2.4');
  const runCycleDistance = Number(extractTagText(rigBlock, 'runCycleDistance') ?? '4.2');

  const nodesBlock = extractTagText(rigBlock, 'nodes') ?? '';
  const rawNodeBlocks = extractLiBlocks(nodesBlock);

  interface RawExternalNode {
    nodeId: string;
    parentId: string | null;
    texPath: string;
    silhouetteTexPath: string;
    silhouetteLayerOffset: number;
    textureResolution: 256 | 512 | 1024;
    drawSize: [number, number];
    pivotPixel: [number, number];
    parentSocketPixel: [number, number] | null;
    baseAngle: number;
    rawLayerOffset: number;
    contributesToCollision: boolean;
    isLocomotionDrivePart: boolean;
    sagittalDropCells: number;
    isCoronalFlapHinge: boolean;
  }

  const parsedNodes: RawExternalNode[] = rawNodeBlocks.map((b) => {
    const texResNum = Number(extractTagText(b, 'textureResolution') ?? '512');
    const textureResolution: 256 | 512 | 1024 =
      texResNum === 256 ? 256 : texResNum === 1024 ? 1024 : 512;
    const parentId = extractTagText(b, 'parentId');
    const socketRaw = extractTagText(b, 'parentSocketPixel');
    return {
      nodeId: extractTagText(b, 'nodeId') ?? 'unknown',
      parentId: parentId || null,
      texPath: extractTagText(b, 'texPath') ?? '',
      silhouetteTexPath: extractTagText(b, 'silhouetteTexPath') ?? '',
      silhouetteLayerOffset: Number(extractTagText(b, 'silhouetteLayerOffset') ?? '-9.2'),
      textureResolution,
      drawSize: parseVec2(extractTagText(b, 'drawSize'), [1, 1]),
      pivotPixel: parseVec2(extractTagText(b, 'pivotPixel'), [256, 256]),
      parentSocketPixel: parentId && socketRaw ? parseVec2(socketRaw, [256, 256]) : null,
      baseAngle: Number(extractTagText(b, 'baseAngle') ?? '0'),
      rawLayerOffset: Number(extractTagText(b, 'layerOffset') ?? '0'),
      contributesToCollision: extractTagText(b, 'contributesToCollision') === 'true',
      isLocomotionDrivePart: extractTagText(b, 'isLocomotionDrivePart') === 'true',
      sagittalDropCells: Number(extractTagText(b, 'sagittalDropCells') ?? '0.2'),
      isCoronalFlapHinge: extractTagText(b, 'isCoronalFlapHinge') === 'true',
    };
  });

  const meshesBlock = extractTagText(rigBlock, 'skinnedMeshes') ?? '';
  const rawMeshBlocks = extractLiBlocks(meshesBlock);
  const parsedMeshes: SkinnedMesh2D[] = rawMeshBlocks.map((mb) => {
    const membersBlock = extractTagText(mb, 'memberBoneIds') ?? '';
    const memberBoneIds = extractLiBlocks(membersBlock).map((x) => x.trim());
    const capsBlock = extractTagText(mb, 'capsules') ?? '';
    const capsules: Capsule2D[] = extractLiBlocks(capsBlock).map((cb) => {
      const groupId = extractTagText(cb, 'groupId') ?? undefined;
      const cap: Capsule2D = {
        boneId: extractTagText(cb, 'boneId') ?? '',
        startXZ: parseVec2(extractTagText(cb, 'startXZ')),
        endXZ: parseVec2(extractTagText(cb, 'endXZ')),
        radius: Number(extractTagText(cb, 'radius') ?? '0.3'),
        weightMultiplier: Number(extractTagText(cb, 'weightMultiplier') ?? '1.0'),
      };
      if (groupId) cap.groupId = groupId;
      return cap;
    });
    const rawMeshLayer = Number(extractTagText(mb, 'layerOffset') ?? '1.0');
    return {
      meshId: extractTagText(mb, 'meshId') ?? 'Mesh',
      texPath: extractTagText(mb, 'texPath') ?? '',
      silhouetteTexPath: extractTagText(mb, 'silhouetteTexPath') ?? '',
      silhouetteLayerOffset: Number(extractTagText(mb, 'silhouetteLayerOffset') ?? '-9.2'),
      glowLayerOffset: 0.05,
      anchorBoneId: extractTagText(mb, 'anchorBoneId') ?? 'thorax_core',
      worldMinXZ: parseVec2(extractTagText(mb, 'worldMinXZ'), [-1, -1]),
      worldMaxXZ: parseVec2(extractTagText(mb, 'worldMaxXZ'), [1, 1]),
      layerOffset: rawMeshLayer,
      meanMemberHeightM: 0,
      vanillaPawnWorldY: computeVanillaPawnWorldY(rawMeshLayer),
      gcfStandingWorldY: computeGcfBandWorldY('StandingGround', rawMeshLayer),
      subdivisionsX: Number(extractTagText(mb, 'subdivisionsX') ?? '36'),
      subdivisionsY: Number(extractTagText(mb, 'subdivisionsY') ?? '64'),
      weightSharpness: Number(extractTagText(mb, 'weightSharpness') ?? '3.6'),
      maxInfluences: Number(extractTagText(mb, 'maxInfluences') ?? '4'),
      memberBoneIds,
      capsules,
    };
  });

  // Reconstruct worldBindPivotXZ & worldBindTipXZ in RimWorld cells
  const rawById = new Map(parsedNodes.map((n) => [n.nodeId, n]));
  const worldPivotById = new Map<string, [number, number]>();

  const resolvePivot = (nodeId: string): [number, number] => {
    if (worldPivotById.has(nodeId)) return worldPivotById.get(nodeId)!;
    const nd = rawById.get(nodeId)!;
    if (!nd.parentId || !nd.parentSocketPixel || !rawById.has(nd.parentId)) {
      const rootPiv: [number, number] = [0, 0];
      worldPivotById.set(nodeId, rootPiv);
      return rootPiv;
    }
    const pPiv = resolvePivot(nd.parentId);
    const pNd = rawById.get(nd.parentId)!;
    const sx = pNd.drawSize[0] / pNd.textureResolution;
    const sy = pNd.drawSize[1] / pNd.textureResolution;
    const dx = (nd.parentSocketPixel[0] - pNd.pivotPixel[0]) * sx;
    const dz = -(nd.parentSocketPixel[1] - pNd.pivotPixel[1]) * sy;
    const piv: [number, number] = [roundNum(pPiv[0] + dx, 5), roundNum(pPiv[1] + dz, 5)];
    worldPivotById.set(nodeId, piv);
    return piv;
  };
  for (const nd of parsedNodes) resolvePivot(nd.nodeId);

  // Find primary capsule or child tip for each node
  const primaryCapsuleByBone = new Map<string, Capsule2D>();
  for (const m of parsedMeshes) {
    for (const c of m.capsules) {
      if (!c.groupId && !primaryCapsuleByBone.has(c.boneId)) {
        primaryCapsuleByBone.set(c.boneId, c);
      }
    }
  }

  const H = Math.max(0.2, seq3d.normalizedHeightM);
  const layersPerMeter = roundNum(3.6 / H, 4);
  const rawCandidatesByNodeId = new Map<string, string[]>();

  // Bilaterally symmetrize dorsal layers for _left / _right pairs while preserving exact parent-child gaps >= 0.5
  const symDorsalLayerById = new Map<string, number>();
  for (const nd of parsedNodes) {
    const mateId = mirrorNodeId(nd.nodeId);
    if (mateId && rawById.has(mateId)) {
      const mate = rawById.get(mateId)!;
      symDorsalLayerById.set(
        nd.nodeId,
        roundNum(0.5 * (nd.rawLayerOffset + mate.rawLayerOffset), 4),
      );
    } else {
      symDorsalLayerById.set(nd.nodeId, roundNum(nd.rawLayerOffset, 4));
    }
  }

  // Bilaterally symmetrize Fore_left/Fore_right and Hind_left/Hind_right mesh layers
  const meshById = new Map(parsedMeshes.map((m) => [m.meshId, m]));
  for (const [lId, rId] of [
    ['Fore_left', 'Fore_right'],
    ['Hind_left', 'Hind_right'],
  ] as const) {
    const ml = meshById.get(lId);
    const mr = meshById.get(rId);
    if (ml && mr) {
      const avg = roundNum(0.5 * (ml.layerOffset + mr.layerOffset), 4);
      ml.layerOffset = avg;
      mr.layerOffset = avg;
      ml.vanillaPawnWorldY = computeVanillaPawnWorldY(avg);
      mr.vanillaPawnWorldY = computeVanillaPawnWorldY(avg);
      ml.gcfStandingWorldY = computeGcfBandWorldY('StandingGround', avg);
      mr.gcfStandingWorldY = computeGcfBandWorldY('StandingGround', avg);
    }
  }

  // Compute 3D heights & directional East/West layers
  const raw3DHeights = new Map<
    string,
    { pivotYM: number; tipYM: number; centroidYM: number; slot: CanonicalSlot3D }
  >();
  for (const nd of parsedNodes) {
    const mapped = mapExternalNodeToSlotAndRawBones(nd.nodeId);
    rawCandidatesByNodeId.set(nd.nodeId, mapped.rawCandidates);
    const b3d = sampleNode3DBone(seq3d.bindFrame, mapped.slot, mapped.rawCandidates);
    raw3DHeights.set(nd.nodeId, {
      pivotYM: b3d.worldPos[1],
      tipYM: b3d.worldTailPos[1],
      centroidYM: 0.5 * (b3d.worldPos[1] + b3d.worldTailPos[1]),
      slot: mapped.slot,
    });
  }

  const eastById = new Map<string, number>();
  const westById = new Map<string, number>();
  const resolveEastWest = (nodeId: string): void => {
    if (eastById.has(nodeId)) return;
    const nd = rawById.get(nodeId)!;
    const dorsal = symDorsalLayerById.get(nodeId)!;
    if (!nd.parentId || !rawById.has(nd.parentId)) {
      eastById.set(nodeId, dorsal);
      westById.set(nodeId, dorsal);
      return;
    }
    resolveEastWest(nd.parentId);
    const pEast = eastById.get(nd.parentId)!;
    const pWest = westById.get(nd.parentId)!;
    const parentIsLimb = rawById.get(nd.parentId)!.isLocomotionDrivePart;
    const step = parentIsLimb ? 0.65 : 1.5;

    if (nodeId.endsWith('_right')) {
      eastById.set(nodeId, roundNum(pEast + step, 4));
      westById.set(nodeId, roundNum(pWest - step, 4));
    } else if (nodeId.endsWith('_left')) {
      eastById.set(nodeId, roundNum(pEast - step, 4));
      westById.set(nodeId, roundNum(pWest + step, 4));
    } else {
      eastById.set(nodeId, dorsal);
      westById.set(nodeId, dorsal);
    }
  };
  for (const nd of parsedNodes) resolveEastWest(nd.nodeId);

  let minRenderedLayer = Infinity;
  const nodes2d: RigNode2D[] = parsedNodes.map((nd) => {
    const piv = worldPivotById.get(nd.nodeId)!;
    const cap = primaryCapsuleByBone.get(nd.nodeId);
    let tip: [number, number] = [piv[0], roundNum(piv[1] + 0.35, 5)];
    if (cap) {
      const dStart = Math.hypot(cap.startXZ[0] - piv[0], cap.startXZ[1] - piv[1]);
      const dEnd = Math.hypot(cap.endXZ[0] - piv[0], cap.endXZ[1] - piv[1]);
      tip = dEnd >= dStart ? [...cap.endXZ] : [...cap.startXZ];
    }

    const hInfo = raw3DHeights.get(nd.nodeId)!;
    const mateId = mirrorNodeId(nd.nodeId);
    const symY =
      mateId && raw3DHeights.has(mateId)
        ? 0.5 * (hInfo.centroidYM + raw3DHeights.get(mateId)!.centroidYM)
        : hInfo.centroidYM;

    const dorsal = symDorsalLayerById.get(nd.nodeId)!;
    const east = eastById.get(nd.nodeId)!;
    const west = westById.get(nd.nodeId)!;
    minRenderedLayer = Math.min(minRenderedLayer, dorsal, east, west);

    const heightLayer: NodeHeightLayer2D = {
      bindPivotYM: roundNum(hInfo.pivotYM, 4),
      bindTipYM: roundNum(hInfo.tipYM, 4),
      bindCentroidYM: roundNum(hInfo.centroidYM, 4),
      symmetricCentroidYM: roundNum(symY, 4),
      normalizedElevation01: roundNum(Math.max(0, Math.min(1.5, symY / H)), 4),
      dorsalLayerOffset: dorsal,
      directionalLayerOffsets: {
        dorsal,
        north: dorsal,
        south: dorsal,
        east,
        west,
      },
      vanillaPawnWorldY: computeVanillaPawnWorldY(dorsal),
      gcfStandingWorldY: computeGcfBandWorldY('StandingGround', dorsal),
    };

    return {
      nodeId: nd.nodeId,
      parentId: nd.parentId,
      role: inferNodeRole(nd.nodeId, nd.isLocomotionDrivePart),
      sourceSlot: hInfo.slot,
      texPath: nd.texPath,
      silhouetteTexPath: nd.silhouetteTexPath,
      silhouetteLayerOffset: nd.silhouetteLayerOffset,
      textureResolution: nd.textureResolution,
      drawSize: nd.drawSize,
      pivotPixel: nd.pivotPixel,
      parentSocketPixel: nd.parentSocketPixel,
      worldBindPivotXZ: piv,
      worldBindTipXZ: tip,
      altitudeCells: roundNum(symY / Math.max(1e-4, metersPerCell), 4),
      sagittalDropCells: nd.sagittalDropCells,
      baseAngle: nd.baseAngle,
      layerOffset: dorsal,
      heightLayer,
      isLocomotionDrivePart: nd.isLocomotionDrivePart,
      isCoronalFlapHinge: nd.isCoronalFlapHinge,
      contributesToCollision: nd.contributesToCollision,
    };
  });

  // Populate meanMemberHeightM on skinnedMeshes
  const nodeMap = new Map(nodes2d.map((n) => [n.nodeId, n]));
  for (const m of parsedMeshes) {
    let sumY = 0;
    let cnt = 0;
    for (const bId of m.memberBoneIds) {
      const nd = nodeMap.get(bId);
      if (nd) {
        sumY += nd.heightLayer.symmetricCentroidYM;
        cnt++;
      }
    }
    m.meanMemberHeightM = roundNum(cnt > 0 ? sumY / cnt : 0.5 * H, 4);
    minRenderedLayer = Math.min(minRenderedLayer, m.layerOffset);
  }

  const globalSil = roundNum(
    Math.min(
      nodes2d[0]?.silhouetteLayerOffset ?? -9.2,
      Math.floor((minRenderedLayer - Math.max(0.6, MIN_PARENT_CHILD_LAYER_SEPARATION)) * 10) / 10,
    ),
    4,
  );
  for (const n of nodes2d) n.silhouetteLayerOffset = globalSil;
  for (const m of parsedMeshes) m.silhouetteLayerOffset = globalSil;

  return {
    rawXmlText,
    animPrefix,
    rig2d: {
      defName,
      label,
      facing: 'North',
      metersPerCell,
      walkCycleDistance,
      runCycleDistance,
      silhouetteLayerOffset: globalSil,
      nodes: nodes2d,
      skinnedMeshes: parsedMeshes,
    },
    layersPerMeter,
    cameraTiltDeg,
    rawCandidatesByNodeId,
  };
}

function cyclicSmooth(values: number[], loop: boolean): number[] {
  const n = values.length;
  if (n < 4) return [...values];
  const uniqueN = loop ? n - 1 : n;
  const out = new Array<number>(n);
  for (let i = 0; i < uniqueN; i++) {
    const prev = loop ? (i - 1 + uniqueN) % uniqueN : Math.max(0, i - 1);
    const next = loop ? (i + 1) % uniqueN : Math.min(uniqueN - 1, i + 1);
    out[i] = 0.2 * values[prev] + 0.6 * values[i] + 0.2 * values[next];
  }
  if (loop) out[n - 1] = out[0];
  return out;
}

function softAsymmetricPitch(
  val: number,
  posScale: number,
  posLimit: number,
  negScale: number,
  negLimit: number,
): number {
  if (val >= 0) {
    return posLimit * Math.tanh((val * posScale) / Math.max(1e-4, posLimit));
  }
  return -negLimit * Math.tanh((-val * negScale) / Math.max(1e-4, negLimit));
}

function extractSwingTwistDelta(
  bindQuat: [number, number, number, number],
  curQuat: [number, number, number, number],
  chiralitySign: 1 | -1,
): { yawDeg: number; pitchDeg: number; rollDeg: number } {
  const qb = new THREE.Quaternion(bindQuat[0], bindQuat[1], bindQuat[2], bindQuat[3]);
  const qc = new THREE.Quaternion(curQuat[0], curQuat[1], curQuat[2], curQuat[3]);
  if (qb.dot(qc) < 0) qc.set(-qc.x, -qc.y, -qc.z, -qc.w);
  const qd = qc.clone().multiply(qb.clone().invert()).normalize();
  if (qd.w < 0) qd.set(-qd.x, -qd.y, -qd.z, -qd.w);

  const twistLen = Math.hypot(qd.y, qd.w);
  const yawRad = twistLen > 1e-6 ? 2 * Math.atan2(qd.y, qd.w) : 0;
  const yawDeg = wrapDeg180(-chiralitySign * yawRad * RAD2DEG);

  const qTwistInv = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    -yawRad,
  );
  const qSwing = qTwistInv.multiply(qd).normalize();
  if (qSwing.w < 0) qSwing.set(-qSwing.x, -qSwing.y, -qSwing.z, -qSwing.w);

  const pitchDeg = -2 * Math.atan2(qSwing.x, Math.max(1e-5, qSwing.w)) * RAD2DEG;
  const rollDeg =
    chiralitySign * 2 * Math.atan2(qSwing.z, Math.max(1e-5, qSwing.w)) * RAD2DEG;
  return { yawDeg, pitchDeg, rollDeg };
}

/**
 * Retargets 3D template skeletal animations (such as m2m_dog + Run) onto an external
 * coupled-sagittal 2D rig (such as 25-node [GCF]Zinogre), combining:
 * - Authentic 3D limb stride phase, lead/trail asymmetry, velocity profile & ground-cleared lift
 * - Smooth coupled-sagittal envelope clamping (preventing top-down LBS triangle foldover)
 * - Root-only body surge/airborne lift (keeping child limb sockets welded to seam capsules)
 * - Dynamic per-keyframe 3D-height -> 2D-layer & 5-Band altitude solving
 */
export function solveExternalRigRetargetedAnimations(options: {
  parsedRig: ParsedExternalRig;
  seq3d: Solved3DRigSequence;
}): {
  animations2d: AnimDef2D[];
  clipHeightSummaries: ClipHeightLayerSummary2D[];
} {
  const { parsedRig, seq3d } = options;
  const { rig2d, animPrefix, layersPerMeter, cameraTiltDeg, rawCandidatesByNodeId } =
    parsedRig;
  const { bindFrame, chiralitySign, normalizedHeightM } = seq3d;

  const animations2d: AnimDef2D[] = [];
  const clipHeightSummaries: ClipHeightLayerSummary2D[] = [];

  // Measure dorsal bind hindlimb splay (reptile-splayed dorsal art vs upright lupine parasagittal stance)
  // so splayed hind thighs & outward-fanned hind paws automatically tuck inward and turn forward without touching PNGs.
  const bindNodeById = new Map(rig2d.nodes.map((n) => [n.nodeId, n]));
  const rThighBind = bindNodeById.get('hind_thigh_right');
  const rShinBind = bindNodeById.get('hind_shin_right');
  const rPawBind = bindNodeById.get('hind_paw_right');
  const thighBindSplayDeg =
    rThighBind && rShinBind
      ? Math.atan2(
          Math.abs(rShinBind.worldBindPivotXZ[0] - rThighBind.worldBindPivotXZ[0]),
          Math.max(0.05, -(rShinBind.worldBindPivotXZ[1] - rThighBind.worldBindPivotXZ[1])),
        ) * RAD2DEG
      : 0;
  const pawBindFanDeg = rPawBind
    ? Math.atan2(
        Math.abs(rPawBind.worldBindTipXZ[0] - rPawBind.worldBindPivotXZ[0]),
        Math.max(0.05, rPawBind.worldBindTipXZ[1] - rPawBind.worldBindPivotXZ[1]),
      ) * RAD2DEG
    : 0;
  const thighExcessDeg = Math.max(0, thighBindSplayDeg - 28.0);
  const pawExcessDeg = Math.max(0, pawBindFanDeg - 20.0);
  const hindTuckBlend = Math.min(1.0, Math.max(thighExcessDeg / 30.0, pawExcessDeg / 38.0));
  const hindRestTuck = {
    blend: hindTuckBlend,
    thighRestTuckDeg: Math.min(24.0, thighExcessDeg * 0.72),
    thighSwingFwdDeg: 25.0 * (1 - hindTuckBlend) + 10.5 * hindTuckBlend,
    thighSwingAftDeg: 25.0 * (1 - hindTuckBlend) + 10.0 * hindTuckBlend,
    thighBaseFlapDeg: Math.min(28.5, thighExcessDeg * 0.86),
    shinBaseFlapDeg: Math.min(18.5, thighExcessDeg * 0.55),
    pawRestTurnInDeg: Math.min(32.5, pawExcessDeg * 0.74),
  };

  // Measure dorsal bind forearm outward angle (+X outward on Right side relative to +Z).
  // When dorsal art tucks forearms slightly inward against the neck ruff (e.g. -2.20 deg on Zinogre),
  // apply a gentle outward rest spread (~+10.6 deg net physical world forearm angle) without touching PNGs.
  const rForeLowerBind = bindNodeById.get('fore_lower_right');
  const rForePawBind = bindNodeById.get('fore_paw_right');
  const foreLowerBindOutDeg =
    rForeLowerBind && rForePawBind
      ? Math.atan2(
          rForePawBind.worldBindPivotXZ[0] - rForeLowerBind.worldBindPivotXZ[0],
          Math.max(0.05, rForePawBind.worldBindPivotXZ[1] - rForeLowerBind.worldBindPivotXZ[1]),
        ) * RAD2DEG
      : 10.6;
  const foreTargetNetOutDeg = 10.6;
  const foreSpreadDeficitDeg = Math.min(
    15.0,
    Math.max(0, foreTargetNetOutDeg - foreLowerBindOutDeg),
  );
  const foreSpreadBlend = Math.min(1.0, foreSpreadDeficitDeg / 12.8);
  const foreRestSpread = {
    blend: foreSpreadBlend,
    upperOutDeg: 4.6 * foreSpreadBlend,
    lowerWorldOutDeg: foreSpreadDeficitDeg,
    pawWorldOutDeg: 6.5 * foreSpreadBlend,
  };

  for (const clip of seq3d.clips) {
    // Augment clip frames so evaluateClipDynamicHeightLayers uses exact per-node 3D heights
    const dynHeight = evaluateClipDynamicHeightLayers({
      clip,
      defName: rig2d.defName,
      nodes2d: rig2d.nodes,
      normalizedHeightM,
      metersPerCell: rig2d.metersPerCell,
      layersPerMeter,
      silhouetteLayerOffset: rig2d.silhouetteLayerOffset,
      cameraTiltDeg,
    });
    dynHeight.summary.defName = `${animPrefix}_${clip.animId}`;
    clipHeightSummaries.push(dynHeight.summary);

    const nFrames = clip.frames.length;
    const isLocomotion = /run|gallop|walk|trot|prowl/i.test(
      `${clip.animId} ${clip.sourceClipName}`,
    );

    // Extract 4-limb 3D longitudinal reach & ground-relative aerial lift from template 3D frames
    const extractLimbSignals = (
      pawSlot: CanonicalSlot3D,
      pawRaw: string[],
      girdleSlot: CanonicalSlot3D,
      girdleRaw: string[],
    ) => {
      const relZ: number[] = [];
      const groundRelY: number[] = [];
      const wristPitch3D: number[] = [];
      const bindPaw = sampleNode3DBone(bindFrame, pawSlot, pawRaw);

      for (let i = 0; i < nFrames; i++) {
        const f = clip.frames[i];
        const paw = sampleNode3DBone(f, pawSlot, pawRaw);
        const girdle = sampleNode3DBone(f, girdleSlot, girdleRaw);
        relZ.push(paw.worldPos[2] - girdle.worldPos[2]);
        const tipY = Math.min(paw.worldPos[1], paw.worldTailPos[1]);
        groundRelY.push(Math.max(0, tipY - f.minJointY));
        wristPitch3D.push(
          extractSwingTwistDelta(bindPaw.worldQuat, paw.worldQuat, chiralitySign).pitchDeg,
        );
      }
      const minZ = Math.min(...relZ);
      const maxZ = Math.max(...relZ);
      const midZ = 0.5 * (minZ + maxZ);
      const halfSpanZ = Math.max(0.035, 0.5 * (maxZ - minZ));

      const sortedY = [...groundRelY].sort((a, b) => a - b);
      const floorY = sortedY[Math.floor(sortedY.length * 0.18)] ?? 0;
      const peakY = Math.max(floorY + 0.04, sortedY[sortedY.length - 1] ?? 0.1);

      return {
        relZ,
        midZ,
        halfSpanZ,
        liftRaw: groundRelY.map((y) => Math.max(0, Math.min(1, (y - floorY) / (peakY - floorY)))),
        wristPitch3D: cyclicSmooth(wristPitch3D, clip.loop),
      };
    };

    const sigFL = extractLimbSignals(
      'q_forePawL',
      ['front_leg_foot_l', 'front_leg_ankle_l'],
      'q_thorax',
      ['spine_3', 'chest'],
    );
    const sigFR = extractLimbSignals(
      'q_forePawR',
      ['front_leg_foot_r', 'front_leg_ankle_r'],
      'q_thorax',
      ['spine_3', 'chest'],
    );
    const sigHL = extractLimbSignals(
      'q_hindPawL',
      ['back_leg_foot_l', 'back_leg_ankle_l'],
      'q_pelvis',
      ['hips'],
    );
    const sigHR = extractLimbSignals(
      'q_hindPawR',
      ['back_leg_foot_r', 'back_leg_ankle_r'],
      'q_pelvis',
      ['hips'],
    );

    const foreSharedSpan = 0.5 * (sigFL.halfSpanZ + sigFR.halfSpanZ);
    const hindSharedSpan = 0.5 * (sigHL.halfSpanZ + sigHR.halfSpanZ);

    // Normalize each limb to its own full [-1, +1] stroke so asymmetric 3D lead/trail clips
    // drive both left and right limbs with equal full-range power in top-down 2D.
    const rawSFL = cyclicSmooth(
      sigFL.relZ.map((z) => (z - sigFL.midZ) / sigFL.halfSpanZ),
      clip.loop,
    );
    const rawSFR = cyclicSmooth(
      sigFR.relZ.map((z) => (z - sigFR.midZ) / sigFR.halfSpanZ),
      clip.loop,
    );
    const rawSHL = cyclicSmooth(
      sigHL.relZ.map((z) => (z - sigHL.midZ) / sigHL.halfSpanZ),
      clip.loop,
    );
    const rawSHR = cyclicSmooth(
      sigHR.relZ.map((z) => (z - sigHR.midZ) / sigHR.halfSpanZ),
      clip.loop,
    );

    const rawLiftFL = cyclicSmooth(sigFL.liftRaw, clip.loop);
    const rawLiftFR = cyclicSmooth(sigFR.liftRaw, clip.loop);
    const rawLiftHL = cyclicSmooth(sigHL.liftRaw, clip.loop);
    const rawLiftHR = cyclicSmooth(sigHR.liftRaw, clip.loop);

    const uniqueCount = clip.loop && nFrames > 1 ? nFrames - 1 : nFrames;
    const samplePhaseLag = (arr: number[], lagFrac: number, idx: number): number => {
      if (!clip.loop || arr.length < 3) return arr[idx];
      const uN = arr.length - 1;
      const pos = (((idx - lagFrac * uN) % uN) + uN) % uN;
      const i0 = Math.floor(pos);
      const i1 = (i0 + 1) % uN;
      const frac = pos - i0;
      return arr[i0] * (1 - frac) + arr[i1] * frac;
    };

    const isRun = /run|gallop/i.test(`${clip.animId} ${clip.sourceClipName}`);
    const isTrotClip = /trot/i.test(`${clip.animId} ${clip.sourceClipName}`);
    const isWalkClip = /walk|prowl|stalk/i.test(`${clip.animId} ${clip.sourceClipName}`);
    const isCyclicLoco = isLocomotion && clip.loop;
    const isAerialPounce = /jump|pounce|leap|fly/i.test(`${clip.animId} ${clip.sourceClipName}`);
    const isGorillaPosture = /gorilla/i.test(`${seq3d.sourceLabel} ${clip.sourceClipName}`);

    // Measure bilateral forelimb & hindlimb in-phase correlation:
    // Pure sagittal bounding gallops (corr > 0.72) lose vertical Y separation in orthographic top-down view
    // and look like stiff synchronous frog-paddling unless given a natural rotary/transverse lead-trail phase split.
    const computePairCorr = (a: number[], b: number[]): number => {
      let dot = 0;
      let na = 0;
      let nb = 0;
      for (let idx = 0; idx < uniqueCount; idx++) {
        dot += a[idx] * b[idx];
        na += a[idx] * a[idx];
        nb += b[idx] * b[idx];
      }
      return na > 1e-6 && nb > 1e-6 ? dot / Math.sqrt(na * nb) : 0;
    };
    const forePairCorr = computePairCorr(rawSFL, rawSFR);
    const hindPairCorr = computePairCorr(rawSHL, rawSHR);

    // Physical 3D stride gain relative to normalized height H (preserves vigorous Trot ~0.88 & powerful Run ~1.06)
    const refHalfSpanM = Math.max(0.12, 0.24 * normalizedHeightM);
    const foreStrideGain = isLocomotion
      ? Math.max(0.84, Math.min(1.12, Math.pow(foreSharedSpan / refHalfSpanM, 0.28)))
      : 0.3;
    const hindStrideGain = isLocomotion
      ? Math.max(0.84, Math.min(1.12, Math.pow(hindSharedSpan / refHalfSpanM, 0.28)))
      : 0.3;
    const gaitScale = isRun ? 1.0 : isLocomotion ? 0.86 : 0.25;

    // Apply rotary/transverse gallop lead-trail split ONLY when limbs are tightly in-phase in 3D gallop;
    // Gorilla crutch-gallop & diagonal gaits already carry exact biomechanically solved footfall offsets.
    const forePhaseSplit =
      !isGorillaPosture && isRun && forePairCorr > 0.72
        ? 0.095 * ((forePairCorr - 0.72) / 0.28)
        : 0;
    const hindPhaseSplit =
      !isGorillaPosture && isRun && hindPairCorr > 0.72
        ? 0.095 * ((hindPairCorr - 0.72) / 0.28)
        : 0;

    const sFL = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawSFL, +forePhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const sFR = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawSFR, -forePhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const sHL = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawSHL, -hindPhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const sHR = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawSHR, +hindPhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();

    const liftFL = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawLiftFL, +forePhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const liftFR = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawLiftFR, -forePhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const liftHL = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawLiftHL, -hindPhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const liftHR = (() => {
      const arr = clip.frames.map((_, idx) => samplePhaseLag(rawLiftHR, +hindPhaseSplit, idx));
      return isRun ? cyclicSmooth(arr, clip.loop) : arr;
    })();
    const wristFL = clip.frames.map((_, idx) =>
      samplePhaseLag(sigFL.wristPitch3D, +forePhaseSplit, idx),
    );
    const wristFR = clip.frames.map((_, idx) =>
      samplePhaseLag(sigFR.wristPitch3D, -forePhaseSplit, idx),
    );
    const wristHL = clip.frames.map((_, idx) =>
      samplePhaseLag(sigHL.wristPitch3D, -hindPhaseSplit, idx),
    );
    const wristHR = clip.frames.map((_, idx) =>
      samplePhaseLag(sigHR.wristPitch3D, +hindPhaseSplit, idx),
    );

    // 3D Torso gather-vs-extension wave from 3D fore-to-hind paw span + 3D spine pitch
    const spanSeries = clip.frames.map((_, i) => {
      const foreMeanZ = 0.5 * (sigFL.relZ[i] + sigFR.relZ[i]);
      const hindMeanZ = 0.5 * (sigHL.relZ[i] + sigHR.relZ[i]);
      return foreMeanZ - hindMeanZ;
    });
    const minSpan = Math.min(...spanSeries);
    const maxSpan = Math.max(...spanSeries);
    const midSpan = 0.5 * (minSpan + maxSpan);
    const halfSpanRange = Math.max(0.05, 0.5 * (maxSpan - minSpan));
    // coilWave = +1 at gathered coiled suspension, -1 at full airborne extended bound
    const coilWave = cyclicSmooth(
      spanSeries.map((sp) => -Math.max(-1.15, Math.min(1.15, (sp - midSpan) / halfSpanRange))),
      clip.loop,
    );

    // Lateral lead sway & airborne lift from pure 3D skeleton joints
    const bindThorax3D = sampleNode3DBone(bindFrame, 'q_thorax', ['spine_3', 'chest']);
    const rawLateralX = cyclicSmooth(
      clip.frames.map((f) => {
        const curT = sampleNode3DBone(f, 'q_thorax', ['spine_3', 'chest']);
        return -chiralitySign * (curT.worldPos[0] - bindThorax3D.worldPos[0]);
      }),
      clip.loop,
    );
    const meanLatX = rawLateralX.reduce((a, b) => a + b, 0) / Math.max(1, nFrames);

    const liftZSeries = dynHeight.summary.frames.map((fr) => fr.airborneVisualLiftCellsZ);
    const meanLiftZ = liftZSeries.reduce((a, b) => a + b, 0) / Math.max(1, nFrames);

    // Sample per-node 3D quaternion deltas for axial/cranial/tail organic detail
    const node3DPitch = new Map<string, number[]>();
    const node3DYaw = new Map<string, number[]>();
    for (const nd of rig2d.nodes) {
      const cands = rawCandidatesByNodeId.get(nd.nodeId) ?? [];
      const bBone = sampleNode3DBone(bindFrame, nd.sourceSlot, cands);
      const pArr: number[] = [];
      const yArr: number[] = [];
      for (const f of clip.frames) {
        const cBone = sampleNode3DBone(f, nd.sourceSlot, cands);
        const d = extractSwingTwistDelta(bBone.worldQuat, cBone.worldQuat, chiralitySign);
        pArr.push(d.pitchDeg);
        yArr.push(d.yawDeg);
      }
      const pMean = pArr.reduce((a, b) => a + b, 0) / Math.max(1, nFrames);
      const yMean = yArr.reduce((a, b) => a + b, 0) / Math.max(1, nFrames);
      node3DPitch.set(
        nd.nodeId,
        cyclicSmooth(
          pArr.map((v) => v - pMean),
          clip.loop,
        ),
      );
      node3DYaw.set(
        nd.nodeId,
        cyclicSmooth(
          yArr.map((v) => wrapDeg180(v - yMean)),
          clip.loop,
        ),
      );
    }

    // Extract pure k-th harmonic Fourier mode unit wave in [-1, +1]:
    // strictly C-infinity smooth with exact periodicity (out[N-1] = out[0]), eliminating
    // footstep cusp impulses and residual noise amplification in cyclic gaits.
    const extractHarmonicUnitWave = (raw: number[], harmonic = 1): number[] => {
      if (uniqueCount < Math.max(3, harmonic * 2 + 1)) return new Array(nFrames).fill(0);
      let ck = 0;
      let sk = 0;
      for (let idx = 0; idx < uniqueCount; idx++) {
        const theta = (2 * Math.PI * harmonic * idx) / uniqueCount;
        ck += raw[idx] * Math.cos(theta);
        sk += raw[idx] * Math.sin(theta);
      }
      ck = (2 * ck) / uniqueCount;
      sk = (2 * sk) / uniqueCount;
      const amp = Math.hypot(ck, sk);
      if (amp <= 1e-4) {
        return clip.frames.map((_, idx) =>
          Math.sin((2 * Math.PI * harmonic * idx) / Math.max(1, uniqueCount)),
        );
      }
      const out = clip.frames.map((_, idx) => {
        const k = clip.loop ? idx % uniqueCount : idx;
        const theta = (2 * Math.PI * harmonic * k) / uniqueCount;
        return (ck * Math.cos(theta) + sk * Math.sin(theta)) / amp;
      });
      if (clip.loop && out.length > 1) out[out.length - 1] = out[0];
      return out;
    };

    const extractFundamentalUnitWave = (raw: number[]): number[] =>
      extractHarmonicUnitWave(raw, 1);

    // Normalize zero-mean girdle waves for shoulder roll, counter-pelvis roll, and symmetric tail wave
    const normalizeZeroMeanWave = (raw: number[]): number[] => {
      let mean = 0;
      for (let idx = 0; idx < uniqueCount; idx++) mean += raw[idx];
      mean /= Math.max(1, uniqueCount);
      const centered = cyclicSmooth(
        raw.map((v) => v - mean),
        clip.loop,
      );
      let peak = 0;
      for (let idx = 0; idx < uniqueCount; idx++) {
        peak = Math.max(peak, Math.abs(centered[idx]));
      }
      const scaled =
        peak > 0.04
          ? centered.map((v) => v / peak)
          : clip.frames.map((_, idx) =>
              Math.sin((2 * Math.PI * idx) / Math.max(1, uniqueCount)),
            );
      let m2 = 0;
      for (let idx = 0; idx < uniqueCount; idx++) m2 += scaled[idx];
      m2 /= Math.max(1, uniqueCount);
      const out = scaled.map((v) => v - m2);
      if (clip.loop && out.length > 1) out[out.length - 1] = out[0];
      return out;
    };

    const rawForeDiff = clip.frames.map((_, idx) => sFL[idx] - sFR[idx]);
    const rawHindDiff = clip.frames.map((_, idx) => sHR[idx] - sHL[idx]);
    const rawLatMix = clip.frames.map(
      (_, idx) => 0.55 * (sHL[idx] - sHR[idx]) + 0.45 * (sFR[idx] - sFL[idx]),
    );

    // Across all cyclic locomotion gaits (Walk, Trot, Run), project axial girdle roll, pelvic
    // counter-roll, and tail traveling wave onto the pure 1st harmonic (1w) so footstep contact
    // harmonics (H2/H3/H4/H6) never shake the dorsal torso, head, or tail.
    const coilWaveRun = extractFundamentalUnitWave(coilWave);
    const foreLeadWave = isCyclicLoco
      ? extractFundamentalUnitWave(rawForeDiff)
      : normalizeZeroMeanWave(rawForeDiff);
    const hindCounterWave = isCyclicLoco
      ? extractFundamentalUnitWave(rawHindDiff)
      : normalizeZeroMeanWave(rawHindDiff);
    const latWave = isCyclicLoco
      ? extractFundamentalUnitWave(rawLatMix)
      : normalizeZeroMeanWave(rawLatMix);
    const lateralGaitScale = isGorillaPosture
      ? isRun
        ? 0.24
        : isTrotClip
          ? 0.30
          : 0.28 * gaitScale
      : isRun
        ? 0.22
        : isWalkClip
          ? 0.55 * gaitScale
          : gaitScale;
    const tailLateralScale = isGorillaPosture
      ? isRun
        ? 0.05
        : isTrotClip
          ? 0.14
          : 0.20 * gaitScale
      : isRun
        ? 0.28
        : isWalkClip
          ? 0.50 * gaitScale
          : gaitScale;
    const axialResidualGain = isCyclicLoco || isGorillaPosture ? 0 : 1;
    // Smooth C-infinity 2nd-harmonic (2w) suspension wave ONLY for 2-beat Trot (zero |x| V-cusps;
    // strictly 0 in 4-beat Walk where RimWorld PawnTweener drives steady forward translation).
    const diagDriveRaw = clip.frames.map(
      (_, idx) => Math.abs(sFL[idx] - sFR[idx]) + Math.abs(sHL[idx] - sHR[idx]),
    );
    const trotHarmonic2Wave = isTrotClip
      ? extractHarmonicUnitWave(diagDriveRaw, 2)
      : new Array<number>(nFrames).fill(0);
    const zeroWave = new Array<number>(nFrames).fill(0);

    const tracks: AnimTrack2D[] = rig2d.nodes.map((node) => {
      const id = node.nodeId;
      const dPitch3D = node3DPitch.get(id)!;
      const dYaw3D = node3DYaw.get(id)!;
      const rawCands = rawCandidatesByNodeId.get(id) ?? [];

      const localAngles: number[] = [];
      const localPitches: number[] = [];
      const localFlaps: number[] = [];
      const rootOffsets: Array<[number, number] | undefined> = [];

      for (let i = 0; i < nFrames; i++) {
        let yaw = 0;
        let pitch = 0;
        let flap = 0;
        let offset: [number, number] | undefined;

        const activeCoil = isRun
          ? coilWaveRun
          : isWalkClip
            ? zeroWave
            : isTrotClip
              ? trotHarmonic2Wave
              : coilWave;
        const thoraxYaw = Math.max(
          -5.2,
          Math.min(
            5.2,
            dYaw3D[i] * 0.2 * axialResidualGain + 4.4 * foreLeadWave[i] * lateralGaitScale,
          ),
        );

        if (id === 'thorax_core' || !node.parentId) {
          const cw = activeCoil[i];
          // Quadrature-lagged bound surge (~0.20 cycle after hind push-off) boosts BOTH fore & hind world strides in Run
          const surgeWave = samplePhaseLag(activeCoil, 0.20, i);
          const fw = foreLeadWave[i];
          yaw = thoraxYaw;
          // Strictly suppress coupled-sagittal dorsal scale accordion folding & per-step pitch shudder
          pitch = isRun
            ? Math.max(-0.8, Math.min(0.8, -0.62 * cw))
            : isWalkClip
              ? 0
              : isTrotClip
                ? Math.max(-0.4, Math.min(0.4, -0.25 * cw))
                : Math.max(-1.6, Math.min(1.6, -1.35 * cw * gaitScale + dPitch3D[i] * 0.04));
          flap = node.isCoronalFlapHinge && isAerialPounce
            ? Math.max(0, 4.0 * (0.5 + 0.5 * cw))
            : 0;
          const dx = isRun
            ? -0.008 * fw
            : isTrotClip
              ? -0.012 * fw
              : isWalkClip
                ? -0.015 * fw
                : Math.max(
                    -0.085,
                    Math.min(0.085, (rawLateralX[i] - meanLatX) * 0.65 - 0.062 * fw * gaitScale),
                  );
          const surgeZ = isRun
            ? -0.032 * surgeWave
            : isWalkClip
              ? 0
              : isTrotClip
                ? 0.012 * trotHarmonic2Wave[i]
                : -0.025 * cw;
          const dz = Math.max(-0.22, Math.min(0.22, surgeZ));
          offset = [roundNum(dx, 5), roundNum(dz, 5)];
        } else if (id === 'thorax_rear' || id === 'lumbar' || id === 'pelvis') {
          const lag = id === 'thorax_rear' ? 0.04 : id === 'lumbar' ? 0.09 : 0.14;
          const cw = samplePhaseLag(activeCoil, lag * 0.5, i);
          const hw = samplePhaseLag(hindCounterWave, lag * 0.5, i);
          // In Gorilla crutch-vaulting gallop, allow smooth coupled-sagittal trunk coil (+cw pulls pelvis forward
          // during hindlimb belly-tuck; -cw extends back on forelimb slam); keep Walk pitch strictly 0 (zero step bobbing).
          pitch = isGorillaPosture && isRun
            ? Math.max(-5.2, Math.min(5.2, 4.8 * cw))
            : isWalkClip
              ? 0
              : isTrotClip
                ? Math.max(-0.5, Math.min(0.5, 0.35 * cw))
                : isRun
                  ? Math.max(-0.45, Math.min(0.45, 0.32 * cw))
                  : Math.max(-0.9, Math.min(0.9, 0.7 * cw * gaitScale));
          // Smooth S-flexion counter-rotating from chest roll into hip drive (100% rigid rotation, zero scale folding)
          const cancelShare = id === 'thorax_rear' ? 0.42 : id === 'lumbar' ? 0.35 : 0.23;
          const hipShare =
            (id === 'thorax_rear' ? 1.5 : id === 'lumbar' ? 2.1 : 2.6) * lateralGaitScale;
          yaw = Math.max(
            -5.5,
            Math.min(
              5.5,
              -cancelShare * thoraxYaw - hipShare * hw - dYaw3D[i] * 0.12 * axialResidualGain,
            ),
          );
        } else if (id === 'neck_base' || id === 'neck_upper' || id === 'skull') {
          const lag = id === 'neck_base' ? 0.03 : id === 'neck_upper' ? 0.06 : 0.09;
          const cw = samplePhaseLag(activeCoil, lag * 0.5, i);
          const tp = samplePhaseLag(trotHarmonic2Wave, lag * 0.5, i);
          const reachWave = isRun ? -cw : isWalkClip ? 0 : isTrotClip ? tp : -0.25 * cw;
          if (id === 'skull') {
            pitch = isRun
              ? Math.max(-0.9, Math.min(0.9, 0.55 * reachWave))
              : isWalkClip
                ? 0
                : isTrotClip
                  ? Math.max(-0.4, Math.min(0.4, 0.25 * reachWave))
                  : Math.max(-2.4, Math.min(2.4, 1.9 * reachWave * gaitScale + dPitch3D[i] * 0.05));
            // Predatory head-lock stabilization: counter-rotate thorax yaw (0.44 + 0.36 + 0.20 = 1.0 across cyclic locomotion)
            yaw = Math.max(
              -3.2,
              Math.min(
                3.2,
                -(isCyclicLoco ? 0.2 : 0.22) * thoraxYaw + dYaw3D[i] * 0.18 * axialResidualGain,
              ),
            );
          } else {
            const neckPitchAmp = isRun
              ? id === 'neck_base'
                ? 1.15
                : 1.25
              : isWalkClip
                ? 0
                : isTrotClip
                  ? 0.45
                  : (id === 'neck_base' ? 4.2 : 4.5) * gaitScale;
            const stabShare = id === 'neck_base' ? 0.44 : 0.36;
            pitch = Math.max(
              -4.6,
              Math.min(4.6, neckPitchAmp * reachWave + dPitch3D[i] * 0.05 * axialResidualGain),
            );
            yaw = Math.max(
              -3.8,
              Math.min(3.8, -stabShare * thoraxYaw + dYaw3D[i] * 0.15 * axialResidualGain),
            );
          }
        } else if (id.startsWith('tail')) {
          const segIdx =
            id === 'tail_tip'
              ? 5
              : Math.max(0, Math.min(4, Number(id.replace(/\D+/g, '')) - 1));
          // Progressive traveling S-wave lag + zero longitudinal compression
          const lag = 0.22 + segIdx * 0.115;
          const cw = samplePhaseLag(activeCoil, 0.08 + segIdx * 0.04, i);
          const lw = samplePhaseLag(latWave, lag, i);
          pitch = isRun
            ? Math.max(-0.4, Math.min(0.4, (0.22 + segIdx * 0.02) * cw))
            : isWalkClip
              ? 0
              : Math.max(-0.4, Math.min(0.4, (0.18 + segIdx * 0.02) * cw * gaitScale));
          const tailSwayAmp = (2.6 + segIdx * 0.72) * tailLateralScale;
          // Base segment gently absorbs excess pelvis twist so tail exits pelvis smoothly along centerline
          const pelvisAbsorb = segIdx === 0 ? 1.8 * hindCounterWave[i] * lateralGaitScale : 0;
          const tipStraightenBias =
            id === 'tail_seg4' ? 0.45 : id === 'tail_seg5' ? -0.35 : id === 'tail_tip' ? -1.65 : 0;
          yaw = Math.max(
            -7.2,
            Math.min(
              7.2,
              tipStraightenBias +
                pelvisAbsorb +
                dYaw3D[i] * 0.18 * axialResidualGain -
                tailSwayAmp * lw,
            ),
          );
        } else if (id.startsWith('fore_')) {
          const isLeft = id.endsWith('_left');
          const sSign = isLeft ? -1.0 : 1.0;
          const s = (isLeft ? sFL[i] : sFR[i]) * foreStrideGain;
          const lift = (isLeft ? liftFL[i] : liftFR[i]) * gaitScale;
          const wPitch = isLeft ? wristFL[i] : wristFR[i];

          if (isGorillaPosture) {
            // Silverback Gorilla Wide-Rail Straight-Piston Forelimb Kinematics:
            // Keeps heavy bowed elbows & forearms tracking along wide parallel outer rails (X = +/-1.52 cells)
            // with coronal adduction cancelling outward elbow winging during deep posterior crutch-pull (s < 0).
            const posS = Math.max(0, s);
            const negS = Math.max(0, -s);
            const gorillaStrokeGain = isRun ? 1.12 : isTrotClip ? 0.98 : 0.88;
            const sg = s * gorillaStrokeGain;

            const yawUpper =
              sSign * foreRestSpread.upperOutDeg -
              sSign * (11.2 * posS - 8.2 * negS) +
              sSign * 1.1 * lift;
            const targetWorldYawLower =
              sSign * foreRestSpread.lowerWorldOutDeg +
              sSign * (2.6 * posS - 4.5 * negS + 0.8 * lift);
            const relYawLower = targetWorldYawLower - (thoraxYaw + yawUpper);
            const targetWorldYawPaw =
              sSign * foreRestSpread.pawWorldOutDeg +
              sSign * (1.2 * posS - 2.0 * negS - 1.2 * lift);
            const relYawPaw = targetWorldYawPaw - targetWorldYawLower;

            if (id.includes('_upper_')) {
              pitch = softAsymmetricPitch(sg, 36.0, 39.0, 38.5, 41.5);
              flap = node.isCoronalFlapHinge
                ? Math.min(28.0, 21.5 * negS + (isAerialPounce ? 12.0 : 6.5) * lift)
                : 0;
              yaw = Math.max(-24.0, Math.min(24.0, yawUpper));
            } else if (id.includes('_lower_')) {
              pitch = softAsymmetricPitch(sg, 38.0, 41.0, 40.5, 43.5) - 2.8 * lift;
              flap = node.isCoronalFlapHinge ? Math.min(14.0, 6.5 * negS + 3.0 * lift) : 0;
              yaw = Math.max(-28.0, Math.min(28.0, relYawLower));
            } else {
              pitch = softAsymmetricPitch(sg, 16.5, 15.5, 22.0, 20.5) - 4.5 * lift + wPitch * 0.03;
              yaw = Math.max(-16.0, Math.min(16.0, relYawPaw));
            }
          } else {
            // Shoulder humerus swing (-sSign * s > 0 CW on Left advances outward-angled elbow along +Z)
            // plus subtle outward rest bias so forearms clear the golden shoulder/neck ruff naturally.
            const yawUpper =
              sSign * foreRestSpread.upperOutDeg -
              sSign * (21.5 * (s >= 0 ? 1.02 * s : 0.96 * s)) +
              sSign * 1.8 * lift;
            // Slightly splayed forearm posture (~+10.6 deg net physical outward world angle at rest)
            // while preserving forward-tracking stability and zero cheek-horn pocket trapping.
            const targetWorldYawLower =
              sSign * foreRestSpread.lowerWorldOutDeg -
              sSign * (1.8 * Math.max(0, s) - 2.4 * Math.max(0, -s)) +
              sSign * 1.6 * lift;
            const relYawLower = targetWorldYawLower - (thoraxYaw + yawUpper);
            const targetWorldYawPaw =
              sSign * foreRestSpread.pawWorldOutDeg +
              sSign * (1.8 * Math.max(0, s) - 2.2 * lift);
            const relYawPaw = targetWorldYawPaw - targetWorldYawLower;

            if (id.includes('_upper_')) {
              pitch = softAsymmetricPitch(s, 26.5, 28.0, 23.0, 24.5);
              flap = node.isCoronalFlapHinge && isAerialPounce ? 12.0 * lift : 0;
              yaw = Math.max(-31.5, Math.min(31.5, yawUpper));
            } else if (id.includes('_lower_')) {
              pitch = softAsymmetricPitch(s, 28.5, 30.0, 25.0, 26.5) - 2.0 * lift;
              yaw = Math.max(-36.5, Math.min(36.5, relYawLower));
            } else {
              const curl = lift * Math.max(0, 1 - Math.max(0, s) * 0.85);
              const splay = lift * Math.max(0, s);
              pitch = Math.max(
                -8.0,
                Math.min(8.0, 6.5 * curl - 5.5 * splay + wPitch * 0.05),
              );
              yaw = Math.max(-18.0, Math.min(18.0, relYawPaw));
            }
          }
        } else if (id.startsWith('hind_')) {
          const isLeft = id.endsWith('_left');
          const sSign = isLeft ? -1.0 : 1.0;
          const s = (isLeft ? sHL[i] : sHR[i]) * hindStrideGain;
          const lift = (isLeft ? liftHL[i] : liftHR[i]) * gaitScale;
          const wPitch = isLeft ? wristHL[i] : wristHR[i];
          const tb = hindRestTuck.blend;

          if (isGorillaPosture) {
            // Gorilla Compact Inner-Rail Hindlimb Tuck & Vault:
            // Tracks tightly along narrow inner rails (X = +/-0.62 cells, inside wide forelimb rails)
            // with deep forward belly-tuck during forelimb crutch pull and zero sideways knee splay.
            const posS = Math.max(0, s);
            const negS = Math.max(0, -s);
            const gorillaHindGain = isRun ? 1.15 : isTrotClip ? 1.02 : 0.92;
            const sh = s * gorillaHindGain;

            const pelvisWorldYawApprox = -6.2 * hindCounterWave[i] * lateralGaitScale;
            const yawThigh =
              sSign * (hindRestTuck.thighRestTuckDeg + 0.6) -
              sSign * (7.2 * posS - 6.8 * negS) +
              sSign * 1.2 * lift;
            const targetWorldYawShin =
              -sSign * (3.8 + 6.8 * posS - 4.2 * negS + 1.2 * lift);
            const relYawShin = targetWorldYawShin - (pelvisWorldYawApprox + yawThigh);
            const targetWorldYawPaw =
              -sSign * (hindRestTuck.pawRestTurnInDeg + 6.5 * posS - 3.8 * negS + 1.5 * lift);
            const relYawPaw = targetWorldYawPaw - targetWorldYawShin;

            if (id.includes('_thigh_')) {
              pitch = softAsymmetricPitch(sh, 51.0, 53.5, 47.5, 49.5);
              flap = node.isCoronalFlapHinge
                ? hindRestTuck.thighBaseFlapDeg +
                  5.5 * posS +
                  (isAerialPounce ? 11.0 * lift : 2.5 * lift)
                : 0;
              yaw = Math.max(-34.0, Math.min(34.0, yawThigh));
            } else if (id.includes('_shin_')) {
              pitch = softAsymmetricPitch(sh, 53.0, 55.5, 49.5, 51.5);
              flap = node.isCoronalFlapHinge
                ? hindRestTuck.shinBaseFlapDeg + 4.0 * posS + 1.8 * lift
                : 0;
              yaw = Math.max(-36.0, Math.min(36.0, relYawShin));
            } else {
              pitch = Math.max(
                -11.5,
                Math.min(11.5, -8.5 * posS - 2.8 * lift + 3.0 * negS + wPitch * 0.03),
              );
              yaw = Math.max(-31.5, Math.min(31.5, relYawPaw));
            }
          } else {
            // Exact telescoping pelvis world yaw: thoraxYaw cancels across spine (1 - 0.42 - 0.35 - 0.23 = 0)
            const pelvisWorldYawApprox = -6.2 * hindCounterWave[i] * lateralGaitScale;
            const restThigh = sSign * hindRestTuck.thighRestTuckDeg;
            const swingThigh =
              -sSign *
                ((s >= 0 ? hindRestTuck.thighSwingFwdDeg * 1.04 : hindRestTuck.thighSwingAftDeg) *
                  s) +
              sSign * (1.5 * tb) * lift;
            const yawThigh = restThigh + swingThigh;

            // Parasagittal shin tracking: co-rotates inward on forward reach (s > 0) so paw can turn -41 deg
            // forward while keeping BOTH knee & ankle LBS relative twist <= 29 deg (zero fur collar V-pinch)
            const legacyYawShin =
              -sSign * (15.5 * Math.max(0, s) + 6.5 * Math.max(0, -s) + 2.5 * lift);
            const lupineYawShin =
              -sSign * (3.5 + 8.5 * Math.max(0, s) - 5.5 * Math.max(0, -s) + 1.5 * lift);
            const targetWorldYawShin = legacyYawShin * (1 - tb) + lupineYawShin * tb;
            const relYawShin = targetWorldYawShin - (pelvisWorldYawApprox + yawThigh);

            // Turn outward-fanned bind hindpaws toward North (+Z), adding extra inward turn on forward reach (s > 0)
            // to counter shin sagittal Z-foreshortening so claws stay pointed forward throughout the full stride
            const legacyYawPaw = -sSign * (10.5 * Math.max(0, s) - 15.0 * Math.max(0, -s));
            const lupineYawPaw =
              -sSign *
              (hindRestTuck.pawRestTurnInDeg +
                8.8 * Math.max(0, s) -
                5.0 * Math.max(0, -s) +
                2.0 * lift);
            const targetWorldYawPaw = legacyYawPaw * (1 - tb) + lupineYawPaw * tb;
            const relYawPaw = targetWorldYawPaw - targetWorldYawShin;

            if (id.includes('_thigh_')) {
              pitch = softAsymmetricPitch(
                s,
                28.0 + 13.0 * tb,
                29.5 + 6.5 * tb,
                30.0 + 12.0 * tb,
                31.5 + 6.0 * tb,
              );
              flap = node.isCoronalFlapHinge
                ? hindRestTuck.thighBaseFlapDeg +
                  3.0 * tb * Math.max(0, s) +
                  (isAerialPounce ? 11.0 * lift : 2.0 * tb * lift)
                : 0;
              yaw = Math.max(-35.0, Math.min(35.0, yawThigh));
            } else if (id.includes('_shin_')) {
              pitch = softAsymmetricPitch(
                s,
                31.0 + 11.0 * tb,
                32.5 + 4.5 * tb,
                33.5 + 12.0 * tb,
                35.0 + 5.0 * tb,
              );
              flap = node.isCoronalFlapHinge
                ? hindRestTuck.shinBaseFlapDeg + 2.2 * tb * Math.max(0, s) + 1.5 * tb * lift
                : 0;
              yaw = Math.max(-38.0, Math.min(38.0, relYawShin));
            } else {
              const kickExt = Math.max(0, -s);
              const aerialCurl = lift * Math.max(0, s + 0.25);
              const legacyPawPitch = -7.0 * kickExt + 6.0 * aerialCurl + wPitch * 0.05;
              // For caudal leaf paws (j0.y < -1 -> engine uH = -0.75 < 0) with North-pointing toes,
              // negative sagittalPitch yields kSag > 0, preserving full forward toe length on forward reach
              const lupinePawPitch =
                -7.5 * Math.max(0, s) - 3.0 * lift + 2.5 * kickExt + wPitch * 0.04;
              pitch = Math.max(
                -10.5,
                Math.min(10.5, legacyPawPitch * (1 - tb) + lupinePawPitch * tb),
              );
              yaw = Math.max(-31.5, Math.min(31.5, relYawPaw));
            }
          }
        }

        localAngles.push(yaw);
        localPitches.push(pitch);
        localFlaps.push(flap);
        rootOffsets.push(offset);
      }

      // Recompute exact 3D height sample for this node from its specific rawBone candidate
      const baseHeightSamples = dynHeight.perNodeSamples.get(id)!;
      const keyframes: Keyframe2D[] = [];
      let prevAngle = 0;

      for (let i = 0; i < nFrames; i++) {
        const f = clip.frames[i];
        const tick = roundNum(f.phase * clip.durationTicks, 4);
        const contAngle =
          i === 0 ? localAngles[i] : unwrapContinuousDeg(prevAngle, localAngles[i]);
        prevAngle = contAngle;

        const cBone = sampleNode3DBone(f, node.sourceSlot, rawCands);
        const curYM = roundNum(0.5 * (cBone.worldPos[1] + cBone.worldTailPos[1]), 4);
        const hs = baseHeightSamples[i];

        const kf: Keyframe2D = {
          tick,
          angle: roundNum(contAngle, 4),
          sagittalPitch: roundNum(localPitches[i], 4),
          height3dM: curYM,
          layerDelta: hs.layerDelta,
          dynamicLayerOffset: hs.dynamicLayerOffset,
          unityWorldY: hs.unityWorldY,
          aboveTorso: hs.aboveTorso,
          easing: clip.loop ? 'CatmullRom' : 'Linear',
        };
        if (rootOffsets[i]) kf.offset = rootOffsets[i];
        if (node.isCoronalFlapHinge) {
          kf.coronalFlap = roundNum(localFlaps[i], 4);
        }
        keyframes.push(kf);
      }

      if (clip.loop && keyframes.length >= 2) {
        const first = keyframes[0];
        const last = keyframes[keyframes.length - 1];
        last.angle = first.angle;
        last.sagittalPitch = first.sagittalPitch;
        last.height3dM = first.height3dM;
        last.layerDelta = first.layerDelta;
        last.dynamicLayerOffset = first.dynamicLayerOffset;
        last.unityWorldY = first.unityWorldY;
        last.aboveTorso = first.aboveTorso;
        if (first.offset) last.offset = [...first.offset];
        if (first.coronalFlap !== undefined) last.coronalFlap = first.coronalFlap;
      }

      return {
        nodeId: id,
        keyframes,
      };
    });

    animations2d.push({
      defName: `${animPrefix}_${clip.animId}`,
      animId: clip.animId,
      label: clip.animId,
      durationTicks: clip.durationTicks,
      loop: clip.loop,
      blendInTicks: 6,
      tracks,
    });
  }

  return { animations2d, clipHeightSummaries };
}

function buildNeutralPlaceholderAnim(
  defName: string,
  animId: string,
  nodes: RigNode2D[],
  loop: boolean,
): AnimDef2D {
  return {
    defName,
    animId,
    label: animId,
    durationTicks: 60,
    loop,
    blendInTicks: 6,
    tracks: nodes.map((n) => ({
      nodeId: n.nodeId,
      keyframes: [0, 60].map((tick) => ({
        tick,
        angle: 0,
        sagittalPitch: 0,
        coronalFlap: n.isCoronalFlapHinge ? 0 : undefined,
        height3dM: n.heightLayer.bindCentroidYM,
        layerDelta: 0,
        dynamicLayerOffset: n.layerOffset,
        unityWorldY: n.heightLayer.gcfStandingWorldY,
        aboveTorso: false,
        easing: 'Linear' as const,
      })),
    })),
  };
}

/**
 * Stages an isolated read-only content directory inside `outDir/lbs_stage`, runs offline
 * SkinnedMeshRuntime vertex deformation (`gameStarted = false`), and rasterizes GIF + contact sheet.
 */
export function stageAndRenderOfflineLbsGif(options: {
  jobId: string;
  outDir: string;
  parsedRig: ParsedExternalRig;
  animations2d: AnimDef2D[];
  externalSpec: ExternalTargetRigSpec;
}): Record<string, RenderedClipPreviewInfo> {
  const { jobId, outDir, parsedRig, animations2d, externalSpec } = options;
  const rigXmlDir = path.dirname(externalSpec.rigXmlPath);
  const inferredContentRoot = path.resolve(rigXmlDir, '..');
  const texRootDir = externalSpec.texRootDir
    ? path.resolve(PROJECT_ROOT, externalSpec.texRootDir)
    : path.join(inferredContentRoot, 'Textures');
  const exporterExe = externalSpec.offlineExporterExePath
    ? path.resolve(PROJECT_ROOT, externalSpec.offlineExporterExePath)
    : path.resolve(
        inferredContentRoot,
        '..',
        'Work',
        'production_v7',
        'ExternalPreview',
        'Exporter',
        'bin',
        'Release',
        'net10.0',
        'Exporter.exe',
      );

  const stageContentDir = path.join(outDir, 'lbs_stage', 'content');
  const stageDefsDir = path.join(stageContentDir, 'Defs');
  const stageTexDir = path.join(stageContentDir, 'Textures');
  const stageDataDir = path.join(outDir, 'lbs_stage', 'data');
  fs.mkdirSync(stageDefsDir, { recursive: true });
  fs.mkdirSync(stageDataDir, { recursive: true });

  // Copy texture subfolder read-only into isolated stage directory
  const firstTex = parsedRig.rig2d.nodes[0]?.texPath ?? '';
  const relSubfolder = path.dirname(firstTex);
  const srcSubTex = path.join(texRootDir, relSubfolder);
  const dstSubTex = path.join(stageTexDir, relSubfolder);
  fs.mkdirSync(dstSubTex, { recursive: true });
  fs.cpSync(srcSubTex, dstSubTex, { recursive: true, force: true });

  // Write original GiantRig XML and full required 5-slot Animations XML into isolated stageDefsDir
  fs.writeFileSync(
    path.join(stageDefsDir, 'GiantRig_Zinogre.xml'),
    parsedRig.rawXmlText,
    'utf-8',
  );

  const fullAnimList: AnimDef2D[] = [...animations2d];
  const existingIds = new Set(animations2d.map((a) => a.animId));
  for (const reqSlot of ['Idle', 'Walk', 'Run', 'Death', 'Downed']) {
    if (!existingIds.has(reqSlot)) {
      fullAnimList.push(
        buildNeutralPlaceholderAnim(
          `${parsedRig.animPrefix}_${reqSlot}`,
          reqSlot,
          parsedRig.rig2d.nodes,
          reqSlot !== 'Death',
        ),
      );
    }
  }
  fs.writeFileSync(
    path.join(stageDefsDir, 'Animations_Zinogre.xml'),
    serializeGiantAnimDefsXml(fullAnimList),
    'utf-8',
  );

  const targetClips =
    externalSpec.renderClips && externalSpec.renderClips.length > 0
      ? externalSpec.renderClips
      : animations2d.map((a) => a.animId);

  for (const clipName of targetClips) {
    execFileSync(exporterExe, [stageContentDir, stageDataDir, clipName], {
      cwd: path.dirname(exporterExe),
      stdio: 'pipe',
    });
  }

  const renderScript = path.join(PROJECT_ROOT, 'tools', 'render_lbs_gif.py');
  execFileSync(
    'python',
    [
      renderScript,
      '--data-dir',
      stageDataDir,
      '--tex-root',
      stageTexDir,
      '--out-dir',
      outDir,
      '--prefix',
      jobId,
      '--clips',
      ...targetClips,
    ],
    {
      cwd: PROJECT_ROOT,
      stdio: 'pipe',
    },
  );

  const manifestRaw = fs.readFileSync(
    path.join(outDir, 'lbs_render_manifest.json'),
    'utf-8',
  );
  return JSON.parse(manifestRaw) as Record<string, RenderedClipPreviewInfo>;
}
