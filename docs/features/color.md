# Color and opacity

Status: implemented on the three configurations. Covers the FEATURES row "Color and opacity".

Legacy sources: `src/core/InstancedMesh2.ts` (`setColorAt`, `getColorAt`, `setOpacityAt`, `getOpacityAt`, `colorsTexture`, `_useOpacity`, `USE_COLOR_ALPHA` in `_onBeforeCompile`), `src/shaders/chunks/instanced_color_*.glsl`, `InstancedEntity.opacity`; tests `tests/browser/textures.test.ts` (opacity with and without colors), `growth.test.ts`, `closed-issues.test.ts` (issue 159: 3- and 4-channel vertex colors with opacity), `instances.test.ts` (entity opacity).

Files: `src/features/Accessor.ts` (accessors, `createColorBuffer`), `src/features/Instances.ts` (`initializeInstance`), `src/features/Capacity.ts` (growth fill), `src/features/LOD.ts` (`shareLODColorBuffer`), `src/core/InstancedEntity.ts` (`color`, `opacity`), `src/nodes/InstanceTransform.ts` (vertex read), `src/install/node/SetupDiffuseColor.ts` (node fragment), `src/renderers/webgl/InstancingShader.ts` (GLSL injection), `src/renderers/adapters/mesh/WebGLInstancedMesh2Adapter.ts` (classic scope inputs).

## Storage

One `InstanceBuffer` per owner with `itemSize = 4` (RGBA), created by the first `setColorAt` or `setOpacityAt` and shared with LOD levels. Untouched IDs hold `(1, 1, 1, 1)`: creation, growth and ID reuse write white with opacity 1. Color writes change RGB only; opacity writes change A only.

The buffer stays RGBA whether or not opacity is used:

- Textures (classic WebGL, fallback) store RGBA float texels; an RGB item would straddle texels or need an RGB float format, which WebGPU does not have.
- WGSL `array<vec3<f32>>` has a 16-byte stride, so a storage buffer saves nothing unless read as scalars.
- The saving would be 4 bytes per ID (4 MB per million IDs, against 64 MB of matrices) and 25% of color row uploads, at the cost of a second layout in both data adapters and a relayout with shader invalidation on the first opacity write.

## Public API

```ts
interface InstancedMesh2 {
  setColorAt(id: number, color: ColorRepresentation): void;
  getColorAt(id: number, color: Color): Color;
  setOpacityAt(id: number, opacity: number): void;
  getOpacityAt(id: number): number;
}

interface InstancedEntity {
  color: Color; // accessor
  opacity: number; // accessor
}
```

- `setOpacityAt` creates the color buffer when missing (white, opacity 1, shader invalidation as `setColorAt`), writes A and marks the ID dirty. The value is stored as given, without clamping or validation, as `Material.opacity`.
- `getOpacityAt` returns the stored A, or `1` without color buffer.
- `getColorAt` without color buffer writes white into the target, as `InstancedMesh.getColorAt`.
- On a LOD level both methods act on the owner's buffer.
- Entity `opacity` delegates to the mesh, like `color`.

Differences from legacy:

1. **Opacity is applied whenever the color buffer exists**, as legacy (`USE_COLOR_ALPHA` with `colorsTexture`) and three.js `BatchedMesh` (RGBA color texture, `vec4` color varying, `USE_COLOR_ALPHA` defined with batching colors); there is no separate opacity variant, so the first `setOpacityAt` after colors recompiles nothing. Legacy recompiled through `_useOpacity` in the program key without changing the shader.
2. **Reused IDs start white with opacity 1.** Legacy kept the previous owner's color and opacity.
3. **Applied before alpha test and alpha hash on every backend**, and replaced by 1 for opaque materials, as `material.opacity`.
4. **`getColorAt` without color buffer returns white**, as `InstancedMesh.getColorAt`; legacy threw on the missing texture.

## Contracts

