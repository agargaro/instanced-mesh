import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

/**
 * Dev server for comparisons with the legacy library: `@three.ez/instanced-mesh-legacy` resolves to the `src/` of a checkout
 * of the 0.3.x repository (`LEGACY_ROOT`, default `../instanced-mesh`), with its GLSL plugin. Both libraries share this
 * repository's three.js, so pages of both run on the same renderer.
 */
const root = import.meta.dirname;
const legacyRoot = resolve(process.env['LEGACY_ROOT'] ?? resolve(root, '../instanced-mesh'));
if (!existsSync(resolve(legacyRoot, 'src/index.ts'))) throw new Error(`Legacy repository not found at ${legacyRoot}`);

const glslPlugin = resolve(legacyRoot, 'node_modules/vite-plugin-glsl/src/index.js');
const glsl = (await import(pathToFileURL(glslPlugin).href) as { default: () => Plugin }).default;

export default defineConfig({
  publicDir: false,
  plugins: [glsl()],
  resolve: {
    alias: {
      '@three.ez/instanced-mesh-legacy': resolve(legacyRoot, 'src/index.ts'),
      '@three.ez/instanced-mesh': resolve(root, 'src/index.ts')
    },
    dedupe: ['three', 'bvh.js']
  },
  server: {
    fs: { allow: [root, legacyRoot] }
  }
});
