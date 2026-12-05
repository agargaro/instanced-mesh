import { afterEach, expect, it, vi } from 'vitest';
import { GLSL3, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer, WebGLRenderTarget } from 'three';
import type { DataTexture } from 'three';
import { MeshBasicNodeMaterial, WebGLBackend, WebGPURenderer } from 'three/webgpu';
import { float, ivec2, textureLoad, uniform, vec3 } from 'three/tsl';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';

type Mode = 'classic' | 'fallback';

/** Texture side: a 256 x 256 texture exceeds the fixed cost of a scatter (131072 elements), so sparse changes are scattered. */
const width = 256;
const special = [Infinity, -Infinity, NaN, -0, 1e-40, -1e-40, 3.4028234663852886e38, 1.1754943508222875e-38, 0.1, -123.5, 2 ** 24 + 2, 1];
const dirtyIds = [0, 1, width - 1, width, 1000, width * width - 1];

const renderers: (WebGLRenderer | WebGPURenderer)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
  for (const renderer of renderers) {
    renderer.setRenderTarget(null);
    await renderer.dispose();
    if (renderer instanceof WebGLRenderer) renderer.forceContextLoss();
  }
  renderers.length = 0;
});

async function install(mode: Mode): Promise<{ renderer: WebGLRenderer | WebGPURenderer; gl: WebGL2RenderingContext }> {
  const renderer = mode === 'classic' ? new WebGLRenderer() : new WebGPURenderer({ forceWebGL: true });
  renderers.push(renderer);
  renderer.debug.onShaderError = () => {
    throw new Error('Shader compilation failed');
  };
  if (renderer instanceof WebGPURenderer) await renderer.init();
  prepareInstancedRenderer(renderer);
  if (renderer instanceof WebGPURenderer) expect(renderer.backend).toBeInstanceOf(WebGLBackend);
  const gl = renderer instanceof WebGLRenderer
    ? renderer.getContext() as WebGL2RenderingContext
    : (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  return { renderer, gl };
}

function gpuTexture(renderer: WebGLRenderer | WebGPURenderer, texture: DataTexture): WebGLTexture {
  const resource = renderer instanceof WebGLRenderer
    ? (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture
    : (renderer.backend as unknown as { get(object: object): { textureGPU?: WebGLTexture } }).get(texture).textureGPU;
  if (resource === undefined) throw new Error('The data texture has no GPU resource.');
  return resource;
}

/** Reads the GPU texture back as raw float bits through a temporary framebuffer, restoring the read binding. */
function readBits(gl: WebGL2RenderingContext, resource: WebGLTexture, columns = width, rows = width): Uint32Array {
  const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resource, 0);
  const pixels = new Float32Array(columns * rows * 4);
  gl.readPixels(0, 0, columns, rows, gl.RGBA, gl.FLOAT, pixels);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
  gl.deleteFramebuffer(framebuffer);
  return new Uint32Array(pixels.buffer);
}

/** A linked program that the scatter must leave bound. */
function linkProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  const sources: [number, string][] = [
    [gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }'],
    [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\nout vec4 color;\nvoid main() { color = vec4(1.0); }']
  ];
  for (const [type, source] of sources) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  expect(gl.getProgramParameter(program, gl.LINK_STATUS)).toBe(true);
  return program;
}

/** Uploads the texture once through a draw, as an application does, and returns the buffer and its texture. */
async function createData(renderer: WebGLRenderer | WebGPURenderer, itemSize: number, capacity = width * width * 4 / itemSize) {
  const buffer = new InstanceBuffer(itemSize, capacity);
  buffer.prepare();
  const adapter = buffer.adapter as TextureInstanceData;
  const texture = adapter.texture;
  const texel = uniform(0, 'int');
  const material = renderer instanceof WebGLRenderer
    ? new ShaderMaterial({
        glslVersion: GLSL3,
        uniforms: { data: { value: texture }, texel: { value: 0 } },
        vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
        fragmentShader: `uniform highp sampler2D data; uniform int texel; out vec4 result; void main() { result = vec4(vec3(texelFetch(data, ivec2(texel % ${String(width)}, texel / ${String(width)}), 0).r), 1.0); }`
      })
    : new MeshBasicNodeMaterial({ colorNode: vec3(float(textureLoad(texture, ivec2(texel.mod(width), texel.div(width))).r)) });
  const geometry = new PlaneGeometry(2, 2);
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const target = new WebGLRenderTarget(1, 1);
  renderer.setRenderTarget(target);
  if (renderer instanceof WebGPURenderer) await renderer.compileAsync(scene, camera);
  renderer.render(scene, camera);
  async function read(selected: number): Promise<number[]> {
    texel.value = selected;
    if (material instanceof ShaderMaterial) material.uniforms['texel'].value = selected;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    if (renderer instanceof WebGLRenderer) {
      const pixel = new Uint8Array(4);
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
      return Array.from(pixel);
    }
    return Array.from(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1));
  }
  function dispose(): void {
    material.dispose();
    geometry.dispose();
    target.dispose();
    adapter.dispose();
  }
  return { buffer, adapter, texture, read, dispose };
}

