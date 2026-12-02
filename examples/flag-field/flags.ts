import { BufferGeometry, CylinderGeometry, Float32BufferAttribute, Mesh, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MorphAnimationBake } from '../../src/index.js';
import { FRAMES_PER_SECOND, gridIndex, simulateFlag } from './cloth.js';
import type { FlagFrames } from './cloth.js';

/** Flag cloth in meters, its simulated nodes, and the pole it flies from. */
const FLAG_WIDTH = 1.5;
const FLAG_HEIGHT = 1;
const COLUMNS = 33;
const ROWS = 21;
const POLE_HEIGHT = 4.2;
const POLE_RADIUS = 0.035;
/**
 * Height of the top of the hoist above the ground. It is the origin of the geometry, so the cloth stays within about 1.6 m of it and
 * its half-float vertex frames keep steps of 1 mm or less (they would be 2–4 mm with the origin on the ground).
 */
export const FLAG_TOP = POLE_HEIGHT - 0.08;
/** Gray of the pole, which the instance color tints only slightly, and the radius of the ball on its top, in the flag color. */
const POLE_SHADE = 0.16;
const FINIAL_RADIUS = 0.06;
/** Pole radius of each level relative to the nearest: far poles, under a pixel wide, would flicker in and out of view. */
const POLE_WIDENING = [1, 1, 1.6, 2.5];
/** Band across the middle of the flag, darker than the rest: two shades of the instance color. */
const BAND_SHADE = 0.42;
/**
 * Nodes of the simulated grid kept by each level along the fly and the hoist: every node (33 × 21), every second one (17 × 11),
 * every fourth one (9 × 6), and a few (5 × 5) for the farthest flags.
 */
const LEVEL_STRIDES: readonly (readonly [number, number])[] = [[1, 1], [2, 2], [4, 4], [8, 5]];

export type FlagAction = 'calm' | 'rise' | 'gust' | 'fall';

/** A flag ready for instancing: one geometry per level with a target per recorded frame, and the bake that plays them. */
export interface FlagAsset {
  /** Geometry of each level, finest first. */
  geometries: BufferGeometry[];
  bake: MorphAnimationBake;
  /** Bake clip of each action and its duration in seconds at speed 1. */
  clips: Record<FlagAction, number>;
  durations: Record<FlagAction, number>;
  frames: FlagFrames;
}

/**
 * Simulates the flag, builds a geometry per level whose targets are the recorded frames (absolute positions and normals, the
 * pole still) and bakes one clip per action as one-hot weights: frame `f` of a clip shows target `f` alone.
 */
export function createFlags(): FlagAsset {
  const frames = simulateFlag(COLUMNS, ROWS, FLAG_WIDTH, FLAG_HEIGHT, POLE_RADIUS);
  const geometries: BufferGeometry[] = [];
  for (let i = 0; i < LEVEL_STRIDES.length; i++) geometries.push(createLevel(frames, LEVEL_STRIDES[i][0], LEVEL_STRIDES[i][1], i));

  const source = new Mesh(geometries[0]);
  source.updateMorphTargets();
  const bake = new MorphAnimationBake(source, { precision: 'half' });
  const clips = {} as Record<FlagAction, number>;
  const durations = {} as Record<FlagAction, number>;
  for (let c = 0; c < frames.clips.length; c++) {
    const clip = frames.clips[c];
    const count = clip.frameCount + (clip.loop ? 1 : 0);
    const weights = new Float32Array(count * frames.frameCount);
    for (let f = 0; f < count; f++) weights[f * frames.frameCount + clip.firstFrame + (f % clip.frameCount)] = 1;
    const action = clip.name as FlagAction;
    clips[action] = bake.addFrames(weights, count, (count - 1) / FRAMES_PER_SECOND, clip.name);
    durations[action] = bake.getClipDuration(clips[action]);
  }
  return { geometries, bake, clips, durations, frames };
}

/**
 * Flag of level `level` (the grid nodes every `strideX` simulated nodes along the fly, every `strideY` along the hoist) merged with
 * its pole, with a target per recorded frame.
 */
