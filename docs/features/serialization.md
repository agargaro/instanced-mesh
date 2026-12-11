# Copy and serialization

Status: renderer independence of `toJSON` implemented (below). `clone` and `copy` implemented ([below](#clone-and-copy)). Instance data in JSON and the loader are pending; the legacy JSDoc contract further below is the starting point for them, and `tests/browser/serialization.test.ts` in the legacy repository is an additional specification.

Files: `src/install/webgl/Serialization.ts` (the mesh `toJSON` patch), `src/install/Installation.ts`, `src/renderers/webgl/GLDrawIndices.ts` (attribute `toJSON`).

## Renderer independence

While a renderer is installed, the JSON of an `InstancedMesh2` and of the geometries it draws is the same with `WebGLRenderer` and `WebGPURenderer` (WebGPU and fallback): the mesh as an ordinary `Mesh` of type `InstancedMesh2`, and each geometry as before any mesh drew it. Meshes are not migrated on uninstall: geometries drawn under `WebGLRenderer` keep the draw-index attribute, which stays out of their JSON.

- Without patches `Object3D.toJSON` writes the mesh as a `Mesh` with `type: 'InstancedMesh2'` (geometry, material, Object3D state). Instance data is not written yet (pending, see below).
- The `WebGLRenderer` integration sets `isInstancedMesh = true` on the prototype, so three.js 0.187.0 `Object3D.toJSON` would write `type: 'InstancedMesh'`, `count`, `instanceMatrix` (the draw-index attribute, whose `toJSON` returns an empty attribute) and `instanceColor` when not `null`. The installation wraps `InstancedMesh2.prototype.toJSON`: after the original, the written object gets `type: 'InstancedMesh2'` back and is rebuilt without `count`, `instanceMatrix` and `instanceColor` (no `delete`). Children and the root/nested (`meta`) cases go through the same wrapper.
- Geometries drawn by a mesh hold the draw-index attribute `ezim2Id` as a non-enumerable property of `geometry.attributes` while `WebGLRenderer` is installed ([ARCHITECTURE §6](../ARCHITECTURE.md#draw-indices)): `BufferGeometry.toJSON`, `copy` and `clone` enumerate attributes, so geometry JSON, clones and copies never contain it, with no geometry patch. A copy into a drawn geometry drops it until the next draw of that geometry defines it again. Other attributes, their order and every other geometry are untouched; a user attribute named `ezim2Id` on a geometry no mesh draws is kept.
- The wrapper runs only during serialization: draws, selection and uploads are unchanged. It is restored on uninstall like every patch.

## Clone and copy

Files: `src/features/Copy.ts`, thin `copy` wrapper in `src/core/InstancedMesh2.ts` (the `super.copy` call), `src/features/LOD.ts` (copy of the level structure).

### Public API

```ts
clone(recursive?: boolean): this;                 // default true, as Object3D.clone
copy(source: this, recursive?: boolean): this;    // default true, as Mesh.copy
```

- `clone` constructs a mesh with the source's construction options (`capacity`, `maxCapacity`, `allowsEuler`, `createEntityArray`, `useDistanceForLOD`) and copies the source into it. It replaces `Object3D.clone`, which calls the constructor without arguments.
- `copy` replaces the whole instance state of the target with an independent copy of the source's, then copies `Mesh` state as `Mesh.copy(source, false)` (geometry and materials shared, Object3D state, morph influences) and, with `recursive`, clones the source's children that are not its LOD levels.
- Errors: `copy` throws when the target or the source is a LOD level (levels draw their owner's data; copy or clone the owner), and when the construction options of target and source differ (they are fixed at construction; use `clone`). `copy(this)` returns `this` unchanged.
- **Differences from legacy:** legacy `clone(recursive)` copied the data textures only (no availability, free IDs, entities or LOD) and had no `shareResources`; the planned `shareResources` parameter is dropped: clones never share instance data (a shared buffer would need copy-on-resize and a shared lifecycle). `customSort` no longer exists ([sorting](sorting.md)).

### Contracts

- **Independent:** matrices, colors and opacities, captured poses, morph weights, per-instance uniforms and playback records are copied into new buffers of the same capacity, with the source's `partialUpdate`; availability (visibility and occupancy), free IDs and their order, used range, active count and morph weight count are copied. Later writes, additions, removals and resizes of either mesh never affect the other. New buffers upload whole on their first draw.
- **Shared by reference, as three.js clones share them:** geometry, materials, skeleton, animation bake, the per-instance uniform layout (immutable: locations from the source stay valid on the clone), `onFrustumEnter`.
- **Copied values:** `bindMatrix`, `bindMatrixInverse`, `skinBoundingBox` (including a box fixed with `setSkinBoundingBox`), `animationTime`, `interpolateFrames`, `sortObjects`, `perObjectFrustumCulled`, `autoFrustumCulling`, `autoUpdateBVH`, `boundingBox` and `boundingSphere` (cloned, or `null`).
- **Selection:** the draw count and draw-index prefix of the mesh and of every level are copied, so a clone with `autoFrustumCulling = false` draws what the source draws; with automatic culling the next draw selects again. Selection caches, LOD hysteresis states and previous-frame matrices start empty (a new ID history: zero velocity on the first draw).
- **Entities:** with `createEntityArray`, every active ID gets a new entity with the source entity's position, quaternion and scale (and Euler rotation). Entity data is not copied yet: `userData` starts as `null` and the properties the application added to entities are absent on the clone; copy them after cloning when needed.
- **LOD:** levels are part of the mesh state, kept also with `recursive = false`: the clone gets new level meshes, linked to it, with the same geometries, materials, metrics, hysteresis, `interpolateFrames`, `sortObjects`, shadow flags and Object3D state, in the same lists and order; a mesh shared by the main and shadow lists stays shared. Children keep the source's order.
- **BVH:** not copied: the clone has no BVH (`bvh === null`) and culls linearly until the application calls `computeBVH` with the configuration it chooses. `copy` disposes the target's BVH.
- **Target state:** `copy` first releases what the target owned: its LOD level meshes (removed and disposed as `clearLOD`), BVH, data buffers beyond the matrices, uniform layout, skeleton, bake, skin and morph bounds. Its shaders change inputs (`invalidateShader`).
- **Reentrancy:** not supported inside `updateInstances`/`addInstances` callbacks or draw hooks, as other structural changes.

### Backend impact

The clone creates its buffers and adapters through the prepared renderer context, as any new mesh: classic WebGL attaches its draw indices to the shared geometry attribute, node renderers build graphs for the new mesh id. No renderer code changes. Cloning before `prepareInstancedRenderer` or after uninstall throws, as construction does.

### Test plan

CPU (`tests/unit/copy.test.ts`):

- Clone of a populated mesh equals the source: matrices, colors/opacities, morph weights, poses, uniforms, records, visibility, occupancy, free IDs (reuse order), used range, `instancesCount`, `capacity`, bounds; compared with the source's public getters.
- Independence both ways: writes, additions, removals, `resizeCapacity`, `clearInstances` and `dispose` on one never change the other; the clone grows beyond the source capacity.
- Empty mesh, sparse population with hidden, removed and reused IDs, an allocation boundary (capacity full).
- Entities: new objects, same TRS and Euler, `userData` `null`, extra properties absent; temporary-entity meshes.
- LOD: main and shadow lists, a mesh shared by both lists, metrics, hysteresis, levels linked to the clone (`_lodOwner`), `recursive = false` keeps levels, user children cloned only with `recursive`, child order.
- Skinning and bakes: skeleton and bake shared, bind matrices copied, fixed skin box kept, records copied.
- Errors: clone of a level, copy into a level, copy from a level, different construction options; `copy(this)`.
- `scene.clone()` clones the meshes it contains through the override.
- No BVH on the clone, also when the source has one; `copy` disposes the target's BVH.

GPU (`tests/browser/copy-probe.ts`, every configuration: `WebGLRenderer` and the WebGPU fallback in `copy.test.ts`, native WebGPU in `copy-webgpu.test.ts`):

- A clone placed beside the source draws its copy (sparse IDs, rotated and scaled instances, colors, an instance drawn by a LOD level) as ordinary meshes do; changing the clone (color, matrix, visibility) leaves the source pixels unchanged; disposing the source keeps the clone drawable.

### Benchmark plan

None: `clone`/`copy` are not per-frame paths and no hot path changes.

## Legacy contract (pending parts)

- Extra entity data must be JSON-compatible for `toJSON`.
- `toJSON` omits BVH, GPU resources, renderer state and callbacks. Output does not depend on the installed renderer ([renderer independence](#renderer-independence)). Reconstruction needs a dedicated loader: standard `ObjectLoader` does not round-trip `InstancedMesh2`.
- Serialization excludes renderer context and patches; clones use the prepared context.

## Tests (renderer independence)

CPU (`tests/unit/serialization.test.ts`, CPU renderers):

- Mesh JSON equal to that of an ordinary `Mesh` copied from it (same uuid), with `type: 'InstancedMesh2'` and no `count`, `instanceMatrix`, `instanceColor`, with `WebGLRenderer` and `WebGPURenderer` (WebGPU and fallback); its geometry equal to the geometry JSON written before preparation.
- Root call, `JSON.stringify` (string `meta`) and a mesh nested in a `Group` (child object written by the parent).
- Geometry drawn by a mesh: no `ezim2Id` in its JSON, other attributes in the same order; a clone and a copy of it have no draw-index attribute; an ordinary geometry unchanged; a user attribute named `ezim2Id` kept.
- Only `InstancedMesh2.prototype.toJSON` is patched (`BufferGeometry.prototype.toJSON` stays three.js's), and uninstall restores it.

GPU (`tests/browser/classic-webgl.test.ts`, real `WebGLRenderer`):

- After draws, mesh and geometry JSON as above; drawing again after `toJSON` gives the same pixels (the attribute stays attached).
- A drawn geometry whose attributes were replaced by `copy` or an assignment, or whose `ezim2Id` the application deleted or set, draws like ordinary meshes in the next frame with the attribute defined again: shared by two meshes after a frame that drew none of their instances, and in the shadow pass, the first draw of the frame.

## Benchmarks (renderer independence)

None: only `toJSON` changes, which is not a per-frame path; draws, selection and uploads are untouched.
