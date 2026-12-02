const minRecords = 64;

export interface ScatterCosts {
  readonly scatterFixedCost: number;
  readonly scatterValueCost: number;
  readonly scatterRecordCost: number;
}

export class InstanceChanges {
  public readonly itemSize: number;
  /** Elements before the values of a scatter record: the ID, then the adapter's padding. */
  public readonly recordHeader: number;
  public readonly recordStride: number;
  /** Elements one scatter costs regardless of its records (the GPU pass and its submission). */
  public readonly scatterFixedCost: number;
  /** Elements one scattered instance costs. */
  public readonly scatterInstanceCost: number;

  /** Lowest changed instance; greater than `rangeEnd` when nothing changed. */
  public rangeStart = 0;
  public rangeEnd = -1;

  /** IDs changed since the last upload, in mark order: complete while `count` is below the list limit. */
  public ids = new Uint32Array(0);
  public count = 0;
  private _isListed = new Uint32Array(0);
  private _capacity = 0;
  private _scatterLimit = 0;
  private _listLimit = 0;

  /** Per listed ID: the ID (written through `recordsUint`), the padding and the values. */
  public records = new Float32Array(0);
  public recordsUint = new Uint32Array(0);

  public constructor(itemSize: number, recordHeader: number, costs: ScatterCosts) {
    this.itemSize = itemSize;
    this.recordHeader = recordHeader;
    this.recordStride = itemSize + recordHeader;
    this.scatterFixedCost = costs.scatterFixedCost;
    this.scatterInstanceCost = itemSize * costs.scatterValueCost + costs.scatterRecordCost;
  }

  /** Lists the ID while the list is open; once it stopped, widens the changed range. */
  public mark(id: number): void {
    if (this.count < this._listLimit) {
      this.listChange(id);
    } else {
      this.extendRange(id);
    }
  }

  /** Widens the changed range to the instances from `start` to `end` (excluded) and stops the list. */
  public markRange(start: number, end: number): void {
    this._listLimit = 0;
    if (start < this.rangeStart) {
      this.rangeStart = start;
    }

    if (end - 1 > this.rangeEnd) {
      this.rangeEnd = end - 1;
    }
  }

  public listsAll(): boolean {
    return this.count < this._listLimit;
  }

  /** Whether the list is complete and scattering it costs less than uploading the changed range. */
  public isScatterCheaper(): boolean {
    const count = this.count;

    if (count >= this._listLimit) return false;

    const itemSize = this.itemSize;
    const rangeCost = (this.rangeEnd - this.rangeStart + 1) * itemSize;

    return count * this.scatterInstanceCost + this.scatterFixedCost < rangeCost;
  }

  /** Writes the record of every listed instance (its ID and current values in `array`) into `records`, for a scatter. */
  // eslint-disable-next-line max-lines-per-function -- hot path: runs on every scatter upload; the allocation check moved to a method measured 15% slower
  public pack(array: Float32Array): void {
    const count = this.count;
    const stride = this.recordStride;

    if (count * stride > this.records.length) {
      this.allocateRecords(count);
    }

    const records = this.records;
    const recordsUint = this.recordsUint;
    const ids = this.ids;
    const itemSize = this.itemSize;
    const header = this.recordHeader;

    for (let i = 0; i < count; i++) {
      const id = ids[i];
      const record = i * stride;
      const target = record + header;
      const source = id * itemSize;

      recordsUint[record] = id;
      for (let j = 0; j < itemSize; j++) {
        records[target + j] = array[source + j];
      }
    }
  }

  /** Sizes the tracking for a buffer array of `length` elements, with nothing listed; the caller then clears the changes. */
  public resize(length: number): void {
    const capacity = length / this.itemSize;

    this._capacity = capacity;
    this._scatterLimit = Math.max(0, Math.ceil((length - this.scatterFixedCost) / this.scatterInstanceCost));
    this._isListed = new Uint32Array(Math.ceil(capacity / 32));
    this.ids = new Uint32Array(this._scatterLimit);
    this.count = 0;
    this.records = new Float32Array(0);
    this.recordsUint = new Uint32Array(0);
  }

  /** Empties the list after an upload, then opens an empty one when `listing`, otherwise covers the whole buffer. */
  public clear(listing: boolean): void {
    const isListed = this._isListed;
    const ids = this.ids;

    for (let i = 0, l = this.count; i < l; i++) {
      isListed[ids[i] >>> 5] = 0;
    }

    this.count = 0;
    if (listing) {
      this.startListing();
    } else {
      this.stopListing();
    }
  }

  /** Opens an empty list with an empty range; requires no change since the last upload. */
  public startListing(): void {
    this.rangeStart = this._capacity;
    this.rangeEnd = -1;
    this._listLimit = this._scatterLimit;
  }

  /** Closes the list and covers the whole buffer: until the next upload, marks only widen the covered range. */
  public stopListing(): void {
    this.rangeStart = 0;
    this.rangeEnd = this._capacity - 1;
    this._listLimit = 0;
  }

  private listChange(id: number): void {
    const word = id >>> 5;
    const bit = 1 << (id & 31);
    const isListed = this._isListed;
    const bits = isListed[word];

    if ((bits & bit) !== 0) return;

    isListed[word] = bits | bit;
    this.ids[this.count++] = id;
    this.extendRange(id);
  }

  private extendRange(id: number): void {
    if (id < this.rangeStart) {
      this.rangeStart = id;
    }

    if (id > this.rangeEnd) {
      this.rangeEnd = id;
    }
  }

  private allocateRecords(count: number): void {
    const capacity = Math.min(Math.max(count * 2, minRecords), this._scatterLimit);
    const records = new Float32Array(capacity * this.recordStride);

    this.records = records;
    this.recordsUint = new Uint32Array(records.buffer);
  }
}
