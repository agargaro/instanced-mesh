import type { WebGPURenderer } from 'three/webgpu';
import type { NodeRendererInternals } from '../ThreeInternals.js';
import { isInstancedMesh2 } from '../../utils/isInstancedMesh2.js';
import { patchMethod } from '../MethodPatcher.js';
import { recordRenderObject } from './RenderObjectRegistry.js';

type NodeManager = NodeRendererInternals['_nodes'];

/** Keeps each mesh's node graph out of shared cache entries and records the render objects built for it. */
export function patchRenderCacheKey(renderer: WebGPURenderer): void {
  const nodes = (renderer as unknown as NodeRendererInternals)._nodes;

  patchMethod(nodes, 'getForRenderCacheKey', (original) => function (this: NodeManager, renderObject) {
    const cacheKey = original.call(this, renderObject);
    const mesh = renderObject.object;

    if (!isInstancedMesh2(mesh)) return cacheKey;

    recordRenderObject(renderObject);
    return `${String(cacheKey)}:instance:${String(mesh.id)}`;
  });
}
