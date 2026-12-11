# Baked skeletal animation

Status: implemented on the three configurations. New feature with no legacy counterpart, on top of [skinning](skinning.md); serialization follows the contracts below once it exists.

Files: `src/core/SkeletalAnimationBake.ts` (clip library and frame texture), `src/core/AnimationClips.ts` and `src/core/BakeTexture.ts` (clip table, sampling and texture layout shared with [morph bakes](morph-animation.md)), `src/core/SkeletonData.ts` (pose capture shared with `setBonesAt`), `src/features/BakedAnimation.ts` (playback API and records), `src/features/Skinning.ts` (shown pose reconstruction, lazy pose storage, bake bounds), `src/utils/animationRecords.ts` (record layout and CPU playback math), `src/utils/skinBounds.ts`, `src/utils/skinHulls.ts` and `src/utils/convexHull.ts` (per-bone hull bounds), `src/nodes/InstanceBakedSkinning.ts` (TSL frame fetch and crossfade) and `src/nodes/InstanceSkinning.ts` (captured poses and skin application, shared), `src/renderers/webgl/InstancingShader.ts` and `DrawScope.ts` (classic variant), `src/renderers/adapters/mesh/` (record uploads, classic clock), `src/install/node/SetupPosition.ts`, `src/features/Instances.ts` and `Capacity.ts` (record reset and growth), `src/features/Raycasting.ts`, `src/core/InstancedEntity.ts`, `src/index.ts`.

## Model

Captured skinning stores one pose per instance (`48 · boneCount` bytes) and uploads it at every update: a crowd of 5000 instances with 65 bones playing clips at 60 Hz costs about 940 MB/s of uploads plus one mixer evaluation per instance. Baking moves playback to the GPU:

