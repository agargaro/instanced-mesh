import { BufferGeometry, Camera, Mesh, Object3D, PerspectiveCamera, Sphere, Vector3 } from 'three';
import { NodeMaterial, type NodeBuilder, type NodeFrame } from 'three/webgpu';
import { positionLocal } from 'three/tsl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import type { OnFrustumEnterCallback } from '../../src/features/FrustumCulling.js';
import * as instanceNodes from '../../src/nodes/InstanceTransform.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { restorePatches } from '../../src/install/MethodPatcher.js';
import { patchSetupObserver } from '../../src/install/node/SetupObserver.js';
import { patchSetupPosition } from '../../src/install/node/SetupPosition.js';
import { NodeInstancedMesh2Adapter, updateInstance } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { WebGLInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/WebGLInstancedMesh2Adapter.js';
import { getGeometryBoundingSphere } from '../../src/utils/getGeometryBounds.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { fakeRenderObject, isLiveRenderObject } from '../helpers/renderObjects.js';
import { disposeRenderObjects, recordRenderObject } from '../../src/install/node/RenderObjectRegistry.js';

/** Culling sphere of a mock mesh without LOD levels, as `InstancedMesh2.getCullingSphere`. */
function cullingSphere(this: Mesh): Sphere {
  return getGeometryBoundingSphere(this.geometry);
}

afterEach(() => {
  uninstallInstancedRenderer();
  vi.restoreAllMocks();
});

describe('per-object resource hooks', () => {
  it('composes the instance node of the mesh being built without preparing draws', () => {
    const prepareDraw = vi.fn();
    const mesh = {
      isInstancedMesh2: true, _adapter: { prepareDraw }, skeleton: null, _boneBuffer: null, _morphBuffer: null, _instanceOwner: { _morphBake: null }, _colorBuffer: null,
      _uniformLayout: null
    };
    vi.spyOn(instanceNodes, 'instancedTransform').mockReturnValue(undefined);
    vi.spyOn(NodeMaterial.prototype, 'setupPosition').mockReturnValue(positionLocal);
    patchSetupPosition();
    try {
      const builder = { context: {}, object: mesh } as unknown as NodeBuilder;
      new NodeMaterial().setupPosition(builder);
      expect(instanceNodes.instancedTransform).toHaveBeenCalledWith(builder, mesh);
      expect(prepareDraw).not.toHaveBeenCalled();
    } finally {
      restorePatches();
    }
  });

  it('leaves compilation methods untouched', () => {
    const compile = vi.fn();
    const compileAsync = vi.fn();
    const renderer = Object.assign(classicRenderer(), { compile, compileAsync });
    prepareInstancedRenderer(renderer);
    expect(renderer.compile).toBe(compile);
    expect(renderer.compileAsync).toBe(compileAsync);
  });

  it('selects with the frame camera, then prepares the draw of the current node object', () => {
    const adapter = () => ({ prepareSelection: vi.fn(), prepareDraw: vi.fn(), prepareHistory: vi.fn() });
    const first = { _adapter: adapter() };
    const second = { _adapter: adapter() };
    const camera = new Camera();
    const shadowCamera = new Camera();
    updateInstance({ object: first, camera, material: null, renderer: { _precompilationState: null }, frameId: 1, renderId: 4 } as unknown as NodeFrame);
    updateInstance({ object: second, camera: shadowCamera, material: null, renderer: { _precompilationState: null }, frameId: 1, renderId: 5 } as unknown as NodeFrame);
    for (const [mesh, expected, renderId] of [[first, camera, 4], [second, shadowCamera, 5]] as const) {
      expect(mesh._adapter.prepareSelection).toHaveBeenCalledExactlyOnceWith(expected, renderId, expected, false);
      expect(mesh._adapter.prepareDraw).toHaveBeenCalledExactlyOnceWith(false);
      expect(mesh._adapter.prepareHistory).toHaveBeenCalledExactlyOnceWith(1);
      expect(mesh._adapter.prepareSelection).toHaveBeenCalledBefore(mesh._adapter.prepareHistory);
      expect(mesh._adapter.prepareHistory).toHaveBeenCalledBefore(mesh._adapter.prepareDraw);
    }
  });

  it.each([false, true])('enables node refresh only for instance meshes (%s)', (isInstancedMesh2) => {
    const observer = { hasNode: false };
    vi.spyOn(NodeMaterial.prototype, 'setupObserver').mockReturnValue(observer as never);
    patchSetupObserver();
    try {
      new NodeMaterial().setupObserver({ object: { isInstancedMesh2 } } as unknown as NodeBuilder);
      expect(observer.hasNode).toBe(isInstancedMesh2);
    } finally {
      restorePatches();
    }
  });

  it.each([
    ['WebGLInstancedMesh2Adapter', WebGLInstancedMesh2Adapter],
    ['NodeInstancedMesh2Adapter', NodeInstancedMesh2Adapter]
  ] as const)('reuses the selection of %s until a selection input changes', (_name, Adapter) => {
    const geometry = new BufferGeometry();
    geometry.boundingSphere = new Sphere(new Vector3(), 1);
    const sphere = geometry.boundingSphere;
    const mesh = Object.assign(new Mesh(geometry), {
      _matrixBuffer: { version: 0 }, _indexBuffer: { version: 0, adapter: {} }, _selectionVersion: 0, _instanceIdEnd: 1, _lodOwner: null, _LODInfo: null,
      _perObjectFrustumCulled: true, _sortObjects: false,
      autoFrustumCulling: true, onFrustumEnter: null as OnFrustumEnterCallback | null, performFrustumCulling: vi.fn(), getCullingSphere: cullingSphere
    });
    const adapter = new Adapter(mesh as unknown as InstancedMesh2, { active: true, scope: {} } as never);
    const camera = new PerspectiveCamera();
    let renderId = 0;
    let selections = 0;
    const expectSelection = (changed: boolean): void => {
      adapter.prepareSelection(camera, renderId);
      adapter.prepareSelection(camera, renderId);
      if (changed) selections++;
      expect(mesh.performFrustumCulling).toHaveBeenCalledTimes(selections);
    };
    expectSelection(true);
    expectSelection(false);
    renderId++;
    expectSelection(false);
    const changes = [
      () => mesh._matrixBuffer.version++,
      () => mesh._selectionVersion++,
      () => mesh._indexBuffer.version++,
      () => (sphere.center.x = 1),
      () => (sphere.center.y = 1),
      () => (sphere.center.z = 1),
      () => (sphere.radius = 2),
      () => (camera.projectionMatrix.elements[5] = 3),
      () => (camera.matrixWorldInverse.elements[14] = -1),
      () => (mesh.matrixWorld.elements[13] = 1),
      () => (mesh.geometry = Object.assign(new BufferGeometry(), { boundingSphere: sphere.clone() }))
    ];
    for (const change of changes) {
      change();
      expectSelection(true);
    }
    adapter.prepareSelection(new Camera(), renderId);
    expect(mesh.performFrustumCulling).toHaveBeenCalledTimes(++selections);
    mesh.autoFrustumCulling = false;
    expectSelection(false);
    mesh.autoFrustumCulling = true;
    expectSelection(true);

    mesh.onFrustumEnter = () => true;
    expectSelection(true);
    renderId++;
    expectSelection(true);
    mesh.onFrustumEnter = () => false;
    expectSelection(true);
    mesh.onFrustumEnter = null;
    expectSelection(true);
    renderId++;
    expectSelection(false);

    mesh._instanceIdEnd = 0;
    adapter.prepareSelection(camera, renderId);
    adapter.prepareSelection(camera, renderId);
    expect(mesh.performFrustumCulling).toHaveBeenCalledTimes(selections + 2);
    adapter.dispose();
  });

  it('moves classic draw indices to an assigned geometry only while the context is active', () => {
    const geometry = new BufferGeometry();
    const mesh = Object.assign(new Mesh(geometry), { _indexBuffer: { adapter: { attach: vi.fn() } } });
    const context = { active: true, scope: {} };
    const adapter = new WebGLInstancedMesh2Adapter(mesh as unknown as InstancedMesh2, context as never);
    adapter.setGeometry(geometry);
    expect(mesh._indexBuffer.adapter.attach).toHaveBeenCalledExactlyOnceWith(geometry);
    context.active = false;
    adapter.setGeometry(geometry);
    expect(mesh._indexBuffer.adapter.attach).toHaveBeenCalledOnce();
    adapter.dispose();
  });
});

it.each([WebGLInstancedMesh2Adapter, NodeInstancedMesh2Adapter])('separates selection and updates in %s', (Adapter) => {
  const buffer = () => ({ array: new Float32Array(0), prepare: vi.fn(), version: 0, reversed: false });
  const mesh = Object.assign(new Mesh(), {
    _matrixBuffer: buffer(), _indexBuffer: buffer(), _colorBuffer: buffer(), _selectionVersion: 0, _lodOwner: null, _LODInfo: null,
    _perObjectFrustumCulled: true, _sortObjects: false, _sortedIndexVersion: -1,
    autoFrustumCulling: true, onFrustumEnter: null, performFrustumCulling: vi.fn(), getCullingSphere: cullingSphere, count: 7
  });
  const adapter = new Adapter(mesh as unknown as InstancedMesh2, { active: true, scope: {} } as never);
  const camera = new Camera();
  adapter.prepareSelection(camera, 0);
  expect(mesh.performFrustumCulling).toHaveBeenCalledExactlyOnceWith(camera, camera);
  for (const instanceBuffer of [mesh._matrixBuffer, mesh._indexBuffer, mesh._colorBuffer]) expect(instanceBuffer.prepare).not.toHaveBeenCalled();
  mesh.autoFrustumCulling = false;
  adapter.prepareSelection(camera, 1);
  expect(mesh.performFrustumCulling).toHaveBeenCalledOnce();
  adapter.prepareDraw();
  expect(mesh._matrixBuffer.prepare).toHaveBeenCalledExactlyOnceWith();
  expect(mesh._indexBuffer.prepare).toHaveBeenCalledExactlyOnceWith(7, false);
  expect(mesh._colorBuffer.prepare).toHaveBeenCalledExactlyOnceWith();
  expect(mesh.performFrustumCulling).toHaveBeenCalledOnce();
});

it('selects and prepares node buffers during compilation without advancing history', () => {
  const adapter = { prepareSelection: vi.fn(), prepareDraw: vi.fn(), prepareHistory: vi.fn() };
  const camera = new Camera();
  const frame = { object: { _adapter: adapter }, camera, material: null, renderer: { _precompilationState: {} }, frameId: 7, renderId: 3 } as unknown as NodeFrame;
  updateInstance(frame);
  expect(adapter.prepareSelection).toHaveBeenCalledExactlyOnceWith(camera, 3, camera, false);
  expect(adapter.prepareDraw).toHaveBeenCalledExactlyOnceWith(false);
  expect(adapter.prepareHistory).not.toHaveBeenCalled();
  frame.renderer = { _precompilationState: null } as unknown as NodeFrame['renderer'];
  updateInstance(frame);
  expect(adapter.prepareHistory).toHaveBeenCalledExactlyOnceWith(7);
  expect(adapter.prepareHistory.mock.invocationCallOrder[0]).toBeLessThan(adapter.prepareDraw.mock.invocationCallOrder[1]);
});

it('disposes node render objects without the mesh dispose event when shader inputs change, and ignores it on classic WebGL', () => {
  const buffer = { array: new Float32Array(0) };
  const nodeMesh = Object.assign(new Object3D(), { _matrixBuffer: buffer });
  const classicMesh = Object.assign(new Object3D(), { _matrixBuffer: buffer, _indexBuffer: { adapter: {} } });
  const nodeDisposed = vi.fn();
  const classicDisposed = vi.fn();
  const meshEvents = vi.fn();
  nodeMesh.addEventListener('dispose' as never, meshEvents);
  classicMesh.addEventListener('dispose' as never, meshEvents);
  recordRenderObject(fakeRenderObject(nodeMesh, nodeDisposed));
  recordRenderObject(fakeRenderObject(classicMesh, classicDisposed));
  const node = new NodeInstancedMesh2Adapter(nodeMesh as unknown as InstancedMesh2, { active: true } as never);
  node.invalidateShader();
  node.invalidateShader();
  const classic = new WebGLInstancedMesh2Adapter(classicMesh as unknown as InstancedMesh2, { active: true, scope: {} } as never);
  classic.invalidateShader();
  expect(nodeDisposed).toHaveBeenCalledOnce();
  expect(classicDisposed).not.toHaveBeenCalled();
  expect(meshEvents).not.toHaveBeenCalled();
  classic.dispose();
});

it('records the live render objects of each mesh and disposes each once, skipping those three.js disposed', () => {
  const mesh = new Object3D();
  const other = new Object3D();
  const disposed = vi.fn();
  const first = fakeRenderObject(mesh, disposed);
  const second = fakeRenderObject(mesh, disposed);
  const byThree = fakeRenderObject(mesh, disposed);
  const foreign = fakeRenderObject(other, disposed);
  recordRenderObject(first);
  recordRenderObject(first);
  recordRenderObject(byThree);
  byThree.onObjectDispose();
  expect(disposed).toHaveBeenCalledOnce();
  recordRenderObject(second);
  recordRenderObject(foreign);
  // three.js asks the cache key of a render object it is disposing: it is not recorded again.
  recordRenderObject(byThree);
  disposeRenderObjects(mesh);
  expect(disposed).toHaveBeenCalledTimes(3);
  expect(isLiveRenderObject(first)).toBe(false);
  expect(isLiveRenderObject(second)).toBe(false);
  expect(isLiveRenderObject(foreign)).toBe(true);
  disposeRenderObjects(mesh);
  disposeRenderObjects(new Object3D());
  expect(disposed).toHaveBeenCalledTimes(3);
  disposeRenderObjects(other);
  expect(disposed).toHaveBeenCalledTimes(4);
  // Recorded, then disposed by three.js (a material change) before the next invalidation: it is not disposed again.
  const replaced = fakeRenderObject(mesh, disposed);
  const kept = fakeRenderObject(mesh, disposed);
  recordRenderObject(replaced);
  recordRenderObject(kept);
  replaced.onObjectDispose();
  expect(disposed).toHaveBeenCalledTimes(5);
  disposeRenderObjects(mesh);
  expect(disposed).toHaveBeenCalledTimes(6);
  expect(isLiveRenderObject(kept)).toBe(false);
});
