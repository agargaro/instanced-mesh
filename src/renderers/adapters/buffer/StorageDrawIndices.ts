import type { Node, StorageBufferNode, UniformNode } from 'three/webgpu';
import { StorageBufferAttribute } from 'three/webgpu';
import { select, storage, uniform, varyingProperty } from 'three/tsl';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../../core/DrawIndexBuffer.js';
import type { NodeRendererInternals } from '../../../install/ThreeInternals.js';

const emptyAttribute = new StorageBufferAttribute(new Uint32Array(1), 1);

/** @internal */
export class StorageDrawIndices implements DrawIndexAdapter {
  /** Buffers by renderer call depth, all backed by the CPU array; only depths that draw allocate GPU memory. */
  public readonly attributes: StorageBufferAttribute[] = [emptyAttribute];
  private readonly _versions: number[] = [0];
  /** 1 when the current draw reads the prefix reversed, 0 otherwise. */
  public readonly reverseNode: UniformNode<'uint', number> = uniform(0, 'uint');
  /** Last drawn slot of the current draw. */
  public readonly lastNode: UniformNode<'uint', number> = uniform(0, 'uint');
  private readonly _buffer: DrawIndexBuffer;
  private readonly _renderer: NodeRendererInternals;
  private _node: StorageBufferNode<'uint'> | null = null;

  public constructor(buffer: DrawIndexBuffer, renderer: NodeRendererInternals) {
    this._buffer = buffer;
    this._renderer = renderer;
  }

  public resize(): void {
    const attributes = this.attributes;
    for (let i = 0, l = attributes.length; i < l; i++) {
      if (attributes[i] !== emptyAttribute) {
        attributes[i].dispose();
      }
    }
    attributes.length = this._versions.length = 0;
    this.addAttribute();
    if (this._node !== null) {
      this._node.value = attributes[0];
    }
  }

  // eslint-disable-next-line max-lines-per-function -- hot path: runs on every draw
  public prepare(count: number, reversed: boolean): void {
    const buffer = this._buffer;
    this.reverseNode.value = reversed !== buffer.reversed ? 1 : 0;
    this.lastNode.value = count > 0 ? count - 1 : 0;
    const callDepth = this._renderer._callDepth;
    const depth = callDepth > 0 ? callDepth : 0;
    const attributes = this.attributes;
    while (attributes.length <= depth) {
      this.addAttribute();
    }

    const attribute = attributes[depth];
    if (this._node !== null) {
      this._node.value = attribute;
    }

    const version = buffer.version;
    if (count === 0 || version === this._versions[depth]) return;

    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, Math.min(count, buffer.array.length));
    attribute.needsUpdate = true;
    this._versions[depth] = version;
  }

  public createNode(index: Node<'uint'>): Node<'uint'> {
    let node = this._node;
    if (node === null) {
      const attribute = this.attributes[0];
      node = storage(attribute, 'uint', attribute.array.length).toReadOnly();
      this._node = node;
    }
    return node.element(select(this.reverseNode.equal(1), this.lastNode.sub(index), index));
  }

  /** Flat varyings are native on WebGPU, so the ID crosses as a `uint`. */
  public createIdVarying(id: Node<'uint'>, name: string): Node<'uint'> {
    const idVarying = varyingProperty('uint', name);

    idVarying.assign(id);

    return idVarying;
  }

  public dispose(): void {
    const attributes = this.attributes;
    for (let i = 0, l = attributes.length; i < l; i++) {
      if (attributes[i] !== emptyAttribute) {
        attributes[i].dispose();
      }
    }
  }

  public detach(): void {
    this.dispose();
  }

  private addAttribute(): void {
    const buffer = this._buffer;
    const array = buffer.array;
    this.attributes.push(array.length === 0 ? emptyAttribute : new StorageBufferAttribute(array, 1));
    this._versions.push(buffer.version);
  }
}
