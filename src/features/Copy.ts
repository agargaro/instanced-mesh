import type { BufferGeometry, Euler, Material } from 'three';
import type { InstancedEntity } from '../core/InstancedEntity.js';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { InstancedMesh2Params } from '../core/InstancedMesh2.js';
import type { LODInfo } from '../core/LODInfo.js';
import { MorphBounds } from '../core/MorphBounds.js';
import { SkinBounds } from '../core/SkinBounds.js';
import './Capacity.js';
import './Instances.js';
import './LOD.js';
import './MorphAnimation.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Returns a new mesh holding a copy of this one, as `copy`.
     * @param recursive Whether children other than LOD levels are cloned.
     */
    clone(recursive?: boolean): this;
    /** @internal Validates a copy from `source` and releases what this mesh owned. */
    prepareCopy(source: InstancedMesh2): void;
    /** @internal After `Mesh.copy`, copies everything else of `source`. */
    copyInstancesFrom(source: InstancedMesh2, recursive: boolean): void;
  }
}

const levelMessage = 'A LOD level cannot be cloned or copied, nor be the target of a copy: clone or copy its owner.';
const noLevels: readonly InstancedMesh2[] = [];

type InstancedMesh2Constructor = new (geometry: BufferGeometry, material: Material | Material[], options: InstancedMesh2Params) => InstancedMesh2;

InstancedMesh2.prototype.clone = function (this: InstancedMesh2, recursive) {
  if (this._lodOwner !== null) throw new Error(levelMessage);
  const Constructor = this.constructor as InstancedMesh2Constructor;
  const clone = new Constructor(this.geometry, this.material, {
    capacity: this._capacity, maxCapacity: this.maxCapacity, allowsEuler: this.allowsEuler, createEntityArray: this.createEntityArray,
    useDistanceForLOD: this.useDistanceForLOD
  });

  return clone.copy(this, recursive);
} as InstancedMesh2['clone'];

InstancedMesh2.prototype.prepareCopy = function (this: InstancedMesh2, source) {
  if (this._lodOwner !== null || source._lodOwner !== null) throw new Error(levelMessage);
  if (!hasConstructionOptions(this, source)) {
    throw new Error('copy requires a mesh with the same construction options (maxCapacity, allowsEuler, createEntityArray, useDistanceForLOD): use clone().');
  }

  this.releaseLODLevels();
  this.bvh = null;
  this.clearInstances();
  releaseBuffers(this);
  releaseSkin(this);
};

InstancedMesh2.prototype.copyInstancesFrom = function (this: InstancedMesh2, source, recursive) {
  this.resizeCapacity(source._capacity);
  copyInstances(this, source);
  copyAvailability(this._availabilityArray, source._availabilityArray, this._freeIds, source._freeIds);
  copyData(this, source);
  copySkin(this, source);
  copySettings(this, source);
  if (this.createEntityArray) {
    copyEntities(this, source);
  }

  this.copyLODFrom(source);
  copyChildren(this, source, recursive);
  resetHistory(this);
  this._adapter.invalidateShader();
  this._selectionVersion++;
};

function hasConstructionOptions(mesh: InstancedMesh2, source: InstancedMesh2): boolean {
  return mesh.maxCapacity === source.maxCapacity && mesh.allowsEuler === source.allowsEuler
    && mesh.createEntityArray === source.createEntityArray && mesh.useDistanceForLOD === source.useDistanceForLOD;
}

function releaseBuffers(mesh: InstancedMesh2): void {
  disposeBuffer(mesh._colorBuffer);
  disposeBuffer(mesh._boneBuffer);
  disposeBuffer(mesh._morphBuffer);
  disposeBuffer(mesh._uniformBuffer);
  disposeBuffer(mesh._animationBuffer);
  mesh._colorBuffer = null;
  mesh._boneBuffer = null;
  mesh._morphBuffer = null;
  mesh._uniformBuffer = null;
  mesh._animationBuffer = null;
  mesh._uniformLayout = null;
  mesh._morphCount = 0;
  mesh._posesAllocated = false;
}

function releaseSkin(mesh: InstancedMesh2): void {
  const ref = mesh._bakeOwnerRef;

  if (ref !== null) {
    (mesh._skeletalBake ?? mesh._morphBake)?._owners.delete(ref);
  }

  mesh._skeleton = null;
  mesh._bindMatrices = null;
  mesh._skinBounds = null;
  mesh._skeletalBake = null;
  mesh._morphBake = null;
  mesh._morphBounds = null;
  mesh._bakedBoundsFrames = 0;
  mesh._builtSkinInfluences = 0;
}

function disposeBuffer(buffer: InstanceBuffer | null): void {
  if (buffer !== null) {
    buffer.adapter.dispose();
  }
}

function copyInstances(mesh: InstancedMesh2, source: InstancedMesh2): void {
  const matrices = mesh._matrixBuffer;

  copyArray(matrices, source._matrixBuffer);
  matrices.partialUpdate = source._matrixBuffer.partialUpdate;
  matrices.markAllDirty();
  mesh._instanceIdEnd = source._instanceIdEnd;
  mesh._activeInstanceCount = source._activeInstanceCount;
  mesh._indexBuffer.copy(source._indexBuffer);
  mesh.count = source.count;
}

function copyAvailability(availability: boolean[], sourceAvailability: boolean[], freeIds: number[], sourceFreeIds: number[]): void {
  for (let i = 0, l = availability.length; i < l; i++) {
    availability[i] = sourceAvailability[i];
  }

  for (let i = 0, l = sourceFreeIds.length; i < l; i++) {
    freeIds.push(sourceFreeIds[i]);
  }
}

