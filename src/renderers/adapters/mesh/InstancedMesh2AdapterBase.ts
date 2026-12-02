import type { BufferGeometry, Camera, Material } from 'three';
import type { InstancedMesh2, InstancedMesh2Adapter } from '../../../core/InstancedMesh2.js';
import type { LODInfoData, LODList } from '../../../core/LODInfo.js';
import type { OnFrustumEnterCallback } from '../../../features/FrustumCulling.js';
import type { RendererContext } from '../../RendererContext.js';
import { assertRendererContextActive } from '../../RendererContext.js';

class SelectionCache {
  public readonly view = new Float64Array(52);
  public readonly viewLOD = new Float64Array(32);
  public camera: Camera | null = null;
  public cameraLOD: Camera | null = null;
  public geometry: BufferGeometry | null = null;
  public onFrustumEnter: OnFrustumEnterCallback | null = null;
  public matrixVersion = -1;
  public selectionVersion = -1;
  public renderId = -1;
  public list: LODList | null = null;
  public objectCount = 0;
  public versions = new Float64Array(1);
  public counts = new Uint32Array(1);
}

/** @internal */
export abstract class InstancedMesh2AdapterBase implements InstancedMesh2Adapter {
  private readonly _main = new SelectionCache();
  private readonly _shadow = new SelectionCache();

  public constructor(protected readonly mesh: InstancedMesh2, protected readonly context: RendererContext) {}

  public prepareSelection(camera: Camera, renderId: number, cameraLOD = camera, transparent = false): void {
    const mesh = this.mesh;
    const owner = mesh._lodOwner;
    const adapter = owner === null ? this : owner._adapter;

    if (!adapter.select(camera, renderId, cameraLOD)) return;
    if (!mesh._sortObjects || cameraLOD !== camera) return;

    const version = mesh._indexBuffer.version;

    mesh.sortInstances(camera, transparent);
    adapter.followSort(mesh, version);
  }

  public select(camera: Camera, renderId: number, cameraLOD: Camera): boolean {
    const mesh = this.mesh;

    assertRendererContextActive(this.context);
    if (!mesh.autoFrustumCulling) {
      this._main.camera = null;
      this._shadow.camera = null;
      return false;
    }

    if (mesh._instanceIdEnd === 0) {
      mesh.performFrustumCulling(camera, cameraLOD);
    } else {
      this.selectCached(camera, renderId, cameraLOD);
    }

    return true;
  }

  public followSort(mesh: InstancedMesh2, previousVersion: number): void {
    const cache = this._main;
    const version = mesh._indexBuffer.version;
    const versions = cache.versions;

    for (let i = 0, l = cache.objectCount; i < l; i++) {
      if (getCachedObject(cache, i, this.mesh) === mesh && versions[i] === previousVersion) {
        versions[i] = version;
      }
    }
  }

  public prepareDraw(transparent = false): void {
    const mesh = this.mesh;
    const buffer = mesh._indexBuffer;
    mesh._matrixBuffer.prepare();
    buffer.prepare(mesh.count, mesh._sortedIndexVersion === buffer.version ? transparent : buffer.reversed);
    mesh._colorBuffer?.prepare();
    mesh._boneBuffer?.prepare();
    mesh._morphBuffer?.prepare();
    mesh._uniformBuffer?.prepare();
    mesh._animationBuffer?.prepare();
  }

  public resetInstance(_id: number): void {}

  public setGeometry(_geometry: BufferGeometry): void {}

  public invalidateShader(): void {}

  public abstract beforeRender(camera: Camera, material: Material): void;

  public beforeShadow(_camera: Camera, _shadowCamera: Camera, _depthMaterial: Material): void {}

  public afterDraw(): void {}

  public abstract dispose(): void;

  private selectCached(camera: Camera, renderId: number, cameraLOD: Camera): void {
    const mesh = this.mesh;
    const info = mesh._LODInfo;
    const list = info === null ? null : info.getPassList(camera, cameraLOD);
    const isShadowList = info !== null && list !== null && list === info.shadowRender;
    const cache = isShadowList ? this._shadow : this._main;

    if (this.isSelected(cache, camera, cameraLOD, renderId, list)) {
      if (info !== null) {
        restoreCounts(info, cache, mesh);
      }

      return;
    }

    mesh.performFrustumCulling(camera, cameraLOD);
    this.storeSelection(cache, camera, cameraLOD, renderId, list);
  }

