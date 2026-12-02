import type { Camera } from 'three';
import { ShadowNode } from 'three/webgpu';
import type { ShadowNodeInternals } from '../ThreeInternals.js';
import { patchMethod } from '../MethodPatcher.js';

let shadowPassCamera: Camera | null = null;

/** Records the camera of the draw that renders each shadow map, so shadow draws measure LOD levels from it. */
export function patchShadowPass(): void {
  patchMethod(ShadowNode.prototype as unknown as ShadowNodeInternals, 'updateShadow', (original) => function (this: ShadowNodeInternals, frame) {
    const previousCamera = shadowPassCamera;

    shadowPassCamera = frame.camera;

    try {
      original.call(this, frame);
    } finally {
      shadowPassCamera = previousCamera;
    }
  });
}

/** `null` outside shadow passes. */
export function getShadowPassCamera(): Camera | null {
  return shadowPassCamera;
}
