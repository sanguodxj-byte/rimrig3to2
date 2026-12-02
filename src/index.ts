import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_ROOT } from './rig3d/assetRegistry.js';
import { solveBiomechanicalSequence } from './rig3d/biomechanicalSolver.js';
import { sampleGlbRigSequence } from './rig3d/glbHeadlessSampler.js';
import {
  buildTopDownNodes2D,
  loadQuadrupedMappingProfile,
  roundNum,
} from './mapper3to2/topDownProjector.js';
import {
  buildHeightLayerReport,
  solveBindHeightTo2DLayers,
} from './mapper3to2/heightLayerSolver.js';
import { solveAnimations3DTo2D } from './mapper3to2/pose3dTo2dSolver.js';
import { buildSkinnedMeshes2D } from './mapper3to2/capsuleBuilder2d.js';
import {
  loadAndCoupleExternalRig2D,
  solveExternalRigRetargetedAnimations,
  stageAndRenderOfflineLbsGif,
} from './mapper3to2/externalRigRetargeter.js';
import { auditRig2DBundle } from './audit/rig2dAuditor.js';
import { writeOutputBundle } from './exporters/bundleWriter.js';
import type {
  AnimDef2D,
  ClipHeightLayerSummary2D,
  HeightLayerReport2D,
  JobSpec,
  RenderedClipPreviewInfo,
  Rig2DDefinition,
  Rig3To2JobResult,
} from './types/rig2d.js';

export { PROJECT_ROOT, loadAssetCatalog } from './rig3d/assetRegistry.js';
export { solveBiomechanicalSequence } from './rig3d/biomechanicalSolver.js';
export { sampleGlbRigSequence } from './rig3d/glbHeadlessSampler.js';
export {
  solveBindHeightTo2DLayers,
  evaluateClipDynamicHeightLayers,
  buildHeightLayerReport,
} from './mapper3to2/heightLayerSolver.js';
export {
  loadAndCoupleExternalRig2D,
  solveExternalRigRetargetedAnimations,
  stageAndRenderOfflineLbsGif,
} from './mapper3to2/externalRigRetargeter.js';
export {
  solveOrthoMultiViewCameras,
  projectWorldAnchorToOrthoPx,
  classifyForegroundOccluderMeshes,
} from './multiview/orthoMultiViewSolver.js';
export type * from './multiview/orthoMultiViewSolver.js';
export type * from './types/rig3d.js';
export type * from './types/rig2d.js';

/**
 * Pure programmatic Agent entrypoint: solves a 3D skeletal rig + clip set,
 * resolves static & dynamic 3D-height -> 2D-layer stratification (or retargets
 * onto an existing external RimWorld 2D GiantRigDef), and emits a verified
 * RimWorld top-down 2D skeletal rig, animation bundle, and optional LBS GIF preview.
 */
