import type { Camera, Sphere } from 'three';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';
import './Skinning.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /** @internal Sorts the drawn prefix by view depth from `camera`; draws of the other direction consume it reversed. */
    sortInstances(camera: Camera, descending: boolean): void;
  }
}

const digitBits = 11;
const digitCount = 1 << digitBits;
const digitMask = digitCount - 1;
const passCount = 3;
const histograms = new Uint32Array(digitCount * passCount);
let depths = new Float32Array(0);
let depthBits = new Uint32Array(depths.buffer);
let keys = new Uint32Array(0);
let auxKeys = new Uint32Array(0);
let ids = new Uint32Array(0);
let auxIds = new Uint32Array(0);

InstancedMesh2.prototype.sortInstances = function (this: InstancedMesh2, camera, descending) {
  const buffer = this._indexBuffer;
  if (this._sortedIndexVersion === buffer.version) return;
  const count = this.count;
  if (count > 1) {
    const owner = this._instanceOwner;
    ensureScratch(count);
    writeDepths(owner, camera, owner._skinBounds !== null ? owner.getSkinCullingSphere() : getGeometryBoundingSphere(owner.geometry), buffer.array, count);
    radixSort(buffer.array, count, descending);
    buffer.version++;
  }
  buffer.reversed = descending;
  this._sortedIndexVersion = buffer.version;
};

function ensureScratch(count: number): void {
  if (count <= keys.length) return;
  depths = new Float32Array(count);
  depthBits = new Uint32Array(depths.buffer);
  keys = new Uint32Array(count);
  auxKeys = new Uint32Array(count);
  ids = new Uint32Array(count);
  auxIds = new Uint32Array(count);
}

function writeDepths(mesh: InstancedMesh2, camera: Camera, sphere: Sphere, array: Uint32Array, count: number): void {
  const matrices = mesh._matrixBuffer.array;
  const view = camera.matrixWorld.elements;
  const forwardLength = Math.sqrt(view[8] * view[8] + view[9] * view[9] + view[10] * view[10]);
  const fx = -view[8] / forwardLength, fy = -view[9] / forwardLength, fz = -view[10] / forwardLength;
  const world = mesh.matrixWorld.elements;
  const ax = world[0] * fx + world[1] * fy + world[2] * fz;
  const ay = world[4] * fx + world[5] * fy + world[6] * fz;
  const az = world[8] * fx + world[9] * fy + world[10] * fz;
  const b = (world[12] - view[12]) * fx + (world[13] - view[13]) * fy + (world[14] - view[14]) * fz;
  const center = sphere.center;
  const cx = center.x, cy = center.y, cz = center.z;
  const centered = cx === 0 && cy === 0 && cz === 0;
  const depthArray = depths;
  const idArray = ids;

  for (let i = 0; i < count; i++) {
    const id = array[i];
    const offset = id * 12;
    let x = matrices[offset + 3];
    let y = matrices[offset + 7];
    let z = matrices[offset + 11];
    if (!centered) {
      x += matrices[offset] * cx + matrices[offset + 1] * cy + matrices[offset + 2] * cz;
      y += matrices[offset + 4] * cx + matrices[offset + 5] * cy + matrices[offset + 6] * cz;
      z += matrices[offset + 8] * cx + matrices[offset + 9] * cy + matrices[offset + 10] * cz;
    }
    const depth = ax * x + ay * y + az * z + b;
    depthArray[i] = depth === 0 ? 0 : depth;
    idArray[i] = id;
  }
}

function radixSort(target: Uint32Array, count: number, descending: boolean): void {
  const histogram = histograms;
  histogram.fill(0);
  const bits = depthBits;
  let sourceKeys = keys;
  let sourceIds = ids;
  let targetKeys = auxKeys;
  let targetIds = auxIds;

  for (let i = 0; i < count; i++) {
    const value = bits[i];
    const key = (value & 0x80000000) !== 0 ? ~value >>> 0 : (value | 0x80000000) >>> 0;
    sourceKeys[i] = key;
    histogram[key & digitMask]++;
    histogram[digitCount + ((key >>> digitBits) & digitMask)]++;
    histogram[2 * digitCount + (key >>> (2 * digitBits))]++;
  }

  let lastPass = -1;
  for (let pass = 0; pass < passCount; pass++) {
    if (!isUniformDigit(histogram, pass * digitCount, count)) {
      lastPass = pass;
    }
  }

  for (let pass = 0; pass <= lastPass; pass++) {
    const base = pass * digitCount;
    if (isUniformDigit(histogram, base, count)) continue;
    let sum = 0;
    for (let digit = 0; digit < digitCount; digit++) {
      const value = histogram[base + digit];
      histogram[base + digit] = sum;
      sum += value;
    }
    const shift = pass * digitBits;
    if (pass === lastPass) {
      scatterLast(sourceKeys, sourceIds, target, histogram, base, shift, count, descending);
      return;
    }
    for (let i = 0; i < count; i++) {
      const key = sourceKeys[i];
      const slot = histogram[base + ((key >>> shift) & digitMask)]++;
      targetKeys[slot] = key;
      targetIds[slot] = sourceIds[i];
    }
    const keySwap = sourceKeys;
    sourceKeys = targetKeys;
    targetKeys = keySwap;
    const idSwap = sourceIds;
    sourceIds = targetIds;
    targetIds = idSwap;
  }

  copyOrdered(sourceIds, target, count, descending);
}

function isUniformDigit(histogram: Uint32Array, base: number, count: number): boolean {
  let value = 0;
  for (let digit = 0; digit < digitCount; digit++) {
    value = histogram[base + digit];
    if (value !== 0) break;
  }
  return value === count;
}

function scatterLast(sourceKeys: Uint32Array, sourceIds: Uint32Array, target: Uint32Array, histogram: Uint32Array, base: number, shift: number, count: number,
  descending: boolean): void {
  const last = count - 1;
  for (let i = 0; i < count; i++) {
    const slot = histogram[base + ((sourceKeys[i] >>> shift) & digitMask)]++;
    target[descending ? last - slot : slot] = sourceIds[i];
  }
}

function copyOrdered(source: Uint32Array, target: Uint32Array, count: number, descending: boolean): void {
  if (!descending) {
    target.set(source.subarray(0, count));
    return;
  }
  const last = count - 1;
  for (let i = 0; i < count; i++) {
    target[last - i] = source[i];
  }
}
