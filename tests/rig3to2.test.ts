import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyForegroundOccluderMeshes,
  executeRig3To2Job,
  loadAssetCatalog,
  PROJECT_ROOT,
  projectWorldAnchorToOrthoPx,
  solveOrthoMultiViewCameras,
} from '../src/index.js';

test('asset catalog indexes pure 3D skeleton and animation GLBs with zero 3D meshes/materials/images', () => {
  const catalog = loadAssetCatalog();
  assert.equal(catalog.animals.length, 9);
  assert.equal(catalog.externalAnimations.length, 8);
  assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'assets', 'models')), false);
  assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'presets', 'modeling_parts.json')), false);

  const assertMeshlessGlb = (p: string, expectedBytes: number) => {
    assert.ok(fs.existsSync(p), `Missing pure skeleton/anim GLB: ${p}`);
    const raw = fs.readFileSync(p);
    assert.equal(raw.length, expectedBytes);
    const jsonLen = raw.readUInt32LE(12);
    const gltf = JSON.parse(raw.subarray(20, 20 + jsonLen).toString('utf-8'));
    assert.equal(gltf.meshes, undefined, `3D meshes must be stripped in ${p}`);
    assert.equal(gltf.materials, undefined, `3D materials must be stripped in ${p}`);
    assert.equal(gltf.textures, undefined, `3D textures must be stripped in ${p}`);
    assert.equal(gltf.images, undefined, `3D images must be stripped in ${p}`);
  };

  for (const a of catalog.animals) {
    assert.ok(a.file.startsWith('assets/skeletons/'));
    assertMeshlessGlb(path.join(PROJECT_ROOT, a.file), a.bytes);
  }
  for (const c of catalog.externalAnimations) {
    assert.ok(c.file.startsWith('assets/animations/'));
    assertMeshlessGlb(path.join(PROJECT_ROOT, c.file), c.bytes);
  }
});

test('GLB 3D skeleton (quaternius_wolf) solves 2D rig, directional height layers, and Death/Attack altitude gating', async () => {
  const spec = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'specs', 'wolf_quadruped_3to2.json'), 'utf-8'),
  );
  const res = await executeRig3To2Job({
    ...spec,
    jobId: 'test_wolf_glb',
    clips: [
      ...spec.clips,
      {
        animId: 'Death',
        sourceClipName: 'AnimalArmature|Death',
        durationTicks: 60,
        sampleSteps: 16,
        loop: false,
      },
    ],
  });

  assert.equal(res.status, 'ok');
  assert.equal(res.audit.passed, true);
  assert.equal(res.audit.checks.length, 11);
  assert.equal(res.rig2d.nodes.length, 20);
  assert.ok(fs.existsSync(res.files.layerHeightJson));

  // Verify East/West directional camera-depth layer inversion & mirror symmetry
  const foreL = res.rig2d.nodes.find((n) => n.nodeId === 'fore_upper_left')!;
  const foreR = res.rig2d.nodes.find((n) => n.nodeId === 'fore_upper_right')!;
  const thorax = res.rig2d.nodes.find((n) => n.nodeId === 'thorax_core')!;

  assert.equal(foreL.layerOffset, foreR.layerOffset, 'Dorsal left/right limb layer must match');
  assert.ok(
    foreR.heightLayer.directionalLayerOffsets.east > thorax.heightLayer.directionalLayerOffsets.east &&
      foreL.heightLayer.directionalLayerOffsets.east < thorax.heightLayer.directionalLayerOffsets.east,
    'Facing East must place right limb in front of thorax and left limb behind thorax',
  );
  assert.equal(
    foreL.heightLayer.directionalLayerOffsets.east,
    foreR.heightLayer.directionalLayerOffsets.west,
    'East/West side-sector layers must mirror symmetrically',
  );

  // Verify Death clip locks to DeadCorpse altitude band with zero airborne lift
  const deathSummary = res.heightLayerReport.clipSummaries.find((c) => c.animId === 'Death')!;
  assert.equal(deathSummary.dominantAltitudeBand, 'DeadCorpse');
  assert.equal(deathSummary.peakAirborneVisualLiftCellsZ, 0);
});

