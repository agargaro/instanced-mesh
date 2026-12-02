import { describe, expect, it } from 'vitest';
import { sortingProbe } from './sorting-probe.js';
import type { SortingBackend } from './sorting-probe.js';

export function sortingSuite(kinds: SortingBackend[]): void {
  describe.each(kinds)('sorted rendering on %s', (kind) => {
    it.each(['transparent', 'opaque', 'mixed', 'override', 'lod', 'shadows'] as const)('draws like ordinary meshes sorted by three.js (%s)', async (scenario) => {
      expect(await sortingProbe(kind, scenario)).toEqual({ backend: kind, mismatches: [0] });
    });

    it('follows material.transparent changed between frames', async () => {
      expect(await sortingProbe(kind, 'toggle')).toEqual({ backend: kind, mismatches: [0, 0] });
    });
  });
}
