import type { BufferAttribute, BufferGeometry, Event, InterleavedBufferAttribute, Mesh } from 'three';
import { DataArrayTexture, FloatType } from 'three';
import {
  float, If, int, ivec2, Loop, mix, normalLocal, positionLocal, positionPrevious, property, uniform, varying, vec3, vec4,
  vertexColor, vertexIndex
} from 'three/tsl';
import type { Node, NodeBuilder, NodeFrame, TextureNode } from 'three/webgpu';
import type { InstanceBuffer, InstanceItemReader } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { morphsInstanceColors } from '../utils/morphAttributes.js';
import { dataTextureNode } from './DataTextureNode.js';
import { instanceId } from './InstanceId.js';

type MorphTargetList = ArrayLike<BufferAttribute | InterleavedBufferAttribute>;

interface MorphTargets {
  readonly count: number;
  readonly texture: DataArrayTexture;
  readonly stride: number;
  readonly normalOffset: number;
  readonly colorOffset: number;
  readonly vertexCount: number;
  readonly positions: MorphTargetList;
  readonly normals: MorphTargetList | undefined;
  readonly normalCount: number;
  readonly colors: MorphTargetList | undefined;
  readonly colorCount: number;
}

export interface MorphInput {
  readonly weights: InstanceItemReader;
  readonly count: number;
  readonly texture: TextureNode;
  readonly position: Node<'ivec2'>;
  readonly normal: Node<'ivec2'> | null;
  readonly color: Node<'ivec2'> | null;
}

export interface MorphSums {
  readonly weight: Node<'float'>;
  readonly position: Node<'vec3'>;
  readonly normal: Node<'vec3'> | null;
}

/** Width limit of the target texture, as three.js `Morph.js`. */
const maxWidth = 4096;
const positionOffset = 0;
const components = ['x', 'y', 'z', 'w'] as const;
const noTargets: Array<BufferAttribute | InterleavedBufferAttribute> = [];
const targetsByGeometry = new WeakMap<BufferGeometry, MorphTargets>();

/** Weighted sum of the color targets of the drawn instance, assigned in the vertex stage. */
export const morphColorSum = property('vec4', 'ezim2MorphColorSum');
/** Base influence of the drawn instance (`1` relative, `1 - Σ weights` absolute), assigned in the vertex stage. */
export const morphColorBase = property('float', 'ezim2MorphColorBase');

/** Morphs `positionLocal` and `normalLocal` with the weights of the drawn instance, as three.js `morphReference` by stable ID. */
export function instancedMorph(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const input = createMorphInput(mesh, builder);
  const relative = uniform(1).onObjectUpdate(updateRelative);
  const sums = sumTargets(input);
  const base = mix(float(1).sub(sums.weight), float(1), relative).toVar();
  const normal = sums.normal;

  if (builder.needsPreviousData()) {
    positionPrevious.assign(positionPrevious.mul(base).add(sums.position));
  }

  positionLocal.assign(positionLocal.mul(base).add(sums.position));
  if (normal !== null) {
    normalLocal.assign(normalLocal.mul(base).add(normal));
  }

  if (input.color !== null) {
    morphColorBase.assign(base);
  }
}

/** Texel addresses are recomputed where each target is read: variables across the target loop measured slower on WebGPU. */
export function createMorphInput(mesh: InstancedMesh2, builder: NodeBuilder): MorphInput {
  const geometry = builder.geometry;
  const buffer = mesh._morphBuffer as InstanceBuffer;
  const targets = getMorphTargets(geometry);
  const morphsNormals = builder.hasGeometryAttribute('normal') && targets.normalOffset !== -1;
  const morphsColors = morphsInstanceColors(mesh, geometry, builder.material);
  const vertexTexel = int(vertexIndex).mul(targets.stride).toVar();
  const image = targets.texture.image;

  return {
    weights: buffer.adapter.createItemReader(instanceId(builder, mesh)), count: Math.min(targets.count, buffer.itemSize),
    texture: dataTextureNode(targets.texture), position: getTexel(vertexTexel, positionOffset, image.width, image.height),
    normal: morphsNormals ? getTexel(vertexTexel, targets.normalOffset, image.width, image.height) : null,
    color: morphsColors ? getTexel(vertexTexel, targets.colorOffset, image.width, image.height) : null
  };
}

