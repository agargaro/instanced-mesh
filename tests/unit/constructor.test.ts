import { classicRenderer as createClassicRenderer } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Camera, Group, MeshBasicMaterial, Scene, WebGLRenderer } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';

function classicRenderer(): WebGLRenderer {
  const renderer = createClassicRenderer();
  renderer.dispose = vi.fn();
  return renderer;
}

function nodeRenderer(backend: object): WebGPURenderer {
  const renderer = Object.create(WebGPURenderer.prototype) as WebGPURenderer;
  Object.assign(renderer, nodeRendererCache());
  renderer.backend = Object.assign(nodeBackend(backend), backend === WebGPUBackend.prototype ? { isWebGPUBackend: true } : backend === WebGLBackend.prototype ? { isWebGLBackend: true } : {}) as WebGPUBackend;
  renderer.init = vi.fn().mockResolvedValue(renderer);
  renderer.dispose = vi.fn().mockResolvedValue(undefined);
  return renderer;
}

describe('minimal mesh composition (CPU contracts, no GPU certification)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(async () => {
    const { uninstallInstancedRenderer } = await import('../../src/index.js');
    uninstallInstancedRenderer();
  });

  it('requires preparation and preserves geometry/material identity and independent CPU data', async () => {
    const { InstancedMesh2, prepareInstancedRenderer } = await import('../../src/index.js');
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      expect(() => new InstancedMesh2(geometry, material)).toThrow('prepareInstancedRenderer');
      prepareInstancedRenderer(classicRenderer());
      const materials = [material, material];
      const first = new InstancedMesh2(geometry, materials);
      const second = new InstancedMesh2(geometry, materials);
      expect(first.geometry).toBe(geometry);
      expect(first.material).toBe(materials);
      expect(first._matrixBuffer.array).toBeInstanceOf(Float32Array);
      expect(first._indexBuffer.array).toBeInstanceOf(Uint32Array);
      expect(first._matrixBuffer.array).not.toBe(second._matrixBuffer.array);
      expect(first._indexBuffer.array).not.toBe(second._indexBuffer.array);
      expect(first._adapter).not.toBe(second._adapter);
      expect(first.count).toBe(0);
      expect(first).toHaveProperty('isInstancedMesh', true);
      expect(first).toHaveProperty('instanceColor', null);
      expect(first).toHaveProperty('morphTexture', null);
      expect(Reflect.get(first, 'instanceMatrix')).toBe(Reflect.get(first._indexBuffer.adapter, 'attribute'));
      expect(Reflect.get(first, 'instanceMatrix')).toBe(Reflect.get(second, 'instanceMatrix'));
      expect(Object.hasOwn(first, 'onBeforeRender')).toBe(false);
      expect(Object.hasOwn(first, 'isInstancedMesh')).toBe(false);
      expect(Object.hasOwn(InstancedMesh2.prototype, 'onBeforeRender')).toBe(true);
      expect(Object.keys(first)).toEqual(Object.keys(second));
      expect(Object.hasOwn(first, 'geometry')).toBe(false);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it('selects, uploads the drawn prefix and scopes the effective material in the classic callbacks', async () => {
    const { InstancedMesh2, prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = classicRenderer();
    const gl = renderer.getContext();
    prepareInstancedRenderer(renderer);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const override = new MeshBasicMaterial();
    try {
      const mesh = new InstancedMesh2(geometry, material, { capacity: 3 });
      const camera = new Camera();
      const cull = vi.spyOn(mesh, 'performFrustumCulling').mockImplementation(() => {
        mesh.count = 3;
        mesh._indexBuffer.version++;
      });
      const upload = vi.spyOn(gl, 'bufferSubData');
      const get = renderer.properties.get;
      const onBeforeCompile = override.onBeforeCompile;
      mesh.onBeforeRender(renderer, new Scene(), camera, geometry, override, new Group());
      expect(cull).toHaveBeenCalledExactlyOnceWith(camera, camera);
      expect(upload).toHaveBeenCalledExactlyOnceWith(gl.ARRAY_BUFFER, 0, mesh._indexBuffer.array, 0, 3);
      expect(override.onBeforeCompile).not.toBe(onBeforeCompile);
      expect(renderer.properties.get(override)).not.toBe(get(override));
      expect(renderer.properties.get(material)).toBe(get(material));
      mesh.onAfterRender(renderer, new Scene(), camera, geometry, override, new Group());
      expect(override.onBeforeCompile).toBe(onBeforeCompile);
      expect(renderer.properties.get).toBe(get);
      const shadowCamera = new Camera();
      mesh.onBeforeShadow(renderer, new Scene(), camera, shadowCamera, geometry, material, new Group());
      expect(cull).toHaveBeenLastCalledWith(shadowCamera, camera);
      mesh.onAfterShadow(renderer, new Scene(), camera, shadowCamera, geometry, material, new Group());
      expect(material.onBeforeCompile).toBe(onBeforeCompile);
      expect(mesh.count).toBe(3);
    } finally {
      geometry.dispose();
      material.dispose();
      override.dispose();
    }
  });

  it.each([
    ['native', WebGPUBackend.prototype],
    ['fallback', WebGLBackend.prototype]
  ])('prepares %s mesh adapter independently of the classic callback', async (_name, backend) => {
    const { InstancedMesh2, prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = nodeRenderer(backend);
    prepareInstancedRenderer(renderer);
    prepareInstancedRenderer(renderer);
    expect(renderer.init).not.toHaveBeenCalled();
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      const mesh = new InstancedMesh2(geometry, material);
      const camera = new Camera();
      const cull = vi.spyOn(mesh, 'performFrustumCulling');
      expect(Object.hasOwn(mesh, 'onBeforeRender')).toBe(false);
      mesh.onBeforeRender(classicRenderer(), new Scene(), camera, geometry, material, new Group());
      expect(cull).not.toHaveBeenCalled();
      expect(mesh).not.toHaveProperty('instanceMatrix');
      mesh._adapter.prepareSelection(camera, 0);
      mesh._adapter.prepareDraw();
      expect(cull).toHaveBeenCalledExactlyOnceWith(camera, camera);
      expect(mesh.count).toBe(0);
      const other = new BoxGeometry();
      mesh.geometry = other;
      expect(mesh.geometry).toBe(other);
      other.dispose();
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it('rejects a different renderer without replacing the context', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const renderer = classicRenderer();
    prepareInstancedRenderer(renderer);
    const context = getRendererContext();
    prepareInstancedRenderer(renderer);
    expect(() => {
      prepareInstancedRenderer(classicRenderer());
    }).toThrow('exactly one active renderer');
    expect(getRendererContext()).toBe(context);
  });

  it('resolves the classic instanceMatrix to the draw indices, or to an inert placeholder while disposing, without them and after uninstall', async () => {
    const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const geometry = new BoxGeometry();
    const levelGeometry = new BoxGeometry(2, 2, 2);
    const material = new MeshBasicMaterial();
    try {
      prepareInstancedRenderer(nodeRenderer(WebGPUBackend.prototype));
      const nodeMesh = new InstancedMesh2(geometry, material);
      uninstallInstancedRenderer();
      expect(Object.hasOwn(InstancedMesh2.prototype, 'instanceMatrix')).toBe(false);

      prepareInstancedRenderer(classicRenderer());
      const mesh = new InstancedMesh2(geometry, material);
      const level = mesh.addLOD(levelGeometry, material, 10).LODInfo?.objects[1];
      if (level === undefined) throw new Error('Missing LOD level');
      expect(Reflect.get(level, 'instanceMatrix')).toBe(Reflect.get(level._indexBuffer.adapter, 'attribute'));
      const drawIndices = Reflect.get(mesh, 'instanceMatrix') as unknown;
      expect(drawIndices).toBe(Reflect.get(mesh._indexBuffer.adapter, 'attribute'));
      const placeholder = Reflect.get(nodeMesh, 'instanceMatrix') as { isInstancedBufferAttribute: boolean; array: Float32Array };
      expect(placeholder.isInstancedBufferAttribute).toBe(true);
      expect(placeholder.array).toHaveLength(0);

      // Only the mesh being disposed hides its draw indices: others drawn meanwhile keep theirs.
      const other = new InstancedMesh2(geometry, material);
      const seen: unknown[] = [];
      const record = (event: { target: object }): void => {
        seen.push(Reflect.get(event.target, 'instanceMatrix'), Reflect.get(other, 'instanceMatrix'));
      };
      mesh.addEventListener('dispose', record);
      level.addEventListener('dispose', record);
      mesh.dispose();
      expect(seen).toEqual([placeholder, drawIndices, placeholder, drawIndices]);
      expect(Reflect.get(mesh, 'instanceMatrix')).toBe(drawIndices);
      expect(Reflect.get(level, 'instanceMatrix')).toBe(Reflect.get(level._indexBuffer.adapter, 'attribute'));
      nodeMesh.dispose();
      expect(Object.keys(nodeMesh._indexBuffer.adapter)).not.toContain('disposing');

      uninstallInstancedRenderer();
      expect(Reflect.get(mesh, 'instanceMatrix')).toBe(placeholder);
      expect(Reflect.get(mesh, 'instanceColor')).toBeNull();
      expect(Reflect.get(mesh, 'isInstancedMesh')).toBeUndefined();
      prepareInstancedRenderer(classicRenderer());
      const prepared = new InstancedMesh2(geometry, material);
      expect(Reflect.get(prepared, 'instanceMatrix')).toBe(Reflect.get(prepared._indexBuffer.adapter, 'attribute'));
    } finally {
      geometry.dispose();
      levelGeometry.dispose();
      material.dispose();
    }
  });
});
