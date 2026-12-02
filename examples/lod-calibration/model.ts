import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { Material, Mesh, MeshStandardMaterial, Object3D, WebGLRenderer } from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { WebGPURenderer } from 'three/webgpu';
import { withAssetLoaders } from '../shared/loaders.js';
import { assetBase, KINDS } from '../shared/monsters.js';

/** Attributes kept from the file: positions and, when every mesh has them, normals and UVs. Skin and morph data are dropped. */
const ATTRIBUTES = ['position', 'normal', 'uv'];

/** A model to calibrate: every mesh of a glTF file merged, in the rest pose, into one indexed geometry. */
export interface CalibrationModel {
  name: string;
  /** Indexed (32-bit), with float positions, normals and, if present, UVs, in the world space of the file. */
  geometry: BufferGeometry;
  /** Material of the first mesh. */
  material: Material;
  /** Largest side of the bounding box: meshoptimizer measures relative errors in this unit. */
  extent: number;
}

/** Monsters of the examples, with their first skin. */
export const PRESETS: readonly string[] = KINDS.map((kind) => kind.name);

export async function loadPreset(renderer: WebGLRenderer | WebGPURenderer, name: string): Promise<CalibrationModel> {
  const kind = KINDS.find((candidate) => candidate.name === name) ?? KINDS[0];
  const [gltf, skin] = await withAssetLoaders(renderer, async (loaders) => Promise.all([
    loaders.gltf.loadAsync(`${assetBase}${kind.model}`),
    loaders.ktx2.loadAsync(`${assetBase}${kind.textures[0]}`)
  ]));
  const model = createModel(kind.model, gltf.scene);
  const material = model.material as Partial<MeshStandardMaterial>;
  if (material.map !== undefined) {
    material.map = skin;
    model.material.needsUpdate = true;
  }
  return model;
}

/** A `.glb` file, or a `.gltf` file with embedded resources; meshopt-compressed buffers and KTX2 textures are supported. */
export async function loadFile(renderer: WebGLRenderer | WebGPURenderer, file: File): Promise<CalibrationModel> {
  const buffer = await file.arrayBuffer();
  const gltf = await withAssetLoaders(renderer, async (loaders) => loaders.gltf.parseAsync(buffer, ''));
  return createModel(file.name, gltf.scene);
}

function createModel(name: string, root: Object3D): CalibrationModel {
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverse((object) => {
    if ((object as Partial<Mesh>).isMesh === true) meshes.push(object as Mesh);
  });
  if (meshes.length === 0) throw new Error(`${name} has no meshes.`);

  const names = ATTRIBUTES.filter((attribute) => meshes.every((mesh) => mesh.geometry.hasAttribute(attribute)));
  const geometry = mergeGeometries(meshes.map((mesh) => createPart(mesh, names)));
  const index = geometry.getIndex();
  if (index === null) throw new Error(`${name} could not be indexed.`);
  geometry.setIndex(new BufferAttribute(new Uint32Array(index.array), 1));
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const size = geometry.boundingBox?.getSize(new Vector3()) ?? new Vector3(1, 1, 1);
  const source = meshes[0].material;
  return { name, geometry, material: Array.isArray(source) ? source[0] : source, extent: Math.max(size.x, size.y, size.z) };
}

/** A copy of the geometry of a mesh with float attributes, moved to world space and indexed. */
function createPart(mesh: Mesh, names: readonly string[]): BufferGeometry {
  const source = mesh.geometry;
  const part = new BufferGeometry();
  for (let a = 0, l = names.length; a < l; a++) {
    const attribute = source.getAttribute(names[a]);
    const values = new Float32Array(attribute.count * attribute.itemSize);
    for (let v = 0; v < attribute.count; v++) {
      for (let c = 0; c < attribute.itemSize; c++) values[v * attribute.itemSize + c] = attribute.getComponent(v, c);
    }
    part.setAttribute(names[a], new BufferAttribute(values, attribute.itemSize));
  }
  const index = source.getIndex();
  part.setIndex(index === null ? null : new BufferAttribute(new Uint32Array(index.array), 1));
  part.applyMatrix4(mesh.matrixWorld);
  return index === null ? mergeVertices(part) : part;
}
