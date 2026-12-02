import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const [base, outDir, ...paths] = process.argv.slice(2);
if (base === undefined || outDir === undefined || paths.length === 0) {
  console.error('Usage: node shots.mjs <server origin> <outDir> <path...>');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium', args: ['--enable-unsafe-webgpu'] });
for (const path of paths) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(`${message.type()}: ${message.text().slice(0, 300)}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(`${base}${path}`);
  await page.waitForFunction(() => document.body.dataset.state === 'running' || document.body.dataset.state === 'error', null, { timeout: 180000 })
    .catch(() => errors.push('timeout'));
  await page.waitForTimeout(4000);
  const status = await page.evaluate(() => `${document.body.dataset.state} | ${document.querySelector('.status')?.textContent ?? ''}`);
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('.panel, .lil-gui')) element.style.display = 'none';
  });
  const file = `${outDir}/${path.replace(/[^a-z0-9.]+/gi, '_')}.png`;
  await page.screenshot({ path: file });
  console.log(`${path} => ${status} (${file})`);
  for (const error of errors) console.log(`    ${error}`);
  await page.close();
}
await browser.close();
