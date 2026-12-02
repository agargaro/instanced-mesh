import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { BoxGeometry, Color, Matrix4, Mesh, MeshBasicMaterial, SphereGeometry, Vector3 } from 'three';
import type { BufferGeometry, EventDispatcher, Material } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import { InstanceMatrixHistory } from '../../src/renderers/adapters/mesh/InstanceMatrixHistory.js';
import { previousInstanceMatrix } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import type { GLDrawIndexAttribute, GLDrawIndices } from '../../src/renderers/webgl/GLDrawIndices.js';
import { classicRenderer, createGLStub } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { createRig, createSkinnedGeometry } from '../helpers/skinning.js';

type Context = 'classic' | 'node';

const resources: Array<BufferGeometry | Material | SkeletalAnimationBake> = [];

afterEach(() => {
  for (const resource of resources) resource.dispose();
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function prepare(context: Context, gl = createGLStub()): void {
  if (context === 'classic') {
    prepareInstancedRenderer(classicRenderer(gl));
    return;
  }
  const renderer = Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), {
    backend: Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true }), init: vi.fn(), dispose: vi.fn()
  });
  prepareInstancedRenderer(renderer);
}

function track<T extends BufferGeometry | Material | SkeletalAnimationBake>(resource: T): T {
  resources.push(resource);
  return resource;
}

function create(capacity = 4, geometry: BufferGeometry = track(new BoxGeometry())): InstancedMesh2 {
  return new InstancedMesh2(geometry, track(new MeshBasicMaterial()), { capacity });
}

/** Mesh with every optional buffer: colors, morph weights, captured and baked poses, per-instance uniforms. */
function createFull(): { mesh: InstancedMesh2; bake: SkeletalAnimationBake } {
  const rig = createRig();
  const geometry = track(createSkinnedGeometry(rig));
  const mesh = create(4, geometry);
  mesh.addInstances(3, (entity, i) => entity.position.set(i, 0, 0));
  mesh.setColorAt(1, new Color(0xff0000));
  const morphSource = new Mesh();
  morphSource.morphTargetInfluences = [0.25, 0.5];
  mesh.setMorphAt(0, morphSource);
  mesh.initUniformsPerInstance({ fragment: { tint: 'vec3' } });
  mesh.initSkeleton(rig.skeleton);
  mesh.setBonesAt(0);
  const bake = track(new SkeletalAnimationBake(rig.skeleton));
  bake.addFrames(new Float32Array(3 * 16 * 2).fill(0).map((_, i) => (i % 5 === 0 ? 1 : 0)), 2, 1);
  mesh.setAnimationBake(bake);
  return { mesh, bake };
}

/** Spies on `dispose` of every data-buffer adapter the owner holds. */
function spyDataBuffers(mesh: InstancedMesh2): MockInstance[] {
  const buffers = [mesh._matrixBuffer, mesh._colorBuffer, mesh._morphBuffer, mesh._boneBuffer, mesh._uniformBuffer, mesh._animationBuffer];
  const spies: MockInstance[] = [];
  for (const buffer of buffers) {
    if (buffer === null) throw new Error('Missing data buffer');
    spies.push(vi.spyOn(buffer.adapter, 'dispose'));
  }
  return spies;
}

function spyOwnResources(mesh: InstancedMesh2): MockInstance[] {
  return [vi.spyOn(mesh._adapter, 'dispose'), vi.spyOn(mesh._indexBuffer.adapter, 'dispose')];
}

function countDisposeEvents(target: InstancedMesh2 | BufferGeometry | Material): () => number {
  let count = 0;
  (target as EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => {
    count++;
  });
  return () => count;
}