export async function executeRig3To2Job(spec: JobSpec): Promise<Rig3To2JobResult> {
  if (!spec.jobId || !spec.defName) {
    throw new Error('JobSpec requires non-empty jobId and defName');
  }

  const seq3d =
    spec.source.mode === 'biomechanical_procedural'
      ? solveBiomechanicalSequence(spec.source.speciesId ?? 'dog', spec.clips)
      : await sampleGlbRigSequence({
          assetId: spec.source.assetId,
          customGlbPath: spec.source.customGlbPath,
          targetHeightM: spec.source.targetHeightM,
          clips: spec.clips,
        });

  let rig2d: Rig2DDefinition;
  let animations2d: AnimDef2D[];
  let clipHeightSummaries: ClipHeightLayerSummary2D[];
  let heightLayerReport: HeightLayerReport2D;
  let parsedExt: ReturnType<typeof loadAndCoupleExternalRig2D> | null = null;

  if (spec.externalTargetRig) {
    const extXmlPath = path.resolve(PROJECT_ROOT, spec.externalTargetRig.rigXmlPath);
    parsedExt = loadAndCoupleExternalRig2D({
      rigXmlPath: extXmlPath,
      seq3d,
      metersPerCell: spec.projection.metersPerCell,
      cameraTiltDeg: spec.projection.cameraTiltDeg,
    });
    rig2d = parsedExt.rig2d;

    const solved = solveExternalRigRetargetedAnimations({
      parsedRig: parsedExt,
      seq3d,
    });
    animations2d = solved.animations2d;
    clipHeightSummaries = solved.clipHeightSummaries;

    heightLayerReport = buildHeightLayerReport({
      nodes2d: rig2d.nodes,
      skinnedMeshes: rig2d.skinnedMeshes,
      silhouetteLayerOffset: rig2d.silhouetteLayerOffset,
      layersPerMeter: parsedExt.layersPerMeter,
      cameraTiltDeg: parsedExt.cameraTiltDeg,
      clipSummaries: clipHeightSummaries,
      anims2d: animations2d,
    });
  } else {
    const profile = loadQuadrupedMappingProfile();
    const solvedLayers = solveBindHeightTo2DLayers({
      bindFrame: seq3d.bindFrame,
      chiralitySign: seq3d.chiralitySign,
      normalizedHeightM: seq3d.normalizedHeightM,
      profile,
      cameraTiltDeg: spec.projection.cameraTiltDeg,
      baseRootLayerOffset: spec.projection.baseRootLayerOffset,
      layerSpan: spec.projection.layerSpan,
    });

    const nodes2d = buildTopDownNodes2D(
      seq3d.bindFrame,
      seq3d.chiralitySign,
      spec,
      profile,
      solvedLayers,
    );
    const skinnedMeshes = buildSkinnedMeshes2D({
      defName: spec.defName,
      texFolderPath: spec.texFolderPath,
      bindFrame: seq3d.bindFrame,
      nodes2d,
      profile,
      metersPerCell: spec.projection.metersPerCell,
      solvedLayers,
    });

    const bodyLenCells = Math.max(
      0.8,
      Math.abs(
        (nodes2d.find((n) => n.nodeId === 'skull')?.worldBindPivotXZ[1] ?? 0.6) -
          (nodes2d.find((n) => n.nodeId === 'pelvis')?.worldBindPivotXZ[1] ?? -0.6),
      ),
    );

    rig2d = {
      defName: spec.defName,
      label: spec.label ?? spec.defName,
      facing: 'North',
      metersPerCell: spec.projection.metersPerCell,
      walkCycleDistance: roundNum(bodyLenCells * 0.85, 3),
      runCycleDistance: roundNum(bodyLenCells * 1.55, 3),
      silhouetteLayerOffset: solvedLayers.silhouetteLayerOffset,
      nodes: nodes2d,
      skinnedMeshes,
    };

    const solvedAnims = solveAnimations3DTo2D({
      defName: spec.defName,
      bindFrame: seq3d.bindFrame,
      clips3d: seq3d.clips,
      nodes2d,
      chiralitySign: seq3d.chiralitySign,
      metersPerCell: spec.projection.metersPerCell,
      normalizedHeightM: seq3d.normalizedHeightM,
      layersPerMeter: solvedLayers.layersPerMeter,
      silhouetteLayerOffset: solvedLayers.silhouetteLayerOffset,
      cameraTiltDeg: solvedLayers.cameraTiltDeg,
    });
    animations2d = solvedAnims.animations2d;
    clipHeightSummaries = solvedAnims.clipHeightSummaries;

    heightLayerReport = buildHeightLayerReport({
      nodes2d,
      skinnedMeshes,
      silhouetteLayerOffset: solvedLayers.silhouetteLayerOffset,
      layersPerMeter: solvedLayers.layersPerMeter,
      cameraTiltDeg: solvedLayers.cameraTiltDeg,
      clipSummaries: clipHeightSummaries,
      anims2d: animations2d,
    });
  }

  const audit = auditRig2DBundle(seq3d, rig2d, animations2d, heightLayerReport);
  if (!audit.passed) {
    const failed = audit.checks
      .filter((c) => !c.passed)
      .map((c) => `${c.name}: ${c.detail}`)
      .join('; ');
    throw new Error(`Rig3To2 invariant gate failed: ${failed}`);
  }

  const outDir = spec.outputDir
    ? path.resolve(PROJECT_ROOT, spec.outputDir)
    : path.join(PROJECT_ROOT, 'output', spec.jobId);

  const files: Rig3To2JobResult['files'] = writeOutputBundle({
    outDir,
    defName: rig2d.defName,
    rig2d,
    animations2d,
    heightLayerReport,
    audit,
  });

  if (spec.externalTargetRig?.renderGif && parsedExt) {
    const renderedPreviews: Record<string, RenderedClipPreviewInfo> =
      stageAndRenderOfflineLbsGif({
        jobId: spec.jobId,
        outDir,
        parsedRig: parsedExt,
        animations2d,
        externalSpec: spec.externalTargetRig,
      });
    files.renderedPreviews = renderedPreviews;
  }

  return {
    status: 'ok',
    jobId: spec.jobId,
    defName: rig2d.defName,
    rig2d,
    animations2d,
    heightLayerReport,
    audit,
    files,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const specArg = process.argv[2];
  if (!specArg) {
    process.stderr.write(
      JSON.stringify({ status: 'error', error: 'Missing JSON spec path argument' }) + '\n',
    );
    process.exit(1);
  }
  const specPath = path.resolve(process.cwd(), specArg);
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf-8')) as JobSpec;
  executeRig3To2Job(spec)
    .then((res) => {
      process.stdout.write(
        JSON.stringify(
          {
            status: res.status,
            jobId: res.jobId,
            defName: res.defName,
            audit: res.audit,
            files: res.files,
          },
          null,
          2,
        ) + '\n',
      );
    })
    .catch((err: unknown) => {
      process.stderr.write(
        JSON.stringify({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        }) + '\n',
      );
      process.exit(1);
    });
}
