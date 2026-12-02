import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackageBrowser } from './check-package-browser.js';

function checkSourceMap(root: string, packageRoot: string, output: string): void {
  const outputPath = join(packageRoot, output);
  const mapPath = `${outputPath}.map`;
  const map: unknown = JSON.parse(readFileSync(mapPath, 'utf8'));
  assert(typeof map === 'object' && map !== null);
  assert('version' in map && map.version === 3);
  assert('sources' in map && Array.isArray(map.sources) && map.sources.length > 0);
  assert('mappings' in map && typeof map.mappings === 'string' && map.mappings.length > 0);
  assert(!('sourceRoot' in map) || map.sourceRoot === '');
  assert(readFileSync(outputPath, 'utf8').includes(`sourceMappingURL=${basename(output)}.map`));
  assert('sourcesContent' in map && Array.isArray(map.sourcesContent));
  for (let i = 0; i < map.sources.length; i++) {
    const source: unknown = map.sources[i];
    assert(typeof source === 'string');
    const sourceRelative = relative(packageRoot, resolve(dirname(mapPath), source)).split(sep).join('/');
    assert(sourceRelative.startsWith('src/'), `Map source outside src: ${source}`);
    assert.equal(map.sourcesContent[i], readFileSync(join(root, sourceRelative), 'utf8'), `Embedded source differs: ${source}`);
  }
}

/** Entries printed by `npm pack --json`: an array with npm 10, an object keyed by package name with npm 12. */
function readPackEntries(output: string): unknown[] {
  const packs: unknown = JSON.parse(output);
  if (Array.isArray(packs)) return packs;
  assert(typeof packs === 'object' && packs !== null);
  return Object.values(packs);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npmCli = process.env['npm_execpath'];
if (npmCli === undefined) throw new Error('Run this check through npm run test:package');
const cache = join(root, '.cache', 'package');
mkdirSync(cache, { recursive: true });
const consumer = mkdtempSync(join(cache, 'consumer-'));
const output = execFileSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--json', '--pack-destination', consumer], {
  cwd: root,
  encoding: 'utf8'
});
const packs = readPackEntries(output);
assert.equal(packs.length, 1);
const pack: unknown = packs[0];
assert(typeof pack === 'object' && pack !== null && 'filename' in pack && typeof pack.filename === 'string');
const moduleRoot = join(consumer, 'node_modules', '@three.ez');
const packageRoot = join(moduleRoot, 'instanced-mesh');
mkdirSync(packageRoot, { recursive: true });
execFileSync('tar', ['-xf', pack.filename, '--strip-components=1', '-C', relative(consumer, packageRoot)], { cwd: consumer });
const packedFiles = readdirSync(packageRoot, { recursive: true, encoding: 'utf8' }).map((file) => file.split(sep).join('/'));
for (const file of packedFiles) {
  assert(/^build(?:\/|$)|^(?:package\.json|README\.md|LICENSE|llms\.txt|BREAKING-CHANGES\.md)$/.test(file), `Unexpected packed path: ${file}`);
  assert(!file.endsWith('.map') || file === 'build/index.js.map', `Unexpected source map: ${file}`);
  assert(!file.endsWith('.min.js'), `Unexpected minified bundle: ${file}`);
}
for (const file of readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
  if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
  const declaration = `build/types/${file.split(sep).join('/').replace(/\.ts$/, '.d.ts')}`;
  assert(packedFiles.includes(declaration), `Missing declaration: ${declaration}`);
}
assert.deepEqual(packedFiles.filter((file) => file.endsWith('.js')), ['build/index.js']);
checkSourceMap(root, packageRoot, 'build/index.js');
writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
const contract = readFileSync(join(root, 'tests', 'types', 'public-api.ts'), 'utf8');
writeFileSync(join(consumer, 'consumer.ts'), contract);
writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({
  extends: join(root, 'tsconfig.base.json'),
  compilerOptions: { types: [], lib: ['ES2022', 'DOM', 'DOM.Iterable'] },
  include: ['consumer.ts']
}));
execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(consumer, 'tsconfig.json')], {
  stdio: 'inherit'
});
const probe = `import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '@three.ez/instanced-mesh';
import { BoxGeometry, MeshBasicMaterial, WebGLRenderer } from 'three';
const gl = { ARRAY_BUFFER: 0x8892, DYNAMIC_DRAW: 0x88e8, UNSIGNED_INT: 0x1405, COLOR_WRITEMASK: 0x0c23, getParameter: () => [true, true, true, true], colorMask() {}, createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, deleteBuffer() {} };
const properties = new WeakMap();
prepareInstancedRenderer(Object.assign(Object.create(WebGLRenderer.prototype), {
  isWebGLRenderer: true, dispose() {}, getContext: () => gl, state: {}, info: { render: { frame: 0 } }, capabilities: { maxTextureSize: 16384 },
  properties: { get: (object) => properties.get(object) ?? properties.set(object, {}).get(object) }
}));
const geometry = new BoxGeometry();
const material = new MeshBasicMaterial();
const mesh = new InstancedMesh2(geometry, material);
if (mesh.geometry !== geometry || mesh.material !== material) throw new Error('Invalid package runtime');
geometry.dispose();
material.dispose();
uninstallInstancedRenderer();
`;
writeFileSync(join(consumer, 'consumer.mjs'), probe);
execFileSync(process.execPath, [join(consumer, 'consumer.mjs')], { stdio: 'inherit' });
await checkPackageBrowser(root, packageRoot);
console.info('Packed package: contents, source maps, runtime import, strict consumer types and browser import map passed');
