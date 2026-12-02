import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box3, BoxGeometry, BufferGeometry, Euler, Frustum, Matrix4, MeshBasicMaterial, OrthographicCamera, Quaternion, Ray, Raycaster, Sphere, SphereGeometry, Vector3, WebGLCoordinateSystem, WebGPUCoordinateSystem } from 'three';
import type { BVHNode } from 'bvh.js';
import { InstancedMesh2 } from '../../src/index.js';
import type { InstancedBVH } from '../../src/core/InstancedBVH.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';

const meshes: InstancedMesh2[] = [];
beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  meshes.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function create(geometry: BufferGeometry = new BoxGeometry(2, 3, 4).translate(1, -2, 3)): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity: 8 });
  meshes.push(mesh);
  return mesh;
}

const transforms = [
  new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion().setFromEuler(new Euler(0.3, -0.7, 1.1)), new Vector3(2, 0.5, 3)),
  new Matrix4().compose(new Vector3(-4, 0.5, 7), new Quaternion().setFromEuler(new Euler(-1.2, 0.4, 0.2)), new Vector3(-1, 2, -0.25)),
  new Matrix4().compose(new Vector3(10, -3, 0), new Quaternion().setFromEuler(new Euler(0.9, 0.1, -0.5)), new Vector3(0, 1.5, 1)),
  new Matrix4().compose(new Vector3(0, 0, -6), new Quaternion(), new Vector3(1, 1, 1))
];

function populate(mesh: InstancedMesh2): void {
  mesh.addInstances(transforms.length);
  for (let id = 0; id < transforms.length; id++) mesh.setMatrixAt(id, transforms[id]);
}

function leafBox(bvh: InstancedBVH, id: number): number[] {
  const node = bvh.nodes[id];
  expect(node).toBeDefined();
  return Array.from(node!.box);
}

function referenceBox(geometry: BufferGeometry, matrix: Matrix4, margin = 0): number[] {
  const box = geometry.boundingBox!.clone().applyMatrix4(matrix);
  return [box.min.x - margin, box.max.x + margin, box.min.y - margin, box.max.y + margin, box.min.z - margin, box.max.z + margin];
}

function referenceSphereBox(geometry: BufferGeometry, matrix: Matrix4): number[] {
  const sphere = new Sphere().copy(geometry.boundingSphere!).applyMatrix4(matrix);
  const box = sphere.getBoundingBox(new Box3());
  return [box.min.x, box.max.x, box.min.y, box.max.y, box.min.z, box.max.z];
}

function expectBox(actual: number[], expected: number[]): void {
  for (let i = 0; i < 6; i++) {
    expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(Math.max(1, Math.abs(expected[i])) * 1e-6);
  }
}

function leafIds(bvh: InstancedBVH): number[] {
  const ids: number[] = [];
  bvh.bvh.traverse((node) => {
    if (node.object !== undefined) ids.push(node.object);
    return false;
  });
  return ids.sort((a, b) => a - b);
}

