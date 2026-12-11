import { abs, clamp, float, floor, If, min, select } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { loopOnceCode, loopRepeatCode } from '../utils/animationRecords.js';

export interface FramePair {
  baked: Node<'bool'>;
  first: Node<'int'>;
  second: Node<'int'>;
  weight: Node<'float'>;
}

/**
 * Frame position of a playback row at `clock` after its loop style, and the first texel of the two frames around it or of the nearest
 * one. A row held at its last frame shows only that frame, as the first one with weight 0.
 */
export function createFramePair(row: Node<'vec4'>, clock: Node<'float'>, frameTexels: Node<'float'> | number, interpolate: boolean): FramePair {
  const code = row.x;
  const last = row.y;
  const loop = code.mod(4).toVar();
  const position = getFramePosition(row, clock, loop);
  const base = code.sub(loop).div(4);
  const baked = code.greaterThanEqual(0).toVar();

  if (!interpolate) {
    const nearest = base.add(min(floor(position.add(0.5)), last)).mul(frameTexels).toInt().toVar();

    return { baked, first: nearest, second: nearest, weight: float(0) };
  }

  const frame = min(floor(position), last.sub(1));
  const weight = position.sub(frame).toVar();
  const held = weight.greaterThanEqual(1);
  const first = base.add(frame).add(select(held, 1, 0)).mul(frameTexels).toInt().toVar();
  const second = typeof frameTexels === 'number' ? first.add(frameTexels) : first.add(frameTexels.toInt());

  return { baked, first, second: second.toVar(), weight: select(held, 0, weight).toVar() };
}

/** Crossfade weight of the current playback row at `clock` from a fade row: `clamp(clock · rate + phase, 0, 1)`. */
export function getFadeWeight(fadeRow: Node<'vec4'>, clock: Node<'float'>): Node<'float'> {
  return clamp(clock.mul(fadeRow.x).add(fadeRow.y), 0, 1).toVar();
}

/** Weight of the faded-out playback row against the oldest one, with nested fades. */
export function getInnerFadeWeight(fadeRow: Node<'vec4'>, clock: Node<'float'>): Node<'float'> {
  return clamp(clock.mul(fadeRow.z).add(fadeRow.w), 0, 1).toVar();
}

function getFramePosition(row: Node<'vec4'>, clock: Node<'float'>, loop: Node<'float'>): Node<'float'> {
  const last = row.y;
  const raw = clock.mul(row.z).add(row.w).toVar();
  const position = clamp(raw, 0, last).toVar();

  If(loop.equal(loopRepeatCode), () => {
    position.assign(raw.sub(last.mul(floor(raw.div(last)))));
  }).ElseIf(loop.notEqual(loopOnceCode), () => {
    const period = last.mul(2);

    position.assign(last.sub(abs(raw.sub(period.mul(floor(raw.div(period)))).sub(last))));
  });

  return position;
}
