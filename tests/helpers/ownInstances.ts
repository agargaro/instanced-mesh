import type { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';

/** Completes a mesh fixture built without the constructor as a mesh without LOD owner: it owns the instances it draws. */
export function ownInstances<T extends InstancedMesh2>(mesh: T): T {
  return Object.assign(mesh, { _lodOwner: null, _instanceOwner: mesh });
}
