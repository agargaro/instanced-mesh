import type { Box3, BufferGeometry, Camera, Material, OrthographicCamera, PerspectiveCamera, Sphere } from 'three';
import { Mesh } from 'three';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { LODCameraState, LODInfoData, LODLevelData, LODList, maxLODLevels } from '../core/LODInfo.js';

import { getGeometryBoundingBox, getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';

/** Options of a LOD level. */
export interface LODLevelOptions {
  /**
   * `interpolateFrames` of the level mesh.
   * @default true
   */
  interpolateFrames?: boolean;
}

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Adds a main level drawn with its own geometry and material; the mesh itself is level 0.
     * @param metric Distance from which the level is used, or fraction of the view height under which it is used.
     * @param hysteresis Fraction of `metric`, in `[0, 1)`, that keeps an instance in its current level.
     */
    addLOD(geometry: BufferGeometry, material: Material | Material[], metric: number, hysteresis?: number, options?: LODLevelOptions): this;
    /**
     * Adds a level used by shadow passes instead of the main levels.
     * @param metric As in `addLOD`; unused for the first shadow level.
     */
    addShadowLOD(geometry: BufferGeometry, metric?: number, hysteresis?: number, options?: LODLevelOptions): this;
    /**
     * Updates a main level; `undefined` keeps the current value.
     * @param levelIndex From 1: level 0 is the mesh itself.
     */
    updateLOD(levelIndex: number, metric?: number, hysteresis?: number): this;
    /**
     * Updates a shadow level; `undefined` keeps the current value.
     * @param levelIndex From 0.
     */
    updateShadowLOD(levelIndex: number, metric?: number, hysteresis?: number): this;
    /**
     * Updates every main level.
     * @param metrics Metrics of levels 1, 2...
     * @param hysteresis One value for every level, or one per level.
     */
    updateAllLOD(metrics?: number[], hysteresis?: number | number[]): this;
    /**
     * Updates every shadow level.
     * @param metrics Metrics of levels 0, 1...
     * @param hysteresis One value for every level, or one per level.
     */
    updateAllShadowLOD(metrics?: number[], hysteresis?: number | number[]): this;
    /**
     * Removes a main level, and with `removeObject` its mesh if no list uses it. Geometries and materials are never disposed.
     * @param levelIndex From 1.
     */
    removeLOD(levelIndex: number, removeObject?: boolean): this;
    /**
     * Removes a shadow level, and its mesh as `removeLOD`.
     * @param levelIndex From 0.
     */
    removeShadowLOD(levelIndex: number, removeObject?: boolean): this;
    /** Removes every main level, and their meshes as `removeLOD`. */
    clearLOD(removeObject?: boolean): this;
    /** Removes every shadow level, and their meshes as `removeLOD`. */
    clearShadowLOD(removeObject?: boolean): this;

    /** @internal */ assertNotLODLevel(): void;
    /** @internal Owner culling sphere, shared by every level. Reused. */ getCullingSphere(): Sphere;
    /** @internal Owner culling box, shared by every level. Reused. */ getCullingBox(): Box3;
    /** @internal Whether the culling bounds come from poses or vertex frames (skinning, morph bake) instead of the geometry. */
    usesAnimatedBounds(): boolean;
    /**
     * @internal Computes the animated culling bounds of the owner after a change of poses, bake frames, skeleton or geometry, and
     * rebuilds the BVH when they differ from those of its leaves.
     */
    updateCullingBounds(): void;
    /** @internal */ beginLODLevels(list: LODList, cameraLOD: Camera): void;
    /** @internal `candidates` may be the level 0 array from its count on: it is then filled in place. */
    appendLODLevels(list: LODList, camera: Camera, cameraLOD: Camera, candidates: Uint32Array, start: number, count: number): void;
    /** @internal */ endLODLevels(list: LODList): void;
    /** @internal */ resetLODCounts(): void;
    /** @internal */ resizeLODLevels(capacity: number): void;
    /** @internal New identity for the ID: its levels are chosen again without hysteresis. */ resetLODInstance(id: number): void;
    /** @internal */ shareLODColorBuffer(buffer: InstanceBuffer): void;
    /** @internal Disposes every level mesh and drops the LOD configuration. */ releaseLODLevels(): void;
    /** @internal Rebuilds the levels of `source` on this mesh, which already shares its capacity and buffers. */ copyLODFrom(source: InstancedMesh2): void;
  }
}

