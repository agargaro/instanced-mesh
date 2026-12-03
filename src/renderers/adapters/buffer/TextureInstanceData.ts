import { DataTexture, FloatType, RGBAFormat } from 'three';
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import { ivec2, uniform } from 'three/tsl';
import type { InstanceBuffer, InstanceDataAdapter, InstanceItemReader } from '../../../core/InstanceBuffer.js';
import { dataTextureNode } from '../../../nodes/DataTextureNode.js';

export interface TextureUploadStrategy {
  uploadRange(texture: DataTexture, start: number, end: number): boolean;
  scatter(texture: DataTexture, buffer: InstanceBuffer): boolean;
  release(texture: DataTexture): void;
  dispose(): void;
}

const channels = 4;
const emptyTexture = createTexture(new Float32Array(channels), 1, 1);
/** Fixed cost of a point-draw scatter (staging upload, GL state save and restore, draw), measured in range elements (512 KiB). */
const scatterFixedCost = 131072;
/** Cost of one scattered value and of one record beyond its values, measured in range elements. */
const scatterValueCost = 2;
const scatterRecordCost = 8;

class TextureItemReader implements InstanceItemReader {
  private readonly _node: TextureNode;
  private readonly _x: Node<'int'>;
  private readonly _y: Node<'int'>;

  public constructor(node: TextureNode, x: Node<'int'>, y: Node<'int'>) {
    this._node = node;
    this._x = x;
    this._y = y;
  }

  public row(row: Node<'int'> | number): Node<'vec4'> {
    return this._node.load(ivec2(row === 0 ? this._x : this._x.add(row), this._y));
  }
}

/** @internal */
export class TextureInstanceData implements InstanceDataAdapter {
  public readonly recordHeader = channels;
  public readonly scatterFixedCost = scatterFixedCost;
  public readonly scatterValueCost = scatterValueCost;
  public readonly scatterRecordCost = scatterRecordCost;
  public texture: DataTexture = emptyTexture;
  /** Base-2 logarithm of the items per texture row. */
  public itemShift = 0;
  private readonly _buffer: InstanceBuffer;
  private readonly _uploads: TextureUploadStrategy;
  private readonly _pixelsPerInstance: number;
  private readonly _maxSize: number;
  private _node: TextureNode | null = null;
  private _shiftNode: UniformNode<'int', number> | null = null;

  public constructor(buffer: InstanceBuffer, uploads: TextureUploadStrategy, maxSize = Infinity) {
    this._buffer = buffer;
    this._uploads = uploads;
    this._pixelsPerInstance = buffer.itemSize / channels;
    this._maxSize = maxSize;
  }

  public getArrayLength(capacity: number): number {
    const itemsPerRow = getItemsPerRow(capacity, this._pixelsPerInstance, this._maxSize);

    return itemsPerRow * this._pixelsPerInstance * Math.ceil(capacity / itemsPerRow) * channels;
  }

  public resize(capacity: number): void {
    const array = this._buffer.array;
    const itemsPerRow = getItemsPerRow(capacity, this._pixelsPerInstance, this._maxSize);
    const width = itemsPerRow * this._pixelsPerInstance;
    const previous = this.texture;
    const dataTexture = array.length === 0 ? emptyTexture : createTexture(array, width, array.length / channels / width);

    this.texture = dataTexture;
    this.itemShift = 31 - Math.clz32(itemsPerRow);
    if (this._node !== null) {
      this._node.value = dataTexture;
    }

    if (this._shiftNode !== null) {
      this._shiftNode.value = this.itemShift;
    }

    if (previous !== emptyTexture) {
      this.release(previous);
    }
  }

  public uploadRange(start: number, end: number): void {
    const texelsPerInstance = this._pixelsPerInstance;

    if (!this._uploads.uploadRange(this.texture, start * texelsPerInstance, end * texelsPerInstance)) {
      this.texture.needsUpdate = true;
    }
  }

  public uploadScatter(): void {
    if (!this._uploads.scatter(this.texture, this._buffer)) {
      this.texture.needsUpdate = true;
    }
  }

  /** Items never cross texture rows and each row holds a power of two of them: the first texel comes from a shift and a mask. */
  public createItemReader(id: Node<'int'>): InstanceItemReader {
    const node = this._node ??= dataTextureNode(this.texture);
    const shift = this._shiftNode ??= uniform(this.itemShift, 'int');
    const y = id.shiftRight(shift);
    const column = id.sub(y.shiftLeft(shift));

    return new TextureItemReader(node, this._pixelsPerInstance === 1 ? column : column.mul(this._pixelsPerInstance), y);
  }

  public dispose(): void {
    if (this.texture !== emptyTexture) {
      this.release(this.texture);
    }
  }

  private release(dataTexture: DataTexture): void {
    this._uploads.release(dataTexture);
    dataTexture.dispose();
  }
}

/** Power of two of items per row closest below a square texture, raised until the rows fit `maxSize`. */
function getItemsPerRow(capacity: number, texels: number, maxSize: number): number {
  const side = Math.ceil(Math.sqrt(capacity / texels));
  let itemsPerRow = side > 1 ? 2 ** (31 - Math.clz32(side)) : 1;

  while (Math.ceil(capacity / itemsPerRow) > maxSize) {
    itemsPerRow *= 2;
  }

  if (itemsPerRow * texels > maxSize) throw new RangeError(`The instance data texture would exceed the maximum texture size (${String(maxSize)}).`);
  return itemsPerRow;
}

function createTexture(array: Float32Array, width: number, height: number): DataTexture {
  const dataTexture = new DataTexture(array, width, height, RGBAFormat, FloatType);

  dataTexture.needsUpdate = true;
  return dataTexture;
}
