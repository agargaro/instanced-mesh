import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const cdnUrl = /^https:\/\/cdn\.jsdelivr\.net\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)\/(.*)$/;

function readVersion(packageRoot: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert(typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string');
  return manifest.version;
}

/** Import map of the packed README, with every CDN URL served from the local copy of its package at the same version. */
function readReadmeImportMap(packageRoot: string, bases: Partial<Record<string, string>>, names: Partial<Record<string, string>>): string {
  const readme = readFileSync(join(packageRoot, 'README.md'), 'utf8');
  const script = /<script type="importmap">([\s\S]*?)<\/script>/.exec(readme);
  assert(script !== null, 'The README must show an import map');
  const map: unknown = JSON.parse(script[1]);
  assert(typeof map === 'object' && map !== null && 'imports' in map && typeof map.imports === 'object' && map.imports !== null);
  const imports: Record<string, string> = {};
  for (const [specifier, url] of Object.entries(map.imports)) {
    assert(typeof url === 'string');
    const parts = cdnUrl.exec(url);
    assert(parts !== null, `Unexpected URL in the README import map: ${url}`);
    const prefix = names[parts[1]];
    assert(prefix !== undefined, `Unexpected package in the README import map: ${parts[1]}`);
    const base = bases[prefix];
    assert(base !== undefined);
    assert.equal(parts[2], readVersion(base), `The README import map must load the installed version of ${parts[1]}`);
    imports[specifier] = `https://package.test${prefix}${parts[3]}`;
  }
  return JSON.stringify({ imports }, null, 2);
}

export async function checkPackageBrowser(root: string, packageRoot: string): Promise<void> {
  const bases: Partial<Record<string, string>> = { '/library/': packageRoot, '/three/': join(root, 'node_modules/three'), '/bvh/': join(root, 'node_modules/bvh.js') };
  const importMap = readReadmeImportMap(packageRoot, bases, { '@three.ez/instanced-mesh': '/library/', three: '/three/', 'bvh.js': '/bvh/' });
  process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= join(root, '.cache/ms-playwright');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, 'https://package.test');
      if (url.pathname === '/') {
        await route.fulfill({
          contentType: 'text/html',
          body: `<script type="importmap">\n${importMap}\n</script>`
        });
        return;
      }
      const prefix = url.pathname.slice(0, url.pathname.indexOf('/', 1) + 1);
      const base = bases[prefix];
      assert(base !== undefined);
      const path = resolve(base, decodeURIComponent(url.pathname.slice(prefix.length)));
      const local = relative(base, path);
      assert(!local.startsWith('..') && !isAbsolute(local));
      await route.fulfill({ contentType: 'text/javascript', body: readFileSync(path) });
    });
    await page.goto('https://package.test/');
    const result = await page.evaluate(`(async () => {
      const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('@three.ez/instanced-mesh');
      const { BoxGeometry, MeshBasicMaterial, Mesh, WebGLRenderer } = await import('three');
      const gl = { ARRAY_BUFFER: 0x8892, DYNAMIC_DRAW: 0x88e8, UNSIGNED_INT: 0x1405, COLOR_WRITEMASK: 0x0c23, getParameter: () => [true, true, true, true], colorMask() {}, createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, deleteBuffer() {} };
      const properties = new WeakMap();
      prepareInstancedRenderer(Object.assign(Object.create(WebGLRenderer.prototype), {
        isWebGLRenderer: true, dispose() {}, getContext: () => gl, state: {}, info: { render: { frame: 0 } }, capabilities: { maxTextureSize: 16384 },
        properties: { get: (object) => properties.get(object) ?? properties.set(object, {}).get(object) }
      }));
      const geometry = new BoxGeometry();
      const material = new MeshBasicMaterial();
      const mesh = new InstancedMesh2(geometry, material);
      const valid = mesh instanceof Mesh && mesh.geometry === geometry && mesh.material === material;
      geometry.dispose();
      material.dispose();
      uninstallInstancedRenderer();
      return valid;
    })()`);
    assert.equal(result, true, 'Packed browser import must share the application three.js');
    assert.deepEqual(errors, [], 'Browser errors must fail the package check');
  } finally {
    await browser.close();
  }
}
