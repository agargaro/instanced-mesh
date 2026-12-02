import { ACESFilmicToneMapping, HalfFloatType, RenderTarget, UnsignedByteType, WebGLRenderer, WebGLRenderTarget } from 'three';
import type { PerspectiveCamera, RenderTargetOptions, Scene } from 'three';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import Stats from 'stats-gl';
import { WebGPURenderer } from 'three/webgpu';
import { prepareInstancedRenderer } from '@three.ez/instanced-mesh';
import { createCodePanel } from './code.js';
import { hint } from './hints.js';

export type RendererOption = 'webgl' | 'webgpu' | 'fallback';
export type Backend = 'webgl' | 'webgpu' | 'webgl-fallback';

/** A rectangle in CSS pixels from the top-left corner of the page. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExampleContext {
  renderer: WebGLRenderer | WebGPURenderer;
  backend: Backend;
  gui: GUI;
  /** Adds a labeled value to the panel and returns its setter. */
  addMetric: (label: string) => (value: string) => void;
  /** Adds the average CPU time per frame of some work to the panel: wrap the work in `begin` and `end`. */
  addTimer: (label: string, digits?: number) => Timer;
  /** Renders `scene` and returns the triangles and draw calls of that render alone (shadow maps included). */
  renderCounted: (scene: Scene, camera: PerspectiveCamera) => RenderCounts;
  /** Triangles and draw calls of the last `renderCounted`. */
  counts: RenderCounts;
  /** A render target of the type `renderer` accepts. */
  createRenderTarget: (width: number, height: number, options?: RenderTargetOptions) => RenderTarget;
}

export interface RenderCounts {
  triangles: number;
  drawCalls: number;
}

export interface Example {
  scene: Scene;
  camera: PerspectiveCamera;
  /** Camera controls, updated after `update`. */
  controls?: { update: (delta: number) => unknown };
  /** Called before each frame with the seconds since the previous frame (at most 0.1). */
  update?: (delta: number) => void;
  /** Replaces the default `renderer.render(scene, camera)`. */
  render?: () => void;
  /** Called four times a second after a frame, to show metrics in the panel. */
  refresh?: () => void;
  resize?: (width: number, height: number) => void;
}

/** Average CPU time per frame of some work, shown in the panel twice a second. */
export class Timer {
  private readonly _show: (value: string) => void;
  private readonly _digits: number;
  private _start = 0;
  private _total = 0;
  private _samples = 0;

  public constructor(show: (value: string) => void, digits: number) {
    this._show = show;
    this._digits = digits;
  }

  public begin(): void {
    this._start = performance.now();
  }

  public end(): void {
    this._total += performance.now() - this._start;
    this._samples++;
  }

  /** Shows the average since the previous call. Without samples the work was skipped: 0 ms. */
  public flush(): void {
    this._show(`${(this._samples > 0 ? this._total / this._samples : 0).toFixed(this._digits)} ms`);
    this._total = 0;
    this._samples = 0;
  }
}

const rendererNames: Record<RendererOption, string> = {
  webgl: 'WebGLRenderer',
  webgpu: 'WebGPURenderer',
  fallback: 'WebGPURenderer (forceWebGL)'
};

const sourceBase = 'https://github.com/agargaro/instanced-mesh/tree/webgpu/new-examples/';
/** Folder of an example page, served as `<folder>/` or `<folder>/index.html`; `null` for other pages. */
const exampleFolder = /([^/]+)\/(?:index\.html)?$/.exec(location.pathname)?.[1] ?? null;
const refreshPeriod = 0.25;
const timerPeriod = 0.5;

export interface RunOptions {
  /** Renderers the page offers; the first is the default. */
  renderers?: readonly RendererOption[];
  /** Prepares the renderer before `setup`; `null` skips it (pages of the legacy library). */
  prepare?: ((renderer: WebGLRenderer | WebGPURenderer) => void) | null;
}

const allRenderers: readonly RendererOption[] = ['webgpu', 'webgl', 'fallback'];

function getRendererOption(renderers: readonly RendererOption[]): RendererOption {
  const value = new URLSearchParams(location.search).get('renderer');
  for (const option of renderers) if (option === value) return option;
  return renderers[0];
}