function getTexel(vertexTexel: Node<'int'>, offset: number, width: number, height: number): Node<'ivec2'> {
  const texel = offset === 0 ? vertexTexel : vertexTexel.add(offset);

  if (height === 1) return ivec2(texel, 0);

  const y = texel.div(width);

  return ivec2(texel.sub(y.mul(width)), y);
}

/** Sums the targets of the drawn vertex weighted by the instance; the target count is a build-time constant. */
export function sumTargets(input: MorphInput): MorphSums {
  const sums: MorphSums = { weight: float(0).toVar(), position: vec3(0).toVar(), normal: input.normal !== null ? vec3(0).toVar() : null };
  const fullRows = input.count >> 2;
  const remaining = input.count & 3;

  if (input.color !== null) {
    morphColorSum.assign(vec4(0));
  }

  if (fullRows > 0) {
    Loop(fullRows, ({ i }) => {
      addTargets(input, sums, input.weights.row(i).toVar(), i.mul(4), 4);
    });
  }

  if (remaining > 0) {
    addTargets(input, sums, input.weights.row(fullRows).toVar(), int(fullRows * 4), remaining);
  }

  return sums;
}

function addTargets(input: MorphInput, sums: MorphSums, weights: Node<'vec4'>, first: Node<'int'>, count: number): void {
  for (let k = 0; k < count; k++) {
    addTarget(input, sums, k === 0 ? first : first.add(k), weights[components[k]]);
  }
}

function addTarget(input: MorphInput, sums: MorphSums, target: Node<'int'>, weight: Node<'float'>): void {
  const normal = sums.normal;
  const normalTexel = input.normal;
  const colorTexel = input.color;

  sums.weight.addAssign(weight);
  If(weight.notEqual(0), () => {
    sums.position.addAssign(loadTarget(input, input.position, target).xyz.mul(weight));
    if (normal !== null && normalTexel !== null) {
      normal.addAssign(loadTarget(input, normalTexel, target).xyz.mul(weight));
    }

    if (colorTexel !== null) {
      morphColorSum.addAssign(loadTarget(input, colorTexel, target).mul(weight));
    }
  });
}

function loadTarget(input: MorphInput, texel: Node<'ivec2'>, target: Node<'int'>): Node<'vec4'> {
  return input.texture.load(texel).depth(target);
}

/** Vertex color of the drawn instance morphed as three.js `morphColor`; valid only where `morphsInstanceColors` holds. */
export function morphedVertexColor(builder: NodeBuilder): Node<'vec4'> {
  const geometry = builder.geometry;
  const color = geometry.hasAttribute('color') ? vec4(vertexColor()) : vec4(1);
  const targets = geometry.morphAttributes.color as Array<BufferAttribute | InterleavedBufferAttribute>;

  if (targets.length > 0 && targets[0].itemSize === 4) return varying(color.mul(morphColorBase).add(morphColorSum));

  return varying(vec4(color.rgb.mul(morphColorBase).add(morphColorSum.rgb), color.a));
}

/** Relative flag of the drawn geometry: 1 for relative targets, 0 for absolute ones. */
export function updateRelative(frame: NodeFrame): number {
  return (frame.object as Mesh).geometry.morphTargetsRelative ? 1 : 0;
}

