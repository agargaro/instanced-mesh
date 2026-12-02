import { Mesh } from 'three';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { writeStoppedRecord } from '../utils/animationRecords.js';
import './MorphAnimation.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /** Copies the `morphTargetInfluences` of `object` into an instance, as `InstancedMesh.setMorphAt`. The first call fixes the weight count. */
    setMorphAt(id: number, object: Mesh): void;
    /**
     * Writes the weights an instance shows into `object.morphTargetInfluences`, as `InstancedMesh.getMorphAt`.
     * @returns `object`, or without it a temporary mesh valid until the next call.
     */
    getMorphAt(id: number, object?: Mesh): Mesh;
  }
}

const noInfluences: number[] = [];
const _tempMesh = new Mesh();
_tempMesh.morphTargetInfluences = [];

InstancedMesh2.prototype.setMorphAt = function (this: InstancedMesh2, id, object) {
  const influences = object.morphTargetInfluences ?? noInfluences;
  const owner = this._instanceOwner;
  let buffer = owner._morphBuffer;
  if (buffer === null) {
    if (influences.length === 0) throw new RangeError('The first setMorphAt requires morph target influences.');
    buffer = createMorphBuffer(owner, influences.length);
  }
  const count = owner._morphCount;
  const length = influences.length;
  const array = buffer.array;
  const start = id * buffer.itemSize;
  for (let i = 0; i < count; i++) {
    array[start + i] = i < length ? influences[i] : 0;
  }

  buffer.markDirty(id);
  if (owner._morphBake !== null) {
    stopMorphPlayback(owner, id);
  }
};

InstancedMesh2.prototype.getMorphAt = function (this: InstancedMesh2, id, object = _tempMesh) {
  const owner = this._instanceOwner;
  const bake = owner._morphBake;

  if (bake !== null) return getShownMorph(this, id, object, Math.max(owner._morphCount, bake.targetCount));

  const buffer = owner._morphBuffer;
  if (buffer === null) throw new Error('Call setMorphAt before getMorphAt.');
  const count = owner._morphCount;
  let influences = object.morphTargetInfluences;
  if (influences === undefined) {
    influences = object.morphTargetInfluences = new Array<number>(count);
  } else if (object === _tempMesh) {
    influences.length = count;
  }

  const array = buffer.array;
  const start = id * buffer.itemSize;
  for (let i = 0, l = influences.length; i < l; i++) {
    influences[i] = i < count ? array[start + i] : 0;
  }

  return object;
};

function getShownMorph(mesh: InstancedMesh2, id: number, object: Mesh, count: number): Mesh {
  let influences = object.morphTargetInfluences;

  if (influences === undefined) {
    influences = object.morphTargetInfluences = new Array<number>(count);
  } else if (object === _tempMesh) {
    influences.length = count;
  }

  mesh.writeMorphWeights(id, influences, influences.length);
  return object;
}

function stopMorphPlayback(owner: InstancedMesh2, id: number): void {
  const records = owner._animationBuffer as InstanceBuffer;

  writeStoppedRecord(records.array, id * records.itemSize, records.itemSize);
  records.markDirty(id);
}

function createMorphBuffer(owner: InstancedMesh2, count: number): InstanceBuffer {
  const buffer = new InstanceBuffer(Math.ceil(count / 4) * 4, owner._capacity);
  owner._morphCount = count;
  const objects = owner._LODInfo?.objects ?? null;
  if (objects === null) {
    owner._morphBuffer = buffer;
    owner._adapter.invalidateShader();
    return buffer;
  }
  for (let i = 0, l = objects.length; i < l; i++) {
    objects[i]._morphBuffer = buffer;
    objects[i]._adapter.invalidateShader();
  }
  return buffer;
}
