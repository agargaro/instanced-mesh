# Proposals

Design proposals under evaluation. Nothing here is a contract: [ARCHITECTURE.md](ARCHITECTURE.md) describes the current behavior. References are to three.js 0.186.1 sources (`node_modules/three/src`). Remove a proposal once it is implemented (and documented in ARCHITECTURE.md) or rejected.

## 2. Lazy renderer binding

Remove `prepareInstancedRenderer`/`uninstallInstancedRenderer` and the installation lifecycle: a mesh binds to the renderer that draws it.

- Hooks: `Renderer.renderObject` calls `object.onBeforeRender(renderer, …)` before `_objects.get` for render, shadow passes (`ShadowBaseNode` render function) and `compileAsync` (`Renderer.js:3721`, `:939`). Binding (renderer identity check, adapter creation, per-renderer patches) can live there; selection stays in the `OnObjectUpdate` hook. `NodeMaterial.setupPosition` has `builder.renderer` and covers build paths that skip `onBeforeRender` (e.g. `debug.getShaderAsync`).
- Patches left: `NodeMaterial.prototype` (`setupPosition`, `setupObserver`, `setupDiffuseColor`) and `NodeManager.getForRenderCacheKey` per renderer instance, all build-time only. `setupObserver` stays: `NodeMaterialObserver.containsNode` ignores update nodes, and without a full refresh bindings are not updated. `getForRenderCacheKey` stays: `RenderObject.getMaterialCacheKey` adds `object.uuid` only for `isInstancedMesh || count > 1` (`RenderObject.js:846`).
- Patches are never restored: they add no draw-time cost and do not change other objects.
- Accepted limits: overriding `mesh.onBeforeRender` disables integration (as for `BatchedMesh`); unsupported three.js internals fail at first render; classic `renderer.compile()` does not call `onBeforeRender`.
- Removes the `core` → `renderers` dependency (`InstanceBuffer`, `InstancedMesh2` constructors).

### Open questions

- **Optional `renderer` constructor parameter.** Picks the CPU layout at construction (linear for WebGPU, padded rows for texture backends) instead of extending the array once at binding, and lets classic WebGL install material hooks before `renderer.compile()`. `WebGLRenderer` and `forceWebGL` are known at construction; a `WebGPURenderer` can still switch to the fallback during `init()` (`Renderer.js:808`), so the parameter is a hint. Layouts differ only in tail padding (instance `i` is always at `i * itemSize`).
- **Renderer change.** One renderer per mesh at a time: a different renderer (e.g. after reinstall or hot reload) rebinds the mesh and recreates its resources with a full upload. Different meshes on different renderers work without shared state. No per-renderer caches.

## 5. Shared pipelines across meshes

Graphs no longer bake resources (each buffer has one resource node whose `value` is swapped on resize), so `InstancedMesh2` meshes with the same material and geometry layout could share one `NodeBuilderState`, resolving buffer values per object at update time. The cache key must still distinguish them from ordinary meshes.

## 6. Deferred uploads for culled instances

Matrices (and other per-ID data) of instances no draw selected in a frame need not reach the GPU until an instance is selected again; with large populations mostly outside the frustum, uploads would follow visible changes instead of all changes.

- Requires selection to report which rows/chunks contain drawn IDs, and data adapters to keep changed ranges pending until one of their IDs is drawn, per buffer consumer.
- Previous matrices would follow: an instance entering the frustum is pending like a new ID (previous = current, zero velocity in its first visible frame). Harmless for TRAA (no valid history to reproject off-screen pixels); motion blur loses one frame of blur.
- Needs a measurement of selection-side cost against upload savings before agreeing on it.

## 7. Per-mesh classic draw indices through `instanceColor`

Classic draw indices share one attribute per geometry, uploaded before every draw of meshes that share their geometry. three.js keeps one vertex array object per instanced mesh and binds `object.instanceColor` from the object, not the geometry (`WebGLBindingStates`), so a per-mesh `GLBufferAttribute` of draw indices exposed as `instanceColor` would stay bound to the mesh: uploads only when its selection changes, no geometry attribute and no extra texture binding.

