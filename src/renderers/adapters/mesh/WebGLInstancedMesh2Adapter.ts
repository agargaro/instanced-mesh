import type { BufferGeometry, Camera, DataTexture, Material } from 'three';
import { InstanceBuffer } from '../../../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../../../core/InstancedMesh2.js';
import type { MorphAnimationBake } from '../../../core/MorphAnimationBake.js';
import type { VertexFrames } from '../../../core/VertexFrames.js';
import type { MorphBakeTextures, MorphTextures, SkinTextures, UniformTextures, DrawScope } from '../../webgl/DrawScope.js';
import type { InstanceUniformLayout } from '../../../utils/uniformLayout.js';
import { hasMorphAttributes } from '../../../utils/morphAttributes.js';
import { drawsSkinned, getSkinInfluences } from '../../../utils/skinAttributes.js';
import type { GLDrawIndices } from '../../webgl/GLDrawIndices.js';
import type { WebGLRenderInfo, WebGLRendererContext } from '../../webgl/WebGLRendererContext.js';
import type { TextureInstanceData } from '../buffer/TextureInstanceData.js';
import { InstancedMesh2AdapterBase } from './InstancedMesh2AdapterBase.js';

class ClassicSkin implements SkinTextures {
  public bones: DataTexture | null = null;
  public frames: DataTexture | null = null;
  public records: DataTexture | null = null;
  public boneCount = 0;
  public recordTexels = 0;
  public influences = 4;
  public interpolateFrames = true;

  public constructor(public bind: DataTexture) {}
}

class ClassicMorph implements MorphTextures {
  public constructor(public weights: DataTexture, public texels: number, public relative: boolean) {}
}

class ClassicMorphBake implements MorphBakeTextures {
  public recordTexels = 1;
  public normals = false;
  public colors = false;
  public interpolateFrames = true;
  public relative = true;

  public constructor(public frames: DataTexture, public records: DataTexture, public constants: DataTexture) {}
}

class ClassicUniforms implements UniformTextures {
  public constructor(public texture: DataTexture, public layout: InstanceUniformLayout) {}
}

/** @internal */
export class WebGLInstancedMesh2Adapter extends InstancedMesh2AdapterBase {
  private readonly _scope: DrawScope;
  private readonly _indices: GLDrawIndices;
  private readonly _renderInfo: WebGLRenderInfo;
  private _bindBuffer: InstanceBuffer | null = null;
  private _skin: ClassicSkin | null = null;
  private _morph: ClassicMorph | null = null;
  private _morphConstants: InstanceBuffer | null = null;
  private _morphBake: ClassicMorphBake | null = null;
  private _uniforms: ClassicUniforms | null = null;

  public constructor(mesh: InstancedMesh2, context: WebGLRendererContext) {
    super(mesh, context);
    this._scope = context.scope;
    this._indices = mesh._indexBuffer.adapter as GLDrawIndices;
    this._renderInfo = context.renderInfo;
  }

  /** After uninstall the mesh only keeps the geometry reference. */
  public override setGeometry(geometry: BufferGeometry): void {
    if (this.context.active) {
      this._indices.attach(geometry);
    }
  }

  public beforeRender(camera: Camera, material: Material): void {
    this.beginDraw(camera, material, this._renderInfo.frame);
  }

  public override beforeShadow(camera: Camera, shadowCamera: Camera, depthMaterial: Material): void {
    this.beginDraw(shadowCamera, depthMaterial, this._renderInfo.frame, camera);
  }

  public override afterDraw(): void {
    this._scope.close();
  }

  private beginDraw(camera: Camera, material: Material, renderId: number, cameraLOD = camera): void {
    const transparent = material.transparent;
    this.prepareSelection(camera, renderId, cameraLOD, transparent);
    this.prepareDraw(transparent);
    const mesh = this.mesh;
    const colors = mesh._colorBuffer;
    this._scope.open(material, getTexture(mesh._matrixBuffer.adapter), colors === null ? null : getTexture(colors.adapter), this.prepareSkin(), this.prepareMorph(),
      this.prepareUniforms(), this.prepareMorphBake());
  }

  private prepareUniforms(): ClassicUniforms | null {
    const mesh = this.mesh;
    const buffer = mesh._uniformBuffer;
    if (buffer === null) return null;
    const texture = getTexture(buffer.adapter);
    const layout = mesh._uniformLayout as InstanceUniformLayout;
    const uniforms = this._uniforms;
    if (uniforms === null) return this._uniforms = new ClassicUniforms(texture, layout);
    uniforms.texture = texture;
    uniforms.layout = layout;
    return uniforms;
  }

