import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box3, BoxGeometry, Euler, Frustum, Group, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Raycaster, Sphere, Vector3 } from 'three';
import type { BufferGeometry, Intersection, Material } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import type { InstancedMesh2Params, LODInfo } from '../../src/index.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';

const EPSILON = 2 ** -20;
const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) disposeMesh(mesh);
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function disposeMesh(mesh: InstancedMesh2): void {
  const objects = mesh.LODInfo?.objects ?? [mesh];
  for (const object of objects) {
    object._adapter.dispose();
    object._indexBuffer.adapter.dispose();
  }
  mesh._matrixBuffer.adapter.dispose();
  mesh._colorBuffer?.adapter.dispose();
}

function geometry(size = 1): BoxGeometry {
  const result = new BoxGeometry(size, size, size);
  resources.push(result);
  return result;
}

function material(transparent = false): MeshBasicMaterial {
  const result = new MeshBasicMaterial({ transparent });
  resources.push(result);
  return result;
}

function create(options: InstancedMesh2Params = {}, instances = 0, ownerMaterial: Material | Material[] = material()): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry(), ownerMaterial, { capacity: 4, ...options });
  meshes.push(mesh);
  if (instances > 0) mesh.addInstances(instances);
  return mesh;
}

function info(mesh: InstancedMesh2): LODInfo {
  const value = mesh.LODInfo;
  if (value === null) throw new Error('Missing LOD info');
  return value;
}

function metrics(mesh: InstancedMesh2, shadow = false): number[] {
  const list = shadow ? info(mesh).shadowRender : info(mesh).render;
  return list === null ? [] : list.levels.map((level) => level.metric);
}

function availability(mesh: InstancedMesh2): boolean[] {
  return (mesh as unknown as { _availabilityArray: boolean[] })._availabilityArray;
}

