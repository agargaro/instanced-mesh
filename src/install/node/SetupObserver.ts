import { NodeMaterial } from 'three/webgpu';
import { isInstancedMesh2 } from '../../utils/isInstancedMesh2.js';
import { patchMethod } from '../MethodPatcher.js';

/** Forces a full refresh check for observers built for InstancedMesh2, so pass-dependent selection is not skipped. */
export function patchSetupObserver(): void {
  patchMethod(NodeMaterial.prototype, 'setupObserver', (original) => function (this: NodeMaterial, builder) {
    const observer = original.call(this, builder);

    if (isInstancedMesh2(builder.object)) {
      observer.hasNode = true;
    }

    return observer;
  });
}
