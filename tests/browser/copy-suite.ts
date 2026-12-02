import { describe, expect, it } from 'vitest';
import { copyProbe } from './copy-probe.js';
import type { CopyBackend } from './copy-probe.js';

export function copySuite(kinds: CopyBackend[]): void {
  describe.each(kinds)('InstancedMesh2.clone on %s', (kind) => {
    it('draws its copy beside the source, independently, also after the source is disposed', async () => {
      const result = await copyProbe(kind);
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0, 0, 0]);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });
  });
}
