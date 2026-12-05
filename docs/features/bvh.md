# Dynamic BVH

Status: implemented (`src/core/InstancedBVH.ts`, `src/features/BVH.ts`, BVH selection in `src/features/FrustumCulling.ts`). Spatial structure: `bvh.js` 0.0.13 (`BVH`, `HybridBuilder`, `BVHNode`). Raycasting has its own spec: [raycasting](raycasting.md).

Legacy sources: `src/core/InstancedMeshBVH.ts`, `src/core/feature/FrustumCulling.ts` (`BVHCulling`), BVH hooks in `Instances.ts`, `Capacity.ts`, `InstancedEntity.ts`, `InstancedMesh2.setMatrixAt`; tests `tests/browser/spatial.test.ts`, `hot-paths.test.ts`, `closed-issues.test.ts`, `tests/regressions.ts`; benchmarks `benchmarks/core/bvh.bench.ts`.

Files: `src/core/InstancedBVH.ts` (tree operations and queries), `src/core/LeafBounds.ts` (what each leaf box encloses), `src/utils/conservativeBoxes.ts` (leaf box math and outward rounding), `src/utils/matrixArray.ts` (LOD camera in mesh space), `src/features/BVH.ts` (creation, disposal), `src/features/FrustumCulling.ts` (BVH selection), `src/features/Instances.ts`, `src/features/Capacity.ts`, `src/features/Accessor.ts`, `src/core/InstancedEntity.ts` (maintenance), `src/core/InstancedMesh2.ts` (`bvh` accessor, geometry accessor), `src/index.ts`.

## Scope

In: creation and disposal, automatic maintenance (insert, delete, clear, move, capacity), BVH frustum selection, the `InstancedBVH` queries. LOD selection through the BVH (`InstancedBVH.frustumCullingLOD`, internal, ported from the legacy `frustumCullingLOD`) is specified in [lod](lod.md). Out (each with its own feature): sorting of BVH-selected IDs ([sorting](sorting.md)), clone/copy/serialization (the BVH is never copied).

## Public API

```ts
interface BVHParams {
  margin?: number;              // @default 0
  getBBoxFromBSphere?: boolean; // @default false
  accurateCulling?: boolean;    // @default true
}

interface InstancedMesh2 {
  computeBVH(config?: BVHParams): void;
  disposeBVH(): void;
  bvh: InstancedBVH | null;     // accessor
  autoUpdateBVH: boolean;       // @default true
}

class InstancedBVH {            // exported as a type; constructed only by computeBVH
  readonly target: InstancedMesh2;
  readonly bvh: BVH<unknown, number>;
  readonly nodes: (BVHNode<unknown, number> | undefined)[]; // stable ID -> leaf, length = capacity
  readonly margin: number;
  accurateCulling: boolean;     // accessor
  create(): void;
  insert(id: number): void;
  insertRange(ids: number[]): void;
  move(id: number): void;
  delete(id: number): void;
  clear(): void;
  frustumCulling(projScreenMatrix: Matrix4, onFrustumIntersection: onFrustumIntersectionCallback<unknown, number>, coordinateSystem?: CoordinateSystem, reversedDepth?: boolean): void;
  raycast(raycaster: Raycaster, onIntersection: onIntersectionRayCallback<number>): void;
  intersectBox(target: Box3, onIntersection: onIntersectionCallback<number>): boolean;
}
```

Differences from legacy:

