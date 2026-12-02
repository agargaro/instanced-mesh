import type { WebGLRenderer } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { RendererContext } from '../renderers/RendererContext.js';

export class Installation {
  public readonly renderer: WebGLRenderer | WebGPURenderer;
  public readonly context: RendererContext;

  public constructor(renderer: WebGLRenderer | WebGPURenderer, context: RendererContext) {
    this.renderer = renderer;
    this.context = context;
  }
}

let activeInstallation: Installation | null = null;

export function getActiveInstallation(): Installation | null {
  return activeInstallation;
}

export function setActiveInstallation(installation: Installation | null): void {
  activeInstallation = installation;
}

export function getRendererContext(): RendererContext {
  const current = activeInstallation;

  if (current === null || !current.context.active) throw new Error('Call prepareInstancedRenderer before constructing InstancedMesh2.');

  return current.context;
}
