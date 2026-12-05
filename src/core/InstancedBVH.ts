import type {
  BVHNode, CoordinateSystem as BVHCoordinateSystem, Frustum, onFrustumIntersectionCallback, onFrustumIntersectionLODCallback,
  onIntersectionCallback, onIntersectionRayCallback
} from 'bvh.js';
import {
  box3ToArray, BVH, HybridBuilder, vec3ToArray, WebGLCoordinateSystem as BVHWebGLCoordinateSystem,
  WebGPUCoordinateSystem as BVHWebGPUCoordinateSystem
} from 'bvh.js';
import type { CoordinateSystem, Matrix4, Raycaster } from 'three';
import type { Box3 } from 'three';
import { WebGLCoordinateSystem, WebGPUCoordinateSystem } from 'three';
import { writeSphereBox, writeTransformedBox } from '../utils/conservativeBoxes.js';
import { applyInverseSimilarityToPoint, getUniformScaleSqFromArray } from '../utils/matrixArray.js';
import type { InstancedMesh2 } from './InstancedMesh2.js';
import { LeafBounds } from './LeafBounds.js';
import type { LODList } from './LODInfo.js';

/** Dynamic BVH of the instances of an `InstancedMesh2`, in mesh-local space, created by `InstancedMesh2.computeBVH`. */
export class InstancedBVH {
  /** The mesh whose instances are indexed. */
  public readonly target: InstancedMesh2;
  /** The bvh.js structure. */
  public readonly bvh: BVH<unknown, number>;
  /** Leaf of each stable ID, `undefined` for IDs without a leaf. Its length is the mesh capacity. */
  public readonly nodes: (BVHNode<unknown, number> | undefined)[];
  protected readonly _margin: number;
  protected _accurateCulling: boolean;
  /** What every leaf box encloses, read by each build. */
  protected readonly _leaves: LeafBounds;
  protected readonly _origin = new Float64Array(3);
  protected readonly _direction = new Float64Array(3);
  protected readonly _box = new Float64Array(6);
  protected readonly _cameraPosition = new Float64Array(3);
  protected _levels = new Float64Array(0);
  protected _onFrustumIntersection: onFrustumIntersectionCallback<unknown, number> | null = null;
  protected readonly _onFrustumIntersectionWithoutMargin = (node: BVHNode<unknown, number>, frustum?: Frustum, mask?: number): void => {
    if ((frustum as Frustum).isIntersectedMargin(node.box, mask as number, this._margin)) {
      (this._onFrustumIntersection as onFrustumIntersectionCallback<unknown, number>)(node);
    }
  };

  protected _onFrustumIntersectionLOD: onFrustumIntersectionLODCallback<unknown, number> | null = null;
  protected readonly _onFrustumIntersectionLODWithoutMargin = (node: BVHNode<unknown, number>, level: number, frustum?: Frustum, mask?: number): void => {
    if ((frustum as Frustum).isIntersectedMargin(node.box, mask as number, this._margin)) {
      (this._onFrustumIntersectionLOD as onFrustumIntersectionLODCallback<unknown, number>)(node, level);
    }
  };

  /**
   * @param margin Expansion of each leaf box.
   * @param getBBoxFromBSphere Builds leaf boxes from the geometry bounding sphere when it is centered at the origin.
   * @param accurateCulling With margin > 0, culling tests leaf boxes without the margin.
   */
  public constructor(target: InstancedMesh2, margin = 0, getBBoxFromBSphere = false, accurateCulling = true) {
    if (!Number.isFinite(margin) || margin < 0) throw new RangeError('BVH margin must be a finite number >= 0.');

    this.target = target;
    this._margin = margin;
    this._accurateCulling = accurateCulling;
    this._leaves = new LeafBounds(getBBoxFromBSphere);
    this._leaves.box.copy(target.getCullingBox());
    this.nodes = new Array<BVHNode<unknown, number> | undefined>(target._capacity);
    this.bvh = new BVH(new HybridBuilder());
  }

  /** Expansion of each leaf box, for moving instances. */
  public get margin(): number {
    return this._margin;
  }

  /** With margin > 0, culling tests leaf boxes without the margin. */
  public get accurateCulling(): boolean {
    return this._accurateCulling;
  }

  public set accurateCulling(value: boolean) {
    this._accurateCulling = value;
    this.target._selectionVersion++;
  }

