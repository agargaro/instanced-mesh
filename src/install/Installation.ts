import type { WebGLRenderer } from 'three';
import type { WebGLBackend, WebGPURenderer } from 'three/webgpu';
import type { NodeRendererInternals, BackendShape, RendererTypeFlags } from './ThreeInternals.js';
import type { RendererContext } from '../renderers/RendererContext.js';
import { getActiveInstallation, Installation, setActiveInstallation } from './ActiveInstallation.js';
import { trackColorMask } from './webgl-shared/ColorMask.js';
import { patchMethod, restorePatches } from './MethodPatcher.js';
import { patchInstancedMeshDraw } from './webgl/InstancedMeshDraw.js';
import { patchSerialization } from './webgl/Serialization.js';
import { patchMaterialReference } from './node/MaterialReference.js';
import { patchRenderCacheKey } from './node/RenderCacheKey.js';
import { patchSetupDiffuseColor } from './node/SetupDiffuseColor.js';
import { patchSetupObserver } from './node/SetupObserver.js';
import { patchSetupPosition } from './node/SetupPosition.js';
import { patchShadowPass } from './node/ShadowPass.js';
import { WebGLFallbackRendererContext } from '../renderers/webgl-fallback/WebGLFallbackRendererContext.js';
import { WebGLRendererContext } from '../renderers/webgl/WebGLRendererContext.js';
import { WebGPURendererContext } from '../renderers/webgpu/WebGPURendererContext.js';

/** Prepares one active renderer. A `WebGPURenderer` must be initialized first (`await renderer.init()`). */
export function prepareInstancedRenderer(renderer: WebGLRenderer | WebGPURenderer): void {
  const current = getActiveInstallation();

  if (current === null) {
    setActiveInstallation(new Installation(renderer, install(renderer)));
    return;
  }

  if (!current.context.active) {
    throw new Error('The previous uninstall failed; call uninstallInstancedRenderer again before preparing a renderer.');
  }

  if (current.renderer !== renderer) {
    throw new Error('This library module supports exactly one active renderer; call uninstallInstancedRenderer before preparing another.');
  }
}

/** Restores the patches and releases the GPU resources of the renderer context; renderer, meshes, geometries and materials are not disposed. */
export function uninstallInstancedRenderer(): void {
  const current = getActiveInstallation();

  if (current === null) return;

  current.context.active = false;
  restorePatches();
  current.context.dispose();
  setActiveInstallation(null);
}

function install(renderer: WebGLRenderer | WebGPURenderer): RendererContext {
  try {
    return createRendererContext(renderer);
  } catch (error) {
    rollBackPatches(error);
    throw error;
  }
}

function createRendererContext(renderer: WebGLRenderer | WebGPURenderer): RendererContext {
  const flags = renderer as RendererTypeFlags;

  if (flags.isWebGLRenderer === true) return prepareWebGLRenderer(renderer as WebGLRenderer);
  if (flags.isWebGPURenderer === true) return prepareWebGPURenderer(renderer as WebGPURenderer);
  throw new Error('Unsupported renderer: expected a three.js WebGLRenderer or WebGPURenderer.');
}

function prepareWebGLRenderer(renderer: WebGLRenderer): RendererContext {
  patchRendererDispose(renderer);
  patchInstancedMeshDraw();
  patchSerialization();

  const gl = renderer.getContext() as WebGL2RenderingContext;

  return new WebGLRendererContext(renderer, trackColorMask(gl));
}

function prepareWebGPURenderer(renderer: WebGPURenderer): RendererContext {
  if (!renderer.hasInitialized()) throw new Error('Await renderer.init() before calling prepareInstancedRenderer.');

  assertWebGPURendererInternals(renderer as unknown as Partial<NodeRendererInternals>);

  const backend = renderer.backend as BackendShape;
  const isWebGPUBackend = backend.isWebGPUBackend === true;

  if (!isWebGPUBackend && backend.isWebGLBackend !== true) throw unsupported('WebGPURenderer backend');

  patchRendererDispose(renderer);
  installWebGPURendererPatches(renderer);

  if (isWebGPUBackend) return new WebGPURendererContext(renderer);

  const gl = backend.gl as WebGL2RenderingContext;

  return new WebGLFallbackRendererContext(backend as WebGLBackend, gl, trackColorMask(gl));
}

function installWebGPURendererPatches(renderer: WebGPURenderer): void {
  patchSetupObserver();
  patchSetupPosition();
  patchSetupDiffuseColor();
  patchMaterialReference();
  patchShadowPass();
  patchRenderCacheKey(renderer);
}

function assertWebGPURendererInternals(renderer: Partial<NodeRendererInternals>): void {
  if (renderer._precompilationState === undefined) throw unsupported('WebGPURenderer compilation state');
  if (typeof renderer._callDepth !== 'number') throw unsupported('WebGPURenderer call depth');
}

function unsupported(integration: string): Error {
  return new Error(`Unsupported three.js ${integration} integration.`);
}

function rollBackPatches(preparationError: unknown): void {
  try {
    restorePatches();
  } catch (rollbackError) {
    throw new AggregateError([preparationError, rollbackError], 'Renderer preparation and rollback failed.', { cause: rollbackError });
  }
}

function patchRendererDispose(renderer: WebGLRenderer | WebGPURenderer): void {
  patchMethod(renderer, 'dispose', (method) => {
    const original: () => unknown = method;

    return function (this: WebGLRenderer | WebGPURenderer): void | Promise<void> {
      uninstallAfterDisposal();
      return original.call(this) as Promise<void> | undefined;
    };
  });
}

function uninstallAfterDisposal(): void {
  try {
    uninstallInstancedRenderer();
  } catch (error) {
    console.error('Automatic InstancedMesh2 renderer uninstall failed:', error);
  }
}
