import { FloatType, Matrix4, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { mrt, output, velocity } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

function shaderError(): never {
  throw new Error('Instance history shader compilation failed');
}

export async function instanceHistoryProbe(backend: 'webgpu' | 'fallback'): Promise<boolean> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.5, 0.5);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  let mesh: InstancedMesh2 | undefined;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual fallback required');
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));
    mesh = new InstancedMesh2(geometry, material, { capacity: 1 });
    mesh.addInstances(1);
    Object.assign(mesh, { count: 1, frustumCulled: false });
    const matrix = new Matrix4();
    mesh.setMatrixAt(0, matrix.makeTranslation(-0.4, 0, 0));
    mesh._indexBuffer.array[0] = 0;
    const scene = new Scene();
    scene.add(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    frame.frameId = 100;
    renderer.render(scene, camera);
    mesh.setMatrixAt(0, matrix.identity());
    frame.frameId = 101;
    renderer.render(scene, camera);
    const first = await renderer.readRenderTargetPixelsAsync(target, 16, 16, 1, 1, 1) as Float32Array;
    frame.frameId = 101;
    renderer.render(scene, camera.clone());
    const second = await renderer.readRenderTargetPixelsAsync(target, 16, 16, 1, 1, 1) as Float32Array;
    frame.frameId = 102;
    renderer.render(scene, camera);
    const next = await renderer.readRenderTargetPixelsAsync(target, 16, 16, 1, 1, 1) as Float32Array;
    console.info(`Instance history probe: ${backend}`, first[0], second[0], next[0]);
    return Math.abs(first[0] - 0.4) < 0.0001 && Math.abs(second[0] - first[0]) < 0.0001 && Math.abs(next[0]) < 0.0001;
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}

export interface PartialHistoryResult {
  backend: string;
  velocities: number[];
  /** Previous-matrix uploads per frame: `full` for the whole buffer, `range <elements>` for a direct range, or `scatter <records>` for scattered changes. */
  transfers: string[][];
}

/**
 * 300 drawn instances, one moving: previous matrices must scatter only the matrix captured in the last frame, or upload the
 * whole buffer once without `partialUpdate`.
 */
export async function partialHistoryProbe(backend: 'webgpu' | 'fallback', partialUpdate = true): Promise<PartialHistoryResult> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.5, 0.5);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  let mesh: InstancedMesh2 | undefined;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual fallback required');
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));
    const count = 300;
    const moving = 200;
    mesh = new InstancedMesh2(geometry, material, { capacity: count });
    mesh.matricesBuffer.partialUpdate = partialUpdate;
    mesh.addInstances(count);
    const matrix = new Matrix4();
    for (let id = 0; id < count; id++) mesh.setMatrixAt(id, matrix.makeTranslation(id === moving ? 0 : 5, 0, 0));
    for (let id = 0; id < count; id++) mesh._indexBuffer.array[id] = id;
    Object.assign(mesh, { count, frustumCulled: false, autoFrustumCulling: false });
    mesh._indexBuffer.version++;
    const scene = new Scene();
    scene.add(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    const previous = (mesh._adapter as unknown as { getPreviousMatrix(): PreviousMatrices }).getPreviousMatrix();
    const transfers: string[][] = [];
    const velocities: number[] = [];
    const record = recorder(renderer, backend, previous);
    for (let frameId = 100; frameId < 104; frameId++) {
      if (frameId === 101) mesh.setMatrixAt(moving, matrix.makeTranslation(0.1, 0, 0));
      frame.frameId = frameId;
      const writes = record();
      renderer.render(scene, camera);
      transfers.push(writes());
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 16, 16, 1, 1, 1) as Float32Array;
      velocities.push(pixels[0]);
    }
    console.info(`Partial instance history probe: ${backend}`, velocities, JSON.stringify(transfers));
    return { backend, velocities, transfers };
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}

/** Previous-matrix buffer parts the recorder compares uploads with. */
interface PreviousMatrices {
  readonly adapter: { readonly attribute?: unknown; readonly texture?: { image: { data: unknown } } };
  readonly array: Float32Array;
  readonly changes: { readonly records: Float32Array; readonly recordsUint: Uint32Array; readonly recordStride: number };
}

function recorder(renderer: WebGPURenderer, backend: 'webgpu' | 'fallback', previous: PreviousMatrices): () => () => string[] {
  if (backend === 'webgpu') {
    const native = renderer.backend as unknown as {
      device: { queue: { writeBuffer(buffer: unknown, offset: number, data: unknown, dataOffset?: number, size?: number): void } };
      get(attribute: unknown): { buffer?: unknown };
    };
    const queue = native.device.queue;
    return () => {
      const calls: string[] = [];
      const original = queue.writeBuffer;
      queue.writeBuffer = function (buffer, offset, data, dataOffset, size) {
        const whole = size === undefined || (dataOffset === 0 && size === previous.array.length);
        if (buffer === native.get(previous.adapter.attribute).buffer) calls.push(whole ? 'full' : `range ${String(size)}`);
        else if (data === previous.changes.records) calls.push(`scatter ${String((size ?? 0) / previous.changes.recordStride)}`);
        original.call(this, buffer, offset, data, dataOffset, size);
      };
      return () => {
        queue.writeBuffer = original;
        return calls;
      };
    };
  }
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const data = previous.adapter.texture?.image.data;
  return () => {
    const calls: string[] = [];
    const original = gl.texSubImage2D;
    const spy = function (this: WebGL2RenderingContext, ...args: unknown[]): unknown {
      if (args[8] === data) calls.push(args[9] === 0 && (args[4] as number) * (args[5] as number) * 4 === previous.array.length ? 'full' : `range ${String((args[4] as number) * (args[5] as number) * 4)}`);
      else if (args[8] === previous.changes.recordsUint) calls.push(`scatter ${String((args[4] as number) * (args[5] as number) * 4 / previous.changes.recordStride)}`);
      return Reflect.apply(original, this, args);
    };
    Reflect.set(gl, 'texSubImage2D', spy);
    return () => {
      gl.texSubImage2D = original;
      return calls;
    };
  };
}
