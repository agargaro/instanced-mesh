import type { BufferAttributeJSON, BufferGeometryJSON, JSONMeta, MeshJSON } from 'three';
import { BufferGeometry } from 'three';
import { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import type { DrawIndexAttributeFlags } from '../../core/DrawIndexBuffer.js';
import { patchMethod } from '../MethodPatcher.js';

const instancedMeshFields: readonly string[] = ['count', 'instanceMatrix', 'instanceColor'];

/** Keeps the JSON independent of the WebGLRenderer integration, which makes three.js write instanced-mesh fields and draw indices. */
export function patchSerialization(): void {
  patchMethod(InstancedMesh2.prototype, 'toJSON', (original) => function (this: InstancedMesh2, meta?: JSONMeta): MeshJSON {
    const output = original.call(this, meta);

    output.object = withoutInstancedMeshFields(output.object, this.type);

    return output;
  });

  patchMethod(BufferGeometry.prototype, 'toJSON', (original) => function (this: BufferGeometry): BufferGeometryJSON {
    const output = original.call(this);
    const data = output.data;

    if (data !== undefined) {
      data.attributes = withoutDrawIndices(this, data.attributes);
    }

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

function withoutDrawIndices(geometry: BufferGeometry, json: Record<string, BufferAttributeJSON>): Record<string, BufferAttributeJSON> {
  const attributes = geometry.attributes as Record<string, DrawIndexAttributeFlags>;
  const keys = Object.keys(json);

  if (!hasDrawIndices(attributes, keys)) return json;

  const result: Record<string, BufferAttributeJSON> = {};

  for (let i = 0, l = keys.length; i < l; i++) {
    const key = keys[i];

    if (attributes[key].isDrawIndexAttribute !== true) {
      result[key] = json[key];
    }
  }

  return result;
}

function hasDrawIndices(attributes: Record<string, DrawIndexAttributeFlags>, keys: string[]): boolean {
  for (let i = 0, l = keys.length; i < l; i++) {
    if (attributes[keys[i]].isDrawIndexAttribute === true) return true;
  }

  return false;
}
