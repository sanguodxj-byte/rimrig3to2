import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../rig3d/assetRegistry.js';
import type { SolvedBindLayerMap } from './heightLayerSolver.js';
import type { CanonicalSlot3D, SampledFrame3D } from '../types/rig3d.js';
import type { JobSpec, RigNode2D } from '../types/rig2d.js';

export interface TopDownPoint {
  xCells: number;
  zCells: number;
  altitudeCells: number;
}

export interface MappingNodeTemplate {
  nodeId: string;
  parentId: string | null;
  role: string;
  sourceSlot: CanonicalSlot3D;
  layerOffset: number;
  isLocomotionDrivePart: boolean;
  isCoronalFlapHinge: boolean;
  contributesToCollision: boolean;
}

export interface MappingProfileTemplate {
  profileId: string;
  facing: 'North';
  silhouetteLayerOffset: number;
  nodes: MappingNodeTemplate[];
  skinnedMeshGroups: Array<{
    meshId: string;
    anchorBoneId: string;
    layerOffset: number;
    memberBoneIds: string[];
  }>;
}

export function loadQuadrupedMappingProfile(): MappingProfileTemplate {
  const raw = fs.readFileSync(
    path.join(PROJECT_ROOT, 'presets', 'mapping_profiles', 'quadruped_topdown_2d.json'),
    'utf-8',
  );
  return JSON.parse(raw) as MappingProfileTemplate;
}

export function roundNum(val: number, decimals = 6): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(val * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Converts a 3D canonical world point (+X=Left when chiralitySign=1, +Y=Up, +Z=North Forward)
 * into RimWorld left-handed top-down cell coordinates (+X=East/Right, +Z=North/Forward, +Alt=Up).
 */
export function project3DPointToTopDown(
  pos3d: [number, number, number],
  chiralitySign: 1 | -1,
  metersPerCell: number,
): TopDownPoint {
  const mpc = Math.max(1e-4, metersPerCell);
  return {
    xCells: (-chiralitySign * pos3d[0]) / mpc,
    zCells: pos3d[2] / mpc,
    altitudeCells: pos3d[1] / mpc,
  };
}

/**
 * Projects the 3D bind frame onto a complete RimWorld top-down 2D node hierarchy
 * using solved 3D-height-to-2D-layer offsets, strict 1:1 drawSize (sx === sy),
 * and exact parent-to-child pixel socket coordinates.
 */
export function buildTopDownNodes2D(
  bindFrame: SampledFrame3D,
  chiralitySign: 1 | -1,
  spec: JobSpec,
  profile: MappingProfileTemplate,
  solvedLayers: SolvedBindLayerMap,
): RigNode2D[] {
  const { metersPerCell, textureResolution, axialDrawSizeCells, limbDrawSizeCells } =
    spec.projection;
  const texFolder = (spec.texFolderPath ?? `Things/Pawn/Animal/${spec.defName}`).replace(
    /\/+$/,
    '',
  );

  const thoraxAnchor = project3DPointToTopDown(
    bindFrame.joints.q_thorax.worldPos,
    chiralitySign,
    metersPerCell,
  );

  const projectedByNodeId = new Map<
    string,
    { pivot: TopDownPoint; tip: TopDownPoint; drawSizeScalar: number; pivotPixel: [number, number] }
  >();

  for (const tmpl of profile.nodes) {
    const joint = bindFrame.joints[tmpl.sourceSlot];
    const pRaw = project3DPointToTopDown(joint.worldPos, chiralitySign, metersPerCell);
    const tRaw = project3DPointToTopDown(joint.worldTailPos, chiralitySign, metersPerCell);

    const pivot: TopDownPoint = {
      xCells: pRaw.xCells - thoraxAnchor.xCells,
      zCells: pRaw.zCells - thoraxAnchor.zCells,
      altitudeCells: pRaw.altitudeCells,
    };
    const tip: TopDownPoint = {
      xCells: tRaw.xCells - thoraxAnchor.xCells,
      zCells: tRaw.zCells - thoraxAnchor.zCells,
      altitudeCells: tRaw.altitudeCells,
    };

    const isLimb = tmpl.role.startsWith('forelimb') || tmpl.role.startsWith('hindlimb');
    const drawSizeScalar = roundNum(isLimb ? limbDrawSizeCells : axialDrawSizeCells, 6);
    const halfPx = textureResolution * 0.5;

    projectedByNodeId.set(tmpl.nodeId, {
      pivot,
      tip,
      drawSizeScalar,
      pivotPixel: [halfPx, halfPx],
    });
  }

  const outNodes: RigNode2D[] = [];
  for (const tmpl of profile.nodes) {
    const cur = projectedByNodeId.get(tmpl.nodeId)!;
    let parentSocketPixel: [number, number] | null = null;

    if (tmpl.parentId) {
      const parentData = projectedByNodeId.get(tmpl.parentId);
      if (parentData) {
        const parentPpc = textureResolution / parentData.drawSizeScalar;
        const dxCells = cur.pivot.xCells - parentData.pivot.xCells;
        const dzCells = cur.pivot.zCells - parentData.pivot.zCells;
        parentSocketPixel = [
          roundNum(parentData.pivotPixel[0] + dxCells * parentPpc, 4),
          roundNum(parentData.pivotPixel[1] - dzCells * parentPpc, 4),
        ];
      }
    }

    const dropRaw = Math.abs(cur.pivot.altitudeCells - cur.tip.altitudeCells);
    const sagittalDropCells = roundNum(Math.min(2.2, Math.max(0.08, dropRaw)), 4);
    const heightLayer = solvedLayers.nodeLayers.get(tmpl.nodeId)!;

    outNodes.push({
      nodeId: tmpl.nodeId,
      parentId: tmpl.parentId,
      role: tmpl.role,
      sourceSlot: tmpl.sourceSlot,
      texPath: `${texFolder}/${tmpl.nodeId}`,
      silhouetteTexPath: `${texFolder}/${tmpl.nodeId}_Sil`,
      silhouetteLayerOffset: solvedLayers.silhouetteLayerOffset,
      textureResolution,
      drawSize: [cur.drawSizeScalar, cur.drawSizeScalar],
      pivotPixel: cur.pivotPixel,
      parentSocketPixel,
      worldBindPivotXZ: [roundNum(cur.pivot.xCells, 6), roundNum(cur.pivot.zCells, 6)],
      worldBindTipXZ: [roundNum(cur.tip.xCells, 6), roundNum(cur.tip.zCells, 6)],
      altitudeCells: roundNum(cur.pivot.altitudeCells, 6),
      sagittalDropCells,
      baseAngle: 0,
      layerOffset: heightLayer.dorsalLayerOffset,
      heightLayer,
      isLocomotionDrivePart: tmpl.isLocomotionDrivePart,
      isCoronalFlapHinge: tmpl.isCoronalFlapHinge,
      contributesToCollision: tmpl.contributesToCollision,
    });
  }

  return outNodes;
}