describe('LOD construction', () => {
  it('defaults to the distance metric and keeps the constructor option', () => {
    expect(create().useDistanceForLOD).toBe(true);
    expect(create({ useDistanceForLOD: false }).useDistanceForLOD).toBe(false);
    expect(create().LODInfo).toBeNull();
  });

  it('owns its instances unless the internal owner option makes it a level', () => {
    const owner = create({ lodOwner: null }, 2);
    expect(owner._lodOwner).toBeNull();
    expect(owner._instanceOwner).toBe(owner);
    const level = create({ lodOwner: owner });
    expect(level._lodOwner).toBe(owner);
    expect(level._instanceOwner).toBe(owner);
    expect(level._matrixBuffer).toBe(owner._matrixBuffer);
    expect(level.instancesCount).toBe(2);
  });

  it('creates child levels that share the owner data and own their draw indices', () => {
    const mesh = create({}, 3);
    mesh.setColorAt(1, 0xff0000);
    const levelGeometry = geometry(0.5);
    const levelMaterial = material();
    expect(mesh.addLOD(levelGeometry, levelMaterial, 10, 0.25)).toBe(mesh);

    const lod = info(mesh);
    const level = lod.render?.levels[1];
    const object = level?.object as InstancedMesh2;
    expect(lod.render?.levels[0]).toMatchObject({ object: mesh, hysteresis: 0, metric: 0 });
    expect(level).toMatchObject({ metric: 10, hysteresis: 0.25 });
    expect(lod.shadowRender).toBeNull();
    expect(lod.objects).toEqual([mesh, object]);
    expect(object.isInstancedMesh2).toBe(true);
    expect(object.parent).toBe(mesh);
    expect(mesh.children).toEqual([object]);
    expect(object.geometry).toBe(levelGeometry);
    expect(object.material).toBe(levelMaterial);
    expect(object.frustumCulled).toBe(false);
    expect(object.matrix.equals(new Matrix4())).toBe(true);
    expect(object.layers).toBe(mesh.layers);
    expect(object._lodOwner).toBe(mesh);
    expect(object._instanceOwner).toBe(mesh);
    expect(mesh._lodOwner).toBeNull();
    expect(mesh._instanceOwner).toBe(mesh);
    expect(object._matrixBuffer).toBe(mesh._matrixBuffer);
    expect(object._colorBuffer).toBe(mesh._colorBuffer);
    expect(availability(object)).toBe(availability(mesh));
    expect(object._indexBuffer).not.toBe(mesh._indexBuffer);
    expect(object._indexBuffer.array.length).toBe(mesh._indexBuffer.array.length);
    expect(object.capacity).toBe(mesh.capacity);
    expect(object.count).toBe(0);
    expect(object.instances).toBeNull();
    expect(object.LODInfo).toBeNull();
    expect(object.useDistanceForLOD).toBe(true);
  });

  it('inserts main levels by metric for both metrics and keeps the owner as level 0', () => {
    const distance = create();
    distance.addLOD(geometry(), material(), 6).addLOD(geometry(), material(), 3).addLOD(geometry(), material(), 9);
    expect(metrics(distance)).toEqual([0, 3, 6, 9]);
    expect(info(distance).render?.levels[0].object).toBe(distance);

    const screen = create({ useDistanceForLOD: false });
    screen.addLOD(geometry(), material(), 0.3).addLOD(geometry(), material(), 0.6).addLOD(geometry(), material(), 0.1);
    expect(metrics(screen)).toEqual([Infinity, 0.6, 0.3, 0.1]);
    expect(info(screen).render?.levels[0].object).toBe(screen);
  });

  it.each([
    [true, Number.NaN], [true, Infinity], [true, -Infinity], [true, 0], [true, -1], [true, undefined],
    [false, Number.NaN], [false, Infinity], [false, 0], [false, -0.5], [false, undefined]
  ])('rejects invalid main metrics (distance=%s, metric=%s)', (useDistanceForLOD, metric) => {
    const mesh = create({ useDistanceForLOD });
    expect(() => mesh.addLOD(geometry(), material(), metric as number)).toThrow(RangeError);
    expect(mesh.LODInfo).toBeNull();
    expect(mesh.children).toEqual([]);
  });

  it.each([Number.NaN, -0.1, 1, 1.5, Infinity])('rejects invalid hysteresis %s', (hysteresis) => {
    const mesh = create();
    expect(() => mesh.addLOD(geometry(), material(), 5, hysteresis)).toThrow(RangeError);
    expect(() => mesh.addShadowLOD(geometry(), 5, hysteresis)).toThrow(RangeError);
    expect(mesh.LODInfo).toBeNull();
  });

  it('rejects repeated metrics and repeated geometries in the same list', () => {
    const fresh = create();
    expect(() => fresh.addLOD(fresh.geometry, material(), 5)).toThrow(Error);
    expect(fresh.LODInfo).toBeNull();
    const mesh = create();
    const levelGeometry = geometry();
    mesh.addLOD(levelGeometry, material(), 5);
    expect(() => mesh.addLOD(geometry(), material(), 5)).toThrow(RangeError);
    expect(() => mesh.addLOD(levelGeometry, material(), 7)).toThrow(Error);
    expect(() => mesh.addLOD(mesh.geometry, material(), 7)).toThrow(Error);
    mesh.addShadowLOD(levelGeometry, 0);
    expect(() => mesh.addShadowLOD(levelGeometry, 4)).toThrow(Error);
    expect(() => mesh.addShadowLOD(geometry(), 0)).toThrow(RangeError);
    expect(metrics(mesh)).toEqual([0, 5]);
    expect(metrics(mesh, true)).toEqual([0]);
    expect(info(mesh).objects).toHaveLength(2);
  });

  it('rejects LOD and structural changes on levels and delegates capacity changes to the owner', () => {
    const mesh = create({}, 2);
    mesh.addLOD(geometry(), material(), 5);
    const level = info(mesh).objects[1];
    expect(() => level.addLOD(geometry(), material(), 10)).toThrow(Error);
    expect(() => level.addShadowLOD(geometry())).toThrow(Error);
    expect(() => level.updateLOD(1, 3)).toThrow(Error);
    expect(() => level.updateShadowLOD(0, 3)).toThrow(Error);
    expect(() => level.updateAllLOD([3])).toThrow(Error);
    expect(() => level.updateAllShadowLOD([3])).toThrow(Error);
    expect(() => level.removeLOD(1)).toThrow(Error);
    expect(() => level.removeShadowLOD(0)).toThrow(Error);
    expect(() => level.clearLOD()).toThrow(Error);
    expect(() => level.clearShadowLOD()).toThrow(Error);
    expect(() => level.addInstances(1)).toThrow(Error);
    expect(() => level.removeInstances(0)).toThrow(Error);
    expect(() => level.clearInstances()).toThrow(Error);
    expect(() => {
      level.computeBVH();
    }).toThrow(Error);
    expect(mesh._activeInstanceCount).toBe(2);

    expect(level.resizeCapacity(1500)).toBe(level);
    expect(mesh.capacity).toBe(1500);
    expect(level.capacity).toBe(1500);
  });

  it('accepts up to 255 levels per list', () => {
    const mesh = create();
    for (let i = 1; i < 255; i++) mesh.addLOD(geometry(), material(), i);
    expect(metrics(mesh)).toHaveLength(255);
    expect(() => mesh.addLOD(geometry(), material(), 300)).toThrow(RangeError);
    for (let i = 0; i < 255; i++) mesh.addShadowLOD(info(mesh).objects[i].geometry, i);
    expect(() => mesh.addShadowLOD(geometry(), 300)).toThrow(RangeError);
  });
});

