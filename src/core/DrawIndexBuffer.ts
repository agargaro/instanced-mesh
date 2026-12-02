import type { Mesh } from 'three';

import { getRendererContext } from '../install/ActiveInstallation.js';
import type { Node } from 'three/webgpu';

export interface DrawIndexAttributeFlags {
  readonly isDrawIndexAttribute?: boolean;
}

export interface DrawIndexAdapter {
  resize(): void;
  prepare(count: number, reversed: boolean): void;
  createNode(index: Node<'uint'>): Node<'uint'>;
  createIdVarying(id: Node<'uint'>, name: string): Node<'uint'>;
  dispose(): void;
  detach(): void;
}

export class DrawIndexBuffer {
  /** Stable IDs by draw slot; the first `count` entries are drawn. Replaced on resize. */
  public array = new Uint32Array(0);
  /** Revision incremented by every selection, sort and successful resize; never by `orient`. */
  public version = 0;
  /** Whether the prefix is in descending depth order (back-to-front); meaningful only for a sorted prefix. */
  public reversed = false;
  public readonly adapter: DrawIndexAdapter;

  public constructor(owner: Mesh, capacity: number) {
    this.adapter = getRendererContext().createDrawIndexAdapter(this, owner);
    if (capacity > 0) {
      this.increaseCapacity(capacity);
    }
  }

  /** Prepares the first `count` indices for the next draw, in descending order when `reversed`. */
  public prepare(count: number, reversed = this.reversed): void {
    this.adapter.prepare(count, reversed);
  }

  /** Reverses the first count indices in place when their orientation differs from `reversed`, without changing `version`. */
  public orient(count: number, reversed: boolean): void {
    if (reversed === this.reversed) return;
    const array = this.array;

    for (let i = 0, j = count - 1; i < j; i++, j--) {
      const id = array[i];

      array[i] = array[j];
      array[j] = id;
    }

    this.reversed = reversed;
  }

  /** Copies the indices and orientation of `source`, which has the same capacity. */
  public copy(source: DrawIndexBuffer): void {
    this.array.set(source.array);
    this.reversed = source.reversed;
    this.version++;
  }

  public increaseCapacity(capacity: number): void {
    const srcArray = this.array;

    if (capacity > srcArray.length) {
      this.updateCapacity(capacity, srcArray);
    }
  }

  public decreaseCapacity(capacity: number): void {
    const srcArray = this.array;

    if (capacity < srcArray.length) {
      this.updateCapacity(capacity, srcArray.subarray(0, capacity));
    }
  }

  private updateCapacity(length: number, srcArray: Uint32Array): void {
    const dstArray = new Uint32Array(length);

    dstArray.set(srcArray);
    this.array = dstArray;
    this.version++;
    this.adapter.resize();
  }
}
