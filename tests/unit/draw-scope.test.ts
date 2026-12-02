import { describe, expect, it, vi } from 'vitest';
import type { WebGLProgramParametersWithUniforms } from 'three';
import { DataTexture, Material, MeshBasicMaterial, MeshDistanceMaterial, RawShaderMaterial, ShaderChunk, ShaderMaterial } from 'three';
import type { ClassicMaterialProperties, ClassicProgram } from '../../src/install/ThreeInternals.js';
import { DrawScope } from '../../src/renderers/webgl/DrawScope.js';
import { colorsUniformName, injectInstancing, matricesUniformName } from '../../src/renderers/webgl/InstancingShader.js';
import { morphsUniformName } from '../../src/renderers/webgl/MorphBakeShader.js';
import { classicRenderer } from '../helpers/classicRenderer.js';

const morphShader = '#include <morphtarget_pars_vertex>\nvoid main() {\n  #include <morphinstance_vertex>\n  #include <morphtarget_vertex>\n  #include <project_vertex>\n}';
const vertexShader = 'uniform float scale;\nvoid main() {\n  #include <project_vertex>\n}';
const fragmentShader = 'void main() {\n  vec4 diffuseColor = vec4(1.0);\n  #include <color_fragment>\n}';

function setup() {
  const renderer = classicRenderer();
  const get = renderer.properties.get;
  const bindTexture = vi.spyOn(renderer.state, 'bindTexture');
  const useProgram = vi.spyOn(renderer.state, 'useProgram');
  const matrices = new DataTexture();
  const colors = new DataTexture();
  return { renderer, get, bindTexture, useProgram, matrices, colors, scope: new DrawScope(renderer) };
}

function parameters(uniforms: WebGLProgramParametersWithUniforms['uniforms'] = {}): WebGLProgramParametersWithUniforms {
  return { uniforms, vertexShader, fragmentShader } as WebGLProgramParametersWithUniforms;
}

function program(units: Record<string, number | undefined>): ClassicProgram {
  const map: Record<string, { cache: Array<number | undefined> }> = {};
  for (const name of Object.keys(units)) map[name] = { cache: [units[name]] };
  return { getUniforms: () => ({ map }) };
}

