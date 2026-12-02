# Feature specification

Functional requirements for the rewrite. Legacy API names are references, not approved signatures: agree API changes before implementing them, and fix legacy bugs instead of preserving them. Detailed contracts of each feature live in [`docs/features/`](features/), one file per feature, written during the analysis phase.

## Model

`InstancedMesh2` extends `THREE.Mesh` (not `THREE.InstancedMesh`) and draws many copies of one geometry with independent per-instance data. Everything rests on indirection:

```text
draw slot -> stable instance ID -> instance data
```

Culling, visibility, sorting and LOD choose and order IDs; they never move matrices, colors, morph weights or bone poses. Surviving IDs stay stable through removal and sorting; freed IDs may be reused. Capacity, active population, used slot range and draw count (`count`) are distinct quantities.

## Feature matrix

Every row must work on all three configurations (WebGLRenderer, WebGPU, WebGL2 fallback).

| Area | Legacy references | Minimum verification | Spec |
| --- | --- | --- | --- |
| Capacity and lifecycle | `addInstances`, `removeInstances`, `clearInstances`, `resizeCapacity`, `instancesCount`; growth, holes, ID reuse | Data preserved after growth; invalid resizes rejected; no lost or duplicate IDs | [lifecycle](features/lifecycle.md) |
| Transforms | Local matrices, group transform, reads with reusable targets, full or position-only updates, `copyTo` | Comparison with `Object3D`/`Matrix4`; rotation, nonuniform/negative scales, transformed parents | [entities](features/entities.md) |
| Optional entities | `InstancedEntity`, `createEntityArray`, `allowsEuler`; TRS helpers, user data, `remove` | Entities consistent with rendered data; explicit updates; entity-free mode preserved | [entities](features/entities.md) |
| Individual state | Writable visibility, read-only active (occupied) | Hide, remove, restore, reuse; excluded from rendering and raycasting | [lifecycle](features/lifecycle.md) |
| Color and opacity | `setColorAt`, `getColorAt`, `setOpacityAt`, `getOpacityAt`; color management, vertex colors | Pixels, blending, RGB/RGBA, updates without recompilation | [color](features/color.md) |
| Per-instance uniforms | `initUniformsPerInstance` (returns typed locations), `setUniformAt`, `getUniformAt` (through locations); float, vec2/3/4, mat3/4 | Every type in both stages, packing, resize, errors before initialization | [uniforms](features/uniforms.md) |
| Frustum culling | `perObjectFrustumCulled`, `autoUpdate`, linear and BVH; `onFrustumEnter` | Independent reference, six planes, off-center geometry, camera/projection/zoom changes | [sorting](features/sorting.md#unculled-selection) |
| Sorting | `sortObjects`, `customSort`, `createRadixSort`; opaque and transparent | IDs consumed by the GPU, duplicate depths, no missing IDs, LOD interactions | [sorting](features/sorting.md) |
| Bounds | Geometry, instance and group boxes and spheres | Empty/sparse populations, transforms, updates, invalidation | [bounds](features/bounds.md) |
| Dynamic BVH | `computeBVH`, insert/delete/clear, auto-update on movement; margin, box/sphere bounds | Ray/box/frustum queries; movement within margin and relocation; geometric parity | [bvh](features/bvh.md) |
| Raycasting | Linear and BVH, `instanceId`, `raycastOnlyFrustum` | World-space points/distances, near/far, transformed parent; parity with `Mesh`; skinned instances test a conservative sphere | [raycasting](features/raycasting.md) |
| LOD | `addLOD`, metric/hysteresis, level removal; distance or screen size | Membership of every ID, exact thresholds, multi-level jumps, cameras and sorting | [lod](features/lod.md) |
| Shadow LOD | `addShadowLOD`, separate from main LOD | Directional/spot/point shadows, six cube faces, multiple lights, culling vs LOD camera | [lod](features/lod.md) |
| Morph targets | `setMorphAt`, `getMorphAt`; relative/absolute | Per-instance weights, getters without targets, growth, GPU deformation | [morph](features/morph.md) |
| Skinning | `initSkeleton`, `setBonesAt`, bind matrix, attached/detached | Per-instance poses, hierarchies, inverse bind, resize, main and shadow | [skinning](features/skinning.md) |
| Baked skeletal animation | None (new) | Pixel parity with mixer-posed `SkinnedMesh`, no per-frame uploads, crossfades, shared bakes, bounds over every frame | [baked animation](features/baked-animation.md) |
| Baked morph animation (VAT) | None (new) | Pixel parity with mixer-posed `Mesh`, no per-frame uploads, crossfades, vertex frames per LOD geometry, bounds over every frame | [morph animation](features/morph-animation.md) |
| Skinning cost per level | None (new) | Pixel parity of reduced influences and nearest frames with `SkinnedMesh`, measured reduction error, per-level settings, unchanged crossfades | [skinning levels](features/skinning-levels.md) |
| Materials and passes | Material arrays, groups, draw range, sides, override material, renderOrder, sharing | Mixed scenes with ordinary meshes, repeated/reordered/invisible groups, restored hooks | |
| Conversion | `createInstancedMesh2From` from `Mesh`, `InstancedMesh`, `SkinnedMesh` | Matrices, colors, group transform, skeleton per declared contract | [conversion](features/conversion.md) |
| Copy and serialization | `clone`, `copy`, `toJSON`, optional resource sharing | Declared independence/sharing, LOD, custom data, disposal, JSON | [serialization](features/serialization.md) |
| Resources | Lazy/eager allocation, dirty tracking, range or scatter uploads of changed instances per buffer (`partialUpdate`), LOD sharing, `dispose` | No data uploads on unchanged frames, range or scatter uploads by cost, full uploads by setting, exact values, full index upload per selection, high IDs, no invalidation of other owners | [data buffers](features/data-buffers.md), [disposal](features/disposal.md), [ARCHITECTURE](ARCHITECTURE.md#4-storage-strategies) |

Conversion rejects instanced attributes other than the library draw indices ([conversion](features/conversion.md)): their data is indexed by draw slot, not by ID.

## Cross-feature contracts

- Callbacks without `createEntityArray` receive a reused temporary entity that must not escape. Keep a path without one object per instance.
- Euler mode is optional because Euler/quaternion synchronization has a cost. Document when updates change CPU data and when they mark it dirty.
- Getters with caller-provided targets must not allocate. Keep convenience getters separate from paths meant for hot loops.
- Transparent sorting uses the effective pass material, including overrides and groups.
- LOD picks the level from ID and metric; sorting orders draws within that level. Neither may break the other.
- Raycasting and culling use conservative bounds, including under morphing and skinning; matching GPU weights alone does not prove correct deformed bounds.
- Reused scratch state stays safe during nested rendering and queries (legacy tests used a real `Reflector`).

## Legacy defects not to inherit

The legacy suite marks these as `test.fails`; the rewrite must implement them correctly:

- Morph getters without targets.
- Sorted LOD: level jumps, transparency, threshold equality.
- Sorting with transparent overrides and transparent/mixed material arrays.
- Lazy initialization with trailing materials unused by groups.
- Raycasting with a transformed group, and the linear path after culling.
- Point-light shadow LOD with camera reuse across faces.
- Linear shadow LOD with an orthographic camera and a distance metric.
