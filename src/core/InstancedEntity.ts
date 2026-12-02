import { Color, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { AnimationActionLoopStyles, ColorRepresentation, Mesh, Object3D, Vector4 } from 'three';
import type { InstancedMesh2 } from './InstancedMesh2.js';
import type { InstanceUniformLocation, InstanceUniformType, InstanceUniformValueOf } from '../features/Uniforms.js';
import { decomposeTRS } from '../utils/decomposeTRS.js';

export type Entity<T = Record<string, unknown>> = InstancedEntity & T;

type TemporaryEntityMembers = {
  [K in keyof Omit<InstancedEntity, 'userData' | 'remove' | 'color'>]: InstancedEntity[K] extends (...args: infer TArgs) => infer TReturn
    ? InstancedEntity extends TReturn ? (...args: TArgs) => TemporaryEntity : InstancedEntity[K]
    : InstancedEntity[K];
};

/** Entity passed to the callbacks of a mesh without persistent entities, reused across calls. */
export interface TemporaryEntity extends TemporaryEntityMembers {
  /** As `InstancedEntity.color`. */
  get color(): Color;
  set color(value: ColorRepresentation);
}

/** Exposes userData only when persistent entities are guaranteed. */
export type CallbackEntity<TPersistent extends boolean> = [TPersistent] extends [true] ? InstancedEntity : TemporaryEntity;

/** Receives a stable ID and an entity valid for the callback duration. */
export type UpdateEntityCallback<T = InstancedEntity> = (instance: T, id: number) => void;

/** Selects the callback entity view from the mesh's persistence mode. */
export type MeshEntityCallback<TMesh extends { readonly createEntityArray: boolean }>
  = UpdateEntityCallback<CallbackEntity<TMesh['createEntityArray']>>;

/** @internal */
export interface UniformAccess {
  setUniformAt(id: number, location: InstanceUniformLocation, value: InstanceUniformValueOf<InstanceUniformType>): void;
  getUniformAt(id: number, location: InstanceUniformLocation, target?: Vector4): number | Vector4;
}

const _matrix = new Matrix4();
const _color = new Color();
const _quaternion = new Quaternion();
const _translation = new Vector3();
const _xAxis = new Vector3(1, 0, 0);
const _yAxis = new Vector3(0, 1, 0);
const _zAxis = new Vector3(0, 0, 1);

export class InstancedEntity {
  public readonly id: number;
  public readonly mesh: InstancedMesh2;
  public readonly position = new Vector3();
  public readonly scale = new Vector3(1, 1, 1);
  public readonly quaternion = new Quaternion();
  public readonly rotation: Euler | null;
  public userData: Record<string, unknown> | null = null;

  public get visible(): boolean { return this.mesh.getVisibilityAt(this.id); }
  public set visible(value: boolean) { this.mesh.setVisibilityAt(this.id, value); }

  public get active(): boolean { return this.mesh.getActiveAt(this.id); }

  /** Color of this instance. Reads return a `Color` shared by every entity: copy it to keep it. */
  public get color(): Color { return this.mesh.getColorAt(this.id, _color); }
  public set color(value: ColorRepresentation) { this.mesh.setColorAt(this.id, value); }

  /** Opacity of this instance, as `InstancedMesh2.getOpacityAt` and `setOpacityAt`. */
  public get opacity(): number { return this.mesh.getOpacityAt(this.id); }
  public set opacity(value: number) { this.mesh.setOpacityAt(this.id, value); }

  /** Morph weights of this instance, as `InstancedMesh2.getMorphAt` (temporary mesh) and `setMorphAt`. */
  public get morph(): Mesh { return this.mesh.getMorphAt(this.id); }
  public set morph(value: Mesh) { this.mesh.setMorphAt(this.id, value); }

  public constructor(mesh: InstancedMesh2, id: number, useEuler: boolean) {
    this.id = id;
    this.mesh = mesh;

    if (useEuler) {
      const rotation = this.rotation = new Euler();
      const quaternion = this.quaternion;

      rotation._onChange(() => quaternion.setFromEuler(rotation, false));
      quaternion._onChange(() => rotation.setFromQuaternion(quaternion, rotation.order, false));
    } else {
      this.rotation = null;
    }
  }

  /** Stored local matrix of this instance, as `InstancedMesh2.getMatrixAt`: committed data, not pending TRS edits. */
  public getMatrix(target: Matrix4): Matrix4 {
    return this.mesh.getMatrixAt(this.id, target);
  }

  /** Stored matrix of this instance in world space, with the current mesh `matrixWorld`, which is not updated. */
  public getMatrixWorld(target: Matrix4): Matrix4 {
    const mesh = this.mesh;

    return mesh.getMatrixAt(this.id, target).premultiply(mesh.matrixWorld);
  }

  /** Color of this instance, as `InstancedMesh2.getColorAt`: white without color buffer. */
  public getColor(target: Color): Color {
    return this.mesh.getColorAt(this.id, target);
  }

  /** Removes this instance, as `InstancedMesh2.removeInstances`. The entity must not be used afterwards. */
  public remove(): void {
    this.mesh.removeInstances(this.id);
  }

  /** Captures the current skeleton pose into this instance, as `InstancedMesh2.setBonesAt`. */
  public updateBones(updateBonesMatrices = true, excludeBonesSet: ReadonlySet<string> | null = null): void {
    this.mesh.setBonesAt(this.id, updateBonesMatrices, excludeBonesSet);
  }

  /** Plays a baked clip on this instance, as `InstancedMesh2.playAnimationAt`. */
  public playAnimation(clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void {
    this.mesh.playAnimationAt(this.id, clip, time, speed, loop, fadeDuration);
  }

  /** Stops the baked playback of this instance, as `InstancedMesh2.stopAnimationAt`. */
  public stopAnimation(fadeDuration?: number): void {
    this.mesh.stopAnimationAt(this.id, fadeDuration);
  }

  /** Changes the playback rate of this instance, as `InstancedMesh2.setAnimationSpeedAt`. */
  public setAnimationSpeed(speed: number): void {
    this.mesh.setAnimationSpeedAt(this.id, speed);
  }

  /** Index of the clip this instance plays, or -1, as `InstancedMesh2.getAnimationClipAt`. */
  public getAnimationClip(): number {
    return this.mesh.getAnimationClipAt(this.id);
  }

  /** Clip time of the clip this instance plays, as `InstancedMesh2.getAnimationTimeAt`. */
  public getAnimationTime(): number {
    return this.mesh.getAnimationTimeAt(this.id);
  }

  /** Seconds until the `LoopOnce` clip of this instance ends, as `InstancedMesh2.getAnimationTimeLeftAt`. */
  public getAnimationTimeLeft(): number {
    return this.mesh.getAnimationTimeLeftAt(this.id);
  }

  /** Whether this instance shows the end of a `LoopOnce` clip or plays nothing, as `InstancedMesh2.isAnimationFinishedAt`. */
  public isAnimationFinished(): boolean {
    return this.mesh.isAnimationFinishedAt(this.id);
  }

  /** Blends the playing clip of this instance with `clip` at a held weight, as `InstancedMesh2.blendAnimationAt`. */
  public blendAnimation(clip: number, weight?: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles): void {
    this.mesh.blendAnimationAt(this.id, clip, weight, time, speed, loop);
  }

  /** Changes the weight of the blended clip of this instance, as `InstancedMesh2.setAnimationBlendWeightAt`. */
  public setAnimationBlendWeight(weight: number): void {
    this.mesh.setAnimationBlendWeightAt(this.id, weight);
  }

  /** @internal Points the entity a mesh without persistent entities reuses in its callbacks at the instance `id`. */
  public _assignId(id: number): void {
    (this as { id: number }).id = id;
  }

  /** @internal Writes the identity matrix of this instance, without changing its local position, quaternion and scale. */
  public initializeMatrix(): void {
    const matrixBuffer = this.mesh._matrixBuffer;
    const te = matrixBuffer.array;
    const id = this.id;
    const offset = id * 12;

    te[offset] = 1;
    te[offset + 1] = 0;
    te[offset + 2] = 0;
    te[offset + 3] = 0;
    te[offset + 4] = 0;
    te[offset + 5] = 1;
    te[offset + 6] = 0;
    te[offset + 7] = 0;
    te[offset + 8] = 0;
    te[offset + 9] = 0;
    te[offset + 10] = 1;
    te[offset + 11] = 0;
    matrixBuffer.markDirty(id);
  }

  /** Commits the local position, quaternion and scale of this instance to its stored matrix, as `Object3D.updateMatrix`. */
  // eslint-disable-next-line max-lines-per-function -- hot path: runs per instance in updateInstances; the rows are composed from locals, since typed-array writer utilities are not allowed in per-instance loops
  public updateMatrix(): void {
    const mesh = this.mesh;
    const position = this.position;
    const quaternion = this.quaternion;
    const scale = this.scale;
    const te = mesh._matrixBuffer.array;
    const id = this.id;
    const offset = id * 12;

    const x = quaternion._x, y = quaternion._y, z = quaternion._z, w = quaternion._w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const sx = scale.x, sy = scale.y, sz = scale.z;

    te[offset] = (1 - (yy + zz)) * sx;
    te[offset + 1] = (xy - wz) * sy;
    te[offset + 2] = (xz + wy) * sz;
    te[offset + 3] = position.x;
    te[offset + 4] = (xy + wz) * sx;
    te[offset + 5] = (1 - (xx + zz)) * sy;
    te[offset + 6] = (yz - wx) * sz;
    te[offset + 7] = position.y;
    te[offset + 8] = (xz - wy) * sx;
    te[offset + 9] = (yz + wx) * sy;
    te[offset + 10] = (1 - (xx + yy)) * sz;
    te[offset + 11] = position.z;

    mesh.markMatrixChangedAt(id);
  }

  /** Commits only the local position of this instance to its stored matrix. */
  public updateMatrixPosition(): void {
    const mesh = this.mesh;
    const position = this.position;
    const te = mesh._matrixBuffer.array;
    const id = this.id;
    const offset = id * 12;

    te[offset + 3] = position.x;
    te[offset + 7] = position.y;
    te[offset + 11] = position.z;
    mesh.markMatrixChangedAt(id);
  }

  /** Writes a per-instance uniform of this instance through a location of its mesh, as `InstancedMesh2.setUniformAt`. */
  public setUniform<T extends InstanceUniformType>(location: InstanceUniformLocation<T>, value: InstanceUniformValueOf<T>): void {
    (this.mesh as unknown as UniformAccess).setUniformAt(this.id, location, value);
  }

  /** Reads a `float` per-instance uniform of this instance through a location of its mesh, as `InstancedMesh2.getUniformAt`. */
  public getUniform(location: InstanceUniformLocation<'float'>): number;
  /** Copies a per-instance uniform of this instance into `target`, as `InstancedMesh2.getUniformAt`. */
  public getUniform<T extends Exclude<InstanceUniformType, 'float'>, U extends InstanceUniformValueOf<T>>(location: InstanceUniformLocation<T>, target: U): U;
  public getUniform(location: InstanceUniformLocation, target?: Vector4): number | Vector4 {
    return (this.mesh as unknown as UniformAccess).getUniformAt(this.id, location, target);
  }

  /** Copies the local position, scale and rotation of this instance into `target`. */
  public copyTransformTo(target: Object3D): void {
    const rotation = this.rotation;

    target.position.copy(this.position);
    target.scale.copy(this.scale);

    if (rotation !== null) {
      target.rotation.copy(rotation);
    } else {
      target.quaternion.copy(this.quaternion);
    }
  }

  /**
   * Applies a transform to the stored matrix and decomposes it into local position, quaternion and scale.
   * Call `updateMatrix()` first if the local transform changed, then again to commit the result.
   */
  public applyMatrix4(value: Matrix4): this {
    const matrix = this.mesh.getMatrixAt(this.id, _matrix).premultiply(value);

    decomposeTRS(matrix, this.position, this.quaternion, this.scale);
    return this;
  }

  public applyQuaternion(value: Quaternion): this {
    this.quaternion.premultiply(value);
    return this;
  }

  public rotateOnAxis(axis: Vector3, angle: number): this {
    _quaternion.setFromAxisAngle(axis, angle);
    this.quaternion.multiply(_quaternion);
    return this;
  }

  public rotateOnWorldAxis(axis: Vector3, angle: number): this {
    _quaternion.setFromAxisAngle(axis, angle);
    this.quaternion.premultiply(_quaternion);
    return this;
  }

  public rotateX(angle: number): this {
    return this.rotateOnAxis(_xAxis, angle);
  }

  public rotateY(angle: number): this {
    return this.rotateOnAxis(_yAxis, angle);
  }

  public rotateZ(angle: number): this {
    return this.rotateOnAxis(_zAxis, angle);
  }

  public translateOnAxis(axis: Vector3, distance: number): this {
    _translation.copy(axis).applyQuaternion(this.quaternion);
    this.position.add(_translation.multiplyScalar(distance));
    return this;
  }

  public translateX(distance: number): this {
    return this.translateOnAxis(_xAxis, distance);
  }

  public translateY(distance: number): this {
    return this.translateOnAxis(_yAxis, distance);
  }

  public translateZ(distance: number): this {
    return this.translateOnAxis(_zAxis, distance);
  }
}
