import { AnimationClip, Float32BufferAttribute, LoopRepeat, Mesh, NumberKeyframeTrack, OrthographicCamera, Scene, WebGLRenderTarget } from 'three';
import type { BufferGeometry } from 'three';
import { MeshLambertNodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, MorphAnimationBake, SkeletalAnimationBake, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { createRig, createSkinnedGeometry } from '../helpers/skinning.js';
import { WAVE } from './baked-animation-probe.js';

/** Texture reads in the vertex shaders of the probed builds. */
export interface DataTextureReads {
  backend: 'webgpu' | 'fallback';
  /** `texelFetch` (GLSL) or `textureLoad` (WGSL) calls. */
  loads: number;
  /** Coordinates multiplied by a texture matrix, as three.js does for textures created without UV. */
  uvTransforms: number;
  /** Rows flipped with the texture height, as the WebGL fallback does for textures that may need a y-flip. */
  flips: number;
}

function shaderError(): never {
  throw new Error('Data texture shader compilation failed');
}

function addMorphTargets(geometry: BufferGeometry): void {
  const count = geometry.getAttribute('position').count;
  geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(count * 3).fill(0.05), 3)];
  geometry.morphAttributes.normal = [new Float32BufferAttribute(new Float32Array(count * 3).fill(0.1), 3)];
  geometry.morphTargetsRelative = true;
}

function countReads(backend: 'webgpu' | 'fallback', shaders: readonly string[]): DataTextureReads {
  const code = shaders.join('\n');
  return {
    backend,
    loads: code.split(backend === 'fallback' ? 'texelFetch(' : 'textureLoad(').length - 1,
    uvTransforms: code.match(/\*\s*vec3(<f32>)?\(\s*vec2(<f32>)?\(/g)?.length ?? 0,
    flips: code.match(/textureSize\(\s*\w+,\s*0\s*\)\.y/g)?.length ?? 0
  };
}

/**
 * Builds the meshes that read every kind of data texture (instance data on the fallback, skeletal frames, morph targets,
 * vertex frames) and counts what surrounds their texel reads in the vertex shaders.
 */
export async function dataTextureProbe(backend: 'webgpu' | 'fallback'): Promise<DataTextureReads> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const rig = createRig();
  const skinned = createSkinnedGeometry(rig);
  addMorphTargets(skinned);
  const morphed = createSkinnedGeometry(rig);
  morphed.deleteAttribute('skinIndex');
  morphed.deleteAttribute('skinWeight');
  addMorphTargets(morphed);
  const material = new MeshLambertNodeMaterial();
  const target = new WebGLRenderTarget(16, 16);
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.z = 5;
  const skeletalBake = new SkeletalAnimationBake(rig.skeleton);
  skeletalBake.addClip(WAVE, 4, rig.armature);
  const morphBake = new MorphAnimationBake(new Mesh(morphed));
  morphBake.addClip(new AnimationClip('grow', 1, [new NumberKeyframeTrack('.morphTargetInfluences[0]', [0, 1], [0, 1])]), 4);
  const meshes: InstancedMesh2[] = [];
  try {
    await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual WebGL fallback required');
    renderer.setRenderTarget(target);

    const skinnedMesh = new InstancedMesh2(skinned, material, { capacity: 2 });
    meshes.push(skinnedMesh);
    skinnedMesh.addInstances(2, () => undefined);
    skinnedMesh.setColorAt(0, 0xff0000);
    const source = new Mesh();
    source.morphTargetInfluences = [0.5];
    skinnedMesh.setMorphAt(0, source);
    skinnedMesh.initSkeleton(rig.skeleton);
    skinnedMesh.setBonesAt(0);
    skinnedMesh.setAnimationBake(skeletalBake, true);
    skinnedMesh.playAnimationAt(1, 0, 0.5, 1, LoopRepeat);

    const morphedMesh = new InstancedMesh2(morphed, material, { capacity: 2 });
    meshes.push(morphedMesh);
    morphedMesh.addInstances(2, () => undefined);
    morphedMesh.setAnimationBake(morphBake);
    morphedMesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat);

    const scene = new Scene().add(skinnedMesh, morphedMesh);
    const shaders: string[] = [];
    for (let i = 0; i < meshes.length; i++) {
      shaders.push((await renderer.debug.getShaderAsync(scene, camera, meshes[i])).vertexShader ?? '');
    }
    return countReads(backend, shaders);
  } finally {
    for (let i = 0; i < meshes.length; i++) meshes[i].dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    skeletalBake.dispose();
    morphBake.dispose();
    skinned.dispose();
    morphed.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