describe('classic draw scope', () => {
  it('scopes private properties per variant and the hooks of the effective material, and restores them', () => {
    const { renderer, get, scope, matrices, colors } = setup();
    const material = new MeshBasicMaterial();
    const other = new MeshBasicMaterial();
    const base = get(material);
    scope.open(material, matrices, null);
    const plain = renderer.properties.get(material);
    expect(plain).not.toBe(base);
    expect(renderer.properties.get(other)).toBe(get(other));
    expect(material.onBeforeCompile).not.toBe(Material.prototype.onBeforeCompile);
    expect(material.customProgramCacheKey).not.toBe(Material.prototype.customProgramCacheKey);
    scope.close();
    scope.close();
    expect(renderer.properties.get).toBe(get);
    expect(material.onBeforeCompile).toBe(Material.prototype.onBeforeCompile);
    expect(material.customProgramCacheKey).toBe(Material.prototype.customProgramCacheKey);
    scope.open(material, matrices, colors);
    expect(renderer.properties.get(material)).not.toBe(plain);
    scope.close();
    scope.open(material, matrices, null);
    expect(renderer.properties.get(material)).toBe(plain);
    scope.close();
  });

  it('closes a scope left open by an interrupted draw before opening the next', () => {
    const { renderer, get, scope, matrices } = setup();
    const first = new MeshBasicMaterial();
    const second = new MeshBasicMaterial();
    scope.open(first, matrices, null);
    scope.open(second, matrices, null);
    expect(first.onBeforeCompile).toBe(Material.prototype.onBeforeCompile);
    expect(renderer.properties.get(first)).toBe(get(first));
    expect(renderer.properties.get(second)).not.toBe(get(second));
    scope.close();
    expect(renderer.properties.get).toBe(get);
  });

  it('keeps one programs map per material for base and private properties', () => {
    const { renderer, get, scope, matrices, colors } = setup();
    const shared = new MeshBasicMaterial();
    const programs = new Map<string, ClassicProgram>();
    (get(shared) as ClassicMaterialProperties).programs = programs;
    scope.open(shared, matrices, null);
    scope.close();
    scope.open(shared, matrices, null);
    expect((renderer.properties.get(shared) as ClassicMaterialProperties).programs).toBe(programs);
    scope.close();

    const fresh = new MeshBasicMaterial();
    scope.open(fresh, matrices, null);
    const own = new Map<string, ClassicProgram>();
    (renderer.properties.get(fresh) as ClassicMaterialProperties).programs = own;
    scope.close();
    expect((get(fresh) as ClassicMaterialProperties).programs).toBe(own);

    scope.open(fresh, matrices, colors);
    const variant = program({});
    (renderer.properties.get(fresh) as ClassicMaterialProperties).programs = new Map([['variant', variant]]);
    scope.close();
    expect(own.get('variant')).toBe(variant);
    scope.open(fresh, matrices, colors);
    expect((renderer.properties.get(fresh) as ClassicMaterialProperties).programs).toBe(own);
    scope.close();
  });

  it('forwards the point light of distance materials and draws raw shader materials without a scope', () => {
    const { renderer, get, scope, matrices } = setup();
    const distance = new MeshDistanceMaterial();
    const light = {};
    (get(distance) as ClassicMaterialProperties).light = light;
    scope.open(distance, matrices, null);
    expect((renderer.properties.get(distance) as ClassicMaterialProperties).light).toBe(light);
    scope.close();
    const raw = new RawShaderMaterial();
    scope.open(raw, matrices, null);
    expect(renderer.properties.get).toBe(get);
    expect(Object.hasOwn(raw, 'onBeforeCompile')).toBe(false);
    scope.close();
  });

  it('binds instance textures to the units of the current program, or refreshes its uniforms', () => {
    const { renderer, get, scope, matrices, colors, bindTexture, useProgram } = setup();
    const gl = renderer.getContext();
    const material = new MeshBasicMaterial();
    const assign = (withColors: boolean, current: ClassicProgram): void => {
      scope.open(material, matrices, withColors ? colors : null);
      (renderer.properties.get(material) as ClassicMaterialProperties).currentProgram = current;
      scope.close();
    };
    const draw = (withColors: boolean): void => {
      bindTexture.mockClear();
      useProgram.mockClear();
      scope.open(material, matrices, withColors ? colors : null);
      scope.close();
    };
    const matrixResource = {};
    const colorResource = {};
    (get(matrices) as { __webglTexture?: object }).__webglTexture = matrixResource;
    const units = program({ [matricesUniformName]: 3, [colorsUniformName]: 4 });
    assign(false, units);
    assign(true, units);

    draw(false);
    expect(bindTexture).toHaveBeenCalledExactlyOnceWith(gl.TEXTURE_2D, matrixResource, gl.TEXTURE0 + 3);
    expect(useProgram).not.toHaveBeenCalled();
    draw(true);
    expect(useProgram).toHaveBeenCalledExactlyOnceWith(null);
    (get(colors) as { __webglTexture?: object }).__webglTexture = colorResource;
    draw(true);
    expect(bindTexture.mock.calls).toEqual([[gl.TEXTURE_2D, matrixResource, gl.TEXTURE0 + 3], [gl.TEXTURE_2D, colorResource, gl.TEXTURE0 + 4]]);
    expect(useProgram).not.toHaveBeenCalled();

    assign(false, program({ [matricesUniformName]: undefined }));
    draw(false);
    expect(useProgram).toHaveBeenCalledExactlyOnceWith(null);
    assign(true, program({}));
    draw(true);
    expect(bindTexture).not.toHaveBeenCalled();
    expect(useProgram).not.toHaveBeenCalled();
  });

  it('composes compilation hooks and program cache keys with the user hooks of the material', () => {
    const { renderer, scope, matrices, colors } = setup();
    const material = new MeshBasicMaterial();
    const userHook = vi.fn(function (this: Material, compiled: WebGLProgramParametersWithUniforms): void {
      compiled.vertexShader = compiled.vertexShader.replace('scale', 'userScale');
    });
    material.onBeforeCompile = userHook;
    scope.open(material, matrices, colors);
    expect(material.customProgramCacheKey()).toBe('instancedMesh2Colors,' + userHook.toString());
    const compiled = parameters();
    material.onBeforeCompile(compiled, renderer);
    expect(userHook.mock.contexts).toEqual([material]);
    expect(compiled.uniforms[matricesUniformName].value).toBe(matrices);
    expect(compiled.uniforms[colorsUniformName].value).toBe(colors);
    expect(compiled.vertexShader).toContain('uniform float userScale;');
    expect(compiled.vertexShader).toContain('mat4 instanceMatrix = ezim2Matrix();');
    expect(compiled.fragmentShader).toContain('diffuseColor *= ezim2Color;');
    scope.close();
    expect(material.onBeforeCompile).toBe(userHook);
    expect(compiled.uniforms[matricesUniformName].value).toBeNull();

    const keyed = new ShaderMaterial({ uniforms: { tint: { value: 1 } }, vertexShader, fragmentShader });
    keyed.customProgramCacheKey = function (this: Material): string {
      return this.uuid;
    };
    scope.open(keyed, matrices, null);
    expect(keyed.customProgramCacheKey()).toBe('instancedMesh2,' + keyed.uuid);
    const shader = parameters(keyed.uniforms);
    keyed.onBeforeCompile(shader, renderer);
    expect(shader.uniforms).not.toBe(keyed.uniforms);
    expect(Object.keys(keyed.uniforms)).toEqual(['tint']);
    expect(Object.keys(shader.uniforms)).toEqual(['tint', matricesUniformName]);
    scope.close();
  });

  it('keys morph variants by texels per instance and relative flag, and binds the weight texture', () => {
    const { renderer, get, scope, matrices, bindTexture } = setup();
    const gl = renderer.getContext();
    const material = new MeshBasicMaterial();
    const weights = new DataTexture();
    const keys = new Set<string>();
    const properties = new Set<unknown>();
    for (const morph of [null, { weights, texels: 1, relative: false }, { weights, texels: 1, relative: true }, { weights, texels: 2, relative: false }]) {
      scope.open(material, matrices, null, null, morph);
      keys.add(material.customProgramCacheKey());
      properties.add(renderer.properties.get(material));
      scope.close();
    }
    expect(keys.size).toBe(4);
    expect(properties.size).toBe(4);

    const matrixResource = {};
    const weightResource = {};
    (get(matrices) as { __webglTexture?: object }).__webglTexture = matrixResource;
    (get(weights) as { __webglTexture?: object }).__webglTexture = weightResource;
    const morph = { weights, texels: 2, relative: true };
    scope.open(material, matrices, null, null, morph);
    (renderer.properties.get(material) as ClassicMaterialProperties).currentProgram = program({ [matricesUniformName]: 1, [morphsUniformName]: 5 });
    scope.close();
    bindTexture.mockClear();
    scope.open(material, matrices, null, null, morph);
    expect(bindTexture.mock.calls).toEqual([[gl.TEXTURE_2D, matrixResource, gl.TEXTURE0 + 1], [gl.TEXTURE_2D, weightResource, gl.TEXTURE0 + 5]]);
    const compiled = parameters();
    compiled.vertexShader = morphShader;
    material.onBeforeCompile(compiled, renderer);
    expect(compiled.uniforms[morphsUniformName].value).toBe(weights);
    scope.close();
    expect(compiled.uniforms[morphsUniformName].value).toBeNull();
  });

  it('keys skin variants by influence count and, for baked playback only, frame interpolation', () => {
    const { renderer, scope, matrices } = setup();
    const material = new MeshBasicMaterial();
    const bind = new DataTexture();
    const bones = new DataTexture();
    const frames = new DataTexture();
    const records = new DataTexture();
    const keysOf = (recordTexels: number): Set<string> => {
      const keys = new Set<string>();
      const properties = new Set<unknown>();
      for (let influences = 1; influences <= 4; influences++) {
        for (const interpolateFrames of [true, false]) {
          const baked = recordTexels !== 0;
          const skin = { bones: baked ? null : bones, bind, frames: baked ? frames : null, records: baked ? records : null, boneCount: 3, recordTexels, influences, interpolateFrames };
          scope.open(material, matrices, null, skin);
          keys.add(material.customProgramCacheKey());
          properties.add(renderer.properties.get(material));
          scope.close();
        }
      }
      expect(properties.size).toBe(keys.size);
      return keys;
    };
    const baked = keysOf(1);
    const fading = keysOf(3);
    const captured = keysOf(0);
    expect(baked.size).toBe(8);
    expect(fading.size).toBe(8);
    expect(captured.size).toBe(4);
    expect(new Set([...baked, ...fading, ...captured]).size).toBe(20);
  });

  it('drops private properties when the material is disposed', () => {
    const { renderer, scope, matrices } = setup();
    const material = new MeshBasicMaterial();
    scope.open(material, matrices, null);
    const first = renderer.properties.get(material);
    scope.close();
    material.dispose();
    scope.open(material, matrices, null);
    expect(renderer.properties.get(material)).not.toBe(first);
    scope.close();
  });
});

