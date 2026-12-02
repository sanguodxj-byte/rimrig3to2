import fs from 'node:fs';
import path from 'node:path';
import { serializeGiantAnimDefsXml, serializeGiantRigDefXml } from './rimworldXmlWriter.js';
import type {
  AnimDef2D,
  AuditReport,
  HeightLayerReport2D,
  Rig2DDefinition,
} from '../types/rig2d.js';

export function renderTopDownRigSvg(
  rig: Rig2DDefinition,
  heightReport: HeightLayerReport2D,
): string {
  const mapSize = 640;
  const totalWidth = 1080;
  const cx = mapSize / 2;
  const cy = mapSize / 2;

  let maxSpan = 1.2;
  for (const n of rig.nodes) {
    maxSpan = Math.max(
      maxSpan,
      Math.abs(n.worldBindPivotXZ[0]) + 0.5,
      Math.abs(n.worldBindPivotXZ[1]) + 0.5,
      Math.abs(n.worldBindTipXZ[0]) + 0.5,
      Math.abs(n.worldBindTipXZ[1]) + 0.5,
    );
  }
  const pxPerCell = (mapSize * 0.42) / maxSpan;
  const toScreen = (xz: [number, number]): [number, number] => [
    Math.round((cx + xz[0] * pxPerCell) * 100) / 100,
    Math.round((cy - xz[1] * pxPerCell) * 100) / 100,
  ];

  const nodeById = new Map(rig.nodes.map((n) => [n.nodeId, n]));
  const capsuleSvg: string[] = [];
  for (const sm of rig.skinnedMeshes) {
    const stroke =
      sm.meshId === 'Axial'
        ? '#38bdf8'
        : sm.meshId.startsWith('Fore')
          ? '#f59e0b'
          : '#34d399';
    for (const cap of sm.capsules) {
      const [x1, y1] = toScreen(cap.startXZ);
      const [x2, y2] = toScreen(cap.endXZ);
      const rPx = Math.max(4, Math.round(cap.radius * pxPerCell * 2));
      capsuleSvg.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-opacity="0.22" stroke-width="${rPx}" stroke-linecap="round"/>`,
      );
    }
  }

  const boneLines: string[] = [];
  const jointDots: string[] = [];
  for (const n of rig.nodes) {
    const [x1, y1] = toScreen(n.worldBindPivotXZ);
    const [x2, y2] = toScreen(n.worldBindTipXZ);
    if (n.parentId && nodeById.has(n.parentId)) {
      const p = nodeById.get(n.parentId)!;
      const [px, py] = toScreen(p.worldBindPivotXZ);
      boneLines.push(
        `<line x1="${px}" y1="${py}" x2="${x1}" y2="${y1}" stroke="#64748b" stroke-width="1.5" stroke-dasharray="3,3"/>`,
      );
    }
    boneLines.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#f8fafc" stroke-width="2.5" stroke-linecap="round"/>`,
    );
    const dotColor = n.role.includes('left')
      ? '#fb7185'
      : n.role.includes('right')
        ? '#60a5fa'
        : '#fbbf24';
    jointDots.push(
      `<circle cx="${x1}" cy="${y1}" r="4.2" fill="${dotColor}" stroke="#0f172a" stroke-width="1.2"/>`,
      `<text x="${x1 + 6}" y="${y1 - 4}" fill="#cbd5e1" font-family="monospace" font-size="10">${n.nodeId}</text>`,
    );
  }

  // Right-hand panel: 3D Elevation (m) -> 2D Dorsal Layer Stratification Table
  const sortedTopDown = [...heightReport.staticNodeOrderDorsal].reverse();
  const layerRows: string[] = [];
  const rowStartY = 74;
  const rowStepY = 25;

  sortedTopDown.forEach((entry, idx) => {
    const ry = rowStartY + idx * rowStepY;
    const tagColor = entry.nodeId.endsWith('_left')
      ? '#fb7185'
      : entry.nodeId.endsWith('_right')
        ? '#60a5fa'
        : '#fbbf24';
    layerRows.push(
      `<rect x="660" y="${ry - 13}" width="396" height="21" rx="3" fill="#111827" stroke="#1e293b" stroke-width="0.8"/>`,
      `<text x="668" y="${ry + 1}" fill="${tagColor}" font-family="monospace" font-size="10.5">${entry.nodeId}</text>`,
      `<text x="822" y="${ry + 1}" fill="#94a3b8" font-family="monospace" font-size="10">Y3D=${entry.bindCentroidYM.toFixed(3)}m</text>`,
      `<text x="916" y="${ry + 1}" fill="#f8fafc" font-family="monospace" font-size="10">L=${entry.dorsalLayerOffset.toFixed(2)}</text>`,
      `<text x="984" y="${ry + 1}" fill="#64748b" font-family="monospace" font-size="9.5">E:${entry.eastLayerOffset.toFixed(1)}</text>`,
    );
  });

  const silY = rowStartY + sortedTopDown.length * rowStepY + 8;
  layerRows.push(
    `<rect x="660" y="${silY - 13}" width="396" height="22" rx="3" fill="#1e1b4b" stroke="#4338ca" stroke-width="0.9"/>`,
    `<text x="668" y="${silY + 2}" fill="#a5b4fc" font-family="monospace" font-size="10.5">silhouette_underlay_floor</text>`,
    `<text x="916" y="${silY + 2}" fill="#c7d2fe" font-family="monospace" font-size="10.5">L=${heightReport.conventions.silhouetteLayerOffset.toFixed(2)}</text>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${mapSize}" viewBox="0 0 ${totalWidth} ${mapSize}">
  <rect width="${totalWidth}" height="${mapSize}" fill="#0b0f19"/>
  <line x1="${mapSize}" y1="0" x2="${mapSize}" y2="${mapSize}" stroke="#1e293b" stroke-width="1.5"/>
  <line x1="${cx}" y1="24" x2="${cx}" y2="${mapSize - 24}" stroke="#1e293b" stroke-width="1"/>
  <line x1="24" y1="${cy}" x2="${mapSize - 24}" y2="${cy}" stroke="#1e293b" stroke-width="1"/>
  <text x="${cx + 8}" y="38" fill="#94a3b8" font-family="monospace" font-size="11">NORTH (+Z)</text>
  <text x="32" y="${cy - 8}" fill="#fb7185" font-family="monospace" font-size="11">LEFT (-X)</text>
  <text x="${mapSize - 96}" y="${cy - 8}" fill="#60a5fa" font-family="monospace" font-size="11">RIGHT (+X)</text>
  <g id="capsules">${capsuleSvg.join('\n    ')}</g>
  <g id="bones">${boneLines.join('\n    ')}</g>
  <g id="joints">${jointDots.join('\n    ')}</g>
  <text x="660" y="34" fill="#f8fafc" font-family="monospace" font-size="12" font-weight="bold">3D HEIGHT -&gt; 2D LAYER STRATIFICATION</text>
  <text x="660" y="52" fill="#94a3b8" font-family="monospace" font-size="10">Scale=${heightReport.conventions.layersPerMeter.toFixed(2)} layers/m | Tilt=${heightReport.conventions.cameraTiltDeg} deg</text>
  <g id="layer-stack">${layerRows.join('\n    ')}</g>
</svg>
`;
}

export function writeOutputBundle(options: {
  outDir: string;
  defName: string;
  rig2d: Rig2DDefinition;
  animations2d: AnimDef2D[];
  heightLayerReport: HeightLayerReport2D;
  audit: AuditReport;
}): {
  rigJson: string;
  animJson: string;
  layerHeightJson: string;
  rigXml: string;
  animXml: string;
  previewSvg: string;
  auditJson: string;
} {
  const { outDir, defName, rig2d, animations2d, heightLayerReport, audit } = options;
  fs.mkdirSync(outDir, { recursive: true });

  const rigJson = path.join(outDir, 'rig_2d.json');
  const animJson = path.join(outDir, 'anim_2d.json');
  const layerHeightJson = path.join(outDir, 'layer_height_2d.json');
  const rigXml = path.join(outDir, `GiantRigDef_${defName}.xml`);
  const animXml = path.join(outDir, `GiantAnimDefs_${defName}.xml`);
  const previewSvg = path.join(outDir, 'topdown_bind_preview.svg');
  const auditJson = path.join(outDir, 'audit_report.json');

  fs.writeFileSync(rigJson, JSON.stringify(rig2d, null, 2), 'utf-8');
  fs.writeFileSync(animJson, JSON.stringify(animations2d, null, 2), 'utf-8');
  fs.writeFileSync(layerHeightJson, JSON.stringify(heightLayerReport, null, 2), 'utf-8');
  fs.writeFileSync(rigXml, serializeGiantRigDefXml(rig2d, animations2d), 'utf-8');
  fs.writeFileSync(animXml, serializeGiantAnimDefsXml(animations2d), 'utf-8');
  fs.writeFileSync(previewSvg, renderTopDownRigSvg(rig2d, heightLayerReport), 'utf-8');
  fs.writeFileSync(auditJson, JSON.stringify(audit, null, 2), 'utf-8');

  return {
    rigJson,
    animJson,
    layerHeightJson,
    rigXml,
    animXml,
    previewSvg,
    auditJson,
  };
}
