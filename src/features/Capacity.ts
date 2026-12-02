import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { writeStoppedRecords } from '../utils/animationRecords.js';
import { writeIdentityRows } from '../utils/matrixArray.js';
import './LOD.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    ensureCapacity(capacity: number): void;
    resizeCapacity(capacity: number): this;
    /** @internal */ ensureInstanceIdEnd(count: number): void;
    /** @internal */ removeFreeIdsOutsideCapacity(capacity: number): void;
  }
}

InstancedMesh2.prototype.ensureCapacity = function (this: InstancedMesh2, capacity) {
  if (capacity <= this._capacity) return;
  if (capacity > this.maxCapacity) throw new RangeError('Adding instances exceeds maxCapacity.');

  if (this._capacity === 0) {
    this.resizeCapacity(Math.min(this.maxCapacity, Math.max(1000, capacity)));
    return;
  }

  let newCapacity = this._capacity + (this._capacity >> 1) + 512;

  while (newCapacity < capacity) {
    newCapacity += (newCapacity >> 1) + 512;
  }

  newCapacity = Math.min(newCapacity, this.maxCapacity);

  this.resizeCapacity(newCapacity);
};

InstancedMesh2.prototype.resizeCapacity = function (this: InstancedMesh2, capacity) {
  const owner = this._lodOwner;
  if (owner !== null) {
    owner.resizeCapacity(capacity);
    return this;
  }

  const previous = this._capacity;
  if (capacity === previous) return this;

  if (!Number.isSafeInteger(capacity) || capacity < this._instanceIdEnd || capacity > this.maxCapacity) {
    throw new RangeError('Capacity must contain all occupied IDs and stay within maxCapacity.');
  }

  const bones = this._posesAllocated ? this._boneBuffer : null;
  const morphs = this._morphBuffer;
  const uniforms = this._uniformBuffer;
  const records = this._animationBuffer;
  if (capacity > previous) {
    this._matrixBuffer.adapter.getArrayLength(capacity);
    records?.adapter.getArrayLength(capacity);
    bones?.adapter.getArrayLength(capacity);
    morphs?.adapter.getArrayLength(capacity);
    uniforms?.adapter.getArrayLength(capacity);
  }

  this._availabilityArray.length = capacity * 2;

  if (capacity > previous) {
    this._availabilityArray.fill(false, previous * 2);
    this._matrixBuffer.increaseCapacity(capacity);
    this._indexBuffer.increaseCapacity(capacity);
    this._colorBuffer?.increaseCapacity(capacity).fill(1, previous * 4, capacity * 4);
    if (bones !== null) {
      const start = bones.array.length;
      writeIdentityRows(bones.increaseCapacity(capacity), start, bones.array.length);
    }
    morphs?.increaseCapacity(capacity);
    uniforms?.increaseCapacity(capacity).fill(0, previous * uniforms.itemSize, capacity * uniforms.itemSize);
    if (records !== null) {
      const itemSize = records.itemSize;

      writeStoppedRecords(records.increaseCapacity(capacity), previous * itemSize, records.array.length, itemSize);
    }
  }

  if (capacity < previous) {
    this._matrixBuffer.decreaseCapacity(capacity);
    this._indexBuffer.decreaseCapacity(capacity);
    this._colorBuffer?.decreaseCapacity(capacity);
    bones?.decreaseCapacity(capacity);
    morphs?.decreaseCapacity(capacity);
    uniforms?.decreaseCapacity(capacity);
    records?.decreaseCapacity(capacity);
    this.removeFreeIdsOutsideCapacity(capacity);
  }

  const bvh = this._bvh;
  if (bvh !== null) {
    bvh.resizeNodes(capacity);
  }

  this._capacity = capacity;

  this.resizeLODLevels(capacity);

  return this;
};

InstancedMesh2.prototype.removeFreeIdsOutsideCapacity = function (this: InstancedMesh2, capacity) {
  const freeIds = this._freeIds;
  let end = freeIds.length;
  let index = 0;

  while (index < end && freeIds[index] < capacity) {
    index++;
  }

  if (index === end) return;

  while (index < end) {
    while (index < end && freeIds[end - 1] >= capacity) {
      end--;
    }

    if (index < end) {
      freeIds[index++] = freeIds[--end];
    }

    while (index < end && freeIds[index] < capacity) {
      index++;
    }
  }

  freeIds.length = end;
};

InstancedMesh2.prototype.ensureInstanceIdEnd = function (this: InstancedMesh2, count) {
  const previous = this._instanceIdEnd;
  if (count <= previous) return;

  this.ensureCapacity(count);

  this._instanceIdEnd = count;

  if (this.createEntityArray) {
    this.ensureEntities(previous);
  }
};