describe('classic instancing shader', () => {
  const matrices = { value: null };
  const colors = { value: null };

  it('injects matrices before main and leaves colors out without a color_fragment chunk', () => {
    const compiled = parameters();
    compiled.fragmentShader = 'void main() {}';
    injectInstancing(compiled, matrices, colors);
    expect(compiled.uniforms).toEqual({ [matricesUniformName]: matrices });
    expect(compiled.vertexShader.indexOf('mat4 ezim2Matrix()')).toBeLessThan(compiled.vertexShader.indexOf('void main() {'));
    expect(compiled.fragmentShader).toBe('void main() {}');
    const plain = parameters();
    injectInstancing(plain, matrices, null);
    expect(plain.fragmentShader).toBe(fragmentShader);
    expect(plain.vertexShader).not.toContain(colorsUniformName);
  });

  it('reads instance weights by draw ID in place of the morph instance chunk, hiding the mesh-level weight uniforms', () => {
    const chunks = [(ShaderChunk as Record<string, string>)['morphinstance_vertex'], ShaderChunk.morphtarget_pars_vertex];
    const weights = { value: null };
    const absolute = parameters();
    absolute.vertexShader = morphShader;
    injectInstancing(absolute, matrices, null, null, { weights, texels: 3, relative: false });
    const shader = absolute.vertexShader;
    expect(absolute.uniforms[morphsUniformName]).toBe(weights);
    expect(shader.indexOf('#define USE_INSTANCING_MORPH')).toBeGreaterThanOrEqual(0);
    expect(shader.indexOf('#define USE_INSTANCING_MORPH')).toBeLessThan(shader.indexOf('#include <morphtarget_pars_vertex>'));
    expect(shader).not.toContain('#include <morphinstance_vertex>');
    expect(shader).toContain('float morphTargetInfluences[ MORPHTARGETS_COUNT ];');
    expect(shader).toContain('#include <morphtarget_vertex>');
    const relative = parameters();
    relative.vertexShader = morphShader;
    injectInstancing(relative, matrices, null, null, { weights, texels: 3, relative: true });
    expect(relative.vertexShader).not.toBe(shader);
    expect([(ShaderChunk as Record<string, string>)['morphinstance_vertex'], ShaderChunk.morphtarget_pars_vertex]).toEqual(chunks);

    const plain = parameters();
    injectInstancing(plain, matrices, null, null, { weights, texels: 1, relative: true });
    expect(plain.uniforms).toEqual({ [matricesUniformName]: matrices });
    expect(plain.vertexShader).not.toContain('USE_INSTANCING_MORPH');
  });

  it('runs the stock morph chunks of a morph bake only for instances showing captured weights', () => {
    const texture = { value: null };
    const bake = { frames: texture, records: texture, constants: texture, recordTexels: 1, normals: false, colors: false, interpolateFrames: true, relative: true };
    const unweighted = parameters();
    unweighted.vertexShader = morphShader;
    injectInstancing(unweighted, matrices, null, null, null, null, bake);
    expect(unweighted.vertexShader).not.toContain('#include <morphtarget_vertex>');
    expect(unweighted.vertexShader).not.toContain('morphTargetInfluences[ i ] =');
    expect(unweighted.vertexShader).toContain('transformed *= morphTargetBaseInfluence;\n  transformed += ezim2MorphPosition;');

    const weighted = parameters();
    weighted.vertexShader = morphShader;
    injectInstancing(weighted, matrices, null, null, { weights: texture, texels: 1, relative: true }, null, bake);
    expect(weighted.vertexShader).toContain(`if ( ezim2MorphCaptured > 0.0 ) {
    #include <morphtarget_vertex>
  } else {
  transformed *= morphTargetBaseInfluence;
  }
  transformed += ezim2MorphPosition;`);
  });

  it('applies morph colors after the instance weights, also when the shader includes them first as MeshPhongMaterial', () => {
    const texture = { value: null };
    const morph = { weights: texture, texels: 1, relative: true };
    const bake = { frames: texture, records: texture, constants: texture, recordTexels: 1, normals: false, colors: true, interpolateFrames: true, relative: true };
    const shaderOf = (first: string, second: string): string => `#include <morphtarget_pars_vertex>\nvoid main() {\n  #include <color_vertex>\n  ${first}\n  ${second}\n  #include <morphtarget_vertex>\n}`;
    const phongOrder = shaderOf('#include <morphcolor_vertex>', '#include <morphinstance_vertex>');
    const lambertOrder = shaderOf('#include <morphinstance_vertex>', '#include <morphcolor_vertex>');

    for (const source of [phongOrder, lambertOrder]) {
      const captured = parameters();
      captured.vertexShader = source;
      injectInstancing(captured, matrices, null, null, morph, null);
      const capturedShader = captured.vertexShader;
      expect(capturedShader.indexOf('float morphTargetBaseInfluence')).toBeLessThan(capturedShader.indexOf('#include <morphcolor_vertex>'));
      expect(capturedShader.split('#include <morphcolor_vertex>').length).toBe(2);

      const baked = parameters();
      baked.vertexShader = source;
      injectInstancing(baked, matrices, null, null, morph, null, bake);
      const bakedShader = baked.vertexShader;
      expect(bakedShader.indexOf('ezim2MorphCaptured = 0.0;')).toBeLessThan(bakedShader.indexOf('#include <morphcolor_vertex>'));
      expect(bakedShader.split('vColor += ezim2MorphColor;').length).toBe(2);
    }
  });

  it('fails visibly for a shader without main', () => {
    const compiled = parameters();
    compiled.vertexShader = 'void mainImage() {}';
    expect(() => {
      injectInstancing(compiled, matrices, null);
    }).toThrow('without a main function');
  });
});