  /** Rebuilds the tree from every active instance, reading the current geometry bounds. */
  // eslint-disable-next-line max-lines-per-function -- hot path: one specialized loop per box kind, measured faster than one loop with a branch or a separate method
  public create(): void {
    const target = this.target;
    const leaves = this._leaves;

    this.clear();
    leaves.read(target);

    const count = target._activeInstanceCount;

    if (count === 0 || !leaves.hasBounds) return;

    const end = target._instanceIdEnd;
    const matrices = target._matrixBuffer.array;
    const boxes = new Array<Float32Array>(count);
    const objects = new Uint32Array(count);
    let index = 0;

    if (leaves.useSphere) {
      const radius = leaves.radius;

      for (let id = 0; id < end; id++) {
        if (!target.getActiveAt(id)) continue;

        const box = new Float32Array(6);

        writeSphereBox(matrices, id * 12, radius, box);
        boxes[index] = box;
        objects[index++] = id;
      }
    } else {
      const centerX = leaves.centerX, centerY = leaves.centerY, centerZ = leaves.centerZ;
      const extentX = leaves.extentX, extentY = leaves.extentY, extentZ = leaves.extentZ;

      for (let id = 0; id < end; id++) {
        if (!target.getActiveAt(id)) continue;

        const box = new Float32Array(6);

        writeTransformedBox(matrices, id * 12, centerX, centerY, centerZ, extentX, extentY, extentZ, box);
        boxes[index] = box;
        objects[index++] = id;
      }
    }

    const nodes = this.nodes;

    this.bvh.createFromArray(objects as unknown as number[], boxes, (node) => {
      nodes[node.object as number] = node;
    }, this._margin);
  }

  /** Inserts the leaf of an active ID without a leaf. */
  public insert(id: number): void {
    const leaves = this._leaves;

    if (!leaves.hasBounds) return;

    const box = new Float32Array(6);

    leaves.write(this.target._matrixBuffer.array, id * 12, box);
    this.nodes[id] = this.bvh.insert(id, box, this._margin);
  }

  /** Inserts the leaves of active IDs without a leaf, one at a time. */
  public insertRange(ids: number[]): void {
    for (let i = 0, l = ids.length; i < l; i++) {
      this.insert(ids[i]);
    }
  }

  /** Recomputes the leaf box of an ID from its matrix. */
  public move(id: number): void {
    const node = this.nodes[id];

    if (node === undefined) return;

    this._leaves.write(this.target._matrixBuffer.array, id * 12, node.box);
    this.bvh.move(node, this._margin);
  }

  /** Removes the leaf of an ID. */
  public delete(id: number): void {
    const node = this.nodes[id];

    if (node === undefined) return;

    this.bvh.delete(node);
    this.nodes[id] = undefined;
  }

  /** Removes every leaf. */
  public clear(): void {
    this.bvh.clear();
    this.nodes.fill(undefined);
  }

  /** @internal Rebuilds the tree when the culling bounds of the target differ from those its leaves were built from. */
  public updateBounds(): void {
    const target = this.target;
    const leaves = this._leaves;
    const sameBounds = target.getCullingBox().equals(leaves.box)
      && (!leaves.useSphere || target.getCullingSphere().radius === leaves.radius);

    if (sameBounds) return;

    this.create();
  }

  /** @internal */
  public resizeNodes(capacity: number): void {
    this.nodes.length = capacity;
  }

  /**
   * Reports the leaves whose boxes intersect a frustum.
   * @param projScreenMatrix Projection, view and mesh world matrix product: the frustum in mesh-local space.
   */
  public frustumCulling(
    projScreenMatrix: Matrix4, onFrustumIntersection: onFrustumIntersectionCallback<unknown, number>,
    coordinateSystem: CoordinateSystem = WebGLCoordinateSystem, reversedDepth = false
  ): void {
    const bvh = this.bvh;

    bvh.frustum.coordinateSystem = getBVHCoordinateSystem(coordinateSystem, reversedDepth);
    if (!this.cullsWithoutMargin()) {
      bvh.frustumCulling(projScreenMatrix.elements, onFrustumIntersection);
      return;
    }

    const previous = this._onFrustumIntersection;

    this._onFrustumIntersection = onFrustumIntersection;
    bvh.frustumCulling(projScreenMatrix.elements, this._onFrustumIntersectionWithoutMargin);
    this._onFrustumIntersection = previous;
  }

