# Morph targets

Status: implemented on the three configurations, color targets included ([color targets](#color-targets)); conversion is in [conversion](conversion.md); serialization follows the contracts below once it exists. Covers the FEATURES row "Morph targets" and the morph part of "Conversion".

Legacy sources: `src/core/feature/Morph.ts` (`setMorphAt`, `getMorphAt`), `morphTexture` in `src/core/InstancedMesh2.ts` (field, `morphinstance_vertex` replacement in `_onBeforeCompile`), `src/shaders/ShaderChunkUtils.ts` (`getMorphInstanceVertexChunk`), `morphTexture` resize in `Capacity.ts`, level getter in `LOD.ts`, `InstancedEntity.morph`, copy/serialization in `Serialization.ts`; tests `tests/browser/deformation.test.ts`, `growth.test.ts`, `serialization.test.ts`, `tests/regressions.ts`; example `examples/morph.ts`.

Files: `src/features/Morph.ts` (API, storage creation, LOD sharing), `src/core/InstancedMesh2.ts` (field), `src/core/InstancedEntity.ts` (`morph`), `src/features/Capacity.ts` and `src/features/Instances.ts` (growth, reset), `src/features/Raycasting.ts`, `src/features/Skinning.ts` (skin box), `src/renderers/adapters/mesh/` (preparation, classic variant), `src/renderers/webgl/InstancingShader.ts` and `DrawScope.ts` (GLSL), `src/nodes/InstanceMorph.ts`, `src/install/node/SetupPosition.ts` and `src/install/node/SetupDiffuseColor.ts` (TSL), `src/utils/morphAttributes.ts`, `src/index.ts`; example `examples/morph/`.

## Model

The semantics are those of three.js `InstancedMesh.setMorphAt`: each instance stores the `morphTargetInfluences` of a source `Mesh`, and the vertex shader blends the geometry's morph targets (position, normal, color) with the instance weights, before skinning and the instance transform. The base influence is `1` for `morphTargetsRelative` geometries and `1 - Σ weights` otherwise.

Without per-instance weights (no `setMorphAt` yet) and without a morph bake, every instance is drawn with the mesh's own `morphTargetInfluences`, as three.js does for an `InstancedMesh` without `morphTexture`; once the weights exist, the mesh-level influences are ignored and instances without written weights have zero weights. Morph clips played on the GPU from vertex animation textures are [baked morph animation](morph-animation.md): there `setMorphAt` stops the playback of the instance and `getMorphAt` returns the weights it shows.

The geometry rules are those of three.js 0.187.0: morphing needs position targets (normal or color targets alone fail for a `Mesh` on all three configurations), color targets apply to `vertexColors` materials with RGB or RGBA targets on all three configurations, and morph attributes changed after rendering are picked up when their count changes and the render state is rebuilt (`material.needsUpdate` or `geometry.dispose()`).

## Public API

Same signatures as legacy:

```ts
interface InstancedMesh2 {
  setMorphAt(id: number, object: Mesh): void;
  getMorphAt(id: number, object?: Mesh): Mesh; // default: a reused temporary Mesh
}

interface InstancedEntity {
  morph: Mesh; // get: getMorphAt(id) (temporary Mesh); set: setMorphAt(id, value)
}
```

- `setMorphAt` copies `object.morphTargetInfluences` into the instance. As in three.js, the first call fixes the weight count `n` of the mesh (`n = influences.length`); it also creates the storage for the owner and its LOD levels and invalidates their shaders. Like three.js, later calls do not validate the count; unlike three.js they never misalign other instances: the first `min(length, n)` influences are stored and the remaining stored weights are set to `0`.
- `getMorphAt` writes the instance weights into `object.morphTargetInfluences`, as three.js: `min(length, n)` stored weights, `0` beyond `n`, and returns `object`. A target without an influences array receives one of `n` weights (three.js would fail). Without `object`, a module-level `Mesh` is reused: its influences array is resized to `n`, and it is valid until the next call (it must not escape, like temporary entities).
- As in three.js, there are no per-instance weights to read before the first `setMorphAt`: `getMorphAt` throws, unless a morph bake is set ([morph animation](morph-animation.md#public-api)).
- On a LOD level both methods act on the owner's weights (legacy).

Errors: `Error` for `getMorphAt` before the first `setMorphAt` (three.js fails reading a `null` texture); `RangeError` when `object.morphTargetInfluences` is missing or empty on the first `setMorphAt` (no weight count to store), and when the storage of the requested capacity exceeds a backend limit (raised by the first `setMorphAt` or by the growth that would exceed it, leaving state intact). IDs are valid by contract and not checked, as in `setColorAt`.

### Differences from legacy

1. **No public `morphTexture`.** GPU resources are not the instance-data API ([ARCHITECTURE §1](../ARCHITECTURE.md#1-direction)); on classic WebGL the name stays `null` on the prototype so three.js never enables its own `gl_InstanceID`-based instance morphing. Legacy exposed a `DataTexture` (R32F, `n + 1` texels per row, one row per instance).
2. **The base influence is computed in the shader** from the drawn geometry's `morphTargetsRelative`, not stored at write time. Legacy (and three.js) stored it with the flag of the owner's geometry, which is wrong for LOD levels with another flag and stale after the flag changes.
3. **Getter without target works** (legacy `test.fails`: the temporary mesh had no influences array). Before `setMorphAt` the getter throws an explicit error instead of a `TypeError`.
4. **A different influence count never misaligns other instances.** Legacy (and three.js) used the count of each call as the row stride, corrupting every following instance.
5. **New and reused IDs start with zero weights**, also after growth. Legacy kept the previous owner's weights on reused IDs.
6. **Capacity is not limited by the texture height.** Legacy used one texture row per instance, so capacities above `maxTextureSize` failed.
7. **Raycasting deforms the geometry with the instance weights**, with parity with `Mesh.raycast`. Legacy ignored morphing in raycasts.

## Contracts

### Data

- One `InstanceBuffer` per owner (`_morphBuffer`), `itemSize = 4 · ceil(n / 4)`: weights only, padding zero. Created lazily by the first `setMorphAt`, sized to the capacity, resized with the other buffers and shared with LOD levels (like colors); its GPU resource is released like theirs (mesh resource disposal is part of the pending Resources row). It never exists for meshes that do not call `setMorphAt`.
- The source `Mesh` and the geometry are user-owned and never modified (the temporary getter mesh is the library's).
- Weights are used as given (any sign or magnitude), as three.js does.

### Updates

- `setMorphAt` writes the slot, marks its row/chunk dirty and never touches bounds or the BVH. Unchanged instances never upload; per-frame updates upload their ranges only. No allocation.
- Weights may be written inside `onFrustumEnter` (only drawn instances animated): selection runs before buffers are prepared, as for bone poses ([skinning](skinning.md#updates)).
- The first `setMorphAt` creates the storage, a structural change of the shader inputs. Node renderers apply it from the next draw: a first call inside a draw (e.g. in `onFrustumEnter`) does not reach that draw, as for the creation of instance colors. Classic WebGL selects the shader variant per draw.

### Bounds

- Culling, BVH, bounds methods and raycast prefiltering keep using the geometry bounds. `BufferGeometry.computeBoundingBox/Sphere` include every morph target, so the bounds are conservative for weights in `[0, 1]` (absolute targets: with `Σ weights ≤ 1`), exactly as for a three.js `Mesh`/`InstancedMesh`. Other weights need larger geometry bounds set by the application.
- With a skeleton, the skin box includes the morph targets (skinned morphed vertices, same weight range), as announced in [skinning](skinning.md#bounds): absolute targets add each skinned target position, relative targets add the positive and negative parts of each skinned delta.
- Raycasting: the per-instance proxy `Mesh` receives the instance weights in `morphTargetInfluences` (array sized to the drawn geometry's target count), so `getVertexPosition` morphs each vertex. Skinned geometries test the skin sphere, whose bounds include the morph targets ([skinning](skinning.md#bounds)).

### Interactions

- LOD: levels share the owner's weights. Each level draws `min(n, its geometry's target count)` targets; geometry targets beyond `n` get weight `0`. Shadow levels morph too.
- Shadows: classic depth/distance materials include the morph chunks; node shadow materials go through the same `setupPosition`.
- Skinning: morph then skinning, as three.js.
- Baked morph animation: with a morph bake, stopped instances show these weights and playing ones their baked clip ([morph animation](morph-animation.md)).
- Velocity (node renderers): the previous position is morphed with the current weights, so weight changes produce no velocity while instance motion does (same rule as skinning).
- Lifecycle: `addInstances` and reuse zero the weights; growth preserves the prefix and zeroes new slots, including padding; shrink truncates.
- Sorting and selection are unaffected.
- Copy and serialization (pending feature): `clone`/`copy` copy the weights (or share the buffer with `shareResources`), `toJSON` writes `n` and the weights.
- Conversion: `createInstancedMesh2From(mesh)` keeps the geometry's morph attributes and the mesh-level influences; per-instance weights of an `InstancedMesh` (`morphTexture`) are copied with `setMorphAt` semantics (base column dropped).

## Backend impact

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Weight storage | `TextureInstanceData`, `ceil(n / 4)` texels per instance | `StorageInstanceData`, read through `createItemReader` | `TextureInstanceData` |
| Geometry targets | three.js morph texture (`morphTargetsTexture`), set by the renderer | Library-owned `DataArrayTexture` per geometry (three.js `Morph.js` does not export its own): one layer per target, positions in texel 0 and normals in texel 1 of each vertex, rows of 4096 texels; rebuilt when the target count changes, disposed with the geometry | Same as WebGPU |
| Shader | GLSL injected by the draw scope | TSL node in the patched `setupPosition` | Same TSL graph, texture loads |
| Limit | `maxTextureSize` per side | `maxStorageBufferBindingSize` | `maxTextureSize` |

- Classic WebGL: three.js still binds the geometry's morph texture and sets `MORPHTARGETS_COUNT` (morphing is driven by the geometry). With weights, injection inserts `#define USE_INSTANCING_MORPH` before `#include <morphtarget_pars_vertex>` (so the mesh-level weight uniforms are not declared) and replaces `#include <morphinstance_vertex>` with local `morphTargetInfluences[MORPHTARGETS_COUNT]` and `morphTargetBaseInfluence` (under `USE_MORPHTARGETS`) read from the weight texture by draw ID, one texel fetch per four weights; the stock `morphtarget`, `morphnormal` and `morphcolor` chunks then apply them. A shader that includes `morphcolor_vertex` before `morphinstance_vertex` (`MeshPhongMaterial` in three.js 0.187.0) gets it moved right after, since the color targets need those weights (three.js itself fails to compile that case for an `InstancedMesh` with `morphTexture`). The shader variant gains the texels per instance and the `morphTargetsRelative` flag of the drawn geometry (read per draw). The weight texture is a shared uniform bound per draw like matrices and colors. Materials without the chunk draw unmorphed, as three.js.
- Node renderers: when the mesh has weights and the geometry has position targets, the patch hides the geometry's morph attributes from the original `setupPosition` (so three.js `morphReference`, which reads the draw slot and the mesh-level uniforms, is skipped) and applies instance morphing first: `positionLocal`, `normalLocal` (normal targets), and `positionPrevious` when previous data is needed; then skinning, `displacementMap` (cleared during the original call for morphed draws too), the instance transform and `positionNode`. The texel index of the drawn vertex is computed once; a loop reads one `vec4` row of weights per four targets, then the targets left in the last row, so the target count, built into the graph, is never compared in the shader; zero weights are skipped, as three.js. The relative flag is a uniform updated per draw from the drawn geometry. Without weights three.js `morphReference` runs unchanged, colors included. With weights, color targets follow [color targets](#color-targets).
- Creating the weight storage invalidates the shaders of the owner and its levels (node `dispose` dispatch; classic picks the variant per draw).
- Uploads use the existing dirty-range strategy; nothing is uploaded when weights do not change.

## Test plan

CPU (`tests/unit/`), references are `Mesh` (`getVertexPosition`, `raycast`, `morphTargetInfluences`), `SkinnedMesh`, `BufferGeometry.computeBoundingBox`:

- `setMorphAt`/`getMorphAt` round trip per instance, independent IDs, with caller target and without (temporary mesh resized, reused).
- Influence counts different from `n` on set (shorter: tail zeroed; longer: truncated) and get (longer target: zeros beyond `n`; target without influences array), neighbors untouched; padded rows of four weights.
- `hasMorphAttributes`/`getMorphTargetCount` for position, normal and color targets and none.
- Errors: `getMorphAt` before `setMorphAt`, missing/empty influences on the first `setMorphAt`, capacity over the backend limit (state intact).
- `InstancedEntity.morph` get/set with and without the entity array.
- Lifecycle: new IDs zero, removed and reused IDs reset, growth across texture rows and 64-instance chunks preserves weights and zeroes new slots, shrink.
- LOD: setters/getters on a level act on the owner; storage created after levels is shared with them; levels added later receive it.
- Dirty tracking: one write marks only its range and does not touch BVH or bounds; unchanged frames prepare nothing.
- Raycasting parity with `Mesh.raycast` with the same weights (relative and absolute, world-space points, distances, `instanceId`), linear and BVH, transformed parent, hidden and removed IDs; morph plus skinning: skin sphere hits contain every `SkinnedMesh.raycast` hit; geometry targets beyond the stored weights get zero; mesh-level influences before `setMorphAt`.
- Skin box with morph targets contains every skinned morphed vertex for weights in `[0, 1]`, relative and absolute, with a bone rotated about every axis.
- Classic injection: variant keys per texels and relative flag, `ShaderChunk` and `material.defines` unchanged, materials without the chunk unaffected.

GPU (`tests/browser/`, WebGLRenderer, WebGPU and fallback separately; shader errors fail):

- Pixel parity with a `Mesh` with the same influences: relative and absolute targets, transformed parent, nine targets on a geometry above 4096 vertices, targets replaced after the first frame (with a material update), two meshes with different relative flags sharing a material, override material, weights written in `onFrustumEnter`.
- Lit morph normals match a `Mesh` (`MeshLambertMaterial`); color targets match a `Mesh` ([color targets](#tests-of-color-targets)).
- Mesh-level influences apply to every instance before `setMorphAt`; after the first write the other instances have zero weights.
- Rewritten weights reach the next frame; growth across texture rows and storage chunks uploads new weights; high IDs. Partial ranges are covered by the CPU dirty-range test and the shared buffer-upload tests.
- LOD levels with geometries of different target counts and relative flags; shadow (directional, spot, point) of morphed instances and of shadow LOD levels.
- Mixed scene: an ordinary morphed `Mesh` sharing the material keeps correct programs and output.
- Morph combined with skinning matches a `SkinnedMesh` with the same influences.
- Node renderers: `positionNode` and `displacementMap` (geometry with normal targets) after morphing; velocity in a velocity MRT sampled where only the morphed shapes cover: a moving instance has its motion, a weight change none. Nested rendering is exercised by the shadow passes (rendered inside the first receiving draw).
- Native WebGPU: growth beyond the storage binding size leaves state intact.

## Color targets

Files: `src/nodes/InstanceMorph.ts` (color texel, per-instance sum and base, morphed color), `src/install/node/SetupDiffuseColor.ts` (applying it), `src/utils/morphAttributes.ts` (`morphsInstanceColors`).

three.js 0.187.0 morphs vertex colors on every renderer (`morphColor` in `NodeMaterial.setupDiffuseColor`, `morphcolor_vertex` on classic WebGL). Node renderers compute `color · base + Σ wᵢ cᵢ` for RGBA targets and `vec4(color.rgb · base + Σ wᵢ cᵢ.rgb, color.a)` for RGB targets (the item size of the first target decides), with `color = vec4(1)` when the geometry has no `color` attribute. Classic WebGL decides by the `color` attribute instead (`USE_COLOR_ALPHA` for an RGBA attribute), its morph texture gives RGB targets alpha 1, and a missing attribute reads the default vertex attribute `(0, 0, 0, 1)`. The configurations therefore differ when the attribute and the targets have different item sizes, or without the attribute; equal sizes draw the same everywhere. Each configuration follows its own three.js renderer ([PROPOSALS](../PROPOSALS.md)). Color targets apply when the material has `vertexColors` and the geometry also has position targets; color targets alone fail for a `Mesh` on all three configurations, as other targets without positions. Instances follow the same rules with their own weights and base.

- No public API. Color morphing happens before the instance color and opacity, which multiply it.
- Classic WebGL: the stock `morphcolor_vertex` chunk reads the per-instance `morphTargetInfluences` and `morphTargetBaseInfluence` declared by the injection; RGB and RGBA targets need nothing more.
- Node renderers without per-instance weights: three.js `morphReference` and `morphColor` run unchanged with the mesh-level influences.
- Node renderers with per-instance weights (`morphsInstanceColors`: the mesh has weights, the drawn geometry has position and color targets, the material uses vertex colors): the target texture holds a color texel per vertex when the geometry has color targets (positions in texel 0, normals in texel 1 when present, colors in the next texel; RGB targets store alpha 0), rebuilt when the target count or the presence of color targets changes. The instance morph loop sums `wᵢ cᵢ` into a vertex-stage property and stores the base; the morphed color is one vertex-stage varying. During the original `setupDiffuseColor` the patch clears `material.vertexColors` (restored in `finally`, with `opacityNode`), so three.js applies neither the vertex color nor its mesh-level `morphColor`; the morphed alpha multiplies `opacityNode` (before the alpha test, as three.js multiplies the vertex alpha into the diffuse alpha), and the morphed RGB multiplies the diffuse color afterwards. Equal to three.js, since the vertex color only multiplies the diffuse color.
- Builds without color targets, without `vertexColors` (depth and distance materials included) or without per-instance weights generate the same graph as before.
- LOD levels: each level build follows its own geometry and shares the owner's weights.
- Color targets added after rendering need the same `geometry.dispose()` or `material.needsUpdate` as other morph attribute changes.

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Color targets with instance weights | Stock chunk with the injected per-instance weights | Color texel, per-instance sum and base, morphed varying applied by the diffuse-color patch | Same as WebGPU |

### Tests of color targets

- CPU (`tests/unit/morph-colors.test.ts`): `morphsInstanceColors` for every missing condition; the diffuse-color patch runs the original without `vertexColors` and with an opacity node and restores both when it fails; builds without color morphing call the original unchanged.
- GPU (`colorTargetsProbe` and `colorsProbe` in `tests/browser/morph-probe.ts`, WebGLRenderer, fallback and native WebGPU against a `Mesh` with the same influences): RGBA relative, RGB relative and absolute, RGBA absolute, absolute RGBA targets without a `color` attribute, color with normal targets on a lit material, instance colors and opacities with an alpha test (against meshes with that color and opacity in their materials), mesh-level influences before `setMorphAt`, LOD owner and level with and without color targets.
- Benchmarks: none; the change is build-time and draws whose builds do not morph colors generate the same graph.

## Benchmark plan

- `benchmarks/index.ts` with `BENCH_SUITE=morph`: `setMorphAt` for 10k instances with 1, 8 and 52 targets (the three.js `InstancedMesh.setMorphAt` as reference), and `getMorphAt` with a target.
- Before/after of the shared paths the feature touches: `addInstances` (reset hook), draw preparation (one more buffer), construction, linear selection (unchanged, control).
- Not measured: GPU vertex cost, upload bandwidth, memory.

