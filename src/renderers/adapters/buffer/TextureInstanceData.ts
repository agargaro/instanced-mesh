import { DataTexture, FloatType, RGBAFormat } from 'three';
import type { Node, TextureNode } from 'three/webgpu';
import { int, ivec2 } from 'three/tsl';
import type { InstanceBuffer, InstanceDataAdapter, InstanceItemReader } from '../../../core/InstanceBuffer.js';
import { dataTextureNode } from '../../../nodes/DataTextureNode.js';

export interface TextureUploadStrategy {
  uploadRange(texture: DataTexture, start: number, end: number): boolean;
  scatter(texture: DataTexture, buffer: InstanceBuffer): boolean;
  release(texture: DataTexture): void;
  dispose(): void;
}

const channels = 4;
const emptyTexture = createTexture(new Float32Array(channels), 1);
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
  /** Texels per texture row (and rows: the texture is square). */
  public rowCount = 0;
  private readonly _buffer: InstanceBuffer;
  private readonly _uploads: TextureUploadStrategy;
  private readonly _pixelsPerInstance: number;
  private readonly _maxSize: number;
  private _node: TextureNode | null = null;
  private _widthNode: Node<'int'> | null = null;

  public constructor(buffer: InstanceBuffer, uploads: TextureUploadStrategy, maxSize = Infinity) {
    this._buffer = buffer;
    this._uploads = uploads;
    this._pixelsPerInstance = buffer.itemSize / channels;
    this._maxSize = maxSize;
  }

  public getArrayLength(capacity: number): number {
    const pixelsPerInstance = this._pixelsPerInstance;
    const width = Math.ceil(Math.sqrt(capacity / pixelsPerInstance)) * pixelsPerInstance;

    if (width > this._maxSize) throw new RangeError(`The instance data texture would exceed the maximum texture size (${String(this._maxSize)}).`);
    return width * width * channels;
  }

  public resize(): void {
    const buffer = this._buffer;
    const array = buffer.array;
    const rowCount = Math.sqrt(array.length / channels);
    const previous = this.texture;
    const dataTexture = array.length === 0 ? emptyTexture : createTexture(array, rowCount);

    this.texture = dataTexture;
    this.rowCount = rowCount;
    if (this._node !== null) {
      this._node.value = dataTexture;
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

  /** Rows of an item never cross texture rows: its first texel is resolved once and each row is the next texel. */
  public createItemReader(id: Node<'int'>): InstanceItemReader {
    const node = this._node ??= dataTextureNode(this.texture);
    const width = this._widthNode ??= (node.size(int(0)) as Node<'uvec2'>).x.toInt();
    const first = id.mul(this._pixelsPerInstance);
    const y = first.div(width);

    return new TextureItemReader(node, first.sub(y.mul(width)), y);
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

function createTexture(array: Float32Array, size: number): DataTexture {
  const dataTexture = new DataTexture(array, size, size, RGBAFormat, FloatType);

  dataTexture.needsUpdate = true;
  return dataTexture;
}