test('3D height solver distinguishes Shiba curled dorsal tail from Wolf hanging tail and detects Pounce airborne band', async () => {
  const shibaRes = await executeRig3To2Job({
    jobId: 'test_shiba_tail',
    defName: 'GCF_Rig_ShibaInu',
    source: { mode: 'glb_asset', assetId: 'quaternius_shiba' },
    projection: {
      metersPerCell: 0.55,
      textureResolution: 512,
      axialDrawSizeCells: 1.9,
      limbDrawSizeCells: 1.1,
    },
    clips: [
      { animId: 'Idle', sourceClipName: 'AnimalArmature|Idle', durationTicks: 90, sampleSteps: 16, loop: true },
    ],
  });
  assert.equal(shibaRes.audit.passed, true);

  const catJumpRes = await executeRig3To2Job({
    jobId: 'test_m2m_cat_jump',
    defName: 'GCF_Rig_FelisCat',
    source: { mode: 'glb_asset', assetId: 'm2m_cat' },
    projection: {
      metersPerCell: 0.55,
      textureResolution: 512,
      axialDrawSizeCells: 2.0,
      limbDrawSizeCells: 1.15,
    },
    clips: [
      { animId: 'Walk', sourceClipName: 'Walk', durationTicks: 54, sampleSteps: 20, loop: true },
      { animId: 'Jump', sourceClipName: 'Jump', durationTicks: 48, sampleSteps: 24, loop: false },
    ],
  });
  assert.equal(catJumpRes.audit.passed, true);

  const tigerPounceRes = await executeRig3To2Job({
    jobId: 'test_tiger_pounce',
    defName: 'GCF_Rig_PantheraTigris',
    source: { mode: 'biomechanical_procedural', speciesId: 'tiger' },
    projection: {
      metersPerCell: 0.7,
      textureResolution: 512,
      axialDrawSizeCells: 2.8,
      limbDrawSizeCells: 1.5,
    },
    clips: [
      { animId: 'Gallop', gaitId: 'gallop_rotary', durationTicks: 40, sampleSteps: 20, loop: true },
      { animId: 'Pounce', gaitId: 'predator_pounce', durationTicks: 48, sampleSteps: 24, loop: false },
    ],
  });
  assert.equal(tigerPounceRes.audit.passed, true);

  const pounceSummary = tigerPounceRes.heightLayerReport.clipSummaries.find(
    (c) => c.animId === 'Pounce',
  )!;
  assert.ok(
    pounceSummary.dominantAltitudeBand === 'LowSkimAirborne' ||
      pounceSummary.dominantAltitudeBand === 'HighAirborne',
    `Expected airborne altitude band during Pounce leap, got ${pounceSummary.dominantAltitudeBand}`,
  );
  assert.ok(pounceSummary.peakAirborneVisualLiftCellsZ > 0);

  const pounceForeL = pounceSummary.nodeEnvelopes.find(
    (e) => e.nodeId === 'fore_paw_left',
  )!;
  assert.ok(
    pounceForeL.maxDynamicLayerOffset > pounceForeL.bindLayerOffset,
    'Forepaw 3D pounce lift must elevate dynamic 2D layer above bind layerOffset',
  );
});

