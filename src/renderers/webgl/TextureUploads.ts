import type { DataTexture, WebGLRenderer } from 'three';
import type { RendererContext } from '../RendererContext.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';
import type { ClassicTextureProperties } from '../../install/ThreeInternals.js';
import { bindForUpload, GLTextureUploads } from '../webgl-shared/GLTextureUploads.js';

export class WebGLTextureUploads extends GLTextureUploads {
  public constructor(private readonly _renderer: WebGLRenderer, context: RendererContext, colorMask: ColorMaskState) {
    super(context, colorMask);
  }

  protected override getResource(texture: DataTexture): WebGLTexture | undefined {
    return (this._renderer.properties.get(texture) as ClassicTextureProperties).__webglTexture;
  }

  protected override bind(resource: WebGLTexture, alignment: number): WebGL2RenderingContext {
    const renderer = this._renderer;
    const gl = renderer.getContext() as WebGL2RenderingContext;

    bindForUpload(gl, renderer.state, this.getUnit(), resource, alignment);

    return gl;
  }

  protected override getUnit(): number {
    return this._renderer.capabilities.maxTextures - 1;
  }
}
