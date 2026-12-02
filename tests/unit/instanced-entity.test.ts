import { createAllocatedBuffer, createDrawIndexBuffer } from '../helpers/createAllocatedBuffer.js';
import { ownInstances } from '../helpers/ownInstances.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { describe, expect, it, vi } from 'vitest';
import { Box3, BoxGeometry, Color, Euler, Matrix4, MeshBasicMaterial, Object3D, Quaternion, Sphere, Vector3 } from 'three';
import { InstancedEntity } from '../../src/core/InstancedEntity.js';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import '../../src/features/Accessor.js';
import '../../src/features/Instances.js';
import { matrixItemSize } from '../helpers/affineRows.js';

setupBufferContext();

function fixture(useEuler = false): { owner: InstancedMesh2; entity: InstancedEntity } {
  const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, {
    _matrixBuffer: createAllocatedBuffer(matrixItemSize, 4),
    _indexBuffer: createDrawIndexBuffer(4),
    _capacity: 4,
    maxCapacity: 16,
    _colorBuffer: null,
    _LODInfo: null,
    _adapter: { invalidateShader: vi.fn() },
    _availabilityArray: [],
    instances: null,
    bvh: null,
    autoUpdateBVH: true,
    matrixWorld: new Matrix4(),
    boundingBox: null,
    boundingSphere: null
  }));
  return { owner, entity: new InstancedEntity(owner, 2, useEuler) };
}

function expectMatrix(actual: Matrix4, expected: Matrix4): void {
  for (let i = 0; i < 16; i++) expect(actual.elements[i]).toBeCloseTo(expected.elements[i], 5);
}

