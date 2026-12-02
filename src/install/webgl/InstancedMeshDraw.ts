import type { DataTexture } from 'three';
import { InstancedBufferAttribute } from 'three';
import { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import { patchProperty } from '../MethodPatcher.js';

interface InstancedMeshDrawFields {
  isInstancedMesh: boolean;
  instanceMatrix: InstancedBufferAttribute;
  instanceColor: InstancedBufferAttribute | null;
  morphTexture: DataTexture | null;
}

/** Required by three.js on instanced meshes, never bound: the instancing shader shadows `instanceMatrix` with a local. */
const instanceMatrixPlaceholder = new InstancedBufferAttribute(new Float32Array(0), 16);

/** Makes three.js draw `InstancedMesh2` as an instanced mesh; the draw hooks are class methods that delegate to the adapter. */
export function patchInstancedMeshDraw(): void {
  const prototype = InstancedMesh2.prototype as unknown as InstancedMeshDrawFields;

  patchProperty(prototype, 'isInstancedMesh', true);
  patchProperty(prototype, 'instanceMatrix', instanceMatrixPlaceholder);
  patchProperty(prototype, 'instanceColor', null);
  patchProperty(prototype, 'morphTexture', null);
}
