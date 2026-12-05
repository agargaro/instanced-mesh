# LOD and shadow LOD

Status: implemented on the three configurations. Covers the FEATURES rows "LOD" and "Shadow LOD".

Legacy sources: `src/core/feature/LOD.ts`, `src/core/feature/FrustumCulling.ts` (`frustumCullingLOD`, `linearCullingLOD`, `BVHCullingLOD`), `InstancedMeshBVH.frustumCullingLOD`, LOD hooks in `Capacity.ts` and `Instances.ts`, `_parentLOD` and `useDistanceForLOD` in `InstancedMesh2.ts`; tests `tests/browser/lod.test.ts`, `shadows.test.ts`, `multiple-views.test.ts`, `growth.test.ts`, `render-interactions.test.ts`, `closed-issues.test.ts`, `tests/regressions.ts`.

Files: `src/features/LOD.ts` (API, level structure, level choice, hysteresis states, culling bounds, and the internal hooks used by the other features), `src/core/LODInfo.ts` (data only: lists, levels, camera states), `src/core/InstancedMesh2.ts` (fields, the internal `lodOwner` option, `useDistanceForLOD`), `src/features/FrustumCulling.ts` (pass list and culling, linear and BVH), `src/features/Capacity.ts`, `src/features/Instances.ts`, `src/features/Accessor.ts` (shared color buffer), `src/features/Raycasting.ts`, `src/features/ComputeBounding.ts`, `src/features/BVH.ts`, `src/core/InstancedBVH.ts` (culling bounds, levels proven during traversal), `src/renderers/adapters/mesh/` (delegation, LOD camera, cache keys), `src/install/node/ShadowPass.ts` (node shadow passes), `src/index.ts`.

## Public API

```ts
interface InstancedMesh2Params {
  useDistanceForLOD?: boolean;                 // @default true, fixed at construction
}

interface LODLevel {
  readonly metric: number;
  readonly hysteresis: number;
  readonly object: InstancedMesh2;
}

interface LODRenderList {
  readonly levels: readonly LODLevel[];
}

interface LODInfo {
  readonly render: LODRenderList | null;       // main list; levels[0].object is always the owner
  readonly shadowRender: LODRenderList | null; // shadow list; no implicit level
  readonly objects: readonly InstancedMesh2[]; // objects[0] is the owner
}

interface InstancedMesh2 {
  readonly LODInfo: LODInfo | null;            // accessor, null until the first level
  readonly useDistanceForLOD: boolean;
  addLOD(geometry: BufferGeometry, material: Material | Material[], metric: number, hysteresis?: number, options?: LODLevelOptions): this;
  addShadowLOD(geometry: BufferGeometry, metric?: number, hysteresis?: number, options?: LODLevelOptions): this; // metric: 0 (distance) or Infinity (screen size)
  updateLOD(levelIndex: number, metric?: number, hysteresis?: number): this;       // levelIndex from 1
  updateShadowLOD(levelIndex: number, metric?: number, hysteresis?: number): this; // levelIndex from 0
  updateAllLOD(metrics?: number[], hysteresis?: number | number[]): this;          // metrics of levels 1, 2...
  updateAllShadowLOD(metrics?: number[], hysteresis?: number | number[]): this;    // metrics of levels 0, 1...
  removeLOD(levelIndex: number, removeObject?: boolean): this;
  removeShadowLOD(levelIndex: number, removeObject?: boolean): this;
  clearLOD(removeObject?: boolean): this;       // removes every main level; the owner stays
  clearShadowLOD(removeObject?: boolean): this; // removes every shadow level
  performFrustumCulling(camera: Camera, cameraLOD?: Camera): void; // existing, LOD-aware
}
```