describe('InstancedEntity CPU contracts', () => {
  it('constructs through the public mesh entry point after renderer preparation', () => {
    const renderer = classicRenderer();
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      uninstallInstancedRenderer();
      prepareInstancedRenderer(renderer);
      const owner = new InstancedMesh2(geometry, material, { capacity: 1, allowsEuler: true });
      const entity = new InstancedEntity(owner, 0, owner.allowsEuler);
      entity.position.x = 3;
      entity.updateMatrix();
      expect(entity.mesh.getMatrixAt(entity.id, new Matrix4()).elements[12]).toBe(3);
    } finally {
      uninstallInstancedRenderer();
      geometry.dispose();
      material.dispose();
    }
  });

  it('uses the same change notification for owner matrix writes and synchronizes an existing entity', () => {
    const { owner, entity } = fixture(true);
    const instances: InstancedEntity[] = [];
    instances[entity.id] = entity;
    owner.instances = instances;
    const source = new Matrix4().compose(new Vector3(4, 5, 6), new Quaternion().setFromEuler(new Euler(0.2, -0.5, 0.4)), new Vector3(-2, 3, 4));
    const version = owner._matrixBuffer.version;
    owner.setMatrixAt(entity.id, source);
    expect(owner._matrixBuffer.version).toBe(version + 1);
    expect(entity.position).toEqual(new Vector3(4, 5, 6));
    entity.updateMatrix();
    expectMatrix(entity.mesh.getMatrixAt(entity.id, new Matrix4()), source);
  });

  it.each([false, true])('composes sparse IDs with Euler=%s, without committing helper edits', (useEuler) => {
    const { owner, entity } = fixture(useEuler);
    entity.position.set(5, -3, 2);
    entity.quaternion.setFromEuler(new Euler(0.3, -0.8, 0.4));
    entity.scale.set(-2, 3, 0.5);
    const reference = new Matrix4().compose(entity.position, entity.quaternion, entity.scale);
    const version = owner._matrixBuffer.version;
    entity.updateMatrix();
    expectMatrix(entity.mesh.getMatrixAt(entity.id, new Matrix4()), reference);
    expect(owner._matrixBuffer.array.slice(0, 2 * matrixItemSize)).toEqual(new Float32Array(2 * matrixItemSize));
    expect(owner._matrixBuffer.array.slice(3 * matrixItemSize)).toEqual(new Float32Array(matrixItemSize));
    expect(owner._matrixBuffer.version).toBe(version + 1);
    expect(entity.rotation === null).toBe(!useEuler);
    expect(entity.userData).toBeNull();
  });

  it('applies matrices after manual TRS synchronization and commits the result explicitly', () => {
    const { owner, entity } = fixture(true);
    entity.initializeMatrix();
    expectMatrix(owner.getMatrixAt(entity.id, new Matrix4()), new Matrix4());
    entity.position.set(10, 3, -4);
    entity.rotateY(0.4);
    entity.scale.set(2, 3, 4);
    entity.updateMatrix();
    const committed = owner.getMatrixAt(entity.id, new Matrix4());
    const translation = new Matrix4().makeTranslation(5, 2, 1);
    const reference = new Matrix4().compose(entity.position, entity.quaternion, entity.scale).premultiply(translation);
    expect(entity.applyMatrix4(translation)).toBe(entity);
    expectMatrix(owner.getMatrixAt(entity.id, new Matrix4()), committed);
    entity.updateMatrix();
    expectMatrix(owner.getMatrixAt(entity.id, new Matrix4()), reference);
    expect(entity.position.x).toBe(15);
  });

  it.each([[0, -3, 4], [0, 0, 4], [0, 0, 0]])('keeps the zero scales (%d, %d, %d) of the stored matrix when applying a matrix', (sx, sy, sz) => {
    const { owner, entity } = fixture(true);
    entity.position.set(1, -2, 3);
    entity.rotation!.set(0.3, -0.8, 0.4);
    entity.scale.set(sx, sy, sz);
    entity.updateMatrix();
    const transform = new Matrix4().compose(new Vector3(5, 2, 1), new Quaternion().setFromEuler(new Euler(-0.2, 0.6, 0.1)), new Vector3(2, 2, 2));
    const reference = owner.getMatrixAt(entity.id, new Matrix4()).premultiply(transform);
    entity.applyMatrix4(transform);
    expect(entity.scale.x).toBe(0);
    expect(Math.abs(entity.scale.y)).toBeCloseTo(Math.abs(sy) * 2, 5);
    expect(Math.abs(entity.scale.z)).toBeCloseTo(Math.abs(sz) * 2, 5);
    expect(new Quaternion().setFromEuler(entity.rotation!).angleTo(entity.quaternion)).toBeCloseTo(0);
    entity.updateMatrix();
    expectMatrix(owner.getMatrixAt(entity.id, new Matrix4()), reference);
  });

  it('applies the stored matrix without automatically composing pending TRS edits', () => {
    const { owner, entity } = fixture();
    entity.position.set(4, 2, 3);
    entity.updateMatrix();
    entity.position.x = 100;
    entity.applyMatrix4(new Matrix4().makeTranslation(1, 0, 0));
    expect(entity.position.x).toBe(5);
    expect(owner.getMatrixAt(entity.id, new Matrix4()).elements[12]).toBe(4);
    entity.updateMatrix();
    expect(owner.getMatrixAt(entity.id, new Matrix4()).elements[12]).toBe(5);
  });

  it('synchronizes Euler and quaternion in both directions and preserves Euler order on copy', () => {
    const { entity } = fixture(true);
    const rotation = entity.rotation!;
    rotation.set(0.2, 0.4, -0.7, 'ZYX');
    expect(entity.quaternion.angleTo(new Quaternion().setFromEuler(rotation))).toBeCloseTo(0);
    entity.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.8);
    expect(rotation.order).toBe('ZYX');
    expect(new Quaternion().setFromEuler(rotation).angleTo(entity.quaternion)).toBeCloseTo(0);
    const target = new Object3D();
    entity.copyTransformTo(target);
    expect(target.rotation.order).toBe('ZYX');
    expect(target.quaternion.angleTo(entity.quaternion)).toBeCloseTo(0);
    const plain = fixture().entity;
    plain.position.set(1, 2, 3);
    plain.copyTransformTo(target);
    expect(target.position).toEqual(plain.position);
  });

  it('updates only translation after growth and preserves bounds', () => {
    const { owner, entity } = fixture();
    entity.scale.set(-2, 3, 4);
    entity.updateMatrix();
    const previous = entity.mesh.getMatrixAt(entity.id, new Matrix4());
    const oldArray = owner._matrixBuffer.array;
    owner._matrixBuffer.increaseCapacity(8);
    const box = new Box3();
    const sphere = new Sphere();
    owner.boundingBox = box;
    owner.boundingSphere = sphere;
    const version = owner._matrixBuffer.version;
    entity.position.set(8, 9, 10);
    entity.scale.set(7, 7, 7);
    entity.updateMatrixPosition();
    expectMatrix(entity.mesh.getMatrixAt(entity.id, new Matrix4()), previous.setPosition(entity.position));
    expect(oldArray[44]).toBe(0);
    expect(owner.boundingBox).toBe(box);
    expect(owner.boundingSphere).toBe(sphere);
    expect(owner._matrixBuffer.version).toBe(version + 1);
  });

  it('writes identity without changing local TRS', () => {
    const { entity } = fixture(true);
    entity.position.set(1, 2, 3);
    entity.scale.set(4, 5, 6);
    entity.rotateX(1);
    const quaternion = entity.quaternion.clone();
    entity.initializeMatrix();
    expectMatrix(entity.mesh.getMatrixAt(entity.id, new Matrix4()), new Matrix4());
    expect(entity.position).toEqual(new Vector3(1, 2, 3));
    expect(entity.scale).toEqual(new Vector3(4, 5, 6));
    expect(entity.quaternion.equals(quaternion)).toBe(true);
  });

  it('matches Object3D local helpers and legacy world-axis rotation', () => {
    const { entity } = fixture();
    const reference = new Object3D();
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.2);
    entity.applyQuaternion(rotation).rotateX(0.4).rotateY(-0.6).rotateZ(0.3)
      .rotateOnWorldAxis(new Vector3(0, 1, 0), 0.7).translateX(2).translateY(-3).translateZ(4);
    reference.applyQuaternion(rotation).rotateX(0.4).rotateY(-0.6).rotateZ(0.3)
      .rotateOnWorldAxis(new Vector3(0, 1, 0), 0.7).translateX(2).translateY(-3).translateZ(4);
    expect(entity.position).toEqual(reference.position);
    expect(entity.quaternion.angleTo(reference.quaternion)).toBeCloseTo(0);
  });

  it('delegates state and color and reads world matrices under transformed parents', () => {
    const { owner, entity } = fixture();
    (owner as unknown as { _availabilityArray: boolean[] })._availabilityArray[entity.id * 2 + 1] = true;
    entity.visible = false;
    expect(entity.active).toBe(true);
    expect(entity.visible).toBe(false);
    entity.color = 0xff0000;
    entity.color = 0x00ff00;
    entity.color = 0xff0000;
    expect(owner._adapter.invalidateShader).toHaveBeenCalledOnce();
    const target = new Color();
    expect(owner.getColorAt(entity.id, target)).toBe(target);
    expect(target).toEqual(new Color(0xff0000));
    expect(entity.color).toEqual(target);
    entity.initializeMatrix();
    owner.matrixWorld.compose(new Vector3(4, 5, 6), new Quaternion().setFromEuler(new Euler(0, 0.5, 0)), new Vector3(-2, 3, 4));
    const world = new Matrix4();
    expect(entity.getMatrixWorld(world)).toBe(world);
    expectMatrix(world, owner.matrixWorld);
    expectMatrix(entity.getMatrix(new Matrix4()), new Matrix4());
    entity.position.x = 12;
    entity.updateMatrix();
    expectMatrix(world, owner.matrixWorld);
  });
});

