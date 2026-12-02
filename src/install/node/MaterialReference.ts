import type { NodeBuilder } from 'three/webgpu';
import { MaterialReferenceNode } from 'three/webgpu';
import { createUniformRead } from '../../nodes/InstanceUniform.js';
import type { MaterialReferenceInternals } from '../ThreeInternals.js';
import type { InstanceUniformType } from '../../features/Uniforms.js';
import { isInstancedMesh2 } from '../../utils/isInstancedMesh2.js';
import { patchMethod } from '../MethodPatcher.js';

/** Material references read the per-instance uniform with the same name and a compatible type, as classic WebGL shadows material uniforms. */
export function patchMaterialReference(): void {
  patchMethod(MaterialReferenceNode.prototype, 'setup', (original) => function (this: MaterialReferenceNode, builder: NodeBuilder) {
    const isBoundToMaterial = (this as unknown as MaterialReferenceInternals).material !== null;

    if (isBoundToMaterial || !isInstancedMesh2(builder.object)) return original.call(this, builder);

    const uniformType = this.uniformType;
    const instanceUniformType = (uniformType === 'color' ? 'vec3' : uniformType) as InstanceUniformType;
    const instanceUniform = createUniformRead(builder, this.property, instanceUniformType);

    return instanceUniform ?? original.call(this, builder);
  });
}
