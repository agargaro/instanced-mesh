import type { DataTexture, Event, Material, WebGLProgramParametersWithUniforms, WebGLRenderer, IUniform } from 'three';
import { Material as MaterialBase } from 'three';
import type { ClassicMaterialFlags, ClassicMaterialProperties, ClassicProgram, ClassicProperties, ClassicSamplerUniform, ClassicTextureProperties, TextureUploadState } from '../../install/ThreeInternals.js';
import type { InstanceUniformLayout } from '../../utils/uniformLayout.js';
import {
  bindUniformName, bonesUniformName, colorsUniformName, framesUniformName, injectInstancing, matricesUniformName, recordsUniformName
} from './InstancingShader.js';
import { morphConstantsUniformName, morphFramesUniformName, morphRecordsUniformName, morphsUniformName } from './MorphBakeShader.js';
import { uniformsUniformName } from './UniformsShader.js';

/** @internal */
export type InstanceTextureUniform = IUniform<DataTexture | null>;

/** @internal */
export type CompileHook = (this: Material, parameters: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;

/** @internal */
export type CacheKeyHook = (this: Material) => string;

/** @internal */
export interface SkinTextures {
  readonly bones: DataTexture | null;
  readonly bind: DataTexture;
  readonly frames: DataTexture | null;
  readonly records: DataTexture | null;
  readonly boneCount: number;
  readonly recordTexels: number;
  readonly influences: number;
  readonly interpolateFrames: boolean;
}

/** @internal */
export interface MorphTextures {
  readonly weights: DataTexture;
  readonly texels: number;
  readonly relative: boolean;
}

/** @internal */
export interface MorphBakeTextures {
  readonly frames: DataTexture;
  readonly records: DataTexture;
  readonly constants: DataTexture;
  readonly recordTexels: number;
  readonly normals: boolean;
  readonly colors: boolean;
  readonly interpolateFrames: boolean;
  readonly relative: boolean;
}

/** @internal */
export interface MorphBakeUniforms {
  readonly frames: InstanceTextureUniform;
  readonly records: InstanceTextureUniform;
  readonly constants: InstanceTextureUniform;
  readonly recordTexels: number;
  readonly normals: boolean;
  readonly colors: boolean;
  readonly interpolateFrames: boolean;
  readonly relative: boolean;
}

interface MorphBakeUniformState extends MorphBakeUniforms {
  recordTexels: number;
  normals: boolean;
  colors: boolean;
  interpolateFrames: boolean;
  relative: boolean;
}

/** @internal */
export interface MorphUniforms {
  readonly weights: InstanceTextureUniform;
  readonly texels: number;
  readonly relative: boolean;
}

/** @internal */
export interface SkinUniforms {
  readonly bones: InstanceTextureUniform;
  readonly bind: InstanceTextureUniform;
  readonly frames: InstanceTextureUniform;
  readonly records: InstanceTextureUniform;
  readonly boneCount: number;
  readonly poses: boolean;
  readonly recordTexels: number;
  readonly influences: number;
  readonly interpolateFrames: boolean;
}

/** @internal */
export interface SkinUniformState extends SkinUniforms {
  boneCount: number;
  poses: boolean;
  recordTexels: number;
  influences: number;
  interpolateFrames: boolean;
}

/** @internal */
export interface UniformTextures {
  readonly texture: DataTexture;
  readonly layout: InstanceUniformLayout;
}

/** @internal */
export interface UniformUniforms {
  readonly texture: InstanceTextureUniform;
  readonly layout: InstanceUniformLayout | null;
}

const noMaterial = new MaterialBase();
const noProperties: ClassicMaterialProperties = {};
/** Bound of the morph texels per instance in the variant number: a weight texture is never wider than this. */
const texelLimit = 65536;
/**
 * Morph bake flags in the variant number: 1 for a bake, plus 2 with crossfade records, 4 with normal sums, 8 with color sums,
 * 16 for nearest frames and 32 with nested fades.
 */
const morphBakeFlagCount = 64;
const morphBakeFadeFlag = 2;
const morphBakeNormalsFlag = 4;
const morphBakeColorsFlag = 8;
const morphBakeNearestFlag = 16;
const morphBakeNestedFlag = 32;
/** Variant factor of the morph bake flags, then of the skinning dimensions. */
const morphBakeFactor = 4 * texelLimit;
const skinFactor = morphBakeFactor * morphBakeFlagCount;
/**
 * Skinning flags per bone count in the variant number: captured poses, plus the playback code times 2, plus influences minus 1
 * times 8, plus 32 for nearest-frame baked playback.
 */
const skinFlagCount = 64;
const posesFlag = 1;
const playbackFactor = 2;
const influencesFactor = 8;
const nearestFlag = 32;
const fadeRecordTexels = 3;
const nestedRecordTexels = 4;
/** Playback code per record texels: 0 without bake, 1 baked, 2 with crossfade, 3 with nested fades. */
const playbackCodes = [0, 1, -1, 2, 3];
/** Variant key segment per playback code. */
const playbackKeys = ['', 'Baked', 'BakedFade', 'BakedFade2'];

/** @internal */
export class DrawScope {
  private readonly _gl: WebGL2RenderingContext;
  private readonly _state: TextureUploadState & { useProgram(program: WebGLProgram | null): boolean };
  private readonly _properties: ClassicProperties;
  private readonly _get: (object: object) => unknown;
  private readonly _variants = [new Map<number, WeakMap<Material, ClassicMaterialProperties>>()];
  private readonly _layoutKeys: string[] = [''];
  private readonly _layoutIds = new WeakMap<InstanceUniformLayout, number>();
  private readonly _layoutIdsByKey = new Map<string, number>();
  private readonly _variantKeys = new Map<number, string>();
  private readonly _matrices: InstanceTextureUniform = { value: null };
  private readonly _colors: InstanceTextureUniform = { value: null };
  private readonly _skin: SkinUniformState = {
    bones: { value: null }, bind: { value: null }, frames: { value: null }, records: { value: null },
    boneCount: 0, poses: false, recordTexels: 0, influences: 4, interpolateFrames: true
  };

  private readonly _morph = { weights: { value: null } as InstanceTextureUniform, texels: 0, relative: false };
  private readonly _morphBake: MorphBakeUniformState = {
    frames: { value: null }, records: { value: null }, constants: { value: null }, recordTexels: 0, normals: false, colors: false,
    interpolateFrames: true, relative: false
  };

  private readonly _uniforms = { texture: { value: null } as InstanceTextureUniform, layout: null as InstanceUniformLayout | null };
  private _material: Material = noMaterial;
  private _materialProperties = noProperties;
  private _variant = 0;
  private _layout = 0;
  private _onBeforeCompile = getCompileHook(noMaterial);
  private _customProgramCacheKey = getCacheKeyHook(noMaterial);

  public constructor(renderer: WebGLRenderer) {
    const properties = renderer.properties as ClassicProperties;
    this._gl = renderer.getContext() as WebGL2RenderingContext;
    this._state = renderer.state;
    this._properties = properties;
    this._get = properties.get;
  }

  /** Opens the scope of a draw; raw shader materials are drawn as they are. */
  public open(material: Material, matrices: DataTexture, colors: DataTexture | null, skin: SkinTextures | null = null, morph: MorphTextures | null = null,
    uniforms: UniformTextures | null = null, morphBake: MorphBakeTextures | null = null): void {
    if (this._material !== noMaterial) {
      this.close();
    }

    if ((material as ClassicMaterialFlags).isRawShaderMaterial === true) return;

    const variant = (colors === null ? 0 : 1) + getMorphVariant(morph, morphBake) + (skin === null ? 0 : getSkinVariant(skin) * skinFactor);
    const layout = uniforms === null ? 0 : this.getLayoutId(uniforms.layout);
    const properties = this.getMaterialProperties(material, variant, layout);
    if ((material as ClassicMaterialFlags).isMeshDistanceMaterial === true) {
      properties.light = (this._get(material) as ClassicMaterialProperties).light;
    }

    this._matrices.value = matrices;
    this._colors.value = colors;
    setSkinUniforms(this._skin, skin);
    const morphUniforms = this._morph;
    morphUniforms.weights.value = morph === null ? null : morph.weights;
    morphUniforms.texels = morph === null ? 0 : morph.texels;
    morphUniforms.relative = morph !== null && morph.relative;
    setMorphBakeUniforms(this._morphBake, morphBake);
    const instanceUniforms = this._uniforms;
    instanceUniforms.texture.value = uniforms === null ? null : uniforms.texture;
    instanceUniforms.layout = uniforms === null ? null : uniforms.layout;
    this._material = material;
    this._materialProperties = properties;
    this._variant = variant;
    this._layout = layout;
    this._onBeforeCompile = getCompileHook(material);
    this._customProgramCacheKey = getCacheKeyHook(material);
    material.onBeforeCompile = this._compile;
    material.customProgramCacheKey = this._cacheKey;
    this._properties.get = this._scopedGet;
    this.bind(properties);
  }

  /** Restores the material hooks and renderer properties of the open scope, if any. */
  public close(): void {
    const material = this._material;
    if (material === noMaterial) return;
    material.onBeforeCompile = this._onBeforeCompile;
    material.customProgramCacheKey = this._customProgramCacheKey;
    this._properties.get = this._get;
    sharePrograms(this._get(material) as ClassicMaterialProperties, this._materialProperties);
    this._matrices.value = null;
    this._colors.value = null;
    setSkinUniforms(this._skin, null);
    this._morph.weights.value = null;
    setMorphBakeUniforms(this._morphBake, null);
    this._uniforms.texture.value = null;
    this._uniforms.layout = null;
    this._material = noMaterial;
    this._materialProperties = noProperties;
  }

  private getLayoutId(layout: InstanceUniformLayout): number {
    let id = this._layoutIds.get(layout);
    if (id !== undefined) return id;
    id = this._layoutIdsByKey.get(layout.key);
    if (id === undefined) {
      id = this._variants.length;
      this._variants.push(new Map<number, WeakMap<Material, ClassicMaterialProperties>>());
      this._layoutKeys.push(`Uniforms${String(id)},`);
      this._layoutIdsByKey.set(layout.key, id);
    }
    this._layoutIds.set(layout, id);
    return id;
  }

  private getMaterialProperties(material: Material, variant: number, layout: number): ClassicMaterialProperties {
    const layoutVariants = this._variants[layout];
    let variants = layoutVariants.get(variant);
    if (variants === undefined) {
      variants = new WeakMap<Material, ClassicMaterialProperties>();
      layoutVariants.set(variant, variants);
    }
    let properties = variants.get(material);
    if (properties === undefined) {
      properties = {};
      variants.set(material, properties);
      material.addEventListener('dispose', this._onMaterialDispose);
    }
    return properties;
  }

  private bind(properties: ClassicMaterialProperties): void {
    const program = properties.currentProgram;
    if (program === undefined) return;
    const uniforms = program.getUniforms().map;
    const skin = this._skin;
    const morph = this._morph;
    if (this.bindTexture(uniforms[matricesUniformName], this._matrices) && (this._colors.value === null || this.bindTexture(uniforms[colorsUniformName], this._colors))
      && (skin.boneCount === 0 || this.bindSkin(uniforms))
      && (morph.texels === 0 || this.bindTexture(uniforms[morphsUniformName], morph.weights))
      && (this._morphBake.recordTexels === 0 || this.bindMorphBake(uniforms))
      && (this._uniforms.layout === null || this.bindTexture(uniforms[uniformsUniformName], this._uniforms.texture))) return;
    this._state.useProgram(null);
  }

  private bindMorphBake(uniforms: Record<string, ClassicSamplerUniform | undefined>): boolean {
    const bake = this._morphBake;

    const framesBound = this.bindTexture(uniforms[morphFramesUniformName], bake.frames);

    return framesBound && this.bindTexture(uniforms[morphRecordsUniformName], bake.records)
      && this.bindTexture(uniforms[morphConstantsUniformName], bake.constants);
  }

  private bindSkin(uniforms: Record<string, ClassicSamplerUniform | undefined>): boolean {
    const skin = this._skin;
    const posesBound = !skin.poses || this.bindTexture(uniforms[bonesUniformName], skin.bones);
    const bakeBound = skin.recordTexels === 0 || (this.bindTexture(uniforms[framesUniformName], skin.frames) && this.bindTexture(uniforms[recordsUniformName], skin.records));

    return posesBound && bakeBound && this.bindTexture(uniforms[bindUniformName], skin.bind);
  }

  private bindTexture(uniform: ClassicSamplerUniform | undefined, texture: InstanceTextureUniform): boolean {
    if (uniform === undefined) return true;
    const unit = uniform.cache[0];
    const resource = (this._get(texture.value as DataTexture) as ClassicTextureProperties).__webglTexture;
    if (unit === undefined || resource === undefined) return false;
    const gl = this._gl;
    this._state.bindTexture(gl.TEXTURE_2D, resource, gl.TEXTURE0 + unit);
    return true;
  }

  private readonly _scopedGet = (object: object): unknown => (object === this._material ? this._materialProperties : this._get(object));

  private readonly _compile = (parameters: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer): void => {
    const material = this._material;
    this._onBeforeCompile.call(material, parameters, renderer);
    if ((material as ClassicMaterialFlags).isShaderMaterial === true) {
      parameters.uniforms = Object.assign({}, parameters.uniforms);
    }

    injectInstancing(parameters, this._matrices, this._colors.value === null ? null : this._colors, this._skin.boneCount === 0 ? null : this._skin,
      this._morph.texels === 0 ? null : this._morph, this._uniforms, this._morphBake.recordTexels === 0 ? null : this._morphBake);
  };

  private readonly _cacheKey = (): string => {
    const material = this._material;
    material.onBeforeCompile = this._onBeforeCompile;
    const key = this._customProgramCacheKey.call(material);
    material.onBeforeCompile = this._compile;
    return this.getVariantKey(this._variant) + this._layoutKeys[this._layout] + key;
  };

  private getVariantKey(variant: number): string {
    let prefix = this._variantKeys.get(variant);
    if (prefix === undefined) {
      const skin = Math.floor(variant / skinFactor);
      const bake = Math.floor(variant / morphBakeFactor) % morphBakeFlagCount;
      const texels = Math.floor(variant / 4) % texelLimit;
      const morph = texels === 0 && bake === 0 ? '' : `Morph${String(texels)}${Math.floor(variant / 2) % 2 === 0 ? '' : 'R'}${getMorphBakeKey(bake)}`;
      prefix = `instancedMesh2${variant % 2 === 0 ? '' : 'Colors'}${morph}${getSkinKey(skin)},`;
      this._variantKeys.set(variant, prefix);
    }
    return prefix;
  }

  private readonly _onMaterialDispose = (event: Event<'dispose', Material>): void => {
    const material = event.target;
    const layouts = this._variants;
    for (let i = 0, l = layouts.length; i < l; i++) {
      const variants = layouts[i].values();
      for (let entry = variants.next(); entry.done !== true; entry = variants.next()) {
        entry.value.delete(material);
      }
    }
    material.removeEventListener('dispose', this._onMaterialDispose);
  };
}

function getMorphVariant(morph: MorphTextures | null, bake: MorphBakeTextures | null): number {
  const relative = morph !== null ? morph.relative : bake !== null && bake.relative;
  const texels = morph === null ? 0 : morph.texels;

  if (morph === null && bake === null) return 0;

  return (relative ? 2 : 0) + texels * 4 + (bake === null ? 0 : getMorphBakeFlags(bake) * morphBakeFactor);
}

function getMorphBakeFlags(bake: MorphBakeTextures): number {
  const nested = bake.recordTexels === nestedRecordTexels ? morphBakeFadeFlag + morphBakeNestedFlag : 0;
  const fade = bake.recordTexels === fadeRecordTexels ? morphBakeFadeFlag : nested;
  const normals = bake.normals ? morphBakeNormalsFlag : 0;
  const colors = bake.colors ? morphBakeColorsFlag : 0;

  return 1 + fade + normals + colors + (bake.interpolateFrames ? 0 : morphBakeNearestFlag);
}

function getMorphBakeKey(flags: number): string {
  if (flags === 0) return '';

  const nested = (flags & morphBakeNestedFlag) === 0 ? '' : '2';
  const fade = (flags & morphBakeFadeFlag) === 0 ? '' : `Fade${nested}`;
  const normals = (flags & morphBakeNormalsFlag) === 0 ? '' : 'N';
  const colors = (flags & morphBakeColorsFlag) === 0 ? '' : 'C';
  const nearest = (flags & morphBakeNearestFlag) === 0 ? '' : 'Nearest';

  return `Baked${fade}${normals}${colors}${nearest}`;
}

function setMorphBakeUniforms(uniforms: MorphBakeUniformState, bake: MorphBakeTextures | null): void {
  uniforms.frames.value = bake === null ? null : bake.frames;
  uniforms.records.value = bake === null ? null : bake.records;
  uniforms.constants.value = bake === null ? null : bake.constants;
  uniforms.recordTexels = bake === null ? 0 : bake.recordTexels;
  uniforms.normals = bake !== null && bake.normals;
  uniforms.colors = bake !== null && bake.colors;
  uniforms.interpolateFrames = bake === null || bake.interpolateFrames;
  uniforms.relative = bake !== null && bake.relative;
}

function getSkinVariant(skin: SkinTextures): number {
  const poses = skin.bones === null ? 0 : posesFlag;
  const nearest = skin.recordTexels !== 0 && !skin.interpolateFrames ? nearestFlag : 0;
  const influences = (skin.influences - 1) * influencesFactor;

  return skin.boneCount * skinFlagCount + poses + playbackCodes[skin.recordTexels] * playbackFactor + influences + nearest;
}

function getSkinKey(skin: number): string {
  if (skin === 0) return '';

  const flags = skin % skinFlagCount;
  const playback = flags % influencesFactor;
  const code = (playback - playback % playbackFactor) / playbackFactor;
  const poses = playback % playbackFactor === posesFlag ? 'Poses' : '';
  const influences = Math.floor(flags / influencesFactor) % (nearestFlag / influencesFactor) + 1;
  const nearest = flags >= nearestFlag ? 'Nearest' : '';

  return `Skin${String(Math.floor(skin / skinFlagCount))}${poses}${playbackKeys[code]}I${String(influences)}${nearest}`;
}

function setSkinUniforms(uniforms: SkinUniformState, skin: SkinTextures | null): void {
  uniforms.bones.value = skin === null ? null : skin.bones;
  uniforms.bind.value = skin === null ? null : skin.bind;
  uniforms.frames.value = skin === null ? null : skin.frames;
  uniforms.records.value = skin === null ? null : skin.records;
  uniforms.boneCount = skin === null ? 0 : skin.boneCount;
  uniforms.poses = skin !== null && skin.bones !== null;
  uniforms.recordTexels = skin === null ? 0 : skin.recordTexels;
  uniforms.influences = skin === null ? 4 : skin.influences;
  uniforms.interpolateFrames = skin === null || skin.interpolateFrames;
}

function sharePrograms(base: ClassicMaterialProperties, properties: ClassicMaterialProperties): void {
  const programs = base.programs;
  const own = properties.programs;

  if (own === programs) return;

  if (programs === undefined) {
    base.programs = own;
    base.programVariants = properties.programVariants;
    return;
  }

  mergePrograms(programs, own);
  mergePrograms(base.programVariants ??= new Map<string, ClassicProgram>(), properties.programVariants);
  properties.programs = programs;
  properties.programVariants = base.programVariants;
}

function mergePrograms(target: Map<string, ClassicProgram>, source: Map<string, ClassicProgram> | undefined): void {
  if (source === undefined || source === target) return;

  const entries = source.entries();

  for (let entry = entries.next(); entry.done !== true; entry = entries.next()) {
    target.set(entry.value[0], entry.value[1]);
  }
}

function getCompileHook(material: Material): CompileHook {
  return Reflect.get<Material, 'onBeforeCompile'>(material, 'onBeforeCompile');
}

function getCacheKeyHook(material: Material): CacheKeyHook {
  return Reflect.get<Material, 'customProgramCacheKey'>(material, 'customProgramCacheKey');
}