describe('InstancedEntity reads into caller targets', () => {
  it('reads the committed local and world matrices into the target, without pending TRS edits', () => {
    const { owner, entity } = fixture(true);
    entity.position.set(5, -3, 2);
    entity.rotation!.set(0.3, -0.8, 0.4);
    entity.scale.set(-2, 3, 0.5);
    entity.updateMatrix();
    const local = new Matrix4().compose(entity.position, entity.quaternion, entity.scale);
    owner.matrixWorld.compose(new Vector3(1, 2, 3), new Quaternion().setFromEuler(new Euler(0.2, 0.1, -0.4)), new Vector3(2, 2, 2));
    entity.position.x = 100;
    const target = new Matrix4().set(9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9);
    expect(entity.getMatrix(target)).toBe(target);
    expectMatrix(target, local);
    const world = new Matrix4();
    expect(entity.getMatrixWorld(world)).toBe(world);
    expectMatrix(world, local.clone().premultiply(owner.matrixWorld));
  });

  it('keeps the values of two entities in two targets', () => {
    const { owner, entity } = fixture();
    const other = new InstancedEntity(owner, 1, false);
    entity.position.set(1, 0, 0);
    other.position.set(7, 0, 0);
    entity.updateMatrix();
    other.updateMatrix();
    entity.color = 0xff0000;
    other.color = 0x0000ff;
    const first = entity.getMatrix(new Matrix4());
    const second = other.getMatrix(new Matrix4());
    expect(first.elements[12]).toBe(1);
    expect(second.elements[12]).toBe(7);
    expect(first.equals(second)).toBe(false);
    const red = entity.getColor(new Color());
    const blue = other.getColor(new Color());
    expect(red).toEqual(new Color(0xff0000));
    expect(blue).toEqual(new Color(0x0000ff));
  });

  it('reads white into the target without a color buffer', () => {
    const { entity } = fixture();
    const target = new Color(0.2, 0.3, 0.4);
    expect(entity.getColor(target)).toBe(target);
    expect(target).toEqual(new Color(1, 1, 1));
  });

  it.each([false, true])('reads into targets inside updateInstances (persistent entities: %s)', (createEntityArray) => {
    const renderer = classicRenderer();
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      uninstallInstancedRenderer();
      prepareInstancedRenderer(renderer);
      const mesh = new InstancedMesh2(geometry, material, { capacity: 3, createEntityArray });
      mesh.addInstances(3, (entity, id) => entity.position.set(id * 2, 0, 0));
      const target = new Matrix4();
      const seen: number[] = [];
      mesh.updateInstances((entity) => {
        seen.push(entity.getMatrix(target).elements[12]);
      });
      expect(seen).toEqual([0, 2, 4]);
    } finally {
      uninstallInstancedRenderer();
      geometry.dispose();
      material.dispose();
    }
  });
});
