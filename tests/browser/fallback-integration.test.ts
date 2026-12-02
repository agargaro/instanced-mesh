import { afterEach, expect, it, vi } from 'vitest';
import { Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';

afterEach(() => {
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

async function fixture(automatic = false) {
  const failure = automatic ? vi.spyOn(WebGPUBackend.prototype, 'init').mockRejectedValueOnce(new Error('Forced WebGPU initialization failure')) : undefined;
  const renderer = new WebGPURenderer({ forceWebGL: !automatic, antialias: false });
  renderer.debug.onShaderError = () => {
    throw new Error('Fallback shader failed');
  };
  if (renderer instanceof WebGPURenderer) await renderer.init();
  prepareInstancedRenderer(renderer);
  failure?.mockRestore();
  expect(renderer.backend).toBeInstanceOf(WebGLBackend);
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const geometry = new PlaneGeometry(0.2, 0.2);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(64, 32);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  const mesh = new InstancedMesh2(geometry, material, { capacity: 96 });
  // Global bounds are outside this test; per-instance culling remains enabled.
  mesh.frustumCulled = false;
  mesh.addInstances(96);
  for (let id = 0; id < 96; id++) mesh.setVisibilityAt(id, id === 7 || id === 35 || id === 91);
  const matrix = new Matrix4();
  const positions = new Map([[7, -0.6], [35, 0], [91, 0.6]]);
  const colors = new Map<number, number>();
  for (const [id, x] of positions) mesh.setMatrixAt(id, matrix.makeTranslation(x, 0, 0));
  const scene = new Scene();
  scene.add(mesh);
  let builds = 0;
  renderer.debug.onNodeBuilderCreated = (builder) => {
    if (builder.object === mesh) builds++;
  };
  renderer.setSize(64, 32);
  renderer.setClearColor(0, 1);
  renderer.setRenderTarget(target);
  await renderer.compileAsync(scene, camera);

  async function verify(ids: number[], view = camera) {
    renderer.render(scene, view);
    expect(mesh.count).toBe(ids.length);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual(ids);
    const actual = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32));
    const reference = new Scene();
    const materials: MeshBasicMaterial[] = [];
    try {
      for (const id of ids) {
        const colorMaterial = new MeshBasicMaterial({ color: colors.get(id) ?? 0xffffff });
        materials.push(colorMaterial);
        const ordinary = new Mesh(geometry, colorMaterial);
        ordinary.position.x = positions.get(id)!;
        reference.add(ordinary);
      }
      renderer.render(reference, view);
      const expected = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32));
      expect(actual).toEqual(expected);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally { for (const entry of materials) entry.dispose(); }
  }

  async function dispose() {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh._colorBuffer?.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
  return { renderer, mesh, camera, scene, gl, positions, colors, verify, dispose, builds: () => builds };
}

it('uses per-instance culling across cameras and render targets on the fallback', async () => {
  const f = await fixture();
  const secondTarget = new WebGLRenderTarget(64, 32);
  try {
    await f.verify([7, 35, 91]);
    const right = new OrthographicCamera(-0.4, 0.4, 0.5, -0.5, 0.1, 10);
    right.position.set(0.6, 0, 2);
    f.renderer.setRenderTarget(secondTarget);
    await f.verify([91], right);
    right.position.x = -0.6;
    await f.verify([7], right);
    await f.verify([7, 35, 91]);
  } finally {
    secondTarget.dispose();
    await f.dispose();
  }
});

it('reorders fallback draw IDs without moving source matrices and activates colors after compilation', async () => {
  const f = await fixture();
  try {
    await f.verify([7, 35, 91]);
    const matrices = f.mesh._matrixBuffer.array.slice();
    const version = f.mesh._matrixBuffer.version;
    const initialBuilds = f.builds();
    f.mesh.autoFrustumCulling = false;
    f.mesh._indexBuffer.array.set([91, 7]);
    f.mesh.count = 2;
    f.mesh._indexBuffer.version++;
    await f.verify([91, 7]);
    expect(f.mesh._matrixBuffer.array).toEqual(matrices);
    expect(f.mesh._matrixBuffer.version).toBe(version);
    expect(f.builds()).toBe(initialBuilds);
    f.colors.set(7, 0xff0000);
    f.colors.set(91, 0x00ff00);
    for (const [id, color] of f.colors) f.mesh.setColorAt(id, color);
    await f.verify([91, 7]);
    expect(f.builds()).toBe(initialBuilds + 1);
    f.mesh.autoFrustumCulling = true;
    f.mesh.addInstances(928);
    for (let id = 96; id < 1024; id++) f.mesh.setVisibilityAt(id, id === 900);
    f.positions.set(900, 0.3);
    f.colors.set(900, 0x0000ff);
    f.mesh.setMatrixAt(900, new Matrix4().makeTranslation(0.3, 0, 0));
    f.mesh.setColorAt(900, 0x0000ff);
    await f.verify([7, 35, 91, 900]);
    expect(f.builds()).toBe(initialBuilds + 2);
  } finally { await f.dispose(); }
});

it('uploads nothing on unchanged fallback frames and the full selection whenever selection runs', async () => {
  const f = await fixture();
  try {
    await f.verify([7, 35, 91]);
    const textures = vi.spyOn(f.gl, 'texSubImage2D');
    const attributes = vi.spyOn(f.gl, 'bufferSubData');
    const indexUploads = () => attributes.mock.calls.filter((call) => call[2] === f.mesh._indexBuffer.array);
    await f.verify([7, 35, 91]);
    expect(textures).not.toHaveBeenCalled();
    expect(indexUploads()).toEqual([]);
    f.mesh.setVisibilityAt(7, true);
    await f.verify([7, 35, 91]);
    expect(textures).not.toHaveBeenCalled();
    expect(indexUploads().map((call) => call.slice(3))).toEqual([[0, 3]]);
  } finally {
    vi.restoreAllMocks();
    await f.dispose();
  }
});

it('selects texture and attribute adapters after automatic WebGPU initialization fallback', async () => {
  const f = await fixture(true);
  try {
    await f.verify([7, 35, 91]);
    const adapter = f.mesh._matrixBuffer.adapter as TextureInstanceData;
    expect(adapter.texture.image.data).toBe(f.mesh._matrixBuffer.array);
    f.positions.set(91, 0.4);
    f.mesh.setMatrixAt(91, new Matrix4().makeTranslation(0.4, 0, 0));
    await f.verify([7, 35, 91]);
  } finally { await f.dispose(); }
});