const renderOrderStep = 2 ** -20;
const repeatedGeometryMessage = 'The geometry is already used by this LOD list.';
const noOptions: LODLevelOptions = {};
const _metrics: number[] = [];
const _hysteresis: number[] = [];

InstancedMesh2.prototype.addLOD = function (this: InstancedMesh2, geometry, material, metric, hysteresis = 0, options = noOptions) {
  this.assertNotLODLevel();
  assertHysteresis(hysteresis);
  assertMetric(metric);
  const current = this._LODInfo?.render ?? null;
  const index = current === null ? 1 : getInsertionIndex(current, metric, this.useDistanceForLOD);
  if (current !== null) {
    assertNewGeometry(current, geometry);
  } else if (geometry === this.geometry) throw new Error(repeatedGeometryMessage);

  this.prepareMorphFrames(geometry);

  const info = getLODInfo(this);
  const list = info.render ?? createMainList(this, info);
  const object = getMainLevelObject(this, info, geometry, material);

  object.interpolateFrames = options.interpolateFrames ?? true;
  insertLevel(this, info, list, index, new LODLevelData(metric, hysteresis, object));
  return this;
};

InstancedMesh2.prototype.addShadowLOD = function (this: InstancedMesh2, geometry, metric, hysteresis = 0, options = noOptions) {
  this.assertNotLODLevel();
  assertHysteresis(hysteresis);
  const distance = this.useDistanceForLOD;
  const value = metric ?? (distance ? 0 : Infinity);
  assertFirstShadowMetric(value, distance);
  const current = this._LODInfo?.shadowRender ?? null;
  const index = current === null ? 0 : getInsertionIndex(current, value, distance);
  if (current !== null) {
    assertNewGeometry(current, geometry);
  }

  this.prepareMorphFrames(geometry);

  const info = getLODInfo(this);
  const list = info.shadowRender ?? (info.shadowRender = new LODList());
  const object = getShadowLevelObject(this, info, geometry, options);
  this.castShadow = true;
  insertLevel(this, info, list, index, new LODLevelData(value, hysteresis, object));
  return this;
};

InstancedMesh2.prototype.updateLOD = function (this: InstancedMesh2, levelIndex, metric, hysteresis) {
  this.assertNotLODLevel();
  updateLevel(this, this._LODInfo?.render ?? null, false, levelIndex, metric, hysteresis);
  return this;
};

InstancedMesh2.prototype.updateShadowLOD = function (this: InstancedMesh2, levelIndex, metric, hysteresis) {
  this.assertNotLODLevel();
  updateLevel(this, this._LODInfo?.shadowRender ?? null, true, levelIndex, metric, hysteresis);
  return this;
};

InstancedMesh2.prototype.updateAllLOD = function (this: InstancedMesh2, metrics, hysteresis) {
  this.assertNotLODLevel();
  updateAllLevels(this, this._LODInfo?.render ?? null, false, metrics, hysteresis);
  return this;
};

InstancedMesh2.prototype.updateAllShadowLOD = function (this: InstancedMesh2, metrics, hysteresis) {
  this.assertNotLODLevel();
  updateAllLevels(this, this._LODInfo?.shadowRender ?? null, true, metrics, hysteresis);
  return this;
};

InstancedMesh2.prototype.removeLOD = function (this: InstancedMesh2, levelIndex, removeObject = true) {
  this.assertNotLODLevel();
  const info = this._LODInfo;
  const list = info?.render ?? null;
  if (info === null || list === null || !isLevelIndex(list, levelIndex, 1)) throw new RangeError('Main LOD levels from 1 to the last one can be removed.');
  removeLevel(this, info, list, levelIndex, removeObject);
  return this;
};

InstancedMesh2.prototype.removeShadowLOD = function (this: InstancedMesh2, levelIndex, removeObject = true) {
  this.assertNotLODLevel();
  const info = this._LODInfo;
  const list = info?.shadowRender ?? null;
  if (info === null || list === null || !isLevelIndex(list, levelIndex, 0)) throw new RangeError('The shadow LOD level does not exist.');
  removeLevel(this, info, list, levelIndex, removeObject);
  return this;
};

InstancedMesh2.prototype.clearLOD = function (this: InstancedMesh2, removeObject = true) {
  this.assertNotLODLevel();
  const info = this._LODInfo;
  const list = info?.render ?? null;
  if (info !== null && list !== null) {
    clearLevels(this, info, list, 1, removeObject);
  }

  return this;
};

