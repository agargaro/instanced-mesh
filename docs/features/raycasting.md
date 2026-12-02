# Raycasting

Status: implemented (`src/features/Raycasting.ts`). The BVH candidate path depends on [bvh](bvh.md).

Legacy sources: `src/core/feature/Raycasting.ts`; tests in `tests/browser/spatial.test.ts` and `closed-issues.test.ts` (issue 114).

## Public API

`InstancedMesh2.prototype.raycast(raycaster: Raycaster, intersects: Intersection[]): void` replaces the inherited `Mesh.raycast`, which tests the geometry once at the mesh transform and ignores instances.

Differences from legacy: `raycastOnlyFrustum` is removed (the last selection can belong to a shadow or point-light camera, so "instances culled in the last frame" has no reliable meaning); points and distances are in world space; the caller's raycaster is never modified.

## Contracts

- Early exit for an undefined material, an empty used range or a singular `matrixWorld`.
- Per candidate ID: a module-level `Mesh` takes the geometry, the material and `matrixWorld · instanceMatrix`, and its `raycast` runs with the caller's world-space raycaster, as three.js `InstancedMesh` does. Hits get `instanceId = id` and `object = mesh` and are appended to `intersects`. Points, distances, `near`/`far`, faces, groups, draw range and material sides are those of an equivalent `Mesh`; `Raycaster.intersectObject` sorts them.
- Skinned geometries (mesh with a skeleton, geometry with skin attributes) test a conservative sphere per instance instead of the geometry: see [skinning](skinning.md#bounds). Hits have no face.
- Candidates are visible active IDs; instances outside the camera are candidates too.
- Linear path (no BVH): computes `boundingSphere` when missing, as three.js `InstancedMesh` does, rejects the mesh when the world-space ray misses the transformed sphere, then visits IDs `0 .. _instanceIdEnd - 1`. As for whole-mesh culling, the application keeps an existing `boundingSphere` valid.
- BVH path: transforms the ray into mesh space (`origin' = M⁻¹ origin`, `direction' = normalize(M⁻¹ direction)`), scales `near`/`far` by `|M⁻¹ direction|` (exact for affine `M`), queries `InstancedBVH.raycast` with that local raycaster and tests the reported IDs that are visible. Candidates come from float32 leaf boxes, so a ray grazing a box within float32 rounding can be missed ([bvh](bvh.md#structure)).
- Module-level scratch (`Mesh`, matrices, local raycaster): a raycast started from inside another `InstancedMesh2` raycast is unsupported.
- Legacy defects fixed: local-space points/distances under a transformed mesh, `near`/`far` scaled by a component-wise world scale (wrong under rotation and nonuniform scale), the linear path reading the draw-index prefix past `count` (lost and duplicated IDs after culling), the off-by-one `objectIndex > _instancesArrayCount`.

## Backend impact

None: CPU only, no GPU resources.

## Test plan

CPU (`tests/unit/raycasting.test.ts`; reference: one `Mesh` per instance with `matrixWorld · instanceMatrix` and `Raycaster.intersectObject`), each case without and with a BVH:

- World points, distances, faces and `instanceId` under a translated, rotated, nonuniformly scaled parent; `near`/`far`; the raycaster is unchanged.
- Hidden, removed and reused IDs; instances outside the camera and after culling (no lost or duplicated IDs); empty mesh; singular `matrixWorld`; undefined material.
- Material groups, draw ranges, front/back/double sides.
- Two meshes hit alternately keep `object` ownership (legacy issue 114).
- BVH results equal linear results after movement, removal and reuse.
- A missing `boundingSphere` is computed on the linear path.

## Benchmark plan

None: no existing path changes, and there is no raycasting harness.
