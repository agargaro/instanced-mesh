import type { BufferGeometry, Mesh } from 'three';
import { float, If, int, ivec2, mix, normalLocal, positionLocal, positionPrevious, reference, uniform, vec3, vec4, vertexIndex } from 'three/tsl';
import type { Node, NodeBuilder, NodeFrame, TextureNode } from 'three/webgpu';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { MorphAnimationBake } from '../core/MorphAnimationBake.js';
import { bakeTextureShift, bakeTextureWidth } from '../core/BakeTexture.js';
import { getFrameTexels, getVertexStride } from '../core/VertexFrames.js';
import { nestedRecordSize, playbackRowSize } from '../utils/animationRecords.js';
import { morphsInstanceColors } from '../utils/morphAttributes.js';
import { createFramePair, getFadeWeight, getInnerFadeWeight } from './AnimationPlayback.js';
import { dataTextureNode } from './DataTextureNode.js';
import type { FramePair } from './AnimationPlayback.js';
import { instanceId } from './InstanceId.js';
import { createMorphInput, morphColorBase, morphColorSum, sumTargets, updateRelative } from './InstanceMorph.js';

interface VertexFramesInput {
  frames: TextureNode;
  vertexTexel: Node<'int'>;
  normalSlot: number;
  colorSlot: number;
  relative: Node<'float'>;
  interpolate: boolean;
}

interface MorphShape {
  base: Node<'float'>;
  position: Node<'vec3'>;
  normal: Node<'vec3'> | null;
  color: Node<'vec4'> | null;
  captured: Node<'float'>;
}

const framesNodes = new WeakMap<MorphAnimationBake, WeakMap<BufferGeometry, TextureNode>>();

/** Morphs `positionLocal`, `normalLocal` and the vertex color of the drawn instance from the vertex frames of its owner's morph bake. */
export function instancedVertexFrames(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const bake = mesh._instanceOwner._morphBake as MorphAnimationBake;
  const input = createInput(builder, mesh, bake);
  const shape: MorphShape = {
    base: float(0).toVar(), position: vec3(0).toVar(), normal: input.normalSlot !== -1 ? vec3(0).toVar() : null,
    color: input.colorSlot !== -1 ? vec4(0).toVar() : null, captured: float(0).toVar()
  };

  addPlaybackRows(builder, mesh, input, shape);
  addCapturedWeights(builder, mesh, input, shape);
  applyShape(builder, shape);
}

function createInput(builder: NodeBuilder, mesh: InstancedMesh2, bake: MorphAnimationBake): VertexFramesInput {
  const geometry = builder.geometry;
  const stride = getVertexStride(geometry);
  const morphsNormals = builder.hasGeometryAttribute('normal') && geometry.morphAttributes.normal !== undefined;

  return {
    frames: getFramesNode(bake, geometry), vertexTexel: int(vertexIndex).mul(stride).toVar(), normalSlot: morphsNormals ? 1 : -1,
    colorSlot: morphsInstanceColors(mesh, geometry, builder.material) ? stride - 1 : -1,
    relative: uniform(1).onObjectUpdate(updateRelative), interpolate: mesh._interpolateFrames
  };
}

function addPlaybackRows(builder: NodeBuilder, mesh: InstancedMesh2, input: VertexFramesInput, shape: MorphShape): void {
  const records = mesh._animationBuffer as InstanceBuffer;
  const rows = records.adapter.createItemReader(instanceId(builder, mesh));
  const clock = reference('animationTime', 'float', null);
  const frameTexels = uniform(0).onObjectUpdate(getDrawnFrameTexels);
  const pairAt = (row: number): FramePair => createFramePair(rows.row(row).toVar(), clock, frameTexels, input.interpolate);

  if (records.itemSize === playbackRowSize) {
    addRow(input, shape, pairAt(0), float(1));
    return;
  }

  const fadeRow = rows.row(2).toVar();
  const fade = getFadeWeight(fadeRow, clock);
  const nested = records.itemSize === nestedRecordSize;

  addRow(input, shape, pairAt(0), fade);
  If(fade.lessThan(1), () => {
    addFadedRows(input, shape, pairAt, fade.oneMinus(), nested ? getInnerFadeWeight(fadeRow, clock) : null);
  });
}

