import { afterEach, expect } from 'vitest';

/**
 * Texel loads must not transform their coordinates by a texture matrix: three.js does it for every `TextureNode` created without
 * UV, and the library reads its data textures through `dataTextureNode` to avoid it. Every GLSL and WGSL source compiled by a test
 * is checked, on classic WebGL, the WebGPURenderer fallback and native WebGPU. The fallback y-flip is checked by the data texture
 * probes: three.js adds it to its own loads too (`Morph.js`, `BatchedMesh`).
 */
const transformedLoad = /(?:texelFetch|textureLoad)\([^;]*\*\s*vec3(?:<f32>)?\(\s*vec2(?:<f32>)?\(/;
const violations: string[] = [];

function check(source: string): void {
  const match = transformedLoad.exec(source);
  if (match !== null) violations.push(source.slice(source.lastIndexOf('\n', match.index) + 1, source.indexOf('\n', match.index)).trim());
}

const shaderSource = WebGL2RenderingContext.prototype.shaderSource;

WebGL2RenderingContext.prototype.shaderSource = function (this: WebGL2RenderingContext, shader: WebGLShader, source: string): void {
  check(source);
  shaderSource.call(this, shader, source);
};

if (typeof GPUDevice !== 'undefined') {
  const createShaderModule = GPUDevice.prototype.createShaderModule;

  GPUDevice.prototype.createShaderModule = function (this: GPUDevice, descriptor: GPUShaderModuleDescriptor): GPUShaderModule {
    check(descriptor.code);
    return createShaderModule.call(this, descriptor);
  };
}

afterEach(() => {
  const found = violations.splice(0);
  expect(found, 'Shaders transformed texel load coordinates by a texture matrix').toEqual([]);
});
