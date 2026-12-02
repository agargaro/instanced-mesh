import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimationClip, Box3, BoxGeometry, Color, Group, Matrix4, Mesh, MeshBasicMaterial, Quaternion, QuaternionKeyframeTrack, Scene, Sphere, Vector3, Vector4 } from 'three';
import type { BufferGeometry, Material } from 'three';
import { InstancedMesh2, SkeletalAnimationBake } from '../../src/index.js';
import type { InstanceUniformLocation, InstanceUniformType, InstancedMesh2Params, LODRenderList } from '../../src/index.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { createRig, createSkinnedGeometry } from '../helpers/skinning.js';

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material | SkeletalAnimationBake> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) mesh.dispose();
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function track<T extends BufferGeometry | Material | SkeletalAnimationBake>(resource: T): T {
  resources.push(resource);
  return resource;
}

function create(options: InstancedMesh2Params = {}, geometry: BufferGeometry = track(new BoxGeometry())): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, track(new MeshBasicMaterial()), options);
  meshes.push(mesh);
  return mesh;
}

function adopt<T extends InstancedMesh2>(mesh: T): T {
  meshes.push(mesh);
  return mesh;
}

function matrixOf(id: number): Matrix4 {
  return new Matrix4().compose(new Vector3(id, id * 0.5 - 2, -id), new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0.2).normalize(), id * 0.7),
    new Vector3(1 + id * 0.1, id % 2 === 0 ? 0.5 : -0.8, 1.2));
}

function activeIds(mesh: InstancedMesh2): number[] {
  const ids: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAt(id)) ids.push(id);
  return ids;
}

/** Five instances with matrices, colors, opacities, morph weights and uniforms; ID 1 removed (free), ID 3 hidden, ID 4 removed too. */
function populated(options: InstancedMesh2Params = {}): InstancedMesh2 {
  const geometry = track(new BoxGeometry());
  geometry.morphAttributes.position = [geometry.getAttribute('position').clone(), geometry.getAttribute('position').clone()];
  const mesh = create({ capacity: 8, ...options }, geometry);
  mesh.addInstances(6);
  const { offset, tint, strength } = mesh.initUniformsPerInstance({ vertex: { offset: 'vec3' }, fragment: { tint: 'vec4', strength: 'float' } });
  const morph = new Mesh();
  for (let id = 0; id < 6; id++) {
    mesh.setMatrixAt(id, matrixOf(id));
    mesh.setColorAt(id, new Color(id / 6, 1 - id / 6, 0.5));
    mesh.setOpacityAt(id, 0.2 + id * 0.1);
    morph.morphTargetInfluences = [id * 0.1, 1 - id * 0.1];
    mesh.setMorphAt(id, morph);
    mesh.setUniformAt(id, offset, new Vector3(id, -id, 0.5));
    mesh.setUniformAt(id, tint, new Vector4(id, 2, 3, 4));
    mesh.setUniformAt(id, strength, id * 2);
  }
  mesh.removeInstances(1, 4);
  mesh.setVisibilityAt(3, false);
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}

/** Location of a uniform of `mesh`: its layout entry, as `initUniformsPerInstance` returns it; `null` without uniforms. */
function uniformOf<T extends InstanceUniformType>(mesh: InstancedMesh2, name: string, _type: T): InstanceUniformLocation<T> | null {
  return (mesh._uniformLayout?.entries.get(name) ?? null) as InstanceUniformLocation<T> | null;
}