1. `computeBVH` keeps legacy semantics: an existing BVH keeps its identity and configuration and is rebuilt; call `disposeBVH()` first to change the configuration.
2. Class `InstancedBVH` (legacy `InstancedMeshBVH`), exported as a type. An empty population builds an empty tree (legacy threw inside bvh.js).
3. Absent leaves are `undefined` holes (legacy `null`).
4. `bvh` is an accessor and `accurateCulling` has a setter: both increment `_selectionVersion`, so the selection cache never reuses a result computed with another structure or test.
5. `margin` must be finite and `>= 0`; otherwise `computeBVH` throws `RangeError` before creating anything.
6. `frustumCulling` gains optional `coordinateSystem` (default `WebGLCoordinateSystem`) and `reversedDepth` (default `false`); legacy hardcoded WebGL.
7. `insertRange` inserts one ID at a time without the bvh.js "not optimized" warning.
8. `addInstances` does not warn when called without a creation callback while a BVH exists.
9. Assigning a different `mesh.geometry` disposes the BVH; `create()` re-reads the current geometry bounds.
10. With LOD levels, leaves bound the owner geometry as in legacy.
11. `geoBoundingBox` is removed from the public API: it was the culling box the leaves were built from (for skinned meshes the skin culling box, not the geometry box). `LeafBounds` keeps an internal copy, filled by each build.

## Contracts

### Structure

- Leaves store stable IDs. Every active ID (hidden included) has exactly one leaf; removed and never-used IDs have none. `nodes[id]` is the leaf of `id` or `undefined`.
- Leaf box: mesh-local AABB of the instance, expanded by `margin`. The bounds are those of the mesh geometry, also with LOD levels, whose geometries must lie inside them ([LOD](lod.md)). Box mode: `c' = A c + t`, `e' = |A| e` from the geometry box center/extents. Sphere mode: `center' = t`, `radius' = r · maxScale` (max column length of `A`); it needs a geometry sphere centered at the origin, otherwise a warning is logged and box mode is used, as in legacy (an off-center sphere would need the same center transform as box mode and give a looser box). Stored bounds are moved outward (see Precision). TRS with negative, nonuniform and zero scales; shear out of contract. Per-leaf math reads the matrix array into locals and calls module-level functions that take numbers (no `SphereTarget` object, no scratch arrays).
- Precision: boxes are `Float32Array` (`HybridBuilder()`), computed in doubles from the float32 matrix. Each coordinate `v` is written as `v ∓ (|v| · 2⁻²³ + 2⁻¹⁴⁹)` and rounded to nearest when stored: the shift is at least one float32 ulp of `v` (one subnormal step below the normal range), so the stored box contains the double box with at least half an ulp to spare, also for zeros and subnormal values, and is 0.5 to 2.5 ulps wider. Leaf boxes therefore contain every point of the instance box (raycast candidates, `intersectBox`, LOD level proofs). Margin expansion by bvh.js rounds to nearest but never moves a coordinate inside the tight box. Accurate culling removes the margin in doubles from the stored fat box, so it can test up to half an ulp of the fat coordinate inside the tight box; bvh.js frustum planes are `Float32Array` too, so culling is exact only up to the float32 rounding of boxes, margin and planes.
- Empty geometry bounds (box, or sphere in sphere mode): no leaves are created and `insert`/`move` skip; queries and selection return nothing.
- `create()` reads the current geometry bounds (computing missing ones), clears and builds top-down with `createFromArray`; `insert` uses bvh.js incremental insertion; `move` writes the tight box into the leaf and calls bvh.js `move`, which relocates the leaf only when the tight box leaves the parent box and re-expands it by `margin`; `delete` removes the leaf; `clear` empties tree and `nodes`.

### Maintenance

