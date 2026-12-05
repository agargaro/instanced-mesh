/** Values of one playback row: code (`4 · firstFrame + loop`, `-1` when not baked), last frame, rate and phase. */
export const playbackRowSize = 4;
/** Offsets in a record of the faded-out row, the fade row and, with nested fades, the oldest faded-out row. */
export const previousRowOffset = playbackRowSize;
export const fadeRowOffset = 2 * playbackRowSize;
export const oldestRowOffset = 3 * playbackRowSize;
/** Record size per crossfade level: one playback row, plus a faded-out row and a fade row, plus the oldest faded-out row. */
export const crossFadeRecordSizes = [playbackRowSize, 3 * playbackRowSize, 4 * playbackRowSize];
export const nestedRecordSize = 4 * playbackRowSize;
/** Loop codes of playback rows. */
export const loopOnceCode = 0;
export const loopRepeatCode = 1;
export const loopPingPongCode = 2;

/** Crossfade level of records of `itemSize` values. */
export function getCrossFadeLevel(itemSize: number): 0 | 1 | 2 {
  if (itemSize === playbackRowSize) return 0;

  return itemSize === nestedRecordSize ? 2 : 1;
}

export function getRowLoop(code: number): number {
  return code % 4;
}

export function getRowFirstFrame(code: number): number {
  return (code - code % 4) / 4;
}

/** Writes a row that plays nothing: the captured or bind pose of the instance. */
export function writeStoppedRow(out: Float32Array, offset: number): void {
  out[offset] = -1;
  out[offset + 1] = 0;
  out[offset + 2] = 0;
  out[offset + 3] = 0;
}

/**
 * Writes a fade row whose weight of the current row is `clock · weightRate + weightPhase`, without nested fade; rate 0 and phase
 * 1 mean no fade.
 */
export function writeFadeRow(out: Float32Array, offset: number, weightRate: number, weightPhase: number): void {
  out[offset] = weightRate;
  out[offset + 1] = weightPhase;
  out[offset + 2] = 0;
  out[offset + 3] = 1;
}

/** Writes the record of an instance that plays nothing, with no fade when the record has crossfade rows. */
export function writeStoppedRecord(out: Float32Array, offset: number, itemSize: number): void {
  writeStoppedRow(out, offset);

  if (itemSize === playbackRowSize) return;

  writeStoppedRow(out, offset + previousRowOffset);
  writeFadeRow(out, offset + fadeRowOffset, 0, 1);
  if (itemSize === nestedRecordSize) {
    writeStoppedRow(out, offset + oldestRowOffset);
  }
}

export function writeStoppedRecords(out: Float32Array, start: number, end: number, itemSize: number): void {
  for (let offset = start; offset < end; offset += itemSize) {
    writeStoppedRecord(out, offset, itemSize);
  }
}

/** Unlooped frame position of a playing row at `clock`. */
export function getRawFramePosition(record: Float32Array, offset: number, clock: number): number {
  return clock * record[offset + 2] + record[offset + 3];
}

/** Frame position after the loop style, between 0 and the last frame, as the shaders compute it. */
export function applyLoop(position: number, loop: number, last: number): number {
  if (loop === loopOnceCode) return Math.min(Math.max(position, 0), last);
  if (loop === loopRepeatCode) return position - last * Math.floor(position / last);

  const period = 2 * last;
  const phase = position - period * Math.floor(position / period);

  return last - Math.abs(phase - last);
}

/** Unlooped position reduced to one loop period, so a new rate keeps the shown frame and precision. */
export function reduceFramePosition(position: number, loop: number, last: number): number {
  if (loop === loopOnceCode) return Math.min(Math.max(position, 0), last);

  const period = loop === loopRepeatCode ? last : 2 * last;

  return position - period * Math.floor(position / period);
}

/** Weight of the current row against the faded-out rows. */
export function getFadeWeight(record: Float32Array, fadeOffset: number, clock: number): number {
  return Math.min(Math.max(clock * record[fadeOffset] + record[fadeOffset + 1], 0), 1);
}

/** Weight of the faded-out row against the oldest one, with nested fades. */
export function getInnerFadeWeight(record: Float32Array, fadeOffset: number, clock: number): number {
  return Math.min(Math.max(clock * record[fadeOffset + 2] + record[fadeOffset + 3], 0), 1);
}

/** Frame position of a playing row at `clock` after its loop style, between 0 and its last frame. */
export function getFramePosition(record: Float32Array, offset: number, clock: number): number {
  return applyLoop(getRawFramePosition(record, offset, clock), getRowLoop(record[offset]), record[offset + 1]);
}

/** Writes `count` values interpolated between `frames` at `first` and at `first + stride`, as `a · (1 - weight) + b · weight`. */
export function writeInterpolatedRows(out: Float32Array, frames: Float32Array, first: number, stride: number, count: number, weight: number): void {
  const second = first + stride;

  for (let i = 0; i < count; i++) {
    out[i] = frames[first + i] * (1 - weight) + frames[second + i] * weight;
  }
}

/** Blends `count` values of `from` into `out` as `from · (1 - weight) + out · weight`. */
export function blendRows(out: Float32Array, from: Float32Array, count: number, weight: number): void {
  for (let i = 0; i < count; i++) {
    out[i] = from[i] * (1 - weight) + out[i] * weight;
  }
}