InstancedMesh2.prototype.clearShadowLOD = function (this: InstancedMesh2, removeObject = true) {
  this.assertNotLODLevel();
  const info = this._LODInfo;
  const list = info?.shadowRender ?? null;
  if (info !== null && list !== null) {
    clearLevels(this, info, list, 0, removeObject);
  }

  return this;
};

InstancedMesh2.prototype.assertNotLODLevel = function (this: InstancedMesh2) {
  if (this._lodOwner !== null) throw new Error('This InstancedMesh2 is a LOD level: change instances and levels through its owner.');
};

InstancedMesh2.prototype.getCullingSphere = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;

  if (owner._skinBounds !== null) return this.getSkinCullingSphere();
  if (owner._morphBake !== null) return this.getMorphCullingSphere();
  return getGeometryBoundingSphere(this.geometry);
};

InstancedMesh2.prototype.getCullingBox = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;

  if (owner._skinBounds !== null) return this.getSkinCullingBox();
  if (owner._morphBake !== null) return this.getMorphCullingBox();
  return getGeometryBoundingBox(this.geometry);
};

InstancedMesh2.prototype.usesAnimatedBounds = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;

  return owner._skinBounds !== null || owner._morphBake !== null;
};

InstancedMesh2.prototype.updateCullingBounds = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;

  if (owner._morphBake !== null) {
    owner.updateMorphBounds();
  }

  if (owner._skinBounds !== null) {
    owner.updateSkinCullingBounds();
  }

  owner._bvh?.updateBounds();
  owner._selectionVersion++;
};

InstancedMesh2.prototype.beginLODLevels = function (this: InstancedMesh2, list, cameraLOD) {
  const distance = this.useDistanceForLOD;
  if (distance && isOrthographic(cameraLOD)) {
    throw new Error('Distance-based LOD does not support orthographic LOD cameras: create the mesh with useDistanceForLOD = false.');
  }
  list.state = list.hasHysteresis ? getCameraState(list, cameraLOD, this._capacity) : null;
  prepareLevelArrays(list);
  if (distance) {
    computeDistanceThresholds(list, getCameraZoom(cameraLOD));
    list.sizeFactor = 0;
  } else {
    computeScreenSizeThresholds(list);
    list.sizeFactor = getScreenSizeFactor(this, cameraLOD);
  }
};

InstancedMesh2.prototype.appendLODLevels = function (this: InstancedMesh2, list, camera, cameraLOD, candidates, start, count) {
  assignLevels(this, list, camera, cameraLOD, candidates, start, count);
};

InstancedMesh2.prototype.endLODLevels = function (this: InstancedMesh2, list) {
  writeLevelCounts(list);
  list.state = null;
};

InstancedMesh2.prototype.resetLODCounts = function (this: InstancedMesh2) {
  const info = this._LODInfo;
  if (info === null) return;
  const objects = info.objects;
  for (let i = 0, l = objects.length; i < l; i++) {
    const object = objects[i];
    object.count = 0;
    object._indexBuffer.version++;
  }
};

InstancedMesh2.prototype.resizeLODLevels = function (this: InstancedMesh2, capacity) {
  const info = this._LODInfo;
  if (info === null) return;
  resizeLevelIndices(info, capacity);
  resizeCameraStates(info.render, capacity);
  resizeCameraStates(info.shadowRender, capacity);
};

InstancedMesh2.prototype.resetLODInstance = function (this: InstancedMesh2, id) {
  const info = this._LODInfo;
  if (info === null) return;
  resetCameraStates(info.render, id);
  resetCameraStates(info.shadowRender, id);
};

InstancedMesh2.prototype.shareLODColorBuffer = function (this: InstancedMesh2, buffer) {
  const info = this._LODInfo;
  if (info === null) return;
  const objects = info.objects;
  for (let i = 1, l = objects.length; i < l; i++) {
    objects[i]._colorBuffer = buffer;
    objects[i]._adapter.invalidateShader();
  }
};

InstancedMesh2.prototype.releaseLODLevels = function (this: InstancedMesh2) {
  const info = this._LODInfo;

  if (info === null) return;

  const objects = info.objects;

  for (let i = 1, l = objects.length; i < l; i++) {
    disposeLevelObject(this, objects[i]);
  }

  this._LODInfo = null;
  this._selectionVersion++;
};

