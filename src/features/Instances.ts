import { InstancedEntity } from '../core/InstancedEntity.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { writeStoppedRecord } from '../utils/animationRecords.js';
import { writeIdentityRows } from '../utils/matrixArray.js';
import { decomposeTRSFromArray } from '../utils/decomposeTRS.js';
import type { MeshEntityCallback, UpdateEntityCallback } from '../core/InstancedEntity.js';
import './Capacity.js';
import './LOD.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /** Updates the TRS of every active instance and commits the matrices. Nested updates and structural changes are unsupported. */
    updateInstances(onUpdate: MeshEntityCallback<this>): this;
    /** Updates the TRS of every active instance and commits only the positions. Nested updates and structural changes are unsupported. */
    updateInstancesPosition(onUpdate: MeshEntityCallback<this>): this;
    /** Adds identity instances, reusing freed IDs before growing. Not reentrant. */
    addInstances(count: number, onCreation?: MeshEntityCallback<this>): this;
    /** Removes occupied IDs without moving surviving instances. */
    removeInstances(...ids: number[]): this;
    /** Removes all instances, keeping capacity and buffers. */
    clearInstances(): this;
    /** @internal */ ensureEntities(start?: number): this;
    /** @internal */ initializeInstance(id: number, onCreation?: UpdateEntityCallback): void;
    /** @internal */ prepareTempInstance(index: number): InstancedEntity;
    /** @internal */ resetInstance(instance: InstancedEntity): InstancedEntity;
  }
}

InstancedMesh2.prototype.updateInstances = function (this: InstancedMesh2, onUpdate) {
  const owner = this._lodOwner;
  if (owner !== null) {
    owner.updateInstances(onUpdate);
    return this;
  }

  const end = this._instanceIdEnd;
  const instances = this.instances;
  let instance: InstancedEntity;

  for (let id = 0; id < end; id++) {
    if (!this.getActiveAt(id)) continue;

    if (instances) {
      instance = instances[id];
    } else {
      instance = this._tempInstance;
      instance._assignId(id);
      decomposeTRSFromArray(this._matrixBuffer.array, id, instance.position, instance.quaternion, instance.scale);
    }

    onUpdate(instance, id);

    instance.updateMatrix();
  }

  return this;
};

InstancedMesh2.prototype.updateInstancesPosition = function (this: InstancedMesh2, onUpdate) {
  const owner = this._lodOwner;
  if (owner !== null) {
    owner.updateInstancesPosition(onUpdate);
    return this;
  }

  const end = this._instanceIdEnd;
  const instances = this.instances;
  let instance: InstancedEntity;

  for (let id = 0; id < end; id++) {
    if (!this.getActiveAt(id)) continue;

    if (instances) {
      instance = instances[id];
    } else {
      instance = this._tempInstance;
      instance._assignId(id);
      decomposeTRSFromArray(this._matrixBuffer.array, id, instance.position, instance.quaternion, instance.scale);
    }

    onUpdate(instance, id);

    instance.updateMatrixPosition();
  }

  return this;
};

InstancedMesh2.prototype.addInstances = function (this: InstancedMesh2, count, onCreation) {
  this.assertNotLODLevel();
  if (count <= 0) return this;

  const freeIds = this._freeIds;
  const freeIdsUsed = Math.min(freeIds.length, count);
  const freeIdsEnd = freeIds.length - freeIdsUsed;
  let start = this._instanceIdEnd;
  for (let i = freeIds.length - 1; i >= freeIdsEnd; i--) {
    const id = freeIds[i];
    if (id >= start) {
      start = id + 1;
    }
  }
  const end = start + count - freeIdsUsed;
  this.ensureInstanceIdEnd(end);

  for (let i = freeIds.length - 1; i >= freeIdsEnd; i--) {
    this.initializeInstance(freeIds[i], onCreation);
  }
  freeIds.length = freeIdsEnd;

  for (let id = start; id < end; id++) {
    this.initializeInstance(id, onCreation);
  }

  return this;
};

