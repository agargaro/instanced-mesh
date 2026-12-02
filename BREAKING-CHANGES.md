# Breaking changes from 0.3.x to 1.0

`1.0` is a TypeScript rewrite for three.js r187 that supports `WebGLRenderer` and `WebGPURenderer` (native WebGPU and its WebGL2 fallback). Behaviors that were bugs in 0.3.x are fixed, not preserved.

## Requirements

- `three` is a peer dependency pinned to `>=0.187.0 <0.188.0`. Other three.js versions are not supported.
- Node `>=22.18.0` for development and tooling.
- The package is ESM only: `build/index.cjs` and `require('@three.ez/instanced-mesh')` no longer exist. The entry point is `build/index.js`, with declarations in `build/types/`.

## Renderer preparation

The renderer must be prepared once, before creating any `InstancedMesh2`:

```ts
import { prepareInstancedRenderer } from '@three.ez/instanced-mesh';

await renderer.init(); // WebGPURenderer only
prepareInstancedRenderer(renderer); // WebGLRenderer or WebGPURenderer
```

- The `renderer` constructor parameter is removed. 0.3.x used it to initialize buffers early; buffers are now created by the mesh itself.
- A `WebGPURenderer` must be initialized (`await renderer.init()`) before `prepareInstancedRenderer`, which is synchronous.
- `uninstallInstancedRenderer()` removes the integration.

## `InstancedMesh2` constructor

| 0.3.x | 1.0 |
| --- | --- |
| `new InstancedMesh2(geometry, material, params, LOD)` | `new InstancedMesh2(geometry, material, options)`; the fourth `LOD` argument is internal and removed |
| `params.renderer` | removed, see [Renderer preparation](#renderer-preparation) |
| `params.createEntities` | `createEntityArray` |
| `params.capacity` | unchanged; `maxCapacity` is new |
| Geometry reused by another mesh was cloned | geometry is shared, never cloned |

## Renamed

| 0.3.x | 1.0 |
| --- | --- |
| `autoUpdate` | `autoFrustumCulling` |
| `resizeBuffers(capacity)` | `resizeCapacity(capacity)` |
| `InstancedMeshBVH` | `InstancedBVH` (type only) |
| `LODinfo` | `LODInfo` |
| `InstancedEntity.owner` | `InstancedEntity.mesh` |
| `InstancedEntity.copyTo(target)` | `InstancedEntity.copyTransformTo(target)` |
| `matricesTexture`, `colorsTexture`, `morphTexture`, `boneTexture`, `uniformsTexture` | read-only `matricesBuffer`, `colorsBuffer`, `morphBuffer`, `bonesBuffer`, `uniformsBuffer` (`InstanceDataBuffer`; the GPU resource is not exposed) |

## Removed

- `customSort`, `createRadixSort` and the other `SortingUtils` (`sortOpaque`, `sortTransparent`).
- `raycastOnlyFrustum`.
- `perObjectFrustumCulled` as a public property (it is private).
- `instanceIndex`, `availabilityArray` and the other internal buffers/attributes: `GLInstancedBufferAttribute`, `SquareDataTexture`, `PropertiesOverride`, `InstancedRenderList`.
- `InstancedMesh2.copyBase`.
- `InstancedEntity.setMatrixIdentity`.
- The exported GLSL chunks and `ShaderChunk` patching (`instanced_pars_vertex`, `instanced_vertex`, `instanced_color_*`, `instanced_skinning_pars_vertex`). Custom `ShaderMaterial` instancing is not supported yet.

## Behavior changes

- **Culling bounds.** The culling sphere of an `InstancedMesh2` with LOD covers the union of the bounds of all levels, not just the main geometry. Bounds stay conservative under morphing and skinning.
- **Supported transforms** are TRS, including negative, nonuniform and zero scales. Shear is out of contract.
- **Instance matrices** are stored as three affine rows (12 floats per instance instead of 16). `setMatrixAt` ignores the fourth row of its matrix and `getMatrixAt` always returns `0 0 0 1` as fourth row: a projective matrix, which 0.3.x passed whole to the shader, is now stored and drawn as its affine part.
- **Raycasting** returns world-space points and distances and the instance ids.
- **Colors and opacity** share one RGBA buffer. The alpha is applied whenever the buffer exists. New and reused ids start white with opacity 1. `getColorAt` without a color buffer returns white.
- **Per-instance uniforms** are declared with `initUniformsPerInstance(schema)` and accessed through locations, not names: `initUniformsPerInstance` returns one location per uniform (`const { metalness } = mesh.initUniformsPerInstance(...)`), typed by the schema; pass them to `setUniformAt(id, location, value)`/`getUniformAt(id, location, target?)` or `entity.setUniform(location, value)`/`getUniform(location, target?)`. A name passed from JavaScript is not detected: a number write or a read without target throws a `TypeError`, a vector or matrix write is lost. In node materials use `instancedUniform(name, type)`.
- **`createInstancedMesh2From`** keeps its name but shares the source geometry. Custom `InstancedBufferAttribute`s on the source throw.
- **Draw indirection.** Culling, sorting and LOD reorder ids; instance data is never moved.
- **`clone()` and `copy()`** copy every instance and its data, free IDs, the draw selection and the LOD levels, which 0.3.x did not (it copied the data textures only). They no longer copy the BVH (call `computeBVH()`), entity `userData` or properties added to entities, and reject LOD levels and, for `copy`, a target created with other construction options.
- **`dispose()`** also frees the draw indices and the resources of LOD levels, and on a LOD level only that level's own. A disposed mesh can be drawn again: its resources are recreated. Geometries and materials of LOD levels are no longer disposed when levels are removed.

## Not available yet

These 0.3.x features have no 1.0 equivalent so far:

- `toJSON` with instance data and the loader round trip (specification pending).
- Hand-written `ShaderMaterial` instancing chunks and the exported `instancedMesh2` node for custom `NodeMaterial`s.