`LODLevelOptions` ([skinning levels](skinning-levels.md#public-api)) sets the level mesh: `addLOD` applies it also to a mesh shared with a shadow level, `addShadowLOD` only to a new mesh, so a mesh shared with the owner or a main level keeps its settings.

Level indices follow the lists: in the main list level 0 is the owner, so the first level added with `addLOD` is 1; in the shadow list the first level is 0. `cameraLOD` exists for shadow passes: it is the main camera, from which the levels drawn into the shadow map are measured, so shadows use the levels seen from the main camera. A `cameraLOD` different from `camera` therefore marks a shadow pass.

`OnFrustumEnterCallback` (existing type) receives `cameraLOD` and `LODIndex` when the list of the pass has levels.

Errors: `RangeError` for invalid metrics, hysteresis and level indices, and for metric updates that would reorder the levels (the message says to remove and add them instead); `Error` for LOD on a level, a geometry repeated in the same list, structural calls on a level, and an orthographic LOD camera with the distance metric.

### Differences from legacy

1. **Stateful hysteresis**, as in three.js `LOD.update`: only the threshold of the instance's current level is relaxed, `t·(1−h)` for distance and `s·(1+h)` for screen size. One state per ID, per list and per LOD camera, kept only while a level of the list has hysteresis. Valid `h ∈ [0, 1)`. Legacy subtracted a fraction from the squared metric without state, and ignored it for screen size.
2. **The metric always uses the LOD camera** (position, projection type, projection, zoom), never the culling camera. In shadow passes the LOD camera is the main camera on every backend. Legacy read the projection type from the shadow camera.
3. **World-space metric**, as in three.js: the instance point is transformed by the owner's `matrixWorld` and the distance is divided by `camera.zoom`. Screen size is `r·P[5]/d` for perspective cameras and `r·P[5]` for orthographic ones (`P`: LOD camera projection matrix), equal to legacy at zoom 1 without view offset. `r` is the owner geometry sphere radius × instance max scale × owner world max scale. Legacy measured distance in mesh-local space and ignored perspective zoom.
4. **Orthographic LOD camera with the distance metric** throws, as in legacy, but the check reads the LOD camera: an orthographic shadow camera with a perspective main camera is valid.
5. **The owner is always level 0** of the main list, with an implicit metric (0 for distance, `Infinity` for screen size). `setFirstLODMetric` is removed: its only effect was to allow inserting a level before the owner. `addLOD` requires a metric.
6. **Validation**: metrics are finite and `> 0`, strictly increasing (distance) or decreasing (screen size) along each list; the first shadow level's metric is unused and may also be `0` or `Infinity`. Every mutation keeps the order or throws `RangeError`; `update*` never reorders, since level indices identify levels and hysteresis states store them: a new order is a structural change, made by removing and adding levels (with `removeObject = false` to keep their meshes). `undefined` or `NaN` in `update*` keeps the current value, as in legacy. `updateAll*` takes one hysteresis for every level or one per level, keeps the values of levels without one, and validates every value before changing any. `updateAllLOD` metrics always start at level 1: a leading level 0 metric (`0` or `Infinity`) is no longer recognized and fails validation.
7. **A geometry repeated in the same list throws.** Reuse between the main and the shadow list shares one object: `addShadowLOD` keeps its material, `addLOD` on a shadow-only object assigns the given material.
8. **Removal**: `removeLOD` changes only the main list (legacy also removed the shadow level with the same index); `removeShadowLOD`, `clearLOD` and `clearShadowLOD` are new; clearing an empty list does nothing. An object leaves `children` and `objects` when no list references it and `removeObject` is `true`; it is then disposed ([disposal](disposal.md)). User geometries and materials are never disposed (legacy disposed them even when shared).
9. **Owner bounds**: the culling sphere and the BVH leaf boxes use the owner's bounds for every level (main and shadow lists), as in legacy: the owner geometry's `boundingBox`/`boundingSphere`, or its skin box with a skeleton ([skinning](skinning.md#bounds)). Level geometries must lie inside them, as simplified levels do; a larger level is out of contract and can be culled while visible near the frustum edge. The owner bounds are not enlarged for levels: the owner geometry sphere is also the LOD metric.
10. **BVH with LOD**: with the distance metric and without hysteresis, the BVH proves levels as in legacy, through bvh.js `frustumCullingLOD`: a subtree whose box lies within one distance band gives that level to every leaf below it without reading instance data. Unlike legacy, distances are world-space (the LOD camera moved into mesh-local space, thresholds divided by the squared world scale) and leaves whose box crosses a threshold get the per-instance level, so the BVH and linear paths assign the same levels. Hysteresis and world matrices with nonuniform scale use the per-instance level, since bvh.js takes one threshold per level in mesh-local units. The legacy `LODsMap` is not used.
11. **Shadow-only levels** use the owner's material (the first one of an array) instead of a new `ShaderMaterial`, so the depth material derivation (alpha test, side) is correct and node renderers can build them. In main passes their count is 0.
12. **Level properties are independent of the owner** (legacy defined a per-instance getter onto the parent's `renderOrder`). `layers` is shared by reference.
    - `castShadow` and `receiveShadow`: main levels copy the owner's values at creation; shadow-only levels have `castShadow = true` and `receiveShadow = false`; `addShadowLOD` sets the owner's `castShadow` (legacy).
    - `renderOrder`: every structural change (`add*LOD`, `remove*LOD`, `clear*LOD`) recomputes the `renderOrder` of every level object except the owner from the owner's current value, with `ε = 2⁻²⁰`: opaque main level `i` gets `base + i·ε` (detailed levels first, less overdraw), a main level with a transparent material gets `base − i·ε` (coarse levels first, back to front), shadow-only objects get `base + (n + k)·ε`. Values set on a level last until the next structural change; later changes to the owner's `renderOrder` do not propagate.
    - At most 255 levels per list.
13. **Levels are render proxies**: `addInstances`, `removeInstances`, `clearInstances`, `computeBVH`, `addLOD`, `addShadowLOD` and the update/remove methods throw on a level; `resizeCapacity` delegates to the owner (legacy). Per-instance writes on a level act on the owner, as if called on it: `setVisibilityAt`, `setMatrixAt`, `updateInstances` and `updateInstancesPosition`, like `setColorAt`, `setMorphAt` and the pose methods: they invalidate the owner's selection, move its BVH leaves and update its entities. Configuration set on a level (`bvh`, `autoUpdateBVH`, `autoFrustumCulling`, `onFrustumEnter`) is not used by selection; the owner's applies. A level raycasts nothing. `computeBoundingBox` and `computeBoundingSphere` of a level use the owner's instances with the level geometry, so `Box3.setFromObject(owner)` covers every level.
14. **`LODInfo` is a read-only view**, renamed from `LODinfo` to match its type, as the `onFrustumEnter` parameter `LODindex` is now `LODIndex`: no public `count` arrays or `metricSquared`; `getObjectLODIndex` is internal. Changes go through the API, which validates and invalidates the selection.
15. **Sorting** orders each level's prefix after level assignment, by the `sortObjects` flag of that level object (copied from the owner at creation), so ordering never changes membership ([sorting](sorting.md)). Legacy sorting replaced level assignment and caused the sorted-LOD defects (level jumps, transparency, threshold equality).

## Contracts

### Structure

- The owner is the mesh that received the first level. Levels are child `InstancedMesh2` objects built by the LOD feature with the constructor option `lodOwner`, which is `@internal` and removed from the published types: the public constructor is unchanged and no throwaway buffers are allocated. `_lodOwner` is the owner of a level and `null` otherwise; `_instanceOwner` is the mesh owning the instances drawn, the owner for a level and the mesh itself otherwise; `_LODinfo` holds the configuration of an owner.
- Levels share by reference the owner's `_matrixBuffer`, `_colorBuffer` and `_availabilityArray` (resized in place). Each level owns its `DrawIndexBuffer` and adapter.
- Levels have an identity local transform and `frustumCulled = false`. A level never owns levels.

### Selection

- Every level draw runs `prepareSelection` on the owner's adapter, which caches one selection of the main list and one of the shadow list ([ARCHITECTURE](../ARCHITECTURE.md#mesh-adapters)); `performFrustumCulling` on a level selects through its owner. One selection fills every level of the active list; other level objects (e.g. shadow-only objects in a main pass) get count 0. The index buffers of the list's levels bump their version, so each draw uploads a complete prefix; the other list keeps its prefixes and versions, and a reused selection restores its counts.
- Culling (linear sphere test with the owner sphere, or BVH traversal) collects the visible available IDs without calling `onFrustumEnter`. A loop, with every intermediate value in locals, computes the metric of each collected ID, chooses its level, calls `onFrustumEnter(id, camera, cameraLOD, level)` and appends accepted IDs to the level's prefix. Linear and screen-size selections collect into the level 0 prefix, compacted in place.
- BVH selection with the distance metric and a list without hysteresis (`InstancedBVH.frustumCullingLOD`, a wrapper of bvh.js `frustumCullingLOD`) proves levels during traversal: the LOD camera position is moved into mesh-local space and the squared thresholds are divided by the squared world scale; a node whose box lies within one level's band gives that level to every leaf below it, and `onFrustumEnter` runs during traversal. Leaves whose level is `null` (box crossing a threshold) are collected backwards from the end of the level 0 array and get their level from the loop above. It requires leaf boxes that contain their instances (kept by `autoUpdateBVH`, or by the user with `bvh.move` when it is `false`: a stale leaf proves the level of its box, see [bvh](bvh.md#maintenance)), an owner sphere center inside the BVH geometry bounds (leaf boxes contain the metric point) and a world matrix whose upper 3x3 is a rotation times a uniform scale (within `1e-10`); otherwise the BVH collects candidates for the loop. Leaf boxes are rounded outward ([bvh](bvh.md)), so a proven level is the level of the instance. Both culling paths therefore assign the same levels.
- Level choice walks the thresholds in increasing level order, as three.js: distance advances while `d ≥ t_i`, screen size while `size ≤ s_i`, with the current level's threshold relaxed by its hysteresis. Thresholds are squared and scaled once per selection, so the loop has no square root or division; their scratch arrays have one entry per level (relaxed thresholds only with hysteresis) and are reallocated by structural changes. `d = 0` selects level 0 for screen size; a zero radius selects the coarsest level; no `NaN` is produced.
- List: `cameraLOD !== camera` marks a shadow pass, which uses `shadowRender ?? render`; otherwise `render`. Renderer integrations pass the main camera as `cameraLOD` in shadow passes and the draw camera otherwise. Without levels in the active list the owner selects normally.
- Hysteresis state: per list and per LOD camera, a `Uint8Array` with the level of each ID in the last selection of that camera with that list. A list keeps states only while one of its levels has hysteresis; otherwise selections allocate, read and write no state. A camera's state is allocated by its first selection with hysteresis, which chooses levels without hysteresis (state 0 is level 0, whose threshold is never relaxed): hysteresis enabled later starts without memory. Cameras are held through `WeakRef`; the state of a collected camera is dropped by the next selection with the list. Every state of a list is dropped when its last hysteresis becomes 0 and when levels are added or removed; other `update*` calls keep them. A new identity resets its ID in every state. Culled IDs keep their state. Shadow passes measure from the main camera, so the passes of every light, face and cascade share the state of that camera with the shadow list, or with the main list when there is no shadow list. With a fixed state a selection with unchanged inputs gives the same result, so cached selections and the shadow passes of a frame stay consistent.
- The owner's `autoFrustumCulling` controls every level; with `false` every level keeps its prefix.
- For meshes with levels the selection cache also keys on the LOD camera: its identity, and its world and projection matrices when it differs from the culling camera. The cached culling sphere is the owner sphere. Every LOD mutation increments `_selectionVersion`. Meshes without levels ignore the LOD camera.
- Reentrancy: selecting another mesh from `onFrustumEnter` is safe; selecting the same mesh is not.

### Lifecycle and data

- The owner's `resizeCapacity` resizes every level's draw indices and every hysteresis state. `clearInstances` sets every level count to 0.
- Per-instance writes through a level resolve the owner once per call (`_instanceOwner`) and then run the owner's path: `setVisibilityAt` increments the owner's `_selectionVersion` (the key of the only selection cache), `setMatrixAt` decomposes into the owner's entities and moves the owner's BVH leaf when the owner's `autoUpdateBVH` is set, and `updateInstances`/`updateInstancesPosition` iterate the owner's used range with the owner's entities (persistent or temporary) and return the level. Reads (`getMatrixAt`, `getVisibilityAt`, `getActiveAt`, `getColorAt`, `getPositionAt`) already read the shared data. A level's own `_selectionVersion`, `_bvh`, `instances` and `_instanceIdEnd` are never read for its instances.
- The color buffer, created on the owner, is assigned to every level and invalidates their shaders. Future instance channels follow the same rule.
- Raycasting uses the owner geometry, as in legacy. Owner bounds use the owner geometry.
- Assigning another geometry to a level is unsupported. Level geometries never change culling bounds, so structural LOD changes keep the BVH; in-place changes of the owner bounds reach the next linear selection, the BVH needs `computeBVH()`.
- `clone()` and `copy()` of an owner rebuild its levels on the copy, linked to it, in the same lists and order ([serialization](serialization.md#clone-and-copy)); a level itself cannot be cloned or copied.

## Backend impact

- All configurations: levels are ordinary `InstancedMesh2` draws with their own draw indices (`GLDrawIndices`, `StorageDrawIndices` per call depth, `AttributeDrawIndices`) and shared data adapters. Draws with count 0 are skipped by three.js (`WebGLBufferRenderer.renderInstances`, `RenderObject.getDrawParameters`), but their materials compile once. Each level is a consumer of the shared previous-matrix history.
- `WebGLRenderer`: `onBeforeShadow` receives the main camera, passed as LOD camera.
- Node renderers (WebGPU and fallback): shadow maps are nested renders with the shadow camera, whose `onBeforeShadow` receives the shadow camera twice. An owned wrapper on `ShadowNode.prototype.updateShadow`, where `frame.camera` is the camera of the receiving draw, records the LOD camera of the shadow pass; the `OnObjectUpdate` hook uses it with the shadow list. It covers `ShadowNode`, `PointShadowNode` (overrides only `renderShadow`) and CSM cascades; `TileShadowNode` (addon overriding `updateShadow`) is unsupported.
- Native WebGPU: per-depth index buffers are per level; a nested shadow selection changes the owner's index version, so the enclosing pass selects again.
- Node renderers rebuild a render object when `count` crosses 1 ([ARCHITECTURE §8](../ARCHITECTURE.md#8-open-issues)); level counts change often, so this is measured.

## Test plan

CPU (`tests/unit/lod.test.ts`, `tests/unit/lod-selection.test.ts`; references `Frustum.intersectsSphere`, `Sphere.applyMatrix4`, world-space `Vector3.distanceTo`, screen size from `fov`, `zoom`, `top`, `bottom`):

- API: add, update, remove and clear on both lists (clear of empty lists, `removeObject = false`, objects shared with the other list), `updateAllLOD` metrics from level 1 and a leading level 0 metric rejected, reorder errors suggesting remove and add, sorted insertion, reuse across lists, repetition in one list, every validation (`NaN`, `Infinity`, `≤ 0`, order, hysteresis range, LOD on a level, out-of-range index, owner removal), `removeObject = false`, `undefined`/`NaN` keeping values.
- Membership: every visible active ID in exactly one level; hidden, removed and reused IDs absent; empty and sparse populations; objects outside the list at 0.
- Exact thresholds and ±1e-4 neighbors for both metrics; multi-level jumps; perspective and orthographic zoom; metric updates between selections.
- Hysteresis: inside and outside the band, multi-level jumps, reset on reuse (every camera) and on level changes, independent lists; one state per LOD camera with alternating cameras; shadow passes of different shadow cameras sharing the state of their LOD camera; no state and no relaxed thresholds without hysteresis, scratch arrays sized to the levels; release when hysteresis returns to 0, start without memory when enabled; collected cameras; resize with several states.
- Linear and BVH parity (margin 0, margin > 0 with and without `accurateCulling`). Levels proven by the BVH equal the per-instance levels with shadow lists, a rotated and uniformly scaled parent, far coordinates and boxes from spheres; leaf boxes keep the metric point under float32 rounding; per-instance levels with hysteresis and with a nonuniformly scaled parent; per-instance levels with a metric center outside the leaf boxes; with `autoUpdateBVH = false`, levels proven from leaves moved by hand and from a stale leaf; `onFrustumEnter` with proven and per-instance levels; nested selection from `onFrustumEnter`; trees grown by insertion.
- Rotated and nonuniformly scaled parent, negative, nonuniform and zero scales, off-center geometry; every level culled with the owner bounds; structural changes keep the BVH.
- Shadow passes: shadow list and fallback to the main list; orthographic shadow camera with a perspective LOD camera and the distance metric (legacy defect).
- Orthographic LOD camera with the distance metric throws; screen size with it is valid.
- Capacity growth across the allocation boundary and shrink, `clearInstances`, color buffer created after `addLOD`, `resizeCapacity` through a level, structural calls on a level.
- Per-instance writes through a main and a shadow-only level: `setVisibilityAt` reselects with an unchanged camera (owner adapter cache, reference membership) and hides and restores IDs; `setMatrixAt` moves the owner's BVH leaf (selection matches the linear reference after relocation, margin 0 and > 0) and updates persistent entities (compared with `Matrix4.decompose`); `updateInstances`/`updateInstancesPosition` visit every active owner ID once with the owner's entities (persistent and temporary), skip removed IDs, commit matrices (compared with `Matrix4.compose`), move BVH leaves and return the level; with `autoUpdateBVH = false` the leaf is not moved.
- Selection cache: LOD mutations; a main camera moving while the shadow camera stays; each list kept across a selection of the other one, with restored counts and sorted prefixes; a shared level object (owner or later level) and a shadow pass without a shadow list select again; only shadow levels; another selection of the list, a new render with `onFrustumEnter` and toggled automatic culling invalidate.
- `onFrustumEnter` arguments and rejection.
- Level properties: copied shadow flags, `renderOrder` offsets on structural changes, owner untouched.
- Removal never disposes user resources.
- Recursive `Raycaster` reports each instance once; `Box3.setFromObject(owner)` covers the level geometries.

GPU (`tests/browser/`, WebGLRenderer and WebGPURenderer fallback/`forceWebGL`; native WebGPU suite):

- Pixels per level for both metrics; camera movement switching levels, vacated pixels; multi-level jumps; hysteresis.
- Color buffer created after `addLOD`; growth preserves the pixels of every level.
- Shadow LOD with directional, spot and point lights (instances on several cube faces, legacy defect) and two lights, compared with an equivalent scene of ordinary meshes.
- Main levels casting shadows without a shadow list use the main camera.
- A shadow map rendered between two main draws (nested on node renderers): two selections per first render and none for unchanged views with separate lists; a shared level selects again; pixels compared with ordinary meshes.
- Alternating cameras and a nested render-target pass.
- Everything culled or empty levels, then visible again (legacy issues 149/118).
- Visibility changed through a level with an unchanged camera reaches the next frame (distance probe).
- Node render object rebuilds across count changes.
- `renderOrder`, override material and material arrays on levels.

## Benchmark plan

- `benchmarks/culling.ts`: LOD cases (linear and BVH, distance and screen size, hysteresis off and on with one and two LOD cameras, 3 levels) on the three backends, validated against the reference membership outside timing; reported against non-LOD selection.
- Before/after on the existing linear and BVH selection cases (cost of the LOD dispatch).
- `benchmarks/instanced-entity.ts`: before/after for `addInstances` and `removeInstances` (hysteresis reset on new identities).
- Owner resolution in per-instance writes adds one field read per call to `setMatrixAt` and `setVisibilityAt`: before/after of `setMatrixAt` without BVH (new case in `instanced-entity.ts`) and of the existing `BVH setMatrixAt` cases; `updateInstances`/`updateInstancesPosition` resolve it once per call, outside the loop (existing lifecycle update cases).