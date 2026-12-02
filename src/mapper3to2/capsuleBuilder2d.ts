import { roundNum, type MappingProfileTemplate } from './topDownProjector.js';
import type { SolvedBindLayerMap } from './heightLayerSolver.js';
import type { SampledFrame3D } from '../types/rig3d.js';
import type { Capsule2D, RigNode2D, SkinnedMesh2D } from '../types/rig2d.js';

/**
 * Generates top-down 2D LBS skinning meshes and bone capsules (Axial, Fore_left/right, Hind_left/right)
 * using solved 3D-elevation mesh layer stratification and symmetric silhouette underlay offsets.
 */
export function buildSkinnedMeshes2D(options: {
  defName: string;
  texFolderPath?: string;
  bindFrame: SampledFrame3D;
  nodes2d: RigNode2D[];
  profile: MappingProfileTemplate;
  metersPerCell: number;
  solvedLayers: SolvedBindLayerMap;
}): SkinnedMesh2D[] {
  const {
    defName,
    texFolderPath,
    bindFrame,
    nodes2d,
    profile,
    metersPerCell,
    solvedLayers,
  } = options;
  const nodeById = new Map(nodes2d.map((n) => [n.nodeId, n]));
  const texFolder = (texFolderPath ?? `Things/Pawn/Animal/${defName}`).replace(/\/+$/, '');
  const mpc = Math.max(1e-4, metersPerCell);

  return profile.skinnedMeshGroups.map((group) => {
    const capsules: Capsule2D[] = [];
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;

    for (const boneId of group.memberBoneIds) {
      const node = nodeById.get(boneId);
      if (!node) continue;
      const j3d = bindFrame.joints[node.sourceSlot];
      const radiusCells = roundNum(
        Math.max(0.12, (j3d.radiusM / mpc) * 1.15),
        4,
      );

      let endX = node.worldBindTipXZ[0];
      let endZ = node.worldBindTipXZ[1];
      if (Math.hypot(endX - node.worldBindPivotXZ[0], endZ - node.worldBindPivotXZ[1]) < 0.08) {
        const signZ = node.role === 'tail' ? -1 : 1;
        endZ = roundNum(node.worldBindPivotXZ[1] + signZ * 0.14, 6);
      }

      capsules.push({
        boneId: node.nodeId,
        startXZ: [...node.worldBindPivotXZ],
        endXZ: [roundNum(endX, 6), roundNum(endZ, 6)],
        radius: radiusCells,
        weightMultiplier: node.nodeId === 'skull' || node.nodeId.includes('paw') ? 1.2 : 1.05,
      });

      for (const [px, pz] of [node.worldBindPivotXZ, [endX, endZ] as [number, number]]) {
        if (px - radiusCells < minX) minX = px - radiusCells;
        if (px + radiusCells > maxX) maxX = px + radiusCells;
        if (pz - radiusCells < minZ) minZ = pz - radiusCells;
        if (pz + radiusCells > maxZ) maxZ = pz + radiusCells;
      }
    }

    const solvedMesh = solvedLayers.meshLayers.get(group.meshId);
    const pad = 0.15;

    return {
      meshId: group.meshId,
      texPath: `${texFolder}/${group.meshId}`,
      silhouetteTexPath: `${texFolder}/${group.meshId}_Sil`,
      silhouetteLayerOffset: solvedLayers.silhouetteLayerOffset,
      glowLayerOffset: solvedMesh?.glowLayerOffset ?? 0.05,
      anchorBoneId: group.anchorBoneId,
      worldMinXZ: [roundNum(minX - pad, 6), roundNum(minZ - pad, 6)],
      worldMaxXZ: [roundNum(maxX + pad, 6), roundNum(maxZ + pad, 6)],
      layerOffset: solvedMesh?.layerOffset ?? group.layerOffset,
      meanMemberHeightM: solvedMesh?.meanMemberHeightM ?? 0,
      vanillaPawnWorldY: solvedMesh?.vanillaPawnWorldY ?? 8.414634,
      gcfStandingWorldY: solvedMesh?.gcfStandingWorldY ?? 8.4305,
      subdivisionsX: 36,
      subdivisionsY: group.meshId === 'Axial' ? 96 : 64,
      weightSharpness: 3.6,
      maxInfluences: 4,
      memberBoneIds: [...group.memberBoneIds],
      capsules,
    };
  });
}
