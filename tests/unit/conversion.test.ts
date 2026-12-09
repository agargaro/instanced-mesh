import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AttachedBindMode, BatchedMesh, Bone, BoxGeometry, Color, DetachedBindMode, Euler, Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh, Line, Matrix4, Mesh, MeshBasicMaterial,
  Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3
} from 'three';
import type { BufferGeometry, Material, Object3D } from 'three';
import { createInstancedMesh2From, InstancedMesh2 } from '../../src/index.js';
import { getRendererContext } from '../../src/install/ActiveInstallation.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { GLDrawIndices } from '../../src/renderers/webgl/GLDrawIndices.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { matrixItemSize, toRows } from '../helpers/affineRows.js';

setupBufferContext();

const resources: Array<BufferGeometry | Material> = [];
afterEach(() => {
  for (const resource of resources) resource.dispose();
  resources.length = 0;
});

function geometry(): BoxGeometry {
  return add(new BoxGeometry());
}

function material(): MeshBasicMaterial {
  return add(new MeshBasicMaterial());
}

function add<T extends BufferGeometry | Material>(resource: T): T {
  resources.push(resource);
  return resource;
}

/** Applies a deterministic Object3D state differing from every default. */
function decorate(object: Mesh): void {
  object.name = 'source';
  object.up.set(0, 0, 1);
  object.position.set(1, -2, 3);
  object.rotation.set(0.3, -0.2, 0.5, 'ZXY');
  object.scale.set(-2, 0.5, 3);
  object.updateMatrix();
  object.updateMatrixWorld(true);
  object.matrixAutoUpdate = false;
  object.layers.set(3);
  object.visible = false;
  object.castShadow = true;
  object.receiveShadow = true;
  object.frustumCulled = false;
  object.renderOrder = 7;
  object.userData = { nested: { value: 1 } };
}

function expectObjectState(result: Object3D, source: Object3D): void {
  expect(result.name).toBe(source.name);
  expect(result.up.toArray()).toEqual(source.up.toArray());
  expect(result.position.toArray()).toEqual(source.position.toArray());
  expect(result.rotation.order).toBe(source.rotation.order);
  expect(result.quaternion.toArray()).toEqual(source.quaternion.toArray());
  expect(result.scale.toArray()).toEqual(source.scale.toArray());
  expect(result.matrix.elements).toEqual(source.matrix.elements);
  expect(result.matrixWorld.elements).toEqual(source.matrixWorld.elements);
  expect(result.matrixAutoUpdate).toBe(source.matrixAutoUpdate);
  expect(result.layers.mask).toBe(source.layers.mask);
  expect(result.visible).toBe(source.visible);
  expect(result.castShadow).toBe(source.castShadow);
  expect(result.receiveShadow).toBe(source.receiveShadow);
  expect(result.frustumCulled).toBe(source.frustumCulled);
  expect(result.renderOrder).toBe(source.renderOrder);
  expect(result.userData).toEqual(source.userData);
  expect(result.userData).not.toBe(source.userData);
  expect(result.parent).toBeNull();
  expect(result.children).toEqual([]);
}

/** TRS matrices with rotation, nonuniform and negative scales. */
function matrixOf(id: number): Matrix4 {
  return new Matrix4().compose(
    new Vector3(id * 1.5 - 2, id * 0.25, -id),
    new Quaternion().setFromEuler(new Euler(id * 0.3, -id * 0.7, 0.2 + id)),
    new Vector3(id % 2 === 0 ? -1.5 : 2, 0.5 + id, id === 3 ? -0.25 : 1)
  );
}

function instancedSource(count: number, capacity = count): InstancedMesh {
  const source = new InstancedMesh(geometry(), material(), capacity);
  for (let id = 0; id < capacity; id++) source.setMatrixAt(id, matrixOf(id));
  source.count = count;
  return source;
}

