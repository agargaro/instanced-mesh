# Baked morph animation (VAT)

Status: implemented on the three configurations. New feature with no legacy counterpart, on top of [morph targets](morph.md) and the playback model of [baked animation](baked-animation.md); serialization follows the contracts below once it exists. Crossfade levels, nested fades included, are shared with skeletal bakes: see [baked animation](baked-animation.md#crossfade-levels).

Files: `src/core/MorphAnimationBake.ts` (bake, weight frames, vertex frames per geometry), `src/core/VertexFrames.ts` (vertex animation texture and frame bounds of one geometry), `src/core/AnimationClips.ts` (clip table and sampling shared with `SkeletalAnimationBake`), `src/core/BakeTexture.ts` (frame texture layout shared with `SkeletalAnimationBake`), `src/core/MorphBounds.ts`, `src/features/MorphAnimation.ts` (shown weights, culling bounds, level frames), `src/features/BakedAnimation.ts` (setup for both bakes), `src/features/Morph.ts` (`setMorphAt` stops playback, `getMorphAt` returns the shown weights), `src/features/Skinning.ts` (skeletal-only playback paths), `src/features/LOD.ts`, `FrustumCulling.ts`, `ComputeBounding.ts` and `Raycasting.ts` (bounds and proxy weights), `src/nodes/InstanceVertexFrames.ts` and `AnimationPlayback.ts` (TSL, playback shared with skinning), `src/install/node/SetupPosition.ts`, `src/renderers/webgl/MorphBakeShader.ts`, `PlaybackShader.ts`, `InstancingShader.ts` and `DrawScope.ts` (classic variant), `src/renderers/adapters/mesh/WebGLInstancedMesh2Adapter.ts` (classic inputs), `src/utils/morphAttributes.ts`, `src/index.ts`; examples `examples/morph/` and `examples/flag-field/` (a cloth simulated at load as absolute targets played by one-hot frames, vertex frames per LOD level, simulated transitions with crossfades, raycast).

## Model

Without a bake, morph animation runs on the CPU: an `AnimationMixer` is evaluated and `setMorphAt` called for every instance and frame, uploading every weight row each frame, and every vertex loops over all targets of the geometry.

- A **bake** samples morph clips of one mesh once: per frame, the `morphTargetInfluences` the mixer produces (`targetCount` weights). Weight frames are geometry independent, as bone poses are: every geometry with the same targets (LOD levels, shadow levels, other meshes) plays them.
- From the weight frames, the bake builds per drawn geometry a **vertex animation texture**: per frame and vertex, the weighted target sums the morph shader computes (position, normal, color). A vertex reads two frames (one with nearest frames, or when the frame weight is 0: at exact frames and on a clip held at its start or end) instead of fetching every target: fetches independent of the target count, memory proportional to vertices × frames.
- Instances store the **playback records** of baked skeletal animation (clip, speed, phase, loop style, optional crossfade), with the same API and clock. A playing instance costs no CPU and no upload per frame.

Baked and captured instances coexist: an instance without playback shows its `setMorphAt` weights, or the base geometry without them.

## Public API

```ts
interface MorphAnimationBakeOptions {
  /** 'half' stores the vertex frames as RGBA16F: half the memory and fetch bandwidth, sums rounded to half floats. @default 'full' */
  precision?: 'full' | 'half';
}

/** Weight frames and clip table of a bake, to store a bake built offline and restore it without the mixer. */
interface MorphAnimationBakeData {
  /** Target names of the mesh in index order (`morphTargetDictionary`, '' for an index without a name): their count is the target count. */
  targetNames: string[];
  /** `targetCount` weights per frame, every clip in order. */
  frames: Float32Array;
  clips: MorphAnimationBakeClipData[];
}

interface MorphAnimationBakeClipData { name: string; frameCount: number; duration: number }

/** Morph clips of one mesh sampled at fixed rates, played on the GPU from vertex animation textures built per drawn geometry. */
class MorphAnimationBake {
  /** Restores a bake from `toData`; the weights are copied. */
  static fromData(mesh: Mesh, data: MorphAnimationBakeData, options?: MorphAnimationBakeOptions): MorphAnimationBake;
  constructor(mesh: Mesh, options?: MorphAnimationBakeOptions);          // RangeError without influences or for another precision
  readonly isMorphAnimationBake: true;
  readonly isSkeletalAnimationBake: false;                                // narrows AnimationBake
  /** Mesh whose `morphTargetInfluences` the clips animate. */
  readonly mesh: Mesh;
  /** Weights per frame: `mesh.morphTargetInfluences.length` at creation. */
  readonly targetCount: number;
  readonly precision: 'full' | 'half';
  readonly clipCount: number;
  readonly frameCount: number;                                            // frames of every clip
  /** Samples `clip` with a temporary AnimationMixer on `root`, its state restored afterwards. Returns the clip index. */
  addClip(clip: AnimationClip, framesPerSecond?: number, root?: Object3D): number;         // @default 30, mesh
  /** Adds `frameCount` frames of `targetCount` weights computed elsewhere, uniformly spaced over `duration` seconds. */
  addFrames(frames: ArrayLike<number>, frameCount: number, duration: number, name?: string): number; // @default ''
  getClipDuration(clip: number): number;
  getClipFrameCount(clip: number): number;
  getClipName(clip: number): string;
  /** Index of the first clip named `name`, or -1. */
  getClipIndex(name: string): number;
  /** Weights of a clip, `targetCount` per frame, as `addFrames` takes them; a new array without `target`. */
  getClipFrames(clip: number, target?: Float32Array, offset?: number): Float32Array;      // @default new array, 0
  /** Bytes of the vertex frames of `geometry`: whole 2048-texel rows, 16 bytes per texel, 8 with precision 'half'. */
  getVertexFramesByteLength(geometry: BufferGeometry): number;
  /** Copies of the weights and the clip table. */
  toData(): MorphAnimationBakeData;
  /** Releases the vertex frames of every geometry (textures and CPU sums) and stops tracking the geometries; a later draw builds them again. */
  dispose(): void;
}

class SkeletalAnimationBake {
  readonly isSkeletalAnimationBake: true;                                 // new
  readonly isMorphAnimationBake: false;                                   // new
}

type AnimationBake = SkeletalAnimationBake | MorphAnimationBake;          // new public type

interface InstancedMesh2 {
  readonly animationBake: AnimationBake | null;                          // was SkeletalAnimationBake | null
  /** Accepts a morph bake; `highPrecision` applies to skeletal bakes only. */
  setAnimationBake(bake: AnimationBake | null, crossFade?: 0 | 1 | 2, highPrecision?: boolean): void;
}
```

Usage:

```ts
const bake = new MorphAnimationBake(horse);
const gallop = bake.addClip(glb.animations[0]);
horses.setAnimationBake(bake);
for (let i = 0; i < count; i++) horses.playAnimationAt(i, gallop, random.range(0, 3));
// per frame
horses.animationTime += delta;
```

- Every playback member of [baked animation](baked-animation.md#public-api) applies unchanged to a morph bake: `animationTime`, `animationCrossFade`, `animationsBuffer`, `interpolateFrames`, `playAnimationAt`, `setAnimationSpeedAt`, `stopAnimationAt`, `getAnimationClipAt`, `getAnimationTimeAt`, `getAnimationTimeLeftAt`, `isAnimationFinishedAt`, `blendAnimationAt`, `setAnimationBlendWeightAt`, the `InstancedEntity` forwards and the LOD option `interpolateFrames`.
- `addClip` takes `(clip, framesPerSecond, root)` as `SkeletalAnimationBake.addClip`; `root` defaults to the mesh, since glTF and FBX tracks name the mesh itself (`Horse.morphTargetInfluences`).
- Both bake classes declare both flags, so `AnimationBake` is a discriminated union: `if (bake.isMorphAnimationBake) bake.targetCount` narrows without casts or `in`.
- `getMorphAt(id, object)` returns the weights the instance shows: interpolated and faded baked weights while it plays, its captured weights otherwise. With a morph bake it works before any `setMorphAt`; the temporary mesh has the larger of the stored weight count and `targetCount`.
- `setMorphAt` stores captured weights and stops the playback of the instance, as `setBonesAt` does with a skeletal bake. With a skeletal bake it does not touch playback, and `setBonesAt`, `setBoneMatricesAt` and `copyBonesAt` do not touch the playback of a morph bake.

Errors: `Error` for `setAnimationBake` on a LOD level, with a morph bake when the owner geometry has no position targets, for `addClip` when no track of the clip resolves under `root` to `mesh.morphTargetInfluences`, for `fromData` when `targetNames` differs from the mesh (count or order), and every playback error of [baked animation](baked-animation.md#public-api); `RangeError` for a mesh without influences, a precision other than `'full'`/`'half'`, a sample rate that is not finite and positive, a clip duration that is negative or not finite, `addFrames` with a non-integer frame count or fewer than 2 frames, a negative or non-finite duration, fewer than `targetCount · frameCount` values or a non-finite value among them, `fromData` with a weight array whose length is not `targetCount` times the sum of the clip frame counts, invalid `getClipFrames` targets and offsets as in the skeletal bake, vertex frames beyond the texture limit ([vertex frames](#vertex-frames)) and, with precision `'half'`, a vertex frame sum beyond ±65504 (thrown by `addClip`, `addFrames`, `setAnimationBake`, `addLOD` and `addShadowLOD`, never by a draw of unchanged geometries). Failed calls leave state intact.

### Changes to existing API

1. **`animationBake` widens to `AnimationBake | null`.** TypeScript code reading `animationBake.skeleton` narrows first (`bake.isSkeletalAnimationBake`); `SkeletalAnimationBake` gains `isSkeletalAnimationBake: true` and `isMorphAnimationBake: false`.
2. **`setAnimationBake` accepts morph bakes** and requires a skeleton only for skeletal bakes; `setAnimationBake(null)` no longer requires one. Replacing a bake of one kind with the other resets every record, as another bake does.
3. **`initSkeleton` removes only a skeletal bake**: a morph bake and its records stay.
4. **`getMorphAt` no longer throws before `setMorphAt` when a morph bake is set.**
5. **Mesh-level `morphTargetInfluences` are ignored once a morph bake is set**, as once per-instance weights exist ([morph](morph.md#model)).

## Contracts

### Bake

- Sampling as the skeletal bake: `frameCount = max(2, round(duration · fps) + 1)` frames uniformly spaced over `[0, duration]`, ends included, played once and clamped; the mixer restores what it animated and the influences array is restored explicitly. Clips without a track that resolves to the influences of the mesh are rejected; other tracks of a mixed clip are sampled by the mixer and restored, never stored.
- Weights are stored as float32 in index order, any sign and magnitude, also with precision `'half'`. Morphing is linear in the weights, so interpolating weights between frames equals interpolating the morphed vertices. Mixer parity: equal at sampled frames; between them the bake interpolates the sampled weights, which equals the mixer when the rate samples every keyframe time.
- Clip table, names, `getClipFrames`, `toData`/`fromData` and the record encoding (`4 · firstFrame + loop`) follow the skeletal bake. Both bakes keep their clip table in one internal class (`AnimationClipTable`), so playback calls one shape of table whichever bake a page uses.
- Ownership: the bake owns its weight frames and every vertex frame texture; meshes reference the bake and never dispose it. The source mesh, its geometry and the clips stay user-owned and are never modified.

### Vertex frames

- Built per (bake, geometry) from the weight frames and the geometry's targets, with the morph rules: targets beyond `targetCount` get weight 0, weights beyond the geometry's targets are ignored. Per frame and vertex, `stride` texels: position sum `Σ wᵢ pᵢ` with the frame's weight sum `σ = Σ wᵢ` over those targets in `w` (absolute targets need it for the base influence `1 - σ`), normal sum when the geometry has normal targets, color sum when it has color targets (RGB targets count alpha 1, as the classic morph texture; node renderers read only their RGB). The shaders apply them as the morph loop does: `p · base + S`.
- Layout: one `RGBA32F` `DataTexture` (`RGBA16F` with `'half'`) per geometry, 2048 texels wide, frame-major: texel `(frame · vertexCount + vertex) · stride + slot`, row `texel >> 11`, column `texel & 2047`. Each frame of a geometry is contiguous, so the vertices of an instance read two contiguous blocks. Limit 2048 × 2048 texels per geometry, renderer independent as the skeletal bake (WebGL2 minimum `MAX_TEXTURE_SIZE`): 4,000 vertices with normals (8,000 texels per frame, 128 KB in float) fit 524 frames, 17 s at 30 fps.
- Memory, against about 94 KB per clip second for a 65-bone skeletal bake: `16 · stride · vertexCount` bytes per frame (8 with `'half'`), about 3.8 MB per clip second at 30 fps for the geometry above. The CPU keeps the same bytes and no more: the texture data in exactly the whole rows of the built frames (float32 values, or only the half float bits with `'half'`), kept for re-uploads after a lost WebGL context or by a second renderer; bounds are computed while building, so no other copy of the sums is needed. Adding frames reallocates the rows exactly, copying the built frames, and the texture is uploaded whole anyway. Weight frames cost `4 · targetCount` bytes per frame on the CPU and are not uploaded.
- When built: on the CPU at `setAnimationBake` for the owner and existing level geometries, at `addLOD`/`addShadowLOD` for new level geometries with position targets, and extended by `addClip` and `addFrames` for every tracked geometry whose targets did not change: the new frames of all geometries are computed before any is added, so a limit or a half float overflow throws in the call and changes nothing. The texture is created at the next draw (one whole upload, as the skeletal bake). Clips are meant to be added before the bake is drawn: each later `addClip` or `addFrames` reallocates the vertex frames of every tracked geometry and the next draw uploads all of them again; it is supported, not optimized. `addClip` and `addFrames` first build the frames of the owner geometry of every mesh playing the bake that has none (a geometry disposed while in use), then check the texture limit against every tracked geometry. Rebuilt with every frame at the next read when the geometry's target lists, vertex count or relative flag change, as the morph target texture ([morph](morph.md#backend-impact)); values changed in place are not detected. The culling bounds follow such a change only at the next `setAnimationBake`. Released with `geometry.dispose()` or `bake.dispose()`, texture and sums, and no longer tracked (the bake stops listening to the geometry); a later read builds them again from the weights.
- Precision `'half'`: sums rounded to the nearest half float (the skeletal bake encoder). Relative targets store deltas, so the error is relative to the delta; absolute targets store positions. The bounds use the rounded sums; raycasting and `getMorphAt` use the float weights, so with `'half'` the drawn surface differs from them by the rounding.

### Playback

- Records, clock, loop styles, speed, fades, held blends, time left and their float32 rules are those of [baked animation](baked-animation.md#playback-record).
- Shown shape: a playing row reads frames `i` and `i + 1` blended with `a` (the nearest frame alone with `interpolateFrames = false`); a stopped row shows the captured weights through the target loop, or the base geometry without a weight buffer; a fade blends the faded-out and current shapes. The shaders sum each row weighted by the fade (`base`, position, normal and color sums) and add the captured weights once, scaled by the weight of the rows that show them, so the target loop runs only for instances that show captured weights. Everything is linear in the weights, so the CPU reconstructs the shown weights with the same formula.

### Bounds

- Non-skinned meshes: the culling box and sphere (frustum culling, BVH, sorting, raycast prefilter, `computeBoundingBox`/`computeBoundingSphere`) are the geometry bounds joined with the bounds of every vertex frame of the owner geometry, computed while building the frames; the frame sphere is centered on the geometry sphere center. They contain interpolated frames, fades and blends (segments between frame positions), and fades to captured weights within the [morph contract](morph.md#bounds). Baked weights outside `[0, 1]` (cubic-spline overshoot) therefore stay conservative. Playback never changes the bounds. They are computed by `setAnimationBake`, by `addClip`/`addFrames` for every mesh playing the bake (held weakly by the bake from `setAnimationBake` to `dispose` of the mesh; a disposed mesh drawn again after frames were added calls `setAnimationBake` first) and by an owner geometry change, which also rebuild a BVH whose leaves no longer match; selection and raycasting only read them.
- Skinned meshes keep the skin box, which includes morph targets for weights in `[0, 1]` (`Σ ≤ 1` for absolute targets): baked weights outside that range are out of contract there.
- LOD and shadow levels share the owner's bounds (a level whose frames exceed them is out of contract, as for skinning).
- Raycasting: the proxy `Mesh` of each non-skinned instance receives the shown weights, so `Mesh.raycast` morphs the shape drawn. `Mesh.raycast` rejects rays outside the geometry bounds before reading triangles, so while a mesh with a morph bake is raycast the geometry holds the culling bounds instead, restored afterwards. Skinned instances test the skin sphere.

### Interactions

- LOD: levels share records, bake and clock; each level geometry plays its own vertex frames of the same weights. `interpolateFrames` per level applies.
- Shadows and shadow LOD: classic depth and distance materials include the morph chunks; node shadow materials go through `setupPosition`.
- Skinning: a morph bake with captured or bind poses morphs then skins. A mesh holds one bake, so a morph bake and a skeletal bake cannot play on the same mesh.
- Velocity (node renderers): the previous position is morphed with the current shape, as for morph weights and baked poses.
- `onFrustumEnter`: playback changes reach the same draw. Reentrancy: `addClip` drives a mixer and must not run during a render.
- Lifecycle: new, reused and grown IDs start stopped. Sorting and selection are unaffected.
- Copy and serialization (pending feature): the bake is referenced, records copied like skeletal records; `toData` stores the weights, vertex frames are rebuilt after loading.

## Backend impact

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Vertex frames | `DataTexture` RGBA32F (RGBA16F with `'half'`), `texelFetch` | Same texture, `textureLoad` | Same texture |
| Records | `TextureInstanceData` | `StorageInstanceData`, the binding of skeletal records | `TextureInstanceData` |
| Clock and frame size | Texel 0 of a per-mesh constants texture (clock, texels per frame), uploaded when they change | `reference('animationTime')` and a per-object uniform for the texels per frame | Same as WebGPU |
| Shader | Variant gains the morph bake flags (crossfade, normal and color sums, nearest frame); `morphinstance_vertex` sums the rows, the stock morph chunks apply the captured weights (only with weight storage, only for instances showing some) and the sums are added after them | `instancedVertexFrames` in the patched `setupPosition` | Same TSL graph |

- Classic WebGL: three.js still builds and binds its own morph target texture for the geometry. Morph-baked draws define `USE_INSTANCING_MORPH`, declare `morphTargetInfluences` and `morphTargetBaseInfluence` as globals, and replace `morphinstance_vertex` with the playback rows of the drawn instance (`ezim2MorphRow`, one function per row, the faded-out row only while the fade weight is below 1); rows not playing add their weight to the captured weight, and the captured weights scaled by it fill the globals the stock `morphtarget_vertex`, `morphnormal_vertex` and `morphcolor_vertex` loops read. `morphcolor_vertex` is moved after `morphinstance_vertex` when a shader includes it first (`MeshPhongMaterial`), as for [morph weights](morph.md#backend-impact). Those chunks run only in a branch for instances with a positive captured weight, built only when the weight storage exists; elsewhere only the base influence applies, so instances that only play run no per-target loop. The frame sums follow each of those chunks. The vertex frames, records and constants textures are bound per draw like the other data textures. Materials without the chunks draw unmorphed, as three.js. Variant keys add `Baked`, `Fade` (`Fade2` with nested fades), `N`, `C` and `Nearest` to the morph segment.
- Node renderers: a morph bake makes a draw with position targets morphed in `setupPosition` even without weights; `instancedVertexFrames` resolves the rows with the playback code shared with skinning (`AnimationPlayback.ts`), reads the frame sums and runs the target loop only inside a branch for captured weights, built only when the weight buffer exists. The color sum and base feed the existing color path ([color targets](morph.md#color-targets)). The frame texture node is shared per (bake, geometry) and reads the texture before each render, so added frames, changed targets and a disposed bake reach the draw.
- WebGPU bindings: no new storage buffer, since a mesh has one bake and morph records use the binding of skeletal records (8 with every feature on, the default limit); one more sampled texture in the vertex stage.
- `setAnimationBake` (another bake, another `crossFade`, removal) invalidates the shaders of the owner and its levels, as for skeletal bakes; so do the first `setMorphAt` (the captured branch appears) and an `interpolateFrames` change.

## Test plan

CPU (`tests/unit/morph-animation-bake.test.ts`, `tests/unit/morph-animation.test.ts`), references `AnimationMixer` + `Mesh.morphTargetInfluences`, `Mesh.getVertexPosition`, `Mesh.raycast` (testing every triangle), `Box3`, and a float64 reimplementation of the playback semantics:

- Bake: weights equal the mixer at uniformly spaced times for array and named-index tracks, influences restored; zero-duration clip; `root` default and explicit, mixed clips; clips for other nodes rejected; `addFrames`, names, `getClipFrames` round trip, `toData`/`fromData` bit-exact; every error, state intact; both flags of both bakes.
- Vertex frames: sums equal float64 morphing for relative and absolute targets, with normal and color targets; absolute positions equal `Mesh.getVertexPosition`; geometry targets more and fewer than `targetCount`; frames across texture rows; `getVertexFramesByteLength`; half-float rounding to nearest; texture replaced and the previous disposed when frames are added, for both precisions; CPU data exactly the texture rows (half float bits only with `'half'`); rebuilt after a target list or vertex count change, also when frames were added in between; released with the geometry and the bake, which stops listening to the geometry; limits for the mesh, later frames (against tracked geometries and the owner geometries of the meshes playing the bake) and LOD levels, state intact; a half float overflow of added frames on one of several geometries throws in `addFrames`/`addClip` with frames, textures and bounds unchanged.
- Setup: no skeleton needed; geometry without position targets and LOD levels rejected; switching skeletal and morph bakes resets records and invalidates the shaders of the owner and its levels; shared bakes never disposed.
- Playback: shown weights equal the reference for every loop style, speed and clock, also with nearest frames; stopped instances show captured weights or zero; `setMorphAt` stops playback; `getMorphAt` before `setMorphAt` and its sizes; a skeletal bake keeps playing when weights are written; crossfades between clips and to and from captured weights; held blends; entities.
- Lifecycle and uploads: new, removed, reused and grown IDs stopped; one changed record per call; the clock marks nothing; LOD levels share records, bake and clock.
- Bounds: the culling box contains the geometry box and every frame of an overshooting clip (relative and absolute), `computeBoundingBox` contains instance frames; frames added later; LOD shares the owner box; linear and BVH culling of an instance seen only through its frames.
- Raycasting: parity with `Mesh.raycast` posed with the reference weights (playing, interpolated, fading, captured, hidden and removed IDs, transformed parent), linear and BVH, hits outside the geometry bounds; mesh-level influences ignored.

GPU (`tests/browser/morph-animation*.ts`, WebGLRenderer, WebGPU and fallback separately; shader errors fail), reference a `Mesh` with the mixer's influences; geometry, weights and clock values are dyadic, so frame sums and weights are exact in float32 and half float and the comparison has no tolerance:

- Exact frames and halfway (repeat wrap), absolute targets, nearest frames, half precision, transformed parent.
- Baked, captured and zero-weight instances in one draw; stopped instances without weight storage; crossfades between clips and to captured weights; held blends and a weight change.
- Advancing `animationTime` moves shapes without record uploads; growth across record texture rows and storage chunks; plays written in `onFrustumEnter`.
- LOD levels with their own geometry and target count; three meshes sharing a bake (two with one geometry); a clip added after the first draw; a disposed bake drawn again; targets replaced after the first frame; an instance outside the view drawn through its frames.
- Lit normals (tolerance 2/255) and RGBA color targets, relative and absolute (tolerance 1/255); shadows (directional, spot, point) and shadow LOD levels.
- Every mesh material that morphs (Basic, Lambert, Phong, Standard, Physical, Toon, Matcap, Normal; Depth on WebGLRenderer only, since node renderers of three.js 0.187.0 map no node material to `MeshDepthMaterial`) with position, normal and color targets, rotated instances and a directional light, with captured weights only and with a bake (tolerance 2/255); `MeshPhongMaterial`, whose classic shader includes `morphcolor_vertex` before `morphinstance_vertex`, also with the color probes.
- Morph bake on a skinned mesh with captured poses against a `SkinnedMesh`.
- A captured-weight mesh and an ordinary morphed `Mesh` sharing the material, in both orders, with `ShaderChunk` and the material defines unchanged.
- Node renderers: velocity MRT (a moving instance has its motion, a playing clip none); every per-instance input at once without binding or console errors on native WebGPU.

## Benchmark plan

- GPU: `benchmarks/vertex-shading.ts`, cases `morph-baked`, `morph-baked-fade` and `morph-baked-half` on the spheres and targets of the `morph` case (captured weights), render-pass timestamps on the three backends.
- CPU: `benchmarks/index.ts`, `BENCH_SUITE=morph BENCH_BAKED=1`: one mixer with per-instance time and `setMorphAt` against a frame of a playing crowd, `playAnimationAt`, `getMorphAt` of playing instances, `addClip` and the vertex frames of a geometry.
- Before/after of the shared paths against the base: `BENCH_SUITE=skinning BENCH_BAKED=1` (skeletal playback through the shared clip table, captured poses, linear selection, skinned raycast) and `BENCH_SUITE=morph` (`setMorphAt`, `getMorphAt`) on the CPU; `vertex-shading.ts` cases `morph`, `morph-colors`, `skin-baked` and `skin-crossfade` on the GPU, with the base images as reference.
- Not measured: memory bandwidth on WebGL, mobile GPUs.

## Decisions

Agreed in the analysis: vertex frames per geometry (VAT) built from geometry-independent weight frames; one playback channel shared with skeletal bakes; stopped instances without captured weights show the base geometry; a renderer-independent limit of 2048 × 2048 texels per geometry; the names `MorphAnimationBake` and `getVertexFramesByteLength` (public).

## Future work

- Weight frames evaluated in the shader (no per-geometry memory, the per-vertex cost of the target loop) as a per-mesh draw setting.
- A second playback channel, or skeletal bakes that also sample the morph tracks of their clips, to play body and face clips on one mesh.
- Imported VAT (positions per frame from DCC tools, without morph targets); today such data can be loaded as absolute targets played by one-hot frames (`addFrames`).