/** Every per-instance value readable through the public API, by ID over the used range. */
function snapshot(mesh: InstancedMesh2): unknown[] {
  const result: unknown[] = [mesh.capacity, mesh.instancesCount, activeIds(mesh)];
  const offset = uniformOf(mesh, 'offset', 'vec3');
  const tint = uniformOf(mesh, 'tint', 'vec4');
  const strength = uniformOf(mesh, 'strength', 'float');
  for (const id of activeIds(mesh)) {
    result.push({
      id,
      matrix: mesh.getMatrixAt(id, new Matrix4()).elements,
      visible: mesh.getVisibilityAt(id),
      color: mesh.getColorAt(id, new Color()).toArray(),
      opacity: mesh.getOpacityAt(id),
      morph: mesh.morphBuffer === null ? null : Array.from(mesh.getMorphAt(id).morphTargetInfluences ?? []),
      offset: offset === null ? null : mesh.getUniformAt(id, offset, new Vector3()).toArray(),
      tint: tint === null ? null : mesh.getUniformAt(id, tint, new Vector4()).toArray(),
      strength: strength === null ? null : mesh.getUniformAt(id, strength)
    });
  }
  return result;
}

describe('clone', () => {
  it('copies every instance, its data, free IDs, bounds and draw selection', () => {
    const source = populated();
    source.count = 2;
    source._indexBuffer.array.set([3, 0]);
    const clone = adopt(source.clone());
    expect(clone).toBeInstanceOf(InstancedMesh2);
    expect(clone).not.toBe(source);
    expect(snapshot(clone)).toEqual(snapshot(source));
    expect(clone._instanceIdEnd).toBe(source._instanceIdEnd);
    expect(clone.boundingBox).toEqual(source.boundingBox);
    expect(clone.boundingBox).not.toBe(source.boundingBox);
    expect(clone.boundingSphere).toEqual(source.boundingSphere);
    expect(clone.boundingSphere).not.toBe(source.boundingSphere);
    expect(clone.count).toBe(2);
    expect(Array.from(clone._indexBuffer.array.subarray(0, 2))).toEqual([3, 0]);
    expect(clone.geometry).toBe(source.geometry);
    expect(clone.material).toBe(source.material);
    expect(clone.uniformsBuffer).not.toBe(source.uniformsBuffer);
    expect(clone._uniformLayout).toBe(source._uniformLayout);
    // Free IDs are reused in the same order by both meshes.
    const reused = (mesh: InstancedMesh2): number[] => {
      const ids: number[] = [];
      mesh.addInstances(3, (_instance, id) => ids.push(id));
      return ids;
    };
    expect(reused(clone)).toEqual(reused(source));
  });

  it('keeps the construction options, Object3D state and settings, and draws white without data', () => {
    const source = create({ capacity: 3, maxCapacity: 40, allowsEuler: true, useDistanceForLOD: false });
    source.addInstances(2);
    source.name = 'crowd';
    source.position.set(1, 2, 3);
    source.userData = { level: 2 };
    source.sortObjects = true;
    source.perObjectFrustumCulled = false;
    source.autoFrustumCulling = false;
    source.autoUpdateBVH = false;
    source.onFrustumEnter = () => true;
    source._matrixBuffer.partialUpdate = false;
    const clone = adopt(source.clone());
    expect([clone.capacity, clone.maxCapacity, clone.allowsEuler, clone.createEntityArray, clone.useDistanceForLOD]).toEqual([3, 40, true, false, false]);
    expect([clone.name, clone.position.toArray(), clone.userData]).toEqual(['crowd', [1, 2, 3], { level: 2 }]);
    expect(clone.userData).not.toBe(source.userData);
    expect([clone.sortObjects, clone.perObjectFrustumCulled, clone.autoFrustumCulling, clone.autoUpdateBVH]).toEqual([true, false, false, false]);
    expect(clone.onFrustumEnter).toBe(source.onFrustumEnter);
    expect(clone.matricesBuffer.partialUpdate).toBe(false);
    expect([clone.colorsBuffer, clone.morphBuffer, clone.uniformsBuffer, clone.bonesBuffer, clone.animationsBuffer]).toEqual([null, null, null, null, null]);
    expect(clone.getColorAt(1, new Color()).toArray()).toEqual([1, 1, 1]);
  });

  it('clones empty meshes and meshes filled to capacity', () => {
    const empty = create();
    const emptyClone = adopt(empty.clone());
    expect([emptyClone.capacity, emptyClone.instancesCount, emptyClone._instanceIdEnd, emptyClone.count]).toEqual([0, 0, 0, 0]);
    expect(emptyClone.boundingSphere).toBeNull();
    const full = create({ capacity: 4, maxCapacity: 4 });
    full.addInstances(4, (instance, id) => instance.position.set(id, 0, 0));
    const fullClone = adopt(full.clone());
    expect(snapshot(fullClone)).toEqual(snapshot(full));
    expect(() => fullClone.addInstances(1)).toThrow(RangeError);
  });

  it('is independent of its source in both directions', () => {
    const source = populated();
    const before = snapshot(source);
    const clone = adopt(source.clone());
    clone.setMatrixAt(0, new Matrix4().makeTranslation(9, 9, 9));
    clone.setColorAt(2, 'red');
    clone.setOpacityAt(2, 0.9);
    const strength = uniformOf(source, 'strength', 'float');
    if (strength === null) throw new Error('Missing uniform location');
    clone.setUniformAt(2, strength, 99);
    expect(clone.getUniformAt(2, strength)).toBe(99);
    const morph = new Mesh();
    morph.morphTargetInfluences = [0.7, 0.7];
    clone.setMorphAt(5, morph);
    clone.setVisibilityAt(5, false);
    clone.removeInstances(0);
    clone.addInstances(20);
    clone.resizeCapacity(100);
    expect(snapshot(source)).toEqual(before);
    expect(source.capacity).toBe(8);
    const cloneState = snapshot(clone);
    source.setColorAt(3, 'blue');
    source.clearInstances();
    source.dispose();
    expect(snapshot(clone)).toEqual(cloneState);
    expect(clone.capacity).toBe(100);
  });

  it('gives persistent entities new objects with the transform of the source entities, without entity data', () => {
    const source = create({ capacity: 4, createEntityArray: true, allowsEuler: true });
    source.addInstances(3, (instance, id) => {
      instance.position.set(id, 1, 2);
      instance.rotation?.set(0.1 * id, 0.2, 0.3, 'YXZ');
      instance.scale.set(1, 2, id + 1);
    });
    const sourceEntities = source.instances ?? [];
    sourceEntities[1].userData = { name: 'b' };
    (sourceEntities[1] as unknown as { speed: number }).speed = 3;
    const clone = adopt(source.clone());
    const entities = clone.instances ?? [];
    expect(entities).toHaveLength(3);
    for (let id = 0; id < 3; id++) {
      expect(entities[id]).not.toBe(sourceEntities[id]);
      expect(entities[id].mesh).toBe(clone);
      expect(entities[id].id).toBe(id);
      expect(entities[id].position.toArray()).toEqual(sourceEntities[id].position.toArray());
      expect(entities[id].quaternion.toArray()).toEqual(sourceEntities[id].quaternion.toArray());
      expect(entities[id].scale.toArray()).toEqual(sourceEntities[id].scale.toArray());
      expect(entities[id].rotation?.toArray()).toEqual(sourceEntities[id].rotation?.toArray());
    }
    expect(entities[1].userData).toBeNull();
    expect('speed' in entities[1]).toBe(false);
    entities[0].position.x = 50;
    entities[0].updateMatrix();
    expect(source.getMatrixAt(0, new Matrix4()).elements[12]).toBe(0);
    const temporary = create();
    temporary.addInstances(2);
    expect(adopt(temporary.clone()).instances).toBeNull();
  });

  it('copies the quaternions of entities without Euler rotations and resets the entities of free IDs', () => {
    const source = create({ capacity: 4, createEntityArray: true });
    source.addInstances(3, (instance, id) => {
      instance.position.set(id, 0, 0);
      instance.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), id + 0.5);
      instance.updateMatrix();
    });
    source.removeInstances(1);
    const target = create({ capacity: 4, createEntityArray: true });
    target.addInstances(3, (instance) => {
      instance.position.set(7, 7, 7);
    });
    for (const entity of target.instances ?? []) entity.userData = { stale: true };
    target.copy(source);
    const entities = target.instances ?? [];
    const sourceEntities = source.instances ?? [];
    for (const id of [0, 2]) {
      expect(entities[id].rotation).toBeNull();
      expect(entities[id].quaternion.toArray()).toEqual(sourceEntities[id].quaternion.toArray());
      expect(entities[id].position.toArray()).toEqual(sourceEntities[id].position.toArray());
    }
    expect(entities[1].position.toArray()).toEqual([0, 0, 0]);
    expect(entities[1].userData).toBeNull();
    expect(target.getActiveAt(1)).toBe(false);
  });

  it('rebuilds the LOD levels linked to the clone, kept also without recursion, and clones other children only with recursion', () => {
    const source = create({ capacity: 4 });
    source.addInstances(3, (instance, id) => instance.position.set(0, 0, -id * 50));
    source.setColorAt(0, 'red');
    const near = track(new BoxGeometry(0.5, 0.5, 0.5));
    const far = track(new BoxGeometry(0.2, 0.2, 0.2));
    const nearMaterial = track(new MeshBasicMaterial({ transparent: true }));
    source.addLOD(near, nearMaterial, 20, 0.1, { interpolateFrames: false });
    source.addLOD(far, track(new MeshBasicMaterial()), 60);
    source.addShadowLOD(far, 10);
    source.addShadowLOD(track(new BoxGeometry(0.1, 0.1, 0.1)), 80, 0.2);
    const child = new Group();
    child.name = 'child';
    const levels = source.LODInfo?.objects ?? [];
    source.add(child);
    source.add(levels[1]);
    levels[2].sortObjects = true;
    levels[2].receiveShadow = true;
    for (const recursive of [true, false]) {
      const clone = adopt(source.clone(recursive));
      const info = clone.LODInfo;
      if (info === null || info.render === null || info.shadowRender === null) throw new Error('Missing LOD lists');
      const sourceInfo = source.LODInfo;
      if (sourceInfo === null || sourceInfo.render === null || sourceInfo.shadowRender === null) throw new Error('Missing source LOD lists');
      expect(info.objects).toHaveLength(sourceInfo.objects.length);
      expect(info.objects[0]).toBe(clone);
      for (let i = 1; i < info.objects.length; i++) {
        const level = info.objects[i];
        const sourceLevel = sourceInfo.objects[i];
        expect(level).not.toBe(sourceLevel);
        expect(level._lodOwner).toBe(clone);
        expect(level.parent).toBe(clone);
        expect(level.geometry).toBe(sourceLevel.geometry);
        expect(level.material).toBe(sourceLevel.material);
        expect([level.interpolateFrames, level.sortObjects, level.castShadow, level.receiveShadow, level.renderOrder])
          .toEqual([sourceLevel.interpolateFrames, sourceLevel.sortObjects, sourceLevel.castShadow, sourceLevel.receiveShadow, sourceLevel.renderOrder]);
        expect(level.matricesBuffer).toBe(clone.matricesBuffer);
        expect(level.colorsBuffer).toBe(clone.colorsBuffer);
      }
      const describeList = (list: LODRenderList, objects: readonly InstancedMesh2[]): unknown[] => list.levels.map((level) => [level.metric, level.hysteresis, objects.indexOf(level.object)]);
      expect(describeList(info.render, info.objects)).toEqual(describeList(sourceInfo.render, sourceInfo.objects));
      expect(describeList(info.shadowRender, info.objects)).toEqual(describeList(sourceInfo.shadowRender, sourceInfo.objects));
      /** Children in order: names, and levels by their index in the LOD objects. */
      const names = (owner: InstancedMesh2): unknown[] => owner.children.map((entry) => entry.name !== '' ? entry.name : owner.LODInfo?.objects.indexOf(entry as InstancedMesh2));
      if (recursive) {
        expect(names(clone)).toEqual(names(source));
        expect(clone.children.find((entry) => entry.name === 'child')).not.toBe(child);
      } else {
        expect(clone.children.some((entry) => entry.name === 'child')).toBe(false);
        expect(clone.children).toHaveLength(info.objects.length - 1);
      }
    }
  });

  it('shares the skeleton and the bake and copies bind matrices, the fixed skin box, poses and playback', () => {
    const rig = createRig();
    const source = create({ capacity: 4 }, track(createSkinnedGeometry(rig)));
    source.addInstances(2);
    const bindMatrix = new Matrix4().makeTranslation(0.5, 0, 0);
    source.initSkeleton(rig.skeleton, true, bindMatrix);
    source.bindMode = 'detached';
    rig.mid.rotation.z = 0.6;
    source.setBonesAt(1);
    const bake = track(new SkeletalAnimationBake(rig.skeleton));
    bake.addClip(new AnimationClip('bend', 1, [new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0.5, 0.866])]), 4, rig.armature);
    source.setSkinBoundingBox(new Box3(new Vector3(-2, -2, -2), new Vector3(2, 2, 2)));
    source.setAnimationBake(bake, true);
    source.playAnimationAt(0, 0, 0.25, 2);
    source.animationTime = 0.5;
    source.interpolateFrames = false;
    source.updateMatrixWorld();
    const clone = adopt(source.clone());
    expect(clone.skeleton).toBe(rig.skeleton);
    expect(clone.animationBake).toBe(bake);
    expect(clone.animationCrossFade).toBe(true);
    expect([clone.animationTime, clone.interpolateFrames, clone.bindMode]).toEqual([0.5, false, 'detached']);
    expect(clone.bindMatrix.elements).toEqual(source.bindMatrix.elements);
    expect(clone.bindMatrixInverse.elements).toEqual(source.bindMatrixInverse.elements);
    expect(clone.bindMatrix).not.toBe(source.bindMatrix);
    expect(clone.skinBoundingBox).toEqual(source.skinBoundingBox);
    expect(clone.skinBoundingBox).not.toBe(source.skinBoundingBox);
    expect(Array.from(clone._boneBuffer?.array ?? [])).toEqual(Array.from(source._boneBuffer?.array ?? [0]));
    expect(clone.bonesBuffer).not.toBe(source.bonesBuffer);
    expect(Array.from(clone._animationBuffer?.array ?? [])).toEqual(Array.from(source._animationBuffer?.array ?? [0]));
    for (const id of [0, 1]) {
      expect(clone.getAnimationClipAt(id)).toBe(source.getAnimationClipAt(id));
      expect(clone.getBoneMatricesAt(id, new Float32Array(48))).toEqual(source.getBoneMatricesAt(id, new Float32Array(48)));
    }
    // A fixed box stays fixed: computing the bake bounds again does not expand it.
    clone.setAnimationBake(bake, false);
    expect(clone.skinBoundingBox).toEqual(source.skinBoundingBox);
  });

  it('keeps pose storage empty until the first captured pose of the clone', () => {
    const rig = createRig();
    const source = create({ capacity: 4 }, track(createSkinnedGeometry(rig)));
    source.addInstances(2);
    source.initSkeleton(rig.skeleton);
    const clone = adopt(source.clone());
    expect(clone.skeleton).toBe(rig.skeleton);
    expect(clone.bonesBuffer).toBeNull();
    expect(clone._boneBuffer?.array).toHaveLength(0);
    expect(clone._boneBuffer).not.toBe(source._boneBuffer);
    expect(clone.getBoneMatricesAt(1, new Float32Array(48))).toEqual(source.getBoneMatricesAt(1, new Float32Array(48)));
    rig.mid.rotation.z = 0.4;
    clone.setBonesAt(1);
    expect(clone.bonesBuffer).not.toBeNull();
    expect(source.bonesBuffer).toBeNull();
  });

  it('has no BVH, also when the source has one', () => {
    const source = create({ capacity: 4 });
    source.addInstances(3, (instance, id) => instance.position.set(id * 3, 0, 0));
    source.computeBVH({ margin: 1 });
    const clone = adopt(source.clone());
    expect(activeIds(clone)).toEqual([0, 1, 2]);
    expect(clone.bvh).toBeNull();
    expect(source.bvh).not.toBeNull();
  });

  it('is used when a parent is cloned', () => {
    const source = populated();
    const scene = new Scene();
    scene.add(source);
    const cloned = scene.clone();
    const clone = adopt(cloned.children[0] as InstancedMesh2);
    expect(clone).toBeInstanceOf(InstancedMesh2);
    expect(clone).not.toBe(source);
    expect(snapshot(clone)).toEqual(snapshot(source));
  });

  it('rejects LOD levels', () => {
    const source = create({ capacity: 2 });
    source.addInstances(1);
    source.addLOD(track(new BoxGeometry(0.5, 0.5, 0.5)), track(new MeshBasicMaterial()), 10);
    const level = source.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    expect(() => level.clone()).toThrow('LOD level');
    expect(source.children).toHaveLength(1);
  });
});

