import { createAllocatedBuffer, createDrawIndexBuffer } from '../helpers/createAllocatedBuffer.js';
import { ownInstances } from '../helpers/ownInstances.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { describe, expect, it } from 'vitest';
import { Box3, BufferGeometry, Euler, Float32BufferAttribute, Matrix4, Object3D, Quaternion, Sphere, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import '../../src/features/Accessor.js';
import '../../src/features/ComputeBounding.js';
import { matrixItemSize } from '../helpers/affineRows.js';

setupBufferContext();

function fixture(count: number, box = new Box3(new Vector3(-3, 2, -7), new Vector3(5, 6, 1))): InstancedMesh2 {
  const geometry = new BufferGeometry();
  geometry.boundingBox = box;
  return ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, {
    geometry,
    _matrixBuffer: createAllocatedBuffer(matrixItemSize, count),
    _instanceIdEnd: count,
    _activeInstanceCount: 0,
    _indexBuffer: createDrawIndexBuffer(count),
    _availabilityArray: [],
    _skinBounds: null,
    _morphBake: null,
    instances: null,
    boundingBox: null,
    boundingSphere: null,
    matrixWorld: new Matrix4()
  }));
}

function setOccupied(mesh: InstancedMesh2, id: number, value: boolean): void {
  (mesh as unknown as { _availabilityArray: boolean[] })._availabilityArray[id * 2 + 1] = value;
}

function reference(mesh: InstancedMesh2): Box3 {
  const result = new Box3();
  const matrix = new Matrix4();
  const point = new Vector3();
  const box = mesh.geometry.boundingBox!;
  if (box.isEmpty()) return result;
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAt(id)) continue;
    mesh.getMatrixAt(id, matrix);
    for (let corner = 0; corner < 8; corner++) {
      point.set((corner & 1) === 0 ? box.min.x : box.max.x,
        (corner & 2) === 0 ? box.min.y : box.max.y,
        (corner & 4) === 0 ? box.min.z : box.max.z).applyMatrix4(matrix);
      result.expandByPoint(point);
    }
  }
  return result;
}

function expectBox(actual: Box3, expected: Box3): void {
  if (expected.isEmpty()) {
    expect(actual.isEmpty()).toBe(true);
    return;
  }
  for (const axis of ['x', 'y', 'z'] as const) {
    expect(actual.min[axis]).toBeCloseTo(expected.min[axis], 9);
    expect(actual.max[axis]).toBeCloseTo(expected.max[axis], 9);
  }
}

describe('computeBoundingBox', () => {
  it('matches independent corners for deterministic affine transforms and sparse IDs', () => {
    const mesh = fixture(257);
    const single = fixture(1);
    setOccupied(single, 0, true);
    const matrix = new Matrix4();
    for (let id = 0; id < 257; id++) {
      matrix.compose(new Vector3(id % 17, -(id % 13), id * 0.3),
        new Quaternion().setFromEuler(new Euler(id * 0.17, id * 0.13, id * 0.07)),
        new Vector3(id % 2 === 0 ? -2 : 0, 0.3 + id % 5, 7));
      matrix.multiply(new Matrix4().makeShear(0.2, -0.3, 0.4, -0.5, 0.6, 0.7));
      single.setMatrixAt(0, matrix);
      single.computeBoundingBox();
      expectBox(single.boundingBox!, reference(single));
      mesh.setMatrixAt(id, matrix);
      setOccupied(mesh, id, id % 3 !== 0);
      if (mesh.getActiveAt(id)) mesh.setVisibilityAt(id, false);
    }
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, reference(mesh));
    setOccupied(mesh, 256, false);
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, reference(mesh));
    mesh.setMatrixAt(256, new Matrix4().makeTranslation(10000, 0, 0));
    setOccupied(mesh, 256, true);
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, reference(mesh));
  });

  it.each([0, 4])('clears stale bounds with no active instances (range %s)', (count) => {
    const mesh = fixture(count);
    mesh.boundingBox = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
    const target = mesh.boundingBox;
    mesh.computeBoundingBox();
    expect(mesh.boundingBox).toBe(target);
    expect(target.isEmpty()).toBe(true);
  });

  it('keeps empty geometry empty and computes missing geometry bounds', () => {
    const mesh = fixture(1, new Box3());
    setOccupied(mesh, 0, true);
    mesh.setMatrixAt(0, new Matrix4());
    mesh.computeBoundingBox();
    expect(mesh.boundingBox!.isEmpty()).toBe(true);
    mesh.geometry.boundingBox = null;
    mesh.computeBoundingBox();
    expect(mesh.geometry.boundingBox!.isEmpty()).toBe(true);
  });

  it('supports degenerate boxes', () => {
    const mesh = fixture(3, new Box3(new Vector3(2, 2, 2), new Vector3(2, 2, 2)));
    for (let id = 0; id < 3; id++) {
      const matrix = new Matrix4().makeTranslation(id, -id, id * 2);
      mesh.setMatrixAt(id, matrix);
      setOccupied(mesh, id, true);
    }
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, reference(mesh));
  });

  it('keeps bounds local under transformed parents', () => {
    const mesh = fixture(1);
    setOccupied(mesh, 0, true);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(5, 6, 7));
    const parent = new Object3D();
    parent.position.set(100, 200, 300);
    parent.scale.set(-2, 3, 4);
    parent.updateMatrixWorld();
    mesh.matrixWorld.copy(parent.matrixWorld);
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, reference(mesh));
  });

  it('reads buffer matrices independently of getter overrides', () => {
    const mesh = fixture(1);
    setOccupied(mesh, 0, true);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(3, 4, 5));
    const expected = reference(mesh);
    mesh.getMatrixAt = function (): Matrix4 {
      throw new Error('Bounding box computation must read the matrix buffer directly');
    };
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, expected);
  });

  it('reads activity from the availability array, independently of getter overrides', () => {
    const mesh = fixture(3);
    for (let id = 0; id < 3; id++) {
      mesh.setMatrixAt(id, new Matrix4().makeTranslation(id * 10, 0, 0));
      setOccupied(mesh, id, id !== 1);
    }
    const expected = reference(mesh);
    mesh.getActiveAt = function (): boolean {
      throw new Error('Bounding box computation must read the availability array directly');
    };
    mesh.computeBoundingBox();
    expectBox(mesh.boundingBox!, expected);
  });
});

