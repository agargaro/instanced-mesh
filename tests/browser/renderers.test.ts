import { describe, expect, it } from 'vitest';
import { renderProbe } from './render-probe.js';
import { nodeCompilationProbe } from './node-compilation-probe.js';
import { instanceIdProbe } from './instance-id-probe.js';
import { dataTextureProbe } from './data-texture-probe.js';
import { viewMatrixProbe } from './view-matrix-probe.js';
import { itemLayoutProbe } from './item-layout-probe.js';
import { instanceHistoryProbe, partialHistoryProbe } from './instance-history-probe.js';
import { shadowSelectionProbe } from './shadow-selection-probe.js';
import { groupSelectionProbe } from './group-selection-probe.js';
import { bvhCullingProbe, expectedBVHCullingSteps } from './bvh-culling-probe.js';

describe('renderer infrastructure (ordinary three.js meshes)', () => {
  it('renders and reads back pixels through WebGLRenderer', async () => {
    const result = await renderProbe('webgl');
    expect(result.backend).toBe('webgl');
    expect(result.center[0]).toBeGreaterThan(240);
    expect(result.center[1]).toBeLessThan(10);
    expect(result.center[2]).toBeLessThan(10);
    expect(result.corner.slice(0, 3)).toEqual([0, 0, 0]);
  });

  it('renders through WebGPURenderer with the actual WebGL fallback', async () => {
    const result = await renderProbe('fallback');
    expect(result.backend).toBe('fallback');
    expect(result.center[0]).toBeGreaterThan(240);
    expect(result.center[1]).toBeLessThan(10);
    expect(result.center[2]).toBeLessThan(10);
    expect(result.corner.slice(0, 3)).toEqual([0, 0, 0]);
  });
});

it('compiles instance nodes with sparse IDs on the WebGL fallback', async () => {
  expect(await nodeCompilationProbe('fallback')).toBe(true);
});

it.each(['positionNode', 'noNormals'] as const)('composes instance transforms with material and geometry variants on the WebGL fallback (%s)', async (variant) => {
  expect(await nodeCompilationProbe('fallback', 'none', variant)).toBe(true);
});

it.each(['growth', 'data', 'empty', 'updates'] as const)('synchronizes compiled instance resources on the WebGL fallback (%s)', async (resize) => {
  expect(await nodeCompilationProbe('fallback', resize)).toBe(true);
});

it('preserves previous-frame instance matrices across fallback passes', async () => {
  expect(await instanceHistoryProbe('fallback')).toBe(true);
});

it.each(['first', 'second', 'after'] as const)('draws the main and shadow selections with a nested shadow pass on the WebGL fallback (%s)', async (order) => {
  const result = await shadowSelectionProbe(order, true);
  expect(result).toMatchObject({ backend: 'fallback', frames: [
    { shadowPasses: 1, drawn: [0, 1], shadows: [1, 2], mismatchedPixels: 0 },
    { shadowPasses: 1, drawn: [0], shadows: [2], mismatchedPixels: 0 }
  ] });
});

it.each(['first', 'second', 'after'] as const)('shares each pass selection between group draws around a nested shadow pass on the WebGL fallback (%s)', async (order) => {
  const result = await shadowSelectionProbe(order, true, true);
  expect(result).toMatchObject({ backend: 'fallback', frames: [
    { shadowPasses: 2, selections: order === 'after' ? 1 : 2, drawn: [0, 1], shadows: [1, 2], mismatchedPixels: 0 },
    { shadowPasses: 2, selections: 2, drawn: [0], shadows: [2], mismatchedPixels: 0 }
  ] });
});

it('shares one selection between the group draws of a render and reuses it on unchanged frames on the WebGL fallback', async () => {
  const result = await groupSelectionProbe(true);
  expect(result.backend).toBe('fallback');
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

it('uploads only the previous matrix captured in the last frame on the WebGL fallback', async () => {
  const result = await partialHistoryProbe('fallback');
  expect(result.backend).toBe('fallback');
  expect(result.velocities[0]).toBeCloseTo(0, 4);
  expect(result.velocities[1]).toBeCloseTo(0.1, 4);
  expect(result.velocities[2]).toBeCloseTo(0, 4);
  expect(result.velocities[3]).toBeCloseTo(0, 4);
  expect(result.transfers.slice(1)).toEqual([[], ['range 12'], []]);
});

it('uploads the whole previous-matrix texture once after a change without partial updates on the WebGL fallback', async () => {
  const result = await partialHistoryProbe('fallback', false);
  expect(result.backend).toBe('fallback');
  expect(result.velocities[0]).toBeCloseTo(0, 4);
  expect(result.velocities[1]).toBeCloseTo(0.1, 4);
  expect(result.velocities[2]).toBeCloseTo(0, 4);
  expect(result.velocities[3]).toBeCloseTo(0, 4);
  expect(result.transfers.slice(1)).toEqual([[], ['full'], []]);
});

it.each(['webgl', 'fallback'] as const)('draws the instances selected through the BVH on %s', async (backend) => {
  expect(await bvhCullingProbe(backend)).toEqual({ backend, steps: expectedBVHCullingSteps });
});

it('reads the draw index once per build and the instance color only in diffuse builds on the WebGL fallback', async () => {
  const result = await instanceIdProbe('fallback');
  expect(result).toMatchObject({ backend: 'fallback', drawIndexReads: 1, colorInDiffuseBuild: true, colorInNormalBuild: false });
});

it('reads data textures without texture matrices or y-flips on the WebGL fallback', async () => {
  const result = await dataTextureProbe('fallback');
  expect(result).toMatchObject({ backend: 'fallback', uvTransforms: 0, flips: 0 });
  expect(result.loads).toBeGreaterThan(0);
});

it.each(['webgl', 'fallback'] as const)('reads items at the end and the start of texture rows, also after the items per row change, on %s', async (backend) => {
  const result = await itemLayoutProbe(backend);
  expect(result).toEqual({ backend, layouts: ['12x10, 4x10', '24x25, 8x25'], wrong: [[], []] });
});

it('composes the model-view matrices on the CPU unless the material context sets them, on the WebGL fallback', async () => {
  const result = await viewMatrixProbe('fallback');
  expect(result).toMatchObject({ backend: 'fallback', defaultViewProducts: 0 });
  expect(result.materialViewProducts).toBeGreaterThan(0);
});