InstancedMesh2.prototype.copyLODFrom = function (this: InstancedMesh2, source) {
  const sourceInfo = source._LODInfo;

  if (sourceInfo === null) return;

  const info = getLODInfo(this);
  const sourceObjects = sourceInfo.objects;

  for (let i = 1, l = sourceObjects.length; i < l; i++) {
    const sourceObject = sourceObjects[i];

    this.prepareMorphFrames(sourceObject.geometry);
    copyLevelObject(createLevelObject(this, info, sourceObject.geometry, sourceObject.material), sourceObject);
  }

  info.render = copyList(sourceInfo.render, sourceObjects, info.objects);
  info.shadowRender = copyList(sourceInfo.shadowRender, sourceObjects, info.objects);
  this._selectionVersion++;
};

function copyLevelObject(object: InstancedMesh2, source: InstancedMesh2): void {
  Mesh.prototype.copy.call(object, source, false);
  object.interpolateFrames = source._interpolateFrames;
  object._sortObjects = source._sortObjects;
  object._indexBuffer.copy(source._indexBuffer);
  object.count = source.count;
}

function copyList(list: LODList | null, sourceObjects: InstancedMesh2[], objects: InstancedMesh2[]): LODList | null {
  if (list === null) return null;

  const copy = new LODList();
  const levels = list.levels;

  for (let i = 0, l = levels.length; i < l; i++) {
    const level = levels[i];

    copy.levels.push(new LODLevelData(level.metric, level.hysteresis, objects[sourceObjects.indexOf(level.object)]));
  }

  resizeSelectionArrays(copy);
  refreshHysteresis(copy);
  return copy;
}

function getLODInfo(owner: InstancedMesh2): LODInfoData {
  let info = owner._LODInfo;
  if (info === null) {
    info = owner._LODInfo = new LODInfoData(owner);
  }

  return info;
}

function createMainList(owner: InstancedMesh2, info: LODInfoData): LODList {
  const list = info.render = new LODList();
  list.levels.push(new LODLevelData(owner.useDistanceForLOD ? 0 : Infinity, 0, owner));
  return list;
}

function getMainLevelObject(owner: InstancedMesh2, info: LODInfoData, geometry: BufferGeometry, material: Material | Material[]): InstancedMesh2 {
  let object = findObject(info, geometry);
  if (object === null) {
    object = createLevelObject(owner, info, geometry, material);
    object.castShadow = owner.castShadow;
  } else {
    object.material = material;
    if (!isInList(info.shadowRender, object)) {
      object.castShadow = owner.castShadow;
    }
  }
  object.receiveShadow = owner.receiveShadow;
  return object;
}

function getShadowLevelObject(owner: InstancedMesh2, info: LODInfoData, geometry: BufferGeometry, options: LODLevelOptions): InstancedMesh2 {
  let object = findObject(info, geometry);
  if (object === null) {
    const material = owner.material;
    object = createLevelObject(owner, info, geometry, Array.isArray(material) ? material[0] : material);
    object.receiveShadow = false;
    object.interpolateFrames = options.interpolateFrames ?? true;
  }
  object.castShadow = true;
  return object;
}

function findObject(info: LODInfoData, geometry: BufferGeometry): InstancedMesh2 | null {
  const objects = info.objects;
  for (let i = 0, l = objects.length; i < l; i++) {
    if (objects[i].geometry === geometry) return objects[i];
  }
  return null;
}

function createLevelObject(owner: InstancedMesh2, info: LODInfoData, geometry: BufferGeometry, material: Material | Material[]): InstancedMesh2 {
  const object = new InstancedMesh2(geometry, material, {
    capacity: owner._capacity, maxCapacity: owner.maxCapacity, allowsEuler: owner.allowsEuler, useDistanceForLOD: owner.useDistanceForLOD,
    lodOwner: owner
  });

  object.frustumCulled = false;
  object.layers = owner.layers;
  owner.add(object);
  info.objects.push(object);
  return object;
}

function insertLevel(owner: InstancedMesh2, info: LODInfoData, list: LODList, index: number, level: LODLevelData): void {
  list.levels.splice(index, 0, level);
  onStructureChanged(owner, info, list);
}

