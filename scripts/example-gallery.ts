import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import type { Page } from 'playwright';
import { createServer } from 'vite';

/**
 * Opens every example of `new-examples/` on each renderer and reports those that do not start or log errors. With
 * `--thumbnails` it also saves `<example>/thumbnail.jpg` from the WebGPU run, without the panels. Examples can be named as
 * arguments; by default every folder with a `main.ts`. `GALLERY_BROWSER_CHANNEL=chrome` uses the installed Chrome instead of the
 * Playwright Chromium.
 *
 *   npx tsx scripts/example-gallery.ts [--thumbnails] [example...]
 */
const root = resolve(import.meta.dirname, '..');
const gallery = resolve(root, 'new-examples');
const renderers = ['webgpu', 'fallback', 'webgl'] as const;
const args = process.argv.slice(2);
const thumbnails = args.includes('--thumbnails');
const named = args.filter((arg) => !arg.startsWith('--'));
const examples = named.length > 0
  ? named
  : readdirSync(gallery, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(resolve(gallery, entry.name, 'main.ts')))
      .map((entry) => entry.name);
/** Seconds the scene runs before the check and the thumbnail. */
const settle = 6;
const hiddenUI = '.panel, .lil-gui, .stats, .code, .minimap, .tooltip { display: none !important; }';

interface Run {
  state: string;
  backend: string;
  errors: string[];
}

async function open(page: Page, url: string): Promise<Run> {
  const errors: string[] = [];
  const onConsole = (message: { type: () => string; text: () => string }): void => {
    if (message.type() === 'error') errors.push(message.text());
  };
  const onError = (error: Error): void => {
    errors.push(error.message);
  };
  page.on('console', onConsole);
  page.on('pageerror', onError);
  await page.goto(url);
  await page.waitForFunction(() => document.body.dataset['state'] === 'running' || document.body.dataset['state'] === 'error', null, { timeout: 120_000 });
  await page.waitForTimeout(settle * 1000);
  const run = await page.evaluate(() => ({ state: document.body.dataset['state'] ?? '', backend: document.body.dataset['backend'] ?? '' }));
  page.off('console', onConsole);
  page.off('pageerror', onError);
  return { ...run, errors };
}

// The legacy comparison page imports a library this server does not resolve: keep it out of the dependency scan.
const server = await createServer({
  root, logLevel: 'error', server: { port: 0, strictPort: false }, optimizeDeps: { entries: ['new-examples/*/index.html'] }
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';
const channel = process.env['GALLERY_BROWSER_CHANNEL'] ?? 'chromium';
const browser = await chromium.launch({ channel, args: ['--enable-unsafe-webgpu'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
let failures = 0;

try {
  for (const example of examples) {
    for (const renderer of renderers) {
      const run = await open(page, `${base}new-examples/${example}/?renderer=${renderer}`);
      const failed = run.state !== 'running' || run.errors.length > 0;
      if (failed) failures++;
      console.info(`${failed ? 'FAIL' : 'ok  '} ${example} ${renderer} (${run.backend})${run.errors.length > 0 ? `\n  ${run.errors.join('\n  ')}` : ''}`);
      if (!thumbnails || renderer !== 'webgpu' || failed) continue;
      await page.addStyleTag({ content: hiddenUI });
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(gallery, example, 'thumbnail.jpg'), type: 'jpeg', quality: 78 });
    }
  }
} finally {
  await browser.close();
  await server.close();
}

if (failures > 0) {
  console.error(`${failures} runs failed.`);
  process.exitCode = 1;
}
