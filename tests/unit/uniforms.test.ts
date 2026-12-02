import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Color, Matrix3, Matrix4, MeshBasicMaterial, Quaternion, Vector2, Vector3, Vector4 } from 'three';
import type { BufferGeometry, Material } from 'three';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { InstancedMesh2, instancedUniform } from '../../src/index.js';
import type { InstanceUniformLocation, InstanceUniformStages, InstancedMesh2Params } from '../../src/index.js';
import { getRendererContext } from '../../src/install/ActiveInstallation.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { TestBufferAdapter } from '../helpers/TestBufferAdapter.js';
import { expectListed, listedIds } from '../helpers/changeList.js';

setupBufferContext();

const resources: Array<BufferGeometry | Material> = [];
afterEach(() => {
  for (const resource of resources) resource.dispose();
  resources.length = 0;
});

function create(options: InstancedMesh2Params = {}, count = 0): InstancedMesh2 {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  resources.push(geometry, material);
  return new InstancedMesh2(geometry, material, options).addInstances(count);
}

function buffer(mesh: InstancedMesh2): InstanceBuffer {
  const result = mesh._uniformBuffer;
  if (result === null) throw new Error('Missing uniform buffer.');
  return result;
}

/** Raw floats of one ID's item. */
function item(mesh: InstancedMesh2, id: number): number[] {
  const data = buffer(mesh);
  return Array.from(data.array.subarray(id * data.itemSize, (id + 1) * data.itemSize));
}

/** Raw floats of one uniform of one ID. */
function raw(mesh: InstancedMesh2, id: number, name: string): number[] {
  const entry = mesh._uniformLayout?.entries.get(name);
  if (entry === undefined) throw new Error(`Missing ${name}.`);
  return item(mesh, id).slice(entry.offset, entry.offset + entry.size);
}

/** Float32 rounding of the `toArray` output of a three.js object, the independent reference of a stored value. */
function stored(value: { toArray(array: number[]): number[] }): number[] {
  return Array.from(new Float32Array(value.toArray([])));
}

const allTypes = {
  fragment: { f: 'float', v2: 'vec2', v3: 'vec3', c: 'vec3', v4: 'vec4', m3: 'mat3', m4: 'mat4' }
} as const satisfies InstanceUniformStages;

function matrix4(): Matrix4 {
  return new Matrix4().compose(new Vector3(1, -2, 3), new Quaternion(0.1, 0.7, -0.3, 0.6).normalize(), new Vector3(2, -0.5, 3));
}

function matrix3(): Matrix3 {
  return new Matrix3().set(1, 2, 3, -4, 5, 6, 7, -8, 9.5);
}

