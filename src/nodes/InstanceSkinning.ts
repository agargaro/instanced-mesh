import type { Skeleton } from 'three';
import {
  attribute, bool, dot, float, If, int, ivec2, normalLocal, positionLocal, positionPrevious, reference, tangentLocal, texture, uniform, vec4
} from 'three/tsl';
import type { Node, NodeBuilder, NodeFrame, TextureNode } from 'three/webgpu';
import type { InstanceBuffer, InstanceItemReader } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { bakeTextureShift, bakeTextureWidth } from '../core/BakeTexture.js';
import type { SkeletalAnimationBake } from '../core/SkeletalAnimationBake.js';
import { playbackRowSize } from '../utils/animationRecords.js';
import { getSkinInfluences } from '../utils/skinAttributes.js';
import type { AffineRows } from './AffineRows.js';
import { createFramePair, getFadeWeight } from './AnimationPlayback.js';
import type { FramePair } from './AnimationPlayback.js';
import { transformDirection, zeroAffineRows } from './AffineRows.js';
import { instanceId } from './InstanceId.js';

interface BoneSource {
  poses: InstanceItemReader;
  posesAllocated: Node<'float'>;
  interpolate: boolean;
  frames: TextureNode | null;
  current: FramePair | null;
  previous: FramePair | null;
  fade: Node<'float'> | null;
}

interface SkinInfluences {
  index: Node<'uvec4'>;
  weight: Node<'vec4'>;
  weightSum: Node<'float'>;
  count: number;
}

interface SkinTransform {
  bindMatrix: Node<'mat4'>;
  bindMatrixInverse: Node<'mat4'>;
  rows: AffineRows;
  weightSum: Node<'float'>;
}

const influenceComponents = ['x', 'y', 'z', 'w'] as const;
const framesNodes = new WeakMap<SkeletalAnimationBake, TextureNode>();

/** Skins `positionLocal`, `normalLocal` and `tangentLocal` with the pose of the drawn instance, as three.js `skinning`. */
export function instancedSkinning(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const influences = getSkinInfluences(mesh);

  mesh._builtSkinInfluences = influences;

  const transform = createSkinTransform(createBoneSource(mesh, builder), influences);

  if (builder.needsPreviousData()) {
    positionPrevious.assign(skinPosition(transform, positionPrevious));
  }

  positionLocal.assign(skinPosition(transform, positionLocal));

  if (!builder.hasGeometryAttribute('normal')) return;

  normalLocal.assign(skinDirection(transform, normalLocal));
  if (builder.hasGeometryAttribute('tangent')) {
    tangentLocal.assign(skinDirection(transform, tangentLocal));
  }
}

function createSkinTransform(source: BoneSource, count: number): SkinTransform {
  const weight = attribute('skinWeight', 'vec4');
  const skin: SkinInfluences = { index: attribute('skinIndex', 'uvec4'), weight, weightSum: dot(weight, vec4(1)).toVar(), count };
  const rows = zeroAffineRows();
  const current = source.current;

  if (current === null) {
    addPoseRows(source, skin, rows);
  } else {
    addPlaybackRows(source, current, skin, rows);
  }

  addFadedRows(source, skin, rows);

  return { bindMatrix: reference('bindMatrix', 'mat4', null), bindMatrixInverse: reference('bindMatrixInverse', 'mat4', null), rows, weightSum: skin.weightSum };
}

function addFadedRows(source: BoneSource, skin: SkinInfluences, rows: AffineRows): void {
  const fade = source.fade;
  const previous = source.previous;

  if (fade === null || previous === null) return;

  If(fade.lessThan(1), () => {
    const from = zeroAffineRows();

    addPlaybackRows(source, previous, skin, from);
    for (let k = 0; k < 3; k++) {
      rows[k].assign(from[k].mul(fade.oneMinus()).add(rows[k].mul(fade)));
    }
  });
}

function skinPosition(transform: SkinTransform, position: Node<'vec3'>): Node<'vec3'> {
  const rows = transform.rows;
  const vertex = transform.bindMatrix.mul(vec4(position, 1));
  const skinned = vec4(dot(rows[0], vertex), dot(rows[1], vertex), dot(rows[2], vertex), transform.weightSum);

  return transform.bindMatrixInverse.mul(skinned).xyz;
}

function skinDirection(transform: SkinTransform, direction: Node<'vec3'>): Node<'vec3'> {
  const bound = transform.bindMatrix.mul(vec4(direction, 0)).xyz;

  return transform.bindMatrixInverse.mul(vec4(transformDirection(transform.rows, bound), 0)).xyz;
}

