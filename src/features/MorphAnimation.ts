import type { Box3, BufferGeometry, Sphere } from 'three';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { MorphAnimationBake } from '../core/MorphAnimationBake.js';
import { MorphBounds } from '../core/MorphBounds.js';
import {
  fadeRowOffset, getFadeWeight, getFramePosition, getInnerFadeWeight, getRowFirstFrame, nestedRecordSize, oldestRowOffset, playbackRowSize, previousRowOffset
} from '../utils/animationRecords.js';
import { getGeometryBoundingBox, getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /** @internal Writes `count` weights of the shape an instance shows into `out`. */
    writeMorphWeights(id: number, out: number[], count: number): void;
    /** @internal Builds the vertex frames of a level geometry for the owner's morph bake. */
    prepareMorphFrames(geometry: BufferGeometry): void;
    /** @internal Geometry box of the owner joined with every vertex frame of its morph bake. Reused. */
    getMorphCullingBox(): Box3;
    /** @internal Geometry sphere of the owner joined with every vertex frame of its morph bake. Reused. */
    getMorphCullingSphere(): Sphere;
  }
}

const _fadeWeights: number[] = [];
const _oldestWeights: number[] = [];

InstancedMesh2.prototype.writeMorphWeights = function (this: InstancedMesh2, id, out, count) {
  const owner = this._instanceOwner;
  const records = owner._animationBuffer as InstanceBuffer;
  const offset = id * records.itemSize;
  const clock = Math.fround(owner._animationTime);

  writeRowWeights(owner, records.array, offset, id, clock, out, count);
  if (records.itemSize !== playbackRowSize) {
    blendFadeWeights(owner, records, offset, id, clock, out, count);
  }
};

InstancedMesh2.prototype.prepareMorphFrames = function (this: InstancedMesh2, geometry) {
  this._instanceOwner._morphBake?.prepareVertexFrames(geometry);
};

InstancedMesh2.prototype.getMorphCullingBox = function (this: InstancedMesh2) {
  return getMorphBounds(this._instanceOwner).box;
};

InstancedMesh2.prototype.getMorphCullingSphere = function (this: InstancedMesh2) {
  return getMorphBounds(this._instanceOwner).sphere;
};

function writeCapturedWeights(owner: InstancedMesh2, id: number, out: number[], count: number): void {
  const buffer = owner._morphBuffer;

  if (buffer === null) {
    for (let i = 0; i < count; i++) {
      out[i] = 0;
    }

    return;
  }

  const stored = owner._morphCount;
  const array = buffer.array;
  const start = id * buffer.itemSize;

  for (let i = 0; i < count; i++) {
    out[i] = i < stored ? array[start + i] : 0;
  }
}

function writeRowWeights(owner: InstancedMesh2, record: Float32Array, offset: number, id: number, clock: number, out: number[], count: number): void {
  const code = record[offset];

  if (code < 0) {
    writeCapturedWeights(owner, id, out, count);
    return;
  }

  const bake = owner._morphBake as MorphAnimationBake;
  const weights = bake.weights;
  const targetCount = bake.targetCount;
  const position = getFramePosition(record, offset, clock);
  const frame = Math.min(Math.floor(position), record[offset + 1] - 1);
  const weight = position - frame;
  const first = (getRowFirstFrame(code) + frame) * targetCount;

  for (let i = 0; i < count; i++) {
    out[i] = i < targetCount ? weights[first + i] * (1 - weight) + weights[first + targetCount + i] * weight : 0;
  }
}

function blendFadeWeights(owner: InstancedMesh2, records: InstanceBuffer, offset: number, id: number, clock: number, out: number[], count: number): void {
  const record = records.array;
  const weight = getFadeWeight(record, offset + fadeRowOffset, clock);

  if (weight >= 1) return;

  writeRowWeights(owner, record, offset + previousRowOffset, id, clock, _fadeWeights, count);
  if (records.itemSize === nestedRecordSize) {
    blendOldestWeights(owner, record, offset, id, clock, count);
  }

  for (let i = 0; i < count; i++) {
    out[i] = _fadeWeights[i] * (1 - weight) + out[i] * weight;
  }
}

function blendOldestWeights(owner: InstancedMesh2, record: Float32Array, offset: number, id: number, clock: number, count: number): void {
  const weight = getInnerFadeWeight(record, offset + fadeRowOffset, clock);

  if (weight >= 1) return;

  writeRowWeights(owner, record, offset + oldestRowOffset, id, clock, _oldestWeights, count);
  for (let i = 0; i < count; i++) {
    _fadeWeights[i] = _oldestWeights[i] * (1 - weight) + _fadeWeights[i] * weight;
  }
}

function getMorphBounds(owner: InstancedMesh2): MorphBounds {
  const bounds = owner._morphBounds ??= new MorphBounds();
  const geometry = owner.geometry;

  if (geometry.morphAttributes.position === undefined) {
    bounds.box.copy(getGeometryBoundingBox(geometry));
    bounds.sphere.copy(getGeometryBoundingSphere(geometry));
    bounds.frames = null;
    return bounds;
  }

  const frames = (owner._morphBake as MorphAnimationBake).getVertexFrames(geometry);

  if (frames === bounds.frames && frames.version === bounds.version) return bounds;

  bounds.box.copy(getGeometryBoundingBox(geometry)).union(frames.box);
  bounds.sphere.copy(getGeometryBoundingSphere(geometry)).union(frames.sphere);
  bounds.frames = frames;
  bounds.version = frames.version;
  return bounds;
}