test('external GiantRigDef retargeter delivers high-amplitude fold-free limb excursion for both Run and Trot', async () => {
  const zinogreXml = 'D:/rimmod/[GCF]Zinogre/1.7/Defs/GiantRig_Zinogre.xml';
  if (!fs.existsSync(zinogreXml)) return;

  const res = await executeRig3To2Job({
    jobId: 'test_zinogre_retarget_amp',
    defName: 'GCF_Rig_Zinogre',
    source: { mode: 'glb_asset', assetId: 'm2m_dog', targetHeightM: 3.2 },
    projection: {
      metersPerCell: 0.92,
      textureResolution: 512,
      axialDrawSizeCells: 3.427438,
      limbDrawSizeCells: 1.798347,
      cameraTiltDeg: 22,
    },
    externalTargetRig: {
      rigXmlPath: zinogreXml,
      renderGif: false,
    },
    clips: [
      { animId: 'Run', sourceClipName: 'Run', durationTicks: 36, sampleSteps: 36, loop: true },
      { animId: 'Trot', sourceClipName: 'Trot', durationTicks: 36, sampleSteps: 36, loop: true },
    ],
  });

  assert.equal(res.audit.passed, true);
  for (const clipId of ['Run', 'Trot']) {
    const anim = res.animations2d.find((a) => a.animId === clipId)!;
    const thorax = anim.tracks.find((t) => t.nodeId === 'thorax_core')!;
    const foreU = anim.tracks.find((t) => t.nodeId === 'fore_upper_left')!;
    const hindT = anim.tracks.find((t) => t.nodeId === 'hind_thigh_left')!;

    const maxThoraxPitch = Math.max(...thorax.keyframes.map((k) => Math.abs(k.sagittalPitch ?? 0)));
    assert.ok(maxThoraxPitch <= 1.65, `${clipId} dorsal thorax pitch must stay fold-free <= 1.65 deg`);

    const foreAngles = foreU.keyframes.map((k) => k.angle);
    const foreL = anim.tracks.find((t) => t.nodeId === 'fore_lower_left')!;
    const foreLowerAngles = foreL.keyframes.map((k) => k.angle);
    const hindAngles = hindT.keyframes.map((k) => k.angle);
    const hindPitches = hindT.keyframes.map((k) => k.sagittalPitch ?? 0);
    const hindFlaps = hindT.keyframes.map((k) => k.coronalFlap ?? 0);
    const hindPawR = anim.tracks.find((t) => t.nodeId === 'hind_paw_right')!;
    const pawRAngles = hindPawR.keyframes.map((k) => k.angle);

    assert.ok(
      Math.max(...foreAngles) - Math.min(...foreAngles) >= 30,
      `${clipId} fore_upper_left planar swing span must be >= 30 deg`,
    );
    const meanForeUpperLeft = foreAngles.reduce((a, b) => a + b, 0) / foreAngles.length;
    const meanForeLowerLeft =
      foreLowerAngles.reduce((a, b) => a + b, 0) / foreLowerAngles.length;
    assert.ok(
      meanForeUpperLeft <= -2.0 &&
        meanForeLowerLeft <= -6.0 &&
        meanForeUpperLeft + meanForeLowerLeft <= -10.5,
      `${clipId} left forelimb must maintain natural outward rest spread (upper=${meanForeUpperLeft}, lower=${meanForeLowerLeft})`,
    );
    const meanHindLeftAngle = hindAngles.reduce((a, b) => a + b, 0) / hindAngles.length;
    assert.ok(
      meanHindLeftAngle <= -16,
      `${clipId} hind_thigh_left must maintain inward lupine rest tuck <= -16 deg, got ${meanHindLeftAngle}`,
    );
    const hindSpan = Math.max(...hindAngles) - Math.min(...hindAngles);
    assert.ok(
      hindSpan >= 14 && hindSpan <= 28,
      `${clipId} hind_thigh_left planar lateral flare span must be suppressed into [14, 28] deg, got ${hindSpan}`,
    );
    assert.ok(
      Math.max(...hindPitches) - Math.min(...hindPitches) >= 50,
      `${clipId} hind_thigh_left longitudinal sagittal pitch span must be >= 50 deg`,
    );
    assert.ok(
      Math.min(...hindFlaps) >= 22,
      `${clipId} hind_thigh_left coronal vertical-plane projection must be >= 22 deg`,
    );
    const meanPawRAngle = pawRAngles.reduce((a, b) => a + b, 0) / pawRAngles.length;
    assert.ok(
      meanPawRAngle <= -22 && Math.max(...pawRAngles.map((a) => Math.abs(a))) <= 32,
      `${clipId} hind_paw_right must turn forward with bounded ankle LBS twist <= 32 deg, got mean=${meanPawRAngle}`,
    );

    if (clipId === 'Run') {
      const countDirectionFlips = (vals: number[]): number => {
        const uN = vals.length - 1;
        const diffs = Array.from({ length: uN }, (_, k) => vals[(k + 1) % uN] - vals[k]);
        let flips = 0;
        for (let k = 0; k < uN; k++) {
          const d0 = diffs[k];
          const d1 = diffs[(k + 1) % uN];
          if (Math.abs(d0) > 1e-4 && Math.abs(d1) > 1e-4 && d0 * d1 < 0) flips++;
        }
        return flips;
      };

      for (const axialId of ['thorax_core', 'pelvis', 'neck_base', 'skull', 'tail_seg1', 'tail_tip']) {
        const tr = anim.tracks.find((t) => t.nodeId === axialId)!;
        const flips = countDirectionFlips(tr.keyframes.map((k) => k.angle));
        assert.ok(
          flips <= 2,
          `Run ${axialId} must follow a single-harmonic smooth wave (<= 2 reversals), got ${flips}`,
        );
      }

      const maxRunThoraxYaw = Math.max(...thorax.keyframes.map((k) => Math.abs(k.angle)));
      const maxRunRootDx = Math.max(...thorax.keyframes.map((k) => Math.abs(k.offset?.[0] ?? 0)));
      const maxRunRootDz = Math.max(...thorax.keyframes.map((k) => Math.abs(k.offset?.[1] ?? 0)));
      assert.ok(maxRunThoraxYaw <= 1.5, `Run thorax yaw must stay streamlined <= 1.5 deg, got ${maxRunThoraxYaw}`);
      assert.ok(maxRunRootDx <= 0.015, `Run root dx must avoid sideways shudder <= 0.015 cells, got ${maxRunRootDx}`);
      assert.ok(maxRunRootDz <= 0.045, `Run root dz must avoid fore-aft lurching <= 0.045 cells, got ${maxRunRootDz}`);
    }
  }
});