  private prepareMorph(): ClassicMorph | null {
    const mesh = this.mesh;
    const weights = mesh._morphBuffer;
    const geometry = mesh.geometry;
    if (weights === null || !hasMorphAttributes(geometry)) return null;
    const texture = getTexture(weights.adapter);
    const texels = weights.itemSize / 4;
    const relative = geometry.morphTargetsRelative;
    const morph = this._morph;
    if (morph === null) return this._morph = new ClassicMorph(texture, texels, relative);
    morph.weights = texture;
    morph.texels = texels;
    morph.relative = relative;
    return morph;
  }

  private prepareMorphBake(): ClassicMorphBake | null {
    const mesh = this.mesh;
    const bake = mesh._instanceOwner._morphBake;
    const geometry = mesh.geometry;

    if (bake === null || geometry.morphAttributes.position === undefined) return null;

    const frames = bake.getVertexFrames(geometry);
    const constants = this._morphConstants ??= new InstanceBuffer(4, 1);

    writeMorphConstants(constants, mesh.animationTime, frames.frameTexels);
    constants.prepare();
    return this.updateMorphBake(bake, frames, getTexture(constants.adapter));
  }

  private updateMorphBake(bake: MorphAnimationBake, frames: VertexFrames, constants: DataTexture): ClassicMorphBake {
    const mesh = this.mesh;
    const records = mesh._animationBuffer as InstanceBuffer;
    const texture = frames.getTexture();
    const morphBake = this._morphBake ??= new ClassicMorphBake(texture, getTexture(records.adapter), constants);

    morphBake.frames = texture;
    morphBake.records = getTexture(records.adapter);
    morphBake.constants = constants;
    morphBake.recordTexels = records.itemSize / 4;
    morphBake.normals = frames.normalSlot !== -1;
    morphBake.colors = frames.colorSlot !== -1;
    morphBake.interpolateFrames = mesh._interpolateFrames;
    morphBake.relative = mesh.geometry.morphTargetsRelative;
    return morphBake;
  }

  private prepareSkin(): ClassicSkin | null {
    const mesh = this.mesh;
    const skeleton = mesh.skeleton;

    if (skeleton === null || !drawsSkinned(mesh.geometry)) return null;

    const bind = this._bindBuffer ??= new InstanceBuffer(28, 1);
    const bones = mesh._instanceOwner._posesAllocated ? mesh._boneBuffer : null;
    const skin = this._skin ??= new ClassicSkin(getTexture(bind.adapter));

    writeBindMatrices(bind, mesh.bindMatrix.elements, mesh.bindMatrixInverse.elements, mesh.animationTime);
    bind.prepare();
    skin.bind = getTexture(bind.adapter);
    skin.bones = bones === null ? null : getTexture(bones.adapter);
    skin.boneCount = skeleton.bones.length;
    skin.influences = getSkinInfluences(mesh);
    skin.interpolateFrames = mesh._interpolateFrames;
    prepareBake(skin, mesh);
    return skin;
  }

  public dispose(): void {
    this._bindBuffer?.adapter.dispose();
    this._morphConstants?.adapter.dispose();
  }
}

function getTexture(adapter: unknown): DataTexture {
  return (adapter as TextureInstanceData).texture;
}

function prepareBake(skin: ClassicSkin, mesh: InstancedMesh2): void {
  const records = mesh._animationBuffer;
  const bake = mesh._instanceOwner._skeletalBake;

  if (records === null || bake === null) {
    skin.frames = null;
    skin.records = null;
    skin.recordTexels = 0;
    return;
  }

  skin.frames = bake.texture;
  skin.records = getTexture(records.adapter);
  skin.recordTexels = records.itemSize / 4;
}

function writeMorphConstants(buffer: InstanceBuffer, clock: number, frameTexels: number): void {
  const array = buffer.array;
  const clockValue = Math.fround(clock);

  if (array[0] === clockValue && array[1] === frameTexels) return;

  array[0] = clockValue;
  array[1] = frameTexels;
  buffer.markDirty(0);
}

function writeBindMatrices(buffer: InstanceBuffer, bind: number[], inverse: number[], clock: number): void {
  const array = buffer.array;
  const clockValue = Math.fround(clock);
  const bindChanged = writeAffineRows(array, 0, bind);
  const inverseChanged = writeAffineRows(array, 12, inverse);
  const clockChanged = array[24] !== clockValue;

  array[24] = clockValue;
  if (bindChanged || inverseChanged || clockChanged) {
    buffer.markDirty(0);
  }
}

function writeAffineRows(out: Float32Array, offset: number, elements: number[]): boolean {
  let changed = false;

  for (let i = 0; i < 12; i++) {
    const value = Math.fround(elements[(i & 3) * 4 + (i >> 2)]);

    if (out[offset + i] !== value) {
      changed = true;
    }

    out[offset + i] = value;
  }

  return changed;
}
