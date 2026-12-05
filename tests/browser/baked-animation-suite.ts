import { describe, expect, it } from 'vitest';
import { allFeaturesProbe, bakedNormalsProbe, bakedProbe, bakedShadowProbe } from './baked-animation-probe.js';
import { skinningLevelsProbe } from './skinning-levels-probe.js';
import type { ComparisonResult, SkinBackend } from './skinning-probe.js';

function expectMatches(result: ComparisonResult, kind: SkinBackend): void {
  expect(result.backend).toBe(kind);
  expect(result.mismatches.length).toBeGreaterThan(0);
  expect(result.mismatches.every((count) => count === 0)).toBe(true);
  expect(result.coverage.every((count) => count > 0)).toBe(true);
}

export function bakedAnimationSuite(kinds: SkinBackend[]): void {
  describe.each(kinds)('baked animation on %s', (kind) => {
    it.each(['frames', 'interpolated', 'detached', 'mixed', 'crossfade', 'nested', 'levels', 'growth', 'lod', 'shared', 'clips', 'blend', 'disposed', 'half'] as const)('draws baked poses like SkinnedMesh (%s)', async (variant) => {
      expectMatches(await bakedProbe(kind, variant), kind);
    });

    it('advances playback with the clock alone, uploading no record', async () => {
      const result = await bakedProbe(kind, 'clock');
      expectMatches(result, kind);
      expect(result.recordUploads).toBe(0);
    });

    it('lights baked normals like SkinnedMesh', async () => {
      expectMatches(await bakedNormalsProbe(kind), kind);
    });

    it.each(['directional', 'spot', 'point'] as const)('casts baked shadows (%s)', async (light) => {
      expectMatches(await bakedShadowProbe(kind, light), kind);
    });

    it('casts baked shadow LOD levels', async () => {
      expectMatches(await bakedShadowProbe(kind, 'directional', true), kind);
    });

    it.each(['slots', 'slots-captured', 'reduced', 'nearest', 'nearest-crossfade', 'levels', 'count-change', 'referenced', 'index-change', 'geometry-change'] as const)(
      'draws skinning levels like SkinnedMesh (%s)', async (variant) => {
        expectMatches(await skinningLevelsProbe(kind, variant), kind);
      }
    );

    it('casts nearest frames from a shadow level while the owner interpolates', async () => {
      expectMatches(await bakedShadowProbe(kind, 'directional', true, true), kind);
    });

    if (kind !== 'webgl') {
      it('draws every per-instance input at once with a velocity MRT', async () => {
        const result = await allFeaturesProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.errors).toEqual([]);
        expect(result.coverage).toBeGreaterThan(0);
      });
    }
  });
}
