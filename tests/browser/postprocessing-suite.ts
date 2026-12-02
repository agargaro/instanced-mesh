import { describe, expect, it } from 'vitest';
import { postprocessingProbe } from './postprocessing-probe.js';
import type { PostprocessingBackend } from './postprocessing-probe.js';

export function postprocessingSuite(kinds: PostprocessingBackend[]): void {
  describe.each(kinds)('post processing and transmission on %s', (kind) => {
    it.each(['pass', 'override', 'cameras', 'transmission', 'doubleSidedTransmission', 'transmissionPass'] as const)(
      'draws like ordinary meshes (%s)', async (scenario) => {
        const result = await postprocessingProbe(kind, scenario);
        expect(result.backend).toBe(kind);
        expect(result.mismatches).toEqual([0, 0]);
        expect(result.coverage.every((count) => count > 0)).toBe(true);
      });
  });
}
