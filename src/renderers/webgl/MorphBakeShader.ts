import type { WebGLProgramParametersWithUniforms } from 'three';
import { bakeTextureShift, bakeTextureWidth } from '../../core/BakeTexture.js';
import { nestedRecordSize } from '../../utils/animationRecords.js';
import type { MorphBakeUniforms, MorphUniforms } from './DrawScope.js';
import { drawIdGLSL } from './GLDrawIndices.js';
import { itemTexelGLSL } from './ItemTexel.js';
import { playbackDeclaration } from './PlaybackShader.js';

/** @internal Captured morph weights. */
export const morphsUniformName = 'ezim2Morphs';
/** @internal */
export const morphFramesUniformName = 'ezim2MorphFrames';
/** @internal */
export const morphRecordsUniformName = 'ezim2MorphRecords';
/** @internal Texel 0: clock and texels per frame of the drawn geometry. */
export const morphConstantsUniformName = 'ezim2MorphConstants';

interface AttributeRows {
  readonly first: string;
  readonly second: string;
  readonly sum: string;
}

const noAttributeRows: AttributeRows = { first: '', second: '', sum: '' };

interface BakedChunk {
  readonly include: string;
  readonly define: string;
  readonly base: string;
  readonly shape: string;
}

const nestedRecordTexels = nestedRecordSize / 4;
const morphInstance = '#include <morphinstance_vertex>';
const positionChunk: BakedChunk = {
  include: '#include <morphtarget_vertex>',
  define: 'USE_MORPHTARGETS',
  base: `
  transformed *= morphTargetBaseInfluence;`,
  shape: `
  transformed += ezim2MorphPosition;`
};
const normalChunk: BakedChunk = {
  include: '#include <morphnormal_vertex>',
  define: 'USE_MORPHNORMALS',
  base: `
  objectNormal *= morphTargetBaseInfluence;`,
  shape: `
  objectNormal += ezim2MorphNormal;`
};
const colorChunk: BakedChunk = {
  include: '#include <morphcolor_vertex>',
  define: 'USE_MORPHCOLORS',
  base: `
  #if defined( USE_COLOR_ALPHA )
  vColor *= morphTargetBaseInfluence;
  #elif defined( USE_COLOR )
  vColor.rgb *= morphTargetBaseInfluence;
  #endif`,
  shape: `
  #if defined( USE_COLOR_ALPHA )
  vColor += ezim2MorphColor;
  #elif defined( USE_COLOR )
  vColor.rgb += ezim2MorphColor.rgb;
  #endif`
};
/** Shape of the drawn vertex summed over the playback rows, and the weight of the rows showing captured weights. */
const bakedGlobals = `uniform highp sampler2D ${morphFramesUniformName};
uniform highp sampler2D ${morphRecordsUniformName};
uniform highp sampler2D ${morphConstantsUniformName};
vec3 ezim2MorphPosition;
vec3 ezim2MorphNormal;
vec4 ezim2MorphColor;
float ezim2MorphCaptured;
`;
const frameDeclaration = `vec4 ezim2MorphFrame( int texel ) {
  return texelFetch( ${morphFramesUniformName}, ivec2( texel & ${String(bakeTextureWidth - 1)}, texel >> ${String(bakeTextureShift)} ), 0 );
}
`;
/** Resets the shape, the base influence and the captured weight. */
const resetMain = `
  morphTargetBaseInfluence = 0.0;
  ezim2MorphPosition = vec3( 0.0 );
  ezim2MorphNormal = vec3( 0.0 );
  ezim2MorphColor = vec4( 0.0 );
  ezim2MorphCaptured = 0.0;`;
const recordsMain = `
    vec4 constants = texelFetch( ${morphConstantsUniformName}, ivec2( 0, 0 ), 0 );$RECORD_TEXEL`;
