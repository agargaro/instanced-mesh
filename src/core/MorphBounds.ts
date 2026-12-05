import { Box3, Sphere } from 'three';

/** @internal Culling bounds of a mesh with a morph bake: its geometry bounds joined with every vertex frame of the bake. */
export class MorphBounds {
  public readonly box = new Box3();
  public readonly sphere = new Sphere();
}
