import type {
  Box3, BufferAttribute, BufferGeometry, Camera, Group, InterleavedBufferAttribute, Material, Object3DEventMap, Scene, Skeleton,
  Sphere, WebGLRenderer
} from 'three';
import { Matrix4, Mesh } from 'three';
import { getRendererContext } from '../install/ActiveInstallation.js';
import type { OnFrustumEnterCallback } from '../features/FrustumCulling.js';
import { getCrossFadeLevel, playbackRowSize } from '../utils/animationRecords.js';
import type { InstanceUniformLayout } from '../utils/uniformLayout.js';
import { DrawIndexBuffer } from './DrawIndexBuffer.js';
import { InstanceBuffer } from './InstanceBuffer.js';
import type { InstanceDataBuffer } from './InstanceBuffer.js';
import type { InstancedBVH } from './InstancedBVH.js';
import { InstancedEntity } from './InstancedEntity.js';
import type { LODInfo, LODInfoData } from './LODInfo.js';
import type { MorphAnimationBake } from './MorphAnimationBake.js';
import type { MorphBounds } from './MorphBounds.js';
import type { SkeletalAnimationBake } from './SkeletalAnimationBake.js';
import type { SkinBounds } from './SkinBounds.js';

/** A bake whose clips instances play on the GPU. */
export type AnimationBake = SkeletalAnimationBake | MorphAnimationBake;

export interface InstancedMesh2Params<TPersistent extends boolean = boolean> {
  capacity?: number;
  maxCapacity?: number;
  createEntityArray?: TPersistent;
  allowsEuler?: boolean;
  /**
   * Whether LOD levels are chosen by distance from the LOD camera (`true`) or by screen size.
   * @default true
   */
  useDistanceForLOD?: boolean;
  /** @internal Owner whose instances this LOD level draws. */
  lodOwner?: InstancedMesh2 | null;
}

/** Requires an explicit true option when the mesh type guarantees persistent entities. */
export type InstancedMesh2ConstructorArgs<TPersistent extends boolean> = [TPersistent] extends [true]
  ? [options: InstancedMesh2Params<TPersistent> & { createEntityArray: true }]
  : [options?: InstancedMesh2Params<TPersistent>];

/** @internal */
export interface InstancedMesh2Adapter {
  prepareSelection(camera: Camera, renderId: number, cameraLOD?: Camera, transparent?: boolean): void;
  select(camera: Camera, renderId: number, cameraLOD: Camera): boolean;
  followSort(mesh: InstancedMesh2, previousVersion: number): void;
  prepareDraw(transparent?: boolean): void;
  resetInstance(id: number): void;
  setGeometry(geometry: BufferGeometry): void;
  invalidateShader(): void;
  beforeRender(camera: Camera, material: Material): void;
  beforeShadow(camera: Camera, shadowCamera: Camera, depthMaterial: Material): void;
  afterDraw(): void;
  dispose(): void;
}

export class InstancedMesh2<
  TGeometry extends BufferGeometry = BufferGeometry,
  TMaterial extends Material | Material[] = Material | Material[],
  TEventMap extends Object3DEventMap = Object3DEventMap,
  TPersistent extends boolean = boolean
