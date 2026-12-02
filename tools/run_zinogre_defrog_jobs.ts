import fs from 'node:fs';
import path from 'node:path';
import { executeRig3To2Job, PROJECT_ROOT } from '../src/index.js';

const jobFiles = [
  'presets/jobs/zinogre_gorilla_walk.json',
  'presets/jobs/zinogre_gorilla_trot.json',
  'presets/jobs/zinogre_gorilla_run.json',
];

for (const rel of jobFiles) {
  const full = path.join(PROJECT_ROOT, rel);
  const spec = JSON.parse(fs.readFileSync(full, 'utf-8'));
  const res = await executeRig3To2Job(spec);
  console.log(
    JSON.stringify({
      jobFile: rel,
      status: res.status,
      auditPassed: res.audit.passed,
      clips: res.animations2d.map((a) => a.animId),
      previews: res.files.renderedPreviews ?? {},
    }),
  );
  if (!res.audit.passed) {
    throw new Error(`Audit failed for ${rel}: ${JSON.stringify(res.audit.checks)}`);
  }
}