function referenceSphere(mesh: InstancedMesh2): Sphere {
  const result = new Sphere();
  const geometrySphere = mesh.geometry.boundingSphere!;
  if (geometrySphere.isEmpty()) return result;
  const matrix = new Matrix4();
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAt(id)) continue;
    const elements = mesh.getMatrixAt(id, matrix).elements;
    const source = geometrySphere.center;
    const center = new Vector3(
      elements[0] * source.x + elements[4] * source.y + elements[8] * source.z + elements[12],
      elements[1] * source.x + elements[5] * source.y + elements[9] * source.z + elements[13],
      elements[2] * source.x + elements[6] * source.y + elements[10] * source.z + elements[14]
    );
    const sx = Math.hypot(elements[0], elements[1], elements[2]);
    const sy = Math.hypot(elements[4], elements[5], elements[6]);
    const sz = Math.hypot(elements[8], elements[9], elements[10]);
    result.union(new Sphere(center, geometrySphere.radius * Math.max(sx, sy, sz)));
  }
  return result;
}

function expectSphere(actual: Sphere, expected: Sphere): void {
  if (expected.isEmpty()) {
    expect(actual.isEmpty()).toBe(true);
    return;
  }
  expect(actual.center.distanceTo(expected.center)).toBeLessThan(1e-9);
  expect(actual.radius).toBeCloseTo(expected.radius, 9);
}