> extends Mesh<TGeometry, TMaterial, TEventMap> {
  public override readonly type = 'InstancedMesh2';
  public readonly isInstancedMesh2 = true;
  /** @internal */ public readonly _adapter: InstancedMesh2Adapter;
  /** @internal Storage of the `geometry` accessor, created by the assignment in the `Mesh` constructor. */
  declare public _geometry: TGeometry;

  /** @internal */ public readonly _indexBuffer: DrawIndexBuffer;
  /** @internal */
  public readonly _matrixBuffer: InstanceBuffer;
  /** @internal */ public _colorBuffer: InstanceBuffer | null = null;
  /** @internal Shared with LOD levels; sized by the first captured pose (`_posesAllocated`). */
  public _boneBuffer: InstanceBuffer | null = null;
  /** @internal Morph weights of the owner, shared with its LOD levels: `_morphCount` weights per ID, padded to rows of four. */
  public _morphBuffer: InstanceBuffer | null = null;
  /** @internal Per-instance uniforms of the owner, shared with its LOD levels: `_uniformLayout.rows` vec4 rows per ID. */
  public _uniformBuffer: InstanceBuffer | null = null;
  /** @internal Baked playback records of the owner, shared with its LOD levels: 4 values per ID, 12 with crossfade. */
  public _animationBuffer: InstanceBuffer | null = null;
  /** @internal Packing of the per-instance uniforms, shared with LOD levels. */ public _uniformLayout: InstanceUniformLayout | null = null;
  public instances: InstancedEntity[] | null = null;
  /** @internal */ public _bvh: InstancedBVH | null = null;
  protected _availabilityArray: boolean[];
  protected readonly _freeIds: number[] = [];
  /** @internal */ public readonly _tempInstance: InstancedEntity;

  public readonly maxCapacity: number;
  public readonly allowsEuler: boolean;
  public readonly createEntityArray: TPersistent;
  /** Whether LOD levels are chosen by distance from the LOD camera (`true`) or by screen size. Fixed at construction. */
  public readonly useDistanceForLOD: boolean;
  /** @internal Owner of a LOD level, `null` for other meshes. */
  public readonly _lodOwner: InstancedMesh2 | null;
  /** @internal The LOD owner for a level, the mesh itself otherwise. */
  public _instanceOwner: InstancedMesh2 = this;
  /** @internal */ public _LODInfo: LODInfoData | null = null;
  /** @internal */ public _capacity: number;
  public get capacity(): number { return this._capacity; }
  /** Number of active instances, hidden ones included. LOD levels report their owner's. */
  public get instancesCount(): number { return this._instanceOwner._activeInstanceCount; }

  /** Instance matrices. */
  public get matricesBuffer(): InstanceDataBuffer { return this._matrixBuffer; }
  /** Instance colors and opacities, `null` until the first `setColorAt` or `setOpacityAt`. */
  public get colorsBuffer(): InstanceDataBuffer | null { return this._instanceOwner._colorBuffer; }
  /** Captured bone poses, `null` until the first `setBonesAt` or `setBoneMatricesAt`. */
  public get bonesBuffer(): InstanceDataBuffer | null { return this._instanceOwner._posesAllocated ? this._boneBuffer : null; }
  /** Morph target weights, `null` until the first `setMorphAt`. */
  public get morphBuffer(): InstanceDataBuffer | null { return this._instanceOwner._morphBuffer; }
  /** Per-instance uniforms, `null` until `initUniformsPerInstance`. */
  public get uniformsBuffer(): InstanceDataBuffer | null { return this._instanceOwner._uniformBuffer; }
  /** Baked playback records, `null` without `setAnimationBake`. */
  public get animationsBuffer(): InstanceDataBuffer | null { return this._instanceOwner._animationBuffer; }

  /** BVH of the instances, created with `computeBVH`. */
  public get bvh(): InstancedBVH | null { return this._bvh; }
  public set bvh(value: InstancedBVH | null) {
    this._bvh = value;
    this._selectionVersion++;
  }

  /** LOD configuration, `null` until the first level is added. */
  public get LODInfo(): LODInfo | null { return this._LODInfo; }

  /** Skeleton whose poses the instances store, `null` until `initSkeleton`. */
  public get skeleton(): Skeleton | null { return this._instanceOwner._skeleton; }

  /** Bind matrix of the poses, as `SkinnedMesh.bindMatrix`, set by `initSkeleton`. */
  public get bindMatrix(): Matrix4 { return getBindMatrices(this._instanceOwner)[0]; }

  /** Inverse of `bindMatrix`, set with it. */
  public get bindMatrixInverse(): Matrix4 { return getBindMatrices(this._instanceOwner)[1]; }

  /** Read-only box of every declared pose in pose space, used instead of the geometry bounds; `null` without skeleton. */
  public get skinBoundingBox(): Box3 | null {
    const owner = this._instanceOwner;
    const bounds = owner._skinBounds;

    if (bounds === null) return null;

    return bounds.box;
  }

  /** Bake played by the instances, set with `setAnimationBake`. */
  public get animationBake(): AnimationBake | null {
    const owner = this._instanceOwner;

    return owner._skeletalBake ?? owner._morphBake;
  }

  /** Crossfade level of the playback records (0 without bake), set with `setAnimationBake`. */
  public get animationCrossFade(): 0 | 1 | 2 { return getCrossFadeLevel(this._instanceOwner._animationBuffer?.itemSize ?? playbackRowSize); }

  /**
   * Clock of baked playback in seconds, advanced by the application.
   * @default 0
   */
  public get animationTime(): number { return this._instanceOwner._animationTime; }
  public set animationTime(value: number) { this.setAnimationTime(value); }

  /**
   * Whether baked playback of this mesh blends the two nearest frames (`true`) or reads the nearest one (`false`).
   * @default true
   */
  public get interpolateFrames(): boolean { return this._interpolateFrames; }
  public set interpolateFrames(value: boolean) { this.setInterpolateFrames(value); }

  /**
   * Whether the instances are sorted by view depth before each main-pass draw.
   * @default false
   */
  public get sortObjects(): boolean { return this._sortObjects; }
  public set sortObjects(value: boolean) {
    this._sortObjects = value;
    this._instanceOwner._selectionVersion++;
  }

  /**
   * Whether selection tests each instance against the camera frustum.
   * @default true
   */
  public get perObjectFrustumCulled(): boolean { return this._instanceOwner._perObjectFrustumCulled; }
  public set perObjectFrustumCulled(value: boolean) {
    const owner = this._instanceOwner;

    owner._perObjectFrustumCulled = value;
    owner._selectionVersion++;
  }

  public boundingBox: Box3 | null = null;
  public boundingSphere: Sphere | null = null;
  /** @internal */ public _sortObjects = false;
  /** @internal Index-buffer version written by the last sort; selections write other versions. */ public _sortedIndexVersion = -1;
  public onFrustumEnter: OnFrustumEnterCallback | null = null;
  public autoFrustumCulling = true;
  public autoUpdateBVH = true;
  /** @internal */ public _skeleton: Skeleton | null = null;
  /** @internal `bindMatrix` and `bindMatrixInverse`, created on first access. */ public _bindMatrices: [Matrix4, Matrix4] | null = null;
  /** @internal */ public _skinBounds: SkinBounds | null = null;
  /** @internal Weight count fixed by the first `setMorphAt` of the owner. */ public _morphCount = 0;
  /** @internal Whether `_boneBuffer` holds captured poses. */ public _posesAllocated = false;
  /** @internal `animationBake` when it is a skeletal bake, `null` otherwise. */ public _skeletalBake: SkeletalAnimationBake | null = null;
  /** @internal `animationBake` when it is a morph bake, `null` otherwise. */ public _morphBake: MorphAnimationBake | null = null;
  /** @internal Culling bounds with a morph bake, computed whenever the bake, its frames or the geometry change. */
  public _morphBounds: MorphBounds | null = null;
  /** @internal Weak reference to this mesh registered in the owners of its bake, created by the first `setAnimationBake`. */
  public _bakeOwnerRef: WeakRef<InstancedMesh2> | null = null;
  /** @internal */ public _animationTime = 0;
  /** @internal Frames of the bake included in the skin bounds. */ public _bakedBoundsFrames = 0;
  /** @internal */ public _interpolateFrames = true;
  /** @internal `skinWeight` attribute and index whose influence count `_skinInfluences` caches. */
  public _skinWeights: BufferAttribute | InterleavedBufferAttribute | null = null;
  /** @internal */ public _skinWeightsVersion = -1;
  /** @internal */ public _skinWeightsIndex: BufferAttribute | null = null;
  /** @internal */ public _skinWeightsIndexVersion = -1;
  /** @internal Skin influences the drawn geometry uses, 1–4. */ public _skinInfluences = 4;
  /** @internal Skin influences built into the node graphs of this mesh, 0 before a skinned graph is built. */
  public _builtSkinInfluences = 0;

  /** @internal */ public _activeInstanceCount = 0;
  /** @internal */ public _instanceIdEnd = 0;
  /** @internal */ public _perObjectFrustumCulled = true;
  /** @internal Revision of the inputs of selection besides matrices: visibility, occupancy and lifecycle. */
  public _selectionVersion = 0;

  public constructor(geometry: TGeometry, material: TMaterial, ...args: InstancedMesh2ConstructorArgs<TPersistent>);
  public constructor(geometry: TGeometry, material: TMaterial, options: InstancedMesh2Params = {}) {
    super(geometry, material);

    const owner = options.lodOwner ?? null;
    const maxCapacity = options.maxCapacity ?? Infinity;
    const capacity = Math.min(options.capacity ?? 0, maxCapacity);

    this.count = 0;
    this.maxCapacity = maxCapacity;
    this._capacity = capacity;
    this.allowsEuler = options.allowsEuler ?? false;
    this.createEntityArray = (options.createEntityArray ?? false) as TPersistent;
    this.useDistanceForLOD = options.useDistanceForLOD ?? true;
    this._lodOwner = owner;
    this._matrixBuffer = owner === null ? new InstanceBuffer(12, capacity) : owner._matrixBuffer;
    this._availabilityArray = owner === null ? new Array<boolean>(capacity * 2).fill(false) : owner._availabilityArray;
    shareOwnerData(this, owner);
    this._indexBuffer = new DrawIndexBuffer(this, capacity);
    this._tempInstance = new InstancedEntity(this, -1, this.allowsEuler);
    this._adapter = getRendererContext().createMeshAdapter(this);
  }

  /**
   * Copies `source` into this mesh, with an independent copy of its instances and new LOD levels.
   * @param recursive Whether children other than LOD levels are cloned.
   */
  public override copy(source: this, recursive = true): this {
    if (source === this) return this;
    this.prepareCopy(source);
    super.copy(source, false);
    this.copyInstancesFrom(source, recursive);
    return this;
  }

  /** Frees the GPU resources of the mesh and of its LOD levels; CPU data are kept, so the mesh can be drawn again. */
  public override dispose(): void {
    super.dispose();
    this.disposeResources();
  }

  /** @internal */
  public override onBeforeRender(_renderer: WebGLRenderer, _scene: Scene, camera: Camera, _geometry: BufferGeometry, material: Material, _group: Group): void {
    this._adapter.beforeRender(camera, material);
  }

  /** @internal */
  public override onAfterRender(_renderer: WebGLRenderer, _scene: Scene, _camera: Camera, _geometry: BufferGeometry, _material: Material, _group: Group): void {
    this._adapter.afterDraw();
  }

  /** @internal */
  public override onBeforeShadow(
    _renderer: WebGLRenderer, _scene: Scene, camera: Camera, shadowCamera: Camera, _geometry: BufferGeometry, depthMaterial: Material,
    _group: Group
  ): void {
    this._adapter.beforeShadow(camera, shadowCamera, depthMaterial);
  }

  /** @internal */
  public override onAfterShadow(
    _renderer: WebGLRenderer, _scene: Scene, _camera: Camera, _shadowCamera: Camera, _geometry: BufferGeometry, _depthMaterial: Material,
    _group: Group
  ): void {
    this._adapter.afterDraw();
  }
}

