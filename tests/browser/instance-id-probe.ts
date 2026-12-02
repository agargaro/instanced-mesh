import { Color, Float32BufferAttribute, Mesh, OrthographicCamera, Scene, WebGLRenderTarget } from 'three';
import { MeshBasicNodeMaterial, MeshNormalNodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { positionLocal, vec3 } from 'three/tsl';
import { InstancedMesh2, instancedUniform, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { createRig, createSkinnedGeometry } from '../helpers/skinning.js';

/** Shader code of one build of an InstancedMesh2 that reads every per-instance input. */
export interface InstanceIdShaders {
  backend: 'webgpu' | 'fallback';
  /** Draw-index reads in the vertex shader of the full build: attributes on the fallback, storage loads on WebGPU. */
  drawIndexReads: number;
  /** Whether the full build carries the instance color, and whether a `MeshNormalNodeMaterial` build does. */
  colorInDiffuseBuild: boolean;
  colorInNormalBuild: boolean;
  vertexShader: string;
}

function shaderError(): never {
  throw new Error('Instance shader compilation failed');
}

/** Storage loads of the `u32` draw-index buffer in WGSL, or `uint` vertex attributes in GLSL. */
function countDrawIndexReads(backend: 'webgpu' | 'fallback', vertexShader: string): number {
  if (backend === 'fallback') return vertexShader.match(/\bin uint \w+;/g)?.length ?? 0;

  const names = [...vertexShader.matchAll(/var<storage, read> (\w+) : (\w+);/g)].filter(([, , struct]) => new RegExp(`struct ${struct} \\{\\s*value : array< u32 >`).test(vertexShader));
  if (names.length !== 1) throw new Error(`Expected one u32 storage buffer, found ${String(names.length)}.`);
  return vertexShader.split(`${names[0][1]}.value[`).length - 1;
}

/**
 * Builds a skinned, morphed InstancedMesh2 with instance colors and vertex and fragment per-instance uniforms, and returns its
 * shader code and that of the same mesh drawn with a `MeshNormalNodeMaterial`.
 */
export async function instanceIdProbe(backend: 'webgpu' | 'fallback'): Promise<InstanceIdShaders> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const rig = createRig();
  const geometry = createSkinnedGeometry(rig);
  const position = geometry.getAttribute('position');
  geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(position.count * 3).fill(0.1), 3)];
  geometry.morphTargetsRelative = true;
  const material = new MeshBasicNodeMaterial({ colorNode: instancedUniform('tint', 'vec3') });
  material.positionNode = positionLocal.add(vec3(0, instancedUniform('offset', 'float'), 0));
  const normalMaterial = new MeshNormalNodeMaterial();
  const target = new WebGLRenderTarget(16, 16);
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.z = 2;
  try {
    await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual WebGL fallback required');
    renderer.setRenderTarget(target);
    const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
    mesh.addInstances(2, () => undefined);
    mesh.initSkeleton(rig.skeleton);
    const { offset, tint } = mesh.initUniformsPerInstance({ vertex: { offset: 'float' }, fragment: { tint: 'vec3' } });
    const morphSource = new Mesh(geometry);
    morphSource.morphTargetInfluences = [0.5];
    for (let id = 0; id < 2; id++) {
      mesh.setColorAt(id, new Color(0.5, 1, 0.5));
      mesh.setMorphAt(id, morphSource);
      mesh.setUniformAt(id, offset, id * 0.1);
      mesh.setUniformAt(id, tint, new Color(1, 0.5, 0.5));
    }
    const scene = new Scene().add(mesh);
    const full = await renderer.debug.getShaderAsync(scene, camera, mesh);
    scene.overrideMaterial = normalMaterial;
    const normal = await renderer.debug.getShaderAsync(scene, camera, mesh);
    const vertexShader = full.vertexShader ?? '';
    const normalShaders = `${normal.vertexShader ?? ''}${normal.fragmentShader ?? ''}`;
    if (vertexShader === '' || normalShaders === '') throw new Error('Missing shader code');
    return {
      backend, drawIndexReads: countDrawIndexReads(backend, vertexShader), colorInDiffuseBuild: vertexShader.includes('ezim2Color'),
      colorInNormalBuild: normalShaders.includes('ezim2Color'), vertexShader
    };
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    geometry.dispose();
    material.dispose();
    normalMaterial.dispose();
    await renderer.dispose();
  }
}
