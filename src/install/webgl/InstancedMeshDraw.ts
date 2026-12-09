import type { DataTexture, GLBufferAttribute } from 'three';
import { InstancedBufferAttribute } from 'three';
import type { DrawIndexAttributeFlags } from '../../core/DrawIndexBuffer.js';
import { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import { patchAccessor, patchMethod, patchProperty } from '../MethodPatcher.js';

type InstanceMatrix = InstancedBufferAttribute | GLBufferAttribute;

interface InstancedMeshDrawFields {
  isInstancedMesh: boolean;
  instanceMatrix: InstanceMatrix;
  instanceColor: InstancedBufferAttribute | null;
  morphTexture: DataTexture | null;
}

interface DrawIndexSource {
  readonly attribute?: GLBufferAttribute & DrawIndexAttributeFlags;
}

/** Never bound: the instancing shader shadows `instanceMatrix` with a local. */
const instanceMatrixPlaceholder = new InstancedBufferAttribute(new Float32Array(0), 16);
let disposeDepth = 0;

/**
 * Makes three.js draw `InstancedMesh2` as an instanced mesh; the draw hooks are class methods that delegate to the adapter.
 * three.js registers the draw-index attribute through `instanceMatrix` and deletes `instanceMatrix` when a mesh is disposed,
 * so during `dispose` it resolves to the placeholder. The inert fields of the first preparation stay after uninstall for the
 * dispose listener three.js keeps on the meshes it drew.
 */
export function patchInstancedMeshDraw(): void {
  const prototype = InstancedMesh2.prototype as unknown as InstancedMeshDrawFields;

  if (!Object.hasOwn(prototype, 'instanceMatrix')) {
    Object.defineProperty(prototype, 'instanceMatrix', { value: instanceMatrixPlaceholder, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(prototype, 'instanceColor', { value: null, writable: true, enumerable: false, configurable: true });
  }

  patchProperty(prototype, 'isInstancedMesh', true);
  patchAccessor(prototype, 'instanceMatrix', getInstanceMatrix);
  patchProperty(prototype, 'morphTexture', null);
  patchMethod(InstancedMesh2.prototype, 'dispose', (original) => function (this: InstancedMesh2): void {
    disposeDepth++;

    try {
      original.call(this);
    } finally {
      disposeDepth--;
    }
  });
}

function getInstanceMatrix(this: InstancedMeshDrawFields): InstanceMatrix {
  const attribute = ((this as unknown as InstancedMesh2)._indexBuffer.adapter as DrawIndexSource).attribute;

  if (disposeDepth !== 0 || attribute?.isDrawIndexAttribute !== true) return instanceMatrixPlaceholder;

  return attribute;
}
