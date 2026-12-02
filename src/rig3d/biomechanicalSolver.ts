import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { PROJECT_ROOT, computeDynamicGroundLift } from './assetRegistry.js';
import type {
  CanonicalSlot3D,
  QuadrupedGaitId,
  QuadrupedSpeciesId,
  SampledClip3D,
  SampledFrame3D,
  SampledJoint3D,
  Solved3DRigSequence,
} from '../types/rig3d.js';
import type { ClipRequestSpec } from '../types/rig2d.js';

interface SpeciesSpec {
  id: QuadrupedSpeciesId;
  overallScale: number;
  hipHeight: number;
  witherHeight: number;
  pelvisToLumbarLen: number;
  lumbarToThoraxLen: number;
  thoraxToCervicalLen: number;
  neckLen: number;
  headSize: [number, number, number];
  ribcageWidth: number;
  ribcageDepth: number;
  pelvisWidth: number;
  scapulaLen: number;
  humerusLen: number;
  radiusLen: number;
  metacarpusLen: number;
  femurLen: number;
  tibiaLen: number;
  metatarsusLen: number;
  tailLen: number;
  lumbarFlexCapacityDeg: number;
  scapulaSlideAmp: number;
  scapulaRollDeg: number;
  neutralAngles: {
    scapulaPitch: number;
    humerusPitch: number;
    elbowPitch: number;
    forePawPitch: number;
    femurPitch: number;
    stiflePitch: number;
    hockPitch: number;
    hindPawPitch: number;
    neckPitch: number;
  };
}

interface GaitSpec {
  id: QuadrupedGaitId;
  cyclic: boolean;
  dutyFactor: number;
  footfallOffsets: { LH: number; LF: number; RH: number; RF: number };
}

const DEG2RAD = Math.PI / 180;

function loadPresets(): {
  species: Record<QuadrupedSpeciesId, SpeciesSpec>;
  gaits: Record<QuadrupedGaitId, GaitSpec>;
} {
  const species = JSON.parse(
    fs.readFileSync(
      path.join(PROJECT_ROOT, 'presets', 'species_biomechanics.json'),
      'utf-8',
    ),
  ) as Record<QuadrupedSpeciesId, SpeciesSpec>;
  const gaits = JSON.parse(
    fs.readFileSync(
      path.join(PROJECT_ROOT, 'presets', 'gait_cycles.json'),
      'utf-8',
    ),
  ) as Record<QuadrupedGaitId, GaitSpec>;
  return { species, gaits };
}

function wrapPhase(p: number): number {
  const mod = p % 1;
  return mod < 0 ? mod + 1 : mod;
}

function smoothStep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function evalLimbCycle(
  globalPhase: number,
  footfallOffset: number,
  dutyFactor: number,
): { swingCos: number; liftBell: number; stanceWeight: number; isStance: boolean } {
  const u = wrapPhase(globalPhase - footfallOffset);
  if (u < dutyFactor) {
    const t = u / Math.max(0.05, dutyFactor);
    return {
      swingCos: -Math.cos(t * Math.PI),
      liftBell: 0,
      stanceWeight: 1,
      isStance: true,
    };
  }
  const t = (u - dutyFactor) / Math.max(0.05, 1 - dutyFactor);
  const liftBell = 0.5 * (1 - Math.cos(t * Math.PI * 2));
  return {
    swingCos: Math.cos(t * Math.PI),
    liftBell,
    stanceWeight: 1 - liftBell,
    isStance: false,
  };
}

