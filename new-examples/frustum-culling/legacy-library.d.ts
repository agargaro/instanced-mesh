/** The part of the legacy 0.3.x API used by `legacy.ts`, served by `vite.legacy.config.ts`. */
declare module '@three.ez/instanced-mesh-legacy' {
  import type { BufferGeometry, ColorRepresentation, Material, Mesh, Quaternion, Vector3 } from 'three';

  export interface InstancedEntity {
    readonly id: number;
    position: Vector3;
    quaternion: Quaternion;
    scale: Vector3;
    color: ColorRepresentation;
    rotateY(angle: number): this;
  }

  export interface InstancedMesh2Params {
    capacity?: number;
    createEntities?: boolean;
    allowsEuler?: boolean;
  }

  export class InstancedMesh2 extends Mesh<BufferGeometry, Material> {
    public constructor(geometry: BufferGeometry, material: Material, params?: InstancedMesh2Params);
    public readonly instancesCount: number;
    /** Instances drawn by the last selection. */
    public count: number;
    public perObjectFrustumCulled: boolean;
    public autoUpdate: boolean;
    public addInstances(count: number, onCreation: (entity: InstancedEntity, index: number) => void): this;
    public clearInstances(): this;
    public computeBVH(): void;
    public disposeBVH(): void;
    public computeBoundingSphere(): void;
  }
}
