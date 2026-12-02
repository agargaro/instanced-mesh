import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import type { InstanceDataBuffer } from '../../src/index.js';

/** Upload chosen by a data buffer in the last frame, as reported by its renderer adapter. */
export interface UploadReport {
  /** `range a–b`, `scatter n IDs`, `none`, or several uploads joined with `+`. */
  kind: string;
  /** Bytes sent to the GPU: the range values, or the scatter records (ID and values). */
  megabytes: number;
}

/**
 * Wraps the adapter of `data` to describe each upload it makes. Diagnostics only: the adapter and the change list are internal, and
 * the wrapped methods become own properties of the adapter.
 */
export function trackUploads(data: InstanceDataBuffer): { report: UploadReport; endFrame(): void } {
  const buffer = data as unknown as InstanceBuffer;
  const adapter = buffer.adapter;
  const uploadRange = adapter.uploadRange.bind(adapter);
  const uploadScatter = adapter.uploadScatter.bind(adapter);
  const report: UploadReport = { kind: 'none', megabytes: 0 };
  const kinds: string[] = [];
  let bytes = 0;

  adapter.uploadRange = (start: number, end: number): void => {
    kinds.push(`range ${String(start)}–${String(end)}`);
    bytes += (end - start) * buffer.itemSize * 4;
    uploadRange(start, end);
  };
  adapter.uploadScatter = (): void => {
    kinds.push(`scatter ${String(buffer.changes.count)} IDs`);
    bytes += buffer.changes.count * buffer.changes.recordStride * 4;
    uploadScatter();
  };

  return {
    report,
    endFrame(): void {
      report.kind = kinds.length === 0 ? 'none' : kinds.join(' + ');
      report.megabytes = Math.round(bytes / 1e4) / 100;
      kinds.length = 0;
      bytes = 0;
    }
  };
}
