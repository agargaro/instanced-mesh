import type { BufferGeometry, Material } from 'three';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';

/** Whether the geometry has morph targets, as three.js renderers test before morphing. */
export function hasMorphAttributes(geometry: BufferGeometry): boolean {
  const morphAttributes = geometry.morphAttributes;
  return morphAttributes.position !== undefined || morphAttributes.normal !== undefined || morphAttributes.color !== undefined;
}

/** Morph target count of the geometry, from its position, normal or color targets as three.js; zero without targets. */
export function getMorphTargetCount(geometry: BufferGeometry): number {
  const morphAttributes = geometry.morphAttributes;
  const targets = morphAttributes.position ?? morphAttributes.normal ?? morphAttributes.color;
  return targets === undefined ? 0 : targets.length;
}

/** Whether a node build of an `InstancedMesh2` morphs vertex colors with its per-instance weights, as three.js requires for a `Mesh`. */
export function morphsInstanceColors(mesh: InstancedMesh2, geometry: BufferGeometry, material: Material): boolean {
  const morphAttributes = geometry.morphAttributes;
  const hasTargets = morphAttributes.position !== undefined && morphAttributes.color !== undefined;

  return (mesh._morphBuffer !== null || mesh._instanceOwner._morphBake !== null) && hasTargets && material.vertexColors;
}
