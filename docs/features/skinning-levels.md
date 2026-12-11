# Skinning cost per level

Status: implemented. Covers [proposal 16](../PROPOSALS.md#16-skinning-cost-per-lod-level): fewer skin influences on coarse levels, nearest-frame playback per level, and fade inputs read only while a fade runs; influences of indexed geometries come from the vertices the index references. Builds on [skinning](skinning.md), [baked animation](baked-animation.md) and [LOD](lod.md).

Files: `src/functions/SkinInfluences.ts` (`reduceSkinInfluences`), `src/utils/skinAttributes.ts` (influence count of a geometry), `src/utils/skinBounds.ts` (bind-space vertex extraction, shared with the reduction), `src/features/Skinning.ts` (clip sampling, shared), `src/features/LOD.ts` (level options), `src/features/BakedAnimation.ts` (`interpolateFrames`), `src/core/InstancedMesh2.ts` (fields), `src/renderers/webgl/InstancingShader.ts` and `DrawScope.ts` (classic variant), `src/renderers/adapters/mesh/WebGLInstancedMesh2Adapter.ts` (influence count per draw), `src/nodes/InstanceSkinning.ts` and `src/nodes/InstanceBakedSkinning.ts` (TSL), `src/index.ts`.

## Model

Without these settings every skinned vertex evaluates four influences. Each baked influence reads two frames of three rows (6 texels), and 6 more while a crossfade runs: 24 texel reads per vertex, 48 while fading, on every level (half as many while a clip played once holds its first or last frame). Coarse levels draw most of the skinned vertices of a crowd and show no finger motion, frame steps or fades. Three independent changes reduce that cost:

1. **Influence count.** The shader evaluates only the slots a geometry uses: `1 + ` the last slot with a nonzero weight in any vertex it draws. A geometry using every slot is unchanged. Simplifiers rewrite the index and keep every vertex (`@three.ez/simplify-geometry`, meshoptimizer `simplify`), so levels can share their vertex attributes and differ only in the index: with an index, only the vertices it references count. `reduceSkinInfluences` rewrites the weights of a level geometry so it uses fewer slots, within a measured error. Per vertex reads: 6 per influence.
2. **Nearest frame.** A mesh or level with `interpolateFrames = false` reads the nearest baked frame instead of blending two: 3 texels per influence, for the current and the faded-out clip.
3. **Lazy fade inputs.** The previous playback row is read and resolved only while the fade weight is below 1. No API.

A coarse level with one influence and the nearest frame reads 3 frame texels per vertex instead of 24–48.

Not included: disabling the crossfade per level. With 2 and 3 in place it would only skip the previous-clip reads of fading instances: in one melee frame of the armies example (19 clip changes per frame at 154 fps, about 2,900 per second, with 0.25 s fades) roughly 7% of 10,000 monsters were fading, so the average saving is about `0.07 · 3N` reads per vertex, against `3N` for the nearest frame.

## Public API

```ts
/** Options of a LOD level. New, no legacy counterpart. */
interface LODLevelOptions {
  /** Sets `interpolateFrames` of the level mesh. @default true */
  interpolateFrames?: boolean;
}

interface InstancedMesh2 {
  /**
   * Baked playback blends the two nearest frames (`true`) or reads the nearest one (`false`). Per drawn mesh: the owner and each
   * level have their own. Changing it rebuilds the shaders of this mesh. @default true
   */
  interpolateFrames: boolean;
  addLOD(geometry: BufferGeometry, material: Material | Material[], metric: number, hysteresis?: number, options?: LODLevelOptions): this;
  addShadowLOD(geometry: BufferGeometry, metric?: number, hysteresis?: number, options?: LODLevelOptions): this;
}

/** Poses sampled from clips, as `computeSkinBoundingBoxFromClips`: a temporary mixer on `root`, bone TRS restored afterwards. */
interface SkinClipPoses {
  skeleton: Skeleton;
  /** @default the lowest common ancestor of the bones, as `computeSkinBoundingBoxFromClips` */
  root?: Object3D;
  clips: readonly AnimationClip[];
  /** Samples at `k / samplesPerSecond` and at each clip end. @default 30 */
  samplesPerSecond?: number;
}

/** Options of `reduceSkinInfluences`. */
interface ReduceSkinInfluencesOptions {
  /** Largest vertex displacement allowed over every measured pose. Required: each level has its own tolerance. */
  error: number;
  /** `error` in bind-space units instead of a fraction of the largest extent of the bind-space bounding box. @default false */
  errorAbsolute?: boolean;
  /** Upper bound of the influences per vertex, 1–4. Reached even when the error is larger. @default 4 */
  maxInfluences?: number;
  /** `bindMatrix` of the meshes that will draw the geometry. @default identity */
  bindMatrix?: Matrix4;
}

interface ReducedSkinInfluences {
  /** New geometry: new `skinIndex` and `skinWeight`; index, groups, draw range, other attributes and morph attributes shared by reference. */
  geometry: BufferGeometry;
  /** Slots used by the new weights of the referenced vertices, 1–4: the influences its draws evaluate. */
  influences: number;
  /** Largest displacement over every referenced vertex and measured pose, in the unit of `error`. */
  error: number;
}

function reduceSkinInfluences(geometry: BufferGeometry, poses: SkeletalAnimationBake | SkinClipPoses, options: ReduceSkinInfluencesOptions): ReducedSkinInfluences;
```

- `addLOD` and `addShadowLOD` take a fifth parameter: an options object, so later level settings do not need more positional parameters. `addLOD` applies its options to the level mesh, including a mesh reused from the shadow list. `addShadowLOD` applies them only to a mesh it creates: a reused main level keeps its settings, as it keeps its material ([LOD](lod.md#differences-from-legacy) item 7).
- `interpolateFrames` is a public property of every mesh, with or without LOD (for example a whole crowd seen from far away), writable on the owner and on levels: it is a draw setting, like the material, not instance data.
- `error` is required: levels get different tolerances, so no default hides that choice.
- Errors: `reduceSkinInfluences` throws `Error` for a geometry without `skinIndex`/`skinWeight` and `RangeError` for a bone index with a nonzero weight outside the skeleton (in any vertex, referenced or not), a missing, non-finite or negative `error`, `maxInfluences` outside 1–4 or not an integer, a bake or a clip list without clips, or a sample rate that is not finite and positive. The input geometry is never modified.

## Contracts

### Referenced vertices

- Without an index every vertex is referenced. With one, the referenced vertices are those the whole index lists: draw range and groups stay ignored, since changing them bumps no version and a count from a sub-range would go stale. Repeated entries count once; index values are valid vertices by contract.
- The influence count and `reduceSkinInfluences` read only referenced vertices. Unreferenced vertices never raise the count or the reduction error.

### Influence count

- Read from the drawn geometry's `skinWeight`, every slot of the referenced vertices. A geometry whose referenced weights are all zero, or whose index is empty, counts 1. The count is cached per mesh with the weight attribute and its `version` (the buffer's version for an interleaved attribute) and with the index (or `null`) and its `version`; it is scanned again only when one of them changes (`setIndex`, `index.needsUpdate`, a new or updated weight attribute), so unchanged draws cost a few comparisons. With an index, the scan is one pass over the index.
- Classic WebGL: the count is a dimension of the skin variant, read before each draw; a new count selects another program.
- Node renderers: the count is built into the graph of the mesh, as on classic WebGL: only the used influences are generated, with no branches. Before each draw, `onBeforeRender` compares the count with the one built into the graphs (`_builtSkinInfluences`); on a difference the mesh graphs are disposed before the render object lookup, so the same draw rebuilds with the new count. A mesh that overrides `onBeforeRender` skips this check.
- Output is identical to the four-slot path: unused slots have weight 0. `Σw` (the fourth row of the summed matrix) still sums the four weights.
- Bounds: the skin box skins the owner geometry only, and every level shares it. A level with reduced influences moves each vertex by at most the error `reduceSkinInfluences` returns, measured over the poses it was given, so it can exceed the owner box by that distance.

### `reduceSkinInfluences`

- Poses: every frame of the bake at the call (its skeleton gives the hierarchy), or the clips sampled once on `root` with a temporary `AnimationMixer`, as `computeSkinBoundingBoxFromClips` samples them, with the bones' `position`, `quaternion` and `scale` restored and the mixer uncached. Bones that a clip does not animate keep their current pose. Sampling clips drives a mixer and must not run during a render.
- Works per vertex, in bind space (`bindMatrix · v`, morph targets ignored). Repeated bones in one vertex are merged into one influence first. For each count `N` from 1 to `maxInfluences`, every vertex with more than `N` influences takes the candidate with the smaller displacement:
  - the `N` heaviest influences, rescaled to the original weight sum;
  - the lightest influence merged into its nearest ancestor among the vertex's other kept bones (skeleton parent chain), repeated until `N` remain; an influence without such an ancestor is dropped. The result is rescaled to the original weight sum.
- Weights are rounded to float32 before measuring, so the reported error is the error of the written weights. Displacement of a vertex: the largest distance over the measured poses between `Σ wᵢ Pᵢ(f) b` and the same sum with the new weights (`b` the bind-space position). The geometry error at `N` is the largest over its referenced vertices; an empty index measures nothing (count 1, error 0).
- The error unit is the largest extent of the bind-space box of the referenced vertices, or bind-space units with `errorAbsolute` or when that box is empty or a single point.
- The result uses the smallest `N` whose error is within `error`, or `maxInfluences`. Weights are written heaviest first in slots `0..N−1` and zero after them. `skinIndex` keeps its array type; `skinWeight` is `Float32Array`.
- Unreferenced vertices are written but not measured: repeated bones merged, then their `N` heaviest influences rescaled to their weight sum. The output uses at most `N` slots in every vertex, so it stays a valid skin for any later index; its error over another index is not reported.
- Poses outside the measured ones are not covered: a mesh that also shows other captured poses measures them through clips. The cost is `referenced vertices × poses × influences` for each count, at preparation time: meant for coarse levels, where vertices are few.
- With `error = 0` only exact reductions are made: influences of zero weight, repeated bones, and bones whose rows are equal in every pose.

### Nearest frame

- Frame `i = min(floor(f + 0.5), last)` after the loop style, with `f` and `last` as in [baked animation](baked-animation.md#playback-record); the faded-out clip uses the same rule. Every shown pose is a baked frame, so the skin box (every baked frame) contains it.
- Classic WebGL: a dimension of the skin variant, only when the mesh plays baked frames. Node renderers: read when the graph of the mesh is built; the setter invalidates that mesh's shaders (`dispose` dispatch).
- CPU reconstruction (`getBoneMatricesAt`, `getBoneMatrixAt`) keeps the interpolated pose, the owner's: pose methods act on the owner. Attachments on a nearest-frame level can differ by up to half a frame.

### Lazy fade inputs

- The fade row is read first. The previous row is read and its frames resolved only when the fade weight is below 1; the blend is unchanged. Classic WebGL resolves the previous frames inside `if (fade < 1.0)`; TSL assigns the previous frame variables, declared before the branch, inside `If(fade.lessThan(1))`.

### Interactions

- LOD: each level mesh has its own count, from its own geometry and index, and its own frame setting: levels sharing vertex attributes with different indices get their own counts. Owner and levels still share records, bake and clock. Raycasting and owner bounds keep the owner geometry.
- Shadow passes: shadow levels use their own settings. A level shared by both lists has one setting.
- Captured poses (`setBonesAt`): the influence count applies to them too. Frame interpolation has no effect on captured poses.
- Serialization: `interpolateFrames` is a mesh setting to serialize with the mesh once serialization exists.

## Backend impact

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Influence count | Variant dimension; only the used slots are summed (`ezim2AddBone`, `ezim2Accumulate`) | Built into the graph; only the used slots are summed; a count change rebuilds before the draw | Same as WebGPU |
| Nearest frame | Variant dimension; `ezim2Accumulate` sums one frame | Built into the graph; setter rebuilds | Same as WebGPU |
| Lazy fade | Previous row read inside `if (fade < 1.0)` | `If(fade.lessThan(1))` around the previous row | Same as WebGPU |

- Classic variant number: the skin flags gain influences (4 values) and interpolation (2), so `skinFlagCount` is 64; variant keys add `I<n>` and `Nearest`. Programs are per configuration, so levels with other settings compile their own.
- Node renderers build one graph per mesh (`RenderCacheKey` adds the mesh id), so per-level settings and counts need no new cache keys; pipelines are shared by the generated code.

## Tests

CPU: `tests/unit/skin-influences.test.ts` (influence count, `reduceSkinInfluences` with bakes and clips against an independent float64 measurement and `SkinnedMesh.applyBoneTransform`, every error case; referenced vertices: counts, cache invalidation by the index, LOD levels sharing attributes, reduction error and unit from referenced vertices, unreferenced weights, empty index), `tests/unit/baked-animation.test.ts` (`interpolateFrames`, invalidation, CPU poses unchanged), `tests/unit/lod.test.ts` (level options), `tests/unit/draw-scope.test.ts` (variant keys), `tests/unit/node-skin-influences.test.ts` (node `onBeforeRender` check: installation and restoration, disposal only on a count change, after a skinned graph is built).

GPU: `tests/browser/skinning-levels-probe.ts` through the baked animation suite on WebGLRenderer, the fallback and native WebGPU, against `SkinnedMesh` references: 1–4 used slots (baked and captured), reduced geometries, nearest frames with every loop style, nearest-frame crossfades, levels with different settings in one frame and swapped, a count change between draws, geometries sharing one vertex set with different indices (drawn and reduced), an index rewritten and replaced between draws, the mesh geometry replaced by geometries using more and fewer slots, and nearest shadow levels.

## Benchmark plan

- `benchmarks/baked-crowd.ts` (WebGPU timestamp GPU time, frame time to GPU completion on all three backends): modes for lazy fade, coarse levels reduced to 1 and 2 influences, and nearest frame on the coarse levels; `crossFade` on and off as context. Views `near` and `far`, with shadows.
- `benchmarks/index.ts`, `BENCH_SUITE=skinning`, `BENCH_BAKED=1`: `reduceSkinInfluences` of a coarse level of the 65-bone rig that keeps every vertex and draws one triangle in 30 (preparation time), the influence count after a weight update, and the cached count of unchanged draws (the per-draw check).
- Not measured: mobile GPUs (no harness), GPU time on classic WebGL and the fallback (no timer queries there).
