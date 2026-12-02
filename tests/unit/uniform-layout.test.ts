import { describe, expect, it } from 'vitest';
import type { InstanceUniformLayout } from '../../src/utils/uniformLayout.js';
import type { InstanceUniformStages, InstanceUniformType } from '../../src/features/Uniforms.js';
import { createUniformLayout } from '../../src/utils/uniformLayout.js';

const sizes: Record<InstanceUniformType, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4, mat3: 9, mat4: 16 };

/** Independent check of the packing invariants: no overlap, no row crossing below 4 floats, row-aligned items, minimal rows. */
function expectValidPacking(layout: InstanceUniformLayout, schema: Record<string, InstanceUniformType>): void {
  const used = new Array<boolean>(layout.rows * 4).fill(false);
  let end = 0;
  expect([...layout.entries.keys()].sort()).toEqual(Object.keys(schema).sort());
  for (const [name, entry] of layout.entries) {
    expect(entry.type).toBe(schema[name]);
    expect(entry.size).toBe(sizes[schema[name]]);
    if (entry.size < 4) expect((entry.offset % 4) + entry.size).toBeLessThanOrEqual(4);
    else expect(entry.offset % 4).toBe(0);
    for (let i = entry.offset; i < entry.offset + entry.size; i++) {
      expect(used[i]).toBe(false);
      used[i] = true;
    }
    end = Math.max(end, entry.offset + entry.size);
  }
  expect(layout.rows).toBe(Math.ceil(end / 4));
}

function offsets(layout: InstanceUniformLayout): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [name, entry] of layout.entries) result[name] = entry.offset;
  return result;
}

describe('per-instance uniform layout', () => {
  it.each(Object.entries(sizes))('packs a single %s at offset 0', (type, size) => {
    const layout = createUniformLayout({ fragment: { value: type as InstanceUniformType } });
    expect(layout.entries.get('value')).toEqual({ type, offset: 0, size });
    expect(layout.rows).toBe(Math.ceil(size / 4));
  });

  it.each([
    [{ a: 'float', b: 'float', c: 'float', d: 'float', e: 'float' }, 2],
    [{ a: 'vec3', b: 'vec3', c: 'vec2' }, 3],
    [{ a: 'mat3', b: 'vec3' }, 3],
    [{ a: 'mat4', b: 'mat3', c: 'float' }, 7],
    [{ metalness: 'float', roughness: 'float', emissive: 'vec3' }, 2],
    [{ a: 'vec2', b: 'vec2', c: 'vec3', d: 'float', e: 'vec4' }, 3]
  ] as Array<[Record<string, InstanceUniformType>, number]>)('packs %o into %i rows without overlap or row crossing', (schema, rows) => {
    const layout = createUniformLayout({ fragment: schema });
    expectValidPacking(layout, schema);
    expect(layout.rows).toBe(rows);
  });

  it('fixes the legacy overflow of vec3 + vec3 + vec2 (two rows allocated, three used)', () => {
    const layout = createUniformLayout({ vertex: { a: 'vec3', b: 'vec3', c: 'vec2' } });
    expect(layout.rows).toBe(3);
    const c = layout.entries.get('c');
    expect(c?.offset).toBe(8);
  });

  it('is deterministic for any key order and orders equal sizes by name', () => {
    const first = createUniformLayout({ fragment: { b: 'float', a: 'float', m: 'mat3', v: 'vec3' } });
    const second = createUniformLayout({ fragment: { v: 'vec3', m: 'mat3', a: 'float', b: 'float' } });
    expect(offsets(first)).toEqual(offsets(second));
    expect(first.key).toBe(second.key);
    expect(first.entries.get('a')?.offset).toBeLessThan(first.entries.get('b')?.offset ?? -1);
  });

  it('fetches in the vertex stage when the schema has vertex names, otherwise in the fragment stage', () => {
    expect(createUniformLayout({ fragment: { a: 'float' } }).fetchInVertex).toBe(false);
    expect(createUniformLayout({ vertex: { a: 'float' } }).fetchInVertex).toBe(true);
    expect(createUniformLayout({ vertex: { a: 'float' }, fragment: { b: 'vec3' } }).fetchInVertex).toBe(true);
    expect(createUniformLayout({ vertex: {}, fragment: { b: 'vec3' } }).fetchInVertex).toBe(false);
  });

  it('stores a name declared in both stages once', () => {
    const layout = createUniformLayout({ vertex: { a: 'vec3', b: 'float' }, fragment: { a: 'vec3', c: 'vec2' } });
    expect(layout.entries.size).toBe(3);
    expectValidPacking(layout, { a: 'vec3', b: 'float', c: 'vec2' });
  });

  it('gives equal layouts equal keys and different layouts or stage policies different keys', () => {
    const base = createUniformLayout({ fragment: { a: 'vec3', b: 'float' } });
    expect(createUniformLayout({ fragment: { b: 'float', a: 'vec3' } }).key).toBe(base.key);
    expect(createUniformLayout({ fragment: { a: 'vec3', c: 'float' } }).key).not.toBe(base.key);
    expect(createUniformLayout({ fragment: { a: 'vec4', b: 'float' } }).key).not.toBe(base.key);
    expect(createUniformLayout({ vertex: { a: 'vec3', b: 'float' } }).key).not.toBe(base.key);
  });

  it.each([
    ['an empty schema', {}, { fragment: { a: 'float' } }],
    ['empty stages', { vertex: {}, fragment: {} }, { vertex: {}, fragment: { a: 'float' } }],
    ['an unknown type', { fragment: { a: 'ivec2' } }, { fragment: { a: 'vec2' } }],
    ['a name starting with a digit', { fragment: { '1a': 'float' } }, { fragment: { a1: 'float' } }],
    ['a name with a dash', { fragment: { 'a-b': 'float' } }, { fragment: { a_b: 'float' } }],
    ['an empty name', { fragment: { '': 'float' } }, { fragment: { _: 'float' } }],
    ['a gl_ name', { fragment: { gl_Value: 'float' } }, { fragment: { glValue: 'float' } }],
    ['a name with a double underscore', { fragment: { a__b: 'float' } }, { fragment: { a_b_: 'float' } }],
    ['a name with the reserved ezim2 prefix', { vertex: { ezim2Value: 'float' } }, { vertex: { ezimValue: 'float' } }],
    ['a name with different types in the two stages', { vertex: { a: 'float' }, fragment: { a: 'vec2' } }, { vertex: { a: 'vec2' }, fragment: { a: 'vec2' } }]
  ])('rejects %s and accepts its closest valid schema', (_label, invalid, valid) => {
    expect(createUniformLayout(valid as InstanceUniformStages).entries.size).toBe(1);
    expect(() => createUniformLayout(invalid as InstanceUniformStages)).toThrow(Error);
  });
});
