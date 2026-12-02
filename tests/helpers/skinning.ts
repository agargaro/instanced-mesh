import { expect } from 'vitest';
import { Bone, BoxGeometry, Float32BufferAttribute, Matrix4, Object3D, Skeleton, SkinnedMesh, Sphere, Uint16BufferAttribute, Vector3 } from 'three';
import type { Box3, BufferGeometry, Intersection, Raycaster } from 'three';
import type { InstancedMesh2 } from '../../src/index.js';

export interface Rig {
  armature: Object3D;
  root: Bone;
  mid: Bone;
  tip: Bone;
  /** Bones in hierarchy order, independent of the skeleton order. */
  chain: Bone[];
  skeleton: Skeleton;
}

/** Three-bone chain along y (root at y = -1, mid at 0, tip at 1) under an armature; `order` lists chain indices in skeleton order. */
export function createRig(order: readonly number[] = [0, 1, 2], transformedArmature = false, boneCount = 3): Rig {
  const armature = new Object3D();
  if (transformedArmature) {
    armature.position.set(0.3, -0.2, 0.1);
    armature.rotation.set(0.2, -0.4, 0.3);
    armature.scale.set(1.5, 0.8, 1.2);
  }
  const chain: Bone[] = [];
  let parent: Object3D = armature;
  for (let i = 0; i < boneCount; i++) {
    const bone = new Bone();
    bone.name = i < 3 ? ['root', 'mid', 'tip'][i] : `bone${i}`;
    bone.position.y = i === 0 ? -1 : 1;
    parent.add(bone);
    chain.push(bone);
    parent = bone;
  }
  armature.updateMatrixWorld(true);
  const skeleton = new Skeleton(boneCount === 3 ? order.map((i) => chain[i]) : chain);
  return { armature, root: chain[0], mid: chain[1], tip: chain[2], chain, skeleton };
}

/** Box strip from y = -1 to 1 blending root/mid on the lower half and mid/tip on the upper half of `rig`. */
export function createSkinnedGeometry(rig: Rig, width = 0.2, weightScale = 1): BoxGeometry {
  const geometry = new BoxGeometry(width, 2, width, 1, 4, 1);
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    const s = position.getY(i) + 1;
    const lower = Math.min(Math.floor(s), 1);
    const f = s - lower;
    indices[i * 4] = rig.skeleton.bones.indexOf(rig.chain[lower]);
    indices[i * 4 + 1] = rig.skeleton.bones.indexOf(rig.chain[lower + 1]);
    weights[i * 4] = (1 - f) * weightScale;
    weights[i * 4 + 1] = f * weightScale;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

export function identityPose(boneCount = 3): Float32Array {
  const result = new Float32Array(boneCount * 16);
  for (let i = 0; i < boneCount; i++) new Matrix4().toArray(result, i * 16);
  return result;
}

/** The pose an instance shows, in the `Skeleton.boneMatrices` layout. */
export function poseAt(mesh: InstancedMesh2, id: number): Float32Array {
  const skeleton = mesh.skeleton;
  if (skeleton === null) throw new Error('Missing skeleton');
  return mesh.getBoneMatricesAt(id, new Float32Array(skeleton.bones.length * 16));
}

/** Every element within `tolerance`, relative to the expected magnitude when it exceeds 1. */
export function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 1e-5): void {
  expect(actual.length).toBe(expected.length);
  let worst = 0;
  let index = -1;
  for (let i = 0; i < expected.length; i++) {
    const error = Math.abs(actual[i] - expected[i]) / Math.max(1, Math.abs(expected[i]));
    if (error > worst) {
      worst = error;
      index = i;
    }
  }
  expect(worst, `element ${index}: ${String(actual[index])} vs ${String(expected[index])}`).toBeLessThanOrEqual(tolerance);
}

/**
 * Skeleton whose bones carry the given bone matrices as `matrixWorld`, with identity inverses: `SkinnedMesh.applyBoneTransform`
 * reads `bones[i].matrixWorld · boneInverses[i]`, not `boneMatrices`.
 */
export function poseSkeleton(boneMatrices: Float32Array): Skeleton {
  const bones: Bone[] = [];
  const inverses: Matrix4[] = [];
  for (let i = 0; i < boneMatrices.length / 16; i++) {
    const bone = new Bone();
    bone.matrixWorld.fromArray(boneMatrices, i * 16);
    bones.push(bone);
    inverses.push(new Matrix4());
  }
  return new Skeleton(bones, inverses);
}

/** Vertices skinned by `SkinnedMesh.getVertexPosition` with the given bone matrices and bind matrices (pose space by default). */
export function skinnedVertices(geometry: BufferGeometry, boneMatrices: Float32Array, bindMatrix = new Matrix4(), bindMatrixInverse = new Matrix4()): Vector3[] {
  const reference = new SkinnedMesh(geometry);
  reference.skeleton = poseSkeleton(boneMatrices);
  reference.bindMatrix.copy(bindMatrix);
  reference.bindMatrixInverse.copy(bindMatrixInverse);
  const result: Vector3[] = [];
  for (let i = 0, l = geometry.getAttribute('position').count; i < l; i++) result.push(reference.getVertexPosition(i, new Vector3()));
  return result;
}

