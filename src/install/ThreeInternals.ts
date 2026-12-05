import type { BufferAttribute, DataTexture, Material, Object3D } from 'three';
import type { Node, NodeFrame } from 'three/webgpu';

export interface RendererTypeFlags {
  readonly isWebGLRenderer?: boolean;
  readonly isWebGPURenderer?: boolean;
}

export interface ClassicProperties {
  get: (object: object) => unknown;
}

export interface ClassicSamplerUniform {
  readonly cache: Array<number | undefined>;
}

export interface ClassicProgram {
  getUniforms(): { readonly map: Record<string, ClassicSamplerUniform | undefined> };
}

export interface ClassicMaterialProperties {
  programs?: Map<string, ClassicProgram> | undefined;
  programVariants?: Map<string, ClassicProgram> | undefined;
  currentProgram?: ClassicProgram;
  light?: unknown;
}

export interface ClassicMaterialFlags {
  readonly isShaderMaterial?: boolean;
  readonly isRawShaderMaterial?: boolean;
  readonly isMeshDistanceMaterial?: boolean;
}

export interface ClassicTextureProperties {
  __webglTexture?: WebGLTexture;
}

export interface TextureUploadState {
  activeTexture(slot: number): void;
  pixelStorei(name: number, value: number | boolean): void;
  bindTexture(target: number, texture: WebGLTexture, slot?: number): void;
}

export interface NodeRenderObject {
  object: Object3D;
  onObjectDispose: () => void;
  dispose(): void;
}

export interface NodeBuilderViewMatrices {
  modelViewMatrix?: Node<'mat4'>;
  modelNormalViewMatrix?: Node<'mat3'>;
}

export interface NodeRendererInternals {
  _nodes: { getForRenderCacheKey(object: NodeRenderObject): number | string };
  _precompilationState: object | null;
  _callDepth: number;
}

export interface ShadowNodeInternals {
  updateShadow(frame: NodeFrame): void;
}

export interface MaterialReferenceInternals {
  readonly material: Material | null;
}

export interface BackendShape {
  readonly isWebGPUBackend?: boolean;
  readonly isWebGLBackend?: boolean;
  readonly gl?: WebGL2RenderingContext;
}

export interface StorageUploadBackend {
  readonly device: GPUDevice | null | undefined;
  get(object: object): { buffer?: GPUBuffer };
}

export interface FallbackTextureBackend {
  gl: WebGL2RenderingContext;
  state: TextureUploadState & { readonly maxTextures: number };
  get(texture: DataTexture): { textureGPU?: WebGLTexture };
}

export interface FallbackAttributeBackend {
  has(attribute: BufferAttribute): boolean;
  updateAttribute(attribute: BufferAttribute): void;
}

/** @internal */
declare module 'three/webgpu' {
  interface NodeBuilder {
    needsPreviousData(): boolean;
    hasGeometryAttribute(name: string): boolean;
  }
}

/** @internal */
declare module 'three' {
  interface Quaternion {
    _x: number;
    _y: number;
    _z: number;
    _w: number;
  }
}