export function solveQuadrupedEulerFrame(
  sp: SpeciesSpec,
  gait: GaitSpec,
  phase: number,
): {
  rootPos: [number, number, number];
  slideL: [number, number, number];
  slideR: [number, number, number];
  eulerDeg: Record<CanonicalSlot3D, [number, number, number]>;
} {
  const n = sp.neutralAngles;
  const phi = wrapPhase(phase);
  const twoPi = phi * Math.PI * 2;
  const isGorilla = sp.id === 'gorilla';
  const slots: CanonicalSlot3D[] = [
    'q_root',
    'q_pelvis',
    'q_lumbar',
    'q_thorax',
    'q_cervical',
    'q_head',
    'q_jaw',
    'q_tail1',
    'q_tail2',
    'q_tail3',
    'q_scapulaL',
    'q_humerusL',
    'q_radiusL',
    'q_forePawL',
    'q_scapulaR',
    'q_humerusR',
    'q_radiusR',
    'q_forePawR',
    'q_femurL',
    'q_tibiaL',
    'q_hockL',
    'q_hindPawL',
    'q_femurR',
    'q_tibiaR',
    'q_hockR',
    'q_hindPawR',
  ];
  const eulerDeg = {} as Record<CanonicalSlot3D, [number, number, number]>;
  for (const s of slots) eulerDeg[s] = [0, 0, 0];

  eulerDeg.q_cervical = [n.neckPitch, 0, 0];
  eulerDeg.q_head = [-n.neckPitch * 0.72, 0, 0];
  eulerDeg.q_jaw = [2, 0, 0];
  eulerDeg.q_tail1 = [isGorilla ? 52 : 42, 0, 0];
  eulerDeg.q_tail2 = [isGorilla ? -10 : -16, 0, 0];
  eulerDeg.q_tail3 = [isGorilla ? -12 : -18, 0, 0];

  for (const [side, sign] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    // Silverback gorilla maintains muscular bowed elbows (+Z coronal roll on scapula/humerus, counter-aligned radius)
    const bowDeg = isGorilla ? sign * 7.5 : 0;
    eulerDeg[`q_scapula${side}`] = [n.scapulaPitch, 0, bowDeg];
    eulerDeg[`q_humerus${side}`] = [n.humerusPitch, 0, 0];
    eulerDeg[`q_radius${side}`] = [n.elbowPitch, 0, -bowDeg * 0.85];
    eulerDeg[`q_forePaw${side}`] = [n.forePawPitch, 0, 0];
    eulerDeg[`q_femur${side}`] = [n.femurPitch, 0, 0];
    eulerDeg[`q_tibia${side}`] = [n.stiflePitch, 0, 0];
    eulerDeg[`q_hock${side}`] = [n.hockPitch, 0, 0];
    eulerDeg[`q_hindPaw${side}`] = [n.hindPawPitch, 0, 0];
  }

  let rootY = sp.hipHeight;
  let rootZ = 0;
  let slideL: [number, number, number] = [0, 0, 0];
  let slideR: [number, number, number] = [0, 0, 0];

  if (gait.id === 'neutral_stand') {
    if (sp.id === 'dog') {
      eulerDeg.q_tail1 = [24, 0, 0];
      eulerDeg.q_tail2 = [-22, 0, 0];
    }
  } else if (gait.id === 'predator_pounce') {
    const pounceWave = Math.sin(phi * Math.PI);
    const coil = phi < 0.3 ? Math.sin((phi / 0.3) * Math.PI) : 0;
    const leap = phi >= 0.25 ? Math.sin(((phi - 0.25) / 0.75) * Math.PI) : 0;
    rootY = sp.hipHeight - coil * 0.14 + leap * 0.32;
    rootZ = leap * 0.12 - coil * 0.08;
    const flexAmp = sp.lumbarFlexCapacityDeg;
    eulerDeg.q_pelvis = [-leap * 22 + coil * 14, 0, 0];
    eulerDeg.q_lumbar = [-leap * flexAmp * 0.65 + coil * flexAmp * 0.55, 0, 0];
    eulerDeg.q_thorax = [-leap * 14 + coil * 10, 0, 0];
    eulerDeg.q_cervical = [n.neckPitch - leap * 12, 0, 0];
    eulerDeg.q_head = [-n.neckPitch * 0.7 + leap * 18, 0, 0];
    eulerDeg.q_jaw = [6 + leap * 30, 0, 0];

    for (const [side, sign] of [
      ['L', 1],
      ['R', -1],
    ] as const) {
      eulerDeg[`q_scapula${side}`] = [n.scapulaPitch - leap * 28 + coil * 14, 0, sign * leap * 10];
      eulerDeg[`q_humerus${side}`] = [n.humerusPitch - leap * 52 + coil * 22, 0, sign * leap * 8];
      eulerDeg[`q_radius${side}`] = [n.elbowPitch - leap * 24 - coil * 25, 0, 0];
      eulerDeg[`q_forePaw${side}`] = [n.forePawPitch + leap * 26, 0, 0];
      eulerDeg[`q_femur${side}`] = [n.femurPitch + leap * 46 - coil * 24, 0, 0];
      eulerDeg[`q_tibia${side}`] = [n.stiflePitch - leap * 34 + coil * 28, 0, 0];
      eulerDeg[`q_hock${side}`] = [n.hockPitch + leap * 28 - coil * 26, 0, 0];
      eulerDeg[`q_hindPaw${side}`] = [n.hindPawPitch + leap * 24, 0, 0];
    }
    eulerDeg.q_tail1 = [35 + pounceWave * 18, 0, 0];
    eulerDeg.q_tail2 = [-10 - leap * 18, 0, 0];
    eulerDeg.q_tail3 = [-12 - leap * 15, 0, 0];
  } else {
    const foreDuty = isGorilla && gait.id === 'gorilla_knuckle_walk' ? 0.68 : gait.dutyFactor;
    const hindDuty = isGorilla && gait.id === 'gorilla_knuckle_walk' ? 0.65 : gait.dutyFactor;

    const lf = evalLimbCycle(phi, gait.footfallOffsets.LF, foreDuty);
    const rf = evalLimbCycle(phi, gait.footfallOffsets.RF, foreDuty);
    const lh = evalLimbCycle(phi, gait.footfallOffsets.LH, hindDuty);
    const rh = evalLimbCycle(phi, gait.footfallOffsets.RH, hindDuty);

    const isGallop = gait.id === 'gallop_rotary' || gait.id === 'gorilla_crutch_gallop';
    const isTrot = gait.id === 'trot_diagonal' || gait.id === 'gorilla_crutch_trot';
    const isStalk = gait.id === 'feline_stalk';

    const foreStrideDeg = isGorilla
      ? isGallop
        ? 38
        : isTrot
          ? 29
          : 23
      : isGallop
        ? 32
        : isTrot
          ? 24
          : isStalk
            ? 20
            : 18;
    const hindStrideDeg = isGorilla
      ? isGallop
        ? 40
        : isTrot
          ? 30
          : 24
      : isGallop
        ? 36
        : isTrot
          ? 25
          : isStalk
            ? 20
            : 19;
    const crouchBias = isStalk ? 1 : 0;

    if (isGallop) {
      const vaultAmp = isGorilla ? 0.082 : 0.065;
      rootY = sp.hipHeight + Math.sin(twoPi - (isGorilla ? 0.45 : 0.6)) * vaultAmp;
      const arch = Math.sin(twoPi + (isGorilla ? 0.65 : 0.85)) * sp.lumbarFlexCapacityDeg;
      eulerDeg.q_pelvis = [-arch * 0.42, 0, 0];
      eulerDeg.q_lumbar = [arch * 0.72, 0, 0];
      eulerDeg.q_thorax = [-arch * 0.24, 0, 0];
      eulerDeg.q_cervical = [n.neckPitch - Math.sin(twoPi) * (isGorilla ? 6 : 10), 0, 0];
      eulerDeg.q_head = [-n.neckPitch * 0.72 + Math.sin(twoPi) * (isGorilla ? 5 : 8), 0, 0];
    } else if (isTrot) {
      rootY = sp.hipHeight + Math.abs(Math.sin(twoPi)) * (isGorilla ? 0.042 : 0.035);
      const subtleYaw = Math.sin(twoPi) * (isGorilla ? 2.5 : 4);
      eulerDeg.q_lumbar = [2, subtleYaw, 0];
      eulerDeg.q_thorax = [0, -subtleYaw * 0.6, 0];
      eulerDeg.q_cervical = [n.neckPitch - Math.cos(twoPi * 2) * 3, 0, 0];
    } else {
      rootY = sp.hipHeight - crouchBias * 0.13 + Math.sin(twoPi * 2) * (isGorilla ? 0.005 : 0.015);
      const lateralYaw = Math.sin(twoPi) * (isStalk ? 11 : isGorilla ? 3.6 : 7);
      const axialRoll = Math.cos(twoPi) * (isStalk ? sp.scapulaRollDeg * 0.7 : isGorilla ? 4.5 : 4);
      eulerDeg.q_pelvis = [crouchBias * 6, -lateralYaw * 0.6, axialRoll * 0.5];
      eulerDeg.q_lumbar = [crouchBias * 10, lateralYaw, -axialRoll * 0.5];
      eulerDeg.q_thorax = [crouchBias * -8, -lateralYaw * 0.7, axialRoll * 0.4];
      eulerDeg.q_cervical = [
        n.neckPitch + crouchBias * 20 - Math.sin(twoPi * 2) * (isGorilla ? 0.5 : 2.5),
        lateralYaw * 0.35,
        0,
      ];
      eulerDeg.q_head = [-eulerDeg.q_cervical[0] * 0.85, -lateralYaw * 0.25, 0];
    }

    const applyFore = (
      side: 'L' | 'R',
      cyc: { swingCos: number; liftBell: number; stanceWeight: number; isStance: boolean },
    ): [number, number, number] => {
      const sign = side === 'L' ? 1 : -1;
      const bowDeg = isGorilla ? sign * 7.5 : 0;
      eulerDeg[`q_scapula${side}`] = [
        n.scapulaPitch + cyc.swingCos * foreStrideDeg * (isGorilla ? 0.58 : 0.52),
        0,
        bowDeg,
      ];
      eulerDeg[`q_humerus${side}`] = [
        n.humerusPitch + cyc.swingCos * foreStrideDeg * (isGorilla ? 0.78 : 0.72) + crouchBias * 14,
        0,
        0,
      ];
      eulerDeg[`q_radius${side}`] = [
        n.elbowPitch - cyc.liftBell * (isGallop ? 38 : 28) - crouchBias * 16,
        0,
        -bowDeg * 0.85,
      ];
      eulerDeg[`q_forePaw${side}`] = [
        n.forePawPitch + cyc.liftBell * (isGallop ? 48 : 34) - 8 * cyc.stanceWeight,
        0,
        0,
      ];
      const amp = sp.scapulaSlideAmp;
      const stanceSlide =
        (0.65 + crouchBias * 0.65) * cyc.stanceWeight - 0.35 * (1 - cyc.stanceWeight);
      return [
        0,
        stanceSlide * amp,
        -cyc.swingCos * amp * (isGorilla ? 1.05 : 0.85),
      ];
    };

    slideL = applyFore('L', lf);
    slideR = applyFore('R', rf);

    const applyHind = (
      side: 'L' | 'R',
      cyc: { swingCos: number; liftBell: number; stanceWeight: number; isStance: boolean },
    ) => {
      eulerDeg[`q_femur${side}`] = [
        n.femurPitch + cyc.swingCos * hindStrideDeg * (isGorilla ? 0.92 : 0.85) - crouchBias * 14,
        0,
        0,
      ];
      eulerDeg[`q_tibia${side}`] = [
        n.stiflePitch + cyc.liftBell * (isGallop ? 42 : 30) + crouchBias * 18,
        0,
        0,
      ];
      eulerDeg[`q_hock${side}`] = [
        n.hockPitch -
          cyc.liftBell * (isGallop ? 38 : 26) -
          crouchBias * 16 +
          12 * smoothStep01((cyc.swingCos - 0.1) / 0.6),
        0,
        0,
      ];
      eulerDeg[`q_hindPaw${side}`] = [n.hindPawPitch + cyc.liftBell * 28, 0, 0];
    };

    applyHind('L', lh);
    applyHind('R', rh);

    const tailYawAmp = isGorilla
      ? isGallop
        ? 0
        : isTrot
          ? 3.0
          : 4.5
      : isGallop
        ? 8
        : isStalk
          ? 14
          : 10;
    const tailPitchBase = sp.id === 'dog' ? 24 : isStalk ? 58 : isGorilla ? 52 : 44;
    eulerDeg.q_tail1 = [
      tailPitchBase + Math.sin(twoPi - 0.5) * (isGorilla ? 6 : 8),
      Math.sin(twoPi - 0.4) * tailYawAmp,
      0,
    ];
    eulerDeg.q_tail2 = [
      (isGorilla ? -10 : -16) + Math.sin(twoPi - 1.2) * (isGorilla ? 7 : 10),
      Math.sin(twoPi - 1.1) * tailYawAmp * 1.25,
      0,
    ];
    eulerDeg.q_tail3 = [
      (isGorilla ? -12 : -18) + Math.sin(twoPi - 1.9) * (isGorilla ? 9 : 12),
      Math.sin(twoPi - 1.8) * tailYawAmp * 1.45,
      0,
    ];
  }

  return { rootPos: [0, rootY, rootZ], slideL, slideR, eulerDeg };
}

