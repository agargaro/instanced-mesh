import { AttachedBindMode, Color, Matrix4, Mesh } from 'three';
import type { BufferGeometry, InstancedMesh, Material, Object3DEventMap, SkinnedMesh } from 'three';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';

import type { DrawIndexAttributeFlags } from '../core/DrawIndexBuffer.js';
import type { InstancedMesh2ConstructorArgs, InstancedMesh2Params } from '../core/InstancedMesh2.js';
import '../features/Accessor.js';
import '../features/Instances.js';
import '../features/Morph.js';
import '../features/Skinning.js';

export interface ConversionSourceFlags {
  readonly isMesh?: boolean;
  readonly isInstancedMesh?: boolean;
  readonly isInstancedMesh2?: boolean;
  readonly isSkinnedMesh?: boolean;
  readonly isBatchedMesh?: boolean;
}

const _matrix = new Matrix4();
const _color = new Color();
const _weights = new Mesh();

/**
 * Creates an `InstancedMesh2` from a `Mesh`, `InstancedMesh` or `SkinnedMesh`, sharing its geometry, materials and skeleton.
 * An `InstancedMesh` becomes IDs `0 … count − 1` with its matrices, colors and morph weights; a `Mesh` becomes an empty template.
 */
export function createInstancedMesh2From<TGeometry extends BufferGeometry, TMaterial extends Material | Material[], TPersistent extends boolean = boolean>(
  mesh: Mesh<TGeometry, TMaterial>, ...args: InstancedMesh2ConstructorArgs<TPersistent>): InstancedMesh2<TGeometry, TMaterial, Object3DEventMap, TPersistent> {
  const flags = mesh as ConversionSourceFlags;
  if (flags.isInstancedMesh2 === true) throw new TypeError('The source is already an InstancedMesh2.');
  if (flags.isMesh !== true) throw new TypeError('The source must be a Mesh, an InstancedMesh or a SkinnedMesh.');
  if (flags.isBatchedMesh === true) throw new TypeError('A BatchedMesh cannot be converted to an InstancedMesh2.');
  assertNoInstancedAttributes(mesh.geometry);

  const options: InstancedMesh2Params = args[0] ?? {};
  const instanced = flags.isInstancedMesh === true ? mesh as unknown as InstancedMesh : null;
  const count = instanced === null ? 0 : instanced.count;
  if (count > (options.maxCapacity ?? Infinity)) throw new RangeError('The source instance count exceeds maxCapacity.');

  const params = { ...options, capacity: Math.max(options.capacity ?? 0, count) } as InstancedMesh2Params<TPersistent>;
  const result = new InstancedMesh2<TGeometry, TMaterial, Object3DEventMap, TPersistent>(mesh.geometry, mesh.material, ...([params] as InstancedMesh2ConstructorArgs<TPersistent>));
  Mesh.prototype.copy.call(result, mesh, false);
  if (result.morphTargetInfluences === undefined) {
    result.updateMorphTargets();
  }

  if (instanced !== null) {
    copyInstances(result, instanced);
  }

  if (flags.isSkinnedMesh === true) {
    const skinned = mesh as unknown as SkinnedMesh;
    result.initSkeleton(skinned.skeleton, true, skinned.bindMatrix);
    if (skinned.bindMode === AttachedBindMode) {
      placeAtBindMatrix(result, skinned.bindMatrix);
    }
  }
  return result;
}

function placeAtBindMatrix(result: InstancedMesh2, bindMatrix: Matrix4): void {
  bindMatrix.decompose(result.position, result.quaternion, result.scale);
  result.matrix.copy(bindMatrix);
  result.matrixWorld.copy(bindMatrix);
}

function assertNoInstancedAttributes(geometry: BufferGeometry): void {
  const attributes = geometry.attributes as Record<string, DrawIndexAttributeFlags & { readonly isInstancedBufferAttribute?: boolean }>;
  const names = Object.keys(attributes);
  const instanced: string[] = [];
  for (let i = 0, l = names.length; i < l; i++) {
    const name = names[i];
    const attribute = attributes[name];
    if (attribute.isInstancedBufferAttribute === true && attribute.isDrawIndexAttribute !== true) {
      instanced.push(name);
    }
  }
  if (instanced.length > 0) {
    throw new Error(`InstancedMesh2 cannot convert instanced attributes (${instanced.join(', ')}): their data would be read by draw slot instead of by instance ID.`);
  }
}

function copyInstances(result: InstancedMesh2, source: InstancedMesh): void {
  const count = source.count;
  if (count === 0) return;
  result.addInstances(count);

  const matrices = source.instanceMatrix.array;
  for (let id = 0; id < count; id++) {
    result.setMatrixAt(id, _matrix.fromArray(matrices, id * 16));
  }

  const colors = source.instanceColor;
  if (colors !== null) {
    const array = colors.array;
    for (let id = 0; id < count; id++) {
      result.setColorAt(id, _color.fromArray(array, id * 3));
    }
  }

  const morphTexture = source.morphTexture;
  if (morphTexture === null) return;
  const length = (morphTexture.image as { width: number }).width - 1;
  if (length === 0) return;
  const influences = new Array<number>(length).fill(0);
  _weights.morphTargetInfluences = influences;
  for (let id = 0; id < count; id++) {
    source.getMorphAt(id, _weights);
    result.setMorphAt(id, _weights);
  }
}
