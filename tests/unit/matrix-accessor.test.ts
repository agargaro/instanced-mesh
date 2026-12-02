import { createAllocatedBuffer } from '../helpers/createAllocatedBuffer.js';
import { ownInstances } from '../helpers/ownInstances.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { describe, expect, it, vi } from 'vitest';
import { Matrix4, Quaternion, Sphere, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import '../../src/features/Accessor.js';
import { matrixItemSize, readRows, toRows, writeRows } from '../helpers/affineRows.js';

setupBufferContext();

describe('getMatrixAt', () => {
  it('copies the three stored rows with 0 0 0 1 as fourth row at sparse/boundary IDs into the caller target without fromArray', () => {
    const buffer = createAllocatedBuffer(matrixItemSize, 4);
    const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _matrixBuffer: buffer }));
    for (let index = 0; index < buffer.array.length; index++) buffer.array[index] = index * 0.125 - 3;
    const original = buffer.array.slice();
    const target = new Matrix4().set(9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9);
    for (const id of [0, 2, 3]) {
      const expected = readRows(buffer.array, id * matrixItemSize);
      const fromArray = vi.spyOn(target, 'fromArray');
      try {
        expect(owner.getMatrixAt(id, target)).toBe(target);
        expect(target.elements).toEqual(expected.elements);
        expect(fromArray).not.toHaveBeenCalled();
      } finally {
        fromArray.mockRestore();
      }
    }
    expect(buffer.array).toEqual(original);
  });

  it('reads the current array after growth and shrink instead of retaining a stale reference', () => {
    const buffer = createAllocatedBuffer(matrixItemSize, 1);
    const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _matrixBuffer: buffer }));
    const oldArray = buffer.array;
    buffer.increaseCapacity(16);
    writeRows(new Matrix4().makeTranslation(5, 6, 7), buffer.array, 15 * matrixItemSize);
    expect(owner.getMatrixAt(15, new Matrix4())).toEqual(new Matrix4().makeTranslation(5, 6, 7));
    oldArray.fill(50);
    writeRows(new Matrix4().makeScale(-2, 3, 0.5), buffer.array, 0);
    buffer.decreaseCapacity(1);
    expect(owner.getMatrixAt(0, new Matrix4())).toEqual(new Matrix4().makeScale(-2, 3, 0.5));
  });
});

describe('matrix reads used by selection', () => {
  function owner(matrices: Matrix4[]): InstancedMesh2 {
    const buffer = createAllocatedBuffer(matrixItemSize, matrices.length);
    for (let id = 0; id < matrices.length; id++) writeRows(matrices[id], buffer.array, id * matrixItemSize);
    return ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _matrixBuffer: buffer }));
  }

  const transforms = [
    new Matrix4().compose(new Vector3(1, -2, 3), new Quaternion(), new Vector3(1, 1, 1)),
    new Matrix4().compose(new Vector3(-4, 5, 0.5), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), new Vector3(-2, 3, 0.5)),
    new Matrix4().compose(new Vector3(0, 0, -9), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -1.1), new Vector3(0, 4, -1))
  ];

  it('reads positions and the largest axis scale into caller targets', () => {
    const mesh = owner(transforms);
    const target = new Vector3();
    for (let id = 0; id < transforms.length; id++) {
      const expected = new Vector3().setFromMatrixPosition(transforms[id]);
      expect(mesh.getPositionAt(id, target)).toBe(target);
      expect(target.distanceTo(expected)).toBeCloseTo(0, 5);
      expect(mesh.getMaxScaleOnAxisAt(id)).toBeCloseTo(transforms[id].getMaxScaleOnAxis(), 5);
      const position = new Vector3();
      expect(mesh.getPositionAndMaxScaleOnAxisAt(id, position)).toBeCloseTo(transforms[id].getMaxScaleOnAxis(), 5);
      expect(position.distanceTo(expected)).toBeCloseTo(0, 5);
    }
  });

  it('transforms an off-center sphere like Sphere.applyMatrix4', () => {
    const mesh = owner(transforms);
    const center = new Vector3(0.5, -1, 2);
    const sphere = new Sphere();
    for (let id = 0; id < transforms.length; id++) {
      const expected = new Sphere(center.clone(), 1.5).applyMatrix4(transforms[id]);
      mesh.applyMatrixAtToSphere(id, sphere, center, 1.5);
      expect(sphere.center.distanceTo(expected.center)).toBeCloseTo(0, 4);
      expect(sphere.radius).toBeCloseTo(expected.radius, 4);
    }
  });

  it('stores three affine rows per ID, ignores the fourth row and reads back the affine part', () => {
    const mesh = owner([new Matrix4(), new Matrix4(), new Matrix4()]);
    Object.assign(mesh, { instances: null, bvh: null });
    const affine = transforms[1].clone();
    const projective = affine.clone();
    projective.elements[3] = 0.25;
    projective.elements[7] = -1;
    projective.elements[11] = 3;
    projective.elements[15] = 2;
    const array = mesh._matrixBuffer.array;
    const before = Array.from(array);
    mesh.setMatrixAt(1, projective);
    expect(Array.from(array.subarray(matrixItemSize, 2 * matrixItemSize))).toEqual(Array.from(new Float32Array(toRows(affine))));
    expect(Array.from(array.subarray(0, matrixItemSize))).toEqual(before.slice(0, matrixItemSize));
    expect(Array.from(array.subarray(2 * matrixItemSize))).toEqual(before.slice(2 * matrixItemSize));
    const expected = new Matrix4().fromArray(Array.from(new Float32Array(affine.elements)));
    expect(mesh.getMatrixAt(1, new Matrix4()).elements).toEqual(expected.elements);
  });

  it('moves the instance in an automatically updated BVH after a matrix write', () => {
    const mesh = owner([new Matrix4(), new Matrix4()]);
    const move = vi.fn();
    Object.assign(mesh, { instances: null, bvh: { move }, autoUpdateBVH: true });
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(1, 2, 3));
    expect(move).toHaveBeenCalledExactlyOnceWith(1);
    mesh.autoUpdateBVH = false;
    mesh.setMatrixAt(1, new Matrix4());
    expect(move).toHaveBeenCalledOnce();
  });
});
