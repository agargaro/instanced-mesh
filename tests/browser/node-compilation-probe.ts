import { Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { MeshBasicNodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { positionLocal, vec3 } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

function shaderError(): never {
  throw new Error('Instance shader compilation failed');
}

export async function nodeCompilationProbe(backend: 'webgpu' | 'fallback', resize: 'none' | 'growth' | 'data' | 'empty' | 'updates' = 'none', variant: 'default' | 'positionNode' | 'noNormals' = 'default'): Promise<boolean> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.25, 0.25);
  if (variant === 'noNormals') geometry.deleteAttribute('normal');
  const material = variant === 'positionNode' ? new MeshBasicNodeMaterial({ color: 0xff0000 }) : new MeshBasicMaterial({ color: 0xff0000 });
  if (variant === 'positionNode') (material as MeshBasicNodeMaterial).positionNode = positionLocal.add(vec3(0, 0.1, 0));
  const target = new WebGLRenderTarget(64, 32);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  let mesh: InstancedMesh2 | undefined;
  let builds = 0;
  renderer.debug.onNodeBuilderCreated = (builder) => {
    if (builder.object === mesh) builds++;
  };
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual WebGL fallback required');
    renderer.setSize(64, 32);
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);
    mesh = new InstancedMesh2(geometry, material, { capacity: resize === 'empty' ? 0 : 96 });
    Object.assign(mesh, { count: 3, frustumCulled: false });
    mesh.performFrustumCulling = function () {
      this.count = 3;
    };
    const scene = new Scene();
    scene.add(mesh);
    if (resize === 'empty') {
      await renderer.compileAsync(scene, camera);
      mesh._matrixBuffer.increaseCapacity(96);
      mesh._indexBuffer.increaseCapacity(96);
    }
    const ids = [91, 7, 35];
    const positions = [-0.6, 0, 0.6];
    const matrix = new Matrix4();
    for (let slot = 0; slot < ids.length; slot++) {
      mesh.setMatrixAt(ids[slot], matrix.makeTranslation(positions[slot], 0, 0));
      mesh._indexBuffer.array[slot] = ids[slot];
    }
    mesh._indexBuffer.version++;
    // Selection/count are explicit fixtures until draw integration is implemented.
    if (resize !== 'empty') await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    const initialBuilds = builds;
    renderer.render(scene, camera);
    if (builds !== initialBuilds) throw new Error('Unchanged draw rebuilt the instance graph');
    if (resize === 'updates') {
      positions.splice(0, 3, -0.5, 0.1, 0.5);
      for (let slot = 0; slot < ids.length; slot++) mesh.setMatrixAt(ids[slot], matrix.makeTranslation(positions[slot], 0, 0));
      renderer.render(scene, camera);
      if (builds !== initialBuilds) throw new Error('A data-only update rebuilt the instance graph');
    }
    if (resize === 'growth' || resize === 'data') {
      mesh._matrixBuffer.increaseCapacity(1024);
      if (resize === 'growth') mesh._indexBuffer.increaseCapacity(1024);
      ids.splice(0, 3, 900, 128, 51);
      for (let slot = 0; slot < ids.length; slot++) {
        mesh.setMatrixAt(ids[slot], matrix.makeTranslation(positions[slot], 0, 0));
        mesh._indexBuffer.array[slot] = ids[slot];
      }
      mesh._indexBuffer.version++;
      renderer.render(scene, camera);
      const rebuilds = resize === 'growth' && backend === 'fallback' ? 1 : 0;
      if (builds !== initialBuilds + rebuilds) throw new Error(`Resource replacement rebuilt the instance graph ${String(builds - initialBuilds)} times, expected ${String(rebuilds)}`);
    }
    const actual = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32));
    const reference = new Scene();
    for (const x of positions) {
      const ordinary = new Mesh(geometry, material);
      ordinary.position.x = x;
      reference.add(ordinary);
    }
    await renderer.compileAsync(reference, camera);
    renderer.render(reference, camera);
    const expected = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32));
    console.info(`Instance node compilation probe: ${backend}`);
    return expected.some((value, index) => index % 4 === 0 && value > 240)
      && actual.length === expected.length && actual.every((value, index) => value === expected[index]);
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
