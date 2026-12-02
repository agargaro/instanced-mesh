import { describe, expect, it } from 'vitest';
import { limitProbe, nodeProbe, normalsProbe, poseProbe, shadowProbe, velocityProbe } from './skinning-probe.js';
import type { ComparisonResult, SkinBackend } from './skinning-probe.js';

function expectMatches(result: ComparisonResult, kind: SkinBackend): void {
  expect(result.backend).toBe(kind);
  expect(result.mismatches.length).toBeGreaterThan(0);
  expect(result.mismatches.every((count) => count === 0)).toBe(true);
  expect(result.coverage.every((count) => count > 0)).toBe(true);
}

export function skinningSuite(kinds: SkinBackend[]): void {
  describe.each(kinds)('skinning on %s', (kind) => {
    it.each(['attached', 'detached', 'moved', 'growth', 'callback', 'bindMatrices', 'override', 'groups', 'tangents', 'withoutNormals', 'lod'] as const)('draws poses like SkinnedMesh (%s)', async (variant) => {
      expectMatches(await poseProbe(kind, variant), kind);
    });

    it('shares a material with an ordinary SkinnedMesh without changing shared shader state', async () => {
      const result = await poseProbe(kind, 'mixed');
      expectMatches(result, kind);
      expect(result.untouched).toBe(true);
    });

    it('draws a level geometry without skin attributes rigid and warns once', async () => {
      const result = await poseProbe(kind, 'rigidLevel');
      expectMatches(result, kind);
      expect(result.warnings).toBe(1);
    });

    it('lights skinned normals like SkinnedMesh', async () => {
      expectMatches(await normalsProbe(kind), kind);
    });

    it.each(['directional', 'spot', 'point'] as const)('casts skinned shadows (%s)', async (light) => {
      expectMatches(await shadowProbe(kind, light), kind);
    });

    it('casts skinned shadow LOD levels', async () => {
      expectMatches(await shadowProbe(kind, 'directional', true), kind);
    });

    if (kind === 'webgl') {
      it('draws shader materials without skinning chunks rigid', async () => {
        expectMatches(await poseProbe(kind, 'shaderMaterial'), kind);
      });
    } else {
      it.each(['positionNode', 'displacement'] as const)('applies %s after skinning', async (variant) => {
        expectMatches(await nodeProbe(kind, variant), kind);
      });

      it('writes the velocity of moving skinned instances', async () => {
        const result = await velocityProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.moving).toBeCloseTo(0.1, 4);
        expect(result.still).toBeCloseTo(0, 4);
      });
    }

    if (kind === 'webgpu') {
      it('rejects pose storage beyond the storage binding limit, leaving state intact', async () => {
        expect(await limitProbe(kind)).toEqual({ backend: kind, error: 'RangeError', capacity: 1, poseKept: true });
      });
    }
  });
}
