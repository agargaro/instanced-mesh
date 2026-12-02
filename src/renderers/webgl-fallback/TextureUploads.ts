import type { DataTexture } from 'three';
import type { WebGLBackend } from 'three/webgpu';
import type { RendererContext } from '../RendererContext.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';
import type { FallbackTextureBackend } from '../../install/ThreeInternals.js';
import { bindForUpload, GLTextureUploads } from '../webgl-shared/GLTextureUploads.js';

export class FallbackTextureUploads extends GLTextureUploads {
  private readonly _backend: FallbackTextureBackend;

  public constructor(backend: WebGLBackend, context: RendererContext, colorMask: ColorMaskState) {
    super(context, colorMask);
    this._backend = backend as unknown as FallbackTextureBackend;
  }

  protected override getResource(texture: DataTexture): WebGLTexture | undefined {
    return this._backend.get(texture).textureGPU;
  }

  protected override bind(resource: WebGLTexture, alignment: number): WebGL2RenderingContext {
    const backend = this._backend;
    const gl = backend.gl;

    bindForUpload(gl, backend.state, this.getUnit(), resource, alignment);

    return gl;
  }

  protected override getUnit(): number {
    return this._backend.state.maxTextures - 1;
  }
}
