import type { AnimDef2D, Rig2DDefinition } from '../types/rig2d.js';

function escXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtPair(pair: [number, number], decimals = 6): string {
  return `(${Number(pair[0].toFixed(decimals))}, ${Number(pair[1].toFixed(decimals))})`;
}

export function serializeGiantRigDefXml(
  rig: Rig2DDefinition,
  anims: AnimDef2D[],
): string {
  const findAnim = (pattern: RegExp) =>
    anims.find((a) => pattern.test(a.animId))?.defName ?? anims[0]?.defName ?? '';

  const idleDef = findAnim(/idle|stand|survey/i);
  const walkDef = findAnim(/walk|trot|stalk/i);
  const runDef = findAnim(/run|gallop/i);

  const nodeXml = rig.nodes
    .map((n) => {
      const lines = [
        '      <li>',
        `        <nodeId>${escXml(n.nodeId)}</nodeId>`,
        `        <texPath>${escXml(n.texPath)}</texPath>`,
        `        <silhouetteTexPath>${escXml(n.silhouetteTexPath)}</silhouetteTexPath>`,
        `        <silhouetteLayerOffset>${n.silhouetteLayerOffset}</silhouetteLayerOffset>`,
        `        <drawSize>${fmtPair(n.drawSize, 6)}</drawSize>`,
        `        <pivotPixel>${fmtPair(n.pivotPixel, 4)}</pivotPixel>`,
        `        <baseAngle>${n.baseAngle}</baseAngle>`,
        `        <layerOffset>${n.layerOffset}</layerOffset>`,
        `        <textureResolution>${n.textureResolution}</textureResolution>`,
        `        <hideWhenMissing>true</hideWhenMissing>`,
        `        <contributesToHitbox>true</contributesToHitbox>`,
        `        <contributesToCollision>${n.contributesToCollision}</contributesToCollision>`,
        `        <isLocomotionDrivePart>${n.isLocomotionDrivePart}</isLocomotionDrivePart>`,
        `        <sagittalDropCells>${n.sagittalDropCells}</sagittalDropCells>`,
        `        <isCoronalFlapHinge>${n.isCoronalFlapHinge}</isCoronalFlapHinge>`,
      ];
      if (n.parentId && n.parentSocketPixel) {
        lines.push(`        <parentId>${escXml(n.parentId)}</parentId>`);
        lines.push(`        <parentSocketPixel>${fmtPair(n.parentSocketPixel, 4)}</parentSocketPixel>`);
      }
      lines.push('      </li>');
      return lines.join('\n');
    })
    .join('\n');

  const meshXml = rig.skinnedMeshes
    .map((m) => {
      const members = m.memberBoneIds.map((b) => `          <li>${escXml(b)}</li>`).join('\n');
      const caps = m.capsules
        .map((c) => {
          const groupLine = c.groupId
            ? `\n            <groupId>${escXml(c.groupId)}</groupId>`
            : '';
          return `          <li>
            <boneId>${escXml(c.boneId)}</boneId>${groupLine}
            <startXZ>${fmtPair(c.startXZ, 6)}</startXZ>
            <endXZ>${fmtPair(c.endXZ, 6)}</endXZ>
            <radius>${c.radius}</radius>
            <weightMultiplier>${c.weightMultiplier}</weightMultiplier>
          </li>`;
        })
        .join('\n');

      return `      <li>
        <meshId>${escXml(m.meshId)}</meshId>
        <texPath>${escXml(m.texPath)}</texPath>
        <silhouetteTexPath>${escXml(m.silhouetteTexPath)}</silhouetteTexPath>
        <silhouetteLayerOffset>${m.silhouetteLayerOffset}</silhouetteLayerOffset>
        <anchorBoneId>${escXml(m.anchorBoneId)}</anchorBoneId>
        <worldMinXZ>${fmtPair(m.worldMinXZ, 6)}</worldMinXZ>
        <worldMaxXZ>${fmtPair(m.worldMaxXZ, 6)}</worldMaxXZ>
        <layerOffset>${m.layerOffset}</layerOffset>
        <subdivisionsX>${m.subdivisionsX}</subdivisionsX>
        <subdivisionsY>${m.subdivisionsY}</subdivisionsY>
        <weightSharpness>${m.weightSharpness}</weightSharpness>
        <maxInfluences>${m.maxInfluences}</maxInfluences>
        <cullSeveredBoneTriangles>true</cullSeveredBoneTriangles>
        <suppressMemberBoneSprites>true</suppressMemberBoneSprites>
        <memberBoneIds>
${members}
        </memberBoneIds>
        <capsules>
${caps}
        </capsules>
      </li>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<Defs>
  <GiantCreatureFramework.GiantRigDef>
    <defName>${escXml(rig.defName)}</defName>
    <label>${escXml(rig.label)}</label>
    <idleAnim>${escXml(idleDef)}</idleAnim>
    <walkAnim>${escXml(walkDef)}</walkAnim>
    <runAnim>${escXml(runDef)}</runAnim>
    <useCoupledSagittalKinematics>true</useCoupledSagittalKinematics>
    <walkCycleDistance>${rig.walkCycleDistance}</walkCycleDistance>
    <runCycleDistance>${rig.runCycleDistance}</runCycleDistance>
    <nodes>
${nodeXml}
    </nodes>
    <skinnedMeshes>
${meshXml}
    </skinnedMeshes>
  </GiantCreatureFramework.GiantRigDef>
</Defs>
`;
}

export function serializeGiantAnimDefsXml(anims: AnimDef2D[]): string {
  const defsXml = anims
    .map((anim) => {
      const tracksXml = anim.tracks
        .map((tr) => {
          const kfXml = tr.keyframes
            .map((kf) => {
              const parts = [
                `<tick>${kf.tick}</tick>`,
                `<angle>${kf.angle}</angle>`,
              ];
              if (kf.offset) parts.push(`<offset>${fmtPair(kf.offset, 5)}</offset>`);
              if (kf.sagittalPitch !== undefined) {
                parts.push(`<sagittalPitch>${kf.sagittalPitch}</sagittalPitch>`);
              }
              if (kf.coronalFlap !== undefined) {
                parts.push(`<coronalFlap>${kf.coronalFlap}</coronalFlap>`);
              }
              parts.push(`<easing>${kf.easing}</easing>`);
              return `          <li>${parts.join('')}</li>`;
            })
            .join('\n');

          return `      <li>
        <nodeId>${escXml(tr.nodeId)}</nodeId>
        <keyframes>
${kfXml}
        </keyframes>
      </li>`;
        })
        .join('\n');

      return `  <GiantCreatureFramework.GiantAnimDef>
    <defName>${escXml(anim.defName)}</defName>
    <label>${escXml(anim.label)}</label>
    <durationTicks>${anim.durationTicks}</durationTicks>
    <loop>${anim.loop}</loop>
    <blendInTicks>${anim.blendInTicks}</blendInTicks>
    <tracks>
${tracksXml}
    </tracks>
  </GiantCreatureFramework.GiantAnimDef>`;
    })
    .join('\n\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<Defs>
${defsXml}
</Defs>
`;
}