export function expectBoxClose(actual: Box3 | null, expected: Box3, tolerance = 1e-4): void {
  expect(actual).not.toBeNull();
  expectClose([...(actual as Box3).min.toArray(), ...(actual as Box3).max.toArray()], [...expected.min.toArray(), ...expected.max.toArray()], tolerance);
}

export function expectContains(box: Box3 | null, points: readonly Vector3[], tolerance = 1e-4): void {
  expect(box).not.toBeNull();
  const expanded = (box as Box3).clone().expandByScalar(tolerance);
  expect(points.filter((point) => !expanded.containsPoint(point))).toEqual([]);
}

/** Local and world matrices and TRS of every bone, to check that a call leaves the bones untouched. */
export function snapshotBones(rig: Rig): number[][] {
  return rig.chain.flatMap((bone) => [
    bone.matrix.elements.slice(), bone.matrixWorld.elements.slice(), bone.position.toArray(), bone.quaternion.toArray(), bone.scale.toArray()
  ]);
}

/** Hit of an instance: world-space distance and point. */
export interface InstanceHit { id: number; distance: number; point: number[] }

/**
 * Reference of skinned raycasting: per active visible instance, `Ray.intersectSphere` in instance space with the sphere of
 * `skinBoundingBox` through `bindMatrixInverse`, the hit moved back by `matrixWorld · instanceMatrix`, within `near`/`far`.
 * Sorted by distance and ID.
 */
export function skinSphereHits(mesh: InstancedMesh2, raycaster: Raycaster): InstanceHit[] {
  const local = (mesh.skinBoundingBox as Box3).clone().applyMatrix4(mesh.bindMatrixInverse).getBoundingSphere(new Sphere());
  const hits: InstanceHit[] = [];

  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    const world = new Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
    const ray = raycaster.ray.clone().applyMatrix4(world.clone().invert());
    const point = ray.intersectSphere(local, new Vector3());
    if (point === null) continue;
    point.applyMatrix4(world);
    const distance = raycaster.ray.origin.distanceTo(point);
    if (distance >= raycaster.near && distance <= raycaster.far) hits.push({ id, distance, point: point.toArray() });
  }

  return sortInstanceHits(hits);
}

/** `mesh.raycast` hits, which belong to the mesh and carry no face. Sorted by distance and ID. */
export function raycastHits(mesh: InstancedMesh2, raycaster: Raycaster): InstanceHit[] {
  const hits: Intersection[] = [];

  mesh.raycast(raycaster, hits);
  for (const hit of hits) {
    expect(hit.object).toBe(mesh);
    expect(hit.face).toBeUndefined();
  }
  return sortInstanceHits(hits.map((hit) => ({ id: hit.instanceId as number, distance: hit.distance, point: hit.point.toArray() })));
}

/** Compares `mesh.raycast` with `skinSphereHits`; returns the hit count. */
export function expectSkinSphereHits(mesh: InstancedMesh2, raycaster: Raycaster, tolerance = 1e-4): number {
  const actual = raycastHits(mesh, raycaster);
  const expected = skinSphereHits(mesh, raycaster);

  expect(actual.map((hit) => hit.id)).toEqual(expected.map((hit) => hit.id));
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(actual[i].distance - expected[i].distance)).toBeLessThanOrEqual(tolerance);
    expectClose(actual[i].point, expected[i].point, tolerance);
  }
  return expected.length;
}

/**
 * Every hit of the posed geometry has a hit of the same instance: the sphere contains the pose. From outside the sphere the hit is
 * its entry, never farther than the geometry; from inside it is the exit.
 */
export function expectSpheresContain(mesh: InstancedMesh2, raycaster: Raycaster, geometryHits: ReadonlyArray<{ id: number; distance: number }>): void {
  const sphereHits = raycastHits(mesh, raycaster);
  const local = (mesh.skinBoundingBox as Box3).clone().applyMatrix4(mesh.bindMatrixInverse).getBoundingSphere(new Sphere());

  for (const hit of geometryHits) {
    const sphere = sphereHits.find((candidate) => candidate.id === hit.id);
    expect(sphere, `instance ${String(hit.id)} hit by the geometry but not by its sphere`).toBeDefined();
    const world = new Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(hit.id, new Matrix4()));
    const inside = local.containsPoint(raycaster.ray.origin.clone().applyMatrix4(world.invert()));
    if (!inside) expect((sphere as InstanceHit).distance).toBeLessThanOrEqual(hit.distance + 1e-4);
  }
}

function sortInstanceHits(hits: InstanceHit[]): InstanceHit[] {
  return hits.sort((a, b) => a.distance - b.distance || a.id - b.id);
}
