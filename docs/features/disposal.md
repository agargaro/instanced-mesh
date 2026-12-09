# Disposal

Status: implemented on the three configurations. Covers the `dispose` part of the FEATURES row "Resources"; buffer storage and uploads are in [data buffers](data-buffers.md) and [ARCHITECTURE](../ARCHITECTURE.md#4-storage-strategies).

Legacy sources: `InstancedMesh2.dispose` (`src/core/InstancedMesh2.ts`) and `disposeResources` (`src/core/feature/Serialization.ts`): it called `super.dispose()` and, on a mesh that was not a LOD level, disposed its data textures (matrices, colors, morph, bones, uniforms), counting owners for textures shared by clones.

Files: `src/core/InstancedMesh2.ts` (thin `dispose` override), `src/features/Dispose.ts` (`disposeResources`), `src/features/LOD.ts` (removed levels are disposed and detached), `src/core/DrawIndexBuffer.ts` (`DrawIndexAdapter.detach`), `src/renderers/webgl/GLDrawIndices.ts` (classic draw indices of disposed and detached meshes).

## Public API

```ts
class InstancedMesh2 {
  /** Frees the GPU resources of the mesh and of its LOD levels. Geometries, materials, skeletons and bakes stay to the user. */
  dispose(): void; // overrides Object3D.dispose
}
```

No parameters, no return value, no errors. Same name and signature as legacy and as `Object3D.dispose` in three.js 0.187.0, which only dispatches the `dispose` event; the override calls it first.

## Contracts

1. **What is released.** The renderer resources the mesh owns, on every configuration:
   - the data buffers of the owner: matrices, colors, bone poses, morph weights, per-instance uniforms, baked playback records;
   - the draw-index buffers of the mesh and of each LOD level;
   - adapter resources: the previous-frame matrices consumer (node renderers; the history is released with its last consumer), the bind-matrix texture (classic WebGL);
   - the node render objects of the mesh and of its levels, through the `dispose` event.
2. **What is not released.** Geometries, materials (of the mesh and of its levels), the skeleton, `SkeletalAnimationBake` and `MorphAnimationBake` (shared between meshes, with their own `dispose`), geometry-owned morph target textures (released by `geometry.dispose()`), and resources owned by the installation (released by `uninstallInstancedRenderer`). Same rule as `Object3D.dispose` and `InstancedMesh.dispose`.
3. **CPU state is kept.** IDs, instance data, entities, BVH, LOD configuration, bounds, skeleton, settings and `count` are unchanged.
4. **Reuse.** As `InstancedMesh` and three.js textures, a disposed mesh can be drawn again: the next draw recreates each resource and uploads it whole from the CPU data, with the same pixels as before disposal. Changes made after disposal are included.
5. **LOD.** `dispose()` on the owner also disposes every level object (main and shadow lists): each receives the `dispose` event and releases its own resources. Levels stay attached; the LOD configuration is unchanged. A level is dropped with `removeLOD`, `removeShadowLOD`, `clearLOD` or `clearShadowLOD` on the owner, not with its own `dispose()`. That method exists because levels are children of the owner and traversals such as `scene.traverse((o) => o.dispose?.())` reach them: on a level it never throws and releases only the level's own resources (draw indices, adapter, render objects), recreated at its next draw; the owner's shared buffers stay. Disposing a level twice, through the owner and through a traversal, is harmless.
6. **Removed levels.** `removeLOD`, `removeShadowLOD`, `clearLOD` and `clearShadowLOD` with `removeObject = true` dispose the removed objects, render objects included, and detach their draw indices (`DrawIndexAdapter.detach`): a removed level is never drawn again, so on classic WebGL it stops counting as a user of its geometry and the last one removes the draw-index attribute and deletes its buffer object.
7. **No sharing between meshes.** Per-ID buffers are shared only between an owner and its LOD levels, which the owner disposes together; distinct meshes never share instance data, so no owner counting is needed. Parts of a model that move together are one mesh with material groups ([README](../../README.md#multi-part-models)).
8. **Idempotence and order.** Repeated calls are harmless. `dispose()` never needs an active installation: after `uninstallInstancedRenderer()` or `renderer.dispose()` it releases the mesh's buffers and does not throw, also on a mesh that `WebGLRenderer` drew, whose `dispose` listener reads the inert `instanceMatrix` and `instanceColor` left on the prototype ([ARCHITECTURE §6](../ARCHITECTURE.md#6-classic-webgl)). Drawing after uninstall still throws. On node renderers, disposing after uninstall but before `renderer.dispose()` leaves the mesh's node-builder cache entry in the renderer until `renderer.dispose()`: the per-mesh cache key is a patch, restored by the uninstall, so three.js no longer finds the entry when the render objects are disposed.
9. **Reentrancy.** Calling `dispose()` on a mesh inside its own draw (its `onFrustumEnter`, `onBeforeRender`, `onAfterRender` or a nested render of it) is not supported; no check is added.
10. **Hot paths.** Disposal adds no per-draw work: the classic draw-index `prepare` tests one boolean, as it tested the missing attribute before.

Classic draw indices: one reference-counted attribute per geometry carries the indices of every mesh drawing it ([ARCHITECTURE](../ARCHITECTURE.md#draw-indices)). three.js registers geometry attributes during projection, before the draw hooks, so an attribute created at the next draw of a disposed mesh would be missing from that draw. Disposal therefore keeps the attribute and its buffer object on the geometry and, when no active mesh draws it, empties its storage (`bufferData` of 0 bytes); the next draw of a disposed mesh grows the same buffer object. The attribute leaves the geometry when its last mesh, disposed or not, moves to another geometry or is detached as a removed LOD level; a disposed mesh moved to another geometry gets no storage before its next draw.

Differences from legacy:

- Draw-index buffers, the resources of LOD levels, previous-frame matrices and node render objects are released too; legacy disposed only data textures and left the draw-index buffer and level resources to the WebGL context.
- On a LOD level, legacy disposed nothing beyond the event; now the level's own resources are released, never the owner's shared buffers.
- No owner counting for buffers shared by clones: `clone`/`copy` do not exist yet ([serialization](serialization.md)); their sharing rules will extend this contract.

## Backend impact

- **WebGLRenderer.** Data and bind-matrix textures: `DataTexture.dispose` (three.js deletes the GL texture) plus release of scatter resources; the next draw scope finds no GPU texture and forces the uniform refresh that recreates it. Draw indices: storage emptied as described above. The `dispose` event has no classic listener for an `InstancedMesh2`; programs belong to materials.
- **WebGPU.** Storage buffers: `StorageBufferAttribute.dispose` plus release of the compute-scatter resources; draw-index buffers of every call depth; render objects through the `dispose` event. three.js recreates them when the rebuilt render objects bind them.
- **WebGL2 fallback.** Data textures as on WebGLRenderer; draw indices as an instanced attribute (`InstancedBufferAttribute.dispose`); render objects as on WebGPU.

## Tests

CPU (`tests/unit/dispose.test.ts`, classic and node contexts):

- Every data buffer, the draw indices and the adapter released once; levels of both lists released by the owner, shared buffers once.
- `dispose()` on a level: its own resources and event only.
- Repeated calls, an empty mesh, a traversal reaching the levels and disposal after `uninstallInstancedRenderer()`: no throw, resources released.
- CPU state kept while the buffers are released; one `dispose` event per object per call; geometries, materials, skeleton and bake untouched.
- `removeLOD`, `clearLOD`, `removeShadowLOD`, `clearShadowLOD`: removed objects disposed and detached only with `removeObject`; on classic WebGL the attribute leaves the level geometry and its buffer is deleted.
- Node renderers: previous-frame matrix history kept while the owner uses it after a level is disposed, released with its last consumer and acquired again.
- Classic WebGL: shared draw-index storage emptied with the last active mesh and grown again by the next draw on the same attribute; a geometry change of another mesh keeps the attribute for a disposed one; a disposed mesh moved to another geometry gets storage only at its next draw; `detach` unregisters once, and a detached mesh registers again at its next draw or geometry change.

GPU (`tests/browser/dispose-*.ts`, on WebGLRenderer, the fallback and native WebGPU):

- `memory`: two create-draw-dispose cycles of a mesh with a LOD level and of a mesh with colors, morph weights and per-instance uniforms; the second leaves `renderer.info.memory` (textures, attributes, storage attributes, geometries) as the first left it.
- `reuse`: a mesh with a LOD level matches ordinary meshes; its level alone is disposed and drawn again; the mesh is disposed, drawn again, and changed; every frame matches.
- `reuseData`: colors, morph weights and a per-instance uniform shadowing the material color draw the same image after disposal, and after later changes the same image as a mesh never disposed.
- `shared`: two meshes share a geometry; the remaining one keeps drawing; after its own disposal the classic draw-index buffer holds 0 bytes, and 8 again after the geometry is disposed and the mesh drawn.
- `shadows`: a sorted transparent shadow caster draws the same image in a new frame after disposal.
- Each scenario checks the exact `renderer.info.memory` counters released per backend (data textures, fallback draw-index attributes, WebGPU storage buffers per call depth).
- Classic WebGL (`tests/browser/classic-webgl.test.ts`): a drawn mesh disposed after uninstall does not throw; a mesh sharing its geometry with a disposed one draws a new selection, and the disposed one draws again; a mesh first drawn by a render inside another mesh's `dispose` listener draws then and in later frames; a mesh whose `dispose` listener threw draws on a new geometry.

Skinning resources (captured poses, bake records, bind matrices) are covered by the CPU tests only.

## Benchmarks

None: disposal is not on a hot path, and the classic draw-index `prepare` tests one boolean where it tested the missing attribute.
