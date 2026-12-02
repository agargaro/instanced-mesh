import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments } from 'three';
import type { InstancedMesh2 } from '@three.ez/instanced-mesh';

/** The twelve edges of a box as pairs of corners; bit 0 of a corner picks max x, bit 1 max y, bit 2 max z. */
const edges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/**
 * The boxes of one level of the BVH of a mesh, as lines in its local space: add them to the mesh or to an untransformed
 * parent. `update` rebuilds them from the nodes, so they follow the instances that move.
 */
export class BVHBoxes extends LineSegments<BufferGeometry, LineBasicMaterial> {
  /** Depth of the nodes drawn; leaves above it are drawn too. */
  public level = 0;
  private readonly _positions: Float32Array;

  /** Draws at most `2 ** maxLevel` boxes. */
  public constructor(maxLevel: number, color = 0xffffff, opacity = 0.35) {
    const positions = new Float32Array(2 ** maxLevel * edges.length * 3);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    super(geometry, new LineBasicMaterial({ color, transparent: true, opacity }));
    this._positions = positions;
    this.frustumCulled = false;
  }

  /** Rebuilds the boxes from the BVH of `mesh`; without one, draws nothing. */
  public update(mesh: InstancedMesh2): void {
    const positions = this._positions;
    const level = this.level;
    let offset = 0;
    mesh.bvh?.bvh.traverse((node, depth) => {
      if (depth < level && node.object === undefined) return false;
      const box = node.box;
      for (const corner of edges) {
        positions[offset++] = box[(corner & 1) === 0 ? 0 : 1];
        positions[offset++] = box[(corner & 2) === 0 ? 2 : 3];
        positions[offset++] = box[(corner & 4) === 0 ? 4 : 5];
      }
      return true;
    });
    this.geometry.setDrawRange(0, offset / 3);
    this.geometry.getAttribute('position').needsUpdate = true;
  }
}
