# Tests

| Command | Runs |
| --- | --- |
| `npm test` | CPU tests (`tests/unit/`) and Chromium tests for WebGLRenderer and WebGPURenderer/forceWebGL (`tests/browser/`) |
| `npm run test:unit` / `npm run test:browser` | One of the two projects |
| `npm run test:coverage` | Default suite with 100% thresholds over every executable `src/**/*.ts` file |
| `npm run test:webgpu` | Actual WebGPU only; a fallback fails explicitly instead of passing |
| `npm run test:types` | Positive and negative public API tests against built declarations (`tests/types/`) |
| `npm run test:package` | Packs the existing build and checks contents, source maps and JS/TS/browser consumers |

Single files: `npx vitest run tests/unit/instances.test.ts`. Install Chromium in the project cache as described in [CONTRIBUTING.md](../CONTRIBUTING.md); `PLAYWRIGHT_BROWSERS_PATH` overrides it.

## CPU tests

- Compare with independent three.js references (`Matrix4`, `Object3D`, `Box3`, `Sphere`, `Frustum`, `Mesh.raycast`), never with the function under test.
- Prepare a renderer context with the helpers in `tests/helpers/`; allocation tests may replace the adapter factory with `TestBufferAdapter`.
- Targeted mocks may cover CPU error branches, but never certify rendering or uploads.

## GPU tests

1. Small deterministic scene, render target, orthographic camera, unlit material when sufficient.
2. Configure through public APIs, then call the real `renderer.render`.
3. Read pixels inside geometry, away from rasterized edges.
4. Mutate, render again, check both the new result and the vacated position.
5. Dispose resources and release the context.

- Record the actual backend after initialization: `isWebGPURenderer` alone does not prove WebGPU.
- For shadows and complex passes, compare full images with an equivalent scene of ordinary meshes on the same backend. Justify any tolerance by precision, color space or filtering; never widen it to hide errors.
- Node renderers advance `NodeFrame.frameId` only in their own `requestAnimationFrame` loop, so once-per-frame updates (a light's shadow map) skip a second manual render in the same frame. Probes that change a scene between such renders wait with `nextAnimationFrame` (`tests/browser/animation-frame.ts`).
- The native WebGPU suite runs files sequentially (`fileParallelism: false`): concurrent devices made the adapter request fail or time out on some GPUs.
- Shader and backend errors fail the test. So does any WebGL shader source declaring a `flat` varying (`tests/browser/setup/flat-varyings.ts`, a setup file of both browser configurations), and any GLSL or WGSL texel load whose coordinates go through a texture matrix (`tests/browser/setup/texel-loads.ts`, same configurations; the fallback y-flip is checked by `data-texture-probe.ts`, since three.js adds it to its own loads). Runtime tests never assert timing. Keep browser test types free of Node globals.
- Ordinary-mesh probes validate infrastructure only; they do not certify InstancedMesh2 rendering.