function buildProceduralBoneTree(sp: SpeciesSpec): {
  rootGroup: THREE.Group;
  bones: Record<CanonicalSlot3D, THREE.Bone>;
  tips: Record<CanonicalSlot3D, THREE.Object3D>;
  radii: Record<CanonicalSlot3D, number>;
} {
  const rootGroup = new THREE.Group();
  const bones = {} as Record<CanonicalSlot3D, THREE.Bone>;
  const tips = {} as Record<CanonicalSlot3D, THREE.Object3D>;
  const radii = {} as Record<CanonicalSlot3D, number>;
  const isGorilla = sp.id === 'gorilla';

  const mkBone = (
    slot: CanonicalSlot3D,
    parent: THREE.Object3D,
    pos: [number, number, number],
    tailVec: [number, number, number],
    radiusM: number,
  ): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = slot;
    b.position.set(pos[0], pos[1], pos[2]);
    parent.add(b);
    const tip = new THREE.Object3D();
    tip.position.set(tailVec[0], tailVec[1], tailVec[2]);
    b.add(tip);
    bones[slot] = b;
    tips[slot] = tip;
    radii[slot] = radiusM;
    return b;
  };

  const totalSpine = sp.pelvisToLumbarLen + sp.lumbarToThoraxLen + sp.thoraxToCervicalLen;
  const q_root = mkBone('q_root', rootGroup, [0, 0, 0], [0, 0.05, 0], 0.05);
  const q_pelvis = mkBone(
    'q_pelvis',
    q_root,
    [0, sp.hipHeight, -totalSpine * 0.45],
    [0, 0, sp.pelvisToLumbarLen],
    sp.pelvisWidth * 0.55,
  );
  const q_lumbar = mkBone(
    'q_lumbar',
    q_pelvis,
    [0, 0, sp.pelvisToLumbarLen],
    [0, 0, sp.lumbarToThoraxLen],
    sp.ribcageWidth * 0.52,
  );
  const q_thorax = mkBone(
    'q_thorax',
    q_lumbar,
    [0, sp.witherHeight - sp.hipHeight, sp.lumbarToThoraxLen],
    [0, 0, sp.thoraxToCervicalLen],
    sp.ribcageWidth * 0.58,
  );
  const q_cervical = mkBone(
    'q_cervical',
    q_thorax,
    [0, 0.02, sp.thoraxToCervicalLen],
    [0, 0, sp.neckLen],
    sp.ribcageWidth * 0.38,
  );
  const q_head = mkBone(
    'q_head',
    q_cervical,
    [0, 0, sp.neckLen],
    [0, 0, sp.headSize[2]],
    sp.headSize[0] * 0.55,
  );
  mkBone(
    'q_jaw',
    q_head,
    [0, -sp.headSize[1] * 0.35, sp.headSize[2] * 0.25],
    [0, 0, sp.headSize[2] * 0.65],
    sp.headSize[0] * 0.35,
  );

  const segT = sp.tailLen / 3;
  const q_tail1 = mkBone('q_tail1', q_pelvis, [0, 0.02, -0.05], [0, -segT, 0], 0.06);
  const q_tail2 = mkBone('q_tail2', q_tail1, [0, -segT, 0], [0, -segT, 0], 0.05);
  mkBone('q_tail3', q_tail2, [0, -segT, 0], [0, -segT, 0], 0.04);

  const shoulderXRatio = isGorilla ? 0.56 : 0.48;
  const hipXRatio = isGorilla ? 0.45 : 0.48;

  for (const [side, sign] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    const sc = mkBone(
      `q_scapula${side}`,
      q_thorax,
      [sign * sp.ribcageWidth * shoulderXRatio, 0.08, sp.thoraxToCervicalLen * 0.45],
      [0, -sp.scapulaLen, 0],
      isGorilla ? 0.105 : 0.075,
    );
    const hu = mkBone(
      `q_humerus${side}`,
      sc,
      [0, -sp.scapulaLen, 0],
      [0, -sp.humerusLen, 0],
      isGorilla ? 0.1 : 0.07,
    );
    const ra = mkBone(
      `q_radius${side}`,
      hu,
      [0, -sp.humerusLen, 0],
      [0, -sp.radiusLen, 0],
      isGorilla ? 0.088 : 0.055,
    );
    mkBone(
      `q_forePaw${side}`,
      ra,
      [0, -sp.radiusLen, 0],
      [0, -sp.metacarpusLen, 0.04],
      isGorilla ? 0.08 : 0.05,
    );

    const fe = mkBone(
      `q_femur${side}`,
      q_pelvis,
      [sign * sp.pelvisWidth * hipXRatio, -0.02, 0.02],
      [0, -sp.femurLen, 0],
      0.08,
    );
    const ti = mkBone(`q_tibia${side}`, fe, [0, -sp.femurLen, 0], [0, -sp.tibiaLen, 0], 0.065);
    const ho = mkBone(`q_hock${side}`, ti, [0, -sp.tibiaLen, 0], [0, -sp.metatarsusLen, 0], 0.05);
    mkBone(`q_hindPaw${side}`, ho, [0, -sp.metatarsusLen, 0], [0, -0.04, 0.06], 0.05);
  }

  return { rootGroup, bones, tips, radii };
}