/** Renderer settings fixed at construction, read from the URL: `?output=byte`, `?aa=off`. */
function getSetting(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

function createRenderer(option: RendererOption): WebGLRenderer | WebGPURenderer {
  const antialias = getSetting('aa') !== 'off';
  if (option === 'webgl') return new WebGLRenderer({ antialias });
  const outputBufferType = getSetting('output') === 'byte' ? UnsignedByteType : HalfFloatType;
  return new WebGPURenderer({ antialias, trackTimestamp: true, forceWebGL: option === 'fallback', outputBufferType });
}

function getBackend(option: RendererOption, renderer: WebGLRenderer | WebGPURenderer): Backend {
  if (option === 'webgl') return 'webgl';
  return ((renderer as WebGPURenderer).backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'webgl-fallback';
}

/** A note only when the backend is not the one the menu names: WebGPU unavailable. */
function describeBackend(option: RendererOption, backend: Backend): string {
  return option === 'webgpu' && backend === 'webgl-fallback' ? 'WebGPU unavailable: WebGL2 fallback.' : '';
}

const githubIcon = '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';

/**
 * Completes the panel of the page: metrics, renderer menu with the source link, renderer settings (closed), status line
 * (loading, errors, fallback).
 */
function createPanel(option: RendererOption, renderers: readonly RendererOption[]): { status: HTMLElement; metrics: HTMLElement } {
  const panel = document.querySelector('.panel') ?? document.body.appendChild(document.createElement('aside'));
  panel.classList.add('panel');

  const metrics = document.createElement('dl');
  metrics.className = 'metrics';

  const row = document.createElement('div');
  row.className = 'renderer';
  const label = document.createElement('label');
  label.className = 'setting';
  const title = document.createElement('span');
  title.textContent = 'Renderer';
  label.appendChild(title);
  const select = document.createElement('select');
  for (const key of renderers) select.add(new Option(rendererNames[key], key, false, key === option));
  select.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('renderer', select.value);
    location.href = url.href;
  });
  label.appendChild(select);
  row.appendChild(label);

  if (exampleFolder !== null) {
    const source = document.createElement('a');
    source.className = 'source';
    source.href = `${sourceBase}${exampleFolder}`;
    source.target = '_blank';
    source.rel = 'noopener';
    source.title = 'Source on GitHub';
    source.setAttribute('aria-label', 'Source on GitHub');
    source.innerHTML = githubIcon;
    row.appendChild(source);
  }

  // Settings of the renderer, not of the example: closed unless one of them is changed.
  const settings = document.createElement('details');
  settings.className = 'settings';
  settings.open = getSetting('output') !== null || getSetting('aa') !== null;
  const summary = document.createElement('summary');
  summary.textContent = 'Renderer settings';
  settings.append(summary, ...createSettingRows(option));

  const status = document.createElement('p');
  status.className = 'status';
  status.textContent = 'Initializing…';

  panel.append(metrics, row, settings, status);
  return { status, metrics };
}

/**
 * A menu for a renderer setting stored in the URL parameter `name` (the first option is the default, without parameter).
 * A change reloads the page: three.js fixes these settings when the renderer is created.
 */
function createSettingRow(label: string, name: string, options: readonly (readonly [string, string])[], tip: string): HTMLElement {
  const row = document.createElement('label');
  row.className = 'setting';
  const title = document.createElement('span');
  title.textContent = label;
  const select = document.createElement('select');
  const current = getSetting(name) ?? options[0][0];
  for (const [value, text] of options) select.add(new Option(text, value, false, value === current));
  select.addEventListener('change', () => {
    const url = new URL(location.href);
    if (select.value === options[0][0]) url.searchParams.delete(name);
    else url.searchParams.set(name, select.value);
    location.href = url.href;
  });
  row.append(title, select);
  hint({ $name: title }, tip);
  return row;
}

function createSettingRows(option: RendererOption): HTMLElement[] {
  const rows: HTMLElement[] = [];
  if (option !== 'webgl') {
    rows.push(createSettingRow('Output buffer', 'output', [['half', 'HalfFloat'], ['byte', '8-bit']],
      'WebGPURenderer draws into this buffer, then tone maps it to the canvas. 8-bit halves the memory traffic, so blending is cheaper, but clips highlights before tone mapping and bands dark gradients.'));
  }
  const samples = option === 'webgl' ? 'On (default)' : 'MSAA 4×';
  rows.push(createSettingRow('Antialiasing', 'aa', [['on', samples], ['off', 'Off']], option === 'webgpu'
    ? 'Multisampling of the scene. WebGPU supports only 4 samples or none. Off saves memory traffic, with jagged edges.'
    : 'Multisampling of the canvas, on by default; the browser picks the samples, usually 4. Off saves memory traffic, with jagged edges.'));
  return rows;
}

