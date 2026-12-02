import { afterEach, expect } from 'vitest';

/**
 * WebGL shaders must not declare `flat` varyings: ANGLE emulates the last-vertex convention on D3D11 at a large GPU cost (see
 * AGENTS.md). Every shader source compiled by a test is checked, on classic WebGL and on the WebGPURenderer fallback.
 */
const flatQualifier = /^\s*flat\s+(?:in|out|varying)\b/m;
const violations: string[] = [];
const shaderSource = WebGL2RenderingContext.prototype.shaderSource;

WebGL2RenderingContext.prototype.shaderSource = function (this: WebGL2RenderingContext, shader: WebGLShader, source: string): void {
  const match = flatQualifier.exec(source);
  if (match !== null) violations.push(source.slice(match.index, source.indexOf('\n', match.index + 1)).trim());
  shaderSource.call(this, shader, source);
};

afterEach(() => {
  const found = violations.splice(0);
  expect(found, 'WebGL shaders declared flat varyings').toEqual([]);
});
