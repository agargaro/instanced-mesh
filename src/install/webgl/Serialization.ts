import type { JSONMeta, MeshJSON } from 'three';
import { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import { patchMethod } from '../MethodPatcher.js';

const instancedMeshFields: readonly string[] = ['count', 'instanceMatrix', 'instanceColor'];

/** Keeps the JSON independent of the WebGLRenderer integration, which makes three.js write instanced-mesh fields. */
export function patchSerialization(): void {
  patchMethod(InstancedMesh2.prototype, 'toJSON', (original) => function (this: InstancedMesh2, meta?: JSONMeta): MeshJSON {
    const output = original.call(this, meta);

    output.object = withoutInstancedMeshFields(output.object, this.type);

    return output;
  });
}

function withoutInstancedMeshFields<T extends object>(object: T, type: string): T {
  const source = object as unknown as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const keys = Object.keys(source);

  for (let i = 0, l = keys.length; i < l; i++) {
    const key = keys[i];

    if (!instancedMeshFields.includes(key)) {
      result[key] = source[key];
    }
  }

  result['type'] = type;

  return result as T;
}
