# Architecture

Architectural contracts of the rewrite and the three.js 0.187.0 behavior they rely on. Feature requirements are in [FEATURES.md](FEATURES.md) and [`features/`](features/); working rules are in [AGENTS.md](../AGENTS.md). The code and its tests are the reference for how each piece works; this document says what must stay true and why.

## 1. Direction

One renderer-independent `InstancedMesh2`, composed of CPU data/lifecycle, selection, renderer integration, GPU storage strategies and optional extensions. The mesh is never duplicated per backend, and GPU resources are never its instance-data API.

| Configuration | Integration | Data storage | Draw indices |
| --- | --- | --- | --- |
| `WebGLRenderer` | Classic WebGL / GLSL | Float texture | Instanced attribute per geometry, uploaded per draw |
| `WebGPURenderer`, actual WebGPU | Node / TSL | Storage buffer | Storage buffer |
| `WebGPURenderer` WebGL2 fallback (incl. `forceWebGL`) | Node / TSL | Float texture | Instanced attribute |

Each configuration is verified independently: fallback success never certifies WebGPU.

| Location | Responsibility |
| --- | --- |
| `src/core/`, `src/features/` | CPU buffers, lifecycle, queries, selection, sorting; `features/` holds the methods added to or overridden on `InstancedMesh2` |
| `src/functions/` | Public free functions: conversion, skin influence reduction |
| `src/install/` | The only code that changes three.js: bootstrap and installation lifetime, patches. `ActiveInstallation.ts` imports no patch, so `src/core/` reads the context without an import cycle |
| `src/renderers/` | Per-configuration renderer contexts (adapter factories), mesh and buffer adapters, uploads, classic draw scopes and GLSL injection. Never patches three.js |
| `src/nodes/` | TSL access |

Inside `src/install/` and `src/renderers/`, a folder's name states which configurations its code serves; code serving all three stays at the root of the area. A file goes in the folder that matches exactly the configurations that use it: code used by one more configuration moves to the shared folder, never into a sibling's folder. A folder is created only when it has a file.

| Folder | `WebGLRenderer` | Actual WebGPU | WebGL2 fallback |
| --- | :-: | :-: | :-: |
| root | ✓ | ✓ | ✓ |
| `webgl/` | ✓ | | |
| `webgl-shared/` (the WebGL2 context, shared by both renderers) | ✓ | | ✓ |
| `node/` (the `WebGPURenderer` node system, both backends) | | ✓ | ✓ |
| `webgpu/` | | ✓ | |
| `webgl-fallback/` | | | ✓ |

`src/renderers/adapters/` is grouped by role instead (`buffer/`, `mesh/`); each adapter's file name states its configurations. `src/nodes/` is a `node` area by nature: all of it serves both `WebGPURenderer` backends. `src/core/`, `src/features/`, `src/functions/` and `src/utils/` serve all three configurations and are not split by configuration.

## 2. Installation

Call `prepareInstancedRenderer(renderer)` before constructing, compiling or rendering meshes. Installation is synchronous: a `WebGPURenderer` must already be initialized (`await renderer.init()`), because its backend (native or WebGL2 fallback) and its node manager exist only after `init()`. Renderer detection lives only here and reads three.js flags, never `instanceof`; any other renderer or backend is rejected. Preparation, in order:

