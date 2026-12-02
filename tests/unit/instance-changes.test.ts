import { describe, expect, it } from 'vitest';
import { InstanceChanges } from '../../src/core/InstanceChanges.js';

/** Changes of `capacity` instances of `itemSize` elements, listing as after an upload with partial updates. */
function createChanges(itemSize: number, capacity: number, recordHeader = 1, scatterFixedCost = 0, scatterValueCost = 2, scatterRecordCost = 8): InstanceChanges {
  const changes = new InstanceChanges(itemSize, recordHeader, { scatterFixedCost, scatterValueCost, scatterRecordCost });
  changes.resize(capacity * itemSize);
  changes.clear(true);
  return changes;
}

function listed(changes: InstanceChanges): number[] {
  return Array.from(changes.ids.subarray(0, changes.count));
}

describe('InstanceChanges', () => {
  it('works without a renderer and starts empty, with no list before the first resize', () => {
    const changes = new InstanceChanges(16, 1, { scatterFixedCost: 500, scatterValueCost: 3, scatterRecordCost: 5 });
    expect(changes.recordStride).toBe(17);
    expect(changes.scatterInstanceCost).toBe(16 * 3 + 5);
    expect(changes.scatterFixedCost).toBe(500);
    expect(changes.count).toBe(0);
    expect(changes.rangeStart > changes.rangeEnd).toBe(true);
    expect(changes.listsAll()).toBe(false);
    expect(changes.isScatterCheaper()).toBe(false);
    changes.mark(0);
    expect(changes.count).toBe(0);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([0, 0]);
  });

  it('lists each ID once in mark order and widens the range', () => {
    const changes = createChanges(16, 100);
    expect(changes.listsAll()).toBe(true);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([100, -1]);
    for (const id of [40, 7, 40, 99, 7, 33]) changes.mark(id);
    expect(listed(changes)).toEqual([40, 7, 99, 33]);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([7, 99]);
    expect(changes.listsAll()).toBe(true);
  });

  it('stops listing at the scatter limit and only widens the range afterwards', () => {
    const changes = createChanges(16, 100, 1, 160);
    const limit = Math.ceil((1600 - 160) / 40);
    for (let id = 0; id < limit; id++) changes.mark(id * 2 % 100);
    expect(changes.count).toBe(limit);
    expect(changes.listsAll()).toBe(false);
    changes.mark(99);
    expect(changes.count).toBe(limit);
    expect(changes.rangeEnd).toBe(99);
    expect(changes.isScatterCheaper()).toBe(false);
  });

  it('lists up to the last count whose scatter can cost less than the whole buffer', () => {
    const changes = createChanges(16, 11);
    for (const id of [0, 3, 6, 10]) changes.mark(id);
    expect(changes.listsAll()).toBe(true);
    expect(changes.isScatterCheaper()).toBe(true);
    changes.mark(8);
    expect(changes.count).toBe(5);
    expect(changes.listsAll()).toBe(false);
    expect(changes.isScatterCheaper()).toBe(false);
  });

  it('never lists when the fixed cost of a scatter reaches the whole buffer', () => {
    const changes = createChanges(16, 100, 1, 1600);
    expect(changes.ids.length).toBe(0);
    expect(changes.listsAll()).toBe(false);
    changes.mark(5);
    changes.mark(90);
    expect(changes.count).toBe(0);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([5, 90]);
    expect(changes.isScatterCheaper()).toBe(false);
    const below = createChanges(16, 100, 1, 1561);
    expect(below.ids.length).toBe(1);
    below.mark(0);
    expect(below.listsAll()).toBe(false);
  });

  it('adds the fixed cost of a scatter to its records, choosing the range on a tie', () => {
    const tie = createChanges(16, 1000, 1, 1008);
    tie.mark(0);
    tie.mark(67);
    expect(tie.isScatterCheaper()).toBe(false);
    const wider = createChanges(16, 1000, 1, 1008);
    wider.mark(0);
    wider.mark(68);
    expect(wider.isScatterCheaper()).toBe(true);
  });

  it('costs two elements per scattered value and eight per record', () => {
    const colors = createChanges(4, 1000);
    colors.mark(0);
    colors.mark(7);
    expect(colors.isScatterCheaper()).toBe(false);
    colors.mark(8);
    expect(colors.isScatterCheaper()).toBe(false);
    const wider = createChanges(4, 1000);
    wider.mark(0);
    wider.mark(8);
    expect(wider.isScatterCheaper()).toBe(true);
  });

  it('takes the cost of a scattered value and of a record from the adapter', () => {
    const tie = createChanges(16, 1000, 1, 0, 4, 24);
    tie.mark(0);
    tie.mark(10);
    expect(tie.isScatterCheaper()).toBe(false);
    const wider = createChanges(16, 1000, 1, 0, 4, 24);
    wider.mark(0);
    wider.mark(11);
    expect(wider.isScatterCheaper()).toBe(true);
    const limited = createChanges(16, 100, 1, 0, 4, 24);
    expect(limited.ids.length).toBe(Math.ceil(1600 / 88));
  });

  it('scatters only when the listed records cost less than the changed range', () => {
    const sparse = createChanges(16, 1000);
    sparse.mark(0);
    sparse.mark(999);
    expect(sparse.isScatterCheaper()).toBe(true);
    const contiguous = createChanges(16, 1000);
    for (let id = 10; id < 20; id++) contiguous.mark(id);
    expect(contiguous.isScatterCheaper()).toBe(false);
    const tie = createChanges(16, 1000);
    tie.mark(0);
    tie.mark(4);
    expect(tie.isScatterCheaper()).toBe(false);
    tie.mark(5);
    expect(tie.isScatterCheaper()).toBe(false);
  });

  it('packs the ID, the padding and the current values of every listed instance', () => {
    const changes = createChanges(4, 64, 4);
    const array = new Float32Array(256);
    for (let i = 0; i < 256; i++) array[i] = i + 0.5;
    array[13] = -0;
    array[14] = Number.NaN;
    changes.mark(5);
    changes.mark(3);
    changes.pack(array);
    expect(changes.recordStride).toBe(8);
    expect(changes.recordsUint[0]).toBe(5);
    expect(changes.recordsUint[8]).toBe(3);
    expect(Array.from(changes.records.subarray(4, 8))).toEqual([20.5, 21.5, 22.5, 23.5]);
    expect(Array.from(changes.records.subarray(12, 16))).toEqual([12.5, -0, Number.NaN, 15.5]);
    expect(Object.is(changes.records[13], -0)).toBe(true);
  });

  it('grows the records by doubling from 64, up to the scatter limit, and reuses them', () => {
    const changes = createChanges(16, 10000);
    const array = new Float32Array(160000);
    changes.mark(1);
    changes.pack(array);
    const first = changes.records;
    expect(first.length).toBe(64 * 17);
    changes.mark(2);
    changes.pack(array);
    expect(changes.records).toBe(first);
    for (let id = 3; id < 100; id++) changes.mark(id * 7);
    changes.pack(array);
    expect(changes.records.length).toBe(198 * 17);
    const small = createChanges(16, 10);
    for (let id = 0; id < 3; id++) small.mark(id * 3);
    small.pack(new Float32Array(160));
    expect(small.records.length).toBe(Math.ceil(160 / 40) * 17);
  });

  it('marks a range by closing the list until the next clear', () => {
    const changes = createChanges(16, 100);
    changes.mark(50);
    changes.markRange(10, 20);
    expect(changes.listsAll()).toBe(false);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([10, 50]);
    changes.mark(70);
    expect(changes.count).toBe(1);
    expect(changes.rangeEnd).toBe(70);
    changes.clear(true);
    expect(changes.listsAll()).toBe(true);
    changes.mark(50);
    expect(listed(changes)).toEqual([50]);
  });

  it('covers the whole buffer when listing stops, and clears every listed bit', () => {
    const changes = createChanges(16, 100);
    changes.mark(3);
    changes.stopListing();
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([0, 99]);
    expect(changes.listsAll()).toBe(false);
    changes.clear(false);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([0, 99]);
    changes.startListing();
    changes.mark(3);
    expect(listed(changes)).toEqual([3]);
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([3, 3]);
  });

  it('resizes to an empty list, sized for the new array', () => {
    const changes = createChanges(16, 100, 1, 400);
    changes.mark(1);
    changes.pack(new Float32Array(1600));
    changes.resize(3200);
    changes.clear(true);
    expect(changes.count).toBe(0);
    expect(changes.records.length).toBe(0);
    expect(changes.ids.length).toBe(Math.ceil((3200 - 400) / 40));
    expect([changes.rangeStart, changes.rangeEnd]).toEqual([200, -1]);
    changes.mark(199);
    expect(listed(changes)).toEqual([199]);
  });
});
