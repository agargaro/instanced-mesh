import { Box3, Sphere } from 'three';
import type { SkinHulls } from '../utils/skinHulls.js';

/** @internal */
export class SkinBounds {
  /** `skinBoundingBox`: pose-space box of every declared pose of the owner geometry, empty when it draws rigid. */
  public readonly box = new Box3();
  /** Mesh-local box before the instance matrix: `box` transformed by `bindMatrixInverse`. Reused. */
  public readonly culling = new Box3();
  public readonly cullingSphere = new Sphere();
  /** Set by `setSkinBoundingBox`: baked frames no longer expand the box until a compute call. */
  public fixed = false;
  /** Whether baked frames skin every vertex instead of using the per-bone hulls. */
  public bakeHighPrecision = false;
  /** Per-bone hulls of the owner geometry; `null` before the first build and for negative weights. */
  public hulls: SkinHulls | null = null;
  /** Geometry and attributes the hulls were built from; empty before the first build. */
  public readonly hullSources: object[] = [];
  /** Versions of `hullSources` attributes, morph mode, bone count and bind matrix the hulls were built from. */
  public readonly hullVersions: number[] = [];
}
