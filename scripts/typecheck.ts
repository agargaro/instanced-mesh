import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const projects = ['tsconfig.json', 'tsconfig.node.json', 'tests/browser/tsconfig.json'];
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const failed: string[] = [];

for (let i = 0, l = projects.length; i < l; i++) {
  const project = projects[i];
  console.info(`tsc -p ${project}`);
  const result = spawnSync(process.execPath, [tsc, '-p', project], { stdio: 'inherit' });
  if (result.status !== 0) failed.push(project);
}

if (failed.length > 0) {
  console.error(`Type check failed: ${failed.join(', ')}`);
  process.exitCode = 1;
}