describe('computeBVH', () => {
  it('builds one leaf per active instance with transformed geometry boxes', () => {
    const mesh = create();
    populate(mesh);
    mesh.setVisibilityAt(1, false);
    mesh.removeInstances(2);

    mesh.computeBVH();

    const bvh = mesh.bvh!;
    expect(bvh).not.toBeNull();
    expect(leafIds(bvh)).toEqual([0, 1, 3]);
    expect(bvh.nodes[2]).toBeUndefined();
    expect(bvh.nodes).toHaveLength(mesh.capacity);
    for (const id of [0, 1, 3]) {
      expect(bvh.nodes[id]!.object).toBe(id);
      expectBox(leafBox(bvh, id), referenceBox(mesh.geometry, transforms[id]));
    }
  });

  it('collapses zero-scale axes and keeps negative scales conservative', () => {
    const mesh = create();
    populate(mesh);

    mesh.computeBVH();

    const zero = leafBox(mesh.bvh!, 2);
    expectBox(zero, referenceBox(mesh.geometry, transforms[2]));
    const negative = leafBox(mesh.bvh!, 1);
    expect(negative[0]).toBeLessThanOrEqual(negative[1]);
    expect(negative[2]).toBeLessThanOrEqual(negative[3]);
    expect(negative[4]).toBeLessThanOrEqual(negative[5]);
  });

  it('expands leaves by the margin and applies the default options', () => {
    const mesh = create();
    populate(mesh);

    mesh.computeBVH({ margin: 0.5 });

    expect(mesh.bvh!.accurateCulling).toBe(true);
    expect(mesh.bvh!.margin).toBe(0.5);
    for (let id = 0; id < transforms.length; id++) {
      expectBox(leafBox(mesh.bvh!, id), referenceBox(mesh.geometry, transforms[id], 0.5));
    }
  });

  it('keeps accurateCulling from the configuration', () => {
    const mesh = create();
    populate(mesh);

    mesh.computeBVH({ margin: 0.5, accurateCulling: false });

    expect(mesh.bvh!.accurateCulling).toBe(false);
  });

  it('builds boxes from the bounding sphere of centered geometry', () => {
    const mesh = create(new SphereGeometry(1.5));
    populate(mesh);

    mesh.computeBVH({ getBBoxFromBSphere: true });

    for (let id = 0; id < transforms.length; id++) {
      expectBox(leafBox(mesh.bvh!, id), referenceSphereBox(mesh.geometry, transforms[id]));
    }
  });

  it('falls back to geometry boxes when the bounding sphere is off-center', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mesh = create();
    populate(mesh);

    mesh.computeBVH({ getBBoxFromBSphere: true });

    expect(warn).toHaveBeenCalledOnce();
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, transforms[0]));
  });

  it('computes missing geometry bounds', () => {
    const geometry = new BoxGeometry(2, 2, 2);
    geometry.boundingBox = null;
    geometry.boundingSphere = null;
    const mesh = create(geometry);
    populate(mesh);

    mesh.computeBVH({ getBBoxFromBSphere: true });

    expect(geometry.boundingBox).not.toBeNull();
    expect(geometry.boundingSphere).not.toBeNull();
    expectBox(leafBox(mesh.bvh!, 0), referenceSphereBox(geometry, transforms[0]));
  });

  it('builds an empty tree for empty and cleared populations', () => {
    const mesh = create();

    mesh.computeBVH();
    expect(mesh.bvh!.bvh.root).toBeNull();
    expect(mesh.bvh!.nodes.every((node) => node === undefined)).toBe(true);

    populate(mesh);
    mesh.clearInstances();
    mesh.computeBVH();

    expect(mesh.bvh!.bvh.root).toBeNull();
    expect(mesh.bvh!.nodes.every((node) => node === undefined)).toBe(true);
  });

  it('rebuilds the existing structure and ignores a later configuration', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const bvh = mesh.bvh;
    mesh.autoUpdateBVH = false;
    const moved = new Matrix4().makeTranslation(50, 0, 0);
    mesh.setMatrixAt(0, moved);
    mesh.removeInstances(3);

    mesh.computeBVH({ margin: 1, accurateCulling: false });

    expect(mesh.bvh).toBe(bvh);
    expect(mesh.bvh!.accurateCulling).toBe(true);
    expect(leafIds(mesh.bvh!)).toEqual([0, 1, 2]);
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, moved));
  });
});

describe('disposeBVH', () => {
  it('drops the structure and stops lifecycle updates', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const bvh = mesh.bvh!;

    mesh.disposeBVH();

    expect(mesh.bvh).toBeNull();
    mesh.removeInstances(0);
    mesh.addInstances(2);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(30, 0, 0));
    mesh.clearInstances();
    expect(leafIds(bvh)).toEqual([0, 1, 2, 3]);
    expectBox(leafBox(bvh, 1), referenceBox(mesh.geometry, transforms[1]));
  });

  it('allows a new configuration after disposal', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const previous = mesh.bvh;

    mesh.disposeBVH();
    mesh.computeBVH({ margin: 0.25, accurateCulling: false });

    expect(mesh.bvh).not.toBe(previous);
    expect(mesh.bvh!.accurateCulling).toBe(false);
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, transforms[0], 0.25));
  });

  it('is a no-op without a BVH', () => {
    const mesh = create();

    mesh.disposeBVH();

    expect(mesh.bvh).toBeNull();
  });
});

