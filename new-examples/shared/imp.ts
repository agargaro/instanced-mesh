import { AnimationClip, AnimationMixer, BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three';
import type { KeyframeTrack, MeshStandardMaterial, Object3D, Skeleton, SkinnedMesh, WebGLRenderer } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { WebGPURenderer } from 'three/webgpu';
import { loadPackedGLTF } from './loaders.js';

export interface StaticModel {
  /** Indexed geometry with position, normal and uv, standing on y = 0 and centered on the y axis. */
  geometry: BufferGeometry;
  material: MeshStandardMaterial;
}

/**
 * The Imp (`public/assets/Imp.glb`) frozen in the first frame of a clip of the animation library (`UAL1_Standard.glb`): its
 * parts are merged and skinned once on the CPU, so the result is a static geometry without skeleton.
 */
export async function loadImpStatue(renderer: WebGLRenderer | WebGPURenderer, clipName = 'Idle_Loop'): Promise<StaticModel> {
  const { root, meshes, clips } = await loadImp(renderer, [clipName]);
  const mixer = new AnimationMixer(root);
  mixer.clipAction(clips[0]).play();
  mixer.update(0);
  root.updateMatrixWorld(true);

  const parts: BufferGeometry[] = [];
  for (const mesh of meshes) parts.push(pose(mesh));
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();

  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box !== null) geometry.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  geometry.computeBoundingSphere();
  return { geometry, material: meshes[0].material as MeshStandardMaterial };
}

export interface SkinnedModel {
  /** One indexed geometry in the bind pose, with position, normal, uv, skinIndex and skinWeight. */
  geometry: BufferGeometry;
  material: MeshStandardMaterial;
  skeleton: Skeleton;
  bindMatrix: Matrix4;
  /** The hierarchy of the bones, where the clips are sampled. */
  root: Object3D;
  /** The requested clips, in order. */
  clips: AnimationClip[];
}

/**
 * The Imp with its skeleton: its parts merged into one skinned geometry and clips of the animation library (`UAL1_Standard.glb`)
 * retargeted onto its rig.
 */
export async function loadImpRig(renderer: WebGLRenderer | WebGPURenderer, clipNames: readonly string[]): Promise<SkinnedModel> {
  const { root, meshes, clips } = await loadImp(renderer, clipNames);
  const source = meshes[0];
  const geometry = mergeSkinned(meshes);
  for (const mesh of meshes) mesh.removeFromParent();
  return { geometry, material: source.material as MeshStandardMaterial, skeleton: source.skeleton, bindMatrix: source.bindMatrix.clone(), root, clips };
}

interface LoadedImp {
  root: Object3D;
  meshes: SkinnedMesh[];
  clips: AnimationClip[];
}

/** Loads the Imp and the animation library, and retargets `clipNames` onto the rig. */
async function loadImp(renderer: WebGLRenderer | WebGPURenderer, clipNames: readonly string[]): Promise<LoadedImp> {
  const [model, library] = await Promise.all([loadPackedGLTF(renderer, 'Imp.glb'), loadPackedGLTF(renderer, 'UAL1_Standard.glb')]);
  const root = model.scene;
  const meshes: SkinnedMesh[] = [];
  root.traverse((object) => {
    if ((object as Partial<SkinnedMesh>).isSkinnedMesh === true) meshes.push(object as SkinnedMesh);
  });
  if (meshes.length === 0) throw new Error('Imp.glb has no skinned mesh.');

  const bones = new Set<string>();
  root.traverse((object) => bones.add(object.name));
  const ratio = pelvisHeight(root) / pelvisHeight(library.scene);
  const clips: AnimationClip[] = [];
  for (const name of clipNames) clips.push(retargetClip(findClip(library, name), bones, ratio));
  return { root, meshes, clips };
}

const skinnedAttributes = ['position', 'normal', 'uv', 'skinIndex', 'skinWeight'];

/**
 * Parts bound to one skeleton in one indexed geometry: `skinIndex` as 16-bit integers and the other attributes as floats, so
 * parts merge whatever their glTF component types.
 */
