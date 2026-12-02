import type { CanonicalSlot3D } from '../types/rig3d.js';

export type EquipmentAnchorId =
  | 'root'
  | 'pelvis'
  | 'torso'
  | 'head'
  | 'backMount'
  | 'shoulderL'
  | 'armL'
  | 'handL'
  | 'shoulderR'
  | 'armR'
  | 'handR'
  | 'hipL'
  | 'hipR';

export const ALL_CANONICAL_SLOTS_3D: CanonicalSlot3D[] = [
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

function matchFirst(boneNames: string[], patterns: RegExp[], fallback: string): string {
  for (const pat of patterns) {
    const found = boneNames.find((b) => pat.test(b));
    if (found) return found;
  }
  return fallback;
}

export interface ResolvedSkeletonMap {
  slots: Record<CanonicalSlot3D, string>;
  anchors: Record<EquipmentAnchorId, string>;
}

/**
 * Deterministically maps heterogeneous 3D quadruped skeletons (Quaternius AnimalArmature,
 * Mesh2Motion 53-bone, Khronos Fox b_Root, or custom GLB rigs — both raw glTF names and
 * Three.js PropertyBinding dot-sanitized node names) onto canonical 26-slot anatomy.
 */
export function resolveCanonicalBoneSlots(boneNames: string[]): ResolvedSkeletonMap {
  const fallback = boneNames[0] ?? 'root';

  const q_root = matchFirst(
    boneNames,
    [/^root$/i, /^Body$/i, /^b_Root/i, /_rootJoint/i, /^hips$/i],
    fallback,
  );
  const q_pelvis = matchFirst(
    boneNames,
    [/^hips$/i, /^Back$/i, /^b_Hip/i, /Pelvis/i, /^Body$/i],
    q_root,
  );
  const q_lumbar = matchFirst(
    boneNames,
    [/^spine_1$/i, /^spine_2$/i, /^Torso$/i, /^b_Spine01/i, /Spine1/i],
    q_pelvis,
  );
  const q_thorax = matchFirst(
    boneNames,
    [/^chest$/i, /^spine_3$/i, /^Torso2$/i, /^Torso3$/i, /^b_Spine02/i, /Spine2/i],
    q_lumbar,
  );
  const q_cervical = matchFirst(
    boneNames,
    [/^spine_4$/i, /^spine_5$/i, /^Neck1?$/i, /^b_Neck/i, /Neck/i],
    q_thorax,
  );
  const q_head = matchFirst(
    boneNames,
    [/^head$/i, /^Head$/i, /^b_Head/i, /Head/i],
    q_cervical,
  );
  const q_jaw = matchFirst(
    boneNames,
    [/jaw/i, /mandible/i, /mouth/i, /chin/i],
    q_head,
  );

  const q_tail1 = matchFirst(
    boneNames,
    [/^tail_1$/i, /^Tail1?$/i, /^b_Tail01/i, /Tail.*0?1/i],
    q_pelvis,
  );
  const q_tail2 = matchFirst(
    boneNames,
    [/^tail_2$/i, /^Tail2$/i, /^b_Tail02/i, /Tail.*0?2/i, /^tail_3$/i],
    q_tail1,
  );
  const q_tail3 = matchFirst(
    boneNames,
    [/^tail_tip$/i, /^tail_[45]$/i, /^tail_3$/i, /^Tail[3-8]$/i, /^b_Tail03/i, /TailTip/i],
    q_tail2,
  );

  const q_scapulaL = matchFirst(
    boneNames,
    [/^front_leg_shoulder_l$/i, /^FrontShoulder[._]?L$/i, /^b_LeftUpperArm/i, /LeftShoulder/i],
    q_thorax,
  );
  const q_humerusL = matchFirst(
    boneNames,
    [/^front_leg_upper_l$/i, /^FrontUpperLeg[._]?L$/i, /^b_LeftUpperArm/i, /LeftArm/i],
    q_scapulaL,
  );
  const q_radiusL = matchFirst(
    boneNames,
    [/^front_leg_lower_l$/i, /^FrontLowerLeg[._]?L$/i, /^b_LeftForeArm/i, /LeftForeArm/i],
    q_humerusL,
  );
  const q_forePawL = matchFirst(
    boneNames,
    [/^front_leg_foot_l$/i, /^front_leg_ankle_l$/i, /^FrontFoot[._]?L$/i, /^FF[._]?L$/i, /^FrontLowerLeg[._]?L$/i, /^b_LeftHand/i],
    q_radiusL,
  );

  const q_scapulaR = matchFirst(
    boneNames,
    [/^front_leg_shoulder_r$/i, /^FrontShoulder[._]?R$/i, /^b_RightUpperArm/i, /RightShoulder/i],
    q_thorax,
  );
  const q_humerusR = matchFirst(
    boneNames,
    [/^front_leg_upper_r$/i, /^FrontUpperLeg[._]?R$/i, /^b_RightUpperArm/i, /RightArm/i],
    q_scapulaR,
  );
  const q_radiusR = matchFirst(
    boneNames,
    [/^front_leg_lower_r$/i, /^FrontLowerLeg[._]?R$/i, /^b_RightForeArm/i, /RightForeArm/i],
    q_humerusR,
  );
  const q_forePawR = matchFirst(
    boneNames,
    [/^front_leg_foot_r$/i, /^front_leg_ankle_r$/i, /^FrontFoot[._]?R$/i, /^FF[._]?R$/i, /^FrontLowerLeg[._]?R$/i, /^b_RightHand/i],
    q_radiusR,
  );

  const q_femurL = matchFirst(
    boneNames,
    [/^back_leg_upper_l$/i, /^BackLeg[._]?L$/i, /^b_LeftLeg01/i, /LeftUpLeg/i],
    q_pelvis,
  );
  const q_tibiaL = matchFirst(
    boneNames,
    [/^back_leg_lower_l$/i, /^BackUpperLeg[._]?L$/i, /^b_LeftLeg02/i, /LeftLeg/i],
    q_femurL,
  );
  const q_hockL = matchFirst(
    boneNames,
    [/^back_leg_ankle_l$/i, /^BackLowerLeg[._]?L$/i, /^b_LeftFoot01/i, /LeftFoot/i],
    q_tibiaL,
  );
  const q_hindPawL = matchFirst(
    boneNames,
    [/^back_leg_foot_l$/i, /^BackFoot[._]?L$/i, /^FFB[._]?L$/i, /^BackLowerLeg[._]?L$/i, /^b_LeftFoot02/i],
    q_hockL,
  );

  const q_femurR = matchFirst(
    boneNames,
    [/^back_leg_upper_r$/i, /^BackLeg[._]?R$/i, /^b_RightLeg01/i, /RightUpLeg/i],
    q_pelvis,
  );
  const q_tibiaR = matchFirst(
    boneNames,
    [/^back_leg_lower_r$/i, /^BackUpperLeg[._]?R$/i, /^b_RightLeg02/i, /RightLeg/i],
    q_femurR,
  );
  const q_hockR = matchFirst(
    boneNames,
    [/^back_leg_ankle_r$/i, /^BackLowerLeg[._]?R$/i, /^b_RightFoot01/i, /RightFoot/i],
    q_tibiaR,
  );
  const q_hindPawR = matchFirst(
    boneNames,
    [/^back_leg_foot_r$/i, /^BackFoot[._]?R$/i, /^FFB[._]?R$/i, /^BackLowerLeg[._]?R$/i, /^b_RightFoot02/i],
    q_hockR,
  );

  return {
    slots: {
      q_root,
      q_pelvis,
      q_lumbar,
      q_thorax,
      q_cervical,
      q_head,
      q_jaw,
      q_tail1,
      q_tail2,
      q_tail3,
      q_scapulaL,
      q_humerusL,
      q_radiusL,
      q_forePawL,
      q_scapulaR,
      q_humerusR,
      q_radiusR,
      q_forePawR,
      q_femurL,
      q_tibiaL,
      q_hockL,
      q_hindPawL,
      q_femurR,
      q_tibiaR,
      q_hockR,
      q_hindPawR,
    },
    anchors: {
      root: q_root,
      pelvis: q_pelvis,
      torso: q_thorax,
      head: q_head,
      backMount: q_lumbar,
      shoulderL: q_scapulaL,
      armL: q_humerusL,
      handL: q_forePawL,
      shoulderR: q_scapulaR,
      armR: q_humerusR,
      handR: q_forePawR,
      hipL: q_femurL,
      hipR: q_femurR,
    },
  };
}
