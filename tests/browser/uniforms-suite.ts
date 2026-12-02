import { describe, expect, it } from 'vitest';
import { uniformsProbe } from './uniforms-probe.js';
import type { TypeScenario, UniformsBackend, UniformsResult, UniformsScenario } from './uniforms-probe.js';

const typeScenarios = (['vertex', 'fragment'] as const).flatMap((stage) => (['float', 'vec2', 'vec3', 'vec4', 'mat3', 'mat4'] as const).map((type): TypeScenario => `${stage}-${type}`));

function expectSamePixels(result: UniformsResult, kind: UniformsBackend): void {
  expect(result.backend).toBe(kind);
  expect(result.mismatches.length).toBeGreaterThan(0);
  expect(result.mismatches.every((count) => count === 0)).toBe(true);
  expect(result.coverage.every((count) => count > 0)).toBe(true);
}

export function uniformsSuite(kinds: UniformsBackend[]): void {
  describe.each(kinds)('per-instance uniforms on %s', (kind) => {
    it.each(typeScenarios)('draws like ordinary uniforms (%s)', async (scenario) => {
      expectSamePixels(await uniformsProbe(kind, scenario), kind);
    });

    const shared: UniformsScenario[] = ['packed', 'displacement', 'stages', 'standard', 'growth', 'layouts', 'lod', 'groups', 'override', 'shadows', 'highIds'];
    it.each(shared)('draws like ordinary uniforms (%s)', async (scenario) => {
      expectSamePixels(await uniformsProbe(kind, scenario), kind);
    });

    it('re-uploads written values without recompiling', async () => {
      const result = await uniformsProbe(kind, 'update');
      expectSamePixels(result, kind);
      expect(result.recompiled).toBe(0);
    });

    if (kind === 'webgl') {
      it('shadows a uniform added by the user onBeforeCompile', async () => {
        expectSamePixels(await uniformsProbe(kind, 'onBeforeCompile'), kind);
      });

      it('shares programs between equal layouts and compiles one more for a different layout', async () => {
        const result = await uniformsProbe(kind, 'programs');
        expect(result.backend).toBe(kind);
        expect(result.programs).toEqual([0, 1]);
      });
    } else {
      it('overrides the properties of a MeshStandardNodeMaterial', async () => {
        expectSamePixels(await uniformsProbe(kind, 'standardNode'), kind);
      });

      it('reads the fallback for ordinary meshes, meshes without uniforms and meshes with another type', async () => {
        expectSamePixels(await uniformsProbe(kind, 'fallback'), kind);
      });

      it('displaces each instance with its own displacementScale and displacementBias', async () => {
        expectSamePixels(await uniformsProbe(kind, 'displacementMap'), kind);
      });

      it('keeps material references bound to another material', async () => {
        expectSamePixels(await uniformsProbe(kind, 'boundReference'), kind);
      });

      it('fails the build naming the uniform when there is no fallback', async () => {
        const result = await uniformsProbe(kind, 'missingFallback');
        expect(result.backend).toBe(kind);
        expect(result.error).toMatch(/tint/);
      });
    }
  });
}
