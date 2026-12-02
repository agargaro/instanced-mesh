import type { BufferAttribute } from 'three';
import type { WebGLBackend } from 'three/webgpu';
import type { FallbackAttributeBackend } from '../../install/ThreeInternals.js';
import type { AttributeUploadStrategy } from '../adapters/buffer/AttributeDrawIndices.js';
import type { RendererContext } from '../RendererContext.js';
import { assertRendererContextActive } from '../RendererContext.js';

export class FallbackAttributeUploads implements AttributeUploadStrategy {
  private readonly _backend: FallbackAttributeBackend;

  public constructor(backend: WebGLBackend, private readonly _context: RendererContext) {
    this._backend = backend as unknown as FallbackAttributeBackend;
  }

  /** Checks the GPU buffer with `has`: `get` would register the attribute, and the backend skips creating registered attributes. */
  public upload(attribute: BufferAttribute): boolean {
    assertRendererContextActive(this._context);
    const backend = this._backend;
    if (!backend.has(attribute)) return false;
    backend.updateAttribute(attribute);
    return true;
  }
}
