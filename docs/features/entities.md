# Transforms and entities

Status: CPU implementation complete (`src/core/InstancedEntity.ts`, `src/features/Accessor.ts`, `src/utils/decomposeTRS.ts`, `src/utils/matrixArray.ts`). `copyTransformTo(id, target)` on the mesh and `InstancedEntity.remove()` are described [below](#legacy-utilities). Color and opacity are specified in [color](color.md), uniforms in [uniforms](uniforms.md), morph and bone APIs in [morph](morph.md) and [skinning](skinning.md).

## `InstancedEntity`

- Optional local TRS editing, optional synchronized Euler rotation, state, color and opacity delegates and Object3D-style rotation/translation helpers.
- Transform helpers edit local TRS. `updateMatrix()` commits it; `updateMatrixPosition()` commits translation only.
- `applyMatrix4()`: call `updateMatrix()` first if TRS changed. It transforms the stored matrix and decomposes the result into local TRS; call `updateMatrix()` again to commit.
- `rotateOnWorldAxis()` keeps the legacy Object3D limitation of an unrotated owner hierarchy.
- Matrices and colors are read into caller targets ([below](#reads-into-caller-targets)); the `color` getter returns a shared temporary: copy it to retain. Mutating it does not commit data. Reads use committed CPU data; world reads require an up-to-date owner `matrixWorld`.
- `copyTransformTo()` copies local TRS and Euler order without updating the destination matrix. Internal `initializeMatrix()` writes identity to the CPU buffer without changing local TRS. `userData` starts as `null`.
- Entity references must not be used after their instance is removed or cleared; access does not validate lifetime.

## Reads into caller targets

```ts
class InstancedEntity {
  getMatrix(target: Matrix4): Matrix4;      // stored local matrix, as mesh.getMatrixAt(id, target)
  getMatrixWorld(target: Matrix4): Matrix4; // getMatrix(target) premultiplied by mesh.matrixWorld
  getColor(target: Color): Color;           // as mesh.getColorAt(id, target); white without color buffer
}
```

- **Differences from legacy:** the `matrix` and `matrixWorld` getters are removed: they returned one module-level object shared by every entity of every mesh, so `a.matrix.equals(b.matrix)` was `true` whatever the instances held and a kept reference changed with the next read. `getMatrix`, `getMatrixWorld` and `getColor` are new.
- Each method writes into `target` and returns it. It reads committed CPU data, not pending TRS edits, as `mesh.getMatrixAt`; `getMatrixWorld` uses the current `mesh.matrixWorld` without updating it. No allocation, no validation of `target` or of the ID, as the mesh accessors. Available on temporary entities in callbacks.
- The `color` getter stays with its setter, which the examples assign; reads return the shared temporary described above.

## Matrix writes

Writes read the current CPU array after growth and mark dirty ranges. They do not update bounds: call `computeBoundingBox()`/`computeBoundingSphere()` explicitly. `setMatrixAt`, `updateMatrix` and `updateMatrixPosition` commit through one internal path (`markMatrixChangedAt`): it marks the instance dirty and moves it in the BVH when one exists and `autoUpdateBVH` is true ([bvh](bvh.md#maintenance)). On a LOD level, `setMatrixAt`, `setVisibilityAt`, `updateInstances` and `updateInstancesPosition` act on the owner: its entities, BVH and selection ([lod](lod.md)).

`getMatrixAt(id, target)` copies the twelve stored components with explicit assignments, writes `0 0 0 1` as fourth row and returns the caller's target without allocating. Matrices are stored as three affine rows ([architecture](../ARCHITECTURE.md#4-storage-strategies)): `setMatrixAt` ignores the fourth row of its input, so a projective matrix is stored as its affine part (only TRS transforms are supported).

## `updateInstances(callback)` / `updateInstancesPosition(callback)`

- Both expose current TRS (quaternion, scale, optional Euler) for temporary and persistent entities; local-axis helpers such as `translateX` work in both modes.
- The position variant commits translation only: quaternion/scale edits are not committed.
- Without persistent entities, one temporary entity per mesh is reused and must not escape the callback.
- Add/update are not reentrant (no runtime guards). Adding, removing, clearing, resizing or calling `ensureEntities` inside an update is unsupported.
- Persistent entities keep local edits until commit. Callbacks must complete normally; exceptions propagate with no guarantee about partial work.
- Zero-scale matrices decompose to an equivalent TRS; signs on collapsed axes are not uniquely recoverable.

## `ensureEntities(start = 0)` (internal)

Called by `ensureInstanceIdEnd` when `createEntityArray` is enabled. Prepares entity objects for new IDs before `initializeInstance` sets their transforms. Keeps existing entities, does not hydrate already populated matrices, and does not support enabling persistent entities after population. Applications and callbacks must not call it.

## Legacy utilities

Files: `src/features/Accessor.ts` (mesh method), `src/core/InstancedEntity.ts` (entity method, `TemporaryEntity`).

### `copyTransformTo(id: number, target: Object3D): void`

- **Renamed from legacy `copyTo(id, target)`**, matching `InstancedEntity.copyTransformTo(target)`.
- Decomposes the committed local matrix of `id` (CPU buffer, relative to the mesh, not world space) into `target.position`, `target.quaternion` and `target.scale` with `decomposeTRSFromArray`. Quaternion writes go through `Quaternion` setters, so `target.rotation` stays synchronized by `Object3D`.
- **Legacy defect fixed:** legacy wrote the instance matrix into `target.matrix` as a side effect (`getMatrixAt(id, target.matrix)`). The new method leaves `target.matrix`, `matrixWorld` and the parent untouched; call `target.updateMatrix()` to commit.
- Reads committed data, not pending entity TRS edits, as `getMatrixAt`. Works without persistent entities. On a LOD level it reads the shared owner buffer. Invalid or inactive IDs are not checked, as other ID accessors; an inactive ID yields whatever its slot holds.
- No allocation. Not a hot-path API (one decomposition per call).
- TRS contract of `decomposeTRSFromArray`: negative, nonuniform and zero scales give an equivalent TRS, not necessarily the written components.

### `InstancedEntity.remove(): void`

- Calls `mesh.removeInstances(this.id)`. **Differs from legacy:** returns `void` instead of `this`, since the entity must not be used after removal.
- Not available on `TemporaryEntity` (type only: temporary entities exist only inside callbacks, where removal is unsupported). Persistent entities in callbacks keep the method, with the same documented restriction as `removeInstances`.
- On a LOD level entities belong to the owner, so `entity.mesh` is never a level; `removeInstances` keeps its level check.
- Removing an already removed ID is a no-op, as `removeInstances`.

### Backends

CPU only: no new GPU data, uploads or shader variants. Removal invalidates selection exactly like `removeInstances`.

### Tests

CPU (`tests/unit/legacy-utilities.test.ts`):

- `copyTransformTo` against `Matrix4.decompose` of `getMatrixAt` (within float32 rounding): rotation, negative, nonuniform and zero scales (equivalent matrix after `compose`), off-origin translation.
- `copyTransformTo` leaves `target.matrix`/`matrixWorld` unchanged, keeps `target.rotation` in sync with the quaternion, ignores the target parent.
- `copyTransformTo` with and without persistent entities, reads committed data (pending entity edits not visible), on a LOD level (same result as on the owner), after growth across the allocation boundary, on a reused ID.
- `entity.remove()`: ID inactive afterwards, survivors unchanged, free list and used range as `removeInstances` (trailing removal trims), BVH leaf removed, repeated call no-op, `instancesCount` decremented once.
- Types (`tests/types/instance-callbacks.ts`): `remove` present on `InstancedEntity`, absent on `TemporaryEntity`; `copyTransformTo(id, target)` signature.

GPU: none (no rendering change; removal is already covered by the lifecycle browser tests).

### Benchmarks

None: no hot path changes.

## TRS utilities

`decomposeTRS(matrix, position, quaternion, scale)` and `decomposeTRSFromArray(array, instanceId, position, quaternion, scale)` are separate specialized implementations (fixed indices for `Matrix4`, offset reads at `instanceId * 12` for the stored affine rows, including typed-array views). Only the perpendicular-axis helper is shared; parity tests cover both. Outputs are caller-owned, inputs unchanged, no allocations. Both preserve equivalent TRS for negative, nonuniform and collapsed scales. Lifecycle hydration reads the CPU buffer directly, not through `getMatrixAt`.

## Types

The fourth `InstancedMesh2` type parameter tracks persistent entity mode. A literal `createEntityArray: true` exposes `InstancedEntity` (with `userData`) in callbacks; `false`, omission or an unknown boolean exposes `TemporaryEntity` (no `userData`, including fluent return types). `CallbackEntity` selects the view without changing runtime objects or allocating.

`TemporaryEntity` is an interface over a mapped type of `InstancedEntity`. A mapped type turns accessors into properties of their getter type, so accessors whose setter takes a wider type than the getter returns are excluded from it and declared on the interface: `color` (getter `Color`, setter `ColorRepresentation`). A new accessor of that kind must be declared there too; `tests/types/instance-callbacks.ts` assigns `color` in both views.