  /**
   * @internal As `frustumCulling`, with the distance level each subtree proves, or `null` when it crosses a threshold.
   * @returns `false`, without reporting leaves, when the world matrix has a nonuniform or zero scale.
   */
  public frustumCullingLOD(
    projScreenMatrix: Matrix4, matrixWorld: Matrix4, cameraMatrixWorld: Matrix4, list: LODList,
    onFrustumIntersection: onFrustumIntersectionLODCallback<unknown, number>, coordinateSystem: CoordinateSystem = WebGLCoordinateSystem,
    reversedDepth = false
  ): boolean {
    const world = matrixWorld.elements;
    const scaleSq = getUniformScaleSqFromArray(world);

    if (!(scaleSq > 0)) return false;

    const camera = cameraMatrixWorld.elements;
    const position = this._cameraPosition;
    const levels = this.writeLocalThresholds(list, scaleSq);

    applyInverseSimilarityToPoint(world, scaleSq, camera[12], camera[13], camera[14], position);
    this.bvh.frustum.coordinateSystem = getBVHCoordinateSystem(coordinateSystem, reversedDepth);
    this.reportLODIntersections(projScreenMatrix.elements, position, levels, onFrustumIntersection);
    return true;
  }

  /** @internal Whether every leaf box contains the instance point at `(x, y, z)`. */
  public boundsContain(x: number, y: number, z: number): boolean {
    const leaves = this._leaves;

    if (leaves.useSphere) return x * x + y * y + z * z <= leaves.radius * leaves.radius;

    const box = leaves.box;
    const min = box.min;
    const max = box.max;

    return x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z;
  }

  /**
   * Reports the leaves whose boxes are crossed by a ray between `near` and `far`.
   * @param raycaster Raycaster whose ray is in mesh-local space.
   */
  public raycast(raycaster: Raycaster, onIntersection: onIntersectionRayCallback<number>): void {
    const ray = raycaster.ray;
    const origin = this._origin;
    const direction = this._direction;

    vec3ToArray(ray.origin, origin);
    vec3ToArray(ray.direction, direction);
    this.bvh.rayIntersections(direction, origin, onIntersection, raycaster.near, raycaster.far);
  }

  /**
   * Reports the leaves whose boxes intersect a box.
   * @param target Box in mesh-local space.
   * @param onIntersection Returning `true` stops the query.
   * @returns `true` if a callback stopped the query.
   */
  public intersectBox(target: Box3, onIntersection: onIntersectionCallback<number>): boolean {
    const box = this._box;

    box3ToArray(target, box);
    return this.bvh.intersectsBox(box, onIntersection);
  }

  private cullsWithoutMargin(): boolean {
    return this._margin > 0 && this._accurateCulling;
  }

  private writeLocalThresholds(list: LODList, scaleSq: number): Float64Array {
    const thresholds = list.thresholds;
    const levelCount = list.levels.length;

    if (this._levels.length !== levelCount) {
      this._levels = new Float64Array(levelCount);
    }

    const levels = this._levels;

    for (let i = 1; i < levelCount; i++) {
      levels[i] = thresholds[i] / scaleSq;
    }

    return levels;
  }

  private reportLODIntersections(
    projScreenMatrix: number[], position: Float64Array, levels: Float64Array,
    onFrustumIntersection: onFrustumIntersectionLODCallback<unknown, number>
  ): void {
    const bvh = this.bvh;

    if (!this.cullsWithoutMargin()) {
      bvh.frustumCullingLOD(projScreenMatrix, position, levels, onFrustumIntersection);
      return;
    }

    const previous = this._onFrustumIntersectionLOD;

    this._onFrustumIntersectionLOD = onFrustumIntersection;
    bvh.frustumCullingLOD(projScreenMatrix, position, levels, this._onFrustumIntersectionLODWithoutMargin);
    this._onFrustumIntersectionLOD = previous;
  }
}

function getBVHCoordinateSystem(coordinateSystem: CoordinateSystem, reversedDepth: boolean): BVHCoordinateSystem {
  return reversedDepth || coordinateSystem === WebGPUCoordinateSystem ? BVHWebGPUCoordinateSystem : BVHWebGLCoordinateSystem;
}
