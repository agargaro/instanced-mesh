import type { InstanceBuffer, InstanceDataAdapter } from '../../src/core/InstanceBuffer.js';

/** Linear CPU-only data adapter without renderer resources. */
export class TestBufferAdapter implements InstanceDataAdapter {
  public readonly recordHeader = 1;
  public readonly scatterFixedCost = 0;
  public readonly scatterValueCost = 2;
  public readonly scatterRecordCost = 8;

  public constructor(private readonly _buffer: InstanceBuffer) {}

  public getArrayLength(capacity: number): number { return capacity * this._buffer.itemSize; }

  public resize(): void {}

  public uploadRange(): void {}

  public uploadScatter(): void {}

  public createNode(): never {
    throw new Error('TestBufferAdapter only supports CPU tests.');
  }

  public createItemReader(): never {
    throw new Error('TestBufferAdapter only supports CPU tests.');
  }

  public dispose(): void {}
}
