import { describe, expect, it } from 'vitest';
import {
  morphAnimationColorsProbe, morphAnimationFeaturesProbe, morphAnimationMaterialProbe, morphAnimationNormalsProbe, morphAnimationProbe, morphAnimationShadowProbe,
  morphAnimationVelocityProbe
} from './morph-animation-probe.js';
import type { MorphAnimationBackend, MorphMaterialName } from './morph-animation-probe.js';

const MATERIALS: MorphMaterialName[] = ['basic', 'lambert', 'phong', 'standard', 'physical', 'toon', 'matcap', 'normal', 'depth'];

/** Material cases of a backend: node renderers of three.js 0.187.0 map no node material to `MeshDepthMaterial`, so a Mesh draws nothing there. */
function materialCases(kind: MorphAnimationBackend): Array<[MorphMaterialName, 'captured' | 'baked']> {
  const names = kind === 'webgl' ? MATERIALS : MATERIALS.filter((name) => name !== 'depth');

  return names.flatMap((name) => [[name, 'captured'], [name, 'baked']] as Array<[MorphMaterialName, 'captured' | 'baked']>);
}
import type { ComparisonResult } from './skinning-probe.js';

function expectMatches(result: ComparisonResult, kind: MorphAnimationBackend): void {
  expect(result.backend).toBe(kind);
  expect(result.mismatches.length).toBeGreaterThan(0);
  expect(result.mismatches.every((count) => count === 0)).toBe(true);
  expect(result.coverage.every((count) => count > 0)).toBe(true);
}

export function morphAnimationSuite(kinds: MorphAnimationBackend[]): void {
  describe.each(kinds)('baked morph animation on %s', (kind) => {
    it.each([
      'frames', 'interpolated', 'absolute', 'nearest', 'half', 'mixed', 'stopped', 'crossfade', 'nested', 'nested-absolute', 'blend', 'growth', 'lod', 'shared',
      'clips', 'disposed', 'retargeted', 'callback', 'bounds', 'skinned'
    ] as const)('draws baked weights like Mesh (%s)', async (variant) => {
      expectMatches(await morphAnimationProbe(kind, variant), kind);
    });

    it('advances playback with the clock alone, uploading no record', async () => {
      const result = await morphAnimationProbe(kind, 'clock');
      expectMatches(result, kind);
      expect(result.recordUploads).toBe(0);
    });

    it('shares a material with captured weights and an ordinary morphed Mesh without changing shared shader state', async () => {
      const result = await morphAnimationProbe(kind, 'scene');
      expectMatches(result, kind);
      expect(result.untouched).toBe(true);
    });

    it('lights baked normals like Mesh', async () => {
      expectMatches(await morphAnimationNormalsProbe(kind), kind);
    });

    it.each([true, false])('lights baked normals next to captured weights like Mesh (relative=%s)', async (relative) => {
      expectMatches(await morphAnimationNormalsProbe(kind, true, relative), kind);
    });

    it.each([true, false])('applies baked color targets like Mesh (relative=%s)', async (relative) => {
      expectMatches(await morphAnimationColorsProbe(kind, relative), kind);
    });

    it.each([true, false])('applies baked color targets with MeshPhongMaterial like Mesh (relative=%s)', async (relative) => {
      expectMatches(await morphAnimationColorsProbe(kind, relative, true), kind);
    });

    it.each([true, false])('lights normals and applies colors of nested fades like Mesh (relative=%s)', async (relative) => {
      expectMatches(await morphAnimationNormalsProbe(kind, false, relative, true), kind);
      expectMatches(await morphAnimationColorsProbe(kind, relative, false, true), kind);
    });

    it.each(materialCases(kind))('draws position, normal and color targets with the %s material like Mesh (%s weights)', async (name, path) => {
      expectMatches(await morphAnimationMaterialProbe(kind, name, path), kind);
    });

    it.each(['directional', 'spot', 'point'] as const)('casts baked morph shadows (%s)', async (light) => {
      expectMatches(await morphAnimationShadowProbe(kind, light), kind);
    });

    it('casts baked morph shadow LOD levels', async () => {
      expectMatches(await morphAnimationShadowProbe(kind, 'directional', true), kind);
    });

    if (kind !== 'webgl') {
      it('writes the velocity of moving instances and none for playing clips', async () => {
        const result = await morphAnimationVelocityProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.moving).toBeCloseTo(0.1, 4);
        expect(result.still).toBeCloseTo(0, 4);
        expect(result.covered).toBe(true);
      });

      it('draws every per-instance input at once with a morph bake and a velocity MRT', async () => {
        const result = await morphAnimationFeaturesProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.errors).toEqual([]);
        expect(result.coverage).toBeGreaterThan(0);
      });
    }
  });
}