describe('computeBoundingSphere', () => {
  it.each([new Vector3(), new Vector3(1e-12, 0, 0), new Vector3(0, 2, 0), new Vector3(0, 0, -3)])(
    'transforms the geometry sphere center %j with sparse, hidden and reused IDs', (center) => {
      const mesh = fixture(33);
      mesh.geometry.boundingSphere = new Sphere(center, 2);
      const geometryBefore = mesh.geometry.boundingSphere.clone();
      for (let id = 0; id < 33; id++) {
        mesh.setMatrixAt(id, new Matrix4().compose(new Vector3(id * 3, -id, id % 7),
          new Quaternion().setFromEuler(new Euler(id * 0.2, id * 0.3, 0.7)), new Vector3(-2, id % 5, 0.5)));
        setOccupied(mesh, id, id % 3 !== 0);
        if (mesh.getActiveAt(id)) mesh.setVisibilityAt(id, false);
      }
      mesh.computeBoundingSphere();
      expectSphere(mesh.boundingSphere!, referenceSphere(mesh));
      expect(mesh.geometry.boundingSphere).toEqual(geometryBefore);
      setOccupied(mesh, 32, false);
      mesh.computeBoundingSphere();
      expectSphere(mesh.boundingSphere!, referenceSphere(mesh));
      mesh.setMatrixAt(32, new Matrix4().makeTranslation(1000, 0, 0));
      setOccupied(mesh, 32, true);
      mesh.computeBoundingSphere();
      expectSphere(mesh.boundingSphere!, referenceSphere(mesh));
    }
  );

  it.each([0, 4])('resets existing bounds with no active instances (range %s)', (count) => {
    const mesh = fixture(count);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(), 2);
    const target = mesh.boundingSphere = new Sphere(new Vector3(5, 6, 7), 10);
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere).toBe(target);
    expect(target.isEmpty()).toBe(true);
  });

  it('keeps empty geometry empty even under a zero scale and computes missing geometry bounds', () => {
    const mesh = fixture(1);
    mesh.geometry.boundingSphere = new Sphere();
    setOccupied(mesh, 0, true);
    mesh.setMatrixAt(0, new Matrix4().makeScale(0, 0, 0));
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere!.isEmpty()).toBe(true);
    mesh.geometry.setAttribute('position', new Float32BufferAttribute([-1, 0, 0, 1, 0, 0], 3));
    mesh.geometry.boundingSphere = null;
    mesh.computeBoundingSphere();
    expect(mesh.geometry.boundingSphere!.radius).toBe(1);
    expect(mesh.boundingSphere!.radius).toBe(0);
  });

  it.each([new Vector3(), new Vector3(2, -3, 4)])('keeps bounds local under transformed parents for center %j', (center) => {
    const mesh = fixture(1);
    mesh.geometry.boundingSphere = new Sphere(center, 2);
    setOccupied(mesh, 0, true);
    mesh.matrixWorld.makeScale(-2, 3, 4).setPosition(100, 200, 300);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(3, 4, 5));
    mesh.computeBoundingSphere();
    expectSphere(mesh.boundingSphere!, referenceSphere(mesh));
  });

  it('reads matrices and activity from the buffers, independently of getter overrides', () => {
    const mesh = fixture(3);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(1, 0, 0), 1);
    for (let id = 0; id < 3; id++) {
      mesh.setMatrixAt(id, new Matrix4().makeRotationZ(id).setPosition(id * 5, 0, 0));
      setOccupied(mesh, id, id !== 1);
    }
    const expected = referenceSphere(mesh);
    mesh.getMatrixAt = function (): Matrix4 {
      throw new Error('Bounding sphere computation must read the matrix buffer directly');
    };
    mesh.getActiveAt = function (): boolean {
      throw new Error('Bounding sphere computation must read the availability array directly');
    };
    mesh.computeBoundingSphere();
    expectSphere(mesh.boundingSphere!, expected);
  });

  it('keeps an enclosing sphere and takes a containing one exactly', () => {
    const mesh = fixture(4);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(), 2);
    const scales = [1, 0.5, 3, 0.25];
    for (let id = 0; id < 4; id++) {
      mesh.setMatrixAt(id, new Matrix4().makeScale(scales[id], scales[id], scales[id]).setPosition(1, 2, 3));
      setOccupied(mesh, id, true);
    }
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere).toEqual(new Sphere(new Vector3(1, 2, 3), 6));
  });

  it('keeps an infinite instance sphere infinite', () => {
    const mesh = fixture(3);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(), 1);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeScale(Infinity, 1, 1).setPosition(4, 5, 6));
    mesh.setMatrixAt(2, new Matrix4().makeTranslation(-7, 0, 0));
    for (let id = 0; id < 3; id++) setOccupied(mesh, id, true);
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere).toEqual(new Sphere(new Vector3(4, 5, 6), Infinity));
  });

  it('joins instance spheres whose squared distance overflows', () => {
    const mesh = fixture(2);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(1e200, 0, 0), 0);
    mesh.setMatrixAt(0, new Matrix4());
    mesh.setMatrixAt(1, new Matrix4().makeScale(-1, 1, 1));
    setOccupied(mesh, 0, true);
    setOccupied(mesh, 1, true);
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere).toEqual(new Sphere(new Vector3(0, 0, 0), 1e200));
  });

  it.each([[1, 0.1], [0.1, 1]])('keeps or takes the containing sphere when the squared distance overflows (scales %s, %s)', (first, second) => {
    const mesh = fixture(2);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(1e200, 0, 0), 5e200);
    mesh.setMatrixAt(0, new Matrix4().makeScale(first, first, first));
    mesh.setMatrixAt(1, new Matrix4().makeScale(second, second, second));
    setOccupied(mesh, 0, true);
    setOccupied(mesh, 1, true);
    mesh.computeBoundingSphere();
    expect(mesh.boundingSphere).toEqual(new Sphere(new Vector3(1e200, 0, 0), 5e200));
  });
});

describe('bounds with generic Vector3 fields', () => {
  it('computes the same bounds after a Vector3 field held undefined, as three.js does on WebGPU', () => {
    const mesh = fixture(64);
    mesh.geometry.boundingSphere = new Sphere(new Vector3(1, -2, 3), 2);
    for (let id = 0; id < 64; id++) {
      mesh.setMatrixAt(id, new Matrix4().compose(new Vector3(id, -id % 7, id % 5),
        new Quaternion().setFromEuler(new Euler(id * 0.3, id * 0.1, 0.2)), new Vector3(id % 2 === 0 ? -1 : 2, 0.5, 3)));
      setOccupied(mesh, id, id % 4 !== 0);
    }
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    const box = mesh.boundingBox!.clone();
    const sphere = mesh.boundingSphere!.clone();
    const generic = new Vector3();
    (generic as unknown as { x: unknown }).x = undefined;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    expect(mesh.boundingBox).toEqual(box);
    expect(mesh.boundingSphere).toEqual(sphere);
    expectBox(mesh.boundingBox!, reference(mesh));
  });
});
