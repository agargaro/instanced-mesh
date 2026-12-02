import { Box3, Sphere } from 'three';
import type { VertexFrames } from './VertexFrames.js';

/** @internal */
export class MorphBounds {
  public readonly box = new Box3();
  public readonly sphere = new Sphere();
  /** Vertex frames the bounds were joined with, and their version then; `null` before the first join. */
  public frames: VertexFrames | null = null;
  public version = -1;
}
