import type { BVHNode } from 'bvh.js';
import { Camera, Frustum, Matrix4 } from 'three';
import type { Sphere } from 'three';
import type { InstancedBVH } from '../core/InstancedBVH.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { LODInfoData, LODList } from '../core/LODInfo.js';

import { getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';
import './LOD.js';
import './Skinning.js';

/**
 * Called for each instance in the frustum; returning `false` skips it.
 * @param cameraLOD Camera the LOD levels are measured from, provided when the LOD list of the pass has levels.
 * @param LODIndex Level of the instance, provided with `cameraLOD`.
 */
export type OnFrustumEnterCallback = (index: number, camera: Camera, cameraLOD?: Camera, LODIndex?: number) => boolean;

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Selects the instances drawn by the next draws: frustum culling with `camera`, LOD levels measured from `cameraLOD`.
     * @param cameraLOD The main camera in shadow passes.
     */
    performFrustumCulling(camera: Camera, cameraLOD?: Camera): void;

    /** @internal */ frustumCulling(camera: Camera): void;
    /** @internal */ BVHCulling(camera: Camera, bvh: InstancedBVH): void;
    /** @internal */ linearCulling(camera: Camera): void;
    /** @internal */ frustumCullingLOD(info: LODInfoData, camera: Camera, cameraLOD: Camera): void;
  }
}

const _frustum = new Frustum();
const _projScreenMatrix = new Matrix4();
let _selection: Uint32Array = new Uint32Array(0);
let _availability: boolean[] = [];
let _onFrustumEnter: OnFrustumEnterCallback | null = null;
let _camera: Camera | null = null;
let _count = 0;
let _cameraLOD: Camera | null = null;
let _levelArrays: Uint32Array[] = [];
let _levelCounts: Uint32Array = new Uint32Array(0);
let _pendingStart = 0;

InstancedMesh2.prototype.performFrustumCulling = function (this: InstancedMesh2, camera, cameraLOD = camera) {
  const owner = this._lodOwner;
  if (owner !== null) {
    owner.performFrustumCulling(camera, cameraLOD);
    return;
  }

  const info = this._LODInfo;
  if (info !== null) {
    this.frustumCullingLOD(info, camera, cameraLOD);
    return;
  }

  if (this._instanceIdEnd === 0) {
    this.count = 0;
    return;
  }

  this.frustumCulling(camera);
};

InstancedMesh2.prototype.frustumCulling = function (this: InstancedMesh2, camera) {
  if (!this._perObjectFrustumCulled) {
    this.count = selectAvailable(this._availabilityArray, this._instanceIdEnd, this._indexBuffer.array);
    this._indexBuffer.version++;
    return;
  }
  updateProjScreenMatrix(this, camera);

  const bvh = this._bvh;
  if (bvh !== null) {
    if (this.usesAnimatedBounds()) {
      bvh.updateBounds();
    }

    this.BVHCulling(camera, bvh);
    return;
  }
  this.linearCulling(camera);
};

InstancedMesh2.prototype.BVHCulling = function (this: InstancedMesh2, camera, bvh) {
  this.count = cullBVH(this._availabilityArray, camera, bvh, this._indexBuffer.array, this.onFrustumEnter);
  this._indexBuffer.version++;
};

InstancedMesh2.prototype.linearCulling = function (this: InstancedMesh2, camera) {
  this.count = cullLinear(this, this._availabilityArray, camera, this.getCullingSphere(), this._indexBuffer.array, this.onFrustumEnter);
  this._indexBuffer.version++;
};