function sampleTreeState(
  sp: SpeciesSpec,
  gait: GaitSpec,
  phase: number,
  liftY: number,
): SampledFrame3D {
  const { rootGroup, bones, tips, radii } = buildProceduralBoneTree(sp);
  const solved = solveQuadrupedEulerFrame(sp, gait, phase);
  const totalSpine = sp.pelvisToLumbarLen + sp.lumbarToThoraxLen + sp.thoraxToCervicalLen;
  const shoulderXRatio = sp.id === 'gorilla' ? 0.56 : 0.48;

  bones.q_pelvis.position.set(0, solved.rootPos[1] + liftY, -totalSpine * 0.45 + solved.rootPos[2]);
  bones.q_scapulaL.position.x = sp.ribcageWidth * shoulderXRatio + solved.slideL[0];
  bones.q_scapulaL.position.y = 0.08 + solved.slideL[1];
  bones.q_scapulaL.position.z = sp.thoraxToCervicalLen * 0.45 + solved.slideL[2];
  bones.q_scapulaR.position.x = -sp.ribcageWidth * shoulderXRatio + solved.slideR[0];
  bones.q_scapulaR.position.y = 0.08 + solved.slideR[1];
  bones.q_scapulaR.position.z = sp.thoraxToCervicalLen * 0.45 + solved.slideR[2];

  for (const [slot, deg] of Object.entries(solved.eulerDeg) as Array<[CanonicalSlot3D, [number, number, number]]>) {
    bones[slot].rotation.set(deg[0] * DEG2RAD, deg[1] * DEG2RAD, deg[2] * DEG2RAD, 'XYZ');
  }

  rootGroup.scale.setScalar(sp.overallScale);
  rootGroup.updateMatrixWorld(true);

  const joints = {} as Record<CanonicalSlot3D, SampledJoint3D>;
  const vPos = new THREE.Vector3();
  const vTip = new THREE.Vector3();
  const qWorld = new THREE.Quaternion();
  let minY = Infinity;

  for (const slot of Object.keys(bones) as CanonicalSlot3D[]) {
    bones[slot].getWorldPosition(vPos);
    tips[slot].getWorldPosition(vTip);
    bones[slot].getWorldQuaternion(qWorld);
    if (slot !== 'q_root') {
      if (vPos.y < minY) minY = vPos.y;
      if (vTip.y < minY) minY = vTip.y;
    }
    joints[slot] = {
      slot,
      boneName: slot,
      worldPos: [vPos.x, vPos.y, vPos.z],
      worldTailPos: [vTip.x, vTip.y, vTip.z],
      worldQuat: [qWorld.x, qWorld.y, qWorld.z, qWorld.w],
      radiusM: radii[slot] * sp.overallScale,
    };
  }

  return {
    phase,
    minJointY: minY,
    rootPos: [...joints.q_pelvis.worldPos],
    joints,
  };
}