describe('copy', () => {
  it('replaces the whole instance state of the target and releases what it owned', () => {
    const source = populated();
    const target = create({ capacity: 2 });
    target.addInstances(2);
    target.setColorAt(0, 'red');
    target.initUniformsPerInstance({ fragment: { other: 'mat4' } });
    target.addLOD(track(new BoxGeometry(0.5, 0.5, 0.5)), track(new MeshBasicMaterial()), 10);
    target.computeBVH();
    const level = target.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    const levelDispose = vi.spyOn(level, 'dispose');
    const invalidate = vi.spyOn(target._adapter, 'invalidateShader');
    expect(target.copy(source)).toBe(target);
    expect(snapshot(target)).toEqual(snapshot(source));
    expect(target.bvh).toBeNull();
    expect(target.LODInfo).toBeNull();
    expect(level.parent).toBeNull();
    expect(levelDispose).toHaveBeenCalledOnce();
    expect(target._uniformLayout?.entries.has('other')).toBe(false);
    expect(target._uniformLayout).toBe(source._uniformLayout);
    const tint = uniformOf(source, 'tint', 'vec4');
    expect(invalidate).toHaveBeenCalled();
    expect(target.copy(target)).toBe(target);
    expect(snapshot(target)).toEqual(snapshot(source));
    if (tint === null) throw new Error('Missing uniform location');
    target.setUniformAt(2, tint, new Vector4(-1, -2, -3, -4));
    expect(target.getUniformAt(2, tint, new Vector4())).toEqual(new Vector4(-1, -2, -3, -4));
    expect(source.getUniformAt(2, tint, new Vector4())).toEqual(new Vector4(2, 2, 3, 4));
  });

  it('removes data the source does not have', () => {
    const source = create({ capacity: 2 });
    source.addInstances(1);
    const target = populated();
    target.copy(source);
    expect([target.colorsBuffer, target.morphBuffer, target.uniformsBuffer]).toEqual([null, null, null]);
    expect(snapshot(target)).toEqual(snapshot(source));
    expect(target.boundingSphere).toBeNull();
    expect(target._uniformLayout).toBeNull();
  });

  it('rejects LOD levels and other construction options', () => {
    const source = create({ capacity: 2 });
    source.addInstances(1);
    source.addLOD(track(new BoxGeometry(0.5, 0.5, 0.5)), track(new MeshBasicMaterial()), 10);
    const level = source.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    const target = create();
    expect(() => target.copy(level)).toThrow('LOD level');
    expect(() => level.copy(target)).toThrow('LOD level');
    for (const options of [{ maxCapacity: 10 }, { allowsEuler: true }, { createEntityArray: true }, { useDistanceForLOD: false }] as InstancedMesh2Params[]) {
      expect(() => create(options).copy(source), JSON.stringify(options)).toThrow('construction options');
    }
    expect(target.LODInfo).toBeNull();
    expect(target.instancesCount).toBe(0);
  });

  it('keeps a sphere computed by the source as a copy', () => {
    const source = populated();
    const target = create();
    target.copy(source);
    expect(target.boundingSphere).toEqual(source.boundingSphere);
    expect(target.boundingSphere).toBeInstanceOf(Sphere);
    expect(target.boundingBox).toBeInstanceOf(Box3);
  });
});
