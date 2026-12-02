import { describe, expect, it } from 'vitest';
import { disposeProbe } from './dispose-probe.js';
import type { DisposeBackend } from './dispose-probe.js';

/**
 * Renderer memory counters each scenario releases, from the buffers it holds. Classic WebGL counts data textures only (draw indices
 * are GL buffers outside `renderer.info`); the fallback adds one draw-index attribute per drawn mesh; native WebGPU counts storage
 * buffers, with one draw-index buffer per renderer call depth that drew the mesh (shadow maps are nested renders).
 */
const RELEASED: Record<DisposeBackend, { level: number; reuse: number; reuseData: number; shared: number; shadows: number }> = {
  // reuse: matrices and colors. reuseData: matrices, colors, morph weights and uniforms. shared and shadows: matrices and colors.
  webgl: { level: 0, reuse: 2, reuseData: 4, shared: 2, shadows: 2 },
  // As classic, plus the draw indices of the owner and of the level (reuse) or of the mesh.
  fallback: { level: 1, reuse: 4, reuseData: 5, shared: 3, shadows: 3 },
  // As the fallback, with the shadow map drawing from a second call depth.
  webgpu: { level: 1, reuse: 4, reuseData: 5, shared: 3, shadows: 4 }
};

export function disposeSuite(kinds: DisposeBackend[]): void {
  describe.each(kinds)('InstancedMesh2.dispose on %s', (kind) => {
    it('leaves no renderer memory after a create-draw-dispose cycle', async () => {
      const result = await disposeProbe(kind, 'memory');
      expect(result.backend).toBe(kind);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
      expect(result.leaked).toEqual({ textures: 0, attributes: 0, storageAttributes: 0, geometries: 0 });
    });

    it('releases its resources and draws again as before, with later changes, also after disposing its level alone', async () => {
      const result = await disposeProbe(kind, 'reuse');
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0, 0, 0, 0]);
      expect(result.levelReleased).toBe(RELEASED[kind].level);
      expect(result.released).toBe(RELEASED[kind].reuse);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });

    it('draws colors, morph weights and per-instance uniforms again after disposal, with later changes', async () => {
      const result = await disposeProbe(kind, 'reuseData');
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0, 0]);
      expect(result.changed).toBeGreaterThan(0);
      expect(result.released).toBe(RELEASED[kind].reuseData);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });

    it('keeps another mesh drawing a shared geometry, and draws again after its own and the geometry disposal', async () => {
      const result = await disposeProbe(kind, 'shared');
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0, 0]);
      expect(result.released).toBe(RELEASED[kind].shared);
      expect(result.drawIndexBytes).toEqual(kind === 'webgl' ? [0, 8] : []);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });

    it('releases every storage buffer, render object and memory counter over repeated large LOD meshes', async () => {
      const result = await disposeProbe(kind, 'cycles');
      expect(result.backend).toBe(kind);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
      expect(result.leaked).toEqual({ textures: 0, attributes: 0, storageAttributes: 0, geometries: 0 });
      expect(result.renderObjects).toBe(0);
      expect(result.liveStorageBuffers).toBe(0);
    });

    it('keeps no render object of the levels clearLOD removes, and the shared level assets draw again', async () => {
      const result = await disposeProbe(kind, 'clearLOD');
      expect(result.backend).toBe(kind);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
      expect(result.leaked).toEqual({ textures: 0, attributes: 0, storageAttributes: 0, geometries: 0 });
      expect(result.renderObjects).toBe(0);
      expect(result.mismatches).toEqual([0]);
    });

    it('rebuilds draws after shader input changes without dispatching the mesh dispose event', async () => {
      const result = await disposeProbe(kind, 'listeners');
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0]);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
      expect(result.listenerCalls).toEqual([0, 1]);
    });

    it('draws a sorted transparent shadow caster again in a new frame', async () => {
      const result = await disposeProbe(kind, 'shadows');
      expect(result.backend).toBe(kind);
      expect(result.mismatches).toEqual([0]);
      expect(result.released).toBe(RELEASED[kind].shadows);
      expect(result.coverage.every((count) => count > 0)).toBe(true);
    });
  });
}
