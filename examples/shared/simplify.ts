import { MeshoptSimplifier } from 'meshoptimizer';
import type { SimplifierFlags } from 'meshoptimizer';
import { BufferAttribute } from 'three';
import type { BufferGeometry } from 'three';

export interface SimplifyParams {
  /** Fraction of the triangles to keep. */
  ratio: number;
  /** Relative error target. */
  error: number;
  lockBorder?: boolean;
  prune?: boolean;
}

/**
 * Copy of an indexed geometry with fewer triangles (meshoptimizer). Vertices and every attribute, skin attributes included, are
 * kept, so the copy works with the same skeleton.
 */
export async function createSimplifiedGeometry(geometry: BufferGeometry, params: SimplifyParams): Promise<BufferGeometry> {
  await MeshoptSimplifier.ready;
  const index = geometry.getIndex();
  const position = geometry.getAttribute('position');
  if (index === null || !(position.array instanceof Float32Array) || position.itemSize !== 3) {
    throw new Error('Simplification needs an indexed geometry with non-interleaved float positions.');
  }
  const indices = new Uint32Array(index.array);
  const flags: SimplifierFlags[] = [];
  if (params.lockBorder === true) flags.push('LockBorder');
  if (params.prune === true) flags.push('Prune');
  const target = 3 * Math.floor(params.ratio * indices.length / 3);
  const [simplified] = MeshoptSimplifier.simplify(indices, position.array, 3, target, params.error, flags);
  const result = geometry.clone();
  result.setIndex(new BufferAttribute(simplified, 1));
  return result;
}