test('silverback gorilla (Gorilla beringei) crutch-vaulting template solves wide-rail straight-piston locomotion', async () => {
  const zinogreXml = 'D:/rimmod/[GCF]Zinogre/1.7/Defs/GiantRig_Zinogre.xml';
  if (!fs.existsSync(zinogreXml)) return;

  const res = await executeRig3To2Job({
    jobId: 'test_zinogre_gorilla_crutch',
    defName: 'GCF_Rig_Zinogre',
    source: { mode: 'biomechanical_procedural', speciesId: 'gorilla', targetHeightM: 3.2 },
    projection: {
      metersPerCell: 0.92,
      textureResolution: 512,
      axialDrawSizeCells: 3.427438,
      limbDrawSizeCells: 1.798347,
      cameraTiltDeg: 22,
    },
    externalTargetRig: {
      rigXmlPath: zinogreXml,
      renderGif: false,
    },
    clips: [
      { animId: 'Walk', gaitId: 'gorilla_knuckle_walk', durationTicks: 48, sampleSteps: 48, loop: true },
      { animId: 'Trot', gaitId: 'gorilla_crutch_trot', durationTicks: 36, sampleSteps: 36, loop: true },
      { animId: 'Run', gaitId: 'gorilla_crutch_gallop', durationTicks: 36, sampleSteps: 36, loop: true },
    ],
  });

  assert.equal(res.audit.passed, true);

  const runAnim = res.animations2d.find((a) => a.animId === 'Run')!;
  const foreUL = runAnim.tracks.find((t) => t.nodeId === 'fore_upper_left')!;
  const foreUR = runAnim.tracks.find((t) => t.nodeId === 'fore_upper_right')!;
  const hindTL = runAnim.tracks.find((t) => t.nodeId === 'hind_thigh_left')!;
  const lumbar = runAnim.tracks.find((t) => t.nodeId === 'lumbar')!;
  const tailSeg2 = runAnim.tracks.find((t) => t.nodeId === 'tail_seg2')!;

  // 1. Suppressed lateral frog-swim yaw on fore_upper_left (<= 22 deg span vs >30 deg in dog mode)
  //    paired with strong sagittal crutch-piston pitch (>= 62 deg span) and retraction coronalFlap (>= 18 deg)
  const foreYawSpan =
    Math.max(...foreUL.keyframes.map((k) => k.angle)) -
    Math.min(...foreUL.keyframes.map((k) => k.angle));
  const forePitchSpan =
    Math.max(...foreUL.keyframes.map((k) => k.sagittalPitch ?? 0)) -
    Math.min(...foreUL.keyframes.map((k) => k.sagittalPitch ?? 0));
  const maxForeRetractFlap = Math.max(...foreUL.keyframes.map((k) => k.coronalFlap ?? 0));
  assert.ok(
    foreYawSpan <= 22.0,
    `Gorilla Run fore_upper_left planar yaw span must stay bounded <= 22 deg (zero frog splay), got ${foreYawSpan}`,
  );
  assert.ok(
    forePitchSpan >= 62.0,
    `Gorilla Run fore_upper_left sagittal piston pitch span must be >= 62 deg, got ${forePitchSpan}`,
  );
  assert.ok(
    maxForeRetractFlap >= 18.0,
    `Gorilla Run fore_upper_left must engage retraction coronal adduction >= 18 deg, got ${maxForeRetractFlap}`,
  );

  // 2. Distinct lead/trail phase offset between LF and RF in Run (>= 4 frames apart out of 36, not simultaneous!)
  const peakIdxL = foreUL.keyframes
    .slice(0, -1)
    .reduce((best, k, idx, arr) => ((k.sagittalPitch ?? 0) > (arr[best].sagittalPitch ?? 0) ? idx : best), 0);
  const peakIdxR = foreUR.keyframes
    .slice(0, -1)
    .reduce((best, k, idx, arr) => ((k.sagittalPitch ?? 0) > (arr[best].sagittalPitch ?? 0) ? idx : best), 0);
  const rawPhaseDist = Math.abs(peakIdxL - peakIdxR);
  const cycPhaseDist = Math.min(rawPhaseDist, 36 - rawPhaseDist);
  assert.ok(
    cycPhaseDist >= 4 && cycPhaseDist <= 12,
    `Gorilla Run LF/RF strike peaks must stagger by 4..12 frames (got LF@${peakIdxL}, RF@${peakIdxR}, dist=${cycPhaseDist})`,
  );

  // 3. Strong compact inner-rail hindlimb sagittal tuck & vault (>= 78 deg pitch span, <= 18 deg planar flare)
  const hindYawSpan =
    Math.max(...hindTL.keyframes.map((k) => k.angle)) -
    Math.min(...hindTL.keyframes.map((k) => k.angle));
  const hindPitchSpan =
    Math.max(...hindTL.keyframes.map((k) => k.sagittalPitch ?? 0)) -
    Math.min(...hindTL.keyframes.map((k) => k.sagittalPitch ?? 0));
  assert.ok(
    hindYawSpan <= 18.0,
    `Gorilla Run hind_thigh_left planar flare span must stay tight <= 18 deg, got ${hindYawSpan}`,
  );
  assert.ok(
    hindPitchSpan >= 78.0,
    `Gorilla Run hind_thigh_left sagittal vault pitch span must be >= 78 deg, got ${hindPitchSpan}`,
  );

  // 4. Active lumbar sagittal vault coil (>= 6 deg pitch span) & near-zero Run lateral tail wag (<= 0.6 deg)
  const lumbarPitchSpan =
    Math.max(...lumbar.keyframes.map((k) => k.sagittalPitch ?? 0)) -
    Math.min(...lumbar.keyframes.map((k) => k.sagittalPitch ?? 0));
  const tailYawSpan =
    Math.max(...tailSeg2.keyframes.map((k) => k.angle)) -
    Math.min(...tailSeg2.keyframes.map((k) => k.angle));
  assert.ok(
    lumbarPitchSpan >= 6.0,
    `Gorilla Run lumbar sagittal coil-vault pitch span must be >= 6 deg, got ${lumbarPitchSpan}`,
  );
  assert.ok(
    tailYawSpan <= 0.6,
    `Gorilla Run tail_seg2 lateral wag span must stay near-zero <= 0.6 deg, got ${tailYawSpan}`,
  );

  // 5. Gorilla Walk & Trot anti-jitter verification:
  //    - Zero per-step longitudinal body lurching in Walk (dz == 0, neck/skull pitch == 0)
  //    - Bounded smooth 2nd-harmonic suspension in Trot (|dz| <= 0.015 cells)
  //    - Single-harmonic smooth axial/tail yaw waves (<= 2 direction flips per cycle)
  const countFlips = (vals: number[]): number => {
    const uN = vals.length - 1;
    const diffs = Array.from({ length: uN }, (_, k) => vals[(k + 1) % uN] - vals[k]);
    let flips = 0;
    for (let k = 0; k < uN; k++) {
      const d0 = diffs[k];
      const d1 = diffs[(k + 1) % uN];
      if (Math.abs(d0) > 1e-4 && Math.abs(d1) > 1e-4 && d0 * d1 < 0) flips++;
    }
    return flips;
  };

  const walkAnim = res.animations2d.find((a) => a.animId === 'Walk')!;
  const walkThorax = walkAnim.tracks.find((t) => t.nodeId === 'thorax_core')!;
  const walkNeck = walkAnim.tracks.find((t) => t.nodeId === 'neck_base')!;
  const walkSkull = walkAnim.tracks.find((t) => t.nodeId === 'skull')!;
  const walkForeUL = walkAnim.tracks.find((t) => t.nodeId === 'fore_upper_left')!;
  const walkHindTL = walkAnim.tracks.find((t) => t.nodeId === 'hind_thigh_left')!;

  const maxWalkDz = Math.max(...walkThorax.keyframes.map((k) => Math.abs(k.offset?.[1] ?? 0)));
  const maxWalkDx = Math.max(...walkThorax.keyframes.map((k) => Math.abs(k.offset?.[0] ?? 0)));
  const maxWalkNeckPitch = Math.max(...walkNeck.keyframes.map((k) => Math.abs(k.sagittalPitch ?? 0)));
  const maxWalkSkullPitch = Math.max(...walkSkull.keyframes.map((k) => Math.abs(k.sagittalPitch ?? 0)));

  assert.equal(maxWalkDz, 0, `Gorilla Walk root dz must be strictly 0 (zero per-step lurch), got ${maxWalkDz}`);
  assert.ok(maxWalkDx <= 0.02, `Gorilla Walk root dx must stay compact <= 0.02 cells, got ${maxWalkDx}`);
  assert.equal(maxWalkNeckPitch, 0, `Gorilla Walk neck_base pitch must be 0 (zero 4-beat pecking)`);
  assert.equal(maxWalkSkullPitch, 0, `Gorilla Walk skull pitch must be 0 (zero 4-beat pecking)`);

  for (const axialId of ['thorax_core', 'pelvis', 'neck_base', 'skull', 'tail_seg1', 'tail_tip']) {
    const tr = walkAnim.tracks.find((t) => t.nodeId === axialId)!;
    const flips = countFlips(tr.keyframes.map((k) => k.angle));
    assert.ok(
      flips <= 2,
      `Gorilla Walk ${axialId} yaw must follow a single-harmonic smooth wave (<= 2 flips), got ${flips}`,
    );
  }

  const walkForePitchSpan =
    Math.max(...walkForeUL.keyframes.map((k) => k.sagittalPitch ?? 0)) -
    Math.min(...walkForeUL.keyframes.map((k) => k.sagittalPitch ?? 0));
  const walkHindPitchSpan =
    Math.max(...walkHindTL.keyframes.map((k) => k.sagittalPitch ?? 0)) -
    Math.min(...walkHindTL.keyframes.map((k) => k.sagittalPitch ?? 0));
  assert.ok(walkForePitchSpan >= 52.0, `Gorilla Walk forelimb stride pitch span >= 52 deg, got ${walkForePitchSpan}`);
  assert.ok(walkHindPitchSpan >= 68.0, `Gorilla Walk hindlimb stride pitch span >= 68 deg, got ${walkHindPitchSpan}`);

  const trotAnim = res.animations2d.find((a) => a.animId === 'Trot')!;
  const trotThorax = trotAnim.tracks.find((t) => t.nodeId === 'thorax_core')!;
  const maxTrotDz = Math.max(...trotThorax.keyframes.map((k) => Math.abs(k.offset?.[1] ?? 0)));
  assert.ok(maxTrotDz <= 0.015, `Gorilla Trot root dz must stay bounded <= 0.015 cells, got ${maxTrotDz}`);
});

