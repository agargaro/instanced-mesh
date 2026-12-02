import { classicRenderer as createClassicRenderer } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Camera, Group, Mesh, MeshBasicMaterial, Scene, WebGLRenderer } from 'three';
import { Node, NodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';

function classicRenderer(): WebGLRenderer {
  const renderer = createClassicRenderer();
  renderer.dispose = vi.fn();
  return renderer;
}

function nodeRenderer(backend: object): WebGPURenderer {
  const renderer = Object.create(WebGPURenderer.prototype) as WebGPURenderer;
  Object.assign(renderer, nodeRendererCache());
  renderer.backend = Object.assign(nodeBackend(backend), backend === WebGPUBackend.prototype ? { isWebGPUBackend: true } : { isWebGLBackend: true }) as WebGPUBackend;
  renderer.init = vi.fn().mockResolvedValue(renderer);
  renderer.dispose = vi.fn().mockResolvedValue(undefined);
  return renderer;
}

function builder(material: NodeMaterial): NodeBuilder {
  return { object: new Mesh(), material, context: {} } as unknown as NodeBuilder;
}

function failRestorationOnce(failure: Error): void {
  vi.doMock('../../src/install/MethodPatcher.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/install/MethodPatcher.js')>();
    const restorePatches = vi.fn(actual.restorePatches).mockImplementationOnce(() => {
      throw failure;
    });
    return { ...actual, restorePatches };
  });
}