function contains(outer: ArrayLike<number>, inner: ArrayLike<number>): boolean {
  return outer[0] <= inner[0] && outer[1] >= inner[1] && outer[2] <= inner[2] && outer[3] >= inner[3] && outer[4] <= inner[4] && outer[5] >= inner[5];
}

function expectValidTree(mesh: InstancedMesh2): void {
  const bvh = mesh.bvh!;
  const visit = (node: BVHNode<unknown, number>): void => {
    if (node.object !== undefined) {
      expect(bvh.nodes[node.object]).toBe(node);
      return;
    }
    expect(contains(node.box, node.left!.box)).toBe(true);
    expect(contains(node.box, node.right!.box)).toBe(true);
    visit(node.left!);
    visit(node.right!);
  };
  const root = bvh.bvh.root as BVHNode<unknown, number> | null;
  if (root !== null) visit(root);
  const active: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAt(id)) active.push(id);
  expect(leafIds(bvh)).toEqual(active);
  for (let id = 0; id < mesh.capacity; id++) expect(bvh.nodes[id] !== undefined).toBe(active.includes(id));
}

function toBox3(box: ArrayLike<number>): Box3 {
  return new Box3(new Vector3(box[0], box[2], box[4]), new Vector3(box[1], box[3], box[5]));
}

describe('computeBVH validation and geometry', () => {
  it.each([-0.1, NaN, Infinity])('rejects margin %s before creating a BVH', (margin) => {
    const mesh = create();
    populate(mesh);

    expect(() => {
      mesh.computeBVH({ margin });
    }).toThrow(RangeError);
    expect(mesh.bvh).toBeNull();
  });

  it.each([false, true])('creates no leaves for empty geometry bounds (sphere=%s)', (getBBoxFromBSphere) => {
    const mesh = create(new BufferGeometry());
    populate(mesh);

    mesh.computeBVH({ getBBoxFromBSphere });
    mesh.addInstances(1);
    mesh.setMatrixAt(0, transforms[1]);

    const bvh = mesh.bvh!;
    expect(bvh.bvh.root).toBeNull();
    expect(bvh.nodes.every((node) => node === undefined)).toBe(true);
    expect(bvh.intersectBox(new Box3(new Vector3(-1e9, -1e9, -1e9), new Vector3(1e9, 1e9, 1e9)), () => true)).toBe(false);
  });

  it('disposes the BVH when a different geometry is assigned', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const previous = mesh.geometry;

    mesh.geometry = previous;
    expect(mesh.bvh).not.toBeNull();

    const version = mesh._selectionVersion;
    mesh.geometry = new BoxGeometry();
    previous.dispose();

    expect(mesh.bvh).toBeNull();
    expect(mesh._selectionVersion).toBeGreaterThan(version);
  });

  it('reads in-place geometry bounds again on rebuild', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    mesh.geometry.boundingBox!.set(new Vector3(-5, -6, -7), new Vector3(1, 2, 3));

    mesh.computeBVH();

    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, transforms[0]));
  });

  it('re-evaluates the sphere center on rebuild', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mesh = create(new SphereGeometry(1.5));
    populate(mesh);
    mesh.computeBVH({ getBBoxFromBSphere: true });
    expect(warn).not.toHaveBeenCalled();
    mesh.geometry.translate(2, 0, 0);

    mesh.computeBVH();

    expect(warn).toHaveBeenCalledOnce();
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, transforms[0]));
  });
});

