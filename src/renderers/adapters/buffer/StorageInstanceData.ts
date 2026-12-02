import type { Node, StorageBufferNode } from 'three/webgpu';
import { StorageBufferAttribute } from 'three/webgpu';
import { storage } from 'three/tsl';
import type { InstanceBuffer, InstanceDataAdapter, InstanceItemReader } from '../../../core/InstanceBuffer.js';

export interface StorageUploadStrategy {
  uploadRange(attribute: StorageBufferAttribute, start: number, end: number): boolean;
  scatter(attribute: StorageBufferAttribute, buffer: InstanceBuffer): boolean;
  release(attribute: StorageBufferAttribute): void;
}

const emptyAttribute = new StorageBufferAttribute(new Float32Array(16), 1);
/** Fixed cost of a compute scatter (record and parameter writes, dispatch and submission), measured in range elements (64 KiB). */
const scatterFixedCost = 16384;
/** Cost of one scattered value and of one record beyond its values, measured in range elements. */
const scatterValueCost = 4;
const scatterRecordCost = 24;

class StorageItemReader implements InstanceItemReader {
  private readonly _node: StorageBufferNode<'vec4'>;
  private readonly _first: Node<'int'>;

  public constructor(node: StorageBufferNode<'vec4'>, first: Node<'int'>) {
    this._node = node;
    this._first = first;
  }

  public row(row: Node<'int'> | number): Node<'vec4'> {
    return this._node.element(row === 0 ? this._first : this._first.add(row));
  }
}

/** @internal */
export class StorageInstanceData implements InstanceDataAdapter {
  public readonly recordHeader = 1;
  public readonly scatterFixedCost = scatterFixedCost;
  public readonly scatterValueCost = scatterValueCost;
  public readonly scatterRecordCost = scatterRecordCost;
  public attribute: StorageBufferAttribute = emptyAttribute;
  private readonly _buffer: InstanceBuffer;
  private readonly _uploads: StorageUploadStrategy;
  private readonly _maxBytes: number;
  private _rowNode: StorageBufferNode<'vec4'> | null = null;

  public constructor(buffer: InstanceBuffer, uploads: StorageUploadStrategy, maxBytes = Infinity) {
    this._buffer = buffer;
    this._uploads = uploads;
    this._maxBytes = maxBytes;
  }

  public getArrayLength(capacity: number): number {
    const length = capacity * this._buffer.itemSize;

    if (length * 4 > this._maxBytes) throw new RangeError(`The instance data buffer would exceed the maximum storage buffer binding size (${String(this._maxBytes)} bytes).`);
    return length;
  }

  public resize(): void {
    const buffer = this._buffer;
    const array = buffer.array;
    const previous = this.attribute;
    const attribute = array.length === 0 ? emptyAttribute : new StorageBufferAttribute(array, 1);

    this.attribute = attribute;
    if (this._rowNode !== null) {
      this._rowNode.value = attribute;
    }

    if (previous !== emptyAttribute) {
      this.release(previous);
    }
  }

  public uploadRange(start: number, end: number): void {
    const itemSize = this._buffer.itemSize;

    if (!this._uploads.uploadRange(this.attribute, start * itemSize, end * itemSize)) {
      this.attribute.needsUpdate = true;
    }
  }

  public uploadScatter(): void {
    if (!this._uploads.scatter(this.attribute, this._buffer)) {
      this.attribute.needsUpdate = true;
    }
  }

  public createItemReader(id: Node<'int'>): InstanceItemReader {
    const attribute = this.attribute;
    const node = this._rowNode ??= storage(attribute, 'vec4', attribute.array.length / 4).toReadOnly();

    return new StorageItemReader(node, id.mul(this._buffer.itemSize / 4));
  }

  public dispose(): void {
    if (this.attribute !== emptyAttribute) {
      this.release(this.attribute);
    }
  }

  private release(attribute: StorageBufferAttribute): void {
    this._uploads.release(attribute);
    attribute.dispose();
  }
}
