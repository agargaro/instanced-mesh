import { cpSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

/**
 * Builds the GitHub Pages site: the landing page and 404 redirect of `site/`, the example gallery under `examples/`, the example
 * assets and `llms.txt`. The legacy 0.3.x documentation is added under `legacy/` by the Pages workflow.
 */
const root = import.meta.dirname;
const outDir = resolve(root, 'dist-site');

function getExampleInputs(): Record<string, string> {
  const examples = resolve(root, 'examples');
  const input: Record<string, string> = { examples: resolve(examples, 'index.html') };
  const entries = readdirSync(examples, { withFileTypes: true });

  for (let i = 0, l = entries.length; i < l; i++) {
    const entry = entries[i];
    const page = resolve(examples, entry.name, 'index.html');
    if (entry.isDirectory() && existsSync(page)) input[entry.name] = page;
  }

  return input;
}

function copyStaticFiles(): Plugin {
  return {
    name: 'copy-site-static-files',
    apply: 'build',
    closeBundle() {
      cpSync(resolve(root, 'site'), outDir, { recursive: true });
      cpSync(resolve(root, 'public/assets'), resolve(outDir, 'public/assets'), { recursive: true });
      cpSync(resolve(root, 'llms.txt'), resolve(outDir, 'llms.txt'));
    }
  };
}

export default defineConfig({
  base: process.env['SITE_BASE'] ?? '/instanced-mesh/',
  publicDir: false,
  resolve: {
    alias: {
      '@three.ez/instanced-mesh': resolve(root, 'src/index.ts')
    }
  },
  plugins: [copyStaticFiles()],
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    // The shared example chunk bundles three.js with both renderers (about 1.5 MB).
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      input: getExampleInputs()
    }
  }
});
