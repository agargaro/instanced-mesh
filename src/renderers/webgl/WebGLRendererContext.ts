import type { Mesh, WebGLRenderer } from 'three';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../core/DrawIndexBuffer.js';
import type { InstanceBuffer, InstanceDataAdapter } from '../../core/InstanceBuffer.js';
import type { InstancedMesh2, InstancedMesh2Adapter } from '../../core/InstancedMesh2.js';
import type { RendererContext } from '../RendererContext.js';
import { TextureInstanceData } from '../adapters/buffer/TextureInstanceData.js';
import { WebGLInstancedMesh2Adapter } from '../adapters/mesh/WebGLInstancedMesh2Adapter.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';
import { DrawScope } from './DrawScope.js';
import { GLDrawIndexAttributes, GLDrawIndices } from './GLDrawIndices.js';
import { WebGLTextureUploads } from './TextureUploads.js';

/** @internal */
export interface WebGLRenderInfo {
  readonly frame: number;
}

/** @internal */
export class WebGLRendererContext implements RendererContext {
  public active = true;
  public readonly scope: DrawScope;
  public readonly renderInfo: WebGLRenderInfo;
  private readonly _uploads: WebGLTextureUploads;
  private readonly _drawIndices: GLDrawIndexAttributes;
  private readonly _maxTextureSize: number;

  public constructor(renderer: WebGLRenderer, colorMask: ColorMaskState) {
    this.scope = new DrawScope(renderer);
    this.renderInfo = renderer.info.render;
    this._uploads = new WebGLTextureUploads(renderer, this, colorMask);
    this._drawIndices = new GLDrawIndexAttributes(renderer.getContext() as WebGL2RenderingContext);
    this._maxTextureSize = renderer.capabilities.maxTextureSize;
  }

  public createMeshAdapter(mesh: InstancedMesh2): InstancedMesh2Adapter {
    return new WebGLInstancedMesh2Adapter(mesh, this);
  }

  public createDataAdapter(buffer: InstanceBuffer): InstanceDataAdapter {
    return new TextureInstanceData(buffer, this._uploads, this._maxTextureSize);
  }

  public createDrawIndexAdapter(buffer: DrawIndexBuffer, owner: Mesh): DrawIndexAdapter {
    return new GLDrawIndices(buffer, owner, this._drawIndices);
  }

  public dispose(): void {
    this._uploads.dispose();
  }
}