- `addInstances`: `initializeInstance` inserts each ID after its matrix is committed. A commit inside the creation callback reaches `move` before the leaf exists and is a no-op.
- `removeInstances`: deletes the leaf. `clearInstances`: clears the tree.
- `resizeCapacity`: `nodes.length = capacity` (growth adds holes; shrinking cannot drop leaves because capacity never goes below the used range).
- Matrix commits with `autoUpdateBVH === true` call `move(id)`: `setMatrixAt`, `InstancedEntity.updateMatrix`, `InstancedEntity.updateMatrixPosition` (and therefore `updateInstances`/`updateInstancesPosition`). The check is `mesh._bvh !== null && mesh.autoUpdateBVH`, one branch per commit.
- With `autoUpdateBVH === false` the user keeps every leaf around its instance by calling `bvh.move(id)` when needed; re-enabling it fixes only IDs committed afterwards; `computeBVH()` rebuilds everything. A change that keeps the instance inside its leaf box needs no `move`: a rotation that moves no point farther than the margin stays inside the fat box, which culling tests with `accurateCulling: false` (with `true` it tests the box without the margin) and LOD level proofs always use. Selection, proven LOD levels and raycasting through a stale BVH can miss or misplace moved instances.
- Animated bounds (skinning, morph bake): the culling bounds are computed when they change, never by selection or raycasting: `setAnimationBake` (also `null`), `addClip`/`addFrames` on a bake in use (the bake holds every mesh playing it weakly, from `setAnimationBake` to `dispose` of the mesh, and updates each one in the call), `computeSkinBoundingBox`, `computeSkinBoundingBoxFromClips`, `expandSkinBoundingBox`, `setSkinBoundingBox`, `initSkeleton` and an owner geometry change with a morph bake; moving the mesh changes none of them. Each one rebuilds the BVH only when the bounds differ from those its leaves were built from: the box, and the sphere radius when the leaves are sphere boxes. A sphere off the origin falls back to box leaves at that build, with one warning, and later selections reuse them.
- Assigning a different geometry while a BVH exists disposes it (`bvh = null`, linear selection and raycasting) until `computeBVH()` is called again. In-place geometry or bounds changes require `computeBVH()`. Updating the existing leaves for the new geometry instead of disposing is a later evaluation.

### Selection

