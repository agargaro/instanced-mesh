# Contributing

Contributors and agents start from [AGENTS.md](AGENTS.md). Contracts and internals: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Feature requirements: [docs/FEATURES.md](docs/FEATURES.md).

1.0 is developed on the `webgpu` branch: branch from it and open pull requests against it. The default branch `master` keeps 0.3.x until 1.0 is stable; `legacy` is a copy of it. The remaining steps are in [REPOSITORY-MIGRATION.md](REPOSITORY-MIGRATION.md).

## Setup

Use Node 22.18 or newer within major 22 (`.node-version` selects Node 22). three.js 0.187.0 is pinned for development; peer support is limited to r187 until other releases are tested.

```sh
npm ci
```

Install Chromium into the repository cache:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path (Get-Location) '.cache/ms-playwright'
npx playwright install chromium
```

On Linux/macOS:

```sh
PLAYWRIGHT_BROWSERS_PATH="$PWD/.cache/ms-playwright" npx playwright install chromium
```

On Linux CI, add `--with-deps`. Vitest automatically uses this cache unless `PLAYWRIGHT_BROWSERS_PATH` is set. No global browser installation is required.

Run `npm start` and open `/examples/` for the example gallery. Every example runs on `WebGLRenderer`, `WebGPURenderer` (actual WebGPU, falling back to WebGL2 when unavailable) and `WebGPURenderer` with `forceWebGL`, selected with `?renderer=webgl`, `webgpu` or `fallback`.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run check` | Build, lint, type checks, public API types, packed consumer and tests with coverage |
| `npm run build` | Unminified ESM bundle with source map, and declarations in `build/` |
| `npm run typecheck` | Library, tooling, CPU/browser tests and benchmark types |
| `npm run lint` / `npm run lint:fix` | Check / explicitly fix lint and formatting |
| `npm test` | CPU tests and WebGL/fallback browser tests |
| `npm run test:unit` | CPU tests only |
| `npm run test:browser` | WebGLRenderer and WebGPURenderer/forceWebGL pixel readbacks |
| `npm run test:webgpu` | Actual WebGPU pixel readback; fallback fails |
| `npm run test:coverage` | Default tests with 100% executable source coverage thresholds |
| `npm run test:types` | Positive and negative tests against built public declarations |
| `npm run test:package` | Packed contents, maps, JavaScript/TypeScript consumers and the README import map |
| `npm run bench` | CPU construction and empty draw preparation benchmarks |
| `npm run bench:compare -- before.json after.json` | Diagnostic comparison; supply three pairs for a regression gate |
| `npm run start` | Vite development server for `examples/` |
| `npm run build:site` | GitHub Pages site in `dist-site/`: landing page, example gallery, assets and `llms.txt` |

Build before public type tests, package checks or linting their consumer fixtures. `npm run check` handles this order. More in [tests/README.md](tests/README.md) and [benchmarks/README.md](benchmarks/README.md).

## Layout

```text
src/core/               Mesh facade and CPU state
src/features/           CPU feature prototype modules
src/install/            Bootstrap, three.js patches and private three.js shapes
src/renderers/          Renderer contexts, uploads and per-mesh adapters
src/nodes/              TSL nodes
src/utils/              Shared helpers
src/index.ts            Public exports
tests/unit/             CPU contracts and benchmark comparator validation
tests/browser/          Real renderer probes with strict backend detection
tests/types/            Public type contracts, including rejected input
benchmarks/             CPU harness, validated JSON reports and paired comparator
scripts/                Packed-package consumer check
docs/                   Architecture and feature specifications
examples/               Example gallery
.github/workflows/      Quality, CPU benchmark and manual actual-WebGPU jobs
build/                  Generated bundle, declarations and maps (ignored)
.cache/                 Local npm/browser/package-consumer artifacts (ignored)
```

## Site

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) publishes the site on every push to `main`, at `https://agargaro.github.io/<repository>/`:

- `/`: landing page and `404.html` from [`site/`](site/). The 404 page sends old URLs of the 0.3.x documentation to the same path under `legacy/`.
- `examples/`: the example gallery, built by [`vite.site.config.ts`](vite.site.config.ts) with the base path in `SITE_BASE` (default `/instanced-mesh/`); `public/assets/` is copied beside it.
- `llms.txt`: the file shipped in the package.
- `legacy/`: the 0.3.x documentation, a static snapshot stored on the `legacy-docs` branch and never rebuilt. It was built from the Astro site in `docs/` of the 0.3.x `master` (`56786de`) with `base: 'instanced-mesh/legacy'`, a banner linking to 1.0, its links rebased under `/instanced-mesh/legacy/` and its example import map pinned to `three@0.187.0`, `@three.ez/instanced-mesh@0.3.16`, `@three.ez/main@0.5.12`, `@three.ez/asset-manager@0.0.1` and `bvh.js@0.0.13`. It works only under `/instanced-mesh/`.

Pages must use GitHub Actions as its source. Only one workflow may deploy Pages for a repository: the last deployment replaces the whole site. During the 1.0 beta `pages.yml` publishes nothing: `main` does not exist, and the site still serves 0.3.x from `master`.

## Package distribution

The npm package is assembled from the repository root using the `files` allowlist. It includes one unminified ESM bundle, declarations with their original module layout and a source map with the original sources embedded. TypeScript sources are not shipped:

```text
package.json
README.md
LICENSE
build/index.js
build/index.js.map
build/types/index.d.ts
build/types/core/...
```

JavaScript and TypeScript applications use the same import:

```js
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
```

TypeScript resolves the declarations automatically. The JavaScript source map embeds the original sources, so debuggers show the TypeScript. three.js and all its subpaths stay external so the application and library share the same dependency. No minified, CommonJS or global-script build is generated.

The package browser check loads the archive through the CDN import map of the packed README, serving every URL from the local copy of its package through request interception, without a remote CDN. It fails when an import of the build has no entry in that map or when the map names versions other than the packed library and the installed `three` and `bvh.js`: update the README import map with each version bump.

## Preparing a release

Run `npm run check` and the relevant backend/performance checks before preparing a release; run `npm run test:webgpu` when the change can affect native WebGPU. `npm pack` automatically rebuilds through `prepack` and creates the release archive; inspect and verify that archive before publishing that exact file. `npm run test:package` deliberately skips lifecycle scripts while packing to check the existing build, so run the build first.

Builds clean the generated `build/` directory before producing fresh output. Packaging does not publish anything, and no automatic publishing workflow is configured.

## Notes

- TypeScript stays on version 6 until typescript-eslint supports version 7. `isolatedDeclarations` is deferred.
- The actual-WebGPU workflow needs a self-hosted runner labeled `webgpu`. Required checks, branch protection and publishing are not configured.