describe('shadow LOD construction', () => {
  it('reuses objects across lists and creates shadow-only objects with the owner material', () => {
    const ownerMaterials = [material(), material()];
    const mesh = create({}, 1, ownerMaterials);
    mesh.receiveShadow = true;
    const levelGeometry = geometry();
    const levelMaterial = material();
    mesh.addLOD(levelGeometry, levelMaterial, 5);
    const level = info(mesh).objects[1];
    const shadowGeometry = geometry(3);

    expect(mesh.addShadowLOD(shadowGeometry, 8)).toBe(mesh);
    mesh.addShadowLOD(mesh.geometry);
    mesh.addShadowLOD(levelGeometry, 4);

    const lod = info(mesh);
    const shadowObject = lod.objects[2];
    expect(lod.shadowRender?.levels.map((entry) => entry.object)).toEqual([mesh, level, shadowObject]);
    expect(metrics(mesh, true)).toEqual([0, 4, 8]);
    expect(lod.objects).toEqual([mesh, level, shadowObject]);
    expect(level.material).toBe(levelMaterial);
    expect(shadowObject.material).toBe(ownerMaterials[0]);
    expect(shadowObject.geometry).toBe(shadowGeometry);
    expect(shadowObject.parent).toBe(mesh);
    expect(shadowObject.castShadow).toBe(true);
    expect(shadowObject.receiveShadow).toBe(false);
    expect(level.castShadow).toBe(true);
    expect(mesh.castShadow).toBe(true);
  });

  it('uses the first-level sentinel of each metric as the default shadow metric', () => {
    const distance = create();
    distance.addShadowLOD(geometry(2), 3);
    distance.addShadowLOD(geometry(3));
    expect(metrics(distance, true)).toEqual([0, 3]);

    const screen = create({ useDistanceForLOD: false });
    screen.addShadowLOD(geometry(2), 0.2);
    screen.addShadowLOD(geometry(3));
    expect(metrics(screen, true)).toEqual([Infinity, 0.2]);
    expect(() => screen.addShadowLOD(geometry(), 0)).toThrow(RangeError);
    expect(() => distance.addShadowLOD(geometry(), Infinity)).toThrow(RangeError);
    expect(() => distance.addShadowLOD(geometry(), -1)).toThrow(RangeError);
  });

  it('assigns the main material when a shadow-only object becomes a main level', () => {
    const mesh = create();
    mesh.receiveShadow = true;
    const shadowGeometry = geometry(2);
    mesh.addShadowLOD(shadowGeometry, 0);
    const object = info(mesh).objects[1];
    const levelMaterial = material();
    mesh.addLOD(shadowGeometry, levelMaterial, 5);
    expect(info(mesh).objects).toEqual([mesh, object]);
    expect(info(mesh).render?.levels[1].object).toBe(object);
    expect(object.material).toBe(levelMaterial);
    expect(object.receiveShadow).toBe(true);
    expect(object.castShadow).toBe(true);
  });
});

describe('LOD updates', () => {
  it('updates one main level, keeping values passed as undefined or NaN', () => {
    const mesh = create();
    mesh.addLOD(geometry(), material(), 3).addLOD(geometry(), material(), 6);
    expect(mesh.updateLOD(1, 4, 0.1)).toBe(mesh);
    expect(info(mesh).render?.levels[1]).toMatchObject({ metric: 4, hysteresis: 0.1 });
    mesh.updateLOD(1, Number.NaN, Number.NaN);
    mesh.updateLOD(1);
    expect(info(mesh).render?.levels[1]).toMatchObject({ metric: 4, hysteresis: 0.1 });
    mesh.updateLOD(2, undefined, 0.5);
    expect(info(mesh).render?.levels[2]).toMatchObject({ metric: 6, hysteresis: 0.5 });
  });

  it('rejects owner, out-of-range, unordered and invalid main updates without changes', () => {
    const mesh = create();
    expect(() => mesh.updateLOD(1, 3)).toThrow(RangeError);
    mesh.addLOD(geometry(), material(), 3).addLOD(geometry(), material(), 6);
    expect(() => mesh.updateLOD(0, 1)).toThrow(RangeError);
    expect(() => mesh.updateLOD(3, 1)).toThrow(RangeError);
    expect(() => mesh.updateLOD(-1, 1)).toThrow(RangeError);
    expect(() => mesh.updateLOD(1.5, 1)).toThrow(RangeError);
    expect(() => mesh.updateLOD(1, 6)).toThrow(RangeError);
    expect(() => mesh.updateLOD(2, 2)).toThrow(/remove and add levels to change their order/);
    expect(() => mesh.updateAllLOD([6, 3])).toThrow(/remove and add levels to change their order/);
    expect(() => mesh.updateLOD(1, Infinity)).toThrow(RangeError);
    expect(() => mesh.updateLOD(1, 0)).toThrow(RangeError);
    expect(() => mesh.updateLOD(1, 2, 1)).toThrow(RangeError);
    expect(metrics(mesh)).toEqual([0, 3, 6]);
    expect(info(mesh).render?.levels.map((level) => level.hysteresis)).toEqual([0, 0, 0]);
  });

  it('updates shadow levels, including the unused metric of the first one', () => {
    const mesh = create({ useDistanceForLOD: false });
    expect(() => mesh.updateShadowLOD(0, 1)).toThrow(RangeError);
    mesh.addShadowLOD(geometry(), 0.5).addShadowLOD(geometry(2));
    mesh.updateShadowLOD(0, 0.8, 0.2);
    mesh.updateShadowLOD(1, 0.4, 0.3);
    expect(info(mesh).shadowRender?.levels.map((level) => [level.metric, level.hysteresis])).toEqual([[0.8, 0.2], [0.4, 0.3]]);
    expect(() => mesh.updateShadowLOD(0, 0.3)).toThrow(RangeError);
    expect(() => mesh.updateShadowLOD(2, 0.3)).toThrow(RangeError);
  });

  it('updates every main level from level 1 with shared or per-level hysteresis', () => {
    for (const useDistanceForLOD of [true, false]) {
      const mesh = create({ useDistanceForLOD });
      const values = useDistanceForLOD ? [3, 6] : [0.6, 0.3];
      const sentinel = useDistanceForLOD ? 0 : Infinity;
      mesh.addLOD(geometry(), material(), values[0]).addLOD(geometry(), material(), values[1]);
      const updated = useDistanceForLOD ? [4, 8] : [0.5, 0.2];
      expect(() => mesh.updateAllLOD([sentinel, ...updated])).toThrow(RangeError);
      expect(metrics(mesh)).toEqual([sentinel, ...values]);
      expect(mesh.updateAllLOD(updated, [0.2, 0.3])).toBe(mesh);
      expect(metrics(mesh)).toEqual([sentinel, ...updated]);
      expect(info(mesh).render?.levels.map((level) => level.hysteresis)).toEqual([0, 0.2, 0.3]);
      mesh.updateAllLOD(values);
      expect(metrics(mesh)).toEqual([sentinel, ...values]);
      mesh.updateAllLOD(undefined, 0.25);
      expect(info(mesh).render?.levels.map((level) => level.hysteresis)).toEqual([0, 0.25, 0.25]);
      mesh.updateAllLOD([values[0] * (useDistanceForLOD ? 1.5 : 0.75)]);
      expect(metrics(mesh)).toEqual([sentinel, values[0] * (useDistanceForLOD ? 1.5 : 0.75), values[1]]);
      expect(() => mesh.updateAllLOD([...values].reverse())).toThrow(RangeError);
      expect(() => mesh.updateAllLOD(undefined, [0.1, 1])).toThrow(RangeError);
      expect(metrics(mesh)).toEqual([sentinel, values[0] * (useDistanceForLOD ? 1.5 : 0.75), values[1]]);
      expect(info(mesh).render?.levels.map((level) => level.hysteresis)).toEqual([0, 0.25, 0.25]);
    }
  });

  it('updates every shadow level and rejects updates of missing lists', () => {
    const mesh = create();
    expect(() => mesh.updateAllLOD([1])).toThrow(RangeError);
    expect(() => mesh.updateAllShadowLOD([1])).toThrow(RangeError);
    mesh.addShadowLOD(geometry(), 0).addShadowLOD(geometry(2), 5);
    mesh.updateAllShadowLOD([1, 6], 0.2);
    expect(info(mesh).shadowRender?.levels.map((level) => [level.metric, level.hysteresis])).toEqual([[1, 0.2], [6, 0.2]]);
    mesh.updateAllShadowLOD(undefined, [0.3, 0.4]);
    expect(info(mesh).shadowRender?.levels.map((level) => level.hysteresis)).toEqual([0.3, 0.4]);
    expect(() => mesh.updateAllShadowLOD([7, 6])).toThrow(RangeError);
    expect(metrics(mesh, true)).toEqual([1, 6]);
  });
});

