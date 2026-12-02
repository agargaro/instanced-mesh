import { vi } from 'vitest';
import { createGLStub } from './classicRenderer.js';

/** Fields of an initialized WebGPURenderer read by preparation. */
export function nodeRendererCache() {
  return {
    isWebGPURenderer: true,
    _initialized: true,
    _nodes: { getForRenderCacheKey: vi.fn().mockReturnValue(0) },
    _precompilationState: null,
    _callDepth: -1
  };
}

/**
 * CPU-only node backend with the fields preparation validates: a device with storage limits (native) and a WebGL2 stub (fallback).
 * Its `get` reports no GPU resource, so uploads defer to three.js.
 */
export function nodeBackend(prototype: object): object {
  return Object.assign(Object.create(prototype) as object, {
    device: { limits: { maxStorageBufferBindingSize: 2 ** 31 } },
    gl: createGLStub(),
    get: () => ({})
  });
}
