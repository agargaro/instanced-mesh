import { describe, expect, it } from 'vitest';
import { colorProbe } from './color-probe.js';
import type { ColorBackend } from './color-probe.js';

export function colorSuite(kinds: ColorBackend[]): void {
  describe.each(kinds)('instance color and opacity on %s', (kind) => {
    it.each(['transparent', 'opaque', 'alphaTest', 'vertexColors3', 'vertexColors4', 'growth', 'lod', 'groups', 'override', 'shadows', 'sorted'] as const)(
      'draws like ordinary meshes with the same material color and opacity (%s)', async (scenario) => {
        const result = await colorProbe(kind, scenario);
        expect(result.backend).toBe(kind);
        expect(result.mismatches.length).toBeGreaterThan(0);
        expect(result.mismatches.every((count) => count === 0)).toBe(true);
        expect(result.coverage.every((count) => count > 0)).toBe(true);
        expect(result.recompiled).toBe(0);
      });

    if (kind !== 'webgl') {
      it('multiplies the instance opacity into a material opacityNode', async () => {
        const result = await colorProbe(kind, 'opacityNode');
        expect(result.backend).toBe(kind);
        expect(result.mismatches).toEqual([0]);
        expect(result.coverage.every((count) => count > 0)).toBe(true);
      });
    }
  });
}
