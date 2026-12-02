import { Color } from 'three';
import type { Matrix4, Object3D, Sphere, Vector3, ColorRepresentation } from 'three';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { decomposeTRS, decomposeTRSFromArray } from '../utils/decomposeTRS.js';
import { applyMatrixArrayToPoint, getMaxScaleOnAxisFromArray, copyMatrixToAffineRows } from '../utils/matrixArray.js';
import './LOD.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    setMatrixAt(id: number, matrix: Matrix4): void;
    /** @internal Marks the stored matrix of an instance changed and moves its BVH leaf when `autoUpdateBVH` is set. */
    markMatrixChangedAt(id: number): void;
    getMatrixAt(id: number, matrix: Matrix4): Matrix4;
    /** Decomposes the committed local matrix of an instance into the position, quaternion and scale of `target`. */
    copyTransformTo(id: number, target: Object3D): void;
    setColorAt(id: number, color: ColorRepresentation): void;
    /** Writes the instance color into `color`, as `InstancedMesh.getColorAt`: white without color buffer. */
    getColorAt(id: number, color: Color): Color;
    /** Sets the opacity of an instance, multiplied into the material alpha. It does not make the material transparent. */
    setOpacityAt(id: number, opacity: number): void;
    /** Returns the opacity of an instance, `1` without color buffer. */
    getOpacityAt(id: number): number;
    /** Shows or hides an instance: hidden instances keep their ID and data and are not drawn or raycast. */
    setVisibilityAt(id: number, visible: boolean): void;
    getVisibilityAt(id: number): boolean;
    /** @internal */ setActiveAt(id: number, active: boolean): void;
    getActiveAt(id: number): boolean;
    /** @internal */ setActiveAndVisibilityAt(id: number, value: boolean): void;
    getActiveAndVisibilityAt(id: number): boolean;
    getPositionAt(index: number, target: Vector3): Vector3;

    /** @internal */ getPositionAndMaxScaleOnAxisAt(index: number, position: Vector3): number;
    /** @internal */ getMaxScaleOnAxisAt(index: number): number;
    /** @internal */ applyMatrixAtToSphere(index: number, sphere: Sphere, center: Vector3, radius: number): void;
  }
}

const _color = new Color();
const _point = new Float64Array(3);

InstancedMesh2.prototype.setMatrixAt = function (this: InstancedMesh2, id, matrix) {
  const owner = this._instanceOwner;
  const instances = owner.instances;

  copyMatrixToAffineRows(owner._matrixBuffer.array, id * 12, matrix.elements);

  if (instances !== null) {
    const instance = instances[id];

    decomposeTRS(matrix, instance.position, instance.quaternion, instance.scale);
  }

  owner.markMatrixChangedAt(id);
};

InstancedMesh2.prototype.markMatrixChangedAt = function (this: InstancedMesh2, id) {
  const bvh = this._bvh;
  const movesLeaf = bvh !== null && this.autoUpdateBVH;

  this._matrixBuffer.markDirty(id);

  if (movesLeaf) {
    bvh.move(id);
  }
};

InstancedMesh2.prototype.copyTransformTo = function (this: InstancedMesh2, id, target) {
  decomposeTRSFromArray(this._matrixBuffer.array, id, target.position, target.quaternion, target.scale);
};

InstancedMesh2.prototype.getMatrixAt = function (this: InstancedMesh2, id, matrix) {
  const array = this._matrixBuffer.array;
  const elements = matrix.elements;
  const offset = id * 12;
  elements[0] = array[offset];
  elements[1] = array[offset + 4];
  elements[2] = array[offset + 8];
  elements[3] = 0;
  elements[4] = array[offset + 1];
  elements[5] = array[offset + 5];
  elements[6] = array[offset + 9];
  elements[7] = 0;
  elements[8] = array[offset + 2];
  elements[9] = array[offset + 6];
  elements[10] = array[offset + 10];
  elements[11] = 0;
  elements[12] = array[offset + 3];
  elements[13] = array[offset + 7];
  elements[14] = array[offset + 11];
  elements[15] = 1;
  return matrix;
};

