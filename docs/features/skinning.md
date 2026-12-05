# Skinning

Status: implemented on the three configurations; conversion from `SkinnedMesh` is in [conversion](conversion.md); serialization follows the contracts below once it exists. Covers the FEATURES row "Skinning" and the skeleton part of "Conversion".

Legacy sources: `src/core/feature/Skeleton.ts` (`initSkeleton`, `setBonesAt`, `multiplyBoneMatricesAt`), `src/shaders/chunks/instanced_skinning_pars_vertex.glsl` (replaces `ShaderChunk.skinning_pars_vertex` globally), skinning fields and `updateMatrixWorld` in `src/core/InstancedMesh2.ts`, bone getters on LOD levels in `src/core/feature/LOD.ts`, `boneTexture.resize` in `Capacity.ts`, `InstancedEntity.updateBones`, `createFromSkinnedMesh` in `src/utils/CreateFrom.ts`; tests `tests/browser/deformation.test.ts`, `growth.test.ts`, `utilities.test.ts`; example `examples/skeleton.ts`.

Files: `src/features/Skinning.ts` (API, pose capture, skin bounds), `src/core/SkeletonData.ts` (per-skeleton hierarchy, scratch, pose capture and clip sampling, shared with the [baked animation](baked-animation.md) bake), `src/core/SkinBounds.ts` (per-owner skin bounds), `src/core/InstancedMesh2.ts` (fields, accessors), `src/core/InstancedEntity.ts` (`updateBones`), `src/features/Capacity.ts` and `src/features/Instances.ts` (pose storage growth and reset), `src/features/LOD.ts` (culling bounds), `src/features/FrustumCulling.ts`, `src/features/ComputeBounding.ts`, `src/features/Raycasting.ts`, `src/renderers/adapters/buffer/` (row access, size limits), `src/renderers/adapters/mesh/` (pose preparation, classic bind matrices), `src/renderers/webgl/InstancingShader.ts` and `DrawScope.ts` (classic variant), `src/nodes/InstanceSkinning.ts` and `src/install/node/SetupPosition.ts` (TSL), the renderer contexts (limits), `src/utils/boneMatrices.ts`, `src/utils/matrixArray.ts` (identity rows of the bind pose), `src/utils/skinAttributes.ts`, `src/index.ts`.

## Model

The semantics are those of a three.js `SkinnedMesh` in `DetachedBindMode`, with one pose per instance instead of one per skeleton:

- A pose is, per bone `i`, `P_i = boneWorld_i · boneInverse_i` (the content of `Skeleton.boneMatrices`), captured by `setBonesAt` into the instance's slot. `boneWorld_i` includes the transforms of the bones' ancestors outside the skeleton (an armature scaled by 0.01, say) at capture time.
- `bindMatrix` and `bindMatrixInverse = bindMatrix⁻¹` belong to the mesh and are set together by `initSkeleton`, never from `matrixWorld`.
- A vertex lands at `matrixWorld · instanceMatrix · bindMatrixInverse · Σ w_i P_i · bindMatrix · v`. Normals and tangents use the same skin matrix.

A captured pose does not depend on the mesh transform: the mesh places the whole crowd and the instance matrices place each instance, and moving, rotating or scaling the mesh moves the instances rigidly. There is no attached mode (three.js `AttachedBindMode` cancels the mesh world matrix, so the mesh could not move the crowd and its rotation and scale would conjugate the instance matrices). A source `SkinnedMesh` in attached mode (the three.js default) draws at `P_i · bindMatrix · v` whatever its own transform, so an instance with an identity matrix reproduces it when the mesh world matrix equals the source's `bindMatrix`. `GLTFLoader` binds with an identity matrix: place the mesh at the scene root with an identity transform, not inside the armature, whose transform (a Mixamo armature scaled by 0.01, say) the poses already contain.

## Public API

