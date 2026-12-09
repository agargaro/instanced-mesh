import { expect, it, vi } from 'vitest';
import { InstancedBufferGeometry, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLRenderer, WebGLRenderTarget } from 'three';
import { MeshBasicNodeMaterial, WebGLBackend, WebGPURenderer } from 'three/webgpu';
import { float, varying, vec3 } from 'three/tsl';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { DrawIndexBuffer } from '../../src/core/DrawIndexBuffer.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { AttributeDrawIndices } from '../../src/renderers/adapters/buffer/AttributeDrawIndices.js';
import { drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';

it.each(['classic', 'fallback'])('submits partial attributes and initial textures on %s', async (mode) => {
  const renderer = mode === 'classic' ? new WebGLRenderer() : new WebGPURenderer({ forceWebGL: true });
  renderer.debug.onShaderError = () => {
    throw new Error('Shader compilation failed');
  };
  const source = new PlaneGeometry(2, 2);
  const geometry = new InstancedBufferGeometry().copy(source as never);
  geometry.instanceCount = 1;
  const target = new WebGLRenderTarget(4, 4);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  if (renderer instanceof WebGPURenderer) await renderer.init();
  prepareInstancedRenderer(renderer);
  if (renderer instanceof WebGPURenderer) expect(renderer.backend).toBeInstanceOf(WebGLBackend);
  const mesh = new Mesh(geometry);
  // Classic draw indices live on the owner geometry and are uploaded immediately; fallback ones are a node attribute.
  const buffer = new DrawIndexBuffer(mesh, 150);
  const textureBuffer = new InstanceBuffer(4, 16);
  buffer.version++;
  buffer.prepare(1);
  const adapter = buffer.adapter as AttributeDrawIndices;
  // InstancedMesh2 has three.js register its hidden classic draw indices through `instanceMatrix`: this plain mesh exposes them instead.
  if (mode === 'classic') Object.defineProperty(geometry.attributes, drawIdAttributeName, { enumerable: true });
  const material = mode === 'classic'
    ? new ShaderMaterial({
        vertexShader: `in uint ${drawIdAttributeName}; varying float value; void main() { value = float(${drawIdAttributeName}); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: 'varying float value; void main() { gl_FragColor = vec4(1.0 - value, value, 0.0, 1.0); }'
      })
    : new MeshBasicNodeMaterial({ colorNode: vec3(varying(float(adapter.createNode(null as never))).oneMinus(), varying(float(adapter.createNode(null as never))), 0) });
  if (mode === 'fallback') geometry.setAttribute('drawId', adapter.attribute);
  mesh.material = material;
  const scene = new Scene();
  scene.add(mesh);
  async function draw() {
    renderer.setRenderTarget(target);
    await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    if (renderer instanceof WebGLRenderer) {
      const pixels = new Uint8Array(4);
      renderer.readRenderTargetPixels(target, 2, 2, 1, 1, pixels);
      expect(renderer.getContext().getError()).toBe(renderer.getContext().NO_ERROR);
      return Array.from(pixels);
    }
    return Array.from(await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1));
  }
  let textureMaterial: MeshBasicMaterial | undefined;
  try {
    expect(await draw()).toEqual([255, 0, 0, 255]);
    const gl = renderer instanceof WebGLRenderer ? renderer.getContext() : (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
    const transfers = vi.spyOn(gl, 'bufferSubData');
    buffer.array[0] = 1;
    buffer.version++;
    buffer.prepare(1);
    // Both submit the prefix immediately: three.js uploads attributes before the draw hooks, at most once per frame or call.
    if (mode === 'fallback') expect(adapter.attribute.updateRanges).toEqual([]);
    expect(await draw()).toEqual([0, 255, 0, 255]);
    const calls = transfers.mock.calls.filter((call) => call[2] === buffer.array);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(0);
    expect(calls[0][3]).toBe(0);
    expect(calls[0][4]).toBe(1);
    transfers.mockRestore();
    if (mode === 'fallback') {
      expect(adapter.attribute.updateRanges).toEqual([]);
      const version = adapter.attribute.version;
      buffer.prepare(1);
      expect(adapter.attribute.version).toBe(version);
    }
    for (let i = 0; i < textureBuffer.array.length; i += 4) {
      textureBuffer.array[i] = 1;
      textureBuffer.array[i + 3] = 1;
    }
    textureBuffer.markDirty(0);
    textureBuffer.prepare();
    textureMaterial = new MeshBasicMaterial({ map: (textureBuffer.adapter as TextureInstanceData).texture });
    mesh.material = textureMaterial;
    expect(await draw()).toEqual([255, 0, 0, 255]);
    textureBuffer.markDirty(0);
    textureBuffer.prepare();
    expect(await draw()).toEqual([255, 0, 0, 255]);
  } finally {
    vi.restoreAllMocks();
    buffer.adapter.dispose();
    geometry.dispose();
    source.dispose();
    material.dispose();
    textureMaterial?.dispose();
    target.dispose();
    textureBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    await renderer.dispose();
    if (renderer instanceof WebGLRenderer) renderer.forceContextLoss();
  }
});