describe('LOD removal', () => {
  it('removes main levels only from the main list and keeps objects still used by the shadow list', () => {
    const mesh = create();
    const shared = geometry();
    mesh.addLOD(shared, material(), 3).addLOD(geometry(), material(), 6);
    mesh.addShadowLOD(mesh.geometry).addShadowLOD(shared, 4);
    const [, sharedObject, farObject] = info(mesh).objects;

    expect(mesh.removeLOD(1)).toBe(mesh);
    expect(info(mesh).render?.levels.map((level) => level.object)).toEqual([mesh, farObject]);
    expect(info(mesh).shadowRender?.levels.map((level) => level.object)).toEqual([mesh, sharedObject]);
    expect(info(mesh).objects).toEqual([mesh, sharedObject, farObject]);
    expect(sharedObject.parent).toBe(mesh);

    mesh.removeLOD(1);
    expect(info(mesh).render).toBeNull();
    expect(info(mesh).objects).toEqual([mesh, sharedObject]);
    expect(farObject.parent).toBeNull();

    mesh.removeShadowLOD(1);
    expect(info(mesh).objects).toEqual([mesh]);
    expect(sharedObject.parent).toBeNull();
    mesh.removeShadowLOD(0);
    expect(info(mesh).shadowRender).toBeNull();
    expect(info(mesh).objects).toEqual([mesh]);
    expect(mesh.children).toEqual([]);
  });

  it('retains unreferenced objects with removeObject = false and reuses them by geometry', () => {
    const mesh = create();
    const levelGeometry = geometry();
    mesh.addLOD(levelGeometry, material(), 3);
    const object = info(mesh).objects[1];
    mesh.removeLOD(1, false);
    expect(info(mesh).render).toBeNull();
    expect(info(mesh).objects).toEqual([mesh, object]);
    expect(object.parent).toBe(mesh);
    mesh.addLOD(levelGeometry, material(), 4);
    expect(info(mesh).render?.levels[1].object).toBe(object);
    expect(info(mesh).objects).toEqual([mesh, object]);

    const shadowGeometry = geometry(2);
    mesh.addShadowLOD(shadowGeometry);
    const shadowObject = info(mesh).objects[2];
    mesh.removeShadowLOD(0, false);
    expect(info(mesh).shadowRender).toBeNull();
    expect(info(mesh).objects).toEqual([mesh, object, shadowObject]);
    expect(shadowObject.parent).toBe(mesh);
  });

  it('clears every level of one list, keeping the owner and the objects used by the other list', () => {
    const mesh = create({}, 1);
    const shared = geometry();
    mesh.addLOD(shared, material(), 3, 0.2).addLOD(geometry(), material(), 6);
    mesh.addShadowLOD(geometry(2)).addShadowLOD(shared, 4);
    const [, sharedObject, farObject, shadowObject] = info(mesh).objects;
    const version = mesh._selectionVersion;

    expect(mesh.clearLOD()).toBe(mesh);
    expect(info(mesh).render).toBeNull();
    expect(info(mesh).objects).toEqual([mesh, sharedObject, shadowObject]);
    expect(farObject.parent).toBeNull();
    expect(info(mesh).shadowRender?.levels.map((level) => level.object)).toEqual([shadowObject, sharedObject]);
    expect(mesh._selectionVersion).toBeGreaterThan(version);
    expect(mesh.clearLOD()).toBe(mesh);

    expect(mesh.clearShadowLOD(false)).toBe(mesh);
    expect(info(mesh).shadowRender).toBeNull();
    expect(info(mesh).objects).toEqual([mesh, sharedObject, shadowObject]);
    expect(shadowObject.parent).toBe(mesh);
    mesh.addLOD(shared, material(), 5);
    expect(info(mesh).render?.levels[1].object).toBe(sharedObject);
    mesh.clearLOD();
    expect(info(mesh).objects).toEqual([mesh, shadowObject]);
    expect(mesh.children).toEqual([shadowObject]);
    expect(mesh.clearShadowLOD()).toBe(mesh);
    expect(create().clearLOD().clearShadowLOD().LODInfo).toBeNull();
  });

  it('never disposes user resources and releases the draw resources of removed objects', () => {
    const mesh = create();
    const sharedMaterial = mesh.material as Material;
    const levelGeometry = geometry();
    mesh.addLOD(levelGeometry, sharedMaterial, 3);
    const object = info(mesh).objects[1];
    const disposed = vi.fn();
    levelGeometry.addEventListener('dispose', disposed);
    sharedMaterial.addEventListener('dispose', disposed);
    const adapterDispose = vi.spyOn(object._adapter, 'dispose');
    const indexDispose = vi.spyOn(object._indexBuffer.adapter, 'dispose');
    mesh.removeLOD(1);
    expect(disposed).not.toHaveBeenCalled();
    expect(adapterDispose).toHaveBeenCalledOnce();
    expect(indexDispose).toHaveBeenCalledOnce();
  });

  it('rejects removal of the owner level, of missing lists and of out-of-range levels', () => {
    const mesh = create();
    expect(() => mesh.removeLOD(1)).toThrow(RangeError);
    expect(() => mesh.removeShadowLOD(0)).toThrow(RangeError);
    mesh.addLOD(geometry(), material(), 3);
    mesh.addShadowLOD(geometry());
    expect(() => mesh.removeLOD(0)).toThrow(RangeError);
    expect(() => mesh.removeLOD(2)).toThrow(RangeError);
    expect(() => mesh.removeLOD(-1)).toThrow(RangeError);
    expect(() => mesh.removeShadowLOD(1)).toThrow(RangeError);
    expect(metrics(mesh)).toEqual([0, 3]);
    expect(metrics(mesh, true)).toEqual([0]);
  });
});

