import { DirectionalLight, DoubleSide, Mesh, MeshLambertMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { nextAnimationFrame } from './animation-frame.js';

/**
 * Where the shadow pass is nested in the main render. Shadow maps render inside the draw of the first receiver.
 * 'first': the InstancedMesh2 is the first receiver, so the shadow pass is nested in its own main draw.
 * 'second': the ground draws first, so the shadow pass is nested before the InstancedMesh2 main draw.
 * 'after': the InstancedMesh2 does not receive and draws before the ground, so the shadow pass is nested after its main draw.
 */
export type ShadowReceiverOrder = 'first' | 'second' | 'after';

export interface ShadowSelectionFrame {
  /** Shadow draws of the InstancedMesh2 during the main render, one per geometry group. */
  shadowPasses: number;
  /** Selections run by the main render, with its nested shadow pass. */
  selections: number;
  /** Instance IDs whose main-view center sample is lit. */
  drawn: number[];
  /** Instance IDs whose shadow center sample on the ground is dark. */
  shadows: number[];
  /** Draw-index selection left in the CPU buffer after the main render (diagnostic). */
  selection: number[];
  /** Pixels that differ from the equivalent scene of ordinary meshes. */
  mismatchedPixels: number;
}

export interface ShadowSelectionResult {
  /** Backend actually used after initialization. */
  backend: 'webgpu' | 'fallback' | 'unknown';
  /** Frame 0: every instance visible. Frame 1: ID 1 hidden, which changes both selections. */
  frames: ShadowSelectionFrame[];
}

const WIDTH = 64;
const HEIGHT = 32;
/** Main view covers x in [-1, 1] at z = 0: ID 0 main only, ID 1 both, ID 2 shadow only. */
const INSTANCE_X = [-0.5, 0.5, 2];
/** The light casts along (-1.25, 0, -1): an instance at x on z = 0 shades the ground (z = -1) at x - 1.25. */
const SHADOW_OFFSET_X = -1.25;
const SHADOW_IDS = [1, 2];

function shaderError(): never {
  throw new Error('Shadow selection shader compilation failed');
}

/** Its shadow camera covers light-space x in [-0.8, 0.8]: IDs 1 and 2 (at -0.47 and 0.47), not ID 0 (at -1.09). */
function addShadowLight(scene: Scene): DirectionalLight {
  const light = new DirectionalLight(0xffffff, 2);
  light.position.set(1.25 - SHADOW_OFFSET_X * 4, 0, 4);
  light.target.position.set(1.25, 0, 0);
  light.castShadow = true;
  light.shadow.mapSize.set(64, 32);
  const camera = light.shadow.camera;
  camera.left = -0.8;
  camera.right = 0.8;
  camera.top = 0.5;
  camera.bottom = -0.5;
  camera.near = 0.1;
  camera.far = 20;
  camera.updateProjectionMatrix();
  scene.add(light, light.target);
  return light;
}

function addGround(scene: Scene, order: ShadowReceiverOrder, geometry: PlaneGeometry, material: MeshLambertMaterial): void {
  const ground = new Mesh(geometry, material);
  ground.position.z = -1;
  ground.receiveShadow = true;
  ground.renderOrder = order === 'second' ? -1 : 1;
  scene.add(ground);
}

function column(x: number): number {
  return Math.floor((x + 1) * WIDTH / 2);
}

function red(pixels: Uint8Array, x: number): number {
  return pixels[((HEIGHT / 2) * WIDTH + column(x)) * 4];
}

/** A plane split into a left and a right cell, each in its own group. */
function groupedGeometry(): PlaneGeometry {
  const geometry = new PlaneGeometry(0.25, 0.25, 2, 1);
  geometry.addGroup(0, 6, 0);
  geometry.addGroup(6, 6, 1);
  return geometry;
}

/**
 * Renders an InstancedMesh2 that casts a directional shadow onto a ground plane in view. The shadow camera selects
 * different instances than the main camera, so both the main image and the shadows show which selection each pass drew.
 * Each frame is compared with an equivalent scene of ordinary meshes. With `groups`, two group draws per pass share the
 * selection of their pass, while the nested shadow pass between them selects for its own camera.
 */
export async function shadowSelectionProbe(order: ShadowReceiverOrder, forceWebGL: boolean, groups = false): Promise<ShadowSelectionResult> {
  const renderer = new WebGPURenderer({ antialias: false, forceWebGL });
  renderer.debug.onShaderError = shaderError;
  const geometry = groups ? groupedGeometry() : new PlaneGeometry(0.25, 0.25);
  const groundGeometry = new PlaneGeometry(4, 2);
  // Constant emissive shading keeps instance pixels independent of shadow-map precision; the lit material still receives.
  // Shadow passes render back faces of front-sided materials, which would drop these planes from the shadow map.
  const material = new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide });
  const materials = groups ? [material, material.clone()] : material;
  const groundMaterial = new MeshLambertMaterial({ color: 0xffffff });
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  const lights: DirectionalLight[] = [];
  let mesh: InstancedMesh2 | undefined;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = renderer.backend instanceof WebGPUBackend ? 'webgpu' : renderer.backend instanceof WebGLBackend ? 'fallback' : 'unknown';
    renderer.shadowMap.enabled = true;
    renderer.setSize(WIDTH, HEIGHT);
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);

    const instancedMesh = new InstancedMesh2(geometry, materials, { capacity: INSTANCE_X.length });
    mesh = instancedMesh;
    // Global bounds are outside this test; per-instance culling remains enabled.
    instancedMesh.frustumCulled = false;
    instancedMesh.castShadow = true;
    instancedMesh.receiveShadow = order !== 'after';
    instancedMesh.addInstances(INSTANCE_X.length, (instance, id) => {
      instance.position.x = INSTANCE_X[id];
    });
    let shadowPasses = 0;
    let selections = 0;
    const performFrustumCulling = instancedMesh.performFrustumCulling;
    instancedMesh.performFrustumCulling = function (...args) {
      selections++;
      performFrustumCulling.apply(this, args);
    };
    const onBeforeShadow = instancedMesh.onBeforeShadow;
    instancedMesh.onBeforeShadow = function (...args) {
      shadowPasses++;
      onBeforeShadow.apply(this, args);
    };
    const scene = new Scene();
    addGround(scene, order, groundGeometry, groundMaterial);
    scene.add(instancedMesh);
    lights.push(addShadowLight(scene));

    const reference = new Scene();
    addGround(reference, order, groundGeometry, groundMaterial);
    const ordinaries = INSTANCE_X.map((x) => {
      const ordinary = new Mesh(geometry, materials);
      ordinary.position.x = x;
      ordinary.castShadow = true;
      ordinary.receiveShadow = instancedMesh.receiveShadow;
      reference.add(ordinary);
      return ordinary;
    });
    lights.push(addShadowLight(reference));

    async function renderFrame(): Promise<ShadowSelectionFrame> {
      shadowPasses = 0;
      selections = 0;
      renderer.render(scene, camera);
      const passes = shadowPasses;
      const mainSelections = selections;
      const selection = Array.from(instancedMesh._indexBuffer.array.subarray(0, instancedMesh.count));
      const actual = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
      renderer.render(reference, camera);
      const expected = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
      if (backend === 'fallback') {
        const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
        const error = gl.getError();
        if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
      }
      // Center samples, 4 px from rasterized edges, of linear values: instances 1, lit ground 2 * N.L / PI (about 0.4), shadow 0.
      const drawn = INSTANCE_X.flatMap((x, id) => (x < 1 && red(actual, x) > 200 ? [id] : []));
      const shadows = SHADOW_IDS.filter((id) => red(actual, INSTANCE_X[id] + SHADOW_OFFSET_X) < 20);
      let mismatchedPixels = 0;
      for (let i = 0; i < actual.length; i += 4) {
        if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) mismatchedPixels++;
      }
      return { shadowPasses: passes, selections: mainSelections, drawn, shadows, selection, mismatchedPixels };
    }

    await renderer.compileAsync(scene, camera);
    const frames = [await renderFrame()];
    instancedMesh.setVisibilityAt(1, false);
    ordinaries[1].visible = false;
    // The reference light renders its shadow map once per frame: a second render in the same frame would keep ID 1's shadow.
    await nextAnimationFrame();
    frames.push(await renderFrame());
    const result: ShadowSelectionResult = { backend, frames };
    console.info(`Shadow selection probe (${order}): ${JSON.stringify(result)}`);
    return result;
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    mesh?._colorBuffer?.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    for (const light of lights) light.dispose();
    geometry.dispose();
    groundGeometry.dispose();
    if (Array.isArray(materials)) for (const entry of materials) entry.dispose();
    else materials.dispose();
    groundMaterial.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
