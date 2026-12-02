import type { InstanceUniformEntry, InstanceUniformLayout } from '../../utils/uniformLayout.js';
import { drawIdAttributeName } from './GLDrawIndices.js';

/** @internal */
export interface UniformsGLSL {
  readonly vertexDeclarations: string;
  readonly vertexMain: string;
  readonly fragmentDeclarations: string;
  readonly fragmentMain: string;
}

/** @internal Name of the per-instance uniform sampler. */
export const uniformsUniformName = 'ezim2Uniforms';

const idVaryingName = 'ezim2UniformsId';
const components = ['x', 'y', 'z', 'w'];
const samplerDeclaration = `uniform highp sampler2D ${uniformsUniformName};\n`;

/** @internal GLSL declaring every per-instance uniform as a local at the start of `main`, shadowing the material uniform. */
export function createUniformsGLSL(layout: InstanceUniformLayout): UniformsGLSL {
  const entries = Array.from(layout.entries);
  const rows = layout.rows;
  let locals = '';
  for (let i = 0, l = entries.length; i < l; i++) {
    locals += `\n  ${getLocal(entries[i][0], entries[i][1])}`;
  }

  if (!layout.fetchInVertex) {
    return {
      vertexDeclarations: `out float ${idVaryingName};\n`,
      vertexMain: `\n  ${idVaryingName} = float( ${drawIdAttributeName} );`,
      fragmentDeclarations: `${samplerDeclaration}in float ${idVaryingName};\n`,
      fragmentMain: fetchTexels(rows, `${idVaryingName} + 0.5`) + locals
    };
  }

  let vertexDeclarations = samplerDeclaration;
  let vertexMain = fetchTexels(rows, drawIdAttributeName) + locals;
  let fragmentDeclarations = '';
  let fragmentMain = '';
  for (let i = 0, l = entries.length; i < l; i++) {
    const name = entries[i][0];
    const type = entries[i][1].type;
    const varying = `ezim2V${name}`;
    vertexDeclarations += `out ${type} ${varying};\n`;
    vertexMain += `\n  ${varying} = ${name};`;
    fragmentDeclarations += `in ${type} ${varying};\n`;
    fragmentMain += `\n  ${type} ${name} = ${varying};`;
  }
  return { vertexDeclarations, vertexMain, fragmentDeclarations, fragmentMain };
}

function fetchTexels(rows: number, id: string): string {
  let source = `
  int ezim2UniformsWidth = textureSize( ${uniformsUniformName}, 0 ).x;
  int ezim2UniformsTexel = int( ${id} ) * ${String(rows)};
  int ezim2UniformsX = ezim2UniformsTexel % ezim2UniformsWidth;
  int ezim2UniformsY = ezim2UniformsTexel / ezim2UniformsWidth;`;
  for (let i = 0; i < rows; i++) {
    source += `\n  vec4 ${texel(i)} = texelFetch( ${uniformsUniformName}, ivec2( ezim2UniformsX + ${String(i)}, ezim2UniformsY ), 0 );`;
  }
  return source;
}

function getLocal(name: string, entry: InstanceUniformEntry): string {
  const offset = entry.offset;
  const size = entry.size;
  if (size === 16) {
    const row = offset >> 2;
    return `mat4 ${name} = mat4( ${texel(row)}, ${texel(row + 1)}, ${texel(row + 2)}, ${texel(row + 3)} );`;
  }
  if (size === 9) {
    let values = getComponent(offset);
    for (let i = 1; i < 9; i++) {
      values += `, ${getComponent(offset + i)}`;
    }

    return `mat3 ${name} = mat3( ${values} );`;
  }
  let swizzle = '';
  for (let i = 0; i < size; i++) {
    swizzle += components[(offset + i) & 3];
  }

  return `${entry.type} ${name} = ${texel(offset >> 2)}.${swizzle};`;
}

function texel(row: number): string {
  return `ezim2Uniforms${String(row)}`;
}

function getComponent(index: number): string {
  return `${texel(index >> 2)}.${components[index & 3]}`;
}
