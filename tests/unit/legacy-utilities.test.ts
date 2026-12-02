import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Euler, InstancedMesh, Matrix4, MeshBasicMaterial, Object3D, Quaternion, Vector3 } from 'three';
import type { BufferGeometry, Material } from 'three';
import { createInstancedMesh2From, InstancedMesh2 } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    const objects = mesh.LODInfo?.objects ?? [mesh];
    for (const object of objects) {
      object._adapter.dispose();
      object._indexBuffer.adapter.dispose();
    }
    mesh._matrixBuffer.adapter.dispose();
    mesh._colorBuffer?.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function add<T extends BufferGeometry | Material>(resource: T): T {
  resources.push(resource);
  return resource;
}

function create(options: InstancedMesh2Params = {}, instances = 0): InstancedMesh2 {
  const mesh = new InstancedMesh2(add(new BoxGeometry()), add(new MeshBasicMaterial()), { capacity: 4, ...options });
  meshes.push(mesh);
  if (instances > 0) mesh.addInstances(instances);
  return mesh;
}

function level(mesh: InstancedMesh2): InstancedMesh2 {
  mesh.addLOD(add(new BoxGeometry(2, 2, 2)), add(new MeshBasicMaterial()), 10);
  const levels = mesh.LODInfo?.render?.levels;
  if (levels === undefined) throw new Error('Missing LOD levels');
  return levels[1].object;
}

function activeCount(mesh: InstancedMesh2): number {
  let count = 0;
  for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAt(id)) count++;
  return count;
}

function expectMatrix(actual: Matrix4, expected: Matrix4): void {
  for (let i = 0; i < 16; i++) expect(actual.elements[i]).toBeCloseTo(expected.elements[i], 5);
}

function composed(target: Object3D): Matrix4 {
  return new Matrix4().compose(target.position, target.quaternion, target.scale);
}

const transforms: Array<[string, Matrix4]> = [
  ['translation and rotation', new Matrix4().compose(new Vector3(5, -7, 120), new Quaternion().setFromEuler(new Euler(0.4, -1.2, 2.1)), new Vector3(1, 1, 1))],
  ['nonuniform scale', new Matrix4().compose(new Vector3(-3, 2, 1), new Quaternion().setFromEuler(new Euler(1, 0.2, -0.7)), new Vector3(0.25, 3, 7))],
  ['negative scale', new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion().setFromEuler(new Euler(-0.3, 0.9, 0.1)), new Vector3(-2, 0.5, 4))],
  ['all negative scale', new Matrix4().compose(new Vector3(0, 0, 0), new Quaternion().setFromEuler(new Euler(0.5, 0.5, 0.5)), new Vector3(-1, -2, -3))],
  ['zero scale', new Matrix4().compose(new Vector3(4, 4, 4), new Quaternion().setFromEuler(new Euler(0.2, 0.3, 0.4)), new Vector3(0, 2, 3))]
];