test('building/vehicle ortho multi-view solver locks 1:1 scale, projects seat anchors, and isolates half-space foreground occluders', () => {
  const cams = solveOrthoMultiViewCameras({
    resolutionPx: 1024,
    modelBounds: {
      bmin: { x: -0.92, y: -2.45, z: 0.0 },
      bmax: { x: 0.92, y: 1.13, z: 2.38 },
    },
    target45: { x: 0, y: -0.45, z: 1.25 },
    fixedOrthoScale45M: 4.56,
    fixedOrthoScale90M: 3.84,
  });

  assert.equal(cams.top90.rotationEulerRad.x, 0);
  assert.equal(cams.top90.rotationEulerRad.y, 0);
  assert.ok(Math.abs(cams.top90.rotationEulerRad.z - Math.PI) < 1e-3);

  const ppmSouth = cams.cardinal45.south.pixelsPerMeter;
  assert.equal(ppmSouth, cams.cardinal45.east.pixelsPerMeter);
  assert.equal(ppmSouth, cams.cardinal45.north.pixelsPerMeter);
  assert.equal(ppmSouth, cams.cardinal45.west.pixelsPerMeter);

  // Centerline seat anchor x=0 must mirror symmetrically across East and West cameras
  const pEast = projectWorldAnchorToOrthoPx(cams.cardinal45.east, { x: 0, y: -0.02, z: 1.008 });
  const pWest = projectWorldAnchorToOrthoPx(cams.cardinal45.west, { x: 0, y: -0.02, z: 1.008 });
  assert.ok(Math.abs(pEast.uPx + pWest.uPx - 1024) < 0.02);
  assert.equal(pEast.vBottomUpPx, pWest.vBottomUpPx);

  const meshes = [
    {
      name: 'SeatCushionSolidTan',
      centroid: { x: 0.02, y: -0.02, z: 0.99 },
      bmin: { x: -0.2, y: -0.24, z: 0.96 },
      bmax: { x: 0.24, y: 0.2, z: 1.005 },
      isSeatOrBackrest: true,
    },
    {
      name: 'OperatorBackrestPad',
      centroid: { x: 0.02, y: 0.16, z: 1.22 },
      bmin: { x: -0.18, y: 0.14, z: 1.01 },
      bmax: { x: 0.22, y: 0.19, z: 1.42 },
      isSeatOrBackrest: true,
      isBackrest: true,
    },
    {
      name: 'RearWhipAntenna',
      centroid: { x: 0.12, y: 0.62, z: 2.05 },
      bmin: { x: 0.11, y: 0.61, z: 1.65 },
      bmax: { x: 0.13, y: 0.63, z: 2.45 },
    },
    {
      name: 'RightMainGunCradle',
      centroid: { x: -0.36, y: -0.05, z: 1.32 },
      bmin: { x: -0.52, y: -0.45, z: 1.05 },
      bmax: { x: -0.18, y: 0.35, z: 1.58 },
    },
    {
      name: 'LeftUNCheekWedge',
      centroid: { x: 0.38, y: -0.04, z: 1.35 },
      bmin: { x: 0.2, y: -0.42, z: 1.08 },
      bmax: { x: 0.56, y: 0.36, z: 1.64 },
    },
  ];

  const occCfg = {
    seatAnchor: { x: 0.025, y: -0.02, z: 1.008 },
    cockpitInnerClearX: [-0.145, 0.195] as [number, number],
  };

  const fgSouth = classifyForegroundOccluderMeshes(meshes, 'south', occCfg);
  assert.equal(fgSouth.includes('RearWhipAntenna'), false, 'Tall rear antenna must never occlude South cockpit');
  assert.equal(fgSouth.includes('SeatCushionSolidTan'), false);
  assert.equal(fgSouth.includes('RightMainGunCradle'), true);
  assert.equal(fgSouth.includes('LeftUNCheekWedge'), true);

  const fgEast = classifyForegroundOccluderMeshes(meshes, 'east', occCfg);
  assert.deepEqual(fgEast, ['RightMainGunCradle']);

  const fgWest = classifyForegroundOccluderMeshes(meshes, 'west', occCfg);
  assert.deepEqual(fgWest, ['LeftUNCheekWedge']);

  const fgNorth = classifyForegroundOccluderMeshes(meshes, 'north', occCfg);
  assert.deepEqual(fgNorth.sort(), ['OperatorBackrestPad', 'RearWhipAntenna']);
});

