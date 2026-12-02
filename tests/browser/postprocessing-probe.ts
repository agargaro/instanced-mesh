import type { BufferGeometry, Camera, Material, Object3D } from 'three';
import {
  DoubleSide, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { pass, vec4 } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { nextAnimationFrame } from './animation-frame.js';

export type PostprocessingBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * 'pass': the scene rendered by a post-processing pass, then a full-screen effect that swaps color channels.
 * 'override': the pass draws with its own override material. 'cameras': two passes with disjoint camera frusta in the same frame,
 * so each pass culls with its own camera. 'transmission': a transmissive mesh over an opaque one, drawn directly.
 * 'doubleSidedTransmission': as 'transmission' with a double-sided material (back and front passes).
 * 'transmissionPass': 'transmission' drawn by a post-processing pass.
 */
export type PostprocessingScenario = 'pass' | 'override' | 'cameras' | 'transmission' | 'doubleSidedTransmission' | 'transmissionPass';

export interface PostprocessingResult {
  backend: string;
  /** Pixels differing from the scene of ordinary meshes, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
}

const WIDTH = 64;
const HEIGHT = 64;

type Renderer = WebGLRenderer | WebGPURenderer;
type Draw = (renderer: Renderer, target: WebGLRenderTarget) => Promise<Uint8Array>;

function shaderError(): never {
  throw new Error('Post-processing shader compilation failed');
}

function backendOf(renderer: Renderer): string {
  if ((renderer as unknown as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) return 'webgl';
  return (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
}

async function readPixels(renderer: Renderer, target: WebGLRenderTarget): Promise<Uint8Array> {
  if (backendOf(renderer) !== 'webgl') {
    return new Uint8Array(await (renderer as WebGPURenderer).readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
  }
  const gl = (renderer as WebGLRenderer).getContext();
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  (renderer as WebGLRenderer).readRenderTargetPixels(target, 0, 0, WIDTH, HEIGHT, pixels);
  const error = gl.getError();
  if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
  return pixels;
}

function directDraw(scene: Scene, camera: Camera): Draw {
  return async (renderer, target) => {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    return readPixels(renderer, target);
  };
}

const swapChannelsShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse;\nvarying vec2 vUv;\nvoid main() { gl_FragColor = texture2D(tDiffuse, vUv).brga; }'
};

/** One render pass per camera (later passes draw over earlier ones), then the channel swap. */
function composerDraw(renderer: WebGLRenderer, target: WebGLRenderTarget, scene: Scene, cameras: Camera[], override: Material | null): Draw {
  const composer = new EffectComposer(renderer, target.clone());
  composer.renderToScreen = false;
  composer.setSize(WIDTH, HEIGHT);
  for (let i = 0; i < cameras.length; i++) {
    const renderPass = new RenderPass(scene, cameras[i], override ?? undefined);
    renderPass.clear = i === 0;
    composer.addPass(renderPass);
  }
  composer.addPass(new ShaderPass(swapChannelsShader));
  return async () => {
    composer.render();
    const pixels = await readPixels(renderer, composer.readBuffer);
    composer.dispose();
    return pixels;
  };
}

/** One scene pass per camera, added together, then the channel swap. */
function pipelineDraw(renderer: WebGPURenderer, scene: Scene, cameras: Camera[], override: Material | null): Draw {
  const pipeline = new RenderPipeline(renderer);
  let color = null;
  for (let i = 0; i < cameras.length; i++) {
    const scenePass = pass(scene, cameras[i]);
    scenePass.overrideMaterial = override;
    color = color === null ? scenePass : color.add(scenePass);
  }
  if (color === null) throw new Error('A pipeline needs a camera.');
  pipeline.outputNode = vec4(color.b, color.r, color.g, color.a);
  return async (_renderer, target) => {
    renderer.setRenderTarget(target);
    pipeline.render();
    const pixels = await readPixels(renderer, target);
    pipeline.dispose();
    return pixels;
  };
}

function postprocessingDraw(renderer: Renderer, target: WebGLRenderTarget, scene: Scene, cameras: Camera[], override: Material | null): Draw {
  if (backendOf(renderer) === 'webgl') return composerDraw(renderer as WebGLRenderer, target, scene, cameras, override);
  return pipelineDraw(renderer as WebGPURenderer, scene, cameras, override);
}

function orthographicCamera(left: number, right: number): OrthographicCamera {
  const result = new OrthographicCamera(left, right, 1, -1, 0.1, 10);
  result.position.z = 5;
  result.updateMatrixWorld();
  return result;
}

interface Layer {
  geometry: BufferGeometry;
  material: Material;
  positions: number[][];
}

function layersOf(scenario: PostprocessingScenario, geometry: BufferGeometry, materials: Material[]): Layer[] {
  const opaque = new MeshBasicMaterial({ color: 0xff8020 });
  materials.push(opaque);
  if (scenario === 'pass' || scenario === 'override' || scenario === 'cameras') {
    return [{ geometry, material: opaque, positions: [[-0.75, 0.5, 0], [-0.25, -0.5, 0], [0.25, 0.5, 0], [0.75, -0.5, 0], [3, 0, 0]] }];
  }
  const transmissive = new MeshPhysicalMaterial({ color: 0x80ff80, transmission: 1, roughness: 0, thickness: 0 });
  if (scenario === 'doubleSidedTransmission') transmissive.side = DoubleSide;
  materials.push(transmissive);
  return [
    { geometry, material: opaque, positions: [[-0.5, 0, -1], [0.5, 0, -1], [3, 0, -1]] },
    { geometry, material: transmissive, positions: [[-0.4, 0.1, 0], [0.4, -0.1, 0], [-3, 0, 0]] }
  ];
}

function instancedLayer(layer: Layer, meshes: InstancedMesh2[]): InstancedMesh2 {
  const mesh = new InstancedMesh2(layer.geometry, layer.material, { capacity: layer.positions.length });
  mesh.addInstances(layer.positions.length, (instance, index) => {
    instance.position.fromArray(layer.positions[index]);
  });
  meshes.push(mesh);
  return mesh;
}

function ordinaryLayer(layer: Layer, moved: number[] | null): Mesh[] {
  const result: Mesh[] = [];
  for (let i = 0; i < layer.positions.length; i++) {
    const mesh = new Mesh(layer.geometry, layer.material);
    mesh.position.fromArray(i === 0 && moved !== null ? moved : layer.positions[i]);
    result.push(mesh);
  }
  return result;
}

function sceneOf(objects: Object3D[]): Scene {
  const scene = new Scene();
  scene.add(...objects);
  return scene;
}

function mismatches(actual: Uint8Array, expected: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) count++;
  }
  return count;
}

