import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  PROJECT_ROOT,
  computeDynamicGroundLift,
  computeGroundedNormalization,
  isCyclicQuadClipName,
  loadAssetCatalog,
  pickGroundedClipName,
  resolveAnimalEntry,
  retargetPositionTrackValuesToRest,
  sanitizeQuaternionTrackValues,
} from './assetRegistry.js';
import { resolveCanonicalBoneSlots } from './semanticBoneResolver.js';
import type {
  BundledAssetId,
  CanonicalSlot3D,
  RawSampledBone3D,
  SampledClip3D,
  SampledFrame3D,
  SampledJoint3D,
  Solved3DRigSequence,
} from '../types/rig3d.js';
import type { ClipRequestSpec } from '../types/rig2d.js';

let loaderPromise: Promise<GLTFLoader> | null = null;

async function getHeadlessGltfLoader(): Promise<GLTFLoader> {
  if (!loaderPromise) {
    (globalThis as Record<string, unknown>).self = globalThis;
    loaderPromise = MeshoptDecoder.ready.then(() => {
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      return loader;
    });
  }
  return loaderPromise;
}

async function parseGlbFile(filePath: string): Promise<GLTF> {
  const loader = await getHeadlessGltfLoader();
  const buf = fs.readFileSync(filePath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise<GLTF>((resolve, reject) => {
    loader.parse(ab, '', resolve, reject);
  });
}

function sanitizeClipForHeadlessRig(
  rawClip: THREE.AnimationClip,
  isExternalTemplateClip: boolean,
  boneByName: Map<string, THREE.Bone>,
): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];

  for (const track of rawClip.tracks) {
    const isStandard = track.values.length === track.times.length * track.getValueSize();
    if (!isStandard) {
      tracks.push(track.clone());
      continue;
    }
    if (isExternalTemplateClip) {
      if (track.name.endsWith('.scale')) continue;
      if (track.name.endsWith('.position')) {
        const dotIdx = track.name.lastIndexOf('.');
        const nodeName = dotIdx >= 0 ? track.name.slice(0, dotIdx) : '';
        if (!/^(hips|pelvis)$/i.test(nodeName)) continue;
        const b = boneByName.get(nodeName);
        const restPos: [number, number, number] = b
          ? [b.position.x, b.position.y, b.position.z]
          : [0, 0, 0];
        tracks.push(
          new THREE.VectorKeyframeTrack(
            track.name,
            new Float32Array(track.times),
            retargetPositionTrackValuesToRest(track.values, restPos),
          ),
        );
        continue;
      }
    }
    if (track.name.endsWith('.quaternion')) {
      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          track.name,
          new Float32Array(track.times),
          sanitizeQuaternionTrackValues(track.values),
        ),
      );
    } else {
      const cloned = track.clone();
      cloned.setInterpolation(THREE.InterpolateLinear);
      tracks.push(cloned);
    }
  }

  const out = new THREE.AnimationClip(rawClip.name, -1, tracks);
  out.resetDuration();
  return out;
}

function computeSkeletonBounds(
  root: THREE.Object3D,
  bones: THREE.Object3D[],
): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();

  for (const b of bones) {
    b.getWorldPosition(pt);
    box.expandByPoint(pt);
  }
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-0.4, 0, -0.6), new THREE.Vector3(0.4, 0.9, 0.6));
  }
  return box;
}