function writeSpecial(buffer: InstanceBuffer, ids: number[], seed: number): void {
  const itemSize = buffer.itemSize;
  for (const id of ids) {
    for (let j = 0; j < itemSize; j++) buffer.array[id * itemSize + j] = special[(id + j + seed) % special.length];
    buffer.markDirty(id);
  }
}

it.each([
  ['classic', 4], ['fallback', 4], ['classic', 16], ['fallback', 16]
] as const)('scatters logged instances bit-exactly on %s with item size %i', async (mode, itemSize) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, itemSize);
  try {
    expect([data.texture.image.width, data.texture.image.height]).toEqual([width, width]);
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    const draws = vi.spyOn(gl, 'drawArraysInstanced');
    const ids = dirtyIds.map((id) => Math.min(id, data.buffer.array.length / itemSize - 1));
    writeSpecial(data.buffer, ids, 0);
    const version = data.texture.version;
    data.buffer.prepare();
    expect(transfers.mock.calls.every((call) => call[6] === gl.RGBA_INTEGER && call[7] === gl.UNSIGNED_INT)).toBe(true);
    expect(draws).toHaveBeenCalledExactlyOnceWith(gl.POINTS, 0, itemSize / 4, ids.length);
    expect(data.texture.version).toBe(version);
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    writeSpecial(data.buffer, ids.slice(0, 2), 5);
    data.buffer.prepare();
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    expect(await data.read(ids[ids.length - 1])).toEqual(await data.read(ids[ids.length - 1]));
    expect(gl.getError()).toBe(gl.NO_ERROR);
    console.info(`Texture scatter backend: ${mode}, item size ${String(itemSize)}`);
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('scatters items of three texels into a texture that is not square on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 12, 20000);
  try {
    const { width: columns, height: rows } = data.texture.image;
    expect([columns, rows, data.adapter.itemShift]).toEqual([192, 313, 6]);
    const draws = vi.spyOn(gl, 'drawArraysInstanced');
    const ids = [0, 63, 64, 127, 128, 12345, 19967, 19968, 19999];
    writeSpecial(data.buffer, ids, 2);
    data.buffer.prepare();
    expect(draws).toHaveBeenCalledExactlyOnceWith(gl.POINTS, 0, 3, ids.length);
    expect(readBits(gl, gpuTexture(renderer, data.texture), columns, rows)).toEqual(new Uint32Array(data.buffer.array.buffer));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('uploads contiguous changes as at most three rectangles of the span on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    const draws = vi.spyOn(gl, 'drawArraysInstanced');
    const rectangles: number[][] = [];
    for (const [first, last] of [[width - 4, 3 * width + 8], [5, 9], [width, 2 * width - 1], [0, 4 * width - 1], [width - 4, width + 6]]) {
      transfers.mockClear();
      writeSpecial(data.buffer, Array.from({ length: last - first + 1 }, (_, i) => first + i), first);
      data.buffer.prepare();
      rectangles.push(...transfers.mock.calls.map((call) => [call[2], call[3], call[4], call[5], call[9]]));
      expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    }
    expect(rectangles).toEqual([
      [width - 4, 0, 4, 1, (width - 4) * 4], [0, 1, width, 2, width * 4], [0, 3, 9, 1, 3 * width * 4],
      [5, 0, 5, 1, 20],
      [0, 1, width, 1, width * 4],
      [0, 0, width, 4, 0],
      [width - 4, 0, 4, 1, (width - 4) * 4], [0, 1, 7, 1, width * 4]
    ]);
    expect(draws).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('uploads the whole texture without partial updates and the changed range above the list limit on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    const draws = vi.spyOn(gl, 'drawArraysInstanced');
    data.buffer.partialUpdate = false;
    writeSpecial(data.buffer, [3], 0);
    data.buffer.prepare();
    data.buffer.partialUpdate = true;
    const changed = Math.ceil((width * width * 4 - 131072) / 16) + 1;
    writeSpecial(data.buffer, Array.from({ length: changed }, (_, i) => i), 1);
    data.buffer.prepare();
    const rows = Math.floor(changed / width);
    expect(transfers.mock.calls.map((call) => [call[4], call[5], call[6], call[7]])).toEqual([
      [width, width, gl.RGBA, gl.FLOAT],
      [width, rows, gl.RGBA, gl.FLOAT],
      [changed - rows * width, 1, gl.RGBA, gl.FLOAT]
    ]);
    expect(draws).not.toHaveBeenCalled();
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('restores the GL state around a scatter on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    const framebuffer = gl.createFramebuffer();
    const program = linkProgram(gl);
    const vao = gl.createVertexArray();
    const caps = [gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.SCISSOR_TEST, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE, gl.DITHER];
    const readFramebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
    gl.viewport(3, 4, 5, 6);
    gl.useProgram(null);
    gl.bindVertexArray(vao);
    gl.colorMask(true, false, true, false);
    for (const cap of caps) gl.enable(cap);
    const state = () => ({
      framebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as unknown,
      readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as unknown,
      program: gl.getParameter(gl.CURRENT_PROGRAM) as unknown,
      vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING) as unknown,
      viewport: Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array),
      mask: gl.getParameter(gl.COLOR_WRITEMASK) as boolean[],
      caps: caps.map((cap) => gl.isEnabled(cap)),
      discard: gl.isEnabled(gl.RASTERIZER_DISCARD),
      unit: gl.getParameter(gl.ACTIVE_TEXTURE) as number,
      texture: gl.getParameter(gl.TEXTURE_BINDING_2D) as unknown
    });
    writeSpecial(data.buffer, [1, 60000], 0);
    data.buffer.prepare();
    const before = state();
    expect(before.texture).toBe(gpuTexture(renderer, data.texture));
    expect(before.unit).toBe(gl.TEXTURE0 + (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number) - 1);
    const queries = vi.spyOn(gl, 'getParameter');
    writeSpecial(data.buffer, [5, 61000], 1);
    data.buffer.prepare();
    expect(queries.mock.calls.filter((call) => call[0] === gl.COLOR_WRITEMASK)).toEqual([]);
    queries.mockRestore();
    expect(state()).toEqual(before);
    gl.useProgram(program);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.RASTERIZER_DISCARD);
    const changed = state();
    const programChecks = vi.spyOn(gl, 'isProgram');
    writeSpecial(data.buffer, [7, 62000], 2);
    data.buffer.prepare();
    expect(programChecks, 'isProgram waits for the GPU process').not.toHaveBeenCalled();
    programChecks.mockRestore();
    expect(state()).toEqual(changed);
    const deleted = linkProgram(gl);
    gl.useProgram(deleted);
    gl.deleteProgram(deleted);
    expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(deleted);
    writeSpecial(data.buffer, [8, 63000], 3);
    data.buffer.prepare();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(state()).toEqual({ ...changed, program: null });
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    gl.colorMask(true, true, true, true);
    for (const cap of caps) gl.disable(cap);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteFramebuffer(readFramebuffer);
    gl.deleteProgram(program);
    gl.deleteVertexArray(vao);
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('stages exactly one full row of 1024 record texels on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    const ids = Array.from({ length: 512 }, (_, i) => i * 128);
    writeSpecial(data.buffer, ids, 4);
    expect(data.buffer.changes.listsAll()).toBe(true);
    data.buffer.prepare();
    expect(transfers.mock.calls.map((call) => [call[2], call[3], call[4], call[5]])).toEqual([[0, 0, 1024, 1]]);
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    expect(gl.getError()).toBe(gl.NO_ERROR);
    const deleteFramebuffer = vi.spyOn(gl, 'deleteFramebuffer');
    uninstallInstancedRenderer();
    expect(deleteFramebuffer).toHaveBeenCalledOnce();
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('uploads the changed range when the records exceed MAX_TEXTURE_SIZE staging rows on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    // A one-row limit, reported only now: the data texture was allocated with the real limit.
    const getParameter = gl.getParameter.bind(gl);
    vi.spyOn(gl, 'getParameter').mockImplementation((name: number) => name === gl.MAX_TEXTURE_SIZE ? 1 : getParameter(name) as never);
    const storage = vi.spyOn(gl, 'texStorage2D');
    const draws = vi.spyOn(gl, 'drawArraysInstanced');
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    // 512 records of 2 texels fill the single row of 1024 texels.
    writeSpecial(data.buffer, Array.from({ length: 512 }, (_, i) => i * 127), 6);
    data.buffer.prepare();
    expect(draws).toHaveBeenCalledOnce();
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    draws.mockClear();
    transfers.mockClear();
    // 513 records do not fit: the changed range is uploaded instead of a staging texture of two rows.
    const ids = Array.from({ length: 513 }, (_, i) => i * 127);
    writeSpecial(data.buffer, ids, 7);
    expect(data.buffer.changes.isScatterCheaper()).toBe(true);
    data.buffer.prepare();
    expect(draws).not.toHaveBeenCalled();
    expect(storage.mock.calls.every((call) => call[4] <= 1)).toBe(true);
    expect(transfers.mock.calls.every((call) => call[6] === gl.RGBA && call[7] === gl.FLOAT)).toBe(true);
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { data.dispose(); }
});

it.each([
  ['createShader', null, 'could not be created'], ['getShaderParameter', false, 'scatter shader:'], ['getProgramParameter', false, 'scatter program:']
] as const)('fails explicitly when %s reports %s on classic', async (method, value, message) => {
  const { renderer, gl } = await install('classic');
  const data = await createData(renderer, 4);
  try {
    vi.spyOn(gl, method).mockReturnValue(value);
    writeSpecial(data.buffer, [1, 60000], 0);
    expect(() => {
      data.buffer.prepare();
    }).toThrow(message);
  } finally {
    vi.restoreAllMocks();
    data.dispose();
  }
});

it('rejects a texture upload without CPU data', async () => {
  const { renderer } = await install('classic');
  const data = await createData(renderer, 4);
  const image = data.texture.image as { data: Float32Array | null };
  const array = image.data;
  try {
    image.data = null;
    writeSpecial(data.buffer, [1], 0);
    expect(() => {
      data.buffer.prepare();
    }).toThrow('requires CPU data');
  } finally {
    image.data = array;
    data.dispose();
  }
});

it.each(['classic', 'fallback'] as const)('warns once and uploads the changed range without EXT_color_buffer_float on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  try {
    const getExtension = gl.getExtension.bind(gl);
    vi.spyOn(gl, 'getExtension').mockImplementation((name: string) => name === 'EXT_color_buffer_float' ? null : getExtension(name) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const transfers = vi.spyOn(gl, 'texSubImage2D');
    for (let frame = 0; frame < 2; frame++) {
      writeSpecial(data.buffer, [frame, frame + 60000], frame);
      data.buffer.prepare();
    }
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('EXT_color_buffer_float');
    expect(transfers.mock.calls.map((call) => [call[2], call[3], call[4], call[5]])).toEqual([
      [0, 0, width, 234], [0, 234, 97, 1],
      [1, 0, width - 1, 1], [0, 1, width, 233], [0, 234, 98, 1]
    ]);
    expect(readBits(gl, gpuTexture(renderer, data.texture))).toEqual(new Uint32Array(data.buffer.array.buffer));
  } finally { data.dispose(); }
});

it.each(['classic', 'fallback'] as const)('releases scatter resources on resize and uninstall and scatters again after reinstall on %s', async (mode) => {
  const { renderer, gl } = await install(mode);
  const data = await createData(renderer, 4);
  const deleteFramebuffer = vi.spyOn(gl, 'deleteFramebuffer');
  const deleteProgram = vi.spyOn(gl, 'deleteProgram');
  const deleteTexture = vi.spyOn(gl, 'deleteTexture');
  try {
    writeSpecial(data.buffer, [1, 60000], 0);
    data.buffer.prepare();
    data.adapter.dispose();
    expect(deleteFramebuffer).toHaveBeenCalledOnce();
    expect(Object.hasOwn(gl, 'colorMask')).toBe(true);
    uninstallInstancedRenderer();
    expect(gl.colorMask).toBe(WebGL2RenderingContext.prototype.colorMask);
    expect(deleteProgram).toHaveBeenCalledOnce();
    expect(deleteTexture).toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { data.dispose(); }
  if (renderer instanceof WebGPURenderer) await renderer.init();
  prepareInstancedRenderer(renderer);
  const again = await createData(renderer, 16);
  try {
    writeSpecial(again.buffer, [2, 9000], 3);
    again.buffer.prepare();
    expect(readBits(gl, gpuTexture(renderer, again.texture))).toEqual(new Uint32Array(again.buffer.array.buffer));
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally { again.dispose(); }
});
