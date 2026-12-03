import { BufferGeometry, GLSL3, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer } from 'three';
import type { DataTexture } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import type { StorageBufferAttribute } from 'three/webgpu';
import { int, storage, uint, vec3 } from 'three/tsl';
import { InstanceBuffer } from '../src/core/InstanceBuffer.js';
import { InstancedMesh2 } from '../src/core/InstancedMesh2.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../src/install/Installation.js';

export type UploadBackend = 'webgl' | 'fallback' | 'webgpu';

export interface UploadOptions {
  backend: UploadBackend;
  instances: number;
  /** `partialUpdate` of the measured buffer. */
  partialUpdate: boolean;
  samples: number;
  frames: number;
  warmup: number;
}

export interface UploadCase {
  name: string;
  dirtyInstances: number;
  /** CPU time of the writes, marks, `prepare` and `renderer.render` per frame. */
  cpuMs: { median: number; min: number; max: number };
  /** Wall time per frame of back-to-back frames until the GPU finished them (CPU, GPU process and GPU). */
  frameMs: { median: number; min: number; max: number };
  /** Upload calls of the last measured frame (`writeBuffer` or `texSubImage2D`; 1 for a full upload). */
  calls: number;
}

export interface UploadReport {
  userAgent: string;
  backend: UploadBackend;
  gpu: string;
  errors: string[];
  cases: UploadCase[];
}

interface WebGPUDevice extends EventTarget {
  readonly adapterInfo?: { vendor: string; architecture: string; description: string };
  readonly queue: { onSubmittedWorkDone(): Promise<undefined>; writeBuffer(...args: unknown[]): void };
}

interface NodeBackend {
  readonly isWebGPUBackend?: boolean;
  readonly device?: WebGPUDevice;
  readonly gl?: WebGL2RenderingContext;
  get(object: object): { textureGPU?: WebGLTexture };
}

const CHUNK = 32;

/** Values per instance of the matrix buffer of the measured source, so before/after runs compare its matrix layouts. */
function matrixItemSize(): number {
  const geometry = new BufferGeometry();
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material);
  const itemSize = mesh._matrixBuffer.itemSize;
  mesh._adapter.dispose();
  mesh._matrixBuffer.adapter.dispose();
  mesh._indexBuffer.adapter.dispose();
  geometry.dispose();
  material.dispose();
  return itemSize;
}

function summary(values: number[]): { median: number; min: number; max: number } {
  const sorted = values.slice().sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted[sorted.length - 1] };
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function glName(gl: WebGL2RenderingContext): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return info === null ? 'unknown' : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
}

/**
 * Dirty-instance patterns: contiguous IDs, clusters of four 32-ID blocks, one ID per spread 32-ID block, seeded random IDs, the first
 * 30%, 45% and 60% of the IDs (the last two more than a matrix buffer lists) and every ID.
 */
function createPatterns(instances: number): { name: string; ids: Uint32Array }[] {
  const chunks = Math.ceil(instances / CHUNK);
  const patterns: { name: string; ids: Uint32Array }[] = [];
  for (const k of [16, 64, 256, 1024]) {
    if (k * 4 > chunks) continue;
    const contiguous = new Uint32Array(k * CHUNK);
    for (let i = 0; i < contiguous.length; i++) contiguous[i] = i;
    patterns.push({ name: `contiguous ${String(k * CHUNK)} IDs`, ids: contiguous });
    const clustered = new Uint32Array(k * CHUNK);
    const clusterStep = Math.floor(chunks / (k / 4)) * CHUNK;
    for (let i = 0; i < clustered.length; i++) clustered[i] = Math.floor(i / (4 * CHUNK)) * clusterStep + (i % (4 * CHUNK));
    patterns.push({ name: `clustered ${String(k * CHUNK)} IDs (${String(k / 4)} clusters)`, ids: clustered });
    const sparse = new Uint32Array(k);
    const sparseStep = Math.floor(chunks / k) * CHUNK;
    for (let i = 0; i < k; i++) sparse[i] = i * sparseStep;
    patterns.push({ name: `sparse ${String(k)} IDs`, ids: sparse });
  }
  for (const count of [100, 1000, 10000]) {
    if (count * 4 > instances) continue;
    const random = createRandom(count);
    const ids = new Uint32Array(count);
    for (let i = 0; i < count; i++) ids[i] = Math.floor(random() * instances);
    patterns.push({ name: `random ${String(count)} IDs`, ids });
  }
  for (const percent of [30, 45, 60]) {
    const first = new Uint32Array(Math.floor(instances * percent / 100));
    for (let i = 0; i < first.length; i++) first[i] = i;
    patterns.push({ name: `first ${String(percent)}% IDs`, ids: first });
  }
  const all = new Uint32Array(instances);
  for (let i = 0; i < instances; i++) all[i] = i;
  patterns.push({ name: 'all IDs', ids: all });
  return patterns;
}