```ts
interface InstancedMesh2 {
  readonly skeleton: Skeleton | null;         // null until initSkeleton
  readonly bindMatrix: Matrix4;               // identity until initSkeleton copies one; read-only
  readonly bindMatrixInverse: Matrix4;        // bindMatrix⁻¹, set with it; read-only
  readonly skinBoundingBox: Box3 | null;      // pose-space box of every declared pose; null without skeleton; read-only
  initSkeleton(skeleton: Skeleton, disableMatrixAutoUpdate?: boolean, bindMatrix?: Matrix4): void; // @default true, identity; removes an animation bake
  setBonesAt(id: number, updateBonesMatrices?: boolean, excludeBonesSet?: ReadonlySet<string> | null): void; // @default true, null
  setBoneMatricesAt(id: number, boneMatrices: ArrayLike<number>, offset?: number): void; // Skeleton.boneMatrices layout, @default 0
  getBoneMatricesAt(id: number, target: Float32Array, offset?: number): Float32Array;  // same layout, @default 0
  copyBonesAt(id: number, sourceId: number): void;
  getBoneMatrixAt(id: number, boneIndex: number, target: Matrix4): Matrix4; // bone transform in instance space
  computeSkinBoundingBox(): void;             // resets the box to the current skeleton pose
  expandSkinBoundingBox(): void;              // expands the box by the current skeleton pose
  /** `highPrecision` skins every vertex per sample instead of bounding per-bone hulls. */
  computeSkinBoundingBoxFromClips(clips: readonly AnimationClip[], samplesPerSecond?: number, highPrecision?: boolean, root?: Object3D): void; // @default 30, false, lowest common ancestor of the bones
  /** Copies `box` (pose space) into the skin box and keeps it: baked frames no longer expand it until a compute call or initSkeleton. */
  setSkinBoundingBox(box: Box3): void;
}

interface InstancedEntity {
  updateBones(updateBonesMatrices?: boolean, excludeBonesSet?: ReadonlySet<string> | null): void;
}
```

- `setBoneMatricesAt` and `getBoneMatricesAt` use 16 floats per bone, as `Skeleton.boneMatrices`, so poses can be exchanged with three.js and stored by the application (e.g. a pose library sampled once and copied each frame). The fourth row is not stored (see Data) and reads back as `0 0 0 1`.
- Pose reads (`getBoneMatricesAt`, `getBoneMatrixAt`) return the pose an instance shows: its baked pose at `animationTime` while it plays a [baked animation](baked-animation.md), otherwise its captured or bind pose. Captured writes (`setBonesAt`, `setBoneMatricesAt`) stop baked playback; `copyBonesAt` copies captured pose and playback.
- `getBoneMatrixAt` returns `bindMatrixInverse · boneWorld_i` as captured (`boneWorld_i = P_i · boneInverse_i⁻¹`): multiplied by the instance matrix it places an object on the bone (attachments, e.g. a weapon instance).
- `computeSkinBoundingBoxFromClips` samples each clip with a temporary `AnimationMixer` on `root`, at `samplesPerSecond` (times `k / samplesPerSecond`) and at the clip end, sets the box to the union of every sampled pose, then restores the bones' `position`, `quaternion` and `scale` and uncaches the mixer. `root` defaults to the lowest common ancestor of the bones, as `SkeletalAnimationBake.addClip`: tracks of nodes outside the skeleton do not bind (they never changed the samples, which read outside parents' current `matrixWorld`) and same-named bones of other models in the scene are not reached. It comes last so that it can default (it came first before this feature was released).

Errors: `Error` for the pose and skin-box methods before `initSkeleton` (legacy), for `initSkeleton` or the skin-box methods on a LOD level (structural calls on a level), and for `computeSkinBoundingBoxFromClips` without `root` when the bones have no common ancestor; `RangeError` for a skeleton without bones, for `setBoneMatricesAt` with fewer than `16 · boneCount` values after `offset`, for `getBoneMatrixAt` with a bone index outside the skeleton, for a sample rate that is not finite and positive, and when the pose storage of the requested capacity exceeds a backend limit (texture size, storage binding size), raised by the first captured pose (which sizes the storage) or by the growth that would exceed it, leaving state intact. IDs are valid by contract and not checked, as in `setColorAt`.

