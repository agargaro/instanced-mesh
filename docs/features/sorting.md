# Sorting and unculled selection

Status: implemented on the three configurations. Covers the FEATURES row "Sorting" and the disabled per-object culling path of "Frustum culling".

Legacy sources: `src/core/feature/FrustumCulling.ts` (`frustumCulling`, `updateIndexArray`, `updateRenderList`, sorted branches of `BVHCulling`, `linearCulling`, `frustumCullingLOD`, `BVHCullingLOD`, `linearCullingLOD`), `src/core/utils/InstancedRenderList.ts`, `src/utils/SortingUtils.ts` (`createRadixSort`, `sortOpaque`, `sortTransparent`), `sortObjects`, `perObjectFrustumCulled` and `customSort` in `src/core/InstancedMesh2.ts`.

Files: `src/features/Sorting.ts` (`sortInstances`: depth pass and radix sort), `src/core/InstancedMesh2.ts` (`sortObjects` and `perObjectFrustumCulled` accessors, `_sortObjects`, `_sortedIndexVersion`, level copy), `src/core/DrawIndexBuffer.ts` (`reversed`, `orient`, `prepare(count, reversed)`), `src/renderers/adapters/buffer/StorageDrawIndices.ts` (reversed read), `src/renderers/adapters/buffer/AttributeDrawIndices.ts` and `src/renderers/webgl/GLDrawIndices.ts` (in-place reversal, upload per version and orientation), `src/features/FrustumCulling.ts` and `src/features/LOD.ts` (unculled path), `src/renderers/adapters/mesh/` (`select`, sort phase, camera-independent cache, effective material), `src/index.ts`.

## Legacy behavior

- `sortObjects` (default `false`) and `perObjectFrustumCulled` (default `true`) are accessors that invalidate the index array.
- Neither culling nor sorting: `updateIndexArray` compacts visible active IDs once and caches them until the next change.
- Sorting runs inside culling: each selected ID becomes an `InstancedRenderItem { index, depth, depthSort }` from a pool, `depth = (p − camera) · forward` in mesh-local space, then `Array.prototype.sort` with `sortOpaque` (ascending) or `sortTransparent` (descending) chosen from `mesh.material.transparent`, or `customSort(list)`. `createRadixSort(mesh)` builds a `customSort` on three.js `radixSort`.
- LOD with sorting replaces level assignment: candidates sorted by squared distance from the LOD camera, levels assigned by walking the sorted list. Disabled in shadow passes; meshes without LOD are sorted in shadow passes too.

## Legacy defects not to inherit

1. **Wrong depth under a nonuniformly scaled parent** (a TRS `matrixWorld`, in contract): `forward` goes to local space through `transformDirection` with `W⁻¹` (normalized) instead of `Wᵀ`, so local depths do not order like world depths.
2. **Inconsistent depth point**: the linear path uses the instance sphere center, the BVH and unculled paths the instance position; with off-center geometry the paths order differently.
3. **Sorted LOD**: one level step per item (multi-level jumps), membership broken by descending order (transparency) and `customSort`, `>` instead of `≥` (threshold equality), no screen-size metric, no hysteresis, distance from the LOD camera instead of view depth, `onFrustumEnter` without the level.
4. **Material ignored**: direction from `mesh.material.transparent` only; arrays are always opaque, `scene.overrideMaterial` and level materials are ignored.
5. **Cost**: one object per item, `Array.sort` with a comparator; `createRadixSort` uses `for...of` with destructuring and yields `NaN` keys when every depth is equal.
6. Shadow passes of meshes without LOD are sorted for no visual effect.

## Public API

```ts
interface InstancedMesh2 {
  sortObjects: boolean; // accessor, @default false
  perObjectFrustumCulled: boolean; // accessor, @default true
}
```

### Differences from legacy

1. **`customSort` and `createRadixSort` are removed**, with `InstancedRenderItem` and `InstancedRenderList`. The built-in sort is a stable radix sort; a GPU sort on native WebGPU may come later.
2. **`perObjectFrustumCulled` is a public accessor**, as legacy, backed by `_perObjectFrustumCulled`; it now has an effect (unculled path). On a LOD level it reads and writes the owner's flag (selection is centralized on the owner), so it is not per level, unlike `sortObjects`.
3. **`sortObjects` is per mesh, LOD levels included**: the owner's flag sorts level 0, each level object's flag sorts that level, so coarse levels with many cheap instances can skip sorting. New level objects copy the owner's value at creation (as `castShadow`).
4. **Depth** is the world-space view depth of the instance geometry bounding-sphere center (skin sphere center when skinned), correct under any TRS parent and identical on every selection path.
5. **Direction per draw from its effective material** (group, override, level material), not from `mesh.material`: mixed opaque and transparent groups each get their own order, from one sort (see Contracts).
6. **No sorting in shadow passes**, with or without LOD.
7. **LOD**: membership comes from the unchanged level assignment (thresholds, hysteresis, `onFrustumEnter` with the level); sorting only reorders each level prefix.
8. **Unculled selection does not call `onFrustumEnter`**, as legacy `updateIndexArray`, with or without LOD levels.

