import type { NodeBuilder } from 'three/webgpu';
import { Node } from 'three/webgpu';
import { mat3, mat4, vec3 } from 'three/tsl';
import type { InstanceBuffer, InstanceItemReader } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { InstanceUniformType } from '../features/Uniforms.js';
import { isInstancedMesh2 } from '../utils/isInstancedMesh2.js';
import { instanceIdVarying } from './InstanceId.js';

const components = ['x', 'y', 'z', 'w'];
/** Rows of the drawn instance in the uniform buffer, per build: one address however many uniforms the graph reads. */
const readersByBuilder = new WeakMap<NodeBuilder, InstanceItemReader>();

/** @internal Read of the per-instance uniform `name` of the drawn object, or `null` when it has none of `type`. */
export function createUniformRead(builder: NodeBuilder, name: string, type: InstanceUniformType): Node | null {
  const object = builder.object;

  if (!isInstancedMesh2(object) || object._uniformLayout === null) return null;

  const entry = object._uniformLayout.entries.get(name);

  if (entry === undefined || entry.type !== type) return null;

  return readUniform(getUniformReader(builder, object), entry.offset, entry.size, type);
}

function getUniformReader(builder: NodeBuilder, mesh: InstancedMesh2): InstanceItemReader {
  let reader = readersByBuilder.get(builder);

  if (reader === undefined) {
    reader = (mesh._uniformBuffer as InstanceBuffer).adapter.createItemReader(instanceIdVarying(builder));
    readersByBuilder.set(builder, reader);
  }

  return reader;
}

function readUniform(reader: InstanceItemReader, offset: number, size: number, type: InstanceUniformType): Node {
  const row = offset >> 2;

  if (type === 'mat4') return readMat4(reader, row);
  if (type === 'mat3') return readMat3(reader, row);

  let swizzle = '';

  for (let i = 0; i < size; i++) {
    swizzle += components[(offset + i) & 3];
  }

  return (reader.row(row) as unknown as Record<string, Node>)[swizzle];
}

function readMat4(reader: InstanceItemReader, row: number): Node<'mat4'> {
  return mat4(reader.row(row), reader.row(row + 1), reader.row(row + 2), reader.row(row + 3));
}

function readMat3(reader: InstanceItemReader, row: number): Node<'mat3'> {
  const rows = [reader.row(row), reader.row(row + 1), reader.row(row + 2)];
  const column0 = vec3(getComponent(rows, 0), getComponent(rows, 1), getComponent(rows, 2));
  const column1 = vec3(getComponent(rows, 3), getComponent(rows, 4), getComponent(rows, 5));
  const column2 = vec3(getComponent(rows, 6), getComponent(rows, 7), getComponent(rows, 8));

  return mat3(column0, column1, column2);
}

function getComponent(rows: Array<Node<'vec4'>>, index: number): Node<'float'> {
  return (rows[index >> 2] as unknown as Record<string, Node<'float'>>)[components[index & 3]];
}

class InstancedUniformNode extends Node {
  public static get type(): string {
    return 'InstancedUniformNode';
  }

  public readonly uniformName: string;
  public readonly uniformType: InstanceUniformType;
  public readonly fallback: Node | null;

  public constructor(name: string, type: InstanceUniformType, fallback: Node | null) {
    super(type);
    this.uniformName = name;
    this.uniformType = type;
    this.fallback = fallback;
  }

  public override setup(builder: NodeBuilder): Node {
    const read = createUniformRead(builder, this.uniformName, this.uniformType);
    const fallback = this.fallback;

    if (read !== null) return read;
    if (fallback === null) {
      throw new Error(`The per-instance uniform "${this.uniformName}" (${this.uniformType}) is missing on the drawn object and has no fallback.`);
    }

    return fallback;
  }
}

/** Per-instance uniform of the drawn `InstancedMesh2`, for node materials; reads `fallback` when the object has no uniform `name` of `type`. */
export function instancedUniform<T extends InstanceUniformType>(name: string, type: T, fallback?: Node<NoInfer<T>>): Node<T> {
  return new InstancedUniformNode(name, type, fallback ?? null) as unknown as Node<T>;
}
