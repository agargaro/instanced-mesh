import type { DataTexture, GLBufferAttribute } from 'three';
import { InstancedBufferAttribute } from 'three';
import { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import type { DrawIndexAttributeFlags } from '../../renderers/webgl/GLDrawIndices.js';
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
  disposing?: boolean;
}

/** Never bound: the instancing shader shadows `instanceMatrix` with a local. */
const instanceMatrixPlaceholder = new InstancedBufferAttribute(new Float32Array(0), 16);

/** Makes three.js draw `InstancedMesh2` as an instanced mesh; the draw hooks are class methods that delegate to the adapter. */
export function patchInstancedMeshDraw(): void {
  const prototype = InstancedMesh2.prototype as unknown as InstancedMeshDrawFields;

  if (!Object.hasOwn(prototype, 'instanceMatrix')) {
    Object.defineProperty(prototype, 'instanceMatrix', { value: instanceMatrixPlaceholder, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(prototype, 'instanceColor', { value: null, writable: true, enumerable: false, configurable: true });
  }

  patchProperty(prototype, 'isInstancedMesh', true);
  patchAccessor(prototype, 'instanceMatrix', getInstanceMatrix);
  patchProperty(prototype, 'morphTexture', null);
  patchMethod(InstancedMesh2.prototype, 'dispose', wrapDispose);
}

function wrapDispose(original: () => void): () => void {
  return function (this: InstancedMesh2): void {
    const indices = this._indexBuffer.adapter as DrawIndexSource;

    if (indices.attribute?.isDrawIndexAttribute !== true) {
      original.call(this);
      return;
    }

    const disposing = indices.disposing === true;

    indices.disposing = true;

    try {
      original.call(this);
    } finally {
      indices.disposing = disposing;
    }
  };
}

function getInstanceMatrix(this: InstancedMeshDrawFields): InstanceMatrix {
  const indices = (this as unknown as InstancedMesh2)._indexBuffer.adapter as DrawIndexSource;
  const attribute = indices.attribute;

  if (attribute?.isDrawIndexAttribute !== true || indices.disposing === true) return instanceMatrixPlaceholder;

  return attribute;
}
