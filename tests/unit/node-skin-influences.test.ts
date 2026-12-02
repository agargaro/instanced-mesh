import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, BufferAttribute, Camera, Float32BufferAttribute, Group, MeshBasicMaterial, Object3D, Scene, Uint16BufferAttribute } from 'three';
import type { BufferGeometry, Material } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { InstancedMesh2 } from '../../src/index.js';
import { fakeRenderObject, isLiveRenderObject } from '../helpers/renderObjects.js';
import type { FakeRenderObject } from '../helpers/renderObjects.js';

function nodeRenderer(backend: object): WebGPURenderer {
  const renderer = Object.create(WebGPURenderer.prototype) as WebGPURenderer;
  Object.assign(renderer, nodeRendererCache());
  renderer.backend = Object.assign(nodeBackend(backend), backend === WebGPUBackend.prototype ? { isWebGPUBackend: true } : { isWebGLBackend: true }) as WebGPUBackend;
  renderer.init = vi.fn().mockResolvedValue(renderer);
  renderer.dispose = vi.fn().mockResolvedValue(undefined);
  return renderer;
}

/** Box whose vertices use the first `slots` skin slots. */
function skinnedBox(slots: number): BufferGeometry {
  const geometry = new BoxGeometry();
  const count = geometry.getAttribute('position').count;
  const indices = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < slots; k++) {
      indices[v * 4 + k] = k;
      weights[v * 4 + k] = 1 / slots;
    }
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

describe.each([['WebGPU', WebGPUBackend.prototype], ['WebGL fallback', WebGLBackend.prototype]])('skin influence check before node draws (%s)', (_name, backend) => {
  const meshes: InstancedMesh2[] = [];
  const resources: Array<BufferGeometry | Material> = [];

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(async () => {
    for (const mesh of meshes) {
      mesh._adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
    }
    for (const resource of resources) resource.dispose();
    meshes.length = 0;
    resources.length = 0;
    const { uninstallInstancedRenderer } = await import('../../src/index.js');
    uninstallInstancedRenderer();
  });

  /** The render object the next draw would use: recorded as three.js builds it, replaced after each disposal. */
  const drawn = new Map<InstancedMesh2, { renderObject: FakeRenderObject; disposed: () => void }>();
  let recordRenderObject: (renderObject: FakeRenderObject) => void = () => undefined;

  function build(mesh: InstancedMesh2, disposed: () => void): void {
    const renderObject = fakeRenderObject(mesh, disposed);
    recordRenderObject(renderObject);
    drawn.set(mesh, { renderObject, disposed });
  }

  /** `disposed` counts render object disposals; a listener of the mesh's own `dispose` event must never run. */
  async function createMesh(geometry: BufferGeometry): Promise<{ mesh: InstancedMesh2; disposed: ReturnType<typeof vi.fn> }> {
    const { InstancedMesh2 } = await import('../../src/index.js');
    recordRenderObject = (await import('../../src/install/node/RenderObjectRegistry.js')).recordRenderObject;
    const material = new MeshBasicMaterial();
    resources.push(geometry, material);
    const mesh = new InstancedMesh2(geometry, material, { capacity: 1 });
    meshes.push(mesh);
    const disposed = vi.fn();
    mesh.addEventListener('dispose', () => {
      throw new Error('The mesh dispose event must not be dispatched.');
    });
    build(mesh, disposed);
    return { mesh, disposed };
  }

  /** The draw hook, then the render object lookup of the draw, which builds a new render object after a disposal. */
  function beforeRender(mesh: InstancedMesh2): void {
    mesh.onBeforeRender(nodeRenderer(backend) as never, new Scene(), new Camera(), mesh.geometry, mesh.material as Material, new Group());
    const current = drawn.get(mesh);
    if (current !== undefined && !isLiveRenderObject(current.renderObject)) build(mesh, current.disposed);
  }

  it('runs the check from the class onBeforeRender, which installation does not patch', async () => {
    const { InstancedMesh2, prepareInstancedRenderer } = await import('../../src/index.js');
    const onBeforeRender = InstancedMesh2.prototype.onBeforeRender;
    expect(onBeforeRender).not.toBe(Object3D.prototype.onBeforeRender);
    prepareInstancedRenderer(nodeRenderer(backend));
    expect(InstancedMesh2.prototype.onBeforeRender).toBe(onBeforeRender);
    const { mesh, disposed } = await createMesh(skinnedBox(2));
    mesh._builtSkinInfluences = 4;
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledOnce();
  });

  it('keeps the other draw hooks without effect on node renderers', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = nodeRenderer(backend) as never;
    prepareInstancedRenderer(renderer);
    const { mesh, disposed } = await createMesh(skinnedBox(2));
    const material = mesh.material as Material;
    const select = vi.spyOn(mesh._adapter, 'prepareSelection');
    mesh._builtSkinInfluences = 4;
    mesh.onAfterRender(renderer, new Scene(), new Camera(), mesh.geometry, material, new Group());
    mesh.onBeforeShadow(renderer, new Scene(), new Camera(), new Camera(), mesh.geometry, material, new Group());
    mesh.onAfterShadow(renderer, new Scene(), new Camera(), new Camera(), mesh.geometry, material, new Group());
    expect(select).not.toHaveBeenCalled();
    expect(disposed).not.toHaveBeenCalled();
    expect(mesh._builtSkinInfluences).toBe(4);
  });

  it('disposes the graphs once when the count differs from the built one, and never before a skinned graph is built', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    prepareInstancedRenderer(nodeRenderer(backend));
    const { mesh, disposed } = await createMesh(skinnedBox(2));

    beforeRender(mesh);
    expect(disposed).not.toHaveBeenCalled();

    mesh._builtSkinInfluences = 2;
    beforeRender(mesh);
    expect(disposed).not.toHaveBeenCalled();
    expect(mesh._builtSkinInfluences).toBe(2);

    const weights = mesh.geometry.getAttribute('skinWeight') as BufferAttribute;
    weights.setXYZW(0, 0.25, 0.25, 0.5, 0);
    weights.needsUpdate = true;
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(mesh._builtSkinInfluences).toBe(0);
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(1);

    mesh._builtSkinInfluences = 3;
    mesh.geometry.setIndex([0, 1, 2]);
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(1);
    mesh.geometry.setIndex([1, 2, 3]);
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(2);
  });

  it('disposes when the geometry is replaced by one without skin weights, then stops once no skinned graph is built', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    prepareInstancedRenderer(nodeRenderer(backend));
    const { mesh, disposed } = await createMesh(skinnedBox(1));
    mesh._builtSkinInfluences = 1;
    const rigid = new BoxGeometry();
    resources.push(rigid);
    mesh.geometry = rigid;
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(1);
    beforeRender(mesh);
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});