- A **bake** samples clips of a skeleton once: per frame and per bone, the pose matrix `P_i = boneWorld_i · boneInverse_i` as three affine rows, the layout of instance poses. Memory grows with bones × frames, not vertices × frames as in VAT: 65 bones at 30 fps take about 94 KB per second of clip, independent of the mesh resolution, and every geometry bound to the rig (LOD levels, shadow levels, other meshes) shares it.
- Each instance stores a **playback record** (clip, speed, phase, loop style, optional crossfade) instead of a pose. The vertex shader derives the frame from the mesh `animationTime`, interpolates the two nearest frames of the clip (and of the clip faded out) and skins as captured poses do: normals, tangents, morph-before-skin, displacement and `positionNode` order are unchanged.
- A playing instance costs no CPU and no upload per frame; only playback changes upload its record (16, 48 or 64 bytes, by [crossfade level](#crossfade-levels)).

Baked and captured instances coexist in one mesh: an instance without a record reads its captured pose (or the bind pose).

Vertex animation textures (positions per vertex per frame) are a different trade-off (cheaper vertex shader, memory per vertex, one texture per geometry): the library builds them from morph clips with `MorphAnimationBake` ([morph animation](morph-animation.md)), played by the same records and API.

## Public API

```ts
interface SkeletalAnimationBakeOptions {
  /** 'half' stores frames as RGBA16F: half the memory and fetch bandwidth, values rounded to half floats. @default 'full' */
  precision?: 'full' | 'half';
}

/** Frames and clip table of a bake, to store a bake built offline and restore it without the mixer. */
interface SkeletalAnimationBakeData {
  /** Bone names of the skeleton, in order: their count is the bone count. */
  boneNames: string[];
  /** Three affine rows (12 values) per bone per frame, every clip in order: the stored layout, not Skeleton.boneMatrices. */
  frames: Float32Array;
  clips: { name: string; frameCount: number; duration: number }[];
}

/** Clips of one rig sampled at fixed rates, shareable by every mesh whose skeleton has the same bones. */
class SkeletalAnimationBake {
  /** Restores a bake from `toData`; the frames are copied, and rounded with precision `'half'`. */
  static fromData(skeleton: Skeleton, data: SkeletalAnimationBakeData, options?: SkeletalAnimationBakeOptions): SkeletalAnimationBake;
  constructor(skeleton: Skeleton, options?: SkeletalAnimationBakeOptions);   // RangeError without bones or for another precision
  readonly isSkeletalAnimationBake: true;
  readonly isMorphAnimationBake: false;                // narrows AnimationBake = SkeletalAnimationBake | MorphAnimationBake
  readonly skeleton: Skeleton;
  readonly boneCount: number;
  readonly precision: 'full' | 'half';
  readonly clipCount: number;
  readonly frameCount: number;                         // frames of every clip
  /** Bytes of the frame texture data: whole 2048-texel rows, 16 bytes per texel, 8 with precision 'half'. */
  readonly byteLength: number;
  readonly texture: DataTexture;                       // RGBA32F (RGBA16F with 'half') frames; created on read after frames are added
  /** Samples `clip` with a temporary AnimationMixer on `root`, its state restored afterwards. Returns the clip index. */
  addClip(clip: AnimationClip, framesPerSecond?: number, root?: Object3D): number;          // @default 30, lowest common ancestor of the bones
  /** Adds frames sampled elsewhere in the Skeleton.boneMatrices layout (16 floats per bone per frame) over `duration` seconds. */
  addFrames(frames: ArrayLike<number>, frameCount: number, duration: number, name?: string): number; // @default ''
  getClipDuration(clip: number): number;
  getClipFrameCount(clip: number): number;
  getClipName(clip: number): string;
  /** Index of the first clip named `name`, or -1. */
  getClipIndex(name: string): number;
  /** Frames of a clip in the Skeleton.boneMatrices layout, as `addFrames` takes them; a new array without `target`. */
  getClipFrames(clip: number, target?: Float32Array, offset?: number): Float32Array;     // @default new array, 0
  /** Copies of the stored frames and the clip table. */
  toData(): SkeletalAnimationBakeData;
  dispose(): void;                                     // releases the frame texture; a later read creates it again
}

interface InstancedMesh2 {
  /** Clock of baked playback in seconds, advanced by the application (`mesh.animationTime += delta`). LOD levels read the owner's. @default 0 */
  animationTime: number;
  readonly animationBake: SkeletalAnimationBake | null;
  /** Crossfade level of the records, 0 without bake. */
  readonly animationCrossFade: 0 | 1 | 2;
  /** Playback records, `null` without bake. LOD levels share the owner's. */
  readonly animationsBuffer: InstanceDataBuffer | null;
  /**
   * Sets (or with `null` removes) the bake. `crossFade`: 0 no fades (4 floats per instance), 1 fades and blends (12), 2 an
   * interrupted fade keeps fading out (16). `highPrecision` bounds the baked frames by skinning every vertex instead of per-bone hulls.
   */
  setAnimationBake(bake: AnimationBake | null, crossFade?: 0 | 1 | 2, highPrecision?: boolean): void; // @default 0, false; AnimationBake = SkeletalAnimationBake | MorphAnimationBake
  /** Plays `clip` from clip time `time`; with `fadeDuration > 0` fades from the current pose, starting now. */
  playAnimationAt(id: number, clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void; // @default 0, 1, LoopRepeat, 0
  /** Changes the speed keeping the current clip time. */
  setAnimationSpeedAt(id: number, speed: number): void;
  /** Returns to the captured pose (or the bind pose), fading over `fadeDuration`. */
  stopAnimationAt(id: number, fadeDuration?: number): void;                                 // @default 0
  /** Index of the playing clip, or -1. */
  getAnimationClipAt(id: number): number;
  /** Clip time of the playing clip after the loop style, as the shader computes it; 0 when not playing. */
  getAnimationTimeAt(id: number): number;
  /**
   * Seconds of `animationTime` until a LoopOnce clip reaches its end at the current speed (its start when playing backwards);
   * Infinity for repeating, ping-pong and held (speed 0) clips not at their end; 0 at the end or without playback.
   */
  getAnimationTimeLeftAt(id: number): number;
  /** `getAnimationTimeLeftAt(id) === 0`. */
  isAnimationFinishedAt(id: number): boolean;
  /**
   * Blends the playing clip with `clip` held at `weight` (0: playing clip only, 1: `clip` only) until the next play, stop or
   * fade; requires `crossFade`. The playing clip keeps its record.
   */
  blendAnimationAt(id: number, clip: number, weight?: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles): void; // @default 0.5, 0, 1, LoopRepeat
  /** Changes the held weight of the blended clip, or freezes a running fade at `weight`. Requires `crossFade`. */
  setAnimationBlendWeightAt(id: number, weight: number): void;
}

interface InstancedEntity {
  playAnimation(clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void;
  stopAnimation(fadeDuration?: number): void;
  setAnimationSpeed(speed: number): void;
  getAnimationClip(): number;
  getAnimationTime(): number;
  getAnimationTimeLeft(): number;
  isAnimationFinished(): boolean;
  blendAnimation(clip: number, weight?: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles): void;
  setAnimationBlendWeight(weight: number): void;
}
```

- `addClip` takes `(clip, framesPerSecond, root)` so that `root` can default (it took `(root, clip, framesPerSecond)` before this feature was released).
- `crossFade` and `animationCrossFade` are levels `0 | 1 | 2`; the 1.0 beta took and returned a boolean (`false` → 0, `true` → 1). Booleans throw `RangeError`.

- Positional parameters instead of an options object: playback changes can be issued for thousands of instances per frame and must not allocate.
- Loop styles are three.js constants: `LoopRepeat`, `LoopOnce` (clamped at the last frame, as `clampWhenFinished`), `LoopPingPong`. Negative speeds play backwards; speed 0 holds the clip time.
- A bake fits any skeleton with the same bone count (bone order and inverse bind matrices must match, as for two loads of the same rig).
- Pose methods: `setBonesAt` and `setBoneMatricesAt` stop playback of the instance; `copyBonesAt` copies both captured pose and playback; `getBoneMatricesAt` and `getBoneMatrixAt` return the baked pose at the current `animationTime` (attachments follow baked instances).
- `initSkeleton` with another skeleton removes a skeletal bake; a morph bake stays.
- Playback with a morph bake (`MorphAnimationBake`, same records, clock and methods) is specified in [morph animation](morph-animation.md); `setBonesAt`, `setBoneMatricesAt` and `copyBonesAt` then leave playback alone.

Errors: `Error` for playback methods without a bake (message names `setAnimationBake`) or on a LOD level, for `setAnimationBake` without a skeleton, on a LOD level or with a bake of another bone count, for assigning `animationTime` on a LOD level, for a fade, a blend or a blend weight at crossfade level 0 (message names `crossFade`), for `addClip` when no track of the clip resolves under `root` to a bone of the skeleton, and for `addClip` without `root` when the bones have no common ancestor, and for `fromData` when `boneNames` differs from the skeleton's bone names (count or order); `RangeError` for a `crossFade` other than 0, 1 or 2 (also when removing the bake, and for booleans), a clip index outside the bake, a non-finite time, speed or fade duration, a negative fade duration, a blend weight outside `[0, 1]`, a loop style that is not one of the three, a sample rate that is not finite and positive, a clip duration that is negative or not finite, `addFrames` with a non-integer frame count or fewer than 2 frames, a negative or non-finite duration, fewer than `16 · boneCount · frameCount` values or a non-finite stored value among them, `fromData` with a frame array whose length is not `12 · boneCount` times the sum of the clip frame counts, a non-finite value, a clip with fewer than 2 or a non-integer frame count or an invalid duration, `getClipFrames` with a negative or non-integer offset or a target too small after it, and frames beyond the texture limit. Failed calls leave state intact.

## Contracts

### Bake

- Sampling: `frameCount = max(2, round(duration · fps) + 1)` frames uniformly spaced over `[0, duration]`, both ends included; a clip of zero duration gives two equal frames. Poses are captured with the skinning hierarchy code from the mixer state (LoopOnce, clamped), so baked and captured poses of the same clip time are equal. With `LoopRepeat` the wrap goes from the last frame to the first, as `AnimationAction` does: seamless when the clip ends in its first pose, a jump otherwise.
- What a frame contains: the bones as the mixer leaves them. Bones the clip does not animate keep their current pose, not the bind pose. A translation track on a bone (root motion) is baked into the pose: for in-place playback strip it from the clip before baking. Parents outside the skeleton enter with their current `matrixWorld`; their own tracks are not baked. Morph target and material tracks are not baked: morph clips go to a `MorphAnimationBake` ([morph animation](morph-animation.md)).
- Root: default the lowest common ancestor of the bones (the root bone for a single hierarchy), so tracks of nodes outside the skeleton do not bind and same-named nodes of other models in the scene are not reached. `addClip` throws when no track resolves under `root` (`PropertyBinding.findNode`) to a bone of the bake's skeleton, as with a cloned model and the original skeleton, which would otherwise bake a still pose. Every property the mixer bound is restored by the mixer on `stopAllAction` (`restoreOriginalState`); bone position, quaternion and scale are also restored explicitly.
- Storage: one `RGBA32F` `DataTexture` (`RGBA16F` with precision `'half'`), 2048 texels wide, three texels per bone per frame in order (frame, bone, row), as many rows as needed: not square, since a power-of-two width turns every texel index into a shift and a mask in the shader, and a square of the same data wastes at least as much padding (here less than one row: 32 KB, 16 KB in half float). Read with `texelFetch`/`textureLoad`, no sampler, on every configuration. Every clip of the bake is appended to the same texture; a mesh binds one frame texture whatever the number of clips (one per rig, shared by every mesh of that rig). Locality: the pose of one frame is contiguous (`3 · boneCount` texels, 3 KB with 65 bones in float), so every vertex of an instance reads within two frames (four while fading), 6–12 KB; the rows of a bone are 3 adjacent texels, which straddle a texture row only when they start in its last two texels. Driver tiling of 2D textures also loads neighbouring texture rows (frames about `2048 / (3 · boneCount)` frames later) that one instance does not use; half float halves the bytes per texel and so doubles the useful texels per cache line. 2048 is the minimum `MAX_TEXTURE_SIZE` of WebGL2, so the limit (2048 × 2048 texels, about 21k frames with 65 bones, 12 minutes at 30 fps) is renderer independent and checked when frames are added.
- Texture lifetime: adding frames writes them to a CPU array grown by doubling its rows and marks the texture stale; the texture is created on the next read of `texture` (a draw, or the node update of node renderers before each render), disposing the previous one. Clips added before the first draw cost one texture and one upload; clips added later cost one whole upload at the next draw, never partial updates (`Texture.updateRanges` is honored only by classic WebGL in 0.187.0). `dispose` releases the texture; a later read creates it again, so a disposed bake still in use re-uploads instead of drawing from a released texture.
- Precision `'half'`: frames are rounded to the nearest half float (ties to even, subnormals kept; three.js `DataUtils.toHalfFloat` truncates, doubling the error, so the bake has its own encoder) when added and the rounded values are what every CPU reader sees (`getBoneMatricesAt`, `getBoneMatrixAt`, bounds, `reduceSkinInfluences`, `getClipFrames`), so CPU poses and bounds match the GPU exactly. Rounding error: at most half an ulp, 2⁻¹¹ relative (about 0.05%), so about 1 mm on translations between 2 and 4 m; values beyond ±65504 throw `RangeError` and leave the bake intact. Matrices are kept, not position and quaternion: no extra shader math. CPU storage: the rounded values stay in the `Float32Array` every reader uses (16 bytes per texel), and the texture gets its own `Uint16Array` (8 bytes per texel) encoded when it is created: CPU readers cost what they cost with full precision, while a `Uint16Array` decoded through a 65,536-entry table measured about 1.2× slower on desktop. CPU memory is therefore 24 bytes per texel; GPU memory is 8 (RGBA16F on every configuration). The `Uint16Array` is kept after upload: releasing it would save only CPU memory and break re-uploads after a lost WebGL context or by a second renderer ([rejected](../PROPOSALS.md#rejected)). The empty texture of a bake without frames has the precision of the bake, so the texture binding keeps its sample type on WebGPU when frames arrive.
- Clip names: `addClip` stores `clip.name`, `addFrames` its `name`. Names are not unique; `getClipIndex` returns the first match. `getClipFrames` returns the stored values (rounded with precision `'half'`) with the fourth rows `0, 0, 0, 1`, so `addFrames(getClipFrames(c), getClipFrameCount(c), getClipDuration(c), getClipName(c))` reproduces a clip exactly: a bake can be cached and rebuilt without the mixer.
- Offline data: `toData` copies the stored frames (rounded with precision `'half'`) and the clip table; `fromData` validates and copies them into a new bake, which equals the original bit for bit (texture, CPU poses, bounds). The data is a plain object with a `Float32Array`; files and encodings belong to the application. Bounds are per mesh, not per bake: store `skinBoundingBox` beside the data and restore it with `setSkinBoundingBox` ([bounds](#bounds)).
- Ownership: the bake owns its texture; meshes reference the bake and never dispose it. Skeleton and clips stay user-owned. The texture node of node renderers belongs to `src/nodes/` (a `WeakMap` per bake, refreshed from `texture` before each render), not to the bake.

### Playback record

One `InstanceBuffer` per owner, shared with LOD levels, created by `setAnimationBake`, sized to the capacity, with the usual dirty tracking and range/scatter uploads. `itemSize` is 4 at crossfade level 0, 12 at level 1 and 16 at level 2:

| Row | x | y | z | w |
| --- | --- | --- | --- | --- |
| current | `4 · firstFrame + loop` (`-1`: not baked) | last frame index of the clip | rate: frames per second × speed | phase: frame position at clock 0 |
| previous (crossfade) | same fields for the pose faded out | | | |
| fade (crossfade) | weight rate `1 / fadeDuration` | weight at clock 0 | inner weight rate (level 2) | inner weight at clock 0 (level 2) |
| oldest (level 2) | same fields for the oldest pose faded out | | | |

- Why 4 values: one row is one texel (16 bytes, the fetch unit of both record backends), read once per vertex. The code packs the clip's first frame and the loop style in one float (exact below 2²⁴); `last` saves a fetch of a clip table; rate and phase give the frame position with one multiply-add. Fewer values would not save a fetch.
- Why a separate buffer and not per-instance uniforms (`setUniformAt`): records would widen every uniform item, so a record change would upload the user's uniforms and the reverse, the uniform layout would depend on the bake, and setting a bake would rebuild the uniform layout. On WebGPU the records take the eighth storage binding of the vertex stage with every feature on ([backend impact](#backend-impact)); merging them into the uniforms would free it, which matters only if another per-instance buffer is added.
- Frame position `f = animationTime · rate + phase`, then the loop style (node graphs evaluate only the branch of the loop style): `clamp(f, 0, last)` (once), `f mod last` (repeat), `last - |f mod 2·last - last|` (ping-pong); frames `i = min(floor(f), last - 1)` and `i + 1` are blended with `a = f - i` as `M_i · (1 - a) + M_{i+1} · a`. Storing rate and phase instead of a start time keeps speed 0 valid and costs no extra precision: both forms multiply the float32 clock by the rate.
- Crossfade: `w = clamp(animationTime · weightRate + weightPhase, 0, 1)`, pose `previous · (1 - w) + current · w`; without fade `weightRate = 0`, `weightPhase = 1`. The previous row is skipped when `w = 1`. At level 1 a new fade starts from the current clip (a fade interrupted mid-way drops its previous pose); at level 2 it keeps fading out ([crossfade levels](#crossfade-levels)). A row with `-1` stands for the captured or bind pose of the instance, so fades work to and from captured poses.
- Held blend: `blendAnimationAt` writes `clip` into the previous row and a constant fade row (`weightRate = 0`, `weightPhase = 1 - weight`, no inner fade); the current row is unchanged, so the shader and the record layout do not change. `setAnimationBlendWeightAt` rewrites only the outer weight of the fade row (a running fade stops at the given weight; a nested inner fade keeps running). The next play, stop or fade replaces the blend. Bounds stay conservative: a blend of two baked poses is a fade frozen at one weight. Clips are not phase-synchronized (a walk/jog blend with different cycle lengths drifts).
- Time left: computed from the record with the shader's float32 clock, as `getAnimationTimeAt`, for the current row only (a running fade does not change it).
- New, reused and grown IDs start with `-1`.
- Records hold phases in the mesh clock: changing `animationTime` backwards or by a jump moves every playing instance accordingly (pause = stop advancing it). The clock is a CPU `number` uploaded as `float`: the frame position loses precision as the clock grows (about 1/128 s at 2^16 s, 18 h); restart the clock and the plays to recover it.

### Interpolation

- Linear interpolation of matrices keeps every vertex on the segment between its two frame positions (and fades between their blends), so the bounds of the frames contain it. Large rotations between frames shrink slightly (a 30° step shortens by about 3.4% at mid-frame); higher sample rates reduce it.
- Per vertex fetches: 24 texels (4 influences × 2 frames × 3 rows), 48 during a crossfade, 72 while two nested fades overlap, against 12 for captured poses. Fewer influences (`reduceSkinInfluences` on coarse levels) and nearest frames reduce them ([skinning levels](skinning-levels.md)); the previous clip is read only while a fade runs. A row whose frame weight is 0 reads one frame (12 texels): at exact frames, and before the start or past the end of a clip played once (or at a ping-pong turn), whose last frame becomes the first with weight 0; the branch is uniform across the vertices of an instance.
- Accumulation order: the shader sums the weighted rows of each frame (`Σ wᵢ Aᵢ`, `Σ wᵢ Bᵢ`) and interpolates once per clip and vertex, instead of interpolating and blending per influence. Same fetches, fewer vector operations and branches; equal to the per-influence form up to float rounding (linear in the rows, since every influence of a vertex shares the frames and the fade weights). Node graphs sum each faded-out pose separately and blend it once inside its fade branch. Classic WebGL adds each clip scaled by its share of the pose (`wo`, `(1 - wo)·wi`, `(1 - wo)·(1 - wi)`) to one sum, so no pose is copied while fading, and with nested fades one loop of one or two iterations accumulates the previous and the oldest row: a third inlined accumulation, even in a branch that does not run, raises the register demand of the shader, which limits the vertices in flight.

### Bounds

- `skinBoundingBox` is used by frustum culling, BVH, sorting, the raycast prefilter and `computeBoundingBox`/`computeBoundingSphere`: it must contain every pose an instance can show, or instances in baked poses outside the bind pose are culled while visible.
- The box and its sphere depend only on the owner geometry, the bind matrix and the baked frames, never on the animation state: playback, fades and blends change no bound. The BVH is built from the same culling box, and raycasting always tests the same sphere. LOD and shadow levels share the owner's box, see [skinning](skinning.md#bounds).
- `setAnimationBake` expands it by every baked frame. Frames added later to a bake in use are included by `addClip`/`addFrames` for every mesh playing the bake, which the bake holds weakly from `setAnimationBake` to `dispose` of the mesh, rebuilding their BVHs when the box grows (a disposed mesh drawn again after frames were added calls `setAnimationBake` first); the same bake with another `crossFade` keeps them. `computeSkinBoundingBox` and `computeSkinBoundingBoxFromClips` keep the baked frames. Two methods, chosen by `highPrecision`: `true` skins each vertex per frame (cost `frames × vertices`; attributes read and moved to bind space once for all frames), the smallest box; `false` (default) uses per-bone hulls, below. The method of a bake applies to its frames added later. Calling `setAnimationBake` with the same bake and another `highPrecision` recomputes the box as `computeSkinBoundingBox` does (current pose and every baked frame with the new method), since a looser box cannot be narrowed by expansion; another `crossFade` alone keeps it.
- Per-bone hulls (the default for baked frames and clip samples, `highPrecision = false`):
  - Once per owner geometry: for each bone, the convex hull of the bind-space positions (`bindMatrix · v`) of the vertices it influences with a nonzero weight, and the minimum and maximum weight sum of the vertices. Morph targets add, per vertex, the points of its morph range: the 8 corners of the box of its relative deltas (negative and positive parts), or its base and every absolute target.
  - Per frame: every hull point transformed by its bone's rows; the box of the frame is the box of the transformed points, scaled by the minimum and maximum weight sum (0 adds the origin).
  - Conservative: a skinned vertex `Σ wᵢ Pᵢ v` with `Σ wᵢ = s` is `s` times a convex combination of points `Pᵢ v`, each inside the transformed hull of bone `i`. Each bone's box is exact; only the mixing between bones loosens the result. Interpolated frames, fades and blends stay inside as for exact bounds. Negative weights break convexity: such geometries keep the exact method. A bone with fewer than 4 points or flat points (thickness below `10⁻⁷` of their extent) keeps all its points.
  - Hull construction: three.js `ConvexHull`, imported as `three/addons/math/ConvexHull.js`: a subpath export of `three`, which bundlers already resolve for `three/webgpu` and `three/tsl`, and the `three/addons/` entry of the import maps in the three.js docs and in the README. Points are copied to `Vector3` once per geometry, outside the frame loop. `ConvexHull` leaves out points within its tolerance of a face, so the result is moved outward by 16 tolerances per bone and frame.
  - Cost: hull construction once, then `frames × hull points` instead of `frames × vertices` (the hulls keep about 20–50% of the vertices on the example rigs, with a box within 1.5% of the exact one).
  - One pose (`initSkeleton`, `computeSkinBoundingBox`, `expandSkinBoundingBox`) stays exact: it costs less than building hulls and equals `SkinnedMesh.computeBoundingBox`.
- State: the owner keeps its hulls with the geometry, the attribute versions (position, skin index and weight, morph targets) and the `bindMatrix` they were built from, and rebuilds them only when one changes: frames added later, another bake, another `crossFade` and `computeSkinBoundingBoxFromClips` cost only the new frames. No cache is shared across meshes: a geometry usually belongs to one mesh, and hulls depend on the geometry's weights, so they cannot be shared per skeleton. A second mesh with the same geometry, bake and `bindMatrix` copies the box with `setSkinBoundingBox`.
- Override and offline bounds: `setSkinBoundingBox(box)` keeps the given box and skips every bake expansion ([skinning](skinning.md#bounds)); set before `setAnimationBake` it avoids computing the bounds at all, so a bake restored with `fromData` and its stored box costs no geometry pass.

### Lazy pose storage

Captured pose storage (`48 · boneCount` bytes per instance) is created empty by `initSkeleton` and sized by the first captured write (`setBonesAt`, `setBoneMatricesAt`; `copyBonesAt` copies nothing while every captured pose is the bind pose), without invalidating shaders: node graphs read it behind a per-object flag, classic variants select it per draw. Until then every non-baked instance draws the bind pose. A mesh driven by the bake allocates 16, 48 or 64 bytes per instance instead of 3120 (65 bones) and is not bound by the WebGPU storage limit of about 43k instances with 65 bones. The backend size check moves with the allocation: from `initSkeleton` to the first captured write. A first capture inside `onFrustumEnter` reaches the same draw on every configuration.

### Interactions

- LOD and shadow LOD: levels share the record buffer, the bake and `animationTime`; level geometries may use a subset of the bones.
- Raycasting tests the skin sphere of each instance, which contains every baked frame and fade ([skinning](skinning.md#bounds)); no pose is reconstructed. `getBoneMatricesAt` and `getBoneMatrixAt` reconstruct the shown pose on the CPU with the shader formula. `getBoneMatrixAt` reconstructs only the requested bone, since attachments call it per instance and frame.
- Morph targets: applied before skinning, unchanged.
- Velocity (TRAA, motion blur): the previous position is skinned with the current pose, as for captured poses. Exact bone velocity from a previous clock value is future work.
- `onFrustumEnter`: playback changes inside it reach the same draw.
- Reentrancy: `addClip` drives a mixer and must not run during a render; playback methods call no user code.

## Backend impact

| | WebGLRenderer | WebGPU | WebGL2 fallback |
| --- | --- | --- | --- |
| Baked frames | `DataTexture` RGBA32F (RGBA16F with precision `'half'`), `texelFetch` | Same texture, `textureLoad` (`rgba16float`, no filtering needed) | Same texture |
| Records | `TextureInstanceData` | `StorageInstanceData` | `TextureInstanceData` |
| `animationTime` | Texel 6 of the per-mesh bind-matrix texture, uploaded when it changes | `reference('animationTime')` of the drawn object (LOD levels read their owner's) | Same as WebGPU |
| Shader | Variant per baked/crossfade level/pose presence; `ezim2Accumulate` sums each playback row into the affine skin rows | Branches in `instancedBakedSkinning` | Same TSL graph |

- Frames in a texture on WebGPU too: the data is static, so storage buffers bring no upload benefit, and the vertex stage already reaches 7 storage bindings with every feature on (draw indices, matrices, colors, per-instance uniforms, morph weights, bone rows, previous matrices), against the default `maxStorageBuffersPerShaderStage` of 8 that three.js 0.187.0 requests (no `requiredLimits` by default). Records take the eighth; a storage bake would exceed it. A texture also keeps one data path for the three configurations.
- Classic WebGL: the variant gains a playback code (none, baked, crossfade, nested fades: keys `Baked`, `BakedFade`, `BakedFade2`); the frame texture and the record texture are uniforms bound per draw.
- Node renderers: `setAnimationBake` (another bake, another crossfade level, or removal) invalidates the shaders (`dispose` dispatch), as `initSkeleton` does. Variables read by several bones (offsets, frames, weights) are declared before the branches that use them, so every path of the graph assigns them. The frame texture node is shared by every graph of a bake and follows the texture the bake replaces (the node module keeps it in a `WeakMap` and reads `bake.texture` in its render update; a stale bake creates its texture there, before bindings update).
- Half float needs no shader change: `texelFetch`/`textureLoad` return `vec4` floats for both formats.

## Test plan

CPU (`tests/unit/baked-animation.test.ts`, `skinning.test.ts`), references `AnimationMixer` + `Skeleton.update` (`boneMatrices`), `SkinnedMesh.getVertexPosition`/`raycast`, `Matrix4`, `Box3`, and a float64 reimplementation of the playback semantics on clip times:

- Bake frames equal mixer poses at uniformly spaced times; bone TRS restored; zero-duration clip; `addFrames` layout in the texture; texture replaced and disposed; errors and limit.
- Setup: no bake, no records; errors; bake of a twin skeleton; shader invalidation on bake, crossfade toggle and removal; record sizes; another bake resets records; `initSkeleton` with another skeleton removes the bake; shared bakes never disposed by meshes.
- Playback for once, repeat and ping-pong with offsets, negative, zero and double speeds, before start, at frames and between them; speed change keeps clip time; stop, captured writes, `copyBonesAt`, `getBoneMatrixAt` on a baked bone; argument errors leave records intact; entities.
- Crossfades: between clips, from and to captured poses, interrupted fades, zero duration.
- Lifecycle and uploads: new, removed, reused and grown IDs; one changed record listed per call; the clock marks nothing; LOD levels share the clock.
- Lazy pose storage: sized on the first captured write without shader invalidation; never sized by baked playback.
- Bounds: every frame, interpolated pose and fade of every level geometry; frames added later; culling (linear and BVH) of a baked pose outside the bind bounds.
- Raycasting: sphere hits equal the independent reference and contain every `SkinnedMesh.raycast` hit posed with the reference pose, identity and translated bind matrix, linear and BVH, transformed parent, crossfade.

Planned extension (CPU):

- Default root: equal frames with and without an explicit root; a scene holding a second model with the same bone names does not change the frames.
- Root validation: a cloned model with the original skeleton, a clip with no tracks and a clip animating only non-bones throw `Error`; state intact.
- What is baked: an animated external parent (armature) is not baked and its TRS is restored; untouched bones keep their current pose; a root-motion track is baked into the frames.
- Validation: negative, NaN and infinite clip durations; `addFrames` with NaN or infinite values; half-float values beyond ±65504; state intact after each.
- Names and export: names stored for clips and frames; first match and -1 for `getClipIndex`; `getClipFrames` round trip through `addFrames` bit-exact (float and half float), with and without `target`/`offset`; errors for clip indices.
- Half float: `RGBA16F` `HalfFloatType` texture with `Uint16Array` data whose `DataUtils.fromHalfFloat` decode is the nearest half of each float frame (ties to even, subnormals, ±65504 limit); CPU poses (`getBoneMatricesAt`) equal the decoded half values; bounds contain every rounded frame; `byteLength` for both formats.
- Texture lifetime: several clips before the first read create one texture; a clip added after a read replaces and disposes it on the next read; `dispose` then read creates a new texture; CPU growth keeps earlier frames; `getClipAtFrame` for every frame of several clips (binary search).
- Time left: once forward, backward, before start and after end, speed 0, repeat and ping-pong (Infinity), no playback (0), against the float64 reference; `isAnimationFinishedAt` at the boundary.
- Held blend: pose equals `lerp(current, blended, weight)` of the reference for weights 0, 0.3, 1; weight changes keep both clip times; a play, stop or fade replaces it; errors without `crossFade`, with weights outside `[0, 1]` and non-finite values; bounds contain blended poses.
- Entities: every new method forwards with and without the entity array.
- `highPrecision`: `true` gives the current exact box (equal to the reference skinning of every vertex), `false` the hull box; frames added later use the method of the bake; the same bake with another `highPrecision` recomputes the box with the new method (current pose and frames, clip samples dropped), with another `crossFade` alone keeps it; `computeSkinBoundingBoxFromClips` samples with its own flag and adds the baked frames with the bake's method.
- Hull bounds: contain the exact box of every frame, interpolated pose, fade and blend, on a synthetic rig and on the example rigs (Imp, Puglin, loaded in Node with the textures stripped); one pose equals `SkinnedMesh.computeBoundingBox`; unnormalized weights (sums below and above 1, all zero), negative weights (exact fallback), degenerate bones (1–3 points, coplanar), relative and absolute morph targets; hulls reused for frames added later, another bake and `crossFade`, rebuilt after an attribute `version` or `bindMatrix` change; LOD levels share the owner box.
- Offline data: `toData` then `fromData` gives equal frames, clip table, texture data, CPU poses and bounds; the data is a copy; every validation error leaves no bake; with the stored `skinBoundingBox` set before `setAnimationBake`, no geometry is read.
- `getBoneMatrixAt` of every bone equals the bone of `getBoneMatricesAt` (playing, fading, blended, stopped, captured, bind pose; float and half float).

GPU (`tests/browser/baked-animation*.ts`, WebGLRenderer, WebGPU and fallback separately; shader errors fail), references `SkinnedMesh` posed with mixer frames:

- Exact frames and halfway interpolation across loop styles and the repeat wrap, under a transformed parent with identity and non-identity bind matrices, against references with `bindMatrixInverse = bindMatrix⁻¹`.
- Baked, captured and bind-pose instances in one draw; crossfades between clips and to the bind pose.
- Advancing `animationTime` moves poses without record uploads.
- Growth across texture rows and storage chunks; LOD levels; two meshes sharing a bake; a clip added after the first draw (texture replaced, bounds extended).
- Lit normals; directional, spot and point shadows; shadow LOD levels.
- Node renderers: every per-instance input at once with a velocity MRT, without binding or shader errors.

Planned extension (GPU, the three configurations):

- Half-float bake: exact frames, interpolation and crossfades against `SkinnedMesh` posed with the decoded half-float matrices.
- Held blends at several weights against the reference blend, interpolated and nearest-frame levels.
- Accumulation order: the existing probes (frames, fades, 1–4 influences, nearest frames, shadows) pass unchanged.
- Lazy texture: clips added before the first draw and after it; a disposed bake drawn again.

## Benchmark plan

Planned extension:

- GPU: `benchmarks/baked-crowd.ts`, WebGPU timestamps, `near` and `far`, crossfade on and off: accumulation order before/after; float versus half-float bakes (`CROWD_BENCH_PRECISION=half`). Frame time to GPU completion on the three backends as context.
- CPU: `BENCH_SUITE=skinning`, `BENCH_BAKED=1`: `setAnimationBake` bounds of a new mesh with one clip and with the 40-clip library (default method of the measured source); `addClip` of 15 clips (bake setup, before/after lazy texture and row doubling); `setAnimationSpeedAt` and `getAnimationClipAt` with many clips (binary search); `getAnimationTimeLeftAt` for 10k instances; `getBoneMatrixAt` for 10k instances before/after (one bone instead of the whole pose), float and half float.

Existing plan:

- `benchmarks/index.ts`, `BENCH_SUITE=skinning`: CPU cost per frame of N instances (1k, 10k, 50k) playing clips with a 65-bone rig, baked versus one mixer with per-instance time and versus pose-library copies; `playAnimationAt` for 1k instances per frame; bake time per clip second.
- `benchmarks/skeleton.ts`: crowd example per backend, CPU frame time and upload bytes per frame.
- GPU: WebGPU timestamp queries where available for the vertex cost of captured vs baked vs baked with crossfade; indicative only.
- Before/after of shared paths: skinned draw preparation and linear selection with captured poses (lazy pose storage must not slow them).
- Not measured: memory bandwidth on WebGL, mobile GPUs.

## Open questions

None.

Resolved: CPU frames with precision `'half'` stay a `Float32Array` of the rounded values beside the `Uint16Array` texture data (decoding the halves through a table was about 1.2× slower); hulls are built by three.js `ConvexHull` from `three/addons` (about 4× faster than an own incremental hull on the example rigs, same points); LOD levels share the owner bounds and a larger level is out of contract; `isAnimationFinishedAt` is `true` without playback; `addClip` takes `(clip, framesPerSecond, root)` and examples, benchmarks and tests move to it.

## Crossfade levels

With one previous row (level 1), a fade interrupted mid-way restarts from the current clip and drops the pose being faded out: if the shown pose is `(1 - w)·P + w·C` and a new fade starts from `C`, the pose jumps by `(1 - w)·|P - C|`. It happens whenever states change faster than the fade duration, also with two clips (A → B interrupted by A: the two A rows play different clip times). Level 2 keeps a second faded-out row at the cost of 16 floats per instance instead of 12: the application chooses it when transitions can interrupt fades, and level 1 when every transition waits for the previous fade.

- Record: the `z`, `w` of the fade row hold the inner fade, the fourth row the oldest pose `O`. Outer weight `wo = clamp(clock · x + y, 0, 1)`, inner `wi = clamp(clock · z + w, 0, 1)`; shown pose `C·wo + (1 - wo)·(P·wi + O·(1 - wi))`. Without nested fade `z = 0`, `w = 1`; levels 0 and 1 write the same values and never read them.
- Fade start at level 2 (`playAnimationAt`, `stopAnimationAt` with `fadeDuration > 0`), at the float32 clock `t`:
  - `wo(t) ≥ 1` (no running fade): as level 1, inner fade cleared.
  - `wo(t) < 1`: `P` moves to `O` unless `wi(t) < 0.5` (then `O` stays: the dominant of the two), `C` moves to `P`, the old outer ramp becomes the inner one and the new ramp the outer one. With one running fade the shown pose is continuous and the old fade completes on its own schedule while the whole fades to the new clip. With both running three poses cannot be kept: the jump is at most `0.5·(1 - wo)·|P - O|`, against `(1 - wo)·|P - C|` at level 1.
- `fadeDuration = 0` clears both fades. `blendAnimationAt` replaces running fades; `setAnimationBlendWeightAt` keeps a nested inner fade running.
- Rows equal to `-1` stand for the captured or bind pose in any of the three positions. Bounds do not change: every shown pose is a convex combination of frames and captured poses.
- `setAnimationBake` with the same bake and another level keeps the current rows and clears the fades. CPU readers (`getBoneMatricesAt`, `getBoneMatrixAt`, `getMorphAt`, morph raycast proxies) reconstruct the shown pose with the same formula. Time left and clip queries read the current row only.
- Cost: the oldest row is read only inside a `wi < 1` branch nested in `wo < 1`, so steady playback and single fades cost what they cost at level 1; three playback rows while two fades overlap. Records take 4 texels.

Test plan (CPU in `tests/unit/baked-animation.test.ts` and `morph-animation.test.ts` against a float64 three-pose reference; GPU in the baked and morph animation suites on WebGLRenderer, the fallback and native WebGPU):

- Setup: item sizes 4/12/16 and `animationCrossFade` per level; `RangeError` for booleans, 3, -1, 1.5, NaN, strings and `null`, state intact; a level change on the same bake keeps current rows and clears fades; shaders of owner and levels invalidated; types reject booleans.
- Continuity at the interruption and both fades completing (A → B → A with two clips), skeletal and morph; single bones; to and from captured poses and weights; zero duration; double interruptions on both sides of `wi = 0.5` with the jump bound; blends during and after nested fades; copies, growth, LOD levels and one marked record; morph raycast parity.
- GPU: nested fades against `SkinnedMesh` and `Mesh` references, interpolated and nearest frames, relative and absolute targets, normal and color targets, captured weights as one row; levels 0, 1 and 2 in one scene with records grown across texture rows.

Benchmark plan: `benchmarks/vertex-shading.ts` `skin-crossfade` and `morph-baked-fade` at level 1 before/after; CPU `BENCH_SUITE=skinning BENCH_BAKED=1` and `BENCH_SUITE=morph BENCH_BAKED=1` (fades issued per frame, pose and weight reads of fading instances).

## Future work

- [Proposal 19](../PROPOSALS.md#19-baked-clock-rebase): rebase of the baked clock.
- [Proposal 20](../PROPOSALS.md#20-baked-pose-pass): optional pose pass.
- [Proposal 21](../PROPOSALS.md#21-layered-baked-animation): layered (masked or additive) baked animation.
- Exact bone velocity from the previous clock.
