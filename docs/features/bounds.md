# Bounds

Status: CPU box/sphere computation complete (`src/features/ComputeBounding.ts`), including skinned and morph-baked culling bounds. There is no automatic cache or invalidation, by design: the application maintains the bounds ([maintenance](#maintenance)).

Both methods are forced recomputations in mesh-local space. They include active hidden instances and reset the existing box/sphere to empty for empty geometry or populations. Supported instance matrices are TRS; there is no matrix classification or projective fallback.

## Maintenance

`boundingBox` and `boundingSphere` belong to the application, as in three.js `InstancedMesh`. `addInstances`, `removeInstances`, `setMatrixAt`, `updateInstances`, entity updates and resizes never recompute or invalidate them: each recomputation visits every active instance, and with many additions, removals or moves per frame an automatic update would cost more than the selection it protects. The application recomputes them after the transforms are set and after changes that leave the current bounds, or disables whole-mesh culling (`frustumCulled = false`); per-instance culling is unaffected.

- three.js computes a missing sphere in its frustum test (`Frustum.intersectsObject`) and raycasting computes a missing sphere too; both keep it. A mesh rendered while empty therefore keeps an empty sphere (radius −1) and is rejected until the application recomputes it.
- `clearInstances` resets both to `null`, since no instance is left inside them.
- LOD levels and shadow passes use the bounds of the mesh three.js tests: the owner's for the owner, none for levels (`frustumCulled = false`).

## `computeBoundingBox()`

Aggregates the geometry AABB transformed by each active instance with center/half-extents (`c' = A c + t`, `e' = |A| e`, the row utilities of `src/utils/matrixArray.ts` shared with BVH leaves), keeping the extrema in locals and writing the `Box3` once.

## `computeBoundingSphere()`

Chooses its path once per call from the geometry sphere center: an exact `(0, 0, 0)` center uses the matrix translation directly, any nonzero component transforms the center as `Vector3.applyMatrix4`; the radius grows by the largest axis scale. Instance spheres are joined in ID order, each into the smallest sphere enclosing the current one and itself: contained and coincident spheres need no square root, an infinite sphere stays infinite and `Math.hypot` replaces overflowing squared distances. The result encloses every instance sphere but is not globally minimal. Center and radius stay in locals; the `Sphere` is written once.

## Inputs

Both methods read matrices and activity from the owner's buffers (`_matrixBuffer`, `_availabilityArray`), independently of `getMatrixAt`/`getActiveAt` overrides, and write no three.js math object per instance: three.js on native WebGPU makes `Vector3` fields generic, after which every field write allocates. They use no module-level scratch.
