# Conversion

Status: implemented on the three configurations. Covers the FEATURES row "Conversion"; the morph and skeleton parts follow [morph](morph.md) and [skinning](skinning.md).

Legacy sources: `src/utils/CreateFrom.ts` (`createInstancedMesh2From`); tests `tests/browser/utilities.test.ts` (conversion from `Mesh`, `InstancedMesh` with and without colors, `SkinnedMesh`, instanced attributes); examples `instancedMeshParse.ts`, `skeleton.ts` (a `SkinnedMesh` template for a crowd).

Files: `src/functions/Conversion.ts` (function, source flags and module-level helpers), `src/index.ts` (export).

## Public API

```ts
function createInstancedMesh2From<
  TGeometry extends BufferGeometry,
  TMaterial extends Material | Material[],
  TPersistent extends boolean = boolean
>(mesh: Mesh<TGeometry, TMaterial>, ...args: InstancedMesh2ConstructorArgs<TPersistent>): InstancedMesh2<TGeometry, TMaterial, Object3DEventMap, TPersistent>;
```

The options are those of the constructor, with the same entity typing (`createEntityArray: true` yields persistent entities). The source is never modified, except the bones of a `SkinnedMesh` skeleton (`matrixAutoUpdate = false`, as `initSkeleton`).

| Source | Instances | Data |
| --- | --- | --- |
| `Mesh` | none | Object3D state, geometry, material, mesh-level morph influences |
| `InstancedMesh` | IDs `0 … count − 1`, active and visible | as `Mesh`, plus matrices, colors (`instanceColor`, opacity 1) and per-instance morph weights (`morphTexture`) |
| `SkinnedMesh` | none | as `Mesh`, plus `initSkeleton(skeleton, true, bindMatrix)`; attached sources are placed at `bindMatrix` |

