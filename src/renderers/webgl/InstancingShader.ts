import type { WebGLProgramParametersWithUniforms } from 'three';
import type { InstanceTextureUniform, MorphBakeUniforms, MorphUniforms, SkinUniforms, UniformUniforms } from './DrawScope.js';
import { bakeTextureShift, bakeTextureWidth } from '../../core/BakeTexture.js';
import { nestedRecordSize } from '../../utils/animationRecords.js';
import { drawIdAttributeName } from './GLDrawIndices.js';
import { itemTexelGLSL } from './ItemTexel.js';
import { addMorphBakeUniforms, bakedMorphDeclarations, morphsUniformName, replaceBakedMorphChunks } from './MorphBakeShader.js';
import { playbackDeclaration } from './PlaybackShader.js';
import { createUniformsGLSL, uniformsUniformName } from './UniformsShader.js';

/** @internal */
export const matricesUniformName = 'ezim2Matrices';
/** @internal */
export const colorsUniformName = 'ezim2Colors';
/** @internal */
export const bonesUniformName = 'ezim2Bones';
/** @internal */
export const bindUniformName = 'ezim2Bind';
/** @internal */
export const framesUniformName = 'ezim2Frames';
/** @internal */
export const recordsUniformName = 'ezim2Records';

const mainPattern = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)\s*\{/;
const colorFragment = '#include <color_fragment>';
const skinningPars = '#include <skinning_pars_vertex>';
const morphTargetPars = '#include <morphtarget_pars_vertex>';
const morphInstance = '#include <morphinstance_vertex>';
const morphColor = '#include <morphcolor_vertex>';
/** Hides the mesh-level weight uniforms, which `morphinstance_vertex` replaces with locals. */
const morphTargetParsReplacement = `#define USE_INSTANCING_MORPH\n${morphTargetPars}`;
const morphDeclarations = `uniform highp sampler2D ${morphsUniformName};
`;

const matrixDeclarations = `uniform highp sampler2D ${matricesUniformName};
in uint ${drawIdAttributeName};
mat4 ezim2Matrix() {${itemTexelGLSL('ezim2MatrixTexel', matricesUniformName, `int( ${drawIdAttributeName} )`, 3)}
  return transpose( mat4(
    texelFetch( ${matricesUniformName}, ezim2MatrixTexel, 0 ),
    texelFetch( ${matricesUniformName}, ezim2MatrixTexel + ivec2( 1, 0 ), 0 ),
    texelFetch( ${matricesUniformName}, ezim2MatrixTexel + ivec2( 2, 0 ), 0 ),
    vec4( 0.0, 0.0, 0.0, 1.0 )
  ) );
}
`;
const matrixMain = `
  mat4 instanceMatrix = ezim2Matrix();`;
const colorVertexDeclarations = `uniform highp sampler2D ${colorsUniformName};
out vec4 ezim2Color;
`;
const colorVertexMain = `${itemTexelGLSL('ezim2ColorTexel', colorsUniformName, `int( ${drawIdAttributeName} )`, 1)}
  ezim2Color = texelFetch( ${colorsUniformName}, ezim2ColorTexel, 0 );`;
const colorFragmentDeclarations = `in vec4 ezim2Color;
`;
const colorFragmentMain = `${colorFragment}
  diffuseColor *= ezim2Color;`;

/** Replaces `skinning_pars_vertex`: three.js declares the skin attributes only when it enables skinning itself. */
const skinningParsReplacement = `#define USE_SKINNING
in vec4 skinIndex;
in vec4 skinWeight;`;
/** Bone rows are summed with the skin weights at the start of `main`, so the per-bone matrices of three.js are not needed. */
const skinBaseVertex = '#include <skinbase_vertex>';
const skinNormalVertex = '#include <skinnormal_vertex>';
const skinNormalReplacement = `objectNormal = ezim2SkinDirection( objectNormal );
#ifdef USE_TANGENT
  objectTangent = ezim2SkinDirection( objectTangent );
#endif`;
const skinningVertex = '#include <skinning_vertex>';
const skinningVertexReplacement = 'transformed = ezim2SkinPosition( transformed );';
/** Affine skinning: bind rows, bone rows summed with the weights, and the weight sum. */
const skinTransformDeclarations = `uniform highp sampler2D ${bindUniformName};
vec4 ezim2Bind0;
vec4 ezim2Bind1;
vec4 ezim2Bind2;
vec4 ezim2BindInverse0;
vec4 ezim2BindInverse1;
vec4 ezim2BindInverse2;
vec4 ezim2Skin0;
vec4 ezim2Skin1;
vec4 ezim2Skin2;
float ezim2SkinWeight;
vec3 ezim2SkinPosition( vec3 position ) {
  vec4 vertex = vec4( position, 1.0 );
  vec4 bound = vec4( dot( ezim2Bind0, vertex ), dot( ezim2Bind1, vertex ), dot( ezim2Bind2, vertex ), 1.0 );
  vec4 skinned = vec4( dot( ezim2Skin0, bound ), dot( ezim2Skin1, bound ), dot( ezim2Skin2, bound ), ezim2SkinWeight );
  return vec3( dot( ezim2BindInverse0, skinned ), dot( ezim2BindInverse1, skinned ), dot( ezim2BindInverse2, skinned ) );
}
vec3 ezim2SkinDirection( vec3 direction ) {
  vec3 bound = vec3( dot( ezim2Bind0.xyz, direction ), dot( ezim2Bind1.xyz, direction ), dot( ezim2Bind2.xyz, direction ) );
  vec3 skinned = vec3( dot( ezim2Skin0.xyz, bound ), dot( ezim2Skin1.xyz, bound ), dot( ezim2Skin2.xyz, bound ) );
  return vec3( dot( ezim2BindInverse0.xyz, skinned ), dot( ezim2BindInverse1.xyz, skinned ), dot( ezim2BindInverse2.xyz, skinned ) );
}
void ezim2AddBone( const in float i, const in float weight ) {
  vec4 r0;
  vec4 r1;
  vec4 r2;
  ezim2BoneRows( i, r0, r1, r2 );
  ezim2Skin0 += r0 * weight;
  ezim2Skin1 += r1 * weight;
  ezim2Skin2 += r2 * weight;
}
`;
/** Bind rows of the mesh: `bindMatrix` in texels 0-2, `bindMatrixInverse` in texels 3-5. */
const bindMain = `
  ezim2Bind0 = texelFetch( ${bindUniformName}, ivec2( 0, 0 ), 0 );
  ezim2Bind1 = texelFetch( ${bindUniformName}, ivec2( 1, 0 ), 0 );
  ezim2Bind2 = texelFetch( ${bindUniformName}, ivec2( 2, 0 ), 0 );
  ezim2BindInverse0 = texelFetch( ${bindUniformName}, ivec2( 3, 0 ), 0 );
  ezim2BindInverse1 = texelFetch( ${bindUniformName}, ivec2( 4, 0 ), 0 );
  ezim2BindInverse2 = texelFetch( ${bindUniformName}, ivec2( 5, 0 ), 0 );`;
const skinSum = `
  ezim2Skin0 = vec4( 0.0 );
  ezim2Skin1 = vec4( 0.0 );
  ezim2Skin2 = vec4( 0.0 );
  ezim2SkinWeight = dot( skinWeight, vec4( 1.0 ) );`;
const influenceComponents = ['x', 'y', 'z', 'w'];

const fadeGlobals = `bool ezim2FromBaked;
int ezim2FromFirst;
int ezim2FromSecond;
float ezim2FromWeight;
float ezim2Fade;
`;
const frameRowDeclaration = `vec4 ezim2FrameRow( int texel ) {
  return texelFetch( ${framesUniformName}, ivec2( texel & ${String(bakeTextureWidth - 1)}, texel >> ${String(bakeTextureShift)} ), 0 );
}
`;
/** Sums of the second frame, declared only when frames are interpolated. */
const secondFrameSums = `
  vec4 b0 = vec4( 0.0 );
  vec4 b1 = vec4( 0.0 );
  vec4 b2 = vec4( 0.0 );`;
const interpolatedResult = `
  ezim2Skin0 += a0 * ( 1.0 - weight ) + b0 * weight;
  ezim2Skin1 += a1 * ( 1.0 - weight ) + b1 * weight;
  ezim2Skin2 += a2 * ( 1.0 - weight ) + b2 * weight;`;
const nearestResult = `
  ezim2Skin0 += a0;
  ezim2Skin1 += a1;
  ezim2Skin2 += a2;`;
/** Adds the faded-out pose while the crossfade weight is below 1. */
const fadeSum = `
  if ( ezim2Fade < 1.0 ) {
    vec4 ezim2Current0 = ezim2Skin0;
    vec4 ezim2Current1 = ezim2Skin1;
    vec4 ezim2Current2 = ezim2Skin2;
    ezim2Skin0 = vec4( 0.0 );
    ezim2Skin1 = vec4( 0.0 );
    ezim2Skin2 = vec4( 0.0 );
    ezim2Accumulate( ezim2FromBaked, ezim2FromFirst, ezim2FromSecond, ezim2FromWeight );
    ezim2Skin0 = ezim2Skin0 * ( 1.0 - ezim2Fade ) + ezim2Current0 * ezim2Fade;
    ezim2Skin1 = ezim2Skin1 * ( 1.0 - ezim2Fade ) + ezim2Current1 * ezim2Fade;
    ezim2Skin2 = ezim2Skin2 * ( 1.0 - ezim2Fade ) + ezim2Current2 * ezim2Fade;
  }`;
const fromAccumulate = `
    ezim2Accumulate( ezim2FromBaked, ezim2FromFirst, ezim2FromSecond, ezim2FromWeight );`;
/** With nested fades, the faded-out pose blends the oldest row in while the inner fade weight is below 1. */
const nestedFadeSum = fadeSum.replace(fromAccumulate, `${fromAccumulate}
    float ezim2Inner = clamp( ezim2Clock * ezim2FadeRow.z + ezim2FadeRow.w, 0.0, 1.0 );
    if ( ezim2Inner < 1.0 ) {
      vec4 ezim2Previous0 = ezim2Skin0;
      vec4 ezim2Previous1 = ezim2Skin1;
      vec4 ezim2Previous2 = ezim2Skin2;
      bool ezim2OldestBaked;
      int ezim2OldestFirst;
      int ezim2OldestSecond;
      float ezim2OldestWeight;
      ezim2Skin0 = vec4( 0.0 );
      ezim2Skin1 = vec4( 0.0 );
      ezim2Skin2 = vec4( 0.0 );
      ezim2Playback( texelFetch( ${recordsUniformName}, ezim2RecordTexel + ivec2( 3, 0 ), 0 ), ezim2Clock, ezim2OldestBaked, ezim2OldestFirst, ezim2OldestSecond, ezim2OldestWeight );
      ezim2Accumulate( ezim2OldestBaked, ezim2OldestFirst, ezim2OldestSecond, ezim2OldestWeight );
      ezim2Skin0 = ezim2Skin0 * ( 1.0 - ezim2Inner ) + ezim2Previous0 * ezim2Inner;
      ezim2Skin1 = ezim2Skin1 * ( 1.0 - ezim2Inner ) + ezim2Previous1 * ezim2Inner;
      ezim2Skin2 = ezim2Skin2 * ( 1.0 - ezim2Inner ) + ezim2Previous2 * ezim2Inner;
    }`);
const boneRowsSignature = 'void ezim2BoneRows( const in float i, out vec4 r0, out vec4 r1, out vec4 r2 )';
const posedBoneRows = `${boneRowsSignature} {
  ezim2Pose( i, r0, r1, r2 );
}
`;
const identityPose = `void ezim2Pose( const in float i, out vec4 r0, out vec4 r1, out vec4 r2 ) {
  r0 = vec4( 1.0, 0.0, 0.0, 0.0 );
  r1 = vec4( 0.0, 1.0, 0.0, 0.0 );
  r2 = vec4( 0.0, 0.0, 1.0, 0.0 );
}
`;
/** Rows of bone `i` of the captured pose: the poses of an instance share one texture row, whose first texel `main` resolves. */
const capturedPose = `uniform highp sampler2D ${bonesUniformName};
ivec2 ezim2PoseTexel;
void ezim2Pose( const in float i, out vec4 r0, out vec4 r1, out vec4 r2 ) {
  ivec2 texel = ivec2( ezim2PoseTexel.x + int( i ) * 3, ezim2PoseTexel.y );
  r0 = texelFetch( ${bonesUniformName}, texel, 0 );
  r1 = texelFetch( ${bonesUniformName}, texel + ivec2( 1, 0 ), 0 );
  r2 = texelFetch( ${bonesUniformName}, texel + ivec2( 2, 0 ), 0 );
}
`;

function poseMain(boneCount: number): string {
  return `${itemTexelGLSL('ezim2PoseFirst', bonesUniformName, `int( ${drawIdAttributeName} )`, boneCount * 3)}
  ezim2PoseTexel = ezim2PoseFirst;`;
}

function bakedDeclarations(skin: SkinUniforms): string {
  const fade = skin.recordTexels > 1;
  const interpolate = skin.interpolateFrames;
  const boneTexels = String(skin.boneCount * 3);
  const playback = playbackDeclaration('ezim2Playback', '', `${boneTexels}.0`, boneTexels, interpolate);

  return `uniform highp sampler2D ${framesUniformName};
uniform highp sampler2D ${recordsUniformName};
bool ezim2Baked;
int ezim2First;
int ezim2Second;
float ezim2Weight;
${fade ? fadeGlobals : ''}${playback}${frameRowDeclaration}${accumulateDeclaration(skin.influences, interpolate)}`;
}

function accumulateDeclaration(influences: number, interpolate: boolean): string {
  let pose = '';
  let frames = '';

  for (let i = 0; i < influences; i++) {
    const component = influenceComponents[i];

    pose += `
    ezim2AddBone( skinIndex.${component}, skinWeight.${component} );`;
    frames += frameInfluence(component, interpolate);
  }

  return `void ezim2Accumulate( bool baked, int first, int second, float weight ) {
  if ( ! baked ) {${pose}
    return;
  }
  int o;
  vec4 a0 = vec4( 0.0 );
  vec4 a1 = vec4( 0.0 );
  vec4 a2 = vec4( 0.0 );${interpolate ? secondFrameSums : ''}${frames}${interpolate ? interpolatedResult : nearestResult}
}
`;
}

function frameInfluence(component: string, interpolate: boolean): string {
  const weight = `skinWeight.${component}`;
  const first = `
  o = int( skinIndex.${component} ) * 3;
  a0 += ezim2FrameRow( first + o ) * ${weight};
  a1 += ezim2FrameRow( first + o + 1 ) * ${weight};
  a2 += ezim2FrameRow( first + o + 2 ) * ${weight};`;

  if (!interpolate) return first;

  return `${first}
  b0 += ezim2FrameRow( second + o ) * ${weight};
  b1 += ezim2FrameRow( second + o + 1 ) * ${weight};
  b2 += ezim2FrameRow( second + o + 2 ) * ${weight};`;
}

function prepareMorphChunks(vertexShader: string): string {
  const shader = vertexShader.replace(morphTargetPars, morphTargetParsReplacement);
  const colorIndex = shader.indexOf(morphColor);

  if (colorIndex === -1 || colorIndex > shader.indexOf(morphInstance)) return shader;

  return shader.replace(morphColor, '').replace(morphInstance, `${morphInstance}\n${morphColor}`);
}

function bakedMain(recordTexels: number): string {
  const main = `
  float ezim2Clock = texelFetch( ${bindUniformName}, ivec2( 6, 0 ), 0 ).x;${itemTexelGLSL('ezim2RecordTexel', recordsUniformName, `int( ${drawIdAttributeName} )`, recordTexels)}
  vec4 ezim2CurrentRow = texelFetch( ${recordsUniformName}, ezim2RecordTexel, 0 );
  ezim2Playback( ezim2CurrentRow, ezim2Clock, ezim2Baked, ezim2First, ezim2Second, ezim2Weight );`;

  if (recordTexels === 1) return main;

  return `${main}
  vec4 ezim2FadeRow = texelFetch( ${recordsUniformName}, ezim2RecordTexel + ivec2( 2, 0 ), 0 );
  ezim2Fade = clamp( ezim2Clock * ezim2FadeRow.x + ezim2FadeRow.y, 0.0, 1.0 );
  if ( ezim2Fade < 1.0 ) {
    vec4 ezim2PreviousRow = texelFetch( ${recordsUniformName}, ezim2RecordTexel + ivec2( 1, 0 ), 0 );
    ezim2Playback( ezim2PreviousRow, ezim2Clock, ezim2FromBaked, ezim2FromFirst, ezim2FromSecond, ezim2FromWeight );
  }`;
}

function skinningDeclarations(skin: SkinUniforms): string {
  const pose = skin.poses ? capturedPose : identityPose;
  const baked = skin.recordTexels === 0 ? '' : bakedDeclarations(skin);

  return pose + posedBoneRows + skinTransformDeclarations + baked;
}

function skinningMain(skin: SkinUniforms): string {
  const pose = skin.poses ? poseMain(skin.boneCount) : '';

  if (skin.recordTexels === 0) return bindMain + pose + skinSumMain(skin.influences);

  return `${bindMain}${pose}${bakedMain(skin.recordTexels)}${skinSum}
  ezim2Accumulate( ezim2Baked, ezim2First, ezim2Second, ezim2Weight );${fadeSumMain(skin.recordTexels)}`;
}

function fadeSumMain(recordTexels: number): string {
  if (recordTexels === 1) return '';

  return recordTexels === nestedRecordSize / 4 ? nestedFadeSum : fadeSum;
}

function skinSumMain(influences: number): string {
  let main = skinSum;

  for (let i = 0; i < influences; i++) {
    const component = influenceComponents[i];

    main += `
  ezim2AddBone( skinIndex.${component}, skinWeight.${component} );`;
  }

  return main;
}

function morphInstanceVertex(texels: number, relative: boolean): string {
  return `#ifdef USE_MORPHTARGETS
  float morphTargetInfluences[ MORPHTARGETS_COUNT ];
  float morphTargetBaseInfluence = 1.0;
  {${itemTexelGLSL('first', morphsUniformName, `int( ${drawIdAttributeName} )`, texels)}
    vec4 weights = vec4( 0.0 );
    float sum = 0.0;
    for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
      float weight = 0.0;
      if ( i < ${String(texels * 4)} ) {
        if ( ( i & 3 ) == 0 ) {
          weights = texelFetch( ${morphsUniformName}, first + ivec2( i >> 2, 0 ), 0 );
        }
        weight = weights[ i & 3 ];
      }
      morphTargetInfluences[ i ] = weight;
      sum += weight;
    }
    ${relative ? '' : 'morphTargetBaseInfluence = 1.0 - sum;'}
  }
#endif`;
}

/** @internal Injects InstancedMesh2 instancing into the GLSL of a built-in or shader material, without changing `ShaderChunk`. */
export function injectInstancing(parameters: WebGLProgramParametersWithUniforms, matrices: InstanceTextureUniform, colors: InstanceTextureUniform | null,
  skin: SkinUniforms | null = null, morph: MorphUniforms | null = null, instanceUniforms: UniformUniforms | null = null,
  morphBake: MorphBakeUniforms | null = null): void {
  const uniforms = parameters.uniforms;
  uniforms[matricesUniformName] = matrices;
  let vertexShader = parameters.vertexShader;
  let declarations = matrixDeclarations;
  let statements = matrixMain;

  if (skin !== null && vertexShader.includes(skinningPars)) {
    setSkinningUniforms(uniforms, skin);
    vertexShader = replaceSkinningChunks(vertexShader);
    declarations += skinningDeclarations(skin);
    statements += skinningMain(skin);
  }

  if (morphBake !== null && vertexShader.includes(morphInstance)) {
    if (morph !== null) {
      uniforms[morphsUniformName] = morph.weights;
    }

    addMorphBakeUniforms(uniforms, morphBake);
    vertexShader = replaceBakedMorphChunks(prepareMorphChunks(vertexShader), morph, morphBake);
    declarations += (morph === null ? '' : morphDeclarations) + bakedMorphDeclarations(morphBake);
  } else if (morph !== null && vertexShader.includes(morphInstance)) {
    uniforms[morphsUniformName] = morph.weights;
    vertexShader = prepareMorphChunks(vertexShader).replace(morphInstance, morphInstanceVertex(morph.texels, morph.relative));
    declarations += morphDeclarations;
  }

  let fragmentShader = parameters.fragmentShader;
  let fragmentDeclarations = '';
  let fragmentStatements = '';
  if (instanceUniforms !== null && instanceUniforms.layout !== null) {
    uniforms[uniformsUniformName] = instanceUniforms.texture;
    const glsl = createUniformsGLSL(instanceUniforms.layout);
    declarations += glsl.vertexDeclarations;
    statements += glsl.vertexMain;
    fragmentDeclarations = glsl.fragmentDeclarations;
    fragmentStatements = glsl.fragmentMain;
  }

  if (colors !== null && fragmentShader.includes(colorFragment)) {
    uniforms[colorsUniformName] = colors;
    declarations += colorVertexDeclarations;
    statements += colorVertexMain;
    fragmentDeclarations += colorFragmentDeclarations;
    fragmentShader = fragmentShader.replace(colorFragment, colorFragmentMain);
  }

  parameters.vertexShader = insertMain(vertexShader, declarations, statements);
  if (fragmentDeclarations !== '') {
    parameters.fragmentShader = insertMain(fragmentShader, fragmentDeclarations, fragmentStatements);
  }
}

function setSkinningUniforms(uniforms: WebGLProgramParametersWithUniforms['uniforms'], skin: SkinUniforms): void {
  uniforms[bindUniformName] = skin.bind;
  if (skin.poses) {
    uniforms[bonesUniformName] = skin.bones;
  }

  if (skin.recordTexels === 0) return;

  uniforms[framesUniformName] = skin.frames;
  uniforms[recordsUniformName] = skin.records;
}

function replaceSkinningChunks(vertexShader: string): string {
  return vertexShader.replace(skinningPars, skinningParsReplacement).replace(skinBaseVertex, '').replace(skinNormalVertex, skinNormalReplacement)
    .replace(skinningVertex, skinningVertexReplacement);
}

function insertMain(source: string, declarations: string, statements: string): string {
  const match = mainPattern.exec(source);
  if (match === null) throw new Error('InstancedMesh2 cannot instance a shader without a main function.');
  const start = match.index;
  const end = start + match[0].length;
  return source.slice(0, start) + declarations + source.slice(start, end) + statements + source.slice(end);
}