## Contracts

### Unculled selection

- `perObjectFrustumCulled` (default `true`) enables the per-instance frustum test. Assigning it writes `_perObjectFrustumCulled` of the owner (`_instanceOwner`) and increments the owner's `_selectionVersion`, so the next draw reselects with an unchanged camera in both directions (otherwise the camera-independent cache keeps a culled prefix, and the culled cache an unculled one). Assigning the current value also reselects, as `sortObjects`. With `autoFrustumCulling = false` the change takes effect at the next automatic or explicit (`performFrustumCulling`) selection. Whole-mesh `frustumCulled` is independent.
- `perObjectFrustumCulled = false`: selection compacts the available (active and visible) IDs in ascending order, without frustum test and without `onFrustumEnter`; with LOD levels these IDs are the candidates of the unchanged level assignment, which then skips `onFrustumEnter` too.
- Without LOD levels and without any sorting mesh, the result does not depend on the camera: the adapter cache skips the camera and mesh-matrix keys, so camera movement does not recompact (legacy `_indexArrayNeedsUpdate`). Whole-mesh rejection (`frustumCulled`) still applies.

### Sort phase

- Selection stays centralized: one run of the owner fills every level prefix. Sorting is a phase of each drawn mesh, after selection and before its draw-index upload: `prepareSelection` of the drawn mesh (owner or level) selects through `select` of the owner's adapter, then calls `sortInstances` when `sortObjects` is set and the draw is not a shadow pass (`cameraLOD === camera`). Levels not drawn in a pass are never sorted.
- Each mesh records the index-buffer version its sort wrote (`_sortedIndexVersion`); repeated draws of the same selection (groups, repeated passes, transmission) skip the sort, whatever their direction. A sort of two or more IDs rewrites the prefix and increments the index version; the owner's selection cache records the version after its own sort, so sorting never invalidates the selection it sorted. Toggling `sortObjects` increments the owner's `_selectionVersion`.
- Depth pass: the camera forward `f` and position `p` are read once; `a = W₃ₓ₃ᵀ·f` and `b = (W_t − p)·f` (W: owner `matrixWorld`) are computed once, then per ID `depth = a·(M·c) + b` with the instance matrix `M` and sphere center `c` in locals. Centered geometry (`c = 0`, chosen once per sort) reduces it to `a·t + b` with the instance translation `t`.
- Radix sort: stable LSD on the `Float32` bits of the depths (sign-flip key transform), three passes of 11 bits counted in one histogram pass, skipping passes whose digit is equal for every key; module-level `Uint32Array` scratch grown to the largest prefix; no allocation per sort, no callbacks. The last scatter pass writes the direction of the draw that triggered the sort (ascending or descending at no extra cost). Ties keep the selection order in ascending writes and the reverse in descending ones. `±0` compare equal; finite matrices produce no `NaN`.
- `autoFrustumCulling = false` leaves the existing prefix untouched, sorting included (legacy `autoUpdate`).

### Direction

- Each draw of a sorted prefix wants ascending depth (front-to-back) when its effective material is opaque and descending (back-to-front) when it is transparent. Effective material: the material three.js draws with (group material, `scene.overrideMaterial`, level material); classic WebGL receives it in `onBeforeRender`, node renderers read `NodeFrame.material` in the `OnObjectUpdate` hook. Node renderers set the override's `transparent` from the object material before the draw (`Renderer.renderObject`), so a transparent override over an opaque material draws front-to-back there and back-to-front on classic WebGL, as three.js blends it. Unsorted prefixes and shadow passes have no direction.
- The prefix is sorted once per selection. `DrawIndexBuffer` records the orientation of its CPU prefix (`reversed`); a draw whose wanted direction differs from it consumes the prefix reversed, never sorting again:
  - **Native WebGPU**: the CPU prefix is never flipped (every draw of the mesh in one render reads the last `queue.writeBuffer` of its per-call-depth buffer). The draw-index node reads `ids[reverse ? last − slot : slot]`, with `reverseNode` and `lastNode` (`count − 1`) object-group uniforms (one value per render object, set by `prepare` of each draw). No second upload, no shader variant per direction.
  - **Classic WebGL and WebGL2 fallback**: instanced attributes cannot be read reversed, so the draw flips the CPU prefix in place (`DrawIndexBuffer.orient`: `count / 2` swaps, no extra array) and toggles `reversed` before its upload. The flip does not change the index-buffer version, so the selection and sort caches stay valid; the attribute adapters skip the upload only when both the version and the orientation equal the last uploaded ones. Uploads run right before each draw in GL order (classic `bufferSubData`, fallback `backend.updateAttribute`), so mixed groups are correct.
