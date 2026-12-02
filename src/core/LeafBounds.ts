import type { Sphere } from 'three';
import { Box3 } from 'three';
import { writeSphereBox, writeTransformedBox } from '../utils/conservativeBoxes.js';
import type { InstancedMesh2 } from './InstancedMesh2.js';

/** What the box of every BVH leaf encloses, read from the culling bounds of the indexed mesh. */
export class LeafBounds {
  /** Builds leaves from the culling sphere when it is centered at the origin. */
  public readonly fromSphere: boolean;
  /** Culling box read by the last build, copied. */
  public readonly box = new Box3();
  /** Whether leaves bound the culling sphere (`radius`) instead of the box (`center*`, `extent*`). */
  public useSphere = false;
  /** Whether the bounds are not empty: empty bounds produce no leaves. */
  public hasBounds = false;
  public centerX = 0;
  public centerY = 0;
  public centerZ = 0;
  public extentX = 0;
  public extentY = 0;
  public extentZ = 0;
  public radius = 0;

  public constructor(fromSphere: boolean) {
    this.fromSphere = fromSphere;
  }

  /** Reads the bounds of `target`. */
  public read(target: InstancedMesh2): void {
    const box = this.box.copy(target.getCullingBox());

    this.readBox(box);

    const usesSphere = this.fromSphere && this.readCenteredSphere(target.getCullingSphere());

    if (usesSphere) return;

    const usesSkinSphere = this.hasBounds && target._instanceOwner._skinBounds !== null;

    if (usesSkinSphere) {
      this.readSkinSphere(target.getCullingSphere());
    }
  }

  /** Writes the leaf box of the instance whose affine rows start at `offset` in `matrices`. */
  public write(matrices: Float32Array, offset: number, box: Float32Array | Float64Array): void {
    if (this.useSphere) {
      writeSphereBox(matrices, offset, this.radius, box);
    } else {
      writeTransformedBox(matrices, offset, this.centerX, this.centerY, this.centerZ, this.extentX, this.extentY, this.extentZ, box);
    }
  }

  private readBox(box: Box3): void {
    const min = box.min;
    const max = box.max;

    this.centerX = (min.x + max.x) * 0.5;
    this.centerY = (min.y + max.y) * 0.5;
    this.centerZ = (min.z + max.z) * 0.5;
    this.extentX = (max.x - min.x) * 0.5;
    this.extentY = (max.y - min.y) * 0.5;
    this.extentZ = (max.z - min.z) * 0.5;
    this.useSphere = false;
    this.hasBounds = !box.isEmpty();
  }

  private readCenteredSphere(sphere: Sphere): boolean {
    const center = sphere.center;

    if (center.x !== 0 || center.y !== 0 || center.z !== 0) {
      console.warn('InstancedBVH: "getBBoxFromBSphere" is ignored because the geometry bounding sphere is not centered at the origin.');
      return false;
    }

    this.useSphere = true;
    this.hasBounds = !sphere.isEmpty();
    this.radius = sphere.radius;
    return true;
  }

  private readSkinSphere(sphere: Sphere): void {
    const center = sphere.center;
    const radius = sphere.radius;

    this.centerX = center.x;
    this.centerY = center.y;
    this.centerZ = center.z;
    this.extentX = radius;
    this.extentY = radius;
    this.extentZ = radius;
  }
}
