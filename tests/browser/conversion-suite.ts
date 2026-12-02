import { describe, expect, it } from 'vitest';
import { conversionProbe } from './conversion-probe.js';
import type { ConversionBackend } from './conversion-probe.js';

export function conversionSuite(kinds: ConversionBackend[]): void {
  describe.each(kinds)('createInstancedMesh2From on %s', (kind) => {
    it.each(['instanced', 'normals', 'tangents', 'morph', 'groups', 'attached', 'detached', 'shared'] as const)('draws like its source (%s)', async (scenario) => {
      const result = await conversionProbe(kind, scenario);
      expect(result.backend).toBe(kind);
      expect(result.mismatches.length).toBeGreaterThan(0);
      expect(result.mismatches.every((count) => count === 0)).toBe(true);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });
  });
}