function removeLevel(owner: InstancedMesh2, info: LODInfoData, list: LODList, index: number, removeObject: boolean): void {
  const object = list.levels[index].object;
  list.levels.splice(index, 1);
  detachEmptyLists(info);
  if (removeObject) {
    releaseObject(owner, info, object);
  }

  onStructureChanged(owner, info, list);
}

function clearLevels(owner: InstancedMesh2, info: LODInfoData, list: LODList, first: number, removeObject: boolean): void {
  const levels = list.levels;
  const removed = levels.splice(first, levels.length - first);
  detachEmptyLists(info);
  if (removeObject) {
    for (let i = 0, l = removed.length; i < l; i++) {
      releaseObject(owner, info, removed[i].object);
    }
  }
  onStructureChanged(owner, info, list);
}

function detachEmptyLists(info: LODInfoData): void {
  if (info.render !== null && info.render.levels.length === 1) {
    info.render = null;
  }

  if (info.shadowRender !== null && info.shadowRender.levels.length === 0) {
    info.shadowRender = null;
  }
}

function releaseObject(owner: InstancedMesh2, info: LODInfoData, object: InstancedMesh2): void {
  if (object === owner || isInList(info.render, object) || isInList(info.shadowRender, object)) return;
  const objects = info.objects;
  objects.splice(objects.indexOf(object), 1);
  disposeLevelObject(owner, object);
}

function disposeLevelObject(owner: InstancedMesh2, object: InstancedMesh2): void {
  owner.remove(object);
  object.count = 0;
  object.dispose();
  object._indexBuffer.adapter.detach();
}

function isInList(list: LODList | null, object: InstancedMesh2): boolean {
  return list !== null && indexOfObject(list, object) !== -1;
}

function indexOfObject(list: LODList, object: InstancedMesh2): number {
  const levels = list.levels;
  for (let i = 0, l = levels.length; i < l; i++) {
    if (levels[i].object === object) return i;
  }
  return -1;
}

function isLevelIndex(list: LODList, index: number, first: number): boolean {
  return Number.isInteger(index) && index >= first && index < list.levels.length;
}

function onStructureChanged(owner: InstancedMesh2, info: LODInfoData, list: LODList): void {
  resizeSelectionArrays(list);
  dropCameraStates(list);
  refreshHysteresis(list);
  updateRenderOrders(owner, info);
  owner._selectionVersion++;
}

function resizeSelectionArrays(list: LODList): void {
  const count = list.levels.length;
  list.arrays.length = count;
  list.thresholds = new Float64Array(count);
  list.counts = new Uint32Array(count);
}

function updateRenderOrders(owner: InstancedMesh2, info: LODInfoData): void {
  const base = owner.renderOrder;
  const render = info.render;
  const mainCount = render === null ? 1 : render.levels.length;
  if (render !== null) {
    const levels = render.levels;
    for (let i = 1; i < mainCount; i++) {
      const object = levels[i].object;
      object.renderOrder = base + (isTransparent(object.material) ? -i : i) * renderOrderStep;
    }
  }
  const objects = info.objects;
  let other = mainCount;
  for (let i = 1, l = objects.length; i < l; i++) {
    const object = objects[i];
    if (isInList(render, object)) continue;
    object.renderOrder = base + other++ * renderOrderStep;
  }
}

function isTransparent(material: Material | Material[]): boolean {
  if (!Array.isArray(material)) return material.transparent;
  for (let i = 0, l = material.length; i < l; i++) {
    if (material[i].transparent) return true;
  }
  return false;
}

function resizeLevelIndices(info: LODInfoData, capacity: number): void {
  const objects = info.objects;
  for (let i = 1, l = objects.length; i < l; i++) {
    const object = objects[i];
    const indexBuffer = object._indexBuffer;
    if (capacity > object._capacity) {
      indexBuffer.increaseCapacity(capacity);
    } else {
      indexBuffer.decreaseCapacity(capacity);
    }

    object._capacity = capacity;
  }
}

function assertHysteresis(hysteresis: number): void {
  if (!(hysteresis >= 0 && hysteresis < 1)) throw new RangeError('LOD hysteresis must be in [0, 1).');
}

function assertMetric(metric: number): void {
  if (!Number.isFinite(metric) || metric <= 0) throw new RangeError('LOD metrics must be finite and greater than 0.');
}

function assertFirstShadowMetric(metric: number, distance: boolean): void {
  if (distance ? !(Number.isFinite(metric) && metric >= 0) : !(metric > 0)) {
    throw new RangeError('LOD metrics must be finite and greater than 0, except for the first shadow level.');
  }
}

