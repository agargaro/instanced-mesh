import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute } from 'three';
import type { InstancedMesh2 } from '../core/InstancedMesh2.js';

/** @internal */
export type SkinAttribute = BufferAttribute | InterleavedBufferAttribute;

const warned = new WeakSet<BufferGeometry>();

/** Whether the geometry has the attributes skinning reads. */
export function hasSkinAttributes(geometry: BufferGeometry): boolean {
  return geometry.hasAttribute('skinIndex') && geometry.hasAttribute('skinWeight');
}

/** Whether a skinned mesh draws the geometry skinned; warns once per geometry drawn rigid, as `GLTFLoader` does. */
export function drawsSkinned(geometry: BufferGeometry): boolean {
  if (hasSkinAttributes(geometry)) return true;
  if (!warned.has(geometry)) {
    warned.add(geometry);
    console.warn('InstancedMesh2: missing skinIndex or skinWeight attributes, skinning disabled for this geometry.');
  }
  return false;
}

/** @internal One plus the last slot with a nonzero weight in any referenced vertex, at least 1. */
export function countSkinInfluences(weights: SkinAttribute, index: BufferAttribute | null = null): number {
  if (index !== null) return countReferencedInfluences(weights, index);

  let influences = 1;

  for (let v = 0, l = weights.count; v < l && influences < 4; v++) {
    influences = countVertexInfluences(weights, v, influences);
  }

  return influences;
}

function countReferencedInfluences(weights: SkinAttribute, index: BufferAttribute): number {
  const array = index.array;
  let influences = 1;

  for (let i = 0, l = index.count; i < l && influences < 4; i++) {
    influences = countVertexInfluences(weights, array[i], influences);
  }

  return influences;
}

function countVertexInfluences(weights: SkinAttribute, v: number, influences: number): number {
  for (let slot = 3; slot >= influences; slot--) {
    if (weights.getComponent(v, slot) !== 0) return slot + 1;
  }

  return influences;
}

/** @internal Marks with 1 the vertices the index of `geometry` references; `null` without an index (every vertex is referenced). */
export function getReferencedVertices(geometry: BufferGeometry, vertexCount: number): Uint8Array | null {
  const index = geometry.index;

  if (index === null) return null;

  const array = index.array;
  const referenced = new Uint8Array(vertexCount);

  for (let i = 0, l = index.count; i < l; i++) {
    referenced[array[i]] = 1;
  }

  return referenced;
}

/** @internal Version of an attribute: the version of its buffer for an interleaved attribute. */
export function getAttributeVersion(attribute: SkinAttribute): number {
  return (attribute as Partial<InterleavedBufferAttribute>).isInterleavedBufferAttribute === true
    ? (attribute as InterleavedBufferAttribute).data.version
    : (attribute as BufferAttribute).version;
}

/** @internal Skin influences of the geometry a mesh draws, 4 without weights. Cached per mesh. */
export function getSkinInfluences(mesh: InstancedMesh2): number {
  const geometry = mesh.geometry;
  const weights = geometry.getAttribute('skinWeight') as SkinAttribute | undefined;

  if (weights === undefined) return 4;

  const index = geometry.index;
  const version = getAttributeVersion(weights);
  const indexVersion = index === null ? -1 : index.version;
  const isCached = weights === mesh._skinWeights && version === mesh._skinWeightsVersion
    && index === mesh._skinWeightsIndex && indexVersion === mesh._skinWeightsIndexVersion;

  if (!isCached) {
    mesh._skinWeights = weights;
    mesh._skinWeightsVersion = version;
    mesh._skinWeightsIndex = index;
    mesh._skinWeightsIndexVersion = indexVersion;
    mesh._skinInfluences = countSkinInfluences(weights, index);
  }

  return mesh._skinInfluences;
}
