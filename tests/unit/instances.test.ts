import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Color, Euler, Matrix4, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import '../../src/features/Instances.js';
import '../../src/features/Accessor.js';
import '../../src/features/ComputeBounding.js';
import { listedIds } from '../helpers/changeList.js';
import { matrixItemSize } from '../helpers/affineRows.js';

const meshes: InstancedMesh2[] = [];
beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh._colorBuffer?.adapter.dispose();
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  meshes.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function create(options: ConstructorParameters<typeof InstancedMesh2>[2] = {}): InstancedMesh2 {
  const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), options);
  meshes.push(mesh);
  return mesh;
}

function ids(mesh: InstancedMesh2): number[] {
  const result: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAt(id)) result.push(id);
  return result;
}

function expectMatrix(actual: Matrix4, expected: Matrix4): void {
  for (let i = 0; i < 16; i++) expect(actual.elements[i]).toBeCloseTo(expected.elements[i], 5);
}

describe('instance lifecycle', () => {
  it('prepares persistent entities through range growth before initializing appended IDs', () => {
    const mesh = create({ capacity: 4, createEntityArray: true });
    const growth = vi.spyOn(mesh, 'ensureInstanceIdEnd');
    const ensureEntities = vi.spyOn(mesh, 'ensureEntities');
    const ensureCapacity = vi.spyOn(mesh, 'ensureCapacity');
    const initialized: number[] = [];
    vi.spyOn(mesh, 'initializeInstance').mockImplementation((id) => {
      expect(mesh.instances![id].id).toBe(id);
      expect(mesh.instances![id].mesh).toBe(mesh);
      initialized.push(id);
    });
    mesh.addInstances(3);
    expect(initialized).toEqual([0, 1, 2]);
    expect(mesh.instances).toHaveLength(3);
    expect(mesh._instanceIdEnd).toBe(3);
    expect(growth).toHaveBeenCalledExactlyOnceWith(3);
    expect(ensureEntities).toHaveBeenCalledTimes(1);
    expect(ensureCapacity).toHaveBeenCalledTimes(1);
  });

  it('prepares persistent entities when free IDs restore a trimmed range', () => {
    const mesh = create({ capacity: 10, createEntityArray: true });
    mesh.ensureInstanceIdEnd(8);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(8, 9);
    const growth = vi.spyOn(mesh, 'ensureInstanceIdEnd');
    const initialized: number[] = [];
    vi.spyOn(mesh, 'initializeInstance').mockImplementation((id) => {
      expect(mesh.instances![id].id).toBe(id);
      initialized.push(id);
    });
    mesh.addInstances(3);
    expect(initialized).toEqual([9, 8, 10]);
    expect(mesh.instances).toHaveLength(11);
    expect(mesh._instanceIdEnd).toBe(11);
    expect(growth).toHaveBeenCalledExactlyOnceWith(11);
  });

  it('reserves only the consumed free IDs and truncates the list after batched reuse', () => {
    const mesh = create({ capacity: 16, createEntityArray: true });
    mesh.ensureInstanceIdEnd(4);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(15, 7, 5);
    const growth = vi.spyOn(mesh, 'ensureInstanceIdEnd');
    const initialized: number[] = [];
    vi.spyOn(mesh, 'initializeInstance').mockImplementation((id) => {
      expect(mesh.instances![id].id).toBe(id);
      initialized.push(id);
    });
    mesh.addInstances(2);
    expect(initialized).toEqual([5, 7]);
    expect(free).toEqual([15]);
    expect(mesh._instanceIdEnd).toBe(8);
    expect(growth).toHaveBeenCalledExactlyOnceWith(8);
  });

  it.each([false, true])('propagates initialization errors without intercepting them (reuse=%s)', (reuse) => {
    const mesh = create({ capacity: 12, createEntityArray: true });
    mesh.ensureInstanceIdEnd(4);
    const state = mesh as unknown as { _freeIds: number[]; _availabilityArray: boolean[] };
    state._availabilityArray[7] = true;
    if (reuse) state._freeIds.push(5, 8);
    const growth = vi.spyOn(mesh, 'ensureInstanceIdEnd');
    vi.spyOn(mesh, 'initializeInstance').mockImplementation((id) => {
      expect(mesh.instances![id].id).toBe(id);
      state._availabilityArray[id * 2 + 1] = true;
      throw new Error('batch callback');
    });
    expect(() => mesh.addInstances(3)).toThrow('batch callback');
    expect(growth).toHaveBeenCalledExactlyOnceWith(reuse ? 10 : 7);
  });

  it('rejects a batched reservation before initializing or consuming any free IDs', () => {
    const mesh = create({ capacity: 10, maxCapacity: 10, createEntityArray: true });
    mesh.ensureInstanceIdEnd(8);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(8, 9);
    const initialize = vi.spyOn(mesh, 'initializeInstance');
    expect(() => mesh.addInstances(3)).toThrow(RangeError);
    expect(initialize).not.toHaveBeenCalled();
    expect(free).toEqual([8, 9]);
    expect(mesh._instanceIdEnd).toBe(8);
    expect(mesh.instances).toHaveLength(8);
  });

  it.each([{ freeTail: [8, 9] }, { freeTail: [9, 8] }])('restores the used range when reusing valid free tail IDs (%j)', ({ freeTail }) => {
    const mesh = create({ capacity: 10 }).addInstances(8);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(...freeTail);
    const added: number[] = [];
    mesh.addInstances(2, (_entity, id) => added.push(id));
    expect(added).toEqual(freeTail.slice().reverse());
    expect(mesh._instanceIdEnd).toBe(10);
    expect(ids(mesh)).toEqual(Array.from({ length: 10 }, (_, id) => id));
    expect(free).toEqual([]);
  });

  it('reserves appended slots after restoring free tail IDs before invoking callbacks', () => {
    const mesh = create({ capacity: 10, maxCapacity: 11 }).addInstances(8);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(8, 9);
    const added: number[] = [];
    mesh.addInstances(3, (entity, id) => {
      expect(mesh.capacity).toBe(11);
      expect(mesh._instanceIdEnd).toBeGreaterThan(id);
      entity.position.x = id + 1;
      added.push(id);
    });
    expect(added).toEqual([9, 8, 10]);
    expect(mesh._instanceIdEnd).toBe(11);
    expect(ids(mesh)).toEqual(Array.from({ length: 11 }, (_, id) => id));
    expect(mesh.getMatrixAt(10, new Matrix4()).elements[12]).toBe(11);
  });

  it('rejects tail reuse plus append beyond maxCapacity before consuming free IDs', () => {
    const mesh = create({ capacity: 10, maxCapacity: 10 }).addInstances(8);
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(8, 9);
    const callback = vi.fn();
    expect(() => mesh.addInstances(3, callback)).toThrow(RangeError);
    expect(callback).not.toHaveBeenCalled();
    expect(free).toEqual([8, 9]);
    expect(mesh._instanceIdEnd).toBe(8);
    expect(mesh._activeInstanceCount).toBe(8);
  });

  it('preserves exactly the valid free IDs for every validity mask up to twelve entries', () => {
    const mesh = create({ capacity: 64 });
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    for (let length = 0; length <= 12; length++) {
      for (let mask = 0; mask < 2 ** length; mask++) {
        free.length = 0;
        for (let id = 0; id < length; id++) free.push((mask & (1 << id)) !== 0 ? id + 32 : id);
        const expected = free.filter((id) => id < 32).sort();
        mesh.removeFreeIdsOutsideCapacity(32);
        expect(free.slice().sort()).toEqual(expected);
        expect((mesh as unknown as { _freeIds: number[] })._freeIds).toBe(free);
      }
    }
    free.push(0, 31, 63);
    mesh.removeFreeIdsOutsideCapacity(0);
    expect(free).toEqual([]);
  });

  it('keeps valid free IDs following the first invalid entry', () => {
    const mesh = create({ capacity: 12 });
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(1, 10, 2, 3);
    mesh.resizeCapacity(4);
    expect(free.slice().sort()).toEqual([1, 2, 3]);
  });

  it('fills a single invalid head from the tail with only one ID write', () => {
    const mesh = create({ capacity: 101 });
    const state = mesh as unknown as { _freeIds: number[] };
    const backing = [100, ...Array.from({ length: 99 }, (_, id) => id)];
    const writes: string[] = [];
    state._freeIds = new Proxy(backing, {
      set(target, key, value: unknown) {
        if (key !== 'length') writes.push(String(key));
        return Reflect.set(target, key, value);
      }
    });
    mesh.resizeCapacity(100);
    expect(writes).toEqual(['0']);
    expect(backing).toEqual([98, ...Array.from({ length: 98 }, (_, id) => id)]);
  });

  it('removes ten scattered invalid free IDs in every rotation while preserving survivors', () => {
    const input = [3, 19, 0, 27, 14, 8, 10, 1, 25, 6, 18, 23, 2, 11, 7, 29, 4, 16, 9, 5];
    for (let offset = 0; offset < input.length; offset++) {
      const mesh = create({ capacity: 32 });
      const state = mesh as unknown as { _freeIds: number[] };
      const free = state._freeIds;
      const rotated = input.slice(offset).concat(input.slice(0, offset));
      free.push(...rotated);
      const expected = rotated.filter((id) => id < 10);
      expect(expected).toHaveLength(10);
      mesh.resizeCapacity(10);
      expect(state._freeIds).toBe(free);
      expect(free.slice().sort()).toEqual(expected.slice().sort());
      expect(new Set(free).size).toBe(expected.length);
    }
  });

  it.each([
    { free: [], capacity: 4, expected: [] },
    { free: [3, 0, 2], capacity: 4, expected: [3, 0, 2] },
    { free: [4, 8, 6], capacity: 4, expected: [] },
    { free: [8, 2, 7, 0, 4, 3], capacity: 4, expected: [2, 0, 3] },
    { free: [2, 0, 3, 8, 4], capacity: 4, expected: [2, 0, 3] },
    { free: [8, 4, 2, 0, 3], capacity: 4, expected: [2, 0, 3] },
    { free: [0, 2, 8], capacity: 0, expected: [] }
  ])('compacts free IDs on shrink without replacing the array or losing valid IDs (%#)', ({ free, capacity, expected }) => {
    const mesh = create({ capacity: 10 });
    const state = mesh as unknown as { _freeIds: number[] };
    const original = state._freeIds;
    original.push(...free);
    expect(mesh.resizeCapacity(capacity)).toBe(mesh);
    expect(state._freeIds).toBe(original);
    expect(original.slice().sort()).toEqual(expected.slice().sort());
    mesh.resizeCapacity(10);
    expect(original.slice().sort()).toEqual(expected.slice().sort());
    expect(new Set(original).size).toBe(expected.length);
  });

  it('keeps free IDs when shrinking fails before cleanup', () => {
    const mesh = create({ capacity: 10 });
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(2, 8, 0, 4);
    vi.spyOn(mesh._indexBuffer, 'decreaseCapacity').mockImplementationOnce(() => {
      throw new Error('allocation');
    });
    expect(() => mesh.resizeCapacity(4)).toThrow('allocation');
    expect(free).toEqual([2, 8, 0, 4]);
    mesh.resizeCapacity(4);
    expect(free).toEqual([2, 0]);
  });

  it('filters free IDs on logical shrink even when matrix padding retains the allocation', () => {
    const mesh = create({ capacity: 12 });
    const free = (mesh as unknown as { _freeIds: number[] })._freeIds;
    free.push(11, 1);
    const array = mesh._matrixBuffer.array;
    mesh.resizeCapacity(11);
    expect(mesh._matrixBuffer.array).toBe(array);
    expect(free).toEqual([1]);
  });

  it('updates sparse temporary entities directly from the current matrix buffer after growth', () => {
    const mesh = create().addInstances(4);
    mesh.removeInstances(0, 2);
    const expected = new Matrix4().compose(new Vector3(5, -2, 7), new Quaternion().setFromEuler(new Euler(0.2, 0.4, -0.6)), new Vector3(-2, 0, 3));
    mesh.setMatrixAt(3, expected);
    const getter = vi.spyOn(mesh, 'getMatrixAt').mockImplementation(() => {
      throw new Error('Unexpected matrix copy');
    });
    mesh.updateInstances(() => {});
    mesh.resizeCapacity(2000);
    const visited: number[] = [];
    mesh.updateInstances((entity, id) => {
      visited.push(id);
      if (id === 3) expectMatrix(new Matrix4().compose(entity.position, entity.quaternion, entity.scale), expected);
    });
    expect(visited).toEqual([1, 3]);
    expect(mesh.instances).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });

  it('preserves bounds on matrix writes until explicitly recomputed', () => {
    const mesh = create({ createEntityArray: true }).addInstances(1);
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    const box = mesh.boundingBox!;
    const sphere = mesh.boundingSphere!;
    const initialBox = box.clone();
    const initialSphere = sphere.clone();
    const entity = mesh.instances![0];
    const version = mesh._matrixBuffer.version;
    entity.initializeMatrix();
    entity.position.x = 5;
    entity.updateMatrix();
    entity.position.x = 10;
    entity.updateMatrixPosition();
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(20, 0, 0));
    expect(mesh.boundingBox).toBe(box);
    expect(mesh.boundingSphere).toBe(sphere);
    expect(box.equals(initialBox)).toBe(true);
    expect(sphere.equals(initialSphere)).toBe(true);
    expect(mesh._matrixBuffer.version).toBe(version + 4);
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    expect(box.min.x).toBeCloseTo(initialBox.min.x + 20);
    expect(sphere.center.x).toBeCloseTo(initialSphere.center.x + 20);
  });

  it('commits transforms on persistent entities prepared before creation callbacks', () => {
    const mesh = create({ createEntityArray: true });
    mesh.addInstances(1, (instance) => {
      expect(mesh.instances![0]).toBe(instance);
      instance.position.x = 7;
    });
    expect(mesh.instances![0].position.x).toBe(7);
    expectMatrix(mesh.getMatrixAt(0, new Matrix4()), new Matrix4().makeTranslation(7, 0, 0));
  });

  it('preserves the occupied ID set through deterministic lifecycle operations', () => {
    const mesh = create({ maxCapacity: 64 });
    const occupied = new Set<number>();
    let seed = 42;
    let instanceIdEnd = 0;
    for (let step = 0; step < 1000; step++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const id = (seed >>> 8) % 64;
      if (step % 97 === 0) {
        mesh.clearInstances();
        occupied.clear();
        instanceIdEnd = 0;
      } else if (seed % 3 === 0) {
        mesh.removeInstances(id);
        occupied.delete(id);
        instanceIdEnd = occupied.size === 0 ? 0 : Math.max(...occupied) + 1;
      } else if (occupied.size < 64) {
        mesh.addInstances(1, (_instance, added) => {
          expect(occupied.has(added)).toBe(false);
          occupied.add(added);
          instanceIdEnd = Math.max(instanceIdEnd, added + 1);
        });
      }
      expect(ids(mesh)).toEqual([...occupied].sort((a, b) => a - b));
      expect(mesh._activeInstanceCount).toBe(occupied.size);
      expect(mesh._instanceIdEnd).toBe(instanceIdEnd);
    }
  });

  it.each([false, true])('adds identity instances and keeps logical capacity separate (entities=%s)', (createEntityArray) => {
    const mesh = create({ maxCapacity: 17, createEntityArray });
    expect(mesh.capacity).toBe(0);
    expect(mesh.addInstances(17)).toBe(mesh);
    expect(mesh.capacity).toBe(17);
    expect(mesh._matrixBuffer.array.length / matrixItemSize).toBe(27);
    expect(mesh._indexBuffer.array.length).toBe(17);
    expect(mesh._activeInstanceCount).toBe(17);
    expect(mesh._instanceIdEnd).toBe(17);
    expect(mesh.count).toBe(0);
    expect(mesh.instances === null).toBe(!createEntityArray);
    for (const id of ids(mesh)) {
      expectMatrix(mesh.getMatrixAt(id, new Matrix4()), new Matrix4());
      expect(mesh.getActiveAndVisibilityAt(id)).toBe(true);
    }
    expect(() => mesh.addInstances(1)).toThrow('maxCapacity');
    expect(ids(mesh)).toHaveLength(17);
  });

  it('reuses holes and removed tail IDs without duplicating or moving survivors', () => {
    const mesh = create({ maxCapacity: 10 });
    mesh.addInstances(6, (entity, id) => entity.position.set(id, id * 2, 0));
    mesh.removeInstances(1, 4, 5, 5, -1, 999, NaN);
    expect(ids(mesh)).toEqual([0, 2, 3]);
    expect(mesh._instanceIdEnd).toBe(4);
    const added: number[] = [];
    mesh.addInstances(4, (_entity, id) => added.push(id));
    expect(added).toEqual([5, 4, 1, 6]);
    expect(ids(mesh)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(mesh._activeInstanceCount).toBe(7);
    expect(mesh.getMatrixAt(3, new Matrix4()).elements[12]).toBe(3);
    expectMatrix(mesh.getMatrixAt(1, new Matrix4()), new Matrix4());
  });

  it('preserves buffer identity within a physical bucket and clears reused data', () => {
    const mesh = create({ capacity: 17, maxCapacity: 36 });
    mesh.addInstances(17, (entity) => entity.position.set(9, 8, 7));
    mesh.setColorAt(16, 'red');
    const array = mesh._matrixBuffer.array;
    mesh.resizeCapacity(20);
    expect(mesh._matrixBuffer.array).toBe(array);
    mesh.clearInstances().addInstances(20);
    expect(mesh._matrixBuffer.array).toBe(array);
    expectMatrix(mesh.getMatrixAt(16, new Matrix4()), new Matrix4());
    expect(mesh.getColorAt(16, new Color())).toEqual(new Color(1, 1, 1));
    expect(mesh._colorBuffer!.array[16 * 4 + 3]).toBe(1);
  });

  it('keeps hidden IDs occupied and reuses them only after removal', () => {
    const mesh = create({ maxCapacity: 3, createEntityArray: true }).addInstances(3);
    mesh.setVisibilityAt(1, false);
    expect(mesh._activeInstanceCount).toBe(3);
    expect(mesh.instances![1].active).toBe(true);
    expect(() => mesh.addInstances(1)).toThrow();
    const visited: number[] = [];
    mesh.updateInstancesPosition((_entity, id) => visited.push(id));
    expect(visited).toEqual([0, 1, 2]);
    mesh.setVisibilityAt(1, true);
    expect(mesh._activeInstanceCount).toBe(3);
    mesh.setVisibilityAt(1, false);
    mesh.removeInstances(1, 1);
    expect(mesh._activeInstanceCount).toBe(2);
    expect(mesh.getActiveAt(1)).toBe(false);
    mesh.addInstances(1);
    expect(ids(mesh)).toEqual([0, 1, 2]);
    expect(mesh.getVisibilityAt(1)).toBe(true);
  });

  it('preserves a hidden tail and includes it in bounds', () => {
    const mesh = create().addInstances(3, (entity, id) => {
      entity.position.x = id * 10;
    });
    mesh.setVisibilityAt(2, false);
    mesh.removeInstances(1);
    expect(mesh._instanceIdEnd).toBe(3);
    mesh.computeBoundingBox();
    expect(mesh.boundingBox!.max.x).toBeGreaterThanOrEqual(20);
    const reused: number[] = [];
    mesh.addInstances(1, (_entity, id) => {
      reused.push(id);
    });
    expect(reused).toEqual([1]);
    expect(mesh.getVisibilityAt(2)).toBe(false);
  });

  it.each([false, true])('preserves TRS in updates and supports Euler mode (entities=%s)', (createEntityArray) => {
    const mesh = create({ createEntityArray, allowsEuler: true, capacity: 12288 });
    mesh.matricesBuffer.partialUpdate = true;
    mesh.addInstances(3, (entity, id) => {
      entity.position.set(id, 2, 3);
      entity.rotation!.set(0.3, -0.4, 0.2);
      entity.scale.set(-2, 3, 0.5);
    });
    const original = mesh.getMatrixAt(1, new Matrix4()).clone();
    mesh.updateInstances((entity) => {
      entity.position.x += 5;
    });
    original.elements[12] += 5;
    expectMatrix(mesh.getMatrixAt(1, new Matrix4()), original);
    mesh.updateInstancesPosition((entity) => {
      entity.position.y += 7;
      entity.scale.set(99, 99, 99);
    });
    original.elements[13] += 7;
    expectMatrix(mesh.getMatrixAt(1, new Matrix4()), original);
    expect(listedIds(mesh._matrixBuffer)).toContain(1);
  });

  it.each([[0, 2, 3], [2, 0, 3], [2, 3, 0], [0, 0, -3], [0, -2, 0], [-2, 0, 0], [0, 0, 0]])('preserves zero-scale TRS %j', (sx, sy, sz) => {
    const mesh = create();
    const expected = new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion().setFromEuler(new Euler(0.3, -0.7, 0.8)), new Vector3(sx, sy, sz));
    mesh.addInstances(1);
    mesh.setMatrixAt(0, expected);
    mesh.updateInstances((entity) => {
      entity.position.x++;
    });
    expected.elements[12]++;
    expectMatrix(mesh.getMatrixAt(0, new Matrix4()), expected);
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('loads current TRS for local translations in position updates (entities=%s, Euler=%s)', (createEntityArray, allowsEuler) => {
    const mesh = create({ createEntityArray, allowsEuler });
    const rotations = [Math.PI / 2, -Math.PI / 2, 0, Math.PI];
    const originals: Matrix4[] = [];
    mesh.addInstances(4, (entity, id) => {
      entity.position.set(id, 2, 3);
      entity.quaternion.setFromEuler(new Euler(0, 0, rotations[id]));
      entity.scale.set(id === 2 ? 0 : -2, 3, 0.5);
    });
    mesh.removeInstances(1);
    mesh.setVisibilityAt(3, false);
    for (let id = 0; id < 4; id++) originals.push(mesh.getMatrixAt(id, new Matrix4()).clone());
    const visited: number[] = [];
    const version = mesh._matrixBuffer.version;
    mesh.updateInstancesPosition((entity, id) => {
      visited.push(id);
      const position = new Vector3();
      const quaternion = new Quaternion();
      const scale = new Vector3();
      if (id === 2) {
        expect(entity.scale.x).toBe(0);
      } else {
        originals[id].decompose(position, quaternion, scale);
        expect(Math.abs(entity.quaternion.dot(quaternion))).toBeCloseTo(1, 5);
        expect(entity.scale.distanceTo(scale)).toBeLessThan(1e-5);
      }
      entity.translateX(1);
      entity.scale.set(99, 99, 99);
      entity.quaternion.identity();
    });
    expect(visited).toEqual([0, 2, 3]);
    expect(mesh._matrixBuffer.version - version).toBe(3);
    for (const id of [0, 3]) {
      const expected = originals[id].clone();
      const direction = new Vector3(1, 0, 0).applyQuaternion(new Quaternion().setFromEuler(new Euler(0, 0, rotations[id])));
      expected.elements[12] += direction.x;
      expected.elements[13] += direction.y;
      expected.elements[14] += direction.z;
      expectMatrix(mesh.getMatrixAt(id, new Matrix4()), expected);
    }
    expectMatrix(mesh.getMatrixAt(1, new Matrix4()), originals[1]);
    expectMatrix(mesh.getMatrixAt(2, new Matrix4()), originals[2].clone().setPosition(3, 2, 3));
  });

  it('preserves existing persistent entities and transforms when preparing appended IDs', () => {
    const mesh = create({ allowsEuler: true, createEntityArray: true });
    mesh.addInstances(4, (entity, id) => entity.position.set(id + 1, 0, 0));
    const first = mesh.instances![0];
    mesh.addInstances(1, (entity) => {
      entity.position.x = 5;
    });
    expect(mesh.instances![0]).toBe(first);
    expect(first.position.x).toBe(1);
    expectMatrix(mesh.getMatrixAt(0, new Matrix4()), new Matrix4().makeTranslation(1, 0, 0));
    expect(mesh.instances![4].position.x).toBe(5);
    expectMatrix(mesh.getMatrixAt(4, new Matrix4()), new Matrix4().makeTranslation(5, 0, 0));
  });

  it('resets persistent entities for reused IDs', () => {
    const mesh = create({ createEntityArray: true }).addInstances(2);
    const stale = mesh.instances![0];
    stale.userData = { old: true };
    mesh.removeInstances(0).addInstances(1);
    expect(mesh.instances![0]).toBe(stale);
    expect(mesh.instances![0].userData).toBeNull();
    stale.userData = { old: true };
    mesh.clearInstances().addInstances(2);
    expect(mesh.instances![0]).toBe(stale);
    expect(mesh.instances![0].userData).toBeNull();
  });

  it('keeps persistent entities beyond a trimmed used range when the range grows again', () => {
    const mesh = create({ createEntityArray: true }).addInstances(10);
    const kept = mesh.instances!.slice();
    mesh.removeInstances(4, 5, 6, 7, 8, 9);
    expect(mesh._instanceIdEnd).toBe(4);
    mesh.addInstances(8);
    for (let id = 0; id < 10; id++) expect(mesh.instances![id]).toBe(kept[id]);
    expect(mesh.instances![11].id).toBe(11);
  });

  it('reuses one temporary entity across sequential additions and updates', () => {
    const mesh = create();
    const temporary = mesh._tempInstance;
    mesh.addInstances(2, (entity, id) => {
      expect(entity).toBe(temporary);
      expect(entity.id).toBe(id);
      entity.position.x = (id + 1) * 10;
    });
    mesh.updateInstancesPosition((entity, id) => {
      expect(entity).toBe(temporary);
      expect(entity.id).toBe(id);
      entity.position.x += 20;
    });
    expect(mesh.getMatrixAt(0, new Matrix4()).elements[12]).toBe(30);
    expect(mesh.getMatrixAt(1, new Matrix4()).elements[12]).toBe(40);
    expect(create()._tempInstance).not.toBe(temporary);
  });

  it('uses persistent entities without modifying the temporary entity', () => {
    const mesh = create({ createEntityArray: true }).addInstances(3);
    mesh._tempInstance.position.set(7, 8, 9);
    mesh.updateInstances((entity) => {
      entity.position.x = 5;
    });
    mesh.updateInstancesPosition((entity) => {
      entity.position.y = 6;
    });
    expect(mesh._tempInstance.position).toEqual(new Vector3(7, 8, 9));
    expect(mesh.getMatrixAt(1, new Matrix4()).elements[12]).toBe(5);
    expect(mesh.getMatrixAt(1, new Matrix4()).elements[13]).toBe(6);
  });

  it('loads every temporary TRS component without resetting it first', () => {
    const mesh = create().addInstances(3, (entity, id) => {
      entity.position.set(id, id + 1, id + 2);
      entity.scale.set(id + 1, -(id + 2), id + 3);
      entity.quaternion.setFromEuler(new Euler(id * 0.2, id * 0.3, id * 0.4));
    });
    const before = mesh._matrixBuffer.array.slice();
    mesh.updateInstances(() => {});
    mesh.updateInstances((entity, id) => {
      expect(entity.position).toEqual(new Vector3(id, id + 1, id + 2));
      expect(entity.scale.x).toBeCloseTo(-(id + 1), 5);
    });
    for (let i = 0; i < before.length; i++) expect(mesh._matrixBuffer.array[i]).toBeCloseTo(before[i], 5);
  });

  it('rejects invalid resizes without changing occupied instances', () => {
    const mesh = create({ maxCapacity: 17 }).addInstances(3);
    for (const capacity of [-1, 0.5, 2, 18, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => mesh.resizeCapacity(capacity)).toThrow(RangeError);
    expect(ids(mesh)).toEqual([0, 1, 2]);
    expect(mesh.resizeCapacity(3)).toBe(mesh);
    expect(mesh.capacity).toBe(3);
    expect(mesh._matrixBuffer.array.length / matrixItemSize).toBe(3);
    expect(() => mesh.resizeCapacity(2)).toThrow(RangeError);
  });

  it.each([
    [1, Infinity, 1000],
    [512, Infinity, 1000],
    [600, Infinity, 1000],
    [1000, Infinity, 1000],
    [1001, Infinity, 1001],
    [2000, Infinity, 2000],
    [1, 8, 8],
    [600, 800, 800],
    [1001, 1500, 1001]
  ])('allocates the first population of %s with maxCapacity %s into %s slots', (count, maxCapacity, capacity) => {
    const mesh = create({ maxCapacity });
    expect(mesh.capacity).toBe(0);
    mesh.addInstances(count);
    expect(mesh.capacity).toBe(capacity);
    expect(mesh._activeInstanceCount).toBe(count);
    expect(mesh._instanceIdEnd).toBe(count);
    expect(ids(mesh)).toHaveLength(count);
    expectMatrix(mesh.getMatrixAt(count - 1, new Matrix4()), new Matrix4());
  });

  it('does not allocate for an empty addition or an initial request above maxCapacity', () => {
    const mesh = create({ maxCapacity: 800 });
    const resize = vi.spyOn(mesh, 'resizeCapacity');
    mesh.addInstances(0);
    expect(() => mesh.addInstances(801)).toThrow(RangeError);
    expect(resize).not.toHaveBeenCalled();
    expect(mesh.capacity).toBe(0);
    expect(mesh._instanceIdEnd).toBe(0);
    expect(mesh._activeInstanceCount).toBe(0);
  });

  it('grows through multiple steps and preserves data and white colors in new slots', () => {
    const mesh = create({ capacity: 1 }).addInstances(1, (entity) => {
      entity.position.x = 7;
    });
    mesh.setColorAt(0, 'red');
    mesh.ensureCapacity(2000);
    expect(mesh.capacity).toBe(2433);
    expect(mesh.getMatrixAt(0, new Matrix4()).elements[12]).toBe(7);
    expect(mesh.getColorAt(0, new Color())).toEqual(new Color('red'));
    for (let offset = 4; offset < mesh.capacity * 4; offset++) expect(mesh._colorBuffer!.array[offset]).toBe(1);
    const resize = vi.spyOn(mesh, 'resizeCapacity');
    mesh.ensureCapacity(mesh.capacity);
    mesh.ensureCapacity(0);
    expect(resize).not.toHaveBeenCalled();
  });

  it('rejects requests above maxCapacity before allocating from a smaller capacity', () => {
    const mesh = create({ capacity: 1, maxCapacity: 8 });
    const resize = vi.spyOn(mesh, 'resizeCapacity');
    expect(() => {
      mesh.ensureCapacity(9);
    }).toThrow(RangeError);
    expect(resize).not.toHaveBeenCalled();
    expect(mesh.capacity).toBe(1);
  });

  it('propagates allocation failures during growth', () => {
    const mesh = create({ capacity: 1 }).addInstances(1);
    const failure = new Error('allocation');
    vi.spyOn(mesh._indexBuffer, 'increaseCapacity').mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => mesh.addInstances(2)).toThrow(failure);
  });

  it('propagates allocation failures during shrinkage', () => {
    const mesh = create({ capacity: 100 }).addInstances(2);
    const failure = new Error('allocation');
    vi.spyOn(mesh._indexBuffer, 'decreaseCapacity').mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => mesh.resizeCapacity(2)).toThrow(failure);
  });

  it('shrinks all buffers while preserving occupied transforms and colors', () => {
    const mesh = create({ capacity: 100 }).addInstances(2, (entity) => {
      entity.position.x = 7;
    });
    mesh.setColorAt(1, 'red');
    expect(mesh.resizeCapacity(2)).toBe(mesh);
    expect(mesh.capacity).toBe(2);
    expect(mesh._matrixBuffer.array.length).toBeLessThan(100 * matrixItemSize);
    expect(mesh._indexBuffer.array).toHaveLength(2);
    expect(mesh._colorBuffer!.array.length).toBeLessThan(100 * 4);
    expect(mesh.getMatrixAt(1, new Matrix4()).elements[12]).toBe(7);
    expect(mesh.getColorAt(1, new Color())).toEqual(new Color('red'));
    const shrink = vi.spyOn(mesh._matrixBuffer, 'decreaseCapacity');
    mesh.resizeCapacity(2);
    expect(shrink).not.toHaveBeenCalled();
  });

  it('ignores requests to reduce the used range and preserves holes and hidden instances', () => {
    const mesh = create({ createEntityArray: true }).addInstances(8);
    mesh.removeInstances(1, 5);
    mesh.setVisibilityAt(2, false);
    mesh.setVisibilityAt(6, false);
    const version = mesh._indexBuffer.version;
    const entities = mesh.instances!.slice();
    for (const end of [4, 0, 8]) {
      mesh.ensureInstanceIdEnd(end);
      expect(mesh._instanceIdEnd).toBe(8);
      expect(mesh._activeInstanceCount).toBe(6);
      expect(mesh.instances).toEqual(entities);
      expect(ids(mesh)).toEqual([0, 2, 3, 4, 6, 7]);
      expect(mesh.getVisibilityAt(2)).toBe(false);
      expect(mesh.getVisibilityAt(6)).toBe(false);
      expect(mesh._indexBuffer.version).toBe(version);
    }
  });

  it('reserves the used range before lifecycle initialization, bounded by maxCapacity', () => {
    const mesh = create({ maxCapacity: 8, createEntityArray: true });
    mesh.ensureInstanceIdEnd(3);
    expect(mesh.capacity).toBe(8);
    expect(mesh._activeInstanceCount).toBe(0);
    expect(mesh.instances).toHaveLength(3);
    for (let id = 0; id < 3; id++) expect(mesh.instances![id].id).toBe(id);
    for (let id = 0; id < 3; id++) mesh.initializeInstance(id);
    expect(ids(mesh)).toEqual([0, 1, 2]);
    const version = mesh._indexBuffer.version;
    mesh.ensureInstanceIdEnd(3);
    expect(mesh._indexBuffer.version).toBe(version);
    expect(() => {
      mesh.ensureInstanceIdEnd(9);
    }).toThrow(RangeError);
    expect(mesh._instanceIdEnd).toBe(3);
  });

  it('clears only occupancy flags while preserving visibility and allocated data', () => {
    const mesh = create({ capacity: 5 });
    const state = mesh as unknown as { _availabilityArray: boolean[]; _freeIds: number[] };
    const availability = state._availabilityArray;
    const before = [true, true, false, true, true, false, true, true, false, false];
    for (let offset = 0; offset < before.length; offset++) availability[offset] = before[offset];
    mesh._instanceIdEnd = 4;
    mesh._activeInstanceCount = 3;
    state._freeIds.push(2);
    mesh.count = 3;
    const matrices = mesh._matrixBuffer.array;
    matrices[0] = 7;
    const version = mesh._indexBuffer.version;

    expect(mesh.clearInstances()).toBe(mesh);

    expect(state._availabilityArray).toBe(availability);
    expect(availability).toEqual([true, false, false, false, true, false, true, false, false, false]);
    for (let id = 0; id < 4; id++) {
      expect(mesh.getActiveAt(id)).toBe(false);
      expect(mesh.getActiveAndVisibilityAt(id)).toBe(false);
      expect(mesh.getVisibilityAt(id)).toBe(before[id * 2]);
    }
    expect(mesh._instanceIdEnd).toBe(0);
    expect(mesh._activeInstanceCount).toBe(0);
    expect(state._freeIds).toEqual([]);
    expect(mesh.count).toBe(0);
    expect(mesh._indexBuffer.version).toBe(version + 1);
    expect(mesh.capacity).toBe(5);
    expect(mesh._matrixBuffer.array).toBe(matrices);
    expect(matrices[0]).toBe(7);
  });

  it('invalidates bounds and selection and resets occupancy after clearing', () => {
    const mesh = create().addInstances(2);
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.count = 2;
    mesh.clearInstances();
    expect(mesh.count).toBe(0);
    expect(mesh.boundingBox).toBeNull();
    expect(mesh.boundingSphere).toBeNull();
    expect(mesh.getActiveAt(1)).toBe(false);
    expect(mesh.getVisibilityAt(1)).toBe(true);
    mesh.clearInstances().removeInstances(999).addInstances(0);
    expect(mesh._activeInstanceCount).toBe(0);
    mesh.computeBoundingBox();
    expect(mesh.boundingBox!.isEmpty()).toBe(true);
  });
});