const currentRow = `ezim2MorphRow( texelFetch( ${morphRecordsUniformName}, texel, 0 ), constants.x, constants.y, ROW_WEIGHT );`;
const fadeRows = `
    vec4 fadeRow = texelFetch( ${morphRecordsUniformName}, texel + ivec2( 2, 0 ), 0 );
    float fade = clamp( constants.x * fadeRow.x + fadeRow.y, 0.0, 1.0 );
    ${currentRow.replace('ROW_WEIGHT', 'fade')}
    if ( fade < 1.0 ) ezim2MorphRow( texelFetch( ${morphRecordsUniformName}, texel + ivec2( 1, 0 ), 0 ), constants.x, constants.y, 1.0 - fade );`;
/** The faded-out row weighted by the inner fade, and the oldest row only while the inner fade runs. */
const nestedFadeRows = `
    vec4 fadeRow = texelFetch( ${morphRecordsUniformName}, texel + ivec2( 2, 0 ), 0 );
    float fade = clamp( constants.x * fadeRow.x + fadeRow.y, 0.0, 1.0 );
    ${currentRow.replace('ROW_WEIGHT', 'fade')}
    if ( fade < 1.0 ) {
      float inner = clamp( constants.x * fadeRow.z + fadeRow.w, 0.0, 1.0 );
      ezim2MorphRow( texelFetch( ${morphRecordsUniformName}, texel + ivec2( 1, 0 ), 0 ), constants.x, constants.y, ( 1.0 - fade ) * inner );
      if ( inner < 1.0 ) ezim2MorphRow( texelFetch( ${morphRecordsUniformName}, texel + ivec2( 3, 0 ), 0 ), constants.x, constants.y, ( 1.0 - fade ) * ( 1.0 - inner ) );
    }`;

const rowTemplate = `void ezim2MorphRow( vec4 row, float clock, float frameTexels, float rowWeight ) {
  bool baked;
  int first;
  int second;
  float weight;
  ezim2MorphPlayback( row, clock, frameTexels, baked, first, second, weight );
  if ( ! baked ) {
    ezim2MorphCaptured += rowWeight;
    return;
  }
  int vertexTexel = gl_VertexID * $STRIDE;
  vec4 position = ezim2MorphFrame( first + vertexTexel );$FIRST$SECOND
  morphTargetBaseInfluence += $BASE * rowWeight;
  ezim2MorphPosition += position.xyz * rowWeight;$SUMS
}
`;
/** The second frame is read only while its weight is above 0. */
const secondFrame = `
  if ( weight > 0.0 ) {
    position = mix( position, ezim2MorphFrame( second + vertexTexel ), weight );$READS
  }`;
const noCapturedWeightsMain = `
  morphTargetBaseInfluence += ezim2MorphCaptured;`;
const capturedWeightsMain = `
  if ( ezim2MorphCaptured > 0.0 ) {
$WEIGHTS_TEXEL
    vec4 weights = vec4( 0.0 );
    float sum = 0.0;
    for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
      float weight = 0.0;
      if ( i < $WEIGHT_COUNT ) {
        if ( ( i & 3 ) == 0 ) {
          weights = texelFetch( ${morphsUniformName}, first + ivec2( i >> 2, 0 ), 0 );
        }
        weight = weights[ i & 3 ];
      }
      morphTargetInfluences[ i ] = weight * ezim2MorphCaptured;
      sum += weight;
    }
    morphTargetBaseInfluence += ezim2MorphCaptured * $BASE;
  }`;

/** @internal Adds the shared uniforms of the vertex frames, the playback records and the constants of the draw to a program. */
export function addMorphBakeUniforms(uniforms: WebGLProgramParametersWithUniforms['uniforms'], bake: MorphBakeUniforms): void {
  uniforms[morphFramesUniformName] = bake.frames;
  uniforms[morphRecordsUniformName] = bake.records;
  uniforms[morphConstantsUniformName] = bake.constants;
}