export async function sampleGlbRigSequence(options: {
  assetId?: BundledAssetId;
  customGlbPath?: string;
  targetHeightM?: number;
  clips: ClipRequestSpec[];
}): Promise<Solved3DRigSequence> {
  const catalog = loadAssetCatalog();
  const entry = options.customGlbPath
    ? null
    : resolveAnimalEntry(options.assetId ?? 'quaternius_wolf');
  const glbPath = options.customGlbPath
    ? path.resolve(PROJECT_ROOT, options.customGlbPath)
    : path.join(PROJECT_ROOT, entry!.file);
  const targetHeightM = options.targetHeightM ?? entry?.targetHeightM ?? 0.9;

  const mainGltf = await parseGlbFile(glbPath);
  const modelRoot = SkeletonUtils.clone(mainGltf.scene);

  const boneSet = new Set<THREE.Bone>();
  modelRoot.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) boneSet.add(obj as THREE.Bone);
  });
  if (boneSet.size === 0) {
    modelRoot.traverse((obj) => {
      if (obj !== modelRoot && obj.name) boneSet.add(obj as THREE.Bone);
    });
  }

  const bones = Array.from(boneSet);
  const boneByName = new Map<string, THREE.Bone>();
  const restTransforms = bones.map((b) => {
    if (b.name && !boneByName.has(b.name)) boneByName.set(b.name, b);
    return {
      bone: b,
      pos: b.position.clone(),
      quat: b.quaternion.clone(),
      scale: b.scale.clone(),
    };
  });
  const restoreRest = () => {
    for (const r of restTransforms) {
      r.bone.position.copy(r.pos);
      r.bone.quaternion.copy(r.quat);
      r.bone.scale.copy(r.scale);
    }
  };

  const resolvedMap = resolveCanonicalBoneSlots(bones.map((b) => b.name));

  const rawClipList: Array<{ clip: THREE.AnimationClip; external: boolean }> =
    mainGltf.animations.map((c) => ({ clip: c.clone(), external: false }));

  if (entry?.usesExternalM2mClips) {
    for (const ext of catalog.externalAnimations) {
      const animGltf = await parseGlbFile(path.join(PROJECT_ROOT, ext.file));
      for (const rc of animGltf.animations) {
        const cloned = rc.clone();
        if (!cloned.name || cloned.name === 'Anim_0') cloned.name = ext.clipName;
        rawClipList.push({ clip: cloned, external: true });
      }
    }
  }

  const mixer = new THREE.AnimationMixer(modelRoot);
  const sanitizedClips = rawClipList.map((s) =>
    sanitizeClipForHeadlessRig(s.clip, s.external, boneByName),
  );
  const clipByName = new Map(sanitizedClips.map((c) => [c.name, c]));
  const availableNames = sanitizedClips.map((c) => c.name);

  const standingName = pickGroundedClipName(availableNames, entry?.defaultClip);
  if (standingName && clipByName.has(standingName)) {
    restoreRest();
    const act = mixer.clipAction(clipByName.get(standingName)!);
    act.play();
    act.time = 0;
    mixer.update(0);
  }
  modelRoot.updateMatrixWorld(true);

  const headBone = boneByName.get(resolvedMap.slots.q_head);
  const pelvisBone = boneByName.get(resolvedMap.slots.q_pelvis);
  if (headBone && pelvisBone) {
    const hPos = new THREE.Vector3();
    const pPos = new THREE.Vector3();
    headBone.getWorldPosition(hPos);
    pelvisBone.getWorldPosition(pPos);
    const dx = hPos.x - pPos.x;
    const dz = hPos.z - pPos.z;
    if (Math.hypot(dx, dz) > 1e-4) {
      const yaw = Math.atan2(dx, dz);
      const snapped = Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(snapped) > 0.01) {
        modelRoot.rotation.y -= snapped;
        modelRoot.updateMatrixWorld(true);
      }
    }
  }

  const rawBox = computeSkeletonBounds(modelRoot, bones);
  const norm = computeGroundedNormalization(
    [rawBox.min.x, rawBox.min.y, rawBox.min.z],
    [rawBox.max.x, rawBox.max.y, rawBox.max.z],
    targetHeightM,
  );
  mixer.stopAllAction();

  const worldRoot = new THREE.Group();
  const groundLiftGroup = new THREE.Group();
  const normalizedWrapper = new THREE.Group();
  normalizedWrapper.scale.setScalar(norm.scale);
  normalizedWrapper.position.set(norm.offsetX, norm.offsetY, norm.offsetZ);
  normalizedWrapper.add(modelRoot);
  groundLiftGroup.add(normalizedWrapper);
  worldRoot.add(groundLiftGroup);
  worldRoot.updateMatrixWorld(true);

  const extractCurrentFrame = (phase: number): SampledFrame3D => {
    worldRoot.updateMatrixWorld(true);
    const box = computeSkeletonBounds(worldRoot, bones);
    const joints = {} as Record<CanonicalSlot3D, SampledJoint3D>;
    const rawBones: Record<string, RawSampledBone3D> = {};
    const vPos = new THREE.Vector3();
    const vChild = new THREE.Vector3();
    const qWorld = new THREE.Quaternion();

    for (const b of bones) {
      if (!b.name || rawBones[b.name]) continue;
      b.getWorldPosition(vPos);
      b.getWorldQuaternion(qWorld);
      const firstBoneChild = b.children.find((ch) => (ch as THREE.Bone).isBone);
      if (firstBoneChild) {
        firstBoneChild.getWorldPosition(vChild);
      } else {
        const dir = new THREE.Vector3(0, 0, norm.normalizedHeightM * 0.1).applyQuaternion(qWorld);
        vChild.copy(vPos).add(dir);
      }
      rawBones[b.name] = {
        boneName: b.name,
        worldPos: [vPos.x, vPos.y, vPos.z],
        worldTailPos: [vChild.x, vChild.y, vChild.z],
        worldQuat: [qWorld.x, qWorld.y, qWorld.z, qWorld.w],
      };
    }

    for (const [slot, boneName] of Object.entries(resolvedMap.slots) as Array<
      [CanonicalSlot3D, string]
    >) {
      const b = boneByName.get(boneName) ?? bones[0];
      b.getWorldPosition(vPos);
      b.getWorldQuaternion(qWorld);

      const firstBoneChild = b.children.find((ch) => (ch as THREE.Bone).isBone);
      if (firstBoneChild) {
        firstBoneChild.getWorldPosition(vChild);
      } else {
        const dir = new THREE.Vector3(0, 0, norm.normalizedHeightM * 0.12).applyQuaternion(qWorld);
        vChild.copy(vPos).add(dir);
      }

      const isAxial = /^q_(root|pelvis|lumbar|thorax|cervical|head)$/.test(slot);
      const radiusM = isAxial
        ? norm.normalizedHeightM * 0.14
        : norm.normalizedHeightM * 0.075;

      joints[slot] = {
        slot,
        boneName: b.name || slot,
        worldPos: [vPos.x, vPos.y, vPos.z],
        worldTailPos: [vChild.x, vChild.y, vPos.z === vChild.z ? vChild.z : vChild.z],
        worldQuat: [qWorld.x, qWorld.y, qWorld.z, qWorld.w],
        radiusM,
      };
    }

    return {
      phase,
      minJointY: box.min.y,
      rootPos: [...joints.q_pelvis.worldPos],
      joints,
      rawBones,
    };
  };

  groundLiftGroup.position.y = 0;
  if (standingName && clipByName.has(standingName)) {
    mixer.stopAllAction();
    restoreRest();
    const act = mixer.clipAction(clipByName.get(standingName)!);
    act.play();
    act.time = 0;
    mixer.update(0);
  }
  const bindFrame = extractCurrentFrame(0);

  const leftX =
    bindFrame.joints.q_humerusL.worldPos[0] + bindFrame.joints.q_femurL.worldPos[0];
  const rightX =
    bindFrame.joints.q_humerusR.worldPos[0] + bindFrame.joints.q_femurR.worldPos[0];
  const chiralitySign: 1 | -1 = leftX >= rightX ? 1 : -1;

  const sampledClips: SampledClip3D[] = options.clips.map((req) => {
    const resolvedName = pickGroundedClipName(
      availableNames,
      req.sourceClipName ?? entry?.defaultClip,
    );
    const clip = clipByName.get(resolvedName) ?? sanitizedClips[0];
    const loop = req.loop ?? (clip ? isCyclicQuadClipName(clip.name) : true);
    const steps = Math.max(4, req.sampleSteps);

    if (!clip) {
      return {
        animId: req.animId,
        sourceClipName: 'bind_pose',
        loop,
        durationTicks: req.durationTicks,
        staticLiftY: 0,
        frames: [bindFrame],
      };
    }

    groundLiftGroup.position.y = 0;
    mixer.stopAllAction();
    restoreRest();
    const probeAct = mixer.clipAction(clip);
    probeAct.reset();
    probeAct.setLoop(THREE.LoopRepeat, Infinity);
    probeAct.play();

    let minClipY = Infinity;
    for (let s = 0; s < steps; s++) {
      const u = loop ? s / steps : s / Math.max(1, steps - 1);
      probeAct.time = clip.duration > 1e-4 ? u * clip.duration : 0;
      mixer.update(0);
      const box = computeSkeletonBounds(worldRoot, bones);
      if (box.min.y < minClipY) minClipY = box.min.y;
    }
    const staticLiftY =
      standingName && clip.name === standingName
        ? 0
        : computeDynamicGroundLift(minClipY, 0);

    groundLiftGroup.position.y = staticLiftY;
    mixer.stopAllAction();
    restoreRest();
    const sampleAct = mixer.clipAction(clip);
    sampleAct.reset();
    sampleAct.setLoop(THREE.LoopRepeat, Infinity);
    sampleAct.play();

    const frames: SampledFrame3D[] = [];
    for (let s = 0; s < steps; s++) {
      const u = loop ? s / steps : s / Math.max(1, steps - 1);
      sampleAct.time = clip.duration > 1e-4 ? u * clip.duration : 0;
      mixer.update(0);
      frames.push(extractCurrentFrame(u));
    }
    if (loop && frames.length > 0) {
      frames.push({
        ...frames[0],
        phase: 1,
      });
    }

    return {
      animId: req.animId,
      sourceClipName: clip.name,
      loop,
      durationTicks: req.durationTicks,
      staticLiftY: Math.round(staticLiftY * 1e6) / 1e6,
      frames,
    };
  });

  mixer.stopAllAction();
  mixer.uncacheRoot(modelRoot);

  return {
    sourceMode: 'glb_asset',
    sourceLabel: entry ? entry.id : path.basename(glbPath),
    chiralitySign,
    normalizedHeightM: Math.round(norm.normalizedHeightM * 1000) / 1000,
    groundedMinY: Math.round(bindFrame.minJointY * 1e6) / 1e6,
    bindFrame,
    clips: sampledClips,
  };
}