function assertMetricOrder(metrics: number[], shadow: boolean, distance: boolean): void {
  for (let i = shadow ? 0 : 1, l = metrics.length; i < l; i++) {
    const metric = metrics[i];
    if (i === 0) {
      assertFirstShadowMetric(metric, distance);
    } else {
      assertMetric(metric);
    }

    if (i > 0 && !precedes(metrics[i - 1], metric, distance)) {
      throw new RangeError(`LOD metrics must be strictly ${distance ? 'increasing' : 'decreasing'} within a list: remove and add levels to change their order.`);
    }
  }
}

function precedes(a: number, b: number, distance: boolean): boolean {
  return distance ? a < b : a > b;
}

function getInsertionIndex(list: LODList, metric: number, distance: boolean): number {
  const levels = list.levels;
  if (levels.length >= maxLODLevels) throw new RangeError(`A LOD list supports at most ${String(maxLODLevels)} levels.`);
  let index = 0;
  for (let l = levels.length; index < l; index++) {
    const value = levels[index].metric;
    if (value === metric) throw new RangeError('LOD metrics must be unique within a list.');
    if (precedes(metric, value, distance)) break;
  }
  return index;
}

function assertNewGeometry(list: LODList, geometry: BufferGeometry): void {
  const levels = list.levels;
  for (let i = 0, l = levels.length; i < l; i++) {
    if (levels[i].object.geometry === geometry) throw new Error(repeatedGeometryMessage);
  }
}

function updateLevel(owner: InstancedMesh2, list: LODList | null, shadow: boolean, levelIndex: number, metric: number | undefined, hysteresis: number | undefined): void {
  if (list === null || !isLevelIndex(list, levelIndex, shadow ? 0 : 1)) {
    throw new RangeError(shadow ? 'The shadow LOD level does not exist.' : 'Main LOD levels from 1 to the last one can be updated.');
  }
  const level = list.levels[levelIndex];
  const nextMetric = valueOrCurrent(metric, level.metric);
  const nextHysteresis = valueOrCurrent(hysteresis, level.hysteresis);
  assertHysteresis(nextHysteresis);
  readLevelValues(list);
  _metrics[levelIndex] = nextMetric;
  assertMetricOrder(_metrics, shadow, owner.useDistanceForLOD);
  level.metric = nextMetric;
  level.hysteresis = nextHysteresis;
  onLevelValuesChanged(owner, list);
}

function updateAllLevels(owner: InstancedMesh2, list: LODList | null, shadow: boolean, metrics: number[] | undefined, hysteresis: number | number[] | undefined): void {
  if (list === null) throw new RangeError('The LOD list has no levels.');
  const first = shadow ? 0 : 1;
  const levelCount = list.levels.length - first;
  readLevelValues(list);
  if (metrics !== undefined) {
    applyMetrics(metrics, first, Math.min(levelCount, metrics.length));
  }

  applyHysteresis(hysteresis, first, levelCount);
  assertMetricOrder(_metrics, shadow, owner.useDistanceForLOD);
  writeLevelValues(list, first);
  onLevelValuesChanged(owner, list);
}

function valueOrCurrent(value: number | undefined, current: number): number {
  return value === undefined || Number.isNaN(value) ? current : value;
}

function readLevelValues(list: LODList): void {
  const levels = list.levels;
  _metrics.length = levels.length;
  _hysteresis.length = levels.length;
  for (let i = 0, l = levels.length; i < l; i++) {
    _metrics[i] = levels[i].metric;
    _hysteresis[i] = levels[i].hysteresis;
  }
}

function applyMetrics(metrics: number[], first: number, count: number): void {
  for (let k = 0; k < count; k++) {
    _metrics[first + k] = metrics[k];
  }
}

function applyHysteresis(hysteresis: number | number[] | undefined, first: number, count: number): void {
  for (let k = 0; k < count; k++) {
    const value = Array.isArray(hysteresis) ? hysteresis[k] : hysteresis;
    if (value === undefined) continue;
    assertHysteresis(value);
    _hysteresis[first + k] = value;
  }
}

function writeLevelValues(list: LODList, first: number): void {
  const levels = list.levels;
  for (let i = first, l = levels.length; i < l; i++) {
    levels[i].metric = _metrics[i];
    levels[i].hysteresis = _hysteresis[i];
  }
}