function covered(pixels: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) count++;
  return count;
}

function drawFor(scenario: PostprocessingScenario, renderer: Renderer, target: WebGLRenderTarget, scene: Scene, override: Material): Draw {
  if (scenario === 'transmission' || scenario === 'doubleSidedTransmission') return directDraw(scene, orthographicCamera(-1, 1));
  if (scenario === 'cameras') return postprocessingDraw(renderer, target, scene, [orthographicCamera(-1, 0), orthographicCamera(0, 1)], null);
  return postprocessingDraw(renderer, target, scene, [orthographicCamera(-1, 1)], scenario === 'override' ? override : null);
}

/**
 * Draws InstancedMesh2 layers and the same layers as ordinary meshes through the scenario's pipeline, in a first frame and after
 * moving the first instance of each layer in a later frame.
 */
export async function postprocessingProbe(kind: PostprocessingBackend, scenario: PostprocessingScenario): Promise<PostprocessingResult> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  const geometry = new PlaneGeometry(0.3, 0.3);
  const override = new MeshBasicMaterial({ color: 0x3060ff });
  const materials: Material[] = [override];
  const meshes: InstancedMesh2[] = [];
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const layers = layersOf(scenario, geometry, materials);
    const instancedScene = sceneOf(layers.map((layer) => instancedLayer(layer, meshes)));
    const result: PostprocessingResult = { backend: backendOf(renderer), mismatches: [], coverage: [] };
    const moves = [null, [0, 0.25, 0]];
    for (const moved of moves) {
      if (moved !== null) {
        for (let i = 0; i < meshes.length; i++) meshes[i].setMatrixAt(0, new Matrix4().makeTranslation(moved[0], moved[1], layers[i].positions[0][2]));
        await nextAnimationFrame();
      }
      const ordinaryScene = sceneOf(layers.flatMap((layer) => ordinaryLayer(layer, moved === null ? null : [moved[0], moved[1], layer.positions[0][2]])));
      const actual = await drawFor(scenario, renderer, target, instancedScene, override)(renderer, target);
      const expected = await drawFor(scenario, renderer, target, ordinaryScene, override)(renderer, target);
      result.mismatches.push(mismatches(actual, expected));
      result.coverage.push(covered(expected));
    }
    return result;
  } finally {
    for (const mesh of meshes) {
      mesh._adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
    }
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    geometry.dispose();
    for (const material of materials) material.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
  }
}
