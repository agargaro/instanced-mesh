import { attribute, dot, If, normalLocal, positionLocal, positionPrevious, reference, tangentLocal, uniform, vec4 } from 'three/tsl';
import type { Node, NodeBuilder, NodeFrame } from 'three/webgpu';
import type { InstanceBuffer, InstanceItemReader } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { getSkinInfluences } from '../utils/skinAttributes.js';
import type { AffineRows } from './AffineRows.js';
import { transformDirection, zeroAffineRows } from './AffineRows.js';
import { instanceId } from './InstanceId.js';

export interface PoseSource {
  poses: InstanceItemReader;
  posesAllocated: Node<'float'>;
}

export interface SkinInfluences {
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

/** Skins `positionLocal`, `normalLocal` and `tangentLocal` with the captured pose of the drawn instance, as three.js `skinning`. */
export function instancedSkinning(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const count = storeSkinInfluenceCount(mesh);
  const poses = createPoseSource(mesh, instanceId(builder, mesh));
  const skin = createSkinInfluences(count);
  const rows = zeroAffineRows();

  addPoseRows(poses, skin, rows);
  applySkin(builder, skin, rows);
}

/** Influence count the shader is built with, stored on the mesh. */
export function storeSkinInfluenceCount(mesh: InstancedMesh2): number {
  const count = getSkinInfluences(mesh);

  mesh._builtSkinInfluences = count;
  return count;
}

export function createPoseSource(mesh: InstancedMesh2, id: Node<'int'>): PoseSource {
  const poses = mesh._boneBuffer as InstanceBuffer;

  return { poses: poses.adapter.createItemReader(id), posesAllocated: uniform(0).onObjectUpdate(getPosesAllocated) };
}

export function createSkinInfluences(count: number): SkinInfluences {
  const weight = attribute('skinWeight', 'vec4');

  return { index: attribute('skinIndex', 'uvec4'), weight, weightSum: dot(weight, vec4(1)).toVar(), count };
}

/** Adds the weighted bone rows of the captured pose, or the bind pose while no pose is captured. */
export function addPoseRows(source: PoseSource, skin: SkinInfluences, rows: AffineRows): void {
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

/** Skins `positionLocal` (and `positionPrevious`), `normalLocal` and `tangentLocal` with the summed bone rows. */
export function applySkin(builder: NodeBuilder, skin: SkinInfluences, rows: AffineRows): void {
  const transform: SkinTransform = {
    bindMatrix: reference('bindMatrix', 'mat4', null), bindMatrixInverse: reference('bindMatrixInverse', 'mat4', null), rows, weightSum: skin.weightSum
  };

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

/** Offset of the first texel of the bone of influence `i`. */
export function getBoneOffset(skin: SkinInfluences, i: number): Node<'int'> {
  return skin.index[influenceComponents[i]].toInt().mul(3).toVar();
}

export function getBoneWeight(skin: SkinInfluences, i: number): Node<'float'> {
  return skin.weight[influenceComponents[i]];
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

function addPoseInfluence(poses: InstanceItemReader, skin: SkinInfluences, i: number, rows: AffineRows): void {
  const offset = getBoneOffset(skin, i);
  const weight = getBoneWeight(skin, i);

  for (let k = 0; k < 3; k++) {
    rows[k].addAssign(poses.row(offset.add(k)).mul(weight));
  }
}

function getPosesAllocated(frame: NodeFrame): number {
  const mesh = frame.object as InstancedMesh2;

  return mesh._instanceOwner._posesAllocated ? 1 : 0;
}
