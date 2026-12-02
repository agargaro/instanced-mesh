import type { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../core/DrawIndexBuffer.js';
import type { InstanceBuffer, InstanceDataAdapter } from '../../core/InstanceBuffer.js';
import type { InstancedMesh2, InstancedMesh2Adapter } from '../../core/InstancedMesh2.js';
import type { NodeRendererInternals } from '../../install/ThreeInternals.js';
import type { RendererContext } from '../RendererContext.js';
import { StorageDrawIndices } from '../adapters/buffer/StorageDrawIndices.js';
import { StorageInstanceData } from '../adapters/buffer/StorageInstanceData.js';
import { NodeInstancedMesh2Adapter } from '../adapters/mesh/NodeInstancedMesh2Adapter.js';
import { WebGPUStorageUploads } from './StorageUploads.js';

/** @internal */
export class WebGPURendererContext implements RendererContext {
  public active = true;
  private readonly _renderer: NodeRendererInternals;
  private readonly _maxStorageBytes: number;
  private readonly _uploads: WebGPUStorageUploads;

  public constructor(renderer: WebGPURenderer) {
    const backend = renderer.backend as WebGPUBackend & { device: GPUDevice };

    this._renderer = renderer as unknown as NodeRendererInternals;
    this._maxStorageBytes = backend.device.limits.maxStorageBufferBindingSize;
    this._uploads = new WebGPUStorageUploads(backend, this);
  }

  public createMeshAdapter(mesh: InstancedMesh2): InstancedMesh2Adapter {
    return new NodeInstancedMesh2Adapter(mesh, this);
  }

  public createDataAdapter(buffer: InstanceBuffer): InstanceDataAdapter {
    return new StorageInstanceData(buffer, this._uploads, this._maxStorageBytes);
  }

  public createDrawIndexAdapter(buffer: DrawIndexBuffer): DrawIndexAdapter {
    return new StorageDrawIndices(buffer, this._renderer);
  }

  public dispose(): void {
    this._uploads.dispose();
  }
}