function getMorphTargets(geometry: BufferGeometry): MorphTargets {
  let targets = targetsByGeometry.get(geometry);

  if (targets !== undefined && isCurrent(targets, geometry)) return targets;

  if (targets !== undefined) {
    targets.texture.dispose();
  } else {
    geometry.addEventListener('dispose', onGeometryDispose);
  }

  targets = createMorphTargets(geometry);
  targetsByGeometry.set(geometry, targets);

  return targets;
}

function isCurrent(targets: MorphTargets, geometry: BufferGeometry): boolean {
  const morphAttributes = geometry.morphAttributes;
  const positions = morphAttributes.position as MorphTargetList;
  const normals = morphAttributes.normal;
  const colors = morphAttributes.color;

  return targets.positions === positions && targets.count === positions.length && targets.normals === normals
    && targets.normalCount === (normals ?? noTargets).length && targets.colors === colors
    && targets.colorCount === (colors ?? noTargets).length && targets.vertexCount === geometry.getAttribute('position').count;
}

function createMorphTargets(geometry: BufferGeometry): MorphTargets {
  const morphAttributes = geometry.morphAttributes;
  const positions = morphAttributes.position as MorphTargetList;
  const normals = morphAttributes.normal;
  const colors = morphAttributes.color;
  const normalTexels = normals !== undefined ? 1 : 0;
  const stride = 1 + normalTexels + (colors !== undefined ? 1 : 0);
  const vertexCount = geometry.getAttribute('position').count;
  const count = positions.length;
  const targetTexture = createTargetTexture(vertexCount * stride, count);
  const targets: MorphTargets = {
    count, texture: targetTexture, stride, normalOffset: normals !== undefined ? 1 : -1,
    colorOffset: colors !== undefined ? 1 + normalTexels : -1, vertexCount, positions, normals, normalCount: (normals ?? noTargets).length,
    colors, colorCount: (colors ?? noTargets).length
  };

  writeTargetLists(targets);

  return targets;
}

function createTargetTexture(texels: number, count: number): DataArrayTexture {
  const height = Math.ceil(texels / maxWidth);
  const width = height > 1 ? maxWidth : texels;
  const arrayTexture = new DataArrayTexture(new Float32Array(width * height * 4 * count), width, height, count);

  arrayTexture.type = FloatType;
  arrayTexture.needsUpdate = true;

  return arrayTexture;
}

function writeTargetLists(targets: MorphTargets): void {
  const image = targets.texture.image;
  const data = image.data as Float32Array;
  const layer = image.width * image.height * 4;
  const normals = targets.normals;
  const colors = targets.colors;

  writeTargets(data, layer, targets, targets.positions, positionOffset);
  if (normals !== undefined) {
    writeTargets(data, layer, targets, normals, targets.normalOffset);
  }

  if (colors !== undefined) {
    writeTargets(data, layer, targets, colors, targets.colorOffset);
  }
}

function writeTargets(data: Float32Array, layer: number, targets: MorphTargets, list: MorphTargetList, offset: number): void {
  const stride = targets.stride;

  for (let t = 0, l = Math.min(list.length, targets.count); t < l; t++) {
    writeTarget(data, t * layer + offset * 4, stride, list[t]);
  }
}

function writeTarget(data: Float32Array, offset: number, stride: number, attribute: BufferAttribute | InterleavedBufferAttribute): void {
  const step = stride * 4;
  const hasW = attribute.itemSize === 4;

  for (let v = 0, l = attribute.count; v < l; v++) {
    const o = offset + v * step;

    data[o] = attribute.getX(v);
    data[o + 1] = attribute.getY(v);
    data[o + 2] = attribute.getZ(v);
    if (hasW) {
      data[o + 3] = attribute.getW(v);
    }
  }
}

function onGeometryDispose(event: Event<'dispose', BufferGeometry>): void {
  const geometry = event.target;
  const targets = targetsByGeometry.get(geometry) as MorphTargets;

  targets.texture.dispose();
  targetsByGeometry.delete(geometry);
  geometry.removeEventListener('dispose', onGeometryDispose);
}