  private isSelected(cache: SelectionCache, camera: Camera, cameraLOD: Camera, renderId: number, list: LODList | null): boolean {
    const mesh = this.mesh;
    if (cache.list !== list || !hasCachedPrefixes(cache, mesh)) return false;
    const geometry = mesh.geometry;
    const onFrustumEnter = mesh.onFrustumEnter;
    const lod = mesh._LODInfo !== null;
    if (!mesh._perObjectFrustumCulled && !lod && !mesh._sortObjects) {
      return cache.camera !== null && cache.selectionVersion === mesh._selectionVersion;
    }
    if (cache.camera !== camera || cache.geometry !== geometry || cache.onFrustumEnter !== onFrustumEnter
      || (onFrustumEnter !== null && cache.renderId !== renderId) || cache.matrixVersion !== mesh._matrixBuffer.version
      || cache.selectionVersion !== mesh._selectionVersion || (lod && cache.cameraLOD !== cameraLOD)) return false;
    const view = cache.view;
    const sphere = mesh.getCullingSphere();
    const center = sphere.center;
    return view[48] === center.x && view[49] === center.y && view[50] === center.z && view[51] === sphere.radius
      && equalsMatrix(view, 0, camera.projectionMatrix.elements) && equalsMatrix(view, 16, camera.matrixWorldInverse.elements)
      && equalsMatrix(view, 32, mesh.matrixWorld.elements)
      && (!lod || cameraLOD === camera
        || (equalsMatrix(cache.viewLOD, 0, cameraLOD.projectionMatrix.elements) && equalsMatrix(cache.viewLOD, 16, cameraLOD.matrixWorld.elements)));
  }

  private storeSelection(cache: SelectionCache, camera: Camera, cameraLOD: Camera, renderId: number, list: LODList | null): void {
    const mesh = this.mesh;

    storeView(cache, camera, cameraLOD, mesh);
    cache.camera = camera;
    cache.cameraLOD = cameraLOD;
    cache.geometry = mesh.geometry;
    cache.onFrustumEnter = mesh.onFrustumEnter;
    cache.matrixVersion = mesh._matrixBuffer.version;
    cache.selectionVersion = mesh._selectionVersion;
    cache.renderId = renderId;
    storePrefixes(cache, list, mesh);
  }
}

function storeView(cache: SelectionCache, camera: Camera, cameraLOD: Camera, mesh: InstancedMesh2): void {
  const view = cache.view;
  const sphere = mesh.getCullingSphere();
  const center = sphere.center;

  storeMatrix(view, 0, camera.projectionMatrix.elements);
  storeMatrix(view, 16, camera.matrixWorldInverse.elements);
  storeMatrix(view, 32, mesh.matrixWorld.elements);
  view[48] = center.x;
  view[49] = center.y;
  view[50] = center.z;
  view[51] = sphere.radius;
  if (cameraLOD === camera) return;

  storeMatrix(cache.viewLOD, 0, cameraLOD.projectionMatrix.elements);
  storeMatrix(cache.viewLOD, 16, cameraLOD.matrixWorld.elements);
}

function getCachedObject(cache: SelectionCache, index: number, mesh: InstancedMesh2): InstancedMesh2 {
  const list = cache.list;

  return list === null ? mesh : list.levels[index].object;
}

function storePrefixes(cache: SelectionCache, list: LODList | null, mesh: InstancedMesh2): void {
  const objectCount = list === null ? 1 : list.levels.length;

  if (cache.versions.length < objectCount) {
    cache.versions = new Float64Array(objectCount);
    cache.counts = new Uint32Array(objectCount);
  }

  cache.list = list;
  cache.objectCount = objectCount;

  const versions = cache.versions;
  const counts = cache.counts;

  for (let i = 0; i < objectCount; i++) {
    const object = getCachedObject(cache, i, mesh);

    versions[i] = object._indexBuffer.version;
    counts[i] = object.count;
  }
}

function hasCachedPrefixes(cache: SelectionCache, mesh: InstancedMesh2): boolean {
  const versions = cache.versions;
  const objectCount = cache.objectCount;

  for (let i = 0; i < objectCount; i++) {
    if (getCachedObject(cache, i, mesh)._indexBuffer.version !== versions[i]) return false;
  }

  return objectCount > 0;
}

function restoreCounts(info: LODInfoData, cache: SelectionCache, mesh: InstancedMesh2): void {
  const objects = info.objects;
  const counts = cache.counts;

  for (let i = 0, l = objects.length; i < l; i++) {
    objects[i].count = 0;
  }

  for (let i = 0, l = cache.objectCount; i < l; i++) {
    getCachedObject(cache, i, mesh).count = counts[i];
  }
}

function equalsMatrix(target: Float64Array, offset: number, elements: number[]): boolean {
  for (let i = 0; i < 16; i++) {
    if (target[offset + i] !== elements[i]) return false;
  }
  return true;
}

function storeMatrix(target: Float64Array, offset: number, elements: number[]): void {
  target[offset] = elements[0];
  target[offset + 1] = elements[1];
  target[offset + 2] = elements[2];
  target[offset + 3] = elements[3];
  target[offset + 4] = elements[4];
  target[offset + 5] = elements[5];
  target[offset + 6] = elements[6];
  target[offset + 7] = elements[7];
  target[offset + 8] = elements[8];
  target[offset + 9] = elements[9];
  target[offset + 10] = elements[10];
  target[offset + 11] = elements[11];
  target[offset + 12] = elements[12];
  target[offset + 13] = elements[13];
  target[offset + 14] = elements[14];
  target[offset + 15] = elements[15];
}