function addFadedRows(input: VertexFramesInput, shape: MorphShape, pairAt: (row: number) => FramePair, faded: Node<'float'>, inner: Node<'float'> | null): void {
  if (inner === null) {
    addRow(input, shape, pairAt(1), faded);
    return;
  }

  addRow(input, shape, pairAt(1), faded.mul(inner));
  If(inner.lessThan(1), () => {
    addRow(input, shape, pairAt(3), faded.mul(inner.oneMinus()));
  });
}

function addRow(input: VertexFramesInput, shape: MorphShape, pair: FramePair, rowWeight: Node<'float'>): void {
  const normal = shape.normal;
  const color = shape.color;

  If(pair.baked, () => {
    const position = readFrames(input, pair, 0);

    shape.base.addAssign(mix(position.w.oneMinus(), float(1), input.relative).mul(rowWeight));
    shape.position.addAssign(position.xyz.mul(rowWeight));
    if (normal !== null) {
      normal.addAssign(readFrames(input, pair, input.normalSlot).xyz.mul(rowWeight));
    }

    if (color !== null) {
      color.addAssign(readFrames(input, pair, input.colorSlot).mul(rowWeight));
    }
  }).Else(() => {
    shape.captured.addAssign(rowWeight);
  });
}

function readFrames(input: VertexFramesInput, pair: FramePair, slot: number): Node<'vec4'> {
  const offset = slot === 0 ? input.vertexTexel : input.vertexTexel.add(slot);
  const first = loadFrame(input.frames, pair.first.add(offset));

  if (!input.interpolate) return first;

  return mix(first, loadFrame(input.frames, pair.second.add(offset)), pair.weight);
}

function addCapturedWeights(builder: NodeBuilder, mesh: InstancedMesh2, input: VertexFramesInput, shape: MorphShape): void {
  const captured = shape.captured;
  const normal = shape.normal;
  const color = shape.color;

  if (mesh._morphBuffer === null) {
    shape.base.addAssign(captured);
    return;
  }

  If(captured.greaterThan(0), () => {
    const sums = sumTargets(createMorphInput(mesh, builder));

    shape.base.addAssign(mix(float(1).sub(sums.weight), float(1), input.relative).mul(captured));
    shape.position.addAssign(sums.position.mul(captured));
    if (normal !== null && sums.normal !== null) {
      normal.addAssign(sums.normal.mul(captured));
    }

    if (color !== null) {
      color.addAssign(morphColorSum.mul(captured));
    }
  });
}

function applyShape(builder: NodeBuilder, shape: MorphShape): void {
  const base = shape.base;

  if (builder.needsPreviousData()) {
    positionPrevious.assign(positionPrevious.mul(base).add(shape.position));
  }

  positionLocal.assign(positionLocal.mul(base).add(shape.position));
  if (shape.normal !== null) {
    normalLocal.assign(normalLocal.mul(base).add(shape.normal));
  }

  if (shape.color === null) return;

  morphColorSum.assign(shape.color);
  morphColorBase.assign(base);
}

function getFramesNode(bake: MorphAnimationBake, geometry: BufferGeometry): TextureNode {
  let nodes = framesNodes.get(bake);

  if (nodes === undefined) {
    framesNodes.set(bake, nodes = new WeakMap<BufferGeometry, TextureNode>());
  }

  const node = nodes.get(geometry);

  if (node !== undefined) return node;

  const created = dataTextureNode(bake.getVertexTexture(geometry));

  created.onRenderUpdate(() => bake.getVertexTexture(geometry));
  nodes.set(geometry, created);
  return created;
}

function getDrawnFrameTexels(frame: NodeFrame): number {
  return getFrameTexels((frame.object as Mesh).geometry);
}

function loadFrame(frames: TextureNode, texel: Node<'int'>): Node<'vec4'> {
  return frames.load(ivec2(texel.bitAnd(bakeTextureWidth - 1), texel.shiftRight(bakeTextureShift)));
}
