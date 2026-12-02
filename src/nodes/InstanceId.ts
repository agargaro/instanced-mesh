import { instanceIndex } from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';

interface InstanceIdNodes {
  readonly drawIndex: Node<'uint'>;
  readonly id: Node<'int'>;
  varyingId: Node<'int'> | null;
}

const idsByBuilder = new WeakMap<NodeBuilder, InstanceIdNodes>();

/**
 * Stable ID of the drawn instance for the main vertex flow, read from the draw index once per build.
 * Cached per `NodeBuilder`, since the fallback replaces its draw-index attribute on growth.
 */
export function instanceId(builder: NodeBuilder, mesh: InstancedMesh2): Node<'int'> {
  return getInstanceIdNodes(builder, mesh).id;
}

/** Assigns the stable ID to the varying `ezim2Id`, before the original `setupPosition`. */
export function assignInstanceIdVarying(builder: NodeBuilder, mesh: InstancedMesh2): void {
  const nodes = getInstanceIdNodes(builder, mesh);

  nodes.varyingId = mesh._indexBuffer.adapter.createIdVarying(nodes.drawIndex, 'ezim2Id').toInt();
}

/** Stable ID valid in any stage after `assignInstanceIdVarying`. */
export function instanceIdVarying(builder: NodeBuilder): Node<'int'> {
  const varyingId = idsByBuilder.get(builder)?.varyingId ?? null;

  if (varyingId === null) throw new Error('InstancedMesh2 instance reads need the instance position setup of NodeMaterial.');

  return varyingId;
}

function getInstanceIdNodes(builder: NodeBuilder, mesh: InstancedMesh2): InstanceIdNodes {
  let nodes = idsByBuilder.get(builder);

  if (nodes === undefined) {
    const drawIndex = mesh._indexBuffer.adapter.createNode(instanceIndex).toVar();

    nodes = { drawIndex, id: drawIndex.toInt(), varyingId: null };
    idsByBuilder.set(builder, nodes);
  }

  return nodes;
}