- Capacity: `max(options.capacity ?? 0, count)`; `maxCapacity` as given.
- Object3D state follows `Mesh.copy(source, false)`: name, `up`, position/rotation/quaternion/scale, `pivot`, `matrix`, `matrixWorld`, matrix update flags, layers, `visible`, `castShadow`, `receiveShadow`, `frustumCulled`, `renderOrder`, `static`, `animations`, `userData` (JSON copy), `morphTargetInfluences` and `morphTargetDictionary` (copies), material (array sliced) and geometry. Children, parent, draw hooks, `customDepthMaterial` and `customDistanceMaterial` are not copied, as in `Mesh.copy`. The result is not added to the scene.
- Matrices are copied exactly (no decomposition and recomposition); entities (`createEntityArray`) receive their decomposition, as `setMatrixAt`. Colors are copied as stored (linear working space, no conversion). Morph weights are read with `InstancedMesh.getMorphAt` (base column dropped) and written with `setMorphAt` semantics.
- `SkinnedMesh`: the result draws with detached semantics ([skinning](skinning.md#model)): a vertex lands at `matrixWorld · instanceMatrix · bindMatrix⁻¹ · pose · bindMatrix · v`. A detached source draws at `source.matrixWorld · bindMatrix⁻¹ · pose · bindMatrix · v`, so the copied transform reproduces it under the same parent. An attached source (the three.js default, and every `GLTFLoader` mesh, bound with an identity matrix) ignores its own transform and draws at `pose · bindMatrix · v`, so the result's position, quaternion and scale are the decomposition of `bindMatrix` instead of the source transform (`matrix` and `matrixWorld` equal `bindMatrix`): added to the scene root, its instance with an identity matrix draws as the source, whatever the armature transform (a Mixamo armature scaled by 0.01 is already in the poses). Bind matrices are TRS ([skinning](skinning.md)), so the decomposition is exact.
- Bounds, BVH, LOD, sorting and culling options start at their defaults: `boundingBox`/`boundingSphere` are not copied (the InstancedMesh ones bound its instances and are computed on demand here too).

Errors, thrown before any mesh is created:

- `TypeError` for a source that is not a `Mesh` (`isMesh !== true`), an `InstancedMesh2` (checked first: classic WebGL sets `isInstancedMesh` on its prototype) or a `BatchedMesh`.
- `Error` for a geometry with an `InstancedBufferAttribute`, listing the names: its data is indexed by draw slot, not by stable ID, so it would be wrong after culling or sorting. The classic draw-index attribute of a geometry already drawn by an `InstancedMesh2` is not enumerable, so it is never listed.
- `RangeError` when `count > maxCapacity`.
- The constructor's error before `prepareInstancedRenderer`.

Differences from legacy:

1. **Geometry is shared, never cloned.** Draw indices no longer live in the geometry on node renderers and are a reference-counted shared attribute on classic WebGL, so the source and the result can draw the same geometry. Legacy cloned it for `InstancedMesh` and `SkinnedMesh`.
2. **Full Object3D state** (`Mesh.copy` semantics). Legacy copied position, quaternion and scale of an `InstancedMesh` only, and nothing for `Mesh` and `SkinnedMesh`.
3. **Morph targets**: mesh-level influences and per-instance weights are copied (legacy TODOs).
4. **Skinning**: `bindMatrix` is copied (legacy ignored it); there is no `bindMode`, and attached sources are placed at their bind matrix.
5. **Instanced attributes are rejected** instead of warned and silently kept in the clone.
6. **Options are not mutated** (legacy wrote `params.capacity`); the `TData` generic is gone (`userData` on entities).
7. **Explicit errors** for unsupported sources (legacy accepted anything with `isInstancedMesh`/`isSkinnedMesh` flags).

## Contracts

- Ownership: geometry, materials and skeleton are shared references owned by the user; matrices, colors, weights, `userData` and morph arrays are copies. Later changes to the source do not reach the result.
- Dirty tracking: every copied channel is marked dirty once, so the first draw uploads it; no extra uploads afterwards.
- The result is an ordinary `InstancedMesh2`: per-instance culling is on (an `InstancedMesh` draws all instances), which changes no pixel.
- No callbacks run during conversion (no `onCreation`), so it is not reentrant with user code.

## Backend impact

None: CPU-only, built on the constructor and public accessors. GPU tests verify that the result draws like the source on every configuration.

## Tests

CPU (`tests/unit/conversion.test.ts`):

- `Mesh`: shared geometry and material (array sliced), Object3D state equal to the source (including `matrix`, layers, shadow flags, `renderOrder`, `userData` deep copy), independent morph influence and dictionary copies, no instances, options applied (`capacity`, `maxCapacity`, `allowsEuler`, `createEntityArray`, `useDistanceForLOD`), source and options unchanged.
- `InstancedMesh`: `count` active visible IDs; matrices bit-identical to `instanceMatrix` with rotation, nonuniform and negative scales; entities equal to `Matrix4.decompose`; `count` smaller than the source capacity; `count = 0`; capacity `max(options, count)`.
- Colors: RGB equal to `instanceColor`, opacity 1; no color buffer without `instanceColor`.
- Morph: weights equal to `InstancedMesh.getMorphAt` for every ID; no weight buffer without `morphTexture` or with a texture of zero influences; mesh-level influences kept.
- `SkinnedMesh`, attached and detached: same skeleton, `bindMatrix` copied and independent, `bindMatrixInverse` its inverse, no `bindMode`, bones with `matrixAutoUpdate = false`, `skinIndex`/`skinWeight` untouched; position, quaternion, scale, `matrix` and `matrixWorld` equal to a rotated, nonuniformly scaled `bindMatrix` for an attached source and to the source transform for a detached one.
- Errors: `InstancedMesh2`, `BatchedMesh`, non-mesh source, custom `InstancedBufferAttribute` (names in the message), `count > maxCapacity`, before renderer preparation; nothing created on error.
- The library draw-index attribute on a geometry already drawn by an `InstancedMesh2` (classic WebGL) is accepted, since it is not enumerable; a user instanced attribute with the same name is rejected.

GPU (`tests/browser/conversion-suite.ts`, WebGL and fallback in `conversion.test.ts`, native WebGPU in `conversion-webgpu.test.ts`; pixels against the source rendered alone on the same backend):

- `InstancedMesh` with a transformed parent, rotation, nonuniform and negative scales, colors, and `count` below the capacity.
- `InstancedMesh` with per-instance morph weights, against ordinary meshes with the same influences: three.js 0.186.1 `InstancedMesh` morphing is not a usable reference (classic WebGL draws nothing in this scene, the fallback draws a different image).
- `InstancedMesh` with a material array and geometry groups.
- `SkinnedMesh` (attached and detached bind mode, transformed source, translated bind matrix): one instance posed with `setBonesAt`, the result at the scene root, against the posed source.
- Source and result drawing the shared geometry in the same scene, then the source removed: both correct, no errors.

Types (`tests/types/instance-callbacks.ts`): geometry and material types inferred from the source; `createEntityArray: true` yields persistent entities.

## Benchmarks

None: conversion runs once, outside render and selection paths, through existing accessors.

## Open questions

None. Converting instanced attributes into per-instance uniforms is [proposal 11](../PROPOSALS.md#11-instanced-attributes-converted-to-per-instance-uniforms).