1. `WebGPURenderer` only: rejects a renderer whose `hasInitialized()` is false, validates the private fields read outside patches (`_precompilationState`, `_callDepth`) and selects the backend, all before any patch. Public API is not validated: a missing patched method fails its patch.
2. Patches `renderer.dispose`, so that disposing the renderer uninstalls.
3. Installs every other patch, including the color-mask tracker of the WebGL2 context ([§4](#synchronization)), then creates and publishes the context. If a patch fails, the patches already installed are restored and no installation remains.

One active renderer per loaded library module:

- The context is module-scoped, never on `globalThis`. Multiple package copies are not a supported way to run concurrent renderers.
- Preparing the same renderer again does nothing; a different renderer is rejected while an installation exists. Construction before preparation or after uninstall fails explicitly. Incompatible initialization/compilation order fails instead of repairing compiled resources.
- `uninstallInstancedRenderer()` (also called by renderer `dispose()`, which reports its failure on the console) deactivates the context so old adapters throw, restores the patches, releases the GPU resources the context owns and removes the installation; without an installation it does nothing. It never disposes the renderer, geometries, materials or mesh resources, and meshes are not migrated. A failed uninstall throws and keeps the inactive installation: preparation is rejected until a repeated uninstall succeeds, and the context is released only after the patches are restored.

### Method patching

- Wrappers are installed directly, with no intermediate dispatch, as own data properties with the attributes of the original. Patching the same key again chains wrappers. A patched getter (`patchAccessor`) keeps the enumerability and configurability of the original.
- Restoration runs in reverse order and redefines keys instead of deleting them (deleting degrades object shapes). A key replaced by someone else after patching keeps the replacement; wrappers captured by third parties keep running after uninstall.
- Patches have no import side effects.

### Patches and the three.js behavior they rely on

- `ShadowNode.prototype.updateShadow` records the camera of the draw receiving each shadow map, the LOD camera of the nested shadow draws. `PointShadowNode` and CSM cascades inherit it; `TileShadowNode` overrides it and is not covered.
- `NodeMaterial.setupObserver` sets `hasNode` for InstancedMesh2 observers: `needsRefresh` then requests a full refresh before `equals`, so pass-dependent selection is never skipped.
- `NodeMaterial.setupPosition` registers the per-draw hook ([§4](#mesh-adapters)) and composes morphing, skinning, displacement and the instance transform in three.js order ([§5](#5-node-compilation)).
- `NodeMaterial.setupDiffuseColor` multiplies the instance opacity into `opacityNode` around the original setup, so it applies before the alpha test and opaque materials still output alpha 1 ([color](features/color.md)).
- `MaterialReferenceNode.setup` reads the per-instance uniform with the property name of the drawn material ([uniforms](features/uniforms.md)). Build time only.
- `NodeManager.getForRenderCacheKey` appends the mesh identity: three.js adds `object.uuid` only for `isInstancedMesh || count > 1`, so meshes would otherwise share node-builder state. three.js asks it once per render object, when it builds the graph (and again while disposing it), so the wrapper also records the live render objects of each mesh (`RenderObjectRegistry`), which invalidation disposes ([§4](#mesh-adapters)). Render-object lookup is not patched, so other objects pay no per-draw cost.
- Classic WebGL: the `InstancedMesh2` prototype integration and serialization ([§6](#6-classic-webgl)), and `colorMask` of the context ([§4](#synchronization)).

## 3. CPU core

- `draw slot -> stable ID -> data`. Culling, sorting and LOD reorder IDs, never authoritative channels ([lifecycle](features/lifecycle.md)).
- Lifecycle, transforms, spatial queries, dirty tracking and selection are renderer-independent. Scratch ownership is safe for nested queries and passes.
- Instance-space data never depends on the mesh world matrix: a vertex lands at `matrixWorld · instanceMatrix · (instance-space vertex)`. Skinning is always detached: `bindMatrix` and `bindMatrixInverse = bindMatrix⁻¹` are mesh state set by `initSkeleton`, and `updateMatrixWorld` is not overridden ([skinning](features/skinning.md#model)). Moving the mesh therefore never changes culling bounds, the BVH or the bind uploads of classic WebGL.

### Selection

- Linear per-instance sphere test, or BVH traversal when `bvh` is set ([bvh](features/bvh.md#selection)). The loop keeps the instance sphere and the frustum planes in locals and never writes to three.js math objects: three.js on native WebGPU stores `undefined` into a `Vector3` on the first frame, after which every `Vector3` write in the page allocates.
- Whole-mesh rejection (`frustumCulled`) runs first against the mesh bounding sphere. As in three.js, the application keeps it valid ([bounds](features/bounds.md#maintenance)): a missing sphere is computed once, lifecycle and matrix writes never update it.
- Every run rewrites the index prefix and uploads it whole. It is not compared with the previous result: the check costs as much as the upload and gets complex once draws are sorted.
- With `autoFrustumCulling = false` the existing selection is kept and nothing uploads (except classic meshes sharing a geometry, [§6](#draw-indices)). With `perObjectFrustumCulled = false` selection takes every available ID without frustum test or `onFrustumEnter`.
- With LOD levels, one selection of the owner fills the prefix of every level ([lod](features/lod.md)). Sorting runs after selection, per drawn mesh, outside shadow passes ([sorting](features/sorting.md)).

### `InstanceBuffer` and `DrawIndexBuffer`

- `InstanceBuffer` holds per-ID 32-bit float data (matrices, colors, bones, morph weights, uniforms, previous matrices) in a `Float32Array`; `DrawIndexBuffer` holds the draw-index prefix of one mesh. Both require a ready renderer context, also when empty, and create their adapter through it.
- Mesh capacity is logical (capped by `maxCapacity`); data-buffer capacity is physical, rounded up by the adapter for padding, which never adds usable IDs.
- Resizing preserves the retained prefix, keeps old array references valid and leaves state intact on failure. Reused IDs, padding included, are reinitialized by the lifecycle.
- Changes since the last upload are tracked by `InstanceChanges`: a range that always covers every change, and a list of changed IDs kept only while scattering them can still cost less than the whole buffer. At upload the buffer picks the cheaper of a scatter of the listed IDs and the range; costs are stated by each adapter as `ScatterCosts` ([data buffers](features/data-buffers.md#costs)). Marks copy no values, so writes may follow the mark. Changes marked during an upload stay pending.
- With `partialUpdate = false` nothing is listed and any change uploads the whole buffer once.

## 4. Storage strategies

Storage owns packing, GPU allocation and growth, uploads, ID-based shader access and disposal. CPU and GPU resources share the same array.

| Configuration | `InstanceDataAdapter` | `DrawIndexAdapter` |
| --- | --- | --- |
| `WebGLRenderer` | `TextureInstanceData` | `GLDrawIndices` (shared attribute per geometry) |
| WebGPU | `StorageInstanceData` | `StorageDrawIndices` (one buffer per renderer call depth) |
| WebGL2 fallback | `TextureInstanceData` | `AttributeDrawIndices` |

- One adapter per buffer, so meshes sharing a buffer share its synchronization state.
- Textures hold a power of two of IDs per row, `p` texels each (`p` = item size / 4), so an ID never crosses a row and shaders find its first texel with a shift and a mask instead of an integer division: the power of two closest below a square texture, doubled while the rows exceed the maximum texture size. The data stays linear (ID `i` starts at texel `i·p`), so range uploads and array copies do not depend on the layout, while the layout depends on the capacity and not only on the array length: `InstanceDataAdapter.resize(capacity)` receives it. Classic shaders derive the shift from the texture width (the exponent of `float(width / p)`); the fallback reads it from a uniform of the adapter, set on resize. Growth fails with `RangeError` when `p` times the IDs per row exceeds the maximum texture size, so for `p` not a power of two the largest capacity is lower than with a square texture, by less than half (a quarter for matrices).
- Data is 32-bit float only. Instance matrices are stored as their three affine rows (`m00 m01 m02 tx`, `m10 m11 m12 ty`, `m20 m21 m22 tz`): 12 floats, three texels or three `vec4` per ID, the layout of bone poses. The fourth row is always `0 0 0 1`: `setMatrixAt` ignores the fourth row of its input (only TRS transforms are supported) and `getMatrixAt` writes `0 0 0 1`. Every CPU and shader reader uses the rows directly; none divides by `w`.
- Allocations beyond `maxTextureSize` or `maxStorageBufferBindingSize` throw `RangeError` before any change.
- An empty buffer uses a shared placeholder resource instead of a zero-sized one, so shader access never depends on emptiness. A new or resized resource is uploaded whole on first use.
- WebGPU writes buffers on the queue timeline, so a write reaches every command buffer submitted after it, and a render submits only after its nested renders. `StorageDrawIndices` therefore keeps one buffer per `renderer._callDepth`: a nested pass never overwrites indices an enclosing pass has not submitted. Within one render, a draw consuming the other direction of a sorted prefix reads it reversed through object-group uniforms instead of a second buffer.

### Synchronization

- No installation-wide controller or backend upload patch: each data buffer records its uploaded version, each draw-index adapter its prepared version. Unchanged data never uploads or reallocates.
- While the GPU resource does not exist, adapters set `needsUpdate` and three.js uploads the whole array on creation.
- Every texture update goes through the upload strategy, not `needsUpdate`: classic WebGL uploads a texture only when it refreshes material uniforms, which a second mesh drawn with the same material in the same render does not.
- Storage scatters write the packed records and run one compute dispatch. The item size is a WGSL `override` of the scatter kernel, so the kernel divides only by a constant: each item size gets its own pipeline, created at its first scatter and kept until the context is disposed, and every pipeline shares one bind group layout. Texture scatters (`GLScatter`) draw one point per value into the data texture. Values never cross shader stages as varyings (ANGLE on D3D11 alters infinities, negative zero and denormals there), so scattered values are bit-exact. Scatters need `EXT_color_buffer_float`; without it they warn once and upload the range. Texture scatters whose records exceed the staging texture (1024 × `MAX_TEXTURE_SIZE` texels) upload the range too.
- The texture scatter saves and restores through raw GL calls every state it touches, so three.js state caches stay valid. Chromium answers these reads from a client-side cache, the delete status of the current program included (a program deleted while current is not restored); `isProgram` would wait for the GPU process (0.4–2.4 ms per scatter, unbounded when the GPU is behind) and is never called. The exception is `COLOR_WRITEMASK`, which waits for the GPU process (0.1–0.2 ms) and which three.js does not expose (`MaskPass` also locks it): preparation reads it once and wraps the context's `colorMask` to track it.
- Draw indices have no change log: each selection and sort bumps the version, and the selected prefix is uploaded whole. The fallback submits it through `backend.updateAttribute` right away (checking `backend.has`, because `get` would register the attribute and the backend would skip creating it): three.js uploads vertex attributes before node updates and at most once per `info.render.calls`, which nested renders advance without restoring.

### Mesh adapters

Each mesh owns an adapter from the context; native WebGPU and the fallback share `NodeInstancedMesh2Adapter`. All adapters run two phases per draw:

1. `prepareSelection`: selects (or reuses the cache), then sorts. The only phase that checks that the installation is active. A cache entry is reused while camera, its matrices, the mesh world matrix, geometry and bounds, `onFrustumEnter`, the matrix version, `_selectionVersion` and the index version of every prefix it wrote are unchanged; with `onFrustumEnter` the render call must match too, so callback results are recomputed by every render. A sort of a prefix the entry wrote keeps it valid. The owner (or a mesh without levels) keeps one entry for the main LOD list and one for the shadow list, so the order of passes does not matter: a shadow map rendered between two main draws (node renderers render it nested in the first receiving draw) leaves the main entry valid, and a reused entry restores the level counts it wrote, zeroing the other level objects. A selection increments the index versions of the level objects of its list only. Shadow passes without a shadow list, and lists sharing a level object, rewrite prefixes of the other entry and select at every switch; each point-light face selects again.
2. `prepareDraw`: uploads pending buffer changes without selecting again.

- The draw hooks are `InstancedMesh2` class methods, never patched. Node renderers in three.js 0.187.0 call `onBeforeRender`/`onAfterRender` (also for shadow maps and `compileAsync`) and never `onBeforeShadow`. The node `beforeRender` checks the skin influence count, because it runs before the render object lookup and can still rebuild this very draw. A per-instance hook that does not call the class method bypasses the adapter.
- `invalidateShader()` reports a structural change of shader inputs; node adapters dispose the mesh's recorded render objects so they rebuild, classic WebGL needs nothing because each draw scope picks its variant. Invalidation never dispatches the mesh's `dispose` event, which belongs to `dispose()` and to application listeners; a recorded render object three.js disposed already (it no longer listens to that event) is skipped, since disposing it again would remove its replacement from the render-object cache.
- Node renderers run selection, `prepareDraw` and history preparation in one TSL `OnObjectUpdate`, registered first in the graph, so per-object uniforms read the state that `onFrustumEnter` leaves. It runs in `nodes.updateForRender`: after `nodes.updateBefore`, where three.js renders shadow maps nested in the first receiving draw, and before bindings upload, so every draw, nested or not, uses its own camera's selection. The render call is `NodeFrame.renderId`. `compileAsync` (`_precompilationState !== null`) selects and prepares too, without history.

## 5. Node compilation

- Adapters provide TSL access to data and draw indices. A data adapter's item reader resolves the address of one ID once (on textures its texel, from a shift and a mask) and reads its `vec4` rows from there, as the classic shader resolves one texel and fetches the next ones. The instance transform reads the three rows of the drawn ID once and applies them with one dot product per row, as the skinning transform applies bone rows (normals: divided by the squared column lengths, as three.js `transformNormal`; tangents: by the upper 3x3, as the classic `defaultnormal_vertex` chunk, which three.js node instancing does not do). Classic WebGL never uses these nodes.
- Data textures (instance data on the fallback, skeletal and vertex frames, morph targets) are read through `dataTextureNode` (`src/nodes/DataTextureNode.ts`), a `TextureNode` whose loads emit only `texelFetch`/`textureLoad`. three.js multiplies the coordinates of a texture created without UV by its texture matrix (`updateMatrix`, inherited by `load`) and, on the WebGL backend, flips the row of every texture that may need it behind a per-object uniform; data textures need neither, and both add per-object uniform updates on the CPU. The subclass ignores `setUpdateMatrix` and returns the coordinates from `setupUV`, as three.js `Texture3DNode` and `CubeTextureNode` override them; `clone` keeps the class, so every `load` inherits it.
- The stable ID is read from the draw index once per build, into a variable of the main vertex flow shared by morphing, skinning and the transform. The instance nodes are plain functions that add to the stack of `setupPosition`: three.js 0.187.0 generates each `Fn` body as a block of its own and declares the variable again inside it. Builds of meshes with instance colors or per-instance uniforms also assign it to the varying property `ezim2Id` before the original `setupPosition`, whose displacement reads `displacementScale` and `displacementBias` through material references that per-instance uniforms replace; colors and uniforms read it in any stage after that assignment, also in vertex varyings, which three.js builds apart from the main flow and where shared nodes would read the draw index again. The varying is a `uint` on WebGPU and, on the fallback, an interpolated float rounded back (`+ 0.5`): the WebGL node builder makes integer varyings `flat`, which ANGLE emulates on D3D11 at a large GPU cost.
- The instance color is a vertex varying created by the `setupDiffuseColor` patch, so builds that do not apply the diffuse color (depth, `MeshNormalNodeMaterial`) never read it, as classic materials without `color_fragment`.
- Builds of `InstancedMesh2` use model-view and normal-view matrices composed on the CPU per object and camera (three.js `highpModelViewMatrix` and `highpModelNormalViewMatrix`, the matrices of `renderer.highPrecision`): the `setupPosition` patch sets them in the build context unless the renderer or the material context already sets them. The default `cameraViewMatrix * modelWorldMatrix` is a `mat4` product per vertex, and the normal would need two matrices. Other objects keep the renderer's setting.
- Graphs do not depend on resource identity: a resize assigns the new resource to the existing node, and three.js rebuilds only the bind group. WGSL storage arrays are runtime-sized, so capacity never changes shader code.
- Graph inputs change, and the mesh's render objects are disposed, only on creation of the color, pose or morph-weight buffer, a new or removed animation bake or crossfade setting, an `interpolateFrames` change, a new skin influence count, or replacement of a fallback draw-index attribute (cached by render objects as a vertex attribute).
- `setupPosition` runs the original setup without `positionNode`, without the geometry's morph attributes for morphed draws (so three.js does not apply the mesh-level weights) and without `displacementMap` for morphed or skinned draws, then applies instance morphing (weights, or the vertex frames of a morph bake), skinning (captured poses, or the frames of a skeletal bake), displacement, the instance transform and `positionNode`.

### Previous-frame matrices

- Exist only when the node builder needs previous data (velocity: TRAA/TAAU, motion blur, temporal reprojection). Classic WebGL has no velocity pipeline. One `InstanceMatrixHistory` per source matrix buffer, released with its last consumer, never disposing the source.
- The previous array mirrors every upload of the source and is uploaded only at the first draw of the next frame (`NodeFrame.frameId`), so during a frame it holds the matrices drawn at the end of the previous one, for every pass and camera. Unchanged frames upload nothing; one frame after the last change uploads once more so velocities return to zero.
- A new or reused ID gets zero velocity on its first draw, even within a frame; survivors keep their history. A source resize keeps IDs.

## 6. Classic WebGL

Preparation sets on the `InstancedMesh2` prototype (restored on uninstall; instances get no own properties) `isInstancedMesh = true`, so three.js draws `count` instances with one vertex array object per mesh; an `instanceMatrix` getter that returns the draw-index attribute of the mesh ([draw indices](#draw-indices)), never bound as a matrix because the shader shadows `instanceMatrix`; `morphTexture` set to `null`. The flag would make `Object3D.toJSON` write an `InstancedMesh`, so the installation also wraps `toJSON` of the mesh ([serialization](features/serialization.md#renderer-independence)). After uninstall a draw of an old mesh throws.

- three.js deletes the buffer of `instanceMatrix` when an instanced mesh dispatches `dispose`. The installation wraps `InstancedMesh2.prototype.dispose` so that `instanceMatrix` returns an empty placeholder while that mesh is disposed, and the shared draw indices survive. The flag is per mesh (its draw-index adapter; each LOD level sets its own): a render inside a `dispose` listener registers the draw indices of every other mesh, since a vertex array object built without them would never be rebuilt (three.js compares attributes by identity, not registration).
- The first preparation also defines an inert `instanceMatrix` (the empty placeholder) and `instanceColor = null` on the prototype, which uninstall leaves in place: three.js keeps its `dispose` listener on every mesh it drew and reads both fields when the mesh is disposed after uninstall.

### Draws

- `onBeforeRender` and `onBeforeShadow` (with the main camera as LOD camera) select, upload and open the draw scope for the effective material: group material, `scene.overrideMaterial`, custom depth or distance material, or the shadow map's depth material. The after-hooks close it. Double-sided transparent passes and transmission draw inside the open scope.
- The render call is `info.render.frame`, which every `render()` advances and its shadow maps share.

### Draw indices

- One shared, reference-counted `GLBufferAttribute` per geometry carries the draw indices of every `InstancedMesh2` drawing it. three.js registers objects once per frame, before the draw hooks, so each draw uploads its prefix with `bufferSubData` right before drawing; meshes sharing a geometry therefore upload on every draw.
- The attribute is a non-enumerable property `ezim2Id` of `geometry.attributes`. three.js 0.187.0 binds program attributes by name (`WebGLBindingStates`), but registers buffers only for the attributes it enumerates and for `instanceMatrix`/`instanceColor` of instanced meshes (`WebGLObjects`): it registers ours through the `instanceMatrix` getter. Everything that enumerates attributes never sees it: `BufferGeometry` copies, clones and JSON, geometry disposal (which therefore keeps the buffer object), `toNonIndexed`, `BufferGeometryUtils`, exporters and application code.
- A drawn geometry loses the property when its `attributes` object is replaced (`copy` into it, an assignment) or when the application deletes or sets `ezim2Id`. Each draw of at least one instance defines it again in the draw hook, when `geometry.attributes` does not hold it: after three.js registered the attribute, before it binds by name. three.js compares bound attributes by identity, so a vertex array object set up without it, by a draw of no instances, is set up again at the next draw. On a drawn geometry the name belongs to the library: an attribute the application stores under it is replaced at the next draw.
- Growth reallocates the same buffer object, so vertex array objects stay valid.
- References count every mesh drawing the geometry, disposed ones included; the attribute leaves the geometry with the last one (a geometry change, or a removed LOD level, which is detached since it is never drawn again). Disposal only empties the storage of the same buffer object when no active mesh is left: an attribute added in a draw hook would miss the registration of that frame, so a disposed mesh drawn again reuses the registered one and grows its storage.

### Draw scope

- Programs and uniforms live in material properties, and `needsProgramChange` ignores `customProgramCacheKey`, so each draw uses private properties per (material, shader variant). Variants share the base `programs` map, so `material.dispose()` releases them through three.js.
- The composed `onBeforeCompile` calls the user's hook, then injects instancing; `customProgramCacheKey` prefixes the variant to the user's key. `material.defines` is never changed. Raw shader materials are drawn without a scope.
- three.js uploads material uniforms only when the program or material changes, so each draw binds the data textures to the units the current program assigned. A texture without a GPU resource forces a full uniform refresh, which initializes it.
- A scope left open by an exception closes when the next opens; a render inside `material.onBeforeRender` is not supported.

### Shader

`onBeforeCompile` injection never changes `ShaderChunk`. A local `mat4 instanceMatrix`, rebuilt from the three affine rows of the drawn ID, shadows the attribute three.js declares for `USE_INSTANCING`, so the stock chunks apply the instance transform. Colors multiply `diffuseColor` after `color_fragment`, before the alpha test, as three.js batching colors do; materials without the chunk ignore them. Per-instance uniforms shadow the material uniform with the same name ([uniforms](features/uniforms.md)). Library identifiers use the `ezim2` prefix, which uniform names may not use.

## 7. Selection and GPU culling

- Selection is per camera/pass, with independent main/shadow LOD and the effective sorting material. Invalidate on view, projection, data or configuration change, including reused point-light cameras across cube faces (frame + camera identity is not enough). Respect each backend's clip-space/depth convention (`camera.coordinateSystem`, `camera.reversedDepth`).
- CPU selection is supported on every backend. A future selection boundary may carry GPU-resident IDs and indirect arguments without forced readback. Native-WebGPU compute culling needs full capability/scheduling proof; unsupported requests fail visibly. Before GPU culling, agree ordering/transparency, LOD membership, pass scheduling, CPU query/raycast behavior and public count/ID semantics. Shader-side rejection is not compacted indirect drawing.

## 8. Open issues

Design proposals under evaluation are in [PROPOSALS.md](PROPOSALS.md).

- `RenderObjects.get` runs before selection, so when `count` crosses 1 between selections a material or dynamic cache-key comparison can rebuild the render object once.
- Render bundles replay the recorded instance count; bundles are not supported yet.
- Classic WebGL: `renderer.compile`/`compileAsync` call no draw hooks, so the first frame compiles the InstancedMesh2 variants.
- Custom materials and GLSL extensions have no automatic TSL conversion: a supported-material matrix and migration strategy are needed.
- Async initialization failures, resource limits, compilation errors and GPU device loss need defined, tested behavior per backend.
- `onBeforeRender` alone does not prove compilation/shadow correctness; PBO emulation is an unmeasured optimization candidate, not the fallback baseline.
- In three.js 0.187.0, classic `render`, `compile` and `compileAsync` are instance methods and node renderers initialize asynchronously: late prototype patches cannot replace correct bootstrap.