InstancedMesh2.prototype.frustumCullingLOD = function (this: InstancedMesh2, info, camera, cameraLOD) {
  const list = info.getPassList(camera, cameraLOD);

  clearLODCounts(info, list);
  if (this._instanceIdEnd === 0) return;

  if (list === null) {
    this.frustumCulling(camera);
    return;
  }

  this.beginLODLevels(list, cameraLOD);
  const candidates = list.levels[0].object._indexBuffer.array;
  const availability = this._availabilityArray;

  if (!this._perObjectFrustumCulled) {
    this.appendLODLevels(list, camera, cameraLOD, candidates, 0, selectAvailable(availability, this._instanceIdEnd, candidates));
  } else {
    updateProjScreenMatrix(this, camera);
    const bvh = this._bvh;
    if (bvh === null) {
      this.appendLODLevels(list, camera, cameraLOD, candidates, 0, cullLinear(this, availability, camera, this.getCullingSphere(), candidates, null));
    } else {
      if (this.usesAnimatedBounds()) {
        bvh.updateBounds();
      }

      const center = getGeometryBoundingSphere(this.geometry).center;
      const start = this.useDistanceForLOD && !list.hasHysteresis && this.autoUpdateBVH && bvh.boundsContain(center.x, center.y, center.z)
        ? cullBVHLOD(this, availability, list, camera, cameraLOD, bvh)
        : -1;
      if (start >= 0) {
        this.appendLODLevels(list, camera, cameraLOD, candidates, start, candidates.length - start);
      } else {
        this.appendLODLevels(list, camera, cameraLOD, candidates, 0, cullBVH(availability, camera, bvh, candidates, null));
      }
    }
  }

  this.endLODLevels(list);
};

function updateProjScreenMatrix(mesh: InstancedMesh2, camera: Camera): void {
  _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
}

function clearLODCounts(info: LODInfoData, list: LODList | null): void {
  const objects = info.objects;

  for (let i = 0, l = objects.length; i < l; i++) {
    objects[i].count = 0;
  }

  if (list === null) return;

  const levels = list.levels;

  for (let i = 0, l = levels.length; i < l; i++) {
    levels[i].object._indexBuffer.version++;
  }
}

function cullBVHLOD(mesh: InstancedMesh2, availabilityArray: boolean[], list: LODList, camera: Camera, cameraLOD: Camera, bvh: InstancedBVH): number {
  const availability = _availability;
  const onFrustumEnter = _onFrustumEnter;
  const selectionCamera = _camera;
  const selectionCameraLOD = _cameraLOD;
  const arrays = _levelArrays;
  const counts = _levelCounts;
  const pendingStart = _pendingStart;
  _availability = availabilityArray;
  _onFrustumEnter = mesh.onFrustumEnter;
  _camera = camera;
  _cameraLOD = cameraLOD;
  _levelArrays = list.arrays;
  _levelCounts = list.counts;
  _pendingStart = list.arrays[0].length;

  const measured = bvh.frustumCullingLOD(_projScreenMatrix, mesh.matrixWorld, cameraLOD.matrixWorld, list, onLODIntersection,
    camera.coordinateSystem, camera.reversedDepth);

  const start = measured ? _pendingStart : -1;
  _availability = availability;
  _onFrustumEnter = onFrustumEnter;
  _camera = selectionCamera;
  _cameraLOD = selectionCameraLOD;
  _levelArrays = arrays;
  _levelCounts = counts;
  _pendingStart = pendingStart;
  return start;
}

function onLODIntersection(node: BVHNode<unknown, number>, level: number | null): void {
  const id = node.object as number;
  if (!_availability[id * 2]) return;
  if (level === null) {
    _levelArrays[0][--_pendingStart] = id;
    return;
  }
  if (_onFrustumEnter !== null && !_onFrustumEnter(id, _camera as Camera, _cameraLOD as Camera, level)) return;
  _levelArrays[level][_levelCounts[level]++] = id;
}

function selectAvailable(availability: boolean[], end: number, array: Uint32Array): number {
  let count = 0;
  for (let i = 0; i < end; i++) {
    if (availability[i * 2] && availability[i * 2 + 1]) {
      array[count++] = i;
    }
  }
  return count;
}

function cullBVH(availabilityArray: boolean[], camera: Camera, bvh: InstancedBVH, array: Uint32Array, onFrustumEnter: OnFrustumEnterCallback | null): number {
  const selection = _selection;
  const availability = _availability;
  const previousOnFrustumEnter = _onFrustumEnter;
  const selectionCamera = _camera;
  const previousCount = _count;
  _selection = array;
  _availability = availabilityArray;
  _onFrustumEnter = onFrustumEnter;
  _camera = camera;
  _count = 0;

  bvh.frustumCulling(_projScreenMatrix, onFrustumIntersection, camera.coordinateSystem, camera.reversedDepth);

  const count = _count;
  _selection = selection;
  _availability = availability;
  _onFrustumEnter = previousOnFrustumEnter;
  _camera = selectionCamera;
  _count = previousCount;
  return count;
}