function mergeSkinned(meshes: SkinnedMesh[]): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const mesh of meshes) {
    const source = mesh.geometry;
    const part = new BufferGeometry();
    for (const name of skinnedAttributes) {
      const attribute = source.getAttribute(name);
      const size = attribute.itemSize;
      const values = name === 'skinIndex' ? new Uint16Array(attribute.count * size) : new Float32Array(attribute.count * size);
      for (let i = 0; i < attribute.count; i++) {
        for (let c = 0; c < size; c++) values[i * size + c] = attribute.getComponent(i, c);
      }
      part.setAttribute(name, new BufferAttribute(values, size));
    }
    const index = source.getIndex();
    if (index !== null) part.setIndex(new BufferAttribute(new Uint32Array(index.array), 1));
    parts.push(part);
  }
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return geometry;
}

const _matrix = new Matrix4();
const _bone = new Matrix4();
const _vector = new Vector3();

/** World-space position, normal and uv of a skinned part in the current pose of its skeleton. */
function pose(mesh: SkinnedMesh): BufferGeometry {
  const source = mesh.geometry;
  const position = source.getAttribute('position');
  const normal = source.getAttribute('normal');
  const uv = source.getAttribute('uv');
  const skinIndex = source.getAttribute('skinIndex');
  const skinWeight = source.getAttribute('skinWeight');
  const { bones, boneInverses } = mesh.skeleton;
  const positions = new Float32Array(position.count * 3);
  const normals = new Float32Array(position.count * 3);
  const uvs = new Float32Array(position.count * 2);

  for (let i = 0; i < position.count; i++) {
    // Linear blend skinning as in the shader, in world space: matrixWorld · bindMatrixInverse · Σ wᵢ·boneᵢ · bindMatrix.
    _matrix.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    for (let j = 0; j < 4; j++) {
      const weight = skinWeight.getComponent(i, j);
      if (weight === 0) continue;
      const bone = skinIndex.getComponent(i, j);
      _bone.multiplyMatrices(bones[bone].matrixWorld, boneInverses[bone]);
      for (let k = 0; k < 16; k++) _matrix.elements[k] += _bone.elements[k] * weight;
    }
    _matrix.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix).premultiply(mesh.matrixWorld);

    _vector.fromBufferAttribute(position, i).applyMatrix4(_matrix).toArray(positions, i * 3);
    _vector.fromBufferAttribute(normal, i).transformDirection(_matrix).toArray(normals, i * 3);
    uvs[i * 2] = uv.getX(i);
    uvs[i * 2 + 1] = uv.getY(i);
  }

  const part = new BufferGeometry();
  part.setAttribute('position', new BufferAttribute(positions, 3));
  part.setAttribute('normal', new BufferAttribute(normals, 3));
  part.setAttribute('uv', new BufferAttribute(uvs, 2));
  const index = source.getIndex();
  if (index !== null) part.setIndex(new BufferAttribute(new Uint32Array(index.array), 1));
  return part;
}

/** Rotations of the bones the rig has, and the pelvis translation scaled to the rig: a library clip on a smaller monster. */
function retargetClip(clip: AnimationClip, bones: ReadonlySet<string>, pelvisRatio: number): AnimationClip {
  const tracks: KeyframeTrack[] = [];
  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    const node = track.name.slice(0, dot);
    const property = track.name.slice(dot + 1);
    if (!bones.has(node)) continue;
    if (property === 'quaternion') tracks.push(track.clone());
    if (property !== 'position' || node !== 'pelvis') continue;
    const copy = track.clone();
    for (let j = 0; j < copy.values.length; j++) copy.values[j] *= pelvisRatio;
    tracks.push(copy);
  }
  return new AnimationClip(clip.name, clip.duration, tracks);
}

function pelvisHeight(root: Object3D): number {
  const pelvis = root.getObjectByName('pelvis');
  if (pelvis === undefined) throw new Error('The rig has no pelvis.');
  root.updateMatrixWorld(true);
  return pelvis.matrixWorld.elements[13];
}

function findClip(gltf: GLTF, name: string): AnimationClip {
  const clip = gltf.animations.find((animation) => animation.name === name);
  if (clip === undefined) throw new Error(`Animation "${name}" not found.`);
  return clip;
}