- Opacity multiplies `diffuseColor.a` where `material.opacity` does: after the material opacity and vertex colors (3- or 4-channel), before `alphaMap`/alpha test/alpha hash, and opaque materials output alpha 1. It does not make a material transparent: blending and the sorting direction follow `material.transparent` of the effective material ([sorting](sorting.md)); set `transparent = true` (and usually `sortObjects = true`) to blend.
- Materials without the color stage ignore color and opacity: classic materials without `color_fragment` (depth, distance, normal), `MeshNormalNodeMaterial`, raw shader materials. Shadow maps ignore both on every backend, as they ignore `material.opacity`.
- Override and group materials receive color and opacity like the mesh material (existing color behavior).
- Opacity never affects selection, culling, raycasting or bounds: an instance with opacity 0 is still drawn and hit. Hide it with `setVisibilityAt`.
- Dirty tracking: one `markDirty(id)` per write; unchanged frames upload nothing. Color and opacity of the same row share one upload.

## Backend impact

- **Classic WebGL**: an interpolated `vec4` varying, equal on every vertex of the instance, carries color and opacity; after `color_fragment` the fragment shader multiplies `diffuseColor` (RGBA). Opacity adds no shader variant.
- **WebGPU and fallback**: the `setupDiffuseColor` patch reads the color as `vec4` into one vertex varying (`instancedColor`, by the stable-ID varying `ezim2Id`), so builds without the diffuse color (depth, `MeshNormalNodeMaterial`) never read it, as classic materials without `color_fragment`. It applies alpha before alpha test by passing the instance alpha through `opacityNode` for the duration of the original call (`float(opacityNode ?? materialOpacity) · alpha`, restored in `finally`, as `setupPosition` restores `positionNode`), then multiplies RGB. `opacityNode` is read only in `setupDiffuseColor` (0.187.0), and the material cache key is computed before the build, so the temporary value never reaches it.

## Tests

CPU (`tests/unit/opacity.test.ts`, `tests/unit/color-accessor.test.ts`):

- `getOpacityAt` is `1` without buffer, at sparse/boundary IDs after `setColorAt`, and after growth for new IDs.
- `getColorAt` without buffer writes white into the target and returns it, without logging.
- `setOpacityAt` without buffer creates it (RGB white, invalidates the shader once, shared with LOD levels); with a buffer it writes A only and marks only that ID's range.
- `setColorAt` after `setOpacityAt` keeps A; `setOpacityAt` keeps RGB.
- Values 0, 1, negative and > 1 are stored unchanged.
- Growth preserves A of live IDs and initializes new IDs to 1; shrink drops tail IDs.
- Removed and reused IDs start at opacity 1 and white; survivors keep theirs.
- On a LOD level, setter and getter act on the owner's buffer.
- Entity `opacity` reads and writes through the mesh, with and without `createEntityArray`.

GPU (`tests/browser/color-probe.ts` through `color-suite.ts`, run by `color.test.ts` on WebGL and fallback and `color-webgpu.test.ts` on native WebGPU; pixels against an equivalent scene of ordinary meshes with `material.opacity`):

- Transparent material: opacity alone, with instance color, and with material opacity (product), over a known background.
- Opaque material: output alpha 1 (alpha canvas readback) whatever the instance opacity.
- `alphaTest`: instances with opacity below the threshold are discarded, above are drawn.
- Vertex colors with 3 and 4 channels combined with instance color and opacity (legacy issue 159).
- Update after the first frame: changing opacity re-uploads only that row and does not recompile (program count / render object count unchanged).
- Growth and ID reuse after opacity writes: new and reused IDs draw opaque white.
- LOD levels, material groups and `scene.overrideMaterial` show the instance opacity; shadow maps ignore it (shadow identical at opacity 0.25 and 1).
- Sorted transparent instances with different opacities composite as the ordinary-mesh reference.

## Benchmark plan

None. `setOpacityAt` is a single store and `markDirty`, like `setColorAt`, and no selection, sorting or upload path changes. The shader change (`vec4` instead of `vec3` varying, one extra multiply) is below the noise of the existing harnesses; no speedup or cost is claimed.