function skinnedGeometry(): BoxGeometry {
  const result = geometry();
  const count = result.getAttribute('position').count;
  const indices = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    indices[i * 4] = result.getAttribute('position').getY(i) > 0 ? 1 : 0;
    weights[i * 4] = 1;
  }
  result.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  result.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return result;
}

function expectMatrixClose(actual: Matrix4, expected: Matrix4): void {
  for (let i = 0; i < 16; i++) expect(actual.elements[i]).toBeCloseTo(expected.elements[i], 6);
}

function skinnedSource(): { source: SkinnedMesh; skeleton: Skeleton } {
  const bones = [new Bone(), new Bone()];
  bones[1].position.y = 1;
  bones[0].add(bones[1]);
  bones[0].updateMatrixWorld(true);
  const skeleton = new Skeleton(bones);
  const source = new SkinnedMesh(skinnedGeometry(), material());
  source.add(bones[0]);
  source.bind(skeleton, new Matrix4().makeTranslation(0.5, 0, 0));
  return { source, skeleton };
}

describe('createInstancedMesh2From', () => {
  it('converts a Mesh into an empty template sharing geometry and material, with the Object3D state of Mesh.copy', () => {
    const source = new Mesh(geometry(), [material(), material()]);
    decorate(source);
    source.morphTargetInfluences = [0.25, 0.5];
    source.morphTargetDictionary = { a: 0, b: 1 };
    const options = { capacity: 5, maxCapacity: 9, allowsEuler: true, useDistanceForLOD: false };
    const optionsCopy = { ...options };
    const sourceMatrix = source.matrix.clone();

    const result = createInstancedMesh2From(source, options);

    expect(result).toBeInstanceOf(InstancedMesh2);
    expect(result.geometry).toBe(source.geometry);
    expect(result.material).toEqual(source.material);
    expect(result.material).not.toBe(source.material);
    expectObjectState(result, source);
    expect(result.morphTargetInfluences).toEqual([0.25, 0.5]);
    expect(result.morphTargetInfluences).not.toBe(source.morphTargetInfluences);
    expect(result.morphTargetDictionary).toEqual({ a: 0, b: 1 });
    expect(result.morphTargetDictionary).not.toBe(source.morphTargetDictionary);
    expect(result._activeInstanceCount).toBe(0);
    expect(result.capacity).toBe(5);
    expect(result.maxCapacity).toBe(9);
    expect(result.allowsEuler).toBe(true);
    expect(result.useDistanceForLOD).toBe(false);
    expect(result._colorBuffer).toBeNull();
    expect(result._morphBuffer).toBeNull();
    expect(options).toEqual(optionsCopy);
    expect(source.matrix.equals(sourceMatrix)).toBe(true);
  });

  it('converts InstancedMesh matrices exactly, keeps transformed state and copies count IDs only', () => {
    const source = instancedSource(4, 6);
    decorate(source);
    const result = createInstancedMesh2From(source, { capacity: 2, createEntityArray: true });

    expectObjectState(result, source);
    expect(result.geometry).toBe(source.geometry);
    expect(result.material).toBe(source.material);
    expect(result.capacity).toBe(4);
    expect(result._activeInstanceCount).toBe(4);
    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    for (let id = 0; id < 4; id++) {
      expect(result.getActiveAndVisibilityAt(id)).toBe(true);
      const rows = toRows(new Matrix4().fromArray(source.instanceMatrix.array, id * 16));
      expect(Array.from(result._matrixBuffer.array.subarray(id * matrixItemSize, (id + 1) * matrixItemSize))).toEqual(rows);
      source.getMatrixAt(id, matrix).decompose(position, quaternion, scale);
      const entity = result.instances![id];
      expect(entity.position.toArray()).toEqual(position.toArray());
      expect(entity.quaternion.toArray()).toEqual(quaternion.toArray());
      expect(entity.scale.toArray()).toEqual(scale.toArray());
    }
    expect(result.instances).toHaveLength(4);
    expect(result.boundingSphere).toBeNull();
    expect(result.boundingBox).toBeNull();
  });

  it('keeps a larger requested capacity and converts an empty InstancedMesh', () => {
    const large = createInstancedMesh2From(instancedSource(3), { capacity: 10 });
    expect(large.capacity).toBe(10);
    expect(large._activeInstanceCount).toBe(3);
    const empty = createInstancedMesh2From(instancedSource(0, 2));
    expect(empty._activeInstanceCount).toBe(0);
    expect(empty._instanceIdEnd).toBe(0);
  });

  it('copies instance colors as stored with opacity 1 and creates no color buffer without them', () => {
    const source = instancedSource(3);
    source.setColorAt(0, new Color(0.25, 0.5, 0.75));
    source.setColorAt(1, new Color(1, 0, 0.125));
    const result = createInstancedMesh2From(source);
    const color = new Color();
    for (let id = 0; id < 3; id++) {
      expect(result.getColorAt(id, color).toArray()).toEqual(Array.from(source.instanceColor!.array.subarray(id * 3, id * 3 + 3)));
      expect(result.getOpacityAt(id)).toBe(1);
    }
    expect(createInstancedMesh2From(instancedSource(2))._colorBuffer).toBeNull();
  });

  it('copies per-instance morph weights with InstancedMesh.getMorphAt and keeps mesh influences', () => {
    const source = instancedSource(3);
    source.morphTargetInfluences = [0.1, 0.2, 0.3];
    const weights = [[0.5, 0, 0.25], [1, 0.75, 0], [0, 0.125, 0.5]];
    const writer = new Mesh();
    for (let id = 0; id < 3; id++) {
      writer.morphTargetInfluences = weights[id].slice();
      source.setMorphAt(id, writer);
    }
    const result = createInstancedMesh2From(source);
    const reader = new Mesh();
    reader.morphTargetInfluences = [0, 0, 0];
    for (let id = 0; id < 3; id++) {
      source.getMorphAt(id, reader);
      expect(result.getMorphAt(id).morphTargetInfluences).toEqual(reader.morphTargetInfluences);
    }
    expect(result.morphTargetInfluences).toEqual([0.1, 0.2, 0.3]);
    expect(createInstancedMesh2From(instancedSource(1))._morphBuffer).toBeNull();
    source.morphTexture?.dispose();
  });

  it('keeps the geometry morph influences when the source InstancedMesh has none', () => {
    const source = instancedSource(2);
    const targets = source.geometry.getAttribute('position').count * 3;
    source.geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(targets), 3), new Float32BufferAttribute(new Float32Array(targets), 3)];
    source.morphTargetInfluences = undefined;
    source.morphTargetDictionary = undefined;
    const result = createInstancedMesh2From(source);
    expect(result.morphTargetInfluences).toEqual([0, 0]);
    expect(result.morphTargetDictionary).toEqual({ 0: 0, 1: 1 });
    expect(source.morphTargetInfluences).toBeUndefined();
  });

  it('creates no weight buffer from a morph texture without influences', () => {
    const source = instancedSource(2);
    const empty = new Mesh();
    empty.morphTargetInfluences = [];
    source.setMorphAt(0, empty);
    expect(source.morphTexture).not.toBeNull();
    const result = createInstancedMesh2From(source);
    expect(result._morphBuffer).toBeNull();
    expect(result._activeInstanceCount).toBe(2);
    source.morphTexture?.dispose();
  });

  it.each(['attached', 'detached'] as const)('converts a %s SkinnedMesh into an empty template sharing its skeleton, with its bind matrix', (mode) => {
    const { source, skeleton } = skinnedSource();
    const bindMatrix = new Matrix4().compose(new Vector3(0.5, 0, 0), new Quaternion().setFromEuler(new Euler(0, 0, 0.4)), new Vector3(1, 2, 1));
    source.bind(skeleton, bindMatrix);
    source.bindMode = mode === 'attached' ? AttachedBindMode : DetachedBindMode;
    source.position.set(1, 2, 3);
    source.rotation.set(0.1, 0.2, 0.3);
    source.scale.set(2, 2, 2);
    source.updateMatrixWorld(true);
    const skinIndex = source.geometry.getAttribute('skinIndex');
    const result = createInstancedMesh2From(source);

    expect(result.skeleton).toBe(skeleton);
    expect('bindMode' in result).toBe(false);
    expect(result.bindMatrix.elements).toEqual(source.bindMatrix.elements);
    expect(result.bindMatrix).not.toBe(source.bindMatrix);
    expect(result.bindMatrixInverse.elements).toEqual(new Matrix4().copy(source.bindMatrix).invert().elements);
    expect(result.geometry.getAttribute('skinIndex')).toBe(skinIndex);
    expect(result._activeInstanceCount).toBe(0);
    expect(result.children).toEqual([]);
    for (const bone of skeleton.bones) {
      expect(bone.matrixAutoUpdate).toBe(false);
      expect(bone.matrixWorldAutoUpdate).toBe(false);
    }

    const placement = mode === 'attached' ? bindMatrix : source.matrix;
    const composed = new Matrix4().compose(result.position, result.quaternion, result.scale);
    for (const matrix of [composed, result.matrix, result.matrixWorld]) expectMatrixClose(matrix, placement);
    result.updateMatrixWorld();
    expectMatrixClose(result.matrixWorld, placement);
    expect(result.bindMatrixInverse.elements).toEqual(new Matrix4().copy(bindMatrix).invert().elements);

    source.bindMatrix.identity();
    expect(result.bindMatrix.elements).toEqual(bindMatrix.elements);
    skeleton.dispose();
  });

  it('accepts the library draw-index attribute of a geometry already drawn by an InstancedMesh2', () => {
    const shared = geometry();
    const drawn = new InstancedMesh2(shared, material());
    expect(shared.getAttribute('ezim2Id')).toBe((drawn._indexBuffer.adapter as GLDrawIndices).attribute);
    expect(Object.keys(shared.attributes)).not.toContain('ezim2Id');
    const result = createInstancedMesh2From(new Mesh(shared, drawn.material));
    expect(result.geometry).toBe(shared);
  });

  it('rejects a user instanced attribute that has the draw-index attribute name', () => {
    const source = instancedSource(2);
    source.geometry.setAttribute('ezim2Id', new InstancedBufferAttribute(new Float32Array(2), 1));
    expect(() => createInstancedMesh2From(source)).toThrow(/ezim2Id/);
  });

  it('rejects unsupported sources and instanced attributes before creating a mesh', () => {
    const converted = new InstancedMesh2(geometry(), material());
    const construct = vi.spyOn(getRendererContext(), 'createMeshAdapter');
    expect(() => createInstancedMesh2From(converted)).toThrow(TypeError);
    const batched = new BatchedMesh(1, 8, 8, material());
    expect(() => createInstancedMesh2From(batched)).toThrow(TypeError);
    batched.dispose();
    expect(() => createInstancedMesh2From(new Line(geometry(), material()) as unknown as Mesh)).toThrow(TypeError);

    const attributed = instancedSource(2);
    attributed.geometry.setAttribute('windPhase', new InstancedBufferAttribute(new Float32Array(2), 1));
    attributed.geometry.setAttribute('tint', new InstancedBufferAttribute(new Float32Array(6), 3));
    expect(() => createInstancedMesh2From(attributed)).toThrow(/windPhase.*tint|tint.*windPhase/);

    expect(() => createInstancedMesh2From(instancedSource(4), { maxCapacity: 3 })).toThrow(RangeError);
    expect(construct).not.toHaveBeenCalled();
  });

  it('fails like the constructor before renderer preparation', () => {
    uninstallInstancedRenderer();
    const source = new Mesh(geometry(), material());
    let constructorError: unknown = null;
    try {
      new InstancedMesh2(source.geometry, source.material);
    } catch (error) {
      constructorError = error;
    }
    expect(constructorError).toBeInstanceOf(Error);
    expect(() => createInstancedMesh2From(source)).toThrow((constructorError as Error).message);
  });
});
