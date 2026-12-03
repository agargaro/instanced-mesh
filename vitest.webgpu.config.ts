import { resolve } from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve(import.meta.dirname, '.cache/ms-playwright');

export default defineConfig({
  optimizeDeps: {
    include: ['three/examples/jsm/math/ConvexHull.js', 'three/examples/jsm/postprocessing/EffectComposer.js', 'three/examples/jsm/postprocessing/RenderPass.js',
      'three/examples/jsm/postprocessing/ShaderPass.js']
  },
  test: {
    name: 'webgpu',
    include: ['tests/browser/webgpu.test.ts', 'tests/browser/buffer-upload-webgpu.test.ts', 'tests/browser/matrix-history-webgpu.test.ts', 'tests/browser/lod-webgpu.test.ts', 'tests/browser/skinning-webgpu.test.ts', 'tests/browser/morph-webgpu.test.ts', 'tests/browser/sorting-webgpu.test.ts', 'tests/browser/color-webgpu.test.ts', 'tests/browser/conversion-webgpu.test.ts', 'tests/browser/uniforms-webgpu.test.ts', 'tests/browser/baked-animation-webgpu.test.ts', 'tests/browser/postprocessing-webgpu.test.ts', 'tests/browser/dispose-webgpu.test.ts', 'tests/browser/morph-animation-webgpu.test.ts', 'tests/browser/copy-webgpu.test.ts'],
    testTimeout: 30000,
    setupFiles: ['tests/browser/setup/flat-varyings.ts', 'tests/browser/setup/texel-loads.ts'],
    // Files in parallel create WebGPU devices concurrently; on some GPUs the adapter request then fails or times out.
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chromium', args: ['--enable-unsafe-webgpu'] } }),
      instances: [{ browser: 'chromium' }]
    }
  }
});
