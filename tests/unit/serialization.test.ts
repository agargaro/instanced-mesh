import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebGLRenderer } from 'three';
import { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial, Object3D } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';

function nodeRenderer(prototype: object, flags: object): WebGPURenderer {
  return Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), {
    backend: Object.assign(nodeBackend(prototype), flags), init: vi.fn(), dispose: vi.fn()
  });
}

/** Box written with its attributes: three.js writes a parametric `BoxGeometry` as its parameters only. */
/** Attribute names written by `toJSON` for a non-parametric geometry. */
function attributeNames(geometry: BufferGeometry): string[] {
  return Object.keys(geometry.toJSON().data?.attributes ?? {});
}

function boxGeometry(): BufferGeometry {
  return new BufferGeometry().copy(new BoxGeometry());
}

const renderers: Array<[string, () => WebGLRenderer | WebGPURenderer]> = [
  ['WebGLRenderer', () => classicRenderer()],
  ['WebGPURenderer (WebGPU)', () => nodeRenderer(WebGPUBackend.prototype, { isWebGPUBackend: true })],
  ['WebGPURenderer (fallback)', () => nodeRenderer(WebGLBackend.prototype, { isWebGLBackend: true })]
];

/** JSON object of an ordinary mesh with the state, uuid, geometry and material of `mesh`: written without any patch involved. */
function referenceObject(mesh: InstancedMesh2): Record<string, unknown> {
  const reference = new Mesh().copy(mesh, false);
  reference.uuid = mesh.uuid;
  return { ...(reference.toJSON().object as unknown as Record<string, unknown>), type: 'InstancedMesh2' };
}

describe('serialization independent of the renderer', () => {
  afterEach(uninstallInstancedRenderer);

  it.each(renderers)('writes the mesh and its geometry as without patches with %s', (_name, createRenderer) => {
    const geometry = boxGeometry();
    const material = new MeshBasicMaterial();
    const geometryBefore = geometry.toJSON();
    prepareInstancedRenderer(createRenderer());
    const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
    mesh.name = 'instances';
    mesh.addInstances(3, () => undefined);
    try {
      const json = mesh.toJSON() as unknown as { object: object; geometries: unknown[] };
      expect(json.object).toEqual(referenceObject(mesh));
      expect(json.object).not.toHaveProperty('count');
      expect(json.object).not.toHaveProperty('instanceMatrix');
      expect(json.object).not.toHaveProperty('instanceColor');
      const { metadata: _metadata, ...nestedGeometry } = geometryBefore;
      expect(json.geometries).toEqual([nestedGeometry]);
      expect(geometry.toJSON()).toEqual(geometryBefore);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it('writes nested meshes and JSON.stringify output without instanced-mesh fields', () => {
    prepareInstancedRenderer(classicRenderer());
    const geometry = boxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material);
    const group = new Group().add(mesh);
    try {
      const child = (group.toJSON().object as { children: unknown[] }).children[0];
      expect(child).toEqual(referenceObject(mesh));
      const parsed = JSON.parse(JSON.stringify(mesh)) as { object: Record<string, unknown>; geometries: Array<{ data: { attributes: object } }> };
      expect(parsed.object).toEqual(referenceObject(mesh));
      expect(parsed.geometries[0].data.attributes).not.toHaveProperty(drawIdAttributeName);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it('keeps the draw-index attribute out of the JSON of geometries drawn by a mesh, their clones and copies, and keeps everything else', () => {
    const geometry = boxGeometry();
    const ordinary = boxGeometry();
    const named = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    named.setAttribute(drawIdAttributeName, new BufferAttribute(new Uint32Array([1, 2, 3]), 1));
    const material = new MeshBasicMaterial();
    const keys = attributeNames(geometry);
    const ordinaryBefore = ordinary.toJSON();
    const namedBefore = named.toJSON();
    prepareInstancedRenderer(classicRenderer());
    const mesh = new InstancedMesh2(geometry, material);
    const clone = geometry.clone();
    const copy = new BufferGeometry().copy(geometry);
    try {
      expect(geometry.getAttribute(drawIdAttributeName)).toBeDefined();
      expect(clone.getAttribute(drawIdAttributeName)).toBeUndefined();
      expect(copy.getAttribute(drawIdAttributeName)).toBeUndefined();
      expect(attributeNames(geometry)).toEqual(keys);
      expect(attributeNames(clone)).toEqual(keys);
      expect(attributeNames(copy)).toEqual(keys);
      expect(ordinary.toJSON()).toEqual(ordinaryBefore);
      expect(named.toJSON()).toEqual(namedBefore);
      expect(mesh.geometry.getAttribute(drawIdAttributeName)).toBe(geometry.getAttribute(drawIdAttributeName));
    } finally {
      for (const item of [geometry, ordinary, named, clone, copy]) item.dispose();
      material.dispose();
    }
  });

  it('patches only the mesh toJSON and restores it on uninstall', () => {
    const meshToJSON = Reflect.get(InstancedMesh2.prototype, 'toJSON');
    const geometryToJSON = Reflect.get(BufferGeometry.prototype, 'toJSON');
    prepareInstancedRenderer(classicRenderer());
    expect(Reflect.get(InstancedMesh2.prototype, 'toJSON')).not.toBe(meshToJSON);
    expect(Reflect.get(BufferGeometry.prototype, 'toJSON')).toBe(geometryToJSON);
    uninstallInstancedRenderer();
    expect(Reflect.get(InstancedMesh2.prototype, 'toJSON')).toBe(meshToJSON);
    expect(Reflect.get(InstancedMesh2.prototype, 'toJSON')).toBe(Object3D.prototype.toJSON);
    expect(Reflect.get(BufferGeometry.prototype, 'toJSON')).toBe(geometryToJSON);
  });
});
