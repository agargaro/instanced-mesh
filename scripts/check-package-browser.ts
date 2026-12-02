import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

export async function checkPackageBrowser(root: string, packageRoot: string): Promise<void> {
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
          body: `<script type="importmap">
{"imports": {
  "three": "https://package.test/three/build/three.module.js",
  "three/webgpu": "https://package.test/three/build/three.webgpu.js",
  "three/tsl": "https://package.test/three/build/three.tsl.js",
  "three/examples/jsm/": "https://package.test/three/examples/jsm/",
  "bvh.js": "https://package.test/bvh/build/index.js",
  "@three.ez/instanced-mesh": "https://package.test/library/build/index.js"
}}
</script>`
        });
        return;
      }
      const prefix = url.pathname.slice(0, url.pathname.indexOf('/', 1) + 1);
      const bases: Partial<Record<string, string>> = { '/library/': packageRoot, '/three/': join(root, 'node_modules/three'), '/bvh/': join(root, 'node_modules/bvh.js') };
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
