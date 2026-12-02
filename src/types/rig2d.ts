import type {
  BundledAssetId,
  CanonicalSlot3D,
  QuadrupedGaitId,
  QuadrupedSpeciesId,
} from './rig3d.js';

export type EntityAltitudeBand =
  | 'DeadCorpse'
  | 'DownedGround'
  | 'StandingGround'
  | 'LowSkimAirborne'
  | 'HighAirborne';

export interface DirectionalLayerOffsets2D {
  dorsal: number;
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface NodeHeightLayer2D {
  bindPivotYM: number;
  bindTipYM: number;
  bindCentroidYM: number;
  symmetricCentroidYM: number;
  normalizedElevation01: number;
  dorsalLayerOffset: number;
  directionalLayerOffsets: DirectionalLayerOffsets2D;
  vanillaPawnWorldY: number;
  gcfStandingWorldY: number;
}

export interface ClipRequestSpec {
  animId: string;
  sourceClipName?: string;
  gaitId?: QuadrupedGaitId;
  durationTicks: number;
  sampleSteps: number;
  loop?: boolean;
}

export interface ExternalTargetRigSpec {
  rigXmlPath: string;
  texRootDir?: string;
  offlineExporterExePath?: string;
  renderGif?: boolean;
  renderClips?: string[];
}

export interface JobSpec {
  jobId: string;
  defName: string;
  label?: string;
  texFolderPath?: string;
  source: {
    mode: 'glb_asset' | 'biomechanical_procedural';
    assetId?: BundledAssetId;
    customGlbPath?: string;
    speciesId?: QuadrupedSpeciesId;
    targetHeightM?: number;
  };
  projection: {
    metersPerCell: number;
    textureResolution: 256 | 512 | 1024;
    axialDrawSizeCells: number;
    limbDrawSizeCells: number;
    cameraTiltDeg?: number;
    baseRootLayerOffset?: number;
    layerSpan?: number;
  };
  externalTargetRig?: ExternalTargetRigSpec;
  clips: ClipRequestSpec[];
  outputDir?: string;
}

export interface RigNode2D {
  nodeId: string;
  parentId: string | null;
  role: string;
  sourceSlot: CanonicalSlot3D;
  texPath: string;
  silhouetteTexPath: string;
  silhouetteLayerOffset: number;
  textureResolution: 256 | 512 | 1024;
  drawSize: [number, number];
  pivotPixel: [number, number];
  parentSocketPixel: [number, number] | null;
  worldBindPivotXZ: [number, number];
  worldBindTipXZ: [number, number];
  altitudeCells: number;
  sagittalDropCells: number;
  baseAngle: number;
  layerOffset: number;
  heightLayer: NodeHeightLayer2D;
  isLocomotionDrivePart: boolean;
  isCoronalFlapHinge: boolean;
  contributesToCollision: boolean;
}

export interface Capsule2D {
  boneId: string;
  groupId?: string;
  startXZ: [number, number];
  endXZ: [number, number];
  radius: number;
  weightMultiplier: number;
}

export interface SkinnedMesh2D {
  meshId: string;
  texPath: string;
  silhouetteTexPath: string;
  silhouetteLayerOffset: number;
  glowLayerOffset: number;
  anchorBoneId: string;
  worldMinXZ: [number, number];
  worldMaxXZ: [number, number];
  layerOffset: number;
  meanMemberHeightM: number;
  vanillaPawnWorldY: number;
  gcfStandingWorldY: number;
  subdivisionsX: number;
  subdivisionsY: number;
  weightSharpness: number;
  maxInfluences: number;
  memberBoneIds: string[];
  capsules: Capsule2D[];
}

export interface Keyframe2D {
  tick: number;
  angle: number;
  offset?: [number, number];
  sagittalPitch?: number;
  coronalFlap?: number;
  height3dM: number;
  layerDelta: number;
  dynamicLayerOffset: number;
  unityWorldY: number;
  aboveTorso: boolean;
  easing: 'Linear' | 'CatmullRom';
}

export interface AnimTrack2D {
  nodeId: string;
  keyframes: Keyframe2D[];
}

export interface AnimDef2D {
  defName: string;
  animId: string;
  label: string;
  durationTicks: number;
  loop: boolean;
  blendInTicks: number;
  tracks: AnimTrack2D[];
}

export interface ClipFrameAltitude2D {
  tick: number;
  phase: number;
  altitudeBand: EntityAltitudeBand;
  entityBaseWorldY: number;
  groundClearanceM: number;
  rootHeightM: number;
  airborneVisualLiftCellsZ: number;
}

export interface LayerOcclusionTransition2D {
  nodeId: string;
  referenceNodeId: string;
  tick: number;
  transition: 'crossed_above' | 'crossed_below';
  nodeHeightM: number;
  referenceHeightM: number;
  dynamicLayerOffset: number;
}

export interface NodeDynamicLayerEnvelope2D {
  nodeId: string;
  bindLayerOffset: number;
  minDynamicLayerOffset: number;
  maxDynamicLayerOffset: number;
  minHeightM: number;
  maxHeightM: number;
}

export interface ClipHeightLayerSummary2D {
  animId: string;
  defName: string;
  dominantAltitudeBand: EntityAltitudeBand;
  peakGroundClearanceM: number;
  peakAirborneVisualLiftCellsZ: number;
  frames: ClipFrameAltitude2D[];
  nodeEnvelopes: NodeDynamicLayerEnvelope2D[];
  occlusionTransitions: LayerOcclusionTransition2D[];
}

export interface HeightLayerReport2D {
  conventions: {
    cameraTiltDeg: number;
    layersPerMeter: number;
    minParentChildSeparation: number;
    silhouetteLayerOffset: number;
    vanillaPawnBaseWorldY: number;
    vanillaLayerStepWorldY: number;
    gcfIntraLayerStepWorldY: number;
    gcfBandCentersWorldY: Record<EntityAltitudeBand, number>;
  };
  staticNodeOrderDorsal: Array<{
    rankBottomToTop: number;
    nodeId: string;
    parentId: string | null;
    bindCentroidYM: number;
    dorsalLayerOffset: number;
    eastLayerOffset: number;
    westLayerOffset: number;
    vanillaPawnWorldY: number;
    gcfStandingWorldY: number;
  }>;
  skinnedMeshOrderDorsal: Array<{
    meshId: string;
    meanMemberHeightM: number;
    layerOffset: number;
    glowLayerOffset: number;
    silhouetteLayerOffset: number;
    gcfStandingWorldY: number;
  }>;
  clipSummaries: ClipHeightLayerSummary2D[];
}

export interface Rig2DDefinition {
  defName: string;
  label: string;
  facing: 'North';
  metersPerCell: number;
  walkCycleDistance: number;
  runCycleDistance: number;
  silhouetteLayerOffset: number;
  nodes: RigNode2D[];
  skinnedMeshes: SkinnedMesh2D[];
}

export interface AuditCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface AuditReport {
  passed: boolean;
  checks: AuditCheck[];
  metrics: {
    nodeCount: number;
    capsuleCount: number;
    clipCount: number;
    minNodeLayerOffset: number;
    maxNodeLayerOffset: number;
    silhouetteLayerOffset: number;
    minParentChildLayerGap: number;
    maxBilateralLayerAsymmetry: number;
    maxFrameAngleStepDeg: number;
    maxLoopSeamError: number;
    minGroundedY: number;
  };
}

export interface RenderedClipPreviewInfo {
  gifPath: string;
  contactSheetPath: string;
  qaJsonPath: string;
  frameCount: number;
  maxMajorComponents: number;
  maxHolePixels: number;
}

export interface Rig3To2JobResult {
  status: 'ok';
  jobId: string;
  defName: string;
  rig2d: Rig2DDefinition;
  animations2d: AnimDef2D[];
  heightLayerReport: HeightLayerReport2D;
  audit: AuditReport;
  files: {
    rigJson: string;
    animJson: string;
    layerHeightJson: string;
    rigXml: string;
    animXml: string;
    previewSvg: string;
    auditJson: string;
    renderedPreviews?: Record<string, RenderedClipPreviewInfo>;
  };
}