function createMetric(container: HTMLElement, label: string): (value: string) => void {
  const term = document.createElement('dt');
  term.textContent = label;
  const value = document.createElement('dd');
  container.append(term, value);
  let current = '';
  return (text) => {
    if (text === current) return;
    current = text;
    value.textContent = text;
  };
}

/**
 * Creates the renderer chosen by the `renderer` URL parameter (`webgl`, `webgpu` or `fallback`), prepares it for
 * InstancedMesh2, applies the shared tone mapping and runs the example returned by `setup`.
 */
export function runExample(setup: (context: ExampleContext) => Example | Promise<Example>, options: RunOptions = {}): void {
  const renderers = options.renderers ?? allRenderers;
  const prepare = options.prepare === undefined ? prepareInstancedRenderer : options.prepare;
  const option = getRendererOption(renderers);
  const { status, metrics } = createPanel(option, renderers);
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
    if (option !== 'webgl') await (renderer as WebGPURenderer).init();
    prepare?.(renderer);

    const backend = getBackend(option, renderer);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // A hidden page can report a zero size, which WebGPU cannot render to.
    renderer.setSize(Math.max(window.innerWidth, 1), Math.max(window.innerHeight, 1));
    renderer.toneMapping = ACESFilmicToneMapping;
    document.body.prepend(renderer.domElement);
    document.body.dataset['backend'] = backend;
    status.textContent = describeBackend(option, backend);

    const stats = new Stats({ trackGPU: true, horizontal: true });
    stats.dom.classList.add('stats');
    document.body.appendChild(stats.dom);
    await stats.init(renderer);

    const gui = new GUI({ title: 'Controls', width: 270 });
    void createCodePanel(gui.domElement);

    const counts: RenderCounts = { triangles: 0, drawCalls: 0 };
    const timers: Timer[] = [];
    const context: ExampleContext = {
      renderer,
      backend,
      gui,
      addMetric: (label) => createMetric(metrics, label),
      addTimer: (label, digits = 2) => {
        const timer = new Timer(createMetric(metrics, label), digits);
        timers.push(timer);
        return timer;
      },
      renderCounted: (scene, camera) => {
        // WebGPURenderer counts over the whole frame, WebGLRenderer per render call.
        const info = renderer.info.render as { triangles: number; calls?: number; drawCalls?: number };
        const perFrame = backend !== 'webgl';
        const triangles = perFrame ? info.triangles : 0;
        const drawCalls = perFrame ? info.drawCalls ?? 0 : 0;
        renderer.render(scene, camera);
        counts.triangles = info.triangles - triangles;
        counts.drawCalls = (perFrame ? info.drawCalls ?? 0 : info.calls ?? 0) - drawCalls;
        return counts;
      },
      counts,
      createRenderTarget: (width, height, targetOptions) => backend === 'webgl'
        ? new WebGLRenderTarget(width, height, targetOptions)
        : new RenderTarget(width, height, targetOptions)
    };

    const example = await setup(context);
    const { scene, camera } = example;

    function resize(): void {
      const width = Math.max(window.innerWidth, 1);
      const height = Math.max(window.innerHeight, 1);
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      example.resize?.(width, height);
    }

    let previous = performance.now();
    let refreshAge = Infinity;
    let timerAge = 0;

    /** Panel metrics: `refresh` four times a second, timer averages twice a second. */
    function refresh(delta: number): void {
      refreshAge += delta;
      timerAge += delta;
      if (refreshAge >= refreshPeriod) {
        refreshAge = 0;
        example.refresh?.();
      }
      if (timerAge < timerPeriod) return;
      timerAge = 0;
      for (const timer of timers) timer.flush();
    }

    function frame(): void {
      if (!running) return;
      try {
        const now = performance.now();
        const delta = Math.min((now - previous) / 1000, 0.1);
        previous = now;
        example.update?.(delta);
        example.controls?.update(delta);
        if (example.render) example.render();
        else renderer.render(scene, camera);
        // WebGPURenderer reports GPU time only after its timestamp queries are resolved.
        if (backend !== 'webgl') void (renderer as WebGPURenderer).resolveTimestampsAsync();
        stats.update();
        refresh(delta);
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