function copyData(mesh: InstancedMesh2, source: InstancedMesh2): void {
  const capacity = mesh._capacity;
  const bones = source._boneBuffer;

  mesh._colorBuffer = copyBuffer(source._colorBuffer, capacity);
  mesh._boneBuffer = bones === null ? null : copyBuffer(bones, source._posesAllocated ? capacity : 0);
  mesh._morphBuffer = copyBuffer(source._morphBuffer, capacity);
  mesh._uniformBuffer = copyBuffer(source._uniformBuffer, capacity);
  mesh._animationBuffer = copyBuffer(source._animationBuffer, capacity);
  mesh._uniformLayout = source._uniformLayout;
  mesh._morphCount = source._morphCount;
  mesh._posesAllocated = source._posesAllocated;
}

function copyBuffer(source: InstanceBuffer | null, capacity: number): InstanceBuffer | null {
  if (source === null) return null;
  const buffer = new InstanceBuffer(source.itemSize, capacity);

  copyArray(buffer, source);
  buffer.partialUpdate = source.partialUpdate;
  return buffer;
}

function copyArray(target: InstanceBuffer, source: InstanceBuffer): void {
  target.array.set(source.array);
}

function copySkin(mesh: InstancedMesh2, source: InstancedMesh2): void {
  const bounds = source._skinBounds;

  mesh._skeleton = source._skeleton;
  mesh._skeletalBake = source._skeletalBake;
  mesh._morphBake = source._morphBake;
  mesh._bakedBoundsFrames = source._bakedBoundsFrames;
  mesh._bakeOwnerRef ??= new WeakRef(mesh);
  (source._skeletalBake ?? source._morphBake)?._owners.add(mesh._bakeOwnerRef);
  if (source._morphBounds !== null) {
    mesh._morphBounds = copyMorphBounds(source._morphBounds);
  }

  if (source._bindMatrices !== null) {
    mesh.bindMatrix.copy(source.bindMatrix);
    mesh.bindMatrixInverse.copy(source.bindMatrixInverse);
  }

  if (bounds !== null) {
    mesh._skinBounds = copySkinBounds(bounds);
  }
}

function copySkinBounds(source: SkinBounds): SkinBounds {
  const bounds = new SkinBounds();

  bounds.box.copy(source.box);
  bounds.culling.copy(source.culling);
  bounds.cullingSphere.copy(source.cullingSphere);
  bounds.fixed = source.fixed;
  bounds.bakeHighPrecision = source.bakeHighPrecision;
  return bounds;
}

function copyMorphBounds(source: MorphBounds): MorphBounds {
  const bounds = new MorphBounds();

  bounds.box.copy(source.box);
  bounds.sphere.copy(source.sphere);
  return bounds;
}

function copySettings(mesh: InstancedMesh2, source: InstancedMesh2): void {
  mesh._sortObjects = source._sortObjects;
  mesh._perObjectFrustumCulled = source._perObjectFrustumCulled;
  mesh.autoFrustumCulling = source.autoFrustumCulling;
  mesh.autoUpdateBVH = source.autoUpdateBVH;
  mesh.onFrustumEnter = source.onFrustumEnter;
  mesh._animationTime = source._animationTime;
  mesh._interpolateFrames = source._interpolateFrames;
  mesh.boundingBox = source.boundingBox === null ? null : source.boundingBox.clone();
  mesh.boundingSphere = source.boundingSphere === null ? null : source.boundingSphere.clone();
}

function copyEntities(mesh: InstancedMesh2, source: InstancedMesh2): void {
  mesh.ensureEntities();
  const entities = mesh.instances as InstancedEntity[];
  const sourceEntities = source.instances as InstancedEntity[];

  for (let id = 0, end = mesh._instanceIdEnd; id < end; id++) {
    const entity = mesh.resetInstance(entities[id]);

    if (mesh.getActiveAt(id)) {
      copyTransform(entity, sourceEntities[id]);
    }
  }
}

function copyTransform(entity: InstancedEntity, source: InstancedEntity): void {
  const rotation = entity.rotation;
  const quaternion = entity.quaternion;
  const sourceQuaternion = source.quaternion;

  entity.position.copy(source.position);
  entity.scale.copy(source.scale);
  if (rotation === null) {
    quaternion.copy(sourceQuaternion);
    return;
  }

  rotation.copy(source.rotation as Euler);
  quaternion._x = sourceQuaternion._x;
  quaternion._y = sourceQuaternion._y;
  quaternion._z = sourceQuaternion._z;
  quaternion._w = sourceQuaternion._w;
}

function copyChildren(mesh: InstancedMesh2, source: InstancedMesh2, recursive: boolean): void {
  const sourceInfo = source._LODInfo;
  const sourceLevels = sourceInfo === null ? noLevels : sourceInfo.objects;
  const levels = sourceInfo === null ? noLevels : (mesh._LODInfo as LODInfo).objects;
  const children = source.children;

  for (let i = 0, l = children.length; i < l; i++) {
    const child = children[i];
    const index = sourceLevels.indexOf(child as InstancedMesh2);

    if (index > 0) {
      mesh.add(levels[index]);
    } else if (recursive) {
      mesh.add(child.clone());
    }
  }
}

function resetHistory(mesh: InstancedMesh2): void {
  const adapter = mesh._adapter;

  for (let id = 0, end = mesh._instanceIdEnd; id < end; id++) {
    if (mesh.getActiveAt(id)) {
      adapter.resetInstance(id);
    }
  }
}
