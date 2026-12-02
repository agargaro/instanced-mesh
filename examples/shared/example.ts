import { WebGLRenderer } from 'three';
import type { OrthographicCamera, PerspectiveCamera, Scene } from 'three';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import Stats from 'stats-gl';
import { WebGPURenderer } from 'three/webgpu';
import { prepareInstancedRenderer } from '../../src/index.js';

export type RendererOption = 'webgl' | 'webgpu' | 'fallback';
export type Backend = 'webgl' | 'webgpu' | 'webgl-fallback';

export interface ExampleContext {
  renderer: WebGLRenderer | WebGPURenderer;
  /** Actual backend. Viewport and scissor origins are bottom-left on `webgl` and top-left on node renderers. */
  backend: Backend;
  canvas: HTMLCanvasElement;
  gui: GUI;
}

export interface ExampleScene {
  scene: Scene;
  camera: PerspectiveCamera | OrthographicCamera;
  /** Called before each frame with the elapsed seconds since the previous frame and since the start. */
  update?: (delta: number, elapsed: number) => void;
  /** Replaces the default `renderer.render(scene, camera)`. */
  render?: () => void;
  afterRender?: () => void;
  resize?: (width: number, height: number) => void;
}

/** Folder of the examples in the repository; the example name is appended. */
const sourceBase = 'https://github.com/agargaro/instanced-mesh/tree/webgpu/examples/';

const rendererOptions: Record<RendererOption, string> = {
  webgl: 'WebGLRenderer',
  webgpu: 'WebGPURenderer',
  fallback: 'WebGPURenderer (forceWebGL)'
};

export function getRendererOption(): RendererOption {
  const value = new URLSearchParams(location.search).get('renderer');
  return value === 'webgl' || value === 'fallback' ? value : 'webgpu';
}

function createRenderer(option: RendererOption): WebGLRenderer | WebGPURenderer {
  if (option === 'webgl') return new WebGLRenderer({ antialias: true });
  return new WebGPURenderer({ antialias: true, trackTimestamp: true, forceWebGL: option === 'fallback' });
}

function getBackend(renderer: WebGLRenderer | WebGPURenderer): Backend {
  if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) return 'webgl';
  return ((renderer as WebGPURenderer).backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'webgl-fallback';
}

function describeBackend(option: RendererOption, backend: Backend): string {
  if (backend === 'webgl') return 'WebGLRenderer';
  if (backend === 'webgpu') return 'WebGPURenderer · WebGPU';
  return option === 'fallback' ? 'WebGPURenderer · WebGL2 (forceWebGL)' : 'WebGPURenderer · WebGL2 fallback (WebGPU unavailable)';
}

function createPanel(option: RendererOption): { status: HTMLParagraphElement } {
  const panel = document.querySelector('.panel') ?? document.body.appendChild(document.createElement('aside'));
  panel.classList.add('panel');

  const label = document.createElement('label');
  label.textContent = 'Renderer ';
  const select = document.createElement('select');
  const keys = Object.keys(rendererOptions) as RendererOption[];
  for (let i = 0, l = keys.length; i < l; i++) {
    const key = keys[i];
    select.add(new Option(rendererOptions[key], key, false, key === option));
  }
  select.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('renderer', select.value);
    location.href = url.href;
  });
  label.appendChild(select);

  const status = document.createElement('p');
  status.className = 'status';
  status.textContent = 'Initializing…';

  panel.append(label, status);

  const name = /\/examples\/([^/]+)\//.exec(location.pathname);
  if (name !== null) {
    const source = document.createElement('a');
    source.className = 'source';
    source.href = `${sourceBase}${name[1]}`;
    source.target = '_blank';
    source.rel = 'noopener';
    source.textContent = 'View source on GitHub';
    panel.append(source);
  }

  return { status };
}

function resizeCamera(camera: PerspectiveCamera | OrthographicCamera, width: number, height: number): void {
  const aspect = width / height;
  if ((camera as Partial<PerspectiveCamera>).isPerspectiveCamera === true) {
    (camera as PerspectiveCamera).aspect = aspect;
  } else {
    const orthographic = camera as OrthographicCamera;
    const halfHeight = (orthographic.top - orthographic.bottom) / 2;
    const centerX = (orthographic.left + orthographic.right) / 2;
    orthographic.left = centerX - halfHeight * aspect;
    orthographic.right = centerX + halfHeight * aspect;
  }
  camera.updateProjectionMatrix();
}

/**
 * Creates the renderer selected by the `renderer` URL parameter (`webgl`, `webgpu` or `fallback`), prepares it for
 * InstancedMesh2 and runs the example returned by `setup` in an animation loop.
 */
export function runExample(setup: (context: ExampleContext) => ExampleScene | Promise<ExampleScene>): void {
  const option = getRendererOption();
  const { status } = createPanel(option);
  const renderer = createRenderer(option);
  let running = false;

  function fail(error: unknown): void {
    running = false;
    void renderer.setAnimationLoop(null);
    status.textContent = error instanceof Error ? error.message : String(error);
    status.dataset['error'] = 'true';
    document.body.dataset['state'] = 'error';
    console.error(error);
  }

  window.addEventListener('error', (event) => {
    fail(event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    fail(event.reason);
  });

  async function start(): Promise<void> {
    renderer.debug.onShaderError = () => {
      throw new Error('Shader compilation failed.');
    };
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);

    const backend = getBackend(renderer);
    const canvas = renderer.domElement;
    const gui = new GUI({ title: 'Controls' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x101820);
    document.body.prepend(canvas);
    document.body.dataset['backend'] = backend;
    status.textContent = describeBackend(option, backend);

    // FPS, CPU and GPU frame times (GPU needs timestamp queries, unavailable on some backends).
    const stats = new Stats({ trackGPU: true });
    stats.dom.style.cssText += ';top:calc(100vh - 48px);left:0;';
    document.body.appendChild(stats.dom);
    await stats.init(renderer);

    const example = await setup({ renderer, backend, canvas, gui });
    const { scene, camera } = example;

    function resize(): void {
      const width = window.innerWidth;
      const height = window.innerHeight;
      renderer.setSize(width, height);
      resizeCamera(camera, width, height);
      if (example.resize) example.resize(width, height);
    }

    let previous = performance.now();
    const startTime = previous;

    function frame(): void {
      if (!running) return;
      try {
        const now = performance.now();
        const delta = Math.min((now - previous) / 1000, 0.1);
        previous = now;
        if (example.update) example.update(delta, (now - startTime) / 1000);
        if (example.render) example.render();
        else renderer.render(scene, camera);
        if (example.afterRender) example.afterRender();

        // WebGPURenderer reports GPU time only after its timestamp queries are resolved.
        if (backend !== 'webgl') void (renderer as WebGPURenderer).resolveTimestampsAsync();
        stats.update();
        document.body.dataset['state'] = 'running';
      } catch (error) {
        fail(error);
      }
    }

    window.addEventListener('resize', resize);
    resize();
    running = true;
    await renderer.setAnimationLoop(frame);
  }

  start().catch(fail);
}
