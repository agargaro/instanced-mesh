import { InstancedMesh2, instancedUniform } from '@three.ez/instanced-mesh';
import type { InstanceUniformLocation, InstanceUniformLocations, InstanceUniformSchema, InstanceUniformStages, InstanceUniformType, InstanceUniformValueOf } from '@three.ez/instanced-mesh';
// @ts-expect-error Removed: InstanceUniformValueOf<InstanceUniformType> is the same union.
import type { InstanceUniformValue } from '@three.ez/instanced-mesh';
// @ts-expect-error Removed: no public signature takes an untyped object value.
import type { InstanceUniformObject } from '@three.ez/instanced-mesh';
import { BoxGeometry, Color, Matrix3, Matrix4, MeshBasicMaterial, Quaternion, Vector2, Vector3, Vector4 } from 'three';
import type { Node } from 'three/webgpu';
import { float, uniform } from 'three/tsl';

export type RemovedTypes = [InstanceUniformValue, InstanceUniformObject];

const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { createEntityArray: true });
export const type: InstanceUniformType = 'mat3';
export const anyValue: Array<InstanceUniformValueOf<InstanceUniformType>> = [1, new Vector2(), new Vector3(), new Color(), new Vector4(), new Matrix3(), new Matrix4()];
export const colorValue: InstanceUniformValueOf<'vec3'> = new Color();

const u = mesh.initUniformsPerInstance({
  vertex: { offset: 'float', a: 'float' },
  fragment: { a: 'float', v2: 'vec2', v3: 'vec3', v4: 'vec4', m3: 'mat3', m4: 'mat4' }
});
export const floatLocation: InstanceUniformLocation<'float'> = u.a;
export const vertexLocation: InstanceUniformLocation<'float'> = u.offset;
export const matrixLocation: InstanceUniformLocation<'mat4'> = u.m4;
export const reads: unknown[] = [];

mesh.setUniformAt(0, u.a, 1);
mesh.setUniformAt(0, u.v2, new Vector2());
mesh.setUniformAt(0, u.v3, new Color());
mesh.setUniformAt(0, u.v3, new Vector3());
mesh.setUniformAt(0, u.v4, new Vector4());
mesh.setUniformAt(0, u.m3, new Matrix3());
mesh.setUniformAt(0, u.m4, new Matrix4());
const floatRead: number = mesh.getUniformAt(0, u.a);
const vector2: Vector2 = mesh.getUniformAt(0, u.v2, new Vector2());
const vector3: Vector3 = mesh.getUniformAt(0, u.v3, new Vector3());
const color: Color = mesh.getUniformAt(0, u.v3, new Color());
const vector4: Vector4 = mesh.getUniformAt(0, u.v4, new Vector4());
const matrix3: Matrix3 = mesh.getUniformAt(0, u.m3, new Matrix3());
const matrix4: Matrix4 = mesh.getUniformAt(0, u.m4, new Matrix4());
reads.push(floatRead, vector2, vector3, color, vector4, matrix3, matrix4);

const entity = mesh.instances?.[0];
entity?.setUniform(u.v3, new Color());
entity?.setUniform(u.m4, new Matrix4());
const entityFloat: number | undefined = entity?.getUniform(u.a);
const entityVector: Vector2 | undefined = entity?.getUniform(u.v2, new Vector2());
reads.push(entityFloat, entityVector);
mesh.addInstances(1, (instance) => {
  instance.setUniform(u.a, 1);
  reads.push(instance.getUniform(u.a), instance.getUniform(u.v3, new Vector3()));
});

// @ts-expect-error Only names of the schema have a location.
reads.push(u.missing);
// @ts-expect-error A float location takes a number.
mesh.setUniformAt(0, u.a, new Vector3());
// @ts-expect-error A vec3 location takes a Vector3 or a Color.
mesh.setUniformAt(0, u.v3, 1);
// @ts-expect-error A vec4 location does not take a quaternion.
mesh.setUniformAt(0, u.v4, new Quaternion());
// @ts-expect-error A mat4 location reads into a Matrix4.
mesh.getUniformAt(0, u.m4, new Vector3());
// @ts-expect-error A vec4 location does not read into a quaternion.
mesh.getUniformAt(0, u.v4, new Quaternion());
// @ts-expect-error A vec3 location needs a target.
mesh.getUniformAt(0, u.v3);
// @ts-expect-error Vector and matrix reads return the target, not a number.
reads.push((): number => mesh.getUniformAt(0, u.v3, new Vector3()));
// @ts-expect-error An entity float location takes a number.
entity?.setUniform(u.a, new Color());

const fragmentOnly = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial()).initUniformsPerInstance({ fragment: { tint: 'vec3' } });
export const tintLocation: InstanceUniformLocation<'vec3'> = fragmentOnly.tint;
const vertexOnly = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial()).initUniformsPerInstance({ vertex: { lift: 'float' } });
export const liftLocation: InstanceUniformLocation<'float'> = vertexOnly.lift;
export const namedLocations: InstanceUniformLocations<{ fragment: { tint: 'vec3' } }> = fragmentOnly;

const schema: InstanceUniformSchema = { a: 'float' };
const stages: InstanceUniformStages = { fragment: schema };
const loose = mesh.initUniformsPerInstance(stages);
mesh.setUniformAt(0, loose['anything'], 1);
export const anyLocations: InstanceUniformLocations = loose;
// @ts-expect-error The type of a location of an untyped schema is unknown: reads need a typed location.
mesh.getUniformAt(0, loose['anything']);

// @ts-expect-error Writes take a location, not a name.
mesh.setUniformAt(0, 'a', 1);
// @ts-expect-error Float reads take a location, not a name.
mesh.getUniformAt(0, 'a');
// @ts-expect-error Vector and matrix reads take a location, not a name.
mesh.getUniformAt(0, 'v3', new Vector3());
const temporary = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial());
temporary.addInstances(1, (instance) => {
  // @ts-expect-error Entity writes take a location, not a name.
  instance.setUniform('a', 1);
  // @ts-expect-error Entity reads take a location, not a name.
  instance.getUniform('a');
  // @ts-expect-error Entity vector reads take a location, not a name.
  instance.getUniform('v3', new Vector3());
});
/** Locations come only from `initUniformsPerInstance`. */
export const noUniformLocationLookup: 'getUniformLocation' extends keyof InstancedMesh2 ? never : true = true;

export const tint: Node<'vec3'> = instancedUniform('tint', 'vec3');
export const scalar: Node<'float'> = instancedUniform('scalar', 'float', float(1));
export const transform: Node<'mat4'> = instancedUniform('transform', 'mat4', uniform(new Matrix4()));

// @ts-expect-error Unknown uniform type.
mesh.initUniformsPerInstance({ fragment: { a: 'ivec2' } });
// @ts-expect-error Stages are named vertex and fragment.
mesh.initUniformsPerInstance({ compute: { a: 'float' } });
// @ts-expect-error Unknown node type.
instancedUniform('tint', 'ivec2');
// @ts-expect-error The fallback has the uniform type.
instancedUniform('tint', 'vec3', float(1));