- `performFrustumCulling` uses the BVH when `bvh !== null`, otherwise the linear sphere test. `BVHCulling` (internal, in `FrustumCulling.ts` next to `linearCulling`, as in legacy) calls `InstancedBVH.frustumCulling` with `projection · viewInverse · matrixWorld`, the camera `coordinateSystem` and `reversedDepth`, and a module-level leaf callback.
- `InstancedBVH.frustumCulling` sets the bvh.js frustum convention (WebGPU planes `0 <= z <= w` for `WebGPUCoordinateSystem` or `reversedDepth`, WebGL planes otherwise) and runs bvh.js `frustumCulling`, which prunes subtrees with per-plane masks and reports fully inside subtrees without plane tests. With `margin > 0 && accurateCulling` it passes a wrapper created once per structure that removes the margin with `Frustum.isIntersectedMargin` before calling the given callback. bvh.js creates its traversal closures per call; this library allocates nothing per selection. bvh.js frustum planes are `Float32Array`.
- The leaf callback filters by visibility (`_availabilityArray[id * 2]`), then by `onFrustumEnter(id, camera)` when set, and writes into the draw-index prefix. Activity is not checked: removed IDs have no leaf. The selection in progress (index array, availability, `onFrustumEnter`, camera, count) is module state that `BVHCulling` saves and restores, so selecting another mesh from `onFrustumEnter` is safe; selecting the same mesh is not.
- Result: the visible active IDs whose (tight) box intersects the frustum, in tree order: equal to `Frustum.intersectsBox(geometryBox.applyMatrix4(matrix))` for margin 0 or `accurateCulling` away from float32 rounding of boxes and planes, a superset (fat boxes) with margin and without `accurateCulling`. It differs from the linear path (sphere test) by design. A box touching a plane is inside, as in three.js.
- `count` and the index-buffer version are updated as in the linear path, so the whole prefix uploads. The selection cache ([ARCHITECTURE §4](../ARCHITECTURE.md#mesh-adapters)) is invalidated by matrix commits (matrix version), lifecycle (`_selectionVersion`), `computeBVH`, `disposeBVH`, `bvh` assignment and `accurateCulling` changes (`_selectionVersion`).
- Every camera and pass (main, shadow, each point-light face) traverses the same tree with its own frustum.

### Queries on `InstancedBVH`

- Leaves of skinned meshes are built from the cube around the skin culling sphere instead of its box, so they contain the sphere that raycasting tests.
- `raycast(raycaster, cb)` and `intersectBox(box, cb)` work in mesh-local space, as in legacy, and report candidate IDs from leaf boxes (fat boxes when `margin > 0`). `intersectBox` stops when `cb` returns `true` and returns whether it did.
- `frustumCulling(projScreenMatrix, cb, coordinateSystem, reversedDepth)` is the legacy callback query, used by the selection as described above.
- Queries reuse per-structure scratch (the stored callback of the margin wrapper, ray and box arrays, the bvh.js frustum): calling them again on the same mesh from their own callbacks (`onFrustumEnter`, query callbacks) is unsupported.

## Backend impact

CPU only. The BVH changes which IDs reach the draw-index prefix, uploaded exactly like linear results on all three configurations. Native WebGPU and the fallback use `WebGPUCoordinateSystem` cameras, classic WebGL `WebGLCoordinateSystem`; reversed depth is honored wherever three.js enables it.

## Test plan

CPU (`tests/unit/bvh.test.ts`, `tests/unit/bvh-culling.test.ts`; references `Box3.applyMatrix4`, `Sphere.applyMatrix4`, `Frustum.intersectsBox`):

- Leaf boxes containing references, within float32 rounding, for rotation, negative, nonuniform and zero scales, centered and off-center geometry, box and sphere mode (off-center sphere: warning and box mode), margin; repeated `updateMatrixPosition` at decimal coordinates far from the origin does not drift and keeps the box around the reference.
- `nodes.length === capacity` through growth across the allocation boundary and shrink; add (with and without callback), remove, reuse of freed IDs, clear, empty and sparse populations: every active ID has one leaf, no duplicates, removed IDs none.
- Movement through `setMatrixAt`, `updateMatrix`, `updateMatrixPosition`, `updateInstances(Position)`: inside the margin keeps the leaf, outside relocates it; `autoUpdateBVH = false` leaves the leaf, `computeBVH()` repairs it.
- Selection parity with the box reference: perspective and orthographic cameras, zoom changes, `WebGLCoordinateSystem`, `WebGPUCoordinateSystem`, `reversedDepth`, transformed (rotated, nonuniformly scaled) parent, tangency and ±1e-4 offsets on all six planes, zero-size geometry on the planes, hidden/removed/reused IDs, `onFrustumEnter`, empty and all-hidden populations, margin with and without `accurateCulling`, a camera moving between calls.
- Selection cache: `computeBVH`, `disposeBVH`, `bvh` assignment and `accurateCulling` changes cause reselection with unchanged camera and matrices.
- Animated bounds: repeated selections and raycasts of skinned and morph-baked meshes never rebuild the BVH nor warn again, box and sphere mode, off-center bounds included; each event above rebuilds it once when the bounds change, not after a bake is replaced or removed; copies follow the bake of their source.
- Assigning a different geometry disposes the BVH; reassigning the same one keeps it; `computeBVH()` after in-place bounds changes uses the new bounds; empty geometry bounds select nothing, no `NaN`.
- Invalid margins throw without creating a BVH.
- `intersectBox` membership vs a leaf-box reference and early stop; `InstancedBVH.raycast` candidates contain every reference hit; `frustumCulling` query parity for both conventions and reversed depth.

GPU (`tests/browser/`, WebGLRenderer and WebGPURenderer fallback/`forceWebGL`; native WebGPU suite):

- With a BVH: instances inside the frustum are drawn and outside ones are not; move one across the boundary and render again, checking new and vacated pixels; `disposeBVH` and render again.

## Benchmark plan

- `instanced-entity.ts`: `updateInstances`, `updateInstancesPosition`, `addInstances` without BVH, before/after (cost of the BVH branch on commit paths); new cases with a BVH: `computeBVH` (box/sphere, margin 0/1), `setMatrixAt` stationary and relocating (margin 0/1), `removeInstances`, validated with leaf-box containment outside timing.
- `culling.ts`: BVH cases (margin 0; margin > 0 with and without `accurateCulling`) beside the linear ones on the three backends, validated against the box reference. New path: reported against linear, not as a before/after.