export function solveBiomechanicalSequence(
  speciesId: QuadrupedSpeciesId,
  clipSpecs: ClipRequestSpec[],
): Solved3DRigSequence {
  const { species, gaits } = loadPresets();
  const sp = species[speciesId] ?? species.dog;

  const rawBind = sampleTreeState(sp, gaits.neutral_stand, 0, 0);
  const bindLift = -rawBind.minJointY / sp.overallScale;
  const bindFrame = sampleTreeState(sp, gaits.neutral_stand, 0, bindLift);

  const sampledClips: SampledClip3D[] = clipSpecs.map((req) => {
    const defaultGaitId: QuadrupedGaitId =
      speciesId === 'gorilla' ? 'gorilla_knuckle_walk' : 'walk_4beat';
    const gait = gaits[req.gaitId ?? defaultGaitId] ?? gaits.walk_4beat;
    const loop = req.loop ?? gait.cyclic;
    const steps = Math.max(4, req.sampleSteps);

    let minProbeY = Infinity;
    for (let i = 0; i < steps; i++) {
      const f = sampleTreeState(sp, gait, i / steps, bindLift);
      if (f.minJointY < minProbeY) minProbeY = f.minJointY;
    }
    const extraLift = computeDynamicGroundLift(minProbeY, 0) / sp.overallScale;
    const totalLift = bindLift + extraLift;

    const frames: SampledFrame3D[] = [];
    for (let i = 0; i < steps; i++) {
      const u = loop ? i / steps : i / Math.max(1, steps - 1);
      frames.push(sampleTreeState(sp, gait, u, totalLift));
    }
    if (loop && frames.length > 0) {
      frames.push({
        ...frames[0],
        phase: 1,
      });
    }

    return {
      animId: req.animId,
      sourceClipName: gait.id,
      loop,
      durationTicks: req.durationTicks,
      staticLiftY: extraLift * sp.overallScale,
      frames,
    };
  });

  let maxY = 0;
  for (const [slot, j] of Object.entries(bindFrame.joints) as Array<[CanonicalSlot3D, SampledJoint3D]>) {
    if (slot === 'q_root') continue;
    if (j.worldPos[1] > maxY) maxY = j.worldPos[1];
    if (j.worldTailPos[1] > maxY) maxY = j.worldTailPos[1];
  }

  return {
    sourceMode: 'biomechanical_procedural',
    sourceLabel: `Biomechanical:${sp.id}`,
    chiralitySign: 1,
    normalizedHeightM: Math.round(maxY * 1000) / 1000,
    groundedMinY: Math.round(bindFrame.minJointY * 1e6) / 1e6,
    bindFrame,
    clips: sampledClips,
  };
}
