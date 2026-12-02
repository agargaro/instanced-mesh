import { materialReference, normalLocal, positionLocal, positionPrevious, tangentLocal, varying } from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { previousInstanceMatrix } from '../renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { readAffineRows, transformDirection, transformNormal, transformPoint } from './AffineRows.js';
import { instanceId, instanceIdVarying } from './InstanceId.js';

/** Applies the matrix of the drawn instance to the local position, normal and tangent, and the previous matrix to `positionPrevious`. */
export function instancedTransform(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const id = instanceId(builder, mesh);
  const rows = readAffineRows(mesh._matrixBuffer.adapter.createItemReader(id));

  positionLocal.assign(transformPoint(rows, positionLocal));

  if (builder.needsPreviousData()) {
    const previousRows = readAffineRows(previousInstanceMatrix(mesh).adapter.createItemReader(id));

    positionPrevious.assign(transformPoint(previousRows, positionPrevious));
  }

  if (builder.hasGeometryAttribute('normal')) {
    normalLocal.assign(transformNormal(rows, normalLocal));
  }

  if (builder.hasGeometryAttribute('tangent')) {
    tangentLocal.assign(transformDirection(rows, tangentLocal));
  }
}

/** Color and opacity of the drawn instance, only for builds that apply the diffuse color. */
export function instancedColor(builder: NodeBuilder, mesh: InstancedMesh2): Node<'vec4'> {
  const colors = mesh._colorBuffer as InstanceBuffer;

  return varying(colors.adapter.createItemReader(instanceIdVarying(builder)).row(0), 'ezim2Color');
}

/** Displaces along the morphed or skinned normal, as three.js `NodeMaterial.setupPosition` does after morphing and skinning. */
export function applyDisplacement(): void {
  const displacementMap = materialReference('displacementMap', 'texture') as unknown as Node<'vec4'>;
  const displacementScale = materialReference('displacementScale', 'float') as unknown as Node<'float'>;
  const displacementBias = materialReference('displacementBias', 'float') as unknown as Node<'float'>;
  const displacement = displacementMap.x.mul(displacementScale).add(displacementBias);

  positionLocal.addAssign(normalLocal.normalize().mul(displacement));
}