function onFrustumIntersection(node: BVHNode<unknown, number>): void {
  const id = node.object as number;
  if (!_availability[id * 2]) return;
  if (_onFrustumEnter !== null && !_onFrustumEnter(id, _camera as Camera)) return;
  _selection[_count++] = id;
}

function cullLinear(mesh: InstancedMesh2, availability: boolean[], camera: Camera, sphere: Sphere, array: Uint32Array, onFrustumEnter: OnFrustumEnterCallback | null): number {
  const matrices = mesh._matrixBuffer.array;
  const radius = sphere.radius;
  const center = sphere.center;
  const centerX = center.x;
  const centerY = center.y;
  const centerZ = center.z;
  const geometryCentered = centerX === 0 && centerY === 0 && centerZ === 0;
  const instancesArrayCount = mesh._instanceIdEnd;
  let count = 0;

  const planes = _frustum.setFromProjectionMatrix(_projScreenMatrix, camera.coordinateSystem, camera.reversedDepth).planes;
  const normal0 = planes[0].normal;
  const n0x = normal0.x, n0y = normal0.y, n0z = normal0.z, c0 = planes[0].constant;
  const normal1 = planes[1].normal;
  const n1x = normal1.x, n1y = normal1.y, n1z = normal1.z, c1 = planes[1].constant;
  const normal2 = planes[2].normal;
  const n2x = normal2.x, n2y = normal2.y, n2z = normal2.z, c2 = planes[2].constant;
  const normal3 = planes[3].normal;
  const n3x = normal3.x, n3y = normal3.y, n3z = normal3.z, c3 = planes[3].constant;
  const normal4 = planes[4].normal;
  const n4x = normal4.x, n4y = normal4.y, n4z = normal4.z, c4 = planes[4].constant;
  const normal5 = planes[5].normal;
  const n5x = normal5.x, n5y = normal5.y, n5z = normal5.z, c5 = planes[5].constant;

  for (let i = 0; i < instancesArrayCount; i++) {
    if (!availability[i * 2] || !availability[i * 2 + 1]) continue;

    const offset = i * 12;
    const te0 = matrices[offset];
    const te4 = matrices[offset + 1];
    const te8 = matrices[offset + 2];
    let x = matrices[offset + 3];
    const te1 = matrices[offset + 4];
    const te5 = matrices[offset + 5];
    const te9 = matrices[offset + 6];
    let y = matrices[offset + 7];
    const te2 = matrices[offset + 8];
    const te6 = matrices[offset + 9];
    const te10 = matrices[offset + 10];
    let z = matrices[offset + 11];

    if (!geometryCentered) {
      x = te0 * centerX + te4 * centerY + te8 * centerZ + x;
      y = te1 * centerX + te5 * centerY + te9 * centerZ + y;
      z = te2 * centerX + te6 * centerY + te10 * centerZ + z;
    }

    const scaleXSq = te0 * te0 + te1 * te1 + te2 * te2;
    const scaleYSq = te4 * te4 + te5 * te5 + te6 * te6;
    const scaleZSq = te8 * te8 + te9 * te9 + te10 * te10;
    const negRadius = -radius * Math.sqrt(Math.max(scaleXSq, scaleYSq, scaleZSq));

    if (n0x * x + n0y * y + n0z * z + c0 < negRadius) continue;
    if (n1x * x + n1y * y + n1z * z + c1 < negRadius) continue;
    if (n2x * x + n2y * y + n2z * z + c2 < negRadius) continue;
    if (n3x * x + n3y * y + n3z * z + c3 < negRadius) continue;
    if (n4x * x + n4y * y + n4z * z + c4 < negRadius) continue;
    if (n5x * x + n5y * y + n5z * z + c5 < negRadius) continue;
    if (onFrustumEnter !== null && !onFrustumEnter(i, camera)) continue;

    array[count++] = i;
  }

  return count;
}
