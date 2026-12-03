import { expect, it } from 'vitest';
import { renderProbe } from './render-probe.js';
import { nodeCompilationProbe } from './node-compilation-probe.js';
import { instanceIdProbe } from './instance-id-probe.js';
import { dataTextureProbe } from './data-texture-probe.js';
import { viewMatrixProbe } from './view-matrix-probe.js';
import { instanceHistoryProbe, partialHistoryProbe } from './instance-history-probe.js';
import { instanceDrawProbe } from './instance-draw-probe.js';
import { shadowSelectionProbe } from './shadow-selection-probe.js';
import { groupSelectionProbe } from './group-selection-probe.js';
import { bvhCullingProbe, expectedBVHCullingSteps } from './bvh-culling-probe.js';

it('requires actual WebGPU and reads back rendered pixels', async () => {
  const result = await renderProbe('webgpu');
  expect(result.backend).toBe('webgpu');
  expect(result.center[0]).toBeGreaterThan(240);
  expect(result.center[1]).toBeLessThan(10);
  expect(result.center[2]).toBeLessThan(10);
  expect(result.corner.slice(0, 3)).toEqual([0, 0, 0]);
});

it('compiles instance nodes with sparse IDs on actual WebGPU', async () => {
  expect(await nodeCompilationProbe('webgpu')).toBe(true);
});

it.each(['growth', 'data', 'empty', 'updates'] as const)('synchronizes compiled instance resources on actual WebGPU (%s)', async (resize) => {
  expect(await nodeCompilationProbe('webgpu', resize)).toBe(true);
});

it('preserves previous-frame instance matrices across WebGPU passes', async () => {
  expect(await instanceHistoryProbe('webgpu')).toBe(true);
});

it('draws active and visible instances using only the public lifecycle API on WebGPU', async () => {
  await instanceDrawProbe();
});

it.each(['first', 'second', 'after'] as const)('draws the main and shadow selections with a nested shadow pass on WebGPU (%s)', async (order) => {
  const result = await shadowSelectionProbe(order, false);
  expect(result).toMatchObject({ backend: 'webgpu', frames: [
    { shadowPasses: 1, drawn: [0, 1], shadows: [1, 2], mismatchedPixels: 0 },
    { shadowPasses: 1, drawn: [0], shadows: [2], mismatchedPixels: 0 }
  ] });
});

it.each(['first', 'second', 'after'] as const)('shares each pass selection between group draws around a nested shadow pass on WebGPU (%s)', async (order) => {
  const result = await shadowSelectionProbe(order, false, true);
  expect(result).toMatchObject({ backend: 'webgpu', frames: [
    { shadowPasses: 2, selections: order === 'after' ? 1 : 2, drawn: [0, 1], shadows: [1, 2], mismatchedPixels: 0 },
    { shadowPasses: 2, selections: 2, drawn: [0], shadows: [2], mismatchedPixels: 0 }
  ] });
});

it('shares one selection between the group draws of a render and reuses it on unchanged frames on WebGPU', async () => {
  const result = await groupSelectionProbe(false);
  expect(result.backend).toBe('webgpu');
  expect(result.frames).toMatchObject([
    { selections: 1, callbacks: 0, indexRevisions: 1, selection: [0, 1, 2], mismatchedPixels: 0 },
    { selections: 0, callbacks: 0, indexRevisions: 0, selection: [0, 1, 2], mismatchedPixels: 0 },
    { selections: 1, callbacks: 0, indexRevisions: 1, selection: [1, 2, 3], mismatchedPixels: 0 },
    { selections: 1, callbacks: 0, indexRevisions: 1, selection: [2, 3], mismatchedPixels: 0 },
    { selections: 1, callbacks: 2, indexRevisions: 1, selection: [3], mismatchedPixels: 0 },
    { selections: 1, callbacks: 2, indexRevisions: 1, selection: [2], mismatchedPixels: 0 },
    { selections: 1, callbacks: 2, indexRevisions: 1, selection: [2], mismatchedPixels: 0 },
    { selections: 1, callbacks: 0, indexRevisions: 1, selection: [2, 3], mismatchedPixels: 0 },
    { selections: 0, callbacks: 0, indexRevisions: 0, selection: [2, 3], mismatchedPixels: 0 }
  ]);
});

it('uploads only the previous matrix captured in the last frame on actual WebGPU', async () => {
  const result = await partialHistoryProbe('webgpu');
  expect(result.backend).toBe('webgpu');
  expect(result.velocities[0]).toBeCloseTo(0, 4);
  expect(result.velocities[1]).toBeCloseTo(0.1, 4);
  expect(result.velocities[2]).toBeCloseTo(0, 4);
  expect(result.velocities[3]).toBeCloseTo(0, 4);
  expect(result.transfers.slice(1)).toEqual([[], ['range 12'], []]);
});

it('uploads the whole previous-matrix buffer in one write after a change without partial updates on actual WebGPU', async () => {
  const result = await partialHistoryProbe('webgpu', false);
  expect(result.backend).toBe('webgpu');
  expect(result.velocities[0]).toBeCloseTo(0, 4);
  expect(result.velocities[1]).toBeCloseTo(0.1, 4);
  expect(result.velocities[2]).toBeCloseTo(0, 4);
  expect(result.velocities[3]).toBeCloseTo(0, 4);
  expect(result.transfers.slice(1)).toEqual([[], ['full'], []]);
});

it('draws the instances selected through the BVH on WebGPU', async () => {
  expect(await bvhCullingProbe('webgpu')).toEqual({ backend: 'webgpu', steps: expectedBVHCullingSteps });
});

it('reads the draw index once per build and the instance color only in diffuse builds on actual WebGPU', async () => {
  const result = await instanceIdProbe('webgpu');
  expect(result).toMatchObject({ backend: 'webgpu', drawIndexReads: 1, colorInDiffuseBuild: true, colorInNormalBuild: false });
});

it('reads data textures without texture matrices on actual WebGPU', async () => {
  const result = await dataTextureProbe('webgpu');
  expect(result).toMatchObject({ backend: 'webgpu', uvTransforms: 0, flips: 0 });
  expect(result.loads).toBeGreaterThan(0);
});

it('composes the model-view matrices on the CPU unless the material context sets them, on actual WebGPU', async () => {
  const result = await viewMatrixProbe('webgpu');
  expect(result).toMatchObject({ backend: 'webgpu', defaultViewProducts: 0 });
  expect(result.materialViewProducts).toBeGreaterThan(0);
});
