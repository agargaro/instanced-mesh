import { failNextArrayAllocation, failNextArrayCopy } from '../helpers/arrayFailures.js';
import { createAllocatedBuffer } from '../helpers/createAllocatedBuffer.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';

setupBufferContext();

const resizeCases = [['increaseCapacity', 5], ['decreaseCapacity', 2]] as const;
const values = Array.from({ length: 12 }, (_value, index) => index + 1);

function createBufferFixture(itemSize: number, capacity: number): InstanceBuffer {
  const buffer = createAllocatedBuffer(itemSize, capacity);
  buffer.version = 0;
  return buffer;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('InstanceBuffer allocation', () => {
  it('takes the item size and capacity', () => {
    expectTypeOf<ConstructorParameters<typeof InstanceBuffer>>().toEqualTypeOf<[itemSize: number, capacity: number]>();
  });

  it('allocates complete items of 32-bit floats', () => {
    const buffer = createBufferFixture(4, 3);
    expect(Object.getPrototypeOf(buffer.array)).toBe(Float32Array.prototype);
    expect(buffer.array.length).toBe(12);
    expect(buffer.itemSize).toBe(4);
    expect(buffer.version).toBe(0);
    expect(buffer).not.toHaveProperty('count');
    expect(buffer).not.toHaveProperty('arrayType');
  });

  it('supports zero capacity', () => {
    const buffer = createBufferFixture(16, 0);
    expectTypeOf(buffer.array).toEqualTypeOf<Float32Array>();
    expect(buffer.array).toBeInstanceOf(Float32Array);
    expect(buffer.array.length).toBe(0);
    expect(buffer.version).toBe(0);
  });

  it('allocates independent data and revisions for separate buffers', () => {
    const first = createBufferFixture(16, 3);
    const second = createBufferFixture(16, 3);
    first.array[47] = 7;
    first.version++;
    expect(first.array.buffer).not.toBe(second.array.buffer);
    expect(second.array[47]).toBe(0);
    expect(second.version).toBe(0);
  });

  it('propagates constructor allocation failures', () => {
    const error = new Error('allocation failed');
    failNextArrayAllocation(error);
    expect(() => createBufferFixture(16, 1)).toThrow(error);
  });
});

describe('InstanceBuffer resizing', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it.each([5, 6, 1000])('grows to the requested capacity %s without a mesh limit', (capacity) => {
    const buffer = createBufferFixture(1, 3);
    buffer.array.set([91, 7, 35]);
    buffer.increaseCapacity(capacity);
    expect(buffer.array.length / buffer.itemSize).toBe(capacity);
    expect(Array.from(buffer.array.subarray(0, 3))).toEqual([91, 7, 35]);
    expect(buffer.array.subarray(3).every((value) => value === 0)).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();
    const array = buffer.array;
    buffer.increaseCapacity(capacity);
    expect(buffer.array).toBe(array);
    buffer.decreaseCapacity(1);
    buffer.increaseCapacity(capacity + 1);
    expect(buffer.array.length / buffer.itemSize).toBe(capacity + 1);
    expect(buffer.array[0]).toBe(91);
    expect(buffer.array[1]).toBe(0);
  });

  it('preserves complete items and discards truncated data', () => {
    const buffer = createBufferFixture(4, 3);
    buffer.array.set(values);
    const original = buffer.array;

    expect(buffer.increaseCapacity(5)).toBe(buffer.array);
    const grown = buffer.array;
    expect(grown.buffer).not.toBe(original.buffer);
    expect(Array.from(grown)).toEqual([...values, ...Array<number>(8).fill(0)]);
    expect(buffer.version).toBe(1);

    buffer.decreaseCapacity(2);
    const shrunk = buffer.array;
    expect(shrunk.buffer).not.toBe(grown.buffer);
    expect(Array.from(shrunk)).toEqual(values.slice(0, 8));
    expect(buffer.version).toBe(2);

    buffer.increaseCapacity(4);
    expect(Array.from(buffer.array)).toEqual([...values.slice(0, 8), ...Array<number>(8).fill(0)]);
    expect(buffer.version).toBe(3);
    expect(buffer.itemSize).toBe(4);
    expect(Array.from(original)).toEqual(values);
    expect(Array.from(grown)).toEqual([...values, ...Array<number>(8).fill(0)]);
    expect(Array.from(shrunk)).toEqual(values.slice(0, 8));
  });

  it.each([
    ['increaseCapacity', 3], ['increaseCapacity', 2],
    ['decreaseCapacity', 3], ['decreaseCapacity', 4]
  ] as const)('%s(%i) performs no allocation when capacity cannot change in that direction', (method, capacity) => {
    const buffer = createBufferFixture(4, 3);
    buffer.array.set(values);
    buffer.version = 11;
    const original = buffer.array;
    const resize = vi.spyOn(buffer.adapter, 'resize');
    failNextArrayAllocation(new Error('unexpected allocation'));
    buffer[method](capacity);
    vi.unstubAllGlobals();
    expect(buffer.array).toBe(original);
    expect(Array.from(buffer.array)).toEqual(values);
    expect(buffer.version).toBe(11);
    expect(resize).not.toHaveBeenCalled();
  });

  it('grows from zero, releases capacity to zero and regrows without restoring removed IDs', () => {
    const buffer = createBufferFixture(1, 0);
    const empty = buffer.array;
    buffer.decreaseCapacity(0);
    buffer.increaseCapacity(0);
    expect(buffer.array).toBe(empty);
    expect(buffer.version).toBe(0);
    buffer.increaseCapacity(3);
    buffer.array.set([91, 7, 35]);
    const previous = buffer.array;
    buffer.decreaseCapacity(0);
    expect(buffer.array.length).toBe(0);
    expect(buffer.array.buffer).not.toBe(previous.buffer);
    expect(buffer.version).toBe(2);
    buffer.increaseCapacity(1);
    expect(Array.from(buffer.array)).toEqual([0]);
    expect(buffer.version).toBe(3);
    expect(Array.from(previous)).toEqual([91, 7, 35]);
  });

  it.each(resizeCases)('%s reads the source view offset and creates an independent copy', (method, capacity) => {
    const backing = new Float32Array(24).fill(-99);
    const source = backing.subarray(4, 16);
    source.set(values);
    const buffer = createBufferFixture(4, 0);
    buffer.array = source;
    buffer[method](capacity);
    expect(buffer.array.length).toBe(capacity * 4);
    expect(Array.from(buffer.array).slice(0, Math.min(12, capacity * 4))).toEqual(values.slice(0, capacity * 4));
    expect(buffer.array.buffer).not.toBe(backing.buffer);
    buffer.array[0] = 99;
    expect(source[0]).toBe(1);
    source[1] = -42;
    expect(buffer.array[1]).toBe(2);
    expect(backing[3]).toBe(-99);
    expect(backing[16]).toBe(-99);
    expect(buffer.version).toBe(1);
  });

  it.each(resizeCases)('%s preserves other owners of a shared source array', (method, capacity) => {
    const shared = new Float32Array(values);
    const first = createBufferFixture(4, 0);
    const second = createBufferFixture(4, 0);
    first.array = shared;
    second.array = shared;
    second.version = 13;
    first[method](capacity);
    first.array[0] = 99;
    expect(second.array).toBe(shared);
    expect(Array.from(second.array)).toEqual(values);
    expect(second.version).toBe(13);
    expect(first.version).toBe(1);
  });

  it.each(resizeCases)('%s allocates a plain Float32Array whatever the class of the replaced source array', (method, capacity) => {
    class SourceArray extends Float32Array {}
    const buffer = createBufferFixture(4, 0);
    buffer.array = new SourceArray(values);
    buffer[method](capacity);
    expect(Object.getPrototypeOf(buffer.array)).toBe(Float32Array.prototype);
    expect(Array.from(buffer.array).slice(0, Math.min(12, capacity * 4))).toEqual(values.slice(0, capacity * 4));
    expect(buffer.version).toBe(1);
  });

  it.each(resizeCases)('%s preserves floating-point bit patterns', (method, capacity) => {
    const buffer = createBufferFixture(4, 3);
    const bits = [0x7fa12345, 0x80000000, 0x7f800000, 0xff800000, 1, 0x3f800001, 0x7fc54321, 0x00800000, 2, 3, 4, 5];
    new Uint32Array(buffer.array.buffer).set(bits);
    buffer[method](capacity);
    expect(Array.from(new Uint32Array(buffer.array.buffer)).slice(0, Math.min(12, capacity * 4))).toEqual(bits.slice(0, capacity * 4));
  });

  it.each(resizeCases)('%s leaves state intact after allocation failure and can be retried', (method, capacity) => {
    const buffer = createBufferFixture(4, 3);
    buffer.array.set(values);
    buffer.version = 7;
    const original = buffer.array;
    const error = new Error('allocation failed');
    failNextArrayAllocation(error);
    expect(() => {
      buffer[method](capacity);
    }).toThrow(error);
    expect(buffer.array).toBe(original);
    expect(Array.from(buffer.array)).toEqual(values);
    expect(buffer.version).toBe(7);
    buffer[method](capacity);
    expect(buffer.array).not.toBe(original);
    expect(Array.from(buffer.array).slice(0, Math.min(12, capacity * 4))).toEqual(values.slice(0, capacity * 4));
    expect(buffer.version).toBe(8);
  });

  it.each(resizeCases)('%s never publishes a partially copied array and can be retried', (method, capacity) => {
    const buffer = createBufferFixture(4, 3);
    buffer.array.set(values);
    buffer.version = 7;
    const original = buffer.array;
    const error = new Error('copy failed');
    failNextArrayCopy(error);
    expect(() => {
      buffer[method](capacity);
    }).toThrow(error);
    expect(buffer.array).toBe(original);
    expect(Array.from(buffer.array)).toEqual(values);
    expect(buffer.version).toBe(7);
    buffer[method](capacity);
    expect(Array.from(buffer.array).slice(0, Math.min(12, capacity * 4))).toEqual(values.slice(0, capacity * 4));
    expect(buffer.version).toBe(8);
  });

  it('matches an independent array model across sparse writes and capacity boundaries', () => {
    const buffer = createBufferFixture(3, 0);
    const operations = [
      ['increaseCapacity', 0], ['increaseCapacity', 1], ['decreaseCapacity', 1],
      ['increaseCapacity', 7], ['increaseCapacity', 8], ['decreaseCapacity', 8],
      ['decreaseCapacity', 3], ['increaseCapacity', 31], ['increaseCapacity', 32],
      ['increaseCapacity', 33], ['decreaseCapacity', 9], ['decreaseCapacity', 0],
      ['decreaseCapacity', 0], ['increaseCapacity', 65], ['increaseCapacity', 64],
      ['decreaseCapacity', 64], ['increaseCapacity', 257], ['decreaseCapacity', 1]
    ] as const;
    let reference: number[] = [];
    let version = 0;
    for (let step = 0; step < operations.length; step++) {
      const [method, capacity] = operations[step];
      const previous = buffer.array;
      const length = capacity * 3;
      const grows = method === 'increaseCapacity' && length > reference.length;
      const shrinks = method === 'decreaseCapacity' && length < reference.length;
      if (grows) reference = [...reference, ...Array<number>(length - reference.length).fill(0)];
      if (shrinks) reference = reference.slice(0, length);
      if (grows || shrinks) version++;
      buffer[method](capacity);
      expect(Array.from(buffer.array)).toEqual(reference);
      expect(buffer.version).toBe(version);
      expect(buffer.array === previous).toBe(!grows && !shrinks);
      if (reference.length > 0) {
        const index = (step * 17) % reference.length;
        reference[index] = (step + 1) * 101;
        buffer.array[index] = (step + 1) * 101;
      }
    }
  });
});
