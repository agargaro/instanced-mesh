import { describe, expect, it } from 'vitest';
import { distanceProbe, historyProbe, nestedShadowProbe, rebuildProbe, screenProbe, shadowProbe, transparentProbe } from './lod-probe.js';
import type { LODBackend, RebuildResult } from './lod-probe.js';

/** Colors at the instance centers of `distanceProbe`, per frame. */
export const expectedDistanceFrames = [
  ['red', 'green', 'blue'],
  ['green', 'blue', 'blue'],
  ['red', 'green', 'blue'],
  ['red', 'green', 'blue'],
  ['black', 'green', 'blue'],
  ['black', 'red', 'green'],
  ['black', 'red', 'blue'],
  ['black', 'black', 'black'],
  ['red', 'green', 'blue'],
  ['black', 'green', 'blue'],
  ['red', 'green', 'blue']
];

/** Shared assertions for the render-object probe: unchanged frames build nothing and both cycles build the same. */
export function expectBoundedRebuilds(result: RebuildResult): void {
  expect(result.counts).toEqual([
    [2, 0], [2, 0], [1, 1], [0, 2], [1, 1], [2, 0], [2, 0], [1, 1], [0, 2], [1, 1], [2, 0], [2, 0]
  ]);
  expect(result.created[0]).toBe(2);
  expect([result.created[1], result.created[6], result.created[11]]).toEqual([0, 0, 0]);
  expect(result.created.slice(6, 11)).toEqual(result.created.slice(1, 6));
  expect(Math.max(...result.created.slice(1))).toBeLessThanOrEqual(1);
}

export function lodSuite(kinds: LODBackend[]): void {
  describe.each(kinds)('LOD rendering on %s', (kind) => {
    it('switches distance levels with the camera, including multi-level jumps, hysteresis and instances hidden and shown through a level', async () => {
      const result = await distanceProbe(kind);
      expect(result.backend).toBe(kind);
      expect(result.frames).toEqual(expectedDistanceFrames);
    });

    it('switches screen-size levels with the orthographic zoom like ordinary meshes', async () => {
      const result = await screenProbe(kind, 'zoom');
      expect(result).toEqual({ backend: kind, mismatches: [0, 0, 0], drawn: [[[0], [1], [2]], [[0, 1], [], []], [[], [0], [1, 2]]] });
    });

    it.each(['colors', 'growth', 'alternating', 'empty', 'override', 'groups'] as const)('draws every level like ordinary meshes (%s)', async (variant) => {
      const result = await screenProbe(kind, variant);
      expect(result.backend).toBe(kind);
      expect(result.mismatches.every((count) => count === 0)).toBe(true);
      expect(result.mismatches.length).toBeGreaterThan(2);
    });

    it('draws transparent levels from the coarsest', async () => {
      expect(await transparentProbe(kind)).toEqual({ backend: kind, mismatches: [0], drawn: [[[0], [1]]] });
    });

    it.each(['directional', 'spot', 'point', 'two'] as const)('casts shadow levels chosen by the main camera (%s)', async (light) => {
      const result = await shadowProbe(kind, light);
      expect(result).toMatchObject({ backend: kind, mismatches: [0] });
    });

    it.each(['directional', 'point'] as const)('casts main levels chosen by the main camera without shadow levels (%s)', async (light) => {
      const result = await shadowProbe(kind, light, true);
      expect(result).toMatchObject({ backend: kind, mismatches: [0] });
    });

    it('keeps the main selection across a shadow map rendered between main draws', async () => {
      const result = await nestedShadowProbe(kind, 'separate');
      expect(result).toEqual({ backend: kind, selections: [2, 0, 0], mismatches: [0, 0, 0] });
    });

    it('selects the main list again after a shadow selection rewrote a shared level', async () => {
      const result = await nestedShadowProbe(kind, 'shared');
      expect(result.backend).toBe(kind);
      expect(result.selections).toEqual(kind === 'webgl' ? [2, 2, 2] : [3, 2, 2]);
      expect(result.mismatches).toEqual([0, 0, 0]);
    });

    if (kind !== 'webgl') {
      it('rebuilds node render objects only when level counts cross one instance', async () => {
        const result = await rebuildProbe(kind);
        expect(result.backend).toBe(kind);
        expectBoundedRebuilds(result);
      });

      it('publishes previous-frame matrices of instances drawn by levels and releases the level history on removal', async () => {
        const result = await historyProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.drawn).toEqual([[0], [1]]);
        expect(result.still).toBeCloseTo(0, 4);
        expect(result.moving[0]).toBeCloseTo(0, 4);
        expect(result.moving[1]).toBeCloseTo(0.1, 4);
        expect(result.moving[2]).toBeCloseTo(0, 4);
        expect(result.moving[3]).toBeCloseTo(0, 4);
      });
    }
  });
}
