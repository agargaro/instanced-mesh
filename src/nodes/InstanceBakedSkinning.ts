import type { Skeleton } from 'three';
import { bool, float, If, int, ivec2, reference } from 'three/tsl';
import type { Node, NodeBuilder, TextureNode } from 'three/webgpu';
import type { InstanceBuffer, InstanceItemReader } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { SkeletalAnimationBake } from '../core/SkeletalAnimationBake.js';
import { bakeTextureShift, bakeTextureWidth } from '../core/BakeTexture.js';
import { nestedRecordSize, playbackRowSize } from '../utils/animationRecords.js';
import type { AffineRows } from './AffineRows.js';
import { zeroAffineRows } from './AffineRows.js';
import { dataTextureNode } from './DataTextureNode.js';
import { createFramePair, getFadeWeight, getInnerFadeWeight } from './AnimationPlayback.js';
import type { FramePair } from './AnimationPlayback.js';
import { instanceId } from './InstanceId.js';
import {
  addPoseRows, applySkin, createPoseSource, createSkinInfluences, getBoneOffset, getBoneWeight, storeSkinInfluenceCount
} from './InstanceSkinning.js';
import type { PoseSource, SkinInfluences } from './InstanceSkinning.js';

interface BakedPlayback {
  poses: PoseSource;
  frames: TextureNode;
  interpolate: boolean;
  current: FramePair;
  previous: FramePair | null;
  fade: Node<'float'> | null;
  oldest: OldestRow | null;
}

interface OldestRow {
  rows: InstanceItemReader;
  fadeRow: Node<'vec4'>;
  clock: Node<'float'>;
  boneTexels: number;
}

const framesNodes = new WeakMap<SkeletalAnimationBake, TextureNode>();

/** Skins `positionLocal`, `normalLocal` and `tangentLocal` with the frames of the drawn instance's playback in its owner's skeletal bake, or its captured pose while no clip plays. */
export function instancedBakedSkinning(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const count = storeSkinInfluenceCount(mesh);
  const id = instanceId(builder, mesh);
  const playback = createPlayback(mesh, createPoseSource(mesh, id), id);
  const skin = createSkinInfluences(count);
  const rows = zeroAffineRows();

  addPlaybackRows(playback, playback.current, skin, rows);
  addFadedRows(playback, skin, rows);
  applySkin(builder, skin, rows);
}

function createPlayback(mesh: InstancedMesh2, poses: PoseSource, id: Node<'int'>): BakedPlayback {
  const records = mesh._animationBuffer as InstanceBuffer;
  const bake = mesh._instanceOwner._skeletalBake as SkeletalAnimationBake;
  const boneTexels = (mesh.skeleton as Skeleton).bones.length * 3;
  const interpolate = mesh._interpolateFrames;
  const clock = reference('animationTime', 'float', null);
  const rows = records.adapter.createItemReader(id);
  const frames = getFramesNode(bake);
  const playback: BakedPlayback = {
    poses, frames, interpolate, current: createFramePair(rows.row(0).toVar(), clock, boneTexels, interpolate), previous: null, fade: null, oldest: null
  };

  if (records.itemSize !== playbackRowSize) {
    addCrossfade(playback, rows, clock, boneTexels, records.itemSize === nestedRecordSize);
  }

  return playback;
}

function addCrossfade(playback: BakedPlayback, rows: InstanceItemReader, clock: Node<'float'>, boneTexels: number, nested: boolean): void {
  const fadeRow = rows.row(2).toVar();
  const fade = getFadeWeight(fadeRow, clock);
  const previous: FramePair = { baked: bool(false).toVar(), first: int(0).toVar(), second: int(0).toVar(), weight: float(0).toVar() };

  If(fade.lessThan(1), () => {
    const pair = createFramePair(rows.row(1).toVar(), clock, boneTexels, playback.interpolate);

    previous.baked.assign(pair.baked);
    previous.first.assign(pair.first);
    previous.second.assign(pair.second);
    previous.weight.assign(pair.weight);
  });

  playback.previous = previous;
  playback.fade = fade;
  playback.oldest = nested ? { rows, fadeRow, clock, boneTexels } : null;
}

function getFramesNode(bake: SkeletalAnimationBake): TextureNode {
  const node = framesNodes.get(bake);

  if (node !== undefined) return node;

  const created = dataTextureNode(bake.texture).onRenderUpdate(() => bake.texture);

  framesNodes.set(bake, created);
  return created;
}

function addFadedRows(playback: BakedPlayback, skin: SkinInfluences, rows: AffineRows): void {
  const fade = playback.fade;
  const previous = playback.previous;

  if (fade === null || previous === null) return;

  If(fade.lessThan(1), () => {
    const from = zeroAffineRows();

    addPlaybackRows(playback, previous, skin, from);
    if (playback.oldest !== null) {
      addOldestRows(playback, playback.oldest, skin, from);
    }

    for (let k = 0; k < 3; k++) {
      rows[k].assign(from[k].mul(fade.oneMinus()).add(rows[k].mul(fade)));
    }
  });
}

function addOldestRows(playback: BakedPlayback, oldest: OldestRow, skin: SkinInfluences, from: AffineRows): void {
  const inner = getInnerFadeWeight(oldest.fadeRow, oldest.clock);

  If(inner.lessThan(1), () => {
    const pair = createFramePair(oldest.rows.row(3).toVar(), oldest.clock, oldest.boneTexels, playback.interpolate);
    const rows = zeroAffineRows();

    addPlaybackRows(playback, pair, skin, rows);
    for (let k = 0; k < 3; k++) {
      from[k].assign(rows[k].mul(inner.oneMinus()).add(from[k].mul(inner)));
    }
  });
}

function addPlaybackRows(playback: BakedPlayback, pair: FramePair, skin: SkinInfluences, rows: AffineRows): void {
  If(pair.baked, () => {
    addFrameRows(playback, pair, skin, rows);
  }).Else(() => {
    addPoseRows(playback.poses, skin, rows);
  });
}

function addFrameRows(playback: BakedPlayback, pair: FramePair, skin: SkinInfluences, rows: AffineRows): void {
  const first = zeroAffineRows();
  const second = playback.interpolate ? zeroAffineRows() : null;

  for (let i = 0; i < skin.count; i++) {
    addFrameInfluence(playback.frames, pair, skin, i, first, second);
  }

  for (let k = 0; k < 3; k++) {
    rows[k].addAssign(second === null ? first[k] : first[k].mul(pair.weight.oneMinus()).add(second[k].mul(pair.weight)));
  }
}

function addFrameInfluence(frames: TextureNode, pair: FramePair, skin: SkinInfluences, i: number, first: AffineRows, second: AffineRows | null): void {
  const offset = getBoneOffset(skin, i);
  const weight = getBoneWeight(skin, i);

  for (let k = 0; k < 3; k++) {
    first[k].addAssign(loadFrameRow(frames, pair.first.add(offset).add(k)).mul(weight));
    if (second !== null) {
      second[k].addAssign(loadFrameRow(frames, pair.second.add(offset).add(k)).mul(weight));
    }
  }
}

function loadFrameRow(frames: TextureNode, texel: Node<'int'>): Node<'vec4'> {
  return frames.load(ivec2(texel.bitAnd(bakeTextureWidth - 1), texel.shiftRight(bakeTextureShift)));
}
