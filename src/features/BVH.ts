import { InstancedBVH } from '../core/InstancedBVH.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import './LOD.js';

/** Options of `computeBVH`. */
export interface BVHParams {
  /**
   * Expansion of each leaf box: faster updates of moving instances, slower culling and raycasting. Use 0 for static instances.
   * @default 0
   */
  margin?: number;
  /**
   * Builds leaf boxes from the geometry bounding sphere, which must be centered at the origin: faster but looser.
   * @default false
   */
  getBBoxFromBSphere?: boolean;
  /**
   * With `margin > 0`, culling tests leaf boxes without the margin.
   * @default true
   */
  accurateCulling?: boolean;
}

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Creates the BVH of the instances, updated automatically afterwards. Create it after assigning the instance matrices.
     * An existing BVH is rebuilt with its configuration: call `disposeBVH()` first to change it.
     */
    computeBVH(config?: BVHParams): void;
    /** Disposes of the BVH: culling and raycasting return to the linear approach. */
    disposeBVH(): void;
  }
}

InstancedMesh2.prototype.computeBVH = function (this: InstancedMesh2, config = {}) {
  this.assertNotLODLevel();
  let bvh = this._bvh;
  if (bvh === null) {
    bvh = new InstancedBVH(this, config.margin, config.getBBoxFromBSphere, config.accurateCulling);
    this._bvh = bvh;
  }
  bvh.create();
  this._selectionVersion++;
};

InstancedMesh2.prototype.disposeBVH = function (this: InstancedMesh2) {
  this.bvh = null;
};
