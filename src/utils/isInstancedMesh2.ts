import type { Object3D } from 'three';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';

export function isInstancedMesh2(object: Object3D): object is InstancedMesh2 {
  return (object as Partial<InstancedMesh2>).isInstancedMesh2 === true;
}
