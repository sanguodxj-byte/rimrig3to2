import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BundledAssetId, QuadrupedSpeciesId } from '../types/rig3d.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(MODULE_DIR, '..', '..');

export interface CatalogAnimalEntry {
  id: BundledAssetId;
  file: string;
  bytes: number;
  sha256Prefix: string;
  license: string;
  source: string;
  jointCount: number;
  targetHeightM: number;
  defaultClip: string;
  relatedSpecies: QuadrupedSpeciesId;
  usesExternalM2mClips: boolean;
}

export interface CatalogAnimationEntry {
  id: string;
  clipName: string;
  file: string;
  bytes: number;
  sha256Prefix: string;
  cyclic: boolean;
}

export interface AssetCatalog {
  schemaVersion: string;
  animals: CatalogAnimalEntry[];
  externalAnimations: CatalogAnimationEntry[];
}

let cachedCatalog: AssetCatalog | null = null;

export function loadAssetCatalog(): AssetCatalog {
  if (!cachedCatalog) {
    const raw = fs.readFileSync(
      path.join(PROJECT_ROOT, 'assets', 'catalog.json'),
      'utf-8',
    );
    cachedCatalog = JSON.parse(raw) as AssetCatalog;
  }
  return cachedCatalog;
}

export function resolveAnimalEntry(assetId: BundledAssetId): CatalogAnimalEntry {
  const catalog = loadAssetCatalog();
  const found = catalog.animals.find((a) => a.id === assetId);
  if (!found) {
    throw new Error(`Unknown bundled animal assetId: ${assetId}`);
  }
  return found;
}

export function isCyclicQuadClipName(rawName: string): boolean {
  const stripped = rawName.includes('|')
    ? rawName.split('|').pop()!.trim()
    : rawName.trim();
  return /^(idle|idle_2|idle_headlow|idle_2_headlow|idle[\s_-]*alert|survey|walk|trot|run|gallop|gallop_jump|sneak|eating)$/i.test(
    stripped,
  );
}

export function pickGroundedClipName(
  availableClipNames: string[],
  requestedClipName?: string,
): string {
  if (availableClipNames.length === 0) return '';
  if (requestedClipName && availableClipNames.includes(requestedClipName)) {
    return requestedClipName;
  }
  if (requestedClipName) {
    const reqShort = requestedClipName.split('|').pop()!.toLowerCase();
    const fuzzy = availableClipNames.find(
      (n) => n.split('|').pop()!.toLowerCase() === reqShort,
    );
    if (fuzzy) return fuzzy;
  }
  const priority = [
    /(^|\|)idle$/i,
    /^survey$/i,
    /idle[\s_-]*alert/i,
    /idle/i,
    /stand/i,
    /walk/i,
  ];
  for (const pat of priority) {
    const m = availableClipNames.find((name) => pat.test(name));
    if (m) return m;
  }
  return availableClipNames[0];
}

export function sanitizeQuaternionTrackValues(raw: ArrayLike<number>): Float32Array {
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 4) {
    let x = raw[i] ?? 0;
    let y = raw[i + 1] ?? 0;
    let z = raw[i + 2] ?? 0;
    let w = raw[i + 3] ?? 1;
    const len = Math.hypot(x, y, z, w);
    if (len > 1e-8) {
      x /= len;
      y /= len;
      z /= len;
      w /= len;
    } else {
      x = 0;
      y = 0;
      z = 0;
      w = 1;
    }
    if (i >= 4) {
      const dot =
        out[i - 4] * x + out[i - 3] * y + out[i - 2] * z + out[i - 1] * w;
      if (dot < 0) {
        x = -x;
        y = -y;
        z = -z;
        w = -w;
      }
    }
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
    out[i + 3] = w;
  }
  return out;
}

export function retargetPositionTrackValuesToRest(
  raw: ArrayLike<number>,
  targetRestPos: [number, number, number],
): Float32Array {
  const out = new Float32Array(raw.length);
  if (raw.length < 3) return out;
  const x0 = raw[0];
  const y0 = raw[1];
  const z0 = raw[2];
  const ratio =
    Math.abs(y0) > 1e-3 && Math.abs(targetRestPos[1]) > 1e-3
      ? Math.min(2.0, Math.max(0.35, Math.abs(targetRestPos[1] / y0)))
      : 1.0;

  for (let i = 0; i < raw.length; i += 3) {
    out[i] = targetRestPos[0] + (raw[i] - x0) * ratio;
    out[i + 1] = targetRestPos[1] + (raw[i + 1] - y0) * ratio;
    out[i + 2] = targetRestPos[2] + (raw[i + 2] - z0) * ratio;
  }
  return out;
}

export interface GroundedTransformResult {
  scale: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  normalizedHeightM: number;
}

export function computeGroundedNormalization(
  rawMin: [number, number, number],
  rawMax: [number, number, number],
  targetHeightM: number,
): GroundedTransformResult {
  const rawHeight = Math.max(1e-4, rawMax[1] - rawMin[1]);
  const scale = targetHeightM / rawHeight;
  const centerX = (rawMin[0] + rawMax[0]) * 0.5;
  const centerZ = (rawMin[2] + rawMax[2]) * 0.5;

  return {
    scale,
    offsetX: -centerX * scale,
    offsetY: -rawMin[1] * scale,
    offsetZ: -centerZ * scale,
    normalizedHeightM: rawHeight * scale,
  };
}

export function computeDynamicGroundLift(currentMinY: number, floorY = 0): number {
  if (!Number.isFinite(currentMinY)) return 0;
  return currentMinY < floorY ? floorY - currentMinY : 0;
}
