import type { Color, Matrix3, Matrix4, Vector2, Vector3, Vector4 } from 'three';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { InstanceUniformEntry, InstanceUniformLayout } from '../utils/uniformLayout.js';
import { createUniformLayout } from '../utils/uniformLayout.js';

export type InstanceUniformType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'mat3' | 'mat4';
export type InstanceUniformSchema = Record<string, InstanceUniformType>;

/** Per-instance uniforms, grouped by the shader stage that reads them. */
export interface InstanceUniformStages {
  vertex?: InstanceUniformSchema;
  fragment?: InstanceUniformSchema;
}

interface InstanceUniformValues {
  float: number;
  vec2: Vector2;
  vec3: Vector3 | Color;
  vec4: Vector4;
  mat3: Matrix3;
  mat4: Matrix4;
}

export type InstanceUniformValueOf<T extends InstanceUniformType> = InstanceUniformValues[T];

export interface InstanceUniformLocation<T extends InstanceUniformType = InstanceUniformType> {
  readonly type: T;
}

type StageSchema<T> = [T] extends [undefined] ? unknown : NonNullable<T>;
type InstanceUniformNames<S extends InstanceUniformStages> = StageSchema<S['vertex']> & StageSchema<S['fragment']>;

export type InstanceUniformLocations<S extends InstanceUniformStages = InstanceUniformStages> = {
  readonly [K in keyof InstanceUniformNames<S>]: InstanceUniformLocation<Extract<InstanceUniformNames<S>[K], InstanceUniformType>>;
};

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Creates the per-instance uniforms, all 0. They replace the material uniforms with the same name.
     * @returns The locations to pass to `setUniformAt` and `getUniformAt`.
     */
    initUniformsPerInstance<const S extends InstanceUniformStages>(schema: S): InstanceUniformLocations<S>;
    /** Sets a per-instance uniform. */
    setUniformAt<T extends InstanceUniformType>(id: number, location: InstanceUniformLocation<T>, value: InstanceUniformValueOf<T>): void;
    /** Returns a `float` per-instance uniform. */
    getUniformAt(id: number, location: InstanceUniformLocation<'float'>): number;
    /** Copies a per-instance uniform into `target`. */
    getUniformAt<T extends Exclude<InstanceUniformType, 'float'>, U extends InstanceUniformValueOf<T>>(id: number, location: InstanceUniformLocation<T>, target: U): U;
  }
}

InstancedMesh2.prototype.initUniformsPerInstance = function (this: InstancedMesh2, schema) {
  const owner = this._instanceOwner;

  if (owner._uniformLayout !== null) throw new Error('Per-instance uniforms are already initialized.');

  const layout = createUniformLayout(schema);
  const buffer = new InstanceBuffer(layout.rows * 4, owner._capacity);
  const levels = owner._LODInfo?.objects ?? null;

  if (levels === null) {
    assignUniforms(owner, buffer, layout);
  } else {
    for (let i = 0, l = levels.length; i < l; i++) {
      assignUniforms(levels[i], buffer, layout);
    }
  }

  return createLocations(layout);
} as InstancedMesh2['initUniformsPerInstance'];

InstancedMesh2.prototype.setUniformAt = function (this: InstancedMesh2, id, location, value) {
  const entry = location as InstanceUniformLocation as InstanceUniformEntry;
  const buffer = this._uniformBuffer as InstanceBuffer;
  const array = buffer.array;
  const offset = id * buffer.itemSize + entry.offset;

  if (entry.size === 1) {
    array[offset] = value as number;
  } else {
    (value as Vector4).toArray(array, offset);
  }

  buffer.markDirty(id);
};

InstancedMesh2.prototype.getUniformAt = function (this: InstancedMesh2, id, location, target) {
  const entry = location as InstanceUniformLocation as InstanceUniformEntry;
  const buffer = this._uniformBuffer as InstanceBuffer;
  const array = buffer.array;
  const offset = id * buffer.itemSize + entry.offset;

  if (entry.size === 1) return array[offset];

  return (target as Vector4).fromArray(array, offset);
} as InstancedMesh2['getUniformAt'];

function createLocations(layout: InstanceUniformLayout): Record<string, InstanceUniformLocation> {
  const entries = layout.entries;
  const names = Array.from(entries.keys());
  const locations: Record<string, InstanceUniformLocation> = {};

  for (let i = 0, l = names.length; i < l; i++) {
    locations[names[i]] = entries.get(names[i]) as InstanceUniformEntry;
  }

  return locations;
}

function assignUniforms(object: InstancedMesh2, buffer: InstanceBuffer, layout: InstanceUniformLayout): void {
  object._uniformBuffer = buffer;
  object._uniformLayout = layout;
  object._adapter.invalidateShader();
}