describe('BVH maintenance', () => {
  it('keeps nodes sized to capacity across growth and shrink', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();

    mesh.addInstances(10, (entity, id) => entity.position.set(id, -id, id * 0.5));
    expect(mesh.capacity).toBeGreaterThan(8);
    expect(mesh.bvh!.nodes).toHaveLength(mesh.capacity);
    expectValidTree(mesh);

    mesh.removeInstances(13, 12, 5);
    mesh.resizeCapacity(13);
    expect(mesh.bvh!.nodes).toHaveLength(13);
    expectValidTree(mesh);

    mesh.addInstances(3);
    expect(mesh.bvh!.nodes).toHaveLength(mesh.capacity);
    expectValidTree(mesh);
  });

  it('inserts reused IDs after the creation callback commits their matrix', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    mesh.removeInstances(1);
    expect(mesh.bvh!.nodes[1]).toBeUndefined();

    mesh.addInstances(1, (entity) => entity.position.set(20, 0, 0));

    expectBox(leafBox(mesh.bvh!, 1), referenceBox(mesh.geometry, new Matrix4().makeTranslation(20, 0, 0)));
    expectValidTree(mesh);
  });

  it.each([false, true])('moves leaves on every matrix commit path (entities=%s)', (createEntityArray) => {
    const mesh = new InstancedMesh2(new BoxGeometry(1, 2, 3).translate(0.5, 0, -1), new MeshBasicMaterial(), { capacity: 4, createEntityArray });
    meshes.push(mesh);
    populate(mesh);
    mesh.computeBVH({ margin: 0.25 });
    const matrix = new Matrix4();
    const check = (): void => {
      for (let id = 0; id < transforms.length; id++) {
        expectBox(leafBox(mesh.bvh!, id), referenceBox(mesh.geometry, mesh.getMatrixAt(id, matrix), 0.25));
      }
      expectValidTree(mesh);
    };

    mesh.setMatrixAt(2, matrix.makeTranslation(30, 0, 0));
    check();
    mesh.updateInstances((entity, id) => {
      entity.rotateY(id + 0.5).position.x += 3;
    });
    check();
    mesh.updateInstancesPosition((entity, id) => entity.position.set(-id * 4, id, 0));
    check();
    if (createEntityArray) {
      const entity = mesh.instances![3];
      entity.scale.set(-2, 0.5, 3);
      entity.updateMatrix();
      check();
      entity.position.set(0, 40, 0);
      entity.updateMatrixPosition();
      check();
    }
  });

  it('keeps sphere boxes through removal, reuse and movement', () => {
    const mesh = create(new SphereGeometry(1.5));
    populate(mesh);
    mesh.removeInstances(1);
    mesh.computeBVH({ getBBoxFromBSphere: true });
    expect(leafIds(mesh.bvh!)).toEqual([0, 2, 3]);

    const moved = new Matrix4().compose(new Vector3(-3, 4, 5), new Quaternion().setFromEuler(new Euler(0.5, 0.2, -0.4)), new Vector3(1, -2, 0.5));
    mesh.setMatrixAt(0, moved);
    mesh.addInstances(1, (entity) => entity.position.set(7, 0, 0));

    expectBox(leafBox(mesh.bvh!, 0), referenceSphereBox(mesh.geometry, moved));
    expectBox(leafBox(mesh.bvh!, 1), referenceSphereBox(mesh.geometry, new Matrix4().makeTranslation(7, 0, 0)));
    expectValidTree(mesh);
  });

  it('ignores moves and deletions of IDs without a leaf', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    mesh.removeInstances(2);

    mesh.bvh!.move(2);
    mesh.bvh!.delete(2);
    mesh.bvh!.delete(7);

    expectValidTree(mesh);
  });

  it('keeps a leaf in place inside the margin and relocates it outside', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH({ margin: 1 });
    const node = mesh.bvh!.nodes[0]!;
    const parent = node.parent;

    mesh.setMatrixAt(0, new Matrix4().copy(transforms[0]).setPosition(1.1, 2, 3));
    expect(mesh.bvh!.nodes[0]).toBe(node);
    expect(node.parent).toBe(parent);
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, mesh.getMatrixAt(0, new Matrix4()), 1));

    mesh.setMatrixAt(0, new Matrix4().makeTranslation(-80, 60, 40));
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, new Matrix4().makeTranslation(-80, 60, 40), 1));
    expectValidTree(mesh);
  });

  it('repairs only the leaves committed after autoUpdateBVH is enabled again', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const stale = leafBox(mesh.bvh!, 0);
    mesh.autoUpdateBVH = false;
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(50, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(-50, 0, 0));
    mesh.autoUpdateBVH = true;
    const moved = new Matrix4().makeTranslation(-60, 0, 0);

    mesh.setMatrixAt(1, moved);

    expect(leafBox(mesh.bvh!, 0)).toEqual(stale);
    expectBox(leafBox(mesh.bvh!, 1), referenceBox(mesh.geometry, moved));
    mesh.computeBVH();
    expectBox(leafBox(mesh.bvh!, 0), referenceBox(mesh.geometry, new Matrix4().makeTranslation(50, 0, 0)));
  });

  it.each([false, true])('keeps leaves still on entity commits while autoUpdateBVH is false (entities=%s)', (createEntityArray) => {
    const mesh = new InstancedMesh2(new BoxGeometry(2, 3, 4), new MeshBasicMaterial(), { capacity: 4, createEntityArray });
    meshes.push(mesh);
    populate(mesh);
    mesh.computeBVH();
    const stale = transforms.map((_transform, id) => leafBox(mesh.bvh!, id));
    const version = mesh._matrixBuffer.version;
    mesh.autoUpdateBVH = false;

    mesh.updateInstances((entity) => {
      entity.position.x += 100;
    });
    mesh.updateInstancesPosition((entity) => {
      entity.position.y += 100;
    });

    expect(transforms.map((_transform, id) => leafBox(mesh.bvh!, id))).toEqual(stale);
    expect(mesh._matrixBuffer.version).toBe(version + 2 * transforms.length);
    expect(mesh.getMatrixAt(2, new Matrix4()).elements[13]).toBeCloseTo(transforms[2].elements[13] + 100, 4);
  });

  it('does not drift at decimal coordinates far from the origin', () => {
    const mesh = new InstancedMesh2(new BoxGeometry(1, 1, 1).translate(-1000, 0, 0), new MeshBasicMaterial(), { capacity: 1, createEntityArray: true });
    meshes.push(mesh);
    mesh.addInstances(1, (entity) => entity.position.set(1000.1, 0, 0));
    mesh.computeBVH();
    const built = leafBox(mesh.bvh!, 0);

    for (let i = 0; i < 10000; i++) mesh.instances![0].updateMatrixPosition();

    expect(leafBox(mesh.bvh!, 0)).toEqual(built);
    const reference = referenceBox(mesh.geometry, mesh.getMatrixAt(0, new Matrix4()));
    for (let i = 0; i < 6; i += 2) {
      expect(built[i]).toBeLessThanOrEqual(reference[i]);
      expect(built[i + 1]).toBeGreaterThanOrEqual(reference[i + 1]);
    }
  });
});

