import type { InstanceUniformSchema, InstanceUniformStages, InstanceUniformType, InstanceUniformLocation } from '../features/Uniforms.js';

/** @internal */
export interface InstanceUniformEntry extends InstanceUniformLocation {
  readonly offset: number;
  readonly size: number;
}

/** @internal */
export interface InstanceUniformLayout {
  readonly entries: ReadonlyMap<string, InstanceUniformEntry>;
  readonly rows: number;
  readonly fetchInVertex: boolean;
  readonly key: string;
}

const namePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reservedPrefix = 'ezim2';
const noSchema: InstanceUniformSchema = {};

/** Floats of a uniform type; zero for an unknown type. */
export function getUniformSize(type: InstanceUniformType): number {
  switch (type) {
    case 'float': return 1;
    case 'vec2': return 2;
    case 'vec3': return 3;
    case 'vec4': return 4;
    case 'mat3': return 9;
    case 'mat4': return 16;
    default: return 0;
  }
}

/** Validates a per-instance uniform schema and packs it into vec4 rows. */
export function createUniformLayout(schema: InstanceUniformStages): InstanceUniformLayout {
  const vertex = schema.vertex ?? noSchema;
  const types = new Map<string, InstanceUniformType>();
  addStage(types, vertex);
  addStage(types, schema.fragment ?? noSchema);
  if (types.size === 0) throw new Error('The per-instance uniform schema declares no uniform.');

  const names = Array.from(types.keys());
  names.sort((a, b) => getUniformSize(types.get(b) as InstanceUniformType) - getUniformSize(types.get(a) as InstanceUniformType) || (a < b ? -1 : 1));

  const fetchInVertex = Object.keys(vertex).length > 0;
  const entries = new Map<string, InstanceUniformEntry>();
  const used: number[] = [];
  let key = fetchInVertex ? 'v' : 'f';
  for (let i = 0, l = names.length; i < l; i++) {
    const name = names[i];
    const type = types.get(name) as InstanceUniformType;
    const size = getUniformSize(type);
    const offset = size < 4 ? fitInRow(used, size) : appendRows(used, size);
    entries.set(name, { type, offset, size });
    key += `|${name}:${type}:${String(offset)}`;
  }

  return { entries, rows: used.length, fetchInVertex, key };
}

function addStage(types: Map<string, InstanceUniformType>, stage: InstanceUniformSchema): void {
  const names = Object.keys(stage);
  for (let i = 0, l = names.length; i < l; i++) {
    const name = names[i];
    const type = stage[name];
    if (!namePattern.test(name) || name.startsWith('gl_') || name.startsWith(reservedPrefix) || name.includes('__')) {
      throw new Error(`Invalid per-instance uniform name "${name}": use a GLSL identifier without "__" and the "gl_" or "${reservedPrefix}" prefixes.`);
    }
    if (getUniformSize(type) === 0) throw new Error(`Invalid type "${type}" of the per-instance uniform "${name}".`);
    const existing = types.get(name);
    if (existing !== undefined && existing !== type) throw new Error(`The per-instance uniform "${name}" has different types in the vertex and fragment stages.`);
    types.set(name, type);
  }
}

function fitInRow(used: number[], size: number): number {
  for (let i = 0, l = used.length; i < l; i++) {
    if (used[i] + size <= 4) {
      const offset = i * 4 + used[i];
      used[i] += size;
      return offset;
    }
  }
  used.push(size);
  return (used.length - 1) * 4;
}

function appendRows(used: number[], size: number): number {
  const offset = used.length * 4;
  for (let remaining = size; remaining > 0; remaining -= 4) {
    used.push(Math.min(remaining, 4));
  }

  return offset;
}