function onLevelValuesChanged(owner: InstancedMesh2, list: LODList): void {
  refreshHysteresis(list);
  owner._selectionVersion++;
}

function refreshHysteresis(list: LODList): void {
  const hasHysteresis = hasAnyHysteresis(list);
  list.hasHysteresis = hasHysteresis;
  if (!hasHysteresis) {
    list.relaxedThresholds = new Float64Array(0);
    dropCameraStates(list);
  } else if (list.relaxedThresholds.length !== list.levels.length) {
    list.relaxedThresholds = new Float64Array(list.levels.length);
  }
}

function hasAnyHysteresis(list: LODList): boolean {
  const levels = list.levels;
  for (let i = 0, l = levels.length; i < l; i++) {
    if (levels[i].hysteresis > 0) return true;
  }
  return false;
}

function getCameraState(list: LODList, camera: Camera, capacity: number): Uint8Array {
  const states = list.cameraStates;
  removeCollectedCameraStates(states);
  for (let i = 0, l = states.length; i < l; i++) {
    if (states[i].camera.deref() === camera) return states[i].levelById;
  }
  const levelById = new Uint8Array(capacity);
  states.push(new LODCameraState(new WeakRef(camera), levelById));
  return levelById;
}

function removeCollectedCameraStates(states: LODCameraState[]): void {
  let i = 0;
  while (i < states.length) {
    if (states[i].camera.deref() !== undefined) {
      i++;
      continue;
    }
    states[i] = states[states.length - 1];
    states.pop();
  }
}

function dropCameraStates(list: LODList): void {
  list.cameraStates.length = 0;
}

function resetCameraStates(list: LODList | null, id: number): void {
  if (list === null) return;
  const states = list.cameraStates;
  for (let i = 0, l = states.length; i < l; i++) {
    states[i].levelById[id] = 0;
  }
}

function resizeCameraStates(list: LODList | null, capacity: number): void {
  if (list === null) return;
  const states = list.cameraStates;
  for (let i = 0, l = states.length; i < l; i++) {
    const state = states[i];
    const levelById = state.levelById;
    const resized = new Uint8Array(capacity);
    resized.set(capacity > levelById.length ? levelById : levelById.subarray(0, capacity));
    state.levelById = resized;
  }
}

function isOrthographic(camera: Camera): boolean {
  return (camera as Partial<OrthographicCamera>).isOrthographicCamera === true;
}

function getCameraZoom(camera: Camera): number {
  return (camera as Partial<PerspectiveCamera>).zoom ?? 1;
}

function prepareLevelArrays(list: LODList): void {
  const levels = list.levels;
  const arrays = list.arrays;
  const counts = list.counts;
  for (let i = 0, l = levels.length; i < l; i++) {
    arrays[i] = levels[i].object._indexBuffer.array;
    counts[i] = 0;
  }
}

function computeDistanceThresholds(list: LODList, zoom: number): void {
  const levels = list.levels;
  const thresholds = list.thresholds;
  const relaxedThresholds = list.relaxedThresholds;
  const hysteresis = list.hasHysteresis;
  for (let i = 1, l = levels.length; i < l; i++) {
    const level = levels[i];
    const threshold = level.metric * zoom;
    thresholds[i] = threshold * threshold;
    if (hysteresis) {
      const relaxed = threshold * (1 - level.hysteresis);
      relaxedThresholds[i] = relaxed * relaxed;
    }
  }
}

function computeScreenSizeThresholds(list: LODList): void {
  const levels = list.levels;
  const thresholds = list.thresholds;
  const relaxedThresholds = list.relaxedThresholds;
  const hysteresis = list.hasHysteresis;
  for (let i = 1, l = levels.length; i < l; i++) {
    const level = levels[i];
    thresholds[i] = level.metric * level.metric;
    if (hysteresis) {
      const relaxed = level.metric * (1 + level.hysteresis);
      relaxedThresholds[i] = relaxed * relaxed;
    }
  }
}

function getScreenSizeFactor(mesh: InstancedMesh2, cameraLOD: Camera): number {
  const sphere = getGeometryBoundingSphere(mesh.geometry);
  const world = mesh.matrixWorld.elements;
  const worldScaleSq = getMaxScaleSq(world[0], world[1], world[2], world[4], world[5], world[6], world[8], world[9], world[10]);
  const projection = cameraLOD.projectionMatrix.elements[5];
  return sphere.radius * sphere.radius * worldScaleSq * projection * projection;
}