### Differences from legacy

1. **Bones are read, not written.** With `updateBonesMatrices = true` the local matrix of each bone is composed from `position`, `quaternion` and `scale`, except excluded bones, whose current `matrix` is used; the hierarchy is accumulated in internal storage. With `false`, each bone's current `matrixWorld` is used as given. Legacy wrote `bone.matrix` and `bone.matrixWorld`: with a shared skeleton they only showed the last captured instance, an excluded bone used the local matrix left by the previous instance, and every bone paid matrix math on three.js objects. Attachments use `getBoneMatrixAt`.
2. **Bone order does not matter.** Parents are resolved once per skeleton; a bone whose parent is outside the skeleton reads that parent's `matrixWorld`, a bone without parent uses identity. Legacy required parents before children and threw for a root without parent.
3. **New and reused IDs start in the bind pose** (identity `P_i`: the bones where `boneInverses` were computed, so the geometry is drawn as bound), also after growth and `initSkeleton`. Legacy left zero matrices, collapsing new instances to a point until `setBonesAt`, and kept the previous owner's pose on reused IDs.
4. **`bindMatrix` comes from `initSkeleton`** (copied, default identity as in legacy), with `bindMatrixInverse` computed once from it; `initSkeleton` with the current skeleton changes neither. Both are read-only: writing into them is unsupported. three.js `SkinnedMesh.bind` without a matrix uses `matrixWorld` and recomputes `boneInverses`, which would modify a shared skeleton: not adopted. Conversion from a `SkinnedMesh` passes its `bindMatrix` (legacy ignored it).
5. **`initSkeleton` with a different skeleton** replaces the pose storage (every instance back to the bind pose), recomputes the skin box and invalidates the shaders. The same skeleton is a no-op (legacy). It returns `void` (legacy).
6. **Skinned culling bounds.** Culling, BVH, bounds methods and the raycast prefilter use `skinBoundingBox` instead of the bind-pose geometry bounds (legacy), see Bounds.
7. **Raycasting tests the skin sphere of each instance**, which contains every declared pose, instead of the geometry (see Bounds): one test per candidate, independent of vertex count and pose. Legacy raycast the bind pose.
8. **No global shader changes.** Legacy replaced `ShaderChunk.skinning_pars_vertex` for every material and wrote `USE_SKINNING` into the shader defines (shared with `material.defines`). The rewrite injects skinning per draw scope (classic) or per node graph.
9. **Affine skinning.** Bone and bind matrices are affine (TRS, no shear, as in three.js): the shaders sum the three affine rows of the four bones with the skin weights once per vertex and skin positions, normals and tangents through that sum and the 3×3 parts of the bind matrices, equal to the three.js formula for affine matrices.
9. **Geometry without `skinIndex` or `skinWeight` draws rigid**, with one warning per geometry, like `GLTFLoader` ("Skinning disabled"). three.js renderers do not handle it: WebGPU warns and reads zero weights (the geometry collapses to the origin), classic WebGL reads the default attribute value.
10. **New pose access**: `setBoneMatricesAt`, `getBoneMatricesAt`, `copyBonesAt`, `getBoneMatrixAt`, and the skin-box methods.
11. **Always detached.** No `bindMode`: legacy and three.js default to `AttachedBindMode`, where `updateMatrixWorld` set `bindMatrixInverse = matrixWorld⁻¹` on every call, so moving the mesh did not move the instances, its rotation and scale conjugated the instance matrices, and every move changed the culling box (a BVH rebuild per move) and the classic bind texture (an upload per move). Migration: remove `bindMode` assignments, and move a mesh placed inside the armature (or given the source's transform to compensate) to the scene root with an identity transform, its instance positions in world units.

## Contracts

### Data

- Pose storage: one `InstanceBuffer` per owner with `itemSize = 12 · boneCount`: each bone stores the three rows of `P_i`, whose fourth row is `0 0 0 1` (products of TRS and inverse TRS matrices are affine). It is 25% smaller than the legacy `mat4` layout in memory, uploads and texel reads. `initSkeleton` creates it empty (no array, renderer placeholder); the first captured pose sizes it to the capacity in the bind pose (`_posesAllocated`), and only then does it grow, shrink and reset with the other buffers. Shader inputs do not change when it is sized: node graphs read it behind a per-object flag, classic variants select it per draw. Until then every instance draws the bind pose, so meshes driven by an animation bake never allocate it. `bonesBuffer` is `null` until it is sized. Disposed by the mesh; it never exists for meshes without a skeleton.
- Per-skeleton derived data (parent slot of each bone, evaluation order, scratch hierarchy storage of 16 doubles per bone plus identity and outside parents, scratch rows of the current pose) is created on first use and shared by every mesh using that skeleton; it is rebuilt when the bone count changes, while reparenting bones after the first use is not detected. `skeleton.boneInverses` are read at each capture.
- The skeleton, its bones and the geometry are user-owned: never disposed, never modified, except `matrixAutoUpdate` and `matrixWorldAutoUpdate` set to `false` by `initSkeleton` when `disableMatrixAutoUpdate` is `true` (legacy, not restored).
- Weights are used as given, as in three.js: no normalization or validation at runtime. `GLTFLoader` normalizes skinned meshes on load; other sources can call `SkinnedMesh.normalizeSkinWeights`.

### Updates

- Every pose write (`setBonesAt`, `setBoneMatricesAt`, `copyBonesAt`) writes the instance's slot and marks its row/chunk dirty. It never touches bounds or the BVH. Unchanged instances never upload; per-frame updates of many instances upload their ranges.
- Poses may be written inside `onFrustumEnter` (legacy example): selection runs before the draw prepares buffers (on node renderers as the first object update of the graph, before per-object uniforms), so the pose reaches the same draw, the first captured pose included. On node renderers shadow maps render nested in the first receiving draw, before its selection, so shadows use poses written by the shadow pass's own selection or earlier.
- `excludeBonesSet` is read per bone per call (legacy semantics). Faster forms (resolved masks) only with a measured benefit.
- `updateMatrixWorld` and `updateWorldMatrix` never touch the bind matrices: they are not overridden.

### Animation patterns

Every pattern shares one skeleton (no `SkeletonUtils.clone` per instance) and captures each instance right after posing the bones:

- **One mixer per instance** (independent clips, weights, crossfades): `mixers[id].update(delta); mesh.setBonesAt(id);`. Mixers write the shared bones in turn. A bone that the instance's actions do not animate keeps the value left by the previous instance, so the clips used together must animate the same bones.
- **One mixer, state per instance** (same clips, different time, speed or weights): set `action.time` (and weights) from the instance's state, then `mixer.update(0); mesh.setBonesAt(id);`. Not `mixer.setTime`, which rewinds every action (legacy example).
- **Pose library**: sample poses once with `getBoneMatricesAt` (or `skeleton.boneMatrices` after `skeleton.update()`), then `setBoneMatricesAt` per instance; `copyBonesAt` shares a pose between instances.
- Throttling (updating far instances at a lower rate in `onFrustumEnter`, LOD-dependent excluded bones) works with every pattern. Clips played on the GPU without per-frame CPU work or uploads are [baked animations](baked-animation.md).

### Bounds

- `skinBoundingBox` is one box for the whole mesh, in pose space (the space of `Σ w_i P_i · bindMatrix · v`, before `bindMatrixInverse`), computed as three.js `SkinnedMesh.applyBoneTransform` does: every vertex skinned with the pose (the stored float32 rows), with the weights as given. It covers the owner geometry only: LOD and shadow levels share it, and their geometries must lie inside it ([LOD](lod.md)). An owner geometry without skin attributes draws rigid: the box stays empty and culling, sorting, bounds and raycasting use its geometry bounds, as without skeleton. The box is read-only: culling reads bounds computed from it when it changes, so writing into it reaches no culling; change it with `expandSkinBoundingBox` or `setSkinBoundingBox`.
- `initSkeleton` computes it from the current skeleton pose, as three.js computes `SkinnedMesh` bounds from the current pose. The application declares the other poses with `expandSkinBoundingBox` or `computeSkinBoundingBoxFromClips`. Bounds are conservative for the declared poses only: a pose outside the box can be culled or missed by the raycast prefilter, as with an animated `SkinnedMesh` whose bounds are not recomputed. A geometry assignment needs a new computation (the box is not updated automatically); a new LOD level does not change it, and `initSkeleton` with a new skeleton and bind matrix recomputes it.
- Culling: `getCullingBox`/`getCullingSphere` transform the skin box by `bindMatrixInverse` (the sphere bounds that box), or return the geometry bounds of an owner geometry without skin attributes; linear culling uses the sphere in place of the geometry sphere, so per-instance cost is unchanged. The culling box changes only with the skin box or `initSkeleton`, never when the mesh or its parents move, so a moving mesh keeps its BVH. The culling box and sphere are computed when the skin box changes and by `initSkeleton`, and a BVH is rebuilt then if they differ from its leaves ([BVH](bvh.md#maintenance)); selection and raycasting only read them.
- `computeBoundingBox`/`computeBoundingSphere` and BVH leaf boxes use the transformed skin box with each instance matrix.
- Raycasting of a skinned geometry tests, per candidate instance, the skin culling sphere transformed by `matrixWorld · instanceMatrix` (an ellipsoid under nonuniform scale): the ray goes to instance space keeping its world parameter, and the hit is the first point at or after the ray origin, as `Ray.intersectSphere` (the exit point when the origin is inside). Hits carry `distance`, the world `point`, `object` and `instanceId`, no face; `near`/`far` apply; instances with a singular matrix are not hit. The hit is conservative: every declared pose of the instance lies inside, so a ray that hits the deformed geometry hits the sphere no farther. Geometries without skin attributes are raycast rigidly. A BVH builds the leaves of skinned meshes from the cube around the skin sphere, so BVH and linear raycasting report the same hits.
- Morph position targets are applied before skinning in the box computation ([morph](morph.md#bounds)).
- Several poses at once (baked frames, `computeSkinBoundingBoxFromClips`) use per-bone convex hulls by default, or skin every vertex per pose with `highPrecision = true` (the smallest box), see [baked animation](baked-animation.md#bounds); one pose (`initSkeleton`, `computeSkinBoundingBox`, `expandSkinBoundingBox`) is always exact.
- Override: `setSkinBoundingBox(box)` copies `box` into the skin box and keeps it (an owner geometry drawn rigid still culls with its geometry bounds): baked frames, other bakes and `crossFade` changes do not expand it, `expandSkinBoundingBox` still does, and `computeSkinBoundingBox`, `computeSkinBoundingBoxFromClips` and `initSkeleton` return to computed bounds. Uses: bounds computed offline, a second mesh with the same geometry, bake and `bindMatrix` (`b.setSkinBoundingBox(a.skinBoundingBox)`). Called before `setAnimationBake`, it skips the bake bounds computation. Throws on a LOD level and without skeleton; `RangeError` for an empty box or a non-finite value.

### Interactions

- LOD: levels share the owner's pose buffer, skeleton, bind matrices and skin box; every level geometry indexes the same bones. Shadow levels draw skinned with the same poses.
- Lifecycle: `addInstances` and reuse reset the pose to the bind pose; growth preserves the retained prefix and initializes new slots (including padding) to the bind pose. Before the first captured pose there is nothing to reset or grow.
- Sorting is unaffected by poses: it orders IDs by the skin culling sphere center moved by each instance matrix ([sorting](sorting.md)).
- Velocity (TRAA, motion blur) with skinning is future work: the previous position is skinned with the current pose, so bone motion produces no velocity while instance motion does.
- Copy and serialization: `clone`/`copy` copy poses, bind matrices and skin box and reference the same skeleton (as `SkinnedMesh.copy`), or share the pose buffer with `shareResources`. `toJSON` writes the skeleton uuid, `bindMatrix`, the skin box and the poses.
- Conversion (`createInstancedMesh2From(SkinnedMesh)`): `initSkeleton(mesh.skeleton, true, mesh.bindMatrix)`; an attached source (which ignores its own transform) places the result at its `bindMatrix` instead of its transform, a detached source keeps the copied transform ([conversion](conversion.md)); `skinIndex`/`skinWeight` stay in the geometry.
- Reentrancy: pose writes call no user code during the bone loop, so the per-skeleton scratch storage is safe for nested renders and meshes sharing a skeleton. `computeSkinBoundingBoxFromClips` drives a mixer and must not run during a render.

## Backend impact

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Pose storage | `TextureInstanceData`, `3 · boneCount` texels per instance, rows of complete instances | `StorageInstanceData`, storage buffer (`vec4` elements) | `TextureInstanceData` |
| Bind matrices | Per-mesh uniforms set per draw | `reference('bindMatrix')`, `reference('bindMatrixInverse')` on the object, as three.js | Same as WebGPU |
| Shader | GLSL injected by the draw scope | TSL node in the patched `setupPosition` | Same TSL graph, texture loads |
| Limit | `maxTextureSize` per side | `maxStorageBufferBindingSize` (128 MiB by default: about 43k instances with 65 bones) | `maxTextureSize` |

- Buffer adapters provide `createItemReader(id)`, whose rows are the `vec4` values of the item (`bone · 3 + k` for poses): the first texel of the item is resolved once and the rows are the following texels of the base texture node (instances never cross texture rows), or elements of a second read-only `vec4` storage node on the same buffer, swapped on resize like the item node. Before the first capture the graph adds the bind pose `Σ wᵢ · I` in one branch per vertex, as the classic identity variant. The 64-instance chunk of `StorageInstanceData` is about 200 KB per range with 65 bones (unchanged, not measured).
- `getArrayLength` throws `RangeError` beyond `maxTextureSize` (classic `renderer.capabilities`, fallback `MAX_TEXTURE_SIZE`) or `maxStorageBufferBindingSize` (WebGPU device); `resizeCapacity` checks the matrix and pose buffers before changing anything.
- Classic WebGL: the shader variant gains the skinning dimensions: bone count (baked as a constant), captured poses and baked records ([baked animation](baked-animation.md#backend-impact)), so programs are per material, color presence and these dimensions; the private-properties map is keyed by variant instead of the two fixed slots. Injection, only when the mesh has a skeleton, the geometry has `skinIndex` and `skinWeight` and the shader has the chunk, replaces `#include <skinning_pars_vertex>` with `#define USE_SKINNING` and `in vec4 skinIndex`/`skinWeight` (the program prefix declares them only when three.js enables skinning). Declarations before `main` read the bone rows of the instance: the pose texture by draw ID (bone count baked; the poses of an instance share one texture row, whose first texel `main` resolves once), the baked frames, or the bind pose before the first captured pose. The start of `main` reads the affine rows of the bind matrices and sums the rows of the influences the geometry uses with the weights ([skinning levels](skinning-levels.md#influence-count)). `skinbase_vertex` is removed; `skinnormal_vertex` and `skinning_vertex` are replaced by the affine transform of that sum (`bindMatrixInverse · Σ wᵢ Bᵢ · bindMatrix`, directions through the 3×3 parts), before the instancing chunks. Depth and distance materials include the same chunks, so shadows skin. Materials without the chunk (custom shaders) draw rigid, as with `SkinnedMesh`. The pose texture is a shared uniform bound per draw like matrices and colors. three.js sets `bindMatrix`/`bindMatrixInverse` in `setProgram` only for `isSkinnedMesh`, after the draw hooks, so each mesh adapter keeps their three affine rows (texels 0-2 and 3-5), with `animationTime` (texel 6), in a 7-texel data texture (an `InstanceBuffer` with one 28-float item), rewritten and uploaded only when a float32 value changed, and bound per draw like the other textures. A geometry without skin attributes warns once and draws rigid.
- Node renderers: three.js `setupPosition` order is morph, skinning, displacement, instancing, `positionNode`. For a skinned draw the patch clears `displacementMap` (like `positionNode`) during the original call, then applies instance skinning (`positionLocal`, `normalLocal`, `tangentLocal`, `skinIndex` as `uvec4` as three.js does), the displacement, the instance transform and `positionNode`. `initSkeleton` invalidates the shaders (`dispose` dispatch); a geometry gaining or losing skin attributes already creates new render objects.
- Uploads keep the existing dirty-range strategy; poses add no per-frame work when unchanged.

## Test plan

CPU (`tests/unit/`), independent references are `SkinnedMesh` (`applyBoneTransform`, `getVertexPosition`, `computeBoundingBox`, `raycast`), `Skeleton.update`, `AnimationMixer`, `Matrix4` and `Box3`:

- Captured poses equal `Skeleton.boneMatrices` and deform every vertex like a detached `SkinnedMesh` with the same skeleton and bind matrix, non-identity bind matrix; `bindMatrixInverse` equals the detached `SkinnedMesh` one after `initSkeleton` and does not change when the mesh or its parent moves, nor on `initSkeleton` with the same skeleton; captured poses survive a move.
- Hierarchies: child listed before parent, root without parent, root parent outside the skeleton and transformed, transformed mesh parent.
- Negative, nonuniform and zero scales on bones, on instances and on the mesh.
- `updateBonesMatrices = false` uses `matrixWorld`; excluded bones use their `matrix`; bones are never modified.
- `setBoneMatricesAt`/`getBoneMatricesAt` round trip with `Skeleton.boneMatrices` and offsets; `copyBonesAt`; `getBoneMatrixAt` times the instance matrix equals the world matrix of the bone under a transformed `SkinnedMesh`.
- Animation patterns: a mixer per instance and one mixer with per-instance time produce, per instance, the poses of a dedicated `SkinnedMesh` driven alone.
- Errors: pose methods before `initSkeleton`, `initSkeleton` and skin-box methods on a level, skeleton without bones, short `setBoneMatricesAt` input, bone index out of range, capacity over the backend limit (state intact).
- `initSkeleton`: same skeleton no-op, different skeleton resets poses and invalidates shaders, `disableMatrixAutoUpdate` both values.
- Lifecycle: new IDs in bind pose, removed and reused IDs reset, growth across texture rows and 64-instance chunks preserves poses and initializes new slots, shrink.
- Several bones whose parent is the same object outside the skeleton.
- Storage row access: one storage node per buffer, swapped on resize; growth beyond the WebGPU storage binding size and the texture size leaves state intact.
- LOD levels selected through the BVH with skinned bounds.
- Dirty tracking: one pose write marks only its range and does not move BVH nodes; unchanged frames prepare nothing.
- Skin box: equals `SkinnedMesh.computeBoundingBox` for one pose; contains every vertex of every sampled frame with `computeSkinBoundingBoxFromClips`, which restores bone TRS; the same box with and without an explicit `root`, unchanged by a second model with the same bone names in the scene, `Error` without `root` for bones without common ancestor; owner geometry without skin attributes: empty skin box, culling, sorting, BVH and raycasting through the geometry bounds; expansion; LOD levels share the owner box and never read their geometry; unnormalized weights handled as three.js.
- `setSkinBoundingBox`: culling, BVH and raycast use the given box; baked frames, another bake and a `crossFade` change keep it, `expandSkinBoundingBox` expands it, compute calls and `initSkeleton` replace it; set before `setAnimationBake` reads no geometry; errors on a level, without skeleton, with an empty or non-finite box, state intact.
- Culling (linear and BVH): an instance in a declared pose outside the bind bounds is selected when visible and rejected when not; after moving the mesh the selection follows it, the culling box is unchanged and the BVH is not rebuilt; empty and sparse populations, hidden instances.
- `computeBoundingBox`/`computeBoundingSphere` and `Box3.setFromObject` contain instances in declared poses.
- Raycasting against an independent reference (`Ray.intersectSphere` in instance space with the sphere of `skinBoundingBox` through `bindMatrixInverse`), linear and BVH, transformed mirrored parent, nonuniform instance scale, hidden and removed IDs, `near`/`far`, origin inside a sphere, singular instance; every `SkinnedMesh.raycast` hit of the posed instance has a sphere hit no farther.
- `InstancedEntity.updateBones` with and without the entity array.
- Two meshes sharing a skeleton; disposal releases the pose buffer and never disposes skeleton or geometry.
- Geometry without skin attributes: rigid, one warning.
- Classic injection: variant keys per bone count, `ShaderChunk` and `material.defines` unchanged, materials without the skinning chunk unaffected.

GPU (`tests/browser/`, WebGLRenderer, WebGPU and fallback separately; shader errors fail):

- Two instances with different poses render different pixels; pixel parity with a detached `SkinnedMesh` (`bindMatrixInverse = bindMatrix⁻¹`, `matrixWorld = mesh.matrixWorld · instanceMatrix`) in the same pose under a translated, rotated, nonuniformly scaled parent, with identity and non-identity bind matrices, and after moving and rotating the mesh.
- Two meshes with different bind matrices sharing a material draw correctly in the same frame (per-draw bind uniforms).
- Lit normals of a bent bone match a `SkinnedMesh` (`MeshStandardMaterial`).
- Directional, spot and point shadows (six faces) of skinned instances; shadow LOD levels skinned.
- LOD levels skinned with the shared poses; level geometry without skin attributes drawn rigid.
- Growth across texture rows and storage chunks uploads new poses; a single pose write uploads only its range.
- Mixed scene: an ordinary `SkinnedMesh` sharing the material keeps correct programs and output.
- Node renderers: `displacementMap` and `positionNode` applied after skinning as on a `SkinnedMesh`; nested rendering.
- Override material and material arrays with groups; geometries with tangents and without normals.
- Node renderers: velocity of moving skinned instances in a velocity MRT.

## Benchmark plan

No legacy baseline in this repository: absolute costs, the three.js equivalent, and before/after of the shared paths the feature touches.

- `benchmarks/index.ts` with `BENCH_SUITE=skinning`: pose writes with a 65-bone mixamo-like rig (`setBonesAt` full, with 36 excluded bones and from `matrixWorld`, `setBoneMatricesAt` from a pose library, `copyBonesAt`), one mixer with per-instance time, the three.js equivalent (`updateMatrixWorld` + `Skeleton.update` + copy), linear selection with and without a skeleton (same bounds), `updateMatrixWorld` of a skinned mesh, and BVH selection of a skinned mesh, static and moved before each selection.
- `benchmarks/skeleton.ts`: the skeleton example (`examples/skeleton/`) per backend, CPU time per frame without pose updates, at the example update rate, with mixer updates of every drawn instance, and with pose-library copies of every drawn instance.
- Before/after of the shared paths against the source without skinning: construction and empty-draw preparation, node draw preparation (WebGPU and fallback), `addInstances`, linear and BVH selection (`culling.ts`).
- Not measured: GPU vertex cost, upload bandwidth, memory, the `StorageInstanceData` chunk size for large items.

## Future work

- Velocity with skinning: previous poses through a generalized `InstanceMatrixHistory`.
- Removing a skeleton: not provided (three.js `SkinnedMesh` has no equivalent); can be added without breaking the API.