function createLevel(frames: FlagFrames, strideX: number, strideY: number, level: number): BufferGeometry {
  const columns = (frames.columns - 1) / strideX + 1;
  const rows = (frames.rows - 1) / strideY + 1;
  const cloth = new BufferGeometry();
  cloth.setIndex(gridIndex(columns, rows));
  cloth.setAttribute('position', new Float32BufferAttribute(sampleFrame(frames.positions, frames, strideX, strideY, 0), 3));
  cloth.setAttribute('normal', new Float32BufferAttribute(sampleFrame(frames.normals, frames, strideX, strideY, 0), 3));
  cloth.setAttribute('color', new Float32BufferAttribute(bandColors(columns, rows), 3));

  const pole = createPole(level);

  const geometry = mergeGeometries([cloth, pole]);
  const polePositions = pole.getAttribute('position').array as Float32Array;
  const poleNormals = pole.getAttribute('normal').array as Float32Array;
  const positions: Float32BufferAttribute[] = [];
  const normals: Float32BufferAttribute[] = [];
  for (let f = 0; f < frames.frameCount; f++) {
    positions.push(new Float32BufferAttribute(withPole(sampleFrame(frames.positions, frames, strideX, strideY, f), polePositions), 3));
    normals.push(new Float32BufferAttribute(withPole(sampleFrame(frames.normals, frames, strideX, strideY, f), poleNormals), 3));
  }
  geometry.morphAttributes.position = positions;
  geometry.morphAttributes.normal = normals;
  geometry.morphTargetsRelative = false;
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The pole of level `level` with a ball on its top, still in every frame, hanging from the origin at the top of the hoist. Every
 * vertex costs vertex frames, so coarser levels get a coarser ball, then none, then a three-sided pole; far poles are wider.
 */
function createPole(level: number): BufferGeometry {
  const radius = POLE_RADIUS * POLE_WIDENING[level];
  const shaft = new CylinderGeometry(radius * 0.8, radius, POLE_HEIGHT, level < 3 ? 6 : 3, 1, true);
  shaft.translate(-POLE_RADIUS, POLE_HEIGHT / 2 - FLAG_TOP, 0);
  paintGray(shaft, POLE_SHADE);
  if (level >= 2) return shaft;
  const finial = new SphereGeometry(FINIAL_RADIUS, 8 >> level, 6 >> level);
  finial.translate(-POLE_RADIUS, POLE_HEIGHT - FLAG_TOP + FINIAL_RADIUS * 0.6, 0);
  paintGray(finial, 1);
  return mergeGeometries([shaft, finial]);
}

/** Replaces the texture coordinates of `geometry` with a gray vertex color. */
function paintGray(geometry: BufferGeometry, value: number): void {
  geometry.deleteAttribute('uv');
  geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3).fill(value), 3));
}

/** Values of frame `frame` at the grid nodes every `strideX` simulated nodes along the fly and every `strideY` along the hoist. */
function sampleFrame(values: Float32Array, frames: FlagFrames, strideX: number, strideY: number, frame: number): Float32Array {
  const columns = (frames.columns - 1) / strideX + 1;
  const rows = (frames.rows - 1) / strideY + 1;
  const result = new Float32Array(columns * rows * 3);
  const offset = frame * frames.columns * frames.rows * 3;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const source = offset + (j * strideY * frames.columns + i * strideX) * 3;
      const target = (j * columns + i) * 3;
      result[target] = values[source];
      result[target + 1] = values[source + 1];
      result[target + 2] = values[source + 2];
    }
  }
  return result;
}

function withPole(cloth: Float32Array, pole: Float32Array): Float32Array {
  const result = new Float32Array(cloth.length + pole.length);
  result.set(cloth);
  result.set(pole, cloth.length);
  return result;
}

/** White with a darker band across the middle third: the instance color makes it two shades of one color. */
function bandColors(columns: number, rows: number): Float32Array {
  const colors = new Float32Array(columns * rows * 3);
  for (let j = 0; j < rows; j++) {
    const v = j / (rows - 1);
    const shade = v > 0.34 && v < 0.66 ? BAND_SHADE : 1;
    for (let i = 0; i < columns; i++) colors.fill(shade, (j * columns + i) * 3, (j * columns + i) * 3 + 3);
  }
  return colors;
}
