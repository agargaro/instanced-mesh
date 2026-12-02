import type { Mesh } from 'three';
import type { WebGLBackend } from 'three/webgpu';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../core/DrawIndexBuffer.js';
import type { InstanceBuffer, InstanceDataAdapter } from '../../core/InstanceBuffer.js';
import type { InstancedMesh2, InstancedMesh2Adapter } from '../../core/InstancedMesh2.js';
import type { RendererContext } from '../RendererContext.js';
import { AttributeDrawIndices } from '../adapters/buffer/AttributeDrawIndices.js';
import { TextureInstanceData } from '../adapters/buffer/TextureInstanceData.js';
import { NodeInstancedMesh2Adapter } from '../adapters/mesh/NodeInstancedMesh2Adapter.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';
import { FallbackAttributeUploads } from './AttributeUploads.js';
import { FallbackTextureUploads } from './TextureUploads.js';

/** @internal */
export class WebGLFallbackRendererContext implements RendererContext {
  public active = true;
  private readonly _uploads: FallbackTextureUploads;
  private readonly _attributeUploads: FallbackAttributeUploads;
  private readonly _maxTextureSize: number;

  public constructor(backend: WebGLBackend, gl: WebGL2RenderingContext, colorMask: ColorMaskState) {
    this._uploads = new FallbackTextureUploads(backend, this, colorMask);
    this._attributeUploads = new FallbackAttributeUploads(backend, this);
    this._maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  }

  public createMeshAdapter(mesh: InstancedMesh2): InstancedMesh2Adapter {
    return new NodeInstancedMesh2Adapter(mesh, this);
  }

  public createDataAdapter(buffer: InstanceBuffer): InstanceDataAdapter {
    return new TextureInstanceData(buffer, this._uploads, this._maxTextureSize);
  }

  public createDrawIndexAdapter(buffer: DrawIndexBuffer, owner: Mesh): DrawIndexAdapter {
    return new AttributeDrawIndices(buffer, owner, this._attributeUploads);
  }

  public dispose(): void {
    this._uploads.dispose();
  }
}