function shareOwnerData(level: InstancedMesh2, owner: InstancedMesh2 | null): void {
  if (owner === null) return;

  level._instanceOwner = owner;
  level._colorBuffer = owner._colorBuffer;
  level._boneBuffer = owner._boneBuffer;
  level._morphBuffer = owner._morphBuffer;
  level._uniformBuffer = owner._uniformBuffer;
  level._uniformLayout = owner._uniformLayout;
  level._animationBuffer = owner._animationBuffer;
  level._sortObjects = owner._sortObjects;
}

function getBindMatrices(mesh: InstancedMesh2): [Matrix4, Matrix4] {
  return mesh._bindMatrices ??= [new Matrix4(), new Matrix4()];
}

Object.defineProperty(InstancedMesh2.prototype, 'geometry', {
  get: function (this: InstancedMesh2): BufferGeometry {
    return this._geometry;
  },
  /** Also runs inside the `Mesh` constructor, before the class fields exist. */
  set: function (this: InstancedMesh2, geometry: BufferGeometry): void {
    const previous = this._geometry as BufferGeometry | undefined;
    const adapter = this._adapter as InstancedMesh2Adapter | undefined;
    const bvh = this._bvh as InstancedBVH | null | undefined;
    const hasBVH = bvh !== undefined && bvh !== null;

    this._geometry = geometry;
    if (adapter !== undefined) {
      adapter.setGeometry(geometry);
    }

    if (hasBVH && geometry !== previous) {
      this.bvh = null;
    }

    const morphBake = this._morphBake as MorphAnimationBake | null | undefined;

    if (morphBake !== undefined && morphBake !== null && geometry !== previous) {
      this.refreshBakeBounds();
    }
  },
  configurable: true
});
