import { vi } from 'vitest';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { listedIds } from './changeList.js';

/** CPU model of the GPU resource of a previous-matrix buffer, built only from the adapter calls. */
export interface PreviousGpu {
  /** Matrices the GPU resource holds. */
  array: Float32Array;
  /** Uploads in call order: `range <start>-<end>` or `scatter <ids>`. */
  readonly uploads: string[];
  /** Emulates a draw binding the resource: a resource replaced since the last bind is created from the current array. */
  bind(): void;
}

function copy(target: Float32Array, source: Float32Array, start: number, end: number): void {
  for (let i = start; i < end; i++) target[i] = source[i];
}

/** Follows the uploads of `previous` (ranges, scatters and replaced resources) without GPU work. */
export function trackPreviousGpu(previous: InstanceBuffer): PreviousGpu {
  const adapter = previous.adapter;
  const resize = adapter.resize.bind(adapter);
  let replaced = false;
  const gpu: PreviousGpu = {
    array: previous.array.slice(),
    uploads: [],
    bind(): void {
      if (!replaced) return;
      gpu.array = previous.array.slice();
      replaced = false;
    }
  };
  vi.spyOn(adapter, 'uploadRange').mockImplementation((start, end) => {
    copy(gpu.array, previous.array, start * previous.itemSize, end * previous.itemSize);
    gpu.uploads.push(`range ${String(start)}-${String(end)}`);
  });
  vi.spyOn(adapter, 'uploadScatter').mockImplementation(() => {
    const ids = listedIds(previous);
    for (const id of ids) copy(gpu.array, previous.array, id * previous.itemSize, (id + 1) * previous.itemSize);
    gpu.uploads.push(`scatter ${ids.join(',')}`);
  });
  vi.spyOn(adapter, 'resize').mockImplementation((capacity) => {
    resize(capacity);
    replaced = true;
  });
  return gpu;
}