describe('LOD level properties', () => {
  it('copies shadow flags at creation and keeps them independent', () => {
    const mesh = create();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.addLOD(geometry(), material(), 3);
    const object = info(mesh).objects[1];
    expect(object.castShadow).toBe(true);
    expect(object.receiveShadow).toBe(true);
    mesh.castShadow = false;
    object.receiveShadow = false;
    expect(object.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
  });

  it('orders opaque levels from the most detailed, transparent levels from the coarsest and shadow-only objects last', () => {
    const mesh = create();
    mesh.renderOrder = 2;
    mesh.addLOD(geometry(), material(), 3);
    mesh.addLOD(geometry(), material(true), 6);
    mesh.addLOD(geometry(), [material(), material(true)], 9);
    mesh.addShadowLOD(geometry());
    const [owner, near, far, farthest, shadowOnly] = info(mesh).objects;
    expect(owner.renderOrder).toBe(2);
    expect(near.renderOrder).toBe(2 + EPSILON);
    expect(far.renderOrder).toBe(2 - 2 * EPSILON);
    expect(farthest.renderOrder).toBe(2 - 3 * EPSILON);
    expect(shadowOnly.renderOrder).toBe(2 + 4 * EPSILON);
  });

  it('recomputes level render orders on structural changes from the current owner value', () => {
    const mesh = create();
    mesh.addLOD(geometry(), material(), 3);
    mesh.addLOD(geometry(), material(), 6);
    const [, near, far] = info(mesh).objects;
    near.renderOrder = 10;
    mesh.renderOrder = -1;
    expect(near.renderOrder).toBe(10);
    expect(far.renderOrder).toBe(2 * EPSILON);
    mesh.updateLOD(1, 2);
    expect(near.renderOrder).toBe(10);
    mesh.removeLOD(1);
    expect(mesh.renderOrder).toBe(-1);
    expect(far.renderOrder).toBe(-1 + EPSILON);
    mesh.addLOD(geometry(), material(), 1);
    expect(info(mesh).render?.levels.map((level) => level.object.renderOrder)).toEqual([-1, -1 + EPSILON, -1 + 2 * EPSILON]);
  });
});

describe('LOD level options', () => {
  it('interpolates frames by default on the owner and on every new level, whatever the owner setting', () => {
    const mesh = create();
    expect(mesh.interpolateFrames).toBe(true);
    mesh.interpolateFrames = false;
    mesh.addLOD(geometry(), material(), 3);
    mesh.addLOD(geometry(), material(), 6, 0, {});
    mesh.addShadowLOD(geometry(2), 4);
    const [owner, near, far, shadowOnly] = info(mesh).objects;
    expect(owner.interpolateFrames).toBe(false);
    expect(near.interpolateFrames).toBe(true);
    expect(far.interpolateFrames).toBe(true);
    expect(shadowOnly.interpolateFrames).toBe(true);
  });

  it('sets interpolateFrames of new main and shadow levels from their options, leaving the owner and the other levels', () => {
    const mesh = create();
    mesh.addLOD(geometry(), material(), 3, 0, { interpolateFrames: false });
    mesh.addLOD(geometry(), material(), 6, 0.1, { interpolateFrames: true });
    mesh.addShadowLOD(geometry(2), 4, 0, { interpolateFrames: false });
    const [owner, near, far, shadowOnly] = info(mesh).objects;
    expect(owner.interpolateFrames).toBe(true);
    expect(near.interpolateFrames).toBe(false);
    expect(far.interpolateFrames).toBe(true);
    expect(shadowOnly.interpolateFrames).toBe(false);
    expect(info(mesh).render?.levels[2].hysteresis).toBe(0.1);
    near.interpolateFrames = true;
    expect(near.interpolateFrames).toBe(true);
    expect(owner.interpolateFrames).toBe(true);
  });

  it('applies addLOD options to a reused object and keeps the settings of an object reused by addShadowLOD', () => {
    const mesh = create();
    const shadowGeometry = geometry(2);
    mesh.addShadowLOD(shadowGeometry, 4, 0, { interpolateFrames: true });
    const shared = info(mesh).objects[1];
    mesh.addLOD(shadowGeometry, material(), 5, 0, { interpolateFrames: false });
    expect(info(mesh).render?.levels[1].object).toBe(shared);
    expect(shared.interpolateFrames).toBe(false);

    const levelGeometry = geometry(3);
    mesh.addLOD(levelGeometry, material(), 8, 0, { interpolateFrames: false });
    const level = info(mesh).objects[2];
    mesh.addShadowLOD(levelGeometry, 6, 0, { interpolateFrames: true });
    expect(info(mesh).shadowRender?.levels[1].object).toBe(level);
    expect(level.interpolateFrames).toBe(false);
    mesh.addShadowLOD(mesh.geometry, 0, 0, { interpolateFrames: false });
    expect(mesh.interpolateFrames).toBe(true);
  });

  it('applies addLOD options to a retained object reused by geometry', () => {
    const mesh = create();
    const levelGeometry = geometry();
    mesh.addLOD(levelGeometry, material(), 3, 0, { interpolateFrames: false });
    const object = info(mesh).objects[1];
    mesh.removeLOD(1, false);
    mesh.addLOD(levelGeometry, material(), 4);
    expect(info(mesh).render?.levels[1].object).toBe(object);
    expect(object.interpolateFrames).toBe(true);
  });
});

describe('LOD data, capacity and lifecycle', () => {
  it('resizes every level with the owner across allocation boundaries and keeps shared data', () => {
    const mesh = create({ capacity: 2 }, 2);
    mesh.addLOD(geometry(), material(), 3);
    mesh.addShadowLOD(geometry(2));
    const objects = info(mesh).objects;
    mesh.addInstances(1);
    expect(mesh.capacity).toBe(515);
    for (const object of objects) {
      expect(object.capacity).toBe(515);
      expect(object._indexBuffer.array.length).toBe(515);
      expect(object._matrixBuffer).toBe(mesh._matrixBuffer);
      expect(availability(object)).toBe(availability(mesh));
    }
    expect(availability(mesh)).toHaveLength(1030);
    mesh.resizeCapacity(3);
    for (const object of objects) {
      expect(object.capacity).toBe(3);
      expect(object._indexBuffer.array.length).toBe(3);
    }
    expect(() => objects[1].resizeCapacity(2)).toThrow(RangeError);
    expect(mesh.capacity).toBe(3);
  });

  it('clears every level count', () => {
    const mesh = create({}, 2);
    mesh.addLOD(geometry(), material(), 3);
    const level = info(mesh).objects[1];
    level.count = 2;
    const version = level._indexBuffer.version;
    mesh.clearInstances();
    expect(mesh.count).toBe(0);
    expect(level.count).toBe(0);
    expect(level._indexBuffer.version).toBeGreaterThan(version);
  });

  it('shares a color buffer created after the levels and invalidates their shaders', () => {
    const mesh = create({}, 2);
    mesh.addLOD(geometry(), material(), 3);
    mesh.addShadowLOD(geometry(2));
    const [, level, shadowOnly] = info(mesh).objects;
    const invalidate = vi.spyOn(level._adapter, 'invalidateShader');
    const invalidateShadow = vi.spyOn(shadowOnly._adapter, 'invalidateShader');
    mesh.setColorAt(1, 0x00ff00);
    expect(level._colorBuffer).toBe(mesh._colorBuffer);
    expect(shadowOnly._colorBuffer).toBe(mesh._colorBuffer);
    expect(invalidate).toHaveBeenCalledOnce();
    expect(invalidateShadow).toHaveBeenCalledOnce();
    mesh.addLOD(geometry(), material(), 6);
    expect(info(mesh).objects[3]._colorBuffer).toBe(mesh._colorBuffer);
  });

  it('creates the shared color buffer on the owner when a level writes the first color', () => {
    const mesh = create({}, 2);
    mesh.addLOD(geometry(), material(), 3);
    const level = info(mesh).objects[1];
    level.setColorAt(0, 0x0000ff);
    expect(mesh._colorBuffer).not.toBeNull();
    expect(level._colorBuffer).toBe(mesh._colorBuffer);
    expect(Array.from(mesh._colorBuffer?.array.subarray(0, 8) ?? [])).toEqual([0, 0, 1, 1, 1, 1, 1, 1]);
  });

  it('raycasts each instance once through the owner geometry', () => {
    const group = new Group();
    group.position.set(0.5, 0, 0);
    group.scale.set(2, 1, 1);
    const mesh = create({}, 2);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0));
    mesh.addLOD(geometry(4), material(), 3);
    mesh.addShadowLOD(geometry(5));
    group.add(mesh);
    group.updateMatrixWorld(true);
    const raycaster = new Raycaster(new Vector3(-10, 0, 0), new Vector3(1, 0, 0));
    const hits: Intersection[] = [];
    raycaster.intersectObject(group, true, hits);

    const reference: Intersection[] = [];
    for (const x of [0, 3]) {
      const ordinary = new Mesh(mesh.geometry, mesh.material);
      ordinary.position.x = x;
      group.add(ordinary);
      group.updateMatrixWorld(true);
      raycaster.intersectObject(ordinary, false, reference);
      group.remove(ordinary);
    }
    expect(hits.map((hit) => [hit.instanceId, hit.object, hit.distance])).toEqual(
      reference.sort((a, b) => a.distance - b.distance).map((hit, i) => [i === 0 || i === 1 ? 0 : 1, mesh, hit.distance])
    );
    const levelHits: Intersection[] = [];
    info(mesh).objects[1].raycast(raycaster, levelHits);
    expect(levelHits).toEqual([]);
  });

  it('reports level bounds with the owner instances, so object bounds cover every level', () => {
    const mesh = create({}, 3);
    const big = geometry(4);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(5, 0, 0));
    mesh.setMatrixAt(2, new Matrix4().makeTranslation(-5, 0, 0));
    mesh.removeInstances(2);
    mesh.addLOD(big, material(), 3);
    const level = info(mesh).objects[1];
    level.computeBoundingSphere();
    level.computeBoundingBox();
    expect(level.boundingBox).toEqual(new Box3(new Vector3(-2, -2, -2), new Vector3(7, 2, 2)));
    const expectedSphere = new Sphere();
    expectedSphere.copy(getSphere(big)).union(getSphere(big).clone().translate(new Vector3(5, 0, 0)));
    expect(level.boundingSphere?.center.x).toBeCloseTo(expectedSphere.center.x, 12);
    expect(level.boundingSphere?.radius).toBeCloseTo(expectedSphere.radius, 12);

    mesh.boundingBox = null;
    level.boundingBox = null;
    mesh.updateMatrixWorld(true);
    expect(new Box3().setFromObject(mesh)).toEqual(new Box3(new Vector3(-2, -2, -2), new Vector3(7, 2, 2)));
  });
});