/** @internal Replaces `morphinstance_vertex` with the baked shape of the drawn instance; captured weights still go through the stock chunks. */
export function replaceBakedMorphChunks(vertexShader: string, morph: MorphUniforms | null, bake: MorphBakeUniforms): string {
  const weightsStored = morph !== null;

  return vertexShader.replace(morphInstance, bakedMorphInstance(morph, bake))
    .replace(positionChunk.include, bakedChunk(positionChunk, weightsStored))
    .replace(normalChunk.include, bakedChunk(normalChunk, weightsStored))
    .replace(colorChunk.include, bakedChunk(colorChunk, weightsStored));
}

function bakedChunk(chunk: BakedChunk, weightsStored: boolean): string {
  const weighted = `
  if ( ezim2MorphCaptured > 0.0 ) {
    ${chunk.include}
  } else {${chunk.base}
  }`;

  return `#ifdef ${chunk.define}${weightsStored ? weighted : chunk.base}${chunk.shape}
#endif`;
}

/** @internal */
export function bakedMorphDeclarations(bake: MorphBakeUniforms): string {
  const playback = playbackDeclaration('ezim2MorphPlayback', ', float frameTexels', 'frameTexels', 'int( frameTexels )', bake.interpolateFrames);

  return `${bakedGlobals}#ifdef USE_MORPHTARGETS
float morphTargetInfluences[ MORPHTARGETS_COUNT ];
float morphTargetBaseInfluence;
${playback}${frameDeclaration}${rowDeclaration(bake)}#endif
`;
}

function rowDeclaration(bake: MorphBakeUniforms): string {
  const stride = 1 + (bake.normals ? 1 : 0) + (bake.colors ? 1 : 0);
  const normal = bake.normals ? attributeRows('normal', 1, 'ezim2MorphNormal += normal.xyz * rowWeight;') : noAttributeRows;
  const color = bake.colors ? attributeRows('color', stride - 1, 'ezim2MorphColor += color * rowWeight;') : noAttributeRows;
  const second = bake.interpolateFrames ? secondFrame.replace('$READS', normal.second + color.second) : '';

  return rowTemplate.replace('$STRIDE', String(stride)).replace('$FIRST', normal.first + color.first).replace('$SECOND', second)
    .replace('$BASE', bake.relative ? '1.0' : '( 1.0 - position.w )').replace('$SUMS', normal.sum + color.sum);
}

/** Reads of attribute `name` at `slot` in the first and the second frame, and its sum weighted by the row. */
function attributeRows(name: string, slot: number, sum: string): AttributeRows {
  return {
    first: `
  vec4 ${name} = ezim2MorphFrame( first + vertexTexel + ${String(slot)} );`,
    second: `
    ${name} = mix( ${name}, ezim2MorphFrame( second + vertexTexel + ${String(slot)} ), weight );`,
    sum: `
  ${sum}`
  };
}

function bakedMorphInstance(morph: MorphUniforms | null, bake: MorphBakeUniforms): string {
  const singleRow = `
    ${currentRow.replace('ROW_WEIGHT', '1.0')}`;
  const fadedRows = bake.recordTexels === nestedRecordTexels ? nestedFadeRows : fadeRows;
  const rows = bake.recordTexels === 1 ? singleRow : fadedRows;

  return `#ifdef USE_MORPHTARGETS${resetMain}
  {${recordsMain.replace('$RECORD_TEXEL', itemTexelGLSL('texel', morphRecordsUniformName, drawIdGLSL, bake.recordTexels))}${rows}
  }${capturedMain(morph, bake.relative)}
#endif`;
}

function capturedMain(morph: MorphUniforms | null, relative: boolean): string {
  if (morph === null) return noCapturedWeightsMain;

  return capturedWeightsMain.replace('$WEIGHTS_TEXEL', itemTexelGLSL('first', morphsUniformName, drawIdGLSL, morph.texels)).replace('$WEIGHT_COUNT', String(morph.texels * 4))
    .replace('$BASE', relative ? '1.0' : '( 1.0 - sum )');
}