describe('renderer installation ownership (CPU integration contracts)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(async () => {
    vi.doUnmock('../../src/install/MethodPatcher.js');
    const { uninstallInstancedRenderer } = await import('../../src/index.js');
    uninstallInstancedRenderer();
  });

  it.each([
    ['classic', classicRenderer],
    ['native', () => nodeRenderer(WebGPUBackend.prototype)],
    ['fallback', () => nodeRenderer(WebGLBackend.prototype)]
  ])('invalidates old %s mesh states and allows reuse of the renderer', async (_name, createRenderer) => {
    const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const renderer = createRenderer();
    const dispose = Reflect.get(renderer, 'dispose');
    prepareInstancedRenderer(renderer);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      const oldMesh = new InstancedMesh2(geometry, material);
      const cull = vi.spyOn(oldMesh, 'performFrustumCulling');
      uninstallInstancedRenderer();
      uninstallInstancedRenderer();
      expect(() => {
        oldMesh._adapter.prepareSelection(new Camera(), 0);
      }).toThrow('uninstalled');
      expect(dispose).not.toHaveBeenCalled();
      expect(Reflect.get(renderer, 'dispose')).toBe(dispose);
      expect(oldMesh._matrixBuffer.array).toBeInstanceOf(Float32Array);
      prepareInstancedRenderer(renderer);
      const newMesh = new InstancedMesh2(geometry, material);
      expect(newMesh._adapter).not.toBe(oldMesh._adapter);
      newMesh._adapter.prepareDraw();
      expect(() => {
        oldMesh._adapter.prepareSelection(new Camera(), 0);
      }).toThrow('uninstalled');
      expect(cull).not.toHaveBeenCalled();
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it.each([
    ['classic', classicRenderer],
    ['native', () => nodeRenderer(WebGPUBackend.prototype)],
    ['fallback', () => nodeRenderer(WebGLBackend.prototype)]
  ])('releases the %s context resources once on uninstall, after the context is inactive', async (_name, createRenderer) => {
    const { prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    prepareInstancedRenderer(createRenderer());
    const context = getRendererContext();
    const dispose = vi.spyOn(context, 'dispose').mockImplementation(() => {
      expect(context.active).toBe(false);
    });
    uninstallInstancedRenderer();
    uninstallInstancedRenderer();
    expect(dispose).toHaveBeenCalledOnce();
    dispose.mockRestore();
    context.dispose();
  });

  it('supports sequential renderer/backend changes', async () => {
    const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    for (const [renderer, name] of [
      [classicRenderer(), 'WebGLInstancedMesh2Adapter'],
      [nodeRenderer(WebGPUBackend.prototype), 'NodeInstancedMesh2Adapter'],
      [nodeRenderer(WebGLBackend.prototype), 'NodeInstancedMesh2Adapter']
    ] as const) {
      prepareInstancedRenderer(renderer);
      const geometry = new BoxGeometry();
      const material = new MeshBasicMaterial();
      try {
        const mesh = new InstancedMesh2(geometry, material);
        expect(mesh._adapter.constructor.name).toBe(name);
        const context = getRendererContext();
        expect(context.active).toBe(true);
        uninstallInstancedRenderer();
        expect(context.active).toBe(false);
        expect(() => getRendererContext()).toThrow('prepareInstancedRenderer');
        expect(() => {
          mesh._adapter.prepareSelection(new Camera(), 0);
        }).toThrow('uninstalled');
      } finally {
        geometry.dispose();
        material.dispose();
      }
    }
  });

  it('keeps the draw hooks as class methods across renderer changes', async () => {
    const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const keys = ['onBeforeRender', 'onAfterRender', 'onBeforeShadow', 'onAfterShadow'] as const;
    const descriptors = keys.map((key) => Object.getOwnPropertyDescriptor(InstancedMesh2.prototype, key));
    expect(descriptors.every((descriptor) => typeof descriptor?.value === 'function' && descriptor.enumerable === false)).toBe(true);
    for (const renderer of [classicRenderer(), nodeRenderer(WebGPUBackend.prototype), nodeRenderer(WebGLBackend.prototype)]) {
      prepareInstancedRenderer(renderer);
      expect(keys.map((key) => Object.getOwnPropertyDescriptor(InstancedMesh2.prototype, key))).toEqual(descriptors);
      uninstallInstancedRenderer();
      expect(keys.map((key) => Object.getOwnPropertyDescriptor(InstancedMesh2.prototype, key))).toEqual(descriptors);
    }
  });

  it('fails a classic draw of a mesh whose renderer context was uninstalled', async () => {
    const { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const renderer = classicRenderer();
    prepareInstancedRenderer(renderer);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      const mesh = new InstancedMesh2(geometry, material);
      uninstallInstancedRenderer();
      expect(() => {
        mesh.onBeforeRender(renderer, new Scene(), new Camera(), geometry, material, new Group());
      }).toThrow('uninstalled');
      expect(() => {
        mesh.onBeforeShadow(renderer, new Scene(), new Camera(), new Camera(), geometry, material, new Group());
      }).toThrow('uninstalled');
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });

  it('rejects an uninitialized WebGPURenderer before installing patches', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const setupPosition = Reflect.get(NodeMaterial.prototype, 'setupPosition');
    const renderer = nodeRenderer(WebGPUBackend.prototype);
    const dispose = Reflect.get(renderer, 'dispose');
    Object.assign(renderer, { _initialized: false });
    expect(() => {
      prepareInstancedRenderer(renderer);
    }).toThrow('Await renderer.init()');
    expect(renderer.init).not.toHaveBeenCalled();
    expect(Reflect.get(renderer, 'dispose')).toBe(dispose);
    expect(Reflect.get(NodeMaterial.prototype, 'setupPosition')).toBe(setupPosition);
    expect(() => getRendererContext()).toThrow('prepareInstancedRenderer');
    prepareInstancedRenderer(classicRenderer());
  });

  it('keeps the context when the same renderer is prepared again and rejects another one', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const renderer = nodeRenderer(WebGLBackend.prototype);
    prepareInstancedRenderer(renderer);
    const context = getRendererContext();
    prepareInstancedRenderer(renderer);
    expect(getRendererContext()).toBe(context);
    expect(() => {
      prepareInstancedRenderer(nodeRenderer(WebGLBackend.prototype));
    }).toThrow('exactly one active renderer; call uninstallInstancedRenderer');
    expect(getRendererContext()).toBe(context);
  });

  it('retries a failed uninstall without releasing the context twice', async () => {
    const failure = new Error('teardown failure');
    failRestorationOnce(failure);
    const { prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const renderer = classicRenderer();
    const dispose = Reflect.get(renderer, 'dispose');
    prepareInstancedRenderer(renderer);
    const release = vi.spyOn(getRendererContext(), 'dispose');
    expect(() => {
      uninstallInstancedRenderer();
    }).toThrow(failure);
    expect(() => getRendererContext()).toThrow('prepareInstancedRenderer');
    expect(() => {
      prepareInstancedRenderer(renderer);
    }).toThrow('previous uninstall failed');
    uninstallInstancedRenderer();
    expect(release).toHaveBeenCalledOnce();
    expect(Reflect.get(renderer, 'dispose')).toBe(dispose);
    prepareInstancedRenderer(renderer);
    expect(getRendererContext().active).toBe(true);
  });

  it.each([
    ['classic', classicRenderer],
    ['native', () => nodeRenderer(WebGPUBackend.prototype)]
  ])('automatic %s renderer disposal uninstalls and preserves receiver and return value', async (_name, createRenderer) => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const renderer = createRenderer();
    const original = vi.spyOn(renderer, 'dispose');
    const result = renderer instanceof WebGLRenderer ? undefined : Promise.resolve();
    original.mockImplementation((): void | Promise<void> => result);
    prepareInstancedRenderer(renderer);
    expect(renderer.dispose()).toBe(result);
    expect(original.mock.contexts).toEqual([renderer]);
    expect(() => getRendererContext()).toThrow('prepareInstancedRenderer');
    expect(Reflect.get(renderer, 'dispose')).toBe(original);
    prepareInstancedRenderer(classicRenderer());
  });

  it('reports a failed automatic uninstall after renderer disposal', async () => {
    const failure = new Error('teardown failure');
    failRestorationOnce(failure);
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { prepareInstancedRenderer } = await import('../../src/index.js');
      const renderer = classicRenderer();
      const original = Reflect.get(renderer, 'dispose');
      prepareInstancedRenderer(renderer);
      renderer.dispose();
      expect(report).toHaveBeenCalledExactlyOnceWith('Automatic InstancedMesh2 renderer uninstall failed:', failure);
      expect(original).toHaveBeenCalledOnce();
    } finally {
      report.mockRestore();
    }
  });

  it('enables node refresh only for instance observers and reinstalls on the same renderer', async () => {
    const { prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const material = new NodeMaterial();
    const plain = builder(material);
    const instanced = builder(material);
    Object.assign(instanced.object, { isInstancedMesh2: true });
    const originalSetup = Reflect.get(NodeMaterial.prototype, 'setupObserver');
    const renderer = nodeRenderer(WebGLBackend.prototype);
    try {
      for (let i = 0; i < 2; i++) {
        prepareInstancedRenderer(renderer);
        expect(material.setupObserver(instanced).hasNode).toBe(true);
        expect(material.setupObserver(plain).hasNode).toBe(false);
        uninstallInstancedRenderer();
        expect(Reflect.get(NodeMaterial.prototype, 'setupObserver')).toBe(originalSetup);
        expect(material.setupObserver(instanced).hasNode).toBe(false);
      }
    } finally {
      material.dispose();
    }
  });

  it('does not overwrite a later patch that chains the owned wrapper', async () => {
    const { prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const descriptor = Object.getOwnPropertyDescriptor(NodeMaterial.prototype, 'setupPosition');
    const marker = new Node();
    const original = vi.fn().mockReturnValue(marker);
    NodeMaterial.prototype.setupPosition = original;
    const material = new NodeMaterial();
    try {
      prepareInstancedRenderer(nodeRenderer(WebGLBackend.prototype));
      const captured = Reflect.get(NodeMaterial.prototype, 'setupPosition');
      const later: NodeMaterial['setupPosition'] = function (this: NodeMaterial, input) {
        return captured.call(this, input);
      };
      NodeMaterial.prototype.setupPosition = later;
      uninstallInstancedRenderer();
      expect(Reflect.get(NodeMaterial.prototype, 'setupPosition')).toBe(later);
      expect(material.setupPosition(builder(material))).toBe(marker);
      expect(original.mock.contexts).toEqual([material]);
    } finally {
      if (descriptor !== undefined) Object.defineProperty(NodeMaterial.prototype, 'setupPosition', descriptor);
      material.dispose();
    }
  });

  it('rolls back earlier patches if a later patch cannot be installed and keeps no installation', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const { getRendererContext } = await import('../../src/install/ActiveInstallation.js');
    const positionDescriptor = Object.getOwnPropertyDescriptor(NodeMaterial.prototype, 'setupPosition');
    const observerDescriptor = Object.getOwnPropertyDescriptor(NodeMaterial.prototype, 'setupObserver');
    Object.defineProperty(NodeMaterial.prototype, 'setupPosition', { ...positionDescriptor, value: 0 });
    const renderer = nodeRenderer(WebGPUBackend.prototype);
    const dispose = Reflect.get(renderer, 'dispose');
    try {
      expect(() => {
        prepareInstancedRenderer(renderer);
      }).toThrow('Method setupPosition is not compatible with patching.');
      expect(Object.getOwnPropertyDescriptor(NodeMaterial.prototype, 'setupObserver')).toEqual(observerDescriptor);
      expect(Reflect.get(renderer, 'dispose')).toBe(dispose);
      expect(() => getRendererContext()).toThrow('prepareInstancedRenderer');
    } finally {
      if (positionDescriptor !== undefined) Object.defineProperty(NodeMaterial.prototype, 'setupPosition', positionDescriptor);
    }
    prepareInstancedRenderer(classicRenderer());
  });

  it('reports both errors when preparation and its rollback fail', async () => {
    const failure = new Error('rollback failure');
    failRestorationOnce(failure);
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const descriptor = Object.getOwnPropertyDescriptor(NodeMaterial.prototype, 'setupPosition');
    Object.defineProperty(NodeMaterial.prototype, 'setupPosition', { ...descriptor, value: 0 });
    let error: unknown = null;
    try {
      prepareInstancedRenderer(nodeRenderer(WebGPUBackend.prototype));
    } catch (reason) {
      error = reason;
    } finally {
      if (descriptor !== undefined) Object.defineProperty(NodeMaterial.prototype, 'setupPosition', descriptor);
    }
    expect(error).toBeInstanceOf(AggregateError);
    const [cause, rollback] = (error as AggregateError).errors as Error[];
    expect(cause.message).toBe('Method setupPosition is not compatible with patching.');
    expect(rollback).toBe(failure);
  });

  it('rejects an unrecognized renderer before installing patches', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = { dispose: vi.fn(), init: vi.fn() };
    const dispose = renderer.dispose;
    expect(() => {
      prepareInstancedRenderer(renderer as unknown as WebGLRenderer);
    }).toThrow('Unsupported renderer');
    expect(renderer.dispose).toBe(dispose);
    expect(renderer.init).not.toHaveBeenCalled();
  });

  it('rejects an unrecognized WebGPURenderer backend before installing patches', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = nodeRenderer(WebGPUBackend.prototype);
    const dispose = Reflect.get(renderer, 'dispose');
    renderer.backend = {} as WebGPUBackend;
    expect(() => {
      prepareInstancedRenderer(renderer);
    }).toThrow('Unsupported three.js WebGPURenderer backend integration.');
    expect(Reflect.get(renderer, 'dispose')).toBe(dispose);
    prepareInstancedRenderer(classicRenderer());
  });

  it.each([
    ['classic', classicRenderer, (renderer: WebGLRenderer | WebGPURenderer) => (renderer as WebGLRenderer).getContext()],
    ['fallback', () => nodeRenderer(WebGLBackend.prototype), (renderer: WebGLRenderer | WebGPURenderer) => ((renderer as WebGPURenderer).backend as unknown as { gl: WebGL2RenderingContext }).gl]
  ])('tracks the %s color mask from preparation until uninstall', async (_name, createRenderer, getGL) => {
    const { prepareInstancedRenderer, uninstallInstancedRenderer } = await import('../../src/index.js');
    const renderer = createRenderer();
    const gl = getGL(renderer);
    const colorMask = Reflect.get(gl, 'colorMask');
    const getParameter = vi.spyOn(gl, 'getParameter');
    prepareInstancedRenderer(renderer);
    expect(getParameter).toHaveBeenCalledWith(gl.COLOR_WRITEMASK);
    expect(Reflect.get(gl, 'colorMask')).not.toBe(colorMask);
    uninstallInstancedRenderer();
    expect(Reflect.get(gl, 'colorMask')).toBe(colorMask);
  });

  it('does not track a color mask on native WebGPU', async () => {
    const { prepareInstancedRenderer } = await import('../../src/index.js');
    const renderer = nodeRenderer(WebGPUBackend.prototype);
    const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
    const colorMask = Reflect.get(gl, 'colorMask');
    prepareInstancedRenderer(renderer);
    expect(Reflect.get(gl, 'colorMask')).toBe(colorMask);
  });

  it('keeps the WebGLRenderer hooks and flags out of for...in enumeration', async () => {
    const { InstancedMesh2, prepareInstancedRenderer } = await import('../../src/index.js');
    prepareInstancedRenderer(classicRenderer());
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    try {
      const mesh = new InstancedMesh2(geometry, material);
      const keys: string[] = [];
      for (const key in mesh) keys.push(key);
      expect(keys).not.toContain('onBeforeRender');
      expect(keys).not.toContain('toJSON');
      expect(keys).not.toContain('isInstancedMesh');
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });
});