- Cost: a mesh whose draws share one direction sorts directly into it and uploads once per selection, as today. A mixed mesh pays, per direction switch, one reversal and one upload on attribute backends, nothing extra on WebGPU.
- A change of `material.transparent` takes effect at the next draw without reselection or sort.
- `_indexBuffer.array` is internal; on attribute backends its orientation is the one of the last draw.

### Interactions

- LOD: per-level sort after assignment; level `renderOrder` offsets (lod.md §12) still order levels among themselves.
- Skinning and morphing: deformation does not move the depth point.
- Raycasting, bounds, BVH: unaffected (sorting reorders draw slots only).
- Nested renders: a nested pass with another camera reselects, so the enclosing pass selects and sorts again at its next draw (index version changed).

## Backend impact

- All configurations: CPU depth pass and radix sort per sorted selection; `DrawIndexAdapter.prepare` receives the wanted direction of the draw.
- Native WebGPU: one more node in the draw-index read (select on an object-group uniform) for every InstancedMesh2 draw, sorted or not; per-call-depth buffers unchanged.
- WebGL2 fallback and classic WebGL: no shader change; in-place reversal and one extra upload per direction switch within a render, only for mixed meshes. Classic meshes sharing a geometry already upload on every draw.

## Test plan

CPU (`tests/unit/sorting.test.ts`, `tests/unit/frustum-selection.test.ts`, `tests/unit/node-compilation.test.ts`; reference: world-space positions from `Object3D`/`Matrix4`, depth via `Vector3.dot` with the camera forward, `Array.prototype.sort` on the reference only):

- Order equals the reference for linear, BVH and unculled paths; perspective cameras and a rotated orthographic camera with the WebGPU convention; skinned instances (skin sphere center); depths of both signs and zero.
- Rotated, nonuniformly and negatively scaled parent (legacy defect 1); negative, nonuniform and zero instance scales; off-center geometry with linear and BVH paths giving the same order (legacy defect 2).
- Duplicate depths: stable order; no missing or duplicate IDs; all-equal depths.
- Empty, single, sparse populations; hidden, removed and reused IDs; capacity growth across the scratch boundary.
- `perObjectFrustumCulled` accessor: default `true`; culled → unculled and unculled → culled through the adapter with an unchanged camera both reselect (a write without `_selectionVersion++` keeps the stale prefix); on a LOD level it reads and writes the owner's flag and reselects every level.
- Unculled: every available ID in ascending order, no `onFrustumEnter` call (existing test updated), camera movement does not recompact without LOD and sorting, does recompact with sorting or LOD.
- Toggling `sortObjects` reselects with an unchanged camera; repeated draws of one selection sort once; a sort does not invalidate the selection cache.
- `onFrustumEnter` rejections are absent from the sorted prefix.
- LOD: each level sorted by its own flag (one level unsorted), membership identical to the unsorted selection; level objects copy the owner's flag at creation.
- Shadow passes (`cameraLOD !== camera`) never sort, with and without LOD.
- Direction: transparent material, transparent override, `material.transparent` toggled without reselection or sort; the sort writes the triggering draw's direction; a mixed array sorts once and the second direction reverses; attribute adapters upload once per (version, orientation) and skip repeated draws; in-place reversal leaves the index version and the selection cache unchanged.

GPU (`tests/browser/sorting-probe.ts`: `sorting.test.ts` on WebGLRenderer and fallback/`forceWebGL`, `sorting-webgpu.test.ts` on native WebGPU):

- Overlapping transparent instances blend back-to-front, compared with an equivalent scene of ordinary meshes sorted by three.js.
- Opaque front-to-back order observed through a depth-test-off material.
- Material array with an opaque and a transparent group on one mesh: opaque front-to-back and transparent back-to-front in the same frame, on each configuration separately (WebGPU reversed read, attribute reversal).
- Transparent override material (classic: back-to-front; node renderers: the object material's transparency) and transparent LOD level.
- `material.transparent` toggled between frames.
- Shadows on with transparent sorted casters: the main pass keeps its order after the shadow passes (nested renders on node renderers).

## Benchmark plan

- `benchmarks/culling.ts`, three backends, 10k and 100k instances: sorted vs unsorted selection on linear, BVH and unculled paths; LOD with 3 levels, all sorted vs coarsest level unsorted. Order validated outside timing.
- Depth point: sphere center vs instance translation, centered and off-center geometry (to confirm the centered fast path costs as the translation).
- Radix sort vs legacy object list with `Array.sort` comparator on the same depths.
- Unculled selection with a moving camera, before/after (camera-independent cache).
- Unsorted selection before/after (cost of the sort-phase check).
- Mixed-material mesh on attribute backends: in-place reversal plus extra upload per frame, against a single-direction mesh.
- GPU cost of the WebGPU reversed-read select is not measurable with the CPU harness: not claimed.
- Public `perObjectFrustumCulled` accessor: none. Hot paths keep reading the `_perObjectFrustumCulled` field of the owner; the setter runs outside selection.

## Open questions

None.
