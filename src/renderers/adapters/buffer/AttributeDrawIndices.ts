import type { Object3D, BufferAttribute } from 'three';
import { InstancedBufferAttribute } from 'three';
import type { Node } from 'three/webgpu';
import { instancedBufferAttribute, varyingProperty } from 'three/tsl';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../../core/DrawIndexBuffer.js';
import { disposeRenderObjects } from '../../../install/node/RenderObjectRegistry.js';

export interface AttributeUploadStrategy {
  upload(attribute: BufferAttribute): boolean;
}

const emptyAttribute = new InstancedBufferAttribute(new Uint32Array(1), 1);

/** @internal */
export class AttributeDrawIndices implements DrawIndexAdapter {
  public attribute: InstancedBufferAttribute = emptyAttribute;
  private readonly _buffer: DrawIndexBuffer;
  private readonly _owner: Object3D;
  private readonly _uploads: AttributeUploadStrategy;
  private _version = 0;
  private _reversed = false;

  public constructor(buffer: DrawIndexBuffer, owner: Object3D, uploads: AttributeUploadStrategy) {
    this._buffer = buffer;
    this._owner = owner;
    this._uploads = uploads;
  }

  public resize(): void {
    const buffer = this._buffer;
    const array = buffer.array;
    const previous = this.attribute;
    this.attribute = array.length === 0 ? emptyAttribute : new InstancedBufferAttribute(array, 1);
    if (previous !== emptyAttribute) {
      previous.dispose();
    }

    this._version = buffer.version;
    this._reversed = buffer.reversed;
    disposeRenderObjects(this._owner);
  }

  public prepare(count: number, reversed: boolean): void {
    if (count === 0) return;
    const buffer = this._buffer;
    buffer.orient(count, reversed);
    const version = buffer.version;
    if (version === this._version && reversed === this._reversed) return;

    const attribute = this.attribute;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, Math.min(count, buffer.array.length));
    if (!this._uploads.upload(attribute)) {
      attribute.needsUpdate = true;
    }

    this._version = version;
    this._reversed = reversed;
  }

  public createNode(_index: Node<'uint'>): Node<'uint'> {
    return instancedBufferAttribute(this.attribute, 'uint');
  }

  /** The ID crosses stages as an interpolated float rounded back to `uint`, exact below 2^24. */
  public createIdVarying(id: Node<'uint'>, name: string): Node<'uint'> {
    const idVarying = varyingProperty('float', name);

    idVarying.assign(id.toFloat());

    return idVarying.add(0.5).toUint();
  }

  public dispose(): void {
    if (this.attribute !== emptyAttribute) {
      this.attribute.dispose();
    }
  }

  public detach(): void {
    this.dispose();
  }
}