InstancedMesh2.prototype.removeInstances = function (this: InstancedMesh2, ...ids) {
  this.assertNotLODLevel();
  const freeIds = this._freeIds;
  const bvh = this._bvh;

  for (let i = 0, l = ids.length; i < l; i++) {
    const id = ids[i];
    if (id < this._instanceIdEnd && this.getActiveAt(id)) {
      this.setActiveAt(id, false);
      freeIds.push(id);
      if (bvh !== null) {
        bvh.delete(id);
      }

      this._activeInstanceCount--;
    }
  }

  let lastId = this._instanceIdEnd - 1;
  while (lastId > -1 && !this.getActiveAt(lastId)) {
    lastId--;
  }

  this._instanceIdEnd = lastId + 1;

  return this;
};

InstancedMesh2.prototype.clearInstances = function (this: InstancedMesh2) {
  this.assertNotLODLevel();
  const availabilityArray = this._availabilityArray;
  const end = this._instanceIdEnd * 2;
  for (let offset = 1; offset < end; offset += 2) {
    availabilityArray[offset] = false;
  }

  this._activeInstanceCount = 0;
  this._instanceIdEnd = 0;
  this.count = 0;
  this._indexBuffer.version++;
  this._selectionVersion++;
  this._freeIds.length = 0;

  this.boundingBox = null;
  this.boundingSphere = null;

  const bvh = this._bvh;
  if (bvh !== null) {
    bvh.clear();
  }

  this.resetLODCounts();

  return this;
};

InstancedMesh2.prototype.ensureEntities = function (this: InstancedMesh2, start = 0) {
  const end = this._instanceIdEnd;

  if (!this.instances) {
    this.instances = new Array(end);
  } else if (this.instances.length < end) {
    this.instances.length = end;
  } else {
    return this;
  }

  // TODO we can also revert this for and put 'break' instead of 'continue' but no it's memory consecutive
  const instances = this.instances;
  for (let i = start; i < end; i++) {
    if ((instances[i] as InstancedEntity | undefined) !== undefined) continue;
    instances[i] = new InstancedEntity(this, i, this.allowsEuler);
  }

  return this;
};

InstancedMesh2.prototype.initializeInstance = function (this: InstancedMesh2, id, onCreation) {
  this._adapter.resetInstance(id);
  this.resetLODInstance(id);
  const bones = this._posesAllocated ? this._boneBuffer : null;
  if (bones !== null) {
    writeIdentityRows(bones.array, id * bones.itemSize, (id + 1) * bones.itemSize);
    bones.markDirty(id);
  }
  const morphs = this._morphBuffer;
  if (morphs !== null) {
    morphs.array.fill(0, id * morphs.itemSize, (id + 1) * morphs.itemSize);
    morphs.markDirty(id);
  }
  const uniforms = this._uniformBuffer;
  if (uniforms !== null) {
    uniforms.array.fill(0, id * uniforms.itemSize, (id + 1) * uniforms.itemSize);
    uniforms.markDirty(id);
  }

  const records = this._animationBuffer;

  if (records !== null) {
    writeStoppedRecord(records.array, id * records.itemSize, records.itemSize);
    records.markDirty(id);
  }
  const colors = this._colorBuffer;
  if (colors !== null) {
    const array = colors.array;
    const offset = id * 4;
    array[offset] = 1;
    array[offset + 1] = 1;
    array[offset + 2] = 1;
    array[offset + 3] = 1;
    colors.markDirty(id);
  }
  this._activeInstanceCount++; // TODO this can be calculated once
  this.setActiveAndVisibilityAt(id, true);
  const instance = this.instances ? this.resetInstance(this.instances[id]) : this.prepareTempInstance(id);

  if (onCreation) {
    onCreation(instance, id);
    instance.updateMatrix();
  } else {
    instance.initializeMatrix();
  }

  const bvh = this._bvh;
  if (bvh !== null) {
    bvh.insert(id);
  }
};

InstancedMesh2.prototype.prepareTempInstance = function (this: InstancedMesh2, index) {
  const instance = this._tempInstance;
  instance._assignId(index);
  return this.resetInstance(instance);
};

InstancedMesh2.prototype.resetInstance = function (this: InstancedMesh2, instance) {
  instance.position.set(0, 0, 0);
  instance.scale.set(1, 1, 1);
  instance.quaternion.identity(); // TODO check euler order
  instance.userData = null;
  return instance;
};
