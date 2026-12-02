import type { Mesh } from 'three';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../core/DrawIndexBuffer.js';
import type { InstanceBuffer, InstanceDataAdapter } from '../core/InstanceBuffer.js';
import type { InstancedMesh2, InstancedMesh2Adapter } from '../core/InstancedMesh2.js';

/** @internal */
export interface RendererContext {
  active: boolean;
  createMeshAdapter(mesh: InstancedMesh2): InstancedMesh2Adapter;
  createDataAdapter(buffer: InstanceBuffer): InstanceDataAdapter;
  createDrawIndexAdapter(buffer: DrawIndexBuffer, owner: Mesh): DrawIndexAdapter;
  dispose(): void;
}

/** @internal Rejects work on resources of a context that uninstall closed. */
export function assertRendererContextActive(rendererContext: RendererContext): void {
  if (!rendererContext.active) throw new Error('This resource belongs to an uninstalled renderer context.');
}