describe('per-instance uniforms on the mesh', () => {
  it('creates a zero buffer sized to the capacity and invalidates the shader once', () => {
    const mesh = create({ capacity: 5 }, 3);
    const invalidate = vi.spyOn(mesh._adapter, 'invalidateShader');
    mesh.initUniformsPerInstance({ fragment: { a: 'vec3', b: 'float' } });
    const data = buffer(mesh);
    expect(mesh._uniformLayout?.rows).toBe(1);
    expect(data.itemSize).toBe(4);
    expect(data.array.length).toBe(5 * 4);
    expect(Array.from(data.array).every((value) => value === 0)).toBe(true);
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it('rejects a second initialization and keeps the first buffer, layout and locations', () => {
    const mesh = create({ capacity: 2 }, 2);
    const { a } = mesh.initUniformsPerInstance({ fragment: { a: 'float' } });
    const first = mesh._uniformBuffer;
    const layout = mesh._uniformLayout;
    mesh.setUniformAt(1, a, 0.5);
    expect(() => {
      mesh.initUniformsPerInstance({ fragment: { b: 'vec3' } });
    }).toThrow(Error);
    expect(mesh._uniformBuffer).toBe(first);
    expect(mesh._uniformLayout).toBe(layout);
    expect(layout?.entries.get('a')).toBe(a);
    expect(mesh.getUniformAt(1, a)).toBe(0.5);
  });

  it('rejects an invalid schema without creating storage or invalidating the shader', () => {
    const mesh = create({ capacity: 2 }, 2);
    const invalidate = vi.spyOn(mesh._adapter, 'invalidateShader');
    expect(() => {
      mesh.initUniformsPerInstance({ fragment: { gl_Bad: 'float' } });
    }).toThrow(Error);
    expect(() => {
      mesh.initUniformsPerInstance({});
    }).toThrow(Error);
    expect(mesh._uniformBuffer).toBeNull();
    expect(mesh._uniformLayout).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
    mesh.initUniformsPerInstance({ fragment: { glGood: 'float' } });
    expect(mesh._uniformLayout?.entries.has('glGood')).toBe(true);
  });

  it('propagates a storage limit as RangeError without changing state', () => {
    const mesh = create({ capacity: 2 }, 2);
    vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementation((data) => {
      const adapter = new TestBufferAdapter(data);
      adapter.getArrayLength = (): number => {
        throw new RangeError('limit');
      };
      return adapter;
    });
    expect(() => {
      mesh.initUniformsPerInstance({ fragment: { a: 'mat4' } });
    }).toThrow(RangeError);
    expect(mesh._uniformBuffer).toBeNull();
    expect(mesh._uniformLayout).toBeNull();
  });

  it('returns one location per uniform of both stages, typed by the schema: its layout entry', () => {
    const mesh = create({ capacity: 2 }, 2);
    const locations = mesh.initUniformsPerInstance({ vertex: { a: 'float', shared: 'vec2' }, fragment: { c: 'vec3', shared: 'vec2' } });
    expect(Object.keys(locations).sort()).toEqual(['a', 'c', 'shared']);
    expect([locations.a.type, locations.c.type, locations.shared.type]).toEqual(['float', 'vec3', 'vec2']);
    for (const [name, location] of Object.entries(locations)) expect(location).toBe(mesh._uniformLayout?.entries.get(name));
  });

  it('writes and reads every type through locations like the three.js toArray/fromArray references, marking only the ID', () => {
    const mesh = create({ capacity: 3 }, 3);
    const { f, v2, v3, c, v4, m3, m4 } = mesh.initUniformsPerInstance(allTypes);
    const data = buffer(mesh);
    data.partialUpdate = true;
    const values = { v2: new Vector2(0.25, -3), v3: new Vector3(1, 2, -3), c: new Color(0.1, 0.2, 0.3), v4: new Vector4(4, -5, 6, 0.5), m3: matrix3(), m4: matrix4() };
    const writes = [
      (): void => { mesh.setUniformAt(1, f, -2.5); },
      (): void => { mesh.setUniformAt(1, v2, values.v2); },
      (): void => { mesh.setUniformAt(1, v3, values.v3); },
      (): void => { mesh.setUniformAt(1, c, values.c); },
      (): void => { mesh.setUniformAt(1, v4, values.v4); },
      (): void => { mesh.setUniformAt(1, m3, values.m3); },
      (): void => { mesh.setUniformAt(1, m4, values.m4); }
    ];
    for (const write of writes) {
      const version = data.version;
      write();
      expect(data.version).toBe(version + 1);
      expect(listedIds(data)).toEqual([1]);
    }

    expect(raw(mesh, 1, 'f')).toEqual([-2.5]);
    for (const [name, value] of Object.entries(values)) expect(raw(mesh, 1, name)).toEqual(stored(value));

    expect(mesh.getUniformAt(1, f)).toBe(-2.5);
    expect(mesh.getUniformAt(1, v2, new Vector2())).toEqual(values.v2);
    expect(mesh.getUniformAt(1, v3, new Vector3())).toEqual(values.v3);
    expect(mesh.getUniformAt(1, c, new Color())).toEqual(new Color().fromArray(stored(values.c)));
    expect(mesh.getUniformAt(1, v4, new Vector4())).toEqual(values.v4);
    expect(mesh.getUniformAt(1, m3, new Matrix3()).elements).toEqual(stored(values.m3));
    expect(mesh.getUniformAt(1, m4, new Matrix4()).elements).toEqual(stored(values.m4));
    const target = new Vector3();
    expect(mesh.getUniformAt(1, v3, target)).toBe(target);
    expect(item(mesh, 0).every((value) => value === 0)).toBe(true);
    expect(item(mesh, 2).every((value) => value === 0)).toBe(true);
  });

  it('stores values unchanged, keeps the other uniforms of the ID and other IDs untouched', () => {
    const mesh = create({ capacity: 4 }, 4);
    const { a, b, c } = mesh.initUniformsPerInstance({ vertex: { a: 'float', b: 'float' }, fragment: { c: 'vec2' } });
    for (const value of [0, -1.5, 1e6]) {
      mesh.setUniformAt(2, a, value);
      expect(mesh.getUniformAt(2, a)).toBe(value);
    }
    mesh.setUniformAt(2, a, Number.NaN);
    expect(mesh.getUniformAt(2, a)).toBeNaN();
    expect(mesh.getUniformAt(2, b)).toBe(0);
    expect(mesh.getUniformAt(2, c, new Vector2(9, 9))).toEqual(new Vector2(0, 0));
    expect(mesh.getUniformAt(1, a)).toBe(0);
    expect(mesh.getUniformAt(3, a)).toBe(0);
  });

  it('surfaces misuse as the native TypeError, without explicit checks', () => {
    const mesh = create({ capacity: 2 }, 2);
    const other = create({ capacity: 2 }, 2).initUniformsPerInstance({ fragment: { a: 'float' } });
    expect(() => {
      mesh.setUniformAt(0, other.a, 1);
    }).toThrow(TypeError);
    expect(() => mesh.getUniformAt(0, other.a)).toThrow(TypeError);
    const { v } = mesh.initUniformsPerInstance({ fragment: { a: 'float', v: 'vec3' } });
    const none = null as unknown as InstanceUniformLocation<'float'>;
    expect(() => {
      mesh.setUniformAt(0, none, 1);
    }).toThrow(TypeError);
    expect(() => mesh.getUniformAt(0, none)).toThrow(TypeError);
    expect(() => {
      mesh.setUniformAt(0, v, 1 as unknown as Vector3);
    }).toThrow(TypeError);
    expect(() => (mesh.getUniformAt as (id: number, location: unknown) => unknown)(0, v)).toThrow(TypeError);
  });

  it('does not resolve a name passed as a location: a vector write is lost and a number write throws', () => {
    const mesh = create({ capacity: 2 }, 2);
    mesh.initUniformsPerInstance({ fragment: { a: 'float', v: 'vec3' } });
    mesh.setUniformAt(1, 'v' as unknown as InstanceUniformLocation<'vec3'>, new Vector3(1, 2, 3));
    expect(item(mesh, 1).every((value) => value === 0)).toBe(true);
    expect(() => {
      mesh.setUniformAt(1, 'a' as unknown as InstanceUniformLocation<'float'>, 1);
    }).toThrow(TypeError);
    expect(item(mesh, 1).every((value) => value === 0)).toBe(true);
  });

  it('marks only the written ID and leaves the version unchanged on reads', () => {
    const mesh = create({ capacity: 6 }, 6);
    const { a, m } = mesh.initUniformsPerInstance({ fragment: { a: 'float', m: 'mat4' } });
    const data = buffer(mesh);
    data.partialUpdate = true;
    const version = data.version;
    const logged = listedIds(data);
    mesh.getUniformAt(4, a);
    mesh.getUniformAt(4, m, new Matrix4());
    expect(data.version).toBe(version);
    mesh.setUniformAt(4, m, matrix4());
    expect(data.version).toBe(version + 1);
    expectListed(data, logged, 4);
  });

  it('zeroes new and reused IDs, keeps survivors, and lets onCreation set uniforms', () => {
    for (const createEntityArray of [false, true]) {
      const mesh = create({ capacity: 4, createEntityArray }, 3);
      const { a, v } = mesh.initUniformsPerInstance({ fragment: { a: 'float', v: 'vec3' } });
      mesh.setUniformAt(0, a, 1);
      mesh.setUniformAt(1, a, 2);
      mesh.setUniformAt(1, v, new Vector3(1, 2, 3));
      mesh.removeInstances(1);
      mesh.addInstances(1);
      expect(mesh.getActiveAt(1)).toBe(true);
      expect(item(mesh, 1).every((value) => value === 0)).toBe(true);
      expect(mesh.getUniformAt(0, a)).toBe(1);
      mesh.addInstances(1, (instance) => {
        instance.setUniform(a, 7);
      });
      expect(mesh.getUniformAt(3, a)).toBe(7);
      mesh.clearInstances().addInstances(2);
      expect(item(mesh, 0).every((value) => value === 0)).toBe(true);
    }
  });

  it('preserves live values through growth and shrink, zero-fills new IDs, and grows from zero capacity', () => {
    const mesh = create({ capacity: 2, maxCapacity: 600 }, 2);
    const { a, m } = mesh.initUniformsPerInstance({ vertex: { a: 'float', m: 'mat3' } });
    mesh.setUniformAt(0, a, 0.5);
    mesh.setUniformAt(1, m, matrix3());
    const expected = stored(matrix3());
    for (const capacity of [3, 17, 65, 513]) {
      mesh.resizeCapacity(capacity);
      expect(mesh.getUniformAt(0, a)).toBe(0.5);
      expect(mesh.getUniformAt(1, m, new Matrix3()).elements).toEqual(expected);
      expect(item(mesh, capacity - 1).every((value) => value === 0)).toBe(true);
    }
    mesh.addInstances(400);
    mesh.setUniformAt(401, a, 3);
    mesh.removeInstances(...Array.from({ length: 400 }, (_value, index) => index + 2));
    mesh.resizeCapacity(2);
    mesh.resizeCapacity(500);
    expect(mesh.getUniformAt(0, a)).toBe(0.5);
    expect(item(mesh, 401).every((value) => value === 0)).toBe(true);

    const empty = create({ maxCapacity: 100 }, 0);
    const v = empty.initUniformsPerInstance({ fragment: { a: 'vec4' } }).a;
    empty.addInstances(40);
    empty.setUniformAt(39, v, new Vector4(1, 2, 3, 4));
    expect(empty.getUniformAt(39, v, new Vector4())).toEqual(new Vector4(1, 2, 3, 4));
    expect(item(empty, 38).every((value) => value === 0)).toBe(true);
  });

  it('acts on the owner from a LOD level and shares buffer, layout and locations with every level', () => {
    const mesh = create({ capacity: 2 }, 2);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    resources.push(geometry, material);
    mesh.addLOD(geometry, material, 3);
    const level = mesh.LODInfo!.objects[1];
    const ownerInvalidate = vi.spyOn(mesh._adapter, 'invalidateShader');
    const levelInvalidate = vi.spyOn(level._adapter, 'invalidateShader');
    const { a, v } = level.initUniformsPerInstance({ fragment: { a: 'float', v: 'vec2' } });
    expect(mesh._uniformBuffer).not.toBeNull();
    expect(level._uniformBuffer).toBe(mesh._uniformBuffer);
    expect(level._uniformLayout).toBe(mesh._uniformLayout);
    expect(ownerInvalidate).toHaveBeenCalledOnce();
    expect(levelInvalidate).toHaveBeenCalledOnce();
    expect(mesh._uniformLayout?.entries.get('a')).toBe(a);
    level.setUniformAt(1, a, 0.75);
    expect(mesh.getUniformAt(1, a)).toBe(0.75);
    level.setUniformAt(1, v, new Vector2(3, 4));
    expect(mesh.getUniformAt(1, v, new Vector2())).toEqual(new Vector2(3, 4));
    expect(() => {
      mesh.initUniformsPerInstance({ fragment: { b: 'float' } });
    }).toThrow(Error);

    const later = new BoxGeometry();
    resources.push(later);
    mesh.addLOD(later, material, 6).addShadowLOD(later);
    for (const object of mesh.LODInfo!.objects) {
      expect(object._uniformBuffer).toBe(mesh._uniformBuffer);
      expect(object._uniformLayout).toBe(mesh._uniformLayout);
      expect(object.getUniformAt(1, a)).toBe(0.75);
    }
  });

  it('keeps locations valid through growth', () => {
    const mesh = create({ capacity: 2, maxCapacity: 100 }, 2);
    const { a, v } = mesh.initUniformsPerInstance({ fragment: { a: 'float', v: 'vec2' } });
    mesh.setUniformAt(1, a, 0.5);
    mesh.resizeCapacity(65);
    expect(mesh._uniformLayout?.entries.get('a')).toBe(a);
    expect(mesh.getUniformAt(1, a)).toBe(0.5);
    mesh.addInstances(60);
    mesh.setUniformAt(61, v, new Vector2(3, 4));
    expect(mesh.getUniformAt(61, v, new Vector2())).toEqual(new Vector2(3, 4));
  });

  it('reads and writes entity uniforms through the mesh with and without an entity array', () => {
    const persistent = create({ capacity: 2, createEntityArray: true }, 2);
    const { a, c } = persistent.initUniformsPerInstance({ fragment: { a: 'float', c: 'vec3' } });
    const entity = persistent.instances![1];
    entity.setUniform(a, 0.25);
    entity.setUniform(c, new Color(0.5, 0.25, 1));
    expect(entity.getUniform(a)).toBe(0.25);
    expect(persistent.getUniformAt(1, a)).toBe(0.25);
    expect(entity.getUniform(c, new Color())).toEqual(new Color(0.5, 0.25, 1));
    expect(persistent.getUniformAt(1, c, new Color())).toEqual(new Color(0.5, 0.25, 1));
    expect(persistent.getUniformAt(0, a)).toBe(0);

    const temporary = create({ capacity: 2 }, 0);
    const b = temporary.initUniformsPerInstance({ vertex: { a: 'float' } }).a;
    temporary.addInstances(2, (instance, id) => {
      instance.setUniform(b, id + 1);
    });
    temporary.updateInstances((instance) => {
      instance.setUniform(b, instance.getUniform(b) * 10);
    });
    expect(temporary.getUniformAt(0, b)).toBe(10);
    expect(temporary.getUniformAt(1, b)).toBe(20);
  });

  it('creates a TSL node of the requested type, identified as InstancedUniformNode', () => {
    const node = instancedUniform('tint', 'mat3') as unknown as { type: string; nodeType: string; isNode: boolean };
    expect(node.isNode).toBe(true);
    expect(node.type).toBe('InstancedUniformNode');
    expect(node.nodeType).toBe('mat3');
  });
});
