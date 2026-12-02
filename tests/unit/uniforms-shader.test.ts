import { describe, expect, it } from 'vitest';
import { createUniformsGLSL } from '../../src/renderers/webgl/UniformsShader.js';
import type { InstanceUniformType } from '../../src/features/Uniforms.js';
import { createUniformLayout } from '../../src/utils/uniformLayout.js';

function declaresLocal(source: string, type: InstanceUniformType, name: string): boolean {
  return new RegExp(`\\b${type}\\s+${name}\\s*=`).test(source);
}

const sampler = /uniform\s+highp\s+sampler2D\s+ezim2\w*/;
const types = { f: 'float', v2: 'vec2', v3: 'vec3', v4: 'vec4', m3: 'mat3', m4: 'mat4' } as const;

describe('per-instance uniform GLSL', () => {
  it('fetches a fragment-only schema in the fragment stage through one float ID varying rounded back', () => {
    const glsl = createUniformsGLSL(createUniformLayout({ fragment: types }));
    expect(glsl.vertexDeclarations).not.toMatch(sampler);
    expect(glsl.vertexMain).not.toContain('texelFetch');
    expect(glsl.vertexDeclarations).toMatch(/^out\s+float\s+ezim2\w*/m);
    expect(glsl.vertexMain).toMatch(/ezim2\w*\s*=\s*float\(\s*ezim2Id\s*\)/);
    expect(glsl.fragmentDeclarations).toMatch(sampler);
    expect(glsl.fragmentDeclarations).toMatch(/^in\s+float\s+ezim2\w*/m);
    expect(glsl.fragmentMain).toMatch(/int\(\s*ezim2\w*\s*\+\s*0\.5\s*\)/);
    expect(glsl.fragmentMain).toContain('texelFetch');
    expect(`${glsl.vertexDeclarations}${glsl.fragmentDeclarations}`).not.toMatch(/\bflat\b/);
    for (const [name, type] of Object.entries(types)) {
      expect(declaresLocal(glsl.fragmentMain, type, name)).toBe(true);
      expect(declaresLocal(glsl.vertexMain, type, name)).toBe(false);
    }
  });

  it('fetches every uniform in the vertex stage when the schema has vertex names and passes them as interpolated varyings', () => {
    const glsl = createUniformsGLSL(createUniformLayout({ vertex: { f: 'float', m4: 'mat4' }, fragment: { v3: 'vec3', m3: 'mat3', f: 'float' } }));
    const all = { f: 'float', m4: 'mat4', v3: 'vec3', m3: 'mat3' } as const;
    expect(glsl.vertexDeclarations).toMatch(sampler);
    expect(glsl.vertexMain).toContain('texelFetch');
    expect(glsl.fragmentDeclarations).not.toMatch(sampler);
    expect(glsl.fragmentMain).not.toContain('texelFetch');
    expect(glsl.vertexDeclarations.match(/^out\s+/gm)).toHaveLength(4);
    expect(glsl.fragmentDeclarations.match(/^in\s+/gm)).toHaveLength(4);
    expect(`${glsl.vertexDeclarations}${glsl.fragmentDeclarations}`).not.toMatch(/\bflat\b/);
    for (const [name, type] of Object.entries(all)) {
      expect(declaresLocal(glsl.vertexMain, type, name)).toBe(true);
      expect(declaresLocal(glsl.fragmentMain, type, name)).toBe(true);
      expect(glsl.vertexDeclarations).toMatch(new RegExp(`^out\\s+${type}\\s+ezim2\\w*`, 'm'));
    }
  });
});