- three.js declares `vec3 instanceColor`, so the buffer must be float (an unsigned-int buffer is bound with `vertexAttribIPointer`, which does not match a float attribute): IDs are exact up to 2^24 and are converted from the `Uint32Array` prefix at upload, one component per slot.
- A non-null `instanceColor` defines `USE_INSTANCING_COLOR` and `USE_COLOR` for every InstancedMesh2 program. The shader reads the ID from the attribute, then declares a local `instanceColor` (the instance color, or white) that shadows it, so the stock color chunks apply instance colors.
- `instanceColor` stops meaning instance colors for code that reads it, and `Object3D.toJSON` serializes it.
- Would remove the geometry accessor, the geometry dispose listener and the clone/`toJSON` handling. Needs a before/after measurement with shared and per-mesh geometries, groups and moving instances (`classic-draw.ts`).

## 8. Float64 BVH boxes

Leaf boxes and bvh.js frustum planes and ray inverse directions are float32 ([bvh](features/bvh.md#structure)), so accurate culling and BVH raycasting are exact only up to their float32 rounding. A `Float64Array` option (`HybridBuilder(true)`) makes boxes, planes and ray directions float64, at twice the node memory; matrices stay float32. Needs a measurement of builds, moves and culling.

## 9. Flat BVH node storage

bvh.js stores each node as an object (`{ box, parent }` plus `left`/`right` added after construction, or `{ box, object, parent }`) holding its own 6-float `Float32Array`, so selection follows two or three pointers per node and its speed depends on where V8 places those objects. A literal's allocation site switches to old-space allocation only after a scavenge in which at least 80% of its objects survive and the new-space target capacity is at least min(maximum capacity, 8 MB) (V8 `src/heap/pretenuring-handler.cc`, `MakePretenureDecision`). Until then nodes are allocated young and the scavenger copies them out of build order.

- In `benchmarks/culling.ts` (200k instances, Chromium 153, WebGLRenderer), 74–75% of the first tree's leaves are allocated young (old-space allocation starts about three quarters of the way into the preorder build). That tree selects in 4.4–4.6 ms; later trees in the same page (0–0.3% young) take 1.8–2.2 ms. A throwaway build first makes every measured tree fast, `--min-semi-space-size=16` makes the first one fast, and `--no-allocation-site-pretenuring` makes every tree slow (5.4–5.7 ms). Node behaves the same way with pretenuring disabled. It is heap placement, not tree quality.
- An application that calls `computeBVH` once after populating gets whatever its allocation history left: in the benchmark page this is the slow case, while a page that only builds trees (no renderer, no mesh) gets a first tree with 1% of its leaves young, and Node gets one with 12%. Rebuilding twice only hides the problem, since it relies on the same heuristic.
- Proposal (bvh.js): preorder typed-array storage. One `Float32Array` (or `Float64Array` with `highPrecision`) of 6 floats per node, an `Int32Array` of links (right child index for internal nodes, with the left child at index + 1; `~object` for leaves), and parent indices for incremental updates. `createFromArray` writes nodes in preorder, so layout no longer depends on the GC. Traversals (`frustumCulling`, `frustumCullingLOD`, ray, box, sphere, closest point) walk indices, and callbacks receive a leaf index.
- A preorder copy of the slow tree (same topology, the same mask test, traversed by module-level functions) selects in 0.7 ms [0.5, 0.8] in the same page, validated against the `Frustum`/`Box3` reference, against 4.4–4.6 ms for the object tree. In a page with a 5 µs timer it takes 0.51 ms against 1.6 ms for pretenured object trees, and it is unaffected by `--no-allocation-site-pretenuring` (0.6 ms). Storage is 28 bytes per node (11.2 MB for 200k leaves), plus 4 bytes per node for parent indices.
- `InstancedBVH` would keep a leaf index per stable ID in an `Int32Array` (-1 for no leaf) instead of `nodes`, write boxes in place at the leaf's offset in `move`, and select through one module-level function over the arrays instead of a per-leaf closure. `InstancedBVH.bvh` and `InstancedBVH.nodes` are public, so the change needs agreement.
- `insert`/`move`/`delete` take node slots from a free list and rotate by rewriting links; preorder locality degrades as leaves relocate (as it does today, with nodes placed wherever the GC puts them) and `computeBVH` restores it. Running out of node slots reallocates the arrays (copied with `set`). Giving the internal-node literal all four fields up front would fix its shape but not where nodes are placed.
- Needs before/after measurements: `culling.ts` on all three backends, `instanced-entity.ts` (BVH construction, stationary and relocating matrix writes, position updates, insertion) and raycasting.

## 11. Instanced attributes converted to per-instance uniforms

`createInstancedMesh2From` rejects custom `InstancedBufferAttribute`s ([conversion](features/conversion.md)): their elements belong to instance `i` of the source, while `InstancedMesh2` draws read vertex attributes by draw slot. Once per-instance uniforms exist, conversion could move each attribute into a uniform of the same name and type (`itemSize` 1–4 to `float`/`vec2`–`vec4`), copying element `i` to ID `i`.

- Shaders read the data as an attribute: the GLSL declaration (`attribute`/`in`) must become the uniform read, and a TSL `instancedBufferAttribute` node must resolve to the uniform node. Both need a defined rewrite contract, or an opt-in option instead of automatic conversion.
- Needs the per-instance uniforms analysis first (schema, packing, GLSL and TSL access).

## 12. Re-initialization of per-instance uniforms

A second `initUniformsPerInstance` throws ([uniforms](features/uniforms.md)). Legacy replaced the texture and lost every value. Allowing it would replace layout and buffer and invalidate the shaders of the owner and its levels.

- Values: reset to zero, or copied for names present in both layouts with the same type (one pass over the active IDs).
- Classic WebGL compiles one more variant per layout; node renderers rebuild the render objects of the mesh and its levels.
- Open: whether a removal (`disposeUniformsPerInstance`) is needed too, and its effect on materials that read the uniforms through the explicit node.

## 14. WebGL scatter costs for slow CPUs

`TextureInstanceData` costs a scatter `n * (2 * itemSize + 8) + 131072` range elements, close to the best choice at full CPU speed (at most about 5 µs lost per buffer per frame on classic WebGL, Chromium 156, NVIDIA, D3D11). With the CPU throttled 4×, packing the records costs more relative to the range upload and the model scatters too often (up to about 110 µs lost); `n * (2 * itemSize + 24) + 131072` loses about 23 µs there but up to about 28 µs at full speed.

- Measured only with CDP CPU throttling on one desktop machine, and not on the fallback with a slow CPU. Needs measurements on real low-end and mobile devices before choosing a trade-off, possibly a record cost chosen at bootstrap.

## 15. Raycast volume of skinned instances and BVH leaves

Skinned raycasting tests the skin culling sphere of each instance ([skinning](features/skinning.md#bounds)), which contains the skin culling box and sticks out of it. So that BVH and linear raycasting report the same hits, `InstancedBVH.readGeometryBounds` builds the leaves of skinned meshes from the cube around that sphere instead of `getCullingBox()`. Leaves are therefore looser than the box that already contains every declared pose, and frustum culling through the BVH, which tests leaves only, selects more instances.

- Measured in `benchmarks/baked-crowd.ts` (10,000 monsters, LOD and shadow levels, `computeBVH`), RTX 3080 Ti, D3D11. On classic WebGL the `near` views draw 37/40 calls against 35/38 with box leaves; the frame-time difference (2.4 against 2.2–2.4 ms) is within noise. Node renderers draw the same number of calls. GPU time was not measured on classic WebGL, and nothing was measured on mobile.
- Option A: raycast the skin culling box of each instance in instance space (slab test, cost close to the sphere test). Leaves come from `getCullingBox()` with no skinned special case, so BVH and linear raycasting test the same volume and agree by construction. Hits are tighter than with the sphere, but the volume is a box, not the requested sphere.
- Option B: keep the sphere and use box leaves. BVH raycasting then misses sphere hits where the ray never crosses the box (a region with no geometry), so BVH hits become a subset of linear hits. Tests would check the subset and that the geometry hits are still contained.
- Option C (current): cube leaves around the sphere, with exact parity and looser culling.
- Writing the enlarged bounds into `geometry.boundingBox`/`boundingSphere` instead of the mesh is not proposed: the geometry is shared by LOD levels, other meshes and three.js objects, `computeBoundingBox()` would discard the enlargement, and captured poses enlarge the bounds after the BVH is built (the BVH already rebuilds when `getCullingBox()` changes).

## 16. Skinning cost per LOD level

Every level skins its vertices the same way. Each of the four influences reads the rows of two baked frames and interpolates them (6 texels), and 6 more while a crossfade runs: 24 texel fetches per vertex, 48 while fading, plus the playback rows. Zero weights are read too. Far levels draw most skinned vertices in large crowds: in one frame of the default view of the baked armies example (10,000 monsters, desktop), levels 3–4 of both armies drew 0.85 M of the 1.13 M skinned triangles. At that size finger motion, steps between baked frames and crossfades are not visible.

- **Fewer influences.** A utility rewrites the skin attributes of a level geometry. Bones are collapsed onto a kept ancestor (fingers onto the hand), either from a map or from their largest displacement over the bake relative to the model size. Duplicate bones are merged, and the N heaviest influences are kept in the first slots and renormalized. The level compiles a variant that reads N influences (6·N fetches). N comes from scanning the geometry once (the last slot with a nonzero weight), so this part needs no API.
- **Nearest frame.** A level can read the nearest baked frame instead of interpolating two: 3 fetches per influence.
- **No crossfade.** A level can show the current clip without fading from the previous one.
- **Lazy fade inputs** (independent of levels, small): every vertex now reads the previous playback row and resolves its frames even when the fade weight is 1. Reading the fade row first and the previous row only when the weight is below 1 saves one fetch and the frame math per vertex.
- Combined, a far level with one influence, the nearest frame and no fade reads 3 frame texels per vertex instead of 24–48.
- Variants: classic WebGL keys skin variants per draw scope (bone count, poses, record texels), and node renderers build a graph per object. Levels already have their own geometry and draw scope, so each option is one more field in both keys.
- Bounds: the skin box already covers every level geometry with its weights as given ([skinning](features/skinning.md#bounds)), so rewritten weights stay conservative once the box is recomputed after the level is added. Raycasting keeps using the owner geometry.
- API: the influence count needs none. Nearest frame and no crossfade need a per-level option (for example on `addLOD`), a public API change to agree on.
- Not proposed: a reduced skeleton with its own bake per level. A kept bone has the same skinning matrix with or without its children, so the reduced bake would hold a subset of the rows of the full one. Remapping the level's `skinIndex` onto the kept bones of the full bake gives the same result without a second texture or a second bake to keep in sync. Per-vertex cost depends on influences and frames, not on bone count. The only possible gain is locality: kept bones contiguous in a smaller frame stride instead of spread over the full frame. If measured worth it, a bone order of the bake that puts the bones kept by far levels first gives the same locality with one texture.
- Not proposed: hardware linear filtering between frames, which needs filterable float32 textures (optional on WebGPU, often missing on mobile; half floats lose translation precision). Also not proposed: switching a mesh to the variant without fade while no instance fades, which adds a pipeline per material and helps only when fades are rare.
- Needs GPU-time measurements before agreeing on it: `benchmarks/baked-crowd.ts` and the armies example, with crossfade on and off and with far levels limited to 1–2 influences, on desktop and on a phone.

## 18. Fade from the dominant pose

An interrupted fade drops the pose being faded out ([baked animation](features/baked-animation.md#playback-record)): `startFade` always moves the current row into the previous one. If the shown pose is `(1 - w)·P + w·C` and a new fade starts from `C`, the pose jumps by `(1 - w)·|P - C|`: 90% of the difference when a hit interrupts a fade that just started (`w ≈ 0.1`). The armies example changes about 2,900 clips per second with 0.25 s fades, so interruptions are frequent.

- Proposal: start the new fade from the row with the larger weight: `C` when `w ≥ 0.5`, otherwise keep `P` in the previous row. The jump is at most `0.5·|P - C|`. CPU only (`startFade`); record layout and shaders unchanged.
- Contract change: "a fade interrupted mid-way drops its previous pose" becomes "keeps the dominant pose"; the existing test changes.
- Not proposed: exact continuity, which needs a third row (two fading poses) and more fetches per vertex while fading.

## 19. Baked clock rebase

The baked clock is a float32 on the GPU: the frame position loses precision as `animationTime` grows (about 1/128 s at 2¹⁶ s, 18 h). Today the application restarts the clock and replays every instance.

- Proposal: `rebaseAnimationTime(origin = animationTime)` subtracts `origin` from the clock and adds `origin · rate` to the phase of every playing row and `origin · weightRate` to every fade row, then uploads the records once (one whole upload). Shown poses are unchanged up to rounding.
- Cost: one pass over the capacity, called rarely by the application (for example every hour of play). Automatic rebasing is not proposed: it would add a hidden whole upload to an arbitrary frame.
- Public API addition; LOD levels share the owner's records and clock, so it is an owner method.

## 20. Baked pose pass

Each skinned vertex resolves its instance's playback and reads 24 texels (48 while fading); every vertex of an instance repeats the same bone math, and shadow passes repeat it again.

- Proposal: an optional pass evaluates, once per drawn instance and frame, the bones of its baked pose (interpolation and fade included) into a pose buffer (compute on WebGPU, render-to-texture on the WebGL paths); vertices then read 12 texels, as captured poses. It stores bone poses per drawn instance, not vertices: `48 · boneCount` bytes per drawn instance (31 MB for 10k instances with 65 bones), written on the GPU without CPU uploads.
- Opt-in per mesh: it pays off with many vertices per instance and shadow passes, and costs memory and a pass with many small instances.
- Needs GPU-time measurements (WebGPU timestamps on `benchmarks/baked-crowd.ts`) showing the per-vertex cost dominating before an API is agreed.

## 21. Layered baked animation

Baked playback shows one clip per instance, or two during a fade or a held blend. A mixer can layer clips: an upper-body attack over a walk (bone mask), or an additive breathing or recoil clip.

- Masked layers: a second playback row with a per-clip bone mask (one weight per bone in the bake), blended per bone instead of per instance. Per vertex: the second row's fetches for every masked influence.
- Additive layers: frames stored relative to a reference pose (`P · R⁻¹`) and composed by matrix product, not a linear blend; bounds must then cover products of frames.
- Large change (record layout, shaders on both paths, bounds); out of scope until a use case needs it.

## 22. One rule for morphed vertex colors with mixed item sizes

Classic WebGL and the node renderers follow their own three.js 0.187.0 renderer for color targets ([morph](features/morph.md#color-targets)), so the configurations draw differently when the `color` attribute and the color targets have different item sizes, or without a `color` attribute: classic decides the alpha by the attribute (`USE_COLOR_ALPHA`), counts RGB targets as alpha 1 (alpha `a · base + Σ wᵢ`: absolute targets pull it towards 1, relative ones raise it above 1) and reads `(0, 0, 0, 1)` for a missing attribute; node renderers decide by the first target, keep the vertex alpha for RGB targets and use white without the attribute.

- The node rule is the one without artifacts. On classic WebGL it needs a replacement of `morphcolor_vertex` with a variant bit for RGBA targets, and, for RGBA targets on an RGB attribute or a missing attribute, a change of `color_vertex`/`color_fragment`, which are not instancing chunks.
- Decide whether instancing should correct three.js here or keep parity with a `Mesh` on each renderer, which the tests check now.

## 23. Selection caches allocated on demand

Every mesh adapter (`InstancedMesh2AdapterBase`) allocates two selection cache entries at construction, one for the main LOD list and one for the shadow list. An entry holds the camera, LOD camera and mesh matrices (84 doubles, 672 bytes) plus keys, versions and counts: about 1 KB per entry, an estimate from its layout, not a heap measurement. Two cases pay for entries they never use:

- LOD level objects: each has its own adapter, but always selects through its owner's cache, so both of its entries stay empty. This waste predates the shadow entry: the single entry before it was empty on levels too.
- Meshes without shadow levels: the shadow entry is used only by selections with a shadow list.

Allocating the main entry on the first `select` of an owner or of a mesh without levels, and the shadow entry on the first selection with a shadow list, would make a mesh without shadow levels cost what it did with one entry, and level objects cost less than before. `select` would check for `null` before reading an entry. The cost is constant per mesh, independent of the instance count, so it matters only for scenes with many meshes or many levels; measure the heap of such a scene before and after.

## 24. Shared look for the whole example gallery

The README examples (`bvh-culling`, `shadow-lod`, `sorting`, `skeleton`, `growth`, `multimaterial-tree`, `visibility`, `uniforms`, `trees`) use `examples/shared/look.ts`: ACES tone mapping, an `OUTDOOR` or `STUDIO` atmosphere (sky dome, matching fog, warm sun and cool hemisphere fill) and a five-color palette. The other examples still use flat clear colors, ambient light and `MeshNormalMaterial` or random HSL colors.

- Apply the same atmospheres and palette to each remaining example, keeping its instance count, per-frame work and text accurate. Examples that still draw cubes or other near-trivial geometry move to geometry that justifies culling (rocks, icospheres, torus knots, the packed models), within the default budget of about one million triangles per frame.
- `baked-armies` has its own scenery with the same outdoor colors; it could use `look.ts` too, but its hero image would have to be regenerated.
- Open question: make tone mapping a default of `runExample` once every example is adjusted, instead of an opt-in per example.

## 25. Triangle budget of the growth example

`growth` grows to 1,000,000 instances by default (up to 2,000,000), so with every instance in view it draws 8 M triangles per frame with its 8-triangle shards (12 M with the boxes it used before), well above the default budget of about one million triangles per frame for examples that must also run on mobile. Options: lower the default maximum to 100,000 and keep 1,000,000 and 2,000,000 as explicit choices, or keep the population and draw a cheaper level beyond a distance. The first keeps the example about buffer growth only; the second adds LOD to an example that is not about it.

## 26. Vertex frames for skeletal bakes

A mesh or LOD level playing a `SkeletalAnimationBake` could read vertex frames instead of skinning: per drawn geometry, the library skins every vertex once per baked frame on the CPU and stores positions and normals in the [morph vertex frame](features/morph-animation.md#vertex-frames) layout. A vertex then reads 4 texels (8 while fading) instead of 24 (48), whatever the influence count; records, clock, clips and playback API stay those of the skeletal bake.

- API: a per-mesh `vertexFrames` setting, also a `LODLevelOptions` field, so near levels keep skinning and far levels read frames; `SkeletalAnimationBake.getVertexFramesByteLength(geometry)`. A separate bake class built from a `SkinnedMesh` is not proposed: it duplicates the clip API and cannot mix both paths across levels.
- Frames: `Σ wᵢ Pᵢ · bindMatrix · p` per vertex in the order of `src/utils/skinBounds.ts`, `bindMatrixInverse` applied per draw (bind modes and moving parents unchanged), shared by meshes with the same geometry and bind matrix. Bounds and raycasting unchanged. Open: captured poses (bind pose, or the skinning branch kept for them), morph targets of skinned geometries (base positions only), a tangent slot.
- Why it is not done: on a desktop GPU the fetch count is not the cost. In `benchmarks/vertex-shading.ts` (25 M vertices, the same clip length and phases) `skin-baked` costs 2–4% more than `transform-lit`, which bounds the gain; `morph-baked`, the shader path vertex frames would use, is 13% slower than `skin-baked` on classic WebGL and 4% faster on WebGPU; crossfades cost the same in both, so the shared playback code dominates them. Memory: bones × frames shared by every geometry, against vertices × frames per level: for a 7,000-vertex level and the 63 s of the Universal Animation Library, about 6 MB against about 430 MB (215 MB with `'half'`), beyond the 2048 × 2048 texel limit (about 10 s for that geometry).
- Agree on it only if a mobile or tiled GPU shows a far level with one influence and the nearest frame ([skinning levels](features/skinning-levels.md)) clearly slower than `morph-baked-half`; the existing cases measure that without a prototype.

## 27. Vertex frames shared by geometries with the same vertices

`MorphAnimationBake` keeps its vertex frames per `BufferGeometry` (a `WeakMap` in `src/core/MorphAnimationBake.ts`): every LOD and shadow level geometry gets its own texture and its own CPU copy, also when the levels share their vertex attributes and differ only in the index, as simplifiers produce them (`@three.ez/simplify-geometry`, meshoptimizer `simplify`) and as [skinning levels](features/skinning-levels.md) recommend.

- Proposal: key the vertex frames by the data that defines them instead of the geometry object: the position, normal and color target attributes, the vertex count and `morphTargetsRelative`. Geometries with the same attribute objects share one `VertexFrames`, so one texture and one CPU copy. Rows are addressed by vertex index, which is the same in every geometry of the group, so the shaders do not change.
- Memory: the frames of the full vertex set once. In `examples/flag-field/` the three levels take 2.61, 0.75 and 0.23 MB with `'half'` (3.59 MB), against 2.61 MB shared; levels compacted to 50%, 25% and 12% of the vertices take 1.87 times the full level in total, against once shared. Levels that keep every vertex pay for unused vertex attributes in their buffers, not for vertex shader work, since only indexed vertices are shaded.
- Contract changes: `getVertexFramesByteLength` reports the shared bytes for each geometry of a group; `geometry.dispose()` releases the frames only when the last geometry of the group is disposed; a change of the target lists, vertex count or relative flag of one geometry moves it out of the group and builds its own frames at the next read; frame bounds and the culling bounds of the owner are unchanged.
- On classic WebGL three.js still builds its own morph target texture per geometry, so the saving applies to the vertex frames only.
- Not proposed: one atlas texture per bake for every geometry, which saves no memory, only texture bindings.
- Measure the memory of the example with index-only levels before agreeing on it; no GPU-time change is expected.

## 28. Opaque and transparent instances in one mesh

Per-instance opacity blends only when the material is transparent ([color](features/color.md)), so a mostly opaque population with a few fading instances (occluders faded toward a target, objects fading in or out) must make the whole mesh transparent: every instance is drawn back to front with blending, without early depth rejection. With 10,000 boxes filling the view, with shadows, on WebGPU, this costs about three times the GPU time of the same mesh opaque and sorted front to back. The workaround is two meshes with the same instances and `setVisibilityAt` routing each instance to one of them: duplicated data and a culling traversal of every ID per mesh, a layout that two three.js `InstancedMesh` can imitate.

- Existing alternative: `material.alphaHash` on an opaque material. Instance opacity is applied before the alpha hash, so one mesh dithers its fading instances in the opaque pass, sorted front to back, at about the cost of the plain opaque mesh. The fade is a stochastic stipple instead of a smooth blend; the proposal matters where a smooth fade is wanted.
- Goal: one mesh draws its instances at opacity 1 in the opaque pass, front to back, casting shadows, and those below 1 in the transparent pass with a transparent variant of the material, back to front. Same data, one selection run, no data movement when an instance changes group.
- Candidate: the LOD machinery. Level objects already share the owner's matrices and colors, are filled by one selection run, have their own material and a back-to-front order when transparent ([lod](features/lod.md), [sorting](features/sorting.md)); a level chosen by opacity instead of distance would carry the translucent instances.
- Open questions: public API (an explicit transparent material, or an automatic split of an opaque material when some opacity is below 1); whether translucent instances cast shadows; interaction with real LOD levels, material arrays, `scene.overrideMaterial`, raycasting and multiple cameras; cost of the split in the selection loop on the three configurations.

## 29. Suspected defects to verify

Found by reading the code, never reproduced. Each needs a regression test that fails before it is fixed, or is dropped if the test passes.

- **Geometry clones on classic WebGL**: `GLDrawIndexAttribute.clone()` (`src/renderers/webgl/GLDrawIndices.ts`) returns itself, so a clone of a geometry drawn by an `InstancedMesh2` shares the draw-index attribute. If an ordinary `Mesh` draws the clone and the clone is disposed, three.js deletes the GL buffer the original geometry still uses. Repro: clone the geometry, draw it with a `Mesh`, `clone.dispose()`, draw the `InstancedMesh2` again.
- **Geometry utilities on classic WebGL**: `toNonIndexed()`, `BufferGeometryUtils.mergeGeometries` and other code that reads `attribute.array` may throw on the `ezim2Id` `GLBufferAttribute` of a geometry drawn by an `InstancedMesh2`. Either document it or keep the attribute out of what these utilities see.
- **`ArrayCamera` on native WebGPU**: three.js 0.187.0 draws every sub-camera of an `ArrayCamera` with one render object, so selection runs once with the `ArrayCamera` frustum and one draw-index buffer per call depth. Check that a user `ArrayCamera` (not XR) does not cull instances visible only in one sub-camera.
- **Draw-index buffer leak**: `GLDrawIndexAttributes.restore` creates a new GL buffer on geometry disposal without deleting the old one when three.js never registered the attribute (geometry disposed before its first draw).
- **Half floats**: `roundToHalf` (`src/utils/halfFloat.ts`) lets `NaN` through its range check (`Math.abs(NaN) > 65504` is false); only reachable from mixer sampling in `SkeletalAnimationBake.addClip`.

## 30. Array overload for `removeInstances`

`removeInstances(...ids)` takes rest parameters, so `mesh.removeInstances(...ids)` with a very large array can overflow the call stack. An overload taking an array (or a typed array) of IDs would avoid the spread; open: whether the variadic form stays, and how the two signatures are told apart without a check in the loop.

## 31. Entity data in `clone()`

`clone()` and `copy()` do not copy entity `userData` or properties added to entities ([serialization](features/serialization.md)). Options: a deep copy with `structuredClone`, which fails on functions and three.js objects, or a copy by reference, which shares mutable objects between source and clone. Decide in a later version; the current behavior is documented.

## Rejected

- Using one mesh with several renderers at the same time.

- Backend-independent padded CPU layout of the texture backends for every backend: penalizes native WebGPU.
- Classic draw indices in a per-mesh texture read at `gl_InstanceID`: measured faster only when many meshes share a static geometry (the shared attribute uploads on every draw), and slower with a geometry per mesh, material groups and moving instances, because each draw binds one more texture and `texSubImage2D` of the prefix costs more than `bufferSubData`.
- Widening WebGPU ranges between 2 and 4 MiB to 4 MiB, so Chromium copies them in parallel: it tunes uploads to one browser's `writeBuffer` threshold and uploads up to twice the data where every write is synchronous. The behavior is documented instead ([data buffers](features/data-buffers.md#large-ranges-on-chromium)).
- Releasing the `Uint16Array` of a half-float bake texture after upload (`texture.onUpdate`): it saves only CPU memory (8 of 24 bytes per texel; the GPU texture is RGBA16F either way), while a lost WebGL context or a second renderer would re-upload missing data.
- Compensating the bvh.js margin rounding in accurate culling (removing `margin` minus half an ulp of each fat coordinate): it costs a pass over the six coordinates per leaf and frame, while the float32 frustum planes keep an error of the same size.
- Instanced vertex attribute for WebGPU draw indices: replacing it on growth needs a render-object rebuild (`RenderObject.getAttributes` caches node attributes) and uses a vertex buffer slot; storage buffers are swapped without rebuilds.
- Model-view-projection matrix composed on the CPU for `InstancedMesh2` builds (overriding `NodeMaterial.setupModelViewProjection`): it removes one `mat4 × vec4` per vertex only when no other node reads `positionView`, measured between 2.3% faster and 1.1% slower on vertex-heavy cases, and it would duplicate what `cameraProjectionMatrix` handles (`ArrayCamera` and XR sub-cameras, reversed depth).
