import { Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';

function shaderError(): never {
  throw new Error('Draw shader compilation failed');
}

export async function instanceDrawProbe(): Promise<void> {
  const renderer = new WebGPURenderer({ antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.25, 0.25);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(64, 32);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  let mesh: InstancedMesh2 | undefined;
  const referenceMaterials: MeshBasicMaterial[] = [];
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (!(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    renderer.setSize(64, 32);
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);
    mesh = new InstancedMesh2(geometry, material, { capacity: 1 });
    mesh.matricesBuffer.partialUpdate = true;
    mesh.frustumCulled = false;
    const scene = new Scene();
    scene.add(mesh);
    const matrix = new Matrix4();
    async function verify(expected: Array<[number, number]>, label: string): Promise<void> {
      renderer.render(scene, camera);
      if (mesh!.count !== expected.length) throw new Error(`${label}: incorrect draw count ${mesh!.count}`);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32) as Uint8Array;
      const reference = new Scene();
      for (const [x, color] of expected) {
        const ordinaryMaterial = new MeshBasicMaterial({ color });
        referenceMaterials.push(ordinaryMaterial);
        const ordinary = new Mesh(geometry, ordinaryMaterial);
        ordinary.position.x = x;
        reference.add(ordinary);
      }
      renderer.render(reference, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32) as Uint8Array;
      if (actual.length !== pixels.length || !actual.every((value, index) => value === pixels[index])) throw new Error(`${label}: pixel mismatch`);
    }
    await renderer.compileAsync(scene, camera);
    await verify([], 'empty');
    mesh.addInstances(1, (instance) => {
      instance.position.x = -0.6;
    });
    mesh.setColorAt(0, 0xff0000);
    await verify([[-0.6, 0xff0000]], 'first addition');
    mesh.addInstances(2, (instance, id) => {
      instance.position.x = (id - 1) * 0.6;
    });
    mesh.setColorAt(1, 0x00ff00);
    mesh.setColorAt(2, 0x0000ff);
    await verify([[-0.6, 0xff0000], [0, 0x00ff00], [0.6, 0x0000ff]], 'growth');
    const matrixAdapter = mesh._matrixBuffer.adapter as StorageInstanceData;
    const indexAttributes = (mesh._indexBuffer.adapter as StorageDrawIndices).attributes;
    const attributeVersion = matrixAdapter.attribute.version;
    const indexVersion = mesh._indexBuffer.version;
    const indexAttributeVersion = indexAttributes[0].version;
    await verify([[-0.6, 0xff0000], [0, 0x00ff00], [0.6, 0x0000ff]], 'unchanged');
    if (matrixAdapter.attribute.version !== attributeVersion) throw new Error('Unchanged draw uploaded matrix data');
    if (mesh._indexBuffer.version !== indexVersion) throw new Error('Unchanged draw selected again');
    if (indexAttributes[0].version !== indexAttributeVersion) throw new Error('Unchanged draw uploaded draw indices');
    mesh.setVisibilityAt(1, false);
    await verify([[-0.6, 0xff0000], [0.6, 0x0000ff]], 'hidden');
    mesh.removeInstances(0);
    await verify([[0.6, 0x0000ff]], 'sparse');
    mesh.addInstances(1, (instance) => {
      instance.position.x = -0.6;
    });
    mesh.setColorAt(0, 0xffff00);
    await verify([[-0.6, 0xffff00], [0.6, 0x0000ff]], 'reused ID');
    mesh.setMatrixAt(2, matrix.makeTranslation(0.4, 0, 0));
    mesh.setColorAt(2, 0x00ffff);
    const native = renderer.backend as unknown as {
      device: { queue: { writeBuffer(...args: unknown[]): void } };
      get(attribute: unknown): { buffer: unknown };
    };
    const gpuMatrix = native.get(matrixAdapter.attribute).buffer;
    const queue = native.device.queue;
    const originalWrite = queue.writeBuffer;
    const transfers: number[] = [];
    const records: number[] = [];
    const matrices = mesh._matrixBuffer;
    queue.writeBuffer = function (...args: unknown[]): void {
      if (args[0] === gpuMatrix) transfers.push(args[4] as number);
      if (args[2] === matrices.changes.records) records.push(args[4] as number);
      originalWrite.apply(this, args);
    };
    try {
      await verify([[-0.6, 0xffff00], [0.4, 0x00ffff]], 'partial matrix and color updates');
      if (records.length !== 0 || transfers.length !== 1 || transfers[0] !== 12) throw new Error(`Expected one matrix range, got ${records.join(',')} scattered records and ${transfers.join(',')} transfers`);
    } finally { queue.writeBuffer = originalWrite; }
    mesh.clearInstances();
    await verify([], 'clear');
    mesh.addInstances(1);
    await verify([[0, 0xffffff]], 'repopulate after zero');
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    mesh?._colorBuffer?.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    for (const referenceMaterial of referenceMaterials) referenceMaterial.dispose();
    await renderer.dispose();
  }
}
