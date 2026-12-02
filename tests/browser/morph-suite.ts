import { describe, expect, it } from 'vitest';
import { colorsProbe, colorTargetsProbe, layoutProbe, limitProbe, morphProbe, nodeProbe, normalsProbe, shadowProbe, velocityProbe } from './morph-probe.js';
import type { ComparisonResult, MorphBackend } from './morph-probe.js';

function expectMatches(result: ComparisonResult, kind: MorphBackend): void {
  expect(result.backend).toBe(kind);
  expect(result.mismatches.length).toBeGreaterThan(0);
  expect(result.mismatches.every((count) => count === 0)).toBe(true);
  expect(result.coverage.every((count) => count > 0)).toBe(true);
}

export function morphSuite(kinds: MorphBackend[]): void {
  describe.each(kinds)('morph targets on %s', (kind) => {
    it.each(['relative', 'absolute', 'meshInfluences', 'manyTargets', 'fullRows', 'retargeted', 'growth', 'callback', 'flags', 'override', 'lod', 'skinned'] as const)('draws weights like Mesh (%s)', async (variant) => {
      expectMatches(await morphProbe(kind, variant), kind);
    });

    it('shares a material with an ordinary morphed Mesh without changing shared shader state', async () => {
      const result = await morphProbe(kind, 'mixed');
      expectMatches(result, kind);
      expect(result.untouched).toBe(true);
    });

    it('lights morph normals like Mesh', async () => {
      expectMatches(await normalsProbe(kind), kind);
    });

    it('applies color targets like Mesh', async () => {
      expectMatches(await colorsProbe(kind), kind);
    });

    it.each(['rgb', 'rgb-absolute', 'rgba-absolute', 'no-attribute', 'normals', 'instance-color', 'mesh-influences', 'lod'] as const)(
      'applies color targets like Mesh (%s)', async (variant) => {
        expectMatches(await colorTargetsProbe(kind, variant), kind);
      }
    );

    it.each(['rgb', 'rgba-absolute'] as const)('applies color targets with MeshPhongMaterial like Mesh (%s)', async (variant) => {
      expectMatches(await colorTargetsProbe(kind, variant, true), kind);
    });

    it.each(['directional', 'spot', 'point'] as const)('casts morphed shadows (%s)', async (light) => {
      expectMatches(await shadowProbe(kind, light), kind);
    });

    it('casts morphed shadow LOD levels', async () => {
      expectMatches(await shadowProbe(kind, 'directional', true), kind);
    });

    if (kind !== 'webgl') {
      it.each(['positionNode', 'displacement'] as const)('applies %s after morphing', async (variant) => {
        expectMatches(await nodeProbe(kind, variant), kind);
      });

      it.each(['normals-added', 'vertices-changed'] as const)('rebuilds the target texture when the geometry layout changes (%s)', async (variant) => {
        const result = await layoutProbe(kind, variant);
        expectMatches(result, kind);
        expect(result.textures.slice(1)).toEqual([0, 0]);
      });

      it.each(['empty-normals', 'empty-colors'] as const)('reads present but empty target lists as zero targets (%s)', async (variant) => {
        expectMatches(await layoutProbe(kind, variant), kind);
      });

      it('ignores normal targets on a geometry without normals', async () => {
        expectMatches(await layoutProbe(kind, 'no-normal-attribute'), kind);
      });

      it('writes the velocity of moving instances and none for weight changes', async () => {
        const result = await velocityProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.moving).toBeCloseTo(0.1, 4);
        expect(result.still).toBeCloseTo(0, 4);
        expect(result.covered).toBe(true);
      });
    }

    if (kind === 'webgpu') {
      it('rejects weight storage beyond the storage binding limit, leaving state intact', async () => {
        const result = await limitProbe(kind);
        expect(result.backend).toBe(kind);
        expect(result.error).toBe('RangeError');
        expect(result.capacity).toBe(1);
        expect(result.weightsKept).toBe(true);
      });
    }
  });
}