function createBoneSource(mesh: InstancedMesh2, builder: NodeBuilder): BoneSource {
  const id = instanceId(builder, mesh);
  const boneTexels = (mesh.skeleton as Skeleton).bones.length * 3;
  const poses = mesh._boneBuffer as InstanceBuffer;
  const records = mesh._animationBuffer;
  const bake = mesh._instanceOwner._skeletalBake;
  const source: BoneSource = {
    poses: poses.adapter.createItemReader(id), posesAllocated: uniform(0).onObjectUpdate(getPosesAllocated),
    interpolate: mesh._interpolateFrames, frames: null, current: null, previous: null, fade: null
  };

  if (records !== null && bake !== null) {
    addPlayback(source, records, bake, id, boneTexels);
  }

  return source;
}

function addPlayback(source: BoneSource, records: InstanceBuffer, bake: SkeletalAnimationBake, id: Node<'int'>, boneTexels: number): void {
  const clock = reference('animationTime', 'float', null);
  const rows = records.adapter.createItemReader(id);

  source.frames = getFramesNode(bake);
  source.current = createFramePair(rows.row(0).toVar(), clock, boneTexels, source.interpolate);

  if (records.itemSize !== playbackRowSize) {
    addCrossfade(source, rows, clock, boneTexels);
  }
}

function addCrossfade(source: BoneSource, rows: InstanceItemReader, clock: Node<'float'>, boneTexels: number): void {
  const fade = getFadeWeight(rows.row(2).toVar(), clock);
  const previous: FramePair = { baked: bool(false).toVar(), first: int(0).toVar(), second: int(0).toVar(), weight: float(0).toVar() };

  If(fade.lessThan(1), () => {
    const pair = createFramePair(rows.row(1).toVar(), clock, boneTexels, source.interpolate);

    previous.baked.assign(pair.baked);
    previous.first.assign(pair.first);
    previous.second.assign(pair.second);
    previous.weight.assign(pair.weight);
  });

  source.previous = previous;
  source.fade = fade;
}

function getFramesNode(bake: SkeletalAnimationBake): TextureNode {
  const node = framesNodes.get(bake);

  if (node !== undefined) return node;

  const created = texture(bake.texture).onRenderUpdate(() => bake.texture);

  framesNodes.set(bake, created);
  return created;
}

function addPlaybackRows(source: BoneSource, pair: FramePair, skin: SkinInfluences, rows: AffineRows): void {
  If(pair.baked, () => {
    addFrameRows(source, pair, skin, rows);
  }).Else(() => {
    addPoseRows(source, skin, rows);
  });
}

function addFrameRows(source: BoneSource, pair: FramePair, skin: SkinInfluences, rows: AffineRows): void {
  const frames = source.frames as TextureNode;
  const first = zeroAffineRows();
  const second = source.interpolate ? zeroAffineRows() : null;

  for (let i = 0; i < skin.count; i++) {
    addFrameInfluence(frames, pair, skin, i, first, second);
  }

  for (let k = 0; k < 3; k++) {
    rows[k].addAssign(second === null ? first[k] : first[k].mul(pair.weight.oneMinus()).add(second[k].mul(pair.weight)));
  }
}

function addFrameInfluence(frames: TextureNode, pair: FramePair, skin: SkinInfluences, i: number, first: AffineRows, second: AffineRows | null): void {
  const component = influenceComponents[i];
  const offset = skin.index[component].toInt().mul(3).toVar();
  const weight = skin.weight[component];

  for (let k = 0; k < 3; k++) {
    first[k].addAssign(loadFrameRow(frames, pair.first.add(offset).add(k)).mul(weight));
    if (second !== null) {
      second[k].addAssign(loadFrameRow(frames, pair.second.add(offset).add(k)).mul(weight));
    }
  }
}

function addPoseRows(source: BoneSource, skin: SkinInfluences, rows: AffineRows): void {
  If(source.posesAllocated.greaterThan(0.5), () => {
    for (let i = 0; i < skin.count; i++) {
      addPoseInfluence(source.poses, skin, i, rows);
    }
  }).Else(() => {
    const weightSum = skin.weightSum;

    rows[0].addAssign(vec4(weightSum, 0, 0, 0));
    rows[1].addAssign(vec4(0, weightSum, 0, 0));
    rows[2].addAssign(vec4(0, 0, weightSum, 0));
  });
}

function addPoseInfluence(poses: InstanceItemReader, skin: SkinInfluences, i: number, rows: AffineRows): void {
  const component = influenceComponents[i];
  const offset = skin.index[component].toInt().mul(3).toVar();
  const weight = skin.weight[component];

  for (let k = 0; k < 3; k++) {
    rows[k].addAssign(poses.row(offset.add(k)).mul(weight));
  }
}

function getPosesAllocated(frame: NodeFrame): number {
  const mesh = frame.object as InstancedMesh2;

  return mesh._instanceOwner._posesAllocated ? 1 : 0;
}

function loadFrameRow(frames: TextureNode, texel: Node<'int'>): Node<'vec4'> {
  return frames.load(ivec2(texel.bitAnd(bakeTextureWidth - 1), texel.shiftRight(bakeTextureShift)));
}