describe('copyTransformTo', () => {
  it.each(transforms)('decomposes the committed matrix into an equivalent TRS (%s)', (_name, matrix) => {
    const mesh = create({}, 2);
    mesh.setMatrixAt(1, matrix);
    const target = new Object3D();
    mesh.copyTransformTo(1, target);

    const reference = mesh.getMatrixAt(1, new Matrix4());
    expectMatrix(composed(target), reference);
    if (matrix.determinant() !== 0) {
      const position = new Vector3();
      reference.decompose(position, new Quaternion(), new Vector3());
      expect(target.position.toArray()).toEqual(position.toArray());
    }
  });

  it('leaves target matrices and parent untouched and keeps the Euler rotation synchronized', () => {
    const mesh = create({}, 1);
    mesh.setMatrixAt(0, transforms[0][1]);
    const parent = new Object3D();
    parent.position.set(10, 20, 30);
    const target = new Object3D();
    parent.add(target);
    parent.updateMatrixWorld(true);
    const matrix = target.matrix.clone();
    const matrixWorld = target.matrixWorld.clone();

    mesh.copyTransformTo(0, target);

    expect(target.matrix.elements).toEqual(matrix.elements);
    expect(target.matrixWorld.elements).toEqual(matrixWorld.elements);
    expect(target.parent).toBe(parent);
    const expected = new Euler().setFromQuaternion(target.quaternion, target.rotation.order);
    expect(target.rotation.x).toBeCloseTo(expected.x, 12);
    expect(target.rotation.y).toBeCloseTo(expected.y, 12);
    expect(target.rotation.z).toBeCloseTo(expected.z, 12);
    expect(target.rotation.x).not.toBe(0);
  });

  it('reads committed data, not pending entity edits', () => {
    const mesh = create({ createEntityArray: true }, 1);
    const entity = mesh.instances![0];
    entity.position.set(1, 2, 3);
    entity.updateMatrix();
    entity.position.set(9, 9, 9);
    const target = new Object3D();
    mesh.copyTransformTo(0, target);
    expect(target.position.toArray()).toEqual([1, 2, 3]);
  });

  it('works with temporary entities, after growth and on a reused ID', () => {
    const mesh = create({ capacity: 2 }, 2);
    mesh.addInstances(3000, (entity, id) => {
      entity.position.set(id, -id, 0.5);
    });
    expect(mesh.capacity).toBeGreaterThan(2);
    const target = new Object3D();
    mesh.copyTransformTo(2999, target);
    expect(target.position.toArray()).toEqual([2999, -2999, 0.5]);

    mesh.removeInstances(5);
    mesh.addInstances(1, (entity) => {
      entity.scale.set(2, 3, 4);
    });
    mesh.copyTransformTo(5, target);
    expect(target.position.toArray()).toEqual([0, 0, 0]);
    expect(target.scale.x).toBeCloseTo(2, 6);
    expect(target.scale.y).toBeCloseTo(3, 6);
    expect(target.scale.z).toBeCloseTo(4, 6);
  });

  it('reads the owner data on a LOD level', () => {
    const mesh = create({}, 3);
    mesh.setMatrixAt(2, transforms[1][1]);
    const fromLevel = new Object3D();
    const fromOwner = new Object3D();
    level(mesh).copyTransformTo(2, fromLevel);
    mesh.copyTransformTo(2, fromOwner);
    expect(fromLevel.position.toArray()).toEqual(fromOwner.position.toArray());
    expect(fromLevel.quaternion.toArray()).toEqual(fromOwner.quaternion.toArray());
    expect(fromLevel.scale.toArray()).toEqual(fromOwner.scale.toArray());
  });
});

describe('InstancedEntity.remove', () => {
  it('removes its instance as removeInstances', () => {
    const mesh = create({ createEntityArray: true }, 4);
    const survivor = new Matrix4().makeTranslation(1, 2, 3);
    mesh.setMatrixAt(0, survivor);

    mesh.instances![1].remove();
    expect(mesh.getActiveAt(1)).toBe(false);
    expect(mesh._instanceIdEnd).toBe(4);
    expectMatrix(mesh.getMatrixAt(0, new Matrix4()), survivor);

    mesh.instances![3].remove();
    expect(mesh._instanceIdEnd).toBe(3);
    expect(mesh.instancesCount).toBe(2);

    mesh.addInstances(1);
    expect(mesh.getActiveAt(3)).toBe(true);
    expect(mesh.getActiveAt(1)).toBe(false);
  });

  it('is a no-op when repeated and removes the BVH leaf', () => {
    const mesh = create({ createEntityArray: true }, 3);
    mesh.computeBVH();
    const entity = mesh.instances![1];
    entity.remove();
    expect(mesh.bvh?.nodes[1]).toBeUndefined();
    expect(mesh.instancesCount).toBe(2);
    entity.remove();
    expect(mesh.instancesCount).toBe(2);
    expect(mesh._instanceIdEnd).toBe(3);
  });
});

describe('instancesCount', () => {
  it('tracks the active population through the lifecycle', () => {
    const mesh = create({ capacity: 2 });
    const check = (expected: number): void => {
      expect(mesh.instancesCount).toBe(expected);
      expect(mesh.instancesCount).toBe(activeCount(mesh));
    };
    check(0);
    mesh.addInstances(3);
    check(3);
    mesh.setVisibilityAt(1, false);
    check(3);
    mesh.removeInstances(0, 0, 7, 100);
    check(2);
    mesh.addInstances(2);
    check(4);
    mesh.removeInstances(3);
    mesh.resizeCapacity(3);
    check(3);
    mesh.resizeCapacity(2000);
    check(3);
    mesh.clearInstances();
    check(0);
    mesh.addInstances(1);
    check(1);
  });

  it('returns the owner population on a LOD level', () => {
    const mesh = create({}, 3);
    const lod = level(mesh);
    expect(lod.instancesCount).toBe(3);
    mesh.removeInstances(0);
    expect(lod.instancesCount).toBe(2);
  });

  it('counts the instances created by createInstancedMesh2From', () => {
    const source = new InstancedMesh(add(new BoxGeometry()), add(new MeshBasicMaterial()), 5);
    const mesh = createInstancedMesh2From(source);
    meshes.push(mesh);
    expect(mesh.instancesCount).toBe(5);
  });
});