describe('LOD per-instance writes through levels', () => {
  const rotation = new Quaternion().setFromEuler(new Euler(0.4, -0.2, 0.3));
  const scale = new Vector3(2, -1, 0.5);

  /** Owner with instances along x at z = -5, a main level and a shadow-only level; every instance is drawn by the owner. */
  function createWithLevels(count: number, options: InstancedMesh2Params = {}): [InstancedMesh2, InstancedMesh2, InstancedMesh2] {
    const mesh = create(options);
    mesh.addInstances(count, (entity, id) => entity.position.set(id, 0, -5));
    mesh.addLOD(geometry(), material(), 1000);
    mesh.addShadowLOD(geometry(2));
    mesh.updateMatrixWorld(true);
    const [, level, shadowOnly] = info(mesh).objects;
    return [mesh, level, shadowOnly];
  }

  function lookingDown(): PerspectiveCamera {
    const camera = new PerspectiveCamera(60, 1, 1, 9);
    camera.updateMatrixWorld();
    return camera;
  }

  /** IDs drawn by the owner, the level of every instance of these tests. */
  function drawn(mesh: InstancedMesh2): number[] {
    return Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort((a, b) => a - b);
  }

  /** Active visible IDs whose instance center lies inside the frustum: the reference membership of these tests. */
  function expectedIds(mesh: InstancedMesh2, camera: PerspectiveCamera): number[] {
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const ids: number[] = [];
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      if (mesh.getActiveAndVisibilityAt(id) && frustum.containsPoint(mesh.getPositionAt(id, new Vector3()))) ids.push(id);
    }
    return ids;
  }

  function expectMatrix(mesh: InstancedMesh2, id: number, expected: Matrix4): void {
    const elements = mesh.getMatrixAt(id, new Matrix4()).elements;
    for (let i = 0; i < 16; i++) expect(elements[i]).toBeCloseTo(expected.elements[i], 5);
  }

  it('selects again after visibility changes through main and shadow-only levels with an unchanged camera', () => {
    const [mesh, level, shadowOnly] = createWithLevels(3);
    const camera = lookingDown();
    const spy = vi.spyOn(mesh, 'performFrustumCulling');
    level._adapter.prepareSelection(camera, 0);
    expect(drawn(mesh)).toEqual([0, 1, 2]);

    level.setVisibilityAt(1, false);
    expect(mesh.getVisibilityAt(1)).toBe(false);
    level._adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(drawn(mesh)).toEqual(expectedIds(mesh, camera));
    expect(drawn(mesh)).toEqual([0, 2]);

    shadowOnly.setVisibilityAt(1, true);
    mesh._adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(drawn(mesh)).toEqual([0, 1, 2]);
  });

  it.each([0, 1])('moves the owner BVH leaf and entities on setMatrixAt through levels (margin %d)', (margin) => {
    const [mesh, level, shadowOnly] = createWithLevels(3, { createEntityArray: true });
    mesh.computeBVH({ margin });
    const camera = lookingDown();
    const outside = new Matrix4().compose(new Vector3(50, 0, -5), rotation, scale);

    level.setMatrixAt(1, outside);
    expectMatrix(mesh, 1, outside);
    const entity = mesh.instances?.[1];
    if (entity === undefined) throw new Error('Missing entity');
    const recomposed = new Matrix4().compose(entity.position, entity.quaternion, entity.scale);
    for (let i = 0; i < 16; i++) expect(recomposed.elements[i]).toBeCloseTo(outside.elements[i], 5);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual(expectedIds(mesh, camera));
    expect(drawn(mesh)).toEqual([0, 2]);

    shadowOnly.setMatrixAt(1, new Matrix4().makeTranslation(1, 0, -5));
    expect(entity.position.toArray()).toEqual([1, 0, -5]);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([0, 1, 2]);

    mesh.autoUpdateBVH = false;
    level.autoUpdateBVH = true;
    level.setMatrixAt(2, outside);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([0, 1, 2]);
  });

  it.each([false, true])('updates every active owner instance through levels (persistent entities: %s)', (persistent) => {
    const [mesh, level, shadowOnly] = createWithLevels(4, { createEntityArray: persistent });
    mesh.removeInstances(2);
    mesh.computeBVH();
    const camera = lookingDown();
    const visited: number[] = [];

    expect(level.updateInstances((entity, id) => {
      visited.push(id);
      expect(entity.mesh).toBe(mesh);
      entity.position.set(id * 10 + 40, 1, -5);
      entity.quaternion.copy(rotation);
      entity.scale.copy(scale);
    })).toBe(level);
    expect(visited).toEqual([0, 1, 3]);
    for (const id of visited) expectMatrix(mesh, id, new Matrix4().compose(new Vector3(id * 10 + 40, 1, -5), rotation, scale));
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([]);

    visited.length = 0;
    expect(shadowOnly.updateInstancesPosition((entity, id) => {
      visited.push(id);
      expect(entity.mesh).toBe(mesh);
      entity.position.set(id * 0.5, 0, -5);
    })).toBe(shadowOnly);
    expect(visited).toEqual([0, 1, 3]);
    for (const id of visited) expectMatrix(mesh, id, new Matrix4().compose(new Vector3(id * 0.5, 0, -5), rotation, scale));
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual(expectedIds(mesh, camera));
    expect(drawn(mesh)).toEqual([0, 1, 3]);
  });
});

function getSphere(source: BufferGeometry): Sphere {
  source.computeBoundingSphere();
  return (source.boundingSphere as Sphere).clone();
}

it('exports a read-only LOD view without internal arrays', () => {
  const mesh = create();
  mesh.addLOD(geometry(), material(), 3);
  const list = info(mesh).render as unknown as Record<string, unknown>;
  expect(Object.keys(info(mesh).render?.levels[1] as object).sort()).toEqual(['hysteresis', 'metric', 'object']);
  expect(list['count']).toBeUndefined();
  expect((mesh as unknown as Record<string, unknown>)['getObjectLODIndex']).toBeUndefined();
  expect((mesh as unknown as Record<string, unknown>)['setFirstLODMetric']).toBeUndefined();
});
