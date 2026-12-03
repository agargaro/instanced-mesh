import { getRendererContext } from '../install/ActiveInstallation.js';
import { InstanceChanges } from './InstanceChanges.js';
import type { ScatterCosts } from './InstanceChanges.js';
import type { Node } from 'three/webgpu';

/** Per-ID data channel of an `InstancedMesh2`. */
export interface InstanceDataBuffer {
  /**
   * Whether uploads cover only the changed instances; otherwise any change uploads the whole buffer.
   * @default true
   */
  partialUpdate: boolean;
}

export interface InstanceUploadObserver {
  onUpload(): void;
}

export interface InstanceItemReader {
  row(row: Node<'int'> | number): Node<'vec4'>;
}

export interface InstanceDataAdapter extends ScatterCosts {
  readonly recordHeader: number;
  getArrayLength(capacity: number): number;
  /** Replaces the GPU resource with one for the new array, laid out for `capacity` as `getArrayLength` sized it. */
  resize(capacity: number): void;
  uploadRange(start: number, end: number): void;
  uploadScatter(): void;
  createItemReader(id: Node<'int'>): InstanceItemReader;
  dispose(): void;
}

export class InstanceBuffer implements InstanceDataBuffer {
  public readonly itemSize: number;
  public readonly adapter: InstanceDataAdapter;
  public readonly changes: InstanceChanges;
  /** Includes adapter padding. Replaced on resize. */
  public array: Float32Array = new Float32Array(0);

  /** Incremented by every change and resize. */
  public version = 0;
  /** Version held by the GPU resource. */
  public uploadedVersion = 0;
  public uploadObserver: InstanceUploadObserver | null = null;
  private _partialUpdate = true;

  public constructor(itemSize: number, capacity: number) {
    this.itemSize = itemSize;
    const adapter = getRendererContext().createDataAdapter(this);

    this.adapter = adapter;
    this.changes = new InstanceChanges(itemSize, adapter.recordHeader, adapter);
    if (capacity > 0) {
      this.increaseCapacity(capacity);
    }
  }

  public get partialUpdate(): boolean { return this._partialUpdate; }
  public set partialUpdate(value: boolean) {
    this._partialUpdate = value;
    if (!value) {
      this.changes.stopListing();
    } else if (this.version === this.uploadedVersion) {
      this.changes.startListing();
    }
  }

  public markDirty(id: number): void {
    this.version++;

    if (this._partialUpdate) {
      this.changes.mark(id);
    }
  }

  public markAllDirty(): void {
    this.version++;
    this.changes.stopListing();
  }

  public markRangeDirty(start: number, end: number): void {
    this.version++;
    this.changes.markRange(start, end);
  }

  /** Uploads the changes since the last upload. */
  public prepare(): void {
    const version = this.version;

    if (version === this.uploadedVersion) return;

    const changes = this.changes;

    if (changes.isScatterCheaper()) {
      this.adapter.uploadScatter();
    } else if (changes.rangeStart <= changes.rangeEnd) {
      this.adapter.uploadRange(changes.rangeStart, changes.rangeEnd + 1);
    }

    if (this.version !== version) return;

    const observer = this.uploadObserver;

    if (observer !== null) {
      observer.onUpload();
    }

    this.clearChanges();
  }

  public increaseCapacity(capacity: number): Float32Array {
    const source = this.array;
    const length = this.adapter.getArrayLength(capacity);

    if (length > source.length) {
      this.replaceArray(length, source, capacity);
    }

    return this.array;
  }

  public decreaseCapacity(capacity: number): void {
    const source = this.array;
    const length = this.adapter.getArrayLength(capacity);

    if (length >= source.length) return;

    this.replaceArray(length, source.subarray(0, length), capacity);
  }

  private replaceArray(length: number, source: Float32Array, capacity: number): void {
    const array = new Float32Array(length);

    array.set(source);
    this.array = array;
    this.changes.resize(length);
    this.version++;
    this.clearChanges();
    this.adapter.resize(capacity);
  }

  private clearChanges(): void {
    this.changes.clear(this._partialUpdate);
    this.uploadedVersion = this.version;
  }
}
