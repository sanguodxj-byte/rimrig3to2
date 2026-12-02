import * as THREE from 'three';
import { project3DPointToTopDown, roundNum } from './topDownProjector.js';
import { evaluateClipDynamicHeightLayers } from './heightLayerSolver.js';
import type { SampledClip3D, SampledFrame3D } from '../types/rig3d.js';
import type {
  AnimDef2D,
  AnimTrack2D,
  ClipHeightLayerSummary2D,
  Keyframe2D,
  RigNode2D,
} from '../types/rig2d.js';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

export function wrapDeg180(deg: number): number {
  let d = (((deg + 180) % 360) + 360) % 360 - 180;
  if (Object.is(d, -0)) d = 0;
  return d;
}

export function unwrapContinuousDeg(prevDeg: number, nextWrappedDeg: number): number {
  const delta = wrapDeg180(nextWrappedDeg - prevDeg);
  return prevDeg + delta;
}

/**
 * Singularity-free Swing-Twist decomposition of 3D world rotation delta `qDelta = qCur * inv(qBind)`
 * around the vertical Y axis:
 * - Twist around +Y (`2 * atan2(qDelta.y, qDelta.w)`) extracts pure horizontal top-down yaw with
 *   ZERO gimbal flips at +/-90 deg sagittal pitch (Jump/Rear) AND +/-90 deg coronal roll (Death collapse).
 * - Remaining swing quaternion `qSwing = inv(qTwistY) * qDelta` yields pure sagittal pitch & coronal flap.
 */
function extractQuatDeltaAngles(
  bindQuat: [number, number, number, number],
  curQuat: [number, number, number, number],
  chiralitySign: 1 | -1,
): { yawRwDeg: number; sagittalPitchDeg: number; coronalFlapDeg: number } {
  const qBind = new THREE.Quaternion(bindQuat[0], bindQuat[1], bindQuat[2], bindQuat[3]);
  const qCur = new THREE.Quaternion(curQuat[0], curQuat[1], curQuat[2], curQuat[3]);
  if (qBind.dot(qCur) < 0) {
    qCur.set(-qCur.x, -qCur.y, -qCur.z, -qCur.w);
  }
  const qDelta = qCur.clone().multiply(qBind.clone().invert()).normalize();
  if (qDelta.w < 0) {
    qDelta.set(-qDelta.x, -qDelta.y, -qDelta.z, -qDelta.w);
  }

  // Twist around vertical axis (0, 1, 0)
  const twistLen = Math.hypot(qDelta.y, qDelta.w);
  const yawThreeRad = twistLen > 1e-6 ? 2 * Math.atan2(qDelta.y, qDelta.w) : 0;
  const yawRwDeg = wrapDeg180(-chiralitySign * yawThreeRad * RAD2DEG);

  // Swing residual = inv(qTwistY) * qDelta
  const qTwistInv = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    -yawThreeRad,
  );
  const qSwing = qTwistInv.multiply(qDelta).normalize();
  if (qSwing.w < 0) {
    qSwing.set(-qSwing.x, -qSwing.y, -qSwing.z, -qSwing.w);
  }

  const sagittalPitchDeg = Math.max(
    -85,
    Math.min(85, -2 * Math.atan2(qSwing.x, Math.max(1e-5, qSwing.w)) * RAD2DEG),
  );
  const coronalFlapDeg = Math.max(
    -75,
    Math.min(75, chiralitySign * 2 * Math.atan2(qSwing.z, Math.max(1e-5, qSwing.w)) * RAD2DEG),
  );

  return { yawRwDeg, sagittalPitchDeg, coronalFlapDeg };
}

/**
 * Solves RimWorld top-down 2D animation keyframes (angle, offset, sagittalPitch, coronalFlap)
 * AND couples dynamic per-keyframe 3D height -> 2D layer height & 5-Band entity altitude.
 */