describe.each(['classic', 'node'] as const)('InstancedMesh2.dispose (%s)', (context) => {
  it('releases every data buffer, the draw indices and the adapter once', () => {
    prepare(context);
    const { mesh } = createFull();
    const data = spyDataBuffers(mesh);
    const own = spyOwnResources(mesh);

    mesh.dispose();

    for (const spy of data) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of own) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('releases the resources of every main and shadow level, and shared buffers only once', () => {
    prepare(context);
    const mesh = create();
    mesh.addInstances(2);
    mesh.setColorAt(0, new Color(0x00ff00));
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    mesh.addLOD(track(new BoxGeometry(0.5, 0.5, 0.5)), track(new MeshBasicMaterial()), 20);
    mesh.addShadowLOD(track(new BoxGeometry(0.2, 0.2, 0.2)));
    const levels = (mesh.LODInfo?.objects ?? []).filter((object) => object !== mesh);
    expect(levels).toHaveLength(3);
    const matrices = vi.spyOn(mesh._matrixBuffer.adapter, 'dispose');
    const colorBuffer = mesh._colorBuffer;
    if (colorBuffer === null) throw new Error('Missing color buffer');
    const colors = vi.spyOn(colorBuffer.adapter, 'dispose');
    const own = [mesh, ...levels].flatMap(spyOwnResources);

    mesh.dispose();

    expect(matrices).toHaveBeenCalledTimes(1);
    expect(colors).toHaveBeenCalledTimes(1);
    for (const spy of own) expect(spy).toHaveBeenCalledTimes(1);
    expect(mesh.LODInfo?.objects).toEqual([mesh, ...levels]);
    for (const level of levels) expect(level.parent).toBe(mesh);
  });

  it('releases only its own resources on a LOD level', () => {
    prepare(context);
    const mesh = create();
    mesh.addInstances(2);
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    const level = mesh.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    const ownerResources = [vi.spyOn(mesh._matrixBuffer.adapter, 'dispose'), ...spyOwnResources(mesh)];
    const levelResources = spyOwnResources(level);
    const ownerEvents = countDisposeEvents(mesh);
    const levelEvents = countDisposeEvents(level);

    level.dispose();

    for (const spy of levelResources) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of ownerResources) expect(spy).not.toHaveBeenCalled();
    expect(levelEvents()).toBe(1);
    expect(ownerEvents()).toBe(0);
  });

  it('is harmless when repeated, on an empty mesh and through a traversal that reaches the levels', () => {
    prepare(context);
    const empty = create(0);
    const mesh = create();
    mesh.addInstances(1);
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    const level = mesh.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    const own = [empty, mesh, level].flatMap(spyOwnResources);
    const matrices = vi.spyOn(mesh._matrixBuffer.adapter, 'dispose');

    expect(() => {
      empty.dispose();
      empty.dispose();
      mesh.traverse((object) => {
        (object as InstancedMesh2).dispose();
      });
      mesh.dispose();
    }).not.toThrow();
    for (const spy of own) expect(spy).toHaveBeenCalled();
    expect(matrices).toHaveBeenCalled();
  });

  it('does not need an active installation', () => {
    prepare(context);
    const { mesh } = createFull();
    const data = spyDataBuffers(mesh);
    uninstallInstancedRenderer();

    expect(() => {
      mesh.dispose();
    }).not.toThrow();
    for (const spy of data) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('keeps the CPU state of the mesh while releasing its buffers', () => {
    prepare(context);
    const geometry = track(new BoxGeometry());
    const mesh = new InstancedMesh2(geometry, track(new MeshBasicMaterial()), { capacity: 4, createEntityArray: true });
    mesh.addInstances(3, (entity, i) => entity.position.set(i, 2 * i, 0));
    mesh.setColorAt(2, new Color(0x0000ff));
    mesh.setVisibilityAt(1, false);
    mesh.computeBVH();
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    const bvh = mesh.bvh;
    const LODInfo = mesh.LODInfo;
    const expected = new Matrix4().makeTranslation(new Vector3(2, 4, 0));
    const matrices = vi.spyOn(mesh._matrixBuffer.adapter, 'dispose');

    mesh.dispose();

    expect(matrices).toHaveBeenCalledTimes(1);

    expect(mesh.getMatrixAt(2, new Matrix4()).elements).toEqual(expected.elements);
    expect(mesh.getColorAt(2, new Color()).getHex()).toBe(0x0000ff);
    expect(mesh.getVisibilityAt(1)).toBe(false);
    expect(mesh.instances?.[2].position.toArray()).toEqual([2, 4, 0]);
    expect(mesh.count).toBe(0);
    expect(mesh.instancesCount).toBe(3);
    expect(mesh.bvh).toBe(bvh);
    expect(mesh.LODInfo).toBe(LODInfo);
    expect(mesh.capacity).toBe(4);
  });

  it('dispatches one dispose event on the owner and on each level per call', () => {
    prepare(context);
    const mesh = create();
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    mesh.addShadowLOD(track(new BoxGeometry(0.2, 0.2, 0.2)));
    const objects = mesh.LODInfo?.objects ?? [];
    const counters = objects.map(countDisposeEvents);

    mesh.dispose();

    expect(counters.map((count) => count())).toEqual([1, 1, 1]);
  });

  it('releases its buffers but never disposes geometries, materials, the skeleton or the bake', () => {
    prepare(context);
    const { mesh, bake } = createFull();
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    const level = mesh.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    const counters = [mesh.geometry, mesh.material as Material, level.geometry, level.material as Material].map(countDisposeEvents);
    const meshSkeleton = mesh.skeleton;
    if (meshSkeleton === null) throw new Error('Missing skeleton');
    const skeleton = vi.spyOn(meshSkeleton, 'dispose');
    const bakeDispose = vi.spyOn(bake, 'dispose');
    const data = spyDataBuffers(mesh);

    mesh.dispose();

    for (const spy of data) expect(spy).toHaveBeenCalledTimes(1);

    expect(counters.map((count) => count())).toEqual([0, 0, 0, 0]);
    expect(skeleton).not.toHaveBeenCalled();
    expect(bakeDispose).not.toHaveBeenCalled();
  });

  it.each([
    ['removeLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.removeLOD(1, removeObject)],
    ['clearLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.clearLOD(removeObject)],
    ['removeShadowLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.removeShadowLOD(0, removeObject)],
    ['clearShadowLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.clearShadowLOD(removeObject)]
  ])('%s disposes removed level objects only with removeObject', (name, remove) => {
    prepare(context);
    for (const removeObject of [false, true]) {
      const mesh = create();
      if (name.includes('Shadow')) mesh.addShadowLOD(track(new BoxGeometry(0.2, 0.2, 0.2)));
      else mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
      const level = mesh.LODInfo?.objects[1];
      if (level === undefined) throw new Error('Missing level');
      const events = countDisposeEvents(level);
      const own = spyOwnResources(level);
      const detach = vi.spyOn(level._indexBuffer.adapter, 'detach');

      remove(mesh, removeObject);

      expect(events()).toBe(removeObject ? 1 : 0);
      // Node draw indices detach by disposing again, which is harmless.
      for (const spy of own) expect(spy.mock.calls.length > 0).toBe(removeObject);
      expect(detach).toHaveBeenCalledTimes(removeObject ? 1 : 0);
      mesh.dispose();
    }
  });
});

describe('InstancedMesh2.dispose on node renderers', () => {
  it('releases the previous-frame matrices, acquired again by the next graph build', () => {
    prepare('node');
    const mesh = create();
    mesh.addInstances(2);
    mesh.addLOD(track(new SphereGeometry()), track(new MeshBasicMaterial()), 10);
    const level = mesh.LODInfo?.objects[1];
    if (level === undefined) throw new Error('Missing level');
    previousInstanceMatrix(mesh);
    previousInstanceMatrix(level);
    const history = InstanceMatrixHistory.get(mesh._matrixBuffer);
    expect(history).toBeDefined();

    level.dispose();
    expect(InstanceMatrixHistory.get(mesh._matrixBuffer)).toBe(history);
    expect(mesh._matrixBuffer.uploadObserver).toBe(history);
    mesh.dispose();

    expect(InstanceMatrixHistory.get(mesh._matrixBuffer)).toBeUndefined();
    expect(mesh._matrixBuffer.uploadObserver).toBeNull();
    previousInstanceMatrix(mesh);
    expect(InstanceMatrixHistory.get(mesh._matrixBuffer)).toBeDefined();
    mesh.dispose();
  });
});

describe('InstancedMesh2.dispose on WebGLRenderer', () => {
  function drawIndices(mesh: InstancedMesh2): GLDrawIndexAttribute {
    return (mesh._indexBuffer.adapter as GLDrawIndices).attribute;
  }

  function draw(mesh: InstancedMesh2): void {
    mesh._indexBuffer.version++;
    mesh._indexBuffer.prepare(mesh.instancesCount);
  }

  it('empties the shared draw-index storage with the last drawing mesh and keeps the attribute for the next draw', () => {
    const gl = createGLStub();
    const deleteBuffer = vi.spyOn(gl, 'deleteBuffer');
    const bufferData = vi.spyOn(gl, 'bufferData');
    prepare('classic', gl);
    const geometry = track(new BoxGeometry());
    const first = create(4, geometry);
    const second = create(4, geometry);
    second.addInstances(2);
    const attribute = drawIndices(second);
    expect(attribute.capacity).toBe(4);
    bufferData.mockClear();

    first.dispose();
    first.dispose();
    expect(attribute.capacity).toBe(4);
    expect(bufferData).not.toHaveBeenCalledWith(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);

    second.dispose();
    expect(attribute.capacity).toBe(0);
    expect(bufferData).toHaveBeenLastCalledWith(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    expect(geometry.getAttribute(drawIdAttributeName)).toBe(attribute);

    draw(second);
    expect(drawIndices(second)).toBe(attribute);
    expect(attribute.capacity).toBe(4);
    second.dispose();
    expect(attribute.capacity).toBe(0);
    expect(deleteBuffer).not.toHaveBeenCalled();
  });

  it('keeps the attribute of a geometry that a disposed mesh may draw again when another mesh leaves it', () => {
    const gl = createGLStub();
    const deleteBuffer = vi.spyOn(gl, 'deleteBuffer');
    prepare('classic', gl);
    const geometry = track(new BoxGeometry());
    const other = track(new SphereGeometry());
    const moving = create(4, geometry);
    const disposed = create(4, geometry);
    disposed.addInstances(1);
    const attribute = drawIndices(disposed);

    disposed.dispose();
    moving.geometry = other;
    expect(deleteBuffer).not.toHaveBeenCalled();
    expect(attribute.capacity).toBe(0);
    expect(geometry.getAttribute(drawIdAttributeName)).toBe(attribute);

    draw(disposed);
    expect(attribute.capacity).toBe(4);
    moving.dispose();
    disposed.dispose();
  });

  it.each([
    ['removeLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.removeLOD(1, removeObject)],
    ['clearLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.clearLOD(removeObject)],
    ['removeShadowLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.removeShadowLOD(0, removeObject)],
    ['clearShadowLOD', (mesh: InstancedMesh2, removeObject: boolean) => mesh.clearShadowLOD(removeObject)]
  ])('%s with removeObject removes the draw-index attribute from the level geometry', (name, remove) => {
    const gl = createGLStub();
    const deleteBuffer = vi.spyOn(gl, 'deleteBuffer');
    prepare('classic', gl);
    for (const removeObject of [false, true]) {
      const mesh = create();
      mesh.addInstances(2);
      const levelGeometry = track(new BoxGeometry(0.2, 0.2, 0.2));
      if (name.includes('Shadow')) mesh.addShadowLOD(levelGeometry);
      else mesh.addLOD(levelGeometry, track(new MeshBasicMaterial()), 10);
      const level = mesh.LODInfo?.objects[1];
      if (level === undefined) throw new Error('Missing level');
      draw(level);
      const attribute = drawIndices(level);
      deleteBuffer.mockClear();

      remove(mesh, removeObject);

      expect(levelGeometry.getAttribute(drawIdAttributeName)).toBe(removeObject ? undefined : attribute);
      expect(deleteBuffer).toHaveBeenCalledTimes(removeObject ? 1 : 0);
      level.dispose();
      mesh.dispose();
    }
  });

  it('detaches a mesh once, and registers it again at its next draw or geometry change', () => {
    const gl = createGLStub();
    const deleteBuffer = vi.spyOn(gl, 'deleteBuffer');
    prepare('classic', gl);
    const geometry = track(new BoxGeometry());
    const other = track(new SphereGeometry());
    const mesh = create(4, geometry);
    mesh.addInstances(1);
    const adapter = mesh._indexBuffer.adapter;

    adapter.detach();
    adapter.detach();
    expect(deleteBuffer).toHaveBeenCalledTimes(1);
    expect(geometry.getAttribute(drawIdAttributeName)).toBeUndefined();

    draw(mesh);
    const attribute = drawIndices(mesh);
    expect(geometry.getAttribute(drawIdAttributeName)).toBe(attribute);
    expect(attribute.capacity).toBe(4);

    adapter.detach();
    mesh.geometry = other;
    expect(deleteBuffer).toHaveBeenCalledTimes(2);
    expect(other.getAttribute(drawIdAttributeName)).toBe(drawIndices(mesh));
    expect(drawIndices(mesh).capacity).toBe(0);
    mesh.dispose();
    mesh.geometry = geometry;
    expect(other.getAttribute(drawIdAttributeName)).toBeUndefined();
  });

  it('moves a disposed mesh to another geometry without storage until its next draw', () => {
    const gl = createGLStub();
    const deleteBuffer = vi.spyOn(gl, 'deleteBuffer');
    prepare('classic', gl);
    const geometry = track(new BoxGeometry());
    const other = track(new SphereGeometry());
    const mesh = create(4, geometry);
    mesh.addInstances(1);

    mesh.dispose();
    mesh.geometry = other;
    expect(deleteBuffer).toHaveBeenCalledTimes(1);
    expect(geometry.getAttribute(drawIdAttributeName)).toBeUndefined();
    const attribute = drawIndices(mesh);
    expect(other.getAttribute(drawIdAttributeName)).toBe(attribute);
    expect(attribute.capacity).toBe(0);

    draw(mesh);
    expect(attribute.capacity).toBe(4);
    mesh.geometry = geometry;
    expect(other.getAttribute(drawIdAttributeName)).toBeUndefined();
    mesh.dispose();
  });
});