InstancedMesh2.prototype.setColorAt = function (this: InstancedMesh2, id, color) {
  const buffer = this._colorBuffer ?? createColorBuffer(this._instanceOwner);

  // TODO add check if color unchanged?

  if ((color as Partial<Color>).isColor) {
    (color as Color).toArray(buffer.array, id * 4);
  } else {
    _color.set(color).toArray(buffer.array, id * 4);
  }

  buffer.markDirty(id);
};

function createColorBuffer(owner: InstancedMesh2): InstanceBuffer {
  const buffer = new InstanceBuffer(4, owner._capacity);
  buffer.array.fill(1);
  owner._colorBuffer = buffer;
  owner._adapter.invalidateShader();
  owner.shareLODColorBuffer(buffer);
  return buffer;
}

InstancedMesh2.prototype.getColorAt = function (this: InstancedMesh2, id, color) {
  const buffer = this._colorBuffer;
  if (buffer === null) {
    color.r = 1;
    color.g = 1;
    color.b = 1;
    return color;
  }

  const array = buffer.array;
  const offset = id * 4;
  color.r = array[offset];
  color.g = array[offset + 1];
  color.b = array[offset + 2];
  return color;
};

InstancedMesh2.prototype.setOpacityAt = function (this: InstancedMesh2, id, opacity) {
  const buffer = this._colorBuffer ?? createColorBuffer(this._instanceOwner);
  buffer.array[id * 4 + 3] = opacity;
  buffer.markDirty(id);
};

InstancedMesh2.prototype.getOpacityAt = function (this: InstancedMesh2, id) {
  const buffer = this._colorBuffer;
  return buffer === null ? 1 : buffer.array[id * 4 + 3];
};

InstancedMesh2.prototype.setVisibilityAt = function (this: InstancedMesh2, id, visible) {
  const owner = this._instanceOwner;
  owner._availabilityArray[id * 2] = visible;
  owner._selectionVersion++;
};

InstancedMesh2.prototype.getVisibilityAt = function (this: InstancedMesh2, id) {
  return this._availabilityArray[id * 2];
};

InstancedMesh2.prototype.setActiveAt = function (this: InstancedMesh2, id, active) {
  this._availabilityArray[id * 2 + 1] = active;
  this._selectionVersion++;
};

InstancedMesh2.prototype.getActiveAt = function (this: InstancedMesh2, id) {
  return this._availabilityArray[id * 2 + 1];
};

InstancedMesh2.prototype.setActiveAndVisibilityAt = function (this: InstancedMesh2, id, value) {
  const array = this._availabilityArray;
  const offset = id * 2;
  array[offset] = value;
  array[offset + 1] = value;
  this._selectionVersion++;
};

InstancedMesh2.prototype.getActiveAndVisibilityAt = function (this: InstancedMesh2, id) {
  const offset = id * 2;
  const availabilityArray = this._availabilityArray;
  return availabilityArray[offset] && availabilityArray[offset + 1];
};

InstancedMesh2.prototype.getPositionAt = function (this: InstancedMesh2, index, target) {
  const offset = index * 12;
  const array = this._matrixBuffer.array;

  target.x = array[offset + 3];
  target.y = array[offset + 7];
  target.z = array[offset + 11];

  return target;
};

InstancedMesh2.prototype.getPositionAndMaxScaleOnAxisAt = function (this: InstancedMesh2, index, position) {
  const offset = index * 12;
  const array = this._matrixBuffer.array;

  position.x = array[offset + 3];
  position.y = array[offset + 7];
  position.z = array[offset + 11];

  return getMaxScaleOnAxisFromArray(array, offset);
};

InstancedMesh2.prototype.getMaxScaleOnAxisAt = function (this: InstancedMesh2, index) {
  return getMaxScaleOnAxisFromArray(this._matrixBuffer.array, index * 12);
};

InstancedMesh2.prototype.applyMatrixAtToSphere = function (this: InstancedMesh2, index, sphere, center, radius) {
  const offset = index * 12;
  const array = this._matrixBuffer.array;
  const position = sphere.center;

  applyMatrixArrayToPoint(array, offset, center.x, center.y, center.z, _point);
  position.x = _point[0];
  position.y = _point[1];
  position.z = _point[2];
  sphere.radius = radius * getMaxScaleOnAxisFromArray(array, offset);
};
