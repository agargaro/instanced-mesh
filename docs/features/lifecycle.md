# Capacity and lifecycle

Status: CPU implementation complete (`src/features/Instances.ts`, `src/features/Capacity.ts`). GPU-side resize is described in [ARCHITECTURE](../ARCHITECTURE.md#4-storage-strategies).

## State

- One interleaved array stores visibility and occupancy. Active means occupied and is read-only publicly; only addition and removal change it. No separate occupancy array or generation counters.
- Hidden instances keep their ID and data, consume capacity, and are included in updates and bounds.
- Freed IDs are reused LIFO. Freed IDs may sit below capacity but above the used-range end.
- Lifecycle and visibility changes invalidate draw selection. Empty meshes start with `count` zero.
- Constructor capacities and internal indices are assumed valid. Public add/resize methods check count and capacity; per-ID setters, `setVisibilityAt` (and `entity.visible`) included, are unchecked, as three.js accessors: the ID must be occupied.

## `instancesCount`

- Read-only getter, legacy name kept: the active population (occupied IDs, hidden included), backed by the existing `_activeInstanceCount`. Distinct from `capacity`, the used range end and the draw count `count`.
- On a LOD level it returns the owner's value (levels share the population).
- Updated by add, remove, clear and conversion; shrink cannot change it because it never truncates occupied IDs.
- Tests (CPU, `tests/unit/legacy-utilities.test.ts`): after add, reuse, remove (absent and duplicate IDs), clear, growth, shrink, hidden instances counted, `createInstancedMesh2From`, LOD level equals owner; parity with a count of `getActiveAt` over the used range after every step. No GPU test, no benchmark (constant-time getter).

## `addInstances(count, callback?)`

- Initializes identity transforms, visible/active flags and white RGBA, reusing free IDs before extending the used range. The used range is restored before each creation callback.
- First nonempty addition with zero logical capacity allocates `max(1000, requested)`, capped by `maxCapacity`. Requests above `maxCapacity` fail before allocation.
- Later growth applies `floor(1.5 * previous) + 512` repeatedly until the request fits, capped by `maxCapacity`.
- When the free list is exhausted and new IDs are appended, capacity is reserved once for `max(reused ID) + appended count`, before consuming free IDs. The free list is truncated once after successful reuse.
- Creation callbacks receive entities prepared by the lifecycle; they must not call internal entity preparation or add, remove or replace instances.

## `removeInstances(...ids)` and `clearInstances()`

- `removeInstances` ignores absent IDs, duplicates and IDs outside the used range, preserves survivors and trims trailing empty slots. Non-integer IDs are invalid input and are not checked.
- `clearInstances` clears occupancy and free IDs but keeps allocations and entity objects, which are reset when their ID is added again. It writes only occupancy entries: stored visibility is preserved, and unoccupied slots stay unavailable whatever their visibility.

## `resizeCapacity(capacity)`

- Preserves occupied IDs and rejects shrinking below the used range. Buffer padding is never exposed as extra logical slots.
- Failed growth leaves logical capacity unchanged; already enlarged physical buffers may remain for retry.
- Shrink commits the smaller logical capacity before releasing physical storage, so a partial failure cannot expose slots beyond a shortened buffer.
- Shrinking removes the truncated slots and their flags (visibility included) without moving survivors; entity objects are kept and reset if their ID is added again.
- After successful buffer shrink, `_freeIds` is compacted in place: IDs `>= capacity` are replaced by valid IDs from the tail. Array identity is preserved, survivor order is not. Cleanup exits after the valid prefix when nothing needs removal, uses constant extra space, and has no zero-capacity fast path. Growth never restores discarded free IDs.

## Internal `ensureInstanceIdEnd(count)` (Capacity.ts)

Reserves the used range and ensures capacity; the lifecycle then initializes new slots through `initializeInstance`. With persistent entities it prepares their objects first. `addInstances` calls it once per nonempty batch with the final range, before the reuse and append loops; it does not call `ensureCapacity` directly. Accepts valid internal counts only. Initialization exceptions propagate; partial batch recovery is unsupported. Growth and reuse initialize the morph weights ([morph](morph.md)) and zero the per-instance uniforms ([uniforms](uniforms.md)).

## LOD levels

Level meshes share the owner's instance data ([lod](lod.md)): `resizeCapacity` of the owner also resizes the draw indices and hysteresis state of every level and `resizeCapacity` of a level resizes its owner; `clearInstances` sets every level count to 0; a new identity resets the hysteresis state of its ID. `addInstances`, `removeInstances` and `clearInstances` throw on a level.