export function solveAnimations3DTo2D(options: {
  defName: string;
  bindFrame: SampledFrame3D;
  clips3d: SampledClip3D[];
  nodes2d: RigNode2D[];
  chiralitySign: 1 | -1;
  metersPerCell: number;
  normalizedHeightM: number;
  layersPerMeter: number;
  silhouetteLayerOffset: number;
  cameraTiltDeg: number;
}): {
  animations2d: AnimDef2D[];
  clipHeightSummaries: ClipHeightLayerSummary2D[];
} {
  const {
    defName,
    bindFrame,
    clips3d,
    nodes2d,
    chiralitySign,
    metersPerCell,
    normalizedHeightM,
    layersPerMeter,
    silhouetteLayerOffset,
    cameraTiltDeg,
  } = options;
  const nodeById = new Map(nodes2d.map((n) => [n.nodeId, n]));
  const bindThorax = project3DPointToTopDown(
    bindFrame.joints.q_thorax.worldPos,
    chiralitySign,
    metersPerCell,
  );

  const animations2d: AnimDef2D[] = [];
  const clipHeightSummaries: ClipHeightLayerSummary2D[] = [];

  for (const clip of clips3d) {
    const dynHeight = evaluateClipDynamicHeightLayers({
      clip,
      defName,
      nodes2d,
      normalizedHeightM,
      metersPerCell,
      layersPerMeter,
      silhouetteLayerOffset,
      cameraTiltDeg,
    });
    clipHeightSummaries.push(dynHeight.summary);

    const worldYawPerNodePerFrame = new Map<string, number[]>();
    const pitchPerNodePerFrame = new Map<string, number[]>();
    const flapPerNodePerFrame = new Map<string, number[]>();
    const pivotPerNodePerFrame = new Map<string, Array<[number, number]>>();

    for (const node of nodes2d) {
      const bindJoint = bindFrame.joints[node.sourceSlot];
      const bPivot = project3DPointToTopDown(bindJoint.worldPos, chiralitySign, metersPerCell);
      const bTip = project3DPointToTopDown(bindJoint.worldTailPos, chiralitySign, metersPerCell);
      const bDy = bTip.altitudeCells - bPivot.altitudeCells;
      const bDz = bTip.zCells - bPivot.zCells;
      const bindSagAngle = Math.atan2(bDy, Math.abs(bDz) + 1e-4) * RAD2DEG;

      const yaws: number[] = [];
      const pitches: number[] = [];
      const flaps: number[] = [];
      const pivots: Array<[number, number]> = [];

      for (const frame of clip.frames) {
        const curJoint = frame.joints[node.sourceSlot];
        const cPivot = project3DPointToTopDown(curJoint.worldPos, chiralitySign, metersPerCell);
        const cTip = project3DPointToTopDown(curJoint.worldTailPos, chiralitySign, metersPerCell);

        const qAngles = extractQuatDeltaAngles(
          bindJoint.worldQuat,
          curJoint.worldQuat,
          chiralitySign,
        );

        let worldYawDeg = qAngles.yawRwDeg;
        if (node.isLocomotionDrivePart) {
          worldYawDeg = Math.max(-35, Math.min(35, worldYawDeg * 0.45));
        }

        const cDy = cTip.altitudeCells - cPivot.altitudeCells;
        const cDz = cTip.zCells - cPivot.zCells;
        const curSagAngle = Math.atan2(cDy, Math.abs(cDz) + 1e-4) * RAD2DEG;
        const segPitch = node.isLocomotionDrivePart
          ? Math.max(
              -85,
              Math.min(
                85,
                Math.asin(
                  Math.max(
                    -1,
                    Math.min(1, (cDz - bDz) / Math.max(0.12, Math.hypot(bDy, bDz))),
                  ),
                ) *
                  (1 / DEG2RAD),
              ),
            )
          : Math.max(
              -85,
              Math.min(
                85,
                wrapDeg180(curSagAngle - bindSagAngle) * 0.5 +
                  qAngles.sagittalPitchDeg * 0.5,
              ),
            );

        yaws.push(worldYawDeg);
        pitches.push(segPitch);
        flaps.push(node.isCoronalFlapHinge ? qAngles.coronalFlapDeg : 0);
        pivots.push([
          cPivot.xCells - bindThorax.xCells,
          cPivot.zCells - bindThorax.zCells,
        ]);
      }

      worldYawPerNodePerFrame.set(node.nodeId, yaws);
      pitchPerNodePerFrame.set(node.nodeId, pitches);
      flapPerNodePerFrame.set(node.nodeId, flaps);
      pivotPerNodePerFrame.set(node.nodeId, pivots);
    }

    const tracks: AnimTrack2D[] = nodes2d.map((node) => {
      const myWorldYaws = worldYawPerNodePerFrame.get(node.nodeId)!;
      const parentWorldYaws = node.parentId
        ? worldYawPerNodePerFrame.get(node.parentId)!
        : null;
      const myPitches = pitchPerNodePerFrame.get(node.nodeId)!;
      const myFlaps = flapPerNodePerFrame.get(node.nodeId)!;
      const myPivots = pivotPerNodePerFrame.get(node.nodeId)!;
      const parentPivots = node.parentId
        ? pivotPerNodePerFrame.get(node.parentId)!
        : null;
      const parentNode = node.parentId ? nodeById.get(node.parentId) ?? null : null;
      const heightSamples = dynHeight.perNodeSamples.get(node.nodeId)!;

      const keyframes: Keyframe2D[] = [];
      let prevAngle = 0;

      for (let i = 0; i < clip.frames.length; i++) {
        const frame = clip.frames[i];
        const tick = roundNum(frame.phase * clip.durationTicks, 4);
        const rawLocalYaw = parentWorldYaws
          ? wrapDeg180(myWorldYaws[i] - parentWorldYaws[i])
          : myWorldYaws[i];
        const continuousAngle =
          i === 0 ? rawLocalYaw : unwrapContinuousDeg(prevAngle, rawLocalYaw);
        prevAngle = continuousAngle;

        let offset: [number, number] | undefined;
        if (!node.parentId) {
          const ox = roundNum(myPivots[i][0] - node.worldBindPivotXZ[0], 5);
          const oz = roundNum(
            myPivots[i][1] -
              node.worldBindPivotXZ[1] +
              dynHeight.summary.frames[i].airborneVisualLiftCellsZ,
            5,
          );
          offset = [ox, oz];
        } else if (
          parentPivots &&
          parentNode &&
          (node.nodeId === 'fore_upper_left' ||
            node.nodeId === 'fore_upper_right' ||
            node.nodeId === 'hind_thigh_left' ||
            node.nodeId === 'hind_thigh_right')
        ) {
          const bindRelX = node.worldBindPivotXZ[0] - parentNode.worldBindPivotXZ[0];
          const bindRelZ = node.worldBindPivotXZ[1] - parentNode.worldBindPivotXZ[1];
          const curRelX = myPivots[i][0] - parentPivots[i][0];
          const curRelZ = myPivots[i][1] - parentPivots[i][1];
          offset = [roundNum(curRelX - bindRelX, 5), roundNum(curRelZ - bindRelZ, 5)];
        }

        const hs = heightSamples[i];
        const kf: Keyframe2D = {
          tick,
          angle: roundNum(continuousAngle, 4),
          sagittalPitch: roundNum(myPitches[i], 4),
          height3dM: hs.height3dM,
          layerDelta: hs.layerDelta,
          dynamicLayerOffset: hs.dynamicLayerOffset,
          unityWorldY: hs.unityWorldY,
          aboveTorso: hs.aboveTorso,
          easing: clip.loop ? 'CatmullRom' : 'Linear',
        };
        if (offset) kf.offset = offset;
        if (node.isCoronalFlapHinge) {
          kf.coronalFlap = roundNum(myFlaps[i], 4);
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
        nodeId: node.nodeId,
        keyframes,
      };
    });

    animations2d.push({
      defName: `${defName}_Anim_${clip.animId}`,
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