describe('BVH queries', () => {
  it('intersectBox reports the leaves overlapping a mesh-local box and stops early', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH({ margin: 0.2 });
    const query = new Box3(new Vector3(-7, -3, -2), new Vector3(3, 1, 8));
    const expected = [0, 1, 2, 3].filter((id) => query.intersectsBox(toBox3(mesh.bvh!.nodes[id]!.box)));
    expect(expected).toEqual([0, 1, 3]);
    const found: number[] = [];

    expect(mesh.bvh!.intersectBox(query, (id) => {
      found.push(id);
      return false;
    })).toBe(false);
    expect(found.sort((a, b) => a - b)).toEqual(expected);
    expect(expected.length).toBeGreaterThan(1);
    let calls = 0;
    expect(mesh.bvh!.intersectBox(query, () => ++calls > 0)).toBe(true);
    expect(calls).toBe(1);
    expect(mesh.bvh!.intersectBox(new Box3(new Vector3(100, 100, 100), new Vector3(101, 101, 101)), () => true)).toBe(false);
  });

  it('raycast reports every leaf crossed by a mesh-local ray within near and far', () => {
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    const origin = new Vector3(0, 0, 20);
    for (const target of [new Vector3(1, 2, 3), new Vector3(-4, 0.5, 7), new Vector3(0, 0, -6), new Vector3(30, 30, 0)]) {
      const direction = target.clone().sub(origin).normalize();
      const ray = new Ray(origin, direction);
      const expected = [0, 1, 2, 3].filter((id) => ray.intersectsBox(toBox3(mesh.bvh!.nodes[id]!.box)));
      const found: number[] = [];
      mesh.bvh!.raycast(new Raycaster(origin, direction), (id) => found.push(id));
      expect(found.sort((a, b) => a - b)).toEqual(expected);
    }
    const found: number[] = [];
    mesh.bvh!.raycast(new Raycaster(origin, new Vector3(0, 0, -1), 0, 1), (id) => found.push(id));
    expect(found).toEqual([]);
  });

  it('insertRange inserts the given IDs without warnings', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mesh = create();
    populate(mesh);
    mesh.computeBVH();
    mesh.bvh!.clear();

    mesh.bvh!.insertRange([0, 2]);

    expect(warn).not.toHaveBeenCalled();
    expect(leafIds(mesh.bvh!)).toEqual([0, 2]);
    expectBox(leafBox(mesh.bvh!, 2), referenceBox(mesh.geometry, transforms[2]));
  });

  it.each([
    { coordinateSystem: WebGLCoordinateSystem, reversedDepth: false },
    { coordinateSystem: WebGPUCoordinateSystem, reversedDepth: false },
    { coordinateSystem: WebGLCoordinateSystem, reversedDepth: true },
    { coordinateSystem: WebGPUCoordinateSystem, reversedDepth: true }
  ])('frustumCulling query follows the camera convention ($coordinateSystem, reversed=$reversedDepth)', ({ coordinateSystem, reversedDepth }) => {
    const mesh = create(new BoxGeometry(0.2, 0.2, 0.2));
    const depths = [-0.5, -1.05, -2, -5, -8.95, -9.5, -0.85];
    mesh.addInstances(depths.length, (entity, id) => entity.position.set(0, 0, depths[id]));
    mesh.computeBVH({ margin: 0.1 });
    const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 9);
    camera.coordinateSystem = coordinateSystem;
    (camera as unknown as { _reversedDepth: boolean })._reversedDepth = reversedDepth;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const frustum = new Frustum().setFromProjectionMatrix(matrix, coordinateSystem, reversedDepth);
    const expected = depths.map((_depth, id) => id).filter((id) => frustum.intersectsBox(toBox3(referenceBox(mesh.geometry, mesh.getMatrixAt(id, new Matrix4())))));
    const found: number[] = [];

    mesh.bvh!.frustumCulling(matrix, (node) => found.push(node.object!), coordinateSystem, reversedDepth);

    expect(found.sort((a, b) => a - b)).toEqual(expected);
    expect(expected).toEqual([1, 2, 3, 4]);
    mesh.bvh!.accurateCulling = false;
    const conservative: number[] = [];
    mesh.bvh!.frustumCulling(matrix, (node) => conservative.push(node.object!), coordinateSystem, reversedDepth);
    expect(conservative.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 6]);
    mesh.bvh!.accurateCulling = true;
    if (coordinateSystem === WebGPUCoordinateSystem || reversedDepth) {
      const legacy: number[] = [];
      mesh.bvh!.frustumCulling(matrix, (node) => legacy.push(node.object!));
      expect(legacy.sort((a, b) => a - b)).not.toEqual(expected);
    }
  });
});
