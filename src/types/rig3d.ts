export type BundledAssetId =
  | 'quaternius_wolf'
  | 'quaternius_husky'
  | 'quaternius_shiba'
  | 'quaternius_stag'
  | 'm2m_cat'
  | 'm2m_dog'
  | 'm2m_fox'
  | 'm2m_panda'
  | 'khronos_fox';

export type QuadrupedSpeciesId = 'dog' | 'cat' | 'lion' | 'tiger' | 'gorilla';

export type QuadrupedGaitId =
  | 'neutral_stand'
  | 'walk_4beat'
  | 'trot_diagonal'
  | 'gallop_rotary'
  | 'feline_stalk'
  | 'predator_pounce'
  | 'gorilla_knuckle_walk'
  | 'gorilla_crutch_trot'
  | 'gorilla_crutch_gallop';

export type CanonicalSlot3D =
  | 'q_root'
  | 'q_pelvis'
  | 'q_lumbar'
  | 'q_thorax'
  | 'q_cervical'
  | 'q_head'
  | 'q_jaw'
  | 'q_tail1'
  | 'q_tail2'
  | 'q_tail3'
  | 'q_scapulaL'
  | 'q_humerusL'
  | 'q_radiusL'
  | 'q_forePawL'
  | 'q_scapulaR'
  | 'q_humerusR'
  | 'q_radiusR'
  | 'q_forePawR'
  | 'q_femurL'
  | 'q_tibiaL'
  | 'q_hockL'
  | 'q_hindPawL'
  | 'q_femurR'
  | 'q_tibiaR'
  | 'q_hockR'
  | 'q_hindPawR';

export interface SampledJoint3D {
  slot: CanonicalSlot3D;
  boneName: string;
  worldPos: [number, number, number];
  worldTailPos: [number, number, number];
  worldQuat: [number, number, number, number];
  radiusM: number;
}

export interface RawSampledBone3D {
  boneName: string;
  worldPos: [number, number, number];
  worldTailPos: [number, number, number];
  worldQuat: [number, number, number, number];
}

export interface SampledFrame3D {
  phase: number;
  minJointY: number;
  rootPos: [number, number, number];
  joints: Record<CanonicalSlot3D, SampledJoint3D>;
  rawBones?: Record<string, RawSampledBone3D>;
}

export interface SampledClip3D {
  animId: string;
  sourceClipName: string;
  loop: boolean;
  durationTicks: number;
  staticLiftY: number;
  frames: SampledFrame3D[];
}

export interface Solved3DRigSequence {
  sourceMode: 'glb_asset' | 'biomechanical_procedural';
  sourceLabel: string;
  chiralitySign: 1 | -1;
  normalizedHeightM: number;
  groundedMinY: number;
  bindFrame: SampledFrame3D;
  clips: SampledClip3D[];
}