function assignLevels(mesh: InstancedMesh2, list: LODList, camera: Camera, cameraLOD: Camera, candidates: Uint32Array, start: number, count: number): void {
  const state = list.state;
  const sizeFactor = list.sizeFactor;
  const levelCount = list.levels.length;
  const arrays = list.arrays;
  const counts = list.counts;
  const thresholds = list.thresholds;
  const relaxedThresholds = list.relaxedThresholds;
  const matrices = mesh._matrixBuffer.array;
  const onFrustumEnter = mesh._perObjectFrustumCulled ? mesh.onFrustumEnter : null;
  const distance = mesh.useDistanceForLOD;
  const orthographic = isOrthographic(cameraLOD);
  const center = getGeometryBoundingSphere(mesh.geometry).center;
  const cx = center.x, cy = center.y, cz = center.z;
  const world = mesh.matrixWorld.elements;
  const w0 = world[0], w1 = world[1], w2 = world[2];
  const w4 = world[4], w5 = world[5], w6 = world[6];
  const w8 = world[8], w9 = world[9], w10 = world[10];
  const w12 = world[12], w13 = world[13], w14 = world[14];
  const view = cameraLOD.matrixWorld.elements;
  const px = view[12], py = view[13], pz = view[14];

  for (let c = start, end = start + count; c < end; c++) {
    const id = candidates[c];
    const offset = id * 12;
    const m0 = matrices[offset], m4 = matrices[offset + 1], m8 = matrices[offset + 2];
    const m1 = matrices[offset + 4], m5 = matrices[offset + 5], m9 = matrices[offset + 6];
    const m2 = matrices[offset + 8], m6 = matrices[offset + 9], m10 = matrices[offset + 10];
    const lx = m0 * cx + m4 * cy + m8 * cz + matrices[offset + 3];
    const ly = m1 * cx + m5 * cy + m9 * cz + matrices[offset + 7];
    const lz = m2 * cx + m6 * cy + m10 * cz + matrices[offset + 11];
    const dx = w0 * lx + w4 * ly + w8 * lz + w12 - px;
    const dy = w1 * lx + w5 * ly + w9 * lz + w13 - py;
    const dz = w2 * lx + w6 * ly + w10 * lz + w14 - pz;
    const distanceSq = dx * dx + dy * dy + dz * dz;
    const current = state !== null ? state[id] : 0;
    const level = distance
      ? chooseDistanceLevel(distanceSq, current, thresholds, relaxedThresholds, levelCount)
      : chooseScreenSizeLevel(sizeFactor * getMaxScaleSq(m0, m1, m2, m4, m5, m6, m8, m9, m10), orthographic ? 1 : distanceSq, current, thresholds, relaxedThresholds, levelCount);

    if (state !== null) {
      state[id] = level;
    }

    if (onFrustumEnter !== null && !onFrustumEnter(id, camera, cameraLOD, level)) continue;
    arrays[level][counts[level]++] = id;
  }
}

function chooseDistanceLevel(distanceSq: number, current: number, thresholds: Float64Array, relaxedThresholds: Float64Array, levelCount: number): number {
  let level = 0;
  for (let i = 1; i < levelCount; i++) {
    if (distanceSq < (i === current ? relaxedThresholds[i] : thresholds[i])) break;
    level = i;
  }
  return level;
}

function chooseScreenSizeLevel(sizeSq: number, depthSq: number, current: number, thresholds: Float64Array, relaxedThresholds: Float64Array, levelCount: number): number {
  let level = 0;
  for (let i = 1; i < levelCount; i++) {
    if (sizeSq > (i === current ? relaxedThresholds[i] : thresholds[i]) * depthSq) break;
    level = i;
  }
  return level;
}

function getMaxScaleSq(m0: number, m1: number, m2: number, m4: number, m5: number, m6: number, m8: number, m9: number, m10: number): number {
  return Math.max(m0 * m0 + m1 * m1 + m2 * m2, m4 * m4 + m5 * m5 + m6 * m6, m8 * m8 + m9 * m9 + m10 * m10);
}

function writeLevelCounts(list: LODList): void {
  const levels = list.levels;
  const counts = list.counts;
  for (let i = 0, l = levels.length; i < l; i++) {
    levels[i].object.count = counts[i];
  }
}