/** Reads a whole RGBA float texture through a framebuffer attachment. */
/** Sources before the Float32-only `InstanceBuffer` took the array type first, so baselines of that age still compare. */
type LegacyInstanceBuffer = new (arrayType: Float32ArrayConstructor, itemSize: number, capacity: number) => InstanceBuffer;

function createInstanceBuffer(itemSize: number, capacity: number): InstanceBuffer {
  if (InstanceBuffer.length === 2) return new InstanceBuffer(itemSize, capacity);
  return new (InstanceBuffer as unknown as LegacyInstanceBuffer)(Float32Array, itemSize, capacity);
}

function readTexture(gl: WebGL2RenderingContext, resource: WebGLTexture, width: number, height: number): Float32Array {
  const framebuffer = gl.createFramebuffer();
  const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resource, 0);
  const pixels = new Float32Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
  gl.deleteFramebuffer(framebuffer);
  return pixels;
}

async function runUploads(options: UploadOptions): Promise<UploadReport> {
  const errors: string[] = [];
  const classic = options.backend === 'webgl';
  const renderer = classic ? new WebGLRenderer() : new WebGPURenderer({ forceWebGL: options.backend === 'fallback' });
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const cases: UploadCase[] = [];
  let gpu = 'unknown';
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const nodeBackend = classic ? null : (renderer as WebGPURenderer).backend as unknown as NodeBackend;
    const device = nodeBackend?.device;
    const gl = classic ? (renderer as WebGLRenderer).getContext() as WebGL2RenderingContext : nodeBackend?.gl;
    if (options.backend === 'webgpu') {
      if (nodeBackend?.isWebGPUBackend !== true || device === undefined) throw new Error('Actual WebGPU required');
      const info = device.adapterInfo;
      if (info !== undefined) gpu = `${info.vendor} ${info.architecture} ${info.description}`.trim();
      device.addEventListener('uncapturederror', (event) => {
        errors.push(String((event as Event & { error?: { message?: string } }).error?.message));
      });
    } else {
      if (gl === undefined || (!classic && nodeBackend?.isWebGPUBackend === true)) throw new Error('WebGL backend required');
      gl.getExtension('EXT_color_buffer_float');
      gpu = glName(gl);
    }
    renderer.setSize(64, 64);
    document.body.appendChild(renderer.domElement);

    const itemSize = matrixItemSize();
    const buffer = createInstanceBuffer(itemSize, options.instances);
    const array = buffer.array;
    for (let i = 0; i < array.length; i++) array[i] = i;
    buffer.partialUpdate = options.partialUpdate;
    const adapter = buffer.adapter as unknown as { attribute?: StorageBufferAttribute; texture?: DataTexture };
    let material: MeshBasicNodeMaterial | MeshBasicMaterial | ShaderMaterial;
    if (adapter.attribute !== undefined) {
      const element = storage(adapter.attribute, 'float', array.length).toReadOnly();
      material = new MeshBasicNodeMaterial({ colorNode: vec3(element.element(uint(0)), element.element(uint(1)), element.element(uint(2))) });
    } else if (classic) {
      material = new ShaderMaterial({
        glslVersion: GLSL3,
        uniforms: { data: { value: adapter.texture } },
        vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
        fragmentShader: 'uniform highp sampler2D data; out vec4 result; void main() { result = vec4(texelFetch(data, ivec2(0), 0).rgb, 1.0); }'
      });
    } else {
      material = new MeshBasicNodeMaterial({ colorNode: buffer.adapter.createItemReader(int(0)).row(0) });
    }
    const scene = new Scene();
    scene.add(new Mesh(geometry, material));
    buffer.markAllDirty();
    buffer.prepare();
    renderer.render(scene, camera);

    const finish = async (): Promise<void> => {
      if (device !== undefined) {
        await device.queue.onSubmittedWorkDone();
        return;
      }
      if (gl === undefined) return;
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    };
    const readBack = async (): Promise<Float32Array> => {
      if (adapter.attribute !== undefined) return new Float32Array(await (renderer as WebGPURenderer).getArrayBufferAsync(adapter.attribute));
      const texture = adapter.texture;
      if (texture === undefined || gl === undefined) throw new Error('Missing texture');
      const resource = classic
        ? ((renderer as WebGLRenderer).properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture
        : nodeBackend?.get(texture).textureGPU;
      if (resource === undefined) throw new Error('Texture not uploaded');
      return readTexture(gl, resource, texture.image.width, texture.image.height);
    };
    await finish();

    let value = 0;
    let calls = 0;
    const countCalls = (): void => {
      calls++;
    };
    const queue = device?.queue;
    const original = queue === undefined ? gl?.texSubImage2D : queue.writeBuffer;
    const frame = (ids: Uint32Array): void => {
      value++;
      for (let i = 0, l = ids.length; i < l; i++) {
        const offset = ids[i] * itemSize;
        for (let j = 0; j < itemSize; j++) array[offset + j] = value + j;
        buffer.markDirty(ids[i]);
      }
      buffer.prepare();
      renderer.render(scene, camera);
    };
    const countedFrame = (ids: Uint32Array): void => {
      calls = 0;
      const target = (queue ?? gl) as unknown as Record<string, unknown>;
      const name = queue === undefined ? 'texSubImage2D' : 'writeBuffer';
      target[name] = function (this: unknown, ...args: unknown[]) {
        countCalls();
        return (original as (...input: unknown[]) => unknown).apply(this, args);
      };
      try {
        frame(ids);
      } finally {
        target[name] = original;
      }
    };

    const patterns = createPatterns(options.instances);
    try {
      for (const pattern of patterns) {
        for (let i = 0; i < options.warmup; i++) frame(pattern.ids);
        await finish();
        const cpu: number[] = [];
        const wall: number[] = [];
        for (let s = 0; s < options.samples; s++) {
          let busy = 0;
          const start = performance.now();
          for (let f = 0; f < options.frames; f++) {
            const t = performance.now();
            frame(pattern.ids);
            busy += performance.now() - t;
          }
          await finish();
          wall.push((performance.now() - start) / options.frames);
          cpu.push(busy / options.frames);
        }
        countedFrame(pattern.ids);
        await finish();
        const gpuArray = await readBack();
        for (let i = 0; i < array.length; i++) {
          if (gpuArray[i] !== array[i]) throw new Error(`${pattern.name}: GPU element ${String(i)} is ${String(gpuArray[i])}, expected ${String(array[i])}`);
        }
        let dirty = 0;
        const seen = new Uint8Array(options.instances);
        for (let i = 0; i < pattern.ids.length; i++) {
          if (seen[pattern.ids[i]] === 1) continue;
          seen[pattern.ids[i]] = 1;
          dirty++;
        }
        cases.push({ name: pattern.name, dirtyInstances: dirty, cpuMs: summary(cpu), frameMs: summary(wall), calls });
      }
      if (gl !== undefined && gl.getError() !== gl.NO_ERROR) errors.push('WebGL error');
    } finally {
      material.dispose();
      buffer.adapter.dispose();
    }
  } finally {
    uninstallInstancedRenderer();
    geometry.dispose();
    if (renderer instanceof WebGPURenderer) await renderer.dispose();
    else renderer.dispose();
  }
  return { userAgent: navigator.userAgent, backend: options.backend, gpu, errors, cases };
}

Reflect.set(window, 'runUploads', runUploads);
