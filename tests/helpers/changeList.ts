import { expect } from 'vitest';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';

/** IDs in the change list of `buffer`, in mark order. */
export function listedIds(buffer: InstanceBuffer): number[] {
  const ids: number[] = [];
  for (let i = 0; i < buffer.changes.count; i++) ids.push(buffer.changes.ids[i]);
  return ids;
}

/** Values packed into the scatter record of `id`, or `undefined` when it is not listed. */
export function packedValues(buffer: InstanceBuffer, id: number): number[] | undefined {
  buffer.changes.pack(buffer.array);
  const slot = listedIds(buffer).indexOf(id);
  if (slot === -1) return undefined;
  const start = slot * buffer.changes.recordStride + buffer.changes.recordHeader;
  return Array.from(buffer.changes.records.subarray(start, start + buffer.itemSize));
}

/** Current values of `id` in the CPU array. */
export function instanceValues(buffer: InstanceBuffer, id: number): number[] {
  return Array.from(buffer.array.subarray(id * buffer.itemSize, (id + 1) * buffer.itemSize));
}

/** The changed range of `buffer` as `[start, end]`, or `null` when empty. */
export function changedRange(buffer: InstanceBuffer): [number, number] | null {
  return buffer.changes.rangeStart > buffer.changes.rangeEnd ? null : [buffer.changes.rangeStart, buffer.changes.rangeEnd];
}

/** The last write listed exactly `id` on top of the IDs listed `before`, and packing writes its current values. */
export function expectListed(buffer: InstanceBuffer, before: number[], id: number): void {
  expect(buffer.changes.listsAll()).toBe(true);
  expect(listedIds(buffer)).toEqual(before.includes(id) ? before : [...before, id]);
  expect(packedValues(buffer, id)).toEqual(instanceValues(buffer, id));
}
