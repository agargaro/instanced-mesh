import { InstanceBuffer } from '../../../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../../../core/InstancedMesh2.js';
import type { InstanceUploadObserver } from '../../../core/InstanceBuffer.js';

const histories = new WeakMap<InstanceBuffer, InstanceMatrixHistory>();

export class InstanceMatrixHistory implements InstanceUploadObserver {
  public readonly previous: InstanceBuffer;
  private readonly _source: InstanceBuffer;
  private _sourceArray: Float32Array;
  private _mirror: Float32Array;
  private _frameId = -1;
  private _owners = 1;
  private _pending: Uint8Array;
  private _pendingCount = 0;

  public static get(source: InstanceBuffer): InstanceMatrixHistory | undefined {
    return histories.get(source);
  }

  /** Shared history of the source buffer; a new one waits for the first draw of every active ID of the owner. */
  public static acquire(source: InstanceBuffer, owner: InstancedMesh2): InstanceMatrixHistory {
    const existing = histories.get(source);

    if (existing !== undefined) {
      existing._owners++;
      return existing;
    }

    const history = new InstanceMatrixHistory(source, owner);

    histories.set(source, history);
    return history;
  }

  private constructor(source: InstanceBuffer, owner: InstancedMesh2) {
    const array = source.array;

    this._source = source;
    this._sourceArray = array;
    const pending = new Uint8Array(array.length / 12);
    let pendingCount = 0;

    for (let id = 0, l = owner._instanceIdEnd; id < l; id++) {
      if (!owner.getActiveAt(id)) continue;
      pending[id] = 1;
      pendingCount++;
    }

    this._pending = pending;
    this._pendingCount = pendingCount;
    this.previous = new InstanceBuffer(12, array.length / 12);
    this.previous.array.set(array);
    this._mirror = this.previous.array;
    source.uploadObserver = this;
  }

  /** Starts a new identity for a reused or new ID: its previous matrix follows the current one until its first draw. */
  public reset(id: number): void {
    this.syncLayout();
    const pending = this._pending;

    if (pending[id] === 0) {
      pending[id] = 1;
      this._pendingCount++;
    }
  }

  /** Runs at every draw before the source upload; the first draw of a frame uploads the previous buffer. */
  public prepare(frameId: number, indices: Uint32Array, count: number): void {
    const startsFrame = this._frameId !== frameId;

    if (startsFrame) {
      this._frameId = frameId;
      this.applyMirror();
    }

    this.syncLayout();
    if (this._pendingCount !== 0) {
      this.initializeDrawn(indices, count, startsFrame);
    }

    if (startsFrame) {
      this.previous.prepare();
    }
  }

  /** Copies what the source just uploaded into the mirror and marks it for the next frame. */
  public onUpload(): void {
    this.syncLayout();

    const changes = this._source.changes;

    if (changes.listsAll()) {
      this.copyChanges();
    } else {
      this.copyRange(changes.rangeStart, changes.rangeEnd + 1);
    }
  }

  public release(): void {
    if (--this._owners !== 0) return;
    histories.delete(this._source);
    this._source.uploadObserver = null;
    this.previous.adapter.dispose();
  }

  private copyChanges(): void {
    const source = this._source;
    const changes = source.changes;
    const ids = changes.ids;
    const array = source.array;
    const mirror = this._mirror;
    const previous = this.previous;
    const marks = mirror === previous.array;

    for (let i = 0, l = changes.count; i < l; i++) {
      const id = ids[i];

      copyMatrix(mirror, id * 12, array, id * 12);
      if (marks) {
        previous.markDirty(id);
      }
    }
  }

  private copyRange(start: number, end: number): void {
    const mirror = this._mirror;
    const previous = this.previous;

    mirror.set(this._source.array.subarray(start * 12, end * 12), start * 12);
    if (mirror === previous.array) {
      previous.markRangeDirty(start, end);
    }
  }

  private applyMirror(): void {
    const mirror = this._mirror;
    const previous = this.previous;

    if (mirror === previous.array) return;

    previous.array.set(mirror);
    previous.markAllDirty();
    this._mirror = previous.array;
  }

  // eslint-disable-next-line max-lines-per-function -- hot path: runs on every draw, over the drawn slots
  private initializeDrawn(indices: Uint32Array, count: number, startsFrame: boolean): void {
    const pending = this._pending;
    let pendingCount = this._pendingCount;
    let runStart = 0;
    let runEnd = 0;

    for (let slot = 0; slot < count; slot++) {
      const id = indices[slot];

      if (pending[id] === 0) continue;
      this.initialize(id, startsFrame);
      if (!startsFrame && id !== runEnd) {
        this.uploadRun(runStart, runEnd);
        runStart = id;
      }

      runEnd = id + 1;
      if (--pendingCount === 0) break;
    }

    if (!startsFrame) {
      this.uploadRun(runStart, runEnd);
    }

    this._pendingCount = pendingCount;
  }

  private initialize(id: number, startsFrame: boolean): void {
    copyMatrix(this.previous.array, id * 12, this._source.array, id * 12);
    this._pending[id] = 0;
    if (startsFrame) {
      this.previous.markDirty(id);
    }
  }

  private uploadRun(start: number, end: number): void {
    if (end > start) {
      this.previous.adapter.uploadRange(start, end);
    }
  }

  private syncLayout(): void {
    this.syncSettings();
    if (this._sourceArray !== this._source.array) {
      this.syncArray();
    }
  }

  private syncSettings(): void {
    const source = this._source;
    const previous = this.previous;

    if (previous.partialUpdate !== source.partialUpdate) {
      previous.partialUpdate = source.partialUpdate;
    }
  }

  private syncArray(): void {
    const source = this._source;
    const previous = this.previous;
    const array = source.array;
    const capacity = array.length / 12;
    const oldLength = previous.array.length;

    if (array.length > oldLength) {
      previous.increaseCapacity(capacity);
      previous.array.set(array.subarray(oldLength), oldLength);
    } else {
      previous.decreaseCapacity(capacity);
    }

    if (this._pending.length !== capacity) {
      this.resizePending(capacity);
    }

    this._sourceArray = array;
    this._mirror = array.slice();
  }

  private resizePending(capacity: number): void {
    const pending = new Uint8Array(capacity);
    const old = this._pending;
    let pendingCount = 0;

    for (let id = 0, l = Math.min(capacity, old.length); id < l; id++) {
      if (old[id] === 0) continue;
      pending[id] = 1;
      pendingCount++;
    }

    this._pending = pending;
    this._pendingCount = pendingCount;
  }
}

function copyMatrix(target: Float32Array, targetOffset: number, source: Float32Array, sourceOffset: number): void {
  target[targetOffset] = source[sourceOffset];
  target[targetOffset + 1] = source[sourceOffset + 1];
  target[targetOffset + 2] = source[sourceOffset + 2];
  target[targetOffset + 3] = source[sourceOffset + 3];
  target[targetOffset + 4] = source[sourceOffset + 4];
  target[targetOffset + 5] = source[sourceOffset + 5];
  target[targetOffset + 6] = source[sourceOffset + 6];
  target[targetOffset + 7] = source[sourceOffset + 7];
  target[targetOffset + 8] = source[sourceOffset + 8];
  target[targetOffset + 9] = source[sourceOffset + 9];
  target[targetOffset + 10] = source[sourceOffset + 10];
  target[targetOffset + 11] = source[sourceOffset + 11];
}
